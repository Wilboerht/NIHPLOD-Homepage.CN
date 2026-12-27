/**
 * 主站 → 测肤子站（smart.nihplod.cn）产品同步
 *
 * 主站是产品基础信息的唯一数据源；保存产品后推送一次全量快照，子站按
 * sourceProductId 做幂等 upsert。子站推荐属性（active/featured/肤质/禁忌/
 * 推荐理由/核心成分/主要功效）不会被覆盖。
 *
 * 推送失败不影响主站保存；每日脚本和产品列表手动按钮会兜底。
 */
import { after } from "next/server";
import { randomUUID } from "crypto";
import prisma from "@/lib/prisma";
import { advisorRequest } from "@/lib/advisor-internal";
import { notifyWithCooldownAsync } from "@/lib/alert-notify";
import { apiConsole } from "@/lib/logger";
import { SITE_URL } from "@/lib/site-url";
import { htmlToPlainText, sanitizeHtml } from "@/lib/html-sanitize";
import {
  getPurchasePlatformLabel,
  isPurchasePlatformKey,
  resolvePurchasePlatformKey,
  type PurchasePlatformKey,
} from "@/lib/purchase-platforms";

const SYNC_PATH = "/api/internal/admin/products/sync";
// Skin 的最终批次合并允许 60s 路由 / 120s 事务；客户端必须覆盖服务端耗时，
// 否则大目录会在子站已提交后仍被主站判为超时。
const SYNC_TIMEOUT_MS = 150_000;
const MAX_IMAGES = 5;
const MAX_IMAGE_URL_LENGTH = 500;
const MAX_DESCRIPTION_LENGTH = 5000;
const MAX_INGREDIENTS_LENGTH = 5000;
const MAX_HOW_TO_USE_LENGTH = 2000;
const MAX_BATCH_BYTES = 900 * 1024;
const MAX_BATCH_PRODUCTS = 200;

export interface AdvisorSnapshotPurchaseLink {
  platformKey: PurchasePlatformKey;
  platform: string;
  url?: string;
  miniProgramShortLink?: string;
  miniProgramPath?: string;
}

export interface AdvisorProductSnapshotItem {
  sourceProductId: string;
  name: string;
  category: string;
  price: string;
  description: string;
  ingredients: string | null;
  published: boolean;
  advisorAiEnabled: boolean;
  updatedAt: string;
  capacity: string | null;
  howToUse: string | null;
  origin: string | null;
  benefits: string[];
  images: string[];
  purchaseLinks: AdvisorSnapshotPurchaseLink[];
  purchaseLinksTotal: number;
}

export interface AdvisorProductSnapshot {
  schemaVersion: 1;
  generatedAt: string;
  products: AdvisorProductSnapshotItem[];
}

export type AdvisorProductSyncTrigger = "save" | "manual" | "daily";

export interface AdvisorProductPushOptions {
  trigger: AdvisorProductSyncTrigger;
  bindByName?: boolean;
  force?: boolean;
  dryRun?: boolean;
}

export interface AdvisorProductPushResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  code?: string;
  message?: string;
  status?: number;
  data?: unknown;
  productCount?: number;
}

interface AdvisorSyncResponse {
  success?: boolean;
  data?: unknown;
  error?:
    | string
    | {
        code?: string;
        message?: string;
      };
}

const MAX_ATTEMPTS = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function publicBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || "https://nihplod.cn").replace(/\/+$/, "");
}

/**
 * 同步给子站的富文本：先消毒；超长时退化为纯文本截断，避免截断标签。
 */
function toSafeRichText(html: string | null | undefined, maxLength: number): string {
  const sanitized = sanitizeHtml(html).trim();
  if (!sanitized) return "";
  if (sanitized.length <= maxLength) return sanitized;
  return htmlToPlainText(sanitized).slice(0, maxLength).trim();
}

function toAbsoluteAssetUrl(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      // 子站 Next/CSP 只放行 https 的裸域 nihplod.cn；www/http 统一收敛
      if (parsed.hostname === "www.nihplod.cn" || parsed.hostname === "nihplod.cn") {
        parsed.hostname = "nihplod.cn";
        parsed.protocol = "https:";
      }
      return parsed.toString();
    } catch {
      return null;
    }
  }
  if (url.startsWith("/")) return `${publicBaseUrl()}${url}`;
  return null;
}

