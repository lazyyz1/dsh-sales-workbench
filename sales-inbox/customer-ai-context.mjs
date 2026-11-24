import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { customerLifecycle } from './customer-lifecycle.mjs';
import { isWeComCustomerId } from './wecom-leads.mjs';

export const contextHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const trim = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

export function formalContext(lead) {
  const { stage, activePlan } = customerLifecycle(lead);
  return { stage, grade: lead.grade || '待分级', note: trim(lead.note, 500),
    contactRestriction: trim(lead.contactRestriction, 240),
    plan: { ...activePlan, source: '销售已保存的内部计划' } };
}

function extract(message) {
  if (message.direction !== 'incoming' && message.source !== 'manual') return [];
  const value = trim(message.text, 300);
  if (!Number.isFinite(Date.parse(message.at)) || !value) return [];
  const candidates = [
    ['budget', /预算.{0,10}(?:(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百]+)\s*(?:万|千|元)|取消|撤回|没批|未批|不批|暂停)|(?:取消|撤回|暂不批|未批准).{0,8}预算/],
    ['decision', /(?:由|让|需要).{0,20}(?:决定|拍板|审批)|决策人|我来拍板/],
    ['need', /(?:我|我们|公司).{0,12}(?:需要|想做|想解决|希望|主要问题)|(?:需求|卡点)(?:是|：)/],
    ['contact', /(?:不|别|不用|不要|拒绝|不方便).{0,6}(?:电话|语音|联系)|只(?:能|用|接受).{0,9}(?:微信|文字)|(?:工作日|周[一二三四五六日]).{0,14}(?:联系|电话)|现在可以(?:电话|联系)/],
  ];
  return candidates.filter(([, pattern]) => pattern.test(value)).map(([kind]) => ({
    kind, value: value.replace(/(?:\+?86[- ]?)?1[3-9](?:[- ]?\d){9,12}(?!\d)/g, '[号码已隐藏]'),
    customerRole: message.direction === 'incoming' ? '客户' : '人工跟进',
    certainty: message.source === 'manual' || /可能|预计|听说|转述/.test(value) ? '待核' : '客户表达',
    withdrawn: kind === 'budget' && /取消|撤回|没批|未批|不批|暂停/.test(value),
  }));
}

export function createCustomerMemory(file) {
  return function project(lead, messages, persist = false) {
    const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    const saved = all[lead.id];
    const prior = saved && (saved.owner === lead.owner?.id || isWeComCustomerId(lead.id)) ? saved.entries || {} : {};
    const entries = { ...prior };
    const current = [];
    let changed = false;
    for (const message of messages) {
      const id = message.id;
      if (!id || (message.direction !== 'incoming' && message.source !== 'manual')) continue;
      const version = contextHash([message.at, message.direction, message.text]);
      const key = contextHash([id, version]);
      if (!Object.hasOwn(entries, key) && persist) {
        entries[key] = extract(message).map(row => ({ ...row, evidenceId: id, evidenceVersion: version,
          at: message.at, capturedAt: new Date().toISOString() }));
        changed = true;
      }
      current.push(...(entries[key] || []));
    }
    if (persist && changed) {
      const temporary = file + '.tmp';
      writeFileSync(temporary, JSON.stringify({ ...all, [lead.id]: { owner: lead.owner?.id, entries } }), { mode: 0o600, encoding: 'utf8' });
      renameSync(temporary, file);
    }
    const grouped = new Map();
    for (const row of current.sort((a,b) => Date.parse(a.at) - Date.parse(b.at))) {
      const latest = grouped.get(row.kind);
      if (!latest || Date.parse(latest[0].at) < Date.parse(row.at)) grouped.set(row.kind, [row]);
      else if (row.value !== latest[0].value) latest.push(row);
    }
    return [...grouped.values()].flatMap(rows => rows.slice(-3).map(row => ({
      ...row, state: rows.length > 1 ? '有冲突，待核' : row.withdrawn ? '已撤回或未批准' : row.certainty,
    })));
  };
}
