/**
 * 企业微信事件路由解析。
 *
 * - 默认目标来自 wecom-events.ts；
 * - 数据库只存每个 eventKey/target 的覆盖；
 * - critical main 的永久关闭会被忽略，只接受带 mutedUntil 的临时静音；
 * - 读取失败时回退默认路由，避免数据库故障静默掉安全告警。
 */
import { apiConsole } from "@/lib/logger";
import {
  WECOM_EVENTS,
  getWecomEventAllowedTargets,
  getWecomEventDefinition,
  type WecomEventDefinition,
  type WecomEventState,
  type WecomEventTargetState,
  type WecomEventKey,
} from "@/lib/wecom-events";
import {
  WECOM_TARGET_IDS,
  isWecomTargetConfigured,
  resolveWecomTargets,
  resolveWecomTargetsForIds,
  type WecomNotificationType,
  type WecomTarget,
  type WecomTargetId,
} from "@/lib/wecom";
import { prisma } from "@/lib/prisma";

export interface WecomRouteOverrideRow {
  eventKey: string;
  target: string;
  enabled: boolean;
  /** Next data cache 可能将 Date 序列化为字符串，这里统一兼容。 */
  mutedUntil: Date | string | null;
  updatedById?: string | null;
  updatedByEmail?: string | null;
  updatedAt?: Date;
}

function mutedAt(override: WecomRouteOverrideRow): Date | null {
  if (!override.mutedUntil) return null;
  const value = new Date(override.mutedUntil);
  return Number.isFinite(value.getTime()) ? value : null;
}

export interface WecomTargetResolution {
  targets: WecomTarget[];
  configured: boolean;
  suppressed: boolean;
  suppressedTargets: WecomTargetId[];
  unconfiguredTargets: WecomTargetId[];
}

function isCritical(event: WecomEventDefinition): boolean {
  return event.critical === true;
}

function overrideMap(
  overrides: readonly WecomRouteOverrideRow[]
): Map<string, WecomRouteOverrideRow> {
  const map = new Map<string, WecomRouteOverrideRow>();
  for (const row of overrides) {
    map.set(`${row.eventKey}:${row.target}`, row);
  }
  return map;
}

/**
 * 计算单个事件/目标的有效状态。critical main 的永久关闭视为非法数据并忽略。
 */
export function resolveEventTargetState(
  event: WecomEventDefinition,
  target: WecomTargetId,
  override: WecomRouteOverrideRow | undefined,
  now = new Date()
): WecomEventTargetState {
  const allowed = getWecomEventAllowedTargets(event).includes(target);
  const defaultEnabled = event.defaultTargets.includes(target);
  const configured = isWecomTargetConfigured(target);

  if (!allowed) {
    return {
      target,
      allowed: false,
      defaultEnabled,
      configured,
      enabled: false,
      mutedUntil: null,
      source: "default",
    };
  }

  const muted = override ? mutedAt(override) : null;
  if (muted && muted.getTime() > now.getTime()) {
    return {
      target,
      allowed,
      defaultEnabled,
      configured,
      enabled: false,
      mutedUntil: muted.toISOString(),
      source: "muted",
    };
  }

  if (override) {
    const illegalCriticalMainDisable = isCritical(event) && target === "main" && !override.enabled;
    return {
      target,
      allowed,
      defaultEnabled,
      configured,
      enabled: illegalCriticalMainDisable ? defaultEnabled : override.enabled,
      mutedUntil: null,
      source: illegalCriticalMainDisable ? "default" : "override",
    };
  }

  return {
    target,
    allowed,
    defaultEnabled,
    configured,
    enabled: defaultEnabled,
    mutedUntil: null,
    source: "default",
  };
}

export function buildWecomEventState(
  event: WecomEventDefinition,
  overrides: readonly WecomRouteOverrideRow[],
  now = new Date()
): WecomEventState {
  const map = overrideMap(overrides);
  const targets = WECOM_TARGET_IDS.map((target) =>
    resolveEventTargetState(event, target, map.get(`${event.key}:${target}`), now)
  );
  return {
    key: event.key as WecomEventKey,
    label: event.label,
    description: event.description,
    category: event.category,
    type: event.type,
    critical: isCritical(event),
    targets,
  };
}

