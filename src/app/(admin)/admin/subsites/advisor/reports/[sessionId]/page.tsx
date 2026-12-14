"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, FileText } from "lucide-react";
import { apiGet, ApiError } from "@/lib/api-client";
import { PageHeader } from "@/components/admin/PageHeader";
import { PageStack } from "@/components/admin";
import { Alert } from "@/components/admin/Alert";
import { Empty } from "@/components/ui/Empty";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { deferInEffect } from "@/hooks/deferInEffect";
import { AdvisorReportDetailView } from "@/components/admin/users/AdvisorReports";
import type { AdvisorReportDetail } from "@/types/advisor-report";

function ReportPageSkeleton() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-8 w-40 bg-surface-hover" />
      <Skeleton className="h-24 w-full bg-surface-muted" />
      <Skeleton className="h-64 w-full bg-surface-muted" />
    </div>
  );
}

export default function AdvisorSessionReportPage() {
  const params = useParams<{ sessionId: string | string[] }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const sessionId = Array.isArray(params.sessionId) ? params.sessionId[0] : params.sessionId;
  const userId = searchParams.get("userId");

  const takeLatest = useLatestRequest();
  const { requireTotp, totpModal } = useTotpConfirm();
  const [detail, setDetail] = useState<AdvisorReportDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const fetchDetail = useCallback(async () => {
    if (!userId) {
      setDetail(null);
      setLoading(false);
      setError("报告链接缺少用户标识（userId），请从用户详情或客服工作台重新打开报告。");
      return;
    }
    if (!sessionId) {
      setDetail(null);
      setLoading(false);
      setError("缺少报告标识（sessionId），无法打开报告。");
      return;
    }

    const isLatest = takeLatest();
    setLoading(true);
    setError("");
    try {
      const url = `/api/admin/users/${encodeURIComponent(
        userId
      )}/advisor/reports/${encodeURIComponent(sessionId)}`;
      let data: AdvisorReportDetail;
      try {
        data = await apiGet<AdvisorReportDetail>(url);
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) throw new Error("已取消二次验证，无法查看完整报告。");
        data = await apiGet<AdvisorReportDetail>(url);
      }
      if (!isLatest()) return;
      setDetail(data);
    } catch (err) {
      if (!isLatest()) return;
      setDetail(null);
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : "加载报告失败，请稍后重试。"
      );
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [requireTotp, sessionId, takeLatest, userId]);

  useEffect(() => {
    deferInEffect(() => fetchDetail());
  }, [fetchDetail]);

  return (
    <PageStack className="gap-4">
      <PageHeader
        title="测肤报告"
        description="只读报告详情 · 查看完整报告前需要完成二次验证"
        actions={
          <Button
            variant="outline"
            size="sm"
            leftIcon={<ArrowLeft className="h-4 w-4" />}
            onClick={() => router.push("/admin/subsites/advisor")}
          >
            返回测肤子站
          </Button>
        }
      />

      {loading ? (
        <ReportPageSkeleton />
      ) : error ? (
        <Alert
          tone="warning"
          density="md"
          icon={null}
          role="status"
          bodyClassName="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <FileText className="mt-0.5 h-4 w-4 shrink-0 text-status-warning-fg" />
            <div>
              <p className="text-sm font-medium text-ink">无法打开测肤报告</p>
              <p className="mt-0.5 text-xs text-ink-muted">{error}</p>
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={() => void fetchDetail()}>
            重试
          </Button>
        </Alert>
      ) : detail ? (
        <AdvisorReportDetailView
          detail={detail}
          onBack={() => router.push("/admin/subsites/advisor")}
        />
      ) : (
        <Empty title="报告不存在或已归档" className="py-12" />
      )}

      {totpModal}
    </PageStack>
  );
}
