import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { ensureSchema } from '../sales-inbox/store/schema.mjs';
import { buildBossBoardClient } from '../scripts/build-boss-board-client.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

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
  assert.deepEqual({ ...row }, { card_status: 'blocked', patch_status: 'idle', patch_lease_token: null });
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
