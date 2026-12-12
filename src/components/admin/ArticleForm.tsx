"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ExternalLink, Save, Send } from "lucide-react";
import { z } from "zod";
import { useToast } from "@/components/ui/Toast";
import { useUnsavedChanges } from "@/hooks/useUnsavedChanges";
import { apiGet, apiPatch, apiPost, ApiError } from "@/lib/api-client";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { TagInput } from "@/components/ui/TagInput";
import { Switch } from "@/components/ui/Switch";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { CollapsiblePanel } from "@/components/admin/CollapsiblePanel";
import { FormActions } from "@/components/admin/FormActions";
import { FormField } from "@/components/admin/FormField";
import { FormSection } from "@/components/admin/FormSection";
import { InfoHint } from "@/components/admin/InfoHint";
import { ImageUploader } from "@/components/admin/ImageUploader";
import { MediaLibraryDialog } from "@/components/admin/MediaLibraryDialog";
import { MultiSelect } from "@/components/admin/MultiSelect";
import { Skeleton } from "@/components/ui/Skeleton";
import { htmlToPlainText } from "@/lib/html-sanitize";
import { focusFirstInvalid } from "@/lib/form";
import {
  ARTICLE_COLLECTIONS_MAX_COUNT,
  ARTICLE_EXCERPT_MAX_LENGTH,
  ARTICLE_RELATED_PRODUCTS_MAX_COUNT,
  ARTICLE_SEO_DESCRIPTION_MAX_LENGTH,
  ARTICLE_SEO_TITLE_MAX_LENGTH,
  ARTICLE_SLUG_MAX_LENGTH,
} from "@/config/journal";
import { CreateArticleSchema } from "@/schemas/article";

const RichTextEditor = dynamic(
  () => import("@/components/ui/RichTextEditor").then((m) => m.RichTextEditor),
  {
    ssr: false,
    loading: () => <Skeleton className="h-[420px] rounded-control bg-surface-muted" aria-hidden />,
  }
);

interface CoverImageItem {
  id?: string;
  url: string;
  alt?: string | null;
  order: number;
  file?: File;
}

export interface ArticleFormInitialData {
  title: string;
  slug: string;
  excerpt: string | null;
  content: string;
  coverImage: string | null;
  coverImageAlt: string | null;
  tags: string[];
  authorName: string | null;
  featured: boolean;
  order: number;
  seoTitle: string | null;
  seoDescription: string | null;
  published: boolean;
  publishedAt: string | null;
  collectionIds: string[];
  relatedProductIds: string[];
  /** 乐观并发版本（编辑页传入） */
  updatedAt?: string;
}

interface ArticleFormProps {
  articleId?: string;
  initialData?: Partial<ArticleFormInitialData>;
}

interface TopicOption {
  id: string;
  title: string;
  slug: string;
}

interface ProductOption {
  id: string;
  name: string;
  slug: string;
  published: boolean;
}

const ADVANCED_FIELDS = new Set([
  "authorName",
  "relatedProductIds",
  "tags",
  "seoTitle",
  "seoDescription",
  "featured",
  "publishedAt",
]);

function toDateTimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function plainTextToExcerpt(content: string, maxLength = 150): string {
  const text = htmlToPlainText(content).replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > maxLength ? `${text.slice(0, maxLength).trimEnd()}…` : text;
}

