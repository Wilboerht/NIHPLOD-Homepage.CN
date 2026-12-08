"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/Button";
import { apiConsole } from "@/lib/logger";

export default function JournalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    apiConsole.error("品牌动态页面渲染失败:", error);
  }, [error]);

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
      <h1 className="font-sans text-[20px] font-normal tracking-[0.05em] text-brand-charcoal sm:text-[22px] lg:text-[28px]">
        品牌动态暂时无法加载
      </h1>
      <p className="mt-3 max-w-md text-[14px] font-light leading-[1.8] tracking-[0.02em] text-brand-charcoal/70">
        内容服务可能正在维护，请稍后重试。若问题持续出现，请联系我们。
      </p>
      <Button className="mt-6" variant="outline" onClick={reset}>
        重新加载
      </Button>
    </div>
  );
}
