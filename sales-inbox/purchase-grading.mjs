import { contextHash } from './customer-ai-context.mjs';
import { planPermission } from './plan-contact.mjs';
import { historicalProduct } from './business-profile.mjs';

export const purchaseRulesVersion = 'purchase-intent-2026-11-25-v2';
export const purchaseGrades = ['S', 'A', 'B', 'C'];
export const requiredForS = {
  fit: '需求和产品对得上', planAccepted: '认可了方案', quoteAccepted: '接受了报价',
  funds: '钱的问题能解决', decision: '知道谁拍板', buy: '说了什么时候买',
};
const labels = {
  ...requiredForS, progress: '愿意实质推进', interest: '了解比较', plan: '方案版本', quote: '报价版本',
  budget: '明确预算', objection: '顾虑', low: '近期意向低', pause: '暂停跟进', stop: '停止联系',
  channel: '联系渠道限制', resume: '允许范围内复联', close: '不适配／无效',
  won: '成交记录', paid: '收款记录', rejectQuote: '撤回报价认可',
  withdrawFunds: '费用条件撤回', veto: '决策条件失效',
};
export const purchaseInstructions = `purchaseItems 是本次统一结果的数组，每项是 {name, ref, quote, signals}。
name 是原话出现的产品或购买事项。ref 和 quote 是定位该事项的消息编号和逐字原话。不同产品、每次购买、续费或增购分别列项。未知事项输出 []。
signals 项是 {kind, ref, quote, questionRef?, basisRef?, validUntil?}，kind 只从 ${Object.keys(labels).join(',')} 选择。
每条用相关原话分句，ref 原样引用。短答必须提供唯一相邻的 questionRef。planAccepted 指向实际方案的 basisRef；quoteAccepted 指向实际有效报价的 basisRef。
客户直接提出要做什么产品或系统时，即使尚未明确实施细节，也应列为购买事项并引用需求原话。不要自行改写原话中的产品名称。
plan 和 quote 的原话应含适用范围。quote 加 validUntil（YYYY-MM-DD，只有记录明确写明时才填）。报价版本或范围变了，旧认可不可移用。
S 的必要信号是 ${Object.keys(requiredForS).join(',')}。只提记录与证据，勿输出等级。拟签约、付款安排不能当成 won 或 paid。
销售报价只做方案/报价来源。客户自述或注明记录人、时间及确定客户行为的人工记录才做其余证明。无可靠业务核验，勿填成交或到账。
暂停、停止、渠道限制、不适配、成交、收款分开。不要把问价、收资料、看合同、改沟通时间或一般异议当成购买动作、低意向或恢复联系。
本轮未提及的旧事项仍可用已保存的有效证据。新否决、撤回、替代和条件变更需要引用，不因省略而恢复旧承诺。`;

const money = /(?:[¥￥]\s*)?(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百千]+)\s*(?:万元|万块|万|千元|元)/;
const tentative = /如果|假如|假设|可能|预计|看情况|未定|还没(?:定|批)|朋友说|听说/;
const system = /现在可以开始聊天|联系人验证|已添加你为联系人|好友申请/;
const shortReply = /^(?:好(?:的|啊|呀)?|同意|可以(?:的)?|没问题|行|对)[。！，!,.\s]*$/;
const strongPositive = /认可|同意|接受|确认|没问题|就按|按这个|可以(?:执行|签|付|购买)|通过/;
const rejects = /不(?:再)?(?:认可|同意|接受|考虑|购买|采购)|拒绝|否决|撤回|取消|没批|未批|暂停/;
const stop = /(?:以后|从今以后)?(?:不要|别|请勿|停止|拒绝)(?:再|主动|给我|与我)?(?:联系|触达)(?:我)?/;
export const contactStopPattern = stop;
const noPhone = /(?:不|不要|别|拒绝|不方便).{0,5}(?:打电话|电话联系|电话|语音)|只(?:用|接受|能)(?:用)?(?:微信|文字)/;
const purchaseWords = /签约|签合同|报名|下单|购买|采购|付款|支付|打款|订购/;
const trim = (value, max = 180) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const compact = input => trim(input, 500).replace(/[\s《》【】]/g, '').toLowerCase();
const plainName = value => trim(value, 100).replace(/[<>\r\n]/g, '');
const sameText = (text, quote) => quote?.length > 0 && compact(text).includes(compact(quote));
const proofKey = proof => [proof.kind, proof.evidence.id, proof.evidence.version, proof.quote, proof.basis?.id, proof.basis?.version].join('|');
const hashItem = name => 'purchase-' + contextHash(compact(name)).slice(0, 20);
const when = proof => Date.parse(proof.evidence.at);
const byTime = (a, b) => when(a) - when(b);
const within = (a, b) => Date.parse(b.at) - Date.parse(a.at) >= 0 && Date.parse(b.at) - Date.parse(a.at) <= 1200000;
const byDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayOf = at => byDate.format(new Date(at));
const daysAfter = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const sentenceList = text => text.match(/[^，、。；！？!?\n]+[！？?]?/g) || [];
const versionIn = text => text.match(/\bV\d+(?:\.\d+)?/i)?.[0].toUpperCase();
const priceIn = text => compact(text.match(money)?.[0]).replace(/万元|万块/g, '万');
const directBuild = /^我(?:们)?(?:这边|现在|主要)?(?:想(?:要)?(?:做|搭建|开发)|希望(?:做|搭建|开发)|需要(?:做|搭建|开发)?|打算(?:做|搭建|开发))\s*(?:一个|一套|一款)?\s*([^，、。；！？!?\n]{2,32}?(?:工作台|系统|平台|工具))(?=\s|给|供|用于|用来|作为|来|$)/;

