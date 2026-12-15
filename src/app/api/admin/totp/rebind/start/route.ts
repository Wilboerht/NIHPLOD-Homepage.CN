import { NextRequest, NextResponse } from "next/server";
import QRCode from "qrcode";
import { z } from "zod";
import { withAuth, checkAdminRateLimit } from "@/lib/auth";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import prisma from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import { checkAccountLockout, clearLoginAttempts, recordLoginAttempt } from "@/lib/auth-security";
import {
  decryptTOTPSecret,
  encryptTOTPSecret,
  generateBackupCodes,
  generateTOTPQRCodeUrl,
  generateTOTPSecret,
  hashBackupCode,
  verifyTOTP,
} from "@/lib/totp";
import { consumeAdminBackupCode } from "@/lib/admin-backup-code";
import { consumeAccessTokenOnce } from "@/lib/token-blacklist";
import { rateLimit } from "@/lib/ratelimit";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { adminTotpRebindExpiresAt } from "@/lib/admin-totp-rebind";
import { parseAdminJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

const startSchema = z.object({
  password: z.string().min(1, "请输入当前密码").max(256),
  totpCode: z.string().trim().min(6, "请输入当前动态验证码或备用码").max(64),
});

export const POST = withAuth(async (request: NextRequest, adminPayload) => {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();

  try {
    const rateLimitResponse = await checkAdminRateLimit(request, "admin-totp-rebind-start");
    if (rateLimitResponse) return rateLimitResponse;

    const bodyResult = await parseAdminJsonBody<unknown>(request);
    if (!bodyResult.ok) return bodyResult.response;
    const parsed = startSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_PARAMS", message: parsed.error.issues[0].message },
        },
        { status: 400 }
      );
    }

    const admin = await prisma.admin.findUnique({
      where: { id: adminPayload.id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        status: true,
        deletedAt: true,
        password: true,
        totpEnabled: true,
        totpSecret: true,
        totpBackupCodes: true,
        tokenVersion: true,
      },
    });
    if (!admin || admin.deletedAt || admin.status !== "ACTIVE") {
      return NextResponse.json(
        { success: false, error: { code: "ADMIN_INACTIVE", message: "管理员账号不可用" } },
        { status: 401 }
      );
    }
    if (!admin.totpEnabled || !admin.totpSecret) {
      return NextResponse.json(
        { success: false, error: { code: "TOTP_NOT_ENABLED", message: "二次验证未启用" } },
        { status: 400 }
      );
    }

    const scopeId = `admin_password:${admin.email}`;
    const { locked, remainingMinutes } = await checkAccountLockout(scopeId);
    if (locked) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ACCOUNT_LOCKED",
            message: `密码错误次数过多，请 ${remainingMinutes} 分钟后再试`,
          },
        },
        { status: 429 }
      );
    }
    const passwordValid = await verifyPassword(parsed.data.password, admin.password);
    if (!passwordValid) {
      await recordLoginAttempt(scopeId, false, request, "password_incorrect", "admin");
      return NextResponse.json(
        { success: false, error: { code: "PASSWORD_INVALID", message: "密码错误" } },
        { status: 401 }
      );
    }
    await clearLoginAttempts(scopeId);

    const totpLimit = await rateLimit(`admin-totp-rebind-start:${admin.id}`, "admin-totp");
    if (!totpLimit.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "TOTP_RATE_LIMITED", message: "验证尝试过于频繁，请稍后再试" },
        },
        { status: 429 }
      );
    }

    let totpValid = false;
    try {
      totpValid = verifyTOTP(parsed.data.totpCode, decryptTOTPSecret(admin.totpSecret));
    } catch {
      totpValid = false;
    }

    const usedBackupCode = !totpValid && Boolean(admin.totpBackupCodes);
    if (!totpValid && !usedBackupCode) {
      return NextResponse.json(
        { success: false, error: { code: "TOTP_INVALID", message: "二次验证码错误" } },
        { status: 401 }
      );
    }

    const secret = generateTOTPSecret();
    const issuer = process.env.NEXT_PUBLIC_APP_NAME || "NIHPLOD";
    const qrCodeUrl = generateTOTPQRCodeUrl(admin.email, secret, issuer);
    const qrCode = await QRCode.toDataURL(qrCodeUrl);
    const backupCodes = generateBackupCodes();
    const encryptedSecret = encryptTOTPSecret(secret);
    const hashedBackupCodes = JSON.stringify(backupCodes.map(hashBackupCode));
    const expiresAt = adminTotpRebindExpiresAt();

    const auditDetail = {
      action: "totp_rebind_started",
      codeType: usedBackupCode ? "backup_code" : "totp",
    };
    const auditId = await beginAuditLog({
      action: "admin_totp_rebind_started",
      targetType: "admin",
      targetId: admin.id,
      detail: auditDetail,
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "totp",
      adminId: admin.id,
      request,
    });
    if (!auditId) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝操作" },
        },
        { status: 503 }
      );
    }

    let pendingId = "";
    try {
      pendingId = await prisma.$transaction(async (tx) => {
        const current = await tx.admin.findUnique({
          where: { id: admin.id },
          select: { status: true, deletedAt: true, totpEnabled: true, tokenVersion: true },
        });
        if (
          !current ||
          current.deletedAt ||
          current.status !== "ACTIVE" ||
          !current.totpEnabled ||
          current.tokenVersion !== admin.tokenVersion
        ) {
          throw new Error("ADMIN_STATE_CHANGED");
        }
        if (usedBackupCode) {
          const consumed = await consumeAdminBackupCode(
            admin.id,
            parsed.data.totpCode,
            admin.totpBackupCodes,
            tx
          );
          if (!consumed.ok) throw new Error("TOTP_INVALID");
        } else if (
          !(await consumeAccessTokenOnce(`totp:${admin.id}:${parsed.data.totpCode}`))
        ) {
          // 审计可用且账号状态 CAS 通过后再消费动态码，失败时不白烧验证码
          throw new Error("TOTP_INVALID");
        }
        await tx.adminTotpRebind.deleteMany({ where: { adminId: admin.id } });
        const pending = await tx.adminTotpRebind.create({
          data: {
            adminId: admin.id,
            encryptedSecret,
            backupCodes: hashedBackupCodes,
            tokenVersion: admin.tokenVersion,
            expiresAt,
          },
          select: { id: true },
        });
        return pending.id;
      });
    } catch (error) {
      await finishAuditLog(auditId, "FAILURE", auditDetail);
      if (error instanceof Error && error.message === "TOTP_INVALID") {
        return NextResponse.json(
          { success: false, error: { code: "TOTP_INVALID", message: "二次验证码错误" } },
          { status: 401 }
        );
      }
      if (error instanceof Error && error.message === "ADMIN_STATE_CHANGED") {
        return NextResponse.json(
          {
            success: false,
            error: { code: "ADMIN_STATE_CHANGED", message: "账号安全状态已变更，请刷新后重试" },
          },
          { status: 409 }
        );
      }
      throw error;
    }

    await finishAuditLog(auditId, "SUCCESS", auditDetail);

    const response = NextResponse.json({
      success: true,
      data: {
        rebindId: pendingId,
        qrCode,
        secret,
        backupCodes,
        expiresAt: expiresAt.toISOString(),
      },
    });
    response.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    response.headers.set("Pragma", "no-cache");
    return response;
  } catch (error) {
    apiConsole.error("[AdminTOTPRebind] start failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
});
