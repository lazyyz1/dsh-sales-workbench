import { validWeComId, weComCustomerId } from '../wecom-leads.mjs';
import { RequestError } from './request-error.mjs';

const states = new Map([[1,'done'],[2,'submitted'],[3,'rejected'],[4,'capacity']]);

export function matchesTransferTime(takeoverAt, enteredAt, boundAt) {
  return !(Date.parse(enteredAt)>takeoverAt+999) && boundAt.every(at=>Date.parse(at)<=takeoverAt+999);
}

// A result page can contain several attempts for the same pair. A later page
// is not a later attempt. Never resolve contradictory undated results by array order.
export function transferResults(rows) {
  const output = new Map();
  for (const [id, group] of Map.groupBy(rows, row => row.external_userid)) {
    if (!validWeComId(id)) continue;
    const signatures = new Set(group.map(r => JSON.stringify([r.status, r.takeover_time])));
    const first = group[0];
    const ambiguous = signatures.size > 1;
    const status = ambiguous ? null : first.status;
    output.set(id, { status, state: ambiguous ? 'ambiguous' : states.get(status) || 'unknown',
      takeoverAt: status === 1 && Number.isSafeInteger(Number(first.takeover_time)) && Number(first.takeover_time)>0 ?
        Number(first.takeover_time) * 1000 : null });
  }
  return output;
}

export async function verifyReceiver(api, externalId, target) {
  try {
    const detail = await api.detail(externalId);
    const members = [...new Set(detail.follows.map(r => r.userid).filter(validWeComId))];
    if (!members.includes(target)) return 'unverified';
    return members.length === 1 ? 'matched' : 'multiple';
  } catch { return 'unverified'; }
}

export function evaluateTransfer({ result, card, corp, from, to, receiver, original, tenant, relation, now, submittedAt }) {
  if (result?.state !== 'done') return result?.state || 'unknown';
  if (!card || card.tenantKey && card.tenantKey !== tenant || card.wecom?.corpId !== corp ||
      card.id !== weComCustomerId(corp, card.wecom.externalId)) return 'unavailable';
  if (!result.takeoverAt || result.takeoverAt > now || result.takeoverAt < Math.floor((submittedAt || 0) / 1000) * 1000)
    return 'stale';
  if (!receiver || receiver.feishu_tenant !== tenant || receiver.status !== 'active' || receiver.sales_removed)
    return 'unbound';
  if (relation !== 'matched') return relation || 'unverified';
  const latest = card.events?.find(e => e.type === 'handoff');
  if (Date.parse(latest?.at) > result.takeoverAt + 999) return 'manual';
  if (card.wecom.memberId === to && card.owner?.id === receiver.id) return 'matched';
  if (card.wecom.memberId !== from) return 'conflict';
  if (card.owner?.id === receiver.id) return 'matched';
  if (card.owner?.id !== original || latest && latest.toOwner?.id !== original) return 'manual';
  return 'candidate';
}

// The active-employee path is a read-only cross-check until a real transfer has been accepted.
export async function checkPair({ api, pages, tenant, corp, from, to, resigned, storage, directory, eligible, now, check, customerIds }) {
  if (![corp, from, to].every(validWeComId) || from === to) throw new RequestError(400,'请选择两个不同的企微工作号');
  const registered = user => storage.read(db => db.prepare(`SELECT a.employee_id FROM employee_wecom_accounts a
    JOIN people p ON p.id=a.employee_id WHERE a.corp_id=? AND a.user_id=? AND p.feishu_tenant=?
    AND a.binding_status='verified' ORDER BY a.id DESC LIMIT 1`).get(corp,user,tenant));
  const source = registered(from);
  if (!source || !registered(to)) throw new RequestError(404,'找不到本公司已核验的工作号');
  const path = resigned ? '/externalcontact/resigned/transfer_result' : '/externalcontact/transfer_result';
  const results = transferResults(await pages(api, path, { handover_userid:from, takeover_userid:to }, 'customer', check));
  const rows = [];
  for (const [externalId, result] of results) {
    const customerId = weComCustomerId(corp,externalId);
    if (customerIds && !customerIds.has(customerId)) continue;
    check();
    const card = storage.getCustomer(customerId)?.body;
    if (!card || card.wecom?.externalId !== externalId || card.tenantKey && card.tenantKey !== tenant) continue;
    const relation = result.state === 'done' ? await verifyReceiver(api, externalId, to) : null;
    check();
    const receiver = directory.bindingOwner(corp,to);
    const account = receiver?.wecomAccounts.find(a => a.corpId === corp && a.userId === to && a.bindingStatus === 'verified');
    const current = storage.getCustomer(customerId)?.body;
    const decision = evaluateTransfer({ result, card:current, corp, from, to,
      receiver:account && eligible(receiver) && Date.parse(account.boundAt) <= result.takeoverAt + 999 ? receiver : null,
      original:source.employee_id, tenant, relation, now:now() });
    rows.push({ customerId, state:result.state, relation:decision, takeoverAt:result.takeoverAt });
  }
  check();
  return { readOnly:true, checkedAt:now(), rows, total:results.size, unmatched:results.size-rows.length };
}