function evidenceFor(message) {
  return { id: message.evidenceId || message.id, version: contextHash([message.at, message.from, message.text, message.source, message.recorder]),
    at: message.at, from: message.from, source: message.source, text: message.text, ...(message.recorder && { recorder: message.recorder }) };
}

function dateMention(text, at) {
  const date = text.match(/(20\d{2})[-年\/.]\s*(\d{1,2})[-月\/.]\s*(\d{1,2})日?/);
  if (date) {
    const iso = date[1] + '-' + date[2].padStart(2, '0') + '-' + date[3].padStart(2, '0');
    return Number.isFinite(Date.parse(iso)) && daysAfter(iso, 0) === iso ? iso : null;
  }
  const day = dayOf(at);
  if (/后天/.test(text)) return daysAfter(day, 2);
  if (/明天|明日/.test(text)) return daysAfter(day, 1);
  if (/今天|今日/.test(text)) return day;
  const weekday = text.match(/(?:(本|这|下)\s*)?(?:周|星期)([一二三四五六日天])/);
  if (!weekday) return null;
  const weekdayIndex = '日一二三四五六'.indexOf(weekday[2].replace('天', '日'));
  const current = new Date(day + 'T00:00:00Z').getUTCDay();
  const delta = (weekdayIndex || 7) - (current || 7);
  return daysAfter(day, weekday[1] === '下' ? delta + 7 : !weekday[1] && delta < 0 ? delta + 7 : delta);
}

function isCustomerRecord(message, scope) {
  return message.from === '客户' || message.from === '人工记录' && message.recorder &&
    /客户(?:原话|现场|在|答复|表示|已|明确|同意|提交|认可|拒绝)|财务核验|到账回执|收款回执|成交订单/.test(scope);
}

function supports(kind, text, prompt = '') {
  const stated = text + (prompt ? ' ' + prompt : '');
  if (['fit', 'progress', 'planAccepted', 'quoteAccepted', 'funds', 'decision', 'buy', 'budget'].includes(kind) &&
      (tentative.test(stated) || rejects.test(stated))) return false;
  if (kind === 'fit') return /需要|需求|想(?:要)?(?:解决|做|买|采购)|要解决|目标|很乱|漏跟进|问题|难点|卡在|用来|目前缺|缺少|做不了/.test(text);
  if (kind === 'interest') return /了解|比较|看看|考虑|评估|关注|感兴趣/.test(stated) && !/仅(?:领|想领)资料/.test(stated);
  if (kind === 'progress') return /评估|实施|落地|交付|部署|对接|范围|预算|决策|提供.{0,12}(?:业务|数据|需求|清单)|给你.{0,10}(?:数据|清单)|提交|讨论/.test(stated) &&
    /愿意|可以|同意|约|会|请|提供|发给|给你|想|聊|评估|提交|发来|讨论|确认|先谈/.test(stated) &&
    !/^(?:发来看看|收到了|发合同看看)[。！!]*$/.test(text);
  if (kind === 'plan') return /方案|套餐|课程计划/.test(text) && /包含|交付|范围|实施|服务|课时|版本|\bV\d/i.test(text);
  if (kind === 'quote') return /报价|售价|费用|价格/.test(text) && money.test(text) && !/估价|估算|大约|起步价|意向价/.test(text);
  if (kind === 'planAccepted') return strongPositive.test(stated) && /方案|范围|交付|套餐|课程计划/.test(stated) &&
    !/收到|发来|发我|看看|考虑/.test(stated);
  if (kind === 'quoteAccepted') return strongPositive.test(stated) && /报价|价格|费用|金额/.test(stated) && !/收到|发来|发我|看看|申请|能否/.test(stated);
  if (kind === 'funds') return /(?:预算|资金|费用|款项).{0,15}(?:已批|有|足够|落实|可行|够|到位)|可以.{0,16}(?:支付|付|按报价|承担)|按.{0,16}(?:付款|支付).{0,9}(?:可行|没问题|能付|可以)/.test(stated);
  if (kind === 'budget') return /预算|投入|经费/.test(text) && money.test(text);
  if (kind === 'decision') return /本人.{0,12}(?:决定|拍板)|(?:我|老板|合伙人|负责人|董事会).{0,15}(?:决定|拍板|审批|共同决定|一起确认|已同意|负责签)|由.{1,18}(?:决定|共同确认|签字)|需与.{1,18}(?:共同决定|共同确认)/.test(stated);
  if (kind === 'buy') return purchaseWords.test(stated) && !/看看|评估|收到|介绍|演示|开会|发合同/.test(stated) &&
    (strongPositive.test(stated) || /就|安排|准备|计划|定在|会|付款|签约/.test(stated));
  if (kind === 'low') return /近期不(?:买|采购|购买|需要)|(?:今年|本年|暂时|暂不|目前)不?(?:买|采购|购买|考虑)|明年.{0,20}(?:再考虑|再买|再采购)|需求(?:很弱|不急)|不准备(?:买|采购|购买)/.test(text);
  if (kind === 'pause') return /暂停|暂缓|先停|先搁置|延后(?:项目|采购|实施)/.test(text);
  if (kind === 'stop') return stop.test(text) || /(?:不要|别|停止|请勿)(?:再)?推荐/.test(text);
  if (kind === 'channel') return noPhone.test(text);
  if (kind === 'resume') return /(?:同意|允许|可以|请你).{0,55}(?:主动联系|再联系|发消息|复联|跟进|推荐)/.test(text) &&
    !rejects.test(text) && !tentative.test(text);
  if (kind === 'close') return /不适配|不符合|不用跟进|找错人|加错|无效线索|我们不做/.test(text);
  if (kind === 'won') return /(?:成交订单|已签订单|合同已签|订单已完成|服务已启动履约)/.test(text);
  if (kind === 'paid') return /财务核验.{0,12}到账|收款回执|到账回执|订单支付成功/.test(text);
  if (kind === 'rejectQuote') return /(?:报价|价格|费用).{0,16}(?:不接受|拒绝|取消|不认)|不接受.{0,12}(?:报价|价格)/.test(text);
  if (kind === 'withdrawFunds') return /预算.{0,14}(?:撤回|取消|未批|没批|暂停)|撤回.{0,8}预算/.test(text);
  if (kind === 'veto') return /(?:合伙人|老板|负责人|审批人|董事会).{0,15}(?:不同意|不认可|否决|未批)/.test(text);
  return kind === 'objection' && /有点贵|太贵|分期|担心|顾虑|比较/.test(text);
}

