/**
 * 存量产品回填：开放给护肤顾问 AI
 *
 * 口径：只开放「主站已发布 + 分类可见 + 测肤子站已上架（active=true）」的产品；
 * 其余保持关闭，由运营在产品管理中逐个确认。
 *
 * 用法：
 *   npx tsx scripts/backfill-advisor-ai-enabled.ts            # dry-run
 *   npx tsx scripts/backfill-advisor-ai-enabled.ts --apply    # 写库
 *   npx tsx scripts/backfill-advisor-ai-enabled.ts --production --apply
 *
 * 说明：
 * - 默认只加载本地环境；--production 时优先加载生产环境文件。
 * - 只读调用子站内部 product-snapshot 接口，不修改子站数据。
 */
import dotenv from "dotenv";

const useProductionEnv = process.argv.includes("--production");
const apply = process.argv.includes("--apply");

if (useProductionEnv) {
  dotenv.config({ path: ".env.production.local" });
  dotenv.config({ path: ".env.production" });
}
dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

const SNAPSHOT_PATH = "/api/internal/admin/product-snapshot";
const SNAPSHOT_TIMEOUT_MS = 20_000;
// 与顾问方案品类白名单保持一致：礼盒属于组合商品，不默认进入 AI 推荐上下文。
const EXCLUDED_AI_CATEGORIES = new Set(["礼盒套装"]);

interface SubsiteProduct {
  sourceProductId?: string | null;
  name?: string;
  active?: boolean;
}

interface SubsiteSnapshot {
  success?: boolean;
  data?: {
    products?: SubsiteProduct[];
    generatedAt?: string;
  };
}

async function main(): Promise<void> {
  const [{ prisma }, { advisorRequest }] = await Promise.all([
    import("../src/lib/prisma"),
    import("../src/lib/advisor-internal"),
  ]);

  try {
    const mainProducts = await prisma.product.findMany({
      where: { published: true, category: { visible: true } },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        slug: true,
        advisorAiEnabled: true,
        category: { select: { name: true, visible: true } },
      },
    });

    const result = await advisorRequest<SubsiteSnapshot>(SNAPSHOT_PATH, {
      timeoutMs: SNAPSHOT_TIMEOUT_MS,
    });
    if (!result.ok) {
      throw new Error(`子站产品快照获取失败：${result.code} ${result.message}`);
    }
    const snapshot = result.data?.data;
    if (!snapshot || !Array.isArray(snapshot.products)) {
      throw new Error("子站产品快照返回结构异常");
    }

    const subsiteById = new Map<string, SubsiteProduct>();
    const subsiteByName = new Map<string, SubsiteProduct>();
    for (const product of snapshot.products) {
      if (product.sourceProductId) subsiteById.set(product.sourceProductId, product);
      if (product.name) subsiteByName.set(product.name, product);
    }

    const toEnable: Array<{ id: string; name: string; category: string }> = [];
    const skipped: Array<{ name: string; reason: string }> = [];

    for (const product of mainProducts) {
      if (EXCLUDED_AI_CATEGORIES.has(product.category.name)) {
        skipped.push({ name: product.name, reason: "礼盒/非护肤流程品类，默认不开放" });
        continue;
      }
      const subsite = subsiteById.get(product.id) ?? subsiteByName.get(product.name);
      if (!subsite) {
        skipped.push({ name: product.name, reason: "子站无对应产品" });
        continue;
      }
      if (subsite.active !== true) {
        skipped.push({ name: product.name, reason: "子站未上架（active=false）" });
        continue;
      }
      if (product.advisorAiEnabled) {
        skipped.push({ name: product.name, reason: "主站已开放" });
        continue;
      }
      toEnable.push({
        id: product.id,
        name: product.name,
        category: product.category.name,
      });
    }

    console.log(
      JSON.stringify(
        {
          mode: apply ? "apply" : "dry-run",
          environment: useProductionEnv ? "production" : "local",
          mainPublishedProducts: mainProducts.length,
          subsiteProducts: snapshot.products.length,
          toEnable: toEnable.length,
          skipped: skipped.length,
          plan: toEnable,
          skippedDetail: skipped,
        },
        null,
        2
      )
    );

    if (!apply || toEnable.length === 0) return;

    const updated = await prisma.product.updateMany({
      where: { id: { in: toEnable.map((item) => item.id) } },
      data: { advisorAiEnabled: true },
    });
    console.log(`已开放 ${updated.count} 个产品给护肤顾问 AI。`);
    console.log("请继续执行产品同步，让子站收到 advisorAiEnabled 字段：");
    console.log("  npx tsx scripts/push-advisor-products.ts");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(
    "[backfill-advisor-ai-enabled] 执行失败：",
    error instanceof Error ? error.message : error
  );
  process.exitCode = 1;
});
