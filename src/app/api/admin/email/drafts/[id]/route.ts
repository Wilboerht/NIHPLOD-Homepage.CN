import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { apiConsole } from "@/lib/logger";
import { sanitizeEmailComposeHtml } from "@/lib/html-sanitize";
import { deleteEmailDraft, getEmailDraft, updateEmailDraft } from "@/lib/email/drafts";
import { parseAdminJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

const DraftSchema = z.object({
  accountId: z.string().trim().min(1).max(64),
  to: z.array(z.string().trim().max(254)).max(50).default([]),
  cc: z.array(z.string().trim().max(254)).max(50).default([]),
  bcc: z.array(z.string().trim().max(254)).max(50).default([]),
  subject: z.string().max(500).default(""),
  text: z.string().max(200_000).default(""),
  html: z.string().max(200_000).nullable().optional(),
  addSignature: z.boolean().default(true),
  inReplyToId: z.string().trim().max(64).nullable().optional(),
});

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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件服务查看" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    const limited = await checkAdminRateLimit(request, "email:read", admin.id);
    if (limited) return limited;
    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();
    const draft = await getEmailDraft(id, admin);
    if (!draft) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "草稿不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json({ success: true, data: { draft } }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    apiConsole.error("[AdminEmail] 读取草稿失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    if (!hasAdminPermission(admin, "email:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件发送" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:write", admin.id);
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();
    const body = await parseAdminJsonBody<unknown>(request);
    if (!body.ok) return body.response;
    const parsed = DraftSchema.safeParse(body.data);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "草稿参数格式错误" } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }
    if (!validateCUID(parsed.data.accountId)) return invalidIdResponse();
    if (parsed.data.inReplyToId && !validateCUID(parsed.data.inReplyToId))
      return invalidIdResponse();

    const result = await updateEmailDraft(
      id,
      {
        ...parsed.data,
        html: parsed.data.html ? sanitizeEmailComposeHtml(parsed.data.html) : null,
        inReplyToId: parsed.data.inReplyToId ?? null,
      },
      admin
    );
    if ("error" in result) {
      const status = result.error === "NOT_FOUND" || result.error === "FORBIDDEN" ? 404 : 400;
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "EMAIL_DRAFT_UNAVAILABLE",
            message: result.error === "FORBIDDEN" ? "无权操作该草稿" : result.error,
          },
        },
        { status, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      { success: true, data: { draft: result.draft } },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 更新草稿失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    if (!hasAdminPermission(admin, "email:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件发送" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:write", admin.id);
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();
    const deleted = await deleteEmailDraft(id, admin);
    if (!deleted) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "草稿不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json({ success: true }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    apiConsole.error("[AdminEmail] 删除草稿失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
