"use client";

import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { Alert } from "@/components/admin";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Modal } from "@/components/ui/Modal";
import {
  ADVISOR_EXPORT_GROUPS,
  DEFAULT_USER_EXPORT_GROUPS,
  USER_EXPORT_GROUP_LABELS,
  type UserExportGroup,
} from "@/lib/user-export";

interface UserExportDialogProps {
  open: boolean;
  total: number;
  canReadSensitive: boolean;
  canReadAdvisor: boolean;
  canReadAdvisorReport: boolean;
  loading: boolean;
  onClose: () => void;
  onConfirm: (groups: UserExportGroup[]) => void;
}

const BUSINESS_GROUPS: UserExportGroup[] = [
  "profile",
  "identities",
  "points",
  "redemptions",
  "addresses",
  "spent",
  "growth",
  "logins",
  "deletions",
];

const ADVISOR_GROUPS: UserExportGroup[] = [
  "advisorAccount",
  "advisorSessions",
  "advisorDiary",
  "advisorFullAnalysis",
];

const SENSITIVE_ADVISOR_GROUPS: UserExportGroup[] = [
  "advisorProfile",
  "advisorSessions",
  "advisorDiary",
  "advisorFullAnalysis",
];

function defaultGroups(
  canReadAdvisor: boolean,
  canReadAdvisorReport: boolean,
  canReadSensitive: boolean
): UserExportGroup[] {
  return DEFAULT_USER_EXPORT_GROUPS.filter(
    (group) =>
      (canReadAdvisor || !ADVISOR_EXPORT_GROUPS.includes(group)) &&
      (canReadSensitive || !SENSITIVE_ADVISOR_GROUPS.includes(group)) &&
      (canReadAdvisorReport || (group !== "advisorFullAnalysis" && group !== "advisorDiary"))
  );
}

function GroupCheckbox({
  group,
  checked,
  disabled,
  onChange,
}: {
  group: UserExportGroup;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="rounded-control px-2 py-1.5 transition-colors hover:bg-surface-muted">
      <Checkbox
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        label={
          <>
            {USER_EXPORT_GROUP_LABELS[group]}
            {group === "advisorFullAnalysis" && (
              <span className="ml-1 text-xs font-normal text-ink-muted">默认关闭，体积较大</span>
            )}
          </>
        }
      />
    </div>
  );
}

