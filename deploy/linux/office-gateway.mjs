/**
 * Feishu-authenticated multi-user gateway for cloud DeepSeek Harness (`office.ipcontenthub.com`).
 *
 * - Authenticates every request/WebSocket against `dsh-sales-core` (`/internal/office-session`)
 *   using the company Feishu login cookie (`sales_workbench`).
 * - Provisions and manages isolated per-employee Harness instances (`proxy` mode -> Core),
 *   each with its own `DSH_HOME`, workspace directory, unified `DEEPSEEK_API_KEY`, and
 *   role-scoped `cordis.patch.yml` (disabling shell/terminal/plugin-manager for non-admins).
 * - Automatically exchanges each child instance's one-time `?token=` for its internal
 *   `dsh-auth-*` cookie and injects it upstream without exposing it to the browser.
 */
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readlinkSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');

const SAFE_PERSON_ID = /^[A-Za-z0-9_-]{3,80}$/;
const FEISHU_AUTH_PATHS = new Set([
  '/sales/team-api/feishu-start',
  '/sales/team-api/feishu-poll',
  '/sales/team-api/logout',
]);

export function sanitizeNextPath(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return '/';
  if (raw.startsWith('/office-login')) return '/';
  return raw;
}

export function mergeAuthCookie(rawCookie, internalAuthCookie) {
  const parts = String(rawCookie || '')
    .split(';')
    .map(part => part.trim())
    .filter(part => part && !/^dsh-auth-[^=]+=/.test(part));
  if (internalAuthCookie) parts.push(internalAuthCookie);
  return parts.join('; ');
}

export function stripUpstreamAuthCookies(setCookieHeader) {
  if (!setCookieHeader) return undefined;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  const kept = list.filter(item => !/^dsh-auth-[^=]+=/.test(String(item).trim()));
  return kept.length ? kept : undefined;
}

