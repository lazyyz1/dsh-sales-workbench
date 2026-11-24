// Exact mobile takes precedence. Name evidence must be unique before any corroboration.
const SCORE = { mobile: 100, remark: 50, name: 45, time: 20, organization: 15, similar: 10 };
const HOUR = 3600000;
const TIME_WINDOW = 48 * HOUR;
const MIN_SIMILAR_LENGTH = 2;
const MAX_SUGGESTIONS = 3;

const normalize = value => typeof value === 'string' ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, '') : '';
const mobile = value => normalize(value).replace(/^[^+\d]*\+86/, '').replace(/\D/g, '');
const time = value => typeof value === 'number' ? (value > 0 ? value * 1000 : NaN) : Date.parse(value);

function names(value, organizations) {
  const full = normalize(value);
  const suffix = /^(.*?)[-–—](.+)$/.exec(full);
  return [full, suffix && (organizations.includes(suffix[2]) || /(?:公司|集团|企业|工作室)$/.test(suffix[2])) ? suffix[1] : '']
    .filter(Boolean);
}

export function matchConversation(conversation, leads, { ownerId, boundLeadIds = new Set() } = {}) {
  const { firstAt, addedAt } = conversation;
  const metadata = conversation.metadata || {};
  const phone = mobile(metadata.mobile);
  const organization = normalize(metadata.organization);
  const matches = [];
  for (const lead of leads) {
    if ((ownerId && lead.owner?.id !== ownerId) || boundLeadIds.has(lead.id) || !lead.wecom ||
        lead.wecom.local || lead.wecom.removed) continue;
    const info = lead.wecom;
    const organizations = [organization, normalize(info.corpName), normalize(info.remark_corp_name)].filter(Boolean);
    const observed = [conversation.name, conversation.displayName, metadata.english_name].flatMap(value => names(value, organizations));
    const remarks = names(info.remark, organizations);
    const namesOnLead = [info.name, lead.name].flatMap(value => names(value, organizations));
    const remark = observed.some(value => remarks.includes(value));
    const exact = remark || observed.some(value => namesOnLead.includes(value));
    const sameMobile = Boolean(phone && Array.isArray(info.remark_mobiles) && info.remark_mobiles.some(value => mobile(value) === phone));
    const similar = !exact && observed.some(a => [...remarks, ...namesOnLead].some(b =>
      Math.min(a.length, b.length) >= MIN_SIMILAR_LENGTH && (a.includes(b) || b.includes(a))));
    if (!sameMobile && !exact && !similar) continue;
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
    if (near) add(SCORE.time, '添加时间相差 ' + Number((difference / HOUR).toFixed(1)) + ' 小时');
    if (sameOrg) add(SCORE.organization, '公司一致');
    matches.push({ leadId: lead.id, score, reasons, sameMobile, exact, near, sameOrg });
  }
  const phones = matches.filter(item => item.sameMobile);
  const exact = matches.filter(item => item.exact);
  const selected = phones.length === 1 ? phones[0] : !phones.length && exact.length === 1 ? exact[0] : null;
  const method = selected?.sameMobile ? 'mobile' : selected?.near ? 'name+time' : selected?.sameOrg ? 'name+org' : '';
  const suggestions = matches.sort((a, b) => b.score - a.score || a.leadId.localeCompare(b.leadId))
    .slice(0, MAX_SUGGESTIONS).map(({ leadId, score, reasons }) => ({ leadId, score, reasons }));
  return method ? { decision: 'bind', leadId: selected.leadId, method, suggestions }
    : { decision: suggestions.length ? 'suggest' : 'none', suggestions };
}
