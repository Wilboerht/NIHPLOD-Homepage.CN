import { resolveAdminPermissions, resolveBaRole } from "@/lib/admin-permissions";

export interface BaCertificateAdmin {
  id: string;
  email: string;
  name: string;
  role: string;
  permissions?: string[] | null;
  permissionOverrides?: string[] | null;
}

export interface BaCertificateListItem {
  id: string;
  certNumber: string;
  status: string;
  displayStatus: string;
  companyName: string;
  shopName: string;
  scopeText: string;
  authorizer: string;
  phoneMasked: string | null;
  phone?: string | null;
  startDate: string;
  endDate: string;
  auditorName: string | null;
  createdAt: string;
  updatedAt: string;
  artifact: { pngReady: boolean; pdfReady: boolean };
  allowedActions: Record<string, boolean>;
}

export interface BaCertificateListData {
  items: BaCertificateListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface BaCertificateDetail {
  certificate: BaCertificateListItem;
  timeline: Array<{
    id: string;
    action: string;
    comment: string | null;
    reason: string | null;
    actorName: string | null;
    actorSource: string | null;
    createdAt: string;
  }>;
}

export interface BaCertificateMeta {
  channels: string[];
  defaultScopeText: string;
  companyFullName: string;
  templateVersion: string;
  statuses: string[];
}

export interface BaCertificateDraft {
  companyName: string;
  shopName: string;
  phone?: string;
  scopeText: string;
  duration?: string;
  startDate?: string;
  endDate?: string;
  sealImage?: string | null;
}

const CAPABILITY_BY_PERMISSION: Record<string, string> = {
  "ba:access": "ba.access",
  "ba:admin": "ba.admin",
  "ba:complaints:read": "ba.complaints.read",
  "ba:complaints:write": "ba.complaints.write",
  "ba:complaints:delete": "ba.complaints.delete",
  "ba:complaints:sensitive:read": "ba.complaints.sensitive",
  "ba:certificates:read": "ba.certificates.read",
  "ba:certificates:download": "ba.certificates.download",
  "ba:certificates:submit": "ba.certificates.submit",
  "ba:certificates:issue": "ba.certificates.issue",
  "ba:certificates:update": "ba.certificates.update",
  "ba:certificates:revoke": "ba.certificates.revoke",
  "ba:certificates:delete": "ba.certificates.delete",
  "ba:certificates:sensitive:read": "ba.certificates.sensitive",
};

export function baEffectivePermissions(admin: BaCertificateAdmin): string[] {
  if (admin.role === "owner") return resolveAdminPermissions("owner");
  return resolveAdminPermissions(
    admin.role,
    admin.permissionOverrides ?? admin.permissions ?? []
  );
}

export function baActorCapabilities(admin: BaCertificateAdmin): string[] {
  const capabilities = [...new Set(baEffectivePermissions(admin))]
    .map((permission) => CAPABILITY_BY_PERMISSION[permission])
    .filter((capability): capability is string => Boolean(capability));
  if (capabilities.includes("ba.certificates.download")) {
    capabilities.push("ba.certificates.read");
  }
  if (capabilities.includes("ba.admin")) {
    capabilities.push(
      "ba.access",
      "ba.complaints.read",
      "ba.complaints.write",
      "ba.complaints.delete",
      "ba.complaints.sensitive"
    );
  }
  return [...new Set(capabilities)];
}

export function baCertificateCapabilities(admin: BaCertificateAdmin): string[] {
  return baActorCapabilities(admin).filter((capability) =>
    capability.startsWith("ba.certificates.")
  );
}

/** BA 证书默认渠道（与 BA 子站 meta 保持一致，作为 meta 加载失败时的兜底）。 */
export const DEFAULT_BA_CERTIFICATE_CHANNELS = [
  "淘宝",
  "天猫",
  "京东",
  "小红书",
  "抖音",
  "微信",
  "线下门店",
  "其他",
] as const;

/** BA 证书默认授权范围模板（与 BA 子站 DEFAULT_SCOPE_TEXT 保持一致，仅作 meta 加载失败兜底）。 */
export const DEFAULT_BA_SCOPE_TEXT = `予以下渠道：

运营我司代理的品牌 NIHPLOD (旎柏)
全系列产品的 [合格经销资格]
负责该品牌产品在上述相关渠道的商务推广及售后服务`;

export interface BaScopeChannelSelection {
  selected: string[];
  custom: string;
}

/**
 * 解析授权范围第二行的渠道选择。
 * 与 BA 证书模板约定一致：第一行为「予以下渠道：」，第二行为渠道列表（`|` 分隔）。
 */
export function parseBaScopeChannelSelection(
  scopeText: string,
  channels: string[] = []
): BaScopeChannelSelection {
  const lines = scopeText.split("\n");
  if (lines.length < 2) return { selected: [], custom: "" };

  const items = lines[1]
    .split(/\s*[|/]\s*/)
    .map((item) => item.trim())
    .filter(Boolean);
  const presets = new Set(channels);
  const selected = channels.filter((channel) => items.includes(channel));
  const custom = items.find((item) => !presets.has(item)) ?? "";
  if (custom && !selected.includes("其他")) selected.push("其他");
  return { selected, custom };
}

/** 将渠道选择写回授权范围第二行。 */
export function applyBaScopeChannelSelection(
  scopeText: string,
  selected: string[],
  custom: string
): string {
  const lines = scopeText.split("\n");
  while (lines.length < 2) lines.push("");

  const items = selected.filter((channel) => channel !== "其他");
  if (selected.includes("其他")) {
    items.push(custom.trim() || "其他");
  }
  lines[1] = items.join(" | ");
  return lines.join("\n");
}

function extractBaScopeChannelLine(scopeText: string, channels: string[]): string[] {
  const lines = scopeText.split("\n");
  if (lines.length < 2) return [];

  const items = lines[1]
    .split(/\s*[|/]\s*/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (items.length === 0) return [];

  const presets = new Set(channels);
  const hasPreset = items.some((item) => presets.has(item));
  const headerIsChannelLabel = /(?:渠道|平台)[：:]\s*$/.test(lines[0].trim());
  const allShort = items.every((item) => item.length <= 20 && !/[。！？!?]/.test(item));
  if (!hasPreset && !(headerIsChannelLabel && allShort)) return [];
  return [...new Set(items)];
}

/** 从授权范围文本中提取平台名称，供列表紧凑展示。 */
export function extractBaScopePlatforms(scopeText: string, channels: string[] = []): string[] {
  const text = scopeText.trim();
  if (!text) return [];

  const channelLineItems = extractBaScopeChannelLine(text, channels);
  if (channelLineItems.length > 0) return channelLineItems;

  const matched = channels
    .map((channel) => channel.trim())
    .filter((channel) => channel && text.includes(channel));
  if (matched.length > 0) return [...new Set(matched)];

  const listPart = text.split(/[：:]/).pop() ?? text;
  const cleaned = listPart
    .replace(/^(本证书)?(授权|适用范围|范围|适用于|适用|包括|包含|仅限|平台|渠道|为|是|在)+/g, "")
    .replace(/(等)?(平台|渠道|范围)?(内)?(使用|可用|销售|授权)?[。.!！]?$/g, "")
    .trim();

  return [
    ...new Set(
      cleaned
        .split(/[、,，;；/]/)
        .map((part) => part.replace(/^(在|于)/, "").replace(/(平台|渠道)$/, "").trim())
        .filter(
          (part) =>
            part.length > 0 &&
            part.length <= 20 &&
            !/[。！？!?]/.test(part) &&
            part !== "等平台"
        )
    ),
  ];
}


export function baActorHeader(admin: BaCertificateAdmin): string {
  const payload = {
    externalAdminId: admin.id,
    email: admin.email,
    name: admin.name,
    baRole: resolveBaRole(admin.role, admin.permissionOverrides ?? admin.permissions) ?? null,
    capabilities: baActorCapabilities(admin),
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function hasBaCertificateCapability(admin: BaCertificateAdmin, capability: string): boolean {
  return baCertificateCapabilities(admin).includes(capability);
}
