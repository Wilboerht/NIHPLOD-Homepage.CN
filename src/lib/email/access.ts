export const EMAIL_ACCOUNT_ROLES = ["admin", "ops", "support", "hr", "finance"] as const;

export type EmailAccountRole = (typeof EMAIL_ACCOUNT_ROLES)[number];

export function canAccessEmailAccount(
  adminRole: string,
  allowedRoles: string[] | null | undefined
): boolean {
  if (adminRole === "owner") return true;
  return Array.isArray(allowedRoles) && allowedRoles.includes(adminRole);
}

export function emailAccountAccessWhere(adminRole: string) {
  return adminRole === "owner" ? {} : { account: { allowedRoles: { has: adminRole } } };
}
