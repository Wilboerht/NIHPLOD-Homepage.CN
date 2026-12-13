import {
  PURCHASE_PLATFORM_LABELS,
  isPurchasePlatformKey,
  isValidMiniProgramShortLink,
} from "@/lib/purchase-platforms";

export interface AdvisorProductCardPurchaseLink {
  platformKey: string;
  platform: string;
  url?: string;
  miniProgramShortLink?: string;
}

export interface AdvisorProductCard {
  id: string;
  name: string;
  category: string;
  price: string;
  capacity?: string;
  image?: string;
  benefits: string[];
  keyIngredients: string[];
  description?: string;
  howToUse?: string;
  reason?: string;
  purchaseLinks?: AdvisorProductCardPurchaseLink[];
}

export interface AdvisorProductCardsPayload {
  version: number;
  catalogVersion: string;
  items: AdvisorProductCard[];
}

function text(value: unknown, max: number): string {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/加微信|二维码|扫码/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function httpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function imageUrl(value: unknown): string | null {
  const url = httpUrl(value);
  if (!url) return null;
  if (url.startsWith("https://")) return url;
  return process.env.NODE_ENV === "production" ? null : url;
}

function stringList(value: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => text(item, maxChars))
    .filter(Boolean)
    .slice(0, maxItems);
}

function sanitizePurchaseLinks(value: unknown): AdvisorProductCardPurchaseLink[] {
  if (!Array.isArray(value)) return [];
  const result: AdvisorProductCardPurchaseLink[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (!isPurchasePlatformKey(record.platformKey)) continue;
    const platformKey = record.platformKey;
    const url = httpUrl(record.url);
    const shortLink =
      typeof record.miniProgramShortLink === "string" &&
      isValidMiniProgramShortLink(record.miniProgramShortLink)
        ? record.miniProgramShortLink.trim()
        : undefined;
    if (!url && !shortLink) continue;
    result.push({
      platformKey,
      platform: PURCHASE_PLATFORM_LABELS[platformKey],
      ...(url ? { url } : {}),
      ...(shortLink ? { miniProgramShortLink: shortLink } : {}),
    });
    if (result.length >= 4) break;
  }
  return result;
}

export function sanitizeAdvisorProductCards(
  input: unknown,
  options: { allowedProductIds: string[]; catalogVersion?: string | null }
): AdvisorProductCardsPayload | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  if (record.version !== 1) return null;
  const catalogVersion = typeof record.catalogVersion === "string" ? record.catalogVersion : "";
  if (!catalogVersion || (options.catalogVersion && catalogVersion !== options.catalogVersion)) {
    return null;
  }
  if (!Array.isArray(record.items)) return null;
  const allowed = new Set(options.allowedProductIds);
  const items: AdvisorProductCard[] = [];
  const seen = new Set<string>();
  for (const raw of record.items) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id : "";
    if (!id || !allowed.has(id) || seen.has(id)) continue;
    const name = text(item.name, 80);
    const category = text(item.category, 40);
    const price = text(item.price, 40);
    if (!name || !category || !price) continue;
    const image = imageUrl(item.image);
    if (!image) continue;
    seen.add(id);
    items.push({
      id,
      name,
      category,
      price,
      ...(item.capacity ? { capacity: text(item.capacity, 60) } : {}),
      image,
      benefits: stringList(item.benefits, 4, 60),
      keyIngredients: stringList(item.keyIngredients, 5, 60),
      ...(item.description ? { description: text(item.description, 220) } : {}),
      ...(item.howToUse ? { howToUse: text(item.howToUse, 260) } : {}),
      ...(item.reason ? { reason: text(item.reason, 220) } : {}),
      ...(Array.isArray(item.purchaseLinks)
        ? { purchaseLinks: sanitizePurchaseLinks(item.purchaseLinks) }
        : {}),
    });
    if (items.length >= 3) break;
  }
  return items.length > 0 ? { version: 1, catalogVersion, items } : null;
}

export function serializeAdvisorProductCards(metadata: unknown): AdvisorProductCardsPayload | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const raw = (metadata as Record<string, unknown>).productCards;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const items = Array.isArray(record.items) ? record.items : [];
  const allowedProductIds = items
    .map((item) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? (item as Record<string, unknown>).id
        : null
    )
    .filter((id): id is string => typeof id === "string");
  return sanitizeAdvisorProductCards(raw, {
    allowedProductIds,
    catalogVersion: typeof record.catalogVersion === "string" ? record.catalogVersion : null,
  });
}
