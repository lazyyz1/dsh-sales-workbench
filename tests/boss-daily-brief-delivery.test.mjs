import test from 'node:test';
import { deliveryMatrix } from './fixtures/feishu-delivery-classification.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants as sqlite } from 'node:sqlite';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';
import { createRecordings } from '../sales-inbox/recordings.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { setupSpeakerStore } from '../sales-inbox/modules/merge/speaker-store.mjs';
import { ensureConsumerSchema } from '../sales-inbox/modules/intake-master/consumer.mjs';
import { ensureIntakeFacts } from '../sales-inbox/modules/intake-master/facts.mjs';
import { prefixHash } from '../sales-inbox/modules/intake-master/schema.mjs';
import { ensureDispositionSchema } from '../sales-inbox/modules/disposition/schema.mjs';
import { ensureBrainSchema } from '../sales-inbox/modules/brain/schema.mjs';
import { ensureDirectiveSchema } from '../sales-inbox/modules/directives/schema.mjs';
import { listEligibleDailyBriefBosses, resolveDailyBriefBoss } from '../sales-inbox/modules/brain/channel-auth.mjs';
import { buildOnlineBossDailyBrief, buildBossDailyBriefCard, formatBossDailyBriefText }
  from '../sales-inbox/modules/brain/daily-brief.mjs';
import { createBossDailyBriefDelivery } from '../sales-inbox/modules/brain/daily-brief-delivery.mjs';
import { sendPrivateFeishuCard } from '../sales-inbox/modules/directives/notifications/private-card-transport.mjs';

const tenantKey = 'company', corp = 'ww_test', day = '2026-12-29';
const time = (clock, date = day) => Date.parse(date+'T'+clock+'+08:00');
const start = '2026-12-28T14:00:00.000Z', end = '2026-12-29T14:00:00.000Z';
const table = 'boss_daily_brief_deliveries';

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(),'brief-push-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder,{ recursive:true, force:true }); });
  const db = storage.open();
  const state = { at:time('22:05'), app:'sender', tenant:tenantKey, sandbox:false, enabled:true, ai:0 };
  const now = () => state.at;
  const office = { employeeRoles:{}, salesGovernance:{ tenantKey } };
  const accounts = createSalesAccounts({ storage, office, now:() => Date.parse(start)-1000, tenantKey:() => tenantKey });
  function add(userId, boss) {
    const { id } = accounts.directory.login({ tenantKey, appId:'sender', openId:'ou_'+userId, userId, name:userId },
      null,{ unassigned:true });
    office.employeeRoles[id] = { sales:'sales', ...(boss && { boss:'boss' }) };
    return id;
  }
  const personId = add('boss',true), seller = add('seller',false);
  accounts.directory.bind(seller,{ corpId:corp, userId:'seller', name:'销售' });
  createRecordings({ storage, folder, sourceEnv:{} });
  ensureEvidenceSchema(db);
  setupSpeakerStore(db);
  ensureConsumerSchema(db);
  ensureIntakeFacts(db);
  ensureDispositionSchema(db);
  ensureBrainSchema(db);
  const env = { DSH_BOSS_DAILY_BRIEF_PUSH:'1', DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES:personId,
    DSH_SALES_READ_TOOLS:'1', DSH_SALES_READ_TOOLS_EMPLOYEES:personId,
    DSH_SALES_READ_TOOL_FOCUS:'1', DSH_SALES_READ_TOOL_WORK_ITEMS:'1', DSH_SALES_READ_TOOL_COHORT:'1',
    DSH_SALES_COHORT:'1', DSH_SALES_DISPOSITION:'1', DSH_SALES_DISPOSITION_APPLY:'1' };
  const calls = [], tokens = [], hooks = {};
  const api = createFeishuApi({ appId:'sender', appSecret:'fake', now, async fetchImpl(url,options) {
    const body = JSON.parse(options.body);
    const { pathname, search } = new URL(url);
    if (pathname.endsWith('/tenant_access_token/internal')) {
      tokens.push({ inTransaction:db.isTransaction });
      await hooks.token?.();
      return Response.json({ code:0, tenant_access_token:'fake', expire:60 });
    }
    calls.push({ path:pathname+search, method:options.method, body, inTransaction:db.isTransaction });
    return await hooks.post?.() ?? Response.json({ code:0, data:{ message_id:'om_ok' } });
  } });
  const deps = { storage, accounts, sourceEnv:env, explicitBoss:id => office.employeeRoles[id]?.boss === 'boss',
    companyIdentity:() => ({ tenantKey:state.tenant }), configuredCorps:() => [corp],
    cohortCheckpoint:() => state.checkpoint, now, enabled:() => state.enabled,
    sandbox:{ settings:() => ({ enabled:state.sandbox }) }, logger:{},
    feishu:{ configured:() => true, appId:() => state.app, tenantKey:() => tenantKey, application:() => api },
    buildAiComment:() => { state.ai++; } };
  const restart = extra => createBossDailyBriefDelivery({ ...deps, ...extra });
  const brief = extra => buildOnlineBossDailyBrief({ ...deps, personId, at:now(), ...extra });
  const row = () => db.prepare('SELECT * FROM '+table+' WHERE boss_person_id=? ORDER BY business_date DESC').get(personId);
  return { ...restart(), restart, deps, state, env, personId, seller, storage, db, office, add,
    brief, row, calls, tokens, hooks };
}

