import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFollowupTestPublication } from '../sales-inbox/followup-test-publication.mjs';
import { createCustomerFollowup } from '../sales-inbox/customer-followup.mjs';
import { businessDate } from '../sales-inbox/sales-daily.mjs';
import { fixture, saveFixture, customer, owner } from './fixtures/followup-data.mjs';

test('an administrator can publish only the current customer version to the pinned test table and reuse the original document', async t => {
  const env = fixture(t);
  const result = await saveFixture(env);
  const snapshot = env.service.source.versions.get(customer + '|' + result.saved.savedVersion);
  const target = { base: 'baseFixture', table: 'tblFixture', keyField: '同步键', url: 'https://fixture.feishu.cn/base/baseFixture' };
  const config = { enabled: true, base: target.base, table: target.table };
  const values = { 同步键: customer, 客户称呼: '人工登记的姓名', 最新跟进情况: '人工跟进', 工作台跟进摘要: null, 跟进档案: null };
  let creates = 0, calls = 0, updates = 0, documentUpdates = 0, xml = '', uniqueRow = true, tableOffline = true;
  let resultVersion = snapshot.version;
  let notes = snapshot.notes;
  const tool = createFollowupTestPublication({
    storage: env.storage, folder: env.storage.filename.replace(/[/\\]workbench\.sqlite$/, ''),
    env: { DSH_SALES_LARK_CLI_JS: fileURLToPath(import.meta.url) },
    readConfig: () => config, readOriginal: () => target, checkInput: env.service.checkInput,
    readSnapshot: () => ({ ...snapshot, notes, version:resultVersion }),
    harness: { async runPublication(action) { calls++; await action(); return { sessionId: 'sandbox-agent' }; } },
    async execute(command, args, options) {
      if (command === 'pwsh.exe') return { stdout: '' };
      assert.equal(args.at(-1), 'user');
      let data;
      if (args[1] === 'api') {
        const [, , method, path] = args;
        assert.ok(path.startsWith('/open-apis/bitable/v1/apps/baseFixture/tables/tblFixture/'));
        if (method === 'GET') data = { has_more: false, items: Object.keys(values).map(field_name =>
          ({ field_name, type: field_name === '跟进档案' ? 15 : 1 })) };
        else {
          const payload = JSON.parse(readFileSync(join(options.cwd, 'fields.json'), 'utf8'));
          if (method === 'POST') {
            assert.deepEqual(payload.filter.conditions, [{ field_name: '同步键', operator: 'is', value: [customer] }]);
            assert.deepEqual(payload.field_names, ['同步键', '跟进档案', '工作台跟进摘要']);
            data = { has_more: false, items: uniqueRow ? [{ record_id: 'recFixture', fields: values }] : [] };
          } else {
            assert.equal(method, 'PUT');
            assert.ok(path.endsWith('/records/recFixture'));
            assert.deepEqual(Object.keys(payload.fields).sort(), ['工作台跟进摘要', '跟进档案']);
            assert.deepEqual(payload.fields.跟进档案, { text: '跟进档案', link: 'https://fixture.feishu.cn/docx/docfixture' });
            if (tableOffline) throw new Error('测试表权限待同步');
            Object.assign(values, payload.fields);
            updates++;
            data = { record: { record_id: 'recFixture', fields: values } };
          }
        }
        return { stdout: JSON.stringify({ ok: true, data }) };
      }
      switch (args[2]) {
        case '+base-get': data = { base: { name: '销售客资流转 · 专用测试' } }; break;
        case '+base-block-list':
          data = { blocks: creates ? [{ id: 'fixed', docx_token: 'docfixture', name: '【联调】' + snapshot.name + ' · 跟进纪要' }] : [] }; break;
        case '+base-block-create': creates++; data = { block: { id: 'fixed', docx_token: 'docfixture' } }; break;
        case '+fetch': data = { document: { content: xml, revision_id: xml ? 2 : 1, document_id: 'docfixture' } }; break;
        case '+update':
          assert.equal(args[args.indexOf('--block-id') + 1], '0');
          xml = readFileSync(join(options.cwd, 'doc.xml'), 'utf8') + xml;
          documentUpdates++;
          data = { result: 'success', warnings: [] };
          break;
        default: assert.fail('unexpected outbound command');
      }
      return { stdout: JSON.stringify({ ok: true, data }) };
    },
  });
  const service = createCustomerFollowup({ storage: env.storage, getLead: id => id === customer ? env.lead : null,
    readMessages: () => env.messages, dossierFor: () => ({ fields: env.fields }), dateFor: businessDate, testPublication: tool });
  const request = version => new Request('http://127.0.0.1/api/sales/followup', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: customer, action: 'publish-test', version }) });
  const manager = { managerId: 'real-admin' };
  assert(!service.view(customer, owner.id).testPublication);
  await assert.rejects(service.handle(request(snapshot.version), owner.id), { status: 403 });
  await assert.rejects(service.handle(request('old-version'), 'manager', manager), { status: 409 });
  assert.equal(calls,0);

  const partial = await (await service.handle(request(snapshot.version), 'manager', manager)).json();
  assert.equal(partial.testPublished, false);
  assert.equal(partial.testPublication.document.version, snapshot.version);
  assert.equal(partial.testPublication.table, null);
  assert.ok(partial.testPublication.tableIssue);
  assert.equal(documentUpdates, 1);
  tableOffline = false;
  assert.equal((await (await service.handle(request(snapshot.version), 'manager', manager)).json()).testPublished, true);
  assert.equal(documentUpdates, 1);
  assert.equal(creates,1);
  assert.equal(updates,1);
  assert.equal(tool.status(customer,snapshot.version).receipt.current,true);
  assert.match(xml,new RegExp(snapshot.version.slice(0,16)));

  resultVersion = 'f'.repeat(64);
  notes = snapshot.notes.map(note => ({ ...note, reviewHistory: [{ at: note.at, effective: '核对需求',
    gap: '补上跟进范围', next: '下次核对使用人', evidence: note.customer }] }));
  assert.equal((await service.handle(request(resultVersion), 'manager', manager)).status,200);
  assert.equal(creates,1);
  assert.equal(updates,1);
  assert.match(xml,/^<p>档案修订 ffffffffffffffff/);
  assert.match(xml,/本次 AI 复盘|下次核对使用人/);

  assert.equal(values.客户称呼, '人工登记的姓名');
  assert.equal(values.最新跟进情况, '人工跟进');
  values.工作台跟进摘要 = '人工保留';
  const conflict = await (await service.handle(request(resultVersion), 'manager', manager)).json();
  assert.match(conflict.testPublication.tableIssue, /人工修改/);
  uniqueRow = false;
  assert.match((await (await service.handle(request(resultVersion), 'manager', manager)).json()).testPublication.tableIssue, /唯一/);
  config.table = 'wrongTable';
  await assert.rejects(service.handle(request(resultVersion), 'manager', manager), /暂不可用/);
  assert.equal(creates,1);
  assert.equal(updates,1);
});
