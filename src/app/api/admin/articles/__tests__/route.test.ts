import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { tx, prisma } = vi.hoisted(() => {
  const tx = {
    article: { create: vi.fn() },
    articleCollectionItem: { deleteMany: vi.fn(), createMany: vi.fn() },
    articleProduct: { deleteMany: vi.fn(), createMany: vi.fn() },
  };
  const prisma = {
    article: { findUnique: vi.fn(), update: vi.fn() },
    articleSlugRedirect: { findUnique: vi.fn() },
    articleCollection: { findMany: vi.fn() },
    product: { findMany: vi.fn() },
    $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  return { tx, prisma };
});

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

vi.mock("@/lib/audit", () => ({ createAuditLog: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), log: vi.fn() },
}));
vi.mock("@/lib/search-push", () => ({ pushSearchEngines: vi.fn() }));
vi.mock("@/lib/article-collections", () => ({
  invalidateJournalCache: vi.fn(),
  syncArticleCollections: vi.fn(),
  syncArticleProducts: vi.fn(),
}));
vi.mock("@/lib/articles", () => ({
  buildExcerptFromContent: vi.fn(() => "自动摘要"),
  getQualifiedTopicSlugsForArticle: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/article-media-assets", () => ({
  collectArticleImageRefs: vi.fn(() => []),
  syncArticleMediaUsage: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/article-revisions", () => ({
  buildArticleRevisionSnapshot: vi.fn(() => ({})),
  createArticleRevision: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

import { POST } from "../route";
import { verifyAuth } from "@/lib/auth";
import { invalidateJournalCache, syncArticleCollections } from "@/lib/article-collections";

const OWNER = { id: "admin-1", email: "owner@test.com", name: "Owner", role: "owner" };
const TOPIC_ID = "a".repeat(24);

const baseBody = {
  title: "脂质体是什么",
  slug: "what-is-liposome",
  content: "<p>正文内容</p>",
  collectionIds: [TOPIC_ID],
  published: true,
};

function createRequest(body: unknown) {
  return new NextRequest("http://localhost/api/admin/articles", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  } as never);
}

describe("POST /api/admin/articles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(verifyAuth).mockResolvedValue(OWNER as never);
    prisma.article.findUnique.mockResolvedValue(null);
    prisma.article.update.mockResolvedValue({});
    prisma.articleSlugRedirect.findUnique.mockResolvedValue(null);
    prisma.articleCollection.findMany.mockResolvedValue([{ id: TOPIC_ID, slug: "barrier-repair" }]);
    prisma.product.findMany.mockResolvedValue([]);
    tx.article.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "article-1",
      ...data,
      createdAt: new Date("2026-12-08T00:00:00Z"),
      updatedAt: new Date("2026-12-08T00:00:00Z"),
    }));
    tx.articleCollectionItem.deleteMany.mockResolvedValue({ count: 0 });
    tx.articleCollectionItem.createMany.mockResolvedValue({ count: 1 });
    tx.articleProduct.deleteMany.mockResolvedValue({ count: 0 });
    tx.articleProduct.createMany.mockResolvedValue({ count: 0 });
  });

  it("发布时缺少专题返回 400", async () => {
    const res = await POST(createRequest({ ...baseBody, collectionIds: [] }));
    expect(res.status).toBe(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("发布时正文为空返回 400", async () => {
    const res = await POST(createRequest({ ...baseBody, content: "" }));
    expect(res.status).toBe(400);
  });

  it("草稿允许空正文与无专题，并自动生成摘要", async () => {
    const res = await POST(
      createRequest({
        title: "草稿",
        slug: "draft-article",
        content: "",
        collectionIds: [],
        published: false,
      })
    );

    expect(res.status).toBe(200);
    expect(tx.article.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          slug: "draft-article",
          published: false,
          excerpt: "自动摘要",
        }),
      })
    );
    expect(syncArticleCollections).toHaveBeenCalledWith(tx, "article-1", []);
    expect(invalidateJournalCache).toHaveBeenCalled();
  });

  it("slug 冲突返回 409", async () => {
    prisma.article.findUnique.mockResolvedValue({ id: "existing" });
    const res = await POST(createRequest(baseBody));
    expect(res.status).toBe(409);
  });

  it("slug 命中其他文章历史地址返回 409", async () => {
    prisma.articleSlugRedirect.findUnique.mockResolvedValue({ id: "redirect-1" });
    const res = await POST(createRequest(baseBody));
    expect(res.status).toBe(409);
  });

  it("正文包含外链图片返回 400", async () => {
    const res = await POST(
      createRequest({
        ...baseBody,
        content: '<p>x</p><img src="https://evil.example.com/a.jpg">',
      })
    );
    expect(res.status).toBe(400);
  });

  it("无写权限返回 403", async () => {
    vi.mocked(verifyAuth).mockResolvedValue({
      id: "support-1",
      role: "support",
      email: "support@test.com",
      name: "Support",
    } as never);
    const res = await POST(createRequest(baseBody));
    expect(res.status).toBe(403);
  });
});
