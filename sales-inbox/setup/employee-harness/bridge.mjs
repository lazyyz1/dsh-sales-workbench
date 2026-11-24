import { execFile, spawn } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { discoverArchiveAccounts } from './archive-onboarding.mjs';
import { createDesktopOnboarding } from './local-onboarding.mjs';
import { teamOrigin as upstream } from './team-origin.mjs';
import { createAutomaticCollection, createCollectionLock, readCollectionConfig } from './automatic-collection.mjs';
import { checkOffice } from './check-office.mjs';

export const inject = ['webServer', 'connection'];
const here = fileURLToPath(new URL('.', import.meta.url));
const run = promisify(execFile);
const preferredWeComFile = process.env.DSH_HOME ? join(process.env.DSH_HOME, '..', 'wecom-client.json') : null;
const cookieName = /^(sales_workbench|sales_feishu_flow)=/;
const routes = new Map([
  ['customers', ['GET']], ['daily', ['GET', 'POST']], ['chat', ['GET', 'POST']],
  ['customer-claims', ['GET', 'POST']], ['notification-status', ['GET']],
  ['logout', ['POST']], ['feishu-start', ['POST']], ['feishu-poll', ['POST']],
  ['wecom-status', ['GET']], ['wecom-start', ['POST']], ['wecom-confirm', ['POST']], ['wecom-connection', ['GET']],
  ['people', ['GET', 'POST']],
]);
export const isEmployeeTeamRoute = (endpoint, method) => routes.get(endpoint)?.includes(method) === true;
const assets = new Map([
  ['/sales/team', ['sales-team.html', 'text/html; charset=utf-8']],
  ['/sales/team-static/sales-team.js', ['sales-team.js', 'text/javascript; charset=utf-8']],
  ['/sales/team-static/sales-team-renderer.js', ['sales-team-renderer.js', 'text/javascript; charset=utf-8']],
  ['/sales/team-static/workbench.js', ['workbench.js', 'text/javascript; charset=utf-8']],
  ['/sales/team-static/workspace.js', ['workspace.js', 'text/javascript; charset=utf-8']],
  ['/sales/team-static/workspace.css', ['workspace.css', 'text/css; charset=utf-8']],
]);

function send(response, status, body, type = 'application/json; charset=utf-8', headers = {}) {
  response.writeHead(status, {
    'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "frame-ancestors 'self'; object-src 'none'",
    'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'no-referrer', ...headers,
  });
  response.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function requestError(status, message) {
  return Object.assign(new Error(message), { status });
}

function localOrigin(req) {
  const host = req.headers.host;
  const allowed = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
  if (!allowed.includes(req.socket.remoteAddress) ||
      !['127.0.0.1:' + req.socket.localPort, 'localhost:' + req.socket.localPort].includes(host)) return null;
  if (req.headers['sec-fetch-site'] === 'cross-site') return null;
  const origin = 'http://' + host;
  if (req.headers.origin && req.headers.origin !== origin) return null;
  if (req.method === 'POST' && req.headers.origin !== origin) return null;
  return origin;
}

async function readBody(req, max) {
  if (!req.headers['content-type']?.startsWith('application/json')) {
    throw requestError(415, '请在销售工作台内提交。');
  }
  if (Number(req.headers['content-length']) > max) throw requestError(413, '提交内容过长。');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw requestError(413, '提交内容过长。');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function relay(ca, req, url, body) {
  const headers = {};
  const cookies = (req.headers.cookie || '').split(';').map(value => value.trim())
    .filter(value => /^(sales_workbench|sales_feishu_flow)=[A-Za-z0-9_-]{32}$/.test(value));
  if (cookies.length) headers.cookie = cookies.join('; ');
  if (body) {
    headers.origin = upstream;
    headers['content-type'] = 'application/json';
    headers['content-length'] = body.length;
  }
  return new Promise((resolve, reject) => {
    const relayRequest = httpsRequest(new URL(url.pathname + url.search, upstream), {
      method: req.method, ca, headers, signal: AbortSignal.timeout(95000),
    }, result => {
      const chunks = [];
      let size = 0;
      result.on('data', chunk => {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) {
          result.destroy(new Error('response too large'));
          return;
        }
        chunks.push(chunk);
      });
      result.once('error', reject);
      result.once('end', () => resolve({
        status: result.statusCode,
        cookies: (result.headers['set-cookie'] || []).filter(cookie => cookieName.test(cookie))
          .map(cookie => cookie.replace(/;\s*Secure\b/gi, '')),
        body: Buffer.concat(chunks),
      }));
    });
    relayRequest.once('error', reject);
    relayRequest.end(body);
  });
}

function standardWeComPaths() {
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean);
  return roots.flatMap(root => [join(root, 'WXWork', 'WXWork.exe'), join(root, 'Tencent', 'WXWork', 'WXWork.exe')]);
}

