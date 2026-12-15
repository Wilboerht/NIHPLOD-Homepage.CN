export const WECHAT_IDENTITY_PROVIDERS = [
  "wechat_open",
  "wechat_mp",
  "wechat_miniprogram",
] as const;

export type WechatIdentityProvider = (typeof WECHAT_IDENTITY_PROVIDERS)[number];

export function isWechatIdentityProvider(provider: string): provider is WechatIdentityProvider {
  return (WECHAT_IDENTITY_PROVIDERS as readonly string[]).includes(provider);
}

export interface IdentityCoverageInput {
  provider: string;
  identityNamespace: string;
  unionId: string | null;
}

export interface IdentityCoverageStat {
  provider: string;
  identityNamespace: string;
  total: number;
  missingUnionId: number;
}

export function summarizeWechatIdentityCoverage(
  rows: IdentityCoverageInput[]
): IdentityCoverageStat[] {
  const stats = new Map<string, IdentityCoverageStat>();
  for (const row of rows) {
    if (!isWechatIdentityProvider(row.provider)) continue;
    const key = `${row.provider}\u0000${row.identityNamespace}`;
    let stat = stats.get(key);
    if (!stat) {
      stat = {
        provider: row.provider,
        identityNamespace: row.identityNamespace,
        total: 0,
        missingUnionId: 0,
      };
      stats.set(key, stat);
    }
    stat.total += 1;
    if (!row.unionId) stat.missingUnionId += 1;
  }
  return [...stats.values()].sort((a, b) =>
    a.provider === b.provider
      ? a.identityNamespace.localeCompare(b.identityNamespace)
      : a.provider.localeCompare(b.provider)
  );
}

export interface UserWechatIdentitySnapshot {
  id: string;
  wechatUnionId: string | null;
  externalIdentities: Array<{ provider: string; unionId: string | null }>;
}

export type UnionIdConflictReason = "multiple_identity_union_ids" | "legacy_mismatch";

export interface UnionIdConflictCase {
  userId: string;
  wechatUnionId: string | null;
  identityUnionIds: string[];
  reasons: UnionIdConflictReason[];
}

export interface UnionIdLegacyMissingCase {
  userId: string;
  identityUnionIds: string[];
}

export interface UnionIdBackfillCandidate {
  userId: string;
  unionId: string;
}

export interface UnionIdUnresolvableCase {
  userId: string;
  identityCount: number;
}

export interface WechatUnionIdAuditResult {
  conflicts: UnionIdConflictCase[];
  legacyMissing: UnionIdLegacyMissingCase[];
  backfillCandidates: UnionIdBackfillCandidate[];
  unresolvable: UnionIdUnresolvableCase[];
}

export function auditUserWechatUnionIds(
  users: UserWechatIdentitySnapshot[]
): WechatUnionIdAuditResult {
  const result: WechatUnionIdAuditResult = {
    conflicts: [],
    legacyMissing: [],
    backfillCandidates: [],
    unresolvable: [],
  };
  for (const user of users) {
    const identities = user.externalIdentities.filter((identity) =>
      isWechatIdentityProvider(identity.provider)
    );
    if (identities.length === 0) continue;
    const identityUnionIds = [
      ...new Set(
        identities
          .map((identity) => identity.unionId)
          .filter((value): value is string => Boolean(value))
      ),
    ];
    const reasons: UnionIdConflictReason[] = [];
    if (identityUnionIds.length > 1) reasons.push("multiple_identity_union_ids");
    if (user.wechatUnionId && identityUnionIds.some((unionId) => unionId !== user.wechatUnionId)) {
      reasons.push("legacy_mismatch");
    }
    if (reasons.length > 0) {
      result.conflicts.push({
        userId: user.id,
        wechatUnionId: user.wechatUnionId,
        identityUnionIds,
        reasons,
      });
    }
    if (!user.wechatUnionId) {
      if (identityUnionIds.length > 0) {
        result.legacyMissing.push({ userId: user.id, identityUnionIds });
        if (identityUnionIds.length === 1) {
          result.backfillCandidates.push({
            userId: user.id,
            unionId: identityUnionIds[0],
          });
        }
      } else {
        result.unresolvable.push({
          userId: user.id,
          identityCount: identities.length,
        });
      }
    }
  }
  return result;
}
