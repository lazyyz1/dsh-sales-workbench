import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { request } from 'node:http';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

const board = '/sales/m-api/boss/board', radar = '/sales/m-api/boss/radar';
function setup(t) {
  const f = fixture(t);
  const issue = () => f.sessions.issue(f.boss.id, { sessionKind: 'boss_feishu' }).token;
  const token = issue();
  const cold = 'WECOM-aaaaaaaaaaaaaaaaaaaaaaaa';
  for (const [id, tenantKey] of [[cold, 'tenant'], ['WECOM-bbbbbbbbbbbbbbbbbbbbbbbb', 'other']]) {
    const { body } = f.customer(id, f.seller, { tenantKey, enteredAt: '2026-12-01T02:00:00Z' });
    body.crmV2.sabcGrade = 'S';
    body.crmV2.gradeSource = 'manual';
    body.crmV2.gradeReviewAt = new Date(f.now()).toISOString();
    f.storage.updateCustomer(id, () => body, { crmV2Written: true });
  }
  const dispatch = req => f.core.routes.get(routeFor(new URL(req.url).pathname).path)(req);
  return { ...f, token, cold, issue, dispatch };
}

test('网关 Bearer 读写同一看板，标记、重复标记和取消仅返回本范围处理记录', async t => {
  const { token, dispatch, storage, cold } = setup(t);
  const origin = new URL('https://offline.example');
  const gateway = createSalesGateway({ readConfig: () => ({ origin }), upstream: origin.origin,
    fetchImpl: (url, init) => dispatch(new Request(url, init)) });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => gateway.close());
  async function send(body) {
    const req = request({ hostname: '127.0.0.1', port: gateway.address().port, agent: false, path: body ? radar : board,
      method: body ? 'POST' : 'GET', headers: { host: origin.host, origin: origin.origin,
        'content-type': 'application/json', authorization: 'Bearer ' + token } });
    req.end(JSON.stringify(body));
    const [res] = await once(req, 'response');
    let text = '';
    for await (const chunk of res) text += chunk;
    assert.equal(res.statusCode, 200, text);
    return JSON.parse(text);
  }
  const doc = storage.doc('boss-radar-handled');
  doc.set('tenant', { hidden: { by: 'other' } });
  const { alerts } = await send();
  const item = alerts.find(row => row.id.includes(cold));
  assert.ok(item, JSON.stringify(alerts));
  assert.ok(!alerts.some(row => row.id.includes('bbbbbbbb')));
  const id = item.id;
  for (let i = 0; i < 2; i++) {
    const result = await send({ action: 'mark', id });
    assert.equal(result.ok, true);
    assert.equal(result.count, 1);
    assert.deepEqual(Object.keys(result.handled), [id]);
    assert.equal(result.handled[id].label, item.label);
    const board = await send();
    assert.deepEqual(board.handled, result.handled);
    assert.equal(board.alerts.find(row => row.id === id).handled, true);
  }
  assert.deepEqual(await send({ action: 'unmark', id }), { ok: true, count: 0, handled: {} });
  assert.ok(!(await send()).alerts.find(row => row.id === id).handled);
  assert.deepEqual(doc.get('tenant'), { hidden: { by: 'other' } });
});

test('手机雷达拒绝销售、撤权和失效会话，拒绝伪造及越权编号和批量参数', async t => {
  const f = setup(t);
  const denied = { action: 'mark', id: 'radar:forged' };
  const post = async (token, body, expected) => {
    const response = await f.dispatch(new Request('https://offline.example' + radar, { method: 'POST',
      headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) }, body: JSON.stringify(body) }));
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    if (expected === 403) assert.equal(data.code, 'MOBILE_SCOPE_FORBIDDEN');
  };
  await post(null, denied, 401);
  for (const who of [f.seller, f.admin, f.manager]) {
    const { token } = f.sessions.issue(who.id, { sessionKind: 'sales_wecom', corpId: f.corp, userId: who.name });
    await post(token, denied, 403);
  }
  const visible = (await f.http('boss/board', { who: f.boss })).alerts.find(row => row.id.includes(f.cold)).id;
  for (const body of [denied, { action: 'unmark', id: visible.replace(/a{24}/, 'b'.repeat(24)) },
    { action: 'mark', id: visible, label: '伪造' }, { action: 'clear-all', id: visible }, { action: 'mark', id: {} }]) {
    await post(f.token, body, 400);
  }
  f.sessions.revoke(f.token);
  await post(f.token, { action: 'mark', id: visible }, 403);
  const next = f.issue();
  delete f.office.employeeRoles[f.boss.id];
  await post(next, { action: 'mark', id: visible }, 403);
  f.office.feishuRoles = { tenant: { boss: { boss: 'boss' } } };
  await post(next, { action: 'mark', id: visible }, 403);
  assert.equal(f.storage.doc('boss-radar-handled').entries().length, 0);
});
