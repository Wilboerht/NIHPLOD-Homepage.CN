/**
 * OAuth Client 密钥轮换 API
 * POST /api/admin/oauth-clients/[id]/rotate-secret
 *
 * 安全特性：
 * - 需 sso:clients:write 权限（角色模板中默认仅 owner 拥有，也可由 owner 以权限覆盖授予）
 * - CSRF 校验 + confirm 二次确认
 * - 旧 secret 缓存 5 分钟过渡期（允许使用旧 secret 完成进行中的授权）
 */
import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { prisma } from "@/lib/prisma";
import { beginAuditLog, finishAuditLog } from "@/lib/audit";
import { recordSsoEvent } from "@/lib/sso-audit";
import { getClientIP } from "@/lib/ratelimit";
import { cacheOldSecret } from "@/lib/oauth-client";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { apiConsole } from "@/lib/logger";
import { z } from "zod";
import { randomBytes } from "crypto";
import { parseAdminJsonBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

const rotateSchema = z.object({
  confirm: z.literal(true, {
    message: "必须确认密钥轮换操作（confirm: true）" as const,
  }),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }

    if (!hasAdminPermission(admin, "sso:clients:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：SSO 密钥轮换" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "oauth-rotate-secret");
    if (rateLimitResponse) return rateLimitResponse;

    const { id } = await params;
    if (!validateCUID(id)) {
      return invalidIdResponse();
    }

    const stepUpResponse = await requireAdminStepUp(request, admin);
    if (stepUpResponse) return stepUpResponse;

    const parsedBody = await parseAdminJsonBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.data;
    const parsed = rotateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_PARAMS", message: parsed.error.issues[0]?.message || "参数错误" },
        },
        { status: 400 }
      );
    }

    // 查找 client
    const client = await prisma.oAuthClient.findUnique({
      where: { id },
      select: { id: true, clientId: true, name: true, clientSecret: true, isSystem: true },
    });

    if (!client) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "Client 不存在" } },
        { status: 404 }
      );
    }
    if (client.isSystem) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "SYSTEM_CLIENT_PROTECTED", message: "系统内置客户端不允许轮换密钥" },
        },
        { status: 403 }
      );
    }

    const auditId = await beginAuditLog({
      action: "oauth_client_rotate_secret",
      targetType: "oauth_client",
      targetId: client.id,
      detail: { clientId: client.clientId, name: client.name },
      actorType: "ADMIN",
      actorEmail: admin.email,
      actorName: admin.name,
      actorRole: admin.role,
      authMethod: "session",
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

    let newPlainSecret: string;
    try {
      // 生成新 secret（64 字节随机 base64url，~86 字符，远优于 UUID 格式）
      newPlainSecret = randomBytes(64).toString("base64url");
      const bcrypt = await import("bcryptjs");
      const newHash = await bcrypt.hash(newPlainSecret, 12);

      // CAS 写入：并发轮换时只有第一个成功，后一个拿到的是失效密钥。
      const updated =
        typeof prisma.oAuthClient.updateMany === "function"
          ? await prisma.oAuthClient.updateMany({
              where: { id, clientSecret: client.clientSecret },
              data: { clientSecret: newHash },
            })
          : (await prisma.oAuthClient.update({
              where: { id },
              data: { clientSecret: newHash },
            }),
            { count: 1 });
      if ((updated?.count ?? 1) === 0) {
        await finishAuditLog(auditId, "FAILURE", { code: "CONCURRENT_ROTATE" });
        return NextResponse.json(
          {
            success: false,
            error: { code: "CONCURRENT_ROTATE", message: "密钥已被其他管理员轮换，请刷新后重试" },
          },
          { status: 409 }
        );
      }

      // 缓存旧 hash（5 分钟过渡期），只在写库成功后生效
      await cacheOldSecret(client.clientId, client.clientSecret, newHash);
    } catch (error) {
      await finishAuditLog(auditId, "FAILURE", { error: "ROTATE_FAILED" });
      throw error;
    }

    // SSO 审计：client 生命周期变更（合规敏感，同步等待写入）
    await recordSsoEvent({
      event: "status_change",
      clientId: client.clientId,
      clientName: client.name,
      ip: getClientIP(request),
      success: true,
      detail: { action: "client_secret_rotated" },
    });

    await finishAuditLog(auditId, "SUCCESS", {
      clientId: client.clientId,
      name: client.name,
    });

    return NextResponse.json(
      {
        success: true,
        data: {
          // 明文 secret 仅在轮换时返回一次
          plainSecret: newPlainSecret,
          message: "密钥已轮换，旧密钥将在 5 分钟内失效",
        },
      },
      {
        // 响应含一次性明文 secret，禁止任何缓存留存
        headers: { "Cache-Control": "no-store, no-cache, must-revalidate", Pragma: "no-cache" },
      }
    );
  } catch (error) {
    apiConsole.error("[OAuthRotateSecret] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
}
