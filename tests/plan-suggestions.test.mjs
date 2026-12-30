import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestPlans } from '../sales-inbox/modules/mobile-api/plan-suggestions.mjs';

const now = Date.parse('2026-12-12T15:00:00+08:00');
const at = '2026-12-12T14:51:00+08:00';
const shot = (content, overrides = {}) => ({ id: 'shot1', customerId: 'c', content, direction: 'incoming',
  source: 'screenshot_vlm', occurredAt: at, observedAt: at, version: 2, timeEstimated: 0, ...overrides });
const run = (messages, options) => suggestPlans({ customerId: 'c', messages, now, ...options });
const time = row => [row.kind, row.day, row.start, row.end, row.leadMinutes];

test('确切拒电话约束计划，临时不便、转述、问句和待核时间不能变为永久限制', () => {
  for (const line of ['销售工作台不要电话联系','请别再给我打电话','只接受文字'])
    assert.equal(run([shot(line)]).restriction,'text',line);
  for (const line of ['我今天不方便打电话','朋友说不要电话联系','现在开会别打电话','不要打电话给他','是不是不要打电话？'])
    assert.equal(run([shot(line)]).restriction,null,line);
  assert.equal(run([shot('不要电话联系',{timeEstimated:1})]).restriction,null);
  assert.equal(run([shot('请不要再联系我。资料能退款吗？')]).restriction,'stop');
  assert.equal(run([shot('今天在开会。以后不要电话联系。')]).restriction,'text');
  assert.equal(run([shot('请别再给我推荐AI课程')]).refused.includes('ai课程'),true);
  const blocked=shot('销售工作台不要电话联系');
  const later=shot('现在可以打电话',{id:'replied',occurredAt:'2026-12-12T06:56:00Z'});
  assert.equal(run([blocked,{...later,direction:'outgoing'}]).restriction,'text');
  assert.equal(run([blocked,{...later,timeEstimated:1}]).restriction,'text');
  assert.equal(run([blocked,{...later,occurredAt:at}]).restriction,'text');
  assert.equal(run([later,blocked]).restriction,null);
  assert.equal(run([shot('请不要再联系我'),later]).restriction,'stop');
});

test('同一截图的资料和回电分别待采纳，未定时资料不借电话时间，引用可追溯', () => {
  const text = '麻烦把四校区的试点排期表发我一份，先给教务主任看看。今天 15:30 到 16:00 之间给我打电话，确认一下老师时间。';
  const { items } = run([shot(text)]);
  assert.deepEqual(items.map(time), [['paper', null, null, null, null], ['call', '2026-12-12', '15:30', '16:00', 10]]);
  for (const row of items) {
    assert.equal(row.sourceId, 'shot1');
    assert.equal(row.sourceVersion, 2);
    assert.equal(row.state, 'review');
    assert.equal(row.origin, 'evidence');
    assert.ok(text.includes(row.quote));
  }
  assert.notEqual(items[0].id, items[1].id);
  assert.match(items[0].title, /排期表/);
});
test('自动电话转写只提供可人工核实的时间，未确认前不产生回电时刻，拒绝或时间不清不预填',()=>{
  const rows=text=>run([],{recordings:[{id:'voice',state:'ready',occurredAt:at,uploadedAt:at,
    editor:'system',transcriptVersion:1,transcript:{segments:[{speaker:'客户',startSec:0,text}]}}]}).items;
  const [likely]=rows('明天下午两点半回电');
  assert.deepEqual(time(likely),['check',null,null,null,null]);
  assert.deepEqual(time(likely.proposed),['call','2026-12-13','14:30',null,10]);
  assert.equal(likely.proposed.sourceDay,'2026-12-12');
  assert.ok(!rows('明天大概下午三点给我回电')[0]?.proposed);
  assert.ok(!rows('不要再联系我，明天下午四点别打电话').some(it=>it.proposed));
});
test('分两条消息约回电，时间与动作同人、同批、相邻且唯一才共同提取',()=>{
  const timeRow=shot('明天下午三点半',{id:'time',batchId:'a'});
  const ask=shot('给我回个电',{id:'ask',batchId:'a',occurredAt:'2026-12-12T14:52:00+08:00'});
  const result=run([timeRow,ask]).items[0];
  assert.deepEqual(time(result),['call','2026-12-13','15:30',null,10]);
  assert.equal(result.timeQuote,timeRow.content);
  assert.equal(result.timeLink.sourceId,'time');
  assert.equal(result.quote,ask.content);
  assert.equal(run([timeRow,ask],{now:Date.parse('2026-12-13T16:00:00+08:00')}).items[0].id,result.id);
  for (const change of [{direction:'outgoing'},{batchId:'b'},{timeEstimated:1},{source:'wecom_archive'},
    {content:'明天下午三点半好像有别的事'},{occurredAt:'2026-12-12T13:52:00+08:00'}]) {
    assert.equal(run([{...timeRow,...change},ask]).items[0].start,null);
  }
  const dual=run([timeRow,ask,shot('后天下午四点',{batchId:'a',id:'alt',occurredAt:'2026-12-12T14:53:00+08:00'})]);
  assert.equal(dual.items[0].start,null);
  const conflicting=run([shot('发我课程表',{batchId:'a',id:'first',occurredAt:'2026-12-12T14:50:00+08:00'}),timeRow,ask]);
  assert.ok(conflicting.items.every(i=>!i.start));
});

