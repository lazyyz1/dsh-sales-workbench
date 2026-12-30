import { isManualCustomer } from './customer-keys.mjs';
import { containsInstant } from './daily-account-access.mjs';
import { businessOwnerAt } from './business-ownership.mjs';
import { createHash } from 'node:crypto';
import { acquisitionKind } from './modules/intake-master/acquisition.mjs';
import { customerCompany } from './modules/mobile-api/customer-company.mjs';

const key = (...parts) => JSON.stringify(parts);
const instant = value => value == null ? NaN : +new Date(value);
const inWindow = (ms, window) => ms >= window.start && ms < window.end;

// Only internal comparisons opt in. Once a live fact exists its replay copy
// must no longer participate, even if a later profile update changed the time.
export function intakeFactSource(db, includeReplay) {
  if (!includeReplay || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='intake_replay_facts'").get())
    return 'intake_event_facts';
  const fields = 'tenant_key,customer_id,corp_id,follow_userid,owner_id,acquisition_kind,event_key,relation_epoch,' +
    'business_date,add_way,ledger_add_way,time_provisional,entered_at,method_conflict,event_type,occurred_at,state_changed';
  return `(SELECT ${fields} FROM intake_event_facts UNION ALL SELECT ${fields} FROM intake_replay_facts r
    WHERE NOT EXISTS (SELECT 1 FROM intake_event_facts f WHERE f.event_key=r.event_key AND f.tenant_key=r.tenant_key))`;
}

// Materialize once per read. No SQLite handles or current-owner lookups escape the transaction.
export function acquisitionSource(db, tenant, { includeReplay = false } = {}) {
  const columns = table => new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name));
  const fields = columns('intake_event_facts');
  const column = name => fields.has(name) ? name : 'NULL';
  const facts = !tenant || !fields.size ? [] : db.prepare(`SELECT customer_id AS customerId,
    ${column('corp_id')} AS corp, ${column('follow_userid')} AS member, ${column('owner_id')} AS owner,
    ${column('acquisition_kind')} AS kind, ${column('event_key')} AS eventKey, ${column('relation_epoch')} AS epoch,
    ${column('business_date')} AS day, coalesce(nullif(${column('add_way')},0),${column('ledger_add_way')}) AS addWay,
    ${column('time_provisional')} AS provisional,
    ${column('entered_at')} AS enteredAt, ${column('method_conflict')} AS conflict, event_type AS type, occurred_at AS at
    FROM ${intakeFactSource(db, includeReplay)} WHERE tenant_key=? AND state_changed=1 AND event_type IN ('added','re_added')
    ORDER BY occurred_at,eventKey`).all(tenant);
  const hasBindings = tenant && columns('employee_wecom_accounts').has('bound_at');
  const intervals = !hasBindings ? [] : db.prepare(`SELECT a.corp_id,a.user_id,a.employee_id,a.bound_at,a.unbound_at,
    p.feishu_tenant FROM employee_wecom_accounts a JOIN people p ON p.id=a.employee_id
    WHERE a.binding_status='verified' AND (a.status='active' OR a.unbound_at IS NOT NULL)`).all();
  const byAccount = Map.groupBy(intervals, r => key(r.corp_id, r.user_id));
  // A former binding may prove the company of an old queue entry without
  // proving who handled it. Never turn that weaker evidence into personal credit.
  const companyAccount = (corp, member) => {
    const rows = byAccount.get(key(corp, member));
    return Boolean(rows?.length && rows.every(row => row.feishu_tenant === tenant));
  };
  const ownerAt = (corp, member, at) => {
    const matches = (byAccount.get(key(corp, member)) ?? []).filter(row =>
      containsInstant(row, at));
    return matches.length === 1 && matches[0].feishu_tenant === tenant ? matches[0].employee_id : null;
  };
  return { tenant, facts: Map.groupBy(facts, r => r.customerId), ownerAt: hasBindings ? ownerAt : null, companyAccount };
}

export function emptyAcquisitions() {
  return { actual: 0, daily: 0, first: 0, held: 0, unclaimedHeld: 0, takeoverHeld: 0, conflictHeld: 0,
    unclaimed: 0, former: 0, pending: 0, unknownFirst: 0 };
}

