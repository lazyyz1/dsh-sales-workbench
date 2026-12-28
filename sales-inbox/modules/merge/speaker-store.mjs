import { autoResumeDisposition } from '../disposition/index.mjs';
import { installTacticSourceTriggers } from '../tactics/schema.mjs';
import { installPlaybookSourceTriggers } from '../playbook/source-triggers.mjs';
import { installSourceTriggers } from '../private-review/schema.mjs';
import { assessCall } from '../../markdown-calls.mjs';
import { recordArchiveChange } from '../../followup-submissions.mjs';
import { randomUUID } from 'node:crypto';
import { invalid, missing } from '../mobile-api/shared.mjs';
import { applyDecisions, audioSource, changed, digest, externalTranscript, parseMarkdown, suggestPeople } from './speaker-analysis.mjs';

// File originals and immutable confirmation revisions are separate from real calls.
export function setupSpeakerStore(db) {
  db.exec("CREATE TABLE IF NOT EXISTS transcript_materials ("+
    "tenant TEXT NOT NULL,corp TEXT NOT NULL,customer TEXT NOT NULL,id TEXT PRIMARY KEY,"+
    "hash TEXT NOT NULL,raw TEXT NOT NULL,occurred_at TEXT NOT NULL,created_at TEXT NOT NULL,actor TEXT NOT NULL,"+
    "UNIQUE (tenant,corp,customer,hash));"+
    "CREATE TABLE IF NOT EXISTS speaker_reviews ("+
    "tenant TEXT NOT NULL,corp TEXT NOT NULL,customer TEXT NOT NULL,id TEXT NOT NULL,version INTEGER NOT NULL,"+
    "actor TEXT NOT NULL,at TEXT NOT NULL,body TEXT NOT NULL, PRIMARY KEY(tenant,corp,customer,id,version))");
  installSourceTriggers(db,'speaker');
  installTacticSourceTriggers(db,'speaker');
  installPlaybookSourceTriggers(db, 'speaker');
}
const keys = scope=>[scope.tenantId,scope.corpId,scope.customerId];
const present = db=>db.prepare("SELECT 1 FROM sqlite_schema WHERE name='transcript_materials'").get();
export function materialRows(db,scope,meta=false) {
  if(!scope.tenantId||!scope.corpId||!present(db))return [];
  const query="SELECT m.id,m.occurred_at occurredAt,m.created_at uploadedAt,m.actor uploadedBy,r.version transcriptVersion"+
    (meta?",(r.body->>'$.callFingerprint' IS NOT NULL) AS qualified":',r.body')+" FROM transcript_materials m JOIN speaker_reviews r ON r.id=m.id AND r.tenant=m.tenant "+
    "AND r.corp=m.corp AND r.customer=m.customer WHERE m.tenant=? AND m.corp=? AND m.customer=? "+
    "AND r.version=(SELECT max(version) FROM speaker_reviews WHERE id=m.id AND tenant=m.tenant AND corp=m.corp AND customer=m.customer) "+
    "ORDER BY m.occurred_at DESC";
  return db.prepare(query).all(...keys(scope)).map(({body,...row})=>({
    ...row,customerId:scope.customerId,callId:row.id,kind:'markdown',state:'ready',
    ...(meta?{recordingId:row.id,phoneTranscript:!!row.qualified}:{transcript:externalTranscript(JSON.parse(body).lines,true)})
  }));
}
export function reviewVersion(db,scope,id,version) {
  if(!present(db))return null;
  const row=db.prepare('SELECT body FROM speaker_reviews WHERE tenant=? AND corp=? AND customer=? AND id=? AND version=?')
    .get(...keys(scope),id,version);
  return row ? JSON.parse(row.body) : null;
}

function loadSource(db,scope,input) {
  const {recordingId:id,markdown}=input;
  if(markdown!==undefined) {
    if(id!==undefined)throw invalid();
    const source=parseMarkdown(markdown);
    const hash=digest(markdown.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim());
    const previous=db.prepare('SELECT id FROM transcript_materials WHERE tenant=? AND corp=? AND customer=? AND hash=?').get(...keys(scope),hash);
    if(previous) return {...loadSource(db,scope,{recordingId:previous.id}),duplicate:true};
    return {source,hash,version:0,document:true};
  }
  if(typeof id!=='string'||!/^[\w-]{1,128}$/.test(id))throw invalid();
  if(id.startsWith('md-')) {
    const doc=materialRows(db,scope,true).find(row=>row.id===id);
    if(!doc)throw missing();
    return {id,source:reviewVersion(db,scope,id,doc.transcriptVersion),version:doc.transcriptVersion,document:true};
  }
  const record=db.prepare('SELECT body FROM phone_recordings WHERE tenant=? AND customer_id=? AND recording_id=?')
    .get(scope.tenantId,scope.customerId,id);
  const rec=record && JSON.parse(record.body);
  if(!rec || rec.revokedAt || rec.state!=='ready' || rec.id!==id || rec.customerId!==scope.customerId)throw missing();
  const version=rec.transcriptVersion;
  const prior=reviewVersion(db,scope,id,version);
  return {id,source:prior || audioSource(rec),document:false,version,rec,reviewed:!!prior};
}

