import { createHash, randomUUID } from 'node:crypto';
import { syncAccountName } from '../wecom-account-history.mjs';
import { RequestError } from './request-error.mjs';
import { transferCustomerBatch } from './customer-handoff.mjs';
import { pendingTakeover, releaseReservation } from '../wecom-takeovers.mjs';
import { validWeComId, weComCustomerId } from '../wecom-leads.mjs';

const conflict = message => new RequestError(409,message,{code:'OFFBOARD_CONFLICT'});
const proofLifetime = 10 * 60000;
const signature = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// The old employee remains a historical reference until the nominated employee
// confirms. A scan alone never activates the binding or changes customer access.
export function createAccountTakeover({storage,directory,now,publish,eligible,jobFor,currentJobs,currentKey,
  currentTerm,update,busy,responsibility,assignment,changeState,audit,transfer}) {
  const open = (job,g) => currentTerm(job) && !job.archivedAt && g?.mode === 'reuse' && !g.deleted &&
    !g.acceptedAt && directory.get(job.id)?.status === 'disabled' &&
    pendingTakeover(storage,g.corpId,g.userId)?.takeoverId === g.takeoverId;
  function check(job,request,personId) {
    const g = job.groups.find(g=>g.takeoverId===request.id);
    if (!request.id || !open(job,g) || g.revision!==request.version ||
        personId && g.assignee!==personId || directory.bindingOwner(g.corpId,g.userId))
      throw conflict('工作号或接管人已变化，请刷新后重新核对');
    return g;
  }

  function assignAccount(employeeId,request,actorId) {
    const key = currentKey(employeeId);
    if (busy.has(key)) throw conflict('正在核对该批次，请稍后再试');
    const {mode,successorId} = request;
    if (!['reuse','transfer'].includes(mode) || !eligible(directory.get(successorId),employeeId))
      throw conflict('请选择本公司在职销售和交接方式');
    return storage.transaction(()=>{
      update(key,job=>{
        const g = check(job,request);
        if (mode==='transfer') {
          if (job.successorId && job.successorId!==successorId)
            throw conflict('跨号转移沿用本批次的接手人，请先核实接手人');
          const target = directory.wecomAccounts(successorId).find(a=>a.corpId===g.corpId && a.primary && a.bindingStatus==='verified');
          if (!target) throw conflict('跨号接手人需有本企业已核验的主工作号');
          g.mode='transfer';
          job.confirmed=false;
          delete g.assignee;
        } else {
          g.assignee=successorId;
        }
        delete g.proof;
        g.revision=randomUUID();
        audit(employeeId,actorId,'work-account-assigned',{batch:key,account:g.takeoverId,mode,successorId});
      });
      if (mode==='transfer') transfer(key,directory.get(successorId),actorId);
      return {ok:true};
    });
  }

  function validCard(job,g,{body:card}) {
    const wx = card.wecom;
    return !card.feishuPilot && !wx?.local && (!card.tenantKey || card.tenantKey===job.tenant) &&
      wx?.corpId===g.corpId && wx.memberId===g.userId && validWeComId(wx.externalId) &&
      card.id===weComCustomerId(g.corpId,wx.externalId) && card.owner?.id &&
      (!card.wecomOwnerId || card.wecomOwnerId===card.owner.id);
  }
  function queue(job,g) {
    const slot = storage.read(db=>db.prepare('SELECT owner_key,tenant_key FROM unclaimed_wecom_accounts WHERE corp_id=? AND user_id=?')
      .get(g.corpId,g.userId));
    const incoming = slot && (!slot.tenant_key || slot.tenant_key===job.tenant) ?
      storage.listCustomers({ownerId:slot.owner_key}).filter(r=>r.body.wecom?.takeoverId===g.takeoverId &&
        r.body.owner?.id===slot.owner_key && validCard(job,g,r) && !r.body.events?.some(e=>e.type==='handoff')) : [];
    return {slot,incoming};
  }

  // On a real directory deletion, carry intervening arrivals into the existing
  // cross-account workflow before releasing the reservation.
  function includeArrivals(job,g) {
    if (!g.takeoverId) return;
    for (const row of queue(job,g).incoming) {
      if (job.customers.includes(row.id)) continue;
      g.customerIds.push(row.id);
      job.customers.push(row.id);
      job.assignments.push({id:row.id,...assignment(row)});
      if (!row.body.wecom.removed) g.contacts.push({id:row.body.wecom.externalId,state:'ready'});
    }
  }

  function scope(job,g,person) {
    const ids = new Set(g.customerIds);
    const old = storage.listCustomers({ownerId:job.id}).filter(r=>ids.has(r.id) && r.body.owner?.id===job.id &&
      validCard(job,g,r) && responsibility(job,r)==='waiting');
    const {slot,incoming} = queue(job,g);
    const rows = [...old,...incoming];
    const verified = g.proof?.until>now() && g.proof.epoch===person.sales_epoch &&
      g.proof.receptionRevision===directory.receptionRevision(person.id);
    const name = verified ? g.proof.name : g.name;
    const view = {employeeId:job.id,id:g.takeoverId,version:g.revision,corpId:g.corpId,userId:g.userId,
      name, ...(name!==g.name && {previousName:g.name}),
      count:rows.length, incoming:incoming.length, excluded:ids.size-old.length, verified};
    if (verified) {
      const records = storage.read(db=>db.prepare(`SELECT key,version FROM documents
        WHERE namespace='customer-followup-bindings' AND substr(key,1,instr(key,'|')-1)
          IN (SELECT value FROM json_each(?)) ORDER BY key`).all(JSON.stringify(rows.map(r=>r.id))));
      view.archives=records.length;
      view.preview=signature([job.tenant,job.epoch,person.id,g.proof,view,records,
        rows.map(r=>[r.id,r.version]).sort()]);
    }
    return {old,incoming,slot,view};
  }

  function takeoversFor(personId) {
    const person=directory.get(personId);
    if (!eligible(person)) return [];
    return currentJobs().flatMap(job=>job.groups.filter(g=>g.assignee===personId && open(job,g))
      .map(g=>scope(job,g,person).view));
  }

  function verifyAccount(personId,request,profile) {
    const key=currentKey(request.employeeId);
    update(key,job=>{
      const g=check(job,request,personId);
      const person=directory.get(personId);
      if (!eligible(person,job.id) || profile.corpId!==g.corpId || profile.userId!==g.userId)
        throw conflict('扫码的工作号与所指定的接管账号不符，请切换企微账号');
      g.proof={id:randomUUID(),until:now()+proofLifetime,epoch:person.sales_epoch,
        receptionRevision:directory.receptionRevision(person.id),name:profile.name || g.name};
      g.revision=randomUUID();
      audit(job.id,personId,'work-account-verified',{batch:key,account:g.takeoverId});
    });
  }

  function acceptAccount(personId,request) {
    if (typeof request.employeeId!=='string' || typeof request.id!=='string' || typeof request.preview!=='string')
      throw conflict('请先使用指定的工作号扫码核验');
    const key=currentKey(request.employeeId);
    return storage.transaction(()=>{
      const job=jobFor(key);
      const person=directory.get(personId);
      if (!request.id || !request.preview || !eligible(person,job.id)) throw conflict('请先使用指定的工作号扫码核验');
      const receipt=job.groups.find(g=>g.takeoverId===request.id && g.assignee===personId && g.acceptedAt &&
        g.acceptedPreview===request.preview);
      if (receipt) return receipt.result;
      const g=check(job,request,personId);
      const {old,incoming,slot,view}=scope(job,g,person);
      if (!view.verified || request.preview!==view.preview) throw conflict('扫码已过期或客户范围已变化，请刷新后重新确认');
      releaseReservation(storage,g);
      directory.bind(personId,{corpId:g.corpId,userId:g.userId,name:view.name});
      syncAccountName(storage,job.tenant,g.corpId,g.userId,g.name,view.name,new Date(now()).toISOString());
      for (const [rows,owner] of [[old,job.id],[incoming,slot?.owner_key]]) {
        if (rows.length) transferCustomerBatch({storage,rows,person,actor:person,now,publish,
          reason:'公司工作号接管',claimOwnerKey:owner,
          project:card=>({...card,wecom:{...card.wecom,memberName:view.name}})});
      }
      if (slot) storage.read(db=>db.prepare(`DELETE FROM unclaimed_wecom_accounts WHERE corp_id=? AND user_id=?
        AND NOT EXISTS (SELECT 1 FROM customers WHERE owner_id=?)`).run(g.corpId,g.userId,slot.owner_key));
      const affected=new Set([...old,...incoming].map(r=>r.id));
      const result={ok:true,transferred:view.count,excluded:view.excluded,archives:view.archives};
      update(key,current=>{
        const account=current.groups.find(a=>a.takeoverId===g.takeoverId);
        Object.assign(account,{name:view.name,previousName:view.previousName,acceptedAt:new Date(now()).toISOString(),acceptedPreview:request.preview,result,
          transferred:view.count,excluded:view.excluded,revision:randomUUID()});
        delete account.proof;
        for (const row of incoming) { account.customerIds.push(row.id); current.customers.push(row.id); }
        current.assignments=current.assignments.filter(a=>!affected.has(a.id));
        for (const id of affected) current.assignments.push({id,...assignment(storage.getCustomer(id))});
        if (current.state!=='disabled' && current.groups.every(a=>a.mode==='reuse' ? a.acceptedAt :
            a.scanned && a.contacts.every(c=>c.state==='done'))) changeState(current,'wecom-done');
        audit(job.id,personId,'work-account-accepted',{batch:key,account:g.takeoverId,customers:[...affected],
          incoming:incoming.length,excluded:view.excluded});
      });
      return result;
    });
  }
  return {assignAccount,takeoversFor,verifyAccount,acceptAccount,includeArrivals};
}
