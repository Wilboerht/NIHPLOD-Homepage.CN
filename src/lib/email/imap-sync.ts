import { ImapFlow } from "imapflow";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { decryptAccountPassword, getEnabledEmailAccounts } from "@/lib/email/accounts";
import { storeEmailAttachment } from "@/lib/email/attachments";
import { buildEmailSnippet } from "@/lib/email/render";
import { notifyNewEmailMessages, type NotifiableEmail } from "@/lib/email/notify";
import { formatMailError } from "@/lib/email/errors";

const FOLDER = "INBOX";
const activeSyncs = new Set<string>();

function envInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

const BATCH_SIZE = envInt("EMAIL_SYNC_BATCH_SIZE", 50);
const INITIAL_LIMIT = envInt("EMAIL_INITIAL_SYNC_LIMIT", 200);
const MAX_MESSAGE_BYTES = envInt("EMAIL_MAX_MESSAGE_BYTES", 30 * 1024 * 1024);
const MAX_ATTACHMENT_BYTES = envInt("EMAIL_ATTACHMENT_MAX_BYTES", 15 * 1024 * 1024);
const ACCOUNT_TIMEOUT_MS = envInt("EMAIL_ACCOUNT_SYNC_TIMEOUT_MS", 120000);
const RUN_BUDGET_MS = envInt("EMAIL_SYNC_RUN_BUDGET_MS", 240000);

export interface EmailSyncAccountResult {
  accountId: string;
  address: string;
  fetched: number;
  created: number;
  skipped: number;
  error?: string;
}

interface AddressEntry {
  name: string | null;
  address: string;
}

function flattenParsedAddresses(
  value: AddressObject | AddressObject[] | undefined
): AddressEntry[] {
  if (!value) return [];
  const groups = Array.isArray(value) ? value : [value];
  return groups
    .flatMap((group) => group.value ?? [])
    .filter((entry) => Boolean(entry.address))
    .map((entry) => ({ name: entry.name?.trim() || null, address: (entry.address ?? "").trim() }));
}

function envelopeAddresses(
  value: Array<{ name?: string; address?: string }> | undefined
): AddressEntry[] {
  return (value ?? [])
    .filter((entry) => Boolean(entry.address))
    .map((entry) => ({ name: entry.name?.trim() || null, address: entry.address ?? "" }));
}

function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function normalizeReferences(value: string[] | string | undefined): string | null {
  if (!value) return null;
  const joined = Array.isArray(value) ? value.join(" ") : value;
  return joined.trim() || null;
}

function createClient(account: {
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  username: string;
  passwordEnc: string;
}): ImapFlow {
  const client = new ImapFlow({
    host: account.imapHost,
    port: account.imapPort,
    secure: account.imapSecure,
    auth: { user: account.username, pass: decryptAccountPassword(account) },
    logger: false,
    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 90000,
  });
  client.on("error", (error) => {
    apiConsole.warn("[EmailIMAP] 连接错误:", formatMailError(error));
  });
  return client;
}

