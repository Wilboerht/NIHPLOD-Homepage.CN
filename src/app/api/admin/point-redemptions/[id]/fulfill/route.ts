/**
 * 积分兑换履约 API（管理端）
 * POST /api/admin/point-redemptions/[id]/fulfill - 标记已履约（可选录入运单号）
 *
 * Body: { waybillNo?: string } - 运单号（顺丰 SF 开头，选填；填写后用户端可查物流轨迹）
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { requireMoneyOperationTotp } from "@/lib/admin-totp";
import { fulfillRedemption } from "@/lib/point-gifts";
import { parseAdminJsonBody } from "@/lib/request-body";
import { invalidateAdminStats } from "@/lib/admin-stats-invalidate";

export const dynamic = "force-dynamic";

const fulfillSchema = z.object({
  waybillNo: z
    .string()
    .trim()
    .max(32, "运单号过长")
    .regex(/^[A-Za-z0-9-]{8,32}$/, "运单号格式不正确")
    .optional()
    .or(z.literal("")),
  totpCode: z.string().max(20).optional(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "redemptions:fulfill")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：兑换履约" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "point-redemptions:write");
    if (rateLimitResponse) return rateLimitResponse;

    const { id } = await params;
    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok && bodyResult.response.status === 413) return bodyResult.response;
    const parsed = fulfillSchema.safeParse(bodyResult.ok ? bodyResult.data : {});
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_PARAMS", message: parsed.error.issues[0]?.message || "参数错误" },
        },
        { status: 400 }
      );
    }

    const waybillNo = parsed.data.waybillNo?.trim() || undefined;

    const totpResponse = await requireMoneyOperationTotp(admin.id, parsed.data.totpCode, {
      request,
      admin,
    });
    if (totpResponse) return totpResponse;

    const auditId = await beginAuditLog({
      action: "point_redemption_fulfill",
      targetType: "point_redemption",
      targetId: id,
      detail: { waybillNo: waybillNo ?? null },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      adminId: admin.id,
      request,
    });
    if (!auditId) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝操作" },
        },
        { status: 503 }
      );
    }

    let result: Awaited<ReturnType<typeof fulfillRedemption>>;
    try {
      result = await fulfillRedemption({ redemptionId: id, adminId: admin.id, waybillNo });
    } catch (error) {
      await finishAuditLog(auditId, "FAILURE", { error: "EXCEPTION" });
      throw error;
    }

    if (!result.ok) {
      await finishAuditLog(auditId, "FAILURE", { code: result.code ?? "UNKNOWN" });
      const statusMap: Record<string, number> = {
        NOT_FOUND: 404,
        ALREADY_PROCESSED: 409,
        NEGATIVE_BALANCE: 409,
        USER_INACTIVE: 409,
        FULFILL_PROTECTION_ACTIVE: 409,
      };
      const message =
        result.code === "ALREADY_PROCESSED"
          ? "该兑换已处理"
          : result.code === "NEGATIVE_BALANCE"
            ? `用户当前积分为负（${result.available ?? 0}），请先人工调整/取消兑换后再履约`
            : result.code === "USER_INACTIVE"
              ? "用户账号已注销/冻结，不能履约"
              : result.code === "FULFILL_PROTECTION_ACTIVE"
                ? `订单仍在 ${result.protectionDays ?? 0} 天履约保护期内，请于 ${result.fulfillableAt ? new Date(result.fulfillableAt).toLocaleString("zh-CN") : "期满后"} 再发货`
                : "兑换记录不存在";
      return NextResponse.json(
        { success: false, error: { code: result.code, message } },
        { status: statusMap[result.code ?? ""] ?? 500 }
      );
    }

    await finishAuditLog(auditId, "SUCCESS", { waybillNo: waybillNo ?? null });
    invalidateAdminStats();

    return NextResponse.json({ success: true, data: { message: "已标记履约" } });
  } catch (error) {
    apiConsole.error("[AdminPointRedemptions] 履约失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
