import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { callMatch, fileCallDate, positionRows, finishDraftCalls } from '../mobile-client/src/call-timeline.js';
import { screenshotCall } from '../sales-inbox/customer-media.mjs';
import { decorateCalls } from '../sales-inbox/modules/merge/call-positions.mjs';
import { autoScreenshotsEnabled, parseEmployeeAllowlist } from '../sales-inbox/modules/merge/auto-filing-policy.mjs';
import { coachSequence } from '../sales-inbox/call-context.mjs';
import { communicationSourcesByDate } from '../sales-inbox/customer-evidence.mjs';
import { screenshotDaily, screenshotGrouped } from '../scripts/report-screenshot-vlm.mjs';
import { screenshotMedia } from '../sales-inbox/modules/evidence-guard/screenshot-media.mjs';
import { AutomaticReviewRequired, createScreenshotService } from '../sales-inbox/modules/evidence-guard/screenshots.mjs';
import { createEvidenceStore, readChatMessages } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

const path = id => 'customers/' + id + '/screenshots';
const compact = (m, title = '客户') => Response.json({ choices: [{ message: { content: JSON.stringify({ t: title, m }) } }] });
const png = byte => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from([byte])]);
const split = (bytes, index = 0) => bytes.map((byte, i) => [['segment', index, i, bytes.length, 1800 * i, 2000].join('.'), byte]);
function readByte(body) {
  const { content } = JSON.parse(body).messages[0];
  assert.equal(content.length, 2);
  assert.match(content[0].text, /"m":\[\["i"/);
  return Buffer.from(content[1].image_url.url.split(',')[1], 'base64').at(-1);
}
const success = (messages = [{ direction: 'incoming', content: '测试内容', imageIndex: 0 }]) =>
  Response.json({ choices: [{ message: { content: JSON.stringify({ chatPartnerTitle: '客户', messages }) } }] });
const dir = (f, id) => join(f.folder, 'sales-screenshots', 'screenshot-' + id);
const job = (f, id) => f.storage.read(db => db.prepare('SELECT * FROM screenshot_jobs WHERE batch_id=?').get(id));
const drafts = f => f.storage.read(db => db.prepare('SELECT * FROM pending_screenshot_batches').all());
const receipts = f => f.storage.doc('model-task-receipts').entries().map(([, value]) => value).filter(row => row.screenshot);
async function until(condition) {
  const end = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() >= end) assert.fail('等待后台任务超时 ' + condition);
    await delay(10);
  }
}

function setup(t, screenshotFetch, { env, modelQuota, transcribe, archive, ...screenshotConfig } = {}) {
  const f = fixture(t, { env, screenshotFetch, screenshotConfig, modelQuota, transcribe, ...archive });
  f.lead = (key, owner = f.seller, extra) => {
    const id = weComCustomerId(f.corp, key);
    f.customer(id, owner, { name: '客户', wecom: { externalId: key, corpId: f.corp, memberId: owner.name }, ...extra });
    return id;
  };
  f.upload = async (id, { who = f.seller, signal, files = [1], force = false, segments = [], query = '?async=1', status = 202 } = {}) => {
    const { token } = f.sessions.issue(who.id, { sessionKind: 'sales_wecom', corpId: f.corp, userId: who.name });
    const url = new URL('/sales/m-api/' + path(id) + query, 'https://offline.example');
    const form = new FormData();
    if (force) form.append('forceRecognize','1');
    for (const [name, byte] of segments) form.append(name, new Blob([png(byte)]), 'part.png');
    for (const byte of files) form.append('images', new Blob([png(byte)]), 'test.png');
    const res = await f.core.routes.get(routeFor(url.pathname).path)(new Request(url, {
      method: 'POST', headers: { authorization: 'Bearer ' + token }, body: form, signal,
    }));
    const result = await res.json();
    assert.equal(res.status, status, JSON.stringify(result));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return result;
  };
  return f;
}

test('P0.5-D 分段拼接后仍截断的消息仅向开启核对界面的电脑销售返回标记', async t => {
  const env = { DSH_SALES_MATERIAL_REVIEW_UI: '1' };
  const f = setup(t, () => compact([['i','开头不全','昨天 10:20','t'], ['o','正常'], ['i','末尾不全',null,'b']]), { env });
  const id = f.lead('cut'), pending = path(id) + '/pending';
  const identity = { userId:'seller', name:'seller', tenantKey:'tenant', appId:'app', openId:'ou_seller' };
  const cookie = f.accounts.loginCompanyFeishu(identity, identity).headers.get('set-cookie').split(';')[0];
  const origin = 'https://offline.example';
  const dispatch = request => f.core.routes.get(routeFor(new URL(request.url).pathname).path)(request);
  const exchange = new Request(origin + '/sales/team-api/pc-mobile-session', {
    method:'POST', body:'{}', headers:{cookie, origin, 'content-type':'application/json'} });
  const ticket = await (await dispatch(exchange)).json();
  assert.equal(ticket.materialReviewUi, true);
  await f.upload(id);
  await until(() => drafts(f).length === 1);
  const read = async () => (await (await dispatch(new Request(origin + '/sales/m-api/' + pending, {
    headers: { cookie, authorization:'Bearer ' + ticket.token } }))).json()).items[0].messages;
  assert.deepEqual((await read()).map(row => row.cut), [true, undefined, true]);
  assert.ok((await f.http(pending)).items[0].messages.every(row => !Object.hasOwn(row,'cut')));
  env.DSH_SALES_MATERIAL_REVIEW_UI = '0';
  assert.ok((await read()).every(row => !Object.hasOwn(row,'cut')));
});

test('上传回执关闭时仍校验 batchId，合法值只返回 items', async t => {
  const f = setup(t, success, { env: { DSH_SALES_UPLOAD_FEEDBACK: '0' } });
  const pending = path(f.lead('feedback-off')) + '/pending?batchId=';
  for (const value of ['', 'a.b', 'x'.repeat(129), 'a&batchId=b', 'a&extra=1']) {
    assert.equal((await f.http(pending + value, { status: 400 })).code, 'INVALID_ARGUMENT');
  }
  for (const value of ['A', 'aZ0-' + '_'.repeat(124)]) {
    assert.deepEqual(await f.http(pending + value), { items: [] });
  }
});

test('上传回执按实例开启，默认和非精确配置保持旧响应，待核对项原样返回', async t => {
  const enabled = setup(t, success, { env: { DSH_SALES_UPLOAD_FEEDBACK: '1' } });
  for (const config of [{}, { env: { DSH_SALES_UPLOAD_FEEDBACK: 'true' }, uploadFeedback: 1 }]) {
    const f = setup(t, () => success(), config);
    const id = f.lead('off');
    const { pendingBatchId } = await f.upload(id, { query: '', status: 200 });
    assert.deepEqual(Object.keys(await f.http('screenshot-jobs')), ['items']);
    const pending = path(id) + '/pending';
    const normal = await f.http(pending);
    assert.deepEqual(Object.keys(normal), ['items']);
    assert.equal(normal.items.length, 1);
    const queried = await f.http(pending + '?batchId=' + pendingBatchId);
    assert.deepEqual(Object.keys(queried), ['items']);
    // 每次读取签发新的原图链接。
    const withoutLinks = ({ originalUrls, ...item }) => item;
    assert.deepEqual(queried.items.map(withoutLinks), normal.items.map(withoutLinks));
    await f.http(path(id) + '/confirm', { body: { pendingBatchId } });
    assert.deepEqual(await f.http(pending + '?batchId=' + pendingBatchId), { items: [] });
  }
  assert.deepEqual(await enabled.http('screenshot-jobs'), { items: [], uploadFeedback: true });
  const pending = path(enabled.lead('on')) + '/pending';
  assert.deepEqual(await enabled.http(pending), { items: [] });
  assert.equal((await enabled.http(pending + '?batchId=unknown')).terminal.status, 'missing');
  for (const query of ['batchId=', 'batchId=a.b', 'batchId=' + 'x'.repeat(129), 'batchId=a&batchId=b', 'batchId=x&extra=1']) {
    assert.equal((await enabled.http(pending + '?' + query, { status: 400 })).code, 'INVALID_ARGUMENT');
  }
  await enabled.http('screenshot-jobs?batchId=x', { status: 400 });
});

test('上传回执复验手动确认、跨户和跨人、撤销、确认缺失及清理后的确认记录', async t => {
  const f = setup(t, () => success(), { uploadFeedback: true });
  const customerId = f.lead('manual');
  const { pendingBatchId } = await f.upload(customerId, { query: '', status: 200 });
  const query = (id = customerId, options) => f.http(path(id) + '/pending?batchId=' + pendingBatchId, options);
  const draft = await query();
  assert.equal(draft.items[0].status, 'pending_confirmation');
  assert.ok(!('terminal' in draft));
  const manual = await f.http(path(customerId) + '/confirm', { body: { pendingBatchId, includeAnchors: true } });
  const base = { pendingBatchId, customerId };
  const committedAt = new Date(f.now()).toISOString();
  assert.deepEqual(await query(), { items: [], terminal: { ...base, status: 'committed', filing: 'manual',
    insertedCount: 1, dedupedCount: 0, customerVersion: manual.customerVersion, committedAt } });
  for (const who of [f.seller, f.manager]) {
    const id = f.lead('other-' + who.name, who);
    assert.deepEqual(await query(id, { who }), { items: [], terminal: { pendingBatchId, customerId: id, status: 'missing' } });
  }
  await query(customerId, { who: f.manager, status: 403 });
  await query(customerId, { who: f.boss, status: 403 });
  f.storage.updateCustomer(customerId, row => ({ ...row, owner: { id: f.manager.id } }));
  assert.deepEqual(await query(customerId, { who: f.manager }), { items: [], terminal: { ...base, status: 'missing' } });
  await query(customerId, { status: 403 });
  f.storage.updateCustomer(customerId, row => ({ ...row, owner: { id: f.seller.id } }));
  const update = sql => f.write(db => db.prepare(sql + ' WHERE batch_id=?').run(pendingBatchId));
  update("UPDATE confirmed_screenshot_batches SET person_id='other'");
  assert.deepEqual((await query()).terminal, { ...base, status: 'revoked' });
  f.write(db => db.prepare('UPDATE confirmed_screenshot_batches SET person_id=? WHERE batch_id=?').run(f.seller.id, pendingBatchId));
  update('DELETE FROM pending_screenshot_batches');
  assert.deepEqual((await query()).terminal, { ...base, status: 'committed', filing: 'manual',
    insertedCount: 0, dedupedCount: 0, customerVersion: null, committedAt });
  update("UPDATE confirmed_screenshot_batches SET tenant_id='other'");
  assert.deepEqual((await query()).terminal, { ...base, status: 'missing' });
  update("UPDATE confirmed_screenshot_batches SET tenant_id='tenant', revoked_at=1");
  assert.deepEqual((await query()).terminal, { ...base, status: 'revoked' });
});

