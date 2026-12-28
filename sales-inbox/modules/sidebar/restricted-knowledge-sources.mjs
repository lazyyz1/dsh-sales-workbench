import { createHash } from 'node:crypto';
import { ensurePlaybookSchema } from '../playbook/schema.mjs';

const token = value => typeof value==='string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);
const read = (store, work) => store.read ? store.read(work) : work(store);
const unavailable = Object.freeze({ok:false,active:true,version:null,configDigest:null});
const registryTables = "SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'sales_playbook_*' LIMIT 1";

function entries(db, tenantKey) {
  const tables=db.prepare(registryTables).all();
  if (!tables.length) return {version:0,denied:new Set()};
  if (!token(tenantKey)) throw new Error('Cannot verify restriction registry');
  // One SQLite snapshot for both the generation and all identities it covers.
  const rows=db.prepare(`SELECT m.value, n.resource_id FROM (SELECT ? AS tenant_key) t
    LEFT JOIN sales_playbook_meta m ON m.tenant_key=t.tenant_key AND m.key='restriction_version'
    LEFT JOIN sales_playbook_restricted_nodes n ON n.tenant_key=t.tenant_key`).all(tenantKey);
  const version=Number(rows[0].value ?? 0);
  const denied=new Set(rows.map(row=>row.resource_id).filter(id=>id!=null));
  if (!Number.isSafeInteger(version) || version!==denied.size || ![...denied].every(token))
    throw new Error('Incomplete restriction registry');
  return {version,denied};
}

export function restrictionVersion(store, tenantKey) {
  return read(store,db=>entries(db,tenantKey).version);
}

export function registerRestrictedResource(store,tenantKey,resourceId,kind='node') {
  if (!token(tenantKey) || !token(resourceId) || !['root','node','document'].includes(kind))
    throw new TypeError('Invalid restricted resource');
  function register(db) {
    const {version,denied}=entries(db,tenantKey);
    if (denied.has(resourceId)) return version;
    ensurePlaybookSchema(db);
    db.prepare(`INSERT INTO sales_playbook_restricted_nodes(tenant_key,resource_id,kind,created_at)
      SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM sales_playbook_restricted_nodes
        WHERE tenant_key=? AND resource_id=?)`).run(tenantKey,resourceId,kind,Date.now(),tenantKey,resourceId);
    return restrictionVersion(db,tenantKey);
  }
  return store.transaction ? store.transaction(()=>store.read(register)) : register(store);
}

export function readRestrictionPolicy(store,tenantKey,knowledge={}) {
  try {
    const root=knowledge?.playbookRoot==='' ? undefined : knowledge?.playbookRoot;
    const parent=knowledge?.playbookParentNode==='' ? undefined : knowledge?.playbookParentNode;
    if (root!=null && !token(root) || parent!=null && !token(parent)) return unavailable;
    let {version,denied}=read(store,db=>entries(db,tenantKey));
    if (root && !denied.has(root)) {
      if (store.readOnly) return unavailable;
      registerRestrictedResource(store,tenantKey,root,'root');
      ({version,denied}=read(store,db=>entries(db,tenantKey)));
      if (!denied.has(root)) return unavailable;
    }
    const active=!!(version || root || parent);
    const configDigest=active ? createHash('sha256').update(JSON.stringify([tenantKey,root,parent,
      knowledge?.product,knowledge?.principles,knowledge?.industry,knowledge?.slots])).digest('hex') : '';
    return {ok:true,active,tenantKey,version,configDigest,denied,
      registerDocument:id=>registerRestrictedResource(store,tenantKey,id,'document')};
  } catch {
    return unavailable;
  }
}

function restrictedId(policy,value) {
  if (typeof value!=='string') return false;
  if (policy.denied.has(value)) return true;
  if (!value.includes('/')) return false;
  try {
    return decodeURIComponent(value).split(/[^A-Za-z0-9_-]+/).some(id=>policy.denied.has(id));
  } catch { return true; }
}

