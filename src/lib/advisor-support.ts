import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { resolveMiniprogramClientIds } from "@/lib/miniprogram-clients";
import { serializeSupportChatAttachments } from "@/lib/support-chat-attachments";
import type { UserOrOAuthAuthOptions } from "@/lib/auth";

export const ADVISOR_CHANNEL = "ADVISOR";
// ADVANCED 为历史等级值（等价 GOLD），保留访问权限避免历史账号被拒
export const ADVISOR_MEMBER_LEVELS = new Set(["SILVER", "GOLD", "DIAMOND", "ADVANCED"]);

/**
 * 顾问接口统一鉴权选项：
 * - 必须完成主站隐私政策/条款同意
 * - Bearer 通道要求 membership scope，且仅限已知小程序 client（H5 走 Cookie 不受限）
 */
export function advisorAuthOptions(): UserOrOAuthAuthOptions {
  return {
    requireLegalConsent: true,
    requiredOAuthScope: "membership",
    allowedOAuthClientIds: resolveMiniprogramClientIds(),
  };
}

export const SUPPORT_STATUS = {
  AI_ACTIVE: "AI_ACTIVE",
  HUMAN_REQUESTED: "HUMAN_REQUESTED",
  HUMAN_ACTIVE: "HUMAN_ACTIVE",
  CLOSED: "CLOSED",
} as const;

export const SUPPORT_SENDER = {
  USER: "USER",
  AI: "AI",
  ADMIN: "ADMIN",
  SYSTEM: "SYSTEM",
} as const;

export type SupportStatus = (typeof SUPPORT_STATUS)[keyof typeof SUPPORT_STATUS];
export type SupportSender = (typeof SUPPORT_SENDER)[keyof typeof SUPPORT_SENDER];

export const ADVISOR_WELCOME =
  "您好，我是您的专属护肤顾问。可以告诉我您的肤质、当前诉求，或直接问我护肤和产品搭配问题。";

export const ADVISOR_HANDOFF_MESSAGE = "已为您转接人工顾问，请稍候。AI 顾问已暂停回复。";

export const ADVISOR_IMAGE_QUOTA_HANDOFF_MESSAGE =
  "今日 AI 看图额度已用完，已为您转接人工顾问，请稍候。";

const PROFILE_KEY_RE = /^[\w\u4e00-\u9fff（）()·-]{1,20}$/u;
const STAGE_DATE_KEYS = new Set(["阶段开始", "随访时间"]);
const MAX_PROFILE_PATCH_ENTRIES = 32;

export function hasAdvisorAccess(membershipLevel?: string | null): boolean {
  return ADVISOR_MEMBER_LEVELS.has(membershipLevel ?? "");
}

export function isActiveSupportStatus(status: string): boolean {
  return (
    status === SUPPORT_STATUS.AI_ACTIVE ||
    status === SUPPORT_STATUS.HUMAN_REQUESTED ||
    status === SUPPORT_STATUS.HUMAN_ACTIVE
  );
}

export function normalizeProfileValue(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value)
    .replace(/[【】[\]档案:：]/g, "")
    .replace(/[\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
  return text || null;
}

export function sanitizeProfilePatch(input: unknown): Record<string, string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const result: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(input as Record<string, unknown>)) {
    if (Object.keys(result).length >= MAX_PROFILE_PATCH_ENTRIES) break;
    const key = rawKey.trim();
    if (!PROFILE_KEY_RE.test(key) || key.startsWith("__")) continue;
    const value = normalizeProfileValue(rawValue);
    if (!value) continue;
    if (STAGE_DATE_KEYS.has(key) && !/^\d{4}-\d{2}-\d{2}$/.test(value)) continue;
    result[key] = value;
  }
  return result;
}

export function readProfileData(
  value: Prisma.JsonValue | null | undefined
): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!PROFILE_KEY_RE.test(key) || key.startsWith("__")) continue;
    const normalized = normalizeProfileValue(raw);
    if (normalized) result[key] = normalized;
  }
  return result;
}

export function mergeProfileData(
  current: Prisma.JsonValue | null | undefined,
  patch: Record<string, string>
): Record<string, string> {
  return { ...readProfileData(current), ...patch };
}

export function profileJson(data: Record<string, string>): Prisma.InputJsonValue {
  return data as Prisma.InputJsonObject;
}

export function isProfileSensitiveKey(key: string): boolean {
  return /过敏|孕期|哺乳|医美|用药|病史|月经|生理期|备孕/.test(key);
}

export async function loadAdvisorMember(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      nickname: true,
      avatar: true,
      status: true,
      membershipLevel: true,
    },
  });
}

