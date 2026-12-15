import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { parseAdminJsonBody } from "@/lib/request-body";
import { apiLogger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
  Pragma: "no-cache",
} as const;

const clientErrorSchema = z.object({
  name: z.string().trim().min(1).max(100),
  message: z.string().trim().min(1).max(1000),
  stack: z.string().max(4000).optional(),
  componentStack: z.string().max(2000).optional(),
  digest: z.string().trim().max(100).optional(),
  route: z.string().trim().max(200).optional(),
  source: z.enum(["error-boundary", "global-error", "component"]).default("error-boundary"),
});

function redactSensitiveText(value: string | undefined, maxLength: number): string | undefined {
  if (!value) return undefined;
  const redacted = value
    .replace(/1[3-9]\d{9}/g, "[PHONE]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[EMAIL]");
  return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}…` : redacted;
}

export async function POST(request: NextRequest) {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();

  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "client-errors", admin.id, {
      maxRequests: 20,
      windowMs: 60_000,
    });
    if (rateLimitResponse) return rateLimitResponse;

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = clientErrorSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "INVALID_PARAMS",
            message: parsed.error.issues[0]?.message || "参数错误",
          },
        },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const data = parsed.data;
    apiLogger.error("管理端客户端异常", {
      adminId: admin.id,
      adminRole: admin.role,
      digest: data.digest,
      route: redactSensitiveText(data.route, 200),
      source: data.source,
      errorName: data.name,
      errorMessage: redactSensitiveText(data.message, 500),
      stack: redactSensitiveText(data.stack, 2000),
      componentStack: redactSensitiveText(data.componentStack, 1500),
    });

    return NextResponse.json(
      { success: true, data: { accepted: true } },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiLogger.error("上报管理端客户端异常失败", { error });
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
