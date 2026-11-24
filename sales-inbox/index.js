import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncChats, listArchive, readConversation, collectNow, archiveSummary, exportArchive } from './chat-sync.mjs';
import { generateCaseDraft, generateCustomerAnalysis, profileModel, readApiKey } from './profile.mjs';
import { createCustomerAnalysis, createCustomerAnalysisQueue } from './customer-analysis.mjs';
import { connectionStatus, noContactPermission, probeWecom, readWeComSyncState } from './status.mjs';
import { createChatWorkspace } from './chat-workspace.mjs';
import { createLocalWeComChats } from './local-wecom-chats.mjs';
import { initializeWorkbench, storeLead, WorkbenchStorageError } from './store/index.mjs';
import { cleanupLegacyArchive } from './real-data-archive-cleanup.mjs';
import { createWindowsOnboarding } from './setup/employee-harness/bridge.mjs';
import { createFeishuReplyKnowledge, replyKnowledgeSources } from './feishu-reply-knowledge.mjs';
import { createFeishuTransport, FeishuApiError } from './feishu-api.mjs';
import { businessDate, createSalesDaily, dailySettings, salesCustomerCard } from './sales-daily.mjs';
import { createGradeSuggestions, manualGradeLocked } from './sales-grading.mjs';
import { createCommunicationReviews } from './communication-review.mjs';
import { createAppointmentReviews } from './appointment-review.mjs';
import { createDiagnosisReviews } from './diagnosis-review.mjs';
import { createCustomerMaster, isMasterCustomer } from './customer-master.mjs';
import { createCustomerDossiers } from './customer-dossier.mjs';
import { createDailyUpload } from './daily-upload.mjs';
import { createSalesAccounts, createSalesTeam } from './sales-accounts.mjs';
import { createWeComLogin, readWeComLoginConfig } from './sales-wecom-login.mjs';
import { createWeComNotifications } from './wecom-notify.mjs';
import { createEmployeeCollectionStatus } from './employee-collection-status.mjs';
import { validCollectionHours } from './setup/employee-harness/collection-hours.mjs';
import { applyWeComLifecycle, isWeComCustomerId, prepareWeComImport, weComCustomerId } from './wecom-leads.mjs';
import { createSalesGateway, readSalesGateway } from './sales-team-gateway.mjs';
import { createHarnessSalesFeishuLogin } from './sales-feishu-login.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

/** 同步器状态：用 pid 文件判断是否已在跑，避免插件每次重载都起第二个。 */
function syncProcessAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function ensureSyncDaemon() {
  const script = join(HERE, 'wecom-sync.mjs');
  const pidFile = join(HERE, 'wecom-sync.pid');
  const logFile = join(HERE, 'sync.log');
  const errFile = join(HERE, 'sync.err.log');
  if (!existsSync(script)) return { running: false, reason: '缺少 wecom-sync.mjs' };
  if (existsSync(pidFile)) {
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    if (syncProcessAlive(pid)) return { running: true, pid, started: false };
  }
  const out = openSync(logFile, 'a');
  const err = openSync(errFile, 'a');
  const child = spawn(process.execPath, [script], {
    cwd: HERE, detached: true, stdio: ['ignore', out, err], windowsHide: true,
  });
  child.unref();
  closeSync(out);
  closeSync(err);
  writeFileSync(pidFile, String(child.pid), 'utf8');
  console.log('[sales-inbox] 已启动企微同步器 pid=' + child.pid);
  return { running: true, pid: child.pid, started: true };
}

export const inject = ['webServer'];

const execFileAsync = promisify(execFile);
const feishuConfig = {
  base: process.env.DSH_SALES_FEISHU_BASE_TOKEN || '',
  table: process.env.DSH_SALES_FEISHU_LEADS_TABLE || '',
  url: process.env.DSH_SALES_FEISHU_BASE_URL || 'https://open.feishu.cn/base/',
};

const wecomReportTable = process.env.DSH_SALES_FEISHU_WECOM_REPORT_TABLE || '';
const feishuReportTables = {
  daily: { id: process.env.DSH_SALES_FEISHU_DAILY_TABLE || '' },
  focus: { id: process.env.DSH_SALES_FEISHU_FOCUS_TABLE || '' },
};
for (const table of Object.values(feishuReportTables)) {
  const url = new URL(feishuConfig.url);
  url.search = new URLSearchParams({ table: table.id });
  table.url = url.href;
}

const feishuCliScript = () => process.env.DSH_SALES_LARK_CLI_JS ||
  join(process.env.APPDATA || '.', 'npm', 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js');

async function callFeishuCommand(args, errorMessage) {
  const cli = feishuCliScript();
  if (!existsSync(cli)) throw Object.assign(new RequestError(503, '本机未找到飞书命令行工具。'), { definitelyNotSent: true });
  try {
    const { stdout } = await execFileAsync(process.execPath, [
      cli, ...args,
    ], { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
    const { ok, data } = JSON.parse(stdout);
    if (!ok || !data) throw new Error('Invalid Feishu response');
    return data;
  } catch (error) {
    throw Object.assign(new RequestError(502, errorMessage), { definitelyNotSent: ['ENOENT', 'EACCES'].includes(error.code) });
  }
}

const feishuTransport = createFeishuTransport({ cli: callFeishuCommand });
const callFeishuCli = (args, errorMessage) => feishuTransport.call(args, errorMessage);

async function callFeishu(action, args, table = feishuConfig.table) {
  if (!feishuConfig.base || !table) throw new RequestError(503, '请先配置飞书 Base 和对应数据表。');
  return callFeishuCli(['base', action, '--base-token', feishuConfig.base, '--table-id', table, '--as', 'user', ...args],
    '飞书操作未确认，请检查本机飞书登录和表格权限，再重试。');
}

async function loadSalesKnowledge() {
  const space = process.env.DSH_SALES_FEISHU_WIKI_SPACE || '';
  const sampleToken = replyKnowledgeSources[0].token;
  if (!space || !sampleToken) throw new RequestError(503, '请先配置飞书知识库。');
  const wikiLink = token => new URL('/wiki/' + token, feishuConfig.url).href;
  const [directory, excerpt] = await Promise.allSettled([
    callFeishuCli(['wiki', '+node-list', '--space-id', space, '--page-size', '50', '--as', 'user', '--format', 'json'],
      '无法读取飞书销售知识库目录，请检查本机飞书授权。'),
    callFeishuCli(['docs', '+fetch', '--doc', wikiLink(sampleToken), '--scope', 'keyword', '--keyword', '先说客户为什么需要',
      '--context-after', '1', '--doc-format', 'markdown', '--as', 'user'],
    '无法读到产品介绍正文，请在飞书里打开原文。'),
  ]);
  if (directory.status === 'rejected') throw directory.reason;
  if (!Array.isArray(directory.value.nodes)) throw new RequestError(502, '飞书返回了无法读取的知识目录。');
  const nodes = directory.value.nodes.filter(node => /^[A-Za-z0-9_]+$/.test(node.node_token || '') && node.title)
    .map(node => ({ title: node.title, url: wikiLink(node.node_token), hasChildren: node.has_child === true }));
  const home = nodes.find(node => node.title.startsWith('首页'))?.url;
  const doc = excerpt.status === 'fulfilled' ? excerpt.value.document : null;
  const content = typeof doc?.content === 'string' ? doc.content.replace(/^<fragment[^>]*>\s*|\s*<\/fragment>$/g, '').trim() : '';
  const sample = content ? { title: '产品卖点与产品介绍', url: wikiLink(sampleToken), content: content.slice(0, 700) } : null;
  return { title: '鑫世界私域销售部', home, nodes, hasMore: directory.value.has_more === true, sample };
}

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readBody(request, limit = 8192) {
  let raw = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > limit) throw new RequestError(413, '提交内容太长');
  }
  try {
    return JSON.parse(raw || '{}');
  } catch {
    throw new RequestError(400, '提交内容格式有误');
  }
}

function send(response, status, body, contentType = 'application/json; charset=utf-8') {
  response.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "frame-ancestors 'self'",
  });
  response.end(typeof body === 'string' ? body : JSON.stringify(body));
}

