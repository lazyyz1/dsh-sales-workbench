import { DatabaseSync } from 'node:sqlite';
import { RequestError } from '../../core/request-error.mjs';
import { weComCustomerId } from '../../customer-keys.mjs';

export class ClaimEvidenceUnavailable extends RequestError {}

export function claimEvidence(database, corp, user, now, { pending, verified, snapshot, expectedEpoch } = {}) {
  let db;
  try {
    db = new DatabaseSync(database(), { readOnly: true });
    db.exec('PRAGMA query_only=ON; BEGIN');
    const meta = key => db.prepare('SELECT value FROM master_meta WHERE key=?').get(key)?.value;
    const epoch = meta('instance_epoch');
    if (epoch && expectedEpoch && epoch !== expectedEpoch) throw new RequestError(409,'M1 实例已变化，请重新核对授权范围');
    const scan = JSON.parse(meta('claim-scan:' + corp));
    if (!epoch || !Number.isSafeInteger(scan.startedAt) || now < scan.startedAt || now - scan.startedAt > 300000 ||
        !Number.isSafeInteger(scan.cursor) || scan.cursor < 0 ||
        db.prepare('SELECT coalesce(max(seq),0) AS n FROM intake_events').get().n < scan.cursor ||
        db.prepare('SELECT status FROM wecom_corps WHERE corp_id=?').get(corp)?.status !== 'active') throw Error();
    const observed = new Set((scan.needsDetail ?? scan.singles).map(row => JSON.stringify(row)));
    const rows = db.prepare(`SELECT l.* FROM intake_ledger l
      WHERE l.corp_id=? AND l.follow_userid=? AND l.friend_status='active'
        AND NOT EXISTS (SELECT 1 FROM intake_ledger r WHERE r.corp_id=l.corp_id AND r.customer_id=l.customer_id
          AND r.follow_userid<>l.follow_userid AND r.friend_status IN ('active','unknown_missing'))
        AND NOT EXISTS (SELECT 1 FROM intake_events e WHERE e.seq>? AND e.corp_id=l.corp_id
          AND e.customer_id=l.customer_id AND e.state_changed=1)`).all(corp, user, scan.cursor);
    const proof = new Map();
    if (snapshot) Object.assign(snapshot, { epoch, startedAt: scan.startedAt, relations: new Map() });
    for (const r of rows) {
      const key = JSON.stringify([r.external_userid, user, r.relation_epoch, r.entered_at]);
      if (!observed.has(key) || r.customer_id !== weComCustomerId(corp, r.external_userid)) continue;
      const fingerprint = JSON.stringify([epoch, key]);
      snapshot?.relations.set(r.external_userid, { relationEpoch:r.relation_epoch, enteredAt:r.entered_at, evidenceFingerprint:fingerprint });
      if (scan.needsDetail) pending?.set(r.external_userid, { fingerprint, enteredAt: r.entered_at });
      // A scan finishing during the detail request must not expand that request's scope.
      if ((scan.needsDetail || verified) && verified?.get(r.external_userid) !== fingerprint) continue;
      proof.set(r.external_userid, fingerprint);
    }
    return proof;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new ClaimEvidenceUnavailable(409, '尚无可用的 M1 接待核验结果，请检查连接并等待新一轮完整轮询后重新预览');
  } finally {
    db?.close();
  }
}
