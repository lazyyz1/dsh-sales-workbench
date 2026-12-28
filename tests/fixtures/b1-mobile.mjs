import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkbenchCore } from '../../sales-inbox/core/index.mjs';
import { routeFor } from '../../sales-inbox/core/routes.mjs';
import { createMobileSessions } from '../../sales-inbox/modules/auth/mobile-sessions.mjs';
import { legacyToCrmV2 } from '../../sales-inbox/modules/crm-v2/legacy-mapping.mjs';
import { createSalesAccounts } from '../../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../../sales-inbox/store/index.mjs';

export function fixture(t, { env = {}, intakeMaster, publicOrigin, customerFacts, cloud, feishuTargets, screenshotFetch, screenshotConfig, transcribe, modelQuota,
  generateBrainTurn, fetchImpl, sandbox } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-b1-'));
  const storage = initializeWorkbench(folder);
  let clock = Date.parse('2026-12-10T02:00:00Z');
  const now = () => clock;
  const office = { employeeRoles: {} };
  const accounts = createSalesAccounts({ storage, now, office });
  const directory = accounts.directory, corp = 'wwTest', tenant = 'tenant';
  const sessions = createMobileSessions({ storage, accounts, now });
  const write = fn => storage.transaction(() => storage.read(fn));
  function employee(name, role, tenantKey = tenant, corpId = corp) {
    const p = directory.login({ userId: name, name, tenantKey, appId: 'app', openId: 'ou_' + name });
    directory.bind(p.id, { corpId, userId: name, name });
    write(db => db.prepare('INSERT INTO people_access VALUES (?,?,?)').run(p.id, JSON.stringify([role]), '[]'));
    return p;
  }
  const seller = employee('seller', 'sales_rep'), manager = employee('supervisor', 'sales_manager');
  const admin = employee('admin', 'admin'), boss = employee('boss', 'boss');
  office.employeeRoles[boss.id] = { boss: 'boss' };
  function legacyDeputy(corpId, userId, personId, until = new Date(now() + 60000).toISOString()) {
    write(db => db.prepare(`INSERT INTO wecom_account_profiles(corp_id,user_id,deputy_id,deputy_until,updated_at,updated_by)
      VALUES (?,?,?,?,?,?)`).run(corpId,userId,personId,until,new Date(now()).toISOString(),admin.id));
  }
  const core = createWorkbenchCore({ dataDir: folder, clock: { now, setInterval, clearInterval }, config: { publicOrigin, customerFacts, company: { tenantKey: tenant }, office, createFeishuLogin: () => ({ teamAppId: () => 'app' }),
    workerHome: folder, syncDaemon: false, intakeMaster, cloud, feishuTargets, transcribe, modelQuota, generateBrainTurn, sandbox, ...(screenshotFetch && { mobileAi: { enabled: true },
      screenshotVlm: { apiBaseUrl: 'https://offline.example', apiKey: 'fixture', model: 'fixture', ...screenshotConfig } }), platform: 'linux', env: Object.assign(env, { DSH_SALES_CONFIG_KEY: '54'.repeat(32) }) },
    fetch: fetchImpl ?? screenshotFetch ?? (() => { throw Error('offline test'); }) });
  t.after(async () => { await core.stop(); storage.close(); rmSync(folder, { recursive: true, force: true }); });
  function customer(id, owner = seller, extra = {}, tags = []) {
    const lead = { id, name: id, tenantKey: tenant, owner: { id: owner.id, name: owner.name },
      stage: '已跟进', events: [], wecom: { corpId: corp, memberId: owner.name, externalId: id }, ...extra };
    lead.crmV2 = { ...legacyToCrmV2({ lead, today: '2026-12-10' }).crmV2, tags };
    return storage.insertCustomer(lead);
  }
  async function http(path, { who = seller, body, status = 200 } = {}) {
    const { token } = sessions.issue(who.id, who === boss ? { sessionKind: 'boss_feishu' } :
      { sessionKind: 'sales_wecom', corpId: corp, userId: who.name });
    const url = new URL('/sales/m-api/' + path, 'https://offline.example');
    const handler = core.routes.get(routeFor(url.pathname).path);
    const res = await handler(new Request(url, { method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  }
  return { core, corp, folder, office, legacyDeputy, accounts, sessions, seller, admin, manager, boss, employee, directory, storage, customer, http, write, now, advance: ms => { clock += ms; } };
}