/**
 * 首次加载时把采集环境补齐，用户不需要在插件外做任何准备：
 * 1) 企微数据目录联接（归档器只认 %USERPROFILE%\Documents）
 * 2) 归档器令牌属于别的 Windows 账号就清掉，让它重建
 * 3) 企业微信客户端没开就拉起来（采集时密钥在它进程里）
 * 全部失败都不阻塞插件加载，只打日志。
 */
function ensureEnvironment() {
  const notes = [];

  const link = join(homedir(), 'Documents', 'WXWork');
  const real = 'D:\\Documents\\WXWork';
  try {
    if (existsSync(real) && !existsSync(link)) {
      symlinkSync(real, link, 'junction');
      notes.push('已建立企微数据目录联接');
    }
  } catch (error) {
    notes.push('数据目录联接失败：' + error.message);
  }

  try {
    const blob = join(HERE, 'archive', 'serverData', 'access-token.dpapi');
    // 这个 blob 用当前 Windows 账号的 DPAPI 加密，换机后解不开会让采集直接报错
    if (existsSync(blob) && !verifyDpapi(blob)) {
      rmSync(blob, { force: true });
      notes.push('归档器令牌属于其他 Windows 账号，已清除待重建');
    }
  } catch (error) {
    notes.push('令牌检查失败：' + error.message);
  }

  try {
    const list = execFileSync('tasklist', ['/FI', 'IMAGENAME eq WXWork.exe', '/NH'], { timeout: 8000, windowsHide: true });
    if (!String(list).includes('WXWork.exe')) {
      const candidates = [
        'E:\\WXWork\\WXWork.exe',
        join(process.env.ProgramFiles || 'C:\\Program Files', 'WXWork', 'WXWork.exe'),
      ];
      const exe = candidates.find(item => existsSync(item));
      if (exe) {
        spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
        notes.push('企业微信没开，已启动');
      }
    }
  } catch (error) {
    notes.push('企微进程检查失败：' + (error.code || error.message));
  }

  if (notes.length) console.log('[sales-inbox] 环境自检：' + notes.join('；'));
  return notes;
}

/**
 * 一键连接：把「要人工准备的几件事」全跑一遍，逐步返回结果。
 * 和 ensureEnvironment 的区别是它要报告每一步成败，供界面展示。
 */
async function repairEnvironment() {
  const steps = [];

  // 1) 企业微信客户端：密钥在它内存里，没开就采集不了
  try {
    const list = String(execFileSync('tasklist', ['/FI', 'IMAGENAME eq WXWork.exe', '/NH'], { timeout: 8000, windowsHide: true }));
    if (list.includes('WXWork.exe')) {
      steps.push({ key: 'wecom', ok: true, text: '企业微信客户端在运行' });
    } else {
      const candidates = [
        'E:\\WXWork\\WXWork.exe',
        join(process.env.ProgramFiles || 'C:\\Program Files', 'WXWork', 'WXWork.exe'),
      ];
      const exe = candidates.find(item => existsSync(item));
      if (exe) {
        spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
        await new Promise(resolve => setTimeout(resolve, 4000));
        steps.push({ key: 'wecom', ok: true, text: '企业微信没开，已启动' });
      } else {
        steps.push({ key: 'wecom', ok: false, text: '没找到企业微信安装路径' });
      }
    }
  } catch (error) {
    steps.push({ key: 'wecom', ok: false, text: '检查失败：' + error.message });
  }

  // 2) 数据目录联接：归档器只认 %USERPROFILE%\Documents\WXWork
  const link = join(homedir(), 'Documents', 'WXWork');
  const real = 'D:\\Documents\\WXWork';
  try {
    if (existsSync(link)) {
      steps.push({ key: 'dir', ok: true, text: '企微数据目录已就位' });
    } else if (!existsSync(real)) {
      steps.push({ key: 'dir', ok: false, text: '找不到企微数据目录 ' + real });
    } else {
      symlinkSync(real, link, 'junction');
      steps.push({ key: 'dir', ok: true, text: '已建立数据目录联接' });
    }
  } catch (error) {
    steps.push({ key: 'dir', ok: false, text: '联接失败：' + error.message });
  }

  // 3) 归档器令牌：别的 Windows 账号加密的就清掉重建
  try {
    const blob = join(HERE, 'archive', 'serverData', 'access-token.dpapi');
    if (!existsSync(blob)) {
      steps.push({ key: 'token', ok: true, text: '归档器首次运行时会生成令牌' });
    } else if (verifyDpapi(blob)) {
      steps.push({ key: 'token', ok: true, text: '归档器令牌有效' });
    } else {
      rmSync(blob, { force: true });
      steps.push({ key: 'token', ok: true, text: '令牌属于其他账号，已清除待重建' });
    }
  } catch (error) {
    steps.push({ key: 'token', ok: false, text: '令牌检查失败：' + error.message });
  }

  // 4) 同步器
  try {
    const status = ensureSyncDaemon();
    steps.push({
      key: 'sync',
      ok: Boolean(status.running),
      text: status.running
        ? (status.started ? '同步器已启动 · PID ' + status.pid : '同步器在运行 · PID ' + status.pid)
        : (status.reason || '同步器没起来'),
    });
  } catch (error) {
    steps.push({ key: 'sync', ok: false, text: '同步器启动失败：' + error.message });
  }

  return steps;
}

const SYNC_CONFIG = join(HERE, 'wecom-sync.config.json');

