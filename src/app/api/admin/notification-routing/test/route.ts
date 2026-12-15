import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { createAuditLog } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { parseAdminJsonBody } from "@/lib/request-body";
import {
  isWecomTargetConfigured,
  sendWecomNotificationToTarget,
  WECOM_TARGET_IDS,
  WECOM_TARGET_LABELS,
  type WecomTargetId,
} from "@/lib/wecom";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  target: z.enum(WECOM_TARGET_IDS),
});

function jsonError(code: string, message: string, status = 400): NextResponse {
  return NextResponse.json({ success: false, error: { code, message } }, { status });
}

export async function POST(request: NextRequest) {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();

  try {
    const admin = await verifyAuth(request);
    if (!admin) return jsonError("UNAUTHORIZED", "未授权", 401);
    if (!hasAdminPermission(admin, "notifications:write")) {
      return jsonError("FORBIDDEN", "权限不足：通知路由测试", 403);
    }
    const rateLimitResponse = await checkAdminRateLimit(
      request,
      "notification-routing:test",
      admin.id
    );
    if (rateLimitResponse) return rateLimitResponse;

    const bodyResult = await parseAdminJsonBody<unknown>(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = bodySchema.safeParse(bodyResult.data);
    if (!parsed.success) return jsonError("INVALID_PARAMS", "参数错误");
    const target = parsed.data.target as WecomTargetId;
    if (target === "main" && admin.role !== "owner") {
      return jsonError("OWNER_REQUIRED", "综合管理群测试发送仅 owner 可操作", 403);
    }
    if (!isWecomTargetConfigured(target)) {
      return jsonError("TARGET_NOT_CONFIGURED", "目标群未配置 Webhook", 400);
    }
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;

    const content = [
      "## 通知路由测试",
      `- 目标：${WECOM_TARGET_LABELS[target]}`,
      `- 操作人：${admin.name || admin.email}`,
      `- 时间：${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}`,
    ].join("\n");
    const result = await sendWecomNotificationToTarget(content, target);

    await createAuditLog({
      action: "wecom_route_test",
      targetType: "notification_route",
      targetId: target,
      targetLabel: WECOM_TARGET_LABELS[target],
      outcome: result.success ? "SUCCESS" : "FAILURE",
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "step_up",
      sessionJti: admin.jti ?? null,
      source: "WEB",
      detail: { target, success: result.success, error: result.error ?? null },
      adminId: admin.id,
    });

    if (!result.success) {
      return jsonError("TEST_FAILED", result.error ?? "测试发送失败", 502);
    }
    return NextResponse.json({ success: true, data: { target } });
  } catch (error) {
    apiConsole.error("[NotificationRouting] 测试发送失败:", error);
    return jsonError("INTERNAL_ERROR", "服务器错误", 500);
  }
}
