/**
 * 积分兑换取消 API（管理端，仅超级管理员）
 * POST /api/admin/point-redemptions/[id]/cancel - 取消待履约兑换并退还积分
 *
 * Body: { note?: string } - 取消原因（写入退还流水备注）
 * 退款走正向 ADJUST 流水（6 个月有效期），可重复触发时幂等防重。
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
import { isRedemptionCancelApprovalRequired } from "@/lib/admin-approval-policy";
import { isAdminApprovalEnforced } from "@/lib/admin-approval-guard";
import {
  assertDirectRefundLimit,
  DirectMoneyLimitExceededError,
} from "@/lib/admin-direct-limits";
import { prisma } from "@/lib/prisma";
import { cancelRedemption } from "@/lib/point-gifts";
import { parseAdminJsonBody } from "@/lib/request-body";
import { invalidateAdminStats } from "@/lib/admin-stats-invalidate";

export const dynamic = "force-dynamic";

const cancelSchema = z.object({
  note: z.string().trim().max(200, "取消原因过长").optional(),
  // 资金类操作二次验证码（TOTP 或备用码）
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
    if (!hasAdminPermission(admin, "redemptions:cancel")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：取消兑换并退分" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "point-redemptions:cancel");
    if (rateLimitResponse) return rateLimitResponse;

    const { id } = await params;
    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok && bodyResult.response.status === 413) return bodyResult.response;
    const parsed = cancelSchema.safeParse(bodyResult.ok ? bodyResult.data : {});
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_PARAMS", message: parsed.error.issues[0]?.message || "参数错误" },
        },
        { status: 400 }
      );
    }

    // 非 owner 必须先判断状态再判断审批阈值，避免已履约记录返回误导性提示。
    if (isAdminApprovalEnforced() && admin.role !== "owner") {
      const redemption = await prisma.pointRedemption.findUnique({
        where: { id },
        select: { points: true, status: true },
      });
      if (!redemption) {
        return NextResponse.json(
          { success: false, error: { code: "NOT_FOUND", message: "兑换记录不存在" } },
          { status: 404 }
        );
      }
      if (redemption.status !== "PENDING") {
        return NextResponse.json(
          {
            success: false,
            error: { code: "ALREADY_PROCESSED", message: "该兑换已处理，无法取消" },
          },
          { status: 409 }
        );
      }
      if (isRedemptionCancelApprovalRequired(redemption.points)) {
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "APPROVAL_REQUIRED",
              message: "该操作需要 owner 审批，请前往审批中心提交申请",
              details: { policyKey: "redemption.cancel" },
            },
          },
          { status: 403 }
        );
      }
      // 单笔阈值可被拆单绕过：非 owner 直连退分还受日累计上限约束
      try {
        await assertDirectRefundLimit(admin.id, redemption.points);
      } catch (error) {
        if (error instanceof DirectMoneyLimitExceededError) {
          return NextResponse.json(
            {
              success: false,
              error: {
                code: "APPROVAL_REQUIRED",
                message: `今日直连退分已累计 ${error.used} 分，本次 ${error.requested} 分将超过上限 ${error.cap} 分，请提交 owner 审批`,
                details: { policyKey: "redemption.cancel", reason: "cumulative" },
              },
            },
            { status: 403 }
          );
        }
        throw error;
      }
    }

    // 资金类操作：二次验证（TOTP / 备用码）
    const totpResponse = await requireMoneyOperationTotp(admin.id, parsed.data.totpCode, {
      request,
      admin,
    });
    if (totpResponse) return totpResponse;

    const auditId = await beginAuditLog({
      action: "point_redemption_cancel",
      targetType: "point_redemption",
      targetId: id,
      detail: { note: parsed.data.note ?? null },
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

    let result: Awaited<ReturnType<typeof cancelRedemption>>;
    try {
      result = await cancelRedemption({
        redemptionId: id,
        note: parsed.data.note,
        actorType: "ADMIN",
        actorId: admin.id,
      });
    } catch (error) {
      await finishAuditLog(auditId, "FAILURE", { error: "EXCEPTION" });
      throw error;
    }

    if (!result.ok) {
      await finishAuditLog(auditId, "FAILURE", { code: result.code ?? "UNKNOWN" });
      const statusMap: Record<string, number> = {
        NOT_FOUND: 404,
        ALREADY_PROCESSED: 409,
      };
      return NextResponse.json(
        {
          success: false,
          error: {
            code: result.code,
            message:
              result.code === "ALREADY_PROCESSED" ? "该兑换已处理，无法取消" : "兑换记录不存在",
          },
        },
        { status: statusMap[result.code ?? ""] ?? 500 }
      );
    }

    await finishAuditLog(auditId, "SUCCESS", {
      refundedPoints: result.points,
      note: parsed.data.note ?? null,
    });
    invalidateAdminStats();

    const message =
      result.points && result.points > 0
        ? `已取消兑换并退还 ${result.points} 积分`
        : "已取消兑换；用户已注销，未退还积分";
    return NextResponse.json({
      success: true,
      data: { message, refundedPoints: result.points ?? 0 },
    });
  } catch (error) {
    apiConsole.error("[AdminPointRedemptions] 取消失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
