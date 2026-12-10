import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  supportMessage: {
    findFirst: vi.fn(),
    findMany: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { listMessagesPage } from "@/lib/advisor-support";

describe("advisor message pagination", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the latest page in ascending order with hasMore", async () => {
    const base = new Date("2026-01-01T00:00:00.000Z").getTime();
    // Prisma 返回 createdAt desc；构造 31 条以验证 limit+1 判断 hasMore
    prismaMock.supportMessage.findMany.mockResolvedValue(
      Array.from({ length: 31 }, (_, index) => ({
        id: `m${index}`,
        conversationId: "c1",
        createdAt: new Date(base - index * 1000),
      }))
    );

    const page = await listMessagesPage("c1", { limit: 30 });

    expect(page.messages).toHaveLength(30);
    expect(page.hasMore).toBe(true);
    // 返回页按时间升序，nextCursor 指向本页最旧一条
    expect(page.nextCursor).toBe(page.messages[0].id);
    expect(prismaMock.supportMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { conversationId: "c1" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 31,
      })
    );
  });

  it("uses the before cursor with createdAt/id tie-breaker", async () => {
    const cursor = { id: "m30", createdAt: new Date("2026-01-01T00:00:00.000Z") };
    prismaMock.supportMessage.findFirst.mockResolvedValue(cursor);
    prismaMock.supportMessage.findMany.mockResolvedValue([
      { id: "m31", conversationId: "c1", createdAt: new Date("2025-12-31T23:59:59.000Z") },
    ]);

    const page = await listMessagesPage("c1", { beforeId: "m30", limit: 10 });

    expect(prismaMock.supportMessage.findFirst).toHaveBeenCalledWith({
      where: { id: "m30", conversationId: "c1" },
      select: { id: true, createdAt: true },
    });
    const where = prismaMock.supportMessage.findMany.mock.calls[0][0].where;
    expect(where.OR).toEqual([
      { createdAt: { lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, id: { lt: "m30" } },
    ]);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBe("m31");
  });

  it("ignores a cursor that does not belong to the conversation", async () => {
    prismaMock.supportMessage.findFirst.mockResolvedValue(null);
    prismaMock.supportMessage.findMany.mockResolvedValue([]);

    const page = await listMessagesPage("c1", { beforeId: "other-conversation-message" });

    expect(prismaMock.supportMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { conversationId: "c1" } })
    );
    expect(page.messages).toEqual([]);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeNull();
  });
});
