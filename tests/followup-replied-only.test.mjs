import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createCustomerFollowup, customerReplied, followupWorth, qualifiesForAutoDossier } from '../sales-inbox/customer-followup.mjs';
import { businessDate } from '../sales-inbox/sales-daily.mjs';
import { msg, owner, baseAt } from './fixtures/followup-data.mjs';

const lead = (id, enteredAt) => ({ id, name: id, owner, events: [], stage: '已跟进', enteredAt });

function service(t, { leads, chats, auto = true, limit = 10, intents = {} }) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-followup-replied-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = Date.parse(baseAt);
  const followup = createCustomerFollowup({ storage: initializeWorkbench(dir), now: () => now, dateFor: businessDate,
    getLead: id => leads.find(row => row.id === id) || null, listLeads: () => leads,
    readMessages: row => chats[row.id] || [], dossierFor: () => ({ fields: {} }),
    analysisFor: row => (row.id in intents ? { portrait: { intent: intents[row.id] } } : { portrait: { intent: '高' } }),
    readTarget: () => (auto ? { auto: true } : null), autoEnrollLimit: limit });
  return { followup, advance: ms => { now += ms; }, enrolled: () => leads.filter(row => followup.source.files.get(row.id)?.enrolled).map(row => row.id) };
}

test('a reply means the customer sent at least one message with text', () => {
  assert.equal(customerReplied([msg('a', '你好，我们是机构')]), true);
  assert.equal(customerReplied([msg('a', '先发您资料', 'outgoing')]), false);
  assert.equal(customerReplied([msg('a', '   ')]), false);
  assert.equal(customerReplied([]), false);
  assert.equal(customerReplied(undefined), false);
});

test('customers who never replied get no followup file', async t => {
  const leads = [lead('replied', '2026-11-25T10:00:00+08:00'), lead('greeted-only', '2026-11-25T11:00:00+08:00'), lead('silent', '2026-11-25T12:00:00+08:00')];
  const env = service(t, { leads, chats: {
    replied: [msg('r1', '你好，想了解一下课程合作'), msg('r3', '我们是做少儿编程的'), msg('r2', '好的，发您资料', 'outgoing')],
    'greeted-only': [msg('g1', '您好，我是销售顾问', 'outgoing')],
  } });
  await env.followup.tick();
  assert.deepEqual(env.enrolled(), ['replied']);
});

test('automatic enrollment is paced and switched off with the automatic setting', async t => {
  const leads = ['a', 'b', 'c'].map((id, i) => lead(id, '2026-11-2' + (i + 1) + 'T10:00:00+08:00'));
  const chats = Object.fromEntries(leads.map(row => [row.id, [msg(row.id + '-1', '想问一下价格多少？')]]));
  const env = service(t, { leads, chats, limit: 2 });
  await env.followup.tick();
  assert.deepEqual(env.enrolled().sort(), ['b', 'c'], 'newest customers first, at most the limit per scan');
  await env.followup.tick();
  assert.equal(env.enrolled().length, 2, 'no new scan before the interval');
  env.advance(5 * 60000);
  await env.followup.tick();
  assert.deepEqual(env.enrolled().sort(), ['a', 'b', 'c']);

  const off = service(t, { leads, chats, auto: false });
  await off.followup.tick();
  assert.deepEqual(off.enrolled(), []);
});

test('a followup file needs real conversation and a valuable AI verdict, not just any reply', () => {
  const talk = (...texts) => texts.map((text, i) => msg('m' + i, text));
  const high = { portrait: { intent: '高' } };
  assert.deepEqual(followupWorth({ messages: [msg('o', '您好', 'outgoing')], analysis: high }), { ok: false, reason: '客户还没回过话' });
  assert.equal(followupWorth({ messages: talk('你好', '好的', '[微笑]'), analysis: high }).reason, '客户只有寒暄，没有实际内容');
  assert.equal(followupWorth({ messages: talk('我是机构老师'), analysis: high }).reason, '客户说得太少');
  assert.equal(followupWorth({ messages: talk('课程合作怎么收费？'), analysis: high }).ok, true, 'one concrete question is enough');
  const real = talk('我们是做少儿编程的机构', '想了解课程合作');
  assert.deepEqual(followupWorth({ messages: real, analysis: null }), { ok: false, reason: 'AI 还没分析这位客户', wait: true });
  assert.equal(followupWorth({ messages: real, analysis: { portrait: { intent: '低' } } }).reason, '意向较低');
  assert.equal(followupWorth({ messages: real, analysis: { portrait: { intent: '未知' } }, grade: 'C' }).ok, false);
  assert.equal(followupWorth({ messages: real, analysis: { portrait: { intent: '中' } } }).ok, true);
  assert.equal(followupWorth({ messages: real, analysis: { portrait: { intent: '低' } }, grade: 'B' }).ok, true, 'a S/A/B grade keeps the file');
});

test('low-intent and small-talk customers wait until the AI verdict improves', async t => {
  const leads = [lead('keen', '2026-11-25T10:00:00+08:00'), lead('cold', '2026-11-25T11:00:00+08:00'), lead('chatty', '2026-11-25T12:00:00+08:00')];
  const intents = { keen: '高', cold: '低', chatty: '高' };
  const env = service(t, { leads, intents, chats: {
    keen: [msg('k1', '想了解一下三天两夜线下营'), msg('k2', '大概多少钱？')],
    cold: [msg('c1', '我们暂时不需要'), msg('c2', '以后再说吧')],
    chatty: [msg('h1', '你好'), msg('h2', '收到')],
  } });
  await env.followup.tick();
  assert.deepEqual(env.enrolled(), ['keen']);
  intents.cold = '中';
  env.advance(5 * 60000);
  await env.followup.tick();
  assert.deepEqual(env.enrolled().sort(), ['cold', 'keen']);
});

