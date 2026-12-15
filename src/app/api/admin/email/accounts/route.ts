import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { createAuditLogTx } from "@/lib/audit";
import { parseAdminJsonBody } from "@/lib/request-body";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { apiConsole } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { isEmailCredentialKeyConfigured } from "@/lib/email/credentials";
import { canAccessEmailAccount, EMAIL_ACCOUNT_ROLES } from "@/lib/email/access";
import {
  createEmailAccount,
  listEmailAccounts,
  serializeEmailAccount,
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

function unauthorized() {
  return NextResponse.json(
    { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
    { status: 401, headers: NO_STORE_HEADERS }
  );
}

function forbidden(message: string) {
  return NextResponse.json(
    { success: false, error: { code: "FORBIDDEN", message } },
    { status: 403, headers: NO_STORE_HEADERS }
  );
}

export async function GET(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) return unauthorized();
    if (!hasAdminPermission(admin, "email:read")) return forbidden("权限不足：邮件服务查看");
    const limited = await checkAdminRateLimit(request, "email:read", admin.id);
    if (limited) return limited;

    const accounts = await listEmailAccounts(admin.role);
    return NextResponse.json(
      { success: true, data: { accounts: accounts.map(serializeEmailAccount) } },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 邮箱账号列表失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) return unauthorized();
    if (!hasAdminPermission(admin, "email:accounts:write")) {
      return forbidden("权限不足：邮箱账号管理");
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

    const body = await parseAdminJsonBody<unknown>(request);
    if (!body.ok) return body.response;
    const parsed = AccountSchema.safeParse(body.data);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "参数格式错误" } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const validationError = validateEmailAccountInput(parsed.data, { requirePassword: true });
    if (validationError) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_EMAIL_ACCOUNT", message: validationError } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const account = await prisma.$transaction(async (tx) => {
      const created = await createEmailAccount(parsed.data, admin.id, tx);
      await createAuditLogTx(tx, {
        action: "email_account_create",
        targetType: "email_account",
        targetId: created.id,
        targetLabel: created.address,
        detail: { address: created.address, isDefaultSender: created.isDefaultSender },
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "session",
        sessionJti: admin.jti ?? null,
        adminId: admin.id,
        request,
      });
      return created;
    });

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
    apiConsole.error("[AdminEmail] 创建邮箱账号失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) return unauthorized();
    if (!hasAdminPermission(admin, "email:accounts:write")) {
      return forbidden("权限不足：邮箱账号管理");
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:accounts", admin.id);
    if (limited) return limited;
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;
    const body = await parseAdminJsonBody<unknown>(request);
    if (!body.ok) return body.response;
    const payload = body.data as { id?: unknown } | null;
    const id = typeof payload?.id === "string" ? payload.id : "";
    if (!id || !validateCUID(id)) return invalidIdResponse();
    const existing = await prisma.emailAccount.findUnique({ where: { id } });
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
    const updated = await prisma.$transaction(async (tx) => {
      const disabled = await tx.emailAccount.update({
        where: { id },
        data: { isEnabled: false, isDefaultSender: false },
      });
      await createAuditLogTx(tx, {
        action: "email_account_disable",
        targetType: "email_account",
        targetId: id,
        targetLabel: disabled.address,
        detail: { address: disabled.address },
        actorType: "ADMIN",
        actorEmail: admin.email,
        actorName: admin.name,
        actorRole: admin.role,
        authMethod: "session",
        sessionJti: admin.jti ?? null,
        adminId: admin.id,
        request,
      });
      return disabled;
    });
    return NextResponse.json(
      { success: true, data: { account: serializeEmailAccount(updated) } },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 停用邮箱账号失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