function buildImages(images: Array<{ url: string; order: number }>): {
  images: string[];
  skipped: number;
  truncated: boolean;
} {
  const sorted = [...images].sort((a, b) => a.order - b.order);
  const result: string[] = [];
  let skipped = 0;
  let truncated = false;
  for (const image of sorted) {
    const absolute = toAbsoluteAssetUrl(image.url);
    if (!absolute || absolute.length > MAX_IMAGE_URL_LENGTH) {
      skipped += 1;
      continue;
    }
    if (!result.includes(absolute)) result.push(absolute);
    if (result.length >= MAX_IMAGES) {
      truncated = sorted.length > result.length;
      break;
    }
  }
  return { images: result, skipped, truncated };
}

function buildPurchaseLinks(
  links: Array<{
    platform: string;
    platformKey: string | null;
    url: string;
    miniProgramShortLink: string | null;
    miniProgramPath: string | null;
    order: number;
  }>
): { links: AdvisorSnapshotPurchaseLink[]; total: number; skipped: number } {
  const sorted = [...links].sort((a, b) => a.order - b.order);
  const result: AdvisorSnapshotPurchaseLink[] = [];
  const seen = new Set<string>();
  let skipped = 0;

  for (const link of sorted) {
    const platformKey = isPurchasePlatformKey(link.platformKey)
      ? link.platformKey
      : resolvePurchasePlatformKey(link.platform);
    if (!platformKey) {
      // 官方商城、京东等子站未支持的平台：不写入，由 advisor 侧/日志提示
      skipped += 1;
      continue;
    }
    if (seen.has(platformKey)) {
      skipped += 1;
      continue;
    }
    const url = link.url?.trim() || "";
    const miniProgramShortLink = link.miniProgramShortLink?.trim() || "";
    const miniProgramPath = link.miniProgramPath?.trim() || "";
    if (!url && !miniProgramShortLink) {
      skipped += 1;
      continue;
    }
    result.push({
      platformKey,
      platform: getPurchasePlatformLabel(platformKey),
      ...(url ? { url } : {}),
      ...(miniProgramShortLink ? { miniProgramShortLink } : {}),
      ...(miniProgramPath ? { miniProgramPath } : {}),
    });
    seen.add(platformKey);
  }

  return { links: result, total: sorted.length, skipped };
}

/** 构建主站全量产品快照（只读） */
export async function buildAdvisorProductSnapshot(): Promise<AdvisorProductSnapshot> {
  const products = await prisma.product.findMany({
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      name: true,
      price: true,
      capacity: true,
      description: true,
      ingredients: true,
      usage: true,
      origin: true,
      benefits: true,
      published: true,
      advisorAiEnabled: true,
      updatedAt: true,
      category: { select: { name: true, visible: true } },
      images: { orderBy: { order: "asc" }, select: { url: true, order: true } },
      purchaseLinks: {
        orderBy: { order: "asc" },
        select: {
          platform: true,
          platformKey: true,
          url: true,
          miniProgramShortLink: true,
          miniProgramPath: true,
          order: true,
        },
      },
    },
  });

  let skippedImages = 0;
  let truncatedImages = 0;
  let skippedLinks = 0;

  const snapshotProducts: AdvisorProductSnapshotItem[] = products.map((product) => {
    const imageResult = buildImages(product.images);
    const linkResult = buildPurchaseLinks(product.purchaseLinks);
    skippedImages += imageResult.skipped;
    if (imageResult.truncated) truncatedImages += 1;
    skippedLinks += linkResult.skipped;

    const priceNumber = Number(product.price);
    return {
      sourceProductId: product.id,
      name: product.name,
      category: product.category.name,
      price: Number.isFinite(priceNumber) ? String(priceNumber) : "0",
      description: toSafeRichText(product.description, MAX_DESCRIPTION_LENGTH),
      ingredients: toSafeRichText(product.ingredients, MAX_INGREDIENTS_LENGTH) || null,
      published: product.published && product.category.visible,
      advisorAiEnabled: product.advisorAiEnabled,
      updatedAt: product.updatedAt.toISOString(),
      capacity: product.capacity?.trim() || null,
      howToUse: toSafeRichText(product.usage, MAX_HOW_TO_USE_LENGTH) || null,
      origin: product.origin?.trim() || null,
      benefits: Array.isArray(product.benefits) ? product.benefits : [],
      images: imageResult.images,
      purchaseLinks: linkResult.links,
      purchaseLinksTotal: linkResult.total,
    };
  });

  if (skippedLinks > 0) {
    apiConsole.warn("[AdvisorProductSync] 部分购买链接平台子站不支持，已跳过", {
      skippedLinks,
    });
  }
  if (skippedImages > 0 || truncatedImages > 0) {
    apiConsole.warn("[AdvisorProductSync] 部分产品图片被跳过或截断", {
      skippedImages,
      truncatedImages,
    });
  }

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    products: snapshotProducts,
  };
}

