/**
 * 头像 URL 校验（客户端/服务端共用，无环境副作用）
 *
 * 允许站内 /images、/uploads 路径，以及官网和自有 OSS/CDN 的 HTTPS 地址。
 * 社交头像需先镜像到自有存储，历史第三方热链直接回退默认头像。
 */
function getConfiguredHosts(): Set<string> {
  return new Set(
    [
      "nihplod.cn",
      "www.nihplod.cn",
      "smart.nihplod.cn",
      process.env.NEXT_PUBLIC_APP_URL,
      process.env.NEXT_PUBLIC_BASE_URL,
      process.env.NEXT_PUBLIC_WWW_URL,
      process.env.NEXT_PUBLIC_AVATAR_OSS_HOST,
    ].flatMap((raw) => {
      if (!raw) return [];
      try {
        return [new URL(raw.includes("://") ? raw : `https://${raw}`).host.toLowerCase()];
      } catch {
        return [];
      }
    })
  );
}

/** 社交平台头像域（登录时需镜像到自有存储，主站不直接渲染） */
const SOCIAL_AVATAR_HOSTS = [
  "qlogo.cn",
  "weixin.qq.com",
  "douyinpic.com",
  "douyincdn.com",
  "douyinstatic.com",
  "byteimg.com",
  "ibytedtos.com",
  "snssdk.com",
  "pstatp.com",
  "bytedance.com",
] as const;

export function isSocialAvatarHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return SOCIAL_AVATAR_HOSTS.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

export function isSocialAvatarUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    return isSocialAvatarHost(url.hostname);
  } catch {
    return false;
  }
}

export function isInternalAvatarPath(raw: string): boolean {
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return false;
  if (raw.includes("..")) return false;
  return raw.startsWith("/images/") || raw.startsWith("/uploads/");
}

export function isAllowedAvatarUrl(raw: string): boolean {
  if (isInternalAvatarPath(raw)) return true;
  try {
    const url = new URL(raw);
    const isDevLoopback =
      process.env.NODE_ENV !== "production" &&
      url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname.toLowerCase());
    if (url.protocol !== "https:" && !isDevLoopback) return false;
    return getConfiguredHosts().has(url.host.toLowerCase());
  } catch {
    return false;
  }
}

export function isRenderableAvatarUrl(raw: string | null | undefined): raw is string {
  return Boolean(raw && isAllowedAvatarUrl(raw));
}
