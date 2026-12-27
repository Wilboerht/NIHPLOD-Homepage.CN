/**
 * 审计日志服务
 * 记录管理端关键操作，便于追溯和合规审计
 */
import { randomUUID } from "crypto";
import { prisma } from "./prisma";
import { getClientIP } from "./client-ip";
import { Prisma } from "@/generated/prisma/client";
import type { AuditActorType, AuditOutcome } from "@/generated/prisma/client";
import { apiConsole } from "@/lib/logger";
import { BA_SSO_ACTION_ALIASES } from "./audit-labels";
import { getAuditActionMeta, type AuditCategory, type AuditRiskLevel } from "./audit-registry";
import { AUDIT_CHAIN_VERSION, getAuditIntegrityKeyVersion, prepareAuditChain } from "./audit-chain";

function sanitizeUserAgent(ua: string | null): string | null {
  if (!ua) return null;
  return ua.replace(/[<>]/g, "").slice(0, 500);
}

export type AuditAction =
  | "login"
  | "logout"
  | "ship_order"
  | "update_order"
  | "refund_approve"
  | "refund_reject"
  | "create_admin"
  | "update_admin"
  | "delete_admin"
  | "unlock_admin_login"
  | "admin_anonymized"
  | "create_product"
  | "update_product"
  | "delete_product"
  | "batch_product"
  | "sync_products_to_advisor"
  | "create_category"
  | "update_category"
  | "delete_category"
  | "create_job"
  | "update_job"
  | "delete_job"
  | "batch_job"
  | "create_article"
  | "update_article"
  | "delete_article"
  | "delete_article_media"
  | "delete_uploaded_media"
  | "admin_upload_spent_proof"
  | "create_collection"
  | "update_collection"
  | "delete_collection"
  | "update_application"
  | "application_user_link"
  | "delete_application"
  | "create_application_folder"
  | "update_application_folder"
  | "delete_application_folder"
  | "reorder_categories"
  | "update_message"
  | "message_user_link"
  | "delete_message"
  | "batch_message"
  | "message_sensitive_view"
  | "create_coupon"
  | "update_coupon"
  | "delete_coupon"
  | "batch_coupon"
  | "run_cron_task"
  | "user_login"
  | "user_logout"
  | "user_register"
  | "user_reset_password"
  | "user_wechat_bind"
  | "user_oauth_revoke"
  | "user_phone_changed"
  | "device_force_logout"
  | "user_status_change"
  | "user_deleted"
  | "user_detail_view"
  | "user_detail_sensitive_view"
  | "user_consent_view"
  | "advisor_user_view"
  | "advisor_user_update"
  | "advisor_diary_view"
  | "advisor_diary_upsert"
  | "advisor_diary_delete"
  | "advisor_report_view"
  | "advisor_profile_view"
  | "advisor_conversation_view"
  | "advisor_conversation_tag"
  | "advisor_conversation_note"
  | "advisor_quick_reply_manage"
  | "advisor_conversation_claim"
  | "advisor_conversation_release"
  | "advisor_conversation_transfer"
  | "advisor_conversation_reply"
  | "advisor_conversation_close"
  | "advisor_conversation_resume_ai"
  | "advisor_ai_consent_granted"
  | "advisor_ai_consent_revoked"
  | "application_detail_view"
  | "application_sensitive_view"
  | "resume_download"
  | "step_up_granted"
  | "user_birthday_update"
  | "user_password_reset"
  | "user_identity_unbind"
  | "user_identity_bind"
  | "user_profile_admin_update"
  | "user_nickname_blocked"
  | "user_nickname_update"
  | "user_address_admin_create"
  | "user_address_admin_update"
  | "user_address_admin_delete"
  | "user_accounts_merge"
  | "user_devices_view"
  | "user_device_revoke"
  | "user_points_adjust"
  | "points_internal_sync"
  | "points_internal_grant"
  | "points_internal_redeem"
  | "points_internal_refund"
  | "point_redemption_auto_cancel"
  | "point_invariant_check"
  | "update_vip_benefit"
  | "reset_vip_benefit"
  | "submit_spent_adjustment"
  | "admin_create_spent_adjustment"
  | "approve_spent_adjustment"
  | "reject_spent_adjustment"
  | "undo_spent_adjustment"
  | "import_spent_records"
  | "undo_spent_import"
  | "point_gift_create"
  | "point_gift_update"
  | "point_redemption_fulfill"
  | "point_redemption_waybill_update"
  | "point_redemption_recipient_update"
  | "point_redemption_cancel"
  | "point_redemption_refund"
  | "point_redemption_confirm"
  | "point_redemption_after_sales_request"
  | "point_redemption_return_shipment"
  | "point_redemption_after_sales_review"
  | "point_redemption_return_receive"
  | "point_redemption_after_sales_close"
  | "create_point_campaign"
  | "update_point_campaign"
  | "delete_point_campaign"
  | "oauth_client_create"
  | "oauth_client_update"
  | "oauth_client_delete"
  | "oauth_client_rotate_secret"
  | "oauth_client_test"
  | "oauth_consent_revoke"
  | "oauth_session_terminate"
  | "webhook_failure_retry"
  | "webhook_failure_delete"
  | "notification_outbox_retry"
  | "notification_outbox_drop"
  | "alert_delivery_failed"
  | "admin_alert_sent"
  | "system_alert_dismissed"
  | "system_alert_restored"
  | "system_alert_export"
  | "wecom_route_update"
  | "wecom_route_test"
  | "user_set_password"
  | "admin_login"
  | "admin_logout"
  | "admin_totp_recovery_issued"
  | "admin_totp_recovery_used"
  | "admin_totp_backup_regenerate"
  | "admin_totp_rebind_started"
  | "admin_totp_rebind_verified"
  | "refresh_token_reuse_detected"
  | "sso_audit_export"
  | "user_export"
  | "audit_log_export"
  | "account_deletion_request"
  | "account_deletion_cancel"
  | "account_deletion_execute"
  | "account_deletion_retry"
  | "account_deletion_points_repair"
  | "admin_sso_authorize"
  | "admin_sso_token"
  | "admin_sso_status_sync"
  | "admin_sso_denied"
  | "ba_admin_sso_authorize"
  | "ba_admin_sso_token"
  | "ba_admin_sso_status_sync"
  | "ba_admin_sso_denied"
  | "ba_complaint_status_update"
  | "ba_complaint_delete"
  | "ba_complaint_alert_manual_retry"
  | "ba_emergency_password_reset"
  | "ba_certificate_submit"
  | "ba_certificate_issue"
  | "ba_certificate_update"
  | "ba_certificate_reject"
  | "ba_certificate_revoke"
  | "ba_certificate_delete"
  | "ba_certificate_download"
  | "ba_certificate_seal_upload"
  | "ba_certificate_view"
  | "ba_certificate_preview"
  | "ba_complaint_view"
  | "ba_step_up_ticket_issued"
  | "ba_step_up_ticket_denied"
  | "admin_sso_logout"
  | "break_glass_view"
  | "admin_login_failed"
  | "admin_totp_failed"
  | "admin_totp_reset_cli"
  | "amap_config_view"
  | "spent_receipt_view"
  | "spent_proof_public_purge"
  | "spent_proof_orphan_purge"
  | "spent_import_preview"
  | "point_redemption_pii_view"
  | "point_redemption_export"
  | "points_ledger_export"
  | "spent_adjustment_export"
  | "application_list_view"
  | "audit_log_view"
  | "audit_log_detail_view"
  | "sso_audit_view"
  | "step_up_failed"
  | "audit_integrity_verify"
  | "audit_retention_request"
  | "audit_retention_execute"
  | "audit_legal_hold_create"
  | "audit_legal_hold_release"
  | "admin_approval_requested"
  | "admin_approval_approved"
  | "admin_approval_rejected"
  | "admin_approval_cancelled"
  | "admin_approval_expired"
  | "admin_approval_retried"
  | "admin_approval_reassigned"
  | "admin_approval_executed"
  | "admin_approval_execution_failed"
  | "admin_approval_stale"
  | "admin_approval_result_unknown"
  | "legal_document_published"
  | "legal_document_draft_saved"
  | "legal_document_draft_discarded"
  | "legal_document_version_restored"
  | "legal_document_seeded"
  | "email_send"
  | "email_send_persistence_repair"
  | "email_account_create"
  | "email_account_update"
  | "email_account_disable"
  | "email_account_test"
  | "email_settings_update"
  | "email_admin_credential_view"
  | "email_admin_credential_update"
  | "email_message_view"
  | "email_attachment_download"
  | "email_sync_manual"
  | "email_attachment_repair"
  | "admin_stats_refresh";

