import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeWorkbench, createWorkbench } from '../sales-inbox/store/index.mjs';
import { createAiTableFill } from '../sales-inbox/ai-table-fill.mjs';
import { createIntakeMasterService } from '../sales-inbox/modules/intake-master/service.mjs';
import { isFeishuWrite } from '../sales-inbox/modules/intake-master/publisher.mjs';
import { createFeishuReplyKnowledge, sidebarKnowledge, paragraphs } from '../sales-inbox/feishu-reply-knowledge.mjs';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';
import { verifyPrices } from '../sales-inbox/modules/sidebar/coach-model.mjs';
import { createFollowupPublisher } from '../sales-inbox/followup-feishu.mjs';
import { memoryStorage } from './fixtures/feishu-bot-offline.mjs';

function temp(t) {
  const folder = mkdtempSync(join(tmpdir(), 'v31-feishu-'));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  return folder;
}

test('总表首次迁入保留版本、指纹和在途状态，双连接并发建行仅一次，重启恢复行链接', async t => {
  const folder = temp(t);
  const storage = initializeWorkbench(folder);
  const other = createWorkbench(folder, null, { sqlite: true });
  const legacy = join(folder, 'ai-table-fill.json');
  const initial = { version: 7, fingerprints: { old: '123' }, pendingWrites: { other: ['hold'] } };
  writeFileSync(legacy, JSON.stringify(initial));
  let writes = 0;
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const app = { async authorized(path, options) {
    if (path.includes('/fields?')) return { data: { items: [{ field_name: '客户编号' }], has_more: false } };
    if (path.includes('/records/search')) return { data: { items: [], has_more: false } };
    assert.equal(options.retryLimit, 0);
    writes++;
    entered.resolve();
    await release.promise;
    return { data: { records: [{ record_id: 'rec1' }] } };
  } };
  const service = db => createAiTableFill({ folder, storage: db, load: () => [{ id: 'C1' }], feishu: () => app,
    settings: () => ({ tenantKey: 'tenant', base: 'base', table: 'table' }), logger: {} });
  const first = service(storage);
  const state = () => other.doc('ai-table-fill').get('state');
  assert.deepEqual(state(), initial);
  writeFileSync(legacy, 'not read again');
  const work = first.basics();
  await entered.promise;
  try {
    assert.ok(Object.values(state().pendingWrites).flat().includes('C1'));
    await service(other).basics();
  } finally { release.resolve(); await work; }
  assert.equal(writes, 1);
  assert.deepEqual(state().pendingWrites, initial.pendingWrites);
  assert.equal(state().version, 7);
  const restart = service(other);
  assert.match(restart.recordUrl('C1'), /record=rec1/);
  await restart.basics();
  assert.equal(writes, 1);
  assert.equal(readFileSync(legacy, 'utf8'), 'not read again');
});

test('损坏的旧在途状态阻断导入，修正后仍可导入', t => {
  const folder = temp(t), storage = initializeWorkbench(folder);
  const file = join(folder, 'ai-table-fill.json');
  writeFileSync(file, '{"pendingWrites":{"target":null}}');
  assert.throws(() => createAiTableFill({ folder, storage }), /同步状态异常/);
  assert.equal(storage.doc('ai-table-fill').get('state'), undefined);
  writeFileSync(file, '{"pendingWrites":{"target":["C1"]}}');
  createAiTableFill({ folder, storage });
  assert.equal(storage.doc('ai-table-fill').get('state').pendingWrites.target[0], 'C1');
});

