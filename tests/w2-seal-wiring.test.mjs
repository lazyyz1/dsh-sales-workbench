import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ensureSchema } from '../sales-inbox/store/schema.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

test('W2 封波数据库 · 旧库升级幂等补列、保留网页历史并显式升级离职触发器', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  // Construct a pre-Wave 2 database layout with old 9-col brain_conversations, 11-col brain_requests,
  // old brain_requests_idem index, and old triggers lacking feishu_boss_dm_tasks cleanup.
  ensureSchema(db);
  db.exec(`
    DROP TRIGGER IF EXISTS brain_offboard;
    DROP TRIGGER IF EXISTS brain_person_delete;
    DROP TABLE IF EXISTS feishu_boss_dm_tasks;
    DROP TABLE IF EXISTS brain_budget_charges;
    DROP TABLE IF EXISTS brain_requests;
    DROP TABLE IF EXISTS brain_turns;
    DROP TABLE IF EXISTS brain_conversations;
    CREATE TABLE brain_conversations (
      id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, person_id TEXT NOT NULL,
      sales_epoch INTEGER NOT NULL, auth_version TEXT NOT NULL, title TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE brain_turns (
      id INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL, tenant_key TEXT NOT NULL,
      person_id TEXT NOT NULL, request_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user','assistant')), content TEXT NOT NULL,
      payload_json TEXT CHECK(payload_json IS NULL OR json_valid(payload_json)), created_at INTEGER NOT NULL
    );
    CREATE TABLE brain_requests (
      id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, person_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL, request_key TEXT NOT NULL, input_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed','aborted')),
      lease_token TEXT, lease_until INTEGER,
      response_json TEXT CHECK(response_json IS NULL OR json_valid(response_json)),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX brain_requests_idem ON brain_requests(tenant_key,person_id,request_key);
    CREATE TRIGGER brain_offboard AFTER UPDATE ON people WHEN NEW.status IS NOT 'active'
    BEGIN DELETE FROM brain_conversations WHERE person_id=OLD.id; END;
    INSERT INTO people(id,name,role,feishu_tenant,feishu_app_id,feishu_open_id,status,sales_epoch,created_at,updated_at)
      VALUES('P-boss','老板','admin','tenant','cli_app','ou_boss','active',1,0,0);
    INSERT INTO brain_conversations VALUES('conv-web','tenant','P-boss',1,'v1','旧网页会话',10,10,999999);
    INSERT INTO brain_requests VALUES('req-web','tenant','P-boss','conv-web','k1','h1','succeeded',NULL,NULL,'{}',10,10);
  `);

  // Run full schema upgrade twice to verify idempotency.
  ensureSchema(db);
  ensureSchema(db);

  const webConv = db.prepare('SELECT channel,channel_app_id,channel_chat_id,title FROM brain_conversations WHERE id=?').get('conv-web');
  assert.deepEqual({ ...webConv }, { channel: 'web', channel_app_id: '', channel_chat_id: null, title: '旧网页会话' });
  const webReq = db.prepare('SELECT channel,channel_app_id FROM brain_requests WHERE id=?').get('req-web');
  assert.deepEqual({ ...webReq }, { channel: 'web', channel_app_id: '' });

  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  assert.ok(tables.has('brain_budget_charges'));
  assert.ok(tables.has('feishu_boss_dm_tasks'));

  const idemSql = db.prepare("SELECT sql FROM sqlite_schema WHERE name='brain_requests_idem'").get()?.sql || '';
  assert.ok(idemSql.includes('channel_app_id'), 'brain_requests_idem should include channel_app_id');
  const offboardSql = db.prepare("SELECT sql FROM sqlite_schema WHERE name='brain_offboard'").get()?.sql || '';
  assert.ok(offboardSql.includes('feishu_boss_dm_tasks'), 'brain_offboard trigger must be upgraded');

  // Verify upgraded offboard trigger purges queued Feishu boss DM tasks as well as web history.
  db.prepare(`INSERT INTO feishu_boss_dm_tasks
    (tenant_key,app_id,event_id,message_id,chat_id,open_id,person_id,sales_epoch,question_text,status,reply_uuid,next_attempt_at,created_at,expires_at,updated_at)
    VALUES('tenant','cli_app','ev1','om_1','oc_1','ou_boss','P-boss',1,'今日数据','pending','000000000000000000000000000000000000000000000001',0,10,999999,10)`).run();
  db.exec("UPDATE people SET status='disabled' WHERE id='P-boss'");
  const task = db.prepare('SELECT status,question_text FROM feishu_boss_dm_tasks WHERE message_id=?').get('om_1');
  assert.deepEqual({ ...task }, { status: 'blocked', question_text: null });
  assert.equal(db.prepare('SELECT count(*) AS n FROM brain_conversations').get().n, 0);
});

test('W2 封波接线 · 飞书私聊大脑与简报 AI 短评默认关闭，双开关同时启用无 TDZ 且正常启停', async t => {
  const fOff = fixture(t, { env: {} });
  assert.equal(fOff.core.tickBossDailyBrief, null);
  assert.equal(fOff.core.tickFeishuBossDm, null);

  const fOn = fixture(t, {
    env: {
      DSH_BOSS_BRAIN: '1',
      DSH_BOSS_BRAIN_EMPLOYEES: 'P-boss',
      DSH_BOSS_DIRECTIVES: '1',
      DSH_BOSS_DIRECTIVES_EMPLOYEES: 'P-boss',
      DSH_BOSS_DAILY_BRIEF_PUSH: '1',
      DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES: 'P-boss',
      DSH_BOSS_DAILY_BRIEF_AI: '1',
      DSH_FEISHU_BOSS_BRAIN: '1',
      DSH_FEISHU_BOSS_BRAIN_EMPLOYEES: 'P-boss',
    },
  });
  assert.equal(typeof fOn.core.tickBossDailyBrief, 'function');
  assert.equal(typeof fOn.core.tickFeishuBossDm, 'function');
  await fOn.core.start();
  await fOn.core.tickFeishuBossDm();
  await fOn.core.stop();
});
