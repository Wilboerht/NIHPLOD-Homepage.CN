"use client";

import Image from "next/image";
import { Link } from "next-view-transitions";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import type { JournalArticleCard, JournalTopicSummary } from "@/lib/articles";
import { DrawerPageContainer } from "@/components/ui/DrawerPageContainer";
import { cn } from "@/lib/utils";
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
        <p className="text-[11px] tracking-[0.18em] opacity-80">专题 · {topic.publishedCount} 篇</p>
        <h3 className="mt-1 text-xl font-medium tracking-[0.04em]">{topic.title}</h3>
        {topic.subtitle && (
          <p className="mt-1 line-clamp-2 text-[13px] leading-6 opacity-85">{topic.subtitle}</p>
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
          <div className="flex h-full items-center justify-center bg-gradient-to-br from-brand-beige/60 to-brand-cream">
            <span className="text-[11px] tracking-[0.3em] text-brand-charcoal/40">
              NIHPLOD JOURNAL
            </span>
          </div>
        )}
      </div>
      <div className="flex flex-1 flex-col p-5">
        <div className="flex flex-wrap items-center gap-2 text-[11px] tracking-[0.08em] text-brand-charcoal/50">
          {article.featured && (
            <span className="rounded-full bg-brand-primary/10 px-2 py-0.5 text-brand-charcoal/70">
              精选
            </span>
          )}
          {article.collections[0] && <span>{article.collections[0].title}</span>}
          <span aria-hidden="true">·</span>
          <span>{formatDate(article.publishedAt)}</span>
        </div>
        <h2 className="mt-2 line-clamp-2 text-[17px] font-medium leading-7 tracking-[0.02em] text-brand-charcoal">
          {article.title}
        </h2>
        {article.excerpt && (
          <p className="mt-2 line-clamp-3 text-[13px] leading-6 text-brand-charcoal/65">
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
    <DrawerPageContainer wrapperClassName="!top-0 !pointer-events-none">
      <div className="texture-overlay absolute inset-0" />
      <div className="relative h-full">
        <div className="scrollbar-hide h-full overflow-y-auto overscroll-contain pb-32 pt-8 lg:pt-12">
          <div className="mx-auto w-full max-w-[1320px] px-6 lg:px-10">
            {isTopicMode ? (
              <div className="mb-8">
                <Link
                  href="/journal"
                  className="inline-flex items-center gap-1.5 text-[12px] tracking-[0.08em] text-brand-charcoal/55 transition-colors hover:text-brand-charcoal"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  返回旎柏志
                </Link>
                {topic?.coverImage && (
                  <div className="relative mt-5 aspect-[21/9] overflow-hidden rounded-2xl bg-brand-beige/30">
                    <Image
                      src={topic.coverImage}
                      alt={topic.coverImageAlt || topic.title}
                      fill
                      priority
                      className="object-cover"
                      sizes="(max-width: 1024px) 100vw, 1320px"
                    />
                  </div>
                )}
                <h1 className="mt-4 text-[28px] font-medium tracking-[0.04em] text-brand-charcoal lg:text-[36px]">
                  {topic?.title}
                </h1>
                {topic?.subtitle && (
                  <p className="mt-2 text-[14px] tracking-[0.04em] text-brand-charcoal/60">
                    {topic.subtitle}
                  </p>
                )}
                {topic?.description && (
                  <p className="mt-4 max-w-3xl whitespace-pre-line text-[14px] leading-7 text-brand-charcoal/70">
                    {topic.description}
                  </p>
                )}
              </div>
            ) : (
              <div className="mb-10">
                <p className="text-[11px] tracking-[0.3em] text-brand-charcoal/45">
                  NIHPLOD JOURNAL
                </p>
                <h1 className="mt-2 text-[30px] font-medium tracking-[0.06em] text-brand-charcoal lg:text-[40px]">
                  旎柏志
                </h1>
                <p className="mt-3 max-w-2xl text-[14px] leading-7 tracking-[0.03em] text-brand-charcoal/60">
                  关于成分、肌肤与方法的长期笔记。更少的产品，更清楚的逻辑。
                </p>
              </div>
            )}

            {!isTopicMode && featuredTopics.length > 0 && (
              <section className="mb-12" aria-label="精选专题">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-[13px] tracking-[0.16em] text-brand-charcoal/70">精选专题</h2>
                </div>
                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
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
                  className={cn(
                    "shrink-0 rounded-full border px-4 py-2 text-[12px] tracking-[0.08em] transition-colors",
                    "border-brand-charcoal/70 bg-brand-charcoal text-brand-cream"
                  )}
                >
                  全部
                </Link>
                {visibleTopics.map((entry) => (
                  <Link
                    key={entry.slug}
                    href={`/journal/topics/${entry.slug}`}
                    className="shrink-0 rounded-full border border-brand-charcoal/[0.12] bg-white/40 px-4 py-2 text-[12px] tracking-[0.08em] text-brand-charcoal/70 transition-colors hover:border-brand-charcoal/30 hover:text-brand-charcoal"
                  >
                    {entry.title}
                  </Link>
                ))}
              </nav>
            )}

            {articles.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-brand-charcoal/15 px-6 py-16 text-center">
                <p className="text-[14px] tracking-[0.08em] text-brand-charcoal/55">
                  旎柏志正在筹备中，敬请期待。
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
                className="mt-10 flex items-center justify-center gap-3 text-[13px] text-brand-charcoal/65"
              >
                <Link
                  href={pagination.page > 2 ? `/journal?page=${pagination.page - 1}` : "/journal"}
                  aria-disabled={pagination.page <= 1}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border border-brand-charcoal/[0.12] px-4 py-2 transition-colors",
                    pagination.page <= 1
                      ? "pointer-events-none opacity-40"
                      : "hover:border-brand-charcoal/30 hover:text-brand-charcoal"
                  )}
                >
                  <ChevronLeft className="h-4 w-4" />
                  上一页
                </Link>
                <span className="tracking-[0.1em]">
                  {pagination.page} / {pagination.totalPages}
                </span>
                <Link
                  href={`/journal?page=${pagination.page + 1}`}
                  aria-disabled={pagination.page >= pagination.totalPages}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border border-brand-charcoal/[0.12] px-4 py-2 transition-colors",
                    pagination.page >= pagination.totalPages
                      ? "pointer-events-none opacity-40"
                      : "hover:border-brand-charcoal/30 hover:text-brand-charcoal"
                  )}
                >
                  下一页
                  <ChevronRight className="h-4 w-4" />
                </Link>
              </nav>
            )}

            <div className="mt-16 flex flex-col items-center gap-2 pb-6">
              <p className="text-center text-[11px] font-light tracking-[0.1em] text-brand-charcoal/50">
                <FooterCopyright />
              </p>
            </div>
          </div>
        </div>
      </div>
    </DrawerPageContainer>
  );
}
