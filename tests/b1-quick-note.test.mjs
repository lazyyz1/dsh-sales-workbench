import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fixture } from './fixtures/b1-mobile.mjs';
import { dateInTimezone } from '../sales-inbox/business-clock.mjs';
import { customerLifecycle } from '../sales-inbox/customer-lifecycle.mjs';
import { createChatGrading } from '../sales-inbox/chat-grading.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import { createCustomerAnalysis } from '../sales-inbox/customer-analysis.mjs';
import { createCustomerDossiers } from '../sales-inbox/customer-dossier.mjs';
import { createGradeSuggestions } from '../sales-inbox/sales-grading.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';

const path = 'customers/lead/quick-note';
const job = f => f.storage.read(db => db.prepare('SELECT generation, due FROM customer_dossier_jobs WHERE lead=?').get('lead'));

test('旧版未接通和显式尝试均不首联、不完成今日约定，接通才推进', async t => {
  const f = fixture(t), { version } = f.customer('lead', f.seller, { stage: '待首联' });
  const first = await f.http(path, { body: { version, text: '', quickTags: ['未接通'] } });
  assert.equal(first.customer.archive.progress,'pending');
  assert.equal(f.core.followup.autoArchiveEligible(f.storage.getCustomer('lead').body),true);
  assert.equal(first.customer.actionBucket.reason, 'never_contacted');
  assert.deepEqual(first.capabilities, { quickNoteAction: 1 });
  assert.deepEqual((await f.http('customers/lead')).capabilities, first.capabilities);
  const lead = f.storage.getCustomer('lead').body;
  assert.equal(customerLifecycle(lead).queueStatus, 'first');
  assert.equal(lead.crmV2.lastAttemptAt, new Date(f.now()).toISOString());
  assert.ok(!lead.crmV2.firstContactAt && !lead.crmV2.lastTouchAt);
  f.advance(1000);
  const body = { version: first.version, text: '', action: 'attempt' };
  assert.equal((await f.http(path, { body: { ...body, nextFollowAt: '2026-12-11' }, status: 400 })).code, 'INVALID_ARGUMENT');
  const next = await f.http(path, { body });
  assert.deepEqual(next.customer.events[0].quickTags, ['未接通']);
  assert.equal(next.customer.nextFollowAt, first.customer.nextFollowAt);
  f.advance(1000);
  const connected = await f.http(path, { body: { version: next.version, text: '', action: 'connected' } });
  assert.deepEqual(connected.customer.events[0].quickTags, ['已接通']);
  assert.equal(connected.customer.stage, 'contacting');
  const at = new Date(f.now()).toISOString();
  const scheduled = f.storage.updateCustomer('lead', row => ({ ...row, nextAt: '2026-12-10', nextStep: '今日回电',
    crmV2: { ...row.crmV2, stage: 'appointed', nextFollowAt: '2026-12-10', nextStep: '今日回电',
      lastTouchAt: '2026-12-09T02:00:00Z' } }));
  f.advance(1000);
  const attempt = await f.http(path, { body: { version: scheduled.version, text: '无人接听', action: 'attempt' } });
  assert.equal(attempt.customer.actionBucket.reason, 'follow_due');
  const after = f.storage.getCustomer('lead').body;
  assert.equal(after.crmV2.firstContactAt, at);
  assert.deepEqual(after.crmV2, { ...scheduled.body.crmV2, lastAttemptAt: new Date(f.now()).toISOString() });
  assert.deepEqual([after.nextAt, after.nextStep], ['2026-12-10', '今日回电']);
});

