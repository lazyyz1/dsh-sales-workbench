import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const read = path => readFileSync(new URL('../deploy/linux/' + path, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

test('Harness discovers each workbench bundle exactly once through the Linux profile', () => {
  const { dependencies, dsh: { profile: { bundles } } } = JSON.parse(read('harness/package.json'));
  assert.deepEqual(bundles.filter(name => name.startsWith('dsh-')), ['dsh-sales-inbox', 'dsh-boss-board', 'dsh-audio-tools']);
  assert.equal(dependencies['dsh-audio-tools'], '0.1.4');
  for (const name of ['sales-inbox', 'boss-board']) {
    const readBundle = path => readFileSync(new URL(`../${name}/${path}`, import.meta.url), 'utf8');
    const bundle = JSON.parse(readBundle('package.json'));
    assert.equal(bundle.name, 'dsh-' + name);
    assert.equal(bundle.dsh.bundle.patch, './cordis.patch.yml');
    assert.equal(bundle.dsh.client.platform, 'web');
    assert.match(readBundle('cordis.patch.yml'), new RegExp(`name: dsh-${name}`));
  }
  const launch = read('launch-harness.sh');
  assert.match(launch, /^audio_package="\$here\/harness\/node_modules\/dsh-audio-tools"$/m);
  assert.match(launch, /for bundle in "\$root\/sales-inbox" "\$root\/boss-board" "\$audio_package"/);
  assert.match(launch, /"\$here\/prepare-profile\.mjs" "\$profile"/);
});

test('Linux starts with an existing profile, mounts a dropped bundle, and removes its stale binding on restart', {
  skip: process.platform !== 'linux',
}, t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-sales-profile-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const launch = join(root, 'deploy/linux');
  const profile = join(root, 'home/profiles/web');
  const manifest = join(profile, 'package.json');
  const name = 'dsh-hr-workbench';
  const plugin = join(root, 'plugins', name);
  const link = join(profile, 'node_modules', name);
  for (const folder of [join(launch, 'harness'), profile, plugin]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(launch, 'prepare-profile.mjs'), read('prepare-profile.mjs'));
  writeFileSync(join(launch, 'harness/package.json'), read('harness/package.json'));
  writeFileSync(manifest, read('harness/package.json'));
  writeFileSync(join(plugin, 'package.json'), JSON.stringify({ name, dsh: { bundle: { patch: './cordis.patch.yml' } } }));
  writeFileSync(join(plugin, 'cordis.patch.yml'), '[]\n');
  const configure = origin => spawnSync(process.execPath, [join(launch, 'prepare-profile.mjs'), profile], {
    env: { ...process.env, HR_WORKBENCH_PUBLIC_ORIGIN: origin },
    encoding: 'utf8',
  });
  const origin = 'https://hr.example.com';
  assert.notEqual(configure(origin + '/path').status, 0);
  assert.equal(existsSync(link), false);
  const mounted = configure(origin);
  assert.equal(mounted.status, 0, mounted.stderr);
  assert.equal(mounted.stdout.trim(), 'hr.example.com');
  assert.equal(readlinkSync(link), plugin);
  const bundles = () => JSON.parse(readFileSync(manifest, 'utf8')).dsh.profile.bundles;
  assert.equal(bundles().filter(bundle => bundle === name).length, 1);
  assert.equal(configure(origin).status, 0);
  rmSync(plugin, { recursive: true });
  const removed = configure(origin);
  assert.equal(removed.status, 0, removed.stderr);
  assert.equal(removed.stdout, '');
  assert.throws(() => readlinkSync(link), { code: 'ENOENT' });
  assert.deepEqual(bundles(), JSON.parse(read('harness/package.json')).dsh.profile.bundles);
});

test('Linux Harness configures the audio bundle for SiliconFlow with an environment-only API key', () => {
  const patch = read('harness/cordis.patch.yml');
  assert.match(patch, /^- id: dsh-audio\n  disabled: !!js "!process\.env\.DSH_SALES_ASR_API_KEY"\n  config:\n/m);
  assert.match(patch, /^    backend: api\n    language: zh\n    apiBaseUrl: 'https:\/\/api\.siliconflow\.cn\/v1'\n    apiModel: 'FunAudioLLM\/SenseVoiceSmall'\n    timeoutMs: 180000\n/m);
  assert.match(patch, /^    apiKey: !!js "process\.env\.DSH_SALES_ASR_API_KEY \|\| ''"$/m);
  assert.match(read('config/harness.env.example'), /^# DSH_SALES_ASR_API_KEY=$/m);
});

test('both public proxy templates serve only WeCom domain verification files from a static folder', () => {
  const nginx = read('nginx/sales.conf');
  const caddy = read('caddy/Caddyfile');
  const nginxRule = /location ~ "(\^\/WW_verify_[^"]+)" \{\n\s+root \/etc\/dsh-sales\/wecom-verify;[\s\S]*?try_files \$uri =404;\n\s+\}/.exec(nginx);
  const caddyRule = /@wecom_verify path_regexp (\S+)\n\s+handle @wecom_verify \{\n\s+root \* \/etc\/dsh-sales\/wecom-verify\n\s+file_server\n/.exec(caddy);
  assert.ok(nginxRule && caddyRule);
  for (const pattern of [nginxRule[1], caddyRule[1]]) {
    const rule = new RegExp(pattern);
    assert.ok(rule.test('/WW_verify_AbC123xyz.txt'));
    for (const path of ['/WW_verify_../secret.txt', '/WW_verify_a.txt.bak', '/sales/WW_verify_a.txt', '/WW_verify_.txt']) {
      assert.ok(!rule.test(path), path);
    }
  }
  // 校验文件规则不能挡在团队页和老板看板转发前面，也不能带出别的 add_header
  assert.ok(caddy.indexOf('@wecom_verify') < caddy.indexOf('handle {\n\t\t\trespond 404'));
});

test('both public proxy templates route the exact Boss Board v1 root and its subpaths', () => {
  const nginx = read('nginx/sales.conf');
  for (const location of ['location = /api/boss-board/v1', 'location ^~ /api/boss-board/v1/']) {
    assert.ok(nginx.includes(location + ' {\n        include /etc/nginx/dsh-sales/proxy-common.conf;'));
  }
  const paths = read('caddy/Caddyfile').match(/^\s*@sales path ([^\n]+)/m)[1].split(/\s+/);
  for (const path of ['/api/boss-board/v1', '/api/boss-board/v1/*']) assert.ok(paths.includes(path));
});

test('Caddy redirects exact browser GET entries with their query and preserves machine routing', () => {
  const caddy = read('caddy/Caddyfile');
  const entries = /@office_pages \{\s+method GET\s+path ([^\n]+)\s+\}/.exec(caddy)?.[1].trim().split(/\s+/);
  assert.deepEqual(entries, ['/sales', '/sales/team', '/boss-board', '/office-login']);
  assert.match(caddy, /@office_home \{\s+method GET\s+path \/\s+\}/);
  assert.match(caddy, /handle @office_pages \{\s+redir \* https:\/\/\{\$DSH_OFFICE_DOMAIN\}\{uri\} 302/);
  assert.match(caddy, /handle \/sales\/team-api\/recordings-upload \{\s+request_body \{\s+max_size 104857600\s+\}\s+import sales_recording_gateway/);
  assert.match(caddy, /handle \/sales\/callback\/\* \{\s+request_body \{\s+max_size 65536\s+\}\s+import sales_gateway/);
  assert.match(caddy, /@sales path \/sales\/\*[^\n]*\n\s+handle @sales \{[\s\S]*?import sales_gateway/);
});

test('the private HR gateways preserve the browser authority and keep legacy internal routes blocked', () => {
  const nginx = read('nginx/hr.conf');
  const caddy = read('caddy/hr.Caddyfile');
  assert.match(nginx, /allow 192\.0\.2\.0\/24;\n    deny all;/);
  assert.match(nginx, /proxy_set_header Host \$http_host;/);
  assert.match(nginx, /proxy_set_header Upgrade \$http_upgrade;/);
  assert.match(nginx, /proxy_pass http:\/\/127\.0\.0\.1:3083;/);
  assert.match(caddy, /@vpn remote_ip \{\$DSH_HR_ALLOWED_CIDR:192\.0\.2\.0\/24\}/);
  assert.match(caddy, /handle @vpn \{[\s\S]+reverse_proxy 127\.0\.0\.1:3083/);
  for (const path of ['/api/hr', '/internal', '/healthz']) {
    assert.ok(nginx.includes(`location = ${path} { return 404; }`));
    assert.ok(caddy.match(/^\s*@internal path ([^\n]+)/m)[1].split(/\s+/).includes(path));
  }
  assert.doesNotMatch(read('nginx/sales.conf'), /3083|hr-workbench|hr-archive/);
  assert.doesNotMatch(read('caddy/Caddyfile'), /3083|hr-workbench|hr-archive/);
});

test('the Core service runs preflight and startup through the same configured Node binary', () => {
  const unit = read('systemd/dsh-sales-core.service');
  const launch = read('launch-core.sh');
  assert.match(unit, /^ExecStart=\/bin\/bash \/opt\/dsh-sales-workbench\/deploy\/linux\/launch-core\.sh$/m);
  assert.doesNotMatch(unit, /^ExecStartPre=/m);
  assert.match(read('preflight.sh'), /^node=\$\{DSH_NODE:-\/usr\/bin\/node\}$/m);
  assert.match(launch, /^node=\$\{DSH_NODE:-\/usr\/bin\/node\}\nbash "\$here\/preflight.sh" core\nexec "\$node" "\$root\/sales-inbox\/server.mjs" --data-dir "\$DSH_SALES_LAB_DATA" --config "\$DSH_SALES_CORE_CONFIG"$/m);
});

test('enabling the office gateway links its start, stop and restart to Core', () => {
  const gateway = read('systemd/dsh-office-gateway.service');
  for (const directive of ['After', 'Requires', 'PartOf', 'WantedBy']) {
    assert.ok(gateway.split('\n').some(line => line.startsWith(directive + '=') &&
      line.slice(directive.length + 1).trim().split(/\s+/).includes('dsh-sales-core.service')), directive);
  }
  assert.match(gateway, /^Restart=on-failure$/m);
});

test('the HTTPS Nginx server sets HSTS on all responses with no location override', () => {
  const nginx = read('nginx/sales.conf');
  assert.match(nginx, /server \{\s+listen 443 ssl;[^{}]*\n    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;/);
  assert.equal([...nginx.matchAll(/^\s*add_header\b/gm)].length, 1);
  assert.doesNotMatch(read('nginx/proxy-common.conf'), /\badd_header\b/);
});

function resolveBash(paths) {
  if (process.platform !== 'win32') return { command: 'bash', args: paths };
  const git = spawnSync('git', ['--exec-path'], { encoding: 'utf8' });
  const roots = [];
  if (git.status === 0 && git.stdout.trim()) {
    // Git for Windows: <root>/mingw64/libexec/git-core
    roots.push(resolve(git.stdout.trim(), '../../..'));
  }
  roots.push('C:\\Program Files\\Git');
  // Portable installations also expose <root>/cmd/git.exe on PATH.
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (dir && existsSync(join(dir, 'git.exe'))) roots.push(resolve(dir, '..'));
  }
  for (const root of roots) {
    const bin = join(root, 'bin');
    const usrBin = join(root, 'usr', 'bin');
    const command = [join(bin, 'bash.exe'), join(usrBin, 'bash.exe')].find(existsSync);
    if (!command) continue;
    const env = { ...process.env };
    const key = Object.keys(env).find(name => name.toUpperCase() === 'PATH') || 'PATH';
    env[key] = [usrBin, bin, env[key]].join(delimiter);
    return { command, args: paths.map(path => path.replaceAll('\\', '/')), env };
  }
  const converted = paths.map(path => {
    const result = spawnSync('wsl.exe', ['--exec', 'wslpath', '-a', '-u', path], { encoding: 'utf8' });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  });
  return { command: 'wsl.exe', args: ['--exec', 'bash', ...converted] };
}

test('Harness may append its own settings to the profile patch but not change the shipped entries', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-patch-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const template = join(dir, 'template.yml');
  const file = join(dir, 'profile.yml');
  const script = fileURLToPath(new URL('../deploy/linux/patch-template-check.sh', import.meta.url));
  const { command, args, env } = resolveBash([script, template, file]);
  const shipped = '- id: dsh-audio\n  config:\n    backend: api\n';
  writeFileSync(template, shipped);
  const check = content => {
    writeFileSync(file, content);
    const result = spawnSync(command, args, { env, encoding: 'utf8' });
    if (result.error) throw result.error;
    assert.ok([0, 1].includes(result.status), result.stderr || 'bash exited with ' + result.status);
    return result.status;
  };
  assert.equal(check(shipped), 0);
  assert.equal(check(shipped + '- id: ui-settings-general\n  config:\n    welcomeNoticeVersion: 2026-09-28.1\n'), 0);
  assert.equal(check(shipped + '    language: en\n'), 1);
  assert.equal(check(shipped.replace('api', 'local')), 1);
  assert.equal(check('- id: other\n' + shipped), 1);
  assert.equal(check(''), 1);
});

test('the Harness sidebar opens the workbench without local collection', () => {
  const page = readFileSync(new URL('../sales-inbox/sales-team.js', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /desktopOnboarding|collectorPair/);
});

test('办公域与销售域的新录音接口都优先使用 100 MiB，保留其他接口上限', () => {
  const office = read('caddy/hr.Caddyfile');
  const sales = read('caddy/Caddyfile');
  for (const config of [office, sales]) {
    const index = config.indexOf('/sales/m-api/customers/*/recordings');
    assert.ok(index > 0);
    assert.match(config.slice(index), /^[^{]*\{\s*request_body \{\s*max_size 104857600\s+\}/);
    assert.match(config, /600s/);
  }
  assert.match(office, /\/recordings[\s\S]*?handle \{\s*request_body \{\s*max_size 11534336/);
  assert.match(sales, /\/screenshots \{\s*request_body \{\s*max_size 67108864/);
});