function seed({ storage, db, seller, state }) {
  const id = weComCustomerId(corp,'new');
  for (const [externalId, ownerId, tenant] of [['new',seller,tenantKey],['second',seller,tenantKey],
    ['former','P-former',tenantKey],['outside','P-other','outside']]) {
    const addedAt = externalId === 'new' ? start : '2026-12-20T00:00:00Z';
    storage.insertCustomer({ id:weComCustomerId(corp,externalId), owner:{ id:ownerId, name:'销售' },
      tenantKey:tenant, name:'敏感客户名', enteredAt:addedAt,
      wecom:{ corpId:corp, memberId:'seller', externalId, addedAt, addWay:1 },
      events:[], crmV2:{ stage:'contacting', sabcGrade:'A', gradeSource:'manual' } });
  }
  let hash = '';
  for (const [seq,instant] of [[1,start],[2,end]]) {
    hash = prefixHash(hash,seq,'event'+seq);
    db.prepare('INSERT INTO intake_consumed_events VALUES(?,?,?,?,?)').run('event'+seq,seq,corp,id,instant);
    db.prepare(`INSERT INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,owner_id,
      event_type,occurred_at,business_date,created_at,acquisition_kind,relation_epoch,add_way)
      VALUES(?,?,?,?,'seller',?,?,?,?,?,'external',1,1)`)
      .run('event'+seq,tenantKey,corp,id,seller,seq===1?'added':'profile_updated',instant,day,instant);
  }
  db.prepare("INSERT INTO intake_consumer_state VALUES('default','epoch',2,'event2',?,?)").run(hash,end);
  state.checkpoint = { ...db.prepare('SELECT * FROM intake_consumer_state').get(), observed:state.at };
  db.prepare('INSERT INTO phone_recordings VALUES(?,?,?,?,?,?)').run('audio',id,tenantKey,start,start,
    JSON.stringify({ uploadedAt:start, occurredAt:start, uploadedBy:seller, state:'ready', transcript:'敏感通话' }));
  db.prepare(`INSERT INTO evidence_messages
    (id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,occurred_at,observed_at,time_estimated)
    VALUES ('msg',?,?,?,'incoming','敏感原文','screenshot_vlm','batch',?,?,0)`)
    .run(tenantKey,corp,id,start,start);
}

