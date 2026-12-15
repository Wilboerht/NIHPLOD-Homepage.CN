const CHUNK_RELOAD_KEY = "nihplod_chunk_reload_at";
const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

function readErrorText(error: unknown, field: "name" | "message"): string {
  if (typeof error === "string") return field === "message" ? error : "";
  if (!error || typeof error !== "object" || !(field in error)) return "";
  const value = (error as Record<string, unknown>)[field];
  return typeof value === "string" ? value : "";
}

function isChunkLoadMessage(message: string): boolean {
  return (
    /Loading chunk [\w-]+ failed/i.test(message) ||
    /Failed to load chunk/i.test(message) ||
    /Failed to fetch dynamically imported module/i.test(message) ||
    /error loading dynamically imported module/i.test(message) ||
    /Importing a module script failed/i.test(message)
  );
}

export function isChunkLoadError(error: unknown): boolean {
  if (readErrorText(error, "name") === "ChunkLoadError") return true;
  return isChunkLoadMessage(readErrorText(error, "message"));
}

export function reloadOnceForChunkError(
  error: unknown,
  options: { now?: number; reload?: () => void } = {}
): boolean {
  if (!isChunkLoadError(error)) return false;
  if (typeof window === "undefined") return false;

  const now = options.now ?? Date.now();
  try {
    const lastReload = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || "0");
    if (
      Number.isFinite(lastReload) &&
      lastReload > 0 &&
      now - lastReload <= CHUNK_RELOAD_COOLDOWN_MS
    ) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
  } catch {
    return false;
  }

  (options.reload ?? (() => window.location.reload()))();
  return true;
}
