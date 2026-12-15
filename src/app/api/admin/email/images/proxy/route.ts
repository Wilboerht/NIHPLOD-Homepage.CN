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

const IMAGE_CACHE_TTL_MS = 10 * 60 * 1000;
const IMAGE_CACHE_MAX_BYTES = 24 * 1024 * 1024;

interface CachedImage {
  body: Buffer;
  contentType: string;
  expiresAt: number;
}

const globalForEmailImageCache = globalThis as unknown as {
  __emailImageProxyCache?: Map<string, CachedImage>;
};
const imageCache = globalForEmailImageCache.__emailImageProxyCache ?? new Map<string, CachedImage>();
globalForEmailImageCache.__emailImageProxyCache = imageCache;

function getCachedImage(key: string): CachedImage | null {
  const cached = imageCache.get(key);
  if (!cached) return null;
  if (cached.expiresAt <= Date.now()) {
    imageCache.delete(key);
    return null;
  }
  return cached;
}

function setCachedImage(key: string, body: Buffer, contentType: string) {
  if (body.length > IMAGE_CACHE_MAX_BYTES) return;
  let total = 0;
  for (const [entryKey, entry] of imageCache) {
    if (entry.expiresAt <= Date.now()) {
      imageCache.delete(entryKey);
      continue;
    }
    total += entry.body.length;
  }
  while (total + body.length > IMAGE_CACHE_MAX_BYTES && imageCache.size > 0) {
    const oldest = imageCache.keys().next().value;
    if (oldest === undefined) break;
    const removed = imageCache.get(oldest);
    if (removed) total -= removed.body.length;
    imageCache.delete(oldest);
  }
  imageCache.set(key, {
    body,
    contentType,
    expiresAt: Date.now() + IMAGE_CACHE_TTL_MS,
  });
}

function imageResponse(body: Buffer, contentType: string): NextResponse {
  return new NextResponse(new Uint8Array(body), {
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(body.length),
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
    },
  });
}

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
      maxRequests: 120,
      windowMs: 60 * 1000,
    });
    if (limited) return limited;

    const raw = request.nextUrl.searchParams.get("url");
    if (!raw) return placeholderResponse();

    const cached = getCachedImage(raw);
    if (cached) return imageResponse(cached.body, cached.contentType);

    try {
      const image = await fetchRemoteEmailImage(raw);
      setCachedImage(raw, image.body, image.contentType);
      return imageResponse(image.body, image.contentType);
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
