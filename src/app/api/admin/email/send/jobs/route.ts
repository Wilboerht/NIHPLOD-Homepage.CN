import { NextRequest, NextResponse } from "next/server";
import { verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    if (!hasAdminPermission(admin, "email:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件队列查看" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const rawLimit = new URL(request.url).searchParams.get("limit");
    const parsedLimit = rawLimit ? Number(rawLimit) : 20;
    const limit = Number.isFinite(parsedLimit) ? Math.min(50, Math.max(1, parsedLimit)) : 20;

    const jobs = await prisma.emailSendJob.findMany({
      where:
        admin.role === "owner" ? undefined : { account: { allowedRoles: { has: admin.role } } },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        id: true,
        status: true,
        subject: true,
        attempts: true,
        maxAttempts: true,
        lastError: true,
        createdAt: true,
        startedAt: true,
        finishedAt: true,
        messageId: true,
        internetMessageId: true,
        account: { select: { address: true, displayName: true } },
        attachments: { select: { isDangerous: true } },
      },
    });

    return NextResponse.json(
      {
        success: true,
        data: {
          items: jobs.map((job) => ({
            id: job.id,
            status: job.status,
            subject: job.subject,
            attempts: job.attempts,
            maxAttempts: job.maxAttempts,
            lastError: job.lastError,
            createdAt: job.createdAt.toISOString(),
            startedAt: job.startedAt?.toISOString() ?? null,
            finishedAt: job.finishedAt?.toISOString() ?? null,
            messageId: job.messageId,
            internetMessageId: job.internetMessageId,
            account: job.account,
            attachmentCount: job.attachments.length,
            hasDangerousAttachment: job.attachments.some((attachment) => attachment.isDangerous),
          })),
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch {
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
