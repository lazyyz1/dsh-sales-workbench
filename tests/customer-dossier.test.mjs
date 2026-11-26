import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCustomerDossiers } from '../sales-inbox/customer-dossier.mjs';
import { dossierExtractionRequest, retainSupportedFacts } from '../sales-inbox/customer-dossier-extraction.mjs';
import { createCustomerMaster } from '../sales-inbox/customer-master.mjs';
import { createLocalWeComChats } from '../sales-inbox/local-wecom-chats.mjs';
import { createGradeSuggestions, manualGradeLocked, refineAutomaticGrade } from '../sales-inbox/sales-grading.mjs';
import { businessDate } from '../sales-inbox/sales-daily.mjs';

const at = '2026-11-20T08:00:00.000Z';
const later = '2026-11-21T10:00:00.000Z';
const lead = { id: 'local-customer', name: '客户甲', owner: { id: 'sales-a', name: '销售甲' },
  source: '企微本机导入', localWeComImported: true, stage: '待首联', events: [] };
const chat = (id, text, date = at, direction = 'incoming') => ({ id, at: date, direction, text });

test('an explicit tool-building request contributes a factual interest without inventing a company or budget', () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-dossier-tool-'));
  const archive = createCustomerDossiers({ file: join(folder, 'archive.json'),
    readMessages: () => [chat('wanted', '我想要做一个排课系统给内部使用')] });
  const { fields } = archive.view(lead);
  assert.equal(fields.focus.value, '排课系统');
  assert.equal(fields.needs.value, '一个排课系统给内部使用');
  assert.equal(fields.company.value, '');
  assert.equal(fields.budget.value, '');
});

test('customer dossier accepts explicit statements and preserves field edits and old evidence', () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-dossier-'));
  const messages = [
    chat('one', '我们公司叫海蓝学校。我们需要内部销售工作台。', at),
    chat('two', '预算三十万', at, 'outgoing'),
    chat('three', '如果我们有三十万预算', at),
    chat('four', '别电话联系，请用文字', at),
  ];
  const archive = createCustomerDossiers({ file: join(folder, 'dossier.json'), readMessages: () => messages });
  archive.retainEvidence(lead);
  let view = archive.view(lead);
  assert.equal(view.fields.company.value, '海蓝学校');
  assert.equal(view.fields.needs.value, '内部销售工作台');
  assert.equal(view.fields.budget.value, '');
  assert.match(view.fields.contact.value, /别电话/);
  assert.throws(() => archive.edit(lead, 'sales-b', { version: view.version, changes: { company: { value: '' } } }), { status: 403 });
  const oldVersion = view.version;
  view = archive.edit(lead, lead.owner.id, { version: oldVersion, changes: { company: { value: '' } } });
  assert.equal(view.fields.company.manual, true);
  assert.equal(view.fields.company.value, '');
  messages[0] = chat('one', '我们公司叫海蓝教育。我们需要内部销售工作台。');
  messages.push(chat('five', '预算还没批下来', later));
  messages.push(chat('six', '我们还需要测试班课程', later));
  messages.push(chat('seven', '周二联系', later));
  view = archive.view(lead);
  assert.equal(view.fields.company.value, '');
  assert.equal(view.fields.company.automatic, '海蓝教育');
  assert.equal(view.fields.budget.state, 'unknown');
  assert.match(view.fields.budget.withdrawn.excerpt, /没批/);
  assert.match(view.fields.contact.value, /别电话/);
  assert.match(view.fields.needs.value, /内部销售工作台；测试班课程/);
  assert.ok(view.activities.some(item => item.type.includes('历史依据') && item.detail.includes('海蓝学校')));
  assert.throws(() => archive.edit(lead, lead.owner.id, { version: oldVersion, changes: { company: { restore: true } } }), { status: 409 });
  assert.equal(archive.edit(lead, lead.owner.id, { version: view.version, changes: { company: { restore: true } } }).fields.company.value, '海蓝教育');
});

