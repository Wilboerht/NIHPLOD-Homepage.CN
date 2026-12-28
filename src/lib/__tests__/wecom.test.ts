/**
 * 企业微信 Webhook 分发测试
 * 覆盖：旧 type 兜底（综合管理群 + 运营/招聘群）、同地址去重、部分失败与未配置场景。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/logger", () => ({
  apiConsole: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), log: vi.fn(), debug: vi.fn() },
}));

import {
  formatBaComplaintToWecom,
  formatContactToWecom,
  formatJobApplicationToWecom,
  getWecomTargetConfigState,
  isWecomTargetConfigured,
  resolveWecomTargets,
  resolveWecomTargetsForIds,
  resolveWecomWebhookUrls,
  sendWecomNotification,
  sendWecomNotificationToTarget,
  resetWecomTargetCircuit,
  isWecomPermanentConfigError,
  truncateUtf8Bytes,
  WECOM_MARKDOWN_MAX_BYTES,
} from "@/lib/wecom";
import type { WecomNotificationType } from "@/lib/wecom";

const BOSS = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=boss";
const OPS = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=ops";
const JOBS = "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=jobs";

const fetchMock = vi.fn();

function stubWebhooks(webhooks: { boss?: string; ops?: string; jobs?: string }): void {
  vi.stubEnv("WECOM_BOT_WEBHOOK", webhooks.boss ?? "");
  vi.stubEnv("WECOM_OPS_WEBHOOK", webhooks.ops ?? "");
  vi.stubEnv("WECOM_JOBS_WEBHOOK", webhooks.jobs ?? "");
}

describe("resolveWecomWebhookUrls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("旧 type 兜底默认包含综合管理群；未配置运营/招聘群时不追加", () => {
    stubWebhooks({ boss: BOSS });

    const types: WecomNotificationType[] = [
      "admin",
      "contact",
      "job",
      "points",
      "redemption",
      "ops",
    ];
    for (const type of types) {
      expect(resolveWecomWebhookUrls(type)).toEqual([BOSS]);
    }
  });

  it("运营群接收留言、积分申请、兑换申请", () => {
    stubWebhooks({ boss: BOSS, ops: OPS });

    expect(resolveWecomWebhookUrls("contact")).toEqual([BOSS, OPS]);
    expect(resolveWecomWebhookUrls("points")).toEqual([BOSS, OPS]);
    expect(resolveWecomWebhookUrls("redemption")).toEqual([BOSS, OPS]);
    expect(resolveWecomWebhookUrls("ops")).toEqual([BOSS, OPS]);
    expect(resolveWecomWebhookUrls("admin")).toEqual([BOSS]);
    expect(resolveWecomWebhookUrls("job")).toEqual([BOSS]);
  });

  it("招聘群接收求职申请，综合管理群同时保留", () => {
    stubWebhooks({ boss: BOSS, jobs: JOBS });

    expect(resolveWecomWebhookUrls("job")).toEqual([BOSS, JOBS]);
    expect(resolveWecomWebhookUrls("contact")).toEqual([BOSS]);
  });

  it("运营群与综合管理群配置相同地址时去重", () => {
    stubWebhooks({ boss: BOSS, ops: BOSS, jobs: BOSS });

    expect(resolveWecomWebhookUrls("contact")).toEqual([BOSS]);
    expect(resolveWecomWebhookUrls("job")).toEqual([BOSS]);
  });
});

describe("sendWecomNotification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue({ json: async () => ({ errcode: 0 }) });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("按路由向综合管理群与运营群发送同一内容", async () => {
    stubWebhooks({ boss: BOSS, ops: OPS });

    const result = await sendWecomNotification("hello", "points");

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([BOSS, OPS]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body as string).markdown.content).toBe("hello");
  });

  it("未配置任何 webhook 时返回失败且不请求", async () => {
    stubWebhooks({});

    const result = await sendWecomNotification("hello", "admin");

    expect(result.success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("任一目标失败时返回失败并携带错误", async () => {
    stubWebhooks({ boss: BOSS, ops: OPS });
    fetchMock
      .mockResolvedValueOnce({ json: async () => ({ errcode: 0 }) })
      .mockResolvedValueOnce({ json: async () => ({ errcode: 93000, errmsg: "invalid" }) });

    const result = await sendWecomNotification("hello", "contact");

    expect(result.success).toBe(false);
    expect(result.error).toContain("invalid");
  });
});

describe("resolveWecomTargets", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("同 URL 去重时保留首个角色（main 优先于 ops/jobs）", () => {
    stubWebhooks({ boss: BOSS, jobs: BOSS });

    expect(resolveWecomTargets("job")).toEqual([{ id: "main", url: BOSS }]);
  });

  it("技术告警群与综合管理群使用同一 URL 时视为未配置，防止系统告警回到 main", () => {
    stubWebhooks({ boss: BOSS });
    vi.stubEnv("WECOM_ALERTS_WEBHOOK", BOSS);

    expect(isWecomTargetConfigured("alerts")).toBe(false);
    expect(resolveWecomTargetsForIds(["alerts"])).toEqual([]);
  });
});

describe("sendWecomNotificationToTarget", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue({ json: async () => ({ errcode: 0 }) });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetWecomTargetCircuit();
  });

  it("按角色只向对应 webhook 发送", async () => {
    stubWebhooks({ boss: BOSS, ops: OPS, jobs: JOBS });

    const result = await sendWecomNotificationToTarget("hello", "jobs");

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(JOBS);
  });

  it("目标角色未配置时返回失败且不请求（错误文案可被识别为不可重试）", async () => {
    stubWebhooks({ boss: BOSS });

    const result = await sendWecomNotificationToTarget("hello", "ops");

    expect(result.success).toBe(false);
    expect(result.error).toContain("not configured");
    expect(result.retryable).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("企业微信 93004（webhook is stopped）标记为永久配置错误并熔断目标", async () => {
    stubWebhooks({ boss: BOSS });
    vi.stubEnv("WECOM_ALERTS_WEBHOOK", "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=alerts");
    fetchMock.mockResolvedValue({
      json: async () => ({ errcode: 93004, errmsg: "webhook is stopped, hint: abc" }),
    });

    const first = await sendWecomNotificationToTarget("alert", "alerts");
    expect(first.success).toBe(false);
    expect(first.retryable).toBe(false);
    expect(first.errorCode).toBe(93004);
    expect(first.error).toContain("webhook is stopped");

    const second = await sendWecomNotificationToTarget("alert2", "alerts");
    expect(second.success).toBe(false);
    expect(second.retryable).toBe(false);
    expect(second.error).toContain("熔断");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("isWecomPermanentConfigError 识别 stopped/invalid 配置错误与瞬时错误", () => {
    expect(isWecomPermanentConfigError("webhook is stopped", 93004)).toBe(true);
    expect(isWecomPermanentConfigError("invalid webhook url", 93000)).toBe(true);
    expect(isWecomPermanentConfigError("request timeout", undefined)).toBe(false);
    expect(isWecomPermanentConfigError("system busy", 45009)).toBe(false);
  });
});

describe("长内容 4096 字节保护", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue({ json: async () => ({ errcode: 0 }) });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("truncateUtf8Bytes：未超限原样返回", () => {
    expect(truncateUtf8Bytes("你好 hello", 100)).toBe("你好 hello");
  });

  it("truncateUtf8Bytes：按字节截断、不切断多字节字符、以省略号收尾", () => {
    const result = truncateUtf8Bytes("中".repeat(2000), 100);

    expect(Buffer.byteLength(result, "utf8")).toBeLessThanOrEqual(100);
    expect(result.endsWith("…")).toBe(true);
    // 不出现切断多字节字符产生的 U+FFFD 替换符
    expect(result).not.toContain(String.fromCharCode(0xfffd));
  });

  it("2000 字纯中文留言的通知整体不超过 4096 字节，并带后台查看提示", () => {
    const content = formatContactToWecom({
      name: "张三",
      phone: "13800138000",
      content: "中".repeat(2000),
      type: "产品咨询",
    });

    expect(Buffer.byteLength(content, "utf8")).toBeLessThanOrEqual(WECOM_MARKDOWN_MAX_BYTES);
    expect(content).toContain("完整内容请前往后台查看");
  });

  it("sendWecomNotification 对任意超长内容做硬截断后再发送", async () => {
    stubWebhooks({ boss: BOSS });

    await sendWecomNotification("中".repeat(5000), "admin");

    const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(Buffer.byteLength(body.markdown.content, "utf8")).toBeLessThanOrEqual(
      WECOM_MARKDOWN_MAX_BYTES
    );
  });
});

describe("formatJobApplicationToWecom", () => {
  it("生成简洁排版与申请详情深链", () => {
    const content = formatJobApplicationToWecom({
      applicationId: "app-1",
      jobId: "job-1",
      name: "李四",
      phone: "13900139000",
      position: "美容顾问",
      location: "上海",
      jobType: "fulltime",
      submittedAt: new Date("2026-12-16T04:30:00.000Z"),
    });

    expect(content).toContain("### 求职申请");
    expect(content).toContain("> **申请人**: 李四");
    expect(content).toContain("> **应聘职位**: 美容顾问（上海 · 全职）");
    expect(content).toContain("https://nihplod.cn/admin/applications");
    expect(content).toContain("application=app-1");
    expect(content).toContain("jobId=job-1");
    expect(content).toContain("[查看简历并处理]");
    expect(content.split("\n").filter((line) => line.startsWith("> **")).length).toBe(4);
  });

  it("缺少地点/类型/申请 ID 时保持兼容", () => {
    const content = formatJobApplicationToWecom({
      name: "李四",
      phone: "13900139000",
      position: "美容顾问",
    });

    expect(content).toContain("> **应聘职位**: 美容顾问\n");
    expect(content).toContain("[查看简历并处理](https://nihplod.cn/admin/applications)");
  });
});

describe("getWecomTargetConfigState", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("未配置目标返回对应环境变量名", () => {
    vi.stubEnv("WECOM_OPS_WEBHOOK", "");

    expect(getWecomTargetConfigState("ops")).toEqual({
      configured: false,
      envName: "WECOM_OPS_WEBHOOK",
      reason: "未配置环境变量 WECOM_OPS_WEBHOOK",
    });
  });

  it("alerts 与综合管理群共用 Webhook 时说明原因", () => {
    vi.stubEnv("WECOM_BOT_WEBHOOK", BOSS);
    vi.stubEnv("WECOM_ALERTS_WEBHOOK", BOSS);

    expect(getWecomTargetConfigState("alerts")).toEqual({
      configured: false,
      envName: "WECOM_ALERTS_WEBHOOK",
      reason: "与综合管理群共用 Webhook，视为未配置",
    });
  });
});

describe("WECOM_REDACT_PII", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("默认脱敏留言与求职手机号", () => {
    const contact = formatContactToWecom({
      name: "张三",
      phone: "13800138000",
      content: "咨询",
    });
    const job = formatJobApplicationToWecom({
      name: "李四",
      phone: "13900139000",
      position: "美容顾问",
    });

    // Markdown 特殊字符会被转义，因此形如 138\*\*\*\*8000
    expect(contact).toContain("138\\*\\*\\*\\*8000");
    expect(contact).not.toContain("13800138000");
    expect(job).toContain("139\\*\\*\\*\\*9000");
    expect(job).not.toContain("13900139000");
  });

  it("显式关闭时保留完整手机号", () => {
    vi.stubEnv("WECOM_REDACT_PII", "false");

    const contact = formatContactToWecom({
      name: "张三",
      phone: "13800138000",
      content: "咨询",
    });
    const job = formatJobApplicationToWecom({
      name: "李四",
      phone: "13900139000",
      position: "美容顾问",
    });

    expect(contact).toContain("13800138000");
    expect(job).toContain("13900139000");
  });

  it("BA 举报联系方式默认按手机号、邮箱或通用标识脱敏", () => {
    const phone = formatBaComplaintToWecom({
      id: "complaint-1",
      contactInfo: "13800138000",
      description: "举报",
      link: "https://example.com/admin/messages",
    });
    const email = formatBaComplaintToWecom({
      id: "complaint-2",
      contactInfo: "reporter@example.com",
      description: "举报",
      link: "https://example.com/admin/messages",
    });
    const wechat = formatBaComplaintToWecom({
      id: "complaint-3",
      contactInfo: "reporter-wechat",
      description: "举报",
      link: "https://example.com/admin/messages",
    });

    expect(phone).not.toContain("13800138000");
    expect(email).toContain("re\\*\\*\\*@example\\.com");
    expect(email).not.toContain("reporter@example.com");
    expect(wechat).toContain("rep\\*\\*\\*\\*hat");
    expect(wechat).not.toContain("reporter-wechat");
  });
});
