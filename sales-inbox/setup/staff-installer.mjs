import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:tls';
import { appendZipEntries } from '../collector/zip.mjs';
import { certificateIdentity, collectorTlsOptions, sha256 } from '../collector/pinned-https.mjs';

const installerName = '安装销售工作台.cmd';
const headers = {
  'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
  'x-robots-tag': 'noindex, nofollow',
};
const page = Buffer.from(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>安装销售工作台</title>
<style>
:root{color-scheme:light dark;font:16px/1.65 system-ui,"Microsoft YaHei",sans-serif;background:light-dark(#f7f8fa,#171819);color:light-dark(#202124,#f2f3f5)}
body{margin:0;padding:9vh 20px}main{max-width:500px;margin:auto;padding:32px;border:1px solid light-dark(#e3e5e8,#3a3b3e);border-radius:16px;background:light-dark(white,#222325)}
h1{margin:0 0 20px;font-size:26px;font-weight:650}ol{padding-left:24px}li{margin:0 0 14px}a{display:inline-block;background:#245ad5;color:white;border-radius:8px;padding:8px 16px;text-decoration:none}p{margin:6px 0 0;font-size:14px;color:light-dark(#52565c,#b6b9c0)}
</style><main><h1>安装销售工作台</h1><ol>
<li><a href="/install/download">下载 Windows 安装文件（CMD）</a></li>
<li>双击「安装销售工作台.cmd」。<p>会弹出一个安全提示。核对老板给你的证书指纹，确认后点「是」。</p></li>
<li>浏览器会自动打开工作台。扫飞书、选自己的企微名字，再点「确认这台电脑」。</li>
</ol></main></html>`);

function inspectTls(config, options, inspect) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: config.host, port: config.port, minVersion: 'TLSv1.2', ...options }, () => {
      try { resolve(inspect(socket)); }
      catch (error) { reject(error); }
      finally { socket.destroy(); }
    });
    socket.once('error', reject);
    socket.setTimeout(4000, () => socket.destroy(new Error('团队入口证书检测超时')));
  });
}

async function tlsFor(config) {
  if (config.collectorTls) {
    await inspectTls(config, { ...collectorTlsOptions(config.collectorTls), rejectUnauthorized: true }, () => true);
    return { tls: config.collectorTls };
  }
  // Learn the public chain from the HTTPS listener just bound by this process. No HTTP is sent.
  const peer = await inspectTls(config, { rejectUnauthorized: false }, socket => socket.getPeerX509Certificate());
  let root = config.rootCertificate ? new X509Certificate(readFileSync(config.rootCertificate)) : peer;
  if (!config.rootCertificate) {
    for (let i = 0; i < 8 && root && !root.checkIssued(root); i++) root = root.issuerCertificate;
  }
  if (!root?.checkIssued(root) || !root.verify(root.publicKey)) throw new Error('请配置可导出的办公室根证书');
  const tls = { fingerprint: sha256(peer.raw), certificate: root.toString(), rootSha256: sha256(root.raw) };
  await inspectTls(config, { ca: tls.certificate, rejectUnauthorized: true, checkServerIdentity: certificateIdentity(tls.fingerprint) }, () => true);
  return { root, tls };
}

export function windowsInstaller(zip, { verifyPayload = false } = {}) {
  const script = readFileSync(new URL('./install-bootstrap.ps1', import.meta.url), 'utf8');
  const command = Buffer.from(script, 'utf16le').toString('base64');
  const head = Buffer.from([
    '@echo off', 'setlocal', 'set "SALES_WORKBENCH_PREVIEW="',
    'if /i "%~1"=="-WhatIf" set "SALES_WORKBENCH_PREVIEW=1"',
    'set "SALES_WORKBENCH_INSTALLER=%~f0"',
    'set "SALES_WORKBENCH_PAYLOAD_HASH=' + (verifyPayload ? sha256(zip) : '') + '"',
    '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -EncodedCommand ' + command,
    'set "SALES_WORKBENCH_EXIT=%errorlevel%"',
    'if not "%SALES_WORKBENCH_EXIT%"=="0" pause',
    'exit /b %SALES_WORKBENCH_EXIT%',
    '::SALES-WORKBENCH-ZIP::', '',
  ].join('\r\n'));
  const parts = [head];
  // Align every chunk to a base64 quantum and stay below the cmd input line limit.
  for (let offset = 0; offset < zip.length; offset += 3072) {
    parts.push(Buffer.from(zip.subarray(offset, offset + 3072).toString('base64') + '\r\n'));
  }
  return Buffer.concat(parts);
}

const unavailablePage = Buffer.from('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>安装文件暂不可用</title>' +
  '<main><h1>安装文件暂不可用</h1><p>请联系管理员确认采集助手已发布、安装服务和办公室证书已就绪。</p>' +
  '<p><a href="/install">重试安装说明</a></p></main></html>');

export function createStaffInstaller({ gatewayConfig, release, readRelease, downloadStatus, logger }) {
  let server;
  let started;
  let materials;
  let cached;
  let generation = 0;
  function current() {
    const config = gatewayConfig();
    if (!config?.peers || !config.installerPort) return null;
    return { ...config, url: `http://${config.host}:${config.installerPort}/install` };
  }
  const matches = config => Boolean(config && started?.url === config.url &&
    started.origin.origin === config.origin.origin && started.certificate === config.certificate &&
    started.rootCertificate === config.rootCertificate && JSON.stringify(started.collectorTls) === JSON.stringify(config.collectorTls));
  function packageFor(config) {
    const manifest = release();
    if (!materials || manifest?.staffInstaller !== 1) return null;
    const stamp = manifest.verificationStamp ?? JSON.stringify([manifest.version, manifest.sha256, manifest.size, manifest.signature]);
    if (cached?.stamp === stamp) return cached;
    const zip = appendZipEntries(readRelease(manifest), new Map([
      ['collector.json', Buffer.from(JSON.stringify({ origin: config.origin.origin, tls: materials.tls }))],
      ...(materials.root ? [['office-root.cer', materials.root.raw]] : []),
    ]));
    const bytes = windowsInstaller(zip, { verifyPayload: Boolean(manifest.signature) });
    cached = { bytes, stamp, version: manifest.version, installerSha256: sha256(bytes) };
    return cached;
  }
  function status() {
    const config = current();
    const listening = Boolean(server?.listening && matches(config));
    let artifact;
    if (listening) {
      try { artifact = packageFor(config); }
      catch (error) { logger.warn('[sales-inbox] 安装包校验失败', error.code || error.name); }
    }
    const zip = downloadStatus();
    const guide = artifact && { state: 'ready', type: 'navigate', format: 'cmd', filename: installerName,
      version: artifact.version, size: artifact.bytes.length, url: config.url, label: '打开安装说明' };
    return { url: config?.url || '', listening, packageReady: Boolean(artifact), guide,
      delivery: zip.state === 'ready' ? zip : guide || zip,
      installerState: !config ? 'disabled' : listening ? artifact ? 'ready' : 'package-unavailable' : 'installer-offline',
      thumbprint: listening ? materials?.root?.fingerprint.replaceAll(':', '') : undefined, installerSha256: artifact?.installerSha256 };
  }
  async function start() {
    const config = current();
    if (!config || server) return;
    const attempt = ++generation;
    let validated;
    try { validated = await tlsFor(config); }
    catch (error) { logger.warn('[sales-inbox] 无法校验员工安装证书', error.code || error.message); }
    if (attempt !== generation) return;
    materials = validated;
    started = config;
    server = createServer({ headersTimeout: 8000, requestTimeout: 10000 }, (req, res) => {
      const path = req.url;
      const allowed = config.peers.check(req.socket.remoteAddress || '', 'ipv4') &&
        req.headers.host === new URL(config.url).host;
      const method = req.method === 'GET' || req.method === 'HEAD';
      const respond = (status, type, body, extra) => {
        res.writeHead(status, { ...headers, 'content-type': type, ...extra });
        res.end(req.method === 'HEAD' ? undefined : body);
      };
      if (!allowed) return respond(403, 'text/plain; charset=utf-8', '此地址仅供办公内网访问');
      if (!method) return respond(405, 'text/plain; charset=utf-8', '只允许下载安装文件', { allow: 'GET, HEAD' });
      if (path === '/install' && !status().packageReady) return respond(503, 'text/html; charset=utf-8', unavailablePage);
      if (path === '/install') return respond(200, 'text/html; charset=utf-8', page);
      if (path !== '/install/download') return respond(404, 'text/plain; charset=utf-8', '找不到此地址');
      try {
        const ready = status();
        if (ready.packageReady) return respond(200, 'application/octet-stream', cached.bytes, {
          'content-disposition': "attachment; filename=SalesWorkbench.cmd; filename*=UTF-8''" + encodeURIComponent(installerName),
          'content-length': cached.bytes.length,
        });
      } catch (error) { logger.warn('[sales-inbox] 员工安装文件不可用', error.code || error.name); }
      return respond(503, 'text/html; charset=utf-8', unavailablePage);
    });
    await new Promise(resolve => {
      server.once('error', error => {
        logger.warn('[sales-inbox] 员工安装引导启动失败', error.code);
        resolve();
      });
      server.listen(config.installerPort, config.host, resolve);
    });
  }
  async function stop() {
    generation++;
    const listener = server;
    server = started = cached = materials = undefined;
    if (!listener) return;
    await new Promise(resolve => {
      listener.close(() => resolve());
      listener.closeAllConnections();
    });
  }
  return { start, stop, status, tls: () => matches(current()) ? materials?.tls : undefined };
}
