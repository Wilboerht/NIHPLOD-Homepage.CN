/**
 * API Schema 定义
 */
import { z } from "zod";

// 管理员登录请求 Schema
export const AdminLoginSchema = z.object({
  email: z
    .string()
    .trim()
    .email("请输入有效的邮箱地址")
    .max(254, "邮箱地址过长")
    .transform((value) => value.toLowerCase()),
  // 登录只校验非空：密码强度规则（passwordSchema）仅用于创建/修改密码，
  // 否则弱密码会在登录口被 400 拦截，既不记录失败也不计入锁定。
  password: z.string().min(1, "请输入密码"),
  // 新建管理员/管理员重置密码后，首次登录必须同时提交新密码
  newPassword: z.string().min(1, "请输入新密码").max(256, "新密码过长").optional(),
  // 兼容 6 位 TOTP 动态码与 6-20 位字母数字备用码（备用码为 16 位 hex）
  totpCode: z
    .string()
    .trim()
    .min(6, "验证码至少 6 位")
    .max(64, "验证码过长")
    .regex(/^[0-9A-Za-z]+$/, "验证码只能包含字母和数字")
    .optional(),
});
