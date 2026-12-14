/**
 * 管理端权限点目录与角色模板（纯常量，客户端/服务端共用）
 *
 * 设计：
 * - 权限点格式 resource:action，服务端以 hasAdminPermission 判定，前端以同样规则渲染。
 * - 命名角色 = 模板权限集合；Admin.permissions 为个人覆盖：
 *   普通条目 = 追加授权，`!权限点` = 从模板中撤销。
 * - owner 恒为全部权限（忽略覆盖），保证不会因覆盖而失去管理能力。
 */

export const ADMIN_PERMISSIONS = [
  "dashboard:read",

  "approvals:request",
  "approvals:review",

  "users:read",
  "users:export",
  "users:sensitive:read",
  "users:write",
  "users:delete",
  "users:security:write",
  "users:phone:request",
  "users:phone:write",
  "users:merge",
  "points:read",
  "points:adjust",

  "products:read",
  "products:write",
  "products:delete",
  "products:batch-delete",

  "categories:read",
  "categories:write",
  "categories:delete",

  "jobs:read",
  "jobs:write",
  "jobs:delete",
  "jobs:batch-delete",

  "articles:read",
  "articles:write",
  "articles:delete",

  "applications:read",
  "applications:write",
  "applications:delete",
  "applications:export",
  "applications:sensitive:read",

  "messages:read",
  "messages:sensitive:read",
  "messages:write",
  "messages:delete",

  "support:conversations:read",
  "support:conversations:write",

  "spent:read",
  "spent:create",
  "spent:review",
  "spent:import",
  "reconciliation:read",

  "gifts:read",
  "gifts:write",
  "redemptions:read",
  "redemptions:fulfill",
  "redemptions:after-sales",
  "redemptions:cancel",

  "audit:read",
  "audit:export",
  "audit:sensitive:read",
  "audit:retention:read",
  "audit:retention:execute",
  "audit:hold",

  "admins:read",
  "admins:write",

  "cron:read",
  "cron:run",

  "webhooks:read",
  "webhooks:write",
  "notifications:read",
  "notifications:write",

  "amap:read",

  "sso:read",
  "sso:write",
  "sso:clients:read",
  "sso:clients:write",

  // 测肤子站（Skin-Advisor）访问授权：
  // 子站管理员账号统一由主站管理，这两个权限点决定谁能进入子站后台。
  "advisor:access",
  "advisor:admin",
  // 主站控制中台内的测肤用户数据查看（账号状态/配额/报告摘要）
  "advisor:users:read",
  // 主站控制中台内的测肤用户写操作（调整配额/禁用启用子站账号）
  "advisor:users:write",
  // 主站控制中台内的测肤子站全局概览/AI 健康
  "advisor:stats:read",
  // 主站控制中台内查看用户完整测肤报告
  "advisor:report:read",
  "advisor:profile:read",

  // BA 证书平台访问授权：
  // ba:access / ba:admin 控制 BA 面板登录；
  // ba:complaints:* 控制主站留言页内的举报查看/处理，不要求能进 BA 面板。
  "ba:access",
  "ba:admin",
  "ba:complaints:read",
  "ba:complaints:write",
  "ba:complaints:delete",
  "ba:complaints:sensitive:read",
  "ba:certificates:read",
  "ba:certificates:download",
  "ba:certificates:submit",
  "ba:certificates:issue",
  "ba:certificates:update",
  "ba:certificates:revoke",
  "ba:certificates:delete",
  "ba:certificates:sensitive:read",

  "legal:read",
  "legal:write",

  "email:read",
  "email:write",
  "email:accounts:write",
  "email:credentials:read",
] as const;

export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

const BA_PERMISSIONS = ADMIN_PERMISSIONS.filter((permission) => permission.startsWith("ba:"));

export const ADMIN_ROLES = ["owner", "admin", "ops", "support", "hr", "finance"] as const;
export type AdminRoleValue = (typeof ADMIN_ROLES)[number];

