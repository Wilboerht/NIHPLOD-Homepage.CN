import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const prisma = vi.hoisted(() => ({
  articleCollection: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    deleteMany: vi.fn(),
    update: vi.fn(),
    aggregate: vi.fn(),
  },
  articleCollectionItem: { count: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
  article: { findUnique: vi.fn(), count: vi.fn() },
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma, default: prisma }));
vi.mock("@/lib/auth", () => ({
  verifyAuth: vi.fn(),
  checkAdminRateLimit: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/csrf", () => ({
  validateCSRFToken: vi.fn().mockReturnValue(true),
  csrfForbiddenResponse: () =>
    NextResponse.json({ success: false, error: { code: "CSRF_INVALID" } }, { status: 403 }),
}));
vi.mock("@/lib/audit", () => ({
  createAuditLog: vi.fn().mockResolvedValue(true),
  createAuditLogTx: vi.fn().mockResolvedValue("audit-1"),
}));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));
vi.mock("@/lib/search-push", () => ({ pushSearchEngines: vi.fn() }));
vi.mock("@/lib/admin-totp", () => ({ requireAdminStepUp: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/article-collections", () => ({
  canCollectionBeIndexed: () => false,
  invalidateJournalCache: vi.fn(),
}));
vi.mock("@/lib/article-media", () => ({ isManagedArticleImageUrl: () => true }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

import { POST } from "../route";
import { PATCH, DELETE } from "../[id]/route";
import { verifyAuth } from "@/lib/auth";

const OWNER = { id: "admin-1", email: "owner@test.com", name: "Owner", role: "owner" };
const TOPIC_ID = "clx0000000000000000000000";

function jsonRequest(url: string, method: string, body?: unknown) {
  return new NextRequest(url, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    headers: { "Content-Type": "application/json" },
  } as never);
}

const existingTopic = {
  id: TOPIC_ID,
  slug: "barrier-repair",
  title: "屏障修护",
  subtitle: null,
  description: "至少五十个字的专题导语".repeat(5),
  coverImage: "/uploads/articles/cover.webp",
  coverImageAlt: null,
  featured: false,
  indexable: true,
  order: 0,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  updatedAt: new Date("2026-12-02T00:00:00Z"),
};

describe("POST /api/admin/topics", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(verifyAuth).mockResolvedValue(OWNER as never);
    prisma.articleCollection.findUnique.mockResolvedValue(null);
    prisma.articleCollection.aggregate.mockResolvedValue({ _max: { order: 2 } });
    prisma.articleCollection.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: TOPIC_ID,
        ...data,
        createdAt: new Date("2026-12-01T00:00:00Z"),
        updatedAt: new Date("2026-12-01T00:00:00Z"),
      })
    );
  });

  it("创建专题并自动追加排序", async () => {
    const res = await POST(
      jsonRequest("http://localhost/api/admin/topics", "POST", {
        title: "屏障修护",
        slug: "barrier-repair",
        description: "导语",
      })
    );

    expect(res.status).toBe(200);
    expect(prisma.articleCollection.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ order: 3 }) })
    );
  });

  it("slug 冲突返回 409", async () => {
    prisma.articleCollection.findUnique.mockResolvedValue({ id: "existing" });
    const res = await POST(
      jsonRequest("http://localhost/api/admin/topics", "POST", {
        title: "屏障修护",
        slug: "barrier-repair",
        description: "导语",
      })
    );
    expect(res.status).toBe(409);
  });

  it("开启索引但导语过短返回 400", async () => {
    const res = await POST(
      jsonRequest("http://localhost/api/admin/topics", "POST", {
        title: "屏障修护",
        slug: "barrier-repair",
        description: "太短",
        indexable: true,
      })
    );
    expect(res.status).toBe(400);
  });
});

describe("PATCH /api/admin/topics/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(verifyAuth).mockResolvedValue(OWNER as never);
    prisma.articleCollection.findUnique.mockResolvedValue(existingTopic);
  });

  it("禁止修改专题 slug", async () => {
    const res = await PATCH(
      jsonRequest(`http://localhost/api/admin/topics/${TOPIC_ID}`, "PATCH", {
        slug: "new-slug",
      }),
      { params: Promise.resolve({ id: TOPIC_ID }) }
    );
    expect(res.status).toBe(400);
  });
});

describe("DELETE /api/admin/topics/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(verifyAuth).mockResolvedValue(OWNER as never);
    prisma.$transaction.mockImplementation(async (cb: (tx: typeof prisma) => unknown) =>
      cb(prisma)
    );
  });

  it("专题内仍有文章时返回 409", async () => {
    prisma.articleCollection.findUnique.mockResolvedValue({
      id: TOPIC_ID,
      title: "屏障修护",
      slug: "barrier-repair",
      _count: { items: 2 },
    });
    prisma.articleCollection.deleteMany.mockResolvedValue({ count: 0 });

    const res = await DELETE(
      jsonRequest(`http://localhost/api/admin/topics/${TOPIC_ID}`, "DELETE", {
        reason: "专题合并清理",
      }),
      { params: Promise.resolve({ id: TOPIC_ID }) }
    );

    expect(res.status).toBe(409);
    expect(prisma.articleCollection.deleteMany).toHaveBeenCalledWith({
      where: { id: TOPIC_ID, items: { none: {} } },
    });
    expect(prisma.articleCollection.delete).not.toHaveBeenCalled();
  });
});