function contactPeople(db,scope,lead) {
  const results=new Map();
  for(const {body} of db.prepare('SELECT s.body FROM speaker_reviews s WHERE s.tenant=? AND s.corp=? AND s.customer=? '+
    "AND (s.id LIKE 'md-%' OR EXISTS (SELECT 1 FROM phone_recordings p WHERE p.recording_id=s.id AND p.tenant=s.tenant "+
    "AND p.customer_id=s.customer AND p.body->>'$.revokedAt' IS NULL AND p.body->>'$.transcriptVersion'=s.version)) "+
    'AND NOT EXISTS(SELECT 1 FROM speaker_reviews r WHERE r.tenant=s.tenant AND r.corp=s.corp AND r.customer=s.customer AND r.id=s.id AND r.version>s.version) '+
    'ORDER BY s.rowid DESC LIMIT 8').iterate(...keys(scope))) {
    for(const {name,side,job,scene} of JSON.parse(body).lines) if(scene==='客户沟通'&&side!=='待确认'&&!results.has(name))results.set(name,{name,side,job});
  }
  if(lead.name)results.set(lead.name,{name:lead.name,side:'客户方'});
  if(lead.owner?.name)results.set(lead.owner.name,{name:lead.owner.name,side:'我方'});
  return [...results.values()].slice(-30);
}

// Only keep the small classification, keyed by the exact scoped preview. No text.
const previews=new Map();
function rememberCall(token,result) {
  const a=result?.callAssessment;
  const assessment=a && Array.isArray(a.turns) ? {
    scene:a.scene==='phone'?'phone':'other',confidence:a.confidence==='high'?'high':'low',
    turns:a.turns.filter(Number.isSafeInteger).slice(0,12)
  } : null;
  if (previews.size>=512) previews.delete(previews.keys().next().value);
  previews.set(token,assessment);
  return assessment;
}
export async function speakerReview({sourceEnv,db,scope,input,actor,enqueuePrivateReview,bindingId,authorize,storage,analyze,now,commitAudio,link,queue}) {
  const lead=authorize();
  const material=loadSource(db,scope,input);
  const {id,hash,version,document,source,rec,reviewed,duplicate}=material;
  const token=digest(JSON.stringify([scope,actor,lead.owner?.id,id,hash,version,source.lines.length]));
  if(input.action==='preview'){
    const contacts = contactPeople(db,scope,lead);
    let result;
    const confirmed=!!(reviewed||document && id);
    if((!confirmed || document && source.callAssessment===null) && analyze) {
      try { result=await analyze(source,lead,contacts); }
      catch { /* keep original turns and allow review offline */ }
    }
    authorize();
    if (id && loadSource(db,scope,input).version!==version)throw changed();
    const proposal = confirmed?{lines:source.lines,mode:'confirmed'}:suggestPeople(source,lead,result);
    const call=document && (id && source.callAssessment!==null ? source.callAssessment : rememberCall(token,result));
    return {...proposal,contacts,...(document && {possibleCall:call?.scene==='phone' && call.confidence==='high'}),recordingId:id,token,version,document,duplicate:!!duplicate,
      title:source.title,occurredAt:source.occurredAt};
  }
  if(input.action!=='confirm'||token!==input.token||version!==input.version)throw changed();
  if(!document && input.position)throw invalid();
  const lines=applyDecisions(source,input.choices,input.indices);
  const occurredAt=!id?input.occurredAt:source.occurredAt;
  if(!id && (typeof occurredAt!=='string'||!Number.isFinite(Date.parse(occurredAt))||
      !/(Z|[+-]\d\d:\d\d)$/.test(occurredAt)||Date.parse(occurredAt)>now()+120000))throw invalid();
  // A restart or load-balanced request may lose the preview. Recheck the same
  // source, never infer eligibility from editable choices or a client flag.
  let assessment=document && id ? source.callAssessment : null;
  if (document && (!id || assessment===null)) {
    if (!previews.has(token) && analyze) {
      try { rememberCall(token,await analyze(source,lead,contactPeople(db,scope,lead))); } catch { /* archive only */ }
    }
    assessment=previews.get(token) ?? null;
  }
  return storage.transaction(()=>{
    authorize();
    const fresh=loadSource(db,scope,input);
    if(fresh.id!==id||fresh.version!==version)throw changed();
    const recordingId=id||'md-'+randomUUID(), stamp=new Date(now()).toISOString();
    if (!id) db.prepare('INSERT INTO transcript_materials VALUES(?,?,?,?,?,?,?,?,?)')
      .run(...keys(scope),recordingId,hash,input.markdown,new Date(occurredAt).toISOString(),stamp,actor);
    const body = {title:source.title,occurredAt:new Date(occurredAt).toISOString(),lines};
    if (document) {
      body.callAssessment=assessment;
      body.callFingerprint=assessCall(lines,body.callAssessment);
      body.workMemberId=id ? source.workMemberId : lead.wecom?.memberId;
    }
    db.prepare('INSERT INTO speaker_reviews VALUES(?,?,?,?,?,?,?,?)')
      .run(...keys(scope),recordingId,version+1,actor,stamp,JSON.stringify(body));
    if(document) recordArchiveChange(storage, scope.customerId, 'markdown', recordingId, stamp, { revision:version+1 });
    if(!document)commitAudio(db,rec,version+1,externalTranscript(lines,false),actor);
    if(input.position)link(input.position,recordingId);
    if(document||input.position)queue(scope.customerId,db);
    if (document && !id) autoResumeDisposition(db, { sourceEnv, tenantKey:scope.tenantId, corpId:scope.corpId,
      customerId:scope.customerId, actorId:actor, reason:'new_markdown', at:Date.parse(stamp) });
    enqueuePrivateReview?.(db,{ kind:document?'markdown':'recording',sourceId:recordingId,
      customerId:scope.customerId,ownerId:actor,bindingId });
    return {recordingId,version:version+1,document,turns:lines.length,...(document && {phoneTranscript:!!body.callFingerprint})};
  });
}