function scopeText(message, quote, name, others) {
  const clauses = sentenceList(message.text).map(part => part.trim());
  const matched = clauses.filter(part => sameText(part, quote));
  const scoped = matched.find(part => sameText(part, name)) || (matched.length === 1 ? matched[0] : '');
  if (scoped && !others.some(other => sameText(scoped, other))) return scoped;
  return '';
}

export function collectPurchaseEvidence(raw, evidence, stored = [], all = evidence, products) {
  const source = new Map(evidence.map((message, index) => [message.ref, [message, index]]));
  const current = new Map(all.map(message => {
    const found = evidenceFor(message);
    return [found.id, found.version];
  }));
  const active = found => Boolean(found?.id && current.get(found.id) === found.version);
  const items = new Map(stored.map(item => [item.id, { ...item,
    proofs: item.proofs.filter(proof => active(proof.evidence) && (!proof.question || active(proof.question)) && (!proof.basis || active(proof.basis))) }]));
  const drafts = Array.isArray(raw) ? (products ? [...raw].sort((a, b) =>
    Date.parse(source.get(a?.ref)?.[0]?.at) - Date.parse(source.get(b?.ref)?.[0]?.at)) : raw) : [];
  const draftIds = new Map();
  // 产品用于找同一事项，商机主键仍关联原始证据和人工评级。
  const resolved = new WeakMap();
  function productFor(item) {
    if (!products) return;
    if (!resolved.has(item)) resolved.set(item, historicalProduct(products, item));
    return resolved.get(item);
  }
  // 一条消息即使紧邻唯一商机，明确点名另一款的内容也不能当作这笔的证据。
  const mentionsOther = (text, product) => product && products.some(other => other.productId !== product.productId &&
    [other.name, ...other.aliases].some(alias => sameText(text, alias)));
  const sameProduct = (left, right) => {
    const product = productFor(left);
    return product ? productFor(right)?.productId === product.productId : hashItem(left.name) === hashItem(right.name);
  };
  for (const item of drafts) {
    const name = plainName(item?.name);
    const root = source.get(item?.ref)?.[0];
    const quote = trim(item?.quote, 400);
    if (!name || !root || !sameText(root.text, quote) || !sameText(quote, name) || system.test(quote) ||
        tentative.test(quote) || !isCustomerRecord(root, quote) || !Array.isArray(item.signals)) continue;
    const rootEvidence = evidenceFor(root);
    const target = { name };
    const productId = productFor(target)?.productId;
    const related = [...items.values()].filter(previous => sameProduct(target, previous));
    const sameRoot = related.find(previous => previous.root.id === rootEvidence.id);
    const mostRecent = related.filter(previous => Date.parse(previous.root.at) <= Date.parse(root.at))
      .sort((a, b) => Date.parse(a.root.at) - Date.parse(b.root.at)).at(-1);
    const separate = products && mostRecent && /再次|再买|再订|续费|增购|复购|第二次|另[一\d]|新一(?:期|批)/.test(quote) &&
      (Date.parse(root.at) - Date.parse(mostRecent.root.at) > 86400000 ||
        mostRecent.proofs.some(row => ['won', 'close', 'paid'].includes(row.kind) && when(row) < Date.parse(root.at)));
    const id = !products ? hashItem(name) : sameRoot?.id || (!separate && mostRecent?.id) ||
      (related.length ? hashItem(name + '|' + rootEvidence.id) : hashItem(name));
    const existing = items.get(id);
    draftIds.set(item, id);
    items.set(id, { ...existing, id, name: products && existing ? existing.name : name,
      ...(!existing && productId && { productId }),
      root: products && existing ? existing.root : rootEvidence, proofs: existing?.proofs || [] });
  }
  function inOpportunity(item, message) {
    if (!products) return true;
    const related = [...items.values()].filter(other => other.id !== item.id && sameProduct(item, other));
    if (!related.length) return true;
    const at = Date.parse(message.at);
    const start = Date.parse(item.root.at);
    const end = Math.min(Infinity, ...related.map(row => Date.parse(row.root.at)).filter(value => value > start));
    return at >= start && at < end;
  }
  for (const draft of drafts) {
    const name = plainName(draft?.name);
    const item = items.get(products ? draftIds.get(draft) : hashItem(name));
    if (!item || !Array.isArray(draft.signals)) continue;
    const otherNames = [...items.values()].filter(currentItem => currentItem.id !== item.id &&
      !sameText(name, currentItem.name) && (!products || !sameProduct(item, currentItem))).map(currentItem => currentItem.name);
    const distinct = new Map(item.proofs.map(proof => [proofKey(proof), proof]));
    for (const signal of draft.signals) {
      const kind = signal?.kind;
      if (!Object.hasOwn(labels, kind)) continue;
      const value = trim(signal.quote, 400);
      const [message, index] = source.get(signal.ref) || [];
      if (!message || !inOpportunity(item, message) || !sameText(message.text, value) || !evidenceFor(message).id) continue;
      const text = scopeText(message, value, name, otherNames);
      if (!text || system.test(text) || (!sameText(text, name) && mentionsOther(text, productFor(item)))) continue;
      const previous = evidence[index - 1];
      const question = previous?.ref === signal.questionRef && previous?.from === '销售' && within(previous, message) &&
        sameText(previous.text, name) && !otherNames.some(other => sameText(previous.text, other)) ? previous : null;
      const wantsContext = shortReply.test(text);
      if (wantsContext && (!question || !/[?？]|能否|是否|可以吗/.test(question.text) || /以及|同时|还是|或者|[?？].*[?？]/.test(question.text))) continue;
      const basis = source.get(signal.basisRef)?.[0];
      if (basis && (!inOpportunity(item, basis) || basis.from !== '销售' && basis.from !== '人工记录' || Date.parse(basis.at) > Date.parse(message.at) ||
          !sameText(basis.text, name) || otherNames.some(other => sameText(basis.text, other)))) continue;
      if (!sameText(text, name) && !question && !basis && item.root.id !== evidenceFor(message).id &&
          (otherNames.length || !within(item.root, message))) continue;
      if ((kind === 'planAccepted' || kind === 'quoteAccepted') && !basis) continue;
      if (basis && (kind === 'planAccepted' || kind === 'quoteAccepted')) {
        const wording = wantsContext ? question.text : text;
        const version = versionIn(wording);
        const price = kind === 'quoteAccepted' ? priceIn(wording) : '';
        if (version && versionIn(basis.text) !== version || price && priceIn(basis.text) !== price) continue;
      }
      if (kind === 'plan' || kind === 'quote') {
        if (message.from !== '销售' && !isCustomerRecord(message, text)) continue;
      } else if (!isCustomerRecord(message, text)) continue;
      if ((kind === 'paid' || kind === 'won') && !(message.from === '人工记录' && message.recorder)) continue;
      if (!supports(kind, text, wantsContext ? question.text : '')) continue;
      const proof = { kind, quote: text, evidence: evidenceFor(message),
        ...(question && { question: evidenceFor(question) }), ...(basis && { basis: evidenceFor(basis) }) };
      if (kind === 'quote') {
        proof.validUntil = /有效期|有效至|有效到|截止/.test(text) ? dateMention(text, message.at) : null;
      }
      if (kind === 'buy') proof.purchaseDay = dateMention(text + (question ? ' ' + question.text : ''), message.at);
      if (kind === 'budget') proof.value = text.match(money)?.[0];
      if (kind === 'resume' && sameText(text, name)) {
        const channel = text.match(/(?:通过|用|仅限)\s*(微信|文字|电话)/)?.[1];
        const day = dateMention(text, message.at);
        if (channel && day) proof.allowance = { channel, day };
      }
      distinct.set(proofKey(proof), proof);
    }
    item.proofs = [...distinct.values()].sort(byTime);
  }
  // Apply clearly worded changes even when the current response omitted a negative signal.
  for (const item of items.values()) {
    const otherNames = [...items.values()].filter(other => other.id !== item.id && !sameText(item.name, other.name) &&
      (!products || !sameProduct(item, other))).map(other => other.name);
    const product = productFor(item);
    const names = product ? [item.name, product.name, ...product.aliases] : [item.name];
    for (const message of all) {
      if (!inOpportunity(item, message)) continue;
      if (message.from === '销售' && evidenceFor(message).id) {
        for (const quoted of sentenceList(message.text)) {
          if (!names.some(name => sameText(quoted, name)) || tentative.test(quoted) || otherNames.some(name => sameText(quoted, name))) continue;
          if (products && /(?:撤回|作废|取消).{0,12}(?:报价|价格)|(?:报价|价格).{0,12}(?:已作废|撤回|不再有效)/.test(quoted) &&
              !item.proofs.some(proof => proof.kind === 'rejectQuote' && proof.evidence.id === evidenceFor(message).id)) {
            item.proofs.push({ kind: 'rejectQuote', quote: quoted, evidence: evidenceFor(message) });
            continue;
          }
          for (const kind of ['plan', 'quote']) {
            if (!supports(kind, quoted) || item.proofs.some(proof => proof.kind === kind && proof.evidence.id === evidenceFor(message).id)) continue;
            const validUntil = kind === 'quote' && /有效期|有效至|有效到|截止/.test(quoted) ? dateMention(quoted, message.at) : null;
            item.proofs.push({ kind, quote: quoted, evidence: evidenceFor(message), ...(kind === 'quote' && { validUntil }) });
          }
        }
      }
      if (!isCustomerRecord(message, message.text) || !evidenceFor(message).id) continue;
      for (const quote of sentenceList(message.text)) {
        const scoped = names.some(name => sameText(quote, name)) && !otherNames.some(name => sameText(quote, name)) ||
          items.size === 1 && within(item.root, message) && !mentionsOther(quote, product);
        if (!scoped || tentative.test(quote)) continue;
        for (const kind of ['rejectQuote', 'withdrawFunds', 'veto', 'pause', 'low', 'stop', 'close', 'channel']) {
          if (supports(kind, quote) && !item.proofs.some(proof => proof.kind === kind && proof.evidence.id === evidenceFor(message).id)) {
            item.proofs.push({ kind, quote, evidence: evidenceFor(message) });
          }
        }
      }
    }
    item.proofs.sort(byTime);
  }
  return [...items.values()].filter(item => active(item.root) || item.proofs.length);
}

