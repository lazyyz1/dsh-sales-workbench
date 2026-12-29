import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDailyUpload, dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
import { createFeishuApi, createFeishuTransport } from '../sales-inbox/feishu-api.mjs';
import { definitelyRejected } from '../sales-inbox/modules/directives/notifications/feishu-card.mjs';
import { businessDate } from '../sales-inbox/sales-daily.mjs';

const credentials = { appId: 'cli_fixture', appSecret: 'fixture-secret' };
const env = { DSH_SALES_FEISHU_APP_ID: credentials.appId, DSH_SALES_FEISHU_APP_SECRET: credentials.appSecret };
const tokenPath = '/open-apis/auth/v3/tenant_access_token/internal';
const tablePath = '/open-apis/bitable/v1/apps/bascFixture/tables/tblFixture';
const nodeList = ['wiki', '+node-list', '--space-id', 'spaceFixture', '--page-size', '50', '--as', 'user', '--format', 'json'];
const docArgs = ['docs', '+fetch', '--doc', 'https://tenant.example.test/wiki/WikiFixture', '--as', 'user'];
const fake = data => Response.json({ code: 0, msg: 'success', data });
const authorized = (token = 't-fixture') => Response.json({ code: 0, msg: 'ok', tenant_access_token: token, expire: 7200 });
const rejected = (code, status = 200, headers = {}) => Response.json({ code, msg: 'fixture error' }, { status, headers });
const base = (action, ...args) => ['base', action, '--base-token', 'bascFixture', '--table-id', 'tblFixture', '--as', 'user', ...args];
const condition = key => JSON.stringify({ logic: 'and', conditions: [['同步键', '==', key]] });
const docTime = '2026-11-23T00:00:00+08:00';

function feishuFetch(handler) {
  return async (url, init) => {
    const parsed = new URL(url);
    assert.equal(parsed.origin, 'https://open.feishu.cn');
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    return handler(parsed, init, body);
  };
}

test('caches the tenant token, shares acquisition, renews five minutes before expiry and refreshes once on rejection', async () => {
  let now = Date.parse('2026-11-24T00:00:00Z');
  let tokens = 0;
  let rejectUntil = 0;
  const sent = [];
  const client = createFeishuApi({ ...credentials, now: () => now, fetchImpl: feishuFetch((url, init, body) => {
    if (url.pathname === tokenPath) {
      assert.equal(init.method, 'POST');
      assert.deepEqual(body, { app_id: credentials.appId, app_secret: credentials.appSecret });
      return authorized('t-' + ++tokens);
    }
    sent.push(init.headers.authorization);
    if (tokens <= rejectUntil) return rejected(99991663, 401);
    return fake({ items: [], has_more: false });
  }) });
  assert.equal(client.status().token, null);
  await Promise.all([client.call(nodeList), client.call(nodeList)]);
  assert.equal(tokens, 1);
  assert.deepEqual(sent, ['Bearer t-1', 'Bearer t-1']);
  now += 6_899_999;
  await client.call(nodeList);
  assert.equal(tokens, 1);
  now += 1;
  await client.call(nodeList);
  assert.equal(tokens, 2);
  rejectUntil = 2;
  await client.call(nodeList);
  assert.deepEqual(sent.slice(-2), ['Bearer t-2', 'Bearer t-3']);
  rejectUntil = 10;
  await assert.rejects(client.call(nodeList), error => error.code === 99991663 && error.definitelyNotSent);
  assert.equal(tokens, 4);
  assert.deepEqual(client.status().token, { ok: true, at: new Date(now).toISOString() });
  assert.doesNotMatch(JSON.stringify(client.status()), /fixture-secret|t-4/);
});

test('backs off on HTTP 429 and Feishu frequency codes without retrying an uncertain send', async () => {
  const waits = [];
  let requests = 0;
  const client = createFeishuApi({ ...credentials, sleep: async ms => { waits.push(ms); },
    fetchImpl: feishuFetch(url => {
      if (url.pathname === tokenPath) return authorized();
      requests++;
      if (requests === 1) return rejected(99991400, 429, { 'retry-after': '1' });
      if (requests === 2) return rejected(1254290);
      if (requests === 3) return fake({ items: [], has_more: false });
      if (requests === 4) throw Object.assign(new Error('connection failure'), { cause: { code: 'ENOTFOUND' } });
      if (requests === 5) throw Object.assign(new Error('closed after dispatch'), { cause: { code: 'UND_ERR_SOCKET' } });
      return rejected(1255001);
    }),
  });
  await client.call(nodeList);
  assert.deepEqual(waits, [1000, 500]);
  await assert.rejects(client.call(nodeList), error => error.definitelyNotSent && /检查网络/.test(error.message));
  await assert.rejects(client.call(nodeList), error => !error.definitelyNotSent && /未确认/.test(error.message));
  await assert.rejects(client.call(nodeList), error => !error.definitelyNotSent && /飞书错误码 1255001/.test(error.message));
  assert.equal(requests, 6);
});