export const ROLE_LABELS: Record<AdminRoleValue, string> = {
  owner: "主管理员",
  admin: "管理员",
  ops: "运营",
  support: "客服",
  hr: "招聘",
  finance: "财务/审计",
};

/** 权限分组（管理端权限编辑器展示用） */
export const PERMISSION_GROUPS: { group: string; permissions: AdminPermission[] }[] = [
  { group: "仪表盘", permissions: ["dashboard:read"] },
  { group: "审批", permissions: ["approvals:request", "approvals:review"] },
  {
    group: "用户",
    permissions: [
      "users:read",
      "users:export",
      "users:sensitive:read",
      "users:write",
      "users:delete",
      "users:security:write",
      "users:phone:request",
      "users:phone:write",
      "users:merge",
      "points:adjust",
    ],
  },
  {
    group: "产品",
    permissions: ["products:read", "products:write", "products:delete", "products:batch-delete"],
  },
  {
    group: "分类",
    permissions: ["categories:read", "categories:write", "categories:delete"],
  },
  {
    group: "招聘",
    permissions: [
      "jobs:read",
      "jobs:write",
      "jobs:delete",
      "jobs:batch-delete",
      "applications:read",
      "applications:write",
      "applications:delete",
      "applications:export",
      "applications:sensitive:read",
    ],
  },
  {
    group: "内容",
    permissions: ["articles:read", "articles:write", "articles:delete"],
  },
  {
    group: "留言",
    permissions: ["messages:read", "messages:sensitive:read", "messages:write", "messages:delete"],
  },
  {
    group: "客户服务",
    permissions: ["support:conversations:read", "support:conversations:write"],
  },
  {
    group: "消费与积分",
    permissions: [
      "spent:read",
      "spent:create",
      "spent:review",
      "spent:import",
      "reconciliation:read",
      "gifts:read",
      "gifts:write",
      "redemptions:read",
      "redemptions:fulfill",
      "redemptions:after-sales",
      "redemptions:cancel",
      "points:read",
    ],
  },
  {
    group: "系统",
    permissions: [
      "audit:read",
      "audit:export",
      "audit:sensitive:read",
      "audit:retention:read",
      "audit:retention:execute",
      "audit:hold",
      "admins:read",
      "admins:write",
      "cron:read",
      "cron:run",
      "webhooks:read",
      "webhooks:write",
      "notifications:read",
      "notifications:write",
      "amap:read",
    ],
  },
  {
    group: "SSO",
    permissions: ["sso:read", "sso:write", "sso:clients:read", "sso:clients:write"],
  },
  {
    group: "测肤子站",
    permissions: [
      "advisor:access",
      "advisor:admin",
      "advisor:users:read",
      "advisor:users:write",
      "advisor:stats:read",
      "advisor:report:read",
      "advisor:profile:read",
    ],
  },
  {
    group: "BA 证书平台",
    permissions: [
      "ba:access",
      "ba:admin",
      "ba:complaints:read",
      "ba:complaints:write",
      "ba:complaints:delete",
      "ba:complaints:sensitive:read",
      "ba:certificates:read",
      "ba:certificates:download",
      "ba:certificates:submit",
      "ba:certificates:issue",
      "ba:certificates:update",
      "ba:certificates:revoke",
      "ba:certificates:delete",
      "ba:certificates:sensitive:read",
    ],
  },
  {
    group: "法务文档",
    permissions: ["legal:read", "legal:write"],
  },
  {
    group: "邮件服务",
    permissions: ["email:read", "email:write", "email:accounts:write", "email:credentials:read"],
  },
];

