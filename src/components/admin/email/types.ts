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
  lastSyncAt: string | null;
  lastSyncError: string | null;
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
    inReplyTo: string | null;
    renderedHtml: string;
    textBody: string | null;
  };
  attachments: EmailAttachmentSummary[];
}

export interface EmailSettings {
  signatureText: string | null;
  updatedAt: string | null;
}

export interface EmailAdminCredentialInfo {
  provider: string;
  account: string;
  consoleUrl: string;
  configured: boolean;
  updatedAt: string | null;
}
