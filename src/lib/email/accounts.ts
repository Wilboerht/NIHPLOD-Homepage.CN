import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import { prisma } from "@/lib/prisma";
import { decryptEmailSecret, encryptEmailSecret } from "@/lib/email/credentials";
import {
  isAllowedMailHost,
  isValidEmailAddress,
  isValidMailPort,
  normalizeEmailAddress,
} from "@/lib/email/address";

function envPort(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 && value <= 65535 ? value : fallback;
}

export const EMAIL_PROVIDER = "aliyun-enterprise-mail";
export const DEFAULT_IMAP_HOST =
  process.env.EMAIL_DEFAULT_IMAP_HOST?.trim() || "imap.qiye.aliyun.com";
export const DEFAULT_IMAP_PORT = envPort("EMAIL_DEFAULT_IMAP_PORT", 993);
export const DEFAULT_SMTP_HOST =
  process.env.EMAIL_DEFAULT_SMTP_HOST?.trim() || "smtp.qiye.aliyun.com";
export const DEFAULT_SMTP_PORT = envPort("EMAIL_DEFAULT_SMTP_PORT", 465);
export const EMAIL_NOTIFY_TARGETS = ["main", "ops"] as const;

export type EmailNotifyTarget = (typeof EMAIL_NOTIFY_TARGETS)[number];

export interface EmailAccountInput {
  address: string;
  displayName?: string | null;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  username?: string | null;
  password?: string | null;
  isEnabled?: boolean;
  isDefaultSender?: boolean;
  signatureText?: string | null;
  notifyEnabled?: boolean;
  notifyTargets?: string[];
}

export interface EmailConnectionTestResult {
  imap: { ok: boolean; error?: string };
  smtp: { ok: boolean; error?: string };
}

function sanitizeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/[\r\n]+/g, " ").slice(0, 300);
}

function normalizeNotifyTargets(targets: string[] | undefined): string[] {
  const allowed = new Set<string>(EMAIL_NOTIFY_TARGETS);
  const normalized = (targets ?? ["main"]).map((target) => target.trim().toLowerCase());
  const result = Array.from(new Set(normalized.filter((target) => allowed.has(target))));
  return result.length > 0 ? result : ["main"];
}

export function validateEmailAccountInput(
  input: EmailAccountInput,
  options: { requirePassword: boolean }
): string | null {
  const address = normalizeEmailAddress(input.address);
  if (!isValidEmailAddress(address)) return "邮箱地址格式不正确";
  const username = normalizeEmailAddress(input.username || address);
  if (!isValidEmailAddress(username)) return "登录账号格式不正确";
  const imapHost = (input.imapHost || DEFAULT_IMAP_HOST).trim();
  const smtpHost = (input.smtpHost || DEFAULT_SMTP_HOST).trim();
  if (!isAllowedMailHost(imapHost) || !isAllowedMailHost(smtpHost))
    return "邮件服务器地址不在允许范围内";
  const imapPort = input.imapPort ?? DEFAULT_IMAP_PORT;
  const smtpPort = input.smtpPort ?? DEFAULT_SMTP_PORT;
  if (!isValidMailPort(imapPort) || !isValidMailPort(smtpPort)) return "邮件服务器端口不正确";
  if (options.requirePassword && (!input.password || input.password.length === 0))
    return "请输入邮箱密码";
  if (input.password && input.password.length > 512) return "邮箱密码过长";
  return null;
}

