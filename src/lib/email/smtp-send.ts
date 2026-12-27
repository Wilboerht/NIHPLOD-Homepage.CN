import { randomUUID } from "crypto";
import nodemailer from "nodemailer";
import type { SendMailOptions, SentMessageInfo } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { ImapFlow } from "imapflow";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import {
  decryptAccountPassword,
  emailSignatureConfigFromSettings,
  getEmailSettings,
} from "@/lib/email/accounts";
import { buildSignedEmailBody, EMAIL_SIGNATURE_LOGO_PATH } from "@/lib/email/signature";
import { SITE_URL } from "@/lib/site-url";
import { isDangerousEmailAttachment, storeEmailAttachmentWithRetry } from "@/lib/email/attachments";
import { buildEmailSnippet } from "@/lib/email/render";
import { formatMailError } from "@/lib/email/errors";

export interface OutgoingAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface SendEmailInput {
  account: {
    id: string;
    address: string;
    displayName: string | null;
    username: string;
    passwordEnc: string;
    imapHost: string;
    imapPort: number;
    imapSecure: boolean;
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
  };
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html?: string | null;
  addSignature: boolean;
  inReplyToId?: string | null;
  internetMessageId?: string;
  attachments: OutgoingAttachment[];
}

export function createEmailMessageId(address: string): string {
  const domain = address.split("@")[1] || "nihplod.cn";
  return `<${randomUUID()}@${domain}>`;
}

export interface SendEmailResult {
  messageId: string;
  internetMessageId: string | null;
  /** 是否已成功写入本地已发送记录；false 表示 SMTP 已接收但本地留档失败，调用方不得重试发送。 */
  persisted?: boolean;
  rejectedRecipients?: string[];
}

function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

export async function persistSentEmailCopy(params: {
  input: SendEmailInput;
  body: { text: string; html: string | null };
  threading: { inReplyTo: string | null; references: string | null };
  internetMessageId: string;
  raw: Buffer | null;
  rejectedRecipients: string[];
  appendToSent?: boolean;
}): Promise<SendEmailResult> {
  const { input, body, threading, internetMessageId, raw, rejectedRecipients } = params;
  let message: { id: string } | null = null;
  try {
    message = await prisma.emailMessage.create({
      data: {
        accountId: input.account.id,
        folder: "SENT",
        uid: null,
        messageId: internetMessageId,
        inReplyTo: threading.inReplyTo,
        references: threading.references,
        subject: input.subject.slice(0, 2000),
        fromName: input.account.displayName,
        fromAddress: input.account.address,
        toAddresses: asJson(input.to.map((address) => ({ name: null, address }))),
        ccAddresses:
          input.cc.length > 0
            ? asJson(input.cc.map((address) => ({ name: null, address })))
            : undefined,
        bccAddresses:
          input.bcc.length > 0
            ? asJson(input.bcc.map((address) => ({ name: null, address })))
            : undefined,
        textBody: body.text,
        htmlBody: body.html,
        snippet: buildEmailSnippet(body.text, body.html),
        receivedAt: new Date(),
        isRead: true,
        isOutbound: true,
        sizeBytes: raw?.length ?? null,
      },
      select: { id: true },
    });
  } catch (error) {
    apiConsole.error(
      "[EmailSend] 邮件已发送但本地已发送记录写入失败（不会重试发送）:",
      formatMailError(error)
    );
    return {
      messageId: "",
      internetMessageId,
      persisted: false,
      ...(rejectedRecipients.length > 0 ? { rejectedRecipients } : {}),
    };
  }

  for (const attachment of input.attachments) {
    try {
      const stored = await storeEmailAttachmentWithRetry({
        accountId: input.account.id,
        messageKey: message.id,
        filename: attachment.filename,
        contentType: attachment.contentType,
        buffer: attachment.content,
      });
      await prisma.emailAttachment.create({
        data: {
          messageId: message.id,
          filename: attachment.filename.slice(0, 200),
          contentType: (attachment.contentType || "application/octet-stream").slice(0, 200),
          isDangerous: isDangerousEmailAttachment(attachment.filename, attachment.contentType),
          sizeBytes: attachment.content.length,
          storageKey: stored.storageKey,
        },
      });
    } catch (error) {
      apiConsole.error("[EmailSend] 发件附件留档失败:", formatMailError(error));
    }
  }

  if (raw && params.appendToSent !== false) {
    void appendToSentFolder(input.account, raw).catch((error) => {
      apiConsole.warn("[EmailSend] 已发送文件夹回写异常:", error);
    });
  }

  return {
    messageId: message.id,
    internetMessageId,
    persisted: true,
    ...(rejectedRecipients.length > 0 ? { rejectedRecipients } : {}),
  };
}

