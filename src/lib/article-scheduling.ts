import { prisma } from "@/lib/prisma";
import { invalidateJournalCache } from "@/lib/article-collections";
import { journalArticlePath, journalTopicPath } from "@/config/journal";
import { pushSearchEngines } from "@/lib/search-push";

/**
 * 定时发布到期任务：把已到发布时间但尚未通知的定时文章推入搜索引擎，并主动失效前台缓存。
 * 立即发布的文章在保存时已写入 publishedNotifiedAt，不会重复处理。
 */
export async function publishDueScheduledArticles(limit = 30): Promise<number> {
  const now = new Date();
  const due = await prisma.article.findMany({
    where: {
      published: true,
      deletedAt: null,
      publishedAt: { lte: now },
      publishedNotifiedAt: null,
    },
    orderBy: { publishedAt: "asc" },
    take: limit,
    select: {
      id: true,
      slug: true,
      collections: { select: { collection: { select: { slug: true } } } },
    },
  });
  if (due.length === 0) return 0;

  const topicSlugs = Array.from(
    new Set(due.flatMap((article) => article.collections.map((entry) => entry.collection.slug)))
  );
  invalidateJournalCache({
    articleSlugs: due.map((article) => article.slug),
    topicSlugs,
  });
  pushSearchEngines([
    "/journal",
    ...due.map((article) => journalArticlePath(article.slug)),
    ...topicSlugs.map((slug) => journalTopicPath(slug)),
  ]);
  await prisma.article.updateMany({
    where: { id: { in: due.map((article) => article.id) } },
    data: { publishedNotifiedAt: now },
  });
  return due.length;
}