export type AuditTargetType =
  | "order"
  | "admin"
  | "user"
  | "product"
  | "category"
  | "job"
  | "article"
  | "article_collection"
  | "article_media"
  | "message"
  | "application"
  | "coupon"
  | "system"
  | "application_folder"
  | "oauth_client"
  | "oauth_consent"
  | "vip"
  | "spent_adjustment"
  | "spent_import"
  | "spent_sync"
  | "point_ledger"
  | "point_gift"
  | "point_redemption"
  | "ba_complaint"
  | "ba_emergency_account"
  | "ba_certificate"
  | "oauth_session"
  | "point_campaign"
  | "audit_hold"
  | "audit_retention"
  | "notification"
  | "notification_route"
  | "support_conversation"
  | "support_quick_reply"
  | "email_account"
  | "email_message"
  | "email_admin_credential"
  | "legal_document";

export const AUDIT_ACTIONS = [
  "login",
  "logout",
  "ship_order",
  "update_order",
  "refund_approve",
  "refund_reject",
  "create_admin",
  "update_admin",
  "delete_admin",
  "admin_anonymized",
  "create_product",
  "update_product",
  "delete_product",
  "batch_product",
  "sync_products_to_advisor",
  "create_category",
  "update_category",
  "delete_category",
  "create_job",
  "update_job",
  "delete_job",
  "batch_job",
  "create_article",
  "update_article",
  "delete_article",
  "delete_article_media",
  "delete_uploaded_media",
  "admin_upload_spent_proof",
  "create_collection",
  "update_collection",
  "delete_collection",
  "update_application",
  "application_user_link",
  "delete_application",
  "create_application_folder",
  "update_application_folder",
  "delete_application_folder",
  "reorder_categories",
  "update_message",
  "message_user_link",
  "delete_message",
  "batch_message",
  "message_sensitive_view",
  "create_coupon",
  "update_coupon",
  "delete_coupon",
  "batch_coupon",
  "run_cron_task",
  "user_login",
  "user_logout",
  "user_register",
  "user_reset_password",
  "user_wechat_bind",
  "user_oauth_revoke",
  "user_status_change",
  "user_deleted",
  "user_detail_view",
  "user_detail_sensitive_view",
  "user_consent_view",
  "advisor_user_view",
  "advisor_user_update",
  "advisor_diary_view",
  "advisor_diary_upsert",
  "advisor_diary_delete",
  "advisor_report_view",
  "advisor_profile_view",
  "advisor_conversation_view",
  "advisor_conversation_tag",
  "advisor_conversation_note",
  "advisor_quick_reply_manage",
  "advisor_conversation_claim",
  "advisor_conversation_release",
  "advisor_conversation_transfer",
  "advisor_conversation_reply",
  "advisor_conversation_close",
  "advisor_conversation_resume_ai",
  "advisor_ai_consent_granted",
  "advisor_ai_consent_revoked",
  "application_detail_view",
  "application_sensitive_view",
  "resume_download",
  "step_up_granted",
  "user_birthday_update",
  "user_password_reset",
  "user_identity_unbind",
  "user_identity_bind",
  "user_profile_admin_update",
  "user_nickname_blocked",
  "user_nickname_update",
  "user_address_admin_create",
  "user_address_admin_update",
  "user_address_admin_delete",
  "user_accounts_merge",
  "user_devices_view",
  "user_device_revoke",
  "user_points_adjust",
  "points_internal_sync",
  "points_internal_grant",
  "points_internal_redeem",
  "points_internal_refund",
  "point_redemption_auto_cancel",
  "point_invariant_check",
  "update_vip_benefit",
  "reset_vip_benefit",
  "submit_spent_adjustment",
  "admin_create_spent_adjustment",
  "approve_spent_adjustment",
  "reject_spent_adjustment",
  "undo_spent_adjustment",
  "import_spent_records",
  "undo_spent_import",
  "point_gift_create",
  "point_gift_update",
  "point_redemption_fulfill",
  "point_redemption_waybill_update",
  "point_redemption_recipient_update",
  "point_redemption_cancel",
  "point_redemption_refund",
  "point_redemption_confirm",
  "point_redemption_after_sales_request",
  "point_redemption_return_shipment",
  "point_redemption_after_sales_review",
  "point_redemption_return_receive",
  "point_redemption_after_sales_close",
  "create_point_campaign",
  "update_point_campaign",
  "delete_point_campaign",
  "oauth_client_create",
  "oauth_client_update",
  "oauth_client_delete",
  "oauth_client_rotate_secret",
  "oauth_client_test",
  "oauth_consent_revoke",
  "oauth_session_terminate",
  "webhook_failure_retry",
  "webhook_failure_delete",
  "notification_outbox_retry",
  "notification_outbox_drop",
  "alert_delivery_failed",
  "admin_alert_sent",
  "system_alert_dismissed",
  "system_alert_restored",
  "system_alert_export",
  "wecom_route_update",
  "wecom_route_test",
  "user_set_password",
  "user_phone_changed",
  "admin_login",
  "admin_logout",
  "admin_totp_recovery_issued",
  "admin_totp_recovery_used",
  "admin_totp_backup_regenerate",
  "admin_totp_rebind_started",
  "admin_totp_rebind_verified",
  "refresh_token_reuse_detected",
  "sso_audit_export",
  "user_export",
  "audit_log_export",
  "account_deletion_request",
  "account_deletion_cancel",
  "account_deletion_execute",
  "account_deletion_retry",
  "account_deletion_points_repair",
  "admin_sso_authorize",
  "admin_sso_token",
  "admin_sso_status_sync",
  "admin_sso_denied",
  "ba_admin_sso_authorize",
  "ba_admin_sso_token",
  "ba_admin_sso_status_sync",
  "ba_admin_sso_denied",
  "ba_complaint_status_update",
  "ba_complaint_delete",
  "ba_complaint_alert_manual_retry",
  "ba_emergency_password_reset",
  "ba_certificate_submit",
  "ba_certificate_issue",
  "ba_certificate_update",
  "ba_certificate_reject",
  "ba_certificate_revoke",
  "ba_certificate_delete",
  "ba_certificate_download",
  "ba_certificate_seal_upload",
  "ba_certificate_view",
  "ba_certificate_preview",
  "ba_complaint_view",
  "ba_step_up_ticket_issued",
  "ba_step_up_ticket_denied",
  "admin_sso_logout",
  "break_glass_view",
  "device_force_logout",
  "admin_login_failed",
  "admin_totp_failed",
  "admin_totp_reset_cli",
  "amap_config_view",
  "spent_receipt_view",
  "spent_proof_public_purge",
  "spent_proof_orphan_purge",
  "spent_import_preview",
  "point_redemption_pii_view",
  "point_redemption_export",
  "points_ledger_export",
  "spent_adjustment_export",
  "application_list_view",
  "audit_log_view",
  "audit_log_detail_view",
  "sso_audit_view",
  "step_up_failed",
  "audit_integrity_verify",
  "audit_retention_request",
  "audit_retention_execute",
  "audit_legal_hold_create",
  "audit_legal_hold_release",
  "admin_approval_requested",
  "admin_approval_approved",
  "admin_approval_rejected",
  "admin_approval_cancelled",
  "admin_approval_expired",
  "admin_approval_retried",
  "admin_approval_reassigned",
  "admin_approval_executed",
  "admin_approval_execution_failed",
  "admin_approval_stale",
  "admin_approval_result_unknown",
  "legal_document_published",
  "legal_document_draft_saved",
  "legal_document_draft_discarded",
  "legal_document_version_restored",
  "legal_document_seeded",
  "email_send",
  "email_send_persistence_repair",
  "email_account_create",
  "email_account_update",
  "email_account_disable",
  "email_account_test",
  "email_settings_update",
  "email_admin_credential_view",
  "email_admin_credential_update",
  "email_message_view",
  "email_attachment_download",
  "email_sync_manual",
  "email_attachment_repair",
  "admin_stats_refresh",
] as const;

