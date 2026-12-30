import { DatabaseSync } from 'node:sqlite';
import { validWeComId, weComCustomerId } from '../../customer-keys.mjs';

const categories = ['aligned','multipleValid','transferCandidate','missingEvidence','unboundTarget','protectedWon','manualConflict'];

// Reuse the completed inventory scan, never a consumer cursor or a partial list of followers.
export function ownershipEvidence(db, corp, now, ledger) {
  try {
    const meta = key => db.prepare('SELECT value FROM master_meta WHERE key=?').get(key)?.value;
    const epoch = meta('instance_epoch');
    const scan = JSON.parse(meta('claim-scan:' + corp));
    if (!epoch || !Number.isSafeInteger(scan.startedAt) || now < scan.startedAt || now-scan.startedAt > 300000 ||
        !Number.isSafeInteger(scan.cursor) || scan.cursor < 0 || scan.needsDetail != null || !Array.isArray(scan.singles) ||
        db.prepare('SELECT coalesce(max(seq),0) n FROM intake_events').get().n < scan.cursor ||
        db.prepare('SELECT status FROM wecom_corps WHERE corp_id=?').get(corp)?.status !== 'active') return null;
    const changed = new Set(db.prepare('SELECT customer_id FROM intake_events WHERE corp_id=? AND seq>? AND state_changed=1')
      .all(corp,scan.cursor).map(r=>r.customer_id));
    const missing = JSON.parse(meta('poll_missing_counts'));
    const rows = ledger ?? db.prepare(`SELECT customer_id,external_userid,follow_userid,friend_status,relation_epoch,entered_at
      FROM intake_ledger WHERE corp_id=? ORDER BY customer_id,follow_userid`).all(corp);
    const singles = new Set(scan.singles.map(tuple=>JSON.stringify(tuple)));
    const relations = Map.groupBy(rows, r=>r.customer_id);
    for (const [id, group] of relations) {
      const active = group.filter(r=>r.friend_status==='active');
      if (group.some(r=>r.friend_status==='unknown_missing' || missing[[corp,r.external_userid,r.follow_userid].join(':')]))
        changed.add(id);
      if (active.length===1) {
        const r = active[0];
        if (!singles.has(JSON.stringify([r.external_userid,r.follow_userid,r.relation_epoch,r.entered_at]))) changed.add(id);
      }
      relations.set(id,active);
    }
    return {epoch,relations,changed};
  } catch { return null; }
}

export function readOwnershipEvidence(file, corp, now) {
  let db;
  try {
    db = new DatabaseSync(file,{readOnly:true});
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
    return ownershipEvidence(db,corp,now);
  } catch { return null; }
  finally { db?.close(); }
}

function wonProtected(card, confirmed) {
  return card.crmV2?.terminalType==='won' || card.crmV2?.stage==='won' || card.stage==='已成交' || confirmed;
}

