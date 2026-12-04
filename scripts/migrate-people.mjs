#!/usr/bin/env node
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { connect, databaseName, immediate } from '../sales-inbox/store/schema.mjs';
import { migrateJsonToSqlite } from '../sales-inbox/store/migrate.mjs';
import { parseJson, sha256 } from '../sales-inbox/store/layout.mjs';
import { attachFeishu, auditPerson, ensurePeopleSchema, insertPerson, legacyPersonId, peopleMigration } from '../sales-inbox/people.mjs';
import { personKey, rekeyPeopleRows, rewritePeople } from '../sales-inbox/people-references.mjs';
import { weComOwnerId } from '../sales-inbox/sales-wecom-login.mjs';
import { hasTable } from '../sales-inbox/customer-identity-db.mjs';
import { parseArgs } from 'node:util';

const journal = 'people-migration.json';
const lockName = 'people-migration.lock';
const filesIn = folder => readdirSync(folder).filter(name =>
  name !== journal && /\.(?:json|sqlite)(?:-wal|-shm|\.migrated|\.migration)?$/.test(name) &&
  lstatSync(join(folder, name)).isFile()).sort();
const read = (folder, name, fallback) => existsSync(join(folder, name)) ? parseJson(readFileSync(join(folder, name))) : fallback;
const stamp = () => new Date().toISOString();
const save = (folder, name, bytes) => {
  const temporary = join(folder, name + '.people-tmp');
  writeFileSync(temporary, bytes, { flush: true, mode: 0o600 });
  renameSync(temporary, join(folder, name));
};

function rewriteDocuments(db, map, recipients) {
  for (const row of db.prepare('SELECT rowid, owner_id, body FROM customers').all()) {
    const lead = rewritePeople(JSON.parse(row.body), map, undefined, recipients);
    db.prepare('UPDATE customers SET owner_id = ?, body = ? WHERE rowid = ?')
      .run(lead.owner?.id ?? null, JSON.stringify(lead), row.rowid);
  }
  for (const row of db.prepare('SELECT rowid, namespace, key, body FROM documents ORDER BY rowid').all()) {
    if (row.namespace === 'sales-accounts' || row.namespace === 'sales-team-owner') continue;
    const key = personKey(row.key, map);
    const data = rewritePeople(JSON.parse(row.body), map, undefined, recipients);
    const body = JSON.stringify(data);
    if (key !== row.key || body !== row.body) {
      db.prepare('UPDATE documents SET key = ?, body = ? WHERE rowid = ?').run(key, body, row.rowid);
    }
  }
}

