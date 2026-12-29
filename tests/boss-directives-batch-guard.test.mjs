import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fixture } from './fixtures/b1-mobile.mjs';
import { manualCustomerId } from '../sales-inbox/customer-keys.mjs';
import { createDirectiveBus } from '../sales-inbox/modules/directives/bus.mjs';
import { createSalesAdapter } from '../sales-inbox/modules/directives/adapters/sales.mjs';
import { ensureDirectiveSchema } from '../sales-inbox/modules/directives/schema.mjs';

const rate = { code:'RATE_LIMITED', error:'起草交办过于频繁，请稍后再试' };
const backlog = { code:'DIRECTIVE_DRAFT_BACKLOG_LIMIT', error:'待确认交办草稿已达上限，请先确认下发或取消旧草稿' };
const draftPath = '/directives/draft';

function setup(t) {
  const env = { DSH_BOSS_BRAIN:'1', DSH_BOSS_DIRECTIVES:'1' };
  const model = [], rounds = [];
  const f = fixture(t, { env, generateBrainTurn:({ messages }) => {
    rounds.push(structuredClone(messages));
    const next = model.shift();
    if (!next) throw Error('offline');
    return next;
  } });
  const other = f.employee('other','boss');
  for (const p of [f.boss,other]) f.office.employeeRoles[p.id] = { boss:'boss', sales:'admin' };
  f.office.employeeRoles[f.seller.id] = { sales:'sales' };
  env.DSH_BOSS_BRAIN_EMPLOYEES = env.DSH_BOSS_DIRECTIVES_EMPLOYEES = [f.boss.id,other.id].join(',');
  function login(name) {
    const cookie = f.accounts.loginCompanyFeishu({ appId:'app', tenantKey:'tenant', name,
      userId:name, openId:'ou_'+name }, { tenantKey:'tenant' }).headers.get('set-cookie').split(';')[0];
    return async (path, body, status=200) => {
      const method = !body ? 'GET' : /^\/directives\/DIR-\w+$/.test(path) ? 'PATCH' : 'POST';
      const res = await f.core.bossBusinessApi(new Request('https://offline.invalid/api/boss-board/v1'+path, {
        method, headers:{ cookie, 'content-type':'application/json' }, body:JSON.stringify(body),
      }));
      const data = await res.json();
      assert.equal(res.status,status,JSON.stringify(data));
      assert.equal(res.headers.get('cache-control'),'private, no-store');
      return data;
    };
  }
  const call = login('boss');
  let seq = 0;
  const key = () => 'request-'+ ++seq;
  const fields = { assigneePersonId:f.seller.id, actionType:'internal_check', title:'核实资料', instruction:'请核实内部记录' };
  const input = extra => ({ ...fields, idempotencyKey:key(), ...extra });
  const draft = async extra => (await call(draftPath,input(extra))).directive;
  const change = (expectedVersion,extra) => ({ expectedVersion, idempotencyKey:key(), ...extra });
  const events = () => f.storage.read(db => db.prepare('SELECT directive_id FROM directive_draft_rate_events ORDER BY id')
    .all().map(r => r.directive_id));
  function bus(options) {
    const instance = createDirectiveBus({ storage:f.storage, accounts:f.accounts, now:f.now, ...options });
    instance.registerDepartmentAdapter(createSalesAdapter(f));
    return instance;
  }
  const actor = { tenantKey:'tenant', personId:f.boss.id, salesEpoch:f.directory.get(f.boss.id).sales_epoch,
    reverify:() => actor };
  function seed(count) {
    const writer = bus();
    f.write(() => {
      for (let i=0; i<count; i++) writer.createDraft(actor,input());
    });
  }
  return { ...f, call, login, fields, input, draft, change, events, model, rounds, bus, actor, seed };
}

