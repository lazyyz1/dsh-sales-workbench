import assert from 'node:assert/strict';
import { constants as sql, DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fixture } from './fixtures/b1-mobile.mjs';
import { createOffboarding } from '../sales-inbox/core/offboarding.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { insertPerson } from '../sales-inbox/people.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { boardWindow } from '../sales-inbox/platform/boss-board.mjs';
import { dailyWindow } from '../sales-inbox/daily-metrics.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { setupSpeakerStore } from '../sales-inbox/modules/merge/speaker-store.mjs';
import { ensureIntakeFacts } from '../sales-inbox/modules/intake-master/facts.mjs';
import { project } from '../sales-inbox/modules/read-tools/projections/summary.mjs';

const tenant = 'tenant', timezone = 'Asia/Shanghai';
const path = '/sales/m-api/read-tools/sales.summary.v1';
const local = time => Date.parse('2026-' + time + ':00+08:00');
const iso = ms => new Date(ms).toISOString();
const stages = ['new', 'contacting', 'proposal', 'appointed', 'won', 'sleeping', 'lost'];
const secret = 'F2_PRIVATE_CANARY';
const forbidden = /F2_PRIVATE_CANARY|WECOM-|13900008888|87654321|payments?Amount|saleAmount|firstContactRate|lastSeq|eventKey|acquisitionRefs|redlineOpen|customerId|customerRef|drilldown|externalId|displayName|userId|corpId|health|deputyId/;

function setup(t, { complete = true, time = '12-27T21:59' } = {}) {
  const env = { DSH_SALES_READ_TOOLS:'1', DSH_SALES_READ_TOOL_SUMMARY:'1', DSH_SALES_READ_TOOL_TEAM_SCOPE:'1' };
  const network = t.mock.fn(() => { throw Error('Unexpected network or model call'); });
  const f = fixture(t, { env, screenshotFetch: network, transcribe: network });
  const { accounts, boss, manager, core, now, write, office } = f;
  f.advance(local(time) - now());
  office.employeeRoles[boss.id].sales = 'admin';
  env.DSH_SALES_READ_TOOLS_EMPLOYEES = [boss.id, manager.id].join(',');
  if (complete) write(db => {
    ensureIntakeFacts(db);
    ensureEvidenceSchema(db);
    setupSpeakerStore(db);
  });
  function team(person, name) {
    write(db => db.prepare('UPDATE people_access SET teams=? WHERE person_id=?').run(JSON.stringify([name]), person.id));
  }
  function login(person = boss) {
    const cookie = accounts.loginCompanyFeishu({ appId:'app', tenantKey:tenant, name:person.name,
      userId:person.name, openId:'ou_' + person.name }, { tenantKey:tenant }).headers.get('set-cookie').split(';')[0];
    const parent = accounts.readTeamSession(cookie, 'app', tenant);
    const { token } = core.mobileLogin.issuePcSession(parent, cookie.split('=')[1]);
    return async (args = {}, status = 200) => {
      const response = await core.routes.get(path)(new Request('https://offline.invalid' + path, {
        method:'POST', body:JSON.stringify(args),
        headers:{ cookie, authorization:'Bearer ' + token, 'content-type':'application/json' },
      }));
      const result = await response.json();
      assert.doesNotMatch(JSON.stringify(result), forbidden);
      assert.equal(response.status, status, JSON.stringify(result));
      if (status === 200) {
        assert.equal(result.semantics.modelCalls, 0);
        assert.equal(result.asOf, iso(now()));
      }
      return result;
    };
  }
  const board = range => core.bossBoardHost.readSalesBoard({
    range, asOf:iso(now()), timezone, scope:'ALL', companyRollup:true,
    personIds:accounts.activeSalesMembers(tenant).map(p => p.id),
  }, actorContext(boss.id, 'boss', null, { tenantId:tenant }));
  return { ...f, login, board, team, network };
}

