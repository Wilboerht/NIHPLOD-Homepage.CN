"use client";

import Image from "next/image";
import { Link } from "next-view-transitions";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { JournalArticleCard, JournalTopicSummary } from "@/lib/articles";
import { formatDate } from "@/lib/format";

interface JournalListContentProps {
  mode: "index" | "topic";
  articles: JournalArticleCard[];
  topics: JournalTopicSummary[];
  featuredTopics: JournalTopicSummary[];
  pagination: { page: number; totalPages: number; total: number };
  topic?: {
    title: string;
    subtitle: string | null;
    description: string | null;
    slug: string;
    publishedCount: number;
    coverImage: string | null;
    coverImageAlt: string | null;
  };
}

function FooterCopyright() {
  return <>&copy; {new Date().getFullYear()} NIHPLOD. All Rights Reserved.</>;
}

function TopicCard({ topic }: { topic: JournalTopicSummary }) {
  return (
    <Link
      href={`/journal/topics/${topic.slug}`}
      className="group relative flex min-h-[220px] flex-col justify-end overflow-hidden rounded-2xl bg-brand-beige/30 p-5 transition-transform duration-500 hover:-translate-y-0.5"
    >
      {topic.coverImage ? (
        <Image
          src={topic.coverImage}
          alt={topic.coverImageAlt || topic.title}
          fill
          className="object-cover transition-transform duration-700 group-hover:scale-[1.03]"
          sizes="(max-width: 1024px) 100vw, 33vw"
        />
      ) : (
        <div className="absolute inset-0 bg-gradient-to-br from-brand-beige/70 to-brand-cream" />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-black/10 to-transparent" />
      <div className="relative z-10 text-white">
        <p className="text-[12px] font-light tracking-[0.08em] opacity-80">
          专题 · {topic.publishedCount} 篇
        </p>
        <h3 className="mt-1 line-clamp-2 text-[19px] font-normal tracking-[0.1em]">
          {topic.title}
        </h3>
        {topic.subtitle && (
          <p className="mt-1 line-clamp-2 text-[13px] font-light leading-6 opacity-85">
            {topic.subtitle}
          </p>
        )}
      </div>
    </Link>
  );
}

function ArticleCard({ article }: { article: JournalArticleCard }) {
  return (
    <Link
      href={`/journal/${article.slug}`}
      className="group flex flex-col overflow-hidden rounded-2xl border border-brand-charcoal/[0.06] bg-white/60 transition-all duration-500 hover:-translate-y-0.5 hover:border-brand-charcoal/[0.12] hover:bg-white"
    >
      <div className="relative aspect-[16/10] overflow-hidden bg-brand-beige/30">
        {article.coverImage ? (
          <Image
            src={article.coverImage}
            alt={article.coverImageAlt || article.title}
            fill
            className="object-cover transition-transform duration-700 group-hover:scale-[1.03]"
            sizes="(max-width: 768px) 100vw, (max-width: 1280px) 50vw, 33vw"
          />
        ) : (
          <div className="h-full w-full bg-gradient-to-br from-brand-beige/60 to-brand-cream" />
        )}
      </div>
      <div className="flex flex-1 flex-col p-5">
        <div className="flex flex-wrap items-center gap-2 text-[12px] font-light tracking-[0.02em] text-brand-charcoal/50">
          {article.featured && (
            <span className="rounded-full border border-brand-charcoal/[0.08] bg-white/50 px-2.5 py-1 text-[11px] font-normal tracking-[0.04em] text-brand-charcoal/70">
              精选
            </span>
          )}
          {article.collections[0] && <span>{article.collections[0].title}</span>}
          <span aria-hidden="true">·</span>
          <span>{formatDate(article.publishedAt)}</span>
        </div>
        <h2 className="mt-2 line-clamp-2 text-[15px] font-light leading-7 tracking-[0.06em] text-brand-charcoal">
          {article.title}
        </h2>
        {article.excerpt && (
          <p className="mt-2 line-clamp-3 text-[13px] font-light leading-[1.8] tracking-[0.04em] text-brand-charcoal/60">
            {article.excerpt}
          </p>
        )}
      </div>
    </Link>
  );
}

export function JournalListContent({
  mode,
  articles,
  topics,
  featuredTopics,
  pagination,
  topic,
}: JournalListContentProps) {
  const visibleTopics = topics.filter((entry) => entry.publishedCount > 0);
  const isTopicMode = mode === "topic";

  return (
    <div className="flex w-full flex-1 flex-col">
      {isTopicMode ? (
        <div className="mb-8">
          {topic?.coverImage && (
            <div className="relative mb-6 aspect-[16/9] overflow-hidden rounded-2xl bg-brand-beige/30 lg:aspect-[21/9]">
              <Image
                src={topic.coverImage}
                alt={topic.coverImageAlt || topic.title}
                fill
                priority
                className="object-cover"
                sizes="(max-width: 1024px) 100vw, 1920px"
              />
            </div>
          )}
          <h1
            data-journal-heading
            tabIndex={-1}
            className="font-sans text-[20px] font-normal tracking-[0.05em] text-brand-charcoal focus:outline-none sm:text-[22px] lg:text-[28px]"
          >
            {topic?.title}
          </h1>
          {topic?.subtitle && (
            <p className="mt-2 text-[13px] font-light leading-[1.8] tracking-[0.02em] text-brand-charcoal/60">
              {topic.subtitle}
            </p>
          )}
          {topic?.description && (
            <p className="mt-3 max-w-2xl whitespace-pre-line text-[14px] font-light leading-[1.8] tracking-[0.02em] text-brand-charcoal/[0.85]">
              {topic.description}
            </p>
          )}
        </div>
      ) : (
        <div className="mb-8">
          <h1
            data-journal-heading
            tabIndex={-1}
            className="font-sans text-[20px] font-normal tracking-[0.05em] text-brand-charcoal focus:outline-none sm:text-[22px] lg:text-[28px]"
          >
            品牌动态
          </h1>
          <p className="mt-3 max-w-2xl text-[14px] font-light leading-[1.8] tracking-[0.02em] text-brand-charcoal/70">
            了解 NIHPLOD 旎柏的品牌新闻、活动资讯与护肤灵感。
          </p>
        </div>
      )}

      {!isTopicMode && featuredTopics.length > 0 && (
        <section className="mb-10" aria-label="精选专题">
          <h2 className="text-[12px] font-light tracking-[0.08em] text-brand-charcoal/50">
            精选专题
          </h2>
          <div className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {featuredTopics.map((entry) => (
              <TopicCard key={entry.slug} topic={entry} />
            ))}
          </div>
        </section>
      )}

      {!isTopicMode && visibleTopics.length > 0 && (
        <nav
          aria-label="专题筛选"
          className="scrollbar-hide -mx-1 mb-8 flex gap-2 overflow-x-auto px-1 pb-1"
        >
          <Link
            href="/journal"
            className="shrink-0 rounded-full border border-brand-charcoal/[0.08] bg-brand-charcoal px-3 py-1.5 text-[11px] font-normal tracking-[0.04em] text-brand-cream"
          >
            全部
          </Link>
          {visibleTopics.map((entry) => (
            <Link
              key={entry.slug}
              href={`/journal/topics/${entry.slug}`}
              className="shrink-0 rounded-full border border-brand-charcoal/[0.08] bg-white/50 px-3 py-1.5 text-[11px] font-normal tracking-[0.04em] text-brand-charcoal/70 transition-colors hover:border-brand-charcoal/20 hover:text-brand-charcoal"
            >
              {entry.title}
            </Link>
          ))}
        </nav>
      )}

      {articles.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-brand-charcoal/[0.15] px-6 py-16 text-center">
          <p className="text-[14px] font-light tracking-[0.02em] text-brand-charcoal/50">
            品牌动态正在筹备中，敬请期待。
          </p>
        </div>
      ) : (
        <section aria-label="文章列表" className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {articles.map((article) => (
            <ArticleCard key={article.id} article={article} />
          ))}
        </section>
      )}

      {!isTopicMode && pagination.totalPages > 1 && (
        <nav
          aria-label="分页"
          className="mt-10 flex items-center justify-center gap-3 text-[12px] font-light tracking-[0.04em] text-brand-charcoal/60"
        >
          {pagination.page <= 1 ? (
            <span
              aria-disabled="true"
              className="inline-flex items-center gap-1 rounded-full border border-brand-charcoal/[0.08] px-3 py-1.5 opacity-40"
            >
              <ChevronLeft className="h-4 w-4" />
              上一页
            </span>
          ) : (
            <Link
              href={pagination.page > 2 ? `/journal?page=${pagination.page - 1}` : "/journal"}
              rel="prev"
              className="inline-flex items-center gap-1 rounded-full border border-brand-charcoal/[0.08] px-3 py-1.5 transition-colors hover:border-brand-charcoal/20 hover:text-brand-charcoal"
            >
              <ChevronLeft className="h-4 w-4" />
              上一页
            </Link>
          )}
          <span className="tracking-[0.06em]">
            {pagination.page} / {pagination.totalPages}
          </span>
          {pagination.page >= pagination.totalPages ? (
            <span
              aria-disabled="true"
              className="inline-flex items-center gap-1 rounded-full border border-brand-charcoal/[0.08] px-3 py-1.5 opacity-40"
            >
              下一页
              <ChevronRight className="h-4 w-4" />
            </span>
          ) : (
            <Link
              href={`/journal?page=${pagination.page + 1}`}
              rel="next"
              className="inline-flex items-center gap-1 rounded-full border border-brand-charcoal/[0.08] px-3 py-1.5 transition-colors hover:border-brand-charcoal/20 hover:text-brand-charcoal"
            >
              下一页
              <ChevronRight className="h-4 w-4" />
            </Link>
          )}
        </nav>
      )}

      <div className="mt-auto flex flex-col items-center gap-2 pb-6 pt-16">
        <p className="text-center text-[11px] font-light tracking-[0.15em] text-brand-charcoal/[0.55]">
          <FooterCopyright />
        </p>
      </div>
    </div>
  );
}
