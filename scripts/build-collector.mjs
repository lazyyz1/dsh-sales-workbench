import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createZip } from '../sales-inbox/collector/zip.mjs';
import { maxPackageBytes, versionPattern } from '../sales-inbox/collector/protocol.mjs';

const root = fileURLToPath(new URL('../sales-inbox/', import.meta.url));
const verifiedArchive = '87c8fde164e3c2517482368a9972fdffde09ae41d640dbc0e50d8986b30eb1ae';
const hash = value => createHash('sha256').update(value).digest('hex');
const launcher = script => Buffer.from([
  '@echo off',
  '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\\' + script + '.ps1" %*',
  'if errorlevel 1 pause',
  '',
].join('\r\n'), 'ascii');

export function makeCollectorPackage({ version, node, nodeLicense, archive, archiveHash = verifiedArchive }) {
  if (!versionPattern.test(version || '')) throw new Error('请输入形如 1.0.0 的版本。');
  if (hash(archive) !== archiveHash) throw new Error('需要已核验的 WeComArchive 0.0.18。');
  const files = new Map([
    ['node.exe', node], ['node-LICENSE.txt', nodeLicense], ['archive/WeComArchive.exe', archive],
    ['archive/LICENSE.txt', readFileSync(join(root, 'setup', 'employee-harness', 'archive', 'LICENSE.txt'))],
    ['version.txt', Buffer.from(version)], ['安装采集助手.cmd', launcher('install')], ['卸载采集助手.cmd', launcher('uninstall')],
    ['安装销售工作台.cmd', launcher('install')],
  ]);
  const app = join(root, 'collector');
  for (const name of readdirSync(app).filter(name => name.endsWith('.mjs') && name !== 'zip.mjs')) {
    files.set('app/' + name, readFileSync(join(app, name)));
  }
  const windows = join(app, 'windows');
  for (const name of readdirSync(windows).filter(name => name.endsWith('.ps1'))) {
    files.set('tools/' + name, Buffer.from('\uFEFF' + readFileSync(join(windows, name), 'utf8').replace(/^\uFEFF/, '')));
  }
  files.set('tools/hide-archive.ps1', readFileSync(join(root, 'setup', 'employee-harness', 'hide-archive.ps1')));
  if ([...files.values()].reduce((sum, bytes) => sum + bytes.length, 0) > maxPackageBytes) throw new Error('采集助手安装包过大。');
  const zip = createZip(files);
  if (zip.length > maxPackageBytes) throw new Error('采集助手安装包过大。');
  return zip;
}

function main() {
  const { values } = parseArgs({ options: { version: { type: 'string' }, archive: { type: 'string' },
    node: { type: 'string' }, 'node-license': { type: 'string' }, out: { type: 'string' } } });
  const { version, archive, out } = values;
  if (!version || !archive || !out) {
    throw new Error('用法：node scripts/build-collector.mjs --version 1.0.0 --archive <WeComArchive.exe> --out <发布目录> [--node <node.exe> --node-license <LICENSE>]');
  }
  const node = resolve(values.node || process.execPath);
  const check = spawnSync(node, ['-p', 'process.platform + ":" + process.versions.node'], { encoding: 'utf8', windowsHide: true });
  if (check.status !== 0 || !/^win32:24\./.test(check.stdout)) throw new Error('需要 Windows Node.js 24 的 node.exe。');
  const zip = makeCollectorPackage({ version, node: readFileSync(node),
    nodeLicense: readFileSync(values['node-license'] || join(dirname(node), 'LICENSE')), archive: readFileSync(archive) });
  mkdirSync(out, { recursive: true });
  const file = join(out, 'collector-' + version + '.zip');
  const manifest = join(out, 'release.json');
  writeFileSync(file + '.partial', zip);
  renameSync(file + '.partial', file);
  writeFileSync(manifest + '.partial', JSON.stringify({ version, sha256: hash(zip), staffInstaller: 1 }) + '\n', 'utf8');
  renameSync(manifest + '.partial', manifest);
  console.log(basename(file));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
