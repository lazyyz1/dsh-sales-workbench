import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const coach = '/sales/m-api/sidebar/coach', general = '/sales/m-api/coach/general';
const frame = content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n';
const answer = '学费3980元。';
const customerRows = [{ section:'diagnosis' }, { delta:'先核实需求。' }, { section:'approach' }, { delta:'问问人数。' },
  { drafts:['准备几人上课？','希望解决什么问题？'].map(text => ({ text, refs:[] })) }];
function setup(t, gate) {
  const prompts = [];
  const f = fixture(t, { env: { DEEPSEEK_API_KEY:'fixture' }, screenshotFetch: async (_, init) => {
    const context = JSON.parse(JSON.parse(init.body).messages[1].content);
    prompts.push(context);
    await gate?.promise;
    const result = context.mode === 'general' ? JSON.stringify({ text:answer, refs:[] })
      : customerRows.map(row => JSON.stringify(row)).join('\n');
    return new Response(frame(result.slice(0,12)) + frame(result.slice(12)) + 'data: [DONE]\n\n');
  } });
  function lead(key, owner = f.seller) {
    const id = weComCustomerId(f.corp, key);
    f.customer(id, owner, { wecom:{ corpId:f.corp, externalId:key, memberId:owner.name } });
    return id;
  }
  const customerId = lead('first');
  const tokenFor = userId => f.sessions.issue(f.seller.id, { sessionKind:'sales_wecom', corpId:f.corp, userId }).token;
  const token = tokenFor(f.seller.name);
  const post = (path, body, bearer = token) => f.core.routes.get(path)(new Request('https://offline.example' + path,
    { method:'POST', headers:{ authorization:'Bearer ' + bearer, 'content-type':'application/json' }, body:JSON.stringify(body) }));
  const used = () => f.storage.doc('mobile-ai-daily-usage').entries().reduce((n,[,count]) => n+count,0);
  return { ...f, lead, customerId, prompts, post, tokenFor, used };
}
async function events(response) {
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return text.trim().split('\n\n').map(block => {
    const [name, data] = block.split('\n');
    return [name.slice(7), JSON.parse(data.slice(6))];
  });
}
async function denied(response, status, code) {
  assert.equal(response.status, status);
  if (code) assert.equal((await response.json()).code, code);
}

test('客户多轮保持事件顺序，同键并发冲突，完成重放不扣费，切客和换绑不串话', async t => {
  const gate = Promise.withResolvers(), f = setup(t, gate);
  const body = { customerId:f.customerId, question:'问课程', requestId:'req1', generation:3 };
  const first = await f.post(coach, body);
  assert.equal(first.status, 200);
  await denied(await f.post(coach, body),409,'COACH_REQUEST_IN_PROGRESS');
  gate.resolve();
  const output = await events(first);
  assert.deepEqual(output.map(([name]) => name), ['meta','section','delta','section','delta','drafts','done']);
  const { conversationId, contextVersion, requestId, generation } = output[0][1];
  assert.ok(conversationId && contextVersion);
  assert.deepEqual([requestId,generation],['req1',3]);
  assert.deepEqual(await events(await f.post(coach,body)), output);
  assert.equal(f.used(),1);
  await denied(await f.post(coach,{ ...body, question:'改内容' }),409,'IDEMPOTENCY_KEY_REUSED');
  const next = { ...body, conversationId, requestId:'req2', question:'再说说' };
  const cross = await f.post(coach, { ...next, customerId:f.lead('second') });
  assert.ok([400,403,404,409].includes(cross.status));
  assert.doesNotMatch(await cross.text(), /问课程|核实需求/);
  f.directory.bind(f.seller.id, { corpId:f.corp, userId:'other', name:'另一号' });
  assert.ok(!(await f.post(coach, next, f.tokenFor('other'))).ok);
  await events(await f.post(coach,next));
  assert.equal(f.prompts.length, 2);
  assert.match(JSON.stringify(f.prompts[1]), /问课程/);
  f.storage.updateCustomer(f.customerId, lead => ({ ...lead, crmV2:{ ...lead.crmV2, contactRestricted:true } }), { crmV2Written:true });
  await denied(await f.post(coach,body),409,'CONTACT_RESTRICTED');
  assert.equal(f.used(),2);
});

test('通用问答只接收通用字段，引用核价后发出增量及答案，追问不带客户上下文', async t => {
  const f = setup(t);
  const body = { question:'培训费用', requestId:'general-1' };
  for (const key of ['customerId','batchIds','contextBatchIds','recordingId','pastedText','generation','extra']) {
    await denied(await f.post(general, { ...body,[key]:null }),400,'INVALID_ARGUMENT');
  }
  await denied(await f.post(general, { question:'abc' }),400,'INVALID_ARGUMENT');
  await denied(await f.post(general, { ...body, question:'汉'.repeat(22000) }),413,'BODY_TOO_LARGE');
  const output = await events(await f.post(general,body));
  assert.deepEqual(output.map(([name])=>name),['meta','delta','answer','done']);
  const { mode,conversationId,contextVersion,requestId } = output[0][1];
  assert.equal(mode, 'general');
  assert.ok(conversationId && contextVersion);
  assert.equal(requestId,body.requestId);
  assert.equal(output[1][1].text, '学费［待核价］。');
  assert.equal(output[2][1].text, output[1][1].text);
  assert.equal(output[2][1].priceVerification.priceUnverified,true);
  assert.doesNotMatch(JSON.stringify(output),/3980|customerId|drafts/);
  assert.deepEqual(await events(await f.post(general,body)),output);
  assert.equal(f.used(),1);
  await events(await f.post(general,{ question:'换个例子', requestId:'general-2', conversationId }));
  assert.match(JSON.stringify(f.prompts[1]),/培训费用/);
  assert.doesNotMatch(JSON.stringify(f.prompts),/customer|pastedText|screenshots|drafts|3980/);
  await denied(await f.post(coach,{ customerId:f.customerId,conversationId,requestId:'customer' }),400);
  assert.equal(f.used(),2);
});

