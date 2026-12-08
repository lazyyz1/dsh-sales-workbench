#!/usr/bin/env node
// node scripts/setup-intake-corp.mjs --data-dir <目录> --corp-id <企业ID> --secret-env WECOM_SECRET --verify-env --dry-run
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { immediate, openIntakeDatabase } from '../sales-inbox/modules/intake-master/schema.mjs';
import { createIntakeStore } from '../sales-inbox/modules/intake-master/store.mjs';
import { validWeComId } from '../sales-inbox/modules/shared/contracts.mjs';
import { singletonKey } from '../sales-inbox/store/layout.mjs';

const secrets = {
  secretEnv: 'secret_enc', callbackTokenEnv: 'callback_token_enc', aesKeyEnv: 'aes_key_enc',
  feishuAppSecretEnv: 'feishu_app_secret_enc',
};
const metadata = {
  name: 'name', agentId: 'agent_id', feishuAppId: 'feishu_app_id', feishuBase: 'feishu_base',
  feishuTable: 'feishu_table', feishuChatId: 'feishu_chat_id', cutoffAt: 'cutoff_at',
};
const reference = /^env:[A-Za-z_][A-Za-z_0-9]*$/;
const columns = Object.values(secrets);
const flagName = key => key.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
const flags = ['dataDir', 'dbFile', 'fromWorkbench', 'corpId', ...Object.keys(metadata), ...Object.keys(secrets),
  'routesJson', 'routesFile', 'pollIntervalSec', 'status', 'owner', 'ownerTarget'];
const setupOptions = new Set([...flags, 'ignoreMember', 'verifyEnv', 'dryRun']);
const cliOptions = Object.fromEntries(flags.map(key => [flagName(key), { type: 'string' }]));
Object.assign(cliOptions, { 'ignore-member': { type: 'string', multiple: true }, list: { type: 'boolean' },
  'verify-env': { type: 'boolean' }, 'dry-run': { type: 'boolean' } });
const databaseFile = o => resolve(o.dbFile || process.env.INTAKE_DB_FILE ||
  join(o.dataDir || process.env.INTAKE_DATA_DIR || process.env.DSH_SALES_LAB_DATA || 'data', 'intake-master.sqlite'));

function readSnapshot(file, fn) {
  // A checkpointed WAL database needs no -wal/-shm files for this read.
  const location = existsSync(file + '-wal') || existsSync(file + '-journal') ? file :
    new URL('?immutable=1', pathToFileURL(file));
  const db = new DatabaseSync(location, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=5000; BEGIN');
    return fn(db);
  } finally { db.close(); }
}

function workbenchDefaults(file, options) {
  if (!existsSync(file)) throw new Error('找不到 --from-workbench 指定的数据库');
  return readSnapshot(file, db => {
    // layout.mjs maps sales-wecom-login.json to a singleton and dossier-target to per-key rows.
    // Project allowlisted JSON properties in SQLite so the login secret never leaves the source.
    const keys = ['corpId', ...Object.keys(metadata), 'ignoredMembers'];
    const slots = keys.map(() => '?').join(',');
    const rows = db.prepare(`SELECT j.key, j.value, j.type FROM documents d, json_each(d.body) j
      WHERE d.namespace='sales-wecom-login' AND d.key=? AND j.key IN (${slots})`).all(singletonKey, ...keys);
    const defaults = {};
    for (const { key, value, type } of rows) {
      if (type === 'null' || options[key === 'ignoredMembers' ? 'ignoreMember' : key] !== undefined) continue;
      if (key === 'ignoredMembers' && type === 'array') defaults[key] = JSON.parse(value);
      else if (key === 'agentId' && type === 'integer') defaults[key] = String(value);
      else if (key !== 'ignoredMembers' && type === 'text') defaults[key] = value;
      else throw new Error('旧主体元数据类型有误：' + key);
    }
    const target = db.prepare(`SELECT key, json_extract(body,'$') AS value FROM documents
      WHERE namespace='customer-dossier-target' AND key IN ('base','table') AND json_type(body)='text'`);
    for (const { key, value } of target.all()) defaults[key === 'base' ? 'feishuBase' : 'feishuTable'] ??= value;
    const chat = options.feishuChatId ?? defaults.feishuChatId;
    if (chat && !defaults.cutoffAt && options.cutoffAt === undefined) {
      defaults.cutoffAt = db.prepare(`SELECT json_extract(body,'$.since') AS since FROM documents
        WHERE namespace='wecom-new-friend-groups' AND key=? AND json_type(body,'$.since')='text'`).get(chat)?.since;
    }
    return defaults;
  });
}

