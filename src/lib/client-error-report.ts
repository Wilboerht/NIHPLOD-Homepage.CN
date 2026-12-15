import { apiPost } from "@/lib/api-client";
import { getErrorDetails } from "@/lib/error-details";

export type ClientErrorSource = "error-boundary" | "global-error" | "component";

interface ClientErrorReportInput {
  error: unknown;
  route?: string;
  source?: ClientErrorSource;
  digest?: string;
  componentStack?: string;
}

const DEDUPE_WINDOW_MS = 10_000;
const MAX_TRACKED_ERRORS = 50;
const MAX_MESSAGE_LENGTH = 500;
const MAX_STACK_LINES = 5;
const MAX_COMPONENT_STACK_LINES = 8;
const lastReportedAt = new Map<string, number>();

function truncate(value: string | undefined, maxLength: number): string | undefined {
  if (!value) return undefined;
  return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
}

function truncateLines(value: string | undefined, maxLines: number): string | undefined {
  if (!value) return undefined;
  return value.split("\n").slice(0, maxLines).join("\n");
}

function pruneReportedErrors(now: number): void {
  for (const [key, timestamp] of lastReportedAt) {
    if (now - timestamp >= DEDUPE_WINDOW_MS) lastReportedAt.delete(key);
  }
  while (lastReportedAt.size > MAX_TRACKED_ERRORS) {
    const oldestKey = lastReportedAt.keys().next().value;
    if (typeof oldestKey !== "string") break;
    lastReportedAt.delete(oldestKey);
  }
}

export function reportClientError(input: ClientErrorReportInput): void {
  if (typeof window === "undefined") return;

  const normalized = getErrorDetails(input.error);
  const digest = input.digest ?? normalized.digest;
  const route = input.route ?? window.location.pathname;
  const message =
    truncate(normalized.message || "Unknown error", MAX_MESSAGE_LENGTH) ?? "Unknown error";
  const key = `${digest ?? ""}|${normalized.name}|${message}`;
  const now = Date.now();
  const lastReported = lastReportedAt.get(key);
  if (lastReported !== undefined && now - lastReported < DEDUPE_WINDOW_MS) return;

  lastReportedAt.set(key, now);
  pruneReportedErrors(now);

  const payload = {
    name: normalized.name || "UnknownError",
    message,
    stack: truncateLines(normalized.stack, MAX_STACK_LINES),
    digest,
    route,
    source: input.source ?? "error-boundary",
    componentStack: truncateLines(input.componentStack, MAX_COMPONENT_STACK_LINES),
  };

  void apiPost("/api/admin/client-errors", payload, { timeoutMs: 5000 }).catch(() => {});
}
