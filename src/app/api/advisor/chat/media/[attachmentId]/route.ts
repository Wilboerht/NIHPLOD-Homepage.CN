/**
 * 客服会话图片读取（短时签名 URL）
 * GET /api/advisor/chat/media/[attachmentId]?exp=...&sig=...
 *
 * 公开路由，但必须持有服务端签发的有效签名；附件必须已绑定消息。
 * 本地私有存储直接返回图片流，私有 OSS 由服务端读取后代理返回。
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import {
  isValidSupportChatAttachmentId,
  readSupportChatImageObject,
  verifySupportChatMediaSignature,
} from "@/lib/support-chat-media";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, max-age=300",
  "X-Content-Type-Options": "nosniff",
  "Content-Disposition": 'inline; filename="chat-image.webp"',
} as const;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ attachmentId: string }> }
) {
  try {
    const { attachmentId } = await params;
    if (!isValidSupportChatAttachmentId(attachmentId)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "图片标识无效" } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const exp = request.nextUrl.searchParams.get("exp");
    const sig = request.nextUrl.searchParams.get("sig");
    if (!verifySupportChatMediaSignature(attachmentId, exp, sig)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "图片链接已失效" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const attachment = await prisma.supportChatAttachment.findFirst({
      where: { id: attachmentId, status: "ATTACHED", messageId: { not: null } },
      select: { objectKey: true },
    });
    if (!attachment) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "图片不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const file = await readSupportChatImageObject(attachment.objectKey);
    if (!file) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "图片不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    return new NextResponse(new Uint8Array(file.buffer), {
      headers: {
        ...NO_STORE_HEADERS,
        "Content-Type": file.contentType,
        "Content-Length": String(file.buffer.length),
      },
    });
  } catch (error) {
    apiConsole.error("[AdvisorChatMedia] 图片读取失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "图片读取失败" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
