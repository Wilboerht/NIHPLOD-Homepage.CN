import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BlogJsonLd } from "@/components/seo/JsonLd";
import { JournalListContent } from "@/components/website/journal/JournalListContent";
import { getJournalTopics, getPublishedArticles } from "@/lib/articles";
import { JOURNAL_PAGE_SIZE } from "@/config/journal";

export const revalidate = 60;

type PageProps = {
  searchParams: Promise<{ page?: string | string[] }>;
};

function parsePage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  const page = Number(raw);
  return Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
}

export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
  const { page: pageParam } = await searchParams;
  const page = parsePage(pageParam);
  const data = await getPublishedArticles(page, JOURNAL_PAGE_SIZE);
  const pagePath = page > 1 ? `/journal?page=${page}` : "/journal";
  const hasArticles = data.total > 0;

  return {
    title: "品牌动态",
    description:
      "NIHPLOD 旎柏官方内容专栏：成分研究、肌肤问题、护理方法与摩纳哥实验室手记。更少的产品，更清楚的逻辑。",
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
      description:
        "关于成分、肌肤与方法的长期笔记。NIHPLOD 旎柏官方内容专栏，更少的产品，更清楚的逻辑。",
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
      description: "关于成分、肌肤与方法的长期笔记。",
      images: ["/images/og-image.png"],
    },
    robots: hasArticles ? { index: true, follow: true } : { index: false, follow: true },
  };
}

export default async function JournalPage({ searchParams }: PageProps) {
  const { page: pageParam } = await searchParams;
  const page = parsePage(pageParam);

  const [data, topics] = await Promise.all([
    getPublishedArticles(page, JOURNAL_PAGE_SIZE),
    getJournalTopics(),
  ]);

  if (data.total > 0 && page > data.totalPages) {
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
        topics={topics}
        featuredTopics={featuredTopics}
        pagination={{ page, totalPages: data.totalPages, total: data.total }}
      />
    </>
  );
}