export const PERMISSION_LABELS: Record<AdminPermission, string> = {
  "dashboard:read": "仪表盘查看",
  "approvals:request": "发起审批申请",
  "approvals:review": "审批申请（默认仅 owner）",
  "users:read": "用户查看",
  "users:export": "批量导出用户数据（含 PII，默认仅 owner）",
  "users:sensitive:read": "查看完整手机号（敏感，写审计）",
  "users:write": "用户资料/状态/生日/地址/解绑",
  "users:delete": "用户删除（GDPR 匿名化）",
  "users:security:write": "重置密码/设备管理/外部身份绑定",
  "users:phone:request": "发起手机号换绑审批（客服申请，owner 执行）",
  "users:phone:write": "管理员换绑手机号（高风险，非 owner 需审批）",
  "users:merge": "合并重复账户（高风险，非 owner 需审批）",
  "points:read": "全局积分流水查看（财务）",
  "points:adjust": "人工调整积分（资金类）",
  "products:read": "产品查看",
  "products:write": "产品编辑/上下架",
  "products:delete": "产品删除",
  "products:batch-delete": "产品批量删除",
  "categories:read": "分类查看",
  "categories:write": "分类编辑/排序",
  "categories:delete": "分类删除",
  "jobs:read": "职位查看",
  "jobs:write": "职位编辑/发布",
  "jobs:delete": "职位删除",
  "jobs:batch-delete": "职位批量删除",
  "articles:read": "品牌动态文章/专题查看",
  "articles:write": "品牌动态文章/专题编辑与发布",
  "articles:delete": "品牌动态文章/专题删除",
  "applications:read": "简历查看",
  "applications:write": "简历状态/备注/文件夹",
  "applications:delete": "简历删除",
  "applications:export": "导出候选人清单（脱敏，需二次验证）",
  "applications:sensitive:read": "查看候选人完整手机号（敏感，写审计）",
  "messages:read": "留言查看",
  "messages:sensitive:read": "查看留言完整手机号（敏感）",
  "messages:write": "留言备注/标记",
  "messages:delete": "留言删除",
  "support:conversations:read": "顾问会话查看",
  "support:conversations:write": "顾问会话回复/转接/结束",
  "spent:read": "消费补录查看（含凭证）",
  "spent:create": "消费补录代客填写（客服代提交）",
  "spent:review": "消费补录审核/撤销（资金类）",
  "spent:import": "消费记录 Excel 导入/撤销（资金类）",
  "reconciliation:read": "对账中心查看（只读巡检）",
  "gifts:read": "积分礼品查看",
  "gifts:write": "积分可兑设置",
  "redemptions:read": "兑换记录查看",
  "redemptions:fulfill": "兑换履约/运单维护",
  "redemptions:after-sales": "兑换售后审核/收货",
  "redemptions:cancel": "取消兑换并退分（资金类）",
  "audit:read": "审计日志查看（脱敏）",
  "audit:export": "审计日志导出",
  "audit:sensitive:read": "查看审计敏感字段（IP/UA/操作者邮箱）",
  "audit:retention:read": "审计保留期预览",
  "audit:retention:execute": "执行审计到期清理（仅 owner）",
  "audit:hold": "设置/解除审计法律保留（仅 owner）",
  "admins:read": "管理员查看",
  "admins:write": "管理员新增/编辑/删除/权限分配",
  "cron:read": "定时任务查看",
  "cron:run": "定时任务手动执行",
  "webhooks:read": "通知失败队列查看",
  "webhooks:write": "通知失败队列重投/丢弃",
  "notifications:read": "事务通知队列查看",
  "notifications:write": "事务通知重试/丢弃",
  "amap:read": "高德地图密钥读取",
  "sso:read": "SSO 授权/会话/审计查看",
  "sso:write": "SSO 授权撤销/会话终止",
  "sso:clients:read": "SSO 客户端查看",
  "sso:clients:write": "SSO 客户端管理/密钥轮换/测试",
  "advisor:access": "测肤子站访问（子站管理员）",
  "advisor:admin": "测肤子站超级管理员",
  "advisor:users:read": "查看用户测肤档案（账号/配额/报告摘要）",
  "advisor:users:write": "调整测肤配额/禁用启用子站账号",
  "advisor:stats:read": "测肤子站全局概览/AI 健康",
  "advisor:report:read": "查看用户完整测肤报告",
  "advisor:profile:read": "查看顾问画像（敏感健康信息）",
  "ba:access": "BA 证书平台访问（BA 面板登录）",
  "ba:admin": "BA 证书平台超级管理员（自动包含全部 BA 权限）",
  "ba:complaints:read": "BA 举报查看",
  "ba:complaints:write": "BA 举报处理（状态/审核备注）",
  "ba:complaints:delete": "BA 举报删除（软删除）",
  "ba:complaints:sensitive:read": "查看 BA 举报完整联系方式与证据",
  "ba:certificates:read": "BA 证书查看",
  "ba:certificates:download": "BA 证书下载 PNG/PDF",
  "ba:certificates:submit": "BA 证书提报（新建待审）",
  "ba:certificates:issue": "BA 证书核发（高风险）",
  "ba:certificates:update": "BA 待审证书修改",
  "ba:certificates:revoke": "BA 证书吊销（高风险）",
  "ba:certificates:delete": "BA 证书软删除",
  "ba:certificates:sensitive:read": "BA 证书敏感字段查看（手机号）",
  "legal:read": "法务文档查看（服务条款/隐私政策）",
  "legal:write": "法务文档编辑与发布（高风险）",
  "email:read": "邮件服务查看（收件箱/邮件详情）",
  "email:write": "邮件发送/回复/标记（高风险）",
  "email:accounts:write": "邮箱账号与通知配置管理（高风险）",
  "email:credentials:read": "查看阿里云邮箱管理员凭据（仅 owner，每次 TOTP）",
};

