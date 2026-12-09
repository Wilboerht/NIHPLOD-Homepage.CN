import { prisma } from "@/lib/prisma";
import { ADVISOR_CHANNEL } from "@/lib/advisor-support";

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
 */
export async function cleanupExpiredAdvisorData(options: {
  now?: Date;
  dryRun?: boolean;
} = {}) {
  const cutoffs = advisorRetentionCutoffs(options.now);
  if (options.dryRun) {
    const [conversations, profiles] = await Promise.all([
      prisma.supportConversation.count({
        where: { channel: ADVISOR_CHANNEL, lastMessageAt: { lt: cutoffs.chatCutoff } },
      }),
      prisma.advisorProfile.count({
        where: { updatedAt: { lt: cutoffs.profileCutoff } },
      }),
    ]);
    return { ...cutoffs, conversations, profiles, dryRun: true };
  }

  const [conversationResult, profileResult] = await Promise.all([
    prisma.supportConversation.deleteMany({
      where: { channel: ADVISOR_CHANNEL, lastMessageAt: { lt: cutoffs.chatCutoff } },
    }),
    prisma.advisorProfile.deleteMany({
      where: { updatedAt: { lt: cutoffs.profileCutoff } },
    }),
  ]);

  return {
    ...cutoffs,
    conversations: conversationResult.count,
    profiles: profileResult.count,
    dryRun: false,
  };
}
