import { uploadMobileClips } from '../mobile-client/src/recording-logic.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { reminderAction, taskButtons } from '../mobile-client/src/pages/chat-composer.js';
import { chatRows, chatFiles } from '../mobile-client/src/pages/chat-timeline.js';
import { chatPlanOrder, chatPlanSummary } from '../mobile-client/src/pages/chat-workspace.js';
import { followupMutation } from '../mobile-client/src/followups.js';
import { createEvidenceList } from '../mobile-client/src/evidence-logic.js';
import { fixture } from './fixtures/b1-mobile.mjs';

const today = '2026-12-10';
const call = { id: 'c', kind: 'call', state: 'open', bucket: 'soon', day: today, start: '10:30' };
const paper = { id: 'p', kind: 'paper', state: 'open', bucket: 'free', day: today, start: null };
const data = { serverNow: '2026-12-10T02:00:00Z', canEdit: true, items: [call, paper] };

test('同日未定时资料和回电按动作链展示，不改写原任务或跨过已超时任务', () => {
  assert.equal(chatPlanSummary(data), '发资料 → 10:30 回电');
  assert.equal(data.items[0], call);
  const late = { ...call, bucket: 'late' };
  assert.deepEqual(chatPlanOrder([late, paper]), [late, paper]);
  assert.ok(chatPlanSummary({ ...data, items: [{ ...call, state: 'review' }] }).includes('待确认'));
  assert.equal(chatPlanSummary({ ...data, items: [call, { ...paper, state: 'done' }] }), '10:30 回电');
});
test('手机端的待确认提示不会被前两条在办任务挡住',()=>{
  assert.equal(chatPlanSummary({...data,items:[call,paper,{...call,id:'r',state:'review'}]}),'发资料 → 10:30 回电 · 待确认 1');
});

test('改提醒只编辑唯一可改的计划，多个目标先选，未采纳建议不得直接改成预约', () => {
  assert.deepEqual(reminderAction(data), { label: '改提醒', task: null, intent: 'select' });
  assert.deepEqual(reminderAction({ ...data, items: [call, { ...paper, readOnly: true }] }),
    { label: '改提醒', task: call, intent: 'edit' });
  assert.deepEqual(reminderAction({ ...data, items: [{ ...call, state: 'review' }] }),
    { label: '设提醒', task: null, intent: 'create' });
});

test('底框结果只绑定唯一可操作的资料或通话，多项同类需点选且不混入文字任务、候选和同事客户', () => {
  assert.deepEqual(taskButtons(data), { call, paper, ambiguous: false });
  assert.deepEqual(taskButtons({ ...data, items: [call, { ...call, id: 'c2' }, paper] }), { call: null, paper, ambiguous: true });
  const none = { call: null, paper: null, ambiguous: false };
  assert.deepEqual(taskButtons(data, true), none);
  assert.deepEqual(taskButtons({ ...data, canEdit: false }), none);
  assert.deepEqual(taskButtons({ ...data, restriction: 'stop' }), none);
  assert.deepEqual(taskButtons({ ...data, restriction: 'text' }), { call: null, paper, ambiguous: false });
  for (const patch of [{ state: 'review' }, { state: 'hold' }, { state: 'retry' }, { state: 'cancel' },
    { origin: 'legacy' }, { readOnly: true }, { kind: 'message' }]) {
    assert.deepEqual(taskButtons({ ...data, items: [{ ...call, ...patch }] }), none);
  }
});

test('聊天与附件使用同一份分页证据，原图和音频只在选择后读取，两个转写片段归入同次通话', async () => {
  const recording = { recordingId: 'rec', occurredAt: '2026-12-10T01:30:00Z', mediaUrl: '/media' };
  const image = { occurredAt: '2026-12-10T01:25:00Z', id: 1, direction: 'incoming', imageUrl: '/image' };
  const calls = [];
  const evidence = createEvidenceList(async path => {
    calls.push(path);
    return { recordings: [recording], messages: [
      { ...image, id: 4, occurredAt: '2026-12-10T01:35:00Z' },
      { id: 3, recordingId: 'rec', content: '客户' },
      { id: 2, recordingId: 'rec', content: '销售' }, image,
    ] };
  }, 'A', new AbortController().signal);
  assert.deepEqual(calls, []);
  await Promise.all([evidence.load(), evidence.load()]);
  const entries = chatRows(evidence.state);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].id, 1);
  assert.deepEqual(entries[1].lines.map(row => row.id), [2, 3]);
  assert.equal(entries[2].id, 4);
  assert.equal(chatFiles(evidence.state).length, 2);
  assert.deepEqual(calls, ['/customers/A/evidence?limit=30']);
});

test('用离线真实接口走双任务，发资料不清除回电，未接通不虚增今日完成人数或发起客户消息', async t => {
  const f = fixture(t), original = f.customer('chat-client');
  const path = 'customers/chat-client/followups';
  for (const [requestId, kind, start] of [['rec1', 'call', '10:30'], ['rec2', 'paper', null]]) {
    await f.http(path, { body: followupMutation(null, 'create', { title: kind, day: today, kind, start }, requestId) });
  }
  const actions = taskButtons(await f.http(path));
  const result = await f.http(path, { body: followupMutation(actions.paper, 'sent', {}, 'sent') });
  assert.equal(taskButtons(result).call.id, actions.call.id);
  assert.equal(taskButtons(result).paper, null);
  await f.http(path, { body: followupMutation(actions.call, 'miss', {}, 'miss') });
  const queue = await f.http('customers/followups');
  assert.equal(queue.counts.retry, 1);
  assert.equal(queue.today.totalPeople, 1);
  assert.equal(queue.today.donePeople, 0);
  assert.deepEqual(f.storage.getCustomer('chat-client'), original);
});
test('手机同时选多段录音，串行上传，失败只重试原文件，频率受限时保留未开始的录音',async()=>{
  const signal=new AbortController().signal;
  const files=['第一通.ogg','课表.mp3','第三通.m4a'].map(name=>new File(['test'],name));
  const sent=[];
  let active=0;
  const request=async(path,{body})=>{
    assert.equal(active++,0);
    sent.push(body.name);
    assert.match(path,/customers\/one\/recordings\?extension=/);
    await Promise.resolve(); active--;
    if(sent.length===2) throw new Error('离线');
    return {recording:{recordingId:body.name}};
  };
  const {failed,saved}=await uploadMobileClips({files,id:'one',signal,request});
  assert.deepEqual(saved.map(r=>r.recording.recordingId),[files[0].name,files[2].name]);
  assert.deepEqual(failed.map(r=>r.file),[files[1]]);
  await uploadMobileClips({files:failed.map(r=>r.file),id:'one',signal,request});
  assert.deepEqual(sent,[...files.map(f=>f.name),files[1].name]);
  let n=0;
  const limited=await uploadMobileClips({files,id:'one',signal,request:async()=>{
    n++;throw Object.assign(new Error('次数已满'),{status:429});
  }});
  assert.equal(n,1);
  assert.deepEqual(limited.failed.map(row=>row.file),files);
  await assert.rejects(uploadMobileClips({files,id:'one',signal,request:async()=>{
    throw Object.assign(new Error('仅查看'),{status:403});
  }}),{status:403});
  await assert.rejects(uploadMobileClips({files:Array(7).fill(files[0]),signal,id:'one',request}),/6 段/);
});
