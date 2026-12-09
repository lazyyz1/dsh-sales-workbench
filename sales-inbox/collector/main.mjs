import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDeviceStorage, writeJson } from './device-storage.mjs';
import { versionPattern } from './protocol.mjs';
import { collectorReleaseKey, verifyRelease } from './release-signature.mjs';

const home = dirname(fileURLToPath(import.meta.url));
const versionHome = dirname(home);
const version = readFileSync(join(versionHome, 'version.txt'), 'utf8').trim();
const manifestFile = join(versionHome, 'package-manifest.json');
const mode = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')).mode : 'sales+pulse';
if (!['pulse-only','sales+pulse'].includes(mode)) throw new Error('Unknown collector mode');
const pulseModule = './plugins/dsh-work-pulse/agent/runner.mjs';
if (process.argv.includes('--verify-package')) {
  if (!versionPattern.test(version)) {
    throw new Error('Work Pulse 安装包不完整');
  }
  if (existsSync(manifestFile)) {
    await import(pulseModule);
    await import('./sales-inbox/collector/device-storage.mjs');
    if (!existsSync(join(home, 'plugins/dsh-work-pulse/agent/windows-worker.ps1'))) throw new Error('Missing Windows sampler');
  }
  process.exit(0);
}
if (process.argv[2] === '--verify-release') {
  const folder = process.argv[3];
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const saved = await createDeviceStorage(folder, powershell).read();
  const manifest = JSON.parse(readFileSync(join(folder, 'update.json'), 'utf8'));
  if (!saved || (saved.releasePublicKey && !verifyRelease(manifest, collectorReleaseKey(saved.releasePublicKey)))) {
    throw new Error('Work Pulse 更新签名校验失败');
  }
  process.exit(0);
}

const root = process.argv[2];
if (process.platform !== 'win32' || !root || !process.env.SystemRoot || !versionPattern.test(version)) {
  throw new Error('请在 Windows 启动 Work Pulse');
}
const pulseRoot = mode === 'pulse-only' ? root : join(root, 'work-pulse');
const pulseConfig = join(root, 'work-pulse.json');
const runOnce = process.argv.includes('--run-once');
const pulseOptions = existsSync(pulseConfig)
  ? JSON.parse(readFileSync(pulseConfig, 'utf8').replace(/^\uFEFF/, ''))
  : { origin: process.env.WORK_PULSE_ORIGIN };
if (!pulseOptions?.origin) throw new Error('Set WORK_PULSE_ORIGIN or provide work-pulse.json with a Core origin');
const { runStandalone } = await import(pulseModule);
await runStandalone({ root: pulseRoot, config: pulseOptions, agentVersion: version, once: runOnce,
  exitFile: join(root, 'request-exit'), onStarted: () => writeJson(join(root, 'started.json'), { version, pid: process.pid }) });
