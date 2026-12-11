export const EMAIL_IMAGE_PROXY_PATH = "/api/admin/email/images/proxy";

export function buildEmailImageProxyUrl(src: string): string {
  const decoded = src
    .replace(/&amp;/gi, "&")
    .replace(/&#0*38;/gi, "&")
    .replace(/&#x0*26;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/gi, "'");
  const absolute = decoded.startsWith("//") ? `https:${decoded}` : decoded;
  return `${EMAIL_IMAGE_PROXY_PATH}?url=${encodeURIComponent(absolute)}`;
}