function rewrite(folder, links) {
  const db = connect(join(folder, databaseName));
  try {
    ensurePeopleSchema(db);
    const aliases = db.prepare('SELECT count(*) n FROM people_aliases').get().n;
    if (db.prepare('SELECT 1 FROM workbench_migrations WHERE name = ?').get(peopleMigration)) {
      return { alreadyApplied: true, before: aliases, after: db.prepare('SELECT count(*) n FROM people').get().n,
        pending: db.prepare("SELECT count(*) n FROM people WHERE status = 'pending-login'").get().n,
        unverifiedWeCom: db.prepare(`SELECT count(*) AS n FROM people p
          WHERE NOT EXISTS (SELECT 1 FROM employee_wecom_accounts w WHERE w.employee_id=p.id)
            AND NOT EXISTS (SELECT 1 FROM unclaimed_wecom_accounts u WHERE u.owner_key=p.id)`).get().n };
    }
    return immediate(db, () => {
      const at = stamp();
      const old = new Map();
      const linkedWeCom = new Map();
      const parent = new Map();
      const root = id => parent.has(id) ? root(parent.get(id)) : id;
      const joinIds = (a, b) => { if (root(a) !== root(b)) parent.set(root(b), root(a)); };
      function remember(id, name) {
        if (!legacyPersonId.test(id || '')) return;
        const entry = old.get(id) || { id };
        if (name && !entry.name) entry.name = name;
        old.set(id, entry);
        return entry;
      }
      const company = read(folder, 'sales-feishu-company.json', {});
      const accounts = db.prepare("SELECT key id, body FROM documents WHERE namespace = 'sales-accounts'").all()
        .filter(row => legacyPersonId.test(row.id)).map(row => [row.id, JSON.parse(row.body)]);
      const bossRow = db.prepare("SELECT body FROM documents WHERE namespace = 'sales-team-owner' AND key = 'value'").get();
      const boss = bossRow && JSON.parse(bossRow.body);
      const state = read(folder, 'wecom-sync.state.json', {});
      const config = read(folder, 'wecom-sync.config.json', {});
      const leads = db.prepare('SELECT body FROM customers').all().map(row => JSON.parse(row.body));
      const corps = new Set([config.corpId, ...leads.map(lead => lead.wecom?.corpId)].filter(Boolean));
      const corpId = corps.size === 1 ? [...corps][0] : config.corpId;
      function rememberWeCom(corp, user, name) {
        if (!corp || !user) return;
        const id = weComOwnerId(corp, user);
        remember(id, name).wecom = { corpId: corp, userId: user };
        linkedWeCom.set(corp + ':' + user, id);
        return id;
      }
      for (const lead of leads) {
        remember(lead.owner?.id, lead.owner?.name);
        const wecom = lead.wecom;
        if (wecom?.corpId && wecom.externalId && !wecom.local) {
          const id = rememberWeCom(wecom.corpId, wecom.memberId || state.seen?.[wecom.externalId]?.owner, lead.owner?.name);
          const owner = lead.wecomOwnerId ?? lead.owner?.id;
          if (id && id === owner) remember(owner).wecom = old.get(id).wecom;
        }
      }
      for (const user of new Set([...(state.members || []), ...Object.values(state.seen || {}).map(row => row.owner)].filter(Boolean))) {
        if (legacyPersonId.test(user)) remember(user);
        else rememberWeCom(corpId, user, state.memberNames?.[user]);
      }
      for (const row of Object.values(state.seen || {})) remember(row.ownerId);
      for (const user of config.notify?.managerUserIds || []) rememberWeCom(corpId, user);
      for (const [id, row] of accounts) {
        const entry = remember(id, row.member?.name || row.feishu?.name);
        entry.account = row;
        if (row.member?.name || row.feishu?.name) entry.name = row.member?.name || row.feishu.name;
        if (row.wecom?.userId) {
          const member = rememberWeCom(row.wecom.corpId, row.wecom.userId, row.wecom.name);
          if (member) joinIds(id, member);
        }
      }
      const chatRows = db.prepare('SELECT body FROM documents').all();
      const inspect = {
        has(id) { remember(id); return false; },
        get(id) { remember(id); return undefined; },
      };
      for (const lead of leads) rewritePeople(lead, inspect);
      for (const row of chatRows) rewritePeople(JSON.parse(row.body), inspect);
      for (const row of db.prepare('SELECT key FROM documents').all()) personKey(row.key, inspect);
      rekeyPeopleRows(db, inspect);
      const support = ['employee-collection.sqlite', 'wecom-notifications.sqlite'].filter(name => existsSync(join(folder, name)));
      for (const name of support) {
        const side = connect(join(folder, name));
        try {
          rekeyPeopleRows(side, inspect);
          if (name === 'wecom-notifications.sqlite' && hasTable(side, 'wecom_notifications')) {
            for (const { recipient } of side.prepare("SELECT DISTINCT recipient FROM wecom_notifications WHERE recipient <> ''").all()) {
              if (!legacyPersonId.test(recipient) && !recipient.startsWith('P-')) rememberWeCom(corpId, recipient);
            }
          }
        } finally { side.close(); }
      }
      for (const link of links) {
        const [left, right, extra] = link.split('=');
        const account = [...old.values()].filter(row => row.account && (row.id === left || row.name === left ||
          [row.account.feishu, ...Object.values(row.account.feishuByApp || {})]
            .some(identity => identity?.name === left || identity?.openId === left)));
        const wecom = [...old.values()].filter(row => row.id.startsWith('wecom-') &&
          (row.id === right || row.name === right || leads.some(lead => lead.owner?.id === row.id && lead.owner?.name === right)));
        if (extra !== undefined || account.length !== 1 || wecom.length !== 1) throw new Error('显式关联须各自唯一匹配一个飞书账号和一个企微负责人');
        joinIds(account[0].id, wecom[0].id);
      }
      const groups = Map.groupBy(old.values(), row => root(row.id));
      const map = new Map();
      for (const group of groups.values()) {
        const withAccount = group.filter(entry => entry.account);
        if (withAccount.length > 1) throw new Error('多个飞书账号指向同一企微成员，请先核对');
        const account = withAccount[0]?.account;
        const identities = [account?.feishu, ...Object.values(account?.feishuByApp || {})].filter(row => row?.openId && row.appId);
        const isAdmin = identities.some(row => row.openId === boss?.openId && row.appId === boss?.appId);
        const bindings = group.filter(entry => entry.wecom).map(entry => entry.wecom);
        if (new Set(bindings.map(item => item.corpId + ':' + item.userId)).size > 1) throw new Error('同一人员存在多个企微成员标识，请先核对');
        const pending = !identities.length;
        const id = insertPerson(db, {
          name: withAccount[0]?.name || group.find(entry => entry.name)?.name || '历史人员',
          role: isAdmin ? 'admin' : 'sales', status: pending ? 'pending-login' : 'active', ...bindings[0],
        }, at);
        if (isAdmin) map.set('manager', id);
        for (const row of group) {
          map.set(row.id, id);
          db.prepare('INSERT INTO people_aliases VALUES (?, ?)').run(row.id, id);
        }
        const verified = new Map();
        for (const row of identities) {
          const tenantKey = row.tenantKey || (row.openId === boss?.openId ? boss.tenantKey : undefined) || company.tenantKey;
          if (!tenantKey) throw new Error('旧飞书身份缺少可验证的公司租户');
          if (!verified.has(row.openId)) attachFeishu(db, id, { ...row, tenantKey }, at);
          verified.set(row.openId, { ...row, tenantKey });
        }
        const sessions = (account?.sessions || []).filter(session => {
          const identity = session.identity;
          const prior = verified.get(identity?.openId);
          return session.method === 'feishu' && prior && identity.appId === prior.appId && identity.tenantKey === prior.tenantKey;
        });
        if (account) db.prepare("INSERT INTO documents VALUES ('sales-accounts', ?, ?, 1, ?)")
          .run(id, JSON.stringify({ sessions }), at);
        auditPerson(db, id, null, 'migrate', at, { sourceCount: group.length, verifiedWeCom: Boolean(bindings.length) });
      }
      if (boss?.openId && !map.has('manager')) throw new Error('管理员飞书身份在旧账号中没有唯一匹配');
      const recipientMap = new Map(map);
      for (const [key, alias] of linkedWeCom) {
        const user = key.slice(key.indexOf(':') + 1);
        if (map.has(alias) && (!corpId || key.startsWith(corpId + ':'))) recipientMap.set(user, map.get(alias));
      }
      rewriteDocuments(db, map, recipientMap);
      rekeyPeopleRows(db, map);
      db.prepare("DELETE FROM documents WHERE namespace = 'sales-accounts' AND key NOT GLOB 'P-*'").run();
      db.prepare("DELETE FROM documents WHERE namespace = 'sales-team-owner'").run();
      let stateChanged = false;
      for (const row of Object.values(state.seen || {})) {
        const previous = map.get(row.owner) ?? map.get(row.ownerId);
        if (!previous) continue;
        row.ownerPersonId = previous;
        if (map.has(row.owner)) {
          const userId = db.prepare('SELECT wecom_user_id FROM people WHERE id = ?').get(previous)?.wecom_user_id;
          if (userId) row.owner = userId;
          else delete row.owner;
        }
        delete row.ownerId;
        stateChanged = true;
      }
      if (stateChanged) save(folder, 'wecom-sync.state.json', JSON.stringify(state, null, 2) + '\n');
      for (const name of support) {
        const side = connect(join(folder, name));
        try {
          if (name === 'wecom-notifications.sqlite' && hasTable(side, 'wecom_notifications')) {
            for (const { recipient } of side.prepare("SELECT DISTINCT recipient FROM wecom_notifications WHERE recipient <> ''").all()) {
              if (!recipientMap.has(recipient) && !recipient.startsWith('P-')) {
                const id = insertPerson(db, { name: '历史通知人员', status: 'pending-login',
                  ...(corpId ? { corpId, userId: recipient } : {}) }, at);
                recipientMap.set(recipient, id);
                auditPerson(db, id, null, 'migrate', at);
              }
            }
          }
          immediate(side, () => rekeyPeopleRows(side, map, { recipientMap }));
        } finally { side.close(); }
      }
      db.prepare('INSERT INTO workbench_migrations VALUES (?, ?)').run(peopleMigration, at);
      return { before: old.size, after: db.prepare('SELECT count(*) n FROM people').get().n,
        pending: db.prepare("SELECT count(*) n FROM people WHERE status = 'pending-login'").get().n,
        unverifiedWeCom: db.prepare('SELECT count(*) n FROM people WHERE wecom_user_id IS NULL').get().n,
        linked: links.length };
    });
  } finally { db.close(); }
}