test('受保护总表保留人工列时连续三轮同步只写 1/0/0，真实变更再次写入，全占人工行不反复查表', async t => {
  const folder = temp(t);
  const storage = initializeWorkbench(folder);
  const idA = 'WECOM-' + 'a'.repeat(24);
  const idB = 'WECOM-' + 'b'.repeat(24);
  let queueStatus = 'following';
  const leads = [
    { id: idA, name: 'CRM姓名A', owner: { id: 'p1', name: '销售甲' }, crmV2: { nextStep: 'CRM下一步A' } },
    { id: idB, name: 'CRM姓名B', owner: { id: 'p1', name: '销售甲' }, crmV2: { nextStep: 'CRM下一步B' } },
  ];
  const docs = new Map([
    [idA, 'https://fixture.feishu.cn/wiki/docA'],
    [idB, 'https://fixture.feishu.cn/wiki/docB'],
  ]);
  const rows = new Map([
    [idA, { record_id: 'recA', fields: {
      客户编号: [{ text: idA }], 客户: '人工称呼A',
      跟进档案: { link: 'https://fixture.feishu.cn/wiki/manualA' }, 销售定的下一步: '人工计划A',
    } }],
    [idB, { record_id: 'recB', fields: {
      客户编号: [{ text: idB }], 客户: '人工称呼B',
      跟进档案: { link: 'https://fixture.feishu.cn/wiki/manualB' }, 销售定的下一步: '人工计划B',
    } }],
  ]);
  const columns = ['客户编号', '客户', '跟进档案', '销售定的下一步', '跟进状态'];
  let updates = 0, preserveSearches = 0;
  const app = { async authorized(path, options) {
    if (path.includes('/fields?')) return { data: { has_more: false, items: columns.map(field_name => ({ field_name })) } };
    if (path.includes('/records/search?')) {
      if (options.payload.field_names.length > 1) preserveSearches++;
      return { data: { has_more: false, items: [...rows.values()].map(r => ({
        record_id: r.record_id,
        fields: Object.fromEntries(options.payload.field_names.map(k => [k, r.fields[k]])),
      })) } };
    }
    assert.equal(options.retryLimit, 0);
    updates++;
    const returned = options.payload.records.map(r => {
      const entry = [...rows.values()].find(item => item.record_id === r.record_id);
      assert.ok(!Object.hasOwn(r.fields, '客户'), '不得覆盖已有人工称呼');
      assert.ok(!Object.hasOwn(r.fields, '跟进档案'), '不得覆盖已有人工档案链接');
      assert.ok(!Object.hasOwn(r.fields, '销售定的下一步'), '不得覆盖已有人工计划');
      Object.assign(entry.fields, r.fields);
      return { record_id: r.record_id, fields: entry.fields };
    });
    return { data: { records: returned } };
  } };
  const svc = createAiTableFill({
    folder, storage, load: () => leads, rowsByIntake: true,
    analysis: { latest: () => null }, readMessages: () => [],
    followStatusOf: lead => lead.id === idA ? { queueStatus } : null,
    followupUrls: () => docs, feishu: () => app,
    settings: () => ({ tenantKey: 'tenant', base: 'base', table: 'table' }), logger: {},
  });
  // 第 1 轮：idA 有跟进状态变更写 1 行，idB 仅含已占人工列不写但记录规范指纹
  const r1 = await svc.sync(() => false);
  assert.equal(r1.written, 1);
  assert.equal(rows.get(idA).fields.跟进状态, '跟进中');
  assert.equal(rows.get(idA).fields.客户, '人工称呼A');
  assert.equal(rows.get(idB).fields.客户, '人工称呼B');
  assert.equal(updates, 1);
  const searchesAfterR1 = preserveSearches;
  // 第 2、3 轮无变化：零写入、零待写、零重复人工列查询
  for (let i = 0; i < 2; i++) {
    const r = await svc.sync(() => false);
    assert.deepEqual([r.written, r.pending], [0, 0]);
  }
  assert.equal(updates, 1);
  assert.equal(preserveSearches, searchesAfterR1);
  // 真实变更后再次写入，且随后恢复 0 写入
  queueStatus = 'reactivate';
  const r4 = await svc.sync(() => false);
  assert.deepEqual([r4.written, r4.pending], [1, 0]);
  assert.equal(rows.get(idA).fields.跟进状态, '待二次激活');
  assert.equal(rows.get(idA).fields.客户, '人工称呼A');
  const r5 = await svc.sync(() => false);
  assert.deepEqual([r5.written, r5.pending], [0, 0]);
  assert.equal(updates, 2);
});