export function serializeEmailAccount(account: {
  id: string;
  address: string;
  displayName: string | null;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  username: string;
  isEnabled: boolean;
  isDefaultSender: boolean;
  signatureText: string | null;
  notifyEnabled: boolean;
  notifyTargets: string[];
  lastSyncAt: Date | null;
  lastSyncError: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: account.id,
    address: account.address,
    displayName: account.displayName,
    imapHost: account.imapHost,
    imapPort: account.imapPort,
    imapSecure: account.imapSecure,
    smtpHost: account.smtpHost,
    smtpPort: account.smtpPort,
    smtpSecure: account.smtpSecure,
    username: account.username,
    isEnabled: account.isEnabled,
    isDefaultSender: account.isDefaultSender,
    signatureText: account.signatureText,
    notifyEnabled: account.notifyEnabled,
    notifyTargets: account.notifyTargets,
    lastSyncAt: account.lastSyncAt?.toISOString() ?? null,
    lastSyncError: account.lastSyncError,
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
  };
}

export async function listEmailAccounts() {
  return prisma.emailAccount.findMany({
    orderBy: [{ isDefaultSender: "desc" }, { address: "asc" }],
  });
}

export async function getEmailAccountById(id: string) {
  return prisma.emailAccount.findUnique({ where: { id } });
}

