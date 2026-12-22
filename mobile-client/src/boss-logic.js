// 老板手机端汇总（F7）的纯逻辑：时间范围、指标卡、提醒排序、出勤文案。不依赖 DOM，便于单测。
// 数据来自 GET /api/boss-board/v1/departments/sales（老板看板同一口径，手机 Bearer 登录）。
import { dateInTimezone } from '../../sales-inbox/business-clock.mjs';

export const bossRanges = Object.freeze({ today: '今天', week: '本周', month: '本月' });

/** 从地址栏读取时间范围，未知值回到今天。 */
export function bossRangeFrom(search) {
  const range = new URLSearchParams(search).get('range');
  return Object.hasOwn(bossRanges, range) ? range : 'today';
}

/** 合流后的 crmV2 指标（A 的 v2Summary）；按老板最先要看的顺序排。 */
export const bossV2MetricIds = Object.freeze(['v2_p0_urgent', 'v2_p1_overdue', 'v2_redline_open', 'v2_risky_accounts',
  'v2_new_customers', 'v2_deleted_by_customer', 'v2_single_delete_rate', 'v2_sa_pipeline']);
// 没有 v2Summary 时（旧接口）退回老板看板原有的成交指标。
export const bossLegacyMetricIds = Object.freeze(['sales.newLeads', 'sales.funnel.sales', 'sales.funnel.payments',
  'sales.focus']);

// 数值越大越需要老板关注的指标：大于 0 时标成提醒色。
const bossAttentionIds = new Map([['v2_p0_urgent', 'danger'], ['v2_redline_open', 'danger'], ['v2_p1_overdue', 'warning'],
  ['v2_risky_accounts', 'warning'], ['v2_deleted_by_customer', 'warning']]);

