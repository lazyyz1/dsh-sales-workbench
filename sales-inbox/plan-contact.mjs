// The same decision is used for legacy plans, editor submissions and later reminders.
// Only server-projected purchase records can supply a target or a recontact grant.
const planMessages = {
  PURCHASE_SELECTION_REQUIRED: '请先确认本次要跟进的购买事项。',
  PURCHASE_TARGET_MISMATCH: '计划内容与所选事项不符，请核对。',
  CONTACT_CHANNEL_BLOCKED: '客户未允许这种联系方式，请核实渠道。',
  CONTACT_RESTRICTED: '客户当前不允许这项跟进，请核实联系限制和约定时间。',
};
const denied = code => ({ code, message: planMessages[code] });
const compact = s => String(s ?? '').normalize('NFKC').replace(/[\s\u200b-\u200d\ufeff]/gu,'').toLowerCase();
const phoneAction = /打(?:个|一下|一通)?电话|电话(?:联系|沟通|回访|核实|确认)|致电|拨打|语音(?:连线|通话|联系)|回电|回拨|电联|打给|打过去|电话跟进|电话邀约|电话咨询|约(?:个)?电话|通话|拨号|^电话$/;
const outward = /主动(?:联系|跟进|推)|推介|推荐|推销|邀约|联络客户|联系客户|联系对方|发(?:给|送给)?客户|给客户发|发(?:送)?(?:微信|企微|消息|资料|课表|报价|合同)|微信(?:联系|推|沟通)|约客户|发给对方|回复客户|发送方案|加微信/;
const noCall = /(?:别|不要|不用|不再|禁止|拒绝|不接|请勿)(?:再|给我|主动)*(?:打)?(?:电话|语音|致电)|(?:仅限|仅用|只用|只发|只接受|只能)(?:微信|文字|企微|短信)/;
const legacyChannels = new Map([['微信','wecom_text'],['企微','wecom_text'],['微信文字','wecom_text'],['文字','wecom_text'],['电话','phone']]);
const normalizeChannel = value => legacyChannels.get(value) ?? value;

export function channelLimited(lead, item) {
  const r = item?.restriction;
  return Boolean(noCall.test(compact(lead.contactRestriction)) ||
    (r?.channel && !(r.allowance?.channel === '电话' && r.recontactProof &&
      Date.parse(r.recontactProof.evidence?.at) > Date.parse(r.channel.evidence?.at))));
}

// Pending review, reported speech and a busy customer are not permanent refusals.
export function explicitPlanLimit(text) {
  const s = compact(text);
  if (/如果|假如|[?？]|是否|临时|暂时|这次|现在不|这会|刚才|开会|上课|(?:今天|明天|现在)(?:上午|下午|晚上)?(?:先)?(?:不|别|没空)|(?:同事|家长|老师|朋友|他|她)说|转告|打电话给(?:他|她|家长)|不方便/.test(s)) return {uncertain:true};
  const refusal = s.match(/(?:^|[，,。！!；;])(?:请|关于)?([^，,。！!；;]{1,30}?)(?:请|以后)?(?:别|不要|不用|停止|请勿)(?:再)?(?:给我)?(?:推荐|推介|推销)(?:了|给我)?(?:[，,。！!；;]|$)/);
  const target = refusal?.[1]?.replace(/^(?:关于|这个)/,'') ||
    s.match(/^(?:请|以后)?(?:别|不要|不用|停止|请勿)(?:再)?(?:给我)?(?:推荐|推介|推销)([^，,。！!；;]{2,30}?)(?:了)?[。！!]?$/)?.[1];
  return { textOnly:noCall.test(s), target };
}

export function planPermission(lead, rating, plan, { textOnly=false, refused=[] }={}) {
  const items = rating?.items ?? [];
  const selected = plan.purchaseId === undefined ? rating?.active?.id : plan.purchaseId;
  const target = selected != null ? items.find(it => it.id === selected) : items.length === 1 ? items[0] : null;
  const title = compact(plan.title);
  // Keep a prohibition visible, but never infer permission for another action in the same title.
  const action = title.replace(/(?:暂不|不再|不|别|禁止|勿|无需)(?:要|用|能)?(?:再)?(?:打电话|电话联系|致电|回电|语音连线|推介|推荐)/g,'');
  const phone = phoneAction.test(action);
  const channel = normalizeChannel(plan.channel) || (plan.kind==='call' || phone ? 'phone' :
    plan.kind==='message' || /微信|文字|企微/.test(action) ? 'wecom_text' : null);
  const internal = plan.actionType==='internal_verify' ||
    (!plan.actionType && plan.kind==='check' && !outward.test(action) && !phone);
  if (lead.crmV2?.contactRestricted || lead.grade==='D' || rating?.legacy?.grade==='D' ||
      (rating?.globalStop && !rating.canProactiveOutreach) ||
      (!rating?.active?.restriction?.allowance && /勿扰|(?:不要|别|停止|拒绝)(?:再|主动)?联系/.test(lead.contactRestriction || '')))
    return denied('CONTACT_RESTRICTED');
  if (selected != null && (!selected || !target)) return denied('PURCHASE_TARGET_MISMATCH');
  if (internal && (plan.kind!=='check' || plan.channel || phone || outward.test(action)))
    return denied('CONTACT_CHANNEL_BLOCKED');
  if (internal) return {actionType:'internal_verify', purchaseId:plan.purchaseId ?? null, channel:null};
  if (!target && items.length > 1) return denied('PURCHASE_SELECTION_REQUIRED');
  const r=target?.restriction;
  const allow=r?.allowance;
  if (target?.permittedOutreach === false || (r?.status && r.status!=='open' && !allow) ||
      (rating?.globalStop && !allow) ||
      (rating?.canProactiveOutreach === false && (!target || rating.active?.id === target.id || !items.length)))
    return denied('CONTACT_RESTRICTED');
  const name=compact(target?.name);
  const mentions = value => {
    const label=compact(value);
    return label && (action.includes(label) ||
      (label.startsWith('ai') && label.length>=4 && /推介|推荐|推销/.test(action) && title.includes(label.slice(2))));
  };
  if (items.some(it=>it.id!==target?.id && !name.includes(compact(it.name)) && mentions(it.name)) ||
      refused.some(value=>mentions(value) || (name && name.includes(compact(value)))))
    return denied('PURCHASE_TARGET_MISMATCH');
  if ((textOnly || channelLimited(lead,target)) && (channel==='phone' || phone || plan.kind==='call'))
    return denied('CONTACT_CHANNEL_BLOCKED');
  if ((phone && channel!=='phone') || (plan.kind==='call' && channel!=='phone') ||
      (plan.kind==='message' && channel==='phone'))
    return denied('CONTACT_CHANNEL_BLOCKED');
  if (allow && (rating.active?.id!==target.id || !rating.canProactiveOutreach ||
      plan.day!==allow.day || normalizeChannel(allow.channel)!==channel ||
      (channel==='phone' && /(?:用|通过|改发)(?:企微|微信|文字)|发(?:企微|微信)/.test(action))))
    return denied('CONTACT_RESTRICTED');
  return {actionType:'outreach', purchaseId:target?.id ?? null, channel};
}
