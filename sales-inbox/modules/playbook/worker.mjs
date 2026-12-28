import { randomUUID } from 'node:crypto';
import { immediate } from '../../store/schema.mjs';
import { playbookEnabled, playbookDistillEnabled, playbookSyncEnabled } from '../merge/auto-filing-policy.mjs';
import { fingerprint } from '../sidebar/coach-chat-scope.mjs';
import { scanAuthorizedArchives, extractVerifiedArchiveUnits } from './scanner.mjs';
import { resolvePlaybookSourceCandidates, verifyPlaybookSources } from './sources.mjs';
import { redactForLlmInput, validatePlaybookCandidate } from './guard.mjs';
import { applyDistilledCandidate } from './distiller.mjs';
import { PLAYBOOK_SCENE_DOC_SPECS, verifyPlaybookRootAndAcl, ensureSceneDoc, syncPlaybookPull,
  syncPlaybookPush } from './feishu-sync.mjs';
import { writeWorkbenchCursor } from './distill-adapter.mjs';
import * as budget from './budget.mjs';

const running={paused:false,sandbox:false};
const requireLive=ok=>{ if (!ok) throw new DOMException('Playbook paused','AbortError'); };

// No network calls inside a SQLite transaction. Every remote operation is fenced on both sides.
function guardedTransport(target,live) {
  return new Proxy(target,{get(api,key) {
    const method=api[key];
    if (typeof method!=='function') return method;
    return async (...args)=>{
      requireLive(live());
      const result=await method.apply(api,args);
      requireLive(live());
      return result;
    };
  }});
}

async function prepareSync({db,tenantKey,target,api,config,now,env,live}) {
  const common={db,api,tenantKey,spaceId:target.space,rootNodeToken:target.playbookRoot,
    allowedEditors:config.playbookAllowedEditors ?? []};
  const root=await verifyPlaybookRootAndAcl({...common,storage:db,playbookRoot:target.playbookRoot,
    parentNodeToken:target.playbookParentNode,now:now()});
  requireLive(live());
  if (!playbookSyncEnabled(env,root)) {
    if (root.status) {
      // A known root denial invalidates every scene, even when the next pull cannot run.
      db.exec('SAVEPOINT playbook_root_denied');
      try {
        db.prepare("UPDATE sales_playbook_feishu_docs SET sync_frozen=1,sync_status=?,updated_at=? WHERE tenant_key=?")
          .run(root.status,now(),tenantKey);
        db.prepare('UPDATE sales_playbook_templates SET recall_paused=1,policy_version=policy_version+1,'+
          'updated_at=? WHERE tenant_key=? AND recall_paused=0').run(now(),tenantKey);
      } catch (error) {
        db.exec('ROLLBACK TO playbook_root_denied');
        throw error;
      } finally { db.exec('RELEASE playbook_root_denied'); }
    }
    return;
  }
  const validateEditedCard=(card,t)=>{
    const proof=verifyPlaybookSources(db,{tenantKey,templateId:t.template_id,contentVersion:t.content_version});
    if (!proof.ok) return false;
    const check=validatePlaybookCandidate({...t,...card,ai_supplement_note:''},{sensitiveNames:proof.names});
    return check.safe && check.proof.actionVerified;
  };
  const docs=()=>db.prepare('SELECT * FROM sales_playbook_feishu_docs WHERE tenant_key=?').all(tenantKey);
  // Recover operation ledgers and reconcile existing documents before any new remote writes.
  if (docs().length && !(await syncPlaybookPull({...common,validateEditedCard,now:now()})).ok) return;
  if (docs().length<PLAYBOOK_SCENE_DOC_SPECS.length) {
    for (const spec of PLAYBOOK_SCENE_DOC_SPECS) {
      requireLive(live());
      const doc=await ensureSceneDoc({...common,...spec,parentNodeToken:target.playbookRoot,now:now()});
      if (!doc.document_id) return;
    }
    if (!(await syncPlaybookPull({...common,validateEditedCard,now:now()})).ok) return;
  }
  return ()=>pushTemplates({db,tenantKey,common,docs,validateEditedCard,now,live});
}

