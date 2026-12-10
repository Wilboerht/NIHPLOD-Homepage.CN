import DOMPurify from "isomorphic-dompurify";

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

const ALLOWED_ATTR = [
  "align",
  "alt",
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
}

interface RenderEmailOptions {
  html?: string | null;
  text?: string | null;
  allowRemoteImages?: boolean;
  inlineAttachments?: EmailInlineAttachment[];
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
  return value.replace(/^cid:/i, "").replace(/^</, "").replace(/>$/, "").trim().toLowerCase();
}

function rewriteStyleUrls(styleValue: string): string {
  return styleValue.replace(/url\(\s*(?:'[^']*'|"[^"]*"|[^)]*)\s*\)/gi, "none");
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

function applyStyleAndAttributePolicy(html: string, allowRemoteImages: boolean): string {
  const withoutSrcset = html.replace(
    /\s(?:srcset|imagesrcset|background)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi,
    ""
  );
  return withoutSrcset.replace(
    /\sstyle\s*=\s*("([^"]*)"|'([^']*)')/gi,
    (match, _raw, doubleQuoted, singleQuoted) => {
      const value: string = typeof doubleQuoted === "string" ? doubleQuoted : (singleQuoted ?? "");
      const next = allowRemoteImages ? value : rewriteStyleUrls(value);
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
  inlineAttachments: EmailInlineAttachment[]
): string {
  const byContentId = new Map<string, string>();
  for (const attachment of inlineAttachments) {
    if (!attachment.contentId) continue;
    byContentId.set(normalizeContentId(attachment.contentId), attachment.id);
  }

  return html.replace(/<img\b([^>]*)>/gi, (match, attrs: string) => {
    const srcMatch = attrs.match(/\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!srcMatch) return match;
    const src: string = (srcMatch[2] ?? srcMatch[3] ?? srcMatch[4] ?? "").trim();
    const withoutSrc = attrs.replace(/\s(?:src)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i, "");

    if (/^cid:/i.test(src)) {
      const attachmentId = byContentId.get(normalizeContentId(src));
      if (!attachmentId) return `<img${withoutSrc} alt="[cid:image]" data-blocked-image="1">`;
      return `<img${withoutSrc} src="/api/admin/email/attachments/${encodeURIComponent(attachmentId)}?inline=1">`;
    }
    if (/^data:image\//i.test(src)) {
      return `<img${withoutSrc} src="${src.replace(/"/g, "&quot;")}">`;
    }
    if (/^https?:/i.test(src)) {
      if (allowRemoteImages) {
        return `<img${withoutSrc} src="${src.replace(/"/g, "&quot;")}">`;
      }
      return `<img${withoutSrc} data-blocked-image="1" data-remote-src="${escapeHtml(src)}" alt="图片已屏蔽">`;
    }
    return `<img${withoutSrc} data-blocked-image="1" alt="图片已屏蔽">`;
  });
}

export function renderEmailHtmlDocument(options: RenderEmailOptions): string {
  const allowRemoteImages = options.allowRemoteImages === true;
  const inlineAttachments = options.inlineAttachments ?? [];
  const html = options.html?.trim();
  const text = options.text?.trim();

  let body: string;
  if (html) {
    const sanitized = sanitizeHtmlFragment(html);
    const styled = applyStyleAndAttributePolicy(sanitized, allowRemoteImages);
    const linked = applyLinkPolicy(styled);
    body = applyImagePolicy(linked, allowRemoteImages, inlineAttachments);
  } else {
    body = `<pre style="white-space:pre-wrap;word-break:break-word;font-family:inherit;margin:0">${escapeHtml(text ?? "")}</pre>`;
  }

  const imgSrc = allowRemoteImages ? "'self' data: https: http:" : "'self' data:";
  const csp = `default-src 'none'; img-src ${imgSrc}; style-src 'unsafe-inline'; font-src data:; media-src 'none'; connect-src 'none'; frame-src 'none';`;

  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1"><base target="_blank"></head><body>${body}</body></html>`;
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
