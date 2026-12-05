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
  const { collectAdminStatsSnapshot } = await import("../src/lib/admin-stats");
  const { buildAdminStatsData } = await import("../src/lib/admin-stats-data");
  const prisma = (await import("../src/lib/prisma")).default;
  const admin = {
    id: "smoke-admin",
    email: "smoke@local",
    name: "Smoke Owner",
    role: "owner",
  } as unknown as Parameters<typeof buildAdminStatsData>[0];

  const snapshot = await collectAdminStatsSnapshot();
  const stats = buildAdminStatsData(admin, snapshot);
  const indexRows = await prisma.$queryRaw<{ indexname: string }[]>`
    SELECT indexname FROM pg_indexes
    WHERE tablename = 'ContactMessage' AND indexname = 'ContactMessage_createdAt_idx'
  `;

  console.log(
    JSON.stringify(
      {
        generatedAt: stats.generatedAt,
        users: stats.totalUsers,
        messages: stats.totalMessages,
        distributions: stats.distributions?.map((item) => ({
          key: item.key,
          total: item.total,
          items: item.items.length,
        })),
        activity: stats.activity
          ? {
              start: stats.activity.start,
              end: stats.activity.end,
              days: stats.activity.days.length,
              metrics: stats.activity.metrics.map((metric) => ({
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
