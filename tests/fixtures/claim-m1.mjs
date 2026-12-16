import { join } from 'node:path';
import { openIntakeDatabase } from '../../sales-inbox/modules/intake-master/schema.mjs';
import { createIntakeStore } from '../../sales-inbox/modules/intake-master/store.mjs';
import { relationKey } from '../../sales-inbox/modules/shared/contracts.mjs';

export function scanFixture(folder, corpId, members, now = Date.now, skipped = new Set()) {
  const file = join(folder, 'intake-master.sqlite');
  const db = openIntakeDatabase(file);
  try {
    const store = createIntakeStore(db, { now });
    store.upsertCorp({ corpId });
    const seen = new Set();
    for (const [followUserId, ids] of Object.entries(members)) for (const externalId of ids) {
      const eventKey = relationKey(corpId, externalId, followUserId);
      seen.add(eventKey);
      if (!store.getRelation(corpId, externalId, followUserId))
        store.recordRelationEvent({ eventKey, type: 'added', corpId, externalId, followUserId,
          occurredAt: now(), enteredAt: now(), addWay: 16 });
    }
    store.finishScan(corpId, store.watermark(), seen, [], skipped, new Set([...Object.keys(members), ...skipped]));
    return file;
  } finally { db.close(); }
}