export const AUDIT_TARGET_TYPES = [
  "order",
  "admin",
  "user",
  "product",
  "category",
  "job",
  "article",
  "article_collection",
  "article_media",
  "message",
  "application",
  "coupon",
  "system",
  "application_folder",
  "oauth_client",
  "oauth_consent",
  "oauth_session",
  "vip",
  "spent_adjustment",
  "spent_import",
  "spent_sync",
  "point_ledger",
  "point_gift",
  "point_redemption",
  "ba_complaint",
  "ba_emergency_account",
  "ba_certificate",
  "point_campaign",
  "audit_hold",
  "audit_retention",
  "notification",
  "notification_route",
  "support_conversation",
  "support_quick_reply",
  "legal_document",
  "email_account",
  "email_message",
  "email_admin_credential",
] as const;

export type AuditSource = "WEB" | "CRON" | "INTEGRATION" | "SYSTEM";

export interface AuditLogInput {
  action: AuditAction;
  targetType: AuditTargetType;
  targetId?: string;
  targetLabel?: string;
  detail?: Record<string, unknown>;
  outcome?: AuditOutcome;
  requestId?: string;
  actorType?: AuditActorType;
  actorEmail?: string;
  actorName?: string;
  actorRole?: string;
  authMethod?: string;
  sessionJti?: string | null;
  legalHold?: boolean;
  adminId?: string;
  userId?: string;
  request?: Request;
  category?: AuditCategory;
  riskLevel?: AuditRiskLevel;
  source?: AuditSource;
  reason?: string;
  schemaVersion?: number;
}

