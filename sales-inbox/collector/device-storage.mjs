import { spawn } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function writeJson(file, value) {
  const temp = file + '.partial';
  writeFileSync(temp, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 });
  renameSync(temp, file);
}

export function httpsOrigin(origin) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password) throw new Error('工作台地址有误');
  return url.origin;
}

function dpapi(powershell, protect, input) {
  const method = protect ? 'Protect' : 'Unprotect';
  const script = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
    $result = [Security.Cryptography.ProtectedData]::${method}($bytes, $null, 'CurrentUser')
    [Console]::Write([Convert]::ToBase64String($result))`;
  const command = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', command],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 15000 });
    const output = [];
    child.stdout.on('data', chunk => output.push(chunk));
    child.stdin.on('error', reject);
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0 || !output.length) return reject(new Error('Windows 无法读取本机令牌'));
      resolve(Buffer.from(Buffer.concat(output).toString('ascii'), 'base64'));
    });
    child.stdin.end(input.toString('base64'));
  });
}

export function createDeviceStorage(root, powershell, crypt = (protect, input) => dpapi(powershell, protect, input)) {
  const file = join(root, 'device.dpapi');
  let pending = Promise.resolve();
  return {
    async read() {
      return existsSync(file) ? JSON.parse(await crypt(false, readFileSync(file))) : null;
    },
    write(device) {
      const snapshot = Buffer.from(JSON.stringify(device));
      const written = pending.then(async () => {
        const temp = file + '.partial';
        writeFileSync(temp, await crypt(true, snapshot), { mode: 0o600 });
        renameSync(temp, file);
      });
      pending = written.catch(() => {});
      return written;
    },
  };
}