/** 读同步器配置，坏文件当成空配置。 */
function readSyncConfig() {
  try {
    if (!existsSync(SYNC_CONFIG)) return {};
    return JSON.parse(readFileSync(SYNC_CONFIG, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return {};
  }
}

/** 只保留允许界面修改的字段，其余原样带回去。 */
function writeSyncConfig(next) {
  writeFileSync(SYNC_CONFIG, JSON.stringify(next, null, 2) + '\n', 'utf8');
}

/** Secret 只回显首尾，避免整串出现在页面上。 */
function maskSecret(secret) {
  if (!secret) return '';
  if (secret.length <= 8) return '••••••••';
  return secret.slice(0, 4) + '••••••••' + secret.slice(-4);
}

/** 界面用的配置视图。 */
function configView(config = readSyncConfig()) {
  return {
    corpId: config.corpId || '',
    secretMasked: maskSecret(config.secret),
    hasSecret: Boolean(config.secret),
    intervalSec: config.intervalSec ?? 120,
    workbenchPort: config.workbenchPort ?? 3083,
    egressIp: config.egressIp || '',
    path: SYNC_CONFIG,
  };
}

/** 重启同步器，让新配置生效。 */
function restartSyncDaemon() {
  try {
    const pidFile = join(HERE, 'wecom-sync.pid');
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8').trim());
      if (pid) {
        try { process.kill(pid); }
        catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
    }
  } catch (error) {
    console.warn('[sales-inbox] 同步器状态检查失败', error.code || error.name);
  }
  return ensureSyncDaemon();
}

/** 用 PowerShell 试解一次 DPAPI blob，解不开返回 false。 */
function verifyDpapi(file) {
  const script = [
    'Add-Type -AssemblyName System.Security',
    `$b=[IO.File]::ReadAllBytes('${file}')`,
    "$u=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')",
    '[Console]::Out.Write($u.Length)',
  ].join('; ');
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 8000, windowsHide: true });
    return String(out).trim() !== '';
  } catch {
    return false;
  }
}