function purchasesFromDossier(needs, evidence) {
  if (!needs?.length || !evidence.length) return [];
  const byId = new Map(evidence.map(message => [evidenceFor(message).id, message]));
  const drafts = needs.flatMap(fact => {
    const message = byId.get(fact.evidenceId);
    if (message?.from !== '客户' || fact.actor !== '客户' || fact.state || fact.action) return [];
    const quote = sentenceList(fact.excerpt).map(clause => clause.trim()).find(clause =>
      sameText(message.text, clause) && directBuild.test(clause) &&
      !/[？?]|如果|假如|或者|还是|想了解|不需要|不想/.test(clause));
    const name = quote?.match(directBuild)?.[1];
    if (!name || /^(?:一个|一套|一款|这个|那个|某个|新的?)(?:工作台|系统|平台|工具)$/.test(name)) return [];
    return [{ name, ref: message.ref, quote, signals: [{ kind: 'fit', ref: message.ref, quote }] }];
  });
  return collectPurchaseEvidence(drafts, evidence).map(item => ({ ...item, dossierFallback: true }));
}

const valueKinds = { budget: '预算', needs: '需求', decision: '决策关系' };
export const purchaseEditableFields = Object.keys(valueKinds);
export function purchaseInput(lead, stored, today, profile) {
  return purchaseProjection(lead, stored, { today, profile }).items.map(item => ({
    id: item.id, name: item.name,
    ...(profile?.products.some(row => row.productId === item.productId) && { productId: item.productId }),
    fields: Object.fromEntries(Object.entries(item.fields).map(([key, value]) =>
      [key, { state: value.state, value: value.value, source: value.manual ? '人工' : '客户表达' }])),
  }));
}

