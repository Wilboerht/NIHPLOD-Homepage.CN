export interface AdvisorProfileField {
  key: string;
  label: string;
  value: string;
}

export interface AdvisorProfileGroups {
  sensitive: AdvisorProfileField[];
  basic: AdvisorProfileField[];
  stage: AdvisorProfileField[];
  other: AdvisorProfileField[];
}

export const ADVISOR_PROFILE_STAGE_KEYS = [
  "当前阶段",
  "阶段目标",
  "阶段开始",
  "晋级条件",
  "随访时间",
  "上次方案",
] as const;

const STAGE_KEY_SET = new Set<string>(ADVISOR_PROFILE_STAGE_KEYS);

const SENSITIVE_KEY_RE = /过敏|孕期|哺乳|医美|用药|病史|月经|生理期|备孕/;

const FIELD_LABELS: Record<string, string> = {
  肤质: "肤质",
  性别: "性别",
  年龄: "年龄",
  年龄段: "年龄段",
  关注问题: "关注问题",
  主要诉求: "主要诉求",
  预算: "预算",
  生活方式: "生活方式",
  睡眠: "睡眠",
  睡眠质量: "睡眠质量",
  饮食: "饮食",
  饮食习惯: "饮食习惯",
  运动: "运动",
  运动频率: "运动频率",
  护肤习惯: "护肤习惯",
  护肤频率: "护肤频率",
  防晒: "防晒",
  过敏史: "过敏史",
  孕期: "孕期",
  备孕: "备孕",
  哺乳: "哺乳",
  医美: "医美经历",
  医美经历: "医美经历",
  用药: "用药",
  用药史: "用药史",
  病史: "病史",
  月经: "月经",
  月经周期: "月经周期",
  生理期: "生理期",
  生理周期: "生理周期",
  当前阶段: "当前阶段",
  阶段目标: "阶段目标",
  阶段开始: "阶段开始",
  晋级条件: "晋级条件",
  随访时间: "随访时间",
  上次方案: "上次方案",
};

const BASIC_ORDER = [
  "肤质",
  "性别",
  "年龄",
  "年龄段",
  "关注问题",
  "主要诉求",
  "预算",
  "生活方式",
  "睡眠",
  "睡眠质量",
  "饮食",
  "饮食习惯",
  "运动",
  "运动频率",
  "护肤习惯",
  "护肤频率",
  "防晒",
];

const SENSITIVE_ORDER = [
  "过敏史",
  "孕期",
  "备孕",
  "哺乳",
  "医美",
  "医美经历",
  "用药",
  "用药史",
  "病史",
  "月经",
  "月经周期",
  "生理期",
  "生理周期",
];

const STAGE_ORDER = [...ADVISOR_PROFILE_STAGE_KEYS];

function orderIndex(keys: readonly string[], key: string): number {
  const index = keys.indexOf(key);
  return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

function toField(key: string, value: string): AdvisorProfileField | null {
  const normalized = value.trim();
  if (!normalized) return null;
  return {
    key,
    label: FIELD_LABELS[key] ?? key,
    value: normalized,
  };
}

export function isAdvisorProfileSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key);
}

export function isAdvisorProfileStageKey(key: string): boolean {
  return STAGE_KEY_SET.has(key);
}

export function groupAdvisorProfile(data: Record<string, string>): AdvisorProfileGroups {
  const groups: AdvisorProfileGroups = {
    sensitive: [],
    basic: [],
    stage: [],
    other: [],
  };

  for (const [key, value] of Object.entries(data)) {
    const field = toField(key, value);
    if (!field) continue;

    if (isAdvisorProfileStageKey(key)) {
      groups.stage.push(field);
    } else if (isAdvisorProfileSensitiveKey(key)) {
      groups.sensitive.push(field);
    } else if (key in FIELD_LABELS || BASIC_ORDER.includes(key)) {
      groups.basic.push(field);
    } else {
      groups.other.push(field);
    }
  }

  groups.sensitive.sort((a, b) => orderIndex(SENSITIVE_ORDER, a.key) - orderIndex(SENSITIVE_ORDER, b.key));
  groups.basic.sort((a, b) => orderIndex(BASIC_ORDER, a.key) - orderIndex(BASIC_ORDER, b.key));
  groups.stage.sort((a, b) => orderIndex(STAGE_ORDER, a.key) - orderIndex(STAGE_ORDER, b.key));
  groups.other.sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));

  return groups;
}
