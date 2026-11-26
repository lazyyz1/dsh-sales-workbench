import { RequestError } from './request-error.mjs';

export function revokeDevice(row, time) {
  const { signingKey, code, nonce, ...metadata } = row;
  return { ...metadata, revokedAt: row.revokedAt ?? time, lastSuccessAt: null, verifiedState: false };
}

export function createRevocationService(storage, now, audit) {
  const sessions = storage.doc('sales-accounts');
  const devices = storage.doc('collector-devices');

  function protectAdmin(db, person) {
    if (person.role !== 'admin' || person.status !== 'active') return;
    const another = db.prepare(`SELECT 1 FROM people WHERE id <> ? AND role = 'admin' AND status = 'active'
      AND wecom_user_id IS NOT NULL AND coalesce(wecom_binding_status, 'verified') = 'verified'`).get(person.id);
    if (!another) throw new RequestError(409, '请先保留另一位已绑定企微的管理员');
  }

  function revoke(person, actorId, type, detail, change) {
    return storage.transaction(() => storage.read(db => {
      const time = now();
      const at = new Date(time).toISOString();
      if (['disable', 'wecom-directory', 'unbind'].includes(type)) protectAdmin(db, person);
      change(db, at);
      sessions.delete(person.id);
      for (const [id, row] of devices.entries()) {
        if (row.personId === person.id) devices.set(id, revokeDevice(row, time));
      }
      audit(db, person.id, actorId, type, at, { ...detail, credentialsRevoked: true });
    }));
  }

  return { revoke, protectAdmin };
}
