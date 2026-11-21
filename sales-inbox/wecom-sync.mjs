#!/usr/bin/env node
/**
 * 企微「客户联系」→ 销售工作台 常驻同步器
 *
 * 设计原则
 *  - 只认「新增」：首次运行建立基线，不把历史客户灌进工作台。
 *  - 归属真实接待人：取 follow_user 里 createtime 最早的那位，而不是脚本传的 memberId。
 *  - 失败不吞：导入失败的客户留在 pending，下一轮重试；成功才写 seen。
 *  - 不依赖公网：纯出站轮询，只需企微后台把本机出口 IP 加进自建应用的「可信 IP」。
 *
 * 用法
 *   node wecom-sync.mjs --once          # 跑一轮就退出，验证连通性
 *   node wecom-sync.mjs                 # 常驻轮询
 *   node wecom-sync.mjs --rebuild       # 丢弃基线重新建立（不会重复导入，靠工作台侧去重）
 */

import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = name => argv.includes('--' + name);
const optOf = name => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null;
};

const configPath = resolve(optOf('config') || join(HERE, 'wecom-sync.config.json'));
const statePath = resolve(optOf('state') || join(HERE, 'wecom-sync.state.json'));

const sleep = ms => new Promise(done => setTimeout(done, ms));
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const log = (...parts) => console.log(stamp(), ...parts);
const warn = (...parts) => console.warn(stamp(), 'WARN', ...parts);

function loadConfig() {
  if (!existsSync(configPath)) {
    console.error(`缺少配置文件：${configPath}`);
    console.error('复制 wecom-sync.config.example.json 为 wecom-sync.config.json 后填入 corpId / secret。');
    process.exit(2);
  }
  const raw = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  const config = {
    corpId: String(raw.corpId || '').trim(),
    secret: String(raw.secret || '').trim(),
    workbenchPort: Number(raw.workbenchPort || 3083),
    intervalSec: Math.max(30, Number(raw.intervalSec || 120)),
    callGapMs: Math.max(0, Number(raw.callGapMs ?? 120)),
    importExisting: raw.importExisting === true,
    maxPerTick: Math.max(1, Number(raw.maxPerTick || 40)),
  };
  if (!/^ww[A-Za-z0-9]+$/.test(config.corpId)) {
    console.error('corpId 格式不对，应为 ww 开头的企业 ID。');
    process.exit(2);
  }
  if (config.secret.length < 20) {
    console.error('secret 太短，请填写自建应用的 Secret。');
    process.exit(2);
  }
  return config;
}

const config = loadConfig();

/* ── 工作台本地接口 ─────────────────────────────────────────── */

const WORKBENCH = `http://127.0.0.1:${config.workbenchPort}`;
const workbenchAuth = { 'x-sales-pilot': createHash('sha256').update('sales-wecom-import:' + config.secret).digest('hex') };

async function workbenchReady() {
  try {
    const response = await fetch(`${WORKBENCH}/sales/api/lead`, { headers: workbenchAuth, signal: AbortSignal.timeout(5000) });
    if (!response.ok) return `工作台返回 ${response.status}`;
    const data = await response.json();
    if (!Array.isArray(data.leads)) return '工作台没有返回客资列表';
    return null;
  } catch (error) {
    return `连不上工作台 ${WORKBENCH}：${error.message}`;
  }
}

async function importLead(payload) {
  const response = await fetch(`${WORKBENCH}/sales/api/lead`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...workbenchAuth },
    body: JSON.stringify({ action: 'wecom-import', ...payload }),
    signal: AbortSignal.timeout(60000),
  });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* 非 JSON，保留原文 */ }
  if (response.status === 409) return { skipped: true, reason: data?.error || '该客户已归属其他接待人' };
  if (!response.ok) throw new Error(data?.error || `工作台返回 ${response.status}`);
  return { created: data?.created === true, lead: data?.lead };
}

/* ── 企微 API ───────────────────────────────────────────────── */

const API = 'https://qyapi.weixin.qq.com/cgi-bin';
let tokenCache = { value: '', expiresAt: 0 };

const TOKEN_ERRORS = {
  40013: 'CorpID 无效',
  40001: 'Secret 无效（或已被重置）',
  60020: '本机出口 IP 未加入该自建应用的「可信 IP」白名单',
  48002: '应用没有「客户联系」权限，需主管理员在客户与上下游里授权',
  301002: '没有该接口权限',
};