// Workbench metadata only. No migrations, customer detail views, or external calls.
export function ownershipDiff(db, {tenant,corp,cards,evidence,companyProof,eligible,now}) {
  const summary = Object.fromEntries(categories.map(k=>[k,0]));
  const bindings = new Map(), conflicts = new Set(), busy = new Set(), pending = new Set(), deals = new Set();
  const complete = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='documents'").get() &&
    db.prepare("SELECT 1 FROM pragma_table_info('employee_wecom_accounts') WHERE name='unbound_at'").get() &&
    db.prepare("SELECT 1 FROM pragma_table_info('people') WHERE name='sales_epoch'").get();
  if (complete) {
    for (const row of db.prepare(`SELECT a.user_id,a.id,a.employee_id,a.bound_at,a.binding_status,a.unbound_at,
        p.feishu_tenant,p.status,p.sales_removed,p.sales_epoch,p.placeholder,p.roster_dismissed
        FROM employee_wecom_accounts a LEFT JOIN people p ON p.id=a.employee_id
        WHERE a.corp_id=? AND a.status='active'`).all(corp)) {
      if (row.feishu_tenant!==tenant || bindings.has(row.user_id) || row.unbound_at) {
        conflicts.add(row.user_id);
        continue;
      }
      if (row.binding_status==='verified' && row.status==='active' && !row.sales_removed && !row.placeholder &&
          !row.roster_dismissed && Date.parse(row.bound_at)<=now && eligible(row.employee_id)) bindings.set(row.user_id,row);
    }
    for (const r of db.prepare(`SELECT namespace,body->>'$.customerId' id FROM documents WHERE
        (namespace='customer-deals' AND body->>'$.status'='confirmed') OR
        (namespace='sales-active-handovers' AND body->>'$.state'='pending')`).all())
      (r.namespace==='customer-deals' ? deals : pending).add(r.id);
    for (const r of db.prepare(`SELECT json_extract(key,'$[1]') user FROM documents
        WHERE namespace='wecom-takeovers' AND json_extract(key,'$[0]')=?
        UNION SELECT body->>'$.userId' FROM documents WHERE namespace IN ('wecom-seat-reassignments','wecom-claim-orders')
        AND body->>'$.corpId'=? AND body->>'$.status' IN ('authorized','bound_pending','retryable')
        AND body->>'$.expiresAt'>?`).all(corp,corp,now)) busy.add(r.user);
  }
  const items = [];
  for (const {id,body:card,version,owner_id} of cards) {
    const wx = card.wecom;
    if (wx?.corpId!==corp || wx.local || card.feishuPilot) continue;
    const from = wx.memberId, owner = card.owner?.id;
    const active = evidence?.relations.get(id) ?? [];
    const members = new Set(active.map(r=>r.follow_userid));
    const to = active.length===1 ? active[0].follow_userid : null;
    const source = bindings.get(from), target = bindings.get(to);
    const proof = companyProof(card);
    const invalid = id!==card.id || !validWeComId(wx.externalId) || !validWeComId(from) ||
      id!==weComCustomerId(corp,wx.externalId) || (owner_id!==undefined && owner_id!==owner) ||
      proof.decision==='review' || active.some(r=>r.external_userid!==wx.externalId || !validWeComId(r.follow_userid)) ||
      members.size!==active.length || [from,...members].some(user=>conflicts.has(user));
    function category() {
      if (invalid) return 'manualConflict';
      if (wonProtected(card,deals.has(id))) return 'protectedWon';
      if (pending.has(id) || wx.pendingInheritance || ((wx.takeoverId || wx.pausedBindingId) && !source) ||
          [from,...members].some(user=>busy.has(user)) || card.deleted || card.deletedAt ||
          source && source.employee_id!==owner) return 'manualConflict';
      if (!complete || !active.length || evidence.changed.has(id)) return 'missingEvidence';
      if (wx.removed) return 'manualConflict';
      if (members.has(from) && source) return members.size>1 ? 'multipleValid' : 'aligned';
      if (members.size>1) return 'manualConflict';
      if (!target) return 'unboundTarget';
      const review = wx.transferReview;
      if (!source || target.employee_id===owner || proof.decision!=='keep' ||
          (review && (review.reason!=='unverified' || review.from!==from || review.to!==to))) return 'manualConflict';
      return 'transferCandidate';
    }
    const kind = category();
    summary[kind]++;
    const item = {category:kind};
    if (!invalid) {
      Object.assign(item,{customerId:id,version,from,ownerId:source?.employee_id===owner ? owner : undefined});
      if (kind==='transferCandidate') Object.assign(item,{to,receiverId:target.employee_id,
        enteredAt:card.enteredAt,boundAt:[source.bound_at,target.bound_at],
        relation:[evidence.epoch,active[0].relation_epoch,active[0].entered_at],
        bindings:[source,target].map(b=>[b.id,b.sales_epoch])});
      if (kind==='unboundTarget') item.to=to;
    }
    items.push(item);
  }
  return {summary,items};
}
