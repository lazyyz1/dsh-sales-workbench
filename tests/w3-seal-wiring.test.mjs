import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { ensureSchema } from '../sales-inbox/store/schema.mjs';
import { createFeishuBossDraftCards } from '../sales-inbox/modules/brain/feishu-draft-cards.mjs';
import { ensureBrainSchema } from '../sales-inbox/modules/brain/schema.mjs';
import { buildBossBoardClient } from '../scripts/build-boss-board-client.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

test('Stage 2B · f0e4590 原表无损扩展 PATCH 状态并保留行号、租约、历史回执、索引和唯一性，旧待确认卡仅保留取消能力', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE people(id PRIMARY KEY,status,sales_removed,roster_dismissed,placeholder,sales_epoch,feishu_tenant);
    INSERT INTO people VALUES('boss','active',0,0,0,1,'t');
    CREATE TABLE IF NOT EXISTS feishu_boss_draft_cards (
      tenant_key TEXT NOT NULL, app_id TEXT NOT NULL, open_message_id TEXT NOT NULL, directive_id TEXT NOT NULL,
      chat_id TEXT NOT NULL, issuer_person_id TEXT NOT NULL, issuer_epoch INTEGER NOT NULL, issuer_open_id TEXT NOT NULL,
      expected_version INTEGER NOT NULL, action_token_hash TEXT NOT NULL, full_dnd INTEGER NOT NULL DEFAULT 0,
      card_status TEXT NOT NULL DEFAULT 'pending' CHECK(card_status IN ('pending','confirmed','cancelled','expired','blocked')),
      patch_status TEXT NOT NULL DEFAULT 'idle' CHECK(patch_status IN ('idle','pending','patching','synced','failed')),
      patch_attempts INTEGER NOT NULL DEFAULT 0, patch_lease_token TEXT, patch_lease_until INTEGER,
      patch_next_attempt_at INTEGER NOT NULL DEFAULT 0, synced_state TEXT, last_error TEXT,
      expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (tenant_key,app_id,open_message_id,directive_id),
      UNIQUE (tenant_key,app_id,open_message_id)
    );
    CREATE INDEX IF NOT EXISTS feishu_boss_draft_cards_patch ON feishu_boss_draft_cards(patch_status,patch_next_attempt_at);
    CREATE INDEX IF NOT EXISTS feishu_boss_draft_cards_person ON feishu_boss_draft_cards(issuer_person_id);
    CREATE INDEX IF NOT EXISTS feishu_boss_draft_cards_directive ON feishu_boss_draft_cards(directive_id);
    CREATE INDEX local_draft_expiry ON feishu_boss_draft_cards(expires_at) WHERE card_status='pending';
    CREATE TRIGGER brain_offboard AFTER UPDATE ON people BEGIN
      UPDATE feishu_boss_draft_cards SET patch_status='idle' WHERE issuer_person_id=OLD.id;
    END;
    CREATE TRIGGER brain_person_delete AFTER DELETE ON people BEGIN
      UPDATE feishu_boss_draft_cards SET patch_status='idle' WHERE issuer_person_id=OLD.id;
    END;
    INSERT INTO feishu_boss_draft_cards(rowid,tenant_key,app_id,open_message_id,directive_id,chat_id,issuer_person_id,
      issuer_epoch,issuer_open_id,expected_version,action_token_hash,full_dnd,patch_status,patch_attempts,
      patch_lease_token,patch_lease_until,expires_at,created_at,updated_at)
      VALUES(42,'t','a','om_1','d','oc_1','boss',1,'ou_boss',2,'hash',1,'patching',2,'lease',10,50,1,2);
  `);
  const { accounts,boss,office } = fixture(t);
  office.employeeRoles[boss.id].sales = 'admin';
  const confirm = 'boss-directive-confirm', cancel = 'boss-directive-cancel';
  const tokens = { [confirm]:randomBytes(32).toString('base64url'), [cancel]:randomBytes(32).toString('base64url') };
  const hashes = Object.fromEntries(Object.entries(tokens).map(([k,v]) => [k,createHash('sha256').update(v).digest('hex')]));
  db.prepare(`UPDATE feishu_boss_draft_cards SET tenant_key='tenant',app_id='app',issuer_person_id=?,
    issuer_epoch=?,full_dnd=0,action_token_hash=?`).run(boss.id,accounts.directory.get(boss.id).sales_epoch,JSON.stringify(hashes));
  for (const status of ['confirmed','cancelled','expired','blocked']) {
    db.prepare(`INSERT INTO feishu_boss_draft_cards SELECT tenant_key,app_id,?,directive_id,chat_id,issuer_person_id,
      issuer_epoch,issuer_open_id,expected_version,action_token_hash,full_dnd,?,'synced',patch_attempts,NULL,NULL,
      patch_next_attempt_at,'done','audit',expires_at,created_at,updated_at FROM feishu_boss_draft_cards WHERE rowid=42`)
      .run('om_'+status,status);
  }
  const history = () => db.prepare('SELECT rowid,* FROM feishu_boss_draft_cards WHERE rowid<>42 ORDER BY rowid').all();
  const receipts = history();
  const row = () => db.prepare('SELECT rowid,* FROM feishu_boss_draft_cards WHERE rowid=42').get();
  const indexes = () => db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='index' AND tbl_name='feishu_boss_draft_cards' ORDER BY name").all();
  const original = row(), previous = indexes();
  ensureBrainSchema(db);
  const version = db.prepare('PRAGMA schema_version').get();
  ensureBrainSchema(db);
  assert.deepEqual(db.prepare('PRAGMA schema_version').get(),version);
  assert.deepEqual({...row()},{...original,web_only:1,action_token_hash:JSON.stringify({[cancel]:hashes[cancel]})});
  assert.deepEqual(history().map(r=>({...r})),receipts.map(r=>({...r,web_only:0})));
  const cards = createFeishuBossDraftCards({
    accounts, storage:{read:fn=>fn(db)}, companyIdentity:()=>({tenantKey:'tenant'}), explicitBoss:id=>id===boss.id,
    sourceEnv:{ DSH_FEISHU_BOSS_BRAIN:'1', DSH_FEISHU_BOSS_BRAIN_EMPLOYEES:boss.id,
      DSH_BOSS_DIRECTIVES:'1', DSH_BOSS_DIRECTIVES_EMPLOYEES:boss.id, DSH_FEISHU_BOSS_DIRECTIVES:'1' },
    now:()=>5,businessDate:()=>'2026-12-10',
    directiveBus:{ cancelDraftFromCard:()=>({directive:{}}), confirmDraftFromCard:()=>assert.fail('旧卡不能确认') },
  });
  const click = action => cards.handleCardAction({tenantKey:'tenant',appId:'app',operatorOpenId:'ou_boss',
    openMessageId:'om_1',directiveId:'d',expectedVersion:2,action,actionToken:tokens[action],expiresAt:50,chatId:'oc_1'});
  db.exec('SAVEPOINT callback');
  assert.throws(()=>click(confirm),{status:403});
  assert.equal(row().card_status,'pending');
  assert.equal(click(cancel).toast.type,'info');
  assert.equal(row().card_status,'cancelled');
  db.exec('ROLLBACK TO callback; RELEASE callback');
  assert.deepEqual(indexes(),previous);
  assert.throws(() => db.exec(`INSERT INTO feishu_boss_draft_cards(tenant_key,app_id,open_message_id,directive_id,
    chat_id,issuer_person_id,issuer_epoch,issuer_open_id,expected_version,action_token_hash,expires_at,created_at,updated_at)
    VALUES('tenant','app','om_1','other','oc_1','boss',1,'ou_boss',2,'hash',50,1,2)`),/UNIQUE/);
  db.exec("UPDATE feishu_boss_draft_cards SET patch_status='paused',web_only=1");
  assert.equal(row().patch_status,'paused');
  assert.throws(() => db.exec("UPDATE feishu_boss_draft_cards SET patch_status='other'"),/CHECK/);
  assert.equal(db.prepare('SELECT count(*) n FROM feishu_boss_dm_deliveries').get().n,0);
  for (const name of ['brain_offboard','brain_person_delete'])
    assert.match(db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name).sql,/feishu_boss_dm_deliveries/);
  db.prepare("UPDATE people SET id=?").run(boss.id);
  db.exec("UPDATE people SET sales_removed=1");
  assert.deepEqual([row().patch_status,row().last_error,row().patch_lease_token],['revoked','AUTH_REVOKED',null]);
});


test('W3 封波数据库 · 旧库幂等升级新增 feishu_boss_draft_cards 并显式替换离职触发器', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  ensureSchema(db);
  // Simulate pre-Wave 3 (Wave 2) DB: drop draft cards table and install Wave 2 triggers without feishu_boss_draft_cards.
  db.exec(`
    DROP TRIGGER IF EXISTS brain_offboard;
    DROP TRIGGER IF EXISTS brain_person_delete;
    DROP TABLE IF EXISTS feishu_boss_draft_cards;
    CREATE TRIGGER brain_offboard AFTER UPDATE ON people WHEN NEW.status IS NOT 'active'
    BEGIN
      UPDATE feishu_boss_dm_tasks SET status='blocked' WHERE person_id=OLD.id;
      DELETE FROM brain_conversations WHERE person_id=OLD.id;
    END;
    CREATE TRIGGER brain_person_delete AFTER DELETE ON people
    BEGIN
      UPDATE feishu_boss_dm_tasks SET status='blocked' WHERE person_id=OLD.id;
      DELETE FROM brain_conversations WHERE person_id=OLD.id;
    END;
    INSERT INTO people(id,name,role,feishu_tenant,feishu_app_id,feishu_open_id,status,sales_epoch,created_at,updated_at)
      VALUES('P-boss','老板','admin','tenant','cli_app','ou_boss','active',1,0,0);
  `);

  ensureSchema(db);
  ensureSchema(db);

  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  assert.ok(tables.has('feishu_boss_draft_cards'));
  for (const name of ['brain_offboard', 'brain_person_delete']) {
    const sql = db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name)?.sql || '';
    assert.ok(sql.includes('feishu_boss_draft_cards'), `${name} must be upgraded for feishu_boss_draft_cards`);
  }

  db.prepare(`INSERT INTO feishu_boss_draft_cards
    (tenant_key,app_id,open_message_id,directive_id,chat_id,issuer_person_id,issuer_epoch,issuer_open_id,
     expected_version,action_token_hash,full_dnd,card_status,patch_status,patch_lease_token,patch_lease_until,
     expires_at,created_at,updated_at)
    VALUES('tenant','cli_app','om_draft_1','DIR-0123456789abcdef01234567','oc_1','P-boss',1,'ou_boss',
      1,'{}',0,'pending','patching','lease-1',999999,999999,10,10)`).run();
  db.exec("UPDATE people SET status='disabled' WHERE id='P-boss'");
  const row = db.prepare('SELECT card_status,patch_status,patch_lease_token FROM feishu_boss_draft_cards WHERE open_message_id=?').get('om_draft_1');
  assert.deepEqual({ ...row }, { card_status: 'blocked', patch_status: 'revoked', patch_lease_token: null });
});

test('W3 封波接线 · 飞书草稿卡默认关闭，全开关同时启用无 TDZ 且正常启停', async t => {
  const fOff = fixture(t, { env: {} });
  assert.equal(fOff.core.tickBossDailyBrief, null);
  assert.equal(fOff.core.tickFeishuBossDm, null);
  assert.equal(fOff.core.tickFeishuBossDraftCards, null);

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
      DSH_FEISHU_BOSS_DIRECTIVES: '1',
    },
  });
  assert.equal(typeof fOn.core.tickBossDailyBrief, 'function');
  assert.equal(typeof fOn.core.tickFeishuBossDm, 'function');
  assert.equal(typeof fOn.core.tickFeishuBossDraftCards, 'function');
  await fOn.core.start();
  await fOn.core.tickFeishuBossDraftCards();
  await fOn.core.tickFeishuBossDm();
  await fOn.core.stop();
});

test('W3 封波前后端真联调 · 真实构建产物 F3 直连真实 Core B3-2 观察真实阶段并完成回答', async t => {
  const round2Gate = Promise.withResolvers();
  const round2Started = Promise.withResolvers();
  let modelRound = 0;
  const env = { DSH_BOSS_BRAIN: '1' };
  const f = fixture(t, {
    env,
    generateBrainTurn: async () => {
      modelRound++;
      if (modelRound === 1) {
        return {
          message: {
            role: 'assistant', content: '',
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'sales_summary_v1', arguments: '{"range":"today"}' } }],
          },
          finishReason: 'tool_calls',
        };
      }
      round2Started.resolve();
      await round2Gate.promise;
      return { message: { role: 'assistant', content: '已完成今日经营汇总核对。' }, finishReason: 'stop' };
    },
  });
  f.office.employeeRoles[f.boss.id] = { boss: 'boss', sales: 'admin' };
  env.DSH_BOSS_BRAIN_EMPLOYEES = f.boss.id;
  const cookie = f.accounts.loginCompanyFeishu(
    { appId: 'app', tenantKey: 'tenant', name: '老板', userId: 'boss', openId: 'ou_boss' },
    { tenantKey: 'tenant' }
  ).headers.get('set-cookie').split(';')[0];

  const code = buildBossBoardClient();
  const h = (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(Infinity) });
  const textOf = n => n && typeof n === 'object' ? n.children.map(textOf).join('') : typeof n === 'string' || typeof n === 'number' ? String(n) : '';
  const allNodes = n => !n || typeof n !== 'object' || n.tag === 'style' ? [] : [n, ...n.children.flatMap(allNodes)];
  const slots = [], effects = [], timers = new Map();
  let nextTimer = 1, index = 0, tree, factory;
  const window = new EventTarget(), document = new EventTarget();
  window[Symbol.for('dsh-boss-board.standalone-view')] = fn => { factory = fn; };
  const react = {
    Component: class {}, Fragment: 'fragment', useMemo: fn => fn(), createElement: h,
    useState(init) { const i = index++; if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init; return [slots[i], v => { slots[i] = typeof v === 'function' ? v(slots[i]) : v; }]; },
    useRef(v) { return slots[index++] ??= { current: v }; },
    useEffect(fn, deps) { const i = index++; if (slots[i] && deps.every((v, n) => slots[i].deps[n] === v)) return; effects.push(() => { slots[i]?.dispose?.(); slots[i] = { deps, dispose: fn() }; }); },
  };
  let progress200Count = 0;
  async function fetch(path, options = {}) {
    if (path === '/api/boss-board/v1/board?range=today') return Response.json({ range: 'today', period: { from: '2026-12-29', to: '2026-12-29' }, departments: [{ department: 'sales', label: '销售', status: 'ok' }] });
    if (path === '/api/boss-board/v1/departments') return Response.json({ departments: [] });
    const headers = { cookie, ...(options.headers || {}) };
    const req = new Request('https://offline.invalid' + path, { method: options.method || 'GET', headers, body: options.body, signal: options.signal });
    const res = await f.core.bossBusinessApi(req);
    if (path.includes('/brain/progress/') && res.status === 200) progress200Count++;
    return res;
  }
  runInNewContext(code, {
    document, window, fetch, AbortController, AbortSignal, crypto: { randomUUID }, Intl, URL, Blob,
    setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, fn); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval, clearInterval,
  });
  const { BossBoardApp } = factory(() => react, { standalone: true });
  function draw() {
    index = 0;
    tree = BossBoardApp({});
    const view = allNodes(tree).find(n => n.tag?.name === 'BrainView');
    if (view) view.children = [view.tag(view.props)];
    effects.splice(0).forEach(fn => fn());
  }
  async function flush() { for (let i = 0; i < 6; i++) { draw(); await setImmediate(); } }
  const btn = label => allNodes(tree).find(n => n.tag === 'button' && textOf(n) === label);
  const visible = () => allNodes(tree).flatMap(n => n.children.filter(v => ['string', 'number'].includes(typeof v))).join('');
  t.after(() => { slots.splice(0).forEach(slot => slot?.dispose?.()); timers.clear(); });

  await flush();
  btn('AI 公司大脑').props.onClick();
  await flush();
  btn('今天的销售情况如何？').props.onClick();
  await flush();
  await Promise.race([
    round2Started.promise,
    new Promise((_, reject) => globalThis.setTimeout(() => reject(new Error('round2Started timeout')), 5000)),
  ]);

  // Fire F3 progress poll -> hits real B3-2 GET /brain/progress/:clientRequestId!
  const batch = [...timers.values()];
  timers.clear();
  for (const fn of batch) fn();
  await flush();

  assert.equal(progress200Count, 1);
  assert.match(visible(), /真实可验证阶段/);
  assert.match(visible(), /销售 · 经营汇总 ✓/);

  round2Gate.resolve();
  await flush();
  assert.match(visible(), /已完成今日经营汇总核对/);
  assert.equal(allNodes(tree).find(n => n.props?.className === 'bb-brain-progress'), undefined);
});
