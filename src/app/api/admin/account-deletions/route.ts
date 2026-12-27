/**
 * 管理端账号注销申请 API
 * GET  /api/admin/account-deletions - 注销申请列表（默认 FAILED，支持 status 筛选；手机号脱敏）
 * POST /api/admin/account-deletions - 人工重试（body: { id }）：
 *       仅 FAILED 可重试，同步调用 executeAccountDeletion 立即执行并返回结果
 *       （比重置回 PENDING 等下轮 cron 更优：管理员能立即看到成败）
 *
 * 权限：读 users:read（用户安全信息查看）；重试 users:security:write（资金/安全类，
 * 注销执行不可逆，与重置密码/积分调整同级别）
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { rateLimit, getClientIP } from "@/lib/ratelimit";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { isAdminApprovalEnforced } from "@/lib/admin-approval-guard";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { maskPhone } from "@/lib/mask-phone";
import {
  executeAccountDeletion,
  DELETION_STATUS,
  MAX_DELETION_ATTEMPTS,
} from "@/lib/account-deletion";
import { apiConsole } from "@/lib/logger";
import { invalidateAdminStats } from "@/lib/admin-stats-invalidate";
import { parseAdminJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

const querySchema = z.object({
  page: z.preprocess((val) => (val ? Number(val) : 1), z.number().min(1).max(1000)),
  pageSize: z.preprocess((val) => (val ? Number(val) : 20), z.number().min(1).max(100)),
  status: z
    .enum([
      DELETION_STATUS.PENDING,
      DELETION_STATUS.RUNNING,
      DELETION_STATUS.CANCELLED,
      DELETION_STATUS.COMPLETED,
      DELETION_STATUS.FAILED,
    ])
    .nullish(),
});

export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "users:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：用户查看" } },
        { status: 403 }
      );
    }

    const ip = getClientIP(request);
    const limitResult = await rateLimit(ip, "default", { maxRequests: 60, windowMs: 60 * 1000 });
    if (!limitResult.success) {
      return NextResponse.json(
        { success: false, error: { code: "RATE_LIMITED", message: "请求过于频繁，请稍后再试" } },
        { status: 429 }
      );
    }

    const { searchParams } = new URL(request.url);
    const params = querySchema.parse({
      page: searchParams.get("page"),
      pageSize: searchParams.get("pageSize"),
      status: searchParams.get("status"),
    });

    // 默认展示 FAILED（人工介入主场景）
    const status = params.status ?? DELETION_STATUS.FAILED;
    const where = { status };
    const [requests, total] = await Promise.all([
      prisma.accountDeletionRequest.findMany({
        where,
        skip: (params.page - 1) * params.pageSize,
        take: params.pageSize,
        orderBy: { requestedAt: "desc" },
        select: {
          id: true,
          userId: true,
          status: true,
          reason: true,
          requestedAt: true,
          scheduledAt: true,
          cancelledAt: true,
          completedAt: true,
          attempts: true,
          lastError: true,
        },
      }),
      prisma.accountDeletionRequest.count({ where }),
    ]);

    // 关联用户信息（手机号脱敏展示；已匿名用户显示占位号原样）
    const userIds = [...new Set(requests.map((r) => r.userId))];
    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, phone: true, nickname: true, status: true },
    });
    const userMap = new Map(users.map((u) => [u.id, u]));

    const items = requests.map((r) => {
      const user = userMap.get(r.userId);
      return {
        ...r,
        userPhone: user ? maskPhone(user.phone) : null,
        userNickname: user?.nickname ?? null,
        userStatus: user?.status ?? null,
      };
    });

    return NextResponse.json({
      success: true,
      data: {
        items,
        pagination: {
          page: params.page,
          pageSize: params.pageSize,
          total,
          totalPages: Math.ceil(total / params.pageSize),
        },
      },
    });
  } catch (error) {
    apiConsole.error("[AdminAccountDeletions] 列表异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}

const retrySchema = z.object({
  id: z.string().min(1),
  /** 自动重试达到上限后，管理员显式重置 attempts 并立即执行（写审计） */
  force: z.boolean().optional(),
  reason: z.string().trim().min(2, "请填写重试原因或工单号").max(200),
});