const SENSITIVE_DETAIL_KEYS = new Set([
  "password",
  "newPassword",
  "currentPassword",
  "clientSecret",
  "secret",
  "totpSecret",
  "token",
  "accessToken",
  "refreshToken",
  "authorization",
  "cookie",
]);

const AUDIT_DETAIL_MAX_BYTES = 64 * 1024;

function redactAuditDetail(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => redactAuditDetail(item));
  }
  if (!value || typeof value !== "object") {
    return typeof value === "string" && value.length > 4000
      ? `${value.slice(0, 4000)}…[truncated]`
      : value;
  }

  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    result[key] = SENSITIVE_DETAIL_KEYS.has(key) ? "[REDACTED]" : redactAuditDetail(item);
  }
  return result;
}

function prepareDetail(detail?: Record<string, unknown>): Prisma.InputJsonValue | undefined {
  if (!detail) return undefined;
  const redacted = redactAuditDetail(detail);
  const serialized = JSON.stringify(redacted);
  if (serialized.length <= AUDIT_DETAIL_MAX_BYTES) {
    return redacted as Prisma.InputJsonValue;
  }
  return {
    truncated: true,
    preview: serialized.slice(0, AUDIT_DETAIL_MAX_BYTES),
  };
}

const requestIdCache = new WeakMap<object, string>();

