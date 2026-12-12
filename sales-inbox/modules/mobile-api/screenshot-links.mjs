import { screenshotBatchForRef, screenshotMedia, screenshotMediaRefSql } from '../evidence-guard/screenshot-media.mjs';
import { redactConversationText } from '../../sales-grading.mjs';
import { createMediaLinks } from './recording-links.mjs';

export function createScreenshotLinks({ storage, directory, signingKey, now }) {
  const links = createMediaLinks({ storage, signingKey, now, type: 'screenshot', parameter: 'ref',
    template: '/sales/m-api/customers/:id/screenshot-media',
    serve: (_request, lead, ref, tenant) => storage.read(db => screenshotMedia(db, directory, tenant, lead, ref)) });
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
  return { open: links.open, attach, events };
}
