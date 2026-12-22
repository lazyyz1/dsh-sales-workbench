import { createHash, randomUUID } from 'node:crypto';
import { validBusinessDate } from './business-clock.mjs';
import { dailyAccountId } from './business-ownership.mjs';

// 仅允许人工登记。历史 AI 行留在原文档中，不再参与确认或撤销。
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
  { wecomAccountId: dailyAccountId(lead.wecom.corpId, lead.wecom.memberId),
    wecomAccountName: lead.wecom.memberName || lead.wecom.memberId };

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
  const byDate = (a, b) => (b.date || '').localeCompare(a.date || '') || (b.confirmedAt || '').localeCompare(a.confirmedAt || '');
  // 成交日期和确认时间相同时，优先取后登记的订单（文档按写入顺序读取）。
  const confirmed = leadId => forLead(leadId).filter(row => row.status === 'confirmed').reverse().sort(byDate);
  const latestConfirmed = leadId => confirmed(leadId)[0] || null;
  const summary = (ownerId, date) => {
    const { count, amount, paid } = summarizeConfirmedDeals(all().filter(row => row.ownerId === ownerId && row.date === date));
    return { count, amount, paid };
  };

  // 兼容旧调用方，但不允许再生成或处理历史建议。
  const suggest = () => null;
  const retired = () => fail(409, '疑似成交建议已下线，请直接登记成交');
  const pending = visible => all().filter(row => row.status === 'suggested' && typeof row.ownerId === 'string' && visible(row.ownerId)).sort(byDate);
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

  function revoke(actorName, id, reason) {
    const row = doc.get(id);
    if (!row || row.status !== 'confirmed') fail(404, '找不到这笔成交');
    const revokeReason = typeof reason === 'string' ? reason.trim() : '';
    if (!revokeReason || [...revokeReason].length > 200) fail(400, '请填写 1 至 200 字的撤销理由');
    const next = { ...row, status: 'revoked', revokedBy: actorName, revokedAt: timestamp(), revokeReason, revokedReason: revokeReason };
    doc.set(id, next);
    return { id, ...next };
  }

  return { all, get, forLead, confirmed, latestConfirmed, summary, suggest, pending, recent, details, confirm: retired, add, dismiss: retired, revoke };
}
