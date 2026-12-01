import { prisma } from "./prisma";

type IdentityStore = Pick<typeof prisma, "externalIdentity">;
export type ExternalIdentityMetadata = Record<string, string | number | boolean | null> | null;

function resolveIdentityNamespace(provider: string, identityNamespace?: string): string {
  if (provider !== "wechat_miniprogram") return "";
  const namespace = identityNamespace?.trim() ?? "";
  if (!namespace) {
    throw new Error("[ExternalIdentity] 微信小程序身份必须提供 clientId 命名空间");
  }
  return namespace;
}

/** 按 provider + AppID/clientId 命名空间 + subjectId 查找用户。 */
export async function findUserByIdentity(
  provider: string,
  subjectId: string,
  identityNamespace?: string
) {
  const namespace = resolveIdentityNamespace(provider, identityNamespace);
  const identity = await prisma.externalIdentity.findUnique({
    where: {
      provider_identityNamespace_subjectId: {
        provider,
        identityNamespace: namespace,
        subjectId,
      },
    },
    select: { userId: true },
  });
  if (!identity) return null;
  return prisma.user.findUnique({ where: { id: identity.userId } });
}

/** 按 UnionID 在同一平台体系内聚合用户。 */
export async function findUserByUnionId(unionId: string, provider?: string | string[]) {
  const identity = await prisma.externalIdentity.findFirst({
    where: {
      unionId,
      ...(provider
        ? Array.isArray(provider)
          ? { provider: { in: provider } }
          : { provider }
        : {}),
    },
    orderBy: { createdAt: "asc" },
    select: { userId: true },
  });
  if (!identity) return null;
  return prisma.user.findUnique({ where: { id: identity.userId } });
}

/** 写入/更新外部身份；调用方必须已完成归属决策。 */
export async function upsertIdentity(
  userId: string,
  provider: string,
  subjectId: string,
  unionId?: string | null,
  metadata?: ExternalIdentityMetadata,
  client: IdentityStore = prisma,
  identityNamespace?: string
) {
  const namespace = resolveIdentityNamespace(provider, identityNamespace);
  return client.externalIdentity.upsert({
    where: {
      provider_identityNamespace_subjectId: {
        provider,
        identityNamespace: namespace,
        subjectId,
      },
    },
    update: {
      userId,
      ...(unionId !== undefined && unionId !== null ? { unionId } : {}),
      ...(metadata !== undefined && metadata !== null ? { metadata } : {}),
    },
    create: {
      userId,
      provider,
      identityNamespace: namespace,
      subjectId,
      unionId: unionId ?? null,
      metadata: metadata ?? undefined,
    },
  });
}

export async function removeIdentities(userId: string, providerPrefix?: string) {
  const result = await prisma.externalIdentity.deleteMany({
    where: {
      userId,
      ...(providerPrefix ? { provider: { startsWith: providerPrefix } } : {}),
    },
  });
  return result.count;
}
