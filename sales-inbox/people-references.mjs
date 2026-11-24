import { hasTable, tableColumns } from './customer-identity-db.mjs';

const identityFields = new Set(['id', 'owner', 'ownerId', 'owner_id', 'employee', 'employeeId', 'personId', 'by',
  'businessOwner', 'recordedBy', 'revokedBy', 'confirmedBy', 'actedBy', 'acted_by', 'editedBy', 'createdBy',
  'updatedBy', 'senderOwnerId', 'fromOwner', 'toOwner', 'initialOwnerId', 'wecomOwnerId', 'recipient', 'publishedBy',
  'actor']);
const compositeFields = new Set(['businessKey', 'syncKey', 'key', 'lead', '同步键']);
const ownerKey = /^(.*[|:])((?:feishu-[a-f0-9]{32}|wecom-[a-f0-9]{24}|P-[\w-]+))$/;
const quote = name => '"' + name.replaceAll('"', '""') + '"';

export function personKey(value, map) {
  if (map.has(value)) return map.get(value);
  if (typeof value !== 'string') return value;
  const match = ownerKey.exec(value);
  if (match) return match[1] + (map.get(match[2]) || match[2]);
  if (value.startsWith('["')) {
    let pair;
    try { pair = JSON.parse(value); } catch { return value; }
    if (Array.isArray(pair) && pair.length === 2 && map.has(pair[1])) return JSON.stringify([pair[0], map.get(pair[1])]);
  }
  return value;
}

export function rewritePeople(value, map, field, recipients) {
  if (typeof value === 'string') return identityFields.has(field) ? map.get(value) ?? value
    : compositeFields.has(field) ? personKey(value, map) : value;
  if (Array.isArray(value)) return value.map(row => rewritePeople(row, map, field, recipients));
  if (!value || typeof value !== 'object') return value;
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    const nextKey = key === 'manager' ? key : personKey(key, map);
    const recipient = key === 'wecomNotice' && recipients?.get(item?.memberId);
    const next = recipient ? { type: item.type, recipient } : rewritePeople(item, map, key, recipients);
    if (Object.hasOwn(output, nextKey) && JSON.stringify(output[nextKey]) !== JSON.stringify(next)) {
      throw new Error('人员合并后存在冲突的业务键，请先核对原记录');
    }
    Object.defineProperty(output, nextKey, { value: next, enumerable: true, configurable: true, writable: true });
  }
  return output;
}

const chatColumns = {
  local_chats: ['owner'], local_chat_messages: ['owner'], local_chat_revisions: ['owner'],
  employee_chat_sources: ['employee'], employee_chat_active: ['employee'], employee_chat_threads: ['owner'],
  employee_chat_leads: ['owner', 'body'], employee_chat_batches: ['receipt'],
  employee_chat_claims: ['owner', 'acted_by', 'legacy', 'suggestions'],
  employee_chat_claim_events: ['body'], employee_chat_legacy_links: ['owner'],
  employee_collection: ['employee', 'owner'],
  wecom_notifications: ['recipient', 'lead'],
  wecom_notification_identity_history: ['recipient', 'lead', 'body'],
};
const jsonColumns = new Set(['body', 'receipt', 'legacy', 'suggestions']);

export function rekeyPeopleRows(db, map, { recipientMap = map } = {}) {
  for (const [table, fields] of Object.entries(chatColumns)) {
    if (!hasTable(db, table)) continue;
    const existing = tableColumns(db, table);
    const columns = fields.filter(column => existing.has(column));
    if (!columns.length) continue;
    const select = db.prepare(`SELECT rowid, ${columns.map(quote).join(', ')} FROM ${quote(table)}`);
    const update = db.prepare(`UPDATE ${quote(table)} SET ${columns.map(column => quote(column) + ' = ?').join(', ')} WHERE rowid = ?`);
    for (const row of select.all()) {
      const values = columns.map(column => {
        const value = row[column];
        if (value == null) return value;
        if (column === 'recipient') return recipientMap.get(value) ?? map.get(value) ?? value;
        if (jsonColumns.has(column)) {
          const parsed = JSON.parse(value);
          const next = JSON.stringify(rewritePeople(parsed, map));
          return next === JSON.stringify(parsed) ? value : next;
        }
        return personKey(value, map);
      });
      if (columns.some((column, index) => row[column] !== values[index])) update.run(...values, row.rowid);
    }
  }
}