test('在线单快照只读，四源去重后按全池和在池各自分母展示，渲染只含 markdown', t => {
  const f = fixture(t);
  seed(f);
  const { db } = f;
  const before = db.prepare('SELECT total_changes() n').get().n;
  const forbidden = [];
  db.setAuthorizer((action,table,column) => {
    if (action === sqlite.SQLITE_READ && (/^(private_reviews|coach_chat_turns|brain_|sales_playbook_)/.test(table) ||
        (table === 'evidence_messages' && column === 'content'))) {
      forbidden.push(table);
      return sqlite.SQLITE_DENY;
    }
    return sqlite.SQLITE_OK;
  });
  const b = f.brief({ cohortCheckpoint:() => {
    assert.equal(db.isTransaction,true);
    return f.state.checkpoint;
  } });
  assert.equal(db.isTransaction,false);
  assert.deepEqual(forbidden,[]);
  assert.equal(db.prepare('SELECT total_changes() n').get().n,before);
  assert.deepEqual([b.meta.observationMode,b.meta.aiCalls,b.meta.readOnly,b.meta.coverage.intake.complete],
    ['online_readonly_snapshot',0,true,true]);
  assert.deepEqual([b.periodFlow.newCustomers,b.periodFlow.phoneCalls,b.cohortSection.total,b.cohortSection.uploaded],
    [1,1,1,1]);
  assert.deepEqual(b.currentStock.customerPool,{ total:3, activePool:2, historicalHold:0, unclaimedOrFormer:1,
    uploadedTotal:1, unuploadedTotal:2, uploadedActivePool:1, unuploadedActivePool:1, waived:0,
    explicitOverduePlans:0, fullPoolUploadRate:1/3, activePoolUploadRate:0.5 });
  const card = buildBossDailyBriefCard(b);
  assert.ok(card.body.elements.every(el => el.tag === 'markdown'));
  for (const text of [formatBossDailyBriefText(b),JSON.stringify(card)]) {
    assert.match(text,/刚结束业务日同批新客/);
    assert.match(text,/全池上传率 1\/3（33.3%） · 在池上传率 1\/2（50.0%）/);
    assert.doesNotMatch(text,/敏感/);
  }
  assert.doesNotMatch(JSON.stringify(b),/敏感/);
});

test('简报无交办资格不读表、不展示，获准后仅显示本人交办，始终禁止转发', t => {
  const { db,env,brief,personId,seller,deps } = fixture(t);
  ensureDirectiveSchema(db);
  db.prepare(`INSERT INTO directives(id,tenant_key,department,issuer_person_id,issuer_epoch,assignee_person_id,
    assignee_epoch,action_type,title,instruction,status,due_at,created_at,confirmed_at,updated_at)
    VALUES(?,?,'sales',?,?,?,0,'internal_check','受限标题','核实','dispatched',1,0,0,0)`)
    .run('DIR-'+'a'.repeat(24),tenantKey,personId,deps.accounts.directory.get(personId).sales_epoch,seller);
  env.DSH_BOSS_DIRECTIVES = '1';
  env.DSH_BOSS_DIRECTIVES_EMPLOYEES = seller;
  db.setAuthorizer((action,name) => action === sqlite.SQLITE_READ && name === 'directives'
    ? sqlite.SQLITE_DENY : sqlite.SQLITE_OK);
  const disabled = brief();
  db.setAuthorizer(null);
  assert.deepEqual(disabled.bossDirectives,{ coverage:'disabled',
    stock:{ dispatched:null, accepted:null, overdue:null, totalOpen:null },
    periodActivity:{ confirmedCount:null, completedCount:null, cancelledCount:null }, overdueItems:[] });
  env.DSH_BOSS_DIRECTIVES_EMPLOYEES = personId;
  const enabled = brief();
  assert.equal(enabled.bossDirectives.stock.overdue,1);
  for (const b of [disabled,enabled]) {
    const card = buildBossDailyBriefCard(b);
    assert.deepEqual(card.config,{ enable_forward:false });
    for (const text of [formatBossDailyBriefText(b),JSON.stringify(card)]) {
      assert.equal(text.includes('交办'),b === enabled);
      assert.equal(text.includes('受限标题'),b === enabled);
    }
  }
});

test('取令牌期间交办子权限变化阻断在途简报', async t => {
  const f = fixture(t);
  f.env.DSH_BOSS_DIRECTIVES = '1';
  f.env.DSH_BOSS_DIRECTIVES_EMPLOYEES = f.personId;
  f.hooks.token = () => { f.env.DSH_BOSS_DIRECTIVES_EMPLOYEES = f.seller; };
  await f.tick();
  assert.equal(f.calls.length,0);
  assert.deepEqual([f.row().delivery_status,f.row().last_error],['blocked','AUTH_REVOKED']);
});

