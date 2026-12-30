import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createAiShadow } from '../sales-inbox/ai-shadow.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { buildBossDailyBriefCard, buildOnlineBossDailyBrief, formatBossDailyBriefText }
  from '../sales-inbox/modules/brain/daily-brief.mjs';
import { createBossDailyBriefDelivery } from '../sales-inbox/modules/brain/daily-brief-delivery.mjs';
import * as briefAi from '../sales-inbox/modules/brain/daily-brief-ai.mjs';

const day = '2026-12-29', tenantKey = 'company-private', now = () => Date.parse(day+'T22:05:00+08:00');
const sample = () => ({
  meta:{ businessDate:day, tenantKey, bossPersonId:'P-private' },
  periodFlow:{ newCustomers:12, effectiveComm:6, phoneCalls:0, appointments:null, dealsConfirmed:1, saleAmount:99.99,
    coverage:{ acquisitions:'ok', appointments:'partial', calls:'ok', deals:'ok', communications:'ok', other:'private' },
    bySales:[{ personName:'销售甲', personId:'P-private', newCustomers:7 }] },
  cohortSection:{ batchDate:day, status:'partial', total:8, uploaded:5, followed:null, customerId:'MANUAL-private' },
  currentStock:{ saPipeline:5, saOverdue:1, coverage:{ pipeline:'ok', customerPool:'partial', workItems:'private' },
    customerPool:{ total:90, activePool:20, uploadedTotal:2, fullPoolUploadRate:2/90, activePoolUploadRate:0.1,
      bySales:['销售乙'], customerName:'客户甲', phone:'13800138000' },
    workItems:{ scheduledPlans:{ overduePlans:2, dueTodayPlans:'private', title:'private' },
      bySales:['销售丙'], evidence:'原文' } },
  bossDirectives:{ overdueItems:[{ title:'敏感标题', receipt:'回执' }] },
});

test('仅按字段与类型投影公共数字和覆盖状态，私有字段及任意嵌套内容不影响版本', () => {
  const input = sample();
  const payload = briefAi.sanitizePublicBriefInput(input);
  assert.deepEqual(Object.keys(payload),['businessDate','scopeLevel','periodFlow','cohortSection','currentStock']);
  assert.equal(payload.scopeLevel,'ALL');
  assert.equal(payload.periodFlow.coverage.appointments,'partial');
  assert.equal(payload.cohortSection.total,8);
  assert.equal(payload.currentStock.customerPool.fullPoolUploadRate,2/90);
  assert.deepEqual(payload.currentStock.workItems.scheduledPlans,{ overduePlans:2, dueTodayPlans:null });
  assert.doesNotMatch(JSON.stringify(payload),/private|销售|客户|原文|敏感|回执|13800138000|bySales|boss|tenant|customerId/);
  input.meta.bossPersonId = 'other';
  input.currentStock.asOf = 'later';
  input.periodFlow.bySales = [];
  input.bossDirectives = null;
  assert.equal(JSON.stringify(briefAi.sanitizePublicBriefInput(input)),JSON.stringify(payload));
  input.cohortSection.batchDate = 'private';
  input.periodFlow.newCustomers = { private:7 };
  input.currentStock.coverage.pipeline = ['private'];
  assert.doesNotMatch(JSON.stringify(briefAi.sanitizePublicBriefInput(input)),/private/);
});

const pick = (metricId,extra = {}) => ({ metricId,direction:'verify',suggestionType:'review',...extra });
const selection = (...items) => JSON.stringify({ items });
const chooseNew = pick('periodFlow.newCustomers');
const choice = selection(chooseNew,pick('currentStock.customerPool.fullPoolUploadRate',
  { direction:'attention',suggestionType:'coverage' }));
