import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 16;
const TAG_LENGTH = 16;
const PREFIX = "v1:";

export function isEmailCredentialKeyConfigured(): boolean {
  return (process.env.EMAIL_CREDENTIALS_ENCRYPTION_KEY ?? "").length >= 16;
}

function keyFromSecret(secret: string): Buffer {
  return createHash("sha256").update(secret).digest();
}

function getCurrentKey(): Buffer {
  const secret = process.env.EMAIL_CREDENTIALS_ENCRYPTION_KEY;
  if (!secret || secret.length < 16) {
    throw new Error(
      "[Email] EMAIL_CREDENTIALS_ENCRYPTION_KEY 未配置或过短，请使用 openssl rand -hex 32 生成"
    );
  }
  return keyFromSecret(secret);
}

function getDecryptionKeys(): Buffer[] {
  const keys: Buffer[] = [];
  const current = process.env.EMAIL_CREDENTIALS_ENCRYPTION_KEY;
  const previous = process.env.EMAIL_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS;
  if (current && current.length >= 16) keys.push(keyFromSecret(current));
  if (previous && previous.length >= 16 && previous !== current) {
    keys.push(keyFromSecret(previous));
  }
  if (keys.length === 0) {
    throw new Error(
      "[Email] EMAIL_CREDENTIALS_ENCRYPTION_KEY 未配置或过短，请使用 openssl rand -hex 32 生成"
    );
  }
  return keys;
}

export function encryptEmailSecret(plain: string): string {
  const key = getCurrentKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${PREFIX}${Buffer.concat([iv, authTag, encrypted]).toString("base64")}`;
}

export function decryptEmailSecret(payload: string): string {
  if (!payload.startsWith(PREFIX)) {
    throw new Error("[Email] 凭据格式无效");
  }
  const data = Buffer.from(payload.slice(PREFIX.length), "base64");
  const iv = data.subarray(0, IV_LENGTH);
  const authTag = data.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
  const encrypted = data.subarray(IV_LENGTH + TAG_LENGTH);
  if (encrypted.length === 0) {
    throw new Error("[Email] 凭据格式无效");
  }

  let lastError: unknown = null;
  for (const key of getDecryptionKeys()) {
    try {
      const decipher = createDecipheriv(ALGORITHM, key, iv);
      decipher.setAuthTag(authTag);
      return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("[Email] 凭据解密失败");
}