test('速记先校验动作和标签，正常跟进排期仍核查结案和勿扰', async t => {
  const f = fixture(t), { version } = f.customer('lead');
  for (const input of [{ action: null }, { action: 'call' }, { action: 'attempt', quickTags: ['已接通'] },
    { quickTags: ['未接通', '已接通'] }]) {
    await f.http(path, { body: { version, text: '电话', ...input }, status: 400 });
  }
  const result = await f.http(path, { body: { version, action: 'note', text: '', quickTags: ['已接通'] } });
  assert.equal(result.customer.actionBucket.touchedToday, true);
  for (const [id, extra, code] of [['closed', { stage: '已结束' }, 'CUSTOMER_CLOSED'], ['dnd', { grade: 'D' }, 'CONTACT_RESTRICTED']]) {
    const row = f.customer(id, f.seller, extra);
    const body = { version: row.version, text: '', action: 'attempt', nextFollowAt: '2026-12-10' };
    assert.equal((await f.http('customers/' + id + '/quick-note', { body, status: 400 })).code, 'INVALID_ARGUMENT');
    assert.equal((await f.http('customers/' + id + '/quick-note', { body: { ...body, action: 'connected' }, status: 409 })).code, code);
    assert.equal(f.storage.getCustomer(id).version, row.version);
  }
});

test('速记幂等先验权再重放原详情，版本、日期变化不重写，24 小时后可复用', async t => {
  const f = fixture(t), { version } = f.customer('lead');
  for (const idempotencyKey of ['', null, 1, '字'.repeat(129)]) {
    await f.http(path, { body: { version, text: '速记', idempotencyKey }, status: 400 });
  }
  const body = { version, text: '已约', action: 'connected', idempotencyKey: '字'.repeat(128), nextFollowAt: '2026-12-10' };
  const first = await f.http(path, { body });
  const more = await f.http(path, { body: { version: first.version, text: '另记' } });
  assert.deepEqual(await f.http(path, { body }), first);
  assert.equal((await f.http(path, { who: f.manager, body, status: 403 })).code, 'READ_ONLY');
  for (const change of [{ text: '更改' }, { action: 'note' }, { quickTags: ['嫌贵'] }, { source: 'paste' }, { nextFollowAt: '2026-12-11' }]) {
    assert.equal((await f.http(path, { body: { ...body, ...change }, status: 409 })).code, 'IDEMPOTENCY_KEY_REUSED');
  }
  f.advance(86400000 - 1);
  assert.deepEqual(await f.http(path, { body: { ...body, version: more.version } }), first);
  assert.equal(f.storage.getCustomer('lead').version, more.version);
  assert.equal(job(f).generation, 2);
  f.advance(1);
  const fresh = await f.http(path, { body: { version: more.version, idempotencyKey: body.idempotencyKey, text: '新一天' } });
  assert.equal(fresh.customer.events.length, 3);
});

test('同一幂等键在不同客户、同客户换实际操作人时互不影响', async t => {
  const f = fixture(t), { version } = f.customer('lead');
  const body = { version, text: '第一次', idempotencyKey: '1' };
  await f.http(path, { body });
  f.customer('other');
  await f.http('customers/other/quick-note', { body: { ...body, text: '另一个客户' } });
  const moved = f.storage.updateCustomer('lead', lead => ({ ...lead, owner: { id: f.manager.id, name: f.manager.name },
    wecom: { ...lead.wecom, memberId: f.manager.name } }));
  const next = await f.http(path, { who: f.manager, body: { ...body, version: moved.version, text: '转交之后' } });
  assert.equal(next.customer.events.length, 2);
  assert.equal(next.version, moved.version + 1);
});

test('幂等重试不绕过排期类型校验，回执写入出错时回滚速记和排队', async t => {
  const f = fixture(t), { version } = f.customer('lead');
  const body = { version, text: '跟进', idempotencyKey: 'atomic' };
  f.write(db => db.exec(`CREATE TRIGGER reject_note BEFORE INSERT ON documents
    WHEN NEW.namespace='quick-note-receipts' AND json_type(NEW.body,'$.result')='object'
    BEGIN SELECT RAISE(ABORT,'receipt failed'); END`));
  await f.http(path, { body, status: 500 });
  assert.equal(f.storage.getCustomer('lead').version, version);
  assert.equal(f.core.followup.progressState('lead'),null);
  f.write(db => db.exec('DROP TRIGGER reject_note'));
  const first = await f.http(path, { body });
  assert.equal(job(f).generation, 1);
  await f.http(path, { body: { ...body, nextFollowAt: null }, status: 400 });
  assert.deepEqual(await f.http(path, { body }), first);
});

