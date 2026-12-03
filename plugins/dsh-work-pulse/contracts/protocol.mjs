// Frozen Work Pulse Protocol & Domain Contracts (C0)
// Shared by W1 (Core), W2 (UI), W3 (Windows Agent), and W4 (Sales/Boss/Gateway Integration).

export const WORK_PULSE_PROTOCOL_VERSION = 1;
export const WORK_PULSE_DEFAULT_PORT = 3494;
export const WORK_PULSE_API_PREFIX = '/work-pulse/api/v1';
export const WORK_PULSE_AGENT_PREFIX = '/work-pulse/api/agent/v1';
export const WORK_PULSE_INTERNAL_PREFIX = '/internal/work-pulse/v1';
export const WORK_PULSE_AUTH_PREFIX = '/work-pulse/auth';

export const WORK_PULSE_AGENT_ENDPOINTS = Object.freeze([
  '/work-pulse/api/agent/v1/begin',
  '/work-pulse/api/agent/v1/claim',
  '/work-pulse/api/agent/v1/heartbeat',
  '/work-pulse/api/agent/v1/batches',
]);

export const MAX_AGENT_BATCH_BYTES = 65536;
export const MAX_AGENT_BATCH_EVENTS = 100;
export const MAX_DATE_RANGE_DAYS = 366;

export const CATEGORIES = Object.freeze([
  'communication',
  'writing',
  'editing',
  'development',
  'research',
  'customer',
  'other',
]);

export const CATEGORY_LABELS = Object.freeze({
  communication: '沟通',
  writing: '写作',
  editing: '创作剪辑',
  development: '开发',
  research: '调研分析',
  customer: '客户跟进',
  other: '其他办公',
});

export const TIMELINE_SOURCES = Object.freeze([
  'auto_l1',
  'vision_l2',
  'manual',
  'task_done',
  'feishu_bot',
  'sales_fact',
  'hr_fact',
]);

export const DEPARTMENTS = Object.freeze([
  { id: 'sales', label: '私域销售部', usesSalesDailyAttach: true },
  { id: 'hr', label: '人事部', usesSalesDailyAttach: false },
  { id: 'am', label: '客户经理部', usesSalesDailyAttach: false },
  { id: 'production', label: '拍剪部', usesSalesDailyAttach: false },
  { id: 'general', label: '运营与通用', usesSalesDailyAttach: false },
]);

export const REPORT_TEMPLATES = Object.freeze([
  {
    id: 'outcome-daily',
    name: '成果导向日报',
    summary: '以业务成果和价值输出为核心，弱化过程流水账，适合日常汇报。',
    badge: '默认',
    departments: ['all'],
    sections: ['今日核心产出', '分时段工作轨迹', '应用与专注统计', '部门业务实绩', '待推进与明日计划'],
  },
  {
    id: 'trajectory-daily',
    name: 'AI 工作轨迹日报',
    summary: '基于全天桌面活动时间线自动整理，清晰呈现各时段精力分配。',
    badge: '轨迹',
    departments: ['all'],
    sections: ['今日时间分布概览', '上午/下午/晚间轨迹', '应用时长 Top5', '关键交付物', '明日重点'],
  },
  {
    id: 'sales-battle-daily',
    name: '销售战报型日报',
    summary: '融合企微新客、有效沟通、电话录音、成交与全天工作轨迹。',
    badge: '销售',
    departments: ['sales'],
    sections: ['今日销售核心战果', '重点客户推进明细', '全天工作时间线', '应用与首响效率', '明日跟进计划'],
  },
  {
    id: 'production-delivery-daily',
    name: '拍剪交付日报',
    summary: '突出视频脚本、剪映/PR 成片进度、素材交付与修改卡点。',
    badge: '拍剪',
    departments: ['production'],
    sections: ['今日成片与交付清单', '制作中项目进度', '剪辑与创作时长统计', '需协作/素材卡点', '明日排期'],
  },
  {
    id: 'hr-ops-daily',
    name: '人事招聘与事务日报',
    summary: '梳理招聘筛选、面试推进、入离职办理与考勤行政事务。',
    badge: '人事',
    departments: ['hr'],
    sections: ['招聘与面试进展', '员工关系与考勤处理', '文档与制度工作', '待确认事项', '明日安排'],
  },
  {
    id: 'am-service-daily',
    name: '客户经理服务日报',
    summary: '汇总在服客户交付进度、问题响应、续费预警与满意度推进。',
    badge: '客经',
    departments: ['am'],
    sections: ['今日重点客户服务', '交付里程碑与风险', '沟通与工单统计', '待跨部门协同', '明日跟进'],
  },
  {
    id: 'boss-one-minute',
    name: '老板一分钟日报',
    summary: '极简高管视角：3 条结果 + 1 个卡点 + 1 句明日动作。',
    badge: '精简',
    departments: ['all'],
    sections: ['核心结果（3条）', '当前最大卡点', '明日最优先动作'],
  },
  {
    id: 'top3-daily',
    name: 'TOP3 重点日报',
    summary: '只保留当天最重要的三件事与可验证产出，拒绝流水账。',
    badge: '聚焦',
    departments: ['all'],
    sections: ['TOP 1 核心产出', 'TOP 2 关键推进', 'TOP 3 支撑事项', '明日 TOP 3'],
  },
  {
    id: 'custom-daily',
    name: '自定义模板',
    summary: '按你输入的自定义指令和结构生成个性化日报/周报/月报。',
    badge: '自定义',
    departments: ['all'],
    sections: ['按自定义指令生成'],
  },
]);

