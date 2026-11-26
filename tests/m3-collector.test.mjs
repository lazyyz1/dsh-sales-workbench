import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { pinnedFetch, sha256 } from '../sales-inbox/collector/pinned-https.mjs';
import { collectorReleaseKey, signRelease } from '../sales-inbox/collector/release-signature.mjs';
import { stageUpdate } from '../sales-inbox/collector/update.mjs';
import { makeCollectorPackage } from '../scripts/build-collector.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createCollectorDevices } from '../sales-inbox/collector-devices.mjs';

function temporary(t) {
  const path = mkdtempSync(join(tmpdir(), 'collector-m3-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('HTTPS enforces hostname and trust chain with overlapping CA and SPKI rotation', async t => {
  const folder = temporary(t);
  const openssl = spawnSync('openssl', ['version'], { windowsHide: true }).status === 0 ? 'openssl' :
    resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '../../../usr/bin/openssl.exe');
  const servers = [];
  t.after(() => Promise.all(servers.map(server => new Promise(resolve => server.close(resolve)))));
  const cas = [];
  const pins = [];
  for (const label of ['previous', 'next']) {
    execFileSync(openssl, ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-nodes', '-days', '1', '-subj', '/CN=' + label, '-addext', 'subjectAltName=IP:127.0.0.1',
      '-keyout', label + '.key', '-out', label + '.pem'], { cwd: folder, stdio: 'pipe', windowsHide: true });
    const cert = readFileSync(join(folder, label + '.pem'), 'utf8');
    cas.push(cert);
    pins.push(sha256(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })));
    const server = createServer({ cert, key: readFileSync(join(folder, label + '.key')) }, (_req, res) => res.end(label));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    servers.push(server);
  }
  const origin = index => 'https://127.0.0.1:' + servers[index].address().port;
  const privateTls = { mode: 'private', cas, pins };
  for (const [index, label] of ['previous', 'next'].entries()) {
    assert.equal(await (await pinnedFetch(origin(index), privateTls)(origin(index))).text(), label);
  }
  await assert.rejects(pinnedFetch(origin(1), { ...privateTls, pins: [pins[0]] })(origin(1)),
    { code: 'COLLECTOR_CERTIFICATE_MISMATCH' });
  await assert.rejects(pinnedFetch(origin(1), { ...privateTls, cas: [cas[0]] })(origin(1)));
  const wrongHost = origin(0).replace('127.0.0.1', 'localhost');
  await assert.rejects(pinnedFetch(wrongHost, privateTls)(wrongHost), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  await assert.rejects(pinnedFetch(origin(0), { mode: 'public' })(origin(0)));

  const module = new URL('../sales-inbox/collector/pinned-https.mjs', import.meta.url).href;
  const script = `import { pinnedFetch } from ${JSON.stringify(module)};
    console.log(await (await pinnedFetch(process.argv[1], { mode: 'public' })(process.argv[1])).text());`;
  await new Promise((resolve, reject) => {
    execFile(process.execPath, ['--input-type=module', '-e', script, origin(0)], {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: join(folder, 'previous.pem') }, windowsHide: true, timeout: 10000,
    }, (error, stdout) => {
      if (error) return reject(error);
      try { assert.equal(stdout.trim(), 'previous'); resolve(); } catch (failure) { reject(failure); }
    });
  });
});

test('collector independently verifies signed releases and rejects stale or tampered update metadata', async t => {
  const folder = temporary(t);
  const releaseDir = join(folder, 'release');
  mkdirSync(releaseDir);
  const storage = initializeWorkbench(folder);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { format: 'pem', type: 'spki' }, privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  });
  const releaseKey = collectorReleaseKey(publicKey);
  const archive = Buffer.from('fixture collector');
  const zip = makeCollectorPackage({ version: '2.0.0', node: Buffer.from('fixture node'),
    nodeLicense: Buffer.from('fixture license'), archive, archiveHash: sha256(archive) });
  const manifest = { version: '2.0.0', sha256: sha256(zip), staffInstaller: 1, inlineInstaller: 1 };
  manifest.signature = signRelease(manifest, privateKey);
  writeFileSync(join(releaseDir, 'collector-2.0.0.zip'), zip);
  const manifestPath = join(releaseDir, 'release.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const file = join(folder, 'release-key.pem');
  writeFileSync(file, publicKey);
  const verify = spawnSync(process.execPath, ['scripts/build-collector.mjs', '--out', releaseDir, '--verify-key', file],
    { windowsHide: true, encoding: 'utf8' });
  assert.equal(verify.status, 0, verify.stderr);
  const devices = createCollectorDevices({ storage, releaseDir, releasePublicKey: publicKey, requireSigned: true,
    publicOrigin: () => 'https://office.test' });
  assert.equal(devices.downloadStatus().state, 'ready');
  const release = (await devices.update('1.9.0').json()).release;
  assert.equal(release.signature, manifest.signature);
  const download = async () => new Response(zip);
  assert.equal(await stageUpdate({ root: folder, version: '2.0.0', release, releaseKey, download }), false);
  await assert.rejects(stageUpdate({ root: folder, version: '1.9.0', release: { ...release, version: '2.1.0' }, releaseKey,
    download: () => assert.fail('downloaded before signature validation') }), /签名/);
  assert.equal(await stageUpdate({ root: folder, version: '1.9.0', release, releaseKey, download }), true);
  assert.deepEqual(readFileSync(join(folder, 'update.zip')), zip);
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, signature: undefined }));
  assert.equal(devices.downloadStatus().state, 'invalid-package');
});

