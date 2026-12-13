import type { Metadata } from "next";
import Link from "next/link";
import Image from "next/image";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import prisma from "@/lib/prisma";
import { getCurrentAdmin } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID } from "@/lib/validation";
import { sanitizeArticleHtml } from "@/lib/html-sanitize";
import { hasMeaningfulContent } from "@/schemas/article";
import { AdminAccessDenied } from "@/components/admin/AdminAccessDenied";
import { PanelCard } from "@/components/admin/PanelCard";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "预览文章",
  robots: { index: false, follow: false },
};

function isArticleScheduled(article: {
  published: boolean;
  publishedAt: Date | string | null;
}): boolean {
  return Boolean(
    article.published && article.publishedAt && new Date(article.publishedAt).getTime() > Date.now()
  );
}

export default async function ArticlePreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ returnTo?: string }>;
}) {
  const { id } = await params;
  const { returnTo: returnToParam } = await searchParams;

  // Next.js 的 layout 门禁不会在客户端跳转时重新执行，也不阻止子段
  // 出现在 RSC Payload 中；本页是管理端少数直接查询数据库的页面，
  // 必须在查询前自行校验会话与权限（fail-closed），不能只依赖 layout。
  const admin = await getCurrentAdmin();
  if (!admin) {
    redirect("/admin-login?reauth=1");
  }
  if (!hasAdminPermission(admin, "articles:read")) {
    return <AdminAccessDenied permissions={["articles:read"]} mode="all" />;
  }

  if (!validateCUID(id)) notFound();

  const canWrite = hasAdminPermission(admin, "articles:write");
  const returnTo = returnToParam?.startsWith("/admin/articles") ? returnToParam : "";
  const editHref = `/admin/articles/${id}/edit${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ""}`;
  const listHref = returnTo || "/admin/articles";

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
      deletedAt: true,
      authorName: true,
      updatedAt: true,
      collections: {
        select: { collection: { select: { slug: true, title: true } } },
      },
    },
  });

  if (!article) notFound();

  const content = sanitizeArticleHtml(article.content);
  const scheduled = isArticleScheduled(article);
  const deleted = Boolean(article.deletedAt);
  const statusLabel = deleted
    ? "已删除"
    : scheduled
      ? "已定时"
      : article.published
        ? "已发布"
        : "草稿";
  const statusClass = deleted
    ? "rounded-full bg-status-danger-soft px-2 py-1 text-status-danger-fg"
    : scheduled
      ? "rounded-full bg-status-warning-soft px-2 py-1 text-status-warning-strong"
      : article.published
        ? "rounded-full bg-status-success-soft px-2 py-1 text-status-success-fg"
        : "rounded-full bg-surface-muted px-2 py-1 text-ink-secondary";

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-control border border-line bg-surface-subtle px-4 py-3">
        <div className="flex items-center gap-3">
          <Link
            href={canWrite && !deleted ? editHref : listHref}
            className="inline-flex items-center gap-1 text-sm text-ink-secondary transition-colors hover:text-ink"
          >
            <ArrowLeft className="h-4 w-4" />
            {canWrite && !deleted ? "返回编辑" : "返回列表"}
          </Link>
          <span className="text-xs text-ink-muted">管理员预览（不会公开）</span>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
          <span className={statusClass}>{statusLabel}</span>
          {article.collections.map((entry) => (
            <span key={entry.collection.slug} className="rounded-full bg-surface-muted px-2 py-1">
              {entry.collection.title}
            </span>
          ))}
          <Link href={listHref} className="text-brand-primary hover:underline">
            返回列表
          </Link>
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
            {article.authorName || "NIHPLOD 旎柏"} · {statusLabel} · /journal/{article.slug}
          </p>
          {article.excerpt && (
            <p className="mt-5 border-l-2 border-brand-primary/40 pl-4 text-sm leading-7 text-ink-secondary">
              {article.excerpt}
            </p>
          )}
          {hasMeaningfulContent(content) ? (
            <div className="rich-text-content mt-8" dangerouslySetInnerHTML={{ __html: content }} />
          ) : (
            <p className="mt-8 text-sm text-ink-muted">正文为空。</p>
          )}
        </article>
      </PanelCard>
    </div>
  );
}