async function pushTemplates({db,tenantKey,common,docs,validateEditedCard,now,live}) {
  requireLive(live());
  const totals=db.prepare('SELECT template_id,status FROM sales_playbook_templates WHERE tenant_key=?').all(tenantKey);
  const pendingIds=totals.filter(t=>t.status==='quarantined').map(t=>t.template_id);
  const overviewStats={active:totals.filter(t=>t.status==='active').length,quarantined:pendingIds.length,pendingIds};
  for (const docRow of docs()) {
    requireLive(live());
    const templates=db.prepare("SELECT * FROM sales_playbook_templates WHERE tenant_key=? AND scene_key=? "+
      "AND status='active' AND recall_paused=0").all(tenantKey,docRow.scene_key).filter(t=>validateEditedCard(t,t));
    if (!(await syncPlaybookPush({...common,docRow,templates,overviewStats,now:now()})).ok) return;
  }
}

async function distill({db,tenantKey,api,config,now,env,live,lease,executionState,readFollowupTarget,
  distillModel,mergeModel,signal,accounts,syncBoundArchiveCursors=config.syncBoundArchiveCursors,
  readArchiveMaterials=config.readArchiveMaterials,readWorkbenchEvidence=config.readWorkbenchEvidence}) {
  async function runDistillItem({documentId,documentRevision,sourceGroupId,text,proof,sourceStillValid,onCommitted,taskSalt}) {
    const clean=redactForLlmInput(text,{sensitiveNames:proof.names});
    if (!clean.ok) return {status:'redaction_skipped'};
    const tasks=[];
    async function invoke(callKind,model,input) {
      requireLive(sourceStillValid() && !db.isTransaction);
      const taskId=fingerprint([tenantKey,documentId,documentRevision,callKind,...(taskSalt?[taskSalt]:[])]);
      const params={...lease,documentId,documentRevision,taskId,taskKind:callKind,callKind,env,executionState,
        maxRetries:budget.resolvePlaybookBudgetLimits(env).perTaskRetries,now:now()};
      budget.enqueuePlaybookTask(db,params);
      const claim=budget.claimPlaybookTask(db,params);
      if (!claim.claimed) {
        const err=new Error('TASK_NOT_CLAIMABLE');
        err.code='TASK_NOT_CLAIMABLE';
        throw err;
      }
      const task={...params,sourceStillValid,expectedTaskVersion:claim.taskVersion,expectedDocumentRevision:documentRevision};
      tasks.push(task);
      const call={...params,reservationId:randomUUID(),reservedInputTokens:Buffer.byteLength(JSON.stringify(input))+1024,
        reservedOutputTokens:2048};
      const reserved=budget.reserveModelCall(db,call);
      if (!reserved.reserved) {
        if (reserved.reason==='BUDGET_EXHAUSTED') {
          const err=new Error('BUDGET_EXHAUSTED');
          err.code='BUDGET_EXHAUSTED';
          throw err;
        }
        requireLive(false);
      }
      requireLive(budget.dispatchModelCall(db,{...call,now:now()}).dispatched);
      try {
        const result=await model({...input,signal,attempts:1,maxOutputTokens:call.reservedOutputTokens});
        const usage=result?.usage;
        if (usage) budget.settleReservation(db,{...call,actualInputTokens:usage.inputTokens,
          actualOutputTokens:usage.outputTokens,now:now()});
        else budget.markReservationUnknown(db,{...call,now:now()});
        requireLive(budget.assertTaskWritebackValid(db,{...task,now:now()}));
        return result && Object.hasOwn(result,'candidate') ? result.candidate : result;
      } catch (error) {
        budget.markReservationUnknown(db,{...call,now:now()});
        throw error;
      }
    }
    try {
      const candidate=await invoke('distill',distillModel,{text:clean.text});
      const result=candidate===null ? {ok:true} : await applyDistilledCandidate(db,{tenantKey,env,executionState,candidate,sourceGroupId,
        sensitiveNames:proof.names,sources:proof.revisions,task:tasks[0],sourceVerified:true,redactionVerified:true,
        governanceConfirmed:config.playbookGovernanceConfirmed===true,
        mergeModel:mergeModel && (input=>invoke('merge',mergeModel,input)),now:now(),clock:now});
      if (!result.ok) {
        const err=new Error(result.reason || 'CANDIDATE_REJECTED');
        err.code='CANDIDATE_REJECTED';
        throw err;
      }
      immediate(db,()=>{
        requireLive(tasks.every(task=>budget.assertTaskWritebackValid(db,{...task,now:now()})));
        for (const task of tasks) db.prepare("UPDATE sales_playbook_tasks SET status='done',updated_at=? WHERE task_id=? AND task_version=?")
          .run(now(),task.taskId,task.expectedTaskVersion);
        onCommitted(candidate);
      });
      return {status:candidate===null?'skipped':'distilled'};
    } catch (error) {
      for (const task of tasks) budget.failOrRetryPlaybookTask(db,{...task,now:now()});
      throw error;
    }
  }

  if (typeof readArchiveMaterials==='function' && typeof readFollowupTarget==='function') {
    const grants=await syncBoundArchiveCursors?.({db,tenantKey,api,env,now:now(),live});
    requireLive(live());
    const scan=()=>scanAuthorizedArchives({db,tenantKey,env,state:running,target:readFollowupTarget(),
      governanceConfirmed:config.playbookGovernanceConfirmed===true,now:now()});
    for (const cursor of scan()) {
      requireLive(live());
      const documentId=cursor.document_id, documentRevision=cursor.last_seen_revision;
      if (grants instanceof Map && cursor.source_kind==='bound_followup' && !grants.has(documentId)) continue;
      const materials=await readArchiveMaterials({tenantKey,cursor,accounts,signal,
        bindingVersion:grants instanceof Map ? grants.get(documentId) : undefined});
      requireLive(live());
      if (materials?.binding?.documentId!==documentId || materials.binding.nodeToken!==cursor.node_token) continue;
      if (!materials.workbenchUnits?.length && !materials.manualCorrections?.length && !materials.continuationPages?.length) continue;
      let doc;
      try { doc=await api.readVerifiedDoc(documentId); }
      catch { requireLive(live()); continue; }
      if (!doc?.treeVerified || doc.revision!==documentRevision) continue;
      const extracted=await extractVerifiedArchiveUnits({...materials,verifiedDoc:doc,
        docVerifier:id=>api.readVerifiedDoc(id),now:now()});
      if (!extracted.ok || !extracted.units.length) continue;
      const proof=resolvePlaybookSourceCandidates(db,tenantKey,extracted.sources);
      const sourceGroupId=cursor.customer_id ? 'customer:'+cursor.customer_id : 'manual:'+documentId;
      if (!proof.ok || proof.groupCount!==1 || proof.groups[0].sourceGroupId!==sourceGroupId) continue;
      for (const name of materials.sensitiveNames ?? []) proof.names.add(name);
      const text=extracted.units.map(u=>materials.communicationText?.(u.text) ?? u.text).join('\n');
      const sourceStillValid=()=>live() && (!materials.stillCurrent || materials.stillCurrent()) &&
        scan().some(c=>c.document_id===documentId &&
        c.last_seen_revision===documentRevision && c.node_token===cursor.node_token) &&
        resolvePlaybookSourceCandidates(db,tenantKey,proof.revisions).ok;
      await runDistillItem({
        documentId, documentRevision, sourceGroupId, text, proof, sourceStillValid,
        onCommitted(candidate) {
          db.prepare('UPDATE sales_playbook_source_cursors SET status=?,last_distilled_revision=?,updated_at=? '+
            'WHERE tenant_key=? AND document_id=? AND last_seen_revision=?')
            .run(candidate===null?'skipped':'distilled',documentRevision,now(),tenantKey,documentId,documentRevision);
        },
      });
    }
  }

  if (typeof readWorkbenchEvidence==='function' && live()) {
    const limit=budget.resolvePlaybookBudgetLimits(env).dailyDocs;
    const items=await readWorkbenchEvidence({tenantKey,limit});
    requireLive(live());
    for (const item of items) {
      requireLive(live());
      const sourceStillValid=()=>live() && item.stillCurrent();
      try {
        await runDistillItem({
          documentId:item.documentId,
          documentRevision:item.documentRevision,
          taskSalt:item.materialHash,
          sourceGroupId:'customer:'+item.customerId,
          text:item.text,
          proof:item.proof,
          sourceStillValid,
          onCommitted(candidate) {
            writeWorkbenchCursor(db,{tenantKey,customerId:item.customerId,hash:item.materialHash,
              revision:item.documentRevision,status:candidate===null?'skipped':'distilled',now:now()});
          },
        });
      } catch (error) {
        if (error?.code==='BUDGET_EXHAUSTED') break;
        if (error?.name==='AbortError' || !live()) throw error;
      }
    }
  }
}

