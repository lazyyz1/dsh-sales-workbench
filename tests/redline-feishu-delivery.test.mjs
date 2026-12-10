import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createFeishuCardCallback } from '../sales-inbox/feishu-card-callback.mjs';
import { createAlertDelivery, ensureAlertDelivery } from '../sales-inbox/modules/evidence-guard/alert-delivery.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createRedlineService } from '../sales-inbox/modules/evidence-guard/redline.mjs';
import { buildRedlineCard, createRedlineFeishuDelivery } from '../sales-inbox/modules/evidence-guard/redline-feishu-delivery.mjs';
import { weComCustomerId } from '../sales-inbox/modules/shared/contracts.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { createFeishuCardEvents } from '../sales-inbox/store/feishu-card-events.mjs';
import { fakeClock, memoryStorage } from './fixtures/feishu-bot-offline.mjs';

const tenantKey = 'tenant-redline-delivery';
const corpId = 'wwRedlineDelivery';
const scope = { tenantKey, corpId, customerId: weComCustomerId(corpId, 'c1'), ownerId: 'seller1' };
const at = Date.parse('2026-12-09T10:00:00+08:00');

function setupDb(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return db;
}

test('alert-delivery rejects empty/invalid redline messageId receipts and retries with backoff until valid ID', async t => {
  const badReceipts = [undefined, null, '', '   ', {}, { messageId: '' }, { messageId: '   ' }, 123];
  for (const bad of badReceipts) {
    let clockAt = at;
    const db = setupDb(t);
    const evidenceStore = createEvidenceStore(db, { now: () => clockAt });
    let returnBad = true;
    let attempts = 0;
    const redline = createRedlineService(db, {
      evidenceStore,
      now: () => clockAt,
      onAlert: () => {
        attempts++;
        return returnBad ? bad : { messageId: 'om_recovered_1' };
      },
    });
    const evidence = { ...scope, id: 'ev-' + attempts, version: 1, direction: 'outgoing', content: '保证通过', source: 'wecom_archive' };
    evidenceStore.insertMessage(evidence);
    const [alert] = redline.scanAndCreate({ ...scope, evidence });
    await new Promise(setImmediate);

    const read = () => db.prepare(
      'SELECT delivery_status,delivery_error,delivery_attempts,delivery_lease_until,next_retry_at,delivery_message_id,card_message_id FROM redline_alerts WHERE id=?',
    ).get(alert.id);
    const afterFail = read();
    assert.equal(attempts, 1);
    assert.equal(afterFail.delivery_status, 'failed');
    assert.equal(afterFail.delivery_attempts, 1);
    assert.equal(afterFail.delivery_lease_until, null);
    assert.equal(afterFail.next_retry_at, at + 30_000);
    assert.equal(afterFail.delivery_message_id, null);
    assert.equal(afterFail.card_message_id, null);
    assert.match(afterFail.delivery_error, /Missing delivery messageId/);

    // Before backoff expires -> no send
    clockAt += 29_999;
    await redline.retryPendingAlerts(clockAt);
    assert.equal(attempts, 1);

    // After backoff expires -> succeeds and sets sent + card_message_id
    returnBad = false;
    clockAt += 1;
    await redline.retryPendingAlerts(clockAt);
    assert.equal(attempts, 2);
    const afterOk = read();
    assert.equal(afterOk.delivery_status, 'sent');
    assert.equal(afterOk.delivery_error, null);
    assert.equal(afterOk.delivery_message_id, 'om_recovered_1');
    assert.equal(afterOk.card_message_id, 'om_recovered_1');
  }
});