function populate(f) {
  const { seller, manager, corp, storage, write, now } = f;
  const today = iso(now() - 1000);
  const key = stage => weComCustomerId(corp, secret + stage);
  const week = iso(local('12-21T09:00')), month = iso(local('12-15T19:00'));
  for (const [i, stage] of stages.entries()) {
    const owner = i === 2 ? manager : seller;
    const id = key(stage);
    const enteredAt = [today, week, month][i];
    storage.insertCustomer({
      id, name:secret, tenantKey:tenant, owner:{ id:owner.id, name:owner.name }, enteredAt,
      budget:87654321, phone:'13900008888', portrait:secret,
      wecom:{ corpId:corp, memberId:owner.name, externalId:secret + stage, addWay:16 },
      events:enteredAt ? [{ type:'follow', at:enteredAt, employeeId:owner.id, text:secret }] : [],
      crmV2:{ stage, sabcGrade:'A', gradeSource:'manual', nextFollowAt:'2026-12-12',
        terminalType:i >= 4 ? stage : null },
    });
  }
  for (const [i, at] of [today, today, week, month].entries()) {
    storage.doc('customer-deals').set('deal' + i, { customerId:key('won'), ownerId:seller.id, status:'confirmed',
      source:'manual', createdAt:at, amount:87654321, paid:i === 1 ? 0 : 100 });
  }
  write(db => {
    db.prepare(`INSERT INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,
      owner_id,event_type,occurred_at,business_date,created_at) VALUES(?,?,?,?,?,?,'deleted_by_customer',?,?,?)`)
      .run(secret, tenant, corp, key('lost'), seller.name, seller.id, today, '2026-12-27', today);
    for (const [i, at] of [today, week, month].entries()) {
      const id = 'audio' + i;
      db.prepare('INSERT INTO phone_recordings VALUES(?,?,?,?,?,?)').run(id, key('appointed'), tenant, id, at,
        JSON.stringify({ uploadedAt:at, businessOwner:manager.id, uploadedBy:manager.id, workMemberId:manager.name }));
      db.prepare('INSERT INTO audio_transcript_versions VALUES(?,?,?)').run(id, 1,
        JSON.stringify({ segments:[{ text:secret }] }));
    }
    db.prepare(`INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,
      batch_id,observed_at,occurred_at) VALUES('message',?,?,?,'incoming',?,'screenshot_vlm','shot',?,?)`)
      .run(tenant, corp, key('new'), secret, today, today);
    db.prepare(`INSERT INTO confirmed_screenshot_batches(batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,
      committed_at,owner_id) VALUES('shot',?,?,?,'["message"]',?,?)`)
      .run(tenant, corp, key('new'), now() - 1000, seller.id);
  });
}

