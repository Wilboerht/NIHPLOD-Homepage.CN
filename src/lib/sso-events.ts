/**
 * SSO 审计事件元数据（客户端安全）
 *
 * 供统计页、审计页与服务端白名单共用，避免多处文案/枚举漂移。
 */
import type { BadgeVariant } from "@/components/ui/Badge";

export type SsoEventType =
  | "authorize"
  | "token"
  | "introspect"
  | "userinfo"
  | "backchannel_logout"
  | "profile_webhook"
  | "logout"
  | "consent"
  | "status_change";

export const SSO_EVENT_LABELS: Record<SsoEventType, string> = {
  authorize: "授权请求",
  token: "令牌签发",
  introspect: "令牌校验",
  userinfo: "用户信息",
  backchannel_logout: "Backchannel 登出",
  profile_webhook: "资料变更推送",
  logout: "登出",
  consent: "授权确认/撤销",
  status_change: "状态变更",
};

export const SSO_EVENT_TYPES = Object.keys(SSO_EVENT_LABELS) as SsoEventType[];

export const SSO_EVENT_OPTIONS = [
  { value: "", label: "全部事件" },
  ...SSO_EVENT_TYPES.map((value) => ({ value, label: SSO_EVENT_LABELS[value] })),
];

const SSO_EVENT_BADGE_VARIANTS: Record<SsoEventType, BadgeVariant> = {
  authorize: "primary",
  token: "success",
  introspect: "secondary",
  userinfo: "secondary",
  consent: "danger",
  status_change: "warning",
  logout: "outline",
  backchannel_logout: "outline",
  profile_webhook: "outline",
};

/** 图表/紧凑列表用短标签，避免 Y 轴分类名换行 */
const SSO_EVENT_SHORT_LABELS: Record<SsoEventType, string> = {
  authorize: "授权请求",
  token: "令牌签发",
  introspect: "令牌校验",
  userinfo: "用户信息",
  backchannel_logout: "回登通知",
  profile_webhook: "资料推送",
  logout: "登出",
  consent: "授权确认",
  status_change: "状态变更",
};

export function formatSsoEvent(event: string): string {
  return SSO_EVENT_LABELS[event as SsoEventType] ?? event;
}

export function formatSsoEventShort(event: string): string {
  return SSO_EVENT_SHORT_LABELS[event as SsoEventType] ?? formatSsoEvent(event);
}

export function getSsoEventBadgeVariant(event: string): BadgeVariant {
  return SSO_EVENT_BADGE_VARIANTS[event as SsoEventType] ?? "secondary";
}