test('真实未绑企微电脑销售只可用本人客户军师，不能复用截图或使用企微通用入口', async t => {
  const f = setup(t);
  const login = { tenantKey:'tenant', appId:'app', openId:'ou_pc', name:'pc', userId:'pc' };
  const person = f.directory.login(login);
  f.write(db => db.prepare('INSERT INTO people_access VALUES (?,?,?)').run(person.id, '["sales_rep"]','[]'));
  const cookie = f.accounts.loginCompanyFeishu(login,login).headers.get('set-cookie').split(';')[0];
  const session = f.accounts.teamSession(cookie,login.appId,login.tenantKey);
  const { token,sessionKind } = f.core.mobileLogin.issuePcSession(session,cookie.split('=')[1]);
  assert.equal(sessionKind,'sales_pc');
  const customerId = f.lead('pcCustomer', person);
  await events(await f.post(coach,{ customerId },token));
  await denied(await f.post(coach,{ customerId,contextBatchIds:['a'] },token),409,'BATCH_NOT_CONFIRMED');
  await denied(await f.post(general,{ question:'业务',requestId:'pc' },token),403);
  await denied(await f.post(coach,{ customerId:f.customerId },token),403,'READ_ONLY');
  assert.equal(f.used(),1);
});

test('上下文和新批次按证据编号合并，任一批撤销先拒绝重放，后续追问丢弃旧上下文', async t => {
  const f = setup(t);
  const db = f.storage.open(), store = createEvidenceStore(db, { now:f.now });
  const bindingId = f.sessions.verify(f.tokenFor(f.seller.name)).session.bindingId;
  const scope = { tenantKey:'tenant', corpId:f.corp, customerId:f.customerId };
  store.appendMessages(['甲消息','乙消息','丙消息'].map((content,i) =>
    ({ ...scope, id:String(i), content, source:'screenshot_vlm', direction:'incoming', batchId: i === 2 ? 'b' : 'a' })));
  const insert = db.prepare(`INSERT INTO confirmed_screenshot_batches
    (batch_id,tenant_id,corp_id,customer_id,evidence_ids_json,committed_at,person_id,binding_id) VALUES (?,?,?,?,?,?,?,?)`);
  for (const [id,ids] of [['a',['0','1']],['b',['1','2']]]) {
    insert.run(id,'tenant',f.corp,f.customerId,JSON.stringify(ids),f.now(),f.seller.id,String(bindingId));
  }
  const body = { customerId:f.customerId, batchIds:['a'], contextBatchIds:['a','b'], requestId:'shot', question:'之前的问题' };
  const output = await events(await f.post(coach,body));
  const { conversationId } = output[0][1];
  assert.equal(f.prompts[0].screenshots.join('\n'), '客户：甲消息\n客户：乙消息\n客户：丙消息');
  store.revokeBatch({ ...scope, batchId:'a' });
  await denied(await f.post(coach,body),409,'BATCH_NOT_CONFIRMED');
  await denied(await f.post(coach,{ ...body,requestId:'retry' }),409,'BATCH_NOT_CONFIRMED');
  assert.equal(f.used(),1);
  const next = await events(await f.post(coach, { customerId:f.customerId, conversationId, requestId:'next',question:'现在呢' }));
  assert.ok(next[0][1].invalidatedReason);
  assert.notEqual(next[0][1].contextVersion,output[0][1].contextVersion);
  assert.doesNotMatch(JSON.stringify(f.prompts[1]),/之前的问题|甲消息/);
});

test('录音转写版本变化使已完成回执和旧会话失效，下一轮重新读材料', async t => {
  const f = setup(t), customerId = f.customerId;
  const call = { id:'call', customerId, tenant:'tenant', occurredAt:'2026-12-10T00:00:00Z',
    state:'ready', transcriptVersion:1, transcript:{ text:'第一版转写', segments:[] } };
  f.write(db => db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)')
    .run(call.id, customerId, call.tenant, 'fixture', call.occurredAt, JSON.stringify(call)));
  const input = { customerId, requestId:'before', question:'上次讲的内容' };
  const first = await events(await f.post(coach,input));
  const { conversationId, contextVersion } = first[0][1];
  f.write(db => db.prepare('UPDATE phone_recordings SET body=? WHERE recording_id=?').run(
    JSON.stringify({ ...call, transcriptVersion:2, transcript:{ text:'修订的转写',segments:[] } }), call.id));
  await denied(await f.post(coach,input),409,'VERSION_CONFLICT');
  const next = await events(await f.post(coach,{ customerId,conversationId,requestId:'after',question:'有变化吗' }));
  assert.notEqual(next[0][1].contextVersion,contextVersion);
  assert.ok(next[0][1].invalidatedReason);
  assert.match(JSON.stringify(f.prompts[1]), /修订的转写/);
  assert.doesNotMatch(JSON.stringify(f.prompts[1]), /第一版转写|上次讲的内容/);
  assert.equal(f.used(),2);
});

test('通用流等待模型期间退出登录，只有终止错误且不交付答案', async t => {
  const gate = Promise.withResolvers(), f = setup(t,gate);
  const bearer = f.tokenFor(f.seller.name);
  const response = await f.post(general,{ question:'费用如何核实',requestId:'logout' },bearer);
  f.sessions.revoke(bearer);
  gate.resolve();
  const output = await events(response);
  assert.deepEqual(output.map(([name])=>name), ['meta','error']);
  assert.equal(output[1][1].code,'MOBILE_LOGOUT');
});