/**
 * 解析管理员在测肤子站的有效角色。
 * - owner 恒为子站超级管理员
 * - advisor:admin -> super_admin
 * - advisor:access -> admin
 * - 其他 -> null（禁止访问子站）
 */
export function resolveAdvisorRole(
  role: string,
  overrides?: string[] | null
): "super_admin" | "admin" | null {
  if (role === "owner") return "super_admin";
  const permissions = resolveAdminPermissions(role, overrides);
  if (permissions.includes("advisor:admin")) return "super_admin";
  if (permissions.includes("advisor:access")) return "admin";
  return null;
}

/**
 * 解析管理员在 BA 证书平台的有效角色。
 * - owner 恒为 BA 超级管理员
 * - ba:admin -> super_admin
 * - ba:access -> auditor
 * - 其他 -> null（禁止进入 BA 面板）
 *
 * 注意：ba:complaints:* 只控制主站留言页内的举报处理，不授予 BA 面板访问。
 */
export function resolveBaRole(
  role: string,
  overrides?: string[] | null
): "super_admin" | "auditor" | null {
  if (role === "owner") return "super_admin";
  const permissions = resolveAdminPermissions(role, overrides);
  if (permissions.includes("ba:admin")) return "super_admin";
  if (permissions.includes("ba:access")) return "auditor";
  return null;
}

const BA_COMPLAINT_READ_PERMISSIONS = [
  "ba:complaints:read",
  "ba:complaints:write",
  "ba:complaints:delete",
  "ba:complaints:sensitive:read",
] as const satisfies readonly AdminPermission[];

/**
 * 读取 BA 举报的权限判定。
 * write/delete/sensitive:read 按设计隐含 read。
 */
export function canReadBaComplaints(admin: {
  role: string;
  permissions?: string[] | null;
  permissionOverrides?: string[] | null;
}): boolean {
  return BA_COMPLAINT_READ_PERMISSIONS.some((permission) => hasAdminPermission(admin, permission));
}

/**
 * 角色模板权限集合（owner 由全量权限隐式获得，无需在此列出）
 * 说明：admin 为历史通用角色，模板与旧行为保持一致。
 */
export const ROLE_TEMPLATES: Record<
  Exclude<AdminRoleValue, "owner">,
  readonly AdminPermission[]
