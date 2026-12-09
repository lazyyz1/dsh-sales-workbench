import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { feishuCardPath } from '../sales-inbox/feishu-card-callback.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createRedlineService } from '../sales-inbox/modules/evidence-guard/redline.mjs';
import { createRedlineFeishuDelivery } from '../sales-inbox/modules/evidence-guard/redline-feishu-delivery.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { signedEventRequest } from './fixtures/feishu-bot-offline.mjs';

const tenantKey = 'tenant-redline', appId = 'cli_redline', corpId = 'wwRedline';
const customerId = weComCustomerId(corpId, 'target');
const encryptKey = 'fixture-key', verificationToken = 'fixture-token';
const interval = 12345;

async function fixture(t, { allow, failPost, failPatch, onPost, config } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'redline-host-'));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ corpId, notify: {
    cardCallback: { enabled: true, encryptKey, verificationToken },
  } }));
  let time = Date.parse('2026-12-09T10:00:00+08:00');
  const now = () => time;
  const timers = new Map(), posts = [], patches = [], warnings = [];
  const clock = { now, setInterval(fn, ms) { timers.set(fn, ms); return fn; }, clearInterval: fn => timers.delete(fn) };
  const core = createWorkbenchCore({ dataDir: folder, clock,
    config: { workerHome: folder, archiveHome: folder, platform: 'linux', syncDaemon: false, prepareHost: false,
      company: { tenantKey }, alertDeliveryIntervalMs: interval, ...config,
      env: { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32), DSH_SALES_PAUSE_AI: '1', DSH_SALES_FEISHU_APP_ID: appId,
        DSH_SALES_FEISHU_APP_SECRET: 'fixture', ...(allow !== undefined && { DSH_SALES_REDLINE_FEISHU_OPEN_IDS: allow }) } },
    logger: { warn: (...args) => warnings.push(args), log() {}, error() {} },
    async fetch(url, init) {
      const path = new URL(url).pathname;
      assert.equal(db.isTransaction, false);
      if (path.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'fixture', expire: 7200 });
      const payload = JSON.parse(init.body);
      if (path.endsWith('/im/v1/messages') && init.method === 'POST') {
        posts.push(payload);
        await onPost?.(payload.receive_id, click);
        if (payload.receive_id === failPost && posts.filter(row => row.receive_id === failPost).length === 1) {
          return Response.json({ code: 403 }, { status: 403 });
        }
        return Response.json({ code: 0, data: { message_id: 'om_' + payload.receive_id } });
      }
      if (path.includes('/im/v1/messages/') && init.method === 'PATCH') {
        const messageId = path.split('/').at(-1);
        patches.push({ messageId, content: payload.content, receipts: receiptCount() });
        return Response.json({ code: messageId === failPatch ? 403 : 0 });
      }
      throw new Error('Unexpected request ' + path);
    },
  });
  const storage = initializeWorkbench(folder), db = storage.open();
  t.after(async () => { await core.stop(); storage.close(); rmSync(folder, { recursive: true, force: true }); });
  const accounts = createSalesAccounts({ storage, now });
  function person(openId, role, team, identity = {}) {
    const row = accounts.directory.login({ tenantKey, appId, openId, name: openId, ...identity });
    db.prepare('INSERT OR REPLACE INTO people_access VALUES (?,?,?)').run(row.id, JSON.stringify([role]), JSON.stringify([team]));
    return row.id;
  }
  const ownerId = person('ou_seller', 'sales_rep', 'team');
  const manager = person('ou_manager', 'sales_manager', 'team');
  person('ou_boss', 'boss', 'company');
  const outside = person('ou_outside', 'sales_manager', 'outside');
  person('ou_wrongapp', 'boss', 'team', { appId: 'cli_elsewhere' });
  person('ou_foreign', 'boss', 'team', { tenantKey: 'other-tenant' });
  const inactive = person('ou_inactive', 'boss', 'team');
  db.prepare("UPDATE people SET status='disabled' WHERE id=?").run(inactive);
  storage.insertCustomer({ id: customerId, tenantKey, owner: { id: ownerId }, wecom: { corpId }, name: 'fixture' });
  const evidence = { id: 'ev-host', tenantKey, corpId, customerId, ownerId, version: 1, direction: 'outgoing',
    content: '保证通过', source: 'wecom_archive' };
  const evidenceStore = createEvidenceStore(db, { now });
  evidenceStore.insertMessage(evidence);
  const redline = createRedlineService(db, { evidenceStore, now });
  const [alert] = redline.scanAndCreate({ ...evidence, evidence });
  const receiptCount = () => db.prepare('SELECT count(*) AS n FROM feishu_card_events').get().n;
  const state = () => db.prepare('SELECT * FROM redline_alerts WHERE id=?').get(alert.id);
  const cards = () => db.prepare('SELECT * FROM redline_alert_cards WHERE alert_id=? ORDER BY rowid').all(alert.id);
  async function click({ openId = 'ou_manager', messageId = 'om_ou_manager', eventId = 'evt-redline', ...version } = {}) {
    const body = Buffer.from(JSON.stringify({ schema: '2.0',
      header: { event_id: eventId, event_type: 'card.action.trigger', tenant_key: tenantKey, app_id: appId, token: verificationToken },
      event: { operator: { tenant_key: tenantKey, open_id: openId }, context: { open_message_id: messageId },
        action: { value: { action: 'redline-resolve', decision: 'confirm', alertId: alert.id, expectedVersion: 1,
          expectedEvidenceVersion: 1, ...version } } } }));
    return core.signedCallback(feishuCardPath).fetch(new Request('https://local.invalid' + feishuCardPath,
      { method: 'POST', body, headers: signedEventRequest(body, { at: now(), encryptKey }).headers }));
  }
  async function settle() {
    await t.waitFor(() => !state().delivery_token);
    await new Promise(setImmediate);
  }
  await core.start();
  await settle();
  return { posts, patches, warnings, cards, click, state, receiptCount, manager, outside, db, core, now, settle,
    async retry(ms) {
      time += ms;
      const tick = [...timers].find(([, delay]) => delay === interval)?.[0];
      assert.ok(tick);
      tick();
      await new Promise(setImmediate);
      await settle();
    } };
}

