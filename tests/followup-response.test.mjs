import assert from 'node:assert/strict';
import test from 'node:test';
import { createFollowupResponse, followupResponseTiming } from '../sales-inbox/followup-response.mjs';

const iso = clock => new Date('2026-11-' + clock + ':00+08:00').toISOString();
const message = (id, clock, direction, extra = {}) => ({ id, at: iso(clock), direction, text: '测试消息正文', ...extra });
const owner = { id: 'P-sales', name: '测试销售' };
const notice = { enabledAt: iso('24T09:00'), deliveryEnabledAt: iso('24T09:30'), workHours: '09:00-18:00' };

function fixture({ rows = [], first = 'replied', status = 'following', events = [], fresh = false } = {}) {
  let lead = { id: 'WECOM-fixture', owner, wecom: { externalId: 'fixture' }, enteredAt: iso('24T09:00'), events };
  let now = Date.parse(iso('25T09:20'));
  const followup = createFollowupResponse({ readConfig: () => ({ notify: notice }), now: () => now,
    readMessages: () => rows, collectionEmployees: () => fresh ? [{ ownerId: owner.id, lastSuccessAt: now }] : [],
    firstResponse: { snapshot: () => new Map([[lead.id, { state: first }]]) }, followStatusOf: () => ({ queueStatus: status }),
    getLead: () => lead, updateLead: (_id, update) => (lead = update(lead)), transaction: work => work() });
  return { followup, get lead() { return lead; }, at: clock => { now = Date.parse(iso(clock)); },
    snapshot: () => followup.snapshot([lead]).get(lead.id) };
}

test('follow-up timing shares working hours and validates two strictly increasing integer stages', () => {
  assert.deepEqual(followupResponseTiming(notice), { hours: '09:00-18:00', deliveryEnabledAt: Date.parse(notice.deliveryEnabledAt), stages: [30, 60] });
  assert.deepEqual(followupResponseTiming({ ...notice, followupStages: [1, 480] }).stages, [1, 480]);
  for (const stages of [[30, 30], [0, 30], [1, 481], [1.5, 8]]) {
    assert.deepEqual(followupResponseTiming({ ...notice, followupStages: stages }).stages, [30, 60]);
  }
});

test('continuous customer messages use the first arrival and carry only working minutes overnight', () => {
  const rows = [message('old', '24T09:20', 'incoming'), message('system', '24T17:20', 'incoming', { raw_type: 10000 }),
    message('placeholder', '24T17:40', 'incoming', { type: 'placeholder' }),
    message('first', '24T17:50', 'incoming'), message('next', '24T17:55', 'incoming'),
    message('auto', '24T17:59', 'outgoing', { autoWelcome: true }), message('welcome', '25T09:10', 'outgoing', { raw_type: 10000 })];
  const app = fixture({ rows });
  app.at('24T22:00');
  assert.equal(app.snapshot().working, false);
  assert.equal(app.snapshot().elapsedWorkingMinutes, 10);
  app.at('25T09:20');
  assert.deepEqual(app.snapshot(), { state: 'waiting', roundId: 'first', since: iso('24T17:50'), elapsedWorkingMinutes: 30,
    working: true, collectionUncertain: true, snippet: '客户发来企微消息' });
  rows.push(message('human', '25T09:22', 'outgoing'));
  app.at('25T09:23');
  assert.deepEqual(app.snapshot(), { state: 'replied', roundId: 'first', since: iso('24T17:50'),
    repliedAt: iso('25T09:22'), source: 'chat', workingMinutes: 32 });
  rows.push(message('round-two', '25T09:25', 'incoming'));
  app.at('25T09:30');
  assert.equal(app.snapshot().roundId, 'round-two');
  assert.equal(app.snapshot().elapsedWorkingMinutes, 5);
  assert.equal(app.followup.responseForRound(app.lead, owner.id, 'first', iso('24T17:50')).workingMinutes, 32);
});

test('follow-up excludes waiting first response, closed cases and messages from a prior owner period', () => {
  const rows = [message('one', '24T10:00', 'incoming')];
  assert.equal(fixture({ rows, first: 'waiting' }).snapshot(), undefined);
  assert.equal(fixture({ rows, status: 'closed' }).snapshot(), undefined);
  assert.equal(fixture({ rows, events: [{ type: 'handoff', at: iso('24T11:00'), fromOwner: { id: 'P-previous' } }] }).snapshot(), undefined);
});

test('manual resolution is owner scoped, idempotent, and leaves later incoming messages in a new round', () => {
  const rows = [message('one', '25T09:01', 'incoming')];
  const app = fixture({ rows, fresh: true });
  assert.equal(app.snapshot().collectionUncertain, undefined);
  assert.throws(() => app.followup.confirm(app.lead.id, 'P-other', 'one'), { status: 404 });
  assert.throws(() => app.followup.confirm(app.lead.id, owner.id, 'old'), { status: 409 });
  for (let i = 0; i < 2; i++) assert.equal(app.followup.confirm(app.lead.id, owner.id, 'one').source, 'manual');
  assert.equal(app.lead.events.length, 1);
  rows.push(message('two', '25T09:25', 'incoming'));
  app.at('25T09:30');
  assert.equal(app.snapshot().roundId, 'two');
  assert.equal(app.snapshot().state, 'waiting');
});
