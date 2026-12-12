import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followupRecommendation } from '../sales-inbox/followup-recommendation.mjs';
import { businessDate } from '../sales-inbox/sales-daily.mjs';

const at = (day, clock = '10:00') => day + 'T' + clock + ':00+08:00';
const msg = (id, direction, date, text, extra = {}) => ({ id, direction, at: at(date), text, ...extra });
const customer = msg('question', 'incoming', '2026-11-22', '请问这个项目的费用怎么结算？');
const outreach = msg('send', 'outgoing', '2026-11-23', '想确认你更关心哪种合作方式？');
const now = Date.parse(at('2026-11-25', '16:00'));
const analyze = (messages, picture = {}, lead = {}) => followupRecommendation({
  lead, messages, picture: { contact: { canFollow: true }, ...picture }, dateFor: businessDate, now,
});

test('concrete inquiry followed by a silent thread gets one dated activation suggestion with original evidence', () => {
  const advice = analyze([customer, outreach, { ...outreach, id: 'same-day', at: at('2026-11-23', '16:31') }]);
  assert.equal(advice.state, 'activate');
  assert.equal(advice.days, 2);
  assert.equal(advice.attempts, 1);
  assert.deepEqual(advice.time, { date: '2026-11-26', type: 'activation' });
  assert.match(advice.blocker,/客户问了「价格和收费」，还没答清/);
  assert.deepEqual(advice.evidence.map(entry => entry.id), ['question', 'same-day']);
});
test('multiple unanswered contact days are a review-only recommendation, silence alone never qualifies as PASS', () => {
  const advice = analyze([outreach, msg('retry', 'outgoing', '2026-11-24', '您还需要资料吗？')]);
  assert.equal(advice.state,'watch');
  assert.equal(advice.attempts,2);
  assert.deepEqual(advice.time,{date:'2026-12-08',type:'review'});
  assert.match(advice.blocker,/客户还没说卡在哪/);
});
test('customer deferral and explicit refusal stay distinct and neither schedules automatic outreach', () => {
  const delayed = analyze([customer, { ...outreach, direction:'incoming', text:'我先留意一下，等后面时间合适的时候再咨询。' }]);
  assert.equal(delayed.state,'watch');
  assert.equal(delayed.time.type,'review');
  const explicit = analyze([customer, { ...outreach, direction:'incoming', text:'这个不适合我，不打算合作。' }]);
  assert.equal(explicit.state,'pass');
  assert.equal(explicit.time,undefined);
  assert.equal(explicit.evidence[0].id,'send');
});
test('customer phone preference is not a deferral and stopping contact beats saved appointments', () => {
  const latest = { ...outreach, direction:'incoming', text:'暂时不方便电话，问下你们怎么结算？' };
  assert.equal(analyze([customer, latest]).state,'reply');
  const actions = [{ type:'appointment', state:'pending', at:at('2026-11-27','15:00'), text:'已确认沟通' }];
  const planned = analyze([customer, outreach],{actions});
  assert.equal(planned.time.type,'appointment');
  assert.equal(planned.time.at,actions[0].at);
  assert.equal(analyze([customer, {...latest,text:'不要再联系我。'}],{actions}).state,'pass');
  assert.equal(analyze([customer, outreach],{contact:{canFollow:false},actions}).time,undefined);
});
test('media replies and newer phone records prevent a false silence classification', () => {
  const media = msg('voice','incoming','2026-11-24','[非文本消息]',{kind:'placeholder'});
  const reply = analyze([customer,outreach,media]);
  assert.equal(reply.state,'reply');
  assert.equal(reply.days,undefined);
  const manual = analyze([customer,outreach], {}, { events: [{ type:'follow', id:'call', occurredAt:at('2026-11-24'), text:'电话沟通后客户会补充使用人数' }] });
  assert.match(manual.label,/看一下你补记的跟进/);
  assert.equal(manual.time,undefined);
  assert.equal(manual.days,undefined);
  assert.equal(analyze([msg('system','incoming','2026-11-24','我已经添加了你，现在我们可以开始聊天。')]).state,'unknown');
});
