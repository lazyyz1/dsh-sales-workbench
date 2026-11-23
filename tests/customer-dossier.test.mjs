import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCustomerDossiers } from '../sales-inbox/customer-dossier.mjs';
import { createCustomerMaster } from '../sales-inbox/customer-master.mjs';
import { createLocalWeComChats } from '../sales-inbox/local-wecom-chats.mjs';
import { businessDate } from '../sales-inbox/sales-daily.mjs';

const at = '2026-11-20T08:00:00.000Z';
const later = '2026-11-21T10:00:00.000Z';
const lead = { id: 'local-customer', name: '客户甲', owner: { id: 'sales-a', name: '销售甲' },
  source: '企微本机导入', localWeComImported: true, stage: '待首联', events: [] };
const chat = (id, text, date = at, direction = 'incoming') => ({ id, at: date, direction, text });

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
  assert.match(view.fields.budget.value, /没批/);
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
  const store = createLocalWeComChats(folder, { trackDossier: true });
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
  const [newer] = store.dossierJobs();
  assert.ok(newer.generation > job.generation);
  store.finishDossier(newer, Object.assign(new Error('身份待核'), { status: 409 }));
  assert.equal(store.dossierJob(lead.id).issue, '身份待核');
  assert.equal(store.dossierJobs().length, 0);
});
