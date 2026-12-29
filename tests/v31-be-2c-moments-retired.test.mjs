import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/b1-mobile.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';

test('朋友圈五个入口保留鉴权，退役不写历史、不扣费、不调用模型', async t => {
  let calls = 0;
  const f = fixture(t, { screenshotFetch() { calls++; throw Error('禁止联网'); } });
  const db = f.storage.open();
  f.write(db => {
    db.prepare("INSERT INTO moments_checkins VALUES ('old','tenant',?,'daily',?,NULL)").run(f.seller.id, f.now());
    db.prepare("INSERT INTO moments_nurture VALUES ('tenant',?,?,?)").run(f.seller.id, f.now(), f.now()+86400000);
  });
  const { token } = f.sessions.issue(f.seller.id, { sessionKind:'sales_wecom', corpId:f.corp, userId:f.seller.name });
  const before = db.prepare('PRAGMA data_version').get().data_version;
  for (const path of ['draft','today','checkin','checkin/old/undo','nurture']) {
    const url = new URL('/sales/m-api/moments/' + path, 'https://offline.example');
    const route = f.core.routes.get(routeFor(url.pathname).path);
    const method = path === 'today' ? 'GET' : 'POST';
    assert.equal((await route(new Request(url, { method }))).status, 401);
    const response = await route(new Request(url, { method,
      headers: { authorization:'Bearer ' + token, 'content-type':'application/json' },
      body: path === 'today' ? undefined : '{}' }));
    assert.equal(response.status, 410);
    assert.deepEqual(await response.json(), { code:'MOMENTS_RETIRED', error:'朋友圈功能已下线。' });
  }
  assert.equal(db.prepare('PRAGMA data_version').get().data_version, before);
  assert.equal(db.prepare("SELECT undone_at FROM moments_checkins WHERE id='old'").get().undone_at, null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM moments_nurture').get().n, 1);
  assert.deepEqual(f.storage.doc('mobile-ai-daily-usage').entries(), []);
  assert.equal(calls, 0);
  await f.http('moments/today', { who:f.boss, status:403 });
});
