/**
 * 用户资料 API
 * GET /api/user/profile - 获取用户资料
 * PUT /api/user/profile - 更新用户资料
 */
import { NextRequest, NextResponse, after } from "next/server";
import { unstable_cache, revalidateTag } from "next/cache";
import { prisma } from "@/lib/prisma";
import { verifyUserAuth, withUserAuth } from "@/lib/auth";
import { getConsentStatus } from "@/lib/consent-status";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { isAllowedAvatarUrl, updateProfileSchema } from "@/lib/profile-schema";
import {
  checkNicknameContent,
  NICKNAME_BANNED_MESSAGE,
  NICKNAME_INVALID_CHARS_MESSAGE,
} from "@/lib/nickname-policy";
import { auditNicknameBlocked, auditNicknameChange } from "@/lib/nickname-audit";
import { processAndSaveAvatar, validateFileBuffer } from "@/lib/upload";
import { rateLimit } from "@/lib/ratelimit";
import { BODY_LIMITS } from "@/lib/body-limits";
import {
  invalidJsonResponse,
  isBodyTooLargeError,
  isInvalidJsonError,
  payloadTooLargeResponse,
  readFormDataBody,
  readJsonBody,
} from "@/lib/request-body";
import { isSpentProofMultipartTooLarge } from "@/lib/spent-adjustment-files";
import { apiConsole } from "@/lib/logger";
import { sendProfileUpdateWebhook, normalizeGender } from "@/lib/profile-webhook";
import { cleanupAvatarUpload, prepareAvatarReplacement } from "@/lib/avatar-assets";
import { normalizeMembershipLevel } from "@/lib/membership";

// 用户资料缓存标签（静态标签，资料更新时统一失效）
const USER_PROFILE_TAG = "user-profile";

/** 头像上传限制：与前端、OAuth 端点保持一致 */
const MAX_AVATAR_SIZE = 5 * 1024 * 1024;
const ALLOWED_AVATAR_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function legalConsentRequiredResponse() {
  return NextResponse.json(
    {
      success: false,
      error: {
        code: "CONSENT_REQUIRED",
        message: "请先完成隐私政策和服务条款同意",
        consentUri: "/consent",
      },
    },
    { status: 403 }
  );
}

/**
 * 获取用户资料（带 Next.js 服务端缓存）
 * 缓存 30 秒，用户资料更新时通过 revalidateTag 失效
 */
const getCachedUserProfile = unstable_cache(
  async (userId: string) => {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        phone: true,
        nickname: true,
        avatar: true,
        birthday: true,
        birthdayLocked: true,
        gender: true,
        membershipLevel: true,
        password: true,
        createdAt: true,
      },
    });

    if (!user) return null;

    return {
      id: user.id,
      phone: user.phone,
      nickname: user.nickname,
      avatar: user.avatar,
      birthday: user.birthday?.toISOString() ?? null,
      birthdayLocked: user.birthdayLocked,
      gender: user.gender,
      membershipLevel: normalizeMembershipLevel(user.membershipLevel) ?? "REGULAR",
      hasPassword: Boolean(user.password),
      createdAt: user.createdAt,
    };
  },
  ["user-profile"],
  { revalidate: 30, tags: [USER_PROFILE_TAG] }
);

// GET - 获取用户资料
export const dynamic = "force-dynamic";

