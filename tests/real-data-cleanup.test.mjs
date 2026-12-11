import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { cleanupLegacySimulation } from '../sales-inbox/real-data-cleanup.mjs';
import { createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';

function directory(t) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-real-cleanup-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}
const put = (folder, name, value) => writeFileSync(join(folder, name), JSON.stringify(value));
const get = (folder, name) => JSON.parse(readFileSync(join(folder, name), 'utf8'));
const seed = { id: 'DEMO-001', name: '旧默认客户', source: '企业微信 · 模拟', events: [] };
const workshop = { id: 'demo-01', name: '演练后改过名称', source: '企业微信', owner: { id: 'wei', name: '魏然' },
  enteredAt: '2026-11-18T08:00:00+08:00', events: [{ type: 'follow', text: '旧演练补充' }] };
const knowledge = { title: '试用流程', body: '记录试用人数、角色和期望日期。开通时间由交付确认后再回复。' };
const caseFixture = {
  id: 'timing-success', title: '赶在内部演示前确认试用范围', outcome: '有推进',
  situation: '客户给出下周演示时间，试用人员和权限还待确认。',
  action: '先对齐人员与角色，再根据现有排期给出可行范围。',
  lesson: '拿到演示日期后，先确认首批人数和要看的流程，再请交付方核实开通时间。',
  tags: ['试用', '演示', '权限'], status: 'withdrawn', reviewedAt: '2026-11-20T03:00:00Z',
};

test('chat workspace ignores legacy URL roles and requires the authenticated caller', async t => {
  const folder = directory(t);
  const lead = { id: 'real-customer', name: '客户', owner: { id: 'sales-one', name: '销售' }, events: [] };
  const workspace = createChatWorkspace({ folder, archivePath: join(folder, 'absent.db'), loadLeads: () => [lead] });
  const url = 'http://localhost/api/sales/chat-workspace?actor=manager';
  assert.equal((await workspace(new Request(url))).status, 401);
  const response = await workspace(new Request(url), 'sales-one');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).customers.length, 1);
});