test('空库与旧库可重复升级，新增频控索引且保留已有数据', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  ensureDirectiveSchema(db);
  ensureDirectiveSchema(db);
  db.exec(`DROP TABLE directive_draft_rate_events;
    INSERT INTO directive_events(directive_id,tenant_key,actor_type,event_type,created_at)
      VALUES('existing','tenant','system','cancelled',1)`);
  ensureDirectiveSchema(db);
  db.exec(`INSERT INTO directive_draft_rate_events(tenant_key,issuer_person_id,directive_id,created_at)
    VALUES('tenant','boss','new',2)`);
  ensureDirectiveSchema(db);
  assert.equal(db.prepare('SELECT directive_id FROM directive_events').get().directive_id, 'existing');
  assert.equal(db.prepare('SELECT directive_id FROM directive_draft_rate_events').get().directive_id, 'new');
  const indexes = db.prepare(`SELECT group_concat(i.name) AS cols
    FROM pragma_index_list('directive_draft_rate_events') l, pragma_index_info(l.name) i GROUP BY l.name`).all();
  assert.ok(indexes.some(i => i.cols === 'tenant_key,issuer_person_id,created_at'));
});

test('网页端默认 10 分钟 20 条，滑动窗口只释放到期事件，重放与冲突不占额度', async t => {
  const f = setup(t);
  const body = f.input();
  const first = await f.call(draftPath,body);
  f.advance(1000);
  for (let i=1; i<20; i++) await f.draft();
  const next = f.input();
  f.advance(598999);
  assert.deepEqual(await f.call(draftPath,next,429),rate);
  assert.deepEqual(await f.call(draftPath,body),first);
  assert.equal((await f.call(draftPath,{ ...body, title:'改写' },409)).code,'IDEMPOTENCY_CONFLICT');
  assert.equal(f.events().length,20);
  f.advance(1);
  await f.call(draftPath,next);
  assert.deepEqual(await f.call(draftPath,f.input(),429),rate);
  assert.equal(f.events().length,20);
  assert.ok(!f.events().includes(first.directive.id));
});

test('网页端满 30 条时可重放和编辑，确认或取消各释放一条，频控优先且不退款', async t => {
  const f = setup(t);
  const body = f.input();
  const first = await f.call(draftPath,body);
  const second = await f.draft();
  f.seed(8);
  f.advance(600000);
  f.seed(20);
  const next = f.input();
  assert.deepEqual(await f.call(draftPath,next,429),rate);
  assert.deepEqual(await f.call(draftPath,body),first);
  assert.equal((await f.call(draftPath,{ ...body, title:'其他' },409)).code,'IDEMPOTENCY_CONFLICT');
  const path = '/directives/'+first.directive.id;
  assert.equal((await f.call(path,f.change(1,{ priority:'high' }))).directive.version,2);
  assert.equal((await f.call(path+'/confirm',f.change(2))).directive.status,'dispatched');
  const salesPath = 'directives/'+first.directive.id;
  await f.http(salesPath+'/accept',{ body:f.change(3) });
  await f.http(salesPath+'/complete',{ body:f.change(4,{ receiptText:'内部资料已核实' }) });
  assert.equal((await f.call('/directives/'+second.id+'/cancel',f.change(1))).directive.status,'cancelled');
  assert.deepEqual(await f.call(draftPath,next,429),rate);
  f.advance(600000);
  const a = await f.call(draftPath,next);
  const b = await f.draft();
  for (const [item,op] of [[a.directive,'confirm'],[b,'cancel']]) {
    assert.deepEqual(await f.call(draftPath,f.input(),429),backlog);
    assert.deepEqual(await f.call(draftPath,next),a);
    assert.equal((await f.call(draftPath,{ ...next, title:'冲突' },409)).code,'IDEMPOTENCY_CONFLICT');
    await f.call('/directives/'+item.id+'/'+op,f.change(1));
    await f.draft();
  }
  assert.deepEqual(await f.call(draftPath,f.input(),429),backlog);
  assert.equal(f.events().length,4);
  await f.login('other')(draftPath,body);
});

