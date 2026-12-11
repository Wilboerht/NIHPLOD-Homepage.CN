"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ExternalLink, FileText, Pencil, RefreshCw, ShieldCheck } from "lucide-react";
import { InlineError, ErrorState } from "@/components/admin/ErrorState";
import { PageHeader } from "@/components/admin/PageHeader";
import { RequirePermission } from "@/components/admin/RequirePermission";
import { CardListSkeleton, Empty, PageStack, PanelCard } from "@/components/admin";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { apiGet, getApiErrorMessage } from "@/lib/api-client";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import type { LegalAdminDocumentSummary, LegalDocumentSlug } from "@/types/legal";

const DOCUMENT_META: Record<
  LegalDocumentSlug,
  { description: string; icon: typeof FileText; href: string; accent: string }
> = {
  terms: {
    description: "规范网站与产品服务使用、购买、售后与争议解决等条款。",
    icon: ShieldCheck,
    href: "/terms",
    accent: "bg-brand-primary/10 text-brand-primary",
  },
  privacy: {
    description: "说明个人信息的收集、使用、共享、存储与用户权利。",
    icon: FileText,
    href: "/privacy",
    accent: "bg-status-info-soft text-status-info-fg",
  },
};

function LegalDocumentsContent() {
  const router = useRouter();
  const { can } = useAdminPermissions();
  const canWrite = can("legal:write");
  const [documents, setDocuments] = useState<LegalAdminDocumentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const fetchDocuments = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiGet<LegalAdminDocumentSummary[]>("/api/admin/legal");
      setDocuments(data);
    } catch (error) {
      setLoadError(getApiErrorMessage(error, "加载法务文档失败"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    deferInEffect(fetchDocuments);
  }, [fetchDocuments]);

  return (
    <PageStack className="gap-4">
      <PageHeader
        title="法务文档"
        description="管理服务条款与隐私政策。发布需要动态验证码，所有版本永久保留并可恢复为草稿。"
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void fetchDocuments()}
            loading={loading}
            leftIcon={<RefreshCw className="h-4 w-4" />}
          >
            刷新
          </Button>
        }
      />

      {loadError &&
        (documents.length === 0 ? (
          <ErrorState
            title="加载法务文档失败"
            description={loadError}
            action={
              <Button variant="outline" size="sm" onClick={() => void fetchDocuments()}>
                重试
              </Button>
            }
          />
        ) : (
          <InlineError message={loadError} onRetry={fetchDocuments} />
        ))}

      {loading && documents.length === 0 ? (
        <CardListSkeleton count={2} />
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {documents.map((document) => {
            const meta = DOCUMENT_META[document.slug];
            const Icon = meta.icon;
            return (
              <PanelCard
                key={document.slug}
                padding="sm"
                className="flex flex-col"
                bodyClassName="flex-1"
                title={
                  <span className="flex items-center gap-2">
                    <span
                      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-control ${meta.accent}`}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <Link
                      href={`/admin/legal/${document.slug}`}
                      className="transition-colors hover:text-brand-primary"
                    >
                      {document.title}
                    </Link>
                  </span>
                }
                description={meta.description}
                descriptionClassName="line-clamp-2 leading-5"
                action={
                  <Badge
                    variant={document.publishedVersion > 0 ? "success" : "secondary"}
                    size="sm"
                    className="shrink-0"
                  >
                    {document.publishedVersion > 0
                      ? `线上 v${document.publishedVersion}`
                      : "尚未发布"}
                  </Badge>
                }
                footer={
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <a
                      href={meta.href}
                      target="_blank"
                      rel="noreferrer"
                      className="group/link inline-flex items-center gap-1 text-xs text-ink-muted transition-colors hover:text-brand-primary"
                    >
                      查看线上
                      <ExternalLink
                        className="h-3.5 w-3.5 transition-transform group-hover/link:-translate-y-0.5 group-hover/link:translate-x-0.5"
                        aria-hidden="true"
                      />
                    </a>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => router.push(`/admin/legal/${document.slug}`)}
                      leftIcon={<Pencil className="h-4 w-4" />}
                    >
                      {canWrite ? "编辑" : "查看"}
                    </Button>
                  </div>
                }
              >
                <div className="space-y-2">
                  {(document.hasDraft || document.contentSource === "default") && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {document.hasDraft ? (
                        <Badge variant="warning" size="sm">
                          草稿待发布
                        </Badge>
                      ) : null}
                      {document.contentSource === "default" ? (
                        <Badge variant="outline" size="sm">
                          系统默认内容
                        </Badge>
                      ) : null}
                    </div>
                  )}
                  {(document.publishedAt || document.draftUpdatedAt) && (
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-ink-muted">
                      {document.publishedAt && (
                        <span>
                          最近发布：{" "}
                          <span className="font-medium text-ink/80">
                            <time
                              dateTime={document.publishedAt}
                              title={formatDateTime(document.publishedAt)}
                            >
                              {formatRelativeTime(document.publishedAt)}
                            </time>
                          </span>
                          {document.publishedBy ? (
                            <span className="text-ink-faint"> · {document.publishedBy}</span>
                          ) : null}
                        </span>
                      )}
                      {document.draftUpdatedAt && (
                        <span>
                          草稿最后编辑：{" "}
                          <span className="font-medium text-ink/80">
                            <time
                              dateTime={document.draftUpdatedAt}
                              title={formatDateTime(document.draftUpdatedAt)}
                            >
                              {formatRelativeTime(document.draftUpdatedAt)}
                            </time>
                          </span>
                          {document.draftUpdatedBy ? (
                            <span className="text-ink-faint"> · {document.draftUpdatedBy}</span>
                          ) : null}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </PanelCard>
            );
          })}
        </div>
      )}

      {!loading && documents.length === 0 && !loadError ? (
        <PanelCard padding="none">
          <Empty title="暂无可管理的法务文档" className="py-10" />
        </PanelCard>
      ) : null}
    </PageStack>
  );
}

export default function LegalDocumentsPage() {
  return (
    <RequirePermission permissions={["legal:read", "legal:write"]}>
      <LegalDocumentsContent />
    </RequirePermission>
  );
}