test('the existing Feishu row is reused, row changes are blocked, and failed updates retry in place', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-dossier-feishu-'));
  const original = { id: 'recOriginal', fields: { '同步键': lead.id, '联调记录': '原展示名', '人工备注': '保留' } };
  let row = original;
  let attempts = 0;
  const archive = createCustomerDossiers({ file: join(folder, 'dossier.json'),
    readMessages: () => [chat('m1', '我们公司叫海蓝学校')],
    identityCandidates: () => ['possibly-same-customer'],
  });
  const master = createCustomerMaster({
    file: join(folder, 'sync.json'), table: 'source', url: 'https://example.test/?table=source', original: true,
    originalRows: { [lead.id]: original.id }, loadLead: () => lead, loadPortrait: () => null,
    loadSuggestion: () => null, dateFor: businessDate, dossierFor: item => archive.view(item),
    async callFeishu(action, args) {
      if (action === '+record-upsert') {
        attempts++;
        assert.equal(args[args.indexOf('--record-id') + 1], 'recOriginal');
        if (attempts === 1) throw new Error('lost update result');
        Object.assign(row.fields, JSON.parse(args[args.indexOf('--json') + 1]));
        return {};
      }
      const query = JSON.parse(args[args.indexOf('--filter-json') + 1]);
      assert.deepEqual(query.conditions, [['同步键', '==', lead.id]]);
      const fields = args.flatMap((arg, index) => arg === '--field-id' ? [args[index + 1]] : []);
      return { fields, record_id_list: row ? [row.id] : [], data: row ? [fields.map(name => row.fields[name])] : [] };
    },
  });
  await assert.rejects(master.upload(lead.id), { status: 502 });
  const uploaded = await master.upload(lead.id);
  assert.equal(uploaded.receipt.recordId, 'recOriginal');
  assert.equal(row.fields['公司／机构'], '海蓝学校');
  assert.equal(row.fields['联调记录'], '原展示名');
  assert.equal(row.fields['人工备注'], '保留');
  await master.upload(lead.id);
  assert.equal(attempts, 2);
  row = null;
  await assert.rejects(master.upload(lead.id), { status: 409 });
  assert.equal(attempts, 2);
});

test('dossier jobs retain new chat changes received while an earlier sync is running', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-dossier-queue-'));
  let now = Date.parse(at);
  const store = createLocalWeComChats(folder, { trackDossier: true, now: () => now });
  const business = { ...lead, wecom: true };
  const request = (suffix) => new Request('http://127.0.0.1/sales/team-api/local-wecom', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      leadId: lead.id, source: 'a'.repeat(64), messages: [chat(suffix.repeat(64), '客户说了新的需求')],
    }),
  });
  assert.equal((await store.receive(request('b'), lead.owner.id, () => [business])).status, 200);
  const db = new DatabaseSync(join(folder, 'employee-wecom-chats.sqlite'));
  db.prepare('UPDATE customer_dossier_jobs SET due=0').run();
  db.close();
  const [job] = store.dossierJobs();
  assert.equal(job.lead, lead.id);
  assert.equal((await store.receive(request('c'), lead.owner.id, () => [business])).status, 200);
  store.finishDossier(job);
  assert.deepEqual(store.dossierJobs(), []);
  now += 120000;
  const [newer] = store.dossierJobs();
  assert.ok(newer.generation > job.generation);
  store.finishDossier(newer, Object.assign(new Error('身份待核'), { status: 409 }));
  assert.equal(store.dossierJob(lead.id).issue, '身份待核');
  assert.equal(store.dossierJobs().length, 0);
});

test('structured extraction uses the adjacent question without treating seller guesses or monthly revenue as facts', () => {
  const messages = [
    chat('ask-year', '去年年流水多少？', at, 'outgoing'),
    chat('year', '约 300 万', later),
    chat('ask-size', '现在有几个校区？', later, 'outgoing'),
    chat('size', '2 个', later),
    chat('ask-multiple', '预算多少？还有老师有几个？', later, 'outgoing'),
    chat('ambiguous', '对', later),
    chat('monthly', '月流水 30 万', later),
    chat('third-party', '朋友说年流水 900 万', later),
    chat('seller', '我们猜预算 50 万', later, 'outgoing'),
    chat('training', '你好，想了解 Ai 培训', later),
  ];
  const { rows } = dossierExtractionRequest(messages, 'one');
  const ref = id => rows.find(item => item.id === id).ref;
  const facts = retainSupportedFacts({ facts: [
    { field: 'annualRevenue', ref: ref('year'), questionRef: ref('ask-year'), quote: '约 300 万', value: '约 300 万' },
    { field: 'scale', ref: ref('size'), questionRef: ref('ask-size'), quote: '2 个', value: '2 个' },
    { field: 'budget', ref: ref('ambiguous'), questionRef: ref('ask-multiple'), quote: '对', value: '对' },
    { field: 'annualRevenue', ref: ref('monthly'), quote: '月流水 30 万', value: '30 万' },
    { field: 'annualRevenue', ref: ref('third-party'), quote: '年流水 900 万', value: '900 万' },
    { field: 'budget', ref: ref('seller'), quote: '预算 50 万', value: '50 万' },
    { field: 'needs', ref: ref('training'), quote: '想了解 Ai 培训', value: 'AI培训' },
  ] }, rows);
  assert.deepEqual(facts.map(item => item.field), ['annualRevenue','scale','needs']);
  assert.match(facts[0].value, /2025 年约 300 万/);
  assert.equal(facts[1].value, '2 个 校区');
  assert.equal(facts[2].value, 'Ai 培训');
});

