// Frozen Contract Fixtures & Mocks (C0)
// Allows W1 (Core), W2 (UI), W3 (Agent), and W4 (Integration) to develop and test independently in parallel.

export const FIXTURE_TENANT = 'tenant_wp_demo';
export const FIXTURE_DATE = '2026-12-03';
export const FIXTURE_MONTH = '2026-12';

export const fixtureUsers = Object.freeze({
  boss: {
    tenantId: FIXTURE_TENANT,
    personId: 'P-boss-001',
    displayName: '张老板',
    departmentId: 'general',
    role: 'boss',
    managedDepartments: ['sales', 'hr', 'am', 'production', 'general'],
    permissions: ['work-pulse:self', 'work-pulse:team:read', 'work-pulse:board:read', 'work-pulse:admin'],
  },
  salesRep: {
    tenantId: FIXTURE_TENANT,
    personId: 'P-sales-001',
    displayName: '周佳玥',
    departmentId: 'sales',
    role: 'employee',
    managedDepartments: [],
    permissions: ['work-pulse:self'],
  },
  editor: {
    tenantId: FIXTURE_TENANT,
    personId: 'P-prod-001',
    displayName: '陈剪辑',
    departmentId: 'production',
    role: 'employee',
    managedDepartments: [],
    permissions: ['work-pulse:self'],
  },
});

export const fixtureAgentBatch = Object.freeze({
  v: 1,
  batchId: '11111111-1111-4111-8111-111111111111',
  policyVersion: 1,
  events: [
    {
      kind: 'activity',
      eventId: '22222222-2222-4222-8222-222222222221',
      start: '2026-12-03T01:15:00.000Z',
      end: '2026-12-03T01:45:00.000Z',
      appId: 'JianyingPro',
      displayId: 'display-1',
      state: 'active',
    },
    {
      kind: 'summary',
      eventId: '22222222-2222-4222-8222-222222222222',
      occurredAt: '2026-12-03T01:30:00.000Z',
      activityId: '22222222-2222-4222-8222-222222222221',
      summary: '在剪映精剪12月招生口播成片并校对字幕节奏',
      category: 'editing',
      project: '12月招生口播',
    },
    {
      kind: 'activity',
      eventId: '22222222-2222-4222-8222-222222222223',
      start: '2026-12-03T01:45:00.000Z',
      end: '2026-12-03T01:55:00.000Z',
      appId: 'Feishu',
      displayId: 'display-1',
      state: 'idle',
    },
  ],
});

export const fixtureOverviewResponse = Object.freeze({
  date: FIXTURE_DATE,
  person: fixtureUsers.editor,
  summaryText: '今天工作节奏平稳，09:15 — 17:45 均有分布，共记录 42 段活动，累计专注约 6.8 小时。',
  stats: {
    entryCount: 42,
    activeSeconds: 24480,
    idleSeconds: 2700,
    primaryCategory: 'editing',
  },
  days: [
    { date: '2026-12-01', label: '前天', entryCount: 31, activeSeconds: 21600, hours: [0,0,0,0,0,0,0,0,0,12,28,35,10,0,22,41,30,18,0,0,0,0,0,0] },
    { date: '2026-12-02', label: '昨天', entryCount: 39, activeSeconds: 25200, hours: [0,0,0,0,0,0,0,0,0,18,44,51,20,0,36,48,52,32,8,0,0,0,0,0] },
    { date: '2026-12-03', label: '今天', entryCount: 42, activeSeconds: 24480, hours: [0,0,0,0,0,0,0,0,0,22,56,64,18,0,42,45,51,28,0,0,0,0,0,0] },
  ],
  devices: [
    {
      deviceId: 'dev-001',
      deviceName: 'EDITOR-WIN11',
      online: true,
      paused: false,
      l2Enabled: true,
      l2Status: 'ready',
      lastHeartbeatAt: '2026-12-03T09:50:00.000Z',
      displays: [
        { id: 'display-1', label: '主显示器', width: 2560, height: 1440, scale: 125, primary: true, enabled: true },
        { id: 'display-2', label: '扩展屏 2', width: 1920, height: 1080, scale: 100, primary: false, enabled: true },
      ],
    },
  ],
  salesBridgeConnected: false,
});

export function createNullSalesBridge() {
  return {
    async capabilities() {
      return { connected: false, version: 1, features: [] };
    },
    async readChanges() {
      return { events: [], nextCursor: '' };
    },
    async applyPlan() {
      return { ok: false, code: 'BRIDGE_UNAVAILABLE' };
    },
    async attachDaily() {
      return { ok: false, code: 'BRIDGE_UNAVAILABLE' };
    },
    async readDeviceStatus() {
      return { devices: [] };
    },
  };
}
