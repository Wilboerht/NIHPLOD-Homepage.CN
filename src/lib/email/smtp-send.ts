import { randomUUID } from "crypto";
import nodemailer from "nodemailer";
import type { SendMailOptions, SentMessageInfo } from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { ImapFlow } from "imapflow";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { decryptAccountPassword, getEmailSettings } from "@/lib/email/accounts";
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
    signatureText: string | null;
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
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function buildSignature(
  account: SendEmailInput["account"],
  settingsSignature: string | null | undefined
) {
  return (account.signatureText?.trim() || settingsSignature?.trim() || "").trim();
}

function buildBody(
  text: string,
  html: string | null | undefined,
  signature: string,
  addSignature: boolean
) {
  if (!addSignature || !signature) {
    return { text, html: html || null };
  }
  const textBody = `${text}\n\n-- \n${signature}`;
  const signatureHtml = signature
    .split(/\r?\n/)
    .map((line) => escapeHtml(line))
    .join("<br>");
  const htmlBody = html
    ? `${html}<div style="margin-top:16px;color:#666">-- <br>${signatureHtml}</div>`
    : null;
  return { text: textBody, html: htmlBody };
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
  const signature = buildSignature(input.account, settings.signatureText);
  const body = buildBody(input.text, input.html, signature, input.addSignature);
  const threading = await resolveThreading(input.inReplyToId, input.account.id);

  const from = input.account.displayName
    ? `${input.account.displayName} <${input.account.address}>`
    : input.account.address;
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

  let raw: Buffer | null = null;
  try {
    const composer = new MailComposer(mailOptions);
    raw = await composer.compile().build();
  } catch (error) {
    apiConsole.warn("[EmailSend] 生成已发送副本失败:", formatMailError(error));
  }

  const internetMessageId = typeof info.messageId === "string" ? info.messageId : messageId;
  const message = await prisma.emailMessage.create({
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
    void appendToSentFolder(input.account, raw);
  }

  return { messageId: message.id, internetMessageId };
}
