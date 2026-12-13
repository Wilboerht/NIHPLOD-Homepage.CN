"use client";

import { useEditor, EditorContent } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import TipTapImage from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import { NodeSelection } from "@tiptap/pm/state";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Figcaption,
  Figure,
  getActiveFigure,
  removeFigureCaption,
  wrapSelectedImageInFigure,
} from "./rich-text-figure";
import {
  Bold,
  Captions,
  CaptionsOff,
  Columns2,
  Columns3,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Quote,
  Redo,
  Rows2,
  Rows3,
  Strikethrough,
  Table2,
  Trash2,
  Underline as UnderlineIcon,
  Undo,
  Unlink,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface RichTextEditorProps {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  error?: string;
  placeholder?: string;
  className?: string;
  minHeight?: string;
  /** 工具栏暴露的标题级别；其余级别仍保留在 schema 中，避免旧内容被降级 */
  headingLevels?: (1 | 2 | 3)[];
  /** 是否允许插入正文图片 */
  enableImages?: boolean;
  /** 是否允许插入与编辑表格（文章正文等需要保留表格的场景） */
  enableTables?: boolean;
  /** 图片上传回调：返回可访问的图片 URL（失败时抛错） */
  onImageUpload?: (file: File) => Promise<string>;
  /** 图片上传状态变化（供父表单在保存前禁用提交） */
  onImageUploadingChange?: (uploading: boolean) => void;
}

/** 补全省略协议的链接；相对路径、锚点与 mailto/tel 保持不变 */
function normalizeLinkUrl(raw: string): string {
  const url = raw.trim();
  if (!url) return "";
  if (/^(?:[a-z][a-z0-9+.-]*:|\/|#|\?)/i.test(url)) return url;
  if (/^[\w-]+(?:\.[\w-]+)+(?:[/:?#].*)?$/i.test(url)) return `https://${url}`;
  return url;
}

// 工具栏按钮（模块级定义，避免渲染期创建组件导致子树状态重置）
function ToolbarButton({
  onClick,
  active,
  disabled,
  children,
  title,
}: {
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
  title: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={active}
      className={cn(
        "rounded p-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/40",
        active
          ? "bg-brand-primary/20 text-brand-primary"
          : "text-ink-muted hover:bg-surface-hover hover:text-brand-charcoal/80",
        disabled && "cursor-not-allowed opacity-50"
      )}
    >
      {children}
    </button>
  );
}

export function RichTextEditor({
  value,
  onChange,
  label,
  error,
  placeholder = "请输入内容...",
  className,
  minHeight = "200px",
  headingLevels = [1, 2],
  enableImages = false,
  enableTables = false,
  onImageUpload,
  onImageUploadingChange,
}: RichTextEditorProps) {
  const editorId = useId();
  const altInputId = useId();
  const [isFocused, setIsFocused] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [imageUploading, setImageUploading] = useState(false);
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [pendingImageAlt, setPendingImageAlt] = useState("");
  const imageInputRef = useRef<HTMLInputElement>(null);
  const altInputRef = useRef<HTMLInputElement>(null);
  const linkPopoverRef = useRef<HTMLDivElement>(null);

  const tableExtensions = useMemo(
    () => (enableTables ? [TableKit.configure({ table: { resizable: false } })] : []),
    [enableTables]
  );

  // 工具栏隐藏的标题级别（如 H4-H6）仍允许解析/保存，避免打开旧内容后降级丢失结构；
  // 文章编辑器不含 H1，因此配置中也不注册 H1。
  const schemaHeadingLevels = useMemo<Array<1 | 2 | 3 | 4 | 5 | 6>>(
    () => (headingLevels.includes(1) ? [1, 2, 3, 4, 5, 6] : [2, 3, 4, 5, 6]),
    [headingLevels]
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: {
          levels: schemaHeadingLevels,
        },
        link: {
          openOnClick: false,
        },
      }),
      Placeholder.configure({
        placeholder,
      }),
      ...(enableImages
        ? [
            TipTapImage.configure({
              allowBase64: false,
            }),
            Figure,
            Figcaption,
          ]
        : []),
      ...tableExtensions,
    ],
    content: value,
    onUpdate: ({ editor }) => {
      onChange(editor.getHTML());
    },
    onFocus: () => setIsFocused(true),
    onBlur: () => setIsFocused(false),
    editorProps: {
      attributes: {
        id: editorId,
        class: "rich-text-content rich-text-editor",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label ?? placeholder,
      },
    },
    // TipTap v3 默认不在事务（含纯选区变化）后重渲染；工具栏高亮依赖实时状态
    shouldRerenderOnTransaction: true,
    immediatelyRender: false,
  });

  // 同步外部值：仅响应 prop 变化，且不触发 onUpdate，避免打开即判脏
  const lastValueRef = useRef(value);
  useEffect(() => {
    if (!editor) return;
    if (value === lastValueRef.current) return;
    lastValueRef.current = value;
    if (value !== editor.getHTML()) {
      editor.commands.setContent(value, { emitUpdate: false });
    }
  }, [value, editor]);

  // 链接弹层：点击外部或按 Esc 关闭，避免长期停留遮挡编辑区
  useEffect(() => {
    if (!showLinkInput) return;
    const close = () => {
      setShowLinkInput(false);
      setLinkUrl("");
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (!linkPopoverRef.current?.contains(event.target as Node)) close();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [showLinkInput]);

  const applyLink = useCallback(
    (rawUrl: string) => {
      if (!editor) return;
      const href = normalizeLinkUrl(rawUrl);
      if (!href) {
        editor.chain().focus().extendMarkRange("link").unsetLink().run();
      } else {
        editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
      }
    },
    [editor]
  );

  // 设置链接
  const setLink = useCallback(() => {
    applyLink(linkUrl);
    setShowLinkInput(false);
    setLinkUrl("");
  }, [applyLink, linkUrl]);

  const handleImageFile = useCallback(
    async (file: File | null) => {
      if (!file || !editor || !onImageUpload || imageUploading || pendingImage) return;
      setImageError(null);
      setImageUploading(true);
      onImageUploadingChange?.(true);
      try {
        const src = await onImageUpload(file);
        setPendingImage(src);
        setPendingImageAlt("");
      } catch (error) {
        setImageError(error instanceof Error ? error.message : "图片上传失败，请重试");
        onImageUploadingChange?.(false);
      } finally {
        setImageUploading(false);
        if (imageInputRef.current) imageInputRef.current.value = "";
      }
    },
    [editor, onImageUpload, imageUploading, pendingImage, onImageUploadingChange]
  );

  const confirmPendingImage = useCallback(() => {
    if (!editor || !pendingImage) return;
    editor.chain().focus().setImage({ src: pendingImage, alt: pendingImageAlt.trim() }).run();
    setPendingImage(null);
    setPendingImageAlt("");
    onImageUploadingChange?.(false);
  }, [editor, pendingImage, pendingImageAlt, onImageUploadingChange]);

  const cancelPendingImage = useCallback(() => {
    if (!pendingImage) return;
    setPendingImage(null);
    setPendingImageAlt("");
    onImageUploadingChange?.(false);
  }, [pendingImage, onImageUploadingChange]);

  useEffect(() => {
    if (pendingImage) altInputRef.current?.focus();
  }, [pendingImage]);

  if (!editor) {
    return (
      <div className={cn("animate-pulse", className)}>
        {label && <div className="mb-1.5 h-5 w-20 rounded bg-brand-charcoal/10" />}
        <div className="rounded-lg bg-brand-charcoal/10" style={{ minHeight }} />
      </div>
    );
  }

  const imageSelected =
    editor.state.selection instanceof NodeSelection &&
    editor.state.selection.node.type.name === "image";
  const activeFigure = getActiveFigure(editor);
  let figureHasCaption = false;
  activeFigure?.node.forEach((child) => {
    if (child.type.name === "figcaption") figureHasCaption = true;
  });

  return (
    <div className={className}>
      {label && (
        <label
          htmlFor={editorId}
          className="mb-1.5 block text-sm font-medium text-brand-charcoal/80"
        >
          {label}
        </label>
      )}

      <div
        className={cn(
          "overflow-hidden rounded-lg border bg-white transition-all",
          isFocused ? "border-brand-primary ring-2 ring-brand-primary/20" : "border-line-strong",
          error && "border-status-danger-fg"
        )}
      >
        {/* 工具栏 */}
        <div
          role="toolbar"
          aria-label="格式工具栏"
          className="flex flex-wrap items-center gap-0.5 border-b border-line-strong bg-surface-muted px-2 py-1.5"
        >
          {/* 标题 */}
          {headingLevels.includes(1) && (
            <ToolbarButton
              onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
              active={editor.isActive("heading", { level: 1 })}
              title="一级标题"
            >
              <Heading1 className="h-4 w-4" />
            </ToolbarButton>
          )}
          {headingLevels.includes(2) && (
            <ToolbarButton
              onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
              active={editor.isActive("heading", { level: 2 })}
              title="二级标题"
            >
              <Heading2 className="h-4 w-4" />
            </ToolbarButton>
          )}
          {headingLevels.includes(3) && (
            <ToolbarButton
              onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
              active={editor.isActive("heading", { level: 3 })}
              title="三级标题"
            >
              <Heading3 className="h-4 w-4" />
            </ToolbarButton>
          )}

          <div className="mx-1 h-5 w-px bg-brand-charcoal/20" />

          {/* 文字样式 */}
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleBold().run()}
            active={editor.isActive("bold")}
            title="粗体"
          >
            <Bold className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleItalic().run()}
            active={editor.isActive("italic")}
            title="斜体"
          >
            <Italic className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleUnderline().run()}
            active={editor.isActive("underline")}
            title="下划线"
          >
            <UnderlineIcon className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleStrike().run()}
            active={editor.isActive("strike")}
            title="删除线"
          >
            <Strikethrough className="h-4 w-4" />
          </ToolbarButton>

          <div className="mx-1 h-5 w-px bg-brand-charcoal/20" />

          {/* 列表 */}
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleBulletList().run()}
            active={editor.isActive("bulletList")}
            title="无序列表"
          >
            <List className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
            active={editor.isActive("orderedList")}
            title="有序列表"
          >
            <ListOrdered className="h-4 w-4" />
          </ToolbarButton>

          <div className="mx-1 h-5 w-px bg-brand-charcoal/20" />

          {/* 引用 */}
          <ToolbarButton
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
            active={editor.isActive("blockquote")}
            title="引用"
          >
            <Quote className="h-4 w-4" />
          </ToolbarButton>

          {/* 链接 */}
          <div className="relative" ref={linkPopoverRef}>
            <ToolbarButton
              onClick={() => {
                if (editor.isActive("link")) {
                  editor.chain().focus().unsetLink().run();
                  setShowLinkInput(false);
                  setLinkUrl("");
                } else {
                  setShowLinkInput(!showLinkInput);
                  const previousUrl = editor.getAttributes("link").href;
                  setLinkUrl(previousUrl || "");
                }
              }}
              active={editor.isActive("link")}
              title={editor.isActive("link") ? "取消链接" : "添加链接"}
            >
              {editor.isActive("link") ? (
                <Unlink className="h-4 w-4" />
              ) : (
                <LinkIcon className="h-4 w-4" />
              )}
            </ToolbarButton>

            {/* 链接输入框 */}
            {showLinkInput && (
              <div className="absolute left-0 top-full z-10 mt-1 flex gap-1 rounded-lg border border-line-strong bg-white p-2 shadow-popover">
                <input
                  type="url"
                  aria-label="链接地址"
                  placeholder="输入链接地址"
                  value={linkUrl}
                  onChange={(e) => setLinkUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      setLink();
                    }
                    if (e.key === "Escape") {
                      setShowLinkInput(false);
                    }
                  }}
                  className="w-48 rounded border border-line-strong px-2 py-1 text-sm focus:border-brand-primary focus:outline-none"
                />
                <button
                  type="button"
                  onClick={setLink}
                  className="rounded bg-brand-primary px-2 py-1 text-xs text-white hover:bg-brand-primary/90"
                >
                  确定
                </button>
              </div>
            )}
          </div>

          {enableImages && onImageUpload && (
            <>
              <div className="mx-1 h-5 w-px bg-brand-charcoal/20" />
              <ToolbarButton
                onClick={() => imageInputRef.current?.click()}
                disabled={imageUploading || Boolean(pendingImage)}
                title={
                  imageUploading
                    ? "图片上传中..."
                    : pendingImage
                      ? "请先完成当前图片填写"
                      : "插入图片"
                }
              >
                <ImagePlus className="h-4 w-4" />
              </ToolbarButton>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => void handleImageFile(e.target.files?.[0] ?? null)}
              />
            </>
          )}

          {enableImages && !activeFigure && imageSelected && (
            <ToolbarButton onClick={() => wrapSelectedImageInFigure(editor)} title="添加图注">
              <Captions className="h-4 w-4" />
            </ToolbarButton>
          )}
          {enableImages && activeFigure && figureHasCaption && (
            <ToolbarButton onClick={() => removeFigureCaption(editor)} title="移除图注">
              <CaptionsOff className="h-4 w-4" />
            </ToolbarButton>
          )}

          {enableTables && (
            <>
              <div className="mx-1 h-5 w-px bg-brand-charcoal/20" />
              {!editor.isActive("table") && (
                <ToolbarButton
                  onClick={() =>
                    editor
                      .chain()
                      .focus()
                      .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
                      .run()
                  }
                  title="插入表格（3×3）"
                >
                  <Table2 className="h-4 w-4" />
                </ToolbarButton>
              )}
              {editor.isActive("table") && (
                <>
                  <ToolbarButton
                    onClick={() => editor.chain().focus().addRowAfter().run()}
                    title="在下方插入行"
                  >
                    <Rows3 className="h-4 w-4" />
                  </ToolbarButton>
                  <ToolbarButton
                    onClick={() => editor.chain().focus().addColumnAfter().run()}
                    title="在右侧插入列"
                  >
                    <Columns3 className="h-4 w-4" />
                  </ToolbarButton>
                  <ToolbarButton
                    onClick={() => editor.chain().focus().deleteRow().run()}
                    title="删除当前行"
                  >
                    <Rows2 className="h-4 w-4" />
                  </ToolbarButton>
                  <ToolbarButton
                    onClick={() => editor.chain().focus().deleteColumn().run()}
                    title="删除当前列"
                  >
                    <Columns2 className="h-4 w-4" />
                  </ToolbarButton>
                  <ToolbarButton
                    onClick={() => editor.chain().focus().deleteTable().run()}
                    title="删除表格"
                  >
                    <Trash2 className="h-4 w-4" />
                  </ToolbarButton>
                </>
              )}
            </>
          )}

          <div className="mx-1 h-5 w-px bg-brand-charcoal/20" />

          {/* 撤销/重做 */}
          <ToolbarButton
            onClick={() => editor.chain().focus().undo().run()}
            disabled={!editor.can().undo()}
            title="撤销"
          >
            <Undo className="h-4 w-4" />
          </ToolbarButton>
          <ToolbarButton
            onClick={() => editor.chain().focus().redo().run()}
            disabled={!editor.can().redo()}
            title="重做"
          >
            <Redo className="h-4 w-4" />
          </ToolbarButton>
        </div>

        {/* 图片替代文本（上传完成后、插入前填写） */}
        {pendingImage && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line-strong bg-surface-muted px-2 py-1.5">
            <label htmlFor={altInputId} className="text-xs text-ink-muted">
              图片替代文本（可留空）
            </label>
            <input
              ref={altInputRef}
              id={altInputId}
              type="text"
              value={pendingImageAlt}
              onChange={(event) => setPendingImageAlt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  confirmPendingImage();
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  cancelPendingImage();
                }
              }}
              className="min-w-0 flex-1 rounded border border-line-strong px-2 py-1 text-xs focus:border-brand-primary focus:outline-none"
              placeholder="用于 SEO 与无障碍，可留空"
            />
            <button
              type="button"
              onClick={confirmPendingImage}
              className="rounded bg-brand-primary px-2 py-1 text-xs text-white hover:bg-brand-primary/90"
            >
              插入
            </button>
            <button
              type="button"
              onClick={cancelPendingImage}
              className="rounded border border-line-strong px-2 py-1 text-xs text-ink-secondary hover:bg-surface-hover"
            >
              取消
            </button>
          </div>
        )}

        {/* 编辑区域 */}
        <div className="relative" style={{ "--rte-min-height": minHeight } as React.CSSProperties}>
          <EditorContent
            editor={editor}
            className={cn(
              "[&_.ProseMirror_p.is-editor-empty:first-child::before]:pointer-events-none",
              "[&_.ProseMirror_p.is-editor-empty:first-child::before]:float-left",
              "[&_.ProseMirror_p.is-editor-empty:first-child::before]:h-0",
              "[&_.ProseMirror_p.is-editor-empty:first-child::before]:text-ink-muted",
              "[&_.ProseMirror_p.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]"
            )}
          />

          {/* 浮动菜单 - 可见性交给 TipTap 插件（需始终挂载，避免点击菜单时因 blur 卸载） */}
          {editor && (
            <BubbleMenu
              editor={editor}
              className="flex gap-0.5 rounded-lg border border-line-strong bg-white p-1 shadow-popover"
            >
              <ToolbarButton
                onClick={() => editor.chain().focus().toggleBold().run()}
                active={editor.isActive("bold")}
                title="粗体"
              >
                <Bold className="h-3.5 w-3.5" />
              </ToolbarButton>
              <ToolbarButton
                onClick={() => editor.chain().focus().toggleItalic().run()}
                active={editor.isActive("italic")}
                title="斜体"
              >
                <Italic className="h-3.5 w-3.5" />
              </ToolbarButton>
              <ToolbarButton
                onClick={() => editor.chain().focus().toggleUnderline().run()}
                active={editor.isActive("underline")}
                title="下划线"
              >
                <UnderlineIcon className="h-3.5 w-3.5" />
              </ToolbarButton>
              <ToolbarButton
                onClick={() => editor.chain().focus().toggleStrike().run()}
                active={editor.isActive("strike")}
                title="删除线"
              >
                <Strikethrough className="h-3.5 w-3.5" />
              </ToolbarButton>
              <ToolbarButton
                onClick={() => {
                  const previousUrl = editor.getAttributes("link").href;
                  const url = window.prompt("链接地址:", previousUrl);
                  if (url !== null) {
                    applyLink(url);
                  }
                }}
                active={editor.isActive("link")}
                title="链接"
              >
                <LinkIcon className="h-3.5 w-3.5" />
              </ToolbarButton>
            </BubbleMenu>
          )}
        </div>
      </div>

      {imageError && <p className="mt-1.5 text-sm text-status-danger-fg">{imageError}</p>}
      {error && <p className="mt-1.5 text-sm text-status-danger-fg">{error}</p>}
    </div>
  );
}