export function buildWecomRoutingMatrix(
  overrides: readonly WecomRouteOverrideRow[],
  now = new Date()
): WecomEventState[] {
  return WECOM_EVENTS.map((event) => buildWecomEventState(event, overrides, now));
}

async function queryOverrides(): Promise<WecomRouteOverrideRow[]> {
  const rows = await prisma.wecomRouteOverride.findMany({
    select: {
      eventKey: true,
      target: true,
      enabled: true,
      mutedUntil: true,
      updatedById: true,
      updatedByEmail: true,
      updatedAt: true,
    },
  });
  return rows;
}

const CACHE_TTL_MS = 30_000;
let cache: { expiresAt: number; value: WecomRouteOverrideRow[] } | null = null;
let cacheVersion = 0;
let inFlight: { version: number; promise: Promise<WecomRouteOverrideRow[]> } | null = null;

/** 修改路由后主动失效；多实例下其他实例最多等待 30 秒 TTL。 */
export function invalidateWecomRoutingCache(): void {
  cache = null;
  cacheVersion += 1;
  inFlight = null;
}

export async function getWecomRouteOverrides(): Promise<WecomRouteOverrideRow[]> {
  if (cache && cache.expiresAt > Date.now()) return cache.value;
  const version = cacheVersion;
  if (inFlight && inFlight.version === version) return inFlight.promise;

  const promise = queryOverrides()
    .then((rows) => {
      if (version === cacheVersion) {
        cache = { expiresAt: Date.now() + CACHE_TTL_MS, value: rows };
      }
      return rows;
    })
    .catch((error) => {
      apiConsole.warn("[WecomRouting] 读取路由覆盖失败，回退默认路由:", error);
      return [];
    })
    .finally(() => {
      if (inFlight?.version === version) inFlight = null;
    });
  inFlight = { version, promise };
  return promise;
}

export async function getWecomRouteOverridesUncached(): Promise<WecomRouteOverrideRow[]> {
  return queryOverrides();
}

/** 解析事件目标；未知 key（历史 Outbox）按 type 旧规则兜底。 */
export async function resolveWecomEventTargets(
  eventKey: string | undefined,
  type: WecomNotificationType
): Promise<WecomTargetResolution> {
  const event = eventKey ? getWecomEventDefinition(eventKey) : null;
  if (!event) {
    const targets = resolveWecomTargets(type);
    return {
      targets,
      configured: WECOM_TARGET_IDS.some((id) => isWecomTargetConfigured(id)),
      suppressed: false,
      suppressedTargets: [],
      unconfiguredTargets: [],
    };
  }

  const overrides = await getWecomRouteOverrides();
  const state = buildWecomEventState(event, overrides);
  const allowedStates = state.targets.filter((target) => target.allowed);
  const enabledStates = allowedStates.filter((target) => target.enabled);
  const activeIds = enabledStates
    .filter((target) => target.configured)
    .map((target) => target.target);
  const targets = resolveWecomTargetsForIds(activeIds);
  const suppressedTargets = allowedStates
    .filter((target) => !target.enabled)
    .map((target) => target.target);
  const unconfiguredTargets = enabledStates
    .filter((target) => !target.configured)
    .map((target) => target.target);
  const configured = WECOM_TARGET_IDS.some((id) => isWecomTargetConfigured(id));

  return {
    targets,
    configured,
    suppressed: allowedStates.length > 0 && allowedStates.every((target) => !target.enabled),
    suppressedTargets,
    unconfiguredTargets,
  };
}

export function getWecomEventTargetState(
  eventKey: WecomEventKey,
  target: WecomTargetId,
  overrides: readonly WecomRouteOverrideRow[],
  now = new Date()
): WecomEventTargetState | null {
  const event = getWecomEventDefinition(eventKey);
  if (!event) return null;
  return resolveEventTargetState(
    event,
    target,
    overrideMap(overrides).get(`${event.key}:${target}`),
    now
  );
}

export type { WecomEventKey, WecomEventState, WecomEventTargetState };
