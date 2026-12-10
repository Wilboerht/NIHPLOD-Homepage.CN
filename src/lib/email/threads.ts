export interface ThreadHeaders {
  messageId?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
}

export function resolveThreadRoot(input: ThreadHeaders): string | null {
  const firstReference = (input.references ?? "")
    .split(/\s+/)
    .map((value) => value.trim())
    .find(Boolean);
  const root = firstReference || input.inReplyTo?.trim() || input.messageId?.trim() || null;
  return root ? root.slice(0, 500) : null;
}
