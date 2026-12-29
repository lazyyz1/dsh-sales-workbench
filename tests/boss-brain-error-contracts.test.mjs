import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { ensureSchema } from '../sales-inbox/store/schema.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

test('W1 封波契约 · docs/boss-brain-api.md 全部错误码均在老板端 shell.js 有中文提示', () => {
  const doc = readFileSync(new URL('../docs/boss-brain-api.md', import.meta.url), 'utf8');
  const shell = readFileSync(new URL('../boss-board/client-src/shell.js', import.meta.url), 'utf8');
  const ignore = new Set(['GET', 'POST', 'PATCH', 'DELETE', 'ALL', 'TEAM', 'HTTPS', 'JSON', 'WAV', 'PCM', 'AI', 'MD', 'API_CONTRACTS', 'DRAFT_LIMIT_REACHED', 'TOOL_NOT_AVAILABLE', 'INVALID_AT', 'INVALID_DATE']);
  const codes = [...new Set([...doc.matchAll(/`([A-Z][A-Z0-9_]{3,})`/g)]
    .map(m => m[1])
    .filter(code => !code.startsWith('DSH_') && !ignore.has(code) && !/^[A-Z]+_/.test(code) === false && code.includes('_')))];
  assert.ok(codes.includes('RATE_LIMITED'));
  assert.ok(codes.includes('DIRECTIVE_DRAFT_BACKLOG_LIMIT'));
  assert.ok(codes.includes('BOSS_BRAIN_RATE_LIMITED'));
  assert.ok(codes.includes('DIRECTIVE_DND_ACK_REQUIRED'));
  for (const code of codes) {
    const match = shell.match(new RegExp(`\\b${code}:\\s*'([^']+)'`));
    assert.ok(match && /[\u4e00-\u9fff]/.test(match[1]), `Missing Chinese hint in boss-board/client-src/shell.js for ${code}`);
  }
});

test('W1 封波数据库 · 空库初始化与旧库升级幂等创建三张 Wave 1 新表且保留历史数据', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  ensureSchema(db);
  const tableNames = () => new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  for (const name of ['manual_table_deletions', 'boss_daily_brief_deliveries', 'directive_draft_rate_events']) {
    assert.ok(tableNames().has(name), `Fresh DB missing table ${name}`);
  }
  // Simulate an older DB pre-Wave 1: drop the 3 new tables, seed an existing document, then upgrade.
  db.exec(`
    DROP TABLE manual_table_deletions;
    DROP TABLE boss_daily_brief_deliveries;
    DROP TABLE directive_draft_rate_events;
    INSERT INTO documents(namespace, key, body, version, updated_at)
      VALUES('legacy-keep', 'k1', '{"ok":true}', 1, '2026-12-28T00:00:00Z');
  `);
  ensureSchema(db);
  ensureSchema(db);
  for (const name of ['manual_table_deletions', 'boss_daily_brief_deliveries', 'directive_draft_rate_events']) {
    assert.ok(tableNames().has(name), `Upgraded DB missing table ${name}`);
  }
  const kept = db.prepare("SELECT body FROM documents WHERE namespace='legacy-keep' AND key='k1'").get();
  assert.equal(kept?.body, '{"ok":true}');
});

test('W1 封波接线 · 22:05 简报默认关闭、限流环境变量透传 Core、删行补偿已挂载', async t => {
  const env = { DSH_BOSS_BRAIN: '1', DSH_BOSS_DIRECTIVES: '1', DSH_BOSS_DIRECTIVES_DRAFT_RATE_LIMIT: '1' };
  const fOff = fixture(t, { env });
  assert.equal(fOff.core.tickBossDailyBrief, null);
  assert.equal(typeof fOff.core.tickManualTableDeletions, 'function');
  fOff.office.employeeRoles[fOff.boss.id] = { boss: 'boss', sales: 'admin' };
  fOff.office.employeeRoles[fOff.seller.id] = { sales: 'sales' };
  env.DSH_BOSS_BRAIN_EMPLOYEES = env.DSH_BOSS_DIRECTIVES_EMPLOYEES = fOff.boss.id;
  const cookie = fOff.accounts.loginCompanyFeishu({ appId: 'app', tenantKey: 'tenant', name: 'boss',
    userId: 'boss', openId: 'ou_boss' }, { tenantKey: 'tenant' }).headers.get('set-cookie').split(';')[0];
  const draft = key => fOff.core.bossBusinessApi(new Request('https://offline.invalid/api/boss-board/v1/directives/draft', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ idempotencyKey: key, assigneePersonId: fOff.seller.id, actionType: 'internal_check',
      title: '核实', instruction: '内部核查' }),
  }));
  assert.equal((await draft('k-1')).status, 200);
  const limited = await draft('k-2');
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).code, 'RATE_LIMITED');

  const fOn = fixture(t, { env: { DSH_BOSS_DAILY_BRIEF_PUSH: '1', DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES: 'P-boss' } });
  assert.equal(typeof fOn.core.tickBossDailyBrief, 'function');
});
