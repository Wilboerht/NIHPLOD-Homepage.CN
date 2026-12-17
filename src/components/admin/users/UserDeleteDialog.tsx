"use client";

import { useEffect, useState } from "react";
import { Alert } from "@/components/admin";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { useToast } from "@/components/ui/Toast";
import { apiDelete, apiGet, ApiError } from "@/lib/api-client";
import { isTotpRequired, useTotpConfirm } from "@/hooks/useTotpConfirm";
import type { DeletePreflight } from "./user-detail-types";

interface UserDeleteDialogProps {
  target: { id: string; label: string } | null;
  onClose: () => void;
  onDeleted?: (userId: string) => void;
}

export function UserDeleteDialog({ target, onClose, onDeleted }: UserDeleteDialogProps) {
  const toast = useToast();
  const { requireTotp, totpModal } = useTotpConfirm();
  const [reason, setReason] = useState("");
  const [preflight, setPreflight] = useState<DeletePreflight | null>(null);
  const [preflightError, setPreflightError] = useState(false);
  const [loading, setLoading] = useState(false);
  const targetId = target?.id;

  useEffect(() => {
    if (!targetId) return;
    let cancelled = false;
    apiGet<DeletePreflight>(`/api/admin/users/${targetId}/delete-preflight`)
      .then((data) => {
        if (!cancelled) setPreflight(data);
      })
      .catch(() => {
        if (!cancelled) setPreflightError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [targetId]);

  const close = () => {
    setReason("");
    setPreflight(null);
    setPreflightError(false);
    onClose();
  };

  const retryPreflight = () => {
    if (!target) return;
    setPreflight(null);
    setPreflightError(false);
    void apiGet<DeletePreflight>(`/api/admin/users/${target.id}/delete-preflight`)
      .then(setPreflight)
      .catch(() => setPreflightError(true));
  };

  const confirm = async () => {
    if (!target || reason.trim().length < 2 || preflight?.userId !== target.id) return;
    const { id } = target;
    setLoading(true);
    try {
      const submit = () => apiDelete(`/api/admin/users/${id}`, { reason: reason.trim() });
      try {
        await submit();
      } catch (err) {
        if (!isTotpRequired(err)) throw err;
        const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
        if (!verified) return;
        await submit();
      }
      toast.success("用户已删除");
      close();
      onDeleted?.(id);
    } catch (err) {
      if (err instanceof ApiError && err.code === "ALREADY_DELETED") {
        toast.info("该用户已是注销状态");
        close();
        onDeleted?.(id);
        return;
      }
      toast.error(err instanceof Error ? err.message : "删除用户失败");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <ConfirmDialog
        open={!!target}
        onClose={close}
        onConfirm={confirm}
        title="删除用户"
        description={
          target
            ? `确定要删除用户「${target.label}」吗？该操作将封禁账号并匿名化个人数据，不可恢复。`
            : ""
        }
        type="danger"
        confirmText="确认删除"
        confirmDisabled={reason.trim().length < 2 || preflight?.userId !== target?.id}
        loading={loading}
      >
        {preflightError ? (
          <Alert
            tone="danger"
            density="sm"
            action={
              <Button variant="outline" size="sm" onClick={retryPreflight}>
                重试预检
              </Button>
            }
          >
            资产预检失败，不能执行删除。
          </Alert>
        ) : preflight ? (
          <Alert tone="warning" density="sm" icon={null} role="status" bodyClassName="space-y-1">
            <p>
              剩余积分 {preflight.pointsAvailable}；待履约 {preflight.pendingRedemptions}{" "}
              笔；进行中售后 {preflight.activeAfterSales} 笔。
            </p>
            <p>
              外部身份 {preflight.externalIdentities} 个；累计消费 ¥
              {preflight.totalSpent.toLocaleString()}。
            </p>
            {(preflight.independentRecords.contactMessages > 0 ||
              preflight.independentRecords.jobApplications > 0) && (
              <p>
                同手机号另有留言 {preflight.independentRecords.contactMessages} 条、简历{" "}
                {preflight.independentRecords.jobApplications}{" "}
                份；这些记录不会在账号注销时自动删除。
              </p>
            )}
          </Alert>
        ) : (
          <p className="text-xs text-ink-muted">正在核对积分、兑换、售后和关联数据...</p>
        )}
        <Input
          label="删除原因 / 工单号（必填）"
          value={reason}
          maxLength={200}
          onChange={(event) => setReason(event.target.value)}
          placeholder="如：用户申请注销 / GDPR-20261110-01"
        />
      </ConfirmDialog>
      {totpModal}
    </>
  );
}