test('空池、材料缺表保留未知，真实 4A 和读工具开关独立生效', t => {
  const f = fixture(t);
  const unknown = b => {
    const p = b.currentStock.customerPool;
    assert.deepEqual([p.fullPoolUploadRate,p.activePoolUploadRate],[null,null]);
    for (const text of [formatBossDailyBriefText(b),JSON.stringify(buildBossDailyBriefCard(b))])
      assert.match(text,/全池上传率 未知 · 在池上传率 未知/);
  };
  unknown(f.brief());
  seed(f);
  f.env.DSH_SALES_COHORT = '0';
  assert.equal(f.brief().cohortSection.total,null);
  f.env.DSH_SALES_READ_TOOLS = '0';
  const limited = f.brief();
  assert.deepEqual([limited.currentStock.workItems,limited.currentStock.saPipeline],[null,null]);
  f.env.DSH_SALES_READ_TOOLS = '1';
  f.env.DSH_SALES_COHORT = '1';
  f.db.exec("DELETE FROM phone_recordings; DELETE FROM evidence_messages");
  const knownZero = f.brief().currentStock.customerPool;
  assert.deepEqual([knownZero.fullPoolUploadRate,knownZero.activePoolUploadRate],[0,0]);
  for (const name of ['speaker_reviews','phone_recordings','evidence_messages','transcript_materials']) {
    f.db.exec('SAVEPOINT missing; DROP TABLE '+name);
    const b = f.brief();
    unknown(b);
    const p = b.currentStock.customerPool;
    assert.deepEqual([p.total,p.activePool,p.uploadedTotal,p.unuploadedTotal,p.uploadedActivePool,p.unuploadedActivePool],
      [3,2,null,null,null,null]);
    f.db.exec('ROLLBACK TO missing; RELEASE missing');
  }
});

test('在线不以本地更新时间或首尾事件替代实时消费水位，断链、暂停、缺窗均降级', t => {
  const f = fixture(t);
  seed(f);
  const cp = f.state.checkpoint;
  const degraded = b => {
    assert.equal(b.meta.coverage.intake.complete,false);
    assert.deepEqual([b.periodFlow.newCustomers,b.cohortSection.total,b.periodFlow.phoneCalls],[null,null,1]);
  };
  for (const checkpoint of [null,{ ...cp, observed:cp.observed-90_001 },{ ...cp, last_seq:3 },
    { ...cp, observed:cp.observed+1 }]) degraded(f.brief({ cohortCheckpoint:checkpoint }));
  for (const sql of ["UPDATE intake_consumed_events SET event_key='broken' WHERE seq=1",
    'DELETE FROM intake_consumed_events WHERE seq=1',"DELETE FROM intake_event_facts WHERE event_key='event2'",
    'CREATE TABLE intake_pauses(resumed_at INTEGER); INSERT INTO intake_pauses VALUES(NULL)']) {
    f.db.exec('SAVEPOINT gap; '+sql);
    degraded(f.brief());
    f.db.exec('ROLLBACK TO gap; RELEASE gap');
  }
});

test('无 Cookie 的后台主体只读，授权按当前名单、公司、显式老板、销售资格及任期复核', t => {
  const f = fixture(t);
  const { personId, seller, deps, env, db } = f;
  const input = { ...deps, personId };
  deps.accounts.teamSession = () => assert.fail('后台不应调用会话');
  const grant = resolveDailyBriefBoss(input);
  assert.equal(grant.personId,personId);
  for (const key of ['customers:read','boss:board','sales:board:read'])
    assert.equal(grant.boardActor.scopeOf(key),'ALL');
  assert.ok(!grant.boardActor.permissions.includes('customers:write'));
  assert.deepEqual(listEligibleDailyBriefBosses(deps).map(g => g.personId),[personId]);
  for (const keys of [undefined,'',' ',personId+',',personId+',bad',seller]) {
    env.DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES = keys;
    assert.equal(resolveDailyBriefBoss(input),null);
    assert.deepEqual(listEligibleDailyBriefBosses(deps),[]);
  }
  env.DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES = personId;
  for (const extra of [{ explicitBoss:() => 'true' },{ companyIdentity:() => ({ tenantKey:'different' }) },
    { accounts:{ ...deps.accounts, boardRolesFor:() => ['admin'] } },
    { accounts:{ ...deps.accounts, officeRolesFor:() => ({}) } }]) {
    assert.equal(resolveDailyBriefBoss({ ...input,...extra }),null);
    assert.throws(() => f.brief(extra),/CONTEXT/);
  }
  for (const patch of ["status='disabled'",'sales_removed=1','placeholder=1','roster_dismissed=1',
    "feishu_tenant='outside'","sales_epoch=1.5"]) {
    db.exec('SAVEPOINT revoke');
    db.prepare('UPDATE people SET '+patch+' WHERE id=?').run(personId);
    assert.equal(resolveDailyBriefBoss(input),null);
    db.exec('ROLLBACK TO revoke; RELEASE revoke');
  }
  db.prepare('UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?').run(personId);
  assert.throws(grant.boardActor.assertCurrent,/CONTEXT/);
});

