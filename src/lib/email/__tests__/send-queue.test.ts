import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  jobCreate: vi.fn(),
  jobFindMany: vi.fn(),
  jobFindUnique: vi.fn(),
  jobUpdate: vi.fn(),
  jobUpdateMany: vi.fn(),
  jobDeleteMany: vi.fn(),
  attachmentDeleteMany: vi.fn(),
  storeAttachment: vi.fn(),
  deleteObject: vi.fn(),
  readAttachment: vi.fn(),
  sendEmail: vi.fn(),
  repairPersistence: vi.fn(),
  audit: vi.fn(),
  notify: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    emailSendJob: {
      create: mocks.jobCreate,
      findMany: mocks.jobFindMany,
      findUnique: mocks.jobFindUnique,
      update: mocks.jobUpdate,
      updateMany: mocks.jobUpdateMany,
      deleteMany: mocks.jobDeleteMany,
    },
    emailSendJobAttachment: { deleteMany: mocks.attachmentDeleteMany },
  },
}));

vi.mock("@/lib/email/attachments", () => ({
  storeEmailAttachmentWithRetry: mocks.storeAttachment,
  isDangerousEmailAttachment: (filename: string) => filename.endsWith(".exe"),
  sanitizeEmailAttachmentFilename: (filename: string) => filename,
  readEmailAttachmentBuffer: mocks.readAttachment,
  deleteEmailAttachmentObject: mocks.deleteObject,
  deleteEmailAttachmentObjectWithRetry: mocks.deleteObject,
}));

vi.mock("@/lib/email/smtp-send", () => ({
  createEmailMessageId: () => "<preset@nihplod.cn>",
  sendEmailMessage: mocks.sendEmail,
  repairSentEmailPersistence: mocks.repairPersistence,
}));

vi.mock("@/lib/audit", () => ({ createAuditLog: mocks.audit }));
vi.mock("@/lib/alert-notify", () => ({ notifyWithCooldownAsync: mocks.notify }));
vi.mock("@/lib/logger", () => ({
  apiConsole: { info: mocks.info, warn: mocks.warn, error: mocks.error },
}));

import {
  cancelQueuedEmailSendJob,
  cleanupEmailSendJobs,
  enqueueEmailSendJob,
  processEmailSendJobs,
  repairEmailSendJobPersistence,
  retryEmailSendJob,
  retryPartialEmailSendJob,
} from "@/lib/email/send-queue";

const baseJob = {
  id: "job-1",
  status: "PROCESSING",
  attempts: 1,
  maxAttempts: 3,
  subject: "测试邮件",
  textBody: "hello",
  htmlBody: "<p>hello</p>",
  addSignature: true,
  inReplyToId: null,
  internetMessageId: "<preset@nihplod.cn>",
  toAddresses: ["a@example.com"],
  ccAddresses: null,
  bccAddresses: null,
  adminId: "admin-1",
  adminEmail: "admin@example.com",
  adminName: "Admin",
  attachments: [
    {
      filename: "a.pdf",
      contentType: "application/pdf",
      sizeBytes: 3,
      storageKey: "private-local:test/a.pdf",
      isDangerous: false,
    },
  ],
  account: {
    id: "account-1",
    address: "service@nihplod.cn",
    displayName: "Service",
    username: "service@nihplod.cn",
    passwordEnc: "enc",
    imapHost: "imap.example.com",
    imapPort: 993,
    imapSecure: true,
    smtpHost: "smtp.example.com",
    smtpPort: 465,
    smtpSecure: true,
    signatureText: null,
    isEnabled: true,
  },
};

