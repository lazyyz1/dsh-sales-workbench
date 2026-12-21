import { customerCompany } from './modules/mobile-api/customer-company.mjs';

function verifiedCustomer(db, tenant, corps) {
  const person = db.prepare('SELECT feishu_tenant tenant FROM people WHERE id=?');
  const { companyProof } = customerCompany(db,tenant,corps,tenant,id=>person.get(id)?.tenant);
  const card = db.prepare(`SELECT id,owner_id,body->>'$.tenantKey' tenantKey,body->>'$.wecom.corpId' corpId,
    body->>'$.wecom.externalId' externalId,body->>'$.wecom.memberId' memberId,body->>'$.feishuPilot' feishuPilot FROM customers WHERE id=?`);
  return id => {
    const c=card.get(id);
    return !!c && companyProof({...c,owner:{id:c.owner_id},wecom:c}).decision==='keep';
  };
}

// Both callers use read-only snapshots. Never copy the old scheduler/outbox into
// the live database. A historical match reserves the original, not permission to write it.
export function buildArchiveHistory(db, { tenant, space, rootNode, since, oldRoot, corps = [] }) {
  if (!tenant || !space || !rootNode || !Number.isFinite(Date.parse(since))) throw Error('缺少恢复范围');
  const verified = verifiedCustomer(db,tenant,corps);
  const records = Object.create(null);
  const claims = new Map();
  const originals = new Map();
  const customer = db.prepare("SELECT body->>'$.tenantKey' tenant, body->>'$.wecom.corpId' corp FROM customers WHERE id=?");
  const rows = db.prepare(`SELECT namespace,key,body FROM documents WHERE namespace IN
    ('customer-followup-bindings','customer-followup-create-claims','customer-followup')`).iterate();
  let count = 0;
  for (const {namespace,key,body} of rows) {
    const id = key.split('|')[0];
    const lead = customer.get(id);
    if (lead?.tenant && lead.tenant !== tenant) continue;
    const entry = records[id] ??= { corp: lead?.corp || null };
    if (!verified(id) || !lead?.corp) entry.review = true;
    if (namespace === 'customer-followup') {
      if (JSON.parse(body).identityHistory?.some(h => h.documentLinks?.length)) entry.review = true;
    } else if (namespace === 'customer-followup-create-claims') {
      claims.set(key,entry);
    } else {
      count++;
      const b = JSON.parse(body);
      if (entry.binding || !b.documentId || !b.nodeToken || !b.parent || b.space !== space || !b.ledger?.anchors?.length) entry.review = true;
      const previous = originals.get(b.documentId);
      if (previous) previous.review = entry.review = true;
      originals.set(b.documentId,entry);
      // Keep the original content ledger and former-owner checks, never the retired table receipt.
      entry.binding = { documentId:b.documentId, nodeToken:b.nodeToken, space:b.space, parent:b.parent, owner:b.owner,
        ledger:b.ledger, acl:{ owner:b.owner, former:b.acl?.former || [], fromDirectory:b.parent } };
      entry.key = key;
    }
  }
  for (const [key,entry] of claims) if (entry.key !== key) entry.review = true;
  for (const entry of Object.values(records)) if (!entry.binding) entry.review = true;
  return { schema:1, tenant, space, rootNode, oldRoot, since:new Date(since).toISOString(), count, records };
}

