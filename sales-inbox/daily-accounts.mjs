import { dailyMetrics, dealRegistrationTime } from './daily-metrics.mjs';
import { summarizeConfirmedDeals } from './customer-deals.mjs';

export const otherDailyAccountId = 'WA-other';
const component = value => encodeURIComponent(value).replaceAll('-', '%2D');
export const dailyAccountId = (corp, user) => corp && user ? 'WA-' + component(corp) + '-' + component(user) : otherDailyAccountId;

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
  for (const p of readRows('people', 'SELECT id,feishu_tenant FROM people WHERE feishu_tenant IS NOT NULL'))
    ownerTenants.set(p.id, p.feishu_tenant);
  for (const key of ownerTenants.values()) knownTenants.add(key);
  const bindings = readRows('employee_wecom_accounts', `SELECT corp_id,user_id,name,status,employee_id FROM employee_wecom_accounts
    ORDER BY (status='active'), id`);
  for (const b of bindings) {
    const key = ownerTenants.get(b.employee_id);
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
  let legacyTenantsLoaded = false;
  return { accounts, includes(lead) {
    const account = accounts.get(dailyAccountId(lead.wecom?.corpId, lead.wecom?.memberId));
    const ownerTenant = ownerTenants.get(lead.owner?.id);
    const key = lead.tenantKey ?? ownerTenant ?? account?.tenant;
    if (key != null) return key === tenant && (!account?.tenant || account.tenant === tenant);
    if (!legacyTenantsLoaded) {
      // Only legacy cards without a tenant or a known owner need the tenant-to-corp inventory.
      for (const row of db.prepare(`SELECT DISTINCT body->>'$.wecom.corpId' AS corp, body->>'$.tenantKey' AS tenant
        FROM customers WHERE body->>'$.tenantKey' IS NOT NULL`).all()) remember(row.corp, row.tenant);
      legacyTenantsLoaded = true;
    }
    const keys = corpTenants.get(lead.wecom?.corpId);
    return keys ? keys.size === 1 && keys.has(tenant) : knownTenants.size === 1 && knownTenants.has(tenant);
  } };
}

export function dailyAccountPreview({ date, today, window, rosterStart, leads, directory, visible = () => true,
  additions = new Map(), recordings, screenshots = [], deals = [] }) {
  const screenshotsByCustomer = Map.groupBy(screenshots, b => b.customerId);
  const inDay = value => {
    const at = new Date(value).getTime();
    return at >= window.start && at < window.end;
  };
  const byCustomer = Map.groupBy(deals.filter(d => d.status === 'confirmed' && inDay(dealRegistrationTime(d))), d => d.customerId);
  const groups = new Map();
  for (const lead of new Map(leads.map(lead => [lead.id, lead])).values()) {
    const rawId = dailyAccountId(lead.wecom?.corpId, lead.wecom?.memberId);
    const account = directory.accounts.get(rawId);
    if (directory.includes && !directory.includes(lead)) continue;
    const id = account?.ignored ? otherDailyAccountId : rawId;
    if (!visible(id, id === otherDailyAccountId ? undefined : account)) continue;
    const at = new Date(lead.wecom?.addedAt || lead.enteredAt).getTime();
    const fact = additions.get(lead.id);
    const added = fact ? fact.today : at >= window.start && at < window.end;
    const recent = fact ? fact.recent : at >= rosterStart && at < window.end;
    const communicated = screenshotsByCustomer.get(lead.id)?.some(b => b.corpId && b.corpId === lead.wecom?.corpId);
    const phoneCalls = (recordings?.(lead) || []).filter(r => !r.revokedAt && inDay(r.uploadedAt)).length;
    const sales = byCustomer.get(lead.id) || [];
    if (!(recent && id !== otherDailyAccountId || added || communicated || phoneCalls || sales.length)) continue;
    if (!groups.has(id)) groups.set(id, { id, name: id === otherDailyAccountId ? '其他来源' :
      account?.alias || account?.name || lead.owner?.name || lead.wecom.memberId,
      wechatAdded: 0, communicationConfirmed: 0, phoneCalls: 0, sales: 0, payments: 0, saleAmount: 0, paymentAmount: 0,
      newLeads: 0, appointmentConfirmed: 0, diagnosisConfirmed: 0 });
    const row = groups.get(id);
    row.wechatAdded += Number(Boolean(added));
    row.communicationConfirmed += Number(Boolean(communicated));
    row.phoneCalls += phoneCalls;
    const money = summarizeConfirmedDeals(sales);
    row.sales += money.count;
    row.payments += money.payments;
    row.saleAmount += Math.round(money.amount * 100);
    row.paymentAmount += Math.round(money.paid * 100);
  }
  const rows = [...groups.values()].sort((a,b) => a.id.localeCompare(b.id));
  const totals = Object.fromEntries([...dailyMetrics.map(m => m.id), 'payments', 'newLeads', 'appointmentConfirmed',
    'diagnosisConfirmed'].map(key => [key, rows.reduce((sum, row) => sum + row[key], 0)]));
  for (const row of [...rows, totals]) {
    row.saleAmount /= 100;
    row.paymentAmount /= 100;
  }
  return { date, today, window, metrics: dailyMetrics, rows, totals, reviews: [], appointments: [], diagnoses: [],
    coverage: { sale: { missing: false }, payment: { missing: false } }, availableDates: [date] };
}