function restore(folder, { backup, changes }) {
  if (dirname(resolve(backup)) !== join(folder, '.people-backups') ||
      !Array.isArray(changes) || changes.some(row => typeof row.name !== 'string' || basename(row.name) !== row.name ||
        !/\.(?:json|sqlite)(?:-wal|-shm|\.migrated|\.migration)?$/.test(row.name) || row.name === journal)) {
    throw new Error('人员迁移恢复日志无效');
  }
  for (const { name, existed } of changes) {
    if (existed) save(folder, name, readFileSync(join(backup, 'originals', name)));
    else rmSync(join(folder, name), { force: true });
  }
  rmSync(join(folder, journal));
}

function runMigration(folder, { apply = false, links = [], beforePublish = () => undefined }) {
  const unfinished = read(folder, journal, null);
  if (unfinished) {
    if (!apply) throw new Error('发现上次升级中断，请停服后执行 --apply 恢复');
    restore(folder, unfinished);
  }
  const stage = mkdtempSync(join(tmpdir(), 'sales-people-'));
  try {
    const originals = filesIn(folder);
    const fingerprints = new Map();
    for (const name of originals) {
      const bytes = readFileSync(join(folder, name));
      fingerprints.set(name, sha256(bytes));
      if (!name.endsWith('-shm')) writeFileSync(join(stage, name), bytes);
    }
    migrateJsonToSqlite(stage, { apply: true });
    const report = rewrite(stage, links);
    if (!apply || report.alreadyApplied) return { mode: apply ? 'apply' : 'dry-run', ...report };
    const chat = 'employee-wecom-chats.sqlite';
    if (existsSync(join(stage, chat))) {
      const legacy = connect(join(stage, chat));
      try { legacy.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } finally { legacy.close(); }
      renameSync(join(stage, chat), join(stage, chat + '.migrated'));
    }
    const staged = filesIn(stage).filter(name => !name.endsWith('-shm') && !name.endsWith('-wal'));
    const changed = [...new Set([...originals, ...staged])].filter(name => !staged.includes(name) ||
      sha256(readFileSync(join(stage, name))) !== fingerprints.get(name));
    const backup = join(folder, '.people-backups', stamp().replaceAll(':', '-') + '-' + randomUUID());
    mkdirSync(join(backup, 'originals'), { recursive: true, mode: 0o700 });
    const changes = changed.map(name => ({ name, existed: fingerprints.has(name) }));
    for (const name of originals) {
      const bytes = readFileSync(join(folder, name));
      if (sha256(bytes) !== fingerprints.get(name)) throw new Error('数据目录在演练期间发生变化，请先停服');
      writeFileSync(join(backup, 'originals', name), bytes, { flush: true, mode: 0o600 });
    }
    for (const name of originals.filter(name => name.endsWith('.sqlite'))) {
      const db = connect(join(backup, 'originals', name), true);
      try { db.prepare('VACUUM INTO ?').run(join(backup, name)); } finally { db.close(); }
    }
    // Recopy sidecars from the still-unchanged source after the logical snapshots.
    for (const name of originals.filter(name => /-(?:shm|wal)$/.test(name))) {
      copyFileSync(join(folder, name), join(backup, 'originals', name));
    }
    const manifest = { backup, changes };
    writeFileSync(join(backup, 'manifest.json'), JSON.stringify(manifest), { flush: true, mode: 0o600 });
    if (filesIn(folder).join('\n') !== originals.join('\n') || originals.some(name =>
      sha256(readFileSync(join(folder, name))) !== fingerprints.get(name))) throw new Error('数据目录在备份期间发生变化，请先停服');
    writeFileSync(join(folder, journal), JSON.stringify(manifest), { flag: 'wx', flush: true, mode: 0o600 });
    try {
      for (const [index, name] of changed.entries()) {
        beforePublish(index, name);
        if (staged.includes(name)) save(folder, name, readFileSync(join(stage, name)));
        else rmSync(join(folder, name));
      }
      rmSync(join(folder, journal));
    } catch (error) {
      restore(folder, manifest);
      throw error;
    }
    return { mode: 'apply', ...report, backup };
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

export function migratePeople(folder, options = {}) {
  folder = resolve(folder);
  if (!options.apply) return runMigration(folder, options);
  const lock = join(folder, lockName);
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('人员迁移正在占用数据目录');
    try { process.kill(pid, 0); }
    catch (error) {
      if (error.code !== 'ESRCH') throw error;
      rmSync(lock);
    }
  }
  try { writeFileSync(lock, String(process.pid), { flag: 'wx', flush: true, mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('人员迁移正在占用数据目录', { cause: error });
  }
  try { return runMigration(folder, options); } finally { rmSync(lock); }
}

function main(args) {
  const { values } = parseArgs({ args, options: {
    'data-dir': { type: 'string' }, 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' },
    link: { type: 'string', multiple: true },
  } });
  const folder = values['data-dir'];
  if (!folder || !existsSync(folder) || (values.apply && values['dry-run'])) {
    throw new Error('用法：node scripts/migrate-people.mjs --data-dir <目录> [--dry-run|--apply] [--link <飞书>=<企微>]');
  }
  console.log(JSON.stringify(migratePeople(folder, { apply: values.apply, links: values.link }), null, 2));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
