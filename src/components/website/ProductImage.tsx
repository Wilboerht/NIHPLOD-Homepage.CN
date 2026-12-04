"use client";

import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import Image, { type ImageProps } from "next/image";
import { ImageOff } from "lucide-react";
import { cn } from "@/lib/utils";

interface ProductImageProps extends Omit<ImageProps, "onLoad" | "onError"> {
  onLoad?: (event: SyntheticEvent<HTMLImageElement>) => void;
  onError?: (event: SyntheticEvent<HTMLImageElement>) => void;
  skeletonClassName?: string;
}

export function ProductImage({
  alt,
  className,
  skeletonClassName,
  onLoad,
  onError,
  src,
  priority,
  ...props
}: ProductImageProps) {
  const imageRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const eager = Boolean(priority);

  useEffect(() => {
    const image = imageRef.current;
    if (!image) return;

    if (image.complete) {
      setLoaded(true);
      setFailed(image.naturalWidth === 0);
      return;
    }

    setLoaded(false);
    setFailed(false);
  }, [src]);

  const handleLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    setLoaded(true);
    setFailed(false);
    onLoad?.(event);
  };

  const handleError = (event: SyntheticEvent<HTMLImageElement>) => {
    setLoaded(true);
    setFailed(true);
    onError?.(event);
  };

  const showSkeleton = failed || (!loaded && !eager);

  return (
    <>
      {showSkeleton && (
        <div
          data-testid="product-image-skeleton"
          role={failed ? "img" : undefined}
          aria-label={failed ? "图片加载失败" : undefined}
          aria-hidden={failed ? undefined : true}
          className={cn(
            "pointer-events-none absolute inset-0 flex items-center justify-center bg-brand-beige/40 motion-reduce:animate-none",
            failed ? "bg-brand-beige/50" : "animate-breathe",
            skeletonClassName
          )}
        >
          {failed && (
            <ImageOff className="h-5 w-5 text-brand-charcoal/30" aria-hidden="true" />
          )}
        </div>
      )}
      <Image
        {...props}
        priority={priority}
        ref={imageRef}
        src={src}
        alt={alt}
        className={cn(
          className,
          !loaded && !eager && "opacity-0",
          loaded && !failed && !eager && "animate-image-load",
          failed && "opacity-0"
        )}
        onLoad={handleLoad}
        onError={handleError}
      />
    </>
  );
}
