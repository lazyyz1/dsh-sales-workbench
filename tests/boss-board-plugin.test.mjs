import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { createBossBoardPluginService } from '../boss-board/index.js';
import { createHttpDepartmentProvider } from '../boss-board/http-provider.mjs';
import { resolveDrilldown } from '../boss-board/drilldowns.mjs';
import { validateDepartmentSnapshot, verifyDepartmentSnapshotRequest } from '../boss-board/contract.mjs';
import { buildBossBoardClient } from '../scripts/build-boss-board-client.mjs';
import { readFileSync } from 'node:fs';

const at = Date.parse('2026-11-27T08:00:00.000Z');
const { privateKey, publicKey } = generateKeyPairSync('ed25519');

const bossActor = {
  realActorId: 'P-boss',
  tenantId: 'tenant-1',
  roles: ['boss'],
  permissions: ['boss:board', 'sales:board:read', 'hr:board:read', 'am:board:read', 'production:board:read', 'customers:read', 'quality:review'],
  dataScope: 'ALL',
};

const hrOnlyActor = {
  realActorId: 'P-hr',
  tenantId: 'tenant-1',
  roles: ['hr_admin'],
  permissions: ['boss:board', 'hr:board:read', 'hr:people:read'],
  dataScope: 'ALL',
};

const salesRepActor = {
  realActorId: 'P-rep',
  tenantId: 'tenant-1',
  roles: ['sales_rep'],
  permissions: ['customers:read'],
  dataScope: 'SELF',
};

const people = [
  { personId: 'P-00000000-0000-0000-0000-000000000001', name: '周佳玥', department: 'sales' },
  { personId: 'P-00000000-0000-0000-0000-000000000002', name: '李俊恒', department: 'sales' },
];

function makeSalesPayload() {
  return {
    label: '销售部',
    status: 'ok',
    watermark: '2026-11-27T07:55:00.000Z',
    coverage: { observed: 2, expected: 2 },
    metrics: [
      { metricId: 'sales.first_response.average', label: '平均多久回复', value: 5.4, unit: '分钟', sampleSize: 4, definition: '工作时间首响', note: '', tone: 'neutral' },
      { metricId: 'sales.first_response.median', label: '回复时间中位数', value: 4.0, unit: '分钟', sampleSize: 4, definition: '中位首响', note: '', tone: 'neutral' },
      { metricId: 'sales.newLeads', label: '新增线索', value: 8, unit: '条', sampleSize: 8, definition: '线索', note: '', tone: 'neutral' },
      { metricId: 'sales.funnel.wechatAdded', label: '新加的好友', value: 10, unit: '项', sampleSize: 10, definition: '', note: '', tone: 'neutral' },
      { metricId: 'sales.funnel.communicationConfirmed', label: '有效沟通', value: 6, unit: '项', sampleSize: 6, definition: '', note: '', tone: 'neutral' },
      { metricId: 'sales.funnel.sales', label: '成交', value: 2, unit: '项', sampleSize: 2, definition: '', note: '', tone: 'neutral' },
      { metricId: 'sales.funnel.payments', label: '付款', value: 2, unit: '项', sampleSize: 2, definition: '', note: '', tone: 'neutral' },
      { metricId: 'sales.focus', label: 'S/A 重点客户', value: 1, unit: '位', sampleSize: 1, definition: '', note: '', tone: 'neutral' },
    ],
    alerts: [
      { category: 'sla', personId: people[0].personId, count: 1, label: '首响超时' },
      { id: 'Q-99', category: 'quality', riskCategory: 'over_promise', personId: people[0].personId, label: '承诺说过头', at: '2026-11-27T07:20:00.000Z' },
    ],
    members: [
      { personId: people[0].personId, name: '周佳玥', attendance: 'unknown', deviceOnline: true, lastSyncAt: '2026-11-27T07:55:00.000Z', businessActivity: { followed: 6, phoneCalls: 2, newCustomers: 3 }, daily: '已上传' },
      { personId: people[1].personId, name: '李俊恒', attendance: 'unknown', deviceOnline: false, lastSyncAt: '2026-11-27T07:10:00.000Z', businessActivity: { followed: 2, phoneCalls: 0, newCustomers: 1 }, daily: '待确认 1 项' },
    ],
    focus: [
      { id: 'WECOM-lead-1', name: '张老师机构', personId: people[0].personId, grade: 'S', nextAt: '2026-11-27' },
    ],
  };
}

