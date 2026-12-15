import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { checkAdminRateLimit, getCurrentAdminSession, verifyAuth } from "@/lib/auth";
import { getAdminSsoClient } from "@/lib/admin-sso-clients";
import { signAdminStepUpTicket } from "@/lib/admin-sso";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { parseAdminJsonBody } from "@/lib/request-body";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { apiConsole } from "@/lib/logger";
import { mapBaError } from "@/lib/ba-complaints";
import { baCertificateRequest } from "@/lib/ba-certificate-proxy";
import { notifyBaCertificateIssued } from "@/lib/ba-certificate-notify";
import type { BaCertificateListItem } from "@/lib/ba-certificates";
import type { AuditAction } from "@/lib/audit";

const NO_STORE = { "Cache-Control": "no-store, private" } as const;

export async function createBaStepUpTicket(
  admin: { id: string; ver?: number },
  action: string,
  resourceId: string
): Promise<{ ok: true; ticket: string | undefined } | { ok: false; response: NextResponse }> {
  const clientId = process.env.BA_ADMIN_SSO_CLIENT_ID?.trim() || "ba-admin";
  const baClient = (() => {
    try {
      return getAdminSsoClient(clientId);
    } catch {
      return null;
    }
  })();
  if (!baClient?.stepUp?.enabled) return { ok: true, ticket: undefined };
  try {
    const session =
      typeof getCurrentAdminSession === "function" ? await getCurrentAdminSession() : null;
    const now = Math.floor(Date.now() / 1000);
    const ticket = await signAdminStepUpTicket(
      {
        adminId: admin.id,
        clientId: baClient.clientId,
        audience: baClient.stepUp.audience,
        state: crypto.randomUUID(),
        action,
        resourceId,
        tokenVersion: admin.ver ?? 0,
        totpEnabled: true,
        mainSessionExp: session?.exp ?? now + 300,
        ttlSeconds: baClient.stepUp.ttlSeconds,
      },
      baClient.signing
    );
    return { ok: true, ticket };
  } catch (error) {
    apiConsole.error("[BaCertificateAction] 生成 BA step-up ticket 失败", error);
    return {
      ok: false,
      response: NextResponse.json(
        {
          success: false,
          error: { code: "STEP_UP_TICKET_FAILED", message: "二次验证凭证生成失败" },
        },
        { status: 500, headers: NO_STORE }
      ),
    };
  }
}

export async function handleBaCertificateAction(
  request: NextRequest,
  id: string,
  options: {
    path: string;
    permission: Parameters<typeof hasAdminPermission>[1];
    action: string;
    auditAction: AuditAction;
    requireStepUp?: boolean;
    requireReason?: boolean;
    includeDraft?: boolean;
  }
): Promise<NextResponse> {
  const admin = await verifyAuth(request);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
      { status: 401, headers: NO_STORE }
    );
  }
  if (!hasAdminPermission(admin, options.permission)) {
    return NextResponse.json(
      { success: false, error: { code: "FORBIDDEN", message: "无权限执行该证书操作" } },
      { status: 403, headers: NO_STORE }
    );
  }
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();
  const rate = await checkAdminRateLimit(request, "admin-write", admin.id);
  if (rate) return rate;
  let stepUpTicket: string | undefined;
  if (options.requireStepUp) {
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;

    const ticketResult = await createBaStepUpTicket(
      { id: admin.id, ver: admin.ver },
      `ba.certificates.${options.action}`,
      id
    );
    if (!ticketResult.ok) return ticketResult.response;
    stepUpTicket = ticketResult.ticket;
  }

  const parsed = await parseAdminJsonBody<{
    reason?: string;
    draft?: unknown;
    idempotencyKey?: string;
  }>(request);
  if (!parsed.ok) return parsed.response;
  const reason = String(parsed.data.reason ?? "")
    .trim()
    .slice(0, 1000);
  if (options.requireReason && !reason) {
    return NextResponse.json(
      { success: false, error: { code: "REASON_REQUIRED", message: "请填写操作原因" } },
      { status: 400, headers: NO_STORE }
    );
  }
  const idempotencyKey =
    parsed.data.idempotencyKey || request.headers.get("x-idempotency-key") || crypto.randomUUID();

  const body: Record<string, unknown> = { reason, idempotencyKey };
  const draftInput =
    options.includeDraft && parsed.data.draft && typeof parsed.data.draft === "object"
      ? (parsed.data.draft as { sealImage?: unknown })
      : null;
  if (draftInput) {
    body.draft = parsed.data.draft;
  }
  const sealSource =
    draftInput?.sealImage === undefined ? "existing" : draftInput.sealImage ? "custom" : "default";
  const auditDetail = {
    action: options.action,
    idempotencyKey,
    ...(options.includeDraft ? { sealSource } : {}),
  };

  // 远程高风险动作必须先建立审计意图（fail-closed），审计不可用时不调用 BA。
  const auditId = await beginAuditLog({
    action: options.auditAction,
    targetType: "ba_certificate",
    targetId: id,
    targetLabel: id,
    reason: reason || undefined,
    detail: auditDetail,
    ...adminAuditContext(admin, request, { authMethod: options.requireStepUp ? "step_up" : "session" }),
  });
  if (!auditId) {
    return NextResponse.json(
      { success: false, error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝执行" } },
      { status: 503, headers: NO_STORE }
    );
  }

  const result = await baCertificateRequest<BaCertificateListItem>(
    admin,
    `/api/internal/admin/certificates/${encodeURIComponent(id)}/${options.path}`,
    { method: "POST", body, idempotencyKey, stepUpTicket }
  );
  if (!result.ok) {
    await finishAuditLog(auditId, "FAILURE", { ...auditDetail, errorCode: result.code });
    return mapBaError(result);
  }

  await finishAuditLog(auditId, "SUCCESS", auditDetail);

  if (options.action === "issue" && result.data) {
    notifyBaCertificateIssued(result.data, idempotencyKey);
  }

  return NextResponse.json({ success: true, data: result.data }, { headers: NO_STORE });
}
