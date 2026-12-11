import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BlogJsonLd } from "@/components/seo/JsonLd";
import { JournalListContent } from "@/components/website/journal/JournalListContent";
import { getJournalTopics, getPublishedArticles } from "@/lib/articles";
import { JOURNAL_MAX_PAGE, JOURNAL_PAGE_SIZE } from "@/config/journal";
import { INDEXABLE_ROBOTS, NOINDEX_FOLLOW_ROBOTS } from "@/lib/seo-robots";

export const revalidate = 60;

type PageProps = {
  searchParams: Promise<{ page?: string | string[] }>;
};

function parsePage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const page = Number(raw);
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(Math.floor(page), JOURNAL_MAX_PAGE);
}

export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
  const { page: pageParam } = await searchParams;
  const page = parsePage(pageParam);
  const data = await getPublishedArticles(page, JOURNAL_PAGE_SIZE);
  const pagePath = page > 1 ? `/journal?page=${page}` : "/journal";
  const hasArticles = data.total > 0;
  const isOutOfRange = page > data.totalPages;

  return {
    title: "品牌动态",
    description: "NIHPLOD 旎柏官方品牌动态：品牌新闻、活动资讯、媒体报道与护肤灵感。",
    authors: [{ name: "NIHPLOD 官方" }],
    keywords: [
      "NIHPLOD",
      "旎柏",
      "品牌动态",
      "科学护肤",
      "成分",
      "皮肤屏障",
      "抗老",
      "护肤方法",
      "摩纳哥护肤",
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
      title: "品牌动态 | NIHPLOD 旎柏",
      description: "NIHPLOD 旎柏官方品牌动态：品牌新闻、活动资讯、媒体报道与护肤灵感。",
      images: [
        {
          url: "/images/og-image.png",
          width: 1200,
          height: 630,
          alt: "NIHPLOD 旎柏 · 品牌动态",
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: "品牌动态 | NIHPLOD 旎柏",
      description: "NIHPLOD 旎柏官方品牌动态：品牌新闻、活动资讯与护肤灵感。",
      images: ["/images/og-image.png"],
    },
    robots: hasArticles && !isOutOfRange ? INDEXABLE_ROBOTS : NOINDEX_FOLLOW_ROBOTS,
  };
}

export default async function JournalPage({ searchParams }: PageProps) {
  const { page: pageParam } = await searchParams;
  const page = parsePage(pageParam);

  const [data, topics] = await Promise.all([
    getPublishedArticles(page, JOURNAL_PAGE_SIZE),
    getJournalTopics(),
  ]);

  // 超出范围的分页在无 loading 边界时返回真实 404，避免 soft 404
  if (page > data.totalPages) {
    notFound();
  }

  const featuredTopics = topics
    .filter((topic) => topic.featured && topic.publishedCount > 0)
    .slice(0, 3);

  return (
    <>
      <BlogJsonLd />
      <JournalListContent
        mode="index"
        articles={data.items}
        featuredTopics={featuredTopics}
        pagination={{ page, totalPages: data.totalPages, total: data.total }}
      />
    </>
  );
}