test('取令牌失败尚未发消息，但超时、重置与解析中断仍不重试', async () => {
  for (const [token,expected] of [
    [() => rejected(1255001,503),true],
    [() => rejected(1,504),false],
    [() => rejected(1,408),false],
    [() => rejected(10014),true],
    [() => { throw new DOMException('','TimeoutError'); },false],
    [() => { throw Object.assign(new Error(),{ cause:{ code:'ECONNRESET' } }); },false],
    [() => new Response('{'),false],
  ]) {
    const client = createFeishuApi({ ...credentials, fetchImpl:feishuFetch(url => {
      assert.equal(url.pathname,tokenPath);
      return token();
    }) });
    let posts = 0;
    await assert.rejects(client.authorized('/im/v1/messages',{ method:'POST',preSend:() => posts++ }),error => {
      assert.equal(error.beforeMessageSend,true);
      assert.equal(error.definitelyNotSent,expected);
      assert.equal(definitelyRejected(error),expected);
      return true;
    });
    assert.equal(posts,0);
  }
});

test('实际响应状态与业务码独立传递，含糊回执不触发内建令牌刷新或频控重试', async () => {
  for (const [status,code,id,expected] of [
    [200,230001,null,true],[200,1255001,null,false],[422,1,null,true],
    [503,99991400,null,false],[502,99991663,null,false],[429,99991400,'invalid',false],
    [200,99991663,'om_accepted',false],[408,99991672,null,false],
  ]) {
    let posts = 0;
    const client = createFeishuApi({ ...credentials, sleep:async () => {},fetchImpl:feishuFetch(url => {
      if (url.pathname === tokenPath) return authorized();
      posts++;
      return Response.json({ code,data:{ message_id:id } },{ status });
    }) });
    await assert.rejects(client.authorized('/im/v1/messages',{ method:'POST' }),error => {
      assert.deepEqual([error.httpStatus,error.code,error.hasMessageId,error.definitelyNotSent],
        [status,code,id !== null,expected]);
      assert.equal(definitelyRejected(error),expected);
      return true;
    });
    assert.equal(posts,1);
  }
  for (const error of [{ httpStatus:500 },{ status:503 },{ httpStatus:408 },{ httpStatus:200 },
    { httpStatus:403,diagnostic:{ stage:'json' } },{ httpStatus:400,hasMessageId:true },
    { httpStatus:429,cause:{ code:'ECONNRESET' } },{ name:'AbortError',code:'ENOTFOUND' }])
    assert.equal(definitelyRejected({ ...error,definitelyNotSent:true }),false);
});

test('marks a token failure as unsent, reports the attempt, and can obtain a token on retry', async () => {
  let count = 0;
  const client = createFeishuApi({ ...credentials, fetchImpl: feishuFetch(url => {
    if (url.pathname === tokenPath) return ++count === 1 ? rejected(10014) : authorized();
    return fake({ items: [], has_more: false });
  }) });
  await assert.rejects(client.call(nodeList), error => error.definitelyNotSent && error.code === 10014);
  assert.equal(client.status().token.ok, false);
  assert.match(client.status().token.message, /10014/);
  await client.call(nodeList);
  assert.equal(client.status().token.ok, true);
});

