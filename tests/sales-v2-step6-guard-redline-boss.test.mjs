import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScreenshotService } from '../sales-inbox/modules/evidence-guard/screenshots.mjs';
import { startAlertDeliveryLoop } from '../sales-inbox/modules/evidence-guard/alert-delivery.mjs';
import { createIntakeHostSync } from '../sales-inbox/modules/intake-master/host-sync.mjs';
import { createAccountHealthMonitor } from '../sales-inbox/modules/evidence-guard/account-health.mjs';
import { createIntakeConsumer } from '../sales-inbox/modules/intake-master/consumer.mjs';
import { createRedlineService, scanTextRedlines } from '../sales-inbox/modules/evidence-guard/redline.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { weComCustomerId, WECOM_DELETE_TRANSFER_SOURCE } from '../sales-inbox/modules/shared/contracts.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { bossSalesPath, salesBoardProjection } from '../sales-inbox/platform/boss-board.mjs';
import { collectSalesBoardV2Signals } from '../sales-inbox/platform/boss-board-v2-signals.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createFeishuCardCallback } from '../sales-inbox/feishu-card-callback.mjs';
import { createFeishuCardEvents } from '../sales-inbox/store/feishu-card-events.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { fakeClock, memoryStorage, signedEventRequest } from './fixtures/feishu-bot-offline.mjs';

const tenantKey = 'tenant-step6';
const corpId = 'wwStep6';
const hour = 3600000;
const day = 24 * hour;
const at = Date.parse('2026-12-07T02:00:00+08:00');
const scope = { tenantKey, corpId, customerId: weComCustomerId(corpId, 'ext1'), ownerId: 'seller' };
const manager = actorContext('supervisor', 'sales_manager', null, {
  tenantId: tenantKey, teamIds: ['east'], teamsFor: id => id === 'seller' ? ['east'] : ['west'],
});
function database(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return db;
}

test('account age gates, hourly and daily limits, escalation and owner/corp filters', async t => {
  const db = database(t);
  const clock = fakeClock(at);
  const alerts = [];
  const monitor = createAccountHealthMonitor(db, { now: clock.now, onAlert: snapshot => {
    assert.equal(db.isTransaction, false);
    alerts.push([snapshot.userid, snapshot.status]);
  } });
  function add(userid, count) {
    let row;
    for (let i = 0; i < count; i++) row = monitor.recordEvent({ corpId, userid, type: i % 2 ? 'added' : 're_added' });
    return row;
  }
  const warm = { corpId, userid: 'warm', registeredAt: at - 29 * day };
  assert.equal(monitor.registerAccount(warm).isWarming, true);
  assert.equal(add('warm', 19).status, 'healthy');
  assert.equal(add('warm', 1).alertReasons[0].code, 'warming_daily_limit');
  monitor.registerAccount({ corpId, userid: 'mature', registeredAt: at - 30 * day });
  assert.equal(add('mature', 19).status, 'healthy');
  assert.equal(add('mature', 1).alertReasons[0].code, 'mature_hourly_limit');
  assert.equal(add('mature', 59).status, 'warning');
  clock.jump(hour);
  const daily = add('mature', 1);
  assert.equal(daily.hourlyAdded, 1);
  assert.equal(daily.dailyAdded, 80);
  assert.equal(daily.alertReasons[0].code, 'mature_daily_limit');
  assert.equal(monitor.registerAccount({ corpId, userid: 'unknown' }).ageUnknown, true);
  assert.equal(add('unknown', 81).status, 'healthy');
  await monitor.retryPendingAlerts();
  assert.deepEqual(alerts, [['warm', 'warning'], ['mature', 'warning'], ['mature', 'danger']]);
  assert.equal(monitor.summarize().warmingAccounts, 1);
  assert.equal(monitor.summarize().unknownAgeAccounts, 1);
  assert.equal(monitor.summarize({ corpIds: [corpId], allowedUserIds: ['mature'] }).riskyAccounts, 1);
  assert.equal(monitor.summarize({ corpIds: [], allowedUserIds: ['warm'] }).totalAccounts, 0);
  assert.equal(monitor.summarize({ allowedUserIds: [] }).alerts.length, 0);
  const custom = createAccountHealthMonitor(db, { now: clock.now, thresholds: { newAccountDailyLimit: 1 } });
  custom.registerAccount({ ...warm, userid: 'custom' });
  assert.equal(custom.recordEvent({ corpId, userid: 'custom', type: 'added' }).status, 'warning');
});

test('single-delete ratio spans business midnight, expires at 24h, and ignores transfer deletes', async t => {
  const clock = fakeClock(Date.parse('2026-12-07T23:58:00+08:00'));
  const alerts = [];
  const monitor = createAccountHealthMonitor(database(t), { now: clock.now, onAlert: row => alerts.push(row.status) });
  let seq = 0;
  const event = (type, source) => monitor.recordEvent({ corpId, userid: 'seller', externalId: 'external' + ++seq, type, source });
  for (let i = 0; i < 40; i++) event('added');
  for (let i = 0; i < 5; i++) event('deleted_by_customer');
  assert.equal(event('deleted_by_customer').status, 'healthy'); // Exactly 15%.
  clock.jump(3 * 60000);
  for (let i = 0; i < 6; i++) {
    assert.equal(event('transfer_deleted').dailyDeletedByStaff, 0);
    assert.equal(event('deleted_by_staff', WECOM_DELETE_TRANSFER_SOURCE).dailyDeletedByStaff, 0);
  }
  assert.deepEqual(alerts, []);
  const spike = event('deleted_by_customer');
  assert.equal(spike.dailyAdded, 0);
  assert.equal(spike.hourlyAdded, 0);
  assert.equal(spike.dailyDeletedByCustomer, 1);
  assert.equal(spike.singleDeleteRate, 7 / 40);
  assert.equal(spike.alertReasons[0].code, 'single_delete_spike');
  await monitor.retryPendingAlerts();
  assert.deepEqual(alerts, ['danger']);
  clock.jump(day);
  assert.equal(monitor.summarize().riskyAccounts, 0);
  const fresh = event('added');
  assert.equal(fresh.dailyDeletedByCustomer, 0);
  assert.equal(fresh.dailyAdded, 1);
  for (let i = 0; i < 4; i++) assert.equal(event('deleted_by_customer').status, 'healthy');
  assert.equal(event('deleted_by_customer').status, 'danger');
  for (let i = 0; i < 4; i++) event('deleted_by_staff');
  assert.ok(event('deleted_by_staff').alertReasons.some(reason => reason.code === 'staff_bulk_delete'));
});

test('L1 matches outbound risk phrases and preserves only a masked excerpt', () => {
  for (const [text, category] of [
    ['加我的个人微信 abcPrivate', 'private_contact'], ['联系我：13812345678', 'private_contact'],
    ['扫这个个人收款码', 'private_payment'], ['我的卡号 6222 0200 0000 1234', 'private_payment'],
    ['私人支付宝转账', 'private_payment'], ['我们包过', 'illegal_promise'], ['100％退款', 'illegal_promise'],
    ['稳赚不赔', 'illegal_promise'], ['100%拿结果', 'illegal_promise'], ['保本保收益', 'illegal_promise'],
    ['你是个蠢货', 'service_attitude'],
  ]) {
    const { hits } = scanTextRedlines(text);
    assert.deepEqual(hits.map(row => [row.level, row.category]), [[category === 'service_attitude' ? 'P1' : 'P0', category]]);
    assert.doesNotMatch(JSON.stringify(hits), /13812345678|abcPrivate|6222 0200/);
  }
  assert.match(scanTextRedlines('手机号：13812345678').hits[0].quoteRedacted, /138\*{4}5678/);
  assert.deepEqual(scanTextRedlines('订单编号 13812345678，请在企业微信查看进度').hits, []);
  assert.deepEqual(scanTextRedlines('我们不承诺包过，禁止使用个人收款码').hits, []);
  assert.equal(scanTextRedlines('宣传上不能说包过，但我保证包过').hits.length, 1);
});

