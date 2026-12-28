import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createBossBoardPluginService } from '../boss-board/service.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { actorContext, can } from '../sales-inbox/platform/authorization.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { reportBoardAccess } from '../scripts/report-board-access.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

const origin = 'https://offline.example';
const actions = ['quickNote', 'portrait', 'crm', 'uploadScreenshot', 'confirmScreenshot', 'uploadRecording', 'coach', 'handoffSave'];
const permissions = value => ({ ...Object.fromEntries(actions.map(action => [action, value])), deleteManualCustomer: false });
const tokenFor = (f, person) => f.sessions.issue(person.id,
  { sessionKind: 'sales_wecom', corpId: f.corp, userId: person.name }).token;
function request(f, path, { token, cookie, body, headers, method = body === undefined ? 'GET' : 'POST' } = {}) {
  const url = new URL(path, origin);
  const json = body !== undefined && !(body instanceof FormData || Buffer.isBuffer(body));
  return f.core.routes.get(routeFor(url.pathname).path)(new Request(url, { method,
    headers: { origin, ...(cookie && { cookie }), ...(token && { authorization: 'Bearer ' + token }),
      ...(json && { 'content-type': 'application/json' }), ...headers },
    body: json ? JSON.stringify(body) : body }));
}
function colleague(f) {
  const peer = f.employee('west', 'sales_rep');
  f.write(db => {
    const update = db.prepare('UPDATE people_access SET teams=? WHERE person_id=?');
    update.run('["east"]', f.seller.id);
    update.run('["west"]', peer.id);
  });
  return peer;
}
async function denied(pending, expected) {
  const response = await pending, body = await response.json();
  assert.equal(response.status, 403, JSON.stringify(body));
  assert.deepEqual([body.code, body.canEdit, body.readOnly], ['READ_ONLY', false, true]);
  assert.deepEqual(body.access, expected);
}
function login(f, person) {
  const identity = { appId: 'app', tenantKey: 'tenant', name: person.name, userId: person.name, openId: 'ou_' + person.name };
  return f.accounts.loginCompanyFeishu(identity, identity).headers.get('set-cookie').split(';')[0];
}

test('默认列表和分组只计本人，全公司搜索、游标和权限字段按 scope 隔离', async t => {
  const f = fixture(t), peer = colleague(f);
  f.customer('mine');
  f.customer('west', peer, { name: '西区同事' });
  f.customer('foreign', peer, { tenantKey: 'foreign' });
  f.customer('unknown', peer, { wecom: { corpId: 'unregistered' } });
  const page = await f.http('customers');
  assert.deepEqual(page, await f.http('customers?scope=mine'));
  assert.deepEqual(page.items.map(c => c.id), ['mine']);
  assert.equal(page.counts.P2_WAITING, 1);
  const mine = page.items[0];
  assert.deepEqual(mine.access, { relation: 'owner', readOnlyReason: null, ownerName: 'seller', wecomAccountName: 'seller',
    actions: { ...permissions(true), handoffSave: false } });
  assert.deepEqual((await f.http('customers?q=西区')).items, []);
  const all = await f.http('customers?scope=all');
  assert.equal(all.counts.P2_WAITING, 2);
  assert.deepEqual(all.items.map(c => c.id), ['mine', 'west']);
  const [card] = (await f.http('customers?scope=all&q=西区')).items;
  assert.equal(card.id, 'west');
  assert.deepEqual([card.readOnly, card.canEdit, card.access.relation, card.access.actions], [true,false,'colleague',permissions(false)]);
  const { nextCursor } = await f.http('customers?scope=all&limit=1');
  assert.ok(nextCursor);
  assert.equal((await f.http('customers?scope=mine&limit=1&cursor=' + nextCursor, { status: 400 })).code, 'CURSOR_INVALID');
  assert.equal((await f.http('customers?scope=all&limit=1&cursor=' + nextCursor)).items[0].id, 'west');
  for (const scope of ['xxx', '', 'all&scope=mine']) {
    assert.equal((await f.http('customers?scope=' + scope, { status: 400 })).code, 'INVALID_ARGUMENT');
  }
  for (const id of ['foreign', 'unknown']) {
    for (const suffix of ['', '/evidence']) assert.equal((await f.http('customers/' + id + suffix, { status: 404 })).code, 'CUSTOMER_NOT_FOUND');
    assert.equal((await f.http('sidebar/coach', { body: { customerId: id }, status: 404 })).code, 'CUSTOMER_NOT_FOUND');
  }
  assert.deepEqual((await f.http('view-audit', { who: f.admin })).items, []);
});

