import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { resolveMiniprogramClientIds } from "@/lib/miniprogram-clients";
import {
  readSupportChatAttachmentRefs,
  serializeSupportChatAttachments,
} from "@/lib/support-chat-attachments";
import { serializeAdvisorProductCards } from "@/lib/advisor-product-cards";
import type { UserOrOAuthAuthOptions } from "@/lib/auth";

export const ADVISOR_CHANNEL = "ADVISOR";
// ADVANCED 为历史等级值（等价 GOLD），保留 AI 访问权限避免历史账号被拒
export const ADVISOR_MEMBER_LEVELS = new Set(["SILVER", "GOLD", "DIAMOND", "ADVANCED"]);
// 人工专属护肤顾问仅钻石卡；银卡/金卡只开放 AI 顾问
export const ADVISOR_HUMAN_MEMBER_LEVELS = new Set(["DIAMOND"]);

/**
 * 顾问接口统一鉴权选项：
 * - 必须完成主站隐私政策/条款同意
 * - Bearer 通道要求 membership scope，且仅限已知小程序 client（H5 走 Cookie 不受限）
 */
export function advisorAuthOptions(): UserOrOAuthAuthOptions {
  const extraClients = (process.env.ADVISOR_ALLOWED_OAUTH_CLIENTS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return {
    requireLegalConsent: true,
    requiredOAuthScope: "membership",
    // 默认仅小程序客户端；测肤子站/其他官方客户端需在 ADVISOR_ALLOWED_OAUTH_CLIENTS 显式追加
    allowedOAuthClientIds: [...new Set([...resolveMiniprogramClientIds(), ...extraClients])],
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

export const SUPPORT_TAG_MAX_COUNT = 10;
const SUPPORT_TAG_RE = /^[\w\u4e00-\u9fff·-]{1,20}$/u;

/** 规范化会话标签：去 #、去空白、去重、限长限量；非法标签直接忽略。 */
export function sanitizeSupportTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim().replace(/^#+/, "").trim();
    if (!tag || !SUPPORT_TAG_RE.test(tag) || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
    if (result.length >= SUPPORT_TAG_MAX_COUNT) break;
  }
  return result;
}

export const ADVISOR_WELCOME =
  "您好，我是您的专属护肤顾问。可以告诉我您的肤质、当前诉求，或直接问我护肤和产品搭配问题。";

export const ADVISOR_HANDOFF_MESSAGE = "已为您转接人工顾问，请稍候。AI 顾问已暂停回复。";

export const ADVISOR_IMAGE_QUOTA_HANDOFF_MESSAGE =
  "今日 AI 看图额度已用完，已为您转接人工顾问，请稍候。";

export const ADVISOR_AI_FAILURE_HANDOFF_MESSAGE =
  "AI 顾问暂时无法回复，已为您转接人工顾问，请稍候。";

export type AdvisorHandoffKind = "request" | "image" | "failure";

export interface AdvisorHumanServiceCopy {
  open: boolean;
  label: string;
}

export function buildAdvisorHandoffMessage(
  kind: AdvisorHandoffKind,
  service: AdvisorHumanServiceCopy
): string {
  if (service.open) {
    if (kind === "image") return ADVISOR_IMAGE_QUOTA_HANDOFF_MESSAGE;
    if (kind === "failure") return ADVISOR_AI_FAILURE_HANDOFF_MESSAGE;
    return ADVISOR_HANDOFF_MESSAGE;
  }

  if (kind === "image") {
    return `今日 AI 看图额度已用完，已记录人工请求；人工服务时间为${service.label}，将在下个服务时段处理。`;
  }
  if (kind === "failure") {
    return `AI 顾问暂时无法回复，已记录人工请求；人工服务时间为${service.label}，将在下个服务时段处理。`;
  }
  return `已记录人工请求；人工服务时间为${service.label}，将在下个服务时段处理，您可以继续留言。`;
}

const PROFILE_KEY_RE = /^[\w\u4e00-\u9fff（）()·-]{1,20}$/u;
const STAGE_DATE_KEYS = new Set(["阶段开始", "随访时间"]);
const MAX_PROFILE_PATCH_ENTRIES = 32;

export function hasAdvisorAccess(membershipLevel?: string | null): boolean {
  return ADVISOR_MEMBER_LEVELS.has(membershipLevel ?? "");
}

export function hasAdvisorHumanAccess(membershipLevel?: string | null): boolean {
  return ADVISOR_HUMAN_MEMBER_LEVELS.has(membershipLevel ?? "");
}

export async function getAdvisorQueuePosition(conversation: {
  id: string;
  status: string;
  handoffRequestedAt: Date | null;
}): Promise<number | null> {
  if (conversation.status !== SUPPORT_STATUS.HUMAN_REQUESTED || !conversation.handoffRequestedAt) {
    return null;
  }
  const ahead = await prisma.supportConversation.count({
    where: {
      channel: ADVISOR_CHANNEL,
      status: SUPPORT_STATUS.HUMAN_REQUESTED,
      assignedAdminId: null,
      id: { not: conversation.id },
      handoffRequestedAt: { lt: conversation.handoffRequestedAt },
    },
  });
  return ahead + 1;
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

const MAX_PROFILE_KEYS = 128;
const MAX_PROFILE_CHARS = 16_000;
const PROTECTED_PROFILE_KEYS = new Set([
  "当前阶段",
  "阶段目标",
  "阶段开始",
  "晋级条件",
  "随访时间",
  "上次方案",
]);

/**
 * 合并画像并限制总量。
 * 新键追加在末尾；超限时优先删除最旧的非阶段字段，保留阶段/随访等关键字段。
 */
export function mergeProfileData(
  current: Prisma.JsonValue | null | undefined,
  patch: Record<string, string>
): Record<string, string> {
  const merged: Record<string, string> = { ...readProfileData(current), ...patch };

  const totalChars = () =>
    Object.entries(merged).reduce((sum, [key, value]) => sum + key.length + value.length, 0);

  while (
    (Object.keys(merged).length > MAX_PROFILE_KEYS || totalChars() > MAX_PROFILE_CHARS) &&
    Object.keys(merged).length > 0
  ) {
    const removable = Object.keys(merged).find((key) => !PROTECTED_PROFILE_KEYS.has(key));
    if (!removable) break;
    delete merged[removable];
  }

  return merged;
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
    productCards: serializeAdvisorProductCards(message.metadata),
    attachments: serializeSupportChatAttachments(message.metadata),
    attachmentsExpired:
      !!message.metadata &&
      typeof message.metadata === "object" &&
      !Array.isArray(message.metadata) &&
      Boolean((message.metadata as Record<string, unknown>).attachmentsExpired),
    createdAt: message.createdAt.toISOString(),
  };
}

/** 管理端消息额外返回用户已读回执（readByUserAt），供客服判断用户是否看到回复。 */
export function serializeSupportMessageForAdmin(message: {
  id: string;
  senderType: string;
  adminId: string | null;
  clientMessageId: string | null;
  content: string;
  metadata: Prisma.JsonValue | null;
  readByUserAt: Date | null;
  createdAt: Date;
}) {
  return {
    ...serializeSupportMessage(message),
    readByUserAt: message.readByUserAt?.toISOString() ?? null,
  };
}

/**
 * 把一条消息转换成进入 AI 上下文的纯文本。
 * 人工发送的产品卡/图片不能只留下“为您推荐以下产品。”/“[图片]”，
 * 否则恢复 AI 后用户追问产品时 AI 会失忆。
 */
export function formatSupportMessageForAi(row: {
  senderType: string;
  content: string;
  metadata: Prisma.JsonValue | null;
}): string {
  const cards = serializeAdvisorProductCards(row.metadata);
  const attachments = readSupportChatAttachmentRefs(row.metadata);
  const parts: string[] = [];
  const base = row.content.trim();
  if (base && base !== "[图片]" && base !== "为您推荐以下产品。") parts.push(base);
  if (cards?.items.length) {
    const names = cards.items
      .slice(0, 3)
      .map((item) => `${item.name}（¥${item.price}）`)
      .join("、");
    parts.push(`推荐产品：${names}`);
  }
  if (attachments.length > 0) {
    parts.push(`发送了 ${attachments.length} 张图片`);
  }
  if (!parts.length) parts.push(base || "[空消息]");
  const text = parts.join("；").slice(0, 2000);
  return row.senderType === SUPPORT_SENDER.ADMIN ? `【人工顾问】${text}` : text;
}

export interface SupportMessageCursor {
  id: string;
  createdAt: Date;
}

function supportMessageRangeWhere(
  from: SupportMessageCursor | null | undefined,
  to: SupportMessageCursor
): Prisma.SupportMessageWhereInput {
  const upper: Prisma.SupportMessageWhereInput = {
    OR: [
      { createdAt: { lt: to.createdAt } },
      { createdAt: to.createdAt, id: { lte: to.id } },
    ],
  };
  if (!from) return upper;
  const lower: Prisma.SupportMessageWhereInput = {
    OR: [
      { createdAt: { gt: from.createdAt } },
      { createdAt: from.createdAt, id: { gte: from.id } },
    ],
  };
  return { AND: [lower, upper] };
}

/**
 * 按消息游标标记管理员已读：只标记已加载范围 [from, cursor] 内（含两端）的消息；
 * 前端会传当前已加载的最早消息作为 from，避免打开长会话时把未加载的历史未读全部吞掉。
 */
export async function markConversationReadForAdminUpToTx(
  tx: Prisma.TransactionClient,
  conversationId: string,
  cursor: SupportMessageCursor,
  options: { from?: SupportMessageCursor | null; adminId?: string | null } = {}
): Promise<number> {
  await lockConversationRow(tx, conversationId);
  await tx.supportMessage.updateMany({
    where: {
      conversationId,
      senderType: SUPPORT_SENDER.USER,
      readByAdminAt: null,
      ...supportMessageRangeWhere(options.from ?? cursor, cursor),
    },
    data: { readByAdminAt: new Date() },
  });
  const unread = await tx.supportMessage.count({
    where: { conversationId, senderType: SUPPORT_SENDER.USER, readByAdminAt: null },
  });
  const conversation = await tx.supportConversation.findUnique({
    where: { id: conversationId },
    select: { status: true, assignedAdminId: true },
  });
  const shouldRefreshLease = Boolean(
    options.adminId &&
      conversation &&
      conversation.status === SUPPORT_STATUS.HUMAN_ACTIVE &&
      conversation.assignedAdminId === options.adminId
  );
  await tx.supportConversation.update({
    where: { id: conversationId },
    data: {
      adminUnreadCount: unread,
      ...(shouldRefreshLease ? { assignedAdminAt: new Date() } : {}),
    },
  });
  return unread;
}

/**
 * 用户侧按游标标记 ADMIN 消息已读，仅标记已加载范围 [from, cursor]，避免只展示最近一页却把历史回复全标已读。
 */
export async function markConversationReadForUserUpToTx(
  tx: Prisma.TransactionClient,
  conversationId: string,
  cursor: SupportMessageCursor,
  options: { from?: SupportMessageCursor | null } = {}
): Promise<number> {
  await lockConversationRow(tx, conversationId);
  await tx.supportMessage.updateMany({
    where: {
      conversationId,
      senderType: SUPPORT_SENDER.ADMIN,
      readByUserAt: null,
      ...supportMessageRangeWhere(options.from ?? cursor, cursor),
    },
    data: { readByUserAt: new Date() },
  });
  const unread = await tx.supportMessage.count({
    where: { conversationId, senderType: SUPPORT_SENDER.ADMIN, readByUserAt: null },
  });
  await tx.supportConversation.update({
    where: { id: conversationId },
    data: { userUnreadCount: unread },
  });
  return unread;
}

export function isSupportReportId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9A-Za-z-]{8,128}$/.test(value);
}

/**
 * 仅识别“明确的转人工命令”，避免把以下咨询误判为转人工：
 * - 人工客服几点上班
 * - 人工客服怎么联系
 * - 我不想转人工 / 不用转人工
 * - 人工客服说…… / 转人工后……
 */
export function isAdvisorHandoffRequest(text: string): boolean {
  const compact = String(text ?? "")
    .replace(/\s+/g, "")
    .replace(/[，,。.!！?？~～、；;：:]/g, "");
  if (!compact || compact.length > 60) return false;

  if (/(不用|不要|不想|不需要|先不|别|无需|没必要|暂时不|不转)/.test(compact)) {
    return false;
  }
  if (
    /(几点|上班|工作时间|营业|怎么联系|如何联系|在哪|有没有|有吗|是不是|说什么|说|告诉|让我|刚才|之前|上次|曾经|之后|以后|转人工后)/.test(
      compact
    )
  ) {
    return false;
  }

  const core = compact
    .replace(
      /^(?:(?:麻烦帮我|请帮我|能帮我|可以帮我|可以麻烦你|麻烦你|麻烦|帮我|我要找|我要|我想|给我|能不能|能|可以|请))+/,
      ""
    )
    .replace(/(?:在吗|在不在|可以吗|好吗|行吗|拜托|谢谢|一下|吗|呢|吧)+$/, "");

  return /^(?:转|转接|找|叫)?(?:人工|真人)(?:客服|顾问|服务)?$/.test(core);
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

export interface AdvisorCsatState {
  pending: boolean;
  currentRated: boolean;
  latest: {
    rating: number;
    comment: string | null;
    createdAt: string;
  } | null;
}

/** 用户侧 CSAT 状态：本次关闭后是否可评价、是否已评价、最近一次评价。 */
export async function getAdvisorCsatState(conversation: {
  id: string;
  status: string;
  lastClosedAt: Date | null;
}): Promise<AdvisorCsatState> {
  const cycleKey = conversation.lastClosedAt?.toISOString() ?? null;
  const [latest, current] = await Promise.all([
    prisma.supportCsat.findFirst({
      where: { conversationId: conversation.id },
      orderBy: { createdAt: "desc" },
      select: { rating: true, comment: true, createdAt: true },
    }),
    cycleKey
      ? prisma.supportCsat.findUnique({
          where: {
            conversationId_cycleKey: {
              conversationId: conversation.id,
              cycleKey,
            },
          },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);
  return {
    pending:
      conversation.status === SUPPORT_STATUS.CLOSED && Boolean(cycleKey) && !current,
    currentRated: Boolean(current),
    latest: latest
      ? {
          rating: latest.rating,
          comment: latest.comment ?? null,
          createdAt: latest.createdAt.toISOString(),
        }
      : null,
  };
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
    // 游标失效（消息已清理/不属于本会话）时返回空页，避免回退成最新一页导致客户端分页死循环
    if (!cursor) {
      return { messages: [], hasMore: false, nextCursor: null };
    }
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
    select: { senderType: true, content: true, metadata: true },
  });
  return rows.reverse().map((row) => ({
    role: row.senderType === SUPPORT_SENDER.USER ? ("user" as const) : ("assistant" as const),
    content: formatSupportMessageForAi(row),
  }));
}

/**
 * 历史快照：只包含当前用户消息之前的上下文，并强制把当前消息放在最后。
 *
 * 这样并发到达的第二条用户消息或管理员回复不会让 AI 答错对象，也不会让
 * Skin 因最后一条是 assistant 而返回 400。
 */
export async function buildAdvisorHistoryUpTo(
  conversationId: string,
  current: { id: string; content: string; createdAt: Date }
) {
  const rows = await prisma.supportMessage.findMany({
    where: {
      conversationId,
      senderType: { in: [SUPPORT_SENDER.USER, SUPPORT_SENDER.AI, SUPPORT_SENDER.ADMIN] },
      OR: [
        { createdAt: { lt: current.createdAt } },
        { createdAt: current.createdAt, id: { lt: current.id } },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 19,
    select: { senderType: true, content: true, metadata: true },
  });

  const history = rows.reverse().map((row) => ({
    role: row.senderType === SUPPORT_SENDER.USER ? ("user" as const) : ("assistant" as const),
    content: formatSupportMessageForAi(row),
  }));

  history.push({ role: "user" as const, content: current.content });
  return history;
}

async function lockConversationRow(tx: Prisma.TransactionClient, conversationId: string) {
  await tx.$queryRaw`SELECT id FROM "SupportConversation" WHERE id = ${conversationId} FOR UPDATE`;
}

/**
 * 用户读取：标记截止 cutoff 前已存在的 ADMIN 消息为已读，并按剩余未读重算计数。
 * 不能直接 adminUnreadCount=0：并发新消息会在之后递增，直接置 0 会吞掉未读。
 */
export async function markConversationReadForUserTx(
  tx: Prisma.TransactionClient,
  conversationId: string,
  cutoff = new Date()
): Promise<number> {
  await lockConversationRow(tx, conversationId);
  await tx.supportMessage.updateMany({
    where: {
      conversationId,
      senderType: SUPPORT_SENDER.ADMIN,
      readByUserAt: null,
      createdAt: { lte: cutoff },
    },
    data: { readByUserAt: cutoff },
  });
  const unread = await tx.supportMessage.count({
    where: { conversationId, senderType: SUPPORT_SENDER.ADMIN, readByUserAt: null },
  });
  await tx.supportConversation.update({
    where: { id: conversationId },
    data: { userUnreadCount: unread },
  });
  return unread;
}

export async function markConversationReadForAdminTx(
  tx: Prisma.TransactionClient,
  conversationId: string,
  cutoff = new Date()
): Promise<number> {
  await lockConversationRow(tx, conversationId);
  await tx.supportMessage.updateMany({
    where: {
      conversationId,
      senderType: SUPPORT_SENDER.USER,
      readByAdminAt: null,
      createdAt: { lte: cutoff },
    },
    data: { readByAdminAt: cutoff },
  });
  const unread = await tx.supportMessage.count({
    where: { conversationId, senderType: SUPPORT_SENDER.USER, readByAdminAt: null },
  });
  await tx.supportConversation.update({
    where: { id: conversationId },
    data: { adminUnreadCount: unread },
  });
  return unread;
}

export async function markConversationReadForUser(conversationId: string) {
  return prisma.$transaction((tx) => markConversationReadForUserTx(tx, conversationId));
}

export async function markConversationReadForAdmin(conversationId: string) {
  return prisma.$transaction((tx) => markConversationReadForAdminTx(tx, conversationId));
}

export async function markConversationReadForAdminUpTo(
  conversationId: string,
  cursor: SupportMessageCursor,
  options: { from?: SupportMessageCursor | null; adminId?: string | null } = {}
) {
  return prisma.$transaction((tx) =>
    markConversationReadForAdminUpToTx(tx, conversationId, cursor, options)
  );
}

export async function markConversationReadForUserUpTo(
  conversationId: string,
  cursor: SupportMessageCursor,
  options: { from?: SupportMessageCursor | null } = {}
) {
  return prisma.$transaction((tx) =>
    markConversationReadForUserUpToTx(tx, conversationId, cursor, options)
  );
}