async function wecomGet(path, query = {}, { retryToken = true } = {}) {
  const url = new URL(API + path);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`企微 HTTP ${response.status}（${path}）`);
  const data = await response.json();
  if (data.errcode === 0) return data;
  if (data.errcode === 42001 || data.errcode === 40014) {
    tokenCache = { value: '', expiresAt: 0 };
    if (retryToken) return wecomGet(path, query, { retryToken: false });
  }
  const hint = TOKEN_ERRORS[data.errcode];
  const detail = `企微接口失败（${path}）：errcode=${data.errcode} ${data.errmsg || ''}`;
  throw new Error(hint ? `${detail} → ${hint}` : detail);
}

async function getToken(force = false) {
  if (!force && tokenCache.value && Date.now() < tokenCache.expiresAt) return tokenCache.value;
  const data = await wecomGet('/gettoken', { corpid: config.corpId, corpsecret: config.secret });
  tokenCache = { value: data.access_token, expiresAt: Date.now() + (Number(data.expires_in || 7200) - 300) * 1000 };
  return tokenCache.value;
}

async function followUserList(token) {
  const data = await wecomGet('/externalcontact/get_follow_user_list', { access_token: token });
  return Array.isArray(data.follow_user) ? data.follow_user.filter(Boolean) : [];
}

async function externalList(token, userId) {
  const data = await wecomGet('/externalcontact/list', { access_token: token, userid: userId });
  return Array.isArray(data.external_userid) ? data.external_userid.filter(Boolean) : [];
}

async function externalDetail(token, externalUserId) {
  const data = await wecomGet('/externalcontact/get', { access_token: token, external_userid: externalUserId });
  if (!data || !data.external_contact) return null;
  // follow_user 在响应顶层，不在 external_contact 里；必须显式合并，否则归属永远取不到
  return {
    ...data.external_contact,
    follow_user: Array.isArray(data.follow_user) ? data.follow_user : [],
  };
}

const nameCache = new Map();

async function memberName(token, userId) {
  if (nameCache.has(userId)) return nameCache.get(userId);
  try {
    const data = await wecomGet('/user/get', { access_token: token, userid: userId });
    const name = String(data.name || '').trim() || userId;
    nameCache.set(userId, name);
    return name;
  } catch (error) {
    warn(`取员工姓名失败 userid=${userId}：${error.message}`);
    nameCache.set(userId, userId);
    return userId;
  }
}

/* ── 状态 ───────────────────────────────────────────────────── */

function loadState() {
  if (!existsSync(statePath)) return { baselineDone: false, seen: {}, pending: {}, missing: {} };
  try {
    const raw = JSON.parse(readFileSync(statePath, 'utf8').replace(/^\uFEFF/, ''));
    return {
      baselineDone: raw.baselineDone === true,
      seen: raw.seen && typeof raw.seen === 'object' ? raw.seen : {},
      pending: raw.pending && typeof raw.pending === 'object' ? raw.pending : {},
      missing: raw.missing && typeof raw.missing === 'object' ? raw.missing : {},
    };
  } catch (error) {
    warn(`状态文件损坏，按空状态处理：${error.message}`);
    return { baselineDone: false, seen: {}, pending: {}, missing: {} };
  }
}

function saveState(state) {
  const temp = statePath + '.tmp';
  writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  renameSync(temp, statePath);
}

/* ── 主流程 ─────────────────────────────────────────────────── */

const hash = (...parts) => createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 24);

