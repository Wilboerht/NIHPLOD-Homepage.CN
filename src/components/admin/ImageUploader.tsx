"use client";

import { useState, useRef, useCallback, useEffect } from "react";
import Image from "next/image";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  ImageIcon,
  Upload,
  X,
} from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { cn } from "@/lib/utils";
import { apiConsole } from "@/lib/logger";
import { Alert } from "./Alert";
import imageCompression from "browser-image-compression";

interface ImageItem {
  id?: string;
  url: string;
  alt?: string | null;
  order: number;
  file?: File;
}

interface ImageUploaderProps {
  value: ImageItem[];
  onChange: (images: ImageItem[]) => void;
  maxImages?: number;
  maxSize?: number; // MB
  accept?: string;
  label?: string;
  error?: string;
  className?: string;
  /** 压缩处理中状态变化（供父表单在保存前禁用提交） */
  onProcessingChange?: (processing: boolean) => void;
}

export function ImageUploader({
  value = [],
  onChange,
  maxImages = 10,
  maxSize = 10,
  accept = "image/jpeg,image/png,image/webp",
  label,
  error,
  className,
  onProcessingChange,
}: ImageUploaderProps) {
  const isSingle = maxImages === 1;
  const [dragActive, setDragActive] = useState(false);
  const [isCompressing, setIsCompressing] = useState(false); // 新增压缩状态
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const dragItem = useRef<number | null>(null);
  const valueRef = useRef(value);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  useEffect(() => {
    return () => onProcessingChange?.(false);
  }, [onProcessingChange]);

  const handleChange = useCallback(
    (newImages: ImageItem[]) => {
      // 回收「旧值中存在、新值中已移除」的 blob URL，避免内存泄漏
      const nextUrls = new Set(newImages.map((img) => img.url));
      value.forEach((img) => {
        if (img.url?.startsWith("blob:") && !nextUrls.has(img.url)) {
          URL.revokeObjectURL(img.url);
        }
      });
      onChange(newImages);
    },
    [value, onChange]
  );

  // 验证文件
  const validateFile = useCallback(
    (file: File): string | null => {
      if (!accept.includes(file.type)) {
        return `不支持的文件格式: ${file.name}`;
      }
      if (file.size > maxSize * 1024 * 1024) {
        return `文件过大: ${file.name} (最大 ${maxSize}MB)`;
      }
      return null;
    },
    [accept, maxSize]
  );

  // 处理文件选择
  const handleFiles = useCallback(
    async (files: FileList | null) => {
      if (!files) return;

      setIsCompressing(true);
      onProcessingChange?.(true);
      const errors: string[] = [];
      const newImages: ImageItem[] = [];
      const remainingSlots = Math.max(0, maxImages - valueRef.current.length);
      const allFiles = Array.from(files);
      if (allFiles.length > remainingSlots) {
        errors.push(
          `最多还能上传 ${remainingSlots} 张图片（当前已选 ${valueRef.current.length}/${maxImages}）`
        );
      }
      const fileArray = allFiles.slice(0, remainingSlots);

      for (let i = 0; i < fileArray.length; i++) {
        let file = fileArray[i];

        // 自动压缩逻辑
        if (file.type.startsWith("image/") && file.type !== "image/gif") {
          try {
            const options = {
              maxSizeMB: 2, // 目标大小 2MB
              maxWidthOrHeight: 2000, // 最大宽高 2000px
              useWebWorker: true,
              initialQuality: 0.8, // 初始质量
            };

            // 只有当文件确实很大或者尺寸很大时才执行压缩
            if (file.size > 1 * 1024 * 1024) {
              file = await imageCompression(file, options);
            }
          } catch (e) {
            apiConsole.error("图片压缩失败:", e);
          }
        }

        const error = validateFile(file);
        if (error) {
          errors.push(error);
          continue;
        }

        const url = URL.createObjectURL(file);
        newImages.push({
          url,
          alt: null,
          order: valueRef.current.length + i,
          file,
        });
      }

      if (errors.length > 0) {
        setUploadErrors(errors);
        setTimeout(() => setUploadErrors([]), 5000);
      }

      if (newImages.length > 0) {
        const currentValue = valueRef.current;
        handleChange([...currentValue, ...newImages]);
      }
      setIsCompressing(false);
      onProcessingChange?.(false);
    },
    [maxImages, validateFile, handleChange, onProcessingChange]
  );

  // 拖拽事件
  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    void handleFiles(e.dataTransfer.files);
  };

  // 删除图片
  const removeImage = (index: number) => {
    const removed = value[index];
    if (removed?.url?.startsWith("blob:")) {
      URL.revokeObjectURL(removed.url);
    }
    const newImages = value.filter((_, i) => i !== index);
    // 重新计算 order（不可变更新）
    handleChange(newImages.map((img, i) => ({ ...img, order: i })));
  };

  const moveImage = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= value.length) return;
    const newImages = [...value];
    const [moved] = newImages.splice(index, 1);
    newImages.splice(target, 0, moved);
    handleChange(newImages.map((img, i) => ({ ...img, order: i })));
  };

  // 组件卸载时清理所有 blob URL
  useEffect(() => {
    return () => {
      valueRef.current.forEach((img) => {
        if (img?.url?.startsWith("blob:")) {
          URL.revokeObjectURL(img.url);
        }
      });
    };
  }, []);

  // 图片排序拖拽
  const handleDragStart = (index: number) => {
    dragItem.current = index;
  };

  const handleDragOver = (e: React.DragEvent, index: number) => {
    e.preventDefault();
    setDragOverIndex(index);
  };

  const handleDragEnd = () => {
    if (dragItem.current === null || dragOverIndex === null) {
      setDragOverIndex(null);
      dragItem.current = null;
      return;
    }

    const newImages = [...value];
    const draggedItem = newImages[dragItem.current];
    newImages.splice(dragItem.current, 1);
    newImages.splice(dragOverIndex, 0, draggedItem);
    // 重新计算 order（不可变更新）
    handleChange(newImages.map((img, i) => ({ ...img, order: i })));

    setDragOverIndex(null);
    dragItem.current = null;
  };

  return (
    <div className={className}>
      {label && <label className="mb-1.5 block text-sm font-medium text-ink/80">{label}</label>}

      {/* 错误提示 */}
      {uploadErrors.length > 0 && (
        <Alert tone="danger" className="mb-3" bodyClassName="space-y-1">
          {uploadErrors.map((err, i) => (
            <div key={i} className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 flex-shrink-0" />
              <span>{err}</span>
            </div>
          ))}
        </Alert>
      )}

      {/* 图片列表 */}
      {value.length > 0 && (
        <div
          className={cn(
            "mb-3 grid gap-3",
            isSingle ? "grid-cols-1" : "grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
          )}
        >
          {value.map((image, index) => (
            <div
              key={image.url}
              draggable={!isSingle}
              onDragStart={() => handleDragStart(index)}
              onDragOver={(e) => handleDragOver(e, index)}
              onDragEnd={handleDragEnd}
              className={cn(
                "group relative overflow-hidden rounded-control border-2 bg-surface-active",
                isSingle ? "aspect-[16/9]" : "aspect-square",
                dragOverIndex === index ? "border-brand-primary" : "border-transparent"
              )}
            >
              <Image
                src={image.url}
                alt={image.alt || (isSingle ? "图片" : "产品图片")}
                fill
                className="object-cover"
                sizes={
                  isSingle
                    ? "(max-width: 640px) 100vw, 280px"
                    : "(max-width: 640px) 50vw, (max-width: 768px) 33vw, (max-width: 1024px) 25vw, 20vw"
                }
              />
              {/* 拖拽手柄（桌面端） */}
              {!isSingle && (
                <div className="absolute left-1 top-1 hidden cursor-grab rounded bg-black/50 p-1 opacity-0 transition-opacity group-hover:opacity-100 sm:block">
                  <GripVertical className="h-4 w-4 text-white" />
                </div>
              )}
              {/* 删除按钮 */}
              <button
                type="button"
                onClick={() => removeImage(index)}
                aria-label={`删除第 ${index + 1} 张图片`}
                className="absolute right-1 top-1 rounded-full bg-black/50 p-1.5 opacity-100 transition-opacity hover:bg-status-danger-fg focus:opacity-100 focus-visible:opacity-100 sm:p-1 sm:opacity-0 sm:group-hover:opacity-100"
              >
                <X className="h-4 w-4 text-white" />
              </button>
              {/* 移动端排序按钮 */}
              {!isSingle && (
                <div className="absolute bottom-1 right-1 flex gap-1 sm:hidden">
                  <button
                    type="button"
                    onClick={() => moveImage(index, -1)}
                    disabled={index === 0}
                    aria-label={`前移第 ${index + 1} 张图片`}
                    className="flex h-10 w-10 items-center justify-center rounded-full bg-black/55 text-white disabled:opacity-30"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveImage(index, 1)}
                    disabled={index === value.length - 1}
                    aria-label={`后移第 ${index + 1} 张图片`}
                    className="flex h-10 w-10 items-center justify-center rounded-full bg-black/55 text-white disabled:opacity-30"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}
              {/* 序号 */}
              {!isSingle && (
                <div className="absolute bottom-1 left-1 rounded bg-black/50 px-1.5 py-0.5 text-xs text-white">
                  {index + 1}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* 上传区域 */}
      {value.length < maxImages && (
        <div
          role="button"
          tabIndex={0}
          aria-label="上传图片"
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              inputRef.current?.click();
            }
          }}
          onDragEnter={handleDrag}
          onDragLeave={handleDrag}
          onDragOver={handleDrag}
          onDrop={handleDrop}
          onClick={() => inputRef.current?.click()}
          className={cn(
            "flex cursor-pointer flex-col items-center justify-center rounded-control border-2 border-dashed transition-colors",
            isSingle ? "p-6" : "p-8",
            dragActive
              ? "border-brand-primary bg-brand-primary/5"
              : error
                ? "border-status-danger-line bg-status-danger-soft"
                : "border-line-strong hover:border-brand-primary hover:bg-surface-subtle"
          )}
        >
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={accept}
            onChange={(e) => {
              void handleFiles(e.target.files);
              // 重置 input，保证同一文件可再次选择
              e.target.value = "";
            }}
            className="hidden"
          />
          <div className="mb-3 rounded-full bg-surface-active p-3">
            {isCompressing ? (
              <Spinner />
            ) : dragActive ? (
              <Upload className="h-6 w-6 text-brand-primary" />
            ) : (
              <ImageIcon className="h-6 w-6 text-ink-muted" />
            )}
          </div>
          <p className="mb-1 text-sm font-medium text-ink/80">
            {isCompressing ? "正在处理图片..." : dragActive ? "释放以上传" : "点击或拖拽上传图片"}
          </p>
          <p className="text-xs text-ink-muted">支持 JPG, PNG, WebP，单个文件最大 {maxSize}MB</p>
          <p className="mt-1 text-xs text-ink-muted">
            已上传 {value.length}/{maxImages} 张
          </p>
        </div>
      )}

      {error && <p className="mt-1.5 text-sm text-status-danger-fg">{error}</p>}
    </div>
  );
}