test('F2 · 同一观察点与老板看板逐项对账，期间流量、七阶段存量、滚动窗口分别核对', async t => {
  const f = setup(t);
  populate(f);
  const read = f.login();
  for (const [i, range] of ['today', 'week', 'month'].entries()) {
    const board = await f.board(range);
    const { data, coverage, status, scope } = await read({ range });
    assert.equal(scope.level, 'ALL');
    assert.equal(status, 'ok');
    assert.deepEqual(coverage, { acquisitions:'ok', communications:'ok', calls:'ok', deals:'ok' });
    const { from, to, dates } = boardWindow(f.now(), range, timezone);
    assert.deepEqual(data.period, { range, from, to, datesCount:dates.length, businessWindows:dates.map(date => {
      const { start, end } = dailyWindow(date);
      return { date, start, end };
    }) });
    const { v2Summary:s, v2Funnel:funnel, acquisitions:a } = board;
    const metric = name => board.metrics.find(m => m.metricId === 'sales.funnel.' + name).value;
    assert.deepEqual(data.flow, {
      newCustomers:s.newCustomers, effectiveComm:funnel.flow.find(row => row.key === 'effectiveComm').count,
      phoneCalls:board.members.reduce((n, m) => n + m.businessActivity.phoneCalls, 0),
      dealsConfirmed:metric('sales'), paymentCount:metric('payments'),
      deletedByCustomer:s.deletedByCustomer, singleDeleteRate:s.singleDeleteRate,
    });
    assert.deepEqual(data.flow, { newCustomers:i + 1, effectiveComm:2 * (i + 1), phoneCalls:i + 1,
      dealsConfirmed:i + 2, paymentCount:i + 1, deletedByCustomer:1, singleDeleteRate:1 / (i + 1) });
    assert.deepEqual(data.currentStock, {
      held:a.held, stageDistribution:{ ...Object.fromEntries(funnel.stages.map(r => [r.key,r.count])), ...funnel.closed },
      closed:funnel.closed, saPipeline:s.saPipeline, saOverdue:s.saOverdue,
    });
    assert.deepEqual(data.currentStock.stageDistribution, Object.fromEntries(stages.map(stage => [stage, 1])));
    assert.deepEqual(data.rollingWindows, { uploadWeekDone:s.uploadWeekDone, screenshotSuggested7d:s.uploadSuggested });
    assert.equal(data.rollingWindows.uploadWeekDone, 1);
    assert.deepEqual(data.acquisitions, { actual:a.actual, daily:a.daily, first:a.first, unknownFirst:a.unknownFirst,
      held:a.held, unclaimedHeld:a.unclaimedHeld, takeoverHeld:a.takeoverHeld, conflictHeld:a.conflictHeld, pending:a.pending });
    assert.deepEqual(data.breakdown, []);
  }
});

test('F2 · 21:59、22:00、22:01、次日 00:00，日周月标签只在零点翻日', async t => {
  const f = setup(t);
  for (const [time, n] of [['12-27T21:59', 1], ['12-27T22:00', 1], ['12-27T22:01', 1], ['12-28T00:00', 2]]) {
    f.advance(local(time) - f.now());
    const midnight = time.startsWith('12-28');
    if (!midnight) f.customer(weComCustomerId(f.corp, time), f.seller, { enteredAt:iso(f.now()),
      events:[{ type:'follow', at:iso(f.now()), text:secret }] });
    const read = f.login();
    const date = midnight ? '2026-12-28' : '2026-12-27';
    const { data } = await read();
    assert.deepEqual(data.period, { range:'today', from:date, to:date, datesCount:1, businessWindows:[{
      date, start:local(midnight ? '12-27T22:00' : '12-26T22:00'), end:local(midnight ? '12-28T22:00' : '12-27T22:00'),
    }] });
    assert.deepEqual([data.flow.newCustomers, data.flow.effectiveComm], [n, n]);
    for (const range of ['week', 'month']) {
      const { data:{ period, flow } } = await read({ range });
      assert.equal(period.to, date);
      assert.equal(period.from, range === 'month' ? '2026-12-01' : midnight ? date : '2026-12-21');
      assert.equal(flow.newCustomers, midnight && range === 'month' ? 3 : n);
    }
  }
});

