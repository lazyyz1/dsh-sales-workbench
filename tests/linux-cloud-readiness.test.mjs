import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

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
});

test('Linux Harness configures the audio bundle for SiliconFlow with an environment-only API key', () => {
  const patch = read('harness/cordis.patch.yml');
  assert.match(patch, /^- id: dsh-audio\n  disabled: !!js "!process\.env\.DSH_SALES_ASR_API_KEY"\n  config:\n/m);
  assert.match(patch, /^    backend: api\n    language: zh\n    apiBaseUrl: 'https:\/\/api\.siliconflow\.cn\/v1'\n    apiModel: 'FunAudioLLM\/SenseVoiceSmall'\n    timeoutMs: 180000\n/m);
  assert.match(patch, /^    apiKey: !!js "process\.env\.DSH_SALES_ASR_API_KEY \|\| ''"$/m);
  assert.match(read('config/harness.env.example'), /^# DSH_SALES_ASR_API_KEY=$/m);
});

test('both public proxy templates route the exact Boss Board v1 root and its subpaths', () => {
  const nginx = read('nginx/sales.conf');
  for (const location of ['location = /api/boss-board/v1', 'location ^~ /api/boss-board/v1/']) {
    assert.ok(nginx.includes(location + ' {\n        include /etc/nginx/dsh-sales/proxy-common.conf;'));
  }
  const paths = read('caddy/Caddyfile').match(/^\s*@sales path ([^\n]+)/m)[1].split(/\s+/);
  for (const path of ['/api/boss-board/v1', '/api/boss-board/v1/*']) assert.ok(paths.includes(path));
});

test('the Core service runs preflight and startup through the same configured Node binary', () => {
  const unit = read('systemd/dsh-sales-core.service');
  const launch = read('launch-core.sh');
  assert.match(unit, /^ExecStart=\/bin\/bash \/opt\/dsh-sales-workbench\/deploy\/linux\/launch-core\.sh$/m);
  assert.doesNotMatch(unit, /^ExecStartPre=/m);
  assert.match(read('preflight.sh'), /^node=\$\{DSH_NODE:-\/usr\/bin\/node\}$/m);
  assert.match(launch, /^node=\$\{DSH_NODE:-\/usr\/bin\/node\}\nbash "\$here\/preflight.sh" core\nexec "\$node" "\$root\/sales-inbox\/server.mjs" --data-dir "\$DSH_SALES_LAB_DATA" --config "\$DSH_SALES_CORE_CONFIG"$/m);
});

test('the HTTPS Nginx server sets HSTS on all responses with no location override', () => {
  const nginx = read('nginx/sales.conf');
  assert.match(nginx, /server \{\s+listen 443 ssl;[^{}]*\n    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;/);
  assert.equal([...nginx.matchAll(/^\s*add_header\b/gm)].length, 1);
  assert.doesNotMatch(read('nginx/proxy-common.conf'), /\badd_header\b/);
});
