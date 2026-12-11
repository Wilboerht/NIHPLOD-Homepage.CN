"use client";

import { useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ArticleForm } from "@/components/admin/ArticleForm";
import { IconButton } from "@/components/admin/IconButton";
import { PageHeader } from "@/components/admin/PageHeader";
import { RequirePermission } from "@/components/admin/RequirePermission";
import { PageStack } from "@/components/admin";

function NewArticleContent() {
  const searchParams = useSearchParams();
  const returnToParam = searchParams.get("returnTo") ?? "";
  const backHref = returnToParam.startsWith("/admin/articles") ? returnToParam : "/admin/articles";

  return (
    <PageStack>
      <div className="flex items-start gap-1 sm:gap-2">
        <IconButton href={backHref} label="返回文章列表" className="-ml-2 -mt-2 shrink-0 sm:-mt-1">
          <ArrowLeft className="h-5 w-5" />
        </IconButton>
        <div className="min-w-0 flex-1">
          <PageHeader title="新增文章" description="创建品牌动态文章；保存草稿后可随时预览" />
        </div>
      </div>
      <ArticleForm />
    </PageStack>
  );
}

export default function NewArticlePage() {
  return (
    <RequirePermission permission="articles:read">
      <RequirePermission permission="articles:write">
        <NewArticleContent />
      </RequirePermission>
    </RequirePermission>
  );
}