test('redline-feishu-delivery enforces reviewer grayscale, omits PII, binds redline-resolve callback, and patches card on resolve', async t => {
  const sentCalls = [];
  const patchCalls = [];
  const fakeApi = {
    async authorized(path, init) {
      if (init.method === 'POST') {
        sentCalls.push({ path, payload: init.payload });
        return { code: 0, data: { message_id: 'om_card_real_1' } };
      }
      if (init.method === 'PATCH') {
        patchCalls.push({ path, payload: init.payload });
        return { code: 0 };
      }
      throw new Error('Unexpected method');
    },
  };

  // Empty allowlist disables delivery; up to five reviewers are supported.
  const emptyDelivery = createRedlineFeishuDelivery({ feishuApi: fakeApi, grayscaleOpenIds: [], resolveReviewers: () => [{ openId: 'ou_boss1' }] });
  assert.equal(emptyDelivery.isEnabled, false);
  await assert.rejects(() => emptyDelivery.onAlert({ id: 'a1', version: 1, evidenceVersion: 1 }), { code: 'REDLINE_DELIVERY_DISABLED' });

  const multiDelivery = createRedlineFeishuDelivery({ feishuApi: fakeApi, grayscaleOpenIds: ['ou_boss1', 'ou_boss2'], resolveReviewers: () => [{ openId: 'ou_boss1' }] });
  assert.equal(multiDelivery.isEnabled, true);

  const noMatchDelivery = createRedlineFeishuDelivery({ feishuApi: fakeApi, grayscaleOpenIds: ['ou_boss1'], resolveReviewers: () => [{ openId: 'ou_other' }] });
  await assert.rejects(() => noMatchDelivery.onAlert({ id: 'a1', version: 1, evidenceVersion: 1 }), { code: 'REDLINE_GRAYSCALE_NO_TARGET' });
  assert.equal(sentCalls.length, 0);

  // Invalid message_id from Feishu is rejected
  const badIdDelivery = createRedlineFeishuDelivery({
    grayscaleOpenIds: ['ou_boss1'],
    resolveReviewers: () => [{ openId: 'ou_boss1' }],
    sendCard: async () => ({ data: { message_id: 'invalid_msg_id' } }),
  });
  await assert.rejects(() => badIdDelivery.onAlert({ id: 'a1', version: 1, evidenceVersion: 1 }), { code: 'MISSING_MESSAGE_ID' });

  // End-to-end: scan -> deliver via Feishu adapter -> callback redline-resolve -> onResolve PATCH
  const storage = memoryStorage(t);
  let db;
  storage.read(conn => { db = conn; });
  const evidenceStore = createEvidenceStore(db, { now: () => at });
  let resolverInstance;
  const delivery = createRedlineFeishuDelivery({
    feishuApi: fakeApi,
    grayscaleOpenIds: ['ou_boss1'],
    resolveReviewers: () => [{ openId: 'ou_boss1' }, { openId: 'ou_other_boss' }],
  });
  assert.equal(delivery.isEnabled, true);

  const redline = createRedlineService(db, {
    evidenceStore,
    now: () => at,
    onAlert: delivery.onAlert,
    onResolve: resolved => delivery.onResolve({ ...resolved, resolvedByName: '灰度主管' }),
    afterCommit: fn => fn(),
  });
  resolverInstance = redline;

  const rawSecretChat = '加一下我个人微信号 raw_secret_wx_999，联系电话 13800138000';
  const evidence = { ...scope, id: 'ev-red-1', version: 1, direction: 'outgoing', content: rawSecretChat, source: 'wecom_archive' };
  evidenceStore.insertMessage(evidence);
  const [alert] = redline.scanAndCreate({ ...scope, evidence });
  await new Promise(setImmediate);

  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0].path, '/im/v1/messages?receive_id_type=open_id');
  assert.equal(sentCalls[0].payload.receive_id, 'ou_boss1');
  assert.equal(sentCalls[0].payload.msg_type, 'interactive');
  assert.doesNotMatch(sentCalls[0].payload.content, /raw_secret_wx_999|13800138000/);

  const cardObj = JSON.parse(sentCalls[0].payload.content);
  assert.equal(cardObj.schema, '2.0');
  const buttons = cardObj.body.elements.at(-1).columns.map(c => c.elements[0]);
  assert.equal(buttons.length, 3);
  const confirmVal = buttons[0].behaviors[0].value;
  assert.deepEqual(confirmVal, {
    action: 'redline-resolve',
    alertId: alert.id,
    expectedVersion: 1,
    expectedEvidenceVersion: 1,
    decision: 'confirm',
  });

  // Callback integration with real createFeishuCardCallback
  const reviewer = actorContext('boss1', 'sales_manager', null, { tenantId: tenantKey, teamIds: ['t1'], teamsFor: () => ['t1'] });
  const callback = createFeishuCardCallback({
    readConfig: () => ({ notify: {} }),
    appId: () => 'cli_redline',
    companyIdentity: () => ({ tenantKey }),
    now: () => at,
    processEvent: createFeishuCardEvents(storage),
    onRedlineResolve: cmd => resolverInstance.resolveAlert({
      actor: reviewer,
      tenantKey: cmd.tenantKey,
      alertId: cmd.alertId,
      expectedVersion: cmd.expectedVersion,
      expectedEvidenceVersion: cmd.expectedEvidenceVersion,
      action: cmd.decision,
      messageId: cmd.messageId,
      note: '内部复核敏感备注不应泄露到卡片',
    }),
  });

  const wsResult = callback.handleWs({
    schema: '2.0',
    header: { event_id: 'evt-red-1', app_id: 'cli_redline', tenant_key: tenantKey, event_type: 'card.action.trigger' },
    event: {
      operator: { tenant_key: tenantKey, open_id: 'ou_boss1' },
      action: { value: confirmVal },
      context: { open_message_id: 'om_card_real_1' },
    },
  });
  assert.deepEqual(wsResult, { toast: { type: 'success', content: '已记录红线处置' } });
  await new Promise(setImmediate);

  assert.equal(patchCalls.length, 1);
  assert.equal(patchCalls[0].path, '/im/v1/messages/om_card_real_1');
  assert.doesNotMatch(patchCalls[0].payload.content, /内部复核敏感备注|raw_secret_wx_999|13800138000/);
  const patchedCard = JSON.parse(patchCalls[0].payload.content);
  assert.equal(patchedCard.body.elements.some(el => el.tag === 'column_set'), false);
  assert.match(patchedCard.header.title.content, /已确认违规/);
});

