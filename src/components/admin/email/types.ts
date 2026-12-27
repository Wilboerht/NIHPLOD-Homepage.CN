export type EmailStepUpRunner = <T>(action: () => Promise<T>) => Promise<T | null>;

export interface EmailAccountSummary {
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
  lastSyncAt: string | null;
  lastSyncError: string | null;
  lastSyncErrorAt: string | null;
  syncFailureCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface EmailListItem {
  id: string;
  accountId: string;
  accountAddress: string;
  subject: string;
  fromName: string | null;
  fromAddress: string;
  snippet: string | null;
  receivedAt: string;
  isRead: boolean;
  isStarred: boolean;
  isOutbound: boolean;
  isBounce: boolean;
  threadId?: string | null;
  attachmentCount: number;
}

export interface EmailAddress {
  name?: string | null;
  address?: string | null;
}

export interface EmailAttachmentSummary {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  isInline?: boolean;
  isDangerous?: boolean;
  scanStatus?: "SKIPPED" | "CLEAN" | "INFECTED" | "ERROR";
  scanSignature?: string | null;
  blocked?: boolean;
}

export interface EmailDetail {
  message: {
    id: string;
    accountId: string;
    accountAddress: string;
    folder: string;
    subject: string;
    fromName: string | null;
    fromAddress: string;
    to: EmailAddress[];
    cc: EmailAddress[];
    bcc: EmailAddress[];
    replyTo: string | null;
    receivedAt: string;
    isRead: boolean;
    isStarred: boolean;
    isOutbound: boolean;
    isBounce: boolean;
    /** 超过单附件同步上限、未保存到本地的附件名 */
    skippedAttachments: string[];
    inReplyTo: string | null;
    hasRemoteImages: boolean;
    textBody: string | null;
  };
  attachments: EmailAttachmentSummary[];
}

export interface EmailThreadItem {
  id: string;
  folder: string;
  subject: string;
  fromName: string | null;
  fromAddress: string;
  snippet: string | null;
  receivedAt: string;
  isRead: boolean;
  isOutbound: boolean;
  attachmentCount: number;
  isCurrent: boolean;
}

export interface EmailDraftItem {
  id: string;
  accountId: string;
  accountAddress: string;
  accountName: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string;
  addSignature: boolean;
  inReplyToId: string | null;
  attachments: {
    id: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
    isDangerous: boolean;
  }[];
  createdAt: string;
  updatedAt: string;
}

export interface EmailSettings {
  /** 旧版纯文本签名（已弃用，仅为兼容保留） */
  signatureText: string | null;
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
  updatedAt: string | null;
}

export interface EmailSendJobItem {
  id: string;
  status: "PENDING" | "PROCESSING" | "SENT" | "PARTIAL" | "SENT_UNPERSISTED" | "FAILED";
  subject: string;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  messageId: string | null;
  internetMessageId: string | null;
  account: { address: string; displayName: string | null };
  attachmentCount: number;
  hasDangerousAttachment: boolean;
}

export interface EmailAdminCredentialInfo {
  provider: string;
  account: string;
  consoleUrl: string;
  configured: boolean;
  updatedAt: string | null;
}