test('回滚后磁盘 JSON 比库内状态更新时自动对账并合并在途写保护，反之保留较新的库内状态', t => {
  const folder = temp(t);
  const storage = initializeWorkbench(folder);
  const legacyPath = join(folder, 'ai-table-fill.json');
  // 模拟先升级写入 SQLite v7（无 legacy 标记），再回滚后由旧版继续更新磁盘 JSON
  storage.doc('ai-table-fill').set('state', {
    lastWrite: '2026-12-22T03:35:23.000Z',
    fingerprints: { old: 'stale' },
    pendingWrites: { target: ['FROM_SQLITE'] },
    activeWrites: { '["target","X"]': { claim: 'dead', until: Date.now() + 60000 } },
  });
  const newerJson = {
    lastRunDate: '2026-12-22',
    incremental: { lastRunAt: '2026-12-22T03:38:23.000Z', scanned: 497, written: 0, pending: 0, lastError: null },
    fingerprints: { C1: 'fresh-hash' },
    pendingWrites: { target: ['FROM_JSON'] },
  };
  writeFileSync(legacyPath, JSON.stringify(newerJson));
  createAiTableFill({ folder, storage });
  const reconciled = storage.doc('ai-table-fill').get('state');
  assert.equal(reconciled.lastRunDate, '2026-12-22');
  assert.deepEqual(reconciled.fingerprints, { C1: 'fresh-hash' });
  assert.deepEqual(reconciled.pendingWrites.target.sort(), ['FROM_JSON', 'FROM_SQLITE']);
  assert.equal(reconciled.activeWrites, undefined);
  assert.equal(readFileSync(legacyPath, 'utf8'), JSON.stringify(newerJson));
  // 随后 SQLite 更新至更晚时间，再次重启不应被较旧的磁盘 JSON 覆盖
  storage.doc('ai-table-fill').set('state', {
    ...reconciled,
    lastWrite: '2026-12-22T04:00:00.000Z',
    fingerprints: { C1: 'newer-sqlite' },
    pendingWrites: { target: ['ONLY_SQLITE'] },
  });
  createAiTableFill({ folder, storage });
  assert.deepEqual(storage.doc('ai-table-fill').get('state').fingerprints, { C1: 'newer-sqlite' });
  assert.deepEqual(storage.doc('ai-table-fill').get('state').pendingWrites.target, ['ONLY_SQLITE']);
});

test('M1 建字段、建表及批量写均受写保护，搜索和鉴权保持只读分类', () => {
  const path = '/open-apis/bitable/v1/apps/b/tables';
  for (const suffix of ['', '/batch_create', '/t/fields?client_token=x', '/t/records', '/t/records/batch_update']) {
    assert.equal(isFeishuWrite(path + suffix, 'POST'), true);
  }
  assert.ok(isFeishuWrite(path + '/t/fields/f', 'PUT'));
  assert.ok(isFeishuWrite(path + '/t', 'DELETE'));
  assert.equal(isFeishuWrite(path + '/t/records/search?page_size=1', 'POST'), false);
  assert.equal(isFeishuWrite(path + '/t/fields'), false);
  assert.equal(isFeishuWrite('/auth/v3/tenant_access_token/internal', 'POST'), false);
});

