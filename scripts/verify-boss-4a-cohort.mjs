// Offline only. Never initialize a workbench, run a consumer or load host settings.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { DatabaseSync, constants as sqlite } from 'node:sqlite';
import { isDeepStrictEqual as equal, parseArgs } from 'node:util';
import { createWorkbench } from '../sales-inbox/store/index.mjs';
import { createPeople } from '../sales-inbox/people.mjs';
import { createSalesPolicy } from '../sales-inbox/sales-access-policy.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { createMobileCustomersRoutes } from '../sales-inbox/modules/mobile-api/customers-routes.mjs';
import { collectMyCohort, collectSalesCohort, lastCompletedDate } from '../sales-inbox/platform/sales-cohort.mjs';
import { collectSalesBoardV2Signals } from '../sales-inbox/platform/boss-board-v2-signals.mjs';
import { summaryDepartment } from '../sales-inbox/platform/board-summary.mjs';
import { summaryDepartment as gatewaySummary } from '../boss-board/summary.mjs';
import { bossCohortEnabled, parseSinceMs } from '../sales-inbox/modules/merge/auto-filing-policy.mjs';
import { waivedDispositions } from '../sales-inbox/modules/disposition/index.mjs';
import { prefixHash } from '../sales-inbox/modules/intake-master/schema.mjs';
import { intakeDay } from '../sales-inbox/modules/intake-master/acquisition.mjs';
import { defaultBusinessProfile } from '../sales-inbox/business-profile.mjs';
import { dailyWindow } from '../sales-inbox/daily-metrics.mjs';
import { dateInTimezone } from '../sales-inbox/business-clock.mjs';
import { makeDailyReport } from '../sales-inbox/sales-daily.mjs';
import { purchaseProjection } from '../sales-inbox/purchase-grading.mjs';
import { withoutQuickNotes } from '../sales-inbox/customer-lifecycle.mjs';
import { communicationSourcesByDate } from '../sales-inbox/customer-evidence.mjs';
import { readChatMessages } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { decorateCalls } from '../sales-inbox/modules/merge/call-positions.mjs';

const iso = ms => Number.isFinite(ms) ? new Date(ms).toISOString() : null;
const count = n => Number.isSafeInteger(n) && n >= 0;
const modes = {
  off: {},
  shadow: { DSH_SALES_DISPOSITION:'1', DSH_SALES_DISPOSITION_SHADOW:'1' },
  apply: { DSH_SALES_DISPOSITION:'1', DSH_SALES_DISPOSITION_APPLY:'1' },
};
const versions = { off:undefined, shadow:'legacy-v1', apply:'disposition-v1' };
const labels = ['unassigned','transferred','restricted','closed','outOfPool'];
const fields = ['total','followed','timePending','attemptOnly','noEvidence','first','unknownFirst',...labels];
const pick = (row, keys) => Object.fromEntries(keys.map(key => [key,row[key]]));

function requireCopy(path) {
  if (!path || /\/var\/lib\/dsh-sales\/data(?:\/|$)/i.test(resolve(path).replaceAll('\\','/')))
    throw new Error('COPY_REQUIRED');
}
function fingerprint(path) {
  const stat = statSync(path,{bigint:true});
  const {size,mtimeNs,dev,ino,nlink} = stat;
  if (!stat.isFile() || nlink !== 1n || ['-wal','-shm','-journal'].some(suffix => existsSync(path+suffix)))
    throw new Error('COPY_REQUIRED');
  return {size,mtimeNs,dev,ino};
}
function checkReadOnly(db) {
  if (!db.isOpen || db.prepare('PRAGMA query_only').get().query_only !== 1 ||
      db.prepare('SELECT total_changes() AS n').get().n !== 0) throw new Error('READ_ONLY');
}

// Also deny ATTACH, schema changes, write pragmas and access to unrelated private tables.
const reads = new Set([sqlite.SQLITE_READ,sqlite.SQLITE_SELECT,sqlite.SQLITE_FUNCTION,sqlite.SQLITE_RECURSIVE]);
function authorizeRead(action,name,arg) {
  if (action===sqlite.SQLITE_PRAGMA && (name==='table_info' ||
      arg===null && ['query_only','schema_version'].includes(name))) return sqlite.SQLITE_OK;
  if (!reads.has(action) || /^(sales_private_review|sales_tactic_|sales_case_|sales_playbook_)/i.test(name)) return sqlite.SQLITE_DENY;
  return sqlite.SQLITE_OK;
}

