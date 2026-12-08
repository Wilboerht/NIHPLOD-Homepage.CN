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
    apiConsole.error("旎柏志页面渲染失败:", error);
  }, [error]);

  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
      <p className="text-[11px] tracking-[0.3em] text-brand-charcoal/45">NIHPLOD JOURNAL</p>
      <h1 className="mt-3 text-2xl font-medium text-brand-charcoal">旎柏志暂时无法加载</h1>
      <p className="mt-3 max-w-md text-sm leading-7 text-brand-charcoal/60">
        内容服务可能正在维护，请稍后重试。若问题持续出现，请联系我们。
      </p>
      <Button className="mt-6" variant="outline" onClick={reset}>
        重新加载
      </Button>
    </div>
  );
}
