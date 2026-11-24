#!/usr/bin/env node
import { closeSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { businessDate } from './sales-daily.mjs';
import { weComOwnerId } from './sales-wecom-login.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const API = 'https://qyapi.weixin.qq.com/cgi-bin';
const tokenErrors = new Set([42001, 40014]);
const hints = {
  40013: 'CorpID 无效', 40001: 'Secret 无效（或已被重置）',
  60020: '本机出口 IP 未加入该自建应用的「可信 IP」白名单',
  48002: '应用没有「客户联系」权限，需主管理员在客户与上下游里授权', 301002: '没有该接口权限',
};
const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const emptyState = () => ({ baselineDone: false, seen: {}, pending: {}, missing: {}, members: [], memberWarnings: {} });
const wait = ms => new Promise(done => setTimeout(done, ms));
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const matchingClues = (contact, follow) => ({
  name: contact.name, corpName: contact.corpName, remark: follow.remark, description: follow.description,
  remark_corp_name: follow.remark_corp_name, remark_mobiles: follow.remark_mobiles, createtime: Number(follow.createtime) || null,
});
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

export function createWeComSync({ config, statePath, fetchImpl = fetch, now = Date.now, sleep = wait,
  log = (...parts) => console.log(stamp(), ...parts), warn = (...parts) => console.warn(stamp(), 'WARN', ...parts) }) {
  const { corpId, secret } = config;
  const maxPerTick = Math.max(1, Math.floor(Number(config.maxPerTick) || 40));
  const gap = Math.max(0, Number(config.callGapMs ?? 120));
  const workbench = 'http://127.0.0.1:' + (config.workbenchPort || 3083);
  const worker = { 'x-sales-pilot': createHash('sha256').update('sales-wecom-import:' + secret).digest('hex') };
  let token;
  let called = false;
  const names = new Map();

  function load() {
    const state = existsSync(statePath) ? { ...emptyState(), ...readJson(statePath) } : emptyState();
    for (const key of ['seen', 'missing', 'pending', 'memberWarnings']) {
      state[key] = Object.assign(Object.create(null), state[key]);
    }
    return state;
  }

  function save(state) {
    const temp = statePath + '.tmp';
    writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', 'utf8');
    renameSync(temp, statePath);
  }

  async function api(path, query) {
    if (called && gap) await sleep(gap);
    called = true;
    const url = new URL(API + path);
    url.search = new URLSearchParams(query);
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
    if (!response.ok) throw new Error(`企微 HTTP ${response.status}（${path}）`);
    const data = await response.json();
    if (data.errcode !== 0) {
      const hint = hints[data.errcode];
      const detail = `企微接口失败（${path}）：errcode=${data.errcode} ${data.errmsg || ''}`;
      throw Object.assign(new Error(hint ? `${detail} → ${hint}` : detail), { code: data.errcode });
    }
    return data;
  }

  async function accessToken() {
    if (!token || token.until <= now()) {
      const body = await api('/gettoken', { corpid: corpId, corpsecret: secret });
      if (!body.access_token) throw new Error('企微未返回 access_token');
      token = { value: body.access_token, until: now() + Math.max(0, (Number(body.expires_in || 7200) - 300) * 1000) };
    }
    return token.value;
  }

  async function get(path, query = {}) {
    try { return await api(path, { ...query, access_token: await accessToken() }); }
    catch (error) {
      if (!tokenErrors.has(error.code)) throw error;
      token = undefined;
      return api(path, { ...query, access_token: await accessToken() });
    }
  }

  async function workbenchCall(body) {
    const response = await fetchImpl(workbench + '/sales/api/lead', { headers: worker, signal: AbortSignal.timeout(60000),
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
    const present = new Map();
    let complete = true;
    let readable = 0;
    for (const member of members) {
      if (denied(state, member)) continue;
      try {
        const result = await get('/externalcontact/list', { userid: member });
        // WeCom omits an empty repeated field in some responses.
        if (result.external_userid != null && !Array.isArray(result.external_userid)) throw new Error('客户列表格式有误');
        readable++;
        for (const id of result.external_userid || []) {
          if (typeof id !== 'string' || !id) continue;
          if (!present.has(id)) present.set(id, new Set());
          present.get(id).add(member);
        }
      } catch (error) {
        if (error.code !== 84061) complete = false;
        warnMember(state, member, error, `拉 ${member} 的客户列表失败，本轮跳过：`, dryRun);
      }
    }
    log(`扫描完成：${members.length} 名成员，${present.size} 位外部联系人。`);
    return { present, complete: complete && (readable > 0 || members.length === 0) };
  }

  async function detail(id) {
    const follows = [];
    const cursors = new Set();
    let cursor;
    let contact;
    do {
      const data = await get('/externalcontact/get', { external_userid: id, ...(cursor ? { cursor } : {}) });
      contact ||= data.external_contact;
      follows.push(...(data.follow_user ?? []));
      cursor = data.next_cursor;
      if (cursor && cursors.has(cursor)) throw new Error('企微客户详情分页游标重复');
      cursors.add(cursor);
    } while (cursor);
    if (!contact || contact.external_userid !== id) throw new Error('企微未返回客户详情');
    return { name: String(contact.name || '').trim() || '企微客户 ' + id.slice(-6), corpName: contact.corp_name || contact.corp_full_name,
      follows: follows.filter(item => typeof item?.userid === 'string' && item.userid)
        .sort((a, b) => (Number(a.createtime) || Infinity) - (Number(b.createtime) || Infinity)) };
  }

  async function memberName(state, member, dryRun) {
    if (names.has(member)) return names.get(member);
    try {
      const data = await get('/user/get', { userid: member });
      const name = String(data.name || '').trim() || member;
      names.set(member, name);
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

  async function importContact(state, id, backfill, dryRun) {
    const contact = await detail(id);
    const first = contact.follows.find(item => Number(item.createtime) > 0);
    if (!first) throw new Error('follow_user 缺少有效的 userid / createtime');
    const ownerName = await memberName(state, first.userid, dryRun);
    if (!dryRun) {
      const result = await workbenchCall({ action: 'wecom-import', corpId, externalId: id, name: contact.name,
        memberId: first.userid, ownerName, enteredAt: new Date(Number(first.createtime) * 1000).toISOString(),
        addWay: Number(first.add_way) || 0, backfill, matchingClues: matchingClues(contact, first) });
      log(`已导入 ${contact.name} → ${ownerName}（${result.created ? '新建' : '更新'}）`);
    }
    return { at: new Date(now()).toISOString(), owner: first.userid, name: contact.name, ownerName,
      matchingClues: true, clueSnapshot: clueVersion(matchingClues(contact, first)) };
  }

  async function lifecycle(state, id, kind, extra = {}) {
    const seen = state.seen[id];
    const signature = JSON.stringify([kind, extra.memberId]);
    if (seen.operation?.signature !== signature) {
      seen.operation = { signature, id: randomUUID() };
      save(state);
    }
    await workbenchCall({ action: 'wecom-lifecycle', corpId, externalId: id, kind, operationId: seen.operation.id, ...extra });
    delete seen.operation;
  }

  function reconcile(state, rows, present, complete) {
    for (const row of rows) {
      if (row.corpId !== corpId || typeof row.externalId !== 'string') continue;
      const seen = state.seen[row.externalId] ??= { at: new Date(now()).toISOString() };
      delete seen.baseline;
      seen.matchingClues = row.matchingClues === true || Object.hasOwn(row, 'createtime');
      const candidates = present.get(row.externalId);
      if (row.memberId) seen.owner = row.memberId;
      else if (row.ownerId) {
        const matching = state.members.find(id => weComOwnerId(corpId, id) === row.ownerId);
        if (matching || (seen.owner && weComOwnerId(corpId, seen.owner) !== row.ownerId)) seen.owner = matching;
      }
      // Existing uncounted missing entries are from the previous synchronizer.
      if (row.removed) state.missing[row.externalId] = { count: 2, removed: true };
      else if (!complete && !candidates && !state.missing[row.externalId]?.removed) delete state.missing[row.externalId];
    }
  }

  async function tick({ rebuild = false } = {}) {
    const unlock = stateLock(statePath);
    try {
      const state = load();
      const { leads } = await workbenchCall();
      if (!Array.isArray(leads)) throw new Error('工作台没有返回客资列表');
      const { present, complete } = await scan(state, false);
      if (rebuild) {
        for (const id of Object.keys(state.seen)) if (state.seen[id].baseline) delete state.seen[id];
        state.baselineDone = false;
      }
      reconcile(state, leads, present, complete);
      if (!state.baselineDone) {
        if (!complete) throw new Error('客户列表不完整，暂不建立基线');
        baseline(state, present);
        save(state);
        log(`已建立基线（${present.size} 位存量客户，未导入）。`);
        return { scanned: present.size, added: 0, baseline: true };
      }
      let added = 0;
      let processed = 0;
      const observed = [...present];
      const first = (observed.findIndex(([id]) => id === state.scanCursor) + 1) % (observed.length || 1);
      for (const [id, owners] of [...observed.slice(first), ...observed.slice(0, first)]) {
        if (processed >= maxPerTick) break;
        state.scanCursor = id;
        const seen = Object.hasOwn(state.seen, id) && state.seen[id];
        try {
          if (!seen) {
            processed++;
            state.seen[id] = await importContact(state, id, false, false);
            delete state.pending[id];
            save(state);
            added++;
            continue;
          }
          if (seen.baseline) continue;
          if (state.missing[id]?.removed || seen.operation?.signature === JSON.stringify(['removed', undefined])) {
            processed++;
            await lifecycle(state, id, 'restored');
            delete state.missing[id];
            save(state);
            continue;
          }
          delete state.missing[id];
          if (!seen.owner || (seen.matchingClues && owners.size === 1 && owners.has(seen.owner)) || processed >= maxPerTick) continue;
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
          } else {
            const next = contact.follows.find(item => state.members.includes(item.userid));
            if (next) {
              await lifecycle(state, id, 'owner-changed', { memberId: next.userid,
                ownerName: await memberName(state, next.userid, false), matchingClues: matchingClues(contact, next) });
              seen.owner = next.userid;
              seen.clueSnapshot = clueVersion(matchingClues(contact, next));
            }
          }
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
        if (!complete || (seen.owner && denied(state, seen.owner))) {
          if (!seen.operation) delete state.missing[id];
          continue;
        }
        const count = Math.min(2, (missing?.count || 0) + 1);
        state.missing[id] = { count };
        if (count < 2 || processed >= maxPerTick) continue;
        processed++;
        try {
          await lifecycle(state, id, 'removed');
          state.missing[id].removed = true;
          save(state);
        } catch (error) { warn(`记录 ${id} 流失失败：${error.message}`); }
      }
      // Positive observations reset a consecutive absence even if this scan's budget was exhausted.
      for (const id of present.keys()) if (!state.missing[id]?.removed && !state.seen[id]?.operation) delete state.missing[id];
      save(state);
      return { scanned: present.size, added };
    } finally { unlock(); }
  }

  async function importExisting({ dryRun = false, stopped = () => false } = {}) {
    const unlock = dryRun ? null : stateLock(statePath);
    try {
      const state = load();
      if (!dryRun) {
        const { leads } = await workbenchCall();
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
        if (offset + maxPerTick < ids.length && !stopped()) await sleep(Math.max(30, Number(config.intervalSec) || 120) * 1000);
      }
      const report = { mode: dryRun ? 'dry-run' : 'import-existing', candidates: ids.length,
        ready: [...distribution.values()].reduce((sum, row) => sum + row.count, 0), imported, failed,
        owners: [...distribution.values()] };
      log('存量客户结果', JSON.stringify(report));
      return report;
    } finally { unlock?.(); }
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
  if (!existsSync(configPath)) throw new Error(`缺少配置文件：${configPath}，请从 wecom-sync.config.example.json 复制。`);
  const config = readJson(configPath);
  if (flag('workbench-port')) {
    const port = Number(opt('workbench-port'));
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('同步器回调端口无效。');
    config.workbenchPort = port;
  }
  config.corpId = String(config.corpId || '').trim();
  config.secret = String(config.secret || '').trim();
  if (!/^ww[A-Za-z0-9]+$/.test(config.corpId)) throw new Error('CorpID 格式不对，应为 ww 开头的企业 ID。');
  if (config.secret.length < 20) throw new Error('Secret 太短，请填写自建应用的 Secret。');
  const sync = createWeComSync({ config, statePath, ...overrides });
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
        const timer = setTimeout(done, Math.max(30, Number(config.intervalSec) || 120) * 1000);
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
