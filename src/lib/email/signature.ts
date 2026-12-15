/**
 * 公司邮件签名（与 Co-data `src/codata/email_signature.py` 完全对齐）。
 *
 * - 文字版：`--` 分隔线 + 品牌 / 官网 / 联系 / 微信 / 地址 / 底部说明；
 * - HTML 版：Logo 左（100px）+ 信息右，强调色链接，margin-top:26px；
 * - 默认值与 Co-data 当前生效的签名一致（管理员可在 admin/email 修改）。
 *
 * 本模块不依赖服务端环境，正文渲染与前端预览共用同一套逻辑。
 */

const ACCENT_PATTERN = /^#[0-9a-fA-F]{6}$/;

/** 与 Co-data 同一个 NIHPLOD 品牌 Logo 文件（SHA256 完全一致） */
export const EMAIL_SIGNATURE_LOGO_PATH = "/images/NIHPLOD-logo.png";

export interface EmailSignatureConfig {
  enabled: boolean;
  brandName: string;
  tagline: string;
  website: string;
  contactEmail: string;
  contactPhone: string;
  contactWechat: string;
  address: string;
  footerText: string;
  accentColor: string;
}

/** Co-data 当前签名：NIHPLOD 旎柏 / pr@nihplod.cn / 上海地址 / #00263e */
export const DEFAULT_EMAIL_SIGNATURE: EmailSignatureConfig = {
  enabled: true,
  brandName: "NIHPLOD 旎柏",
  tagline: "",
  website: "https://nihplod.cn/",
  contactEmail: "pr@nihplod.cn",
  contactPhone: "",
  contactWechat: "",
  address: "上海市普陀区大渡河路 1460 号（信泰中心）T3 栋 610 室",
  footerText: "",
  accentColor: "#00263e",
};

