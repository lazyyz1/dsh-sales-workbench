import { dateInTimezone, instantForDate, shiftBusinessDate } from '../../business-clock.mjs';

export const isAddition = type => type === 'added' || type === 're_added';
export const INTERNAL_TRANSFER_ADD_WAYS = new Set([201, 202]);
const externalWays = new Set([1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 22, 24]);

export function intakeDay(value) {
  const day = dateInTimezone(value);
  if (!day) return null;
  return +new Date(value) >= instantForDate(day, '22:00') ? shiftBusinessDate(day, 1) : day;
}

export function acquisitionKind({ addWay, enteredAt, conflict, backfill }) {
  if (conflict) return 'pending';
  if (INTERNAL_TRANSFER_ADD_WAYS.has(addWay)) return 'internal';
  if (backfill) return 'backfill';
  if (!enteredAt || !Number.isFinite(+new Date(enteredAt)) || !externalWays.has(addWay)) return 'pending';
  return 'external';
}

// Do not silently recalculate old closed reports. Legacy cards/facts retain their
// original path until a separate reconciliation has been accepted.
export function eligibleCardAdd(lead) {
  const wecom = lead.wecom;
  if (!wecom || !Object.hasOwn(wecom, 'addWay')) return true;
  return acquisitionKind({ ...wecom, enteredAt: wecom.addedAt || lead.enteredAt }) === 'external';
}

export function hasAcquisitionKind(db) {
  return db.prepare("SELECT 1 FROM pragma_table_info('intake_event_facts') WHERE name='acquisition_kind'").get() != null;
}

// Only the same member and incarnation can supply missing evidence. Never borrow a later ledger row.
export function reconcileAdditions(events) {
  const batches = new Map();
  for (const event of events) {
    const { type, corpId, customerId, followUserId, relationEpoch, enteredAt, addWay, stateCode } = event;
    if (!(isAddition(type) && event.stateChanged === true) && type !== 'profile_updated') continue;
    const key = JSON.stringify([corpId, customerId, followUserId, relationEpoch]);
    if (!batches.has(key)) batches.set(key, { corpId, customerId, followUserId, relationEpoch, evidence: [] });
    const row = batches.get(key);
    row.evidence.push(event.eventKey);
    if (isAddition(type)) {
      row.type ??= type;
      if (row.type !== type) row.conflict = true;
    }
    if (addWay != null && addWay !== 0) {
      if (row.addWay && row.addWay !== addWay) row.conflict = true;
      row.addWay ??= addWay;
    }
    if (enteredAt && !event.timeProvisional) {
      if (row.enteredAt && Date.parse(enteredAt) !== Date.parse(row.enteredAt)) row.conflict = true;
      row.enteredAt ??= enteredAt;
    }
    if (stateCode) row.stateCode ||= stateCode;
  }
  return [...batches.values()].filter(row => row.type).map(row => ({
    ...row, kind: acquisitionKind(row), day: intakeDay(row.enteredAt),
  }));
}
