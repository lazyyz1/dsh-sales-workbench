import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { menuFor, salesIdentity, salesRoute, validMessage } from '../sales-inbox/web-sales/standalone.js';

const bootstrap = {
  person: { id: 'P-one', name: '模拟员工' }, salesAccess: true, capabilities: {
    viewTeamDaily: false, viewTeamDealDetails: false, backfillAllDaily: false, qualityReview: false,
  },
};
const manager = { ...bootstrap, settingsAdmin: true, capabilities: {
  viewTeamDaily: true, viewTeamDealDetails: true, backfillAllDaily: true, qualityReview: true,
} };
const fullMenu = ['coach', 'customers', 'reports', 'redline', 'settings'];
const personal = ['coach', 'customers', 'settings'];
const url = query => new URL(query, 'https://office.invalid/');
const route = (query, menu) => salesRoute(url(query), menu);

test('2C sales shell retains the original sidebar order and clips navigation using the server response', () => {
  const sidebar = readFileSync(new URL('../deploy/linux/office-sidebar.mjs', import.meta.url), 'utf8');
  const labels = [...sidebar.matchAll(/\{ id: "([a-z]+)", label: "([^"]+)", icon: "/g)].map(match => match.slice(1));
  assert.deepEqual(labels.map(item => item[0]), fullMenu);
  const entry = readFileSync(new URL('../sales-inbox/web-sales/standalone.js', import.meta.url), 'utf8');
  for (const [key, label] of labels) assert.ok(entry.includes("['" + key + "', '" + label + "',"));
  assert.deepEqual(menuFor(salesIdentity(bootstrap)), personal);
  assert.deepEqual(menuFor(salesIdentity(manager)), fullMenu);
  assert.deepEqual(menuFor(salesIdentity({ ...bootstrap, role: 'admin' }), manager.capabilities), personal);
  assert.deepEqual(menuFor(salesIdentity(manager), bootstrap.capabilities), personal);
  assert.deepEqual(menuFor(salesIdentity(bootstrap), { viewTeamDaily: true, qualityReview: true }), personal);
  assert.equal(salesIdentity({ ...bootstrap, viewMode: 'sales' }).role, '销售视角');
  assert.equal(salesIdentity({ ...manager, boardOnly: true }), null);
  assert.equal(salesIdentity({ ...manager, salesAccess: false }), null);
  assert.equal(salesIdentity({ ...manager, person: {} }), null);
  assert.equal(salesIdentity({ ...manager, capabilities: null }), null);
  assert.deepEqual(menuFor(null), []);
});

test('2C sales shell handles bookmarks and only forwards a typed route to its business document', () => {
  for (const hash of ['sales-archive','sales-mine','sales-workspace','sales','sales-deals','unknown']) {
    assert.equal(route('#' + hash).module, 'customers');
  }
  for (const hash of ['sales-reports','sales-team','sales-daily']) {
    assert.equal(route('#' + hash, fullMenu).module, 'reports');
    assert.equal(route('#' + hash, personal).module, 'customers');
  }
  const customer = route('?sales-entry=workbench&customer=OLD#sales-mine?customer=WECOM-ID&scope=all&planBucket=today');
  assert.deepEqual(customer.params, { customerId:'WECOM-ID', scope:'all', planBucket:'today' });
  assert.equal(customer.frame, '/sales/team?desktop=1&standalone=1&customer=WECOM-ID#sales-mine');
  assert.deepEqual(route(customer.next).params, customer.params);
  assert.equal(route('#sales-coach?customer=TEST').frame, '/sales/team?desktop=1&standalone=1&customer=TEST#sales-coach');
  assert.equal(route('#sales-mine?quality=Q-1').module, 'redline');
  assert.equal(route('#sales-mine?quality=Q-1', personal).module, 'customers');
  assert.equal(route('?quality=Q-1', personal).frame.includes('quality'), false);
  assert.equal(route('?sales-entry=setup').module, 'settings');
  assert.equal(route('#sales-wecom').params.section, 'status');
  assert.equal(route('#sales-conn').params.section, 'status');
  assert.equal(route('#sales-team-accounts').params.section, 'accounts');
  assert.equal(route('#sales-reports?date=2026-11-31').params.date, undefined);
  assert.equal(route('#sales-reports?date=2026-11-30').params.date, '2026-11-30');
  const retired = route('?sales-entry=workbench&bind=1&customer=ABC#sales-coach');
  assert.ok(retired.bind);
  assert.equal(retired.next, '/?sales-entry=workbench&customer=ABC#sales-coach');
  const unsafe = route('?customer=https://wrong.invalid/&quality=<script>&token=secret&next=evil#sales-settings?section=//wrong.invalid');
  assert.doesNotMatch(JSON.stringify(unsafe), /evil|wrong|token|script|secret/);
});

test('2C sales V1 bridge rejects untrusted message shapes, invalid generations and unsolicited data', () => {
  const ready = { type:'SALES_READY', version:1, generation:0, module:'customers', salesAccess:true, capabilities:bootstrap.capabilities };
  assert.equal(validMessage(ready), true);
  const sync = { ...ready, type:'SALES_STATE_SYNC', generation:2 };
  assert.equal(validMessage(sync), true);
  for (const extra of [{ generation:0 }, { generation:-1 }, { version:2 }, { token:'hidden' }, { module:'__proto__' },
    { capabilities:{ qualityReview:'true' } }, { capabilities:{ actor:'other' } }, { type:'SALES_HOST_ACK' },
    { badges:{ reports:'4' } }, { badges:{ customers:-1 } }]) assert.equal(validMessage({ ...sync, ...extra }), false);
  const logout = { type:'SALES_LOGOUT', version:1, generation:0, requestId:'nav-out' };
  assert.equal(validMessage(logout), false);
  assert.equal(validMessage({ ...logout, requestId:'expired-123' }), true);
  assert.equal(validMessage({ ...logout, generation:1 }), true);
  assert.equal(validMessage({ ...logout, generation:1, requestId:'<request>' }), false);
  const ack = { version:1, type:'SALES_NAVIGATED', requestId:'req-1', generation:1, module:'coach', ok:true };
  assert.equal(validMessage(ack), true);
  assert.equal(validMessage({ ...ack, reason:'unlisted' }), false);
  assert.equal(validMessage({ ...ack, params:{ customerId:'RAW' } }), false);
});
