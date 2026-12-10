import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { createAuditLog } from "@/lib/audit";
import { maskAuditText } from "@/lib/audit-sanitize";
import { maskIp } from "@/lib/mask-phone";
import { parseUtc8DateBoundary } from "@/lib/timezone";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

const NOTIFICATION_TYPES = ["admin", "contact", "job", "points", "redemption", "ops"] as const;
const DELIVERY_STATUSES = ["sent", "queued", "failed", "suppressed"] as const;

const querySchema = z.object({
  page: z.preprocess((val) => (val ? Number(val) : 1), z.number().int().min(1).max(1000)),
  pageSize: z.preprocess((val) => (val ? Number(val) : 20), z.number().int().min(1).max(100)),
  type: z.enum(NOTIFICATION_TYPES).optional(),
  delivery: z.enum(DELIVERY_STATUSES).optional(),
  startDate: z.string().max(32).optional(),
  endDate: z.string().max(32).optional(),
});

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
} as const;

const IPV4_IN_TEXT = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const MAX_LINES = 20;
const MAX_LINE_LENGTH = 500;

/**
 * 告警历史来自审计日志中的 `admin_alert_sent`（企业微信通知流水），
 * 列表接口不返回完整 detail；这里只回传展示所需的脱敏子集。
 */
function maskAlertLine(line: string): string {
  const masked = maskAuditText(line).replace(IPV4_IN_TEXT, (ip) => maskIp(ip));
  return masked.length > MAX_LINE_LENGTH ? `${masked.slice(0, MAX_LINE_LENGTH)}…` : masked;
}

function readAlertDetail(
  value: unknown,
  includeLines: boolean
): {
  title: string;
  type: string | null;
  ruleKey: string | null;
  eventKey: string | null;
  delivery: (typeof DELIVERY_STATUSES)[number] | null;
  lines: string[];
  linesRestricted: boolean;
  detailTruncated: boolean;
} {
  const detail =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const delivery =
    typeof detail.delivery === "string" &&
    (DELIVERY_STATUSES as readonly string[]).includes(detail.delivery)
      ? (detail.delivery as (typeof DELIVERY_STATUSES)[number])
      : null;
  const rawLines = Array.isArray(detail.lines)
    ? detail.lines.filter((line): line is string => typeof line === "string")
    : [];
  const lines = includeLines ? rawLines.slice(0, MAX_LINES).map(maskAlertLine) : [];
  return {
    title:
      typeof detail.title === "string" && detail.title.trim()
        ? maskAuditText(detail.title.trim()).slice(0, 200)
        : "管理端告警",
    type: typeof detail.type === "string" ? detail.type : null,
    ruleKey: typeof detail.ruleKey === "string" ? detail.ruleKey : null,
    eventKey: typeof detail.eventKey === "string" ? detail.eventKey : null,
    delivery,
    lines,
    linesRestricted: !includeLines && rawLines.length > 0,
    detailTruncated: detail.truncated === true,
  };
}

/**
 * GET /api/admin/alerts
 * 管理端告警历史（企业微信通知流水），仅 audit:read。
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

    const canViewSensitiveDetail = hasAdminPermission(admin, "audit:sensitive:read");

    const { searchParams } = new URL(request.url);
    const params = querySchema.parse({
      page: searchParams.get("page"),
      pageSize: searchParams.get("pageSize"),
      type: searchParams.get("type") || undefined,
      delivery: searchParams.get("delivery") || undefined,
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

    const filters: Prisma.AuditLogWhereInput[] = [];
    if (params.type) {
      filters.push({ detail: { path: ["type"], equals: params.type } });
    }
    if (params.delivery) {
      filters.push({ detail: { path: ["delivery"], equals: params.delivery } });
    }
    const where: Prisma.AuditLogWhereInput = {
      action: "admin_alert_sent",
      actorType: "SYSTEM",
      ...(startDate || endDate
        ? {
            createdAt: {
              ...(startDate ? { gte: startDate } : {}),
              ...(endDate ? { lte: endDate } : {}),
            },
          }
        : {}),
      ...(filters.length > 0 ? { AND: filters } : {}),
    };

    const [rows, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: (params.page - 1) * params.pageSize,
        take: params.pageSize,
        select: {
          id: true,
          createdAt: true,
          outcome: true,
          targetId: true,
          detail: true,
        },
      }),
      prisma.auditLog.count({ where }),
    ]);

    const items = rows.map((row) => {
      const parsed = readAlertDetail(row.detail, canViewSensitiveDetail);
      return {
        id: row.id,
        action: "admin_alert_sent",
        outcome: row.outcome,
        createdAt: row.createdAt.toISOString(),
        title: parsed.title,
        type: parsed.type,
        ruleKey: parsed.ruleKey ?? row.targetId,
        eventKey: parsed.eventKey,
        delivery: parsed.delivery,
        lines: parsed.lines,
        linesRestricted: parsed.linesRestricted,
        detailTruncated: parsed.detailTruncated,
      };
    });

    // 查看告警历史同样留痕；同一管理员 5 分钟内合并（与审计日志列表一致）。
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
          surface: "admin_alert_history",
          filters: {
            type: params.type ?? null,
            delivery: params.delivery ?? null,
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
          pagination: {
            page: params.page,
            pageSize: params.pageSize,
            total,
            totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
          },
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
    apiConsole.error("[AdminAlerts] GET 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "查询失败" } },
      { status: 500 }
    );
  }
}
