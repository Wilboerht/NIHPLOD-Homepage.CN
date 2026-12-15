import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { createAuditLogStrict } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { escapeCSV } from "@/lib/csv";
import { parseUtc8DateBoundary, getUtc8DateKey } from "@/lib/timezone";
import {
  SYSTEM_ALERT_DEFINITIONS,
  canAccessSystemAlert,
  getSystemAlertDefinition,
} from "@/lib/system-alerts";

export const dynamic = "force-dynamic";

const TRANSITIONS = ["ACTIVATED", "RESOLVED"] as const;
const DEFAULT_MAX_ROWS = 10_000;

const querySchema = z.object({
  alertKey: z.string().max(64).optional(),
  transition: z.enum(TRANSITIONS).optional(),
  startDate: z.string().max(32).optional(),
  endDate: z.string().max(32).optional(),
});

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
} as const;

const UTC8_DATE_TIME = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function formatUtc8(date: Date): string {
  return UTC8_DATE_TIME.format(date).replace(/\//g, "-");
}

function maxRows(): number {
  const configured = Number(process.env.ADMIN_SYSTEM_ALERT_EXPORT_MAX_ROWS);
  return Number.isFinite(configured) && configured > 0
    ? Math.floor(configured)
    : DEFAULT_MAX_ROWS;
}

/**
 * GET /api/admin/alerts/events/export
 * 导出告警触发/恢复历史（CSV），支持与列表一致的筛选条件。
 * 仅 audit:read；单次最多 ADMIN_SYSTEM_ALERT_EXPORT_MAX_ROWS 行（默认 10000）。
 */
export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    if (!hasAdminPermission(admin, "audit:read") || !hasAdminPermission(admin, "audit:export")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：审计日志导出" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "system-alerts:export", admin.id);
    if (rateLimitResponse) return rateLimitResponse;
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;

    const { searchParams } = new URL(request.url);
    const params = querySchema.safeParse({
      alertKey: searchParams.get("alertKey") || undefined,
      transition: searchParams.get("transition") || undefined,
      startDate: searchParams.get("startDate") || undefined,
      endDate: searchParams.get("endDate") || undefined,
    });
    if (!params.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "参数错误" } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const startDate = params.data.startDate
      ? parseUtc8DateBoundary(params.data.startDate, false)
      : null;
    const endDate = params.data.endDate
      ? parseUtc8DateBoundary(params.data.endDate, true)
      : null;
    if ((params.data.startDate && !startDate) || (params.data.endDate && !endDate)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_DATE", message: "日期格式错误" } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const can = (permission: Parameters<typeof hasAdminPermission>[1]) =>
      hasAdminPermission(admin, permission);
    const allowedAlertKeys = SYSTEM_ALERT_DEFINITIONS.map((item) => item.key).filter((key) =>
      canAccessSystemAlert(key, can)
    );
    if (params.data.alertKey && !allowedAlertKeys.includes(params.data.alertKey as never)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无权导出该告警" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    const where: Prisma.SystemAlertEventWhereInput = {
      alertKey: params.data.alertKey
        ? params.data.alertKey
        : allowedAlertKeys.length > 0
          ? { in: allowedAlertKeys }
          : { in: [] },
      ...(params.data.transition ? { transition: params.data.transition } : {}),
      ...(startDate || endDate
        ? {
            occurredAt: {
              ...(startDate ? { gte: startDate } : {}),
              ...(endDate ? { lte: endDate } : {}),
            },
          }
        : {}),
    };
    const limit = maxRows();
    const rows = await prisma.systemAlertEvent.findMany({
      where,
      orderBy: [{ occurredAt: "desc" }, { id: "asc" }],
      take: limit + 1,
      select: {
        id: true,
        alertKey: true,
        transition: true,
        count: true,
        previousCount: true,
        occurredAt: true,
      },
    });
    const truncated = rows.length > limit;
    const exported = truncated ? rows.slice(0, limit) : rows;

    const lines = ["事件ID,告警类型,告警名称,变更类型,当前数量,之前数量,发生时间（UTC+8）"];
    for (const row of exported) {
      const definition = getSystemAlertDefinition(row.alertKey);
      lines.push(
        [
          row.id,
          row.alertKey,
          definition?.label ?? row.alertKey,
          row.transition === "ACTIVATED" ? "触发" : "恢复",
          row.count,
          row.previousCount,
          formatUtc8(row.occurredAt),
        ]
          .map((value) => escapeCSV(String(value)))
          .join(",")
      );
    }
    const csv = `\uFEFF${lines.join("\r\n")}\r\n`;

    try {
      await createAuditLogStrict({
        action: "system_alert_export",
        targetType: "system",
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "step_up",
        sessionJti: admin.jti ?? null,
        source: "WEB",
        detail: {
          filters: {
            alertKey: params.data.alertKey ?? null,
            transition: params.data.transition ?? null,
            startDate: params.data.startDate ?? null,
            endDate: params.data.endDate ?? null,
          },
          rows: exported.length,
          truncated,
          limit,
        },
        adminId: admin.id,
        request,
      });
    } catch (error) {
      apiConsole.error("[AdminAlertEventsExport] 导出审计写入失败:", error);
      return NextResponse.json(
        { success: false, error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝导出" } },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const filename = `system-alert-events-${getUtc8DateKey(new Date())}.csv`;
    return new NextResponse(csv, {
      headers: {
        ...NO_STORE_HEADERS,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        ...(truncated ? { "X-Export-Truncated": "1" } : {}),
      },
    });
  } catch (error) {
    apiConsole.error("[AdminAlertEventsExport] 导出失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "导出失败" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