test('Base 同键合并查询，字段列表强制刷新，缓存从刷新开始保留 60 秒', async () => {
  let at = 0, calls = 0;
  const client = createFeishuApi({ ...credentials, now: () => at, fetchImpl: feishuFetch(url => {
    if (url.pathname === tokenPath) return authorized();
    if (url.pathname === tablePath + '/fields')
      return fake({ items: [{ field_id: 'fldKey', field_name: '字段' + ++calls, type: 1 }], has_more: false });
    return fake({ items: [], has_more: false });
  }) });
  const read = async () => (await client.call(base('+record-list'))).fields;
  assert.deepEqual(await Promise.all([read(), read()]), [['字段1'], ['字段1']]);
  at = 1000;
  await client.call(base('+field-list'));
  at = 60999;
  assert.deepEqual(await read(), ['字段2']);
  at = 61000;
  assert.deepEqual(await Promise.all([read(), read()]), [['字段3'], ['字段3']]);
  assert.equal(calls, 3);
});

test('新增 Base 路径时回收已过期字段，保留未过期和仍在途的条目', async t => {
  let at = 0;
  const pending = Promise.withResolvers();
  const empty = () => fake({ items: [], has_more: false });
  const client = createFeishuApi({ ...credentials, now: () => at, fetchImpl: feishuFetch(url => {
    if (url.pathname === tokenPath) return authorized();
    if (url.pathname.endsWith('/tblSlow/fields')) return pending.promise;
    return empty();
  }) });
  const read = id => client.call(base('+record-list').map(arg => arg === 'tblFixture' ? id : arg));
  await read('tblOld');
  const slow = read('tblSlow');
  at = 30000;
  await read('tblFresh');
  // 仅观察清扫动作，避免给生产 API 添加缓存调试入口。
  const deleted = t.mock.method(Map.prototype, 'delete');
  at = 60000;
  try {
    await read('tblNew');
    const path = tablePath.slice('/open-apis'.length).replace('tblFixture', '');
    const sweep = deleted.mock.calls.find(call => call.arguments[0] === path + 'tblOld');
    assert.ok(sweep?.result);
    assert.deepEqual([...sweep.this.keys()].sort(), ['tblFresh', 'tblNew', 'tblSlow'].map(id => path + id));
  } finally {
    deleted.mock.restore();
    pending.resolve(empty());
    await slow;
  }
});

test('adapts paginated fields, projected filtered records and create/update cells to the CLI contract', async () => {
  const schema = [{ field_id: 'fldKey', field_name: '同步键', type: 1 },
    { field_id: 'fldGrade', field_name: '正式评级', type: 3, property: { options: [{ id: 'optA', name: 'A', color: 3 }] } },
    { field_id: 'fldDate', field_name: '统计日期', type: 5 }];
  const before = Date.parse(docTime);
  const fields = { 同步键: [{ type: 'text', text: '业务' }, { type: 'text', text: '键' }], 正式评级: 'A', 统计日期: before };
  const writes = [];
  let searches = 0;
  const client = createFeishuApi({ ...credentials, fetchImpl: feishuFetch((url, init, body) => {
    if (url.pathname === tokenPath) return authorized();
    if (url.pathname === tablePath + '/fields') {
      if (!url.searchParams.get('page_token')) return fake({ items: schema.slice(0, 2), has_more: true, page_token: 'next', total: 3 });
      assert.equal(url.searchParams.get('page_token'), 'next');
      return fake({ items: schema.slice(2), has_more: false, total: 3 });
    }
    if (url.pathname === tablePath + '/records/search') {
      assert.equal(init.method, 'POST');
      assert.equal(url.searchParams.get('page_size'), '2');
      assert.deepEqual(body, { field_names: ['同步键', '正式评级', '统计日期'],
        filter: { conjunction: 'and', conditions: [{ field_name: '同步键', operator: 'is', value: ['业务键'] }] } });
      if (++searches === 2) return fake({ total: 0, has_more: false });
      return fake({ items: [{ record_id: 'recFixture', fields }], total: 2, has_more: true, page_token: 'cursor' });
    }
    writes.push({ path: url.pathname, method: init.method, body });
    return fake({ record: { record_id: 'recFixture', fields: body.fields } });
  }) });
  assert.deepEqual(await client.call(base('+field-list')), { total: 3, fields: [
    { id: 'fldKey', name: '同步键', type: 'text' },
    { id: 'fldGrade', name: '正式评级', type: 'select', multiple: false, options: [{ id: 'optA', name: 'A', color: 3 }] },
    { id: 'fldDate', name: '统计日期', type: 'datetime' },
  ] });
  const query = base('+record-list', '--limit', '2', '--format', 'json', '--field-id', '同步键',
    '--field-id', 'fldGrade', '--field-id', '统计日期', '--filter-json', condition('业务键'));
  assert.deepEqual(await client.call(query), {
    fields: ['同步键', '正式评级', '统计日期'], field_id_list: ['fldKey', 'fldGrade', 'fldDate'],
    field_type_list: ['text', 'select', 'datetime'], record_id_list: ['recFixture'],
    data: [['业务键', ['A'], new Date(before).toISOString()]], has_more: true, next_offset: 1,
  });
  const empty = await client.call(query);
  assert.deepEqual(empty.record_id_list, []);
  assert.deepEqual(empty.data, []);
  assert.equal(empty.has_more, false);
  assert.deepEqual(empty.fields, ['同步键', '正式评级', '统计日期']);
  const create = await client.call(base('+record-upsert', '--json', JSON.stringify({ 同步键: '业务键', 正式评级: ['A'], 统计日期: docTime })));
  const update = await client.call(base('+record-upsert', '--record-id', 'recFixture', '--json', JSON.stringify({ 统计日期: '2026-11-23 00:00' })));
  assert.deepEqual(create, { created: true, record: { record_id: 'recFixture',
    fields: { 同步键: '业务键', 正式评级: ['A'], 统计日期: new Date(before).toISOString() } } });
  assert.deepEqual(update, { updated: true, record: { record_id: 'recFixture', fields: { 统计日期: new Date(before).toISOString() } } });
  assert.deepEqual(writes, [
    { path: tablePath + '/records', method: 'POST', body: { fields: { 同步键: '业务键', 正式评级: 'A', 统计日期: before } } },
    { path: tablePath + '/records/recFixture', method: 'PUT', body: { fields: { 统计日期: before } } },
  ]);
  await assert.rejects(client.call(base('+record-list', '--field-id', '不存在')), /找不到字段/);
  assert.equal(searches, 2);
});