export function archiveCandidates(db, tenant, since, until, corps = []) {
  const start = Date.parse(since), end = Date.parse(until);
  if (!tenant || !Number.isFinite(start) || !(end >= start)) throw Error('核对范围无效');
  const result = new Map();
  const verified = verifiedCustomer(db,tenant,corps);
  function add(row, type) {
    const ms=typeof row.at === 'number' ? row.at : Date.parse(row.at);
    if (!Number.isFinite(ms) || ms < start || ms > end || !verified(row.id)) return;
    const item=result.get(row.id) || {id:row.id,corp:row.corp,firstAt:ms,lastAt:ms,shots:0,messages:0,recordings:0,md:0,notes:0,attempts:0};
    item[type]++;
    item.messages += row.messages || 0;
    item.firstAt=Math.min(ms,item.firstAt);
    item.lastAt=Math.max(ms,item.lastAt);
    result.set(row.id,item);
  }
  const scope = "(c.body->>'$.tenantKey' IS NULL OR c.body->>'$.tenantKey'=?) AND c.body->>'$.wecom.corpId'=";
  for (const row of db.prepare(`SELECT c.id,b.corp_id corp,b.committed_at at,json_array_length(b.evidence_ids_json) messages
    FROM confirmed_screenshot_batches b JOIN customers c ON c.id=b.customer_id AND ${scope}b.corp_id
    WHERE b.tenant_id=? AND b.revoked_at IS NULL`).iterate(tenant,tenant)) add(row,'shots');
  for (const row of db.prepare(`SELECT c.id,c.body->>'$.wecom.corpId' corp,r.body->>'$.uploadedAt' at
    FROM phone_recordings r JOIN customers c ON c.id=r.customer_id AND (c.body->>'$.tenantKey' IS NULL OR c.body->>'$.tenantKey'=?)
    WHERE r.tenant=? AND r.body->>'$.revokedAt' IS NULL`).iterate(tenant,tenant)) add(row,'recordings');
  for (const row of db.prepare(`SELECT c.id,m.corp,m.created_at at FROM transcript_materials m JOIN customers c
    ON c.id=m.customer AND ${scope}m.corp WHERE m.tenant=? AND EXISTS (SELECT 1 FROM speaker_reviews r
    WHERE r.tenant=m.tenant AND r.corp=m.corp AND r.customer=m.customer AND r.id=m.id)`).iterate(tenant,tenant)) add(row,'md');
  for (const row of db.prepare(`SELECT c.id,c.body->>'$.wecom.corpId' corp,e.value->>'$.type' kind,
    coalesce(e.value->>'$.recordedAt',e.value->>'$.at') at FROM customers c,json_each(c.body,'$.events') e
    WHERE (c.body->>'$.tenantKey' IS NULL OR c.body->>'$.tenantKey'=?) AND e.value->>'$.type' IN ('follow','attempt') AND NOT coalesce(e.value->>'$.revokedAt',0)
    AND coalesce(e.value->>'$.actor','')<>'企微归档' AND (length(trim(e.value->>'$.text'))>0 OR
    json_array_length(e.value,'$.quickTags')>0 OR e.value->>'$.type'='attempt')`).iterate(tenant))
    add(row,row.kind==='attempt'?'attempts':'notes');
  return [...result.values()].sort((a,b)=>a.firstAt-b.firstAt || a.id.localeCompare(b.id));
}

export function archiveDecision(history, row, { current = [], uncertain = false, matches = [], complete = false } = {}) {
  const previous = Object.hasOwn(history.records,row.id) ? history.records[row.id] : null;
  if (uncertain || !complete || previous?.review || previous && previous.corp !== row.corp ||
      current.length > 1 || matches.length > 1) return 'review';
  const expected = current[0] || previous?.binding?.documentId;
  if (expected && (matches[0] !== expected || previous && previous.binding?.documentId !== expected)) return 'review';
  if (current.length) return 'update';
  if (previous) return 'recover';
  return matches.length ? 'review' : 'create';
}

export function possibleOriginal(node, id, name) {
  const title = String(node.title || '').normalize('NFKC').trim();
  const label = String(name || '').normalize('NFKC').trim();
  return title.startsWith(id+'|') || title.endsWith('|跟进纪要('+id.slice(-6)+')') ||
    Boolean(label && (title === label || title.startsWith(label+'|跟进') || title.startsWith(label+'的跟进')));
}

// Enumerate the designated archive roots and every parent with a historical
// receipt. An incomplete traversal is never evidence that a file is absent.
export async function inspectArchiveTree(api, target, history, check = () => {}) {
  if (!history && !target.rootNode) throw Error('现行档案根目录未配置');
  const parents = history ? new Set(Object.values(history.records).map(row=>row.binding?.parent).filter(Boolean)) : [];
  const queue = [target.rootNode, history?.oldRoot, ...parents].filter(Boolean);
  const seen = new Set(), nodes = new Map();
  while (queue.length) {
    const parent = queue.shift();
    if (seen.has(parent)) continue;
    if (seen.size >= 120) throw Error('目录范围过大，请先分批核对');
    seen.add(parent);
    check();
    const children = await api.children(target.space,parent);
    for (const node of children) {
      if (node.parent_node_token !== parent || String(node.space_id)!==target.space ||
          !node.node_token || !node.obj_token || typeof node.title!=='string') throw Error('飞书目录返回不完整，请先核对');
      nodes.set(node.node_token,node);
      if (node.has_child && node.node_type==='origin') queue.push(node.node_token);
    }
  }
  check();
  return [...nodes.values()];
}

export function historyMatches(history,id,name,nodes) {
  const entry=Object.hasOwn(history.records,id) && history.records[id];
  return nodes.filter(n=>possibleOriginal(n,id,name) || n.obj_token===entry?.binding?.documentId)
    .map(n=>n.obj_token);
}
