import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { createAuditLogTx } from "@/lib/audit";
import { csrfForbiddenResponse, validateCSRFToken } from "@/lib/csrf";
import { ADVISOR_CHANNEL, SUPPORT_SENDER, hasAdvisorHumanAccess } from "@/lib/advisor-support";
import {
  isSupportStateConflict,
  SupportAdminCapacityError,
  transferSupportConversation,
} from "@/lib/support-conversation-state";
import { apiConsole } from "@/lib/logger";
import { parseAdminJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  targetAdminId: z.string().trim().max(64),
  reason: z.string().trim().max(200).optional(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "support:conversations:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服会话操作" } },
        { status: 403 }
      );
    }
    const limited = await checkAdminRateLimit(request, "support-conversations-write", admin.id);
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();
    const parsedBody = await parseAdminJsonBody<unknown>(request);
    if (!parsedBody.ok) return parsedBody.response;
    const parsed = BodySchema.safeParse(parsedBody.data);
    if (!parsed.success || !validateCUID(parsed.data.targetAdminId)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "目标客服无效" } },
        { status: 400 }
      );
    }
    if (parsed.data.targetAdminId === admin.id) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_TARGET", message: "不能转接给自己" } },
        { status: 400 }
      );
    }

    const [conversation, target] = await Promise.all([
      prisma.supportConversation.findFirst({
        where: { id, channel: ADVISOR_CHANNEL },
        select: {
          id: true,
          status: true,
          stateVersion: true,
          assignedAdminId: true,
          user: { select: { membershipLevel: true } },
        },
      }),
      prisma.admin.findFirst({
        where: { id: parsed.data.targetAdminId, deletedAt: null },
        select: { id: true, name: true, email: true, role: true, permissions: true, status: true },
      }),
    ]);
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }
    // 未分配的待接待会话可由有写权限客服直接转接；已分配时仅当前接待人或 owner 可转接
    if (
      conversation.assignedAdminId &&
      conversation.assignedAdminId !== admin.id &&
      admin.role !== "owner"
    ) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "只能转接自己接待的会话" } },
        { status: 403 }
      );
    }
    if (!target || target.status !== "ACTIVE") {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_TARGET", message: "目标客服不存在或已停用" } },
        { status: 400 }
      );
    }
    if (
      !hasAdminPermission(
        { role: target.role, permissionOverrides: target.permissions },
        "support:conversations:write"
      )
    ) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_TARGET", message: "目标客服没有会话接待权限" } },
        { status: 400 }
      );
    }
    if (!hasAdvisorHumanAccess(conversation.user.membershipLevel)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ADVISOR_HUMAN_MEMBER_REQUIRED",
            message: "人工专属护肤顾问为钻石卡权益",
          },
        },
        { status: 403 }
      );
    }

    const targetLabel = target.name || target.email;
    // 面向客户的系统提示不得暴露员工邮箱等内部标识
    const customerVisibleTarget = target.name?.trim() || "专属客服";
    try {
      const updated = await prisma.$transaction(async (tx) => {
        const transferred = await transferSupportConversation(tx, {
          conversationId: conversation.id,
          targetAdminId: target.id,
          expectedStateVersion: conversation.stateVersion,
        });
        const systemMessage = await tx.supportMessage.create({
          data: {
            conversationId: conversation.id,
            senderType: SUPPORT_SENDER.SYSTEM,
            content: `已为您转接客服 ${customerVisibleTarget}，正在为您服务。`,
          },
        });
        await tx.supportConversation.update({
          where: { id: conversation.id },
          data: { lastMessageAt: systemMessage.createdAt },
        });
        await createAuditLogTx(tx, {
          action: "advisor_conversation_transfer",
          targetType: "support_conversation",
          targetId: conversation.id,
          detail: {
            previousStatus: transferred.previousStatus,
            status: transferred.status,
            targetAdminId: target.id,
            targetAdminName: targetLabel,
            reason: parsed.data.reason ?? null,
          },
          actorType: "ADMIN",
          actorEmail: admin.email,
          actorName: admin.name,
          actorRole: admin.role,
          authMethod: "session",
          sessionJti: admin.jti,
          adminId: admin.id,
          request,
        });
        return transferred;
      });

      return NextResponse.json({
        success: true,
        data: {
          status: updated.status,
          assignedAdminId: updated.assignedAdminId,
          assignedAdminName: targetLabel,
        },
      });
    } catch (error) {
      if (error instanceof SupportAdminCapacityError) {
        return NextResponse.json(
          {
            success: false,
            error: { code: error.code, message: error.message, limit: error.limit },
          },
          { status: 409 }
        );
      }
      if (isSupportStateConflict(error)) {
        return NextResponse.json(
          { success: false, error: { code: "SUPPORT_STATE_CONFLICT", message: error.message } },
          { status: 409 }
        );
      }
      throw error;
    }
  } catch (error) {
    apiConsole.error("[AdminCustomerService] transfer failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "转接失败，请重试" } },
      { status: 500 }
    );
  }
}
