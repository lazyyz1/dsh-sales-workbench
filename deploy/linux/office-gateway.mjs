/** 公司统一入口按员工身份和岗位权限路由到隔离的 Harness 实例。 */
import http from 'node:http';
import net from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { employeeStandardPresetPatch, preparePersonalWorkspace } from './personal-workspace.mjs';
import { prepareOfficePanels } from './office-panels.mjs';
import { prepareOfficeExternalPanels } from './office-external-panels.mjs';
import { prepareOfficeSidebar } from './office-sidebar.mjs';
import { profileIsCurrent } from './prepare-profile.mjs';
import { isHarnessAdmin, isOfficeAdmin, officePlugins } from '../../sales-inbox/plugins-registry.mjs';
import { COHORT_REVIEW_PATH, MATERIAL_FOCUS_PATH, OVERNIGHT_CARD_PATH, PRIVATE_REVIEW_PATTERN } from '../../sales-inbox/modules/shared/contracts.mjs';
import { isReadToolsPath } from '../../sales-inbox/modules/read-tools/registry.mjs';
import { forwardBossBusiness, inReadToolsNamespace, readToolRequestError } from '../../sales-inbox/sales-team-gateway.mjs';
import { conflictsWithProxyToken, isBossBusinessApiPath, isSalesDirectivesPath, isDirectCorePath } from '../../sales-inbox/modules/brain/contract.mjs';
import { coachUpload } from '../../sales-inbox/modules/sidebar/coach-upload.mjs';
import { directiveParam, salesWorkbenchPath } from '../../sales-inbox/core/team.mjs';
import { createRequire } from 'node:module';

// Always strip the incoming identity, even when no HR adapter is installed.
const hrIdentityHeader = 'x-office-hr-identity';
const requireAdapter = createRequire(import.meta.url);
import { externalWeb } from '../../sales-inbox/core/external-web.mjs';
import { createWorkPulseRoutes, publicPath } from './work-pulse-routes.mjs';
import { serveSummary, summaryRoute } from './standalone-board.mjs';
import { createFullBossDirect, fullBossRoute, readFullBossRollout } from './standalone-full-boss.mjs';
import { createStandaloneSales, salesDesktopPath } from './standalone-sales.mjs';
import { normalizeStandaloneRollout } from './standalone-rollout.mjs';
import { classicDocument, officeUiSelector, salesDocument } from './office-ui.mjs';
import { readStandaloneRollout } from './standalone-rollout-file.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');
const execFileAsync = promisify(execFile);
const defaultIdleMinutes = 4 * 60;

const SAFE_PERSON_ID = /^[A-Za-z0-9_-]{3,80}$/;
const RETIRED_SALES_LOGIN = new Set([
  '/sales/team-api/feishu-start',
  '/sales/team-api/feishu-poll',
]);
const SALES_LOGOUT = '/sales/team-api/logout';

const HR_AUTH = '/hr-archive/api/workbench/auth/feishu';
const HR_DOCUMENT_CALLBACK = '/hr-archive/api/hr-documents/authorize/callback';
const RETIRED_HR_LOGIN = new Set(['start', 'poll', 'activity'].map(action => HR_AUTH + '/' + action));
const HR_COOKIE_AGE = 8 * 60 * 60;
const officeCookie = (name, value, age) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
const lobbyTemplate = readFileSync(join(HERE, 'office-lobby.html'), 'utf8');
const brandIcons = new Map([
  ['/favicon.ico', { type: 'image/x-icon', body: readFileSync(join(HERE, 'brand-favicon.ico')) }],
  ['/favicon.svg', { type: 'image/svg+xml; charset=utf-8', body: readFileSync(join(HERE, 'brand-icon.svg')) }],
]);
const pluginNames = Object.fromEntries(officePlugins.map(({ id, name }) => [id, name]));

function cookieValue(header, name) {
  const matches = String(header || '').split(';').map(part => part.trim()).filter(part => part.startsWith(name + '='));
  return matches.length === 1 ? matches[0].slice(name.length + 1) : '';
}

function pluginForPath(path, params) {
  if (path === '/' && directiveParam(params)) return 'sales';
  if (/^\/media(?:\/|$)/.test(path)) return 'media';
  const panel = path === '/' ? params.get('panel') : null;
  if (/^\/(?:hr-workbench|hr-archive)(?:\/|$)/.test(path) || panel?.startsWith('hr-')) return 'hr';
  if (/^\/(?:boss-board(?:-static)?|api\/boss-board|sales\/team-api\/boss-board(?:-sales)?)(?:\/|$)/.test(path)) return 'boss';
  if (/^\/(?:sales|api\/sales)(?:\/|$)/.test(path) || path === '/' && (params.has('sales-entry') ||
      ['sales-mine', 'sales-archive'].includes(panel))) return 'sales';
  if (panel === 'boss-board') return 'boss';
  if (panel === 'work-journal') return 'work-journal';
  if (/^\/work-pulse(?:\/|$)/.test(path)) return 'work-pulse';
  return null;
}

function errorReply(res, status, code, error, details) {
  const path = res.req?.url?.split('?',1)[0];
  const headers = inReadToolsNamespace(path) || isDirectCorePath(path)
    ? { 'cache-control':'private, no-store', 'x-content-type-options':'nosniff' }
    : { 'cache-control':'no-store' };
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify({ error, code, ...details }));
}

function redirect(res, location) {
  res.writeHead(302, { location, 'cache-control': 'no-store' });
  res.end();
}

function readOfficeOrigin(raw) {
  if (!raw) return;
  const origin = new URL(raw);
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') {
    throw new Error('请填写不含路径的公司工作台 HTTPS 地址');
  }
  return origin;
}

function workbenchForNext({ pathname, searchParams }) {
  if (pathname === '/office-admin') return 'company';
  if (/^\/media(?:\/|$)/.test(pathname) && !/^\/media\/(?:api|internal|healthz|readyz)(?:\/|$)/.test(pathname)) return 'media';
  if (['/sales', '/sales/team', '/hr-workbench', '/boss-board', '/work-pulse', '/work-pulse/'].includes(pathname) ||
      pathname === '/' || pathname.startsWith('/hr-archive/')) return pluginForPath(pathname, searchParams);
  return null;
}