export function createPlaybookWorker(options) {
  const {storage,sourceEnv:env,clock=globalThis,now=Date.now,config={},sandbox,transport,logger,
    readKnowledgeTarget,readFollowupTarget}=options;
  let active,timer,controller;
  const executionState={config,sourceEnv:env,sandbox,pauseAi:options.pauseAi,portraitAcceptance:options.portraitAcceptance};
  const available=()=>!storage.readOnly && playbookEnabled(env) && budget.checkExecutionAllowed(executionState).allowed;
  const hasArchiveReader=()=>typeof (options.readArchiveMaterials ?? config.readArchiveMaterials)==='function' &&
    typeof readFollowupTarget==='function';
  const hasWorkbenchReader=()=>typeof (options.readWorkbenchEvidence ?? config.readWorkbenchEvidence)==='function';
  const canDistill=()=>available() && playbookDistillEnabled(env,running) && typeof options.distillModel==='function' &&
    (hasArchiveReader() || hasWorkbenchReader()) && (!options.hasModel || options.hasModel());
  const canSync=()=>available() && env.DSH_SALES_PLAYBOOK_SYNC==='1';
  async function run(signal) {
    if (!canDistill() && !canSync()) return;
    const target=readKnowledgeTarget?.() ?? {};
    const tenantKey=target.tenantKey ?? readFollowupTarget?.()?.tenantKey;
    if (!canDistill() && (!target.playbookRoot || !target.space || target.playbookConflict)) return;
    const remote=typeof transport==='function' ? transport() : transport;
    if (!tenantKey || (canSync() && !remote?.readVerifiedDoc) || (!canSync() && hasArchiveReader() && !hasWorkbenchReader() && !remote?.readVerifiedDoc)) return;
    const db=storage.open?.() ?? storage.read(db=>db);
    if (!db || db.isTransaction) return;
    const lease={tenantKey,ownerToken:randomUUID()};
    const acquired=budget.acquireWorkerLease(db,{...lease,now:now()});
    if (!acquired.acquired) return;
    lease.leaseGeneration=acquired.leaseGeneration;
    let until=acquired.leaseUntil;
    const live=()=>{
      const at=now();
      if (signal.aborted || !budget.assertWorkerLease(db,{...lease,now:at})) return false;
      // A full scan plus Pull/Push can span several ticks. Never renew an expired or replaced lease.
      if (!db.isTransaction && until-at<50000) {
        const renewed=budget.renewWorkerLease(db,{...lease,now:at});
        if (!renewed.renewed) return false;
        until=renewed.leaseUntil;
      }
      return true;
    };
    const common={...options,db,lease,env,tenantKey,executionState,config,signal,now,target};
    let push;
    if (canSync() && target.playbookRoot && target.space && !target.playbookConflict) {
      const allowed=()=>live() && canSync() && fingerprint(readKnowledgeTarget())===fingerprint(target);
      push=await prepareSync({...common,live:allowed,api:guardedTransport(remote,allowed)});
      if (!push) return;
    }
    try {
      if (canDistill() && live()) {
        const scope=fingerprint(readFollowupTarget?.() ?? null);
        const allowed=()=>canDistill() && live() && fingerprint(readFollowupTarget?.() ?? null)===scope &&
          (readKnowledgeTarget?.()?.tenantKey ?? readFollowupTarget?.()?.tenantKey)===tenantKey;
        await distill({...common,live:allowed,api:remote && guardedTransport(remote,allowed)});
      }
    } finally { await push?.(); }
  }
  function tick() {
    if (!active) {
      controller=new AbortController();
      active=run(controller.signal).catch(()=>logger?.warn?.('[sales-inbox] 打法库本轮未完成'))
        .finally(()=>{active=undefined;});
    }
    return active;
  }
  function start() {
    if (timer!=null || (!canSync() && !canDistill())) return;
    timer=clock.setInterval(tick,60000);
    timer?.unref?.();
  }
  function stop() {
    if (timer!=null) clock.clearInterval(timer);
    timer=undefined;
    controller?.abort();
    return active;
  }
  return {tick,start,stop};
}
