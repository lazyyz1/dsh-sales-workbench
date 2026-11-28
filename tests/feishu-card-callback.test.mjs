import assert from 'node:assert/strict';
import test from 'node:test';
import { createFeishuCardCallback, feishuCardPath } from '../sales-inbox/feishu-card-callback.mjs';
import { createFeishuCardEvents } from '../sales-inbox/store/feishu-card-events.mjs';
import { createFeishuBotEvents } from '../sales-inbox/store/feishu-bot-events.mjs';
import { createNotificationMutes } from '../sales-inbox/store/notification-mutes.mjs';
import { fakeClock, memoryStorage, signedEventRequest } from './fixtures/feishu-bot-offline.mjs';

test('a signed card click stays available during mute and its dedupe is independent from bot messages', async t => {
  const storage = memoryStorage(t);
  const { now } = fakeClock();
  const tenant = 'tenant', appId = 'cli_bot', eventId = 'shared-id';
  const person = { id: 'person', status: 'active', wecom_user_id: 'verified_user' };
  const encryptKey = 'card-encrypt', verificationToken = 'card-verify';
  let confirmed = 0;
  createNotificationMutes(storage, { now }).mute({ tenant, layer: 'tenant', scope: 'global', targetKey: '*' },
    { until: now() + 3600000, actorId: 'boss' });
  createFeishuBotEvents(storage, { now }).ingest({ tenant, app: appId, eventId, messageId: 'om_inbound',
    hash: 'mock', chatId: 'oc_card', parentId: null, personId: person.id, openId: 'ou_card', inGroup: true,
    createdAt: now(), text: '/状态' });
  const config = { notify: { cardCallback: { enabled: true, encryptKey, verificationToken } } };
  const handle = createFeishuCardCallback({ readConfig: () => config, appId: () => appId, companyIdentity: () => ({ tenantKey: tenant }),
    now, directory: { resolvePerson: () => person }, processEvent: createFeishuCardEvents(storage),
    receiptFor: () => ({ lead: 'customer', card_app: appId, type: 'first-response-30', owner_id: person.id, batch: 'first-round' }),
    confirm: () => { confirmed++; return { state: 'replied' }; },
    cardFor: (_row, response) => ({ header: { template: response.state === 'replied' ? 'green' : 'red' } }),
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
  const first = await (await handle(request('first'))).json();
  assert.equal(first.card.data.header.template, 'green');
  assert.deepEqual(await (await handle(request('retry'))).json(), first);
  assert.equal(confirmed, 1);
});
