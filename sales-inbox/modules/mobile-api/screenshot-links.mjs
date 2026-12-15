import { pendingScreenshotMedia, screenshotBatchForRef, screenshotMedia, screenshotMediaRefSql } from '../evidence-guard/screenshot-media.mjs';
import { redactConversationText } from '../../sales-grading.mjs';
import { createMediaLinks } from './recording-links.mjs';
import { DEFAULT_LIMITS } from '../shared/contracts.mjs';

export function createScreenshotLinks({ storage, directory, signingKey, now }) {
  const links = createMediaLinks({ storage, signingKey, now, type: 'screenshot', parameter: 'ref',
    template: '/sales/m-api/customers/:id/screenshot-media',
    serve: (_request, lead, ref, tenant, identity, access) => storage.read(db => ref.startsWith('pending:')
      ? pendingScreenshotMedia(db, directory, lead, ref, identity, access, now())
      : screenshotMedia(db, directory, tenant, lead, ref)) });

  function pendingUrls(lead, identity, row) {
    const meta = JSON.parse(row.upload_json || '{}');
    const duplicates = new Set(meta.duplicateImages ?? []);
    const url = links.forCustomer(lead, identity);
    if (!Array.isArray(meta.originalSlots) && !Array.isArray(meta.duplicateImages)) {
      // Before upload_json, duplicate positions were not kept. Rebuild only
      // links proven by individual draft rows, never guess an omitted slot.
      const legacy = Array(row.file_count).fill(null);
      for (const {imageIndex, imageSlot} of JSON.parse(row.payload_json)) {
        const slot = imageSlot ?? imageIndex;
        if (!Number.isInteger(imageIndex) || imageIndex < 0 || imageIndex >= DEFAULT_LIMITS.screenshotMaxCount ||
            !Number.isInteger(slot) || slot < 0 || slot >= row.file_count) continue;
        legacy[imageIndex] = url('pending:' + row.batch_id + ':' + slot);
      }
      return Array.from(legacy, link => link || null);
    }
    let unique = 0;
    return Array.from({length:row.original_count}, (_, index) => {
      // Old drafts identify skipped positions but not which file they copied.
      // Never associate such a duplicate with the next distinct image.
      const slot = meta.originalSlots ? meta.originalSlots[index] : duplicates.has(index) ? null : unique++;
      if (!Number.isInteger(slot) || slot < 0 || slot >= row.file_count) return null;
      return url('pending:' + row.batch_id + ':' + slot);
    });
  }
  function attach(messages, lead, identity) {
    const url = links.forCustomer(lead, identity);
    for (const message of messages) {
      if (message?.source === 'screenshot_vlm' && screenshotBatchForRef(message.mediaRef)) {
        message.imageUrl = url(message.mediaRef);
      }
    }
  }
  function events(lead, identity) {
    return storage.read(db => {
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='evidence_messages'").get()) return [];
      const rows = db.prepare(`SELECT source,${screenshotMediaRefSql(db)} AS mediaRef,occurred_at AS at,content,direction FROM evidence_messages
        WHERE tenant_key=? AND corp_id=? AND customer_id=? AND source='screenshot_vlm' AND revoked_at IS NULL
        ORDER BY occurred_at DESC,id DESC LIMIT 20`).all(identity.actor.tenantId, lead.wecom.corpId, lead.id);
      attach(rows, lead, identity);
      return rows.map(({ at, content, direction, imageUrl }) => ({ type: '截图', source: 'screenshot_vlm', at,
        direction, text: redactConversationText(content), ...(imageUrl && { imageUrl }) }));
    });
  }
  return { open: links.open, attach, events, pendingUrls };
}