async function persistParsedMessage(input: {
  accountId: string;
  uid: bigint;
  flags: Set<string> | undefined;
  internalDate: Date | null;
  parsed: ParsedMail | null;
  envelope:
    | {
        subject?: string;
        messageId?: string;
        inReplyTo?: string;
        from?: Array<{ name?: string; address?: string }>;
        to?: Array<{ name?: string; address?: string }>;
        cc?: Array<{ name?: string; address?: string }>;
        replyTo?: Array<{ name?: string; address?: string }>;
        date?: Date | string;
      }
    | undefined;
  sizeBytes: number;
  oversized: boolean;
}): Promise<{ created: boolean; messageId: string | null }> {
  const { parsed, envelope } = input;
  const from = parsed
    ? flattenParsedAddresses(parsed.from)[0]
    : envelopeAddresses(envelope?.from)[0];
  const fromAddress = from?.address ?? "";
  if (!fromAddress) return { created: false, messageId: null };

  const to = parsed ? flattenParsedAddresses(parsed.to) : envelopeAddresses(envelope?.to);
  const cc = parsed ? flattenParsedAddresses(parsed.cc) : envelopeAddresses(envelope?.cc);
  const bcc = parsed ? flattenParsedAddresses(parsed.bcc) : [];
  const replyTo = parsed ? (flattenParsedAddresses(parsed.replyTo)[0]?.address ?? null) : null;
  const subject = (parsed?.subject ?? envelope?.subject ?? "").trim() || "（无主题）";
  const htmlBody = typeof parsed?.html === "string" ? parsed.html : null;
  const oversizedNotice = input.oversized
    ? "该邮件超过本地同步大小限制，请在阿里云企业邮箱中查看。"
    : null;
  const textBody = parsed?.text ?? oversizedNotice;
  const receivedAt =
    parsed?.date instanceof Date
      ? parsed.date
      : input.internalDate instanceof Date
        ? input.internalDate
        : envelope?.date instanceof Date
          ? envelope.date
          : new Date();

  let createdMessageId: string | null = null;
  try {
    const message = await prisma.emailMessage.create({
      data: {
        accountId: input.accountId,
        folder: FOLDER,
        uid: input.uid,
        messageId: parsed?.messageId ?? envelope?.messageId ?? null,
        inReplyTo: parsed?.inReplyTo ?? envelope?.inReplyTo ?? null,
        references: normalizeReferences(parsed?.references),
        subject: subject.slice(0, 2000),
        fromName: from?.name ?? null,
        fromAddress: fromAddress.toLowerCase(),
        toAddresses: asJson(to),
        ccAddresses: cc.length > 0 ? asJson(cc) : undefined,
        bccAddresses: bcc.length > 0 ? asJson(bcc) : undefined,
        replyTo,
        textBody,
        htmlBody,
        snippet: buildEmailSnippet(textBody, htmlBody),
        receivedAt,
        isRead: input.flags?.has("\\Seen") ?? false,
        isStarred: input.flags?.has("\\Flagged") ?? false,
        isOutbound: false,
        sizeBytes: input.sizeBytes,
        metadata: input.oversized ? asJson({ oversized: true }) : undefined,
      },
      select: { id: true },
    });
    createdMessageId = message.id;
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      return { created: false, messageId: null };
    }
    throw error;
  }

  if (parsed && !input.oversized) {
    for (const attachment of parsed.attachments) {
      if (!attachment.content || attachment.content.length === 0) continue;
      if (attachment.content.length > MAX_ATTACHMENT_BYTES) continue;
      const contentType = attachment.contentType || "application/octet-stream";
      try {
        const stored = await storeEmailAttachment({
          accountId: input.accountId,
          messageKey: createdMessageId,
          filename: attachment.filename ?? "attachment",
          contentType,
          buffer: attachment.content,
        });
        await prisma.emailAttachment.create({
          data: {
            messageId: createdMessageId,
            filename: (attachment.filename ?? "attachment").slice(0, 200),
            contentType: contentType.slice(0, 200),
            sizeBytes: attachment.content.length,
            storageKey: stored.storageKey,
            contentId: attachment.cid ?? null,
          },
        });
      } catch (error) {
        apiConsole.error("[EmailSync] 附件存储失败:", formatMailError(error));
      }
    }
  }

  return { created: true, messageId: createdMessageId };
}

