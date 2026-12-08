/**
 * 品牌动态（Journal）共享常量
 *
 * 前台页面、管理端、sitemap、RSS 与搜索引擎推送共用，避免规则漂移。
 */

export const JOURNAL_PATH = "/journal";
export const JOURNAL_TOPICS_PATH = "/journal/topics";

/** 前台列表每页文章数（3 列网格） */
export const JOURNAL_PAGE_SIZE = 9;

/** RSS 输出条数上限 */
export const JOURNAL_FEED_SIZE = 50;

/**
 * 专题页允许被搜索引擎索引的最小已发布文章数。
 * 同时要求专题开启 indexable 且填写导语。
 */
export const JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES = 3;

/** 专题导语开启索引时的最小字符数 */
export const JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION = 50;

export const ARTICLE_SLUG_MAX_LENGTH = 80;
export const ARTICLE_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * 保留 slug：与 /journal 下的静态路由（topics、feed.xml）冲突，
 * 或常被误用为操作路径（new/edit）。
 */
export const ARTICLE_SLUG_RESERVED = [
  "topics",
  "feed",
  "feed.xml",
  "rss",
  "rss.xml",
  "new",
  "edit",
] as const;

export const ARTICLE_TITLE_MAX_LENGTH = 100;
export const ARTICLE_EXCERPT_MAX_LENGTH = 500;
export const ARTICLE_CONTENT_MAX_LENGTH = 100_000;
export const ARTICLE_SEO_TITLE_MAX_LENGTH = 80;
export const ARTICLE_SEO_DESCRIPTION_MAX_LENGTH = 200;
export const ARTICLE_TAGS_MAX_COUNT = 10;
export const ARTICLE_TAG_MAX_LENGTH = 30;
export const ARTICLE_RELATED_PRODUCTS_MAX_COUNT = 12;

export function journalArticlePath(slug: string): string {
  return `${JOURNAL_PATH}/${slug}`;
}

export function journalTopicPath(slug: string): string {
  return `${JOURNAL_TOPICS_PATH}/${slug}`;
}
