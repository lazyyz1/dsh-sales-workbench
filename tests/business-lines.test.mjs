import assert from 'node:assert/strict';
import test from 'node:test';
import { createBusinessLines, lineChatIds } from '../sales-inbox/business-lines.mjs';
import { createNewFriendNotices } from '../sales-inbox/wecom-new-friend-notices.mjs';
import { createDailyGroupNotice } from '../sales-inbox/core/reports.mjs';
import { notificationFields, updateNotificationSettings } from '../sales-inbox/core/notifications.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const start = Date.parse('2026-11-30T10:00:00+08:00');
const iso = value => new Date(value).toISOString();
const bGroup = 'oc_line_b';
const cGroup = 'oc_line_c';
const defaultGroup = 'oc_default';

function memoryStorage() {
  const docs = new Map();
  return { transaction: fn => fn(), doc(name) {
    if (!docs.has(name)) docs.set(name, new Map());
    const data = docs.get(name);
    return { get: key => data.get(key), set: (key, value) => data.set(key, value), delete: key => data.delete(key),
      entries: () => [...data] };
  } };
}

function lines(config) {
  const storage = memoryStorage();
  const service = createBusinessLines({ storage, readSyncConfig: () => config });
  service.setLine('sales-b', 'b');
  service.setLine('sales-c', 'c');
  return { storage, service };
}

const lead = (externalId, ownerId) => ({
  id: weComCustomerId('wwFixture', externalId), name: '客户' + externalId, owner: { id: ownerId, name: ownerId },
  enteredAt: iso(start), source: '企微扫码', wecom: { externalId, memberName: ownerId },
  feishuSync: '已同步', events: [{ type: 'import', at: iso(start), wecomNotice: { type: 'assigned' } }],
});

test('business line validates values and falls back when a line has no group', () => {
  const { service } = lines({ notify: { feishu: { lineChatIds: { b: bGroup, c: '' } } } });
  assert.equal(service.lineOf('sales-b'), 'b');
  assert.equal(service.chatFor('sales-b', defaultGroup), bGroup);
  assert.equal(service.chatFor('sales-c', defaultGroup), defaultGroup);
  assert.equal(service.chatFor('nobody', defaultGroup), defaultGroup);
  assert.throws(() => service.setLine('sales-b', 'x'), /B 端或 C 端/);
  service.setLine('sales-b', '');
  assert.equal(service.lineOf('sales-b'), '');
  assert.deepEqual(lineChatIds({ feishu: { lineChatIds: { b: 'not-a-chat', c: cGroup } } }), { b: '', c: cGroup });
});

test('new friend notices go to the group of the receiving salesperson line', async () => {
  const { service } = lines({ notify: { feishu: { lineChatIds: { b: bGroup, c: cGroup } } } });
  const leads = [lead('one', 'sales-b'), lead('two', 'sales-c'), lead('three', 'sales-unset')];
  const sent = [];
  const app = createNewFriendNotices({ storage: { doc: () => new Map(), transaction: fn => fn() },
    readConfig: () => ({ enabled: true, enabledAt: iso(start), chatId: '', routed: true }),
    loadLeads: () => leads, now: () => start, recordLink: () => 'https://team.example.test/base/x?table=t&record=rec1',
    route: row => service.chatFor(row.owner?.id),
    async send(message) { sent.push(message); return 'om_ok'; } });
  await app.tick();
  // 没设业务线、又没有默认新客群的销售不发
  assert.deepEqual(sent.map(row => row.chatId), [bGroup, cGroup]);
  assert.match(sent[0].text, /客户one/);
  assert.match(sent[1].text, /客户two/);
});

test('new friend notices keep the default group for salespeople without a line', async () => {
  const { service } = lines({ notify: { feishu: { lineChatIds: { b: bGroup, c: '' } } } });
  const sent = [];
  const app = createNewFriendNotices({ storage: { doc: () => new Map(), transaction: fn => fn() },
    readConfig: () => ({ enabled: true, enabledAt: iso(start), chatId: defaultGroup, routed: true }),
    loadLeads: () => [lead('one', 'sales-b'), lead('two', 'sales-c')], now: () => start,
    recordLink: () => 'https://team.example.test/base/x?table=t&record=rec1',
    route: row => service.chatFor(row.owner?.id),
    async send(message) { sent.push(message); return 'om_ok'; } });
  await app.tick();
  assert.deepEqual(sent.map(row => row.chatId), [bGroup, defaultGroup]);
});

test('daily upload notice is posted to the salesperson line group', async () => {
  const config = { notify: { feishu: { dailyChatId: defaultGroup, lineChatIds: { b: bGroup, c: cGroup } } } };
  const { storage, service } = lines(config);
  const sent = [];
  const notify = createDailyGroupNotice({ storage, readSyncConfig: () => config, routeChat: service.chatFor,
    sendFeishuGroupText: async args => { sent.push(args); return 'om_ok'; }, logger: { warn() {} } });
  const receipt = { mode: 'manual', version: 'v1', target: 'https://team.example.test/daily', confirmedFields: {} };
  await notify({ id: 'sales-c', name: 'C 销售' }, '2026-11-30', receipt);
  await notify({ id: 'sales-unset', name: '没分线' }, '2026-11-30', receipt);
  assert.deepEqual(sent.map(row => row.chatId), [cGroup, defaultGroup]);
});

test('notification settings save line groups and remember when routing started', () => {
  const at = start;
  const saved = updateNotificationSettings({}, { lineChatIds: { b: bGroup } }, at);
  assert.deepEqual(saved.notify.feishu.lineChatIds, { b: bGroup, c: '' });
  assert.equal(saved.notify.feishu.lineChatIdsAt, iso(at));
  const later = updateNotificationSettings(saved, { lineChatIds: { c: cGroup } }, at + 60000);
  assert.deepEqual(notificationFields(later.notify).lineChatIds, { b: bGroup, c: cGroup });
  assert.equal(later.notify.feishu.lineChatIdsAt, iso(at));
  assert.throws(() => updateNotificationSettings({}, { lineChatIds: { x: bGroup } }, at), /播报群/);
  assert.throws(() => updateNotificationSettings({}, { lineChatIds: { b: 'bad' } }, at), /播报群/);
  const cleared = updateNotificationSettings(later, { lineChatIds: { b: '', c: '' } }, at);
  assert.equal(cleared.notify.feishu.lineChatIdsAt, undefined);
});
