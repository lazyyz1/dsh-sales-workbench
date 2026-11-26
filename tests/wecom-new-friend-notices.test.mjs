import assert from 'node:assert/strict';
import test from 'node:test';
import { createNewFriendNotices, newFriendRecordLink } from '../sales-inbox/wecom-new-friend-notices.mjs';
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
  const leads = [current, incomplete, old, oldImportedLate, excluded, prior, local, backfill];
  const ledger = new Map([[excluded.id, { status: 'existing' }], [prior.id, { status: 'sent', sentAt: start - 100 }]]);
  const sent = [];
  let hasRow = false;
  const app = createNewFriendNotices({ storage: { doc: () => ledger, transaction: fn => fn() },
    readConfig: () => ({ enabled: true, enabledAt: iso(start), chatName: '测试群', chatId }),
    loadLeads: () => leads, now: () => start,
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