const windows = { skip: process.platform !== 'win32' };
const windowsScripts = resolve('sales-inbox', 'collector', 'windows');
function runPowerShell(script, env) {
  const path = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(path, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], {
    windowsHide: true, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 25000,
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
}

test('Windows limited task denial writes a real current-user-style Startup shortcut and leaves other paths alone', windows, t => {
  const folder = temporary(t);
  runPowerShell(String.raw`
    $ErrorActionPreference = 'Stop'
    . (Join-Path $env:M3_SCRIPTS 'package.ps1')
    function Get-CollectorStartupShortcut { Join-Path $env:M3_ROOT 'isolated.lnk' }
    function New-ScheduledTaskAction { 'action-fixture' }
    function New-ScheduledTaskTrigger { 'trigger-fixture' }
    function New-ScheduledTaskSettingsSet { 'settings-fixture' }
    function Start-ScheduledTask { throw 'A real task must never start during this test' }
    function New-ScheduledTaskPrincipal {
      param($UserId, $LogonType, $RunLevel)
      if ($RunLevel -ne 'Limited') { throw 'Task was elevated' }
      return 'limited-fixture'
    }
    function Register-ScheduledTask {
      if ($args -notcontains 'limited-fixture') { throw 'Wrong principal' }
      throw [UnauthorizedAccessException]::new('Access is denied')
    }
    function Start-Process {
      param($FilePath, $ArgumentList, $WindowStyle)
      if ($WindowStyle -ne 'Hidden') { throw 'Visible launch' }
      [IO.File]::WriteAllText((Join-Path $env:M3_ROOT 'launch.txt'), $ArgumentList)
    }
    $command = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    Register-CollectorStartup $env:M3_ROOT ('M3Fixture-' + $PID) $command '-File "C:\Isolated\tools\start.ps1"'
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Get-CollectorStartupShortcut))
    if ($shortcut.TargetPath -ne $command -or $shortcut.Arguments -notmatch 'start.ps1') { throw 'Invalid Startup shortcut' }
  `, { M3_ROOT: folder, M3_SCRIPTS: windowsScripts });
  assert.ok(existsSync(join(folder, 'isolated.lnk')));
  assert.match(readFileSync(join(folder, 'launch.txt'), 'utf8'), /start\.ps1/);
});

test('Windows tray handles malformed status and version upgrade refreshes tools and retains one rollback', windows, t => {
  const folder = temporary(t);
  const versions = join(folder, 'versions');
  const tools = join(folder, 'tools');
  mkdirSync(tools);
  writeFileSync(join(tools, 'tray.ps1'), 'old tray');
  for (const version of ['1.0.1', '1.0.2', '1.0.3', 'keep']) mkdirSync(join(versions, version, 'tools'), { recursive: true });
  writeFileSync(join(versions, '1.0.3', 'tools', 'tray.ps1'), 'new tray');
  writeFileSync(join(folder, 'status.json'), '{"still-writing":');
  runPowerShell(String.raw`
    $ErrorActionPreference = 'Stop'
    . (Join-Path $env:M3_SCRIPTS 'package.ps1')
    foreach ($path in Get-ChildItem -LiteralPath $env:M3_SCRIPTS -Filter *.ps1) {
      $tokens = $null; $issues = $null
      [void][System.Management.Automation.Language.Parser]::ParseFile($path.FullName, [ref]$tokens, [ref]$issues)
      if ($issues) { throw ($issues | Out-String) }
    }
    if (Read-CollectorStatus (Join-Path $env:M3_ROOT 'status.json')) { throw 'Accepted corrupt status' }
    Sync-CollectorTools $env:M3_ROOT '1.0.3'
    Remove-OldCollectorVersions $env:M3_ROOT '1.0.3' '1.0.2'
  `, { M3_ROOT: folder, M3_SCRIPTS: windowsScripts });
  assert.equal(readFileSync(join(tools, 'tray.ps1'), 'utf8'), 'new tray');
  assert.equal(existsSync(join(versions, '1.0.1')), false);
  assert.ok(['1.0.2', '1.0.3', 'keep'].every(version => existsSync(join(versions, version))));
});

test('Windows startup retries collector crashes with increasing backoff and honors exit', windows, t => {
  const folder = temporary(t);
  const root = join(folder, 'SalesCollector');
  const tools = join(root, 'tools');
  const installed = join(root, 'versions', '1.0.0', 'tools');
  mkdirSync(tools, { recursive: true });
  mkdirSync(installed, { recursive: true });
  for (const name of ['start.ps1', 'package.ps1', 'tray.ps1']) {
    copyFileSync(join(windowsScripts, name), join(tools, name));
    copyFileSync(join(windowsScripts, name), join(installed, name));
  }
  writeFileSync(join(root, 'current.txt'), '1.0.0');
  runPowerShell(String.raw`
    $ErrorActionPreference = 'Stop'
    $global:M3Launches = 0
    $global:M3Delay = 0
    function Get-CollectorTask { 'M3-Fixture-' + $PID }
    function Start-Process {
      param($FilePath, $ArgumentList, $WindowStyle, [switch]$PassThru, $RedirectStandardError)
      if ($FilePath -like '*node.exe') { $global:M3Launches++ }
      $proc = [pscustomobject]@{ Handle = 1; Id = 42; HasExited = $false; ExitCode = 1 }
      $proc | Add-Member ScriptMethod WaitForExit { $this.HasExited = $true }
      $proc | Add-Member ScriptMethod Kill { $this.HasExited = $true }
      return $proc
    }
    function Start-Sleep {
      param($Seconds)
      $global:M3Delay += $Seconds
      if ($global:M3Delay -ge 6) { [IO.File]::WriteAllText((Join-Path $env:M3_ROOT 'request-exit'), '') }
    }
    & (Join-Path $env:M3_ROOT 'tools\start.ps1')
    if ($global:M3Launches -ne 2 -or $global:M3Delay -ne 6) { throw "Unexpected backoff: $global:M3Launches / $global:M3Delay" }
  `, { M3_ROOT: root, LOCALAPPDATA: folder });
  assert.equal(existsSync(join(root, 'request-exit')), false);
});

test('Windows uninstaller exits its own installation tree and removes only its recorded shortcuts', windows, async t => {
  const folder = temporary(t);
  const root = join(folder, 'SalesCollector');
  const tools = join(root, 'tools');
  mkdirSync(tools, { recursive: true });
  const uninstall = join(tools, 'uninstall.ps1');
  copyFileSync(join(windowsScripts, 'uninstall.ps1'), uninstall);
  const stub = String.raw`
    function Get-CollectorTask { 'M3UninstallFixture' }
    function Get-CollectorStartupShortcut { Join-Path $env:M3_UNINSTALL_FIXTURE 'startup.lnk' }
    function Get-CollectorDesktopShortcut { Join-Path $env:M3_UNINSTALL_FIXTURE 'desktop.url' }
    function Get-CollectorProcesses {}
    function Get-ScheduledTask { [pscustomobject]@{ State = 'Ready' } }
    function Unregister-ScheduledTask {
      [IO.File]::WriteAllText((Join-Path $env:M3_UNINSTALL_FIXTURE 'unregistered'), 'fixture')
    }
  `;
  writeFileSync(join(tools, 'package.ps1'), readFileSync(join(windowsScripts, 'package.ps1'), 'utf8') + stub);
  writeFileSync(join(root, 'desktop-url.txt'), 'https://fixture.test/sales/team');
  writeFileSync(join(folder, 'startup.lnk'), 'fixture');
  writeFileSync(join(folder, 'desktop.url'), '[InternetShortcut]\r\nURL=https://fixture.test/sales/team\r\n');
  writeFileSync(join(folder, 'another.url'), '[InternetShortcut]\r\nURL=https://other.test/sales/team\r\n');
  const env = { LOCALAPPDATA: folder, M3_UNINSTALL_FIXTURE: folder, M3_UNINSTALL_SCRIPT: uninstall };
  runPowerShell('& $env:M3_UNINSTALL_SCRIPT -WhatIf', env);
  assert.ok(existsSync(root));
  assert.ok(existsSync(join(folder, 'startup.lnk')));
  assert.ok(existsSync(join(folder, 'desktop.url')));
  runPowerShell('& $env:M3_UNINSTALL_SCRIPT -Confirm:$false', env);
  for (let i = 0; existsSync(root) && i < 100; i++) await wait(100);
  for (const path of [root, join(folder, 'startup.lnk'), join(folder, 'desktop.url')]) assert.equal(existsSync(path), false);
  assert.ok(existsSync(join(folder, 'unregistered')));
  assert.ok(existsSync(join(folder, 'another.url')));
});
