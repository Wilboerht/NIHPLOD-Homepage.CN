/**
 * 客服会话图片额度：轻量模块，仅依赖 prisma，不加载 sharp / OSS。
 * 供高频顾问轮询接口与上传预检使用。
 */
import { prisma } from "@/lib/prisma";

function envPositiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/** AI 看图每日额度（产品限额，默认 5）。 */
export function supportChatAiImageDailyLimit(): number {
  return envPositiveInt("ADVISOR_AI_IMAGE_DAILY_LIMIT", 5);
}

/** 图片防滥用日上限（非产品额度，默认 100）。 */
export function supportChatImageAbuseDailyLimit(): number {
  return envPositiveInt("ADVISOR_CHAT_IMAGE_ABUSE_DAILY_LIMIT", 100);
}

/** 中国时区（Asia/Shanghai）自然日区间，用于每日额度统计。 */
export function chinaDayBounds(now = new Date()): { start: Date; end: Date } {
  const offsetMs = 8 * 60 * 60 * 1000;
  const local = new Date(now.getTime() + offsetMs);
  const startUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  const start = new Date(startUtc - offsetMs);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

export interface SupportChatImageQuota {
  limit: number;
  used: number;
  remaining: number;
  resetAt: string;
}

/**
 * AI 看图额度：只统计“已成功交给 AI 视觉模型处理”的图片，
 * 按 aiProcessedAt 归属自然日，避免跨午夜/重试/账号合并导致漏计。
 */
export async function getSupportChatImageQuota(
  userId: string,
  now = new Date()
): Promise<SupportChatImageQuota> {
  const limit = supportChatAiImageDailyLimit();
  const { start, end } = chinaDayBounds(now);
  const used = await prisma.supportChatAttachment.count({
    where: {
      userId,
      aiProcessed: true,
      aiProcessedAt: { gte: start, lt: end },
    },
  });
  return {
    limit,
    used,
    remaining: Math.max(0, limit - used),
    resetAt: end.toISOString(),
  };
}

/** 上传接口预检：防滥用日上限（仅统计用户上传；客服代发不占用户额度）。 */
export async function countSupportChatImagesUploadedToday(
  userId: string,
  now = new Date()
): Promise<number> {
  const { start, end } = chinaDayBounds(now);
  return prisma.supportChatAttachment.count({
    where: {
      userId,
      uploadedByAdminId: null,
      createdAt: { gte: start, lt: end },
    },
  });
}