test('dialogue fields distinguish subject, product interest, a price question and a material actually sent', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-dialogue-columns-'));
  const messages = [
    chat('ask', '您平时教什么科目？', at, 'outgoing'),
    chat('subject', '英语'),
    chat('interest', '我想了解 Ai 培训'),
    chat('inquiry', '合作怎么收费？'),
    chat('promotion', '如果需要，我可以发您资料包', later, 'outgoing'),
    chat('request', '请把资料发给我', later),
    chat('sent', '资料包发您了', later, 'outgoing'),
  ];
  const result = { facts: [
    { field: 'business', ref: 'm2', questionRef: 'm1', quote: '英语', value: '英语' },
    { field: 'focus', ref: 'm3', quote: '我想了解 Ai 培训', value: 'Ai 培训' },
    { field: 'inquiry', ref: 'm4', quote: '合作怎么收费', value: '合作怎么收费' },
    { field: 'budget', ref: 'm4', quote: '合作怎么收费', value: '合作怎么收费' },
    { field: 'material', ref: 'm5', quote: '可以发您资料包', value: '资料包' },
    { field: 'material', ref: 'm7', quote: '资料包发您了', value: '资料包' },
  ] };
  const archive = createCustomerDossiers({
    file: join(folder, 'archive.json'), readMessages: () => messages,
    fieldVersion: 'verified-dialogue-columns', generate: async () => ({ result }),
  });
  await archive.organize(lead, () => lead);
  const dossier = archive.view(lead);
  assert.equal(dossier.fields.business.value, '英语');
  assert.equal(dossier.fields.focus.value, 'Ai 培训');
  assert.equal(dossier.fields.inquiry.value, '合作怎么收费');
  assert.equal(dossier.fields.budget.value, '');
  assert.deepEqual(dossier.fields.material.items.map(item => item.value),
    ['客户索要：请把资料发给我', '销售记录已发：资料包']);
  assert.doesNotMatch(dossier.fields.material.value, /如果需要/);
  assert.equal(dossier.latest.type, '销售沟通记录');
  const make = dialogueColumns => createCustomerMaster({
    file: join(folder, 'sync.json'), table: 'verified', url: 'https://example.test/?table=verified', original: true,
    dialogueColumns, loadLead: () => lead, loadPortrait: () => null, loadSuggestion: () => null, dateFor: businessDate,
    readMessages: () => messages, dossierFor: archive.view,
    async callFeishu(action, args) {
      assert.equal(action, '+record-list');
      const fields = args.flatMap((arg, index) => arg === '--field-id' ? [args[index + 1]] : []);
      return { fields, record_id_list: ['recOriginal'], data: [fields.map(name => name === '同步键' ? lead.id : null)] };
    },
  });
  const chosen = (await make(['business', 'focus', 'inquiry', 'material']).preview(lead.id)).changes;
  assert.ok(chosen.some(item => item.field === '客户业务场景' && item.value === '英语'));
  assert.ok(chosen.some(item => item.field === '关注方向' && item.value === 'Ai 培训'));
  assert.ok(chosen.some(item => item.field === '咨询重点' && item.value === '合作怎么收费'));
  assert.ok(chosen.some(item => item.field === '资料跟进' && item.value.includes('销售记录已发')));
  assert.ok(chosen.every(item => item.field !== '预算'));
  const legacy = await make([]).preview(lead.id);
  assert.ok(legacy.changes.every(item => item.field !== '咨询重点'));
});