test('上传回执只在识别和失败项退出后返回，区分到期、放弃中及清理', async t => {
  const gate = Promise.withResolvers();
  const f = setup(t, () => gate.promise, { uploadFeedback: true });
  const id = f.lead('expire');
  const { pendingBatchId } = await f.upload(id);
  const query = () => f.http(path(id) + '/pending?batchId=' + pendingBatchId);
  assert.equal((await query()).items[0].status, 'recognizing');
  assert.ok(!('terminal' in await query()));
  gate.resolve(success());
  await until(() => drafts(f).length);
  f.advance(86_400_000);
  assert.equal((await query()).terminal.status, 'expired');
  f.write(db => db.prepare('UPDATE pending_screenshot_batches SET discarding_at=?, expires_at=? WHERE batch_id=?')
    .run(f.now(), f.now() + 1000, pendingBatchId));
  assert.equal((await query()).terminal.status, 'discarded');
  await f.http(path(id) + '/discard', { body: { pendingBatchId } });
  assert.ok(['discarded','missing'].includes((await query()).terminal.status));
  const failure = setup(t, () => compact([]), { uploadFeedback: true });
  const other = failure.lead('failed');
  const batch = await failure.upload(other);
  await until(() => job(failure, batch.pendingBatchId)?.state === 'failed');
  const failed = await failure.http(path(other) + '/pending?batchId=' + batch.pendingBatchId);
  assert.equal(failed.items[0].status, 'failed');
  assert.ok(!('terminal' in failed));
});

test('通话识别区分语音消息、未接听与接通，文件名时间和时长只作推荐', () => {
  for(const text of ['语音通话 对方未接听','已取消','语音通话 00:00','语音消息 16秒','方便语音通话吗？','电话 13800000000']) assert.equal(screenshotCall(text),null);
  assert.equal(screenshotCall('通话时长 09：16').seconds,556);
  assert.equal(screenshotCall('视频通话 01:02:03').seconds,3723);
  assert.equal(fileCallDate('陈校长_20261210_095400.m4a'),'2026-12-10T09:54');
  assert.equal(fileCallDate('陈校长_20260231_095400.m4a'),'');
  assert.ok(callMatch({at:'2026-12-10T02:00Z',seconds:60},3600,'2026-12-11T02:00Z').warn);
});

test('真实路由串联截图、后补 WAV、转写、军师顺序、档案来源、撤销及重复上传', async t => {
  const f = setup(t,async () => compact([['i','先聊一下课程'],['o','语音通话 00:01'],['i','那就按刚才说的办']]),
    {transcribe:async()=>({segments:[{startSec:0,endSec:1,speaker:'客户',text:'只预约演示，不是报名'}]})});
  const id=f.lead('timeline-audio'), base='customers/'+id;
  const lead=f.storage.getCustomer(id).body;
  const upload = async () => {
    const {pendingBatchId}=await f.upload(id,{force:true,query:'',status:200});
    return f.http(path(id)+'/confirm',{body:{pendingBatchId}});
  };
  assert.equal(f.core.followup.progressState(id),null);
  const first=await upload();
  assert.equal((await f.http(base)).customer.archive.progress,'pending');
  assert.equal(f.core.followup.checkInput(id).autoEligible,true);
  const archiveVersion=()=>f.core.followup.checkInput(id).inputVersion;
  const before=archiveVersion();
  const raw=()=>f.storage.read(db=>decorateCalls(db,'tenant',f.corp,id,readChatMessages(db,'tenant',f.corp,id)))
    .map(m=>({...m,from:m.direction==='incoming'?'客户':m.direction==='outgoing'?'我':'系统'}));
  const read=()=>f.core.recordings.rowsFor(lead,'tenant');
  const texts=()=>coachSequence(raw(),read()).messages.map(m=>m.text);
  assert.match(texts()[1],/原话未知/);
  const {token}=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name});
  const wav=Buffer.concat([Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000','hex'),Buffer.alloc(16000)]);
  const route='/sales/m-api/'+base+'/recordings';
  const {recording:{recordingId}}=await (await f.core.routes.get(routeFor(route).path)(new Request('https://offline.example'+route+'?extension=wav',
    {method:'POST',headers:{'content-type':'audio/wav',authorization:'Bearer '+token},body:wav}))).json();
  assert.equal(f.core.followup.source.files.get(id).submission.ref,recordingId);
  const request=(path,{json})=>f.http(path.slice(1),{body:json});
  await finishDraftCalls([{}, {content:'语音通话 00:01',callDraft:{input:{action:'link',recordingId}}}],first,{request,id});
  assert.match(texts()[1],/等待转写/);
  const linked=archiveVersion();
  assert.notEqual(before,linked);
  await f.core.recordings.tick();
  assert.match(texts()[1],/只预约演示/);
  assert.equal(f.core.followup.source.files.get(id).submission.revision,1);
  assert.equal(f.core.followup.source.files.entries().length,1);
  assert.notEqual(archiveVersion(),linked);
  const page=await f.http(base+'/evidence');
  const [slot]=page.positions;
  assert.equal(slot.status,'ready');
  assert.equal((await f.http('pending-calls')).items.length,0);
  const feed=positionRows([...page.messages.reverse(),{recording:page.recordings[0]}],page.positions);
  assert.deepEqual(feed.map(r=>r.content||r.slot?.status||r.recording.recordingId),['先聊一下课程','ready',recordingId,'那就按刚才说的办']);
  const sources=communicationSourcesByDate(lead,()=>1,raw,read).get(1);
  assert.deepEqual(sources.map(r=>r.text),['先聊一下课程','只预约演示，不是报名','那就按刚才说的办']);
  assert.equal(sources[1].recordingId,recordingId);
  assert.ok(f.storage.read(db=>db.prepare('SELECT generation FROM customer_dossier_jobs WHERE lead=?').get(id).generation)>=3);
  await upload();
  assert.equal((await f.http(base+'/evidence')).positions.length,1);
  await f.http(base+'/call-positions',{body:{action:'link',anchor:slot.anchor,channel:'手机通话',side:'after',recordingId,version:0},status:409});
  const revision=(await f.http(base+'/followups')).mediaRevision;
  const ready=archiveVersion();
  await f.http(base+'/call-positions',{body:{action:'unlink',id:slot.id,version:1,recordingId}});
  assert.match(texts()[1],/原话未知/);
  assert.equal(read().length,1);
  assert.notEqual(archiveVersion(),ready);
  assert.notEqual((await f.http(base+'/followups')).mediaRevision,revision);
  const otherId=f.lead('different-timeline');
  const second=await f.upload(otherId,{query:'',status:200});
  await f.http(path(otherId)+'/confirm',{body:{pendingBatchId:second.pendingBatchId,
    highRiskConfirmed:true,riskVersion:second.riskVersion,confirmationSchema:2,
    messages:second.messages.map(row=>({...row,sourceIndex:row.index}))}});
  const other=(await f.http('customers/'+otherId+'/evidence')).positions[0];
  await f.http('customers/'+otherId+'/call-positions',{body:{action:'link',id:other.id,version:0,recordingId},status:404});
  await f.http(base+'/call-positions',{body:{action:'later',anchor:other.anchor,side:'before',channel:'手机通话',version:0},status:404});
});

test('通话占位跟随确认行，支持手动插入、凭版本纠错和负责人待补列表', async t => {
  const f = setup(t,async () => compact([['i','方便吗'],['o','语音通话 08:32'],['i','按刚才说的办'],['o','语音通话 未接听']]));
  const id = f.lead('timeline');
  const base = 'customers/' + id;
  const {pendingBatchId} = await f.upload(id,{query:'',status:200});
  const receipt = await f.http(path(id)+'/confirm',{body:{pendingBatchId}});
  assert.equal(receipt.callAnchors.length,1);
  const {positions:[slot],messages} = await f.http(base+'/evidence');
  assert.equal(slot.seconds,512);
  assert.equal(slot.anchor,receipt.callAnchors[0].anchor);
  const edit = (body,status=200,who=f.seller) => f.http(base+'/call-positions',{body,status,who});
  assert.equal((await f.http('pending-calls')).items[0].id,slot.id);
  await edit({id:slot.id,version:0,action:'none'},403,f.manager);
  await edit({id:slot.id,version:0,action:'none'});
  await edit({id:slot.id,version:0,action:'later'},409);
  assert.equal((await f.http('pending-calls')).items.length,0);
  const manual = await edit({anchor:messages[0].id,side:'before',channel:'手机通话',action:'later',version:0});
  await edit({...manual,action:'move',anchor:messages[2].id,side:'after'});
  await edit({...manual,version:2,action:'note',note:'客户说要等股东确认'});
  await edit({...manual,version:3,action:'link',recordingId:'foreign'},404);
  await edit({...manual,version:3,action:'remove'});
  assert.equal((await f.http(base+'/evidence')).positions.length,1);
  assert.equal(f.storage.read(db=>db.prepare('SELECT count(*) n FROM call_position_history').get().n),5);
});

test('待核对原图随会话恢复，只能由上传绑定在有效期内读取完整图，确认后链接失效', async t => {
  const f = setup(t, async () => success());
  const id = f.lead('draft-preview');
  const receipt = await f.upload(id, { files:[1,1,3], segments:split([11,12,13]) });
  await until(() => drafts(f).length === 1);
  const login = (person=f.seller) => f.sessions.issue(person.id, {sessionKind:'sales_wecom',corpId:f.corp,userId:person.name}).token;
  const get = (url, token) => {
    const target = new URL(url,'https://offline.example');
    return f.core.routes.get(routeFor(target.pathname).path)(new Request(target,{headers:{authorization:'Bearer '+token}}));
  };
  const draft = async token => (await (await get('/sales/m-api/'+path(id)+'/pending',token)).json()).items[0];
  const first = login(), firstDraft = await draft(first);
  assert.equal(firstDraft.originalCount,3);
  assert.equal(firstDraft.progress.total,4);
  assert.equal(firstDraft.originalUrls.length,3);
  assert.equal(firstDraft.originalUrls[0], firstDraft.originalUrls[1]);
  assert.doesNotMatch(JSON.stringify(firstDraft.originalUrls),/sales-screenshots|segment-|\.png/);
  assert.equal('originalUrls' in (await f.http('screenshot-jobs')).items[0], false);
  const renewed = login(), restored = await draft(renewed);
  assert.equal((await get(firstDraft.originalUrls[0],renewed)).status,403);
  for (const [i,b] of [1,1,3].entries()) {
    const result = await get(restored.originalUrls[i],renewed);
    assert.equal(result.status,200);
    assert.match(result.headers.get('cache-control'),/no-store/);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()),png(b));
  }
  const url = restored.originalUrls[0];
  assert.equal((await get(url,login(f.manager))).status,403);
  f.advance(300001);
  assert.equal((await get(url,renewed)).status,403);
  const fresh = (await draft(renewed)).originalUrls[0];
  assert.equal((await get(fresh,renewed)).status,200);
  await f.http(path(id)+'/confirm',{body:{pendingBatchId:receipt.pendingBatchId}});
  assert.equal((await get(fresh,renewed)).status,404);
});

