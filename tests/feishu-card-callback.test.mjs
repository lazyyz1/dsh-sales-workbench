import assert from 'node:assert/strict';
import test from 'node:test';
import { createFeishuCardCallback, feishuCardPath } from '../sales-inbox/feishu-card-callback.mjs';
import { createFeishuCardEvents } from '../sales-inbox/store/feishu-card-events.mjs';
import { fakeClock, memoryStorage, signedEventRequest } from './fixtures/feishu-bot-offline.mjs';

test('signed legacy first-response & followup-response card clicks return retired toast with zero writes and keep auth/shape checks', async t => {
  const storage = memoryStorage(t);
  const { now } = fakeClock();
  const tenant = 'tenant', appId = 'cli_bot';
  const encryptKey = 'card-encrypt', verificationToken = 'card-verify';
  let touched = 0;
  const cardEvents = createFeishuCardEvents(storage);
  const handle = createFeishuCardCallback({
    readConfig: () => ({ notify: { cardCallback: { enabled: true, encryptKey, verificationToken } } }),
    appId: () => appId,
    companyIdentity: () => ({ tenantKey: tenant }),
    now,
    directory: { resolvePerson: () => { touched++; return null; } },
    processEvent: (...args) => { touched++; return cardEvents(...args); },
    receiptFor: () => { touched++; return null; },
    confirm: () => { touched++; return {}; },
    confirmFollowup: () => { touched++; return {}; },
    cardFor: () => { touched++; return {}; },
  });
  const makeRequest = (bodyObj, nonce = 'n1') => {
    const raw = Buffer.from(JSON.stringify(bodyObj));
    const signed = signedEventRequest(raw, { at: now(), encryptKey, nonce });
    return new Request('https://local.invalid' + feishuCardPath, { method: 'POST', body: raw, headers: signed.headers });
  };
  for (const action of ['first-response', 'followup-response']) {
    const res = await handle(makeRequest({
      schema: '2.0',
      header: { event_id: 'evt-' + action, token: verificationToken, app_id: appId, tenant_key: tenant, event_type: 'card.action.trigger' },
      event: { operator: { tenant_key: tenant, open_id: 'ou_card' }, action: { value: { action, customerId: 'customer' } }, context: { open_message_id: 'om_card' } },
    }, 'nonce-' + action));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { toast: { type: 'info', content: '响应考核已下线' } });
  }
  assert.equal(touched, 0);
  assert.equal(storage.read(db => db.prepare('SELECT count(*) AS n FROM feishu_card_events').get().n), 0);

  // Shape/event_id and outer auth checks remain enforced
  await assert.rejects(handle(makeRequest({
    schema: '2.0',
    header: { event_id: 'evt-bad-msg', token: verificationToken, app_id: appId, tenant_key: tenant, event_type: 'card.action.trigger' },
    event: { operator: { tenant_key: tenant, open_id: 'ou_card' }, action: { value: { action: 'first-response', customerId: 'customer' } }, context: { open_message_id: 'bad' } },
  }, 'bad-msg')), { status: 400 });
  await assert.rejects(handle(makeRequest({
    schema: '2.0',
    header: { token: verificationToken, app_id: appId, tenant_key: tenant, event_type: 'card.action.trigger' },
    event: { operator: { tenant_key: tenant, open_id: 'ou_card' }, action: { value: { action: 'first-response', customerId: 'customer' } }, context: { open_message_id: 'om_card' } },
  }, 'no-evid')), { status: 400 });
  await assert.rejects(handle(makeRequest({
    schema: '2.0',
    header: { event_id: 'evt-bad-tok', token: 'wrong', app_id: appId, tenant_key: tenant, event_type: 'card.action.trigger' },
    event: { operator: { tenant_key: tenant, open_id: 'ou_card' }, action: { value: { action: 'first-response', customerId: 'customer' } }, context: { open_message_id: 'om_card' } },
  }, 'bad-tok')), { status: 403 });
});

test('WS callback handles legacy response cards without DB writes while preserving redline-resolve', async t => {
  const storage = memoryStorage(t);
  const { now } = fakeClock();
  const tenant = 'tenant', appId = 'cli_bot';
  let touched = 0;
  let redlineResolved = null;
  const handle = createFeishuCardCallback({
    readConfig: () => ({ notify: {} }),
    appId: () => appId,
    companyIdentity: () => ({ tenantKey: tenant }),
    now,
    processEvent: createFeishuCardEvents(storage),
    receiptFor: () => { touched++; return null; },
    confirm: () => { touched++; return {}; },
    confirmFollowup: () => { touched++; return {}; },
    onRedlineResolve: cmd => { redlineResolved = cmd; return { ok: true }; },
  });
  const payload = (eventId, action, extra = {}, msgId = 'om_card') => ({
    schema: '2.0',
    header: { event_id: eventId, app_id: appId, tenant_key: tenant, event_type: 'card.action.trigger' },
    event: { operator: { tenant_key: tenant, open_id: 'ou_owner' }, action: { value: { action, customerId: 'customerA', ...extra } }, context: { open_message_id: msgId } },
  });
  assert.deepEqual(handle.handleWs(payload('ev-first', 'first-response')), { toast: { type: 'info', content: '响应考核已下线' } });
  assert.deepEqual(handle.handleWs(payload('ev-follow', 'followup-response')), { toast: { type: 'info', content: '响应考核已下线' } });
  assert.equal(touched, 0);
  assert.equal(storage.read(db => db.prepare('SELECT count(*) AS n FROM feishu_card_events').get().n), 0);

  // redline-resolve still works and uses processEvent normally
  const redlineRes = handle.handleWs(payload('ev-redline', 'redline-resolve', {
    alertId: 'RA-1', expectedVersion: 1, expectedEvidenceVersion: 1, decision: 'confirm',
  }, 'om_redline'));
  assert.deepEqual(redlineRes, { toast: { type: 'success', content: '已记录红线处置' } });
  assert.equal(redlineResolved.alertId, 'RA-1');
  assert.equal(storage.read(db => db.prepare('SELECT count(*) AS n FROM feishu_card_events').get().n), 1);
});
