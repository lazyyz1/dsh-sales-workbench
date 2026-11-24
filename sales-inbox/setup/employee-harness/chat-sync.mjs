// 企微聊天记录：触发本地采集 → 读归档库 → 合并进客资 profile
// 归档器（WeComArchive 0.0.18）随插件一起分发，放在 ./archive/ 下，
// 首次运行自动拉起，采集后用 node:sqlite 只读打开它写出的 serverData/archive.db。
import { execFile, spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { archiveMessageTypes, archivePayloadColumns, serializeArchiveMessage } from './archive-messages.mjs';

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));

const employeeRuntime = Boolean(process.env.DSH_SALES_EMPLOYEE_PORT);
const archiveAddress = '127.0.0.1:' + (employeeRuntime ? '19812' : '9812');
const ARCHIVE_BASE = 'http://' + archiveAddress;
const DEFAULT_ARCHIVE_HOME = join(HERE, 'archive');

// 归档库里的系统会话，不是客户，跳过
const SKIP_NAMES = [
  '智能助理', '文件传输助手', '企业微信团队', '企业微信开发者中心', '微信团队',
  '上下游', '学员联系', '系统通知', '行业资讯', '企业邮箱', '微盘', '企业微信',
  '企业微信通知', '腾讯电子签',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizeName(raw) {
  const name = String(raw ?? '').trim();
  const owner = process.env.DSH_SALES_LOCAL_WECOM_OWNER?.trim();
  if (!owner) return name;
  if (name.startsWith(owner + '、')) return name.slice(owner.length + 1).trim();
  return name.endsWith('、' + owner) ? name.slice(0, -owner.length - 1).trim() : name;
}

function cleanText(raw) {
  return String(raw ?? '')
    .replace(/\[敏感数据已脱敏\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeForSingleQuoted(text) {
  return String(text).replace(/'/g, "''");
}

// access token 由 DPAPI 保护，只有当前 Windows 用户能解
async function readAccessToken(archiveHome) {
  const file = join(archiveHome, 'serverData', 'access-token.dpapi');
  if (!existsSync(file)) {
    throw new Error('找不到 access-token.dpapi，WeComArchive 可能还没初始化过');
  }
  const script = [
    'Add-Type -AssemblyName System.Security',
    `$b=[IO.File]::ReadAllBytes('${escapeForSingleQuoted(file)}')`,
    "$u=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')",
    '[Console]::Out.Write([Text.Encoding]::UTF8.GetString($u))',
  ].join('; ');
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { timeout: 20000, windowsHide: true },
  );
  const token = String(stdout || '').trim();
  if (!token) throw new Error('解不开 access token');
  return token;
}

async function callApi(path, token, options = {}) {
  const init = { ...options, headers: { Authorization: `Bearer ${token}`, ...(options.headers || {}) } };
  if (init.body && typeof init.body === 'object') {
    init.body = JSON.stringify(init.body);
    init.headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(ARCHIVE_BASE + path, init);
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`WeComArchive ${path} 返回 ${response.status}${detail ? '：' + detail.slice(0, 120) : ''}`);
  }
  return response.json();
}

async function isServerUp() {
  try {
    const response = await fetch(`${ARCHIVE_BASE}/api/v1/health`, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}

// 员工插件使用单独的回环地址和数据目录，避免连到电脑上原来运行的采集器。
// windowsHide 只压得住控制台，Tauri 的窗口得再调一次 ShowWindow(SW_HIDE) 收掉
async function launchArchive(archiveHome) {
  const exe = join(archiveHome, 'WeComArchive.exe');
  if (!existsSync(exe)) throw new Error('找不到 WeComArchive.exe');
  const env = employeeRuntime ? {
    ...process.env,
    WECOM_ARCHIVE_SERVER_LISTEN: archiveAddress,
    WECOM_ARCHIVE_SERVER_DATA: join(archiveHome, 'serverData'),
    WECOM_ARCHIVE_SERVER_ALLOW_REMOTE: 'false',
    WEBVIEW2_USER_DATA_FOLDER: join(archiveHome, 'webview2'),
  } : process.env;
  const child = spawn(exe, [], { cwd: archiveHome, env, detached: true, stdio: 'ignore', windowsHide: true });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
  hideArchiveWindow(child.pid);
}

function hideArchiveWindow(pid) {
  // 内联 -Command 里的 Add-Type 会被引号转义打坏，改成跑独立脚本文件
  const scriptPath = join(HERE, 'hide-archive.ps1');
  if (!existsSync(scriptPath)) return;
  try {
    const helper = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath, '-ArchiveProcessId', String(pid)],
      // 注意：这里不能加 detached，detached 的子进程里 Add-Type + ShowWindow 会静默失效
      { stdio: 'ignore', windowsHide: true },
    );
    helper.once('error', () => {});
  } catch { /* 隐藏失败不影响采集 */ }
}

async function ensureServer(archiveHome) {
  if (await isServerUp()) return { started: false };
  await launchArchive(archiveHome);
  for (let i = 0; i < 30; i += 1) {
    await sleep(1000);
    if (await isServerUp()) return { started: true };
  }
  throw new Error('WeComArchive 启动后 30 秒仍未监听 ' + archiveAddress);
}

export async function runCollection(token, timeoutMs, sourceRoot, { call = callApi, signal = AbortSignal.timeout(timeoutMs) } = {}) {
  const query = new URLSearchParams({ data_redaction: 'true', include_media: 'false' });
  if (sourceRoot) query.set('source_root', sourceRoot);
  try {
    await call('/api/v1/collections/local?' + query, token, { method: 'POST', signal });
    for (;;) {
      const progress = await call('/api/v1/collections/local/progress', token, { signal });
      if (!progress.running) return progress;
      await wait(800, undefined, { signal });
    }
  } catch (error) {
    if (!signal.aborted) throw error;
    throw Object.assign(new Error('本次等待已超时，本机采集器可能还在后台处理。'), { code: 'COLLECTION_TIMEOUT', status: 504 });
  }
}

export async function readCollectionProgress(archiveHome = DEFAULT_ARCHIVE_HOME) {
  const token = await readAccessToken(archiveHome);
  return callApi('/api/v1/collections/local/progress', token, { signal: AbortSignal.timeout(3500) });
}

export async function collectorAvailability(archiveHome) {
  if (!await isServerUp()) return 'offline';
  try {
    const progress = await readCollectionProgress(archiveHome);
    return progress.running === true ? 'busy' : progress.running === false ? 'idle' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

function readArchive(archiveHome, allowedSourceIds) {
  const dbFile = join(archiveHome, 'serverData', 'archive.db');
  if (!existsSync(dbFile)) throw new Error('找不到 archive.db，先采集一次');
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const conversations = db.prepare(`
      select conversation_id as id,
             display_name    as name,
             conversation_type as type,
             last_message_at as lastAt
      from conversations
    `).all();
    const messages = db.prepare(`
      select conversation_id as convId,
             sender_id       as sender,
             sent_at         as at,
             direction       as direction,
             message_type    as msgType,
             body_text       as text
             ${Array.isArray(allowedSourceIds) ? ', source_instance_id as sourceId' : ''}
      from messages
      order by sent_at asc
    `).all();
    if (!Array.isArray(allowedSourceIds)) return { conversations, messages };
    const allowed = new Set(allowedSourceIds);
    const scopedMessages = messages.filter(item => allowed.has(item.sourceId));
    const conversationsWithMessages = new Set(scopedMessages.map(item => item.convId));
    return { conversations: conversations.filter(item => conversationsWithMessages.has(item.id)), messages: scopedMessages };
  } finally {
    db.close();
  }
}

/** 归档总览：会话列表 + 每会话消息数与最后一句预览，供「企微归档」页用。 */
export function listArchive(archiveHome = DEFAULT_ARCHIVE_HOME) {
  const { conversations, messages } = readArchive(archiveHome);
  const buckets = new Map();
  for (const message of messages) {
    if (!buckets.has(message.convId)) buckets.set(message.convId, []);
    buckets.get(message.convId).push(message);
  }
  const list = conversations.map((conversation) => {
    const rows = buckets.get(conversation.id) || [];
    const last = rows.length ? rows[rows.length - 1] : null;
    return {
      id: conversation.id,
      name: conversation.name,
      type: conversation.type,
      lastAt: conversation.lastAt,
      count: rows.length,
      lastFrom: last ? (last.direction === 'outgoing' ? '我' : '客户') : '',
      lastText: last ? String(last.text || '').slice(0, 60) : '',
    };
  }).sort((a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || '')));
  return { conversations: list, totalMessages: messages.length };
}

/** 单个会话的全部消息。 */
export function readConversation(conversationId, archiveHome = DEFAULT_ARCHIVE_HOME) {
  const { conversations, messages } = readArchive(archiveHome);
  const conversation = conversations.find((item) => item.id === conversationId);
  if (!conversation) throw new Error('会话不存在，可能已被清理');
  return {
    conversation: { id: conversation.id, name: conversation.name, type: conversation.type, lastAt: conversation.lastAt },
    messages: messages
      .filter((message) => message.convId === conversationId)
      .map((message) => ({
        at: message.at,
        from: message.direction === 'outgoing' ? '我' : '客户',
        text: cleanText(message.text),
        type: message.msgType,
      })),
  };
}

export function readLocalCustomerChat({ archiveHome = DEFAULT_ARCHIVE_HOME, name, salesName }) {
  const file = join(archiveHome, 'serverData', 'archive.db');
  if (!existsSync(file)) return { status: 'not-collected' };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const names = new Set([name]);
    if (salesName) {
      names.add(salesName + '、' + name);
      names.add(name + '、' + salesName);
    }
    const matches = db.prepare(`SELECT c.conversation_id id, m.source_instance_id source
      FROM conversations c JOIN messages m ON m.conversation_id = c.conversation_id
      WHERE c.conversation_type = 'direct' AND trim(c.display_name) IN (?, ?, ?)
      AND m.direction IN ('incoming', 'outgoing') AND m.message_type IN (${archiveMessageTypes})
      GROUP BY c.conversation_id, m.source_instance_id`).all(...[...names, '', ''].slice(0, 3));
    if (matches.length !== 1 || !matches[0].source) return { status: matches.length ? 'ambiguous' : 'unmatched' };
    const { id, source } = matches[0];
    const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const columns = new Set(db.prepare('PRAGMA table_info(messages)').all().map(row => row.name));
    const messages = db.prepare(`SELECT stable_message_id id, sent_at at, direction, body_text body, message_type type,
      ${archivePayloadColumns(columns)}
      FROM messages WHERE source_instance_id = ? AND conversation_id = ?
      AND direction IN ('incoming', 'outgoing') AND message_type IN (${archiveMessageTypes})
      ORDER BY sent_at, stable_message_id`).all(source, id)
      .flatMap(row => {
        const body = row.id && serializeArchiveMessage(row);
        return body ? [{ id: hash([source, row.id]), at: row.at, direction: row.direction, ...body }] : [];
      });
    return { status: 'matched', source: hash([source, id]), messages };
  } finally { db.close(); }
}

/** 只触发一次采集，不做合并（归档页的「采集」按钮用）。 */
export async function collectNow({ archiveHome = DEFAULT_ARCHIVE_HOME, timeoutMs = 180000, sourceRoot } = {}) {
  const serverStarted = await ensureServer(archiveHome);
  const token = await readAccessToken(archiveHome);
  const progress = await callApi('/api/v1/collections/local/progress', token, { signal: AbortSignal.timeout(3500) });
  if (progress.running !== false) throw Object.assign(new Error('本机采集器正在运行或状态未知'), { code: 'COLLECTOR_BUSY', status: 409 });
  const stage = await runCollection(token, timeoutMs, sourceRoot);
  return { stage, serverStarted };
}

/** 归档器自身的运行状态：版本、监听、会话/消息总数，供页面顶部状态条用。 */
export async function archiveSummary({ archiveHome = DEFAULT_ARCHIVE_HOME } = {}) {
  const up = await isServerUp();
  const local = listArchive(archiveHome);
  if (!up) {
    return {
      online: false,
      version: null,
      conversations: local.conversations.length,
      messages: local.totalMessages,
      lastAt: local.conversations[0]?.lastAt || null,
    };
  }
  const token = await readAccessToken(archiveHome);
  const [health, summary] = await Promise.all([
    callApi('/api/v1/health', token).catch(() => null),
    callApi('/api/v1/archive/summary', token).catch(() => null),
  ]);
  return {
    online: true,
    version: health?.version || null,
    listen: health?.listenAddress || null,
    conversations: summary?.conversation_count ?? local.conversations.length,
    messages: summary?.message_count ?? local.totalMessages,
    mediaCount: summary?.media_count ?? 0,
    revision: summary?.revision ?? null,
    lastAt: local.conversations[0]?.lastAt || null,
  };
}

const EXPORT_FORMATS = new Set(['json', 'csv', 'html', 'md']);

/** 导出本机归档（json/csv/html/md），返回归档器给出的落盘信息。 */
export async function exportArchive({ format = 'json', archiveHome = DEFAULT_ARCHIVE_HOME } = {}) {
  if (!EXPORT_FORMATS.has(format)) throw new Error(`不支持的格式：${format}`);
  await ensureServer(archiveHome);
  const token = await readAccessToken(archiveHome);
  return callApi('/api/v1/exports/local', token, {
    method: 'POST',
    body: {
      format,
      dataRedaction: true,
      simplify: false,
      pretty: format === 'json',
      conversationOrder: 'descending',
      messageOrder: 'ascending',
    },
  });
}

// 从归档消息里算「跟进」相关的时间线：以我们主动发出的消息为准
function computeFollowStat(messages) {
  const outgoing = messages.filter((message) => message.direction === 'outgoing' && String(message.text || '').trim());
  const incoming = messages.filter((message) => message.direction === 'incoming');
  const lastMessageAt = messages.length ? messages[messages.length - 1].at : null;
  const days = new Set(outgoing.map((message) => String(message.at || '').slice(0, 10)).filter(Boolean));
  const silentDays = lastMessageAt
    ? Math.max(0, Math.floor((Date.now() - new Date(lastMessageAt).getTime()) / 86400000))
    : null;
  return {
    firstOutgoingAt: outgoing.length ? outgoing[0].at : null,
    lastOutgoingAt: outgoing.length ? outgoing[outgoing.length - 1].at : null,
    outgoingDays: days.size,
    outgoingCount: outgoing.length,
    incomingCount: incoming.length,
    lastMessageAt,
    silentDays,
  };
}

// 把归档里的直聊会话匹配到客资，写回 lead.profile
function mergeIntoLeads(leads, archive) {
  const byConv = new Map();
  for (const message of archive.messages) {
    if (!byConv.has(message.convId)) byConv.set(message.convId, []);
    byConv.get(message.convId).push(message);
  }

  let matched = 0;
  let chatTotal = 0;
  let followed = 0;
  const unmatched = [];

  for (const conv of archive.conversations) {
    const name = normalizeName(conv.name);
    if (!name) continue;
    if (SKIP_NAMES.some((skip) => name.includes(skip))) continue;
    if (conv.type && conv.type !== 'direct') continue;

    const lead = leads.find((item) => {
      const leadName = normalizeName(item.name);
      if (!leadName) return false;
      return leadName === name || leadName.includes(name) || name.includes(leadName);
    });
    if (!lead) {
      unmatched.push(conv.name);
      continue;
    }

    const rawMessages = byConv.get(conv.id) || [];
    const chats = rawMessages
      .filter((message) => message.msgType === 'text' || message.text)
      .map((message) => ({
        at: message.at,
        from: message.direction === 'outgoing' ? '我' : '客户',
        text: cleanText(message.text),
      }))
      .filter((chat) => chat.text);

    if (!chats.length) continue;

    lead.profile = {
      conversation: conv.name,
      chatCount: chats.length,
      lastChatAt: chats[chats.length - 1]?.at ?? conv.lastAt ?? null,
      chatsUpdatedAt: new Date().toISOString(),
      chats,
    };

    const stat = computeFollowStat(rawMessages);
    lead.followStat = stat;

    // 第一条主动消息就是首联：飞书的「首联状态/首联时间」都由它推导
    if (stat.outgoingCount > 0 && !lead.firstFollowAt) {
      lead.firstFollowAt = stat.firstOutgoingAt;
    }

    // 有主动发出过消息，就算已经联系过：把「待首联」推进到「已跟进」
    if (stat.outgoingCount > 0 && lead.stage === '待首联') {
      lead.stage = '已跟进';
      lead.events = Array.isArray(lead.events) ? lead.events : [];
      lead.events.unshift({
        type: 'follow',
        at: stat.lastOutgoingAt,
        actor: '企微归档',
        text: `检测到主动联系 ${stat.outgoingCount} 条（聊过 ${stat.outgoingDays} 天），自动置为已跟进`,
      });
      followed += 1;
    }

    matched += 1;
    chatTotal += chats.length;
  }

  return { matched, chatTotal, followed, unmatched };
}

/**
 * 一键：确保服务在跑 → 触发采集 → 等完成 → 读库 → 合并进 leads（原地修改）
 * @returns {{matched:number, chatTotal:number, conversations:number, messages:number,
 *            serverStarted:boolean, stage:string, unmatched:string[]}}
 */
export async function syncChats({ leads, archiveHome = DEFAULT_ARCHIVE_HOME, timeoutMs = 180000, allowedSourceIds } = {}) {
  if (!Array.isArray(leads)) throw new Error('syncChats 需要 leads 数组');

  const { started } = await ensureServer(archiveHome);
  const token = await readAccessToken(archiveHome);

  const progress = await runCollection(token, timeoutMs);
  const archive = readArchive(archiveHome, allowedSourceIds);
  const merged = mergeIntoLeads(leads, archive);

  return {
    ...merged,
    conversations: archive.conversations.length,
    messages: archive.messages.length,
    serverStarted: started,
    stage: progress?.stage ?? '采集完成',
  };}

export const archiveDefaults = {
  base: ARCHIVE_BASE,
  home: DEFAULT_ARCHIVE_HOME,
  skipNames: SKIP_NAMES,
};
