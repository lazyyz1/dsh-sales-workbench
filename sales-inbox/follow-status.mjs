// 按最近一次跟进记录判断跟进状态，成交记录和画像里的客户态度（portrait.card.outcome）优先。
export const followStatusDefaults = { newDays: 2, waitDays: 3 };
const DAY = 86400000;

const time = value => typeof value === 'number' ? value : Date.parse(value);
const md = at => { const date = new Date(at); return Number.isFinite(date.getTime()) ? (date.getMonth() + 1) + '/' + date.getDate() : ''; };
const daysBetween = (from, to) => Math.max(0, Math.floor((to - from) / DAY));

export function followRules(profile) {
  const daily = profile?.daily || {};
  const pick = (value, fallback, max) => Number.isInteger(value) && value >= 1 && value <= max ? value : fallback;
  return { newDays: pick(daily.newDays, followStatusDefaults.newDays, 14), waitDays: pick(daily.waitDays, followStatusDefaults.waitDays, 30) };
}

export function followStatus({ lead, facts = {}, outcome = null, deal = null, outcomeStatus, lastActivityAt, rules = followStatusDefaults, now = Date.now() }) {
  const lastIn = time(facts.lastIncomingAt);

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
    return { queueStatus: 'following', reason: '可能成交了：客户说「' + outcome.quote + '」，在日报里确认一下', ai: true };
  }
  if (outcome?.state === 'later' && !spokeAfter) {
    return { queueStatus: 'reactivate', reason: '客户说「' + outcome.quote + '」' + (outcome.until ? '，' + md(outcome.until + 'T00:00:00') + ' 再联系' : ''),
      ai: true, ...(outcome.until && { suggestedNextAt: outcome.until }) };
  }
  const activity = time(lastActivityAt);
  if (!Number.isFinite(activity)) {
    const added = time(lead?.enteredAt);
    const age = Number.isFinite(added) ? daysBetween(added, now) : null;
    if (age == null || age < rules.newDays) return { queueStatus: 'first', reason: age == null ? '刚加上，还没聊过' : age === 0 ? '今天刚加' : '加了 ' + age + ' 天，还没聊过' };
    return { queueStatus: 'reactivate', reason: '加了 ' + age + ' 天还没有跟进记录' };
  }
  const silent = daysBetween(activity, now);
  if (silent < rules.waitDays) return { queueStatus: 'following', reason: silent === 0 ? '今天有跟进' : silent + ' 天前有跟进' };
  return { queueStatus: 'reactivate', reason: silent + ' 天没有新的跟进记录' };
}

export const followStatusLabels = { first: '刚加上', following: '跟进中', reactivate: '待二次激活', closed: '已结束' };
