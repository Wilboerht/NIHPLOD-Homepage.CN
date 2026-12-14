"use client";
import { Skeleton } from "@/components/ui/Skeleton";

import { useCallback, useEffect, useMemo, useState } from "react";
import { deferInEffect } from "@/hooks/deferInEffect";
import { AlertTriangle, ChevronRight, RefreshCw, ShieldCheck } from "lucide-react";
import { apiGet, ApiError } from "@/lib/api-client";
import { formatDateTime } from "@/lib/format";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Alert } from "./Alert";
import { IconButton } from "./IconButton";
import { Empty } from "@/components/ui/Empty";
import type {
  ConsentDocumentKey,
  ConsentDocumentState,
  ConsentDocumentStatus,
  ConsentOverallState,
  ConsentProjectKey,
  ConsentProjectStatus,
  UserConsentOverview,
} from "@/types/user-consent";

const DOCUMENT_LABELS: Record<ConsentDocumentKey, string> = {
  privacy: "隐私政策",
  terms: "服务条款",
  marketing: "营销同意（可选）",
  face: "面部照片",
  health: "健康信息",
  ai: "AI 分析",
};

const DOCUMENT_ORDER: ConsentDocumentKey[] = [
  "privacy",
  "terms",
  "marketing",
  "face",
  "health",
  "ai",
];

const STATE_LABELS: Record<ConsentOverallState, string> = {
  current: "当前版本已同意",
  outdated: "已同意旧版本",
  revoked: "已撤回",
  missing: "未同意",
  unversioned: "无版本号",
  not_applicable: "不适用",
  not_linked: "未关联",
  degraded: "查询失败",
};

const STATE_VARIANTS: Record<
  ConsentOverallState,
  "success" | "warning" | "danger" | "neutral" | "outline"
> = {
  current: "success",
  outdated: "warning",
  revoked: "danger",
  missing: "neutral",
  unversioned: "warning",
  not_applicable: "outline",
  not_linked: "outline",
  degraded: "danger",
};

const DOCUMENT_STATE_LABELS: Record<ConsentDocumentState, string> = {
  current: "当前版本",
  outdated: "旧版本",
  revoked: "已撤回",
  missing: "未同意",
  unversioned: "无版本号",
  not_applicable: "不适用",
};

const DOCUMENT_STATE_VARIANTS: Record<
  ConsentDocumentState,
  "success" | "warning" | "danger" | "neutral" | "outline"
> = {
  current: "success",
  outdated: "warning",
  revoked: "danger",
  missing: "neutral",
  unversioned: "warning",
  not_applicable: "outline",
};

function CoverageBadge({ state }: { state: ConsentOverallState }) {
  return (
    <Badge variant={STATE_VARIANTS[state]} size="sm">
      {STATE_LABELS[state]}
    </Badge>
  );
}

function DocumentItem({
  document,
  status,
}: {
  document: ConsentDocumentKey;
  status: ConsentDocumentStatus;
}) {
  return (
    <div className="rounded-control border border-line bg-surface-muted px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-ink-muted">{DOCUMENT_LABELS[document]}</span>
        <Badge variant={DOCUMENT_STATE_VARIANTS[status.state]} size="sm">
          {DOCUMENT_STATE_LABELS[status.state]}
        </Badge>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
        <span className="text-ink">
          {status.documentVersion != null ? (
            <>
              版本 v{status.documentVersion}
              {status.version ? <span className="text-ink-muted"> · {status.version}</span> : null}
            </>
          ) : status.version ? (
            <>版本 {status.version}</>
          ) : (
            "无版本号"
          )}
        </span>
        {status.state === "revoked" && status.revokedAt ? (
          <span className="text-ink-muted">撤回于 {formatDateTime(status.revokedAt)}</span>
        ) : status.grantedAt ? (
          <span className="text-ink-muted">同意于 {formatDateTime(status.grantedAt)}</span>
        ) : null}
      </div>
    </div>
  );
}