test('单张长图按一张显示，转交、放弃或过期后旧签名不再返回原图', async t => {
  for (const reason of ['handoff','discard','expired']) await t.test(reason,async t=>{
    const f=setup(t,async()=>success());
    const id=f.lead('single-'+reason);
    const data=await f.upload(id,{segments:split([21,22,23,24,25])});
    await until(()=>drafts(f).length===1);
    const {token}=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name});
    const get=async value=>{
      const url=new URL(value,'https://offline.example');
      return f.core.routes.get(routeFor(url.pathname).path)(new Request(url,{headers:{authorization:'Bearer '+token}}));
    };
    const item=(await (await get('/sales/m-api/'+path(id)+'/pending')).json()).items[0];
    assert.deepEqual([item.originalCount,item.originalUrls.length,item.progress.total],[1,1,5]);
    const original=item.originalUrls[0];
    if(reason==='discard') await f.http(path(id)+'/discard',{body:{pendingBatchId:data.pendingBatchId}});
    if(reason==='handoff') f.storage.updateCustomer(id,row=>({...row,owner:{id:f.manager.id,name:f.manager.name}}));
    if(reason==='expired') f.write(db=>db.prepare('UPDATE pending_screenshot_batches SET expires_at=?').run(f.now()-1));
    assert.ok([403,404].includes((await get(original)).status));
  });
});

test('旧版草稿跳过重复图后保留原编号，文件被替换时不发出错误的图', async t=>{
  const f=setup(t,async()=>success());
  const id=f.lead('legacy-sparse');
  const {pendingBatchId}=await f.upload(id,{files:[1,1,2]});
  await until(()=>drafts(f).length===1);
  f.write(db=>db.exec("UPDATE pending_screenshot_batches SET upload_json=json_remove(upload_json,'$.originalSlots')"));
  const {token}=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name});
  const get=value=>{
    const url=new URL(value,'https://offline.example');
    return f.core.routes.get(routeFor(url.pathname).path)(new Request(url,{headers:{authorization:'Bearer '+token}}));
  };
  const {items:[draft]}=await (await get('/sales/m-api/'+path(id)+'/pending')).json();
  assert.equal(draft.originalCount,3);
  assert.equal(draft.originalUrls[1],null);
  assert.deepEqual(Buffer.from(await (await get(draft.originalUrls[2])).arrayBuffer()),png(2));
  // 线上旧版没有 upload_json，只在消息里保存了上传序号和实际文件序号。
  f.write(db=>db.exec('UPDATE pending_screenshot_batches SET upload_json=NULL'));
  const previous=(await (await get('/sales/m-api/'+path(id)+'/pending')).json()).items[0];
  assert.equal(previous.originalCount,3);
  assert.equal(previous.originalUrls[1],null);
  assert.deepEqual(Buffer.from(await (await get(previous.originalUrls[2])).arrayBuffer()),png(2));
  writeFileSync(join(dir(f,pendingBatchId),'2.png'),png(3));
  assert.equal((await get(draft.originalUrls[2])).status,404);
});

test('截图等待模型时其他客户的通话可完成转写，迟到的截图仍需手动核对', async t=>{
  const gate=Promise.withResolvers();
  const f=setup(t,()=>gate.promise,{transcribe:async()=>({segments:[{startSec:0,endSec:1,speaker:'客户',text:'只来自电话'}]})});
  const shot=f.lead('shot-in-flight'),call=f.lead('call-other');
  const {pendingBatchId}=await f.upload(shot);
  try {
    await until(()=>job(f,pendingBatchId)?.state==='running');
    const {token}=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name});
    const wav=Buffer.concat([Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000','hex'), Buffer.alloc(16000)]);
    const route='/sales/m-api/customers/'+call+'/recordings';
    const res=await f.core.routes.get(routeFor(route).path)(new Request('https://offline.example'+route+'?extension=wav',
      {method:'POST',headers:{'content-type':'audio/wav',authorization:'Bearer '+token},body:wav}));
    assert.equal(res.status,202);
    const {recording:{recordingId}}=await res.json();
    await f.core.recordings.tick();
    const target='/followups/transcript?recordingId='+recordingId;
    assert.equal((await f.http('customers/'+call+target)).lines[0].text,'只来自电话');
    await f.http('customers/'+shot+target,{status:404});
    assert.equal(job(f,pendingBatchId).state,'running');
  } finally { gate.resolve(success()); }
  await until(()=>drafts(f).length===1);
  assert.equal((await f.http(path(shot)+'/pending')).items[0].status,'pending_confirmation');
  assert.deepEqual((await f.http('customers/'+shot+'/evidence')).messages,[]);
  assert.deepEqual((await f.http(path(call)+'/pending')).items,[]);
});

test('后台截图 202 与页面断开互不影响，换会话恢复原始行号和图序，确认后只入档一次', async t => {
  const gate = Promise.withResolvers();
  let modelSignal;
  const f = setup(t, async (_, { signal, body }) => {
    modelSignal = signal;
    const data = JSON.parse(body).messages[0].content[1].image_url.url.split(',')[1];
    await gate.promise;
    return success([Buffer.from(data, 'base64').at(-1) === 1
      ? { direction: 'incoming', content: '第一张', imageIndex: 0 }
      : { direction: 'outgoing', content: '第三张', imageIndex: 0 }]);
  });
  const id = f.lead('reload'), client = new AbortController();
  const result = await f.upload(id, { signal: client.signal, files: [1, 1, 2] });
  const { pendingBatchId } = result;
  assert.deepEqual(result.pendingBatchIds, [pendingBatchId]);
  assert.equal(result.items.length, 3);
  assert.partialDeepStrictEqual(result, { status: 'recognizing', pendingBatchId, phase: 'queued', originalCount: 3,
    progress: { completed: 0, total: 2 }, duplicateImages: [1] });
  client.abort();
  await until(() => modelSignal);
  assert.equal(modelSignal.aborted, false);
  assert.deepEqual(drafts(f), []);
  const tray = () => f.http('screenshot-jobs').then(r => r.items);
  const [running] = await tray();
  assert.equal(running.phase, 'running');
  assert.equal(running.customerId, id);
  assert.equal(running.customerName, '客户');
  assert.equal(running.sameBinding, true);
  assert.equal((await f.http(path(id) + '/pending')).items[0].phase, 'running');
  await f.http(path(id) + '/confirm', { body: { pendingBatchId }, status: 404 });
  f.storage.updateCustomer(id, row => ({ ...row, name: '新姓名' }));
  gate.resolve();
  await until(() => drafts(f).length === 1);
  const [summary] = await tray();
  assert.equal(summary.status, 'pending_confirmation');
  assert.deepEqual(summary.progress, { total: 2, completed: 2 });
  assert.equal('messages' in summary, false);
  const { items: [draft] } = await f.http(path(id) + '/pending');
  assert.equal(draft.pendingBatchId, pendingBatchId);
  assert.equal(draft.mismatchReason, 'title_mismatch');
  assert.equal(draft.customerName, '新姓名');
  assert.equal(draft.confirmationSchema, 2);
  assert.deepEqual(draft.duplicateImages, [1]);
  assert.deepEqual(draft.messages.map(m => [m.index, m.imageIndex, m.content]), [[0, 0, '第一张'], [1, 2, '第三张']]);
  assert.doesNotMatch(JSON.stringify(draft), /mediaRef|imageSlot|sales-screenshots|tenantKey/);
  assert.deepEqual((await f.http('customers/' + id + '/evidence')).messages, []);
  const body = { pendingBatchId, confirmationSchema: 2, highRiskConfirmed: true, riskVersion: draft.riskVersion,
    messages: [{ ...draft.messages[0], sourceIndex: 0 }, { sourceIndex: 1, direction: 'outgoing',
    content: '调整后', occurredAt: draft.messages[1].occurredAt }] };
  const saved = await f.http(path(id) + '/confirm', { body });
  assert.equal(saved.insertedCount, 2);
  assert.equal((await f.http(path(id) + '/confirm', { body })).replayed, true);
  assert.match(f.storage.read(db => db.prepare("SELECT media_ref FROM evidence_messages WHERE direction='outgoing'").get().media_ref), /\/2.png$/);
  assert.deepEqual(await tray(), []);
  assert.deepEqual((await f.http(path(id) + '/pending')).items, []);
  assert.deepEqual(receipts(f).map(r => r.screenshot.imageIndex).sort(), [0, 2]);
  const [receipt] = receipts(f);
  assert.equal(receipt.state, 'success');
  const metric = receipt.screenshot;
  assert.deepEqual([metric.attempt, metric.imageCount, metric.imageBytes, metric.originalCount, metric.originalBytes], [1, 1, 9, 2, 18]);
  assert.ok(metric.outputChars > 0 && metric.headersMs >= 0 && metric.durationMs >= metric.headersMs);
  assert.doesNotMatch(JSON.stringify(receipt), /第一张|第三张|base64|Bearer/);
});

test('跨销售公平调度、全局与个人上限，排队和运行中可放弃，迟到结果不写回', async t => {
  const calls = [];
  const f = setup(t, (_, { signal, body }) => {
    const bytes = JSON.parse(body).messages[0].content[1].image_url.url.split(',')[1];
    const gate = Promise.withResolvers();
    calls.push({ signal, gate, byte: Buffer.from(bytes, 'base64').at(-1) });
    return gate.promise;
  }, { concurrency: 2, perPersonConcurrency: 1, queueLimit: 4, perPersonQueueLimit: 3 });
  const a = f.lead('a'), b = f.lead('b'), c = f.lead('c'), other = f.lead('other', f.manager);
  const first = await f.upload(a);
  const second = await f.upload(b, { files: [2] });
  const third = await f.upload(c, { files: [3] });
  assert.equal((await f.upload(c, { status: 429 })).code, 'SCREENSHOT_QUEUE_FULL');
  await f.upload(other, { who: f.manager, files: [4] });
  await until(() => calls.length === 2);
  assert.deepEqual(calls.map(c => c.byte), [1, 4]);
  assert.equal((await f.upload(other, { who: f.manager, status: 429 })).code, 'SCREENSHOT_QUEUE_FULL');
  assert.equal((await f.http('screenshot-jobs')).items.length, 3);
  assert.equal((await f.http('screenshot-jobs', { who: f.manager })).items.length, 1);
  assert.equal((await f.http(path(a) + '/pending', { who: f.manager, status: 403 })).code, 'READ_ONLY');
  const discard = (id, batch, status = 200) => f.http(path(id) + '/discard', { status, body: { pendingBatchId: batch.pendingBatchId } });
  await discard(a, third, 403);
  await discard(c, third);
  await discard(a, first);
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(existsSync(dir(f, first.pendingBatchId)), false);
  assert.equal(existsSync(dir(f, third.pendingBatchId)), false);
  calls[0].gate.resolve(success());
  await until(() => calls.length === 3);
  assert.equal(calls[2].byte, 2);
  calls[1].gate.resolve(success());
  calls[2].gate.resolve(success());
  await until(() => drafts(f).length === 2);
  assert.equal(drafts(f).some(d => d.batch_id === first.pendingBatchId), false);
  await discard(b, second);
  assert.equal(existsSync(dir(f, second.pendingBatchId)), false);
  assert.equal(calls.length, 3);
});