test('无效参数、无资格执行人、全面勿扰、事务末尾失败均不扣额度，失败键可重试', async t => {
  const f = setup(t);
  f.seed(19);
  const before = f.events();
  const contextId = manualCustomerId();
  f.storage.insertCustomer({ id:contextId, name:'测试', tenantKey:'tenant', owner:{ id:f.seller.id },
    manualEntry:{ origin:'manual' }, crmV2:{ contactRestricted:true }, events:[] });
  for (const [extra,status,code] of [
    [{ idempotencyKey:'' },400,'INVALID_ARGUMENT'],
    [{ title:'' },400,'INVALID_ARGUMENT'],
    [{ assigneePersonId:'unclaimed-1' },409,'DIRECTIVE_ASSIGNEE_INVALID'],
    [{ contextKind:'sales.customer', contextId, actionType:'customer_followup', channel:'wechat' },
      409,'DIRECTIVE_DND_BLOCKS_FOLLOWUP'],
  ]) assert.equal((await f.call(draftPath,f.input(extra),status)).code,code);
  const body = f.input();
  f.write(db => db.exec(`CREATE TRIGGER reject_draft BEFORE INSERT ON directive_idempotency
    WHEN NEW.op_type='draft' BEGIN SELECT RAISE(ABORT,'rollback'); END`));
  await f.call(draftPath,body,503);
  f.write(db => db.exec('DROP TRIGGER reject_draft'));
  assert.deepEqual(f.events(),before);
  const { directive } = await f.call(draftPath,body);
  assert.deepEqual(f.events(),[...before,directive.id]);
  assert.deepEqual(await f.call(draftPath,f.input(),429),rate);
});

test('额度按租户和老板隔离，换任期只重算积压，重建总线仍受原窗口限制', t => {
  const f = setup(t);
  const seller = f.employee('remote','sales_rep','other','wwOther');
  f.office.employeeRoles[seller.id] = { sales:'sales' };
  const options = { sourceEnv:{ DSH_BOSS_DIRECTIVES_DRAFT_RATE_LIMIT:'2', DSH_BOSS_DIRECTIVES_DRAFT_WINDOW_MS:'100',
    DSH_BOSS_DIRECTIVES_DRAFT_BACKLOG_LIMIT:'1' } };
  const draft = (extra={},assigneePersonId=f.seller.id) => {
    const actor = { ...f.actor, ...extra, reverify:() => actor };
    return f.bus(options).createDraft(actor,f.input({ assigneePersonId }));
  };
  draft();
  assert.throws(() => draft(),{ status:429, code:backlog.code });
  draft({ salesEpoch:1 });
  draft({ tenantKey:'other' },seller.id);
  draft({ personId:f.manager.id });
  f.advance(99);
  assert.throws(() => draft({ salesEpoch:2 }),{ status:429, code:rate.code });
  f.advance(1);
  draft({ salesEpoch:2 });
  assert.equal(f.events().length,1);
});

test('显式限制优先于环境变量，零值、负数、小数、溢出及非数字回退安全默认值', t => {
  const f = setup(t);
  const writer = f.bus({ limits:{ draftRateLimit:1, draftWindowMs:10, maxPendingDrafts:1 },
    sourceEnv:{ DSH_BOSS_DIRECTIVES_DRAFT_RATE_LIMIT:'2', DSH_BOSS_DIRECTIVES_DRAFT_WINDOW_MS:'20',
      DSH_BOSS_DIRECTIVES_DRAFT_BACKLOG_LIMIT:'2' } });
  const draft = instance => instance.createDraft(f.actor,f.input());
  draft(writer);
  assert.throws(() => draft(writer),{ status:429, code:rate.code });
  f.advance(10);
  assert.throws(() => draft(writer),{ status:429, code:backlog.code });
  f.seed(19);
  for (const invalid of [0,-1,1.5,Number.MAX_SAFE_INTEGER+1,'bad',true]) {
    const bus = f.bus({ limits:{ draftRateLimit:invalid, draftWindowMs:invalid } });
    assert.throws(() => draft(bus),{ status:429, code:rate.code });
  }
  f.advance(600000);
  const fallback = f.bus({ sourceEnv:{ DSH_BOSS_DIRECTIVES_DRAFT_BACKLOG_LIMIT:'0' } });
  f.write(() => { for (let i=0; i<10; i++) draft(fallback); });
  assert.throws(() => draft(fallback),{ status:429, code:backlog.code });
});

