import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { syntheticArchive, fixtureAt, fixtureOwn, fixtureSource } from './archive-fixture.mjs';
import { latestArchiveSources } from '../sales-inbox/setup/employee-harness/archive-onboarding.mjs';
import { readLocalCustomerChat } from '../sales-inbox/setup/employee-harness/chat-sync.mjs';
import { conversationFields } from '../sales-inbox/setup/employee-harness/local-onboarding.mjs';
import { createLocalWeComChats, openLocalWeComDatabase } from '../sales-inbox/local-wecom-chats.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import { salesCustomerCard } from '../sales-inbox/sales-daily.mjs';

const corpId = 'wwFixture';
const actor = { tenant: 'fixture', employee: 'staff', owner: 'sales' };
const lead = { id: weComCustomerId(corpId, 'customer'), name: '测试客户', owner: { id: actor.owner },
  wecom: { corpId, externalId: 'customer', remark_mobiles: ['13800138000'], createtime: Date.parse(fixtureAt) / 1000 }, events: [] };
const read = archive => latestArchiveSources(archive.archiveHome, [], 'installation', { expectedSource: fixtureSource })[0];
const request = body => new Request('https://fixture.test', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body) });

test('formats defensive link payload, body fallback and empty fallback in both employee readers', t => {
  const archive = syntheticArchive(t);
  archive.message('a', { type: 'link', body: '不会覆盖标题', payload: JSON.stringify({ link: { title: '介绍', url: 'https://fixture.test/info' } }) });
  archive.message('b', { type: 'link', body: '原始链接描述', payload: '{malformed' });
  archive.message('c', { type: 'link', body: null, payload: '{"url":"javascript:alert(1)","title":12}' });
  archive.collected('read');
  const expected = ['[链接] 介绍 https://fixture.test/info', '[链接] 原始链接描述', '[链接]'];
  assert.deepEqual(read(archive).conversations[0].messages.map(row => row.text), expected);
  const manual = readLocalCustomerChat({ archiveHome: archive.archiveHome, name: '测试客户' });
  assert.deepEqual(manual.messages.map(row => [row.kind, row.text]), expected.map(text => ['link', text]));
});

test('system addition provides time without uploading system messages and unsupported keeps the original raw type', async t => {
  const archive = syntheticArchive(t);
  archive.message('added', { type: 'system', body: '已添加你为联系人', raw: 38 });
  archive.message('notice', { type: 'system', body: '其他通知', raw: 1002 });
  archive.message('unknown', { type: 'unsupported', at: '2026-11-29T02:00:00.000Z', body: '不可上传的原始字段', raw: 573 });
  archive.collected('read');
  const source = latestArchiveSources(archive.archiveHome, [], 'installation', { expectedSource: fixtureSource,
    externalIds: new Set(['customer']) })[0];
  const [chat] = source.conversations;
  assert.equal(chat.addedAt, fixtureAt);
  assert.equal(chat.firstAt, '2026-11-29T02:00:00.000Z');
  assert.deepEqual(chat.messages.map(row => [row.kind, row.raw_type, row.text]), [['placeholder', 573, '[非文本消息]']]);
  const service = createLocalWeComChats(archive.folder);
  const onboard = body => service.onboard(request(body), actor, () => [lead]);
  await onboard({ action: 'confirm', source: source.key });
  const fields = { ...conversationFields(source, chat), name: lead.name };
  const { admission } = await (await onboard({ action: 'identify', ...fields, metadata: { mobile: '13800138000' } })).json();
  const reply = await onboard({ action: 'batch', ...fields, admission, kind: 'external',
    batch: 'a'.repeat(64), messages: chat.messages });
  assert.equal((await reply.json()).customerId, lead.id);
  assert.equal(service.summary(lead, true).messages[0].raw_type, 573);
});

test('upgrades an old SQLite schema, validates kinds and preserves revisions and first outgoing communication', async t => {
  const archive = syntheticArchive(t);
  const file = join(archive.folder, 'employee-wecom-chats.sqlite');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE local_chat_messages (owner TEXT, lead TEXT, id TEXT, sent_at TEXT, direction TEXT, body TEXT,
    PRIMARY KEY (owner, lead, id));`);
  old.prepare('INSERT INTO local_chat_messages VALUES (?, ?, ?, ?, ?, ?)').run(actor.owner, lead.id,
    'f'.repeat(64), fixtureAt, 'incoming', '历史正文');
  old.close();
  const local = createLocalWeComChats(archive.folder);
  assert.equal(local.summary(lead, true).messages[0].type, 'text');
  for (let index = 0; index < 2; index++) {
    const upgraded = openLocalWeComDatabase(file);
    assert.deepEqual(upgraded.prepare("SELECT kind, raw_type FROM local_chat_messages").get(), Object.assign(Object.create(null),
      { kind: 'text', raw_type: null }));
    upgraded.close();
  }
  archive.message('out', { from: fixtureOwn, direction: 'outgoing', type: 'unsupported', body: null, raw: 2101 });
  archive.message('in', { at: '2026-11-24T02:01:00.000Z', type: 'unsupported', body: null, raw: 1011 });
  archive.message('link', { at: '2026-11-24T02:02:00.000Z', type: 'link', payload: '{"url":"https://fixture.test/13800138001"}' });
  archive.collected('read');
  const source = read(archive);
  const [chat] = source.conversations;
  const receive = messages => local.receive(request({ source: chat.legacy, leadId: lead.id, messages }), actor.owner, () => [lead]);
  assert.equal((await receive([{ ...chat.messages[0], kind: 'system' }])).status, 400);
  assert.equal((await receive([{ ...chat.messages[0], raw_type: '2101' }])).status, 400);
  assert.equal((await receive(chat.messages)).status, 200);
  assert.equal((await receive([{ ...chat.messages[0], raw_type: 1988 }])).status, 200);
  assert.equal(local.summary(lead, true).messages.find(row => row.direction === 'outgoing').raw_type, 1988);
  let prompt;
  const workspace = createChatWorkspace({ folder: archive.folder, archivePath: archive.file, loadLeads: () => [lead], localWeCom: local,
    generate(input) { prompt = input; return { summary: '合成分析' }; } });
  const facts = workspace.customerFacts(lead);
  assert.deepEqual([facts.incomingCount, facts.outgoingCount, facts.firstOutgoingAt], [3, 1, fixtureAt]);
  assert.notEqual(salesCustomerCard(lead, facts, actor.owner).queueStatus, 'first');
  const result = await workspace(request({ action: 'reply', leadId: lead.id }), actor.owner);
  assert.equal(result.status, 200);
  const view = await result.json();
  assert.ok(view.active.messages.some(row => row.kind === 'placeholder' && row.text === '[非文本消息]'));
  assert.ok(prompt.messages.some(row => row.text === '[销售发送了一条非文本消息]'));
  assert.ok(prompt.messages.some(row => row.text === '[客户发送了一条非文本消息]'));
  assert.ok(prompt.messages.some(row => row.kind === 'link' && row.text.includes('[号码已隐藏]')));
  assert.match(readFileSync(new URL('../sales-inbox/workspace.js', import.meta.url), 'utf8'), /msg\.kind === 'placeholder'.+message-placeholder/);
  assert.match(readFileSync(new URL('../sales-inbox/workspace.css', import.meta.url), 'utf8'), /message-placeholder[^}]+var\(--muted\)/);
});