// Shared by the offline 4A and 4B verifiers. Neither loads the running service.
export { requireCopy, fingerprint, checkReadOnly, authorizeRead, inspectIntake, resolveRoster, evidenceReaders };

export function readonlyCopyPath(dbPath, allowReadonlyCopy = false) {
  requireCopy(dbPath);
  const path = realpathSync(dbPath);
  requireCopy(path);
  if (allowReadonlyCopy!==true && !/(?:copy|snapshot|副本)/i.test(basename(path))) throw new Error('COPY_REQUIRED');
  const before = fingerprint(path);
  // Even a read-only SQLite connection can create WAL sidecars. Reject WAL headers before opening.
  const fd = openSync(path,'r');
  try {
    const header = Buffer.alloc(20);
    if (readSync(fd,header) !== 20 || header.toString('ascii',0,16) !== 'SQLite format 3\0' ||
        header[18] !== 1 || header[19] !== 1) throw new Error('COPY_REQUIRED');
  } finally { closeSync(fd); }
  return {path,before};
}

function checkedHash(path, fp) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(path,'r');
  try {
    let bytes;
    while ((bytes = readSync(fd,buffer)) > 0) hash.update(buffer.subarray(0,bytes));
  } finally { closeSync(fd); }
  const digest = hash.digest('hex');
  if (!equal(fp,fingerprint(path))) throw new Error('COPY_CHANGED');
  return digest;
}

export async function withReadonlyCopy(dbPath, allowReadonlyCopy, verify) {
  const {path,before} = readonlyCopyPath(dbPath,allowReadonlyCopy);
  const sha256Before = checkedHash(path,before);
  const db = new DatabaseSync(path,{readOnly:true});
  let report;
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    report = await verify(db);
  } finally {
    try { db.close(); } finally {
      const after = fingerprint(path);
      const sha256After = checkedHash(path,after);
      if (realpathSync(dbPath)!==path || !equal(before,after) || sha256Before!==sha256After)
        throw new Error('COPY_CHANGED');
    }
  }
  return {...report, fileUnchanged:true, fileHashUnchanged:true};
}

export async function verifyBoss4aCopy({dbPath, allowReadonlyCopy = false, ...context}) {
  return withReadonlyCopy(dbPath,allowReadonlyCopy,async db => {
    db.setAuthorizer(authorizeRead);
    checkReadOnly(db);
    try {
      const report = await verifyBoss4aSnapshot({...context,db});
      return {...report, readOnly:true};
    } finally { checkReadOnly(db); }
  });
}

function inspectIntake(db,tenantKey,at,window,observedCheckpoint) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name));
  const bounds = tables.has('intake_event_facts') && db.prepare(`SELECT
    min(round(unixepoch(occurred_at,'subsec')*1000)) earliest,
    max(round(unixepoch(occurred_at,'subsec')*1000)) latest FROM intake_event_facts
    WHERE tenant_key=? AND round(unixepoch(occurred_at,'subsec')*1000)<=?`).get(tenantKey,at);
  const paused = tables.has('intake_pauses') && !!db.prepare('SELECT 1 FROM intake_pauses WHERE resumed_at IS NULL').get();
  const state = tables.has('intake_consumer_state') &&
    db.prepare("SELECT * FROM intake_consumer_state WHERE source_key='default'").get();
  const observed = observedCheckpoint ? parseSinceMs(observedCheckpoint.observed) : parseSinceMs(state?.updated_at);
  let receipts=0, hash='', lastKey, continuous=!!state?.instance_epoch && count(state.last_seq) && state.last_seq>0;
  if (tables.has('intake_consumed_events')) {
    for (const {seq,event_key} of db.prepare('SELECT seq,event_key FROM intake_consumed_events ORDER BY seq').iterate()) {
      receipts++;
      if (seq!==receipts || !event_key) continuous=false;
      hash=prefixHash(hash,seq,event_key);
      lastKey=event_key;
    }
  }
  continuous = continuous && receipts===state.last_seq && lastKey===state.last_event_key && hash===state.last_prefix_hash;
  const matches = !observedCheckpoint || ['instance_epoch','last_seq','last_event_key','last_prefix_hash']
    .every(k=>state?.[k]===observedCheckpoint[k]);
  const updated = parseSinceMs(state?.updated_at);
  const fresh = matches && observed>=updated && at>=observed && at-observed<=90000;
  const covered = bounds?.earliest != null && bounds.earliest<=window.start && bounds.latest>=window.end;
  const complete = covered && !paused && continuous && fresh;
  return { checkpoint:complete ? {...state, observed} : null,
    coverage:{ earliest:iso(bounds?.earliest), latest:iso(bounds?.latest), covered, paused, continuous,
      lastSeq:count(state?.last_seq) ? state.last_seq : null,
      receipts:tables.has('intake_consumed_events') ? receipts : null, observed:iso(observed), fresh,
      checkpointSource:observedCheckpoint ? 'observed' : 'updated_at', complete } };
}

