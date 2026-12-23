import assert from 'node:assert/strict';
import test from 'node:test';
import { validateChatGrade } from '../sales-inbox/chat-grading.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { gradeReview, settleGradeReview } from '../sales-inbox/modules/crm-v2/grade-review.mjs';
import { actionBucket } from '../sales-inbox/modules/crm-v2/view.mjs';
import { recordingUploadPath } from '../sales-inbox/recording-media.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

const friday = '2026-12-04T12:00:00+08:00';
const monday = '2026-12-07T20:00:00+08:00';
const tuesday = '2026-12-08T20:00:00+08:00';

test('模型校验和旧卡读侧取消职业与规模上限，人工等级保留，读侧纠偏不产生降级事件', () => {
  const quote = '价格我知道了，请问定金怎么付？';
  const conversation = [{ ref: 'M1', from: '客户', text: quote }];
  const raw = { grade: 'S', evidence: [{ ref: 'M1', quote }] };
  for (const [identity, scale, grade, nonTarget] of [
    ['teacher', 'unknown', 'S', false], ['single_owner', 'small', 'S', false],
    ['single_owner', 'single', 'S', false], ['unknown', 'unknown', 'S', false],
  ]) {
    const result = validateChatGrade({ ...raw, identity, scale }, conversation);
    assert.deepEqual([result.grade, result.scale, result.nonTarget], [grade, scale, nonTarget]);
    const crm = { sabcGrade: 'S', gradeSource: 'ai', identity, scale, gradeReviewAt: friday };
    const view = gradeReview(crm, friday);
    assert.deepEqual([view.grade, view.nonTarget], [grade, nonTarget]);
    assert.deepEqual(settleGradeReview(crm, friday), { crm });
    const manual = gradeReview({ ...crm, gradeSource: 'manual' }, friday);
    assert.deepEqual([manual.grade, manual.nonTarget], ['S', false]);
  }
});

test('S 跨周末第一个销售工作日待复核，第二个降 A；未来约期冻结 S/A/B', () => {
  const crm = { sabcGrade: 'S', gradeReviewAt: friday };
  assert.equal(gradeReview(crm, '2026-12-06T23:59:59+08:00').reviewDue, false);
  const first = gradeReview(crm, monday);
  assert.deepEqual([first.grade, first.reviewDue], ['S', true]);
  const second = gradeReview(crm, tuesday);
  assert.deepEqual([second.grade, second.reviewDue, second.decayed], ['A', false, '连续 2 个工作日无新依据，S 自动降为 A']);
  for (const grade of ['S', 'A', 'B']) {
    const waiting = { sabcGrade: grade, gradeReviewAt: '2026-11-01T00:00:00Z', nextFollowAt: '2026-12-08T16:00:00Z' };
    const view = gradeReview(waiting, tuesday);
    assert.deepEqual([view.grade, view.reviewDue], [grade, false]);
    assert.strictEqual(settleGradeReview(waiting, tuesday).crm, waiting);
  }
});

test('约期业务日零点重新计时，较晚的新依据优先；B 满七个整天降 C', () => {
  const crm = { sabcGrade: 'A', gradeReviewAt: '2026-11-01T00:00:00Z', nextFollowAt: '2026-12-06T17:00:00Z' };
  assert.equal(gradeReview(crm, monday).reviewDue, false);
  assert.equal(gradeReview(crm, tuesday).reviewDue, true);
  assert.equal(gradeReview(crm, '2026-12-09T20:00:00+08:00').grade, 'B');
  const b = { ...crm, sabcGrade: 'B' };
  for (const [anchor, row] of [['2026-12-06T16:00:00Z', b], [tuesday, { ...b, gradeReviewAt: tuesday }]]) {
    const deadline = Date.parse(anchor) + 7 * 86400000;
    assert.equal(gradeReview(row, deadline - 1).grade, 'B');
    assert.equal(gradeReview(row, deadline).grade, 'C');
  }
});

test('勿扰、未首联、回流、今日跟进和到期按优先级分组，单有来信不进紧急组', () => {
  const facts = { count: 1, lastIncomingAt: monday };
  const crm = { stage: 'contacting', lastTouchAt: '2026-12-06T16:00:00Z' };
  const check = (row, bucket, reason, touched = true, chat = facts) => {
    const result = actionBucket(row, chat, { now: monday });
    assert.deepEqual([result.bucket, result.reason, result.touchedToday], [bucket, reason, touched]);
  };
  for (const nextFollowAt of ['2026-12-07', '2026-12-06']) check({ ...crm, nextFollowAt }, 'P2_WAITING', 'touched_today');
  const returning = { ...crm, gradeSuggestion: { returning: true } };
  check(returning, 'P0_URGENT', 'returning');
  check({ ...returning, stage: 'new' }, 'P0_URGENT', 'never_contacted');
  check({ ...returning, stage: 'new' }, 'P0_URGENT', 'returning', true, { ...facts, firstOutgoingAt: friday });
  check({ ...returning, stage: 'new', contactRestricted: true }, 'P2_WAITING', 'contact_restricted');
  check({ ...crm, lastTouchAt: '2026-12-06T15:59:59.999Z' }, 'P2_WAITING', 'waiting', false);
});

