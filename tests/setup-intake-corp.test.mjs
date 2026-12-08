import assert from 'node:assert/strict';
import { runNodeCli } from './fixtures/node-cli.mjs';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { setupIntakeCorp, listIntakeCorps } from '../scripts/setup-intake-corp.mjs';
import { createIntakeMasterService } from '../sales-inbox/modules/intake-master/service.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const script = fileURLToPath(new URL('../scripts/setup-intake-corp.mjs', import.meta.url));
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'setup-corp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbFile = join(dir, 'intake-master.sqlite');
  const cli = (args, env) => runNodeCli(script, ['--db-file', dbFile, ...args], env);
  return { dir, dbFile, cli, setup: (o = {}) => setupIntakeCorp({ dbFile, corpId: 'wwDemo', ...o }) };
}

test('只读列表与试运行不会创建数据库；现有库的试运行保留内容和修改时间', t => {
  const f = fixture(t);
  const missing = f.cli(['--list']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /找不到/);
  const args = ['--corp-id', 'wwDemo', '--name', '销售'];
  const preview = f.cli([...args, '--dry-run']);
  assert.equal(preview.status, 0, preview.stderr);
  assert.deepEqual(readdirSync(f.dir), []);
  const initial = f.setup({ name: '销售' });
  assert.deepEqual(JSON.parse(preview.stdout), initial);
  const bytes = readFileSync(f.dbFile);
  const mtime = statSync(f.dbFile, { bigint: true }).mtimeNs;
  const changed = f.setup({ dryRun: true, owner: 'm1', name: '预览', ignoreMember: ['user1'] });
  assert.equal(changed.name, '预览');
  assert.equal(listIntakeCorps(f)[0].name, '销售');
  assert.deepEqual(readFileSync(f.dbFile), bytes);
  assert.equal(statSync(f.dbFile, { bigint: true }).mtimeNs, mtime);
  assert.deepEqual(readdirSync(f.dir), ['intake-master.sqlite']);
});

test('新增、部分更新与重复执行保留未指定的字段、归属、忽略原因和更新时间', t => {
  const f = fixture(t);
  const routes = { deptName: { 北区: 'oc_north' } };
  const file = join(f.dir, 'routes.json');
  writeFileSync(file, JSON.stringify(routes));
  const res = f.cli(['--corp-id', 'wwDemo', '--name', '原名', '--agent-id', '100',
    '--secret-env', 'WECOM_SECRET', '--callback-token-env', 'env:CB_TOKEN', '--aes-key-env', 'AES_KEY',
    '--feishu-app-id', 'cli_demo', '--feishu-app-secret-env', 'FS_SECRET', '--feishu-base', 'base',
    '--feishu-table', 'tbl', '--feishu-chat-id', 'oc_chat', '--routes-file', file, '--owner', 'shadow',
    '--ignore-member', 'a', '--ignore-member', 'b', '--cutoff-at', '2024-02-29T08:00:00+08:00']);
  assert.equal(res.status, 0, res.stderr);
  const db = new DatabaseSync(f.dbFile);
  try {
    const get = () => ({ ...db.prepare('SELECT * FROM wecom_corps').get() });
    const first = get();
    assert.equal(first.status, 'active');
    assert.equal(first.poll_interval_sec, 60);
    assert.deepEqual(JSON.parse(first.business_line_routes_json), routes);
    assert.deepEqual([first.secret_enc, first.callback_token_enc, first.aes_key_enc, first.feishu_app_secret_enc],
      ['env:WECOM_SECRET', 'env:CB_TOKEN', 'env:AES_KEY', 'env:FS_SECRET']);
    db.exec("UPDATE ignored_members SET reason='人工维护' WHERE userid='a'");
    const update = { name: '新名', status: 'disabled', pollIntervalSec: '15', ignoreMember: ['a'] };
    f.setup(update);
    const second = get();
    assert.deepEqual(second, { ...first, name: '新名', status: 'disabled', poll_interval_sec: 15, updated_at: second.updated_at });
    assert.deepEqual(f.setup(update).ignored_members, ['a', 'b']);
    assert.deepEqual(get(), second);
    assert.equal(db.prepare("SELECT reason FROM ignored_members WHERE userid='a'").get().reason, '人工维护');
    assert.equal(db.prepare('SELECT owner FROM publisher_authority').get().owner, 'shadow');
  } finally { db.close(); }
});

