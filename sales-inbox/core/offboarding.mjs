import { supersedeClaims } from './wecom-claim-orders.mjs';
import { dateInTimezone, instantForDate, validClockTime } from '../business-clock.mjs';
import { createAccountTakeover } from './account-takeover.mjs';
import { reserveAccount, releaseReservation, supersedeReassignments } from '../wecom-takeovers.mjs';
import { randomUUID } from 'node:crypto';
import { auditPerson } from '../people.mjs';
import { addRestriction } from '../wecom-add-restrictions.mjs';
import { verifiedDepartment } from '../sales-access-policy.mjs';
import { checkPair, transferResults, evaluateTransfer, verifyReceiver } from './transfer-results.mjs';
import { createFeishuApi } from '../feishu-api.mjs';
import { createWeComContactApi } from '../wecom-contact-api.mjs';
import { weComCustomerId } from '../wecom-leads.mjs';
import { employeeOffboardActions, offboardingActions as actions } from '../plugins-registry.mjs';
import { transferCustomerBatch } from './customer-handoff.mjs';
import { RequestError } from './request-error.mjs';
import { createWorkPulseRevoker } from '../work-pulse-bridge/revoke.mjs';

export const directoryEventPath = '/sales/callback/feishu-directory';
const system = { id: null, name: '离职自动交接' };
const week = 7 * 86400000;
const ok = () => ({ ok: true });
const conflict = message => new RequestError(409, message, { code: 'OFFBOARD_CONFLICT' });
const iso = time => new Date(time).toISOString();
const message = error => error.message?.slice(0, 200) || '平台接口暂时无法使用';

// 只使用已配置的工作台登录应用，以及该企业现有的客户联系凭证。
export function offboardingPlatforms({ getApp, readSyncConfig, fetchImpl, now, env = {} }) {
  let fs, wx;
  function feishu() {
    const app = getApp();
    if (!app?.id || !app.secret) throw new Error('未配置公司工作台飞书应用');
    if (fs?.id !== app.id || fs?.secret !== app.secret) fs = { ...app,
      api: createFeishuApi({ appId: app.id, appSecret: app.secret, fetchImpl, now }) };
    return fs.api;
  }
  return {
    revokeWorkPulse: createWorkPulseRevoker(env, fetchImpl),
    async department(id) {
      const result = await feishu().authorized('/contact/v3/departments/' + encodeURIComponent(id) + '?department_id_type=open_department_id');
      const dept = result.data?.department;
      if (dept?.open_department_id !== id || !dept.name) throw new Error('飞书未返回部门名称');
      return dept.name;
    },
    async employee(id, type, tenantKey) {
      const api = feishu();
      const client = fs;
      if (client.tenantKey !== tenantKey || !client.checkedAt || now() - client.checkedAt >= 86400000) {
        const info = await api.authorized('/tenant/v2/tenant/query');
        if (!tenantKey || info.data?.tenant?.tenant_key !== tenantKey) throw new Error('飞书应用所属企业与工作台配置不一致');
        Object.assign(client, { tenantKey, checkedAt: now() });
      }
      try {
        const data = await api.authorized('/contact/v3/users/' + encodeURIComponent(id) + '?user_id_type=' + type + '&department_id_type=open_department_id');
        const user = data.data?.user;
        if (!user || user[type] !== id || typeof user.status?.is_resigned !== 'boolean') {
          throw new Error('飞书员工身份或任职状态缺失，请检查通讯录权限');
        }
        return user;
      } catch (error) {
        // 通讯录 v3 的 40008 也可能表示部门数据异常，不能用它停用历史 open_id 员工。
        if (!error.forbidden && type === 'user_id' && error.code === 40007) {
          return { deleted: true };
        }
        throw error;
      }
    },
    wecom(corpId) {
      const cfg = readSyncConfig();
      if (corpId !== cfg.corpId || !cfg.secret) throw new Error('未配置该企业的客户联系凭证');
      if (wx?.corpId !== corpId || wx?.secret !== cfg.secret) wx = { corpId, secret: cfg.secret,
        api: createWeComContactApi(cfg, { fetchImpl, now }) };
      return wx.api;
    },
  };
}

async function pages(api, path, body, key, check) {
  const rows = [], seen = new Set();
  let cursor = '';
  do {
    check?.();
    const result = await api.post(path, { ...body, cursor });
    if (!Array.isArray(result[key])) throw new Error('企微返回的客户列表不完整');
    rows.push(...result[key]);
    cursor = result.next_cursor || '';
    if ((!cursor && result.is_last === false) || (cursor && seen.has(cursor))) throw new Error('企微客户分页游标异常');
    seen.add(cursor);
  } while (cursor);
  return rows;
}

