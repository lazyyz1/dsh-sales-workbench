import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSalesAccounts, createSalesTeam } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

test('GET /sales/team-api/hr-people-map serves tenant-scoped personId/feishuUserId only to hr_admin and boss', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'hr-people-map-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const storage = initializeWorkbench(folder);
  const accounts = createSalesAccounts({ storage });
  const tenant = { tenantKey: 'tenant_a' };
  const appId = 'cli_team';

  async function makeUser(name, roles, { userId, unionId, tenantKey = tenant.tenantKey, openId = 'ou_' + name } = {}) {
    const res = accounts.loginCompanyFeishu(
      { appId, tenantKey, openId, unionId, userId, name },
      { tenantKey },
      true,
    );
    const { person } = await res.json();
    const cookie = res.headers.get('set-cookie').split(';')[0];
    if (roles) {
      storage.transaction(() => storage.read(db =>
        db.prepare('INSERT INTO people_access VALUES (?, ?, ?)').run(person.id, JSON.stringify(roles), '[]')));
    }
    return { person, cookie };
  }

  const hr = await makeUser('hr_alice', ['hr_admin'], { userId: 'u_hr', unionId: 'on_hr' });
  const boss = await makeUser('boss_li', ['boss'], { userId: 'u_boss', unionId: 'on_boss' });
  const rep = await makeUser('sales_zhou', ['sales_rep'], { userId: 'u_rep', unionId: 'on_rep' });
  const mgr = await makeUser('mgr_wang', ['sales_manager'], { userId: 'u_mgr', unionId: 'on_mgr' });
  await makeUser('other_tenant_user', ['sales_rep'], { userId: 'u_other', unionId: 'on_other', tenantKey: 'tenant_b' });
  // Pending-login user without Feishu login must not be exported
  storage.transaction(() => storage.read(db =>
    db.prepare(`INSERT INTO people (id, name, role, status, created_at, updated_at) VALUES (?, ?, 'sales', 'pending-login', ?, ?)`)
      .run('P-pending-01', '未登录同事', '2026-11-28T00:00:00Z', '2026-11-28T00:00:00Z')));

  const team = createSalesTeam({
    accounts,
    feishuLogin: { teamAppId: () => appId },
    companyIdentity: () => tenant,
    secure: false,
  });

  const call = (cookie, method = 'GET') => team(new Request('http://127.0.0.1:3443/sales/team-api/hr-people-map', {
    method,
    headers: { host: '127.0.0.1:3443', ...(cookie && { cookie }) },
  }));

  assert.equal((await call(null)).status, 401);
  assert.equal((await call(rep.cookie)).status, 403);
  assert.equal((await call(mgr.cookie)).status, 403);
  assert.equal((await call(hr.cookie, 'POST')).status, 405);

  // hr_admin without any WeCom sales binding can read the tenant-scoped map
  const hrRes = await call(hr.cookie);
  assert.equal(hrRes.status, 200);
  const hrBody = await hrRes.json();
  assert.equal(hrBody.tenantId, 'tenant_a');
  assert.equal(hrBody.people.length, 4);
  const repRow = hrBody.people.find(row => row.personId === rep.person.id);
  assert.deepEqual(repRow, {
    personId: rep.person.id,
    feishuUserId: 'u_rep',
    feishuUnionId: 'on_rep',
    status: 'active',
  });
  assert.equal(hrBody.people.some(row => row.feishuUserId === 'u_other'), false);
  assert.equal(hrBody.people.some(row => row.personId === 'P-pending-01'), false);
  assert.equal(Object.hasOwn(repRow, 'openId'), false);
  assert.equal(Object.hasOwn(repRow, 'wecomUserId'), false);

  // boss can also read
  assert.equal((await call(boss.cookie)).status, 200);
});
