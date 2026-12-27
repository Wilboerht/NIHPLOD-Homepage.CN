import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { createAuditLog } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import {
  processEmailSendJobs,
  repairEmailSendJobPersistence,
  retryEmailSendJob,
  retryPartialEmailSendJob,
} from "@/lib/email/send-queue";
import { canAccessEmailAccount } from "@/lib/email/access";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    if (!hasAdminPermission(admin, "email:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件发送" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:send", admin.id);
    if (limited) return limited;
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const job = await prisma.emailSendJob.findUnique({
      where: { id },
      select: {
        id: true,
        subject: true,
        status: true,
        account: { select: { allowedRoles: true } },
      },
    });
    if (!job) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "发送任务不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    if (!canAccessEmailAccount(admin.role, job.account.allowedRoles)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无权操作该邮箱任务" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    if (!["FAILED", "PARTIAL", "SENT_UNPERSISTED"].includes(job.status)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "EMAIL_SEND_JOB_NOT_RETRYABLE",
            message: "只有失败、部分送达或留档失败任务可以处理",
          },
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    const retried =
      job.status === "PARTIAL"
        ? await retryPartialEmailSendJob(id)
        : job.status === "SENT_UNPERSISTED"
          ? await repairEmailSendJobPersistence(id)
          : await retryEmailSendJob(id);
    if (!retried) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "EMAIL_SEND_JOB_BUSY", message: "任务状态已变化，请刷新" },
        },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }

    await createAuditLog({
      action: "email_send",
      targetType: "email_message",
      targetId: id,
      targetLabel: job.subject.slice(0, 200),
      detail: { queued: true, retry: true, rejectedOnly: job.status === "PARTIAL", jobId: id },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      sessionJti: admin.jti ?? null,
      adminId: admin.id,
      request,
    });

    void processEmailSendJobs(1).catch((error) => {
      apiConsole.error("[AdminEmail] 重试队列任务立即处理失败:", error);
    });

    return NextResponse.json(
      {
        success: true,
        data: {
          jobId: id,
          message:
            job.status === "PARTIAL"
              ? "已加入拒绝收件人补发队列"
              : job.status === "SENT_UNPERSISTED"
                ? "本地留档已修复"
                : "已重新加入发送队列",
        },
      },
      { status: 202, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 重试发送任务失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