test('mixed records: remove proven fixtures and their derivatives, preserve real and ambiguous data with exact backups', t => {
  const folder = directory(t);
  const real = {
    id: 'WECOM-real', name: '许知远', source: '企微客户联系', wecom: true, owner: { id: 'employee-real', name: '真实销售' },
    note: '企微新增测试客户，等待接待人记录首联。', grade: 'A',
    events: [{ type: 'follow', text: '【测试】客户正在测试采购的设备', at: '2026-11-19T03:00:00Z' },
      { type: 'grade', toGrade: 'A', decision: 'manual' }],
  };
  const local = { id: 'local-wecom-real', name: '演练客户', localWeComImported: true, wecom: { local: true },
    source: '企微本机导入', events: [] };
  const manual = { id: 'manual-real', name: '禾川科技', source: '人工录入', note: '测试备注是客户原话', events: [] };
  const ambiguous = { id: 'demo-02', name: '方可', source: '企业微信', owner: { id: 'luo' },
    enteredAt: '2026-11-21T08:00:00+08:00', events: [] };
  const pilot = { id: 'FEISHU-fixture', name: '试点假客户', feishuPilot: true, source: '旧来源 · 飞书模拟', events: [] };
  const realRows = [real, local, manual, ambiguous];
  put(folder, 'leads.json', [seed, workshop, pilot, ...realRows]);
  put(folder, 'lead.json', seed);
  const realCase = { id: 'real-case', reviewId: 'real-analysis', title: '真实人工案例', status: 'published', lesson: '保留人工确认内容' };
  const customCase = { id: 'custom-case', title: caseFixture.title, lesson: '同标题的真实人工经验', status: 'published' };
  put(folder, 'chat-workspace.json', {
    bindings: [{ leadId: workshop.id, chatKey: '["desktop-a","thread-01"]' }, { leadId: real.id, chatKey: 'real-chat' }],
    analyses: [
      { id: 'fake-review', leadId: workshop.id, kind: 'review', model: 'real-ai' },
      { id: 'recorded-simulation', leadId: real.id, kind: 'review', model: '演练回放' },
      { id: 'real-analysis', leadId: real.id, kind: 'review', model: 'real-ai', references: [] },
      { id: 'reply-real', leadId: real.id, kind: 'reply', references: [{ id: 'timing-success' }] },
      { id: 'unrecognized-record', futureField: 'keep unknown structures' },
    ],
    cases: [caseFixture, { id: 'fake-case', reviewId: 'fake-review', title: '从假复盘提名' },
      { id: 'model-case', reviewId: 'recorded-simulation', title: '演练模型结果' }, realCase, customCase],
    extra: { futureSetting: true },
  });
  put(folder, 'chat-product-notes.json', [knowledge, { title: knowledge.title, body: '这是真实公司的不同流程' }]);
  put(folder, 'sales-grade-suggestions.json', {
    [workshop.id]: { grade: 'S' }, [real.id]: { grade: 'A', reason: '真实依据' }, [ambiguous.id]: { grade: 'B' },
  });
  for (const name of ['communication-reviews.json', 'appointment-reviews.json', 'diagnosis-reviews.json']) {
    put(folder, name, { ['2026-11-18|' + workshop.id]: { confirmation: { by: 'wei' } },
      ['2026-11-19|' + real.id]: { confirmation: { by: 'employee-real' } } });
  }
  put(folder, 'customer-master-sync.json', { [pilot.id]: { receipt: { recordId: 'recOld' } }, [real.id]: { receipt: { recordId: 'recReal' } } });
  put(folder, 'personnel-feishu-sync.json', { '2026-11-19|employee-real': { receipt: { recordId: 'recDaily' } } });
  put(folder, 'daily-feishu-simulation.json', { auto: true, tables: { daily: [], focus: [] } });
  put(folder, 'wecom-test-notices.json', { [real.id]: { delivered: true } });
  const realSqliteBytes = Buffer.from('opaque real employee database: must never be opened or changed');
  writeFileSync(join(folder, 'employee-wecom-chats.sqlite'), realSqliteBytes);
  // Backup verification must preserve whitespace/BOM, not just equivalent JSON.
  const legacyRaw = Buffer.from('\uFEFF  ' + JSON.stringify(seed) + '\r\n');
  writeFileSync(join(folder, 'lead.json'), legacyRaw);
  const originals = new Map(readdirSync(folder).map(name => [name, readFileSync(join(folder, name))]));

  const result = cleanupLegacySimulation(folder);
  assert.equal(result.changed, true);
  assert.deepEqual(result.removedLeadIds, ['DEMO-001', 'FEISHU-fixture', 'demo-01']);
  assert.deepEqual(get(folder, 'leads.json'), realRows);
  assert.equal(existsSync(join(folder, 'lead.json')), false);
  const cleaned = get(folder, 'chat-workspace.json');
  assert.deepEqual(cleaned.bindings, [{ leadId: real.id, chatKey: 'real-chat' }]);
  assert.deepEqual(cleaned.analyses, [{ id: 'unrecognized-record', futureField: 'keep unknown structures' }]);
  assert.deepEqual(cleaned.cases, [realCase, customCase]);
  assert.deepEqual(cleaned.extra, { futureSetting: true });
  assert.deepEqual(get(folder, 'chat-product-notes.json'), [{ title: knowledge.title, body: '这是真实公司的不同流程' }]);
  assert.deepEqual(get(folder, 'sales-grade-suggestions.json'), { [real.id]: { grade: 'A', reason: '真实依据' }, [ambiguous.id]: { grade: 'B' } });
  for (const name of ['communication-reviews.json', 'appointment-reviews.json', 'diagnosis-reviews.json']) {
    assert.deepEqual(Object.keys(get(folder, name)), ['2026-11-19|' + real.id]);
  }
  assert.deepEqual(get(folder, 'customer-master-sync.json'), { [real.id]: { receipt: { recordId: 'recReal' } } });
  assert.deepEqual(get(folder, 'personnel-feishu-sync.json'), { '2026-11-19|employee-real': { receipt: { recordId: 'recDaily' } } });
  assert.equal(existsSync(join(folder, 'daily-feishu-simulation.json')), false);
  assert.equal(existsSync(join(folder, 'wecom-test-notices.json')), false);
  assert.deepEqual(readFileSync(join(folder, 'employee-wecom-chats.sqlite')), realSqliteBytes);
  for (const name of result.changedFiles) assert.deepEqual(readFileSync(join(result.backupDirectory, 'files', name)), originals.get(name));
  const manifest = get(result.backupDirectory, 'manifest.json');
  assert.equal(manifest.completed, true);
  assert.deepEqual(manifest.appliedFiles, result.changedFiles);

  const again = cleanupLegacySimulation(folder);
  assert.equal(again.changed, false);
  assert.equal(again.backupDirectory, null);
  assert.deepEqual(readdirSync(join(folder, '.real-data-backups')), [basename(result.backupDirectory)]);
});

