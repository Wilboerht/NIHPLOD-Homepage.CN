import { NextRequest, NextResponse } from "next/server";
import { createReadStream } from "fs";
import { stat } from "fs/promises";
import { Readable } from "stream";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { prisma } from "@/lib/prisma";
import { canAccessEmailAccount } from "@/lib/email/access";
import { isEmailAttachmentBlocked } from "@/lib/email/antivirus";
import { auditEmailRead } from "@/lib/email/read-audit";
import { apiConsole } from "@/lib/logger";
import {
  buildContentDisposition,
  readEmailAttachmentBuffer,
  resolveEmailAttachmentDownload,
  resolveInlineImageContentType,
} from "@/lib/email/attachments";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
  "X-Content-Type-Options": "nosniff",
} as const;

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件附件查看" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    const inline = request.nextUrl.searchParams.get("inline") === "1";
    const limited = await checkAdminRateLimit(
      request,
      inline ? "email:inline" : "email:attachment",
      admin.id,
      inline ? { maxRequests: 600, windowMs: 60 * 1000 } : { maxRequests: 120, windowMs: 60 * 1000 }
    );
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const attachment = await prisma.emailAttachment.findUnique({
      where: { id },
      select: {
        filename: true,
        contentType: true,
        storageKey: true,
        scanStatus: true,
        scanSignature: true,
        message: {
          select: { id: true, subject: true, account: { select: { allowedRoles: true } } },
        },
      },
    });
    if (!attachment) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "附件不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    if (!canAccessEmailAccount(admin.role, attachment.message.account.allowedRoles)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无权查看该邮箱附件" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    if (isEmailAttachmentBlocked(attachment.scanStatus)) {
      const infected = attachment.scanStatus === "INFECTED";
      return NextResponse.json(
        {
          success: false,
          error: {
            code: infected ? "ATTACHMENT_QUARANTINED" : "ATTACHMENT_SCAN_BLOCKED",
            message: infected ? "附件已被病毒扫描隔离" : "附件扫描失败，已按策略阻断下载",
            details: attachment.scanSignature ? { signature: attachment.scanSignature } : undefined,
          },
        },
        { status: 451, headers: NO_STORE_HEADERS }
      );
    }

    try {
      await auditEmailRead({
        admin,
        request,
        action: "email_attachment_download",
        targetId: attachment.message.id,
        targetLabel: attachment.filename?.slice(0, 200) || attachment.message.id,
        detail: { attachmentId: id, inline, contentType: attachment.contentType },
      });
    } catch (error) {
      apiConsole.error("[AdminEmail] 附件读取审计失败:", error);
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝下载附件" },
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const contentType = (attachment.contentType || "application/octet-stream")
      .replace(/[\r\n]/g, "")
      .slice(0, 200);

    if (inline) {
      const buffer = await readEmailAttachmentBuffer(attachment.storageKey);
      if (!buffer) {
        return NextResponse.json(
          { success: false, error: { code: "ATTACHMENT_UNAVAILABLE", message: "附件文件不可用" } },
          { status: 404, headers: NO_STORE_HEADERS }
        );
      }
      const inlineType = resolveInlineImageContentType(
        attachment.contentType,
        attachment.filename,
        buffer
      );
      if (!inlineType) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "UNSUPPORTED_INLINE_TYPE", message: "该附件不支持内联预览" },
          },
          { status: 415, headers: NO_STORE_HEADERS }
        );
      }
      return new NextResponse(new Uint8Array(buffer), {
        headers: {
          ...NO_STORE_HEADERS,
          "Content-Type": inlineType,
          "Content-Length": String(buffer.length),
          "Content-Disposition": buildContentDisposition(attachment.filename, true),
        },
      });
    }

    const resolved = await resolveEmailAttachmentDownload(
      attachment.storageKey,
      attachment.filename,
      false
    );
    if (!resolved) {
      return NextResponse.json(
        { success: false, error: { code: "ATTACHMENT_UNAVAILABLE", message: "附件文件不可用" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    if (resolved.kind === "redirect") {
      return NextResponse.redirect(resolved.url, { status: 302 });
    }

    const fileStat = await stat(resolved.path);
    const stream = Readable.toWeb(createReadStream(resolved.path)) as unknown as ReadableStream;
    return new NextResponse(stream, {
      headers: {
        ...NO_STORE_HEADERS,
        "Content-Type": contentType,
        "Content-Length": String(fileStat.size),
        "Content-Disposition": buildContentDisposition(attachment.filename, inline),
      },
    });
  } catch (error) {
    apiConsole.error("[AdminEmail] 附件下载失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
