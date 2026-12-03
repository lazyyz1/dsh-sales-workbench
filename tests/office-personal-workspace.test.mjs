import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { prepareUserProfile } from '../deploy/linux/office-gateway.mjs';
import { apply } from '../deploy/linux/personal-workspace.mjs';

test('个人实例按进程工作目录登记「我的工作」，复用旧工作区并保留成员', async () => {
  const workspace = { title: 'P-old', sessionIds: ['old-session'], setTitle(title) { this.title = title; } };
  const registry = { create(path, title) {
    assert.equal(path, process.cwd());
    assert.equal(title, '我的工作');
    return workspace;
  } };
  await apply({ workspaceRegistry: registry });
  await apply({ workspaceRegistry: registry });
  assert.equal(workspace.title, '我的工作');
  assert.deepEqual(workspace.sessionIds, ['old-session']);
});

async function upgradeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'office-upgrade-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const packages = join(root, 'runtime/node_modules/@deepseek-ai');
  function write(name, content) {
    const path = join(packages, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  }
  write('dsh-client-ui-workspace/package.json', JSON.stringify({ name: '@deepseek-ai/dsh-client-ui-workspace' }));
  const client = write('dsh-client-ui-workspace/lib/client.js', [
    'const target = workspaceId ?? currentWorkspaceId ?? recent;',
    'let target = workspace?.workspaceId ?? recentWorkspace(workspaces.items, sessions.byId);',
    'if (initial !== "waiting") return;',
  ].join('\n'));
  write('dsh-app-boot/index.js', "exports.loadOptionalPatches = (_, file) => JSON.parse(require('node:fs').readFileSync(file, 'utf8'));");
  const preset = write('dsh-web-app/presets/standard.patch.yml', JSON.stringify([
    { insert: [{ id: 'preset-standard', config: { plugins: [{ id: 'tool-bash' }, { id: 'tool-fs' }] } }] },
  ]));
  const warnings = t.mock.method(console, 'warn', () => {});
  async function prepare() {
    const { profile } = await prepareUserProfile({ personId: 'P-employee', isAdmin: false, repoRoot: root,
      usersRoot: join(root, 'homes'), workspacesRoot: join(root, 'workspaces'), env: {} });
    return readFileSync(join(profile, 'cordis.patch.yml'), 'utf8');
  }
  const original = await prepare();
  assert.match(original, /- id: ui-workspace\n  disabled: true/);
  assert.match(original, /id: office-personal-workspace/);
  assert.match(original, /- id: preset-standard/);
  assert.equal(warnings.mock.callCount(), 0);
  return { client, preset, prepare, warnings };
}

test('工作区包升级不兼容时，重写旧 profile，保留原生界面和员工预设适配', async t => {
  const { client, prepare, warnings } = await upgradeFixture(t);
  writeFileSync(client, '// 新版导航实现');
  const patch = await prepare();
  assert.doesNotMatch(patch, /- id: ui-workspace\b|office-personal-workspace|office-workspace\/index/);
  assert.match(patch, /- id: preset-standard/);
  assert.equal(warnings.mock.callCount(), 1);
  assert.match(warnings.mock.calls[0].arguments[0], /个人工作区适配失败/);
});

test('员工标准预设缺失时，仍写入个人工作区配置并禁用 shell 工具', async t => {
  const { preset, prepare, warnings } = await upgradeFixture(t);
  unlinkSync(preset);
  const patch = await prepare();
  assert.doesNotMatch(patch, /- id: preset-standard/);
  assert.match(patch, /- id: ui-workspace\n  disabled: true/);
  assert.match(patch, /id: office-personal-workspace/);
  for (const id of ['tool-bash', 'tool-pwsh', 'bash-sandbox', 'pwsh-sandbox', 'tool-jobs']) {
    assert.ok(patch.includes(`- id: ${id}\n  disabled: true\n`));
  }
  assert.equal(warnings.mock.callCount(), 1);
  assert.match(warnings.mock.calls[0].arguments[0], /员工标准预设适配失败/);
});