const inspectWeComScript = [
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$session = (Get-Process -Id $PID).SessionId',
  '$items = @(Get-Process -Name WXWork -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session)',
  '$paths = @($items | ForEach-Object { $_.Path })',
  '$registries = @("HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\WXWork.exe","HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\WXWork.exe","HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\WXWork.exe")',
  'foreach ($registry in $registries) {',
  '  $key = Get-Item -LiteralPath $registry -ErrorAction SilentlyContinue',
  '  if ($key) { $paths += $key.GetValue("") }',
  '}',
  '$registries = @("HKCU:\\Software\\Tencent\\WXWork","HKLM:\\Software\\Tencent\\WXWork","HKLM:\\Software\\WOW6432Node\\Tencent\\WXWork")',
  'foreach ($registry in $registries) {',
  '  $path = Get-ItemPropertyValue -LiteralPath $registry -Name InstallPath -ErrorAction SilentlyContinue',
  '  if ($path) { $paths += $path; $paths += (Join-Path $path "WXWork.exe") }',
  '}',
  '$uninstall = @("HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*","HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*","HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*")',
  'foreach ($item in (Get-ItemProperty -Path $uninstall -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -in @("WeCom","WeChat Work","企业微信") })) {',
  '  if ($item.InstallLocation) { $paths += (Join-Path $item.InstallLocation "WXWork.exe") }',
  '  if ($item.DisplayIcon) { $paths += $item.DisplayIcon }',
  '}',
  '[Console]::Write((@{running=($items.Count -gt 0);paths=$paths} | ConvertTo-Json -Compress))',
].join('\n');

