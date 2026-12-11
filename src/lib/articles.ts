/**
 * 品牌动态前台数据访问。
 *
 * - 所有公开查询强制 `published=true && publishedAt <= now`
 * - 列表/详情/专题读操作通过 unstable_cache（JOURNAL_TAG）跨请求缓存，后台变更时失效
 * - 核心列表/专题不吞数据库异常（避免把空结果缓存 60 秒），RSS/sitemap 保持 fail-soft
 */
import { cache } from "react";
import { unstable_cache } from "next/cache";
import prisma from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { JOURNAL_TAG } from "@/lib/cache-tags";
import { canCollectionBeIndexed } from "@/lib/article-collections";
import {
  enhanceArticleImageSources,
  htmlToPlainText,
  sanitizeArticleHtml,
} from "@/lib/html-sanitize";
import { ARTICLE_SLUG_MAX_LENGTH, ARTICLE_SLUG_REGEX, JOURNAL_PAGE_SIZE } from "@/config/journal";

export interface JournalArticleCard {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  coverImage: string | null;
  coverImageAlt: string | null;
  tags: string[];
  featured: boolean;
  publishedAt: string;
  collections: { slug: string; title: string }[];
}

export interface JournalArticleDetail extends JournalArticleCard {
  content: string;
  seoTitle: string | null;
  seoDescription: string | null;
  authorName: string | null;
  collectionIds: string[];
  updatedAt: string;
  readingMinutes: number;
  relatedProducts: {
    id: string;
    name: string;
    slug: string;
    image: string | null;
  }[];
}

export interface JournalTopicSummary {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  coverImage: string | null;
  coverImageAlt: string | null;
  featured: boolean;
  indexable: boolean;
  order: number;
  publishedCount: number;
  canIndex: boolean;
  updatedAt: string;
}

export interface JournalTopicDetail extends JournalTopicSummary {
  articles: JournalArticleCard[];
}

export interface JournalFeedArticle {
  slug: string;
  title: string;
  description: string;
  publishedAt: string;
  tags: string[];
}

function publishedArticleWhere(now: Date) {
  return { published: true, publishedAt: { lte: now }, deletedAt: null };
}

/** 估算中文为主的阅读时长（分钟） */
export function estimateReadingMinutes(html: string | null | undefined): number {
  const text = htmlToPlainText(html);
  if (!text) return 1;
  const cjkCount = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latinWords = text
    .replace(/[\u4e00-\u9fff]/g, " ")
    .split(/\s+/)
    .filter(Boolean).length;
  const minutes = Math.ceil(cjkCount / 400 + latinWords / 200);
  return Math.max(1, minutes);
}

/** 从正文生成摘要（用于文章保存时自动补全、RSS 描述） */
export function buildExcerptFromContent(html: string | null | undefined, maxLength = 150): string {
  const text = htmlToPlainText(html).replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > maxLength ? `${text.slice(0, maxLength).trimEnd()}…` : text;
}

const getPublishedArticlesUncached = async (page: number, pageSize: number) => {
  const now = new Date();
  const where = publishedArticleWhere(now);
  const [total, rows] = await Promise.all([
    prisma.article.count({ where }),
    prisma.article.findMany({
      where,
      orderBy: [{ featured: "desc" }, { publishedAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        slug: true,
        title: true,
        excerpt: true,
        coverImage: true,
        coverImageAlt: true,
        tags: true,
        featured: true,
        publishedAt: true,
        collections: {
          select: { collection: { select: { slug: true, title: true } } },
        },
      },
    }),
  ]);

  const items: JournalArticleCard[] = rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt: row.excerpt,
    coverImage: row.coverImage,
    coverImageAlt: row.coverImageAlt,
    tags: row.tags,
    featured: row.featured,
    publishedAt: (row.publishedAt ?? now).toISOString(),
    collections: row.collections.map((item) => item.collection),
  }));

  return {
    items,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
};

const getPublishedArticlesCached = unstable_cache(
  getPublishedArticlesUncached,
  ["journal-articles"],
  { tags: [JOURNAL_TAG], revalidate: 60 }
);

// fail-soft 放在缓存外层：数据库异常时不把空结果写进缓存
export const getPublishedArticles = cache(async (page: number, pageSize: number) => {
  try {
    return await getPublishedArticlesCached(page, pageSize);
  } catch (error) {
    apiConsole.error("获取品牌动态文章列表失败:", error);
    return { items: [] as JournalArticleCard[], total: 0, page, pageSize, totalPages: 1 };
  }
});