export function sanitizeNextPath(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || /[\x00-\x1f\x7f]/.test(raw)) return '/';
  if (publicPath(raw.split(/[?#]/, 1)[0]) === null) return '/';
  const target = new URL(raw, 'https://localhost');
  const plugin = workbenchForNext(target);
  if (!plugin) return '/';
  if (plugin === 'sales') {
    if (target.searchParams.has('directive')) return salesWorkbenchPath(target.searchParams);
    const hash = target.pathname === '/' && target.searchParams.get('panel') === 'sales-archive'
      ? '' : target.hash === '#sales-archive' ? '' : target.hash;
    return salesWorkbenchPath(target.searchParams) + hash;
  }
  return target.pathname + target.search + target.hash;
}

function isDocumentRequest(req) {
  const destination = req.headers['sec-fetch-dest'];
  return req.method === 'GET' && (destination === 'document' ||
    !destination && String(req.headers.accept || '').includes('text/html'));
}

export function mergeAuthCookie(rawCookie, internalAuthCookie) {
  const parts = String(rawCookie || '')
    .split(';')
    .map(part => part.trim())
    .filter(part => part && !/^(?:office_hr|office_workspace|dsh-auth-[^=]+)=/.test(part));
  if (internalAuthCookie) parts.push(internalAuthCookie);
  return parts.join('; ');
}

export function stripUpstreamAuthCookies(setCookieHeader) {
  if (!setCookieHeader) return undefined;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  const kept = list.filter(item => !/^(?:office_hr|office_workspace|dsh-auth-[^=]+)=/.test(String(item).trim()));
  return kept.length ? kept : undefined;
}

export function buildUserCordisPatch({ isAdmin = false, hasDeepSeekKey = false, defaultModel = 'deepseek-flash', plugins } = {}) {
  const lines = [
    '# Managed by dsh-office-gateway — regenerated per user role on startup.',
    '- id: dsh-audio',
    '  disabled: !!js "!process.env.DSH_SALES_ASR_API_KEY"',
    '  config:',
    '    backend: api',
    '    language: zh',
    "    apiBaseUrl: 'https://api.siliconflow.cn/v1'",
    "    apiModel: 'FunAudioLLM/SenseVoiceSmall'",
    '    timeoutMs: 180000',
    '    apiKey: !!js "process.env.DSH_SALES_ASR_API_KEY || \'\'"',
    '- id: ui-settings-general',
    '  config:',
    "    welcomeNoticeVersion: '2026-09-28.1'",
    '- id: sandbox-policy',
    '  config:',
    '    workspaceRoot: !!js process.cwd()',
  ];

  if (hasDeepSeekKey) {
    const model = defaultModel.trim();
    lines.push(
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      '      deepseek:',
      "        apiKeyEnv: 'DEEPSEEK_API_KEY'",
      '- id: agent-default-model',
      '  config:',
      '    provider: deepseek',
      `    model: ${JSON.stringify(!model || model === 'deepseek-chat' ? 'deepseek-flash' : model)}`,
    );
  }

  if (!isAdmin) {
    const disabledPlugins = [
      'tool-bash',
      'tool-pwsh',
      'bash-sandbox',
      'pwsh-sandbox',
      'tool-jobs',
      'tool-plugin-manager',
      'plugin-manager',
      'config-editor',
      ...(hasDeepSeekKey ? ['deepseek-account'] : []),
    ];
    for (const id of disabledPlugins) {
      lines.push(`- id: ${id}`, '  disabled: true');
    }
  }

  if (plugins) {
    const disabled = ['work-pulse', 'ui-plugin-manager', 'ui-schedule'];
    if (!plugins.includes('sales')) disabled.push('sales-inbox');
    if (!plugins.includes('work-journal')) disabled.push('work-journal');
    if (!plugins.includes('boss')) disabled.push('boss-board');
    if (!plugins.includes('hr') && !plugins.includes('boss')) disabled.push('hr-workbench-native');
    if (!plugins.includes('hr')) disabled.push(
      'hr-native-ui-shell', 'hr-native-ui-home', 'hr-native-ui-tasks', 'hr-native-ui-roster',
      'hr-native-ui-sync', 'hr-native-ui-attendance', 'hr-native-ui-operations', 'hr-native-ui-activity',
      'hr-native-ui-library', 'hr-native-ui-templates', 'hr-native-ui-confirmations', 'hr-native-ui-imports',
    );
    if (!plugins.includes('boss')) disabled.push('hr-native-boss-board-view');
    for (const id of disabled) lines.push(`- id: ${id}`, '  disabled: true');
  }

  return lines.join('\n') + '\n';
}

function ensureSymlink(target, linkPath) {
  const stat = lstatSync(linkPath, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink() && resolve(dirname(linkPath), readlinkSync(linkPath)) === target) return;
  const staged = `${linkPath}.${process.pid}.next`;
  symlinkSync(target, staged, 'dir');
  renameSync(staged, linkPath);
}

function fileStamp(path) {
  const stat = statSync(path, { throwIfNoEntry: false });
  return stat ? [stat.size, stat.mtimeMs, stat.ctimeMs] : null;
}

export async function prepareUserProfile({
  personId,
  isAdmin,
  plugins,
  restrictedWorkspace,
  mediaPanel = false,
  usersRoot,
  workspacesRoot,
  repoRoot = REPO_ROOT,
  nodePath = process.execPath,
  env = process.env,
}) {
  if (!SAFE_PERSON_ID.test(personId)) throw new Error(`Invalid personId: ${personId}`);
  const dshHome = join(usersRoot, personId);
  const profile = join(dshHome, 'profiles', 'web');
  const modules = join(profile, 'node_modules');
  const workspace = join(workspacesRoot, personId);

  mkdirSync(modules, { recursive: true, mode: 0o700 });
  mkdirSync(workspace, { recursive: true, mode: 0o700 });

  const cordisFile = join(profile, 'cordis.yml');
  if (!existsSync(cordisFile)) writeFileSync(cordisFile, '[]\n', { mode: 0o600 });

  const runtimePackage = join(repoRoot, 'runtime/package.json');
  let patchContent = buildUserCordisPatch({
    isAdmin,
    plugins,
    hasDeepSeekKey: Boolean(env.DEEPSEEK_API_KEY && env.DEEPSEEK_API_KEY.trim()),
    defaultModel: env.DSH_OFFICE_DEFAULT_MODEL || undefined,
  });
  if (plugins) {
    prepareOfficePanels(profile, personId, plugins);
    patchContent += '- insert:\n    - id: office-panels\n      name: ./office-panels/index.mjs\n' +
      (restrictedWorkspace ? `      config: ${JSON.stringify({ restrictedWorkspace })}\n` : '');
  }
  try {
    preparePersonalWorkspace(profile, workspace, runtimePackage);
    patchContent += '- id: ui-workspace\n  disabled: true\n- insert:\n' +
      '    - id: office-personal-workspace\n      name: ./office-workspace/index.mjs\n';
  } catch {
    console.warn('[office-gateway] 个人工作区适配失败，本次启动使用 Harness 原生工作区界面。');
  }
  if (!isAdmin) {
    try {
      patchContent += employeeStandardPresetPatch(runtimePackage);
    } catch {
      console.warn('[office-gateway] 员工标准预设适配失败，本次启动保留 Harness 原生预设。');
    }
  }
  let sidebarPatchDigest = '';
  if (!plugins || plugins.includes('sales')) {
    try {
      const sidebar = prepareOfficeSidebar(profile, runtimePackage, { env });
      if (sidebar.enabled) {
        patchContent += sidebar.patchBlock;
        sidebarPatchDigest = sidebar.outputSha256;
      }
    } catch {
      console.warn('[office-gateway] 销售侧栏二级目录适配失败，本次启动使用 Harness 原生侧栏。');
    }
  }
  let externalPanelsDigest = '';
  if (mediaPanel && plugins?.some(id => ['sales','boss','work-journal'].includes(id))) {
    try {
      const ext = prepareOfficeExternalPanels(profile, personId, [...plugins,'media']);
      if (ext.enabled) {
        patchContent += ext.patchBlock;
        externalPanelsDigest = ext.outputSha256;
      }
    } catch {
      console.warn('[office-gateway] 外部插件侧栏入口适配失败，本次启动不影响原工作台。');
    }
  }
  writeFileSync(join(profile, 'cordis.patch.yml'), patchContent, { mode: 0o600 });

  const bundles = [
    [join(repoRoot, 'sales-inbox'), 'dsh-sales-inbox'],
    [join(repoRoot, 'boss-board'), 'dsh-boss-board'],
    [join(repoRoot, 'deploy/linux/harness/node_modules/dsh-audio-tools'), 'dsh-audio-tools'],
  ];
  for (const [target, linkName] of bundles) {
    if (existsSync(target)) ensureSymlink(target, join(modules, linkName));
  }

  const prepareScript = join(repoRoot, 'deploy/linux/prepare-profile.mjs');
  const prepareScriptStat = fileStamp(prepareScript);
  if (prepareScriptStat) {
    const linuxDir = dirname(prepareScript);
    const harnessPkgStat = fileStamp(join(linuxDir, 'harness/package.json'));
    const sidebarScriptStat = fileStamp(join(linuxDir, 'office-sidebar.mjs'));
    const externalPanelsScriptStat = externalPanelsDigest && fileStamp(join(linuxDir, 'office-external-panels.mjs'));
    const stamp = JSON.stringify({
      isAdmin: Boolean(isAdmin),
      repoRoot: resolve(repoRoot),
      patchHash: createHash('sha256').update(patchContent).digest('hex'),
      ...(sidebarPatchDigest ? { sidebarPatchDigest } : {}),
      ...(externalPanelsDigest ? { externalPanelsDigest } : {}),
      prepareScriptStat,
      ...(sidebarScriptStat ? { sidebarScriptStat } : {}),
      ...(externalPanelsScriptStat ? { externalPanelsScriptStat } : {}),
      harnessPkgStat,
    });
    const stampFile = join(profile, '.profile-stamp');
    const current = existsSync(join(profile, 'package.json')) && existsSync(stampFile) &&
      readFileSync(stampFile, 'utf8') === stamp && (!harnessPkgStat || profileIsCurrent(profile, linuxDir, env));
    if (!current) {
      await execFileAsync(nodePath, [prepareScript, profile], {
        env: { ...personalEnvironment(env, plugins), DSH_HOME: dshHome },
      });
      const staged = stampFile + '.' + randomUUID();
      writeFileSync(staged, stamp, { mode: 0o600, flag: 'wx' });
      renameSync(staged, stampFile);
    }
  }

  return { dshHome, profile, workspace };
}

const classicLobby = classicDocument(lobbyTemplate, './office-lobby-classic.css');
export function renderLoginPage(nextPath = '/', modern = false) {
  const target = sanitizeNextPath(nextPath);
  const plugin = workbenchForNext(new URL(target, 'https://localhost')) || '';
  return (modern ? lobbyTemplate : classicLobby).replace('__OFFICE_NEXT__', () => encodeURIComponent(target))
    .replace('__OFFICE_NEXT_PLUGIN__', () => plugin);
}

// Both profile preparation and the final Harness receive only runtime inputs.
// The sales proxy credential is required by plugin-proxy and cannot issue media identities.
const mediaConfigured = env => Object.keys(env).some(k => /^(?:OFFICE_MEDIA_|MEDIA_|LISTEN_FD)/i.test(k));
function personalEnvironment(env, plugins) {
  if (mediaConfigured(env)) return harnessEnvironment(env, plugins);
  return Object.fromEntries(Object.entries(env).filter(([key]) => !/^DSH_BOSS_(?:BRAIN|DIRECTIVES)(?:_|$)/i.test(key)));
}
export function harnessEnvironment(env, plugins = []) {
  const names = ['PATH','Path','HOME','USER','LANG','LC_ALL','TZ','TEMP','TMP','TMPDIR','SystemRoot',
    'DSH_OFFICE_DEFAULT_MODEL','DSH_OFFICE_SIDEBAR_SUBMENU','DSH_SALES_CORE_PROXY_TOKEN','DEEPSEEK_API_KEY','DSH_SALES_ASR_API_KEY'];
  if (plugins.includes('hr') || plugins.includes('boss'))
    names.push('HR_WORKBENCH_NODE_DB','HR_WORKBENCH_IDENTITY_MAP','HR_ATTENDANCE_WORKDAYS');
  if (plugins.includes('hr')) names.push('HR_AI_WORKSPACE','HR_AI_KNOWLEDGE_SCOPES','HR_AI_RECRUITMENT_LINK',
    'HR_AI_COMPANY_PROFILE_URL','HR_CLOUD_SYNC_CONFIG','HR_CLOUD_NODE_CONFIG','HR_CLOUD_GRANT_REDIRECT_URI',
    'HR_MORNING_REPORT_CONFIG','HR_WORKBENCH_KEY_FILE','HR_WORKBENCH_PUBLIC_ORIGIN');
  return Object.fromEntries(names.filter(name => typeof env[name] === 'string').map(name => [name, env[name]]));
}

export function createHarnessPool({
  usersRoot,
  workspacesRoot,
  coreUrl,
  publicHost: configuredHost,
  repoRoot = REPO_ROOT,
  nodePath = process.execPath,
  env = process.env,
  officePublicOrigin = env.DSH_OFFICE_PUBLIC_ORIGIN || env.HR_WORKBENCH_PUBLIC_ORIGIN,
  idleTimeoutMs = defaultIdleMinutes * 60 * 1000,
  maxInstances = 12,
  startupTimeoutMs = 90 * 1000,
  spawnImpl = spawn,
  fetchImpl = fetch,
  prepareProfileImpl = prepareUserProfile,
  logger = console,
  now = Date.now,
}) {
  const officeOrigin = readOfficeOrigin(officePublicOrigin);
  const publicHost = configuredHost || officeOrigin?.host;
  const instances = new Map();
  const starting = new Map();
  const shutdownSignal = new AbortController();
  if (!Number.isSafeInteger(maxInstances) || maxInstances < 1) throw new Error('个人实例数量上限无效');

  function exchangeTokenForCookie(port, token, signal) {
    return new Promise((resolveCookie, rejectCookie) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        method: 'GET',
        path: `/?token=${encodeURIComponent(token)}`,
        signal,
        headers: publicHost ? { host: publicHost } : {},
      }, res => {
        res.resume();
        const setCookies = res.headers['set-cookie'] || [];
        for (const raw of Array.isArray(setCookies) ? setCookies : [setCookies]) {
          const pair = String(raw).split(';')[0].trim();
          if (/^dsh-auth-[^=]+=.+/.test(pair)) return resolveCookie(pair);
        }
        rejectCookie(new Error(`Harness on port ${port} did not return a dsh-auth cookie (HTTP ${res.statusCode})`));
      });
      req.on('error', rejectCookie);
      req.end();
    });
  }

  function stopInstance(personId, reason = 'stopped') {
    const entry = instances.get(personId);
    if (!entry) return;
    instances.delete(personId);
    logger.log(`[office-gateway] stopping harness for ${personId} (${reason})`);
    try { entry.child.kill('SIGTERM'); } catch { /* already dead */ }
  }

  function evictIfNeeded() {
    // Concurrent arrivals during a rollback must also count the cold starts.
    while (instances.size + starting.size >= maxInstances) {
      let oldestId = null;
      let oldestAt = Infinity;
      for (const [id, entry] of instances) {
        if (entry.writes > 0) continue;
        if (entry.lastUsedAt < oldestAt) { oldestAt = entry.lastUsedAt; oldestId = id; }
      }
      if (!oldestId) throw Object.assign(new Error('原工作台繁忙，请稍后重试'), {code:'HARNESS_POOL_BUSY'});
      stopInstance(oldestId, 'lru-evict');
    }
  }

  async function startInstance({ personId, isAdmin, plugins, feishuIdentity, boardTenant }, identityKey) {
    const instanceEnv = personalEnvironment(env, plugins);
    // Personal profiles and plugins have no need for the company-wide roster.
    for (const key of Object.keys(instanceEnv)) {
      if (/^DSH_OFFICE_(?:(?:STANDALONE|V10|FULL_BOSS)_ROLLOUT(?:_FILE)?|FULL_BOSS_DIRECT)$/i.test(key)) delete instanceEnv[key];
    }
    delete instanceEnv.DSH_OFFICE_HR_USER;
    delete instanceEnv.DSH_OFFICE_HR_TENANT;
    delete instanceEnv.DSH_OFFICE_HR_BOARD_ONLY;
    delete instanceEnv.DSH_OFFICE_HR_PUBLIC_KEY;
    delete instanceEnv.DSH_OFFICE_HR_EMPLOYEE;
    delete instanceEnv.HR_LOGIN_FEISHU_APP_SECRET;
    if (feishuIdentity) {
      instanceEnv.DSH_OFFICE_HR_TENANT = feishuIdentity.tenant;
      instanceEnv.DSH_OFFICE_HR_USER = feishuIdentity.user;
      instanceEnv.DSH_OFFICE_HR_EMPLOYEE = feishuIdentity.employeeId;
      instanceEnv.DSH_OFFICE_HR_PUBLIC_KEY = feishuIdentity.publicKey;
    }
    if (plugins && !plugins.includes('hr')) {
      const board = plugins.includes('boss');
      if (board) {
        instanceEnv.DSH_OFFICE_HR_BOARD_ONLY = '1';
        if (boardTenant) instanceEnv.DSH_OFFICE_HR_TENANT = boardTenant;
      }
      const boardConfig = ['HR_WORKBENCH_NODE_DB', 'HR_WORKBENCH_IDENTITY_MAP', 'HR_ATTENDANCE_WORKDAYS'];
      for (const key of Object.keys(instanceEnv)) {
        if (key.startsWith('HR_') && !(board && boardConfig.includes(key))) delete instanceEnv[key];
      }
    }
    delete instanceEnv.DSH_OFFICE_COOKIE_SECRET;
    for (const key of ['WORK_PULSE_PROXY_TOKEN', 'WORK_PULSE_SALES_BRIDGE_TOKEN', 'DSH_SALES_WORK_PULSE_BRIDGE_TOKEN',
      'WORK_PULSE_INTERNAL_TOKEN', 'DSH_BOSS_BOARD_WORK_PULSE_PRIVATE_KEY']) delete instanceEnv[key];
    const { dshHome, workspace } = await prepareProfileImpl({
      personId, isAdmin, plugins, usersRoot, workspacesRoot, repoRoot, nodePath, env: instanceEnv,
      mediaPanel: env.OFFICE_MEDIA_ENABLED === 'true',
      restrictedWorkspace: plugins && !plugins.includes('hr') ? env.HR_AI_WORKSPACE : undefined,
    });
    const binPath = join(repoRoot, 'runtime/node_modules/@deepseek-ai/dsh/lib/bin.js');
    const args = [
      binPath, '--profile', 'web',
      '--host', '127.0.0.1',
      '--port', '0',
      '--no-open',
      ...(publicHost ? ['--trusted-host', publicHost] : []),
    ];
    const childEnv = {
      ...instanceEnv,
      ...(officeOrigin && { DSH_OFFICE_PUBLIC_ORIGIN: officeOrigin.origin }),
      DSH_HOME: dshHome,
      DSH_SALES_CORE_URL: coreUrl,
      DSH_SALES_PREPARE_HOST: '0',
    };

    shutdownSignal.signal.throwIfAborted();
    logger.log(`[office-gateway] spawning harness for ${personId} (admin=${isAdmin})`);
    const child = spawnImpl(nodePath, args, {
      cwd: workspace,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const signal = AbortSignal.any([shutdownSignal.signal, AbortSignal.timeout(startupTimeoutMs)]);
    const cancel = () => {
      if (child.exitCode == null && child.signalCode == null && !child.killed) {
        try { child.kill('SIGTERM'); } catch { /* already stopped */ }
      }
    };
    signal.addEventListener('abort', cancel, { once: true });
    let session;
    try {
      session = await connectInstance(child, signal);
      signal.throwIfAborted();
      if (child.exitCode != null || child.signalCode != null) throw new Error('Harness exited during login');
    } catch (error) {
      if (!signal.aborted) cancel();
      throw error;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
    const entry = { personId, isAdmin, identityKey, ...session, child, writes:0, lastUsedAt: now(), startedAt: now() };
    instances.set(personId, entry);
    child.once('exit', () => {
      if (instances.get(personId) === entry) instances.delete(personId);
    });
    logger.log(`[office-gateway] harness ready for ${personId} on 127.0.0.1:${entry.port}`);
    return entry;
  }

  async function connectInstance(child, signal) {
    const { port, token } = await new Promise((resolveReady, rejectReady) => {
      let buffer = '';
      const abort = () => finish(rejectReady, signal.reason);
      const finish = (fn, val) => {
        signal.removeEventListener('abort', abort);
        child.stdout?.off('data', onData);
        child.stderr?.off('data', onData);
        child.off('error', failed);
        child.off('exit', exited);
        fn(val);
      };
      const failed = err => finish(rejectReady, err);
      const exited = (code, sig) => failed(new Error(`Harness exited before ready (code=${code}, signal=${sig})`));
      const onData = chunk => {
        const text = chunk.toString('utf8');
        buffer = (buffer + text).slice(-8192);
        const match = buffer.match(/https?:\/\/127\.0\.0\.1:(\d+)\/\?token=([A-Za-z0-9_-]+)/);
        if (match) {
          finish(resolveReady, { port: Number(match[1]), token: match[2] });
        }
      };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
      child.once('error', failed);
      child.once('exit', exited);
      signal.addEventListener('abort', abort, { once:true });
    });
    return { port, authCookie:await exchangeTokenForCookie(port, token, signal) };
  }

  async function ensure(identity) {
    shutdownSignal.signal.throwIfAborted();
    const { personId, isAdmin, plugins, feishuIdentity, boardTenant } = identity;
    const identityKey = JSON.stringify([isAdmin, plugins, feishuIdentity, boardTenant]);
    const existing = instances.get(personId);
    if (existing && existing.identityKey === identityKey && existing.child.exitCode === null) {
      existing.lastUsedAt = now();
      return existing;
    }
    if (existing) stopInstance(personId, '岗位权限已变更');
    if (starting.has(personId)) {
      const pending = await starting.get(personId);
      return pending.identityKey === identityKey ? pending : ensure(identity);
    }
    evictIfNeeded();
    const promise = startInstance(identity, identityKey).finally(() => starting.delete(personId));
    starting.set(personId, promise);
    return promise;
  }

  function reapIdle() {
    const cutoff = now() - idleTimeoutMs;
    for (const [id, entry] of instances) {
      if (!entry.writes && entry.lastUsedAt < cutoff) stopInstance(id, 'idle');
    }
  }

  const reaper = setInterval(reapIdle, 60_000);
  reaper.unref?.();

  function shutdown() {
    shutdownSignal.abort();
    clearInterval(reaper);
    for (const id of [...instances.keys()]) stopInstance(id, 'shutdown');
  }

  return {
    ensure,
    trackWrite(entry, upstream) {
      entry.writes++;
      upstream.once('close', () => { entry.writes--; });
    },
    reapIdle,
    shutdown,
    stats: () => ({
      active: instances.size,
      starting: starting.size,
      users: [...instances.keys()],
    }),
  };
}

export function createOfficeGateway({
  standaloneBossBoard = false,
  fullBossDirect = false,
  fullBossRollout,
  standaloneSales = false,
  standaloneRollout,
  v10Rollout,
  coreUrl,
  coreProxyToken,
  workPulseCoreUrl,
  workPulseProxyToken,
  publicHost,
  pool,
  officePublicOrigin,
  fetchImpl = fetch,
  logger = console,
  env = process.env,
  sessionCheckIntervalMs = 3000,
  sessionGraceMs = 10 * 60_000,
  now = Date.now,
}) {
  const coreParsed = coreUrl && new URL(coreUrl);
  const officeOrigin = readOfficeOrigin(officePublicOrigin);
  const brainOrigin = officeOrigin?.origin || (publicHost && 'https://' + publicHost) || env.DSH_OFFICE_PUBLIC_ORIGIN;
  const brainToken = env.DSH_BOSS_BRAIN_PROXY_TOKEN;
  const brainUpstream = typeof brainToken === 'string' && /^[A-Za-z0-9_-]{32,256}$/.test(brainToken) &&
    !conflictsWithProxyToken(brainToken, env, coreProxyToken, workPulseProxyToken) && coreParsed?.origin;
  if (!coreParsed && !workPulseCoreUrl) throw new Error('请配置办公入口的核心服务');
  if (coreParsed && !coreProxyToken) throw new Error('请配置办公入口的核心服务身份');
  let hrSigner;

  const media = externalWeb({ env, coreUrl, officeOrigin: officeOrigin?.origin, fetchImpl, now, logger });
  const sessionChecks = new Map();
  // 核心短暂无响应时沿用最近一次确认有效的会话，避免把正在使用的员工踢回登录页。
  // 只有核心明确答复会话无效（401/403 或身份不合规）才视为未登录；退出时立即清除。
  const lastGoodSessions = new Map();
  const employeeToken = rawCookie => cookieValue(rawCookie, 'sales_workbench');
  function forgetSession(rawCookie) {
    const token = employeeToken(rawCookie);
    if (token) {
      media.forget?.(token);
      lastGoodSessions.delete(token);
    }
  }
  function verifySession(rawCookie, salesOnly = false) {
    const token = employeeToken(rawCookie);
    if (!token) return null;
    const checkKey = JSON.stringify([rawCookie,salesOnly]);
    if (!sessionChecks.has(checkKey)) {
      sessionChecks.set(checkKey, checkCoreSession(rawCookie, {salesOnly}).then(result => {
        if (result.status === 'ok') {
          lastGoodSessions.delete(token);
          lastGoodSessions.set(token, { data: result.data, at: now() });
          if (lastGoodSessions.size > 5000) lastGoodSessions.delete(lastGoodSessions.keys().next().value);
          return result.data;
        }
        const known = lastGoodSessions.get(token);
        if (result.status === 'unavailable' && known && now() - known.at <= sessionGraceMs) return known.data;
        if (result.status === 'invalid' || known) lastGoodSessions.delete(token);
        return null;
      }).finally(() => sessionChecks.delete(checkKey)));
    }
    return sessionChecks.get(checkKey);
  }

  async function checkCoreSession(rawCookie, { desktop = false, salesOnly = false, readTools = false, bearer, signal } = {}) {
    try {
      const deadline = AbortSignal.timeout(5000);
      const res = await fetchImpl(`${coreUrl.replace(/\/$/, '')}/internal/office-session`, {
        method: 'GET', redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        headers: {
          authorization: `Bearer ${coreProxyToken}`,
          cookie: rawCookie,
          ...(desktop && { 'x-office-sales-check':'1' }),
          ...(readTools && { 'x-office-read-tools':'1' }),
          ...(salesOnly && { 'x-office-view':'sales' }),
          ...(desktop && bearer && { 'x-office-pc-bearer':bearer }),
        },
      });
      if (!res.ok) {
        if ((desktop || readTools) && [401,403].includes(res.status)) {
          const data = await res.json().catch(() => ({}));
          return { status:'invalid', denied:res.status === 403,
            code:['MOBILE_SESSION_EXPIRED','MOBILE_ACCESS_REVOKED','MOBILE_SESSION_INVALID','SALES_ACCESS_REVOKED',
              'MOBILE_BINDING_REVOKED','MOBILE_SALES_REVOKED','MOBILE_SESSION_VIEW_CHANGED'].includes(data.code)
              ? data.code : undefined };
        }
        await res.body?.cancel?.().catch(() => {});
        return { status: [401, 403].includes(res.status) ? 'invalid' : 'unavailable' };
      }
      const data = await res.json();
      // 实例名由核心签发，禁止与人事实例命名空间重叠。
      return typeof data?.personId === 'string' && SAFE_PERSON_ID.test(data.personId) &&
        data.personId.startsWith('P-') && data.pluginRoles && typeof data.pluginRoles === 'object'
        ? { status: 'ok', data } : { status: 'invalid' };
    } catch (err) {
      if (!signal?.aborted) logger.warn('[office-gateway] session check failed',
        err?.name === 'TimeoutError' ? 'timeout' : 'unavailable');
      return { status: 'unavailable' };
    }
  }

  const resolveSession = verifySession;
  const ui = officeUiSelector(env, v10Rollout);
  const createSalesProxy = () => createStandaloneSales({
    coreUrl, coreProxyToken, fetchImpl, checkCoreSession, employeeToken, ui,
  });
  const desktop = standaloneSales === true && coreParsed && createSalesProxy();
  const fullBoss = fullBossDirect === true && coreParsed && createFullBossDirect({
    coreUrl,
    coreProxyToken,
    fetchImpl,
    checkCoreSession,
    employeeToken,
    fullBossRollout: fullBossRollout === undefined ? readFullBossRollout(env) : fullBossRollout,
    officeCookieHeader: officeCookie('office_workspace', 'boss', HR_COOKIE_AGE),
    sanitizeNextPath,
    forgetSession,
  });
  let directReadProxy;
  const rollout = standaloneRollout === undefined ? readStandaloneRollout(env) : standaloneRollout;

  // The two switches are independent. Never select a host from a request
  // parameter, a bearer, or the legacy ten-minute session grace cache.
  function rolloutTarget(url, plugin, transfer) {
    if (fullBoss && url.pathname === '/sales/team-api/boss-radar') return null;
    if (desktop && (transfer || (plugin !== 'boss' && salesDesktopPath(url.pathname, url.searchParams)))) return 'sales';
    if (standaloneBossBoard === true && summaryRoute(url.pathname)) return 'boss';
    return null;
  }

  function pilotIncludes({ tenantId, personId }, target) {
    if (!tenantId || typeof tenantId !== 'string') return null;
    try {
      const snapshot = normalizeStandaloneRollout(typeof rollout === 'function' ? rollout() : rollout);
      return tenantId === snapshot.tenantId && snapshot[target].includes(personId);
    } catch {
      // A missing or damaged configured list cannot mean "everyone" or "legacy".
      return null;
    }
  }

  async function checkRollout(cookies, target, signal, readTools) {
    const token = employeeToken(cookies);
    if (!token) return { status:'invalid' };
    const checked = await checkCoreSession('sales_workbench=' + token, { signal, salesOnly:target === 'sales', readTools });
    if (checked.status !== 'ok') return checked;
    const selected = pilotIncludes(checked.data, target);
    return selected === null ? { status:'unavailable' } : { ...checked, selected };
  }

  const noPilot = res => errorReply(res, 503, 'UPSTREAM_UNAVAILABLE', '暂时无法核对工作台入口，请稍后重试');
  const switched = res => errorReply(res, 403, 'PLUGIN_DENIED', '销售入口已切换，请刷新工作台', { standaloneDisabled:true });

  function profile(session, hr = false) {
    if (hr) {
      if (!session.pluginRoles?.hr || !session.feishuUserId || !session.tenantId || !session.employee?.name) return null;
      if (!hrSigner) {
        const adapter = requireAdapter('../../plugins/dsh-hr-workbench/office-proof.mjs');
        if (adapter.hrIdentityHeader !== hrIdentityHeader) throw new Error('人事身份协议不匹配');
        hrSigner = adapter.createHrSigner();
      }
      return { personId: 'hr-' + session.personId, isAdmin: false, plugins: session.pluginRoles['work-journal'] ? ['hr', 'work-journal'] : ['hr'],
        feishuIdentity: { tenant: session.tenantId, user: session.feishuUserId, employeeId: session.personId, publicKey: hrSigner.publicKey } };
    }
    const nativePlugins = ['sales', 'boss', 'work-journal'].filter(id => session.pluginRoles?.[id]);
    if (!nativePlugins.length) return null;
    const plugins = nativePlugins;
    return { personId: session.personId, isAdmin: isHarnessAdmin(session.pluginRoles), plugins,
      ...(nativePlugins.includes('boss') && session.tenantId && { boardTenant: session.tenantId }) };
  }

  function profileForPath(session, plugin, cookies) {
    if (plugin === 'hr') return profile(session, true);
    if ((!plugin || plugin === 'work-journal') && cookieValue(cookies, 'office_workspace') === 'hr' && session.pluginRoles.hr) return profile(session, true);
    return profile(session) || (!plugin ? profile(session, true) : null);
  }

  function proxyHttp(req, res, { host, port, cookieHeader, forwardHost, stripAuth = true, responseCookies, hrSession, instance, salesPage }) {
    const headers = { ...req.headers };
    delete headers[hrIdentityHeader];
    if (salesPage !== undefined) {
      delete headers['if-none-match'];
      delete headers['if-modified-since'];
      headers['accept-encoding'] = 'identity';
    }
    if (hrSession) headers[hrIdentityHeader] = hrSigner.issue(hrSession, req.headers.cookie, req.method, req.url);
    if (forwardHost) headers.host = forwardHost;
    if (cookieHeader !== undefined) {
      if (cookieHeader) headers.cookie = cookieHeader;
      else delete headers.cookie;
    }
    delete headers['x-forwarded-host'];
    headers['x-forwarded-proto'] = 'https';

    const upstream = http.request({
      hostname: host,
      port,
      method: req.method,
      path: req.url,
      headers,
    }, async upRes => {
      const outHeaders = { ...upRes.headers };
      const pathname = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' && upRes.statusCode === 200 && !outHeaders['set-cookie'] &&
          /^\/assets\/.+-[A-Za-z0-9_-]{6,}\.(?:js|css|woff2?|svg|png)$/.test(pathname) &&
          !/html|json/i.test(outHeaders['content-type'] || '')) {
        outHeaders['cache-control'] = 'public, max-age=31536000, immutable';
      }
      if (stripAuth && outHeaders['set-cookie']) {
        const cleaned = stripUpstreamAuthCookies(outHeaders['set-cookie']);
        if (cleaned) outHeaders['set-cookie'] = cleaned;
        else delete outHeaders['set-cookie'];
      }
      const cookies = [...(outHeaders['set-cookie'] || []), ...(responseCookies || [])];
      if (cookies.length) outHeaders['set-cookie'] = cookies;
      // Only substitute the authorized document. Preserve the original CSP,
      // redirects, error bodies and cookies. Never rewrite a business response.
      if (salesPage !== undefined && upRes.statusCode === 200 && !outHeaders['content-encoding'] &&
          /^text\/html\b/i.test(outHeaders['content-type'] || '')) {
        try {
          const chunks = [];
          let size = 0;
          for await (const chunk of upRes) {
            size += chunk.length;
            if (size > 256 * 1024) throw new Error('Unexpected sales frame size');
            chunks.push(chunk);
          }
          const page = salesDocument(Buffer.concat(chunks).toString('utf8'), salesPage);
          for (const key of ['content-length','transfer-encoding','etag','last-modified']) delete outHeaders[key];
          outHeaders['cache-control'] = 'private, no-store';
          res.writeHead(200,outHeaders);
          return res.end(page);
        } catch {
          if (!res.destroyed && !res.headersSent) return errorReply(res,502,'UPSTREAM_UNAVAILABLE','无法读取销售页面');
          return res.destroy();
        }
      }
      res.writeHead(upRes.statusCode || 502, outHeaders);
      upRes.pipe(res);
    });

    // A tab can close during a read or leave a long-lived event stream.
    // Cancel that read only; a submitted business operation must still settle.
    let cancelledRead = false;
    if (req.method === 'GET') {
      const cancelRead = () => {
        if (res.writableFinished || upstream.destroyed) return;
        cancelledRead = true;
        upstream.destroy();
      };
      if (res.destroyed) cancelRead();
      else res.once('close', cancelRead);
    }
    upstream.on('error', err => {
      if (cancelledRead) return;
      logger.warn('[office-gateway] proxy error:', err.message);
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '后端工作台暂时不可用，请刷新重试', code: 'UPSTREAM_UNAVAILABLE' }));
      } else {
        res.destroy();
      }
    });
    if (instance && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) pool.trackWrite?.(instance, upstream);
    req.pipe(upstream);
  }

  const pulseRoute = createWorkPulseRoutes({ workPulseCoreUrl, workPulseProxyToken, coreUrl, publicHost, resolveSession, fetchImpl });
  const server = http.createServer(async (req, res) => {
    try {
      // Exact loopback-only paths are never accepted by the public path parser.
      if (media.edge && req.url === '/internal/office-media/status') return await media.edge.status(req,res);
      if (media.edge && req.url.split('?')[0] === '/internal/office-media/authorize') return await media.edge.authorize(req,res);
      const rawPath = req.url.split('?',1)[0];
      if (inReadToolsNamespace(rawPath) && !isReadToolsPath(rawPath))
        return errorReply(res,404,'NOT_FOUND','找不到此操作');
      const path = publicPath(req.url);
      if (isSalesDirectivesPath(rawPath) || coachUpload(rawPath)) {
        if (!path || path !== rawPath) return errorReply(res,404,'NOT_FOUND','找不到此操作');
        if (!coreParsed || !brainOrigin || !brainOrigin.startsWith('https://'))
          return errorReply(res,503,'UPSTREAM_UNAVAILABLE','暂时无法核对销售资格');
        directReadProxy ??= desktop || createSalesProxy();
        return await directReadProxy(req, res, new URL(req.url, brainOrigin));
      }
      if (isBossBusinessApiPath(rawPath)) {
        if (!path) return errorReply(res,404,'NOT_FOUND','找不到此操作');
        return await forwardBossBusiness(req, res, {
          origin:brainOrigin, upstream:brainUpstream, token:brainToken, fetchImpl,
        });
      }
      if (req.method !== 'GET' && ['/api/boss-board/v1/board','/api/boss-board/v1/departments'].includes(path))
        return errorReply(res,405,'METHOD_NOT_ALLOWED','看板只支持读取');
      if (path === null) { res.writeHead(404); res.end(); return; }
      if (!coreParsed && !path.startsWith('/work-pulse/api/agent/')) {
        // 独立设备入口不能凭旧的工作脉搏浏览器会话继续访问公司数据。
        if (req.method === 'GET' && (['/', '/office-login', '/work-pulse', '/work-pulse/'].includes(path) ||
            path.startsWith('/work-pulse/auth/')) && officeOrigin && officeOrigin.host !== req.headers.host) {
          res.writeHead(302, { location: new URL('/work-pulse', officeOrigin).href, 'cache-control': 'no-store' });
          return res.end();
        }
        return errorReply(res, path.startsWith('/work-pulse/api/') ? 401 : 503, 'OFFICE_LOGIN_REQUIRED',
          '请通过公司工作台进入工作脉搏');
      }
      if (/^\/media(?:\/|$)/.test(path)) {
        const next = sanitizeNextPath(req.url);
        return await media.route(req, res, path, cookieValue(req.headers.cookie, 'sales_workbench'),
          '/office-login?next=' + encodeURIComponent(next === '/' ? '/media' : next));
      }
      if (/^\/(?:healthz|readyz|internal)(?:\/|$)/.test(path)) { res.writeHead(404); return res.end(); }
      if (await pulseRoute(req, res, path)) return;
      const parsed = new URL(req.url || '/', `https://${publicHost || req.headers.host || 'localhost'}`);
      const pathname = parsed.pathname;

      // Reject a body before either desktop proxy can strip it from a GET.
      const readTools = isReadToolsPath(pathname);
      if (readTools) {
        const invalid = readToolRequestError(req, parsed);
        if (invalid) return errorReply(res, ...invalid);
      }
      const personalRead = pathname === OVERNIGHT_CARD_PATH || PRIVATE_REVIEW_PATTERN.test(pathname);
      if (pathname === COHORT_REVIEW_PATH || pathname === MATERIAL_FOCUS_PATH || personalRead) {
        if (req.method !== 'GET') return errorReply(res,405,'METHOD_NOT_ALLOWED','仅支持读取');
        if (personalRead && parsed.search) return errorReply(res,400,'INVALID_ARGUMENT','此查询不接收参数');
        if (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'])
          return errorReply(res,400,'INVALID_ARGUMENT','此查询不接收请求体');
      }

      // A browser may fetch the shared brand icon separately. It needs no personal instance.
      const brandIcon = brandIcons.get(pathname);
      if (brandIcon && (req.method === 'GET' || req.method === 'HEAD')) {
        res.writeHead(200, {
          'content-type': brandIcon.type,
          'content-length': brandIcon.body.length,
          'cache-control': 'public, max-age=86400',
          'x-content-type-options': 'nosniff',
          'cross-origin-resource-policy': 'same-origin',
          'content-security-policy': "default-src 'none'; sandbox",
        });
        return res.end(req.method === 'HEAD' ? undefined : brandIcon.body);
      }

      const cookies = req.headers.cookie || '';
      const host = publicHost || req.headers.host;
      if (['/office-admin', '/office-login', '/office-logout'].includes(pathname) && req.method !== 'GET') {
        return errorReply(res, 405, 'METHOD_NOT_ALLOWED', '此入口仅支持读取');
      }
      if (pathname === HR_DOCUMENT_CALLBACK && req.method === 'GET' && req.headers['sec-fetch-site'] === 'cross-site') {
        // 首次从飞书返回时浏览器不会携带 Strict 会话。在本站重新导航后再由原插件校验 state 和 PKCE。
        const nonce = randomUUID();
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
          'referrer-policy': 'no-referrer', 'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'` });
        return res.end(`<!doctype html><meta charset="utf-8"><title>飞书文档授权</title><p>正在核对人事身份…</p><script nonce="${nonce}">location.replace(location.href)</script>`);
      }
      const coreTarget = { host: coreParsed.hostname, port: Number(coreParsed.port) || 3093, forwardHost: host };
      const exclusiveCookies = [
        officeCookie('office_hr', '', 0), officeCookie('office_workspace', '', 0),
        'hr_harness_session=; Path=/hr-archive/api; HttpOnly; Secure; SameSite=Strict; Max-Age=0',
        `hr_feishu_scan=; Path=${HR_AUTH}; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
      ];
      const lobby = async () => {
        const token = ui.configured && employeeToken(cookies);
        const checked = token && await checkCoreSession('sales_workbench=' + token);
        const identity = checked?.status === 'ok' && checked.data;
        const modern = Boolean(identity && (
          (identity.pluginRoles.sales && ui.selected(identity, 'sales')) ||
          (identity.explicitBoard && ui.selected(identity, 'boss'))));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(renderLoginPage(parsed.searchParams.get('next') || '/', modern));
      };
      if (pathname === '/office-login' && req.method === 'GET') return lobby();
      if (pathname === HR_AUTH + '/login' && req.method === 'GET') {
        return redirect(res, '/office-login?next=' + encodeURIComponent('/?panel=hr-workbench'));
      }
      if (req.method === 'POST' && (RETIRED_SALES_LOGIN.has(pathname) || RETIRED_HR_LOGIN.has(pathname))) {
        return errorReply(res, 410, 'LOGIN_RETIRED', '请从公司工作台登录', { loginHref: '/office-login' });
      }
      if (pathname === '/office-logout' && req.method === 'GET') {
        forgetSession(cookies);
        const loggedOut = await fetchImpl(new URL('/office-api/logout', coreUrl), {
          method: 'POST', headers: { cookie: cookies, 'content-type': 'application/json' },
          body: '{}', redirect: 'error', signal: AbortSignal.timeout(5000),
        });
        if (!loggedOut.ok && loggedOut.status !== 401) return errorReply(res, 502, 'LOGOUT_FAILED', '暂时无法退出工作台');
        res.writeHead(302, { location: '/office-login', 'set-cookie': [...loggedOut.headers.getSetCookie(), ...exclusiveCookies],
          'cache-control': 'no-store' });
        return res.end();
      }
      // 人事插件内原有的退出按钮也撤销本次公司会话。
      if (pathname === HR_AUTH + '/logout' && req.method === 'POST') {
        if (req.headers.origin !== 'https://' + host || req.headers['sec-fetch-site'] === 'cross-site') {
          return errorReply(res, 403, 'INVALID_ORIGIN', '请从公司工作台发起操作');
        }
        forgetSession(cookies);
        const result = await fetchImpl(new URL('/office-api/logout', coreUrl), {
          method: 'POST', headers: { cookie: cookies, 'content-type': 'application/json' }, body: '{}',
          redirect: 'error', signal: AbortSignal.timeout(5000),
        });
        if (!result.ok) return errorReply(res, 502, 'LOGOUT_FAILED', '暂时无法退出工作台');
        res.writeHead(204, { 'set-cookie': [...result.headers.getSetCookie(), ...exclusiveCookies], 'cache-control': 'no-store' });
        return res.end();
      }

      const plugin = pluginForPath(pathname, parsed.searchParams);
      const salesLogout = pathname === SALES_LOGOUT && req.method === 'POST';
      const guard = req.headers['x-sales-employee-id'];
      const transfer = pathname === '/office-api/wecom/transfers' && guard !== undefined;
      const target = salesLogout ? null : rolloutTarget(parsed, plugin, transfer);
      const salesFrame = parsed.searchParams.get('standalone') === '1';
      // Guarded requests are never eligible for the legacy proxy. The normal
      // desktop check verifies the cookie and (for mobile API routes) the PC
      // bearer together. Reuse that proof only inside this single request.
      if (target === 'sales' && !transfer && rollout !== undefined && (guard !== undefined || salesFrame)) {
        return await desktop(req, res, parsed, identity => {
          const selected = pilotIncludes(identity, 'sales');
          if (selected === null) noPilot(res);
          else if (!selected) switched(res);
          return selected;
        });
      }
      let pilot;
      if (target && rollout !== undefined) {
        const request = new AbortController();
        const cancel = () => request.abort();
        res.once('close', cancel);
        try { pilot = await checkRollout(cookies, target, request.signal, readTools); }
        finally { res.off('close', cancel); }
        if (res.destroyed) return;
        if (pilot.status === 'unavailable') return noPilot(res);
        if (readTools && pilot.denied) return errorReply(res,403,'FORBIDDEN_SCOPE','无权使用此查询');
        if (pilot.status !== 'ok') {
          forgetSession(cookies);
          if (req.method === 'GET' && ['/', '/sales', '/sales/team', '/boss-board'].includes(pathname))
            return redirect(res, '/office-login?next=' + encodeURIComponent(sanitizeNextPath(req.url)));
          return errorReply(res,401,'LOGIN_REQUIRED','请先通过公司飞书登录');
        }
      }
      const independent = target && (!pilot || pilot.selected);
      // After a rollback an already-open independent frame must not submit
      // its pending work via the legacy proxy. A clean navigation still works.
      if (!salesLogout && !independent && (transfer || (plugin === 'sales' && (guard !== undefined || salesFrame)))) {
        if (pilot && (!pilot.data.pluginRoles.sales || (guard !== undefined && guard !== pilot.data.personId)))
          return errorReply(res,403,'MOBILE_ACCESS_REVOKED','登录员工已变化，请刷新工作台');
        return switched(res);
      }
      if (pathname.startsWith('/office-api/') || salesLogout ||
          ['/sales/wecom-return', '/sales/feishu-return'].includes(pathname) && req.method === 'GET' ||
          pathname === '/sales/callback/feishu-directory' && req.method === 'POST') {
        if (req.method === 'POST' && (req.headers['sec-fetch-site'] === 'cross-site' ||
            req.headers.origin && req.headers.origin !== 'https://' + host)) {
          return errorReply(res, 403, 'INVALID_ORIGIN', '请从公司工作台发起操作');
        }
        // 办公接口只接收浏览器会话，核心对每个管理操作重新鉴权。
        for (const key of Object.keys(req.headers)) {
          // Only a stale-page guard. Core still derives the actor exclusively from the cookie.
          if (desktop && pathname === '/office-api/wecom/transfers' && key === 'x-sales-employee-id') continue;
          if (key === 'authorization' || key.startsWith('x-sales-') || key.startsWith('x-forwarded-')) delete req.headers[key];
        }
        if (['/office-api/logout', SALES_LOGOUT].includes(pathname)) forgetSession(cookies);
        proxyHttp(req, res, { ...coreTarget, cookieHeader: mergeAuthCookie(cookies),
          responseCookies: ['/office-api/logout', '/sales/team-api/logout'].includes(pathname) ? exclusiveCookies : undefined });
        return;
      }

      // Private results and management queries must never pass through Harness or its session grace cache.
      if (target === 'sales' && independent) return await desktop(req, res, parsed);
      if (personalRead || readTools) {
        directReadProxy ??= desktop || createSalesProxy();
        return await directReadProxy(req, res, parsed);
      }
      if (['/sales/team-static/standalone.js','/sales/team-static/standalone.css'].includes(pathname))
        return errorReply(res,404,'NOT_FOUND','此入口未启用');
      if (summaryRoute(pathname)) {
        if (independent) {
          const token = employeeToken(cookies);
          const result = await serveSummary(req,res,{ url:parsed, cookie:token ? 'sales_workbench=' + token : '',
            checkCoreSession, coreUrl, coreProxyToken, fetchImpl, verifiedSession:pilot, ui });
          if (result !== 'hr') return;
        } else if (pathname !== '/boss-board') return errorReply(res,404,'NOT_FOUND','此入口未启用');
      }
      if (fullBoss && fullBossRoute(pathname)) {
        const result = await fullBoss(req, res, parsed, host);
        if (result !== 'legacy') return;
      }
      const document = isDocumentRequest(req);
      const legacySalesPage = document && (pathname === '/sales/team' || pathname === '/sales');
      const salesLanding = plugin === 'sales' && (legacySalesPage || pathname === '/' && req.method === 'GET');
      // HR requests carry a freshly signed identity. Never sign from the legacy grace cache.
      const hrCheck = plugin === 'hr' && employeeToken(cookies)
        ? await checkCoreSession('sales_workbench=' + employeeToken(cookies)) : null;
      if (hrCheck?.status === 'unavailable')
        return errorReply(res,503,'UPSTREAM_UNAVAILABLE','暂时无法核对人事岗位，请稍后重试');
      if (hrCheck?.status === 'invalid') forgetSession(cookies);
      const session = pilot ? pilot.data : plugin === 'hr' ? hrCheck?.data : await resolveSession(cookies, plugin === 'sales');
      if (!session) {
        if (pathname === '/' && req.method === 'GET' && !plugin) return redirect(res, '/office-login');
        if (req.method === 'GET' && (pathname === '/office-admin' || pathname === '/' && plugin || document)) {
          return redirect(res, '/office-login?next=' + encodeURIComponent(sanitizeNextPath(req.url)));
        }
        return errorReply(res, 401, 'LOGIN_REQUIRED', '请用公司的飞书账号扫码登录',
          plugin === 'boss' ? { loginHref: '/office-login?next=%2Fboss-board' } : undefined);
      }
      if (pathname === '/office-admin' && req.method === 'GET') {
        const admin = isOfficeAdmin(session.pluginRoles);
        const page = admin ? readFileSync(join(HERE, 'office-admin.html')) :
          '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>无权访问</title><p>你没有公司管理权限，请联系管理员。</p></html>';
        res.writeHead(admin ? 200 : 403, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(page);
      }
      if (pathname === '/office-healthz' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(JSON.stringify({ ok: true, ...pool.stats() }));
      }
      if (plugin && !session.pluginRoles[plugin]) return errorReply(res, 403, 'PLUGIN_DENIED', `你没有${pluginNames[plugin]}岗位权限，请联系管理员`);
      if (plugin === 'work-pulse') return errorReply(res, 503, 'PLUGIN_UNAVAILABLE', '工作脉搏核心服务尚未配置');
      if (salesLanding && parsed.searchParams.get('bind') === '1') {
        return redirect(res, '/office-login?step=wecom&next=' + encodeURIComponent(sanitizeNextPath(req.url)));
      }
      if (legacySalesPage) return redirect(res, salesWorkbenchPath(parsed.searchParams));
      const identity = profileForPath(session, plugin, cookies);
      if (!identity && !plugin && pathname === '/' && req.method === 'GET') {
        if (session.pluginRoles?.media) return redirect(res, '/media');
        if (isOfficeAdmin(session.pluginRoles)) return redirect(res, '/office-admin');
        if (workPulseCoreUrl && workPulseProxyToken && session.pluginRoles['work-pulse']) return redirect(res, '/work-pulse');
      }
      if (!identity) return errorReply(res, 403, 'PLUGIN_DENIED', '当前账号没有此工作台的权限');
      const hr = identity.plugins.includes('hr');
      let salesPage;
      if (pathname === '/sales/team' && req.method === 'GET') {
        const proof = ui.configured && (pilot || await checkCoreSession(cookies, {salesOnly:true}));
        const current = proof?.status === 'ok' && proof.data.personId === session.personId &&
          proof.data.tenantId === session.tenantId && proof.data.pluginRoles.sales;
        salesPage = Boolean(current && ui.selected(proof.data,'sales'));
      }
      const instance = await pool.ensure(identity);
      const switchTo = plugin === 'sales' || plugin === 'boss' ? plugin : hr ? 'hr' : null;
      proxyHttp(req, res, {
        instance, salesPage, host: '127.0.0.1', port: instance.port, forwardHost: host,
        cookieHeader: mergeAuthCookie(cookies, instance.authCookie),
        hrSession: hr && (pathname === '/hr-workbench' || pathname.startsWith('/hr-archive/api/')) ? session : undefined,
        responseCookies: switchTo && (pathname === '/' || pathname === '/hr-workbench' || pathname === '/boss-board')
          ? [officeCookie('office_workspace', switchTo, HR_COOKIE_AGE)] : undefined,
      });
    } catch (err) {
      if (isReadToolsPath(req.url.split('?',1)[0])) {
        if (!res.headersSent && !res.destroyed) return errorReply(res,503,'UPSTREAM_UNAVAILABLE','暂时无法处理查询');
        return;
      }
      if (err.code === 'HARNESS_POOL_BUSY' && !res.headersSent)
        return errorReply(res, 503, 'UPSTREAM_UNAVAILABLE', '原工作台繁忙，请稍后重试');
      logger.error('[office-gateway] request error:', err);
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '工作台启动中或暂时不可用，请稍后刷新', code: 'UPSTREAM_UNAVAILABLE' }));
      }
    }
  });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const path = publicPath(req.url);
      if (path && /^\/media(?:\/|$)/.test(path)) return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      if (!coreParsed || path === null || isDirectCorePath(path) ||
          /^\/(?:work-pulse|office-api|office-admin|office-login)(?:\/|$)/.test(path)) return socket.destroy();
      const url = new URL(req.url, 'https://localhost');
      const plugin = pluginForPath(path, url.searchParams);
      const target = desktop && salesDesktopPath(path, url.searchParams) ? 'sales' : rolloutTarget(url, plugin);
      if ((target && rollout === undefined) ||
          (plugin === 'sales' && (req.headers['x-sales-employee-id'] !== undefined || url.searchParams.get('standalone') === '1')))
        return socket.destroy();
      const cookies = req.headers.cookie;
      const checkSocket = async () => {
        if (!target) return resolveSession(cookies, plugin === 'sales');
        const pilot = await checkRollout(cookies, target);
        return pilot.selected ? null : pilot.data;
      };
      const requestProfile = session => {
        if (!session) return null;
        if (plugin && !session.pluginRoles[plugin]) return null;
        return profileForPath(session, plugin, cookies);
      };
      const session = await checkSocket();
      const identity = requestProfile(session);
      if (!identity) {
        socket.end(`HTTP/1.1 ${session ? '403 Forbidden' : '401 Unauthorized'}\r\nConnection: close\r\n\r\n`);
        return;
      }
      const instance = await pool.ensure(identity);
      const mergedCookie = mergeAuthCookie(req.headers.cookie, instance.authCookie);

      const upstream = net.connect(instance.port, '127.0.0.1', () => {
        const headerLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
        let cookieWritten = false;
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const name = req.rawHeaders[i];
          const val = req.rawHeaders[i + 1];
          if (name.toLowerCase() === hrIdentityHeader) continue;
          if (name.toLowerCase() === 'cookie') {
            headerLines.push(`Cookie: ${mergedCookie}`);
            cookieWritten = true;
          } else if (name.toLowerCase() === 'host') {
            headerLines.push(`Host: ${publicHost || val}`);
          } else {
            headerLines.push(`${name}: ${val}`);
          }
        }
        if (!cookieWritten && mergedCookie) headerLines.push(`Cookie: ${mergedCookie}`);
        upstream.write(headerLines.join('\r\n') + '\r\n\r\n');
        if (head?.length) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });

      // 长连接在离职、退出或改岗后也须断开，即使浏览器没有发起新的 HTTP 请求。
      let checking = false;
      const recheck = setInterval(async () => {
        if (checking) return;
        checking = true;
        try {
          if (JSON.stringify(requestProfile(await checkSocket())) !== JSON.stringify(identity)) socket.destroy();
        } catch { socket.destroy(); }
        finally { checking = false; }
      }, sessionCheckIntervalMs);
      recheck.unref();
      socket.once('close', () => { clearInterval(recheck); upstream.destroy(); });
      upstream.once('close', () => socket.destroy());
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    } catch {
      socket.destroy();
    }
  });

  server.requestTimeout = 600000;
  return server;
}