test('建表可重入，默认关闭、只读、事务内、停止调度、沙箱和名单异常均不投递', async t => {
  const f = fixture(t);
  const { db, env, restart, personId } = f;
  db.exec('DROP TABLE '+table);
  ensureBrainSchema(db);
  ensureBrainSchema(db);
  const indexes = db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name=? AND sql IS NOT NULL")
    .all(table).map(r => r.sql).join(' ');
  assert.match(indexes,/delivery_status,next_attempt_at/);
  assert.match(indexes,/lease_until\) WHERE delivery_status='sending'/);
  for (const sourceEnv of [{},{ ...env, DSH_BOSS_DAILY_BRIEF_PUSH:'true' },
    { ...env, DSH_SALES_SANDBOX_LOCAL:'1' },{ ...env, DSH_SALES_SANDBOX:'1' },
    { ...env, DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES:personId+',bad' }]) await restart({sourceEnv}).tick();
  await restart({ enabled:undefined }).tick();
  await restart({ storage:{ readOnly:true } }).tick();
  await f.tick(() => true);
  f.state.sandbox = true;
  await f.tick();
  f.state.sandbox = false;
  db.exec('BEGIN');
  await f.tick();
  db.exec('ROLLBACK');
  assert.equal(f.row(),undefined);
  assert.equal(f.tokens.length,0);
  assert.throws(() => restart({backfillCutoffHour:25}),/INVALID_BACKFILL/);
});

test('北京 22:05 入队，单租约、单私聊，重复 tick 与重启幂等，令牌和 POST 均在事务外', async t => {
  const f = fixture(t);
  seed(f);
  f.state.at = time('22:04:59.999');
  await f.tick();
  assert.equal(f.row(),undefined);
  f.state.at++;
  let sending;
  f.hooks.token = async () => {
    sending = f.row();
    await f.restart().tick();
  };
  await f.tick();
  await f.restart().tick();
  assert.equal(sending.delivery_status,'sending');
  assert.ok(sending.lease_token && sending.lease_until > f.state.at);
  const row = f.row();
  assert.deepEqual([row.business_date,row.delivery_status,row.attempts,row.message_id,row.lease_token,row.lease_until],
    [day,'sent',1,'om_ok',null,null]);
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.tokens,[{ inTransaction:false }]);
  const { path, method, body, inTransaction } = f.calls[0];
  assert.deepEqual([path,method,inTransaction,body.receive_id,body.msg_type,body.uuid],
    ['/open-apis/im/v1/messages?receive_id_type=open_id','POST',false,'ou_boss','interactive',row.send_uuid]);
  assert.equal(createHash('sha256').update(body.content).digest('hex'),row.payload_hash);
  assert.equal(JSON.parse(body.content).schema,'2.0');
  assert.doesNotMatch(body.content,/敏感/);
  assert.equal(f.state.ai,0);
  assert.throws(() => f.db.exec("UPDATE "+table+" SET delivery_status='other'"),/CHECK/);
  f.state.at = time('22:05','2026-12-30');
  await f.tick();
  assert.equal(f.calls.length,2);
  assert.notEqual(f.row().send_uuid,row.send_uuid);
});