function purchaseFields(lead, item, active) {
  return Object.fromEntries(Object.entries(valueKinds).map(([key, label]) => {
    const edit = (lead.events || []).find(event => event.type === 'purchase-fact' && event.purchaseId === item.id && event.field === key);
    const proof = { budget: active.budget, needs: active.fit, decision: active.decision }[key];
    const manual = edit && edit.mode !== 'restore';
    const automatic = proof?.value || proof?.quote || '';
    return [key, { label, state: manual ? edit.value ? 'value' : 'cleared' : automatic ? 'value' : 'unknown',
      value: manual ? edit.value : automatic, manual: Boolean(manual), source: manual ? null : proof || null,
      ...(manual && automatic && automatic !== edit.value && { conflict: proof }) }];
  }));
}

function evaluate(item, lead, today, globalStop, version, previous, profile) {
  const latest = kind => item.proofs.findLast(proof => proof.kind === kind);
  const after = (proof, later) => proof && (!later || when(proof) > when(later)) ? proof : null;
  const plan = latest('plan');
  const quote = latest('quote');
  const pause = latest('pause');
  const low = latest('low');
  const progress = latest('progress');
  const cancelled = [pause, low].filter(Boolean).sort(byTime).at(-1);
  const bound = (proof, current) => proof?.basis?.id === current?.evidence?.id && proof?.basis?.version === current?.evidence?.version ? proof : null;
  const rejection = latest('rejectQuote');
  const acceptedQuote = quote && bound(after(after(latest('quoteAccepted'), rejection), cancelled), quote);
  const withdrawn = quote && ((rejection && when(rejection) >= when(quote) && !acceptedQuote) ||
    (plan && when(quote) < when(plan)));
  const quoteState = !quote ? 'unknown' : withdrawn ? 'withdrawn' : quote.validUntil && quote.validUntil < today ? 'expired' :
    acceptedQuote ? 'accepted' : quote.validUntil ? 'valid' : 'unknown';
  const verifiedQuote = profile ? ['valid', 'accepted'].includes(quoteState) ? quote : null :
    quote?.validUntil >= today && (!plan || when(quote) >= when(plan)) ? quote : null;
  const active = {
    fit: latest('fit'),
    planAccepted: bound(after(latest('planAccepted'), cancelled), plan),
    quoteAccepted: bound(after(after(latest('quoteAccepted'), latest('rejectQuote')), cancelled), verifiedQuote),
    funds: after(latest('funds'), latest('withdrawFunds')),
    decision: after(latest('decision'), latest('veto')),
    buy: after(latest('buy'), cancelled),
    budget: after(latest('budget'), latest('withdrawFunds')),
  };
  if (active.buy?.purchaseDay && active.buy.purchaseDay < today) active.buy = null;
  const fields = purchaseFields(lead, item, active);
  if (fields.budget.manual && (fields.budget.state === 'cleared' || fields.budget.conflict) &&
      !(active.quoteAccepted && /可以.{0,12}按报价.{0,15}(?:支付|付款)|按报价.{0,15}(?:支付|付款).{0,8}(?:可行|没问题)/.test(active.funds?.quote || ''))) {
    active.funds = null;
  }
  if (fields.decision.manual && (fields.decision.state === 'cleared' || fields.decision.conflict)) active.decision = null;
  const signals = profile?.grading.signals;
  const proofFor = kind => active[kind] || (kind === 'progress' ? progress || active.buy : kind === 'low' ? low : latest(kind));
  const configuredS = signals?.S || Object.keys(requiredForS);
  const proof = kind => Object.hasOwn(active, kind) ? active[kind] : proofFor(kind);
  const satisfied = configuredS.filter(kind => proof(kind)).map(kind => ({ kind, label: labels[kind], proof: proof(kind) }));
  const missing = configuredS.filter(kind => !proof(kind)).map(kind => labels[kind]);
  const decisive = [progress, active.buy].filter(Boolean).sort(byTime).at(-1);
  const lowNow = low && (!decisive || when(low) >= when(decisive));
  const paused = pause && (!decisive || when(pause) >= when(decisive));
  const closed = latest('close'), won = latest('won'), paid = latest('paid');
  const stopProof = globalStop || latest('stop');
  const resume = latest('resume');
  const channel = latest('channel');
  const fresh = resume && (!stopProof || stopProof.evidence && when(resume) > when(stopProof));
  const allowance = fresh && resume.allowance?.day >= today &&
    !(channel && resume.allowance.channel === '电话' && when(channel) >= when(resume)) ? resume.allowance : null;
  const restriction = {
    status: stopProof ? 'stopped' : closed ? 'closed' : won ? 'won' : paused ? 'paused' : 'open',
    proof: stopProof || closed || won || (paused ? pause : null),
    channel: channel || null, allowance,
    recontact: allowance ? '仅限明确范围' : '未确认', recontactProof: resume || null,
  };
  const meets = grade => signals[grade].every(kind => kind === 'low' ? lowNow : proof(kind));
  const grade = signals ? closed || won ? null : lowNow && meets('C') ? 'C' : !missing.length && !paused && !lowNow ? 'S' :
    !paused && meets('A') ? 'A' : meets('B') ? 'B' : meets('C') ? 'C' : null :
    closed || won ? null : lowNow ? 'C' : !missing.length && !paused ? 'S' :
    active.fit && decisive && !paused ? 'A' : active.fit ? 'B' : null;
  const status = grade ? 'ready' : 'undecided';
  const reason = ({ S: '成交条件基本都齐了',
    A: '需求清楚，也在往前推，还差几件事没谈定',
    B: '客户问了具体问题，还在了解、比较阶段', C: '客户说过暂时不急或意向不高' })[grade] ||
    (won ? '这单已经成交' : closed ? '这单已经结束' : '聊得还太少，看不出客户具体要什么');
  let nextAction = ({ S: '把剩下的签约、付款安排落实。', A: '把「' + missing.slice(0, 2).join('、') + '」谈清楚，约好下一步。',
    B: '挑客户最关心的那个问题，准备好说明。', C: '先别催，等客户愿意再聊。' })[grade] ||
    '多聊几句，问清楚客户想要什么。';
  if (restriction.status === 'stopped') nextAction = allowance ?
    '只能在 ' + allowance.day + ' 用' + allowance.channel + '联系，聊这件事。' :
    '别再主动联系。客户来问时只回答他问的。';
  else if (restriction.status === 'paused' || restriction.status === 'closed') nextAction = '这单先不主动跟了，记录留着。';
  else if (restriction.status === 'won') nextAction = '已成交，做好交付。';
  else if (restriction.channel) nextAction += ' 只用客户同意的方式联系。';
  const blocking = closed || won || paused || (restriction.status === 'stopped' || grade === 'C') && !allowance;
  const decision = (lead.events || []).find(event => event.type === 'purchase-grade' && event.purchaseId === item.id);
  const historical = (lead.events || []).filter(event => event.type === 'purchase-grade' && event.purchaseId === item.id);
  const locked = decision && decision.mode !== 'restore';
  const receipt = locked ? { grade: decision.grade, source: decision.mode === 'adopt' ? 'adopted' : 'manual',
    at: decision.at, cleared: decision.mode === 'clear', reason: decision.reason || '' } : item.automatic || null;
  const staleReceipt = receipt?.source === 'system' && (receipt.grade !== grade || receipt.evidenceVersion !== version) ||
    receipt?.source === 'adopted' && receipt.grade === 'S' && grade !== 'S';
  const priorLevel = (staleReceipt && receipt.grade) || previous?.grade || receipt?.grade || null;
  const review = Boolean(staleReceipt || (priorLevel === 'S' && grade !== 'S'));
  const evidence = [...new Map([...satisfied.map(row => row.proof), progress, lowNow ? low : null, stopProof,
    latest('rejectQuote'), latest('withdrawFunds'), latest('veto'), latest('objection'), resume, closed, won, paid].filter(Boolean)
    .map(row => [(row.evidence?.id || 'formal') + ':' + row.quote, row])).values()];
  const product = profile && historicalProduct(profile.products, item);
  return {
    id: item.id, name: item.name || product?.name || item.productId, plan,
    ...(profile && { productId: product?.productId || item.productId || null, quoteState }),
    quotation: quote ? { ...quote, usable: Boolean(verifiedQuote), ...(profile && { state: quoteState }) } : null,
    candidate: { grade, status, reason: lowNow ? reason + ' · ' + low.quote :
      grade === 'B' && item.dossierFallback ? '客户明确想做这个，但具体做哪些、怎么做还没谈清' : reason,
      satisfied, missing: missing.slice(0, 2), evidence, nextAction,
      quality: review ? '情况有变化，需要重新看' : grade === 'S' ? '依据很充分' : grade ? '依据还不太够' : '依据不够' },
    effective: receipt, review, previousGrade: priorLevel, restriction, permittedOutreach: !blocking,
    payment: paid ? { status: 'paid', proof: paid } : active.buy && /付款|支付/.test(active.buy.quote) ?
      { status: 'planned', proof: active.buy } : { status: 'unknown', proof: null },
    fields, locked: Boolean(locked), history: historical,
  };
}

