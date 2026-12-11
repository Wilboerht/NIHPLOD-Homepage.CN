/**
 * 一次性对账：重算客服会话未读数，修复历史遗留的 adminUnreadCount / userUnreadCount。
 *
 * 用法：npx tsx scripts/reconcile-support-unread.ts
 */
import { prisma } from "@/lib/prisma";

async function main() {
  const count = await prisma.$executeRawUnsafe(`
    UPDATE "SupportConversation" c
    SET
      "adminUnreadCount" = COALESCE((
        SELECT COUNT(*)::int
        FROM "SupportMessage" m
        WHERE m."conversationId" = c.id
          AND m."senderType" = 'USER'
          AND m."readByAdminAt" IS NULL
      ), 0),
      "userUnreadCount" = COALESCE((
        SELECT COUNT(*)::int
        FROM "SupportMessage" m
        WHERE m."conversationId" = c.id
          AND m."senderType" = 'ADMIN'
          AND m."readByUserAt" IS NULL
      ), 0)
  `);
  console.log(`[SupportUnread] 已重算 ${count} 个会话的未读数`);
}

main()
  .catch((error) => {
    console.error("[SupportUnread] 对账失败:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