export function formatBossValue(metric) {
  const value = metric?.value;
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (metric.unit === '比例') return (Math.round(value * 1000) / 10) + '%';
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

/** 指标卡：{ id, label, value, unit, tone, note }。比例的单位已并进数值。 */
export function bossTiles(board) {
  const byId = new Map((board?.metrics || []).map(metric => [metric.metricId, metric]));
  const ids = bossV2MetricIds.some(id => byId.has(id)) ? bossV2MetricIds : bossLegacyMetricIds;
  return ids.filter(id => byId.has(id)).map(id => {
    const metric = byId.get(id);
    const attention = bossAttentionIds.get(id);
    const tone = attention && metric.value > 0 ? attention : metric.tone === 'danger' || metric.tone === 'warning' ? metric.tone : 'neutral';
    return { id, label: metric.label || id, value: formatBossValue(metric), unit: metric.unit === '比例' ? '' : metric.unit || '',
      tone, note: metric.note || '' };
  });
}

const bossSeverityRank = { danger: 0, warning: 1, info: 2 };

/** 雷达处理回执要能证明这一条已生效：标记后编号在 handled 里，取消后不在。 */
export function bossRadarConfirmed(data, id, marked) {
  const handled = data?.handled;
  if (data?.ok !== true || !handled || typeof handled !== 'object' || Array.isArray(handled)) return false;
  return marked ? Boolean(Object.hasOwn(handled, id) && handled[id]) : !Object.hasOwn(handled, id);
}

/** 按回执更新一条提醒，返回新的看板数据。 */
export function bossMarkAlert(board, id, handled) {
  return { ...board, alerts: (board.alerts || []).map(alert => alert.id === id ? { ...alert, handled } : alert) };
}

// 服务端的成员数字按人统计。同一人重复出现时是同一份数字，取较大值，不能相加。
function bossLarger(a, b) {
  if (!a || !b) return a || b;
  const merged = { ...a };
  for (const [key, value] of Object.entries(b)) {
    if (merged[key] == null || (Number.isFinite(value) && value > merged[key])) merged[key] = value;
  }
  return merged;
}

/** 团队成员按 personId 合并，一人一行。没有编号的行无法判断是否同一人，原样保留。 */
export function bossTeam(members) {
  const byId = new Map();
  const rows = [];
  for (const member of members || []) {
    const index = member.personId ? byId.get(member.personId) : undefined;
    if (index === undefined) {
      if (member.personId) byId.set(member.personId, rows.length);
      rows.push(member);
      continue;
    }
    const kept = rows[index];
    rows[index] = { ...member, ...kept, name: kept.name || member.name,
      attendance: kept.attendance && kept.attendance !== 'unknown' ? kept.attendance : member.attendance,
      daily: kept.daily && kept.daily !== '今天没业务' ? kept.daily : member.daily || kept.daily,
      businessActivity: bossLarger(kept.businessActivity, member.businessActivity),
      screenshotUpload: bossLarger(kept.screenshotUpload, member.screenshotUpload) };
  }
  return rows;
}

/** 提醒：未处理在前，同组内按严重程度。handled 为老板已标记处理的（电脑和手机共用）。 */
export function bossAlerts(board) {
  return (board?.alerts || []).map((alert, index) => ({ ...alert, index }))
    .sort((a, b) => Number(Boolean(a.handled)) - Number(Boolean(b.handled))
      || (bossSeverityRank[a.severity] ?? 3) - (bossSeverityRank[b.severity] ?? 3) || a.index - b.index);
}

export const bossAttendanceLabels = Object.freeze({ present: '在岗', late: '迟到', absent: '缺勤', leave: '请假',
  'off-duty': '下班', unknown: '未知' });

export function bossAttendanceTone(state) {
  if (state === 'absent') return 'danger';
  if (state === 'late') return 'warn';
  return 'neutral';
}

function bossBoardEmpty(board) {
  const metrics = Array.isArray(board.metrics) ? board.metrics : [];
  return !(board.members || []).length && !(board.alerts || []).length
    && metrics.every(metric => metric?.value == null || metric.value === 0);
}

/** 数据状态提示：null 表示正常。 */
export function bossStatusNote(board) {
  if (!board) return null;
  if (board.status === 'delayed') {
    if (!board.watermark) {
      // 没有水位又没有任何内容：投影读取失败返回的空快照，数字全是 0，不能当真实数据展示。
      if (bossBoardEmpty(board)) return { tone: 'blocked', title: '销售数据暂不可用', text: '数据还没有同步完成，请稍后重试。' };
      // 只是人员指标还没有更新时间：CRM 指标和提醒是真的，照常显示并提示。
      return { tone: 'warn', text: '人员数据还没开始同步，出勤和业务动作可能不全' };
    }
    const { observed, expected } = board.coverage || {};
    const synced = Number.isInteger(observed) && Number.isInteger(expected) ? '（已同步 ' + observed + '/' + expected + ' 人）' : '';
    return { tone: 'warn', text: '部分数据还在同步，数字可能偏低' + synced };
  }
  if (board.status === 'unconfigured') return { tone: 'blocked', title: '销售看板还没配置', text: '请在电脑端老板看板完成销售部门配置。' };
  if (board.status === 'forbidden') return { tone: 'blocked', title: '没有销售看板权限', text: '请联系管理员开通老板看板的销售权限。' };
  return null;
}

const bossClock = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function bossClockParts(date) {
  return Object.fromEntries(bossClock.formatToParts(date).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
}

/** 数据更新时间，按业务时区（北京时间）显示成「12:05 更新」；跨天带日期。手机在别的时区也一样。 */
export function bossWatermark(value, now = new Date()) {
  const at = new Date(value);
  if (!value || Number.isNaN(at.getTime())) return '';
  const a = bossClockParts(at);
  const time = a.hour + ':' + a.minute;
  // 是否同一业务日按公共业务时钟判断（与客户列表的「今天」同一口径）。
  const sameDay = dateInTimezone(at) === dateInTimezone(now);
  return (sameDay ? '' : a.month + '/' + a.day + ' ') + time + ' 更新';
}
