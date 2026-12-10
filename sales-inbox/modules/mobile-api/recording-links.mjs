import { createHmac, timingSafeEqual } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { missing, parameters } from './shared.mjs';
import { recordView, viewSnapshot } from './view-audit.mjs';

export const recordingRouteTemplate = '/sales/m-api/customers/:id/recording-media';
export const mobileRecordingPath = /^\/sales\/m-api\/customers\/[A-Za-z0-9_.-]{1,128}\/recording-media$/;

export function createRecordingLinks({ storage, recordings, signingKey, now }) {
  const ttl = 5 * 60_000;
  const forbidden = () => new RequestError(403, '录音链接无效或已过期', { code: 'MEDIA_LINK_INVALID' });
  function signature(identity, customerId, recordingId, expires) {
    const payload = [identity.actor.tenantId, identity.session.tokenHash, customerId, recordingId, expires];
    return createHmac('sha256', signingKey()).update(JSON.stringify(payload)).digest('base64url');
  }
  function list(lead, identity) {
    const expires = Math.min(now() + ttl, identity.session.expiresAt);
    return recordings.rowsFor(lead, identity.actor.tenantId).filter(row => !row.revokedAt).map(row => {
      const query = new URLSearchParams({ recordingId: row.id, expires, sig: signature(identity, lead.id, row.id, expires) });
      return { recordingId: row.id, occurredAt: row.occurredAt, duration: row.duration,
        mediaUrl: recordingRouteTemplate.replace(':id', encodeURIComponent(lead.id)) + '?' + query };
    });
  }
  function open(request, identity, customerId, params) {
    const { recordingId, expires: raw, sig } = parameters(params, ['recordingId', 'expires', 'sig']);
    const expires = Number(raw), at = now();
    if (!recordingId || !Number.isSafeInteger(expires) || expires <= at || expires > at + ttl ||
        !/^[A-Za-z0-9_-]{43}$/.test(sig ?? '') ||
        !timingSafeEqual(Buffer.from(sig), Buffer.from(signature(identity, customerId, recordingId, expires)))) throw forbidden();
    return viewSnapshot(storage, identity, () => {
      identity.actor.assertCurrent();
      const lead = storage.getCustomer(customerId)?.body;
      const access = identity.customerAccess.snapshot(identity).access(lead);
      if (!access || !lead.crmV2) throw missing();
      const response = recordings.customerMedia(request, customerId, recordingId, identity.actor.tenantId);
      if (response.ok) recordView(storage, identity, customerId, access, 'recording', recordingId, at);
      response.headers.set('x-customer-read-only', String(access.readOnly));
      response.headers.set('x-customer-can-edit', String(access.canEdit));
      return response;
    });
  }
  return { list, open };
}

