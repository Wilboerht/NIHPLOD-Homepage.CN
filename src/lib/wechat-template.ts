/**
 * 微信模板消息发送逻辑
 *
 * 被以下路由复用：
 * - /api/internal/wechat/send-template (旧版，兼容 INTERNAL_API_SECRET)
 * - /api/v1/internal/wechat/send-template (新版，签名鉴权)
 */
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { getWechatAccessToken, invalidateWechatAccessToken } from "@/lib/wechat";

/**
 * 发送公众号模板消息（15s 超时），40001/42001（token 被微信作废）时
 * 清缓存重取 token 并重试一次，避免重试期间持续使用已失效的缓存 token。
 * 网络/超时异常向上抛出，由各发送函数统一映射错误。
 */
async function postWechatTemplate(
  payload: Record<string, unknown>
): Promise<{ errcode?: number; errmsg?: string }> {
  const post = async (accessToken: string) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const wxResponse = await fetch(
        `https://api.weixin.qq.com/cgi-bin/message/template/send?access_token=${accessToken}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }
      );
      return (await wxResponse.json()) as { errcode?: number; errmsg?: string };
    } finally {
      clearTimeout(timeout);
    }
  };

  let data = await post(await getWechatAccessToken());
  if (data.errcode === 40001 || data.errcode === 42001) {
    await invalidateWechatAccessToken();
    data = await post(await getWechatAccessToken());
  }
  return data;
}

/** 微信模板 thing 字段上限 20 字符，超长会被微信 47003 拒绝 */
function truncateTemplateValue(value: string, max = 20): string {
  return Array.from(value).slice(0, max).join("");
}

export interface SendTemplateMessageInput {
  userId: string;
  score: number;
  primaryConcern: string;
  reportUrl: string;
}

export interface SendSpentAdjustmentMessageInput {
  userId: string;
  status: "APPROVED" | "REJECTED" | "UNDONE";
  orderNo: string;
  reviewAmount?: number;
  reviewNote?: string;
}

export interface SendTemplateMessageResult {
  success: boolean;
  sent: boolean;
  reason?: string;
  error?: {
    code: string;
    message: string;
    providerCode?: number;
  };
}

/**
 * 代子站发送微信模板消息
 */
export async function sendWechatTemplateMessage(
  input: SendTemplateMessageInput
): Promise<SendTemplateMessageResult> {
  const { userId, score, primaryConcern, reportUrl } = input;

  // 1. 查询用户微信 OpenID（同时校验账户状态：封禁/冻结用户不再发送消息）
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { wechatOpenId: true, phone: true, status: true },
  });

  if (!user?.wechatOpenId) {
    return {
      success: true,
      sent: false,
      reason: "用户未绑定微信",
    };
  }

  if (user.status !== "ACTIVE") {
    return {
      success: true,
      sent: false,
      reason: "用户账户不可用",
    };
  }

  // 2. 获取 AccessToken（预取以区分 token 配置/获取失败；发送时 postWechatTemplate 复用缓存并处理失效重试）
  try {
    await getWechatAccessToken();
  } catch (error) {
    apiConsole.error("[WechatInternal] 获取 AccessToken 失败:", error);
    return {
      success: false,
      sent: false,
      error: { code: "WECHAT_TOKEN_ERROR", message: "获取微信 AccessToken 失败" },
    };
  }

  // 3. 发送模板消息
  const templateId = process.env.WECHAT_TEMPLATE_ID;
  if (!templateId) {
    apiConsole.error("[WechatInternal] WECHAT_TEMPLATE_ID 未配置");
    return {
      success: false,
      sent: false,
      error: { code: "CONFIG_ERROR", message: "模板 ID 未配置" },
    };
  }

  const payload = {
    touser: user.wechatOpenId,
    template_id: templateId,
    url: reportUrl,
    topcolor: "#171717",
    data: {
      result: { value: "深度面部分析已完成", color: "#171717" },
      score: { value: score.toString(), color: "#d97706" },
      concern: { value: truncateTemplateValue(primaryConcern, 20), color: "#dc2626" },
      time: {
        value: new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }),
        color: "#6b7280",
      },
      remark: {
        value: "点击本卡片立即查看您的详细数字分析大屏及抗老护肤建议。",
        color: "#059669",
      },
    },
  };

  try {
    const wxData = await postWechatTemplate(payload);

    if (wxData.errcode === 0) {
      apiConsole.info(
        `[WechatInternal] 模板消息发送成功: ${user.phone?.slice(0, 3)}****${user.phone?.slice(-4)}`
      );
      return {
        success: true,
        sent: true,
      };
    }

    apiConsole.error("[WechatInternal] 微信模板消息发送失败:", wxData);
    return {
      success: false,
      sent: false,
      error: {
        code: "WECHAT_API_ERROR",
        message: wxData.errmsg || "发送失败",
        providerCode: wxData.errcode,
      },
    };
  } catch (error) {
    apiConsole.error("[WechatInternal] 微信请求异常:", error);
    return {
      success: false,
      sent: false,
      error: { code: "WECHAT_REQUEST_ERROR", message: "微信请求超时或失败" },
    };
  }
}

/**
 * 发送消费补录审核结果微信模板消息（仅已绑定微信的用户生效）
 * 模板 ID 通过 WECHAT_TEMPLATE_ID_SPENT_ADJUSTMENT 配置；
 * 未配置时优雅降级（返回 sent: false），不阻断审核主流程。
 */
export type SkinLifecycleTemplateType =
  "retest" | "lifecycle_day1" | "lifecycle_day3" | "lifecycle_day7" | "season_change";

export interface SkinLifecycleMessageInput {
  templateType: SkinLifecycleTemplateType;
  userId: string;
  reportUrl?: string;
  feedbackUrl?: string;
  recommendUrl?: string;
  productName?: string;
  season?: string;
}

const LIFECYCLE_TEMPLATE_IDS: Record<SkinLifecycleTemplateType, string> = {
  retest: "WECHAT_TEMPLATE_ID_RETEST_REMINDER",
  lifecycle_day1: "WECHAT_TEMPLATE_ID_LIFECYCLE_DAY1",
  lifecycle_day3: "WECHAT_TEMPLATE_ID_LIFECYCLE_DAY3",
  lifecycle_day7: "WECHAT_TEMPLATE_ID_LIFECYCLE_DAY7",
  season_change: "WECHAT_TEMPLATE_ID_SEASON_CHANGE",
};

export async function sendWechatLifecycleTemplateMessage(
  input: SkinLifecycleMessageInput
): Promise<SendTemplateMessageResult> {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { wechatOpenId: true, status: true },
  });
  if (!user?.wechatOpenId) {
    return { success: true, sent: false, reason: "用户未绑定微信" };
  }
  if (user.status !== "ACTIVE") {
    return { success: true, sent: false, reason: "用户账户不可用" };
  }

  const templateId = process.env[LIFECYCLE_TEMPLATE_IDS[input.templateType]]?.trim();
  if (!templateId) {
    return { success: true, sent: false, reason: "公众号生命周期模板未配置" };
  }
  const content = {
    retest: ["AI 肤质复测提醒", "距上次测肤已28天，建议复测了解现状"],
    lifecycle_day1: ["AI 测肤报告回顾", "查看您的报告与护理建议"],
    lifecycle_day3: ["专属护肤建议", input.productName || "查看您的护肤建议"],
    lifecycle_day7: ["使用反馈邀请", "欢迎分享您的使用感受"],
    season_change: [`${input.season || "换季"}护肤提醒`, "查看当季护肤建议"],
  }[input.templateType];
  const targetUrl =
    input.recommendUrl ||
    input.reportUrl ||
    input.feedbackUrl ||
    `${process.env.NEXT_PUBLIC_ADVISOR_URL || "https://smart.nihplod.cn"}/`;

  try {
    const wxData = await postWechatTemplate({
      touser: user.wechatOpenId,
      template_id: templateId,
      url: targetUrl,
      data: {
        thing1: { value: truncateTemplateValue(content[0], 20) },
        thing2: { value: truncateTemplateValue(content[1], 20) },
        time3: {
          value: new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }),
        },
      },
    });
    if (wxData.errcode === 0) return { success: true, sent: true };
    return {
      success: false,
      sent: false,
      error: {
        code: "WECHAT_API_ERROR",
        message: wxData.errmsg || "发送失败",
        providerCode: wxData.errcode,
      },
    };
  } catch {
    return {
      success: false,
      sent: false,
      error: { code: "WECHAT_REQUEST_ERROR", message: "微信请求超时或失败" },
    };
  }
}

export async function sendSpentAdjustmentReviewMessage(
  input: SendSpentAdjustmentMessageInput
): Promise<SendTemplateMessageResult> {
  const { userId, status, orderNo, reviewAmount, reviewNote } = input;

  // 1. 查询用户微信 OpenID（同时校验账户状态）
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { wechatOpenId: true, status: true },
  });

  if (!user?.wechatOpenId) {
    return { success: true, sent: false, reason: "用户未绑定微信" };
  }

  if (user.status !== "ACTIVE") {
    return { success: true, sent: false, reason: "用户账户不可用" };
  }

  // 2. 获取 AccessToken（预取以区分 token 配置/获取失败；发送由 postWechatTemplate 复用缓存并处理失效重试）
  try {
    await getWechatAccessToken();
  } catch (error) {
    apiConsole.error("[SpentAdjustment] 获取 AccessToken 失败:", error);
    return {
      success: false,
      sent: false,
      error: { code: "WECHAT_TOKEN_ERROR", message: "获取微信 AccessToken 失败" },
    };
  }

  // 3. 模板 ID
  const templateId = process.env.WECHAT_TEMPLATE_ID_SPENT_ADJUSTMENT;
  if (!templateId) {
    apiConsole.warn("[SpentAdjustment] WECHAT_TEMPLATE_ID_SPENT_ADJUSTMENT 未配置，跳过微信通知");
    return {
      success: true,
      sent: false,
      reason: "审核结果模板未配置",
    };
  }

  const approved = status === "APPROVED";
  const undone = status === "UNDONE";
  const payload = {
    touser: user.wechatOpenId,
    template_id: templateId,
    topcolor: "#171717",
    data: {
      result: {
        value: undone ? "审核已撤销" : approved ? "审核通过" : "审核未通过",
        color: approved ? "#059669" : "#dc2626",
      },
      // 微信模板 data 字段单值上限 20 字符，超长截断防止 API 报错
      orderNo: { value: orderNo.slice(0, 20), color: "#171717" },
      ...(approved && reviewAmount !== undefined
        ? { amount: { value: `¥${reviewAmount.toLocaleString()}`, color: "#d97706" } }
        : {}),
      remark: {
        // remark 上限 30 字符
        value: (undone
          ? "原审核入账已冲正，等待重新审核。"
          : approved
            ? "历史消费金额已累加，会员等级已按最新金额更新。"
            : (reviewNote ?? "凭证未通过审核，如有疑问请联系客服。")
        ).slice(0, 30),
        color: "#6b7280",
      },
    },
  };

  try {
    const wxData = await postWechatTemplate(payload);

    if (wxData.errcode === 0) {
      apiConsole.info(`[SpentAdjustment] 审核结果模板消息发送成功: userId=${userId}`);
      return { success: true, sent: true };
    }

    apiConsole.error("[SpentAdjustment] 微信模板消息发送失败:", wxData);
    return {
      success: false,
      sent: false,
      error: {
        code: "WECHAT_API_ERROR",
        message: wxData.errmsg || "发送失败",
        providerCode: wxData.errcode,
      },
    };
  } catch (error) {
    apiConsole.error("[SpentAdjustment] 微信请求异常:", error);
    return {
      success: false,
      sent: false,
      error: { code: "WECHAT_REQUEST_ERROR", message: "微信请求超时或失败" },
    };
  }
}

/**
 * 客服代客提交消费补录后通知用户（仅已绑定微信的用户生效）。
 * 模板 ID 通过 WECHAT_TEMPLATE_ID_SPENT_SUBMITTED 配置；
 * 未配置时优雅降级（返回 sent: false），不阻断提交主流程。
 */
export async function sendSpentAdjustmentSubmittedMessage(input: {
  userId: string;
  orderNo: string;
}): Promise<SendTemplateMessageResult> {
  const { userId, orderNo } = input;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { wechatOpenId: true, status: true },
  });

  if (!user?.wechatOpenId) {
    return { success: true, sent: false, reason: "用户未绑定微信" };
  }
  if (user.status !== "ACTIVE") {
    return { success: true, sent: false, reason: "用户账户不可用" };
  }

  const templateId = process.env.WECHAT_TEMPLATE_ID_SPENT_SUBMITTED;
  if (!templateId) {
    apiConsole.warn("[SpentAdjustment] WECHAT_TEMPLATE_ID_SPENT_SUBMITTED 未配置，跳过微信通知");
    return { success: true, sent: false, reason: "代提交模板未配置" };
  }

  try {
    await getWechatAccessToken();
  } catch (error) {
    apiConsole.error("[SpentAdjustment] 获取 AccessToken 失败:", error);
    return {
      success: false,
      sent: false,
      error: { code: "WECHAT_TOKEN_ERROR", message: "获取微信 AccessToken 失败" },
    };
  }

  const payload = {
    touser: user.wechatOpenId,
    template_id: templateId,
    topcolor: "#171717",
    data: {
      result: { value: "已提交待审核", color: "#d97706" },
      orderNo: { value: orderNo.slice(0, 20), color: "#171717" },
      remark: { value: "客服已代您提交，请等待审核结果。", color: "#6b7280" },
    },
  };

  try {
    const wxData = await postWechatTemplate(payload);

    if (wxData.errcode === 0) {
      apiConsole.info(`[SpentAdjustment] 代提交模板消息发送成功: userId=${userId}`);
      return { success: true, sent: true };
    }

    apiConsole.error("[SpentAdjustment] 代提交微信模板消息发送失败:", wxData);
    return {
      success: false,
      sent: false,
      error: {
        code: "WECHAT_API_ERROR",
        message: wxData.errmsg || "发送失败",
        providerCode: wxData.errcode,
      },
    };
  } catch (error) {
    apiConsole.error("[SpentAdjustment] 代提交微信请求异常:", error);
    return {
      success: false,
      sent: false,
      error: { code: "WECHAT_REQUEST_ERROR", message: "微信请求超时或失败" },
    };
  }
}
