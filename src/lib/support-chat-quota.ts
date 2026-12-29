/**
 * 客服会话图片额度：轻量模块，仅依赖 prisma，不加载 sharp / OSS。
 * 供高频顾问轮询接口与上传预检使用。
 */
import type { Prisma } from "@/generated/prisma/client";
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

/** 客服代发图片每日上限（按客服 + 用户维度，默认 200），与用户额度隔离。 */
export function supportChatAdminImageDailyLimit(): number {
  return envPositiveInt("ADVISOR_CHAT_ADMIN_IMAGE_DAILY_LIMIT", 200);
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

export function supportChatTextDailyLimit(): number {
  return envPositiveInt("ADVISOR_CHAT_TEXT_DAILY_LIMIT", 300);
}

export function supportChatMaxMessagesPerConversation(): number {
  return envPositiveInt("ADVISOR_CHAT_MAX_MESSAGES", 5000);
}

export function supportChatImageTotalCountLimit(): number {
  return envPositiveInt("ADVISOR_CHAT_IMAGE_TOTAL_COUNT", 500);
}

export function supportChatImageTotalBytesLimit(): number {
  return envPositiveInt("ADVISOR_CHAT_IMAGE_TOTAL_BYTES", 500 * 1024 * 1024);
}

export class SupportChatLimitError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SupportChatLimitError";
    this.code = code;
  }
}

/**
 * 同一用户的容量检查串行化，避免并发上传/发送同时通过“count → create”。
 * 锁随事务结束自动释放。
 */
export async function withSupportChatUserLock<T>(
  userId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`support-chat:${userId}`}, 0))`;
    // 只读状态校验，不在此处对 User 加行锁：避免与账号注销事务、AI 会话锁
    // 形成 User ↔ SupportConversation 的反向锁序死锁。
    const users = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT status FROM "User" WHERE id = ${userId}
    `;
    if (!users[0] || users[0].status !== "ACTIVE") {
      throw new SupportChatLimitError("ACCOUNT_UNAVAILABLE", "当前账号不可用，请联系客服");
    }
    return fn(tx);
  });
}

export async function assertSupportChatMessageAllowedTx(
  tx: Prisma.TransactionClient,
  input: {
    conversationId: string;
    now?: Date;
  }
): Promise<void> {
  const now = input.now ?? new Date();
  const maxMessages = supportChatMaxMessagesPerConversation();
  if (maxMessages > 0) {
    const total = await tx.supportMessage.count({
      where: { conversationId: input.conversationId },
    });
    if (total >= maxMessages) {
      throw new SupportChatLimitError(
        "CHAT_CONVERSATION_LIMIT",
        "本次咨询消息数量已达上限，请联系人工顾问继续处理"
      );
    }
  }

  const dailyLimit = supportChatTextDailyLimit();
  if (dailyLimit > 0) {
    const { start, end } = chinaDayBounds(now);
    const today = await tx.supportMessage.count({
      where: {
        conversationId: input.conversationId,
        senderType: "USER",
        createdAt: { gte: start, lt: end },
      },
    });
    if (today >= dailyLimit) {
      throw new SupportChatLimitError(
        "CHAT_DAILY_LIMIT",
        "今日咨询消息次数已达上限，请联系人工顾问继续处理"
      );
    }
  }
}

export async function assertSupportChatImageUploadAllowedTx(
  tx: Prisma.TransactionClient,
  input: {
    userId: string;
    now?: Date;
    uploaderAdminId?: string | null;
  }
): Promise<void> {
  const now = input.now ?? new Date();
  const { start, end } = chinaDayBounds(now);

  if (input.uploaderAdminId) {
    // 客服代发图片独立限额，不占用用户总配额/总量额度
    const adminUploadedToday = await tx.supportChatAttachment.count({
      where: {
        userId: input.userId,
        uploadedByAdminId: input.uploaderAdminId,
        createdAt: { gte: start, lt: end },
      },
    });
    if (adminUploadedToday >= supportChatAdminImageDailyLimit()) {
      throw new SupportChatLimitError(
        "CHAT_IMAGE_DAILY_LIMIT",
        "今日代发图片次数过多，请明天再试"
      );
    }
    return;
  }

  const uploadedToday = await tx.supportChatAttachment.count({
    where: {
      userId: input.userId,
      uploadedByAdminId: null,
      createdAt: { gte: start, lt: end },
    },
  });
  if (uploadedToday >= supportChatImageAbuseDailyLimit()) {
    throw new SupportChatLimitError(
      "CHAT_IMAGE_DAILY_LIMIT",
      "今日图片发送次数过多，请明天再试"
    );
  }

  const totalCount = await tx.supportChatAttachment.count({
    where: { userId: input.userId, uploadedByAdminId: null },
  });
  if (totalCount >= supportChatImageTotalCountLimit()) {
    throw new SupportChatLimitError(
      "CHAT_IMAGE_TOTAL_COUNT_LIMIT",
      "图片存储数量已达上限，请等待旧图片按保留期清理"
    );
  }

  const totalBytes = await tx.supportChatAttachment.aggregate({
    where: { userId: input.userId, uploadedByAdminId: null },
    _sum: { sizeBytes: true },
  });
  if ((totalBytes._sum.sizeBytes ?? 0) >= supportChatImageTotalBytesLimit()) {
    throw new SupportChatLimitError(
      "CHAT_IMAGE_TOTAL_BYTES_LIMIT",
      "图片存储空间已达上限，请等待旧图片按保留期清理"
    );
  }
}