export function serializeSupportMessage(message: {
  id: string;
  senderType: string;
  adminId: string | null;
  clientMessageId: string | null;
  content: string;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
}) {
  return {
    id: message.id,
    senderType: message.senderType,
    clientMessageId: message.clientMessageId,
    content: message.content,
    metadata: message.metadata ?? null,
    attachments: serializeSupportChatAttachments(message.metadata),
    createdAt: message.createdAt.toISOString(),
  };
}

export function isSupportReportId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9A-Za-z-]{8,128}$/.test(value);
}

export function isAdvisorHandoffRequest(text: string): boolean {
  return /转人工|人工客服|真人客服|找人工|转接人工/.test(text);
}

export async function getOrCreateAdvisorConversation(userId: string) {
  const existing = await prisma.supportConversation.findUnique({
    where: { userId_channel: { userId, channel: ADVISOR_CHANNEL } },
  });
  if (existing) return existing;

  try {
    return await prisma.supportConversation.create({
      data: {
        userId,
        channel: ADVISOR_CHANNEL,
        status: SUPPORT_STATUS.AI_ACTIVE,
        messages: {
          create: {
            senderType: SUPPORT_SENDER.SYSTEM,
            content: ADVISOR_WELCOME,
          },
        },
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const raced = await prisma.supportConversation.findUnique({
        where: { userId_channel: { userId, channel: ADVISOR_CHANNEL } },
      });
      if (raced) return raced;
    }
    throw error;
  }
}

export async function listRecentMessages(conversationId: string, limit = 50) {
  const safeLimit = Math.min(100, Math.max(1, limit));
  const rows = await prisma.supportMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: "desc" },
    take: safeLimit,
  });
  return rows.reverse();
}

/**
 * 消息分页（ascending 返回 + 向前游标）。
 * beforeId：加载该消息之前（更早）的一页；nextCursor 为返回页最旧一条 id。
 */
export async function listMessagesPage(
  conversationId: string,
  options: { beforeId?: string | null; limit?: number } = {}
) {
  const safeLimit = Math.min(50, Math.max(1, options.limit ?? 30));
  let cursor: { id: string; createdAt: Date } | null = null;
  if (options.beforeId) {
    cursor = await prisma.supportMessage.findFirst({
      where: { id: options.beforeId, conversationId },
      select: { id: true, createdAt: true },
    });
  }
  const where: Prisma.SupportMessageWhereInput = {
    conversationId,
    ...(cursor
      ? {
          OR: [
            { createdAt: { lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: { lt: cursor.id } },
          ],
        }
      : {}),
  };
  const rows = await prisma.supportMessage.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: safeLimit + 1,
  });
  const hasMore = rows.length > safeLimit;
  const messages = rows.slice(0, safeLimit).reverse();
  return {
    messages,
    hasMore,
    nextCursor: messages.length ? messages[0].id : null,
  };
}

export async function buildAdvisorHistory(conversationId: string) {
  const rows = await prisma.supportMessage.findMany({
    where: {
      conversationId,
      // 人工接待内容也要进入上下文，避免“恢复 AI 后失忆”重复提问
      senderType: { in: [SUPPORT_SENDER.USER, SUPPORT_SENDER.AI, SUPPORT_SENDER.ADMIN] },
    },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { senderType: true, content: true },
  });
  return rows.reverse().map((row) => ({
    role: row.senderType === SUPPORT_SENDER.USER ? ("user" as const) : ("assistant" as const),
    content: row.senderType === SUPPORT_SENDER.ADMIN ? `【人工顾问】${row.content}` : row.content,
  }));
}

export async function markConversationReadForUser(conversationId: string) {
  await prisma.$transaction([
    prisma.supportConversation.updateMany({
      where: { id: conversationId, userUnreadCount: { gt: 0 } },
      data: { userUnreadCount: 0 },
    }),
    prisma.supportMessage.updateMany({
      where: { conversationId, senderType: SUPPORT_SENDER.ADMIN, readByUserAt: null },
      data: { readByUserAt: new Date() },
    }),
  ]);
}

export async function markConversationReadForAdmin(conversationId: string) {
  await prisma.$transaction([
    prisma.supportConversation.updateMany({
      where: { id: conversationId, adminUnreadCount: { gt: 0 } },
      data: { adminUnreadCount: 0 },
    }),
    prisma.supportMessage.updateMany({
      where: { conversationId, senderType: SUPPORT_SENDER.USER, readByAdminAt: null },
      data: { readByAdminAt: new Date() },
    }),
  ]);
}
