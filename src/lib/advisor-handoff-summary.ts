import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import {
  formatSupportMessageForAi,
  SUPPORT_SENDER,
  SUPPORT_STATUS,
} from "@/lib/advisor-support";
import {
  requestAdvisorHandoffBrief,
  type AdvisorHandoffBriefMessage,
  type AdvisorHandoffSummaryPayload,
} from "@/lib/advisor-internal";

export const ADVISOR_HANDOFF_BRIEF_VERSION = 1;

const METADATA_KEY = "advisorHandoffBrief";
const MAX_SOURCE_MESSAGES = 60;
const MAX_SOURCE_CHARS = 12_000;
const MAX_BRIEF_ITEMS = 8;
const MAX_BRIEF_ITEM_CHARS = 160;
const MAX_BRIEF_OVERVIEW_CHARS = 1200;
const MAX_FALLBACK_CHARS = 900;
const FAILURE_COOLDOWN_MS = 60_000;
const DEFAULT_SUMMARY_TIMEOUT_MS = 4500;

export interface AdvisorHandoffBrief extends AdvisorHandoffSummaryPayload {
  version: number;
  throughMessageId: string;
  throughCreatedAt: string;
  sourceMessageCount: number;
  generatedAt: string;
  degraded: boolean;
}

export interface AdvisorHandoffSourceRow {
  id: string;
  senderType: string;
  content: string;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
}

export interface AdvisorHandoffSource {
  messages: AdvisorHandoffBriefMessage[];
  throughMessageId: string | null;
  throughCreatedAt: string | null;
  sourceMessageCount: number;
}

const inflight = new Map<string, Promise<AdvisorHandoffSummaryPayload | null>>();
const failureCooldownUntil = new Map<string, number>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanText(value: unknown, maxChars: number): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(
      /【人工交接摘要】|【人工交接摘要结束】|【人工沟通记录开始】|【人工沟通记录结束】|【客户消息开始】|【客户消息结束】|【产品库数据开始】|【产品库数据结束】|【档案数据开始】|【档案数据结束】|【报告数据开始】|【报告数据结束】/g,
      " "
    )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    const text = cleanText(item, MAX_BRIEF_ITEM_CHARS);
    if (!text || result.includes(text)) continue;
    result.push(text);
    if (result.length >= MAX_BRIEF_ITEMS) break;
  }
  return result;
}

export function sanitizeAdvisorHandoffSummaryPayload(
  input: unknown
): AdvisorHandoffSummaryPayload {
  const record = isRecord(input) ? input : {};
  const payload: AdvisorHandoffSummaryPayload = {
    overview: cleanText(record.overview, MAX_BRIEF_OVERVIEW_CHARS),
    confirmedFacts: cleanList(record.confirmedFacts),
    humanAdvice: cleanList(record.humanAdvice),
    planAndProducts: cleanList(record.planAndProducts),
    followUps: cleanList(record.followUps),
    imageNotes: cleanList(record.imageNotes),
  };
  if (record.degraded === true) payload.degraded = true;
  return payload;
}

export function hasAdvisorHandoffBriefContent(
  payload: AdvisorHandoffSummaryPayload
): boolean {
  return Boolean(
    payload.overview ||
      payload.confirmedFacts.length ||
      payload.humanAdvice.length ||
      payload.planAndProducts.length ||
      payload.followUps.length ||
      payload.imageNotes.length
  );
}

export function readAdvisorHandoffBrief(metadata: unknown): AdvisorHandoffBrief | null {
  if (!isRecord(metadata)) return null;
  const raw = metadata[METADATA_KEY];
  if (!isRecord(raw)) return null;
  const throughMessageId = typeof raw.throughMessageId === "string" ? raw.throughMessageId.trim() : "";
  if (!throughMessageId) return null;
  const payload = sanitizeAdvisorHandoffSummaryPayload(raw);
  if (!hasAdvisorHandoffBriefContent(payload)) return null;
  return {
    ...payload,
    version: typeof raw.version === "number" ? raw.version : ADVISOR_HANDOFF_BRIEF_VERSION,
    throughMessageId,
    throughCreatedAt:
      typeof raw.throughCreatedAt === "string" ? raw.throughCreatedAt : new Date(0).toISOString(),
    sourceMessageCount:
      typeof raw.sourceMessageCount === "number" && Number.isFinite(raw.sourceMessageCount)
        ? Math.max(0, Math.round(raw.sourceMessageCount))
        : 0,
    generatedAt:
      typeof raw.generatedAt === "string" ? raw.generatedAt : new Date(0).toISOString(),
    degraded: raw.degraded === true,
  };
}

export function withAdvisorHandoffBriefMetadata(
  metadata: unknown,
  brief: AdvisorHandoffBrief | null
): Prisma.InputJsonObject {
  const base: Record<string, unknown> = isRecord(metadata) ? { ...metadata } : {};
  if (brief) {
    base[METADATA_KEY] = brief;
  } else {
    delete base[METADATA_KEY];
  }
  return base as Prisma.InputJsonObject;
}

