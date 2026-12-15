import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { createAuditLog } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { parseUtc8DateBoundary } from "@/lib/timezone";
import { getActiveSystemAlertStates, listSystemAlertDismissals } from "@/lib/system-alert-state";
import {
  SYSTEM_ALERT_DEFINITIONS,
  canAccessSystemAlert,
  getSystemAlertDefinition,
} from "@/lib/system-alerts";

export const dynamic = "force-dynamic";

const TRANSITIONS = ["ACTIVATED", "RESOLVED"] as const;

const querySchema = z.object({
  page: z.preprocess((val) => (val ? Number(val) : 1), z.number().int().min(1).max(1000)),
  pageSize: z.preprocess((val) => (val ? Number(val) : 20), z.number().int().min(1).max(100)),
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

/**
 * GET /api/admin/alerts/events
 * 系统告警生命周期事件（触发/恢复）与当前活跃告警，仅 audit:read。
 */
export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "audit:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：审计日志查看" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    const { searchParams } = new URL(request.url);
    const params = querySchema.parse({
      page: searchParams.get("page"),
      pageSize: searchParams.get("pageSize"),
      alertKey: searchParams.get("alertKey") || undefined,
      transition: searchParams.get("transition") || undefined,
      startDate: searchParams.get("startDate") || undefined,
      endDate: searchParams.get("endDate") || undefined,
    });

    const startDate = params.startDate
      ? (parseUtc8DateBoundary(params.startDate, false) ?? undefined)
      : undefined;
    const endDate = params.endDate
      ? (parseUtc8DateBoundary(params.endDate, true) ?? undefined)
      : undefined;
    if ((params.startDate && !startDate) || (params.endDate && !endDate)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_DATE", message: "日期格式错误" } },
        { status: 400 }
      );
    }

    const can = (permission: Parameters<typeof hasAdminPermission>[1]) =>
      hasAdminPermission(admin, permission);
    const allowedAlertKeys = SYSTEM_ALERT_DEFINITIONS.map((item) => item.key).filter((key) =>
      canAccessSystemAlert(key, can)
    );
    if (params.alertKey && !allowedAlertKeys.includes(params.alertKey as never)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无权查看该告警" } },
        { status: 403 }
      );
    }
    const where: Prisma.SystemAlertEventWhereInput = {
      alertKey: params.alertKey
        ? params.alertKey
        : allowedAlertKeys.length > 0
          ? { in: allowedAlertKeys }
          : { in: [] },
      ...(params.transition ? { transition: params.transition } : {}),
      ...(startDate || endDate
        ? {
            occurredAt: {
              ...(startDate ? { gte: startDate } : {}),
              ...(endDate ? { lte: endDate } : {}),
            },
          }
        : {}),
    };

    const [rows, total, activeStates, dismissals] = await Promise.all([
      prisma.systemAlertEvent.findMany({
        where,
        orderBy: [{ occurredAt: "desc" }, { id: "asc" }],
        skip: (params.page - 1) * params.pageSize,
        take: params.pageSize,
        select: {
          id: true,
          alertKey: true,
          transition: true,
          count: true,
          previousCount: true,
          occurredAt: true,
        },
      }),
      prisma.systemAlertEvent.count({ where }),
      getActiveSystemAlertStates(),
      listSystemAlertDismissals(admin.id),
    ]);

    const items = rows.map((row) => {
      const definition = getSystemAlertDefinition(row.alertKey);
      return {
        id: row.id,
        alertKey: row.alertKey,
        label: definition?.label ?? row.alertKey,
        href: definition?.href ?? null,
        severity: definition?.severity ?? "warning",
        transition: row.transition,
        count: row.count,
        previousCount: row.previousCount,
        occurredAt: row.occurredAt.toISOString(),
      };
    });

    // 查看告警事件同样留痕；同一管理员 5 分钟内合并。
    const recentView = await prisma.auditLog.findFirst({
      where: {
        action: "audit_log_view",
        adminId: admin.id,
        createdAt: { gte: new Date(Date.now() - 5 * 60 * 1000) },
      },
      select: { id: true },
    });
    if (!recentView) {
      await createAuditLog({
        action: "audit_log_view",
        targetType: "system",
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "session",
        sessionJti: admin.jti ?? null,
        source: "WEB",
        detail: {
          surface: "admin_alert_events",
          filters: {
            alertKey: params.alertKey ?? null,
            transition: params.transition ?? null,
            startDate: params.startDate ?? null,
            endDate: params.endDate ?? null,
          },
          page: params.page,
          pageSize: params.pageSize,
          count: items.length,
        },
        adminId: admin.id,
        request,
      });
    }

    return NextResponse.json(
      {
        success: true,
        data: {
          items,
          canManageGlobal: admin.role === "owner",
          pagination: {
            page: params.page,
            pageSize: params.pageSize,
            total,
            totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
          },
          activeStates: activeStates
            .filter((state) => allowedAlertKeys.includes(state.key as never))
            .map((state) => ({
            key: state.key,
            label: state.label,
            href: state.href,
            severity: state.severity ?? "warning",
            count: state.count,
            canManage: canAccessSystemAlert(state.key, (permission) =>
              hasAdminPermission(admin, permission)
            ),
            firstSeenAt: state.firstSeenAt?.toISOString() ?? null,
            lastSeenAt: state.lastSeenAt?.toISOString() ?? null,
            })),
          dismissals: dismissals
            .filter((item) => allowedAlertKeys.includes(item.alertKey as never))
            .map((item) => ({
              alertKey: item.alertKey,
              count: item.count,
              dismissedAt: item.dismissedAt.toISOString(),
              scope: item.scope,
            })),
          generatedAt: new Date().toISOString(),
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "VALIDATION_ERROR", message: "参数错误", details: error.issues },
        },
        { status: 400 }
      );
    }
    apiConsole.error("[AdminAlertEvents] GET 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "查询失败" } },
      { status: 500 }
    );
  }
}
