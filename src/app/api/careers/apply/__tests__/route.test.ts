import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => {
  const afterCallbacks: Array<() => unknown> = [];
  return {
    afterCallbacks,
    rateLimit: vi.fn(),
    getClientIP: vi.fn(),
    findJob: vi.fn(),
    findRecentApplication: vi.fn(),
    createApplication: vi.fn(),
    transaction: vi.fn(),
    executeRaw: vi.fn(),
    txFindRecentApplication: vi.fn(),
    enqueueWecomNotification: vi.fn(),
    processNotificationOutbox: vi.fn(),
    uploadResumeFile: vi.fn(),
    deleteResumeFile: vi.fn(),
    formatJobApplicationToWecom: vi.fn(),
    fileTypeFromBuffer: vi.fn(),
    validateCSRFToken: vi.fn(),
  };
});

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (callback: () => unknown) => {
      mocks.afterCallbacks.push(callback);
    },
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    job: { findFirst: mocks.findJob },
    jobApplication: { findFirst: mocks.findRecentApplication },
    $transaction: mocks.transaction,
  },
}));
vi.mock("@/lib/notification-outbox", () => ({
  processNotificationOutbox: mocks.processNotificationOutbox,
}));
vi.mock("@/lib/wecom-delivery", () => ({
  enqueueWecomNotification: mocks.enqueueWecomNotification,
}));
vi.mock("@/lib/resume-files", () => ({
  uploadResumeFile: mocks.uploadResumeFile,
  deleteResumeFile: mocks.deleteResumeFile,
  sanitizeResumeFileName: (name: string) => name,
}));
vi.mock("@/lib/wecom", () => ({
  formatJobApplicationToWecom: mocks.formatJobApplicationToWecom,
}));
vi.mock("@/lib/ratelimit", () => ({
  rateLimit: mocks.rateLimit,
  getClientIP: mocks.getClientIP,
}));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: mocks.validateCSRFToken,
  csrfForbiddenResponse: () => new Response("csrf", { status: 403 }),
}));
vi.mock("file-type", () => ({ fileTypeFromBuffer: mocks.fileTypeFromBuffer }));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));

import { POST } from "../route";

function formRequest(fields: Record<string, string | File>, headers?: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    form.append(key, value);
  }
  return new NextRequest("http://localhost/api/careers/apply", {
    method: "POST",
    body: form,
    headers,
  });
}

function pdfFile(name = "张三简历.pdf", content = "%PDF-1.7\n") {
  return new File([content], name, { type: "application/pdf" });
}

const CREATED_AT = new Date("2026-12-16T04:30:00.000Z");