describe("email send queue", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.jobCreate.mockResolvedValue({ id: "job-1" });
    mocks.storeAttachment.mockResolvedValue({ storageKey: "private-local:test/a.pdf" });
    mocks.audit.mockResolvedValue(true);
    mocks.notify.mockResolvedValue(undefined);
    mocks.repairPersistence.mockResolvedValue({
      messageId: "message-repaired",
      internetMessageId: "<preset@nihplod.cn>",
      persisted: true,
    });
    mocks.attachmentDeleteMany.mockResolvedValue({ count: 1 });
    mocks.jobUpdate.mockResolvedValue({});
    mocks.jobDeleteMany.mockResolvedValue({ count: 1 });
    mocks.deleteObject.mockResolvedValue(true);
  });

  it("stores attachments and creates a pending job", async () => {
    const result = await enqueueEmailSendJob({
      accountId: "account-1",
      accountAddress: "service@nihplod.cn",
      adminId: "admin-1",
      adminEmail: "admin@example.com",
      adminName: "Admin",
      to: ["a@example.com"],
      cc: [],
      bcc: [],
      subject: "测试邮件",
      text: "hello",
      html: "<p>hello</p>",
      addSignature: true,
      inReplyToId: null,
      attachments: [
        { filename: "a.pdf", contentType: "application/pdf", content: Buffer.from("abc") },
      ],
    });

    expect(result.jobId).toBe("job-1");
    expect(mocks.storeAttachment).toHaveBeenCalledTimes(1);
    expect(mocks.jobCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "PENDING",
          toAddresses: ["a@example.com"],
          internetMessageId: "<preset@nihplod.cn>",
          attachments: {
            create: [
              expect.objectContaining({
                filename: "a.pdf",
                storageKey: "private-local:test/a.pdf",
              }),
            ],
          },
        }),
      })
    );
  });

  it("cleans stored objects when creating the job fails", async () => {
    mocks.jobCreate.mockRejectedValue(new Error("db down"));
    mocks.deleteObject.mockResolvedValue(true);

    await expect(
      enqueueEmailSendJob({
        accountId: "account-1",
        accountAddress: "service@nihplod.cn",
        to: ["a@example.com"],
        cc: [],
        bcc: [],
        subject: "测试邮件",
        text: "hello",
        html: null,
        addSignature: true,
        inReplyToId: null,
        attachments: [
          { filename: "a.pdf", contentType: "application/pdf", content: Buffer.from("abc") },
        ],
      })
    ).rejects.toThrow("db down");

    expect(mocks.deleteObject).toHaveBeenCalledWith("private-local:test/a.pdf");
  });

  it("marks a job sent and deletes attachments after success", async () => {
    mocks.jobUpdateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    mocks.jobFindMany.mockResolvedValue([{ id: "job-1" }]);
    mocks.jobFindUnique.mockResolvedValue(baseJob);
    mocks.readAttachment.mockResolvedValue(Buffer.from("abc"));
    mocks.sendEmail.mockResolvedValue({
      messageId: "message-1",
      internetMessageId: "<sent@nihplod.cn>",
    });

    const results = await processEmailSendJobs(1);

    expect(results).toEqual([expect.objectContaining({ jobId: "job-1", status: "SENT" })]);
    expect(mocks.jobUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SENT", messageId: "message-1" }),
      })
    );
    expect(mocks.deleteObject).toHaveBeenCalledWith("private-local:test/a.pdf");
    expect(mocks.attachmentDeleteMany).toHaveBeenCalledWith({ where: { jobId: "job-1" } });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "email_send",
        detail: expect.objectContaining({ queued: true }),
      })
    );
  });

  it("marks partial delivery visible and emits an incident without retrying accepted recipients", async () => {
    mocks.jobUpdateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    mocks.jobFindMany.mockResolvedValue([{ id: "job-1" }]);
    mocks.jobFindUnique.mockResolvedValue(baseJob);
    mocks.readAttachment.mockResolvedValue(Buffer.from("abc"));
    mocks.sendEmail.mockResolvedValue({
      messageId: "message-1",
      internetMessageId: "<sent@nihplod.cn>",
      rejectedRecipients: ["blocked@example.com"],
    });

    const results = await processEmailSendJobs(1);

    expect(results).toEqual([expect.objectContaining({ jobId: "job-1", status: "PARTIAL" })]);
    expect(mocks.jobUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "PARTIAL",
          lastError: expect.stringContaining("blocked@example.com"),
        }),
      })
    );
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ outcome: "PARTIAL" }));
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({ eventKey: "email.send_failed", title: "邮件仅部分送达" })
    );
    const alertText = mocks.notify.mock.calls[0][0].lines.join("\n") as string;
    expect(alertText).not.toContain("blocked@example.com");
    expect(alertText).toContain("bl***@example.com");
    expect(mocks.deleteObject).not.toHaveBeenCalled();
  });

  it("schedules a retry after a transient failure", async () => {
    mocks.jobUpdateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    mocks.jobFindMany.mockResolvedValue([{ id: "job-1" }]);
    mocks.jobFindUnique.mockResolvedValue(baseJob);
    mocks.readAttachment.mockResolvedValue(Buffer.from("abc"));
    mocks.sendEmail.mockRejectedValue(new Error("smtp unavailable"));

    const before = Date.now();
    const results = await processEmailSendJobs(1);

    expect(results).toEqual([expect.objectContaining({ jobId: "job-1", status: "PENDING" })]);
    const data = mocks.jobUpdate.mock.calls[0][0].data;
    expect(data.status).toBe("PENDING");
    expect(data.lastError).toBe("smtp unavailable");
    expect(data.nextAttemptAt.getTime()).toBeGreaterThan(before);
    expect(mocks.deleteObject).not.toHaveBeenCalled();
  });

  it("keeps attachments on final failure so the job can be retried", async () => {
    mocks.jobUpdateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    mocks.jobFindMany.mockResolvedValue([{ id: "job-1" }]);
    mocks.jobFindUnique.mockResolvedValue({ ...baseJob, attempts: 3 });
    mocks.readAttachment.mockResolvedValue(Buffer.from("abc"));
    mocks.sendEmail.mockRejectedValue(new Error("bad address"));

    const results = await processEmailSendJobs(1);

    expect(results).toEqual([expect.objectContaining({ jobId: "job-1", status: "FAILED" })]);
    expect(mocks.jobUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) })
    );
    expect(mocks.deleteObject).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ outcome: "FAILURE" }));
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({ eventKey: "email.send_failed", title: "邮件发送最终失败" })
    );
  });

  it("marks the job sent even when SMTP succeeded but local persistence failed", async () => {
    mocks.jobUpdateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
    mocks.jobFindMany.mockResolvedValue([{ id: "job-1" }]);
    mocks.jobFindUnique.mockResolvedValue(baseJob);
    mocks.readAttachment.mockResolvedValue(Buffer.from("abc"));
    mocks.sendEmail.mockResolvedValue({
      messageId: "",
      internetMessageId: "<sent@nihplod.cn>",
      persisted: false,
    });

    const results = await processEmailSendJobs(1);

    expect(results).toEqual([
      expect.objectContaining({ jobId: "job-1", status: "SENT_UNPERSISTED" }),
    ]);
    expect(mocks.jobUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SENT_UNPERSISTED", messageId: null }),
      })
    );
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: "邮件已发送但本地留档失败" })
    );
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        detail: expect.objectContaining({ persisted: false }),
      })
    );
  });

  it("cancels a pending job and cleans its attachments when audit fails", async () => {
    mocks.jobFindUnique.mockResolvedValue({
      status: "PENDING",
      attachments: [{ storageKey: "private-local:test/a.pdf" }],
    });
    mocks.jobDeleteMany.mockResolvedValue({ count: 1 });

    await expect(cancelQueuedEmailSendJob("job-1")).resolves.toBe(true);
    expect(mocks.jobDeleteMany).toHaveBeenCalledWith({
      where: { id: "job-1", status: "PENDING" },
    });
    expect(mocks.deleteObject).toHaveBeenCalledWith("private-local:test/a.pdf");
  });

  it("resets failed jobs for retry", async () => {
    mocks.jobUpdateMany.mockResolvedValue({ count: 1 });
    await expect(retryEmailSendJob("job-1")).resolves.toBe(true);
    expect(mocks.jobUpdateMany).toHaveBeenCalledWith({
      where: { id: "job-1", status: "FAILED" },
      data: expect.objectContaining({
        status: "PENDING",
        attempts: 0,
        lastError: null,
      }),
    });
  });

  it("部分送达只向被拒绝收件人补发并排除已接受地址", async () => {
    mocks.jobFindUnique.mockResolvedValue({
      status: "PARTIAL",
      toAddresses: ["accepted@example.com", "blocked@example.com"],
      ccAddresses: ["cc-blocked@example.com"],
      bccAddresses: ["accepted-bcc@example.com"],
      rejectedRecipients: ["blocked@example.com", "cc-blocked@example.com"],
    });
    mocks.jobUpdateMany.mockResolvedValue({ count: 1 });

    await expect(retryPartialEmailSendJob("job-1")).resolves.toBe(true);
    expect(mocks.jobUpdateMany).toHaveBeenCalledWith({
      where: { id: "job-1", status: "PARTIAL" },
      data: expect.objectContaining({
        status: "PENDING",
        toAddresses: ["blocked@example.com"],
        ccAddresses: ["cc-blocked@example.com"],
        bccAddresses: [],
        attempts: 0,
      }),
    });
  });

  it("留档失败只重建本地记录，不再次调用 SMTP", async () => {
    mocks.jobFindUnique.mockResolvedValue({ ...baseJob, status: "SENT_UNPERSISTED" });
    mocks.readAttachment.mockResolvedValue(Buffer.from("abc"));
    mocks.jobUpdateMany.mockResolvedValue({ count: 1 });

    await expect(repairEmailSendJobPersistence("job-1")).resolves.toBe(true);
    expect(mocks.repairPersistence).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.jobUpdateMany).toHaveBeenCalledWith({
      where: { id: "job-1", status: "SENT_UNPERSISTED" },
      data: { status: "REPAIRING" },
    });
    expect(mocks.jobUpdateMany).toHaveBeenLastCalledWith({
      where: { id: "job-1", status: "REPAIRING" },
      data: expect.objectContaining({ status: "SENT", messageId: "message-repaired" }),
    });
    expect(mocks.deleteObject).toHaveBeenCalledWith("private-local:test/a.pdf");
  });

  it("cleans terminal jobs and their stored attachments", async () => {
    mocks.jobFindMany.mockResolvedValue([
      { id: "job-1", attachments: [{ storageKey: "private-local:test/a.pdf" }] },
    ]);
    mocks.deleteObject.mockResolvedValue(true);

    await expect(cleanupEmailSendJobs(30)).resolves.toBe(1);
    expect(mocks.deleteObject).toHaveBeenCalledWith("private-local:test/a.pdf");
    expect(mocks.jobDeleteMany).toHaveBeenCalledWith({
      where: { id: { in: ["job-1"] } },
    });
  });
});
