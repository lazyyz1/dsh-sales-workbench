import { execFile, spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const execFileAsync = promisify(execFile);

export function createArchiveRuntime({ archiveAddress, hideScript, isolated, archiveExecutable }) {
  const ARCHIVE_BASE = 'http://' + archiveAddress;
  const sleep = ms => wait(ms);
  let owned;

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
      throw Object.assign(
        new Error(`WeComArchive ${path} 返回 ${response.status}${detail ? '：' + detail.slice(0, 120) : ''}`),
        { code: 'ARCHIVE_REJECTED', status: response.status },
      );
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
    const exe = archiveExecutable || join(archiveHome, 'WeComArchive.exe');
    if (!existsSync(exe)) throw new Error('找不到 WeComArchive.exe');
    const env = isolated ? {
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
    if (archiveExecutable) owned = child;
    child.unref();
    hideArchiveWindow(child.pid);
  }

  function hideArchiveWindow(pid) {
    // 内联 -Command 里的 Add-Type 会被引号转义打坏，改成跑独立脚本文件
    const scriptPath = hideScript;
    if (!existsSync(scriptPath)) return;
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

  async function ensureServer(archiveHome) {
    if (await isServerUp()) return { started: false };
    await launchArchive(archiveHome);
    for (let i = 0; i < 30; i += 1) {
      await sleep(1000);
      if (await isServerUp()) return { started: true };
    }
    await stop();
    throw Object.assign(new Error('WeComArchive 启动后 30 秒仍未监听 ' + archiveAddress), { code: 'ARCHIVE_START_FAILED' });
  }

  async function runCollection(token, timeoutMs, sourceRoot, { call = callApi, signal = AbortSignal.timeout(timeoutMs) } = {}) {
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

  async function readCollectionProgress(archiveHome) {
    const token = await readAccessToken(archiveHome);
    return callApi('/api/v1/collections/local/progress', token, { signal: AbortSignal.timeout(3500) });
  }

  async function collectorAvailability(archiveHome) {
    if (!await isServerUp()) return 'offline';
    try {
      const progress = await readCollectionProgress(archiveHome);
      return progress.running === true ? 'busy' : progress.running === false ? 'idle' : 'unavailable';
    } catch {
      return 'unavailable';
    }
  }

  async function collectNow({ archiveHome, timeoutMs = 180000, sourceRoot, exitAfter = true } = {}) {
    try {
      const serverStarted = await ensureServer(archiveHome);
      const token = await readAccessToken(archiveHome);
      const progress = await callApi('/api/v1/collections/local/progress', token, { signal: AbortSignal.timeout(3500) });
      if (progress.running !== false) throw Object.assign(new Error('本机采集器正在运行或状态未知'), { code: 'COLLECTOR_BUSY', status: 409 });
      const stage = await runCollection(token, timeoutMs, sourceRoot);
      if (stage?.error || (stage?.stage && stage.stage !== '采集完成' && /失败|错误|拒绝|不兼容|error|fail/i.test(String(stage.stage)))) {
        throw Object.assign(new Error(String(stage.error || stage.stage)), { code: 'ARCHIVE_STAGE_ERROR' });
      }
      return { stage, serverStarted };
    } finally {
      if (exitAfter) await stop();
    }
  }

  async function stop() {
    const child = owned;
    owned = undefined;
    if (!child || child.exitCode !== null) return;
    if (process.platform === 'win32' && child.pid) {
      try {
        await execFileAsync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { timeout: 8000, windowsHide: true });
      } catch {
        try { child.kill(); } catch {}
      }
    } else {
      try { child.kill(); } catch {}
    }
    for (let i = 0; i < 10; i += 1) {
      if (!await isServerUp()) break;
      await sleep(300);
    }
  }

  return { callApi, readAccessToken, ensureServer, runCollection, readCollectionProgress, collectorAvailability, collectNow, stop };
}
