const EMAIL_PATTERN =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

const DEFAULT_ALLOWED_HOST_SUFFIXES = ["qiye.aliyun.com", "mxhichina.com"];

export function normalizeEmailAddress(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidEmailAddress(value: string): boolean {
  if (value.length > 254) return false;
  return EMAIL_PATTERN.test(value);
}

export function getAllowedMailHostSuffixes(): string[] {
  const raw = process.env.EMAIL_ALLOWED_HOST_SUFFIXES;
  const list = (raw && raw.trim() ? raw : DEFAULT_ALLOWED_HOST_SUFFIXES.join(","))
    .split(",")
    .map((entry) => entry.trim().toLowerCase().replace(/^\.+/, "").replace(/\.+$/, ""))
    .filter(Boolean);
  return list.length > 0 ? list : DEFAULT_ALLOWED_HOST_SUFFIXES;
}

export function isAllowedMailHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  if (!normalized || normalized.includes("/") || normalized.includes(":")) return false;
  if (/^[0-9.]+$/.test(normalized) || normalized.includes(":")) return false;
  return getAllowedMailHostSuffixes().some(
    (suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`)
  );
}

export function isValidMailPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function splitEmailList(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .split(/[,;，；\n]+/)
    .map((entry) => normalizeEmailAddress(entry))
    .filter(Boolean);
}