export async function repairSentEmailPersistence(
  input: SendEmailInput,
  internetMessageId: string
): Promise<SendEmailResult> {
  const settings = await getEmailSettings();
  const body = buildSignedEmailBody({
    text: input.text,
    html: input.html,
    addSignature: input.addSignature,
    config: emailSignatureConfigFromSettings(settings),
    logoUrl: `${SITE_URL}${EMAIL_SIGNATURE_LOGO_PATH}`,
  });
  const threading = await resolveThreading(input.inReplyToId, input.account.id);
  const mailOptions: SendMailOptions = {
    from: input.account.displayName
      ? `${input.account.displayName.replace(/[\r\n]+/g, " ").trim()} <${input.account.address}>`
      : input.account.address,
    messageId: internetMessageId,
    to: input.to,
    cc: input.cc.length > 0 ? input.cc : undefined,
    bcc: input.bcc.length > 0 ? input.bcc : undefined,
    subject: input.subject,
    text: body.text,
    html: body.html ?? undefined,
    inReplyTo: threading.inReplyTo ?? undefined,
    references: threading.references ?? undefined,
    attachments: input.attachments.map((attachment) => ({
      filename: attachment.filename,
      content: attachment.content,
      contentType: attachment.contentType,
    })),
  };
  let raw: Buffer | null = null;
  try {
    raw = await new MailComposer(mailOptions).compile().build();
  } catch (error) {
    apiConsole.warn("[EmailSend] 修复留档时生成邮件副本失败:", formatMailError(error));
  }
  return persistSentEmailCopy({
    input,
    body,
    threading,
    internetMessageId,
    raw,
    rejectedRecipients: [],
    appendToSent: false,
  });
}

async function resolveThreading(inReplyToId: string | null | undefined, accountId: string) {
  if (!inReplyToId) return { inReplyTo: null as string | null, references: null as string | null };
  const original = await prisma.emailMessage.findFirst({
    where: { id: inReplyToId, accountId },
    select: { messageId: true, references: true },
  });
  if (!original?.messageId) return { inReplyTo: null, references: null };
  const references = [original.references, original.messageId].filter(Boolean).join(" ");
  return { inReplyTo: original.messageId, references: references || null };
}

async function appendToSentFolder(account: SendEmailInput["account"], raw: Buffer): Promise<void> {
  const client = new ImapFlow({
    host: account.imapHost,
    port: account.imapPort,
    secure: account.imapSecure,
    auth: { user: account.username, pass: decryptAccountPassword(account) },
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });
  client.on("error", (error) => {
    apiConsole.warn("[EmailSend] IMAP 连接错误:", formatMailError(error));
  });
  try {
    await client.connect();
    const mailboxes = await client.list();
    const sent =
      mailboxes.find((mailbox) => mailbox.specialUse === "\\Sent") ??
      mailboxes.find((mailbox) => /sent|已发送/i.test(mailbox.path));
    if (!sent) return;
    await client.append(sent.path, raw, ["\\Seen"]);
  } catch (error) {
    apiConsole.warn("[EmailSend] 已发送文件夹回写失败:", formatMailError(error));
  } finally {
    try {
      client.close();
    } catch {}
  }
}

