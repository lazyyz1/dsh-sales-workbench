import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { dailyTableColumns } from '../company/shared/work-journal-target.mjs';

const tenantKey = 'journal-tenant';
const appId = 'cli_journal01';
const publicHost = 'journal.office.test';
const office = 'https://' + publicHost;
const encryptKey = 'test-journal-encryption';
const verificationToken = 'test-journal-verification';
const proxyToken = 'a'.repeat(48);
const beforeCutoff = Date.parse('2026-12-04T18:55:00+08:00');

test('公司日报依赖树可以在禁止加载任意销售文件的进程内直接启动', async () => {
  const directory = new URL('../company/', import.meta.url);
  for (const file of readdirSync(directory, { recursive: true }).filter(file => file.endsWith('.mjs'))) {
    const source = readFileSync(new URL(file.replaceAll('\\', '/'), directory), 'utf8');
    for (const [, specifier] of source.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)) {
      assert.ok(specifier.startsWith('node:') || new URL(specifier, new URL(file.replaceAll('\\', '/'), directory)).href
        .startsWith(directory.href), file + ': ' + specifier);
    }
  }
  const guard = registerHooks({
    load(url, context, next) {
      assert.doesNotMatch(url, /\/sales-inbox\//);
      return next(url, context);
    },
  });
  try {
    const { createWorkJournal } = await import('../company/work-journal/journal.mjs');
    const employee = { tenantId: tenantKey, personId: 'local-person', active: true, employmentEpoch: 1,
      name: '员工', department: '设计', departmentIds: ['design'] };
    const collections = new Map();
    const store = { transaction: work => work(), collection(name) {
      if (!collections.has(name)) collections.set(name, new Map());
      const map = collections.get(name);
      return { get: key => map.get(key), set: (key, value) => map.set(key, value), entries: () => [...map] };
    } };
    const now = () => beforeCutoff;
    let run;
    const journal = createWorkJournal({ tenantId: tenantKey, identity: {
      getEmployee: (tenant, id) => tenant === tenantKey && id === employee.personId ? employee : null,
      listActive: () => [employee], getAccess: () => ({ role: 'employee', departmentIds: [] }),
      onEmploymentRevoked: () => () => {},
    }, clock: { now, date: value => new Date(value + 28800000).toISOString().slice(0, 10),
      at: (date, time) => Date.parse(date + 'T' + time + '+08:00'), cutoff: () => '19:00', timezone: () => 'Asia/Shanghai' },
    scheduler: { register(task) { run = task.run; } }, store, receipts: store,
    ai: { generateStructured: async () => null }, feishu: { verifyTarget: () => assert.fail('截点前禁止发布') } });
    assert.throws(() => journal.timeline({ ...employee, tenantId: 'other-tenant' }), { status: 403 });
    assert.throws(() => journal.addEntry(employee, { text: '跨日测试', start: '23:59', end: '00:01' }), { status: 400 });
    assert.throws(() => journal.addEntry(employee, { text: '无效日期', date: '2026-02-30' }), { status: 400 });
    assert.deepEqual(journal.addEntry(employee, { text: '对齐设计 #产品 #产品', start: '10:00', end: '10:10' }).tags, ['产品']);
    assert.match((await journal.draft(employee)).text, /对齐设计/);
    await run();
    assert.equal(journal.health().lastSuccessAt, null);
    journal.dispose();
  } finally {
    guard.deregister();
  }
});

