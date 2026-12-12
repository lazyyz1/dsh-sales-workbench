import { createHash, randomUUID } from 'node:crypto';
import { validBusinessDate } from './business-clock.mjs';
import { dailyAccountId } from './business-ownership.mjs';

// AI 提取的成交由销售确认，线下成交由销售登记。
const clip = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const cents = value => {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const text = String(value).trim();
  if (!/^(?:\d+|\d{1,3}(?:[,，]\d{3})+)(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.replace(/[,，]/g, '').split('.');
  const integer = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(integer) && integer < 1e11 ? integer : null;
};
const blank = value => value == null || typeof value === 'string' && !value.trim();
const dealAccount = lead => lead?.wecom?.corpId && lead.wecom.memberId &&
  { wecomAccountId: dailyAccountId(lead.wecom.corpId, lead.wecom.memberId) };
const aiId = (leadId, anchor) => 'ai-' + createHash('sha256').update(leadId + '|' + anchor).digest('hex').slice(0, 24);

export function summarizeConfirmedDeals(rows) {
  let count = 0, payments = 0, amount = 0, paid = 0;
  for (const row of rows) {
    if (row.status !== 'confirmed') continue;
    count++;
    const received = cents(row.paid) ?? 0;
    if (received > 0) payments++;
    amount += cents(row.amount) ?? 0;
    paid += received;
  }
  return { count, payments, amount: amount / 100, paid: paid / 100 };
}

export function createCustomerDeals({ storage, now = Date.now, dateFor, ErrorType = Error }) {
  const doc = storage.doc('customer-deals');
  const all = () => doc.entries().map(([id, row]) => ({ id, ...row }));
  const forLead = leadId => all().filter(row => row.customerId === leadId);
  const fail = (status, message) => {
    const error = ErrorType === Error ? new Error(message) : new ErrorType(status, message);
    throw Object.assign(error, { status });
  };
  const get = id => { const row = doc.get(id); return row ? { id, ...row } : null; };
  const timestamp = () => new Date(now()).toISOString();
  const byDate = (a, b) => b.date.localeCompare(a.date) || (b.confirmedAt || '').localeCompare(a.confirmedAt || '');
  // 成交日期和确认时间相同时，优先取后登记的订单（文档按写入顺序读取）。
  const latestConfirmed = leadId => forLead(leadId).filter(row => row.status === 'confirmed').reverse().sort(byDate)[0] || null;
  const summary = (ownerId, date) => {
    const { count, amount, paid } = summarizeConfirmedDeals(all().filter(row => row.ownerId === ownerId && row.date === date));
    return { count, amount, paid };
  };

  function evidenceMatch(leadId, outcome) {
    const quote = clip(outcome?.quote, 80);
    if (!outcome?.evidenceId && !quote) return null;
    const fallback = JSON.stringify([outcome.at || '', quote]);
    const id = aiId(leadId, outcome.evidenceId || fallback);
    const legacy = get(aiId(leadId, outcome.at || quote));
    return get(id) || (outcome.evidenceId && get(aiId(leadId, fallback))) ||
      (legacy?.quote === quote && legacy) || null;
  }

  function suggest(lead, outcome) {
    if (!lead?.id || !lead.owner?.id || outcome?.state !== 'won' || (!outcome.evidenceId && !clip(outcome.quote, 80))) return null;
    if (evidenceMatch(lead.id, outcome)) return null;
    const quote = clip(outcome.quote, 80);
    const id = aiId(lead.id, outcome.evidenceId || JSON.stringify([outcome.at || '', quote]));
    const suggestedAmount = cents(outcome.amount);
    const row = { customerId: lead.id, customerName: lead.name, ownerId: lead.owner.id, ownerName: lead.owner.name,
      product: clip(outcome.product, 40), amount: suggestedAmount == null ? null : suggestedAmount / 100, paid: null, quote,
      ...(outcome.evidenceId && { evidenceId: outcome.evidenceId }),
      date: (outcome.at && dateFor(outcome.at)) || dateFor(now()), status: 'suggested', source: 'ai', createdAt: timestamp() };
    doc.set(id, row);
    return { id, ...row };
  }

  const pending = visible => all().filter(row => row.status === 'suggested' && visible(row)).sort(byDate);
  const recent = (visible, days = 30) => {
    const since = dateFor(now() - days * 86400000);
    return all().filter(row => row.status === 'confirmed' && row.date >= since && visible(row)).sort(byDate);
  };

  function details(body, fallback = {}) {
    const amount = cents(body.amount ?? fallback.amount);
    const paid = blank(body.paid) ? cents(fallback.paid) ?? 0 : cents(body.paid);
    const date = body.date ?? fallback.date;
    if (amount == null || amount <= 0) fail(400, '请填写有效的成交金额，最多两位小数');
    if (paid == null) fail(400, '请填写有效的收款金额，最多两位小数');
    if (paid > amount) fail(400, '收款金额不能比成交金额大');
    if (!validBusinessDate(date) || date > dateFor(now())) fail(400, '请选有效的成交日期，不能是以后的日子');
    return { amount: amount / 100, paid: paid / 100, date, product: clip(body.product ?? fallback.product, 40) };
  }

  function confirm(actorName, id, body, lead) {
    const row = doc.get(id);
    if (!row || row.status !== 'suggested') fail(404, '这条可能成交已经处理过了，请刷新');
    const next = { ...row, ...details(body, row), ...(lead && { ownerId: lead.owner?.id, ownerName: lead.owner?.name }),
      ...dealAccount(lead), status: 'confirmed', confirmedBy: actorName, confirmedAt: timestamp() };
    doc.set(id, next);
    return { id, ...next };
  }

  function add(actorName, lead, body) {
    const { requestId } = body;
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(requestId))) {
      fail(400, '成交登记请求编号有误');
    }
    const fields = details(body);
    const id = requestId ? 'deal-' + createHash('sha256').update(JSON.stringify([lead.id, requestId])).digest('hex') : 'deal-' + randomUUID();
    const previous = requestId && get(id);
    if (previous) {
      if (Object.keys(fields).some(key => previous[key] !== fields[key])) fail(409, '这次登记已提交，请重新打开登记表单');
      return previous;
    }
    const at = timestamp();
    const row = { customerId: lead.id, customerName: lead.name, ownerId: lead.owner?.id, ownerName: lead.owner?.name,
      ...fields, ...dealAccount(lead), ...(requestId && { requestId }), quote: '', status: 'confirmed', source: 'manual', createdAt: at,
      confirmedBy: actorName, confirmedAt: at };
    doc.set(id, row);
    return { id, ...row };
  }

  function dismiss(actorName, id) {
    const row = doc.get(id);
    if (!row || row.status !== 'suggested') fail(404, '这条可能成交已经处理过了，请刷新');
    const next = { ...row, status: 'dismissed', dismissedBy: actorName, dismissedAt: timestamp() };
    doc.set(id, next);
    return { id, ...next };
  }

  function revoke(actorName, id, reason) {
    const row = doc.get(id);
    if (!row || row.status !== 'confirmed') fail(404, '找不到这笔成交');
    const revokeReason = clip(reason, 200);
    if (!revokeReason) fail(400, '请填写撤销成交的理由');
    const next = { ...row, status: 'revoked', revokedBy: actorName, revokedAt: timestamp(), revokeReason };
    doc.set(id, next);
    return { id, ...next };
  }

  return { all, get, forLead, latestConfirmed, summary, suggest, evidenceMatch, pending, recent, details, confirm, add, dismiss, revoke };
}