test('SABC assessment publishes proved chat grades and respects both manual changes and empty history', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-auto-grade-'));
  const texts = [
    { from:'客户', at, text:'我们需要一个销售工作台做内部客户跟进。' },
    { from:'客户', at:later, text:'请把具体实施方案讲一下，我想先评估。' },
  ];
  let calls = 0;
  const grades = createGradeSuggestions({ file:join(folder,'grades.json'),readMessages:()=>texts,
    async generate() {
      calls++;
      return { result:{ need:['M1'], consult:['M2'], advance:[], resources:[], decision:[], interest:[],
        deferred:[], declined:[], limitedContact:[], weak:[], missing:[], nextAction:'' } };
    },
  });
  const rated = await grades.assessAutomatically(lead);
  assert.equal(rated.grade, 'A');
  assert.ok(rated.evidence.every(item=>item.from==='客户'));
  assert.equal(grades.automatic(lead).grade,'A');
  await grades.assessAutomatically(lead);
  assert.equal(calls,1);
  assert.equal(grades.automatic({...lead,grade:'B'}),null);
  assert.equal(manualGradeLocked({...lead,events:[{type:'grade',decision:'manual',toGrade:''}]}),true);
  assert.equal(manualGradeLocked({...lead,events:[{type:'grade',decision:'automatic-restored',toGrade:''}]}),false);
  texts.splice(0);
  assert.equal(await grades.assessAutomatically({...lead,id:'no-text'}),null);
  texts.push({from:'客户',at,text:'我已经添加了你，现在我们可以开始聊天了。'});
  assert.equal(await grades.assessAutomatically({...lead,id:'system-only'}),null);
  texts.push({from:'客户',at,text:'您好'});
  const weak=await grades.assessAutomatically({...lead,id:'weak'});
  assert.equal(weak.grade,'C');
  assert.equal(weak.reason,'待了解');
});

test('automatic A requires an explicit customer need as well as a concrete consultation', () => {
  const inaccurate = refineAutomaticGrade({grade:'A',reason:'模型初判',evidence:[
    {at,from:'客户',label:'明确需求',text:'都有'},
    {at,from:'客户',label:'明确需求、愿意聊具体方案',text:'怎么落地？'},
  ]});
  assert.equal(inaccurate.grade,'B');
  assert.equal(inaccurate.evidence.length,1);
  assert.equal(inaccurate.evidence[0].label,'愿意聊具体方案');
});

test('material and objection descriptions exclude opening greetings and bare acknowledgments', () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-dialogue-clauses-'));
  const chats = [
    chat('send', '老师，开拍包发您了。', at, 'outgoing'),
    chat('issue', '是的，我们考虑给机构做项目，难点在于课程设计。', later),
  ];
  const archive = createCustomerDossiers({file:join(folder,'archive.json'),readMessages:()=>chats});
  const result=archive.view(lead);
  assert.equal(result.fields.material.value,'销售记录已发：开拍包发您了');
  assert.equal(result.fields.concerns.value,'难点在于课程设计');
  const {rows}=dossierExtractionRequest(chats,'evidence');
  assert.deepEqual(retainSupportedFacts({facts:[
    {field:'material',ref:'m1',quote:'老师，开拍包发您了',value:'老师'},
    {field:'concerns',ref:'m2',quote:'是的，我们考虑给机构做项目，难点在于课程设计',value:'是的'},
  ]},rows),[]);
});