test('跨组销售可看时间线、证据、截图、录音，五分钟内重复查看和 Range 合并，负责人不留痕', async t => {
  const f = fixture(t, { screenshotFetch: () => Response.json({ choices: [{ message: { content: JSON.stringify({
    chatPartnerTitle: '客户', messages: [{ direction: 'incoming', content: '截图内容', imageIndex: 0 }] }) } }] }) });
  const peer = colleague(f), owner = tokenFor(f, f.seller), viewer = tokenFor(f, peer);
  const id = weComCustomerId(f.corp, 'media'), path = '/sales/m-api/customers/' + id;
  f.customer(id, f.seller, { name: '客户', wecom: { corpId: f.corp, memberId: 'seller', externalId: 'media' } });
  const png = Buffer.from('89504e470d0a1a0a', 'hex'), form = new FormData();
  form.append('images', new Blob([png], { type: 'image/png' }), 'shot.png');
  const upload = await request(f, path + '/screenshots', { token: owner, body: form });
  assert.equal(upload.status, 200, await upload.clone().text());
  const { pendingBatchId } = await upload.json();
  assert.equal((await request(f, path + '/screenshots/confirm', { token: owner, body: { pendingBatchId } })).status, 200);
  const hash = value => createHash('sha256').update(value).digest('hex');
  const bytes = Buffer.from('sample audio'), sha256 = hash(bytes);
  const dir = join(f.folder, 'recordings', hash('tenant'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, sha256), bytes);
  const row = { id: 'audio-1', tenant: 'tenant', customerId: id, size: bytes.length, sha256, extension: 'm4a',
    duration: 2, occurredAt: new Date(f.now()).toISOString(), type: 'audio/mp4' };
  f.write(db => db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)').run(row.id,id,row.tenant,sha256,row.occurredAt,JSON.stringify(row)));
  const audit = () => f.storage.read(db => db.prepare('SELECT viewer_id,resource_type,resource_id FROM customer_view_audit ORDER BY id').all());
  for (const token of [owner, viewer, viewer]) {
    const readOnly = token === viewer;
    const detail = await request(f, path, { token }), evidence = await request(f, path + '/evidence', { token });
    assert.deepEqual([detail.status, evidence.status], [200,200]);
    const data = await detail.json(), page = await evidence.json();
    assert.deepEqual([data.readOnly, data.customer.readOnly, page.readOnly], [readOnly,readOnly,readOnly]);
    assert.deepEqual(data.access, data.customer.access);
    assert.deepEqual(page.access, data.access);
    assert.ok(data.customer.events.some(e => e.type === '截图' && e.imageUrl === page.messages[0].imageUrl));
    if (readOnly) assert.equal(page.messages[0].mediaRef, null);
    for (const [url, expected] of [[page.messages[0].imageUrl,png], [page.recordings[0].mediaUrl,bytes]]) {
      const media = await request(f, url, { token });
      assert.equal(media.status, 200);
      assert.equal(media.headers.get('x-customer-read-only'), String(readOnly));
      assert.equal(media.headers.get('x-customer-can-edit'), String(!readOnly));
      assert.deepEqual(Buffer.from(await media.arrayBuffer()), expected);
    }
    for (const range of ['bytes=0-3','bytes=4-7']) {
      const partial = await request(f, page.recordings[0].mediaUrl, { token, headers: { range } });
      assert.equal(partial.status, 206);
      assert.equal((await partial.arrayBuffer()).byteLength, 4);
    }
    if (!readOnly) assert.deepEqual(audit(), []);
  }
  assert.deepEqual(audit().map(r => [r.viewer_id, r.resource_type]), ['detail','evidence','screenshot','recording'].map(type => [peer.id,type]));
  assert.equal(audit().at(-1).resource_id, row.id);
  f.advance(300000);
  assert.equal((await request(f, path, { token: viewer })).status, 200);
  assert.equal(audit().length, 5);
  f.write(db => db.prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(peer.id));
  const revoked = await request(f, path, { token: viewer });
  assert.equal(revoked.status, 403);
  assert.equal((await revoked.json()).code, 'MOBILE_SALES_REVOKED');
  assert.equal(audit().length, 5);
});

