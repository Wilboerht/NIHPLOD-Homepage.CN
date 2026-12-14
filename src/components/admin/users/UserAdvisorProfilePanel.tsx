"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronRight, ExternalLink, Lock, RefreshCw, Sparkles } from "lucide-react";
import { Alert, DescriptionItem, DescriptionList, Empty } from "@/components/admin";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import { apiGet, ApiError } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { groupAdvisorProfile, type AdvisorProfileField } from "@/lib/advisor-profile-fields";
import type { AdminAdvisorProfilePayload } from "@/types/advisor-profile";

interface UserAdvisorProfilePanelProps {
  userId: string;
  canReadReport: boolean;
}

function requestProfile(userId: string): Promise<AdminAdvisorProfilePayload> {
  return apiGet<AdminAdvisorProfilePayload>(`/api/admin/users/${userId}/advisor-profile`);
}

function ProfileSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-live="polite">
      <span className="sr-only">加载中</span>
      <div className="grid grid-cols-1 gap-px border border-line bg-line sm:grid-cols-3">
        {Array.from({ length: 3 }).map((_, index) => (
          <div key={index} className="space-y-2 bg-surface p-3">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-5 w-24" />
          </div>
        ))}
      </div>
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1 bg-surface p-3">
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="break-words text-sm font-semibold tabular-nums text-ink">{children}</dd>
    </div>
  );
}

function ProfileSection({
  title,
  meta,
  children,
}: {
  title: string;
  meta?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
        {meta}
      </div>
      {children}
    </section>
  );
}

function ProfileFields({ fields }: { fields: AdvisorProfileField[] }) {
  return (
    <DescriptionList columns={2} density="compact">
      {fields.map((field) => (
        <DescriptionItem
          key={field.key}
          label={field.label}
          valueClassName="whitespace-pre-wrap break-words"
        >
          {field.value}
        </DescriptionItem>
      ))}
    </DescriptionList>
  );
}

function ConsentLabel({ consent }: { consent: AdminAdvisorProfilePayload["consent"] }) {
  if (consent.granted) {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <Badge variant="success" size="sm">
          已同意
        </Badge>
        {consent.version && <span className="text-xs text-ink-muted">v{consent.version}</span>}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge variant="secondary" size="sm">
        未记录
      </Badge>
      {consent.version && <span className="text-xs text-ink-muted">旧版本 {consent.version}</span>}
    </span>
  );
}

