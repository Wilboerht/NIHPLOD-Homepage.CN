"use client";

import { useState, useEffect, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Image from "next/image";
import {
  Shield,
  ShieldCheck,
  AlertTriangle,
  Copy,
  Check,
  Eye,
  EyeOff,
  RefreshCw,
  KeyRound,
  ChevronDown,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Checkbox } from "@/components/ui/Checkbox";
import { Spinner } from "@/components/ui/Spinner";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { Dropdown } from "@/components/ui/Dropdown";
import { FormSection } from "@/components/admin/FormSection";
import { CollapsiblePanel } from "@/components/admin/CollapsiblePanel";
import { ErrorState, InlineError } from "@/components/admin/ErrorState";
import { Alert, PageStack } from "@/components/admin";
import { PanelCard } from "@/components/admin/PanelCard";
import { TotpRebindModal } from "@/components/admin/TotpRebindModal";
import { PasswordRulesChecklist } from "@/components/ui/PasswordRulesChecklist";
import { useToast } from "@/components/ui/Toast";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { AdminTooltip as Tooltip } from "@/components/admin/AdminTooltip";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { apiGet, apiPost, apiPut, ApiError } from "@/lib/api-client";
import { validatePasswordStrength } from "@/lib/password";
import { PageHeader } from "@/components/admin/PageHeader";
import { formatDateTimeNumeric } from "@/lib/format";
import { cn } from "@/lib/utils";

interface TOTPSetupData {
  qrCode: string;
  secret: string;
  backupCodes: string[];
}

interface TOTPStatusData {
  totpEnabled: boolean;
  totpEnabledAt: string | null;
  backupCodesRemaining: number;
  rebindPending?: boolean;
  rebindId?: string | null;
  rebindExpiresAt?: string | null;
}

const PAGE_TITLE = "管理员安全中心";
const PAGE_DESCRIPTION = "使用 TOTP 验证器保护管理员账号；启用后登录和高风险操作都需要动态验证码。";

export default function TOTPSettingsPage() {
  const toast = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { can } = useAdminPermissions();
  const canReadAudit = can("audit:read");
  const rawReturnTo = searchParams.get("return_to") || "";
  // 只允许回到主站管理员 SSO 授权端点，避免开放重定向
  const returnTo = rawReturnTo.startsWith("/admin/sso/authorize") ? rawReturnTo : "";
  const [totpEnabled, setTotpEnabled] = useState(false);
  const [totpEnabledAt, setTotpEnabledAt] = useState<string | null>(null);
  const [backupCodesRemaining, setBackupCodesRemaining] = useState(0);
  const [rebindPending, setRebindPending] = useState(false);
  const [rebindId, setRebindId] = useState<string | null>(null);
  const [rebindExpiresAt, setRebindExpiresAt] = useState<string | null>(null);
  const [showRebind, setShowRebind] = useState(false);
  const [cancelingRebind, setCancelingRebind] = useState(false);
  const [loading, setLoading] = useState(true);
  const [statusError, setStatusError] = useState(false);
  const [statusReloadKey, setStatusReloadKey] = useState(0);
  const [setupData, setSetupData] = useState<TOTPSetupData | null>(null);
  const [setupPassword, setSetupPassword] = useState("");
  const [verifyCode, setVerifyCode] = useState("");
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [processing, setProcessing] = useState(false);
  const [showDisableConfirm, setShowDisableConfirm] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [showTotpSecret, setShowTotpSecret] = useState(false);
  const [backupSaved, setBackupSaved] = useState(false);
  // 重新生成备用码弹窗
  const [showRegenerate, setShowRegenerate] = useState(false);
  const [regenPassword, setRegenPassword] = useState("");
  const [regenCode, setRegenCode] = useState("");
  const [regenCodes, setRegenCodes] = useState<string[] | null>(null);
  const [regenSaved, setRegenSaved] = useState(false);

  // 管理员自助改密
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordTotpCode, setPasswordTotpCode] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [setupPasswordError, setSetupPasswordError] = useState("");
  const [verifyCodeError, setVerifyCodeError] = useState("");
  const [verifyBackupError, setVerifyBackupError] = useState("");
  const [disablePasswordError, setDisablePasswordError] = useState("");
  const [disableCodeError, setDisableCodeError] = useState("");
  const [regenPasswordError, setRegenPasswordError] = useState("");
  const [regenCodeError, setRegenCodeError] = useState("");
  const backupCodesLow = totpEnabled && backupCodesRemaining <= 2;
  const backupCodesEmpty = totpEnabled && backupCodesRemaining === 0;

  useEffect(() => {
    const fetchStatus = async () => {
      setStatusError(false);
      try {
        const data = await apiGet<TOTPStatusData>("/api/admin/totp/status");
        setTotpEnabled(data.totpEnabled);
        setTotpEnabledAt(data.totpEnabledAt);
        setBackupCodesRemaining(data.backupCodesRemaining);
        setRebindPending(Boolean(data.rebindPending));
        setRebindId(data.rebindId ?? null);
        setRebindExpiresAt(data.rebindExpiresAt ?? null);
      } catch {
        setStatusError(true);
        toast.error("获取二次验证状态失败");
      } finally {
        setLoading(false);
      }
    };

    fetchStatus();
  }, [toast, statusReloadKey]);

  const startSetup = async () => {
    // 幂等守卫：连按 Enter 不能重复创建密钥（后一次会覆盖前一次，导致二维码与库内不一致）
    if (processing) return;
    if (!setupPassword) {
      setSetupPasswordError("请输入当前密码以验证身份");
      return;
    }
    setSetupPasswordError("");
    setProcessing(true);
    try {
      const data = await apiPost<TOTPSetupData>("/api/admin/totp/setup", {
        password: setupPassword,
      });
      setSetupData(data);
      setSetupPassword("");
      setSetupPasswordError("");
      setVerifyCode("");
      setBackupSaved(false);
      setShowTotpSecret(false);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "初始化失败");
    } finally {
      setProcessing(false);
    }
  };

  const verifySetup = async () => {
    if (!backupSaved) {
      setVerifyBackupError("请先确认已安全保存备用码");
      return;
    }
    if (verifyCode.length !== 6) {
      setVerifyCodeError("请输入 6 位验证码");
      return;
    }
    setVerifyBackupError("");
    setVerifyCodeError("");
    setProcessing(true);
    try {
      await apiPost("/api/admin/totp/verify-setup", { code: verifyCode });
      toast.success("二次验证已启用");
      setTotpEnabled(true);
      setTotpEnabledAt(new Date().toISOString());
      setBackupCodesRemaining(setupData?.backupCodes.length ?? 0);
      setSetupData(null);
      setVerifyCode("");
      setVerifyCodeError("");
      setVerifyBackupError("");
      setBackupSaved(false);
      setRebindPending(false);
      setRebindId(null);
      setRebindExpiresAt(null);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "验证失败");
    } finally {
      setProcessing(false);
    }
  };

  /** 校验输入后打开确认弹窗（关闭二次验证属高风险动作） */
  const requestDisable = () => {
    if (!disablePassword) {
      setDisablePasswordError("请输入密码");
      return;
    }
    if (disableCode.trim().length < 6) {
      setDisableCodeError("请输入 6 位动态验证码或备用码");
      return;
    }
    setDisablePasswordError("");
    setDisableCodeError("");
    setShowDisableConfirm(true);
  };

  const disableTOTP = async (): Promise<boolean> => {
    setProcessing(true);
    try {
      await apiPost("/api/admin/totp/disable", {
        password: disablePassword,
        totpCode: disableCode.trim(),
      });
      toast.success("二次验证已关闭");
      setTotpEnabled(false);
      setTotpEnabledAt(null);
      setBackupCodesRemaining(0);
      setRebindPending(false);
      setRebindId(null);
      setRebindExpiresAt(null);
      setDisablePassword("");
      setDisableCode("");
      setDisablePasswordError("");
      setDisableCodeError("");
      return true;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "关闭失败");
      return false;
    } finally {
      setProcessing(false);
    }
  };

  /** 打开重新生成备用码弹窗（重置表单状态） */
  const openRegenerate = () => {
    setRegenPassword("");
    setRegenCode("");
    setRegenCodes(null);
    setRegenSaved(false);
    setRegenPasswordError("");
    setRegenCodeError("");
    setShowRegenerate(true);
  };

  const closeRegenerate = () => {
    if (processing) return;
    setShowRegenerate(false);
    setRegenCodes(null);
    setRegenSaved(false);
    setRegenPasswordError("");
    setRegenCodeError("");
  };

  const cancelPendingRebind = async () => {
    if (!rebindId || cancelingRebind) return;
    setCancelingRebind(true);
    try {
      await apiPost("/api/admin/totp/rebind/cancel", { rebindId });
      setRebindPending(false);
      setRebindId(null);
      setRebindExpiresAt(null);
      setStatusReloadKey((key) => key + 1);
      toast.success("已取消更换验证器，当前验证器保持不变");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "取消失败，请稍后重试");
    } finally {
      setCancelingRebind(false);
    }
  };

  const regenerateBackupCodes = async () => {
    if (processing) return;
    if (!regenPassword) {
      setRegenPasswordError("请输入密码");
      return;
    }
    if (regenCode.trim().length < 6) {
      setRegenCodeError("请输入 6 位动态验证码或备用码");
      return;
    }
    setRegenPasswordError("");
    setRegenCodeError("");
    setProcessing(true);
    try {
      const data = await apiPost<{ backupCodes: string[] }>("/api/admin/totp/backup-codes", {
        password: regenPassword,
        totpCode: regenCode.trim(),
      });
      setRegenCodes(data.backupCodes);
      setBackupCodesRemaining(data.backupCodes.length);
      setRebindPending(false);
      setRebindId(null);
      setRebindExpiresAt(null);
      setRegenPassword("");
      setRegenCode("");
      toast.success("备用码已重新生成，旧备用码已失效");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "重新生成失败");
    } finally {
      setProcessing(false);
    }
  };

  const copyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      toast.error("复制失败");
    }
  };

  /** 管理员自助改密：成功后服务端会递增 tokenVersion 并清除当前 Cookie，强制重新登录 */
  const handleChangePassword = async (event: FormEvent) => {
    event.preventDefault();
    setPasswordError("");

    if (!currentPassword) {
      setPasswordError("请输入当前密码");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("两次输入的新密码不一致");
      return;
    }
    const strength = validatePasswordStrength(newPassword);
    if (!strength.valid) {
      setPasswordError(strength.message || "新密码不符合安全要求");
      return;
    }
    if (totpEnabled && passwordTotpCode.trim().length < 6) {
      setPasswordError("请输入当前验证器上的 6 位验证码或备用码");
      return;
    }

    setChangingPassword(true);
    try {
      await apiPut("/api/admin/me", {
        currentPassword,
        newPassword,
        ...(totpEnabled ? { totpCode: passwordTotpCode.trim() } : {}),
      });
      toast.success("密码已修改，请使用新密码重新登录");
      router.replace("/admin-login?passwordChanged=1&reauth=1");
      router.refresh();
    } catch (err) {
      setPasswordError(err instanceof ApiError ? err.message : "密码修改失败，请重试");
    } finally {
      setChangingPassword(false);
    }
  };

  if (loading) {
    return (
      <PageStack>
        <PageHeader title={PAGE_TITLE} description={PAGE_DESCRIPTION} />
        <div className="flex items-center justify-center py-12">
          <Spinner size="lg" label="加载中" />
        </div>
      </PageStack>
    );
  }

  if (statusError) {
    return (
      <PageStack>
        <PageHeader title={PAGE_TITLE} description={PAGE_DESCRIPTION} />
        <ErrorState
          title="加载二次验证状态失败"
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setLoading(true);
                setStatusReloadKey((key) => key + 1);
              }}
            >
              重试
            </Button>
          }
        />
      </PageStack>
    );
  }

  return (
    <PageStack>
      <PageHeader
        title={PAGE_TITLE}
        description={PAGE_DESCRIPTION}
        actions={
          canReadAudit ? (
            <Dropdown
              align="end"
              triggerAriaLabel="查看安全审计"
              menuAriaLabel="选择安全审计类型"
              trigger={
                <span className="inline-flex h-8 items-center gap-2 rounded-control border border-line-strong bg-surface px-3 text-sm font-medium text-ink/80 transition-colors hover:bg-surface-muted max-sm:min-h-11">
                  安全审计
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                </span>
              }
              items={[
                {
                  label: "TOTP 启用 / 关闭记录",
                  onClick: () => router.push("/admin/audit-logs?action=update_admin"),
                },
                {
                  label: "备用码重置记录",
                  onClick: () =>
                    router.push("/admin/audit-logs?action=admin_totp_backup_regenerate"),
                },
                {
                  label: "验证器更换记录",
                  onClick: () => router.push("/admin/audit-logs?action=admin_totp_rebind_verified"),
                },
              ]}
            />
          ) : undefined
        }
      />

      {returnTo && (
        <Alert
          tone="info"
          action={
            totpEnabled ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  window.location.href = returnTo;
                }}
              >
                返回测肤子站
              </Button>
            ) : undefined
          }
        >
          {totpEnabled
            ? "二次验证已开启，可以继续访问测肤子站后台。"
            : "测肤子站要求开启二次验证，开启后即可返回并继续登录。"}
        </Alert>
      )}

      {rebindPending && rebindId && !showRebind && (
        <Alert
          tone="warning"
          title="更换验证器未完成"
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => setShowRebind(true)}>
                重新开始
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void cancelPendingRebind()}
                disabled={cancelingRebind}
                loading={cancelingRebind}
              >
                取消更换
              </Button>
            </div>
          }
        >
          当前验证器和备用码仍然有效。
          {rebindExpiresAt
            ? ` 本次更换有效期至 ${formatDateTimeNumeric(rebindExpiresAt)}。`
            : " 请重新完成新验证器验证。"}
        </Alert>
      )}

      <PanelCard padding="none">
        <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5">
          <div className="flex items-start gap-3.5">
            <div
              className={cn(
                "flex h-11 w-11 shrink-0 items-center justify-center rounded-control",
                totpEnabled
                  ? "bg-status-success-soft text-status-success-fg"
                  : "bg-status-warning-soft text-status-warning-fg"
              )}
            >
              {totpEnabled ? <ShieldCheck className="h-5 w-5" /> : <Shield className="h-5 w-5" />}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-medium text-ink">二次验证</h2>
                <Badge variant={totpEnabled ? "success" : "warning"} size="sm">
                  {totpEnabled ? "已启用" : "未启用"}
                </Badge>
              </div>
              <p className="mt-1 text-sm text-ink-muted">
                {totpEnabled
                  ? "登录和高风险操作需要输入验证器生成的 6 位动态验证码。"
                  : "启用后，登录和高风险操作都需要动态验证码，可显著降低账号被盗风险。"}
              </p>
            </div>
          </div>
          {totpEnabled && (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                variant={backupCodesLow ? "primary" : "outline"}
                size="sm"
                onClick={openRegenerate}
                leftIcon={<RefreshCw className="h-4 w-4" />}
              >
                重新生成备用码
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowRebind(true)}
                leftIcon={<KeyRound className="h-4 w-4" />}
              >
                更换验证器
              </Button>
            </div>
          )}
        </div>

        {totpEnabled ? (
          <div className="grid grid-cols-2 gap-px border-t border-line bg-surface-active sm:grid-cols-3">
            <div className="bg-surface p-4">
              <p className="text-xs text-ink-muted">绑定时间</p>
              <p className="mt-1 text-sm font-medium text-ink">
                {totpEnabledAt ? formatDateTimeNumeric(totpEnabledAt) : "未记录"}
              </p>
              {!totpEnabledAt && (
                <p className="mt-0.5 text-xs text-ink-muted">历史启用时间未回填</p>
              )}
            </div>
            <div className="bg-surface p-4">
              <div className="flex flex-wrap items-center gap-1.5">
                <p className="text-xs text-ink-muted">剩余备用码</p>
                {backupCodesEmpty ? (
                  <Badge variant="danger" size="sm">
                    无备用码
                  </Badge>
                ) : backupCodesLow ? (
                  <Badge variant="warning" size="sm">
                    不足
                  </Badge>
                ) : null}
              </div>
              <p className="mt-1 text-sm font-medium text-ink">{backupCodesRemaining} 个</p>
              {backupCodesLow && (
                <p
                  className={cn(
                    "mt-0.5 text-xs",
                    backupCodesEmpty ? "text-status-danger-fg" : "text-status-warning-strong"
                  )}
                >
                  {backupCodesEmpty ? "建议立即重新生成" : "建议尽快补充备用码"}
                </p>
              )}
            </div>
            <div className="col-span-2 bg-surface p-4 sm:col-span-1">
              <p className="text-xs text-ink-muted">保护范围</p>
              <p className="mt-1 text-sm font-medium text-ink">登录 / SSO 授权 / 高风险操作</p>
            </div>
          </div>
        ) : (
          !setupData && (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void startSetup();
              }}
              className="border-t border-line p-4 sm:p-5"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <Input
                  label="当前密码"
                  required
                  type="password"
                  value={setupPassword}
                  error={setupPasswordError}
                  onChange={(e) => {
                    setSetupPassword(e.target.value);
                    if (setupPasswordError) setSetupPasswordError("");
                  }}
                  placeholder="请输入当前登录密码"
                  autoComplete="current-password"
                  hint="出于安全考虑，启用前需验证当前密码"
                  className="flex-1"
                />
                <Button type="submit" loading={processing} disabled={!setupPassword}>
                  启用二次验证
                </Button>
              </div>
            </form>
          )
        )}
      </PanelCard>

      {totpEnabled && backupCodesLow && (
        <Alert
          tone={backupCodesEmpty ? "danger" : "warning"}
          title={backupCodesEmpty ? "当前没有可用备用码" : "备用码即将用完"}
          action={
            <Button size="sm" variant="outline" onClick={openRegenerate}>
              重新生成备用码
            </Button>
          }
        >
          {backupCodesEmpty
            ? "验证器丢失或无法登录时，将没有备用码可用。建议立即重新生成并离线保存。"
            : `当前仅剩 ${backupCodesRemaining} 个备用码，建议立即重新生成并离线保存。`}
        </Alert>
      )}

      {setupData && (
        <FormSection title="绑定验证器" description="完成以下 3 步后，二次验证才会正式启用。">
          <Alert tone="warning" density="sm" className="mb-5">
            密钥和备用码仅显示一次，请妥善保存，不要通过聊天工具发送给他人。
          </Alert>

          <ol className="space-y-6">
            <li className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-xs font-medium text-brand-primary">
                1
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink">扫描二维码</p>
                <p className="mt-0.5 text-xs text-ink-muted">
                  使用 Google Authenticator、Microsoft Authenticator 等应用扫描。
                </p>
                <div className="mt-3 flex flex-col gap-4 sm:flex-row sm:items-start">
                  <div className="w-fit rounded-control border border-line bg-surface p-2">
                    <Image
                      src={setupData.qrCode}
                      alt="TOTP QR Code"
                      width={180}
                      height={180}
                      className="h-[180px] w-[180px]"
                    />
                  </div>
                  <div className="min-w-0 flex-1 space-y-2">
                    <p className="text-xs text-ink-muted">无法扫码时手动输入密钥</p>
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="max-w-full truncate rounded-control bg-surface-muted px-2.5 py-1.5 font-mono text-xs text-ink-secondary">
                        {showTotpSecret ? setupData.secret : "••••••••••••••••"}
                      </code>
                      <Tooltip content={showTotpSecret ? "隐藏密钥" : "显示密钥"} side="top">
                        <button
                          type="button"
                          onClick={() => setShowTotpSecret(!showTotpSecret)}
                          aria-label={showTotpSecret ? "隐藏密钥" : "显示密钥"}
                          className="inline-flex text-ink-muted hover:text-ink"
                        >
                          {showTotpSecret ? (
                            <EyeOff className="h-4 w-4" />
                          ) : (
                            <Eye className="h-4 w-4" />
                          )}
                        </button>
                      </Tooltip>
                      <Tooltip content="复制密钥" side="top">
                        <button
                          type="button"
                          onClick={() => copyToClipboard(setupData.secret, "secret")}
                          aria-label="复制密钥"
                          className="inline-flex text-ink-muted hover:text-ink"
                        >
                          {copied === "secret" ? (
                            <Check className="h-4 w-4 text-status-success-fg" />
                          ) : (
                            <Copy className="h-4 w-4" />
                          )}
                        </button>
                      </Tooltip>
                    </div>
                    <p className="text-xs text-ink-muted">
                      密钥属于敏感信息，请勿通过聊天工具发送。
                    </p>
                  </div>
                </div>
              </div>
            </li>

            <li className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-xs font-medium text-brand-primary">
                2
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-ink">保存备用码</p>
                    <p className="mt-0.5 text-xs text-ink-muted">
                      每个备用码只能使用一次，建议保存在密码管理器或离线位置。
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => copyToClipboard(setupData.backupCodes.join("\n"), "all-backup")}
                    leftIcon={
                      copied === "all-backup" ? (
                        <Check className="h-4 w-4 text-status-success-fg" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )
                    }
                  >
                    复制全部
                  </Button>
                </div>
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {setupData.backupCodes.map((code, index) => (
                    <button
                      key={index}
                      type="button"
                      onClick={() => copyToClipboard(code, `backup-${index}`)}
                      aria-label={`复制备用码 ${code}`}
                      className="flex cursor-pointer items-center justify-between rounded-control bg-surface-muted px-3 py-2 text-left font-mono text-xs text-ink-secondary transition-colors hover:bg-surface-hover"
                    >
                      <span>{code}</span>
                      {copied === `backup-${index}` ? (
                        <Check className="h-3 w-3 text-status-success-fg" />
                      ) : (
                        <Copy className="h-3 w-3 text-ink-muted" />
                      )}
                    </button>
                  ))}
                </div>
                <div className="mt-3 rounded-control border border-line px-3 py-2.5">
                  <Checkbox
                    checked={backupSaved}
                    onChange={(checked) => {
                      setBackupSaved(checked);
                      if (verifyBackupError) setVerifyBackupError("");
                    }}
                    label="我已安全保存以上备用码"
                  />
                </div>
                {verifyBackupError ? (
                  <p role="alert" className="mt-2 text-sm text-status-danger-fg">
                    {verifyBackupError}
                  </p>
                ) : null}
              </div>
            </li>

            <li className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-primary/10 text-xs font-medium text-brand-primary">
                3
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-ink">输入验证码完成绑定</p>
                <p className="mt-0.5 text-xs text-ink-muted">输入验证器当前显示的 6 位数字。</p>
                <form
                  noValidate
                  onSubmit={(e) => {
                    e.preventDefault();
                    void verifySetup();
                  }}
                  className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end"
                >
                  <Input
                    label="6 位验证码"
                    inputMode="numeric"
                    maxLength={6}
                    value={verifyCode}
                    error={verifyCodeError}
                    onChange={(e) => {
                      setVerifyCode(e.target.value.replace(/\D/g, ""));
                      if (verifyCodeError) setVerifyCodeError("");
                    }}
                    placeholder="000000"
                    autoComplete="one-time-code"
                    className="flex-1 font-mono"
                  />
                  <Button
                    type="submit"
                    loading={processing}
                    disabled={verifyCode.length !== 6 || !backupSaved}
                  >
                    确认启用
                  </Button>
                </form>
              </div>
            </li>
          </ol>
        </FormSection>
      )}

      {totpEnabled && (
        <CollapsiblePanel
          title={
            <span className="flex items-center gap-2 text-status-danger-strong">
              <AlertTriangle className="h-4 w-4" />
              关闭二次验证
            </span>
          }
          summary="高风险操作，需要当前密码和动态验证码"
          className="border-status-danger-line"
        >
          <p className="text-sm text-ink-muted">
            关闭后登录不再需要动态验证码，账号安全性将降低。建议仅在更换验证器或无法继续使用时操作。
          </p>
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              requestDisable();
            }}
            className="mt-4 grid gap-3 sm:grid-cols-2"
          >
            <Input
              label="当前密码"
              type="password"
              value={disablePassword}
              error={disablePasswordError}
              onChange={(e) => {
                setDisablePassword(e.target.value);
                if (disablePasswordError) setDisablePasswordError("");
              }}
              placeholder="请输入当前密码"
              autoComplete="current-password"
            />
            <Input
              label="动态验证码 / 备用码"
              value={disableCode}
              error={disableCodeError}
              onChange={(e) => {
                setDisableCode(e.target.value);
                if (disableCodeError) setDisableCodeError("");
              }}
              placeholder="6 位验证码或备用码"
              autoComplete="one-time-code"
              className="font-mono"
            />
            <div className="sm:col-span-2">
              <Button
                type="submit"
                variant="danger"
                loading={processing}
                disabled={!disablePassword || disableCode.trim().length < 6}
              >
                关闭二次验证
              </Button>
            </div>
          </form>
        </CollapsiblePanel>
      )}

      <CollapsiblePanel
        title={
          <span className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-ink-muted" />
            账号密码
          </span>
        }
        summary="修改登录密码；保存后全部会话失效，需要重新登录"
      >
        <p className="text-sm text-ink-muted">
          修改成功后当前账号的全部会话会失效，需要使用新密码重新登录。
        </p>
        <form noValidate onSubmit={handleChangePassword} className="mt-4 max-w-sm space-y-3">
          <Input
            label="当前密码"
            required
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            placeholder="请输入当前登录密码"
            autoComplete="current-password"
          />
          <Input
            label="新密码"
            required
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="请输入新密码"
            autoComplete="new-password"
          />
          <PasswordRulesChecklist password={newPassword} />
          <Input
            label="确认新密码"
            required
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="请再次输入新密码"
            autoComplete="new-password"
          />
          {totpEnabled && (
            <Input
              label="动态验证码 / 备用码"
              required
              value={passwordTotpCode}
              onChange={(e) => setPasswordTotpCode(e.target.value.trim())}
              placeholder="6 位验证码或备用码"
              autoComplete="one-time-code"
              hint="改密属于敏感操作，需要二次验证"
              className="font-mono"
            />
          )}
          {passwordError && <InlineError message={passwordError} />}
          <Button
            type="submit"
            loading={changingPassword}
            disabled={!currentPassword || !newPassword || !confirmPassword}
          >
            修改密码
          </Button>
        </form>
      </CollapsiblePanel>

      {/* 重新生成备用码（一次性密钥弹窗：展示期间禁止遮罩/Esc/X 关闭） */}
      <Modal
        open={showRegenerate}
        onClose={closeRegenerate}
        title="重新生成备用码"
        size="lg"
        closeOnBackdrop={false}
        closeOnEscape={!regenCodes}
        showCloseButton={!regenCodes}
        footer={
          regenCodes ? (
            <div className="flex justify-end">
              <Button disabled={!regenSaved} onClick={closeRegenerate}>
                关闭
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap justify-end gap-3">
              <Button variant="outline" onClick={closeRegenerate} disabled={processing}>
                取消
              </Button>
              <Button
                onClick={() => void regenerateBackupCodes()}
                loading={processing}
                disabled={!regenPassword || regenCode.trim().length < 6}
              >
                确认重新生成
              </Button>
            </div>
          )
        }
      >
        {regenCodes ? (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-status-warning-fg">
              <AlertTriangle className="h-5 w-5" />
              <span className="font-medium">新备用码仅显示一次，旧备用码已失效</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {regenCodes.map((code, index) => (
                <button
                  key={index}
                  type="button"
                  onClick={() => copyToClipboard(code, `regen-${index}`)}
                  aria-label={`复制备用码 ${code}`}
                  className="flex cursor-pointer items-center justify-between rounded-control bg-surface-muted px-3 py-2 text-left font-mono text-xs text-ink-secondary hover:bg-surface-hover"
                >
                  <span>{code}</span>
                  {copied === `regen-${index}` ? (
                    <Check className="h-3 w-3 text-status-success-fg" />
                  ) : (
                    <Copy className="h-3 w-3 text-ink-muted" />
                  )}
                </button>
              ))}
            </div>
            <Alert tone="warning">
              <Checkbox
                checked={regenSaved}
                onChange={setRegenSaved}
                label="我已安全保存以上备用码"
                description="备用码仅显示一次，关闭后无法再次查看。未完成保存前请勿关闭。"
              />
            </Alert>
          </div>
        ) : (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void regenerateBackupCodes();
            }}
            className="space-y-3"
          >
            <Input
              label="当前密码"
              required
              type="password"
              value={regenPassword}
              error={regenPasswordError}
              onChange={(e) => {
                setRegenPassword(e.target.value);
                if (regenPasswordError) setRegenPasswordError("");
              }}
              placeholder="请输入当前密码"
              autoComplete="current-password"
              data-autofocus
            />
            <Input
              label="动态验证码 / 备用码"
              required
              value={regenCode}
              error={regenCodeError}
              onChange={(e) => {
                setRegenCode(e.target.value);
                if (regenCodeError) setRegenCodeError("");
              }}
              placeholder="6 位验证码或备用码"
              autoComplete="one-time-code"
              className="font-mono"
              hint="重新生成后旧备用码立即失效，请谨慎操作"
            />
          </form>
        )}
      </Modal>

      {/* 关闭二次验证确认 */}
      <ConfirmDialog
        open={showDisableConfirm}
        onClose={() => setShowDisableConfirm(false)}
        onConfirm={async () => {
          const ok = await disableTOTP();
          if (ok) setShowDisableConfirm(false);
        }}
        title="关闭二次验证"
        description="关闭后登录不再需要动态验证码，账号安全性将降低。确定要关闭吗？"
        type="danger"
        confirmText="确认关闭"
        loading={processing}
      />

      {showRebind && (
        <TotpRebindModal
          open
          onClose={() => setShowRebind(false)}
          onStatusChanged={() => setStatusReloadKey((key) => key + 1)}
        />
      )}
    </PageStack>
  );
}