test('M1 建字段与建行丢回执后重启只查证，索引延迟不触发重发', async t => {
  let at = Date.parse('2026-12-10T02:00:00Z'), fieldWrites = 0, creates = 0, row, fieldVisible = false;
  let service;
  t.after(() => service?.close());
  const dir = temp(t), now = () => at;
  const client = { async authorized(path, options) {
    assert.equal(options.retryLimit, 0);
    if (path.includes('/fields?') && options.method === 'POST') {
      fieldWrites++;
      assert.match(path, /client_token=/);
      throw new Error('timeout');
    }
    if (path.includes('/fields?')) {
      const fields = ['客户编号', '客户', '负责销售', '从哪来', '渠道来源', '加好友时间', '好友状态'];
      if (fieldVisible) fields.push('流失时间');
      return { data: { has_more: false, items: fields.map(field_name => ({ field_name })) } };
    }
    if (path.includes('/records/search')) return { data: { has_more: false, items: row ? [row] : [] } };
    assert.match(path, /records\?client_token=/);
    creates++;
    throw new Error('timeout');
  } };
  const start = () => createIntakeMasterService({ dataDir: dir, now, logger: {}, isUniquePublisher: () => true,
    createFeishuClient: () => client });
  service = start();
  service.store.upsertCorp({ corp_id: 'wxA', feishu_app_id: 'test', feishu_base: 'b', feishu_table: 't',
    cutoff_at: new Date(at).toISOString() });
  const { event } = service.store.recordRelationEvent({ corpId: 'wxA', externalId: 'contact', followUserId: 'seller',
    eventKey: 'event1', type: 'added', occurredAt: at });
  async function tick() { at += 60000; await service.publisher.runOnce(); }
  await tick();
  await service.close();
  service = start();
  await tick();
  assert.equal(fieldWrites, 1);
  assert.equal(creates, 0);
  fieldVisible = true;
  await tick();
  await tick();
  assert.equal(creates, 1);
  row = { record_id: 'recA', fields: { 客户编号: event.customerId } };
  await tick();
  assert.equal(service.store.getCustomerRecordId('wxA', event.customerId, JSON.stringify(['b', 't'])), 'recA');
  assert.equal(creates, 1);
});

