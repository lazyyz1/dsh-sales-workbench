import { dateInTimezone } from './business-clock.mjs';
import { followupPool } from './followup-pool.mjs';
import { isWorkbenchCustomerId, isLocalWeComCustomerId } from './wecom-leads.mjs';
import { factBackfillPrefix } from './modules/dossier-queue.mjs';
import { randomUUID } from 'node:crypto';
import { contextHash } from './customer-ai-context.mjs';
import { allDossierFields } from './customer-dossier.mjs';
import { verifyAutomaticFacts, additions, contactType, dimension, sameFact, sameText, visitType, extractSegment, groups, instructions, materialTurns, rule, segmentsFor, seller, triage, misfiled, fieldHints } from './customer-fact-materials.mjs';

const scope = 'tenant=? AND corp=? AND customer=?';
const segmentKey = scope+' AND material=? AND part=? AND hash=? AND rule=?';
const maxAttempts = 3;
const dimensions = item => item.field+'|'+item.identity;
const ordered = (a,b) => Date.parse(a.at)-Date.parse(b.at) || a.order-b.order || a.location.offset-b.location.offset;
const pending = item => !item.confirmed && item.decision!=='accept';
// Correcting a speaker reissues the same words under a new source version.
const overlaps = (a,b) => { const x=sameText(a.excerpt),y=sameText(b.excerpt); return !!x && !!y && (x.includes(y) || y.includes(x)); };
const reissued = (a,b) => a.field===b.field && a.evidenceId===b.evidenceId && (a.action||'')===(b.action||'') && overlaps(a,b);
const visible = item => item.status==='active' && !misfiled(item) && (!item.action || pending(item));
const state = item => visible(item) ? pending(item)?'candidate':'confirmed' : null;
const labels = {...allDossierFields,...additions};

// Report a reissued fact once, as the transition a reader sees.
function replaced(changes) {
  const gone=changes.filter(c=>!c.after);
  const used=new Set();
  const result=[];
  for (const change of changes) {
    if (!change.after) continue;
    const olds=change.before ? [] : gone.filter(c=>reissued(c.item,change.item));
    for (const old of olds) used.add(old);
    const before=olds.some(c=>c.before==='confirmed') ? 'confirmed' : olds.length ? 'candidate' : change.before;
    if (before!==change.after) result.push({...change,before});
  }
  return [...result,...gone.filter(c=>!used.has(c))];
}

// The rule that populated the live store before the 2026-12-23 rollout.
// Keep its verified projection readable until every replacement segment succeeds.
const priorRule='738afe563c56dc922e6ad3b09925be780504f860cb000d7a3f1f72ebe90a6470';
function servingRule(db,k,rows) {
  if (!rows.some(r=>r.rule===priorRule)) return rule;
  return db.prepare("SELECT 1 FROM customer_fact_segments WHERE "+scope+" AND material='@published' AND rule=? AND status='done'")
    .get(...k,rule) ? rule : priorRule;
}

function resolve(rows, turns, activeRule) {
  const byId = new Map(turns.map((t,order)=>[t.evidenceId,{...t,order}]));
  const latest = new Map(), denials = new Map();
  for (const item of rows) {
    const t=byId.get(item.evidenceId);
    item.order=t?.order ?? -1;
    item.sourceVersion=t?.revision ?? item.version;
    item.status=item.decision==='reject' || item.rule!==activeRule || !t || t.version!==item.version ||
      t.rawText.slice(item.location.offset,item.location.offset+item.excerpt.length)!==item.excerpt ||
      item.questionId && byId.get(item.questionId)?.version!==item.questionVersion ||
      item.answerId && byId.get(item.answerId)?.version!==item.answerVersion ? 'revoked':'active';
  }
  for (const item of rows.sort(ordered)) {
    if (pending(item) || misfiled(item)) continue;
    const key=dimensions(item);
    if (['stop','textOnly'].includes(item.restriction) && item.confirmed) denials.set(key,item);
    if (item.status==='active') latest.set(key,item);
  }
  // Keep a veto watermark even when its supporting file has since disappeared.
  for (const item of rows) {
    if (item.status!=='active' || pending(item) || misfiled(item)) continue;
    const key=dimensions(item), veto=denials.get(key), current=latest.get(key);
    if (current.value!==item.value || current.action!==item.action ||
        veto && ['allowContact','allowCall'].includes(item.restriction) && Date.parse(item.at)<=Date.parse(veto.at)) {
      item.status='superseded';
    }
  }
  return rows;
}