test('速记接受归一后的 2000 个码点或纯标签，拒绝非法字段且不消耗版本', async t => {
  const f = fixture(t), { version } = f.customer('lead');
  for (const bad of [{}, { text: 1 }, { text: '　' }, { text: '', quickTags: [] }, { text: '字'.repeat(2001) },
    { text: '㍿'.repeat(501) }, { text: '记录', quickTags: null }, { text: '记录', quickTags: '嫌贵' },
    { text: '记录', quickTags: ['嫌贵', '贵'] }, { text: '记录', quickTags: [1] }, { text: '记录', source: null },
    { text: '记录', source: 'chat' }, { text: '记录', actor: '他人' }, { text: '记录', version: '1' },
    { text: '记录', version: -1 }, { text: '记录', version: undefined }]) {
    assert.equal((await f.http(path, { body: { version, ...bad }, status: 400 })).code, 'INVALID_ARGUMENT');
  }
  assert.equal(f.storage.getCustomer('lead').version, version);
  const text = 'A' + '🙂'.repeat(1999);
  const first = await f.http(path, { body: { version, text: '　Ａ' + '🙂'.repeat(1999) + ' ' } });
  const event = first.customer.events[0];
  assert.deepEqual([event.text, event.channel, event.source, event.quickTags], [text, '速记', 'note', []]);
  const tags = ['已核规模', '挖出痛点', '已约时间', '已接通', '嫌贵', '需商量'];
  assert.equal((await f.http(path, { body: { version: first.version, text: '', quickTags: ['挖出痛点','未接通'] },
    status: 400 })).code, 'INVALID_ARGUMENT');
  const next = await f.http(path, { body: { version: first.version, text: '　', quickTags: [...tags, '嫌贵'] } });
  assert.deepEqual(next.customer.events[0].quickTags, tags);
  assert.equal(next.customer.events[0].text, '');
  const dossiers = createCustomerDossiers({ file: join(dirname(f.storage.filename), 'customer-dossiers.json'), readMessages: () => [] });
  assert.ok(dossiers.view(f.storage.getCustomer('lead').body).activities.some(item => item.detail === tags.join('、')));
});

test('粘贴首联、事件、下一次跟进与档案任务同次写入，响应即详情', async t => {
  const f = fixture(t), { version } = f.customer('lead', f.seller, { stage: '待首联' });
  assert.equal((await f.http('customers/lead')).customer.actionBucket.reason, 'never_contacted');
  const at = new Date(f.now()).toISOString();
  const first = await f.http(path, { body: { version, text: '  Ａ方案  ', quickTags: ['已约时间', '已约时间'],
    nextFollowAt: '2026-12-10', source: 'paste' } });
  assert.deepEqual(first, await f.http('customers/lead'));
  assert.equal(first.version, version + 1);
  assert.equal(first.customer.version, first.version);
  assert.deepEqual([first.customer.stage, first.customer.nextFollowAt, first.customer.actionBucket.reason, first.evidenceCoverage],
    ['contacting', '2026-12-10', 'touched_today', 'none']);
  const row = f.storage.getCustomer('lead').body;
  const { id, ...event } = row.events[0];
  assert.ok(id);
  assert.deepEqual(event, { at, occurredAt: at, recordedAt: at, type: 'follow', actor: f.seller.name, employeeId: f.seller.id,
    source: 'paste', channel: '粘贴', workMemberId: 'seller', text: 'A方案', quickTags: ['已约时间'], nextAt: '2026-12-10' });
  assert.deepEqual([row.crmV2.firstContactAt, row.crmV2.lastTouchAt, row.crmV2.lastTouchSource], [at, at, 'quick-note']);
  assert.deepEqual({ ...job(f) }, { generation: 1, due: f.now() + 120000 });
  // 兼容旧数据：即使 stage 仍为 new，也应识别已有的首联时间。
  const reset = f.storage.updateCustomer('lead', lead => ({ ...lead, crmV2: { ...lead.crmV2, stage: 'new' } }));
  assert.equal((await f.http('customers')).items[0].actionBucket.reason, 'touched_today');
  f.advance(2000);
  const second = await f.http(path, { body: { version: reset.version, text: '补充' } });
  assert.equal(second.customer.nextFollowAt, '2026-12-10');
  const latest = f.storage.getCustomer('lead').body;
  assert.equal(latest.crmV2.firstContactAt, at);
  assert.equal(latest.crmV2.lastTouchAt, new Date(f.now()).toISOString());
  assert.deepEqual(latest.events.map(event => event.text), ['补充', 'A方案']);
  assert.equal(job(f).generation, 2);
});

