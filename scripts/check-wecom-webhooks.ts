/**
 * 企业微信群机器人 Webhook 配置检查 / 连通性测试
 *
 * 用法：
 *   npm run check:wecom            # 只检查配置格式/重复/缺失，不发送消息
 *   npm run check:wecom -- --send  # 逐个发送测试消息（会写入对应群，仅输出 errcode/errmsg，不输出 URL）
 *
 * 注意：check-production-env 只能验证变量存在与格式，无法发现机器人已被停用（93004 webhook is stopped）；
 * 更换群机器人后建议执行一次 --send 验证。
 */
import dotenv from "dotenv";

dotenv.config({ path: ".env" });

type TargetName = "main" | "ops" | "jobs" | "alerts";

const TARGETS: Array<{ id: TargetName; envName: string; required: boolean; label: string }> = [
  { id: "main", envName: "WECOM_BOT_WEBHOOK", required: true, label: "综合管理群" },
  { id: "ops", envName: "WECOM_OPS_WEBHOOK", required: false, label: "运营群" },
  { id: "jobs", envName: "WECOM_JOBS_WEBHOOK", required: false, label: "招聘群" },
  { id: "alerts", envName: "WECOM_ALERTS_WEBHOOK", required: false, label: "技术告警群" },
];

const WECOM_URL_PATTERN = /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[A-Za-z0-9_-]+$/;
const PLACEHOLDER_PATTERN = /example|placeholder|your-|xxxx|CHANGE_ME/i;
const SEND_TIMEOUT_MS = 10_000;

const shouldSend = process.argv.includes("--send");

async function sendTest(id: TargetName, url: string): Promise<{ ok: boolean; detail: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        msgtype: "markdown",
        markdown: {
          content: `## NIHPLOD 告警通道测试\n- 时间：${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}\n- 目标：${id}`,
        },
      }),
      signal: controller.signal,
    });
    const body = (await res.json().catch(() => null)) as {
      errcode?: number;
      errmsg?: string;
    } | null;
    if (res.ok && body?.errcode === 0) {
      return { ok: true, detail: "errcode=0" };
    }
    return {
      ok: false,
      detail: `errcode=${body?.errcode ?? "unknown"} errmsg=${body?.errmsg ?? `HTTP ${res.status}`}`,
    };
  } catch (error) {
    return {
      ok: false,
      detail: `REQUEST_FAILED ${error instanceof Error ? error.name === "AbortError" ? "timeout" : error.message : String(error)}`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function main(): Promise<void> {
  let failed = 0;
  let warned = 0;
  const urls = new Map<TargetName, string>();

  for (const target of TARGETS) {
    const raw = process.env[target.envName]?.trim() || "";
    if (!raw) {
      if (target.required) {
        console.log(`[WARN] ${target.id} (${target.envName}): 未配置（${target.label}）`);
        warned += 1;
      } else {
        console.log(`[SKIP] ${target.id} (${target.envName}): 未配置`);
      }
      continue;
    }
    if (PLACEHOLDER_PATTERN.test(raw) || !WECOM_URL_PATTERN.test(raw)) {
      console.log(`[FAIL] ${target.id} (${target.envName}): URL 格式不符合企业微信群机器人 Webhook`);
      failed += 1;
      continue;
    }
    urls.set(target.id, raw);
    console.log(`[PASS] ${target.id} (${target.envName}): 已配置（${target.label}）`);
  }

  const mainUrl = urls.get("main");
  const alertsUrl = urls.get("alerts");
  if (mainUrl && alertsUrl && mainUrl === alertsUrl) {
    console.log("[WARN] alerts 与 main 使用同一 Webhook：告警群会被视为未配置");
    warned += 1;
  }
  const seen = new Map<string, TargetName>();
  for (const [id, url] of urls) {
    const prev = seen.get(url);
    if (prev) {
      console.log(`[WARN] ${id} 与 ${prev} 使用相同 Webhook，发送时会去重只发一次`);
      warned += 1;
    } else {
      seen.set(url, id);
    }
  }

  if (shouldSend) {
    for (const [id, url] of urls) {
      if (id === "alerts" && mainUrl === url) continue;
      const result = await sendTest(id, url);
      console.log(`[${result.ok ? "PASS" : "FAIL"}] ${id} 测试发送: ${result.detail}`);
      if (!result.ok) failed += 1;
    }
  } else {
    console.log("未发送测试消息；如需验证机器人是否停用（93004），执行: npm run check:wecom -- --send");
  }

  if (failed > 0) {
    process.exitCode = 1;
    console.log(`检查完成：${failed} 项失败，${warned} 项警告`);
  } else {
    console.log(`检查完成：0 项失败，${warned} 项警告`);
  }
}

main().catch((error) => {
  console.error("[check-wecom] 执行失败:", error);
  process.exitCode = 1;
});