test('redline host retries only the missing reviewer, then resolves from the second card and replays the committed response', async t => {
  const f = await fixture(t, { allow: ' ou_boss ,ou_manager,ou_manager ', failPost: 'ou_manager' });
  assert.deepEqual(f.posts.map(row => row.receive_id), ['ou_boss', 'ou_manager']);
  assert.equal(f.state().delivery_status, 'failed');
  assert.deepEqual(f.cards().map(row => [row.open_id, row.message_id, row.sent_at]), [['ou_boss', 'om_ou_boss', f.now()]]);
  assert.equal(f.state().card_message_id, 'om_ou_boss');
  assert.equal(f.state().delivery_message_id, null);
  await f.retry(29_999);
  assert.equal(f.posts.length, 2);
  await f.retry(1);
  assert.deepEqual(f.posts.map(row => row.receive_id), ['ou_boss', 'ou_manager', 'ou_manager']);
  const keys = f.posts.map(row => row.uuid);
  assert.notEqual(keys[0], keys[1]);
  assert.equal(keys[1], keys[2]);
  assert.ok(keys.every(key => key.length <= 50));
  assert.deepEqual(f.cards().map(row => row.message_id), ['om_ou_boss', 'om_ou_manager']);
  assert.equal(f.state().delivery_status, 'sent');
  assert.equal(f.state().delivery_message_id, 'om_ou_boss');
  assert.equal(f.state().card_message_id, 'om_ou_boss');
  const result = await f.click();
  assert.equal(result.status, 200);
  const replay = await f.click();
  assert.equal(replay.status, 200);
  assert.deepEqual(await result.json(), await replay.json());
  await t.waitFor(() => f.patches.length === 2);
  assert.deepEqual(f.patches.map(row => row.messageId).sort(), ['om_ou_boss', 'om_ou_manager']);
  for (const patch of f.patches) {
    assert.match(patch.content, /已确认违规/);
    assert.match(patch.content, /处置人\*\*：ou_manager/);
    assert.doesNotMatch(patch.content, /redline-resolve/);
    assert.equal(patch.receipts, 1);
  }
  assert.equal(f.state().status, 'confirmed');
  assert.equal(f.state().resolved_by, f.manager);
  assert.equal(f.state().version, 2);
  assert.equal(f.receiptCount(), 1);
});

test('redline host filters role, team, tenant, application and active status and backs off without a target', async t => {
  const f = await fixture(t, { allow: 'ou_seller,ou_outside,ou_wrongapp,ou_foreign,ou_inactive' });
  assert.equal(f.posts.length, 0);
  assert.equal(f.state().delivery_status, 'failed');
  assert.match(f.state().delivery_error, /No authorized reviewer/);
  assert.equal(f.state().next_retry_at, f.now() + 30_000);
  f.db.prepare('UPDATE people_access SET teams=? WHERE person_id=?').run('["team"]', f.outside);
  await f.retry(30_000);
  assert.deepEqual(f.posts.map(row => row.receive_id), ['ou_outside']);
});