function routesJson(o) {
  if (o.routesJson !== undefined && o.routesFile !== undefined) throw new Error('--routes-json 和 --routes-file 互斥');
  let raw = o.routesJson;
  if (o.routesFile !== undefined) {
    try { raw = readFileSync(o.routesFile, 'utf8').replace(/^\uFEFF/, ''); }
    catch { throw new Error('无法读取 --routes-file'); }
  }
  if (raw === undefined) return;
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) return JSON.stringify(value);
  } catch { /* JSON.parse errors may quote the input. */ }
  throw new Error('路由须为合法 JSON 对象');
}

function isTimestamp(value) {
  const date = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.exec(value)?.[1];
  return date && Number.isFinite(Date.parse(value)) && new Date(date + 'T00:00:00Z').toISOString().startsWith(date + 'T');
}

function prepare(o) {
  const patch = {};
  for (const [key, col] of Object.entries(secrets)) {
    if (o[key] === undefined) continue;
    if (typeof o[key] !== 'string' || !reference.test(o[key])) throw new Error(col + ' 仅接受 env:NAME 引用');
    patch[col] = o[key];
  }
  const defaults = o.fromWorkbench ? workbenchDefaults(o.fromWorkbench, o) : {};
  const corpId = o.corpId ?? defaults.corpId;
  if (!validWeComId(corpId)) throw new Error('--corp-id 须为有效企微企业 ID');
  const ignored = o.ignoreMember ?? defaults.ignoredMembers ?? [];
  if (!Array.isArray(ignored) || !ignored.every(validWeComId)) throw new Error('--ignore-member 须为有效企微成员 ID');
  if (o.owner !== undefined && !['shadow', 'm1'].includes(o.owner)) throw new Error('--owner 须为 shadow 或 m1');
  if (o.ownerTarget !== undefined && (!o.owner || !o.ownerTarget.trim())) throw new Error('--owner-target 需要 --owner 和有效目标');
  const fallback = {};
  for (const [key, col] of Object.entries(metadata)) {
    if (defaults[key] !== undefined) fallback[col] = defaults[key];
    if (o[key] !== undefined) patch[col] = o[key];
  }
  if (o.status !== undefined) {
    if (!['active', 'disabled'].includes(o.status)) throw new Error('--status 须为 active 或 disabled');
    patch.status = o.status;
  }
  if (o.pollIntervalSec !== undefined) {
    const n = Number(o.pollIntervalSec);
    if (!/^\d+$/.test(o.pollIntervalSec) || !Number.isSafeInteger(n) || n < 1) throw new Error('--poll-interval-sec 须为正整数');
    patch.poll_interval_sec = n;
  }
  const routes = routesJson(o);
  if (routes !== undefined) patch.business_line_routes_json = routes;
  return { corpId, patch, fallback, ignored, owner: o.owner, target: o.ownerTarget ?? '*' };
}

function related(db, id) {
  return {
    authority: db.prepare('SELECT target_key,owner FROM publisher_authority WHERE corp_id=? ORDER BY target_key').all(id)
      .map(row => ({ ...row })),
    ignored: db.prepare('SELECT userid FROM ignored_members WHERE corp_id=? ORDER BY userid').all(id).map(row => row.userid),
  };
}

function summary(corp, authority, ignored) {
  const fields = { corp_id: corp.corp_id, status: corp.status, poll_interval_sec: corp.poll_interval_sec,
    routesConfigured: Boolean(corp.business_line_routes_json), feishuBaseConfigured: Boolean(corp.feishu_base) };
  for (const col of Object.values(metadata)) if (col !== 'feishu_base') fields[col] = corp[col] ?? null;
  const env = {};
  for (const col of columns) {
    const ref = corp[col];
    // A host may have stored a non-env sealed value. Never serialize it, even for --list.
    if (ref == null) fields[col] = null;
    else if (!reference.test(ref)) fields[col] = { invalidReference: true };
    else {
      fields[col] = ref;
      const name = ref.slice(4);
      env[ref] = Object.hasOwn(process.env, name) && Boolean(process.env[name]);
    }
  }
  return { ...fields, env, publisher_authority: authority, ignored_members: ignored };
}