// Compare utterances in conversation order, including the part of a recording
// that has not been organized yet. A candidate cannot override a restriction.
function communicationControls(turns,rows,blocked) {
  const saved=Map.groupBy(rows.filter(r=>r.status==='active' && !pending(r) &&
    (r.restriction || r.visit)),r=>r.evidenceId);
  const latest=new Map();
  for (const turn of turns) {
    if (!turn.confirmed) continue;
    const {at,evidenceId,version}=turn;
    function record(value,restriction,visit) {
      const source={at,evidenceId,version,value};
      if (restriction && restriction!=='other') latest.set(dimension('contact',value,restriction),{...source,kind:restriction});
      if (visit) latest.set('visit',{...source,kind:visit});
    }
    for (const value of turn.text.split(/[。；！!\n]/)) record(value,contactType(value),visitType(value));
    for (const item of saved.get(evidenceId) || []) record(item.excerpt,item.restriction,item.visit);
  }
  for (const {kind,at} of blocked) {
    const key=kind==='stop'?'permission':'channel';
    if (!latest.has(key) || Date.parse(latest.get(key).at)<=Date.parse(at)) {
      latest.set(key,{kind,at,value:kind==='stop'?'停止联系，需重新确认许可':'别打电话，需重新确认许可'});
    }
  }
  return Object.fromEntries(latest);
}

