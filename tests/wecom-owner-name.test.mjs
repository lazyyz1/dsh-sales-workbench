import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCustomerMaster } from '../sales-inbox/customer-master.mjs';
import { businessDate } from '../sales-inbox/sales-daily.mjs';
import { prepareWeComImport } from '../sales-inbox/wecom-leads.mjs';

class RequestError extends Error { constructor(status, message) { super(message); this.status = status; } }

// 回归：统一人员身份后，客户的负责人名字变成了人员姓名（周佳玥），
// 但飞书原客户表的「接待员工」和表上的自动化通报认的是企微显示名（段局教培AI-助理晴天）。

test('a WeCom import keeps the member display name next to the unified owner', () => {
  const lead = prepareWeComImport({ corpId: 'wwFixture', externalId: 'wmCustomer', name: '新客户', memberId: 'member-a',
    ownerName: ' 段局教培AI-助理晴天 ', enteredAt: '2026-11-24T03:06:18.000Z', addWay: 0 }, '2026-11-24T07:59:04.000Z', null, RequestError,
  () => ({ id: 'P-person', name: '周佳玥' }));
  assert.equal(lead.owner.name, '周佳玥');
  assert.equal(lead.wecom.memberId, 'member-a');
  assert.equal(lead.wecom.memberName, '段局教培AI-助理晴天');
});

function masterFor(folder, rows, sent) {
  const lead = { id: 'WECOM-new', name: '龙祁AI社区', owner: { id: 'P-person', name: '周佳玥' }, source: '企微客户联系',
    enteredAt: '2026-11-24T03:06:18.000Z', stage: '待首联', events: [], wecom: { memberId: 'member-a', memberName: '段局教培AI-助理晴天' } };
  return createCustomerMaster({
    file: join(folder, 'sync.json'), table: 'source', url: 'https://example.test/?table=source', original: true,
    loadLead: () => lead, loadPortrait: () => null, loadSuggestion: () => null, dateFor: businessDate,
    async callFeishu(action, args) {
      if (action === '+record-upsert') {
        const id = args.includes('--record-id') ? args[args.indexOf('--record-id') + 1] : 'recCreated';
        const fields = JSON.parse(args[args.indexOf('--json') + 1]);
        sent.push({ id, fields });
        rows[id] = { ...(rows[id] || {}), ...fields };
        return {};
      }
      const names = args.flatMap((arg, index) => arg === '--field-id' ? [args[index + 1]] : []);
      const ids = Object.keys(rows).filter(id => rows[id]['同步键'] === 'WECOM-new');
      return { fields: names, record_id_list: ids, data: ids.map(id => names.map(name => rows[id][name] ?? null)) };
    },
  });
}

test('a new original-table row is announced with the WeCom display name in 接待员工 and 负责人', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-owner-name-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const rows = {};
  const sent = [];
  await masterFor(folder, rows, sent).upload('WECOM-new');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, 'recCreated');
  assert.equal(sent[0].fields['接待员工'], '段局教培AI-助理晴天');
  assert.equal(sent[0].fields['负责人'], '段局教培AI-助理晴天');
  assert.equal(sent[0].fields['联调记录'], '龙祁AI社区');
  assert.deepEqual(sent[0].fields['首联状态'], ['待首联']);
});

test('a row already written with the person name is corrected back to the WeCom display name', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-owner-name-fix-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const rows = { recExisting: { '同步键': 'WECOM-new', '联调记录': '龙祁AI社区', '接待员工': '周佳玥', '负责人': '周佳玥', '首联状态': ['待首联'] } };
  const sent = [];
  await masterFor(folder, rows, sent).upload('WECOM-new');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, 'recExisting');
  assert.equal(rows.recExisting['接待员工'], '段局教培AI-助理晴天');
  assert.equal(rows.recExisting['负责人'], '段局教培AI-助理晴天');
});
