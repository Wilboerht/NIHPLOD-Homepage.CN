"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Plus, RefreshCw, RotateCw } from "lucide-react";
import {
  AdminSearchInput,
  ErrorState,
  PageHeader,
  PageStack,
  PanelCard,
  ProductsTable,
  RequirePermission,
} from "@/components/admin";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Select, SelectOption } from "@/components/ui/Select";
import { apiGet, apiPost, ApiError } from "@/lib/api-client";
import { useToast } from "@/components/ui/Toast";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { isTotpRequired, useTotpConfirm } from "@/hooks/useTotpConfirm";

// 产品类型
interface ProductItem {
  id: string;
  name: string;
  nameEn: string;
  slug: string;
  price: number;
  capacity: string | null;
  category: { id: string; name: string; slug: string };
  image: { id: string; url: string; alt: string | null } | null;
  published: boolean;
  effectivePublished?: boolean;
  advisorAiEnabled: boolean;
  advisorAiEffective?: boolean;
  order: number;
  createdAt: string;
  updatedAt: string;
}

interface Category {
  id: string;
  name: string;
  slug: string;
}

export default function AdminProductsPage() {
  return (
    <RequirePermission permission="products:read">
      <AdminProductsContent />
    </RequirePermission>
  );
}

function AdminProductsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { error: showError, success: showSuccess } = useToast();
  const { requireTotp, totpModal } = useTotpConfirm();

  // 状态
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 10,
    total: 0,
    totalPages: 0,
  });

  // 从 URL 获取筛选参数（非法值回退默认，避免 NaN 传给 API）
  const pageParam = Number(searchParams.get("page"));
  const page = Number.isFinite(pageParam) && pageParam >= 1 ? Math.floor(pageParam) : 1;
  const pageSizeParam = Number(searchParams.get("pageSize"));
  const pageSize =
    Number.isFinite(pageSizeParam) && pageSizeParam >= 1
      ? Math.min(100, Math.floor(pageSizeParam))
      : 10;
  const categoryId = searchParams.get("categoryId") || "";
  const rawStatus = searchParams.get("status") || "all";
  const rawAi = searchParams.get("ai") || "all";
  const rawSortBy = searchParams.get("sortBy") || "";
  const rawSortOrder = searchParams.get("sortOrder") || "";
  const status = ["all", "published", "draft"].includes(rawStatus) ? rawStatus : "all";
  const ai = ["all", "enabled", "disabled"].includes(rawAi) ? rawAi : "all";
  const search = searchParams.get("search") || "";
  const sortBy = ["createdAt", "updatedAt", "name", "order", "price"].includes(rawSortBy)
    ? rawSortBy
    : "";
  // 默认交给 API 的 order asc；只有显式排序时才携带 sortOrder，
  // 避免默认 desc 与“数字越小越靠前”的业务语义相反。
  const sortOrder = ["asc", "desc"].includes(rawSortOrder) ? rawSortOrder : "";
  const effectiveSortOrder = sortBy ? (sortOrder as "asc" | "desc") || "asc" : undefined;
  const listQuery = searchParams.toString();
  const returnTo = `/admin/products${listQuery ? `?${listQuery}` : ""}`;

  // 权限：逐项删除/批量删除/编辑发布分别对应不同权限点（与 API 层一致）
  const { can: canAdmin } = useAdminPermissions();
  const canBatchDelete = canAdmin("products:batch-delete");
  const canDelete = canAdmin("products:delete");
  const canWriteProducts = canAdmin("products:write");
  const canReadCategories = canAdmin("categories:read");
  const canEditProducts = canWriteProducts && canReadCategories;

  // 获取分类列表（管理端接口：包含隐藏分类，公开接口仅返回 visible 分类）
  useEffect(() => {
    if (!canReadCategories) return;
    apiGet<Category[]>("/api/admin/categories")
      .then((data) => setCategories(data))
      .catch(() => showError("加载分类列表失败"));
  }, [canReadCategories, showError]);

  // 获取产品列表
  const takeLatestProducts = useLatestRequest();
  const fetchProducts = useCallback(async () => {
    const isLatest = takeLatestProducts();
    setLoading(true);
    try {
      const data = await apiGet<{ products: ProductItem[]; pagination: typeof pagination }>(
        "/api/admin/products",
        {
          page,
          pageSize,
          categoryId,
          status: status === "all" ? undefined : status,
          ai: ai === "all" ? undefined : ai,
          search,
          sortBy: sortBy || undefined,
          sortOrder: effectiveSortOrder,
        }
      );
      if (!isLatest()) return;
      setLoadError("");
      setProducts(data.products);
      setPagination(data.pagination);
    } catch (error) {
      if (!isLatest()) return;
      if (error instanceof ApiError && error.status === 401) {
        router.push("/admin-login?reauth=1");
        return;
      }
      setLoadError(error instanceof Error ? error.message : "列表加载失败，请重试");
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [
    page,
    pageSize,
    categoryId,
    status,
    ai,
    search,
    sortBy,
    effectiveSortOrder,
    router,
    takeLatestProducts,
  ]);

  useEffect(() => {
    deferInEffect(fetchProducts);
  }, [fetchProducts]);

  // 更新 URL 参数；搜索输入防抖后使用 replace，避免每次击键产生历史记录
  const updateParams = (
    updates: Record<string, string | null>,
    options: { replace?: boolean } = {}
  ) => {
    const params = new URLSearchParams(searchParams.toString());

    Object.entries(updates).forEach(([key, value]) => {
      if (value === null || value === "" || value === "all") {
        params.delete(key);
      } else {
        params.set(key, value);
      }
    });

    // 更改筛选条件时重置页码
    if (!("page" in updates)) {
      params.delete("page");
    }

    const query = params.toString();
    const target = `/admin/products${query ? `?${query}` : ""}`;
    if (options.replace) router.replace(target);
    else router.push(target);
  };

  // URL 中 page 越界时收敛到最后一页
  useEffect(() => {
    if (pagination.totalPages > 0 && page > pagination.totalPages) {
      updateParams({ page: String(pagination.totalPages) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pagination.totalPages]);

  // 状态筛选选项
  const statusOptions: SelectOption[] = [
    { value: "all", label: "全部状态" },
    { value: "published", label: "已发布" },
    { value: "draft", label: "草稿" },
  ];

  // AI 顾问筛选选项
  const aiOptions: SelectOption[] = [
    { value: "all", label: "AI 全部" },
    { value: "enabled", label: "AI 已开放" },
    { value: "disabled", label: "AI 未开放" },
  ];

  // 分类筛选选项
  const categoryOptions: SelectOption[] = [
    { value: "", label: "全部分类" },
    ...categories.map((c) => ({ value: c.id, label: c.name })),
  ];

  const handleSyncAdvisor = useCallback(async () => {
    setSyncing(true);
    try {
      const submit = () =>
        apiPost<{
          skipped?: boolean;
          reason?: string;
          created?: number;
          updated?: number;
          bound?: number;
          deactivated?: number;
          missing?: number;
          skippedProducts?: number;
          warnings?: unknown[];
        }>("/api/admin/products/sync-advisor", {}, { timeoutMs: 300_000 });

      let data: Awaited<ReturnType<typeof submit>>;
      try {
        data = await submit();
      } catch (error) {
        if (!isTotpRequired(error)) throw error;
        const verified = await requireTotp(error instanceof ApiError ? error.code : undefined);
        if (!verified) return;
        data = await submit();
      }
      if (data?.skipped) {
        showSuccess(data.reason === "disabled" ? "产品同步已停用" : "同步已跳过");
      } else {
        const warnings = Array.isArray(data?.warnings) ? data.warnings.length : 0;
        const skippedProducts = data?.skippedProducts ?? 0;
        showSuccess(
          `同步完成：更新 ${data?.updated ?? 0}、新增 ${data?.created ?? 0}、停用 ${data?.deactivated ?? 0}` +
            (skippedProducts > 0 ? `、跳过 ${skippedProducts}` : "") +
            (warnings > 0 ? `、${warnings} 条提示` : "")
        );
      }
      setSyncOpen(false);
    } catch (error) {
      showError(error instanceof ApiError ? error.message : "同步到测肤子站失败");
    } finally {
      setSyncing(false);
    }
  }, [requireTotp, showError, showSuccess]);

  return (
    <RequirePermission permission="products:read">
      <PageStack>
        {/* 页面头部 */}
        <PageHeader
          title="产品管理"
          description={`管理所有产品，共 ${pagination.total} 个`}
          actions={
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                leftIcon={<RotateCw className="h-4 w-4" />}
                onClick={fetchProducts}
                loading={loading}
              >
                刷新
              </Button>
              {canEditProducts && (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    leftIcon={<RefreshCw className="h-4 w-4" />}
                    onClick={() => setSyncOpen(true)}
                    disabled={syncing}
                  >
                    同步到测肤子站
                  </Button>
                  <Button asChild variant="outline" size="sm" leftIcon={<Plus className="h-4 w-4" />}>
                    <Link href={`/admin/products/new?returnTo=${encodeURIComponent(returnTo)}`}>
                      新增产品
                    </Link>
                  </Button>
                </>
              )}
            </div>
          }
        />

        {/* 筛选栏 */}
        <PanelCard padding="sm">
          <div className="flex flex-wrap items-center gap-2">
            {/* 搜索框 */}
            <AdminSearchInput
              value={search}
              onCommit={(next) => updateParams({ search: next || null }, { replace: true })}
              ariaLabel="搜索产品"
              placeholder="搜索产品名称..."
              className="min-w-[200px] max-w-md flex-1"
            />

            {/* 分类筛选 */}
            {canReadCategories && (
              <div className="w-40">
                <Select
                  aria-label="按分类筛选"
                  options={categoryOptions}
                  value={categoryId}
                  onChange={(e) => updateParams({ categoryId: e.target.value })}
                />
              </div>
            )}

            {/* 状态筛选 */}
            <div className="w-32">
              <Select
                aria-label="按状态筛选"
                options={statusOptions}
                value={status}
                onChange={(e) => updateParams({ status: e.target.value })}
              />
            </div>

            {/* AI 顾问筛选 */}
            <div className="w-36">
              <Select
                aria-label="按 AI 顾问开放状态筛选"
                options={aiOptions}
                value={ai}
                onChange={(e) => updateParams({ ai: e.target.value })}
              />
            </div>


          </div>
        </PanelCard>

        {/* 加载失败错误态（替代表格，避免错误与旧数据同时展示） */}
        {loadError ? (
          <ErrorState
            description={loadError}
            action={
              <Button variant="outline" size="sm" onClick={fetchProducts}>
                重试
              </Button>
            }
          />
        ) : (
          <ProductsTable
            products={products}
            loading={loading}
            pagination={pagination}
            onPageChange={(p) => updateParams({ page: String(p) })}
            onPageSizeChange={(size) => updateParams({ pageSize: String(size), page: "1" })}
            onRefresh={fetchProducts}
            onSort={(key, order) => updateParams({ sortBy: key, sortOrder: order })}
            sortBy={sortBy || undefined}
            sortOrder={effectiveSortOrder}
            canDelete={canDelete}
            canBatchDelete={canBatchDelete}
            canWrite={canWriteProducts}
            canEdit={canEditProducts}
          />
        )}

        <ConfirmDialog
          open={syncOpen}
          onClose={() => {
            if (!syncing) setSyncOpen(false);
          }}
          onConfirm={handleSyncAdvisor}
          title="同步产品到测肤子站"
          description="将把主站全部产品的基础信息（名称、分类、价格、容量、图片、描述、用法、购买链接、护肤顾问 AI 开关）同步到测肤子站。子站的推荐属性（是否参与推荐、适合肤质、禁忌人群、精选、核心成分、主要功效、推荐理由、AI FAQ）不会被覆盖；主站已下架/删除的产品会在子站停用。"
          confirmText="开始同步"
          type="info"
          loading={syncing}
        />
        {totpModal}
      </PageStack>
    </RequirePermission>
  );
}
