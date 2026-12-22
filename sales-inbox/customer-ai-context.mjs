import { createHash } from 'node:crypto';
import { businessFile } from './store/index.mjs';
import { customerLifecycle } from './customer-lifecycle.mjs';
import { isWeComCustomerId } from './wecom-leads.mjs';

export const contextHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const trim = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const noCalls = /(?:不|不要|别|拒绝|不方便|无需|停止).{0,6}(?:电话|通话|语音)|只(?:能|用|接受)(?:用)?(?:微信|文字)/;
const noContact = /(?:不要|别|请勿|拒绝|停止|不再)(?:再|主动|给我|与我)?(?:联系|触达)/;
const explicitTime = /周[一二三四五六日天]|[今明后]天|工作日|周末|(?:上午|下午|晚上)?\d{1,2}[点时]/g;

export function contactPolicy(formal, contact, memory = []) {
  const evidence = contact?.restrictions || contact?.evidence?.map(item => item.value);
  const formalRestriction = contact?.correction && contact.correction.formal === formal ? contact.correction.value : formal;
  const values = [formalRestriction, contact?.value, ...(evidence || memory.filter(item => item.kind === 'contact' &&
    item.customerRole === '客户' && item.certainty !== '待核').map(item => item.value))].filter(Boolean);
  const stopped = values.some(value => noContact.test(value));
  const calls = values.some(value => noCalls.test(value));
  const times = new Set(values.filter(value => !/不要|别|拒绝/.test(value)).flatMap(value => value.match(explicitTime) || []));
  return {
    stopped, calls,
    blocksTime:value=>times.size>0 && optionsConflict(value.match(explicitTime)||[],times),
    nextAction: stopped ? '遵守联系限制，暂停主动联系。' :
      calls ? '在客户允许的时间用文字核对下一步。' : '按客户约定的时间跟进。',
    blocks(value = '', draft = false) {
      const choices = value.match(explicitTime) || [];
      return (stopped && (draft || !/暂停主动联系|停止触达|等待客户|仅作内部|不主动联系/.test(value))) ||
        (calls && /打电话|致电|通话|电话|语音/.test(value) && !/不(?:要|建议|能|安排)?(?:打)?电话|停止触达/.test(value)) ||
        (times.size > 0 && optionsConflict(choices, times));
    },
  };
}

function optionsConflict(choices, times) {
  const group = value => /^周[一二三四五六日天]$/.test(value) ? 'weekday' :
    /[点时]/.test(value) ? 'clock' : /[今明后]天/.test(value) ? 'relative' : 'period';
  return choices.some(value => !times.has(value) && [...times].some(time => group(time) === group(value)));
}

export function formalContext(lead, gradeOf) {
  const { stage, activePlan } = customerLifecycle(lead);
  const restriction = trim(lead.contactRestriction, 240);
  return { stage, grade: gradeOf ? gradeOf(lead) : lead.grade || '待分级', note: trim(lead.note, 500),
    contactRestriction: gradeOf && lead.grade === 'D' ? [restriction, '历史 D 级，停止主动联系'].filter(Boolean).join('。') : restriction,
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
  const data = businessFile(file);
  return function project(lead, messages, persist = false) {
    if (!persist) return collect(data.get(lead.id));
    return data.transaction(() => collect(data.get(lead.id)));

    function collect(saved) {
      const prior = saved && (saved.owner === lead.owner?.id || isWeComCustomerId(lead.id)) ? saved.entries || {} : {};
      const entries = { ...prior };
      const current = [];
      let changed = false;
      for (const message of messages) {
        const id = message.id;
        if (!id || (message.direction !== 'incoming' && message.source !== 'manual')) continue;
        const version = contextHash([message.at, message.direction, message.text]);
        const key = contextHash([id, version]);
        if (!Object.hasOwn(entries, key)) {
          entries[key] = extract(message).map(row => ({ ...row, evidenceId: id, evidenceVersion: version,
            at: message.at }));
          changed = true;
        }
        current.push(...(entries[key] || []));
      }
      if (persist && changed) data.set(lead.id, { owner: lead.owner?.id, entries });
      const grouped = new Map();
      for (const row of current.sort((a,b) => Date.parse(a.at) - Date.parse(b.at))) {
        const topic = row.kind === 'need' ? row.value :
          row.kind === 'contact' ? noContact.test(row.value) || /可以(?:再|主动)?联系/.test(row.value) ? 'permission' :
            noCalls.test(row.value) || /现在可以(?:打)?电话/.test(row.value) ? 'channel' : 'time' : '';
        const key = row.kind + ':' + topic;
        const latest = grouped.get(key);
        if (!latest || Date.parse(latest[0].at) < Date.parse(row.at)) grouped.set(key, [row]);
        else if (row.value !== latest[0].value) latest.push(row);
      }
      return [...grouped.values()].flatMap(rows => rows.slice(-3).map(row => ({
        ...row, state: rows.length > 1 ? '有冲突，待核' : row.withdrawn ? '已撤回或未批准' : row.certainty,
      })));
    }
  };
}
export function retainAnalysisHistory(rows) {
  const counts = new Map();
  const retained = [];
  for (const row of rows) {
    const key = JSON.stringify([row.owner, row.leadId, row.chatKey, row.kind]);
    const count = counts.get(key) || 0;
    if (count >= 20) continue;
    counts.set(key, count + 1);
    retained.push(row);
    if (retained.length === 10000) break;
  }
  return retained;
}
