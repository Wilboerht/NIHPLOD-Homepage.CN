import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { approvalSummary, getApprovalRequestForAdmin } from "@/lib/admin-approval";
import { approvalErrorResponse } from "@/lib/admin-approval-http";
import { invalidIdResponse, validateCUID } from "@/lib/validation";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, private",
  Pragma: "no-cache",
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
    if (
      !hasAdminPermission(admin, "approvals:request") &&
      !hasAdminPermission(admin, "approvals:review")
    ) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：审批中心" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-read");
    if (rateLimitResponse) return rateLimitResponse;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const record = await getApprovalRequestForAdmin(admin, id);
    // 统一 DTO：隐藏 leaseToken/heartbeatAt，导入预览令牌始终占位
    return NextResponse.json(
      { success: true, data: approvalSummary(record) },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    return approvalErrorResponse(error);
  }
}
