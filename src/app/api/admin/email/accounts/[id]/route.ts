import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { createAuditLogStrict, createAuditLogTx } from "@/lib/audit";
import { parseAdminJsonBody } from "@/lib/request-body";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { prisma } from "@/lib/prisma";
import { runWithTimeout, TaskTimeoutError } from "@/lib/task-timeout";
import { apiConsole } from "@/lib/logger";
import { isEmailCredentialKeyConfigured } from "@/lib/email/credentials";
import { canAccessEmailAccount, EMAIL_ACCOUNT_ROLES } from "@/lib/email/access";
import {
  serializeEmailAccount,
  testEmailAccountById,
  updateEmailAccount,
  validateEmailAccountInput,
} from "@/lib/email/accounts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

const AccountSchema = z.object({
  address: z.string().trim().min(3).max(254),
  displayName: z
    .string()
    .trim()
    .max(100)
    .refine((value) => !/[\r\n]/.test(value), "显示名称不能包含换行")
    .optional()
    .nullable(),
  imapHost: z.string().trim().max(255).optional(),
  imapPort: z.number().int().min(1).max(65535).optional(),
  imapSecure: z.boolean().optional(),
  smtpHost: z.string().trim().max(255).optional(),
  smtpPort: z.number().int().min(1).max(65535).optional(),
  smtpSecure: z.boolean().optional(),
  username: z.string().trim().max(254).optional().nullable(),
  password: z.string().min(1).max(512).optional().nullable(),
  isEnabled: z.boolean().optional(),
  isDefaultSender: z.boolean().optional(),
  signatureText: z.string().max(4000).optional().nullable(),
  notifyEnabled: z.boolean().optional(),
  notifyTargets: z
    .array(z.enum(["main", "ops"]))
    .max(2)
    .optional(),
  allowedRoles: z.array(z.enum(EMAIL_ACCOUNT_ROLES)).max(EMAIL_ACCOUNT_ROLES.length).optional(),
});

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    if (!hasAdminPermission(admin, "email:accounts:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮箱账号管理" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:accounts", admin.id);
    if (limited) return limited;
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;
    if (!isEmailCredentialKeyConfigured()) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "EMAIL_NOT_CONFIGURED", message: "邮件服务未配置加密密钥" },
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const existing = await prisma.emailAccount.findUnique({
      where: { id },
      select: { allowedRoles: true },
    });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "邮箱账号不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    if (!canAccessEmailAccount(admin.role, existing.allowedRoles)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无权操作该邮箱账号" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const body = await parseAdminJsonBody<unknown>(request);
    if (!body.ok) return body.response;
    const parsed = AccountSchema.safeParse(body.data);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "参数格式错误" } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const validationError = validateEmailAccountInput(parsed.data, { requirePassword: false });
    if (validationError) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_EMAIL_ACCOUNT", message: validationError } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const account = await prisma.$transaction(async (tx) => {
      const updated = await updateEmailAccount(id, parsed.data, admin.id, tx);
      if (!updated) return null;
      await createAuditLogTx(tx, {
        action: updated.isEnabled ? "email_account_update" : "email_account_disable",
        targetType: "email_account",
        targetId: updated.id,
        targetLabel: updated.address,
        detail: {
          address: updated.address,
          isEnabled: updated.isEnabled,
          isDefaultSender: updated.isDefaultSender,
          passwordChanged: Boolean(parsed.data.password),
        },
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "session",
        sessionJti: admin.jti ?? null,
        adminId: admin.id,
        request,
      });
      return updated;
    });
    if (!account) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "邮箱账号不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { success: true, data: { account: serializeEmailAccount(account) } },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { success: false, error: { code: "EMAIL_ACCOUNT_EXISTS", message: "该邮箱账号已存在" } },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    apiConsole.error("[AdminEmail] 更新邮箱账号失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    if (!hasAdminPermission(admin, "email:accounts:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮箱账号管理" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:test", admin.id);
    if (limited) return limited;
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;
    if (!isEmailCredentialKeyConfigured()) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "EMAIL_NOT_CONFIGURED", message: "邮件服务未配置加密密钥" },
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const account = await prisma.emailAccount.findUnique({ where: { id } });
    if (!account) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "邮箱账号不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    if (!canAccessEmailAccount(admin.role, account.allowedRoles)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无权操作该邮箱账号" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    let result: Awaited<ReturnType<typeof testEmailAccountById>>;
    try {
      result = await runWithTimeout(() => testEmailAccountById(id), 45000);
    } catch (error) {
      if (error instanceof TaskTimeoutError) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "EMAIL_TEST_TIMEOUT", message: "连接测试超时，请检查服务器地址与网络" },
          },
          { status: 504, headers: NO_STORE_HEADERS }
        );
      }
      throw error;
    }
    if (!result) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "邮箱账号不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    await createAuditLogStrict({
      action: "email_account_test",
      targetType: "email_account",
      targetId: id,
      targetLabel: account.address,
      detail: { address: account.address, imapOk: result.imap.ok, smtpOk: result.smtp.ok },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
      sessionJti: admin.jti ?? null,
      adminId: admin.id,
      request,
    });

    return NextResponse.json({ success: true, data: result }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    apiConsole.error("[AdminEmail] 测试邮箱连接失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
