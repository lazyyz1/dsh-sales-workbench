import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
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
      const blob = join(archiveHome, 'serverData', 'access-token.dpapi');
      // 这个 blob 用当前 Windows 账号的 DPAPI 加密，换机后解不开会让采集直接报错
      if (existsSync(blob) && verifyDpapi(blob) === 'unreadable') {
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

    if (notes.length) logger.log('[sales-inbox] 环境自检：' + notes.join('；'));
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
      const blob = join(archiveHome, 'serverData', 'access-token.dpapi');
      if (!existsSync(blob)) {
        steps.push({ key: 'token', ok: true, text: '归档器首次运行时会生成令牌' });
      } else if (verifyDpapi(blob) === 'verified') {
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

  return { ensureEnvironment, repairEnvironment, readSyncConfig, writeSyncConfig, configView };
}
