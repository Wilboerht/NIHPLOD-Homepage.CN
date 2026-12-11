"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, History } from "lucide-react";
import { ArticleForm, type ArticleFormInitialData } from "@/components/admin/ArticleForm";
import { IconButton } from "@/components/admin/IconButton";
import { RevisionDialog } from "@/components/admin/RevisionDialog";
import { PageHeader } from "@/components/admin/PageHeader";
import { RequirePermission } from "@/components/admin/RequirePermission";
import { ErrorState, PageStack } from "@/components/admin";
import { Spinner } from "@/components/ui/Spinner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { apiGet, ApiError } from "@/lib/api-client";
import { apiConsole } from "@/lib/logger";

interface ArticleData extends ArticleFormInitialData {
  id: string;
  deletedAt: string | null;
}

function isArticleScheduled(article: { published: boolean; publishedAt: string | null }): boolean {
  return Boolean(
    article.published && article.publishedAt && new Date(article.publishedAt).getTime() > Date.now()
  );
}

function EditArticleContent() {
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const articleId = params.id as string;
  const returnToParam = searchParams.get("returnTo") ?? "";
  const backHref = returnToParam.startsWith("/admin/articles") ? returnToParam : "/admin/articles";
  const { error: showError } = useToast();

  const [article, setArticle] = useState<ArticleData | null>(null);
  const [loading, setLoading] = useState(true);
  const [revisionsOpen, setRevisionsOpen] = useState(false);

  useEffect(() => {
    const fetchArticle = async () => {
      try {
        const data = await apiGet<ArticleData>(`/api/admin/articles/${articleId}`);
        setArticle(data);
      } catch (error) {
        apiConsole.error("获取文章数据失败:", error);
        if (error instanceof ApiError && error.status === 404) {
          showError("文章不存在");
        } else {
          showError("获取文章失败");
        }
        router.push(backHref);
      } finally {
        setLoading(false);
      }
    };
    void fetchArticle();
  }, [articleId, backHref, router, showError]);

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Spinner size="lg" label="页面加载中" />
      </div>
    );
  }

  if (!article) {
    return (
      <PageStack>
        <ErrorState
          title="文章未找到"
          description="该文章可能已被删除或不存在。"
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/articles">返回文章列表</Link>
            </Button>
          }
        />
      </PageStack>
    );
  }

  if (article.deletedAt) {
    return (
      <PageStack>
        <ErrorState
          title="文章在回收站中"
          description="请先在文章列表的「回收站」中恢复，再进行编辑。"
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/admin/articles?status=deleted">前往回收站</Link>
            </Button>
          }
        />
      </PageStack>
    );
  }

  const scheduled = isArticleScheduled(article);

  return (
    <PageStack>
      <div className="flex items-start gap-1 sm:gap-2">
        <IconButton href={backHref} label="返回文章列表" className="-ml-2 -mt-2 shrink-0 sm:-mt-1">
          <ArrowLeft className="h-5 w-5" />
        </IconButton>
        <div className="min-w-0 flex-1">
          <PageHeader
            title="编辑文章"
            description={article.title}
            accessory={
              <Badge variant={scheduled ? "warning" : article.published ? "success" : "default"}>
                {scheduled ? "已定时" : article.published ? "已发布" : "草稿"}
              </Badge>
            }
            actions={
              <Button
                type="button"
                variant="outline"
                size="sm"
                leftIcon={<History className="h-4 w-4" />}
                onClick={() => setRevisionsOpen(true)}
              >
                版本历史
              </Button>
            }
          />
        </div>
      </div>
      <ArticleForm
        articleId={articleId}
        initialData={{
          title: article.title,
          slug: article.slug,
          excerpt: article.excerpt,
          content: article.content,
          coverImage: article.coverImage,
          coverImageAlt: article.coverImageAlt,
          tags: article.tags,
          authorName: article.authorName,
          featured: article.featured,
          order: article.order,
          seoTitle: article.seoTitle,
          seoDescription: article.seoDescription,
          published: article.published,
          publishedAt: article.publishedAt,
          collectionIds: article.collectionIds,
          relatedProductIds: article.relatedProductIds,
          updatedAt: article.updatedAt,
        }}
      />

      <RevisionDialog
        open={revisionsOpen}
        articleId={articleId}
        onClose={() => setRevisionsOpen(false)}
        onRestored={() => window.location.reload()}
      />
    </PageStack>
  );
}

export default function EditArticlePage() {
  return (
    <RequirePermission permission="articles:read">
      <RequirePermission permission="articles:write">
        <EditArticleContent />
      </RequirePermission>
    </RequirePermission>
  );
}
