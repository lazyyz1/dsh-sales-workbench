import assert from 'node:assert/strict';
import test from 'node:test';
import { createFeishuCardCallback, feishuCardPath } from '../sales-inbox/feishu-card-callback.mjs';
import { createFeishuCardEvents } from '../sales-inbox/store/feishu-card-events.mjs';
import { retiredResponseAction } from '../sales-inbox/store/notification-mutes.mjs';
import { createFeishuBotEvents } from '../sales-inbox/store/feishu-bot-events.mjs';
import { fakeClock, memoryStorage, signedEventRequest } from './fixtures/feishu-bot-offline.mjs';

test('signed retired cards return 410 and leave the event ledger unchanged', async t => {
  const storage = memoryStorage(t);
  const { now } = fakeClock();
  const tenant = 'tenant', appId = 'cli_bot', eventId = 'shared-id';
  const person = { id: 'person', status: 'active', wecom_user_id: 'verified_user' };
  const encryptKey = 'card-encrypt', verificationToken = 'card-verify';
  createFeishuBotEvents(storage, { now }).ingest({ tenant, app: appId, eventId, messageId: 'om_inbound',
    hash: 'mock', chatId: 'oc_card', parentId: null, personId: person.id, openId: 'ou_card', inGroup: true,
    createdAt: now(), text: '/状态' });
  const config = { notify: { cardCallback: { enabled: true, encryptKey, verificationToken } } };
  const handle = createFeishuCardCallback({ readConfig: () => config, appId: () => appId, companyIdentity: () => ({ tenantKey: tenant }),
    now, directory: { resolvePerson: () => person }, processEvent: createFeishuCardEvents(storage),
    receiptFor: () => ({ lead: 'customer', card_app: appId, type: 'first-response-30', owner_id: person.id, batch: 'first-round' }),
    confirm: retiredResponseAction,
  });
  const raw = Buffer.from(JSON.stringify({ schema: '2.0', header: { event_id: eventId, token: verificationToken,
    app_id: appId, tenant_key: tenant, event_type: 'card.action.trigger' }, event: {
    operator: { tenant_key: tenant, open_id: 'ou_card' },
    action: { value: { action: 'first-response', customerId: 'customer' } }, context: { open_message_id: 'om_card' },
  } }));
  const request = nonce => {
    const signed = signedEventRequest(raw, { at: now(), encryptKey, nonce });
    return new Request('https://local.invalid' + feishuCardPath, { method: 'POST', body: raw, headers: signed.headers });
  };
  for (const nonce of ['first', 'retry']) await assert.rejects(handle(request(nonce)), { status: 410 });
  assert.equal(storage.read(db => db.prepare('SELECT count(*) n FROM feishu_card_events').get().n), 0);
});

test('WS card callback skips HTTPS token check while still enforcing app, tenant, owner, followup and idempotency', async t => {
  const storage = memoryStorage(t);
  const { now } = fakeClock();
  const tenant = 'tenant', appId = 'cli_bot';
  const person = { id: 'person', status: 'active', wecom_user_id: 'verified_user' };
  const other = { id: 'other', status: 'active', wecom_user_id: 'other_user' };
  const receipts = new Map([
    ['om_first', { lead: 'customerA', card_app: appId, type: 'first-response-15', owner_id: person.id, batch: 'b1' }],
    ['om_follow', { lead: 'customerA', card_app: appId, type: 'followup-response-30', owner_id: person.id, batch: 'r1', round_since: '2026-11-28T01:45:00Z' }],
  ]);
  const handle = createFeishuCardCallback({
    readConfig: () => ({ notify: {} }), appId: () => appId, companyIdentity: () => ({ tenantKey: tenant }), now,
    directory: { resolvePerson: ({ feishuOpenId }) => feishuOpenId === 'ou_owner' ? person : other },
    processEvent: createFeishuCardEvents(storage),
    receiptFor: id => receipts.get(id), confirm: retiredResponseAction, confirmFollowup: retiredResponseAction,
  });
  const payload = (eventId, openId, action, msgId) => ({
    schema: '2.0',
    header: { event_id: eventId, app_id: appId, tenant_key: tenant, event_type: 'card.action.trigger' },
    event: { operator: { tenant_key: tenant, open_id: openId }, action: { value: { action, customerId: 'customerA' } }, context: { open_message_id: msgId } },
  });
  assert.throws(() => handle.handleWs(payload('ev-deny', 'ou_other', 'first-response', 'om_first')), { status: 403 });
  for (const [action, message] of [['first-response', 'om_first'], ['followup-response', 'om_follow']]) {
    assert.throws(() => handle.handleWs(payload('ev-1', 'ou_owner', action, message)), { status: 410 });
  }
});
