import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  taskFindMany: vi.fn(),
  taskUpdateMany: vi.fn(),
  taskUpdate: vi.fn(),
  taskDelete: vi.fn(),
  imageFindFirst: vi.fn(),
  articleAssetFindFirst: vi.fn(),
  articleUsageFindFirst: vi.fn(),
  userFindFirst: vi.fn(),
  deleteFile: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    mediaDeletionTask: {
      findMany: (...args: unknown[]) => mocks.taskFindMany(...args),
      updateMany: (...args: unknown[]) => mocks.taskUpdateMany(...args),
      update: (...args: unknown[]) => mocks.taskUpdate(...args),
      delete: (...args: unknown[]) => mocks.taskDelete(...args),
    },
    image: { findFirst: (...args: unknown[]) => mocks.imageFindFirst(...args) },
    articleMediaAsset: {
      findFirst: (...args: unknown[]) => mocks.articleAssetFindFirst(...args),
    },
    articleMediaUsage: {
      findFirst: (...args: unknown[]) => mocks.articleUsageFindFirst(...args),
    },
    user: { findFirst: (...args: unknown[]) => mocks.userFindFirst(...args) },
  },
}));

vi.mock("@/lib/ali-oss", () => ({
  getOSSPublicDomain: () => "https://cdn.example.com",
}));

vi.mock("@/lib/upload", () => ({
  deleteUploadedFile: (...args: unknown[]) => mocks.deleteFile(...args),
}));

vi.mock("@/lib/support-chat-media", () => ({
  deleteSupportChatImageObject: vi.fn(),
}));

vi.mock("@/lib/alert-notify", () => ({
  notifyWithCooldown: vi.fn(),
}));

import { processMediaDeletionTasks } from "../media-deletion";

describe("媒体删除任务 - 头像引用保护", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.taskFindMany.mockResolvedValue([
      {
        id: "task-1",
        objectKey: "/uploads/avatars/a.webp",
        attempts: 0,
        nextRetryAt: new Date(0),
      },
    ]);
    mocks.taskUpdateMany.mockResolvedValue({ count: 1 });
    mocks.taskUpdate.mockResolvedValue({});
    mocks.taskDelete.mockResolvedValue({});
    mocks.imageFindFirst.mockResolvedValue(null);
    mocks.articleAssetFindFirst.mockResolvedValue(null);
    mocks.articleUsageFindFirst.mockResolvedValue(null);
    mocks.userFindFirst.mockResolvedValue(null);
    mocks.deleteFile.mockResolvedValue(true);
  });

  it("仍有用户头像引用时放弃删除并移除任务", async () => {
    mocks.userFindFirst.mockResolvedValue({ id: "user-1" });

    const completed = await processMediaDeletionTasks();

    expect(mocks.userFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { avatar: { in: expect.any(Array) } } })
    );
    expect(mocks.deleteFile).not.toHaveBeenCalled();
    expect(mocks.taskDelete).toHaveBeenCalledWith({ where: { id: "task-1" } });
    expect(completed).toBe(0);
  });

  it("无引用时删除对象并完成任务", async () => {
    const completed = await processMediaDeletionTasks();

    expect(mocks.deleteFile).toHaveBeenCalledWith("/uploads/avatars/a.webp");
    expect(mocks.taskDelete).toHaveBeenCalledWith({ where: { id: "task-1" } });
    expect(completed).toBe(1);
  });

  it("删除返回 false 时保留任务并安排重试", async () => {
    mocks.deleteFile.mockResolvedValue(false);

    const completed = await processMediaDeletionTasks();

    expect(mocks.taskDelete).not.toHaveBeenCalled();
    expect(mocks.taskUpdate).toHaveBeenCalledWith({
      where: { id: "task-1" },
      data: expect.objectContaining({ attempts: 1, lastError: "media delete failed" }),
    });
    expect(completed).toBe(0);
  });

  it("非头像对象不查询用户头像引用", async () => {
    mocks.taskFindMany.mockResolvedValue([
      {
        id: "task-2",
        objectKey: "/uploads/products/a.webp",
        attempts: 0,
        nextRetryAt: new Date(0),
      },
    ]);

    const completed = await processMediaDeletionTasks();

    expect(mocks.userFindFirst).not.toHaveBeenCalled();
    expect(mocks.deleteFile).toHaveBeenCalledWith("/uploads/products/a.webp");
    expect(completed).toBe(1);
  });
});