function shouldRetry(result: { status: number; code: string }): boolean {
  if (result.code === "NOT_CONFIGURED" || result.code === "SYNC_DISABLED") return false;
  if (result.code === "SYNC_IN_PROGRESS") return true;
  if (result.status === 0 || result.status === 429 || result.status >= 500) return true;
  return false;
}

function extractAdvisorError(payload: AdvisorSyncResponse | null): {
  code: string;
  message: string;
} {
  if (payload?.error && typeof payload.error === "object") {
    return {
      code: payload.error.code || "UPSTREAM_ERROR",
      message: payload.error.message || "测肤子站同步失败",
    };
  }
  if (typeof payload?.error === "string" && payload.error) {
    return { code: "UPSTREAM_ERROR", message: payload.error };
  }
  return { code: "UPSTREAM_ERROR", message: "测肤子站同步失败" };
}

/** 推送全量快照到子站；供保存钩子、手动按钮、每日脚本共用 */
function chunkSnapshotProducts(
  products: AdvisorProductSnapshotItem[]
): AdvisorProductSnapshotItem[][] {
  const batches: AdvisorProductSnapshotItem[][] = [];
  let current: AdvisorProductSnapshotItem[] = [];
  let currentBytes = 0;
  for (const product of products) {
    const size = Buffer.byteLength(JSON.stringify(product), "utf8");
    const wouldExceed =
      current.length > 0 &&
      (current.length >= MAX_BATCH_PRODUCTS || currentBytes + size > MAX_BATCH_BYTES);
    if (wouldExceed) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(product);
    currentBytes += size;
  }
  if (current.length > 0 || batches.length === 0) batches.push(current);
  return batches;
}

async function pushAdvisorProductSnapshotV2(
  snapshot: AdvisorProductSnapshot,
  options: AdvisorProductPushOptions
): Promise<AdvisorProductPushResult> {
  const batches = chunkSnapshotProducts(snapshot.products);
  const syncId = randomUUID();
  const syncOptions = {
    trigger: options.trigger,
    bindByName: options.bindByName === true,
    force: options.force === true,
    dryRun: options.dryRun === true,
  };
  let finalData: unknown;

  for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
    const payload = {
      schemaVersion: 2,
      syncId,
      generatedAt: snapshot.generatedAt,
      batchIndex,
      batchCount: batches.length,
      totalProducts: snapshot.products.length,
      products: batches[batchIndex],
      options: syncOptions,
    };
    let lastError: { code: string; message: string; status: number } = {
      code: "UPSTREAM_ERROR",
      message: "测肤子站同步失败",
      status: 0,
    };
    let completed = false;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const result = await advisorRequest<AdvisorSyncResponse>(SYNC_PATH, {
        method: "POST",
        body: payload,
        timeoutMs: SYNC_TIMEOUT_MS,
      });
      if (result.ok && result.data?.success !== false) {
        finalData = result.data?.data ?? result.data;
        completed = true;
        break;
      }
      if (result.ok && result.data?.success === false) {
        const error = extractAdvisorError(result.data);
        return {
          ok: false,
          code: error.code,
          message: error.message,
          status: result.status,
          productCount: snapshot.products.length,
        };
      }
      lastError = {
        code: result.ok ? "UPSTREAM_ERROR" : result.code,
        message: result.ok ? "测肤子站同步失败" : result.message,
        status: result.status,
      };
      if (attempt < MAX_ATTEMPTS && shouldRetry(lastError)) {
        await sleep(attempt === 1 ? 400 : 1200);
        continue;
      }
      break;
    }

    if (!completed) {
      return {
        ok: false,
        code: lastError.code,
        message: `第 ${batchIndex + 1}/${batches.length} 批同步失败：${lastError.message}`,
        status: lastError.status,
        productCount: snapshot.products.length,
      };
    }
  }

  apiConsole.info("[AdvisorProductSync] v2 分批推送完成", {
    trigger: options.trigger,
    syncId,
    batchCount: batches.length,
    productCount: snapshot.products.length,
  });
  return {
    ok: true,
    data: finalData,
    productCount: snapshot.products.length,
  };
}

