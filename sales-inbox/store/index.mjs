import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { entriesFor, files, isSingle, readLegacyJson, singletonKey } from './layout.mjs';
import { migrateJsonToSqlite } from './migrate.mjs';
import { connect, databaseName, immediate, insertCustomer, putDocument } from './schema.mjs';

const stores = new Map();
const legacyNames = new Map(Object.entries(files).map(([file, namespace]) => [namespace, file]));
const decode = row => row && { ...row, body: JSON.parse(row.body) };

export class WorkbenchStorageError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function createWorkbench(folder, migrationError) {
  const filename = join(folder, databaseName);
  let activeDb;
  const unavailable = () => new WorkbenchStorageError(503, '工作台迁移失败，当前为只读模式。请核对服务端迁移日志。');
  function runOn(db, work) {
    const previous = activeDb;
    activeDb = db;
    try { return work(); } finally { activeDb = previous; }
  }
  function read(query) {
    if (activeDb) return query(activeDb);
    const db = connect(filename, true);
    try { return query(db); } finally { db.close(); }
  }
  function transaction(work) {
    if (migrationError) throw unavailable();
    if (activeDb?.isTransaction) return work();
    const db = connect(filename);
    try { return immediate(db, () => runOn(db, work)); } finally { db.close(); }
  }