function newCustomer(f, externalId) {
  const id = weComCustomerId(f.corp, externalId);
  f.customer(id, f.seller, { name: '测试客户', stage: '待首联',
    wecom: { corpId: f.corp, externalId, memberId: f.seller.name } });
  return id;
}

async function postMedia(f, path, body, status) {
  const { token } = f.sessions.issue(f.seller.id, { sessionKind: 'sales_wecom', corpId: f.corp, userId: f.seller.name });
  const url = new URL('/sales/m-api/' + path, 'https://offline.example');
  const response = await f.core.routes.get(routeFor(url.pathname).path)(new Request(url, { method: 'POST', body,
    headers: { authorization: 'Bearer ' + token, ...(Buffer.isBuffer(body) && { 'content-type': 'audio/wav' }) } }));
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}

function assertTouch(f, id, source, sourceId, version) {
  const row = f.storage.getCustomer(id), { crmV2, events } = row.body;
  const at = new Date(f.now()).toISOString();
  assert.ok(row.version > version);
  assert.deepEqual([crmV2.stage, crmV2.firstContactAt, crmV2.lastTouchAt, crmV2.lastTouchSource], ['contacting', at, at, source]);
  const touches = events.filter(e => e.type === 'touch');
  assert.equal(touches.length, 1);
  assert.deepEqual([touches[0].source, touches[0].sourceId, touches[0].employeeId, touches[0].at], [source, sourceId, f.seller.id, at]);
}

test('确认截图才记首联；触达写入失败回滚整批；全重复批次不记第二次', async t => {
  const f = fixture(t, { screenshotFetch: () => Response.json({ choices: [{ message: { content: JSON.stringify({
    chatPartnerTitle: '测试客户', messages: [{ direction: 'outgoing', content: '您好，明天方便联系吗', imageIndex: 0 }],
  }) } }] }) });
  const id = newCustomer(f, 'screen'), path = 'customers/' + id + '/screenshots';
  function upload(force = false) {
    const body = new FormData();
    if (force) body.append('forceRecognize', '1');
    body.append('images', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'screen.png');
    return postMedia(f, path, body, 200);
  }
  const version = f.storage.getCustomer(id).version;
  const batch = await upload(), copy = await upload(true);
  assert.equal(f.storage.getCustomer(id).version, version);
  const confirm = (batch, status = 200) => f.http(path + '/confirm', { body: { pendingBatchId: batch.pendingBatchId }, status });
  f.write(db => db.exec("CREATE TRIGGER reject_touch BEFORE UPDATE ON customers BEGIN SELECT RAISE(ABORT, 'touch rollback'); END"));
  await confirm(batch, 500);
  assert.equal(f.storage.getCustomer(id).version, version);
  assert.equal((await f.http('customers/' + id + '/evidence')).messages.length, 0);
  f.write(db => db.exec('DROP TRIGGER reject_touch'));
  const committed = await confirm(batch);
  assert.equal(committed.insertedCount, 1);
  assert.equal(committed.customerVersion, f.storage.getCustomer(id).version);
  assertTouch(f, id, 'screenshot', batch.pendingBatchId, version);
  const saved = f.storage.getCustomer(id);
  f.advance(60000);
  const again = await confirm(copy);
  assert.equal(again.insertedCount, 0);
  assert.equal(again.customerVersion, saved.version); // 每次确认都返回当前版本，全重复不改客户卡
  assert.deepEqual(f.storage.getCustomer(id), saved);
  assert.equal(saved.body.crmV2.gradeReviewAt ?? null, null);
});