// Use the actual directory and department/exception policy. Explicit roles are external
// to SQLite. Never infer a boss from legacy roles, employee names or customer ownership.
function resolveRoster(storage,{tenantKey, office, bossId},now) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(tenantKey ?? '') || typeof tenantKey!=='string' ||
      !office?.employeeRoles || office.salesGovernance && office.salesGovernance.tenantKey!==tenantKey)
    throw new Error('CONTEXT');
  const directory = createPeople(storage,now,office,undefined,()=>tenantKey);
  const policy = createSalesPolicy({storage,office,directory,now});
  const officeRolesFor = person => policy.decision(person,office).plugins;
  const people = directory.list().filter(p=>p.status==='active' && p.feishu_tenant===tenantKey &&
    !p.sales_removed && officeRolesFor(p).sales);
  const explicitBoss = id => Object.hasOwn(office.employeeRoles,id) && office.employeeRoles[id]?.boss==='boss';
  const bosses = people.filter(p=>(bossId===undefined || p.id===bossId) && explicitBoss(p.id) &&
    bossCohortEnabled({DSH_SALES_COHORT:'1'},p.id));
  if (bosses.length!==1) throw new Error('CONTEXT');
  const [boss]=bosses;
  const accounts = {directory,officeRolesFor,activeSalesMembers:()=>people,
    boardRolesFor:p=>officeRolesFor(p).boss==='boss' ? ['boss'] : []};
  const actorFor = (person,board=false) => actorContext(person.id,board?'boss':officeRolesFor(person).sales,()=>{
    const current=directory.get(person.id);
    if (current?.feishu_tenant!==tenantKey || !officeRolesFor(current).sales ||
        board && !explicitBoss(current.id)) throw new Error('CONTEXT');
    return current.id;
  },{tenantId:tenantKey});
  const identities = people.map(person=>({person,actor:actorFor(person),
    session:{origin:'pc',sessionKind:'sales_pc',pcSessionKey:'offline'},
    workspaceTenant:()=>tenantKey,ownerTenantFor:id=>directory.get(id)?.feishu_tenant}));
  return {accounts,explicitBoss,actor:actorFor(boss,true),identities,people};
}

function evidenceReaders(db,storage,tenant,at,profile) {
  const audio = db.prepare('SELECT body FROM phone_recordings WHERE tenant=? AND customer_id=? ORDER BY occurred_at DESC,rowid DESC');
  const recordings = lead => audio.all(tenant,lead.id).map(row=>{
    const body=JSON.parse(row.body);
    return body.speakerReviewPending ? {...body,transcript:null} : body;
  });
  const messages = lead => {
    const args = [db,tenant,lead.wecom.corpId,lead.id];
    return decorateCalls(...args,readChatMessages(...args)).map(m=>({...m,
      from:m.kind==='call' ? '系统' : m.direction==='outgoing' ? '我' : '客户'}));
  };
  const grades = storage.doc('sales-grade-suggestions'), dossiers = storage.doc('customer-dossiers');
  const ratings = new Map();
  function ratingFor(lead) {
    if (!ratings.has(lead.id)) {
      const source = withoutQuickNotes(lead);
      const evidence = [...communicationSourcesByDate(source,value=>dateInTimezone(value),messages,recordings).values()]
        .flat().filter(row=>!row.document).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
      const dossier=dossiers.get(lead.id);
      const correction=dossier?.overrides?.contact;
      ratings.set(lead.id,purchaseProjection(source,grades.get(lead.id),{profile,today:dateInTimezone(at),
        evidence,needs:dossier?.fields?.needs?.items,contactCorrection:correction?.reason ? correction : null}));
    }
    return ratings.get(lead.id);
  }
  return {messages,recordings,ratingFor};
}

