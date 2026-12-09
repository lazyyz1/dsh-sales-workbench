import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function verifyDpapi(file, execute = execFileSync) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Security',
    '$blob = [IO.File]::ReadAllBytes($env:DSH_SALES_DPAPI_FILE)',
    "try { $null = [System.Security.Cryptography.ProtectedData]::Unprotect($blob, $null, 'CurrentUser') } " +
      "catch { if ($_.Exception.InnerException -is [System.Security.Cryptography.CryptographicException]) " +
      "{ [Console]::Out.Write('unreadable'); exit 0 }; throw }",
    "[Console]::Out.Write('verified')",
  ].join('; ');
  try {
    const out = execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 8000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, DSH_SALES_DPAPI_FILE: file },
    });
    const status = String(out).trim();
    if (status === 'verified' || status === 'unreadable') return status;
    throw new Error('DPAPI returned an unexpected result');
  } catch (error) {
    if (error.code === 'ETIMEDOUT') throw new Error('DPAPI 检查超时', { cause: error });
    throw new Error('DPAPI 检查进程执行失败', { cause: error });
  }
}

export function createWeComEnvironment({ home: HERE, archiveHome = join(HERE, 'archive'), ensureSyncDaemon, port, logger = console, settings }) {
  async function repairEnvironment() {
    const steps = [];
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
    if (settings) return settings.get('worker') || {};
    try {
      if (!existsSync(SYNC_CONFIG)) return {};
      return JSON.parse(readFileSync(SYNC_CONFIG, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      return {};
    }
  }

  /** 只保留允许界面修改的字段，其余原样带回去。 */
  function writeSyncConfig(next) {
    if (settings) settings.setMany({ worker: next });
    else writeFileSync(SYNC_CONFIG, JSON.stringify(next, null, 2) + '\n', 'utf8');
  }

  /** 界面用的配置视图。 */
  function configView(config = readSyncConfig()) {
    return {
      corpId: config.corpId || '',
      secretMasked: config.secret ? '••••••••' : '',
      hasSecret: Boolean(config.secret),
      intervalSec: config.intervalSec ?? 60,
      workbenchPort: port?.() || config.workbenchPort || 3083,
      egressIp: config.egressIp || '',
      path: settings ? 'workbench.sqlite' : SYNC_CONFIG,
    };
  }

  return { repairEnvironment, readSyncConfig, writeSyncConfig, configView };
}
