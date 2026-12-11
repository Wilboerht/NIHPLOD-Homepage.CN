"use client";

import {
  TableCheckbox,
  AdminSearchInput,
  DataTable,
  PageStack,
  PanelCard,
  RequirePermission,
  StatusBadge,
  type Column,
} from "@/components/admin";
import { useEffect, useState, useCallback } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  RefreshCw,
  Download,
  Eye,
  Ban,
  CheckCircle,
  Lock,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { apiGet, apiPost, ApiError } from "@/lib/api-client";
import { downloadFromUrl } from "@/lib/client-download";
import { useToast } from "@/components/ui/Toast";
import { deferInEffect } from "@/hooks/deferInEffect";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { useRowSelection } from "@/hooks/useRowSelection";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useUrlDetail } from "@/hooks/useUrlDetail";
import { PageHeader } from "@/components/admin/PageHeader";
import { UserAvatar } from "@/components/admin/UserAvatar";
import { UserDeleteDialog } from "@/components/admin/users/UserDeleteDialog";
import { UserDetailDrawer } from "@/components/admin/users/UserDetailDrawer";
import {
  MEMBERSHIP_LEVELS,
  USER_STATUSES,
  isDetailTab,
  userStatusDescriptions,
  type DetailTab,
  type UserStatus,
} from "@/components/admin/users/user-detail-types";
import { useTotpConfirm, isTotpRequired } from "@/hooks/useTotpConfirm";
import { getStatusLabel } from "@/lib/admin-status";
import type { UserExportGroup } from "@/lib/user-export";
import { UserExportDialog } from "./UserExportDialog";

