import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { ArticleJsonLd, BlogJsonLd, BreadcrumbJsonLd } from "@/components/seo/JsonLd";
import { JournalArticleContent } from "@/components/website/journal/JournalArticleContent";
import {
  findArticleRedirectPath,
  getPublishedArticleBySlug,
  getRelatedArticles,
} from "@/lib/articles";
import { SITE_URL } from "@/lib/site-url";

export const revalidate = 60;

type PageProps = {
  params: Promise<{ slug: string }>;
};

function toAbsoluteImage(url: string | null): string {
  if (!url) return `${SITE_URL}/images/og-image.png`;
  return url.startsWith("http") ? url : `${SITE_URL}${url}`;
}

function toDescription(article: {
  seoDescription?: string | null;
  excerpt?: string | null;
  content?: string | null;
}): string {
  const fallback = "NIHPLOD 旎柏官方内容专栏：成分研究、肌肤问题、护理方法与摩纳哥实验室手记。";
  const raw =
    article.seoDescription ||
    article.excerpt ||
    (article.content
      ? article.content
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
      : "");
  if (!raw) return fallback;
  return raw.length > 160 ? `${raw.slice(0, 160).trimEnd()}…` : raw;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const article = await getPublishedArticleBySlug(slug);

  if (!article) {
    // 与产品页一致：metadata 阶段返回 noindex，由 page 的 notFound() 输出 404
    return { title: "文章未找到", robots: { index: false, follow: false } };
  }

  const description = toDescription(article);
  const pagePath = `/journal/${article.slug}`;
  const imageUrl = toAbsoluteImage(article.coverImage);
  const title = article.seoTitle ? { absolute: article.seoTitle } : article.title;
  const ogImage = article.coverImage
    ? { url: imageUrl, alt: article.coverImageAlt || article.title }
    : { url: imageUrl, width: 1200, height: 630, alt: "NIHPLOD 旎柏 · 品牌动态" };

  return {
    title,
    description,
    authors: [{ name: article.authorName || "NIHPLOD 官方" }],
    keywords: ["NIHPLOD", "旎柏", "品牌动态", ...article.tags],
    alternates: {
      canonical: pagePath,
      languages: {
        "zh-CN": pagePath,
        "x-default": pagePath,
      },
      types: {
        "application/rss+xml": "/journal/feed.xml",
      },
    },
    openGraph: {
      type: "article",
      locale: "zh_CN",
      url: pagePath,
      siteName: "NIHPLOD 旎柏",
      title: article.seoTitle || `${article.title} | 品牌动态`,
      description,
      publishedTime: article.publishedAt.toISOString(),
      modifiedTime: article.updatedAt.toISOString(),
      authors: [article.authorName || "NIHPLOD 旎柏"],
      section: article.collections[0]?.title,
      tags: article.tags,
      images: [ogImage],
    },
    twitter: {
      card: "summary_large_image",
      title: article.seoTitle || `${article.title} | 品牌动态`,
      description,
      images: [imageUrl],
    },
    robots: { index: true, follow: true },
  };
}

export default async function JournalArticlePage({ params }: PageProps) {
  const { slug } = await params;
  const article = await getPublishedArticleBySlug(slug);

  if (!article) {
    const redirectTo = await findArticleRedirectPath(slug);
    if (redirectTo) permanentRedirect(redirectTo);
    notFound();
  }

  const relatedArticles = await getRelatedArticles(article.id, article.collectionIds, 3);

  const breadcrumbs = [
    { name: "首页", url: "/" },
    { name: "品牌动态", url: "/journal" },
    { name: article.title },
  ];

  return (
    <>
      <BlogJsonLd />
      <ArticleJsonLd
        article={{
          title: article.title,
          slug: article.slug,
          excerpt: article.excerpt,
          content: article.content,
          coverImage: article.coverImage,
          publishedAt: article.publishedAt,
          updatedAt: article.updatedAt,
          authorName: article.authorName,
          tags: article.tags,
          collections: article.collections,
          seoDescription: article.seoDescription,
        }}
      />
      <BreadcrumbJsonLd items={breadcrumbs} />
      <JournalArticleContent article={article} relatedArticles={relatedArticles} />
    </>
  );
}
