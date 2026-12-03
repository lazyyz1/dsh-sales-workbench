import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createDeviceStorage, writeJson } from './device-storage.mjs';
import { policyPoll, versionPattern } from './protocol.mjs';
import { collectorReleaseKey, verifyRelease } from './release-signature.mjs';

const home = dirname(fileURLToPath(import.meta.url));
const versionHome = dirname(home);
const version = readFileSync(join(versionHome, 'version.txt'), 'utf8').trim();
const manifestFile = join(versionHome, 'package-manifest.json');
const mode = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')).mode : 'sales+pulse';
if (!['pulse-only','sales+pulse'].includes(mode)) throw new Error('Unknown collector mode');
const pulseModule = './plugins/dsh-work-pulse/agent/runner.mjs';
if (process.argv.includes('--verify-package')) {
  if (!versionPattern.test(version) || (mode === 'sales+pulse' && !existsSync(join(versionHome, 'archive', 'WeComArchive.exe')))) {
    throw new Error('采集助手安装包不完整');
  }
  if (existsSync(manifestFile)) {
    await import(pulseModule);
    await import('./sales-inbox/collector/device-storage.mjs');
    if (!existsSync(join(home, 'plugins/dsh-work-pulse/agent/windows-worker.ps1'))) throw new Error('Missing Windows sampler');
  }
  if (mode === 'sales+pulse') await import('./assistant.mjs');
  process.exit(0);
}
if (process.argv[2] === '--verify-release') {
  const folder = process.argv[3];
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const saved = await createDeviceStorage(folder, powershell).read();
  const manifest = JSON.parse(readFileSync(join(folder, 'update.json'), 'utf8'));
  if (!saved || (saved.releasePublicKey && !verifyRelease(manifest, collectorReleaseKey(saved.releasePublicKey)))) {
    throw new Error('采集助手更新签名校验失败');
  }
  process.exit(0);
}

const root = process.argv[2];
if (process.platform !== 'win32' || !root || !process.env.SystemRoot || !versionPattern.test(version)) {
  throw new Error('请在 Windows 双击安装采集助手');
}
const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const pulseRoot = mode === 'pulse-only' ? root : join(root, 'work-pulse');
const pulseConfig = join(root, 'work-pulse.json');
const runOnce = process.argv.includes('--run-once');
let pulseOptions, pulse, pulseStartup;
try {
  if (existsSync(pulseConfig)) pulseOptions = JSON.parse(readFileSync(pulseConfig, 'utf8').replace(/^\uFEFF/, ''));
  else if (process.env.WORK_PULSE_ORIGIN) pulseOptions = { origin: process.env.WORK_PULSE_ORIGIN };
} catch (error) {
  if (mode === 'pulse-only') throw error;
  console.warn('Invalid Work Pulse configuration');
}
async function standalone() {
  const { runStandalone } = await import(pulseModule);
  await runStandalone({ root: pulseRoot, config: pulseOptions, agentVersion: version, once: runOnce,
    exitFile: join(root, 'request-exit'), onStarted: () => writeJson(join(root,'started.json'), { version, pid: process.pid }) });
}
if (mode === 'pulse-only') {
  if (!pulseOptions?.origin) throw new Error('Set WORK_PULSE_ORIGIN or provide work-pulse.json with a Core origin');
  await standalone();
  process.exit(0);
}
const { createCollectorAssistant, loadDevice } = await import('./assistant.mjs');
const { createArchiveRuntime } = await import('./archive-runtime.mjs');
const { checkAutomaticClient, discoverWindowsAccounts, readWeComVersion } = await import('./windows-wecom.mjs');
const storage = createDeviceStorage(root, powershell);
const device = await loadDevice(root, storage).catch(error => {
  if (!pulseOptions?.origin) throw error;
  console.warn('Sales device is unavailable');
});
if (!device && pulseOptions?.origin) { await standalone(); process.exit(0); }
if (!device) throw new Error('请在工作台下载安装包并确认配对');
if (pulseOptions?.origin) {
  try {
    const { createWorkPulseAgent } = await import(pulseModule);
    pulse = createWorkPulseAgent({ root: pulseRoot, origin: pulseOptions.origin, config: pulseOptions, agentVersion: version });
    pulseStartup = pulse.start().catch(() => console.warn('Work Pulse is unavailable'));
  } catch { console.warn('Work Pulse is unavailable'); }
}
device.name = hostname().slice(0, 100);
const archiveHome = join(root, 'archive-data');
mkdirSync(archiveHome, { recursive: true });
const archiveExecutable = join(versionHome, 'archive', 'WeComArchive.exe');
const port = createServer().listen(0, '127.0.0.1');
await once(port, 'listening');
const archiveAddress = '127.0.0.1:' + port.address().port;
await new Promise((resolve, reject) => port.close(error => error ? reject(error) : resolve()));
const archive = createArchiveRuntime({ archiveAddress, archiveExecutable, isolated: true,
  cleanupScript: join(versionHome, 'tools', 'release-orphan.ps1'),
  hideScript: join(versionHome, 'tools', 'hide-archive.ps1') });
