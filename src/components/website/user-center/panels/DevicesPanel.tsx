"use client";

/**
 * 设备管理面板（共享）
 * 登录设备列表 + 强制下线（撤销对应会话，服务端不允许撤销当前设备）
 *
 * 抽取自原 /account 页面的设备管理 Tab，弹窗等外壳共用。
 * 取数统一走 fetchWithAuth：写操作自动附带 CSRF Token，401 自动刷新重试；
 * 刷新最终失败（UnauthorizedError）时静默交给 AuthContext 的登录态管理处理。
 */
import { useCallback, useEffect, useState } from "react";
import { Loader2, MonitorSmartphone } from "lucide-react";
import { useToast } from "@/components/ui/Toast";
import { fetchWithAuth, UnauthorizedError } from "@/lib/fetch-with-auth";
import { deferInEffect } from "@/hooks/deferInEffect";
import { PanelShell } from "../PanelShell";

interface Device {
  id: string;
  deviceName: string;
  ipAddress: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt?: string;
  /** 是否为当前设备（服务端按 refresh token 哈希比对） */
  isCurrent?: boolean;
}

interface DevicesPanelProps {
  /** 内嵌于安全中心时使用：隐藏内置标题、去掉顶部留白（滚动/内边距由外层接管） */
  embedded?: boolean;
}

export function DevicesPanel({ embedded }: DevicesPanelProps) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [loggingOutId, setLoggingOutId] = useState<string | null>(null);
  const { success: showSuccess, error: showError } = useToast();

  const fetchDevices = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const res = await fetchWithAuth("/api/user/devices");
      const data = await res.json();
      if (data.success) {
        setDevices(data.data);
      } else {
        setLoadError(true);
      }
    } catch (e) {
      if (e instanceof UnauthorizedError) return;
      setLoadError(true);
      showError("加载设备列表失败");
    } finally {
      setLoading(false);
    }
  }, [showError]);

  useEffect(() => {
    deferInEffect(fetchDevices);
  }, [fetchDevices]);

  /** 强制下线指定设备（撤销对应会话，不允许撤销当前设备） */
  const handleForceLogout = async (deviceId: string) => {
    if (loggingOutId) return;
    if (!window.confirm("确定要强制下线该设备吗？")) return;
    setLoggingOutId(deviceId);
    try {
      const res = await fetchWithAuth(`/api/user/devices/${deviceId}`, { method: "DELETE" });
      const data = await res.json();
      if (data.success) {
        setDevices((prev) => prev.filter((d) => d.id !== deviceId));
        showSuccess("已将该设备强制下线");
      } else {
        showError(data.error?.message || "强制下线失败");
      }
    } catch (e) {
      if (e instanceof UnauthorizedError) return;
      showError("网络错误");
    } finally {
      setLoggingOutId(null);
    }
  };

  return (
    <PanelShell title="设备管理" embedded={embedded} testId="panel-devices">
      <p className="mb-4 text-sm text-stone-400">管理登录设备，可强制下线可疑设备。</p>
      {loading ? (
        <div className="flex justify-center py-10">
          <Loader2 className="h-5 w-5 animate-spin text-stone-300" />
        </div>
      ) : loadError ? (
        <div className="py-10 text-center text-sm text-stone-400">
          <p>加载设备列表失败，请稍后重试</p>
          <button
            type="button"
            onClick={() => void fetchDevices()}
            className="mt-3 rounded-full border border-stone-300 px-4 py-1.5 text-xs text-stone-600 hover:bg-white/60"
          >
            重试
          </button>
        </div>
      ) : devices.length === 0 ? (
        <p className="py-10 text-center text-sm text-stone-400">暂无设备记录</p>
      ) : (
        <div className="space-y-3">
          {devices.map((d) => (
            <div
              key={d.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-stone-200/60 bg-white/40 p-4"
            >
              <div className="flex min-w-0 items-center gap-3">
                <MonitorSmartphone className="h-5 w-5 shrink-0 text-stone-400" strokeWidth={1.5} />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-stone-800">
                    {d.deviceName}
                    {d.isCurrent && (
                      <span className="ml-2 rounded-full bg-emerald-50 px-2 py-0.5 align-middle text-[10px] font-normal text-emerald-600">
                        当前设备
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-stone-400">
                    IP: {d.ipAddress} · 登录时间：{new Date(d.createdAt).toLocaleString()}
                  </p>
                </div>
              </div>
              {d.isCurrent ? (
                <span className="shrink-0 text-xs text-stone-300">本机</span>
              ) : (
                <button
                  onClick={() => handleForceLogout(d.id)}
                  disabled={loggingOutId === d.id}
                  className="shrink-0 rounded-full border border-red-200 px-4 py-1.5 text-xs text-red-500 transition-colors hover:bg-red-50 disabled:opacity-50"
                >
                  {loggingOutId === d.id ? "下线中..." : "强制下线"}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </PanelShell>
  );
}
