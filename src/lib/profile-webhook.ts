/**
 * 用户资料变更 Webhook 推送
 *
 * 用户资料（昵称/头像/生日）变更后，向所有【该用户已授权（UserConsent 未撤销，
 * 或小程序直登存在活跃 OAuthSession）且配置了 webhookUri 且 isActive】的 OAuthClient 投递签名事件 token，
 * 解决子项目只能轮询拉取资料、变更后缓存滞后的问题。
 *
 * 模式与 backchannel-logout.ts 一致：
 * - 载荷为签名 JWT（与 logout token 相同的 RS256 密钥，type="profile_event"）
 * - 同步投递失败重试 1 次，仍失败则落库 WebhookDeliveryFailure 补偿队列，
 *   由 cron 任务按指数退避周期重投
 * - 全程 fire-and-forget，不阻塞 profile API 响应
 */
import { signProfileEventToken } from "@/lib/jwt";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { recordSsoEvent } from "@/lib/sso-audit";
import { isSafeBackchannelUrl } from "@/lib/backchannel-logout";
import { postPublicHttps } from "@/lib/outbound-http";
import { resolveSsoAvatar } from "@/lib/default-avatar";
import { notifyWebhookFailureDrop } from "@/lib/admin-alert";

/** 并发删除（账号注销/管理员丢弃）下优先用 deleteMany 避免 P2025；测试 mock 无 deleteMany 时回退 delete */
async function deleteWebhookFailure(id: string): Promise<void> {
  const model = prisma.webhookDeliveryFailure;
  if (typeof model.deleteMany === "function") {
    await model.deleteMany({ where: { id } });
  } else {
    await model.delete({ where: { id } });
  }
}

/** profile_update 事件标识（events claim 的 key） */
export const PROFILE_UPDATE_EVENT_URI = "https://nihplod.cn/event/profile_update";

/** 变更后的公开资料快照（仅包含已授权字段；phone 仅服务端 webhook 按 scope 下发） */
export interface ProfileSnapshot {
  nickname?: string | null;
  avatar?: string | null;
  birthday?: string | null; // ISO 字符串
  /** OIDC 标准 gender claim；null = 未设置/保密 */
  gender?: "male" | "female" | null;
  /** 真实手机号：仅服务端到服务端 webhook 且 scope 含 phone/phone:write 时下发 */
  phone?: string | null;
}

/** 归一化 DB 中的 gender 字段（String?）为快照三态：非法/未设置一律为 null */
export function normalizeGender(gender: string | null | undefined): "male" | "female" | null {
  return gender === "male" || gender === "female" ? gender : null;
}

/** consent.scopes 解析为集合（空串/空白项忽略） */
function toScopeSet(scopes: string[] | null | undefined): Set<string> {
  return new Set((scopes ?? []).map((s) => s.trim()).filter(Boolean));
}

/**
 * 按 consent scope 裁剪资料快照（口径与 /api/oauth/userinfo 一致）：
 * - `profile`：nickname / avatar / gender
 * - `birthday`：birthday
 * 两个 scope 都没有时返回 null（任何资料字段都不得投递）。
 */
export function trimProfileSnapshotByScopes(
  profile: ProfileSnapshot,
  scopes: Set<string>
): ProfileSnapshot | null {
  const hasProfile = scopes.has("profile");
  const hasBirthday = scopes.has("birthday");
  const trimmed: ProfileSnapshot = {};
  if (hasProfile) {
    trimmed.nickname = profile.nickname ?? null;
    // 未自定义头像时回退默认头像的绝对 URL（与 userinfo / ID Token 口径一致）
    trimmed.avatar = resolveSsoAvatar(profile.avatar ?? null);
    trimmed.gender = profile.gender ?? null;
  }
  if (hasBirthday) {
    trimmed.birthday = profile.birthday ?? null;
  }
  // 隐私口径：phone scope 仅允许读取脱敏手机号，且 profile_update Webhook 明确不含手机号。
  // 即使内部 profile 快照带 phone，也不得通过 Webhook 下发明文手机号。
  // 未授权字段不出现（而非 null 占位），避免子站把“未授权字段=null”误解为清除本地值
  return Object.keys(trimmed).length > 0 ? trimmed : null;
}

