import assert from 'node:assert/strict';
import test from 'node:test';
import { createHarnessAdminGate } from '../sales-inbox/core/harness-admin.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';

const tenant = 'tenant-fixture';
const appId = 'cli_fixture';

function fixture({ people, sessions = {}, expired = new Set(), app = appId, company = { tenantKey: tenant }, office = false } = {}) {
  const byId = new Map(people.map(row => [row.id, row]));
  const accounts = {
    directory: { get: id => byId.get(id) },
    members: () => people,
    rolesFor: row => [row.role],
    teamSession(cookie, sessionApp, sessionTenant) {
      const token = /sales_workbench=([^;]+)/.exec(cookie || '')?.[1];
      const session = sessions[token];
      return session && sessionApp === appId && sessionTenant === tenant ? session : null;
    },
    currentSession(session) {
      if (expired.has(session.key)) throw new RequestError(401, '请重新登录工作台');
      return session.person.id;
    },
  };
  return createHarnessAdminGate({ accounts, companyIdentity: () => company, teamAppId: async () => app, office });
}

const request = (path, cookie) => new Request('http://127.0.0.1:3083' + path, cookie ? { headers: { cookie } } : {});
const admin = { id: 'P-admin', role: 'admin', status: 'active', feishu_tenant: tenant };
const hr = { id: 'P-hr', role: 'sales', status: 'active', feishu_tenant: tenant };
const sessions = {
  adminToken: { key: 'k-admin', person: { id: admin.id } },
  salesToken: { key: 'k-sales', person: { id: hr.id } },
  viewToken: { key: 'k-view', person: { id: admin.id }, salesView: true },
};

test('first deployment without a super admin keeps the Harness owner able to configure sales', async () => {
  assert.equal(await fixture({ people: [] })(request('/api/sales/setup')), null);
  assert.equal(await fixture({ people: [{ ...admin, status: 'disabled' }, hr] })(request('/api/sales/lead')), null);
  assert.equal(await fixture({ people: [admin], app: null })(request('/api/sales/setup')), null);
  assert.equal(await fixture({ people: [admin], company: null })(request('/api/sales/setup')), null);
});

test('once a super admin exists, the Harness token alone cannot read or change sales data', async () => {
  const gate = fixture({ people: [admin, hr], sessions });
  for (const path of ['/api/sales/lead', '/api/sales/setup', '/sales/api/lead', '/api/sales/boss-board']) {
    const denied = await gate(request(path));
    assert.equal(denied.status, 403, path);
    assert.equal((await denied.json()).code, 'SALES_ADMIN_REQUIRED');
  }
  // 别的部门的人用自己的销售账号（非超级管理员）登录也不行
  assert.equal((await gate(request('/api/sales/lead', 'sales_workbench=salesToken'))).status, 403);
  // 超级管理员切到「销售视角」时不算管理员身份
  assert.equal((await gate(request('/api/sales/lead', 'sales_workbench=viewToken'))).status, 403);
  assert.equal((await gate(request('/api/sales/lead', 'sales_workbench=forged'))).status, 403);
});

test('公司最后一位超级管理员离职后，个人实例不会恢复首次部署的管理权限', async () => {
  const gate = fixture({ office: true, people: [{ ...admin, feishu_open_id: 'ou_former', status: 'disabled' }, hr], sessions });
  assert.equal((await gate(request('/api/sales/lead', 'sales_workbench=salesToken'))).status, 403);
  assert.equal((await gate(request('/api/sales/lead'))).status, 403);
});

test('the super admin signed in with Feishu keeps full access and static assets stay open', async () => {
  const gate = fixture({ people: [admin, hr], sessions });
  assert.equal(await gate(request('/api/sales/lead', 'other=1; sales_workbench=adminToken')), null);
  for (const path of ['/api/sales/entry-mode', '/api/sales/workspace.js', '/api/sales/workspace.css']) {
    assert.equal(await gate(request(path)), null, path);
  }
  const revoked = fixture({ people: [admin, hr], sessions, expired: new Set(['k-admin']) });
  assert.equal((await revoked(request('/api/sales/lead', 'sales_workbench=adminToken'))).status, 403);
  const demoted = fixture({ people: [{ ...admin, role: 'manager' }, { ...hr, id: 'P-other', role: 'admin' }], sessions });
  assert.equal((await demoted(request('/api/sales/lead', 'sales_workbench=adminToken'))).status, 403);
});
