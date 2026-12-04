import { closeSync, lstatSync, mkdirSync, openSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFeishuApi, FeishuApiError } from '../sales-inbox/feishu-api.mjs';
import { attachFeishu, auditPerson, hasFeishuMigration } from '../sales-inbox/people.mjs';
import { feishuProvider } from '../sales-inbox/platform/identity.mjs';
import { connect, databaseName, immediate } from '../sales-inbox/store/schema.mjs';
import { createWorkbenchConfig, readOptionalConfig } from '../sales-inbox/workbench-config.mjs';

class MigrationError extends Error {}
const requireMigration = (condition, message) => {
  if (!condition) throw new MigrationError(message);
};
const openIdPattern = /^ou_[A-Za-z0-9_-]+$/;
const unionIdPattern = /^on_[A-Za-z0-9_-]{1,125}$/;
const userIdPattern = /^[A-Za-z0-9_.@-]{1,128}$/;
const settingsFor = (dataDir, env) => createWorkbenchConfig(dataDir, { env, readOnly: true,
  legacy: () => ({ company: readOptionalConfig(dataDir, 'sales-feishu-company.json', null) }) });
const checkTenant = (company, tenantKey) =>
  requireMigration(!company?.tenantKey || company.tenantKey === tenantKey, '飞书应用租户与工作台公司租户不一致。');

