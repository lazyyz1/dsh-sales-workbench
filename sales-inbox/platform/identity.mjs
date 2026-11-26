import { RequestError } from '../core/request-error.mjs';

export const feishuOpenTable = `CREATE TABLE people_feishu (
  open_id TEXT NOT NULL, tenant TEXT NOT NULL, app_id TEXT NOT NULL,
  person_id TEXT NOT NULL REFERENCES people(id), PRIMARY KEY (tenant, app_id, open_id),
  UNIQUE (person_id, tenant, app_id)
)`;

export function ensureFeishuKeys(db, peopleTable) {
  const scopedTables = `CREATE TABLE IF NOT EXISTS people_feishu_union (
    provider_id TEXT NOT NULL, union_id TEXT NOT NULL, person_id TEXT NOT NULL REFERENCES people(id),
    PRIMARY KEY (provider_id, union_id)
  );
  CREATE TABLE IF NOT EXISTS people_feishu_user (
    tenant TEXT NOT NULL, user_id TEXT NOT NULL, person_id TEXT NOT NULL REFERENCES people(id),
    PRIMARY KEY (tenant, user_id)
  );`;
  const legacy = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'people'").get().sql
    .includes('feishu_open_id TEXT UNIQUE');
  if (legacy) {
    if (db.isTransaction) throw new Error('飞书身份升级须在初始化事务前执行');
    db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
    try {
      db.exec(peopleTable.replace('IF NOT EXISTS people', 'people_m3'));
      db.exec(`INSERT INTO people_m3 SELECT id, name, role, status, feishu_tenant, feishu_app_id, feishu_open_id,
        feishu_union_id, feishu_user_id, wecom_corp_id, wecom_user_id, created_at, updated_at, wecom_binding_status FROM people ORDER BY rowid;
        DROP TABLE people; ALTER TABLE people_m3 RENAME TO people;
        ALTER TABLE people_feishu RENAME TO people_feishu_legacy;
        ${feishuOpenTable};
        INSERT INTO people_feishu SELECT open_id, tenant, app_id, person_id FROM people_feishu_legacy;
        DROP TABLE people_feishu_legacy;
        ${scopedTables}
        INSERT INTO people_feishu_union SELECT 'tenant:' || feishu_tenant, feishu_union_id, id
          FROM people WHERE feishu_union_id IS NOT NULL AND feishu_tenant IS NOT NULL;
        INSERT INTO people_feishu_user SELECT feishu_tenant, feishu_user_id, id
          FROM people WHERE feishu_user_id IS NOT NULL AND feishu_tenant IS NOT NULL;`);
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('飞书身份升级发现孤立人员记录');
      db.exec('COMMIT');
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK');
      db.exec('PRAGMA foreign_keys = ON');
    }
  } else db.exec(scopedTables);
}

export const feishuProvider = (tenant, provider) => provider || 'tenant:' + tenant;

export function feishuKeys({ tenantKey, appId, openId, providerId, unionId, userId }) {
  return [
    ['people_feishu', ['tenant', 'app_id', 'open_id'], [tenantKey, appId, openId]],
    ...(/^on_[A-Za-z0-9_-]{1,125}$/.test(unionId || '') ?
      [['people_feishu_union', ['provider_id', 'union_id'], [feishuProvider(tenantKey, providerId), unionId]]] : []),
    ...(/^[A-Za-z0-9_.@-]{1,128}$/.test(userId || '') ?
      [['people_feishu_user', ['tenant', 'user_id'], [tenantKey, userId]]] : []),
  ];
}

export function lookupFeishu(db, [table, columns, values]) {
  return db.prepare(`SELECT person_id FROM ${table} WHERE ${columns.map(column => column + ' = ?').join(' AND ')}`)
    .get(...values)?.person_id;
}

export function writeFeishuKey(db, key, id) {
  const [table, columns, values] = key;
  const existing = lookupFeishu(db, key);
  if (existing && existing !== id) throw new RequestError(409, '飞书身份已绑定到其他人员，请人工核对');
  if (!existing) db.prepare(`INSERT INTO ${table} (${[...columns, 'person_id'].join(',')}) VALUES (${[...values, id].map(() => '?').join(',')})`)
    .run(...values, id);
}
