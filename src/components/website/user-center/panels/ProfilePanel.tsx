"use client";

/**
 * 个人信息面板
 * 支持头像上传和昵称编辑 - 品牌风格版
 */
import { useState, useRef, useEffect, useCallback } from "react";
import {
  Camera,
  Loader2,
  ChevronRight,
  ChevronDown,
  Lock,
  MapPin,
  Pencil,
  Plus,
  Trash2,
  LogOut,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/components/ui/Toast";
import { apiPut, apiPost, apiGet, apiPatch, apiDelete } from "@/lib/api-client";
import { fetchWithAuth, UnauthorizedError } from "@/lib/fetch-with-auth";
import { SecurityPanel } from "./SecurityPanel";
import { PanelShell } from "../PanelShell";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { LogoutConfirmDialog } from "@/components/ui/LogoutConfirmDialog";
import { AvatarImage } from "@/components/ui/AvatarImage";
import { deferInEffect } from "@/hooks/deferInEffect";
import { SMS_CODE_REQUEST_ACCEPTED_MESSAGE } from "@/types/auth";

const phoneInputClass =
  "w-full rounded-xl border border-stone-200 bg-white/60 px-4 py-3 text-base text-stone-800 outline-none transition-colors placeholder:text-stone-300 focus:border-stone-400 md:text-sm";

export function ProfilePanel() {
  const { user, refreshUser, logout } = useAuth();
  const { success: showSuccess, error: showError } = useToast();
  const [editingField, setEditingField] = useState<"nickname" | "birthday" | "gender" | null>(null);
  const [nickname, setNickname] = useState(user?.nickname || "");
  const [birthday, setBirthday] = useState(user?.birthday?.slice(0, 10) || "");
  const [gender, setGender] = useState<"male" | "female" | null>(user?.gender ?? null);
  const [saving, setSaving] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState("");
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 收货地址簿状态
  interface AddressItem {
    id: string;
    recipient: string;
    phone: string;
    region: string;
    detail: string;
    isDefault: boolean;
  }
  const [addresses, setAddresses] = useState<AddressItem[]>([]);
  const [addressesLoading, setAddressesLoading] = useState(true);
  const [addressesError, setAddressesError] = useState(false);
  const [showAddressSection, setShowAddressSection] = useState(false);
  const [showAddressForm, setShowAddressForm] = useState(false);
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [addrRecipient, setAddrRecipient] = useState("");
  const [addrPhone, setAddrPhone] = useState("");
  const [addrRegion, setAddrRegion] = useState("");
  const [addrDetail, setAddrDetail] = useState("");
  const [addrDefault, setAddrDefault] = useState(false);
  const [addressSaving, setAddressSaving] = useState(false);
  const [deletingAddressId, setDeletingAddressId] = useState<string | null>(null);
  // 移动端退出登录二次确认（分层退出：默认仅当前设备，勾选后全局退出）
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);

  // 换绑手机号表单状态
  const [showPhoneForm, setShowPhoneForm] = useState(false);
  const [newPhone, setNewPhone] = useState("");
  const [currentCode, setCurrentCode] = useState("");
  const [newCode, setNewCode] = useState("");
  const [phoneSending, setPhoneSending] = useState<"current" | "new" | null>(null);
  const [phoneSaving, setPhoneSaving] = useState(false);
  // 换绑手机号：当前号码与新号码各自独立倒计时（互不阻塞）
  const [phoneCountdowns, setPhoneCountdowns] = useState<{ current: number; new: number }>({
    current: 0,
    new: 0,
  });

  // 短信倒计时
  useEffect(() => {
    if (phoneCountdowns.current <= 0 && phoneCountdowns.new <= 0) return;
    const t = setTimeout(() => {
      setPhoneCountdowns((c) => ({
        current: Math.max(0, c.current - 1),
        new: Math.max(0, c.new - 1),
      }));
    }, 1000);
    return () => clearTimeout(t);
  }, [phoneCountdowns]);

  // 生日输入上限：今天（本地时区）
  const now = new Date();
  const maxBirthday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate()
  ).padStart(2, "0")}`;

  /** 单独保存昵称或生日（只提交当前字段） */
  const saveField = async (field: "nickname" | "birthday") => {
    setSaving(true);
    try {
      // 昵称允许清空：服务端约定空字符串即清除（PUT /api/user/profile 中 "" → null）
      const payload = field === "nickname" ? { nickname: nickname.trim() } : { birthday };
      await apiPut("/api/user/profile", payload);
      await refreshUser();
      setEditingField(null);
      showSuccess(field === "nickname" ? "昵称已更新" : "生日已更新");
    } catch (e) {
      console.error("保存失败:", e);
      const message = e instanceof Error ? e.message : "保存失败，请稍后重试";
      showError(message);
    } finally {
      setSaving(false);
    }
  };

  /** 性别：三态（男/女/保密，null=保密），点击即保存，无草稿态 */
  const saveGender = async (value: "male" | "female" | null) => {
    // 与当前值相同（如默认保密再点保密）：不重复提交，直接收起编辑态
    if (value === (user?.gender ?? null)) {
      setEditingField(null);
      return;
    }
    setGender(value);
    setSaving(true);
    try {
      await apiPut("/api/user/profile", { gender: value });
      await refreshUser();
      setEditingField(null);
      showSuccess("性别已更新");
    } catch (e) {
      // 失败回滚乐观更新，避免界面显示未落库的值
      setGender(user?.gender ?? null);
      const message = e instanceof Error ? e.message : "保存失败，请稍后重试";
      showError(message);
    } finally {
      setSaving(false);
    }
  };

  const cancelEdit = () => {
    setEditingField(null);
    setNickname(user?.nickname || "");
    setBirthday(user?.birthday?.slice(0, 10) || "");
    setGender(user?.gender ?? null);
  };

  /** 进入编辑态前从最新用户资料同步草稿，避免上次未保存的残留值串场 */
  const startEdit = (field: "nickname" | "birthday" | "gender") => {
    setNickname(user?.nickname || "");
    setBirthday(user?.birthday?.slice(0, 10) || "");
    setGender(user?.gender ?? null);
    setEditingField(field);
  };

  /** 加载收货地址列表 */
  const loadAddresses = useCallback(async () => {
    setAddressesError(false);
    try {
      const data = await apiGet<{ addresses: AddressItem[] }>("/api/user/addresses");
      setAddresses(data.addresses);
    } catch {
      setAddressesError(true);
    } finally {
      setAddressesLoading(false);
    }
  }, []);

  useEffect(() => {
    deferInEffect(loadAddresses);
  }, [loadAddresses]);

  /** 重置地址表单 */
  const resetAddressForm = () => {
    setEditingAddressId(null);
    setAddrRecipient("");
    setAddrPhone("");
    setAddrRegion("");
    setAddrDetail("");
    setAddrDefault(false);
  };

  /** 编辑已有地址 */
  const startEditAddress = (a: AddressItem) => {
    setEditingAddressId(a.id);
    setAddrRecipient(a.recipient);
    setAddrPhone(a.phone);
    setAddrRegion(a.region);
    setAddrDetail(a.detail);
    setAddrDefault(a.isDefault);
    setShowAddressForm(true);
  };

  /** 保存地址（新增/编辑） */
  const saveAddress = async () => {
    if (!addrRecipient.trim()) {
      showError("请填写收货人姓名");
      return;
    }
    if (!/^1[3-9]\d{9}$/.test(addrPhone)) {
      showError("请输入正确的手机号");
      return;
    }
    if (!addrRegion.trim()) {
      showError("请填写省市区");
      return;
    }
    if (!addrDetail.trim()) {
      showError("请填写详细地址");
      return;
    }
    setAddressSaving(true);
    try {
      const payload = {
        recipient: addrRecipient.trim(),
        phone: addrPhone,
        region: addrRegion.trim(),
        detail: addrDetail.trim(),
        isDefault: addrDefault,
      };
      if (editingAddressId) {
        await apiPatch(`/api/user/addresses/${editingAddressId}`, payload);
      } else {
        await apiPost("/api/user/addresses", payload);
      }
      await loadAddresses();
      setShowAddressForm(false);
      resetAddressForm();
      showSuccess(editingAddressId ? "地址已更新" : "地址已添加");
    } catch (e) {
      const message = e instanceof Error ? e.message : "保存失败，请稍后重试";
      showError(message);
    } finally {
      setAddressSaving(false);
    }
  };

  /** 删除地址 */
  const handleDeleteAddress = async () => {
    if (!deletingAddressId) return;
    const id = deletingAddressId;
    setDeletingAddressId(null);
    try {
      await apiDelete(`/api/user/addresses/${id}`);
      await loadAddresses();
      if (editingAddressId === id) {
        setShowAddressForm(false);
        resetAddressForm();
      }
      showSuccess("地址已删除");
    } catch (e) {
      const message = e instanceof Error ? e.message : "删除失败，请稍后重试";
      showError(message);
    }
  };

  /** 发送换绑验证码：target=current 发到当前手机（验证身份），target=new 发到新手机 */
  const sendPhoneCode = async (target: "current" | "new") => {
    if (phoneCountdowns[target] > 0) return;
    if (target === "current" && isPlaceholderPhone) return;
    if (target === "new" && !/^1[3-9]\d{9}$/.test(newPhone)) {
      showError("请输入正确的新手机号");
      return;
    }
    setPhoneSending(target);
    try {
      const res = await fetchWithAuth("/api/user/phone/send-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target === "new" ? { target, newPhone } : { target }),
      });
      const data = await res.json();
      if (data.success) {
        setPhoneCountdowns((c) => ({ ...c, [target]: 60 }));
        showSuccess(data.data?.message || SMS_CODE_REQUEST_ACCEPTED_MESSAGE);
      } else {
        showError(data.error?.message || "验证码发送失败");
      }
    } catch (e) {
      if (e instanceof UnauthorizedError) return;
      showError("网络错误");
    } finally {
      setPhoneSending(null);
    }
  };

  /** 确认换绑：核销验证码后更新手机号 */
  const handlePhoneChange = async () => {
    if (!/^1[3-9]\d{9}$/.test(newPhone)) {
      showError("请输入正确的新手机号");
      return;
    }
    if (!isPlaceholderPhone && !/^\d{6}$/.test(currentCode)) {
      showError("请输入 6 位数字验证码");
      return;
    }
    if (!/^\d{6}$/.test(newCode)) {
      showError("请输入 6 位数字验证码");
      return;
    }
    setPhoneSaving(true);
    try {
      const res = await fetchWithAuth("/api/user/phone", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          isPlaceholderPhone ? { newPhone, newCode } : { newPhone, currentCode, newCode }
        ),
      });
      const data = await res.json();
      if (data.success) {
        setNewPhone("");
        setCurrentCode("");
        setNewCode("");
        setShowPhoneForm(false);
        await refreshUser();
        showSuccess("手机号已更新，其他设备已退出登录");
      } else {
        showError(data.error?.message || "换绑失败");
      }
    } catch (e) {
      if (e instanceof UnauthorizedError) return;
      showError("网络错误");
    } finally {
      setPhoneSaving(false);
    }
  };

  const handleResetAvatar = async () => {
    setAvatarError("");
    setUploadingAvatar(true);
    try {
      await apiPut("/api/user/profile", { avatar: "" });
      await refreshUser();
      showSuccess("已恢复默认头像");
    } catch (err) {
      const message = err instanceof Error ? err.message : "恢复默认头像失败，请稍后重试";
      setAvatarError(message);
      showError(message);
    } finally {
      setUploadingAvatar(false);
    }
  };

  /**
   * 头像上传：浏览器端先压缩（>1MB 时），再走服务端统一处理
   * （/api/user/profile → sharp 512px WebP），减少移动端上传流量与等待时间。
   */
  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // 重置 input 值，允许重复选同一文件
    e.target.value = "";

    if (file.size > 5 * 1024 * 1024) {
      setAvatarError("图片大小不能超过 5MB");
      return;
    }

    setAvatarError("");
    setUploadingAvatar(true);

    try {
      let uploadFile: File | Blob = file;
      if (file.size > 1024 * 1024) {
        try {
          const { default: imageCompression } = await import("browser-image-compression");
          uploadFile = await imageCompression(file, {
            maxSizeMB: 0.5,
            maxWidthOrHeight: 1024,
            useWebWorker: true,
            initialQuality: 0.8,
          });
        } catch (compressError) {
          // 压缩失败不阻断上传，服务端仍会做最终压缩
          console.warn("头像压缩失败，回退原图上传:", compressError);
        }
      }

      const formData = new FormData();
      formData.append("file", uploadFile);

      await apiPost("/api/user/profile", formData);

      // 更新成功后刷新用户信息
      await refreshUser();
      showSuccess("头像已更新");
    } catch (err) {
      console.error("头像上传失败:", err);
      const message = err instanceof Error ? err.message : "上传失败，请稍后重试";
      setAvatarError(message);
      showError(message);
    } finally {
      setUploadingAvatar(false);
    }
  };

  if (!user) return null;

  // 微信占位手机号（wx_ 前缀）账号：无可用短信通道，换绑仅需新手机验证
  const isPlaceholderPhone = !user.phone || !/^1[3-9]\d{9}$/.test(user.phone);

  return (
    <>
      <PanelShell title="个人信息">
        {/* 头像区域 */}
        <div className="mb-5 flex items-center gap-4 md:mb-10 md:gap-6">
          {/* 可点击上传头像 */}
          <div className="group relative">
            <div className="relative flex h-16 w-16 items-center justify-center overflow-hidden rounded-full border border-stone-200 bg-brand-cream/20 transition-all group-hover:border-stone-300 md:h-20 md:w-20">
              {/* 未自定义头像或外链不可渲染时使用默认头像 */}
              <AvatarImage
                src={user.avatar}
                alt={user.nickname || "用户头像"}
                className="h-full w-full transition-all"
              />
            </div>

            {/* 上传遮罩 */}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadingAvatar}
              aria-label="更换头像"
              aria-busy={uploadingAvatar}
              className="absolute inset-0 flex cursor-pointer items-center justify-center rounded-full bg-black/0 transition-all disabled:cursor-wait group-hover:bg-black/30"
            >
              {uploadingAvatar ? (
                <Loader2 className="h-6 w-6 animate-spin text-white" />
              ) : (
                <Camera className="h-6 w-6 text-white opacity-0 transition-opacity group-hover:opacity-100" />
              )}
            </button>

            {/* 隐藏的文件输入 */}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handleAvatarChange}
              className="hidden"
            />
          </div>

          <div>
            <p className="text-sm font-medium text-stone-800">
              {user.nickname || `用户${user.phone?.slice(-4)}`}
            </p>
            <div className="mt-1 flex items-center gap-3">
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadingAvatar}
                className="text-xs text-stone-400 transition-colors hover:text-stone-800"
              >
                {uploadingAvatar ? "处理中..." : "点击更换头像"}
              </button>
              {user.avatar && (
                <button
                  onClick={() => void handleResetAvatar()}
                  disabled={uploadingAvatar}
                  className="text-xs text-stone-400 transition-colors hover:text-stone-800"
                >
                  恢复默认
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 头像上传错误提示 */}
        {avatarError && (
          <p role="alert" className="mb-6 border-l-2 border-red-200 pl-3 text-xs text-stone-500">
            {avatarError}
          </p>
        )}

        {/* 信息卡片 - 移动端采用上下堆叠，PC 采用左右对齐 */}
        <div className="flex flex-col gap-1">
          {/* 昵称 */}
          <div className="group -mx-6 flex items-center justify-between rounded-2xl px-6 py-4 transition-all hover:bg-white/40">
            <div className="mr-4 flex min-w-0 flex-1 items-center gap-3 md:gap-6">
              <div className="w-[4.5rem] shrink-0 md:w-20">
                <p className="text-[13px] text-stone-400 md:text-sm md:font-light">昵称</p>
              </div>
              <div className="flex w-full min-w-0 flex-1 items-center gap-2">
                {editingField === "nickname" ? (
                  <input
                    type="text"
                    value={nickname}
                    maxLength={20}
                    onChange={(e) => setNickname(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") saveField("nickname");
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        cancelEdit();
                      }
                    }}
                    className="w-full border-b border-stone-400 bg-transparent py-1 text-base font-medium text-stone-800 outline-none transition-colors placeholder:text-stone-300 md:w-56"
                    autoFocus
                  />
                ) : (
                  <p className="truncate text-[15px] font-medium text-stone-800 md:text-sm">
                    {user.nickname || "未设置"}
                  </p>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {editingField === "nickname" ? (
                <div className="flex gap-3">
                  <button
                    onClick={cancelEdit}
                    className="text-xs font-light text-stone-500 transition-colors hover:text-stone-800 active:opacity-60"
                  >
                    取消
                  </button>
                  <button
                    onClick={() => saveField("nickname")}
                    disabled={saving}
                    className="text-xs font-medium text-stone-800 transition-colors hover:text-stone-500 disabled:opacity-50"
                  >
                    保存
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => startEdit("nickname")}
                  className="group -my-2 flex items-center gap-1.5 py-2 text-xs font-light text-stone-500 transition-colors hover:text-stone-800 active:opacity-60"
                >
                  <span className="opacity-100 md:opacity-0 md:group-hover:opacity-100">修改</span>
                  <ChevronRight className="h-3.5 w-3.5 text-stone-300 md:hidden" />
                </button>
              )}
            </div>
          </div>

          <div className="h-px w-full bg-stone-100 opacity-40 md:hidden" />

          {/* 性别：男/女/保密三态，未设置（null）默认保密；会员身份属性（运营/个性化用），测肤问卷据此预填减少一步 */}
          <div className="group -mx-6 rounded-2xl px-6 transition-all hover:bg-white/40">
            <div className="flex items-center justify-between py-4">
              <div className="mr-4 flex min-w-0 flex-1 items-center gap-3 md:gap-6">
                <div className="w-[4.5rem] shrink-0 md:w-20">
                  <p className="text-[13px] text-stone-400 md:text-sm md:font-light">性别</p>
                </div>
                <div className="flex w-full min-w-0 flex-1 items-center gap-2">
                  <p className="truncate text-[15px] font-medium text-stone-800 md:text-sm">
                    {user.gender === "male" ? "男" : user.gender === "female" ? "女" : "保密"}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  onClick={() => startEdit("gender")}
                  aria-expanded={editingField === "gender"}
                  className="group -my-2 flex items-center gap-1.5 py-2 text-xs font-light text-stone-500 transition-colors hover:text-stone-800 active:opacity-60"
                >
                  <span className="opacity-100 md:opacity-0 md:group-hover:opacity-100">修改</span>
                  <ChevronRight
                    className={`h-3.5 w-3.5 text-stone-300 transition-transform duration-200 md:hidden ${
                      editingField === "gender" ? "rotate-90" : ""
                    }`}
                  />
                </button>
              </div>
            </div>

            {editingField === "gender" && (
              <div className="max-w-md border-t border-stone-200/60 pb-6 pt-5">
                <p className="mb-3 text-xs text-stone-400">
                  用于会员服务与个性化推荐；设置后测肤问卷无需再重复选择。可随时修改或设为保密。
                </p>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      { value: "male", label: "男" },
                      { value: "female", label: "女" },
                      { value: null, label: "保密" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      disabled={saving}
                      onClick={() => void saveGender(opt.value)}
                      className={`rounded-full border px-5 py-2 text-sm transition-colors disabled:opacity-50 ${
                        gender === opt.value
                          ? "border-brand-primary bg-brand-primary text-white"
                          : "border-stone-200 text-stone-600 hover:border-stone-300 hover:text-stone-800"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={cancelEdit}
                    disabled={saving}
                    className="rounded-full px-3 py-2 text-xs font-light text-stone-500 transition-colors hover:text-stone-800 disabled:opacity-50"
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="h-px w-full bg-stone-100 opacity-40 md:hidden" />

          {/* 生日 */}
          <div className="group -mx-6 flex items-center justify-between rounded-2xl px-6 py-4 transition-all hover:bg-white/40">
            <div className="mr-4 flex min-w-0 flex-1 items-center gap-3 md:gap-6">
              <div className="w-[4.5rem] shrink-0 md:w-20">
                <p className="text-[13px] text-stone-400 md:text-sm md:font-light">生日</p>
              </div>
              <div className="flex w-full min-w-0 flex-1 items-center gap-2">
                {editingField === "birthday" ? (
                  <input
                    type="date"
                    value={birthday}
                    max={maxBirthday}
                    onChange={(e) => setBirthday(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        cancelEdit();
                      }
                    }}
                    className="w-full border-b border-stone-400 bg-transparent py-1 text-base font-medium text-stone-800 outline-none transition-colors md:w-56"
                  />
                ) : (
                  <p className="truncate text-[15px] font-medium text-stone-800 md:text-sm">
                    {user.birthday ? user.birthday.slice(0, 10) : "未设置"}
                  </p>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {editingField === "birthday" ? (
                <div className="flex gap-3">
                  <button
                    onClick={cancelEdit}
                    className="text-xs font-light text-stone-500 transition-colors hover:text-stone-800 active:opacity-60"
                  >
                    取消
                  </button>
                  <button
                    onClick={() => saveField("birthday")}
                    disabled={saving}
                    className="text-xs font-medium text-stone-800 transition-colors hover:text-stone-500 disabled:opacity-50"
                  >
                    保存
                  </button>
                </div>
              ) : user.birthday && user.birthdayLocked !== false ? (
                <span className="flex items-center gap-1.5 text-xs font-light text-stone-400">
                  <Lock className="h-3.5 w-3.5" />
                  已锁定
                </span>
              ) : (
                <button
                  onClick={() => startEdit("birthday")}
                  className="group -my-2 flex items-center gap-1.5 py-2 text-xs font-light text-stone-500 transition-colors hover:text-stone-800 active:opacity-60"
                >
                  <span className="opacity-100 md:opacity-0 md:group-hover:opacity-100">
                    {user.birthday ? "修改" : "设置"}
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 text-stone-300 md:hidden" />
                </button>
              )}
            </div>
          </div>

          <div className="h-px w-full bg-stone-100 opacity-40 md:hidden" />

          {/* 绑定手机号 - 换绑需双向短信验证 */}
          <div className="group -mx-6 rounded-2xl px-6 transition-all hover:bg-white/40">
            <div className="flex items-center justify-between py-4">
              <div className="flex items-center gap-3 md:gap-6">
                <div className="w-[4.5rem] shrink-0 md:w-20">
                  <p className="text-[13px] text-stone-400 md:text-sm md:font-light">绑定手机号</p>
                </div>
                <div>
                  <p className="text-[15px] font-medium text-stone-800 md:text-sm">
                    {isPlaceholderPhone
                      ? "未绑定"
                      : `${user.phone?.slice(0, 3)}****${user.phone?.slice(-4)}`}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowPhoneForm((v) => !v)}
                aria-expanded={showPhoneForm}
                className="flex items-center gap-1.5 text-xs font-light text-stone-500 transition-colors hover:text-stone-800 active:opacity-60"
              >
                <span className="opacity-100 md:opacity-0 md:group-hover:opacity-100">修改</span>
                <ChevronRight
                  className={`h-3.5 w-3.5 text-stone-300 transition-transform duration-200 md:hidden ${
                    showPhoneForm ? "rotate-90" : ""
                  }`}
                />
              </button>
            </div>

            {/* 换绑表单 */}
            {showPhoneForm && (
              <div className="max-w-md space-y-4 border-t border-stone-200/60 pb-6 pt-5">
                <h3 className="text-sm font-medium text-stone-700">换绑手机号</h3>
                <p className="text-xs text-stone-400">
                  {isPlaceholderPhone
                    ? "当前账号未绑定手机号，验证新手机号后即可完成换绑。"
                    : "为保障账户安全，需验证当前手机号和新手机号各一次。"}
                </p>
                <div>
                  <label htmlFor="new-phone" className="mb-1 block text-xs text-stone-400">
                    新手机号
                  </label>
                  <input
                    id="new-phone"
                    type="text"
                    inputMode="numeric"
                    maxLength={11}
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value.replace(/\D/g, ""))}
                    placeholder="输入新手机号"
                    className={phoneInputClass}
                  />
                </div>
                {!isPlaceholderPhone && (
                  <div>
                    <label htmlFor="current-code" className="mb-1 block text-xs text-stone-400">
                      当前手机验证码
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="current-code"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={currentCode}
                        onChange={(e) => setCurrentCode(e.target.value.replace(/\D/g, ""))}
                        placeholder="6位验证码"
                        className={phoneInputClass}
                      />
                      <button
                        onClick={() => sendPhoneCode("current")}
                        disabled={phoneCountdowns.current > 0 || phoneSending === "current"}
                        className="shrink-0 rounded-xl border border-stone-200 px-4 py-2.5 text-sm text-stone-600 transition-colors hover:bg-white/60 active:opacity-70 disabled:opacity-50"
                      >
                        {phoneCountdowns.current > 0
                          ? `${phoneCountdowns.current}s 后重发`
                          : "发送验证码"}
                      </button>
                    </div>
                  </div>
                )}
                <div>
                  <label htmlFor="new-code" className="mb-1 block text-xs text-stone-400">
                    新手机验证码
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="new-code"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={newCode}
                      onChange={(e) => setNewCode(e.target.value.replace(/\D/g, ""))}
                      placeholder="6位验证码"
                      className={phoneInputClass}
                    />
                    <button
                      onClick={() => sendPhoneCode("new")}
                      disabled={phoneCountdowns.new > 0 || phoneSending === "new"}
                      className="shrink-0 rounded-xl border border-stone-200 px-4 py-2.5 text-sm text-stone-600 transition-colors hover:bg-white/60 active:opacity-70 disabled:opacity-50"
                    >
                      {phoneCountdowns.new > 0 ? `${phoneCountdowns.new}s 后重发` : "发送验证码"}
                    </button>
                  </div>
                </div>
                <div className="flex gap-3 pt-1">
                  <button
                    onClick={handlePhoneChange}
                    disabled={phoneSaving}
                    className="rounded-full bg-brand-primary px-6 py-2.5 text-sm text-white transition-colors hover:bg-[#0d3b5c] active:opacity-80 disabled:opacity-50"
                  >
                    {phoneSaving ? "换绑中..." : "确认换绑"}
                  </button>
                  <button
                    onClick={() => setShowPhoneForm(false)}
                    disabled={phoneSaving}
                    className="rounded-full border border-stone-200 px-6 py-2.5 text-sm text-stone-600 transition-colors hover:bg-white/60 disabled:opacity-50"
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="h-px w-full bg-stone-100 opacity-40 md:hidden" />

          {/* 密码（原安全设置入口，合并至个人信息） */}
          <div className="-mx-6 rounded-2xl px-6 transition-all hover:bg-white/40">
            <button
              type="button"
              onClick={() => setShowPasswordForm((v) => !v)}
              aria-expanded={showPasswordForm}
              className="flex w-full items-center justify-between py-4"
            >
              <div className="flex items-center gap-3 md:gap-6">
                <div className="w-[4.5rem] shrink-0 md:w-20">
                  <p className="text-left text-[13px] text-stone-400 md:text-sm md:font-light">
                    密码
                  </p>
                </div>
                <div>
                  <p className="text-[15px] font-medium text-stone-800 md:text-sm">
                    {user.hasPassword ? "已设置" : "未设置"}
                  </p>
                </div>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-stone-400 transition-transform duration-200 ${
                  showPasswordForm ? "rotate-180" : ""
                }`}
              />
            </button>
            {showPasswordForm && (
              <div className="border-t border-stone-200/60 pb-6 pt-5">
                <SecurityPanel initialMode={user.hasPassword ? "change" : "set"} />
              </div>
            )}
          </div>

          <div className="h-px w-full bg-stone-100 opacity-40 md:hidden" />

          {/* 收货地址（积分兑礼礼品寄送用；收起时仅显示设置状态） */}
          <div className="group -mx-6 rounded-2xl px-6 transition-all hover:bg-white/40">
            <div
              className="flex w-full cursor-pointer items-center justify-between py-4"
              onClick={() => {
                if (showAddressSection) {
                  setShowAddressSection(false);
                  setShowAddressForm(false);
                  resetAddressForm();
                } else {
                  setShowAddressSection(true);
                  setShowAddressForm(false);
                }
              }}
            >
              <div className="flex items-center gap-3 md:gap-6">
                <div className="w-[4.5rem] shrink-0 md:w-20">
                  <p className="text-left text-[13px] text-stone-400 md:text-sm md:font-light">
                    收货地址
                  </p>
                </div>
                <div>
                  <p className="text-[15px] font-medium text-stone-800 md:text-sm">
                    {addressesLoading
                      ? "加载中..."
                      : addressesError
                        ? "加载失败"
                        : addresses.length > 0
                          ? "已设置"
                          : "未设置"}
                  </p>
                </div>
              </div>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-stone-400 transition-transform duration-200 ${
                  showAddressSection ? "rotate-180" : ""
                }`}
              />
            </div>

            {showAddressSection && (
              <div className="max-w-md border-t border-stone-200/60 pb-6 pt-5">
                {/* 地址列表 */}
                {addressesLoading ? (
                  <div className="flex items-center gap-1.5 text-xs text-stone-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> 地址加载中...
                  </div>
                ) : addressesError ? (
                  <div className="text-sm text-stone-500">
                    地址加载失败，请稍后重试。
                    <button
                      type="button"
                      onClick={() => void loadAddresses()}
                      className="ml-2 text-brand-primary underline"
                    >
                      重新加载
                    </button>
                  </div>
                ) : addresses.length === 0 ? (
                  <p className="text-sm text-stone-400">暂无收货地址，积分兑礼寄送前请先添加</p>
                ) : (
                  <div className="space-y-3">
                    {addresses.map((a) => (
                      <div
                        key={a.id}
                        className="flex items-start justify-between gap-3 rounded-xl border border-stone-200/60 bg-white/40 p-4"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-stone-800">
                            {a.recipient}
                            <span className="ml-2 text-xs font-normal text-stone-400">
                              {a.phone}
                            </span>
                            {a.isDefault && (
                              <span className="ml-2 rounded-full bg-brand-primary/10 px-2 py-0.5 text-[11px] text-brand-primary">
                                默认
                              </span>
                            )}
                          </p>
                          <p className="mt-1 text-xs leading-relaxed text-stone-500">
                            {a.region} {a.detail}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                          <button
                            type="button"
                            onClick={() => startEditAddress(a)}
                            className="flex items-center gap-1 text-xs text-stone-500 transition-colors hover:text-stone-800"
                          >
                            <Pencil className="h-3 w-3" />
                            编辑
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingAddressId(a.id)}
                            className="flex items-center gap-1 text-xs text-stone-400 transition-colors hover:text-red-500"
                          >
                            <Trash2 className="h-3 w-3" />
                            删除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* 新增地址入口 / 表单 */}
                {!showAddressForm && !editingAddressId && (
                  <button
                    type="button"
                    onClick={() => {
                      resetAddressForm();
                      setShowAddressForm(true);
                    }}
                    className="mt-3 inline-flex items-center gap-1 rounded-full border border-stone-200 px-3 py-1.5 text-xs text-stone-600 transition-colors hover:border-stone-300 hover:text-stone-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新增地址
                  </button>
                )}

                {showAddressForm && (
                  <div className="mt-4 space-y-4">
                    <div className="flex items-center gap-2">
                      <MapPin className="h-4 w-4 text-brand-primary" />
                      <h3 className="text-sm font-medium text-stone-700">
                        {editingAddressId ? "编辑收货地址" : "新增收货地址"}
                      </h3>
                    </div>
                    <p className="text-xs text-stone-400">
                      地址仅用于积分兑礼礼品寄送，不会用于其他用途；可随时修改或删除。
                    </p>
                    <div>
                      <label htmlFor="addr-recipient" className="mb-1 block text-xs text-stone-500">
                        收货人 <span className="text-brand-primary">*</span>
                      </label>
                      <input
                        id="addr-recipient"
                        type="text"
                        maxLength={20}
                        value={addrRecipient}
                        onChange={(e) => setAddrRecipient(e.target.value)}
                        placeholder="收货人姓名"
                        className={phoneInputClass}
                      />
                    </div>
                    <div>
                      <label htmlFor="addr-phone" className="mb-1 block text-xs text-stone-500">
                        手机号 <span className="text-brand-primary">*</span>
                      </label>
                      <input
                        id="addr-phone"
                        type="text"
                        inputMode="numeric"
                        maxLength={11}
                        value={addrPhone}
                        onChange={(e) => setAddrPhone(e.target.value.replace(/\D/g, ""))}
                        placeholder="收货手机号"
                        className={phoneInputClass}
                      />
                    </div>
                    <div>
                      <label htmlFor="addr-region" className="mb-1 block text-xs text-stone-500">
                        省市区 <span className="text-brand-primary">*</span>
                      </label>
                      <input
                        id="addr-region"
                        type="text"
                        maxLength={50}
                        value={addrRegion}
                        onChange={(e) => setAddrRegion(e.target.value)}
                        placeholder="如：上海市 浦东新区"
                        className={phoneInputClass}
                      />
                    </div>
                    <div>
                      <label htmlFor="addr-detail" className="mb-1 block text-xs text-stone-500">
                        详细地址 <span className="text-brand-primary">*</span>
                      </label>
                      <input
                        id="addr-detail"
                        type="text"
                        maxLength={120}
                        value={addrDetail}
                        onChange={(e) => setAddrDetail(e.target.value)}
                        placeholder="街道、门牌号等"
                        className={phoneInputClass}
                      />
                    </div>
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-stone-600">
                      <input
                        type="checkbox"
                        checked={addrDefault}
                        onChange={(e) => setAddrDefault(e.target.checked)}
                        className="h-3.5 w-3.5 accent-brand-primary"
                      />
                      设为默认地址
                    </label>
                    <div className="flex gap-3 pt-1">
                      <button
                        type="button"
                        onClick={saveAddress}
                        disabled={addressSaving}
                        className="rounded-full bg-brand-primary px-6 py-2.5 text-sm text-white transition-colors hover:bg-[#0d3b5c] active:opacity-80 disabled:opacity-50"
                      >
                        {addressSaving ? "保存中..." : "保存"}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAddressForm(false);
                          resetAddressForm();
                        }}
                        disabled={addressSaving}
                        className="rounded-full border border-stone-200 px-6 py-2.5 text-sm text-stone-600 transition-colors hover:bg-white/60 disabled:opacity-50"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        {/* 移动端退出登录：置于内容末尾随内容滚动（iOS/微信「设置底部」惯例；
            钉在屏幕底部既常驻占位又容易误触），点击后二次确认；桌面端在用户中心侧边栏 */}
        <div className="mt-8 md:hidden">
          <button
            type="button"
            onClick={() => setShowLogoutConfirm(true)}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-stone-200 bg-white/40 py-3 text-sm text-stone-500 transition-colors hover:bg-white/70 hover:text-stone-700 active:opacity-70"
          >
            <LogOut className="h-4 w-4" strokeWidth={1.5} />
            退出登录
          </button>
        </div>
      </PanelShell>
      {/* 移动端退出登录确认 */}
      <LogoutConfirmDialog
        open={showLogoutConfirm}
        onClose={() => setShowLogoutConfirm(false)}
        onConfirm={async (allDevices) => {
          setShowLogoutConfirm(false);
          await logout({ allDevices });
        }}
      />
      <ConfirmDialog
        open={!!deletingAddressId}
        onClose={() => setDeletingAddressId(null)}
        onConfirm={handleDeleteAddress}
        title="删除收货地址"
        description="确定删除该收货地址吗？删除后不可恢复。"
        confirmText="删除"
        type="danger"
      />
    </>
  );
}
