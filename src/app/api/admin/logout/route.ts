import { NextRequest, NextResponse } from "next/server";
import { getTokenFromRequest, isAdminActive, isAdminSessionCurrent } from "@/lib/auth";
import { verifyToken } from "@/lib/jwt";
import { revokeAccessToken } from "@/lib/token-blacklist";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { AUTH_COOKIE_NAME, COOKIE_OPTIONS } from "@/types/auth";
import { createAuditLog } from "@/lib/audit";
import { apiConsole } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { revokeSubsiteAdminSessions, type SubsiteRevokeResult } from "@/lib/subsites-admin-session";
import {
  ADMIN_STEP_UP_COOKIE_NAME,
  ADMIN_STEP_UP_COOKIE_OPTIONS,
  revokeAdminStepUpGrantsForSession,
} from "@/lib/admin-step-up";
import {
  ADMIN_TOTP_SETUP_COOKIE_NAME,
  ADMIN_TOTP_SETUP_COOKIE_OPTIONS,
} from "@/lib/admin-totp-recovery";
import { BODY_LIMITS } from "@/lib/body-limits";
import {
  isBodyTooLargeError,
  payloadTooLargeResponse,
  readJsonBodyOrDefault,
} from "@/lib/request-body";

// POST /api/admin/logout - 管理员登出
// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

/**
 * 登出必须始终能清 Cookie：
 * - 不再使用 withAuth：token 已过期/已撤销/账号已禁用时仍要能退出
 * - 仍校验 CSRF，防止跨站强制登出
 * - 若 token 签名有效，撤销其 jti，避免被复制的 token 在 Cookie 清除后继续使用
 */
