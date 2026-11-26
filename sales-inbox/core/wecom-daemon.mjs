import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export function syncProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

export function createWeComDaemon({ home, script, readConfig, logger, port, enabled = true, pipeLogs = false, dataDir, env = process.env, intakeSince }) {
  const pidFile = join(home, 'wecom-sync.pid');
  const launchFile = pidFile + '.launch';
  let owned;
  let restarting;
  let enabledForRun = true;
  let lastLine = '';
  let lastScan = '';

  function readPid(file = pidFile) {
    try {
      return Number(readFileSync(file, 'utf8').trim());
    } catch (error) {
      if (error.code !== 'ENOENT') logger.warn('[sales-inbox] 企微同步器 PID 读取失败', error.code || error.name);
      return 0;
    }
  }

  function openLaunch() {
    try {
      return openSync(launchFile, 'wx');
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = readPid(launchFile);
      if (pid && syncProcessAlive(pid)) return;
      if (!pid && Date.now() - (statSync(launchFile, { throwIfNoEntry: false })?.mtimeMs ?? 0) < 30000) return;
      rmSync(launchFile, { force: true });
      try {
        return openSync(launchFile, 'wx');
      } catch (retry) {
        if (retry.code !== 'EEXIST') throw retry;
      }
    }
  }

  const configured = () => {
    const { corpId, secret } = readConfig();
    return /^ww[A-Za-z0-9]+$/.test(String(corpId || '').trim()) && typeof secret === 'string' && secret.trim().length >= 20;
  };

  function ensure() {
    if (!enabled || !enabledForRun) return { running: false, reason: '企微同步器已停用' };
    const oldPid = readPid();
    if (syncProcessAlive(oldPid)) return { running: true, pid: oldPid, started: false };
    if (!configured()) return { running: false, reason: '企微同步器尚未配置' };
    const lock = openLaunch();
    if (lock === undefined) return { running: false, reason: '企微同步器正在启动' };
    try {
      writeFileSync(lock, String(process.pid));
      const pid = readPid();
      if (syncProcessAlive(pid)) return { running: true, pid, started: false };
      const args = [script, '--managed', '--state', join(home, 'wecom-sync.state.json')];
      if (dataDir) args.push('--data-dir', dataDir);
      else args.push('--config', join(home, 'wecom-sync.config.json'));
      if (port) args.push('--workbench-port', String(port()));
      if (intakeSince) args.push('--intake-since', intakeSince);
      const out = pipeLogs ? 'pipe' : openSync(join(home, 'sync.log'), 'a');
      let err;
      try {
        err = pipeLogs ? 'pipe' : openSync(join(home, 'sync.err.log'), 'a');
        const child = spawn(process.execPath, args, {
          cwd: home, env, detached: true, stdio: ['ignore', out, err, 'ipc'], windowsHide: true,
        });
        if (pipeLogs) {
          for (const [stream, level] of [[child.stdout, 'log'], [child.stderr, 'error']]) {
            if (!stream) continue;
            createInterface({ input: stream }).on('line', line => {
              lastLine = line;
              if (line.includes('扫描完成')) lastScan = line;
              logger[level]('[wecom-sync]', line);
            });
          }
        }
        const done = new Promise(resolve => {
          const finish = () => {
            if (child.pid && readPid() === child.pid) rmSync(pidFile, { force: true });
            if (owned?.child === child) owned = undefined;
            resolve();
          };
          child.once('error', error => {
            logger.error('[sales-inbox] 企微同步器启动失败', error.code || error.name);
            if (!child.pid) finish();
          });
          child.once('exit', finish);
        });
        owned = { child, done };
        if (!child.pid) return { running: false, reason: '企微同步器启动失败' };
        writeFileSync(pidFile, String(child.pid));
        logger.log('[sales-inbox] 已启动企微同步器 pid=' + child.pid);
        return { running: true, pid: child.pid, started: true };
      } finally {
        if (typeof out === 'number') closeSync(out);
        if (typeof err === 'number') closeSync(err);
      }
    } finally {
      closeSync(lock);
      rmSync(launchFile, { force: true });
    }
  }

  async function stopOwned() {
    if (!owned) return;
    const { child, done } = owned;
    if (child.connected) child.disconnect();
    const force = setTimeout(() => child.kill(), 2000);
    try { await done; } finally { clearTimeout(force); }
  }

  function restart() {
    if (!restarting) restarting = (async () => {
      if (!enabled || !enabledForRun) return ensure();
      if (!owned && syncProcessAlive(readPid())) return { running: true, started: false, reason: '请重启外部启动的企微同步器' };
      await stopOwned();
      return ensure();
    })().finally(() => { restarting = undefined; });
    return restarting;
  }

  function health() {
    if (!enabled) return { status: 'disabled' };
    if (syncProcessAlive(readPid())) return { status: 'running' };
    return { status: configured() ? 'stopped' : 'unconfigured' };
  }

  return { ensure, restart, health, logStatus: () => ({ lastLine, lastScan }),
    start() { enabledForRun = true; return ensure(); },
    async stop() {
      enabledForRun = false;
      try { await restarting; } finally { await stopOwned(); }
    },
  };
}