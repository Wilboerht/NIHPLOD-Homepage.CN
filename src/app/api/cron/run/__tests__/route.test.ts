/**
 * POST /api/cron/run 测试：鉴权、批处理锁并发保护、任务结果映射
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const mockAcquireLock = vi.fn();
const mockReleaseLock = vi.fn();
const mockHasLostLock = vi.fn();
const mockStopHeartbeat = vi.fn();
const mockRunCleanupCronTasks = vi.fn();
const mockRunCronTask = vi.fn();

vi.mock("@/lib/cron-lock", () => ({
  acquireCronLock: (...args: unknown[]) => mockAcquireLock(...args),
  releaseCronLock: (...args: unknown[]) => mockReleaseLock(...args),
  startCronLockHeartbeat: () => ({
    hasLostLock: () => mockHasLostLock(),
    stop: () => mockStopHeartbeat(),
  }),
}));

vi.mock("@/lib/cron-tasks", () => ({
  CRON_BATCH_DEFERRED_MESSAGE: "批处理达到软截止时间，任务留待下次调度",
  runCleanupCronTasks: (...args: unknown[]) => mockRunCleanupCronTasks(...args),
  runCronTask: (...args: unknown[]) => mockRunCronTask(...args),
}));

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import { POST } from "@/app/api/cron/run/route";

const SECRET = "test-cron-secret-1234567890abcdef";

function createRequest(options?: { body?: string; auth?: string }): NextRequest {
  return new NextRequest(new URL("/api/cron/run", "http://localhost:3000"), {
    method: "POST",
    headers: {
      ...(options?.auth ? { authorization: options.auth } : {}),
      "Content-Type": "application/json",
    },
    body: options?.body,
  } as never);
}

describe("POST /api/cron/run", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", SECRET);
    mockAcquireLock.mockResolvedValue("lock-owner-1");
    mockHasLostLock.mockReturnValue(false);
    mockStopHeartbeat.mockResolvedValue(undefined);
    mockReleaseLock.mockResolvedValue(undefined);
    mockRunCleanupCronTasks.mockResolvedValue([{ name: "t1", key: "t1", ok: true }]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("未配置 CRON_SECRET 返回 500", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const res = await POST(createRequest({ auth: `Bearer ${SECRET}` }));
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("CRON_SECRET_NOT_CONFIGURED");
  });

  it("未授权返回 401", async () => {
    const res = await POST(createRequest({ auth: "Bearer wrong-secret" }));
    expect(res.status).toBe(401);
    expect(mockRunCleanupCronTasks).not.toHaveBeenCalled();
  });

  it("拿到锁：依次执行全部批处理任务并返回 200，完成后释放锁", async () => {
    const res = await POST(createRequest({ auth: `Bearer ${SECRET}` }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(mockAcquireLock).toHaveBeenCalledTimes(1);
    expect(mockRunCleanupCronTasks).toHaveBeenCalledWith(
      "external",
      expect.objectContaining({ deadlineAt: expect.any(Number) })
    );
    expect(mockStopHeartbeat).toHaveBeenCalledTimes(1);
    expect(mockReleaseLock).toHaveBeenCalledWith("__external_cron_batch__", "lock-owner-1");
  });

  it("未拿到锁（其他实例执行中）返回 409 且不执行任务", async () => {
    mockAcquireLock.mockResolvedValue(null);

    const res = await POST(createRequest({ auth: `Bearer ${SECRET}` }));
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.error.code).toBe("ALREADY_RUNNING");
    expect(mockRunCleanupCronTasks).not.toHaveBeenCalled();
    expect(mockReleaseLock).not.toHaveBeenCalled();
  });

  it("指定任务：不存在返回 404，失败返回 500，且每次都会释放锁", async () => {
    mockRunCronTask.mockResolvedValueOnce({ ok: false, error: "任务不存在" });
    let res = await POST(
      createRequest({ auth: `Bearer ${SECRET}`, body: JSON.stringify({ taskName: "nope" }) })
    );
    expect(res.status).toBe(404);

    mockRunCronTask.mockResolvedValueOnce({ ok: false, error: "boom" });
    res = await POST(
      createRequest({ auth: `Bearer ${SECRET}`, body: JSON.stringify({ taskName: "t1" }) })
    );
    expect(res.status).toBe(500);
    expect(mockAcquireLock).toHaveBeenCalledTimes(2);
    expect(mockReleaseLock).toHaveBeenCalledTimes(2);
  });

  it("批处理锁丢失时返回 500 并释放锁", async () => {
    mockHasLostLock.mockReturnValue(true);
    const res = await POST(createRequest({ auth: `Bearer ${SECRET}` }));
    expect(res.status).toBe(500);
    expect(mockReleaseLock).toHaveBeenCalledTimes(1);
  });
});