function verify(corps) {
  const env = Object.assign({}, ...corps.map(c => c.env));
  const missing = Object.keys(env).filter(ref => !env[ref]);
  if (missing.length || corps.some(c => columns.some(col => c[col]?.invalidReference))) {
    throw new Error('环境引用核对失败 ' + JSON.stringify({ env, missing }));
  }
}

export function listIntakeCorps(o = {}) {
  const file = databaseFile(o);
  if (!existsSync(file)) throw new Error('找不到 intake-master.sqlite 数据库');
  return readSnapshot(file, db => {
    const corps = createIntakeStore(db).listCorps().map(c => {
      const { authority, ignored } = related(db, c.corp_id);
      return summary(c, authority, ignored);
    });
    if (o.verifyEnv) verify(corps);
    return corps;
  });
}

export function setupIntakeCorp(o) {
  // Core callers must use the same explicit fields; raw database columns are not accepted.
  if (Object.keys(o).some(key => !setupOptions.has(key))) throw new Error('不支持的主体参数');
  const { corpId, fallback, patch, owner, target, ignored } = prepare(o);
  const file = databaseFile(o);
  function plan(db, write) {
    const store = db && createIntakeStore(db);
    const previous = store?.getCorp(corpId);
    const corp = { corp_id: corpId, status: 'active', poll_interval_sec: 60, ...previous };
    for (const [col, value] of Object.entries(fallback)) corp[col] ??= value;
    Object.assign(corp, patch);
    if (corp.cutoff_at != null && !isTimestamp(corp.cutoff_at)) throw new Error('--cutoff-at 须为带时区的有效 ISO 时间戳');
    if (columns.some(col => corp[col] != null && !reference.test(corp[col]))) throw new Error('主体密钥仅接受 env:NAME 引用');
    const state = db ? related(db, corpId) : { authority: [], ignored: [] };
    const owners = new Map(state.authority.map(row => [row.target_key, row.owner]));
    const ownerChanged = owner !== undefined && owner !== owners.get(target);
    if (ownerChanged) owners.set(target, owner);
    const members = new Set(state.ignored);
    const additions = [...new Set(ignored)].filter(id => !members.has(id));
    const result = summary(corp, [...owners.keys()].sort().map(key => ({ target_key: key, owner: owners.get(key) })),
      [...members, ...additions].sort());
    if (o.verifyEnv) verify([result]);
    if (write) {
      if (!previous || Object.keys(corp).some(k => corp[k] !== previous[k])) store.upsertCorp(corp);
      if (ownerChanged) store.setPublisherOwner(corpId, target, owner);
      for (const id of additions) store.addIgnoredMember(corpId, id);
    }
    return result;
  }
  const exists = existsSync(file);
  if (o.dryRun) return exists ? readSnapshot(file, db => plan(db, false)) : plan(null, false);
  if (!exists) {
    plan(null, false); // Reject invalid or missing references before creating a directory or DB.
    mkdirSync(dirname(file), { recursive: true });
  }
  // Existing databases only need the configuration tables. Avoid running unrelated service migrations here.
  const db = exists ? new DatabaseSync(file) : openIntakeDatabase(file);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
    return immediate(db, () => plan(db, true));
  } finally { db.close(); }
}

function main() {
  let parsed;
  try { parsed = parseArgs({ options: cliOptions, tokens: true }); }
  catch { throw new Error('命令行参数无效，请核对选项名称和参数数量'); }
  const seen = new Set();
  for (const { name } of parsed.tokens) {
    if (name !== 'ignore-member' && seen.has(name)) throw new Error('仅 --ignore-member 支持重复指定');
    seen.add(name);
  }
  const o = Object.fromEntries(Object.entries(parsed.values).map(([key, value]) =>
    [key.replace(/-([a-z])/g, (_, c) => c.toUpperCase()), value]));
  for (const key of Object.keys(secrets)) {
    if (o[key] !== undefined && !o[key].startsWith('env:')) o[key] = 'env:' + o[key];
  }
  if (o.list && Object.keys(o).some(k => !['list', 'verifyEnv', 'dataDir', 'dbFile', 'dryRun'].includes(k))) {
    throw new Error('--list 不能与主体写入参数并用');
  }
  console.log(JSON.stringify(o.list ? listIntakeCorps(o) : setupIntakeCorp(o), null, 2));
}

if (import.meta.main) {
  try { main(); }
  catch (error) {
    // System errors may quote a path, SQL trigger message or malformed document content.
    console.error(error.code || error instanceof SyntaxError ? '无法处理主体配置，请核对数据库、文件路径与数据格式' : error.message);
    process.exitCode = 1;
  }
}
