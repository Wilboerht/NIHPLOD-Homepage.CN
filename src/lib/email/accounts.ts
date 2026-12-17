import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { decryptEmailSecret, encryptEmailSecret } from "@/lib/email/credentials";
import {
  isAllowedMailHost,
  isValidEmailAddress,
  isValidMailPort,
  normalizeEmailAddress,
} from "@/lib/email/address";
import { formatMailError } from "@/lib/email/errors";
import { EMAIL_ACCOUNT_ROLES } from "@/lib/email/access";
import {
  DEFAULT_EMAIL_SIGNATURE,
  normalizeSignatureAccent,
  type EmailSignatureConfig,
} from "@/lib/email/signature";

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
  allowedRoles?: string[];
}

export interface EmailConnectionTestResult {
  imap: { ok: boolean; error?: string };
  smtp: { ok: boolean; error?: string };
}

function normalizeNotifyTargets(targets: string[] | undefined): string[] {
  if (targets === undefined) return ["main", "ops"];
  const allowed = new Set<string>(EMAIL_NOTIFY_TARGETS);
  const normalized = targets.map((target) => target.trim().toLowerCase());
  // 显式传空数组表示关闭企微推送；不能回退成默认群，否则用户无法关闭通知。
  return Array.from(new Set(normalized.filter((target) => allowed.has(target))));
}

function normalizeAllowedRoles(roles: string[] | undefined, fallback: string[]): string[] {
  const allowed = new Set<string>(EMAIL_ACCOUNT_ROLES);
  const normalized = (roles ?? fallback).map((role) => role.trim().toLowerCase());
  const result = Array.from(new Set(normalized.filter((role) => allowed.has(role))));
  return result;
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
  allowedRoles: string[];
  lastSyncAt: Date | null;
  lastSyncError: string | null;
  lastSyncErrorAt: Date | null;
  syncFailureCount: number;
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
    allowedRoles: account.allowedRoles,
    lastSyncAt: account.lastSyncAt?.toISOString() ?? null,
    lastSyncError: account.lastSyncError,
    lastSyncErrorAt: account.lastSyncErrorAt?.toISOString() ?? null,
    syncFailureCount: account.syncFailureCount,
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
  };
}