const comment = '2026-12-29，请核实新增好友12户，建议核对相关记录。2026-12-29，请关注全池上传率2.2%，建议核实材料覆盖情况。';
test('数量、金额与上传率各自精确匹配，日期和切日时间不提供经营数字', () => {
  const payload = briefAi.sanitizePublicBriefInput(sample());
  for (const text of [comment,'新增好友12户，全池上传率为2.2%，建议优先核实未上传材料。',
    '12-29新增12户，成交金额99.99元。','2026-12-29按22:00切日，在池上传率10.0%。',
    '建议优先核实重点客户的跟进情况。']) {
    assert.equal(briefAi.verifyPublicBriefComment(' '+text+' ',payload),text);
  }
  for (const text of ['新增好友13户','新增好友29户','成交金额99.991元','上传率为12%','上传率为2.21%',
    '新增好友-12户','新增好友1.2e1户','新增好友12万户','新增好友１２３户','新增好友1 2户',
    '预约为0','预约0户','预约0单','预约比例0%','零新增','零成交','预约为零','预约为０.０户']) {
    assert.equal(briefAi.verifyPublicBriefComment(text+'，建议核实相关进度。',payload),null,text);
  }
});

test('拒收个人称谓、联系方式、内部编号、标记、链接和超长或多句文本', () => {
  const payload = briefAi.sanitizePublicBriefInput(sample());
  for (const fragment of ['张三','李明','王经理','小刘','销售陈晓','客户编号12','交办编号1','赵女士','欧阳华',
    '@全员','<b>待跟进</b>','**提醒**','[链接](https://invalid)','https://invalid','13800138000',
    'P-1','DIR-1','WECOM-1','MANUAL-1','微信号','\n提醒','请核对。请关注。请跟进。','长'.repeat(181)]) {
    assert.equal(briefAi.verifyPublicBriefComment(fragment+'建议核实同批新客进度。',payload),null,fragment);
  }
  for (const value of [null,{},'','太短','12，12，12，12。']) assert.equal(briefAi.verifyPublicBriefComment(value,payload),null);
});

test('逐指标核对数值和单位，日期仅接受本业务日或批次日，拒绝昵称', () => {
  const input = briefAi.sanitizePublicBriefInput(sample());
  input.periodFlow.dealsConfirmed = 2;
  input.cohortSection.batchDate = '2026-12-28';
  const verify = text => briefAi.verifyPublicBriefComment(text,input);
  for (const text of ['本日成交12单，请核对后续进展。','建议小明及时核实进线情况。',
    ...['小美','小陈','老王','阿强'].map(name => '建议'+name+'及时核实进线情况。'),
    ...['新增2户','进线2户','有效沟通12户','电话6通','预约2次','成交2户','逾期2户','全池上传率10.0%',
      '在池上传率2.2%','12-27新增12户','2025-12-29新增12户','2026-12-27成交2单'].map(s => s+'，建议核实进度。')])
    assert.equal(verify(text),null,text);
  for (const date of ['2026-12-28','2026-12-29','12-28','12-29']) {
    const text = date+'成交2单，建议核实进度。';
    assert.equal(verify(text),text);
  }
});