  function legacyFile(name, fallback) {
    const path = join(folder, name);
    try { return existsSync(path) ? readLegacyJson(path) : fallback; }
    catch (error) {
      console.error('[sales-inbox] 只读模式无法读取 ' + name + '：' + error.message);
      return fallback;
    }
  }
  function listCustomers({ ownerId } = {}) {
    if (migrationError) {
      const single = legacyFile('lead.json', null);
      const leads = legacyFile('leads.json', single?.id ? [single] : []);
      return (Array.isArray(leads) ? leads : []).filter(lead => lead?.id &&
        (ownerId === undefined || (lead.owner?.id ?? null) === ownerId))
        .map(body => ({ id: body.id, owner_id: body.owner?.id ?? null, version: 0, body }));
    }
    return read(db => (ownerId === undefined ? db.prepare('SELECT * FROM customers ORDER BY rowid').all()
      : db.prepare('SELECT * FROM customers WHERE owner_id IS ? ORDER BY rowid').all(ownerId)).map(decode));
  }
  function getCustomer(id) {
    return migrationError ? listCustomers().find(row => row.id === id)
      : read(db => decode(db.prepare('SELECT * FROM customers WHERE id = ?').get(id)));
  }
  function addCustomer(body) {
    return transaction(() => {
      if (getCustomer(body.id)) throw new WorkbenchStorageError(409, '客户已存在，请刷新后重试');
      insertCustomer(activeDb, body);
      return getCustomer(body.id);
    });
  }
  function updateCustomer(id, mutate, { expectedVersion } = {}) {
    return transaction(() => {
      const current = getCustomer(id);
      if (!current || (expectedVersion !== undefined && expectedVersion !== current.version)) {
        throw new WorkbenchStorageError(current || expectedVersion !== undefined ? 409 : 404,
          current || expectedVersion !== undefined ? '客户资料已更新，请刷新后重试' : '找不到该客户');
      }
      const next = mutate(current.body);
      if (!next || next.id !== id || typeof next.then === 'function') throw new TypeError('客户更新必须同步返回同一客户');
      activeDb.prepare('UPDATE customers SET body = ?, owner_id = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(next), next.owner?.id ?? null, new Date().toISOString(), id);
      return getCustomer(id);
    });
  }

  function doc(namespace) {
    function entries() {
      if (!migrationError) return read(db => db.prepare('SELECT key, body FROM documents WHERE namespace = ? ORDER BY rowid')
        .all(namespace).map(row => [row.key, JSON.parse(row.body)]));
      const name = legacyNames.get(namespace);
      if (!name || name === 'leads.json') return [];
      const data = legacyFile(name);
      if (data === undefined) return [];
      try { return entriesFor(name, data); }
      catch (error) {
        console.error('[sales-inbox] 只读模式无法读取 ' + name + '：' + error.message);
        return [];
      }
    }
    const get = key => migrationError ? entries().find(([id]) => id === key)?.[1] : read(db => {
      const row = db.prepare('SELECT body FROM documents WHERE namespace = ? AND key = ?').get(namespace, key);
      return row && JSON.parse(row.body);
    });
    const set = (key, value) => transaction(() => putDocument(activeDb, namespace, key, value));
    return {
      get, set, entries,
      update(key, mutate) {
        return transaction(() => {
          const value = mutate(get(key));
          if (value !== undefined) {
            if (typeof value?.then === 'function') throw new TypeError('文档更新必须同步完成');
            set(key, value);
          }
          return value;
        });
      },
      delete: key => transaction(() => activeDb.prepare('DELETE FROM documents WHERE namespace = ? AND key = ?').run(namespace, key)),
    };
  }

  function readFile(name, fallback) {
    if (!Object.hasOwn(files, name)) throw new Error('未知工作台业务文件：' + name);
    if (migrationError) return legacyFile(name, fallback);
    if (name === 'leads.json') return listCustomers().map(row => row.body);
    const namespace = files[name];
    const data = doc(namespace);
    if (isSingle(namespace)) {
      const value = data.get(singletonKey);
      return value === undefined ? fallback : value;
    }
    const entries = data.entries();
    if (entries.length === 1 && entries[0][0] === singletonKey && entries[0][1] === null &&
        name === 'customer-dossier-target.json') return null;
    return entries.length ? Object.fromEntries(entries) : fallback;
  }
  function writeFile(name, value) {
    if (!Object.hasOwn(files, name) || name === 'leads.json') throw new Error('无法按文档写入业务文件：' + name);
    const data = doc(files[name]);
    return transaction(() => {
      const next = new Map(entriesFor(name, value));
      for (const [key] of data.entries()) if (!next.has(key)) data.delete(key);
      for (const [key, value] of next) data.set(key, value);
    });
  }
  return { filename, readOnly: Boolean(migrationError), migrationError, unavailable, runOn, transaction, doc,
    getCustomer, listCustomers, insertCustomer: addCustomer, updateCustomer, readFile, writeFile };
}

export function initializeWorkbench(folder, { log = console.error } = {}) {
  folder = resolve(folder);
  const previous = stores.get(folder);
  if (previous && !previous.readOnly) return previous;
  let failure;
  try { migrateJsonToSqlite(folder, { apply: true }); }
  catch (error) {
    failure = error;
    log('[sales-inbox] SQLite 迁移失败，使用旧数据只读启动：' + error.message);
  }
  const workbench = createWorkbench(folder, failure);
  stores.set(folder, workbench);
  return workbench;
}

export function workbenchFor(folder) {
  return stores.get(resolve(folder)) || initializeWorkbench(folder);
}

export function storeLead(storage, id, mutate) {
  return storage.transaction(() => {
    const current = storage.getCustomer(id);
    const next = mutate(current?.body);
    if (next === undefined) return current?.body;
    if (next.id !== id) throw new TypeError('客户 ID 与目标不符');
    return (current ? storage.updateCustomer(id, () => next) : storage.insertCustomer(next)).body;
  });
}

export function businessFile(file) {
  const name = basename(file);
  const workbench = () => workbenchFor(dirname(file));
  const document = () => workbench().doc(Object.hasOwn(files, name) ? files[name] : name);
  return { load: () => Object.fromEntries(document().entries()), get: key => document().get(key),
    set: (key, value) => document().set(key, value),
    store: (key, fields) => document().update(key, current => ({ ...current, ...fields })),
    update: (key, mutate) => document().update(key, mutate),
    transaction: work => workbench().transaction(work),
    archiveLegacy(value) {
      workbench().doc('before-business-events').update(name, original => original ?? value);
    } };
}
