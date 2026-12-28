import { isManualCustomer } from '../customer-keys.mjs';
import { clearManualCustomerData } from './manual-customer-data.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { entriesFor, files, isSingle, readLegacyJson, singletonKey } from './layout.mjs';
import { hasCompletedMigration, migrateJsonToSqlite } from './migrate.mjs';
import { connect, crmFollowDueSql, databaseName, ensureCrmFollowIndex, ensureMobileSessionIndex, ensureSchema, ensureSessionIndex,
  immediate, insertCustomer, putDocument } from './schema.mjs';
import { crmBusinessDate, shiftBusinessDate, validBusinessDate } from '../business-clock.mjs';
import { projectionDatabase, projectionValue } from './projection.mjs';
import { peopleMigration } from '../people.mjs';
import { rekeyPeopleRows } from '../people-references.mjs';

const stores = new Map();
// 试运行内的业务文件和核心装配共享只读连接，不污染常驻工作台缓存。
const previewStores = new AsyncLocalStorage();
const legacyNames = new Map(Object.entries(files).map(([file, namespace]) => [namespace, file]));
const decode = row => row && { ...row, body: JSON.parse(row.body) };

export class WorkbenchStorageError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const peopleUpgradeMessage = '数据升级未完成，请运行 scripts/migrate-people.mjs';
const legacyReference = /(?:feishu-[a-f0-9]{32}|(?<!local-)wecom-[a-f0-9]{24})(?![a-f0-9])/;

function needsPeopleMigration(folder, sqlite) {
  if (existsSync(join(folder, 'people-migration.json')) || existsSync(join(folder, 'people-migration.lock'))) return true;
  if (sqlite) {
    const db = connect(join(folder, databaseName), true);
    try {
      if (db.prepare('SELECT 1 FROM workbench_migrations WHERE name = ?').get(peopleMigration)) return false;
      if (db.prepare('SELECT owner_id, body FROM customers').all().some(row => legacyReference.test(row.body)) ||
        db.prepare('SELECT namespace, key, body FROM documents').all().some(row =>
          legacyReference.test(row.key) || legacyReference.test(row.body) || row.namespace === 'sales-team-owner')) return true;
    } finally { db.close(); }
  } else if (Object.keys(files).some(name => {
    const file = join(folder, name);
    return existsSync(file) && legacyReference.test(readFileSync(file, 'utf8'));
  })) return true;
  for (const name of [sqlite ? databaseName : 'employee-wecom-chats.sqlite', 'employee-collection.sqlite', 'wecom-notifications.sqlite']) {
    const file = join(folder, name);
    if (!existsSync(file)) continue;
    const db = connect(file, true);
    let found = false;
    const visit = id => { found ||= legacyReference.test(id ?? ''); };
    try {
      rekeyPeopleRows(db, { has(id) { visit(id); return false; }, get(id) { visit(id); } });
      if (found) return true;
    } finally { db.close(); }
  }
  return false;
}

