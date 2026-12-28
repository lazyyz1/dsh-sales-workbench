import { randomUUID } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { tacticLibraryEnabled } from '../merge/auto-filing-policy.mjs';
import { boundedText, containsContact, fields, invalid, object } from '../mobile-api/shared.mjs';
import { scanTextRedlines } from '../evidence-guard/redline.mjs';
import { mentionedAmounts } from '../sidebar/coach-prices.mjs';
import { scanUnauthorizedPromises } from '../sidebar/pricing-source-guard.mjs';
import { sourceTypes, staleSql } from './schema.mjs';
import { resolveSources, verifyCaseSources } from './sources.mjs';

export { verifyCaseSources };
const conflict = () => new RequestError(409,'案例版本、状态或来源已变化，请重新核对',{code:'VERSION_CONFLICT'});
const denied = () => new RequestError(403,'无权处理此案例',{code:'FORBIDDEN_SCOPE'});
const clean = value => value.normalize('NFKC').replace(/[\p{Cf}\s]/gu,'').toLowerCase();
const flattened = value => clean(value).replace(/[\p{P}\p{Z}]/gu,'');
const label = /(?:微信|手机号|电话|订单号|客户编号|员工编号|客户名|学员名):|wxid_|https?:|www\.|@|(?:^|[^a-z0-9])(?:P|WECOM|deal)-[\w-]+/i;

function safeText(value, names, max, optional = false) {
  const text = boundedText(value,max,optional);
  if (!text) return '';
  const compact = clean(text);
  const joined = flattened(text);
  if (!joined || containsContact(text) || containsContact(compact) || containsContact(joined) ||
      label.test(compact) || [...names].some(name => typeof name === 'string' && flattened(name) &&
        joined.includes(flattened(name))) ||
      scanUnauthorizedPromises(compact).length || /(?<!不能|不得|禁止|不)保效果/u.test(compact) ||
      scanTextRedlines(compact).hits.some(hit=>hit.level === 'P0') ||
      mentionedAmounts(text).size || mentionedAmounts(compact).size) throw invalid();
  return text;
}

function validateContent({redactedSummary,scenarioTags=[],atoms}, names) {
  if (!Array.isArray(scenarioTags) || scenarioTags.length>16 || !Array.isArray(atoms) || !atoms.length || atoms.length>10)
    throw invalid();
  const tag = value => safeText(value,names,64);
  return {
    redactedSummary:safeText(redactedSummary,names,1000),
    scenarioTags:scenarioTags.map(tag),
    atoms:atoms.map(atom=>{
      if (!object(atom)) throw invalid();
      fields(atom,['productId','actorTier','objectionTag','scenarioTag','tacticText','forbiddenUse','manualRank']);
      const {productId='',actorTier='all',objectionTag='',scenarioTag='',tacticText,forbiddenUse='',manualRank=100} = atom;
      if (!Number.isSafeInteger(manualRank) || manualRank<0 || manualRank>10000) throw invalid();
      return {productId:safeText(productId,names,64,true),actorTier:tag(actorTier),
        objectionTag:safeText(objectionTag,names,64,true),scenarioTag:safeText(scenarioTag,names,64,true),
        tacticText:safeText(tacticText,names,600),forbiddenUse:safeText(forbiddenUse,names,300,true),manualRank};
    }),
  };
}

function parseSources(body) {
  const {sources=[]} = body;
  if (!Array.isArray(sources) || sources.length>32) throw invalid();
  const refs = new Map();
  function add(sourceType,sourceId,sourceVersion='') {
    if (!sourceTypes.includes(sourceType)) throw invalid();
    const id = boundedText(sourceId,160);
    const key = sourceType+':'+id;
    if (refs.has(key)) throw invalid();
    refs.set(key,{sourceType,sourceId:id,sourceVersion:boundedText(sourceVersion,128,true)});
  }
  for (const source of sources) {
    if (!object(source)) throw invalid();
    fields(source,['sourceType','sourceId','sourceVersion']);
    add(source.sourceType,source.sourceId,source.sourceVersion);
  }
  for (const [type,id] of [['customer',body.sourceCustomerRef],['deal',body.sourceDealRef]]) {
    if (id != null && !refs.has(type+':'+boundedText(id,160))) add(type,id);
  }
  if (!refs.size || refs.size>32) throw invalid();
  return [...refs.values()];
}