test('拒绝非法密钥、主体与选项，错误信息不回显输入，也不产生部分写入', t => {
  const f = fixture(t);
  for (const key of ['secretEnv', 'callbackTokenEnv', 'aesKeyEnv', 'feishuAppSecretEnv']) {
    for (const value of ['plaintext', 'env:1NAME', 'env:A-B', 'env:', 'env:MY KEY']) {
      assert.throws(() => f.setup({ [key]: value }), /仅接受 env:NAME/);
    }
  }
  for (const options of [{ corpId: 'ww:bad' }, { status: 'enabled' }, { owner: 'host' }, { ownerTarget: 'tbl' },
    { cutoffAt: '2025-02-29T10:00:00Z' }, { cutoffAt: 'tomorrow' }, { cutoffAt: '2025-01-01' },
    { pollIntervalSec: 0 }, { pollIntervalSec: '1.5' }, { ignoreMember: ['bad:id'] },
    { routesJson: 'null' }, { routesJson: '[]' }, { routesJson: '{}', routesFile: 'missing' }]) {
    assert.throws(() => f.setup(options));
  }
  const sentinel = 'plaintext-do-not-echo!';
  for (const args of [['--secret-env', sentinel], ['--secret-env', sentinel, '--secret-env', 'VALID_NAME'],
    ['--routes-json', sentinel], [sentinel]]) {
    const r = f.cli(['--corp-id', 'wwDemo', ...args]);
    assert.equal(r.status, 1);
    assert.ok(!(r.stdout + r.stderr).includes(sentinel));
  }
  assert.ok(!existsSync(f.dbFile));
});

test('按部署的目录和文件优先级选库；多主体的归属独立列出', t => {
  const f = fixture(t);
  const alternate = join(f.dir, 'alternate.db');
  const env = { INTAKE_DB_FILE: alternate, INTAKE_DATA_DIR: join(f.dir, 'unused') };
  const run = (args, overrides = {}) => {
    const r = runNodeCli(script, args, { ...env, ...overrides });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  run(['--corp-id', 'wwA', '--data-dir', f.dir, '--owner', 'm1']);
  assert.ok(!existsSync(f.dbFile));
  run(['--corp-id', 'wwB', '--owner', 'shadow', '--owner-target', 'oc_b']);
  assert.deepEqual(run(['--list']).map(c => [c.corp_id, c.publisher_authority]), [
    ['wwA', [{ target_key: '*', owner: 'm1' }]], ['wwB', [{ target_key: 'oc_b', owner: 'shadow' }]],
  ]);
  run(['--data-dir', f.dir, '--corp-id', 'wwC'], { INTAKE_DB_FILE: '' });
  assert.deepEqual(run(['--db-file', f.dbFile, '--list']).map(c => c.corp_id), ['wwC']);
  assert.ok(!existsSync(env.INTAKE_DATA_DIR));
});

test('一次写入失败时回滚主体、归属和忽略列表，CLI 不回显数据库错误内容', t => {
  const f = fixture(t);
  f.setup({ name: '旧', owner: 'shadow' });
  const db = new DatabaseSync(f.dbFile);
  try {
    db.exec("CREATE TRIGGER reject_member BEFORE INSERT ON ignored_members WHEN NEW.userid='b' BEGIN SELECT RAISE(ABORT,'private-trigger-detail'); END");
    const r = f.cli(['--corp-id', 'wwDemo', '--name', '新', '--owner', 'm1', '--ignore-member', 'a', '--ignore-member', 'b']);
    assert.equal(r.status, 1);
    assert.ok(!(r.stdout + r.stderr).includes('private-trigger-detail'));
    const [corp] = listIntakeCorps(f);
    assert.equal(corp.name, '旧');
    assert.deepEqual(corp.publisher_authority, [{ target_key: '*', owner: 'shadow' }]);
    assert.deepEqual(corp.ignored_members, []);
  } finally { db.close(); }
});

test('真实 M1 服务读取发布归属和 env 引用，目标归属优先于通配符', async t => {
  const f = fixture(t);
  const ref = 'M1_SETUP_TEST_REAL_REF';
  const saved = process.env[ref];
  process.env[ref] = 'fixture-only-secret!';
  t.after(() => { if (saved === undefined) delete process.env[ref]; else process.env[ref] = saved; });
  f.setup({ secretEnv: 'env:' + ref, owner: 'shadow' });
  let authenticated = false;
  const service = createIntakeMasterService({ dbFile: f.dbFile, requestIntervalMs: 0, fetchImpl: async url => {
    if (url.pathname.endsWith('/gettoken')) {
      authenticated = url.searchParams.get('corpsecret') === process.env[ref];
      return Response.json({ errcode: 0, access_token: 'fixture', expires_in: 7200 });
    }
    assert.ok(url.pathname.endsWith('/get_follow_user_list'));
    return Response.json({ errcode: 0, follow_user: [] });
  } });
  try {
    const owns = key => service.store.isM1UniquePublisher('wwDemo', key);
    assert.equal(owns('tbl'), false);
    f.setup({ owner: 'm1' });
    assert.equal(owns('tbl'), true);
    f.setup({ owner: 'shadow', ownerTarget: 'tbl' });
    f.setup({ name: '改名' });
    assert.equal(owns('tbl'), false);
    assert.equal(owns('other'), true);
    await service.pollCorp('wwDemo');
    assert.ok(authenticated);
  } finally { await service.close(); }
});

test('verify-env 核对合并后的引用，失败和成功均仅输出引用与布尔值', t => {
  const f = fixture(t);
  const env = { SETUP_TEST_OK: 'fixture-opaque-value!', SETUP_TEST_EMPTY: '' };
  const args = ['--corp-id', 'wwDemo', '--secret-env', 'SETUP_TEST_OK', '--aes-key-env', 'SETUP_TEST_EMPTY'];
  for (const mode of [[], ['--dry-run']]) {
    const r = f.cli([...args, '--verify-env', ...mode], env);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /"env:SETUP_TEST_EMPTY":false/);
    assert.match(r.stderr, /"env:SETUP_TEST_OK":true/);
    assert.match(r.stderr, /"missing":\["env:SETUP_TEST_EMPTY"\]/);
    assert.ok(!(r.stdout + r.stderr).includes(env.SETUP_TEST_OK));
    assert.ok(!existsSync(f.dbFile));
  }
  env.SETUP_TEST_EMPTY = 'second-opaque-value!';
  for (const mode of [args, ['--list']]) {
    const r = f.cli([...mode, '--verify-env'], env);
    assert.equal(r.status, 0, r.stderr);
    const json = JSON.parse(r.stdout);
    assert.deepEqual((Array.isArray(json) ? json[0] : json).env, { 'env:SETUP_TEST_OK': true, 'env:SETUP_TEST_EMPTY': true });
    assert.ok(Object.values(env).every(secret => !(r.stdout + r.stderr).includes(secret)));
  }
  const failed = f.cli(['--corp-id', 'wwDemo', '--owner', 'm1', '--verify-env'], { ...env, SETUP_TEST_OK: '' });
  assert.equal(failed.status, 1);
  assert.deepEqual(listIntakeCorps(f)[0].publisher_authority, []);
  const db = new DatabaseSync(f.dbFile);
  try { db.prepare('UPDATE wecom_corps SET aes_key_enc=?').run(env.SETUP_TEST_EMPTY); } finally { db.close(); }
  const listed = f.cli(['--list']);
  assert.equal(listed.status, 0);
  assert.ok(JSON.parse(listed.stdout)[0].aes_key_enc.invalidReference);
  assert.ok(!(listed.stdout + listed.stderr).includes(env.SETUP_TEST_EMPTY));
  assert.throws(() => f.setup({ name: 'blocked' }), /env:NAME/);
});

