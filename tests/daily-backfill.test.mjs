import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDailyUpload, dailyFirstResponseFields, dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
import { createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';

function makeDailyHarness(t) {
  const folder = mkdtempSync(join(tmpdir(), 'daily-backfill-'));
  t.after(() => rmSync(folder, { force: true, recursive: true }));

  const feishuRows = new Map();
  let nextRec = 1;
  let notifyCalls = 0;
  const fieldSchema = Object.entries({ ...dailyUploadFields, ...dailyFirstResponseFields })
    .map(([name, type]) => ({ name, type }));

  const callFeishu = async (action, args) => {
    if (action === '+field-list') return { fields: fieldSchema };
    if (action === '+record-list') {
      const filterIdx = args.indexOf('--filter-json');
      const filter = JSON.parse(args[filterIdx + 1]);
      const key = filter.conditions[0][2];
      const fields = [];
      for (let i = 0; i < args.length; i++) if (args[i] === '--field-id') fields.push(args[i + 1]);
      const match = [...feishuRows.entries()].filter(([, row]) => row.同步键 === key);
      return {
        fields,
        record_id_list: match.map(([id]) => id),
        data: match.map(([, row]) => fields.map(name => row[name] ?? null)),
        has_more: false,
      };
    }
    if (action === '+record-upsert') {
      const recIdx = args.indexOf('--record-id');
      const jsonIdx = args.indexOf('--json');
      const payload = JSON.parse(args[jsonIdx + 1]);
      const id = recIdx >= 0 ? args[recIdx + 1] : 'rec_' + String(nextRec++).padStart(4, '0');
      feishuRows.set(id, { ...(feishuRows.get(id) || {}), ...payload });
      return { record_id: id };
    }
    throw new Error('Unexpected Feishu action: ' + action);
  };

  const dailyUpload = createDailyUpload({
    file: join(folder, 'personnel-feishu-sync.json'),
    table: 'tblDaily',
    url: 'https://feishu.example/base/b1?table=tblDaily',
    callFeishu,
    dateFor: value => {
      const ms = typeof value === 'number' ? value : Date.parse(value);
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
    },
  });

  const people = [
    { id: 'P-rep1', name: '周佳莉', status: 'active' },
    { id: 'P-rep2', name: '李俊臣', status: 'active' },
  ];
  const leads = [
    {
      id: 'L-1', name: '客户A', owner: people[0], enteredAt: '2026-11-28T09:15:00+08:00',
      wecom: { externalUserId: 'wm_1', memberId: 'rep1' },
      events: [{ type: 'follow', occurredAt: '2026-11-28T10:00:00+08:00', recordedAt: '2026-11-28T10:05:00+08:00', recordedBy: 'P-rep1', channel: '企微', text: '首次沟通' }],
    },
    {
      id: 'L-2', name: '客户B', owner: people[0], enteredAt: '2026-11-30T11:00:00+08:00',
      wecom: { externalUserId: 'wm_2', memberId: 'rep1' },
      events: [],
    },
    {
      id: 'L-3', name: '客户C', owner: people[1], enteredAt: '2026-12-01T14:30:00+08:00',
      wecom: { externalUserId: 'wm_3', memberId: 'rep2' },
      events: [],
    },
  ];
  // Simulate an unconfirmed pending communication review on 2026-11-28 for L-1
  const messagesByLead = new Map([
    ['L-1', [
      { id: 'm1', direction: 'out', text: '您好，方便聊下课程吗？', at: '2026-11-28T09:20:00+08:00' },
      { id: 'm2', direction: 'in', text: '可以，我想了解下价格和开班时间', at: '2026-11-28T09:25:00+08:00' },
    ]],
  ]);

  const nowMs = Date.parse('2026-12-03T13:00:00+08:00');
  const daily = createSalesDaily({
    loadLeads: () => leads,
    peopleFor: () => people,
    readMessages: lead => messagesByLead.get(lead.id) || [],
    dailyUpload,
    notifyDaily: async () => { notifyCalls++; return { status: 'sent' }; },
    now: () => nowMs,
    canUpload: () => true,
  });

  const call = (method, query, body, actor) => daily(new Request('http://127.0.0.1:3093/api/sales/daily' + query, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  }), actor);

  return { daily, call, feishuRows, getNotifyCalls: () => notifyCalls, people };
}

