import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createDirectoryClient } from '../modules/wecom-directory/client.mjs';
import { accountHistory, syncAccountName } from '../wecom-account-history.mjs';
import { RequestError } from './request-error.mjs';

const status = new Map([[1,'active'], [2,'disabled'], [4,'inactive'], [5,'exited']]);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const directoryInterval = 30 * 60_000;
export const directoryKey = (tenant, corp, user) => JSON.stringify([tenant, corp, user]);

// A signed delete_user can be waiting for delivery to the host. Read the existing
// M1 receipt only. Never acknowledge the queue, and never trust a supplied event ID.
export function deletionEvidence(storage, binding, claimDatabase, now) {
  const { corp_id:corp, user_id:user, employee_id:owner, bound_at:boundAt } = binding;
  const proof = storage.doc('office-directory-state').get('deleted-account:' + JSON.stringify([corp,user]));
  if (proof?.owner === owner && proof.boundAt === boundAt) return proof;
  if (!claimDatabase) return null;
  let db;
  try {
    db = new DatabaseSync(claimDatabase(), { readOnly:true });
    const row = db.prepare(`SELECT event_id AS eventId,occurred FROM host_forward_queue
      WHERE event_type='delete_user' AND corp_id=? AND member_id=? AND occurred BETWEEN ? AND ?
      AND EXISTS (SELECT 1 FROM wecom_corps WHERE corp_id=? AND status='active')
      ORDER BY occurred DESC,event_id LIMIT 1`).get(corp,user,Math.floor(Date.parse(boundAt)/1000),Math.floor(now/1000),corp);
    return row?.eventId ? { owner, boundAt, ...row } : null;
  } catch { return null; }
  finally { db?.close(); }
}

