/**
 * 品牌动态图片 URL 归属校验。
 *
 * 与产品图片（product-media.ts）同一安全模型：
 * - 只允许站内文章上传目录、站点静态图片目录，或自有 OSS 的对应前缀
 * - 拒绝 blob:、协议相对 URL、外链图片（CSP img-src 也不允许外链）
 * - 文章不自动删除图片，因此不做跨文章占用检查
 */
import DOMPurify from "isomorphic-dompurify";
import { getOSSPublicDomain } from "@/lib/ali-oss";

const LOCAL_ARTICLE_PREFIXES = ["/uploads/articles/", "/uploads/images/", "/images/"];
const REMOTE_ARTICLE_PREFIXES = ["/articles/", "/images/"];

function getOssHost(): string | null {
  try {
    return new URL(getOSSPublicDomain()).host;
  } catch {
    return null;
  }
}

function safeDecodePathname(pathname: string): string | null {
  try {
    const decoded = decodeURIComponent(pathname);
    if (decoded.includes("..") || decoded.includes("\\")) return null;
    return decoded;
  } catch {
    return null;
  }
}

function matchesManagedUrl(
  raw: string,
  localPrefixes: readonly string[],
  remotePrefixes: readonly string[]
): boolean {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return false;
  if (value.startsWith("blob:")) return false;
  if (value.startsWith("//")) return false;

  if (value.startsWith("/")) {
    try {
      const parsed = new URL(value, "http://localhost");
      if (parsed.host !== "localhost") return false;
      const pathname = safeDecodePathname(parsed.pathname);
      if (!pathname) return false;
      return localPrefixes.some((prefix) => pathname.startsWith(prefix));
    } catch {
      return false;
    }
  }

  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    const ossHost = getOssHost();
    if (!ossHost || url.host !== ossHost) return false;
    const pathname = safeDecodePathname(url.pathname);
    if (!pathname) return false;
    return remotePrefixes.some((prefix) => pathname.startsWith(prefix));
  } catch {
    return false;
  }
}

export function isManagedArticleImageUrl(raw: string): boolean {
  return matchesManagedUrl(raw, LOCAL_ARTICLE_PREFIXES, REMOTE_ARTICLE_PREFIXES);
}

/**
 * 提取正文 HTML 中所有 <img src="...">。
 * 通过 DOM 解析而不是正则，避免属性值中包含 `>` / `<img` 时误判或漏判。
 */
export function collectArticleContentImageUrls(html: string | null | undefined): string[] {
  if (!html) return [];
  const clean = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ["img"],
    ALLOWED_ATTR: ["src"],
    RETURN_DOM: true,
  }) as unknown as HTMLElement;
  const urls = Array.from(clean.querySelectorAll("img"))
    .map((image) => image.getAttribute("src")?.trim() ?? "")
    .filter(Boolean);
  return Array.from(new Set(urls));
}

/**
 * 返回第一个不合法的图片 URL；全部合法时返回 null。
 */
export function findInvalidArticleImageUrl(input: {
  coverImage?: string | null;
  content?: string | null;
}): string | null {
  const cover = input.coverImage?.trim();
  if (cover && !isManagedArticleImageUrl(cover)) return cover;

  for (const url of collectArticleContentImageUrls(input.content)) {
    if (!isManagedArticleImageUrl(url)) return url;
  }
  return null;
}