test('a real-only store, real legacy record, and unknown DEMO IDs stay byte-for-byte unchanged', t => {
  const folder = directory(t);
  const real = { id: 'DEMO-001', name: '真实人工客户', source: '人工录入', note: '测试采购需求', events: [] };
  put(folder, 'leads.json', [real, { id: 'DEMO-anything', name: '测试项目', events: [] },
    { id: 'demo-06', enteredAt: '2026-11-18T08:00:00+08:00', source: '企业微信', owner: { id: 'real-owner' } }]);
  put(folder, 'lead.json', real);
  put(folder, 'chat-workspace.json', { bindings: [], cases: [], analyses: [
    { id: 'real-analysis', kind: 'portrait', leadId: real.id, summary: '真实结论', model: 'real-ai' },
  ] });
  const before = new Map(readdirSync(folder).map(name => [name, readFileSync(join(folder, name))]));
  const result = cleanupLegacySimulation(folder);
  assert.equal(result.changed, false);
  assert.equal(result.backupDirectory, null);
  for (const [name, raw] of before) assert.deepEqual(readFileSync(join(folder, name)), raw);
  assert.equal(existsSync(join(folder, '.real-data-backups')), false);
});

test('known demo product knowledge invalidates AI caches without removing real human decisions or cases', t => {
  const folder = directory(t);
  const lead = { id: 'real-manual', name: '真实客户', grade: 'A', events: [{ type: 'grade', decision: 'manual', toGrade: 'A' }] };
  const humanCase = { id: 'curated-case', reviewId: 'old-real-review', title: '人工核过的真实案例', status: 'published' };
  put(folder, 'leads.json', [lead]);
  put(folder, 'chat-product-notes.json', [knowledge]);
  put(folder, 'chat-workspace.json', { bindings: [], cases: [humanCase], analyses: [
    { id: 'old-real-review', kind: 'review', leadId: lead.id, references: [], model: 'actual-model' },
  ] });
  const result = cleanupLegacySimulation(folder);
  assert.deepEqual(result.removedLeadIds, []);
  assert.deepEqual(get(folder, 'leads.json'), [lead]);
  assert.deepEqual(get(folder, 'chat-workspace.json').analyses, []);
  assert.deepEqual(get(folder, 'chat-workspace.json').cases, [humanCase]);
});

test('manual test state and reserved preview keys are archived without deleting copied real customer data', t => {
  const folder = directory(t);
  const runId = 'TEST-3083-12345678-abc';
  const person = { id: runId + '-SALES', name: '旧联调销售' };
  const lead = { id: runId + '-CUSTOMER', name: '旧联调客户', owner: person, events: [] };
  put(folder, 'feishu-manual-test.json', { date: '2026-11-18', person, lead, records: {}, receipts: [] });
  put(folder, 'feishu-manual-test.json.projection', { tables: { daily: [], focus: [] } });
  put(folder, 'personnel-feishu-sync.json', { ['2026-11-18|' + person.id]: { receipt: {} }, '2026-11-18|real-owner': { receipt: { recordId: 'recReal' } } });
  put(folder, 'leads.json', [lead, { id: 'real', name: '真实客户' }]);
  // Caller-selected filename intentionally collides with backup metadata's name.
  put(folder, 'manifest.json', { keep: { important: 'real state' },
    'customer-master-demo': { customerId: 'real', row: { id: 'preview-01234' }, simulationHistory: [] },
    'customer-master-two-step-trial': { receipts: [] } });
  const originalPreview = readFileSync(join(folder, 'manifest.json'));
  const result = cleanupLegacySimulation(folder);
  assert.deepEqual(get(folder, 'leads.json'), [{ id: 'real', name: '真实客户' }]);
  assert.deepEqual(get(folder, 'personnel-feishu-sync.json'), { '2026-11-18|real-owner': { receipt: { recordId: 'recReal' } } });
  assert.deepEqual(get(folder, 'manifest.json'), { keep: { important: 'real state' } });
  assert.deepEqual(readFileSync(join(result.backupDirectory, 'files', 'manifest.json')), originalPreview);
  assert.equal(get(result.backupDirectory, 'manifest.json').completed, true);
  assert.equal(existsSync(join(folder, 'feishu-manual-test.json')), false);
  assert.equal(existsSync(join(folder, 'feishu-manual-test.json.projection')), false);
});

