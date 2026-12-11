/**
 * 将历史遗留的非钻石卡人工请求恢复到 AI 顾问。
 *
 * 背景：2026-12 起人工专属护肤顾问仅限 DIAMOND；SILVER/GOLD/ADVANCED 只提供 AI。
 * 默认只处理 HUMAN_REQUESTED，不强制打断已在进行中的 HUMAN_ACTIVE 会话。
 *
 * 用法：
 *   npx tsx scripts/downgrade-non-diamond-human-queue.ts          # dry-run
 *   npx tsx scripts/downgrade-non-diamond-human-queue.ts --apply  # 执行
 *   npx tsx scripts/downgrade-non-diamond-human-queue.ts --apply --include-active
 */
import { prisma } from "@/lib/prisma";
import {
  ADVISOR_CHANNEL,
  SUPPORT_SENDER,
  SUPPORT_STATUS,
  type SupportStatus,
} from "@/lib/advisor-support";
import { transitionSupportConversation } from "@/lib/support-conversation-state";

const apply = process.argv.includes("--apply");
const includeActive = process.argv.includes("--include-active");
const SYSTEM_MESSAGE =
  "人工专属护肤顾问为钻石卡权益，当前等级仅提供 AI 顾问；已为您恢复 AI 顾问服务。";

async function main() {
  const statuses = includeActive
    ? [SUPPORT_STATUS.HUMAN_REQUESTED, SUPPORT_STATUS.HUMAN_ACTIVE]
    : [SUPPORT_STATUS.HUMAN_REQUESTED];

  const rows = await prisma.supportConversation.findMany({
    where: {
      channel: ADVISOR_CHANNEL,
      status: { in: statuses },
      user: { membershipLevel: { not: "DIAMOND" } },
    },
    orderBy: { lastMessageAt: "asc" },
    select: {
      id: true,
      userId: true,
      status: true,
      stateVersion: true,
      user: { select: { membershipLevel: true } },
    },
  });

  console.log(
    `[SupportDowngrade] ${apply ? "APPLY" : "DRY-RUN"}：待处理 ${rows.length} 个非钻石卡人工会话`
  );

  let converted = 0;
  let skipped = 0;
  for (const row of rows) {
    console.log(
      `- ${row.id} user=${row.userId} level=${row.user.membershipLevel ?? "null"} status=${row.status}`
    );
    if (!apply) continue;

    try {
      await prisma.$transaction(async (tx) => {
        const systemMessage = await tx.supportMessage.create({
          data: {
            conversationId: row.id,
            senderType: SUPPORT_SENDER.SYSTEM,
            content: SYSTEM_MESSAGE,
          },
        });
        await transitionSupportConversation(tx, {
          conversationId: row.id,
          toStatus: SUPPORT_STATUS.AI_ACTIVE,
          fromStatuses: [row.status as SupportStatus],
          expectedStateVersion: row.stateVersion,
          data: {
            handoffRequestedAt: null,
            closedAt: null,
            assignedAdminId: null,
            assignedAdminAt: null,
            lastMessageAt: systemMessage.createdAt,
            userUnreadCount: { increment: 1 },
            adminUnreadCount: 0,
          },
        });
      });
      converted += 1;
    } catch (error) {
      skipped += 1;
      console.warn(`[SupportDowngrade] 跳过 ${row.id}:`, error);
    }
  }

  console.log(
    `[SupportDowngrade] 完成：转换 ${converted}，跳过 ${skipped}${apply ? "" : "（dry-run 未写入）"}`
  );
}

main()
  .catch((error) => {
    console.error("[SupportDowngrade] 失败:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
