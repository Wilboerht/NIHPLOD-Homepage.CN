import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { parseAdminJsonBody } from "@/lib/request-body";
import { createAuditLog } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import type { AdminUser } from "@/types/auth";
import {
  buildSystemAlerts,
  canAccessSystemAlert,
  isSystemAlertKey,
  type SystemAlertKey,
} from "@/lib/system-alerts";
import {
  collectSystemAlertCounts,
  dismissSystemAlerts,
  restoreAllSystemAlerts,
  restoreSystemAlert,
  type SystemAlertDismissalScope,
} from "@/lib/system-alert-state";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
  Pragma: "no-cache",
} as const;

const dismissSchema = z
  .object({
    all: z.boolean().optional(),
    alertKey: z.string().max(64).optional(),
    scope: z.enum(["admin", "global"]).optional(),
  })
  .refine((value) => value.all === true || isSystemAlertKey(value.alertKey ?? ""), {
    message: "请提供有效的告警类型",
  });

function canAccessAlert(admin: AdminUser, alertKey: SystemAlertKey): boolean {
  return canAccessSystemAlert(alertKey, (permission) => hasAdminPermission(admin, permission));
}

/**
 * POST /api/admin/system-alerts/dismiss
 * 忽略系统告警（按当前管理员隔离）：
 * - 只记录当前告警计数；计数继续增长时告警会重新出现；
 * - 告警恢复后由同步任务清空忽略记录。
 */
export async function POST(request: NextRequest) {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();

  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "system-alerts:dismiss", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = dismissSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "INVALID_PARAMS",
            message: parsed.error.issues[0]?.message || "参数错误",
          },
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const scope = parsed.data.scope ?? "admin";
    if (scope === "global" && admin.role !== "owner") {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "仅超级管理员可全员忽略告警" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const counts = await collectSystemAlertCounts();
    const activeAlerts = buildSystemAlerts(counts);
    const visibleAlerts = activeAlerts.filter((alert) =>
      canAccessAlert(admin, alert.key as SystemAlertKey)
    );

    let targets = visibleAlerts;
    if (parsed.data.all !== true) {
      const alertKey = parsed.data.alertKey as SystemAlertKey;
      // 先校验权限再判断是否活跃，避免无权限管理员通过 403/409 差异探测告警状态
      if (!canAccessAlert(admin, alertKey)) {
        return NextResponse.json(
          { success: false, error: { code: "FORBIDDEN", message: "无权访问该告警" } },
          { status: 403, headers: NO_STORE_HEADERS }
        );
      }
      const alert = activeAlerts.find((item) => item.key === alertKey);
      if (!alert) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "ALERT_NOT_ACTIVE", message: "该告警已恢复，无需忽略" },
          },
          { status: 409, headers: NO_STORE_HEADERS }
        );
      }
      targets = [alert];
    }

    const dismissed = await dismissSystemAlerts(admin.id, targets, scope);
    await createAuditLog({
      action: "system_alert_dismissed",
      targetType: "system",
      targetId: parsed.data.all === true ? "all" : parsed.data.alertKey,
      targetLabel: parsed.data.all === true ? "全部系统告警" : parsed.data.alertKey,
      detail: {
        scope,
        selection: parsed.data.all === true ? "all" : "single",
        alertKeys: targets.map((alert) => alert.key),
        counts: Object.fromEntries(targets.map((alert) => [alert.key, alert.count])),
      },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      sessionJti: admin.jti ?? null,
      source: "WEB",
      adminId: admin.id,
      request,
    });

    return NextResponse.json(
      {
        success: true,
        data: {
          dismissed,
          scope,
          alertKeys: targets.map((alert) => alert.key),
          generatedAt: new Date().toISOString(),
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[SystemAlerts] 忽略告警失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

/**
 * DELETE /api/admin/system-alerts/dismiss?alertKey=xxx
 * 恢复指定告警的提醒（撤销自己的忽略记录）。
 */
export async function DELETE(request: NextRequest) {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();

  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "system-alerts:dismiss", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    const searchParams = new URL(request.url).searchParams;
    const scope: SystemAlertDismissalScope =
      searchParams.get("scope") === "global" ? "global" : "admin";
    if (scope === "global" && admin.role !== "owner") {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "仅超级管理员可恢复全员忽略" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const restoreAll = searchParams.get("all") === "1";
    if (restoreAll) {
      const restored = await restoreAllSystemAlerts(admin.id, scope);
      await createAuditLog({
        action: "system_alert_restored",
        targetType: "system",
        targetId: "all",
        targetLabel: "全部系统告警",
        detail: { scope: scope === "global" ? "all_global" : "all", restored },
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "session",
        sessionJti: admin.jti ?? null,
        source: "WEB",
        adminId: admin.id,
        request,
      });
      return NextResponse.json(
        { success: true, data: { restored, all: true, scope } },
        { headers: NO_STORE_HEADERS }
      );
    }

    const alertKey = searchParams.get("alertKey") ?? "";
    if (!isSystemAlertKey(alertKey)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "无效的告警类型" } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    if (!canAccessAlert(admin, alertKey)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无权访问该告警" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const restored = await restoreSystemAlert(admin.id, alertKey, scope);
    await createAuditLog({
      action: "system_alert_restored",
      targetType: "system",
      targetId: alertKey,
      targetLabel: alertKey,
      detail: { alertKey, restored, scope },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      sessionJti: admin.jti ?? null,
      source: "WEB",
      adminId: admin.id,
      request,
    });

    return NextResponse.json(
      { success: true, data: { alertKey, restored, scope } },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[SystemAlerts] 恢复告警提醒失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