test('F2 · 全员同组仍排除公司待认领、待接管、冲突池和离职历史', async t => {
  const f = setup(t);
  const { accounts, storage, now, manager, directory, corp, seller, write } = f;
  const enteredAt = iso(now());
  const card = (externalId, owner, memberId, extra = {}) => f.customer(weComCustomerId(corp, externalId), owner, {
    enteredAt, wecom:{ corpId:corp, externalId, memberId, addWay:16 }, ...extra,
  });
  card('held', manager, manager.name);
  card('former', seller, seller.name, { events:[{ type:'follow', employeeId:seller.id, at:enteredAt, text:secret }] });
  const queue = directory.leadOwner(corp, 'queue', secret);
  write(db => db.prepare("UPDATE unclaimed_wecom_accounts SET tenant_key=? WHERE user_id='queue'").run(tenant));
  card('queued', queue, 'queue');
  const id = write(db => {
    const key = insertPerson(db, { name:secret, status:'pending-login' }, enteredAt);
    db.prepare('UPDATE people SET placeholder=1 WHERE id=?').run(key);
    return key;
  });
  card('conflict', { id, name:secret }, 'queue', { tenantKey:undefined,
    wecom:{ corpId:corp, externalId:'conflict', memberId:'queue', backfill:true } });
  f.advance(1000);
  const leaving = createOffboarding({ storage, accounts, now, rolesFor:p => accounts.officeRolesFor(p),
    settings:{ get:() => null }, tenant:() => tenant, appId:() => 'app', platforms:{} });
  leaving.feishuEvent({ header:{ tenant_key:tenant, app_id:'app', event_type:'contact.user.deleted_v3', event_id:'gone' },
    event:{ object:{ user_id:seller.name } } });
  const active = accounts.activeSalesMembers(tenant);
  for (const p of active) f.team(p, 'all-staff');
  const read = f.login();
  const company = await read();
  const board = await f.board('today');
  assert.equal(board.acquisitions.former, 1);
  const { unclaimedHeld, takeoverHeld, conflictHeld } = company.data.acquisitions;
  assert.deepEqual([unclaimedHeld, takeoverHeld, conflictHeld], [1, 1, 1]);
  assert.equal(company.data.flow.newCustomers, board.v2Summary.newCustomers);
  assert.ok(company.data.flow.newCustomers > 1);
  assert.equal(company.data.flow.effectiveComm, 1);
  for (const result of [await read({ teamId:'all-staff', groupBy:'sales' }), await f.login(manager)({ groupBy:'sales' })]) {
    assert.equal(result.scope.level, 'TEAM');
    assert.deepEqual(new Set(result.data.breakdown.map(r => r.personId)), new Set(active.map(p => p.id)));
    assert.equal(result.data.acquisitions, null);
    assert.equal(result.data.flow.newCustomers, 1);
    assert.equal(result.data.flow.effectiveComm, 0);
    assert.equal(result.data.currentStock.held, 1);
    assert.match(result.semantics.caveats.join(''), /跨组.*不可直接相加/);
    assert.doesNotMatch(JSON.stringify(result), /unclaimedHeld|takeoverHeld|conflictHeld|former|queue/);
  }
});

test('F2 · 仅按获准成员及其工作号分组，同人多号分列，未绑定及跨组号不披露', async t => {
  const f = setup(t);
  f.team(f.seller, 'east');
  f.team(f.manager, 'west');
  f.directory.bind(f.seller.id, { corpId:f.corp, userId:'secondary', name:secret });
  populate(f);
  f.customer('unbound', f.seller, { wecom:{ corpId:f.corp, memberId:'unbound', externalId:secret } });
  const read = f.login();
  const east = await read({ groupBy:'sales', teamId:'east' });
  assert.deepEqual(east.data.breakdown, [{
    personId:f.seller.id, personName:f.seller.name, newCustomers:1, effectiveComm:1, phoneCalls:0,
    dealsConfirmed:2, uploadWeekDone:1, saPipeline:east.data.currentStock.saPipeline,
  }]);
  const all = await read({ groupBy:'sales' });
  assert.equal(all.data.breakdown.find(row => row.personId === f.manager.id).phoneCalls, 1);
  const accounts = await read({ groupBy:'wecomAccount', teamId:'east' });
  const rows = accounts.data.breakdown;
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map(row => row.accountRef)).size, 2);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ['accountRef','effectiveComm','newCustomers','personId','saPipeline','uploadWeekDone']);
    assert.equal(row.personId, f.seller.id);
    assert.match(row.accountRef, /^[a-f0-9]{64}$/);
  }
  assert.deepEqual(rows.map(r => r.newCustomers).sort(), [0,1]);
  assert.doesNotMatch(JSON.stringify(accounts), /secondary|wwTest|unbound|supervisor/);
  assert.ok(!JSON.stringify(accounts).includes(f.manager.id));
  const managerRead = f.login(f.manager);
  const west = await managerRead({ groupBy:'wecomAccount' });
  assert.deepEqual(west.data.breakdown.map(r => r.personId), [f.manager.id]);
  await managerRead({ teamId:'east', groupBy:'wecomAccount' }, 403);
});