test('adapts wiki nodes, raw keyword excerpts and paginated document block anchors for reply knowledge', async () => {
  const env = { DSH_SALES_FEISHU_PRODUCT_NODE: 'WikiFixture', DSH_SALES_FEISHU_WIKI_URL: 'https://open.feishu.cn/wiki/' };
  const { createFeishuReplyKnowledge } = await import('../sales-inbox/feishu-reply-knowledge.mjs');
  const nodes = [{ node_token: 'WikiFixture', obj_token: 'DocFixture', obj_type: 'docx', title: '产品资料', has_child: false }];
  const client = createFeishuApi({ ...credentials, fetchImpl: feishuFetch((url) => {
    const path = url.pathname;
    if (path === tokenPath) return authorized();
    if (path === '/open-apis/wiki/v2/spaces/spaceFixture/nodes') {
      assert.equal(url.searchParams.get('page_size'), '50');
      return fake({ items: nodes, has_more: true, page_token: 'pageWiki' });
    }
    if (path === '/open-apis/wiki/v2/spaces/get_node') {
      assert.equal(url.searchParams.get('token'), 'WikiFixture');
      return fake({ node: nodes[0] });
    }
    if (path === '/open-apis/docx/v1/documents/DocFixture/raw_content') {
      return fake({ content: '产品介绍\n先说客户为什么需要\n再讲交付细则\n其他内容' });
    }
    if (path === '/open-apis/docx/v1/documents/DocFixture') {
      return fake({ document: { document_id: 'DocFixture', revision_id: 7, title: '产品介绍' } });
    }
    assert.equal(path, '/open-apis/docx/v1/documents/DocFixture/blocks');
    assert.equal(url.searchParams.get('document_revision_id'), '7');
    if (!url.searchParams.get('page_token')) return fake({ items: [
      { block_id: 'DocFixture', block_type: 1, children: ['HeadA', 'BlockA'], page: { elements: [] } },
      { block_id: 'HeadA', block_type: 4, parent_id: 'DocFixture', heading2: { elements: [{ text_run: { content: '招生获客坊价格' } }] } },
    ], has_more: true, page_token: 'docPageTwo' });
    return fake({ items: [{ block_id: 'BlockA', block_type: 2, parent_id: 'DocFixture', text: { elements: [
      { text_run: { content: '招生获客坊费用需要根据参与人数与交付安排进行核实，包含 A&B 对比。' } },
    ] } }], has_more: false });
  }) });
  assert.deepEqual(await client.call(nodeList), { nodes, has_more: true, page_token: 'pageWiki' });
  assert.deepEqual(await client.call([...docArgs, '--scope', 'keyword', '--keyword', '先说客户为什么需要',
    '--context-after', '1', '--doc-format', 'markdown']), {
    document: { document_id: 'DocFixture', revision_id: 7,
      content: '<fragment mode="keyword" keyword="先说客户为什么需要">\n先说客户为什么需要\n再讲交付细则\n</fragment>', reference_map: {} },
  });
  const adapted = await client.call([...docArgs, '--doc-format', 'xml', '--detail', 'with-ids']);
  assert.equal(adapted.document.revision_id, 7);
  assert.match(adapted.document.content, /<h2 id="HeadA">招生获客坊价格<\/h2>[\s\S]+<p id="BlockA">.*A&amp;B/);
  const readKnowledge = createFeishuReplyKnowledge(client.call, env);
  const knowledge = await readKnowledge({ messages: [{ direction: 'incoming', text: '请问招生获客坊价格是多少？' }], followups: [] });
  assert.equal(knowledge.status, 'matched');
  assert.equal(knowledge.candidates[0].section, '招生获客坊价格');
  assert.match(knowledge.candidates[0].url, /WikiFixture#BlockA$/);
  assert.match(knowledge.candidates[0].excerpt, /A&B/);
});

test('云端应用跨页读取表格块，用单元格 ID 引用一整行知识', async () => {
  const { createFeishuReplyKnowledge } = await import('../sales-inbox/feishu-reply-knowledge.mjs');
  const values = ['产品', '团报价', 'AI 校区经营坊', '2 人同报每人 7300 元'];
  const cells = values.map((_, i) => 'Cell' + i);
  const client = createFeishuApi({ ...credentials, fetchImpl: feishuFetch(url => {
    if (url.pathname === tokenPath) return authorized();
    if (url.pathname.endsWith('/get_node')) return fake({ node: { obj_token: 'Doc', obj_type: 'docx' } });
    if (url.pathname.endsWith('/documents/Doc')) return fake({ document: { revision_id: 12 } });
    assert.ok(url.pathname.endsWith('/documents/Doc/blocks'));
    if (!url.searchParams.has('page_token')) return fake({ items: [
      { block_id: 'Doc', children: ['Heading', 'Table'] },
      { block_id: 'Heading', parent_id: 'Doc', heading2: { elements: [{ text_run: { content: '价格与团报' } }] } },
      { block_id: 'Table', parent_id: 'Doc', children: cells, table: { property: { column_size: 2, row_size: 2 }, cells } },
    ], has_more: true, page_token: 'cells' });
    return fake({ items: cells.flatMap((id, i) => [
      { block_id: id, parent_id: 'Table', table_cell: {}, children: ['Text' + i] },
      { block_id: 'Text' + i, parent_id: id, text: { elements: [{ text_run: { content: values[i] } }] } },
    ]), has_more: false });
  }) });
  const read = createFeishuReplyKnowledge(client.call, { DSH_SALES_FEISHU_PRODUCT_NODE: 'Node' });
  const { candidates } = await read({ messages: [{ direction: 'incoming', text: '经营坊两个人报什么价' }] });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].excerpt, '产品：AI 校区经营坊；团报价：2 人同报每人 7300 元');
  assert.match(candidates[0].url, /Node#Cell2$/);
});

