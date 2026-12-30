import { waitingCustomers } from './wecom-takeovers.mjs';
import { recordOperator } from './daily-account-access.mjs';
import { dealOperators, dailyMetrics, dealRegistrationTime, effectiveCommunications } from './daily-metrics.mjs';
import { summarizeConfirmedDeals } from './customer-deals.mjs';
import { dailyAccountId, otherDailyAccountId } from './business-ownership.mjs';
import { customerAcquisitions, countAcquisitions, emptyAcquisitions, ownershipConflicts } from './daily-acquisitions.mjs';

export { dailyAccountId, otherDailyAccountId };

// Person metrics and account uploads use different keys. Keep legacy person
// status until the first account receipt, then require all busy accounts.
export function dailyStatuses(activity, accounts = []) {
  const status = row => row.dailyStatus || (row.receipt?.mode === 'withdrawn' ? '已撤回'
    : row.syncState === 'synced' || row.receipt ? '已上传' : row.hasBusiness ? '待上传' : '无业务');
  const result = new Map(activity.map(row => [row.id, status(row)]));
  for (const [id, rows] of Map.groupBy(accounts, row => row.employeeId)) {
    if (!id || !rows.some(row => row.receipt || row.syncState === 'synced')) continue;
    const states = rows.filter(row => row.hasBusiness || row.receipt || row.syncState === 'synced').map(status);
    const pending = states.find(value => !['已上传', '已手动锁定'].includes(value));
    result.set(id, pending || (states.every(value => value === '已手动锁定') ? '已手动锁定' : '已上传'));
  }
  return result;
}

// The latest binding, queue state and alias are independent. A profile can outlive a binding.
export function dailyAccountDirectory(db, tenant, configuredCorp) {
  const accounts = new Map(), ownerTenants = new Map(), corpTenants = new Map();
  if (!tenant) return { accounts, includes: () => false };
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  const readRows = (table, query) => tables.has(table) ? db.prepare(query).all() : [];
  const knownTenants = new Set();
  const remember = (corp, key) => {
    if (key) knownTenants.add(key);
    if (!corp || !key) return;
    if (!corpTenants.has(corp)) corpTenants.set(corp, new Set());
    corpTenants.get(corp).add(key);
  };
  remember(configuredCorp, tenant);
  const holders = new Set();
  for (const p of readRows('people', 'SELECT * FROM people WHERE feishu_tenant IS NOT NULL')) {
    ownerTenants.set(p.id, p.feishu_tenant);
    if (p.feishu_tenant === tenant && !p.placeholder && !p.sales_removed && !p.roster_dismissed &&
        (!p.status || p.status === 'active')) holders.add(p.id);
  }
  for (const key of ownerTenants.values()) knownTenants.add(key);
  const bindings = readRows('employee_wecom_accounts', `SELECT * FROM employee_wecom_accounts
    ORDER BY (status='active'), id`);
  const tenures = Map.groupBy(bindings, b => dailyAccountId(b.corp_id,b.user_id));
  for (const b of bindings) {
    const key = ownerTenants.get(b.employee_id);
    b.tenant = key;
    remember(b.corp_id, key);
    accounts.set(dailyAccountId(b.corp_id,b.user_id), { tenant: key, name: b.name,
      employeeId: b.status === 'active' ? b.employee_id : null });
  }
  for (const u of readRows('unclaimed_wecom_accounts', 'SELECT * FROM unclaimed_wecom_accounts')) {
    remember(u.corp_id, u.tenant_key);
    const id = dailyAccountId(u.corp_id,u.user_id), binding = accounts.get(id);
    accounts.set(id, { ...binding, tenant: binding?.employeeId ? binding.tenant : u.tenant_key || binding?.tenant,
      name: binding?.employeeId ? binding.name : u.name, ignored: Boolean(u.ignored) });
  }
  for (const p of readRows('wecom_account_profiles', 'SELECT corp_id,user_id,display_name FROM wecom_account_profiles WHERE display_name IS NOT NULL')) {
    const id = dailyAccountId(p.corp_id,p.user_id);
    accounts.set(id, { ...accounts.get(id), alias: p.display_name });
  }
  // 旧客户卡没有租户也没有已知负责人时，靠企业→租户清单判断。必须在本次读库期间查完：
  // 返回的 includes 会在 storage.read 结束、连接关闭之后才被调用。
  if (tables.has('customers')) {
    for (const row of db.prepare(`SELECT DISTINCT body->>'$.wecom.corpId' AS corp, body->>'$.tenantKey' AS tenant
      FROM customers WHERE body->>'$.tenantKey' IS NOT NULL`).all()) remember(row.corp, row.tenant);
  }
  const waiting = new Set(waitingCustomers(db,tenant).keys());
  const conflicts = ownershipConflicts(db, tables, tenant, [configuredCorp], waiting);
  return { accounts, tenures, waiting, conflicts, held: id => holders.has(id), includes(lead) {
    const account = accounts.get(dailyAccountId(lead.wecom?.corpId, lead.wecom?.memberId));
    const ownerTenant = ownerTenants.get(lead.owner?.id);
    const key = lead.tenantKey ?? ownerTenant ?? account?.tenant;
    if (key != null) return key === tenant && (!account?.tenant || account.tenant === tenant);
    const keys = corpTenants.get(lead.wecom?.corpId);
    return keys ? keys.size === 1 && keys.has(tenant) : knownTenants.size === 1 && knownTenants.has(tenant);
  } };
}

