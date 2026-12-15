import http from "node:http";
import https from "node:https";
import dns from "node:dns/promises";
import net from "node:net";
import { resolveInlineImageContentType } from "@/lib/email/attachments";

const MAX_REMOTE_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const REQUEST_TIMEOUT_MS = 10_000;
const DNS_TIMEOUT_MS = 5_000;
const USER_AGENT = "NihplodEmailImageProxy/1.0 (+https://nihplod.cn)";

export const EMAIL_IMAGE_PROXY_PLACEHOLDER = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="72"><rect width="100%" height="100%" fill="#f3f4f6"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#9ca3af" font-family="sans-serif" font-size="14">图片加载失败</text></svg>',
  "utf8"
);

export class EmailImageProxyError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

function isPublicIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function canonicalizeIpv6(address: string): string | null {
  try {
    const hostname = new URL(`http://[${address}]/`).hostname;
    const normalized = hostname.replace(/^\[/, "").replace(/\]$/, "").toLowerCase();
    return normalized || null;
  } catch {
    return null;
  }
}

export function isPublicIpAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family !== 6) return false;

  // 先规范化为压缩小写形式（如 0:0:0:0:0:0:0:1 → ::1），
  // 否则展开/补零的私网 IPv6 会绕过下方前缀判断。
  const canonical = canonicalizeIpv6(address);
  if (!canonical) return false;
  const value = canonical;
  if (value === "::" || value === "::1") return false;
  if (value.startsWith("::ffff:")) {
    const mapped = value.slice("::ffff:".length);
    return mapped.includes(".") ? isPublicIpv4(mapped) : false;
  }
  if (/(^|:)ffff:/i.test(value)) return false;
  if (value.startsWith("::")) return false;
  if (
    value.startsWith("64:ff9b:") ||
    value.startsWith("2001:0:") ||
    value.startsWith("2002:")
  ) {
    return false;
  }
  if (/^f[cd][0-9a-f]{2}:/.test(value)) return false;
  if (/^fe[89a-f][0-9a-f]?:/.test(value)) return false;
  if (/^ff[0-9a-f]{2}:/.test(value)) return false;
  if (value.startsWith("2001:db8:")) return false;
  return true;
}

function normalizeHostname(hostname: string): string {
  return hostname
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .replace(/\.$/, "")
    .toLowerCase();
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new EmailImageProxyError("TIMEOUT", message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function resolvePublicAddress(hostname: string): Promise<{ address: string; family: 4 | 6 }> {
  const host = normalizeHostname(hostname);
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new EmailImageProxyError("PRIVATE_HOST", "不允许访问本地或内部主机");
  }

  if (net.isIP(host)) {
    if (!isPublicIpAddress(host)) {
      throw new EmailImageProxyError("PRIVATE_IP", "不允许访问私有地址");
    }
    const family = net.isIP(host) as 4 | 6;
    const address = family === 6 ? (canonicalizeIpv6(host) ?? host) : host;
    return { address, family };
  }

  const records = await withTimeout(
    dns.lookup(host, { all: true, verbatim: true }),
    DNS_TIMEOUT_MS,
    "远程图片域名解析超时"
  );
  const publicRecord = records.find((record) => isPublicIpAddress(record.address));
  if (!publicRecord) {
    throw new EmailImageProxyError("PRIVATE_DNS", "目标域名解析到私有地址");
  }
  return { address: publicRecord.address, family: publicRecord.family as 4 | 6 };
}

function parseTarget(raw: string): URL {
  if (raw.length > 2048) throw new EmailImageProxyError("URL_TOO_LONG", "图片地址过长");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new EmailImageProxyError("INVALID_URL", "图片地址无效");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new EmailImageProxyError("INVALID_PROTOCOL", "仅支持 http/https 图片");
  }
  if (url.username || url.password) {
    throw new EmailImageProxyError("INVALID_URL", "图片地址不能包含凭据");
  }
  if (url.port && url.port !== "80" && url.port !== "443") {
    throw new EmailImageProxyError("INVALID_PORT", "图片地址端口不受支持");
  }
  return url;
}

function requestOnce(
  url: URL,
  target: { address: string; family: 4 | 6 }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === "https:";
    const request = (isHttps ? https : http).request(
      {
        protocol: url.protocol,
        hostname: target.address,
        family: target.family,
        port: url.port || (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: {
          Host: url.host,
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/bmp,image/x-icon,image/*;q=0.8",
          "Accept-Encoding": "identity",
          "User-Agent": USER_AGENT,
        },
        servername:
          isHttps && net.isIP(normalizeHostname(url.hostname)) === 0
            ? normalizeHostname(url.hostname)
            : undefined,
        rejectUnauthorized: true,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const headers = response.headers;

        if (status >= 300 && status < 400 && headers.location) {
          response.resume();
          resolve({ status, headers, body: Buffer.alloc(0) });
          return;
        }
        if (status !== 200) {
          response.resume();
          resolve({ status, headers, body: Buffer.alloc(0) });
          return;
        }

        const declaredLength = Number(headers["content-length"]);
        if (Number.isFinite(declaredLength) && declaredLength > MAX_REMOTE_IMAGE_BYTES) {
          response.destroy();
          reject(new EmailImageProxyError("IMAGE_TOO_LARGE", "远程图片超过大小限制"));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        response.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_REMOTE_IMAGE_BYTES) {
            response.destroy();
            reject(new EmailImageProxyError("IMAGE_TOO_LARGE", "远程图片超过大小限制"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => resolve({ status, headers, body: Buffer.concat(chunks) }));
        response.on("error", reject);
        response.on("aborted", () =>
          reject(new EmailImageProxyError("ABORTED", "远程图片连接中断"))
        );
      }
    );

    request.setTimeout(REQUEST_TIMEOUT_MS, () => {
      request.destroy(new EmailImageProxyError("TIMEOUT", "远程图片请求超时"));
    });
    request.on("error", reject);
    request.end();
  });
}

export async function fetchRemoteEmailImage(raw: string): Promise<{
  body: Buffer;
  contentType: string;
}> {
  let currentUrl = parseTarget(raw);

  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const target = await resolvePublicAddress(currentUrl.hostname);
    const response = await requestOnce(currentUrl, target);

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.location;
      if (!location) throw new EmailImageProxyError("BAD_REDIRECT", "远程图片重定向缺少地址");
      if (redirects >= MAX_REDIRECTS) {
        throw new EmailImageProxyError("TOO_MANY_REDIRECTS", "远程图片重定向次数过多");
      }
      let next: URL;
      try {
        next = new URL(location, currentUrl);
      } catch {
        throw new EmailImageProxyError("BAD_REDIRECT", "远程图片重定向地址无效");
      }
      currentUrl = parseTarget(next.toString());
      continue;
    }

    if (response.status !== 200) {
      throw new EmailImageProxyError("REMOTE_STATUS", `远程图片返回 ${response.status}`);
    }

    const filename = currentUrl.pathname.split("/").pop() ?? "";
    const contentType = resolveInlineImageContentType(
      typeof response.headers["content-type"] === "string"
        ? response.headers["content-type"]
        : "",
      filename,
      response.body
    );
    if (!contentType) {
      throw new EmailImageProxyError("UNSUPPORTED_IMAGE", "远程资源不是受支持的图片");
    }
    return { body: response.body, contentType };
  }

  throw new EmailImageProxyError("TOO_MANY_REDIRECTS", "远程图片重定向次数过多");
}
