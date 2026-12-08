import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BreadcrumbJsonLd, CollectionPageJsonLd } from "@/components/seo/JsonLd";
import { JournalListContent } from "@/components/website/journal/JournalListContent";
import { getJournalTopicBySlug, getJournalTopics } from "@/lib/articles";
import { SITE_URL } from "@/lib/site-url";

export const revalidate = 60;

type PageProps = {
  params: Promise<{ slug: string }>;
};

function toAbsoluteImage(url: string | null): string {
  if (!url) return `${SITE_URL}/images/og-image.png`;
  return url.startsWith("http") ? url : `${SITE_URL}${url}`;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const topic = await getJournalTopicBySlug(slug);

  if (!topic) {
    return { title: "专题未找到", robots: { index: false, follow: false } };
  }

  const description =
    topic.description ||
    topic.subtitle ||
    `${topic.title}——NIHPLOD 旎柏官方内容专题，收录 ${topic.publishedCount} 篇文章。`;
  const pagePath = `/journal/topics/${topic.slug}`;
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
    robots: topic.canIndex ? { index: true, follow: true } : { index: false, follow: true },
  };
}

export default async function JournalTopicPage({ params }: PageProps) {
  const { slug } = await params;
  const [topic, topics] = await Promise.all([getJournalTopicBySlug(slug), getJournalTopics()]);

  if (!topic) notFound();

  const breadcrumbs = [
    { name: "首页", url: "/" },
    { name: "品牌动态", url: "/journal" },
    { name: topic.title },
  ];

  return (
    <>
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
        topics={topics}
        featuredTopics={[]}
        pagination={{ page: 1, totalPages: 1, total: topic.articles.length }}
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
