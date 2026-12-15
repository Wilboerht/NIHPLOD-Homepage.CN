import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const [{ prisma }, auditModule, { maskIdentifier }] = await Promise.all([
    import("@/lib/prisma"),
    import("@/lib/wechat-unionid-audit"),
    import("@/lib/mask-phone"),
  ]);
  const { WECHAT_IDENTITY_PROVIDERS, auditUserWechatUnionIds } = auditModule;

  try {
    const providers = [...WECHAT_IDENTITY_PROVIDERS];
    const userRows = await prisma.user.findMany({
      where: {
        wechatUnionId: null,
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
    });

    const audit = auditUserWechatUnionIds(userRows);
    let updated = 0;
    let skipped = 0;
    if (apply) {
      for (const candidate of audit.backfillCandidates) {
        const result = await prisma.user.updateMany({
          where: { id: candidate.userId, wechatUnionId: null },
          data: { wechatUnionId: candidate.unionId },
        });
        if (result.count > 0) updated += result.count;
        else skipped += 1;
      }
    }

    console.log(
      JSON.stringify(
        {
          mode: apply ? "apply" : "dry-run",
          scannedUsers: userRows.length,
          backfillCandidates: audit.backfillCandidates.length,
          updated,
          skipped,
          conflicts: audit.conflicts.length,
          unresolvable: audit.unresolvable.length,
          sampleCandidates: audit.backfillCandidates.slice(0, 20).map((item) => ({
            userId: item.userId,
            unionId: maskIdentifier(item.unionId),
          })),
          note:
            audit.unresolvable.length > 0
              ? "旧列与身份行均为空的账号无法离线回填，需用户所属小程序绑定开放平台后重新登录。"
              : undefined,
        },
        null,
        2
      )
    );
    if (!apply && audit.backfillCandidates.length > 0) {
      console.error(
        `dry-run：发现 ${audit.backfillCandidates.length} 个可回填账号，使用 --apply 执行写入`
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error("UnionID 回填失败：", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
