import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fixture } from './fixtures/b1-mobile.mjs';
import { collectSalesBoardV2Signals } from '../sales-inbox/platform/boss-board-v2-signals.mjs';
import { salesBoardProjection } from '../sales-inbox/platform/boss-board.mjs';
import { summaryDepartment } from '../sales-inbox/platform/board-summary.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { ensureIntakeFacts } from '../sales-inbox/modules/intake-master/facts.mjs';
import { setupSpeakerStore } from '../sales-inbox/modules/merge/speaker-store.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { createBossBoardPluginService } from '../boss-board/service.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { bossPage } from '../mobile-client/src/pages/boss.js';

const readText = rel => readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const local = time => Date.parse('2026-' + time + ':00+08:00');

test('upload-driven customerPool: exact 3-way partition, upload split, zero legacy fake overdue, and Boss Brain parity', async t => {
  const env = { DSH_SALES_READ_TOOLS: '1', DSH_SALES_READ_TOOL_SUMMARY: '1', DSH_SALES_READ_TOOL_TEAM_SCOPE: '1' };
  const f = fixture(t, { env });
  const { storage, accounts, boss, seller, manager, core, corp, now, write, office } = f;
  f.advance(local('12-29T12:00') - now());
  office.employeeRoles[boss.id].sales = 'admin';
  env.DSH_SALES_READ_TOOLS_EMPLOYEES = [boss.id, manager.id].join(',');

  const seller2 = f.employee('s2', 'sales_rep');
  const former = f.employee('former', 'sales_rep');
  write(db => {
    ensureEvidenceSchema(db);
    ensureIntakeFacts(db);
    setupSpeakerStore(db);
    db.prepare('UPDATE people SET status = ? WHERE id = ?').run('disabled', former.id);
  });

  const cActiveUp = weComCustomerId(corp, 'ext-active-up');
  const cActiveUnup = weComCustomerId(corp, 'ext-active-unup');
  const cHold = weComCustomerId(corp, 'ext-hold-1');
  const cFormer = weComCustomerId(corp, 'ext-former-1');

  const put = body => storage.insertCustomer({ tenantKey: 'tenant', ...body });
  put({
    id: cActiveUp,
    name: '林校长',
    owner: { id: seller.id, name: seller.name },
    stage: '方案沟通',
    wecom: { corpId: corp, externalId: 'ext-active-up', memberId: seller.name, memberName: '硕号', addedAt: '2026-12-20T02:00:00Z' },
    crmV2: { stage: 'proposal', nextFollowAt: '2026-12-20', firstContactAt: '2026-12-21T02:00:00Z', sabcGrade: 'A' },
    sabcGrade: { grade: 'A', updatedAt: '2026-12-22T02:00:00Z' },
    chatFacts: { lastAt: '2026-12-28T06:00:00Z' },
  });
  put({
    id: cActiveUnup,
    name: '赵主任',
    owner: { id: seller2.id, name: seller2.name },
    stage: '新客户',
    wecom: { corpId: corp, externalId: 'ext-active-unup', memberId: seller2.name, memberName: '佳号', addedAt: '2026-12-28T02:00:00Z' },
    crmV2: { stage: 'new', nextFollowAt: '2026-12-22' },
  });
  put({
    id: cHold,
    name: '历史沉睡校长',
    owner: { id: seller.id, name: seller.name },
    stage: '跟进中',
    wecom: { corpId: corp, externalId: 'ext-hold-1', memberId: seller.name, memberName: '硕号', addedAt: '2026-10-10T02:00:00Z' },
    crmV2: { stage: 'contacting', firstContactAt: '2026-10-12T02:00:00Z' },
  });
  put({
    id: cFormer,
    name: '离职名下客户',
    owner: { id: former.id, name: former.name },
    stage: '新客户',
    wecom: { corpId: corp, externalId: 'ext-former-1', memberId: former.name, memberName: '旧号', addedAt: '2026-11-01T02:00:00Z' },
    crmV2: { stage: 'new' },
  });

  // Insert real screenshot_vlm evidence + phone_recordings row so uploadedCustomerIds detects cActiveUp and cHold
  write(db => {
    db.prepare(`INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,observed_at,occurred_at)
      VALUES(?,'tenant',?,?,'incoming',?,?,'b1',?,?)`)
      .run('ev-1', corp, cActiveUp, '3个校区预算', 'screenshot_vlm', '2026-12-28T06:05:00Z', '2026-12-28T06:00:00Z');
    db.prepare('INSERT INTO phone_recordings VALUES(?,?,?,?,?,?)')
      .run('rec-hold-1', cHold, 'tenant', 'rec-hold-1', '2026-10-12T06:00:00Z',
        JSON.stringify({ uploadedAt: '2026-10-12T06:05:00Z', businessOwner: seller.id, uploadedBy: seller.id, workMemberId: seller.name }));
  });

  const followupHoldScope = { tenant: 'tenant', corp, ids: [cHold], afterSeq: 0, since: '2026-12-20T00:00:00Z' };
  const v2Signals = collectSalesBoardV2Signals({
    storage, tenantKey: 'tenant', at: now(), dates: ['2026-12-29'],
    profile: { timezone: 'Asia/Shanghai' }, accounts, followupHoldScope,
    scoped: () => true, fullDirectory: true, companyRollup: true,
  });

  // Exact 3-way partition: activePool (2) + historicalHold (1) + unclaimedOrFormer (1) === total (4)
  assert.equal(v2Signals.customerPool.total, 4);
  assert.equal(v2Signals.customerPool.activePool, 2);
  assert.equal(v2Signals.customerPool.historicalHold, 1);
  assert.equal(v2Signals.customerPool.unclaimedOrFormer, 1);
  assert.equal(
    v2Signals.customerPool.activePool + v2Signals.customerPool.historicalHold + v2Signals.customerPool.unclaimedOrFormer,
    v2Signals.customerPool.total,
  );
  assert.equal(v2Signals.customerPool.uploadedTotal, 2);
  assert.equal(v2Signals.customerPool.unuploadedTotal, 2);
  assert.equal(v2Signals.customerPool.uploadedActivePool, 1);
  assert.equal(v2Signals.customerPool.unuploadedActivePool, 1);
  assert.equal(v2Signals.customerPool.explicitOverduePlans, 0);

  // Per-sales upload-driven metrics
  const s1 = v2Signals.bySales.find(r => r.personId === seller.id);
  assert.equal(s1.totalCustomers, 2);
  assert.equal(s1.customers, 1);
  assert.equal(s1.historicalHoldCustomers, 1);
  assert.equal(s1.uploadedCustomers, 2);
  assert.equal(s1.uploadedActiveCustomers, 1);
  const s2 = v2Signals.bySales.find(r => r.personId === seller2.id);
  assert.equal(s2.totalCustomers, 1);
  assert.equal(s2.uploadedCustomers, 0);
  assert.equal(s2.unuploadedCustomers, 1);

  const daily = {
    aggregate: dates => ({
      people: accounts.activeSalesMembers('tenant'),
      focus: [],
      reports: dates.map(date => ({ preview: { date, rows: [], totals: {}, coverage: {} }, activity: [] })),
    }),
  };
  const proj = salesBoardProjection({
    daily, quality: () => [], profile: { timezone: 'Asia/Shanghai' }, reviewAllowed: true,
    at: now(), dates: ['2026-12-29'], scoped: () => true, v2Signals,
  });
  assert.equal(proj.customerPool.total, 4);
  assert.equal(proj.alerts.some(a => a.id?.startsWith('v2:overdue:')), false);
  assert.equal(proj.alerts.some(a => a.id?.startsWith('v2:plan-overdue:')), false);
  assert.equal(proj.v2Funnel.stages.find(s => s.key === 'new')?.label, '新客 · 待上传');

  const deptSummary = summaryDepartment({
    department: 'sales', status: 'ok', range: 'today', asOf: new Date(now()).toISOString(),
    from: '2026-12-29', to: '2026-12-29', watermark: new Date(now()).toISOString(),
    ...proj,
  });
  assert.equal(deptSummary.customerPool.total, 4);
  assert.equal(deptSummary.customerPool.uploadedTotal, 2);
  assert.equal(deptSummary.customerPool.explicitOverduePlans, 0);

  // Insert ONE real user-created overdue plan in a-followup-plans-v1 -> must emit v2:plan-overdue (still zero fake v2:overdue!)
  storage.doc('a-followup-plans-v1').set(JSON.stringify(['tenant', corp, cActiveUp]), [{
    id: 'plan-real-1',
    version: 1,
    kind: 'call',
    origin: 'manual',
    state: 'open',
    day: '2026-12-27',
    title: '回电确认3校区排期',
  }]);
  const signalsWithPlan = collectSalesBoardV2Signals({
    storage, tenantKey: 'tenant', at: now(), dates: ['2026-12-29'],
    profile: { timezone: 'Asia/Shanghai' }, accounts, followupHoldScope,
    scoped: () => true, fullDirectory: true, companyRollup: true,
  });
  assert.equal(signalsWithPlan.customerPool.explicitOverduePlans, 1);
  const projWithPlan = salesBoardProjection({
    daily, quality: () => [], profile: { timezone: 'Asia/Shanghai' }, reviewAllowed: true,
    at: now(), dates: ['2026-12-29'], scoped: () => true, v2Signals: signalsWithPlan,
  });
  assert.equal(projWithPlan.alerts.some(a => a.id?.startsWith('v2:plan-overdue:')), true);
  assert.equal(projWithPlan.alerts.some(a => a.id?.startsWith('v2:overdue:')), false);

  // Boss Brain sales.summary.v1 HTTP endpoint exposes customerPool rollup
  const cookie = accounts.loginCompanyFeishu({
    appId: 'app', tenantKey: 'tenant', name: boss.name, userId: boss.name, openId: 'ou_' + boss.name,
  }, { tenantKey: 'tenant' }).headers.get('set-cookie').split(';')[0];
  const parent = accounts.readTeamSession(cookie, 'app', 'tenant');
  const { token } = core.mobileLogin.issuePcSession(parent, cookie.split('=')[1]);
  const summaryPath = '/sales/m-api/read-tools/sales.summary.v1';
  const res = await core.routes.get(summaryPath)(new Request('https://offline.invalid' + summaryPath, {
    method: 'POST',
    headers: { cookie, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ range: 'today' }),
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.data.customerPool.total, 4);
  assert.equal(body.data.customerPool.uploadedTotal, 2);
  assert.equal(body.data.customerPool.explicitOverduePlans, 1);

  // Web Boss Board plugin passes companyRollup:true for full-company boss so pool total aligns 1:1 with AI Brain
  const boardSvc = createBossBoardPluginService({
    now,
    getHost: () => ({
      profile: () => ({ timezone: 'Asia/Shanghai' }),
      people: () => accounts.activeSalesMembers('tenant').map(p => ({ personId: p.id, name: p.name, department: 'sales' })),
      readSalesBoard: (query, actor) => core.bossBoardHost.readSalesBoard(query, actor),
    }),
  });
  const webBossRes = await boardSvc.handleApi(
    new Request('https://offline.invalid/api/boss-board/v1/departments/sales?range=today'),
    actorContext(boss.id, 'boss', null, { tenantId: 'tenant' }),
  );
  assert.equal(webBossRes.status, 200);
  const webBossBody = await webBossRes.json();
  assert.equal(webBossBody.customerPool.total, body.data.customerPool.total);
  assert.equal(webBossBody.customerPool.uploadedTotal, body.data.customerPool.uploadedTotal);
  assert.equal(webBossBody.customerPool.explicitOverduePlans, body.data.customerPool.explicitOverduePlans);
  assert.equal(webBossBody.customerPool.unclaimedOrFormer, 1);
});

test('full-site UI theme unification & strict backend/frontend interface parity', () => {
  const officeTheme = readText('scripts/office-theme.css');
  assert.match(officeTheme, /--ui-accent:\s*#266df0/i);
  assert.match(officeTheme, /--ui-ai-accent:\s*#4f46e5/i);
  assert.match(officeTheme, /--ui-scroll-track:\s*#ffffff/i);
  assert.doesNotMatch(officeTheme, /#e04f26|#f3f3ef/i);

  const coachVisual = readText('sales-inbox/client-src/coach-visual.js');
  assert.doesNotMatch(coachVisual, /#bd4936/i);
  assert.match(coachVisual, /--cx-reply:\s*var\(--ui-ai-accent,\s*#4f46e5\)/);

  const mobileCss = readText('mobile-client/src/app.css');
  assert.doesNotMatch(mobileCss, /#bd4936|#e04f26/i);
  assert.match(mobileCss, /--mc-reply:\s*var\(--indigo,\s*#4f46e5\)/);

  const desktopReports = readText('sales-inbox/client-src/reports.js');
  assert.match(desktopReports, /\/team-cohort\/history/);

  const mobileCustomer = readText('mobile-client/src/pages/customer.js');
  assert.match(mobileCustomer, /\/disposition/);
  assert.match(mobileCustomer, /\/deals\/revoke/);

  const bossView = readText('boss-board/client-src/sales-view.js');
  assert.match(bossView, /全公司累计总客资/);
  assert.match(bossView, /全量总盘/);
  assert.match(bossView, /日常跟进池/);
  assert.doesNotMatch(bossView, /当前逾期跟进/);
});

test('Mobile H5 bossPage renders customerPool card and upload-driven matrix without fake 急跟 badges', async () => {
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  class StubNode {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this.classList = new Set();
      this.className = '';
      this._text = '';
    }
    set textContent(v) { this._text = v == null ? '' : String(v); }
    get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    append(...nodes) { for (const n of nodes) if (n) this.children.push(typeof n === 'string' ? Object.assign(new StubNode('#text'), { _text: n }) : n); }
    replaceChildren(...nodes) { this._text = ''; this.children = []; this.append(...nodes); }
    addEventListener() {}
    querySelector() { return null; }
  }
  globalThis.document = { createElement: tag => new StubNode(tag) };
  globalThis.location = { search: '', pathname: '/sales/m/boss' };
  const views = [];
  const controller = new AbortController();
  try {
    bossPage({
      bossRequest: async () => ({
        status: 'ok',
        watermark: '2026-12-29T04:00:00Z',
        customerPool: { total: 548, activePool: 171, historicalHold: 318, unclaimedOrFormer: 59, uploadedTotal: 233, uploadRate: 233 / 548 },
        metrics: [],
        alerts: [],
        members: [{ personId: 'p1', name: '王硕', totalCustomers: 162, uploadedCustomers: 74, businessActivity: { newCustomers: 1, followed: 3, phoneCalls: 1 }, daily: '已上传' }],
        byWecomAccount: [{ corpId: 'c1', userId: 'u1', displayName: '段局教培AI规划师-硕', personName: '王硕', customers: 53, totalCustomers: 162, uploadedCustomers: 74, newCustomers: 1, effectiveComm: 3, p0Urgent: 37, p1Overdue: 14, health: 'healthy' }],
      }),
      person: { id: 'boss1', name: '林总' },
      signal: controller.signal,
      show: main => views.push(main),
      navigate: () => {},
      logout: new StubNode('button'),
    });
    await new Promise(r => setTimeout(r, 10));
    const text = views.at(-1).textContent;
    assert.match(text, /全公司累计总客资 · 548 位/);
    assert.match(text, /已上传 233/);
    assert.match(text, /总客资 162/);
    assert.match(text, /已传 74/);
    assert.doesNotMatch(text, /急跟/);
  } finally {
    controller.abort();
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
  }
});