function fixture(t, options = {}) {
  const folder = mkdtempSync(join(tmpdir(),'brief-ai-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder,{ recursive:true, force:true }); });
  const db = storage.open();
  const sourceEnv = {};
  const ai = createAiShadow({ storage, now, dateFor:() => day, limit:options.limit });
  const sandbox = { settings:() => ({ enabled:false }) };
  const calls = [];
  const deps = { storage, sourceEnv, ai, sandbox, pauseAi:() => false, hasModel:() => true,
    modelOptions:() => ({ model:'test' }), generateBrainTurn:params => {
      calls.push({ ...params, inTransaction:db.isTransaction });
      return options.turn ? options.turn(params) : { content:choice, usage:{ total_tokens:42 } };
    } };
  const create = extra => briefAi.createBossDailyBriefAi({ ...deps,...extra }).buildAiComment;
  return { storage, db, calls, sourceEnv, ai, sandbox, create,
    usage:storage.doc('boss-daily-brief-ai-usage'), cache:storage.doc('boss-daily-brief-ai-cache'),
    personal:storage.doc('boss-brain-daily-usage'), receipts:storage.doc('model-task-receipts') };
}

test('默认关闭，严格开关、暂停、只读、沙箱、无模型和外层事务均在准入前拦截', async t => {
  const f = fixture(t);
  const build = f.create();
  for (const flag of [undefined,'true',1,'0']) {
    f.sourceEnv.DSH_BOSS_DAILY_BRIEF_AI = flag;
    assert.equal(await build(sample()),null);
  }
  f.sourceEnv.DSH_BOSS_DAILY_BRIEF_AI = '1';
  for (const extra of [{ pauseAi:() => true },{ hasModel:() => false },{ storage:{ readOnly:true } },
    { sandbox:{ settings:() => ({ enabled:true }) } },{ pauseAi:() => { throw new Error(); } }])
    assert.equal(await f.create(extra)(sample()),null);
  for (const key of ['DSH_SALES_PAUSE_AI','DSH_SALES_SANDBOX_LOCAL','DSH_SALES_SANDBOX']) {
    f.sourceEnv[key] = '1';
    assert.equal(await build(sample()),null);
    delete f.sourceEnv[key];
  }
  f.db.exec('BEGIN');
  try { assert.equal(await build(sample()),null); } finally { f.db.exec('ROLLBACK'); }
  assert.deepEqual([f.calls.length,f.receipts.entries().length,f.usage.entries().length,f.cache.entries().length],[0,0,0,0]);
});

const enable = f => { f.sourceEnv.DSH_BOSS_DAILY_BRIEF_AI = '1'; };
const dailyKey = JSON.stringify([tenantKey,day]);
test('四位老板并发及重启共用一版，真实全局准入和结算一次，模型在事务外且只见公共投影', async t => {
  const f = fixture(t);
  enable(f);
  const key = JSON.stringify([tenantKey,'P-private']);
  f.personal.set(key,{ day, used:120 });
  const build = f.create();
  const results = await Promise.all([1,2,3,4].map(i => {
    const b = sample();
    b.meta.bossPersonId += i;
    b.bossDirectives.overdueItems[0].title += i;
    return build(b);
  }));
  assert.deepEqual(results,Array(4).fill(comment));
  assert.equal(await f.create()(sample()),comment);
  assert.equal(f.calls.length,1);
  const [call] = f.calls;
  assert.equal(call.inTransaction,false);
  assert.ok(call.signal instanceof AbortSignal);
  const json = JSON.stringify(briefAi.sanitizePublicBriefInput(sample()));
  assert.equal(call.messages.at(-1).content,json);
  assert.doesNotMatch(JSON.stringify(call.messages),/private|销售甲|客户甲|敏感|回执|13800138000|bySales|bossPersonId/);
  const hash = createHash('sha256').update(json).digest('hex');
  assert.deepEqual(f.cache.entries().map(([id]) => id),[JSON.stringify([tenantKey,day,'ALL',hash])]);
  assert.equal(f.usage.get(dailyKey).used,1);
  assert.deepEqual(f.personal.entries(),[[key,{day,used:120}]]);
  const receipts = f.receipts.entries().map(([,r]) => r);
  assert.equal(receipts.length,1);
  const [r] = receipts;
  assert.deepEqual([r.provider,r.state,r.attempts,r.usage.total_tokens],['boss-daily-brief-ai','success',1,42]);
});

function version(i, tenant = tenantKey, date = day) {
  const b = sample();
  b.meta.tenantKey = tenant;
  b.meta.businessDate = b.cohortSection.batchDate = date;
  b.currentStock.customerPool.activePool = i;
  return b;
}

test('拒绝越界指标、未知覆盖、重复键及模型自填内容，统一 parse_rejected 且不熔断', async t => {
  let content;
  const f = fixture(t,{ turn:() => ({ content }) });
  enable(f);
  f.sourceEnv.DSH_BOSS_DAILY_BRIEF_AI_DAILY_LIMIT = '50';
  const build = f.create();
  const invalid = [comment,'{}',selection(),selection(chooseNew,chooseNew),
    selection(chooseNew,pick('periodFlow.effectiveComm'),pick('periodFlow.dealsConfirmed')),
    selection(pick('periodFlow.appointments')),selection(pick('bossDirectives.stock.overdue')),
    selection(pick('unknown')),selection({ ...chooseNew,direction:'小明' }),
    selection({ ...chooseNew,suggestionType:'constructor' }),selection({ ...chooseNew,value:12 }),
    selection({ ...chooseNew,direction:['verify'] }),JSON.stringify({ items:[chooseNew],text:'提醒' }),
    selection(chooseNew).replace('"items":','"items":[],"items":'),
    selection(pick('currentStock.workItems.scheduledPlans.overduePlans'))];
  for (const coverage of ['unavailable','disabled']) {
    const b = version(invalid.length);
    b.periodFlow.coverage.acquisitions = coverage;
    content = selection(chooseNew);
    assert.equal(await build(b),null);
  }
  for (const [index,bad] of invalid.entries()) {
    content = bad;
    assert.equal(await build(version(index)),null,bad);
  }
  const receipts = f.receipts.entries().map(([,row]) => row);
  assert.equal(receipts.length,invalid.length+2);
  for (const row of receipts) assert.equal(row.failureKind,'parse_rejected');
  assert.equal(f.ai.isPaused(),false);
  content = choice;
  assert.equal(await build(sample()),comment);
  assert.match(f.calls.at(-1).messages[0].content,/仅输出严格 JSON/);
});

test('注册表覆盖所有公共数值，每项可独立渲染、复核，真实零值不受其他未知项影响', async t => {
  let content;
  const f = fixture(t,{ turn:() => ({ content }) });
  enable(f);
  f.sourceEnv.DSH_BOSS_DAILY_BRIEF_AI_DAILY_LIMIT = '60';
  const build = f.create();
  const data = sample();
  const work = data.currentStock.workItems;
  for (const group of ['materialPending','ownershipAndIntake','complianceAndRisk']) work[group] = {};
  const input = briefAi.sanitizePublicBriefInput(data);
  const ids = [];
  function populate(obj,path = '') {
    for (const [key,value] of Object.entries(obj)) {
      const id = path ? path+'.'+key : key;
      if (key === 'coverage') { for (const source of Object.keys(value)) value[source] = 'ok'; }
      else if (value && typeof value === 'object') populate(value,id);
      else if (value === null || typeof value === 'number') {
        ids.push(id);
        obj[key] = key.endsWith('Rate') ? 0.125 : key === 'saleAmount' ? 19.99 : 0;
      }
    }
  }
  populate(input);
  assert.deepEqual(briefAi.BRIEF_AI_METRICS.map(m => m.id).sort(),ids.sort());
  for (const [i,m] of briefAi.BRIEF_AI_METRICS.entries()) {
    input.periodFlow.newCustomers = i;
    content = selection(pick(m.id,{ direction:'highlight',suggestionType:'progress' }));
    const result = await build({ ...input,meta:data.meta });
    const expected = day+'，重点留意'+m.name+m.format(m.read(input))+m.unit+'，建议核实后续进展。';
    assert.equal(result,expected,m.id);
    assert.equal(briefAi.verifyPublicBriefComment(result,input),result);
  }
});

test('独立额度按租户和业务日隔离，已缓存版本不扣费，限额零与非法配置分别处理', async t => {
  const f = fixture(t);
  enable(f);
  const build = f.create();
  const limit = n => { f.sourceEnv.DSH_BOSS_DAILY_BRIEF_AI_DAILY_LIMIT = n; };
  limit('0');
  assert.equal(await build(version(1)),null);
  assert.equal(f.calls.length,0);
  limit('1');
  assert.equal(await build(version(1)),comment);
  assert.equal(await build(version(2)),null);
  assert.equal(await build(version(1)),comment);
  assert.equal(await build(version(1,'other')),comment);
  assert.equal(await build(version(1,tenantKey,'2026-12-30')),comment.replaceAll(day,'2026-12-30'));
  assert.equal(f.calls.length,3);
  limit(undefined);
  for (let i=2;i<=10;i++) assert.equal(await build(version(i)),comment);
  for (const invalid of [undefined,'-1','10.5',' ', '11e1','0x20','oops','9007199254740992']) {
    limit(invalid);
    assert.equal(await build(version(11)),null);
  }
  assert.equal(f.usage.get(dailyKey).used,10);
  assert.equal(f.ai.view().daily.used,12);
  assert.deepEqual(f.personal.entries(),[]);
});

test('缓存按业务日清理过期和超量旧版本，重新核验命中的内容', async t => {
  const f = fixture(t);
  enable(f);
  const seed = (date,i) => f.cache.set(JSON.stringify([tenantKey,date,'ALL',String(i)]),{ businessDate:date, comment });
  f.storage.transaction(() => {
    seed('2026-12-14',1);
    for (let i=0;i<256;i++) seed('2026-12-28',i);
  });
  const build = f.create();
  assert.equal(await build(sample()),comment);
  const entries = f.cache.entries();
  assert.equal(entries.length,256);
  assert.ok(entries.every(([,item]) => item.businessDate > '2026-12-14'));
  const [key,saved] = entries.find(([,item]) => item.businessDate === day);
  f.cache.set(key,{ ...saved, comment:'建议进一步核对暂无依据的新客。' });
  assert.equal(await build(sample()),null);
  f.cache.set(key,{ businessDate:day, comment });
  assert.equal(await build(sample()),null);
  f.cache.set(key,{ businessDate:day, comment:'新增好友999户，请核实来源。' });
  assert.equal(await build(sample()),null);
  assert.equal(f.calls.length,1);
});

const advice = '2026-12-29，请核实成交0单，建议核对相关记录。';
const adviceChoice = selection(pick('periodFlow.dealsConfirmed'));
const heading = 'AI 公共经营短评（仅供参考）';
function delivery(t, options = {}) {
  const f = fixture(t,options);
  const { storage, sourceEnv, sandbox, db } = f;
  enable(f);
  const office = { employeeRoles:{}, salesGovernance:{ tenantKey } };
  const accounts = createSalesAccounts({ storage, office, now, tenantKey:() => tenantKey });
  const ids = [];
  for (let i=0;i<(options.bosses ?? 1);i++) {
    const userId = 'boss'+i;
    const { id } = accounts.directory.login({ tenantKey, appId:'sender', openId:'ou_'+userId, userId, name:'私密'+i },
      null,{ unassigned:true });
    office.employeeRoles[id] = { sales:'sales', boss:'boss' };
    ids.push(id);
  }
  sourceEnv.DSH_BOSS_DAILY_BRIEF_PUSH = '1';
  sourceEnv.DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES = ids.join(',');
  sourceEnv.DSH_BOSS_DIRECTIVES = '1';
  sourceEnv.DSH_BOSS_DIRECTIVES_EMPLOYEES = ids.join(',');
  const sent = [];
  const deps = { storage, sourceEnv, sandbox, accounts, now, explicitBoss:id => office.employeeRoles[id]?.boss === 'boss',
    companyIdentity:() => ({ tenantKey }), enabled:() => true,
    feishu:{ configured:() => true, appId:() => 'sender', tenantKey:() => tenantKey,
      application:() => ({ async authorized(path,{ payload, preSend }) {
        preSend();
        sent.push({ ...payload, inTransaction:db.isTransaction });
        return { data:{ message_id:'om_ok' } };
      } }) } };
  const brief = buildOnlineBossDailyBrief({ ...deps, personId:ids[0], at:now() });
  const tick = (buildAiComment = f.create({ timeoutMs:options.timeoutMs })) =>
    createBossDailyBriefDelivery({ ...deps, buildAiComment }).tick();
  const rows = () => db.prepare('SELECT * FROM boss_daily_brief_deliveries').all();
  return { ...f, brief, sent, rows, tick };
}

test('无点评时保留原文与五个卡片段落，有点评时只在末尾追加一个 markdown', t => {
  const { brief } = delivery(t);
  const card = buildBossDailyBriefCard(brief);
  const text = formatBossDailyBriefText(brief);
  assert.equal(card.body.elements.length,5);
  for (const options of [{},{ aiComment:null },{ aiComment:'' }]) {
    assert.equal(JSON.stringify(buildBossDailyBriefCard(brief,options)),JSON.stringify(card));
    assert.equal(formatBossDailyBriefText(brief,options),text);
  }
  const commented = buildBossDailyBriefCard(brief,{ aiComment:advice });
  assert.deepEqual(commented.body.elements.pop(),{ tag:'markdown', content:'**'+heading+'**\n'+advice });
  assert.deepEqual(commented,card);
  assert.equal(formatBossDailyBriefText(brief,{ aiComment:advice }),text+'\n\n'+heading+'\n'+advice);
});

test('22:05 四封私聊复用一次，点评先于 payload_hash，发卡前复验，卡片哈希覆盖短评', async t => {
  const f = delivery(t,{ bosses:4, turn:() => ({ content:adviceChoice }) });
  const build = f.create();
  const order = [];
  await f.tick(async (brief,opts) => {
    const job = f.rows().find(r => r.delivery_status === 'sending');
    order.push([f.db.isTransaction,job.payload_hash,JSON.stringify(brief).includes('私密')]);
    return build(brief,opts);
  });
  assert.deepEqual(order,Array(4).fill([false,null,false]));
  assert.equal(f.calls.length,1);
  assert.equal(f.sent.length,4);
  assert.equal(f.usage.get(dailyKey).used,1);
  for (const { content,uuid,inTransaction } of f.sent) {
    assert.equal(inTransaction,false);
    const card = JSON.parse(content);
    assert.equal(card.schema,'2.0');
    assert.ok(card.body.elements.every(el => el.tag === 'markdown'));
    assert.equal(card.body.elements.at(-1).content,'**'+heading+'**\n'+advice);
    const row = f.rows().find(r => r.send_uuid === uuid);
    assert.deepEqual([row.delivery_status,row.payload_hash],['sent',createHash('sha256').update(content).digest('hex')]);
  }
});

test('等待点评期间撤下推送名单，原有 preSend 仍能阻断', async t => {
  const f = delivery(t);
  await f.tick(() => {
    f.sourceEnv.DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES = '';
    return advice;
  });
  assert.equal(f.sent.length,0);
  assert.equal(f.rows()[0].delivery_status,'blocked');
});

function assertDeterministic(f) {
  assert.equal(f.sent.length,1);
  const [{ content,inTransaction }] = f.sent;
  assert.equal(inTransaction,false);
  assert.equal(content,JSON.stringify(buildBossDailyBriefCard(f.brief)));
  const [row] = f.rows();
  assert.deepEqual([row.delivery_status,row.attempts,row.payload_hash],
    ['sent',1,createHash('sha256').update(content).digest('hex')]);
  assert.deepEqual(f.personal.entries(),[]);
}

for (const [label,turn] of [
  ['模型 5xx',() => { throw Object.assign(new Error(),{ status:503 }); }],
  ['模型结构异常',() => ({ content:{} })],
  ['伪造数字',() => ({ content:'新增好友999户，建议核对进线情况。' })],
  ['未知报零',() => ({ content:'新增好友0户，建议核对进线情况。' })],
  ['非正常结束',() => ({ choices:[{ finish_reason:'length', message:{ content:adviceChoice } }] })],
]) {
  test(label+'仅省略点评，同版不重试，失败回执仅一次', async t => {
    const f = delivery(t,{ turn });
    await f.tick();
    assertDeterministic(f);
    assert.equal(await f.create()(f.brief),null);
    assert.equal(f.calls.length,1);
    assert.equal(f.usage.get(dailyKey).used,1);
    assert.deepEqual(f.receipts.entries().map(([,r]) => [r.state,r.attempts]),[['failed',1]]);
    assert.equal(f.cache.entries()[0][1].comment,null);
  });
}

test('连续五次服务失败触发真实全局熔断，第六个版本不扣额度且仍送确定性卡片', async t => {
  const f = delivery(t,{ turn:() => { throw Object.assign(new Error(),{ status:502 }); } });
  const build = f.create();
  for (let i=0;i<5;i++) assert.equal(await build(version(i)),null);
  assert.equal(f.ai.isPaused(),true);
  await f.tick();
  assertDeterministic(f);
  assert.equal(f.calls.length,5);
  assert.equal(f.usage.get(dailyKey).used,5);
});

for (const code of ['MODEL_PAUSED','MODEL_LIMIT']) {
  test(code+' 准入拒绝不留占位和用量，确定性投递不受影响', async t => {
    const f = delivery(t);
    const admit = t.mock.method(f.ai,'admit',() => { throw Object.assign(new Error(),{ code }); });
    await f.tick();
    assertDeterministic(f);
    assert.equal(admit.mock.callCount(),1);
    assert.deepEqual([f.calls.length,f.usage.entries().length,f.cache.entries().length,f.receipts.entries().length],[0,0,0,0]);
  });
}

test('10 秒上限可缩短，忽略信号的模型超时后不阻断发卡，迟到成功不能写回或重复结算', async t => {
  const late = Promise.withResolvers();
  const f = delivery(t,{ timeoutMs:20, turn:() => late.promise });
  const keepAlive = setTimeout(() => {},2000);
  t.after(() => clearTimeout(keepAlive));
  const timeout = t.mock.method(AbortSignal,'timeout');
  const settle = t.mock.method(f.ai,'settle');
  await f.tick();
  assertDeterministic(f);
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments[0]),[10_000,20]);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].signal.aborted,true);
  assert.equal(f.calls[0].signal.reason.name,'TimeoutError');
  late.resolve({ content:adviceChoice });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await f.create()(f.brief),null);
  assert.equal(f.calls.length,1);
  assert.equal(settle.mock.callCount(),1);
  assert.equal(f.receipts.entries()[0][1].failureKind,'timeout');
  assert.equal(f.cache.entries()[0][1].comment,null);
});

