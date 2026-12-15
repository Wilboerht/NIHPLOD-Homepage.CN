"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { AdminErrorView } from "@/components/admin/AdminErrorView";
import { apiConsole } from "@/lib/logger";
import { reloadOnceForChunkError } from "@/lib/chunk-error";
import { reportClientError } from "@/lib/client-error-report";

interface AdminErrorProps {
  error: unknown;
  retry: () => void;
}

export default function AdminError({ error, retry }: AdminErrorProps) {
  const pathname = usePathname();
  const reportedRef = useRef<unknown>(null);
  const initialPathRef = useRef(pathname);

  useEffect(() => {
    if (reloadOnceForChunkError(error)) return;
    apiConsole.error("管理端页面渲染异常:", error);
    if (reportedRef.current !== error) {
      reportedRef.current = error;
      reportClientError({ error, route: pathname, source: "error-boundary" });
    }
  }, [error, pathname]);

  useEffect(() => {
    if (initialPathRef.current === pathname) return;
    initialPathRef.current = pathname;
    retry();
  }, [pathname, retry]);

  return <AdminErrorView error={error} retry={retry} />;
}