test('conflicting real provenance and duplicate real IDs are preserved instead of treating IDs as deletion authority', t => {
  const folder = directory(t);
  const protectedLead = { ...workshop, wecom: true, feishuPilot: true };
  const manualReal = { id: seed.id, source: '人工录入', name: '与旧演练 ID 重名的真实记录' };
  put(folder, 'leads.json', [seed, protectedLead, manualReal]);
  put(folder, 'sales-grade-suggestions.json', { [seed.id]: { grade: 'A', reason: '来源无法区分时保留' } });
  const result = cleanupLegacySimulation(folder);
  assert.deepEqual(get(folder, 'leads.json'), [protectedLead, manualReal]);
  assert.deepEqual(get(folder, 'sales-grade-suggestions.json'), { [seed.id]: { grade: 'A', reason: '来源无法区分时保留' } });
  assert.deepEqual(result.removedLeadIds, []);
  assert.equal(result.warnings.length, 2);
});

test('empty and missing stores remain empty; unreadable JSON is reported and preserved', t => {
  const folder = directory(t);
  assert.equal(cleanupLegacySimulation(folder).changed, false);
  assert.deepEqual(readdirSync(folder), []);
  const absent = join(folder, 'not-created');
  assert.equal(cleanupLegacySimulation(absent).changed, false);
  assert.equal(existsSync(absent), false);
  writeFileSync(join(folder, 'leads.json'), '{ "id": invalid-json');
  const result = cleanupLegacySimulation(folder);
  assert.equal(result.changed, false);
  assert.equal(result.warnings.length, 1);
  assert.equal(readFileSync(join(folder, 'leads.json'), 'utf8'), '{ "id": invalid-json');
});

test('daily APIs require trusted identity, reject retired views/actions and retain real follow-up and upload', async () => {
  const person = { id: 'employee-real', name: '真实销售' };
  let leads = [{ id: 'real-lead', owner: person, name: '真实客户', events: [],
    wecom:{corpId:'corp',memberId:'rep'}, enteredAt:'2020-01-02T09:00:00+08:00' }];
  let uploadCount = 0;
  const daily = createSalesDaily({ loadLeads: () => leads, updateLead: (id, update) => {
      const index = leads.findIndex(lead => lead.id === id);
      const saved = update(leads[index]);
      leads[index] = saved;
      return saved;
    }, peopleFor: () => [person], dailyPeople: () => ({accounts:new Map([['WA-corp-rep',{employeeId:person.id}]])}),
    dailyUpload: { upload: async (employee, date, readReport) => {
      uploadCount++;
      assert.equal(employee.id,'WA-corp-rep');
      assert.equal(employee.name,person.name);
      assert.equal(readReport().metrics.phoneCalls, 0);
      return { date, recordId: 'recVerified' };
    } },
  });
  const request = (body, query = '') => new Request('http://127.0.0.1/api/sales/daily' + query, body
    ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  assert.equal((await daily(request(null, '?actor=manager'))).status, 401);
  assert.equal((await daily(request(null, '?view=feishu-preview'), 'manager')).status, 404);
  assert.equal((await daily(request(null, '?view=feishu-manual-test'), 'manager')).status, 404);
  assert.equal((await daily(request({ action: 'handoff', id: 'real-lead', owner: 'other' }), person.id)).status, 400);
  assert.equal((await daily(request({ action: 'feishu-sim-start', id: 'real-lead' }), person.id)).status, 400);
  assert.equal((await daily(request({ action: 'backfill', id: 'real-lead', occurredAt: '2020-01-02T10:00',
    channel: '电话', note: '真实客户确认测试设备采购需求' }), person.id)).status, 200);
  assert.equal(leads[0].events.length, 1);
  assert.equal(leads[0].events[0].recordedBy, person.id);
  assert.deepEqual(leads[0].owner, person);
  const upload = await daily(request({ action: 'daily-upload', date: '2020-01-02' }), person.id);
  assert.equal(upload.status, 200);
  assert.equal((await upload.json()).receipt.recordId, 'recVerified');
  assert.equal(uploadCount, 1);
  const unbound = await daily(request({ action: 'daily-upload', date: '2020-01-02' }), 'manager');
  assert.deepEqual(await unbound.json(), { rows:[], receipt:null });
  assert.equal(uploadCount,1);
  const managerBackfill = await daily(request({ action: 'backfill', id: 'real-lead',
    occurredAt: '2020-01-02T10:30', channel: '电话', note: '管理员协助补录电话记录' }), 'manager');
  assert.equal(managerBackfill.status, 200);
  assert.equal(leads[0].events[0].recordedBy, 'manager');
});