const PRODUCT_SYNC_FAILURE_COOLDOWN_MS = 30 * 60 * 1000;

const TRIGGER_LABELS: Record<AdvisorProductSyncTrigger, string> = {
  save: "保存产品后同步",
  manual: "手动同步",
  daily: "每日兜底同步",
};

/** 同步失败时发送技术告警；跳过禁用、dry-run 与并发占用（非故障） */
async function reportAdvisorProductSyncFailure(
  options: AdvisorProductPushOptions,
  result: AdvisorProductPushResult
): Promise<void> {
  if (options.dryRun || result.skipped || result.code === "SYNC_IN_PROGRESS") return;
  try {
    await notifyWithCooldownAsync({
      eventKey: "advisor.product_sync_failed",
      ruleKey: "advisor-product-sync-failed",
      count: 1,
      cooldownMs: PRODUCT_SYNC_FAILURE_COOLDOWN_MS,
      type: "admin",
      title: "测肤产品同步失败",
      lines: [
        `- 触发来源：${TRIGGER_LABELS[options.trigger]}`,
        ...(result.productCount !== undefined
          ? [`- 产品数量：${result.productCount.toLocaleString("zh-CN")}`]
          : []),
        ...(result.code ? [`- 错误码：${result.code}`] : []),
        ...(typeof result.status === "number" && result.status > 0
          ? [`- HTTP 状态：${result.status}`]
          : []),
        `- 详情：${result.message || "测肤子站同步失败"}`,
        `- 时间：${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}`,
        `- 管理端：${SITE_URL}/admin/products`,
      ],
    });
  } catch (error) {
    apiConsole.warn("[AdvisorProductSync] 发送同步失败告警异常", error);
  }
}