export function createOffboarding({ storage, accounts, rolesFor, settings, initialMode, initialReconcileAt = '02:30', departments = {}, platforms, tenant, appId,
  now = Date.now, timezone = () => 'Asia/Shanghai', publish, logger = console, companyOnly = false, onEmploymentRevoked }) {
  const jobs = storage.doc('office-offboarding');
  const metadata = storage.doc('office-directory-state');
  const departmentChecks = storage.doc('office-department-refresh');
  const joins = storage.doc('office-pending-joins');
  const readRevision = id => 'latest-read:' + JSON.stringify([tenant(), id]);
  const busy = new Set();
  const directory = accounts.directory;
  const policy = () => (settings.get('offboarding')?.wecomInherit ?? initialMode) === 'auto' ? 'auto' : 'confirm';
  const reconcileAt = () => settings.get('offboarding')?.reconcileAt ?? initialReconcileAt;
  const audit = (id, actor, type, detail) => storage.read(db => auditPerson(db, id, actor, type, iso(now()), detail));
  const actor = id => id ? { id, name: directory.get(id)?.name || '管理员' } : system;
  const jobFor = id => {
    const job = jobs.get(id);
    if (!job || !job.tenant || job.tenant !== tenant()) throw new RequestError(404, '找不到该员工的离职记录');
    return job;
  };
  const currentJobs = () => jobs.entries().map(([, job]) => job).filter(job => job.tenant && job.tenant === tenant());
  // 启用事件的序号标识新的任职周期，时间相同的两次操作仍然可区分。
  const employment = id => storage.read(db => db.prepare(
    "SELECT id,at FROM people_events WHERE person_id=? AND type='enable' ORDER BY id DESC LIMIT 1").get(id));
  const termKey = (id, epoch) => epoch ? id + ':' + epoch : id;
  const jobKey = job => termKey(job.id, job.epoch);
  const currentTerm = job => (employment(job.id)?.id ?? 0) === (job.epoch ?? 0);
  function leaderFor(id) {
    const leader = metadata.get('leader:' + id);
    return leader && (employment(id)?.id ?? 0) === (leader.epoch ?? 0) ? leader : undefined;
  }
  const eligible = (person, id) => person?.status === 'active' && person.id !== id &&
    person.feishu_tenant === tenant() && Boolean(rolesFor(person).sales);
  function lookup(value, type) {
    if (!value) return;
    if (type === 'union_id') return directory.resolvePerson({ feishuTenant: tenant(), feishuUnionId: value });
    return directory.resolvePerson(type === 'open_id' ? { feishuTenant: tenant(), feishuAppId: appId(), feishuOpenId: value } :
      { feishuTenant: tenant(), feishuUserId: value });
  }
  function directoryKey(person) {
    if (person.feishu_user_id) return ['user_id', person.feishu_user_id];
    const open = directory.feishuOpenIdFor(person.id, appId(), tenant());
    if (open) return ['open_id', open];
    return ['union_id', person.feishu_union_id];
  }
  function successor(job) {
    const chosen = directory.get(job.successorId || '');
    if (eligible(chosen, job.id)) return chosen;
    const leader = directory.get(job.leaderId || '');
    if (eligible(leader, job.id)) return leader;
    return accounts.members().find(p => eligible(p, job.id) && rolesFor(p).sales === 'admin');
  }
  function changeState(job, state) {
    if (job.state !== state) audit(job.id, null, 'offboarding-' + state, { batch: jobKey(job), previous: job.state });
    job.state = state;
  }
  const handoff = row => row?.body.events?.find(e => e.type === 'handoff');
  const assignment = row => {
    const last = handoff(row);
    return { owner:row.owner_id, event:last?.id || (last ? JSON.stringify([last.at,last.toOwner?.id,last.actor,last.reason]) : null) };
  };
  const retained = group => group.mode === 'reuse';
  const retainedIds = job => new Set(job.groups.filter(retained).flatMap(g=>g.customerIds));
  const crossGroups = job => job.groups.filter(g=>!retained(g));
  const needsSuccessor = job => crossGroups(job).length > 0 || job.customers.length > retainedIds(job).size;
  function responsibility(job, row) {
    if (!row || row.body.tenantKey && row.body.tenantKey !== job.tenant) return 'unavailable';
    const expected = job.assignments?.find(entry => entry.id === row.id);
    if (expected) {
      if (expected.owner !== row.owner_id || expected.event !== assignment(row).event) return 'manual';
    } else if (row.owner_id !== (job.successorId || job.id) || job.successorId &&
        !['员工离职自动交接','管理员修改离职接手人'].includes(handoff(row)?.reason)) return 'manual';
    const group = job.groups.find(g=>retained(g) && g.customerIds.includes(row.id));
    if (group) return group.acceptedAt && group.assignee === row.owner_id ? 'assigned' : 'waiting';
    return row.owner_id === job.successorId ? 'assigned' : 'waiting';
  }
  function details(employeeId) {
    const job = jobFor(currentKey(employeeId));
    const contacts = new Map();
    for (const group of job.groups.filter(retained)) for (const id of group.customerIds) {
      contacts.set(id,[{from:group.userId,original:true,state:group.acceptedAt ? 'kept' : 'keeping'}]);
    }
    for (const group of crossGroups(job)) for (const c of group.contacts) {
      const id = weComCustomerId(group.corpId,c.id);
      const state = c.ambiguous ? 'ambiguous' : c.result === 3 ? 'rejected' : c.result === 4 ? 'capacity' :
        c.result === 5 ? 'unknown' : c.state;
      const records = contacts.get(id) ?? [];
      records.push({ from:group.userId, to:c.target, state, result:c.result, relation:c.relation,
        checkedAt:c.checkedAt, submittedAt:c.submittedAt, takeoverAt:c.takeoverAt });
      contacts.set(id,records);
    }
    const rows = [...new Set([...job.customers,...contacts.keys()])].map(customerId => {
      const row = storage.getCustomer(customerId);
      const status = job.customers.includes(customerId) ? responsibility(job,row) : 'external';
      return { customerId, responsibility:status, contacts:contacts.get(customerId) ?? [],
        ...(row && ['waiting','assigned','manual'].includes(status) && { ownerId:row.owner_id }) };
    });
    const primary = job.successorId && directory.wecomAccounts(job.successorId).find(a=>a.primary && a.bindingStatus==='verified');
    const unmatched = job.groups.flatMap(group => group.contacts.filter(c => c.remoteOnly && c.reviewKey &&
      !storage.getCustomer(weComCustomerId(group.corpId,c.id)))
      .map(c => ({from:group.userId, suffix:c.id.slice(-6), successorId:c.receiverId || c.approved?.successorId || job.successorId,
        state:c.ambiguous ? 'ambiguous' : c.state, target:c.target || c.approved?.target,
        ...(c.state === 'review' && c.relation === 'unmatched' && primary?.corpId === group.corpId &&
          {reviewKey:c.reviewKey,target:primary.userId,boundAt:primary.boundAt})})));
    return { employeeId, rows, unmatched };
  }
  function approveUnmatched(employeeId, {reviewKey,successorId,target:expectedTarget,boundAt}, actorId) {
    const id = currentKey(employeeId);
    if (busy.has(id)) throw conflict('正在核对该批次，请稍后重试');
    update(id,job=>{
      if (!currentTerm(job) || !reviewKey || job.successorId !== successorId ||
          !eligible(directory.get(successorId),employeeId)) throw conflict('接手人或任期已变化，请刷新');
      const group = job.groups.find(g=>g.contacts.some(c=>c.reviewKey===reviewKey));
      const contact = group?.contacts.find(c=>c.reviewKey===reviewKey);
      if (!contact?.remoteOnly || !group.deleted || contact.relation !== 'unmatched' ||
          storage.getCustomer(weComCustomerId(group.corpId,contact.id))) throw conflict('未匹配范围已变化，请重新核对');
      if (contact.approved?.successorId === successorId) return;
      const target = directory.wecomAccounts(successorId).find(a=>a.primary && a.corpId===group.corpId && a.bindingStatus==='verified');
      if (contact.state !== 'review' || !target || expectedTarget !== target.userId || boundAt !== target.boundAt) throw conflict('接替状态或主工作号已变化');
      contact.approved = {actorId,successorId,target:target.userId,boundAt:target.boundAt,at:now()};
      contact.state = 'ready';
      audit(employeeId,actorId,'offboarding-unmatched-confirm',{batch:id,reviewKey,successorId,target:target.userId});
    });
    return ok();
  }
  function summary(job) {
    const people = crossGroups(job).flatMap(group => group.contacts);
    const accounts = job.groups.filter(g=>g.takeoverId).map(g=>({
      id:g.takeoverId, version:g.revision, mode:g.mode, name:g.name, userId:g.userId, corpId:g.corpId,
      restriction:addRestriction(storage,job.tenant,g.corpId,g.userId,now())?.label,
      count:g.customerIds.length, assignee:g.assignee, assigneeName:directory.get(g.assignee || '')?.name,
      acceptedAt:g.acceptedAt, transferred:g.transferred, excluded:g.excluded, deleted:g.deleted,
      previousName:g.previousName, archivesAtAcceptance:g.result?.archives,
      verified:!!g.proof && g.proof.until > now()
    }));
    const pending = accounts.filter(a=>a.mode==='reuse' && !a.acceptedAt).length;
    const done = people.filter(p => p.state === 'done').length;
    const failed = people.filter(p => p.state === 'failed').length;
    const excluded = accounts.reduce((sum,g)=>sum+(g.excluded || 0),0);
    const reviewCount = excluded + people.filter(p => p.ambiguous || p.state === 'review' ||
      p.state === 'done' && p.relation !== 'matched').length;
    const wait = job.issue || (crossGroups(job).length && crossGroups(job).every(group => !group.deleted) ? '等待企微后台删除该成员' :
      job.state === 'disabled' ? '等待可接手的在职销售' : undefined);
    return { employeeId: job.id, name: job.name, detectedAt: iso(job.detected), source: job.source, state: job.state,
      accounts, pendingAccounts:pending, needsSuccessor:needsSuccessor(job), crossAccounts:crossGroups(job).length,
      successor: { id: job.successorId || null, name: directory.get(job.successorId || '')?.name || '' },
      customers: { total: job.customers.length, transferred: job.transferred + accounts.reduce((n,g)=>n+(g.transferred || 0),0) }, reviewCount, confirmed:Boolean(job.confirmed),
      wecom: { state: job.state === 'wecom-done' ? 'done' : job.state === 'wecom-failed' ? 'failed' : 'waiting',
        done, failed, ...(wait && { waitingReason: wait }) }, canChangeUntil: iso(job.detected + week) };
  }

  function transfer(id, selected, actorId) {
    return storage.transaction(() => {
      const job = jobFor(id);
      if (!currentTerm(job) || (!selected && (job.state !== 'disabled' || job.needsLeader))) return;
      if (!needsSuccessor(job)) {
        if (selected) throw conflict('请按公司工作号指定接管人');
        changeState(job,job.groups.length ? 'wecom-waiting' : 'wecom-done');
        jobs.set(id,job);
        return;
      }
      const next = selected || successor(job);
      if (!next && (job.customers.length || job.groups.length)) return;
      const held = retainedIds(job);
      const rows = job.customers.filter(key=>!held.has(key)).map(key => storage.getCustomer(key));
      const transferable = rows.filter(row => ['waiting','assigned'].includes(responsibility(job,row)));
      const reason = selected && job.transferred ? '管理员修改离职接手人' : '员工离职自动交接';
      if (next && job.actions.includes(actions.customers)) transferCustomerBatch({ storage, rows: transferable.filter(row => row.owner_id !== next.id), person: next,
        actor: actor(actorId), reason, now, publish });
      const preserved = (job.assignments ?? []).filter(a => !transferable.some(r => r.id === a.id));
      job.assignments = [...preserved, ...transferable.map(r => ({ id:r.id, ...assignment(storage.getCustomer(r.id)) }))];
      job.successorId = next?.id;
      job.needsLeader = false;
      job.transferred = transferable.length;
      job.issue = null;
      if (!selected || job.state === 'disabled') {
        changeState(job, 'transferred');
        changeState(job, job.groups.length ? 'wecom-waiting' : 'wecom-done');
      }
      if (job.actions.includes(actions.customers)) audit(job.id, actorId || null, 'offboarding-handoff',
        { batch: id, action: actions.customers, successorId: job.successorId, customers: transferable.map(r=>r.id),
          excluded: rows.length - transferable.length, reason });
      jobs.set(id, job);
    });
  }

  function detect(person, source, { leaderId, leaderKnown = false, eventId, eventAt, observedEpoch } = {}) {
    if (!person || person.feishu_tenant !== tenant()) return false;
    let key;
    storage.transaction(() => {
      const term = employment(person.id);
      const epoch = term?.id ?? 0;
      if ((observedEpoch !== undefined && observedEpoch !== epoch) ||
          (term && eventId && (!Number.isFinite(eventAt) || eventAt <= Date.parse(term.at)))) return;
      key = termKey(person.id, epoch);
      let job = jobs.get(key);
      if (!job) {
        if (directory.get(person.id)?.status !== 'active') return;
        const links = companyOnly ? [] : directory.wecomAccounts(person.id);
        // 先移出销售或先收到企微删除时，仍能找到本任期最后一次确属本人的绑定。
        const historical = companyOnly ? [] : storage.read(db => db.prepare(`SELECT a.corp_id AS corpId, a.user_id AS userId, a.bound_at AS boundAt,
          a.name, a.unbind_reason AS reason FROM employee_wecom_accounts a
          WHERE a.employee_id=? AND a.binding_status='verified' AND a.status='unbound'
          AND a.unbind_reason IN ('销售岗位停用','企微通讯录删除成员','confirmed_deleted','voluntary_deprecated') AND a.unbound_at>=?
          AND NOT EXISTS (SELECT 1 FROM employee_wecom_accounts b WHERE b.corp_id=a.corp_id AND b.user_id=a.user_id AND b.id>a.id)`)
          .all(person.id, term?.at || ''));
        const groups = [...links.filter(a => a.bindingStatus === 'verified'), ...historical].map(a => {
          const receipt = metadata.get('deleted-account:' + JSON.stringify([a.corpId, a.userId]));
          const deleted = ['企微通讯录删除成员','confirmed_deleted'].includes(a.reason) || Boolean(receipt?.owner === person.id && receipt.boundAt === a.boundAt);
          return { corpId:a.corpId, userId:a.userId, boundAt:a.boundAt, deleted,
            ...(a.reason === 'voluntary_deprecated' && { voluntarilyDeprecated:true }), scanned:false, contacts:[],
            name:a.name || a.userId, mode:deleted ? 'transfer' : 'reuse',
            customerIds:[], takeoverId:randomUUID(), revision:randomUUID() };
        });
        const customers = companyOnly ? [] : storage.listCustomers({ ownerId: person.id })
          .filter(row=>!row.body.tenantKey || row.body.tenantKey===tenant());
        const salesAssets = !companyOnly && (groups.length || links.length || customers.length);
        const plan = companyOnly ? [actions.session] : employeeOffboardActions(rolesFor(person), Boolean(salesAssets));
        for (const { body: lead } of customers) {
          const wx = lead.wecom;
          const group = groups.find(g => g.corpId === wx?.corpId && g.userId === wx?.memberId);
          if (group && wx.externalId && !wx.local) group.customerIds.push(lead.id);
          if (group && wx.externalId && !wx.local && !wx.removed && !group.contacts.some(c => c.id === wx.externalId)) {
            group.contacts.push({ id: wx.externalId, state: 'ready' });
          }
        }
        const cachedLeader = leaderFor(person.id);
        job = { id: person.id, epoch, name: person.name, tenant: tenant(), detected: now(), source, state: 'detected',
          needsLeader: !leaderKnown && !cachedLeader && Boolean(groups.length || customers.length), leaderId: leaderKnown ? leaderId : cachedLeader?.id,
          actions: plan, groups, customers: customers.map(row => row.id),
          assignments: customers.map(row => ({ id:row.id, ...assignment(row) })), transferred: 0 };
        if (!needsSuccessor(job)) job.needsLeader = false;
        for (const group of groups.filter(retained)) reserveAccount(storage,job,group);
        audit(person.id, null, 'offboarding-detected', { batch: key, source, eventId, actions: plan });
        directory.offboard(person.id, null, 'offboarding-revoke', { source, eventId, reason: '员工离职',
          actions: plan.filter(a => [actions.session, actions.accounts].includes(a)),
          accounts: links.map(({ corpId, userId, bindingStatus }) => ({ corpId, userId, bindingStatus })) });
        onEmploymentRevoked?.({ tenantId: job.tenant, personId: person.id, employmentEpoch: epoch });
        changeState(job, companyOnly ? 'wecom-done' : 'disabled');
      }
      jobs.set(key, job);
    });
    if (key && jobs.get(key)?.state === 'disabled') transfer(key);
    return true;
  }
  function feishuEvent(payload) {
    const { header, event } = payload || {};
    if (!header?.tenant_key || header.tenant_key !== tenant() || header.app_id !== appId() ||
      !['contact.user.deleted_v3', 'contact.user.updated_v3', 'contact.user.created_v3'].includes(header.event_type) || !header.event_id) return false;
    const obj = event?.object;
    const byUser = lookup(obj?.user_id), byOpen = lookup(obj?.open_id, 'open_id');
    if (byUser && byOpen && byUser.id !== byOpen.id) throw conflict('飞书事件中的员工标识不一致');
    const person = byUser || byOpen;
    if (!person) {
      // 入职通知只排队。身份和在职状态经公司通讯录核实后再建档，不从事件授予岗位。
      if (companyOnly || !obj) return false;
      const user = typeof obj.user_id === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(obj.user_id) ? obj.user_id : null;
      const open = typeof obj.open_id === 'string' && /^ou_[A-Za-z0-9_-]{1,125}$/.test(obj.open_id) ? obj.open_id : null;
      if (!user && !open) return false;
      const key = JSON.stringify([tenant(), appId(), user || open]);
      if (header.event_type === 'contact.user.deleted_v3' || obj.status?.is_resigned === true) {
        joins.delete(key);
        return false;
      }
      if (header.event_type !== 'contact.user.created_v3') return false;
      joins.update(key, previous => previous?.event === header.event_id ? undefined :
        { tenant: tenant(), app: appId(), event: header.event_id, user, open });
      return true;
    }
    const leaderId = lookup(obj?.leader_user_id, 'open_id')?.id || lookup(obj?.leader_user_id)?.id;
    if (header.event_type !== 'contact.user.deleted_v3' && obj.status?.is_resigned !== true) {
      // 旧的在职变更可能延迟送达，只接受晚于已确认离职的明确复职状态。
      if (person.status === 'disabled' && obj.status?.is_resigned === false &&
          Number(header.create_time) > Date.parse(person.updated_at)) directory.restoreEmployment(person.id, 'feishu-event');
      const term = employment(person.id);
      if (obj.leader_user_id !== undefined && (!term || Number(header.create_time) > Date.parse(term.at))) {
        metadata.set('leader:' + person.id, { id: leaderId || null, epoch: term?.id ?? 0 });
      }
      // Treat the callback as a hint only. A signed change may be delayed or
      // incomplete. Persist the recheck and invalidate any earlier directory read.
      if (!companyOnly && accounts.salesPolicy?.policy(tenant()).departments.length) {
        storage.transaction(() => {
          const latest = departmentChecks.get(person.id);
          if (latest?.event === header.event_id && latest.tenant === tenant()) return;
          metadata.set(readRevision(person.id), randomUUID());
          departmentChecks.set(person.id, { event: header.event_id, tenant: tenant(), app: appId(),
            epoch: term?.id ?? 0, pending: true });
        });
      }
      return false;
    }
    const receipt = 'feishu-departure:' + JSON.stringify([header.tenant_key, header.app_id, header.event_id]);
    if (metadata.get(receipt)) return true;
    const result = detect(person, 'feishu-event', { eventId: header.event_id, eventAt: Number(header.create_time),
      leaderId, leaderKnown: obj.leader_user_id !== undefined });
    metadata.set(receipt, { handledAt: now() });
    return result;
  }
  function wecomDeleted({ corpId, memberId, occurred, id: eventId }) {
    storage.transaction(() => {
      const key = 'wecom-delete:' + eventId;
      if (metadata.get(key)) return;
      supersedeReassignments(storage,now(),o => o.tenantKey === tenant() && o.corpId === corpId && o.userId === memberId);
      supersedeClaims(storage,now(),order => order.tenantKey === tenant() && order.corpId === corpId && order.userId === memberId);
      const row = storage.read(db => db.prepare(`SELECT employee_id, bound_at, status FROM employee_wecom_accounts
        WHERE corp_id=? AND user_id=? ORDER BY id DESC LIMIT 1`).get(corpId, memberId));
      if (row && directory.get(row.employee_id)?.feishu_tenant === tenant() && Math.floor(Date.parse(row.bound_at) / 1000) <= occurred) {
        if (row.status === 'active') directory.removeDirectoryAccount(row.employee_id, corpId, memberId, eventId);
        metadata.set('deleted-account:' + JSON.stringify([corpId, memberId]), { owner: row.employee_id, boundAt: row.bound_at, eventId, occurred });
        const job = jobs.get(termKey(row.employee_id, employment(row.employee_id)?.id));
        if (job) markDeleted(job, corpId, memberId, row.bound_at);
      }
      metadata.set(key, { handledAt: now() });
    });
  }

  function markDeleted(job, corpId, userId, boundAt) {
    update(jobKey(job), current => {
      if (!currentTerm(current)) return;
      const group = current.groups.find(g => g.corpId === corpId && g.userId === userId && g.boundAt === boundAt);
      if (group && !group.deleted && !group.acceptedAt) {
        if (group.takeoverId && directory.bindingOwner(corpId,userId)) return;
        const previousCount=current.customers.length;
        takeovers.includeArrivals(current,group);
        if (current.customers.length!==previousCount) changeState(current,'disabled');
        releaseReservation(storage,group);
        if (retained(group)) {
          group.mode='transfer';
          group.revision=randomUUID();
          delete group.proof;
          delete group.assignee;
          group.confirmed=false;
          current.confirmed=false;
          changeState(current,'disabled');
        }
        group.deleted = true;
        audit(job.id, null, 'offboarding-wecom-deleted', { corpId, userId, boundAt });
      }
    });
  }

  function update(id, work) {
    return storage.transaction(() => {
      const job = jobFor(id);
      work(job);
      jobs.set(id, job);
    });
  }
  function setIssue(id, issue) {
    update(id, job => {
      if (job.issue !== issue) audit(job.id, null, 'offboarding-issue', { batch: id, issue });
      job.issue = issue;
    });
  }
  function archive(job) {
    if (job.archivedAt) return;
    update(jobKey(job), current => {
      current.archivedAt = iso(now());
      audit(job.id, null, 'offboarding-archived', { batch: jobKey(job), reason: '员工复职，停止旧批次的写入及撤权重试，保留已提交的企微回执轮询' });
    });
  }
  async function processGroup(id, index, stopped) {
    const group = () => jobFor(id).groups[index];
    const personId = jobFor(id).id;
    const save = work => update(id, job => work(job.groups[index]));
    if (retained(group()) || !group().deleted || stopped()) return;
    const { corpId, userId } = group();
    function markRejected(c, code) {
      Object.assign(c,{state:'failed',result:code,checkedAt:now(),relation:'failed'});
      const key = weComCustomerId(corpId,c.id);
      const card = storage.getCustomer(key);
      const pending = card?.body.wecom?.pendingInheritance;
      if (!currentTerm(jobFor(id)) || pending?.batch !== id || pending.at !== c.submittedAt ||
          pending.from !== userId || pending.to !== c.target) return;
      storage.updateCustomer(key, lead => {
        const { pendingInheritance, ...wecom } = lead.wecom;
        return { ...lead, wecom:{...wecom,transferReview:{from:userId,to:c.target,reason:'failed'}} };
      });
    }
    const otherTerms = () => currentJobs().filter(j => j.id === personId && jobKey(j) !== id)
      .flatMap(j => j.groups.filter(g => g.corpId === corpId && g.userId === userId).map(g => ({ job: j, group: g })));
    const allowedToSubmit = () => currentTerm(jobFor(id)) && !directory.bindingOwner(corpId,userId) &&
      (policy() === 'auto' || (group().confirmed ?? jobFor(id).confirmed));
    if (!group().scanned && !allowedToSubmit()) return;
    const api = platforms.wecom(corpId);
    if (!group().scanned) {
      const rows = await pages(api, '/externalcontact/get_unassigned_list', { page_size: 100 }, 'info');
      const reusingAccount = otherTerms().some(({ job }) => job.detected < jobFor(id).detected);
      const since = Math.floor(Date.parse(employment(personId)?.at) / 1000);
      save(g => {
        for (const row of rows) {
          if (row.handover_userid === userId && row.external_userid && !g.contacts.some(c => c.id === row.external_userid)) {
            if (reusingAccount) {
              if (!Number(row.dimission_time)) throw new Error('企微未返回离职时间，无法区分该账号不同任期的客户');
              if (Number(row.dimission_time) < since) continue;
            }
            g.contacts.push({ id: row.external_userid, state: 'ready', remoteOnly:true });
          }
        }
        g.scanned = true;
      });
    }
    // 发送前先落盘接手账号。进程中断或 HTTP 回执丢失时，恢复后只查接替结果。
    const current = jobFor(id);
    const recipient = directory.get(current.successorId || '');
    const target = eligible(recipient, personId) && directory.wecomAccounts(recipient.id)
      .find(a => a.primary && a.bindingStatus === 'verified' && a.corpId === corpId)?.userId;
    if (group().contacts.some(c => c.state === 'ready') && allowedToSubmit() && !stopped()) {
      if (!target) throw new Error('接手人需要绑定同一企业的主企微号');
      const selected = [];
      save(g => {
        for (const c of g.contacts.filter(c => c.state === 'ready').slice(0,100)) {
          const row = storage.getCustomer(weComCustomerId(corpId,c.id));
          if (!row) {
            if (!c.remoteOnly || current.customers.includes(weComCustomerId(corpId,c.id))) {
              Object.assign(c,{state:'review',relation:'manual',checkedAt:now()});
              continue;
            }
            const approved = c.approved;
            const binding = directory.wecomAccounts(recipient.id).find(a => a.corpId===corpId && a.userId===target);
            if (approved && approved.successorId === recipient.id && approved.target === target && approved.boundAt === binding?.boundAt) {
              selected.push(c.id);
            } else {
              Object.assign(c,{state:'review',relation:'unmatched',checkedAt:now(),reviewKey:randomUUID()});
              delete c.approved;
            }
          } else if (!current.customers.includes(row.id) || responsibility(current,row) !== 'assigned' || row.body.wecom?.memberId !== userId ||
              row.body.wecom?.externalId !== c.id || row.body.wecom?.corpId !== corpId) {
            Object.assign(c, {state:'review',relation:'manual',checkedAt:now()});
          } else selected.push(c.id);
        }
      });
      if (selected.length) {
        const batch = new Set(selected), submittedAt = now();
        save(g => {
          for (const c of g.contacts.filter(c => batch.has(c.id))) Object.assign(c, {
            target, receiverId: recipient.id, state: 'submitted', submittedAt });
          for (const externalId of selected) {
            const lead = storage.getCustomer(weComCustomerId(corpId, externalId));
            if (lead?.body.wecom?.memberId === userId) storage.updateCustomer(lead.id, current => ({ ...current,
              wecom: { ...current.wecom, pendingInheritance: { from: userId, to: target, batch:id, at:submittedAt } } }));
          }
          audit(personId, null, 'offboarding-wecom-submit', { batch: id, action: actions.inheritance, corpId, userId, target, customers: selected });
        });
        try {
          const response = await api.post('/externalcontact/resigned/transfer_customer',
            { handover_userid: userId, takeover_userid: target, external_userid: selected }, () => {
              if (!allowedToSubmit() || directory.bindingOwner(corpId,target)?.id !== recipient.id ||
                  !eligible(directory.get(recipient.id),personId)) throw new Error('企微继承待重新核对任期和确认状态');
            });
          save(g => {
            for (const row of response.customer || []) {
              const c = g.contacts.find(c => c.id === row.external_userid && batch.has(c.id));
              if (c && row.errcode) markRejected(c,row.errcode);
            }
            audit(personId, null, 'offboarding-wecom-receipt', { batch: id, corpId, userId, target, results: response.customer || [] });
          });
        } catch (error) {
          if (Number.isInteger(error.code)) save(g => {
            for (const c of g.contacts.filter(c => batch.has(c.id))) markRejected(c,error.code);
          });
          throw error;
        }
      }
    }
    const targets = new Set(group().contacts.filter(c => c.state === 'submitted').map(c => c.target));
    for (const submittedTo of targets) {
      if (stopped()) break;
      const rows = await pages(api, '/externalcontact/resigned/transfer_result',
        { handover_userid: userId, takeover_userid: submittedTo }, 'customer');
      const results = transferResults(rows);
      const relations = new Map();
      for (const contact of group().contacts.filter(c => c.state === 'submitted' && c.target === submittedTo)) {
        if (stopped()) return;
        const result = results.get(contact.id);
        if (result?.state === 'done' && result.takeoverAt && currentTerm(jobFor(id)) &&
            storage.getCustomer(weComCustomerId(corpId,contact.id)))
          relations.set(contact.id,await verifyReceiver(api,contact.id,submittedTo));
      }
      const related = otherTerms();
      save(g => {
        const changes = [];
        for (const c of g.contacts.filter(c => c.state === 'submitted' && c.target === submittedTo)) {
          const result = results.get(c.id)?.status;
          c.checkedAt = now();
          const receipt = results.get(c.id);
          if (receipt?.state === 'ambiguous') { c.ambiguous = true; continue; }
          const overlaps = related.flatMap(({ group }) => group.contacts.filter(other =>
            other.id === c.id && other.target === c.target && other.submittedAt));
          if (overlaps.length) {
            // 平台按账号和客户返回最近的一条记录。跨任期复用同一组账号时只采信能区分任期的接替时间。
            const when = receipt?.takeoverAt / 1000;
            const next = Math.min(...overlaps.map(o => o.submittedAt).filter(at => at > c.submittedAt));
            if (!when || when < Math.floor(c.submittedAt / 1000) || when >= Math.floor(next / 1000)) {
              if (!c.ambiguous) audit(personId, null, 'offboarding-wecom-ambiguous', { batch: id, corpId, userId, externalId: c.id });
              c.ambiguous = true;
              continue;
            }
          }
          delete c.ambiguous;
          if (result === 1 && receipt.takeoverAt && receipt.takeoverAt < Math.floor(c.submittedAt/1000)*1000) {
            c.ambiguous = true; c.relation = 'stale'; continue;
          }
          if ((result == null || result === 5) && now() - c.submittedAt < 300000) continue;
          const state = result === 1 ? 'done' : result === 2 ? 'submitted' : 'failed';
          if (state === 'done' && currentTerm(jobFor(id))) {
            const customerId = weComCustomerId(corpId,c.id);
            const row = storage.getCustomer(customerId);
            const receiver = directory.bindingOwner(corpId, submittedTo);
            const binding = receiver?.wecomAccounts.find(a => a.corpId === corpId && a.userId === submittedTo && a.bindingStatus === 'verified');
            const valid = binding && c.receiverId === receiver.id && eligible(receiver,personId) &&
              Date.parse(binding.boundAt) <= c.submittedAt;
            c.takeoverAt = receipt.takeoverAt;
            c.relation = evaluateTransfer({result:receipt,card:row?.body,corp:corpId,from:userId,to:submittedTo,
              receiver:valid ? receiver : null,original:personId,tenant:tenant(),relation:relations.get(c.id),now:now(),submittedAt:c.submittedAt});
            if (c.relation === 'matched' && responsibility(jobFor(id),row) !== 'assigned') c.relation = 'manual';
            if (c.relation === 'matched' && row.body.wecom.memberId === userId) {
              storage.updateCustomer(customerId, lead => {
                const { pendingInheritance, transferReview, removedAt, removedBy, ...wecom } = lead.wecom;
                return { ...lead, wecomOwnerId:receiver.id, wecom:{ ...wecom,
                  addedMemberId:wecom.addedMemberId || wecom.memberId, memberId:submittedTo,
                  memberName:binding.name, removed:false }, events:[{ type:'wecom-inherited', actor:'企业微信',
                  at:iso(now()), memberId:submittedTo, text:'企微已确认离职客户接替', takeoverAt:c.takeoverAt },...(lead.events || [])] };
              });
            }
          }
          if (currentTerm(jobFor(id)) && (state === 'failed' || state === 'done' && c.relation !== 'matched')) {
            const customerId = weComCustomerId(corpId,c.id);
            const row = storage.getCustomer(customerId);
            const pending = row?.body.wecom?.pendingInheritance;
            if (pending?.from === userId && pending.to === submittedTo && pending.batch === id &&
                pending.at === c.submittedAt && responsibility(jobFor(id),row) === 'assigned') {
              storage.updateCustomer(customerId, lead => {
                const { pendingInheritance, ...wecom } = lead.wecom;
                return { ...lead, wecom:{...wecom, transferReview:{ from:userId,to:submittedTo,
                  reason:state === 'failed' ? receipt?.state || 'unknown' : c.relation } } };
              });
            }
          }
          if (state !== c.state || result !== c.result) {
            Object.assign(c, { state, result: result ?? 5 });
            changes.push({ externalId: c.id, status: c.result, state, relation:c.relation });
          }
        }
        if (changes.length) audit(personId, null, 'offboarding-wecom-result', { batch: id, corpId, userId, target: submittedTo, changes });
      });
    }
  }
  async function processJob(id, stopped) {
    if (busy.has(id)) return;
    busy.add(id);
    try {
      const start = jobFor(id);
      if (start.needsLeader && currentTerm(start)) {
        const [type, key] = directoryKey(directory.get(start.id));
        let leaderId = leaderFor(start.id)?.id;
        let lookupIssue;
        try {
          const user = key && await platforms.employee(key, type, tenant());
          leaderId = lookup(user?.leader_user_id, type)?.id || leaderId;
        } catch (error) { lookupIssue = message(error); }
        update(id, current => {
          if (lookupIssue) audit(start.id, null, 'offboarding-leader-lookup', { batch: id, issue: lookupIssue, cachedLeaderId: leaderId });
          current.leaderId = leaderId;
          current.needsLeader = false;
        });
      }
      transfer(id);
      const job = jobFor(id);
      if (job.state === 'disabled' || job.state === 'wecom-done') return;
      let groupError;
      if (job.actions.includes(actions.inheritance)) {
        for (let i = 0; i < job.groups.length; i++) {
          try { await processGroup(id, i, stopped); }
          catch (error) { groupError ||= error; }
        }
      }
      if (groupError) throw groupError;
      if (stopped()) return;
      update(id, current => {
        current.issue = null;
        const states = crossGroups(current).flatMap(g => g.contacts.map(c => c.state));
        changeState(current, states.includes('failed') ? 'wecom-failed' :
          current.groups.every(g => retained(g) ? g.acceptedAt : g.scanned) && states.every(s => s === 'done') ? 'wecom-done' : 'wecom-waiting');
      });
    } catch (error) {
      setIssue(id, message(error));
      if (jobFor(id).state !== 'disabled') update(id, j => changeState(j, 'wecom-failed'));
    } finally { busy.delete(id); }
  }

  // A preview must not run the offboarding workflow or update an employee's grants.
  async function inspectDepartments(employeeId) {
    const company = tenant(), app = appId();
    if (!company || !app || companyOnly) throw new RequestError(503, '请先核对公司飞书通讯录配置');
    const roster = () => accounts.members().filter(p => p.status === 'active' && p.feishu_tenant === company &&
      (!employeeId || p.id === employeeId));
    const people = roster();
    const stamp = p => JSON.stringify([p.id, p.sales_epoch, directoryKey(p), employment(p.id)?.id, metadata.get(readRevision(p.id))]);
    const initial = people.map(stamp);
    const names = new Map();
    const nameFor = id => {
      if (id === '0') return '公司直属';
      if (!names.has(id)) names.set(id, Promise.resolve().then(() => departments[id] || platforms.department(id)).catch(() => null));
      return names.get(id);
    };
    async function inspect(person) {
      const [type, id] = directoryKey(person);
      if (!id) return { person, pending: true };
      let user;
      try { user = await platforms.employee(id, type, company); }
      catch { return { person, pending: true }; }
      if (!user || user.deleted || user.status?.is_resigned) return { person, pending: true };
      const inactive = user.status?.is_frozen === true || user.status?.is_activated === false || user.status?.is_exited === true;
      const primary = verifiedDepartment(user);
      if (!primary) return { person, pending: !inactive, inactive };
      const label = await nameFor(primary);
      return { person, primary, label, departmentIds: user.department_ids, pending: false };
    }
    const rows = [];
    for (let i = 0; i < people.length; i += 4) {
      rows.push(...await Promise.all(people.slice(i,i+4).map(inspect)));
    }
    function assertCurrent() {
      if (tenant() !== company || appId() !== app || JSON.stringify(initial) !== JSON.stringify(roster().map(stamp)))
        throw new RequestError(409, '员工身份或通讯录状态已变化，请重新核对范围');
    }
    function apply() {
      for (const { person, primary, pending, inactive, departmentIds, label } of rows) {
        if (pending) continue;
        const key = 'profile:' + person.id;
        const previous = metadata.get(key) || {};
        const departmentNames = { ...previous.departmentNames };
        if (label) departmentNames[primary] = label;
        // Only department data was checked. Do not advance the full profile's freshness clock.
        metadata.set(readRevision(person.id), randomUUID());
        metadata.set(key, { ...previous, primaryDepartmentId: primary ?? null, departmentNames,
          ...(primary && { departmentIds, department: departmentNames[primary] || '部门名称待核实' }) });
        accounts.salesPolicy.observe(directory.get(person.id), primary, inactive);
      }
    }
    return { rows, assertCurrent, apply };
  }

  async function readProfile(person, { force = false, requireFresh = false } = {}) {
    if (!person || person.status !== 'active' || person.feishu_tenant !== tenant()) return;
    const key = 'profile:' + person.id;
    const previous = metadata.get(key) || {};
    const epoch = employment(person.id)?.id ?? 0;
    if (!force && (previous.epoch ?? 0) === epoch && now() - Date.parse(previous.checkedAt) < 900000) return previous;
    const [type, id] = directoryKey(person);
    if (!id) throw new Error('历史员工缺少可用于统一应用对账的飞书身份');
    // Persist before the request, including negative/failed reads and overlapping workers.
    const revisionKey = readRevision(person.id);
    const revision = randomUUID();
    const ruleVersion = accounts.salesPolicy?.policy(tenant()).version;
    metadata.set(revisionKey,revision);
    const current = () => metadata.get(revisionKey) === revision && person.feishu_tenant === tenant() &&
      (employment(person.id)?.id ?? 0) === epoch;
    const user = await platforms.employee(id, type, tenant());
    if (!current()) return requireFresh ? undefined : metadata.get(key);
    const leader = lookup(user.leader_user_id, type);
    if (user.deleted || user.status?.is_resigned === true) {
      detect(person, 'feishu-reconcile', { observedEpoch: epoch, leaderId: leader?.id || leaderFor(person.id)?.id, leaderKnown: true });
      return;
    }
    const departmentIds = user.department_ids ?? previous.departmentIds ?? [];
    const departmentNames = {};
    for (const dept of departmentIds) {
      const cacheKey = 'department:' + JSON.stringify([tenant(), dept]);
      const cached = metadata.get(cacheKey);
      let name = dept === '0' ? '公司直属' : departments[dept] || (cached && now() - cached.at < 86400000 && cached.name);
      if (!name) {
        try {
          name = await platforms.department(dept);
          metadata.set(cacheKey, { name, at: now() });
        } catch { name = previous.departmentNames?.[dept] || cached?.name; }
      }
      if (name) departmentNames[dept] = name;
    }
    const primaryDepartmentId = verifiedDepartment(user);
    const inactive = user.status?.is_frozen === true || user.status?.is_activated === false || user.status?.is_exited === true;
    const profile = { epoch, primaryDepartmentId, departmentIds, departmentNames, ...(inactive && { inactive }),
      department: Object.values(departmentNames).join('、') || previous.department || '',
      leaderId: user.leader_user_id === undefined ? previous.leaderId : leader?.id || null, checkedAt: iso(now()) };
    return storage.transaction(() => {
      if (!current() || directory.get(person.id)?.status !== 'active') return requireFresh ? undefined : metadata.get(key);
      if (user.leader_user_id !== undefined) metadata.set('leader:' + person.id, { id: leader?.id || null, epoch });
      if (!companyOnly && ruleVersion === accounts.salesPolicy?.policy(tenant()).version) {
        const check = departmentChecks.get(person.id);
        const sameAccess = directory.get(person.id).sales_epoch === person.sales_epoch;
        accounts.salesPolicy?.observe(person, primaryDepartmentId, inactive);
        if (check?.pending && sameAccess && (primaryDepartmentId || inactive) &&
            check.tenant === tenant() && check.app === appId() && check.epoch === epoch)
          departmentChecks.set(person.id, { ...check, pending: false });
      }
      metadata.set(key,profile);
      return profile;
    });
  }
  async function refreshProfile(person, options) {
    try { return await readProfile(person, options); }
    catch { return options?.requireFresh ? undefined : metadata.get('profile:' + person.id); }
  }
  async function revokePulse(job) {
    if (!platforms.revokeWorkPulse || job.pulse?.doneAt || !currentTerm(job)) return;
    try {
      const counts = await platforms.revokeWorkPulse({ tenantId: job.tenant, personId: job.id, employmentEpoch: job.epoch ?? 0, detectedAt: job.detected });
      update(jobKey(job), current => {
        current.pulse = { doneAt: iso(now()), ...counts };
        audit(job.id, null, 'offboarding-work-pulse-revoked', current.pulse);
      });
    } catch (error) {
      update(jobKey(job), current => {
        const issue = message(error);
        if (current.pulse?.issue !== issue) audit(job.id, null, 'offboarding-work-pulse-retry', { issue });
        current.pulse = { issue };
      });
    }
  }
  async function reconcile(stopped = () => false) {
    let firstError;
    for (const p of accounts.members().filter(p => p.status === 'active' && p.feishu_tenant === tenant())) {
      if (stopped()) return;
      try { await readProfile(p, { force: true }); } catch (error) { firstError ||= error; }
    }
    for (const job of currentJobs().filter(currentTerm)) for (const group of job.groups.filter(g => !g.deleted && !g.acceptedAt)) {
      if (stopped()) return;
      try { await platforms.wecom(group.corpId).get('/user/get', { userid: group.userId }); }
      catch (error) {
        if (error.code === 60111) {
          if (!group.voluntarilyDeprecated) markDeleted(job, group.corpId, group.userId, group.boundAt);
        }
        else firstError ||= error;
      }
    }
    if (firstError) throw firstError;
  }
  async function tick(stopped = () => false) {
    if (!tenant() || stopped()) return;
    if (!companyOnly) directory.retrySalesHandoffs(tenant());
    const day = dateInTimezone(now(), timezone()), key = 'reconciled:' + tenant();
    const last = metadata.get(key) || {};
    if (appId() && last.day !== day && now() >= (last.retryAt || 0) && now() >= instantForDate(day, reconcileAt(), timezone())) {
      const attempt = { ...last, lastAttemptAt: iso(now()), status: 'running' };
      metadata.set(key, attempt);
      try {
        await reconcile(stopped);
        if (!stopped()) metadata.set(key, { day, lastAttemptAt: attempt.lastAttemptAt, lastReconciledAt: iso(now()), status: 'ok' });
        else metadata.set(key, { ...attempt, status: 'interrupted' });
      }
      catch (error) {
        metadata.set(key, { ...attempt, retryAt: now() + 900000, status: 'failed', issue: message(error) });
        logger.warn('[sales-inbox] 离职对账待重试', message(error));
      }
    }
    if (!companyOnly && appId() && accounts.salesPolicy?.policy(tenant()).departments.length) {
      for (const [id, check] of departmentChecks.entries()) {
        if (stopped()) return;
        if (!check.pending || check.tenant !== tenant() || check.app !== appId()) continue;
        const person = directory.get(id);
        if (person?.status !== 'active' || person.feishu_tenant !== tenant() ||
            check.epoch !== (employment(id)?.id ?? 0)) continue;
        // Failed or superseded reads keep the request pending for the next tick.
        try { await readProfile(person, { force: true }); }
        catch { logger.warn?.('[sales-inbox] 飞书部门变更待重新核验'); }
      }
    }
    for (const job of companyOnly ? [] : currentJobs()) {
      if (stopped()) break;
      if (!currentTerm(job)) archive(job);
      await revokePulse(job);
      if (job.state !== 'wecom-done' && (currentTerm(job) || job.groups.some(g => g.contacts.some(c => c.state === 'submitted')))) {
        await processJob(jobKey(job), stopped);
      }
    }
    if (!companyOnly && appId()) await syncJoins(stopped);
  }
  async function syncJoins(stopped) {
    for (const [key, job] of joins.entries()) {
      if (stopped()) return;
      if (job.app !== appId() || job.tenant !== tenant()) continue;
      try {
        const user = await platforms.employee(job.user || job.open, job.user ? 'user_id' : 'open_id', job.tenant);
        if (stopped()) return;
        storage.transaction(() => {
          if (job.app !== appId() || job.tenant !== tenant() || joins.get(key)?.event !== job.event) return;
          if (user.deleted || user.status?.is_resigned === true) return joins.delete(key);
          if (user.status?.is_resigned !== false || user.status.is_activated !== true ||
              user.status.is_frozen || user.status.is_exited ||
              (job.user && user.user_id !== job.user) || (job.open && user.open_id !== job.open) ||
              !/^ou_[A-Za-z0-9_-]{1,125}$/.test(user.open_id || '') ||
              !/^[A-Za-z0-9_.@-]{1,128}$/.test(user.user_id || '')) return;
          const identity = { appId: job.app, tenantKey: job.tenant, userId: user.user_id, openId: user.open_id, name: user.name };
          const person = accounts.identifyCompanyFeishu(identity, { tenantKey: job.tenant }, undefined, { unassigned: true });
          if (!person?.id) return;
          if (accounts.salesPolicy?.policy(job.tenant).departments.length) {
            departmentChecks.set(person.id, { event: job.event, tenant: job.tenant, app: job.app,
              epoch: employment(person.id)?.id ?? 0, pending: true });
          }
          joins.delete(key);
        });
      } catch { logger.warn?.('[sales-inbox] 飞书入职事件待重新核验'); }
    }
  }
  const currentKey = employeeId => termKey(employeeId, employment(employeeId)?.id);
  function changeSuccessor(employeeId, nextId, actorId) {
    const id = currentKey(employeeId);
    storage.transaction(() => {
      const job = jobFor(id);
      if (now() >= job.detected + week) throw conflict('已超过修改接手人的七天期限');
      if (busy.has(id)) throw conflict('正在处理该员工的企微交接，请稍后重试');
      const person = directory.get(nextId || '');
      if (!eligible(person, employeeId)) throw conflict('请选择在职且有销售岗位权限的接手人');
      if (job.successorId === nextId) return;
      transfer(id, person, actorId);
      update(id, j => {
        j.confirmed=false;
        for (const group of crossGroups(j)) group.confirmed=false;
      });
    });
    return ok();
  }
  function confirm(employeeId, actorId) {
    const id = currentKey(employeeId);
    update(id, job => {
      if (!crossGroups(job).length) throw conflict('原号换人无需企微继承，请按工作号接管');
      if (!job.confirmed) audit(employeeId, actorId, 'offboarding-wecom-confirm', { batch: id, successorId: job.successorId });
      job.confirmed = true;
      for (const group of crossGroups(job)) group.confirmed=true;
    });
    return ok();
  }
  function retry(employeeId, actorId) {
    const id = currentKey(employeeId);
    if (busy.has(id)) throw conflict('正在处理该员工的企微交接，请稍后重试');
    update(id, job => {
      // Rechecks are query-only. A rejected, uncertain or over-capacity transfer must not be submitted again.
      for (const group of job.groups) for (const c of group.contacts) {
        if (c.target && c.submittedAt && (c.state === 'failed' || c.state === 'done' && c.relation !== 'matched')) c.state = 'submitted';
      }
      if (job.groups.some(g => g.contacts.some(c => c.state === 'submitted'))) changeState(job,'wecom-waiting');
      job.issue = null;
      audit(employeeId, actorId, 'offboarding-retry', { batch: id });
    });
    return ok();
  }
  function setSettings(value, actorId) {
    const changes = typeof value === 'string' ? { wecomInherit: value } : value;
    if (!changes || !Object.keys(changes).length || Object.keys(changes).some(k => !['wecomInherit', 'reconcileAt'].includes(k))) {
      throw new RequestError(400, '请选择有效的离职设置');
    }
    if ('wecomInherit' in changes && !['confirm', 'auto'].includes(changes.wecomInherit)) throw new RequestError(400, '企微离职继承模式有误');
    if ('reconcileAt' in changes && !validClockTime(changes.reconcileAt)) throw new RequestError(400, '对账时间须为 24 小时制时刻 HH:mm');
    storage.transaction(() => {
      settings.setMany({ offboarding: { ...settings.get('offboarding'), ...changes } });
      audit(actorId, actorId, 'offboarding-settings', changes);
    });
    return ok();
  }
  function reviewPair(corp, from, to, resigned, check, customerIds) {
    return checkPair({api:platforms.wecom(corp),pages,tenant:tenant(),corp,from,to,resigned,
      storage,directory,eligible,now,check,customerIds});
  }
  async function activeFollowers(corp, externalId) {
    const detail = await platforms.wecom(corp).detail(externalId);
    return detail.follows.map(row => row.userid);
  }
  const takeovers = createAccountTakeover({storage,directory,now,publish,eligible,jobFor,currentJobs,currentKey,
    currentTerm,update,busy,responsibility,assignment,changeState,audit,transfer});
  const {assignAccount,takeoversFor,verifyAccount,acceptAccount} = takeovers;
  return { assignAccount,takeoversFor,verifyAccount,acceptAccount, feishuEvent, wecomDeleted, reconcile, refreshProfile, inspectDepartments, tick, changeSuccessor, confirm, retry, setSettings, details, reviewPair, activeFollowers, approveUnmatched,
    list() {
      const last = metadata.get('reconciled:' + tenant()) || {};
      return { settings: { wecomInherit: policy(), reconcileAt: reconcileAt(), timezone: timezone() },
        lastReconciledAt: last.lastReconciledAt || null, lastAttemptAt: last.lastAttemptAt || null,
        reconcileStatus: last.status || 'unknown', items: currentJobs().filter(currentTerm).map(summary) };
    } };
}
