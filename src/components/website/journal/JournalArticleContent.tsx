"use client";

import { useCallback } from "react";
import Image from "next/image";
import { Link } from "next-view-transitions";
import { ArrowLeft, Clock3, Share2 } from "lucide-react";
import type { JournalArticleCard, JournalArticleDetail } from "@/lib/articles";
import { DrawerPageContainer } from "@/components/ui/DrawerPageContainer";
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
        <p className="text-[11px] tracking-[0.08em] text-brand-charcoal/45">
          {formatDate(article.publishedAt)}
        </p>
        <h3 className="mt-1 line-clamp-2 text-[14px] font-medium leading-6 text-brand-charcoal">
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
    <DrawerPageContainer wrapperClassName="!top-0 !pointer-events-none">
      <div className="texture-overlay absolute inset-0" />
      <div className="relative h-full">
        <div className="scrollbar-hide h-full overflow-y-auto overscroll-contain pb-32 pt-8 lg:pt-12">
          <div className="mx-auto w-full max-w-[980px] px-6 lg:px-10">
            <Link
              href="/journal"
              className="inline-flex items-center gap-1.5 text-[12px] tracking-[0.08em] text-brand-charcoal/55 transition-colors hover:text-brand-charcoal"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              返回品牌动态
            </Link>

            <header className="mt-6">
              <div className="flex flex-wrap items-center gap-2 text-[11px] tracking-[0.1em] text-brand-charcoal/55">
                {article.collections.map((topic) => (
                  <Link
                    key={topic.slug}
                    href={`/journal/topics/${topic.slug}`}
                    className="rounded-full border border-brand-charcoal/[0.12] px-2.5 py-1 transition-colors hover:border-brand-charcoal/30 hover:text-brand-charcoal"
                  >
                    {topic.title}
                  </Link>
                ))}
                <span>{formatDate(article.publishedAt)}</span>
                <span className="inline-flex items-center gap-1">
                  <Clock3 className="h-3 w-3" />
                  {article.readingMinutes} 分钟
                </span>
                <button
                  type="button"
                  onClick={handleShare}
                  aria-label="分享文章"
                  className="ml-auto inline-flex items-center gap-1 rounded-full border border-brand-charcoal/[0.12] px-2.5 py-1 transition-colors hover:border-brand-charcoal/30 hover:text-brand-charcoal"
                >
                  <Share2 className="h-3 w-3" />
                  分享
                </button>
              </div>
              <h1 className="mt-4 text-[28px] font-medium leading-[1.35] tracking-[0.03em] text-brand-charcoal lg:text-[40px]">
                {article.title}
              </h1>
              {article.excerpt && (
                <p className="mt-4 border-l-2 border-brand-primary/40 pl-4 text-[15px] leading-7 text-brand-charcoal/65">
                  {article.excerpt}
                </p>
              )}
            </header>

            {article.coverImage && (
              <div className="relative mt-8 aspect-[16/9] overflow-hidden rounded-2xl bg-brand-beige/30">
                <Image
                  src={article.coverImage}
                  alt={article.coverImageAlt || article.title}
                  fill
                  priority
                  className="object-cover"
                  sizes="(max-width: 1024px) 100vw, 980px"
                />
              </div>
            )}

            <div
              className="article-prose mt-10"
              dangerouslySetInnerHTML={{ __html: article.content }}
            />

            {article.tags.length > 0 && (
              <div className="mt-10 flex flex-wrap gap-2">
                {article.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full bg-brand-charcoal/[0.05] px-3 py-1 text-[11px] tracking-[0.08em] text-brand-charcoal/60"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            )}

            {article.relatedProducts.length > 0 && (
              <section className="mt-14" aria-label="相关产品">
                <h2 className="text-[13px] tracking-[0.16em] text-brand-charcoal/70">相关产品</h2>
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
                        <p className="text-[14px] font-medium text-brand-charcoal">
                          {product.name}
                        </p>
                        <p className="mt-1 text-[12px] tracking-[0.06em] text-brand-charcoal/55">
                          查看产品
                        </p>
                      </div>
                    </Link>
                  ))}
                </div>
              </section>
            )}

            <div className="mt-12">
              <AdvisorCTA variant="discover" />
            </div>

            {relatedArticles.length > 0 && (
              <section className="mt-14" aria-label="相关阅读">
                <h2 className="text-[13px] tracking-[0.16em] text-brand-charcoal/70">相关阅读</h2>
                <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {relatedArticles.map((item) => (
                    <RelatedArticleCard key={item.id} article={item} />
                  ))}
                </div>
              </section>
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
