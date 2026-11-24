import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeDailyReport } from '../sales-inbox/sales-daily.mjs';

const date = '2026-11-23';
const time = clock => date + 'T' + clock + ':00+08:00';
const sales = { id: 'sales', name: '销售甲' };
const other = { id: 'other', name: '销售乙' };
const outgoing = (kind, at = time('09:00')) => ({ direction: 'outgoing', kind, text: '合成消息', at });
const follow = (channel, fields = {}) => ({ type: 'follow', employeeId: sales.id, actor: sales.name, channel, at: time('10:00'), ...fields });

test('daily follow-up unions outgoing chat and manual records while keeping source and phone counts', () => {
  const leads = [
    { id: 'both', events: [follow('电话'), follow('电话')], messages: [outgoing('text'), outgoing('link')] },
    { id: 'placeholder', messages: [outgoing('placeholder')] },
    { id: 'manual', events: [follow('其他')] },
    { id: 'incoming', messages: [{ ...outgoing('text'), direction: 'incoming' }],
      events: [follow('电话', { revokedAt: time('10:30') }), follow('电话', { actor: '企微归档' })] },
    { id: 'next-day', messages: [outgoing('link', '2026-11-23T16:00:00.000Z')] },
  ].map(lead => ({ ...lead, owner: sales }));
  const report = makeDailyReport(leads, [sales], time('20:30'), lead => lead.messages);
  const [row] = report.rows;
  assert.deepEqual([row.followed, row.chatFollowed, row.manualFollowed, row.followEvents, row.phoneCustomers], [3, 2, 2, 3, 1]);
  assert.deepEqual(report.total, { followed: 3, chatFollowed: 2, manualFollowed: 2, followEvents: 3, pending: 0 });
  assert.equal(row.automaticallyCounted, 2);
});

test('daily chat gives each actual sender credit across a handoff and deduplicates the team total', () => {
  const lead = { id: 'handoff', owner: other, events: [{ type: 'handoff', fromOwner: sales, at: time('10:00') }],
    profile: { chats: [
      { from: '我', at: time('09:00'), text: '转交前' }, { from: '我', at: time('11:00'), text: '转交后' },
      { ...outgoing('text', time('12:00')), senderOwnerId: 'unrelated' },
    ] } };
  const result = makeDailyReport([lead], [sales, other], time('20:30'));
  assert.deepEqual(result.rows.map(row => row.chatFollowed), [1, 1]);
  assert.equal(result.total.followed, 1);
});