const limited = () => Response.json({ code:429 },{ status:429 });
test('明确拒绝退避 15、30 秒，跨午夜仍发送原业务日和原 UUID，第三次后停止', async t => {
  const f = fixture(t);
  f.state.at = time('23:59:50');
  f.hooks.post = limited;
  for (const attempts of [1,2,3]) {
    await f.restart().tick();
    const row = f.row();
    assert.deepEqual([row.delivery_status,row.last_error,row.attempts,row.business_date],['failed','SEND_FAILED',attempts,day]);
    if (attempts < 3) {
      assert.equal(row.next_attempt_at-f.state.at,15_000 * attempts);
      f.state.at = row.next_attempt_at-1;
      await f.tick();
      assert.equal(f.calls.length,attempts);
      f.state.at++;
    }
  }
  f.state.at += 300_000;
  await f.tick();
  assert.equal(f.calls.length,3);
  assert.equal(new Set(f.calls.map(c => c.body.uuid)).size,1);
  for (const call of f.calls) assert.match(call.body.content,/经营简报 · 2026-12-29/);
});

test('次晨补发成功，10:00 起 pending 和 failed 过窗封存，新老板不补旧日', async t => {
  const f = fixture(t);
  f.hooks.post = limited;
  await f.tick();
  f.state.at = time('00:01','2026-12-30');
  f.hooks.post = undefined;
  await f.restart().tick();
  assert.deepEqual([f.row().delivery_status,f.row().business_date,f.row().attempts],['sent',day,2]);
  const other = f.add('other',true);
  f.env.DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES += ','+other;
  f.hooks.post = limited;
  f.state.at = time('09:59:59','2026-12-30');
  await f.tick();
  f.db.prepare(`UPDATE ${table} SET delivery_status='pending', attempts=0, message_id=NULL WHERE boss_person_id=?`)
    .run(f.personId);
  f.env.DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES += ','+f.add('late',true);
  f.state.at += 1000;
  await f.tick();
  const rows = f.db.prepare('SELECT * FROM '+table).all();
  assert.equal(rows.length,2);
  assert.ok(rows.every(r => r.delivery_status === 'blocked' && r.last_error === 'BACKFILL_WINDOW_EXPIRED'));
  assert.equal(f.calls.length,3);
});

test('租约恰好过期时迟到回执不能落库，恢复 unknown 后永不自动重发', async t => {
  const f = fixture(t);
  f.hooks.post = () => { f.state.at = f.row().lease_until; };
  await f.tick();
  assert.equal(f.row().delivery_status,'sending');
  f.restart().recover();
  const row = f.row();
  assert.deepEqual([row.delivery_status,row.message_id,row.last_error,row.lease_token,row.lease_until],
    ['unknown',null,'LEASE_EXPIRED',null,null]);
  await f.restart().tick();
  assert.equal(f.calls.length,1);
  assert.deepEqual(f.row(),row);
});

test('等待 POST 回执期间另一实例已回收租约或换租约，原回执不能覆盖', async t => {
  const f = fixture(t);
  f.hooks.post = () => {
    f.state.at += 120_001;
    f.restart().recover();
  };
  await f.tick();
  assert.equal(f.row().delivery_status,'unknown');
  assert.equal(f.row().message_id,null);
  f.state.at = time('22:05','2026-12-30');
  f.hooks.post = () => f.db.exec(`UPDATE ${table} SET lease_token='replacement' WHERE delivery_status='sending'`);
  await f.tick();
  assert.deepEqual([f.row().lease_token,f.row().delivery_status,f.row().message_id],['replacement','sending',null]);
});

test('HTTP 200 中断、缺回执与超时均进入 unknown，多次轮询不重试', async t => {
  const f = fixture(t);
  for (const [index,post] of [
    () => new Response('{',{status:200}), () => Response.json({code:0,data:{}}),
    () => { throw Object.assign(new Error(),{ code:'UND_ERR_CONNECT_TIMEOUT' }); },
  ].entries()) {
    f.state.at = time('22:05')+index*86400_000;
    f.hooks.post = post;
    await f.tick();
    assert.deepEqual([f.row().delivery_status,f.row().last_error],['unknown','DELIVERY_UNKNOWN']);
    f.state.at += 300_000;
    await f.restart().tick();
    assert.equal(f.calls.length,index+1);
  }
});