export const GET = withUserAuth(async (request: NextRequest, payload) => {
  try {
    const user = await getCachedUserProfile(payload.id);

    if (!user) {
      return NextResponse.json(
        { success: false, error: { code: "USER_NOT_FOUND", message: "用户不存在" } },
        { status: 404 }
      );
    }

    const consent = await getConsentStatus(payload.id);
    if (consent.required) {
      return NextResponse.json({
        success: true,
        data: {
          user: {
            id: user.id,
            phone: user.phone,
            nickname: user.nickname,
            avatar: user.avatar,
            birthdayLocked: user.birthdayLocked,
            membershipLevel: normalizeMembershipLevel(user.membershipLevel) ?? "REGULAR",
          },
        },
      });
    }

    return NextResponse.json({
      success: true,
      data: { user },
    });
  } catch (error) {
    apiConsole.error("[GetProfile] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
});

// PUT - 更新用户资料
export const PUT = withUserAuth(async (request: NextRequest, payload) => {
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    const consent = await getConsentStatus(payload.id);
    if (consent.required) return legalConsentRequiredResponse();

    const body = await readJsonBody(request, BODY_LIMITS.authJson);

    // 昵称内容风控：在 schema 校验前显式检查，便于写审计/告警并返回明确错误码
    const rawNickname = (body as { nickname?: unknown } | null)?.nickname;
    if (typeof rawNickname === "string" && rawNickname.trim()) {
      const nicknameCheck = checkNicknameContent(rawNickname);
      if (!nicknameCheck.ok) {
        const nicknameLimit = await rateLimit(`user:${payload.id}`, "nickname-change");
        if (!nicknameLimit.success) {
          return NextResponse.json(
            {
              success: false,
              error: { code: "RATE_LIMITED", message: "昵称修改过于频繁，请稍后再试" },
            },
            { status: 429 }
          );
        }
        await auditNicknameBlocked({
          request,
          userId: payload.id,
          source: "profile_update",
          reason: nicknameCheck.reason,
          category: nicknameCheck.category,
        });
        return NextResponse.json(
          {
            success: false,
            error: {
              code: "NICKNAME_REJECTED",
              message:
                nicknameCheck.reason === "invalid_chars"
                  ? NICKNAME_INVALID_CHARS_MESSAGE
                  : NICKNAME_BANNED_MESSAGE,
            },
          },
          { status: 400 }
        );
      }
    }

    const result = updateProfileSchema.safeParse(body);
    if (!result.success) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_PARAMS", message: result.error.issues[0]?.message || "参数错误" },
        },
        { status: 400 }
      );
    }

    const { nickname, avatar, birthday, gender } = result.data;

    // 更新前读取旧值，用于判断资料是否实际变更（无实际变更不触发 webhook）
    const previous = await prisma.user.findUnique({
      where: { id: payload.id },
      select: { nickname: true, avatar: true, birthday: true, birthdayLocked: true, gender: true },
    });

    if (!previous) {
      return NextResponse.json(
        { success: false, error: { code: "USER_NOT_FOUND", message: "用户不存在" } },
        { status: 404 }
      );
    }

    // 昵称实际变更才消耗改名配额（避免客户端全量回写未变昵称时误伤其他字段保存）
    const nicknameChanged = nickname !== undefined && (nickname || null) !== previous.nickname;
    if (nicknameChanged) {
      const nicknameLimit = await rateLimit(`user:${payload.id}`, "nickname-change");
      if (!nicknameLimit.success) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "RATE_LIMITED", message: "昵称修改过于频繁，请稍后再试" },
          },
          { status: 429 }
        );
      }
    }

    // 头像只允许自有域名/OSS/站内路径，禁止任意外链（防追踪像素与子站加载风险）。
    // 未变更的存量值（历史微信/抖音外链）放行回显，避免客户端 read-modify-write 被误拒。
    const avatarChanged = avatar !== undefined && (avatar || null) !== previous.avatar;
    if (avatarChanged && avatar && !isAllowedAvatarUrl(avatar)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_AVATAR", message: "头像地址不合法" } },
        { status: 400 }
      );
    }

    // 生日锁定：生日是生日积分发放依据，首次设置后锁定，修改需人工客服解锁。
    // 仅以 birthdayLocked 为准：管理员解锁后即使已存在生日，也允许用户修改一次。
    if (birthday !== undefined && previous.birthdayLocked) {
      const targetValue = birthday === "" ? null : birthday;
      const unchanged = (previous.birthday?.getTime() ?? null) === (targetValue?.getTime() ?? null);
      if (!unchanged) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "BIRTHDAY_LOCKED", message: "生日已锁定，如需修改请联系客服" },
          },
          { status: 403 }
        );
      }
    }

    // 生日首次设置（此前未设置且未锁定）才需要并发安全的条件写认领：
    // 防止两个并发请求都通过上方的读-检-写检查后互相覆盖（等效绕过锁定）。
    // 已设置后提交相同值走下方常规更新（上方锁检查已放行"值未变"的情况）。
    const settingNewBirthday =
      birthday !== undefined && birthday !== "" && !previous.birthday && !previous.birthdayLocked;
    if (settingNewBirthday) {
      const claim = await prisma.user.updateMany({
        where: { id: payload.id, birthday: null, birthdayLocked: false },
        data: { birthday, birthdayLocked: true },
      });
      if (claim.count === 0) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "BIRTHDAY_LOCKED", message: "生日已锁定，如需修改请联系客服" },
          },
          { status: 403 }
        );
      }
    }

    const updateData = {
      ...(nickname !== undefined && { nickname: nickname || null }),
      ...(avatar !== undefined && { avatar: avatar || null }),
      // 首次设置已在上方条件写认领；其余生日场景（清除 "" / 同值提交）按原语义处理
      ...(birthday !== undefined &&
        !settingNewBirthday && {
          birthday: birthday === "" ? null : birthday,
          birthdayLocked: birthday === "" ? previous.birthdayLocked : true,
        }),
      // 性别不锁定：null 表示清除（保密）
      ...(gender !== undefined && { gender }),
    };
    const select = {
      id: true,
      phone: true,
      nickname: true,
      avatar: true,
      birthday: true,
      birthdayLocked: true,
      gender: true,
    } as const;
    const user =
      avatar !== undefined
        ? await prisma.$transaction(async (tx) => {
            await prepareAvatarReplacement(tx, {
              userId: payload.id,
              nextAvatar: avatar || null,
            });
            return tx.user.update({
              where: { id: payload.id, status: { not: "DELETED" } },
              data: updateData,
              select,
            });
          })
        : await prisma.user.update({
            where: { id: payload.id, status: { not: "DELETED" } },
            data: updateData,
            select,
          });

    // 资料变更后立即失效缓存：{ expire: 0 } 表示下一次请求阻塞重取（不返回陈旧数据），
    // 保证前端保存后紧跟的 refreshUser 能读到新值（"max" 会先把旧资料再服务一次）
    revalidateTag(USER_PROFILE_TAG, { expire: 0 });

    if (nicknameChanged) {
      await auditNicknameChange({
        request,
        userId: payload.id,
        oldNickname: previous.nickname,
        newNickname: user.nickname,
        source: "profile_update",
      });
    }

    // 昵称/头像/生日/性别有实际变更时，向已授权且配置 webhookUri 的子项目推送 profile_update
    // 事件（fire-and-forget：after 注册保证响应返回后执行，失败不影响本次响应）
    const profileChanged =
      !previous ||
      previous.nickname !== user.nickname ||
      previous.avatar !== user.avatar ||
      (previous.birthday?.getTime() ?? null) !== (user.birthday?.getTime() ?? null) ||
      (previous.gender ?? null) !== (user.gender ?? null);
    if (profileChanged) {
      const snapshot = {
        nickname: user.nickname,
        avatar: user.avatar,
        birthday: user.birthday?.toISOString() ?? null,
        gender: normalizeGender(user.gender),
      };
      try {
        after(() => sendProfileUpdateWebhook(payload.id, snapshot));
      } catch {
        // 非请求场景（测试等无 request scope）：降级为 fire-and-forget promise
        void sendProfileUpdateWebhook(payload.id, snapshot);
      }
    }

    return NextResponse.json({ success: true, data: { user } });
  } catch (error) {
    if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
    if (isInvalidJsonError(error)) return invalidJsonResponse();
    apiConsole.error("[UpdateProfile] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500 }
    );
  }
});

