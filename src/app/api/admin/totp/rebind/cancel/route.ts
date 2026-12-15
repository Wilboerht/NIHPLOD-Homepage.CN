import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withAuth, checkAdminRateLimit } from "@/lib/auth";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import prisma from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { parseAdminJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

const cancelSchema = z.object({
  rebindId: z.string().trim().min(1).max(128),
});

export const POST = withAuth(async (request: NextRequest, adminPayload) => {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();

  try {
    const rateLimitResponse = await checkAdminRateLimit(request, "admin-totp-rebind-cancel");
    if (rateLimitResponse) return rateLimitResponse;

    const bodyResult = await parseAdminJsonBody<unknown>(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = cancelSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_PARAMS", message: parsed.error.issues[0].message },
        },
        { status: 400 }
      );
    }

    await prisma.adminTotpRebind.deleteMany({
      where: { id: parsed.data.rebindId, adminId: adminPayload.id },
    });

    const response = NextResponse.json({
      success: true,
      data: { message: "已取消更换验证器" },
    });
    response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    response.headers.set("Pragma", "no-cache");
    return response;
  } catch (error) {
    apiConsole.error("[AdminTOTPRebind] cancel failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
});
