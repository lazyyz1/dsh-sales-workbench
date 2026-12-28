import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants as sql, DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';

const tenantKey = 'tenant', corp = 'wwTest', day = 86400000;
const path = '/sales/m-api/read-tools/sales.focusCustomers.v1';
const held = weComCustomerId(corp, 'held-F4');

// The real pool reads its selection once, before Core loads in this test process.
const folder = mkdtempSync(join(tmpdir(), 'sales-f4-pool-'));
const prior = process.env.DSH_SALES_FOLLOWUP_HOLD_FILE;
try {
  const file = join(folder, 'selection.json');
  writeFileSync(file, JSON.stringify({ tenant: tenantKey, corp, ids: [held], afterSeq: 0, since: '2026-12-01' }));
  process.env.DSH_SALES_FOLLOWUP_HOLD_FILE = file;
  await import('../sales-inbox/followup-pool.mjs');
} finally {
  if (prior === undefined) delete process.env.DSH_SALES_FOLLOWUP_HOLD_FILE;
  else process.env.DSH_SALES_FOLLOWUP_HOLD_FILE = prior;
  rmSync(folder, { recursive: true, force: true });
}

const { fixture } = await import('./fixtures/b1-mobile.mjs');
const { insertCustomer } = await import('../sales-inbox/store/schema.mjs');
const { ensureIntakeFacts } = await import('../sales-inbox/modules/intake-master/facts.mjs');
const { ensureEvidenceSchema } = await import('../sales-inbox/modules/evidence-guard/evidence.mjs');
const { setupSpeakerStore } = await import('../sales-inbox/modules/merge/speaker-store.mjs');
const { createCustomerAccess } = await import('../sales-inbox/modules/mobile-api/customer-access.mjs');
const { actorContext } = await import('../sales-inbox/platform/authorization.mjs');
const { collectSalesBoardV2Signals } = await import('../sales-inbox/platform/boss-board-v2-signals.mjs');
const { execute } = await import('../sales-inbox/modules/read-tools/tools/focus-customers.mjs');
const { project } = await import('../sales-inbox/modules/read-tools/projections/focus-customers.mjs');

function setup(t, { complete = true } = {}) {
  const env = { DSH_SALES_READ_TOOLS: '1', DSH_SALES_READ_TOOL_FOCUS: '1', DSH_SALES_READ_TOOL_TEAM_SCOPE: '1' };
  const external = t.mock.fn(() => assert.fail('禁止外部请求和模型调用'));
  const f = fixture(t, { env, screenshotFetch: external, transcribe: external });
  const { storage, accounts, write, now, office, boss, manager, seller, admin, core } = f;
  office.employeeRoles[boss.id].sales = 'admin';
  env.DSH_SALES_READ_TOOLS_EMPLOYEES = [boss.id, manager.id].join(',');
  write(db => {
    ensureIntakeFacts(db);
    ensureEvidenceSchema(db);
    if (complete) setupSpeakerStore(db);
    const assign = db.prepare('UPDATE people_access SET teams=? WHERE person_id=?');
    for (const person of [manager, seller]) assign.run('["east"]', person.id);
    assign.run('["west"]', admin.id);
  });
  function add(id, crm = {}, extra = {}, owner = seller) {
    const lead = { id, tenantKey, name: 'F4_SECRET_NAME', phone: '13900004321', events: [],
      owner: { id: owner.id, name: 'F4_SECRET_OWNER' },
      wecom: { corpId: corp, memberId: owner.name, externalId: id },
      crmV2: { stage: 'contacting', sabcGrade: 'A', gradeSource: 'manual', stageSource: 'F4_SECRET_SOURCE',
        tags: [{ kind: 'budget', value: 'F4_SECRET_BUDGET' }], ...crm }, ...extra };
    write(db => insertCustomer(db, lead));
    return lead;
  }
  function login(person = boss) {
    const cookie = accounts.loginCompanyFeishu({ appId: 'app', tenantKey, name: person.name,
      userId: person.name, openId: 'ou_' + person.name }, { tenantKey }).headers.get('set-cookie').split(';')[0];
    const session = accounts.readTeamSession(cookie, 'app', tenantKey);
    const { token } = core.mobileLogin.issuePcSession(session, cookie.split('=')[1]);
    return async (args = {}, status = 200) => {
      const request = new Request('https://offline.invalid' + path, { method: 'POST', body: JSON.stringify(args),
        headers: { cookie, authorization: 'Bearer ' + token, 'content-type': 'application/json' } });
      const response = await core.routes.get(path)(request);
      const body = await response.json();
      assert.equal(response.status, status, JSON.stringify(body));
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.doesNotMatch(JSON.stringify(body), /F4_SECRET|13900004321|customerId|customerRef|drilldown|stageSource|daysSinceLastUpload|ownerName|budget|quote|WECOM-/i);
      if (status === 200) assert.equal(body.semantics.modelCalls, 0);
      else assert.equal(body.data, undefined);
      return body;
    };
  }
  const actor = { ...actorContext(boss.id, ['boss'], () => {}, { tenantId: tenantKey }), sessionKind: 'boss_feishu' };
  const customerAccess = createCustomerAccess({ storage, now });
  const scope = ids => ({ actor, tenantKey, allowedPersonIds: new Set(ids), asOf: new Date(now()).toISOString() });
  const read = (context, ratingFor, customerFactsCompact) => storage.read(db => storage.runOn(db, () =>
    execute({ db, context, args: { groupBy: 'sales' }, deps: { storage, accounts, customerAccess, ratingFor, customerFactsCompact } })));
  function board({ allowedPersonIds }, customerFactsCompact) {
    const mobileAccess = customerAccess.snapshot({ actor, session: { sessionKind: actor.sessionKind },
      workspaceTenant: () => tenantKey, ownerTenantFor: id => accounts.directory.get(id)?.feishu_tenant });
    return collectSalesBoardV2Signals({ storage, accounts, tenantKey, at: now(), dates: ['2026-12-10'],
      allowedPersonIds, scoped: id => allowedPersonIds.has(id), mobileAccess, customerFactsCompact });
  }
  t.after(() => assert.equal(external.mock.callCount(), 0));
  return { ...f, env, add, login, scope, board, read };
}