for (const platform of ['手机', 'PC']) {
  test(platform + '录音首次入档刷新版本并记首联，重传不重复触达', async t => {
    const f = fixture(t), id = newCustomer(f, 'phone');
    const version = f.storage.getCustomer(id).version;
    const wav = Buffer.concat([Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000', 'hex'), Buffer.alloc(16000)]);
    const occurredAt = new Date(f.now() - 3600000).toISOString();
    const query = new URLSearchParams({ extension: 'wav', occurredAt });
    async function upload(status) {
      if (platform === '手机') return postMedia(f, 'customers/' + id + '/recordings?' + query, wav, status);
      const request = new Request('https://offline.example' + recordingUploadPath + '?' + query + '&customerId=' + id,
        { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav });
      const response = await f.core.recordings.handle(request, f.seller.id, f.seller.feishu_tenant, 'upload');
      assert.equal(response.status, status);
      return response.json();
    }
    if (platform === '手机') {
      f.write(db => db.exec("CREATE TRIGGER reject_touch BEFORE UPDATE ON customers BEGIN SELECT RAISE(ABORT, 'touch rollback'); END"));
      await upload(500);
      assert.equal(f.storage.getCustomer(id).version, version);
      assert.equal(f.core.recordings.rowsFor(f.storage.getCustomer(id).body).length, 0);
      assert.equal(f.core.recordings.claim(), null);
      f.write(db => db.exec('DROP TRIGGER reject_touch'));
    }
    const { recording } = await upload(202);
    assertTouch(f, id, 'recording', recording.recordingId ?? recording.id, version);
    const saved = f.storage.getCustomer(id);
    f.advance(60000);
    await upload(200);
    assert.deepEqual(f.storage.getCustomer(id), saved);
  });
}

test('军师勿扰在模型调用前返回 409 与中文提示，客户详情和证据仍可读', async t => {
  const f = fixture(t), id = newCustomer(f, 'restricted');
  f.storage.updateCustomer(id, lead => ({ ...lead, crmV2: { ...lead.crmV2, contactRestricted: true,
    sabcGrade: 'S', gradeReviewAt: '2026-12-09T10:00:00+08:00' } }));
  const response = await f.http('sidebar/coach', { body: { customerId: id, question: '怎么跟进' }, status: 409 });
  assert.deepEqual(response, { code: 'CONTACT_RESTRICTED', error: '客户已设勿扰，军师不再给主动跟进建议' });
  const { customer } = await f.http('customers/' + id);
  assert.equal(customer.actionBucket.reason, 'contact_restricted');
  assert.equal(customer.grade.reviewDue, true);
  const page = await f.http('customers?bucket=GRADE_UPDATE');
  assert.deepEqual([page.items, page.counts.GRADE_UPDATE], [[], 0]);
  assert.deepEqual((await f.http('customers/' + id + '/evidence')).messages, []);
});

test('列表、目标筛选和详情使用同一身份关，读取旧卡保持数据库版本和原评级', async t => {
  const f = fixture(t), id = newCustomer(f, 'teacher');
  const saved = f.storage.updateCustomer(id, lead => ({ ...lead, crmV2: { ...lead.crmV2,
    identity: 'teacher', gradeSource: 'ai', sabcGrade: 'S', nonTarget: false } }));
  const page = await f.http('customers?grade=S');
  assert.deepEqual(page.items.map(c => [c.id, c.grade.grade, c.grade.nonTarget]), [[id, 'S', false]]);
  assert.deepEqual((await f.http('customers?targetOnly=true')).items.map(c=>c.id),[id]);
  assert.deepEqual((await f.http('customers/' + id)).customer.grade, page.items[0].grade);
  assert.deepEqual(f.storage.getCustomer(id), saved);
});

test('列表卡片带只读 systemTags：状态标在前，旧分类标签附后', async () => {
  const { crmCardView } = await import('../sales-inbox/modules/crm-v2/view.mjs');
  const now = Date.parse('2026-12-10T04:00:00Z');
  const lead = { id: 'WECOM-x', name: 'x', owner: { id: 'p1' }, wecom: { removed: true }, crmV2: { stage: 'new', terminalType: null,
    sabcGrade: 'A', gradeSource: 'ai', identity: 'chain_owner', contactRestricted: true, lastTouchAt: '2026-12-10T02:00:00Z',
    tags: [{ kind: 'custom', value: '自定义' }, { kind: 'product', value: '产品' }, { kind: 'need', value: '招生难' }] } };
  const card = crmCardView(lead, null, { now });
  assert.deepEqual(card.systemTags, ['目标客户', '已删', '勿扰', '今日已跟进', '招生难']);
  const fresh = crmCardView({ ...lead, wecom: {}, crmV2: { ...lead.crmV2, contactRestricted: false, lastTouchAt: null, identity: 'teacher', tags: [] } }, null, { now });
  assert.deepEqual(fresh.systemTags, ['老师', '核实谁拍板、谁付款', '未首联']);
});