const getPublishedArticleBySlugUncached = async (
  slug: string
): Promise<JournalArticleDetail | null> => {
  const now = new Date();
  const article = await prisma.article.findFirst({
    where: { slug, ...publishedArticleWhere(now) },
    select: {
      id: true,
      slug: true,
      title: true,
      excerpt: true,
      content: true,
      coverImage: true,
      coverImageAlt: true,
      tags: true,
      featured: true,
      publishedAt: true,
      updatedAt: true,
      authorName: true,
      seoTitle: true,
      seoDescription: true,
      collections: {
        select: { collection: { select: { id: true, slug: true, title: true } } },
      },
      relatedProducts: {
        where: { product: { published: true, category: { visible: true } } },
        orderBy: { order: "asc" },
        select: {
          product: {
            select: {
              id: true,
              name: true,
              slug: true,
              images: {
                orderBy: { order: "asc" },
                take: 1,
                select: { url: true },
              },
            },
          },
        },
      },
    },
  });

  if (!article || !article.publishedAt) return null;

  const content = enhanceArticleImageSources(sanitizeArticleHtml(article.content));

  return {
    id: article.id,
    slug: article.slug,
    title: article.title,
    excerpt: article.excerpt,
    coverImage: article.coverImage,
    coverImageAlt: article.coverImageAlt,
    tags: article.tags,
    featured: article.featured,
    publishedAt: article.publishedAt.toISOString(),
    updatedAt: article.updatedAt.toISOString(),
    authorName: article.authorName,
    seoTitle: article.seoTitle,
    seoDescription: article.seoDescription,
    content,
    readingMinutes: estimateReadingMinutes(content),
    collections: article.collections.map(({ collection }) => ({
      slug: collection.slug,
      title: collection.title,
    })),
    collectionIds: article.collections.map(({ collection }) => collection.id),
    relatedProducts: article.relatedProducts.map(({ product }) => ({
      id: product.id,
      name: product.name,
      slug: product.slug,
      image: product.images[0]?.url ?? null,
    })),
  };
};

const getPublishedArticleBySlugCached = unstable_cache(
  getPublishedArticleBySlugUncached,
  ["journal-article-detail"],
  { tags: [JOURNAL_TAG], revalidate: 60 }
);

function isValidJournalSlug(slug: string): boolean {
  return (
    slug.length >= 2 && slug.length <= ARTICLE_SLUG_MAX_LENGTH && ARTICLE_SLUG_REGEX.test(slug)
  );
}

/** 非法 slug 不进入 unstable_cache，避免任意字符串制造无界缓存键 */
export const getPublishedArticleBySlug = cache(async (slug: string) => {
  if (!isValidJournalSlug(slug)) return null;
  return getPublishedArticleBySlugCached(slug);
});

/** 旧 slug → 当前已发布文章路径（用于 308 永久重定向） */
export const findArticleRedirectPath = cache(async (slug: string): Promise<string | null> => {
  if (!isValidJournalSlug(slug)) return null;
  try {
    const now = new Date();
    const redirect = await prisma.articleSlugRedirect.findUnique({
      where: { oldSlug: slug },
      select: {
        article: {
          select: { slug: true, published: true, publishedAt: true, deletedAt: true },
        },
      },
    });
    const target = redirect?.article;
    if (!target?.published || target.deletedAt || !target.publishedAt || target.publishedAt > now) {
      return null;
    }
    return `/journal/${target.slug}`;
  } catch (error) {
    apiConsole.error("解析品牌动态文章 slug 重定向失败:", error);
    return null;
  }
});

const getJournalTopicsUncached = async (): Promise<JournalTopicSummary[]> => {
  const now = new Date();
  const rows = await prisma.articleCollection.findMany({
    orderBy: [{ order: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      slug: true,
      title: true,
      subtitle: true,
      description: true,
      coverImage: true,
      coverImageAlt: true,
      featured: true,
      indexable: true,
      order: true,
      updatedAt: true,
      _count: {
        select: {
          items: {
            where: { article: publishedArticleWhere(now) },
          },
        },
      },
    },
  });

  return rows.map((row) => {
    const publishedCount = row._count.items;
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      subtitle: row.subtitle,
      description: row.description,
      coverImage: row.coverImage,
      coverImageAlt: row.coverImageAlt,
      featured: row.featured,
      indexable: row.indexable,
      order: row.order,
      updatedAt: row.updatedAt.toISOString(),
      publishedCount,
      canIndex: canCollectionBeIndexed(row, publishedCount),
    };
  });
};

const getJournalTopicsCached = unstable_cache(getJournalTopicsUncached, ["journal-topics"], {
  tags: [JOURNAL_TAG],
  revalidate: 60,
});

