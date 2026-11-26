import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSalesDaily, salesCustomerCard, businessDate, makeDailyReport } from '../sales-inbox/sales-daily.mjs';
import { createSalesTeam } from '../sales-inbox/sales-accounts.mjs';
import { createLocalWeComChats } from '../sales-inbox/local-wecom-chats.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import { createCustomerMaster } from '../sales-inbox/customer-master.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { canReadOwner } from '../sales-inbox/core/authorization.mjs';

const dayBefore = businessDate(Date.now() - 86400000);
const today = businessDate(Date.now());
const sales = { id: 'sales-a', name: '销售甲' };
const other = { id: 'sales-b', name: '销售乙' };
const boss = { id: 'boss', name: '负责人' };
const actors = new Map([['a', sales], ['b', other], ['boss', boss]]);
const customerId = weComCustomerId('wwFixture', 'external-fixture');
const req = (route, session, body) => new Request('http://127.0.0.1/sales/team-api/' + route, {
  method: body ? 'POST' : 'GET',
  headers: { ...(session ? { cookie: session } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

function fixture({ configured = true, initialLeads } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-owner-'));
  const activityAt = dayBefore + 'T07:00:00+08:00';
  let leads = initialLeads ?? [{
    id: customerId, name: '甲负责的客户', owner: sales, wecom: { corpId: 'wwFixture', externalId: 'external-fixture' },
    stage: '待首联', grade: 'B', nextAt: dayBefore, nextStep: '核对旧计划',
    events: [{ type: 'follow', id: 'old-follow', employeeId: sales.id, actor: sales.name, channel: '电话',
      at: activityAt, occurredAt: activityAt, recordedAt: activityAt, recordedBy: sales.id, text: '已电话沟通' }],
  }, { id: 'other-customer', name: '乙负责的客户', owner: other, events: [] }];
  const owned = actor => leads.filter(lead => canReadOwner(actor, lead.owner?.id));
  const localWeCom = createLocalWeComChats(folder);
  const chatWorkspace = createChatWorkspace({ folder, archivePath: join(folder, 'empty.db'), loadLeads: () => leads, localWeCom });
  const projectCustomer = (lead, actor) => salesCustomerCard(lead, chatWorkspace.customerFacts(lead), actor);
  let row = null;
  let remoteCalls = 0;
  let updates = 0;
  const customerMaster = createCustomerMaster({ folder, file: join(folder, 'master.json'), table: configured ? 'fixture' : '',
    url: 'https://example.test/base/fixture?table=t', configured,
    loadLead: id => leads.find(lead => lead.id === id), loadPortrait: () => null,
    loadSuggestion: () => null, dateFor: businessDate, readMessages: chatWorkspace.readMessages,
    async callFeishu(action, args) {
      remoteCalls++;
      if (action === '+record-upsert') {
        const record = args.indexOf('--record-id');
        if (row) { assert.equal(args[record + 1], 'recFixture'); updates++; }
        else assert.equal(record, -1);
        row = JSON.parse(args[args.indexOf('--json') + 1]);
        return {};
      }
      assert.equal(action, '+record-list');
      const fields = args.flatMap((arg, index) => arg === '--field-id' ? [args[index + 1]] : []);
      return { fields, record_id_list: row ? ['recFixture'] : [], data: row ? [fields.map(name => row[name])] : [] };
    },
  });
  const peopleFor = () => [sales, other];
  const daily = createSalesDaily({ loadLeads: () => leads, updateLead: (id, update) => {
      const index = leads.findIndex(lead => lead.id === id);
      const saved = update(leads[index]);
      leads[index] = saved;
      return saved;
    },
    peopleFor, readMessages: chatWorkspace.readMessages, projectCustomer, customerMaster });
  const accounts = {
    teamSession(cookie) {
      const person = actors.get(cookie);
      return person && { person, role: cookie === 'boss' ? 'owner' : 'sales', identity: { tenantKey: 'fixture' } };
    },
    salesPerson: session => session.person,
  };
  const team = createSalesTeam({ accounts, leadsFor: actor => owned(actor).map(lead => projectCustomer(lead, actor)),
    ownedLeadsFor: owned, daily, chatWorkspace, localWeCom, masterConfigured: configured });
  return { team, leads: () => leads, row: () => row, updates: () => updates, remoteCalls: () => remoteCalls, peopleFor };
}

test('closing archives the plan and does not remove historical activity or reopen after WeCom sync', async () => {
  const env = fixture();
  const daily = (actor, body) => env.team(req('daily', actor, { id: customerId, ...body }));
  assert.equal(makeDailyReport(env.leads(), env.peopleFor()).pending.length, 1);
  const yesterdayBefore = makeDailyReport(env.leads(), env.peopleFor(), dayBefore + 'T12:00:00+08:00');
  const upload = await daily('a', { action: 'master-upload' });
  assert.equal(upload.status, 200);
  assert.equal((await upload.json()).syncState, 'synced');
  const close = await daily('a', { action: 'queue-status', queue: 'closed' });
  assert.equal(close.status, 200);
  const { lead } = await close.json();
  assert.equal(lead.queueStatus, 'closed');
  assert.equal(lead.stage, '已结束');
  assert.equal(lead.nextAt, '');
  assert.deepEqual(lead.events[0].archivedPlan, { nextAt: dayBefore, nextStep: '核对旧计划' });
  const afterClose = makeDailyReport(env.leads(), env.peopleFor());
  assert.equal(afterClose.pending.length, 0);
  assert.equal(afterClose.rows.find(row => row.id === sales.id).overdue, 0);
  assert.deepEqual(makeDailyReport(env.leads(), env.peopleFor(), dayBefore + 'T12:00:00+08:00').total.followed,
    yesterdayBefore.total.followed);
  await daily('a', { action: 'queue-status', queue: 'closed' });
  assert.equal(env.leads()[0].events.filter(event => event.type === 'queue-status').length, 1);
  const message = { id: 'a'.repeat(64), direction: 'outgoing', at: today + 'T07:00:00+08:00', text: '员工聊天' };
  const submit = body => env.team(req('local-wecom-onboarding', 'a', {
    source: 'b'.repeat(64), collectorProtocolVersion: 2, ...body,
  }));
  await submit({ action: 'confirm' });
  const conversation = 'c'.repeat(64);
  const { admission } = await (await submit({ action: 'identify', conversation, externalId: 'external-fixture' })).json();
  const sync = await submit({ action: 'batch', conversation, admission, batch: 'd'.repeat(64), messages: [message] });
  assert.equal(sync.status, 200);
  const list = await (await env.team(req('customers', 'boss'))).json();
  const loaded = list.leads.find(item => item.id === customerId);
  assert.equal(loaded.queueStatus, 'closed');
  assert.equal(loaded.nextAt, '');
  assert.equal(loaded.chatFacts.count, 1);
  const master = await (await env.team(req('daily?view=customer-master&id=' + customerId, 'boss'))).json();
  assert.equal(master.stage, '已结束');
  assert.equal(master.nextAt, null);
  assert.equal(master.syncState, 'updated');
  assert.notEqual(env.row()['当前进度'], '已结束');
  const reupload = await daily('a', { action: 'master-upload' });
  assert.equal(reupload.status, 200);
  assert.equal(env.updates(), 1);
  assert.equal(env.row()['当前进度'], '已结束');
  assert.equal(env.row()['计划日期'], null);
  assert.equal((await reupload.json()).syncState, 'synced');
  assert.equal((await daily('a', { action: 'plan', grade: 'B', nextStep: '误填关闭客户', nextAt: today })).status, 409);
  const reopened = await daily('a', { action: 'queue-status', queue: 'reactivate' });
  const reopenedLead = (await reopened.json()).lead;
  assert.equal(reopenedLead.queueStatus, 'reactivate');
  assert.equal(reopenedLead.nextAt, '');
  const planned = await daily('a', { action: 'plan', grade: 'A', nextStep: '重新激活后安排', nextAt: today });
  assert.equal(planned.status, 200);
  assert.equal((await planned.json()).lead.queueStatus, 'reactivate');
  assert.equal(makeDailyReport(env.leads(), env.peopleFor()).pending[0].nextAt, today);
});

test('owner capability, scoped access, empty lists and unconfigured master remain read-only', async () => {
  const env = fixture({ configured: false });
  const customers = async actor => (await env.team(req('customers', actor))).json();
  const owner = await customers('boss');
  assert.equal(owner.customerMaster.configured, false);
  assert.equal(owner.person.capabilities.viewTeam, true);
  assert.equal(owner.person.capabilities.uploadDaily, true);
  assert.equal(owner.leads.length, 2);
  assert.ok(owner.leads.every(lead => lead.capabilities.edit === true));
  const employee = await customers('a');
  assert.deepEqual(employee.leads.map(lead => lead.id), [customerId]);
  assert.equal(employee.leads[0].capabilities.edit, true);
  const viewRoute = 'daily?view=customer-master&id=' + customerId;
  assert.equal((await env.team(req(viewRoute))).status, 401);
  assert.equal((await env.team(req(viewRoute, 'b'))).status, 403);
  assert.deepEqual((await (await env.team(req(viewRoute, 'boss'))).json()).syncState, 'unconfigured');
  assert.equal((await env.team(req('daily', 'boss', { action: 'daily-upload', id: customerId }))).status, 403);
  assert.equal((await env.team(req('daily', 'boss', { action: 'master-upload', id: customerId }))).status, 503);
  assert.equal((await env.team(req('daily', 'boss', { action: 'queue-status', id: customerId, queue: 'following' }))).status, 200);
  assert.equal((await env.team(req('daily', 'b', { action: 'queue-status', id: customerId, queue: 'closed' }))).status, 403);
  assert.equal((await env.team(req('daily', 'a', { action: 'master-upload', id: customerId }))).status, 503);
  assert.equal(env.remoteCalls(), 0);
  const empty = fixture({ configured: false, initialLeads: [] });
  const result = await (await empty.team(req('customers', 'boss'))).json();
  assert.deepEqual(result.leads, []);
  assert.equal(result.customerMaster.configured, false);
});

test('legacy closed plans stay inactive and manual following does not invent a response timestamp', async () => {
  const old = {
    id: customerId, name: '存量已结束', owner: sales, stage: '已结束', grade: 'B',
    nextAt: dayBefore, nextStep: '历史回访', events: [],
  };
  const env = fixture({ initialLeads: [old] });
  const [card] = (await (await env.team(req('customers', 'a'))).json()).leads;
  assert.equal(card.queueStatus, 'closed');
  assert.equal(card.nextAt, '');
  assert.deepEqual(card.closedLegacyPlan, { nextAt: dayBefore, nextStep: '历史回访' });
  assert.equal(makeDailyReport(env.leads(), env.peopleFor()).pending.length, 0);
  const change = await env.team(req('daily', 'a', { action: 'queue-status', id: customerId, queue: 'following' }));
  const lead = (await change.json()).lead;
  assert.equal(lead.stage, '跟进中');
  assert.equal(lead.nextAt, '');
  assert.equal(lead.firstFollowAt, undefined);
  assert.equal(lead.chatFacts.count, 0);
  assert.deepEqual(lead.events[0].archivedPlan, { nextAt: dayBefore, nextStep: '历史回访' });
});