function toSummaryPayload(brief: AdvisorHandoffBrief): AdvisorHandoffSummaryPayload {
  const payload: AdvisorHandoffSummaryPayload = {
    overview: brief.overview,
    confirmedFacts: brief.confirmedFacts,
    humanAdvice: brief.humanAdvice,
    planAndProducts: brief.planAndProducts,
    followUps: brief.followUps,
    imageNotes: brief.imageNotes,
    ...(brief.degraded ? { degraded: true } : {}),
  };
  return payload;
}

export function buildAdvisorHandoffSource(
  rows: AdvisorHandoffSourceRow[]
): AdvisorHandoffSource {
  const selected = rows.filter(
    (row) =>
      row.senderType === SUPPORT_SENDER.USER || row.senderType === SUPPORT_SENDER.ADMIN
  );
  const adminRows = selected.filter((row) => row.senderType === SUPPORT_SENDER.ADMIN);
  if (adminRows.length === 0) {
    return {
      messages: [],
      throughMessageId: null,
      throughCreatedAt: null,
      sourceMessageCount: 0,
    };
  }

  const formatted = selected
    .map((row) => ({
      row,
      content: formatSupportMessageForAi({
        senderType: row.senderType,
        content: row.content,
        metadata: row.metadata,
      }).slice(0, 2000),
    }))
    .filter((item) => Boolean(item.content.trim()));

  const kept: typeof formatted = [];
  let totalChars = 0;
  for (let index = formatted.length - 1; index >= 0; index -= 1) {
    const item = formatted[index];
    if (!item) continue;
    const isAdmin = item.row.senderType === SUPPORT_SENDER.ADMIN;
    if (kept.length >= MAX_SOURCE_MESSAGES) {
      if (isAdmin && !kept.some((entry) => entry.row.senderType === SUPPORT_SENDER.ADMIN)) {
        kept.push(item);
        totalChars += item.content.length;
      }
      break;
    }
    if (totalChars + item.content.length > MAX_SOURCE_CHARS) {
      if (!isAdmin) continue;
      if (kept.some((entry) => entry.row.senderType === SUPPORT_SENDER.ADMIN)) continue;
    }
    kept.push(item);
    totalChars += item.content.length;
  }
  kept.reverse();

  const messages: AdvisorHandoffBriefMessage[] = kept.map((item) => ({
    senderType:
      item.row.senderType === SUPPORT_SENDER.ADMIN
        ? ("ADMIN" as const)
        : ("USER" as const),
    content: item.content,
  }));
  const latestAdmin = adminRows[adminRows.length - 1];
  return {
    messages,
    throughMessageId: latestAdmin?.id ?? null,
    throughCreatedAt: latestAdmin?.createdAt.toISOString() ?? null,
    sourceMessageCount: messages.length,
  };
}

export function buildAdvisorHandoffFallbackPayload(
  messages: AdvisorHandoffBriefMessage[]
): AdvisorHandoffSummaryPayload | null {
  const lines: string[] = [];
  let totalChars = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    const raw =
      message.senderType === "ADMIN"
        ? message.content.replace(/^【人工顾问】/, "")
        : message.content;
    const text = cleanText(raw, 200);
    if (!text) continue;
    const line = `${message.senderType === "ADMIN" ? "人工顾问" : "客户"}：${text}`;
    if (lines.length > 0 && totalChars + line.length > MAX_FALLBACK_CHARS) break;
    lines.push(line);
    totalChars += line.length;
  }
  if (lines.length === 0) return null;
  lines.reverse();
  return {
    overview: `自动摘录（未经 AI 摘要）：${lines.join("；")}`.slice(0, MAX_BRIEF_OVERVIEW_CHARS),
    confirmedFacts: [],
    humanAdvice: [],
    planAndProducts: [],
    followUps: [],
    imageNotes: [],
    degraded: true,
  };
}