export function ArticleForm({ articleId, initialData }: ArticleFormProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnToParam = searchParams.get("returnTo") ?? "";
  const returnTo = returnToParam.startsWith("/admin/articles") ? returnToParam : "/admin/articles";
  const { success, error: showError } = useToast();
  const isEdit = Boolean(articleId);

  const [submitting, setSubmitting] = useState<null | "draft" | "publish">(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  const [title, setTitle] = useState(initialData?.title ?? "");
  const [slug, setSlug] = useState(initialData?.slug ?? "");
  const [excerpt, setExcerpt] = useState(initialData?.excerpt ?? "");
  const [content, setContent] = useState(initialData?.content ?? "");
  const [coverImages, setCoverImages] = useState<CoverImageItem[]>(
    initialData?.coverImage
      ? [{ url: initialData.coverImage, alt: initialData.coverImageAlt ?? null, order: 0 }]
      : []
  );
  const [coverImageAlt, setCoverImageAlt] = useState(initialData?.coverImageAlt ?? "");
  const [tags, setTags] = useState<string[]>(initialData?.tags ?? []);
  const [authorName, setAuthorName] = useState(initialData?.authorName ?? "");
  const [featured, setFeatured] = useState(initialData?.featured ?? false);
  const [seoTitle, setSeoTitle] = useState(initialData?.seoTitle ?? "");
  const [seoDescription, setSeoDescription] = useState(initialData?.seoDescription ?? "");
  const [published, setPublished] = useState(initialData?.published ?? false);
  const [publishAt, setPublishAt] = useState(() => toDateTimeLocalValue(initialData?.publishedAt));
  const initialPublishAtRef = useRef(toDateTimeLocalValue(initialData?.publishedAt));

  const [collectionIds, setCollectionIds] = useState<string[]>(initialData?.collectionIds ?? []);
  const [relatedProductIds, setRelatedProductIds] = useState<string[]>(
    initialData?.relatedProductIds ?? []
  );
  const [topics, setTopics] = useState<TopicOption[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [coverProcessing, setCoverProcessing] = useState(false);
  const [editorUploading, setEditorUploading] = useState(false);
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false);
  const mediaBusy = coverProcessing || editorUploading;

  const snapshot = useMemo(
    () =>
      JSON.stringify({
        title,
        slug,
        excerpt,
        content,
        cover: coverImages.map((image) => `${image.url}|${image.file ? "file" : "saved"}`),
        coverImageAlt,
        tags,
        authorName,
        featured,
        seoTitle,
        seoDescription,
        publishAt,
        collectionIds,
        relatedProductIds,
      }),
    [
      title,
      slug,
      excerpt,
      content,
      coverImages,
      coverImageAlt,
      tags,
      authorName,
      featured,
      seoTitle,
      seoDescription,
      publishAt,
      collectionIds,
      relatedProductIds,
    ]
  );
  const [initialSnapshot] = useState(() => snapshot);
  const isDirty = snapshot !== initialSnapshot;
  const { guard: guardNavigation } = useUnsavedChanges(isDirty);

  useEffect(() => {
    let cancelled = false;
    const loadOptions = async () => {
      setOptionsLoading(true);
      const [topicResult, productResult] = await Promise.allSettled([
        apiGet<{ items: TopicOption[] }>("/api/admin/topics", { pageSize: 100 }),
        apiGet<{ products: ProductOption[] }>("/api/admin/products", { pageSize: 100 }),
      ]);
      if (cancelled) return;
      if (topicResult.status === "fulfilled") {
        setTopics(topicResult.value.items ?? []);
      }
      if (productResult.status === "fulfilled") {
        setProducts(productResult.value.products ?? []);
      }
      if (topicResult.status === "rejected" || productResult.status === "rejected") {
        const failure =
          topicResult.status === "rejected"
            ? topicResult.reason
            : productResult.status === "rejected"
              ? productResult.reason
              : null;
        showError(failure instanceof Error ? failure.message : "部分选项加载失败");
      }
      setOptionsLoading(false);
    };
    void loadOptions();
    return () => {
      cancelled = true;
    };
  }, [showError]);

  const clearError = useCallback((field: string) => {
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }, []);

  const handleImageUpload = useCallback(async (file: File): Promise<string> => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("folder", "articles");
    const result = await apiPost<{ url: string }>("/api/upload", formData);
    return result.url;
  }, []);

  const resolveCoverImageUrl = async (): Promise<string | null> => {
    const first = coverImages[0];
    if (!first) return null;
    if (!first.file) return first.url;
    const url = await handleImageUpload(first.file);
    // 上传成功后立即替换本地 blob，避免校验失败/重复保存时重复上传
    setCoverImages([{ url, alt: first.alt ?? null, order: 0 }]);
    return url;
  };

  const buildPayload = async (publish: boolean) => {
    const coverImage = await resolveCoverImageUrl();
    return {
      title,
      slug,
      excerpt: excerpt.trim() || null,
      content,
      coverImage,
      coverImageAlt: coverImageAlt.trim() || null,
      tags,
      authorName: authorName.trim() || null,
      featured,
      seoTitle: seoTitle.trim() || null,
      seoDescription: seoDescription.trim() || null,
      published: publish,
      ...(publish && publishAt && publishAt !== initialPublishAtRef.current
        ? { publishedAt: new Date(publishAt).toISOString() }
        : {}),
      collectionIds,
      relatedProductIds,
    };
  };

  const applyValidationErrors = (error: z.ZodError) => {
    const next: Record<string, string> = {};
    for (const issue of error.issues) {
      const key = String(issue.path[0] ?? "");
      if (key && !next[key]) next[key] = issue.message;
    }
    setErrors(next);
    const hasAdvancedError = Object.keys(next).some((key) => ADVANCED_FIELDS.has(key));
    if (hasAdvancedError) {
      setAdvancedOpen(true);
      // 等 details 展开后再聚焦，否则隐藏字段无法获得焦点
      requestAnimationFrame(() => focusFirstInvalid(formRef.current));
    } else {
      focusFirstInvalid(formRef.current);
    }
    showError(error.issues[0]?.message ?? "请检查表单内容");
  };

  const doSave = async (publish: boolean) => {
    if (publish && publishAt && Number.isNaN(new Date(publishAt).getTime())) {
      setErrors((prev) => ({ ...prev, publishedAt: "发布时间格式不正确" }));
      setAdvancedOpen(true);
      showError("发布时间格式不正确");
      return;
    }
    setSubmitting(publish ? "publish" : "draft");
    try {
      const payload = await buildPayload(publish);
      const parsed = CreateArticleSchema.safeParse(payload);
      if (!parsed.success) {
        applyValidationErrors(parsed.error);
        return;
      }

      if (isEdit) {
        await apiPatch(`/api/admin/articles/${articleId}`, {
          ...parsed.data,
          ...(initialData?.updatedAt ? { expectedUpdatedAt: initialData.updatedAt } : {}),
        });
      } else {
        await apiPost("/api/admin/articles", parsed.data);
      }

      success(
        publish
          ? isEdit
            ? published
              ? "文章已更新"
              : "文章已发布"
            : "文章已创建并发布"
          : "已保存为草稿"
      );
      router.push(returnTo);
      router.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.code === "DUPLICATE_SLUG") {
        setErrors((prev) => ({ ...prev, slug: error.message }));
      }
      showError(error instanceof Error ? error.message : "保存失败");
    } finally {
      setSubmitting(null);
    }
  };

  const [draftConfirmOpen, setDraftConfirmOpen] = useState(false);

  const handleSave = (publish: boolean) => {
    if (submitting || mediaBusy) return;
    if (!publish && isEdit && published) {
      setDraftConfirmOpen(true);
      return;
    }
    void doSave(publish);
  };

  const topicOptions = topics.map((topic) => ({
    value: topic.id,
    label: topic.title,
  }));
  const productOptions = products.map((product) => ({
    value: product.id,
    label: `${product.name}${product.published ? "" : "（未发布）"}`,
  }));

  const advancedSummary =
    [
      authorName.trim() ? `作者：${authorName.trim()}` : null,
      relatedProductIds.length > 0 ? `关联产品 ${relatedProductIds.length}` : null,
      tags.length > 0 ? `标签 ${tags.length}` : null,
      seoTitle.trim() || seoDescription.trim() ? "SEO 已自定义" : null,
      featured ? "精选文章" : null,
      publishAt ? `定时发布 ${publishAt.replace("T", " ")}` : null,
    ]
      .filter(Boolean)
      .join(" · ") || "作者、关联产品、标签、SEO、精选与定时发布";

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(event) => event.preventDefault()}
      className="space-y-6"
    >
      <FormSection title="基本信息">
        <div className="grid gap-6 md:grid-cols-2">
          <Input
            label="标题"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              clearError("title");
            }}
            error={errors.title}
            placeholder="例：脂质体是什么？为什么它决定了一瓶精华的吸收率"
            required
          />
          <Input
            label={
              <>
                URL 别名（英文 slug）
                <InfoHint
                  className="ml-1"
                  content={`用于 /journal/…，只能小写字母、数字和连字符，最长 ${ARTICLE_SLUG_MAX_LENGTH} 字符`}
                />
              </>
            }
            value={slug}
            onChange={(e) => {
              setSlug(e.target.value.toLowerCase());
              clearError("slug");
            }}
            error={errors.slug}
            placeholder="例：what-is-liposome"
            required
          />
        </div>

        <div className="mt-6">
          <Textarea
            label={
              <>
                摘要
                <InfoHint className="ml-1" content="留空时将自动从正文截取前 150 字" />
              </>
            }
            value={excerpt}
            onChange={(e) => {
              setExcerpt(e.target.value);
              clearError("excerpt");
            }}
            error={errors.excerpt}
            rows={2}
            placeholder="用于列表卡片与分享描述"
          />
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-ink-muted">
              {excerpt.length}/{ARTICLE_EXCERPT_MAX_LENGTH}
            </p>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setExcerpt(plainTextToExcerpt(content))}
              disabled={!content}
            >
              从正文生成摘要
            </Button>
          </div>
        </div>

        <div className="mt-6 grid gap-6 md:grid-cols-2">
          <FormField
            label={
              <span className="inline-flex items-center gap-1.5">
                所属专题
                <InfoHint content="发布时至少归属一个专题；专题页文章按发布时间排序。" />
              </span>
            }
            required
            error={errors.collectionIds}
          >
            <MultiSelect
              label="所属专题"
              options={topicOptions}
              value={collectionIds}
              onChange={(value) => {
                setCollectionIds(value);
                clearError("collectionIds");
              }}
              placeholder={optionsLoading ? "加载中…" : "选择专题"}
              searchPlaceholder="搜索专题…"
              emptyText="暂无专题，请先在专题管理中创建"
              disabled={optionsLoading}
              maxSelected={ARTICLE_COLLECTIONS_MAX_COUNT}
            />
          </FormField>
        </div>
      </FormSection>

      <FormSection
        title={
          <span className="inline-flex items-center gap-1.5">
            封面图
            <InfoHint content="建议尺寸 1600×900 以上；列表卡片与社交分享会使用封面图。" />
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
          <div className="max-w-xl">
            <Input
              label="封面图替代文本（alt）"
              value={coverImageAlt}
              onChange={(e) => setCoverImageAlt(e.target.value)}
              error={errors.coverImageAlt}
              placeholder="留空使用文章标题"
            />
          </div>
        </div>
        {errors.coverImage && (
          <p className="mt-2 text-sm text-status-danger-fg">{errors.coverImage}</p>
        )}
      </FormSection>

      <FormSection
        title={
          <span className="inline-flex items-center gap-1.5">
            正文
            <InfoHint content="正文图片会压缩保存到 /uploads/articles/；请填写图片替代文本。发布前需有正文内容。" />
          </span>
        }
      >
        <RichTextEditor
          value={content}
          onChange={(value) => {
            setContent(value);
            clearError("content");
          }}
          error={errors.content}
          placeholder="撰写品牌动态文章正文…建议使用 H2/H3 组织小节"
          minHeight="420px"
          headingLevels={[2, 3]}
          enableImages
          enableTables
          onImageUpload={handleImageUpload}
          onImageUploadingChange={setEditorUploading}
        />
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
              label="作者（选填）"
              value={authorName}
              onChange={(e) => setAuthorName(e.target.value)}
              error={errors.authorName}
              placeholder="留空显示为 NIHPLOD 旎柏"
            />
            <div className="flex items-start pt-1">
              <Switch
                label="精选文章"
                description="在品牌动态首页优先展示"
                checked={featured}
                onChange={setFeatured}
              />
            </div>
          </div>

          <div className="grid gap-6 md:grid-cols-2 md:items-start">
            <Input
              type="datetime-local"
              label={
                <>
                  定时发布时间（选填）
                  <InfoHint
                    className="ml-1"
                    content="留空：立即发布或保持原发布时间；未来时间：定时发布。仅点击「保存并发布 / 保存修改」时生效。"
                  />
                </>
              }
              value={publishAt}
              onChange={(event) => {
                setPublishAt(event.target.value);
                clearError("publishedAt");
              }}
              error={errors.publishedAt}
              hint="时区按浏览器本地时间；定时任务会在到点后自动推送并刷新前台。"
            />
          </div>

          <div className="grid gap-6 md:grid-cols-2 md:items-start">
            <FormField
              label={
                <span className="inline-flex items-center gap-1.5">
                  关联产品
                  <InfoHint content="文章详情页会展示关联产品卡片。" />
                </span>
              }
            >
              <MultiSelect
                label="关联产品"
                options={productOptions}
                value={relatedProductIds}
                onChange={(value) => setRelatedProductIds(value)}
                placeholder={optionsLoading ? "加载中…" : "选择产品"}
                searchPlaceholder="搜索产品…"
                emptyText="暂无产品"
                disabled={optionsLoading}
                maxSelected={ARTICLE_RELATED_PRODUCTS_MAX_COUNT}
              />
            </FormField>

            <div>
              <TagInput
                label="标签（选填）"
                value={tags}
                onChange={setTags}
                placeholder="输入后按回车添加，如：成分、屏障修护"
                maxTags={10}
                maxLength={30}
              />
              {errors.tags && <p className="mt-1.5 text-sm text-status-danger-fg">{errors.tags}</p>}
            </div>
          </div>

          <div className="grid gap-6 md:grid-cols-2 md:items-start">
            <Input
              label={
                <>
                  SEO 标题（选填）
                  <InfoHint className="ml-1" content="留空时使用「文章标题 | NIHPLOD 旎柏」" />
                </>
              }
              value={seoTitle}
              onChange={(e) => setSeoTitle(e.target.value)}
              error={errors.seoTitle}
              hint={`${seoTitle.length}/${ARTICLE_SEO_TITLE_MAX_LENGTH}`}
              placeholder="留空时使用「标题 | NIHPLOD 旎柏」"
            />

            <Textarea
              label={
                <>
                  SEO 描述（选填）
                  <InfoHint className="ml-1" content="留空使用文章摘要" />
                </>
              }
              value={seoDescription}
              onChange={(e) => setSeoDescription(e.target.value)}
              error={errors.seoDescription}
              hint={`${seoDescription.length}/${ARTICLE_SEO_DESCRIPTION_MAX_LENGTH}`}
              rows={3}
            />
          </div>
        </div>
      </CollapsiblePanel>

      <FormActions
        sticky
        start={
          mediaBusy ? (
            <span className="text-xs text-ink-muted">图片处理中，请稍候…</span>
          ) : undefined
        }
      >
        <Button
          type="button"
          variant="outline"
          onClick={() => guardNavigation(() => router.push(returnTo))}
          disabled={submitting !== null}
        >
          取消
        </Button>
        {isEdit && articleId && (
          <Button asChild variant="ghost" size="sm">
            <Link
              href={`/admin/articles/${articleId}/preview?returnTo=${encodeURIComponent(returnTo)}`}
              target="_blank"
            >
              <ExternalLink className="h-4 w-4" />
              预览
            </Link>
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          onClick={() => handleSave(false)}
          loading={submitting === "draft"}
          disabled={submitting !== null || mediaBusy}
        >
          <Save className="h-4 w-4" />
          {isEdit && published ? "下架并保存草稿" : "保存草稿"}
        </Button>
        <Button
          type="button"
          onClick={() => handleSave(true)}
          loading={submitting === "publish"}
          disabled={submitting !== null || mediaBusy}
        >
          <Send className="h-4 w-4" />
          {isEdit && published ? "保存修改" : "保存并发布"}
        </Button>
      </FormActions>

      <ConfirmDialog
        open={draftConfirmOpen}
        onClose={() => setDraftConfirmOpen(false)}
        onConfirm={() => {
          setDraftConfirmOpen(false);
          setPublished(false);
          void doSave(false);
        }}
        title="保存为草稿"
        description="该文章当前已发布，保存草稿会将其下架（公开页面返回 404）。确定继续吗？"
        confirmText="下架并保存"
        type="danger"
      />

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