async function syncAccount(accountId: string): Promise<EmailSyncAccountResult> {
  const account = await prisma.emailAccount.findUnique({ where: { id: accountId } });
  if (!account || !account.isEnabled) {
    return {
      accountId,
      address: account?.address ?? "",
      fetched: 0,
      created: 0,
      skipped: 0,
      error: "账号不存在或已停用",
    };
  }

  const result: EmailSyncAccountResult = {
    accountId,
    address: account.address,
    fetched: 0,
    created: 0,
    skipped: 0,
  };
  const createdInbound: NotifiableEmail[] = [];
  const client = createClient(account);
  apiConsole.info(`[EmailSync] 开始同步 ${account.address}`);
  const accountTimer = setTimeout(() => {
    apiConsole.warn(`[EmailSync] 账号 ${account.address} 同步超时，主动关闭 IMAP 连接`);
    try {
      client.close();
    } catch {}
  }, ACCOUNT_TIMEOUT_MS);
  accountTimer.unref();

  try {
    await client.connect();
    const lock = await client.getMailboxLock(FOLDER);
    try {
      const status = await client.status(FOLDER, {
        messages: true,
        uidNext: true,
        uidValidity: true,
      });
      if (!status) throw new Error("无法读取 INBOX 状态");

      const uidValidity = status.uidValidity ?? BigInt(0);
      const uidNext = status.uidNext ?? 1;
      let state = await prisma.emailSyncState.findUnique({
        where: { accountId_folder: { accountId, folder: FOLDER } },
      });

      if (state?.uidValidity && state.uidValidity !== uidValidity) {
        await prisma.emailMessage.updateMany({
          where: { accountId, folder: FOLDER },
          data: { folder: `INBOX-ARCHIVE-${state.uidValidity}-${Date.now()}` },
        });
      }

      if (!state || state.uidValidity !== uidValidity) {
        const initialStart = Math.max(1, uidNext - INITIAL_LIMIT);
        state = await prisma.emailSyncState.upsert({
          where: { accountId_folder: { accountId, folder: FOLDER } },
          create: {
            accountId,
            folder: FOLDER,
            uidValidity,
            lastUid: BigInt(initialStart - 1),
            lastSyncAt: new Date(),
          },
          update: {
            uidValidity,
            lastUid: BigInt(initialStart - 1),
            lastError: null,
            lastSyncAt: new Date(),
          },
        });
      }

      const lastUid = state.lastUid ?? BigInt(0);
      const start = lastUid + BigInt(1);
      const endExclusive = BigInt(uidNext);
      let end = start + BigInt(BATCH_SIZE) - BigInt(1);
      if (end >= endExclusive) end = endExclusive - BigInt(1);

      if (end >= start) {
        const range = `${start}:${end}`;
        const messages = client.fetch(
          range,
          { uid: true, flags: true, internalDate: true, envelope: true, size: true },
          { uid: true }
        );

        for await (const message of messages) {
          result.fetched += 1;
          const messageSize = message.size ?? 0;
          const oversized = messageSize > MAX_MESSAGE_BYTES;
          let source: Buffer | undefined;
          if (!oversized) {
            const full = await client.fetchOne(
              String(message.uid),
              { source: true },
              { uid: true }
            );
            source = full ? full.source : undefined;
          }
          let parsed: ParsedMail | null = null;
          if (source) {
            try {
              parsed = await simpleParser(source);
            } catch (error) {
              apiConsole.warn("[EmailSync] 邮件解析失败，降级为信封信息:", formatMailError(error));
            }
          }

          try {
            const persisted = await persistParsedMessage({
              accountId,
              uid: BigInt(message.uid),
              flags: message.flags,
              internalDate:
                message.internalDate instanceof Date
                  ? message.internalDate
                  : typeof message.internalDate === "string"
                    ? new Date(message.internalDate)
                    : null,
              parsed,
              envelope: message.envelope,
              sizeBytes: source?.length ?? message.size ?? 0,
              oversized,
            });
            if (persisted.created) {
              result.created += 1;
              if (persisted.messageId) {
                createdInbound.push({
                  id: persisted.messageId,
                  subject: (parsed?.subject ?? message.envelope?.subject ?? "（无主题）").slice(
                    0,
                    200
                  ),
                  fromName:
                    flattenParsedAddresses(parsed?.from)[0]?.name ??
                    envelopeAddresses(message.envelope?.from)[0]?.name ??
                    null,
                  fromAddress:
                    flattenParsedAddresses(parsed?.from)[0]?.address ??
                    envelopeAddresses(message.envelope?.from)[0]?.address ??
                    "",
                  snippet: buildEmailSnippet(
                    parsed?.text,
                    typeof parsed?.html === "string" ? parsed.html : null
                  ),
                  receivedAt: parsed?.date ?? new Date(),
                });
              }
            } else {
              result.skipped += 1;
            }
          } catch (error) {
            result.skipped += 1;
            apiConsole.error("[EmailSync] 邮件入库失败:", formatMailError(error));
          }

          await prisma.emailSyncState.update({
            where: { accountId_folder: { accountId, folder: FOLDER } },
            data: { lastUid: BigInt(message.uid), lastSyncAt: new Date(), lastError: null },
          });
        }
      }

      await prisma.emailAccount.update({
        where: { id: accountId },
        data: { lastSyncAt: new Date(), lastSyncError: null },
      });
    } finally {
      lock.release();
    }
  } catch (error) {
    const message = formatMailError(error);
    result.error = message;
    await prisma.emailAccount
      .update({ where: { id: accountId }, data: { lastSyncError: message } })
      .catch(() => undefined);
    await prisma.emailSyncState
      .upsert({
        where: { accountId_folder: { accountId, folder: FOLDER } },
        create: { accountId, folder: FOLDER, lastError: message },
        update: { lastError: message },
      })
      .catch(() => undefined);
  } finally {
    clearTimeout(accountTimer);
    await client.logout().catch(() => undefined);
  }

  apiConsole.info(
    `[EmailSync] ${account.address} 完成：拉取 ${result.fetched}，入库 ${result.created}，跳过 ${result.skipped}${
      result.error ? `，错误：${result.error}` : ""
    }`
  );

  if (createdInbound.length > 0) {
    try {
      await notifyNewEmailMessages({ account, messages: createdInbound });
    } catch (error) {
      apiConsole.error("[EmailSync] 企微通知发送失败:", formatMailError(error));
    }
  }

  return result;
}

