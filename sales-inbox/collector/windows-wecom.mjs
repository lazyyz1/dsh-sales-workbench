import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { discoverArchiveAccounts } from './archive-onboarding.mjs';

const run = promisify(execFile);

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

export function runWindows(script, options = {}, args = []) {
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // An encoded command keeps Windows PowerShell's non-ASCII labels independent of the console code page.
  return run(powershell, ['-NoProfile', ...args, '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, timeout: 7000, ...options });
}

function validWeComPath(value) {
  return typeof value === 'string' && isAbsolute(value) && basename(value).toLowerCase() === 'wxwork.exe' && existsSync(value);
}

export async function readWeComVersion(preferred) {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return '';
  const { executable } = await inspectWeCom(preferred);
  if (!executable) return '';
  const escaped = executable.replace(/'/g, "''");
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    `$info = [Diagnostics.FileVersionInfo]::GetVersionInfo('${escaped}')`,
    '$ver = if ($info.FileVersion) { $info.FileVersion } else { $info.ProductVersion }',
    '[Console]::Write(([string]$ver).Trim())',
  ].join('\n');
  try {
    const { stdout } = await runWindows(script, {}, ['-NonInteractive']);
    return String(stdout || '').trim().slice(0, 64);
  } catch {
    return '';
  }
}

export async function inspectWeCom(preferred) {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return { running: false };
  let result;
  try {
    const { stdout } = await runWindows(inspectWeComScript, {}, ['-NonInteractive']);
    result = JSON.parse(stdout);
  } catch { result = { running: false }; }
  const registered = Array.isArray(result.paths) ? result.paths : [];
  const executable = [preferred, ...registered, ...standardWeComPaths()]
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

export function automaticClientStatus(running, labels) {
  if (!running) return { running: false, loggedIn: false };
  const loggedIn = labels.some(label => loginLabels.includes(label)) ? false :
    hasWeComWorkspace(labels) ? true : null;
  return { running: true, loggedIn };
}

export async function checkAutomaticClient() {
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
    return automaticClientStatus(result.running === true, Array.isArray(result.names) ? result.names : []);
  } catch {
    return automaticClientStatus((await inspectWeCom()).running, []);
  }
}


export async function discoverWindowsAccounts(archiveHome, { quiet = false } = {}) {
  const script = String.raw`
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    $documents = [Environment]::GetFolderPath('MyDocuments')
    if ($documents) { Join-Path $documents 'WXWork' }
    foreach ($drive in [IO.DriveInfo]::GetDrives()) {
      if ($drive.DriveType -eq 'Fixed' -and $drive.IsReady) { Join-Path $drive.RootDirectory.FullName 'Documents\WXWork' }
    }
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
}