export function buildUserCordisPatch({ isAdmin = false, hasDeepSeekKey = false, defaultModel = 'deepseek-chat' } = {}) {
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
    lines.push(
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      '      deepseek:',
      "        apiKeyEnv: 'DEEPSEEK_API_KEY'",
      '- id: agent-default-model',
      '  config:',
      '    provider: deepseek',
      `    model: ${JSON.stringify(defaultModel)}`,
    );
  }

  if (!isAdmin) {
    const disabledForEmployees = [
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
    for (const id of disabledForEmployees) {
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

export function prepareUserProfile({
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

  const patchContent = buildUserCordisPatch({
    isAdmin,
    hasDeepSeekKey: Boolean(env.DEEPSEEK_API_KEY && env.DEEPSEEK_API_KEY.trim()),
    defaultModel: env.DSH_OFFICE_DEFAULT_MODEL || 'deepseek-chat',
  });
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
  if (existsSync(prepareScript)) {
    execFileSync(nodePath, [prepareScript, profile], {
      env: { ...env, DSH_HOME: dshHome },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  return { dshHome, profile, workspace };
}

export function renderLoginPage(nextPath = '/') {
  const safeNext = sanitizeNextPath(nextPath);
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>飞书登录 · DeepSeek Harness</title>
  <style>
    :root { color-scheme: light; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #f5f7fb; color: #1f2329; }
    .card { width: 380px; max-width: calc(100vw - 32px); background: #fff; border-radius: 16px; box-shadow: 0 12px 36px rgba(15,23,42,.08); padding: 32px 28px; text-align: center; }
    .badge { display: inline-block; font-size: 12px; font-weight: 600; letter-spacing: .06em; color: #3370ff; background: #eef4ff; padding: 4px 10px; border-radius: 999px; margin-bottom: 14px; }
    h1 { margin: 0 0 8px; font-size: 22px; }
    p { margin: 0 0 20px; font-size: 14px; color: #646a73; line-height: 1.6; }
    #scan { min-height: 270px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }
    #scan img { border-radius: 12px; border: 1px solid #e5e6eb; }
    a.link { color: #3370ff; font-size: 13px; text-decoration: none; }
    a.link:hover { text-decoration: underline; }
    button { border: 0; border-radius: 10px; padding: 10px 18px; font-size: 14px; font-weight: 500; background: #3370ff; color: #fff; cursor: pointer; }
    button:hover { background: #245bdb; }
    .err { color: #d93025; font-size: 13px; }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge">DEEPSEEK HARNESS · 飞书</div>
    <h1>公司飞书扫码登录</h1>
    <p>登录后直接进入你的专属工作台，无需输入令牌或 DeepSeek 账号。</p>
    <div id="scan"><p>正在生成飞书登录二维码…</p></div>
  </main>
  <script>
    const NEXT = ${JSON.stringify(safeNext)};
    const scan = document.getElementById('scan');
    let timer = null;
    async function post(path) {
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        credentials: 'same-origin',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ('请求失败 (' + res.status + ')'));
      return data;
    }
    function showError(msg) {
      scan.innerHTML = '';
      const p = document.createElement('p');
      p.className = 'err';
      p.textContent = msg;
      const btn = document.createElement('button');
      btn.textContent = '重新获取二维码';
      btn.onclick = start;
      scan.append(p, btn);
    }
    async function handle(result) {
      clearTimeout(timer);
      if (result.person) {
        scan.innerHTML = '<p>登录成功，正在为你准备专属工作台…</p>';
        window.location.replace(NEXT);
        return;
      }
      if (result.qr) {
        scan.innerHTML = '';
        const img = document.createElement('img');
        img.width = 236; img.height = 236; img.alt = '飞书登录二维码'; img.src = result.qr;
        const tip = document.createElement('p');
        tip.textContent = '用手机飞书扫一扫并确认登录';
        scan.append(img, tip);
        if (result.url) {
          const a = document.createElement('a');
          a.className = 'link'; a.href = result.url; a.target = '_blank'; a.rel = 'noreferrer';
          a.textContent = '或在浏览器中打开飞书授权页';
          scan.append(a);
        }
      } else if (result.url) {
        scan.innerHTML = '';
        const a = document.createElement('a');
        a.className = 'link'; a.href = result.url; a.target = '_blank'; a.rel = 'noreferrer';
        a.textContent = '打开飞书授权页';
        scan.append(a);
      }
      timer = setTimeout(async () => {
        try { await handle(await post('/sales/team-api/feishu-poll')); }
        catch (err) { showError(err.message || '登录状态查询失败'); }
      }, (result.interval || 5) * 1000);
    }
    async function start() {
      clearTimeout(timer);
      scan.innerHTML = '<p>正在生成飞书登录二维码…</p>';
      try { await handle(await post('/sales/team-api/feishu-start')); }
      catch (err) { showError(err.message || '无法发起飞书登录'); }
    }
    start();
  </script>
</body>
</html>`;
}

export function createHarnessPool({
  usersRoot,
  workspacesRoot,
  coreUrl,
  publicHost,
  repoRoot = REPO_ROOT,
  nodePath = process.execPath,
  env = process.env,
  idleTimeoutMs = 45 * 60 * 1000,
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
    const { dshHome, workspace } = prepareProfileImpl({
      personId, isAdmin, usersRoot, workspacesRoot, repoRoot, nodePath, env,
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
      ...env,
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
    if (starting.has(personId)) return starting.get(personId);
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
  publicHost,
  pool,
  fetchImpl = fetch,
  logger = console,
}) {
  const coreParsed = new URL(coreUrl);

  async function verifySession(rawCookie) {
    if (!rawCookie || !rawCookie.includes('sales_workbench=')) return null;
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
      return data?.personId ? data : null;
    } catch (err) {
      logger.warn('[office-gateway] session check failed:', err.message);
      return null;
    }
  }

  function proxyHttp(req, res, { host, port, cookieHeader, forwardHost, stripAuth = true }) {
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
    }, upRes => {
      const outHeaders = { ...upRes.headers };
      if (stripAuth && outHeaders['set-cookie']) {
        const cleaned = stripUpstreamAuthCookies(outHeaders['set-cookie']);
        if (cleaned) outHeaders['set-cookie'] = cleaned;
        else delete outHeaders['set-cookie'];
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

  const server = http.createServer(async (req, res) => {
    try {
      const parsed = new URL(req.url || '/', `https://${publicHost || req.headers.host || 'localhost'}`);
      const pathname = parsed.pathname;

      if (pathname === '/office-healthz' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ ok: true, ...pool.stats() }));
        return;
      }

      if (pathname === '/office-login' && req.method === 'GET') {
        const session = await verifySession(req.headers.cookie);
        if (session) {
          res.writeHead(302, { location: sanitizeNextPath(parsed.searchParams.get('next')) });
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

      const session = await verifySession(req.headers.cookie);
      if (!session) {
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
      const session = await verifySession(req.headers.cookie);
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
  const coreUrl = process.env.DSH_SALES_CORE_URL || 'http://127.0.0.1:3093';
  const coreProxyToken = process.env.DSH_SALES_CORE_PROXY_TOKEN || '';
  if (!coreProxyToken) throw new Error('DSH_SALES_CORE_PROXY_TOKEN is required');
  const publicOrigin = process.env.DSH_OFFICE_PUBLIC_ORIGIN || process.env.HR_WORKBENCH_PUBLIC_ORIGIN || '';
  const publicHost = publicOrigin ? new URL(publicOrigin).host : (process.env.DSH_OFFICE_PUBLIC_HOST || '');
  const usersRoot = process.env.DSH_OFFICE_USERS_ROOT || '/var/lib/dsh-sales/harness-users';
  const workspacesRoot = process.env.DSH_OFFICE_WORKSPACES_ROOT || '/var/lib/dsh-sales/workspaces';
  const idleMinutes = Number(process.env.DSH_OFFICE_IDLE_MINUTES || 45);
  const maxInstances = Number(process.env.DSH_OFFICE_MAX_INSTANCES || 12);

  mkdirSync(usersRoot, { recursive: true, mode: 0o700 });
  mkdirSync(workspacesRoot, { recursive: true, mode: 0o700 });

  const pool = createHarnessPool({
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
    publicHost,
    pool,
  });

  const stop = () => {
    server.close(() => {
      pool.shutdown();
      process.exit(0);
    });
    setTimeout(() => { pool.shutdown(); process.exit(0); }, 5000).unref();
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