// Count the same confirmed queue mismatches as the read-only intake audit.
// Missing tenant evidence alone never makes a customer visible or a conflict.
export function ownershipConflicts(db, tables, tenant, configuredCorps, waiting, verifiedQueue) {
  const conflicts = new Set();
  if (!tenant || !['customers','people','employee_wecom_accounts','unclaimed_wecom_accounts','wecom_account_profiles']
    .every(table => tables.has(table))) return conflicts;
  const ownerTenant = db.prepare('SELECT feishu_tenant FROM people WHERE id=?');
  const { companyProof } = customerCompany(db, tenant, configuredCorps, tenant, id => ownerTenant.get(id)?.feishu_tenant);
  for (const row of db.prepare(`SELECT id,body->>'$.id' cardId,body->>'$.owner.id' owner,
      body->>'$.wecom.corpId' corpId,body->>'$.wecom.memberId' memberId,body->>'$.wecom.externalId' externalId
    FROM customers WHERE body->>'$.tenantKey' IS NULL AND NOT coalesce(body->>'$.feishuPilot',0)
      AND body->>'$.wecom.corpId' IS NOT NULL`).iterate()) {
    if (waiting.has(row.id) || row.cardId !== row.id) continue;
    const { id, owner, corpId, memberId, externalId } = row;
    const proof = companyProof({ id, owner: { id: owner }, wecom: { corpId, memberId, externalId } });
    if (proof.reason === 'owner_conflict') conflicts.add(id);
    if (proof.reason === 'verified_queue') verifiedQueue?.add(id);
  }
  return conflicts;
}

