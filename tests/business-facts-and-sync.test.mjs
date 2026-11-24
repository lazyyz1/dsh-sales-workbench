import { workbenchFor } from '../sales-inbox/store/index.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { businessDate } from '../sales-inbox/sales-daily.mjs';
import { createCommunicationReviews, communicationStatus, communicationSourcesByDate } from '../sales-inbox/communication-review.mjs';
import { createAppointmentReviews } from '../sales-inbox/appointment-review.mjs';
import { createDiagnosisReviews } from '../sales-inbox/diagnosis-review.mjs';
import { makePersonnelPreview } from '../sales-inbox/personnel-preview.mjs';
import { createVersionedUpload } from '../sales-inbox/versioned-upload.mjs';

const day = '2026-11-18';
const person = { id: 'sales-fixture', name: '员工' };
const lead = { id: 'lead-fixture', name: '客户', owner: person, wecom: { local: true }, queueOverride: 'closed' };
const at = day + 'T09:30:00+08:00';

test('confirmed communication survives reordering and only flags a change to its cited record', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-facts-'));
  let messages = [{ id: 'proof-1', from: '客户', text: '请帮我梳理销售流程', at }];
  const readMessages = () => messages;
  const facts = createCommunicationReviews({ file: join(dir,'review.json'), dateFor: businessDate, readMessages,
    generate: async ({ messages }) => ({ result: { status: 'effective', evidence: [messages.at(-1).ref], reason: '有具体需求' } }),
  });
  const read = () => communicationStatus(lead,day,communicationSourcesByDate(lead,businessDate,readMessages).get(day),facts.load());
  await facts.suggest(lead, day);
  facts.confirm(lead, day, person.id, { version: read().version, decision: 'effective' });
  const first = read().confirmation;
  messages = [{ id: 'old', from: '客户', text: '你好', at: '2026-11-17T09:00:00+08:00' }, ...messages].reverse();
  assert.equal(read().confirmation.eventId, first.eventId);
  assert.equal(read().stale,false);
  messages = messages.map(item => item.id === 'proof-1' ? { ...item, text: '这周先不做了' } : item);
  assert.equal(read().confirmation.decision, 'effective');
  assert.equal(read().stale,true);
  assert.equal(read().confirmation.evidence[0].text,'请帮我梳理销售流程');
  facts.confirm(lead, day, person.id, { operation: 'revoke',eventId:first.eventId,reason:'客户取消' });
  facts.confirm(lead, day, person.id, { operation: 'revoke',eventId:first.eventId,reason:'客户取消' });
  assert.equal(read().confirmation,null);
  assert.equal(read().factHistory.length,2);
});

test('manual facts and legacy confirmation work without a model or current chat', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-facts-manual-'));
  const reviewFile = join(dir,'communication-reviews.json');
  const old = { version:'old', by:person.id,byName:person.name,at,decision:'effective' };
  writeFileSync(reviewFile, JSON.stringify({ [day+'|'+lead.id]: {confirmation:old} }));
  const options = { dateFor:businessDate,readMessages:()=>[] };
  const review = createCommunicationReviews({ ...options,file:reviewFile });
  const appointment = createAppointmentReviews({ ...options,file:join(dir,'appointment.json') });
  const diagnosis = createDiagnosisReviews({ ...options,file:join(dir,'diagnosis.json') });
  assert.equal(communicationStatus(lead,day,[],review.load()).confirmation.legacy,true);
  const report = () => makePersonnelPreview([lead],[person],{ date:day,today:'2026-11-23',...options,
    reviewRecords:review.load(),appointmentRecords:appointment.load(),diagnosisRecords:diagnosis.load() });
  const manual = { manual:true,occurredAt:at,reason:'客户在电话沟通时明确确认' };
  review.confirm(lead,day,person.id,{ ...manual, decision:'effective' });
  const revised = communicationStatus(lead,day,[],review.load()).confirmation;
  review.confirm(lead,day,person.id,{ ...manual, decision:'effective' });
  assert.equal(communicationStatus(lead,day,[],review.load()).confirmation.revision,revised.revision);
  assert.equal(workbenchFor(dir).doc('before-business-events').get('communication-reviews.json')[day+'|'+lead.id].confirmation.by,person.id);
  appointment.confirm(lead,day,person.id,{ ...manual, scheduledAt:'2026-11-20T10:00' });
  appointment.confirm(lead,day,person.id,{ ...manual, scheduledAt:'2026-11-21T10:00' });
  diagnosis.confirm(lead,day,person.id,manual);
  assert.equal(report().appointments[0].confirmation.scheduledAt,'2026-11-21T10:00');
  assert.equal(report().totals.communicationConfirmed,1);
  assert.equal(report().totals.appointmentConfirmed,1);
  assert.equal(report().totals.diagnosisConfirmed,1);
  assert.equal(report().rows[0].unknownAddedDates,true);
  assert.throws(() => diagnosis.confirm(lead,day,person.id,{ ...manual,occurredAt:'2026-11-17T09:30' }), /统计日/);
});

test('versioned upload safely recovers a lost create response and separates target versions', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'dsh-sync-versions-'));
  const file = join(folder,'sync.json');
  let rows = new Map();
  let sendCount = 0;
  let failure = 'not-sent';
  const connect = target => createVersionedUpload({
    file,target,url:'https://example.test/base?table='+target,ErrorType:class extends Error {constructor(status,message){super(message);this.status=status;}},
    lookup: async key => rows.get(target+key),
    matches: (row, fields) => row.fields.count === fields.count,
    async send(id,fields) {
      sendCount++;
      if(failure==='not-sent') { failure='lost';throw Object.assign(new Error(),{definitelyNotSent:true}); }
      rows.set(target+fields.key,{ id:id||'recOriginal',fields });
      if(failure==='lost') {failure='none';throw new Error('connection lost');}
    },
  });
  let sync = connect('daily-a');
  const f={key:'employee-date',count:0};
  await assert.rejects(sync.upload(f.key,f),/安全重试/);
  assert.equal(sync.state(f.key,f).syncState,'retryable');
  await assert.rejects(sync.upload(f.key,f),/待核对/);
  sync=connect('daily-a');
  assert.equal((await sync.upload(f.key,f)).recordId,'recOriginal');
  assert.equal(sendCount,2);
  const revised={...f,count:2};
  assert.equal(sync.state(f.key,revised).syncState,'updated');
  assert.equal((await sync.upload(f.key,revised)).recordId,'recOriginal');
  assert.equal(sync.state(f.key,revised).syncState,'synced');
  assert.equal(connect('daily-b').state(f.key,revised).syncState,'not-uploaded');
  failure='lost';
  await assert.rejects(sync.upload('uncertain',{key:'uncertain',count:1}),/待核对/);
  rows.delete('daily-auncertain');
  await assert.rejects(sync.upload('uncertain',{key:'uncertain',count:1}),/不能确定/);
  const expected=sendCount;
  await sync.upload(f.key,revised);
  assert.equal(sendCount,expected);
});
