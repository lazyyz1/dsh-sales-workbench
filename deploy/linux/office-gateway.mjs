/**
 * Feishu-authenticated multi-user gateway for cloud DeepSeek Harness (`office.ipcontenthub.com`).
 *
 * - Resolves sales sessions through Core and HR identities through signed office cookies.
 *   Only the HR Feishu authentication routes are available on the shared login instance.
 * - Provisions and manages isolated per-employee Harness instances (`proxy` mode -> Core),
 *   each with its own `DSH_HOME`, workspace directory, unified `DEEPSEEK_API_KEY`, and
 *   role-scoped `cordis.patch.yml` (disabling shell/terminal/plugin-manager for non-admins).
 * - Automatically exchanges each child instance's one-time `?token=` for its internal
 *   `dsh-auth-*` cookie and injects it upstream without exposing it to the browser.
 */
import http from 'node:http';
import net from 'node:net';
import { createHash, createHmac, hkdfSync, randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { employeeStandardPresetPatch, preparePersonalWorkspace } from './personal-workspace.mjs';
import { profileIsCurrent } from './prepare-profile.mjs';
import { createWorkPulseRoutes, publicPath } from './work-pulse-routes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');
const execFileAsync = promisify(execFile);
const defaultIdleMinutes = 4 * 60;

const SAFE_PERSON_ID = /^[A-Za-z0-9_-]{3,80}$/;
const FEISHU_AUTH_PATHS = new Set([
  '/sales/team-api/feishu-start',
  '/sales/team-api/feishu-poll',
  '/sales/team-api/logout',
]);

