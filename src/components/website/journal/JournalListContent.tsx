import Image from "next/image";
import { Link } from "next-view-transitions";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { JournalArticleCard, JournalTopicSummary } from "@/lib/articles";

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

const YEAR_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
});

const MONTH_DAY_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "long",
  day: "numeric",
});

function parsePublishedAt(value: string): Date | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function articleYear(value: string): string {
  const date = parsePublishedAt(value);
  if (!date) return "—";
  const year = YEAR_FORMATTER.formatToParts(date).find((part) => part.type === "year")?.value;
  return year ?? "—";
}

function formatMonthDay(value: string): string {
  const date = parsePublishedAt(value);
  return date ? MONTH_DAY_FORMATTER.format(date) : "-";
}

interface ArticleYearGroup {
  year: string;
  articles: JournalArticleCard[];
}

function groupArticlesByYear(articles: JournalArticleCard[]): ArticleYearGroup[] {
  const groups: ArticleYearGroup[] = [];
  const indexByYear = new Map<string, number>();
  for (const article of articles) {
    const year = articleYear(article.publishedAt);
    const index = indexByYear.get(year);
    if (index === undefined) {
      indexByYear.set(year, groups.length);
      groups.push({ year, articles: [article] });
    } else {
      groups[index].articles.push(article);
    }
  }
  return groups;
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
      className="group flex items-baseline justify-between gap-6 py-3"
    >
      <h2 className="min-w-0 flex-1 text-[15px] font-light leading-[1.7] tracking-[0.03em] text-brand-charcoal transition-colors duration-300 group-hover:text-brand-primary sm:truncate sm:text-[16px]">
        {article.title}
      </h2>
      <time
        dateTime={publishedAtIso}
        className="shrink-0 text-[12px] font-light tracking-[0.04em] text-brand-charcoal/65 sm:text-[13px]"
      >
        {formatMonthDay(article.publishedAt)}
      </time>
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
    <div className="flex w-full flex-1 flex-col">
      {isTopicMode ? (
        <div className="mb-10">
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
        <div className="mb-10">
          <h1
            data-journal-heading
            tabIndex={-1}
            className="font-sans text-[20px] font-normal tracking-[0.05em] text-brand-charcoal focus:outline-none sm:text-[22px] lg:text-[28px]"
          >
            品牌动态
          </h1>
          <p className="mt-3 max-w-2xl text-[14px] font-light leading-[1.8] tracking-[0.02em] text-brand-charcoal/75">
            了解 NIHPLOD 旎柏的品牌新闻、活动资讯与护肤灵感。
          </p>
        </div>
      )}

      {!isTopicMode && featuredTopics.length > 0 && (
        <section className="mb-10" aria-label="精选专题">
          <h2 className="text-[12px] font-normal tracking-[0.12em] text-brand-charcoal/70">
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
        <div className="space-y-12">
          {groupArticlesByYear(articles).map((group) => (
            <section key={group.year} aria-label={`${group.year} 年`}>
              <h2 className="text-[18px] font-normal tracking-[0.06em] text-brand-charcoal">
                {group.year}
              </h2>
              <div className="mt-3 grid grid-cols-1 gap-x-20 min-[1800px]:grid-cols-2">
                {group.articles.map((article) => (
                  <ArticleRow key={article.id} article={article} />
                ))}
              </div>
            </section>
          ))}
        </div>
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
