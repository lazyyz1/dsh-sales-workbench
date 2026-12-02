// 连接状态聚合：企微（令牌 / 客户联系权限 / 出口 IP）、归档器、同步器、飞书写回
// 全部只读，不产生副作用；企微令牌在进程内缓存 5 分钟，避免频繁打 gettoken。
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { archiveSummary } from './chat-sync.mjs';
import { businessDate } from './sales-daily.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

const TOKEN_TTL = 5 * 60 * 1000;
let tokenCache = { value: null, at: 0, corpId: '' };

function readJson(path, fallback) {
  try {
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function wecomToken(corpId, secret, fetchImpl) {
  const now = Date.now();
  if (tokenCache.value && tokenCache.corpId === corpId && now - tokenCache.at < TOKEN_TTL) {
    return tokenCache.value;
  }
  const url = 'https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid='
    + encodeURIComponent(corpId) + '&corpsecret=' + encodeURIComponent(secret);
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
  const data = await response.json();
  if (data.errcode) {
    throw Object.assign(new Error(data.errmsg || 'gettoken 失败'), { code: data.errcode });
  }
  tokenCache = { value: data.access_token, at: now, corpId };
  return data.access_token;
}

export async function probeWecom(override, { fetchImpl = fetch, workerHome = HERE, readSyncConfig } = {}) {
  const config = readSyncConfig ? readSyncConfig() : readJson(join(workerHome, 'wecom-sync.config.json'), null);
  const corpId = (override?.corpId || config?.corpId || '').trim();
  const secret = (override?.secret || config?.secret || '').trim();
  if (!corpId || !secret) {
    return { ok: false, stage: 'config', message: '还没有填写企微 CorpID / Secret' };
  }
  let token;
  try {
    token = await wecomToken(corpId, secret, fetchImpl);
  } catch (error) {
    return {
      ok: false,
      stage: 'token',
      corpId,
      code: error.code ?? null,
      message: error.message,
    };
  }
  // 客户联系权限：能拿到「配置了客户联系的成员」才算通
  let permission = false;
  let members = 0;
  let code = null;
  let message = '';
  try {
    const response = await fetchImpl(
      'https://qyapi.weixin.qq.com/cgi-bin/externalcontact/get_follow_user_list?access_token='
        + encodeURIComponent(token),
      { signal: AbortSignal.timeout(8000) },
    );
    const data = await response.json();
    code = data.errcode ?? 0;
    if (!data.errcode) {
      permission = true;
      members = Array.isArray(data.follow_user) ? data.follow_user.length : 0;
    } else {
      message = data.errmsg || '';
    }
  } catch (error) {
    message = error.message;
  }
  return {
    ok: permission,
    stage: permission ? 'ready' : 'permission',
    corpId,
    token: true,
    permission,
    members,
    code,
    message,
    ip: config?.egressIp || null,
  };
}

export function noContactPermission(state, at = Date.now()) {
  return state.warningDay === businessDate(at) ? Object.values(state.memberWarnings || {})
    .filter(row => row.code === 84061).map(row => ({ memberId: row.userId, code: row.code })) : [];
}

export const readWeComSyncState = (workerHome = HERE) => readJson(join(workerHome, 'wecom-sync.state.json'), {});

function probeSync(workerHome, workerLogStatus) {
  const PID_FILE = join(workerHome, 'wecom-sync.pid');
  const LOG = join(workerHome, 'sync.log');
  const pid = existsSync(PID_FILE) ? Number(readFileSync(PID_FILE, 'utf8').trim()) : 0;
  const state = readWeComSyncState(workerHome);
  const seen = state.seen && typeof state.seen === 'object' ? Object.keys(state.seen).length : 0;
  const pending = state.pending && typeof state.pending === 'object' ? Object.keys(state.pending).length : 0;
  let { lastLine = '', lastScan = '' } = workerLogStatus?.() || {};
  try {
    if (!lastLine && existsSync(LOG)) {
      const lines = readFileSync(LOG, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
      lastLine = lines[lines.length - 1] || '';
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (lines[i].includes('扫描完成')) {
          lastScan = lines[i];
          break;
        }
      }
    }
  } catch { /* 日志读不到不影响 */ }
  return {
    running: alive(pid),
    pid: pid || null,
    baselineDone: Boolean(state.baselineDone),
    seen,
    pending,
    lastScan,
    lastLine,
    noContactPermission: noContactPermission(state),
  };
}

export async function connectionStatus({ leads = [], aiTable, archiveHome, workerHome = HERE, fetchImpl = fetch, workerLogStatus,
  readSyncConfig, syncStatus, hostCollection = true } = {}) {
  const wecom = await probeWecom(undefined, { fetchImpl, workerHome, readSyncConfig });
  const archive = hostCollection ? await archiveSummary({ archiveHome, fetchImpl }).catch(() => ({ online: false })) :
    { online: false, disabled: true };
  const sync = syncStatus?.() ?? (hostCollection ? probeSync(workerHome, workerLogStatus) : { running: false, disabled: true });
  const wecomLeads = leads.filter(item => item.wecom);
  const feishuOk = wecomLeads.filter(item => item.feishuSync === '已同步').length;
  const feishuFail = wecomLeads.filter(item => item.feishuSync && item.feishuSync !== '已同步' && (!aiTable || item.feishuSync !== '同步中')).length;
  const lastWrite = aiTable ? aiTable.lastWrite || null : wecomLeads
    .flatMap(item => [
      item.feishuSyncedAt,
      item.feishuStageAt,
      ...(Array.isArray(item.events) ? item.events.map(event => event?.at) : []),
    ])
    .filter(Boolean)
    .sort()
    .pop() || null;
  return {
    checkedAt: new Date().toISOString(),
    wecom,
    archive: {
      online: Boolean(archive.online),
      ...(archive.disabled && { disabled: true, reason: 'host-archive-disabled' }),
      version: archive.version || null,
      conversations: archive.conversations ?? 0,
      messages: archive.messages ?? 0,
      lastAt: archive.lastAt || null,
    },
    sync,
    feishu: {
      leads: wecomLeads.length,
      synced: feishuOk,
      failed: feishuFail,
      lastWrite,
    },
  };
}