test('历史代管和跨组销售的所有客户写入都在改动数据、消耗额度或调用模型前拒绝', async t => {
  let calls = 0;
  const f = fixture(t, { screenshotFetch: () => { calls++; throw new Error('unexpected model'); } });
  const peer = colleague(f), token = tokenFor(f, peer), id = 'shared', path = '/sales/m-api/customers/' + id;
  f.customer(id);
  f.legacyDeputy(f.corp, f.seller.name, peer.id);
  const before = f.storage.getCustomer(id);
  const expected = { relation: 'colleague', readOnlyReason: 'not_owner', ownerName: 'seller', wecomAccountName: 'seller', actions: permissions(false) };
  const shot = new FormData();
  shot.append('images', new Blob([Buffer.from('89504e470d0a1a0a','hex')], { type: 'image/png' }), 'shot.png');
  const access = (await (await request(f, path, { token })).json()).access;
  assert.deepEqual(access, expected);
  for (const [suffix, body, headers] of [
    ['quick-note', { version: 1, text: '拒绝' }], ['portrait', { version: 'v', changes: { city: { value: '杭州' } } }],
    ['crm', { version: 1, patch: { stage: 'proposal' } }], ['crm/confirm-grade', { version: 1 }], ['crm/suggestion', {}],
    ['crm/regrade', { apply: true }], ['screenshots', shot], ['screenshots/confirm', { pendingBatchId: 'batch' }],
    ['screenshots/discard', { pendingBatchId: 'batch' }], ['recordings?extension=wav', Buffer.from('RIFF'), { 'content-type': 'audio/wav' }],
    ['handoffs', { customerVersion: 1, idempotencyKey: 'handoff', promises: [] }], ['deals', {}],
  ]) await denied(request(f, path + '/' + suffix, { token, body, headers }), expected);
  await denied(request(f, '/sales/m-api/sidebar/coach', { token, body: { customerId: id, question: '下一步' } }), expected);
  assert.equal(calls, 0);
  assert.deepEqual(f.storage.getCustomer(id), before);
  assert.deepEqual(f.storage.doc('customer-dossiers').entries(), []);
  assert.deepEqual(f.storage.doc('quick-note-rate').entries(), []);
  assert.deepEqual(f.storage.doc('mobile-recording-upload-rate').entries(), []);
  for (const table of ['pending_screenshot_batches','confirmed_screenshot_batches','evidence_messages','phone_recordings','audio_transcription_jobs','handoff_packets']) {
    assert.equal(f.storage.read(db => db.prepare('SELECT count(*) AS n FROM ' + table).get().n), 0, table);
  }
  const admin = tokenFor(f, f.admin);
  const accountPath = '/sales/m-api/wecom-accounts/' + f.corp + '/seller';
  const rename = await request(f, accountPath, { token: admin, method: 'PATCH', body: { displayName: '别名', deputy: null } });
  assert.equal(rename.status, 200);
  assert.equal((await rename.json()).account.displayName, '别名');
  for (const deputy of [false, 0, '', { personId: peer.id, until: new Date(f.now() + 60000).toISOString() }]) {
    const patch = await request(f, accountPath, { token: admin, method: 'PATCH', body: { displayName: '拒绝', deputy } });
    assert.equal(patch.status, 400);
    assert.equal((await patch.json()).code, 'INVALID_ARGUMENT');
  }
  const [account] = (await f.http('wecom-accounts')).accounts;
  assert.deepEqual([account.displayName, account.deputy], ['别名', null]);
});

test('旧团队入口同公司可看，跨负责人日报、AI、跟进档案和录音均禁止写入', async t => {
  const f = fixture(t);
  const id = weComCustomerId(f.corp,'shared');
  f.customer(id);
  const before = f.storage.getCustomer(id);
  const expected = { relation: 'colleague', readOnlyReason: 'not_owner', ownerName: 'seller', wecomAccountName: 'seller', actions: permissions(false) };
  for (const person of [f.admin, f.manager, colleague(f)]) {
    const cookie = login(f, person);
    const api = (url, body) => request(f, '/sales/team-api/' + url, { cookie, body });
    const detail = await api('customers?id=' + id);
    assert.equal(detail.status, 200);
    assert.deepEqual((await detail.json()).lead.access, expected);
    for (const action of ['queue-status','follow','plan','purchase-select','dossier-edit','dossier-repair-preview',
      'dossier-organize','master-upload','communication-confirm','communication-suggest','grade-suggest','funnel-fact','deal-add']) {
      await denied(api('daily', { action, id, onBehalfOf: f.seller.id }), expected);
    }
    for (const action of ['organize','organize-conversation','review-followup','plan','cancel','retry-sync','overwrite-ai']) {
      await denied(api('followup', { action, id }), expected);
    }
    for (const action of ['portrait','reply','review','case-draft']) await denied(api('chat', { action, leadId: id }), expected);
    const list = await (await api('recordings?customerId=' + id)).json();
    assert.deepEqual([list.canEdit,list.canUpload], [false,false]);
    await denied(api('recordings-upload?customerId=' + id, Buffer.from('RIFF')), expected);
    await denied(api('recordings?customerId=' + id + '&recordingId=unknown', { action: 'retry' }), expected);
    if (person === f.admin) await denied(api('followup-settings', { action: 'bind', id }), expected);
  }
  assert.deepEqual(f.storage.getCustomer(id), before);
});