test('redlines use scoped current evidence, versioned commands, and post-commit notifications', async t => {
  const db = database(t);
  const evidenceStore = createEvidenceStore(db);
  const notified = [];
  const service = createRedlineService(db, { evidenceStore, onAlertCreated: row => {
    assert.equal(db.isTransaction, false);
    notified.push(row.id);
  } });
  const evidence = { ...scope, id: 'e1', source: 'wecom_archive', nativeId: 'native1', version: 1,
    direction: 'outgoing', content: '包过，扫个人收款码' };
  evidenceStore.appendMessages([evidence]);
  const scan = row => service.scanAndCreate({ ...scope, evidence: row });
  assert.deepEqual(scan({ ...evidence, direction: 'incoming' }), []);
  assert.deepEqual(scan({ ...evidence, revokedAt: 'yesterday' }), []);
  const [first, second] = scan(evidence);
  assert.deepEqual(scan(evidence), []);
  await service.retryPendingAlerts();
  assert.deepEqual(notified, [first.id, second.id]);
  service.attachCardMessage(first.id, 'om_correct');
  const options = { actor: manager, tenantKey, alertId: first.id, expectedVersion: 1, expectedEvidenceVersion: 1, action: 'confirm' };
  const resolve = changes => service.resolveAlert({ ...options, ...changes });
  const rep = actorContext('seller', 'sales_rep', null, { tenantId: tenantKey });
  const outsider = actorContext('outsider', 'sales_manager', null, { tenantId: tenantKey, teamIds: ['west'], teamsFor: () => ['east'] });
  for (const actor of [rep, { ...manager, tenantId: undefined }, { ...manager, tenantId: 'elsewhere' }]) {
    assert.throws(() => resolve({ actor }), { status: 403, code: 'FORBIDDEN_SCOPE' });
  }
  assert.equal(service.listAlerts({ tenantKey, actor: outsider }).length, 2);
  assert.throws(() => resolve({ actor: outsider, expectedVersion: 2 }), { status: 409, code: 'VERSION_CONFLICT' });
  assert.throws(() => resolve({ actor: outsider, messageId: 'om_correct' }), { status: 403 });
  assert.throws(() => resolve({ actor: { ...manager, tenantId: 'elsewhere' }, tenantKey: 'elsewhere' }), { status: 404 });
  assert.equal(service.listAlerts({ tenantKey, actor: manager }).length, 2);
  assert.throws(() => resolve({ messageId: 'om_wrong' }), { status: 403 });
  assert.throws(() => resolve({ action: 'ignore' }), { status: 400 });
  assert.throws(() => resolve({ expectedEvidenceVersion: 2 }), { status: 409, code: 'EVIDENCE_REVOKED' });
  assert.throws(() => resolve({ expectedVersion: 2 }), { status: 409, code: 'VERSION_CONFLICT' });
  const done = resolve({ messageId: 'om_correct', note: '已复核' });
  assert.deepEqual([done.status, done.version, done.resolvedBy, done.resolvedNote], ['confirmed', 2, 'supervisor', '已复核']);
  assert.throws(() => resolve({}), { status: 409, code: 'ALREADY_RESOLVED' });
  evidenceStore.revokeByNativeId(evidence);
  assert.throws(() => resolve({ alertId: second.id }), { status: 409, code: 'EVIDENCE_REVOKED' });
  assert.deepEqual(scan(evidence), []);
});

test('红线列表按权限和等级取前 50 条，最多 200 条，并返回同租户员工姓名', t => {
  const storage = memoryStorage(t);
  const db = storage.read(db => db);
  const directory = createSalesAccounts({ storage }).directory;
  const person = (userId, name, tenant = tenantKey) => directory.login({
    tenantKey: tenant, appId: 'app', openId: 'ou_' + userId, userId, name,
  }).id;
  const owner = person('seller', '销售甲');
  const reviewer = person('reviewer', '主管乙');
  const foreign = person('foreign', '其他租户员工', 'other');
  const actor = actorContext(reviewer, 'sales_manager', null, {
    tenantId: tenantKey, teamIds: ['east'], teamsFor: id => id === owner ? ['east'] : [],
  });
  const service = createRedlineService(db, { evidenceStore: createEvidenceStore(db) });
  const insert = db.prepare(`INSERT INTO redline_alerts
    (id,tenant_key,corp_id,customer_id,owner_id,level,category,evidence_id,quote_redacted,reason,created_at)
    VALUES (?,?,?,?,?,?,'rule',?,'','',?)`);
  const add = (id, level, offset, ownerId = owner) =>
    insert.run(id, tenantKey, corpId, scope.customerId, ownerId, level, id, new Date(at + offset).toISOString());
  add('old', 'P0', 0);
  add('hidden', 'P0', 100, 'outside');
  db.prepare("UPDATE redline_alerts SET tenant_key='other' WHERE id='hidden'").run();
  for (let i = 1; i <= 60; i++) add('p1-' + i, 'P1', i, i === 60 ? 'outside' : owner);
  const list = options => service.listAlerts({ tenantKey, actor, ...options });
  const page = list({ limit: 50 });
  assert.equal(page.length, 50);
  assert.deepEqual(page.map(row => row.id), ['old', ...Array.from({ length: 49 }, (_, i) => 'p1-' + (60 - i))]);
  assert.deepEqual(list({ ownerId: 'outside' }).map(row => row.id), ['p1-60']);
  assert.deepEqual(list(), page);
  assert.deepEqual([page[0].ownerId, page[0].ownerName, page[0].resolvedBy, page[0].resolvedByName],
    [owner, '销售甲', null, '']);
  db.prepare("UPDATE redline_alerts SET status='confirmed', resolved_by=? WHERE id='old'").run(reviewer);
  const [resolved] = list({ status: 'confirmed' });
  assert.deepEqual([resolved.resolvedBy, resolved.resolvedByName], [reviewer, '主管乙']);
  db.prepare("UPDATE redline_alerts SET resolved_by=? WHERE id='old'").run(foreign);
  assert.equal(list({ status: 'confirmed' })[0].resolvedByName, '');
  add('other', 'custom', 1000);
  for (let i = 0; i < 140; i++) add('p2-' + i, 'P2', 200);
  const full = list({ limit: 201 });
  assert.equal(full.length, 200);
  assert.ok(full.slice(0, 60).every(row => row.level === 'P1'));
  assert.deepEqual(full.slice(60).map(row => row.id), Array.from({ length: 140 }, (_, i) => 'p2-' + i).sort());
});