export function isRestrictedKnowledgeResource(policy,resource) {
  if (!policy?.ok) return true;
  if (!policy.active) return false;
  if (typeof resource==='string') return restrictedId(policy,resource);
  if (!resource || typeof resource!=='object') return true;
  return ['key','object','token','node_token','nodeToken','obj_token','objToken','origin_node_token',
    'parent_node_token','document_id','documentId','resource_id','resourceId','url','knowledgeNode','principlesNode']
    .some(key=>restrictedId(policy,resource[key])) ||
    ['node','document','data'].some(key=>resource[key]!=null && isRestrictedKnowledgeResource(policy,resource[key]));
}


// core/index shares the application getter with Coach and the CLI function with reply retrieval.
// Resolve lazily because the three readers are constructed before the first request, in that order.
const providers=new WeakMap();
export function bindRestrictionPolicy(reader,provider) {
  providers.set(reader,provider);
}

export function readerPolicy(reader,storage,knowledge,tenantKey=knowledge?.tenantKey) {
  const provider=providers.get(reader);
  if (provider) return provider();
  if (storage) return readRestrictionPolicy(storage,tenantKey,knowledge);
  // Standalone legacy adapters have no workbench. Never assume a configured root is safe there.
  if (knowledge?.playbookRoot || knowledge?.playbookParentNode) return unavailable;
  return {ok:true,active:false,version:0,configDigest:'',tenantKey};
}

export function sameRestrictionPolicy(before,after) {
  return before.ok && after.ok && before.tenantKey===after.tenantKey &&
    before.version===after.version && before.configDigest===after.configDigest;
}

// A root (or a migrated node) can acquire a different object token. Keep both identities forever.
export function recordRestrictedDocuments(policy,nodes) {
  if (!policy.active) return false;
  const documents=new Set();
  for (const node of nodes) {
    if (policy.denied.has(node?.node_token) && token(node.obj_token) && !policy.denied.has(node.obj_token))
      documents.add(node.obj_token);
  }
  for (const id of documents) policy.registerDocument(id);
  return documents.size>0;
}

function publicResponse(policy,value,directory) {
  if (!policy.active) return value;
  if (directory && Array.isArray(value?.nodes)) {
    if (recordRestrictedDocuments(policy,value.nodes)) throw new Error('Knowledge scope changed');
    return {...value,nodes:value.nodes.filter(node=>token(node?.node_token) && token(node.obj_token) &&
      !isRestrictedKnowledgeResource(policy,node))};
  }
  const result=value?.data ?? value;
  const doc=result?.document ?? result;
  if (!token(doc?.document_id ?? doc?.documentId ?? doc?.obj_token) || isRestrictedKnowledgeResource(policy,value))
    throw new Error('Unverified knowledge resource');
  return value;
}

// Only the pending request is shared. Every waiter (including a cache hit) revalidates its own policy.
export function createKnowledgeCache(now,policyNow,capacity) {
  const knowledgeCache=new Map(),knowledgeInFlight=new Map();
  return async function read({policy,identity,resource,directory=false,ttl,fetch,valid=()=>true,project=value=>value}) {
    const check=()=>{
      const live=policyNow();
      if (!sameRestrictionPolicy(policy,live) || !directory && isRestrictedKnowledgeResource(live,resource))
        throw new Error('Knowledge scope changed');
      return live;
    };
    check();
    const key=identity && JSON.stringify([identity,policy.tenantKey,policy.version,policy.configDigest]);
    const saved=key && knowledgeCache.get(key);
    let pending=key && knowledgeInFlight.get(key);
    const hit=saved && saved.until>now();
    if (!hit && !pending) {
      pending=fetch();
      if (key) knowledgeInFlight.set(key,pending);
    }
    try {
      const value=await (hit ? saved.value : pending);
      const safe=publicResponse(check(),value,directory);
      const output=project(safe);
      if (!hit && key && valid(safe)) {
        knowledgeCache.delete(key);
        knowledgeCache.set(key,{value:safe,until:now()+ttl});
        if (knowledgeCache.size>capacity) knowledgeCache.delete(knowledgeCache.keys().next().value);
      }
      return output;
    } catch(error) {
      if (key && knowledgeCache.get(key)===saved) knowledgeCache.delete(key);
      throw error;
    } finally {
      if (key && !hit && knowledgeInFlight.get(key)===pending) knowledgeInFlight.delete(key);
    }
  };
}