export async function syncEmailAccountById(accountId: string): Promise<EmailSyncAccountResult> {
  if (activeSyncs.has(accountId)) {
    return {
      accountId,
      address: "",
      fetched: 0,
      created: 0,
      skipped: 0,
      error: "该邮箱正在同步中",
    };
  }
  activeSyncs.add(accountId);
  try {
    return await syncAccount(accountId);
  } finally {
    activeSyncs.delete(accountId);
  }
}

export async function syncAllEmailAccounts(): Promise<EmailSyncAccountResult[]> {
  const accounts = await getEnabledEmailAccounts();
  const results: EmailSyncAccountResult[] = [];
  const startedAt = Date.now();

  for (const account of accounts) {
    if (Date.now() - startedAt >= RUN_BUDGET_MS) {
      apiConsole.warn(
        `[EmailSync] 达到本轮运行上限 ${RUN_BUDGET_MS}ms，剩余 ${accounts.length - results.length} 个账号下一轮继续`
      );
      break;
    }
    results.push(await syncEmailAccountById(account.id));
  }

  return results;
}

export async function setEmailMessageSeen(input: {
  accountId: string;
  folder: string;
  uid: bigint | null;
  seen: boolean;
}): Promise<boolean> {
  if (!input.uid) return false;
  const account = await prisma.emailAccount.findUnique({ where: { id: input.accountId } });
  if (!account || !account.isEnabled) return false;
  const client = createClient(account);
  try {
    await client.connect();
    const lock = await client.getMailboxLock(input.folder);
    try {
      if (input.seen) {
        await client.messageFlagsAdd(String(input.uid), ["\\Seen"], { uid: true });
      } else {
        await client.messageFlagsRemove(String(input.uid), ["\\Seen"], { uid: true });
      }
      return true;
    } finally {
      lock.release();
    }
  } catch (error) {
    apiConsole.warn("[EmailSync] 回写已读状态失败:", formatMailError(error));
    return false;
  } finally {
    await client.logout().catch(() => undefined);
  }
}