test('统一外发矩阵 · 经营简报', async t => {
  const f = fixture(t);
  for (const [index,{ label,post,expected }] of deliveryMatrix.entries()) {
    f.state.at = time('22:05')+index*86400_000;
    f.hooks.post = post;
    await f.tick();
    const row = f.row();
    assert.equal(row.delivery_status,expected,label);
    if (expected === 'blocked') assert.equal(row.last_error,'PERMISSION_DENIED',label);
    f.state.at += 300_000;
    await f.restart().tick();
    assert.equal(f.calls.filter(c => c.body.uuid === row.send_uuid).length,expected === 'failed' ? 2 : 1,label);
  }
});

test('飞书私聊传输禁内建重试，超时与含糊响应保守分类，保留拦截码', async () => {
  const calls = [];
  const send = (reply,preSend = () => {}) => sendPrivateFeishuCard({
    openId:'ou_private', sendUuid:'uuid', card:{schema:'2.0'}, preSend,
    feishu:{ application:() => ({ authorized(path,options) {
      calls.push({ path,options });
      options.preSend();
      return reply();
    } }) },
  });
  assert.deepEqual(await send(() => ({ data:{ message_id:'om_1' } })),{ outcome:'sent', messageId:'om_1' });
  const [{ path,options }] = calls;
  assert.equal(path,'/im/v1/messages?receive_id_type=open_id');
  assert.deepEqual([options.method,options.retryLimit,options.retryInvalidToken],['POST',0,false]);
  assert.deepEqual(options.payload,{ content:'{"schema":"2.0"}', receive_id:'ou_private', msg_type:'interactive', uuid:'uuid' });
  const unknown = { outcome:'unknown', errorCode:'DELIVERY_UNKNOWN' };
  for (const error of [{ name:'AbortError' },{ name:'TimeoutError' },{ cause:{code:'ECONNRESET'} },
    { message:'connection timed out' },{ message:'请求超时' },
    { diagnostic:{causeName:'TimeoutError'} },{ code:'ETIMEDOUT' },{ diagnostic:{causeCode:'UND_ERR_HEADERS_TIMEOUT'} },
    { code:'UND_ERR_BODY_TIMEOUT' },{ httpStatus:408 },{ httpStatus:504 },{ httpStatus:200 },
    { diagnostic:{httpStatus:200} },{ hasMessageId:true }]) {
    assert.deepEqual(await send(() => { throw { ...error, definitelyNotSent:true, status:502 }; }),unknown);
  }
  for (const id of [undefined,'','ou_invalid','om_x/invalid'])
    assert.deepEqual(await send(() => ({ data:{ message_id:id } })),unknown);
  for (const error of [{httpStatus:403},{diagnostic:{httpStatus:403}},{forbidden:true}])
    assert.deepEqual(await send(() => { throw error; }),{ outcome:'blocked', errorCode:'PERMISSION_DENIED' });
  for (const error of [{httpStatus:429},{code:'ECONNREFUSED'}])
    assert.deepEqual(await send(() => { throw error; }),{ outcome:'failed', errorCode:'SEND_FAILED' });
  assert.deepEqual(await send(() => assert.fail(),() => { throw Object.assign(new Error(),{code:'NO_GRANT'}); }),
    { outcome:'blocked', errorCode:'NO_GRANT' });
});

test('收件人按人、应用和租户精确映射，不回退到登录应用、用户号或群聊', async t => {
  const f = fixture(t);
  f.state.app = 'another';
  await f.tick();
  assert.deepEqual([f.row().delivery_status,f.row().last_error],['unmapped','OPEN_ID_UNMAPPED']);
  f.state.app = 'sender';
  await f.tick();
  assert.equal(f.tokens.length,0);
  assert.equal(f.calls.length,0);
});