const preferences = join(root, 'preferences.json');
const settings = existsSync(preferences) ? JSON.parse(readFileSync(preferences, 'utf8')) : {};

function openBrowser(url) {
  const shell = join(process.env.SystemRoot, 'explorer.exe');
  const browser = spawn(shell, [url], { windowsHide: true, stdio: 'ignore' });
  browser.once('error', error => console.warn('无法打开浏览器', error.code || error.name));
}

const openRequest = join(root, 'open-workbench');
if (existsSync(openRequest)) {
  rmSync(openRequest, { force: true });
  if (device.token) openBrowser(device.origin + '/sales/team');
}

const assistant = createCollectorAssistant({
  root, version, archiveHome, device, storage, openBrowser, officeCheck: settings.officeCheck === true,
  checkClient: checkAutomaticClient,
  readWeComVersion,
  stopArchive: () => archive.stop(),
  async checkCollector() {
    const current = await archive.collectorAvailability(archiveHome);
    return current === 'offline' ? 'idle' : current;
  },
  discoverAccounts: () => discoverWindowsAccounts(archiveHome, { quiet: true }),
  async collect(sourceRoot) {
    const result = await archive.collectNow({ archiveHome, sourceRoot, timeoutMs: 180000, exitAfter: true });
    if (result.stage?.stage !== '采集完成') {
      throw Object.assign(new Error('暂时无法读取企业微信：' + String(result.stage?.stage || '状态异常')), { code: 'ARCHIVE_STAGE_ERROR' });
    }
  },
});

writeJson(join(root, 'started.json'), { version, pid: process.pid });
const manualFile = join(root, 'request-collect');
const exitFile = join(root, 'request-exit');
let nextPolicy = 0;
let collecting;
let heartbeat;
try {
  if (runOnce) {
    await assistant.tick(true);
  } else {
    while (!existsSync(exitFile)) {
      const manual = existsSync(manualFile);
      if (!collecting && (Date.now() >= Math.min(nextPolicy, assistant.nextDue) || manual)) {
        if (manual) rmSync(manualFile, { force: true });
        nextPolicy = Date.now() + (assistant.status === 'pairing' ? 3000 : policyPoll);
        collecting = assistant.tick(manual).catch(error => {
          console.warn('本轮采集未完成', error.code || error.name);
        }).finally(() => { collecting = undefined; });
        void assistant.update();
      } else if (collecting && !heartbeat && Date.now() >= nextPolicy) {
        nextPolicy = Date.now() + policyPoll;
        heartbeat = assistant.heartbeat().finally(() => { heartbeat = undefined; });
      }
      if (assistant.updateReady && !collecting) {
        process.exitCode = 42;
        break;
      }
      await wait(250);
    }
  }
} finally {
  assistant.stop();
  await pulseStartup;
  await pulse?.stop().catch(() => {});
  await collecting;
  await heartbeat;
  await archive.stop();
}
