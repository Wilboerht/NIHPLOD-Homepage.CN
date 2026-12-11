import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { tx, prisma } = vi.hoisted(() => {
  const tx = {
    article: { updateMany: vi.fn(), findUniqueOrThrow: vi.fn() },
    articleSlugRedirect: { upsert: vi.fn(), deleteMany: vi.fn() },
    articleCollectionItem: { deleteMany: vi.fn(), createMany: vi.fn() },
    articleProduct: { deleteMany: vi.fn(), createMany: vi.fn() },
  };
  const prisma = {
    article: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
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
vi.mock("@/lib/admin-totp", () => ({ requireAdminStepUp: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/article-collections", () => ({
  invalidateJournalCache: vi.fn(),
  syncArticleCollections: vi.fn(),
  syncArticleProducts: vi.fn(),
}));
vi.mock("@/lib/articles", () => ({
  buildExcerptFromContent: vi.fn(() => "自动摘要"),
  getQualifiedTopicSlugsForArticle: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/article-revisions", () => ({
  buildArticleRevisionSnapshot: vi.fn(() => ({})),
  createArticleRevision: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/article-media-assets", () => ({
  collectArticleImageRefs: vi.fn(() => []),
  syncArticleMediaUsage: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

import { PATCH } from "../route";
import { verifyAuth } from "@/lib/auth";
import { invalidateJournalCache } from "@/lib/article-collections";

const OWNER = { id: "admin-1", email: "owner@test.com", name: "Owner", role: "owner" };
const ARTICLE_ID = "clx0000000000000000000000";
const TOPIC_ID = "a".repeat(24);

const existingArticle = {
  id: ARTICLE_ID,
  slug: "old-slug",
  title: "标题",
  excerpt: "摘要",
  content: "<p>旧正文</p>",
  coverImage: null,
  coverImageAlt: null,
  tags: [],
  authorName: null,
  published: true,
  publishedAt: new Date("2026-12-01T00:00:00Z"),
  featured: false,
  order: 0,
  seoTitle: null,
  seoDescription: null,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  updatedAt: new Date("2026-12-02T00:00:00Z"),
  collections: [{ collectionId: TOPIC_ID, collection: { slug: "barrier-repair" } }],
};

function createRequest(body: unknown) {
  return new NextRequest(`http://localhost/api/admin/articles/${ARTICLE_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  } as never);
}

describe("PATCH /api/admin/articles/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(verifyAuth).mockResolvedValue(OWNER as never);
    prisma.article.findUnique.mockResolvedValue(existingArticle);
    prisma.article.findFirst.mockResolvedValue(null);
    prisma.article.update.mockResolvedValue({});
    prisma.articleSlugRedirect.findUnique.mockResolvedValue(null);
    tx.article.updateMany.mockResolvedValue({ count: 1 });
    tx.article.findUniqueOrThrow.mockImplementation(async () => {
      const lastCall = tx.article.updateMany.mock.calls[0];
      return { ...existingArticle, ...(lastCall?.[0]?.data ?? {}) };
    });
    tx.articleSlugRedirect.upsert.mockResolvedValue({});
    tx.articleSlugRedirect.deleteMany.mockResolvedValue({ count: 0 });
    tx.articleCollectionItem.deleteMany.mockResolvedValue({ count: 0 });
    tx.articleCollectionItem.createMany.mockResolvedValue({ count: 1 });
    tx.articleProduct.deleteMany.mockResolvedValue({ count: 0 });
    tx.articleProduct.createMany.mockResolvedValue({ count: 0 });
  });

  it("只切换下架状态时不清空正文", async () => {
    const res = await PATCH(createRequest({ published: false }), {
      params: Promise.resolve({ id: ARTICLE_ID }),
    });

    expect(res.status).toBe(200);
    const updateCall = tx.article.updateMany.mock.calls[0][0];
    expect(updateCall.data).toEqual({
      published: false,
      publishedAt: null,
      publishedNotifiedAt: null,
    });
    expect(updateCall.data).not.toHaveProperty("content");
  });

  it("修改 slug 时写入 301 重定向并失效新旧路径", async () => {
    const res = await PATCH(createRequest({ slug: "new-slug" }), {
      params: Promise.resolve({ id: ARTICLE_ID }),
    });

    expect(res.status).toBe(200);
    expect(tx.articleSlugRedirect.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { oldSlug: "old-slug" },
        create: { oldSlug: "old-slug", articleId: ARTICLE_ID },
      })
    );
    expect(invalidateJournalCache).toHaveBeenCalledWith(
      expect.objectContaining({ articleSlugs: ["old-slug", "new-slug"] })
    );
  });

  it("slug 与其他文章冲突返回 409", async () => {
    prisma.article.findFirst.mockResolvedValue({ id: "other-article" });
    const res = await PATCH(createRequest({ slug: "taken-slug" }), {
      params: Promise.resolve({ id: ARTICLE_ID }),
    });
    expect(res.status).toBe(409);
    expect(tx.article.updateMany).not.toHaveBeenCalled();
  });

  it("发布时若无专题返回 400", async () => {
    prisma.article.findUnique.mockResolvedValue({
      ...existingArticle,
      published: false,
      collections: [],
    });

    const res = await PATCH(createRequest({ published: true, content: "<p>正文</p>" }), {
      params: Promise.resolve({ id: ARTICLE_ID }),
    });
    expect(res.status).toBe(400);
  });
});