/** 推送全量快照到子站；供保存钩子、手动按钮、每日脚本共用 */
export async function pushAdvisorProductSnapshot(
  options: AdvisorProductPushOptions
): Promise<AdvisorProductPushResult> {
  if (process.env.ADVISOR_PRODUCT_SYNC_ENABLED === "false") {
    return { ok: true, skipped: true, reason: "disabled" };
  }

  let result: AdvisorProductPushResult;
  try {
    result = await pushAdvisorProductSnapshotInternal(options);
  } catch (error) {
    apiConsole.error("[AdvisorProductSync] 推送异常", error);
    result = {
      ok: false,
      code: "SYNC_ERROR",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  if (!result.ok && !result.skipped) {
    await reportAdvisorProductSyncFailure(options, result);
  }
  return result;
}

async function pushAdvisorProductSnapshotInternal(
  options: AdvisorProductPushOptions
): Promise<AdvisorProductPushResult> {
  let snapshot: AdvisorProductSnapshot;
  try {
    snapshot = await buildAdvisorProductSnapshot();
  } catch (error) {
    apiConsole.error("[AdvisorProductSync] 构建产品快照失败", error);
    return { ok: false, code: "SNAPSHOT_BUILD_FAILED", message: "构建产品快照失败" };
  }

  if (process.env.ADVISOR_PRODUCT_SYNC_PROTOCOL !== "v1") {
    return pushAdvisorProductSnapshotV2(snapshot, options);
  }

  const payload = {
    ...snapshot,
    options: {
      trigger: options.trigger,
      bindByName: options.bindByName === true,
      force: options.force === true,
      dryRun: options.dryRun === true,
    },
  };

  let lastError: { code: string; message: string; status: number } = {
    code: "UPSTREAM_ERROR",
    message: "测肤子站同步失败",
    status: 0,
  };

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const result = await advisorRequest<AdvisorSyncResponse>(SYNC_PATH, {
      method: "POST",
      body: payload,
      timeoutMs: SYNC_TIMEOUT_MS,
    });

    if (result.ok) {
      if (result.data?.success === false) {
        const error = extractAdvisorError(result.data);
        return {
          ok: false,
          code: error.code,
          message: error.message,
          status: result.status,
          productCount: snapshot.products.length,
        };
      }
      const data = result.data?.data ?? result.data;
      apiConsole.info("[AdvisorProductSync] 推送完成", {
        trigger: options.trigger,
        dryRun: options.dryRun === true,
        productCount: snapshot.products.length,
        result: data,
      });
      return {
        ok: true,
        data,
        productCount: snapshot.products.length,
      };
    }

    lastError = {
      code: result.code,
      message: result.message,
      status: result.status,
    };

    if (attempt < MAX_ATTEMPTS && shouldRetry(result)) {
      await sleep(attempt === 1 ? 400 : 1200);
      continue;
    }
    break;
  }

  apiConsole.warn("[AdvisorProductSync] 推送失败", {
    trigger: options.trigger,
    code: lastError.code,
    status: lastError.status,
    message: lastError.message,
  });
  return {
    ok: false,
    code: lastError.code,
    message: lastError.message,
    status: lastError.status,
    productCount: snapshot.products.length,
  };
}

// 同一进程内合并连续保存触发的后台同步：运行中只记一次 rerun，避免多请求并发撞
// 子站 advisory lock（SYNC_IN_PROGRESS）产生大量失败告警。
let scheduledSyncRunning: Promise<void> | null = null;
let scheduledSyncRerun = false;
let scheduledSyncLastTrigger: AdvisorProductSyncTrigger = "save";

async function runScheduledProductSync(trigger: AdvisorProductSyncTrigger): Promise<void> {
  async function once(t: AdvisorProductSyncTrigger): Promise<void> {
    try {
      await pushAdvisorProductSnapshot({ trigger: t });
    } catch (error) {
      apiConsole.error("[AdvisorProductSync] 后台推送异常", error);
      await reportAdvisorProductSyncFailure(
        { trigger: t },
        {
          ok: false,
          code: "BACKGROUND_ERROR",
          message: error instanceof Error ? error.message : String(error),
        }
      );
    }
  }
  if (scheduledSyncRunning) {
    scheduledSyncRerun = true;
    scheduledSyncLastTrigger = trigger;
    return scheduledSyncRunning;
  }
  scheduledSyncRunning = (async () => {
    let current: AdvisorProductSyncTrigger | null = trigger;
    while (current) {
      await once(current);
      if (scheduledSyncRerun) {
        scheduledSyncRerun = false;
        current = scheduledSyncLastTrigger;
      } else {
        current = null;
      }
    }
  })().finally(() => {
    scheduledSyncRunning = null;
  });
  return scheduledSyncRunning;
}

/**
 * 保存产品后的后台推送：Next after() 在响应返回后执行，不阻塞保存。
 * 连续保存会合并为最多一次补跑；失败由每日 cron/手动按钮兜底。
 */
export function scheduleAdvisorProductSync(trigger: AdvisorProductSyncTrigger = "save"): void {
  if (process.env.ADVISOR_PRODUCT_SYNC_ENABLED === "false") return;
  try {
    after(async () => {
      // 轻微延迟合并同一表单/批量的连续保存事件
      await new Promise((resolve) => setTimeout(resolve, 300));
      await runScheduledProductSync(trigger);
    });
  } catch (error) {
    apiConsole.error("[AdvisorProductSync] 无法注册后台推送", error);
    void notifyWithCooldownAsync({
      eventKey: "advisor.product_sync_failed",
      ruleKey: "advisor-product-sync-failed",
      count: 1,
      cooldownMs: PRODUCT_SYNC_FAILURE_COOLDOWN_MS,
      type: "admin",
      title: "测肤产品同步失败",
      lines: [
        `- 触发来源：${TRIGGER_LABELS[trigger]}`,
        "- 详情：无法注册后台推送",
        "- 请检查服务器运行环境",
      ],
    }).catch(() => {});
  }
}
