import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { communicationSourcesByDate, communicationStatus, createCommunicationReviews } from '../sales-inbox/communication-review.mjs';
import { appointmentStatus } from '../sales-inbox/appointment-review.mjs';
import { diagnosisStatus } from '../sales-inbox/diagnosis-review.mjs';
import { createLeadServices } from '../sales-inbox/core/leads.mjs';
import { makePersonnelPreview } from '../sales-inbox/personnel-preview.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { businessDate } from '../sales-inbox/sales-daily.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

test('客户转交后原日有效沟通、预约和诊断仍归原销售，证据变化时失效，人工改判优先', t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-handoff-review-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const storage = initializeWorkbench(folder);
  const source = { id: 'P-first', name: '原销售' };
  const recipient = { id: 'P-next', name: '接手销售' };
  const date = '2026-12-02';
  const at = '2026-12-02T10:00:00+08:00';
  const id = weComCustomerId('wwFixture', 'customer');
  const key = date + '|' + id;
  const lead = { id, name: '客户', owner: source, enteredAt: at, events: [],
    profile: { chats: [{ id: 'm1', from: '客户', at, text: '诊断已完成，卡点是获客，明天上午十点电话讨论。' }] } };
  storage.insertCustomer(lead);
  const days = communicationSourcesByDate(lead, businessDate);
  const messages = days.get(date);
  const review = { version: communicationStatus(lead, date, messages).version, status: 'effective', evidence: messages };
  const appointment = { version: appointmentStatus(lead, date, days).version, status: 'ready', evidence: messages, acceptedAt: at };
  const diagnosis = { version: diagnosisStatus(lead, date, messages).version, status: 'completed', evidence: messages };
  const reviews = storage.doc('communication-reviews');
  reviews.set(key, { suggestion: review });
  function preview(customer, people = [source, recipient], canReadLead) {
    return makePersonnelPreview([customer], people, { date, today: date, dateFor: businessDate, canReadLead,
      reviewRecords: { [key]: reviews.get(key) }, appointmentRecords: { [key]: { suggestion: appointment } },
      diagnosisRecords: { [key]: { suggestion: diagnosis } } });
  }
  const counts = customer => preview(customer).rows.map(row => [row.communicationConfirmed, row.appointmentConfirmed, row.diagnosisConfirmed]);
  assert.deepEqual(counts(lead), [[1, 1, 1], [0, 0, 0]]);
  const accounts = { requireAdmin: session => assert.equal(session.person.id, 'P-boss'),
    directory: { get: () => ({ ...recipient, status: 'active', wecom_user_id: 'next' }) } };
  const services = createLeadServices({ storage, accounts, localWeCom: { claimEvents: () => [] },
    now: () => Date.parse('2026-12-03T10:00:00+08:00') });
  services.transferCustomer({ person: { id: 'P-boss', name: '管理员' } }, { action: 'transfer', customerId: id, id: recipient.id });
  const transferred = storage.getCustomer(id).body;
  assert.deepEqual(counts(transferred), [[1, 1, 1], [0, 0, 0]]);
  const historical = preview(transferred, [source], () => false);
  assert.equal(historical.rows[0].aiRecognized, 3);
  assert.ok(historical.availableDates.includes(date));
  assert.deepEqual([historical.reviews, historical.appointments, historical.diagnoses], [[], [], []]);
  const edited = structuredClone(transferred);
  edited.profile.chats[0].text += '另外一件事。';
  assert.deepEqual(counts(edited), [[0, 0, 0], [0, 0, 0]]);
  assert.deepEqual(counts({ ...transferred, events: [], initialOwnerId: undefined }), [[0, 0, 0], [0, 0, 0]]);
  const service = createCommunicationReviews({ file: join(folder, 'communication-reviews.json'), dateFor: businessDate });
  const { version } = communicationStatus(transferred, date, messages, { [key]: reviews.get(key) });
  assert.notEqual(version, review.version);
  assert.throws(() => service.confirm(transferred, date, source.id, { version, decision: 'none' }), { status: 403 });
  assert.throws(() => service.confirm(transferred, date, recipient.id, { version: review.version, decision: 'none' }), { status: 409 });
  service.confirm(transferred, date, recipient.id, { version, decision: 'none' });
  assert.deepEqual(counts(transferred), [[0, 1, 1], [0, 0, 0]]);
});
