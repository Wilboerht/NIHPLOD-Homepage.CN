"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Save } from "lucide-react";
import { useToast } from "@/components/ui/Toast";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import { apiGet, apiPatch, apiPost, ApiError } from "@/lib/api-client";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { Switch } from "@/components/ui/Switch";
import { Button } from "@/components/ui/Button";
import { CollapsiblePanel } from "@/components/admin/CollapsiblePanel";
import { FormActions } from "@/components/admin/FormActions";
import { FormField } from "@/components/admin/FormField";
import { FormSection } from "@/components/admin/FormSection";
import { InfoHint } from "@/components/admin/InfoHint";
import { ImageUploader } from "@/components/admin/ImageUploader";
import { MediaLibraryDialog } from "@/components/admin/MediaLibraryDialog";
import { MultiSelect } from "@/components/admin/MultiSelect";
import { focusFirstInvalid } from "@/lib/form";
import {
  ARTICLE_SLUG_MAX_LENGTH,
  JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION,
  JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES,
} from "@/config/journal";
import { CreateCollectionSchema } from "@/schemas/article-collection";

interface CoverImageItem {
  id?: string;
  url: string;
  alt?: string | null;
  order: number;
  file?: File;
}

interface ArticleOption {
  id: string;
  title: string;
  slug: string;
  published: boolean;
}

export interface TopicFormInitialData {
  title: string;
  slug: string;
  subtitle: string | null;
  description: string | null;
  coverImage: string | null;
  coverImageAlt: string | null;
  featured: boolean;
  indexable: boolean;
  order: number;
  articleIds: string[];
  publishedCount?: number;
  /** 乐观并发版本（编辑页传入） */
  updatedAt?: string;
}

interface TopicFormProps {
  topicId?: string;
  initialData?: Partial<TopicFormInitialData>;
}

const ADVANCED_FIELDS = new Set(["subtitle", "order", "articleIds"]);