export function createDirectorySync({ storage, directory, config, tenant, claimDatabase, now = Date.now,
  env = process.env, fetchImpl, client = createDirectoryClient, paused = () => false }) {
  const enabled = () => env.DSH_SALES_WECOM_DIRECTORY_SYNC === '1';
  const deletion = binding => deletionEvidence(storage,binding,claimDatabase,now());
  const states = storage.doc('wecom-directory-state');
  const runs = storage.doc('wecom-directory-runs');
  let running;
  function scope() {
    const cfg = config() || {}, tenantKey = tenant(), { corpId } = cfg;
    if (!tenantKey || !corpId) throw new RequestError(409, '请先核对公司及企微配置');
    const configRevision = digest([tenantKey, corpId, cfg.secret, cfg.agentSecret, cfg.agentId, cfg.revision]);
    return { cfg, tenantKey, corpId, configRevision, key: JSON.stringify([tenantKey, corpId]) };
  }

  function snapshot({ tenantKey, corpId, key }) {
    const accounts = new Map();
    const bindings = storage.read(db => db.prepare(`SELECT a.*,p.feishu_tenant FROM employee_wecom_accounts a
      JOIN people p ON p.id=a.employee_id WHERE a.corp_id=? ORDER BY a.id`).all(corpId));
    const excluded = new Set();
    for (const b of bindings) {
      if (b.feishu_tenant !== tenantKey) excluded.add(b.user_id);
      else accounts.set(b.user_id, { binding: b });
    }
    const queue = storage.read(db => db.prepare('SELECT * FROM unclaimed_wecom_accounts WHERE corp_id=? ORDER BY user_id').all(corpId));
    for (const row of queue) {
      if (row.tenant_key !== tenantKey) {
        if (row.tenant_key) excluded.add(row.user_id);
        continue;
      }
      accounts.set(row.user_id, { ...accounts.get(row.user_id), queue: row });
    }
    for (const [, row] of states.entries()) {
      if (row.tenantKey !== tenantKey || row.corpId !== corpId) continue;
      accounts.set(row.userId, { ...accounts.get(row.userId), state: row });
    }
    for (const id of excluded) accounts.delete(id);
    const run = runs.get(key);
    return { accounts, excluded, run, version: digest([run, bindings, queue, [...accounts]]) };
  }

  function observation(tenantKey, corpId, userId) {
    if (!enabled() || tenantKey !== tenant() || config()?.corpId !== corpId) return;
    const row = states.get(directoryKey(tenantKey,corpId,userId));
    if (row?.configRevision === scope().configRevision) return row;
  }

  function read() {
    const current = scope();
    const { accounts, run } = snapshot(current);
    const aliases = storage.read(db => new Map(db.prepare(`SELECT user_id,display_name FROM wecom_account_profiles
      WHERE corp_id=? AND display_name IS NOT NULL`).all(current.corpId).map(row => [row.user_id,row.display_name])));
    const items = [];
    for (const [userId, { binding, queue, state }] of accounts) {
      const active = binding?.status === 'active';
      const observed = enabled() && state?.configRevision === current.configRevision ? state : null;
      if (!active && !observed) continue;
      items.push({ userId, corpId: current.corpId, employeeId: active ? binding.employee_id : null,
        primary: active && Boolean(binding.is_primary), customAlias:aliases.get(userId), name: binding?.name || queue?.name || userId,
        directoryStatus: observed?.directoryStatus || 'unknown', liveName: observed?.liveName,
        liveAlias: observed?.liveAlias, lastCheckedAt: observed?.lastCheckedAt, lastSuccessfulAt: observed?.lastSuccessfulAt,
        lastNameChangedAt: observed?.lastNameChangedAt, consecutiveMissing: observed?.consecutiveMissing });
    }
    return { items, syncEnabled: enabled(), breaker: enabled() && run?.breaker || null };
  }

  async function execute(stopped, check) {
    if (!enabled() || paused() || storage.readOnly) throw new RequestError(409, '目录同步未启用或已暂停');
    const current = scope();
    const { cfg, tenantKey, corpId, configRevision, key } = current;
    if (!cfg.secret) throw new RequestError(409, '企微工作号凭证未配置');
    const before = snapshot(current);
    const api = client(cfg, { fetchImpl, now });
    const valid = () => !stopped() && enabled() && !paused() && scope().configRevision === configRevision;
    let listed;
    try { listed = await api.list(); }
    catch { throw new RequestError(502, '企微工作号列表读取失败，已保留上次观测'); }
    const ids = new Set(listed.filter(id => !before.excluded.has(id)));
    const baseline = before.run?.listSize ?? [...before.accounts.values()].filter(a => a.binding?.status === 'active').length;
    const drop = !ids.size || (baseline - ids.size >= 2 && ids.size < baseline * 0.7);
    const changed = before.run && before.run.configRevision !== configRevision;
    const results = new Map();
    if (!drop && !changed) {
      for (const id of new Set([...ids, ...before.accounts.keys()])) {
        if (!valid()) return { stale: true };
        results.set(id, await api.member(id));
      }
    }
    // 60111 for an account already absent from follow_user_list is an expected
    // business observation (e.g. legacy deleted zombie accounts), not an API fault.
    const failures = [...results.entries()].filter(([id, row]) =>
      row.errcode !== 0 && (row.errcode !== 60111 || ids.has(id))).length;
    const breaker = drop ? 'list_drop' : changed ? 'config_changed' :
      failures >= 2 && failures >= results.size * 0.3 ? 'member_errors' : null;
    return storage.transaction(() => {
      check();
      if (!valid() || snapshot(current).version !== before.version) return { stale: true };
      const at = new Date(now()).toISOString();
      runs.set(key, { configRevision, revision: (before.run?.revision || 0) + 1, breaker,
        listSize: breaker ? baseline : ids.size, observedSize: ids.size, failures, checkedAt: at });
      if (breaker) return { breaker };
      for (const [userId, row] of results) {
        const { binding, queue, state = {} } = before.accounts.get(userId) || {};
        const found = row.errcode === 0;
        const missing = row.errcode === 60111;
        const deleted = missing && binding && deletion(binding);
        const directoryStatus = deleted ? 'deleted' : missing ? 'missing_review' :
          found ? status.get(row.status) || 'unknown' : 'unknown';
        const previous = state.liveName || (binding?.status === 'active' ? binding.name : queue?.name);
        const name = found && typeof row.name === 'string' && row.name.trim();
        if (name && directoryStatus !== 'unknown') {
          // Only refresh existing records. Newly discovered members live in the
          // directory document until an ordinary binding or intake creates a row.
          if (binding?.status === 'active' || queue) directory.forWeCom(corpId, userId, name);
          else syncAccountName(storage,tenantKey,corpId,userId,previous,name,at);
        }
        const history = accountHistory(storage, tenantKey, corpId, userId);
        const renamed = name && directoryStatus !== 'unknown' && previous && previous !== userId && previous !== name;
        states.set(directoryKey(tenantKey,corpId,userId), {
          tenantKey, corpId, userId, liveName: name || state.liveName || '',
          liveAlias: found ? String(row.alias || '').trim() : state.liveAlias || '',
          directoryStatus, errcode: row.errcode, status: row.status ?? null,
          lastCheckedAt: at, lastSuccessfulAt: found ? at : state.lastSuccessfulAt || null,
          lastNameChangedAt: renamed ? at : state.lastNameChangedAt || history.lastNameChangedAt || null,
          missingSince: missing ? state.missingSince || at : null,
          consecutiveMissing: missing ? (state.consecutiveMissing || 0) + 1 : 0,
          evidenceSource: deleted ? 'delete_user' : 'user/get', configRevision, revision: (state.revision || 0) + 1,
        });
      }
      return { checked: results.size, failures };
    });
  }

  function sync(stopped = () => false, check = () => {}) {
    if (!running) running = execute(stopped, check).finally(() => { running = undefined; });
    return running;
  }
  return { enabled, read, sync, deletion, observation };
}
