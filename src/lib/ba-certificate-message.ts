import { getStatusLabel } from "./admin-status";
import { SITE_URL } from "./site-url";

const ADMIN_LIST_PATH = "/admin/subsites/ba/certificates";

/** BA 证书通知总开关；未配置时默认开启（与每日扫描共用） */
export function isBaCertificateAlertEnabled(): boolean {
  const raw = process.env.BA_CERTIFICATE_ALERT_ENABLED;
  if (raw === undefined || raw === "") return true;
  return !["false", "0", "off", "no"].includes(raw.trim().toLowerCase());
}

function safe(value: string | null | undefined): string {
  // 结构化字段不转义 Markdown，避免把日期/证书编号中的 - 转成 \-
  return (
    String(value ?? "")
      .trim()
      .replace(/\s+/g, " ") || "-"
  );
}

export interface BaCertificatePendingReviewMessageInput {
  certNumber: string;
  companyName?: string | null;
  shopName?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  displayStatus?: string | null;
  submittedBy?: string | null;
  /** 可选来源说明，例如“BA 工作台”；主站后台提交时不传 */
  source?: string | null;
}

export interface BaCertificatePendingReviewMessage {
  title: string;
  lines: string[];
}

/**
 * 证书待审核通知的统一文案。
 * 主站后台提报和 BA 工作台提报共用，避免两处格式漂移。
 */
export function buildBaCertificatePendingReviewMessage(
  input: BaCertificatePendingReviewMessageInput
): BaCertificatePendingReviewMessage | null {
  const certNumber = input.certNumber?.trim();
  if (!certNumber) return null;

  const statusLabel = input.displayStatus
    ? getStatusLabel("baCertificate", input.displayStatus)
    : "待审核";
  const adminLink = `${SITE_URL}${ADMIN_LIST_PATH}?q=${encodeURIComponent(certNumber)}`;
  const lines = [
    `- 证书编号：${safe(certNumber)}`,
    `- 企业/店铺：${safe(input.companyName)} / ${safe(input.shopName)}`,
    `- 有效期：${safe(input.startDate)} ~ ${safe(input.endDate)}`,
    ...(input.submittedBy ? [`- 提交人：${safe(input.submittedBy)}`] : []),
    ...(input.source ? [`- 提交来源：${safe(input.source)}`] : []),
    `- 当前状态：${safe(statusLabel)}`,
    `- 管理端：${adminLink}`,
  ];

  return {
    title: "BA 证书待审核",
    lines,
  };
}
