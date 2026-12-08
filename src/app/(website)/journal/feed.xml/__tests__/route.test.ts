import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/articles", () => ({
  getJournalFeedArticles: vi.fn(),
}));

import { GET } from "../route";
import { getJournalFeedArticles } from "@/lib/articles";

const mockedGetFeed = vi.mocked(getJournalFeedArticles);

describe("GET /journal/feed.xml", () => {
  beforeEach(() => {
    mockedGetFeed.mockReset();
  });

  it("输出 RSS，转义标题并包含文章链接", async () => {
    mockedGetFeed.mockResolvedValue([
      {
        slug: "what-is-liposome",
        title: "脂质体 <与> 吸收率",
        description: "摘要 & 说明",
        publishedAt: new Date("2026-12-08T00:00:00Z"),
        tags: ["成分", "屏障修护"],
      },
    ]);

    const response = await GET();
    const xml = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("application/rss+xml");
    expect(xml).toContain("<title>脂质体 &lt;与&gt; 吸收率</title>");
    expect(xml).toContain("<description>摘要 &amp; 说明</description>");
    expect(xml).toContain("/journal/what-is-liposome");
    expect(xml).toContain("<category>成分</category>");
  });

  it("没有文章时仍返回合法频道结构", async () => {
    mockedGetFeed.mockResolvedValue([]);
    const response = await GET();
    const xml = await response.text();
    expect(xml).toContain("<channel>");
    expect(xml).not.toContain("<item>");
  });
});