test('从工作台真实 documents 布局仅提取允许的元数据，显式参数优先', t => {
  const f = fixture(t);
  const storage = initializeWorkbench(f.dir);
  const secret = 'legacy-secret-never-copy!';
  try {
    storage.writeFile('sales-wecom-login.json', { corpId: 'wwLegacy', agentId: '100', agentSecret: secret,
      secret_enc: secret, callbackToken: secret, aesKey: secret, feishuAppSecret: secret,
      feishuChatId: 'oc_chat', ignoredMembers: ['old1', 'old2'] });
    storage.writeFile('customer-dossier-target.json', { base: 'base_old', table: 'tbl_old' });
    storage.doc('wecom-new-friend-groups').set('oc_chat', { since: '2026-11-01T00:00:00Z' });
  } finally { storage.close(); }
  const args = ['--from-workbench', join(f.dir, 'workbench.sqlite')];
  const preview = f.cli([...args, '--dry-run']);
  assert.equal(preview.status, 0, preview.stderr);
  assert.deepEqual(JSON.parse(preview.stdout).ignored_members, ['old1', 'old2']);
  const written = f.cli([...args, '--agent-id', '200', '--feishu-table', 'tbl_new', '--ignore-member', 'new']);
  assert.equal(written.status, 0, written.stderr);
  assert.ok(!(preview.stdout + written.stdout + written.stderr).includes(secret));
  assert.deepEqual(JSON.parse(written.stdout).ignored_members, ['new']);
  const db = new DatabaseSync(f.dbFile, { readOnly: true });
  try {
    const row = db.prepare('SELECT * FROM wecom_corps').get();
    assert.deepEqual([row.corp_id, row.agent_id, row.feishu_base, row.feishu_table, row.feishu_chat_id, row.cutoff_at],
      ['wwLegacy', '200', 'base_old', 'tbl_new', 'oc_chat', '2026-11-01T00:00:00Z']);
    for (const key of ['secret_enc', 'callback_token_enc', 'aes_key_enc', 'feishu_app_secret_enc']) assert.equal(row[key], null);
  } finally { db.close(); }
  assert.ok(!readFileSync(f.dbFile).includes(Buffer.from(secret)));
});