export function dailyAccountPreview({ date, today, window, rosterStart, leads, directory, visible, companyRollup = !visible,
  acquisition, recordings, screenshots=[], tenant, focusFor, deals = [], receiptIds, receipt, dealAccess, onDeal, operators = new Map() }) {
  const acquisitions = emptyAcquisitions();
  const handled = (id, owner, at) => recordOperator(operators, directory, id, owner, at);
  const inDay = value => {
    const at = new Date(value).getTime();
    return at >= window.start && at < window.end;
  };
  const byCustomer = Map.groupBy(deals.filter(d => inDay(dealRegistrationTime(d))), d => d.customerId);
  const groups = new Map();
  const candidates = new Set(receiptIds ?? [...directory.accounts.keys(), otherDailyAccountId]);
  function inScope(id) {
    const account = directory.accounts.get(id);
    return (!tenant || !account?.tenant || account.tenant === tenant) && (!visible || visible(id, account));
  }
  function rowFor(id, fallback) {
    const account = directory.accounts.get(id);
    if (!groups.has(id)) groups.set(id, { id, name: id === otherDailyAccountId ? '其他来源' :
      account?.alias || account?.name || fallback || id,
      wechatAdded: 0, communicationConfirmed: 0, phoneCalls: 0, sales: 0, payments: 0, saleAmount: 0, paymentAmount: 0,
      newLeads: 0, appointmentConfirmed: 0, diagnosisConfirmed: 0 });
    return groups.get(id);
  }
  const shots=Map.groupBy(screenshots,s=>s.customerId);
  const focus={saPipeline:0,saTeachers:0};
  for (const lead of new Map(leads.map(lead => [lead.id, lead])).values()) {
    const rawId = dailyAccountId(lead.wecom?.corpId, lead.wecom?.memberId);
    const account = directory.accounts.get(rawId);
    if (tenant && lead.tenantKey && lead.tenantKey !== tenant) continue;
    if (directory.includes && !directory.includes(lead)) continue;
    const id = account?.ignored ? otherDailyAccountId : rawId;
    const name = lead.owner?.name || lead.wecom?.memberId;
    // 成交按确认时的号单独验权和归账，不能先按客户当前号过滤。
    for (const deal of byCustomer.get(lead.id) || []) {
      const saleId = deal.wecomAccountId || id;
      if (!receiptIds) candidates.add(saleId);
      if (deal.status !== 'confirmed' || !inScope(saleId)) continue;
      for (const owner of dealOperators(deal)) handled(saleId, owner, dealRegistrationTime(deal));
      if (dealAccess && !dealAccess(lead)) continue;
      onDeal?.(lead, deal, saleId);
      const row = rowFor(saleId, saleId === id ? name : deal.ownerName);
      const money = summarizeConfirmedDeals([deal]);
      row.sales += money.count;
      row.payments += money.payments;
      row.saleAmount += Math.round(money.amount * 100);
      row.paymentAmount += Math.round(money.paid * 100);
    }
    // 明细请求复用上述分组与分币累加，不需要读取录音、获客或其他日报来源。
    if (onDeal) continue;
    if (inScope(id) && focusFor?.(lead)) {
      focus.saPipeline++;
      if (lead.crmV2.identity==='teacher') focus.saTeachers++;
    }
    const result = customerAcquisitions(lead, acquisition, window, date);
    const originalId = r => {
      const key = dailyAccountId(r.corp, r.member);
      return directory.accounts.get(key)?.ignored ? otherDailyAccountId : key;
    };
    for (const r of result.actual) {
      const workId = originalId(r);
      if (inScope(workId)) handled(workId, r.owner, r.ms);
    }
    countAcquisitions(acquisitions, result, r => inScope(originalId(r)));
    if (result.winner) {
      const first = originalId(result.winner);
      if (inScope(first)) {
        const row = rowFor(first, first === id ? name : result.winner.member);
        row.wechatAdded++;
        (row.acquisitionRefs ??= []).push(result.winner.ref);
      }
    }
    for (const r of result.external) {
      if (r.ms < rosterStart || r.ms >= window.end) continue;
      const recent = originalId(r);
      if (recent !== otherDailyAccountId && inScope(recent)) rowFor(recent, recent === id ? name : r.member);
    }
    const communications = effectiveCommunications(lead, recordings, inDay, undefined, shots.get(lead.id)).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
    for (const [index,event] of communications.entries()) {
      const workId = originalId({corp:lead.wecom?.corpId,member:event.member});
      if (!inScope(workId)) continue;
      handled(workId, event.ownerId, event.at);
      if (index === 0 || event.recording) {
        const row = rowFor(workId,workId === id ? name : event.member);
        if (!index) row.communicationConfirmed++;
        if (event.recording) row.phoneCalls++;
      }
    }
    if (!inScope(id)) continue;
    if (directory.waiting?.has(lead.id)) acquisitions.takeoverHeld++;
    else if (directory.conflicts?.has(lead.id)) {
      if (companyRollup) acquisitions.conflictHeld++;
    }
    else if (directory.held ? directory.held(lead.owner?.id) : lead.owner?.id && !lead.owner.id.startsWith('unclaimed-'))
      acquisitions.held++;
    else acquisitions.unclaimedHeld++;
    acquisitions.pending += result.pending;
    if (!receiptIds) candidates.add(id);
  }
  // 最后一笔业务撤销后仍要用原同步键把已上传行清零。
  if (receipt) for (const id of candidates) {
    if (groups.has(id) || !inScope(id)) continue;
    const prior = receipt(id, date);
    if (prior) rowFor(id, prior.confirmedFields?.销售);
  }
  const rows = [...groups.values()].sort((a,b) => a.id.localeCompare(b.id));
  for (const row of rows) {
    row.acquisitionRefs?.sort();
    if (operators.get(row.id)?.people.size > 1) row.mixedOperators = true;
  }
  const totals = Object.fromEntries([...dailyMetrics.map(m => m.id), 'payments', 'newLeads', 'appointmentConfirmed',
    'diagnosisConfirmed'].map(key => [key, rows.reduce((sum, row) => sum + row[key], 0)]));
  if (focusFor) Object.assign(totals,focus);
  for (const row of [...rows, totals]) {
    row.saleAmount /= 100;
    row.paymentAmount /= 100;
  }
  return { date, today, window, acquisitions, metrics: dailyMetrics, rows, totals, reviews: [], appointments: [], diagnoses: [],
    coverage: { sale: { missing: false }, payment: { missing: false } }, availableDates: [date] };
}