test('phase-one Feishu keeps existing human grades and publishes matching grade evidence only', async () => {
  const folder=mkdtempSync(join(tmpdir(),'sales-auto-grade-feishu-'));
  const automatic={grade:'A',reason:'有需求并愿意评估方案',evidence:[{from:'客户',at,text:'我们有需求想先看看方案'}]};
  const lookup={'同步键':lead.id,'正式评级':['B']};
  const master=createCustomerMaster({file:join(folder,'sync.json'),table:'orig',
    url:'https://example.test/?table=orig',original:true, autoGradeBasis:true,loadLead:()=>lead,
    loadPortrait:()=>null,loadSuggestion:()=>null,loadAutomaticGrade:()=>automatic,dateFor:businessDate,
    async callFeishu(action,args){
      assert.equal(action,'+record-list');
      const fields=args.flatMap((arg,i)=>arg==='--field-id'?[args[i+1]]:[]);
      return {fields,record_id_list:['recOriginal'],data:[fields.map(key=>lookup[key])]};
    }});
  const existing=await master.preview(lead.id);
  assert.ok(existing.protected.includes('正式评级'));
  assert.ok(existing.changes.every(ch=>!['正式评级','评级依据'].includes(ch.field)));
  delete lookup['正式评级'];
  const blank=await master.preview(lead.id);
  assert.deepEqual(blank.changes.find(ch=>ch.field==='正式评级').value,['A']);
  assert.match(blank.changes.find(ch=>ch.field==='评级依据').value,/系统.*有需求并愿意评估方案/);
});

test('background extraction reuses the same evidence and discards an old response after a manual edit', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-fill-model-'));
  const messages = [chat('company', '我们公司叫海蓝学校。')];
  let calls = 0;
  let resolveFirst = null;
  const archive = createCustomerDossiers({ file: join(folder, 'dossier.json'), readMessages: () => messages, fieldVersion: 'one',
    async generate() {
      if (++calls === 1) await new Promise(resolve => { resolveFirst = resolve; });
      return { result: { facts: [{ field: 'company', ref: 'm1', quote: '我们公司叫海蓝学校。', value: '海蓝学校' }] },
        model: 'fixture' };
    },
  });
  const pending = archive.organize(lead, () => lead);
  archive.edit(lead, lead.owner.id, { version: archive.view(lead).version, changes: { company: { value: '' } } });
  resolveFirst();
  await pending;
  assert.equal(archive.view(lead).fields.company.value, '');
  await archive.organize(lead, () => lead);
  await archive.organize(lead, () => lead);
  assert.equal(calls, 2);
});

test('original form updates leave unknown fields and human edits alone and preserve a deliberate clear', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-fill-protection-'));
  const remote = { '同步键': lead.id, '预算': '原手填预算', '最近联系时间': '2026-11-22T04:00:00.000Z' };
  const changes = [];
  const messages = [chat('facts', '我们公司叫海蓝学校。')];
  const archive = createCustomerDossiers({ file: join(folder,'archive.json'), readMessages: () => messages });
  const master = createCustomerMaster({
    file: join(folder, 'sync.json'), table: 'source', url: 'https://example.test/?table=source', original: true,
    originalRows: { [lead.id]: 'recExisting' }, loadLead: () => lead, loadPortrait: () => null,
    loadSuggestion: () => null, dateFor: businessDate, dossierFor: archive.view, readMessages: () => messages,
    async callFeishu(action, args) {
      if (action === '+record-upsert') {
        assert.equal(args[args.indexOf('--record-id') + 1], 'recExisting');
        const patch = JSON.parse(args[args.indexOf('--json') + 1]);
        changes.push(patch);
        Object.assign(remote, patch);
        return {};
      }
      const fields = args.flatMap((arg, index) => arg === '--field-id' ? [args[index + 1]] : []);
      return { fields, record_id_list: ['recExisting'], data: [fields.map(name => remote[name])] };
    },
  });
  await master.upload(lead.id);
  assert.equal(remote['公司／机构'], '海蓝学校');
  assert.ok(!Object.hasOwn(changes[0], '预算'));
  assert.ok(!Object.hasOwn(changes[0], '最近联系时间'));
  let view = archive.view(lead);
  archive.edit(lead, lead.owner.id, { version: view.version, changes: { company: { value: '' } } });
  await master.upload(lead.id);
  assert.equal(remote['公司／机构'], null);
  assert.equal(changes[1]['公司／机构'], null);
  remote['公司／机构'] = '飞书人工改名';
  view = archive.view(lead);
  archive.edit(lead, lead.owner.id, { version: view.version, changes: { company: { restore: true } } });
  const preview = await master.preview(lead.id);
  assert.ok(preview.protected.includes('公司／机构'));
  const receipt = await master.upload(lead.id);
  assert.equal(receipt.receipt.written, false);
  assert.equal(changes.length, 2);
  assert.equal(remote['公司／机构'], '飞书人工改名');
  assert.equal(remote['预算'], '原手填预算');
});