export function resolveAuditRequestId(request?: Request): string | undefined {
  if (!request) return undefined;
  // Cloudflare 的 CF-Ray 可与边缘/WAF 日志关联，优先使用。
  const headerId =
    request.headers.get("cf-ray") ||
    request.headers.get("x-request-id") ||
    request.headers.get("x-correlation-id");
  if (headerId) return headerId.slice(0, 128);

  const cached = requestIdCache.get(request);
  if (cached) return cached;
  const generated = randomUUID();
  requestIdCache.set(request, generated);
  return generated;
}

function resolveAuditSource(input: AuditLogInput): AuditSource {
  if (input.source) return input.source;
  if (input.actorType === "SYSTEM") return "CRON";
  if (input.actorType === "INTEGRATION") return "INTEGRATION";
  return "WEB";
}

type AuditEnvelopeData = Omit<
  Prisma.AuditLogUncheckedCreateInput,
  "chainSeq" | "prevHash" | "entryHash"
>;

function buildAuditEnvelope(input: AuditLogInput): AuditEnvelopeData {
  const meta = getAuditActionMeta(input.action);
  const actorType = input.actorType ?? (input.userId ? "USER" : input.adminId ? "ADMIN" : "SYSTEM");
  return {
    id: randomUUID(),
    createdAt: new Date(),
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    targetLabel: input.targetLabel,
    detail: prepareDetail(input.detail),
    outcome: input.outcome ?? "SUCCESS",
    requestId: input.requestId ?? resolveAuditRequestId(input.request),
    actorType,
    actorEmail: input.actorEmail,
    actorName: input.actorName,
    actorRole: input.actorRole,
    authMethod: input.authMethod,
    sessionJti: input.sessionJti ?? null,
    legalHold: input.legalHold ?? false,
    ipAddress: input.request ? getClientIP(input.request) : null,
    userAgent: sanitizeUserAgent(input.request?.headers.get("user-agent") ?? null),
    adminId: input.adminId,
    userId: input.userId,
    category: input.category ?? meta.category,
    riskLevel: input.riskLevel ?? meta.riskLevel,
    source: resolveAuditSource({ ...input, actorType }),
    reason: input.reason ?? null,
    schemaVersion: input.schemaVersion ?? 2,
    chainVersion: AUDIT_CHAIN_VERSION,
    integrityKeyVersion: getAuditIntegrityKeyVersion(),
  };
}

async function createWithChain(
  tx: Prisma.TransactionClient,
  input: AuditLogInput
): Promise<{ id: string }> {
  // 统一补齐 actor 快照：很多路由只传 adminId，缺失 email/name/role 会让治理监控
  // 无法识别操作人；在落库前从 Admin 表补齐（不覆盖调用方显式传入的值）。
  let enrichedInput = input;
  if (
    input.adminId &&
    (!input.actorEmail || !input.actorName || !input.actorRole) &&
    typeof tx.admin?.findUnique === "function"
  ) {
    try {
      const actor = await tx.admin.findUnique({
        where: { id: input.adminId },
        select: { email: true, name: true, role: true },
      });
      if (actor) {
        enrichedInput = {
          ...input,
          actorEmail: input.actorEmail ?? actor.email,
          actorName: input.actorName ?? actor.name,
          actorRole: input.actorRole ?? actor.role,
        };
      }
    } catch {
      // 补齐失败不阻断审计写入，仍保留原始 adminId
    }
  }
  const data = buildAuditEnvelope(enrichedInput);
  const chain = await prepareAuditChain(tx, {
    id: String(data.id),
    createdAt: data.createdAt as Date,
    action: String(data.action),
    targetType: String(data.targetType),
    targetLabel: data.targetLabel ?? null,
    requestId: data.requestId ?? null,
    actorType: String(data.actorType),
    actorEmail: data.actorEmail ?? null,
    actorName: data.actorName ?? null,
    actorRole: data.actorRole ?? null,
    authMethod: data.authMethod ?? null,
    sessionJti: data.sessionJti ?? null,
    adminId: data.adminId ?? null,
    userId: data.userId ?? null,
    category: data.category ?? null,
    riskLevel: data.riskLevel ?? null,
    source: data.source ?? null,
    schemaVersion: data.schemaVersion ?? 2,
    chainVersion: data.chainVersion ?? AUDIT_CHAIN_VERSION,
    integrityKeyVersion: data.integrityKeyVersion ?? 1,
  });
  return tx.auditLog.create({
    data: { ...data, ...chain },
    select: { id: true },
  });
}