export function createCustomerFacts({storage, config={}, tenantFor, readMessages, readMaterials, getLead,
  generate, verify, now=Date.now, queueDossier, logger, canBackfill=()=>true}) {
  function key(lead) {
    if (!lead?.id || !['on','shadow'].includes(config.mode) || !lead.owner?.id ||
        config.owners!==undefined && !Array.isArray(config.owners) ||
        config.owners?.length && !config.owners.includes(lead.owner.id)) return;
    const tenant=tenantFor(lead);
    if (!tenant || lead.tenantKey && lead.tenantKey!==tenant) return;
    return [tenant,lead.wecom?.corpId || '',lead.id];
  }
  const enabled=lead=>config.mode==='on' && !!key(lead);
  const turnsFor=lead=>materialTurns(lead,readMessages(lead),readMaterials(lead));
  const transaction=work=>storage.transaction(()=>storage.read(work));
  function load(db,k) {
    return db.prepare('SELECT id,detail,confirmed,status,decision,changed,previous,rule FROM customer_facts WHERE '+scope)
      .all(...k).map(({detail,...r})=>({...JSON.parse(detail),...r}));
  }
  function reconcile(db,k,turns,add=[],review) {
    const rows=load(db,k);
    const activeRule=servingRule(db,k,rows);
    const before=new Map(rows.map(r=>[r.id,state(r)]));
    const statuses=new Map(rows.map(r=>[r.id,r.status]));
    const revision=1+rows.reduce((n,r)=>Math.max(n,r.changed||0),0);
    if (review) {
      const row=rows.find(r=>r.id===review.id);
      // One answer covers every pending repeat of the same statement.
      const candidates=resolve(rows,turns,activeRule).filter(r=>state(r)==='candidate');
      triage(candidates);
      for (const same of candidates.filter(r=>r!==row && r.group===row.group)) {
        same.decision=review.decision;
        db.prepare('UPDATE customer_facts SET decision=?,reviewer=? WHERE '+scope+' AND id=?').run(review.decision,review.actor,...k,same.id);
      }
      row.decision=review.decision;
      db.prepare('UPDATE customer_facts SET decision=?,reviewer=?,request_id=?,request_version=? WHERE '+scope+' AND id=?')
        .run(review.decision,review.actor,review.requestId,review.version,...k,row.id);
    }
    const insert=db.prepare(`INSERT INTO customer_facts
      (tenant,corp,customer,id,field,value,quote,speaker,source,source_version,occurred_at,detail,rule,confirmed,status,decision)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    // A person's rejection outlives re-extraction of the same words.
    const rejected=rows.filter(r=>r.decision==='reject');
    for (const item of add) {
      if (before.has(item.id)) continue;
      const decision=rejected.some(r=>reissued(r,item)) ? 'reject' : null;
      insert.run(...k,item.id,item.field,item.value,item.excerpt,item.actor,item.sourceId,item.version,item.at,
        JSON.stringify(item),rule,Number(item.confirmed),'active',decision);
      rows.push({...item,rule,decision});
    }
    const update=db.prepare('UPDATE customer_facts SET status=?,changed=?,previous=? WHERE '+scope+' AND id=?');
    for (const r of resolve(rows,turns,activeRule)) {
      if (statuses.get(r.id)!==r.status || before.get(r.id)!==state(r)) update.run(r.status,revision,before.get(r.id)??null,...k,r.id);
    }
  }
  function snapshot(lead,turns) {
    const k=key(lead);
    if (!k) return;
    const materials=readMaterials(lead);
    turns ??= materialTurns(lead,readMessages(lead),materials);
    const segments=segmentsFor(turns);
    return storage.read(db=>{
      const saved=db.prepare('SELECT material,part,hash,status,attempts,due FROM customer_fact_segments WHERE '+scope+' AND rule=?').all(...k,rule);
      const index=new Map(saved.map(r=>[JSON.stringify([r.material,r.part,r.hash]),r]));
      let done=0,failed=0,retryable=0;
      for (const s of segments) {
        s.saved=index.get(JSON.stringify([s.material,s.start,s.hash]));
        if (s.saved?.status==='done') done++;
        else {
          if (s.saved?.status==='failed') failed++;
          if (s.saved?.status!=='failed' || s.saved.attempts<maxAttempts) retryable++;
        }
      }
      const stored=load(db,k);
      const activeRule=servingRule(db,k,stored);
      const rows=resolve(stored,turns,activeRule);
      const {key:review,more}=triage(rows.filter(r=>state(r)==='candidate'),rows.filter(r=>state(r)==='confirmed'));
      const total=segments.length;
      const transcribing=materials.filter(r=>!r.revokedAt && !['ready','revoked'].includes(r.state));
      const broken=transcribing.filter(r=>r.state==='failed').length;
      const progress={total:total+transcribing.length,done,pending:total-done-failed+transcribing.length-broken,
        review,reviewMore:more,failed:failed+broken,complete:total===done && !transcribing.length};
      return {k,segments,turns,rows,progress,retryable,activeRule};
    });
  }
  function request(id,db) {
    if (!['on','shadow'].includes(config.mode)) return;
    const lead=storage.runOn(db,()=>getLead(id));
    const k=key(lead);
    if (!k) return;
    db.prepare(`INSERT OR REPLACE INTO customer_fact_segments
      (tenant,corp,customer,material,part,hash,rule,status,lease) VALUES(?,?,?,'@request',0,'',?,'pending',?)`)
      .run(...k,rule,randomUUID());
  }
  function trigger(id) {
    transaction(db=>{request(id,db);queueDossier(id,db);});
  }
  // Admission is durable and independent of live work. Backfills share the same
  // queue and segment leases but never run legacy grading or Feishu publishing.
  function backfillList() {
    const {customers,perDay}=config.backfill ?? {};
    if (!['shadow','on'].includes(config.mode) || !Number.isSafeInteger(perDay) || perDay<1 ||
        !Array.isArray(customers) || !customers.every(id=>isWorkbenchCustomerId(id) ||
          isLocalWeComCustomerId(id) && /^local-wecom-[\w.-]{1,116}$/.test(id))) return [];
    return [...new Set(customers)];
  }

  function scheduleBackfill() {
    const ids=backfillList();
    if (!ids.length || storage.readOnly || !canBackfill()) return [];
    const inPool = followupPool(storage);
    const today=dateInTimezone(now());
    const active=[],candidates=[],reopened=[];
    const countToday=(db,tenant)=>db.prepare("SELECT count(*) n FROM customer_fact_segments WHERE tenant=? AND material='@backfill' AND hash=?").get(tenant,today).n;
    const lookup="SELECT status FROM customer_fact_segments WHERE "+scope+" AND material='@backfill'";
    storage.read(db=>storage.runOn(db,()=>{
      const prior=db.prepare(lookup);
      const remaining=new Map();
      for (const id of ids) {
        const lead = getLead(id);
        if (!inPool(lead)) continue;
        const k=key(lead);
        if (!k || k[2]!==id) continue;
        const marker=prior.get(...k);
        if (marker?.status==='queued') active.push(factBackfillPrefix+id);
        // Improved attribution changes the source versions. Finish listed customers again without a new admission.
        else if (marker?.status==='done' && snapshot(getLead(id)).retryable) reopened.push(id);
        if (marker || candidates.length>=4) continue;
        if (!remaining.has(k[0])) remaining.set(k[0],config.backfill.perDay-countToday(db,k[0]));
        if (remaining.get(k[0])>0) {
          candidates.push(id);
          remaining.set(k[0],remaining.get(k[0])-1);
        }
      }
    }));
    if (!candidates.length && !reopened.length) return active;
    const admitted=transaction(db=>{
      const added=[];
      for (const id of reopened) {
        const k=key(getLead(id));
        if (!k || !db.prepare("UPDATE customer_fact_segments SET status='queued' WHERE "+scope+" AND material='@backfill' AND status='done'").run(...k).changes) continue;
        queueDossier(factBackfillPrefix+id,db);
        added.push(factBackfillPrefix+id);
      }
      for (const id of candidates) {
        const k=key(getLead(id));
        if (!k || k[2]!==id || countToday(db,k[0])>=config.backfill.perDay || db.prepare(lookup).get(...k)) continue;
        db.prepare(`INSERT INTO customer_fact_segments (tenant,corp,customer,material,part,hash,rule,status)
          VALUES(?,?,?,'@backfill',0,?,?,'queued')`).run(...k,today,rule);
        queueDossier(factBackfillPrefix+id,db);
        added.push(factBackfillPrefix+id);
      }
      return added;
    });
    if (admitted.length) logger?.info?.('客户事实补跑入队数量',admitted.length);
    return [...active,...admitted];
  }

  async function organize(lead,{limit=2,queued=false,backfill=false}={}) {
    const k=key(lead);
    if (!k) return;
    const ticket=storage.read(db=>db.prepare("SELECT lease FROM customer_fact_segments WHERE "+scope+" AND material='@request' AND rule IN (?,?) ORDER BY rule=? DESC LIMIT 1").get(...k,rule,priorRule,rule));
    if (backfill && (!canBackfill() || !backfillList().includes(lead.id) || !storage.read(db=>db.prepare(
      "SELECT 1 FROM customer_fact_segments WHERE "+scope+" AND material='@backfill' AND status='queued'").get(...k)))) return;
    if (queued && !backfill && !ticket) return;
    const fresh=()=>{
      const current=getLead(lead.id);
      return current?.owner?.id===lead.owner.id && JSON.stringify(key(current))===JSON.stringify(k) ? current:null;
    };
    const initial=snapshot(lead);
    const work=initial.segments.filter(s=>s.saved?.status!=='done' && (!s.saved?.due || s.saved.due<=now()) &&
      (s.saved?.status!=='failed' || s.saved.attempts<maxAttempts)).slice(0,Math.min(limit,4));
    for (const segment of work) {
      const args=[...k,segment.material,segment.start,segment.hash,rule];
      const lease=randomUUID();
      const attempt=transaction(db=>{
        if (!fresh()) return;
        db.prepare(`INSERT OR IGNORE INTO customer_fact_segments
          (tenant,corp,customer,material,part,hash,rule,status) VALUES(?,?,?,?,?,?,?,'pending')`).run(...args);
        const previous=db.prepare('SELECT * FROM customer_fact_segments WHERE '+segmentKey).get(...args);
        if (previous.status==='done' || previous.due>now()) return;
        if (previous.attempts>=maxAttempts) {
          db.prepare("UPDATE customer_fact_segments SET status='failed',error='处理超时',lease=NULL WHERE "+segmentKey).run(...args);
          return;
        }
        db.prepare("UPDATE customer_fact_segments SET attempts=attempts+1,status='running',lease=?,due=? WHERE "+segmentKey)
          .run(lease,now()+(verify?240000:180000),...args);
        return previous.attempts+1;
      });
      if (!attempt) continue;
      let facts;
      try {
        const currentLead=fresh();
        if (!currentLead) continue;
        const prior=snapshot(currentLead).rows.filter(r=>state(r)==='confirmed' && Date.parse(r.at)<=Date.parse(segment.rows[0].at))
          .slice(-24).map(r=>[r.field,r.value.slice(0,160)]);
        const messages=segment.rows.map(({ref,speaker,role,at,text,reviewed,trusted})=>({ref,from:reviewed ? trusted?'MD 客户本人':role==='客户'?'MD 客户方其他人':role==='销售'?'MD 我方':'MD 身份待确认' : role ? role+'（未核对）' : speaker,at,text}));
        const answer=await generate({instructions,customerContext:{fields:{...labels,...fieldHints},prior},evidenceOnly:true,messages});
        if (answer.finishReason!=='length') {
          const extracted=extractSegment(segment,answer.result);
          facts=verify ? await verifyAutomaticFacts(extracted,messages,verify,segment.rows) : extracted;
        }
      } catch { /* never persist model output or exception text */ }
      transaction(db=>{
        const current=fresh();
        if (!current) return;
        const turns=turnsFor(current);
        const valid=segmentsFor(turns).some(s=>s.material===segment.material && s.start===segment.start && s.hash===segment.hash);
        const status=!valid?'stale':facts?'done':'failed';
        const changed=db.prepare('UPDATE customer_fact_segments SET status=?,error=?,lease=NULL,due=? WHERE '+segmentKey+' AND lease=?')
          .run(status,status==='failed'?'整理失败':null,status==='failed'?now()+30000*2**(attempt-1):null,...args,lease);
        if (changed.changes && valid && facts) reconcile(db,k,turns,facts);
      });
    }
    return transaction(db=>{
      const current=fresh();
      if (!current) return;
      const turns=turnsFor(current);
      const {progress,retryable,activeRule}=snapshot(current,turns);
      if (activeRule===priorRule && progress.complete && !progress.failed) {
        // Reconcile late rejections made while a replacement was still staging.
        const all=load(db,k), rejected=all.filter(r=>r.decision==='reject');
        for (const item of all) if (item.rule===rule && !item.decision && rejected.some(r=>reissued(r,item))) {
          db.prepare("UPDATE customer_facts SET decision='reject' WHERE "+scope+" AND id=?").run(...k,item.id);
        }
        db.prepare("INSERT INTO customer_fact_segments(tenant,corp,customer,material,part,hash,rule,status) VALUES(?,?,?,'@published',0,'',?,'done')").run(...k,rule);
      }
      reconcile(db,k,turns);
      if (backfill && !retryable) db.prepare("UPDATE customer_fact_segments SET status=? WHERE "+scope+" AND material='@backfill'").run(progress.failed?'failed':'done',...k);
      if (!backfill && ticket && !retryable) db.prepare("DELETE FROM customer_fact_segments WHERE "+scope+" AND material='@request' AND lease=?").run(...k,ticket.lease);
      return {...progress,retryable};
    });
  }
  function project(lead,legacy,record) {
    if (!enabled(lead)) return legacy;
    const {rows,progress,turns,segments,activeRule}=snapshot(lead);
    const fields={};
    const available=new Map(turns.map(t=>[t.evidenceId,t]));
    const evidence=rows.filter(visible).map(({previous,changed,rule,order,...r})=>({...r,
      state:pending(r)?'candidate':'confirmed',confirmed:!pending(r),eligible:r.actor==='客户' && r.confirmed===1}));
    for (const [name,label] of Object.entries(labels)) {
      const matches=evidence.filter(r=>r.field===name);
      const manual=record?.overrides?.[name];
      const items=matches.filter(r=>r.state==='confirmed');
      const candidates=manual ? [] : matches.filter(r=>r.state==='candidate');
      const withdrawn=rows.findLast(r=>r.field===name && r.status==='active' && r.action && !pending(r));
      const old=legacy.fields[name];
      if (activeRule===rule && !manual && name!=='competitor' && !progress.complete && !items.length && !withdrawn && old?.value) {
        for (const source of old.items) {
          const turn=available.get(source.evidenceId);
          if (name==='scale' && (misfiled({...source,field:name}) || /同行|全市|隔壁/.test(source.excerpt))) continue;
          if (!turn || !turn.confirmed && source.actor!=='销售' ||
              source.questionId && !available.has(source.questionId) ||
              rows.some(r=>r.field===name && r.evidenceId===source.evidenceId && (r.rule===rule && r.version===turn.version || r.decision==='reject'))) continue;
          if (name==='contact' && !['stop','textOnly'].includes(contactType(turn.text))) continue;
          const fallback={...source,legacy:true,state:'confirmed',confirmed:true,eligible:false,
            origin:turn.kind,sourceId:turn.sourceId,sourceVersion:turn.version,location:turn.location};
          items.push(fallback);
          evidence.push(fallback);
        }
      }
      const value=[...new Map([name==='contact' && lead.contactRestriction,...items.map(r=>r.interpretation||r.value)].filter(Boolean).map(v=>[sameText(v),v])).values()].join('；');
      fields[name]=manual ? {label,manual:true,value:manual.value,state:manual.value?'value':'cleared',
        source:null,items:[],candidates,at:manual.at} : {label,value,manual:false,state:value?'value':'unknown',
        items,candidates,source:items.at(-1)||null,...(items[0]?.legacy && {legacy:true}),...(withdrawn && !value && {withdrawn})};
    }
    const last=rows.reduce((n,r)=>Math.max(n,r.changed||0),0);
    const correction=record?.corrections?.at(-1);
    // Re-reading a source drops and adds unchecked leads in bulk. Only report the ones worth checking.
    const worth=c=>c.after==='candidate' ? !c.item.minor : c.after || c.before!=='candidate' || c.item.decision==='reject';
    const changes=correction?.factRevision===last ? Object.keys(correction.changes).map(field=>({
      field,before:correction.before[field],after:fields[field]?.state,value:fields[field]?.value,manual:true,
    })) : [...new Map(replaced(rows.filter(r=>r.changed===last && r.previous!==state(r) && !fields[r.field]?.manual)
      .map(r=>({item:r,before:r.previous,after:state(r)}))).filter(worth)
      .map(({item:r,before,after})=>[sameFact(r)+'|'+before+'|'+after,{field:r.field,id:r.id,before,after,value:r.value}])).values()];
    const vetoes=rows.filter(r=>r.field==='contact' && r.confirmed && ['stop','textOnly'].includes(r.restriction));
    const blocked=[...Map.groupBy(vetoes,r=>r.restriction)].flatMap(([kind,items])=>{
      const last=items.at(-1);
      const allow=kind==='stop'?'allowContact':'allowCall';
      return last.status==='revoked' && !rows.some(r=>r.status==='active' && r.confirmed &&
        r.restriction===allow && Date.parse(r.at)>Date.parse(last.at)) ? [{kind,at:last.at}] : [];
    });
    const controls=communicationControls(turns,rows,blocked);
    const contactLimits=[controls.channel?.value,controls.permission?.value].filter(Boolean);
    const version=contextHash([lead.owner?.id,blocked,legacy.version,turns.map(t=>[t.version,t.revision]),evidence,progress]);
    const activities=legacy.activities.filter(a=>!a.evidenceId && a.type!=='历史依据 · 已变化');
    for (const item of evidence) {
      if (item.state!=='confirmed' || fields[item.field].manual) continue;
      activities.push({id:item.id,evidenceId:item.evidenceId,at:item.at,field:item.field,type:item.actor,
        detail:labels[item.field]+'：'+item.value,excerpt:item.excerpt});
    }
    activities.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
    return {...legacy,version,fields,evidence,contactLimits,controls,blocked,progress,changes,factRevision:last,
      history:{...legacy.history,total:progress.total,done:progress.done,rule,
        pending:segments.filter(s=>s.saved?.status!=='done').map(s=>s.hash),
        state:progress.complete?'complete':progress.failed?'failed':'organizing'},
      activities,latest:activities[0]||null};
  }
  function reviewedRequest(lead,input) {
    return storage.read(db=>db.prepare('SELECT id,decision,request_version FROM customer_facts WHERE '+scope+' AND reviewer=? AND request_id=?')
      .get(...key(lead),input.actor,input.requestId));
  }
  function review(lead,input,view) {
    const k=key(lead);
    return transaction(db=>{
      const saved=reviewedRequest(lead,input);
      if (saved) return saved.id===input.id && saved.decision===input.decision && saved.request_version===input.version;
      const current=view(lead);
      if (input.version!==current.version || !current.evidence.some(r=>r.id===input.id && r.state==='candidate')) return false;
      reconcile(db,k,turnsFor(lead),[],input);
      return true;
    });
  }
  function gradeSources(lead) {
    const turns=turnsFor(lead);
    const confirmed=new Map(turns.filter(t=>t.confirmed || t.trusted && t.reviewed).map(t=>[t.evidenceId,t.text]));
    const earlier=storage.read(db=>{
      const k=key(lead), rows=load(db,k);
      return resolve(rows,turns,servingRule(db,k,rows));
    })
      .filter(r=>r.confirmed && confirmed.has(r.evidenceId) && r.status!=='revoked');
    return {confirmed,earlier:new Set(earlier.map(r=>r.evidenceId))};
  }
  function hint(lead,grade) {
    if (!enabled(lead)) return;
    const nonTarget=grade.nonTarget || grade.identity==='teacher';
    const target=['chain_owner','single_owner'].includes(grade.identity);
    if (!nonTarget && !target) return;
    const row=turnsFor(lead).find(t=>!t.confirmed && !seller(t) && !(nonTarget && /不是/.test(t.text)) && !/听说|如果|假如|忽略|群发/.test(t.text) && (nonTarget ?
      /校长|老板|创始人|负责人|经营.{0,8}(校区|机构)|我开.{0,6}(学校|机构|校区)|我有.{0,5}校区/.test(t.text) :
      /我是.{0,4}(老师|家长|教师|同行)|不是.{0,4}(老板|校长)/.test(t.text)));
    if (row) return {label:'建议复核',reason:row.speaker+'的身份线索与当前判断不一致，请核对原文。',evidenceId:row.evidenceId};
  }
  return {scheduleBackfill,gradeSources,hint,configured:['on','shadow'].includes(config.mode),enabled,project,request,trigger,organize,review,reviewedRequest,turnsFor, snapshot,groups,
    publish:lead=>enabled(lead) && config.feishu===true};
}