export function UserAdvisorProfilePanel({ userId, canReadReport }: UserAdvisorProfilePanelProps) {
  const { requireTotp, totpModal } = useTotpConfirm();
  const takeLatest = useLatestRequest();
  const [payload, setPayload] = useState<AdminAdvisorProfilePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const requestWithStepUp = useCallback(async () => {
    try {
      return await requestProfile(userId);
    } catch (requestError) {
      if (!isTotpRequired(requestError)) throw requestError;
      const verified = await requireTotp(
        requestError instanceof ApiError ? requestError.code : undefined
      );
      if (!verified) throw requestError;
      return requestProfile(userId);
    }
  }, [requireTotp, userId]);

  useEffect(() => {
    const isLatest = takeLatest();
    requestWithStepUp()
      .then((data) => {
        if (!isLatest()) return;
        setPayload(data);
      })
      .catch((requestError) => {
        if (!isLatest()) return;
        setPayload(null);
        setError(
          requestError instanceof ApiError ? requestError.message : "加载顾问画像失败，请稍后重试"
        );
      })
      .finally(() => {
        if (isLatest()) setLoading(false);
      });
  }, [requestWithStepUp, takeLatest]);

  const reload = useCallback(() => {
    const isLatest = takeLatest();
    setLoading(true);
    setError("");
    requestWithStepUp()
      .then((data) => {
        if (!isLatest()) return;
        setPayload(data);
      })
      .catch((requestError) => {
        if (!isLatest()) return;
        setPayload(null);
        setError(
          requestError instanceof ApiError ? requestError.message : "加载顾问画像失败，请稍后重试"
        );
      })
      .finally(() => {
        if (isLatest()) setLoading(false);
      });
  }, [requestWithStepUp, takeLatest]);

  if (loading) return <ProfileSkeleton />;

  if (error) {
    return (
      <Empty
        icon={<AlertTriangle className="h-8 w-8 text-status-warning-fg" />}
        title="顾问画像加载失败"
        description={error}
        action={
          <Button size="sm" variant="outline" onClick={reload}>
            重试
          </Button>
        }
        className="py-10"
      />
    );
  }

  if (!payload) return null;

  const groups = groupAdvisorProfile(payload.profile);
  const hasProfile =
    groups.sensitive.length > 0 ||
    groups.basic.length > 0 ||
    groups.stage.length > 0 ||
    groups.other.length > 0 ||
    Boolean(payload.lastPlan) ||
    Boolean(payload.lastReportId);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Lock className="h-4 w-4 text-ink-muted" />
            <h3 className="text-sm font-semibold text-ink">护肤顾问画像</h3>
            <Badge variant="warning" size="sm">
              敏感
            </Badge>
          </div>
          <p className="mt-1 text-xs text-ink-muted">
            由顾问 AI 对话累积生成，包含敏感健康信息；本次查看会写入审计日志。
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          leftIcon={<RefreshCw className="h-4 w-4" />}
          onClick={reload}
        >
          刷新
        </Button>
      </div>

      <dl className="grid grid-cols-1 gap-px border border-line bg-line sm:grid-cols-3">
        <Fact label="最后更新">
          {payload.updatedAt ? formatDateTime(payload.updatedAt) : "暂无"}
        </Fact>
        <Fact label="AI 处理同意">
          <ConsentLabel consent={payload.consent} />
        </Fact>
        <Fact label="最新报告">
          {payload.lastReportId ? (
            canReadReport ? (
              <a
                href={`/admin/subsites/advisor/reports/${encodeURIComponent(
                  payload.lastReportId
                )}?userId=${encodeURIComponent(userId)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-brand-primary hover:underline"
              >
                查看报告
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            ) : (
              <span className="text-ink-muted">已生成（无报告权限）</span>
            )
          ) : (
            "暂无"
          )}
        </Fact>
      </dl>

      {!hasProfile ? (
        <Empty
          icon={<Sparkles className="h-8 w-8 text-ink-muted" />}
          title="暂无顾问画像"
          description="用户尚未通过 AI 顾问对话产生画像，或画像已按留存策略清理。"
        />
      ) : (
        <div className="space-y-4">
          {groups.sensitive.length > 0 && (
            <ProfileSection
              title="敏感健康信息"
              meta={<span className="text-xs text-ink-muted">{groups.sensitive.length} 项</span>}
            >
              <Alert tone="warning" density="sm">
                仅授权管理员可见，请勿在外部沟通中复制或传播。
              </Alert>
              <ProfileFields fields={groups.sensitive} />
            </ProfileSection>
          )}

          {groups.basic.length > 0 && (
            <ProfileSection
              title="基础护肤档案"
              meta={<span className="text-xs text-ink-muted">{groups.basic.length} 项</span>}
            >
              <ProfileFields fields={groups.basic} />
            </ProfileSection>
          )}

          {groups.stage.length > 0 && (
            <ProfileSection
              title="护理阶段与方案"
              meta={<span className="text-xs text-ink-muted">{groups.stage.length} 项</span>}
            >
              <ProfileFields fields={groups.stage} />
            </ProfileSection>
          )}

          {payload.lastPlan && (
            <details className="group border-t border-line pt-4">
              <summary className="flex cursor-pointer list-none items-center gap-1 text-sm font-semibold text-ink">
                <ChevronRight
                  className="h-4 w-4 text-ink-muted transition-transform group-open:rotate-90"
                  aria-hidden="true"
                />
                上次方案
              </summary>
              <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-secondary">
                {payload.lastPlan}
              </p>
            </details>
          )}

          {groups.other.length > 0 && (
            <details className="group border-t border-line pt-4">
              <summary className="flex cursor-pointer list-none items-center gap-1 text-sm font-semibold text-ink">
                <ChevronRight
                  className="h-4 w-4 text-ink-muted transition-transform group-open:rotate-90"
                  aria-hidden="true"
                />
                其他记录 · {groups.other.length} 项
              </summary>
              <div className="mt-3">
                <ProfileFields fields={groups.other} />
              </div>
            </details>
          )}
        </div>
      )}

      <p className="text-xs text-ink-muted">
        画像仅保存在主站，不包含聊天消息正文；如需查看会话，请前往客服工作台。
      </p>
      {totpModal}
    </div>
  );
}