for (const [label,change,status='blocked'] of [
  ['撤下显式老板',f => { delete f.office.employeeRoles[f.personId].boss; }],
  ['移出销售',f => f.db.prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(f.personId)],
  ['任期变更',f => f.db.prepare('UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?').run(f.personId)],
  ['撤销名单',f => { f.env.DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES = f.seller; }],
  ['关闭推送',f => { f.env.DSH_BOSS_DAILY_BRIEF_PUSH = '0'; }],
  ['关闭宿主',f => { f.state.enabled = false; }],
  ['切换沙箱',f => { f.state.sandbox = true; }],
  ['切换只读',f => { f.storage.readOnly = true; }],
  ['切换公司',f => { f.state.tenant = 'other'; }],
  ['撤销 4A',f => { f.env.DSH_SALES_COHORT = '0'; }],
  ['切换应用',f => { f.state.app = 'other'; },'unmapped'],
  ['更换账号',f => f.db.prepare("UPDATE people_feishu SET open_id='ou_changed' WHERE person_id=?")
    .run(f.personId),'unmapped'],
]) {
  test('取令牌期间'+label+'，preSend 实时拦截', async t => {
    const f = fixture(t);
    f.hooks.token = () => change(f);
    await f.tick();
    assert.equal(f.tokens.length,1);
    assert.equal(f.calls.length,0);
    assert.equal(f.row().delivery_status,status);
    assert.equal(f.row().message_id,null);
    assert.equal(f.row().lease_token,null);
    if (status === 'unmapped') assert.equal(f.row().last_error,'OPEN_ID_UNMAPPED');
  });
}

test('自定义补发窗口在发前截止，未等到下次 tick 也拒绝 POST', async t => {
  const f = fixture(t);
  f.state.at = time('07:59:59','2026-12-30');
  f.hooks.token = () => { f.state.at += 1000; };
  await f.restart({ backfillCutoffHour:8 }).tick();
  assert.equal(f.calls.length,0);
  assert.deepEqual([f.row().business_date,f.row().delivery_status,f.row().last_error],
    [day,'blocked','BACKFILL_WINDOW_EXPIRED']);
});

test('取令牌期间失去租约，POST 被拦截且不覆盖接管方', async t => {
  const f = fixture(t);
  f.hooks.token = () => f.db.exec(`UPDATE ${table} SET lease_token='new-owner'`);
  await f.tick();
  assert.equal(f.calls.length,0);
  assert.deepEqual([f.row().lease_token,f.row().delivery_status],['new-owner','sending']);
});

test('开关在两位老板之间关闭，未领取的 pending 保留，恢复时独立复验任期', async t => {
  const f = fixture(t);
  const other = f.add('other',true);
  f.env.DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES += ','+other;
  f.hooks.post = () => { f.state.enabled = false; };
  await f.tick();
  const pending = f.db.prepare(`SELECT * FROM ${table} WHERE delivery_status='pending'`).get();
  assert.equal(pending.attempts,0);
  assert.equal(f.calls.length,1);
  f.db.prepare('UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?').run(pending.boss_person_id);
  f.state.enabled = true;
  await f.restart().tick();
  const blocked = f.db.prepare(`SELECT * FROM ${table} WHERE boss_person_id=?`).get(pending.boss_person_id);
  assert.deepEqual([blocked.delivery_status,blocked.last_error],['blocked','AUTH_REVOKED']);
  assert.equal(f.calls.length,1);
  const tx = t.mock.method(f.storage,'transaction');
  await f.tick();
  assert.equal(tx.mock.callCount(),0);
});

test('客户端实际 appId 与映射不符，取令牌前已阻断', async t => {
  const f = fixture(t);
  f.deps.feishu.application = () => ({ appId:'other', authorized:() => assert.fail() });
  await f.tick();
  assert.deepEqual([f.row().delivery_status,f.row().last_error],['unmapped','OPEN_ID_UNMAPPED']);
});

test('预发送复验时已到租约边界，即使尚无人接管也不能外发', async t => {
  const f = fixture(t);
  f.hooks.token = () => { f.state.at = f.row().lease_until; };
  await f.tick();
  assert.equal(f.calls.length,0);
  f.recover();
  assert.deepEqual([f.row().delivery_status,f.row().last_error],['unknown','LEASE_EXPIRED']);
});