test('F4 · 同时点逐户对账 S/A、逾期、持久化阶段与复核衰减，过滤失效和无归属证明客户', async t => {
  const f = setup(t);
  const late = { nextFollowAt: '2026-12-09' };
  const decays = { gradeReviewAt: '2026-12-08T01:00:00Z' };
  f.add('S-new', { stage: 'new', sabcGrade: 'S', ...late });
  f.add('A-ai', { gradeSource: 'ai', ...late, gradeReviewAt: '2026-12-09T01:00:00Z' },
    { contactRestriction: '只接受文字，不要打电话' });
  f.add('S-to-A', { stage: 'proposal', sabcGrade: 'S', ...decays }, {}, f.manager);
  f.add('S-rule', { stage: 'appointed', sabcGrade: 'S', gradeSource: 'rule', ...late },
    { tenantKey: undefined }, f.manager);
  f.add('A-to-B', decays);
  for (const sabcGrade of ['B', 'C', 'pending']) f.add('grade-' + sabcGrade, { sabcGrade });
  for (const stage of ['won', 'lost', 'sleeping']) {
    f.add('stage-' + stage, { stage });
    f.add('terminal-' + stage, { terminalType: stage });
  }
  f.add('non-target', { nonTarget: true });
  f.add('removed', {}, { wecom: { corpId: corp, removed: true } });
  f.add('legacy', {}, { crmV2: undefined, grade: 'S' });
  f.add('DEMO-not-master');
  f.add('other-tenant', {}, { tenantKey: 'other' });
  f.add('no-proof', {}, { wecom: { corpId: 'unverified' } });
  f.add(held);
  const former = f.employee('former', 'sales_rep');
  f.add('departed', {}, {}, former);
  f.write(db => db.prepare("UPDATE people SET status='disabled' WHERE id=?").run(former.id));
  const context = f.scope(f.accounts.activeSalesMembers(tenantKey).map(p => p.id));
  const board = f.board(context);
  assert.deepEqual(board.saPipelineIds, new Set(['S-new', 'A-ai', 'S-to-A', 'S-rule']));
  const seen = new Set();
  const raw = f.read(context, lead => { seen.add(lead.id); });
  assert.deepEqual(seen, board.saPipelineIds);
  const ask = f.login();
  const { status, coverage, data } = await ask();
  assert.equal(status, 'ok');
  assert.deepEqual(coverage, { pipeline: 'ok', screenshots: 'ok', materials: 'ok' });
  assert.deepEqual(data, { totalPipeline: 4, byGrade: { S: 2, A: 2 },
    byStage: { new: 1, contacting: 1, proposal: 1, appointed: 1 }, bySales: [],
    signals: { screenshotSuggested7d: 4, uploadedMaterialCount: 0, overduePipelineCount: 2,
      nonManualGradeCount: 2, reviewDueOrDowngradedCount: 2, textOnlyLimitCount: 1 } });
  assert.equal(data.totalPipeline, board.saPipeline);
  assert.equal(data.signals.overduePipelineCount, board.saOverdue);
  const grouped = (await ask({ groupBy: 'sales' })).data;
  assert.deepEqual(grouped.bySales.map(r => [r.personId, r.total, r.overduePipelineCount]).sort(),
    board.bySales.map(r => [r.personId, r.saPipeline, r.saOverdue]).sort());
  assert.equal(raw.totalPipeline, data.totalPipeline);
  const facts = lead => {
    assert.equal(lead.id, 'S-new');
    return { count: 1, firstOutgoingAt: '2026-12-07T02:00:00Z' };
  };
  assert.equal(f.read(context, () => null, facts).overduePipelineCount, 3);
  assert.equal(f.board(context, facts).saOverdue, 3);
});

