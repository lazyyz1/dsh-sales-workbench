import { createHash } from 'node:crypto';
import { businessOwnerAt } from '../business-ownership.mjs';
import { validBusinessDate } from '../business-clock.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('base64url');

export function salesFacts({ leads, deals, recordings, dateFor }) {
  const events = [];
  function add(customer, kind, id, personId, businessDate, summary, occurredAt, revision = 1, revoked = false) {
    if (!personId || !validBusinessDate(businessDate)) return;
    const sourceId = kind + ':' + digest([customer, id]);
    const sourceVersion = digest([revision, personId, businessDate, occurredAt, summary, revoked]);
    events.push({ sourceId, eventId: sourceId, sourceVersion, personId, businessDate, summary, occurredAt, category: 'customer',
      refUrl: '/sales/team?customer=' + encodeURIComponent(customer), revoked });
  }
  for (const lead of leads) {
    if (lead.wecom) add(lead.id, 'wecom-lead', lead.id, businessOwnerAt(lead, lead.enteredAt), dateFor(lead.enteredAt), '新增企微客户', lead.enteredAt);
    for (const event of lead.events || []) {
      const grade = event.type === 'grade' ? event.toGrade : event.type === 'purchase-grade' ? event.grade : null;
      const previousGrade = event.fromGrade || event.oldGrade;
      if (lead.crmV2?.nonTarget || !['S', 'A'].includes(grade) || grade === previousGrade || previousGrade === 'S') continue;
      const at = event.occurredAt || event.at;
      add(lead.id, 'grade', event.id || [event.type, at, event.purchaseId, grade], businessOwnerAt(lead, at),
        dateFor(at), '客户推进至 ' + grade + ' 级', at, event.version, Boolean(event.revokedAt));
    }
  }
  for (const row of recordings) {
    if (!['ready', 'revoked'].includes(row.state) || !row.transcriptVersion) continue;
    add(row.customerId, 'call', row.id, row.businessOwner, dateFor(row.occurredAt),
      row.revokedAt ? '电话转写已撤销' : '电话转写已完成', row.occurredAt, row.transcriptVersion, Boolean(row.revokedAt));
  }
  for (const row of deals) {
    if (!['confirmed', 'revoked'].includes(row.status)) continue;
    const occurredAt = dateFor(row.confirmedAt) === row.date ? row.confirmedAt : dateFor.instant?.(row.date, '12:00') || row.date + 'T12:00:00Z';
    add(row.customerId, 'deal', row.id, row.ownerId, row.date, '成交已确认', occurredAt, row.confirmedAt);
    if (row.status === 'revoked') add(row.customerId, 'deal', row.id, row.ownerId, row.date, '成交已撤销', occurredAt, row.revokedAt, true);
  }
  return events;
}

// Assign cursors on observation. A backfilled fact can precede the last business date.
export function readChangePage(storage, tenant, events, cursor, limit) {
  return storage.transaction(() => storage.read(db => {
    db.exec(`CREATE TABLE IF NOT EXISTS work_pulse_sales_changes (
      seq INTEGER PRIMARY KEY, tenant TEXT NOT NULL, source TEXT NOT NULL, version TEXT NOT NULL, body TEXT NOT NULL,
      UNIQUE (tenant, source, version));
      CREATE INDEX IF NOT EXISTS work_pulse_sales_changes_page ON work_pulse_sales_changes (tenant, seq)`);
    const insert = db.prepare('INSERT INTO work_pulse_sales_changes(tenant,source,version,body) VALUES(?,?,?,?) ON CONFLICT DO NOTHING');
    for (const event of events) insert.run(tenant, event.sourceId, event.sourceVersion, JSON.stringify(event));
    const rows = db.prepare('SELECT seq,body FROM work_pulse_sales_changes WHERE tenant=? AND seq>? ORDER BY seq LIMIT ?')
      .all(tenant, cursor, limit);
    return { events: rows.map(row => JSON.parse(row.body)), nextCursor: String(rows.at(-1)?.seq ?? cursor) };
  }));
}