/**
 * 向已授权且配置了 webhookUri 的 OAuth Client 投递 profile_update 事件
 *
 * @param userId - 资料变更的用户 ID
 * @param profile - 变更后的公开资料快照
 * @param membership - 可选会员信息快照（消费额/等级变化时携带，子站据此实时更新配额）
 */
export async function sendProfileUpdateWebhook(
  userId: string,
  profile: ProfileSnapshot,
  membership?: { level: string; totalSpent: number } | null,
  options?: { eventId?: string }
): Promise<void> {
  const eventId = options?.eventId ?? crypto.randomUUID();
  // 普通 OAuth 以 UserConsent 为准；小程序直登没有 consent 交互，以活跃会话的实际 scope 为准。
  const [consents, directSessions] = await Promise.all([
    prisma.userConsent.findMany({
      where: { userId, revokedAt: null },
      select: { clientId: true, scopes: true },
    }),
    prisma.oAuthSession.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { clientId: true, scopes: true },
      orderBy: { createdAt: "desc" },
    }),
  ]);
  const scopeByClient = new Map(consents.map((c) => [c.clientId, toScopeSet(c.scopes)]));
  for (const session of directSessions) {
    if (!scopeByClient.has(session.clientId)) {
      scopeByClient.set(session.clientId, toScopeSet(session.scopes));
    }
  }
  if (scopeByClient.size === 0) return;
  const clientIds = [...scopeByClient.keys()];

  // 仅通知配置了 webhookUri 的活跃 client
  const clients = await prisma.oAuthClient.findMany({
    where: {
      clientId: { in: clientIds },
      isActive: true,
      webhookUri: { not: null },
    },
    select: { clientId: true, webhookUri: true, scopes: true },
  });

  // 并行投递：每个 client 独立处理，失败不影响其他 client
  const deliveryTasks = clients
    .filter((c) => c.webhookUri && isSafeBackchannelUrl(c.webhookUri))
    .map(async (client) => {
      if (!client.webhookUri) return;

      // PII 最小化：只投递该 client consent scope 覆盖的字段；
      // profile/birthday 都未授权且无 membership 时整条跳过
      const consentScopes = scopeByClient.get(client.clientId) ?? new Set<string>();
      // PII 最小化：consent scope ∩ 当前 client scope，避免 client 缩权后继续推送旧字段
      const clientScopes = new Set(client.scopes ?? [...consentScopes]);
      const effectiveScopes = new Set(
        [...consentScopes].filter((scope) => clientScopes.has(scope))
      );
      const trimmedProfile = trimProfileSnapshotByScopes(profile, effectiveScopes);
      const includeMembership = membership !== undefined && effectiveScopes.has("membership");
      if (!trimmedProfile && !includeMembership) return;
      // 无 profile/birthday/phone 授权时 profile 为空对象（不携带任何字段，避免误清子站本地值）
      const profileForEvent: ProfileSnapshot = trimmedProfile ?? {};
      const eventAt = Math.floor(Date.now() / 1000);

      try {
        const eventToken = await signProfileEventToken({
          sub: userId,
          aud: client.clientId,
          events: { [PROFILE_UPDATE_EVENT_URI]: {} },
          jti: crypto.randomUUID(),
          event_at: eventAt,
          profile: profileForEvent,
          ...(includeMembership && { membership }),
        });

        let delivered = false;
        let failureReason = "http_request_failed_after_retry";
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const res = await postPublicHttps(client.webhookUri, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ event_token: eventToken }),
              signal: AbortSignal.timeout(5000),
            });
            if (res.ok) {
              delivered = true;
              break;
            }
            // RP 返回非 2xx：视为投递失败，进入重试
            failureReason = `http_${res.status}_after_retry`;
            if (attempt < 1) await new Promise((r) => setTimeout(r, 2000));
          } catch (err) {
            failureReason = (err instanceof Error ? err.message : String(err)).slice(0, 500);
            if (attempt < 1) await new Promise((r) => setTimeout(r, 2000));
          }
        }

        if (!delivered) {
          apiConsole.warn(`[ProfileWebhook] 资料变更推送失败（已重试）(${client.clientId})`);
          // lib 内部不保证有 request scope，无法使用 scheduleSsoEvent(after)，
          // 保持 fire-and-forget；投递本身已重试，审计丢失风险可接受
          recordSsoEvent({
            event: "profile_webhook",
            userId,
            clientId: client.clientId,
            success: false,
            detail: { reason: failureReason },
          });
          // 落库补偿队列，由 cron 任务周期重投（fire-and-forget，不阻断资料更新流程）
          await prisma.webhookDeliveryFailure
            .create({
              data: {
                eventKey: `profile_update:${eventId}:${client.clientId}`,
                userId,
                clientId: client.clientId,
                targetUrl: client.webhookUri,
                payload: {
                  event: "profile_update",
                  // 保留原始事件时间：重投签发的 iat 会刷新，但 event_at 不变，子站按原始时间防乱序
                  event_at: eventAt,
                  // 按该 client scope 裁剪后再落目标载荷，重投时还原签名
                  profile: {
                    ...(profileForEvent.nickname !== undefined
                      ? { nickname: profileForEvent.nickname }
                      : {}),
                    ...(profileForEvent.avatar !== undefined
                      ? { avatar: profileForEvent.avatar }
                      : {}),
                    ...(profileForEvent.birthday !== undefined
                      ? { birthday: profileForEvent.birthday }
                      : {}),
                    ...(profileForEvent.gender !== undefined
                      ? { gender: profileForEvent.gender }
                      : {}),
                    ...(profileForEvent.phone !== undefined
                      ? { phone: profileForEvent.phone }
                      : {}),
                  },
                  ...(includeMembership && { membership }),
                  lastError: failureReason,
                },
                nextRetryAt: new Date(Date.now() + REDELIVERY_BASE_DELAY_MS),
              },
            })
            .catch((err) => {
              apiConsole.warn(`[ProfileWebhook] 失败记录落库失败 (${client.clientId}):`, err);
            });
        } else {
          // 成功投递也记录一条审计事件，便于核对通知过哪些 RP
          // （lib 内部无 request scope，保持 fire-and-forget，见上方失败分支注释）
          recordSsoEvent({
            event: "profile_webhook",
            userId,
            clientId: client.clientId,
            success: true,
          });
        }
      } catch (err) {
        apiConsole.warn(`[ProfileWebhook] 事件 token 签发失败 (${client.clientId}):`, err);
      }
    });

  await Promise.allSettled(deliveryTasks);
}

