import { redactConversationText } from './sales-grading.mjs';

const dayMs = 86400000;
const stamp = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const quietWords = /^(?:好(?:的|呀|啊)?|行|收到|了解|明白了|嗯嗯?|你好|您好|谢谢(?:你|您)?|可以|没问题)[\s，。！？、,.!?~～]*$/;
const systemMessage = /通过了你的联系人验证|已(?:经)?添加了.{0,25}现在(?:我们)?可以开始聊天|已添加你为联系人/;
const stop = /(?:请勿|别|不要|不用|不需要)(?:再|主动)?(?:给我|与我)?(?:联系|推送|发消息)(?:我|我们)?(?=[，。！？、,.!?\s]|$)|停止(?:主动)?联系(?=[，。！？、,.!?\s]|$)|以后.{0,6}别再联系/;
const decline = /(?:我(?:们)?|确实)?不(?:再)?(?:考虑这个|考虑这门|考虑合作|需要这个|需要这门|打算采购)|明确没有.{0,10}需求|这个.{0,12}(?:不适合我|用不上)|不打算合作/;
const defer = /暂缓|暂时不(?:买|采购|合作|推进|考虑)|暂不(?:合作|采购|推进|考虑)|先(?:留意|放一放|搁置|等等)|(?:等|到).{0,18}(?:有空|方便|合适|后面|以后).{0,16}(?:再|咨询|联系|考虑)|后面.{0,10}再(?:咨询|联系|考虑)/;
const callerOnly = /(?:只|仅)(?:能|接受|用)?(?:用|通过)?电话/;
const timeChoice = /周[一二三四五六日天]|工作日|周末|上午|下午|晚上|[0-9]{1,2}[点时]/;
const topics = [
  { pattern: /收费|费用|结算|报价|价格|多少钱|付款|预算/, label: '费用与结算',
    action: '先核对适用方案的收费和结算口径，再用一条简短文字回应客户最关心的问题。' },
  { pattern: /交付|设备|落地|怎么做|如何做|怎么用|培训|线上|引进|试用|实施/, label: '实施与交付',
    action: '把客户问到的实施或交付方式讲清楚，再问一个能确定下一步的具体问题。' },
  { pattern: /决策|拍板|负责人|老师|员工|团队|人数|合伙人/, label: '使用人或决策关系',
    action: '简短确认实际使用人或参与决定的人，问清一个信息即可。' },
];
const compact = value => redactConversationText(value).replace(/\s+/g, ' ').trim().slice(0, 180);
const addDays = (day, delta) => new Date(Date.parse(day + 'T00:00:00Z') + delta * dayMs).toISOString().slice(0, 10);
function workDay(day) {
  const weekend = new Date(day + 'T00:00:00Z').getUTCDay();
  return addDays(day, weekend === 6 ? 2 : weekend === 0 ? 1 : 0);
}
const maxDay = (left, right) => left > right ? left : right;