function ProjectCard({ project }: { project: ConsentProjectStatus }) {
  const documents = DOCUMENT_ORDER.flatMap((key) => {
    const status = project.documents[key];
    return status ? [{ key, status }] : [];
  });

  return (
    <section
      id={`consent-project-${project.key}`}
      className="scroll-mt-4 space-y-3 border-t border-line pt-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <ShieldCheck className="h-4 w-4 text-ink-faint" />
          {project.label}
        </h3>
        <CoverageBadge state={project.overall} />
      </div>
      {documents.length > 0 ? (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {documents.map(({ key, status }) => (
            <DocumentItem key={key} document={key} status={status} />
          ))}
        </div>
      ) : (
        <p className="text-sm text-ink-muted">
          {project.state === "not_linked" ? "暂未关联到可查询的授权记录" : "暂时无法查询授权状态"}
        </p>
      )}

      {project.note ? (
        <p className="text-xs leading-relaxed text-ink-muted">{project.note}</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
        <span>最近更新：{formatDateTime(project.lastUpdatedAt)}</span>
        {project.state === "degraded" ? (
          <span className="text-status-danger-fg">上游服务暂时不可用</span>
        ) : null}
      </div>

      {project.events.length > 0 ? (
        <details className="group border-t border-line pt-3">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-ink-muted hover:text-ink">
            <ChevronRight
              className="h-3.5 w-3.5 transition-transform group-open:rotate-90"
              aria-hidden="true"
            />
            查看最近授权记录（{project.events.length}）
          </summary>
          <ul className="mt-2 space-y-1.5">
            {project.events.map((event, index) => (
              <li
                key={`${event.occurredAt}-${event.document}-${event.action}-${index}`}
                className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted"
              >
                <Badge variant={event.action === "GRANTED" ? "success" : "danger"} size="sm">
                  {event.action === "GRANTED" ? "同意" : "撤回"}
                </Badge>
                <span>
                  {DOCUMENT_LABELS[event.document as ConsentDocumentKey] ?? event.document}
                </span>
                <span>v{event.version}</span>
                <span>{formatDateTime(event.occurredAt)}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function PanelSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-live="polite">
      <span className="sr-only">加载中</span>
      <section>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="space-y-2">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-6 w-20" />
            </div>
          ))}
        </div>
      </section>
      {Array.from({ length: 3 }).map((_, index) => (
        <section key={index} className="border-t border-line pt-4">
          <Skeleton className="h-32 rounded-control" />
        </section>
      ))}
    </div>
  );
}

export function UserConsentPanel({ userId }: { userId: string }) {
  const [overview, setOverview] = useState<UserConsentOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await apiGet<UserConsentOverview>(`/api/admin/users/${userId}/consents`);
      setOverview(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "加载授权状态失败，请稍后重试");
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    deferInEffect(load);
  }, [load]);

  const warningGroups = useMemo(() => {
    const groups: { label: string; items: string[] }[] = [];
    for (const warning of overview?.warnings ?? []) {
      const separator = warning.indexOf("：");
      const label = separator > 0 ? warning.slice(0, separator) : "";
      const text = separator > 0 ? warning.slice(separator + 1) : warning;
      const existing = groups.find((group) => group.label === label);
      if (existing) {
        existing.items.push(text);
      } else {
        groups.push({ label, items: [text] });
      }
    }
    return groups;
  }, [overview]);

  const scrollToProject = (key: ConsentProjectKey) => {
    document.getElementById(`consent-project-${key}`)?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  };

  if (loading && !overview) return <PanelSkeleton />;

  if (error) {
    return (
      <Empty
        title="授权状态加载失败"
        description={error}
        action={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void load()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            重试
          </Button>
        }
      />
    );
  }

  if (!overview) {
    return <Empty title="暂无授权状态" description="该用户还没有可查询的授权记录" />;
  }

  return (
    <div className="space-y-4">
      <section className="space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 space-y-2">
            <p className="text-sm text-ink">
              当前版本：隐私 <strong>v{overview.currentVersions.main.privacy}</strong>
              {" / "}
              条款 <strong>v{overview.currentVersions.main.terms}</strong>
              {overview.currentVersions.skin
                ? `；测肤 v${overview.currentVersions.skin.privacy}`
                : ""}
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="success" size="sm">
                已同意 {overview.summary.current}
              </Badge>
              {overview.summary.outdated > 0 && (
                <Badge variant="warning" size="sm">
                  旧版 {overview.summary.outdated}
                </Badge>
              )}
              {overview.summary.missing > 0 && (
                <Badge variant="neutral" size="sm">
                  未同意 {overview.summary.missing}
                </Badge>
              )}
              {overview.summary.revoked > 0 && (
                <Badge variant="danger" size="sm">
                  已撤回 {overview.summary.revoked}
                </Badge>
              )}
              {overview.summary.notLinked > 0 && (
                <Badge variant="outline" size="sm">
                  未关联 {overview.summary.notLinked}
                </Badge>
              )}
              {overview.summary.degraded > 0 && (
                <Badge variant="danger" size="sm">
                  查询失败 {overview.summary.degraded}
                </Badge>
              )}
              <span className="text-xs text-ink-muted">
                数据截至 {formatDateTime(overview.fetchedAt)}
              </span>
            </div>
          </div>
          <IconButton
            label="刷新授权状态"
            onClick={() => void load()}
            loading={loading}
            className="shrink-0"
          >
            <RefreshCw className="h-4 w-4" />
          </IconButton>
        </div>

        {overview.warnings.length > 0 ? (
          <Alert tone="warning" density="sm" bodyClassName="space-y-1.5">
            {warningGroups.map((group) => {
              const target = group.label
                ? overview.projects.find((project) => project.label === group.label)
                : undefined;
              const body = (
                <>
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    {group.label ? <span className="font-medium">{group.label}</span> : null}
                    {group.label ? "：" : ""}
                    {group.items.join("、")}
                  </span>
                </>
              );
              const groupKey = `${group.label}:${group.items.join("|")}`;
              return target ? (
                <button
                  key={groupKey}
                  type="button"
                  onClick={() => scrollToProject(target.key)}
                  title="点击定位到对应授权分组"
                  className="flex w-full items-start gap-2 rounded-control text-left text-xs text-status-warning-strong transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-brand-primary/40"
                >
                  {body}
                  <ChevronRight
                    className="ml-auto mt-0.5 h-3.5 w-3.5 shrink-0 opacity-60"
                    aria-hidden="true"
                  />
                </button>
              ) : (
                <div
                  key={groupKey}
                  className="flex items-start gap-2 text-xs text-status-warning-strong"
                >
                  {body}
                </div>
              );
            })}
          </Alert>
        ) : (
          <p className="text-xs text-ink-muted">未发现当前版本授权缺口。</p>
        )}
      </section>

      {overview.projects.map((project) => (
        <ProjectCard key={project.key} project={project} />
      ))}
    </div>
  );
}
