import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

// 个人实例的宿主入口。按目录复用已登记的工作区，包括旧实例从会话历史恢复的记录。
export const inject = ['workspaceRegistry'];
export async function apply(ctx) {
  const workspace = await ctx.workspaceRegistry.create(process.cwd(), '我的工作');
  if (workspace.title !== '我的工作') await workspace.setTitle('我的工作');
}

// Web 的标准预设有独立的工具声明；只禁用宿主 shell 会让普通员工创建会话时卡在预设激活。
export function employeeStandardPresetPatch(runtimePackage) {
  const require = createRequire(runtimePackage);
  const { loadOptionalPatches } = require('@deepseek-ai/dsh-app-boot');
  const file = require.resolve('@deepseek-ai/dsh-web-app/presets/standard.patch.yml');
  const preset = loadOptionalPatches('office-gateway', file).flatMap(row => row.insert ?? [])
    .find(row => row.id === 'preset-standard');
  if (!preset) throw new Error('未找到 Harness 员工标准预设');
  const disabled = new Set(['tool-bash', 'tool-pwsh', 'tool-jobs']);
  const config = { ...preset.config, plugins: preset.config.plugins.filter(row => !disabled.has(row.id)) };
  return `- id: ${preset.id}\n  config: ${JSON.stringify(config)}\n`;
}

// rc.2 在浏览器中决定未指定工作区的目标，没有可配置的默认值。只为个人 profile
// 派生其工作区模块，保留原来的选择器、显式工作区、新建流程和已有会话恢复。
export function preparePersonalWorkspace(profile, directory, runtimePackage) {
  const require = createRequire(runtimePackage);
  const upstream = dirname(require.resolve('@deepseek-ai/dsh-client-ui-workspace/package.json'));
  const manifest = JSON.parse(readFileSync(join(upstream, 'package.json'), 'utf8'));
  let client = readFileSync(join(upstream, 'lib/client.js'), 'utf8');
  const path = JSON.stringify(realpathSync.native(directory));
  const findPersonal = items => `${items}.find(item => item.path === ${path})?.workspaceId`;
  function replaceOnce(pattern, replacement) {
    if (client.split(pattern).length !== 2) throw new Error('Harness 工作区导航已变化，请核对个人工作区适配');
    client = client.replace(pattern, () => replacement);
  }
  replaceOnce('const target = workspaceId ?? currentWorkspaceId ?? recent;', `const target = workspaceId ?? ${findPersonal('workspace.items')};`);
  replaceOnce('let target = workspace?.workspaceId ?? recentWorkspace(workspaces.items, sessions.byId);',
    `let target = ${findPersonal('workspaces.items')};`);
  // 等待宿主注册和工作区快照，不让空快照触发 Harness 的 Documents 首次初始化。
  replaceOnce('if (initial !== "waiting") return;', `if (initial !== "waiting" || !(${findPersonal('this.workspaces.list.getSnapshot().items')})) return;`);

  const target = join(profile, 'office-workspace');
  mkdirSync(target, { recursive: true });
  // Harness 用文件时间生成浏览器资源版本；空闲实例重启时复用相同的资源。
  function writeModuleFile(name, content) {
    const file = join(target, name);
    if (!existsSync(file) || readFileSync(file, 'utf8') !== content) writeFileSync(file, content);
  }
  writeModuleFile('package.json', JSON.stringify({
    name: manifest.name, version: manifest.version, type: 'module',
    exports: { '.': './index.mjs', './client': './client.js', './package.json': './package.json' }, dsh: manifest.dsh,
  }));
  writeModuleFile('index.mjs', `export { inject, apply } from ${JSON.stringify(import.meta.url)};\n`);
  writeModuleFile('client.js', client);
}