async function pages(api, path, query, listKey) {
  const items = [], seen = new Set();
  let cursor;
  do {
    const { data } = await api.authorized(path + '?' + new URLSearchParams({
      ...query, page_size: '50', ...(cursor && { page_token: cursor }),
    }));
    requireMigration(typeof data?.has_more === 'boolean' &&
      (Array.isArray(data[listKey]) || (data[listKey] === undefined && !data.has_more)),
    '飞书通讯录分页结果无效。');
    items.push(...(data[listKey] || []));
    cursor = data.has_more ? data.page_token : null;
    requireMigration(!data.has_more || (typeof cursor === 'string' && cursor && !seen.has(cursor)),
      '飞书通讯录分页游标无效。');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return items;
}

async function loadDirectory({ dataDir, appId, appSecret, mappings = new Map(), fetchImpl, env = process.env }) {
  requireMigration(dataDir, '请指定 --data-dir。');
  const file = join(dataDir, databaseName);
  requireMigration(lstatSync(file, { throwIfNoEntry: false })?.isFile(), '数据目录中未找到工作台 SQLite 文件。');
  const config = settingsFor(dataDir, env);
  let company;
  try {
    appId ??= env.DSH_SALES_FEISHU_APP_ID;
    appSecret ??= env.DSH_SALES_FEISHU_APP_SECRET;
    if (appId === undefined || appSecret === undefined) {
      const stored = config.get('feishu');
      appId ??= stored?.appId;
      appSecret ??= stored?.appSecret;
    }
    company = config.get('company');
  } finally {
    config.clear();
  }
  appId = appId?.trim();
  appSecret = appSecret?.trim();
  requireMigration(/^cli_[A-Za-z0-9]+$/.test(appId || '') && appSecret,
    '请提供有效的飞书自建应用 App ID 和 App Secret。');
  const api = createFeishuApi({ appId, appSecret, fetchImpl });
  const { data } = await api.authorized('/tenant/v2/tenant/query');
  const tenantKey = data?.tenant?.tenant_key;
  requireMigration(typeof tenantKey === 'string' && /^[A-Za-z0-9_-]+$/.test(tenantKey), '飞书未返回有效的租户标识。');
  checkTenant(company, tenantKey);

  const departments = new Map([['0', 'open_department_id']]);
  for (const item of await pages(api, '/contact/v3/departments/0/children', { fetch_child: 'true' }, 'items')) {
    const id = item?.open_department_id || item?.department_id;
    requireMigration(typeof id === 'string' && id, '飞书通讯录返回了无效的部门标识。');
    departments.set(id, item.open_department_id ? 'open_department_id' : 'department_id');
  }
  const users = new Map();
  for (const [department_id, department_id_type] of departments) {
    const rows = await pages(api, '/contact/v3/users/find_by_department', {
      department_id, user_id_type: 'open_id', department_id_type,
    }, 'items');
    for (const row of rows) {
      requireMigration(typeof row?.open_id === 'string' && openIdPattern.test(row.open_id),
        '飞书通讯录返回了无效的 Open ID。');
      const user = users.get(row.open_id) || { openId: row.open_id };
      const fields = { name: typeof row.name === 'string' ? row.name.trim() : '',
        unionId: unionIdPattern.test(row.union_id || '') ? row.union_id : null,
        userId: userIdPattern.test(row.user_id || '') ? row.user_id : null };
      for (const [field, value] of Object.entries(fields)) {
        requireMigration(!user[field] || !value || user[field] === value, '飞书通讯录返回了互相冲突的人员资料。');
        if (value) user[field] = value;
      }
      users.set(user.openId, user);
    }
  }
  const providerId = company?.feishuProviders?.[appId] ?? company?.providerId;
  return { file, tenantKey, appId, mappings, users, providerId };
}

const group = (items, field) => Map.groupBy(items.filter(item => item[field]), item => item[field]);

function plan(db, { tenantKey, appId, users, mappings, providerId }) {
  const people = db.prepare('SELECT * FROM people ORDER BY id').all().filter(person => !person.placeholder);
  const enabled = people.filter(person => person.status !== 'disabled');
  for (const id of mappings.keys()) {
    requireMigration(enabled.some(person => person.id === id), '--map 须指定存在且未停用的 person ID。');
  }
  const linked = db.prepare('SELECT person_id, open_id FROM people_feishu WHERE tenant = ? AND app_id = ?')
    .all(tenantKey, appId);
  const provider = feishuProvider(tenantKey);
  const unions = db.prepare('SELECT person_id, union_id AS value FROM people_feishu_union WHERE provider_id IN (?, ?)')
    .all(provider, providerId || provider);
  const userIds = db.prepare('SELECT person_id, user_id AS value FROM people_feishu_user WHERE tenant = ?').all(tenantKey);
  for (const person of people.filter(person => person.feishu_tenant === tenantKey)) {
    if (person.feishu_union_id) unions.push({ person_id: person.id, value: person.feishu_union_id });
    if (person.feishu_user_id) userIds.push({ person_id: person.id, value: person.feishu_user_id });
    if (person.feishu_app_id === appId && person.feishu_open_id) linked.push({ person_id: person.id, open_id: person.feishu_open_id });
  }
  const openByPerson = group(linked, 'person_id'), openOwners = group(linked, 'open_id');
  const unionByPerson = group(unions, 'person_id'), unionOwners = group(unions, 'value');
  const userByPerson = group(userIds, 'person_id'), userOwners = group(userIds, 'value');
  const values = (index, id, field) => [...new Set(index.get(id)?.map(row => row[field]))];
  const remote = [...users.values()];
  const remoteUnion = group(remote, 'unionId'), remoteUser = group(remote, 'userId'), remoteName = group(remote, 'name');
  const localName = Map.groupBy(enabled, person => person.name.trim());
  const storedKey = (sql, ...params) => db.prepare(sql).get(...params)?.person_id;
  const fromIndex = (index, ids) => [...new Set(ids.flatMap(id => index.get(id) || []))];
  const results = enabled.map(person => {
    const personId = person.id;
    const current = values(openByPerson, personId, 'open_id');
    const knownUnions = values(unionByPerson, personId, 'value');
    const knownUsers = values(userByPerson, personId, 'value');
    const entry = { personId, name: person.name, personStatus: person.status };
    const skip = (status, reason) => ({ ...entry, status, reason });
    if (person.feishu_tenant && person.feishu_tenant !== tenantKey) return skip('conflict', 'different-tenant');
    if (current.length > 1) return skip('conflict', 'inconsistent-app-link');
    const target = mappings.get(personId);
    let candidates, match;
    if (target) {
      match = 'explicit';
      candidates = [...new Set([users.get(target), ...(remoteUnion.get(target) || []),
        ...(remoteUser.get(target) || []), ...(remoteName.get(target) || [])].filter(Boolean))];
    } else if (current.length) {
      match = 'app';
      candidates = [users.get(current[0])].filter(Boolean);
      if (!candidates.length) return { ...entry, status: 'alreadyLinked', match, openId: current[0],
        reason: 'not-visible', needsWrite: false };
    } else {
      candidates = fromIndex(remoteUnion, knownUnions);
      match = 'unionId';
      if (!candidates.length) {
        candidates = fromIndex(remoteUser, knownUsers);
        match = 'userId';
      }
      if (!candidates.length) {
        match = 'name';
        candidates = remoteName.get(person.name.trim());
        if (candidates?.length && localName.get(person.name.trim()).length !== 1) return skip('ambiguous', 'name');
      }
    }
    if (!candidates?.length) return skip('unmatched', match);
    if (candidates.length !== 1) return skip('ambiguous', match);
    const { openId, unionId = null, userId = null } = candidates[0];
    if (current.length && current[0] !== openId ||
        unionId && knownUnions.length && !knownUnions.includes(unionId) ||
        userId && knownUsers.length && !knownUsers.includes(userId) ||
        [[openOwners, openId], [unionOwners, unionId], [userOwners, userId]].some(([index, key]) =>
          index.get(key)?.some(row => row.person_id !== personId))) return skip('conflict', 'identity-ownership');
    if (unionId && remoteUnion.get(unionId).length !== 1 || userId && remoteUser.get(userId).length !== 1) {
      return skip('ambiguous', 'directory-identifiers');
    }
    const alreadyLinked = storedKey('SELECT person_id FROM people_feishu WHERE tenant = ? AND app_id = ? AND open_id = ?',
      tenantKey, appId, openId) === personId;
    const hasUnion = !unionId || storedKey('SELECT person_id FROM people_feishu_union WHERE provider_id = ? AND union_id = ?',
      provider, unionId) === personId;
    const hasUser = !userId || storedKey('SELECT person_id FROM people_feishu_user WHERE tenant = ? AND user_id = ?',
      tenantKey, userId) === personId;
    const needsActivationAudit = person.status === 'pending-login' && !hasFeishuMigration(db, personId, { appId, tenantKey, openId });
    const needsWrite = !alreadyLinked || !hasUnion || !hasUser || !person.feishu_tenant ||
      Boolean(unionId && !person.feishu_union_id || userId && !person.feishu_user_id || needsActivationAudit);
    return { ...entry, status: alreadyLinked ? 'alreadyLinked' : 'linked', match, openId, unionId, userId, needsWrite };
  });
  const claims = group(results, 'openId');
  return results.map(entry => claims.get(entry.openId)?.length > 1
    ? { personId: entry.personId, name: entry.name, personStatus: entry.personStatus, status: 'conflict', reason: 'multiple-claims' }
    : entry);
}

function readPlan(directory) {
  const db = connect(directory.file, true);
  try {
    db.exec('BEGIN');
    return plan(db, directory);
  } finally { db.close(); }
}

export async function planFeishuIdentityMigration(options) {
  const directory = await loadDirectory(options);
  return { appId: directory.appId, tenantKey: directory.tenantKey, entries: readPlan(directory) };
}

function backupDatabase(file, dataDir, at) {
  const folder = join(dataDir, '.feishu-app-migration-backups');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  requireMigration(lstatSync(folder).isDirectory(), '备份位置须为数据目录下的普通目录。');
  const destination = join(folder, 'workbench-' + at.replace(/[:.]/g, '-') + '.sqlite');
  const source = connect(file, true);
  try {
    closeSync(openSync(destination, 'wx', 0o600));
    try {
      source.prepare('VACUUM INTO ?').run(destination);
    } catch (error) {
      unlinkSync(destination);
      throw error;
    }
  } finally { source.close(); }
  return destination;
}

export async function applyFeishuIdentityMigration({ now = Date.now, env = process.env, ...options }) {
  const directory = await loadDirectory({ ...options, env });
  const { file, tenantKey, appId } = directory;
  const db = connect(file);
  try {
    return immediate(db, () => {
      const config = settingsFor(options.dataDir, env);
      let company;
      try { company = config.get('company'); } finally { config.clear(); }
      checkTenant(company, tenantKey);
      const providerId = company?.feishuProviders?.[appId] ?? company?.providerId;
      const entries = plan(db, { ...directory, providerId });
      const changes = entries.filter(entry => entry.needsWrite);
      const at = new Date(now()).toISOString();
      // The writer lock keeps the read-only backup and the rows being migrated on the same committed state.
      const backupPath = changes.length ? backupDatabase(file, options.dataDir, at) : null;
      for (const { personId, openId, unionId, userId, match } of changes) {
        attachFeishu(db, personId, { tenantKey, appId, openId, unionId, userId }, at);
        auditPerson(db, personId, null, 'feishu-app-migrate', at, { tenantKey, appId, openId, match });
      }
      return { appId, tenantKey, entries, backupPath, applied: changes.length };
    });
  } finally { db.close(); }
}

const usage = 'Usage: node scripts/migrate-feishu-app-identities.mjs --data-dir <path> ' +
  '[--app-id <cli_...>] [--app-secret <secret>] [--map <personId=target>]... [--apply]';

function parseArgs(args) {
  const options = { mappings: new Map() };
  const fields = { '--data-dir': 'dataDir', '--app-id': 'appId', '--app-secret': 'appSecret' };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--apply') {
      options.apply = true;
      continue;
    }
    requireMigration(flag === '--map' || Object.hasOwn(fields, flag), usage);
    const value = args[++i]?.trim();
    requireMigration(value && !value.startsWith('--'), usage);
    if (flag === '--map') {
      const equal = value.indexOf('=');
      const id = value.slice(0, equal).trim(), target = value.slice(equal + 1).trim();
      requireMigration(equal > 0 && id && target && !options.mappings.has(id), '--map 须为不重复的 personId=target。');
      options.mappings.set(id, target);
    } else options[fields[flag]] = value;
  }
  requireMigration(options.dataDir, usage);
  options.dataDir = resolve(options.dataDir);
  return options;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === '--help') console.log(usage);
    else {
      const options = parseArgs(args);
      const result = await (options.apply ? applyFeishuIdentityMigration : planFeishuIdentityMigration)(options);
      console.log(JSON.stringify({ dryRun: !options.apply, ...result }, null, 2));
    }
  } catch (error) {
    const message = error instanceof MigrationError ? error.message :
      error instanceof FeishuApiError ? '飞书请求失败，请核对应用凭据、通讯录权限和可见范围' +
        (Number.isInteger(error.code) ? '（飞书错误码 ' + error.code + '）' : '。') :
        '迁移失败，请核对数据目录、SQLite 架构、备份路径及工作台配置。';
    console.error(message);
    process.exitCode = 1;
  }
}
