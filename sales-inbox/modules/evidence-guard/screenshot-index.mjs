// 一个槽位只对应一份原图。确认、撤销和过期状态仍以批次与证据为准。
// 调用方在同一 BEGIN IMMEDIATE 中查询、预占和检查准入，事务外才写文件。
export function createScreenshotIndex(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS screenshot_image_index (
    batch_id TEXT NOT NULL, slot INTEGER NOT NULL, hash TEXT NOT NULL,
    tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    person_id TEXT NOT NULL, binding_id TEXT NOT NULL, reserved_until INTEGER,
    PRIMARY KEY(batch_id,slot)
  );
  CREATE INDEX IF NOT EXISTS screenshot_image_lookup ON screenshot_image_index(tenant_key,hash);
  CREATE INDEX IF NOT EXISTS screenshot_reservations ON screenshot_image_index(reserved_until)
    WHERE reserved_until IS NOT NULL;
  CREATE TRIGGER IF NOT EXISTS screenshot_remove_index AFTER DELETE ON pending_screenshot_batches
  BEGIN DELETE FROM screenshot_image_index WHERE batch_id=old.batch_id; END;`);

  const backfill = db.prepare(`INSERT OR IGNORE INTO screenshot_image_index
    SELECT p.batch_id,h.key,h.value,p.tenant_key,p.corp_id,p.customer_id,p.person_id,p.binding_id,NULL
    FROM pending_screenshot_batches p,json_each(p.image_hashes_json) h
    WHERE h.type='text' AND (? IS NULL OR p.batch_id=?)
      AND NOT EXISTS (SELECT 1 FROM screenshot_image_index old WHERE old.batch_id=p.batch_id AND old.slot=h.key)`);
  backfill.run(null, null);
  const matches = db.prepare(`SELECT i.batch_id,i.customer_id,i.corp_id,i.person_id,i.binding_id,
    CASE WHEN p.confirmed_at IS NOT NULL THEN 'confirmed_duplicate'
      WHEN p.batch_id IS NOT NULL THEN 'pending_duplicate' ELSE 'inflight_duplicate' END AS state
    FROM screenshot_image_index i
    LEFT JOIN pending_screenshot_batches p ON p.batch_id=i.batch_id
    LEFT JOIN confirmed_screenshot_batches b ON b.batch_id=i.batch_id
    WHERE i.tenant_key=? AND i.hash=? AND (
      (p.batch_id IS NULL AND i.reserved_until IS NOT NULL AND i.reserved_until > ?) OR
      (p.tenant_key=i.tenant_key AND p.customer_id=i.customer_id AND p.corp_id=i.corp_id
        AND p.person_id=i.person_id AND p.binding_id=i.binding_id AND p.discarding_at IS NULL AND
        json_extract(p.image_hashes_json,'$['||i.slot||']')=i.hash AND (
        (p.confirmed_at IS NULL AND p.expires_at>?) OR
        (p.confirmed_at IS NOT NULL AND b.revoked_at IS NULL AND b.person_id=i.person_id
          AND b.binding_id=i.binding_id AND b.tenant_id=i.tenant_key AND b.corp_id=i.corp_id AND b.customer_id=i.customer_id
          AND EXISTS (SELECT 1 FROM json_each(b.evidence_ids_json) r JOIN evidence_messages e ON e.id=r.value
            WHERE e.tenant_key=i.tenant_key AND e.corp_id=i.corp_id AND e.customer_id=i.customer_id
              AND e.revoked_at IS NULL AND e.source='screenshot_vlm'
              AND CASE WHEN json_type(p.payload_json,'$.imageSlots')='array'
                THEN json_extract(p.payload_json,'$.imageSlots['||r.key||']')=i.slot
                ELSE json_array_length(p.image_hashes_json)=1 END))
      ))) ORDER BY i.rowid DESC`);
  const insert = db.prepare('INSERT INTO screenshot_image_index VALUES (?,?,?,?,?,?,?,?,?)');
  const release = db.prepare('DELETE FROM screenshot_image_index WHERE batch_id=? AND reserved_until IS NOT NULL');
  const finish = db.prepare('UPDATE screenshot_image_index SET reserved_until=NULL WHERE batch_id=?');
  function lookup(actor, context, hash, now, canRead) {
    const candidates = matches.all(context.tenantKey, hash, now, now);
    const local = candidates.filter(row => row.customer_id === context.customerId && row.corp_id === context.corpId &&
      row.person_id === actor.personId);
    const own = local.filter(row => row.binding_id === actor.bindingId);
    const hit = own.find(row => row.state === 'inflight_duplicate') ?? own[0] ?? local[0];
    // 冲突只供服务端阻断免确认。可展示的警告仍限有权读取的已确认记录。
    const conflicts = candidates.filter(row => row.batch_id !== context.batchId &&
      (row.customer_id !== context.customerId || row.corp_id !== context.corpId));
    const crossCustomerWarning = conflicts.some(row =>
      row.state === 'confirmed_duplicate' && canRead?.(actor, row.customer_id, row.corp_id));
    const alreadyUploaded = own.some(row => row.state === 'confirmed_duplicate');
    return { hit, sameBinding: !hit || hit.binding_id === actor.bindingId,
      crossCustomerConflict: conflicts.length > 0, crossCustomerWarning, alreadyUploaded };
  }
  return {
    lookup,
    backfill: id => backfill.run(id, id),
    reserve(actor, batch, hashes, at) {
      hashes.forEach((hash, slot) => insert.run(batch.batchId, slot, hash, batch.tenantKey, batch.corpId,
        batch.customerId, actor.personId, actor.bindingId, at + 300_000));
    },
    expire: at => db.prepare('DELETE FROM screenshot_image_index WHERE reserved_until<=?').run(at),
    release: id => release.run(id),
    finish: id => finish.run(id),
    recoverJobs() {
      // 只有持有调度锁的 Core 启动时才清理落盘中断的预占，持久化队列不受租期影响。
      db.exec(`DELETE FROM screenshot_image_index WHERE reserved_until IS NOT NULL;
        INSERT OR IGNORE INTO screenshot_image_index
          SELECT j.batch_id,h.key,h.value,j.tenant_key,j.corp_id,j.customer_id,j.person_id,j.binding_id,9007199254740991
          FROM screenshot_jobs j,json_each(j.input_json,'$.batch.hashes') h WHERE j.state!='failed';`);
    },
    queued(batch) {
      const saved = db.prepare('UPDATE screenshot_image_index SET reserved_until=? WHERE batch_id=?')
        .run(Number.MAX_SAFE_INTEGER, batch.batchId);
      if (saved.changes !== batch.hashes.length) throw new Error('截图预占已过期');
    },
  };
}
