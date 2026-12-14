import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

export const metadata: Metadata = {
  title: "404 - 页面未找到",
  robots: { index: false, follow: false },
};

/**
 * 404 页面 - 极简品牌风格
 */
export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-brand-cream px-6 text-center text-brand-charcoal">
      <p className="mb-4 font-sans text-[80px] font-light leading-none text-brand-buff/40 md:text-[120px]">
        404
      </p>
      <h1 className="mb-3 font-sans text-xl font-normal md:text-2xl">页面未找到</h1>
      <p className="mb-8 max-w-md text-[14px] font-light leading-relaxed text-brand-charcoal-light">
        您访问的页面可能已被移动或暂时不可用。不如回到首页，继续探索 NIHPLOD 的护肤世界。
      </p>
      <Link
        href="/"
        className="inline-flex items-center gap-2 rounded-lg border border-brand-charcoal px-8 py-3 text-[13px] font-light tracking-[0.12em] text-brand-charcoal transition-all duration-500 hover:bg-brand-charcoal hover:text-white focus-visible:bg-brand-charcoal/[0.08] focus-visible:outline-none"
      >
        回到首页
        <ArrowRight className="h-4 w-4" aria-hidden="true" />
      </Link>
    </div>
  );
}