test('停服中断的运行批次和未开始的排队批次在 Core 再启动后自动恢复', async t => {
  let calls = 0;
  const f = setup(t, () => ++calls === 1 ? new Promise(() => {}) : success(), { concurrency: 1 });
  const id = f.lead('restart');
  const a = await f.upload(id), b = await f.upload(id, { files:[2] });
  await until(() => calls === 1);
  await f.core.stop();
  assert.equal(job(f, a.pendingBatchId).state, 'running');
  assert.equal(job(f, b.pendingBatchId).state, 'queued');
  assert.doesNotMatch(job(f, b.pendingBatchId).input_json, /dsh_m_|tokenHash|apiKey|base64|assertCurrent/);
  await f.core.start();
  await until(() => drafts(f).length === 2);
  assert.deepEqual(drafts(f).map(d => d.batch_id).sort(), [a.pendingBatchId, b.pendingBatchId].sort());
  assert.equal(calls, 3);
  assert.equal(receipts(f).filter(r => r.state === 'cancelled').length, 1);
});

test('排队客户易主、执行中客户跨租户、销售撤权、解绑均作废任务，禁止外发或写回', async t => {
  for (const action of ['transfer', 'tenant', 'sales', 'unbind']) {
    const gate = Promise.withResolvers();
    let calls = 0;
    const f = setup(t, () => { calls++; return gate.promise; }, { concurrency: 1 });
    const a = f.lead('first'), b = f.lead('next');
    const first = await f.upload(a), second = await f.upload(b);
    await until(() => calls === 1);
    if (action === 'transfer') {
      for (const id of [a, b]) f.storage.updateCustomer(id, row => ({ ...row, owner: { id: f.manager.id } }));
      assert.deepEqual((await f.http('screenshot-jobs')).items, []);
      assert.deepEqual((await f.http(path(a) + '/pending', { who: f.manager })).items, []);
    } else if (action === 'tenant') {
      for (const id of [a, b]) f.storage.updateCustomer(id, row => ({ ...row, tenantKey: 'foreign' }));
      await f.http(path(a) + '/pending', { status: 404 });
    } else if (action === 'sales') {
      f.write(db => db.prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(f.seller.id));
    } else {
      f.write(db => db.prepare("UPDATE employee_wecom_accounts SET status='unbound' WHERE employee_id=?").run(f.seller.id));
    }
    gate.resolve(success());
    await until(() => !job(f, second.pendingBatchId) && !existsSync(dir(f, second.pendingBatchId)));
    assert.equal(existsSync(dir(f, first.pendingBatchId)), false, action);
    assert.equal(calls, 1, action);
    assert.deepEqual(drafts(f), [], action);
  }
});

test('429 和 5xx 分次退避并可恢复，重试不占并发，每次尝试计费且不清零已有熔断计数', async t => {
  const f = setup(t, () => {
    const n = receipts(f).length;
    if (n === 1) return new Response('', { status: 429, headers: { 'retry-after': '3' } });
    if (n === 3) return new Response('', { status: 503 });
    return success();
  }, { concurrency: 1 });
  f.storage.doc('model-usage').set('circuit', { failures: 4 });
  const id = f.lead('retry');
  const { pendingBatchId: key } = await f.upload(id);
  const retry = n => job(f, key)?.state === 'queued' && job(f, key).attempts === n;
  await until(() => retry(1));
  assert.equal(job(f, key).available_at - f.now(), 3000);
  const [item] = (await f.http(path(id) + '/pending')).items;
  assert.equal(item.phase, 'retrying');
  assert.equal(Date.parse(item.retryAt), f.now() + 3000);
  await f.upload(f.lead('free'));
  await until(() => drafts(f).length === 1);
  assert.ok(retry(1));
  f.advance(3000);
  await until(() => retry(2));
  assert.equal(job(f, key).available_at - f.now(), 2000);
  f.advance(2000);
  await until(() => drafts(f).length === 2);
  const all = receipts(f);
  assert.deepEqual(all.map(r => r.screenshot.attempt).sort(), [1, 1, 2, 3]);
  assert.deepEqual(all.map(r => r.status).sort(), [200, 200, 429, 503]);
  assert.equal(f.storage.doc('model-usage').get(all[0].date), 4);
  assert.deepEqual(f.storage.doc('model-usage').get('circuit'), { failures: 4 });
  const [day] = f.storage.read(screenshotDaily);
  assert.deepEqual([day.calls, day.retries, day.images, day.bytes, day.success, day.failed], [4, 2, 4, 36, 2, 2]);
  assert.deepEqual(day.failures, { 'HTTP 429': 1, 'HTTP 503': 1 });
  assert.ok(day.successP50Ms >= 0 && day.successP90Ms >= day.successP50Ms);
});

test('后台超时最多三次，失败仅客户页可见，失败后能放弃', async t => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => timeout(ms === 60_000 ? 10 : ms));
  const f = setup(t, () => new Promise(() => {}));
  const id = f.lead('timeout');
  const { pendingBatchId } = await f.upload(id);
  const state = () => job(f, pendingBatchId);
  for (const n of [1, 2]) {
    await until(() => state()?.state === 'queued' && state().attempts === n);
    f.advance(3000);
  }
  await until(() => state()?.state === 'failed' && !existsSync(dir(f, pendingBatchId)));
  const [failed] = (await f.http(path(id) + '/pending')).items;
  assert.deepEqual([failed.status, failed.code, failed.attempts], ['failed', 'VLM_TIMEOUT', 3]);
  assert.deepEqual((await f.http('screenshot-jobs')).items, []);
  assert.deepEqual(receipts(f).map(r => r.failureKind), ['timeout', 'timeout', 'timeout']);
  assert.equal(f.storage.read(screenshotDaily)[0].successP50Ms, null);
  await f.http(path(id) + '/discard', { body: { pendingBatchId } });
  assert.deepEqual((await f.http(path(id) + '/pending')).items, []);
});

test('上游响应体无法解析和永久 HTTP 错误不重试，连续失败也不熔断其他模型', async t => {
  const responses = [
    new Response('invalid'),
    ...Array.from({ length: 5 }, () => new Response('private', { status: 402 })),
  ];
  const f = setup(t, () => responses.shift(), { concurrency: 1 });
  const id = f.lead('bad');
  for (let i = 0; i < 6; i++) await f.upload(id, { files:[i] });
  const failures = () => f.storage.read(db => db.prepare("SELECT * FROM screenshot_jobs WHERE state='failed'").all());
  await until(() => failures().length === 6);
  assert.ok(failures().every(row => row.attempts === 1 && row.error_code === 'VLM_UPSTREAM_ERROR'));
  assert.equal(receipts(f).length, 6);
  assert.ok(receipts(f).every(r => r.state === 'failed'));
  assert.ok(!f.storage.doc('model-usage').get('circuit')?.pausedUntil);
  assert.deepEqual(drafts(f), []);
  f.advance(86_400_001);
  assert.deepEqual((await f.http(path(id) + '/pending')).items, []);
});

test('原会话过期仍能完成，同一销售的其他有效绑定只见摘要，勿扰客户确认不触发军师', async t => {
  const gate = Promise.withResolvers();
  const f = setup(t, () => gate.promise, { uploadFeedback: true });
  const id = f.lead('second-binding');
  f.storage.updateCustomer(id, row => ({ ...row, crmV2: { ...row.crmV2, contactRestricted: true } }));
  f.directory.bind(f.seller.id, { corpId: f.corp, userId: 'second', name: '二号' });
  const { pendingBatchId } = await f.upload(id);
  await until(() => job(f, pendingBatchId).state === 'running');
  f.advance(13 * 3600_000);
  gate.resolve(success());
  await until(() => drafts(f).length === 1);
  const { token } = f.sessions.issue(f.seller.id, { sessionKind: 'sales_wecom', corpId: f.corp, userId: 'second' });
  async function otherBinding(route, post = false) {
    const url = new URL('/sales/m-api/' + route, 'https://offline.example');
    return f.core.routes.get(routeFor(url.pathname).path)(new Request(url, {
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      ...(post && { method: 'POST', body: JSON.stringify({ pendingBatchId }) }),
    }));
  }
  const { items: [summary] } = await (await otherBinding('screenshot-jobs')).json();
  assert.equal(summary.sameBinding, false);
  assert.equal(summary.pendingBatchId, pendingBatchId);
  assert.deepEqual((await (await otherBinding(path(id) + '/pending')).json()).items, []);
  for (const suffix of ['/discard', '/confirm']) assert.equal((await otherBinding(path(id) + suffix, true)).status, 403);
  const result = await f.http(path(id) + '/confirm', { body: { pendingBatchId } });
  assert.equal(result.coachEligible, false);
  const cross = await otherBinding(path(id) + '/pending?batchId=' + pendingBatchId);
  assert.equal(cross.status, 200);
  assert.deepEqual(await cross.json(), { items: [], terminal: { pendingBatchId, customerId: id, status: 'missing' } });
});

test('旧同步上传与新页面共用并发，旧草稿可回读并按 24 小时过期，不允许越权查询', async t => {
  let calls = 0;
  const gate = Promise.withResolvers();
  const f = setup(t, () => ++calls === 1 ? gate.promise : success(), { concurrency: 1 });
  const id = f.lead('old');
  await f.upload(id);
  await until(() => calls === 1);
  const legacy = f.upload(id, { files:[2], query: '', status: 200 });
  await until(() => f.storage.read(db => db.prepare('SELECT count(*) AS n FROM screenshot_jobs').get().n) === 2);
  assert.equal(calls, 1);
  gate.resolve(success());
  const old = await legacy;
  assert.equal(old.status, 'pending_confirmation');
  f.write(db => db.prepare('UPDATE pending_screenshot_batches SET upload_json=NULL WHERE batch_id=?').run(old.pendingBatchId));
  const list = await f.http(path(id) + '/pending');
  assert.equal(list.items.length, 2);
  assert.deepEqual(list.items.find(item => item.pendingBatchId === old.pendingBatchId).messages, old.messages);
  await f.http('screenshot-jobs', { who: f.boss, status: 403 });
  await f.http('screenshot-jobs?owner=any', { status: 400 });
  await f.upload(id, { query: '?async=0', status: 400 });
  await f.upload(id, { query: '?async=1&async=1', status: 400 });
  f.advance(86_400_000);
  assert.deepEqual((await f.http('screenshot-jobs')).items, []);
  assert.deepEqual((await f.http(path(id) + '/pending')).items, []);
});