export async function listEmailAccounts(adminRole?: string) {
  return prisma.emailAccount.findMany({
    where: adminRole && adminRole !== "owner" ? { allowedRoles: { has: adminRole } } : undefined,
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

async function withEmailTransaction<T>(
  tx: Prisma.TransactionClient | undefined,
  fn: (db: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  if (tx) return fn(tx);
  return prisma.$transaction(fn);
}

export async function createEmailAccount(
  input: EmailAccountInput,
  adminId: string,
  tx?: Prisma.TransactionClient
) {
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
    isDefaultSender: (input.isDefaultSender ?? false) && (input.isEnabled ?? true),
    signatureText: input.signatureText?.trim() || null,
    notifyEnabled: input.notifyEnabled ?? true,
    notifyTargets: normalizeNotifyTargets(input.notifyTargets),
    allowedRoles: normalizeAllowedRoles(input.allowedRoles, ["admin", "ops", "support"]),
    createdByAdminId: adminId,
  };

  return withEmailTransaction(tx, async (db) => {
    if (data.isDefaultSender) {
      await db.emailAccount.updateMany({ data: { isDefaultSender: false } });
    }
    return db.emailAccount.create({ data });
  });
}

export async function updateEmailAccount(
  id: string,
  input: EmailAccountInput,
  adminId: string,
  tx?: Prisma.TransactionClient
) {
  const address = normalizeEmailAddress(input.address);

  return withEmailTransaction(tx, async (db) => {
    const existing = await db.emailAccount.findUnique({ where: { id } });
    if (!existing) return null;

    const nextEnabled = input.isEnabled ?? existing.isEnabled;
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
      isEnabled: nextEnabled,
      isDefaultSender: (input.isDefaultSender ?? existing.isDefaultSender) && nextEnabled,
      // 已弃用的按邮箱签名：请求未提供时保留原值，避免编辑账号时清空历史数据
      signatureText:
        input.signatureText === undefined
          ? existing.signatureText
          : input.signatureText?.trim() || null,
      notifyEnabled: input.notifyEnabled ?? existing.notifyEnabled,
      notifyTargets: normalizeNotifyTargets(input.notifyTargets ?? existing.notifyTargets),
      allowedRoles: normalizeAllowedRoles(input.allowedRoles, existing.allowedRoles),
    };
    if (input.password) {
      updateData.passwordEnc = encryptEmailSecret(input.password);
    }

    if (updateData.isDefaultSender === true) {
      await db.emailAccount.updateMany({
        where: { id: { not: id } },
        data: { isDefaultSender: false },
      });
    }
    return db.emailAccount.update({ where: { id }, data: updateData });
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
  client.on("error", (error) => {
    apiConsole.warn("[EmailIMAP] 测试连接错误:", formatMailError(error));
  });
  try {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      if (!client.mailbox) throw new Error("无法打开 INBOX");
    } finally {
      lock.release();
    }
    result.imap.ok = true;
  } catch (error) {
    result.imap.error = formatMailError(error);
  } finally {
    try {
      client.close();
    } catch {}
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
    result.smtp.error = formatMailError(error);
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
    settings ?? {
      id: "default",
      signatureText: null as string | null,
      signatureEnabled: DEFAULT_EMAIL_SIGNATURE.enabled,
      brandName: DEFAULT_EMAIL_SIGNATURE.brandName,
      tagline: DEFAULT_EMAIL_SIGNATURE.tagline,
      website: DEFAULT_EMAIL_SIGNATURE.website,
      contactEmail: DEFAULT_EMAIL_SIGNATURE.contactEmail,
      contactPhone: DEFAULT_EMAIL_SIGNATURE.contactPhone,
      contactWechat: DEFAULT_EMAIL_SIGNATURE.contactWechat,
      address: DEFAULT_EMAIL_SIGNATURE.address,
      footerText: DEFAULT_EMAIL_SIGNATURE.footerText,
      accentColor: DEFAULT_EMAIL_SIGNATURE.accentColor,
      updatedByAdminId: null as string | null,
      updatedAt: null as Date | null,
    }
  );
}

export interface EmailSignatureSettingsInput {
  signatureEnabled: boolean;
  brandName: string;
  tagline: string;
  website: string;
  contactEmail: string;
  contactPhone: string;
  contactWechat: string;
  address: string;
  footerText: string;
  accentColor: string;
}

export async function updateEmailSettings(
  input: EmailSignatureSettingsInput,
  adminId: string,
  tx?: Prisma.TransactionClient
) {
  const data = {
    signatureEnabled: input.signatureEnabled,
    brandName: input.brandName.trim(),
    tagline: input.tagline.trim(),
    website: input.website.trim(),
    contactEmail: input.contactEmail.trim(),
    contactPhone: input.contactPhone.trim(),
    contactWechat: input.contactWechat.trim(),
    address: input.address.trim(),
    footerText: input.footerText.trim(),
    accentColor: normalizeSignatureAccent(input.accentColor),
    updatedByAdminId: adminId,
  };
  return withEmailTransaction(tx, async (db) =>
    db.emailSettings.upsert({
      where: { id: "default" },
      create: { id: "default", ...data },
      update: data,
    })
  );
}

/** 把邮件设置转换为签名渲染配置（与 Co-data 字段一一对应）。 */
export function emailSignatureConfigFromSettings(settings: {
  signatureEnabled: boolean;
  brandName: string;
  tagline: string;
  website: string;
  contactEmail: string;
  contactPhone: string;
  contactWechat: string;
  address: string;
  footerText: string;
  accentColor: string;
}): EmailSignatureConfig {
  return {
    enabled: settings.signatureEnabled,
    brandName: settings.brandName,
    tagline: settings.tagline,
    website: settings.website,
    contactEmail: settings.contactEmail,
    contactPhone: settings.contactPhone,
    contactWechat: settings.contactWechat,
    address: settings.address,
    footerText: settings.footerText,
    accentColor: settings.accentColor,
  };
}

export async function getEmailAdminCredential() {
  return prisma.emailAdminCredential.findUnique({ where: { provider: EMAIL_PROVIDER } });
}

export function sanitizeEmailConsoleUrl(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed.slice(0, 500) : "https://qiye.aliyun.com/";
}

export async function upsertEmailAdminCredential(input: {
  account: string;
  password?: string | null;
  consoleUrl?: string | null;
  adminId: string;
}) {
  const account = normalizeEmailAddress(input.account);
  const consoleUrl = sanitizeEmailConsoleUrl(input.consoleUrl);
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