interface UserItem {
  id: string;
  phone: string | null;
  nickname: string | null;
  avatar: string | null;
  status: UserStatus;
  membershipLevel: string | null;
  createdAt: string;
}
function AdminUsersContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const toast = useToast();
  const { requireTotp, totpModal } = useTotpConfirm();

  const runWithStepUp = async <T,>(run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (err) {
      if (!isTotpRequired(err)) throw err;
      const verified = await requireTotp(err instanceof ApiError ? err.code : undefined);
      if (!verified) return null;
      return run();
    }
  };

  const [users, setUsers] = useState<UserItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [pagination, setPagination] = useState({ page: 1, pageSize: 20, total: 0, totalPages: 0 });

  const rawPage = Number(searchParams.get("page") || "1");
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(1000, Math.trunc(rawPage)) : 1;
  const rawPageSize = Number(searchParams.get("pageSize") || "20");
  const pageSize = [10, 20, 50, 100].includes(rawPageSize) ? rawPageSize : 20;
  const search = searchParams.get("search") || "";
  const status = searchParams.get("status") || "";
  const level = searchParams.get("level") || "";
  const tabParam = searchParams.get("tab");

  // 批量操作状态（翻页/筛选/搜索变化时自动清空勾选）
  const userSelection = useRowSelection<UserItem>(
    (u) => u.id,
    `${page}|${pageSize}|${search}|${status}|${level}`
  );
  const { selectedIds, selectedCount } = userSelection;
  const [batchTarget, setBatchTarget] = useState<{ status: UserStatus } | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchReason, setBatchReason] = useState("");

  // 详情抽屉状态（数据由 UserDetailDrawer 自取）
  const [detailOpen, setDetailOpen] = useState(false);
  const { value: userParam, open: openUserUrl, close: closeUserUrl } = useUrlDetail("user");
  const [detailUserId, setDetailUserId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; label: string } | null>(null);

  // 权限（导航与按钮按权限点收敛，服务端为最终权威）
  const { can: canAdmin, role } = useAdminPermissions();
  const isOwnerActor = role === "owner";
  const canExportUsers = canAdmin("users:export");
  const canWriteUsers = canAdmin("users:write");
  const canDeleteUsers = canAdmin("users:delete");
  const canRevealPhone = canAdmin("users:sensitive:read");
  const canReadAdvisorOverview = canAdmin("advisor:users:read");
  const canReadAdvisorReport = canAdmin("advisor:report:read");

  const openDetail = (id: string) => {
    setDetailUserId(id);
    setDetailOpen(true);
    openUserUrl(id);
  };

  const closeDetailDrawer = () => {
    setDetailOpen(false);
    closeUserUrl();
  };

  const requestDeleteUser = (id: string, label: string) => {
    setDeleteTarget({ id, label });
  };

  /** 详情分区切换同步 URL（支持刷新/分享恢复） */
  const updateDetailTabParam = (tab: DetailTab) => {
    const params = new URLSearchParams(searchParams.toString());
    if (tab === "overview") params.delete("tab");
    else params.set("tab", tab);
    const query = params.toString();
    router.replace(`${pathname}${query ? `?${query}` : ""}`, { scroll: false });
  };

  const takeLatestUsers = useLatestRequest();
  const fetchUsers = useCallback(async () => {
    const isLatest = takeLatestUsers();
    setLoading(true);
    try {
      const data = await apiGet<{ users: UserItem[]; pagination: typeof pagination }>(
        "/api/admin/users",
        {
          page,
          pageSize,
          search,
          status: status || undefined,
          level: level || undefined,
        }
      );
      // 丢弃过期响应：快速切换分页/筛选时只接受最新一次请求
      if (!isLatest()) return;
      setLoadError("");
      setUsers(data.users);
      setPagination(data.pagination);
    } catch (err) {
      if (!isLatest()) return;
      // 会话过期统一回登录页，而不是停留在“列表加载失败”
      if (err instanceof ApiError && err.status === 401) {
        router.push("/admin-login?reauth=1");
        return;
      }
      setLoadError(err instanceof Error ? err.message : "列表加载失败，请重试");
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [page, pageSize, search, status, level, router, takeLatestUsers]);

  useEffect(() => {
    deferInEffect(fetchUsers);
  }, [fetchUsers]);
  const updateParams = (newParams: Record<string, string | null>) => {
    const params = new URLSearchParams(searchParams.toString());
    Object.entries(newParams).forEach(([k, v]) => {
      if (v) params.set(k, v);
      else params.delete(k);
    });
    if (!newParams.page) params.set("page", "1");
    router.push(`/admin/users?${params.toString()}`);
  };

  // URL 中 page 越界（如从分享链接进入）时收敛到最后一页
  useEffect(() => {
    if (pagination.totalPages > 0 && page > pagination.totalPages) {
      updateParams({ page: String(pagination.totalPages) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pagination.totalPages]);
  const handleSelectAll = (checked: boolean) => {
    userSelection.toggleAll(users, checked);
  };

  const isAllSelected = userSelection.isAllSelected(users);
  const isSelectionIndeterminate = userSelection.isIndeterminate(users);

  const confirmBatchChange = async () => {
    if (!batchTarget || selectedIds.size === 0 || batchReason.trim().length < 2) return;
    if (!isOwnerActor) {
      toast.error("批量修改用户状态需要 owner 审批，请到详情页逐条提交申请");
      return;
    }
    const { status: targetStatus } = batchTarget;
    setBatchLoading(true);
    try {
      const result = await runWithStepUp(() =>
        apiPost<{ updated: number; failed?: { id: string; message: string }[] }>(
          "/api/admin/users",
          {
            ids: Array.from(selectedIds),
            status: targetStatus,
            reason: batchReason.trim(),
          }
        )
      );
      if (result === null) return;
      if (result.failed && result.failed.length > 0) {
        toast.warning(
          `已更新 ${result.updated} 个用户，${result.failed.length} 个失败，请查看列表后重试`
        );
      } else {
        toast.success(
          `已将选中的 ${selectedCount} 个用户设置为「${getStatusLabel("userStatus", targetStatus)}」`
        );
      }
      setBatchTarget(null);
      userSelection.clear();
      await fetchUsers();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量操作失败");
    } finally {
      setBatchLoading(false);
    }
  };

  const startExport = async (groups: UserExportGroup[]) => {
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (status) params.set("status", status);
    if (level) params.set("level", level);
    params.set("include", groups.join(","));
    const qs = params.toString();
    setExporting(true);
    try {
      const preflight = await runWithStepUp(() =>
        apiGet("/api/admin/users/export", {
          check: "1",
          search: search || undefined,
          status: status || undefined,
          level: level || undefined,
          include: groups.join(","),
        })
      );
      if (preflight === null) return;

      setExportOpen(false);
      const downloaded = await runWithStepUp(() =>
        downloadFromUrl(`/api/admin/users/export?${qs}`, "users-export.zip")
      );
      if (downloaded === null) return;
      toast.success("已开始生成导出文件，请保持页面打开");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "导出失败，请稍后重试");
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => {
    if (!userParam) {
      // 浏览器前进/后退或外部清空 URL 时同步关闭抽屉
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDetailOpen(false);
      return;
    }
    if (detailOpen && detailUserId === userParam) return;
    setDetailUserId(userParam);
    setDetailOpen(true);
    // 仅在 URL 参数变化时同步；详情打开状态变化不应重新触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userParam]);

  const handleUserDeleted = (id: string) => {
    if (detailUserId === id) closeDetailDrawer();
    // 删除的是本页最后一条时回退一页，避免停留在空页
    if (users.length === 1 && page > 1) {
      updateParams({ page: String(page - 1) });
    } else {
      void fetchUsers();
    }
  };
  const userColumns: Column<UserItem>[] = [];
  if (canWriteUsers && isOwnerActor) {
    userColumns.push({
      key: "select",
      title: (
        <TableCheckbox
          checked={isAllSelected}
          ref={(el) => {
            if (el) el.indeterminate = isSelectionIndeterminate;
          }}
          onChange={(event) => handleSelectAll(event.target.checked)}
          label="全选"
        />
      ),
      width: "48px",
      render: (_, user) => (
        <TableCheckbox
          checked={selectedIds.has(user.id)}
          onChange={() => userSelection.toggle(user)}
          label={`选择 ${user.nickname || user.phone || user.id}`}
        />
      ),
    });
  }
  userColumns.push(
    {
      key: "nickname",
      title: "用户",
      width: "220px",
      render: (_, user) => (
        <div className="flex items-center gap-3">
          <UserAvatar src={user.avatar} name={user.nickname} size="sm" />
          <span className="truncate">{user.nickname || "未设置"}</span>
        </div>
      ),
    },
    {
      key: "phone",
      title: "手机号",
      width: "150px",
      render: (_, user) => user.phone || "-",
    },
    {
      key: "membershipLevel",
      title: "会员等级",
      width: "120px",
      render: (_, user) =>
        user.membershipLevel && MEMBERSHIP_LEVELS.has(user.membershipLevel) ? (
          <StatusBadge domain="membershipLevel" status={user.membershipLevel} />
        ) : (
          <span className="text-ink-muted">—</span>
        ),
    },
    {
      key: "status",
      title: "状态",
      width: "100px",
      render: (_, user) => <StatusBadge domain="userStatus" status={user.status} />,
    },
    {
      key: "createdAt",
      title: "注册时间",
      width: "130px",
      render: (_, user) => (
        <span className="text-ink-muted">
          {new Date(user.createdAt).toLocaleDateString("zh-CN")}
        </span>
      ),
    },
    {
      key: "actions",
      title: "操作",
      width: "100px",
      align: "right",
      render: (_, user) => (
        <div className="flex justify-end gap-1">
          <Button
            variant="ghost"
            size="sm"
            aria-label={`查看 ${user.nickname || user.phone || "用户"} 详情`}
            onClick={() => openDetail(user.id)}
          >
            <Eye className="h-4 w-4" />
          </Button>
          {canDeleteUsers && isOwnerActor && user.status !== "DELETED" && (
            <Button
              variant="ghost"
              size="sm"
              className="text-status-danger-fg hover:bg-status-danger-soft hover:text-status-danger-fg"
              aria-label={`删除 ${user.nickname || user.phone || "用户"}`}
              onClick={() => requestDeleteUser(user.id, user.nickname || user.phone || user.id)}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      ),
    }
  );

  const renderUserMobileCard = (user: UserItem) => (
    <div>
      <div className="flex items-start gap-3">
        {canWriteUsers && isOwnerActor && (
          <label className="-ml-2 flex h-11 w-9 flex-shrink-0 items-center justify-center">
            <TableCheckbox
              checked={selectedIds.has(user.id)}
              onChange={() => userSelection.toggle(user)}
              label={`选择 ${user.nickname || user.phone || user.id}`}
            />
          </label>
        )}
        <UserAvatar src={user.avatar} name={user.nickname} size="md" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-ink">{user.nickname || "未设置"}</p>
          <p className="truncate text-xs text-ink-muted">{user.phone || "未绑定手机号"}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <StatusBadge domain="userStatus" status={user.status} />
            {user.membershipLevel && MEMBERSHIP_LEVELS.has(user.membershipLevel) && (
              <StatusBadge domain="membershipLevel" status={user.membershipLevel} />
            )}
          </div>
        </div>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-line pt-2">
        <span className="text-xs text-ink-muted">
          注册于 {new Date(user.createdAt).toLocaleDateString("zh-CN")}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            aria-label={`查看 ${user.nickname || user.phone || "用户"} 详情`}
            onClick={() => openDetail(user.id)}
          >
            <Eye className="h-4 w-4" />
          </Button>
          {canDeleteUsers && isOwnerActor && user.status !== "DELETED" && (
            <Button
              variant="ghost"
              size="sm"
              className="text-status-danger-fg hover:bg-status-danger-soft hover:text-status-danger-fg"
              aria-label={`删除 ${user.nickname || user.phone || "用户"}`}
              onClick={() => requestDeleteUser(user.id, user.nickname || user.phone || user.id)}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
  return (
    <PageStack>
      <PageHeader
        title="用户管理"
        description={
          pagination.total > 0
            ? `管理注册用户 · 共 ${pagination.total.toLocaleString("zh-CN")} 位用户`
            : "管理注册用户"
        }
        actions={
          <>
            {canExportUsers && (
              <Button
                variant="outline"
                size="sm"
                leftIcon={<Download className="h-4 w-4" />}
                onClick={() => setExportOpen(true)}
                loading={exporting}
              >
                {exporting ? "预检中..." : "导出用户数据"}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              leftIcon={<RefreshCw className="h-4 w-4" />}
              onClick={fetchUsers}
            >
              刷新
            </Button>
          </>
        }
      />

      {/* 工具栏：搜索 + 筛选保持同一行，避免筛选器堆叠产生大片空白 */}
      <PanelCard padding="sm">
        <div className="flex flex-col gap-3 md:flex-row md:items-center">
          <AdminSearchInput
            value={search}
            onCommit={(next) => updateParams({ search: next || null })}
            ariaLabel="搜索用户"
            placeholder="搜索用户 ID/完整手机号/昵称..."
            className="md:max-w-sm md:flex-1"
          />

          <div className="flex w-full flex-col gap-2 sm:flex-row md:w-auto md:items-center">
            <div className="w-full sm:w-36">
              <Select
                options={[
                  { value: "", label: "全部状态" },
                  ...USER_STATUSES.map((value) => ({
                    value,
                    label: getStatusLabel("userStatus", value),
                  })),
                ]}
                value={status}
                onChange={(e) => updateParams({ status: e.target.value })}
                aria-label="按用户状态筛选"
              />
            </div>
            <div className="w-full sm:w-36">
              <Select
                options={[
                  { value: "", label: "全部等级" },
                  { value: "REGULAR", label: getStatusLabel("membershipLevel", "REGULAR") },
                  { value: "SILVER", label: getStatusLabel("membershipLevel", "SILVER") },
                  { value: "GOLD", label: getStatusLabel("membershipLevel", "GOLD") },
                  { value: "DIAMOND", label: getStatusLabel("membershipLevel", "DIAMOND") },
                ]}
                value={level}
                onChange={(e) => updateParams({ level: e.target.value })}
                aria-label="按会员等级筛选"
              />
            </div>
          </div>
        </div>
      </PanelCard>

      {/* 批量操作独立一行，避免勾选后把筛选器挤到第二行 */}
      {canWriteUsers && isOwnerActor && selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-control border border-line bg-surface-subtle px-3 py-2.5">
          <span className="mr-1 text-sm font-medium text-ink">已选 {selectedCount} 项</span>
          <Button
            size="sm"
            variant="outline"
            leftIcon={<CheckCircle className="h-4 w-4" />}
            onClick={() => setBatchTarget({ status: "ACTIVE" })}
          >
            恢复正常
          </Button>
          <Button
            size="sm"
            variant="warning-outline"
            leftIcon={<Lock className="h-4 w-4" />}
            onClick={() => setBatchTarget({ status: "SUSPENDED" })}
          >
            冻结
          </Button>
          <Button
            size="sm"
            variant="danger"
            leftIcon={<Ban className="h-4 w-4" />}
            onClick={() => setBatchTarget({ status: "BANNED" })}
          >
            封禁
          </Button>
          <Button size="sm" variant="ghost" className="ml-auto" onClick={userSelection.clear}>
            取消选择
          </Button>
        </div>
      )}

      <DataTable
        columns={userColumns}
        data={users}
        loading={loading}
        error={loadError}
        onRetry={fetchUsers}
        rowKey="id"
        stickyFirstColumn
        tableLayout="fixed"
        minWidth="900px"
        emptyText="暂无用户"
        ariaLabel="用户列表"
        onRowClick={(user) => openDetail(user.id)}
        pagination={{
          page: pagination.page,
          pageSize: pagination.pageSize,
          total: pagination.total,
          onChange: (nextPage) => updateParams({ page: String(nextPage) }),
          onPageSizeChange: (size) => updateParams({ pageSize: String(size), page: "1" }),
        }}
        mobileCard={renderUserMobileCard}
      />


      <UserDetailDrawer
        open={detailOpen && !!detailUserId}
        userId={detailUserId}
        initialTab={isDetailTab(tabParam) ? tabParam : "overview"}
        onTabChange={updateDetailTabParam}
        onClose={closeDetailDrawer}
        onChanged={() => void fetchUsers()}
        onDeleted={handleUserDeleted}
      />
      {/* 批量状态变更确认 */}
      <ConfirmDialog
        open={!!batchTarget}
        onClose={() => {
          setBatchTarget(null);
          setBatchReason("");
        }}
        onConfirm={confirmBatchChange}
        title="批量修改用户状态"
        type={batchTarget?.status === "BANNED" ? "danger" : "warning"}
        description={
          batchTarget
            ? `确定要将选中的 ${selectedCount} 个用户状态设置为「${getStatusLabel("userStatus", batchTarget.status)}」吗？${userStatusDescriptions[batchTarget.status]}`
            : ""
        }
        confirmText={`确认${batchTarget ? getStatusLabel("userStatus", batchTarget.status) : ""}`}
        confirmDisabled={batchReason.trim().length < 2}
        loading={batchLoading}
      >
        <Input
          label="变更原因 / 工单号（必填）"
          value={batchReason}
          maxLength={200}
          onChange={(event) => setBatchReason(event.target.value)}
        />
      </ConfirmDialog>
      <UserExportDialog
        open={exportOpen}
        total={pagination.total}
        canReadSensitive={canRevealPhone}
        canReadAdvisor={canReadAdvisorOverview}
        canReadAdvisorReport={canReadAdvisorReport}
        loading={exporting}
        onClose={() => setExportOpen(false)}
        onConfirm={startExport}
      />

      <UserDeleteDialog
        target={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={handleUserDeleted}
      />

      {totpModal}
    </PageStack>
  );
}

export default function AdminUsersPage() {
  return (
    <RequirePermission permission="users:read">
      <AdminUsersContent />
    </RequirePermission>
  );
}
