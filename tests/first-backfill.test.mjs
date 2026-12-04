import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { buildFirstImportReport, createFirstBackfill } from '../sales-inbox/first-backfill.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { businessDate, createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { createCollectionSchedule } from '../sales-inbox/collector/schedule.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import { defaultBusinessProfile } from '../sales-inbox/business-profile.mjs';
import { createDailyGroupNotice } from '../sales-inbox/core/reports.mjs';

const tenant = 'company';
const person = { id: 'p', name: '销售' };
const paired = { id: 'pc', row: { tenant, verifiedSource: 'archive' }, person };
function fixture(t, processStep = async () => ({ status: 'done' })) {
  const folder = mkdtempSync(join(tmpdir(), 'first-backfill-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  let at = Date.parse('2026-12-01T20:00:00+08:00');
  const now = () => at;
  const lead = { id: 'customer', name: '客户', owner: person, enteredAt: '2026-11-30T10:00:00+08:00', events: [] };
  const auth = { ...paired, row: { ...paired.row, verifiedArchiveCutoffAt: at } };
  const open = () => createFirstBackfill({ storage, now, getLead: id => id === lead.id ? lead : null, processStep,
    reconcile: () => ({ messages: new Map([[lead.id, { count: 3, incoming: 1 }]]), claims: [] }) });
  const service = open();
  const token = service.start(auth, 'archive', [lead]);
  const final = { state: 'ok', firstBackfill: { ...token, receiptId: randomUUID() }, evidenceCutoffAt: token.cutoff, pendingClaim: 0, pendingRepair: 0 };
  const current = () => service.get(tenant, person.id);
  return { service, storage, open, token, final, auth, lead, current, now, advance: ms => { at += ms; } };
}

test('cutoff is the last millisecond of the previous profile business day and overrides are frozen and validated', t => {
  const f = fixture(t);
  const now = () => Date.parse('2026-12-02T10:00:00+08:00');
  const create = (config, zone = 'Asia/Shanghai') => createFirstBackfill({ storage: f.storage, now, timezone: () => zone, config });
  const start = (svc, id) => svc.start({ ...f.auth, person: { id } }, 'archive', []);
  const defaultBatch = start(create(), 'default');
  assert.equal(defaultBatch.cutoff, Date.parse('2026-12-01T23:59:59.999+08:00'));
  assert.equal(start(create({ cutoffDate: '2026-11-30' }), 'default').cutoff, defaultBatch.cutoff);
  assert.equal(start(create({ cutoffDate: '2026-11-30' }), 'override').cutoff, Date.parse('2026-11-30T23:59:59.999+08:00'));
  assert.equal(start(create(undefined, 'America/New_York'), 'ny').cutoff, Date.parse('2026-11-30T23:59:59.999-05:00'));
  for (const value of ['2026-02-30', '26-12-01', null, 42]) assert.throws(() => create({ cutoffDate: value }), /cutoffDate/);
  for (const cutoffDate of ['2026-12-02', '2026-12-03']) assert.throws(() => start(create({ cutoffDate }), 'bad'), { code: 'INVALID_BACKFILL_CUTOFF' });
  assert.ok(!create().get(tenant, 'bad'));
});

test('同一员工的两台企微设备分别保留首次整理批次和客户范围', t => {
  const f = fixture(t);
  const employee = { id: 'P-two', name: '双账号员工' };
  const customers = ['a', 'b'].map(userId => ({ id: 'customer-' + userId, owner: employee, wecom: { corpId: 'corp', memberId: userId } }));
  const device = userId => ({ id: 'device-' + userId, person: employee, row: { tenant, corpId: 'corp', userId } });
  const first = f.service.start(device('a'), 'source-a', customers);
  const second = f.service.start(device('b'), 'source-b', customers);
  assert.notEqual(first.id, second.id);
  assert.equal(f.service.policy(device('a')).firstId, first.id);
  assert.equal(f.service.policy(device('b')).firstId, second.id);
  assert.deepEqual(f.service.forPerson(tenant, employee.id).map(batch => batch.rows.map(row => row.id)), [['customer-a'], ['customer-b']]);
  assert.equal(f.open().start(device('a'), 'source-a', customers).id, first.id);
});

test('historical analysis context and table facts exclude live messages already present in the workspace', t => {
  const f = fixture(t);
  const workspace = createChatWorkspace({ folder: dirname(f.storage.filename), loadLeads: () => [] });
  const lead = { ...f.lead, profile: { chats: [
    { at: new Date(f.token.cutoff).toISOString(), text: '预算一万元', from: '客户' },
    { at: new Date(f.token.cutoff + 1).toISOString(), text: '预算九万元', from: '客户' },
  ] } };
  assert.equal(workspace.customerFacts(lead, undefined, f.token.cutoff).incomingCount, 1);
  assert.equal(workspace.readMessages(lead, undefined, true, f.token.cutoff).length, 1);
  const historical = workspace.readAnalysisContext(lead, false, f.token.cutoff);
  assert.ok(!JSON.stringify(historical).includes('九万元'));
  assert.ok(JSON.stringify(workspace.readAnalysisContext(lead, false)).includes('九万元'));
  assert.equal(workspace.readMessages(lead).length, 2);
});

test('a historical receipt after 19:05 still leaves the current daily run due', async () => {
  const now = () => Date.parse('2026-12-02T19:06:00+08:00');
  let phase = 'new', state, runs = 0;
  const schedule = createCollectionSchedule({ now, getState: () => state, setState: value => { state = value; },
    policy: () => ({ firstState: phase, mode: 'daily_once', dailyAt: '19:05', lastHistoryDay: '2026-12-01' }),
    collect() {
      runs++;
      if (phase === 'done') return { outcome: 'success' };
      phase = 'done';
      return { outcome: 'success', dailyReady: true, firstBackfill: { cutoffDate: '2026-12-01' } };
    } });
  await schedule.run();
  assert.equal(state.lastCompletedDay, '2026-12-01');
  await schedule.run();
  assert.equal(state.lastCompletedDay, '2026-12-02');
  await schedule.run();
  assert.equal(runs, 2);
});

test('a restart resumes the next customer step, and publication confirmation gates daily mode', async t => {
  const calls = [];
  let model = false, published = false;
  const f = fixture(t, async stage => {
    calls.push(stage);
    if (stage === 'portrait' && !model) return { status: 'waiting-model', reason: '等待配置模型' };
    if (stage === 'followup' && !published) return { status: 'retry', reason: '等待发布回执' };
    return { status: 'done' };
  });
  assert.throws(() => f.service.start({ ...f.auth, id: 'another' }, 'archive', []), { status: 409 });
  assert.equal(f.service.report(f.auth, f.final).dailyReady, false);
  assert.throws(() => f.service.replay(f.auth, { ...f.final, reviewRequired: true }), { status: 409 });
  await f.service.tick();
  await f.open().tick();
  assert.equal(f.current().rows[0].steps.portrait.status, 'waiting-model');
  await f.service.tick();
  assert.deepEqual(calls, ['grade', 'portrait']);
  model = true; f.advance(60000);
  await f.open().tick();
  await f.open().tick();
  await f.open().tick();
  assert.equal(f.current().state, 'organising');
  assert.equal(f.service.view(f.current()).published, 0);
  published = true; f.advance(60000);
  await f.open().tick();
  assert.deepEqual(calls, ['grade', 'portrait', 'portrait', 'table', 'followup', 'followup']);
  assert.equal(f.current().state, 'ready-for-review');
  assert.equal(f.current().report.pipeline.followupSynced, 1);
  assert.equal(f.current().switchedAt, undefined);
  assert.equal(f.service.timeoutAllowed(tenant, person.id, f.now(), true), false);
  assert.equal(f.service.dailyAllowed(tenant, person.id, businessDate(f.now()), businessDate, true), false);
  f.service.manage(tenant, person.id, f.token.id, 'approve', 'admin', f.token.generation);
  assert.equal(f.current().approvedBy, 'admin');
  assert.equal(f.current().state, 'done');
  assert.equal(f.current().switchedAt, f.now());
  assert.equal(f.service.view(f.current()).published, 1);
});

test('a frozen roster of 199 is reconciled per customer and a waiting customer yields the next tick', async t => {
  const f = fixture(t);
  const auth = { ...f.auth, person: { id: 'large', name: '销售乙' } };
  const leads = Array.from({ length: 199 }, (_, i) => ({ id: String(i), name: '客户' + i, owner: auth.person }));
  const seen = [];
  const service = createFirstBackfill({ storage: f.storage, now: f.now, getLead: id => leads[Number(id)],
    reconcile: () => ({ messages: new Map([['0', { count: 5, incoming: 1 }], ['1', { count: 1, incoming: 0 }]]), claims: [] }),
    processStep: async (stage, lead) => {
      seen.push([stage, lead.id]);
      return lead.id === '0' ? { status: 'waiting-model', reason: '等待模型' } : { status: 'done' };
    } });
  const grant = service.start(auth, 'archive', leads);
  leads[2].owner = { id: 'successor' };
  leads[3] = undefined;
  leads.push({ id: '199', owner: auth.person });
  service.report(auth, { ...f.final, firstBackfill: { ...grant, receiptId: randomUUID() } });
  const progress = service.view(service.get(tenant, 'large'));
  assert.deepEqual(progress.rows.slice(0, 5).map(row => row.label), ['已采到聊天', '无回复', '已转接给他人', '无权读取', '本机无会话']);
  assert.deepEqual([progress.total, progress.collected], [199, 2]);
  await service.tick();
  f.advance(5000);
  await service.tick();
  assert.deepEqual(seen, [['grade', '0'], ['grade', '1']]);
});

test('historic activity stays available for confirmation without automatic write, recovery or group delivery', async t => {
  const f = fixture(t);
  const day = '2026-11-30';
  const profile = defaultBusinessProfile();
  profile.automation.autoUploadDaily = true;
  profile.daily.cutoff = '19:00';
  const writes = [], notifications = [];
  let covered = f.token.cutoff;
  const allowed = (id, date) => f.service.dailyAllowed(tenant, id, date, businessDate, false);
  assert.equal(f.service.dailyAllowed(tenant, '纯企微销售', day, businessDate, false, () => false), true);
  assert.equal(f.service.dailyAllowed(tenant, '已配对销售', day, businessDate, false, () => true), false);
  assert.equal(allowed(person.id, day), false);
  assert.equal(allowed(person.id, businessDate(f.now())), false);
  const notify = createDailyGroupNotice({ storage: f.storage, now: f.now, dailyAllowed: allowed,
    readSyncConfig: () => ({ notify: { feishu: { dailyChatId: 'oc_group' } } }), sendFeishuGroupText: args => notifications.push(args) });
  const today = businessDate(f.now());
  const currentLead = { ...f.lead, id: 'today', enteredAt: new Date(f.now() - 3600000).toISOString() };
  const daily = createSalesDaily({ now: f.now, loadLeads: () => [f.lead, currentLead], peopleFor: () => [person],
    readMessages: () => [], readRecordings: () => [], readProfile: () => profile, readDailyConfig: () => ({}),
    dailyAllowed: allowed, collectionFor: () => ({ paired: true, evidenceCutoffAt: covered }), notifyDaily: notify,
    dailyUpload: { status: (_, date) => date === day ? { syncState: 'needs-review' } : {}, receipt: () => null,
      recover: (_, date) => { writes.push(['recover', date]); return null; },
      upload: (_, date, snapshot, options) => {
        options.beforeWrite();
        writes.push(['upload', date]);
        return { version: 'v1', target: 'daily', confirmedFields: {} };
      } } });
  assert.equal(daily.aggregate([day]).reports[0].activity[0].dailyStatus, '历史日报待确认');
  await daily.tick();
  assert.deepEqual(writes, []);
  f.service.report(f.auth, f.final);
  await daily.tick();
  assert.deepEqual(writes, []);
  for (let step = 0; step < 4; step++) await f.service.tick();
  assert.equal(f.current().state, 'ready-for-review');
  f.service.manage(tenant, person.id, f.token.id, 'approve', 'admin');
  await daily.tick();
  assert.deepEqual(writes, []);
  covered = f.now(); // The scheduled daily scan has now acknowledged today's evidence.
  await daily.tick();
  assert.deepEqual(writes, [['upload', today]]);
  await notify(person, day, { version: 'old', confirmedFields: {} });
  assert.equal(notifications.length, 1);
  assert.ok(notifications[0].text.includes(today));
  assert.equal(f.service.timeoutAllowed(tenant, person.id, f.token.cutoff, false), false);
  assert.equal(f.service.timeoutAllowed(tenant, person.id, f.token.cutoff + 1, false), true);
  assert.equal(f.service.timeoutAllowed(tenant, person.id, f.current().startedAt, false), true);
});

test('an existing clean first sync is grandfathered once, unresolved device reports still require a batch', t => {
  const f = fixture(t);
  const device = { tenant, personId: 'earlier', verifiedSource: 'archive', firstSuccessAt: f.now() - 10,
    evidenceCutoffAt: f.now() - 20, lastSuccessAt: f.now() - 1 };
  const devices = [['old', device], ['pending', { ...device, personId: 'review', reviewRequired: true }]];
  f.service.migrate(devices);
  const old = f.service.get(tenant, 'earlier');
  assert.equal(old.state, 'done');
  assert.equal(old.switchedAt, device.firstSuccessAt);
  f.open().migrate(devices);
  assert.deepEqual(f.service.get(tenant, 'earlier'), old);
  assert.ok(!f.service.get(tenant, 'review'));
});

test('cloud launch freezes the roster, verified re-pair fences the old PC, review/rescan/approval survive restart', async t => {
  const f = fixture(t);
  const person = { id: 'cloud', name: '销售甲' };
  const auth = { ...f.auth, person, row: { ...f.auth.row, corpId: 'c', userId: 'u', pairedAt: f.now() } };
  let notices = 0;
  const open = () => createFirstBackfill({ storage: f.storage, now: f.now,
    reconcile: () => ({ claims: [], messages: new Map() }),
    onReadyForReview() { notices++; throw Error('offline'); } });
  const svc = open();
  const args = { tenant, person: person.id, name: person.name, device: auth.id, corpId: 'c', userId: 'u',
    leads: [{ id: 'removed', owner: person, wecom: { removed: true } }], by: 'admin' };
  const batch = svc.launch(args);
  assert.equal(batch.total, 0);
  assert.equal(svc.policy(auth).syncNow, true);
  assert.throws(() => svc.manage(tenant, person.id, batch.id, 'approve', 'admin'), { status: 409 });
  const token = svc.start(auth, 'archive', []);
  f.advance(1000);
  const replacement = { ...auth, id: 'laptop', row: { ...auth.row, pairedAt: f.now() } };
  const next = svc.start(replacement, 'archive', []);
  assert.ok(next.generation > token.generation);
  const final = grant => ({ ...f.final, firstBackfill: { ...grant, receiptId: randomUUID() } });
  assert.throws(() => svc.report(auth, final(token)), { status: 409 });
  assert.equal(svc.policy(auth).firstState, 'other-device');
  const receipt = final(next);
  assert.equal(svc.report(replacement, receipt).dailyReady, false);
  assert.equal(svc.replay(replacement, receipt).dailyReady, false);
  await Promise.resolve();
  assert.equal(notices, 1);
  const reviewed = open().get(tenant, person.id);
  assert.equal(reviewed.state, 'ready-for-review');
  assert.equal(reviewed.report.deviceId, 'laptop');
  assert.equal(reviewed.report.totals.total, 0);
  svc.manage(tenant, person.id, batch.id, 'rescan', 'admin', next.generation);
  const rescanned = svc.start(replacement, 'archive', []);
  svc.report(replacement, final(rescanned));
  assert.throws(() => svc.manage(tenant, person.id, batch.id, 'approve', 'admin', next.generation), { status: 409 });
  svc.manage(tenant, person.id, batch.id, 'approve', 'admin', rescanned.generation);
  assert.equal(svc.dailyAllowed(tenant, person.id, businessDate(f.now()), businessDate, false), true);
  assert.throws(() => svc.launch(args), { status: 409 });
  const restarted = svc.launch({ ...args, force: true, leads: [{ id: 'new', owner: person }] });
  assert.notEqual(restarted.id, batch.id);
  assert.equal(restarted.total, 1);
  assert.ok(f.storage.doc('first-backfill-audit').entries().some(([, e]) => e.action === 'restart' && e.snapshot.report));
  svc.migrate([['old', { tenant, personId: 'legacy', verifiedSource: 'old', lastSuccessAt: f.now() }]]);
  assert.equal(svc.launch({ ...args, person: 'legacy' }).state, 'collecting');
});

test('review blocks even manual and realtime collector runs until approval', async () => {
  for (const mode of ['realtime', 'daily_once']) {
    let state = 'ready-for-review', count = 0;
    const scheduler = createCollectionSchedule({ policy: () => ({ firstState: state, mode, syncNow: true }),
      collect() { count++; return { outcome: 'success' }; } });
    await scheduler.run(true);
    assert.equal(count, 0);
    state = 'done';
    await scheduler.run(true);
    assert.equal(count, 1);
  }
});

test('report counts use every frozen row, with capped, ranked and redacted detail', () => {
  const rows = Array.from({ length: 58 }, (_, i) => ({ id: 'c' + i, name: '客户13812345678',
    classification: i % 2 ? 'collected' : 'silent', steps: { grade: { status: 'done' }, portrait: { status: 'done' },
      table: { status: 'done' }, followup: { status: 'skipped', reason: '未配置当前负责销售的客户跟进目录' } } }));
  const report = buildFirstImportReport({ rows, person: 'p', name: '员工', device: 'd', cutoffDate: '2026-12-01' }, {
    deviceName: '配对电脑', gradeFor: row => ({ grade: row.id === 'c57' ? 'S' : 'A', reason: '已确认；客户说「机密原话」', source: 'AI' }),
  });
  assert.deepEqual([report.totals.total, report.totals.collected, report.totals.silent], [58, 29, 29]);
  assert.deepEqual([report.grades.S, report.grades.A], [1, 57]);
  assert.deepEqual(report.pipeline, { graded: 58, portraitDone: 58, tableWritten: 58, followupSynced: 0, followupSkipped: 58, exceptionsCount: 58 });
  assert.equal(report.keyCustomers[0].grade, 'S');
  assert.equal(report.exceptions[0].reason, '未配置当前负责销售的客户跟进目录');
  assert.equal(report.exceptions.length, 50);
  assert.equal(report.keyCustomers.length, 50);
  assert.doesNotMatch(JSON.stringify(report), /13812345678|机密原话/);
});

test('an already paired backup can take over a revoked PC, while the frozen corporate identity still gates reports', t => {
  const f = fixture(t);
  const svc = createFirstBackfill({ storage: f.storage, now: f.now, deviceRecord: () => ({ revokedAt: f.now() }),
    reconcile: () => ({ claims: [], messages: new Map() }), getLead: () => f.lead });
  const backup = { ...f.auth, id: 'backup', row: { ...f.auth.row, pairedAt: f.now() - 10000 } };
  const token = svc.start(backup, 'archive', []);
  assert.equal(svc.get(tenant, person.id).device, 'backup');
  assert.equal(token.generation, f.token.generation + 1);
  assert.throws(() => svc.report({ ...backup, row: { ...backup.row, corpId: 'other-company' } }, {
    ...f.final, firstBackfill: { ...token, receiptId: randomUUID() },
  }), { status: 409 });
});