for (const [label,hook] of [
  ['钩子抛错',() => { throw new Error(); }],
  ['钩子返回注入文本',() => '**提醒**'+advice],
  ['钩子篡改输入',b => { b.periodFlow.newCustomers = 999; return '新增好友999户，建议核实。'; }],
]) test(label+'仍发原卡', async t => {
  const f = delivery(t);
  await f.tick(hook);
  assertDeterministic(f);
});

test('未知指标不能改用中文断言为零，拒绝人名、中文数字和区间混充日期', () => {
  const payload = briefAi.sanitizePublicBriefInput(sample());
  for (const phrase of ['没有预约','今日无新增','暂无成交','预约数为无','未产生预约','没有任何成交',
    '新增为十二','新增12-29户','高明负责','请小白核对','由顾晓跟进','请付强处理']) {
    assert.equal(briefAi.verifyPublicBriefComment(phrase+'，建议核实进度。',payload),null,phrase);
  }
  assert.equal(briefAi.verifyPublicBriefComment('建议进一步核对暂无依据的新客。',payload),'建议进一步核对暂无依据的新客。');
});

test('公共额度耗尽时不准入，发出完整确定性简报', async t => {
  const f = delivery(t);
  f.sourceEnv.DSH_BOSS_DAILY_BRIEF_AI_DAILY_LIMIT = '0';
  await f.tick();
  assertDeterministic(f);
  assert.deepEqual([f.calls.length,f.receipts.entries().length,f.usage.entries().length],[0,0,0]);
});

