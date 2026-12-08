import { describe, it, expect, vi, beforeEach } from "vitest";

const prisma = vi.hoisted(() => ({
  product: { findMany: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({ prisma, default: prisma }));
vi.mock("@/lib/articles", () => ({ getJournalSitemapData: vi.fn() }));

import sitemap from "../sitemap";
import { getJournalSitemapData } from "@/lib/articles";
import { SITE_URL } from "@/lib/site-url";

const mockedJournal = vi.mocked(getJournalSitemapData);

describe("sitemap.xml 品牌动态收录", () => {
  beforeEach(() => {
    prisma.product.findMany.mockResolvedValue([]);
    mockedJournal.mockReset();
  });

  it("有文章时收录栏目、达标专题与文章", async () => {
    mockedJournal.mockResolvedValue({
      hasPublishedArticles: true,
      articles: [{ slug: "what-is-liposome", lastModified: new Date("2026-12-08T00:00:00Z") }],
      topics: [{ slug: "barrier-repair", lastModified: new Date("2026-12-07T00:00:00Z") }],
    });

    const entries = await sitemap();
    const urls = entries.map((entry) => entry.url);

    expect(urls).toContain(`${SITE_URL}/journal`);
    expect(urls).toContain(`${SITE_URL}/journal/what-is-liposome`);
    expect(urls).toContain(`${SITE_URL}/journal/topics/barrier-repair`);
    expect(urls).toContain(`${SITE_URL}/press`);
  });

  it("没有已发布文章时不收录 /journal", async () => {
    mockedJournal.mockResolvedValue({
      hasPublishedArticles: false,
      articles: [],
      topics: [],
    });

    const entries = await sitemap();
    expect(entries.map((entry) => entry.url)).not.toContain(`${SITE_URL}/journal`);
  });

  it("数据库异常时仍返回静态页面（fail-soft）", async () => {
    prisma.product.findMany.mockRejectedValue(new Error("db down"));
    mockedJournal.mockResolvedValue({
      hasPublishedArticles: false,
      articles: [],
      topics: [],
    });

    const entries = await sitemap();
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.map((entry) => entry.url)).toContain(`${SITE_URL}/about`);
  });
});
