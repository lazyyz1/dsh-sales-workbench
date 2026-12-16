#!/usr/bin/env node
import { closeSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { businessDate } from './sales-daily.mjs';
import { contactImport, createWeComContactApi, matchingClues } from './wecom-contact-api.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
import { createWorkbenchConfig } from './workbench-config.mjs';
import { createSandbox } from './sandbox.mjs';
import { connect, databaseName } from './store/schema.mjs';

const emptyState = () => ({ baselineDone: false, memberContacts: {}, seen: {}, pending: {}, missing: {}, members: [], memberWarnings: {} });
const wait = ms => new Promise(done => setTimeout(done, ms));
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const clueVersion = clues => createHash('sha256').update(JSON.stringify(clues)).digest('hex');

function stateLock(path) {
  const lock = path + '.lock';
  let fd;
  try { fd = openSync(lock, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(readFileSync(lock, 'utf8'));
    if (!Number.isInteger(pid) || pid <= 0) throw new Error('同步状态正在使用，请稍后重试。');
    try { process.kill(pid, 0); }
    catch (failure) {
      if (failure.code !== 'ESRCH') throw failure;
      unlinkSync(lock);
      fd = openSync(lock, 'wx');
    }
    if (fd === undefined) throw new Error('同步状态正在使用，请停止另一同步器后重试。');
  }
  try {
    try { writeFileSync(fd, String(process.pid)); }
    finally { closeSync(fd); }
  } catch (error) {
    unlinkSync(lock);
    throw error;
  }
  return () => unlinkSync(lock);
}

export function createWeComSync({ config, statePath, fetchImpl = fetch, workbenchRequest = fetchImpl, workbenchOrigin, now = Date.now, sleep = wait, intakeSince,
  listLeads, ingestNewCustomer, applyLifecycle, discoverMembers, relayDirectory = false, persistence, strictRemoval = false, recoverSinceOnBaseline = false,
  log = (...parts) => console.log(stamp(), ...parts), warn = (...parts) => console.warn(stamp(), 'WARN', ...parts) }) {
  const { corpId, secret } = config;
  const maxPerTick = Math.max(1, Math.floor(Number(config.maxPerTick) || 40));
  let activeState;
  const { get, detail, memberName: lookupName } = createWeComContactApi(config, { fetchImpl, now, sleep,
    onTrustedIpError(ip) {
      if (!activeState) return;
      const previous = activeState.trustedIp;
      if (previous?.status === 'blocked' && previous.ip === (ip || '') && previous.corpId === corpId) return;
      const at = now();
      activeState.trustedIp = { status: 'blocked', ip: ip || '', corpId, at };
      const changes = activeState.trustedIpChanges ??= [];
      if (ip && (changes.at(-1)?.ip !== ip || changes.at(-1)?.corpId !== corpId)) {
        changes.push({ id: randomUUID(), ip, corpId, at });
      }
      save(activeState);
    } });
  const workbench = workbenchOrigin || 'http://127.0.0.1:' + (config.workbenchPort || 3083);
  const worker = !listLeads && { 'x-sales-pilot': createHash('sha256').update('sales-wecom-import:' + secret).digest('hex') };
  const names = new Map(), nameFetchedAt = new Map();
  const retryMemberNames = new Map();

  function load() {
    const state = { ...emptyState(), ...(persistence ? persistence.load() : existsSync(statePath) ? readJson(statePath) : null) };
    for (const key of ['seen', 'missing', 'pending', 'memberWarnings', 'memberContacts']) {
      state[key] = Object.assign(Object.create(null), state[key]);
    }
    return state;
  }

  function save(state) {
    if (persistence) return persistence.save(state);
    const temp = statePath + '.tmp';
    writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    renameSync(temp, statePath);
  }

  const leadRows = listLeads || (async () => (await workbenchCall()).leads);
  const importLead = ingestNewCustomer || workbenchCall;
  const lifecycleLead = applyLifecycle || workbenchCall;
  const lock = persistence ? () => () => {} : () => stateLock(statePath);

  async function workbenchCall(body) {
    const response = await workbenchRequest(workbench + '/sales/api/lead', { headers: worker, signal: AbortSignal.timeout(60000),
      ...(body ? { method: 'POST', headers: { 'content-type': 'application/json', ...worker }, body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); }
    catch (error) { throw new Error(`工作台返回非 JSON 响应（HTTP ${response.status}）`, { cause: error }); }
    if (!response.ok) throw Object.assign(new Error(data?.error || `工作台返回 ${response.status}`), { status: response.status });
    return data;
  }

  function warnMember(state, userId, error, message, dryRun = false) {
    const key = JSON.stringify([userId, String(error.code || 'unknown')]);
    const previous = Object.hasOwn(state.memberWarnings, key) && state.memberWarnings[key];
    if (!previous) warn(message + error.message);
    state.memberWarnings[key] = { userId, code: error.code || 'unknown', count: (previous?.count || 0) + 1 };
    if (error.code === 84061 && !dryRun) save(state);
  }

  function startDay(state, dryRun) {
    const date = businessDate(now());
    if (state.warningDay === date) return;
    const counts = Object.values(state.memberWarnings);
    if (state.warningDay && counts.length) {
      log(`${state.warningDay} 成员错误汇总：` + counts.map(row => `${row.userId}/${row.code} × ${row.count}`).join('，'));
    }
    state.warningDay = date;
    state.memberWarnings = {};
    if (!dryRun) save(state);
  }

  function denied(state, userId) {
    return Object.hasOwn(state.memberWarnings, JSON.stringify([userId, '84061']));
  }

  async function scan(state, dryRun) {
    startDay(state, dryRun);
    const follow = await get('/externalcontact/get_follow_user_list');
    if (!Array.isArray(follow.follow_user)) throw new Error('企微未返回客户联系成员列表');
    const members = [...new Set(follow.follow_user.filter(value => typeof value === 'string' && value))];
    state.members = members;
    if (!dryRun && (discoverMembers || relayDirectory)) {
      const profiles = [];
      let budget = 20;
      for (const userId of members) {
        let name;
        if (budget && (!names.has(userId) || now() - nameFetchedAt.get(userId) >= 1800000) && !(retryMemberNames.get(userId) > now())) {
          budget--;
          try {
            name = await lookupName(userId);
            names.set(userId, name);
            nameFetchedAt.set(userId, now());
            retryMemberNames.delete(userId);
          } catch {
            // 无权读取显示名时仍登记账号，通讯录变更也可补上名字。
            retryMemberNames.set(userId, now() + 3600000);
          }
        }
        profiles.push({ userId, name });
      }
      if (discoverMembers) await discoverMembers(corpId, profiles);
      else if (relayDirectory) {
        for (let start = 0; start < profiles.length; start += 100) {
          await workbenchCall({ action: 'wecom-directory', corpId, members: profiles.slice(start, start + 100) });
        }
      }
    }
    const present = new Map();
    const additions = new Set();
    let complete = true;
    let readable = 0;
    for (const member of members) {
      if (denied(state, member)) continue;
      try {
        const result = await get('/externalcontact/list', { userid: member });
        // WeCom omits an empty repeated field in some responses.
        if (result.external_userid != null && !Array.isArray(result.external_userid)) throw new Error('客户列表格式有误');
        readable++;
        const previous = new Set(Object.hasOwn(state.memberContacts, member) ? state.memberContacts[member] : []);
        const current = [...new Set((result.external_userid || []).filter(id => typeof id === 'string' && id))];
        state.memberContacts[member] = current;
        for (const id of current) {
          if (!previous.has(id)) additions.add(id);
          if (!present.has(id)) present.set(id, new Set());
          present.get(id).add(member);
        }
      } catch (error) {
        if (error.code !== 84061) complete = false;
        warnMember(state, member, error, `拉 ${member} 的客户列表失败，本轮跳过：`, dryRun);
      }
    }
    log(`扫描完成：${members.length} 名成员，${present.size} 位外部联系人。`);
    if (!dryRun && complete && state.trustedIp?.status === 'blocked') {
      state.trustedIp = { status: 'ok', ip: '', corpId, at: now() };
      save(state);
    }
    return { present, additions, complete: complete && (readable > 0 || members.length === 0),
      removalComplete: complete && (!strictRemoval || readable === members.length) && (readable > 0 || members.length === 0) };
  }

  async function memberName(state, member, dryRun) {
    if (names.has(member)) return names.get(member);
    try {
      const name = await lookupName(member);
      names.set(member, name);
      nameFetchedAt.set(member, now());
      return name;
    } catch (error) {
      warnMember(state, member, error, `取员工姓名失败 userid=${member}：`, dryRun);
      return member;
    }
  }

  function baseline(state, present) {
    for (const externalId of present.keys()) {
      if (!Object.hasOwn(state.seen, externalId)) state.seen[externalId] = { at: new Date(now()).toISOString(), baseline: true };
    }
    state.baselineDone = true;
  }

  async function importContact(state, id, backfill, dryRun, knownContact) {
    const contact = knownContact || await detail(id);
    const first = contact.follows.find(item => Number(item.createtime) > 0);
    if (!first) throw new Error('follow_user 缺少有效的 userid / createtime');
    const ownerName = await memberName(state, first.userid, dryRun);
    if (!dryRun) {
      const result = await importLead(contactImport(corpId, id, contact, first, ownerName, backfill));
      log(`已导入 ${contact.name} → ${ownerName}（${result.created ? '新建' : '更新'}）`);
    }
    return { at: new Date(now()).toISOString(), owner: first.userid, name: contact.name, ownerName,
      matchingClues: true, followers: contact.follows.map(item => item.userid), clueSnapshot: clueVersion(matchingClues(contact, first)) };
  }

  async function lifecycle(state, id, kind, extra = {}) {
    const seen = state.seen[id];
    const signature = JSON.stringify([kind, extra.memberId]);
    if (seen.operation?.signature !== signature) {
      seen.operation = { signature, id: randomUUID() };
      save(state);
    }
    const result = await lifecycleLead({ action: 'wecom-lifecycle', corpId, externalId: id, kind, operationId: seen.operation.id, ...extra });
    delete seen.operation;
    return result;
  }

  function reconcile(state, rows, present, complete) {
    for (const row of rows) {
      if (row.corpId !== corpId || typeof row.externalId !== 'string') continue;
      const seen = state.seen[row.externalId] ??= { at: new Date(now()).toISOString() };
      delete state.pending[row.externalId];
      if (row.ownerId?.startsWith('P-')) seen.ownerPersonId = row.ownerId;
      delete seen.baseline;
      seen.matchingClues = row.matchingClues === true || Object.hasOwn(row, 'createtime');
      const candidates = present.get(row.externalId);
      if (row.memberId) seen.owner = row.memberId;
      else if (candidates?.size === 1 && complete) seen.owner = [...candidates][0];
      // Existing uncounted missing entries are from the previous synchronizer.
      if (row.removed) state.missing[row.externalId] = { count: 2, removed: true };
      else if (state.missing[row.externalId]?.removed) delete state.missing[row.externalId];
      else if (!complete && !candidates && !state.missing[row.externalId]?.removed) delete state.missing[row.externalId];
    }
  }

  async function tick({ rebuild = false } = {}) {
    const unlock = lock();
    try {
      const state = load();
      activeState = state;
      const leads = await leadRows();
      if (!Array.isArray(leads)) throw new Error('工作台没有返回客资列表');
      const scanStartedAt = now();
      const { present, additions, complete, removalComplete } = await scan(state, false);
      if (rebuild) {
        for (const id of Object.keys(state.seen)) if (state.seen[id].baseline) delete state.seen[id];
        state.baselineDone = false;
        delete state.backfillDone;
        delete state.intakeSinceApplied;
      }
      reconcile(state, leads, present, complete);
      if (!state.baselineDone) {
        if (!complete) throw new Error('客户列表不完整，暂不建立基线');
        if (recoverSinceOnBaseline && intakeSince) {
          for (const id of present.keys()) if (!Object.hasOwn(state.seen, id)) {
            state.pending[id] = { at: new Date(now()).toISOString() };
          }
        } else baseline(state, present);
        state.baselineDone = true;
        save(state);
        log(`已建立基线（${present.size} 位存量客户，未导入）。`);
        if (!recoverSinceOnBaseline || !intakeSince) return { scanned: present.size, added: 0, baseline: true };
      }
      for (const id of additions) {
        if (!Object.hasOwn(state.seen, id)) state.pending[id] ??= { at: new Date(now()).toISOString() };
      }
      if (complete && intakeSince && intakeSince !== state.intakeSinceApplied) {
        if (recoverSinceOnBaseline || Date.parse(intakeSince) < Date.parse(state.intakeSinceApplied)) {
          for (const id of present.keys()) {
            if (!state.seen[id]?.baseline) continue;
            delete state.seen[id];
            state.pending[id] ??= { at: new Date(now()).toISOString() };
          }
        }
        state.intakeSinceApplied = intakeSince;
      }
      if (complete) {
        for (const id of Object.keys(state.pending)) if (!present.has(id)) delete state.pending[id];
      }
      // Persist the difference as work before spending this scan's detail budget.
      save(state);
      let added = 0;
      let processed = 0;
      const observed = [...present];
      const first = (observed.findIndex(([id]) => id === state.scanCursor) + 1) % (observed.length || 1);
      const rotated = [...observed.slice(first), ...observed.slice(0, first)];
      const fresh = ([id]) => Object.hasOwn(state.pending, id) && !Object.hasOwn(state.seen, id);
      if (intakeSince) {
        const candidates = [];
        for (const [id] of rotated.filter(fresh).slice(0, maxPerTick)) {
          state.scanCursor = id;
          try {
            const contact = await detail(id);
            const at = Number(contact.follows.find(item => Number(item.createtime) > 0)?.createtime) * 1000;
            if (!Number.isFinite(at)) throw new Error('企微尚未返回有效添加时间');
            if (at < Date.parse(intakeSince)) {
              state.seen[id] = { at: new Date(now()).toISOString(), baseline: true };
              delete state.pending[id];
            } else candidates.push({ id, contact, at });
          } catch (error) {
            state.pending[id] = { at: new Date(now()).toISOString(), error: error.message };
            warn('进线详情待重试：' + error.message);
          }
        }
        for (const { id, contact } of candidates.sort((a, b) => a.at - b.at)) {
          try {
            state.seen[id] = await importContact(state, id, false, false, contact);
            delete state.pending[id];
            added++;
            save(state);
          } catch (error) {
            state.pending[id] = { at: new Date(now()).toISOString(), error: error.message };
            warn('新增客资待重试：' + error.message);
          }
        }
        save(state);
        return { scanned: present.size, added };
      }
      // 负责人对不上的（老板刚在企微移交过的）排在最前面，下一轮就能识别，不用等轮转
      const moved = ([id, owners]) => { const row = Object.hasOwn(state.seen, id) && state.seen[id];
        return Boolean(row && !row.baseline && row.owner && !owners.has(row.owner)); };
      for (const [id, owners] of [...rotated.filter(fresh), ...rotated.filter(row => !fresh(row) && moved(row)),
        ...rotated.filter(row => !fresh(row) && !moved(row))]) {
        if (processed >= maxPerTick) break;
        state.scanCursor = id;
        const seen = Object.hasOwn(state.seen, id) && state.seen[id];
        try {
          if (!seen && fresh([id])) {
            processed++;
            state.seen[id] = await importContact(state, id, false, false);
            delete state.pending[id];
            save(state);
            added++;
            continue;
          }
          if (!seen || seen.baseline) continue;
          if (state.missing[id]?.removed || seen.operation?.signature === JSON.stringify(['removed', undefined])) {
            processed++;
            await lifecycle(state, id, 'restored');
            seen.refreshRelations = true;
            delete state.missing[id];
            save(state);
            continue;
          }
          delete state.missing[id];
          if (seen.matchingClues && seen.owner && owners.has(seen.owner) && !seen.refreshRelations &&
              [...owners].every(user => user === seen.owner || seen.followers?.includes(user))) {
            seen.followers = [...owners];
            continue;
          }
          processed++;
          const contact = await detail(id);
          const current = contact.follows.find(item => item.userid === seen.owner);
          if (current) {
            const clues = matchingClues(contact, current);
            if (!seen.matchingClues || seen.clueSnapshot !== clueVersion(clues)) {
              await lifecycle(state, id, 'matching-clues', { memberId: current.userid, matchingClues: clues });
              seen.matchingClues = true;
            }
            seen.clueSnapshot = clueVersion(clues);
          } else if (!denied(state, seen.owner) && state.members.includes(seen.owner)) {
            const next = contact.follows.find(item => state.members.includes(item.userid));
            if (next) {
              const clues = matchingClues(contact, next);
              const observed = clueVersion([seen.owner,next.userid,clues]);
              if (seen.lastTransferObservation !== observed) {
                await lifecycle(state, id, 'owner-changed', { memberId: next.userid,
                  ownerName: await memberName(state, next.userid, false), matchingClues: clues });
                seen.lastTransferObservation = observed;
              }
            }
          }
          seen.followers = contact.follows.map(item => item.userid);
          delete seen.refreshRelations;
          save(state);
        } catch (error) {
          if (!seen) state.pending[id] = { at: new Date(now()).toISOString(), error: error.message };
          warn(`同步 ${id} 失败：${error.message}`);
        }
      }
      for (const id of Object.keys(state.seen)) {
        const seen = state.seen[id];
        if (seen.baseline || present.has(id)) continue;
        const missing = state.missing[id];
        if (missing?.removed) continue;
        if (!removalComplete || (seen.owner && (denied(state, seen.owner) || !state.members.includes(seen.owner)))) {
          if (!seen.operation) delete state.missing[id];
          continue;
        }
        const count = Math.min(2, (missing?.count || 0) + 1);
        state.missing[id] = { count };
        if (count < 2 || processed >= maxPerTick) continue;
        processed++;
        try {
          const result = await lifecycle(state, id, 'removed', { scanStartedAt });
          if (result?.staleObservation) delete state.missing[id];
          else state.missing[id].removed = true;
          save(state);
        } catch (error) { warn(`记录 ${id} 流失失败：${error.message}`); }
      }
      // Positive observations reset a consecutive absence even if this scan's budget was exhausted.
      for (const id of present.keys()) if (!state.missing[id]?.removed && !state.seen[id]?.operation) delete state.missing[id];
      save(state);
      return { scanned: present.size, added };
    } finally { activeState = undefined; unlock(); }
  }

  async function importExisting({ dryRun = false, stopped = () => false } = {}) {
    const unlock = dryRun ? null : lock();
    try {
      const state = load();
      if (!dryRun) activeState = state;
      if (!dryRun) {
        const leads = await leadRows();
        if (!Array.isArray(leads)) throw new Error('工作台没有返回客资列表');
        reconcile(state, leads, new Map(), true);
        save(state);
      }
      if (!state.baselineDone) {
        const { present, complete } = await scan(state, dryRun);
        if (!complete) throw new Error('客户列表不完整，暂不建立基线');
        baseline(state, present);
        if (!dryRun) save(state);
      }
      const ids = Object.keys(state.seen).filter(id => state.seen[id]?.baseline);
      const distribution = new Map();
      let imported = 0;
      let failed = 0;
      for (let offset = 0; offset < ids.length && !stopped(); offset += maxPerTick) {
        for (const id of ids.slice(offset, offset + maxPerTick)) {
          if (stopped()) break;
          try {
            const result = await importContact(state, id, true, dryRun);
            const row = distribution.get(result.owner) || { memberId: result.owner, ownerName: result.ownerName, count: 0 };
            row.count++;
            distribution.set(result.owner, row);
            if (!dryRun) {
              state.seen[id] = result;
              delete state.pending[id];
              save(state);
              imported++;
            }
          } catch (error) {
            failed++;
            warn(`存量客户 ${id} 未能${dryRun ? '核对' : '导入'}：${error.message}`);
          }
        }
        if (offset + maxPerTick < ids.length && !stopped()) await sleep(Math.max(30, Number(config.intervalSec) || 60) * 1000);
      }
      if (!dryRun && !stopped() && !failed && !Object.values(state.seen).some(row => row.baseline)) {
        state.backfillDone = new Date(now()).toISOString();
        save(state);
      }
      const report = { mode: dryRun ? 'dry-run' : 'import-existing', candidates: ids.length,
        ready: [...distribution.values()].reduce((sum, row) => sum + row.count, 0), imported, failed,
        owners: [...distribution.values()] };
      log('存量客户结果', JSON.stringify(report));
      return report;
    } finally { if (!dryRun) activeState = undefined; unlock?.(); }
  }

  return { tick, importExisting };
}

export async function runWeComSync(argv = process.argv.slice(2), overrides = {}) {
  const flag = name => argv.includes('--' + name);
  const opt = name => argv[argv.indexOf('--' + name) + 1];
  if (flag('managed') && !process.connected) return;
  const pathFor = (name, fallback) => {
    const value = flag(name) && opt(name);
    if (flag(name) && (!value || value.startsWith('--'))) throw new Error('请填写 --' + name + ' 的文件路径');
    return resolve(value || join(HERE, fallback));
  };
  const configPath = pathFor('config', 'wecom-sync.config.json');
  const statePath = pathFor('state', 'wecom-sync.state.json');
  const folder = flag('data-dir') ? pathFor('data-dir') : process.env.DSH_SALES_LAB_DATA;
  let fetchImpl = overrides.fetchImpl || fetch;
  let config;
  if (folder) {
    const settings = createWorkbenchConfig(folder, { readOnly: true });
    config = settings.get('worker');
    if (!config) throw new Error('工作台尚未导入企微同步配置');
    const read = callback => {
      const db = connect(join(folder, databaseName));
      try { return callback(db); } finally { db.close(); }
    };
    const sandbox = createSandbox({ readConfig: () => settings.get('sandbox'), storage: {
      read, transaction: work => work(),
    } });
    fetchImpl = sandbox.guard(fetchImpl);
  } else {
    if (process.env.DSH_SALES_SANDBOX === '1') throw new Error('测试实例的同步器须使用工作台数据目录');
    if (!existsSync(configPath)) throw new Error('缺少企微同步配置文件');
    config = readJson(configPath);
  }
  if (flag('workbench-port')) {
    const port = Number(opt('workbench-port'));
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('同步器回调端口无效。');
    config.workbenchPort = port;
  }
  config.corpId = String(config.corpId || '').trim();
  config.secret = String(config.secret || '').trim();
  if (!/^ww[A-Za-z0-9]+$/.test(config.corpId)) throw new Error('CorpID 格式不对，应为 ww 开头的企业 ID。');
  if (config.secret.length < 20) throw new Error('Secret 太短，请填写自建应用的 Secret。');
  const intakeSince = flag('intake-since') ? opt('intake-since') : undefined;
  if (flag('intake-since') && !Number.isFinite(Date.parse(intakeSince))) throw new Error('进线恢复起点无效。');
  const sync = createWeComSync({ config, statePath, relayDirectory: true, ...overrides, fetchImpl, intakeSince });
  if (flag('dry-run') && !flag('import-existing')) throw new Error('--dry-run 需与 --import-existing 一起使用。');
  if (flag('import-existing') && flag('rebuild')) throw new Error('请分开执行 --import-existing 与 --rebuild。');
  if (flag('import-existing')) return sync.importExisting({ dryRun: flag('dry-run'), stopped: overrides.stopped });
  if (flag('once')) return sync.tick({ rebuild: flag('rebuild') });

  let stopping = false;
  let wake;
  const stop = () => { stopping = true; wake?.(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  if (flag('managed')) process.on('disconnect', stop);
  try {
    let rebuild = flag('rebuild');
    while (!stopping) {
      try { await sync.tick({ rebuild, stopped: () => stopping }); rebuild = false; }
      catch (error) { console.warn(stamp(), 'WARN 本轮同步失败：' + error.message); }
      if (!stopping) await new Promise(done => {
        const timer = setTimeout(done, Math.max(30, Number(config.intervalSec) || 60) * 1000);
        wake = () => { clearTimeout(timer); done(); };
      });
    }
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    process.off('disconnect', stop);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  runWeComSync().then(result => {
    if (result?.failed) process.exitCode = 1;
  }).catch(error => {
    console.error('同步器异常退出：' + error.message);
    process.exitCode = 1;
  });
}
