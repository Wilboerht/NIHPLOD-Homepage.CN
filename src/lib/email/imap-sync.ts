import { ImapFlow, type FetchMessageObject } from "imapflow";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { decryptAccountPassword, getEnabledEmailAccounts } from "@/lib/email/accounts";
import {
  deleteEmailAttachmentObjectWithRetry,
  isDangerousEmailAttachment,
  storeEmailAttachmentWithRetry,
} from "@/lib/email/attachments";
import { scanEmailAttachment } from "@/lib/email/antivirus";
import { buildEmailSnippet } from "@/lib/email/render";
import { notifyNewEmailMessages, type NotifiableEmail } from "@/lib/email/notify";
import { formatMailError } from "@/lib/email/errors";
import { runWithTimeout, TaskTimeoutError } from "@/lib/task-timeout";
import { acquireCronLock, releaseCronLock } from "@/lib/cron-lock";
import { SECONDARY_EMAIL_FOLDERS, type EmailFolder } from "@/lib/email/folders";

const globalForEmailSync = globalThis as unknown as {
  __emailActiveSyncs?: Set<string>;
};
const activeSyncs = globalForEmailSync.__emailActiveSyncs ?? new Set<string>();
globalForEmailSync.__emailActiveSyncs = activeSyncs;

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
const ACCOUNT_SOFT_BUDGET_MS = Math.max(30000, ACCOUNT_TIMEOUT_MS - 30000);
const SECONDARY_BATCH_SIZE = Math.min(BATCH_SIZE, 10);
/** 与服务端核对删除/已读/星标的低频间隔（默认 1 小时；大邮箱按 UID 数跳过 flags 同步） */
const RECONCILE_INTERVAL_MS = envInt("EMAIL_SYNC_RECONCILE_INTERVAL_MS", 60 * 60 * 1000);
const RECONCILE_FLAG_LIMIT = envInt("EMAIL_SYNC_RECONCILE_FLAG_LIMIT", 3000);
/** 本地刚改过 flags 的邮件给 IMAP 回写留出宽限，避免对账把本地操作回滚 */
const LOCAL_FLAG_GRACE_MS = 2 * 60 * 1000;
const RECONCILE_UID_BATCH = 400;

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

interface DiscoveredFolder {
  folder: EmailFolder;
  path: string;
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

function isBounceEmail(fromAddress: string, subject: string): boolean {
  const from = fromAddress.toLowerCase();
  const normalizedSubject = subject.toLowerCase();
  return (
    from.includes("mailer-daemon") ||
    from.includes("postmaster") ||
    /undeliverable|delivery status notification|delivery failure|mail delivery failed|退信|投递失败|发送失败/i.test(
      normalizedSubject
    )
  );
}

function normalizeReferences(value: string[] | string | undefined): string | null {
  if (!value) return null;
  const joined = Array.isArray(value) ? value.join(" ") : value;
  return joined.trim() || null;
}

const TRANSIENT_DB_ERROR_CODES = new Set(["P1000", "P1001", "P1002", "P1008", "P1017", "P2024"]);

function isTransientDbError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return typeof code === "string" && TRANSIENT_DB_ERROR_CODES.has(code);
}

function safeEmailDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const year = date.getUTCFullYear();
  if (year < 1970 || year > 2100) return null;
  return date;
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