test('同句两个动作和分句时间分别挂到正确动作，日期不被覆盖，原话标点不重写', () => {
  const row = shot('明天15:00发课表然后16:00给我打电话');
  assert.deepEqual(run([row]).items.map(time), [
    ['paper', '2026-12-13', '15:00', null, 10], ['call', '2026-12-13', '16:00', null, 10],
  ]);
  const content = '明天15:00, 给我回电。后天16:00，给我回电。';
  const { items } = run([shot(content, { source: 'wecom_archive', timeEstimated: null })]);
  assert.equal(items.length, 2);
  assert.notEqual(items[0].id, items[1].id);
  assert.ok(items.every(item => content.includes(item.quote)));
  assert.deepEqual(items.map(row => row.day), ['2026-12-13', '2026-12-14']);
});

test('发生日按上海日历计算，周、跨月、中文区间、日期与钟点分别处理', () => {
  const when = (content, occurredAt = at) => time(run([shot(content, { occurredAt })]).items[0]);
  assert.deepEqual(when('明天下午两点半到四点给我电话', '2026-12-11T16:15:00.000Z'),
    ['call', '2026-12-13', '14:30', '16:00', 10]);
  assert.deepEqual(when('下周一 09:30 回电'), ['call', '2026-12-14', '09:30', null, 10]);
  assert.deepEqual(when('今天发份资料'), ['paper', '2026-12-12', null, null, null]);
  assert.deepEqual(when('12月31日 16:30 给我打电话'), ['call', '2026-12-31', '16:30', null, 10]);
  assert.equal(run([shot('明早 09:00 给我电话', { occurredAt: '2026-12-31T22:00:00+08:00' })],
    { now: Date.parse('2026-12-31T22:01:00+08:00') }).items[0].day, '2027-01-01');
});

test('估计、来源不可靠、时间冲突、过期、方向未知都只留内部核对，不做预约', () => {
  for (const message of [shot('明天15:30给我电话', { timeEstimated: 1 }),
    shot('明天15:30给我电话', { timeEstimated: null }), shot('明天15:30给我电话', { direction: 'unknown' }),
    shot('明天15:30给我电话', { occurredAt: '2026-12-10T14:00:00Z', observedAt: at }),
    shot('下周再看'), shot('今天15:30或16:00打电话'), shot('明天26:10回电'), shot('明天下午给我打电话'),
    shot('2月30号 16:30 给我打电话'), shot('3:30给我电话'), shot('大概15:30给我电话'), shot('下个月15:30给我电话')]) {
    const [item] = run([message]).items;
    assert.deepEqual(time(item), ['check', null, null, null, null], message.content);
    assert.equal(item.change, undefined);
  }
});

test('勿扰和等待只采信客户原话，旧图和普通问候不解禁。文字渠道保留允许的资料', () => {
  const request = shot('今天15:30回电');
  const next = content => shot(content, { id: 'later', occurredAt: '2026-12-12T06:59:00Z' });
  for (const [text, mode] of [['不要再联系我了', 'stop'], ['等我联系你', 'wait'], ['我主动联系你', 'wait']]) {
    const result = run([next(text), request, shot('你好', { id: 'hi', occurredAt: '2026-12-12T07:00:00Z' })]);
    assert.equal(result.restriction, mode);
    assert.equal(result.restrictionSource.sourceId, 'later');
    assert.equal(result.items.length, 0);
  }
  const text = run([request, next('别打电话，资料发我就好')]);
  assert.equal(text.restriction, 'text');
  assert.deepEqual(text.items.map(row => row.kind), ['paper']);
  assert.equal(run([request], { contactRestricted: true }).items.length, 0);
  for (const direction of ['outgoing', 'unknown']) {
    assert.equal(run([shot('不要再联系', { direction })]).restriction, null);
  }
});

test('改约和取消带上具体动作，避免产生永久禁电。无改口时保留独立资料', () => {
  const change = shot('今天不用打了，明天下午两点给我打吧。');
  const { items: [item], restriction } = run([change]);
  assert.equal(restriction, null);
  assert.deepEqual(time(item), ['call', '2026-12-13', '14:00', null, 10]);
  assert.equal(item.change, 'reschedule');
  assert.equal(run([shot('取消回电')]).items[0].change, 'cancel');
  assert.equal(run([shot('资料不用发了')]).items[0].change, 'cancel');
  assert.equal(run([shot('明天资料改到15:00发我')]).items[0].kind, 'paper');
  assert.deepEqual(run([shot('今天发份师资介绍，今天发份排期表')]).items.map(i => i.title), ['发送师资介绍', '发送排期表']);
});