async function loadAdvisorHandoffSourceRows(conversationId: string) {
  const rows = await prisma.supportMessage.findMany({
    where: {
      conversationId,
      senderType: { in: [SUPPORT_SENDER.USER, SUPPORT_SENDER.ADMIN] },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MAX_SOURCE_MESSAGES,
    select: {
      id: true,
      senderType: true,
      content: true,
      metadata: true,
      createdAt: true,
    },
  });
  return rows.slice().reverse();
}

async function writeAdvisorHandoffBrief(
  conversationId: string,
  brief: AdvisorHandoffBrief
): Promise<void> {
  const conversation = await prisma.supportConversation.findUnique({
    where: { id: conversationId },
    select: { metadata: true, status: true },
  });
  if (!conversation) return;
  if (
    conversation.status === SUPPORT_STATUS.HUMAN_REQUESTED ||
    conversation.status === SUPPORT_STATUS.HUMAN_ACTIVE
  ) {
    return;
  }
  await prisma.supportConversation.update({
    where: { id: conversationId },
    data: {
      metadata: withAdvisorHandoffBriefMetadata(conversation.metadata, brief),
    },
  });
}

export async function clearAdvisorHandoffBrief(conversationId: string): Promise<void> {
  try {
    failureCooldownUntil.delete(conversationId);
    const conversation = await prisma.supportConversation.findUnique({
      where: { id: conversationId },
      select: { metadata: true },
    });
    if (!conversation || !isRecord(conversation.metadata)) return;
    if (!(METADATA_KEY in conversation.metadata)) return;
    await prisma.supportConversation.update({
      where: { id: conversationId },
      data: {
        metadata: withAdvisorHandoffBriefMetadata(conversation.metadata, null),
      },
    });
  } catch (error) {
    apiConsole.warn("[AdvisorHandoffBrief] clear failed", {
      conversationId,
      error: String(error).slice(0, 250),
    });
  }
}

export interface EnsureAdvisorHandoffBriefOptions {
  timeoutMs?: number;
  requestId?: string | null;
}

export async function ensureAdvisorHandoffBrief(
  conversationId: string,
  options: EnsureAdvisorHandoffBriefOptions = {}
): Promise<AdvisorHandoffSummaryPayload | null> {
  const existing = inflight.get(conversationId);
  if (existing) return existing;

  const task = (async (): Promise<AdvisorHandoffSummaryPayload | null> => {
    try {
      const conversation = await prisma.supportConversation.findUnique({
        where: { id: conversationId },
        select: { id: true, userId: true, status: true, metadata: true },
      });
      if (!conversation) return null;
      if (
        conversation.status === SUPPORT_STATUS.HUMAN_REQUESTED ||
        conversation.status === SUPPORT_STATUS.HUMAN_ACTIVE
      ) {
        return null;
      }

      const latestAdmin = await prisma.supportMessage.findFirst({
        where: { conversationId, senderType: SUPPORT_SENDER.ADMIN },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true, createdAt: true },
      });
      if (!latestAdmin) return null;

      const stored = readAdvisorHandoffBrief(conversation.metadata);
      if (
        stored &&
        stored.throughMessageId === latestAdmin.id &&
        stored.version === ADVISOR_HANDOFF_BRIEF_VERSION
      ) {
        return toSummaryPayload(stored);
      }

      const rows = await loadAdvisorHandoffSourceRows(conversationId);
      const source = buildAdvisorHandoffSource(rows);
      if (!source.throughMessageId || source.messages.length === 0) return null;

      const cooldownUntil = failureCooldownUntil.get(conversationId) ?? 0;
      if (Date.now() < cooldownUntil) {
        return buildAdvisorHandoffFallbackPayload(source.messages);
      }

      const result = await requestAdvisorHandoffBrief(
        {
          userId: conversation.userId,
          requestId: options.requestId ?? null,
          messages: source.messages,
        },
        { timeoutMs: options.timeoutMs ?? DEFAULT_SUMMARY_TIMEOUT_MS }
      );

      if (result.ok) {
        const payload = sanitizeAdvisorHandoffSummaryPayload(result.data);
        if (hasAdvisorHandoffBriefContent(payload)) {
          const brief: AdvisorHandoffBrief = {
            ...payload,
            version:
              typeof result.data.version === "number"
                ? result.data.version
                : ADVISOR_HANDOFF_BRIEF_VERSION,
            throughMessageId: source.throughMessageId,
            throughCreatedAt: source.throughCreatedAt ?? new Date().toISOString(),
            sourceMessageCount: source.sourceMessageCount,
            generatedAt: new Date().toISOString(),
            degraded: payload.degraded === true,
          };
          try {
            await writeAdvisorHandoffBrief(conversationId, brief);
          } catch (error) {
            apiConsole.warn("[AdvisorHandoffBrief] save failed", {
              conversationId,
              error: String(error).slice(0, 250),
            });
          }
          failureCooldownUntil.delete(conversationId);
          return toSummaryPayload(brief);
        }
      }

      failureCooldownUntil.set(conversationId, Date.now() + FAILURE_COOLDOWN_MS);
      apiConsole.warn("[AdvisorHandoffBrief] generation failed; fallback to excerpt", {
        conversationId,
        code: result.ok ? "EMPTY_BRIEF" : result.code,
      });
      return buildAdvisorHandoffFallbackPayload(source.messages);
    } catch (error) {
      apiConsole.warn("[AdvisorHandoffBrief] ensure failed", {
        conversationId,
        error: String(error).slice(0, 250),
      });
      failureCooldownUntil.set(conversationId, Date.now() + FAILURE_COOLDOWN_MS);
      try {
        const rows = await loadAdvisorHandoffSourceRows(conversationId);
        const source = buildAdvisorHandoffSource(rows);
        return buildAdvisorHandoffFallbackPayload(source.messages);
      } catch {
        return null;
      }
    } finally {
      inflight.delete(conversationId);
    }
  })();

  inflight.set(conversationId, task);
  return task;
}

export function scheduleAdvisorHandoffBrief(
  conversationId: string,
  requestId?: string | null
): void {
  void ensureAdvisorHandoffBrief(conversationId, { requestId }).catch((error) => {
    apiConsole.warn("[AdvisorHandoffBrief] warm failed", {
      conversationId,
      error: String(error).slice(0, 250),
    });
  });
}