test('混传切段和原图，乱序并发、部分进度、原图配额与确认后的原图映射', async t => {
  const gates = new Map();
  const f = setup(t, (_, { body }) => {
    const byte = readByte(body), gate = Promise.withResolvers();
    gates.set(byte, gate);
    return gate.promise;
  });
  const id = f.lead('parallel');
  const { pendingBatchId: key, progress, duplicateImages } = await f.upload(id, {
    files: [1, 1, 3], segments: [...split([11, 12, 13]).reverse(), ...split([21, 22], 1)],
  });
  assert.deepEqual(progress, { total: 4, completed: 0 });
  assert.deepEqual(duplicateImages, [1]);
  await until(() => gates.size === 4);
  assert.deepEqual([...gates.keys()].sort((a,b) => a - b), [3, 11, 12, 13]);
  assert.equal(f.storage.read(db => db.prepare("SELECT count FROM screenshot_rate_usage WHERE bucket_kind='day'").get().count), 3);
  const lead = f.storage.getCustomer(id).body, directory = join(f.folder, 'sales-screenshots');
  const media = ref => screenshotMedia(f.storage.open(), directory, 'tenant', lead, 'screenshot-' + key + '/' + ref);
  assert.throws(() => media('segment-0.tmp'), { code: 'MEDIA_NOT_FOUND' });
  f.advance(500);
  gates.get(3).resolve(compact([['o', '我会把明天的安排发给你'], ['i', '最后一条']], ''));
  gates.get(13).resolve(compact([['i', '后段没有时间'], ['o', '我会把明天的安排发给你']], ''));
  gates.get(12).resolve(compact([['i', '这是一条被切开的完整气泡'], ['o', '中段']], ''));
  await until(() => receipts(f).filter(r => r.state === 'success').length === 3);
  const pending = async () => (await f.http(path(id) + '/pending')).items[0];
  for (const item of [await pending(), (await f.http('screenshot-jobs')).items[0]]) {
    assert.deepEqual(item.progress, { completed: 3, total: 4 });
    assert.equal(item.phase, 'running');
    assert.ok(!('messages' in item));
  }
  f.advance(700);
  gates.get(11).resolve(compact([['i', '第一条', '昨天 10:21'], ['i', '这是一条被切', null, 'b']]));
  await until(() => drafts(f).length === 1);
  const draft = await pending();
  assert.deepEqual(draft.progress, { completed: 4, total: 4 });
  assert.equal(draft.partnerTitle, '客户');
  assert.equal(draft.mismatchWarning, false);
  assert.deepEqual(draft.messages.map(m => [m.index, m.imageIndex, m.content]), [
    [0, 0, '第一条'], [1, 0, '这是一条被切开的完整气泡'], [2, 0, '中段'], [3, 0, '后段没有时间'],
    [4, 0, '我会把明天的安排发给你'], [5, 2, '最后一条'],
  ]);
  assert.ok(draft.messages.every(m => m.occurredAt === '2026-12-09T02:21:00.000Z'));
  assert.deepEqual(readdirSync(dir(f, key)), ['1.png', '2.png']);
  assert.equal(f.storage.read(db => db.prepare('SELECT count(*) AS n FROM screenshot_job_segments').get().n), 0);
  const [batch] = f.storage.read(db => screenshotGrouped(db, 'batch'));
  const [segments] = f.storage.read(db => screenshotGrouped(db, 'segment'));
  assert.deepEqual([batch.units, batch.calls, batch.success, batch.bytes, batch.successP50Ms], [1, 4, 1, 18, 1200]);
  assert.deepEqual([segments.units, segments.bytes, segments.successP50Ms, segments.successMaxMs], [4, 36, 500, 1200]);
  assert.ok(batch.outputChars > 0 && batch.outputChars === segments.outputChars);
  assert.doesNotMatch(JSON.stringify(receipts(f)), /完整气泡|第一条|客户|base64/);
  await f.http(path(id) + '/confirm', { body: { pendingBatchId: key } });
  assert.deepEqual(Buffer.from(await media('1.png').arrayBuffer()), png(1));
  assert.deepEqual(Buffer.from(await media('2.png').arrayBuffer()), png(3));
  assert.throws(() => media('segment-0.tmp'), { code: 'MEDIA_NOT_FOUND' });
  const second = f.upload(id, { files: [1, 4], force: true, segments: split([51, 52]), query: '', status: 200 });
  await until(() => gates.size === 7);
  for (const n of [51, 52, 4]) gates.get(n).resolve(compact([['i', '新结果' + n]], n === 4 ? '不同客户' : '客 户'));
  const result = await second;
  assert.equal(result.mismatchReason, 'title_mismatch');
  assert.equal(result.partnerTitle, '客 户');
  assert.equal(result.alreadyUploaded, true);
  assert.deepEqual(result.messages.map(m => !!m.alreadyUploaded), [true, true, false]);
});

test('仅失败段按 Retry-After 重试，重启保留成功段及进度，调用按段计费', async t => {
  const counts = new Map();
  const f = setup(t, (_, { body }) => {
    const byte = readByte(body);
    counts.set(byte, (counts.get(byte) ?? 0) + 1);
    if (byte === 12 && counts.get(12) === 1) return new Response('', { status: 429, headers: { 'retry-after': '3' } });
    return compact([['i', String(byte)]]);
  });
  const id = f.lead('retry-parts');
  const { pendingBatchId: key } = await f.upload(id, { segments: split([11, 12, 13]) });
  await until(() => receipts(f).length === 3 && job(f, key)?.state === 'queued');
  const pending = async () => (await f.http(path(id) + '/pending')).items[0];
  assert.deepEqual((await pending()).progress, { completed: 2, total: 3 });
  assert.equal((await pending()).phase, 'retrying');
  await f.core.stop();
  f.advance(3100);
  await f.core.start();
  await until(() => drafts(f).length === 1);
  assert.deepEqual([counts.get(11), counts.get(12), counts.get(13)], [1, 2, 1]);
  assert.deepEqual((await pending()).messages.map(m => m.content), ['11', '12', '13']);
  const all = receipts(f);
  assert.equal(f.storage.doc('model-usage').get(all[0].date), 4);
  assert.equal(f.storage.read(db => db.prepare("SELECT sum(count) AS n FROM screenshot_rate_usage WHERE bucket_kind='day'").get().n), 1);
  assert.deepEqual(all.filter(r => r.screenshot.attempt > 1).map(r => r.screenshot.part), [1]);
  const [batch] = f.storage.read(db => screenshotGrouped(db, 'batch'));
  assert.deepEqual([batch.units, batch.success, batch.retries, batch.calls, batch.successP90Ms], [1, 1, 1, 4, 3100]);
  assert.deepEqual(readdirSync(dir(f, key)), ['1.png']);
});

test('分段并发同时受全局、个人限制，放弃中断本批所有调用且不占用其他人的名额', async t => {
  const calls = [];
  const f = setup(t, (_, { body, signal }) => {
    const gate = Promise.withResolvers();
    calls.push({ byte: readByte(body), gate, signal });
    return gate.promise;
  }, { segmentConcurrency: 3, perPersonSegmentConcurrency: 2 });
  const a = f.lead('large'), b = f.lead('small', f.manager);
  const { pendingBatchId } = await f.upload(a, { segments: split([10, 11, 12, 13, 14]) });
  await until(() => calls.length === 2);
  await f.upload(b, { who: f.manager, files: [20, 21] });
  await until(() => calls.length === 3);
  assert.equal(calls[2].byte, 20);
  calls[0].gate.resolve(compact([['i', '已完成一段']]));
  await until(() => calls.length === 4);
  assert.equal(calls[3].byte, 12);
  await f.http(path(a) + '/discard', { body: { pendingBatchId } });
  assert.ok(calls[1].signal.aborted && calls[3].signal.aborted);
  assert.equal(calls[2].signal.aborted, false);
  assert.ok(!existsSync(dir(f, pendingBatchId)));
  await until(() => calls.length === 5);
  assert.equal(calls[4].byte, 21);
  for (const c of calls) c.gate.resolve(compact([['i', String(c.byte)]]));
  await until(() => drafts(f).length === 1);
  assert.equal(drafts(f)[0].customer_id, b);
  assert.equal(calls.length, 5);
});

test('切段后原图被替换或失效不出草稿，失败保留计数且清理所有图片和临时文本', async t => {
  const gate = Promise.withResolvers();
  const f = setup(t, async () => { await gate.promise; return compact([['o', '临时文本']]); });
  const id = f.lead('lost-original');
  const { pendingBatchId: key } = await f.upload(id, { segments: split([11, 12]) });
  await until(() => receipts(f).length === 2);
  writeFileSync(join(dir(f, key), '1.png'), png(2));
  gate.resolve();
  await until(() => job(f, key)?.state === 'failed' && !existsSync(dir(f, key)));
  const [failed] = (await f.http(path(id) + '/pending')).items;
  assert.equal(failed.code, 'MEDIA_NOT_FOUND');
  assert.deepEqual(failed.progress, { total: 2, completed: 2 });
  assert.equal(f.storage.read(db => db.prepare('SELECT count(result_json) AS n FROM screenshot_job_segments').get().n), 0);
  assert.deepEqual(drafts(f), []);
});