// Use both real list branches. Do not read, create or persist a pagination secret.
async function uploadCounts(options,identity,sourceEnv) {
  const {storage,db,at,customerAccess,ratingFor,profile} = options;
  const listStorage = {...storage,doc:key=>key==='mobile-customer-cursors' ?
    {get:()=> '00'.repeat(32)} : storage.doc(key)};
  const result = [];
  for (const suffix of ['', '&planBucket=all']) {
    const response = await storage.runOn(db,()=>{
      const list = createMobileCustomersRoutes({storage:listStorage,mobileAuth:()=>identity,customerAccess,
        sourceEnv,now:()=>at,readProfile:()=>profile,ratingFor,customerFactsCompact:()=>({})});
      return list(new Request('https://offline.invalid/sales/m-api/customers?scope=mine&limit=1'+suffix));
    });
    if (!response.ok) throw new Error('UPLOAD_COUNTS');
    result.push((await response.json()).uploadCounts);
  }
  return result;
}

async function originalStats(options,env) {
  const {storage,db,people,identities,customerAccess,window,messages,recordings,ratingFor} = options;
  const daily = storage.runOn(db,()=>{
    const directory = customerAccess.snapshot(identities[0]);
    const leads = storage.listCustomers().map(r=>r.body).filter(lead=>directory.companyProof(lead).decision==='keep');
    return makeDailyReport(leads,people,iso(window.end-1),messages,undefined,ratingFor,recordings,intakeDay);
  });
  const uploads=[];
  for (const identity of identities) uploads.push(...await uploadCounts(options,identity,env));
  const saved=storage.runOn(db,()=>storage.doc('daily-team-runs').get(options.date));
  return {daily,saved,uploads};
}

// Re-select company winners independently of the personal totals. A waiver outside
// the personal pool must be accounted for by a specific excluded winner.
function ownerPools(options) {
  const {storage,db,tenantKey,at,date,profile,accounts,configuredCorps,identities,customerAccess} = options;
  const pools = new Map(identities.map(i=>[i.person.id,{directory:customerAccess.snapshot(i),ids:new Set(),editable:new Set()}]));
  const company = pools.values().next().value.directory;
  const leads=[];
  collectSalesBoardV2Signals({storage,tenantKey,at,dates:[date],profile,accounts,configuredCorps,
    fullDirectory:true,companyRollup:true,reviewAllowed:false,scoped:()=>true,onCohortWinner(lead) {
      if (company.companyProof(lead).decision!=='keep') return;
      leads.push(lead);
      const pool = pools.get(lead.owner?.id);
      const access = pool?.directory.access(lead);
      if (access?.access.relation!=='owner') return;
      pool.ids.add(lead.id);
      if (access.canEdit) pool.editable.add(lead.id);
    }});
  const waived=waivedDispositions(db,tenantKey,leads);
  const outside=leads.filter(l=>!pools.get(l.owner?.id)?.ids.has(l.id));
  return {pools,waived,total:leads.length,outside:outside.length,outsideWaived:outside.filter(l=>waived.has(l.id)).length};
}

function validRule(row,mode) {
  return row.actionableRuleVersion===versions[mode] &&
    (mode==='off' ? !('waived' in row) && !('actionableRuleVersion' in row) : count(row.waived) && row.waived<=row.total) &&
    (mode==='shadow' ? count(row.shadowActionable) && row.shadowActionable<=row.actionable : !('shadowActionable' in row));
}

function project(raw,mode,meta) {
  const board={department:'sales',status:'ok',range:'today',asOf:meta.asOf,cohort:raw};
  const core=summaryDepartment(board), gateway=gatewaySummary(core);
  // Only return a reconstructed, typed allowlist. Never serialize either provider object.
  const missing={schemaVersion:1,status:'unavailable'};
  const keys=[...fields,'actionable',...(mode!=='off'?['waived']:[]),...(mode==='shadow'?['shadowActionable']:[])];
  const safe = raw.status==='unavailable' ? missing : {schemaVersion:1,date:meta.businessDate,asOf:meta.asOf,
    window:meta.window,status:raw.status,...pick(raw,keys),...(mode!=='off' && {actionableRuleVersion:versions[mode]})};
  const privacy = ['ok','partial','unavailable'].includes(raw.status) &&
    (raw.status==='unavailable' || keys.every(k=>count(raw[k]))) &&
    equal(core.cohort,safe) && equal(gateway.cohort,safe);
  const valid = privacy && (raw.status==='unavailable' || equal(raw,safe) && validRule(raw,mode) &&
    raw.total===raw.followed+raw.timePending+raw.attemptOnly+raw.noEvidence &&
    raw.actionable<=raw.attemptOnly+raw.noEvidence && raw.first+raw.unknownFirst<=raw.total);
  return {cohort:valid?safe:missing,valid,privacy};
}

