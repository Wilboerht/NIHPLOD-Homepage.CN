import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { createAuditLogTx } from "@/lib/audit";
import { csrfForbiddenResponse, validateCSRFToken } from "@/lib/csrf";
import { ADVISOR_CHANNEL, sanitizeSupportTags } from "@/lib/advisor-support";
import { apiConsole } from "@/lib/logger";
import { parseAdminJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  tags: z.array(z.string().max(40)).max(20),
});

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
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
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "标签参数无效" } },
        { status: 400 }
      );
    }
    const tags = sanitizeSupportTags(parsed.data.tags);

    const conversation = await prisma.supportConversation.findFirst({
      where: { id, channel: ADVISOR_CHANNEL },
      select: { id: true, tags: true },
    });
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.supportConversation.update({
        where: { id },
        data: { tags },
        select: { tags: true },
      });
      await createAuditLogTx(tx, {
        action: "advisor_conversation_tag",
        targetType: "support_conversation",
        targetId: id,
        detail: { previousTags: conversation.tags, tags: row.tags },
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "session",
        sessionJti: admin.jti,
        adminId: admin.id,
        request,
      });
      return row;
    });

    return NextResponse.json({ success: true, data: { tags: updated.tags } });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] tags failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "保存标签失败，请重试" } },
      { status: 500 }
    );
  }
}