test('唯一的旧约被更新建议替代，旧图晚到及改约窗口结束都不会把旧提醒重新放回', () => {
  const first = shot('请发排期表。明天上午十点打电话', { observedAt: '2026-12-12T07:00:00Z' });
  const later = shot('明天上午十点的电话改到今天下午四点', { id: 'new', occurredAt: '2026-12-12T06:58:00Z' });
  const { items, sourceIds } = run([later, first]);
  assert.equal(sourceIds.length, 3);
  assert.deepEqual(items.map(row => row.kind), ['paper', 'call']);
  assert.equal(items[1].change, 'reschedule');
  assert.equal(items[1].day, '2026-12-12');
  assert.equal(items[1].start, '16:00');
  const next = run([first, later], { now: Date.parse('2026-12-12T16:05:00+08:00') });
  assert.deepEqual(next.items.map(row => row.kind), ['paper', 'check']);
  assert.equal(next.items[1].changeKind, 'call');
  assert.equal(next.items[1].id, items[1].id);
  const untrusted = run([first, { ...later, timeEstimated: 1 }]);
  assert.deepEqual(untrusted.items.map(row => row.kind), ['paper', 'call', 'check']);
  assert.equal(untrusted.items[2].change, undefined);
});

test('不同资料和多个相似约定不擅自选一个替换，保留原安排供销售确认', () => {
  const initial = shot('请发排期表。请发师资介绍。明天上午十点回电。后天上午十点回电。');
  const change = shot('排期表改到明天发。电话改到明天下午两点。', { id: 'new', occurredAt: '2026-12-12T06:58:00Z' });
  const { items } = run([change, initial]);
  assert.equal(items.filter(row => row.kind === 'call').length, 3);
  assert.equal(items.filter(row => row.title === '发送排期表').length, 1);
  assert.equal(items.find(row => row.title === '发送排期表').day, '2026-12-13');
  assert.equal(items.find(row => row.title === '发送师资介绍').sourceId, 'shot1');
});

test('重复材料按来源时点及事项归并，异日同文保留不同 id，撤销或跨客不参与', () => {
  const message = Object.freeze(shot('明天16:00给我打电话'));
  const copy = { ...message, id: 'shot2' };
  const result = run([message, copy, { ...message, id: 'x', customerId: 'other' }, { ...message, id: 'y', revokedAt: at }]);
  assert.equal(result.items.length, 1);
  assert.deepEqual(result, run([copy, message]));
  assert.notEqual(run([{ ...message, id: 'another', occurredAt: '2026-12-11T06:51:00Z' }]).items[0].id, result.items[0].id);
  assert.deepEqual(run([shot('资料已发给您了', { direction: 'outgoing' }), shot('电话打完了')]).items, []);
  assert.equal(run([shot('我明天16:00给您回电', { direction: 'outgoing' })]).items[0].kind, 'call');
});

test('转写需核对说话人与实际时间，按录音和段号溯源。自动转写不触发限制', () => {
  const rec = { id: 'r1', customerId: 'c', state: 'ready', occurredAt: at, uploadedAt: at,
    editor: 'seller', manualCallId: 'call1', transcriptVersion: 3,
    transcript: { segments: [{ speaker: '客户', startSec: 11, text: '明天15:00给我打电话' }] } };
  const check = override => run([], { recordings: [{ ...rec, ...override }] });
  const [item] = check().items;
  assert.equal(item.sourceId, 'recording:r1:0');
  assert.equal(item.sourceVersion, 3);
  assert.equal(item.sourceAt, '2026-12-12T06:51:11.000Z');
  assert.deepEqual(time(item), ['call', '2026-12-13', '15:00', null, 10]);
  for (const override of [{ editor: 'system' }, { manualCallId: null },
    { transcript: { segments: [{ speaker: 'speaker_1', text: '明天15:00给我打电话' }] } }]) {
    assert.equal(check(override).items[0].kind, 'check');
  }
  const uncertain = check({ editor: 'system', transcript: { text: '不要再联系我' } });
  assert.equal(uncertain.restriction, null);
  assert.equal(uncertain.items[0].kind, 'check');
  assert.deepEqual(check({ revokedAt: at }).items, []);
  assert.deepEqual(check({ state: 'running' }).items, []);
});

test('省略今天仅按可靠发言日补明确钟点，到点退为核对且不丢依据', () => {
  for (const text of ['15:30给我电话','我下午三点半有空 可以打电话']) {
    const [item] = run([shot(text)]).items;
    assert.deepEqual(time(item), ['call','2026-12-12','15:30',null,10]);
    assert.equal(item.sourceDay, item.day);
    assert.equal(item.hasIssue, false);
    const expired = run([shot(text)], {now:now + 30*60000});
    assert.equal(expired.items[0].hasIssue,true);
    assert.ok(expired.sourceIds.includes(item.id));
    assert.equal(expired.quotes.get(item.id),text);
    for (const overrides of [{timeEstimated:1},{direction:'unknown'},{occurredAt:'2026-12-12T15:30:00+08:00'}])
      assert.equal(run([shot(text,overrides)]).items[0].kind,'check');
  }
  const row=shot('今天15:30回电');
  const [item]=run([row]).items;
  const stop=run([row,shot('勿扰',{id:'stop'})]);
  assert.equal(stop.quotes.get(item.id),row.content);
  assert.ok(stop.sourceIds.includes(item.id));
});