test('F4 · 人工、AI、规则按来源计数，人工 S 衰减为 A 及双重复核标记各计一次', async t => {
  const f = setup(t);
  const ask = f.login();
  const check = async (nonManual, review) => {
    const { data } = await ask();
    assert.equal(data.signals.nonManualGradeCount, nonManual);
    assert.equal(data.signals.reviewDueOrDowngradedCount, review);
    assert.equal(data.byGrade.S, 0);
  };
  f.add('manual', { gradeSource: 'manual' });
  await check(0, 0);
  f.add('decayed', { sabcGrade: 'S', gradeSource: 'manual', gradeReviewAt: '2026-12-08T01:00:00Z' });
  await check(0, 1);
  f.add('ai', { gradeSource: 'ai' });
  f.add('rule', { gradeSource: 'rule' });
  await check(2, 1);
  f.add('both', { autoDowngraded: true, gradeReviewAt: '2026-12-09T01:00:00Z' });
  f.add('due', { gradeReviewAt: '2026-12-09T01:00:00Z' });
  await check(2, 3);
});

function screenshot(f, id, age, { corpId = corp, revoked = false } = {}) {
  f.write(db => {
    const batch = id + '-' + age;
    db.prepare(`INSERT INTO confirmed_screenshot_batches
      (batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at,revoked_at)
      VALUES (?,?,?,?,?,?,?)`).run(batch, tenantKey, corpId, id, JSON.stringify([batch]), f.now() - age, revoked ? f.now() : null);
    db.prepare(`INSERT INTO evidence_messages
      (id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,occurred_at,observed_at,revoked_at)
      VALUES (?,?,?,?,'incoming','F4_SECRET_QUOTE','screenshot_vlm',?,?,?,?)`)
      .run(batch, tenantKey, corpId, id, batch, '2026-12-01', '2026-12-01', revoked ? '2026-12-10' : null);
  });
}

function recording(f, id) {
  f.write(db => {
    db.prepare("INSERT INTO phone_recordings VALUES ('audio',?,?,'hash','2026-12-09','{}')").run(id, tenantKey);
    db.exec(`INSERT INTO audio_transcript_versions VALUES ('audio',1,'{"segments":[{"text":"F4_SECRET_AUDIO"}]}')`);
  });
}

test('F4 · 近七天截图与四类入档材料独立，录音及已核 MD 同时计入两个信号', async t => {
  const f = setup(t);
  f.add('audio-only');
  recording(f, 'audio-only');
  const ask = f.login();
  const audio = (await ask()).data.signals;
  assert.equal(audio.uploadedMaterialCount, 1);
  assert.equal(audio.screenshotSuggested7d, 1);
  f.add('md-only');
  f.write(db => {
    db.exec(`INSERT INTO transcript_materials VALUES ('tenant','wwTest','md-only','md','hash','F4_SECRET_MD','2026-12-08','2026-12-09','actor');
      INSERT INTO speaker_reviews VALUES ('tenant','wwTest','md-only','md',1,'actor','2026-12-09','{"lines":[]}')`);
  });
  const md = (await ask()).data.signals;
  assert.equal(md.uploadedMaterialCount, 2);
  assert.equal(md.screenshotSuggested7d, 2);
  f.add('paste', {}, { events: [{ type: 'follow', source: 'paste', text: 'F4_SECRET_PASTE', at: '2026-12-08' }] });
  f.add('miss', {}, { events: [{ type: 'attempt', source: 'paste', quickTags: ['未接通'] }] });
  f.add('old');
  f.add('fresh');
  screenshot(f, 'old', 7 * day);
  screenshot(f, 'fresh', 7 * day - 1);
  screenshot(f, 'audio-only', 8 * day);
  screenshot(f, 'miss', day, { revoked: true });
  screenshot(f, 'miss', 2 * day, { corpId: 'other' });
  const { data } = await ask();
  assert.equal(data.totalPipeline, 6);
  assert.equal(data.signals.screenshotSuggested7d, 5);
  assert.equal(data.signals.screenshotSuggested7d, f.board(f.scope([f.seller.id])).uploadSuggested);
  assert.equal(data.signals.uploadedMaterialCount, 5);
});