test('F2 · 缺源返回 null，保留有依据的存量与独立成交数，完整空窗才报零', async t => {
  const f = setup(t, { complete:false });
  f.customer(weComCustomerId(f.corp, 'existing'));
  const read = f.login();
  const partial = await read({ groupBy:'sales' });
  assert.equal(partial.status, 'partial');
  assert.deepEqual(partial.coverage, { acquisitions:'unavailable', communications:'partial', calls:'partial', deals:'ok' });
  assert.deepEqual(partial.data.flow, { newCustomers:null, effectiveComm:null, phoneCalls:null, dealsConfirmed:0,
    paymentCount:0, deletedByCustomer:null, singleDeleteRate:null });
  assert.equal(partial.data.currentStock.held, 1);
  assert.equal(partial.data.acquisitions.daily, null);
  assert.deepEqual(partial.data.rollingWindows, { uploadWeekDone:null, screenshotSuggested7d:null });
  assert.ok(partial.data.breakdown.every(row => row.effectiveComm === null && row.phoneCalls === null && row.newCustomers === null));
  f.write(db => {
    ensureIntakeFacts(db);
    ensureEvidenceSchema(db);
    setupSpeakerStore(db);
  });
  const complete = await read();
  assert.equal(complete.status, 'ok');
  assert.deepEqual(complete.data.flow, { newCustomers:0, effectiveComm:0, phoneCalls:0, dealsConfirmed:0,
    paymentCount:0, deletedByCustomer:0, singleDeleteRate:null });
});

test('F2 · 看板预览的成交和付款覆盖分别生效，部分日期缺失不冒充全期计数', async t => {
  const f = setup(t);
  populate(f);
  const board = await f.board('week');
  const { period } = (await f.login()({ range:'week' })).data;
  const tables = f.storage.read(db => new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name)));
  const context = { scopeLevel:'ALL', allowedPersonIds:new Set(board.bySales.map(r => r.personId)) };
  const full = { missing:false }, missing = { missing:true };
  for (const [sale, payment, state, deals, paid] of [
    [full, missing, 'partial', 3, null],
    [missing, full, 'partial', null, 2],
    [missing, missing, 'unavailable', null, null],
    [full, { missing:false, start:'2026-12-25' }, 'partial', 3, null],
  ]) {
    board.coverage.sources = { sale, payment };
    const result = project({ period, board, tables }, context, { range:'week', groupBy:'none' });
    assert.equal(result.coverage.deals, state);
    assert.equal(result.status, 'partial');
    assert.equal(result.data.flow.dealsConfirmed, deals);
    assert.equal(result.data.flow.paymentCount, paid);
    assert.equal(result.data.flow.phoneCalls, 2);
  }
});