test('standalone boss-board serves sales + HTTP HR, isolates sales failures, and attaches safe drilldowns', async () => {
  let salesThrows = false;
  let hrCalls = 0;
  let salesCalls = 0;

  const hrProvider = createHttpDepartmentProvider({
    id: 'hr',
    name: '人事',
    url: 'https://hr.office.test/internal/boss-board/v1/departments/hr/snapshot',
    issuer: 'boss-board-test',
    audience: 'hr-test',
    kid: 'k1',
    privateKey,
  }, {
    now: () => at,
    fetchImpl: (_url, init) => {
      hrCalls++;
      const { query } = verifyDepartmentSnapshotRequest({
        authorization: init.headers.Authorization,
        body: init.body,
        issuer: 'boss-board-test',
        audience: 'hr-test',
        tenantId: 'tenant-1',
        department: 'hr',
        keyFor: kid => kid === 'k1' ? publicKey : null,
        now: () => at,
      });
      return Response.json({
        schemaVersion: 1,
        department: 'hr',
        status: 'ok',
        watermark: query.asOf,
        coverage: { sampleSize: 2 },
        metrics: [{ metricId: 'hr.attendance.present', label: '正常出勤', value: 2, unit: '人', sampleSize: 2, definition: '今日出勤', note: '', tone: 'good' }],
        members: [
          { personId: people[0].personId, attendance: 'present' },
          { personId: people[1].personId, attendance: 'late' },
        ],
      });
    },
  });

  const service = createBossBoardPluginService({
    now: () => at,
    httpProviders: [hrProvider],
    getHost: () => ({
      profile: () => ({ timezone: 'Asia/Shanghai' }),
      people: () => people,
      harnessBossActor: () => bossActor,
      readSalesBoard: () => {
        salesCalls++;
        if (salesThrows) throw new Error('sales exploded');
        return makeSalesPayload();
      },
    }),
  });

  // 1. Unauthorized sales_rep is rejected with 403 and triggers 0 provider calls
  const repRes = await service.handleApi(new Request('http://127.0.0.1:3083/api/boss-board/v1/board?range=today'), salesRepActor);
  assert.equal(repRes.status, 403);
  assert.equal(salesCalls, 0);
  assert.equal(hrCalls, 0);

  // 2. HR-only admin gets HR data; sales is forbidden with 0 calls to sales!
  const hrRes = await service.handleApi(new Request('http://127.0.0.1:3083/api/boss-board/v1/board?range=today'), hrOnlyActor);
  assert.equal(hrRes.status, 200);
  const hrBody = await hrRes.json();
  assert.equal(salesCalls, 0);
  assert.equal(hrCalls, 1);
  assert.equal(hrBody.departments.find(d => d.department === 'sales').status, 'forbidden');
  assert.equal(hrBody.departments.find(d => d.department === 'hr').status, 'ok');

  // 3. Boss gets combined sales + HR attendance fusion + safe drilldowns
  const bossRes = await service.handleApi(new Request('http://127.0.0.1:3083/api/boss-board/v1/board?range=today'), bossActor);
  assert.equal(bossRes.status, 200);
  const bossBody = await bossRes.json();
  const salesDept = bossBody.departments.find(d => d.department === 'sales');
  assert.equal(salesDept.status, 'ok');
  assert.equal(salesDept.members[0].attendance, 'present');
  assert.equal(salesDept.members[1].attendance, 'late');
  assert.equal(salesDept.focus[0].drilldown.harnessHash, '#sales-mine?customer=WECOM-lead-1');
  assert.equal(salesDept.focus[0].drilldown.webHref, '/sales/team?customer=WECOM-lead-1');
  assert.equal(salesDept.alerts.find(a => a.category === 'quality').drilldown.harnessHash, '#sales-mine?quality=Q-99');

  // 4. Lightweight /departments health endpoint returns status without fanning out
  const callsBeforeHealth = salesCalls + hrCalls;
  const healthRes = await service.handleApi(new Request('http://127.0.0.1:3083/api/boss-board/v1/departments'), bossActor);
  assert.equal(healthRes.status, 200);
  const healthBody = await healthRes.json();
  assert.equal(salesCalls + hrCalls, callsBeforeHealth);
  assert.equal(healthBody.departments.find(d => d.id === 'sales').status, 'ok');
  assert.equal(healthBody.departments.find(d => d.id === 'hr').status, 'ok');
  assert.equal(healthBody.departments.find(d => d.id === 'am').status, 'unconfigured');

  // 5. Sales crash degrades ONLY sales to delayed; HR remains ok!
  salesThrows = true;
  const degradedRes = await service.handleApi(new Request('http://127.0.0.1:3083/api/boss-board/v1/board?range=week'), bossActor);
  assert.equal(degradedRes.status, 200);
  const degradedBody = await degradedRes.json();
  assert.equal(degradedBody.departments.find(d => d.department === 'sales').status, 'delayed');
  assert.equal(degradedBody.departments.find(d => d.department === 'hr').status, 'ok');
});