test('旧管理员权限不能打开看板，显式授权和撤销对 PC、Harness 及手机旧票即时生效', async t => {
  const f = fixture(t);
  const service = createBossBoardPluginService({ getHost: () => f.core.bossBoardHost, now: f.now });
  const path = '/api/boss-board/v1/departments/sales';
  const boss = { sessionKind: 'boss_feishu' };
  for (const role of ['admin', 'manager', 'owner', 'super_admin', 'boss']) {
    const person = f.employee('legacy-' + role, role);
    const cookie = login(f, person);
    const board = (path, headers = { cookie }) => service.handleWeb(new Request(origin + path, { headers }), { isHarnessManager: true });
    if (role !== 'boss') assert.equal(can(actorContext(person.id, role), 'boss:board'), false);
    assert.deepEqual(f.accounts.boardRolesFor(person), []);
    assert.throws(() => f.sessions.issue(person.id, boss), { status: 403, code: 'MOBILE_BOARD_FORBIDDEN' });
    for (const route of ['/boss-board', '/api/boss-board/v1', '/api/boss-board/v1/board', '/api/boss-board/v1/departments', path]) {
      assert.equal((await board(route)).status, 403, role + route);
    }
    const checkPc = async expected => {
      for (const url of ['/sales/team-api/boss-board', '/sales/team-api/boss-board-sales', '/sales/team-api/boss-radar',
        '/api/sales/boss-board', '/api/sales/boss-radar', path]) {
        assert.equal((await request(f, url, { cookie })).status, expected, role + url);
      }
    };
    await checkPc(403);
    f.office.employeeRoles[person.id] = { boss: 'boss' };
    await checkPc(200);
    assert.equal((await board('/boss-board')).status, 200);
    const { token } = f.sessions.issue(person.id, boss);
    const mobile = () => board(path, { authorization: 'Bearer ' + token });
    assert.equal((await mobile()).status, 200);
    delete f.office.employeeRoles[person.id];
    const revoked = await mobile();
    assert.equal(revoked.status, 403);
    assert.equal((await revoked.json()).code, 'MOBILE_BOARD_FORBIDDEN');
    assert.equal((await board('/boss-board')).status, 403);
    await checkPc(403);
  }
});

test('盘点脚本仅列在职人员及角色，飞书授权可被员工配置覆盖，读取不改数据库及配置', t => {
  const f = fixture(t);
  const inactive = f.employee('inactive', 'manager');
  f.write(db => db.prepare("UPDATE people SET status='disabled' WHERE id=?").run(inactive.id));
  f.office.feishuRoles = { tenant: { supervisor: { boss: 'boss' }, seller: { boss: 'hr' }, admin: { boss: 'boss' } } };
  f.office.employeeRoles[f.admin.id] = { boss: null };
  const config = join(f.folder, 'office.json'), database = join(f.folder, 'workbench.sqlite');
  writeFileSync(config, JSON.stringify({ office: f.office }));
  const snapshot = () => [readdirSync(f.folder), readFileSync(database), readFileSync(config)];
  const before = snapshot();
  const rows = reportBoardAccess(database, config);
  assert.deepEqual(snapshot(), before);
  assert.equal(rows.length, 4);
  const byId = new Map(rows.map(row => [row.personId,row]));
  assert.ok(!byId.has(inactive.id));
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(),
    ['boardRole','explicit','name','newAccess','oldAccess','personId','roles']);
  for (const [person, role] of [[f.seller,'hr'], [f.manager,'boss'], [f.boss,'boss']]) {
    const row = byId.get(person.id);
    assert.deepEqual([row.explicit,row.boardRole,row.oldAccess,row.newAccess], [true,role,true,true]);
  }
  assert.equal(byId.get(f.admin.id).newAccess, false);
  writeFileSync(config, JSON.stringify({ employeeRoles: { [f.seller.id]: { sales: 'admin' } } }));
  const salesOnly = reportBoardAccess(database, config).find(row => row.personId === f.seller.id);
  assert.deepEqual([salesOnly.explicit,salesOnly.oldAccess,salesOnly.newAccess], [false,false,false]);
  writeFileSync(config, '{}');
  const admin = reportBoardAccess(database, config).find(row => row.personId === f.admin.id);
  assert.deepEqual([admin.explicit,admin.oldAccess,admin.newAccess], [false,true,false]);
});