// ============================================
// 投递失败补偿（cron 周期重投）
// ============================================

const REDELIVERY_MAX_ATTEMPTS = 10;
const REDELIVERY_BASE_DELAY_MS = 60 * 1000; // 退避基数 1 分钟
const REDELIVERY_MAX_DELAY_MS = 60 * 60 * 1000; // 退避上限 1 小时

/**
 * 重投前复核投递资格：用户仍存在且 ACTIVE，且对目标 client 的 consent 未撤销。
 * 覆盖"用户撤销授权/被注销后，失败队列仍继续投递资料快照"的合规缺口。
 */
/**
 * 重试时的有效 scope：用户 ACTIVE + consent 未撤销 + client 仍启用。
 * 返回 consent.scopes ∩ client.scopes；不允许投递时返回 null。
 */
async function getProfileDeliveryScopes(
  userId: string,
  clientId: string
): Promise<Set<string> | null> {
  const [user, consent, client] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { status: true } }),
    prisma.userConsent.findUnique({
      where: { userId_clientId: { userId, clientId } },
      select: { revokedAt: true, scopes: true },
    }),
    prisma.oAuthClient.findUnique({
      where: { clientId },
      select: { isActive: true, scopes: true },
    }),
  ]);

  if (!user || user.status !== "ACTIVE" || !client?.isActive || consent?.revokedAt) {
    return null;
  }

  let grantedScopes = consent?.scopes;
  if (!grantedScopes) {
    // 小程序直登没有 consent 交互，以当前仍活跃的会话作为投递授权依据。
    const directSession = await prisma.oAuthSession.findFirst({
      where: {
        userId,
        clientId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { scopes: true },
      orderBy: { createdAt: "desc" },
    });
    grantedScopes = directSession?.scopes;
  }
  if (!grantedScopes) return null;

  const clientScopes = new Set(client.scopes);
  return new Set(grantedScopes.filter((scope) => clientScopes.has(scope)));
}