export async function sendEmailMessage(input: SendEmailInput): Promise<SendEmailResult> {
  const settings = await getEmailSettings();
  const body = buildSignedEmailBody({
    text: input.text,
    html: input.html,
    addSignature: input.addSignature,
    config: emailSignatureConfigFromSettings(settings),
    // 收件人客户端需通过公网加载 Logo（与 Co-data 使用同一品牌文件）
    logoUrl: `${SITE_URL}${EMAIL_SIGNATURE_LOGO_PATH}`,
  });
  const threading = await resolveThreading(input.inReplyToId, input.account.id);

  const displayName = input.account.displayName?.replace(/[\r\n]+/g, " ").trim();
  const from = displayName ? `${displayName} <${input.account.address}>` : input.account.address;
  const messageId = input.internetMessageId || createEmailMessageId(input.account.address);

  const mailOptions: SendMailOptions = {
    from,
    messageId,
    to: input.to,
    cc: input.cc.length > 0 ? input.cc : undefined,
    bcc: input.bcc.length > 0 ? input.bcc : undefined,
    subject: input.subject,
    text: body.text,
    html: body.html ?? undefined,
    inReplyTo: threading.inReplyTo ?? undefined,
    references: threading.references ?? undefined,
    attachments: input.attachments.map((attachment) => ({
      filename: attachment.filename,
      content: attachment.content,
      contentType: attachment.contentType,
    })),
  };

  const transporter = nodemailer.createTransport({
    host: input.account.smtpHost,
    port: input.account.smtpPort,
    secure: input.account.smtpSecure,
    auth: { user: input.account.username, pass: decryptAccountPassword(input.account) },
    connectionTimeout: 20000,
    greetingTimeout: 15000,
    socketTimeout: 60000,
  });

  let info: SentMessageInfo;
  try {
    info = await transporter.sendMail(mailOptions);
  } finally {
    transporter.close();
  }

  const rejectedRecipients = Array.isArray(info.rejected)
    ? info.rejected.map((entry) => String(entry))
    : [];
  const acceptedRecipients = Array.isArray(info.accepted) ? info.accepted : null;
  if (acceptedRecipients && acceptedRecipients.length === 0 && rejectedRecipients.length > 0) {
    throw new Error(`SMTP 拒绝了全部收件人：${rejectedRecipients.join(", ").slice(0, 200)}`);
  }
  if (rejectedRecipients.length > 0) {
    apiConsole.warn(
      `[EmailSend] SMTP 部分收件人被拒绝（已发送成功的不再重试）: ${rejectedRecipients
        .join(", ")
        .slice(0, 300)}`
    );
  }

  let raw: Buffer | null = null;
  try {
    const composer = new MailComposer(mailOptions);
    raw = await composer.compile().build();
  } catch (error) {
    apiConsole.warn("[EmailSend] 生成已发送副本失败:", formatMailError(error));
  }

  const internetMessageId = typeof info.messageId === "string" ? info.messageId : messageId;
  // 邮件已经离开本机进入 SMTP，后续本地留档失败绝不能抛错触发队列重试，否则会重复发信。
  let message: { id: string } | null = null;
  try {
    message = await prisma.emailMessage.create({
      data: {
        accountId: input.account.id,
        folder: "SENT",
        uid: null,
        messageId: internetMessageId,
        inReplyTo: threading.inReplyTo,
        references: threading.references,
        subject: input.subject.slice(0, 2000),
        fromName: input.account.displayName,
        fromAddress: input.account.address,
        toAddresses: asJson(input.to.map((address) => ({ name: null, address }))),
        ccAddresses:
          input.cc.length > 0
            ? asJson(input.cc.map((address) => ({ name: null, address })))
            : undefined,
        bccAddresses:
          input.bcc.length > 0
            ? asJson(input.bcc.map((address) => ({ name: null, address })))
            : undefined,
        textBody: body.text,
        htmlBody: body.html,
        snippet: buildEmailSnippet(body.text, body.html),
        receivedAt: new Date(),
        isRead: true,
        isOutbound: true,
        sizeBytes: raw?.length ?? null,
      },
      select: { id: true },
    });
  } catch (error) {
    apiConsole.error(
      "[EmailSend] 邮件已发送但本地已发送记录写入失败（不会重试发送）:",
      formatMailError(error)
    );
    return {
      messageId: "",
      internetMessageId,
      persisted: false,
      ...(rejectedRecipients.length > 0 ? { rejectedRecipients } : {}),
    };
  }

  for (const attachment of input.attachments) {
    try {
      const stored = await storeEmailAttachmentWithRetry({
        accountId: input.account.id,
        messageKey: message.id,
        filename: attachment.filename,
        contentType: attachment.contentType,
        buffer: attachment.content,
      });
      await prisma.emailAttachment.create({
        data: {
          messageId: message.id,
          filename: attachment.filename.slice(0, 200),
          contentType: (attachment.contentType || "application/octet-stream").slice(0, 200),
          isDangerous: isDangerousEmailAttachment(attachment.filename, attachment.contentType),
          sizeBytes: attachment.content.length,
          storageKey: stored.storageKey,
        },
      });
    } catch (error) {
      apiConsole.error("[EmailSend] 发件附件留档失败:", formatMailError(error));
    }
  }

  if (raw) {
    void appendToSentFolder(input.account, raw).catch((error) => {
      apiConsole.warn("[EmailSend] 已发送文件夹回写异常:", formatMailError(error));
    });
  }

  return {
    messageId: message.id,
    internetMessageId,
    persisted: true,
    ...(rejectedRecipients.length > 0 ? { rejectedRecipients } : {}),
  };
}