test('一期未结算批次恢复为每张原图一段，全部段落库后再中断只恢复合并', async t => {
  const calls = [];
  let block = true;
  const f = setup(t, (_, { body }) => {
    const byte = readByte(body);
    calls.push(byte);
    return block ? new Promise(() => {}) : compact([['i', '旧图' + byte]]);
  }, { segmentConcurrency: 1 });
  const id = f.lead('upgrade');
  const { pendingBatchId: old } = await f.upload(id, { files: [1, 2] });
  const { pendingBatchId: done } = await f.upload(id, { files: [3], segments: split([31, 32]) });
  await until(() => calls.length === 1);
  await f.core.stop();
  f.write(db => {
    // 模拟审计补充前已创建的分段表。
    db.exec('ALTER TABLE screenshot_job_segments DROP COLUMN format_retried');
    db.prepare("UPDATE screenshot_jobs SET input_json=json_remove(input_json,'$.batch.segments','$.batch.originalBytes') WHERE batch_id=?")
      .run(old);
    db.prepare('DELETE FROM screenshot_job_segments WHERE batch_id=?').run(old);
    db.prepare("UPDATE screenshot_jobs SET state='running',attempts=1 WHERE batch_id=?").run(done);
    for (const i of [0, 1]) {
      db.prepare("UPDATE screenshot_job_segments SET state='done',attempts=1,result_json=? WHERE batch_id=? AND ordinal=?")
        .run(JSON.stringify({ title: '客户', messages: [{ direction: 'incoming', content: '已识别' + i }] }), done, i);
    }
  });
  block = false;
  await f.core.start();
  await until(() => drafts(f).length === 2);
  assert.deepEqual(calls, [1, 1, 2]);
  const byId = new Map((await f.http(path(id) + '/pending')).items.map(d => [d.pendingBatchId, d]));
  assert.deepEqual(byId.get(done).messages.map(m => m.content), ['已识别0','已识别1']);
  assert.deepEqual(byId.get(old).messages.map(m => m.imageIndex), [0,1]);
  assert.ok(receipts(f).every(r => r.screenshot.attempt === 1));
  assert.deepEqual(readdirSync(dir(f, done)), ['1.png']);
});

test('新草稿保留的相邻两句短回复，人工修改后入档不再触发旧的批内去重', async t => {
  const f = setup(t, () => compact([['i', '好的', '09:40'], ['o', '收到']]));
  const id = f.lead('short-rows');
  const { pendingBatchId, messages } = await f.upload(id, { files: [1, 2], query: '', status: 200 });
  assert.deepEqual(messages.map(m => m.content), ['好的', '收到', '好的', '收到']);
  assert.ok(messages.every(m => m.timeText === '09:40' && !m.timeEstimated));
  const saved = await f.http(path(id) + '/confirm', { body: { pendingBatchId, confirmationSchema: 2,
    messages: messages.map(m => ({ sourceIndex: m.index, content: m.content, direction: m.direction, occurredAt: m.occurredAt })) } });
  assert.equal(saved.insertedCount, 4);
});

test('长图超过两百行，按已识别的真实原始行号核对和修改后完整保存', async t => {
  const f = setup(t, (_, { body }) => {
    const byte = readByte(body);
    return compact(Array.from({ length: 101 }, (_, i) => ['i', '对话-' + byte + '-' + i]));
  });
  const id = f.lead('long-rows');
  const { pendingBatchId, messages } = await f.upload(id, { segments: split([1, 2]), query: '', status: 200 });
  assert.equal(messages.length, 202);
  const saved = await f.http(path(id) + '/confirm', { body: { pendingBatchId, confirmationSchema: 2,
    messages: messages.map(m => ({ sourceIndex: m.index, content: m.content + '。', direction: m.direction, occurredAt: m.occurredAt })) } });
  assert.equal(saved.insertedCount, 202);
});

test('空段计入完成进度和标题投票，空段两侧不跨段去重且时间延续', async t => {
  const last = Promise.withResolvers();
  const text = '这是销售需要核对的同一句话';
  const f = setup(t, (_, { body }) => {
    switch (readByte(body)) {
      case 1: return compact([], '客户');
      case 2: return compact([['i', text, '昨天 09:30']], '');
      case 3: return compact([['u', '  ']], '');
      case 4: return last.promise;
    }
  });
  const id = f.lead('empty-parts');
  const { pendingBatchId } = await f.upload(id, { segments: split([1, 2, 3, 4]) });
  await until(() => receipts(f).filter(r => r.state === 'success').length === 3);
  for (const route of ['screenshot-jobs', path(id) + '/pending']) {
    assert.deepEqual((await f.http(route)).items[0].progress, { completed: 3, total: 4 });
  }
  last.resolve(compact([['i', text]], ''));
  await until(() => drafts(f).length === 1);
  const [draft] = (await f.http(path(id) + '/pending')).items;
  assert.equal(draft.partnerTitle, '客户');
  assert.equal(draft.mismatchWarning, false);
  assert.deepEqual(draft.progress, { completed: 4, total: 4 });
  assert.deepEqual(draft.messages.map(m => [m.index, m.content, m.imageIndex, m.occurredAt, m.timeEstimated]), [
    [0, text, 0, '2026-12-09T01:30:00.000Z', false], [1, text, 0, '2026-12-09T01:30:00.000Z', true],
  ]);
  assert.deepEqual(readdirSync(dir(f, pendingBatchId)), ['1.png']);
  const [batch] = f.storage.read(db => screenshotGrouped(db, 'batch'));
  assert.deepEqual([batch.success, batch.emptySegments, batch.emptyBatches, batch.retries], [1, 2, 0, 0]);
});

test('整批全空才报 EMPTY_EXTRACTION，同步和后台均不重试，不留草稿或文件', async t => {
  const f = setup(t, (_, { body }) => readByte(body) === 1 ? compact([]) : success([]));
  const id = f.lead('all-empty');
  const { pendingBatchId } = await f.upload(id, { segments: split([1, 2]) });
  await until(() => job(f, pendingBatchId)?.state === 'failed' && !existsSync(dir(f, pendingBatchId)));
  const [failed] = (await f.http(path(id) + '/pending')).items;
  assert.deepEqual([failed.code, failed.attempts, failed.progress], ['EMPTY_EXTRACTION', 1, { completed: 2, total: 2 }]);
  const error = await f.upload(id, { query: '', status: 422, files: [1, 2] });
  assert.equal(error.code, 'EMPTY_EXTRACTION');
  assert.equal(receipts(f).length, 4);
  assert.ok(receipts(f).every(r => r.state === 'success' && r.screenshot.messageCount === 0));
  const [batch] = f.storage.read(db => screenshotGrouped(db, 'batch'));
  const [segments] = f.storage.read(db => screenshotGrouped(db, 'segment'));
  assert.deepEqual([batch.success, batch.emptyBatches, batch.incomplete, batch.successP50Ms], [0, 2, 0, null]);
  assert.deepEqual([segments.success, segments.emptySegments, segments.retries], [4, 4, 0]);
  assert.deepEqual(drafts(f), []);
  assert.deepEqual(readdirSync(join(f.folder, 'sales-screenshots')), []);
});

test('相接段的同文长句全部入档，硬切重叠 240 像素才去重，跨段时间连续', async t => {
  const text = '请把刚才说的资料发给我', overlap = '资料和详细安排我都发给您';
  const f = setup(t, (_, { body }) => {
    switch (readByte(body)) {
      case 1: return compact([['i', text, '09:15']]);
      case 2: return compact([['i', text], ['o', overlap]]);
      case 3: return compact([['o', overlap], ['i', '谢谢', '09:18']]);
    }
  });
  const id = f.lead('touching-seams');
  const { pendingBatchId, messages } = await f.upload(id, { query: '', status: 200, segments: [
    ['segment.0.0.3.0.2000', 1], ['segment.0.1.3.2000.2000', 2], ['segment.0.2.3.3760.2240', 3],
  ] });
  const at = '2026-12-10T01:15:00.000Z', later = '2026-12-10T01:18:00.000Z';
  const expected = [[text, at, false], [text, at, true], [overlap, at, true], ['谢谢', later, false]];
  assert.deepEqual(messages.map(m => [m.content, m.occurredAt, m.timeEstimated]), expected);
  const saved = await f.http(path(id) + '/confirm', { body: { pendingBatchId, confirmationSchema: 2,
    messages: messages.map(m => ({ sourceIndex: m.index, content: m.content, direction: m.direction, occurredAt: m.occurredAt })) } });
  assert.deepEqual([saved.insertedCount, saved.dedupedCount], [4, 0]);
  const chat = f.storage.read(db => readChatMessages(db, 'tenant', f.corp, id));
  assert.deepEqual(chat.map(m => [m.text, m.at, m.timeEstimated]), expected);
  assert.equal((await f.http('customers/' + id + '/evidence')).messages.length, 4);
});

test('模型输出坏 JSON 只重试对应段一次，成功段和空段复用，重试正常准入计费', async t => {
  const counts = new Map();
  const f = setup(t, (_, { body }) => {
    const byte = readByte(body);
    counts.set(byte, (counts.get(byte) ?? 0) + 1);
    if (byte === 2 && counts.get(byte) === 1) return Response.json({ choices: [{ message: { content: '{bad' } }] });
    return compact(byte === 3 ? [] : [['i', String(byte)]]);
  });
  f.storage.doc('model-usage').set('circuit', { failures: 4 });
  const id = f.lead('bad-json');
  const { pendingBatchId: key } = await f.upload(id, { segments: split([1, 2, 3]) });
  await until(() => job(f, key)?.state === 'queued' && job(f, key).attempts === 1 && receipts(f).length === 3);
  const [item] = (await f.http(path(id) + '/pending')).items;
  assert.equal(item.phase, 'retrying');
  assert.equal(Date.parse(item.retryAt), f.now() + 1000);
  assert.deepEqual(item.progress, { completed: 2, total: 3 });
  f.advance(1000);
  await until(() => drafts(f).length === 1);
  assert.deepEqual([counts.get(1), counts.get(2), counts.get(3)], [1, 2, 1]);
  const [draft] = (await f.http(path(id) + '/pending')).items;
  assert.deepEqual(draft.messages.map(m => m.content), ['1', '2']);
  const all = receipts(f);
  assert.equal(all.filter(r => r.failureKind === 'invalid_output').length, 1);
  assert.deepEqual(all.filter(r => r.screenshot.attempt === 2).map(r => r.screenshot.part), [1]);
  assert.equal(f.storage.doc('model-usage').get(all[0].date), 4);
  assert.deepEqual(f.storage.doc('model-usage').get('circuit'), { failures: 4 });
  assert.deepEqual(f.storage.doc('mobile-ai-daily-usage').entries(), []);
  assert.equal(f.storage.read(db => db.prepare("SELECT sum(count) AS n FROM screenshot_rate_usage WHERE bucket_kind='day'").get().n), 1);
});

test('格式重试次数跨重启保留，二次坏结果终止，不把损坏的段当空段', async t => {
  const f = setup(t, (_, { body }) => readByte(body) === 1 ? success() : success([{ content: 4 }]));
  const id = f.lead('bad-again');
  const { pendingBatchId: key } = await f.upload(id, { segments: split([1, 2]) });
  await until(() => job(f, key)?.state === 'queued' && job(f, key).attempts === 1 && receipts(f).length === 2);
  await f.core.stop();
  f.advance(1000);
  await f.core.start();
  await until(() => job(f, key)?.state === 'failed' && !existsSync(dir(f, key)));
  const [failed] = (await f.http(path(id) + '/pending')).items;
  assert.deepEqual([failed.code, failed.attempts, failed.progress], ['AI_OUTPUT_INVALID', 2, { completed: 1, total: 2 }]);
  assert.deepEqual(receipts(f).map(r => r.screenshot.part).sort(), [0, 1, 1]);
  assert.deepEqual(drafts(f), []);
});

