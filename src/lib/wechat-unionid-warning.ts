import { apiConsole } from "@/lib/logger";

const MISSING_UNIONID_WARN_INTERVAL_MS = 60 * 60 * 1000;
const lastWarnAtByClient = new Map<string, number>();

export function warnMiniprogramUnionIdMissing(
  clientId: string,
  appId: string,
  now: number = Date.now()
): boolean {
  const last = lastWarnAtByClient.get(clientId);
  if (last !== undefined && now - last < MISSING_UNIONID_WARN_INTERVAL_MS) {
    return false;
  }
  lastWarnAtByClient.set(clientId, now);
  apiConsole.warn(
    "[MiniprogramLogin] code2session 未返回 unionid，请确认该小程序已绑定到微信开放平台账号",
    { clientId, appId }
  );
  return true;
}

export function resetMiniprogramUnionIdWarningState(): void {
  lastWarnAtByClient.clear();
}
