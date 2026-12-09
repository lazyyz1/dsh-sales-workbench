import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { matchConversation } from '../sales-inbox/conversation-matcher.mjs';
import { createLocalWeComChats } from '../sales-inbox/local-wecom-chats.mjs';
import { applyWeComLifecycle, weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { weComOwnerId } from '../sales-inbox/sales-wecom-login.mjs';

const corpId = 'wwFixture';
const owner = weComOwnerId(corpId, 'sales-a');
const other = weComOwnerId(corpId, 'sales-b');
const at = '2026-11-24T09:00:00+08:00';
const lead = (externalId, name, clues = {}, ownerId = owner) => ({
  id: weComCustomerId(corpId, externalId), name, owner: { id: ownerId }, events: [],
  wecom: { corpId, externalId, ...clues },
});
const number = '13800138001';
const a = lead('a', '李甲', { remark: '李 明', remark_mobiles: [number], corpName: '明远公司',
  createtime: Date.parse(at) / 1000 });
const match = (chat, leads, options) => matchConversation(chat, leads, { ownerId: owner, ...options });

test('matches a normalized mobile only when exactly one owner-scoped customer has it', () => {
  const chat = { name: '其他显示名', metadata: { mobile: '＋８６ １３８-００１３８００１' } };
  assert.equal(match(chat, [a]).method, 'mobile');
  for (const mobile of ['8613800138001', '0086 13800138001', '13800138001']) {
    assert.equal(match({ metadata: { mobile } }, [a]).method, 'mobile');
  }
  for (const name of ['李明@明远公司', '李明（明远公司）']) {
    assert.equal(match({ name, metadata: { organization: '明远公司' } }, [a]).method, 'name+org');
  }
  const duplicate = lead('b', '乙', { remark_mobiles: [number] });
  const result = match(chat, [duplicate, a]);
  assert.equal(result.decision, 'suggest');
  assert.equal(result.suggestions.length, 2);
  assert.deepEqual(result.suggestions[0].reasons, ['手机号一致']);
  assert.equal(match(chat, [lead('c', '其他', { remark_mobiles: [number] }, other)]).decision, 'none');
});

test('binds one exact normalized name with the same organization and keeps broad time matches as suggestions', () => {
  assert.equal(match({ name: '李明－明远公司', firstAt: '2026-11-26T09:00:00+08:00' }, [a]).decision, 'suggest');
  assert.equal(match({ name: '李明', firstAt: '2026-11-26T09:00:00.001+08:00' }, [a]).decision, 'suggest');
  assert.equal(match({ name: '本机名称', metadata: { english_name: '李 明', organization: '明远 公司' } }, [a]).method, 'name+org');
  assert.equal(match({ name: '李明', firstAt: '2025-11-01T00:00:00Z', addedAt: at }, [a]).decision, 'suggest');
});

test('suggests unique uncorroborated names and ranks at most three ambiguous matches with Chinese reasons', () => {
  assert.equal(match({ name: '李明' }, [a]).decision, 'suggest');
  const b = lead('b', '李明');
  const result = match({ name: '李明', firstAt: '2026-11-24T12:00:00+08:00' },
    [b, a, lead('c', '李明线上'), lead('d', '李明家人')]);
  assert.equal(result.decision, 'suggest');
  assert.deepEqual(result.suggestions.slice(0, 2).map(row => row.leadId), [a.id, b.id]);
  assert.deepEqual(result.suggestions[0].reasons, ['备注名一致', '添加时间相差 3 小时']);
  assert.equal(result.suggestions.length, 3);
  assert.ok(result.suggestions.every((row, index, all) => index === 0 || row.score <= all[index - 1].score));
});

test('suggests substring similarity even with corroboration and drops bound and foreign-owner candidates', () => {
  const chat = { name: '李明老师', firstAt: at, metadata: { organization: '明远公司' } };
  assert.equal(match(chat, [a]).decision, 'suggest');
  assert.equal(match(chat, [a], { boundLeadIds: new Set([a.id]) }).decision, 'none');
  assert.equal(match(chat, [{ ...a, owner: { id: other } }]).decision, 'none');
});