test('下次跟进按上海午夜与真实日期校验，周末可选（与客户状态接口同口径）', async t => {
  const f = fixture(t), { version } = f.customer('lead');
  f.advance(14 * 3600_000); // 上海已是周五 12-11 00:00，UTC 仍是周四。
  for (const nextFollowAt of ['2026-12-10', '2027-02-30',
    '2026-12-11T00:00:00Z', '2026-2-11', '', null, 20261211]) {
    assert.equal((await f.http(path, { body: { version, text: '回访', nextFollowAt }, status: 400 })).code, 'INVALID_ARGUMENT');
  }
  const today = await f.http(path, { body: { version, text: '今天', nextFollowAt: '2026-12-11' } });
  const later = await f.http(path, { body: { version: today.version, text: '下周', nextFollowAt: '2026-12-14' } });
  assert.equal(later.customer.nextFollowAt, '2026-12-14');
  const weekend = await f.http(path, { body: { version: later.version, text: '周六', nextFollowAt: '2026-12-12' } });
  assert.equal(weekend.customer.nextFollowAt, '2026-12-12');
});

test('与 CRM 标签共用版本；只读优先，租户和企业范围生效，勿扰可记', async t => {
  const f = fixture(t), { version } = f.customer('lead', f.seller, { grade: 'D' });
  const tags = await f.http('customers/lead/crm', { body: { version, customTags: ['原标签'] } });
  const body = { version, text: '客户要求暂停主动联系' };
  for (const who of [f.boss, f.manager, f.admin]) {
    assert.equal((await f.http(path, { who, body, status: 403 })).code, 'READ_ONLY');
  }
  for (const [id, extra] of [['foreign', { tenantKey: 'foreign' }], ['different-corp', { wecom: { corpId: 'other' } }]]) {
    f.customer(id, f.seller, extra);
    assert.equal((await f.http('customers/' + id + '/quick-note', { body, status: 404 })).code, 'CUSTOMER_NOT_FOUND');
  }
  const conflict = await f.http(path, { body, status: 409 });
  assert.deepEqual([conflict.code, conflict.version], ['VERSION_CONFLICT', tags.version]);
  const result = await f.http(path, { body: { ...body, version: tags.version } });
  assert.equal(result.customer.contactRestricted, true);
  const dnd = await f.http(path, { body: { version: result.version, text: '想约下周', nextFollowAt: '2026-12-14' }, status: 409 });
  assert.equal(dnd.code, 'CONTACT_RESTRICTED');
  assert.deepEqual(result.customer.customTags, ['原标签']);
  const stale = await f.http('customers/lead/crm', { body: { version: tags.version, customTags: [] }, status: 409 });
  assert.equal(stale.version, result.version);
  assert.equal(job(f).generation, 1);
});

