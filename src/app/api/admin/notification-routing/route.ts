/**
 * 企业微信事件路由控制 API
 * GET  /api/admin/notification-routing  查看事件/目标矩阵
 * PATCH /api/admin/notification-routing 更新单个事件/目标
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireAdminStepUp, requireFreshAdminTotp } from "@/lib/admin-totp";
import { createAuditLogTx } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { parseAdminJsonBody } from "@/lib/request-body";
import { getWecomEventAllowedTargets, getWecomEventDefinition } from "@/lib/wecom-events";
import {
  buildWecomRoutingMatrix,
  getWecomRouteOverridesUncached,
  invalidateWecomRoutingCache,
  resolveEventTargetState,
  type WecomRouteOverrideRow,
} from "@/lib/wecom-routing";
import {
  WECOM_TARGET_IDS,
  getWecomTargetConfigState,
  WECOM_TARGET_LABELS,
  type WecomTargetId,
} from "@/lib/wecom";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;
const TARGETS = WECOM_TARGET_IDS;
const MAX_MUTE_MS = 24 * 60 * 60 * 1000;

const updateSchema = z.object({
  eventKey: z.string().trim().min(1).max(100),
  target: z.enum(TARGETS),
  enabled: z.boolean(),
  mutedUntil: z.string().datetime().optional().nullable(),
  reason: z.string().trim().max(500).optional(),
  totpCode: z.string().trim().max(32).optional(),
});

function jsonError(code: string, message: string, status = 400): NextResponse {
  return NextResponse.json({ success: false, error: { code, message } }, { status });
}

function isOwner(role: string): boolean {
  return role === "owner";
}

function recentOutboxItem(row: {
  id: string;
  eventType: string;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: Date;
  payload: unknown;
}) {
  const payload =
    row.payload && typeof row.payload === "object" ? (row.payload as Record<string, unknown>) : {};
  return {
    id: row.id,
    eventType: row.eventType,
    eventKey: typeof payload.eventKey === "string" ? payload.eventKey : null,
    target: typeof payload.target === "string" ? payload.target : null,
    status: row.status,
    attempts: row.attempts,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
  };
}

async function loadRecentOutbox() {
  const [rows, grouped] = await Promise.all([
    prisma.notificationOutbox.findMany({
      where: { channel: "WECOM" },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: {
        id: true,
        eventType: true,
        status: true,
        attempts: true,
        lastError: true,
        createdAt: true,
        payload: true,
      },
    }),
    prisma.notificationOutbox.groupBy({
      by: ["status"],
      where: { channel: "WECOM" },
      _count: { _all: true },
    }),
  ]);
  return {
    items: rows.map(recentOutboxItem),
    counts: Object.fromEntries(grouped.map((row) => [row.status, row._count._all])),
  };
}

export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) return jsonError("UNAUTHORIZED", "未授权", 401);
    if (!hasAdminPermission(admin, "notifications:read")) {
      return jsonError("FORBIDDEN", "权限不足：通知路由查看", 403);
    }
    const rateLimitResponse = await checkAdminRateLimit(
      request,
      "notification-routing:read",
      admin.id
    );
    if (rateLimitResponse) return rateLimitResponse;

    const [overrides, recentOutbox] = await Promise.all([
      getWecomRouteOverridesUncached(),
      loadRecentOutbox(),
    ]);
    const matrix = buildWecomRoutingMatrix(overrides);

    return NextResponse.json(
      {
        success: true,
        data: {
          targets: TARGETS.map((target) => ({
            id: target,
            label: WECOM_TARGET_LABELS[target],
            ...getWecomTargetConfigState(target),
          })),
          events: matrix,
          recentOutbox,
          capabilities: {
            canWrite: hasAdminPermission(admin, "notifications:write"),
            canManageMain: isOwner(admin.role) && hasAdminPermission(admin, "notifications:write"),
            canManageCritical: isOwner(admin.role),
            canTestMain: isOwner(admin.role) && hasAdminPermission(admin, "notifications:write"),
          },
          now: new Date().toISOString(),
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[NotificationRouting] 查询失败:", error);
    return jsonError("INTERNAL_ERROR", "服务器错误", 500);
  }
}

export async function PATCH(request: NextRequest) {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();

  try {
    const admin = await verifyAuth(request);
    if (!admin) return jsonError("UNAUTHORIZED", "未授权", 401);
    if (!hasAdminPermission(admin, "notifications:write")) {
      return jsonError("FORBIDDEN", "权限不足：通知路由修改", 403);
    }
    const rateLimitResponse = await checkAdminRateLimit(
      request,
      "notification-routing:write",
      admin.id
    );
    if (rateLimitResponse) return rateLimitResponse;

    const bodyResult = await parseAdminJsonBody<unknown>(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = updateSchema.safeParse(bodyResult.data);
    if (!parsed.success) return jsonError("INVALID_PARAMS", "参数错误");
    const body = parsed.data;
    const event = getWecomEventDefinition(body.eventKey);
    if (!event) return jsonError("INVALID_EVENT", "未知的通知事件");
    const allowed = getWecomEventAllowedTargets(event);
    if (!allowed.includes(body.target)) {
      return jsonError("TARGET_NOT_ALLOWED", "该事件不允许投递到目标群");
    }

    const criticalMain = event.critical === true && body.target === "main";
    if (body.target === "main" && !isOwner(admin.role)) {
      return jsonError("OWNER_REQUIRED", "综合管理群路由仅 owner 可修改", 403);
    }

    let mutedUntil: Date | null = null;
    if (criticalMain) {
      if (!body.reason || body.reason.trim().length < 2) {
        return jsonError("REASON_REQUIRED", "临时静音或恢复必须填写原因");
      }
      const totpResponse = await requireFreshAdminTotp(admin.id, body.totpCode);
      if (totpResponse) return totpResponse;

      if (body.enabled) {
        if (body.mutedUntil) {
          return jsonError("INVALID_PARAMS", "恢复时不能同时设置静音截止时间");
        }
      } else {
        const raw = body.mutedUntil ? new Date(body.mutedUntil) : null;
        if (!raw || !Number.isFinite(raw.getTime())) {
          return jsonError("MUTE_REQUIRED", "critical 综合管理群路由只能临时静音，必须填写截止时间");
        }
        const diff = raw.getTime() - Date.now();
        if (diff <= 0 || diff > MAX_MUTE_MS) {
          return jsonError("MUTE_TOO_LONG", "临时静音时长必须在 1 分钟到 24 小时之间");
        }
        mutedUntil = raw;
      }
    } else {
      if (body.mutedUntil) {
        return jsonError("INVALID_PARAMS", "仅 critical 综合管理群路由允许临时静音");
      }
      const stepUp = await requireAdminStepUp(request, admin);
      if (stepUp) return stepUp;
      if (!body.enabled && body.target === "main" && !isOwner(admin.role)) {
        return jsonError("OWNER_REQUIRED", "综合管理群路由仅 owner 可修改", 403);
      }
    }

    const now = new Date();
    const before = await prisma.wecomRouteOverride.findUnique({
      where: { eventKey_target: { eventKey: event.key, target: body.target } },
    });

    await prisma.$transaction(async (tx) => {
      await tx.wecomRouteOverride.deleteMany({
        where: { eventKey: event.key, target: body.target },
      });

      const defaultEnabled = event.defaultTargets.includes(body.target as WecomTargetId);
      const shouldStore = body.enabled !== defaultEnabled || mutedUntil !== null;
      let afterRow: WecomRouteOverrideRow | undefined;
      if (shouldStore) {
        const row = await tx.wecomRouteOverride.create({
          data: {
            eventKey: event.key,
            target: body.target,
            enabled: body.enabled,
            mutedUntil,
            updatedById: admin.id,
            updatedByEmail: admin.email,
          },
        });
        afterRow = row;
      }

      await createAuditLogTx(tx, {
        action: "wecom_route_update",
        targetType: "notification_route",
        targetId: `${event.key}:${body.target}`,
        targetLabel: `${event.label} · ${WECOM_TARGET_LABELS[body.target]}`,
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: criticalMain ? "totp" : "step_up",
        sessionJti: admin.jti ?? null,
        source: "WEB",
        reason: body.reason,
        detail: {
          eventKey: event.key,
          target: body.target,
          before: before
            ? {
                enabled: before.enabled,
                mutedUntil: before.mutedUntil?.toISOString() ?? null,
              }
            : null,
          after: afterRow
            ? {
                enabled: afterRow.enabled,
                mutedUntil: afterRow.mutedUntil
                  ? new Date(afterRow.mutedUntil).toISOString()
                  : null,
              }
            : null,
          effective: resolveEventTargetState(event, body.target, afterRow, now),
          reason: body.reason ?? null,
        },
        adminId: admin.id,
      });
    });

    invalidateWecomRoutingCache();
    return NextResponse.json({ success: true, data: { eventKey: event.key, target: body.target } });
  } catch (error) {
    apiConsole.error("[NotificationRouting] 更新失败:", error);
    return jsonError("INTERNAL_ERROR", "服务器错误", 500);
  }
}
