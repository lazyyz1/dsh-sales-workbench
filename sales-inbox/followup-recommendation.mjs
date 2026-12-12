import { legacyArchiveActor } from './followup-events.mjs';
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
  { pattern: /收费|费用|结算|报价|价格|多少钱|付款|预算/, label: '价格和收费',
    action: '先确认好这个方案怎么收费，再用一两句话回答客户最关心的价格问题。' },
  { pattern: /交付|设备|落地|怎么做|如何做|怎么用|培训|线上|引进|试用|实施/, label: '具体怎么落地',
    action: '把客户问的"具体怎么做"讲清楚，最后问一句能推进下一步的话。' },
  { pattern: /决策|拍板|负责人|老师|员工|团队|人数|合伙人/, label: '谁来用、谁拍板',
    action: '顺口问清楚是谁来用、谁说了算，一次只问一件事。' },
];
const compact = value => redactConversationText(value).replace(/\s+/g, ' ').trim().slice(0, 180);
const addDays = (day, delta) => new Date(Date.parse(day + 'T00:00:00Z') + delta * dayMs).toISOString().slice(0, 10);
export function isSalesWorkday(day, weekdays = process.env.DSH_SALES_WORKDAYS || '1,2,3,4,5') {
  const configured = weekdays.split(',').map(value => value.trim()).filter(value => /^[0-6]$/.test(value));
  return (configured.length ? configured : ['1','2','3','4','5']).includes(String(new Date(day + 'T00:00:00Z').getUTCDay()));
}
function workDay(day) {
  while (!isSalesWorkday(day)) day = addDays(day, 1);
  return day;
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
  const blocker = concern ? '客户有顾虑，还没打消' : question ? '客户问了「' + question.label + '」，还没答清' : '客户还没说卡在哪';
  const recommendation = (state, label, why, action, options = {}) => {
    const basis = options.basis || [evidence(concern || recentQuestion, concern ? '客户的顾虑' : '客户问的问题'), evidence(finalSend, '我们发了客户还没回的消息')];
    return { state, label, why, action, blocker: options.blocker || blocker, asOf: today,
      ...(options.time && { time: options.time }), evidence: basis.filter(Boolean), ...(days !== null && !options.ignoreSilence && { days, attempts }) };
  };
  const reviewOn = (at, delta) => ({ date: workDay(maxDay(today, addDays(dateFor(at), delta))), type: 'review' });

  const canProactiveOutreach = contact.canProactiveOutreach ?? contact.canFollow;
  if (contact.stopped || (latest && stop.test(latest.text))) {
    return recommendation('pass', '别再主动联系了', '客户明确说过不要再联系。',
      '不要再主动发消息。客户自己来问问题时，只回答他问的那件事。',
      { blocker: '客户说了别再联系', basis: [evidence(replies.findLast(item => stop.test(item.text)), '客户原话')] });
  }
  if (lead.queueOverride === 'closed' || lead.stage === '已结束' || (active?.restriction === 'closed' && !remaining)) {
    return recommendation('pass', '这单先放下', '这个客户或这单已经结束了。',
      '聊天记录留着，等客户重新提需求时再跟。', { blocker: '这单已结束', basis: [] });
  }
  if (active?.restriction === 'won' && !remaining) {
    return recommendation('delivery', '已成交，做好交付', '这单已经成交。',
      '按约好的交付安排推进；客户有新需求另外再看。', { blocker: '进入交付阶段', basis: [] });
  }
  if ((latest && defer.test(latest.text)) || active?.restriction === 'paused') {
    return recommendation('watch', '客户说先放一放', '客户表示先缓缓，等合适了再聊。',
      '先别追着问，等客户主动找你。到了回看日期再看看有没有新动静。',
      { blocker: '客户想先缓缓', basis: [evidence(latest, '客户最近说的话')], ...(latest && { time: reviewOn(latest.at, 14) }) });
  }
  if (latest && decline.test(latest.text) && !remaining) {
    return recommendation('pass', '客户这次不考虑了', '客户明确说不考虑，或者这个产品不适合他。',
      '把原因记下来，这一轮先不跟了。客户以后提出新需求再说。',
      { blocker: '客户明确拒绝了', basis: [evidence(latest, '客户最近说的话')] });
  }
  const pendingQuestion = !finalSend && latest && received?.id === latest.id && /[？?]|请问|怎么|如何|多少|能否|想了解/.test(latest.text);
  if (canProactiveOutreach === false && pendingQuestion && contact.canReply !== false) {
    return recommendation('reply', '先回答客户的问题', '客户最新一条消息里有问题还没回答。',
      question?.action || '先把客户这个问题答了。', { basis: [evidence(latest, '客户还没得到回答的问题')] });
  }
  if (canProactiveOutreach === false || active?.grade === 'C') {
    return recommendation('watch', '先别主动联系', active?.grade === 'C'
      ? '这单意向偏低，客户也没说过可以再联系，现在去找容易招反感。'
      : '客户没明确说过可以再联系，现在主动去找容易招反感。',
    '先别发消息。想清楚客户可能接受什么方式、什么时间联系，等客户有动静再跟。', { blocker: '客户没说过可以再联系' });
  }
  if (active?.restriction === 'closed' || active?.restriction === 'won') {
    return recommendation('watch', '看看客户的其他需求', '这单已经结束，但客户还问过别的东西。',
      '只跟进客户自己问过的那些需求。', { blocker: '要和已结束的那单分开看', basis: [] });
  }
  const plan = (picture.actions || []).filter(item => item.state === 'pending' && !item.blocked &&
    ['appointment', 'plan'].includes(item.type) && stamp(item.at))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)))[0];
  if (plan) {
    return recommendation('planned', plan.type === 'appointment' ? '按和客户约好的时间跟' : '按你定的计划跟',
      '已经定好了下一步的时间。', plan.text, { time: {
        date: /^\d{4}-\d{2}-\d{2}$/.test(plan.at) ? plan.at : dateFor(plan.at),
        type: plan.type === 'appointment' ? 'appointment' : 'plan', at: plan.at,
      } });
  }
  const manual = (lead.events || []).flatMap(item => {
    const at = stamp(item.occurredAt || item.at);
    const text = compact(item.text);
    return item.type === 'follow' && !item.revokedAt && item.actor !== legacyArchiveActor && at && Date.parse(at) <= now &&
      text && !/^(?:【测试】|\[测试\]|（测试）|测试[:：])/.test(text) ? [{ id: item.id, at, text }] : [];
  }).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  if (manual && (!events.length || manual.at >= events.at(-1).at)) {
    return recommendation('watch', '看一下你补记的跟进', '最新的沟通是你手动补记的（企微里看不到）。',
      '先看看补记里聊了什么结果，再定下一步。', { blocker: '企微外还有沟通', ignoreSilence: true, basis: [evidence(manual, '你补记的跟进')] });
  }
  if (received?.nonText && !finalSend) {
    return recommendation('reply', '客户发了图片/语音，先去看', '客户回了图片、语音或链接，这里看不到内容。',
      '打开企微看看客户发了什么，再决定怎么回。', { blocker: '需要人工看一下内容', basis: [evidence(received, '客户的回复')] });
  }
  if (!rows.length) {
    return recommendation('unknown', '聊天记录还不够', '目前还没有能看的文字聊天。',
      '先上传聊天截图，或补记一次沟通，再来看怎么跟。', { blocker: '没有聊天记录', basis: [] });
  }
  if (!finalSend) {
    if (latest && received?.id === latest.id && /[？?]|请问|怎么|如何|多少|能否|想了解/.test(latest.text)) {
      return recommendation('reply', '先回答客户的问题', '客户最新一条消息问了问题，我们还没回。',
        question?.action || '先把这个问题答了，再看要不要推进下一步。', { basis: [evidence(latest, '客户还没得到回答的问题')] });
    }
    return recommendation('watch', '暂时不用急着回', '客户没有在等我们回答的问题，我们也没有发了没回的消息。',
      '等客户说出更具体的需求再更新。', { basis: [evidence(latest, '客户最近说的话')] });
  }
  const qualified = Boolean(picture.fields?.needs?.value || question || ['S', 'A', 'B'].includes(active?.grade));
  if (attempts >= 2 || !qualified && days >= 7) {
    return recommendation('watch', '少发点，别催了',
      attempts >= 2 ? '已经好几天发消息客户都没回。' : '客户这轮没回，也还没说清楚要买什么。',
      (question ? '先把「' + question.label + '」的答案准备好。' : '') +
      '别再反复催。到回看日期再看看，客户有新消息或说出明确需求再联系。',
      { time: reviewOn(finalSend.at, 14) });
  }
  if ((callerOnly.test(contactRule) || timeChoice.test(contactRule)) && contactRule) {
    return recommendation('watch', '注意客户要求的联系方式', '客户对联系方式或时间有要求。',
      '先看清楚客户能接受的方式和时间，再决定要不要联系。', { blocker: '要按客户要求的方式联系' });
  }
  const date = workDay(maxDay(today, addDays(sendDay, qualified ? 3 : 7)));
  return recommendation('activate', date > today ? '先等客户回复' : '可以再问一次',
    qualified ? '客户有具体需求，但我们上次问的还没回。' : '客户这轮没回，可以发一句简单的话问问还感不感兴趣。',
    (question?.action || '发一条简短的企微消息，问问客户还需不需要。') +
      ' 这次还不回就先放着。', { time: { date, type: 'activation' } });
}