function reconcile(options,env,mode,cohort,pool,baseline) {
  const {identities,date,at,storage,tenantKey,profile,accounts,configuredCorps,customerAccess,ratingFor,checkpoint}=options;
  const personalOptions=()=>({storage,tenantKey,date,at,profile,accounts,configuredCorps,customerAccess,ratingFor,checkpoint});
  const ids=new Set();
  let total=0,actionable=0,waived=0,shadow=0,valid=true,ready=cohort.status==='ok';
  for (const identity of identities) {
    const mine=collectMyCohort(identity,env,personalOptions);
    const owner=identity.person.id;
    valid &&= mine.businessDate===date && mine.asOf===iso(at);
    if (mine.status!=='ok') {
      ready=false;
      valid &&= cohort.status!=='ok' && mine.items.length===0 &&
        [mine.total,mine.actionable,mine.followed].every(n=>n===null);
      continue;
    }
    const allowed=pool.pools.get(owner);
    const items=mine.items.map(({customerId,reason})=>({customerId,reason}));
    if (mode==='off') baseline.set(owner,{items,followed:mine.followed});
    const original=baseline.get(owner);
    if (!original) return {status:'fail',personal:null};
    const remaining=original.items.filter(row=>!pool.waived.has(row.customerId));
    valid &&= validRule(mine,mode) && mine.actionable===items.length && allowed.ids.size===mine.total &&
      count(mine.followed) && mine.followed<=mine.total && mine.followed===original.followed &&
      equal(items,mode==='apply'?remaining:original.items) &&
      (mode!=='shadow' || mine.shadowActionable===remaining.length) &&
      (mode==='off' || mine.waived===[...allowed.ids].filter(id=>pool.waived.has(id)).length);
    for (const {customerId,reason} of items) {
      valid &&= allowed.editable.has(customerId) && !ids.has(customerId) &&
        ['attemptOnly','noEvidence','verifyTarget'].includes(reason);
      ids.add(customerId);
    }
    total+=mine.total;
    actionable+=mine.actionable;
    waived+=mine.waived ?? 0;
    shadow+=mine.shadowActionable ?? 0;
  }
  if (!ready) return {status:valid?'degraded':'fail',personal:null};
  valid &&= total+pool.outside===cohort.total && pool.total===cohort.total && actionable===cohort.actionable &&
    (mode==='off' || waived+pool.outsideWaived===cohort.waived) &&
    (mode!=='shadow' || shadow===cohort.shadowActionable);
  if (!valid) return {status:'fail',personal:null};
  return {status:'pass',sales:identities.length,personal:{total,actionable,
    ...(mode!=='off' && {waived}),...(mode==='shadow' && {shadowActionable:shadow})},
    outsidePersonal:pool.outside,...(mode!=='off' && {outsideWaived:pool.outsideWaived}),...pick(cohort,labels)};
}