test('F4 · 仅文字需允许发消息，全面勿扰、旧 D、暂停和新授权电话不计', t => {
  const f = setup(t);
  const text = { contactRestriction: '只用微信' };
  f.add('formal', {}, text);
  f.add('stopped', { contactRestricted: true }, text);
  f.add('legacy-D', {}, { ...text, grade: 'D' });
  f.add('stop-and-text', {}, { contactRestriction: '请勿联系，只用微信' });
  f.add('global', {}, text);
  f.add('channel');
  f.add('paused', {}, text);
  f.add('resumed');
  const channel = { evidence: { at: '2026-12-08' } };
  function ratingFor(lead) {
    if (lead.id === 'global') return { globalStop: {}, canProactiveOutreach: false };
    if (!['channel', 'resumed', 'paused'].includes(lead.id)) return;
    const restriction = { channel, status: lead.id === 'paused' ? 'paused' : 'open' };
    if (lead.id === 'resumed') {
      restriction.allowance = { channel: '电话', day: '2026-12-10' };
      restriction.recontactProof = { evidence: { at: '2026-12-09' } };
    }
    const active = { id: 'P', restriction };
    return { active, items: [active], canProactiveOutreach: true };
  }
  const raw = f.read(f.scope([f.seller.id]), ratingFor);
  assert.equal(raw.totalPipeline, 8);
  assert.equal(raw.textOnlyLimitCount, 2);
});

test('F4 · 缺材料表或截图表只降级对应指标，完整空池可报零', async t => {
  const f = setup(t, { complete: false });
  const ask = f.login();
  const incomplete = await ask();
  assert.equal(incomplete.status, 'partial');
  assert.deepEqual(incomplete.coverage, { pipeline: 'ok', screenshots: 'ok', materials: 'unavailable' });
  assert.equal(incomplete.data.signals.uploadedMaterialCount, null);
  f.write(setupSpeakerStore);
  const empty = await ask();
  assert.equal(empty.status, 'ok');
  assert.equal(empty.data.totalPipeline, 0);
  assert.ok(Object.values(empty.data.signals).every(n => n === 0));
  f.add('without-batches');
  f.write(db => db.exec('DROP TABLE confirmed_screenshot_batches'));
  const partial = await ask({ groupBy: 'sales' });
  assert.equal(partial.status, 'partial');
  assert.deepEqual(partial.coverage, { pipeline: 'ok', screenshots: 'unavailable', materials: 'ok' });
  assert.equal(partial.data.totalPipeline, 1);
  assert.equal(partial.data.signals.screenshotSuggested7d, null);
  assert.equal(partial.data.signals.uploadedMaterialCount, 0);
  assert.ok(partial.data.bySales.every(row => row.screenshotSuggested7d === null));
});

test('F4 · 投影重新构造白名单，不透传嵌套字段、范围外人员或非数值指标', t => {
  const f = setup(t);
  f.add('F4_SECRET_ID');
  const context = f.scope([f.seller.id]);
  const raw = f.read(context, () => null);
  const extra = { customerId: 'F4_SECRET_ID', drilldown: ['F4_SECRET'], ownerName: 'F4_SECRET_OWNER' };
  for (const item of [raw, raw.byGrade, raw.byStage, raw.bySales[0]]) Object.assign(item, extra);
  raw.bySales.push({ personId: f.admin.id, personName: 'F4_SECRET_OTHER' });
  raw.overduePipelineCount = extra;
  const data = project(raw, context, { groupBy: 'sales' }).data;
  assert.doesNotMatch(JSON.stringify(data), /F4_SECRET/);
  assert.equal(data.signals.overduePipelineCount, null);
  assert.equal(data.bySales.length, 1);
  assert.deepEqual(project(raw, context, { groupBy: 'none' }).data.bySales, []);
});

const forbidden = new Set(['sales_private_reviews', 'sales_private_review_sources', 'sales_private_review_tactics',
  'sales_case_cards', 'sales_case_sources', 'sales_case_audit', 'sales_tactic_atoms']);