function runWindows(script, options = {}, args = []) {
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // An encoded command keeps Windows PowerShell's non-ASCII labels independent of the console code page.
  return run(powershell, ['-NoProfile', ...args, '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 7000, ...options });
}

function validWeComPath(value) {
  return typeof value === 'string' && isAbsolute(value) && basename(value).toLowerCase() === 'wxwork.exe' && existsSync(value);
}

function readPreferredWeCom() {
  try { return preferredWeComFile && JSON.parse(readFileSync(preferredWeComFile, 'utf8')).executable; }
  catch { return null; }
}

async function inspectWeCom() {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return { running: false };
  let result;
  try {
    const { stdout } = await runWindows(inspectWeComScript, {}, ['-NonInteractive']);
    result = JSON.parse(stdout);
  } catch { result = { running: false }; }
  const registered = Array.isArray(result.paths) ? result.paths : [];
  const executable = [readPreferredWeCom(), ...registered, ...standardWeComPaths()]
    .filter(path => typeof path === 'string')
    .map(path => path.trim().replace(/,\s*-?\d+$/, '').replace(/^"(.*)"$/, '$1'))
    .find(validWeComPath);
  return { executable, running: result.running === true };
}

const workspaceLabels = ['消息', '通讯录', '工作台', '客户联系', 'Chats', 'Contacts', 'Workspace', 'Customer Contact'];
const loginLabels = ['扫码登录', '登录企业微信', '使用手机企业微信扫码登录', 'Scan to log in', 'Log in to WeCom'];

export function hasWeComWorkspace(labels) {
  return !labels.some(label => loginLabels.includes(label)) &&
    new Set(labels.filter(label => workspaceLabels.includes(label))).size >= 2;
}

async function checkAutomaticClient() {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return { running: false };
  const script = `
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    $session = (Get-Process -Id $PID).SessionId
    $processes = @(Get-Process -Name WXWork -ErrorAction SilentlyContinue | Where-Object SessionId -eq $session)
    $names = @()
    if ($processes.Count -gt 0) {
      Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes -ErrorAction Stop
      foreach ($item in $processes) {
        if ($item.MainWindowHandle -eq 0) { continue }
        $root = [Windows.Automation.AutomationElement]::FromHandle($item.MainWindowHandle)
        foreach ($label in @(${[...workspaceLabels, ...loginLabels].map(label => "'" + label + "'").join(',')})) {
          $condition = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, $label)
          if ($root.FindFirst([Windows.Automation.TreeScope]::Subtree, $condition)) { $names += $label }
        }
      }
    }
    [Console]::Write((@{running=($processes.Count -gt 0);names=@($names)} | ConvertTo-Json -Compress))`;
  try {
    const { stdout } = await runWindows(script, {}, ['-NonInteractive']);
    const result = JSON.parse(stdout);
    return { running: result.running === true, loggedIn: hasWeComWorkspace(result.names || []) };
  } catch {
    return { running: (await inspectWeCom()).running, loggedIn: false };
  }
}

async function checkAutomaticCollector(archiveHome) {
  const executable = join(archiveHome, 'WeComArchive.exe');
  if (!existsSync(executable)) return 'unavailable';
  const { collectorAvailability } = await import('./chat-sync.mjs');
  const current = await collectorAvailability(archiveHome);
  if (current !== 'offline') return current;
  try {
    const { stdout } = await runWindows(`
      $session = (Get-Process -Id $PID).SessionId
      $existing = Get-Process -Name WeComArchive -ErrorAction SilentlyContinue | Where-Object {
        $_.SessionId -eq $session -and $_.Path -eq $env:DSH_SALES_ARCHIVE_EXE
      }
      if ($existing) { [Console]::Write("running") }`,
    { env: { ...process.env, DSH_SALES_ARCHIVE_EXE: executable } }, ['-NonInteractive']);
    return stdout === 'running' ? 'unavailable' : 'idle';
  } catch { return 'unavailable'; }
}

async function checkWeComSignature(executable) {
  const script = '$signature = Get-AuthenticodeSignature -LiteralPath $env:DSH_SALES_WECOM_EXECUTABLE; ' +
    'if ($signature.Status -eq "Valid" -and $signature.SignerCertificate.Subject -match "Tencent") { [Console]::Write("ok") }';
  try {
    const { stdout } = await runWindows(script, { timeout: 12000,
      env: { ...process.env, DSH_SALES_WECOM_EXECUTABLE: executable } }, ['-NonInteractive']);
    return stdout.trim() === 'ok';
  } catch { return false; }
}

async function chooseWeCom() {
  if (process.platform !== 'win32' || !process.env.SystemRoot || !preferredWeComFile) {
    throw requestError(400, '只能在 Windows 同事版选择企微安装位置。');
  }
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
    '$dialog.Title = "选择企业微信程序"',
    '$dialog.Filter = "企业微信 (WXWork.exe)|WXWork.exe"',
    '$dialog.CheckFileExists = $true',
    'try { if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($dialog.FileName) } }',
    'finally { $dialog.Dispose() }',
  ].join('\n');
  const { stdout } = await runWindows(script, { timeout: 90000 }, ['-STA'])
    .catch(() => { throw requestError(500, '文件选择窗口没有完成，请再试一次。'); });
  const executable = stdout.trim();
  if (!executable) return { cancelled: true };
  if (!validWeComPath(executable) || !await checkWeComSignature(executable)) {
    throw requestError(400, '请选安装目录里的腾讯官方企业微信程序 WXWork.exe。');
  }
  writeFileSync(preferredWeComFile, JSON.stringify({ executable }), { encoding: 'utf8', mode: 0o600 });
  return { installed: true };
}

async function openWeCom() {
  const { executable } = await inspectWeCom();
  if (!executable) throw requestError(404, '请在本页选择企微安装位置，或从 Windows 开始菜单打开企业微信。');
  if (!await checkWeComSignature(executable)) throw requestError(400, '无法验证这个企微程序。请重新选择腾讯官方安装的 WXWork.exe。');
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

async function ownSalesAccount(ca, headers, origin) {
  const response = await relay(ca, { method: 'GET', headers }, new URL('/sales/team-api/customers', origin));
  if (response.status >= 500) throw requestError(503, '暂时连不上公司工作台。');
  if (response.status !== 200) throw requestError(response.status === 428 ? 428 : 401,
    '请先用自己的公司飞书账号完成工作台登录。');
  const account = JSON.parse(response.body);
  if (account.person?.role !== 'sales') throw requestError(403, '请使用销售自己的工作台账号。');
  return account;
}

async function syncCustomerChat(ca, headers, origin, archiveHome, account, leadId) {
  const lead = account.leads?.find(item => item.id === leadId && item.wecom);
  if (!lead) throw requestError(404, '找不到你负责的这位企微客户。');
  const { readLocalCustomerChat } = await import('./chat-sync.mjs');
  const chat = readLocalCustomerChat({ archiveHome, name: lead.name.trim(), salesName: account.person.name?.trim() });
  if (chat.status === 'not-collected') throw requestError(409, '请先点「采集本机企微」。');
  if (chat.status === 'ambiguous') throw requestError(409, '本机有多个同名单聊，请先区分客户备注。');
  if (chat.status !== 'matched' || !chat.messages.length) throw requestError(404, '本机找不到这位客户的单聊消息，请核对客户备注。');
  if (chat.messages.some(message => message.text.length > 8000)) throw requestError(413, '本机有超长消息，暂时无法同步。');
  const url = new URL('/sales/team-api/local-wecom', origin);
  const pack = messages => Buffer.from(JSON.stringify({ leadId, source: chat.source, messages }));
  let batch = [];
  let receipt;
  async function sendBatch() {
    const response = await relay(ca, { method: 'POST', headers }, url, pack(batch));
    const result = JSON.parse(response.body);
    if (response.status !== 200) throw requestError(response.status, result.error || '3083 未确认本次同步。');
    receipt = result;
  }
  for (const message of chat.messages) {
    if (batch.length && (batch.length === 100 || pack([...batch, message]).length > 60000)) {
      await sendBatch();
      batch = [];
    }
    batch.push(message);
  }
  if (batch.length) await sendBatch();
  return { ...receipt, submitted: chat.messages.length };
}

function windowsOnboardingDependencies(archiveHome) {
  return {
    archiveHome,
    async checkDevice() {
      const device = await inspectWeCom();
      return { installed: Boolean(device.executable), running: device.running };
    },
    openClient: openWeCom,
    async discoverAccounts({ quiet = false } = {}) {
      const script = String.raw`
        [Console]::OutputEncoding = [Text.Encoding]::UTF8
        $documents = [Environment]::GetFolderPath('MyDocuments')
        if ($documents) { Join-Path $documents 'WXWork' }
        foreach ($view in @('Registry64', 'Registry32')) {
          try {
            $hive = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', $view)
            $key = $hive.OpenSubKey('Software\Tencent\WXWork')
            if ($key) {
              $key.GetValue('DataLocationPath')
              if (($key.GetValue('DataLocation') -eq 1) -and $env:APPDATA) {
                Join-Path $env:APPDATA 'Tencent\WXWork\Data'
              }
              $key.Dispose()
            }
            $hive.Dispose()
          } catch { [Console]::Error.WriteLine("无法读取企微登记信息 ($view)：$($_.Exception.Message)") }
        }`;
      const { stdout, stderr } = await runWindows(script, {}, ['-NonInteractive']).catch(error => ({
        stdout: '', stderr: error.message,
      }));
      if (!quiet && String(stderr || '').trim()) console.warn('[sales-inbox] 企微登记信息：' + String(stderr).trim());
      return discoverArchiveAccounts(archiveHome, [
        ...stdout.split(/\r?\n/).map(path => path.trim().replace(/^"|"$/g, '')),
        process.env.APPDATA && join(process.env.APPDATA, 'Tencent', 'WXWork'),
        process.env.USERPROFILE && join(process.env.USERPROFILE, 'Documents', 'WXWork'),
      ]);
    },
    async checkClient() {
      const device = await inspectWeCom();
      if (!device.running) throw requestError(409, device.executable
        ? '请打开本机企业微信并登录工作账号，再重新读取。'
        : '这台电脑未检测到企业微信，请安装并登录公司账号。');
      if (!existsSync(join(archiveHome, 'WeComArchive.exe'))) throw requestError(503, '同事版缺少本机采集组件，请使用完整安装包。');
    },
    async collect(sourceRoot) {
      const { collectNow } = await import('./chat-sync.mjs');
      try {
        const result = await collectNow({ archiveHome, sourceRoot });
        if (result.stage?.stage === '采集完成') return;
      } catch (error) {
        if (['COLLECTION_TIMEOUT', 'COLLECTOR_BUSY'].includes(error.code)) throw error;
      }
      throw requestError(409, '暂时读不到所选账号的记录。请在本机企业微信切到该账号，再重试。');
    },
    async collectionProgress() {
      const { readCollectionProgress } = await import('./chat-sync.mjs');
      return readCollectionProgress(archiveHome);
    },
  };
}

export function createWindowsOnboarding(archiveHome) {
  return createDesktopOnboarding(windowsOnboardingDependencies(archiveHome));
}

export function apply(ctx) {
  const ca = new X509Certificate(readFileSync(join(here, 'office-root.cer'))).toString();
  const archiveHome = join(here, 'archive');
  const dependencies = windowsOnboardingDependencies(archiveHome);
  const onboarding = createDesktopOnboarding(dependencies);
  const lock = createCollectionLock();
  let currentSession;
  async function callTeam(headers, endpoint, body) {
    const response = await relay(ca, { method: body ? 'POST' : 'GET', headers }, new URL('/sales/team-api/' + endpoint, upstream),
      body ? Buffer.from(JSON.stringify(body)) : undefined);
    const result = JSON.parse(response.body);
    if (response.status !== 200) throw requestError(response.status, result.error || '公司工作台暂未确认此次操作。');
    return result;
  }
  function rememberSession(headers) {
    const cookie = (headers.cookie || '').split(';').map(value => value.trim())
      .find(value => /^sales_workbench=[A-Za-z0-9_-]{32}$/.test(value));
    if (!cookie || currentSession?.cookie === cookie) return;
    const auth = { cookie };
    const session = { cookie, isCurrent: () => currentSession === session,
      account: () => ownSalesAccount(ca, auth, upstream),
      onboard: body => callTeam(auth, 'local-wecom-onboarding', body),
      report: body => callTeam(auth, 'collection-status', body),
    };
    currentSession = session;
  }
  if (process.env.DSH_HOME) ctx.effect(() => {
    const directory = dirname(process.env.DSH_HOME);
    let config;
    try { config = readCollectionConfig(join(directory, 'collection.config.json')); }
    catch (error) {
      console.warn('[sales-inbox] 自动采集配置无法读取：' + (error.code || error.name));
      return;
    }
    if (!config.enabled) return;
    const automatic = createAutomaticCollection({ archiveHome, stateFile: join(directory, 'collection-state.json'),
      config, lock, sessionFor: () => currentSession, checkOffice: () => checkOffice({ ca }),
      checkClient: checkAutomaticClient, checkCollector: () => checkAutomaticCollector(archiveHome),
      discoverAccounts: () => dependencies.discoverAccounts({ quiet: true }), collect: dependencies.collect });
    let lastUnexpected = -Infinity;
    const run = () => automatic.tick().catch(error => {
      if (Date.now() - lastUnexpected < 3600000) return;
      lastUnexpected = Date.now();
      console.warn('[sales-inbox] 自动采集状态文件暂不可用：' + (error.code || error.name));
    });
    const timer = setInterval(run, config.intervalMinutes * 60000);
    return () => { clearInterval(timer); currentSession = undefined; };
  });
  ctx.effect(() => ctx.webServer.register({
    path: '/sales', kind: 'prefix',
    async handler(req, res) {
      try {
        const origin = localOrigin(req);
        if (!origin) throw requestError(403, '请在本机 Harness 打开销售工作台。');
        if (!req.url?.startsWith('/') || req.url.startsWith('//') || req.url.length > 4096) {
          throw requestError(400, '销售工作台地址有误。');
        }
        const rejection = ctx.connection.requestRejection(req);
        if (rejection) throw requestError(rejection, '请先打开本机 Harness。');
        const url = new URL(req.url, origin);
        const file = assets.get(url.pathname);
        if (file && req.method === 'GET') {
          return send(res, 200, readFileSync(join(here, 'workbench', file[0])), file[1]);
        }
        if (url.pathname === '/sales/desktop/status' && req.method === 'GET') {
          const device = await inspectWeCom();
          return send(res, 200, { installed: Boolean(device.executable), running: device.running,
            automatic: lock.active === 'automatic' });
        }
        if (url.pathname === '/sales/desktop/collection-status' && req.method === 'GET') {
          return send(res, 200, { automatic: lock.active === 'automatic' });
        }
        if (url.pathname === '/sales/desktop/wecom-onboarding' && ['GET', 'POST'].includes(req.method)) {
          let args = {};
          if (req.method === 'POST') {
            try { args = JSON.parse(await readBody(req, 64000)); }
            catch (error) { throw error.status ? error : requestError(400, '提交格式有误'); }
          }
          const account = await ownSalesAccount(ca, req.headers, origin);
          rememberSession(req.headers);
          const command = args?.command || 'status';
          const run = () => onboarding({ account, command, params: args, callTeam: body =>
            callTeam(req.headers, 'local-wecom-onboarding', body) });
          const result = ['status', 'cancel', 'list-accounts'].includes(command) ? await run() : await lock.run('manual', run);
          return send(res, 200, result);
        }
        if (url.pathname === '/sales/desktop/open-wecom' && req.method === 'POST') {
          await readBody(req, 1024);
          await openWeCom();
          return send(res, 200, { ok: true });
        }
        if (url.pathname === '/sales/desktop/select-wecom' && req.method === 'POST') {
          await readBody(req, 1024);
          return send(res, 200, await chooseWeCom());
        }
        if (url.pathname === '/sales/desktop/collect-wecom' && req.method === 'POST') {
          await readBody(req, 1024);
          await ownSalesAccount(ca, req.headers, origin);
          if (!existsSync(join(archiveHome, 'WeComArchive.exe'))) {
            throw requestError(503, '这台电脑的 Harness 缺少本机采集组件。');
          }
          return await lock.run('manual', async () => {
            try {
              if (!(await inspectWeCom()).running) throw requestError(409, '请先在这台电脑打开并登录企业微信。');
              const { collectNow, listArchive } = await import('./chat-sync.mjs');
              const result = await collectNow({ archiveHome });
              if (result.stage?.stage !== '采集完成') throw requestError(409, '本机采集未完成，请核对企微登录状态。');
              const archive = listArchive(archiveHome);
              return send(res, 200, { conversations: archive.conversations.length, messages: archive.totalMessages });
            } catch (error) {
              if (error.status) throw error;
              throw requestError(503, '本机采集服务未就绪。请保持企业微信登录后再试。');
            }
          });
        }
        if (url.pathname === '/sales/desktop/sync-wecom' && req.method === 'POST') {
          let body;
          try { body = JSON.parse(await readBody(req, 1024)); }
          catch (error) { throw error.status ? error : requestError(400, '请选择要同步的客户。'); }
          const account = await ownSalesAccount(ca, req.headers, origin);
          return await lock.run('manual', async () =>
            send(res, 200, await syncCustomerChat(ca, req.headers, origin, archiveHome, account, body?.leadId)));
        }
        const endpoint = /^\/sales\/team-api\/([a-z-]+)$/.exec(url.pathname)?.[1];
        if (!isEmployeeTeamRoute(endpoint, req.method)) throw requestError(404, '找不到这个操作。');
        const body = req.method === 'POST' ? await readBody(req, endpoint === 'chat' ? 65536 : 10000) : undefined;
        const result = await relay(ca, req, url, body);
        if (endpoint === 'customers' && result.status === 200 && JSON.parse(result.body).person?.role === 'sales') rememberSession(req.headers);
        if (endpoint === 'logout' && result.status === 200) currentSession = undefined;
        if (result.status >= 300 && result.status < 400) throw requestError(502, '销售工作台地址已变化。');
        return send(res, result.status, result.body, undefined,
          result.cookies.length ? { 'Set-Cookie': result.cookies } : {});
      } catch (error) {
        if (!res.headersSent && !res.destroyed) send(res, error.status || 502, { error: error.status ? error.message
          : '暂时连不上公司工作台，请确认在办公室网络，且 3083 主机已开机。' });
      }
    },
  }));
  const port = Number(process.env.DSH_SALES_EMPLOYEE_PORT);
  if (process.env.DSH_HOME && Number.isInteger(port) && port >= 1024 && port <= 65535) {
    const ticket = ctx.connection.authenticatedUrl('http://127.0.0.1:' + port + '/');
    writeFileSync(join(process.env.DSH_HOME, '..', 'local-launch-url.txt'), ticket, { mode: 0o600, encoding: 'utf8' });
  }
}