test('适配器直接请求一次，默认模型超时上限十秒，HTTP 503 不重试或重复扣费', async t => {
  const f = delivery(t);
  const timeout = t.mock.method(AbortSignal,'timeout');
  const requests = [];
  const build = f.create({ generateBrainTurn:undefined, fetchImpl:async (_,init) => {
    requests.push({ body:JSON.parse(init.body), signal:init.signal, inTransaction:f.db.isTransaction });
    return new Response(null,{ status:503 });
  } });
  await f.tick(build);
  assertDeterministic(f);
  assert.equal(requests.length,1);
  const [{ body,signal,inTransaction }] = requests;
  assert.ok(signal instanceof AbortSignal);
  assert.equal(inTransaction,false);
  assert.deepEqual(JSON.parse(body.messages.at(-1).content),briefAi.sanitizePublicBriefInput(f.brief));
  assert.deepEqual(timeout.mock.calls.map(call => call.arguments[0]),[10_000,10_000]);
  assert.equal(f.ai.view().daily.used,1);
  assert.equal(f.receipts.entries()[0][1].status,503);
});

test('拒绝显式非公司范围，关闭或暂停时也不读出已有短评', async t => {
  const f = fixture(t);
  enable(f);
  const build = f.create();
  assert.equal(await build({ ...sample(), scopeLevel:'TEAM' }),null);
  assert.equal(f.calls.length,0);
  assert.equal(await build(sample()),comment);
  f.sourceEnv.DSH_BOSS_DAILY_BRIEF_AI = '0';
  assert.equal(await build(sample()),null);
  enable(f);
  f.sourceEnv.DSH_SALES_PAUSE_AI = '1';
  assert.equal(await build(sample()),null);
  assert.equal(f.calls.length,1);
});
