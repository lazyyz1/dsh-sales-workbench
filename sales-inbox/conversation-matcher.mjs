// Exact mobile takes precedence. Name evidence must be unique before any corroboration.
const SCORE = { added: 120, greeting: 25, mobile: 100, remark: 50, name: 45, time: 20, organization: 15, similar: 10 };
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const ADDED_WINDOW = 5 * MINUTE;
const CLOCK_SKEW = MINUTE;
const GREETING_WINDOW = 30 * MINUTE;
const TIME_WINDOW = 48 * HOUR;
const MIN_SIMILAR_LENGTH = 2;
const MAX_SUGGESTIONS = 3;

const normalize = value => typeof value === 'string' ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, '') : '';
const mobile = value => {
  const digits = normalize(value).replace(/[\s()+-]/g, '').replace(/^(?:0086|86)(?=1\d{10}$)/, '');
  return /^1\d{10}$/.test(digits) ? digits : '';
};
const time = value => typeof value === 'number' ? (value > 0 ? value * 1000 : NaN) : Date.parse(value);

function names(value, organizations) {
  const full = normalize(value);
  const suffix = /^(.*?)[-–—@](.+)$/.exec(full) || /^(.*?)\(([^()]+)\)$/.exec(full);
  return [full, suffix && (organizations.includes(suffix[2]) || /(?:公司|集团|企业|工作室)$/.test(suffix[2])) ? suffix[1] : '']
    .filter(Boolean);
}

export function matchConversation(conversation, leads, { ownerId, boundLeadIds = new Set(), includeSignals = false } = {}) {
  const { firstAt, addedAt, firstOutgoingAt } = conversation;
  const metadata = conversation.metadata || {};
  const phone = mobile(metadata.mobile);
  const organization = normalize(metadata.organization);
  const matches = [];
  for (const lead of leads) {
    if ((ownerId && lead.owner?.id !== ownerId) || boundLeadIds.has(lead.id) || !lead.wecom ||
        lead.wecom.local || lead.wecom.removed) continue;
    const info = lead.wecom;
    const organizations = [organization, normalize(info.corpName), normalize(info.remark_corp_name)].filter(Boolean);
    // 本机企微的会话名可能是「我方账号、客户名」，把每一段都当作可能的名字
    const observed = [conversation.name, conversation.displayName, metadata.english_name,
      ...[conversation.name, conversation.displayName].flatMap(value => typeof value === 'string' && value.includes('、') ? value.split('、') : [])]
      .flatMap(value => names(value, organizations));
    const remarks = names(info.remark, organizations);
    const namesOnLead = [info.name, lead.name].flatMap(value => names(value, organizations));
    const remark = observed.some(value => remarks.includes(value));
    const exact = remark || observed.some(value => namesOnLead.includes(value));
    const sameMobile = Boolean(phone && Array.isArray(info.remark_mobiles) && info.remark_mobiles.some(value => mobile(value) === phone));
    const similar = !exact && observed.some(a => [...remarks, ...namesOnLead].some(b =>
      Math.min(a.length, b.length) >= MIN_SIMILAR_LENGTH && (a.includes(b) || b.includes(a))));
    const entered = time(lead.enteredAt);
    const additionGap = time(addedAt) - entered;
    const greetingGap = time(firstOutgoingAt) - entered;
    const added = additionGap >= -CLOCK_SKEW && additionGap <= ADDED_WINDOW;
    const greeting = greetingGap >= -CLOCK_SKEW && greetingGap <= GREETING_WINDOW;
    if (!sameMobile && !exact && !similar && !added && !greeting) continue;
    let score = 0;
    const reasons = [];
    const add = (points, reason) => { score += points; reasons.push(reason); };
    if (sameMobile) add(SCORE.mobile, '手机号一致');
    if (exact) add(remark ? SCORE.remark : SCORE.name, remark ? '备注名一致' : '客户名称一致');
    if (similar) add(SCORE.similar, '名称部分一致');
    const difference = Math.min(...[firstAt, addedAt].map(time).filter(Number.isFinite)
      .map(at => Math.abs(at - (time(info.createtime) || time(lead.enteredAt)))));
    const near = difference <= TIME_WINDOW;
    const sameOrg = Boolean(organization && [info.corpName, info.remark_corp_name].some(value => normalize(value) === organization));
    if (added) add(SCORE.added, '添加时间相差 ' + Number((additionGap / MINUTE).toFixed(1)) + ' 分钟');
    if (greeting) add(SCORE.greeting, '首条问候在添加后 ' + Number((greetingGap / MINUTE).toFixed(1)) + ' 分钟');
    if (near && !added && !greeting) add(SCORE.time, '添加时间相差 ' + Number((difference / HOUR).toFixed(1)) + ' 小时');
    if (sameOrg) add(SCORE.organization, '公司一致');
    matches.push({ leadId: lead.id, score, reasons, sameMobile, exact, similar, near, sameOrg, added, greeting, remark });
  }
  const phones = matches.filter(item => item.sameMobile);
  const exact = matches.filter(item => item.exact);
  const additions = matches.filter(item => item.added);
  const greetings = matches.filter(item => item.greeting);
  const conflicts = (rows, selected) => rows.length && !rows.includes(selected);
  const phoneMatch = phones.length === 1 ? phones[0] : null;
  const addition = additions.length === 1 ? additions[0] : null;
  const named = exact.length === 1 ? exact[0] : null;
  let selected;
  let method;
  if (phoneMatch && !conflicts(additions, phoneMatch)) {
    selected = phoneMatch;
    method = 'mobile';
  } else if (!phones.length && addition && named === addition) {
    selected = addition;
    method = 'added-time';
  } else if (!phones.length && named && additions.length <= 1 && !conflicts(additions, named)) {
    selected = named;
    method = greetings.length === 1 && greetings[0] === named ? 'name+greeting' :
      named.sameOrg ? 'name+org' : '';
  }
  const suggestions = matches.sort((a, b) => b.score - a.score || a.leadId.localeCompare(b.leadId))
    .slice(0, MAX_SUGGESTIONS).map(({ leadId, score, reasons }) => ({ leadId, score, reasons }));
  const signals = includeSignals ? { signals: Object.fromEntries(
    ['sameMobile', 'exact', 'similar', 'remark', 'near', 'sameOrg', 'added', 'greeting'].map(
      signal => [signal, matches.filter(item => item[signal]).length])) } : {};
  return method ? { decision: 'bind', leadId: selected.leadId, method, suggestions, ...signals }
    : { decision: suggestions.length ? 'suggest' : 'none', suggestions, ...signals };
}