const gradeText = value => typeof value === 'string' ? value.trim() :
  value && typeof value === 'object' ? String(value.official || value.grade || '').trim() : '';
const oldGrade = lead => gradeText(lead.grade) || gradeText((lead.events || []).find(event => event.type === 'grade')?.toGrade);
function legacyFor(lead, stored) {
  const latest = (lead.events || []).find(event => event.type === 'grade');
  const cleared = !lead.grade && ['manual', 'adopted'].includes(latest?.decision) && !latest.toGrade;
  const grade = cleared ? '' : oldGrade(lead) || stored?.automatic?.grade || '';
  if (!grade && !['manual', 'adopted'].includes(latest?.decision)) return null;
  return { grade: grade || null, locked: Boolean(lead.grade || ['manual', 'adopted'].includes(latest?.decision)),
    cleared, reason: lead.cReason || latest?.gradeReason || latest?.cReason || stored?.automatic?.reason || '',
    at: latest?.at || stored?.automatic?.at || null, status: grade === 'D' ? 'legacy-review' : 'unassigned',
    contactRestriction: lead.contactRestriction || '' };
}

export function purchaseProjection(lead, stored, { today, stale = false, failed = false, evidence = [], needs = [],
  contactCorrection, profile } = {}) {
  const legacy = legacyFor(lead, stored);
  const saved = stored?.purchases;
  const global = evidence.findLast(item => isCustomerRecord(item, item.text) && sentenceList(item.text).some(clause =>
    !tentative.test(clause) && /^(?:客户(?:原话|明确(?:说|表示)?|表示)|我说过|麻烦|请|以后都?|从今以后|:|：|\s)*(?:不要|别|请勿|停止|拒绝|不再)(?:再|主动|给我|与我)*(?:联系|触达)(?:我)?[。！!\s]*$/.test(clause.trim())));
  const formalRestriction = contactCorrection && contactCorrection.formal === lead.contactRestriction ? contactCorrection.value : lead.contactRestriction;
  const globalStop = global ? { kind: 'stop', quote: global.text, evidence: evidenceFor(global) } :
    stop.test(formalRestriction || '') ? { kind: 'stop', quote: formalRestriction } : null;
  const sourceItems = saved?.items?.length ? saved.items : saved ? purchasesFromDossier(needs, evidence) : [];
  const items = sourceItems.map(item => {
    const previous = item.previousCandidate;
    const projected = evaluate(item, lead, today, globalStop, saved.evidenceVersion, previous, profile);
    if (stale || failed) projected.candidate.status = failed ? 'failed' : 'review';
    if (legacy?.grade === 'D') {
      projected.permittedOutreach = false;
      projected.candidate.nextAction = globalStop ? projected.candidate.nextAction : '先核对旧 D 的原因及联系许可。';
    }
    projected.review ||= stale;
    return projected;
  });
  const active = items.find(item => item.id === lead.activePurchaseId) || (items.length === 1 ? items[0] : null);
  const restricted = isContactRestricted(lead, { globalStop, active });
  for (const item of items) {
    if (restricted) item.candidate.nextAction = '客户已设勿扰，请勿主动联系。';
    item.version = contextHash([saved.evidenceVersion, item.id, item.candidate, item.quotation,
      item.effective, item.fields, item.restriction, item.history]);
  }
  const permission = active?.restriction.recontactProof?.evidence;
  const currentPermission = permission && evidence.find(item => {
    const source = evidenceFor(item);
    return source.id === permission.id && source.version === permission.version;
  });
  const newerRefusal = permission && evidence.some(item => isCustomerRecord(item, item.text) && Date.parse(item.at) > Date.parse(permission.at) &&
    sentenceList(item.text).some(clause => sameText(clause, active.name) && !tentative.test(clause) &&
      (supports('stop', clause) || supports('pause', clause) || supports('close', clause))));
  const noCalls = (formalRestriction && noPhone.test(formalRestriction)) || evidence.some(item =>
    isCustomerRecord(item, item.text) && Date.parse(item.at) >= Date.parse(permission?.at) && noPhone.test(item.text));
  // 默认可以正常跟进；只有客户说过别联系/先放放/不考虑、或旧 D 类时才受限。
  // 受限后若客户又明确给了「哪天、什么方式」可以联系，才按那个范围放行。
  const halted = Boolean(globalStop || legacy?.grade === 'D' || (active ? !active.permittedOutreach || active.restriction.status === 'stopped' : false));
  const allowed = Boolean(active?.permittedOutreach && active.restriction.allowance && currentPermission &&
    !newerRefusal && !(active.restriction.allowance.channel === '电话' && noCalls));
  const canProactiveOutreach = (!items.length || Boolean(active)) && (!halted || allowed);
  return { items, active, legacy, globalStop, rulesVersion: profile?.grading.ruleVersion || purchaseRulesVersion, at: saved?.at || null,
    evidenceVersion: saved?.evidenceVersion || null,
    canReply: true, canRecordInternalWork: true, canProactiveOutreach,
    // Preserve the legacy projection for clients displaying a purchase's general contact status.
    canFollow: (!globalStop || Boolean(active?.restriction.allowance)) && legacy?.grade !== 'D' &&
      (active ? active.permittedOutreach : !items.length),
    status: failed ? 'failed' : stale ? 'review' : active ? active.candidate.status : items.length ? 'choose' : 'undecided' };
}