const getCase = (db,tenant,id) => db.prepare('SELECT * FROM sales_case_cards WHERE tenant_key=? AND case_id=?').get(tenant,id);
function existing(db,tenant,id,expected) {
  if (!Number.isSafeInteger(expected) || expected<1) throw invalid();
  const row = getCase(db,tenant,boundedText(id,128));
  if (!row) throw denied();
  if (row.version!==expected || row.status==='revoked') throw conflict();
  return row;
}

function logChange(db,tenant,caseId,action,actor,reason,now) {
  const {version,status} = getCase(db,tenant,caseId);
  const defaultReasons = {create:'submitted',update:'resubmitted',approve:'review_passed',revoke:'manual_revoke'};
  db.prepare('INSERT INTO sales_case_audit(tenant_key,case_id,version,action,actor_id,reason,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(tenant,caseId,version,action,actor,reason || defaultReasons[action],now);
  return {caseId,version,status};
}

// The route holds the workbench write transaction across validation, replacement and audit.
export function saveCase(db,{tenant,actor,now},body) {
  fields(body,['caseId','expectedVersion','sourceCustomerRef','sourceDealRef','sourceVersion','sources',
    'scenarioTags','redactedSummary','atoms']);
  const update = body.caseId !== undefined;
  if (update) existing(db,tenant,body.caseId,body.expectedVersion);
  else if (body.expectedVersion !== undefined) throw invalid();
  const proof = resolveSources(db,tenant,parseSources(body));
  if (!proof) throw denied();
  const {redactedSummary,scenarioTags,atoms} = validateContent(body,proof.names);
  const id = update ? body.caseId.trim() : randomUUID();
  const version = boundedText(body.sourceVersion ?? '',128,true);
  if (version && !/^[\w.:-]+$/.test(version)) throw invalid();
  const values = [proof.customerId,proof.dealId,version,
    JSON.stringify(scenarioTags),redactedSummary];
  if (update) {
    db.prepare("DELETE FROM sales_tactic_atoms WHERE tenant_key=? AND case_id=?").run(tenant,id);
    db.prepare("DELETE FROM sales_case_sources WHERE tenant_key=? AND case_id=?").run(tenant,id);
    db.prepare("UPDATE sales_case_cards SET source_customer_ref=?,source_deal_ref=?,source_version=?,scenario_tags_json=?,"+
      "redacted_summary=?,status='draft',reviewer_id=NULL,approved_at=NULL,stale_reason=NULL,updated_at=?,version=version+1 "+
      "WHERE tenant_key=? AND case_id=?").run(...values,now,tenant,id);
  } else {
    db.prepare("INSERT INTO sales_case_cards(tenant_key,case_id,source_customer_ref,source_deal_ref,source_version,"+
      "scenario_tags_json,redacted_summary,created_by,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'draft',?,?)")
      .run(tenant,id,...values,actor,now,now);
  }
  const link = db.prepare('INSERT INTO sales_case_sources(tenant_key,case_id,source_type,source_id,source_version,created_at) VALUES(?,?,?,?,?,?)');
  for (const s of proof.revisions) link.run(tenant,id,s.sourceType,s.sourceId,s.sourceVersion,now);
  const insert = db.prepare("INSERT INTO sales_tactic_atoms(tenant_key,tactic_id,case_id,product_id,actor_tier,objection_tag,"+
    "scenario_tag,tactic_text,forbidden_use,manual_rank,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,'draft',?,?)");
  for (const a of atoms) insert.run(tenant,randomUUID(),id,a.productId,a.actorTier,a.objectionTag,a.scenarioTag,
    a.tacticText,a.forbiddenUse,a.manualRank,now,now);
  return logChange(db,tenant,id,update?'update':'create',actor,'',now);
}

function readContent(db,card,names) {
  const rows = db.prepare("SELECT tactic_id tacticId,product_id productId,actor_tier actorTier,objection_tag objectionTag,"+
    "scenario_tag scenarioTag,tactic_text tacticText,forbidden_use forbiddenUse,manual_rank manualRank,status,usage_scope "+
    "FROM sales_tactic_atoms WHERE tenant_key=? AND case_id=? ORDER BY tactic_id LIMIT 11").all(card.tenant_key,card.case_id);
  // Only opaque server-issued UUIDs may leave the library, including after a direct SQL edit.
  const opaque = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  if (!opaque.test(card.case_id) || rows.some(row=>!opaque.test(row.tacticId) ||
      row.status!==card.status || row.usage_scope!=='internal_tactic')) throw invalid();
  const content = validateContent({redactedSummary:card.redacted_summary,scenarioTags:JSON.parse(card.scenario_tags_json),
    atoms:rows.map(({tacticId,status,usage_scope,...atom})=>atom)},names);
  return {...content,atoms:content.atoms.map((atom,i)=>({...atom,tacticId:rows[i].tacticId}))};
}

export function reviewCase(db,{tenant,actor,now},caseId,action,body) {
  fields(body,action==='revoke'?['expectedVersion','reason']:['expectedVersion']);
  const card = existing(db,tenant,caseId,body.expectedVersion);
  const context = {};
  let reason = '';
  if (action==='approve') {
    if (card.status!=='draft' || !verifyCaseSources(db,tenant,caseId,context)) throw conflict();
    readContent(db,card,context.names);
    if (db.prepare("SELECT count(*) n FROM sales_case_cards WHERE tenant_key=? AND status='approved'").get(tenant).n>=100)
      throw new RequestError(409,'已审案例达到上限，请先下架旧案例',{code:'VERSION_CONFLICT'});
    db.prepare("UPDATE sales_case_cards SET status='approved',reviewer_id=?,approved_at=?,updated_at=?,version=version+1 "+
      "WHERE tenant_key=? AND case_id=?").run(actor,now,now,tenant,caseId);
  } else if (action==='revoke') {
    if (body.reason !== undefined) {
      verifyCaseSources(db,tenant,caseId,context);
      reason = safeText(body.reason,context.names ?? new Set(),200);
    }
    db.prepare("UPDATE sales_case_cards SET status='revoked',revoked_at=?,updated_at=?,version=version+1 "+
      "WHERE tenant_key=? AND case_id=?").run(now,now,tenant,caseId);
  } else throw invalid();
  return logChange(db,tenant,caseId,action,actor,reason,now);
}

export function listCases(db,tenant,offset) {
  const rows = db.prepare('SELECT * FROM sales_case_cards WHERE tenant_key=? ORDER BY updated_at DESC,case_id LIMIT 21 OFFSET ?')
    .all(tenant,offset);
  const items = rows.slice(0,20).map(card=>{
    const meta = {caseId:card.case_id,version:card.version,status:card.status,updatedAt:card.updated_at,staleReason:card.stale_reason};
    const context = {};
    if (!verifyCaseSources(db,tenant,card.case_id,context)) return meta;
    try { return {...meta,...readContent(db,card,context.names)}; }
    catch (error) { if (error instanceof RequestError) return meta; throw error; }
  });
  return {items,nextOffset:rows.length>20 ? offset+20 : null};
}

function markStale(db,tenant,caseId,readOnly) {
  if (readOnly) return false;
  try { return db.prepare(staleSql+'tenant_key=? AND case_id=?').run(tenant,caseId).changes>0; }
  catch (error) {
    // SQLITE_BUSY / LOCKED / READONLY（含扩展码）只推迟回写，失效案例仍排除。
    if (![5,6,8].includes(error.errcode & 255)) throw error;
    return false;
  }
}

// Recheck the exact approved revision and its live originals, including redaction after a name change.
export function tacticLinksCurrent(db,tenant,links) {
  const checked = new Map();
  for (const {caseId,tacticId,version} of links) {
    if (!checked.has(caseId)) {
      const card = getCase(db,tenant,caseId);
      const context = {};
      if (card?.status!=='approved' || !verifyCaseSources(db,tenant,caseId,context)) return false;
      try {
        const {atoms} = readContent(db,card,context.names);
        checked.set(caseId,{version:card.version,atoms});
      } catch (error) {
        if (error instanceof RequestError) return false;
        throw error;
      }
    }
    const current = checked.get(caseId);
    if (current.version!==version || !current.atoms.some(a=>a.tacticId===tacticId)) return false;
  }
  return true;
}

export function recallApprovedTactics(db,{sourceEnv,tenantKey,productId='',actorTier='',objectionTags=[],scenarioTags=[],
  limit=3,readOnly=false,withVersion=false,genericOnly=false,noObjection=false}={}) {
  if (!tacticLibraryEnabled(sourceEnv) || typeof tenantKey!=='string' || !tenantKey.trim()) return [];
  if (typeof productId!=='string' || typeof actorTier!=='string' ||
      [objectionTags,scenarioTags].some(tags=>!Array.isArray(tags) || tags.some(t=>typeof t!=='string' || !t.trim()))) return [];
  const size = Math.min(10,Math.max(1,Number.isFinite(limit)?Math.trunc(limit):3));
  const own = !db.isTransaction;
  let wrote = false;
  if (own) db.exec('BEGIN');
  try {
    const candidates = db.prepare("SELECT a.case_id,a.tactic_id,c.version FROM sales_tactic_atoms a "+
      "JOIN sales_case_cards c USING(tenant_key,case_id) WHERE a.tenant_key=$tenant AND c.status='approved' "+
      "AND a.status='approved' AND a.usage_scope='internal_tactic' AND a.product_id IN ('',$product) "+
      "AND a.actor_tier IN ('all',$tier) "+
      (genericOnly ? "AND a.objection_tag='' AND a.scenario_tag='' " : noObjection ? "AND a.objection_tag='' " : "")+
      "AND ($objections='[]' OR a.objection_tag IN (SELECT value FROM json_each($objections))) "+
      "AND ($scenarios='[]' OR a.scenario_tag IN (SELECT value FROM json_each($scenarios))) "+
      "ORDER BY (a.product_id=$product) DESC,(a.objection_tag IN (SELECT value FROM json_each($objections))) DESC,"+
      "a.manual_rank,a.tactic_id").all({tenant:tenantKey,product:productId,tier:actorTier,
        objections:JSON.stringify(objectionTags),scenarios:JSON.stringify(scenarioTags)});
    const checked = new Map(), result = [];
    for (const {case_id:caseId,tactic_id:tacticId,version} of candidates) {
      if (!checked.has(caseId)) {
        const context = {};
        checked.set(caseId,null);
        if (!verifyCaseSources(db,tenantKey,caseId,context)) {
          if (markStale(db,tenantKey,caseId,readOnly)) wrote = true;
        } else {
          try { checked.set(caseId,readContent(db,getCase(db,tenantKey,caseId),context.names)); }
          catch (error) { if (!(error instanceof RequestError)) throw error; }
        }
      }
      const content = checked.get(caseId);
      const atom = content?.atoms.find(a=>a.tacticId===tacticId);
      if (!atom) continue;
      const tags = [...new Set([...content.scenarioTags,atom.scenarioTag,atom.objectionTag].filter(Boolean))];
      result.push({...atom,caseId,...(withVersion && {version}),usage_scope:'internal_tactic',internalTactic:true,tags});
      if (result.length===size) break;
    }
    if (own) db.exec(wrote ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (error) {
    if (own && db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}
