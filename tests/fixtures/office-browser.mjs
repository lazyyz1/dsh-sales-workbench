import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { createHarnessPool, prepareUserProfile } from '../../deploy/linux/office-gateway.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = process.cwd();
const executablePath = process.env.CHROME_PATH || chromium.executablePath();
assert.ok(existsSync(executablePath), 'Set CHROME_PATH to an installed Chromium browser');
assert.ok(existsSync(join(root, 'runtime/node_modules/@deepseek-ai/dsh/lib/bin.js')), 'Install the pinned runtime first');
export const output = mkdtempSync(join(process.env.SALES_AUDIT_OUTPUT || tmpdir(), 'browser-'));
console.log('Browser evidence:', output);
const fixtureTLS = JSON.parse(readFileSync('tests/fixtures/standalone-loopback-tls.json', 'utf8'));
export const startAt = Date.parse('2026-12-24T06:00:00Z');

// Use the desktop development bundle list. Keep the live employee profile,
// credentials and optional Linux audio / HR connections out of this fixture.
export function harness({ coreUrl, coreProxyToken, origin, folder }, countStart) {
  const repoRoot = join(folder, 'profile-root');
  const home = join(folder, 'home');
  mkdirSync(repoRoot);
  mkdirSync(home);
  const link = (from, to) => symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');
  link(join(root, 'runtime'), join(repoRoot, 'runtime'));
  const required = /^(path|systemroot|windir|pathext|comspec|os|processor_architecture|programfiles|programfiles\(x86\)|programdata|systemdrive)$/i;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => required.test(key)));
  const children = new Set();
  const pool = createHarnessPool({
    coreUrl, repoRoot, usersRoot: join(home, 'users'), workspacesRoot: join(home, 'workspaces'),
    publicHost: new URL(origin).host, startupTimeoutMs: 45000,
    env: {
      ...env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, TMPDIR: home,
      DSH_OFFICE_PUBLIC_ORIGIN: origin, DSH_SALES_CORE_PROXY_TOKEN: coreProxyToken,
      DSH_OFFICE_SIDEBAR_SUBMENU: '1', DEEPSEEK_API_KEY: 'synthetic',
      NODE_USE_ENV_PROXY: '1', NO_PROXY: 'localhost,127.0.0.1',
      HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
    },
    async prepareProfileImpl(options) {
      const prepared = await prepareUserProfile(options);
      const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'];
      for (const name of ['sales-inbox', 'boss-board']) {
        link(join(root, name), join(prepared.profile, 'node_modules', 'dsh-' + name));
        bundles.push('dsh-' + name);
      }
      writeFileSync(join(prepared.profile, 'package.json'), JSON.stringify({
        name: 'sales-browser-fixture', private: true, dsh: { profile: { bundles } },
      }));
      return prepared;
    },
    spawnImpl(command, args, options) {
      countStart();
      const child = spawn(command, args, { ...options, windowsHide: true });
      children.add(child);
      child.once('close', () => children.delete(child));
      return child;
    },
    logger: { log() {}, warn() {}, error() {} },
  });
  return {
    ensure: pool.ensure, stats: pool.stats,
    async shutdown() {
      const closed = Array.from(children, child => new Promise(done => child.once('close', done)));
      pool.shutdown();
      for (const child of children) if (!child.killed) child.kill();
      await Promise.all(closed);
    },
  };
}

// Keep browser-generated requests, cookies, and WebSockets intact. In particular,
// browser lookups for the site icon do not always pass through page routing mocks.
export async function localTLS(gateway) {
  const sockets = new Set();
  const server = tls.createServer({ pfx: Buffer.from(fixtureTLS.pfx, 'base64'), passphrase: fixtureTLS.passphrase }, client => {
    const upstream = net.connect(Number(new URL(gateway).port), '127.0.0.1');
    const disconnect = () => { client.destroy(); upstream.destroy(); };
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', disconnect);
      socket.on('close', () => { sockets.delete(socket); disconnect(); });
    }
    client.pipe(upstream).pipe(client);
  });
  await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
  return {
    port: server.address().port,
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise(resolve => server.close(resolve));
    },
  };
}

export function launchBrowser(proxy) {
  return chromium.launch({
    executablePath, headless: true,
    args: ['--disable-background-networking', '--disable-extensions', '--no-proxy-server', '--disable-sync',
      '--host-resolver-rules=MAP office.invalid 127.0.0.1:' + proxy.port + ', MAP * ~NOTFOUND'],
  });
}
