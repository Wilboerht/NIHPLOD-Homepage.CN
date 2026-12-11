import { prisma } from "@/lib/prisma";
import { ADVISOR_CHANNEL } from "@/lib/advisor-support";
import { deleteSupportChatAttachmentsForConversations } from "@/lib/support-chat-media";

const DAY_MS = 24 * 60 * 60 * 1000;

function envPositiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function advisorRetentionCutoffs(now = new Date()) {
  const chatDays = envPositiveInt("ADVISOR_CHAT_RETENTION_DAYS", 90);
  const profileDays = envPositiveInt("ADVISOR_PROFILE_RETENTION_DAYS", 365);
  return {
    chatDays,
    profileDays,
    chatCutoff: new Date(now.getTime() - chatDays * DAY_MS),
    profileCutoff: new Date(now.getTime() - profileDays * DAY_MS),
  };
}

/**
 * 按既定隐私期限清理顾问会话与画像。
 * 同意凭证不随画像清理删除，保留以证明历史处理合法性。
 *
 * 会话内含图片附件：必须先删除文件，再删除会话（消息/附件行级联），
 * 避免 90 天后只删数据库、图片仍留在私有存储。
 */
export async function cleanupExpiredAdvisorData(
  options: {
    now?: Date;
    dryRun?: boolean;
  } = {}
) {
  const cutoffs = advisorRetentionCutoffs(options.now);
  const expiredWhere = {
    channel: ADVISOR_CHANNEL,
    lastMessageAt: { lt: cutoffs.chatCutoff },
  };

  if (options.dryRun) {
    const [conversations, profiles] = await Promise.all([
      prisma.supportConversation.count({ where: expiredWhere }),
      prisma.advisorProfile.count({
        where: { updatedAt: { lt: cutoffs.profileCutoff } },
      }),
    ]);
    return {
      ...cutoffs,
      conversations,
      profiles,
      attachments: { scanned: 0, deleted: 0, failed: 0 },
      dryRun: true,
    };
  }

  const expiredConversations = await prisma.supportConversation.findMany({
    where: expiredWhere,
    select: { id: true },
  });
  const attachments = await deleteSupportChatAttachmentsForConversations(
    expiredConversations.map((row) => row.id)
  );

  const [conversationResult, profileResult] = await Promise.all([
    prisma.supportConversation.deleteMany({ where: expiredWhere }),
    prisma.advisorProfile.deleteMany({
      where: { updatedAt: { lt: cutoffs.profileCutoff } },
    }),
  ]);

  return {
    ...cutoffs,
    conversations: conversationResult.count,
    profiles: profileResult.count,
    attachments,
    dryRun: false,
  };
}