// POST - 上传头像 (直接存为本地文件或 OSS)
export async function POST(request: NextRequest) {
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    // 1. 验证身份
    const payload = await verifyUserAuth(request);
    if (!payload) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "请先登录" } },
        { status: 401 }
      );
    }

    // 2. 用户级上传限流（与消费补录凭证上传同一口径，防滥用）
    const consent = await getConsentStatus(payload.id);
    if (consent.required) return legalConsentRequiredResponse();

    const limitResult = await rateLimit(`user-upload:${payload.id}`, "default", {
      maxRequests: 20,
      windowMs: 60 * 1000,
    });
    if (!limitResult.success) {
      return NextResponse.json(
        { success: false, error: { code: "RATE_LIMITED", message: "上传过于频繁，请稍后再试" } },
        { status: 429 }
      );
    }

    // 3. 解析 multipart 前先按 Content-Length 粗筛，避免超大请求体完整缓冲进内存
    if (isSpentProofMultipartTooLarge(request.headers.get("content-length"))) {
      return NextResponse.json(
        { success: false, error: { code: "FILE_TOO_LARGE", message: "文件过大" } },
        { status: 413 }
      );
    }

    // 4. 获取上传文件
    const formData = await readFormDataBody(request, BODY_LIMITS.imageUpload);
    const file = formData.get("file") as File | null;

    if (!file) {
      return NextResponse.json(
        { success: false, error: { code: "NO_FILE", message: "请选择要上传的头像" } },
        { status: 400 }
      );
    }

    // 5. 验证文件（头像统一 5MB，与前端/OAuth 端点一致）
    if (file.size > MAX_AVATAR_SIZE) {
      return NextResponse.json(
        { success: false, error: { code: "FILE_TOO_LARGE", message: "图片大小不能超过 5MB" } },
        { status: 413 }
      );
    }
    // 6. 读取内容并处理；客户端 MIME 仅作提示，真实类型以 magic bytes 为准
    const buffer = Buffer.from(await file.arrayBuffer());

    // 6.1 通过 magic bytes 检测真实文件类型
    const fileTypeResult = await validateFileBuffer(buffer);
    if (!fileTypeResult.valid) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_FILE", message: fileTypeResult.error || "不支持的文件类型" },
        },
        { status: 400 }
      );
    }

    // 6.2 头像场景仅接受 JPG/PNG/WebP（拒绝 SVG/GIF/PDF 等）
    if (!ALLOWED_AVATAR_TYPES.has(fileTypeResult.detectedType ?? "")) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_FILE", message: "头像仅支持 JPG / PNG / WebP 图片" },
        },
        { status: 400 }
      );
    }

    // 安全清理文件名
    const safeName = file.name
      .replace(/\\/g, "/")
      .replace(/^.*[\\/]/, "")
      .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]/g, "_")
      .replace(/_{2,}/g, "_")
      .substring(0, 200);

    // 使用头像专用管线（512px / q80 / 无派生文件）
    const result = await processAndSaveAvatar(buffer, safeName || "avatar");

    // 7. 同事务登记新头像、更新资料并把旧头像纳入可靠删除队列
    const { updatedUser, previousAvatar } = await prisma
      .$transaction(async (tx) => {
        const replacement = await prepareAvatarReplacement(tx, {
          userId: payload.id,
          nextAvatar: result.url,
          newUpload: result,
        });
        const updatedUser = await tx.user.update({
          where: { id: payload.id },
          data: { avatar: result.url },
          select: { nickname: true, avatar: true, birthday: true, gender: true, phone: true },
        });
        return { updatedUser, previousAvatar: replacement.previousAvatar };
      })
      .catch(async (error) => {
        await cleanupAvatarUpload(result);
        throw error;
      });

    // 头像变更后立即失效缓存（{ expire: 0 }：下一次请求阻塞重取，不返回陈旧数据）
    revalidateTag(USER_PROFILE_TAG, { expire: 0 });

    // 头像实际变更后向已授权子项目推送 profile_update（快照含新头像，
    // 与 PUT 同样的 fire-and-forget 模式，失败不影响上传响应）
    if (previousAvatar !== updatedUser.avatar) {
      const snapshot = {
        nickname: updatedUser.nickname,
        avatar: updatedUser.avatar,
        birthday: updatedUser.birthday?.toISOString() ?? null,
        gender: normalizeGender(updatedUser.gender),
        phone: updatedUser.phone,
      };
      try {
        after(() => sendProfileUpdateWebhook(payload.id, snapshot));
      } catch {
        // 非请求场景（测试等无 request scope）：降级为 fire-and-forget promise
        void sendProfileUpdateWebhook(payload.id, snapshot);
      }
    }

    return NextResponse.json({
      success: true,
      data: {
        url: result.url,
      },
    });
  } catch (error) {
    if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
    apiConsole.error("[UploadAvatar] 异常:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "头像上传失败" } },
      { status: 500 }
    );
  }
}
