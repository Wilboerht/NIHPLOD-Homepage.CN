import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BlogJsonLd, BreadcrumbJsonLd, CollectionPageJsonLd } from "@/components/seo/JsonLd";
import { JournalListContent } from "@/components/website/journal/JournalListContent";
import { getJournalTopicBySlug } from "@/lib/articles";
import { JOURNAL_MAX_PAGE, JOURNAL_PAGE_SIZE } from "@/config/journal";
import { SITE_URL } from "@/lib/site-url";
import { INDEXABLE_ROBOTS, NOINDEX_FOLLOW_ROBOTS } from "@/lib/seo-robots";

export const revalidate = 60;

type PageProps = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ page?: string | string[] }>;
};

function parsePage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const page = Number(raw);
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(Math.floor(page), JOURNAL_MAX_PAGE);
}

function toAbsoluteImage(url: string | null): string {
  if (!url) return `${SITE_URL}/images/og-image.png`;
  return url.startsWith("http") ? url : `${SITE_URL}${url}`;
}

export async function generateMetadata({ params, searchParams }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const { page: pageParam } = await searchParams;
  const page = parsePage(pageParam);
  const topic = await getJournalTopicBySlug(slug);

  if (!topic) {
    return { title: "专题未找到", robots: NOINDEX_FOLLOW_ROBOTS };
  }

  const totalPages = Math.max(1, Math.ceil(topic.publishedCount / JOURNAL_PAGE_SIZE));
  const rawDescription =
    topic.description ||
    topic.subtitle ||
    `${topic.title}——NIHPLOD 旎柏官方内容专题，收录 ${topic.publishedCount} 篇文章。`;
  const description =
    rawDescription.length > 160 ? `${rawDescription.slice(0, 160).trimEnd()}…` : rawDescription;
  const pagePath =
    page > 1 ? `/journal/topics/${topic.slug}?page=${page}` : `/journal/topics/${topic.slug}`;
  const imageUrl = toAbsoluteImage(topic.coverImage);
  const ogImage = topic.coverImage
    ? { url: imageUrl, alt: topic.coverImageAlt || topic.title }
    : { url: imageUrl, width: 1200, height: 630, alt: `${topic.title} | 品牌动态` };

  return {
    title: topic.title,
    description,
    authors: [{ name: "NIHPLOD 官方" }],
    keywords: [
      "NIHPLOD",
      "旎柏",
      "品牌动态",
      topic.title,
      ...(topic.subtitle ? [topic.subtitle] : []),
    ],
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
      type: "website",
      locale: "zh_CN",
      url: pagePath,
      siteName: "NIHPLOD 旎柏",
      title: `${topic.title} | 品牌动态`,
      description,
      images: [ogImage],
    },
    twitter: {
      card: "summary_large_image",
      title: `${topic.title} | 品牌动态`,
      description,
      images: [imageUrl],
    },
    robots:
      topic.canIndex && page === 1 && page <= totalPages ? INDEXABLE_ROBOTS : NOINDEX_FOLLOW_ROBOTS,
  };
}

export default async function JournalTopicPage({ params, searchParams }: PageProps) {
  const { slug } = await params;
  const { page: pageParam } = await searchParams;
  const page = parsePage(pageParam);
  const topic = await getJournalTopicBySlug(slug, page, JOURNAL_PAGE_SIZE);

  if (!topic) notFound();
  const totalPages = Math.max(1, Math.ceil(topic.publishedCount / JOURNAL_PAGE_SIZE));
  if (page > totalPages) notFound();

  const breadcrumbs = [
    { name: "首页", url: "/" },
    { name: "品牌动态", url: "/journal" },
    { name: topic.title },
  ];

  return (
    <>
      <BlogJsonLd />
      <CollectionPageJsonLd
        name={topic.title}
        description={topic.description || topic.subtitle}
        url={`/journal/topics/${topic.slug}`}
        items={topic.articles.map((article) => ({
          name: article.title,
          url: `/journal/${article.slug}`,
        }))}
      />
      <BreadcrumbJsonLd items={breadcrumbs} />
      <JournalListContent
        mode="topic"
        articles={topic.articles}
        featuredTopics={[]}
        pagination={{ page, totalPages, total: topic.publishedCount }}
        topic={{
          title: topic.title,
          subtitle: topic.subtitle,
          description: topic.description,
          slug: topic.slug,
          publishedCount: topic.publishedCount,
          coverImage: topic.coverImage,
          coverImageAlt: topic.coverImageAlt,
        }}
      />
    </>
  );
}