export function UserExportDialog({
  open,
  total,
  canReadSensitive,
  canReadAdvisor,
  canReadAdvisorReport,
  loading,
  onClose,
  onConfirm,
}: UserExportDialogProps) {
  const defaults = useMemo(
    () => defaultGroups(canReadAdvisor, canReadAdvisorReport, canReadSensitive),
    [canReadAdvisor, canReadAdvisorReport, canReadSensitive]
  );
  const [selected, setSelected] = useState<Set<UserExportGroup>>(new Set(defaults));
  const [prevOpen, setPrevOpen] = useState(open);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) setSelected(new Set(defaults));
  }

  const advisorSelected = ADVISOR_GROUPS.some((group) => selected.has(group));

  const toggle = (group: UserExportGroup, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) {
        next.add(group);
        if (group === "advisorFullAnalysis") next.add("advisorSessions");
      } else {
        next.delete(group);
        if (group === "advisorSessions") next.delete("advisorFullAnalysis");
      }
      next.add("profile");
      return next;
    });
  };

  const selectAll = () => {
    const advisorGroups = canReadAdvisor
      ? ADVISOR_GROUPS.filter(
          (group) =>
            (canReadSensitive || !SENSITIVE_ADVISOR_GROUPS.includes(group)) &&
            group !== "advisorFullAnalysis" &&
            (canReadAdvisorReport || group !== "advisorDiary")
        )
      : [];
    setSelected(new Set([...BUSINESS_GROUPS, ...advisorGroups]));
  };

  return (
    <Modal
      open={open}
      onClose={loading ? () => undefined : onClose}
      closeOnBackdrop={!loading}
      closeOnEscape={!loading}
      showCloseButton={!loading}
      title="导出用户数据"
      description={`当前筛选匹配 ${total.toLocaleString()} 位用户`}
      size="lg"
      mobileFullScreen
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={selectAll} disabled={loading}>
              全选（不含完整分析）
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSelected(new Set(defaults))}
              disabled={loading}
            >
              恢复默认
            </Button>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={onClose} disabled={loading}>
              取消
            </Button>
            <Button
              size="sm"
              loading={loading}
              leftIcon={<Download className="h-4 w-4" />}
              onClick={() => onConfirm([...selected])}
            >
              开始导出 ZIP
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-5">
        <Alert tone={canReadSensitive ? "warning" : "neutral"} density="sm">
          {canReadSensitive
            ? "当前账号可导出完整手机号、微信标识、收货信息、订单号等敏感字段，导出会写入审计日志。"
            : "敏感字段将自动脱敏，且无法导出测肤会话/日记/完整分析等敏感健康分组；如需导出请申请 users:sensitive:read 权限。"}
        </Alert>

        <section>
          <h3 className="mb-1 text-sm font-medium text-ink">账号与身份</h3>
          <div className="grid gap-0.5 sm:grid-cols-2">
            <GroupCheckbox group="profile" checked disabled onChange={() => undefined} />
            {(["identities", "logins", "deletions"] as UserExportGroup[]).map((group) => (
              <GroupCheckbox
                key={group}
                group={group}
                checked={selected.has(group)}
                disabled={loading}
                onChange={(checked) => toggle(group, checked)}
              />
            ))}
          </div>
        </section>

        <section>
          <h3 className="mb-1 text-sm font-medium text-ink">资产与交易</h3>
          <div className="grid gap-0.5 sm:grid-cols-2">
            {(["points", "redemptions", "spent", "growth"] as UserExportGroup[]).map((group) => (
              <GroupCheckbox
                key={group}
                group={group}
                checked={selected.has(group)}
                disabled={loading}
                onChange={(checked) => toggle(group, checked)}
              />
            ))}
          </div>
        </section>

        <section>
          <h3 className="mb-1 text-sm font-medium text-ink">联系方式</h3>
          <div className="grid gap-0.5 sm:grid-cols-2">
            <GroupCheckbox
              group="addresses"
              checked={selected.has("addresses")}
              disabled={loading}
              onChange={(checked) => toggle("addresses", checked)}
            />
          </div>
        </section>

        {canReadAdvisor && (
          <section>
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-medium text-ink">测肤子站</h3>
              <span className="text-xs text-ink-muted">逐用户拉取；人数较多时耗时较长</span>
            </div>
            <div className="grid gap-0.5 sm:grid-cols-2">
              {ADVISOR_GROUPS.map((group) => (
                <GroupCheckbox
                  key={group}
                  group={group}
                  checked={selected.has(group)}
                  disabled={
                    loading ||
                    (!canReadSensitive && SENSITIVE_ADVISOR_GROUPS.includes(group)) ||
                    ((group === "advisorFullAnalysis" || group === "advisorDiary") &&
                      !canReadAdvisorReport)
                  }
                  onChange={(checked) => toggle(group, checked)}
                />
              ))}
            </div>
            {advisorSelected && total > 200 && (
              <Alert tone="warning" density="sm" className="mt-2">
                当前匹配用户较多，测肤子站档案将逐用户调用，导出可能持续较长时间。可取消测肤子站分组以加快导出。
              </Alert>
            )}
          </section>
        )}

        <p className="text-xs text-ink-muted">
          ZIP 内每个数据范围对应独立 CSV（兼容 Excel）；测肤完整分析勾选后另存
          advisor-session-analysis.jsonl。
        </p>
      </div>
    </Modal>
  );
}
