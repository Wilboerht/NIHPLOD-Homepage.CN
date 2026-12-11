import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { canAccessEmailAccount } from "@/lib/email/access";
import {
  deleteEmailAttachmentObjectWithRetry,
  isDangerousEmailAttachment,
  sanitizeEmailAttachmentFilename,
  storeEmailAttachmentWithRetry,
} from "@/lib/email/attachments";

export interface EmailDraftInput {
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string | null;
  addSignature: boolean;
  inReplyToId: string | null;
}

export interface EmailDraftActor {
  id: string;
  email: string;
  name: string;
  role: string;
}

function asArray(value: Prisma.JsonValue | null): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

export async function listEmailDrafts(admin: EmailDraftActor) {
  const drafts = await prisma.emailDraft.findMany({
    where: {
      adminId: admin.id,
      ...(admin.role === "owner" ? {} : { account: { allowedRoles: { has: admin.role } } }),
    },
    orderBy: { updatedAt: "desc" },
    take: 50,
    include: {
      account: { select: { address: true, displayName: true } },
      attachments: { orderBy: { createdAt: "asc" } },
    },
  });
  return drafts.map(serializeEmailDraft);
}

export async function getEmailDraft(id: string, admin: EmailDraftActor) {
  const draft = await prisma.emailDraft.findUnique({
    where: { id },
    include: {
      account: { select: { address: true, displayName: true, allowedRoles: true } },
      attachments: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!draft) return null;
  if (draft.adminId && draft.adminId !== admin.id) return null;
  if (!canAccessEmailAccount(admin.role, draft.account.allowedRoles)) return null;
  return serializeEmailDraft(draft);
}

export async function createEmailDraft(input: EmailDraftInput, admin: EmailDraftActor) {
  const account = await prisma.emailAccount.findUnique({
    where: { id: input.accountId },
    select: { allowedRoles: true, isEnabled: true },
  });
  if (!account || !account.isEnabled) return { error: "邮箱不可用" as const };
  if (!canAccessEmailAccount(admin.role, account.allowedRoles)) {
    return { error: "无权使用该邮箱" as const };
  }

  const draft = await prisma.emailDraft.create({
    data: {
      accountId: input.accountId,
      adminId: admin.id,
      toAddresses: input.to,
      ccAddresses: input.cc.length > 0 ? input.cc : undefined,
      bccAddresses: input.bcc.length > 0 ? input.bcc : undefined,
      subject: input.subject,
      textBody: input.text || null,
      htmlBody: input.html,
      addSignature: input.addSignature,
      inReplyToId: input.inReplyToId,
    },
    include: {
      account: { select: { address: true, displayName: true } },
      attachments: true,
    },
  });
  return { draft: serializeEmailDraft(draft) };
}

export async function updateEmailDraft(id: string, input: EmailDraftInput, admin: EmailDraftActor) {
  const existing = await prisma.emailDraft.findUnique({
    where: { id },
    include: {
      account: { select: { allowedRoles: true } },
      attachments: true,
    },
  });
  if (!existing) return { error: "NOT_FOUND" as const };
  if (existing.adminId && existing.adminId !== admin.id) return { error: "NOT_FOUND" as const };
  if (!canAccessEmailAccount(admin.role, existing.account.allowedRoles)) {
    return { error: "FORBIDDEN" as const };
  }

  const account = await prisma.emailAccount.findUnique({
    where: { id: input.accountId },
    select: { allowedRoles: true, isEnabled: true },
  });
  if (!account || !account.isEnabled) return { error: "邮箱不可用" as const };
  if (!canAccessEmailAccount(admin.role, account.allowedRoles)) {
    return { error: "无权使用该邮箱" as const };
  }

  const draft = await prisma.emailDraft.update({
    where: { id },
    data: {
      accountId: input.accountId,
      toAddresses: input.to,
      ccAddresses: input.cc.length > 0 ? input.cc : undefined,
      bccAddresses: input.bcc.length > 0 ? input.bcc : undefined,
      subject: input.subject,
      textBody: input.text || null,
      htmlBody: input.html,
      addSignature: input.addSignature,
      inReplyToId: input.inReplyToId,
    },
    include: {
      account: { select: { address: true, displayName: true } },
      attachments: true,
    },
  });
  return { draft: serializeEmailDraft(draft) };
}

export async function deleteEmailDraft(id: string, admin: EmailDraftActor) {
  const existing = await prisma.emailDraft.findUnique({
    where: { id },
    include: {
      account: { select: { allowedRoles: true } },
      attachments: true,
    },
  });
  if (!existing) return false;
  if (existing.adminId && existing.adminId !== admin.id) return false;
  if (!canAccessEmailAccount(admin.role, existing.account.allowedRoles)) return false;
  await prisma.emailDraft.delete({ where: { id } });
  for (const attachment of existing.attachments) {
    await deleteEmailAttachmentObjectWithRetry(attachment.storageKey).catch(() => undefined);
  }
  return true;
}

export async function replaceEmailDraftAttachments(
  draftId: string,
  files: { filename: string; contentType: string; content: Buffer }[],
  admin: EmailDraftActor
) {
  const existing = await prisma.emailDraft.findUnique({
    where: { id: draftId },
    include: {
      account: { select: { allowedRoles: true } },
      attachments: true,
    },
  });
  if (!existing) return { error: "NOT_FOUND" as const };
  if (existing.adminId && existing.adminId !== admin.id) return { error: "NOT_FOUND" as const };
  if (!canAccessEmailAccount(admin.role, existing.account.allowedRoles)) {
    return { error: "FORBIDDEN" as const };
  }

  const messageKey = `draft-${draftId}`;
  const stored: {
    filename: string;
    contentType: string;
    sizeBytes: number;
    storageKey: string;
    isDangerous: boolean;
  }[] = [];
  try {
    for (const file of files) {
      const filename = sanitizeEmailAttachmentFilename(file.filename);
      const contentType = file.contentType || "application/octet-stream";
      const { storageKey } = await storeEmailAttachmentWithRetry({
        accountId: existing.accountId,
        messageKey,
        filename,
        contentType,
        buffer: file.content,
      });
      stored.push({
        filename,
        contentType,
        sizeBytes: file.content.length,
        storageKey,
        isDangerous: isDangerousEmailAttachment(filename, contentType),
      });
    }

    await prisma.$transaction(async (tx) => {
      await tx.emailDraftAttachment.deleteMany({ where: { draftId } });
      if (stored.length > 0) {
        await tx.emailDraftAttachment.createMany({
          data: stored.map((attachment) => ({ draftId, ...attachment })),
        });
      }
      await tx.emailDraft.update({ where: { id: draftId }, data: { updatedAt: new Date() } });
    });

    for (const attachment of existing.attachments) {
      await deleteEmailAttachmentObjectWithRetry(attachment.storageKey).catch(() => undefined);
    }

    const draft = await getEmailDraft(draftId, admin);
    return draft ? { draft } : { error: "NOT_FOUND" as const };
  } catch (error) {
    for (const attachment of stored) {
      await deleteEmailAttachmentObjectWithRetry(attachment.storageKey).catch(() => undefined);
    }
    throw error;
  }
}

export async function cleanupEmailDrafts(days = 180): Promise<number> {
  if (days <= 0) return 0;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const drafts = await prisma.emailDraft.findMany({
    where: { updatedAt: { lt: cutoff } },
    select: { id: true, attachments: { select: { storageKey: true } } },
    take: 200,
  });
  if (drafts.length === 0) return 0;

  // 附件对象删除成功后才删草稿；失败保留到下一轮重试，减少孤儿私有文件
  let deleted = 0;
  for (const draft of drafts) {
    let storageCleaned = true;
    for (const attachment of draft.attachments) {
      if (!(await deleteEmailAttachmentObjectWithRetry(attachment.storageKey))) {
        storageCleaned = false;
      }
    }
    if (!storageCleaned) continue;
    try {
      await prisma.emailDraft.delete({ where: { id: draft.id } });
      deleted += 1;
    } catch {
      // 并发删除时忽略
    }
  }
  return deleted;
}

export async function consumeEmailDraft(id: string, admin: EmailDraftActor) {
  try {
    return await deleteEmailDraft(id, admin);
  } catch {
    return false;
  }
}

function serializeEmailDraft(draft: {
  id: string;
  accountId: string;
  toAddresses: Prisma.JsonValue;
  ccAddresses: Prisma.JsonValue | null;
  bccAddresses: Prisma.JsonValue | null;
  subject: string;
  textBody: string | null;
  htmlBody: string | null;
  addSignature: boolean;
  inReplyToId: string | null;
  createdAt: Date;
  updatedAt: Date;
  account: { address: string; displayName: string | null };
  attachments: {
    id: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
    isDangerous: boolean;
    createdAt: Date;
  }[];
}) {
  return {
    id: draft.id,
    accountId: draft.accountId,
    accountAddress: draft.account.address,
    accountName: draft.account.displayName,
    to: asArray(draft.toAddresses),
    cc: asArray(draft.ccAddresses),
    bcc: asArray(draft.bccAddresses),
    subject: draft.subject,
    text: draft.textBody ?? "",
    html: draft.htmlBody ?? "",
    addSignature: draft.addSignature,
    inReplyToId: draft.inReplyToId,
    attachments: draft.attachments.map((attachment) => ({
      id: attachment.id,
      filename: attachment.filename,
      contentType: attachment.contentType,
      sizeBytes: attachment.sizeBytes,
      isDangerous: attachment.isDangerous,
    })),
    createdAt: draft.createdAt.toISOString(),
    updatedAt: draft.updatedAt.toISOString(),
  };
}