describe("POST /api/careers/apply", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.afterCallbacks.length = 0;
    mocks.rateLimit.mockResolvedValue({ success: true });
    mocks.getClientIP.mockReturnValue("1.2.3.4");
    mocks.validateCSRFToken.mockReturnValue(true);
    mocks.fileTypeFromBuffer.mockResolvedValue({ mime: "application/pdf" });
    mocks.uploadResumeFile.mockResolvedValue({ key: "private-oss:resumes/x.pdf" });
    mocks.findJob.mockResolvedValue({
      id: "job-1",
      title: "前端工程师",
      location: "上海",
      type: "fulltime",
    });
    mocks.findRecentApplication.mockResolvedValue(null);
    mocks.txFindRecentApplication.mockResolvedValue(null);
    mocks.executeRaw.mockResolvedValue(1);
    mocks.createApplication.mockResolvedValue({ id: "app-1", createdAt: CREATED_AT });
    mocks.transaction.mockImplementation(async (callback: (tx: unknown) => unknown) =>
      callback({
        $executeRaw: mocks.executeRaw,
        jobApplication: {
          findFirst: mocks.txFindRecentApplication,
          create: mocks.createApplication,
        },
      })
    );
    mocks.enqueueWecomNotification.mockResolvedValue({
      targets: ["jobs"],
      created: true,
      ids: ["outbox-1"],
    });
    mocks.processNotificationOutbox.mockResolvedValue({
      claimed: 1,
      sent: 1,
      retried: 0,
      dead: 0,
      skipped: 0,
      failed: 0,
    });
    mocks.formatJobApplicationToWecom.mockReturnValue("msg");
    mocks.deleteResumeFile.mockResolvedValue(undefined);
  });

  it("Content-Length 超过上限时在解析前返回 413", async () => {
    const request = new NextRequest("http://localhost/api/careers/apply", {
      method: "POST",
      headers: { "content-length": String(50 * 1024 * 1024) },
      body: new Uint8Array(0),
    });

    const response = await POST(request);
    expect(response.status).toBe(413);
  });

  it("resume 是普通字符串时返回 400 而不是 500", async () => {
    const response = await POST(
      formRequest({
        jobId: "job-1",
        name: "张三",
        phone: "13800138000",
        consent: "true",
        website: "",
        resume: "not-a-file",
      })
    );

    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("MISSING_RESUME");
  });

  it("蜜罐命中时静默成功且不写库", async () => {
    const response = await POST(
      formRequest({
        jobId: "job-1",
        name: "张三",
        phone: "13800138000",
        consent: "true",
        website: "https://spam.example",
        resume: pdfFile(),
      })
    );

    expect(response.status).toBe(200);
    expect(mocks.createApplication).not.toHaveBeenCalled();
  });

  it("合法投递会保存快照、同步入队招聘通知并在响应后触发发送", async () => {
    const file = pdfFile();
    const response = await POST(
      formRequest({
        jobId: "job-1",
        name: "  张三  ",
        phone: "13800138000",
        consent: "true",
        website: "",
        resume: file,
      })
    );

    expect(response.status).toBe(200);
    expect(mocks.executeRaw).toHaveBeenCalled();
    expect(mocks.txFindRecentApplication).toHaveBeenCalled();
    expect(mocks.createApplication).toHaveBeenCalledWith({
      data: expect.objectContaining({
        jobId: "job-1",
        name: "张三",
        phone: "13800138000",
        resumePath: "private-oss:resumes/x.pdf",
        resumeFileName: "张三简历.pdf",
        resumeSize: file.size,
        jobTitleSnapshot: "前端工程师",
        consentAt: expect.any(Date),
      }),
    });
    expect(mocks.formatJobApplicationToWecom).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId: "app-1",
        jobId: "job-1",
        name: "张三",
        phone: "13800138000",
        position: "前端工程师",
        location: "上海",
        jobType: "fulltime",
        submittedAt: CREATED_AT,
      })
    );
    expect(mocks.enqueueWecomNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        content: "msg",
        type: "job",
        eventKey: "job.application",
        idempotencyKey: "job-application:app-1",
        eventType: "job_application",
        aggregateType: "application",
        aggregateId: "app-1",
        enqueueWhenUnconfigured: true,
      })
    );
    expect(mocks.afterCallbacks).toHaveLength(1);
    await mocks.afterCallbacks[0]();
    expect(mocks.processNotificationOutbox).toHaveBeenCalledWith({ limit: 10 });
  });

  it("数据库写入失败时会等待清理已上传文件", async () => {
    mocks.createApplication.mockRejectedValue(new Error("db down"));

    const response = await POST(
      formRequest({
        jobId: "job-1",
        name: "张三",
        phone: "13800138000",
        consent: "true",
        website: "",
        resume: pdfFile(),
      })
    );

    expect(response.status).toBe(500);
    expect(mocks.deleteResumeFile).toHaveBeenCalledWith("private-oss:resumes/x.pdf");
  });

  it("24 小时内同职位同手机号重复投递静默成功，不上传也不写库", async () => {
    mocks.findRecentApplication.mockResolvedValue({ id: "app-existing" });

    const response = await POST(
      formRequest({
        jobId: "job-1",
        name: "张三",
        phone: "13800138000",
        consent: "true",
        website: "",
        resume: pdfFile(),
      })
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(mocks.uploadResumeFile).not.toHaveBeenCalled();
    expect(mocks.createApplication).not.toHaveBeenCalled();
    expect(mocks.afterCallbacks).toHaveLength(0);
  });

  it("并发重复投递在事务锁内被拦下并清理多上传的简历", async () => {
    mocks.txFindRecentApplication.mockResolvedValue({ id: "app-existing" });

    const response = await POST(
      formRequest({
        jobId: "job-1",
        name: "张三",
        phone: "13800138000",
        consent: "true",
        website: "",
        resume: pdfFile(),
      })
    );

    expect(response.status).toBe(200);
    expect(mocks.txFindRecentApplication).toHaveBeenCalled();
    expect(mocks.createApplication).not.toHaveBeenCalled();
    expect(mocks.deleteResumeFile).toHaveBeenCalledWith("private-oss:resumes/x.pdf");
    expect(mocks.enqueueWecomNotification).not.toHaveBeenCalled();
    expect(mocks.afterCallbacks).toHaveLength(0);
  });

  it("请求体不是合法 multipart 表单时返回 400 而非 500", async () => {
    const request = new NextRequest("http://localhost/api/careers/apply", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "not-multipart",
    });

    const response = await POST(request);
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe("INVALID_FORM_DATA");
  });

  it("通知入队失败不阻断投递，也不注册 after 发送任务", async () => {
    mocks.enqueueWecomNotification.mockRejectedValue(new Error("outbox unavailable"));

    const response = await POST(
      formRequest({
        jobId: "job-1",
        name: "张三",
        phone: "13800138000",
        consent: "true",
        website: "",
        resume: pdfFile(),
      })
    );

    expect(response.status).toBe(200);
    expect(mocks.enqueueWecomNotification).toHaveBeenCalled();
    expect(mocks.afterCallbacks).toHaveLength(0);
  });

  it("路由静音/无目标时不触发 after 发送任务", async () => {
    mocks.enqueueWecomNotification.mockResolvedValue({
      targets: [],
      created: false,
      ids: [],
      suppressed: true,
    });

    const response = await POST(
      formRequest({
        jobId: "job-1",
        name: "张三",
        phone: "13800138000",
        consent: "true",
        website: "",
        resume: pdfFile(),
      })
    );

    expect(response.status).toBe(200);
    expect(mocks.enqueueWecomNotification).toHaveBeenCalled();
    expect(mocks.afterCallbacks).toHaveLength(0);
  });
});