function remoteFixture() {
  const docs = new Map(), records = new Map(), requests = [];
  let failCreateRow = false, hideRows = false;
  let failPatch = false;
  const ok = data => Response.json({ code: 0, data });
  // 与真实飞书一致：结果为空时不返回 items 字段。
  const list = items => ok({ ...(items.length && { items }), has_more: false, page_token: '' });
  return { docs, records, requests, failNextRow() { failCreateRow = true; }, unhide() { hideRows = false; },
    failNextPatch() { failPatch = true; },
    async fetch(resource, init) {
      const url = new URL(resource), { pathname: path } = url;
      assert.ok(['open.feishu.cn', 'api.deepseek.com'].includes(url.hostname), '禁止外部请求：' + url.hostname);
      const method = init?.method ?? 'GET';
      const input = init?.body ? JSON.parse(init.body) : {};
      requests.push([url.hostname, path, method]);
      if (url.hostname === 'api.deepseek.com') {
        assert.equal(input.model, 'deepseek-flash');
        assert.equal(input.thinking.type, 'disabled');
        const { entries } = JSON.parse(input.messages[1].content);
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
          outcomes: [{ text: entries.at(-1).text, evidenceId: entries.at(-1).id }], plans: [],
        }) } }] });
      }
      if (path.endsWith('/oauth/token')) return Response.json({ code: 0, access_token: 'test-' + input.code });
      if (path.endsWith('/user_info')) {
        const user = init.headers.authorization.slice('Bearer test-'.length);
        return ok({ tenant_key: user === 'outsider' ? 'other-tenant' : tenantKey, user_id: user, open_id: 'ou_' + user, name: user });
      }
      if (path.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'mock-app', expire: 7200 });
      if (path.endsWith('/tenant/query')) return ok({ tenant: { tenant_key: tenantKey } });
      if (path.includes('/contact/v3/users/')) {
        const id = path.split('/').at(-1);
        return ok({ user: { user_id: id, status: { is_resigned: false }, department_ids: [id === 'engineer' ? 'dept_dev' : 'dept_design'] } });
      }
      if (path.includes('/contact/v3/departments/')) {
        const id = path.split('/').at(-1);
        return ok({ department: { open_department_id: id, name: id === 'dept_dev' ? '开发部' : '设计部' } });
      }
      if (path.endsWith('/nodes')) {
        if (method === 'GET') return list([...docs.values()].filter(doc => doc.parent === url.searchParams.get('parent_node_token')).map(doc => doc.node));
        const n = docs.size + 1;
        const node = { node_token: 'wiki_' + n, obj_token: 'doc_' + n, title: input.title, obj_type: 'docx' };
        docs.set(node.obj_token, { node, parent: input.parent_node_token, revision: 1, blocks: [] });
        return ok({ node });
      }
      if (path.includes('/docx/v1/documents/')) {
        const id = path.split('/')[5], doc = docs.get(id);
        assert.ok(doc, id);
        if (path.endsWith('/blocks')) return list([{ block_id: id, children: doc.blocks.map(block => block.block_id) }, ...doc.blocks]);
        if (path.endsWith('/children')) {
          doc.blocks.push(...input.children.map((child, i) => ({ ...child, block_id: 'block_' + (doc.blocks.length + i + 1) })));
          doc.revision++;
          return ok({});
        }
        if (path.endsWith('/batch_update')) {
          if (failPatch) {
            failPatch = false;
            return Response.json({ code: 403 }, { status: 403 });
          }
          for (const update of input.requests) doc.blocks.find(block => block.block_id === update.block_id).text.elements = update.update_text_elements.elements;
          doc.revision++;
          return ok({});
        }
        return ok({ document: { revision_id: doc.revision } });
      }
      if (path.endsWith('/fields')) return list(Object.entries(dailyTableColumns).map(([field_name, type]) => ({ field_name, type })));
      if (path.endsWith('/records/search')) return list(hideRows ? [] : [...records.values()].filter(row =>
        row.fields.同步键 === input.filter.conditions[0].value[0]));
      if (path.endsWith('/records') && method === 'POST') {
        const record_id = 'rec_' + (records.size + 1), row = { record_id, fields: input.fields };
        records.set(record_id, row);
        if (failCreateRow) {
          failCreateRow = false;
          hideRows = true;
          throw new TypeError('远端已提交，回执丢失');
        }
        return ok({ record: row });
      }
      if (path.includes('/records/') && method === 'PUT') {
        const row = records.get(path.split('/').at(-1));
        Object.assign(row.fields, input.fields);
        return ok({ record: row });
      }
      assert.fail('未知飞书模拟路径：' + path);
    },
  };
}

