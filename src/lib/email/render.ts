import DOMPurify from "isomorphic-dompurify";
import { buildEmailImageProxyUrl } from "@/lib/email/image-proxy-links";

const ALLOWED_TAGS = [
  "a",
  "abbr",
  "b",
  "big",
  "blockquote",
  "br",
  "caption",
  "center",
  "code",
  "col",
  "colgroup",
  "dd",
  "div",
  "dl",
  "dt",
  "em",
  "font",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "li",
  "ol",
  "p",
  "pre",
  "s",
  "small",
  "span",
  "strike",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
];

const BLOCKED_IMAGE_PLACEHOLDER = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="72"><rect width="100%" height="100%" fill="#f3f4f6"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="#9ca3af" font-family="sans-serif" font-size="14">图片已屏蔽</text></svg>'
)}`;

const ALLOWED_ATTR = [
  "align",
  "alt",
  "background",
  "bgcolor",
  "border",
  "cellpadding",
  "cellspacing",
  "color",
  "colspan",
  "face",
  "height",
  "href",
  "rel",
  "rowspan",
  "size",
  "src",
  "style",
  "target",
  "title",
  "valign",
  "width",
];

export interface EmailInlineAttachment {
  id: string;
  contentId: string | null;
  /** 已解析的图片 URL；缺省回退到受控附件接口 */
  url?: string;
}

interface RenderEmailOptions {
  html?: string | null;
  text?: string | null;
  allowRemoteImages?: boolean;
  /** 远程图片改为同源代理加载，避免混合内容与父页 CSP 限制 */
  proxyRemoteImages?: boolean;
  inlineAttachments?: EmailInlineAttachment[];
  /** 当前管理端 origin，用于 srcdoc 内的 base href */
  baseUrl?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeContentId(value: string): string {
  const stripped = value
    .replace(/^cid:/i, "")
    .replace(/^</, "")
    .replace(/>$/, "")
    .trim();
  try {
    return decodeURIComponent(stripped).toLowerCase();
  } catch {
    return stripped.toLowerCase();
  }
}

function buildInlineUrlMap(
  inlineAttachments: readonly EmailInlineAttachment[]
): Map<string, string> {
  const byContentId = new Map<string, string>();
  for (const attachment of inlineAttachments) {
    if (!attachment.contentId) continue;
    byContentId.set(
      normalizeContentId(attachment.contentId),
      attachment.url ??
        `/api/admin/email/attachments/${encodeURIComponent(attachment.id)}?inline=1`
    );
  }
  return byContentId;
}

function rewriteStyleUrls(
  styleValue: string,
  allowRemoteImages: boolean,
  proxyRemoteImages: boolean,
  byContentId: Map<string, string>
): string {
  return styleValue.replace(
    /url\(\s*(?:'([^']*)'|"([^"]*)"|([^)]*))\s*\)/gi,
    (match, singleQuoted, doubleQuoted, unquoted) => {
      const url = (singleQuoted ?? doubleQuoted ?? unquoted ?? "").trim();
      if (!url) return "none";
      if (/^data:image\//i.test(url)) return match;
      if (/^cid:/i.test(url)) {
        const resolved = byContentId.get(normalizeContentId(url));
        return resolved ? `url("${resolved.replace(/"/g, "%22")}")` : "none";
      }
      if (/^(?:https?:)?\/\//i.test(url)) {
        if (!allowRemoteImages) return "none";
        if (proxyRemoteImages) {
          return `url("${buildEmailImageProxyUrl(url).replace(/"/g, "%22")}")`;
        }
        return match;
      }
      return "none";
    }
  );
}

function sanitizeHtmlFragment(html: string): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    FORBID_TAGS: [
      "script",
      "iframe",
      "object",
      "embed",
      "form",
      "input",
      "button",
      "link",
      "base",
      "meta",
      "svg",
      "math",
    ],
  });
}

function rewriteBackgroundAttributes(
  html: string,
  allowRemoteImages: boolean,
  proxyRemoteImages: boolean,
  byContentId: Map<string, string>
): string {
  return html.replace(
    /\sbackground\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    (match, _raw, doubleQuoted, singleQuoted, unquoted) => {
      const url = (doubleQuoted ?? singleQuoted ?? unquoted ?? "").trim();
      if (!url) return "";
      if (/^data:image\//i.test(url)) return ` background="${escapeHtml(url)}"`;
      if (/^cid:/i.test(url)) {
        const resolved = byContentId.get(normalizeContentId(url));
        return resolved ? ` background="${escapeHtml(resolved)}"` : "";
      }
      if (/^(?:https?:)?\/\//i.test(url)) {
        if (!allowRemoteImages) return "";
        const next = proxyRemoteImages ? buildEmailImageProxyUrl(url) : url;
        return ` background="${escapeHtml(next)}"`;
      }
      return "";
    }
  );
}

function applyStyleAndAttributePolicy(
  html: string,
  allowRemoteImages: boolean,
  proxyRemoteImages: boolean,
  byContentId: Map<string, string>
): string {
  const withoutSrcset = html.replace(
    /\s(?:srcset|imagesrcset)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi,
    ""
  );
  const withBackgrounds = rewriteBackgroundAttributes(
    withoutSrcset,
    allowRemoteImages,
    proxyRemoteImages,
    byContentId
  );
  return withBackgrounds.replace(
    /\sstyle\s*=\s*("([^"]*)"|'([^']*)')/gi,
    (match, _raw, doubleQuoted, singleQuoted) => {
      const value: string = typeof doubleQuoted === "string" ? doubleQuoted : (singleQuoted ?? "");
      const next = rewriteStyleUrls(
        value,
        allowRemoteImages,
        proxyRemoteImages,
        byContentId
      );
      return ` style="${next.replace(/"/g, "&quot;")}"`;
    }
  );
}

