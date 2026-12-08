/**
 * 站点地图生成
 * Next.js 会自动在 /sitemap.xml 生成 XML 格式的站点地图
 * 文档: https://nextjs.org/docs/app/api-reference/file-conventions/metadata/sitemap
 */
import { MetadataRoute } from "next";
import prisma from "@/lib/prisma";
import { SITE_URL as baseUrl } from "@/lib/site-url";
import { getJournalSitemapData } from "@/lib/articles";

// 默认静态缓存，60s 重新验证保证新增产品进入站点地图
export const revalidate = 60;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // 静态页面（注意：services、terms、privacy 页面设置了 noindex，不放入 sitemap）
  // 不输出 lastModified：本 sitemap 每 60s 重新生成，动态时间戳会让搜索引擎判定 lastmod 不可信
  const staticPages: MetadataRoute.Sitemap = [
    {
      url: baseUrl,
      changeFrequency: "weekly",
      priority: 1.0,
    },
    {
      url: `${baseUrl}/about`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${baseUrl}/technology`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${baseUrl}/products`,
      changeFrequency: "weekly",
      priority: 0.9,
    },
    {
      url: `${baseUrl}/guide`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${baseUrl}/faq`,
      changeFrequency: "weekly",
      priority: 0.7,
    },
    {
      url: `${baseUrl}/contact`,
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${baseUrl}/careers`,
      changeFrequency: "weekly",
      priority: 0.5,
    },
    {
      url: `${baseUrl}/press`,
      changeFrequency: "monthly",
      priority: 0.5,
    },
  ];

  // 动态产品页面
  let productPages: MetadataRoute.Sitemap = [];

  try {
    const products = await prisma.product.findMany({
      where: { published: true, category: { visible: true } },
      select: { slug: true, updatedAt: true },
    });

    productPages = products.map((product) => ({
      url: `${baseUrl}/products/${product.slug}`,
      lastModified: product.updatedAt,
      changeFrequency: "weekly" as const,
      priority: 0.7,
    }));
  } catch (error) {
    // 数据库短暂不可用时仍返回 200 + 静态页面，避免爬虫拿到 500 后降低抓取频率。
    // 产品恢复后，下一次 revalidate 会重新把产品 URL 加回来。
    console.error("Sitemap: Failed to fetch products, serving static pages only:", error);
  }

  // 品牌动态：仅在存在已发布文章时收录栏目页；专题需开启索引且达到门槛
  const journal = await getJournalSitemapData();
  const journalPages: MetadataRoute.Sitemap = [];

  if (journal.hasPublishedArticles) {
    journalPages.push({
      url: `${baseUrl}/journal`,
      changeFrequency: "weekly",
      priority: 0.8,
    });
  }

  for (const topic of journal.topics) {
    journalPages.push({
      url: `${baseUrl}/journal/topics/${topic.slug}`,
      lastModified: topic.lastModified,
      changeFrequency: "weekly",
      priority: 0.6,
    });
  }

  for (const article of journal.articles) {
    journalPages.push({
      url: `${baseUrl}/journal/${article.slug}`,
      lastModified: article.lastModified,
      changeFrequency: "monthly",
      priority: 0.7,
    });
  }

  return [...staticPages, ...productPages, ...journalPages];
}
