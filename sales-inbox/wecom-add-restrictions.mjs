import { dateInTimezone, instantForDate, shiftBusinessDate, validBusinessDate, validClockTime } from './business-clock.mjs';
import { RequestError } from './core/request-error.mjs';
import { auditPerson } from './people.mjs';
import { acquisitionKind, hasAcquisitionKind } from './modules/intake-master/acquisition.mjs';

const keyFor = (tenant, corp, member) => JSON.stringify([tenant, corp, member]);
const invalid = () => new RequestError(400, '请核对限加日期和时间（北京时间）', { code: 'INVALID_ARGUMENT' });
const denied = () => new RequestError(403, '只能登记本人已核验的企微工作号', { code: 'MOBILE_SCOPE_FORBIDDEN' });

// The inbox is a projection of the latest revision. There are no timers or external sends
// to invalidate when a limit is extended, corrected or lifted.
export function addRestriction(storage, tenant, corp, member, at) {
  const key = keyFor(tenant, corp, member);
  const row = storage.doc('wecom-add-restrictions').get(key);
  if (!row) return null;
  const { version, until, limited, updatedAt } = row;
  const day = until.slice(0, 10);
  const today = dateInTimezone(at);
  const due = until.length === 10 ? today >= day : until && at >= instantForDate(day, until.slice(11));
  const status = !limited ? 'normal' : !until ? 'undated' : due ? 'due' : 'limited';
  const observedWhileLimited = limited && storage.read(db => {
    const start = Date.parse(updatedAt);
    if (hasAcquisitionKind(db) && db.prepare(`SELECT 1 FROM intake_event_facts WHERE tenant_key=? AND corp_id=?
      AND follow_userid=? AND acquisition_kind='external' AND unixepoch(occurred_at,'subsec')*1000 BETWEEN ? AND ? LIMIT 1`)
      .get(tenant, corp, member, start, at)) return true;
    for (const r of db.prepare(`SELECT r.value AS item FROM customers c, json_each(c.body,'$.wecom.relations') r
      WHERE c.body->>'$.tenantKey'=? AND c.body->>'$.wecom.corpId'=? AND r.value->>'$.memberId'=?
        AND unixepoch(r.value->>'$.enteredAt','subsec')*1000 BETWEEN ? AND ?`).iterate(tenant,corp,member,start,at))
      if (acquisitionKind(JSON.parse(r.item)) === 'external') return true;
    return false;
  });
  const reminder = status === 'limited' ? (shiftBusinessDate(today, 1) === day ? 'tomorrow' : observedWhileLimited ? 'incoming' : null) :
    status === 'normal' ? null : status;
  const label = status === 'normal' ? '接新正常' : status === 'undated' ? '限加好友，期限待补' :
    (due ? '限加到期，请核实' : reminder === 'tomorrow' ? '明日到期' : '限加至') + ' ' + until.replace('T', ' ');
  return { status, until, version, updatedAt, observedWhileLimited, reminder,
    label: label + (observedWhileLimited ? ' · 限加期间有新好友，请核对' : ''),
    reminderId: reminder ? JSON.stringify([corp, member, version, reminder]) : null };
}

export function setAddRestriction({ storage, tenant, corp, member, actorId, admin, change, now }) {
  if (!tenant || !corp || !member || typeof corp !== 'string' || typeof member !== 'string') throw invalid();
  return storage.transaction(() => storage.read(db => {
    const binding = db.prepare(`SELECT a.employee_id FROM employee_wecom_accounts a JOIN people p ON p.id=a.employee_id
      WHERE a.corp_id=? AND a.user_id=? AND a.status='active' AND a.binding_status='verified'
      AND p.status='active' AND p.feishu_tenant=?`).get(corp, member, tenant);
    if (!binding || !admin && binding.employee_id !== actorId) throw denied();
    if (!change || typeof change !== 'object' || Array.isArray(change) ||
        Object.keys(change).some(k => !['version','action','until'].includes(k)) ||
        !Number.isSafeInteger(change.version) || !['limit','restore'].includes(change.action)) throw invalid();
    const key = keyFor(tenant, corp, member);
    const records = storage.doc('wecom-add-restrictions');
    const previous = records.get(key);
    const limited = change.action === 'limit';
    const until = limited ? change.until : '';
    if (typeof until !== 'string' || until && (!validBusinessDate(until.slice(0,10)) ||
        !(until.length === 10 || until.length === 16 && until[10] === 'T' && validClockTime(until.slice(11))))) throw invalid();
    if (change.version !== (previous?.version ?? 0)) {
      if (change.version + 1 === previous?.version && previous.actorId === actorId &&
          previous.limited === limited && previous.until === until) return addRestriction(storage, tenant, corp, member, now());
      throw new RequestError(409, '工作号限制已更新，请刷新后重试', { code: 'VERSION_CONFLICT' });
    }
    if (!limited && !previous?.limited) throw invalid();
    const at = now();
    const next = { version: change.version + 1, limited, until, actorId, updatedAt: new Date(at).toISOString() };
    records.set(key, next);
    auditPerson(db, binding.employee_id, actorId, 'wecom-add-restriction', next.updatedAt,
      { corpId: corp, userId: member, previous, next });
    return addRestriction(storage, tenant, corp, member, at);
  }));
}
