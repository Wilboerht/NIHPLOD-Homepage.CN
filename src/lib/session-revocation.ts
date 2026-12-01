/**
 * 凭证变更后的会话撤销（改密 / 首次设密 / 重置共用口径）
 *
 * 语义：
 * - 内部（非 OAuth）refresh token：保留当前设备（Cookie 哈希比对；Bearer 无 Cookie 时全撤）
 * - OAuth 作用域 refresh token：全部撤销（第三方授权需重新授权）
 * - OAuthSession：全部撤销，并向子站发送 backchannel logout（携带 sid 即时踢人）
 *
 * 调用时机：密码已成功更新之后。撤销失败不抛出（密码已生效，风险窗口由
 * token 自然过期兜底），由调用方决定是否记录错误。
 */
import { prisma } from "@/lib/prisma";
import { hashRefreshToken } from "@/lib/auth-security";
import { signRefreshToken, signUserToken, verifyRefreshToken } from "@/lib/jwt";
import {
  enqueueBackchannelLogoutForActiveSessions,
  scheduleBackchannelRedelivery,
} from "@/lib/backchannel-logout";
import { apiConsole } from "@/lib/logger";

export async function revokeOtherSessionsAfterCredentialChange(params: {
  userId: string;
  /** 当前请求携带的 refresh token Cookie（保留该设备）；为空表示撤销全部内部 token */
  currentRefreshToken?: string | null;
}): Promise<void> {
  const { userId } = params;
  const currentHash = params.currentRefreshToken
    ? hashRefreshToken(params.currentRefreshToken)
    : null;

  // 内部（非 OAuth）refresh token：保留当前设备，撤销其余
  await prisma.refreshToken.updateMany({
    where: {
      userId,
      clientId: null,
      revokedAt: null,
      ...(currentHash ? { token: { not: currentHash } } : {}),
    },
    data: { revokedAt: new Date(), revokedReason: "credential_change" },
  });

  // OAuth 作用域的 refresh token 全部撤销（属于第三方应用授权，改密后应重新授权）
  await prisma.refreshToken.updateMany({
    where: { userId, clientId: { not: null }, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: "credential_change" },
  });

  // 同步撤销 OAuth 会话，使携带 sid 的 access token 即时失效；
  // 撤销前查出活跃会话的 clientId/sid，撤销后通过 backchannel logout 通知子站即时踢人
  const activeSessions = await prisma.oAuthSession.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { clientId: true, sessionId: true },
  });
  // 撤销前入队 sub-only 通知；撤销后由 cron/after 异步投递，避免阻塞改密响应。
  if (activeSessions.length > 0) {
    await enqueueBackchannelLogoutForActiveSessions({ userId, omitSid: true }).catch((err) =>
      apiConsole.warn("[SessionRevocation] backchannel 入队失败:", err)
    );
  }
  await prisma.oAuthSession.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (activeSessions.length > 0) {
    scheduleBackchannelRedelivery();
  }
}

export interface ReissuedCurrentSession {
  accessToken: string;
  refreshToken: string;
}

/**
 * 凭据变更后为被保留的当前设备换发双 Token。
 * 旧的当前 refresh token 虽未被撤销，但其 iat 已早于凭据失效水位，必须原子替换数据库哈希。
 */
export async function reissueCurrentSessionAfterCredentialChange(
  userId: string,
  currentRefreshToken?: string | null
): Promise<ReissuedCurrentSession | null> {
  if (!currentRefreshToken) return null;
  const payload = await verifyRefreshToken(currentRefreshToken);
  if (!payload || payload.id !== userId || payload.client_id) return null;

  const now = new Date();
  const accessToken = await signUserToken({
    id: userId,
    authTime: payload.auth_time ?? payload.iat,
  });
  const refreshToken = await signRefreshToken({
    id: userId,
    authTime: payload.auth_time ?? payload.iat,
  });
  const result = await prisma.refreshToken.updateMany({
    where: {
      userId,
      clientId: null,
      token: hashRefreshToken(currentRefreshToken),
      revokedAt: null,
      expiresAt: { gt: now },
    },
    data: {
      token: hashRefreshToken(refreshToken),
      expiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
      revokedReason: null,
      updatedAt: now,
    },
  });

  return result.count === 1 ? { accessToken, refreshToken } : null;
}
