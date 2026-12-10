export const EMAIL_FOLDERS = ["INBOX", "SENT", "JUNK", "TRASH"] as const;

export type EmailFolder = (typeof EMAIL_FOLDERS)[number];

export const EMAIL_FOLDER_LABELS: Record<EmailFolder, string> = {
  INBOX: "收件箱",
  SENT: "已发送",
  JUNK: "垃圾箱",
  TRASH: "已删除",
};

export const SECONDARY_EMAIL_FOLDERS: readonly EmailFolder[] = ["SENT", "JUNK", "TRASH"];