export function TopicForm({ topicId, initialData }: TopicFormProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnToParam = searchParams.get("returnTo") ?? "";
  const returnTo = returnToParam.startsWith("/admin/topics") ? returnToParam : "/admin/topics";
  const { success, error: showError } = useToast();
  const isEdit = Boolean(topicId);

  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  const [title, setTitle] = useState(initialData?.title ?? "");
  const [slug, setSlug] = useState(initialData?.slug ?? "");
  const [subtitle, setSubtitle] = useState(initialData?.subtitle ?? "");
  const [description, setDescription] = useState(initialData?.description ?? "");
  const [coverImages, setCoverImages] = useState<CoverImageItem[]>(
    initialData?.coverImage
      ? [{ url: initialData.coverImage, alt: initialData.coverImageAlt ?? null, order: 0 }]
      : []
  );
  const [coverImageAlt, setCoverImageAlt] = useState(initialData?.coverImageAlt ?? "");
  const [featured, setFeatured] = useState(initialData?.featured ?? false);
  const [indexable, setIndexable] = useState(initialData?.indexable ?? false);
  const [order, setOrder] = useState<string>(
    initialData?.order !== undefined && initialData.order !== 0 ? String(initialData.order) : ""
  );
  const [articleIds, setArticleIds] = useState<string[]>(initialData?.articleIds ?? []);
  const [articles, setArticles] = useState<ArticleOption[]>([]);
  const [articlesLoading, setArticlesLoading] = useState(true);
  const [coverProcessing, setCoverProcessing] = useState(false);
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false);

  const snapshot = useMemo(
    () =>
      JSON.stringify({
        title,
        slug,
        subtitle,
        description,
        cover: coverImages.map((image) => `${image.url}|${image.file ? "file" : "saved"}`),
        coverImageAlt,
        featured,
        indexable,
        order,
        articleIds,
      }),
    [
      title,
      slug,
      subtitle,
      description,
      coverImages,
      coverImageAlt,
      featured,
      indexable,
      order,
      articleIds,
    ]
  );
  const [initialSnapshot] = useState(() => snapshot);
  const { guard: guardNavigation } = useUnsavedChanges(snapshot !== initialSnapshot);

  useEffect(() => {
    // 新建专题时不展示文章选择（创建后在编辑页维护），避免无效请求
    if (!isEdit) {
      setArticlesLoading(false);
      return;
    }

    let cancelled = false;
    apiGet<{ items: ArticleOption[] }>("/api/admin/articles", { pageSize: 100 })
      .then((data) => {
        if (!cancelled) setArticles(data.items ?? []);
      })
      .catch((error) => {
        if (!cancelled) showError(error instanceof Error ? error.message : "加载文章选项失败");
      })
      .finally(() => {
        if (!cancelled) setArticlesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isEdit, showError]);

  const uploadImage = useCallback(async (file: File): Promise<string> => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("folder", "articles");
    const result = await apiPost<{ url: string }>("/api/upload", formData);
    return result.url;
  }, []);

  const resolveCoverUrl = async (): Promise<string | null> => {
    const first = coverImages[0];
    if (!first) return null;
    if (!first.file) return first.url;
    const url = await uploadImage(first.file);
    setCoverImages([{ url, alt: first.alt ?? null, order: 0 }]);
    return url;
  };

  const handleSave = async () => {
    if (submitting || coverProcessing) return;
    setSubmitting(true);
    try {
      const coverImage = await resolveCoverUrl();
      const payload = {
        title,
        slug,
        subtitle: subtitle.trim() || null,
        description: description.trim() || null,
        coverImage,
        coverImageAlt: coverImageAlt.trim() || null,
        featured,
        indexable,
        order: order.trim() === "" ? undefined : Number(order),
      };

      const parsed = CreateCollectionSchema.safeParse(payload);
      if (!parsed.success) {
        const next: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          const key = String(issue.path[0] ?? "");
          if (key && !next[key]) next[key] = issue.message;
        }
        setErrors(next);
        const hasAdvancedError = Object.keys(next).some((key) => ADVANCED_FIELDS.has(key));
        if (hasAdvancedError) {
          setAdvancedOpen(true);
          requestAnimationFrame(() => focusFirstInvalid(formRef.current));
        } else {
          focusFirstInvalid(formRef.current);
        }
        showError(parsed.error.issues[0]?.message ?? "请检查表单内容");
        return;
      }

      if (isEdit) {
        await apiPatch(`/api/admin/topics/${topicId}`, {
          ...parsed.data,
          articleIds,
          ...(initialData?.updatedAt ? { expectedUpdatedAt: initialData.updatedAt } : {}),
        });
      } else {
        await apiPost("/api/admin/topics", parsed.data);
      }

      success(isEdit ? "专题已保存" : "专题已创建");
      router.push(returnTo);
      router.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.code === "DUPLICATE_SLUG") {
        setErrors((prev) => ({ ...prev, slug: error.message }));
      }
      showError(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSubmitting(false);
    }
  };

  const allSelectedVisible = articleIds.every((id) =>
    articles.some((article) => article.id === id)
  );
  const selectedPublishedCount = allSelectedVisible
    ? articleIds.filter((id) => articles.find((article) => article.id === id)?.published).length
    : (initialData?.publishedCount ?? 0);
  const indexedEnoughArticles = selectedPublishedCount >= JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES;

  const advancedSummary =
    [
      subtitle.trim() ? `副标题：${subtitle.trim()}` : null,
      order.trim() ? `排序 ${order}` : null,
      isEdit && articleIds.length > 0
        ? `已选 ${articleIds.length} 篇（已发布 ${selectedPublishedCount} 篇${
            indexedEnoughArticles
              ? ""
              : `，索引需至少 ${JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES} 篇已发布`
          }）`
        : null,
    ]
      .filter(Boolean)
      .join(" · ") || (isEdit ? "副标题、显示排序与专题文章" : "副标题与显示排序");

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(event) => event.preventDefault()}
      className="space-y-6"
    >
      <FormSection title="专题信息">
        <div className="grid gap-6 md:grid-cols-2">
          <Input
            label="专题名称"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setErrors((prev) => ({ ...prev, title: "" }));
            }}
            error={errors.title}
            placeholder="例：屏障修护专题"
            required
          />
          <Input
            label={
              <>
                URL 别名（英文 slug）
                <InfoHint
                  className="ml-1"
                  content={
                    isEdit
                      ? "专题 URL 创建后不可修改（避免已收录链接失效）"
                      : `用于 /journal/topics/…，只能小写字母、数字和连字符，最长 ${ARTICLE_SLUG_MAX_LENGTH} 字符`
                  }
                />
              </>
            }
            value={slug}
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
            error={errors.slug}
            placeholder="例：barrier-repair"
            disabled={isEdit}
            required
          />
        </div>

        <div className="mt-6">
          <Textarea
            label={
              <>
                专题导语
                <InfoHint
                  className="ml-1"
                  content={`开启索引至少 ${JOURNAL_TOPIC_MIN_INDEXABLE_DESCRIPTION} 字；建议说明专题要解决的问题、适合谁阅读，并自然内链到技术/指南/产品页。`}
                />
              </>
            }
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            error={errors.description}
            hint={`${description.length}/2000`}
            rows={4}
            placeholder="说明专题要解决的问题、适合谁阅读，并自然内链到技术/指南/产品页"
          />
        </div>
      </FormSection>

      <FormSection
        title={
          <span className="inline-flex items-center gap-1.5">
            封面与展示
            <InfoHint content="建议封面尺寸 1600×900 以上；列表卡片与专题页会使用封面图。" />
          </span>
        }
      >
        <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)] lg:items-start">
          <div className="space-y-2">
            <ImageUploader
              value={coverImages}
              onChange={(images) => setCoverImages(images.slice(0, 1))}
              onProcessingChange={setCoverProcessing}
              maxImages={1}
              accept="image/jpeg,image/png,image/webp"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setMediaPickerOpen(true)}
            >
              从媒体库选择
            </Button>
          </div>
          <div className="max-w-xl space-y-5">
            <Input
              label="封面图替代文本（alt）"
              value={coverImageAlt}
              onChange={(e) => setCoverImageAlt(e.target.value)}
              error={errors.coverImageAlt}
              placeholder="留空使用专题名称"
            />
            <div className="space-y-4 border-t border-line pt-4">
              <div className="flex items-start gap-1.5">
                <Switch
                  label="设为首页精选专题"
                  description="展示在品牌动态首页专题位"
                  checked={featured}
                  onChange={setFeatured}
                />
                <InfoHint className="mt-1" content="需要上传封面图。" />
              </div>
              <div className="flex items-start gap-1.5">
                <Switch
                  label="允许搜索引擎索引"
                  description={`需至少 ${JOURNAL_TOPIC_MIN_INDEXABLE_ARTICLES} 篇已发布文章并填写导语`}
                  checked={indexable}
                  onChange={setIndexable}
                />
                <InfoHint
                  className="mt-1"
                  content="未达标时页面仍可访问，但不会被搜索引擎索引（noindex）。"
                />
              </div>
            </div>
          </div>
        </div>
        {errors.coverImage && (
          <p className="mt-2 text-sm text-status-danger-fg">{errors.coverImage}</p>
        )}
      </FormSection>

      <CollapsiblePanel
        title="更多设置"
        summary={advancedSummary}
        open={advancedOpen}
        onToggle={setAdvancedOpen}
      >
        <div className="space-y-6">
          <div className="grid gap-6 md:grid-cols-2">
            <Input
              label="副标题（选填）"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
              error={errors.subtitle}
              placeholder="一句话说明专题视角"
            />
            <Input
              label={
                <>
                  显示排序（选填）
                  <InfoHint className="ml-1" content="数字越小越靠前" />
                </>
              }
              type="number"
              min={0}
              value={order}
              onChange={(e) => setOrder(e.target.value)}
              error={errors.order}
            />
          </div>

          {isEdit && (
            <FormField
              label={
                <span className="inline-flex items-center gap-1.5">
                  专题文章
                  <InfoHint content="勾选顺序即展示顺序；只有已发布文章会出现在专题页，草稿可预先关联。" />
                </span>
              }
            >
              <MultiSelect
                label="专题文章"
                options={articles.map((article) => ({
                  value: article.id,
                  label: `${article.title}${article.published ? "" : "（草稿）"}`,
                }))}
                value={articleIds}
                onChange={setArticleIds}
                placeholder={articlesLoading ? "加载中…" : "选择文章"}
                searchPlaceholder="搜索文章…"
                emptyText="暂无文章，请先创建文章"
                disabled={articlesLoading}
                maxSelected={100}
              />
            </FormField>
          )}
        </div>
      </CollapsiblePanel>

      <FormActions
        sticky
        start={
          coverProcessing ? (
            <span className="text-xs text-ink-muted">图片处理中，请稍候…</span>
          ) : undefined
        }
      >
        <Button
          type="button"
          variant="outline"
          onClick={() => guardNavigation(() => router.push(returnTo))}
          disabled={submitting}
        >
          取消
        </Button>
        <Button
          type="button"
          onClick={handleSave}
          loading={submitting}
          disabled={submitting || coverProcessing}
        >
          <Save className="h-4 w-4" />
          {isEdit ? "保存专题" : "创建专题"}
        </Button>
      </FormActions>

      <MediaLibraryDialog
        open={mediaPickerOpen}
        onClose={() => setMediaPickerOpen(false)}
        mode="pick"
        onPick={(item) => {
          const alt = item.filename ? item.filename.replace(/\.[a-z0-9]+$/i, "") : null;
          setCoverImages([{ url: item.url, alt, order: 0 }]);
          if (alt && !coverImageAlt.trim()) {
            setCoverImageAlt(alt);
          }
        }}
      />
    </form>
  );
}