test('格式重试重新核对全局额度，额度不足不外发、不多扣', async t => {
  let calls = 0;
  const f = setup(t, () => { calls++; return compact([['x', '无效方向']]); }, { modelQuota: 1 });
  const id = f.lead('format-limit');
  const { pendingBatchId: key } = await f.upload(id);
  await until(() => job(f, key)?.state === 'queued' && job(f, key).attempts === 1);
  f.advance(1000);
  await until(() => job(f, key)?.state === 'failed');
  assert.equal(job(f, key).error_code, 'MODEL_LIMIT');
  assert.equal(calls, 1);
  assert.equal(receipts(f).length, 1);
  assert.equal(f.storage.doc('model-usage').get(receipts(f)[0].date), 1);
});

test('网络错误后仍可重试一次格式错误，单段总尝试不超过三次', async t => {
  const responses = [new Response('', { status: 503 }), compact(false), new Response('', { status: 429 })];
  const f = setup(t, () => responses.shift());
  const id = f.lead('mixed-errors');
  const { pendingBatchId: key } = await f.upload(id);
  for (const n of [1, 2]) {
    await until(() => job(f, key)?.state === 'queued' && job(f, key).attempts === n);
    assert.equal(job(f, key).available_at - f.now(), 1000 * n);
    f.advance(1000 * n);
  }
  await until(() => job(f, key)?.state === 'failed');
  assert.equal(job(f, key).attempts, 3);
  assert.equal(receipts(f).length, 3);
  assert.equal(responses.length, 0);
});

test('06 独立模式从真实截图确认走到档案任务，不读取旧目录且重复确认不产生第二份档案',async t=>{
  const f=setup(t,async()=>compact([['i','想学课程设计'],['o','好的，给您介绍']]),{archive:{
    cloud:true, env:{DSH_SALES_ARCHIVE_ACTIVE_SCOPE:'tenant|100|current|2026-12-01T00:00:00+08:00'},
    feishuTargets:{tenantKey:'tenant',followup:{enabled:true,auto:true,autoPrepareFolders:true,
      space:'100',rootNode:'current',parents:{},bitableEnabled:false}}
  }});
  const id=f.lead('active-only');
  const {pendingBatchId}=await f.upload(id,{query:'',status:200});
  const confirm=()=>f.http(path(id)+'/confirm',{body:{pendingBatchId}});
  await confirm();
  const svc=f.core.followup;
  assert.equal(svc.configured(),true);
  await svc.tick();
  const task=svc.source.tasks.entries()[0][1];
  const handle=svc.claim(task.id);
  const input=svc.service.context(handle,{});
  assert.deepEqual(input.units.flatMap(u=>u.sources.map(s=>s.text)),['想学课程设计','好的，给您介绍']);
  await confirm();
  assert.equal(svc.source.files.entries().length,1);
  assert.equal(svc.source.tasks.entries().length,1);
});

for (const scenario of ['一致','姓名冲突','方向不同','数字不同','不安全','复核失败','无标题','两张一致','混图','开关关闭']) {
  test('自动入档独立复读 '+scenario,async t=>{
    const f=setup(t,async(_, {body})=>{
      const review=JSON.parse(body).messages[0].content[0].text.includes('独立核对原图');
      if (review && scenario==='复核失败') return new Response('',{status:503});
      const title=scenario==='姓名冲突'?'其他人':scenario==='无标题'||scenario==='混图'&&readByte(body)===2?'':'客户';
      const direction=review&&scenario==='方向不同'?'o':'i';
      const text=review&&scenario==='数字不同'?'我们有50名学生':'我们有15名学生';
      return Response.json({choices:[{message:{content:JSON.stringify({t:title,m:[[direction,text]],safe:scenario!=='不安全'})}}]});
    },{autoFile:scenario!=='开关关闭',uploadFeedback:true});
    const lead=f.lead('file');
    const {pendingBatchId}=await f.upload(lead,{files:['两张一致','混图'].includes(scenario)?[1,2]:[1]});
    const accepted=['一致','两张一致'].includes(scenario);
    await until(()=>accepted ? drafts(f)[0]?.confirmed_at : drafts(f).length);
    const row=drafts(f)[0];
    assert.equal(row.batch_id,pendingBatchId);
    assert.equal(!!row.confirmed_at,accepted);
    if (accepted) assert.equal(JSON.parse(row.payload_json).receipt.filing,'automatic-double-read');
    assert.equal(f.storage.read(db=>db.prepare('SELECT count(*) n FROM confirmed_screenshot_batches').get().n),Number(accepted));
    const query = () => f.http(path(lead) + '/pending?batchId=' + pendingBatchId);
    if (accepted) {
      const { terminal } = await query();
      assert.equal(terminal.status, 'committed');
      assert.equal(terminal.filing, 'automatic-double-read');
      assert.equal(terminal.pendingBatchId, pendingBatchId);
      assert.equal(terminal.customerId, lead);
      createEvidenceStore(f.storage.open()).revokeBatch({ tenantKey: 'tenant', corpId: f.corp, customerId: lead, batchId: pendingBatchId });
      assert.deepEqual((await query()).terminal, { pendingBatchId, customerId: lead, status: 'revoked' });
    } else assert.ok(!('terminal' in await query()));
  });
}

const safeRead = (title = '客户') => Response.json({
  choices: [{ message: { content: JSON.stringify({ t: title, m: [['i', '想了解课程']], safe: true }) } }],
});

test('独立服务兼容布尔自动确认，强制守卫时拒绝缺少快照的调用，同户已入档也拦截', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const customer = { id: weComCustomerId('ww-local', 'local'), name: '客户' };
  const actor = { tenantId: 'tenant', corpId: 'ww-local', customerId: customer.id, personId: 'P-local', bindingId: 'binding' };
  const options = { db, evidenceStore: createEvidenceStore(db), assertCanWrite: () => true,
    parseWithVlm: () => ({ chatPartnerTitle: customer.name, messages: [{ direction: 'incoming', content: '客户原话' }] }) };
  const service = createScreenshotService(options);
  const strict = createScreenshotService({ ...options, requireAutomaticGuard: true });
  const upload = async () => ({ ...actor, pendingBatchId: (await service.upload({
    ...actor, customer, files: [png(1)], forceRecognize: true,
  })).pendingBatchId });
  const first = await upload(), second = await upload();
  await assert.rejects(strict.confirm(first, true), AutomaticReviewRequired);
  assert.equal((await service.confirm(first, true)).filing, 'automatic-double-read');
  await assert.rejects(service.confirm(second, true), AutomaticReviewRequired);
  assert.equal((await service.confirm(second)).status, 'committed');
});

async function retainedDraft(f, customerId, pendingBatchId, byte = 1) {
  await until(() => drafts(f).some(row => row.batch_id === pendingBatchId));
  const row = drafts(f).find(row => row.batch_id === pendingBatchId);
  assert.equal(row.confirmed_at, null);
  assert.equal(JSON.parse(row.payload_json)[0].content, '想了解课程');
  assert.deepEqual(readFileSync(join(dir(f, pendingBatchId), '1.png')), png(byte));
  assert.equal(f.storage.read(db => db.prepare('SELECT 1 FROM confirmed_screenshot_batches WHERE batch_id=?').get(pendingBatchId)), undefined);
  const result = await f.http(path(customerId) + '/pending?batchId=' + pendingBatchId);
  const item = result.items.find(item => item.pendingBatchId === pendingBatchId);
  assert.equal(item.status, 'pending_confirmation');
  assert.ok(!result.terminal);
  return item;
}

test('免确认名单整表校验，程序化显式名单也不能被环境开关放宽', () => {
  const personId = 'P-ok';
  const env = { DSH_AUTO_SCREENSHOTS: '1', DSH_AUTO_SCREENSHOTS_EMPLOYEES: personId };
  for (const raw of [undefined, null, 1, {}, '', ' ', [], [null], ['P-ok', 1], ['P-ok', ' '],
    'P-ok,', ',P-ok', 'P-ok, ,P-b', 'P-ok,bad', 'P-', 'p-a', 'P-a.b', 'P-' + 'a'.repeat(121)]) {
    assert.equal(parseEmployeeAllowlist(raw), null);
    if (raw !== undefined) assert.equal(autoScreenshotsEnabled({ personId, env, config: { autoFile: true, autoFileEmployees: raw } }), false);
  }
  assert.deepEqual([...parseEmployeeAllowlist(' P-ok, P-ab_0- ')], ['P-ok', 'P-ab_0-']);
  assert.ok(parseEmployeeAllowlist([' P-' + 'a'.repeat(120)]));
  assert.equal(autoScreenshotsEnabled({ env, config: { autoFile: true } }), false);
  assert.equal(autoScreenshotsEnabled({ personId, config: { autoFile: true } }), true);
  assert.equal(autoScreenshotsEnabled({ personId, config: { autoFile: true, autoFileEmployees: [' P-ok '] } }), true);
  assert.equal(autoScreenshotsEnabled({ personId, env, config: { autoFile: true, autoFileEmployees: ['P-out'] } }), false);
  assert.equal(autoScreenshotsEnabled({ personId, env: { ...env, DSH_AUTO_SCREENSHOTS: 'true' } }), false);
});

test('免确认只认本实例名单，缺失、空项、混入非法工号、名单外均只读一次', async t => {
  const env = { DSH_AUTO_SCREENSHOTS: '1' };
  const calls = [];
  const f = setup(t, (_, { body }) => { calls.push(readByte(body)); return safeRead(); }, { env, uploadFeedback: true });
  const id = f.lead('pilot');
  const lists = [undefined, '', '  ', 'P-out', f.seller.id + ',bad', f.seller.id + ','];
  for (const [i, list] of lists.entries()) {
    if (list !== undefined) env.DSH_AUTO_SCREENSHOTS_EMPLOYEES = list;
    const { pendingBatchId } = await f.upload(id, { files: [i] });
    await retainedDraft(f, id, pendingBatchId, i);
  }
  env.DSH_AUTO_SCREENSHOTS_EMPLOYEES = ' P-out, ' + f.seller.id + ' ';
  const other = setup(t, () => safeRead(), { env: { DSH_AUTO_SCREENSHOTS: '1' } });
  const external = other.lead('pilot');
  const [allowed, denied] = await Promise.all([f.upload(id, { files: [9] }), other.upload(external)]);
  await until(() => drafts(f).some(row => row.batch_id === allowed.pendingBatchId && row.confirmed_at));
  assert.equal((await f.http(path(id) + '/pending?batchId=' + allowed.pendingBatchId)).terminal.filing, 'automatic-double-read');
  await retainedDraft(other, external, denied.pendingBatchId);
  assert.deepEqual(calls, [0, 1, 2, 3, 4, 5, 9, 9]);
});

