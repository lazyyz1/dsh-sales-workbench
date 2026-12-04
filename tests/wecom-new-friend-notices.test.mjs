import assert from 'node:assert/strict';
import test from 'node:test';
import { createNewFriendNotices, newFriendRecordLink, newFriendReminder } from '../sales-inbox/wecom-new-friend-notices.mjs';
import { noticeLink } from '../sales-inbox/feishu-notify.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const start = Date.parse('2026-11-25T11:15:00+08:00');
const iso = value => new Date(value).toISOString();
const table = 'tblFixture';
const base = 'https://team.example.test/base/fixture';
const recordUrl = base + '?table=' + table + '&record=recFixture';
const chatId = 'oc_old_test_group';
const lead = (externalId, at = start) => ({
  id: weComCustomerId('wwFixture', externalId), name: '<at unexpected>客户', owner: { name: '飞书显示名' },
  enteredAt: iso(at), source: '企微扫码', wecom: { externalId, memberName: '接待员工' },
  feishuSync: '已同步', events: [{ type: 'import', at: iso(at), wecomNotice: { type: 'assigned' } }],
});

test('only new friends with a confirmed row in the original table notify the configured group and mention everyone', async () => {
  const current = lead('current');
  const incomplete = lead('incomplete');
  const old = lead('old', start - 1);
  const oldImportedLate = { ...lead('late'), enteredAt: iso(start - 1) };
  const excluded = lead('seen-before-restart');
  const prior = lead('already-sent');
  const local = { ...lead('local'), wecom: { ...lead('local').wecom, local: true } };
  const backfill = { ...lead('backfill'), events: [{ type: 'import', at: iso(start) }] };
  const dismissed = lead('dismissed');
  const leads = [current, incomplete, old, oldImportedLate, excluded, prior, local, backfill, dismissed];
  const ledger = new Map([[excluded.id, { status: 'existing' }], [prior.id, { status: 'sent', sentAt: start - 100 }]]);
  const sent = [];
  let hasRow = false;
  const app = createNewFriendNotices({ storage: { doc: () => ledger, transaction: fn => fn() },
    readConfig: () => ({ enabled: true, enabledAt: iso(start), chatName: '测试群', chatId }),
    loadLeads: () => leads, ownerEligible: row => row.id !== dismissed.id, now: () => start,
    recordLink: id => hasRow && id !== incomplete.id ? recordUrl : '',
    async send(message) { sent.push(message); return 'om_confirmed'; } });
  await app.tick();
  assert.equal(sent.length, 0);
  hasRow = true;
  await Promise.all([app.tick(), app.tick()]);
  await app.tick();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, chatId);
  assert.ok(sent[0].text.startsWith('<at user_id="all"></at>\n企微新增好友\n'));
  assert.doesNotMatch(sent[0].text, /<at unexpected>/);
  assert.match(sent[0].text, /加微时间[^\n]*11:15/);
  assert.match(sent[0].text, /接待账号　接待员工/);
  assert.ok(sent[0].text.endsWith(recordUrl));
  assert.equal(ledger.get(current.id).status, 'sent');
  assert.equal(app.status().sent, 1);
});

test('only the original table receipt can supply a record link', () => {
  assert.equal(newFriendRecordLink({ recordId: 'recFixture', url: recordUrl }, base, table), recordUrl);
  assert.equal(newFriendRecordLink({ recordId: 'recOther', url: recordUrl }, base, table), '');
  assert.equal(newFriendRecordLink({ recordId: 'recFixture', url: recordUrl }, base, 'tblOther'), '');
  assert.equal(newFriendRecordLink({ recordId: 'recFixture', url: recordUrl }, base + '/other', table), '');
  assert.equal(newFriendRecordLink(null, base, table), '');
});

test('lost receipts retry with the same idempotency key and stop when it is unsafe to retry', async () => {
  const ledger = new Map();
  const fixture = lead('lost');
  const sent = [];
  let at = start;
  const app = createNewFriendNotices({ storage: { doc: () => ledger, transaction: fn => fn() },
    readConfig: () => ({ enabled: true, enabledAt: iso(start), chatId }),
    loadLeads: () => [fixture], recordLink: () => recordUrl, now: () => at,
    async send(message) { sent.push(message); throw new Error('receipt lost'); } });
  await app.tick();
  await app.tick();
  assert.equal(sent.length, 1);
  at += 60000;
  await app.tick();
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], sent[1]);
  at += 55 * 60000;
  await app.tick();
  assert.equal(sent.length, 2);
  assert.equal(ledger.get(fixture.id).status, 'needs-review');
});

test('the cloud reminder starts when the new-friend group is first seen and links to the workbench customer card', async () => {
  const seen = new Map();
  const groupSince = id => { if (!seen.has(id)) seen.set(id, iso(start)); return seen.get(id); };
  const cloud = newFriendReminder({ original: false, cloud: true, chatId, stored: undefined, routed: false,
    linesSince: undefined, groupSince });
  assert.deepEqual(cloud, { enabled: true, enabledAt: iso(start) });
  assert.equal(groupSince(chatId), iso(start));
  assert.equal(newFriendReminder({ original: false, cloud: false, chatId, routed: false, groupSince }), null,
    'local installs without the original table stay off');
  assert.equal(newFriendReminder({ original: false, cloud: true, chatId: '', routed: false, groupSince }), null);
  assert.deepEqual(newFriendReminder({ original: false, cloud: true, chatId: '', routed: true, linesSince: iso(start), groupSince }),
    { enabled: true, enabledAt: iso(start) });
  const stored = { enabled: true, enabledAt: iso(start - 1), chatId };
  assert.equal(newFriendReminder({ original: true, cloud: true, chatId, stored, routed: false, groupSince }), stored,
    'the original-table mode keeps the saved reminder');

  const before = lead('before', start - 60000);
  const after = lead('after', start + 60000);
  const sent = [];
  const notices = createNewFriendNotices({ storage: { doc: () => new Map(), transaction: fn => fn() },
    readConfig: () => ({ ...cloud, chatId }), loadLeads: () => [before, after], now: () => start + 120000,
    recordLink: id => noticeLink('https://sales.example.test', id),
    async send(message) { sent.push(message); return 'om_cloud'; } });
  await notices.tick();
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.endsWith('查看客资　https://sales.example.test/sales/team?customer=' + encodeURIComponent(after.id)));
});

test('a cloud notice waits for the master table row and then links to it', async () => {
  const cloud = newFriendReminder({ original: false, cloud: true, chatId, stored: undefined, routed: false,
    linesSince: undefined, groupSince: () => iso(start) });
  const after = lead('after', start + 60000);
  let row = '';
  const sent = [];
  const notices = createNewFriendNotices({ storage: { doc: () => new Map(), transaction: fn => fn() },
    readConfig: () => ({ ...cloud, chatId }), loadLeads: () => [after], now: () => start + 120000,
    recordLink: () => row, async send(message) { sent.push(message); return 'om_cloud'; } });
  await notices.tick();
  assert.equal(sent.length, 0);
  row = 'https://feishu.cn/base/newBase?table=tblNew&record=recAfter';
  await notices.tick();
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.endsWith('查看客资　' + row));
});