export function followupRecommendation({ lead, messages, picture, dateFor, now }) {
  const today = dateFor(now);
  const events = messages.flatMap((item, index) => {
    const at = stamp(item.at);
    const text = compact(item.text);
    const nonText = ['placeholder', 'link'].includes(item.kind) || /^(?:\[[^\]]{1,40}\]|【非文本消息】)$/.test(text);
    if (!at || !item.id || !['incoming', 'outgoing'].includes(item.direction) ||
        (!text && !nonText) || systemMessage.test(text) || Date.parse(at) > now) return [];
    return [{ id: item.id, at, text: text || '[非文本消息]', direction: item.direction, nonText, index }];
  }).sort((a, b) => a.at.localeCompare(b.at) || a.index - b.index);
  const rows = events.filter(item => !item.nonText);
  const lastReply = events.findLastIndex(item => item.direction === 'incoming');
  const received = events[lastReply];
  const replies = rows.filter(item => item.direction === 'incoming' && !quietWords.test(item.text));
  const latest = replies.at(-1);
  const unresolvedOutreach = events.slice(lastReply + 1).filter(item =>
    item.direction === 'outgoing' && !item.nonText && !quietWords.test(item.text));
  const finalSend = unresolvedOutreach.at(-1);
  const contact = picture.contact || {};
  const purchases = picture.purchases || [];
  const active = purchases.find(item => item.id === picture.activePurchaseId) || (purchases.length === 1 ? purchases[0] : null);
  const remaining = purchases.some(item => item.id !== active?.id && item.restriction === 'open');
  const contactRule = [contact.description, lead.contactRestriction].filter(Boolean).join(' ');
  const evidence = (item, label) => item ? { id: item.id, at: item.at, text: item.text, label } : null;
  const sendDay = finalSend ? dateFor(finalSend.at) : null;
  const days = sendDay ? Math.max(0, Math.round((Date.parse(today) - Date.parse(sendDay)) / dayMs)) : null;
  const attempts = new Set(unresolvedOutreach.map(item => dateFor(item.at))).size;
  const concernField = picture.fields?.concerns;
  const concern = rows.find(item => item.id === concernField?.evidenceId && item.direction === 'incoming');
  const recentQuestion = replies.findLast(item => /[？?]|请问|怎么|如何|多少|能否|想了解/.test(item.text));
  const question = recentQuestion && topics.find(item => item.pattern.test(recentQuestion.text));
  const blocker = concern ? '客户顾虑待核对' : question ? '最近咨询 · ' + question.label : '客户暂未说明卡点';
  const recommendation = (state, label, why, action, options = {}) => {
    const basis = options.basis || [evidence(concern || recentQuestion, concern ? '客户顾虑' : '客户咨询'), evidence(finalSend, '最近未获回复的销售消息')];
    return { state, label, why, action, blocker: options.blocker || blocker, asOf: today,
      ...(options.time && { time: options.time }), evidence: basis.filter(Boolean), ...(days !== null && !options.ignoreSilence && { days, attempts }) };
  };
  const reviewOn = (at, delta) => ({ date: workDay(maxDay(today, addDays(dateFor(at), delta))), type: 'review' });

  const canProactiveOutreach = contact.canProactiveOutreach ?? contact.canFollow;
  if (contact.stopped || (latest && stop.test(latest.text))) {
    return recommendation('pass', '建议 PASS · 停止主动联系', '客户明确限制主动联系，后续保留历史供核对。',
      '暂停主动触达，仅在客户主动提出新的具体问题时核对允许的沟通范围。',
      { blocker: '明确联系限制', basis: [evidence(replies.findLast(item => stop.test(item.text)), '客户原话')] });
  }
  if (lead.queueOverride === 'closed' || lead.stage === '已结束' || (active?.restriction === 'closed' && !remaining)) {
    return recommendation('pass', '建议 PASS · 停止本轮投入', '当前客户或购买事项已结束。',
      '保留沟通记录，客户重新明确提出需求时，再开新一轮评估。', { blocker: '当前事项已结束', basis: [] });
  }
  if (active?.restriction === 'won' && !remaining) {
    return recommendation('delivery', '按成交事项跟进', '当前事项已有成交记录。',
      '按已确认的交付安排处理，新的购买需求另行判断。', { blocker: '进入履约阶段', basis: [] });
  }
  if ((latest && defer.test(latest.text)) || active?.restriction === 'paused') {
    return recommendation('watch', '留意 · 客户暂缓', '客户表达先放一放或等条件合适再沟通。',
      '先停止追问，留档等待客户主动更新。内部回看时核对是否出现新需求。',
      { blocker: '客户暂缓推进', basis: [evidence(latest, '最近客户表态')], ...(latest && { time: reviewOn(latest.at, 14) }) });
  }
  if (latest && decline.test(latest.text) && !remaining) {
    return recommendation('pass', '建议 PASS · 本轮不再推进', '客户本轮明确表示不考虑或当前产品不适用。',
      '把原因记进客户档案，停止为本轮投入。客户明确提出新需求时再核对。',
      { blocker: '客户明确拒绝本轮事项', basis: [evidence(latest, '最近客户表态')] });
  }
  const pendingQuestion = !finalSend && latest && received?.id === latest.id && /[？?]|请问|怎么|如何|多少|能否|想了解/.test(latest.text);
  if (canProactiveOutreach === false && pendingQuestion && contact.canReplyOrConfirmFirstResponse !== false) {
    return recommendation('reply', '优先回复客户问题', '最新客户消息有待回答的问题。',
      question?.action || '先答客户这一个问题。', { basis: [evidence(latest, '客户待答问题')] });
  }
  if (canProactiveOutreach === false || active?.grade === 'C') {
    return recommendation('watch', '留意 · 等待明确复联许可', '当前事项的跟进条件或复联许可待核对。',
      '仅内部核对客户可能接受的渠道、时间和触达范围。', { blocker: '复联条件待核对' });
  }
  if (active?.restriction === 'closed' || active?.restriction === 'won') {
    return recommendation('watch', '先确认其他购买事项', '当前事项已结束，客户还有其他可单独核对的事项。',
      '只核对客户明确咨询的其他事项。', { blocker: '当前与其他购买事项需区分', basis: [] });
  }
  const plan = (picture.actions || []).filter(item => item.state === 'pending' && !item.blocked &&
    ['appointment', 'plan'].includes(item.type) && stamp(item.at))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)))[0];
  if (plan) {
    return recommendation('planned', plan.type === 'appointment' ? '按已确认预约跟进' : '按已保存计划核对',
      '客户档案已有下一步时间。', plan.text, { time: {
        date: /^\d{4}-\d{2}-\d{2}$/.test(plan.at) ? plan.at : dateFor(plan.at),
        type: plan.type === 'appointment' ? 'appointment' : 'plan', at: plan.at,
      } });
  }
  const manual = (lead.events || []).flatMap(item => {
    const at = stamp(item.occurredAt || item.at);
    const text = compact(item.text);
    return item.type === 'follow' && !item.revokedAt && item.actor !== '企微归档' && at && Date.parse(at) <= now &&
      text && !/^(?:【测试】|\[测试\]|（测试）|测试[:：])/.test(text) ? [{ id: item.id, at, text }] : [];
  }).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (manual && (!events.length || manual.at >= events.at(-1).at)) {
    return recommendation('watch', '按最近补录核对跟进', '最新沟通记录来自销售补录。',
      '阅读补录中的沟通结果，再安排下一步。', { blocker: '企微消息之外有更新', ignoreSilence: true, basis: [evidence(manual, '销售补录')] });
  }
  if (received?.nonText && !finalSend) {
    return recommendation('reply', '有非文本回复 · 先核对内容', '已收到客户的图片、语音或链接回复。',
      '打开企微确认内容后再判断下一步。', { blocker: '回复内容待人工核对', basis: [evidence(received, '客户回复')] });
  }
  if (!rows.length) {
    return recommendation('unknown', '聊天资料不足', '当前没有可核对的文字沟通。',
      '先同步企微聊天或补录实际沟通，再判断跟进优先级。', { blocker: '缺少可用来源', basis: [] });
  }
  if (!finalSend) {
    if (latest && received?.id === latest.id && /[？?]|请问|怎么|如何|多少|能否|想了解/.test(latest.text)) {
      return recommendation('reply', '优先回复客户问题', '最新客户消息提出了问题，后面还没有可核对的销售文字回复。',
        question?.action || '先答客户这一个问题，再确认是否需要下一步。', { basis: [evidence(latest, '客户待答问题')] });
    }
    return recommendation('watch', '留意 · 暂无明确待答问题', '聊天中暂时看不到待回答的问题或未获回复的具体销售追问。',
      '有明确业务信息时再更新档案。', { basis: [evidence(latest, '最近客户表态')] });
  }
  const qualified = Boolean(picture.fields?.needs?.value || question || ['S', 'A', 'B'].includes(active?.grade));
  if (attempts >= 2 || !qualified && days >= 7) {
    return recommendation('watch', '留意 · 降低主动跟进频率',
      attempts >= 2 ? '销售在多个日期跟进后仍未收到客户回复。' : '本轮未获回复，尚缺明确购买需求。',
      (question ? '先内部核对' + question.label + '。' : '') +
      '停止重复催问。到期内部回看，只有出现新消息、明确需求或有用的新信息再决定是否联系。',
      { time: reviewOn(finalSend.at, 14) });
  }
  if ((callerOnly.test(contactRule) || timeChoice.test(contactRule)) && contactRule) {
    return recommendation('watch', '留意 · 先核对客户联系条件', '已有渠道或时段要求。',
      '在档案核对允许的渠道和时段后，再决定是否激活。', { blocker: '联系条件需优先遵守' });
  }
  const date = workDay(maxDay(today, addDays(sendDay, qualified ? 3 : 7)));
  return recommendation('activate', date > today ? '等待回复 · 建议日期再核对' : '建议尝试激活一次',
    qualified ? '已有具体业务线索，最近一次销售追问尚未获回复。' : '本轮未获回复，可以用一个简短问题核对是否仍感兴趣。',
    (question?.action || '用一条简短的企微文字确认客户是否还需要这项信息。') +
      ' 本次再无回复时转留意。', { time: { date, type: 'activation' } });
}
