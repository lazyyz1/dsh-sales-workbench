import assert from 'node:assert/strict';
import { runNodeCli } from './fixtures/node-cli.mjs';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { issueDevMobileSession } from '../scripts/dev-mobile-session.mjs';
import { mobileAuth } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const script = fileURLToPath(new URL('../scripts/dev-mobile-session.mjs', import.meta.url));
const ids = { corpId: 'wwA', userId: 'memberA' };
const options = { office: { feishuRoles: { tenant: { boss: { boss: 'boss' } } } }, platform: 'linux', port: 0, syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: '12'.repeat(32) } };

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dev-mobile-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function cli(args, env = {}) {
  return runNodeCli(script, args, { NODE_ENV: 'test', ...env });
}

function fixture(t) {
  const dataDir = folder(t);
  const config = join(dataDir, 'core.json');
  writeFileSync(config, JSON.stringify(options));
  const storage = initializeWorkbench(dataDir);
  const accounts = createSalesAccounts({ storage, office: options.office });
  const login = name => accounts.directory.login({ appId: 'app1', tenantKey: 'tenant', userId: name, openId: 'ou_' + name, name }).id;
  const seller = login('seller');
  const boss = login('boss');
  accounts.directory.manage(boss, boss, 'role', 'manager');
  const args = (kind = 'sales_wecom', id = seller) => ['--data-dir', dataDir, '--config', config, '--person-id', id, '--kind', kind];
  return { dataDir, accounts, storage, seller, boss, args };
}

test('非回环 origin、云端配置和生产环境均在访问数据库前拒绝', async t => {
  const dataDir = folder(t);
  for (const origin of ['https://example.org', 'http://192.168.0.1', 'http://127.0.0.1.example.org',
    'http://localhost@evil.test', 'http://127.1', 'file://localhost', 'http://localhost/sales', 'http://[::2]']) {
    await assert.rejects(issueDevMobileSession({ dataDir, origin, personId: 'P-1', kind: 'boss_feishu' }), /回环地址/);
  }
  const config = join(dataDir, 'core.json');
  writeFileSync(config, '{"cloud":true}');
  const args = ['--data-dir', dataDir, '--kind', 'boss_feishu', '--person-id', 'P-1'];
  for (const r of [cli([...args, '--config', config]), cli(args, { NODE_ENV: 'production' }),
    cli(args, { DSH_SALES_CORE_CONFIG: config }), cli(args, { DSH_SALES_CORE_CONFIG: '' })]) {
    assert.equal(r.status, 1);
    assert.match(r.stderr, /仅限本机开发调试，禁止在云端\/生产环境签发调试码/);
    assert.equal(r.stdout, '');
  }
  assert.deepEqual(readdirSync(dataDir), ['core.json']);
});

test('销售和老板通过运行中的本地 HTTP 服务换出有效 Bearer，同一码仅能兑换一次', async t => {
  const f = fixture(t);
  f.accounts.directory.bind(f.seller, ids);
  const server = await startWorkbenchServer({ dataDir: f.dataDir, config: options,
    logger: { log() {}, warn() {}, error() {} }, fetch: async () => { throw new Error('测试禁止外部请求'); } });
  try {
    for (const [kind, personId, next] of [['sales_wecom', f.seller, '/sales/m/sidebar?corpId=wwA&externalId=ext1'],
      ['boss_feishu', f.boss, '/sales/m/redline']]) {
      const before = Date.now();
      const r = cli([...f.args(kind, personId), '--origin', server.origin, '--json', '--next', next]);
      assert.equal(r.status, 0, r.stderr);
      const grant = JSON.parse(r.stdout);
      assert.deepEqual(grant, { kind, personId, next, expiresInSec: 60, code: grant.code, url: grant.url });
      const url = new URL(next, server.origin);
      url.searchParams.set('code', grant.code);
      assert.equal(grant.url, url.href);
      const digest = createHash('sha256').update(grant.code).digest('hex');
      const row = f.storage.read(db => db.prepare('SELECT expires_at FROM mobile_one_time WHERE digest=?').get(digest));
      assert.ok(row.expires_at >= before + 60_000 && row.expires_at <= Date.now() + 60_000);
      const exchange = () => fetch(server.origin + '/sales/m-api/auth/exchange', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: grant.code }) });
      const res = await exchange();
      assert.equal(res.status, 200);
      const { token, person, sessionKind } = await res.json();
      assert.equal(person.id, personId);
      assert.equal(sessionKind, kind);
      const sessions = createMobileSessions({ accounts: f.accounts, storage: f.storage });
      const signedIn = mobileAuth(new Request(server.origin, { headers: { authorization: 'Bearer ' + token } }), { sessions, sessionKind: kind });
      assert.equal(signedIn.actor.realActorId, personId);
      assert.equal((await exchange()).status, 401);
    }
  } finally { await server.stop(); f.storage.close(); }
});

test('多条已核验绑定须指定企业与成员，跳转经过 safeMobileNext', t => {
  const f = fixture(t);
  try {
    f.accounts.directory.bind(f.seller, ids);
    f.accounts.directory.bind(f.seller, { corpId: 'wwB', userId: 'memberB' });
    const ambiguous = cli(f.args());
    assert.equal(ambiguous.status, 1);
    assert.match(ambiguous.stderr, /多条.*--corp-id.*--user-id/);
    assert.equal(cli([...f.args(), '--corp-id', 'wwB']).status, 1);
    const explicit = cli([...f.args(), '--corp-id', 'wwB', '--user-id', 'memberB', '--next', 'https://evil.test/']);
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.match(explicit.stdout.trim(), /^http:\/\/127\.0\.0\.1:13093\/sales\/m\/\?code=[\w-]{43}$/);
    const grant = f.storage.read(db => JSON.parse(db.prepare("SELECT payload FROM mobile_one_time WHERE kind='exchange'").get().payload));
    assert.deepEqual([grant.corpId, grant.userId, grant.next], ['wwB', 'memberB', '/sales/m/']);
    for (const origin of ['http://localhost:13093', 'http://[::1]:13093']) {
      const result = cli([...f.args('boss_feishu', f.boss), '--origin', origin]);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(new URL(result.stdout.trim()).origin, origin);
    }
  } finally { f.storage.close(); }
});

test('真实签发入口拒绝未核验绑定、无销售岗位和无看板权限的员工', t => {
  const f = fixture(t);
  const denied = (args, message) => {
    const r = cli(args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
    assert.equal(r.stdout, '');
  };
  try {
    f.accounts.directory.bind(f.seller, ids, { bindingStatus: 'pending-verify' });
    denied(f.args(), /企微账号的绑定已失效/);
    denied([...f.args(), '--corp-id', ids.corpId, '--user-id', ids.userId], /企微账号的绑定已失效/);
    denied(f.args('boss_feishu', f.seller), /销售看板权限已撤销/);
    f.accounts.directory.setBindingStatus(f.seller, f.seller, 'verified');
    f.storage.transaction(() => f.storage.read(db => db.prepare('INSERT OR REPLACE INTO people_access VALUES (?,?,?)')
      .run(f.seller, '["hr_admin"]', '[]')));
    denied(f.args(), /销售岗位已撤销/);
    assert.equal(f.storage.read(db => db.prepare("SELECT count(*) AS n FROM mobile_one_time WHERE kind='exchange'").get().n), 0);
  } finally { f.storage.close(); }
});