export function apply(ctx) {
  const folder = process.env.DSH_SALES_LAB_DATA;
  if (!folder) throw new Error('DSH_SALES_LAB_DATA is required for the sales workbench');
  mkdirSync(folder, { recursive: true });
  const storage = initializeWorkbench(folder);
  if (!storage.readOnly) {
    cleanupLegacyArchive(join(HERE, 'archive', 'serverData', 'archive.db'), join(folder, 'legacy-simulation-backups'));
    try { ensureEnvironment(); } catch (error) { console.error('[sales-inbox] 环境自检异常', error.message); }
    ensureSyncDaemon();
  }
  const readOnlyResponse = request => storage.readOnly && request.method !== 'GET'
    ? Response.json({ error: storage.unavailable().message }, { status: 503, headers: { 'cache-control': 'no-store' } }) : null;
  ctx.inject(['connection'], scope => {
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/sales/knowledge',
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch() {
        const headers = { 'Cache-Control': 'no-store' };
        try {
          return Response.json(await loadSalesKnowledge(), { headers });
        } catch (error) {
          return Response.json({ error: error instanceof RequestError || error instanceof FeishuApiError ? error.message : '无法读取飞书知识库。' },
            { status: 502, headers });
        }
      },
    }));
  });
  const dossierConfig = storage.readFile('customer-dossier-target.json', null);
  const originalCustomers = Boolean(wecomReportTable && dossierConfig?.table === wecomReportTable);
  const autoGradeEnabled = originalCustomers && dossierConfig.autoGrade === true;
  const localWeCom = createLocalWeComChats(folder, {
    storage, trackDossier: true, corpId: () => readSyncConfig().corpId,
    leadBusy: id => refreshingLeadData || wecomBusy.has(id),
  });
  const readMessages = lead => chatWorkspace.readMessages(lead);
  const hasModel = () => Boolean(readApiKey());
  const fieldVersion = originalCustomers ? dossierConfig.fieldsVersion || 'validated-original-columns-v1' : 'local-dossier-v1';
  const unifiedAnalysis = () => customerAnalysis;
  const dossiers = createCustomerDossiers({
    file: join(folder, 'customer-dossiers.json'),
    readMessages, hasModel,
  });
  const desktopOnboarding = createWindowsOnboarding(join(HERE, 'archive'));
  const includeDailyLead = isMasterCustomer;
  const gradeSuggestions = createGradeSuggestions({
    file: join(folder, 'sales-grade-suggestions.json'), unifiedAnalysis,
    readMessages,
    readContext: (lead, persist) => chatWorkspace.readCustomerContext(lead, persist),
  });
  const communicationReviews = createCommunicationReviews({
    file: join(folder, 'communication-reviews.json'), unifiedAnalysis, dateFor: businessDate,
    readMessages: lead => chatWorkspace.readMessages(lead),
  });
  const appointmentReviews = createAppointmentReviews({
    file: join(folder, 'appointment-reviews.json'), unifiedAnalysis, dateFor: businessDate,
    readMessages: lead => chatWorkspace.readMessages(lead),
  });
  const diagnosisReviews = createDiagnosisReviews({
    file: join(folder, 'diagnosis-reviews.json'), unifiedAnalysis, dateFor: businessDate,
    readMessages: lead => chatWorkspace.readMessages(lead),
  });
  const masterTable = originalCustomers ? wecomReportTable : process.env.DSH_SALES_FEISHU_MASTER_TABLE || '';
  const masterConfigured = Boolean(masterTable && feishuConfig.base);
  function checkFeishu() {
    if (storage.readOnly) return feishuTransport.status();
    const wiki = process.env.DSH_SALES_FEISHU_WIKI_URL || 'https://open.feishu.cn/wiki/';
    return feishuTransport.check({
      baseToken: feishuConfig.base,
      tables: [wecomReportTable, masterTable, feishuReportTables.daily.id],
      wikiSpace: process.env.DSH_SALES_FEISHU_WIKI_SPACE,
      docUrls: replyKnowledgeSources.filter(source => source.token).map(source => wiki + source.token),
    });
  }
  const customerMaster = createCustomerMaster({
    file: join(folder, originalCustomers ? 'customer-dossier-sync.json' : 'customer-master-sync.json'), table: masterTable,
    url: new URL('?table=' + masterTable, feishuConfig.url).href,
    configured: masterConfigured,
    original: originalCustomers, originalRows: originalCustomers ? dossierConfig.rows : {},
    dialogueColumns: Array.isArray(dossierConfig?.dialogueColumns) ? dossierConfig.dialogueColumns : [],
    dossierFor: dossiers.view, dossierJob: localWeCom.dossierJob,
    autoGradeBasis: autoGradeEnabled,
    loadAutomaticGrade: autoGradeEnabled ? gradeSuggestions.automatic : undefined,
    callFeishu, dateFor: businessDate, loadLead: id => getLead(id),
    readMessages,
    loadSuggestion(lead) { return gradeSuggestions?.inspect(lead).suggestion; },
    loadPortrait(lead) {
      const stored = storage.readFile('chat-workspace.json', {});
      return Object.values(stored.analyses || {}).filter(item => item.leadId === lead.id && item.kind === 'portrait')
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    },
  });
  const dailyUpload = createDailyUpload({
    file: join(folder, 'personnel-feishu-sync.json'), table: feishuReportTables.daily.id,
    url: feishuReportTables.daily.url, callFeishu, dateFor: businessDate,
  });
  const accounts = createSalesAccounts({
    file: join(folder, 'sales-accounts.json'),
    ownerFile: join(folder, 'sales-team-owner.json'),
    people: () => [...new Map(load().filter(isMasterCustomer).filter(lead => lead.owner?.id)
      .map(lead => [lead.owner.id, { id: lead.owner.id, name: lead.owner.name }])).values()],
  });
  function wecomLoginConfig() {
    const settings = storage.readFile('sales-wecom-login.json', null);
    return readWeComLoginConfig(settings, readSyncConfig());
  }
  const wecomLogin = accounts && createWeComLogin({ accounts, getConfig: wecomLoginConfig });
  function companyIdentity() {
    try {
      const data = JSON.parse(readFileSync(join(folder, 'sales-feishu-company.json'), 'utf8'));
      return /^[A-Za-z0-9_-]{4,128}$/.test(data.tenantKey || '') ? data : null;
    } catch {
      return null;
    }
  }
  const gatewayFile = join(folder, 'sales-team-access.json');
  const localChatSourcesFile = join(folder, 'sales-local-chat-sources.json');
  const localChatSources = () => {
    if (!existsSync(localChatSourcesFile)) return undefined;
    try {
      const { sources } = JSON.parse(readFileSync(localChatSourcesFile, 'utf8'));
      return Array.isArray(sources) && sources.every(source => typeof source === 'string' && source.trim())
        ? sources : [];
    } catch {
      return [];
    }
  };
  const gatewayConfig = () => readSalesGateway(gatewayFile);
  const access = accounts && gatewayConfig();
  if (access) ctx.effect(() => {
    let listener;
    try {
      listener = createSalesGateway({ readConfig: gatewayConfig, listener: access,
        wecomCallbackOrigin: () => {
          const callback = wecomLoginConfig().redirectUrl;
          return callback ? new URL(callback).origin : null;
        },
      });
    } catch (error) {
      console.error('[sales-inbox] 团队访问证书加载失败：' + (error.code || error.name));
      return;
    }
    listener.on('error', error => console.error('[sales-inbox] 团队访问入口启动失败：' + error.code));
    listener.listen(access.port, access.host);
    return () => { listener.close(); listener.closeAllConnections(); };
  });
  let refreshingLeadData = false;

  async function withLeadRefresh(refresh) {
    if (refreshingLeadData) throw new RequestError(409, '客户资料正在更新，请稍后重试');
    refreshingLeadData = true;
    try { return await refresh(); } finally { refreshingLeadData = false; }
  }

  function peopleFor(leads) {
    const people = new Map(leads.filter(lead => lead.owner).map(lead => [lead.owner.id, lead.owner]));
    for (const lead of leads) {
      for (const event of lead.events || []) {
        if (event.type === 'handoff' && event.fromOwner?.id && !people.has(event.fromOwner.id)) {
          people.set(event.fromOwner.id, event.fromOwner);
        }
        if (event.type === 'follow' && event.employeeId && event.actor && !people.has(event.employeeId)) {
          people.set(event.employeeId, { id: event.employeeId, name: event.actor });
        }
      }
    }
    for (const member of accounts?.mappedMembers(wecomLoginConfig().corpId) || []) {
      if (!people.has(member.id)) people.set(member.id, member);
    }
    return [...people.values()];
  }

  function projectLead(lead, events = []) {
    if (lead.wecom === true && dossierConfig?.sourceIds?.[lead.id]) lead = { ...lead, wecom: dossierConfig.sourceIds[lead.id] };
    return events.length ? { ...lead, events: [...events.filter(event => !(lead.events || []).some(row => row.id === event.id)),
      ...(lead.events || [])].sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0)) } : lead;
  }

  function load(ownerId) {
    const claims = Map.groupBy(localWeCom.claimEvents(), ([id]) => id);
    const contacts = storage.listCustomers({ ownerId }).map(row => row.body);
    if (storage.readOnly) contacts.push(...localWeCom.importedLeads().filter(lead => !ownerId || lead.owner?.id === ownerId));
    return contacts.filter(lead => isWeComCustomerId(lead.id))
      .map(lead => projectLead(lead, claims.get(lead.id)?.map(([, event]) => event)));
  }

  function getLead(id) {
    if (!isWeComCustomerId(id)) return;
    if (storage.readOnly) return load().find(lead => lead.id === id);
    const row = storage.getCustomer(id);
    if (row) return projectLead(row.body, localWeCom.claimEvents(id).map(([, event]) => event));
  }

  function updateLead(id, mutate) {
    return storage.updateCustomer(id, current => mutate(projectLead(current))).body;
  }

  if (!storage.readOnly && storage.listCustomers().some(row => row.id.startsWith('local-wecom-'))) {
    console.warn('[sales-inbox] 发现尚未统一身份的本机客资。请在切换前的备份上先执行客户身份迁移，再执行 SQLite 迁移。');
  }

  const chatWorkspace = createChatWorkspace({
    folder,
    archivePath: join(HERE, 'archive', 'serverData', 'archive.db'),
    localChatSources,
    localWeCom,
    loadLeads: load,
    findMember: id => accounts?.mappedMembers(wecomLoginConfig().corpId).find(person => person.id === id),
    loadFeishuReplyKnowledge: createFeishuReplyKnowledge(callFeishuCli),
    dossierFor: dossiers.view, unifiedAnalysis, queueAnalysis: localWeCom.queueDossier, generateCaseDraft,
  });
  const customerAnalysis = createCustomerAnalysis({
    folder, readMessages, readContext: chatWorkspace.readAnalysisContext,
    refreshLead: id => getLead(id),
    commitFiles: localWeCom.commitCustomerAnalysis, dateFor: businessDate, fieldVersion,
    hasModel, model: profileModel, generate: generateCustomerAnalysis, autoGrade: autoGradeEnabled,
    autoAdopt: () => dailySettings(readSyncConfig().daily).autoAdopt,
  });
  const daily = createSalesDaily({
    loadLeads: load, updateLead, transaction: storage.transaction, peopleFor, includeLead: includeDailyLead,
    readMessages: chatWorkspace.readMessages,
    projectCustomer,
    gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews,
    customerMaster, dailyUpload, dossiers, queueDossier: localWeCom.queueDossier,
    leadBusy: id => refreshingLeadData || (id ? wecomBusy.has(id) : wecomBusy.size > 0),
    readDailyConfig: () => readSyncConfig().daily, commitReviewChanges: localWeCom.commitCustomerAnalysis,
    uploadConfigured: Boolean(feishuReportTables.daily.id && feishuConfig.base),
    reportUploadError: (error, id, date) => console.error('[sales-inbox] 日报自动上传待重试', id, date, error.code || error.message),
  });
  const collectionStatus = createEmployeeCollectionStatus(folder);
  function collectionEmployees() {
    const tenant = companyIdentity()?.tenantKey;
    if (!tenant) return [];
    const config = readSyncConfig();
    const hours = config.notify?.collectionWorkHours;
    return collectionStatus.list(tenant, accounts.collectionMembers(tenant, config.corpId),
      validCollectionHours(hours) ? hours : undefined).filter(row => row.role !== 'owner');
  }
  const notices = createWeComNotifications({
    folder, readConfig: readSyncConfig, loadLeads: load, localWeCom, peopleFor, includeDailyLead, collectionEmployees,
    dailyReviewRows: daily.reviewRows, overdueDailyRows: daily.overdueRows,
    knownMembers(corpId) {
      const state = readWeComSyncState();
      return [...(state.members || []), ...Object.values(state.seen || {}).map(row => row.owner),
        ...accounts.mappedWeComUserIds(corpId)];
    },
  });
  if (!storage.readOnly) ctx.effect(() => {
    let stopped = false;
    const run = () => notices.tick(() => stopped)
      .catch(error => console.error('[sales-inbox] 企微通知任务失败', error.code || error.message));
    const timer = setInterval(run, 15000);
    return () => { stopped = true; clearInterval(timer); };
  });
  if (!storage.readOnly) ctx.effect(() => {
    let stopped = false;
    const timer = setInterval(() => daily.tick(() => stopped)
      .catch(error => console.error('[sales-inbox] 日报自动上传任务失败', error.code || error.message)), 60000);
    return () => { stopped = true; clearInterval(timer); };
  });
  if (!storage.readOnly) ctx.effect(() => {
    let stopped = false;
    const tick = createCustomerAnalysisQueue({
      localWeCom, loadLead: id => getLead(id), analysis: customerAnalysis, hasModel,
      retainEvidence: dossiers.retainEvidence, uploadCustomer: originalCustomers ? customerMaster.upload : undefined,
    });
    const timer = setInterval(() => tick(() => stopped)
      .catch(error => console.error('[sales-inbox] 客户档案任务暂时无法处理', error.code || error.name)), 10000);
    return () => { stopped = true; clearInterval(timer); };
  });
  const feishuLogin = accounts && createHarnessSalesFeishuLogin({ ctx, accounts, profileHome: process.env.DSH_HOME, companyIdentity });
  function projectCustomer(lead, actor = 'manager') {
    const card = salesCustomerCard(lead, lead ? chatWorkspace.customerFacts(lead) : undefined, actor);
    if (!card || !autoGradeEnabled) return card;
    const automatic = manualGradeLocked(lead) ? null : gradeSuggestions.automatic(lead);
    return { ...card, effectiveGrade: lead.grade || automatic?.grade || '',
      manualGrade: lead.grade || '', gradeLocked: manualGradeLocked(lead),
      cReason: lead.cReason || (automatic?.grade === 'C' ? automatic.reason : ''),
      autoGradeEnabled: true,
      gradeSource: manualGradeLocked(lead) ? '人工' : automatic ? '系统' : '',
      ...(automatic ? { automaticGrade: { reason: automatic.reason, evidence: automatic.evidence, at: automatic.at } } : {}) };
  }
  function ownedLeadsFor(id) {
    return load(id === 'manager' ? undefined : id).filter(isMasterCustomer);
  }
  const salesTeam = accounts && createSalesTeam({
    accounts, daily, chatWorkspace, localWeCom, feishuLogin, companyIdentity, wecomLogin, secure: ctx.webServer.protocol === 'https:',
    leadsFor: id => ownedLeadsFor(id).map(lead => projectCustomer(lead, id)), ownedLeadsFor,
    masterConfigured, collectionStatus,
    notificationStatus: async () => ({ notifications: notices.status(), analysisCalls: customerAnalysis.status(),
      noContactPermission: noContactPermission(readWeComSyncState()),
      collectionEmployees: collectionEmployees(), feishu: await checkFeishu() }),
  });
  let bossConnection;
  ctx.inject(['connection'], scope => {
    bossConnection = scope.connection;
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/sales/entry-mode', methods: ['GET'], requestBody: 'buffered',
      fetch: () => Response.json({ mode: 'team' }, { headers: { 'cache-control': 'no-store' } }),
    }));
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/sales/daily',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: request => readOnlyResponse(request) || daily(request, 'manager'),
    }));
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/sales/chat-workspace',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      fetch: request => readOnlyResponse(request) || chatWorkspace(request, 'manager'),
    }));
    if (accounts) scope.effect(() => scope.connection.fetch.register({
      path: '/api/sales/sales-accounts',
      methods: ['GET', 'POST'],
      requestBody: 'buffered',
      async fetch(request) {
        const headers = { 'cache-control': 'no-store' };
        if (request.method === 'GET') {
          const publicOrigin = gatewayConfig()?.origin;
          const teamAppId = await feishuLogin.teamAppId();
          const { enabled, required, redirectUrl, agentId } = wecomLoginConfig();
          return Response.json({ people: accounts.list(teamAppId), teamFeishuReady: Boolean(teamAppId && companyIdentity()),
            wecomSetup: { enabled, required, redirectUrl, agentId: agentId || 1000003 },
            loginUrl: publicOrigin ? new URL('/sales/team', publicOrigin).href : '/sales/team',
          }, { headers });
        }
        try {
          const rejected = readOnlyResponse(request);
          if (rejected) return rejected;
          if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Error();
          const body = await request.json();
          if (body?.action === 'configure-feishu-team-app') {
            try {
              await feishuLogin.configureTeamApp(body.appId, body.appSecret);
              return Response.json({ ok: true }, { headers });
            } catch (error) {
              return Response.json({ error: error.message }, { status: 400, headers });
            }
          }
          if (body?.action === 'configure-wecom-login') {
            const setup = readWeComLoginConfig({
              agentId: String(body.agentId || '').trim(),
              redirectUrl: typeof body.redirectUrl === 'string' ? body.redirectUrl.trim() : '',
              required: body.required === true,
            }, readSyncConfig());
            if (!setup.enabled) return Response.json({
              error: '请填写有效的 AgentId 和 HTTPS 回调地址。地址须以 /sales/wecom-return 结尾。',
            }, { status: 400, headers });
            storage.writeFile('sales-wecom-login.json', {
              agentId: setup.agentId, redirectUrl: setup.redirectUrl, required: setup.required,
            });
            return Response.json({ ok: true }, { headers });
          }
          if (body?.action === 'set-team-owner') {
            const ok = accounts.setTeamOwner(body.id, await feishuLogin.teamAppId(), companyIdentity()?.tenantKey);
            return Response.json(ok ? { ok: true } : { error: '请先让对应员工通过公司飞书登录一次' },
              { status: ok ? 200 : 400, headers });
          }
          return Response.json({ error: '请刷新账号设置页' }, { status: 400, headers });
        } catch {
          return Response.json({ error: '无法保存销售账号设置' }, { status: 400, headers });
        }
      },
    }));
    for (const [file, contentType] of [
      ['workspace.css', 'text/css; charset=utf-8'],
      ['workspace.js', 'text/javascript; charset=utf-8'],
    ]) {
      scope.effect(() => scope.connection.fetch.register({
        path: '/api/sales/' + file,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: () => new Response(readFileSync(join(HERE, file)), {
          headers: { 'Content-Type': contentType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
        }),
      }));
    }
  });

  function payload(leads, lead = null) {
    const owners = new Map();
    for (const item of leads) {
      if (item.owner) owners.set(item.owner.id, item.owner);
    }
    const card = projectCustomer;
    return { lead: card(lead), leads: leads.map(card), agents: [...owners.values()], chatWorkspaceReady: true,
      dailyAgents: peopleFor(leads.filter(includeDailyLead)), gradeSuggestionReady: Boolean(gradeSuggestions),
      salesAccountsReady: true,
      customerMaster: { configured: masterConfigured },
      masterCustomers: leads.filter(isMasterCustomer).map(item => ({
        id: item.id, name: item.name, owner: item.owner?.name,
        lastChatAt: item.profile?.lastChatAt,
      })) };
  }

  const wecomBusy = new Set();
  const formatReportTime = iso => {
    if (!iso) return null;
    if (iso.length === 10) return iso + ' 00:00';
    return new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(iso));
  };

  async function syncWeComLead(lead) {
    if (originalCustomers) {
      const updates = {};
      try {
        dossiers.retainEvidence(lead);
        await customerMaster.upload(lead.id);
        updates.feishuSync = '已同步';
        updates.feishuStage = lead.stage;
        updates.feishuCreateUncertain = false;
      } catch (error) {
        updates.feishuSync = error.message || '飞书同步待重试';
        localWeCom.queueDossier(lead.id);
      }
      storeLead(storage, lead.id, current => ({ ...current, ...updates }));
      return Object.assign(lead, updates);
    }
    const filter = JSON.stringify({ logic: 'and', conditions: [['同步键', '==', lead.id]] });
    const fields = {
      '联调记录': lead.name, '同步键': lead.id, '接待员工': lead.owner.name,
      '添加方式': lead.source, '添加时间': formatReportTime(lead.enteredAt),
      '首联状态': [lead.firstFollowAt ? '已首联' : '待首联'],
      '首联时间': formatReportTime(lead.firstFollowAt),
      '下次跟进时间': formatReportTime(lead.nextAt),
    };
    try {
      const found = await callFeishu('+record-list', [
        '--format', 'json', '--limit', '2', '--field-id', '同步键', '--filter-json', filter,
      ], wecomReportTable);
      const ids = found.record_id_list;
      if (!Array.isArray(ids) || ids.length > 1 || found.has_more) {
        throw new Error('飞书联调表存在重复记录，请先核对。');
      }
      const recordId = ids[0];
      if (!recordId) {
        storeLead(storage, lead.id, current => {
          if (current.feishuCreateUncertain) throw new Error('上一笔飞书创建结果待确认，请先查看联调表。');
          return { ...current, feishuCreateUncertain: true };
        });
      }
      await callFeishu('+record-upsert', [
        ...(recordId ? ['--record-id', recordId] : []), '--json', JSON.stringify(fields),
      ], wecomReportTable);
      lead.feishuCreateUncertain = false;
      lead.feishuSync = '已同步';
      // 记录这次同步出去的阶段，避免每轮重复写飞书
      lead.feishuStage = lead.stage;
    } catch (error) {
      lead.feishuSync = error.message || '飞书同步待重试';
    }
    return storeLead(storage, lead.id, current => ({ ...current, feishuSync: lead.feishuSync,
      ...(lead.feishuSync === '已同步' ? { feishuCreateUncertain: false, feishuStage: lead.feishuStage } : {}) }));
  }

  async function handleWeComLead(id, action) {
    if (wecomBusy.has(id)) throw new RequestError(409, '该客资正在同步，请稍后重试。');
    wecomBusy.add(id);
    try { return await action(); } finally { wecomBusy.delete(id); }
  }

  function wecomWorker(request) {
    if (request.headers.origin || request.headers['sec-fetch-site']) return false;
    const secret = readSyncConfig().secret;
    return typeof secret === 'string' && secret.trim().length >= 20 &&
      request.headers['x-sales-pilot'] === createHash('sha256').update('sales-wecom-import:' + secret.trim()).digest('hex');
  }

  async function importWeCom(request, body, at) {
    if (!wecomWorker(request)) throw new RequestError(403, '请通过本机企微同步器导入');
    const id = weComCustomerId(body.corpId, body.externalId);
    return handleWeComLead(id, async () => {
      let created;
      const lead = storeLead(storage, id, existing => {
        created = !existing;
        return { ...prepareWeComImport(body, at, existing && projectLead(existing), RequestError), feishuSync: '同步中' };
      });
      return { lead: await syncWeComLead(lead), created };
    });
  }

  async function changeWeComLifecycle(request, body, at) {
    if (!wecomWorker(request)) throw new RequestError(403, '请通过本机企微同步器更新客户状态');
    const id = weComCustomerId(body.corpId, body.externalId);
    return handleWeComLead(id, async () => {
      let changed;
      const lead = storeLead(storage, id, current => {
        const previous = current && projectLead(current);
        const next = applyWeComLifecycle(previous, body, at, RequestError);
        changed = next !== previous;
        return changed ? next : undefined;
      });
      if (changed && body.kind !== 'matching-clues') localWeCom.queueDossier(id);
      return { lead: getLead(lead.id), changed };
    });
  }

  function recordFollow(lead, body, at) {
    const text = typeof body.note === 'string' ? body.note.trim() : '';
    const nextAt = typeof body.nextAt === 'string' ? body.nextAt : '';
    if (!text || text.length > 500) throw new RequestError(400, '请输入 1 至 500 字的跟进内容');
    if (nextAt && (!/^\d{4}-\d{2}-\d{2}$/.test(nextAt) || !Number.isFinite(Date.parse(nextAt)))) {
      throw new RequestError(400, '下次跟进日期有误');
    }
    lead.stage = '已跟进';
    lead.nextAt = nextAt;
    lead.events.unshift({ type: 'follow', at, occurredAt: at, recordedAt: at, actor: lead.owner.name,
      employeeId: lead.owner.id, channel: '其他', text, nextAt });
  }

  ctx.inject(['connection'], scope => {
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/sales/lead',
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch() {
        return Response.json(payload(load()), { headers: { 'Cache-Control': 'no-store' } });
      },
    }));
    scope.effect(() => scope.connection.fetch.register({
      path: '/api/sales/wecom-follow',
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        const headers = { 'Cache-Control': 'no-store' };
        try {
          const rejected = readOnlyResponse(request);
          if (rejected) return rejected;
          const body = await request.json();
          if (typeof body?.id !== 'string' || (body.action !== 'follow' && body.action !== 'sync')) {
            throw new RequestError(400, '提交内容有误。');
          }
          const data = await handleWeComLead(body.id, async () => {
            const lead = storeLead(storage, body.id, current => {
              if (!current?.wecom || !current.owner || current.owner.id !== body.actor) throw new RequestError(403, '请切换为企微接待人。');
              if (body.action === 'sync') return undefined;
              const at = new Date().toISOString();
              const next = projectLead(current);
              next.events ||= [];
              recordFollow(next, body, at);
              next.firstFollowAt ||= at;
              next.feishuSync = '同步中';
              return next;
            });
            if (body.action === 'follow') localWeCom.queueDossier(lead.id);
            await syncWeComLead(lead);
            return payload(load(), lead);
          });
          return Response.json(data, { headers });
        } catch (error) {
          const known = error instanceof RequestError || error instanceof WorkbenchStorageError;
          return Response.json({ error: known ? error.message : '无法保存或同步，请刷新后重试。' },
            { headers, status: known ? error.status : 400 });
        }
      },
    }));
  });

  function guard(request) {
    const host = request.headers.host;
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress);
    const site = request.headers['sec-fetch-site'];
    const origin = request.headers.origin;
    const port = request.socket.localPort;
    if (!local || !['127.0.0.1:' + port, 'localhost:' + port].includes(host) ||
        (site && !['same-origin', 'none'].includes(site) && request.method !== 'GET') ||
        (origin && origin !== 'http://' + host)) {
      throw new RequestError(403, '仅可在本机工作台操作');
    }
  }

  const teamAssets = new Map([
    ['/sales/team', ['sales-team.html', 'text/html; charset=utf-8']],
    ['/sales/team-static/sales-team.js', ['sales-team.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/workbench.js', ['client.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/sales-team-renderer.js', ['wwwroot/sales-team-renderer.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/workspace.js', ['workspace.js', 'text/javascript; charset=utf-8']],
    ['/sales/team-static/workspace.css', ['workspace.css', 'text/css; charset=utf-8']],
  ]);
  async function handleSalesTeam(request, response) {
    guard(request);
    const protocol = ctx.webServer.protocol || 'http:';
    const url = new URL(request.url, protocol + '//' + request.headers.host);
    const asset = teamAssets.get(url.pathname);
    if (request.method === 'GET' && asset) {
      if (url.pathname === '/sales/team' && request.headers['sec-fetch-dest'] === 'document') {
        // The iframe and office gateway still use the team document directly.
        const entry = url.searchParams.get('setup') === '1' ? 'setup' : 'workbench';
        response.writeHead(302, { Location: '/?sales-entry=' + entry, 'Cache-Control': 'no-store' });
        return response.end();
      }
      return send(response, 200, readFileSync(join(HERE, asset[0]), 'utf8'), asset[1]);
    }
    if (!/^\/sales\/team-api\/(feishu-start|feishu-poll|wecom-status|wecom-connection|wecom-start|wecom-confirm|logout|customers|daily|chat|local-wecom|local-wecom-onboarding|customer-claims|notification-status|collection-status)$/.test(url.pathname)) {
      throw new RequestError(404, '找不到此操作');
    }
    if (!['GET', 'POST'].includes(request.method)) throw new RequestError(405, '操作方式不支持');
    const headers = new Headers(request.headers);
    const forwarded = new Request(url, {
      method: request.method, headers,
      ...(request.method === 'POST' ? { body: JSON.stringify(await readBody(request,
        /\/(chat|local-wecom(?:-onboarding)?)$/.test(url.pathname) ? 64000 : 8192)) } : {}),
    });
    const result = await salesTeam(forwarded);
    const cookies = result.headers.getSetCookie();
    response.writeHead(result.status, { ...Object.fromEntries(result.headers), ...(cookies.length ? { 'set-cookie': cookies } : {}),
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'self'" });
    response.end(await result.text());
  }

  async function handleHostWeComOnboarding(request, response) {
    guard(request);
    if (!['GET', 'POST'].includes(request.method)) throw new RequestError(405, '操作方式不支持');
    const rejection = bossConnection?.requestRejection(request) ?? (bossConnection ? null : 401);
    if (rejection) throw new RequestError(rejection, '请从本机 Harness 打开销售工作台');
    const base = 'http://' + request.headers.host;
    const headers = new Headers(request.headers);
    const access = await salesTeam(new Request(base + '/sales/team-api/customers', { headers }));
    const account = await access.json();
    if (!access.ok || account.person?.role !== 'sales') {
      return send(response, access.ok ? 403 : access.status, { error: '请使用销售账号登录公司飞书' });
    }
    const args = request.method === 'POST' ? await readBody(request, 64000) : {};
    const callTeam = async payload => {
      const result = await salesTeam(new Request(base + '/sales/team-api/local-wecom-onboarding', payload
        ? { method: 'POST', headers: { cookie: headers.get('cookie') || '', origin: base, 'content-type': 'application/json' },
          body: JSON.stringify(payload) }
        : { headers }));
      const data = await result.json();
      if (!result.ok) throw new RequestError(result.status, data.error);
      return data;
    };
    const data = await desktopOnboarding({ account, command: args.command || 'status', params: args, callTeam });
    return send(response, 200, data);
  }

  async function receiveWecomLogin(request, response) {
    guard(request);
    if (request.method !== 'GET') throw new RequestError(405, '操作方式不支持');
    const url = new URL(request.url, 'http://127.0.0.1');
    const check = !url.search;
    const accepted = !check && await wecomLogin.complete(url);
    response.writeHead(check || accepted ? 200 : 400, {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; base-uri 'none'", 'X-Content-Type-Options': 'nosniff',
    });
    response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>企业微信登录</title><p>' +
      (check ? '销售工作台的企业微信回调地址已连通。' :
        accepted ? '企业微信身份已核验。请返回销售工作台确认账号。' : '授权未完成或已过期。请返回销售工作台重新扫码。') + '</p></html>');
  }

  async function collectLeadChanges(leads) {
    const drafts = structuredClone(leads);
    const result = await syncChats({ leads: drafts, allowedSourceIds: localChatSources() });
    for (const [index, draft] of drafts.entries()) {
      const previous = leads[index];
      if (JSON.stringify(draft.profile) === JSON.stringify(previous.profile)) continue;
      storeLead(storage, draft.id, current => {
        if (current.owner?.id !== previous.owner?.id) return undefined;
        const next = { ...current, profile: draft.profile, followStat: draft.followStat };
        if (!next.firstFollowAt && draft.firstFollowAt) next.firstFollowAt = draft.firstFollowAt;
        if (next.stage === previous.stage && draft.stage !== previous.stage) {
          next.stage = draft.stage;
          next.events = [draft.events[0], ...(next.events || [])];
        }
        return next;
      });
    }
    for (const lead of drafts) if (lead.profile?.chats?.length) localWeCom.queueDossier(lead.id);
    return result;
  }

  const routes = [
    ['/sales/api/archive', async (request, response) => {
      guard(request);
      if (request.method !== 'GET') throw new RequestError(405, '只允许读取');
      const url = new URL(request.url, 'http://127.0.0.1');
      const conversationId = url.searchParams.get('id');
      try {
        const data = conversationId ? readConversation(conversationId) : listArchive();
        return send(response, 200, data);
      } catch (error) {
        return send(response, error.status ?? 500, { error: error.message || '读不到归档库' });
      }
    }],
    ['/sales/api/archive/summary', async (request, response) => {
      guard(request);
      if (request.method !== 'GET') throw new RequestError(405, '只允许读取');
      try {
        return send(response, 200, await archiveSummary({}));
      } catch (error) {
        return send(response, error.status ?? 500, { error: error.message || '读不到归档状态' });
      }
    }],
    ['/sales/api/config', async (request, response) => {
      guard(request);
      if (request.method !== 'GET') throw new RequestError(405, '只允许读取');
      return send(response, 200, configView());
    }],
    ['/sales/api/status', async (request, response) => {
      guard(request);
      if (request.method !== 'GET') throw new RequestError(405, '只允许读取');
      try {
        const [status, feishu] = await Promise.all([connectionStatus({ leads: load() }), checkFeishu()]);
        return send(response, 200, { ...status, feishu: { ...status.feishu, ...feishu },
          notifications: notices.status(), analysisCalls: customerAnalysis.status(),
          collectionEmployees: collectionEmployees() });
      } catch (error) {
        return send(response, error.status ?? 500, { error: error.message || '读不到连接状态' });
      }
    }],
    ['/sales', async (request, response) => {
      guard(request);
      if (request.method !== 'GET') throw new RequestError(405, '只允许打开页面');
      // 「待分派」入口已停用，老书签直接落到「我的客户」。
      response.writeHead(303, { Location: '/#sales-mine', 'Cache-Control': 'no-store' });
      response.end();
    }],
    ['/sales/api/lead', async (request, response) => {
      guard(request);
      const worker = wecomWorker(request);
      if (request.method === 'GET') {
        return send(response, 200, worker ? { leads: load().filter(lead => lead.wecom?.externalId && !lead.wecom.local)
          .map(lead => ({ corpId: lead.wecom.corpId, externalId: lead.wecom.externalId, memberId: lead.wecom.memberId,
            ownerId: lead.wecomOwnerId ?? lead.owner?.id, removed: Boolean(lead.wecom.removed),
            matchingClues: Boolean(lead.wecom.name) && Array.isArray(lead.wecom.remark_mobiles) })) }
          : payload(load().filter(item => !item.wecom)));
      }
      if (request.method !== 'POST') throw new RequestError(405, '操作不支持');
      if (!request.headers['content-type']?.startsWith('application/json')) {
        throw new RequestError(415, '提交格式不支持');
      }
      const body = await readBody(request);
      if (!body || typeof body !== 'object') throw new RequestError(400, '提交内容格式有误');
      const leads = load();
      const at = new Date().toISOString();
      if (body.action === 'wecom-import') return send(response, 200, await importWeCom(request, body, at));
      if (body.action === 'wecom-lifecycle') return send(response, 200, await changeWeComLifecycle(request, body, at));
      if (worker) throw new RequestError(403, '同步器只可导入企微客户');
      if (body.action === 'chat-sync') return withLeadRefresh(async () => {
        // 一键：触发企微本地采集 → 读归档库 → 合并进各客资 profile
        const result = await collectLeadChanges(leads);
        // 首联状态有变化的才回写飞书，避免每轮都打接口
        const pending = load().filter(item => item.wecom && item.owner && item.feishuStage !== item.stage);
        for (const lead of pending) {
          try {
            await syncWeComLead(lead);
          } catch (error) {
            console.error('[sales-inbox] 飞书回写失败', lead.id, error.message);
          }
        }
        return send(response, 200, { ...payload(load()), chatSync: { ...result, feishuWritten: pending.length } });
      });
      if (body.action === 'analyze') return withLeadRefresh(async () => {
        const selected = leads.filter(lead => (!body.id || lead.id === body.id) && readMessages(lead).length);
        const report = { total: selected.length, done: 0, skipped: 0, failed: 0, errors: [] };
        if (!hasModel()) return send(response, 200, { ...payload(load()), ai: { ok: false, message: '没有找到 DEEPSEEK_API_KEY' } });
        for (const lead of selected) {
          const previous = customerAnalysis.latest(lead);
          try {
            const result = await customerAnalysis.analyze(lead);
            report[result.id === previous?.id ? 'skipped' : 'done']++;
          } catch (error) {
            report.failed++;
            report.errors.push(error.message);
          }
        }
        return send(response, 200, { ...payload(load()), ai: { ok: true, ...report } });
      });
      if (body.action === 'save-config') {
        const next = { ...readSyncConfig() };
        if (typeof body.corpId === 'string') next.corpId = body.corpId.trim();
        // 带掩码的传入值表示「没改」，保留原 Secret
        if (typeof body.secret === 'string' && body.secret.trim() && !body.secret.includes('••')) {
          next.secret = body.secret.trim();
        }
        if (body.intervalSec !== undefined && Number.isFinite(Number(body.intervalSec))) {
          next.intervalSec = Math.max(30, Math.min(3600, Number(body.intervalSec)));
        }
        if (typeof body.egressIp === 'string') next.egressIp = body.egressIp.trim();
        next.workbenchPort = Number(next.workbenchPort) || 3083;
        if (!next.corpId || !next.secret) throw new RequestError(400, '企业 ID 与 Secret 都要填');
        writeSyncConfig(next);
        const restarted = restartSyncDaemon();
        return send(response, 200, { ...payload(load()), config: configView(), restarted });
      }
      if (body.action === 'test-config') {
        const current = readSyncConfig();
        const corpId = typeof body.corpId === 'string' && body.corpId.trim() ? body.corpId.trim() : current.corpId;
        const secret = typeof body.secret === 'string' && body.secret.trim() && !body.secret.includes('••')
          ? body.secret.trim()
          : current.secret;
        const probe = await probeWecom({ corpId, secret });
        return send(response, 200, { probe });
      }
      if (body.action === 'repair') return withLeadRefresh(async () => {
        // 一键连接：补齐环境 → 采集 → 合并，逐步返回结果
        const steps = await repairEnvironment();
        try {
          const result = await collectLeadChanges(leads);
          steps.push({
            key: 'collect',
            ok: true,
            text: '采集完成 · ' + result.chatTotal + ' 条消息（归档共 ' + result.messages + ' 条）',
          });
        } catch (error) {
          steps.push({ key: 'collect', ok: false, text: error.message });
        }
        return send(response, 200, { ...payload(load()), repair: { steps } });
      });
      if (body.action === 'sync-now') {
        // 手动确认同步器在跑；插件启动时已自动拉起，这里是兜底
        const status = ensureSyncDaemon();
        return send(response, 200, { ...payload(load()), syncStatus: status });
      }
      if (body.action === 'archive-collect') {
        // 归档页的「采集」：只跑采集，不合并客资
        const collect = await collectNow({});
        let archive = null;
        try { archive = listArchive(); } catch { archive = null; }
        let summary = null;
        try { summary = await archiveSummary({}); } catch { summary = null; }
        return send(response, 200, { ...(archive || { conversations: [], totalMessages: 0 }), collect, summary });
      }
      if (body.action === 'archive-export') {
        // 归档页的「导出」：把本机归档写成 json/csv/html/md
        const result = await exportArchive({ format: String(body.format || 'json') });
        return send(response, 200, { export: result });
      }
      throw new RequestError(400, '未知操作');
    }],
  ];

  ctx.effect(() => {
    const teamRoutes = salesTeam ? [
      ['/sales/team', handleSalesTeam], ['/sales/team-api', handleSalesTeam, 'prefix'],
      ['/sales/team-static', handleSalesTeam, 'prefix'],
      ['/sales/wecom-return', receiveWecomLogin],
      ['/sales/desktop/wecom-onboarding', handleHostWeComOnboarding],
    ] : [];
    const disposers = [...routes, ...teamRoutes].map(([path, handle, kind = 'exact']) => ctx.webServer.register({
      kind, path,
      async handler(request, response) {
        try {
          if (handle !== handleSalesTeam && handle !== receiveWecomLogin && path !== '/sales' &&
              !(path === '/sales/api/lead' && wecomWorker(request))) {
            const rejection = bossConnection ? bossConnection.requestRejection(request) : 401;
            if (rejection) throw new RequestError(rejection, '请使用老板登录的 Harness 工作台');
          }
          if (storage.readOnly && request.method !== 'GET') throw storage.unavailable();
          await handle(request, response);
        } catch (error) {
          const known = error instanceof RequestError || error instanceof WorkbenchStorageError;
          if (!known) console.error('[sales-inbox]', error);
          if (!response.headersSent) send(response, error.status ?? 500, {
            error: known ? error.message : '暂时无法读取或保存客资',
          });
        }
      },
    }));
    return () => disposers.forEach(dispose => dispose());
  });
}

