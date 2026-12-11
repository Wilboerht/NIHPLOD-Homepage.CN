import { prisma } from "@/lib/prisma";
import { ADVISOR_CHANNEL } from "@/lib/advisor-support";
import { purgeExpiredAdvisorConversations } from "@/lib/support-chat-cleanup";

const DAY_MS = 24 * 60 * 60 * 1000;
const CONVERSATION_BATCH = 200;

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
 * 按既定隐私期限清理顾问会话、画像与 AI 同意记录。
 *
 * 会话附件先删 DB 行并生成 MediaDeletionTask，文件由 media-deletion cron
 * 异步删除；避免“文件删了但会话还在”的竞态。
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
    const [conversations, profiles, aiConsents] = await Promise.all([
      prisma.supportConversation.count({ where: expiredWhere }),
      prisma.advisorProfile.count({
        where: { updatedAt: { lt: cutoffs.profileCutoff } },
      }),
      prisma.advisorAiConsent.count({
        where: { updatedAt: { lt: cutoffs.profileCutoff } },
      }),
    ]);
    return {
      ...cutoffs,
      conversations,
      profiles,
      aiConsents,
      attachments: { scanned: 0, deleted: 0, queued: 0, failed: 0 },
      dryRun: true,
    };
  }

  let conversations = 0;
  let attachmentScanned = 0;
  let queued = 0;
  let failed = 0;

  // 按批清理，避免一次加载全部过期会话导致 cron 超时。
  for (let batch = 0; batch < 100; batch += 1) {
    const result = await purgeExpiredAdvisorConversations({
      cutoff: cutoffs.chatCutoff,
      limit: CONVERSATION_BATCH,
    });
    conversations += result.conversations;
    attachmentScanned += result.scanned;
    queued += result.queued;
    failed += result.failed;
    if (result.conversations < CONVERSATION_BATCH) break;
  }

  const [profiles, aiConsents] = await Promise.all([
    prisma.advisorProfile.deleteMany({
      where: { updatedAt: { lt: cutoffs.profileCutoff } },
    }),
    prisma.advisorAiConsent.deleteMany({
      where: { updatedAt: { lt: cutoffs.profileCutoff } },
    }),
  ]);

  return {
    ...cutoffs,
    conversations,
    profiles: profiles.count,
    aiConsents: aiConsents.count,
    attachments: {
      scanned: attachmentScanned,
      deleted: queued,
      queued,
      failed,
    },
    dryRun: false,
  };
}
