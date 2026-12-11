import Image from "next/image";
import { Link } from "next-view-transitions";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { JournalArticleCard, JournalTopicSummary } from "@/lib/articles";
import { formatDate } from "@/lib/format";

interface JournalListContentProps {
  mode: "index" | "topic";
  articles: JournalArticleCard[];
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

function TopicCard({ topic, priority }: { topic: JournalTopicSummary; priority?: boolean }) {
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
          priority={priority}
          className="object-cover transition-transform duration-700 group-hover:scale-[1.03]"
          sizes="(max-width: 768px) 100vw, (max-width: 1024px) 50vw, 33vw"
        />
      ) : (
        <div className="absolute inset-0 bg-gradient-to-br from-brand-beige/70 to-brand-cream" />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/20 to-transparent" />
      <div className="relative z-10 text-white">
        <p className="text-[12px] font-light tracking-[0.08em] text-white/90">
          专题 · {topic.publishedCount} 篇
        </p>
        <h3 className="mt-1 line-clamp-2 text-[19px] font-normal tracking-[0.1em]">
          {topic.title}
        </h3>
        {topic.subtitle && (
          <p className="mt-1 line-clamp-2 text-[13px] font-light leading-6 text-white/90">
            {topic.subtitle}
          </p>
        )}
      </div>
    </Link>
  );
}

function ArticleRow({ article }: { article: JournalArticleCard }) {
  const publishedAt = new Date(article.publishedAt);
  const publishedAtIso = Number.isNaN(publishedAt.getTime())
    ? undefined
    : publishedAt.toISOString();

  return (
    <Link
      href={`/journal/${article.slug}`}
      className="group grid gap-x-8 gap-y-1.5 py-5 sm:grid-cols-[112px_minmax(0,1fr)] sm:py-6"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] font-light tracking-[0.04em] text-brand-charcoal/45 sm:flex-col sm:items-start sm:gap-1 sm:pt-1">
        <time dateTime={publishedAtIso}>{formatDate(article.publishedAt)}</time>
        {article.collections[0] && (
          <span className="text-brand-primary/70">{article.collections[0].title}</span>
        )}
      </div>
      <div className="min-w-0">
        <h2 className="text-[15px] font-light leading-[1.8] tracking-[0.04em] text-brand-charcoal transition-colors duration-300 group-hover:text-brand-primary sm:text-[16px]">
          {article.title}
        </h2>
        {article.excerpt && (
          <p className="mt-1 line-clamp-2 text-[13px] font-light leading-[1.75] tracking-[0.02em] text-brand-charcoal/55">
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
  featuredTopics,
  pagination,
  topic,
}: JournalListContentProps) {
  const isTopicMode = mode === "topic";
  const paginationBasePath = isTopicMode && topic ? `/journal/topics/${topic.slug}` : "/journal";
  const pageHref = (page: number) =>
    page <= 1 ? paginationBasePath : `${paginationBasePath}?page=${page}`;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col">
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
            <p className="mt-2 text-[13px] font-light leading-[1.8] tracking-[0.02em] text-brand-charcoal/75">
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
          <h2 className="text-[12px] font-light tracking-[0.12em] text-brand-charcoal/55">
            精选专题
          </h2>
          <div className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {featuredTopics.map((entry, index) => (
              <TopicCard key={entry.slug} topic={entry} priority={index === 0} />
            ))}
          </div>
        </section>
      )}

      {articles.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-brand-charcoal/[0.15] px-6 py-16 text-center">
          <p className="text-[14px] font-light tracking-[0.02em] text-brand-charcoal/70">
            {isTopicMode ? "该专题暂无内容，敬请期待。" : "品牌动态正在筹备中，敬请期待。"}
          </p>
          {isTopicMode && (
            <Link
              href="/journal"
              className="mt-4 inline-flex items-center text-[13px] font-light tracking-[0.04em] text-brand-charcoal underline-offset-4 hover:underline"
            >
              返回品牌动态
            </Link>
          )}
        </div>
      ) : (
        <section aria-label="文章列表">
          <div className="flex items-baseline justify-between border-b border-brand-charcoal/[0.08] pb-3">
            <h2 className="text-[12px] font-light tracking-[0.12em] text-brand-charcoal/55">
              {isTopicMode ? "文章" : "最新动态"}
            </h2>
            <span className="text-[11px] font-light tracking-[0.08em] text-brand-charcoal/40">
              共 {pagination.total} 篇
            </span>
          </div>
          <div className="divide-y divide-brand-charcoal/[0.06]">
            {articles.map((article) => (
              <ArticleRow key={article.id} article={article} />
            ))}
          </div>
        </section>
      )}

      {pagination.totalPages > 1 && (
        <nav
          aria-label="分页"
          className="mt-10 flex items-center justify-center gap-3 text-[12px] font-light tracking-[0.04em] text-brand-charcoal/75"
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
              href={pageHref(pagination.page - 1)}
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
              href={pageHref(pagination.page + 1)}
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
        <p className="text-center text-[11px] font-light tracking-[0.15em] text-brand-charcoal/70">
          <FooterCopyright />
        </p>
      </div>
    </div>
  );
}