async function discoverFolders(client: ImapFlow): Promise<DiscoveredFolder[]> {
  const result: DiscoveredFolder[] = [{ folder: "INBOX", path: "INBOX" }];
  let mailboxes: Awaited<ReturnType<ImapFlow["list"]>>;
  try {
    mailboxes = await client.list();
  } catch (error) {
    apiConsole.warn("[EmailSync] 读取文件夹列表失败，仅同步 INBOX:", formatMailError(error));
    return result;
  }

  const bySpecialUse = (values: string[]) =>
    mailboxes.find((mailbox) => {
      const special = mailbox.specialUse?.toLowerCase();
      return special ? values.includes(special) : false;
    });

  const add = (folder: EmailFolder, mailbox: (typeof mailboxes)[number] | undefined) => {
    if (!mailbox || mailbox.path === "INBOX") return;
    if (result.some((entry) => entry.path === mailbox.path)) return;
    result.push({ folder, path: mailbox.path });
  };

  add(
    "SENT",
    bySpecialUse(["\\sent"]) ?? mailboxes.find((mailbox) => /sent|已发送/i.test(mailbox.path))
  );
  add(
    "JUNK",
    bySpecialUse(["\\junk", "\\spam"]) ??
      mailboxes.find((mailbox) => /junk|spam|垃圾/i.test(mailbox.path))
  );
  add(
    "TRASH",
    bySpecialUse(["\\trash"]) ??
      mailboxes.find((mailbox) => /trash|deleted|已删除/i.test(mailbox.path))
  );
  return result;
}