// One company customer can establish several relationships. Choose the winner before
// filtering by employee or account so a second member cannot inherit the first add.
export function customerAcquisitions(lead, source, window, date) {
  const wx = lead.wecom || {};
  const corp = wx.corpId;
  if (isManualCustomer(lead)) {
    const ms = instant(lead.enteredAt);
    const entry = { ms, corp, member: wx.memberId, owner: lead.initialOwnerId || lead.owner?.id,
      kind: 'external', eventKey: key('manual', lead.id),
      ref: createHash('sha256').update(key('manual', lead.tenantKey, lead.id)).digest('hex').slice(0, 24) };
    const winner = inWindow(ms, window) ? entry : null;
    return { winner, actual: winner ? [winner] : [], first: Boolean(winner), unknownFirst: false,
      external: Number.isFinite(ms) ? [entry] : [], pending: 0 };
  }
  const raw = (source?.facts.get(lead.id) ?? []).filter(f => !f.corp || !corp || f.corp === corp);
  const entries = new Map();
  const memberKey = (member, ms) => key(member, ms);
  const initialAt = instant(wx.addedAt || lead.enteredAt);
  const initialMember = wx.addedMemberId || wx.memberId;
  const initialOwner = lead.initialOwnerId || businessOwnerAt(lead, wx.addedAt || lead.enteredAt);
  const ownerAt = (member, ms) => source?.ownerAt ? source.ownerAt(corp, member, ms) :
    member === initialMember && ms === initialAt ? initialOwner : Number.isFinite(ms) ? businessOwnerAt(lead, new Date(ms).toISOString()) : null;
  for (const f of raw) {
    if (f.kind === 'duplicate') continue;
    const ms = instant(f.at);
    const member = f.member || initialMember;
    const owner = f.owner || ownerAt(member, ms);
    const row = { ms, member, owner, corp: f.corp || corp, kind: f.kind || 'external',
      legacy: !f.kind, day: f.day, eventKey: f.eventKey, type: f.type, epoch: f.epoch };
    const k = memberKey(member, ms);
    const prior = entries.get(k);
    if (prior && prior.epoch !== f.epoch) {
      prior.kind = 'pending';
      prior.conflict = true;
      continue;
    }
    entries.set(k,{...row, addWay:f.addWay, conflict:f.conflict,
      supplement: !f.provisional && !f.addWay && f.enteredAt && instant(f.enteredAt) === ms && !!f.epoch });
  }
  const observed = Array.isArray(wx.relations) ? wx.relations : [];
  for (const r of observed) {
    const ms = instant(r.enteredAt);
    const id = memberKey(r.memberId, ms);
    const existing = entries.get(id);
    const kind = acquisitionKind({ ...r, backfill: wx.backfill && ms <= initialAt });
    if (existing) {
      if (r.conflict || existing.conflict || (r.addWay && existing.addWay && r.addWay !== existing.addWay) ||
          kind === 'internal' && existing.kind === 'external') {
        existing.kind = 'pending';
        existing.conflict = true;
      } else if (existing.kind === 'pending' && existing.supplement && kind !== 'pending') {
        existing.kind = kind;
        existing.addWay = r.addWay;
        existing.supplement = false;
      }
      continue;
    }
    entries.set(id, { ms, member: r.memberId, owner: ownerAt(r.memberId, ms), corp, kind,
      eventKey: key('poll', corp, lead.id, r.memberId, ms) });
  }
  const legacyCard = !Object.hasOwn(wx, 'addWay');
  const initialKey = memberKey(initialMember,initialAt);
  // A second member's add/transfer must not erase the first member's card-only
  // acquisition. A corrected observation of the original relation takes priority.
  const authoritative = raw.some(f => f.type === 'added' && instant(f.at) <= initialAt);
  const distinctInitial = initialMember && wx.addedMemberId && acquisitionKind({
    ...wx, enteredAt: wx.addedAt || lead.enteredAt,
  }) === 'external' && !raw.some(f => f.member === initialMember && f.type === 'added') &&
    !observed.some(r => r.memberId === initialMember);
  if (Number.isFinite(initialAt) && !entries.has(initialKey) && ((!raw.length && !observed.length) ||
      distinctInitial || legacyCard && !authoritative && [...entries.values()].every(r => r.ms > initialAt))) {
    const legacy = !Object.hasOwn(wx, 'addWay');
    const kind = legacy ? 'external' : acquisitionKind({ ...wx, enteredAt: wx.addedAt || lead.enteredAt });
    entries.set(memberKey(initialMember, initialAt), { ms: initialAt, member: initialMember, corp, kind,
      owner: legacy ? initialOwner : ownerAt(initialMember, initialAt), legacy, eventKey: key('card', lead.id) });
  }
  const today = r => r.legacy && r.day && date ? r.day === date : inWindow(r.ms, window);
  // Old pollers only emitted a restoration timestamp. Modern snapshots require a proven relation.
  if (legacyCard && ![...entries.values()].some(today)) {
    for (const e of lead.events ?? []) {
      if (e.type !== 'wecom-restored' || e.revokedAt || !inWindow(instant(e.at), window)) continue;
      entries.set(memberKey(wx.memberId, instant(e.at)), { ms: instant(e.at), member: wx.memberId, corp,
        owner: businessOwnerAt(lead, e.at), kind: 'external', legacy: true, type: 're_added', eventKey: e.id });
    }
  }
  // A verified link can remain in place while its employee has no sales access.
  // Later assignment must not credit that employee or the recipient for the held add.
  const held = (wx.pausedBindingId || wx.takeoverId) && entries.get(initialKey);
  if (held) { held.owner = null; held.paused = true; }
  const all = [...entries.values()].sort((a,b) => a.ms - b.ms);
  const external = all.filter(r => r.kind === 'external' && Number.isFinite(r.ms));
  const actual = external.filter(today);
  const earliest = actual[0];
  const tie = earliest && actual.some(r => r.ms === earliest.ms && r.member !== earliest.member && (!r.legacy || !earliest.legacy));
  const winner = tie ? null : earliest;
  if (winner) {
    // Same reference for a poll and matching M1 receipt. Never send customer IDs to Feishu.
    winner.ref = createHash('sha256').update(key('v4',source?.tenant || lead.tenantKey,
      winner.corp,lead.id,winner.member,winner.ms)).digest('hex').slice(0,24);
  }
  const first = Boolean(winner && !wx.backfill && winner === all[0] && !winner.legacy && winner.type !== 're_added' &&
    (winner.epoch ?? 1) === 1 && initialAt === winner.ms && initialMember === winner.member);
  return { winner, actual, first, external, pending: Number(Boolean(tie)) + all.filter(r => r.kind === 'pending' && today(r)).length,
    unknownFirst: Boolean(winner && !first && winner.legacy && winner.type !== 're_added' && winner === all[0]) };
}

export function countAcquisitions(summary, result, visible) {
  const { actual, winner } = result;
  summary.actual += actual.filter(visible).length;
  if (winner && visible(winner)) {
    summary.daily++;
    summary.first += Number(result.first);
    summary.unknownFirst += Number(result.unknownFirst);
    if (!winner.owner || winner.owner.startsWith('unclaimed-')) summary.unclaimed++;
  }
}