/**
 * 重投失败的资料变更 Webhook（由 cron 任务周期调用）
 *
 * 取 nextRetryAt 已到期的失败记录，按落库保存的资料快照重新签发事件 token
 * 投递（单次尝试，不再同步重试；快照可能已非最新，子项目应以 userinfo 为准）：
 * - 成功 / client 已删除或未配置 URI：删除记录
 * - 失败：attempts + 1 并按指数退避更新 nextRetryAt
 * - 超过重投上限：删除记录并写审计
 */
export async function retryFailedWebhookDeliveries(
  limit: number = 50
): Promise<{ delivered: number; failed: number; dropped: number }> {
  const failures = await prisma.webhookDeliveryFailure.findMany({
    where: {
      nextRetryAt: { lte: new Date() },
      attempts: { lt: REDELIVERY_MAX_ATTEMPTS },
      payload: { path: ["event"], equals: "profile_update" },
    },
    orderBy: { nextRetryAt: "asc" },
    take: limit,
  });

  let delivered = 0;
  let failed = 0;
  let dropped = 0;

  for (const failure of failures) {
    try {
      // 多实例部署时的乐观锁认领：先把 nextRetryAt 后移，
      // 认领失败（count=0）说明其他实例已接管该记录，直接跳过。
      // 认领后即使本实例崩溃，记录也会在被后移的时间点重新到期，不会丢失。
      const claim = await prisma.webhookDeliveryFailure.updateMany({
        where: { id: failure.id, nextRetryAt: failure.nextRetryAt },
        data: { nextRetryAt: new Date(Date.now() + REDELIVERY_BASE_DELAY_MS) },
      });
      if (claim.count === 0) continue;

      const client = await prisma.oAuthClient.findUnique({
        where: { clientId: failure.clientId },
        select: { clientId: true, webhookUri: true, scopes: true },
      });
      const uri = client?.webhookUri;

      // client 已删除或未配置 webhookUri：补偿无意义，直接丢弃
      if (!uri || !isSafeBackchannelUrl(uri)) {
        await deleteWebhookFailure(failure.id);
        dropped++;
        continue;
      }

      // consent 已撤销 / 用户已注销：不得继续投递资料快照，直接丢弃并审计
      const effectiveScopes = await getProfileDeliveryScopes(failure.userId, failure.clientId);
      if (!effectiveScopes) {
        await deleteWebhookFailure(failure.id);
        dropped++;
        recordSsoEvent({
          event: "profile_webhook",
          userId: failure.userId,
          clientId: failure.clientId,
          success: false,
          detail: { reason: "consent_revoked_or_user_inactive" },
        });
        continue;
      }

      const payload = (failure.payload ?? {}) as {
        profile?: ProfileSnapshot;
        membership?: { level: string; totalSpent: number } | null;
        event_at?: number;
      };

      const trimmedProfile = payload.profile
        ? trimProfileSnapshotByScopes(payload.profile, effectiveScopes)
        : null;
      const includeMembership =
        payload.membership !== undefined && effectiveScopes.has("membership");
      if (!trimmedProfile && !includeMembership) {
        await deleteWebhookFailure(failure.id);
        dropped++;
        recordSsoEvent({
          event: "profile_webhook",
          userId: failure.userId,
          clientId: failure.clientId,
          success: false,
          detail: { reason: "no_granted_profile_scope" },
        });
        continue;
      }
      // 重新签发事件 token（原 token 已过期），jti 重新生成；event_at 保留原始事件时间防乱序
      const eventToken = await signProfileEventToken({
        sub: failure.userId,
        aud: failure.clientId,
        events: { [PROFILE_UPDATE_EVENT_URI]: {} },
        jti: crypto.randomUUID(),
        ...(typeof payload.event_at === "number" && Number.isFinite(payload.event_at)
          ? { event_at: payload.event_at }
          : {}),
        profile: trimmedProfile ?? {},
        ...(includeMembership && { membership: payload.membership }),
      });

      const res = await postPublicHttps(uri, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event_token: eventToken }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`http_${res.status}`);

      await deleteWebhookFailure(failure.id);
      delivered++;
      recordSsoEvent({
        event: "profile_webhook",
        userId: failure.userId,
        clientId: failure.clientId,
        success: true,
        detail: { redelivered: true, attempts: failure.attempts + 1 },
      });
    } catch (err) {
      const attempts = failure.attempts + 1;
      if (attempts >= REDELIVERY_MAX_ATTEMPTS) {
        // 超上限：删除记录并写审计，不再重投
        await deleteWebhookFailure(failure.id).catch((e) =>
          apiConsole.warn("[ProfileWebhook] 删除超限失败记录出错:", e)
        );
        dropped++;
        recordSsoEvent({
          event: "profile_webhook",
          userId: failure.userId,
          clientId: failure.clientId,
          success: false,
          detail: { reason: "max_retries_exceeded", attempts },
        });
        notifyWebhookFailureDrop({
          kind: "profile_update",
          clientId: failure.clientId,
          userId: failure.userId,
          attempts,
          error: err instanceof Error ? err.message : String(err),
        });
      } else {
        const backoff = Math.min(REDELIVERY_BASE_DELAY_MS * 2 ** attempts, REDELIVERY_MAX_DELAY_MS);
        await prisma.webhookDeliveryFailure
          .update({
            where: { id: failure.id },
            data: {
              attempts,
              nextRetryAt: new Date(Date.now() + backoff),
              payload: {
                ...((failure.payload ?? {}) as Record<string, unknown>),
                lastError:
                  err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
              },
            },
          })
          .catch((e) => {
            // 记录可能被账号注销/管理员并发删除：跳过该条，不中断其余重投
            apiConsole.warn("[ProfileWebhook] 更新失败记录出错（可能已删除）:", e);
          });
        failed++;
        apiConsole.warn(`[ProfileWebhook] 重投失败 (${failure.clientId})，第 ${attempts} 次:`, err);
      }
    }
  }

  return { delivered, failed, dropped };
}