async function persistParsedMessage(input: {
  accountId: string;
  folder: EmailFolder;
  isOutbound: boolean;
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
        bcc?: Array<{ name?: string; address?: string }>;
        replyTo?: Array<{ name?: string; address?: string }>;
        date?: Date | string;
      }
    | undefined;
  sizeBytes: number;
  oversized: boolean;
}): Promise<{ created: boolean; messageId: string | null }> {
  const { parsed, envelope } = input;
  const from = flattenParsedAddresses(parsed?.from)[0] ?? envelopeAddresses(envelope?.from)[0];
  const fromAddress = from?.address ?? "";
  if (!fromAddress) return { created: false, messageId: null };

  const parsedTo = flattenParsedAddresses(parsed?.to);
  const parsedCc = flattenParsedAddresses(parsed?.cc);
  const parsedBcc = flattenParsedAddresses(parsed?.bcc);
  const to = parsedTo.length > 0 ? parsedTo : envelopeAddresses(envelope?.to);
  const cc = parsedCc.length > 0 ? parsedCc : envelopeAddresses(envelope?.cc);
  const bcc = parsedBcc.length > 0 ? parsedBcc : envelopeAddresses(envelope?.bcc);
  const replyTo =
    flattenParsedAddresses(parsed?.replyTo)[0]?.address ??
    envelopeAddresses(envelope?.replyTo)[0]?.address ??
    null;
  const subject = (parsed?.subject ?? envelope?.subject ?? "").trim() || "（无主题）";
  const htmlBody = typeof parsed?.html === "string" ? parsed.html : null;
  const oversizedNotice = input.oversized
    ? "该邮件超过本地同步大小限制，请在阿里云企业邮箱中查看。"
    : null;
  const textBody = parsed?.text ?? oversizedNotice;
  const receivedAt =
    safeEmailDate(parsed?.date) ??
    safeEmailDate(input.internalDate) ??
    safeEmailDate(envelope?.date) ??
    new Date();
  const messageId = parsed?.messageId ?? envelope?.messageId ?? null;
  const bounce = isBounceEmail(fromAddress, subject);
  const skippedAttachments = (parsed?.attachments ?? [])
    .filter((attachment) => attachment.content && attachment.content.length > MAX_ATTACHMENT_BYTES)
    .map((attachment) => (attachment.filename ?? "attachment").slice(0, 200))
    .slice(0, 20);
  const metadata: Record<string, unknown> = {};
  if (input.oversized) metadata.oversized = true;
  if (bounce) metadata.bounce = true;
  if (skippedAttachments.length > 0) metadata.skippedAttachments = skippedAttachments;

  if (input.folder === "SENT" && messageId) {
    const existing = await prisma.emailMessage.findFirst({
      where: { accountId: input.accountId, folder: input.folder, messageId },
      select: { id: true, uid: true },
    });
    if (existing) {
      // 本地已发送副本原本没有 IMAP UID；补上后即可参与已读/星标对账与服务端删除清理
      if (existing.uid === null) {
        await prisma.emailMessage
          .update({ where: { id: existing.id }, data: { uid: input.uid } })
          .catch(() => undefined);
      }
      return { created: false, messageId: null };
    }
  }

  let createdMessageId: string | null = null;
  try {
    const message = await prisma.emailMessage.create({
      data: {
        accountId: input.accountId,
        folder: input.folder,
        uid: input.uid,
        messageId,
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
        isOutbound: input.isOutbound,
        sizeBytes: input.sizeBytes,
        metadata: Object.keys(metadata).length > 0 ? asJson(metadata) : undefined,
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
      const scan = await scanEmailAttachment(attachment.content);
      try {
        const stored = await storeEmailAttachmentWithRetry({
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
            isDangerous:
              isDangerousEmailAttachment(attachment.filename, contentType) ||
              scan.status === "INFECTED",
            scanStatus: scan.status,
            scanSignature: scan.signature ?? null,
            scannedAt: scan.status === "SKIPPED" ? null : new Date(),
          },
        });
      } catch (error) {
        apiConsole.error("[EmailSync] 附件存储失败:", formatMailError(error));
      }
    }
  }

  return { created: true, messageId: createdMessageId };
}

async function syncFolder(input: {
  client: ImapFlow;
  account: { id: string; address: string };
  folder: EmailFolder;
  path: string;
  result: EmailSyncAccountResult;
  maxMessages: number;
  notifications: NotifiableEmail[];
}): Promise<void> {
  const { client, account, folder, path, result, notifications } = input;
  const status = await client
    .status(path, { messages: true, uidNext: true, uidValidity: true })
    .catch((error) => {
      apiConsole.warn(
        `[EmailSync] ${account.address} ${folder} STATUS 失败，降级使用 SELECT 信息:`,
        formatMailError(error)
      );
      return false;
    });

  const lock = await client.getMailboxLock(path);
  try {
    const mailbox = client.mailbox;
    if (!mailbox) throw new Error(`无法打开文件夹 ${folder}`);

    const uidValidity =
      (status && typeof status === "object" ? status.uidValidity : undefined) ??
      mailbox.uidValidity;
    const uidNext =
      (status && typeof status === "object" ? status.uidNext : undefined) ?? mailbox.uidNext;
    let state = await prisma.emailSyncState.findUnique({
      where: { accountId_folder: { accountId: account.id, folder } },
    });
    const validityChanged = Boolean(state && state.uidValidity !== uidValidity);
    // 首次同步 / UIDVALIDITY 重建只补齐历史，不把旧邮件当“新邮件”通知企微
    const initialSync = !state || validityChanged;

    if (validityChanged) {
      await prisma.emailMessage.updateMany({
        where: { accountId: account.id, folder, uid: { not: null } },
        data: { folder: `${folder}-ARCHIVE-${state?.uidValidity}-${Date.now()}` },
      });
    }

    if (!state || validityChanged || state.imapPath !== path) {
      const initialStart =
        !state || validityChanged ? Math.max(1, uidNext - INITIAL_LIMIT) : undefined;
      state = await prisma.emailSyncState.upsert({
        where: { accountId_folder: { accountId: account.id, folder } },
        create: {
          accountId: account.id,
          folder,
          imapPath: path,
          uidValidity,
          lastUid: BigInt(Math.max(0, (initialStart ?? 1) - 1)),
          lastSyncAt: new Date(),
        },
        update: {
          imapPath: path,
          uidValidity,
          ...(initialStart !== undefined ? { lastUid: BigInt(Math.max(0, initialStart - 1)) } : {}),
          lastError: null,
          lastSyncAt: new Date(),
        },
      });
    }

    const lastUid = state.lastUid ?? BigInt(0);
    const start = lastUid + BigInt(1);
    const endExclusive = BigInt(uidNext);
    let end = start + BigInt(input.maxMessages) - BigInt(1);
    if (end >= endExclusive) end = endExclusive - BigInt(1);

    if (end >= start) {
      const range = `${start}:${end}`;
      const metadata: FetchMessageObject[] = [];
      for await (const message of client.fetch(
        range,
        { uid: true, flags: true, internalDate: true, envelope: true, size: true },
        { uid: true }
      )) {
        metadata.push(message);
      }

      for (const message of metadata) {
        result.fetched += 1;
        const messageSize = message.size ?? 0;
        let oversized = messageSize > MAX_MESSAGE_BYTES;
        let source: Buffer | undefined;
        if (!oversized) {
          const full = await client.fetchOne(String(message.uid), { source: true }, { uid: true });
          source = full ? full.source : undefined;
        }
        if (source && source.length > MAX_MESSAGE_BYTES) {
          oversized = true;
          source = undefined;
        }
        let parsed: ParsedMail | null = null;
        if (source) {
          try {
            parsed = await simpleParser(source, { keepCidLinks: true });
          } catch (error) {
            apiConsole.warn("[EmailSync] 邮件解析失败，降级为信封信息:", formatMailError(error));
          }
        }

        try {
          const persisted = await persistParsedMessage({
            accountId: account.id,
            folder,
            isOutbound: folder === "SENT",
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
            if (folder === "INBOX" && persisted.messageId && !initialSync) {
              notifications.push({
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
                receivedAt: safeEmailDate(parsed?.date) ?? new Date(),
              });
            }
          } else {
            result.skipped += 1;
          }
        } catch (error) {
          if (isTransientDbError(error)) throw error;
          result.skipped += 1;
          apiConsole.error("[EmailSync] 邮件入库失败:", formatMailError(error));
        }

        await prisma.emailSyncState.update({
          where: { accountId_folder: { accountId: account.id, folder } },
          data: { lastUid: BigInt(message.uid), lastSyncAt: new Date(), lastError: null },
        });
      }

      // 即使区间内没有可拉取的邮件（例如 UID 已被删除/空洞），也必须推进游标，
      // 否则下一轮会永远重复扫描同一个空窗口而无法到达后续新邮件。
      await prisma.emailSyncState.update({
        where: { accountId_folder: { accountId: account.id, folder } },
        data: { lastUid: end, lastSyncAt: new Date(), lastError: null },
      });
    }

    try {
      await reconcileFolder({ client, accountId: account.id, folder, state });
    } catch (error) {
      apiConsole.warn(`[EmailSync] ${folder} 对账失败:`, formatMailError(error));
    }

    await prisma.emailSyncState
      .update({
        where: { accountId_folder: { accountId: account.id, folder } },
        data: { lastSyncAt: new Date(), lastError: null, imapPath: path },
      })
      .catch(() => undefined);
  } finally {
    lock.release();
  }
}

/**
 * 低频对账：把本地缓存与服务端对齐。
 * - 服务端已删除/移动走的邮件：删除本地记录（含附件私有存储）；
 * - 服务端已读/星标变化：回写本地（本地刚操作过的邮件留 2 分钟宽限）；
 * - 大邮箱（UID 数超过上限）只清理删除，跳过 flags 拉取，避免一次拉取过多。
 */
async function reconcileFolder(input: {
  client: ImapFlow;
  accountId: string;
  folder: EmailFolder;
  state: { lastReconciledAt: Date | null };
}): Promise<void> {
  const { client, accountId, folder, state } = input;
  const now = Date.now();
  if (state.lastReconciledAt && now - state.lastReconciledAt.getTime() < RECONCILE_INTERVAL_MS) {
    return;
  }

  const searchResult = await client.search({ all: true }, { uid: true, strict: true });
  if (!Array.isArray(searchResult)) {
    // false/undefined 表示搜索失败或邮箱未选中；绝不能按“全部已删除”处理
    apiConsole.warn(`[EmailSync] ${folder} 对账搜索失败，跳过本轮`);
    return;
  }
  const serverUidSet = new Set(searchResult.map((uid) => String(uid)));

  const local = await prisma.emailMessage.findMany({
    where: { accountId, folder, uid: { not: null } },
    select: { id: true, uid: true, isRead: true, isStarred: true, updatedAt: true },
  });
  const localByUid = new Map(local.map((message) => [String(message.uid), message]));

  const missing = local.filter((message) => !serverUidSet.has(String(message.uid)));
  if (missing.length > 0) {
    const missingIds = missing.map((message) => message.id);
    const attachments = await prisma.emailAttachment.findMany({
      where: { messageId: { in: missingIds } },
      select: { storageKey: true },
    });
    await prisma.emailMessage.deleteMany({ where: { id: { in: missingIds } } });
    for (const attachment of attachments) {
      await deleteEmailAttachmentObjectWithRetry(attachment.storageKey).catch(() => undefined);
    }
    apiConsole.info(`[EmailSync] ${folder} 对账清理本地已删除邮件 ${missing.length} 封`);
  }

  if (local.length <= RECONCILE_FLAG_LIMIT) {
    const uids = local.map((message) => String(message.uid)).filter((uid) => serverUidSet.has(uid));
    const updates: { id: string; isRead: boolean; isStarred: boolean }[] = [];
    for (let index = 0; index < uids.length; index += RECONCILE_UID_BATCH) {
      const chunk = uids.slice(index, index + RECONCILE_UID_BATCH).map(Number);
      if (chunk.length === 0) continue;
      for await (const message of client.fetch(chunk, { uid: true, flags: true }, { uid: true })) {
        const localRow = localByUid.get(String(message.uid));
        if (!localRow) continue;
        if (Date.now() - localRow.updatedAt.getTime() < LOCAL_FLAG_GRACE_MS) continue;
        const isRead = message.flags?.has("\\Seen") ?? false;
        const isStarred = message.flags?.has("\\Flagged") ?? false;
        if (localRow.isRead !== isRead || localRow.isStarred !== isStarred) {
          updates.push({ id: localRow.id, isRead, isStarred });
        }
      }
    }
    for (const update of updates) {
      await prisma.emailMessage.update({
        where: { id: update.id },
        data: { isRead: update.isRead, isStarred: update.isStarred },
      });
    }
    if (updates.length > 0) {
      apiConsole.info(`[EmailSync] ${folder} 对账同步已读/星标 ${updates.length} 封`);
    }
  } else {
    apiConsole.info(
      `[EmailSync] ${folder} 本地缓存 ${local.length} 封超过 flags 对账上限，仅清理删除`
    );
  }

  await prisma.emailSyncState
    .update({
      where: { accountId_folder: { accountId, folder } },
      data: { lastReconciledAt: new Date() },
    })
    .catch(() => undefined);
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
  const notifications: NotifiableEmail[] = [];
  const client = createClient(account);
  const startedAt = Date.now();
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
    const folders = await discoverFolders(client);
    const inbox = folders.find((entry) => entry.folder === "INBOX") ?? {
      folder: "INBOX" as const,
      path: "INBOX",
    };
    await syncFolder({
      client,
      account,
      folder: "INBOX",
      path: inbox.path,
      result,
      maxMessages: BATCH_SIZE,
      notifications,
    });

    if (Date.now() - startedAt < ACCOUNT_SOFT_BUDGET_MS) {
      const states = await prisma.emailSyncState.findMany({
        where: { accountId, folder: { in: [...SECONDARY_EMAIL_FOLDERS] } },
        select: { folder: true, lastSyncAt: true },
      });
      const lastSyncByFolder = new Map(
        states.map((state) => [state.folder, state.lastSyncAt?.getTime() ?? 0])
      );
      const secondary = folders
        .filter((entry) => entry.folder !== "INBOX")
        .sort(
          (a, b) => (lastSyncByFolder.get(a.folder) ?? 0) - (lastSyncByFolder.get(b.folder) ?? 0)
        )[0];

      if (secondary) {
        try {
          await syncFolder({
            client,
            account,
            folder: secondary.folder,
            path: secondary.path,
            result,
            maxMessages: SECONDARY_BATCH_SIZE,
            notifications,
          });
        } catch (error) {
          const message = formatMailError(error);
          result.error = result.error
            ? `${result.error}; ${secondary.folder}: ${message}`
            : `${secondary.folder}: ${message}`;
          apiConsole.warn(
            `[EmailSync] ${account.address} ${secondary.folder} 同步失败: ${message}`
          );
          await prisma.emailSyncState
            .upsert({
              where: { accountId_folder: { accountId, folder: secondary.folder } },
              create: {
                accountId,
                folder: secondary.folder,
                imapPath: secondary.path,
                lastError: message,
                lastSyncAt: new Date(),
              },
              update: {
                imapPath: secondary.path,
                lastError: message,
                lastSyncAt: new Date(),
              },
            })
            .catch(() => undefined);
        }
      }
    } else {
      apiConsole.warn(
        `[EmailSync] ${account.address} 本轮 INBOX 已用 ${Date.now() - startedAt}ms，跳过 Sent/Junk/Trash`
      );
    }

    const folderErrors = await prisma.emailSyncState.findMany({
      where: {
        accountId,
        folder: { in: folders.map((entry) => entry.folder) },
        lastError: { not: null },
      },
      select: { folder: true, lastError: true },
    });
    const combinedError =
      folderErrors
        .map((entry) => `${entry.folder}: ${entry.lastError}`)
        .join("; ")
        .slice(0, 1000) || null;

    await prisma.emailAccount.update({
      where: { id: accountId },
      data: { lastSyncAt: new Date(), lastSyncError: combinedError ?? result.error ?? null },
    });
  } catch (error) {
    const message = formatMailError(error);
    result.error = message;
    await prisma.emailAccount
      .update({ where: { id: accountId }, data: { lastSyncError: message } })
      .catch(() => undefined);
    await prisma.emailSyncState
      .upsert({
        where: { accountId_folder: { accountId, folder: "INBOX" } },
        create: { accountId, folder: "INBOX", imapPath: "INBOX", lastError: message },
        update: { lastError: message, imapPath: "INBOX" },
      })
      .catch(() => undefined);
  } finally {
    clearTimeout(accountTimer);
    try {
      client.close();
    } catch {}
  }

  apiConsole.info(
    `[EmailSync] ${account.address} 完成：拉取 ${result.fetched}，入库 ${result.created}，跳过 ${result.skipped}${
      result.error ? `，错误：${result.error}` : ""
    }`
  );

  if (notifications.length > 0) {
    try {
      await notifyNewEmailMessages({ account, messages: notifications });
    } catch (error) {
      apiConsole.error("[EmailSync] 企微通知发送失败:", formatMailError(error));
    }
  }

  return result;
}

export function isEmailAccountSyncActive(accountId: string): boolean {
  return activeSyncs.has(accountId);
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
  const lockName = `email-sync:${accountId}`;
  let lockOwner: string | null = null;
  let account: { address: string } | null = null;
  try {
    lockOwner = await acquireCronLock(lockName, ACCOUNT_TIMEOUT_MS + 60000);
    if (!lockOwner) {
      return {
        accountId,
        address: "",
        fetched: 0,
        created: 0,
        skipped: 0,
        error: "该邮箱正在同步中（其他实例）",
      };
    }
    account = await prisma.emailAccount.findUnique({
      where: { id: accountId },
      select: { address: true },
    });
    return await runWithTimeout(() => syncAccount(accountId), ACCOUNT_TIMEOUT_MS + 30000);
  } catch (error) {
    if (error instanceof TaskTimeoutError) {
      const message = `同步超时（>${ACCOUNT_TIMEOUT_MS + 30000}ms），已强制结束本轮`;
      apiConsole.error(`[EmailSync] ${account?.address ?? accountId} ${message}`);
      await prisma.emailAccount
        .update({ where: { id: accountId }, data: { lastSyncError: message } })
        .catch(() => undefined);
      return {
        accountId,
        address: account?.address ?? "",
        fetched: 0,
        created: 0,
        skipped: 0,
        error: message,
      };
    }
    throw error;
  } finally {
    if (lockOwner) {
      await releaseCronLock(lockName, lockOwner);
    }
    activeSyncs.delete(accountId);
  }
}

export async function syncAllEmailAccounts(adminRole?: string): Promise<EmailSyncAccountResult[]> {
  const accounts =
    adminRole && adminRole !== "owner"
      ? await prisma.emailAccount.findMany({
          where: { isEnabled: true, allowedRoles: { has: adminRole } },
          orderBy: { createdAt: "asc" },
        })
      : await getEnabledEmailAccounts();
  const results: EmailSyncAccountResult[] = [];
  const startedAt = Date.now();

  // 按最近同步时间升序轮转，避免单个慢账号每轮都占满预算导致后面的账号永远得不到同步。
  accounts.sort(
    (a, b) =>
      (a.lastSyncAt?.getTime() ?? 0) - (b.lastSyncAt?.getTime() ?? 0) ||
      a.address.localeCompare(b.address)
  );

  for (const account of accounts) {
    if (Date.now() - startedAt >= RUN_BUDGET_MS) {
      apiConsole.warn(
        `[EmailSync] 达到本轮运行上限 ${RUN_BUDGET_MS}ms，剩余 ${accounts.length - results.length} 个账号下一轮继续`
      );
      break;
    }
    try {
      results.push(await syncEmailAccountById(account.id));
    } catch (error) {
      const message = formatMailError(error, 400);
      apiConsole.error(`[EmailSync] ${account.address} 同步异常: ${message}`);
      await prisma.emailAccount
        .update({ where: { id: account.id }, data: { lastSyncError: message } })
        .catch(() => undefined);
      results.push({
        accountId: account.id,
        address: account.address,
        fetched: 0,
        created: 0,
        skipped: 0,
        error: message,
      });
    }
  }

  return results;
}

export async function setEmailMessageFlags(input: {
  accountId: string;
  folder: string;
  uid: bigint | null;
  seen?: boolean;
  flagged?: boolean;
}): Promise<boolean> {
  if (!input.uid) return false;
  if (input.seen === undefined && input.flagged === undefined) return false;
  const account = await prisma.emailAccount.findUnique({ where: { id: input.accountId } });
  if (!account || !account.isEnabled) return false;
  const state = await prisma.emailSyncState.findUnique({
    where: { accountId_folder: { accountId: input.accountId, folder: input.folder } },
    select: { imapPath: true },
  });
  const path = state?.imapPath ?? (input.folder === "INBOX" ? "INBOX" : null);
  if (!path) return false;
  const client = createClient(account);
  try {
    await client.connect();
    const lock = await client.getMailboxLock(path);
    try {
      if (input.seen !== undefined) {
        if (input.seen) {
          await client.messageFlagsAdd(String(input.uid), ["\\Seen"], { uid: true });
        } else {
          await client.messageFlagsRemove(String(input.uid), ["\\Seen"], { uid: true });
        }
      }
      if (input.flagged !== undefined) {
        if (input.flagged) {
          await client.messageFlagsAdd(String(input.uid), ["\\Flagged"], { uid: true });
        } else {
          await client.messageFlagsRemove(String(input.uid), ["\\Flagged"], { uid: true });
        }
      }
      return true;
    } finally {
      lock.release();
    }
  } catch (error) {
    apiConsole.warn("[EmailSync] 回写邮件状态失败:", formatMailError(error));
    return false;
  } finally {
    try {
      client.close();
    } catch {}
  }
}

export async function setEmailMessageSeen(input: {
  accountId: string;
  folder: string;
  uid: bigint | null;
  seen: boolean;
}): Promise<boolean> {
  return setEmailMessageFlags({
    accountId: input.accountId,
    folder: input.folder,
    uid: input.uid,
    seen: input.seen,
  });
}