test('跨页 Block 表格整行进入核价，首格锚点、产品和版本不丢，空块兼容纯文本', async () => {
  const values = ['产品', '说明', '单人价格', 'AI 校区增长营', '说明'.repeat(420), '16800 元'];
  const cells = values.map((_, i) => 'cell' + i);
  const blocks = [{ block_id: 'root', children: ['title', 'table'] },
    { block_id: 'title', heading2: { elements: [{ text_run: { content: '价格与团报' } }] } },
    { block_id: 'table', table: { property: { column_size: 3, row_size: 2 }, cells } }];
  const rest = values.flatMap((value, i) => [{ block_id: cells[i], children: ['p' + i], table_cell: {} },
    { block_id: 'p' + i, text: { elements: [{ text_run: { content: value } }] } }]);
  let empty = false;
  const client = createFeishuApi({ appId: 'test', appSecret: 'fixture', fetchImpl: async input => {
    const url = new URL(input);
    const ok = data => Response.json({ code: 0, data });
    if (url.pathname.includes('/auth/')) return Response.json({ code: 0, tenant_access_token: 'offline', expire: 7200 });
    if (url.pathname.endsWith('/get_node')) return ok({ node: { obj_token: 'doc', obj_type: 'docx' } });
    if (url.pathname.endsWith('/doc')) return ok({ document: { revision_id: 19 } });
    if (url.pathname.endsWith('/raw_content')) return ok({ content: '增长营单人价格为16800元' });
    assert.equal(url.searchParams.get('document_revision_id'), '19');
    if (empty) return ok({ items: [], has_more: false });
    return ok(url.searchParams.has('page_token') ? { items: rest, has_more: false }
      : { items: blocks, has_more: true, page_token: 'second' });
  } });
  const read = () => sidebarKnowledge(createFeishuReplyKnowledge(client.call, { DSH_SALES_FEISHU_PRODUCT_NODE: 'node' }),
    { messages: [], question: '增长营多少钱' });
  const { knowledge } = await read();
  assert.equal(knowledge.length, 1);
  const [item] = knowledge;
  assert.match(item.url, /node#cell3$/);
  assert.equal(item.version, '19');
  assert.equal(item.productId, 'xq-zengzhang');
  assert.equal(item.sectionTitle, '价格与团报');
  assert.match(item.text, /单人价格：16800 元$/);
  assert.equal(verifyPrices('增长营单人16800元', knowledge).text, '增长营单人16800元');
  assert.match(verifyPrices('增长营单人16801元', knowledge).text, /待核价/);
  assert.throws(() => paragraphs({ token: 'node' }, { blocks, content: '不完整的表格' }, 'wiki/'), /不完整/);
  empty = true;
  assert.match((await read()).knowledge[0].text, /16800元/);
});

test('同版本一户一档只重试失败的图，复用已上传的素材，保留已同步正文、成功图和人工备注', async t => {
  const storage = memoryStorage(t);
  const source = { files: storage.doc('files'), versions: storage.doc('versions'), outbox: storage.doc('outbox') };
  const bindings = storage.doc('customer-followup-bindings');
  const target = { id: 'target', space: 'space', renderMode: 'rich-minutes', parents: { owner: 'folder' } };
  bindings.set('lead|target', { owner: 'owner', documentId: 'doc', nodeToken: 'node', parent: 'folder' });
  source.files.set('lead', { operationId: 'op' });
  source.versions.set('lead|v1', { version: 'v1', picture: { purchases: [], contact: { canFollow: true }, fields: {} },
    notes: [], events: [] });
  source.outbox.set('op', { id: 'op', owner: 'owner', customerId: 'lead', inputVersion: 'input', version: 'v1', phase: 'queued' });
  const doc = { revision: 1, blocks: [{ id: 'human', parent: 'doc', type: 2, text: '人工备注' }] };
  const uploads = [], patches = [], renders = [];
  let appends = 0, failUpload = true, failPatch = true;
  const api = {
    node: async token => ({ node_token: token, node_type: 'origin', space_id: 'space', obj_type: 'docx',
      obj_token: 'doc', parent_node_token: 'folder' }),
    readDoc: async () => structuredClone(doc),
    async appendRich(id, revision, token, { childrenId, descendants, index }) {
      appends++;
      const nodes = descendants.map(n => ({ id: n.block_id, type: n.block_type,
        parent: childrenId.includes(n.block_id) ? id : 'nested', text: n.heading1?.elements[0].text_run.content || '', raw: {} }));
      doc.blocks.splice(index, 0, ...childrenId.map(k => nodes.find(n => n.id === k)));
      doc.blocks.push(...nodes.filter(n => n.parent === 'nested'));
      doc.revision++;
      return { block_id_relations: nodes.map(n => ({ block_id: n.id, temporary_block_id: n.id })) };
    },
    remove: assert.fail,
    async uploadImage(id, name) {
      uploads.push(name);
      if (name === 'journey' && failUpload) throw Error('upload');
      return 'file_' + name;
    },
    async replaceImage(id, blockId, revision, requestToken, { fileToken }) {
      patches.push({ blockId, fileToken, requestToken });
      if (fileToken === 'file_journey' && failPatch) throw Error('patch');
      doc.blocks.find(n => n.id === blockId).raw.image = { token: fileToken };
      doc.revision++;
    },
  };
  const run = () => createFollowupPublisher({ storage, source, readTarget: () => target, transport: () => api,
    checkInput: () => ({ owner: 'owner', inputVersion: 'input' }),
    generateGraphics: async (_, { slots }) => {
      renders.push(slots);
      return Object.fromEntries(slots.map(slot => [slot + 'Png', { fileName: slot, buffer: Buffer.from('png') }]));
    } }).run('op', { retry: true });
  const state = () => bindings.get('lead|target').ledger.images;
  await run();
  const first = state(), count = appends;
  assert.equal(first.summary.status, 'success');
  assert.equal(first.journey.status, 'failed');
  assert.equal(source.outbox.get('op').phase, 'retry');
  failUpload = false;
  await run();
  assert.equal(state().journey.fileToken, 'file_journey');
  assert.equal(state().journey.status, 'failed');
  failPatch = false;
  await run();
  await run();
  assert.equal(source.outbox.get('op').phase, 'synced');
  assert.deepEqual(state().summary, first.summary);
  assert.equal(state().journey.status, 'success');
  assert.equal(state().journey.blockId, first.journey.blockId);
  assert.deepEqual(uploads, ['summary', 'journey', 'journey']);
  assert.deepEqual(renders, [['summary', 'journey'], ['journey']]);
  assert.deepEqual(patches[1], patches[2]);
  assert.equal(appends, count);
  assert.equal(doc.blocks.find(n => n.id === 'human').text, '人工备注');
});