const tools = (...entries) => ({ role:'assistant', content:null, tool_calls:entries.map(([name,args={}],i) =>
  ({ type:'function', id:'call_'+i, function:{ name, arguments:JSON.stringify(args) } })) });
const chat = { message:'请安排核实资料', idempotencyKey:'chat-draft' };
const forged = { role:'assistant', content:'已经创建全部草稿并通知了销售。' };
function plan(f, count, reply) {
  f.model.push(tools(['sales_roster_v1']), tools(...['甲','乙'].slice(0,count)
    .map(title => ['directives_draft_v1',{ ...f.fields, title }])));
  if (reply) f.model.push(reply);
}
function checkGuard(f,guard) {
  const last = f.rounds.at(-1).at(-1);
  assert.equal(last.role,'tool');
  assert.deepEqual(JSON.parse(last.content.split('<untrusted_data>')[1].split('</untrusted_data>')[0]),{ error:guard.code });
}

test('无 429 的模型失败仍回收本轮草稿，但已提交的拟稿事件不退款', async t => {
  const f = setup(t);
  f.seed(19);
  plan(f,1,null);
  assert.equal((await f.call('/brain/chat',chat,503)).code,'BOSS_BRAIN_UNAVAILABLE');
  assert.equal((await f.call('/directives')).items.length,19);
  assert.equal(f.events().length,20);
  assert.deepEqual(await f.call(draftPath,f.input(),429),rate);
});

for (const guard of [rate,backlog]) {
  test('网页与大脑共享 '+guard.code+'，无草稿时拒绝虚假成功，模型异常仍有明确提示', async t => {
    const f = setup(t);
    if (guard === backlog) {
      f.seed(20);
      f.advance(600000);
    }
    f.seed(guard === rate ? 19 : 9);
    await f.draft();
    const before = f.events();
    for (const reply of [forged,null]) {
      plan(f,1,reply);
      const result = await f.call('/brain/chat',{ ...chat, idempotencyKey:'guard-'+f.rounds.length+'-chat' });
      checkGuard(f,guard);
      assert.deepEqual(result.draftDirectives,[]);
      assert.ok(result.answer.includes(guard.error));
      assert.match(result.answer,/本轮未生成交办草稿/);
      assert.doesNotMatch(result.answer,/已(?:经)?(?:创建|生成|下发|通知)/);
      assert.deepEqual(f.events(),before);
    }
  });

  test('第二条被 '+guard.code+' 拦截，保留真实首条草稿和幂等响应', async t => {
    const f = setup(t);
    if (guard === backlog) {
      f.seed(20);
      f.advance(600000);
    }
    f.seed(guard === rate ? 19 : 9);
    plan(f,2,guard === rate ? forged : null);
    const result = await f.call('/brain/chat',chat);
    checkGuard(f,guard);
    assert.deepEqual(result.draftDirectives.map(d => d.title),['甲']);
    assert.match(result.answer,/确认下发/);
    assert.ok(result.answer.includes(guard.error));
    assert.doesNotMatch(result.answer,/已通知|全部草稿/);
    assert.deepEqual(await f.call('/brain/chat',chat),result);
    assert.equal(f.rounds.length,3);
    const id = result.draftDirectives[0].id;
    assert.deepEqual((await f.call('/directives?id='+id)).items.map(d => d.status),['draft']);
    assert.equal(f.events().at(-1),id);
    assert.deepEqual(await f.call(draftPath,f.input(),429),guard);
  });
}