> = {
  admin: [
    "dashboard:read",
    "approvals:request",
    "users:read",
    "users:sensitive:read",
    "users:phone:request",
    "products:read",
    "products:write",
    "products:delete",
    "categories:read",
    "categories:write",
    "categories:delete",
    "jobs:read",
    "jobs:write",
    "jobs:delete",
    "articles:read",
    "articles:write",
    "articles:delete",
    "applications:read",
    "applications:write",
    "applications:delete",
    "applications:export",
    "applications:sensitive:read",
    "messages:read",
    "messages:sensitive:read",
    "messages:write",
    "messages:delete",
    "support:conversations:read",
    "support:conversations:write",
    "spent:read",
    "spent:create",
    "spent:review",
    "reconciliation:read",
    "gifts:read",
    "redemptions:read",
    "redemptions:fulfill",
    "points:read",
    "advisor:users:read",
    "advisor:users:write",
    "advisor:stats:read",
    "advisor:report:read",
    "advisor:profile:read",
    "audit:read",
    "legal:read",
    "email:read",
    "email:write",
    "email:accounts:write",
    "notifications:read",
    "notifications:write",
    "redemptions:after-sales",
  ],
  ops: [
    "dashboard:read",
    "approvals:request",
    "users:read",
    "products:read",
    "products:write",
    "products:delete",
    "categories:read",
    "categories:write",
    "categories:delete",
    "articles:read",
    "articles:write",
    "articles:delete",
    "spent:read",
    "spent:create",
    "spent:review",
    "reconciliation:read",
    "gifts:read",
    "gifts:write",
    "redemptions:read",
    "redemptions:fulfill",
    "points:read",
    "messages:read",
    "messages:write",
    "messages:delete",
    "support:conversations:read",
    "support:conversations:write",
    "advisor:users:read",
    "advisor:users:write",
    "advisor:stats:read",
    "advisor:report:read",
    "advisor:profile:read",
    "legal:read",
    "email:read",
    "email:write",
    "notifications:read",
    "notifications:write",
    "redemptions:after-sales",
  ],
  support: [
    "dashboard:read",
    "approvals:request",
    "users:read",
    "users:sensitive:read",
    "users:phone:request",
    "messages:read",
    "messages:write",
    "support:conversations:read",
    "support:conversations:write",
    "spent:read",
    "spent:create",
    "reconciliation:read",
    "gifts:read",
    "redemptions:read",
    "redemptions:fulfill",
    "redemptions:after-sales",
    "notifications:read",
    "email:read",
    "email:write",
    "advisor:users:read",
    "advisor:report:read",
    "advisor:profile:read",
  ],
  hr: [
    "dashboard:read",
    "approvals:request",
    "jobs:read",
    "jobs:write",
    "jobs:delete",
    "applications:read",
    "applications:write",
    "applications:delete",
    "applications:export",
    "applications:sensitive:read",
    "amap:read",
  ],
  finance: [
    "dashboard:read",
    "approvals:request",
    "users:read",
    "spent:read",
    "spent:import",
    "reconciliation:read",
    "gifts:read",
    "redemptions:read",
    "points:read",
    "advisor:users:read",
    "audit:read",
    "audit:export",
    "audit:retention:read",
    "notifications:read",
  ],
};

const PERMISSION_SET = new Set<string>(ADMIN_PERMISSIONS);

export function isKnownAdminPermission(value: string): value is AdminPermission {
  return PERMISSION_SET.has(value);
}

