import { NextRequest, NextResponse } from "next/server";
import { parseAdminJsonBody } from "@/lib/request-body";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { retryApprovalRequest } from "@/lib/admin-approval";
import { approvalErrorResponse } from "@/lib/admin-approval-http";

export const dynamic = "force-dynamic";
// 重试可能重复执行 Excel 批量导入（最多 500 行），与 approve 保持相同超时上限
export const maxDuration = 300;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
  Pragma: "no-cache",
} as const;

const bodySchema = z.object({
  totpCode: z.string().trim().min(6, "请输入二次验证码").max(20),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();

  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    const canReview = admin.role === "owner" && hasAdminPermission(admin, "approvals:review");
    if (!canReview && !hasAdminPermission(admin, "approvals:request")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：重试审批" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "approval:retry");
    if (rateLimitResponse) return rateLimitResponse;

    const bodyResult = await parseAdminJsonBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = bodySchema.safeParse(bodyResult.data);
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

    const { id } = await params;
    const data = await retryApprovalRequest({
      admin,
      id,
      totpCode: parsed.data.totpCode,
    });
    return NextResponse.json({ success: true, data }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    return approvalErrorResponse(error);
  }
}
