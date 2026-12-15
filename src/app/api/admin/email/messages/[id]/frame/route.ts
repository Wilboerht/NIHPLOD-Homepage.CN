import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { prisma } from "@/lib/prisma";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { canAccessEmailAccount } from "@/lib/email/access";
import { renderEmailMessageDocument } from "@/lib/email/message-render";
import { auditEmailRead } from "@/lib/email/read-audit";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function htmlResponse(body: string): NextResponse {
  return new NextResponse(body, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, private",
      "Content-Security-Policy":
        "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src data:; media-src 'none'; connect-src 'none'; frame-src 'none'; base-uri 'self'; frame-ancestors 'self';",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function jsonError(code: string, message: string, status: number): NextResponse {
  return NextResponse.json(
    { success: false, error: { code, message } },
    { status, headers: { "Cache-Control": "no-store, private" } }
  );
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) return jsonError("UNAUTHORIZED", "未授权", 401);
    if (!hasAdminPermission(admin, "email:read")) {
      return jsonError("FORBIDDEN", "权限不足：邮件服务查看", 403);
    }
    const limited = await checkAdminRateLimit(request, "email:frame", admin.id, {
      maxRequests: 180,
      windowMs: 60 * 1000,
    });
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const message = await prisma.emailMessage.findUnique({
      where: { id },
      include: {
        account: { select: { allowedRoles: true } },
        attachments: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            filename: true,
            contentType: true,
            sizeBytes: true,
            contentId: true,
            storageKey: true,
            scanStatus: true,
          },
        },
      },
    });
    if (!message) return jsonError("NOT_FOUND", "邮件不存在", 404);
    if (!canAccessEmailAccount(admin.role, message.account.allowedRoles)) {
      return jsonError("FORBIDDEN", "无权查看该邮箱邮件", 403);
    }

    const allowRemoteImages = request.nextUrl.searchParams.get("images") === "1";
    try {
      await auditEmailRead({
        admin,
        request,
        action: "email_message_view",
        targetId: message.id,
        targetLabel: message.subject?.slice(0, 200) || message.id,
        detail: { frame: true, allowRemoteImages },
      });
    } catch (error) {
      apiConsole.error("[AdminEmailFrame] 邮件正文读取审计失败:", error);
      return jsonError("AUDIT_UNAVAILABLE", "审计服务不可用，已拒绝查看邮件正文", 503);
    }
    const html = await renderEmailMessageDocument({
      html: message.htmlBody,
      text: message.textBody,
      attachments: message.attachments,
      allowRemoteImages,
      // 使用根路径 base，避免反向代理下 request origin 是内网地址；
      // 相对链接仍解析到当前站点根，图片使用根相对 /api 路径。
      baseUrl: "/",
    });
    return htmlResponse(html);
  } catch (error) {
    apiConsole.error("[AdminEmailFrame] 邮件正文渲染失败:", error);
    return jsonError("INTERNAL_ERROR", "服务器错误", 500);
  }
}
