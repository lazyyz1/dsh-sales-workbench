import { createHash } from 'node:crypto';
import { archivePolicy } from '../../core/archive-policy.mjs';
import { playbookDistillEnabled, playbookManualReviewsEnabled } from '../merge/auto-filing-policy.mjs';
import { activePlaybookOwner, playbookCustomer, PLAYBOOK_SOURCE_TYPES, verifiedManualCursor } from './sources.mjs';

const text = value => typeof value==='string' && !!value.trim() && !value.includes('\0');
const positive = value => Number.isSafeInteger(value) && value>0;
const pending = reason => ({authorized:false,status:'pending_review',reason});

function activeScope(env, tenantKey, target, now) {
  if (!text(tenantKey) || !text(target?.rootNode) || !text(target.space) ||
      !text(env?.DSH_SALES_ARCHIVE_ACTIVE_SCOPE)) return false;
  const policy = archivePolicy({env,tenant:()=>tenantKey,target:()=>target,now:()=>now});
  return policy.activeOnly && !policy.issue();
}

// A cursor has no root/directory columns. Pin the verified scope alongside it so
// a later cutover cannot silently authorize documents from the previous tree.
const scopeKey = id => 'archive_scope:'+id;
function readScope(db, tenant, id) {
  const row = db.prepare('SELECT value FROM sales_playbook_meta WHERE tenant_key=? AND key=?').get(tenant,scopeKey(id));
  return row && JSON.parse(row.value);
}
function writeCursor(db, tenant, id, proof, now, write) {
  db.exec('SAVEPOINT playbook_cursor');
  try {
    const changed = write().changes;
    if (changed) db.prepare(`INSERT INTO sales_playbook_meta(tenant_key,key,value,updated_at) VALUES(?,?,?,?)
      ON CONFLICT(tenant_key,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
      .run(tenant,scopeKey(id),JSON.stringify(proof),now);
    db.exec('RELEASE playbook_cursor');
    return changed>0;
  } catch (error) {
    db.exec('ROLLBACK TO playbook_cursor; RELEASE playbook_cursor');
    throw error;
  }
}

export function authorizeBoundArchive({db,tenantKey,customerId,binding,target,ownerTenantFor,activeOwnerCheck,
  directoryVerified,documentVerified,extractionPermissionVerified,sourceVerified,env=process.env,now=Date.now()}) {
  const lead = text(customerId) && text(tenantKey) && playbookCustomer(db,tenantKey,customerId,ownerTenantFor);
  const owner = lead?.owner?.id;
  const acl = binding?.acl;
  const matched = lead && binding?.owner===owner && (!binding.customerId || binding.customerId===customerId) &&
    activePlaybookOwner(db,tenantKey,owner) && activeOwnerCheck?.(owner,tenantKey)===true &&
    activeScope(env,tenantKey,target,now) && binding.space===target.space && binding.rootNode===target.rootNode &&
    text(binding.nodeToken) && text(binding.documentId);
  const verified = directoryVerified===true && documentVerified===true && extractionPermissionVerified===true &&
    sourceVerified===true && ((!acl && !binding?.recovered) || (acl?.status==='verified' && acl.owner===owner &&
      acl.directoryVerified===true && acl.documentVerified===true && acl.granted===true));
  if (!matched || !verified) {
    if (text(tenantKey) && text(customerId)) db.prepare(`UPDATE sales_playbook_source_cursors
      SET auth_status='revoked',revoked_at=?,updated_at=? WHERE tenant_key=? AND customer_id=?
      AND source_kind='bound_followup' AND auth_status='granted'`).run(now,now,tenantKey,customerId);
    return pending(matched ? 'ACL_PROOF_MISSING' : 'BINDING_UNVERIFIED');
  }
  const {documentId,nodeToken} = binding;
  // A new binding supersedes the former document. Identity conflicts require
  // review; the old cursor must not remain eligible during that review.
  db.prepare(`UPDATE sales_playbook_source_cursors SET auth_status='revoked',revoked_at=?,updated_at=?
    WHERE tenant_key=? AND auth_status='granted' AND
      ((source_kind='bound_followup' AND customer_id=? AND document_id<>?) OR
       (document_id=? AND (customer_id<>? OR node_token<>? OR source_kind<>'bound_followup')))`)
    .run(now,now,tenantKey,customerId,documentId,documentId,customerId,nodeToken);
  const proof = {scope:env.DSH_SALES_ARCHIVE_ACTIVE_SCOPE,owner,parent:binding.parent,nodeToken,customerId};
  const ok = writeCursor(db,tenantKey,documentId,proof,now,()=>db.prepare(`
    INSERT INTO sales_playbook_source_cursors(tenant_key,document_id,node_token,source_kind,customer_id,
      auth_status,priority_tier,last_seen_revision,updated_at)
    VALUES(?,?,?,'bound_followup',?,'granted',?,?,?)
    ON CONFLICT(tenant_key,document_id) DO UPDATE SET auth_status='granted',revoked_at=NULL,
      last_seen_revision=excluded.last_seen_revision,priority_tier=excluded.priority_tier,updated_at=excluded.updated_at
    WHERE source_kind='bound_followup' AND customer_id=excluded.customer_id AND node_token=excluded.node_token`)
    .run(tenantKey,documentId,nodeToken,customerId,binding.priorityTier ?? 1,binding.documentRevision ?? 0,now));
  return ok ? {authorized:true,status:'granted',documentId} : pending('BINDING_CONFLICT');
}

// allowedOwnerDirs maps active employee IDs to verified direct directory tokens
// under target.rootNode. Never infer ownership from a title.
export function discoverManualArchiveCursors({db,tenantKey,env,governanceConfirmed,state,nodes,activeOwners,
  boundDocumentIds,allowedOwnerDirs,now=Date.now(),target=state?.followup}) {
  if (!playbookManualReviewsEnabled(env,{...state,governanceConfirmed}) ||
      !activeScope(env,tenantKey,target,now) || !boundDocumentIds || !activeOwners || !allowedOwnerDirs) return [];
  const dirs = allowedOwnerDirs instanceof Map ? allowedOwnerDirs : new Map(Object.entries(allowedOwnerDirs));
  const owners = new Set(activeOwners), bound = new Set(boundDocumentIds), discovered = [];
  if (bound.size) db.prepare(`UPDATE sales_playbook_source_cursors SET auth_status='revoked',revoked_at=?,updated_at=?
    WHERE tenant_key=? AND source_kind='manual_archive' AND auth_status<>'revoked'
      AND document_id IN (SELECT value FROM json_each(?))`).run(now,now,tenantKey,JSON.stringify([...bound]));
  for (const node of nodes) {
    const {obj_token:id,node_token:token,parent_node_token:parent} = node;
    if (!text(id)) continue;
    const matches = [...dirs].filter(([,dir])=>dir===parent);
    const owner = matches.length===1 && matches[0][0];
    if (bound.has(id) || node.node_type!=='origin' || node.obj_type!=='docx' || !text(token) ||
        !text(parent) || parent===target.rootNode || String(node.space_id)!==target.space ||
        (node.rootNode ?? target.rootNode)!==target.rootNode || !owners.has(owner) ||
        !activePlaybookOwner(db,tenantKey,owner)) {
      if (!bound.has(id) && node.node_type==='origin') revokeManualArchiveCursor(db,{tenantKey,documentId:id,now});
      continue;
    }
    const revision = node.revision ?? node.documentRevision ?? 0;
    const proof = {scope:env.DSH_SALES_ARCHIVE_ACTIVE_SCOPE,owner,parent,nodeToken:token,revision};
    const old = readScope(db,tenantKey,id);
    const same = old?.scope===proof.scope && old.owner===owner && old.parent===parent &&
      old.nodeToken===token && old.revision===revision;
    const changed = writeCursor(db,tenantKey,id,proof,now,()=>db.prepare(`
      INSERT INTO sales_playbook_source_cursors(tenant_key,document_id,node_token,source_kind,auth_status,
        last_seen_revision,priority_tier,updated_at) VALUES(?,?,?,'manual_archive','pending_grant',?,?,?)
      ON CONFLICT(tenant_key,document_id) DO UPDATE SET node_token=excluded.node_token,
        auth_status='pending_grant',grant_owner_id=NULL,grant_actor_id=NULL,grant_at=NULL,
        status='pending',last_seen_revision=excluded.last_seen_revision,updated_at=excluded.updated_at
      WHERE source_kind='manual_archive' AND auth_status<>'revoked' AND
        (?=0 OR node_token<>excluded.node_token OR last_seen_revision<>excluded.last_seen_revision)`)
      .run(tenantKey,id,token,revision,node.priorityTier ?? 1,now,Number(same)));
    if (changed) discovered.push(id);
  }
  return discovered;
}

export function grantManualArchiveCursor(db,{tenantKey,documentId,actorId,actorAuthorized,grantOwnerId,
  ownerActive,directoryVerified,grantRevision,now=Date.now()}) {
  if (actorAuthorized!==true || ownerActive!==true || directoryVerified!==true || !text(actorId) ||
      !positive(grantRevision) || !activePlaybookOwner(db,tenantKey,grantOwnerId)) return false;
  const proof = readScope(db,tenantKey,documentId);
  if (proof?.owner!==grantOwnerId) return false;
  return db.prepare(`UPDATE sales_playbook_source_cursors SET auth_status='granted',grant_actor_id=?,grant_at=?,
    grant_revision=?,grant_owner_id=?,revoked_at=NULL,updated_at=?,status='pending'
    WHERE tenant_key=? AND document_id=? AND source_kind='manual_archive' AND node_token=? AND last_seen_revision=?
      AND coalesce(grant_revision,0)<?`)
    .run(actorId,now,grantRevision,grantOwnerId,now,tenantKey,documentId,proof.nodeToken,proof.revision,grantRevision).changes===1;
}

export function revokeManualArchiveCursor(db,{tenantKey,documentId,now=Date.now()}) {
  return db.prepare(`UPDATE sales_playbook_source_cursors SET auth_status='revoked',revoked_at=?,updated_at=?
    WHERE tenant_key=? AND document_id=? AND source_kind='manual_archive' AND auth_status<>'revoked'`)
    .run(now,now,tenantKey,documentId).changes===1;
}

export function scanAuthorizedArchives({db,tenantKey,env,state,governanceConfirmed=state?.governanceConfirmed,
  target=state?.followup,now=Date.now(),limit=100}) {
  if (!playbookDistillEnabled(env,state) || !activeScope(env,tenantKey,target,now) || !positive(limit)) return [];
  const manual = playbookManualReviewsEnabled(env,{...state,governanceConfirmed});
  const rows = db.prepare(`SELECT * FROM sales_playbook_source_cursors WHERE tenant_key=?
    AND auth_status='granted' AND revoked_at IS NULL AND cooldown_until<=?
    AND (status IN ('pending','failed') OR last_seen_revision>last_distilled_revision)
    ORDER BY priority_tier,updated_at,document_id`);
  const result = [];
  for (const row of rows.iterate(tenantKey,now)) {
    const proof = readScope(db,tenantKey,row.document_id);
    if (proof?.scope!==env.DSH_SALES_ARCHIVE_ACTIVE_SCOPE || proof.nodeToken!==row.node_token) continue;
    if (row.source_kind==='manual_archive') {
      if (!manual || row.grant_owner_id!==proof.owner || row.last_seen_revision!==proof.revision ||
          !verifiedManualCursor(db,tenantKey,row.document_id)) continue;
    } else {
      const lead = playbookCustomer(db,tenantKey,row.customer_id);
      if (row.customer_id!==proof.customerId || lead?.owner.id!==proof.owner ||
          !activePlaybookOwner(db,tenantKey,proof.owner)) continue;
    }
    result.push(row);
    if (result.length===limit) break;
  }
  return result;
}

const normalize = value => value.normalize('NFC').replace(/\r\n?/g,'\n').trim();
const digest = value => createHash('sha256').update(normalize(value)).digest('hex');
const excluded = /AI\s*建议|内部复盘|本次复盘|做得好|可改进|下次建议|复盘依据|已失效|已撤销|withdrawn/i;
const forbiddenKind = /^(?:ai[_-]?(?:suggestion|advice)|(?:internal|private)[_-]?review|review|withdrawn|revoked|incomplete|invalid|pending|writing|failed)$/i;
const allowedBlock = type => [2,3,4,5,6,7,8,9,10,11,12,13,15,17,19,34].includes(type) ||
  /^(?:text|paragraph|heading[1-9]?|bullet|ordered|quote|todo|callout|quote_container)$/.test(type);

function blockText(block) {
  if (typeof block.text==='string') return block.text;
  const content = Object.values(block).find(value=>Array.isArray(value?.elements));
  return content?.elements.map(item=>item.text_run?.content ?? item.equation?.content ?? '').join('') ?? '';
}

// Accept B4's verified root order or validate a raw tree. Walk even excluded
// branches for integrity, propagating the exclusion to every descendant.
function verifiedTree(doc, id) {
  if (!text(id) || !positive(doc?.revision) || doc.treeVerified===false || (doc.documentId ?? id)!==id ||
      !Array.isArray(doc.blocks) || doc.blocks.length>10000) return null;
  const blocks = new Map();
  for (const item of doc.blocks) {
    const raw = item?.raw ?? item;
    const key = raw?.block_id ?? raw?.id;
    if (!text(key) || blocks.has(key)) return null;
    blocks.set(key,raw);
  }
  if (!blocks.has(id) && doc.treeVerified===true)
    blocks.set(id,{children:doc.rootChildren});
  if (!Array.isArray(blocks.get(id)?.children)) return null;
  const stack = [{key:id,depth:0,skip:false}], visited = new Map();
  while (stack.length) {
    const {key,depth,skip} = stack.pop();
    const block = blocks.get(key);
    if (depth>32 || visited.has(key) || !block) return null;
    const type = block.block_type ?? block.type;
    const value = blockText(block);
    const blocked = skip || (depth>0 && (!allowedBlock(type) || excluded.test(value) || excludedUnit(block)));
    visited.set(key,{value,blocked});
    const children = block.children ?? [];
    if (!Array.isArray(children) || children.length>blocks.size) return null;
    for (const child of children) {
      const next = blocks.get(child);
      if ((next?.parent_id ?? next?.parent)!==key) return null;
      stack.push({key:child,depth:depth+1,skip:blocked});
    }
  }
  if (visited.size!==blocks.size) return null;
  visited.delete(id);
  return visited;
}

function receiptBlocks(page, ledger) {
  if (!Array.isArray(page.receipts) || !page.receipts.length) return null;
  const ids = new Set();
  let minRevision = 0;
  for (const receipt of page.receipts) {
    if (!text(receipt?.id) || !positive(receipt.revision)) return null;
    const entry = ledger.units?.[receipt.id];
    if (!entry || receipt.complete!==true || !receipt.verifiedAt || !receipt.version || receipt.version==='withdrawn' ||
        entry.version!==receipt.version || entry.revision!==receipt.revision || !Array.isArray(receipt.batches)) return null;
    const previous = ids.size;
    for (const batch of receipt.batches) {
      if (batch?.documentId!==page.documentId) continue;
      if (!positive(batch.verifiedRevision) || !Array.isArray(batch.blockIds)) return null;
      minRevision = Math.max(minRevision,batch.verifiedRevision);
      for (const id of batch.blockIds) {
        if (!text(id) || ids.has(id)) return null;
        ids.add(id);
      }
    }
    if (ids.size===previous) return null;
  }
  return {ids,minRevision};
}

function validSources(sources,documentId,revision) {
  return Array.isArray(sources) && sources.length>0 && sources.every(s=>{
    if (!PLAYBOOK_SOURCE_TYPES.includes(s?.sourceType) || !text(s.sourceRef) ||
        typeof s.sourceVersion!=='string' || (s.sourceStatus ?? 'valid')!=='valid' || s.revokedAt!=null ||
        s.revoked || s.valid===false) return false;
    if (s.sourceType==='manual_archive_doc') return s.sourceGroupId==='manual:'+documentId &&
      s.sourceRef===documentId && positive(s.grantRevision) && s.sourceVersion===String(revision) &&
      s.documentRevision===revision;
    return text(s.customerId) && s.sourceGroupId==='customer:'+s.customerId &&
      (s.sourceType==='customer' ? s.customerId===s.sourceRef : text(s.sourceVersion));
  });
}

function excludedUnit(unit) {
  return [unit.kind,unit.type,unit.status,unit.state].some(v=>forbiddenKind.test(v) || excluded.test(v)) ||
    unit.version==='withdrawn' || unit.complete===false ||
    unit.revoked || unit.revokedAt!=null || unit.withdrawn || unit.valid===false || excluded.test(unit.text);
}

function verifiedCorrection(correction, value, original, documentId, revision) {
  return correction && !excludedUnit(correction) && correction.authorized===true &&
    correction.editorVerified===true && text(correction.editorId) && text(correction.authorizationBasis) &&
    positive(correction.version) && text(correction.text) && digest(correction.text)===digest(value) &&
    validSources(correction.sources,documentId,revision) && !correction.sources.some(source=>original?.sources?.some(old=>
      source.sourceType===old.sourceType && source.sourceRef===old.sourceRef));
}

// workbenchUnits are block-level reconstructions from verified revisions.
// docVerifier is the optional readVerifiedDoc(documentId) adapter. No network I/O
// is performed by the SQLite authorization and revocation paths above.
export async function extractVerifiedArchiveUnits({binding,verifiedDoc,workbenchUnits=[],manualCorrections=[],
  continuationPages=[],docVerifier,now=Date.now()}) {
  const units=[], skippedUnits=[], pendingReviewUnits=[], sources=new Map();
  const defer = (documentId,blockId,reason) => pendingReviewUnits.push({documentId,blockId,status:'pending_review',reason});
  const main = binding?.documentId;
  const ledger = binding?.ledger;
  const pages = ledger?.pages ?? [];
  if (!text(main) || !Array.isArray(pages) ||
      [...pages,...continuationPages].some(p=>!text(p?.documentId) || p.documentId===main)) {
    defer(main,null,'IDENTITY_UNVERIFIED');
    return {ok:false,units,skippedUnits,pendingReviewUnits,sources:[]};
  }
  const docs = new Set([main,...pages.map(p=>p.documentId),...continuationPages.map(p=>p.documentId)]);
  for (const item of [...workbenchUnits,...manualCorrections]) {
    if (item.documentId && !docs.has(item.documentId)) defer(item.documentId,item.blockId,'IDENTITY_UNVERIFIED');
  }
  for (const documentId of docs) {
    const continuation = documentId!==main;
    let doc = verifiedDoc, receipts;
    if (continuation) {
      const entries = pages.filter(p=>p.documentId===documentId);
      const provided = continuationPages.filter(p=>p.documentId===documentId);
      const page = provided[0];
      if (entries.length!==1 || provided.length!==1 || !text(page.nodeToken) || !text(binding.nodeToken) ||
          (entries[0].space ?? binding.space)!==binding.space ||
          (entries[0].parentNodeToken ?? binding.nodeToken)!==binding.nodeToken ||
          page.nodeToken!==entries[0].nodeToken || page.nodeToken===binding.nodeToken ||
          page.parentNodeToken!==binding.nodeToken || !text(binding.space) || page.space!==binding.space) {
        defer(documentId,null,'IDENTITY_UNVERIFIED');
        continue;
      }
      receipts = receiptBlocks(page,ledger);
      if (!receipts) {
        defer(documentId,null,'RECEIPT_UNVERIFIED');
        continue;
      }
      doc = page.verifiedDoc;
    }
    if (!doc && docVerifier) {
      try { doc = await docVerifier(documentId); } catch { /* no verified read, no extraction */ }
    }
    const tree = verifiedTree(doc,documentId);
    if (!tree) {
      defer(documentId,null,'TREE_UNVERIFIED');
      continue;
    }
    if (receipts && (receipts.minRevision>doc.revision || [...receipts.ids].some(id=>!tree.has(id)))) {
      defer(documentId,null,'RECEIPT_UNVERIFIED');
      continue;
    }
    const here = item => (item.documentId ?? main)===documentId;
    const byBlock = items => Map.groupBy(items.filter(here),item=>item.blockId);
    const originals = byBlock(workbenchUnits), edits = byBlock(manualCorrections);
    for (const blockId of new Set([...originals.keys(),...edits.keys()])) {
      const location = {documentId,blockId};
      const block = tree.get(blockId);
      const matches = originals.get(blockId) ?? [], corrections = edits.get(blockId) ?? [];
      const [original] = matches, [correction] = corrections;
      if (!block || !text(block.value) || matches.length>1 || corrections.length>1 || (receipts && !receipts.ids.has(blockId))) {
        defer(documentId,blockId,'BLOCK_UNVERIFIED');
        continue;
      }
      const memoId = original?.memoId ?? original?.id;
      const entry = memoId && ledger?.units?.[memoId];
      if (block.blocked || (original && excludedUnit(original)) ||
          (entry && (!entry.version || excludedUnit(entry))) ||
          (memoId && ledger?.memo?.id===memoId) || ledger?.memo?.blocks?.includes(blockId)) {
        skippedUnits.push({...location,reason:'EXCLUDED'});
        continue;
      }
      if (entry && entry.version!==original.version) {
        defer(documentId,blockId,'RECEIPT_UNVERIFIED');
        continue;
      }
      const unchanged = original && text(original.text) && digest(original.text)===digest(block.value);
      const ordinary = unchanged && original.kind!=='manual_correction' && original.type!=='manual_correction' &&
        !/^人工修正/.test(normalize(block.value)) && original.sourceVerified===true &&
        validSources(original.sources,documentId,doc.revision);
      const accepted = ordinary ? original :
        verifiedCorrection(correction,block.value,original,documentId,doc.revision) && correction;
      if (!accepted) {
        defer(documentId,blockId,original && !unchanged ? 'REMOTE_DRIFT_UNVERIFIED' : 'SOURCE_UNVERIFIED');
        continue;
      }
      const refs = accepted.sources.map(s=>({sourceType:s.sourceType,sourceRef:s.sourceRef,sourceVersion:s.sourceVersion,
        sourceGroupId:s.sourceGroupId,customerId:s.customerId ?? null,corpId:s.corpId ?? null,
        grantRevision:s.grantRevision ?? null,documentId,documentRevision:doc.revision}));
      for (const ref of refs) {
        const key = JSON.stringify([ref.sourceType,ref.sourceRef]);
        const old = sources.get(key);
        if (old && (old.sourceGroupId!==ref.sourceGroupId || old.sourceVersion!==ref.sourceVersion ||
            old.grantRevision!==ref.grantRevision || old.corpId!==ref.corpId)) {
          defer(documentId,blockId,'SOURCE_CONFLICT');
          return {ok:false,units:[],skippedUnits,pendingReviewUnits,sources:[]};
        }
        sources.set(key,ref);
      }
      units.push({...location,text:normalize(accepted.text),kind:ordinary?'memo':'manual_correction',
        version:accepted.version,sources:refs,verifiedAt:now});
    }
  }
  return {ok:pendingReviewUnits.length===0,units,skippedUnits,pendingReviewUnits,sources:[...sources.values()]};
}