/** 事务内写入审计；失败会向上抛出并回滚业务事务。 */
export async function createAuditLogTx(
  tx: Prisma.TransactionClient,
  input: AuditLogInput
): Promise<string> {
  const log = await createWithChain(tx, input);
  return log.id;
}

/**
 * 在业务变更前写一条 PENDING 审计。
 * 返回 null 表示无法建立审计意图，调用方必须拒绝执行敏感操作。
 */
export async function beginAuditLog(input: AuditLogInput): Promise<string | null> {
  try {
    const log = await prisma.$transaction((tx) =>
      createWithChain(tx, { ...input, outcome: "PENDING" })
    );
    return log.id;
  } catch (error) {
    apiConsole.error("[AuditLog] 预写审计失败，拒绝执行操作:", error);
    return null;
  }
}

/** 更新 PENDING 审计的最终结果；失败仅告警，记录仍保留 PENDING 供对账。 */
export async function finishAuditLog(
  id: string,
  outcome: Exclude<AuditOutcome, "PENDING">,
  detail?: Record<string, unknown>,
  targetId?: string
): Promise<boolean> {
  try {
    let mergedDetail: Record<string, unknown> | undefined;
    if (detail) {
      const existing =
        typeof prisma.auditLog.findFirst === "function"
          ? await prisma.auditLog.findFirst({
              where: { id },
              select: { detail: true },
            })
          : null;
      const previous =
        existing?.detail && typeof existing.detail === "object" && !Array.isArray(existing.detail)
          ? (existing.detail as Record<string, unknown>)
          : {};
      mergedDetail = { ...previous, ...detail };
    }
    const result = await prisma.auditLog.updateMany({
      where: { id },
      data: {
        outcome,
        finalizedAt: new Date(),
        ...(targetId ? { targetId } : {}),
        ...(mergedDetail ? { detail: prepareDetail(mergedDetail) } : {}),
      },
    });
    return result.count > 0;
  } catch (error) {
    apiConsole.error("[AuditLog] 完成审计更新失败:", error);
    return false;
  }
}

/**
 * 在业务事务内完成 PENDING 审计；失败会抛错并回滚业务事务。
 * 用于必须与业务变更保持原子的管理员高风险操作。
 */
export async function finishAuditLogTx(
  tx: Prisma.TransactionClient,
  id: string,
  outcome: Exclude<AuditOutcome, "PENDING">,
  detail?: Record<string, unknown>,
  targetId?: string
): Promise<void> {
  let mergedDetail: Record<string, unknown> | undefined;
  if (detail) {
    const existing =
      typeof tx.auditLog.findFirst === "function"
        ? await tx.auditLog.findFirst({
            where: { id },
            select: { detail: true },
          })
        : null;
    const previous =
      existing?.detail && typeof existing.detail === "object" && !Array.isArray(existing.detail)
        ? (existing.detail as Record<string, unknown>)
        : {};
    mergedDetail = { ...previous, ...detail };
  }
  const result = await tx.auditLog.updateMany({
    where: { id },
    data: {
      outcome,
      finalizedAt: new Date(),
      ...(targetId ? { targetId } : {}),
      ...(mergedDetail ? { detail: prepareDetail(mergedDetail) } : {}),
    },
  });
  if (result.count !== 1) {
    throw new Error(`[AuditLog] 未找到待完成的审计记录: ${id}`);
  }
}

/**
 * 写入审计日志（best-effort）
 * @returns 是否写入成功
 */