export async function getEnabledEmailAccounts() {
  return prisma.emailAccount.findMany({
    where: { isEnabled: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function getDefaultSenderAccount() {
  const preferred = await prisma.emailAccount.findFirst({
    where: { isEnabled: true, isDefaultSender: true },
  });
  if (preferred) return preferred;
  return prisma.emailAccount.findFirst({
    where: { isEnabled: true },
    orderBy: { createdAt: "asc" },
  });
}

export async function createEmailAccount(input: EmailAccountInput, adminId: string) {
  const address = normalizeEmailAddress(input.address);
  const data = {
    address,
    displayName: input.displayName?.trim() || null,
    imapHost: (input.imapHost || DEFAULT_IMAP_HOST).trim(),
    imapPort: input.imapPort ?? DEFAULT_IMAP_PORT,
    imapSecure: input.imapSecure ?? true,
    smtpHost: (input.smtpHost || DEFAULT_SMTP_HOST).trim(),
    smtpPort: input.smtpPort ?? DEFAULT_SMTP_PORT,
    smtpSecure: input.smtpSecure ?? true,
    username: normalizeEmailAddress(input.username || address),
    passwordEnc: encryptEmailSecret(input.password ?? ""),
    isEnabled: input.isEnabled ?? true,
    isDefaultSender: input.isDefaultSender ?? false,
    signatureText: input.signatureText?.trim() || null,
    notifyEnabled: input.notifyEnabled ?? true,
    notifyTargets: normalizeNotifyTargets(input.notifyTargets),
    createdByAdminId: adminId,
  };

  return prisma.$transaction(async (tx) => {
    if (data.isDefaultSender) {
      await tx.emailAccount.updateMany({ data: { isDefaultSender: false } });
    }
    return tx.emailAccount.create({ data });
  });
}

export async function updateEmailAccount(id: string, input: EmailAccountInput, adminId: string) {
  const existing = await prisma.emailAccount.findUnique({ where: { id } });
  if (!existing) return null;

  const address = normalizeEmailAddress(input.address);
  const updateData: Record<string, unknown> = {
    address,
    displayName: input.displayName?.trim() || null,
    imapHost: (input.imapHost || DEFAULT_IMAP_HOST).trim(),
    imapPort: input.imapPort ?? DEFAULT_IMAP_PORT,
    imapSecure: input.imapSecure ?? true,
    smtpHost: (input.smtpHost || DEFAULT_SMTP_HOST).trim(),
    smtpPort: input.smtpPort ?? DEFAULT_SMTP_PORT,
    smtpSecure: input.smtpSecure ?? true,
    username: normalizeEmailAddress(input.username || address),
    isEnabled: input.isEnabled ?? existing.isEnabled,
    isDefaultSender: input.isDefaultSender ?? existing.isDefaultSender,
    signatureText: input.signatureText?.trim() || null,
    notifyEnabled: input.notifyEnabled ?? existing.notifyEnabled,
    notifyTargets: normalizeNotifyTargets(input.notifyTargets ?? existing.notifyTargets),
    createdByAdminId: adminId,
  };
  if (input.password) {
    updateData.passwordEnc = encryptEmailSecret(input.password);
  }

  return prisma.$transaction(async (tx) => {
    if (updateData.isDefaultSender === true) {
      await tx.emailAccount.updateMany({
        where: { id: { not: id } },
        data: { isDefaultSender: false },
      });
    }
    return tx.emailAccount.update({ where: { id }, data: updateData });
  });
}

export function decryptAccountPassword(account: { passwordEnc: string }): string {
  return decryptEmailSecret(account.passwordEnc);
}

export async function testEmailConnection(input: {
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  username: string;
  password: string;
}): Promise<EmailConnectionTestResult> {
  const result: EmailConnectionTestResult = { imap: { ok: false }, smtp: { ok: false } };

  const client = new ImapFlow({
    host: input.imapHost,
    port: input.imapPort,
    secure: input.imapSecure,
    auth: { user: input.username, pass: input.password },
    logger: false,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });
  try {
    await client.connect();
    result.imap.ok = true;
  } catch (error) {
    result.imap.error = sanitizeError(error);
  } finally {
    await client.logout().catch(() => undefined);
  }

  const transporter = nodemailer.createTransport({
    host: input.smtpHost,
    port: input.smtpPort,
    secure: input.smtpSecure,
    auth: { user: input.username, pass: input.password },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });
  try {
    await transporter.verify();
    result.smtp.ok = true;
  } catch (error) {
    result.smtp.error = sanitizeError(error);
  } finally {
    transporter.close();
  }

  return result;
}

export async function testEmailAccountById(id: string): Promise<EmailConnectionTestResult | null> {
  const account = await prisma.emailAccount.findUnique({ where: { id } });
  if (!account) return null;
  return testEmailConnection({
    imapHost: account.imapHost,
    imapPort: account.imapPort,
    imapSecure: account.imapSecure,
    smtpHost: account.smtpHost,
    smtpPort: account.smtpPort,
    smtpSecure: account.smtpSecure,
    username: account.username,
    password: decryptAccountPassword(account),
  });
}

export async function getEmailSettings() {
  const settings = await prisma.emailSettings.findUnique({ where: { id: "default" } });
  return (
    settings ?? { id: "default", signatureText: null, updatedByAdminId: null, updatedAt: null }
  );
}

export async function updateEmailSettings(signatureText: string | null, adminId: string) {
  return prisma.emailSettings.upsert({
    where: { id: "default" },
    create: {
      id: "default",
      signatureText: signatureText?.trim() || null,
      updatedByAdminId: adminId,
    },
    update: { signatureText: signatureText?.trim() || null, updatedByAdminId: adminId },
  });
}

export async function getEmailAdminCredential() {
  return prisma.emailAdminCredential.findUnique({ where: { provider: EMAIL_PROVIDER } });
}

export async function upsertEmailAdminCredential(input: {
  account: string;
  password?: string | null;
  consoleUrl?: string | null;
  adminId: string;
}) {
  const account = normalizeEmailAddress(input.account);
  const consoleUrl = (input.consoleUrl?.trim() || "https://qiye.aliyun.com/").slice(0, 500);
  const existing = await getEmailAdminCredential();
  const passwordEnc = input.password ? encryptEmailSecret(input.password) : existing?.passwordEnc;
  if (!passwordEnc) throw new Error("EMAIL_ADMIN_PASSWORD_REQUIRED");

  return prisma.emailAdminCredential.upsert({
    where: { provider: EMAIL_PROVIDER },
    create: {
      provider: EMAIL_PROVIDER,
      consoleUrl,
      account,
      passwordEnc,
      updatedByAdminId: input.adminId,
    },
    update: {
      consoleUrl,
      account,
      passwordEnc,
      updatedByAdminId: input.adminId,
    },
  });
}

export function decryptEmailAdminPassword(credential: { passwordEnc: string }): string {
  return decryptEmailSecret(credential.passwordEnc);
}