export const DEPARTMENT_BITABLE_BASE_FIELDS = Object.freeze({
  同步键: 'text',
  日期: 'datetime',
  姓名: 'text',
  有效办公时长: 'number',
  空闲时长: 'number',
  最长连续专注分钟: 'number',
  主要工作分类: 'text',
  核心产出摘要: 'text',
  工作详报: 'url',
  数据状态: 'text',
});

// Optional attachment columns on the existing Sales 人员日报 table (never required; legacy 19-col tables stay untouched).
export const SALES_DAILY_ATTACH_FIELDS = Object.freeze({
  工作详报: 'url',
  有效办公时长: 'number',
  核心产出摘要: 'text',
});

export const DEFAULT_PRIVACY_BLACKLIST = Object.freeze({
  apps: [
    '1password', 'keepass', 'keepassxc', 'bitwarden', 'lastpass', 'dashlane',
    'alipay', 'wechatpay', 'cmbchina', 'icbc', 'boc', 'abchina', 'ccb',
    'credentialuibroker', 'lockapp', 'logonui', 'consent', 'mstsc',
  ],
  titlePatterns: [
    '无痕', '隐身', 'inprivate', 'incognito', '网银', '网上银行', '支付宝',
    '收银台', '支付密码', '登录密码', '银行卡', '验证码', '1password', 'bitwarden',
  ],
  urlPatterns: [
    'alipay.com', 'tenpay.com', 'bank', 'icbc.com.cn', 'cmbchina.com', 'ccb.com', 'boc.cn',
  ],
  idleThresholdSec: 180,
  sampleIntervalSec: 5,
  batchFlushSec: 300,
  l2MinIntervalSec: 90,
  l2DhashThreshold: 8,
  l2DailyQuotaPerPerson: 120,
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_APP_RE = /^[\p{L}\p{N}._\- /]{1,80}$/u;
const SAFE_DISPLAY_RE = /^[A-Za-z0-9._-]{1,64}$/;
const CATEGORY_SET = new Set(CATEGORIES);

export const isUuid = value => typeof value === 'string' && UUID_RE.test(value);
export const isBusinessDate = value => typeof value === 'string' && DATE_RE.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00Z'));
export const isIsoUtc = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

export function validateAgentBatch(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, code: 'INVALID_BATCH', error: '批次格式必须是 JSON 对象' };
  }
  const allowedTop = new Set(['v', 'batchId', 'policyVersion', 'events']);
  for (const key of Object.keys(payload)) {
    if (!allowedTop.has(key)) return { ok: false, code: 'EXTRA_FIELD', error: '批次包含未允许字段: ' + key };
  }
  if (payload.v !== WORK_PULSE_PROTOCOL_VERSION) return { ok: false, code: 'UNSUPPORTED_VERSION', error: '协议版本不支持' };
  if (!isUuid(payload.batchId)) return { ok: false, code: 'INVALID_BATCH_ID', error: 'batchId 必须是 UUID' };
  if (!Number.isInteger(payload.policyVersion) || payload.policyVersion < 0) {
    return { ok: false, code: 'INVALID_POLICY_VERSION', error: 'policyVersion 无效' };
  }
  if (!Array.isArray(payload.events) || payload.events.length < 1 || payload.events.length > MAX_AGENT_BATCH_EVENTS) {
    return { ok: false, code: 'INVALID_EVENTS', error: 'events 须包含 1-100 条记录' };
  }
  const activityKeys = new Set(['kind', 'eventId', 'start', 'end', 'appId', 'displayId', 'state']);
  const summaryKeys = new Set(['kind', 'eventId', 'occurredAt', 'activityId', 'summary', 'category', 'project']);
  for (let i = 0; i < payload.events.length; i++) {
    const ev = payload.events[i];
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) {
      return { ok: false, code: 'INVALID_EVENT', error: `第 ${i + 1} 条事件格式无效` };
    }
    if (ev.kind === 'activity') {
      for (const k of Object.keys(ev)) if (!activityKeys.has(k)) return { ok: false, code: 'EXTRA_FIELD', error: `activity 包含禁止字段: ${k}` };
      if (!isUuid(ev.eventId) || !isIsoUtc(ev.start) || !isIsoUtc(ev.end) || Date.parse(ev.end) < Date.parse(ev.start)) {
        return { ok: false, code: 'INVALID_ACTIVITY', error: `第 ${i + 1} 条 activity 时间或 ID 无效` };
      }
      if (typeof ev.appId !== 'string' || !SAFE_APP_RE.test(ev.appId)) {
        return { ok: false, code: 'INVALID_APP_ID', error: `第 ${i + 1} 条 appId 格式无效` };
      }
      if (typeof ev.displayId !== 'string' || !SAFE_DISPLAY_RE.test(ev.displayId)) {
        return { ok: false, code: 'INVALID_DISPLAY_ID', error: `第 ${i + 1} 条 displayId 格式无效` };
      }
      if (!['active', 'idle'].includes(ev.state)) {
        return { ok: false, code: 'INVALID_STATE', error: `第 ${i + 1} 条 state 须为 active 或 idle` };
      }
    } else if (ev.kind === 'summary') {
      for (const k of Object.keys(ev)) if (!summaryKeys.has(k)) return { ok: false, code: 'EXTRA_FIELD', error: `summary 包含禁止字段: ${k}` };
      if (!isUuid(ev.eventId) || !isIsoUtc(ev.occurredAt) || !isUuid(ev.activityId)) {
        return { ok: false, code: 'INVALID_SUMMARY', error: `第 ${i + 1} 条 summary ID 或时间无效` };
      }
      if (typeof ev.summary !== 'string' || !ev.summary.trim() || ev.summary.length > 160) {
        return { ok: false, code: 'INVALID_SUMMARY_TEXT', error: `第 ${i + 1} 条 summary 长度须为 1-160 字符` };
      }
      if (!CATEGORY_SET.has(ev.category)) {
        return { ok: false, code: 'INVALID_CATEGORY', error: `第 ${i + 1} 条 category 无效` };
      }
      if (typeof ev.project !== 'string' || ev.project.length > 64) {
        return { ok: false, code: 'INVALID_PROJECT', error: `第 ${i + 1} 条 project 长度超过 64` };
      }
    } else {
      return { ok: false, code: 'UNKNOWN_EVENT_KIND', error: `第 ${i + 1} 条事件类型不支持` };
    }
  }
  return { ok: true };
}

export function classifyAppCategory(appId = '') {
  const lower = String(appId).toLowerCase();
  if (/wecom|wxwork|wechat|feishu|lark|dingtalk|slack|teams|zoom|tencentmeeting|wemeet/.test(lower)) return 'communication';
  if (/jianying|premiere|davinci|afterfx|photoshop|figma|blender|obs|capcut|audition/.test(lower)) return 'editing';
  if (/code|cursor|idea|webstorm|pycharm|xcode|terminal|powershell|wt|git|postman|datagrip/.test(lower)) return 'development';
  if (/word|winword|excel|powerpnt|wps|notion|obsidian|typora|notepad|pages|numbers|keynote/.test(lower)) return 'writing';
  if (/chrome|msedge|edge|firefox|safari|arc|brave/.test(lower)) return 'research';
  return 'other';
}

export function sanitizeTextForStorage(text = '', maxLen = 160) {
  return String(text || '')
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, '[手机号已脱敏]')
    .replace(/(?<!\d)\d{17}[\dXx](?!\d)/g, '[证件号已脱敏]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}
