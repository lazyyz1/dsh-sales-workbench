import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildUserCordisPatch } from '../deploy/linux/office-gateway.mjs';
import { apply, prepareOfficePanels } from '../deploy/linux/office-panels.mjs';

function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), 'office-panels-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function setup(t, plugins, path, { saved, current = null, mounted = [] } = {}) {
  const profile = temporary(t);
  prepareOfficePanels(profile, 'P-employee', plugins);
  const source = readFileSync(join(profile, 'office-panels/client.js'), 'utf8');
  const queued = [];
  let app, slotsChanged, panelChanged;
  const selected = [];
  const window = { location: new URL(path, 'https://office.example'), __ModuleLoader__: { load(bundle) { app = bundle.factory(); } } };
  runInNewContext(source, {
    window, URLSearchParams, queueMicrotask: task => queued.push(task),
    sessionStorage: { getItem: () => saved, setItem: (_, value) => { saved = value; } },
  });
  const selectPanel = panel => {
    assert.ok(panel === null || mounted.includes(panel));
    current = panel;
    selected.push(panel);
    panelChanged();
  };
  app.apply({
    slots: {
      entries: () => mounted.map(key => ({ options: { key } })),
      subscribe(_, listener) { slotsChanged = listener; return () => {}; },
    },
    layout: {
      selectPanel,
      panelInfo: {
        getSnapshot: () => ({ activePanelId: current }),
        subscribe(listener) { panelChanged = listener; return () => {}; },
      },
    },
  });
  return {
    selected, selectPanel,
    flush() { for (const task of queued.splice(0)) task(); },
    register(...panels) { mounted.push(...panels); slotsChanged(); },
  };
}

test('显式入口等待对应面板注册，并覆盖现有面板和上次访问记录', t => {
  const sales = setup(t, ['sales', 'boss'], '/?sales-entry=workbench#boss-board',
    { saved: 'hr-workbench', current: 'boss-board', mounted: ['boss-board'] });
  sales.flush();
  assert.deepEqual(sales.selected, []);
  sales.register('sales-mine');
  sales.flush();
  assert.deepEqual(sales.selected, ['sales-mine']);
  sales.selectPanel('boss-board');
  sales.register('sales-archive');
  sales.flush();
  assert.deepEqual(sales.selected, ['sales-mine', 'boss-board']);

  const hr = setup(t, ['hr'], '/?panel=hr-workbench&attendance=week',
    { saved: 'conversation', mounted: ['hr-workbench'] });
  hr.flush();
  assert.deepEqual(hr.selected, ['hr-workbench']);
});

test('无入口时从无权面板回退到首个岗位，并保留有权面板及会话选择', t => {
  for (const [saved, expected] of [['hr-workbench', ['sales-mine']], ['boss-board', ['boss-board']], ['conversation', []]]) {
    const shell = setup(t, ['sales', 'boss'], '/', { saved, mounted: ['sales-mine', 'boss-board'] });
    shell.flush();
    assert.deepEqual(shell.selected, expected);
  }
});

test('工作记录面板可以作为唯一入口，也可以在 HR 工作台打开', t => {
  const onlyJournal = setup(t, ['work-journal'], '/?panel=work-journal',
    { saved: 'sales-mine', mounted: ['work-journal'] });
  onlyJournal.flush();
  assert.deepEqual(onlyJournal.selected, ['work-journal']);
  const withHr = setup(t, ['hr', 'work-journal'], '/?panel=work-journal',
    { saved: 'hr-workbench', mounted: ['hr-workbench', 'work-journal'] });
  withHr.flush();
  assert.deepEqual(withHr.selected, ['work-journal']);
  const patch = buildUserCordisPatch({ plugins: ['work-journal'] });
  assert.match(patch, /- id: sales-inbox\n  disabled: true/);
  assert.doesNotMatch(patch, /- id: work-journal\n  disabled: true/);
});

test('员工 profile 在注册前隔离人事 UI、老板看板、插件管理和自动化任务', () => {
  const disable = plugins => new Set([...buildUserCordisPatch({ plugins }).matchAll(/^- id: ([\w-]+)\n  disabled: true$/gm)]
    .map(match => match[1]));
  const hrPatch = readFileSync(new URL('../plugins/dsh-hr-workbench/cordis.patch.yml', import.meta.url), 'utf8');
  const hrModules = [...hrPatch.matchAll(/id: (hr-native-ui-[\w-]+)/g)].map(match => match[1]);
  assert.ok(hrModules.includes('hr-native-ui-shell'));
  const sales = disable(['sales']);
  for (const id of [...hrModules, 'hr-workbench-native', 'hr-native-boss-board-view', 'boss-board', 'ui-plugin-manager', 'ui-schedule']) {
    assert.ok(sales.has(id), id);
  }
  assert.ok(!sales.has('sales-inbox'));
  const boss = disable(['boss']);
  for (const id of [...hrModules, 'sales-inbox']) assert.ok(boss.has(id), id);
  for (const id of ['hr-workbench-native', 'hr-native-boss-board-view', 'boss-board']) assert.ok(!boss.has(id), id);
  const hr = disable(['hr']);
  assert.ok(!hr.has('hr-native-ui-shell'));
  assert.ok(hr.has('sales-inbox') && hr.has('boss-board'));
});

test('移除旧人事 AI 工作区登记时只匹配配置路径，并保留同名其他目录', async t => {
  const root = temporary(t);
  const restrictedWorkspace = join(root, 'hr-ai');
  mkdirSync(restrictedWorkspace);
  const removed = [];
  const workspaceRegistry = {
    list: () => [
      { id: 'old', title: '人事 AI', path: realpathSync.native(restrictedWorkspace) },
      { id: 'other', title: '人事 AI', path: join(root, 'other') },
    ],
    delete: async id => removed.push(id),
  };
  await apply({ workspaceRegistry });
  assert.deepEqual(removed, []);
  await apply({ workspaceRegistry }, { restrictedWorkspace });
  assert.deepEqual(removed, ['old']);
  assert.equal(realpathSync.native(restrictedWorkspace), workspaceRegistry.list()[0].path);
});
