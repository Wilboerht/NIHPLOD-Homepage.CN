import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

async function main(): Promise<void> {
  const [{ prisma }, auditModule, { maskIdentifier }] = await Promise.all([
    import("@/lib/prisma"),
    import("@/lib/wechat-unionid-audit"),
    import("@/lib/mask-phone"),
  ]);
  const { WECHAT_IDENTITY_PROVIDERS, auditUserWechatUnionIds, summarizeWechatIdentityCoverage } =
    auditModule;

  try {
    const providers = [...WECHAT_IDENTITY_PROVIDERS];
    const [identityRows, userRows] = await Promise.all([
      prisma.externalIdentity.findMany({
        where: { provider: { in: providers } },
        select: { provider: true, identityNamespace: true, unionId: true },
      }),
      prisma.user.findMany({
        where: {
          externalIdentities: { some: { provider: { in: providers } } },
        },
        select: {
          id: true,
          wechatUnionId: true,
          externalIdentities: {
            where: { provider: { in: providers } },
            select: { provider: true, unionId: true },
          },
        },
      }),
    ]);

    const namespaces = [
      ...new Set(identityRows.map((row) => row.identityNamespace).filter(Boolean)),
    ];
    const clients =
      namespaces.length > 0
        ? await prisma.oAuthClient.findMany({
            where: { clientId: { in: namespaces } },
            select: { clientId: true, name: true },
          })
        : [];
    const clientNameMap = new Map(clients.map((client) => [client.clientId, client.name]));

    const coverage = summarizeWechatIdentityCoverage(identityRows).map((stat) => ({
      ...stat,
      clientName: stat.identityNamespace
        ? (clientNameMap.get(stat.identityNamespace) ?? null)
        : null,
      missingRate: stat.total > 0 ? Number((stat.missingUnionId / stat.total).toFixed(4)) : 0,
    }));

    const audit = auditUserWechatUnionIds(userRows);
    const hints: string[] = [];
    if (
      coverage.some((item) => item.provider === "wechat_miniprogram" && item.missingUnionId > 0)
    ) {
      hints.push(
        "存在 wechat_miniprogram 身份未获取 UnionID：请确认对应小程序已绑定到微信开放平台账号，用户重新登录后将自动回填。"
      );
    }
    if (audit.conflicts.length > 0) {
      hints.push("存在 UnionID 冲突：请人工核对绑定来源与开放平台账号归属。");
    }

    const limit = 20;
    const report = {
      generatedAt: new Date().toISOString(),
      identityTotal: identityRows.length,
      coverage,
      summary: {
        conflicts: audit.conflicts.length,
        legacyMissing: audit.legacyMissing.length,
        backfillCandidates: audit.backfillCandidates.length,
        unresolvable: audit.unresolvable.length,
      },
      samples: {
        conflicts: audit.conflicts.slice(0, limit).map((item) => ({
          userId: item.userId,
          wechatUnionId: maskIdentifier(item.wechatUnionId),
          identityUnionIds: item.identityUnionIds.map((value) => maskIdentifier(value)),
          reasons: item.reasons,
        })),
        legacyMissing: audit.legacyMissing.slice(0, limit).map((item) => ({
          userId: item.userId,
          identityUnionIds: item.identityUnionIds.map((value) => maskIdentifier(value)),
        })),
        backfillCandidates: audit.backfillCandidates.slice(0, limit).map((item) => ({
          userId: item.userId,
          unionId: maskIdentifier(item.unionId),
        })),
        unresolvable: audit.unresolvable.slice(0, limit).map((item) => ({
          userId: item.userId,
          identityCount: item.identityCount,
        })),
      },
      truncated: {
        conflicts: audit.conflicts.length > limit,
        legacyMissing: audit.legacyMissing.length > limit,
        backfillCandidates: audit.backfillCandidates.length > limit,
        unresolvable: audit.unresolvable.length > limit,
      },
      hints,
    };

    console.log(JSON.stringify(report, null, 2));
    if (audit.conflicts.length > 0 || audit.legacyMissing.length > 0) {
      console.error(
        `发现 ${audit.conflicts.length} 个 UnionID 冲突、${audit.legacyMissing.length} 个旧列为空的账号，请人工核对`
      );
      process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error("UnionID 巡检失败：", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
