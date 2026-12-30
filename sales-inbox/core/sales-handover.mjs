import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { auditPerson } from '../people.mjs';
import { validWeComId, weComCustomerId } from '../customer-keys.mjs';
import { requireFreeAccount } from '../wecom-takeovers.mjs';
import { handoffCustomer } from './customer-handoff.mjs';
import { matchesTransferTime } from './transfer-results.mjs';
import { RequestError } from './request-error.mjs';

const signingKey = randomBytes(32);
const conflict = () => { throw new RequestError(409, '客户、接待关系或工作号已变化，请重新核对'); };
const denied = () => { throw new RequestError(403, '没有此交接的操作权限'); };

// A workbench handover never submits a WeCom inheritance or moves a Feishu document.
export function salesHandover({ storage, rolesFor, localPerson, now, tenant, corp, offboarding, publish }) {
  const requests = storage.doc('sales-active-handovers');
  const key = id => JSON.stringify([tenant,corp,id]);
  const stamp = () => new Date(now()).toISOString();
  function binding(member) {
    if (!validWeComId(member)) return;
    const account = storage.read(db => db.prepare(`SELECT id,employee_id,name,bound_at FROM employee_wecom_accounts
      WHERE corp_id=? AND user_id=? AND binding_status='verified' AND status='active'`).get(corp,member));
    const person = account && localPerson(account.employee_id);
    if (!person || person.status !== 'active' || !rolesFor(person).sales) return;
    return { userId:member, name:account.name, person, boundAt:account.bound_at,
      version:[person.id,person.sales_epoch,account.id,account.bound_at] };
  }
  function readCard(id, scope, write = false) {
    const row = typeof id === 'string' && storage.getCustomer(id);
    const lead = row?.body;
    if (!lead || lead.wecom?.corpId !== corp || !validWeComId(lead.wecom.externalId) ||
        weComCustomerId(corp,lead.wecom.externalId) !== id || !scope.access(lead))
      throw new RequestError(404,'找不到本公司的客户');
    if (write && !scope.access(lead).writable) denied();
    return row;
  }
  function pair(row, to) {
    const lead = row.body;
    const a = binding(lead.wecom.memberId), b = binding(to);
    if (!a || !b || a.person.id !== lead.owner?.id || a.person.id === b.person.id ||
        lead.wecom.pendingInheritance || lead.wecom.removed || lead.wecom.local) conflict();
    requireFreeAccount(storage,corp,a.userId);
    requireFreeAccount(storage,corp,b.userId);
    return { a,b, signature:JSON.stringify([tenant,corp,lead.id,row.version,a.version,b.version]) };
  }
  function audit(item, actor, action) {
    storage.read(db=>auditPerson(db,item.receiverId,actor,'sales-active-handover',stamp(),
      { action, requestId:item.id,customerId:item.customerId,from:item.from,to:item.to }));
  }
  function complete(row, b, actor, reason, takeoverAt) {
    const id = row.body.id;
    const updated = handoffCustomer({storage,lead:row.body,person:b.person,actor:localPerson(actor),now,publish,reason,
      serviceAccount:{ userId:b.userId, name:b.name, takeoverAt }});
    return { ok:true, customerId:id, ownerId:updated.owner.id, archive:'review' };
  }
  function confirmation(actor, row, result, to, until = now()+300000, reviewKey) {
    if (result.relation !== 'candidate' || result.state !== 'done' || !result.takeoverAt) return;
    const { a,b,signature } = pair(row,to);
    if (!matchesTransferTime(result.takeoverAt,row.body.enteredAt,[a.boundAt,b.boundAt])) conflict();
    const payload = [actor,signature,result.takeoverAt,until];
    if (reviewKey) payload.push(reviewKey);
    return until+'.'+createHmac('sha256',signingKey).update(JSON.stringify(payload)).digest('hex');
  }
  function describe(actor, row, result, from, to, reviewKey) {
    if (row.body.wecom.memberId !== from || result.relation !== 'candidate') return result;
    try {
      const token = confirmation(actor,row,result,to,undefined,reviewKey);
      return { ...result, confirmation:token, ownerName:row.body.owner.name, receiverName:binding(to).person.name };
    } catch (error) {
      if (error.status !== 409) throw error;
      return { ...result, relation:'conflict' };
    }
  }
  function confirm(actor, scope, body, result) {
    const row = readCard(body.customerId,scope);
    const until = Number(String(body.confirmation).split('.')[0]);
    if (row.body.wecom.memberId !== body.from || !result || result.customerId !== body.customerId ||
        !Number.isSafeInteger(until) || until<=now() || typeof body.confirmation !== 'string' ||
        confirmation(actor,row,result,body.to,until,body.reviewKey) !== body.confirmation) conflict();
    const b = binding(body.to);
    const response = complete(row,b,actor,'在职企微接替已核实',result.takeoverAt);
    const prior = requests.get(key(body.customerId));
    if (prior?.state==='pending') requests.set(key(body.customerId),{...prior,state:'superseded',closedAt:stamp()});
    audit({ ...body,receiverId:b.person.id,id:randomUUID() },actor,'confirmed');
    return response;
  }
  async function handle(actor, body, check) {
    const { action, customerId:id } = body;
    const ownKey = key(id);
    const transact = fn => storage.transaction(()=>fn(check()));
    if (action==='list') return transact(({scope,supervisor})=>{
      const pending = [];
      for (const [,item] of requests.entries()) {
        if (item.tenant !== tenant || item.corp !== corp || item.state !== 'pending') continue;
        const side = item.senderId === actor ? 'sender' : item.receiverId === actor ? 'receiver' : supervisor ? 'supervisor' : null;
        if (!side) continue;
        const row = storage.getCustomer(item.customerId);
        if (!row || row.body.wecom?.corpId !== corp || !scope.viewed(row.body,'sales-handover')) continue;
        pending.push({ id:item.id,customerId:item.customerId,name:row.body.name,side,
          sender:item.sender,receiver:item.receiver,from:item.from.slice(-6),to:item.to.slice(-6),
          createdAt:item.createdAt,stale:row.version!==item.version,
          nextAt:row.body.crmV2?.nextFollowAt === undefined ? row.body.nextAt : row.body.crmV2.nextFollowAt });
      }
      const query = String(body.search || '').trim().toLowerCase().slice(0,100);
      const mine = [];
      for (const row of storage.listCustomers({ownerId:actor})) {
        const lead = row.body;
        if (lead.wecom?.corpId!==corp || !lead.wecom.externalId || lead.wecom.local || !scope.access(lead)?.writable ||
            ![lead.name,lead.id].some(v=>v?.toLowerCase().includes(query))) continue;
        mine.push({customerId:lead.id,name:lead.name,version:row.version});
        if (mine.length===51) break;
      }
      return {pending,mine:mine.slice(0,50),more:mine.length>50};
    });
    if (!['lookup','offer','accept','cancel','decline','return'].includes(action) || typeof id!=='string')
      throw new RequestError(400,'请选择交接操作和客户');
    const initiating = action==='lookup' || action==='offer';
    const start = transact(({scope,supervisor})=>{
      const row = readCard(id,scope,initiating);
      const item = requests.get(ownKey);
      if (initiating) {
        if (item?.state==='pending') throw new RequestError(409,'已有待确认交接，请先撤回或处理');
        if (binding(row.body.wecom.memberId)?.person.id!==actor) conflict();
        return {row};
      }
      if (!item || !item.id || item.id!==body.id) conflict();
      if (action==='return' ? !supervisor : action==='cancel' ? item.senderId!==actor : item.receiverId!==actor) denied();
      if (item.state!=='pending') {
        if (item.state===action && item.closedBy===actor) return {done:true};
        conflict();
      }
      if (action==='accept') return {row,item};
      requests.set(ownKey,{...item,state:action,closedAt:stamp(),closedBy:actor});
      audit(item,actor,action);
      return {done:true};
    });
    if (start.done) return {ok:true};
    const from = start.row.body.wecom.memberId;
    let members;
    try { members = await offboarding.activeFollowers(corp,start.row.body.wecom.externalId); }
    catch { throw new RequestError(502,'暂时无法核实企微接待关系，请稍后重试'); }
    return transact(({scope})=>{
      const row = readCard(id,scope,initiating);
      if (row.version!==start.row.version || !members.includes(from)) conflict();
      if (action==='lookup') {
        const options = [];
        for (const userId of new Set(members)) {
          const b = binding(userId);
          if (b && b.person.id!==actor) options.push({userId,receiverId:b.person.id,name:b.person.name,account:b.name});
        }
        return {options,version:row.version};
      }
      const item = requests.get(ownKey);
      const to = initiating ? body.to : start.item.to;
      if (!members.includes(to)) conflict();
      const { a,b,signature } = pair(row,to);
      if (action==='offer') {
        if (item?.state==='pending' || body.version!==row.version || body.receiverId!==b.person.id) conflict();
        const task={id:randomUUID(),customerId:id,tenant,corp,from,to,signature,version:row.version,
          senderId:actor,sender:a.person.name,receiverId:b.person.id,receiver:b.person.name,createdAt:stamp(),state:'pending'};
        requests.set(ownKey,task);
        audit(task,actor,action);
        return {id:task.id,ok:true};
      }
      if (item?.id!==start.item.id || item.state!=='pending' || signature!==item.signature || b.person.id!==actor) conflict();
      const response=complete(row,b,actor,'双方好友确认交接');
      requests.set(ownKey,{...item,state:action,closedAt:stamp(),closedBy:actor});
      audit(item,actor,action);
      return response;
    });
  }
  return {handle,describe,confirm};
}