async function main() {
  const port = Number(process.env.DSH_OFFICE_PORT || 3083);
  const host = process.env.DSH_OFFICE_HOST || '127.0.0.1';
  const workPulseCoreUrl = process.env.WORK_PULSE_CORE_URL;
  const workPulseProxyToken = process.env.WORK_PULSE_PROXY_TOKEN;
  const coreUrl = process.env.DSH_SALES_CORE_URL || (!workPulseCoreUrl && 'http://127.0.0.1:3093');
  const coreProxyToken = process.env.DSH_SALES_CORE_PROXY_TOKEN || '';
  if (coreUrl && !coreProxyToken) throw new Error('DSH_SALES_CORE_PROXY_TOKEN is required');
  const officeOrigin = readOfficeOrigin(process.env.DSH_OFFICE_PUBLIC_ORIGIN || process.env.HR_WORKBENCH_PUBLIC_ORIGIN);
  const publicHost = officeOrigin?.host || process.env.DSH_OFFICE_PUBLIC_HOST || '';
  const usersRoot = process.env.DSH_OFFICE_USERS_ROOT || '/var/lib/dsh-sales/harness-users';
  const workspacesRoot = process.env.DSH_OFFICE_WORKSPACES_ROOT || '/var/lib/dsh-sales/workspaces';
  const idleMinutes = Number(process.env.DSH_OFFICE_IDLE_MINUTES || defaultIdleMinutes);
  const maxInstances = Number(process.env.DSH_OFFICE_MAX_INSTANCES || 12);

  if (coreUrl) {
    mkdirSync(usersRoot, { recursive: true, mode: 0o700 });
    mkdirSync(workspacesRoot, { recursive: true, mode: 0o700 });
  }

  const pool = coreUrl && createHarnessPool({
    usersRoot,
    workspacesRoot,
    coreUrl,
    publicHost,
    officePublicOrigin: officeOrigin?.origin,
    idleTimeoutMs: Math.max(5, idleMinutes) * 60 * 1000,
    maxInstances: Math.max(1, maxInstances),
  });

  const server = createOfficeGateway({
    standaloneBossBoard: process.env.DSH_OFFICE_STANDALONE_BOSS_BOARD === '1',
    fullBossDirect: process.env.DSH_OFFICE_FULL_BOSS_DIRECT === '1',
    fullBossRollout: readFullBossRollout(process.env),
    standaloneSales: process.env.DSH_OFFICE_STANDALONE_SALES === '1',
    standaloneRollout: readStandaloneRollout(process.env),
    coreUrl,
    coreProxyToken,
    workPulseCoreUrl,
    workPulseProxyToken,
    publicHost,
    officePublicOrigin: officeOrigin?.origin,
    pool,
  });

  const stop = () => {
    server.close(() => {
      pool?.shutdown?.();
      process.exit(0);
    });
    setTimeout(() => { pool?.shutdown?.(); process.exit(0); }, 5000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  server.listen(port, host, () => {
    console.log(`[office-gateway] listening on http://${host}:${port} (publicHost=${publicHost || 'auto'}, core=${coreUrl})`);
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(err => {
    console.error('[office-gateway] fatal:', err);
    process.exit(1);
  });
}