test('admin daily backfill auto-detects earliest lead date, uploads day-by-day including pending items, skips locked & synced rows, and denies sales_rep', async t => {
  const h = makeDailyHarness(t);
  const boss = actorContext('P-boss', ['boss']);
  const rep = actorContext('P-rep1', ['sales_rep']);

  // Non-boss denied
  const deniedGet = await h.call('GET', '?view=backfill-preview', undefined, rep);
  assert.equal(deniedGet.status, 403);
  const deniedPost = await h.call('POST', '', { action: 'daily-backfill' }, rep);
  assert.equal(deniedPost.status, 403);

  // Preview starts from earliest customer entry date 2026-11-28
  const previewRes = await h.call('GET', '?view=backfill-preview', undefined, boss);
  assert.equal(previewRes.status, 200);
  const preview = await previewRes.json();
  assert.equal(preview.configured, true);
  assert.equal(preview.earliestDate, '2026-11-28');
  assert.equal(preview.from, '2026-11-28');
  assert.equal(preview.to, '2026-12-03');
  assert.deepEqual(preview.activeDates, ['2026-11-28', '2026-11-30', '2026-12-01']);
  assert.equal(preview.toUpload, 3);
  assert.equal(preview.alreadySynced, 0);

  // Sales rep manually finalizes 2026-11-30 (locked!)
  const finRes = await h.call('POST', '', { action: 'daily-finalize', date: '2026-11-30' }, rep);
  assert.equal(finRes.status, 200);
  assert.equal(h.feishuRows.size, 1);

  // Chunked backfill with maxUploads: 1 advances cleanly across days
  const firstBatch = await (await h.call('POST', '', { action: 'daily-backfill', maxUploads: 1, pacingMs: 0 }, boss)).json();
  assert.equal(firstBatch.ok, true);
  assert.equal(firstBatch.uploaded, 1);
  assert.equal(firstBatch.skippedLocked, 1);
  assert.equal(firstBatch.done, false);
  assert.equal(firstBatch.nextDate, '2026-12-01');
  assert.equal(firstBatch.details[0].date, '2026-11-28');
  assert.equal(firstBatch.details[0].personId, 'P-rep1');

  const secondBatch = await (await h.call('POST', '', {
    action: 'daily-backfill', cursorDate: firstBatch.nextDate, maxUploads: 10, pacingMs: 0,
  }, boss)).json();
  assert.equal(secondBatch.ok, true);
  assert.equal(secondBatch.done, true);
  assert.equal(secondBatch.uploaded, 1);
  assert.equal(secondBatch.skippedLocked, 0);
  assert.equal(secondBatch.details[0].date, '2026-12-01');
  assert.equal(secondBatch.details[0].personId, 'P-rep2');

  // Verify Feishu rows: 3 unique rows total (11-28 pending included, 11-30 locked preserved, 12-01 uploaded)
  assert.equal(h.feishuRows.size, 3);
  const keys = [...h.feishuRows.values()].map(row => row.同步键).sort();
  assert.deepEqual(keys, ['2026-11-28|P-rep1', '2026-11-30|P-rep1', '2026-12-01|P-rep2']);

  // Group notification was NOT spammed by backfill (only the 1 manual finalize notified)
  assert.equal(h.getNotifyCalls(), 1);

  // Re-running backfill is 100% idempotent (0 uploaded, 2 skippedSynced, 1 skippedLocked)
  const rerun = await (await h.call('POST', '', { action: 'daily-backfill', pacingMs: 0 }, boss)).json();
  assert.equal(rerun.uploaded, 0);
  assert.equal(rerun.skippedSynced, 2);
  assert.equal(rerun.skippedLocked, 1);
  assert.equal(rerun.done, true);
});