/** 一轮：拉全量好友表 → 找差集 → 逐个导入 */
async function tick(state) {
  const token = await getToken();

  let userIds;
  try {
    userIds = await followUserList(token);
  } catch (error) {
    throw new Error(`拿不到「配置了客户联系的成员」列表：${error.message}`);
  }
  if (userIds.length === 0) {
    warn('这个企业还没有成员被配置客户联系权限，同步无事可做。');
    return { scanned: 0, added: 0 };
  }

  // externalId -> { members: Set, order: [] }
  const present = new Map();
  for (const userId of userIds) {
    let list;
    try {
      list = await externalList(token, userId);
    } catch (error) {
      warn(`拉 ${userId} 的客户列表失败，本轮跳过此人：${error.message}`);
      continue;
    }
    for (const externalId of list) {
      if (!present.has(externalId)) present.set(externalId, new Set());
      present.get(externalId).add(userId);
    }
    await sleep(config.callGapMs);
  }

  log(`扫描完成：${userIds.length} 名成员，${present.size} 位外部联系人。`);

  // 首次运行：只建基线，不导入历史
  if (!state.baselineDone && !config.importExisting) {
    for (const externalId of present.keys()) {
      state.seen[externalId] = { at: new Date().toISOString(), baseline: true };
    }
    state.baselineDone = true;
    saveState(state);
    log(`已建立基线（${present.size} 位存量客户，未导入）。之后新增的客户才会进工作台。`);
    return { scanned: present.size, added: 0, baseline: true };
  }
  state.baselineDone = true;

  // 差集：见过的之外，加上上轮失败的
  const candidates = [];
  for (const externalId of present.keys()) {
    if (!state.seen[externalId]) candidates.push(externalId);
  }
  for (const externalId of Object.keys(state.pending)) {
    if (present.has(externalId) && !candidates.includes(externalId)) candidates.push(externalId);
  }

  // 流失/删好友：记一笔，工作台暂不消费
  for (const externalId of Object.keys(state.seen)) {
    if (present.has(externalId) || state.seen[externalId]?.baseline) continue;
    if (!state.missing[externalId]) {
      state.missing[externalId] = { at: new Date().toISOString() };
      log(`客户已不在任何成员的好友列表里：${externalId}（疑似删除或离职转接）`);
    }
  }

  let added = 0;
  let failed = 0;
  for (const externalId of candidates.slice(0, config.maxPerTick)) {
    try {
      const contact = await externalDetail(token, externalId);
      if (!contact || contact.external_userid !== externalId) throw new Error('企微未返回客户详情');

      const follows = Array.isArray(contact.follow_user) ? contact.follow_user : [];
      if (follows.length === 0) throw new Error('客户详情里没有 follow_user，无法确定接待人');

      // 真实接待人 = 最早添加的那位
      const first = follows
        .filter(item => item && item.userid && Number(item.createtime) > 0)
        .sort((a, b) => Number(a.createtime) - Number(b.createtime))[0];
      if (!first) throw new Error('follow_user 缺少有效的 userid / createtime');

      const ownerName = await memberName(token, first.userid);
      const enteredAt = new Date(Number(first.createtime) * 1000).toISOString();
      const name = String(contact.name || '').trim() || `企微客户 ${externalId.slice(-6)}`;

      const result = await importLead({
        corpId: config.corpId,
        externalId,
        name,
        memberId: first.userid,
        ownerName,
        enteredAt,
        addWay: Number(first.add_way) || 0,
      });

      if (result.skipped) {
        log(`跳过 ${name}：${result.reason}`);
      } else {
        added += 1;
        log(`已导入 ${name} → ${ownerName}（${result.created ? '新建' : '更新'}，飞书 ${result.lead?.feishuSync || '未知'}）`);
      }
      state.seen[externalId] = { at: new Date().toISOString(), owner: first.userid, name };
      delete state.pending[externalId];
    } catch (error) {
      failed += 1;
      state.pending[externalId] = { at: new Date().toISOString(), error: error.message };
      warn(`导入 ${externalId} 失败，留待下轮：${error.message}`);
    }
    await sleep(config.callGapMs);
  }

  saveState(state);
  const backlog = Object.keys(state.pending).length;
  if (added || failed) log(`本轮结果：新增 ${added}，失败 ${failed}，待重试 ${backlog}。`);
  return { scanned: present.size, added };
}

async function main() {
  log(`配置：${configPath}`);
  log(`工作台：${WORKBENCH}　轮询间隔：${config.intervalSec}s　企微 CorpID：${config.corpId}`);

  const problem = await workbenchReady();
  if (problem) {
    console.error(`${problem}\n先确认工作台已在 ${config.workbenchPort} 端口启动，再跑同步器。`);
    process.exit(3);
  }
  log('工作台可达。');

  const state = loadState();
  if (flag('rebuild')) {
    state.baselineDone = false;
    state.seen = {};
    state.missing = {};
    log('已清空基线，本轮重新建立。');
  }

  if (config.importExisting && !state.baselineDone) {
    warn('importExisting=true：本次会把全部存量客户导入工作台。');
  }

  if (flag('once')) {
    const result = await tick(state);
    log('单轮结束。', JSON.stringify(result));
    return;
  }

  let stopping = false;
  const stop = signal => {
    if (stopping) return;
    stopping = true;
    log(`收到 ${signal}，保存状态后退出。`);
    try { saveState(state); } catch { /* 已尽力 */ }
    process.exit(0);
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  while (!stopping) {
    try {
      await tick(state);
    } catch (error) {
      warn(`本轮失败：${error.message}`);
      if (/可信 IP|没有「客户联系」权限|Secret|CorpID/.test(error.message)) {
        console.error('配置类错误，先修好再继续跑，已暂停 60 秒后重试。');
        await sleep(60000);
        continue;
      }
    }
    await sleep(config.intervalSec * 1000);
  }
}

main().catch(error => {
  console.error('同步器异常退出：', error.message);
  process.exit(1);
});
