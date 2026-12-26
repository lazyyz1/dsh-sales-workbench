import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/b1-mobile.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { recordingUploadPath } from '../sales-inbox/recording-media.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { packSpeakers } from '../mobile-client/src/speaker-review.js';
import { ensureIntakeFacts } from '../sales-inbox/modules/intake-master/facts.mjs';
import { dispositionEnabled, dispositionApplyEnabled, dispositionShadowEnabled } from '../sales-inbox/modules/merge/auto-filing-policy.mjs';
import { makeDailyReport } from '../sales-inbox/sales-daily.mjs';
import { collectSalesCohort } from '../sales-inbox/platform/sales-cohort.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';

const waive = { action:'waive', reasonCode:'no_need_now' };
const resume = { action:'resume' };
const entry = '2026-12-09T02:00:00Z';
function setup(t, options = {}) {
  const env = { DSH_SALES_DISPOSITION:'1' };
  const f = fixture(t, { env, ...options });
  function add(externalId, extra = {}) {
    const id = weComCustomerId(f.corp, externalId);
    f.customer(id, f.seller, { name:'测试客户', enteredAt:entry, stage:'待首联',
      wecom:{ corpId:f.corp, externalId, memberId:f.seller.name }, ...extra });
    return id;
  }
  const id = add('primary'), path = 'customers/' + id;
  const post = (body = waive, status = 200, who, customer = id) =>
    f.http('customers/' + customer + '/disposition', { body, status, who });
  const lead = () => f.storage.getCustomer(id);
  const update = change => f.storage.updateCustomer(id, customer => {
    change(customer);
    return customer;
  }, { crmV2Written:true });
  const note = body => f.http(path + '/quick-note', { body:{ version:lead().version, ...body } });
  const rows = () => f.storage.read(db => db.prepare('SELECT * FROM sales_customer_dispositions ORDER BY rowid').all());
  const audit = () => f.storage.read(db => db.prepare('SELECT * FROM sales_customer_disposition_audit ORDER BY id').all());
  const token = () => f.sessions.issue(f.seller.id, { sessionKind:'sales_wecom', corpId:f.corp, userId:f.seller.name }).token;
  async function raw(suffix, body, status, bearer = token()) {
    const url = new URL('/sales/m-api/' + path + suffix, 'https://offline.example');
    const headers = { authorization:'Bearer ' + bearer };
    if (Buffer.isBuffer(body)) headers['content-type'] = 'audio/wav';
    if (typeof body === 'string') headers['content-type'] = 'application/json';
    const response = await f.core.routes.get(routeFor(url.pathname).path)(new Request(url, { method:'POST', headers, body }));
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  function restored(reason) {
    const row = rows().at(-1), event = audit().at(-1);
    assert.deepEqual([row.status, row.resume_reason, row.resumed_by, row.resumed_at, row.version],
      ['resumed', reason, f.seller.id, f.now(), 2]);
    assert.deepEqual([event.action, event.resume_reason, event.actor_id, event.version, event.disposition_id],
      ['auto_resume', reason, f.seller.id, 2, row.id]);
  }
  function stillWaived() {
    assert.equal(rows().at(-1).status, 'waived');
    assert.equal(audit().at(-1).action, 'waive');
  }
  function fact(eventKey, at, kind = 'external', type = 're_added', changed = 1, customer = id) {
    f.write(db => {
      ensureIntakeFacts(db);
      db.prepare(`INSERT INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,owner_id,
        event_type,occurred_at,business_date,state_changed,created_at,acquisition_kind)
        VALUES (?,'tenant',?,?,?,?,?,?,'2026-12-09',?,?,?)`)
        .run(eventKey, f.corp, customer, f.seller.name, f.seller.id, type, at, changed, at, kind);
    });
  }
  return { ...f, env, add, id, path, post, lead, update, note, rows, audit, token, raw, restored, stillWaived, fact };
}

test('实例开关默认关闭，名单整表校验，关态详情、普通列表与计划列表均无新增字段', async t => {
  const f = setup(t);
  const id = f.seller.id;
  delete f.env.DSH_SALES_DISPOSITION;
  for (const check of [dispositionEnabled, dispositionApplyEnabled, dispositionShadowEnabled]) assert.equal(check(f.env, id), false);
  const paths = [f.path, 'customers', 'customers?planBucket=all'];
  const read = () => Promise.all(paths.map(path => f.http(path)));
  const baseline = await read();
  await f.post(waive, 404);
  assert.ok(!('disposition' in baseline[0].customer));
  for (const list of baseline.slice(1)) {
    assert.deepEqual(list.uploadCounts, { all:1, uploaded:0, unuploaded:1 });
    assert.ok(!('dispositionCounts' in list) && !('disposition' in list.items[0]));
  }
  Object.assign(f.env, { DSH_SALES_DISPOSITION:'1', DSH_SALES_DISPOSITION_SHADOW:'1', DSH_SALES_DISPOSITION_APPLY:'1' });
  assert.ok(dispositionShadowEnabled(f.env) && dispositionApplyEnabled(f.env));
  for (const raw of ['', ' ', id + ',', id + ', ,P-ok', id + ',bad', 'P-other']) {
    f.env.DSH_SALES_DISPOSITION_EMPLOYEES = raw;
    assert.equal(dispositionEnabled(f.env, id), false);
    await f.post(waive, 404);
  }
  f.env.DSH_SALES_DISPOSITION_EMPLOYEES = 'P-other, ' + id;
  assert.ok(dispositionEnabled(f.env, id));
  await f.post();
  f.env.DSH_SALES_DISPOSITION_EMPLOYEES = '';
  assert.deepEqual(await read(), baseline);
  f.env.DSH_SALES_DISPOSITION = '0';
  assert.ok(!dispositionShadowEnabled(f.env) && !dispositionApplyEnabled(f.env));
  assert.deepEqual(await read(), baseline);
});

test('四原因、独立版本、24h 回执、手动恢复与追加审计，删除客户仅清除处置', async t => {
  const f = setup(t), before = f.lead();
  assert.deepEqual(await f.post(resume), { status:null, version:0, disposition:null });
  const first = { ...waive, reasonCode:'wrong_contact', expectedVersion:0, note:'待确认', idempotencyKey:'one' };
  const result = await f.post(first);
  assert.deepEqual(result.disposition, { status:'waived', reasonCode:first.reasonCode, note:first.note,
    markedBy:f.seller.id, markedAt:f.now(), version:1 });
  assert.deepEqual((await f.http(f.path)).customer.disposition, result.disposition);
  assert.equal((await f.post({ ...first, note:'变更' }, 409)).code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal((await f.post({ ...resume, expectedVersion:0 }, 409)).code, 'VERSION_CONFLICT');
  for (const [i, reasonCode] of ['non_buyer','duplicate_intake','no_need_now'].entries())
    assert.equal((await f.post({ ...waive, reasonCode, expectedVersion:i+1 })).version, i+2);
  assert.deepEqual(await f.post({ ...resume, expectedVersion:4 }), { status:'resumed', version:5, disposition:null });
  assert.equal((await f.post(resume)).version, 5);
  assert.equal((await f.post({ ...resume, expectedVersion:4 })).version, 5);
  assert.deepEqual(await f.post(first), result);
  assert.equal((await f.http(f.path)).customer.disposition, null);
  assert.deepEqual(f.lead(), before);
  assert.deepEqual(f.audit().map(r => [r.version, r.action, r.reason_code, r.resume_reason]), [
    [1,'waive','wrong_contact',null], [2,'waive','non_buyer',null], [3,'waive','duplicate_intake',null],
    [4,'waive','no_need_now',null], [5,'resume','no_need_now','manual_resume'],
  ]);
  assert.ok(f.audit().every(row => row.actor_id === f.seller.id && row.disposition_id === f.rows()[0].id));
  f.advance(86400000);
  assert.equal((await f.post({ ...waive, idempotencyKey:'one' })).version, 6);
  assert.equal(f.rows()[0].resumed_at, null);
  for (const sql of ["UPDATE sales_customer_disposition_audit SET note='x'", 'DELETE FROM sales_customer_disposition_audit',
    'INSERT OR REPLACE INTO sales_customer_disposition_audit SELECT * FROM sales_customer_disposition_audit LIMIT 1'])
    assert.throws(() => f.write(db => db.exec(sql)), /immutable/);
  f.write(db => db.prepare('DELETE FROM customers WHERE id=?').run(f.id));
  assert.equal(f.rows().length, 0);
  assert.equal(f.audit().length, 6);
});

test('非法原因、结案与勿扰分流，拒绝同事、老板、跨公司、跨租户和撤销的会话', async t => {
  const f = setup(t);
  for (const reasonCode of ['lost','dnd','other','invalid',null,['wrong_contact']])
    assert.equal((await f.post({ ...waive, reasonCode }, 400)).code, 'INVALID_ARGUMENT');
  assert.equal((await f.post(waive, 403, f.manager)).code, 'READ_ONLY');
  await f.post(waive, 403, f.boss);
  await f.post(waive, 404, f.seller, f.add('cross', { tenantKey:'elsewhere' }));
  await f.post(waive, 404, f.seller, f.add('corp', { wecom:{ corpId:'outside', memberId:'seller', externalId:'corp' } }));
  const revoked = f.token();
  f.sessions.revoke(revoked);
  await f.raw('/disposition', JSON.stringify(waive), 401, revoked);
  const stale = f.token();
  f.write(db => db.prepare('UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?').run(f.seller.id));
  assert.equal((await f.raw('/disposition', JSON.stringify(waive), 403, stale)).code, 'MOBILE_SALES_REVOKED');
  f.update(l => { l.crmV2.contactRestricted = true; });
  assert.equal((await f.post(waive, 409)).code, 'CONTACT_RESTRICTED');
  for (const terminal of ['lost','won','closed','已结束']) {
    f.update(l => {
      l.crmV2.contactRestricted = false;
      l.crmV2.terminalType = ['lost','won'].includes(terminal) ? terminal : null;
      l.queueOverride = terminal === 'closed' ? 'closed' : '';
      l.stage = terminal === '已结束' ? terminal : '已跟进';
    });
    assert.equal((await f.post(waive, 409)).code, 'CUSTOMER_CLOSED');
  }
  assert.equal(f.audit().length, 0);
});

test('仅真实外部新增或重加换期，转交再转回仍不继承旧处置', async t => {
  const f = setup(t);
  f.fact('first', entry, 'external', 'added');
  await f.post();
  for (const kind of ['duplicate','internal','pending','backfill']) f.fact(kind, '2026-12-09T03:00Z', kind);
  f.fact('unchanged', '2026-12-09T04:00Z', 'external', 'added', 0);
  f.fact('profile', '2026-12-09T04:01Z', 'external', 'profile_updated');
  assert.equal((await f.http(f.path)).customer.disposition.version, 1);
  f.fact('again', '2026-12-09T05:00Z');
  assert.equal((await f.http(f.path)).customer.disposition, null);
  await f.note({ source:'paste', text:'新进线沟通' });
  f.stillWaived();
  await f.post();
  assert.notEqual(f.rows()[0].acquisition_ref, f.rows()[1].acquisition_ref);
  for (const who of [f.manager, f.seller]) {
    f.update(l => {
      l.events.push({ type:'handoff', fromOwner:l.owner, toOwner:{ id:who.id }, at:new Date(f.now()).toISOString() });
      l.owner = { id:who.id, name:who.name };
    });
    assert.equal((await f.http(f.path, { who })).customer.disposition, null);
    await f.post(waive, 200, who);
  }
  assert.equal(new Set(f.rows().map(r => r.owner_relation_version)).size, 3);
});

test('截图仅新增入档恢复，上传、全重复确认、回执重放均不恢复', async t => {
  const f = setup(t, { screenshotFetch:() => Response.json({ choices:[{ message:{ content:JSON.stringify({
    chatPartnerTitle:'测试客户', messages:[{ direction:'outgoing', content:'请问明天方便吗', imageIndex:0 }],
  }) } }] }) });
  function upload(force) {
    const data = new FormData();
    if (force) data.append('forceRecognize','1');
    data.append('images', new Blob([Buffer.from('89504e470d0a1a0a','hex')], { type:'image/png' }), 'test.png');
    return f.raw('/screenshots', data, 200);
  }
  const confirm = batch => f.http(f.path + '/screenshots/confirm', { body:{ pendingBatchId:batch.pendingBatchId } });
  await f.post();
  const first = await upload(false), copy = await upload(true);
  f.stillWaived();
  assert.equal((await confirm(first)).insertedCount, 1);
  f.restored('new_screenshot');
  await f.post();
  await confirm(first);
  assert.equal((await confirm(copy)).insertedCount, 0);
  f.stillWaived();
  assert.equal(f.audit().length, 3);
});

async function review(f, input, duplicate = false) {
  const send = body => f.http(f.path + '/speaker-review', { body });
  const p = await send({ action:'preview', ...input });
  assert.equal(p.duplicate, duplicate);
  f.stillWaived();
  Object.assign(p.lines[0], { name:'顾问', side:'我方' });
  Object.assign(p.lines[1], { name:'客户' + p.version, side:'客户方', primary:true });
  return send({ action:'confirm', token:p.token, version:p.version, ...packSpeakers(p.lines),
    ...(p.recordingId ? { recordingId:p.recordingId } : { ...input, occurredAt:entry }) });
}

test('首次新建 MD 恢复，重复文件和已有 MD 修改说话人不恢复', async t => {
  const f = setup(t), input = { markdown:'甲：你好\n乙：我想了解产品' };
  await f.post();
  const saved = await review(f, input);
  f.restored('new_markdown');
  await f.post();
  assert.equal((await review(f, input, true)).recordingId, saved.recordingId);
  assert.equal((await review(f, { recordingId:saved.recordingId })).version, 3);
  f.stillWaived();
  assert.equal(f.audit().length, 3);
});

function wavFile(sample = 0) {
  return Buffer.concat([Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000','hex'), Buffer.alloc(16000, sample)]);
}

async function desktopUpload(f, wav, occurredAt) {
  const params = new URLSearchParams({ extension:'wav', occurredAt, customerId:f.id });
  const request = new Request('https://offline.example' + recordingUploadPath + '?' + params,
    { method:'POST', headers:{ 'content-type':'audio/wav' }, body:wav });
  const response = await f.core.recordings.handle(request, f.seller.id, 'tenant', 'upload');
  assert.equal(response.status, 202);
  assert.equal((await response.json()).duplicate, false);
}

test('录音仅新文件恢复，重复上传、失败重试、保存转写、说话人纠正不恢复', async t => {
  const segments = ['你好','可以介绍一下吗'].map((text,i) => ({
    text, startSec:i/2, endSec:(i+1)/2, speakerId:String(i), speaker:'未知',
  }));
  const f = setup(t, { transcribe:async () => ({ segments }) });
  const wav = wavFile();
  const upload = status => f.raw('/recordings?extension=wav', wav, status);
  await f.post();
  const { recording:{ recordingId } } = await upload(202);
  f.restored('new_recording');
  await f.post();
  assert.equal((await upload(200)).recording.recordingId, recordingId);
  const audio = f.core.recordings;
  audio.finish(audio.claim(), null, 'TRANSCRIPTION_FAILED');
  const result = await f.http(f.path + '/followups/transcript', { body:{ recordingId, version:0, action:'retry' } });
  assert.equal(result.state, 'queued');
  f.stillWaived();
  audio.finish(audio.claim(), { segments });
  assert.equal(audio.rowsFor(f.lead().body)[0].state, 'ready');
  f.stillWaived();
  await review(f, { recordingId });
  await desktopUpload(f, wav, entry);
  f.stillWaived();
  assert.equal(f.audit().length, 3);
});

test('手写、未接通、改名、标签、画像和计划新增修改不恢复，仅新粘贴恢复', async t => {
  const f = setup(t);
  await f.post();
  await f.note({ source:'note', text:'沟通备忘' });
  await f.note({ source:'paste', text:'拨号', action:'attempt' });
  await f.note({ source:'paste', text:'无人接听', quickTags:['未接通'] });
  f.update(l => { l.name = '新名称'; l.crmV2.tags = ['新标签']; l.crmV2.identity = 'teacher'; });
  f.stillWaived();
  const plan = body => f.http(f.path + '/followups', { body });
  const input = { title:'回访报名问题', kind:'call', day:'2026-12-10', start:'10:30', leadMinutes:10 };
  const created = await plan({ ...input, action:'create', requestId:'plan' });
  const task = created.items.find(item => item.id === created.changedId);
  await plan({ ...input, title:'回访报名日期', action:'edit', requestId:'edit', id:task.id, version:task.version });
  f.stillWaived();
  const paste = { source:'paste', text:'客户：明天可以沟通', idempotencyKey:'new-paste' };
  await f.note(paste);
  f.restored('new_paste');
  await f.post();
  await f.note(paste);
  f.stillWaived();
  assert.equal(f.audit().length, 3);
});

test('自动与手动恢复都只解除处置，保留正式勿扰、非目标和成交或流失', async t => {
  const f = setup(t);
  for (const [i, terminal] of ['won','lost'].entries()) {
    const id = i ? f.add('lost') : f.id;
    await f.post(waive, 200, f.seller, id);
    f.storage.updateCustomer(id, lead => {
      Object.assign(lead.crmV2, { stage:terminal, terminalType:terminal, contactRestricted:true, nonTarget:true });
      lead.stage = i ? '已结束' : '已成交';
      return lead;
    }, { crmV2Written:true });
    const before = f.storage.getCustomer(id);
    await f.http('customers/' + id + '/quick-note', { body:{ version:before.version, source:'paste', text:'已发生的聊天' } });
    f.restored('new_paste');
    const after = f.storage.getCustomer(id).body;
    for (const key of ['stage','terminalType','contactRestricted','nonTarget'])
      assert.equal(after.crmV2[key], before.body.crmV2[key]);
    assert.equal(after.stage, before.body.stage);
  }
  const manual = f.add('manual');
  await f.post(waive, 200, f.seller, manual);
  const before = f.storage.updateCustomer(manual, lead => {
    Object.assign(lead.crmV2, { stage:'lost', terminalType:'lost', contactRestricted:true, nonTarget:true });
    lead.stage = '已结束';
    return lead;
  }, { crmV2Written:true });
  assert.equal((await f.post(resume, 200, f.seller, manual)).status, 'resumed');
  assert.equal(f.audit().at(-1).resume_reason, 'manual_resume');
  assert.deepEqual(f.storage.getCustomer(manual), before);
});

test('审计故障不吞材料也不留下半条恢复记录，关态上传不动处置', async t => {
  const f = setup(t);
  await f.post();
  f.write(db => db.exec(`CREATE TRIGGER fail_audit BEFORE INSERT ON sales_customer_disposition_audit
    BEGIN SELECT RAISE(ABORT,'fixture'); END`));
  await f.note({ source:'paste', text:'合成材料' });
  assert.equal(f.lead().body.events[0].text, '合成材料');
  f.stillWaived();
  f.write(db => db.exec('DROP TRIGGER fail_audit'));
  f.env.DSH_SALES_DISPOSITION = '0';
  await f.note({ source:'paste', text:'关态合成材料' });
  f.stillWaived();
  assert.equal(f.audit().length, 1);
});

test('两条列表路径按原分母跨页计数，已上传标记不挤占未上传，关闭后逐字段一致', async t => {
  const f = setup(t);
  const uploaded = f.add('uploaded');
  f.add('open');
  await f.http('customers/' + uploaded + '/quick-note', { body:{ version:f.storage.getCustomer(uploaded).version,
    source:'paste', text:'已上传' } });
  const paths = ['customers', 'customers?planBucket=all&sort=newest'];
  const read = () => Promise.all(paths.map(p => f.http(p)));
  f.env.DSH_SALES_DISPOSITION = '0';
  const baseline = await read();
  f.env.DSH_SALES_DISPOSITION = '1';
  const marked = await f.post();
  await f.post(waive, 200, f.seller, uploaded);
  for (const [index, list] of (await read()).entries()) {
    assert.deepEqual(list.uploadCounts, baseline[index].uploadCounts);
    const { all, uploaded:count, unuploaded } = list.uploadCounts;
    assert.equal(all, count + unuploaded);
    assert.deepEqual([all, count, unuploaded], [3,1,2]);
    assert.deepEqual(list.dispositionCounts, { waived:1, pendingUnuploaded:1 });
    assert.deepEqual(list.items.find(c => c.id === f.id).disposition, marked.disposition);
    assert.equal(list.items.find(c => c.id === uploaded).disposition.status, 'waived');
    assert.equal(list.items.filter(c => c.disposition === null).length, 1);
    const path = paths[index] + (index ? '&' : '?') + 'uploadState=unuploaded&limit=1';
    const page = await f.http(path);
    assert.ok(page.nextCursor);
    const next = await f.http(path + '&cursor=' + page.nextCursor);
    for (const part of [page,next]) {
      assert.deepEqual(part.uploadCounts, list.uploadCounts);
      assert.deepEqual(part.dispositionCounts, list.dispositionCounts);
    }
  }
  f.env.DSH_SALES_DISPOSITION = '0';
  assert.deepEqual(await read(), baseline);
});

test('同一快照的日报与 4A 原四态、可核对数在处置前后完全一致', async t => {
  const f = setup(t);
  f.office.employeeRoles[f.boss.id].sales = 'admin';
  const actor = actorContext(f.boss.id, 'boss', () => f.boss.id, { tenantId:'tenant' });
  f.fact('entry', entry, 'external', 'added');
  for (const state of ['followed','timePending','attemptOnly']) {
    const at = '2026-12-09T03:00:00Z';
    const customer = f.add(state, { events:[{ type:state === 'attemptOnly' ? 'attempt' : 'follow',
      at, recordedAt:at, occurredAt:at, source:'note', timeEstimated:state === 'timePending',
      employeeId:f.seller.id, text:'合成跟进' }] });
    f.fact(state, entry, 'external', 'added', 1, customer);
  }
  f.fact('start', '2026-12-08T02:00Z', null, 'profile_updated');
  f.fact('end', '2026-12-09T18:00Z', null, 'profile_updated');
  const checkpoint = f.write(db => {
    db.exec(`CREATE TABLE intake_consumer_state(source_key TEXT,instance_epoch TEXT,last_seq INTEGER,last_event_key TEXT,last_prefix_hash TEXT);
      INSERT INTO intake_consumer_state VALUES('default','local',1,'checkpoint','prefix');
      CREATE TABLE intake_consumed_events(seq INTEGER,event_key TEXT);
      INSERT INTO intake_consumed_events VALUES(1,'checkpoint')`);
    return { ...db.prepare('SELECT * FROM intake_consumer_state').get(), observed:f.now() };
  });
  const cohort = () => collectSalesCohort({ storage:f.storage, accounts:f.accounts, actor, explicitBoss:id => id === f.boss.id,
    date:'2026-12-09', at:f.now(), configuredCorps:[f.corp], tenantKey:'tenant', checkpoint,
    customerAccess:createCustomerAccess({ storage:f.storage, configuredCorps:() => [f.corp] }),
    profile:{ daily:{ cutoff:'22:00' }, timezone:'Asia/Shanghai' } });
  const daily = () => makeDailyReport(f.storage.listCustomers().map(r => r.body), [f.seller], '2026-12-09T06:00Z', () => []);
  const original = cohort(), report = daily();
  assert.equal(original.status, 'ok');
  assert.equal(original.total, 4);
  assert.equal(original.total, original.followed + original.timePending + original.attemptOnly + original.noEvidence);
  assert.deepEqual([original.followed, original.timePending, original.attemptOnly, original.noEvidence], [1,1,1,1]);
  assert.equal(report.rows[0].newCustomers, 4);
  for (const { body } of f.storage.listCustomers())
    await f.post({ ...waive, reasonCode:'duplicate_intake' }, 200, f.seller, body.id);
  assert.deepEqual(cohort(), original);
  assert.deepEqual(daily(), report);
});

test('速记响应保留原处置，有效粘贴返回 null，关态完全省略处置字段', async t => {
  const f = setup(t);
  const marked = await f.post();
  const note = { source:'note', text:'手写备忘', idempotencyKey:'handwritten' };
  assert.deepEqual((await f.note(note)).customer.disposition, marked.disposition);
  assert.equal((await f.note({ source:'paste', text:'客户：明早方便' })).customer.disposition, null);
  f.env.DSH_SALES_DISPOSITION = '0';
  for (const input of [{ source:'note', text:'关态备忘' }, note])
    assert.ok(!('disposition' in (await f.note(input)).customer));
});

test('未迁移客户可由本人标记、撤销，仍拦截结案、同事写入和未迁移速记', async t => {
  const f = setup(t);
  f.update(lead => { delete lead.crmV2; });
  const before = f.lead();
  assert.ok(!before.body.crmV2);
  assert.equal((await f.post()).status, 'waived');
  assert.equal((await f.http(f.path)).customer.disposition.status, 'waived');
  assert.equal((await f.post(resume, 403, f.manager)).code, 'READ_ONLY');
  assert.equal((await f.post(resume)).status, 'resumed');
  assert.deepEqual(f.lead(), before);
  const body = { version:before.version, text:'未迁移速记' };
  assert.equal((await f.http(f.path + '/quick-note', { body, status:409 })).code, 'CRM_NOT_MIGRATED');
  for (const extra of [{ stage:'已结束' }, { stage:'已跟进', queueOverride:'closed' }]) {
    f.update(lead => { Object.assign(lead, extra); });
    assert.equal((await f.post(waive, 409)).code, 'CUSTOMER_CLOSED');
  }
  assert.equal(f.audit().length, 2);
});

test('企微离职继承即使主责工号不变也隔离旧处置，事件顺序不影响版本', async t => {
  const f = setup(t);
  const inherited = at => ({ type:'wecom-inherited', at, memberId:f.seller.name, takeoverAt:Date.parse(at) });
  await f.post();
  f.update(lead => { lead.events.unshift(inherited(entry)); });
  assert.equal((await f.http(f.path)).customer.disposition, null);
  assert.equal((await f.post({ ...waive, expectedVersion:0 })).version, 1);
  f.update(lead => { lead.events.unshift(inherited('2026-12-09T04:00:00Z')); });
  assert.equal((await f.http('customers')).items[0].disposition, null);
  const latest = await f.post({ ...waive, expectedVersion:0, note:'本次继承后标记' });
  f.update(lead => { lead.events.reverse(); });
  assert.deepEqual((await f.http(f.path)).customer.disposition, latest.disposition);
  assert.equal(new Set(f.rows().map(row => row.owner_relation_version)).size, 3);
});

test('桌面录音复用同内容不同时间不恢复，全新文件触发 new_recording', async t => {
  const f = setup(t);
  await desktopUpload(f, wavFile(), entry);
  await f.post();
  await desktopUpload(f, wavFile(), '2026-12-09T03:00:00Z');
  f.stillWaived();
  await desktopUpload(f, wavFile(1), '2026-12-09T04:00:00Z');
  f.restored('new_recording');
  assert.equal(f.audit().length, 2);
});