/** 过滤并规范化个人权限覆盖（去重、忽略未知权限点） */
export function sanitizePermissionOverrides(overrides?: string[] | null): string[] {
  if (!overrides || overrides.length === 0) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of overrides) {
    const entry = raw.trim();
    const stripped = entry.startsWith("!") ? entry.slice(1) : entry;
    if (!PERMISSION_SET.has(stripped)) continue;
    const normalized = entry.startsWith("!") ? `!${stripped}` : stripped;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

/**
 * 取角色模板（未知角色 fail-closed：回退空权限集并告警）
 * 回退 admin 模板会把含 users:sensitive:read 在内的权限授予无法识别的角色，
 * 属提权风险，故未知角色一律视为无任何权限。
 */
function templateFor(role: string): readonly AdminPermission[] {
  if (role === "owner") return ADMIN_PERMISSIONS;
  const template = ROLE_TEMPLATES[role as Exclude<AdminRoleValue, "owner">];
  if (!template) {
    console.warn(`[admin-permissions] 无法识别的角色 "${role}"，按空权限集处理`);
    return [];
  }
  return template;
}

/** 解析管理员的有效权限（owner 恒为全部） */
export function resolveAdminPermissions(
  role: string,
  overrides?: string[] | null
): AdminPermission[] {
  if (role === "owner") return [...ADMIN_PERMISSIONS];

  const granted = new Set<string>(templateFor(role));
  for (const entry of overrides ?? []) {
    if (entry.startsWith("!")) granted.delete(entry.slice(1));
    else granted.add(entry);
  }
  if (granted.has("ba:admin")) {
    for (const permission of BA_PERMISSIONS) granted.add(permission);
  }
  return ADMIN_PERMISSIONS.filter((p) => granted.has(p));
}

/**
 * 判断管理员是否拥有某权限
 *
 * 注意：`permissions` 与 `permissionOverrides` 均按**覆盖条目**解析
 * （普通条目=追加授权，`!权限点`=撤销模板授权）。API 层的 AdminJWTPayload
 * 使用 permissionOverrides（原始覆盖），不要把解析后的有效权限数组传入本函数。
 */
export function hasAdminPermission(
  admin: {
    role: string;
    permissions?: string[] | null;
    permissionOverrides?: string[] | null;
  },
  permission: AdminPermission
): boolean {
  if (admin.role === "owner") return true;
  const template = templateFor(admin.role) as readonly string[];
  const overrides = admin.permissionOverrides ?? admin.permissions ?? [];
  const isGranted = (target: string): boolean => {
    let allowed = template.includes(target);
    for (const entry of overrides) {
      if (entry === `!${target}`) allowed = false;
      else if (entry === target) allowed = true;
    }
    return allowed;
  };
  if (isGranted(permission)) return true;
  return permission.startsWith("ba:") && isGranted("ba:admin");
}

/**
 * 委派边界：非 owner 进行管理员角色/权限分配时，
 * 目标角色模板与「追加授权」都不得超过自身有效权限（防二级提权）。
 * 撤销条目（!权限点）不扩大权限范围，无需拦截。
 */
export function canDelegateRoleAndOverrides(
  actor: { role: string; permissionOverrides?: string[] | null },
  targetRole: AdminRoleValue,
  overrides: string[]
): boolean {
  if (actor.role === "owner") return true;
  const actorPerms = new Set<string>(
    resolveAdminPermissions(actor.role, actor.permissionOverrides)
  );
  const template = targetRole === "owner" ? ADMIN_PERMISSIONS : (ROLE_TEMPLATES[targetRole] ?? []);
  for (const permission of template) {
    if (!actorPerms.has(permission)) return false;
  }
  for (const entry of overrides) {
    if (!entry.startsWith("!") && !actorPerms.has(entry)) return false;
  }
  return true;
}

/** 计算个人覆盖差异：根据勾选状态生成 overrides（相对角色模板） */
export function buildPermissionOverrides(role: AdminRoleValue, selected: string[]): string[] {
  if (role === "owner") return [];
  const template = new Set<string>(templateFor(role));
  const selectedSet = new Set(selected.filter((p) => PERMISSION_SET.has(p)));
  if (selectedSet.has("ba:admin")) {
    for (const permission of BA_PERMISSIONS) {
      if (permission !== "ba:admin") selectedSet.delete(permission);
    }
  }
  const overrides: string[] = [];
  // 模板中未勾选 → 撤销
  for (const perm of template) {
    if (!selectedSet.has(perm)) overrides.push(`!${perm}`);
  }
  // 勾选了模板之外的 → 追加
  for (const perm of selectedSet) {
    if (!template.has(perm)) overrides.push(perm);
  }
  return overrides;
}