export async function createAuditLog(input: AuditLogInput): Promise<boolean> {
  try {
    // 在测试环境或 prisma 未完整初始化时，auditLog 可能不可用
    if (!prisma.auditLog) {
      return false;
    }

    await prisma.$transaction((tx) => createWithChain(tx, input));
    return true;
  } catch (error) {
    // 审计日志写入失败不应静默忽略，至少记录到 console 并返回失败
    apiConsole.error("[AuditLog] 写入失败:", error);
    return false;
  }
}

/** 关键操作使用：审计写入失败时抛错，由调用方回滚/拒绝返回成功。 */
export async function createAuditLogStrict(input: AuditLogInput): Promise<void> {
  await prisma.$transaction((tx) => createWithChain(tx, input));
}

export interface AuditLogQueryOptions {
  page?: number;
  pageSize?: number;
  cursor?: string | null;
  action?: string;
  targetType?: string;
  adminId?: string;
  userId?: string;
  actorType?: AuditActorType;
  outcome?: string;
  riskLevel?: string;
  category?: string;
  source?: string;
  authMethod?: string;
  sessionJti?: string;
  targetId?: string;
  requestId?: string;
  ipAddress?: string;
  legalHold?: boolean;
  search?: string;
  startDate?: Date;
  endDate?: Date;
}

export interface AuditCursor {
  createdAt: Date;
  id: string;
}

export function encodeAuditCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt: createdAt.toISOString(), id })).toString(
    "base64url"
  );
}

export function decodeAuditCursor(cursor?: string | null): AuditCursor | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      createdAt?: string;
      id?: string;
    };
    if (!parsed.createdAt || !parsed.id) return null;
    const createdAt = new Date(parsed.createdAt);
    if (Number.isNaN(createdAt.getTime())) return null;
    return { createdAt, id: parsed.id };
  } catch {
    return null;
  }
}

export interface ActiveAuditLegalHold {
  targetType: string | null;
  targetId: string | null;
  userId: string | null;
  adminId: string | null;
}

/**
 * 读取当前生效的法律保留规则。
 * `legalHold` 筛选必须以 AuditLegalHold 表为准：AuditLog.legalHold 是历史遗留字段，
 * 创建/解除保留时不会回写，直接按布尔值筛选会永远为空。
 */