test('signed redline clicks share the resolve transaction and bind every command field to the receipt', async t => {
  const storage = memoryStorage(t);
  const db = storage.read(db => db);
  const evidenceStore = createEvidenceStore(db);
  const service = createRedlineService(db, { evidenceStore });
  const evidence = { ...scope, id: 'e1', content: '包过', direction: 'outgoing', source: 'wecom_archive' };
  evidenceStore.insertMessage(evidence);
  const [row] = service.scanAndCreate({ ...scope, evidence });
  service.attachCardMessage(row.id, 'om_alert');
  const commands = [];
  const encryptKey = 'fixture-key';
  const handle = createFeishuCardCallback({ readConfig: () => ({ notify: { cardCallback: { enabled: true, encryptKey, verificationToken: 'v' } } }),
    companyIdentity: () => ({ tenantKey }), appId: () => 'cli_step6', now: () => at,
    processEvent: createFeishuCardEvents(storage, { warn() {} }), onRedlineResolve(command) {
      assert.equal(db.isTransaction, true);
      commands.push(command);
      return service.resolveAlert({ ...command, actor: manager, action: command.decision });
    } });
  const decision = { action: 'redline-resolve', alertId: row.id, expectedVersion: 1, expectedEvidenceVersion: 1, decision: 'remediate' };
  function click(changes = {}, eventId = 'event1', key = encryptKey) {
    const raw = Buffer.from(JSON.stringify({ schema: '2.0', header: { token: 'v', app_id: 'cli_step6', tenant_key: tenantKey,
      event_type: 'card.action.trigger', event_id: eventId }, event: { operator: { open_id: 'ou_supervisor', tenant_key: tenantKey },
      action: { value: { ...decision, ...changes } }, context: { open_message_id: 'om_alert' } } }));
    return handle(signedEventRequest(raw, { at, encryptKey: key }));
  }
  await assert.rejects(click({}, 'bad-signature', 'wrong'), { status: 403 });
  const response = await (await click()).json();
  assert.equal(response.toast.type, 'success');
  assert.deepEqual(await (await click()).json(), response);
  for (const change of [{ decision: 'dismiss' }, { expectedVersion: 2 }, { expectedEvidenceVersion: 2 }, { alertId: 'other' }])
    await assert.rejects(click(change), { status: 409 });
  assert.deepEqual(commands, [{ tenantKey, appId: 'cli_step6', operatorOpenId: 'ou_supervisor', messageId: 'om_alert',
    alertId: row.id, expectedVersion: 1, expectedEvidenceVersion: 1, decision: 'remediate', eventId: 'event1' }]);
  await assert.rejects(click({}, 'second-event'), { status: 409, code: 'ALREADY_RESOLVED' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM feishu_card_events').get().n, 1);
  assert.equal(service.listAlerts({ tenantKey, actor: manager, status: 'remediated' })[0].version, 2);
});

test('v2 sales signals append exactly eight metrics and safe alerts to the legacy board', t => {
  const args = { daily: { aggregate: () => ({ reports: [{ firstResponseSamples: [], activity: [],
    preview: { totals: { wechatAdded: 7 }, coverage: {} } }], people: [], focus: [{ id: 'focus' }] }) },
    collection: () => [], quality: () => [], scoped: id => id === 'seller', at, dates: ['2026-12-07'],
    profile: { timezone: 'Asia/Shanghai', departmentName: '销售' }, reviewAllowed: true, customerDetails: true,
    radar: () => ({ customers: [{ customerId: 'old', label: '原提醒', personId: 'seller' }], pendingLogin: [], denied: [] }) };
  const old = salesBoardProjection(args);
  assert.deepEqual(old, salesBoardProjection({ ...args, v2Signals: null }));
  assert.equal('v2Summary' in old, false);
  assert.equal(old.metrics.length, 8);
  assert.ok(old.metrics.every(row => !row.metricId.startsWith('sales.first_response.')));
  assert.equal(old.metrics.find(row => row.metricId === 'sales.funnel.wechatAdded').value, 7);
  const sensitive = '私人号码13812345678';
  const v2Signals = { newCustomers: 10, deletedByCustomer: 2, p0Urgent: 3, p1Overdue: 4, saPipeline: 5,
    redlineAlerts: ['seller', 'outside'].map(ownerId => ({ ownerId, level: 'P0', status: 'open', quoteRedacted: sensitive })),
    accountHealth: { riskyAccounts: 2, alerts: ['warning', 'danger'].map(status => ({ status, label: sensitive, personId: 'seller' })) } };
  const board = salesBoardProjection({ ...args, v2Signals: { ...v2Signals, scopedToActor: true } });
  const { v2Summary, ...rest } = board;
  assert.deepEqual({ ...rest, alerts: board.alerts.slice(0, old.alerts.length), metrics: board.metrics.slice(0, old.metrics.length) }, old);
  assert.deepEqual(Object.fromEntries(board.metrics.slice(old.metrics.length).map(row => [row.metricId, row.value])), {
    v2_new_customers: 10, v2_deleted_by_customer: 2, v2_single_delete_rate: 0.2, v2_p0_urgent: 3,
    v2_p1_overdue: 4, v2_sa_pipeline: 5, v2_upload_suggested: 0, v2_upload_week_done: 0,
    v2_redline_open: 1, v2_risky_accounts: 2,
  });
  assert.equal(v2Summary.singleDeleteRate, 0.2);
  assert.deepEqual(board.alerts.slice(old.alerts.length).map(row => [row.category, row.severity, row.count]), [
    ['quality', 'danger', 1], ['system', 'warning', 1], ['system', 'danger', 1], ['people', 'warning', 4],
  ]);
  assert.ok(!JSON.stringify(board).includes(sensitive));
  const noPeople = salesBoardProjection({ ...args, v2Signals, allowedPersonIds: new Set() });
  assert.ok(Object.values(noPeople.v2Summary).every(value => value === 0 || value === null));
  assert.ok(!noPeople.alerts.some(alert => alert.id?.startsWith('v2:')));
  const rows = ['wwOther', corpId].map(corpId => ({ personId: 'seller', corpId, userid: 'same', newCustomers: 3, status: 'danger' }));
  const narrowed = salesBoardProjection({ ...args, allowedPersonIds: new Set(['seller']), allowedAccounts: [{ corpId, userid: 'same' }],
    v2Signals: { ...v2Signals, byPerson: rows, accountHealth: { riskyAccounts: 99, alerts: rows } } });
  assert.equal(narrowed.v2Summary.riskyAccounts, 1);
  assert.equal(narrowed.v2Summary.newCustomers, 3);
  assert.equal(narrowed.alerts.find(row => row.id?.startsWith('v2:account-danger')).count, 1);
  const empty = salesBoardProjection({ ...args, v2Signals: { deletedByCustomer: 5 } });
  assert.equal(empty.metrics.find(row => row.metricId === 'v2_single_delete_rate').value, null);
  assert.equal(empty.v2Summary.singleDeleteRate, null);
  const limits = { allowedPersonIds: ['seller'], allowedAccounts: [{ corpId, userid: 'same' }] };
  const monitor = createAccountHealthMonitor(database(t), { now: () => at, thresholds: { newAccountDailyLimit: 1 } });
  for (const [corp, personId] of [[corpId, 'seller'], ['wwOther', 'outside']]) {
    monitor.registerAccount({ corpId: corp, userid: 'same', registeredAt: at, personId });
    monitor.recordEvent({ corpId: corp, userid: 'same', type: 'added' });
  }
  const health = monitor.summarizeHealth(limits);
  assert.equal(health.alerts[0].personId, 'seller');
  assert.equal(monitor.summarizeHealth({ ...limits, allowedPersonIds: ['outside'] }).totalAccounts, 0);
  assert.equal(monitor.summarizeHealth({ ...limits, allowedPersonIds: ['replacement'],
    personIdByAccount: new Map([[corpId + '\0same', 'replacement']]) }).alerts[0].personId, 'replacement');
  const signals = { ...v2Signals, accountHealth: health };
  assert.equal(salesBoardProjection({ ...args, ...limits, v2Signals: signals }).v2Summary.riskyAccounts, 1);
  for (const restriction of [{}, limits]) {
    const summary = salesBoardProjection({ ...args, ...restriction, v2Signals: {
      ...signals, redlineAlerts: [], accountHealth: { riskyAccounts: 99 },
    } }).v2Summary;
    assert.ok(Object.values(summary).every(value => value === 0 || value === null));
    for (const key of ['perPerson', 'records']) {
      const filtered = salesBoardProjection({ ...args, ...restriction, v2Signals: { ...signals,
        [key]: ['seller', 'outside'].map(personId => ({ personId, corpId, userid: 'same', newCustomers: 3 })),
      } }).v2Summary;
      assert.equal(filtered.newCustomers, 3);
    }
  }
});

test('sales host authenticates mobile only on its sales path; provider intersects actor and requested people', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-step6-'));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ corpId }));
  writeFileSync(join(folder, 'wecom-sync.state.json'), JSON.stringify({ warningDay: '2026-12-07',
    memberWarnings: { known: { code: 84061, userId: 'wx-known' }, unknown: { code: 84061, userId: 'wx-unmapped' } } }));
  const bearer = 'Bearer dsh_m_' + 'a'.repeat(43);
  let resolved;
  let mobileCalls = 0;
  let accounts;
  const appId = 'cli_step6';
  const office = { employeeRoles: {} };
  const core = createWorkbenchCore({ dataDir: folder, clock: { now: () => at }, fetch: () => assert.fail('unexpected network'),
    config: { company: { tenantKey }, office, platform: 'win32', workerHome: folder, archiveHome: folder, prepareHost: false, syncDaemon: false,
      env: { DSH_SALES_CONFIG_KEY: 'af'.repeat(32) },
      createFeishuLogin(args) { accounts = args.accounts; return { teamAppId: () => appId }; },
      resolveMobileActor(request, context) {
        mobileCalls++;
        assert.equal(context.tenantKey, tenantKey);
        return request.headers.get('authorization') === bearer ? resolved : null;
      } } });
  const storage = initializeWorkbench(folder);
  t.after(async () => { await core.stop(); storage.close(); rmSync(folder, { recursive: true, force: true }); });
  const mobileBoss = accounts.directory.login({ appId, tenantKey, userId: 'mobile-boss', openId: 'ou_mobile_boss', name: '手机看板' });
  const boss = actorContext(mobileBoss.id, 'boss', null, { tenantId: tenantKey });
  resolved = boss;
  const { resolveTeamActor, readSalesBoard } = core.bossBoardHost;
  const request = (path, headers) => new Request('https://fixture.invalid' + path, { headers });
  const headers = { authorization: bearer };
  office.employeeRoles[mobileBoss.id] = { boss: 'boss' };
  assert.equal(await resolveTeamActor(request(bossSalesPath, headers)), boss);
  assert.equal((await resolveTeamActor(request('/api/boss-board/v1', headers))).status, 401);
  assert.equal(mobileCalls, 1);
  assert.equal((await resolveTeamActor(request(bossSalesPath, { authorization: 'Bearer dsh_m_short' }))).status, 401);
  assert.equal(mobileCalls, 1);
  assert.equal((await resolveTeamActor(request(bossSalesPath, { authorization: bearer + 'b' }))).status, 401);
  delete office.employeeRoles[mobileBoss.id];
  assert.equal((await resolveTeamActor(request(bossSalesPath, headers))).status, 403);
  office.employeeRoles[mobileBoss.id] = { boss: 'boss' };
  resolved = { ...boss, tenantId: 'other' };
  assert.equal((await resolveTeamActor(request(bossSalesPath, headers))).status, 401);
  resolved = { ...boss, assertCurrent() { throw Object.assign(new Error('revoked'), { status: 401 }); } };
  assert.equal((await resolveTeamActor(request(bossSalesPath, headers))).status, 401);
  resolved = actorContext('hr', 'hr_admin', null, { tenantId: tenantKey });
  assert.equal((await resolveTeamActor(request(bossSalesPath, headers))).status, 403);
  const identity = { tenantKey, appId, userId: 'cookie', openId: 'ou_cookie', name: '老板' };
  const login = accounts.loginCompanyFeishu(identity, { tenantKey }, false);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const session = accounts.teamSession(cookie, appId, tenantKey);
  accounts.linkWeCom(session, { corpId, userId: 'wx-known', name: '范围内员工' }, 'verified');
  accounts.setTeamOwner(session.person.id, appId, tenantKey);
  assert.equal((await resolveTeamActor(request(bossSalesPath, { cookie }))).status, 403);
  office.employeeRoles[session.person.id] = { boss: 'boss' };
  assert.equal((await resolveTeamActor(request(bossSalesPath, { cookie }))).realActorId, session.person.id);
  assert.equal((await resolveTeamActor(request('/api/boss-board/v1', { ...headers, cookie }))).realActorId, session.person.id);
  assert.equal((await resolveTeamActor(request(bossSalesPath, { cookie, authorization: 'Bearer bad' }))).status, 401);

  for (const owner of ['seller1', 'seller2']) storage.insertCustomer({ id: weComCustomerId(corpId, owner), name: owner,
    wecom: { corpId, externalId: owner }, enteredAt: new Date(at).toISOString(), owner: { id: owner, name: owner }, events: [] });
  const query = { asOf: new Date(at).toISOString(), range: 'today', timezone: 'Asia/Shanghai' };
  const members = async (options, actor) => (await readSalesBoard({ ...query, ...options }, actor)).members.map(row => row.personId);
  const denied = async options => (await readSalesBoard({ ...query, ...options }, boss)).alerts
    .find(row => row.id?.startsWith('radar:system:denied:'))?.label;
  assert.match(await denied({}), /wx-unmapped/);
  assert.doesNotMatch(await denied({ personIds: [session.person.id] }), /wx-unmapped/);
  assert.equal(await denied({ personIds: [] }), undefined);
  assert.ok((await members({}, boss)).includes('seller2'));
  assert.deepEqual(await members({ personIds: ['seller1'] }, boss), ['seller1']);
  assert.deepEqual(await members({ personIds: [] }, boss), []);
  const self = { ...boss, realActorId: 'seller1', scopeOf: () => 'SELF' };
  assert.deepEqual(await members({ personIds: ['seller2'] }, self), []);
  assert.deepEqual(await members({ personIds: ['seller1', 'seller2'] }, self), ['seller1']);
  const seller = session.person.id;
  const onlySeller = { ...query, personIds: [seller] };
  const metrics = (await readSalesBoard(onlySeller, boss)).metrics;
  assert.equal(metrics.length, 8);
  assert.ok(metrics.every(row => !row.metricId.startsWith('sales.first_response.')));
  for (const [id, crmV2] of [
    ['urgent', { stage: 'new', sabcGrade: 'S' }],
    ['overdue', { stage: 'contacting', nextFollowAt: '2026-12-01', sabcGrade: 'A' }],
    ['won', { stage: 'won', terminalType: 'won', sabcGrade: 'S' }],
  ]) storage.insertCustomer({ id, name: id, owner: { id: seller }, events: [], crmV2 });
  const combined = (await readSalesBoard(onlySeller, boss)).metrics;
  assert.equal(combined.length, 17);
  assert.equal(combined.some(row => row.metricId === 'v2_risky_accounts'), false);
  assert.equal(combined.find(row => row.metricId === 'v2_upload_suggested').value, 2);
  assert.equal(combined.find(row => row.metricId === 'v2_upload_week_done').value, 0);
  assert.ok(combined.every(row => !row.metricId.startsWith('sales.first_response.')));
  createIntakeHostSync({ storage, tenantKey });
  storage.transaction(() => storage.read(db => {
    createAccountHealthMonitor(db);
    createRedlineService(db, { evidenceStore: createEvidenceStore(db) });
    const fact = db.prepare(`INSERT INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,
      owner_id,event_type,occurred_at,business_date,state_changed,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
    function add(key, type, customer, { tenant = tenantKey, corp = corpId, owner = '', user = 'wx-known',
      date = '2026-12-07', changed = 1 } = {}) {
      fact.run(key, tenant, corp, customer, user, owner, type, query.asOf, date, changed, query.asOf);
    }
    add('1','added','one');
    add('2','re_added','one');
    add('3','added','two', { owner: seller, user: 'old-binding' });
    add('4','added','outside', { corp: 'other' });
    add('5','added','prior', { date: '2026-12-06' });
    add('6','added','no-change', { changed: 0 });
    add('7','added','other-tenant', { tenant: 'outside' });
    add('8','deleted_by_customer','one');
    add('9','deleted_by_customer','one');
    add('10','deleted_by_staff','two');
    add('11','transfer_deleted','three');
    for (const corp of [corpId, 'other']) db.prepare(`INSERT INTO account_health(corp_id,userid,status,updated_at)
      VALUES(?,'wx-known','danger',?)`).run(corp, query.asOf);
    const alert = db.prepare(`INSERT INTO redline_alerts(id,tenant_key,corp_id,customer_id,owner_id,level,category,
      evidence_id,quote_redacted,reason,status,created_at) VALUES(?,?,?,'one',?,'P0','risk',?,'private','reason',?,?)`);
    for (const [id, owner, tenant, status] of [['r1', seller, tenantKey, 'open'], ['r2', seller, 'other', 'open'],
      ['r3','outside',tenantKey,'open'], ['r4',seller,tenantKey,'dismissed']])
      alert.run(id, tenant, corpId, owner, id, status, query.asOf);
  }));
  const handled = Object.fromEntries(['redline','account-danger'].map(kind =>
    ['v2:' + kind + ':2026-12-07', { at: query.asOf }]));
  storage.doc('boss-radar-handled').set(tenantKey, handled);
  const before = performance.now();
  const projected = await readSalesBoard(onlySeller, boss);
  assert.ok(performance.now() - before < 1500, 'sales provider exceeded its 1.5s budget');
  assert.deepEqual(projected.v2Summary, { newCustomers: 2, deletedByCustomer: 1, singleDeleteRate: 0.5,
    p0Urgent: 1, p1Overdue: 1, saPipeline: 2, saTeachers: 0, saOverdue: 1, saHealth: 0.5, uploadSuggested: 2, uploadWeekDone: 0, riskyAccounts: 1, redlineOpen: 1 });
  for (const id of Object.keys(handled)) {
    const item = projected.alerts.find(row => row.id === id);
    assert.deepEqual([item.handled, item.handledAt], [true, query.asOf]);
  }
  const empty = await readSalesBoard({ ...query, personIds: [] }, boss);
  assert.ok(Object.values(empty.v2Summary).every(value => value === 0 || value === null));
  assert.equal(empty.v2Summary.singleDeleteRate, null);
  assert.ok(!JSON.stringify(projected).includes('quote_redacted'));
});

test('core offboarding scheduler resumes inheritance with the registered corp secret and rejects an unknown corp', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-step6-offboard-'));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ corpId, secret: 'primary', callGapMs: 0 }));
  const timers = [];
  const tokens = [];
  const scanned = [];
  const core = createWorkbenchCore({ dataDir: folder, clock: { now: () => at,
    setInterval(fn) { timers.push(fn); return fn; }, clearInterval() {} },
    config: { company: { tenantKey }, workerHome: folder, archiveHome: folder, prepareHost: false, syncDaemon: false,
      platform: 'win32', env: { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32) },
      resolveWeComCorpCredentials: id => id === 'wwSecondary' ? { corpId: id, secret: 'second', callGapMs: 0 } : null },
    fetch(input) {
      const url = new URL(input);
      if (url.pathname === '/cgi-bin/gettoken') {
        const id = url.searchParams.get('corpid');
        tokens.push([id, url.searchParams.get('corpsecret')]);
        return Response.json({ errcode: 0, access_token: 'token-for-' + id });
      }
      assert.equal(url.pathname, '/cgi-bin/externalcontact/get_unassigned_list');
      scanned.push(url.searchParams.get('access_token'));
      return Response.json({ errcode: 0, info: [], is_last: true });
    } });
  const storage = initializeWorkbench(folder);
  t.after(async () => { await core.stop(); storage.close(); rmSync(folder, { recursive: true, force: true }); });
  const accounts = createSalesAccounts({ storage, now: () => at });
  const jobs = storage.doc('office-offboarding');
  const employees = new Map();
  for (const id of [corpId, 'wwSecondary', 'wwUnregistered']) {
    const person = accounts.directory.login({ tenantKey, appId: 'cli_step6', openId: 'ou_' + id, name: id });
    employees.set(id, person.id);
    jobs.set(person.id, { id: person.id, epoch: 0, tenant: tenantKey, detected: at, state: 'wecom-waiting',
      confirmed: true, customers: [], actions: ['wecom-inherit'], groups: [{ corpId: id, userId: 'former', deleted: true, contacts: [] }] });
  }
  await core.start();
  timers[core.health().scheduler.timers.indexOf('office-offboarding')]();
  await new Promise(setImmediate);
  await core.quiesce();
  assert.deepEqual(tokens, [[corpId, 'primary'], ['wwSecondary', 'second']]);
  assert.deepEqual(scanned, ['token-for-' + corpId, 'token-for-wwSecondary']);
  assert.equal(jobs.get(employees.get('wwSecondary')).state, 'wecom-done');
  const unknown = jobs.get(employees.get('wwUnregistered'));
  assert.equal(unknown.state, 'wecom-failed');
  assert.match(unknown.issue, /未配置该企业/);
});

test('only distinct changed customer deletions contribute to the rolling spike, with exact authorized account pairs', t => {
  const db = database(t);
  const monitor = createAccountHealthMonitor(db, { now: () => at });
  const event = { corpId, userid: 'same', type: 'deleted_by_customer', externalId: 'one' };
  monitor.recordEvent({ ...event, type: 'added' });
  for (let i = 0; i < 8; i++) {
    monitor.recordEvent({ ...event, type: 're_added' });
    assert.equal(monitor.recordEvent(event).status, 'healthy');
    monitor.recordEvent({ ...event, type: 'added', stateChanged: false });
    monitor.recordEvent({ ...event, stateChanged: false, externalId: 'ignored' + i });
  }
  const summary = monitor.summarize();
  assert.equal(summary.items[0].dailyAdded, 9);
  assert.equal(summary.items[0].dailyDeletedByCustomer, 8);
  assert.equal(summary.items[0].singleDeleteRate, 1 / 9);
  monitor.recordEvent({ ...event, corpId: 'wwOther', type: 'added' });
  for (let i = 0; i < 5; i++) monitor.recordEvent({ ...event, corpId: 'wwOther', externalId: 'other' + i });
  assert.equal(monitor.summarize({ allowedAccounts: new Set(['wwOther\0same']) }).riskyAccounts, 1);
  const mine = monitor.summarizeHealth({ allowedAccounts: [{ corpId, userid: 'same' }] });
  assert.equal(mine.totalAccounts, 1);
  assert.equal(mine.riskyAccounts, 0);
  assert.equal(monitor.summarize({ allowedAccounts: [] }).totalAccounts, 0);
});

test('intake commits health counters, pending alerts and cursor together before dispatch', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'health-consumer-'));
  const file = join(folder, 'intake.sqlite');
  const db = new DatabaseSync(file), writer = new DatabaseSync(file);
  t.after(() => { db.close(); writer.close(); rmSync(folder, { recursive: true, force: true }); });
  const delivered = [];
  const monitor = createAccountHealthMonitor(db, { now: () => at, thresholds: { singleDeleteMinCount: 2 },
    onAlert: row => delivered.push(row.status) });
  const events = ['added', 'added', 'added', 'deleted_by_customer', 'deleted_by_customer'].map((type, index) => ({
    seq: index + 1, eventKey: 'event-' + index, corpId, followUserId: 'sales1', externalId: index % 2 ? 'one' : 'two',
    relationEpoch: 1, occurredAt: new Date(at - Number(index === 2) * hour).toISOString(), type, stateChanged: index !== 2,
  }));
  const consumer = createIntakeConsumer({ db: writer, now: () => at,
    fetchEvents: ({ afterSeq }) => ({ instanceEpoch: 'm1', watermark: events.length, events: events.slice(afterSeq) }) });
  let abort = true;
  function applyEvent(event, connection) {
    assert.equal(connection, writer);
    assert.ok(connection.isTransaction);
    const result = monitor.recordEvent(event, { db: connection });
    if (!event.stateChanged) assert.deepEqual(result, { ignored: true, reason: 'no_state_change' });
    if (event.seq === 5) {
      assert.equal(result.pendingAlerts.length, 1);
      if (abort) throw new Error('rollback intake');
    }
    return result;
  }
  await assert.rejects(consumer.pollOnce({ applyEvent }), /rollback intake/);
  assert.equal(consumer.state().last_seq, 4);
  assert.equal(db.prepare('SELECT count(*) AS n FROM account_health_alerts').get().n, 0);
  abort = false;
  assert.equal((await consumer.pollOnce({ applyEvent })).last_seq, 5);
  assert.equal(monitor.summarize().items[0].dailyAdded, 2);
  assert.equal(monitor.summarize().items[0].dailyDeletedByCustomer, 2);
  assert.deepEqual(delivered, []);
  assert.equal(db.prepare('SELECT delivery_status FROM account_health_alerts').get().delivery_status, 'pending');
  await monitor.retryPendingAlerts();
  assert.deepEqual(delivered, ['danger']);
});

test('legacy resolved redlines, card receipts and historical health alerts survive upgrade without resending', async t => {
  const db = database(t), evidenceStore = createEvidenceStore(db);
  db.exec(`CREATE TABLE redline_alerts (
    id TEXT PRIMARY KEY,tenant_key TEXT,corp_id TEXT,customer_id TEXT,owner_id TEXT,level TEXT,category TEXT,
    evidence_id TEXT,evidence_version INTEGER,quote_redacted TEXT,reason TEXT,status TEXT,version INTEGER,
    resolved_by TEXT,resolved_action TEXT,resolved_note TEXT,resolved_at TEXT,card_message_id TEXT,created_at TEXT);
    INSERT INTO redline_alerts(id,status,card_message_id) VALUES
      ('dismissed','dismissed','om_old'),('resolved','confirmed',NULL),('sent','open','om_sent'),('pending','open',NULL);
    CREATE TABLE account_health_alerts(id TEXT PRIMARY KEY,payload_json TEXT NOT NULL);
    INSERT INTO account_health_alerts VALUES('historical','{}')`);
  const emitted = [];
  for (let i = 0; i < 2; i++) {
    const opts = { evidenceStore, onAlert: row => { emitted.push(row.id); return 'om_pending'; } };
    await createRedlineService(db, opts).retryPendingAlerts();
    await createAccountHealthMonitor(db, opts).retryPendingAlerts();
  }
  assert.deepEqual(emitted, ['pending']);
  assert.equal(db.prepare("SELECT count(*) AS n FROM redline_alerts WHERE delivery_status='sent'").get().n, 4);
  db.exec("UPDATE redline_alerts SET delivery_status='failed',delivery_message_id=NULL WHERE id='resolved'");
  await createRedlineService(db, { evidenceStore, onAlert: row => emitted.push(row.id) }).retryPendingAlerts();
  assert.deepEqual(emitted, ['pending']);
});

test('core starts alert recovery immediately, retries on its clock and drains delivery on stop', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'alert-loop-'));
  const timers = new Map(), calls = [];
  const clock = { now: () => at, setInterval(fn, ms) { timers.set(fn, ms); return fn; }, clearInterval: fn => timers.delete(fn) };
  let finish;
  const service = { retryPendingAlerts(time) {
    calls.push(time);
    if (calls.length === 2) return new Promise(resolve => { finish = resolve; });
  } };
  const core = createWorkbenchCore({ dataDir: folder, clock, config: { syncDaemon: false, prepareHost: false,
    env: { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32) }, alertDeliveryServices: [service], alertDeliveryIntervalMs: 12345 } });
  t.after(async () => { finish?.(); await core.stop(); rmSync(folder, { recursive: true, force: true }); });
  await core.start();
  assert.deepEqual(calls, [at]);
  assert.ok(core.health().scheduler.timers.includes('alert-delivery'));
  await new Promise(setImmediate);
  const tick = [...timers].find(([, ms]) => ms === 12345)[0];
  tick();
  tick();
  let stopped = false;
  const stopping = core.stop().then(() => { stopped = true; });
  await new Promise(setImmediate);
  assert.equal(stopped, false);
  assert.equal(timers.has(tick), false);
  finish();
  await stopping;
  tick();
  assert.deepEqual(calls, [at, at]);
});

test('alert delivery persists async and sync failures and retries on a new service without unhandled rejections', async t => {
  const db = database(t);
  const errors = [];
  const unhandled = error => errors.push(error);
  process.on('unhandledRejection', unhandled);
  t.after(() => process.off('unhandledRejection', unhandled));
  const evidenceStore = createEvidenceStore(db);
  let clockAt = at;
  const opts = { evidenceStore, now: () => clockAt, onAlert: async () => { throw new Error('offline'); } };
  const health = createAccountHealthMonitor(db, { ...opts, thresholds: { newAccountDailyLimit: 1 } });
  health.registerAccount({ corpId, userid: 'u', registeredAt: at });
  health.recordEvent({ corpId, userid: 'u', type: 'added' });
  const redline = createRedlineService(db, opts);
  const evidence = { ...scope, id: 'out', version: 1, content: '这是我的收款码', direction: 'outgoing', source: 'wecom_archive' };
  evidenceStore.insertMessage(evidence);
  const [alert] = redline.scanAndCreate({ ...scope, evidence });
  const read = table => db.prepare('SELECT delivery_status,delivery_error,delivered_at,delivery_message_id,delivery_attempts,next_retry_at FROM ' + table).get();
  const cases = [[createAccountHealthMonitor, 'account_health_alerts'], [createRedlineService, 'redline_alerts']];
  for (const [, table] of cases) assert.equal(read(table).delivery_status, 'pending');
  await new Promise(setImmediate);
  for (const [create, table] of cases) {
    clockAt = at;
    assert.equal(read(table).delivery_status, 'failed');
    assert.equal(read(table).delivery_error, 'offline');
    const failed = create(db, { ...opts, onAlert() { throw new Error('sync failure'); } });
    clockAt += 29999;
    await failed.retryPendingAlerts();
    assert.equal(read(table).delivery_attempts, 1);
    assert.equal(read(table).next_retry_at, at + 30000);
    clockAt++;
    await failed.retryPendingAlerts();
    assert.equal(read(table).delivery_error, 'sync failure');
    assert.equal(read(table).next_retry_at, at + 90000);
    let calls = 0;
    const restarted = create(db, { ...opts, onAlert(row) {
      assert.equal(db.isTransaction, false);
      assert.equal(table === 'redline_alerts' ? row.id : row.userid, table === 'redline_alerts' ? alert.id : 'u');
      calls++;
      return table === 'redline_alerts' ? { messageId: 'om_new_123' } : 'om_new_123';
    } });
    clockAt = at + 89999;
    await restarted.retryPendingAlerts();
    assert.equal(calls, 0);
    clockAt++;
    await Promise.all([restarted.retryPendingAlerts(), restarted.retryPendingAlerts()]);
    assert.equal(calls, 1);
    assert.deepEqual({ ...read(table) }, { delivery_status: 'sent', delivery_error: null, delivered_at: clockAt,
      delivery_message_id: 'om_new_123', delivery_attempts: 2, next_retry_at: 0 });
    if (table === 'redline_alerts') assert.equal(db.prepare('SELECT card_message_id FROM redline_alerts').get().card_message_id, 'om_new_123');
  }
  assert.deepEqual(errors, []);
});

test('redline review requires a scoped primary-key lookup on the resolving connection', t => {
  const db = database(t), store = createEvidenceStore(db);
  for (const options of [undefined, { evidenceStore: { listForCustomer() {} } }]) {
    assert.throws(() => createRedlineService(db, options), /evidence store/);
  }
  const evidence = { ...scope, id: 'lookup', content: '保证通过', version: 1, direction: 'outgoing', source: 'wecom_archive' };
  store.insertMessage(evidence);
  let reads = 0;
  const service = createRedlineService(db, { evidenceStore: { getActiveEvidenceById(input, connection) {
    reads++;
    assert.equal(connection, db);
    assert.equal(db.isTransaction, true);
    assert.deepEqual(input, { tenantId: tenantKey, corpId, customerId: scope.customerId, id: evidence.id, version: 1 });
    return store.getActiveEvidenceById(input, connection);
  } } });
  const [row] = service.scanAndCreate({ ...scope, evidence });
  const resolved = service.resolveAlert({ actor: manager, tenantKey, alertId: row.id, expectedVersion: 1, expectedEvidenceVersion: 1, action: 'dismiss' });
  assert.equal(resolved.status, 'dismissed');
  assert.equal(reads, 2);
  for (const text of ['禁止向客户承诺包过', '切勿向学员保证通过', '严禁销售向客户承诺包过']) {
    assert.deepEqual(scanTextRedlines(text).hits, []);
  }
  for (const text of ['这是我的收款码', '扫我微信收款', '个人支付宝收款']) {
    assert.deepEqual(scanTextRedlines(text).hits.map(hit => hit.category), ['private_payment']);
  }
});

test('restart drains committed screenshot scans with the owner rechecked at confirmation', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'pending-scans-'));
  const file = join(folder, 'host.sqlite');
  let db = new DatabaseSync(file), time = at, fallback;
  t.after(() => { if (db.isOpen) db.close(); rmSync(folder, { recursive: true, force: true }); });
  const open = () => {
    const evidenceStore = createEvidenceStore(db, { now: () => time });
    const redlineService = createRedlineService(db, { evidenceStore, now: () => time, resolveOwnerId: () => fallback });
    return { evidenceStore, redlineService };
  };
  const original = open();
  const queued = t.mock.method(globalThis, 'setImmediate', () => {});
  const customer = { name: '客户', id: scope.customerId, ownerId: 'stale-owner' };
  const actor = { ...scope, personId: 'uploader', bindingId: 'binding' };
  let text = '保证通过', title = '另一个人';
  const service = createScreenshotService({ db, ...original, rateLimits: 0, now: () => time,
    assertCanWrite(tx, _actor, { action }) {
      assert.ok(tx.isTransaction);
      return { owner: { id: action === 'screenshot_confirm' ? 'confirmed-owner' : 'stage-owner' } };
    },
    parseWithVlm: () => ({ chatPartnerTitle: title, messages: [
      { direction: 'incoming', content: text }, { direction: 'outgoing', content: text },
    ] }) });
  const upload = () => service.upload({ ...actor, customer, forceRecognize: true, files: [Buffer.from('89504e470d0a1a0a', 'hex')] });
  const batch = await upload();
  assert.equal(db.prepare('SELECT owner_id FROM pending_screenshot_batches').get().owner_id, 'stage-owner');
  await service.confirm({ ...actor, pendingBatchId: batch.pendingBatchId, highRiskConfirmed: true, riskVersion: batch.riskVersion,
    confirmationSchema: 2, messages: batch.messages.map(row => ({ ...row, sourceIndex: row.index })) });
  assert.equal(db.prepare('SELECT owner_id FROM confirmed_screenshot_batches WHERE batch_id=?').get(batch.pendingBatchId).owner_id,
    'confirmed-owner');
  title = customer.name;
  const save = async () => service.confirm({ ...actor, pendingBatchId: (await upload()).pendingBatchId });
  await save(); // Fully overlapping receipt produces no new scans.
  text = '加我微信';
  const revoked = await save();
  original.evidenceStore.revokeBatch({ ...scope, batchId: revoked.batchId });
  text = '包过';
  const missingOwner = await save();
  const outgoing = original.evidenceStore.getConfirmedBatch({ ...actor, batchId: missingOwner.batchId }).find(row => row.direction === 'outgoing');
  db.prepare("UPDATE redline_pending_scans SET owner_id='' WHERE evidence_id=?").run(outgoing.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM redline_pending_scans').get().n, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM redline_alerts').get().n, 0);
  assert.ok(queued.mock.callCount() > 0);
  queued.mock.restore();
  db.close();
  db = new DatabaseSync(file);
  const { redlineService } = open();
  const loop = startAlertDeliveryLoop({ services: [redlineService] });
  await loop.stop();
  const statuses = () => db.prepare('SELECT status FROM redline_pending_scans ORDER BY rowid').all().map(row => row.status);
  assert.deepEqual(statuses(), ['done', 'skipped', 'failed']);
  assert.equal(db.prepare('SELECT owner_id FROM redline_alerts').get().owner_id, 'confirmed-owner');
  const retry = db.prepare("SELECT attempts,next_retry_at FROM redline_pending_scans WHERE status='failed'").get();
  assert.equal(retry.attempts, 1);
  assert.ok(retry.next_retry_at > time);
  fallback = 'current-owner';
  redlineService.drainPendingScans();
  assert.deepEqual(statuses(), ['done', 'skipped', 'failed']);
  time = retry.next_retry_at;
  redlineService.drainPendingScans();
  assert.deepEqual(statuses(), ['done', 'skipped', 'done']);
  db.exec("UPDATE redline_pending_scans SET status='pending' WHERE status='done'");
  redlineService.drainPendingScans();
  assert.deepEqual(db.prepare('SELECT owner_id FROM redline_alerts ORDER BY rowid').all().map(row => row.owner_id),
    ['confirmed-owner', 'current-owner']);
});

test('delivery ticks await the scan before delivery and stop waits for the in-flight tick', async () => {
  const order = [];
  let tick, release, sent;
  const clock = { setInterval(fn) { tick = fn; return 1; }, clearInterval() {} };
  const service = {
    async drainPendingScans() { order.push('scan'); await new Promise(resolve => { release = resolve; }); },
    async retryPendingAlerts() { order.push('delivery'); await new Promise(resolve => { sent = resolve; }); },
  };
  const loop = startAlertDeliveryLoop({ services: [service], clock });
  tick();
  assert.deepEqual(order, ['scan']);
  release();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(order, ['scan', 'delivery']);
  sent();
  while (loop.health().inFlight) await Promise.resolve();
  tick();
  assert.deepEqual(order, ['scan', 'delivery', 'scan']);
  let stopped = false;
  const stop = loop.stop().then(() => { stopped = true; });
  release();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(stopped, false);
  assert.deepEqual(order, ['scan', 'delivery', 'scan', 'delivery']);
  sent();
  await stop;
  tick();
  assert.equal(order.length, 4);
});

test('a failing transactional scan hook rolls back evidence, receipt and queue together', async t => {
  const db = database(t);
  const evidenceStore = createEvidenceStore(db, { now: () => at });
  const redline = createRedlineService(db, { evidenceStore });
  let count = 0;
  const service = createScreenshotService({ db, evidenceStore, now: () => at, assertCanWrite: () => true,
    parseWithVlm: () => ({ chatPartnerTitle: '客户', messages: [{ direction: 'outgoing', content: '保证通过' }] }),
    onCommitInTx(input, tx) {
      assert.equal(tx, db);
      assert.equal(tx.isTransaction, true);
      assert.equal(input.ownerId, 'seller');
      redline.enqueuePendingScan(input, tx);
      count++;
      throw new Error('transactional hook failed');
    } });
  const actor = { ...scope, personId: 'employee', bindingId: 12 };
  const draft = await service.upload({ ...actor,
    customer: { id: scope.customerId, name: '客户', ownerId: 'seller' },
    files: [Buffer.from('89504e470d0a1a0a', 'hex')] });
  await assert.rejects(service.confirm({ ...actor, pendingBatchId: draft.pendingBatchId }), /transactional hook failed/);
  assert.equal(count, 1);
  for (const table of ['redline_pending_scans', 'evidence_messages', 'confirmed_screenshot_batches'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
});

test('boss board v2 signals align uploadSuggested, uploadWeekDone across ranges, S/A decay, and accountHealth visibility', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'boss-v2-signals-'));
  const storage = initializeWorkbench(folder);
  const accounts = createSalesAccounts({ storage, companyIdentity: () => ({ tenantKey }) });
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });

  const loginRep = (openId, userId, name) => {
    const res = accounts.loginCompanyFeishu({ tenantKey, appId: 'cli_a', openId, name }, { tenantKey }, false);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const session = accounts.teamSession(cookie, 'cli_a', tenantKey);
    accounts.linkWeCom(session, { corpId, userId, name }, 'verified');
    return session.person.id;
  };
  const sellerA = loginRep('ou_sa', 'wx_sa', '销售甲');
  const sellerB = loginRep('ou_sb', 'wx_sb', '销售乙');

  // 2026-12-09 (Wednesday) 14:00+08:00; Shanghai Monday 00:00 is 2026-12-07T00:00:00+08:00
  const nowMs = Date.parse('2026-12-09T14:00:00+08:00');
  const mondayStartMs = Date.parse('2026-12-07T00:00:00+08:00');
  const customers = [
    // AI A-grade customer silent for 15 days -> sabcGradeView decays to B -> excluded from saPipeline; stage=new -> uploadSuggested=false
    { id: weComCustomerId(corpId, 'ext1'), name: '沉默降级客', owner: { id: sellerA }, wecom: { corpId, externalId: 'ext1' },
      crmV2: { stage: 'new', sabcGrade: 'A', gradeSource: 'ai', gradeLastCustomerAt: new Date(nowMs - 15 * day).toISOString() }, events: [] },
    // Manual A grade, stage=contacting, wecom.removed=true -> uploadSuggested=true (matches screenshotUploadStatus), saPipeline=false
    { id: weComCustomerId(corpId, 'ext2'), name: '删好友活跃客', owner: { id: sellerA }, wecom: { corpId, externalId: 'ext2', removed: true },
      crmV2: { stage: 'contacting', sabcGrade: 'A', gradeSource: 'manual' }, events: [] },
    // Manual S grade, stage=contacting, has a confirmed batch this week AND a future-dated batch -> weekDone=1 & saPipeline=1 & uploadSuggested=false
    { id: weComCustomerId(corpId, 'ext3'), name: '本周加未来批次', owner: { id: sellerA }, wecom: { corpId, externalId: 'ext3' },
      crmV2: { stage: 'contacting', sabcGrade: 'S', gradeSource: 'manual' }, events: [] },
    // Terminal won with 2 confirmed batches on Monday -> deduped weekDone=1, uploadSuggested=false, saPipeline=false
    { id: weComCustomerId(corpId, 'ext4'), name: '已成交本周传', owner: { id: sellerB }, wecom: { corpId, externalId: 'ext4' },
      crmV2: { stage: 'won', terminalType: 'won', sabcGrade: 'S', gradeSource: 'manual' }, events: [] },
    // stage=proposal with batch 8 days ago (before Monday & >7d) -> uploadSuggested=true, weekDone=0
    { id: weComCustomerId(corpId, 'ext5'), name: '上周传需补传', owner: { id: sellerB }, wecom: { corpId, externalId: 'ext5' },
      crmV2: { stage: 'proposal', sabcGrade: 'B', gradeSource: 'manual' }, events: [] },
    // Non-master DEMO card must be excluded from all metrics
    { id: 'DEMO-ignored', name: '演示卡', owner: { id: sellerA }, wecom: { corpId, externalId: 'demo' },
      crmV2: { stage: 'contacting', sabcGrade: 'S', gradeSource: 'manual' }, events: [] },
  ];
  for (const row of customers) storage.insertCustomer(row);

  storage.transaction(() => storage.read(db => {
    createEvidenceStore(db, { now: () => nowMs });
    const ins = db.prepare(`INSERT INTO confirmed_screenshot_batches
      (batch_id, tenant_id, corp_id, customer_id, evidence_ids_json, committed_at, revoked_at) VALUES (?,?,?,?,?,?,?)`);
    ins.run('b-revoked', tenantKey, corpId, weComCustomerId(corpId, 'ext2'), '[]', mondayStartMs + 3600000, nowMs);
    ins.run('b-ext3-week', tenantKey, corpId, weComCustomerId(corpId, 'ext3'), '[]', nowMs - 3600000, null);
    ins.run('b-ext3-future', tenantKey, corpId, weComCustomerId(corpId, 'ext3'), '[]', nowMs + 2 * day, null);
    ins.run('b-ext4-m1', tenantKey, corpId, weComCustomerId(corpId, 'ext4'), '[]', mondayStartMs + 60000, null);
    ins.run('b-ext4-m2', tenantKey, corpId, weComCustomerId(corpId, 'ext4'), '[]', mondayStartMs + 120000, null);
    ins.run('b-ext5-old', tenantKey, corpId, weComCustomerId(corpId, 'ext5'), '[]', nowMs - 8 * day, null);
    ins.run('b-demo', tenantKey, corpId, 'DEMO-ignored', '[]', nowMs - 1000, null);
  }));

  for (const dates of [['2026-12-09'], ['2026-12-07', '2026-12-08', '2026-12-09'], ['2026-12-01', '2026-12-09']]) {
    const signals = collectSalesBoardV2Signals({
      storage, tenantKey, at: nowMs, dates, allowedPersonIds: null, scoped: () => true, accounts,
      reviewAllowed: true, canReviewOwner: () => true,
    });
    assert.equal(signals.saPipeline, 1);
    assert.equal(signals.uploadSuggested, 2);
    assert.equal(signals.uploadWeekDone, 2);
    assert.equal(signals.accountHealthEnabled, false);
    assert.deepEqual(signals.uploadByPerson[sellerA], { suggested: 1, weekDone: 1 });
    assert.deepEqual(signals.uploadByPerson[sellerB], { suggested: 1, weekDone: 1 });

    const board = salesBoardProjection({
      daily: { aggregate: () => ({ reports: [{ activity: [], preview: { totals: {}, coverage: {} } }], people: [
        { id: sellerA, name: '销售甲', status: 'active' }, { id: sellerB, name: '销售乙', status: 'active' },
      ], focus: [] }) },
      collection: () => [], quality: () => [], scoped: () => true, at: nowMs, dates,
      profile: { timezone: 'Asia/Shanghai', departmentName: '销售' }, reviewAllowed: false, customerDetails: false, v2Signals: signals,
    });
    assert.equal(board.metrics.some(m => m.metricId === 'v2_risky_accounts'), false);
    assert.equal(board.alerts.some(a => String(a.id).startsWith('v2:account-')), false);
    assert.equal(board.metrics.find(m => m.metricId === 'v2_upload_suggested').value, 2);
    assert.equal(board.metrics.find(m => m.metricId === 'v2_upload_week_done').value, 2);
    assert.deepEqual(board.members.find(m => m.personId === sellerA).screenshotUpload, { suggested: 1, weekDone: 1 });
  }

  // Healthy account_health row with NULL registered_at enables v2_risky_accounts (value 0)
  storage.transaction(() => storage.read(db => {
    createAccountHealthMonitor(db);
    db.prepare("INSERT INTO account_health(corp_id, userid, status, updated_at) VALUES (?,?, 'healthy', ?)")
      .run(corpId, 'wx_sa', new Date(nowMs).toISOString());
  }));
  const withHealth = collectSalesBoardV2Signals({
    storage, tenantKey, at: nowMs, dates: ['2026-12-09'], allowedPersonIds: null, scoped: () => true, accounts,
    reviewAllowed: false, canReviewOwner: () => false,
  });
  assert.equal(withHealth.accountHealthEnabled, true);
  assert.deepEqual(withHealth.riskyAccounts, []);

  // Legacy confirmed_screenshot_batches schema without revoked_at column remains readable
  const legacyDb = database(t);
  legacyDb.exec(`
    CREATE TABLE customers(id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE confirmed_screenshot_batches(
      batch_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, corp_id TEXT NOT NULL,
      customer_id TEXT NOT NULL, evidence_ids_json TEXT NOT NULL, committed_at INTEGER NOT NULL
    );
  `);
  const legCustomer = { id: weComCustomerId(corpId, 'leg1'), name: '旧库客户', owner: { id: 'p1' },
    wecom: { corpId, externalId: 'leg1' }, crmV2: { stage: 'contacting', sabcGrade: 'S' } };
  legacyDb.prepare('INSERT INTO customers VALUES (?, ?)').run(legCustomer.id, JSON.stringify(legCustomer));
  legacyDb.prepare('INSERT INTO confirmed_screenshot_batches VALUES (?,?,?,?,?,?)')
    .run('b-leg', tenantKey, corpId, legCustomer.id, '[]', nowMs - 1000);
  const legSignals = collectSalesBoardV2Signals({
    storage: { readOnly: false, sqlite: true, read: fn => fn(legacyDb), listCustomers: () => [{ body: legCustomer }] },
    tenantKey, at: nowMs, dates: ['2026-12-09'], allowedPersonIds: null, scoped: () => true,
    accounts: { members: () => [{ id: 'p1', feishu_tenant: tenantKey, status: 'active', wecomAccounts: [] }] },
    reviewAllowed: false, canReviewOwner: () => false,
  });
  assert.equal(legSignals.uploadWeekDone, 1);
  assert.equal(legSignals.uploadSuggested, 0);
});
