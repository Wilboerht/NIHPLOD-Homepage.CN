export interface AdminTotpState {
  totpEnabled: boolean;
  totpSecret?: string | null;
  totpResetRequired?: boolean | null;
}

/** 管理员 TOTP 是否处于可实际用于登录/高风险操作/SSO 的完整状态。 */
export function isAdminTotpReady(admin: AdminTotpState): boolean {
  return admin.totpEnabled && Boolean(admin.totpSecret) && !admin.totpResetRequired;
}