export type ManualRetryResult = {
  ok: boolean;
  status: "delivered" | "failed" | "dropped" | "not_found";
  error?: string;
  attempts?: number;
};

/**
 * 管理端手动重投单条资料变更 Webhook（忽略 nextRetryAt，立即尝试一次）
 * - 目标 client 已删除/未配置/不安全：丢弃记录
 * - 成功：删除记录并写审计
 * - 失败：attempts+1 指数退避；达到上限则丢弃并写审计
 */
export async function retryWebhookFailureById(id: string): Promise<ManualRetryResult> {
  const failure = await prisma.webhookDeliveryFailure.findUnique({ where: { id } });
  if (!failure) return { ok: false, status: "not_found" };

  // 原子认领：把 nextRetryAt 后移作为租约，防止手动重投与 cron 重投并发导致重复投递。
  const claimUntil = new Date(Date.now() + 5 * 60_000);
  const claimed = await prisma.webhookDeliveryFailure.updateMany({
    where: { id, nextRetryAt: failure.nextRetryAt },
    data: { nextRetryAt: claimUntil },
  });
  if (claimed.count === 0) return { ok: false, status: "not_found" };

  const client = await prisma.oAuthClient.findUnique({
    where: { clientId: failure.clientId },
    select: { clientId: true, webhookUri: true, isActive: true, scopes: true },
  });
  const uri = client?.webhookUri;
  if (!uri || !isSafeBackchannelUrl(uri)) {
    await deleteWebhookFailure(id);
    recordSsoEvent({
      event: "profile_webhook",
      userId: failure.userId,
      clientId: failure.clientId,
      success: false,
      detail: { reason: "target_unavailable", manual: true },
    });
    return { ok: true, status: "dropped" };
  }

  // consent 已撤销 / 用户已注销 / client 已停用：不得继续投递资料快照
  const effectiveScopes = await getProfileDeliveryScopes(failure.userId, failure.clientId);
  if (!client?.isActive || !effectiveScopes) {
    await deleteWebhookFailure(id);
    recordSsoEvent({
      event: "profile_webhook",
      userId: failure.userId,
      clientId: failure.clientId,
      success: false,
      detail: { reason: "consent_revoked_or_user_inactive", manual: true },
    });
    return { ok: true, status: "dropped" };
  }

  try {
    const payload = (failure.payload ?? {}) as {
      profile?: ProfileSnapshot;
      membership?: { level: string; totalSpent: number } | null;
      event_at?: number;
    };
    const trimmedProfile = payload.profile
      ? trimProfileSnapshotByScopes(payload.profile, effectiveScopes)
      : null;
    const includeMembership = payload.membership !== undefined && effectiveScopes.has("membership");
    if (!trimmedProfile && !includeMembership) {
      await deleteWebhookFailure(id);
      recordSsoEvent({
        event: "profile_webhook",
        userId: failure.userId,
        clientId: failure.clientId,
        success: false,
        detail: { reason: "no_granted_profile_scope", manual: true },
      });
      return { ok: true, status: "dropped" };
    }
    const eventToken = await signProfileEventToken({
      sub: failure.userId,
      aud: failure.clientId,
      events: { [PROFILE_UPDATE_EVENT_URI]: {} },
      jti: crypto.randomUUID(),
      ...(typeof payload.event_at === "number" && Number.isFinite(payload.event_at)
        ? { event_at: payload.event_at }
        : {}),
      profile: trimmedProfile ?? {},
      ...(includeMembership && { membership: payload.membership }),
    });

    const res = await postPublicHttps(uri, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event_token: eventToken }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`http_${res.status}`);

    await deleteWebhookFailure(id);
    recordSsoEvent({
      event: "profile_webhook",
      userId: failure.userId,
      clientId: failure.clientId,
      success: true,
      detail: { redelivered: true, manual: true, attempts: failure.attempts + 1 },
    });
    return { ok: true, status: "delivered" };
  } catch (err) {
    const attempts = failure.attempts + 1;
    if (attempts >= REDELIVERY_MAX_ATTEMPTS) {
      await deleteWebhookFailure(id);
      recordSsoEvent({
        event: "profile_webhook",
        userId: failure.userId,
        clientId: failure.clientId,
        success: false,
        detail: { reason: "max_retries_exceeded", attempts, manual: true },
      });
      return { ok: false, status: "dropped", error: "已达到最大重试次数，记录已丢弃" };
    }
    const backoff = Math.min(REDELIVERY_BASE_DELAY_MS * 2 ** attempts, REDELIVERY_MAX_DELAY_MS);
    // 认领后失败：直接更新原记录（不再删除重建），保留原 id 和并发认领语义。
    await prisma.webhookDeliveryFailure
      .update({
        where: { id },
        data: {
          attempts,
          nextRetryAt: new Date(Date.now() + backoff),
          payload: {
            ...((failure.payload ?? {}) as Record<string, unknown>),
            lastError: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
          },
        },
      })
      .catch((e) => apiConsole.warn("[ProfileWebhook] 更新失败记录出错:", e));
    return {
      ok: false,
      status: "failed",
      error: err instanceof Error ? err.message : "投递失败",
      attempts,
    };
  }
}
