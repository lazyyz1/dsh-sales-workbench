import { fixtureMessages, seedHistoricalChats } from './fixtures/historical-chats.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { syntheticArchive, fixtureAt, fixtureOwn, fixtureSource } from './archive-fixture.mjs';
import { createLocalWeComChats, openLocalWeComDatabase } from '../sales-inbox/local-wecom-chats.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import { salesCustomerCard } from '../sales-inbox/sales-daily.mjs';

const corpId = 'wwFixture';
const actor = { tenant: 'fixture', employee: 'staff', owner: 'sales' };
const lead = { id: weComCustomerId(corpId, 'customer'), name: '测试客户', owner: { id: actor.owner },
  wecom: { corpId, externalId: 'customer', remark_mobiles: ['13800138000'], createtime: Date.parse(fixtureAt) / 1000 }, events: [] };
const request = body => new Request('https://fixture.test', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body) });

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
  const db = openLocalWeComDatabase(file);
  const insert = db.prepare('INSERT INTO local_chat_messages(owner,lead,id,sent_at,direction,body,kind,raw_type) VALUES(?,?,?,?,?,?,?,?)');
  insert.run(actor.owner, lead.id, 'out', fixtureAt, 'outgoing', '[非文本消息]', 'placeholder', 1988);
  insert.run(actor.owner, lead.id, 'in', '2026-11-24T02:01:00.000Z', 'incoming', '[非文本消息]', 'placeholder', 1011);
  insert.run(actor.owner, lead.id, 'link', '2026-11-24T02:02:00.000Z', 'incoming', 'https://fixture.test/13800138001', 'link', null);
  db.close();
  seedHistoricalChats(archive.folder, lead, local.summary(lead, true).messages);
  let prompt;
  const workspace = createChatWorkspace({ folder: archive.folder, loadLeads: () => [lead], evidenceMessages: fixtureMessages(archive.folder),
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
  const v2Records = readFileSync(new URL('../sales-inbox/client-src/v2-records.js', import.meta.url), 'utf8');
  assert.match(v2Records, /image:\s*'\[图片\]'/);
  assert.match(v2Records, /evidenceText\s*=.*evidenceTypes\[message\?\.msgType\]\s*\|\|\s*'\[消息\]'/);
});
