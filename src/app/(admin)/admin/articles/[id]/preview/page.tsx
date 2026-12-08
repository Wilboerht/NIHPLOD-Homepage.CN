import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import prisma from "@/lib/prisma";
import { validateCUID } from "@/lib/validation";
import { sanitizeArticleHtml } from "@/lib/html-sanitize";
import { PanelCard } from "@/components/admin/PanelCard";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "预览文章",
  robots: { index: false, follow: false },
};

export default async function ArticlePreviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!validateCUID(id)) notFound();

  const article = await prisma.article.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      slug: true,
      excerpt: true,
      content: true,
      coverImage: true,
      coverImageAlt: true,
      published: true,
      publishedAt: true,
      authorName: true,
      updatedAt: true,
      collections: {
        select: { collection: { select: { slug: true, title: true } } },
      },
    },
  });

  if (!article) notFound();

  const content = sanitizeArticleHtml(article.content);

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-control border border-line bg-surface-subtle px-4 py-3">
        <div className="flex items-center gap-3">
          <Link
            href={`/admin/articles/${article.id}/edit`}
            className="inline-flex items-center gap-1 text-sm text-ink-secondary transition-colors hover:text-ink"
          >
            <ArrowLeft className="h-4 w-4" />
            返回编辑
          </Link>
          <span className="text-xs text-ink-muted">管理员预览（不会公开）</span>
        </div>
        <div className="flex items-center gap-2 text-xs text-ink-muted">
          <span
            className={
              article.published
                ? "rounded-full bg-status-success-soft px-2 py-1 text-status-success-fg"
                : "rounded-full bg-surface-muted px-2 py-1 text-ink-secondary"
            }
          >
            {article.published ? "已发布" : "草稿"}
          </span>
          {article.collections.map((entry) => (
            <span key={entry.collection.slug} className="rounded-full bg-surface-muted px-2 py-1">
              {entry.collection.title}
            </span>
          ))}
        </div>
      </div>

      <PanelCard padding="none">
        <article className="p-6 lg:p-10">
          {article.coverImage && (
            <div className="relative mb-8 aspect-[16/9] overflow-hidden rounded-control bg-surface-muted">
              <Image
                src={article.coverImage}
                alt={article.coverImageAlt || article.title}
                fill
                className="object-cover"
                sizes="(max-width: 768px) 100vw, 768px"
                priority
              />
            </div>
          )}
          <h1 className="text-2xl font-medium text-ink lg:text-3xl">{article.title}</h1>
          <p className="mt-3 text-sm text-ink-muted">
            {article.authorName || "NIHPLOD 旎柏"} · {article.publishedAt ? "已发布" : "未发布"} ·
            /journal/{article.slug}
          </p>
          {article.excerpt && (
            <p className="mt-5 border-l-2 border-brand-primary/40 pl-4 text-sm leading-7 text-ink-secondary">
              {article.excerpt}
            </p>
          )}
          {content ? (
            <div className="article-prose mt-8" dangerouslySetInnerHTML={{ __html: content }} />
          ) : (
            <p className="mt-8 text-sm text-ink-muted">正文为空。</p>
          )}
        </article>
      </PanelCard>
    </div>
  );
}