export function normalizeSignatureAccent(value: unknown): string {
  const text = String(value ?? "").trim();
  return ACCENT_PATTERN.test(text) ? text.toLowerCase() : "#1c1917";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** 纯文本签名（与 Co-data `render_signature_text` 一致） */
export function renderEmailSignatureText(config: EmailSignatureConfig): string {
  const lines: string[] = [];
  const brand = config.brandName.trim();
  const tagline = config.tagline.trim();
  const website = config.website.trim();
  const email = config.contactEmail.trim();
  const phone = config.contactPhone.trim();
  const wechat = config.contactWechat.trim();
  const address = config.address.trim();
  const footer = config.footerText.trim();

  if (brand) lines.push(brand);
  if (tagline) lines.push(tagline);
  if (website) lines.push(`中国官网：${website}`);
  const contact = [email, phone].filter(Boolean).join(" · ");
  if (contact) lines.push(`联系：${contact}`);
  if (wechat) lines.push(`微信：${wechat}`);
  if (address) lines.push(address);
  if (footer) lines.push(footer);
  return lines.length > 0 ? `--\n${lines.join("\n")}` : "";
}

/** HTML 签名（与 Co-data `_signature_html` 一致） */
export function renderEmailSignatureHtml(
  config: EmailSignatureConfig,
  options: { logoUrl?: string | null } = {}
): string {
  const logoUrl = options.logoUrl?.trim() || "";
  const brand = escapeHtml(config.brandName.trim());
  const tagline = escapeHtml(config.tagline.trim()).replace(/\n/g, "<br>");
  const website = config.website.trim();
  const email = config.contactEmail.trim();
  const phone = escapeHtml(config.contactPhone.trim());
  const wechat = escapeHtml(config.contactWechat.trim());
  const address = escapeHtml(config.address.trim()).replace(/\n/g, "<br>");
  const footer = escapeHtml(config.footerText.trim()).replace(/\n/g, "<br>");
  const accent = normalizeSignatureAccent(config.accentColor);

  const contactParts: string[] = [];
  if (website) {
    const safeWebsite = escapeHtml(website);
    let isHttpUrl = false;
    try {
      const parsed = new URL(website);
      isHttpUrl = parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      isHttpUrl = false;
    }
    contactParts.push(
      isHttpUrl
        ? "中国官网：<a href=\"" +
            safeWebsite +
            `" style="color:${accent};text-decoration:none;word-break:break-all;">` +
            safeWebsite +
            "</a>"
        : `中国官网：${safeWebsite}`
    );
  }
  if (email) {
    const safeEmail = escapeHtml(email);
    contactParts.push(
      '邮箱：<a href="mailto:' +
        safeEmail +
        `" style="color:${accent};text-decoration:none;">` +
        safeEmail +
        "</a>"
    );
  }
  if (phone) contactParts.push(`电话：${phone}`);
  if (wechat) contactParts.push(`微信：${wechat}`);

  const details: string[] = [];
  if (!logoUrl && brand) {
    details.push(
      '<div style="margin:0 0 4px 0;font-size:16px;line-height:1.4;' +
        `font-weight:600;color:#1c1917;">${brand}</div>`
    );
  }
  if (tagline) {
    details.push(
      '<div style="margin:0 0 6px 0;font-size:13px;line-height:1.5;' +
        `color:#57534e;">${tagline}</div>`
    );
  }
  if (contactParts.length > 0) {
    details.push(
      '<div style="font-size:12px;line-height:1.8;color:#57534e;">' +
        contactParts.join(" &nbsp;·&nbsp; ") +
        "</div>"
    );
  }
  if (address) {
    details.push(
      '<div style="margin-top:5px;font-size:12px;line-height:1.6;' +
        `color:#78716c;">${address}</div>`
    );
  }
  if (footer) {
    details.push(
      '<div style="margin-top:5px;font-size:11px;line-height:1.6;' +
        `color:#a8a29e;">${footer}</div>`
    );
  }
  if (logoUrl && details.length === 0 && brand) {
    details.push(`<div style="font-size:13px;line-height:1.5;color:#57534e;">${brand}</div>`);
  }

  const content = logoUrl
    ? '<table role="presentation" width="100%" cellpadding="0" ' +
      'cellspacing="0" border="0"><tr>' +
      '<td width="100" valign="middle" style="width:100px;padding:0 18px 0 0;">' +
      `<img src="${escapeHtml(logoUrl)}" ` +
      `alt="${brand || "公司 Logo"}" width="100" ` +
      'style="display:block;width:100px;max-width:100%;height:auto;' +
      'border:0;margin:0;">' +
      "</td>" +
      '<td valign="middle">' +
      details.join("") +
      "</td>" +
      "</tr></table>"
    : details.join("");

  return `<div style="margin-top:26px;">${content}</div>`;
}

/** 无 HTML 正文时按 Co-data 的段落规则生成 HTML */
function bodyTextToHtml(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return "";
  return normalized
    .split(/\n\s*\n/)
    .filter((part) => part.trim())
    .map(
      (part) =>
        '<p style="margin:0 0 16px 0;">' + escapeHtml(part.trim()).replace(/\n/g, "<br>") + "</p>"
    )
    .join("");
}

/**
 * 组装带签名的正文：文字版始终追加；HTML 版追加签名块（无 HTML 时由纯文本生成）。
 * 不包含 Co-data 的营销邮件外框/退订说明（admin/email 为内部邮箱客户端）。
 */
export function buildSignedEmailBody(input: {
  text: string;
  html?: string | null;
  addSignature: boolean;
  config: EmailSignatureConfig;
  logoUrl: string;
}): { text: string; html: string | null } {
  const html = input.html?.trim() ? input.html : null;
  if (!input.addSignature || !input.config.enabled) {
    return { text: input.text, html };
  }

  const signatureText = renderEmailSignatureText(input.config);
  const text = signatureText ? `${input.text.replace(/\s+$/, "")}\n\n${signatureText}` : input.text;
  const signatureHtml = renderEmailSignatureHtml(input.config, {
    logoUrl: input.logoUrl,
  });
  const baseHtml = html ?? bodyTextToHtml(input.text);
  return { text, html: `${baseHtml}${signatureHtml}` };
}