test('首次读图期间移出名单、关闭开关或临时加人均不复读，不追补入档', async t => {
  const env = {};
  let change, calls = 0;
  const f = setup(t, () => { calls++; change(); return safeRead(); }, { env });
  const id = f.lead('policy');
  for (const byte of [1, 2, 3]) {
    env.DSH_AUTO_SCREENSHOTS = '1';
    env.DSH_AUTO_SCREENSHOTS_EMPLOYEES = byte === 3 ? 'P-other' : f.seller.id;
    change = () => {
      if (byte === 1) env.DSH_AUTO_SCREENSHOTS_EMPLOYEES = 'P-other';
      if (byte === 2) env.DSH_AUTO_SCREENSHOTS = '0';
      if (byte === 3) env.DSH_AUTO_SCREENSHOTS_EMPLOYEES = f.seller.id;
    };
    const { pendingBatchId } = await f.upload(id, { files: [byte] });
    await retainedDraft(f, id, pendingBatchId, byte);
    assert.equal(calls, byte);
  }
});

test('独立单段附件、夹带分段或复用原图的整批均不复读，人工仍可核对完整原图', async t => {
  const calls = [];
  const f = setup(t, (_, { body }) => { calls.push(readByte(body)); return safeRead(); }, { autoFile: true });
  const id = f.lead('segment');
  const first = await f.upload(id, { segments: [['segment.0.0.1.0.2000', 99]] });
  await retainedDraft(f, id, first.pendingBatchId);
  assert.deepEqual(readdirSync(dir(f, first.pendingBatchId)), ['1.png']);
  await f.http(path(id) + '/confirm', { body: { pendingBatchId: first.pendingBatchId } });
  const mixed = await f.upload(id, { files: [2, 3], segments: split([98], 1) });
  await retainedDraft(f, id, mixed.pendingBatchId, 2);
  const skipped = await f.upload(id, { files: [1, 4] });
  await retainedDraft(f, id, skipped.pendingBatchId, 4);
  assert.deepEqual(calls.sort((a, b) => a - b), [2, 4, 98, 99]);
});

test('两户同图并发，先完成者遇在途预占，后完成者遇待核，均保留原图', async t => {
  const gate = Promise.withResolvers();
  let calls = 0;
  const f = setup(t, async () => {
    const n = ++calls;
    if (n === 1) await gate.promise;
    return safeRead(n === 1 || n === 4 ? '甲' : '乙');
  }, { autoFile: true });
  const a = f.lead('one', f.seller, { name: '甲' }), b = f.lead('two', f.seller, { name: '乙' });
  const first = await f.upload(a);
  await until(() => calls === 1);
  const second = await f.upload(b);
  const item = await retainedDraft(f, b, second.pendingBatchId);
  assert.equal(item.highRisk, false);
  assert.equal(job(f, first.pendingBatchId).state, 'running');
  gate.resolve();
  assert.equal((await retainedDraft(f, a, first.pendingBatchId)).highRisk, false);
  assert.equal(calls, 4);
  assert.ok(drafts(f).every(row => row.confirmed_at == null));
});

for (const state of ['待核', '已确认', '不可读已确认']) {
  test('同图跨户阻断免确认且隔离身份 ' + state, async t => {
    const hidden = state === '不可读已确认';
    let title = '保密客户甲';
    const f = setup(t, () => safeRead(title), { autoFile: true, uploadFeedback: true });
    const a = f.lead('private', f.manager, { name: title });
    const b = f.lead('visible');
    const prior = await f.upload(a, { who: f.manager, query: '', status: 200 });
    if (state !== '待核') await f.http(path(a) + '/confirm', { who: f.manager, body: { pendingBatchId: prior.pendingBatchId } });
    if (hidden) {
      const outsider = f.employee('private-owner', 'sales_rep', 'another-tenant', 'wwPrivate');
      f.storage.updateCustomer(a, lead => ({ ...lead, owner: { id: outsider.id, name: outsider.name } }));
      await f.http('customers/' + a, { status: 404 });
    }
    title = '客户';
    const queued = await f.upload(b);
    const pending = await retainedDraft(f, b, queued.pendingBatchId);
    const visibleWarning = state === '已确认';
    assert.equal(queued.items[0].crossCustomerWarning, visibleWarning);
    assert.deepEqual(pending.riskReasons, visibleWarning ? ['cross_customer'] : []);
    const row = drafts(f).find(row => row.batch_id === queued.pendingBatchId);
    const output = JSON.stringify([queued, pending, await f.http('screenshot-jobs'), row.payload_json, row.upload_json]);
    for (const secret of ['crossCustomerConflict', '保密客户甲', a, prior.pendingBatchId, f.manager.id, f.manager.name, 'wwPrivate', 'private-owner']) {
      assert.ok(!output.includes(secret), secret);
    }
  });
}

// 在测试库的草稿提交后、下一次 BEGIN IMMEDIATE 取得写锁前，用另一连接提交变化。
// 这样即使有人把复验移回 confirm 调用前，用例也会发现。
function atConfirmationLock(t, f, change, afterStage = false) {
  const writer = f.storage.open(), file = writer.location();
  const exec = DatabaseSync.prototype.exec;
  let injected = false;
  t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (!injected && sql === (afterStage ? 'COMMIT' : 'BEGIN IMMEDIATE') && this !== writer && this.location() === file) {
      const row = this.prepare('SELECT * FROM pending_screenshot_batches WHERE confirmed_at IS NULL').get();
      if (row) {
        if (afterStage) exec.call(this, sql);
        change(row);
        injected = true;
        if (afterStage) return;
      }
    }
    return exec.call(this, sql);
  });
  return () => injected;
}

test('免确认前重读落盘原图，草稿提交后被替换的文件不入档也不清理', async t => {
  const f = setup(t, () => safeRead(), { autoFile: true, segmentConcurrency: 1 });
  const id = f.lead('replaced');
  const { pendingBatchId } = await f.upload(id);
  const file = join(dir(f, pendingBatchId), '1.png');
  const changed = atConfirmationLock(t, f, () => writeFileSync(file, png(90)), true);
  await until(changed);
  await f.upload(id, { files: [2], query: '', status: 200 });
  await retainedDraft(f, id, pendingBatchId, 90);
});

for (const race of ['改名', '新增同名', '主责转交', '更改草稿标题', '清空哈希', '替换哈希', '移出名单', '关闭开关', '跨企业在途']) {
  test('免确认最终事务阻断 ' + race, async t => {
    const env = { DSH_AUTO_SCREENSHOTS: '1' };
    const f = setup(t, () => safeRead(), { env, uploadFeedback: true });
    env.DSH_AUTO_SCREENSHOTS_EMPLOYEES = f.seller.id;
    const id = f.lead('race');
    const { pendingBatchId } = await f.upload(id);
    const injected = atConfirmationLock(t, f, row => {
      switch (race) {
        case '改名':
          // 旧名仍匹配备注，需复验上传时的标题指纹。
          f.storage.updateCustomer(id, lead => ({ ...lead, name: '新姓名', remark: '客户' }));
          break;
        case '新增同名': f.lead('namesake', f.manager); break;
        case '主责转交':
          f.storage.updateCustomer(id, lead => ({ ...lead, owner: { id: f.manager.id } }));
          break;
        case '更改草稿标题':
          f.write(db => db.prepare("UPDATE pending_screenshot_batches SET partner_title='其他人' WHERE batch_id=?").run(row.batch_id));
          break;
        case '清空哈希':
        case '替换哈希':
          f.write(db => db.prepare('UPDATE pending_screenshot_batches SET image_hashes_json=? WHERE batch_id=?')
            .run(JSON.stringify(race === '清空哈希' ? [] : ['0'.repeat(64)]), row.batch_id));
          break;
        case '移出名单': env.DSH_AUTO_SCREENSHOTS_EMPLOYEES = 'P-other'; break;
        case '关闭开关': env.DSH_AUTO_SCREENSHOTS = '0'; break;
        case '跨企业在途':
          f.write(db => db.prepare(`INSERT INTO screenshot_image_index
            SELECT 'private-batch',slot,hash,tenant_key,'wwPrivate','secret-id','P-secret','secret-binding',?
            FROM screenshot_image_index WHERE batch_id=?`).run(f.now() + 1, row.batch_id));
          break;
      }
    });
    await until(injected);
    assert.equal(receipts(f).length, 2);
    assert.equal(f.storage.read(db => db.prepare('SELECT count(*) n FROM evidence_messages').get().n), 0);
    if (race === '主责转交') {
      await f.http(path(id) + '/pending', { status: 403 });
      assert.deepEqual((await f.http(path(id) + '/pending', { who: f.manager })).items, []);
      f.storage.updateCustomer(id, lead => ({ ...lead, owner: { id: f.seller.id } }));
    }
    const pending = await retainedDraft(f, id, pendingBatchId);
    assert.equal(pending.highRisk, false);
    assert.doesNotMatch(JSON.stringify(pending), /wwPrivate|secret-|P-secret|private-batch|crossCustomerConflict/);
    if (race === '移出名单' || race === '关闭开关') {
      const receipt = await f.http(path(id) + '/confirm', { body: { pendingBatchId } });
      assert.equal(receipt.status, 'committed');
      assert.equal(receipt.filing, undefined);
    }
  });
}

for (const active of [true, false]) {
  test('免确认落草稿时区分未清理的' + (active ? '有效预占，随后消失仍阻断' : '过期预占，不误拦'), async t => {
    let calls = 0;
    const f = setup(t, () => {
      if (++calls === 2) f.write(db => db.exec(`
        INSERT INTO screenshot_image_index
          SELECT 'other',slot,hash,tenant_key,'wwInvisible','other-customer','P-hidden','other-binding',${f.now() + Number(active)}
          FROM screenshot_image_index;
        CREATE TRIGGER end_reservation AFTER INSERT ON pending_screenshot_batches
          BEGIN DELETE FROM screenshot_image_index WHERE batch_id='other'; END;`));
      return safeRead();
    }, { autoFile: true, segmentConcurrency: 1 });
    const id = f.lead('reservation');
    const { pendingBatchId } = await f.upload(id);
    await until(() => drafts(f).length);
    // 单并发，等下一个同步请求完成，确保前一批的自动确认尝试已经结束。
    await f.upload(id, { files: [2], query: '', status: 200 });
    assert.equal(calls, 3);
    const row = drafts(f).find(row => row.batch_id === pendingBatchId);
    assert.equal(Boolean(row.confirmed_at), !active);
    if (active) assert.equal((await retainedDraft(f, id, pendingBatchId)).highRisk, false);
  });
}
