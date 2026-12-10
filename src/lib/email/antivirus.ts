import { createConnection } from "net";

export type EmailScanStatus = "SKIPPED" | "CLEAN" | "INFECTED" | "ERROR";

export interface EmailScanResult {
  status: EmailScanStatus;
  signature?: string;
  error?: string;
}

const CLAMAV_HOST = process.env.EMAIL_CLAMAV_HOST?.trim() || "";
const CLAMAV_PORT = positiveInt(process.env.EMAIL_CLAMAV_PORT, 3310);
const CLAMAV_TIMEOUT_MS = positiveInt(process.env.EMAIL_CLAMAV_TIMEOUT_MS, 15000);
const BLOCK_SCAN_ERROR = process.env.EMAIL_ATTACHMENT_BLOCK_SCAN_ERROR !== "false";
const CHUNK_SIZE = 64 * 1024;

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function isClamAvConfigured(): boolean {
  return CLAMAV_HOST.length > 0;
}

export function isEmailAttachmentBlocked(scanStatus: string | null | undefined): boolean {
  if (scanStatus === "INFECTED") return true;
  return scanStatus === "ERROR" && BLOCK_SCAN_ERROR;
}

export function parseClamAvReply(raw: string): EmailScanResult {
  const text = raw.replace(/\0/g, "").trim();
  if (!text) return { status: "ERROR", error: "病毒扫描无响应" };
  if (/\bFOUND\b/i.test(text)) {
    return {
      status: "INFECTED",
      signature: text
        .replace(/^stream:\s*/i, "")
        .replace(/\s+FOUND\b[\s\S]*$/i, "")
        .slice(0, 300),
    };
  }
  if (/\bOK\b/i.test(text)) return { status: "CLEAN" };
  return { status: "ERROR", error: text.slice(0, 300) };
}

export async function scanOutgoingAttachments(
  attachments: { filename: string; content: Buffer }[]
): Promise<{ ok: true } | { ok: false; filename: string; result: EmailScanResult }> {
  const results = await Promise.all(
    attachments.map(async (attachment) => ({
      attachment,
      result: await scanEmailAttachment(attachment.content),
    }))
  );
  const blocked = results.find(
    (item) =>
      item.result.status === "INFECTED" || (item.result.status === "ERROR" && BLOCK_SCAN_ERROR)
  );
  return blocked
    ? { ok: false, filename: blocked.attachment.filename, result: blocked.result }
    : { ok: true };
}

export async function scanEmailAttachment(buffer: Buffer): Promise<EmailScanResult> {
  if (!isClamAvConfigured()) return { status: "SKIPPED" };

  return new Promise((resolve) => {
    let settled = false;
    let response = "";
    const socket = createConnection({ host: CLAMAV_HOST, port: CLAMAV_PORT });
    const timer = setTimeout(() => {
      finish({ status: "ERROR", error: "病毒扫描超时" });
    }, CLAMAV_TIMEOUT_MS);

    const finish = (result: EmailScanResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {}
      resolve(result);
    };

    socket.on("connect", () => {
      try {
        socket.write("zINSTREAM\0");
        for (let offset = 0; offset < buffer.length; offset += CHUNK_SIZE) {
          const chunk = buffer.subarray(offset, offset + CHUNK_SIZE);
          const length = Buffer.allocUnsafe(4);
          length.writeUInt32BE(chunk.length, 0);
          socket.write(length);
          socket.write(chunk);
        }
        socket.write(Buffer.alloc(4));
      } catch (error) {
        finish({
          status: "ERROR",
          error: error instanceof Error ? error.message : "病毒扫描写入失败",
        });
      }
    });

    socket.on("data", (chunk) => {
      response += chunk.toString("utf8");
      if (response.includes("\0") || response.includes("\n")) {
        finish(parseClamAvReply(response));
      }
    });

    socket.on("error", (error) => {
      finish({ status: "ERROR", error: error.message.slice(0, 300) });
    });

    socket.on("close", () => {
      if (!settled) finish(parseClamAvReply(response));
    });
  });
}
