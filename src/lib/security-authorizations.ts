/**
 * 安全中心 · 授权管理共享核心
 *
 * 网页会话路由（/api/user/oauth/sessions、/api/user/oauth/revoke）与
 * OAuth 资源端点（/api/oauth/security/authorizations）共用，
 * 避免列表去重口径与撤销级联流程漂移。
 */
import { prisma } from "@/lib/prisma";
import { recordSsoEvent } from "@/lib/sso-audit";
import { logAuthEvent } from "@/lib/auth-logger";
import {
  enqueueBackchannelLogoutNotifications,
  scheduleBackchannelRedelivery,
} from "@/lib/backchannel-logout";
import { revokeRefreshToken } from "@/lib/auth-security";
import { apiConsole } from "@/lib/logger";

export interface SecurityAuthorizationView {
  clientId: string;
  clientName: string;
  scopes: string[];
  createdAt: string;
  hasActiveSession: boolean;
}

/**
 * 列出用户仍有效的 OAuth 授权。持久 consent 与活跃会话取并集：
 * 没有活跃会话不代表 consent 已失效，仍必须允许用户查看和撤销。
 */
export async function listSecurityAuthorizations(
  userId: string
): Promise<SecurityAuthorizationView[]> {
  const [sessions, consents] = await Promise.all([
    prisma.oAuthSession.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { clientId: true, scopes: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    }),
    prisma.userConsent.findMany({
      where: { userId, revokedAt: null },
      select: { clientId: true, scopes: true, grantedAt: true },
    }),
  ]);

  const clientIds = [
    ...new Set([...sessions.map((s) => s.clientId), ...consents.map((c) => c.clientId)]),
  ];
  const clients =
    clientIds.length > 0
      ? await prisma.oAuthClient.findMany({
          where: { clientId: { in: clientIds } },
          select: { clientId: true, name: true },
        })
      : [];
  const clientNameMap = new Map(clients.map((c) => [c.clientId, c.name]));

  return clientIds
    .map((clientId) => {
      const latestSession = sessions.find((session) => session.clientId === clientId);
      const consent = consents.find((item) => item.clientId === clientId);
      const grantedAt = consent?.grantedAt ?? latestSession?.createdAt;
      if (!grantedAt) return null;
      return {
        clientId,
        clientName: clientNameMap.get(clientId) || clientId,
        scopes: consent?.scopes ?? latestSession?.scopes ?? [],
        createdAt: grantedAt.toISOString(),
        hasActiveSession: !!latestSession,
      };
    })
    .filter((item): item is SecurityAuthorizationView => item !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export type RevokeAuthorizationResult =
  { ok: true } | { ok: false; status: number; code: string; message: string };

/**
 * 撤销用户对指定 client 的授权：
 * 撤销 OAuthSession + 用户同意记录 + 对应 refresh token，并触发 Backchannel Logout。
 */
export async function revokeSecurityAuthorization(params: {
  userId: string;
  clientId: string;
  ip?: string;
}): Promise<RevokeAuthorizationResult> {
  const { userId, clientId, ip } = params;

  const [activeSessions, consent] = await Promise.all([
    prisma.oAuthSession.findMany({
      where: { userId, clientId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, sessionId: true },
      orderBy: { createdAt: "desc" },
    }),
    prisma.userConsent.findUnique({
      where: { userId_clientId: { userId, clientId } },
      select: { revokedAt: true },
    }),
  ]);
  // 清理仍在有效期内、但尚未兑换的授权码。
  await prisma.oAuthAuthorizationCode.deleteMany({ where: { userId, clientId, used: false } });

  if (activeSessions.length === 0 && (!consent || consent.revokedAt)) {
    return { ok: false, status: 404, code: "NOT_FOUND", message: "未找到该授权记录" };
  }

  // 撤销该 client 的所有 OAuthSession
  await prisma.oAuthSession.updateMany({
    where: { userId, clientId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  // 撤销用户同意记录，防止下次授权时 auto-consent 跳过同意页
  await prisma.userConsent.updateMany({
    where: { userId, clientId, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  // 同步撤销该 client 的所有 refresh token，防止旧 refresh_token 继续换发 access_token
  await revokeRefreshToken(userId, undefined, clientId, "user_revoke");

  // 记录审计日志（合规敏感，同步等待写入）
  await recordSsoEvent({
    event: "consent",
    userId,
    clientId,
    ip,
    success: true,
    detail: { action: "revoke", sessionCount: activeSessions.length },
  });

  // 审计日志 identifier 按 id 查库获取，不落明文手机号
  const userRecord = await prisma.user.findUnique({
    where: { id: userId },
    select: { phone: true },
  });
  logAuthEvent("user_oauth_revoke", {
    userId,
    identifier: userRecord?.phone,
    success: true,
    clientId,
    ip,
  });

  // user+client 全量撤销只带 sub，通知 RP 清除该用户的全部本地会话。
  // 异步入队投递：RP 不可达时不阻塞安全中心的撤销请求。
  const client = await prisma.oAuthClient.findUnique({
    where: { clientId },
    select: { backchannelLogoutUri: true },
  });
  if (client?.backchannelLogoutUri) {
    await enqueueBackchannelLogoutNotifications([
      {
        userId,
        clientId,
        sid: null,
        logoutUri: client.backchannelLogoutUri,
      },
    ]).catch((err) => apiConsole.warn("[SecurityAuthorization] backchannel 入队失败:", err));
    scheduleBackchannelRedelivery();
  }

  return { ok: true };
}