test('两种补记均不进入 SABC、旧初评或统一分析的证据与签名', async t => {
  const f = fixture(t), { version, body: before } = f.customer('lead', f.seller, { stage: '待首联' });
  const folder = dirname(f.storage.filename), workspace = createChatWorkspace({ folder });
  const readMessages = workspace.readMessages;
  const grading = createChatGrading({ storage: f.storage, readMessages, hasModel: () => true });
  const legacy = createGradeSuggestions({ file: join(folder, 'sales-grade-suggestions.json'), readMessages,
    readContext: workspace.readCustomerContext });
  const analysis = createCustomerAnalysis({ folder, now: f.now, dateFor: dateInTimezone, readMessages,
    readContext: workspace.readAnalysisContext, refreshLead: () => f.storage.getCustomer('lead').body,
    model: () => 'fixture', generate: () => assert.fail('速记不应触发模型') });
  const signature = analysis.signature(before), input = grading.analysisInput(before);
  f.write(ensureEvidenceSchema);
  let currentVersion = version;
  for (const source of ['paste', 'note']) {
    const result = await f.http(path, { body: { version: currentVersion, source, text: '客户说预算 10 万，我来拍板', quickTags: ['挖出痛点'] } });
    currentVersion = result.version;
  }
  const lead = f.storage.getCustomer('lead').body;
  assert.deepEqual(grading.analysisInput(lead), input);
  assert.equal(input.requested, false);
  assert.equal(legacy.inspect(lead).followupCount, 0);
  assert.equal(analysis.signature(lead), signature);
  await assert.rejects(analysis.analyze(lead), { status: 422 });
  assert.equal(analysis.status().calls, 0);
  assert.equal(f.storage.read(db => db.prepare('SELECT count(*) AS n FROM evidence_messages').get().n), 0);
  assert.deepEqual(f.storage.doc('chat-grades').entries(), []);
  const oldEvent = { ...lead.events[0], source: undefined, channel: '其他' };
  const ordinary = { ...lead, events: [...lead.events, oldEvent] };
  assert.equal(legacy.inspect(ordinary).followupCount, 1);
  assert.notEqual(analysis.signature(ordinary), signature);
});

test('每人滚动一分钟共 20 次，跨客户和会话累计，429 不写入', async t => {
  const f = fixture(t);
  let left = f.customer('lead').version, right = f.customer('other').version;
  const otherPath = 'customers/other/quick-note';
  for (let i = 0; i < 10; i++) {
    left = (await f.http(path, { body: { version: left, text: '左' } })).version;
    right = (await f.http(otherPath, { body: { version: right, text: '右', source: 'paste' } })).version;
  }
  f.advance(59999);
  const body = { version: left, text: '下一条' };
  assert.equal((await f.http(path, { body, status: 429 })).code, 'RATE_LIMITED');
  assert.equal(f.storage.getCustomer('lead').version, left);
  assert.equal(job(f).generation, 10);
  const separate = f.customer('mine', f.manager);
  await f.http('customers/mine/quick-note', { who: f.manager, body: { ...body, version: separate.version } });
  f.advance(1);
  assert.equal((await f.http(path, { body })).version, left + 1);
});

test('正式速记走真实授权及调度入口，目录校验失败仍在本地建档，重复提交不重复入队',async t=>{
  const f=fixture(t,{cloud:true,feishuTargets:{tenantKey:'tenant',followup:{enabled:true,auto:true,parents:{},space:'100',
    rootNode:'root',allowSalesSelfSelect:false,bitableEnabled:false}}});
  const id='WECOM-'+'f'.repeat(24);
  const path='customers/'+id+'/quick-note';
  const {version}=f.customer(id);
  const body={version,text:'新上传的沟通记录',source:'paste',idempotencyKey:'abc'};
  assert.equal(f.core.followup.configured(),false);
  assert.equal(f.core.followup.automatic(),true);
  const first=await f.http(path,{body});
  assert.equal(first.customer.archive.progress,'pending');
  assert.deepEqual(await f.http(path,{body}),first);
  await f.core.followup.tick();
  const svc=f.core.followup;
  assert.equal(svc.source.files.entries().length,1);
  assert.equal(svc.source.tasks.entries().length,1);
  assert.equal(svc.source.versions.entries().length,1);
  assert.equal(svc.source.outbox.entries()[0][1].phase,'queued');
  await f.http(path,{who:f.manager,body,status:403});
  assert.equal(svc.source.files.entries().length,1);
});