function guardReads(t) {
  const forbiddenTables = new Set(['sales_private_reviews', 'sales_private_review_sources', 'sales_private_review_tactics',
    'sales_case_cards', 'sales_case_sources', 'sales_case_audit', 'sales_tactic_atoms']);
  const active = new Set(), reads = new Set(), denied = [], changes = [];
  const allowed = new Set([sql.SQLITE_SELECT, sql.SQLITE_FUNCTION, sql.SQLITE_TRANSACTION,
    sql.SQLITE_SAVEPOINT, sql.SQLITE_RECURSIVE]);
  const proto = DatabaseSync.prototype;
  const { prepare, exec, close } = proto;
  for (const method of ['prepare', 'exec', 'createTagStore']) {
    const original = proto[method];
    t.mock.method(proto, method, function (...args) {
      if (!active.has(this)) {
        active.add(this);
        exec.call(this, 'PRAGMA query_only=ON');
        this.setAuthorizer((op, table, arg) => {
          if (op === sql.SQLITE_READ) reads.add(table);
          if (allowed.has(op) || (op === sql.SQLITE_READ && !forbiddenTables.has(table)) ||
              (op === sql.SQLITE_PRAGMA && (['busy_timeout','foreign_keys','table_info'].includes(table) ||
                (table === 'schema_version' && arg === null)))) return sql.SQLITE_OK;
          denied.push([op, table]);
          return sql.SQLITE_DENY;
        });
      }
      return original.apply(this, args);
    });
  }
  t.mock.method(proto, 'close', function () {
    if (active.delete(this)) changes.push(prepare.call(this, 'SELECT total_changes() AS n').get().n);
    return close.call(this);
  });
  return () => {
    assert.equal(active.size, 0);
    assert.ok(changes.length > 0);
    assert.ok(changes.every(n => n === 0));
    assert.deepEqual(denied, []);
    for (const table of forbiddenTables) assert.ok(!reads.has(table), table);
    for (const table of ['mobile_session_index','intake_event_facts','customers','phone_recordings','evidence_messages'])
      assert.ok(reads.has(table), table);
  };
}

test('F2 · 全连接禁读七表、零写入、零模型，响应和审计无客户原文、金额、私评或案例', async t => {
  const f = setup(t);
  f.team(f.seller, 'east');
  populate(f);
  f.write(db => {
    const id = weComCustomerId(f.corp, secret + 'new');
    db.prepare(`INSERT INTO sales_private_reviews(id,tenant_key,corp_id,customer_id,owner_person_id,creator_person_id,
      employment_epoch,owner_relation_version,binding_version,material_version_hash,prompt_version,rule_version,
      knowledge_version,idempotency_key,status,trigger_kind,trigger_source_id,trigger_at,window_start_at,due_at,
      payload_json,created_at,updated_at)
      VALUES('review',?,?,?,?,?,'1','1','1','1','1','1','1','k','ready','screenshot','shot',1,1,1,?,1,1)`)
      .run(tenant, f.corp, id, f.seller.id, f.seller.id, JSON.stringify({ text:secret }));
    db.prepare(`INSERT INTO sales_case_cards(tenant_key,case_id,redacted_summary,created_by,status,created_at,updated_at)
      VALUES(?,'case',?,?,'draft',1,1)`).run(tenant, secret, f.seller.id);
    const at = iso(f.now() - 5000);
    db.prepare('INSERT INTO transcript_materials VALUES(?,?,?,?,?,?,?,?,?)')
      .run(tenant, f.corp, id, 'md', 'hash', secret, at, at, f.seller.id);
    db.prepare('INSERT INTO speaker_reviews VALUES(?,?,?,?,?,?,?,?)')
      .run(tenant, f.corp, id, 'md', 1, f.seller.id, at, JSON.stringify({ callFingerprint:'call', lines:[{ text:secret }] }));
  });
  const read = f.login();
  const views = () => f.storage.read(db => db.prepare('SELECT count(*) AS n FROM customer_view_audit').get().n);
  const before = views();
  const logs = [];
  for (const key of ['info', 'log', 'warn', 'error']) t.mock.method(console, key, (...args) => logs.push(args));
  const fetch = t.mock.method(globalThis, 'fetch', f.network);
  const verify = guardReads(t);
  for (const groupBy of ['none','sales','wecomAccount']) {
    const result = await read({ range:'month', groupBy });
    assert.equal(result.data.flow.phoneCalls, 4);
    assert.equal(result.data.flow.effectiveComm, 6);
    await read({ groupBy, teamId:'east' });
  }
  await read({ personId:secret }, 400);
  assert.equal(views(), before);
  verify();
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(f.network.mock.callCount(), 0);
  const audit = logs.flat().filter(row => row?.event === 'sales_read_tool');
  assert.equal(audit.length, 7);
  assert.ok(audit.every(row => row.modelCalls === 0));
  assert.doesNotMatch(JSON.stringify(logs), forbidden);
});