export function isContactRestricted(lead, rating) {
  const restriction = rating?.active?.restriction;
  // 客户事后明确给了再联系许可（allowance）时，不再按勿扰处理，与 canFollow 一致。
  return lead.crmV2?.contactRestricted === true ||
    ((Boolean(rating?.globalStop) || restriction?.status === 'stopped') && !restriction?.allowance);
}

export function purchasePlanApplies(lead, rating) {
  if (!rating) return lead.grade !== 'D' && !stop.test(lead.contactRestriction || '') &&
    !planPermission(lead,null,{title:lead.nextStep,channel:lead.nextOutreachChannel}).code;
  if (!rating.active?.restriction?.allowance && stop.test(lead.contactRestriction || '')) return false;
  if (rating.active?.restriction?.allowance && !outreachPlanMatches(lead, {
    ...rating.active.restriction.allowance, purchaseId: rating.active.id,
  })) return false;
  return !planPermission(lead,rating,{title:lead.nextStep, day:lead.nextAt,
    purchaseId:lead.nextPurchaseId, channel:lead.nextOutreachChannel}).code;
}

export function outreachPlanMatches(lead, allowance) {
  const clashes = allowance?.channel === '电话' ? /(?:用|通过|改发)(?:企微|微信|文字)|发(?:企微|微信)/
    : /打电话|致电|电话联系|语音联系/;
  return Boolean(allowance?.channel && allowance.day && allowance.purchaseId && lead.nextPurchaseId === allowance.purchaseId &&
    lead.nextAt === allowance.day && lead.nextOutreachChannel === allowance.channel && !clashes.test(lead.nextStep || ''));
}

