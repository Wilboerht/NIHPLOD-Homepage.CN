import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { apiConsole } from "@/lib/logger";
import {
  EMAIL_IMAGE_PROXY_PLACEHOLDER,
  EmailImageProxyError,
  fetchRemoteEmailImage,
} from "@/lib/email/image-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function placeholderResponse(): NextResponse {
  return new NextResponse(new Uint8Array(EMAIL_IMAGE_PROXY_PLACEHOLDER), {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Content-Length": String(EMAIL_IMAGE_PROXY_PLACEHOLDER.length),
      "Cache-Control": "no-store, private",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}

export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: { "Cache-Control": "no-store, private" } }
      );
    }
    if (!hasAdminPermission(admin, "email:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件服务查看" } },
        { status: 403, headers: { "Cache-Control": "no-store, private" } }
      );
    }
    const limited = await checkAdminRateLimit(request, "email:image-proxy", admin.id, {
      maxRequests: 600,
      windowMs: 60 * 1000,
    });
    if (limited) return limited;

    const raw = request.nextUrl.searchParams.get("url");
    if (!raw) return placeholderResponse();

    try {
      const image = await fetchRemoteEmailImage(raw);
      return new NextResponse(new Uint8Array(image.body), {
        headers: {
          "Content-Type": image.contentType,
          "Content-Length": String(image.body.length),
          "Cache-Control": "private, max-age=300",
          "X-Content-Type-Options": "nosniff",
          "Cross-Origin-Resource-Policy": "same-origin",
          "Referrer-Policy": "no-referrer",
        },
      });
    } catch (error) {
      if (error instanceof EmailImageProxyError) {
        apiConsole.warn(`[EmailImageProxy] ${error.code}: ${error.message}`);
      } else {
        apiConsole.warn("[EmailImageProxy] 图片代理失败:", error);
      }
      return placeholderResponse();
    }
  } catch (error) {
    apiConsole.error("[EmailImageProxy] 处理失败:", error);
    return placeholderResponse();
  }
}
