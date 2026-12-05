/**
 * 仪表盘只读冒烟脚本
 *
 * 需要已应用 Prisma migrations 的数据库；只执行查询，不写入任何数据。
 * 用法：npx tsx scripts/smoke-admin-dashboard.ts
 */
import path from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });
dotenv.config({ path: path.resolve(process.cwd(), ".env") });

async function main() {
  const { collectAdminBaseSnapshot } = await import("../src/lib/admin-stats-base");
  const { collectAdminInsightsSnapshot } = await import("../src/lib/admin-stats-insights");
  const { collectAdminActivitySnapshot } = await import("../src/lib/admin-stats-activity");
  const { buildAdminActivityData, buildAdminBaseStatsData, buildAdminInsightsData } =
    await import("../src/lib/admin-stats-data");
  const prisma = (await import("../src/lib/prisma")).default;
  const admin = {
    id: "smoke-admin",
    email: "smoke@local",
    name: "Smoke Owner",
    role: "owner",
  } as unknown as Parameters<typeof buildAdminBaseStatsData>[0];

  const startedAt = performance.now();
  const [baseSnapshot, insightsSnapshot, activitySnapshot] = await Promise.all([
    collectAdminBaseSnapshot(),
    collectAdminInsightsSnapshot(),
    collectAdminActivitySnapshot(),
  ]);
  const collectedAt = performance.now();

  const base = buildAdminBaseStatsData(admin, baseSnapshot);
  const insights = buildAdminInsightsData(admin, insightsSnapshot);
  const activity = buildAdminActivityData(admin, activitySnapshot);

  const indexRows = await prisma.$queryRaw<{ indexname: string }[]>`
    SELECT indexname FROM pg_indexes
    WHERE tablename = 'ContactMessage' AND indexname = 'ContactMessage_createdAt_idx'
  `;

  console.log(
    JSON.stringify(
      {
        timingsMs: {
          collect: Math.round(collectedAt - startedAt),
          total: Math.round(performance.now() - startedAt),
        },
        generatedAt: base.generatedAt,
        users: base.totalUsers,
        messages: base.totalMessages,
        distributions: insights.distributions?.map((item) => ({
          key: item.key,
          total: item.total,
          items: item.items.length,
        })),
        activity: activity
          ? {
              start: activity.start,
              end: activity.end,
              days: activity.days.length,
              metrics: activity.metrics.map((metric) => ({
                key: metric.key,
                total: metric.total,
              })),
            }
          : null,
        contactMessageCreatedAtIndex: indexRows.length > 0,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error("[smoke-admin-dashboard] failed", error);
  process.exit(1);
});