test('ensureAlertDelivery initializes redline_alert_cards idempotently even on already-migrated redline_alerts without card table', t => {
  for (const setupSql of [
    // Legacy parent table without delivery columns
    `CREATE TABLE redline_alerts (
      id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
      owner_id TEXT, level TEXT NOT NULL, category TEXT NOT NULL, evidence_id TEXT NOT NULL,
      evidence_version INTEGER NOT NULL DEFAULT 1, quote_redacted TEXT NOT NULL, reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', version INTEGER NOT NULL DEFAULT 1, resolved_by TEXT,
      resolved_action TEXT, resolved_note TEXT, resolved_at TEXT, card_message_id TEXT, created_at TEXT NOT NULL
    )`,
    // Already has delivery columns, only missing redline_alert_cards
    `CREATE TABLE redline_alerts (
      id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
      owner_id TEXT, level TEXT NOT NULL, category TEXT NOT NULL, evidence_id TEXT NOT NULL,
      evidence_version INTEGER NOT NULL DEFAULT 1, quote_redacted TEXT NOT NULL, reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', version INTEGER NOT NULL DEFAULT 1, resolved_by TEXT,
      resolved_action TEXT, resolved_note TEXT, resolved_at TEXT, card_message_id TEXT, created_at TEXT NOT NULL,
      delivery_status TEXT NOT NULL DEFAULT 'pending', delivery_error TEXT, delivered_at INTEGER,
      delivery_token TEXT, delivery_lease_until INTEGER, delivery_message_id TEXT,
      delivery_attempts INTEGER NOT NULL DEFAULT 0, next_retry_at INTEGER NOT NULL DEFAULT 0
    )`,
  ]) {
    const db = setupDb(t);
    db.exec(setupSql);
    ensureAlertDelivery(db, 'redline_alerts');
    ensureAlertDelivery(db, 'redline_alerts');
    const cardTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='redline_alert_cards'").get();
    assert.ok(cardTable);
    const delivery = createAlertDelivery(db, 'redline_alerts', {
      onAlert: () => 'om_ok', loadAlert: () => null, now: () => at,
    });
    assert.equal(typeof delivery.retryPendingAlerts, 'function');
  }
});

test('buildRedlineCard redacts phone and card numbers across names/reasons and escapes markdown without breaking ou_ ids', () => {
  const card = buildRedlineCard({
    id: 'a1',
    version: 1,
    evidenceVersion: 1,
    level: 'P0',
    reason: '私下留号 13800138000 和卡号 6222021234567890123 *重点*',
    quoteRedacted: '转到 13912345678 或 [点我](https://bad.example)',
    ownerName: '张三 13611112222 [销售]',
    customerName: '李四 6217000011112222333 <客户>',
    resolvedByName: 'ou_manager',
    resolvedBy: 'u1',
    resolvedAction: 'confirm',
    resolvedAt: '2026-12-10T01:00:00Z',
    status: 'confirmed',
  }, { resolved: true });

  const bodyMd = card.body.elements[0].content;
  const serialized = JSON.stringify(card);
  assert.doesNotMatch(serialized, /13800138000|6222021234567890123|13912345678|13611112222|6217000011112222333/);
  assert.match(card.header.title.content, /红线告警已处置/);
  assert.ok(bodyMd.includes(String.raw`138\*\*\*\*8000`));
  assert.ok(bodyMd.includes(String.raw`622\*\*\*\*0123`));
  assert.ok(bodyMd.includes(String.raw`136\*\*\*\*2222`));
  assert.ok(bodyMd.includes(String.raw`621\*\*\*\*2333`));
  assert.ok(serialized.includes('处置人**：ou_manager'));
  assert.ok(bodyMd.includes(String.raw`\[点我\]\(https://bad.example\)`));
  assert.ok(bodyMd.includes(String.raw`\<客户\>`));
});
