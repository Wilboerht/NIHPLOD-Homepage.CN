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
  audit: vi.fn(),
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
}));

vi.mock("@/lib/audit", () => ({ createAuditLog: mocks.audit }));
vi.mock("@/lib/logger", () => ({
  apiConsole: { info: mocks.info, warn: mocks.warn, error: mocks.error },
}));

import {
  cancelQueuedEmailSendJob,
  cleanupEmailSendJobs,
  enqueueEmailSendJob,
  processEmailSendJobs,
  retryEmailSendJob,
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

    expect(results).toEqual([expect.objectContaining({ jobId: "job-1", status: "SENT" })]);
    expect(mocks.jobUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SENT", messageId: null }),
      })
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
