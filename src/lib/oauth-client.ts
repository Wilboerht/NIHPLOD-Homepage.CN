/**
 * OAuth Client 管理库
 *
 * 用于 OAuth 2.0 授权码模式中管理已注册的子项目（Client）。
 * 每个子项目注册后获得 clientId + clientSecret，用于授权流程。
 */
import { prisma } from "./prisma";
import { z } from "zod";
import { createHash, randomBytes } from "crypto";
import { LRUCache } from "lru-cache";
import { getInternalApiKeys } from "./internal-api";
import { apiConsole } from "@/lib/logger";
import { enqueueBackchannelLogoutForActiveSessions, isBlockedHostname } from "./backchannel-logout";
import { OIDC_IMPLICIT_SCOPES, SUPPORTED_SCOPES } from "./oauth-constants";

// ============================================
// 参数校验
// ============================================

/**
 * 公网 https URI 校验（与 backchannel-logout 的 SSRF 防护共用主机名黑名单）
 * @param rejectFragment - redirect URI 按 OAuth 2.0 规范（RFC 6749 §3.1.2）不允许带 fragment
 */
function isPublicHttpsUrl(u: string, rejectFragment = false): boolean {
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    if (rejectFragment && parsed.hash) return false;
    if (isBlockedHostname(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function isAllowedRedirectUri(value: string): boolean {
  if (isPublicHttpsUrl(value, true)) return true;
  if (process.env.NODE_ENV === "production") return false;
  try {
    const parsed = new URL(value);
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
    return (
      parsed.protocol === "http:" &&
      ["localhost", "127.0.0.1", "::1"].includes(hostname) &&
      !parsed.username &&
      !parsed.password &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

const uriSchema = z.string().url().max(500).refine(isAllowedRedirectUri, {
  message: "必须是 https:// 公网地址且不允许带 fragment；仅非生产环境允许 http loopback 回调",
});

/** scope 白名单收敛：仅允许系统支持的 scope */
const scopesSchema = z
  .array(z.string().min(1).max(50))
  .min(1)
  .refine((scopes) => scopes.every((s) => SUPPORTED_SCOPES.includes(s)), {
    message: `scopes 仅支持: ${SUPPORTED_SCOPES.join(", ")}`,
  });

const backchannelLogoutUriSchema = z
  .string()
  .url()
  .max(500)
  .refine((u) => isPublicHttpsUrl(u), { message: "必须是 https:// 公网地址" });

// Webhook URI 与 backchannelLogoutUri 同属服务端回调地址，校验规则一致（https 公网地址）
const webhookUriSchema = backchannelLogoutUriSchema;

const createClientSchema = z.object({
  name: z.string().min(1).max(100),
  redirectUris: z.array(uriSchema).min(1),
  postLogoutRedirectUris: z.array(uriSchema).optional().default([]),
  scopes: scopesSchema,
  isPublic: z.boolean().optional().default(false),
  backchannelLogoutUri: backchannelLogoutUriSchema.optional(),
  webhookUri: webhookUriSchema.optional(),
  codeTtlSeconds: z.number().int().min(60).max(600).optional().default(300),
  accessTokenTtlSeconds: z.number().int().min(60).max(86400).optional().default(28800),
});

const updateClientSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  redirectUris: z.array(uriSchema).min(1).optional(),
  postLogoutRedirectUris: z.array(uriSchema).optional(),
  scopes: scopesSchema.optional(),
  isActive: z.boolean().optional(),
  isPublic: z.boolean().optional(),
  backchannelLogoutUri: backchannelLogoutUriSchema.nullable().optional(),
  webhookUri: webhookUriSchema.nullable().optional(),
  codeTtlSeconds: z.number().int().min(60).max(600).optional(),
  accessTokenTtlSeconds: z.number().int().min(60).max(86400).optional(),
});

// ============================================
// 类型定义
// ============================================

/**
 * 返回去敏后的 client 数据（不含 clientSecret），用于 API 响应。
 * 使用显式字段白名单，避免依赖解构排除模式。
 */
export function toSafeClientResponse(
  client: OAuthClientData
): Omit<OAuthClientData, "clientSecret"> {
  return {
    id: client.id,
    clientId: client.clientId,
    name: client.name,
    redirectUris: client.redirectUris,
    postLogoutRedirectUris: client.postLogoutRedirectUris,
    scopes: client.scopes,
    isActive: client.isActive,
    isPublic: client.isPublic,
    isSystem: client.isSystem ?? false,
    backchannelLogoutUri: client.backchannelLogoutUri,
    webhookUri: client.webhookUri,
    codeTtlSeconds: client.codeTtlSeconds,
    accessTokenTtlSeconds: client.accessTokenTtlSeconds,
    secretRotatedAt: client.secretRotatedAt ?? null,
    createdAt: client.createdAt,
    updatedAt: client.updatedAt,
  };
}

export interface OAuthClientData {
  id: string;
  clientId: string;
  clientSecret?: string; // 仅在创建时返回明文
  name: string;
  redirectUris: string[];
  postLogoutRedirectUris: string[];
  scopes: string[];
  isActive: boolean;
  isPublic: boolean;
  isSystem?: boolean;
  /** scope 缩权/停用导致会话失效的水位（仅验证路径返回） */
  sessionsInvalidatedAt?: Date | null;
  /** M2M token 的 scope 版本（仅验证路径返回） */
  scopeVersion?: number;
  backchannelLogoutUri: string | null;
  webhookUri: string | null;
  codeTtlSeconds: number;
  accessTokenTtlSeconds: number;
  /** 最近一次密钥轮换时间（判断密钥是否处于轮换过渡期） */
  secretRotatedAt?: Date | null;
  /** 本次更新是否发生 scope 变更（新增或移除） */
  scopesChanged?: boolean;
  /** 本次更新是否移除了 scope（需要撤销会话/刷新 token） */
  scopesRemoved?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// ============================================
// 工具函数
// ============================================

/**
 * 生成 clientId：nanoid 风格 24 字符
 */
function generateClientId(): string {
  const MAX_ITERATIONS = 8;
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  const maxValid = Math.floor(256 / chars.length) * chars.length;
  let result = "";
  let iterations = 0;
  while (iterations < MAX_ITERATIONS && result.length < 24) {
    iterations++;
    const bytes = randomBytes(48);
    for (let i = 0; i < bytes.length && result.length < 24; i++) {
      if (bytes[i] >= maxValid) continue;
      result += chars[bytes[i] % chars.length];
    }
  }
  // 兜底：若 rejection sampling 不足（极不可能），继续用 rejection sampling 补足
  // （不能直接用取模，256 不能被 36 整除会产生取模偏置）
  while (result.length < 24) {
    const fallback = randomBytes(24);
    for (let i = 0; i < fallback.length && result.length < 24; i++) {
      if (fallback[i] >= maxValid) continue;
      result += chars[fallback[i] % chars.length];
    }
  }
  return result;
}

/**
 * 生成 clientSecret：32 字节 base64url
 * 编码与轮换路径（rotate-secret 路由）保持一致：base64url 不含 +/=，
 * 避免 client_secret 经 form 编码传输时 + 被解码为空格导致认证失败。
 * 注意：熵长度与轮换路径不同（创建 32 字节，轮换 64 字节），仅编码格式一致。
 */
function generateClientSecret(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * 获取 bcrypt 哈希（延迟加载避免循环依赖）
 */
async function hashSecret(secret: string): Promise<string> {
  const bcrypt = await import("bcryptjs");
  return bcrypt.hash(secret, 12);
}

/**
 * 验证 client_secret
 */
async function verifySecret(secret: string, hash: string): Promise<boolean> {
  const bcrypt = await import("bcryptjs");
  return bcrypt.compare(secret, hash);
}

// ============================================
// 密钥轮换过渡期（5 分钟）
// ============================================

/** 密钥轮换过渡期：5 分钟内旧 secret 仍可用于完成进行中的授权 */
export const SECRET_ROTATION_GRACE_MS = 5 * 60 * 1000;

/**
 * 旧 secret hash 的进程内缓存（快速路径）。
 * key: clientId, value: { oldHash, expiresAt }
 *
 * 多实例说明：权威状态持久化在 OAuthClient.previousSecretHash / secretRotatedAt
 * （见 verifyOAuthClientSecret 的回退 2），本缓存仅作为发起轮换的实例在
 * DB 写入完成前的同步快速路径，以及减少过渡期内的重复 bcrypt 比较。
 * 缓存未命中不代表旧密钥失效——验证时会继续查 DB 字段。
 */
const oldSecretCache = new Map<string, { oldHash: string; expiresAt: number }>();

/**
 * client_secret 成功校验结果的短 TTL 缓存（key 为 clientId + secret 的 SHA-256）。
 * introspect 端点每个 token 都会做一次 client 认证；直接 bcrypt 会形成 CPU 热点。
 * 缓存 30 秒：client 密钥轮换（旧密钥本身有 5 分钟宽限）或停用最迟 30 秒生效，
 * 且停用校验在 DB 查询之后仍会先拒绝 isActive=false，不会绕过停用。
 */
const clientSecretVerifyCache = new LRUCache<string, true>({
  max: 10000,
  ttl: 30 * 1000,
});

function clientSecretCacheKey(clientId: string, secret: string, currentHash: string): string {
  // 绑定当前 clientSecret hash：密钥被替换后旧缓存 key 自然失效
  return `${clientId}:${createHash("sha256").update(secret).digest("hex")}:${createHash("sha256")
    .update(currentHash)
    .digest("hex")}`;
}

/**
 * 缓存并持久化旧 secret hash，供 verifyOAuthClientSecret 在过渡期内回退匹配。
 * 轮换密钥时由 rotate-secret API 调用（同步签名保持不变）。
 *
 * DB 持久化为 fire-and-forget：rotate-secret 路由随后会更新 clientSecret，
 * 两个 update 写不同列，无冲突；持久化失败仅降级为单实例内存行为并记录日志。
 */
export async function cacheOldSecret(
  clientId: string,
  oldHash: string,
  newSecretHash?: string
): Promise<void> {
  oldSecretCache.set(clientId, {
    oldHash,
    expiresAt: Date.now() + SECRET_ROTATION_GRACE_MS,
  });

  try {
    if (newSecretHash) {
      // CAS：只有当前 secret 仍是本次轮换写入的 hash 时才记录 previousSecretHash，
      // 防止连续并发轮换时后一次被前一次覆盖。
      const updated = await prisma.oAuthClient.updateMany({
        where: { clientId, clientSecret: newSecretHash },
        data: { previousSecretHash: oldHash, secretRotatedAt: new Date() },
      });
      if (updated.count === 0) {
        apiConsole.warn("[OAuthClient] 旧 secret hash 未持久化：secret 已被其他轮换更新");
      }
      return;
    }

    await prisma.oAuthClient.update({
      where: { clientId },
      data: { previousSecretHash: oldHash, secretRotatedAt: new Date() },
    });
  } catch (err) {
    apiConsole.error("[OAuthClient] 旧 secret hash 持久化失败，过渡期降级为单实例内存缓存:", err);
  }
}

// ============================================
// CRUD 操作
// ============================================

/**
 * 创建 OAuth Client（返回明文 secret 仅此一次）
 */
export async function createOAuthClient(
  data: z.infer<typeof createClientSchema>
): Promise<{ client: OAuthClientData; plainSecret: string }> {
  const parsed = createClientSchema.parse(data);
  const clientId = generateClientId();
  const plainSecret = generateClientSecret();
  const secretHash = await hashSecret(plainSecret);

  const client = await prisma.oAuthClient.create({
    data: {
      clientId,
      clientSecret: secretHash,
      name: parsed.name,
      redirectUris: parsed.redirectUris,
      postLogoutRedirectUris: parsed.postLogoutRedirectUris,
      scopes: parsed.scopes,
      isPublic: parsed.isPublic,
      backchannelLogoutUri: parsed.backchannelLogoutUri || null,
      webhookUri: parsed.webhookUri || null,
      codeTtlSeconds: parsed.codeTtlSeconds,
      accessTokenTtlSeconds: parsed.accessTokenTtlSeconds,
    },
  });

  return {
    client: {
      id: client.id,
      clientId: client.clientId,
      clientSecret: plainSecret,
      name: client.name,
      redirectUris: client.redirectUris,
      postLogoutRedirectUris: client.postLogoutRedirectUris,
      scopes: client.scopes,
      isActive: client.isActive,
      isPublic: client.isPublic,
      backchannelLogoutUri: client.backchannelLogoutUri,
      webhookUri: client.webhookUri,
      codeTtlSeconds: client.codeTtlSeconds,
      accessTokenTtlSeconds: client.accessTokenTtlSeconds,
      secretRotatedAt: client.secretRotatedAt ?? null,
      createdAt: client.createdAt,
      updatedAt: client.updatedAt,
    },
    plainSecret,
  };
}

/**
 * 按 clientId 查询 OAuth Client（不含 secret）
 */
export async function getOAuthClientByClientId(clientId: string): Promise<OAuthClientData | null> {
  const client = await prisma.oAuthClient.findFirst({
    where: { clientId },
  });
  if (!client) return null;
  return {
    id: client.id,
    clientId: client.clientId,
    name: client.name,
    redirectUris: client.redirectUris,
    postLogoutRedirectUris: client.postLogoutRedirectUris,
    scopes: client.scopes,
    isActive: client.isActive,
    isPublic: client.isPublic,
    backchannelLogoutUri: client.backchannelLogoutUri,
    webhookUri: client.webhookUri,
    codeTtlSeconds: client.codeTtlSeconds,
    accessTokenTtlSeconds: client.accessTokenTtlSeconds,
    secretRotatedAt: client.secretRotatedAt ?? null,
    createdAt: client.createdAt,
    updatedAt: client.updatedAt,
  };
}

export interface VerifyClientResult {
  client: OAuthClientData | null;
  reason: "ok" | "not_found" | "disabled" | "invalid_secret";
}

/**
 * 预计算的 bcrypt dummy hash（cost 12，与真实 secret 一致）。
 * clientId 不存在时也执行一次比较，消除 clientId 枚举的时序侧信道。
 */
const DUMMY_SECRET_HASH = "$2b$12$Lx3ziMGPANWOQnKuh61SCOW6fsmL4T9HANUEOxkKtShykBMdeFcpC";

/**
 * 按 clientId 验证 client_secret
 * - Confidential Client：必须提供并验证 client_secret
 * - Public Client：当 allowPublic=true 且未提供 secret 时直接通过（用于 token 端点）
 *
 * 返回包含详细原因的 result 对象，调用方可根据 reason 返回不同错误码
 */
export async function verifyOAuthClientSecret(
  clientId: string,
  secret?: string,
  options?: { allowPublic?: boolean }
): Promise<VerifyClientResult> {
  const client = await prisma.oAuthClient.findFirst({
    where: { clientId },
  });

  if (!client) {
    // 时序侧信道缓解：clientId 不存在时也执行一次 dummy bcrypt 比较，
    // 使响应时间与"client 存在但 secret 错误"的情况一致
    await verifySecret(secret ?? "", DUMMY_SECRET_HASH);
    return { client: null, reason: "not_found" };
  }

  if (!client.isActive) {
    return { client: null, reason: "disabled" };
  }

  let valid = false;
  if (client.isPublic && options?.allowPublic && !secret) {
    valid = true;
  } else if (secret) {
    const cacheKey = clientSecretCacheKey(clientId, secret, client.clientSecret);
    if (clientSecretVerifyCache.get(cacheKey)) {
      valid = true;
    } else {
      // 优先匹配当前 hash；只有当前 hash 匹配才缓存。
      // 旧密钥回退路径不缓存：其有效期由 secretRotatedAt 的 5 分钟宽限严格约束，
      // 避免缓存把宽限期额外延长。
      valid = await verifySecret(secret, client.clientSecret);
      if (valid) clientSecretVerifyCache.set(cacheKey, true);

      // 回退 1：进程内缓存（发起轮换的实例在 DB 写入完成前的快速路径）
      if (!valid) {
        const cached = oldSecretCache.get(clientId);
        if (cached && Date.now() < cached.expiresAt) {
          valid = await verifySecret(secret, cached.oldHash);
        }
      }

      // 回退 2：DB 持久化的 previousSecretHash（多实例共享的权威过渡期状态）。
      // 仅在 secretRotatedAt 起 5 分钟过渡期内接受旧 secret；
      // 过渡期后 previousSecretHash 留存在行内但不再被接受（惰性失效，无需清理任务）。
      if (!valid && client.previousSecretHash && client.secretRotatedAt) {
        const graceElapsed = Date.now() - client.secretRotatedAt.getTime();
        if (graceElapsed >= 0 && graceElapsed <= SECRET_ROTATION_GRACE_MS) {
          valid = await verifySecret(secret, client.previousSecretHash);
        }
      }
    }
  }

  // 清理过期缓存条目
  const cached = oldSecretCache.get(clientId);
  if (cached && Date.now() >= cached.expiresAt) {
    oldSecretCache.delete(clientId);
  }

  if (!valid) return { client: null, reason: "invalid_secret" };

  return {
    client: {
      id: client.id,
      clientId: client.clientId,
      name: client.name,
      redirectUris: client.redirectUris,
      postLogoutRedirectUris: client.postLogoutRedirectUris,
      scopes: client.scopes,
      isActive: client.isActive,
      isPublic: client.isPublic,
      sessionsInvalidatedAt: client.sessionsInvalidatedAt,
      scopeVersion: client.scopeVersion,
      backchannelLogoutUri: client.backchannelLogoutUri,
      webhookUri: client.webhookUri,
      codeTtlSeconds: client.codeTtlSeconds,
      accessTokenTtlSeconds: client.accessTokenTtlSeconds,
      secretRotatedAt: client.secretRotatedAt ?? null,
      createdAt: client.createdAt,
      updatedAt: client.updatedAt,
    },
    reason: "ok" as const,
  };
}

/**
 * 按内部 ID 查询
 */
export async function getOAuthClientById(id: string): Promise<OAuthClientData | null> {
  const client = await prisma.oAuthClient.findUnique({ where: { id } });
  if (!client) return null;
  return {
    id: client.id,
    clientId: client.clientId,
    name: client.name,
    redirectUris: client.redirectUris,
    postLogoutRedirectUris: client.postLogoutRedirectUris,
    scopes: client.scopes,
    isActive: client.isActive,
    isPublic: client.isPublic,
    isSystem: client.isSystem ?? false,
    backchannelLogoutUri: client.backchannelLogoutUri,
    webhookUri: client.webhookUri,
    codeTtlSeconds: client.codeTtlSeconds,
    accessTokenTtlSeconds: client.accessTokenTtlSeconds,
    secretRotatedAt: client.secretRotatedAt ?? null,
    createdAt: client.createdAt,
    updatedAt: client.updatedAt,
  };
}

/**
 * 更新 OAuth Client
 */
export async function updateOAuthClient(
  id: string,
  data: z.infer<typeof updateClientSchema>
): Promise<OAuthClientData | null> {
  const parsed = updateClientSchema.parse(data);
  try {
    const previous = await prisma.oAuthClient.findUnique({
      where: { id },
      select: { clientId: true, scopes: true, isActive: true },
    });
    if (!previous) return null;

    const nextScopeList = parsed.scopes;
    const addedScopes = nextScopeList
      ? nextScopeList.filter((scope) => !previous.scopes.includes(scope))
      : [];
    const removedScopes = nextScopeList
      ? previous.scopes.filter((scope) => !nextScopeList.includes(scope))
      : [];
    const scopesChanged = addedScopes.length > 0 || removedScopes.length > 0;
    const scopesRemoved = removedScopes.length > 0;
    // 停用与缩权同等处理：必须在同一事务内撤销全部会话/刷新令牌，避免部分撤销被吞掉。
    // 仅新增 scope 不应撤销现有会话：旧 token 的权限是旧 scope 的子集，仍然安全；
    // 强制撤销会造成管理员加一个可选 scope 就把所有用户踢下线。
    const disabling = previous.isActive && parsed.isActive === false;
    const shouldRevoke = scopesRemoved || disabling;
    // 事务提交后按“本事务撤销时间以后被撤销的会话”入队，避免事务失败时误发登出。
    const revokeStartedAt = new Date();

    const client = await prisma.$transaction(async (tx) => {
      const updated = await tx.oAuthClient.update({
        where: { id },
        data: {
          ...parsed,
          ...(shouldRevoke
            ? { scopeVersion: { increment: 1 }, sessionsInvalidatedAt: revokeStartedAt }
            : {}),
        },
      });

      if (shouldRevoke) {
        await tx.oAuthSession.updateMany({
          where: { clientId: updated.clientId, revokedAt: null },
          data: { revokedAt: revokeStartedAt },
        });
        await tx.refreshToken.updateMany({
          where: { clientId: updated.clientId, revokedAt: null },
          data: {
            revokedAt: revokeStartedAt,
            revokedReason: scopesRemoved ? "scope_changed" : "client_disabled",
          },
        });
      }

      if (scopesRemoved) {
        // consent 收窄到新 scope 集合，避免旧授权继续覆盖已移除的字段。
        // openid 是 OIDC 隐式 scope：即便 client.scopes 未显式配置也必须保留，
        // 否则 refresh 会不再返回 ID Token、auto-approve 也会重新弹 consent。
        const consents = await tx.userConsent.findMany({
          where: { clientId: updated.clientId },
          select: { id: true, scopes: true },
        });
        for (const consent of consents) {
          const nextScopes = consent.scopes.filter(
            (scope) => updated.scopes.includes(scope) || OIDC_IMPLICIT_SCOPES.includes(scope)
          );
          if (nextScopes.length !== consent.scopes.length) {
            await tx.userConsent.update({
              where: { id: consent.id },
              data: { scopes: nextScopes },
            });
          }
        }
      }

      return updated;
    });

    if (shouldRevoke) {
      // 事务已提交：扫描本事务撤销的会话（revokedSince）写入 backchannel 补偿队列。
      // 失败不影响已完成的撤销，由管理员重试/人工核查。
      await enqueueBackchannelLogoutForActiveSessions({
        clientId: client.clientId,
        omitSid: true,
        revokedSince: revokeStartedAt,
      }).catch((err) => {
        apiConsole.error("[OAuthClient] 入队 backchannel 失败:", err);
      });
    }

    // isActive/scopeVersion 变更可能影响 M2M token 有效性：主动失效进程内缓存
    if (parsed.isActive !== undefined || scopesChanged) {
      const { invalidateM2mClientCache } = await import("./jwt");
      invalidateM2mClientCache(client.clientId);
    }

    return {
      id: client.id,
      clientId: client.clientId,
      name: client.name,
      redirectUris: client.redirectUris,
      postLogoutRedirectUris: client.postLogoutRedirectUris,
      scopes: client.scopes,
      isActive: client.isActive,
      isPublic: client.isPublic,
      backchannelLogoutUri: client.backchannelLogoutUri,
      webhookUri: client.webhookUri,
      codeTtlSeconds: client.codeTtlSeconds,
      accessTokenTtlSeconds: client.accessTokenTtlSeconds,
      secretRotatedAt: client.secretRotatedAt ?? null,
      scopesChanged,
      scopesRemoved,
      createdAt: client.createdAt,
      updatedAt: client.updatedAt,
    };
  } catch (err) {
    apiConsole.error("[OAuthClient] updateOAuthClient 失败:", err);
    return null;
  }
}

export async function deleteOAuthClient(id: string): Promise<boolean> {
  try {
    const client = await prisma.oAuthClient.findUnique({
      where: { id },
      select: { clientId: true, backchannelLogoutUri: true },
    });
    if (!client) return false;

    // Backchannel 通知由管理路由在删除前统一入队，保留目标 URI 快照。
    await prisma.$transaction(async (tx) => {
      // 清理关联数据
      await tx.oAuthSession.deleteMany({ where: { clientId: client.clientId } });
      await tx.userConsent.deleteMany({ where: { clientId: client.clientId } });
      await tx.refreshToken.deleteMany({ where: { clientId: client.clientId } });
      await tx.oAuthAuthorizationCode.deleteMany({ where: { clientId: client.clientId } });
      // 删除 client 本身（ssoAuditEvent 审计日志刻意保留，用于合规追溯）
      await tx.oAuthClient.delete({ where: { id } });
    });

    // 失效 M2M 活跃状态缓存：已签发的 M2M token 在本实例立即失效
    const { invalidateM2mClientCache } = await import("./jwt");
    invalidateM2mClientCache(client.clientId);

    return true;
  } catch (err) {
    apiConsole.error("[OAuthClient] deleteOAuthClient 失败:", err);
    return false;
  }
}

/**
 * 列出所有 OAuth Client（管理后台用）
 */
export async function listOAuthClients(params?: {
  isActive?: boolean;
  search?: string;
  page?: number;
  pageSize?: number;
}): Promise<{ clients: OAuthClientData[]; total: number }> {
  const { isActive, search, page = 1, pageSize = 20 } = params || {};
  const where: Record<string, unknown> = {};
  if (isActive !== undefined) where.isActive = isActive;
  if (search) {
    where.OR = [
      { name: { contains: search, mode: "insensitive" } },
      { clientId: { contains: search, mode: "insensitive" } },
    ];
  }

  const [clients, total] = await Promise.all([
    prisma.oAuthClient.findMany({
      where,
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    }),
    prisma.oAuthClient.count({ where }),
  ]);

  return {
    clients: clients.map((c) => ({
      id: c.id,
      clientId: c.clientId,
      name: c.name,
      redirectUris: c.redirectUris,
      postLogoutRedirectUris: c.postLogoutRedirectUris,
      scopes: c.scopes,
      isActive: c.isActive,
      isPublic: c.isPublic,
      isSystem: c.isSystem ?? false,
      backchannelLogoutUri: c.backchannelLogoutUri,
      webhookUri: c.webhookUri,
      codeTtlSeconds: c.codeTtlSeconds,
      accessTokenTtlSeconds: c.accessTokenTtlSeconds,
      secretRotatedAt: c.secretRotatedAt,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    })),
    total,
  };
}

/**
 * 通过内部 API Key 查找对应的 OAuth Client
 * 桥接现有 Advisor 等子站使用的 Internal API 密钥体系。
 *
 * 注意：此函数仅从内存配置中查找 project 名称，
 * 实际数据库查询需由调用方异步执行（使用 findClientByName）。
 * 内部 API Key 在进程启动时从 INTERNAL_API_KEYS 环境变量加载，
 * 修改密钥后需重启实例才能生效（不支持热更新）。
 *
 * @deprecated 此存根已无调用者，请直接使用 {@link findClientByName}。
 *             保留仅为向后兼容，未来版本将移除。
 * @returns InternalApiKeyConfig 项目配置（不含 DB 信息），
 *          或 null（调用方应回退到 client_secret 认证）
 */
export function getClientByInternalApiKey(
  apiKey: string
): { project: string; name: string } | null {
  const { keys } = getInternalApiKeys();
  const config = keys.get(apiKey);
  if (!config) return null;
  return { project: config.project, name: config.project };
}

/**
 * 按名称查找 Client（用于 Internal API 桥接）
 */
export async function findClientByName(name: string): Promise<OAuthClientData | null> {
  const client = await prisma.oAuthClient.findFirst({
    where: { name, isActive: true },
  });
  if (!client) return null;
  return {
    id: client.id,
    clientId: client.clientId,
    name: client.name,
    redirectUris: client.redirectUris,
    postLogoutRedirectUris: client.postLogoutRedirectUris,
    scopes: client.scopes,
    isActive: client.isActive,
    isPublic: client.isPublic,
    backchannelLogoutUri: client.backchannelLogoutUri,
    webhookUri: client.webhookUri,
    codeTtlSeconds: client.codeTtlSeconds,
    accessTokenTtlSeconds: client.accessTokenTtlSeconds,
    secretRotatedAt: client.secretRotatedAt ?? null,
    createdAt: client.createdAt,
    updatedAt: client.updatedAt,
  };
}