// fail-soft 放在缓存外层：数据库异常时不把空结果写进缓存
export const getJournalTopics = cache(async () => {
  try {
    return await getJournalTopicsCached();
  } catch (error) {
    apiConsole.error("获取品牌动态专题列表失败:", error);
    return [] as JournalTopicSummary[];
  }
});

const getJournalTopicBySlugUncached = async (
  slug: string,
  page: number,
  pageSize: number
): Promise<JournalTopicDetail | null> => {
  const now = new Date();
  const publishedWhere = { article: publishedArticleWhere(now) };
  const topic = await prisma.articleCollection.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      title: true,
      subtitle: true,
      description: true,
      coverImage: true,
      coverImageAlt: true,
      featured: true,
      indexable: true,
      order: true,
      updatedAt: true,
      _count: {
        select: { items: { where: publishedWhere } },
      },
      items: {
        where: publishedWhere,
        orderBy: [{ order: "asc" }, { article: { publishedAt: "desc" } }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          article: {
            select: {
              id: true,
              slug: true,
              title: true,
              excerpt: true,
              coverImage: true,
              coverImageAlt: true,
              tags: true,
              featured: true,
              publishedAt: true,
              collections: {
                select: { collection: { select: { slug: true, title: true } } },
              },
            },
          },
        },
      },
    },
  });

  // 没有已发布文章的专题不对外展示（专题创建后、文章上线前不暴露标题/导语/封面）
  if (!topic || topic._count.items === 0) return null;

  const articles: JournalArticleCard[] = topic.items.map(({ article }) => ({
    id: article.id,
    slug: article.slug,
    title: article.title,
    excerpt: article.excerpt,
    coverImage: article.coverImage,
    coverImageAlt: article.coverImageAlt,
    tags: article.tags,
    featured: article.featured,
    publishedAt: (article.publishedAt ?? now).toISOString(),
    collections: article.collections.map((item) => item.collection),
  }));

  return {
    id: topic.id,
    slug: topic.slug,
    title: topic.title,
    subtitle: topic.subtitle,
    description: topic.description,
    coverImage: topic.coverImage,
    coverImageAlt: topic.coverImageAlt,
    featured: topic.featured,
    indexable: topic.indexable,
    order: topic.order,
    updatedAt: topic.updatedAt.toISOString(),
    publishedCount: topic._count.items,
    canIndex: canCollectionBeIndexed(topic, topic._count.items),
    articles,
  };
};

const getJournalTopicBySlugCached = unstable_cache(
  getJournalTopicBySlugUncached,
  ["journal-topic-detail"],
  { tags: [JOURNAL_TAG], revalidate: 60 }
);

/** 非法 slug 不进入 unstable_cache，避免任意字符串制造无界缓存键 */
export const getJournalTopicBySlug = cache(
  async (slug: string, page = 1, pageSize = JOURNAL_PAGE_SIZE) => {
    if (!isValidJournalSlug(slug)) return null;
    return getJournalTopicBySlugCached(slug, page, pageSize);
  }
);

const relatedArticlesUncached = async (
  articleId: string,
  collectionIds: string[],
  take: number
): Promise<JournalArticleCard[]> => {
  const now = new Date();
  const where = {
    id: { not: articleId },
    ...publishedArticleWhere(now),
    ...(collectionIds.length > 0
      ? { collections: { some: { collectionId: { in: collectionIds } } } }
      : {}),
  };

  const rows = await prisma.article.findMany({
    where,
    orderBy: [{ publishedAt: "desc" }, { id: "asc" }],
    take,
    select: {
      id: true,
      slug: true,
      title: true,
      excerpt: true,
      coverImage: true,
      coverImageAlt: true,
      tags: true,
      featured: true,
      publishedAt: true,
      collections: {
        select: { collection: { select: { slug: true, title: true } } },
      },
    },
  });

  const mapRows = (items: typeof rows): JournalArticleCard[] =>
    items.map((row) => ({
      id: row.id,
      slug: row.slug,
      title: row.title,
      excerpt: row.excerpt,
      coverImage: row.coverImage,
      coverImageAlt: row.coverImageAlt,
      tags: row.tags,
      featured: row.featured,
      publishedAt: (row.publishedAt ?? now).toISOString(),
      collections: row.collections.map((item) => item.collection),
    }));

  const cards = mapRows(rows);
  if (cards.length > 0) return cards;

  // 没有共同专题或相关文章时，回退到最新文章
  const fallbackRows = await prisma.article.findMany({
    where: { id: { not: articleId }, ...publishedArticleWhere(now) },
    orderBy: [{ publishedAt: "desc" }, { id: "asc" }],
    take,
    select: {
      id: true,
      slug: true,
      title: true,
      excerpt: true,
      coverImage: true,
      coverImageAlt: true,
      tags: true,
      featured: true,
      publishedAt: true,
      collections: {
        select: { collection: { select: { slug: true, title: true } } },
      },
    },
  });
  return mapRows(fallbackRows);
};

