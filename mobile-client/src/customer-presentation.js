import { validBusinessDate } from '../../sales-inbox/business-clock.mjs';
import { bucketLabels } from './customer-logic.js';
import { element } from './ui.js';

export function avatarInitial(name) {
  return Array.from(name?.trim() || '未')[0];
}

export function compactDate(value) {
  if (!validBusinessDate(value)) return '';
  return Number(value.slice(5, 7)) + '/' + Number(value.slice(8));
}

export function bucketTone(bucket) {
  if (bucket === 'P0_URGENT') return 'warn';
  if (bucket === 'P1_DUE' || bucket === 'P1_OVERDUE') return 'danger';
  return 'neutral';
}

export function statusBadge(bucket) {
  const label = bucket === 'P1_DUE' ? '今天到期' : bucketLabels[bucket] || '待确认';
  return element('span', label, 'status-badge ' + bucketTone(bucket));
}

export function gradeBadge(grade) {
  if (!['S', 'A', 'B', 'C'].includes(grade)) return element('span', '待评估', 'grade-badge');
  return element('span', grade + ' 级', 'grade-badge grade-' + grade.toLowerCase());
}
