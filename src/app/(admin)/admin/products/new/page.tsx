"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { ProductForm } from "@/components/admin/ProductForm";
import { IconButton } from "@/components/admin/IconButton";
import { PageHeader } from "@/components/admin/PageHeader";
import { Spinner } from "@/components/ui/Spinner";
import { Button } from "@/components/ui/Button";
import { RequirePermission } from "@/components/admin/RequirePermission";
import { apiGet } from "@/lib/api-client";
import { deferInEffect } from "@/hooks/deferInEffect";
import { ErrorState, PageStack } from "@/components/admin";

interface Category {
  id: string;
  name: string;
  slug: string;
}

function NewProductContent() {
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadCategories = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    // 使用管理端接口：包含隐藏分类（公开接口仅返回 visible 分类）
    apiGet<Category[]>("/api/admin/categories")
      .then((data) => setCategories(data))
      .catch(() => setLoadError("分类列表加载失败，请重试"))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    deferInEffect(loadCategories);
  }, [loadCategories]);

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Spinner size="lg" label="页面加载中" />
      </div>
    );
  }

  if (loadError) {
    return (
      <PageStack>
        <ErrorState
          title={loadError}
          description="新增产品依赖分类数据，加载成功后才能继续。"
          action={
            <Button variant="outline" size="sm" onClick={loadCategories}>
              重新加载
            </Button>
          }
        />
      </PageStack>
    );
  }

  return (
    <PageStack>
      <div className="flex items-start gap-1 sm:gap-2">
        <IconButton
          href="/admin/products"
          label="返回产品列表"
          className="-ml-2 -mt-2 shrink-0 sm:-mt-1"
        >
          <ArrowLeft className="h-5 w-5" />
        </IconButton>
        <div className="min-w-0 flex-1">
          <PageHeader title="新增产品" description="创建新的产品" />
        </div>
      </div>
      <ProductForm mode="create" categories={categories} />
    </PageStack>
  );
}

export default function NewProductPage() {
  return (
    <RequirePermission permission="products:write">
      <RequirePermission permission="categories:read">
        <NewProductContent />
      </RequirePermission>
    </RequirePermission>
  );
}
