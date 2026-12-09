import { getJournalFeedArticles } from "@/lib/articles";
import { JOURNAL_FEED_SIZE, JOURNAL_PATH } from "@/config/journal";
import { SITE_URL } from "@/lib/site-url";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export async function GET() {
  const articles = await getJournalFeedArticles(JOURNAL_FEED_SIZE);
  const feedUrl = `${SITE_URL}${JOURNAL_PATH}/feed.xml`;
  const channelUrl = `${SITE_URL}${JOURNAL_PATH}`;

  const items = articles
    .map((article) => {
      const link = `${SITE_URL}${JOURNAL_PATH}/${article.slug}`;
      return [
        "    <item>",
        `      <title>${escapeXml(article.title)}</title>`,
        `      <link>${escapeXml(link)}</link>`,
        `      <guid isPermaLink="true">${escapeXml(link)}</guid>`,
        `      <pubDate>${article.publishedAt.toUTCString()}</pubDate>`,
        `      <description>${escapeXml(article.description)}</description>`,
        ...article.tags.map((tag) => `      <category>${escapeXml(tag)}</category>`),
        "    </item>",
      ].join("\n");
    })
    .join("\n");

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    "    <title>NIHPLOD 旎柏 · 品牌动态</title>",
    `    <link>${escapeXml(channelUrl)}</link>`,
    "    <description>NIHPLOD 旎柏官方品牌动态：品牌新闻、活动资讯、媒体报道与护肤灵感。</description>",
    "    <language>zh-cn</language>",
    `    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>`,
    `    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml"/>`,
    items,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");

  return new Response(xml, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
      "Cache-Control": "public, max-age=0, s-maxage=60, stale-while-revalidate=300",
      "X-Robots-Tag": "noindex",
    },
  });
}
