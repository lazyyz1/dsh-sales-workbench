import { createHmac, timingSafeEqual } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { missing, parameters } from './shared.mjs';
import { recordView, viewSnapshot } from './view-audit.mjs';

export const recordingRouteTemplate = '/sales/m-api/customers/:id/recording-media';
export const mobileRecordingPath = /^\/sales\/m-api\/customers\/[A-Za-z0-9_.-]{1,128}\/recording-media$/;
export const mobileScreenshotPath = /^\/sales\/m-api\/customers\/[A-Za-z0-9_.-]{1,128}\/screenshot-media$/;
export const mobileRecordingUploadPath = /^\/sales\/m-api\/customers\/[A-Za-z0-9_.-]{1,128}\/recordings$/;

export function createMediaLinks({ storage, signingKey, now, type, template, parameter, serve }) {
  const ttl = 5 * 60_000;
  const forbidden = () => new RequestError(403, '媒体链接无效或已过期', { code: 'MEDIA_LINK_INVALID' });
  function signature(identity, customerId, resourceId, expires) {
    const payload = [identity.actor.tenantId, identity.session.tokenHash, customerId, resourceId, expires];
    return createHmac('sha256', signingKey()).update(JSON.stringify(payload)).digest('base64url');
  }
  function forCustomer(lead, identity) {
    const expires = Math.min(now() + ttl, identity.session.expiresAt);
    return resourceId => {
      const query = new URLSearchParams({ [parameter]: resourceId, expires, sig: signature(identity, lead.id, resourceId, expires) });
      return template.replace(':id', encodeURIComponent(lead.id)) + '?' + query;
    };
  }
  function open(request, identity, customerId, params) {
    const { [parameter]: resourceId, expires: raw, sig } = parameters(params, [parameter, 'expires', 'sig']);
    const expires = Number(raw), at = now();
    if (!resourceId || !Number.isSafeInteger(expires) || expires <= at || expires > at + ttl ||
        !/^[A-Za-z0-9_-]{43}$/.test(sig ?? '') ||
        !timingSafeEqual(Buffer.from(sig), Buffer.from(signature(identity, customerId, resourceId, expires)))) throw forbidden();
    return viewSnapshot(storage, () => {
      identity.actor.assertCurrent();
      const lead = storage.getCustomer(customerId)?.body;
      const access = identity.customerAccess.snapshot(identity).access(lead);
      if (!access) throw missing();
      const response = serve(request, lead, resourceId, identity.actor.tenantId, identity, access);
      if (response.ok) recordView(storage, identity, customerId, access, type, resourceId, at);
      response.headers.set('x-customer-read-only', String(access.readOnly));
      response.headers.set('x-customer-can-edit', String(access.canEdit));
      return response;
    });
  }
  return { forCustomer, open };
}

export function createRecordingLinks({ storage, recordings, signingKey, now }) {
  const links = createMediaLinks({ storage, signingKey, now, type: 'recording', template: recordingRouteTemplate,
    parameter: 'recordingId', serve: (request, lead, id, tenant) => recordings.customerMedia(request, lead.id, id, tenant) });
  return { open: links.open, list(lead, identity) {
    const url = links.forCustomer(lead, identity);
    return recordings.rowsFor(lead, identity.actor.tenantId).filter(row => !row.revokedAt).map(row => ({
      recordingId: row.id, occurredAt: row.occurredAt, duration: row.duration, mediaUrl: url(row.id),
      ...(row.speakerReviewPending && {speakerReviewPending:true}),
      state: row.state, transcriptVersion: row.transcriptVersion, asrConfigured: recordings.asrConfigured,
    }));
  } };
}