const HR_AUTH = '/hr-archive/api/workbench/auth/feishu';
const HR_AUTH_ROUTES = new Set([
  `GET ${HR_AUTH}/login`,
  ...['start', 'poll', 'logout', 'activity'].map(action => `POST ${HR_AUTH}/${action}`),
]);
const HR_COOKIE_AGE = 12 * 60 * 60;
const officeCookie = (value, age) => `office_hr=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
const lobbyTemplate = readFileSync(join(HERE, 'office-lobby.html'), 'utf8');

function hrPersonId(id) {
  // Reject lossy normalization so two HR accounts can never share a workspace.
  return typeof id === 'string' && id && SAFE_PERSON_ID.test('hr-' + id) ? 'hr-' + id : null;
}

export function sanitizeNextPath(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || /[\x00-\x1f\x7f]/.test(raw)) return '/';
  if (raw.startsWith('/office-login')) return '/';
  return raw;
}

export function mergeAuthCookie(rawCookie, internalAuthCookie) {
  const parts = String(rawCookie || '')
    .split(';')
    .map(part => part.trim())
    .filter(part => part && !/^(?:office_hr|dsh-auth-[^=]+)=/.test(part));
  if (internalAuthCookie) parts.push(internalAuthCookie);
  return parts.join('; ');
}

export function stripUpstreamAuthCookies(setCookieHeader) {
  if (!setCookieHeader) return undefined;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  const kept = list.filter(item => !/^(?:office_hr|dsh-auth-[^=]+)=/.test(String(item).trim()));
  return kept.length ? kept : undefined;
}

export function buildUserCordisPatch({ lobby = false, isAdmin = false, hasDeepSeekKey = false, defaultModel = 'deepseek-flash' } = {}) {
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

  if (hasDeepSeekKey && !lobby) {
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

  if (!isAdmin || lobby) {
    const disabledPlugins = [
      'tool-bash',
      'tool-pwsh',
      'bash-sandbox',
      'pwsh-sandbox',
      'tool-jobs',
      'tool-plugin-manager',
      'plugin-manager',
      'config-editor',
      ...(hasDeepSeekKey || lobby ? ['deepseek-account'] : []),
      ...(lobby ? [
        'sales-inbox', 'boss-board',
        'llm', 'llm-pi-ai', 'llm-deepseek', 'llm-deepseek-account', 'llm-deepseek-api-key',
        'agent', 'agent-default-model', 'agent-loop', 'agent-instructions', 'agent-preset',
        'agent-preset-registry', 'agent-tool-presentation', 'subagent', 'tool-subagent',
        'tool-subagent-control', 'subagent-fork-in-process', 'subagent-spawn-in-process',
        'experimental-agent-team', 'experimental-tool-agent-team', 'experimental-agent-team-profile',
        'commands', 'native-command', 'ui-commands', 'ui-chat', 'ui-agent-preset', 'ui-subagent',
        'ui-settings-agent-loop', 'ui-settings-subagent', 'experimental-ui-agent-team',
      ] : []),
    ];
    for (const id of disabledPlugins) {
      lines.push(`- id: ${id}`, '  disabled: true');
    }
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

  const lobby = personId === 'lobby';
  const runtimePackage = join(repoRoot, 'runtime/package.json');
  let patchContent = buildUserCordisPatch({
    isAdmin,
    lobby,
    hasDeepSeekKey: Boolean(env.DEEPSEEK_API_KEY && env.DEEPSEEK_API_KEY.trim()),
    defaultModel: env.DSH_OFFICE_DEFAULT_MODEL || undefined,
  });
  if (!lobby) {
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
    const stamp = JSON.stringify({ isAdmin: Boolean(isAdmin), repoRoot: resolve(repoRoot),
      patchHash: createHash('sha256').update(patchContent).digest('hex'), prepareScriptStat, harnessPkgStat });
    const stampFile = join(profile, '.profile-stamp');
    const current = existsSync(join(profile, 'package.json')) && existsSync(stampFile) &&
      readFileSync(stampFile, 'utf8') === stamp && (!harnessPkgStat || profileIsCurrent(profile, linuxDir, env));
    if (!current) {
      await execFileAsync(nodePath, [prepareScript, profile], { env: { ...env, DSH_HOME: dshHome } });
      const staged = stampFile + '.' + randomUUID();
      writeFileSync(staged, stamp, { mode: 0o600, flag: 'wx' });
      renameSync(staged, stampFile);
    }
  }

  return { dshHome, profile, workspace };
}

export function renderLoginPage(nextPath = '/') {
  return lobbyTemplate.replace('__OFFICE_NEXT__', () => encodeURIComponent(sanitizeNextPath(nextPath)));
}

export function createHarnessPool({
  usersRoot,
  workspacesRoot,
  coreUrl,
  publicHost,
  repoRoot = REPO_ROOT,
  nodePath = process.execPath,
  env = process.env,
  idleTimeoutMs = defaultIdleMinutes * 60 * 1000,
  maxInstances = 12,
  startupTimeoutMs = 90 * 1000,
  spawnImpl = spawn,
  fetchImpl = fetch,
  prepareProfileImpl = prepareUserProfile,
  logger = console,
  now = Date.now,
}) {
  const instances = new Map();
  const starting = new Map();

  function exchangeTokenForCookie(port, token) {
    return new Promise((resolveCookie, rejectCookie) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port,
        method: 'GET',
        path: `/?token=${encodeURIComponent(token)}`,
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
    while (instances.size >= maxInstances) {
      let oldestId = null;
      let oldestAt = Infinity;
      for (const [id, entry] of instances) {
        if (entry.lastUsedAt < oldestAt) { oldestAt = entry.lastUsedAt; oldestId = id; }
      }
      if (!oldestId) break;
      stopInstance(oldestId, 'lru-evict');
    }
  }

  async function startInstance({ personId, isAdmin }) {
    evictIfNeeded();
    const instanceEnv = { ...env };
    delete instanceEnv.DSH_OFFICE_COOKIE_SECRET;
    for (const key of ['WORK_PULSE_PROXY_TOKEN', 'WORK_PULSE_SALES_BRIDGE_TOKEN', 'DSH_SALES_WORK_PULSE_BRIDGE_TOKEN',
      'WORK_PULSE_INTERNAL_TOKEN', 'DSH_BOSS_BOARD_WORK_PULSE_PRIVATE_KEY']) delete instanceEnv[key];
    if (personId === 'lobby') {
      delete instanceEnv.DSH_SALES_CORE_PROXY_TOKEN;
      for (const key of Object.keys(instanceEnv)) {
        if (/_API_KEY$/i.test(key)) delete instanceEnv[key];
      }
    }
    const { dshHome, workspace } = await prepareProfileImpl({
      personId, isAdmin, usersRoot, workspacesRoot, repoRoot, nodePath, env: instanceEnv,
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
      DSH_HOME: dshHome,
      DSH_SALES_CORE_URL: coreUrl,
      DSH_SALES_PREPARE_HOST: '0',
    };

    logger.log(`[office-gateway] spawning harness for ${personId} (admin=${isAdmin})`);
    const child = spawnImpl(nodePath, args, {
      cwd: workspace,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const { port, token } = await new Promise((resolveReady, rejectReady) => {
      let buffer = '';
      let settled = false;
      const finish = (fn, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(val);
      };
      const timer = setTimeout(() => {
        try { child.kill('SIGTERM'); } catch {}
        finish(rejectReady, new Error(`Harness startup timed out for ${personId}`));
      }, startupTimeoutMs);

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
      child.once('error', err => finish(rejectReady, err));
      child.once('exit', (code, signal) => {
        finish(rejectReady, new Error(`Harness exited before ready (code=${code}, signal=${signal}): ${buffer.slice(-400)}`));
      });
    });

    const authCookie = await exchangeTokenForCookie(port, token);
    const entry = { personId, isAdmin, port, authCookie, child, lastUsedAt: now(), startedAt: now() };
    instances.set(personId, entry);
    child.once('exit', () => {
      if (instances.get(personId) === entry) instances.delete(personId);
    });
    logger.log(`[office-gateway] harness ready for ${personId} on 127.0.0.1:${port}`);
    return entry;
  }

  async function ensure({ personId, isAdmin }) {
    const existing = instances.get(personId);
    if (existing && existing.isAdmin === isAdmin && existing.child.exitCode === null) {
      existing.lastUsedAt = now();
      return existing;
    }
    if (existing) stopInstance(personId, existing.isAdmin !== isAdmin ? 'role-changed' : 'exited');
    if (starting.has(personId)) {
      const pending = await starting.get(personId);
      return pending.isAdmin === isAdmin ? pending : ensure({ personId, isAdmin });
    }
    const promise = startInstance({ personId, isAdmin }).finally(() => starting.delete(personId));
    starting.set(personId, promise);
    return promise;
  }

  function reapIdle() {
    const cutoff = now() - idleTimeoutMs;
    for (const [id, entry] of instances) {
      if (entry.lastUsedAt < cutoff) stopInstance(id, 'idle');
    }
  }

  const reaper = setInterval(reapIdle, 60_000);
  reaper.unref?.();

  function shutdown() {
    clearInterval(reaper);
    for (const id of [...instances.keys()]) stopInstance(id, 'shutdown');
  }

  return {
    ensure,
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
  coreUrl,
  coreProxyToken,
  workPulseCoreUrl,
  workPulseProxyToken,
  cookieSecret = process.env.DSH_OFFICE_COOKIE_SECRET,
  publicHost,
  pool,
  fetchImpl = fetch,
  logger = console,
}) {
  const coreParsed = coreUrl && new URL(coreUrl);
  if (!coreParsed && !workPulseCoreUrl) throw new Error('请配置办公入口的核心服务');
  if (coreParsed && !cookieSecret && !coreProxyToken) throw new Error('请配置办公入口的签名密钥');
  const key = cookieSecret || (coreProxyToken && hkdfSync('sha256', coreProxyToken, 'dsh-office', 'office_hr:v1', 32));
  const sign = payload => createHmac('sha256', key).update(payload).digest('base64url');

  const sessionChecks = new Map();
  function verifySession(rawCookie) {
    if (!rawCookie || !rawCookie.includes('sales_workbench=')) return null;
    if (!sessionChecks.has(rawCookie)) {
      sessionChecks.set(rawCookie, checkCoreSession(rawCookie).finally(() => sessionChecks.delete(rawCookie)));
    }
    return sessionChecks.get(rawCookie);
  }

  async function checkCoreSession(rawCookie) {
    try {
      const res = await fetchImpl(`${coreUrl.replace(/\/$/, '')}/internal/office-session`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${coreProxyToken}`,
          cookie: rawCookie,
        },
      });
      if (!res.ok) return null;
      const data = await res.json();
      // Core generates P- employee IDs. Reserve the shared and HR namespaces.
      return typeof data?.personId === 'string' && SAFE_PERSON_ID.test(data.personId) &&
        data.personId !== 'lobby' && !data.personId.startsWith('hr-') ? data : null;
    } catch (err) {
      logger.warn('[office-gateway] session check failed:', err.message);
      return null;
    }
  }

  async function resolveSession(rawCookie) {
    const sales = await verifySession(rawCookie);
    if (sales) return sales;
    const cookies = String(rawCookie || '').split(';').map(c => c.trim()).filter(c => c.startsWith('office_hr='));
    if (cookies.length !== 1) return null;
    const match = /^office_hr=([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(cookies[0]);
    if (!match || !timingSafeEqual(Buffer.from(sign(match[1])), Buffer.from(match[2]))) return null;
    try {
      const { id, exp } = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8'));
      const personId = hrPersonId(id);
      return personId && Number.isSafeInteger(exp) && exp > Date.now() / 1000 ? { personId, isAdmin: false } : null;
    } catch {
      return null;
    }
  }

  async function confirmHrLogin(instance, headers, host) {
    const sessionCookie = headers['set-cookie']?.find(c => /^hr_harness_session=[^;]+(?:;|$)/.test(c));
    if (!sessionCookie) return;
    const verified = await fetchImpl(`http://127.0.0.1:${instance.port}/hr-archive/api/workbench/session`, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { host, cookie: mergeAuthCookie(sessionCookie.split(';')[0], instance.authCookie) },
    });
    if (!verified.ok) throw new Error('人事会话核验失败');
    const { actor } = await verified.json();
    const id = actor?.id ?? actor?.open_id;
    if (!hrPersonId(id)) throw new Error('人事账号无效');
    const payload = Buffer.from(JSON.stringify({
      id, exp: Math.floor(Date.now() / 1000) + HR_COOKIE_AGE,
    })).toString('base64url');
    headers['set-cookie'].push(officeCookie(`${payload}.${sign(payload)}`, HR_COOKIE_AGE));
  }

  function proxyHttp(req, res, { host, port, cookieHeader, forwardHost, stripAuth = true, confirmLogin }) {
    const headers = { ...req.headers };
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
      if (confirmLogin && upRes.statusCode === 200) {
        try {
          await confirmHrLogin(confirmLogin, outHeaders, forwardHost);
        } catch {
          upRes.resume();
          res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
            'set-cookie': outHeaders['set-cookie'] || [] });
          res.end(JSON.stringify({ error: '无法确认人事账号，请重新扫码' }));
          return;
        }
      }
      res.writeHead(upRes.statusCode || 502, outHeaders);
      upRes.pipe(res);
    });

    upstream.on('error', err => {
      logger.warn('[office-gateway] proxy error:', err.message);
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '后端工作台暂时不可用，请刷新重试' }));
      } else {
        res.destroy();
      }
    });
    req.pipe(upstream);
  }

  const pulseRoute = createWorkPulseRoutes({ workPulseCoreUrl, workPulseProxyToken, coreUrl, publicHost, resolveSession, fetchImpl });
  const server = http.createServer(async (req, res) => {
    try {
      const path = publicPath(req.url);
      if (path === null) { res.writeHead(404); res.end(); return; }
      if (await pulseRoute(req, res, path)) return;
      if (!coreParsed) {
        if (['/', '/office-login'].includes(path) && req.method === 'GET') {
          res.writeHead(302, { location: '/work-pulse/auth/start', 'cache-control': 'no-store' });
        } else res.writeHead(404);
        res.end();
        return;
      }
      const parsed = new URL(req.url || '/', `https://${publicHost || req.headers.host || 'localhost'}`);
      const pathname = parsed.pathname;

      if (pathname === '/office-logout' && req.method === 'GET') {
        res.writeHead(302, { location: '/office-login', 'set-cookie': officeCookie('', 0), 'cache-control': 'no-store' });
        res.end();
        return;
      }

      if (pathname === '/office-login' && req.method === 'GET') {
        const session = await resolveSession(req.headers.cookie);
        if (session) {
          res.writeHead(302, { location: sanitizeNextPath(parsed.searchParams.get('next')), 'cache-control': 'no-store' });
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(renderLoginPage(parsed.searchParams.get('next') || '/'));
        return;
      }

      // Pass Feishu QR login endpoints directly to Core so users can sign in before a Harness instance exists.
      if (FEISHU_AUTH_PATHS.has(pathname) && req.method === 'POST') {
        proxyHttp(req, res, {
          host: coreParsed.hostname,
          port: Number(coreParsed.port) || 3093,
          forwardHost: publicHost || req.headers.host,
          stripAuth: false,
        });
        return;
      }

      const session = await resolveSession(req.headers.cookie);
      if (!session) {
        if (HR_AUTH_ROUTES.has(`${req.method} ${req.url.split('?')[0]}`)) {
          const lobby = await pool.ensure({ personId: 'lobby', isAdmin: false });
          const hrCookies = String(req.headers.cookie || '').split(';').map(c => c.trim())
            .filter(c => /^(hr_feishu_scan|hr_harness_session)=/.test(c)).join('; ');
          proxyHttp(req, res, {
            host: '127.0.0.1', port: lobby.port, forwardHost: publicHost || req.headers.host,
            cookieHeader: mergeAuthCookie(hrCookies, lobby.authCookie),
            confirmLogin: pathname === HR_AUTH + '/poll' ? lobby : undefined,
          });
          return;
        }
        const wantsHtml = req.method === 'GET' && String(req.headers.accept || '').includes('text/html');
        if (wantsHtml) {
          const next = sanitizeNextPath(req.url || '/');
          res.writeHead(302, { location: `/office-login?next=${encodeURIComponent(next)}`, 'cache-control': 'no-store' });
          res.end();
        } else {
          res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end(JSON.stringify({ error: '请用公司的飞书账号扫码登录', code: 'LOGIN_REQUIRED' }));
        }
        return;
      }

      if (pathname === '/office-healthz' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ ok: true, ...pool.stats() }));
        return;
      }
      const instance = await pool.ensure({ personId: session.personId, isAdmin: Boolean(session.isAdmin) });
      const mergedCookie = mergeAuthCookie(req.headers.cookie, instance.authCookie);
      proxyHttp(req, res, {
        host: '127.0.0.1',
        port: instance.port,
        cookieHeader: mergedCookie,
        forwardHost: publicHost || req.headers.host,
        stripAuth: true,
      });
    } catch (err) {
      logger.error('[office-gateway] request error:', err);
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '工作台启动中或暂时不可用，请稍后刷新' }));
      }
    }
  });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const path = publicPath(req.url);
      if (!coreParsed || path === null || /^\/work-pulse\/(?:api|auth)(?:\/|$)/.test(path)) return socket.destroy();
      const session = await resolveSession(req.headers.cookie);
      if (!session) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      const instance = await pool.ensure({ personId: session.personId, isAdmin: Boolean(session.isAdmin) });
      const mergedCookie = mergeAuthCookie(req.headers.cookie, instance.authCookie);

      const upstream = net.connect(instance.port, '127.0.0.1', () => {
        const headerLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
        let cookieWritten = false;
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const name = req.rawHeaders[i];
          const val = req.rawHeaders[i + 1];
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

      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    } catch {
      socket.destroy();
    }
  });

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
  const publicOrigin = process.env.DSH_OFFICE_PUBLIC_ORIGIN || process.env.HR_WORKBENCH_PUBLIC_ORIGIN || '';
  const publicHost = publicOrigin ? new URL(publicOrigin).host : (process.env.DSH_OFFICE_PUBLIC_HOST || '');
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
    idleTimeoutMs: Math.max(5, idleMinutes) * 60 * 1000,
    maxInstances: Math.max(1, maxInstances),
  });

  const server = createOfficeGateway({
    coreUrl,
    coreProxyToken,
    workPulseCoreUrl,
    workPulseProxyToken,
    publicHost,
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