const runtime = process.env.DSH_OFFICE_TEST_RUNTIME ?? fileURLToPath(new URL('../runtime', import.meta.url));
const runtimeRequire = createRequire(join(resolve(runtime), 'package.json'));
let runtimeReady = true;
try { runtimeRequire.resolve('@deepseek-ai/dsh-client-ui-workspace'); }
catch (error) {
  if (process.env.DSH_OFFICE_TEST_RUNTIME || error.code !== 'MODULE_NOT_FOUND') throw error;
  runtimeReady = false;
}

// 运行发布包中的真实导航方法，仅替换渲染依赖和会话创建的远端边界。
function navigationFor(client, items) {
  let factory;
  const loader = { load(bundle) { factory = bundle.factory; } };
  vm.runInNewContext(client.replace('exports.apply = apply;', 'exports.Navigation = UiWorkspaceService;'),
    { window: { __ModuleLoader__: loader }, AbortSignal });
  const { Navigation } = factory(() => ({ Service: class {}, Component: class {} }));
  const navigation = Object.create(Navigation.prototype);
  const list = { phase: 'ready', items, archivedSessionIds: [] };
  const sessions = { phase: 'ready', ids: ['last-hr'], byId: { 'last-hr': { updatedAt: Date.now() } } };
  const targets = [];
  Object.assign(navigation, {
    workspaces: { list: { getSnapshot: () => list } }, sessions: { list: { getSnapshot: () => sessions } },
    mainReference: { sessionId: 'last-hr' }, selection: { getSnapshot: () => ({}) },
    ctx: { layout: { beginNavigation: () => new AbortController().signal } }, lifetime: new AbortController(),
    async openWorkspaceSession(id) { targets.push(id); }, async connectWorkspace(id) { targets.push(id); },
  });
  return { navigation, targets, list, sessions };
}

test('个人 profile 的首个会话和通用新会话都选个人目录，显式人事选择优先', { skip: !runtimeReady && '需安装 runtime 依赖' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'office-personal-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repoRoot = join(root, 'repo');
  mkdirSync(repoRoot);
  symlinkSync(resolve(runtime), join(repoRoot, 'runtime'), 'junction');
  const options = { personId: 'P-employee', isAdmin: false, usersRoot: join(root, 'homes'),
    workspacesRoot: join(root, 'workspaces'), repoRoot, env: { DEEPSEEK_API_KEY: 'offline-fixture' } };
  const { workspace, profile } = await prepareUserProfile(options);
  const path = realpathSync.native(workspace);
  // 同名的其他目录以及更新、更靠前、当前打开的人事会话都不应改变默认值。
  const items = [
    { workspaceId: 'hr', path: root, title: '人事 AI', sessionIds: ['last-hr'] },
    { workspaceId: 'other', path: repoRoot, title: '我的工作', sessionIds: [], createdAt: '2020-01-01' },
    { workspaceId: 'personal', path, title: '我的工作', sessionIds: [], createdAt: '2020-01-01' },
  ];
  const stock = navigationFor(readFileSync(runtimeRequire.resolve('@deepseek-ai/dsh-client-ui-workspace/client'), 'utf8'), items);
  stock.navigation.startSession();
  assert.deepEqual(stock.targets, ['hr']);
  const office = navigationFor(readFileSync(join(profile, 'office-workspace/client.js'), 'utf8'), items);
  await office.navigation.restoreSelection(office.list, office.sessions);
  office.navigation.startSession();
  office.navigation.startSession('hr');
  assert.deepEqual(office.targets, ['personal', 'personal', 'hr']);

  const patches = runtimeRequire('@deepseek-ai/dsh-app-boot').loadOptionalPatches('test', join(profile, 'cordis.patch.yml'));
  const tools = patches.find(row => row.id === 'preset-standard').config.plugins.map(row => row.id);
  assert.ok(tools.includes('tool-fs'));
  for (const id of ['tool-bash', 'tool-pwsh', 'tool-jobs']) assert.ok(!tools.includes(id));
});