export async function POST(request: NextRequest) {
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  const clearAuthCookies = (response: NextResponse) => {
    response.cookies.set(AUTH_COOKIE_NAME, "", {
      ...COOKIE_OPTIONS,
      maxAge: 0,
    });
    response.cookies.set(ADMIN_STEP_UP_COOKIE_NAME, "", {
      ...ADMIN_STEP_UP_COOKIE_OPTIONS,
      maxAge: 0,
    });
    response.cookies.set(ADMIN_TOTP_SETUP_COOKIE_NAME, "", {
      ...ADMIN_TOTP_SETUP_COOKIE_OPTIONS,
      maxAge: 0,
    });
    return response;
  };

  try {
    // 登出必须始终执行服务端会话吊销；限流不能阻止 jti/tokenVersion 撤销，
    // 因此这里仅保留下方会话吊销逻辑，不再因 IP 限流提前返回。
    let allDevices = false;
    try {
      const body = await readJsonBodyOrDefault<unknown>(request, BODY_LIMITS.adminJson, {});
      allDevices =
        Boolean(body && typeof body === "object") &&
        (body as { allDevices?: unknown }).allDevices === true;
    } catch (error) {
      if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
      throw error;
    }

    let revocationFailed = false;
    let subsiteResults: SubsiteRevokeResult[] = [];
    const token = getTokenFromRequest(request);
    let adminId: string | undefined;
    let adminEmail: string | undefined;
    let adminName: string | undefined;
    let adminRole: string | undefined;
    let adminJti: string | undefined;

    if (token) {
      const payload = await verifyToken(token);
      if (payload) {
        // 只有签名有效且仍代表当前会话的 token 才能触发服务端撤销副作用；
        // 旧/已失效 token 仍允许清 Cookie，但不能反复把管理员全设备踢下线。
        const dbAdmin = await prisma.admin.findUnique({
          where: { id: payload.id },
          select: {
            id: true,
            email: true,
            name: true,
            role: true,
            permissions: true,
            tokenVersion: true,
            status: true,
            deletedAt: true,
          },
        });
        const sessionCurrent = Boolean(
          dbAdmin &&
          isAdminActive(dbAdmin.status, dbAdmin.deletedAt) &&
          isAdminSessionCurrent(payload, dbAdmin.tokenVersion)
        );
        if (sessionCurrent && dbAdmin) {
          adminId = payload.id;
          adminEmail = payload.email;
          adminName = payload.name;
          adminRole = payload.role;
          adminJti = payload.jti;
          if (payload.jti) {
            await revokeAccessToken(
              payload.jti,
              payload.exp ? payload.exp * 1000 : undefined
            ).catch((err) => {
              revocationFailed = true;
              apiConsole.warn("[AdminLogout] token jti 撤销失败:", err);
            });
          }
          if (allDevices) {
            await prisma
              .$transaction(async (tx) => {
                await tx.admin.update({
                  where: { id: payload.id },
                  data: { tokenVersion: { increment: 1 } },
                });
                await tx.adminStepUpGrant.deleteMany({ where: { adminId: payload.id } });
                await tx.adminSsoCode.deleteMany({ where: { adminId: payload.id, used: false } });
              })
              .catch((err) => {
                revocationFailed = true;
                apiConsole.warn("[AdminLogout] 全设备会话版本递增失败:", err);
              });
          }
          await revokeAdminStepUpGrantsForSession(payload.id, payload.jti ?? null).catch((err) => {
            revocationFailed = true;
            apiConsole.warn("[AdminLogout] step-up grant 撤销失败:", err);
          });
          await prisma.adminSsoCode
            .deleteMany({ where: { adminId: payload.id, used: false } })
            .catch((err) => apiConsole.warn("[AdminLogout] 未使用 SSO 授权码清理失败:", err));

          subsiteResults = await revokeSubsiteAdminSessions({
            id: dbAdmin.id,
            email: dbAdmin.email,
            name: dbAdmin.name,
            role: dbAdmin.role,
            permissionOverrides: dbAdmin.permissions,
          }).catch((error) => {
            apiConsole.warn("[AdminLogout] 子站会话撤销异常:", error);
            return [];
          });
        }
      }
    }

    if (adminId) {
      await createAuditLog({
        action: "admin_logout",
        targetType: "admin",
        targetId: adminId,
        actorType: "ADMIN",
        actorEmail: adminEmail,
        actorName: adminName,
        actorRole: adminRole,
        authMethod: "session",
        sessionJti: adminJti,
        detail: {
          email: adminEmail,
          allDevices,
          revocationFailed,
          subsiteRevocations: subsiteResults,
        },
        adminId,
        request,
      });
    }

    const failedSubsites = subsiteResults
      .filter((result) => !result.ok)
      .map((result) => result.target);

    return clearAuthCookies(
      NextResponse.json({
        success: true,
        data: {
          message:
            failedSubsites.length > 0
              ? `本地已登出，但 ${failedSubsites.join(" / ")} 后台会话未能撤销，请稍后确认`
              : revocationFailed
                ? "本地已登出，但服务端会话撤销未完成，请稍后确认"
                : allDevices
                  ? "已退出所有设备"
                  : "已成功登出",
          revocationFailed: revocationFailed || failedSubsites.length > 0,
          failedSubsites,
        },
      })
    );
  } catch (error) {
    apiConsole.error("[AdminLogout] POST 异常:", error);

    // 即使服务端异常也必须清 Cookie，否则用户会被困在无法退出的后台
    const response = NextResponse.json(
      { success: true, message: "已清除本地登录状态" },
      { status: 200 }
    );
    response.cookies.set(AUTH_COOKIE_NAME, "", {
      ...COOKIE_OPTIONS,
      maxAge: 0,
    });
    response.cookies.set(ADMIN_STEP_UP_COOKIE_NAME, "", {
      ...ADMIN_STEP_UP_COOKIE_OPTIONS,
      maxAge: 0,
    });
    response.cookies.set(ADMIN_TOTP_SETUP_COOKIE_NAME, "", {
      ...ADMIN_TOTP_SETUP_COOKIE_OPTIONS,
      maxAge: 0,
    });
    return response;
  }
}
