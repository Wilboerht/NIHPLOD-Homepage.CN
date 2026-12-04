"use client";

import { m } from "framer-motion";
import { Spinner } from "@/components/ui/Spinner";

/**
 * 详情页客户端导航加载态：内容区居中的细环 spinner。
 * 立即挂载并快速淡入，避免骨架屏在快速加载时整页闪烁。
 */
export function ProductDetailLoading() {
  return (
    <div
      data-testid="product-detail-loading"
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="flex h-full min-h-0 items-center justify-center"
    >
      <span className="sr-only">正在加载产品详情…</span>
      <m.div
        aria-hidden="true"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.15, ease: "easeOut" }}
      >
        <Spinner size="lg" className="text-brand-charcoal" />
      </m.div>
    </div>
  );
}