test('自动重扫已建档客户每分钟最多一次，并在客户之间让出主线程', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-followup-scan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const leads = ['a', 'b'].map((id, i) => lead(id, '2026-11-2' + (i + 1) + 'T10:00:00+08:00'));
  const chats = Object.fromEntries(leads.map(row => [row.id, [msg(row.id + '-1', '想问一下价格多少？')]]));
  let now = Date.parse(baseAt), yields = 0, lookups = 0;
  const followup = createCustomerFollowup({ storage: initializeWorkbench(dir), now: () => now, dateFor: businessDate,
    getLead: id => { lookups++; return leads.find(row => row.id === id) || null; }, listLeads: () => leads,
    readMessages: row => chats[row.id] || [], dossierFor: () => ({ fields: {} }),
    analysisFor: () => ({ portrait: { intent: '高' } }), readTarget: () => ({ auto: true }),
    yieldToLoop: async () => { yields++; } });
  await followup.tick();
  assert.equal(leads.filter(row => followup.source.files.get(row.id)?.enrolled).length, 2);
  now += 10_000;
  yields = 0; lookups = 0;
  await followup.tick();
  assert.equal(yields, 0, '一分钟内不重扫');
  now += 60_000;
  await followup.tick();
  assert.ok(yields >= 2, '每户之间都让出主线程');
  assert.ok(lookups >= 2);
});

test('正式提交就建档，单独评级、成交、撤销记录均不触发', async t => {
  for (const grade of ['S', 'A', 'B']) assert.equal(qualifiesForAutoDossier({ grade }), false);
  assert.equal(qualifiesForAutoDossier({ nonTarget: true, grade: 'A', won: true }), false);
  assert.equal(qualifiesForAutoDossier({ won: true }), false);
  assert.equal(qualifiesForAutoDossier({ grade: 'C', target: true }), false);
  assert.equal(qualifiesForAutoDossier({ target: true, grade: 'C', confirmedEvidence: true }), true);
  assert.equal(qualifiesForAutoDossier({ grade: 'C', nonTarget: true, confirmedEvidence: true }), true);
  const rows = ['high', 'won', 'target-note', 'target-shot', 'target-call', 'empty', 'non-target', 'revoked'].map(id =>
    ({ ...lead(id, baseAt), crmV2: { identity: 'single_owner', stage: 'contacting', sabcGrade: 'C' } }));
  rows[0].crmV2.sabcGrade = 'B';
  rows[1].crmV2.terminalType = 'won';
  rows[2].events.push({ type: 'follow', channel: '速记', text: '已核规模', at: baseAt });
  rows[6].crmV2.nonTarget = true;
  rows[6].crmV2.sabcGrade = 'C';
  rows[6].events.push({type:'attempt', at:baseAt, quickTags:['未接通']});
  rows[7].events.push({ type: 'follow', text: '旧补记', revokedAt: baseAt });
  const dir = mkdtempSync(join(tmpdir(), 'dsh-followup-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const service = createCustomerFollowup({ storage: initializeWorkbench(dir), listLeads: () => rows,
    getLead: id => rows.find(row => row.id === id), readMessages: () => [], dossierFor: () => ({ fields: {} }),
    lastScreenshotAt: lead => lead.id === 'target-shot' ? Date.parse(baseAt) : null,
    readRecordings: lead => lead.id === 'target-call' ? [{ state: 'queued', uploadedAt: baseAt }] : [],
    readTarget: () => ({ auto: true }), dateFor: businessDate });
  await service.tick();
  assert.deepEqual(service.source.files.entries().map(([key]) => key).sort(), ['non-target', 'target-call', 'target-note', 'target-shot']);
  assert.ok(service.requestTask('non-target', owner.id, false, undefined, { manual: true }));
});

test('无有效飞书配置也能按提交时间处理补传，不全量重建历史', async t => {
  const rows=['old','shot','paste','md','tag','attempt','plan'].map(id=>({...lead(id,baseAt),crmV2:{identity:'teacher',sabcGrade:'C',nonTarget:true}}));
  const at='2026-12-19T01:30:00Z';
  rows[2].events=[{type:'follow',at:baseAt,recordedAt:at,text:'客户补记',source:'paste'}];
  rows[4].events=[{type:'follow',at,quickTags:['已接通']}];
  rows[5].events=[{type:'attempt',at,quickTags:['未接通']}];
  rows[6].events=[{type:'plan',at,text:'明天电话'}];
  const dir=mkdtempSync(join(tmpdir(),'archive-cutoff-'));
  const storage=initializeWorkbench(dir);
  t.after(()=>{storage.close();rmSync(dir,{recursive:true,force:true})});
  const svc=createCustomerFollowup({storage,listLeads:()=>rows,getLead:id=>rows.find(r=>r.id===id),
    readMessages:()=>[],dossierFor:()=>({fields:{}}),dateFor:businessDate,readTarget:()=>null,
    autoSince:Date.parse('2026-12-18T00:00:00+08:00'),autoEnabled:()=>true,
    lastScreenshotAt:r=>r.id==='old'?Date.parse(baseAt):r.id==='shot'?Date.parse(at):null,
    readRecordings:r=>r.id==='md'?[{id:'doc',kind:'markdown',uploadedAt:at,occurredAt:baseAt,state:'ready'}]:[]});
  await svc.tick();
  assert.deepEqual(svc.source.tasks.entries().map(([,t])=>t.customerId).sort(),['attempt','md','paste','shot','tag']);
  assert.equal(svc.view('attempt',owner.id).notes[0].type,'attempt');
  assert.equal(svc.view('tag',owner.id).rawCount,1);
});