export async function POST(request: NextRequest) {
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

    // 注销重试会不可逆地执行账号匿名化，必须与“删除用户”同一权限口径，
    // 不能只凭 users:security:write（重置密码等安全操作）放行。
    if (!hasAdminPermission(admin, "users:delete")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：用户删除" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request);
    if (rateLimitResponse) return rateLimitResponse;

    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const bodyResult = await parseAdminJsonBody<unknown>(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = retrySchema.safeParse(bodyResult.data);
    if (!parsed.success || !validateCUID(parsed.data.id)) {
      return invalidIdResponse();
    }
    const { id, force, reason } = parsed.data;

    const deletionRequest = await prisma.accountDeletionRequest.findUnique({
      where: { id },
      select: { id: true, userId: true, status: true, attempts: true },
    });
    if (!deletionRequest) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "注销申请不存在" } },
        { status: 404 }
      );
    }

    // 与 users/[id] DELETE 保持同一口径：审批开启时非 owner 不得直接执行不可逆注销。
    if (isAdminApprovalEnforced() && admin.role !== "owner") {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "APPROVAL_REQUIRED",
            message: "账号注销重试需要 owner 审批，请前往审批中心提交删除用户申请",
            details: { policyKey: "user.delete", userId: deletionRequest.userId },
          },
        },
        { status: 403 }
      );
    }

    // 仅 FAILED 允许人工重试：PENDING 等 cron 自然到期，RUNNING 执行中，
    // COMPLETED/CANCELLED 已是终态，重试均无意义且可能引发竞态
    if (deletionRequest.status !== DELETION_STATUS.FAILED) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "RETRY_NOT_ALLOWED",
            message: `当前状态（${deletionRequest.status}）不可重试，仅失败的申请支持人工重试`,
          },
        },
        { status: 409 }
      );
    }

    // 自动重试达到上限：默认拒绝，管理员可显式 force 重置 attempts（写审计）
    if (deletionRequest.attempts >= MAX_DELETION_ATTEMPTS && !force) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ATTEMPTS_EXHAUSTED",
            message: `该申请已自动重试 ${deletionRequest.attempts} 次仍失败，请勾选“强制重试”或联系技术排查`,
          },
        },
        { status: 409 }
      );
    }

    const auditId = await beginAuditLog({
      action: "account_deletion_retry",
      targetType: "user",
      targetId: deletionRequest.userId,
      detail: { requestId: id, force, reason, previousAttempts: deletionRequest.attempts },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "step_up",
      sessionJti: admin.jti ?? null,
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

    let result: Awaited<ReturnType<typeof executeAccountDeletion>>;
    try {
      if (force && deletionRequest.attempts >= MAX_DELETION_ATTEMPTS) {
        await prisma.accountDeletionRequest.updateMany({
          where: { id, status: DELETION_STATUS.FAILED },
          data: { attempts: 0, lastError: null, lockedAt: null, leaseToken: null },
        });
      }

      // 管理端重试属于管理员替代操作，不再向原手机号发送注销回执。
      result = await executeAccountDeletion(id, {
        notifyUser: false,
        auditActor: admin,
        source: "admin",
      });
    } catch (error) {
      await finishAuditLog(auditId, "FAILURE", { requestId: id, error: "EXCEPTION" });
      throw error;
    }

    await finishAuditLog(
      auditId,
      result === "completed" ? "SUCCESS" : result === "skipped" ? "PARTIAL" : "FAILURE",
      { requestId: id, result, previousAttempts: deletionRequest.attempts }
    );

    const message =
      result === "completed"
        ? "重试成功，账号已完成注销"
        : result === "skipped"
          ? "申请状态已变化（可能被并发执行或撤回），请刷新查看最新状态"
          : "重试仍失败，请查看失败原因或稍后再试";

    invalidateAdminStats();
    return NextResponse.json({ success: true, data: { status: result, message } });
  } catch (error) {
    apiConsole.error("[AdminAccountDeletions] 重试异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
