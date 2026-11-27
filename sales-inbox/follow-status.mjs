// 跟进状态自动识别：不让销售自己整理。
// 规则看聊天时间；「客户明确不要」「客户说以后再说」交给 DeepSeek 在画像里判断（portrait.card.outcome）。
// 聊天没同步完整的销售，按他最后同步到的时间算「几天没回」，免得把客户误判成待二次激活。
export const followStatusDefaults = { newDays: 2, waitDays: 3 };
const DAY = 86400000;

const time = value => { const at = Date.parse(value); return Number.isFinite(at) ? at : NaN; };
const md = at => { const date = new Date(at); return Number.isFinite(date.getTime()) ? (date.getMonth() + 1) + '/' + date.getDate() : ''; };
const daysBetween = (from, to) => Math.max(0, Math.floor((to - from) / DAY));

export function followRules(profile) {
  const daily = profile?.daily || {};
  const pick = (value, fallback, max) => Number.isInteger(value) && value >= 1 && value <= max ? value : fallback;
  return { newDays: pick(daily.newDays, followStatusDefaults.newDays, 14), waitDays: pick(daily.waitDays, followStatusDefaults.waitDays, 30) };
}

// sync: { until: 毫秒（聊天同步到哪一刻）, fresh: 是否正常在同步, ever: 是否同步过 }
export function followStatus({ lead, facts = {}, outcome = null, deal = null, outcomeStatus, sync = {}, rules = followStatusDefaults, now = Date.now() }) {
  const lastIn = time(facts.lastIncomingAt);
  const lastOut = time(facts.lastOutgoingAt);
  const until = Number.isFinite(sync.until) ? Math.min(sync.until, now) : now;
  const stale = !sync.fresh;
  const note = !sync.ever ? '这位销售的聊天还没同步过，可能其实聊过' : stale && Number.isFinite(sync.until) ? '聊天只同步到 ' + md(sync.until) + '，状态可能不准' : '';
  const result = (queueStatus, reason, extra = {}) => ({ queueStatus, reason, ...(note && queueStatus !== 'closed' && { uncertain: note }), ...extra });

  if (lead?.wecom?.removed) return { queueStatus: 'closed', reason: '客户删了好友' };
  // 确认过的成交：客户成交后没再主动说话，就算结束（成交）；客户后来又来问，回到跟进中
  const endOfDealDay = deal ? time(deal.date + 'T23:59:59.999+08:00') : NaN;
  const confirmedAt = time(deal?.confirmedAt);
  const dealAt = Number.isFinite(confirmedAt) ? Math.min(confirmedAt, endOfDealDay) : endOfDealDay;
  if (deal && !(Number.isFinite(lastIn) && Number.isFinite(dealAt) && lastIn > dealAt)) {
    return { queueStatus: 'closed', reason: '已成交 ¥' + deal.amount + (deal.product ? '（' + deal.product + '）' : ''), won: true };
  }
  // AI 判断：只有在客户那句话之后没再说话，才算数；客户后来又开口，就重新跟进
  const said = time(outcome?.at);
  const spokeAfter = Number.isFinite(said) && Number.isFinite(lastIn) && lastIn > said + 1000;
  if (outcome?.state === 'closed' && !spokeAfter) {
    return { queueStatus: 'closed', reason: '客户说「' + outcome.quote + '」', ai: true };
  }
  if (outcome?.state === 'won' && !spokeAfter && !['confirmed', 'dismissed', 'revoked'].includes(outcomeStatus)) {
    return result('following', '可能成交了：客户说「' + outcome.quote + '」，在日报里确认一下', { ai: true });
  }
  if (outcome?.state === 'later' && !spokeAfter) {
    return result('reactivate', '客户说「' + outcome.quote + '」' + (outcome.until ? '，' + md(outcome.until + 'T00:00:00') + ' 再联系' : ''),
      { ai: true, ...(outcome.until && { suggestedNextAt: outcome.until }) });
  }
  const hasIn = Number.isFinite(lastIn), hasOut = Number.isFinite(lastOut);
  if (!hasIn && !hasOut) {
    const added = time(lead?.enteredAt);
    const age = Number.isFinite(added) ? daysBetween(added, now) : null;
    if (age == null || age < rules.newDays) return result('first', age == null ? '刚加上，还没聊过' : age === 0 ? '今天刚加' : '加了 ' + age + ' 天，还没聊过');
    // 聊天没同步完整：只能看到同步到的那一刻为止有没有聊过，看不到的就先别判成待激活
    if (!sync.fresh) {
      const seen = Number.isFinite(added) && Number.isFinite(sync.until) ? daysBetween(added, until) : null;
      if (seen == null || seen < rules.newDays) return result('first', '加了 ' + age + ' 天，聊天没同步到，看不出聊没聊过');
    }
    return result('reactivate', '加了 ' + age + ' 天还没聊过');
  }
  if (hasIn && (!hasOut || lastIn >= lastOut)) {
    const waited = daysBetween(lastIn, until);
    if (waited >= rules.waitDays * 2) return result('reactivate', '客户 ' + waited + ' 天前说的话一直没回他');
    return result('following', waited === 0 ? '客户刚说话，等我们回' : '客户 ' + waited + ' 天前说的，还没回他');
  }
  const silent = daysBetween(lastOut, until);
  if (silent < rules.waitDays) return result('following', silent === 0 ? '今天刚发，等客户回' : '我们 ' + silent + ' 天前发的，等客户回');
  return result('reactivate', hasIn ? '客户 ' + silent + ' 天没回' : '发了 ' + silent + ' 天，客户一直没回过');
}

export const followStatusLabels = { first: '刚加上', following: '跟进中', reactivate: '待二次激活', closed: '已结束' };