test('正常核心和办公网关在销售关闭时登录、补录、跨截点发布、读回、恢复和撤权', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'work-journal-stage-one-'));
  const { startWorkbenchServer } = await import('../sales-inbox/server.mjs');
  const { createOfficeGateway } = await import('../deploy/linux/office-gateway.mjs');
  const { signedEventRequest } = await import('./fixtures/feishu-bot-offline.mjs');
  let now = beforeCutoff;
  let core, gateway, profile;
  const timers = new Set(), remote = remoteFixture();
  const clock = { now: () => now, setInterval(run) { timers.add(run); return run; }, clearInterval(run) { timers.delete(run); } };
  const config = {
    port: 0, salesEnabled: false, proxyToken, cloud: true,
    company: { tenantKey }, env: { DSH_OFFICE_PUBLIC_ORIGIN: office, DSH_SALES_CONFIG_KEY: '4d'.repeat(32), DEEPSEEK_API_KEY: 'test-model' },
    feishuOAuth: { appId, appSecret: 'test-journal-password', redirectUrl: office + '/sales/feishu-return',
      callback: { encryptKey, verificationToken } },
    office: { feishuRoles: { [tenantKey]: { manager: { 'work-journal': 'manager' }, boss: { 'work-journal': 'boss' },
      designer: { sales: 'sales' } } } },
    feishuTargets: { tenantKey, workJournal: { enabled: true, tenantKey,
      dailyTable: { base: 'base_test', table: 'tbl_test' }, archive: {
        spaceId: '12345', parentNodeToken: 'wiki_test', origin: 'https://test.feishu.cn',
      } } },
  };
  const logger = { error: () => {}, warn: () => {}, log: () => {} };
  async function stop() {
    if (gateway?.listening) await new Promise(resolve => gateway.close(resolve));
    await core?.stop();
    core = null;
  }
  t.after(async () => { await stop(); rmSync(folder, { recursive: true, force: true }); });
  async function boot() {
    core = await startWorkbenchServer({ dataDir: folder, clock, fetch: remote.fetch, config, logger });
    gateway = createOfficeGateway({ coreUrl: core.origin, coreProxyToken: proxyToken, publicHost, logger,
      pool: { ensure(identity) { profile = identity; return { port: harness.address().port }; } } });
    await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
  }
  const harness = http.createServer((_req, res) => res.end('Harness 测试壳'));
  await new Promise(resolve => harness.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => harness.close(resolve)));
  const send = (path, { cookie, body, headers, raw } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: gateway.address().port, path,
      method: body || raw ? 'POST' : 'GET', headers: { host: publicHost, origin: office, ...(cookie && { cookie }),
        'content-type': 'application/json', ...headers } }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', part => { text += part; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text,
        json: () => JSON.parse(text) }));
    });
    request.once('error', reject);
    request.end(raw ?? (body && JSON.stringify(body)));
  });
  async function signIn(user, denied = false) {
    const started = await send('/office-api/login/start', { body: { plugin: 'work-journal' } });
    assert.equal(started.status, 200, started.text);
    const { url, flow } = started.json();
    const state = new URL(url).searchParams.get('state');
    const callback = await send('/sales/feishu-return?state=' + state + '&code=' + user);
    assert.equal(callback.status, denied ? 403 : 200, callback.text);
    const proof = started.headers['set-cookie'][0].split(';')[0];
    const poll = await send('/office-api/login/poll', { cookie: proof, body: { flow } });
    if (denied) return assert.equal(poll.json().state, 'denied');
    assert.equal(poll.json().state, 'ok', poll.text);
    assert.deepEqual(poll.json().next, { step: null, entry: '/?panel=work-journal' });
    return { id: poll.json().employee.id, cookie: poll.headers['set-cookie'].find(line => line.startsWith('sales_workbench=')).split(';')[0] };
  }
  const runTick = () => { for (const timer of timers) timer(); };
  async function until(predicate) {
    for (let attempt = 0; attempt < 300; attempt++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('调度未完成：' + JSON.stringify(core.health()));
  }
  const endpoint = '/office-api/work-journal/';
  await boot();
  assert.equal(core.health().salesEnabled, false);
  assert.deepEqual(core.health().scheduler.timers, ['office-offboarding', 'work-journal-publish']);
  assert.equal((await fetch(core.origin + '/sales/team-api/customers')).status, 404);
  const designer = await signIn('designer');
  assert.equal((await send('/?panel=work-journal', designer)).status, 200);
  assert.deepEqual(profile.plugins, ['work-journal']);
  assert.equal((await send('/office-api/me', designer)).json().roles.sales, undefined);
  assert.equal((await send(endpoint + 'entry', { ...designer, body: { text: '整理设计稿 #工作台', start: '09:00', end: '10:30' } })).status, 201);
  assert.equal((await send(endpoint + 'entry', { ...designer, body: { text: '拒绝跨站' }, headers: { origin: 'https://other.test' } })).status, 403);
  assert.equal((await send(endpoint + 'draft', { ...designer, body: {} })).json().source, 'model');
  runTick();
  assert.equal(remote.records.size, 0);

  const engineer = await signIn('engineer');
  const manager = await signIn('manager');
  const boss = await signIn('boss');
  await signIn('outsider', true);
  assert.equal((await send(endpoint + 'timeline?personId=' + designer.id, manager)).status, 200);
  assert.equal((await send(endpoint + 'timeline?personId=' + engineer.id, manager)).status, 403);
  assert.equal((await send(endpoint + 'timeline?personId=' + engineer.id, boss)).status, 200);
  assert.equal((await send(endpoint + 'timeline?personId=' + designer.id, engineer)).status, 403);

  now += 6 * 60000;
  remote.failNextRow();
  runTick();
  await until(() => core.health().scheduler.inFlight === 0 && core.health().workJournal.failedPending > 0);
  const key = [tenantKey, '2026-12-04', designer.id].join('|');
  const matching = () => [...remote.records.values()].filter(row => row.fields.同步键 === key);
  const initial = matching()[0];
  assert.ok(initial, JSON.stringify({ key, rows: [...remote.records.values()], requests: remote.requests.slice(-30) }));
  assert.match(initial.fields.工作详报.link, /^https:\/\/test\.feishu\.cn\/wiki\/wiki_\d+#block_\d+$/);
  assert.equal(core.health().workJournal.oldestPendingAt, new Date(beforeCutoff + 5 * 60000).toISOString());
  await stop();
  remote.unhide();
  now += 60000;
  await boot();
  runTick();
  await until(() => core.health().workJournal.pending === 0);
  assert.equal(matching().length, 1);
  const dayReport = () => send(endpoint + 'history', designer);
  assert.equal((await dayReport()).json().reports[0].published.recordId, initial.record_id);
  assert.equal((await send(endpoint + 'entry', { ...designer, body: { text: '补录当天第二条' } })).status, 201);
  remote.failNextPatch();
  runTick();
  await until(() => core.health().workJournal.failedPending === 1);
  now += 60000;
  runTick();
  await until(() => core.health().workJournal.pending === 0);
  const updated = (await dayReport()).json().reports[0].published;
  assert.equal(updated.url, initial.fields.工作详报.link);
  assert.equal(matching()[0].record_id, initial.record_id);
  assert.equal(matching()[0].fields.核心产出, '补录当天第二条');
  const doc = remote.docs.get(updated.documentId);
  assert.equal(doc.blocks.length, 2);
  assert.match(doc.blocks[1].text.elements[0].text_run.content, /补录当天第二条/);
  assert.equal(doc.blocks[0].heading1.elements[0].text_run.content, '2026-12-04');
  assert.equal((await send(endpoint + 'entry', { ...designer, body: { text: '撤权前排队' } })).status, 201);
  const payload = JSON.stringify({ schema: '2.0', header: { event_type: 'contact.user.deleted_v3', event_id: 'journal-departure',
    create_time: String(now), tenant_key: tenantKey, app_id: appId, token: verificationToken }, event: { object: { user_id: 'designer' } } });
  const signed = signedEventRequest(Buffer.from(payload), { at: now, encryptKey });
  assert.equal((await send('/sales/callback/feishu-directory', { raw: payload, headers: Object.fromEntries(signed.headers) })).status, 200);
  assert.equal((await send(endpoint + 'timeline', designer)).status, 401);
  assert.equal(core.health().workJournal.pending, 0);
  assert.equal(matching().length, 1);
  assert.ok(remote.requests.every(([host]) => host === 'open.feishu.cn' || host === 'api.deepseek.com'));
});
