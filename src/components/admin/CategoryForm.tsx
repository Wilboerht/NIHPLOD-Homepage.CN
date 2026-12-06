"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { z } from "zod";
import { Modal } from "@/components/ui/Modal";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { Button } from "@/components/ui/Button";
import { useToast } from "@/components/ui/Toast";
import { cn, generateSlug } from "@/lib/utils";
import { apiPost, apiPut, ApiError } from "@/lib/api-client";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import { CategorySchema as FullCategorySchema } from "@/schemas/product";

// 分类表单专用 Schema（扩展支持更多字段）
const CategorySchema = FullCategorySchema.pick({
  name: true,
  nameEn: true,
  slug: true,
  description: true,
  icon: true,
  order: true,
});

// 分类类型
interface Category {
  id: string;
  name: string;
  nameEn: string;
  slug: string;
  description?: string | null;
  icon?: string | null;
  order: number;
  visible?: boolean;
}

interface CategoryFormProps {
  open: boolean;
  onClose: () => void;
  onSuccess: () => void;
  category?: Category | null;
}

export function CategoryForm({ open, onClose, onSuccess, category }: CategoryFormProps) {
  const { success, error: showError } = useToast();
  const { requireTotp, totpModal } = useTotpConfirm();
  const [formData, setFormData] = useState({
    name: "",
    nameEn: "",
    slug: "",
    description: "",
    icon: "",
    order: "",
    visible: true,
  });
  const slugManuallySetRef = useRef(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  // 打开时的基线快照（用于未保存更改检测）
  const [baseline, setBaseline] = useState("");

  const isEdit = !!category;

  // 初始化表单数据（渲染阶段同步，避免 effect 内 setState；sentinel 为 null 确保首次挂载也执行）。
  // 仅在「打开/关闭」或「切换编辑对象 id」时重置，避免父组件后台刷新导致编辑内容被清空。
  const [prevInit, setPrevInit] = useState<{
    categoryId: string | null;
    open: boolean;
  } | null>(null);
  const nextInit = { categoryId: category?.id ?? null, open };
  if (!prevInit || prevInit.categoryId !== nextInit.categoryId || prevInit.open !== open) {
    setPrevInit(nextInit);
    const nextForm = category
      ? {
          name: category.name,
          nameEn: category.nameEn,
          slug: category.slug,
          description: category.description || "",
          icon: category.icon || "",
          order: category.order != null ? String(category.order) : "",
          visible: category.visible ?? true,
        }
      : {
          name: "",
          nameEn: "",
          slug: "",
          description: "",
          icon: "",
          order: "",
          visible: true,
        };
    setFormData(nextForm);
    setBaseline(JSON.stringify(nextForm));
    setErrors({});
  }

  const isDirty = useMemo(
    () => open && baseline !== "" && JSON.stringify(formData) !== baseline,
    [open, baseline, formData]
  );
  const { guard: guardClose } = useUnsavedChanges(isDirty);

  // ref 重置放在 effect 中（避免渲染期写 ref）
  useEffect(() => {
    slugManuallySetRef.current = false;
  }, [category, open]);

  // 自动生成 slug
  useEffect(() => {
    if (!isEdit && formData.nameEn && !formData.slug && !slugManuallySetRef.current) {
      setFormData((prev) => ({
        ...prev,
        slug: generateSlug(prev.nameEn),
      }));
    }
  }, [formData.nameEn, isEdit, formData.slug]);

  // 更新表单字段
  const updateField = (key: keyof typeof formData, value: string | number | boolean) => {
    setFormData((prev) => ({ ...prev, [key]: value }));
    if (errors[key]) {
      setErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  // 验证表单
  const validateForm = (): boolean => {
    try {
      CategorySchema.parse({
        ...formData,
        order: formData.order === "" ? undefined : Number(formData.order),
      });
      setErrors({});
      return true;
    } catch (err) {
      if (err instanceof z.ZodError) {
        const fieldErrors: Record<string, string> = {};
        err.issues.forEach((e) => {
          if (e.path[0]) {
            fieldErrors[String(e.path[0])] = e.message;
          }
        });
        setErrors(fieldErrors);
      }
      return false;
    }
  };

  // 保存分类
  const handleSave = async () => {
    if (!validateForm()) {
      return;
    }

    /** 新增/编辑分类：服务端均要求 step-up，首次调用失败时拉起二次验证并重试 */
    const submit = async () => {
      const payload = {
        ...formData,
        order: formData.order === "" ? undefined : Number(formData.order),
      };
      const request = () =>
        isEdit
          ? apiPut(`/api/admin/categories/${category.id}`, payload)
          : apiPost("/api/admin/categories", payload);
      try {
        return await request();
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return null;
        return request();
      }
    };

    setSaving(true);
    try {
      const result = await submit();
      if (result === null) return;

      success(isEdit ? "分类已更新" : "分类已创建");
      setBaseline(JSON.stringify(formData));
      onSuccess();
      onClose();
    } catch (err) {
      showError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal
        open={open}
        onClose={() => {
          if (!saving) guardClose(onClose);
        }}
        title={isEdit ? "编辑分类" : "新增分类"}
        size="md"
        closeOnBackdrop={false}
        footer={
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="outline" onClick={() => guardClose(onClose)} disabled={saving}>
              取消
            </Button>
            <Button onClick={handleSave} loading={saving}>
              {isEdit ? "保存" : "创建"}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          <Input
            label="分类名称（中文）"
            data-autofocus
            value={formData.name}
            onChange={(e) => updateField("name", e.target.value)}
            error={errors.name}
            placeholder="e.g. Skincare Essence"
            required
          />
          <Input
            label="分类名称（英文）"
            value={formData.nameEn}
            onChange={(e) => updateField("nameEn", e.target.value)}
            error={errors.nameEn}
            placeholder="如：Essence"
            required
          />
          <Input
            label="URL 别名"
            value={formData.slug}
            onChange={(e) => {
              slugManuallySetRef.current = true;
              updateField("slug", e.target.value);
            }}
            error={errors.slug}
            placeholder="自动生成，可修改"
            required
          />
          <Textarea
            label="分类描述"
            value={formData.description}
            onChange={(e) => updateField("description", e.target.value)}
            error={errors.description}
            placeholder="简短描述分类内容"
            rows={2}
          />
          <Input
            label="排序"
            type="number"
            min={0}
            value={formData.order}
            onChange={(e) => updateField("order", e.target.value)}
            error={errors.order}
            placeholder="留空追加到末尾"
            hint="数字越小越靠前；新建时留空自动追加到末尾"
          />
          <Textarea
            label="图标 (SVG)"
            value={formData.icon}
            onChange={(e) => updateField("icon", e.target.value)}
            error={errors.icon}
            placeholder="可选，粘贴 SVG 代码"
            rows={3}
          />

          {/* 前台展示开关 */}
          <div className="flex items-center justify-between rounded-control border border-line-strong bg-surface-muted px-4 py-3">
            <div>
              <label className="text-sm font-medium text-ink/80">前台展示</label>
              <p className="text-xs text-ink-muted">
                关闭后该分类及其下已发布商品将从产品页、商品详情、指南和站点地图中隐藏
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={formData.visible}
              aria-label="前台展示"
              onClick={() => setFormData((prev) => ({ ...prev, visible: !prev.visible }))}
              className={cn(
                "relative h-6 w-11 rounded-full transition-colors after:absolute after:left-1/2 after:top-1/2 after:h-11 after:w-11 after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']",
                formData.visible ? "bg-brand-primary" : "bg-brand-charcoal/25"
              )}
            >
              <span
                className={cn(
                  "absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-surface shadow transition-transform",
                  formData.visible && "translate-x-5"
                )}
              />
            </button>
          </div>
        </div>
      </Modal>
      {totpModal}
    </>
  );
}