export function storePurchases({ raw, evidence, all, lead, old, signature, at, auto, today, profile }) {
  const provisional = collectPurchaseEvidence(raw, evidence, old?.purchases?.items, all, profile?.products);
  const previous = purchaseProjection(lead, old, { today, evidence: all, profile });
  const items = provisional.map(item => {
    const earlier = previous.items.find(row => row.id === item.id);
    const lastGrade = item.candidateGrade || earlier?.candidate.grade;
    const prior = lastGrade ? { grade: lastGrade, at: old?.purchases?.at } : item.previousCandidate;
    const snapshot = { ...item, previousCandidate: prior || null };
    const projection = evaluate(snapshot, lead, today, previous.globalStop, signature, prior, profile);
    snapshot.candidateGrade = projection.candidate.grade;
    if (auto && !previous.legacy?.locked && !projection.locked && projection.candidate.grade &&
        !Object.values(projection.fields).some(field => field.conflict)) {
      const next = { grade: projection.candidate.grade, source: 'system', at, evidenceVersion: signature, reason: projection.candidate.reason };
      if (item.automatic?.grade !== next.grade) snapshot.automaticHistory = [...(item.automaticHistory || []), ...(item.automatic ? [item.automatic] : [])];
      snapshot.automatic = next;
    }
    return snapshot;
  });
  return { evidenceVersion: signature, at, items };
}

export function purchaseRepairPreview(projection) {
  const legacy = projection.legacy;
  return { legacy, items: projection.items.map(item => ({ name: item.name, grade: item.candidate.grade, reason: item.candidate.reason,
    review: item.review, follow: item.restriction.status, retained: item.effective })),
    protections: [legacy?.locked && '历史人工等级或清空', legacy?.grade === 'D' && '旧 D、原因和联系限制'].filter(Boolean) };
}