function applyLinkPolicy(html: string): string {
  return html.replace(/<a\b([^>]*)>/gi, (match, attrs: string) => {
    const hrefMatch = attrs.match(/\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!hrefMatch) return match;

    const href: string = (hrefMatch[2] ?? hrefMatch[3] ?? hrefMatch[4] ?? "").trim();
    const allowed = /^(?:https?:|mailto:|tel:|#|\/(?!\/))/i.test(href);
    let next = attrs.replace(/\s(?:target|rel)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
    if (!allowed) {
      next = next.replace(/\s(?:href)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i, "");
      return `<a${next}>`;
    }
    next += ' target="_blank" rel="noopener noreferrer"';
    return `<a${next}>`;
  });
}

function applyImagePolicy(
  html: string,
  allowRemoteImages: boolean,
  proxyRemoteImages: boolean,
  byContentId: Map<string, string>
): string {
  return html.replace(/<img\b([^>]*)>/gi, (match, attrs: string) => {
    const srcMatch = attrs.match(/\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!srcMatch) {
      return `<img${attrs} src="${BLOCKED_IMAGE_PLACEHOLDER}" data-blocked-image="1" alt="图片不可用">`;
    }
    const src: string = (srcMatch[2] ?? srcMatch[3] ?? srcMatch[4] ?? "").trim();
    const withoutSrc = attrs.replace(/\s(?:src)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i, "");

    if (/^cid:/i.test(src)) {
      const attachmentUrl = byContentId.get(normalizeContentId(src));
      if (!attachmentUrl) {
        return `<img${withoutSrc} src="${BLOCKED_IMAGE_PLACEHOLDER}" alt="[cid:image]" data-blocked-image="1">`;
      }
      return `<img${withoutSrc} src="${escapeHtml(attachmentUrl)}">`;
    }
    if (/^data:image\//i.test(src)) {
      return `<img${withoutSrc} src="${src.replace(/"/g, "&quot;")}">`;
    }
    if (/^(?:https?:)?\/\//i.test(src)) {
      if (allowRemoteImages) {
        const nextSrc = proxyRemoteImages ? buildEmailImageProxyUrl(src) : src;
        return `<img${withoutSrc} src="${escapeHtml(nextSrc)}">`;
      }
      return `<img${withoutSrc} src="${BLOCKED_IMAGE_PLACEHOLDER}" data-blocked-image="1" data-remote-src="${escapeHtml(src)}" alt="图片已屏蔽">`;
    }
    return `<img${withoutSrc} src="${BLOCKED_IMAGE_PLACEHOLDER}" data-blocked-image="1" alt="图片已屏蔽">`;
  });
}

export function renderEmailHtmlDocument(options: RenderEmailOptions): string {
  const allowRemoteImages = options.allowRemoteImages === true;
  const inlineAttachments = options.inlineAttachments ?? [];
  const byContentId = buildInlineUrlMap(inlineAttachments);
  const html = options.html?.trim();
  const text = options.text?.trim();

  let body: string;
  if (html) {
    const sanitized = sanitizeHtmlFragment(html);
    const styled = applyStyleAndAttributePolicy(
      sanitized,
      allowRemoteImages,
      options.proxyRemoteImages === true,
      byContentId
    );
    const linked = applyLinkPolicy(styled);
    body = applyImagePolicy(
      linked,
      allowRemoteImages,
      options.proxyRemoteImages === true,
      byContentId
    );
  } else {
    body = `<pre style="white-space:pre-wrap;word-break:break-word;font-family:inherit;margin:0">${escapeHtml(text ?? "")}</pre>`;
  }

  const imgSrc =
    allowRemoteImages && options.proxyRemoteImages !== true
      ? "'self' data: https: http:"
      : "'self' data:";
  const csp = `default-src 'none'; img-src ${imgSrc}; style-src 'unsafe-inline'; font-src data:; media-src 'none'; connect-src 'none'; frame-src 'none'; base-uri 'self';`;
  const baseHref = options.baseUrl?.trim()
    ? `${options.baseUrl.trim().replace(/\/+$/, "")}/`
    : null;
  const baseTag = baseHref
    ? `<base href="${escapeHtml(baseHref)}" target="_blank">`
    : `<base target="_blank">`;

  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1">${baseTag}</head><body>${body}</body></html>`;
}

export function buildEmailSnippet(
  text: string | null | undefined,
  html: string | null | undefined
): string {
  const source =
    text?.trim() ||
    html
      ?.replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim() ||
    "";
  return source.slice(0, 200);
}
