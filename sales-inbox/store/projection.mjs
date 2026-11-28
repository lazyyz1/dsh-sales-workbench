import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';

const requests = new AsyncLocalStorage();
const result = Symbol('projection result');
const requiredDatabase = Symbol('required database');

export async function withReadProjection(work) {
  if (requests.getStore()?.open) return work();
  const context = { open: true, values: new Map(), databases: new Map() };
  try {
    return await requests.run(context, work);
  } finally {
    context.open = false;
    context.values.clear();
    for (const db of context.databases.values()) db?.close();
    context.databases.clear();
  }
}

export function withReadProjectionSync(work) {
  if (requests.getStore()?.open) return work();
  const context = { open: true, values: new Map(), databases: new Map() };
  try {
    return requests.run(context, work);
  } finally {
    context.open = false;
    context.values.clear();
    for (const db of context.databases.values()) db?.close();
    context.databases.clear();
  }
}

export function projectionValue(keys, read) {
  const context = requests.getStore();
  if (!context?.open) return read();
  let values = context.values;
  for (const key of keys) {
    if (!values.has(key)) values.set(key, new Map());
    values = values.get(key);
  }
  if (!values.has(result)) values.set(result, read());
  return values.get(result);
}

export function projectionDatabase(filename, read, fallback = requiredDatabase) {
  function open() {
    if (fallback !== requiredDatabase && !existsSync(filename)) return null;
    const db = new DatabaseSync(filename, { readOnly: true });
    try { db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON'); }
    catch (error) { db.close(); throw error; }
    return db;
  }
  const context = requests.getStore();
  if (!context?.open) {
    const db = open();
    if (!db) return fallback;
    try { return read(db); } finally { db.close(); }
  }
  if (!context.databases.has(filename)) {
    context.databases.set(filename, open());
  }
  const db = context.databases.get(filename);
  return db ? read(db) : fallback;
}