test('selects CLI without credentials or with explicit cli, and routes app credentials to the application adapter', async () => {
  const calls = [];
  const cli = async (...args) => { calls.push(args); return { cli: true }; };
  const withBoth = createFeishuTransport({ env, cli, fetchImpl: feishuFetch(url =>
    url.pathname === tokenPath ? authorized() : fake({ items: [], has_more: false })) });
  assert.equal(withBoth.status().mode, 'app');
  assert.deepEqual(await withBoth.call(nodeList, 'CLI 错误'), { nodes: [], has_more: false });
  assert.equal(createFeishuTransport({ env: { ...env, DSH_SALES_FEISHU_MODE: 'app' }, cli }).status().mode, 'app');
  for (const settings of [{}, { DSH_SALES_FEISHU_APP_ID: 'cli_fixture', DSH_SALES_FEISHU_MODE: 'app' },
    { ...env, DSH_SALES_FEISHU_MODE: 'cli' }]) {
    const transport = createFeishuTransport({ env: settings, cli });
    assert.deepEqual(await transport.check(), { mode: 'cli', token: null, permissionHints: [] });
    assert.deepEqual(await transport.call(nodeList, 'CLI 错误'), { cli: true });
  }
  assert.deepEqual(calls, Array.from({ length: 3 }, () => [nodeList, 'CLI 错误']));
});