// The fixture uses a fresh read-only connection for each projection, including the two live checks.
function guardConnections(t) {
  const proto = DatabaseSync.prototype;
  const { prepare, exec, close } = proto;
  const open = new Set(), reads = new Set(), blocked = [], changes = [];
  const allowed = new Set([sql.SQLITE_SELECT, sql.SQLITE_FUNCTION, sql.SQLITE_TRANSACTION,
    sql.SQLITE_SAVEPOINT, sql.SQLITE_RECURSIVE]);
  function guard(db) {
    if (open.has(db)) return;
    open.add(db);
    exec.call(db, 'PRAGMA query_only=ON');
    db.setAuthorizer((action, table, arg) => {
      if (action === sql.SQLITE_READ) reads.add(table);
      if (allowed.has(action) || (action === sql.SQLITE_READ && !forbidden.has(table)) ||
          (action === sql.SQLITE_PRAGMA && (['busy_timeout', 'foreign_keys', 'table_info'].includes(table) ||
            (arg === null && ['schema_version', 'query_only'].includes(table))))) return sql.SQLITE_OK;
      blocked.push([action, table, arg]);
      return sql.SQLITE_DENY;
    });
  }
  for (const method of ['prepare', 'exec', 'createTagStore']) {
    const run = proto[method];
    t.mock.method(proto, method, function (...args) { guard(this); return run.apply(this, args); });
  }
  t.mock.method(proto, 'close', function () {
    if (open.delete(this)) {
      changes.push(prepare.call(this, 'SELECT total_changes() AS n').get().n);
      assert.equal(prepare.call(this, 'PRAGMA query_only').get().query_only, 1);
    }
    return close.call(this);
  });
  return () => {
    assert.deepEqual(blocked, []);
    assert.equal(open.size, 0);
    assert.ok(changes.length >= 3);
    assert.ok(changes.every(n => n === 0));
    for (const table of forbidden) assert.equal(reads.has(table), false);
    for (const table of ['mobile_session_index', 'customers', 'confirmed_screenshot_batches', 'phone_recordings'])
      assert.ok(reads.has(table), table);
  };
}

test('F4 · 团队内聚合、禁止枚举、全部连接零写入、七表零读取、响应与审计无原文', async t => {
  const f = setup(t);
  const east = f.add('F4_SECRET_EAST', { sabcGrade: 'S', nextFollowAt: '2026-12-09' });
  f.add('F4_SECRET_B', { sabcGrade: 'B' });
  f.add('F4_SECRET_WEST', {}, {}, f.admin);
  recording(f, east.id);
  screenshot(f, east.id, 8 * day);
  const ask = f.login(f.manager), boss = f.login();
  const auditRows = () => f.storage.read(db => db.prepare('SELECT count(*) AS n FROM customer_view_audit').get().n);
  const before = auditRows();
  const logs = [];
  for (const level of ['info', 'error', 'warn']) t.mock.method(console, level, (...args) => logs.push(args));
  const verify = guardConnections(t);
  const group = { groupBy: 'sales' };
  const team = await ask(group);
  assert.equal(team.scope.level, 'TEAM');
  assert.equal(team.data.totalPipeline, 1);
  assert.equal(team.data.signals.uploadedMaterialCount, 1);
  assert.equal(team.data.signals.screenshotSuggested7d, 1);
  assert.deepEqual(new Set(team.data.bySales), new Set([f.seller, f.manager].map(p => {
    const n = Number(p.id === f.seller.id);
    return { personId: p.id, personName: p.name, total: n, sCount: n, aCount: 0,
      screenshotSuggested7d: n, overduePipelineCount: n };
  })));
  assert.ok(!JSON.stringify(team).includes(f.admin.id));
  assert.deepEqual((await boss({ ...group, teamId: 'east' })).data, team.data);
  assert.equal((await boss()).data.totalPipeline, 2);
  await ask({ ...group, teamId: 'west' }, 403);
  for (const groupBy of ['none', 'sales']) {
    for (const filters of [{ grades: ['S'] }, { stages: ['new'] }, { grades: ['A'], stages: ['proposal'] },
      { customerId: 'F4_SECRET_EAST' }, { ownerId: f.admin.id }])
      await ask({ groupBy, ...filters }, 400);
  }
  f.env.DSH_SALES_READ_TOOL_FOCUS = '0';
  await ask(group, 404);
  assert.equal(auditRows(), before);
  verify();
  assert.ok(logs.length > 0);
  assert.doesNotMatch(JSON.stringify(logs), /F4_SECRET|13900004321|customerId|drilldown/);
  assert.ok(logs.every(([row]) => row.event === 'sales_read_tool' && row.modelCalls === 0));
});