test('redline callback rejects unauthorized reviewers, stale versions and unrelated cards without writing a receipt', async t => {
  const f = await fixture(t, { allow: 'ou_manager,ou_boss', failPatch: 'om_ou_manager' });
  for (const openId of ['ou_seller', 'ou_outside', 'ou_wrongapp', 'ou_foreign', 'ou_inactive', 'ou_unknown']) {
    assert.equal((await f.click({ openId })).status, 403, openId);
  }
  assert.equal((await f.click({ messageId: 'om_elsewhere' })).status, 403);
  assert.equal((await f.click({ expectedVersion: 2 })).status, 409);
  assert.equal((await f.click({ expectedEvidenceVersion: 2 })).status, 409);
  // A handoff after delivery changes which manager can still review the customer.
  f.db.prepare("UPDATE customers SET owner_id=?, body=json_set(body,'$.owner.id',?) WHERE id=?").run(f.outside, f.outside, customerId);
  assert.equal((await f.click()).status, 403);
  assert.equal(f.state().status, 'open');
  assert.equal(f.receiptCount(), 0);
  assert.deepEqual(f.patches, []);
  assert.equal((await f.click({ openId: 'ou_boss', messageId: 'om_ou_boss' })).status, 200);
  await t.waitFor(() => f.warnings.some(args => args.includes('om_ou_manager')));
  assert.equal(f.patches.length, 2);
  assert.equal(f.state().status, 'confirmed');
  assert.equal(f.receiptCount(), 1);
});

test('redline host leaves delivery unregistered and signed callback unavailable without an allowlist', async t => {
  const f = await fixture(t);
  assert.equal(f.state().delivery_status, 'pending');
  assert.equal(f.state().delivery_attempts, 0);
  assert.equal(f.core.health().scheduler.timers.includes('alert-delivery'), false);
  assert.equal((await f.click()).status, 503);
  assert.deepEqual(f.posts, []);
  assert.equal(f.receiptCount(), 0);
});

test('redline host patches a late POST receipt when another reviewer has already resolved', async t => {
  const f = await fixture(t, { allow: 'ou_manager,ou_boss', async onPost(openId, click) {
    if (openId === 'ou_boss') assert.equal((await click()).status, 200);
  } });
  assert.equal(f.state().status, 'confirmed');
  assert.equal(f.state().delivery_status, 'sent');
  assert.deepEqual(f.patches.map(row => row.messageId).sort(), ['om_ou_boss', 'om_ou_manager']);
  assert.ok(f.patches.every(row => row.receipts === 1 && row.content.includes('已确认违规')));
});

test('redline host keeps injected hooks first and discards afterCommit work if the event receipt rolls back', async t => {
  const resolved = [];
  const f = await fixture(t, { allow: 'ou_manager', config: {
    redlineOnAlert: () => ({ messageId: 'om_injected' }),
    redlineOnResolve: row => resolved.push(row.id),
  } });
  assert.equal(f.state().card_message_id, 'om_injected');
  f.db.exec(`CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON feishu_card_events
    BEGIN SELECT RAISE(ABORT, 'fixture receipt failure'); END`);
  assert.equal((await f.click({ messageId: 'om_injected' })).status, 500);
  await new Promise(setImmediate);
  assert.equal(f.state().status, 'open');
  assert.deepEqual(resolved, []);
  assert.equal(f.receiptCount(), 0);
  f.db.exec('DROP TRIGGER fail_receipt');
  assert.equal((await f.click({ messageId: 'om_injected' })).status, 200);
  assert.deepEqual(resolved, [f.state().id]);
  assert.deepEqual(f.posts, []);
  assert.deepEqual(f.patches, []);
});

test('redline allowlist accepts five distinct IDs and rejects six on construction', () => {
  const ids = Array.from({ length: 5 }, (_, i) => 'ou_p' + i);
  assert.equal(createRedlineFeishuDelivery({ grayscaleOpenIds: [...ids, ids[0]] }).isEnabled, true);
  assert.equal(createRedlineFeishuDelivery({ grayscaleOpenIds: ids, enabled: false }).isEnabled, false);
  assert.throws(() => createRedlineFeishuDelivery({ grayscaleOpenIds: [...ids, 'ou_extra'] }), { code: 'REDLINE_GRAYSCALE_LIMIT' });
});