export function createWorkbench(folder, migrationError, { sqlite = false, peopleUnavailable = false, previewOnly = false, log = console.error } = {}) {
  const readOnly = previewOnly || Boolean(migrationError);
  const filename = join(folder, databaseName);
  let activeDb;
  const commitQueues = new WeakMap();
  let sharedDb;
  // 客户卡写入钩子（crmV2 同步）：由核心装配时注册；未注册时行为与原来完全一致
  let customerWriteHook = null;
  const readKey = {};
  const project = (keys, read) => activeDb ? read() : projectionValue([readKey, ...keys], read);
  const unavailable = () => new WorkbenchStorageError(503, peopleUnavailable ? peopleUpgradeMessage :
    '工作台迁移失败，当前为只读模式。请核对服务端迁移日志。');
  function runOn(db, work) {
    const previous = activeDb;
    activeDb = db;
    try { return work(); } finally { activeDb = previous; }
  }
  function read(query) {
    if (activeDb) return query(activeDb);
    if (sharedDb) return query(sharedDb);
    return projectionDatabase(filename, query);
  }
  function transaction(work, { busyTimeoutMs } = {}) {
    if (readOnly) throw unavailable();
    if (activeDb?.isTransaction) return work();
    const db = sharedDb ?? connect(filename);
    const previousTimeout = busyTimeoutMs === undefined ? null : db.prepare('PRAGMA busy_timeout').get().timeout;
    const callbacks = [];
    let result;
    try {
      if (previousTimeout !== null) db.exec('PRAGMA busy_timeout = ' + Math.max(0, Math.trunc(busyTimeoutMs)));
      result = immediate(db, () => runOn(db, () => {
        commitQueues.set(db, callbacks);
        assertBrowserWrite();
        return work();
      }));
    } finally {
      commitQueues.delete(db);
      if (db !== sharedDb) db.close();
      else if (previousTimeout !== null) db.exec('PRAGMA busy_timeout = ' + previousTimeout);
    }
    for (const callback of callbacks) {
      try {
        callback();
      } catch (error) {
        try { log('[sales-inbox] 提交后回调失败', error); } catch { /* 日志故障不能改变已提交的结果。 */ }
      }
    }
    return result;
  }

  function afterCommit(fn) {
    if (typeof fn !== 'function') throw new TypeError('提交后回调必须是函数');
    if (!activeDb?.isTransaction) return fn();
    const queue = commitQueues.get(activeDb);
    if (!queue) throw new Error('提交后回调需要由工作台管理外层事务');
    queue.push(fn);
  }

  function legacyFile(name, fallback) {
    const path = join(folder, name);
    try { return existsSync(path) ? readLegacyJson(path) : fallback; }
    catch (error) {
      console.error('[sales-inbox] 只读模式无法读取 ' + name + '：' + error.message);
      return fallback;
    }
  }
  function listCustomers({ ownerId, ownerIds } = {}) {
    const owners = ownerIds === undefined ? ownerId === undefined ? undefined : [ownerId] : [...new Set(ownerIds)];
    if (owners?.length === 0) return [];
    if (migrationError && !sqlite) {
      const single = legacyFile('lead.json', null);
      const leads = legacyFile('leads.json', single?.id ? [single] : []);
      return (Array.isArray(leads) ? leads : []).filter(lead => lead?.id &&
        (!owners || owners.includes(lead.owner?.id ?? null)))
        .map(body => ({ id: body.id, owner_id: body.owner?.id ?? null, version: 0, body }));
    }
    return read(db => {
      if (!owners) return db.prepare('SELECT * FROM customers ORDER BY rowid').all().map(decode);
      if (owners.length === 1) return db.prepare('SELECT * FROM customers WHERE owner_id IS ? ORDER BY rowid').all(owners[0]).map(decode);
      const matches = 'owner_id IN (SELECT value FROM json_each(?))' + (owners.includes(null) ? ' OR owner_id IS NULL' : '');
      return db.prepare('SELECT * FROM customers WHERE ' + matches + ' ORDER BY rowid').all(JSON.stringify(owners)).map(decode);
    });
  }
  function getCustomer(id) {
    return migrationError && !sqlite ? listCustomers().find(row => row.id === id)
      : read(db => decode(db.prepare('SELECT * FROM customers WHERE id = ?').get(id)));
  }
  function crmFollowDue({ ownerIds, through }) {
    if (!Array.isArray(ownerIds)) throw new TypeError('ownerIds must be an array');
    if (!ownerIds.length) return [];
    if (!validBusinessDate(through)) throw new TypeError('through must be YYYY-MM-DD');
    if (migrationError && !sqlite) throw unavailable();
    // ISO 偏移可能让字面日期比上海早或晚一天。用索引圈定候选，再核对业务日。
    const upper = through >= '9999-12-30' ? '9999-12-32' : shiftBusinessDate(through, 2);
    return read(db => db.prepare(crmFollowDueSql).all(JSON.stringify(ownerIds), upper).map(decode).filter(({ body }) => {
      const due = crmBusinessDate(body.crmV2.nextFollowAt ?? body.crmV2.wakeAt);
      return due !== null && due <= through;
    }));
  }
  function addCustomer(body) {
    return transaction(() => {
      if (getCustomer(body.id)) throw new WorkbenchStorageError(409, '客户已存在，请刷新后重试');
      const stored = customerWriteHook ? customerWriteHook(null, body) : body;
      if (!stored || stored.id !== body.id) throw new TypeError('客户写入钩子必须返回同一客户');
      insertCustomer(activeDb, stored);
      return getCustomer(body.id);
    });
  }
  function deleteCustomer(id, { expectedVersion } = {}) {
    return transaction(() => {
      const row = getCustomer(id);
      if (!row) throw new WorkbenchStorageError(404, '找不到该客户');
      if (row.body.id !== id || !isManualCustomer(row.body)) throw new WorkbenchStorageError(403, '仅手动添加的客资支持删除');
      if (expectedVersion !== undefined && expectedVersion !== row.version)
        throw new WorkbenchStorageError(409, '客户资料已更新，请刷新后重试');
      // Existing write hook cancels any in-flight private coach stream after commit.
      customerWriteHook?.(row.body, null, { ownerId: row.owner_id, crmV2Written: true });
      activeDb.prepare('DELETE FROM customers WHERE id = ?').run(id);
      clearManualCustomerData(activeDb, id);
    });
  }

  function updateCustomer(id, mutate, { expectedVersion, crmV2Written = false } = {}) {
    return transaction(() => {
      const current = getCustomer(id);
      if (!current || (expectedVersion !== undefined && expectedVersion !== current.version)) {
        throw new WorkbenchStorageError(current || expectedVersion !== undefined ? 409 : 404,
          current || expectedVersion !== undefined ? '客户资料已更新，请刷新后重试' : '找不到该客户');
      }
      const previous = { crmV2Written, ownerId: current.owner_id, removed: Boolean(current.body.wecom?.removed) };
      // 旧入口可以原地修改，钩子需要独立的写前快照。
      let next = mutate(customerWriteHook && !crmV2Written ? structuredClone(current.body) : current.body);
      if (!next || next.id !== id || typeof next.then === 'function') throw new TypeError('客户更新必须同步返回同一客户');
      if (customerWriteHook) {
        next = customerWriteHook(current.body, next, previous);
        if (!next || next.id !== id) throw new TypeError('客户写入钩子必须返回同一客户');
      }
      activeDb.prepare('UPDATE customers SET body = ?, owner_id = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(next), next.owner?.id ?? null, new Date().toISOString(), id);
      return getCustomer(id);
    });
  }

  function doc(namespace) {
    const readProjected = ['sales-accounts', 'sales-session-limits'].includes(namespace)
      ? (_keys, read) => read() : project;
    function entries() {
      return readProjected(['entries', namespace], readEntries);
    }
    function readEntries() {
      if (!migrationError || sqlite) return read(db => db.prepare('SELECT key, body FROM documents WHERE namespace = ? ORDER BY rowid')
        .all(namespace).map(row => [row.key, readProjected(['document', namespace, row.key], () => JSON.parse(row.body))]));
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
    const get = key => readProjected(['document', namespace, key], () => migrationError && !sqlite ? entries().find(([id]) => id === key)?.[1] : read(db => {
      const row = db.prepare('SELECT body FROM documents WHERE namespace = ? AND key = ?').get(namespace, key);
      return row && JSON.parse(row.body);
    }));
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
    const value = project(['file', name], () => readBusinessFile(name));
    return value === undefined ? fallback : value;
  }

  function readBusinessFile(name) {
    if (migrationError && !sqlite) return legacyFile(name);
    if (name === 'leads.json') return listCustomers().map(row => row.body);
    const namespace = files[name];
    const data = doc(namespace);
    if (isSingle(namespace)) {
      return data.get(singletonKey);
    }
    const entries = data.entries();
    if (entries.length === 1 && entries[0][0] === singletonKey && entries[0][1] === null &&
        name === 'customer-dossier-target.json') return null;
    return entries.length ? Object.fromEntries(entries) : undefined;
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
  return { filename, sqlite, peopleUnavailable, readOnly, previewOnly, migrationError, unavailable, runOn, read, transaction, afterCommit, doc,
    open() {
      if (sqlite) sharedDb ??= connect(filename, readOnly);
      return sharedDb;
    },
    close() { sharedDb?.close(); sharedDb = undefined; },
    getCustomer, listCustomers, crmFollowDue, insertCustomer: addCustomer, updateCustomer, deleteCustomer, readFile, writeFile,
    setCustomerWriteHook(hook) { customerWriteHook = typeof hook === 'function' ? hook : null; } };
}

export function initializeWorkbench(folder, { log = console.error, requirePeople = false } = {}) {
  folder = resolve(folder);
  const preview = previewStores.getStore();
  if (preview?.folder === folder) return preview.storage;
  const previous = stores.get(folder);
  if (previous && !previous.readOnly && !requirePeople) return previous;
  let failure;
  let sqlite = false;
  let peopleUnavailable = false;
  try {
    sqlite = hasCompletedMigration(folder);
    const upgrading = ['.upgrade-3083.lock', '.upgrade-3083-recovery.json'].some(name => existsSync(join(folder, name)));
    peopleUnavailable = requirePeople && (upgrading || needsPeopleMigration(folder, sqlite));
    if (peopleUnavailable) failure = new Error(peopleUpgradeMessage);
    else {
      migrateJsonToSqlite(folder, { apply: true });
      const db = connect(join(folder, databaseName));
      try {
        immediate(db, () => ensureSchema(db));
        ensureSessionIndex(db);
        ensureMobileSessionIndex(db);
        ensureCrmFollowIndex(db);
      } finally { db.close(); }
      sqlite = true;
    }
  }
  catch (error) {
    failure = error;
    log('[sales-inbox] SQLite 迁移失败，使用旧数据只读启动：' + error.message);
  }
  const workbench = createWorkbench(folder, failure, { sqlite, peopleUnavailable, log });
  stores.set(folder, workbench);
  return workbench;
}

export async function withReadOnlyWorkbench(folder, work) {
  folder = resolve(folder);
  const storage = createWorkbench(folder, null, { sqlite: true, previewOnly: true });
  try {
    storage.open().exec('BEGIN');
    return await previewStores.run({ folder, storage }, work);
  } finally { storage.close(); }
}

export function workbenchFor(folder) {
  const preview = previewStores.getStore();
  if (preview?.folder === resolve(folder)) return preview.storage;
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
import { assertBrowserWrite } from '../core/authorization.mjs';
