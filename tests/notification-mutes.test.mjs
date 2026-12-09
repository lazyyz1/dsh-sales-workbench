import assert from 'node:assert/strict';
import test from 'node:test';
import { updateNotificationSettings } from '../sales-inbox/core/notifications.mjs';
const at = (time = '10:00') => Date.parse('2026-11-28T' + time + ':00+08:00');
const iso = time => new Date(at(time)).toISOString();
test('settings save validates bot configuration without taking mute rows or changing deliveryEnabledAt', () => {
  const prior = { notify: { enabled: true, channel: 'feishu', enabledAt: iso('08:00'), deliveryEnabledAt: iso('08:30'),
    feishu: { chatId: 'oc_alerts' } } };
  const next = updateNotificationSettings(prior, { botMode: 'ws', botAiMode: 'deepseek', botOpenId: 'ou_bot',
    botAllowDm: true, botRequireGlobalConfirmation: true, mutes: [{ mutedUntil: iso('10:00') }] }, at());
  assert.equal(next.notify.deliveryEnabledAt, iso('08:30'));
  assert.deepEqual(next.notify.bot, { mode: 'ws', aiMode: 'deepseek', botOpenId: 'ou_bot', allowDm: true, requireGlobalConfirmation: true,
    enabledAt: iso('10:00') });
  assert.equal(next.notify.mutes, undefined);
  assert.throws(() => updateNotificationSettings(prior, { botAllowDm: 'true' }, at()), { code: 'INVALID_NOTIFY' });
});
