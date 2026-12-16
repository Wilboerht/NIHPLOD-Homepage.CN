/**
 * 请求来源判断工具
 *
 * 用于区分浏览器请求与原生小程序请求，避免小程序 wx.request 携带的
 * `https://servicewechat.com/...` Referer 被误判为浏览器来源而触发 CSRF 拦截。
 */

const WECHAT_MINIPROGRAM_REFERER_HOST = "servicewechat.com";

export function isWechatMiniProgramReferer(referer: string | null): boolean {
  if (!referer) return false;
  try {
    const url = new URL(referer);
    return (
      url.protocol === "https:" &&
      url.hostname === WECHAT_MINIPROGRAM_REFERER_HOST
    );
  } catch {
    return false;
  }
}

/**
 * 是否携带浏览器来源头。
 *
 * - 任何 Origin 头都视为浏览器来源（跨站/同源均需要走 CSRF 校验）。
 * - Referer 为 `https://servicewechat.com/...` 且无 Origin 时视为小程序原生请求。
 * - 其余非空 Referer 视为浏览器来源。
 */
export function hasBrowserOrigin(request: Request): boolean {
  if (request.headers.get("origin")) return true;
  const referer = request.headers.get("referer");
  if (!referer) return false;
  return !isWechatMiniProgramReferer(referer);
}
