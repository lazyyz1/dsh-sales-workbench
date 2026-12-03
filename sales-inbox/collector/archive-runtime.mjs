import { execFile, spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { basename, isAbsolute, join } from 'node:path';

const execFileAsync = promisify(execFile);
const rejectedStatus = new Set([401, 403]);
const archiveStopped = () => Object.assign(new Error('本轮归档读取已停止'), { code: 'ARCHIVE_STOPPED' });

export function archiveFailureCode(status, detail = '') {
  if (rejectedStatus.has(status) || /权限拒绝|访问被拒绝|access denied|unauthorized|forbidden/i.test(detail)) return 'ARCHIVE_REJECTED';
  if (status === 404 || /不兼容|unsupported version|incompatible|decrypt(?:ion)? (?:failed|error)/i.test(detail)) return 'INCOMPATIBLE';
  return 'ARCHIVE_REQUEST_FAILED';
}

async function startupFailure(archiveHome, message, code = 'ARCHIVE_START_FAILED') {
  const today = new Date();
  const date = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  const events = [];
  let file;
  try {
    file = await open(join(archiveHome, 'serverData', 'logs', 'server', date + '.log'));
    for await (const line of file.readLines()) {
      if (!line.trim()) continue;
      const event = line.split('\t', 2)[1];
      events.push(/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(event || '') ? event.slice(0, 60) : '');
      if (events.length > 3) events.shift();
    }
  } catch { /* A blocked or newly installed component may have no readable log. */ }
  finally { await file?.close().catch(() => {}); }
  const names = events.filter(Boolean).join('、');
  const detail = (message + '。' + (names ? '启动日志：' + names : '无启动日志')).slice(0, 240);
  return Object.assign(new Error(detail), { code, detail });
}

function sanitizeOutput(text, max = 140) {
  return String(text || '')
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/Bearer\s+\S+/gi, 'Bearer ***')
    .trim()
    .slice(-max);
}

const loopbackBlockedCodes = new Set(['ETIMEDOUT', 'TimeoutError', 'AbortError', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'EACCES', 'EPERM']);