test('connection checks expose token acquisition and resource permission hints and recover when access is granted', async () => {
  let now = 0;
  let allow = false;
  let calls = 0;
  const client = createFeishuTransport({ env, now: () => now, fetchImpl: feishuFetch(url => {
    calls++;
    if (url.pathname === tokenPath) return authorized();
    if (url.pathname === tablePath + '/fields') return allow ? fake({ items: [], has_more: false }) : rejected(1254302);
    return allow ? fake({ items: [], has_more: false }) : rejected(99991679, 403);
  }) });
  const target = { baseToken: 'bascFixture', tables: ['tblFixture', 'tblFixture'], wikiSpace: 'spaceFixture' };
  const status = await client.check(target);
  assert.equal(status.mode, 'app');
  assert.equal(status.token.ok, true);
  assert.equal(status.knowledgePermission, 'denied');
  assert.equal(status.permissionHints.length, 2);
  assert.ok(status.permissionHints.some(hint => hint.includes('多维表格协作者')));
  assert.ok(status.permissionHints.some(hint => hint.includes('知识库成员')));
  assert.equal(calls, 3);
  assert.deepEqual(await client.check(target), status);
  assert.equal(calls, 3);
  allow = true;
  now += 60_001;
  const recovered = await client.check(target);
  assert.equal(recovered.knowledgePermission, 'readable');
  assert.deepEqual(recovered.permissionHints, []);
  assert.equal(calls, 5);
});

test('app-mode versioned daily upload recovers a committed create by reading the original row, without sending twice', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'feishu-daily-sqlite-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const labels = [...Object.keys(dailyUploadFields)];
  const types = Object.values(dailyUploadFields).map(type => ({ text: 1, datetime: 5, number: 2 })[type]);
  const schema = labels.map((field_name, index) => ({ field_name, field_id: 'fld' + index, type: types[index] }));
  let writes = 0;
  let stored;
  const client = createFeishuTransport({ env, fetchImpl: feishuFetch((url, init, body) => {
    if (url.pathname === tokenPath) return authorized();
    if (url.pathname === tablePath + '/fields') return fake({ items: schema, has_more: false, total: schema.length });
    if (url.pathname === tablePath + '/records/search') {
      assert.deepEqual(body.filter.conditions, [{ field_name: '同步键', operator: 'is', value: ['2026-11-23|owner-1'] }]);
      return fake({ items: stored ? [stored] : [], has_more: false, total: stored ? 1 : 0 });
    }
    assert.equal(url.pathname, tablePath + '/records');
    assert.equal(init.method, 'POST');
    writes++;
    const cells = Object.fromEntries(schema.map(field => [field.field_name,
      field.type === 1 ? [{ type: 'text', text: body.fields[field.field_name] }] : body.fields[field.field_name]]));
    stored = { record_id: 'recDaily', fields: cells };
    throw Object.assign(new Error('response lost after commit'), { cause: { code: 'UND_ERR_SOCKET' } });
  }) });
  const service = () => createDailyUpload({
    file: join(folder, 'personnel-feishu-sync.json'), table: 'tblFixture', url: 'https://fixture.test/base', dateFor: businessDate,
    callFeishu: (action, args) => client.call(base(action, ...args)),
  });
  const day = '2026-11-23';
  const person = { id: 'owner-1', name: '销售甲' };
  const report = { metrics: { wechatAdded: 3, communicationConfirmed: 2, appointmentConfirmed: 1, diagnosisConfirmed: 0 },
    activity: { followEvents: 3, phoneCustomers: 0 } };
  await assert.rejects(service().upload(person, day, () => report), /结果待核对/);
  assert.equal(service().status(person, day, report).syncState, 'needs-review');
  const receipt = await service().upload(person, day, () => report);
  assert.equal(receipt.recordId, 'recDaily');
  assert.equal(receipt.created, true);
  assert.equal(service().status(person, day, report).syncState, 'synced');
  assert.deepEqual(await service().upload(person, day, () => report), receipt);
  assert.equal(writes, 1);
});
