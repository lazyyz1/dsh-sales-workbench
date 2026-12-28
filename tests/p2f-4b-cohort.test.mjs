import test from 'node:test';
import assert from 'node:assert/strict';
import { constants as sql, DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { hash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { feed } from './fixtures/cohort-feed.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { collectSalesCohort } from '../sales-inbox/platform/sales-cohort.mjs';
import { execute } from '../sales-inbox/modules/read-tools/tools/cohort.mjs';
import { project } from '../sales-inbox/modules/read-tools/projections/cohort.mjs';

const path = '/sales/m-api/read-tools/sales.cohort.v1';
const date = '2026-12-23', startAt = Date.parse('2026-12-24T13:56:00Z');
const tenantKey = 'synthetic-sales', corp = 'wwSynthetic';
const keys = ['mine', 'mine2', 'plan', 'past', 'restricted', 'transfer'];
const secret = /F3_CANARY|13900004441|林校长|周老师|WECOM-|P-[a-f0-9]{8}-|customerId|last_?seq|event_?key|instance_?epoch|prefix_?hash|watermark|evt-end/i;
const write = (f, fn) => f.storage.transaction(() => f.storage.read(fn));

async function six(t) {
  const logs = [];
  const logger = Object.fromEntries(['info','log','warn','error'].map(level => [level, (...args) => logs.push(args)]));
  const f = await createSalesFixture(t, { startAt, salesBoss:true, standaloneBossBoard:true,
    intakeMaster:feed(keys), cohortEnabled:true, privateReview:{ logger } });
  const { ids, people, storage, accounts, sourceEnv:env, cookies } = f;
  // The fixture's explicit sales rep override would mask the assigned manager role.
  delete f.office.employeeRoles[people.unbound];
  Object.assign(env, { DSH_SALES_READ_TOOLS:'1', DSH_SALES_READ_TOOL_COHORT:'1',
    DSH_SALES_READ_TOOL_TEAM_SCOPE:'1', DSH_SALES_TEAM_COHORT:'1',
    DSH_SALES_READ_TOOLS_EMPLOYEES:[people.admin, people.unbound].join(',') });
  for (const key of ['plan','past','transfer']) {
    const lead = storage.getCustomer(ids.mine).body;
    const id = ids[key] = weComCustomerId(corp, key);
    storage.insertCustomer({ ...lead, id, name:'F3_CANARY_' + key, wecom:{ ...lead.wecom, externalId:key },
      owner:{ id:key === 'transfer' ? people.peer : people.seller },
      crmV2:{ ...lead.crmV2, nextFollowAt:key === 'plan' ? '2026-12-25' : null } });
  }
  write(f, db => {
    db.exec("UPDATE employee_wecom_accounts SET bound_at='2026-12-20T00:00:00Z'");
    const assign = db.prepare('UPDATE people_access SET teams=?,roles=? WHERE person_id=?');
    assign.run('["east","shared"]','["sales_rep"]',people.seller);
    assign.run('["west"]','["sales_rep"]',people.peer);
    assign.run('["east","shared","west"]','["sales_manager"]',people.unbound);
  });
  await f.poll();
  const after = '2026-12-24T01:30:00Z';
  storage.updateCustomer(ids.mine2, lead => ({ ...lead, phone:'13900004441',
    crmV2:{ ...lead.crmV2, tags:[{ kind:'budget', value:'F3_CANARY_BUDGET' }] },
    events:[{ id:'miss', text:'未接通', type:'attempt', source:'note', at:after, recordedAt:after }] }),
    { crmV2Written:true });
  write(f, db => {
    for (const key of ['mine','past']) {
      db.prepare(`INSERT INTO evidence_messages
        (id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,occurred_at,observed_at,time_estimated)
        VALUES (?,?,?,?,'outgoing','F3_CANARY_CHAT','screenshot_vlm',?,?,?,0)`)
        .run(key,tenantKey,corp,ids[key],key,key === 'mine' ? after : '2026-12-21T10:00:00Z',after);
      db.prepare(`INSERT INTO confirmed_screenshot_batches
        (batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at) VALUES(?,?,?,?,?,?)`)
        .run(key,tenantKey,corp,ids[key],JSON.stringify([key]),Date.parse(after));
    }
  });
  const checkpoint = storage.read(db => ({ ...db.prepare('SELECT * FROM intake_consumer_state').get(), observed:f.now() }));
  const actor = actorContext(people.admin, 'boss', () => people.admin, { tenantId:tenantKey });
  const options = { storage, accounts, actor, sourceEnv:env, tenantKey, configuredCorps:[corp], date, checkpoint,
    explicitBoss:id => id === people.admin, profile:{ timezone:'Asia/Shanghai', daily:{cutoff:'22:00'} },
    customerAccess:createCustomerAccess({ storage, configuredCorps:() => [corp] }) };
  const tickets = {};
  async function query(args = {}, role = 'admin', expected = 200) {
    tickets[role] ??= await f.issue(cookies[role]);
    const res = await f.send(path, cookies[role], args, { token:tickets[role].token });
    const body = await res.json();
    assert.equal(res.status, expected, JSON.stringify(body));
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.doesNotMatch(JSON.stringify(body), secret);
    if (expected === 200) {
      assert.equal(body.semantics.modelCalls, 0);
      assert.equal(body.asOf, new Date(f.now()).toISOString());
    } else assert.equal(body.data, undefined);
    return body;
  }
  async function compare() {
    const body = await query();
    const c = body.data.companyCohort;
    const { schemaVersion, asOf, ...reference } = collectSalesCohort({ ...options, at:f.now() });
    assert.equal(body.asOf, asOf);
    assert.equal(body.schemaVersion, schemaVersion);
    assert.equal(body.status, reference.status);
    assert.equal(body.coverage.intake, reference.status);
    assert.equal(c.recomputedFromCurrentEvidence, true);
    for (const [key,value] of Object.entries(reference)) assert.deepEqual(c[key], value, key);
    if (c.status !== 'unavailable') balanced(c);
    return c;
  }
  t.after(() => assert.deepEqual([f.stats.model, f.stats.external, f.stats.harness, f.stats.screenshots], [0,0,0,0]));
  return { ...f, query, compare, options, env, logs };
}

function balanced(c) {
  assert.equal(c.followed + c.attemptOnly + c.noEvidence + c.timePending, c.total);
}

test('F3 公司 · 甲截图、乙未接、丙预约、丁旧图、戊勿扰、己转交，补速记与撤销逐项对账 4A', async t => {
  const f = await six(t);
  const { ids, storage, cookies } = f;
  async function check(done) {
    const c = await f.compare();
    assert.deepEqual([c.status,c.total,c.followed,c.attemptOnly,c.noEvidence,c.timePending,c.actionable,c.transferred],
      ['ok',6,1+done,1-done,3,1,2-done,1]);
    assert.equal(c.date, date);
  }
  await check(0);
  const res = await f.send('/sales/m-api/customers/' + ids.mine2 + '/quick-note', cookies.seller,
    { text:'确认跟进安排', version:storage.getCustomer(ids.mine2).version, idempotencyKey:'f3-note' },
    { token:(await f.issue()).token });
  assert.equal(res.status, 200, await res.text());
  await check(1);
  storage.updateCustomer(ids.mine2, lead => ({ ...lead, events:lead.events.map(e => e.type === 'attempt' ? e
    : { ...e, revokedAt:new Date(f.now()).toISOString() }) }));
  await check(0);
  storage.updateCustomer(ids.transfer, lead => ({ ...lead, owner:{ id:f.people.seller } }));
  assert.equal((await f.compare()).transferred, 0);
});

test('F3 隔离副本 · 同一只读连接、七表禁读、零写入、零泄露、水位变化不改变批次摘要', async t => {
  const f = await six(t);
  const { storage, options, people, ids, env } = f;
  env.DSH_SALES_DISPOSITION = env.DSH_SALES_DISPOSITION_SHADOW = '1';
  write(f, db => {
    db.prepare(`INSERT INTO sales_private_reviews
      (id,tenant_key,corp_id,customer_id,owner_person_id,creator_person_id,employment_epoch,owner_relation_version,
      binding_version,material_version_hash,prompt_version,rule_version,knowledge_version,idempotency_key,status,
      trigger_kind,trigger_source_id,trigger_at,window_start_at,due_at,created_at,updated_at,payload_json)
      VALUES ('r',?,?,?,?,?,'e','v','b','hash','p','rules','k','idem','ready','screenshot','mine',1,1,1,1,1,
      '{"note":"F3_CANARY_PRIVATE"}')`).run(tenantKey,corp,ids.mine,people.seller,people.seller);
    db.prepare(`INSERT INTO sales_case_cards(tenant_key,case_id,redacted_summary,created_by,status,created_at,updated_at)
      VALUES (?,'case','F3_CANARY_CASE',?,'approved',1,1)`).run(tenantKey,people.admin);
    db.prepare(`INSERT INTO phone_recordings VALUES ('audio',?,?,'hash','2026-12-23','{}')`).run(ids.mine,tenantKey);
    db.exec(`INSERT INTO audio_transcript_versions VALUES ('audio',1,'{"segments":[{"text":"F3_CANARY_AUDIO"}]}')`);
  });
  const args = { teamId:'east', includeTeamBreakdown:true };
  const live = await f.query(args);
  const company = await f.compare();
  await f.query({ date:'F3_CANARY_ARGUMENT' }, 'admin', 400);
  assert.doesNotMatch(JSON.stringify(f.logs), secret);
  const forbidden = new Set(['sales_private_reviews','sales_private_review_sources','sales_private_review_tactics',
    'sales_case_cards','sales_case_sources','sales_case_audit','sales_tactic_atoms']);
  const permitted = new Set([sql.SQLITE_SELECT, sql.SQLITE_FUNCTION, sql.SQLITE_RECURSIVE]);
  const observationMode = 'offline_readonly_copy';
  function copy(name, missingDisposition = false) {
    const file = join(dirname(storage.filename), name + '.sqlite');
    storage.read(db => db.prepare('VACUUM INTO ?').run(file));
    const digest = () => hash('sha256', readFileSync(file));
    const before = digest();
    const db = new DatabaseSync(file, { readOnly:true });
    const reads = new Set(), blocked = [];
    const audit = () => db.prepare('SELECT count(*) n FROM customer_view_audit').get().n;
    const checkpoint = { ...db.prepare('SELECT * FROM intake_consumer_state').get(), observed:f.now() };
    const context = { tenantKey, observationMode, businessDate:date, asOf:new Date(f.now()).toISOString(), actor:options.actor,
      scopeVersion:live.scope.scopeVersion, teamIds:['east'], teamsOf:id => id === people.seller ? ['east'] : [] };
    function run(scopeLevel, observation = checkpoint) {
      const deps = { cohortOptions(at) {
        assert.equal(at, f.now());
        assert.equal(storage.read(conn => conn), db);
        assert.ok(db.isTransaction);
        return { ...options, at, checkpoint:observation };
      } };
      const scoped = { ...context, scopeLevel };
      const input = { db, deps, context:scoped, args:scopeLevel === 'TEAM' ? args : {} };
      const raw = storage.runOn(db, () => execute(input));
      const output = project(raw, scoped, input.args);
      assert.doesNotMatch(JSON.stringify([raw, output]), secret);
      return output;
    }
    try {
      db.exec('PRAGMA query_only=ON; BEGIN');
      const views = audit();
      db.setAuthorizer((action, table) => {
        if (action === sql.SQLITE_READ) reads.add(table);
        if (permitted.has(action) || (action === sql.SQLITE_READ && !forbidden.has(table)) ||
            (action === sql.SQLITE_PRAGMA && table === 'table_info')) return sql.SQLITE_OK;
        blocked.push([action, table]);
        return sql.SQLITE_DENY;
      });
      const team = run('TEAM');
      const all = run('ALL');
      if (missingDisposition) {
        for (const result of [all, team]) {
          assert.equal(result.status, 'partial');
          assert.equal(result.coverage.disposition, 'unavailable');
        }
        assert.equal(all.data.companyCohort.waived, null);
        assert.equal(team.data.teamCohort.batches[0].handlingAttribution.shadowActionable, null);
      } else {
        assert.deepEqual(team.data.teamCohort, { ...live.data.teamCohort, observationMode });
        assert.deepEqual(all.data.companyCohort, { ...company, observationMode });
      }
      assert.equal(run('ALL', null).coverage.intake, 'partial');
      assert.ok(db.isTransaction);
      assert.equal(audit(), views);
      assert.equal(db.prepare('SELECT total_changes() n').get().n, 0);
      assert.equal(reads.has('sales_customer_dispositions'), !missingDisposition);
      for (const table of ['customers','intake_event_facts','evidence_messages'])
        assert.ok(reads.has(table), table);
      assert.deepEqual(blocked, []);
    } finally {
      db.setAuthorizer(null);
      db.exec('ROLLBACK');
      db.close();
    }
    assert.equal(digest(), before);
  }
  copy('before');
  // A new, valid receipt unrelated to this team must not perturb its version.
  write(f, db => db.exec(`
    INSERT INTO intake_consumed_events SELECT 'F3_CANARY_EVENT',seq+1,corp_id,customer_id,consumed_at
      FROM intake_consumed_events ORDER BY seq DESC LIMIT 1;
    UPDATE intake_consumer_state SET last_seq=last_seq+1, last_event_key='F3_CANARY_EVENT',
      last_prefix_hash='F3_CANARY_PREFIX', instance_epoch='F3_CANARY_EPOCH';
  `));
  copy('after');
  write(f, db => db.exec('DROP TABLE sales_customer_dispositions'));
  copy('pre-upgrade', true);
});

test('F3 处置 · off、shadow、双开优先 apply，缺表只屏蔽依赖处置的数字', async t => {
  const f = await six(t);
  const { env, query, cookies, ids } = f;
  env.DSH_SALES_DISPOSITION = '1';
  const res = await f.send('/sales/m-api/customers/' + ids.mine2 + '/disposition', cookies.seller,
    { action:'waive', reasonCode:'non_buyer', note:'F3_CANARY_DISPOSITION' }, { token:(await f.issue()).token });
  assert.equal(res.status, 200, await res.text());
  for (const mode of ['off','shadow','apply']) {
    env.DSH_SALES_DISPOSITION_SHADOW = mode !== 'off' ? '1' : '0';
    env.DSH_SALES_DISPOSITION_APPLY = mode === 'apply' ? '1' : '0';
    const c = await f.compare();
    assert.equal(c.dispositionMode, mode);
    assert.equal(c.actionableRuleVersion, mode === 'apply' ? 'disposition-v1' : 'legacy-v1');
    assert.equal(c.actionable, mode === 'apply' ? 1 : 2);
    assert.equal(c.waived, mode === 'off' ? undefined : 1);
    assert.equal(c.shadowActionable, mode === 'shadow' ? 1 : undefined);
    const team = await query({ teamId:'east' });
    assert.deepEqual(team.coverage, { intake:'ok', disposition:mode === 'off' ? 'disabled' : 'ok' });
    const { handlingAttribution:h } = team.data.teamCohort.batches[0];
    assert.equal(h.actionable, mode === 'apply' ? 0 : 1);
    assert.equal(h.waived, c.waived);
    assert.equal(h.shadowActionable, mode === 'shadow' ? 0 : undefined);
  }
  write(f, db => db.exec('DROP TABLE sales_customer_dispositions'));
  for (const apply of [true,false]) {
    env.DSH_SALES_DISPOSITION_APPLY = apply ? '1' : '0';
    const body = await query();
    assert.equal(body.status, 'partial');
    assert.deepEqual(body.coverage, { intake:'ok', disposition:'unavailable' });
    const c = body.data.companyCohort;
    assert.equal(c.total, 6);
    assert.equal(c.waived, null);
    assert.equal(c.actionable, apply ? null : 2);
    assert.equal(c.shadowActionable, apply ? undefined : null);
    const team = await query({ teamId:'east', includeTeamBreakdown:true });
    assert.equal(team.status, 'partial');
    assert.deepEqual(team.coverage, body.coverage);
    const [batch] = team.data.teamCohort.batches;
    for (const row of [batch, ...batch.byTeam]) {
      assert.equal(row.acquisitionAttribution.waived, null);
      assert.equal(row.handlingAttribution.actionable, apply ? null : 1);
    }
  }
  env.DSH_SALES_DISPOSITION_SHADOW = '0';
  assert.deepEqual((await query()).coverage, { intake:'ok', disposition:'disabled' });
});

test('F3 团队 · 跨组、组内、重叠并集、待分配与 P2-E 双归属逐项对账', async t => {
  const f = await six(t);
  const { query, ids, storage, people } = f;
  const manager = (args = {}, status = 200) => query(args, 'unbound', status);
  const single = await manager();
  assert.equal(single.scope.level, 'TEAM');
  assert.deepEqual(Object.keys(single.data), ['teamCohort']);
  assert.equal(single.data.teamCohort.recomputedFromCurrentEvidence, true);
  assert.equal('byTeam' in single.data.teamCohort.batches[0], false);
  const breakdown = { includeTeamBreakdown:true };
  const [batch] = (await manager(breakdown)).data.teamCohort.batches;
  assert.equal(batch.businessDate, date);
  assert.match(batch.batchVersion, /^[a-f0-9]{64}$/);
  assert.deepEqual(batch.byTeam.map(row => row.teamId), ['east','shared','west']);
  const [east, shared, west] = batch.byTeam;
  assert.deepEqual(east.acquisitionAttribution, shared.acquisitionAttribution);
  const a = batch.acquisitionAttribution, h = batch.handlingAttribution;
  assert.deepEqual([a.total,a.transferredOut,a.transferredOutOfScope,a.unassigned], [6,1,0,0]);
  assert.deepEqual([h.total,h.transferredIn,h.transferredInFromOutside], [6,1,0]);
  assert.equal(east.acquisitionAttribution.transferredOutOfScope, 1);
  assert.equal(east.handlingAttribution.total, 5);
  assert.equal(west.acquisitionAttribution.total, 0);
  assert.equal(west.handlingAttribution.transferredInFromOutside, 1);
  for (const row of [batch, ...batch.byTeam]) {
    balanced(row.acquisitionAttribution);
    balanced(row.handlingAttribution);
  }
  const token = (await f.issue(f.cookies.unbound)).token;
  const res = await f.send('/sales/m-api/team-cohort/history', f.cookies.unbound, undefined, {token});
  assert.equal(res.status, 200);
  const [reference] = (await res.json()).batches;
  for (const key of ['window','businessDate','status','observedAt','acquisitionAttribution','handlingAttribution','byTeam'])
    assert.deepEqual(batch[key], reference[key], key);
  const eastOnly = await manager({ teamId:'east', date, ...breakdown });
  assert.deepEqual(eastOnly.data.teamCohort.batches[0].byTeam, [east]);
  assert.deepEqual(eastOnly.data.teamCohort.batches[0].acquisitionAttribution, east.acquisitionAttribution);
  const transfer = id => storage.updateCustomer(ids.transfer, lead => ({ ...lead, owner:{id} }));
  transfer('unclaimed-f3');
  const [waiting] = (await manager()).data.teamCohort.batches;
  assert.equal(waiting.acquisitionAttribution.unassigned, 1);
  assert.equal(waiting.handlingAttribution.total, 5);
  transfer(people.seller);
  const [back] = (await manager(breakdown)).data.teamCohort.batches;
  assert.equal(back.acquisitionAttribution.transferredOut, 0);
  assert.notEqual(back.batchVersion, batch.batchVersion);
});

test('F3 范围 · 31 日闭区间逐日降级，非法参数、越权、原开关关闭', async t => {
  const { query, env } = await six(t);
  const from = '2026-11-23';
  const body = await query({ from, to:date }, 'unbound');
  assert.equal(body.status, 'partial');
  assert.equal(body.coverage.intake, 'partial');
  const { batches } = body.data.teamCohort;
  assert.equal(batches.length, 31);
  assert.equal(batches[0].businessDate, from);
  assert.equal(batches[0].status, 'unavailable');
  assert.equal(batches[0].acquisitionAttribution, null);
  assert.equal(batches[0].handlingAttribution, null);
  assert.deepEqual(batches.at(-1), (await query({date},'unbound')).data.teamCohort.batches[0]);
  for (const args of [{from:'2026-11-22',to:date},{date:'2026-12-24'},{from,to:date,date},{from}])
    await query(args, 'unbound', 400);
  await query({ teamId:'other' }, 'unbound', 403);
  for (const args of [{ date:from },{ from,to:date },{ includeTeamBreakdown:true }]) await query(args, 'admin', 400);
  env.DSH_SALES_COHORT = '0';
  await query({}, 'admin', 404);
  await query({}, 'unbound');
  env.DSH_SALES_TEAM_COHORT = '0';
  await query({}, 'unbound', 404);
});

test('F3 消费连续性 · 89、90、91 秒，暂停、缺中间回执与无样本', async t => {
  const f = await six(t);
  for (const [ms,status] of [[89000,'ok'],[1000,'ok'],[1000,'partial']]) {
    f.advance(ms);
    assert.equal((await f.compare()).status, status);
  }
  await f.poll();
  f.options.checkpoint.observed = f.now();
  assert.equal((await f.compare()).status, 'ok');
  write(f, db => db.exec('CREATE TABLE intake_pauses(resumed_at TEXT); INSERT INTO intake_pauses VALUES(NULL)'));
  assert.equal((await f.compare()).status, 'partial');
  write(f, db => db.exec("UPDATE intake_pauses SET resumed_at='done'; DELETE FROM intake_consumed_events WHERE seq=2"));
  assert.equal((await f.compare()).status, 'partial');
  // Move the fixture's two unrelated legacy cards out of the next business day.
  for (const id of [f.ids.peer, f.ids.unbound])
    f.storage.updateCustomer(id, lead => ({ ...lead, enteredAt:'2026-12-01T00:00:00Z' }));
  f.advance(149000);
  f.options.date = '2026-12-24';
  const c = await f.compare();
  assert.equal(c.status, 'unavailable');
  for (const field of ['total','first','unknownFirst','followed','timePending','attemptOnly','noEvidence',
    'transferred','restricted','closed','outOfPool','unassigned','actionable']) assert.equal(c[field], null);
});
