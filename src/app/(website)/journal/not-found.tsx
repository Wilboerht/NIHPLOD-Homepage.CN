import Link from "next/link";

export default function JournalNotFound() {
  return (
    <div
      role="status"
      className="flex min-h-[50vh] flex-col items-center justify-center px-6 text-center"
    >
      <p className="text-[12px] font-light tracking-[0.25em] text-brand-charcoal/60">404</p>
      <h1 className="mt-3 font-sans text-[20px] font-normal tracking-[0.05em] text-brand-charcoal sm:text-[22px] lg:text-[28px]">
        内容不存在或已下线
      </h1>
      <p className="mt-3 max-w-md text-[14px] font-light leading-[1.8] tracking-[0.02em] text-brand-charcoal/70">
        这篇文章或专题可能已被删除、下架，或者链接地址有误。
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <Link
          href="/journal"
          className="inline-flex items-center rounded-full border border-brand-charcoal/15 px-4 py-2 text-[13px] font-light tracking-[0.04em] text-brand-charcoal transition-colors hover:border-brand-charcoal/30"
        >
          返回品牌动态
        </Link>
        <Link
          href="/"
          className="inline-flex items-center rounded-full px-4 py-2 text-[13px] font-light tracking-[0.04em] text-brand-charcoal/70 transition-colors hover:text-brand-charcoal"
        >
          返回首页
        </Link>
      </div>
    </div>
  );
}
