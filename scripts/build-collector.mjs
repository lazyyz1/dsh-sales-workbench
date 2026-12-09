import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { collectorLauncher, createZip } from '../sales-inbox/collector/zip.mjs';
import { maxPackageBytes, versionPattern } from '../sales-inbox/collector/protocol.mjs';
import { collectorReleaseKey, signRelease, verifyRelease } from '../sales-inbox/collector/release-signature.mjs';

const root = fileURLToPath(new URL('../sales-inbox/', import.meta.url));
const hash = value => createHash('sha256').update(value).digest('hex');

export function makeCollectorPackage({ version, node, nodeLicense, mode = 'pulse-only' }) {
  if (!versionPattern.test(version || '')) throw new Error('请输入形如 1.0.0 的版本。');
  if (!['sales+pulse', 'pulse-only'].includes(mode)) throw new Error('Invalid collector mode');
  const files = new Map([
    ['node.exe', node], ['node-LICENSE.txt', nodeLicense], ['version.txt', Buffer.from(version)],
    ['package-manifest.json', Buffer.from(JSON.stringify({ mode }))],
  ]);
  files.set('启动 Work Pulse.cmd', collectorLauncher('tools\\pulse-standalone.ps1'));
  const app = join(root, 'collector');
  for (const name of ['main.mjs', 'protocol.mjs', 'device-storage.mjs', 'release-signature.mjs']) {
    files.set('app/' + name, readFileSync(join(app, name)));
  }
  const pulse = join(root, '..', 'plugins', 'dsh-work-pulse');
  for (const name of readdirSync(join(pulse, 'agent')).filter(n => /\.(mjs|ps1)$/.test(n))) {
    files.set('app/plugins/dsh-work-pulse/agent/' + name, readFileSync(join(pulse, 'agent', name)));
  }
  files.set('app/plugins/dsh-work-pulse/contracts/protocol.mjs', readFileSync(join(pulse, 'contracts', 'protocol.mjs')));
  // Preserve the agent's source-relative import of the shared Windows DPAPI adapter.
  files.set('app/sales-inbox/collector/device-storage.mjs', Buffer.from("export { createDeviceStorage } from '../../device-storage.mjs';\n"));
  const windows = join(app, 'windows');
  for (const name of readdirSync(windows).filter(name => name.endsWith('.ps1'))) {
    if (!name.startsWith('pulse-')) continue;
    files.set('tools/' + name, Buffer.from('\uFEFF' + readFileSync(join(windows, name), 'utf8').replace(/^\uFEFF/, '')));
  }
  if ([...files.values()].reduce((sum, bytes) => sum + bytes.length, 0) > maxPackageBytes) throw new Error('Work Pulse 安装包过大。');
  const zip = createZip(files);
  if (zip.length > maxPackageBytes) throw new Error('Work Pulse 安装包过大。');
  return zip;
}

function main() {
  const { values } = parseArgs({ options: { version: { type: 'string' }, archive: { type: 'string' },
    mode: { type: 'string', default: 'pulse-only' }, node: { type: 'string' }, 'node-license': { type: 'string' }, out: { type: 'string' },
    'signing-key': { type: 'string' }, 'verify-key': { type: 'string' } } });
  const { version, out, mode } = values;
  if (values['verify-key']) {
    const manifest = JSON.parse(readFileSync(join(out, 'release.json'), 'utf8'));
    if (!versionPattern.test(manifest.version) || !verifyRelease(manifest, collectorReleaseKey(readFileSync(values['verify-key']))) ||
        hash(readFileSync(join(out, 'collector-' + manifest.version + '.zip'))) !== manifest.sha256) {
      throw new Error('采集助手发布签名或 ZIP 哈希校验失败');
    }
    console.log('采集助手发布签名已验证');
    return;
  }
  if (!version || !out) {
    throw new Error('Usage: --version X.Y.Z --out <dir> [--mode pulse-only | --mode sales+pulse] [--signing-key <key>]');
  }
  const node = resolve(values.node || process.execPath);
  let runtime = process.platform + ':' + process.versions.node;
  if (node !== process.execPath) {
    const check = spawnSync(node, ['-p', 'process.platform + ":" + process.versions.node'], { encoding: 'utf8', windowsHide: true });
    runtime = check.status === 0 ? check.stdout : '';
  }
  if (!/^win32:24\./.test(runtime)) throw new Error('需要 Windows Node.js 24 的 node.exe。');
  const zip = makeCollectorPackage({ version, mode, node: readFileSync(node),
    nodeLicense: readFileSync(values['node-license'] || join(dirname(node), 'LICENSE')) });
  mkdirSync(out, { recursive: true });
  const file = join(out, 'collector-' + version + '.zip');
  const manifest = join(out, 'release.json');
  writeFileSync(file + '.partial', zip);
  renameSync(file + '.partial', file);
  const release = {
    version, sha256: hash(zip), mode,
  };
  if (values['signing-key']) release.signature = signRelease(release, readFileSync(values['signing-key']));
  writeFileSync(manifest + '.partial', JSON.stringify(release) + '\n', 'utf8');
  renameSync(manifest + '.partial', manifest);
  console.log(basename(file));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