test('drilldown resolver rejects open redirects, path traversal, and cross-department targets', () => {
  assert.equal(resolveDrilldown({ target: 'sales.customer', ref: '../etc/passwd' }, 'sales'), null);
  assert.equal(resolveDrilldown({ target: 'sales.customer', ref: '//evil.com' }, 'sales'), null);
  assert.equal(resolveDrilldown({ target: 'sales.customer', ref: 'C-1' }, 'hr'), null);
  assert.equal(resolveDrilldown({ target: 'unknown.target', ref: '1' }, 'sales'), null);
  assert.equal(resolveDrilldown({ target: 'sales.customer', ref: 'WECOM-123' }, 'sales').webHref, '/sales/team?customer=WECOM-123');
});

test('v1.1 snapshot schema validates sections and rejects extra properties', () => {
  const query = {
    schemaVersion: 1, tenantId: 't1', range: 'today', timezone: 'Asia/Shanghai',
    from: '2026-11-27', to: '2026-11-27', asOf: '2026-11-27T08:00:00.000Z', scope: 'ALL',
    personIds: [people[0].personId],
  };
  const valid = validateDepartmentSnapshot({
    schemaVersion: 1,
    schemaRevision: '1.1',
    department: 'hr',
    status: 'ok',
    watermark: '2026-11-27T07:59:00.000Z',
    coverage: { sampleSize: 1 },
    metrics: [{ metricId: 'hr.present', value: 1 }],
    sections: [{ sectionId: 'hr.summary', type: 'metricGroup', title: '考勤汇总', metricIds: ['hr.present'] }],
    members: [{ personId: people[0].personId, attendance: 'present', attributes: { 'hr.late_minutes': 0 } }],
  }, 'hr', query, { allowV11: true });
  assert.equal(valid.sections.length, 1);

  assert.throws(() => validateDepartmentSnapshot({
    schemaVersion: 1, department: 'hr', status: 'ok', watermark: null,
    coverage: { sampleSize: 0 }, metrics: [], members: [], rogueField: true,
  }, 'hr', query, { allowV11: true }));
});

test('boss-board client build script matches committed client.js', () => {
  const built = buildBossBoardClient();
  const committed = readFileSync(new URL('../boss-board/client.js', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(built, committed);
});

test('missing Boss Board bridge returns unconfigured even for authenticated Harness without consulting providers', async () => {
  const service = createBossBoardPluginService({
    getHost: () => undefined,
    httpProviders: [{ id: 'hr', name: 'HR', read: () => assert.fail('provider must not be called') }],
  });
  const request = new Request('http://fixture.invalid/api/boss-board/v1/board');
  const empty = await service.handleWeb(request, { isHarnessManager: true });
  assert.equal(empty.status, 503);
  assert.equal((await empty.json()).status, 'unconfigured');
  const noActor = createBossBoardPluginService({ getHost: () => ({ readSalesBoard: () => assert.fail('no actor') }) });
  assert.equal((await noActor.handleWeb(request, { isHarnessManager: true })).status, 503);
  assert.equal((await noActor.handleWeb(request)).status, 401);
});
