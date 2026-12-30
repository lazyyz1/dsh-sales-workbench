// A corporate member may have only one open takeover. All binding entry points
// (including mobile OAuth and the legacy admin page) use the same reservation.
import { RequestError } from './core/request-error.mjs';

const key = (corp,user) => JSON.stringify([corp,user]);
const locks = storage => storage.doc('wecom-takeovers');

// Materialize the same set for both company reports. An account reservation
// cannot make an unrelated customer (e.g. a manual assignment) visible.
export function waitingCustomers(db,tenant) {
  const waiting = new Map();
  if (!tenant || !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='documents'").get()) return waiting;
  const locks = db.prepare("SELECT body FROM documents WHERE namespace='wecom-takeovers' AND body->>'$.tenant'=?").all(tenant);
  for (const {body} of locks) {
    const {employeeId,epoch,takeoverId} = JSON.parse(body);
    const row=db.prepare("SELECT body FROM documents WHERE namespace='office-offboarding' AND key=?")
      .get(epoch ? employeeId+':'+epoch : employeeId);
    const job=row && JSON.parse(row.body);
    const g=job?.groups?.find(a=>a.takeoverId===takeoverId);
    if (job?.tenant!==tenant || job.archivedAt || !g || g.acceptedAt || g.mode!=='reuse') continue;
    const customers=db.prepare(`SELECT body FROM customers WHERE
      (body->>'$.tenantKey' IS NULL OR body->>'$.tenantKey'=$tenant) AND
      body->>'$.wecom.corpId'=$corp AND body->>'$.wecom.memberId'=$member AND (
        (owner_id=$old AND id IN (SELECT value FROM json_each($ids))) OR
        (body->>'$.wecom.takeoverId'=$token AND owner_id IN (
          SELECT owner_key FROM unclaimed_wecom_accounts WHERE corp_id=$corp AND user_id=$member
          AND (tenant_key IS NULL OR tenant_key=$tenant))))`)
      .all({tenant,corp:g.corpId,member:g.userId,old:employeeId,ids:JSON.stringify(g.customerIds),token:takeoverId});
    for (const customer of customers) {
      const lead=JSON.parse(customer.body);
      waiting.set(lead.id,lead);
    }
  }
  return waiting;
}

export function pendingTakeover(storage,corp,user) {
  return locks(storage).get(key(corp,user));
}

export function requireFreeAccount(storage,corp,user) {
  if (pendingTakeover(storage,corp,user))
    throw new RequestError(409,'该公司工作号正在交接，请在「我的企微账号」核验并确认接管');
}

// Revocation must never depend on a feature flag, an authorization or a live session.
export function supersedeReassignments(storage, at, matches) {
  const orders = storage.doc('wecom-seat-reassignments');
  const rows = storage.read(db => db.prepare(`SELECT key,body FROM documents
    WHERE namespace='wecom-seat-reassignments' AND body->>'$.status' IN ('preparing','authorized','stale')`).all());
  for (const row of rows) {
    const o = JSON.parse(row.body);
    if (matches(o)) orders.set(row.key,{...o,version:o.version+1,status:'superseded',updatedAt:at});
  }
}

export function reserveAccount(storage,job,group) {
  const {corpId,userId,takeoverId} = group;
  requireFreeAccount(storage,corpId,userId);
  supersedeReassignments(storage,job.detected,o => o.corpId === corpId && o.userId === userId);
  locks(storage).set(key(corpId,userId),{tenant:job.tenant,employeeId:job.id,epoch:job.epoch,takeoverId});
}

export function releaseReservation(storage,group) {
  const {corpId,userId,takeoverId} = group;
  if (takeoverId && pendingTakeover(storage,corpId,userId)?.takeoverId === takeoverId)
    locks(storage).delete(key(corpId,userId));
}

export function endReservations(storage,employeeId) {
  const store = locks(storage);
  for (const [k,row] of store.entries()) if (row.employeeId === employeeId) store.delete(k);
}
