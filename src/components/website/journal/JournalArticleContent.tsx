"use client";

import { useCallback } from "react";
import Image from "next/image";
import { Link } from "next-view-transitions";
import { Clock3, Share2 } from "lucide-react";
import type { JournalArticleCard, JournalArticleDetail } from "@/lib/articles";
import { useToast } from "@/components/ui/Toast";
import { AdvisorCTA } from "@/components/website/AdvisorCTA";
import { formatDate } from "@/lib/format";

interface JournalArticleContentProps {
  article: JournalArticleDetail;
  relatedArticles: JournalArticleCard[];
}

function FooterCopyright() {
  return <>&copy; {new Date().getFullYear()} NIHPLOD. All Rights Reserved.</>;
}

function RelatedArticleCard({ article }: { article: JournalArticleCard }) {
  return (
    <Link
      href={`/journal/${article.slug}`}
      className="group flex gap-4 rounded-xl border border-brand-charcoal/[0.06] bg-white/50 p-3 transition-colors hover:border-brand-charcoal/[0.14] hover:bg-white"
    >
      <div className="relative h-20 w-20 shrink-0 overflow-hidden rounded-lg bg-brand-beige/30">
        {article.coverImage ? (
          <Image
            src={article.coverImage}
            alt={article.coverImageAlt || article.title}
            fill
            className="object-cover"
            sizes="80px"
          />
        ) : (
          <div className="h-full w-full bg-gradient-to-br from-brand-beige/60 to-brand-cream" />
        )}
      </div>
      <div className="min-w-0 flex-1 self-center">
        <p className="text-[12px] font-light tracking-[0.02em] text-brand-charcoal/50">
          {formatDate(article.publishedAt)}
        </p>
        <h3 className="mt-1 line-clamp-2 text-[14px] font-light leading-6 tracking-[0.04em] text-brand-charcoal">
          {article.title}
        </h3>
      </div>
    </Link>
  );
}

export function JournalArticleContent({ article, relatedArticles }: JournalArticleContentProps) {
  const { success } = useToast();

  const handleShare = useCallback(async () => {
    if (typeof window === "undefined") return;
    const url = window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title: article.title, url });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        success("链接已复制");
      } else {
        const textArea = document.createElement("textarea");
        textArea.value = url;
        document.body.appendChild(textArea);
        textArea.select();
        document.execCommand("copy");
        document.body.removeChild(textArea);
        success("链接已复制");
      }
    } catch {
      // 用户取消分享
    }
  }, [article.title, success]);

  return (
    <article className="mx-auto flex w-full max-w-4xl flex-1 flex-col">
      <header>
        <div className="flex items-start justify-between gap-3">
          <h1
            data-journal-heading
            tabIndex={-1}
            className="min-w-0 flex-1 font-sans text-[20px] font-normal tracking-[0.05em] text-brand-charcoal focus:outline-none sm:text-[22px] lg:text-[28px]"
          >
            {article.title}
          </h1>
          <button
            type="button"
            onClick={handleShare}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-brand-charcoal/60 transition-colors hover:bg-brand-beige hover:text-brand-charcoal"
            aria-label="分享文章"
          >
            <Share2 className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] font-light leading-relaxed tracking-[0.02em] text-brand-charcoal/60">
          {article.collections.map((topic) => (
            <Link
              key={topic.slug}
              href={`/journal/topics/${topic.slug}`}
              className="rounded-full border border-brand-charcoal/[0.08] bg-white/50 px-2.5 py-1 text-[11px] font-normal tracking-[0.04em] text-brand-charcoal/70 transition-colors hover:border-brand-charcoal/20 hover:text-brand-charcoal"
            >
              {topic.title}
            </Link>
          ))}
          <span>{formatDate(article.publishedAt)}</span>
          <span className="inline-flex items-center gap-1">
            <Clock3 className="h-3 w-3" />
            {article.readingMinutes} 分钟
          </span>
        </div>

        {article.excerpt && (
          <p className="mt-3 border-l-2 border-brand-primary/40 pl-4 text-[14px] font-light leading-[1.8] tracking-[0.02em] text-brand-charcoal/[0.85]">
            {article.excerpt}
          </p>
        )}
      </header>

      {article.coverImage && (
        <div className="relative mt-6 aspect-[16/9] overflow-hidden rounded-2xl bg-brand-beige/30">
          <Image
            src={article.coverImage}
            alt={article.coverImageAlt || article.title}
            fill
            priority
            className="object-cover"
            sizes="(max-width: 1024px) 100vw, 896px"
          />
        </div>
      )}

      <div className="article-prose mt-8" dangerouslySetInnerHTML={{ __html: article.content }} />

      {article.tags.length > 0 && (
        <ul className="mt-8 flex flex-wrap gap-1.5 md:gap-2">
          {article.tags.map((tag) => (
            <li
              key={tag}
              className="inline-flex items-center rounded-full border border-brand-charcoal/[0.08] bg-white/50 px-2.5 py-1 text-[11px] font-normal tracking-[0.04em] text-brand-charcoal/70 md:py-1.5 md:text-[12px]"
            >
              #{tag}
            </li>
          ))}
        </ul>
      )}

      {article.relatedProducts.length > 0 && (
        <section className="mt-12" aria-label="相关产品">
          <h2 className="text-[12px] font-light tracking-[0.08em] text-brand-charcoal/50">
            相关产品
          </h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {article.relatedProducts.map((product) => (
              <Link
                key={product.id}
                href={`/products/${product.slug}`}
                className="group flex items-center gap-4 rounded-xl border border-brand-charcoal/[0.06] bg-white/50 p-4 transition-colors hover:border-brand-charcoal/[0.14] hover:bg-white"
              >
                <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-brand-beige/30">
                  {product.image ? (
                    <Image
                      src={product.image}
                      alt={product.name}
                      fill
                      className="object-cover"
                      sizes="64px"
                    />
                  ) : (
                    <div className="h-full w-full bg-gradient-to-br from-brand-beige/60 to-brand-cream" />
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-[14px] font-light tracking-[0.04em] text-brand-charcoal">
                    {product.name}
                  </p>
                  <p className="mt-1 text-[12px] font-light tracking-[0.02em] text-brand-charcoal/50">
                    查看产品
                  </p>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      <div className="mt-10">
        <AdvisorCTA variant="discover" />
      </div>

      {relatedArticles.length > 0 && (
        <section className="mt-12" aria-label="相关阅读">
          <h2 className="text-[12px] font-light tracking-[0.08em] text-brand-charcoal/50">
            相关阅读
          </h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {relatedArticles.map((item) => (
              <RelatedArticleCard key={item.id} article={item} />
            ))}
          </div>
        </section>
      )}

      <div className="mt-auto flex flex-col items-center gap-2 pb-6 pt-16">
        <p className="text-center text-[11px] font-light tracking-[0.15em] text-brand-charcoal/[0.55]">
          <FooterCopyright />
        </p>
      </div>
    </article>
  );
}