const getRelatedArticlesCached = unstable_cache(
  relatedArticlesUncached,
  ["journal-related-articles"],
  { tags: [JOURNAL_TAG], revalidate: 60 }
);

// fail-soft 放在缓存外层：数据库异常时不把空结果写进缓存
export const getRelatedArticles = cache(
  async (articleId: string, collectionIds: string[], take: number) => {
    try {
      return await getRelatedArticlesCached(articleId, collectionIds, take);
    } catch (error) {
      apiConsole.error("获取品牌动态相关文章失败:", error);
      return [] as JournalArticleCard[];
    }
  }
);

/** 文章发布后，用于搜索引擎推送：返回满足索引条件的专题 slug */
export async function getQualifiedTopicSlugsForArticle(articleId: string): Promise<string[]> {
  try {
    const now = new Date();
    const rows = await prisma.articleCollection.findMany({
      where: { indexable: true, items: { some: { articleId } } },
      select: {
        slug: true,
        indexable: true,
        description: true,
        _count: {
          select: {
            items: { where: { article: publishedArticleWhere(now) } },
          },
        },
      },
    });
    return rows
      .filter((row) => canCollectionBeIndexed(row, row._count.items))
      .map((row) => row.slug);
  } catch (error) {
    apiConsole.error("获取品牌动态可索引专题失败:", error);
    return [];
  }
}

/** sitemap 数据（fail-soft） */
export async function getJournalSitemapData(): Promise<{
  hasPublishedArticles: boolean;
  articles: { slug: string; lastModified: Date }[];
  topics: { slug: string; lastModified: Date }[];
}> {
  try {
    const now = new Date();
    const where = publishedArticleWhere(now);
    const [articleCount, articles, topics] = await Promise.all([
      prisma.article.count({ where }),
      prisma.article.findMany({
        where,
        select: { slug: true, updatedAt: true },
        orderBy: [{ publishedAt: "desc" }, { id: "asc" }],
      }),
      prisma.articleCollection.findMany({
        orderBy: [{ order: "asc" }, { createdAt: "asc" }],
        select: {
          slug: true,
          updatedAt: true,
          indexable: true,
          description: true,
          _count: { select: { items: { where: { article: where } } } },
          items: {
            where: { article: where },
            select: { article: { select: { updatedAt: true } } },
          },
        },
      }),
    ]);

    return {
      hasPublishedArticles: articleCount > 0,
      articles: articles.map((article) => ({
        slug: article.slug,
        lastModified: article.updatedAt,
      })),
      topics: topics
        .filter((topic) => canCollectionBeIndexed(topic, topic._count.items))
        .map((topic) => {
          const latestArticleUpdate = topic.items.reduce<Date>(
            (latest, item) => (item.article.updatedAt > latest ? item.article.updatedAt : latest),
            topic.updatedAt
          );
          return { slug: topic.slug, lastModified: latestArticleUpdate };
        }),
    };
  } catch (error) {
    apiConsole.error("获取品牌动态 sitemap 数据失败:", error);
    return { hasPublishedArticles: false, articles: [], topics: [] };
  }
}

/** RSS 数据（fail-soft） */
export async function getJournalFeedArticles(limit: number): Promise<JournalFeedArticle[]> {
  try {
    const now = new Date();
    const rows = await prisma.article.findMany({
      where: publishedArticleWhere(now),
      orderBy: [{ publishedAt: "desc" }, { id: "asc" }],
      take: limit,
      select: {
        id: true,
        slug: true,
        title: true,
        excerpt: true,
        tags: true,
        publishedAt: true,
      },
    });

    const missingExcerptIds = rows.filter((row) => !row.excerpt?.trim()).map((row) => row.id);
    const contentById = new Map<string, string>();
    if (missingExcerptIds.length > 0) {
      const contents = await prisma.article.findMany({
        where: { id: { in: missingExcerptIds } },
        select: { id: true, content: true },
      });
      contents.forEach((row) => contentById.set(row.id, row.content));
    }

    return rows.map((row) => ({
      slug: row.slug,
      title: row.title,
      description: row.excerpt?.trim() || buildExcerptFromContent(contentById.get(row.id), 200),
      publishedAt: (row.publishedAt ?? now).toISOString(),
      tags: row.tags,
    }));
  } catch (error) {
    apiConsole.error("获取品牌动态 RSS 数据失败:", error);
    return [];
  }
}
