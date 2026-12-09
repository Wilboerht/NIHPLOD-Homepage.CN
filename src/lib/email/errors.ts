export function formatMailError(error: unknown, maxLength = 300): string {
  const base = error instanceof Error ? error.message : String(error);
  const parts: string[] = base ? [base] : [];

  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const status = record.responseStatus;
    const text = record.responseText;
    const code = record.code;
    if (typeof status === "string" && status) parts.push(status);
    if (typeof text === "string" && text.trim()) parts.push(text.trim());
    if (record.authenticationFailed === true) {
      parts.push("authenticationFailed");
    } else if (typeof code === "string" && code && code !== "AUTHENTICATIONFAILED") {
      parts.push(`code=${code}`);
    }
  }

  return parts
    .join(" · ")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, maxLength);
}
