/**
 * 富文本 HTML 服务端消毒
 * 用于管理员提交 description、requirements、文章正文等 HTML 字段入库前净化
 */
import DOMPurify from "isomorphic-dompurify";

// 仅保留基本格式标签
const ALLOWED_TAGS = [
  "p",
  "br",
  "ul",
  "ol",
  "li",
  "strong",
  "em",
  "u",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "a",
];

// 品牌动态正文：在基础标签之外允许引用、分隔线、图片与表格
const ARTICLE_ALLOWED_TAGS = [
  ...ALLOWED_TAGS,
  "s",
  "blockquote",
  "hr",
  "img",
  "figure",
  "figcaption",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
];

// a 标签只允许 href；文章图片额外允许 src/alt/width/height 等展示属性
const ALLOWED_ATTR = ["href"];
const ARTICLE_ALLOWED_ATTR = [
  ...ALLOWED_ATTR,
  "title",
  "src",
  "alt",
  "width",
  "height",
  "colspan",
  "rowspan",
  "loading",
  "decoding",
];

// 仅允许 http/https/mailto/tel 协议以及相对路径/锚点
const ALLOWED_URI_REGEXP = /^(?:(?:(?:f|ht)tps?|mailto|tel):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;

// 禁止所有事件处理器与样式/类名/ID 属性
const FORBIDDEN_ATTRS = [
  "style",
  "class",
  "id",
  "onclick",
  "onload",
  "onerror",
  "onmouseover",
  "onfocus",
  "onstart",
  "onabort",
  "onactivate",
  "onafterprint",
  "onafterscriptexecute",
  "onbeforeactivate",
  "onbeforecopy",
  "onbeforecut",
  "onbeforedeactivate",
  "onbeforepaste",
  "onbeforeprint",
  "onbeforescriptexecute",
  "onbeforeunload",
  "onblur",
  "onbounce",
  "oncanplay",
  "oncanplaythrough",
  "onchange",
  "oncontextmenu",
  "oncopy",
  "oncuechange",
  "oncut",
  "ondblclick",
  "ondeactivate",
  "ondrag",
  "ondragend",
  "ondragenter",
  "ondragleave",
  "ondragover",
  "ondragstart",
  "ondrop",
  "ondurationchange",
  "onemptied",
  "onended",
  "onformchange",
  "onforminput",
  "onhashchange",
  "oninput",
  "oninvalid",
  "onkeydown",
  "onkeypress",
  "onkeyup",
  "onlanguagechange",
  "onmessage",
  "onmousedown",
  "onmouseenter",
  "onmouseleave",
  "onmousemove",
  "onmouseout",
  "onmouseup",
  "onmousewheel",
  "onoffline",
  "ononline",
  "onpageshow",
  "onpaste",
  "onpause",
  "onplay",
  "onplaying",
  "onpopstate",
  "onprogress",
  "onratechange",
  "onreadystatechange",
  "onreset",
  "onresize",
  "onscroll",
  "onsearch",
  "onseeked",
  "onseeking",
  "onselect",
  "onselectionchange",
  "onselectstart",
  "onshow",
  "onstalled",
  "onstorage",
  "onsubmit",
  "onsuspend",
  "ontimeupdate",
  "ontoggle",
  "ontransitioncancel",
  "ontransitionend",
  "ontransitionrun",
  "ontransitionstart",
  "onunload",
  "onvolumechange",
  "onwaiting",
  "onwebkitanimationend",
  "onwebkitanimationiteration",
  "onwebkitanimationstart",
  "onwebkittransitionend",
  "onwheel",
];

function sanitizeWithConfig(html: string, allowedTags: string[], allowedAttr: string[]): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: allowedTags,
    ALLOWED_ATTR: allowedAttr,
    ALLOW_DATA_ATTR: false,
    FORBID_ATTR: FORBIDDEN_ATTRS,
    ALLOWED_URI_REGEXP,
    KEEP_CONTENT: true,
  });
}

/**
 * 消毒 HTML 字符串
 * - 仅保留基本格式标签
 * - 禁用 script/style/iframe/object/embed 等危险标签
 * - 禁用所有事件处理器属性
 * - a 标签 href 仅允许 http/https/mailto/tel，禁止 javascript:/data:/vbscript:
 */
export function sanitizeHtml(html: string | null | undefined): string {
  if (!html) return "";
  return sanitizeWithConfig(html, ALLOWED_TAGS, ALLOWED_ATTR);
}

const EMAIL_COMPOSE_ALLOWED_TAGS = [...ALLOWED_TAGS, "s", "strike", "code", "pre", "blockquote"];

export function sanitizeEmailComposeHtml(html: string | null | undefined): string {
  if (!html) return "";
  return sanitizeWithConfig(html, EMAIL_COMPOSE_ALLOWED_TAGS, ALLOWED_ATTR);
}

/**
 * 正文 HTML 无法直接交给 next/image 处理，这里为站内 <img> 补上浏览器原生懒加载/异步解码。
 * 图片本身仍会经过上传管线的压缩，封面图继续使用 next/image。
 */
function addArticleImageAttributes(html: string): string {
  return html.replace(/<img\b([^>]*?)(\/?)>/gi, (match, attrs: string, selfClosing: string) => {
    let extra = "";
    if (!/\bloading\s*=/i.test(attrs)) extra += ' loading="lazy"';
    if (!/\bdecoding\s*=/i.test(attrs)) extra += ' decoding="async"';
    return extra ? `<img${attrs}${extra}${selfClosing}>` : match;
  });
}

/**
 * 消毒品牌动态文章正文。
 * 相比通用 sanitizeHtml，额外允许图片、引用、分隔线与表格（不含任何内联样式/事件）。
 */
export function sanitizeArticleHtml(html: string | null | undefined): string {
  if (!html) return "";
  return addArticleImageAttributes(
    sanitizeWithConfig(html, ARTICLE_ALLOWED_TAGS, ARTICLE_ALLOWED_ATTR)
  );
}

/**
 * 富文本 HTML → 纯文本（保留段落与列表结构）
 *
 * 供纯文本消费方使用（如微信小程序的 <view> 渲染，不支持 HTML 标签）。
 * 输入已由 sanitizeHtml 消毒（标签集受限：p/br/ul/ol/li/strong/em/u/h/a），
 * 此处按结构转换：块级闭合与 <br> → 换行；<li> → "• " 项目符号；
 * <a> 保留链接文字丢弃地址；并解码常见 HTML 实体、压缩多余空白。
 */
export function htmlToPlainText(html: string | null | undefined): string {
  if (!html) return "";

  let text = html;
  // 链接保留文字（丢弃地址；[\s\S] 兼容多行内容，避免依赖 dotAll 标志）
  text = text.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, "$1");
  // 列表项前缀
  text = text.replace(/<li\b[^>]*>/gi, "• ");
  // 块级闭合 → 换行
  text = text.replace(/<\/(p|div|h[1-6]|li|ul|ol|blockquote|tr|table)>/gi, "\n");
  // <br> → 换行
  text = text.replace(/<br\b[^>]*\/?>/gi, "\n");
  // 其余标签整体移除
  text = text.replace(/<[^>]*>/g, "");
  // 解码常见实体（&amp; 最后处理，避免二次解码）
  text = text
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&");

  // 逐行规范化空白并折叠连续空行
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