// All business reads share the caller's read-only transaction. No process.env, clock,
// host session, HTTP transport, model provider or publication service is consulted.
export async function verifyBoss4aSnapshot(context) {
  const {db,tenantKey,configuredCorps,asOf,profile=defaultBusinessProfile()}=context;
  requireCopy(db.location());
  checkReadOnly(db);
  const at=parseSinceMs(asOf);
  if (!db.isTransaction || !Number.isFinite(at) || profile.timezone!=='Asia/Shanghai' ||
      profile.daily?.cutoff!=='22:00' || !Array.isArray(configuredCorps) ||
      !configuredCorps.every(id=>typeof id==='string' && id.trim())) throw new Error('CONTEXT');
  const date=lastCompletedDate(at,profile), window=dailyWindow(date,profile);
  const meta={tenantKey,asOf:iso(at),businessDate:date,window:{start:iso(window.start),end:iso(window.end)}};
  const {checkpoint,coverage}=inspectIntake(db,tenantKey,at,window,context.checkpoint);
  const storage=createWorkbench(dirname(db.location()),null,{sqlite:true,previewOnly:true});
  const run=fn=>storage.runOn(db,fn);
  const now=()=>at;
  const roster=run(()=>resolveRoster(storage,context,now));
  const customerAccess=createCustomerAccess({storage,configuredCorps:()=>configuredCorps,now});
  const options={...roster,db,storage,profile,window,tenantKey,date,at,configuredCorps,customerAccess,checkpoint,
    ...evidenceReaders(db,storage,tenantKey,at,profile)};
  const pool=run(()=>ownerPools(options));
  const original=await originalStats(options,{});
  const balanced = rows=>rows.every(r=>['all','uploaded','unuploaded'].every(k=>count(r[k])) &&
    r.all===r.uploaded+r.unuploaded);
  const invariants={daily:original.daily.date===date,uploadCounts:balanced(original.uploads),
    projections:true,privacy:true,stableBatch:true,parity:true};
  const matrix={},parity={},baseline=new Map();
  for (const [mode,flags] of Object.entries(modes)) {
    const env={DSH_SALES_COHORT:'1',DSH_SALES_COHORT_REVIEW:'1',...flags};
    const raw=run(()=>collectSalesCohort({...options,sourceEnv:env}));
    const {cohort,valid,privacy}=project(raw,mode,meta);
    invariants.projections &&= valid;
    invariants.privacy &&= privacy;
    matrix[mode]=cohort;
    parity[mode]=run(()=>reconcile(options,env,mode,cohort,pool,baseline));
    invariants.parity &&= parity[mode].status!=='fail';
    const current=await originalStats(options,env);
    invariants.daily &&= equal(current.daily,original.daily) && equal(current.saved,original.saved);
    invariants.uploadCounts &&= balanced(current.uploads) && equal(current.uploads,original.uploads);
  }
  const {off,shadow,apply}=matrix;
  invariants.stableBatch=[shadow,apply].every(row=>row.status===off.status && equal(pick(row,fields),pick(off,fields))) &&
    off.actionable===shadow.actionable && shadow.waived===apply.waived && shadow.shadowActionable===apply.actionable;
  const verdict=!Object.values(invariants).every(Boolean) ? 'fail' :
    !coverage.complete || Object.values(parity).some(p=>p.status!=='pass') ? 'degraded' : 'pass';
  return {...meta,coverage,modes:matrix,parity,invariants,verdict};
}

export async function main(args=process.argv.slice(2)) {
  try {
    const {values,positionals}=parseArgs({args,allowPositionals:true,options:{
      db:{type:'string'},context:{type:'string'},json:{type:'boolean'},'allow-readonly-copy':{type:'boolean'},
    }});
    if (positionals.length>(values.db?0:1)) throw new Error('CONTEXT');
    const dbPath=values.db ?? positionals[0];
    requireCopy(dbPath);
    if (!values.context) throw new Error('CONTEXT');
    const context=JSON.parse(readFileSync(values.context,'utf8').replace(/^\uFEFF/,''));
    const report=await verifyBoss4aCopy({...context,dbPath,allowReadonlyCopy:values['allow-readonly-copy']===true});
    if (values.json) console.log(JSON.stringify(report));
    else {
      console.log(`4A ${report.verdict}  ${report.businessDate}  ${report.tenantKey}  ${report.asOf}`);
      console.log('fileUnchanged',report.fileUnchanged,'fileHashUnchanged',report.fileHashUnchanged);
      console.log(`覆盖 ${report.coverage.complete?'完整':'不足'}  回执 ${report.coverage.receipts??'未知'}  暂停 ${report.coverage.paused}`);
      for (const [name,row] of Object.entries(report.modes))
        console.log(`${name}  ${row.status}  同批 ${row.total??'未知'}  可复核 ${row.actionable??'未知'}  对账 ${report.parity[name].status}`);
      console.log('未通过项',Object.keys(report.invariants).filter(k=>!report.invariants[k]).join(', ')||'无');
    }
    return report.verdict==='pass'?0:report.verdict==='degraded'?2:1;
  } catch (error) {
    // Never print SQLite errors, paths, raw rows or config on either stream.
    const issue=['COPY_REQUIRED','COPY_CHANGED','READ_ONLY','CONTEXT','UPLOAD_COUNTS'].includes(error.message)
      ? error.message : 'VERIFY_ERROR';
    if (args.includes('--json')) console.log(JSON.stringify({verdict:'fail',issue}));
    console.error(issue,'请先用 VACUUM INTO 导出独立副本。用法 --db snapshot.sqlite --context context.json [--json] [--allow-readonly-copy]');
    return 1;
  }
}
if (import.meta.main) process.exitCode=await main();
