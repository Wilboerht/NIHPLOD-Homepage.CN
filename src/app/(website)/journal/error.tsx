"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { apiConsole } from "@/lib/logger";
import { getErrorDetails } from "@/lib/error-details";

export default function JournalError({ error, retry }: { error: unknown; retry: () => void }) {
  const details = getErrorDetails(error);

  useEffect(() => {
    apiConsole.error("品牌动态页面渲染失败:", error);
  }, [error]);

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center"
    >
      <h1 className="font-sans text-[20px] font-normal tracking-[0.05em] text-brand-charcoal sm:text-[22px] lg:text-[28px]">
        品牌动态暂时无法加载
      </h1>
      <p className="mt-3 max-w-md text-[14px] font-light leading-[1.8] tracking-[0.02em] text-brand-charcoal/70">
        内容服务可能正在维护，请稍后重试。若问题持续出现，请联系我们。
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
        <Button variant="outline" onClick={retry}>
          重新加载
        </Button>
        <Link
          href="/journal"
          className="inline-flex items-center rounded-full px-4 py-2 text-[13px] font-light tracking-[0.04em] text-brand-charcoal/70 transition-colors hover:text-brand-charcoal"
        >
          返回品牌动态
        </Link>
      </div>
      {details.digest && (
        <p className="mt-4 font-mono text-[11px] text-brand-charcoal/40">
          错误代码：{details.digest}
        </p>
      )}
    </div>
  );
}