export async function getActiveAuditLegalHolds(): Promise<ActiveAuditLegalHold[]> {
  const holds = await prisma.auditLegalHold.findMany({
    where: { active: true, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    select: { targetType: true, targetId: true, userId: true, adminId: true },
  });
  return holds.filter((hold) => (hold.targetType && hold.targetId) || hold.userId || hold.adminId);
}

function legalHoldConditions(holds: readonly ActiveAuditLegalHold[]): Prisma.AuditLogWhereInput[] {
  return holds.map((hold) => ({
    OR: [
      ...(hold.targetType && hold.targetId
        ? [{ targetType: hold.targetType, targetId: hold.targetId }]
        : []),
      ...(hold.userId ? [{ userId: hold.userId }] : []),
      ...(hold.adminId ? [{ adminId: hold.adminId }] : []),
    ],
  }));
}

export function buildAuditWhere(
  options: AuditLogQueryOptions,
  legalHolds: readonly ActiveAuditLegalHold[] = []
): Prisma.AuditLogWhereInput {
  const where: Prisma.AuditLogWhereInput = {};
  if (options.action) where.action = options.action;
  if (options.targetType) where.targetType = options.targetType;
  if (options.adminId) where.adminId = options.adminId;
  if (options.userId) where.userId = options.userId;
  if (options.actorType) where.actorType = options.actorType;
  if (options.outcome) where.outcome = options.outcome as AuditOutcome;
  if (options.riskLevel) where.riskLevel = options.riskLevel;
  if (options.category) where.category = options.category;
  if (options.source) where.source = options.source;
  if (options.authMethod) where.authMethod = options.authMethod;
  if (options.sessionJti) where.sessionJti = options.sessionJti;
  if (options.targetId) where.targetId = options.targetId;
  if (options.requestId) where.requestId = options.requestId;
  if (options.ipAddress) where.ipAddress = options.ipAddress;
  if (options.startDate || options.endDate) {
    where.createdAt = {};
    if (options.startDate) where.createdAt.gte = options.startDate;
    if (options.endDate) where.createdAt.lte = options.endDate;
  }

  const and: Prisma.AuditLogWhereInput[] = [];
  if (options.search) {
    const search = options.search.slice(0, 100);
    and.push({
      OR: [
        { targetLabel: { contains: search, mode: "insensitive" } },
        { targetId: { contains: search, mode: "insensitive" } },
        { actorName: { contains: search, mode: "insensitive" } },
        { actorEmail: { contains: search, mode: "insensitive" } },
        { requestId: { contains: search, mode: "insensitive" } },
        { action: { contains: search, mode: "insensitive" } },
      ],
    });
  }

  if (options.legalHold !== undefined) {
    const conditions = legalHoldConditions(legalHolds);
    if (options.legalHold) {
      and.push(conditions.length > 0 ? { OR: conditions } : { id: { in: [] } });
    } else if (conditions.length > 0) {
      and.push({ NOT: { OR: conditions } });
    }
  }

  if (and.length > 0) where.AND = and;
  return where;
}

/**
 * 批量查询审计日志。支持 page 与 keyset cursor 两种模式。
 * cursor 模式不执行 count，避免深分页和导出时的重复全量统计。
 */
export async function listAuditLogs(options: AuditLogQueryOptions) {
  const pageSize = Math.min(Math.max(options.pageSize ?? 20, 1), 100);
  const legalHolds = options.legalHold !== undefined ? await getActiveAuditLegalHolds() : [];
  const baseWhere = buildAuditWhere(options, legalHolds);
  const cursor = decodeAuditCursor(options.cursor);
  if (options.cursor && !cursor) throw new Error("INVALID_CURSOR");

  let where: Prisma.AuditLogWhereInput = baseWhere;
  if (cursor) {
    const cursorWhere: Prisma.AuditLogWhereInput = {
      OR: [
        { createdAt: { lt: cursor.createdAt } },
        { createdAt: cursor.createdAt, id: { gt: cursor.id } },
      ],
    };
    where = { AND: [baseWhere, cursorWhere] };
  }

  const page = Math.min(Math.max(options.page ?? 1, 1), 1000);
  const include = {
    admin: { select: { id: true, email: true, name: true } },
  } as const;

  const items = await prisma.auditLog.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    ...(cursor ? {} : { skip: (page - 1) * pageSize }),
    take: pageSize,
    include,
    // detail 最大 64KB、userAgent 为 Text：列表不读取，详情接口再按需返回。
    omit: { detail: true, userAgent: true },
  });

  const total = cursor ? null : await prisma.auditLog.count({ where: baseWhere });
  const last = items.at(-1);
  const nextCursor = last ? encodeAuditCursor(last.createdAt, last.id) : null;

  // 仅对 BA 历史 SSO 动作回填最小 detail（clientId/baRole），用于兼容别名标签；
  // 其余行仍不读取 detail。
  const baActionIds = items
    .filter((item) => Object.prototype.hasOwnProperty.call(BA_SSO_ACTION_ALIASES, item.action))
    .map((item) => item.id);
  const baDetails =
    baActionIds.length > 0
      ? await prisma.auditLog.findMany({
          where: { id: { in: baActionIds } },
          select: { id: true, detail: true },
        })
      : [];
  const baDetailById = new Map(baDetails.map((row) => [row.id, row.detail]));

  return {
    items: items.map((log) => ({
      ...log,
      chainSeq: log.chainSeq?.toString() ?? null,
      actionDetail: baDetailById.get(log.id) ?? null,
      createdAt: log.createdAt.toISOString(),
      finalizedAt: log.finalizedAt?.toISOString() ?? null,
    })),
    pagination: {
      page,
      pageSize,
      total,
      totalPages: total === null ? null : Math.ceil(total / pageSize),
      nextCursor,
    },
  };
}

export async function getAuditLogById(id: string) {
  const log = await prisma.auditLog.findFirst({
    where: { id },
    include: {
      admin: { select: { id: true, email: true, name: true } },
    },
  });
  if (!log) return null;
  return {
    ...log,
    chainSeq: log.chainSeq?.toString() ?? null,
    createdAt: log.createdAt.toISOString(),
    finalizedAt: log.finalizedAt?.toISOString() ?? null,
  };
}

/**
 * 回收长时间停留在 PENDING 的审计记录（进程崩溃/请求中断）。
 * 触发器只允许 PENDING -> 终态，正好匹配此操作。
 */
export async function reapStalePendingAuditLogs(olderThanMinutes = 10): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000);
  const result = await prisma.auditLog.updateMany({
    where: { outcome: "PENDING", createdAt: { lt: cutoff } },
    data: { outcome: "FAILURE", finalizedAt: new Date() },
  });
  if (result.count > 0) {
    apiConsole.warn(`[AuditLog] 回收超时 PENDING 审计记录 ${result.count} 条`);
  }
  return result.count;
}

/** 审计日志保留天数（默认 5 年；最小 30，最大 3650）。 */
export function getAuditLogRetentionDays(): number {
  const raw = Number(process.env.AUDIT_LOG_RETENTION_DAYS ?? 1825);
  if (!Number.isFinite(raw)) return 1825;
  return Math.min(Math.max(Math.floor(raw), 30), 3650);
}