export function createArchiveRuntime({ archiveAddress, hideScript, cleanupScript, isolated, archiveExecutable,
  startupTimeoutMs = 90000, spawnArchive = spawn, fetchImpl = fetch, execFileImpl = execFileAsync }) {
  const ARCHIVE_BASE = 'http://' + archiveAddress;
  const address = new URL(ARCHIVE_BASE);
  const sleep = ms => wait(ms);
  let owned;
  let currentRead;
  let stopping;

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
    const response = await fetchImpl(ARCHIVE_BASE + path, init);
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw Object.assign(
        new Error(`WeComArchive ${path} 返回 ${response.status}${detail ? '：' + detail.slice(0, 120) : ''}`),
        { code: archiveFailureCode(response.status, detail), status: response.status },
      );
    }
    return response.json();
  }

  async function probeServer(signal) {
    try {
      const timeout = AbortSignal.timeout(2000);
      const response = await fetchImpl(`${ARCHIVE_BASE}/api/v1/health`, { redirect: 'manual', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      return { ok: response.ok, status: response.status, errorCode: response.ok ? '' : `HTTP ${response.status}` };
    } catch (error) {
      const code = error?.cause?.code || (typeof error?.code === 'string' && error.code) || error?.name || 'FETCH_FAILED';
      return { ok: false, status: 0, errorCode: String(code) };
    }
  }

  async function isServerUp(signal) {
    return (await probeServer(signal)).ok;
  }

  function portInUse() {
    return new Promise(resolve => {
      const socket = createConnection({ host: address.hostname, port: Number(address.port || '80') });
      const done = open => { socket.destroy(); resolve(open); };
      socket.once('connect', () => done(true));
      socket.once('error', () => done(false));
      socket.setTimeout(1000, () => done(false));
    });
  }

  async function verifyListener(child) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return false;
    if (process.platform !== 'win32') return true;
    const { stdout } = await execFileImpl(join(process.env.SystemRoot, 'System32', 'netstat.exe'), ['-ano', '-p', 'TCP'], { timeout: 3000, windowsHide: true });
    return stdout.split(/\r?\n/).some(line => {
      const [protocol, local, remote, , pid] = line.trim().split(/\s+/);
      return protocol === 'TCP' && local === archiveAddress && remote === '0.0.0.0:0' && Number(pid) === child.pid;
    });
  }

  const portOccupied = () => Object.assign(new Error('归档端口已被其他进程占用'), { code: 'ARCHIVE_PORT_IN_USE' });
  const loopbackBlocked = (home, code) => startupFailure(home,
    `采集组件已监听 ${archiveAddress}，但本机连接超时或被拦截（${code}），请联系管理员检查 McAfee / 杀毒软件 / 防火墙的本地回环策略`,
    'ARCHIVE_LOOPBACK_BLOCKED');

  async function releaseOrphan(signal) {
    if (process.platform !== 'win32' || !isolated || address.hostname !== '127.0.0.1' ||
        !cleanupScript || !isAbsolute(archiveExecutable) || basename(archiveExecutable).toLowerCase() !== 'wecomarchive.exe') return false;
    try {
      const { stdout } = await execFileImpl(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-File', cleanupScript, '-ArchivePath', archiveExecutable, '-Port', address.port],
        { timeout: 10_000, windowsHide: true, signal });
      return stdout.trim() === 'released';
    } catch { return false; }
  }

  // 员工插件使用单独的回环地址和数据目录，避免连到电脑上原来运行的采集器。
  // windowsHide 只压得住控制台，Tauri 的窗口得再调一次 ShowWindow(SW_HIDE) 收掉
  async function launchArchive(archiveHome) {
    const exe = archiveExecutable || join(archiveHome, 'WeComArchive.exe');
    const env = isolated ? {
      ...process.env,
      WECOM_ARCHIVE_SERVER_LISTEN: archiveAddress,
      WECOM_ARCHIVE_SERVER_DATA: join(archiveHome, 'serverData'),
      WECOM_ARCHIVE_SERVER_ALLOW_REMOTE: 'false',
      WEBVIEW2_USER_DATA_FOLDER: join(archiveHome, 'webview2'),
    } : process.env;
    let child;
    let stderrTail = '';
    try {
      child = spawnArchive(exe, [], { cwd: archiveHome, env, detached: !archiveExecutable, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      if (child.stderr && typeof child.stderr.on === 'function') {
        child.stderr.on('data', chunk => {
          stderrTail = (stderrTail + String(chunk)).slice(-1024);
        });
        child.stderr.on('error', () => {});
        if (!archiveExecutable && typeof child.stderr.unref === 'function') child.stderr.unref();
      }
      await new Promise((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
    } catch (error) {
      const code = /^[A-Z][A-Z0-9_]*$/.test(error.code || '') ? error.code : 'UNKNOWN';
      throw await startupFailure(archiveHome, code === 'ENOENT' ? '找不到采集组件或启动目录（ENOENT）'
        : `Windows 或安全软件阻止了采集组件启动（${code}）`);
    }
    if (archiveExecutable) owned = child;
    child.unref();
    hideArchiveWindow(child.pid);
    return { child, readStderr: () => sanitizeOutput(stderrTail) };
  }

  function hideArchiveWindow(pid) {
    // 内联 -Command 里的 Add-Type 会被引号转义打坏，改成跑独立脚本文件
    const scriptPath = hideScript;
    if (!scriptPath || !existsSync(scriptPath)) return;
    try {
      const helper = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath, '-ArchiveProcessId', String(pid)],
        // 注意：这里不能加 detached，detached 的子进程里 Add-Type + ShowWindow 会静默失效
        { stdio: 'ignore', windowsHide: true },
      );
      helper.once('error', error => console.warn('无法隐藏采集组件窗口', error.code || error.name));
    } catch (error) { console.warn('无法隐藏采集组件窗口', error.code || error.name); }
  }

  async function ensureServer(archiveHome, signal) {
    signal?.throwIfAborted();
    const initialProbe = await probeServer(signal);
    if (initialProbe.ok) {
      if (archiveExecutable && !await verifyListener(owned)) throw portOccupied();
      return { started: false };
    }
    const deadline = AbortSignal.timeout(startupTimeoutMs);
    for (let attempt = 1; ; attempt++) {
      const existing = attempt === 1 && owned && await verifyListener(owned).catch(() => false) ? owned : null;
      if (archiveExecutable && !existing && await portInUse()) {
        // Any HTTP response, including an auth error, is evidence of a live server.
        if (attempt !== 1 || initialProbe.status || (await probeServer(signal)).status ||
            !await releaseOrphan(signal) || await portInUse()) throw portOccupied();
      }
      signal?.throwIfAborted();
      const { child, readStderr } = existing ? { child: existing, readStderr: () => '' } : await launchArchive(archiveHome);
      const exit = new AbortController();
      const onExit = () => exit.abort();
      child.once('exit', onExit);
      if (child.exitCode !== null || child.signalCode !== null) onExit();
      const waiting = AbortSignal.any([exit.signal, deadline, ...(signal ? [signal] : [])]);
      let lastProbe = { ok: false, status: 0, errorCode: '' };
      let blockedProbes = 0;
      try {
        while (!waiting.aborted) {
          lastProbe = await probeServer(waiting);
          if (lastProbe.ok) {
            const ours = !archiveExecutable || await verifyListener(child);
            if (waiting.aborted) break;
            if (!ours) throw portOccupied();
            return { started: !existing };
          }
          if (!waiting.aborted && process.platform === 'win32' && archiveExecutable && loopbackBlockedCodes.has(lastProbe.errorCode) &&
              await verifyListener(child).catch(() => false)) {
            if (++blockedProbes >= 3) throw await loopbackBlocked(archiveHome, lastProbe.errorCode);
          } else blockedProbes = 0;
          await wait(1000, undefined, { signal: waiting });
        }
      } catch (error) {
        if (!waiting.aborted) throw error;
      } finally {
        child.removeListener('exit', onExit);
      }
      signal?.throwIfAborted();
      if (!exit.signal.aborted) {
        const listening = archiveExecutable ? await verifyListener(child).catch(() => false) : false;
        const probeCode = lastProbe.errorCode || 'TIMEOUT';
        if (listening && loopbackBlockedCodes.has(probeCode)) {
          throw await loopbackBlocked(archiveHome, probeCode);
        }
        throw await startupFailure(archiveHome,
          `采集组件已启动但 ${startupTimeoutMs / 1000} 秒内未就绪（${probeCode}），可能被安全软件扫描或拦截`);
      }
      if (attempt === 2 || deadline.aborted) {
        const tail = readStderr();
        throw await startupFailure(archiveHome,
          `采集组件启动后立即退出（退出码 ${child.exitCode ?? child.signalCode}${tail ? '，' + tail : ''}）`);
      }
    }
  }

  async function runCollection(token, timeoutMs, sourceRoot, { call = callApi, signal = AbortSignal.timeout(timeoutMs), cancelled } = {}) {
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
      if (cancelled?.aborted) throw archiveStopped();
      if (!signal.aborted) throw error;
      throw Object.assign(new Error('本次等待已超时，本机采集器可能还在后台处理。'), { code: 'COLLECTION_TIMEOUT', status: 504 });
    }
  }

  async function readCollectionProgress(archiveHome) {
    const token = await readAccessToken(archiveHome);
    return callApi('/api/v1/collections/local/progress', token, { signal: AbortSignal.timeout(3500) });
  }

  async function collectorAvailability(archiveHome) {
    if (!await isServerUp()) return 'offline';
    if (archiveExecutable && !await verifyListener(owned)) throw portOccupied();
    try {
      const progress = await readCollectionProgress(archiveHome);
      return progress.running === true ? 'busy' : progress.running === false ? 'idle' : 'unavailable';
    } catch (error) {
      if (archiveExecutable && ['ARCHIVE_REJECTED', 'INCOMPATIBLE'].includes(error.code)) throw error;
      return 'unavailable';
    }
  }

  async function collectNow({ archiveHome, timeoutMs = 180000, sourceRoot, exitAfter = true } = {}) {
    if (currentRead) throw Object.assign(new Error('本机采集器正在运行'), { code: 'COLLECTOR_BUSY', status: 409 });
    const controller = new AbortController();
    const { signal } = controller;
    currentRead = controller;
    let failure;
    try {
      const serverStarted = await ensureServer(archiveHome, signal);
      const token = await readAccessToken(archiveHome);
      signal.throwIfAborted();
      const progress = await callApi('/api/v1/collections/local/progress', token, { signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]) });
      if (progress.running !== false) throw Object.assign(new Error('本机采集器正在运行或状态未知'), { code: 'COLLECTOR_BUSY', status: 409 });
      const stage = await runCollection(token, timeoutMs, sourceRoot,
        { signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), cancelled: signal });
      if (stage?.error || (stage?.stage && stage.stage !== '采集完成' && /失败|错误|拒绝|不兼容|error|fail/i.test(String(stage.stage)))) {
        const detail = String(stage.error || stage.stage);
        throw Object.assign(new Error(detail), { code: archiveFailureCode(undefined, detail) });
      }
      return { stage, serverStarted };
    } catch (error) {
      failure = signal.aborted ? archiveStopped() : error;
      throw failure;
    } finally {
      try { if (exitAfter) await stop(Boolean(failure)); }
      catch (error) {
        if (!failure) throw error;
        console.warn('归档停止未确认', error.code || error.name);
      }
      finally { currentRead = undefined; }
    }
  }

  async function stopOwned(force) {
    const child = owned;
    if (!child) return;
    const exited = () => child.exitCode !== null || child.signalCode !== null;
    if (!exited() && process.platform === 'win32' && child.pid) {
      if (!force) {
        try {
          await execFileAsync('taskkill.exe', ['/PID', String(child.pid), '/T'], { timeout: 2000, windowsHide: true });
          if (!exited()) await sleep(500);
        } catch {}
      }
      if (!exited()) {
        try {
          await execFileAsync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 8000, windowsHide: true });
        } catch {
          try { child.kill(); } catch {}
        }
      }
    } else if (!exited()) {
      try { child.kill(); } catch {}
    }
    for (let i = 0; i < 10; i += 1) {
      if (exited() && (!await portInUse() || !await verifyListener(child).catch(() => false))) {
        owned = undefined;
        return;
      }
      await sleep(300);
    }
    throw Object.assign(new Error('归档进程退出未确认，或监听端口仍被占用'), { code: 'ARCHIVE_STOP_FAILED' });
  }

  function stop(force = true) {
    currentRead?.abort(archiveStopped());
    stopping ??= stopOwned(force).finally(() => { stopping = undefined; });
    return stopping;
  }

  return { callApi, readAccessToken, ensureServer, runCollection, readCollectionProgress, collectorAvailability, collectNow, stop };
}
