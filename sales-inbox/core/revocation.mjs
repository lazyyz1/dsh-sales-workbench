import { RequestError } from './request-error.mjs';

export function revokeDevice(row, time) {
  const { signingKey, code, nonce, ...metadata } = row;
  return { ...metadata, revokedAt: row.revokedAt ?? time, lastSuccessAt: null, verifiedState: false };
}

export function createRevocationService(storage, now, audit) {
  const sessions = storage.doc('sales-accounts');
  const sessionLimits = storage.doc('sales-session-limits');
  const devices = storage.doc('collector-devices');

  function protectAdmin(db, person, replacement = []) {
    if (person.status !== 'active') return;
    const rows = db.prepare(`SELECT p.*, a.roles, EXISTS(SELECT 1 FROM employee_wecom_accounts w WHERE w.employee_id=p.id AND w.status='active' AND w.binding_status='verified') AS verified FROM people p LEFT JOIN people_access a ON a.person_id = p.id
      WHERE p.status = 'active' AND p.sales_removed=0`).all();
    const privileges = row => row?.roles ? JSON.parse(row.roles).filter(role => ['boss', 'platform_admin'].includes(role)) :
      row?.role === 'admin' ? ['boss', 'platform_admin'] : [];
    const current = rows.find(row => row.id === person.id);
    for (const role of privileges(current)) {
      if (replacement.includes(role)) continue;
      const another = rows.some(row => row.id !== person.id && row.feishu_open_id && privileges(row).includes(role) &&
        (row.roles || row.verified));
      if (!another) throw new RequestError(409, '请先保留另一位可登录的对应管理员');
    }
  }

  function revoke(person, actorId, type, detail, change, account) {
    return storage.transaction(() => storage.read(db => {
      const time = now();
      const at = new Date(time).toISOString();
      if (['disable', 'wecom-directory', 'unbind'].includes(type)) protectAdmin(db, person);
      change(db, at);
      sessions.delete(person.id);
      sessionLimits.delete(person.id);
      for (const [id, row] of devices.entries()) {
        if (row.personId === person.id && (!account || row.corpId === account.corpId && row.userId === account.userId)) {
          devices.set(id, revokeDevice(row, time));
        }
      }
      audit(db, person.id, actorId, type, at, { ...detail, credentialsRevoked: true });
    }));
  }

  return { revoke, protectAdmin };
}
