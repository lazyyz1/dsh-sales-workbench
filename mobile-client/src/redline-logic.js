import { draftLength, redlineLabel } from './draft-logic.js';

// F9 红线处置手机端纯逻辑：状态筛选、等级映射、处置校验、排序与错误归类。不依赖 DOM，便于单测。

export const redlineStatuses = Object.freeze({
  open: '待处置',
  confirmed: '已确认违规',
  remediated: '已整改',
  dismissed: '误报忽略',
});

export const redlineActions = Object.freeze({
  confirm: '确认违规',
  remediate: '标记已整改',
  dismiss: '误报忽略',
});

export const redlineActionResultLabels = Object.freeze({
  confirm: '确认违规',
  remediate: '已整改',
  dismiss: '误报忽略',
});

export const redlineNoteLimit = 500;

export function redlineStatusFrom(search) {
  const value = new URLSearchParams(search).get('status');
  return Object.hasOwn(redlineStatuses, value) ? value : 'open';
}

export function redlineListPath(status = 'open', limit = 50, options = {}) {
  const safeStatus = Object.hasOwn(redlineStatuses, status) ? status : 'open';
  const params = new URLSearchParams({ status: safeStatus, limit: String(limit) });
  if (options.paged) params.set('paged', '1');
  if (options.level && ['P0', 'P1', 'P2'].includes(options.level)) params.set('level', options.level);
  if (options.cursor) params.set('cursor', options.cursor);
  return '/redline/alerts?' + params;
}

export function redlineResolvePath(alertId) {
  return '/redline/alerts/' + encodeURIComponent(alertId) + '/resolve';
}

export function redlineLevelMeta(level) {
  if (level === 'P0') return { label: 'P0 阻断', tone: 'danger', hitClass: 'hit-block', ruleClass: 'rule-block' };
  if (level === 'P1') return { label: 'P1 提醒', tone: 'warn', hitClass: 'hit-warn', ruleClass: 'rule-warn' };
  return { label: level || '提醒', tone: 'neutral', hitClass: '', ruleClass: '' };
}

export function redlineCategoryText(category, reason) {
  const mapped = category ? redlineLabel(category) : '';
  if (mapped && mapped !== category) return mapped;
  return reason?.trim() || mapped || '红线告警';
}

export function redlineResolvePayload(alert, action, note = '') {
  if (!alert || !Number.isSafeInteger(alert.version) || alert.version < 1) {
    throw new Error('告警版本缺失，请刷新后重试。');
  }
  if (!Number.isSafeInteger(alert.evidenceVersion) || alert.evidenceVersion < 1) {
    throw new Error('证据版本缺失，请刷新后重试。');
  }
  if (!Object.hasOwn(redlineActions, action)) throw new Error('请选择有效的处置动作。');
  const trimmed = typeof note === 'string' ? note.trim() : '';
  if (draftLength(trimmed) > redlineNoteLimit) {
    throw new Error('处置备注不能超过 ' + redlineNoteLimit + ' 字。');
  }
  return {
    expectedVersion: alert.version,
    expectedEvidenceVersion: alert.evidenceVersion,
    action,
    note: trimmed,
  };
}

export function redlineErrorAction(error) {
  if (error?.status === 403 && error.code === 'FORBIDDEN_SCOPE') return 'forbidden';
  if (error?.status === 404) return 'refresh';
  if (error?.status === 409 && ['VERSION_CONFLICT', 'ALREADY_RESOLVED', 'EVIDENCE_REVOKED'].includes(error.code)) {
    return 'refresh';
  }
  return 'message';
}

const redlineLevelRank = { P0: 0, P1: 1 };

export function sortRedlineAlerts(alerts) {
  if (!Array.isArray(alerts)) return [];
  return alerts.map((alert, index) => ({ alert, index }))
    .sort((a, b) => (redlineLevelRank[a.alert.level] ?? 2) - (redlineLevelRank[b.alert.level] ?? 2)
      || String(b.alert.createdAt || '').localeCompare(String(a.alert.createdAt || ''))
      || a.index - b.index)
    .map(entry => entry.alert);
}
