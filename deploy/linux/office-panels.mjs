import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

const source = readFileSync(new URL('./office-panel-client.js', import.meta.url), 'utf8');
const panelIds = { sales: ['sales-mine', 'sales-archive'], boss: ['boss-board'], hr: ['hr-workbench'],
  'work-journal': ['work-journal'] };

export function prepareOfficePanels(profile, personId, plugins) {
  const folder = join(profile, 'office-panels');
  mkdirSync(folder, { recursive: true });
  const config = { panels: plugins.flatMap(plugin => panelIds[plugin] || []), storageKey: 'dsh.office-panel.' + personId };
  const files = {
    'package.json': JSON.stringify({
      name: 'dsh-office-panels', version: '1.0.0', type: 'module',
      exports: { '.': './index.mjs', './client': './client.js', './package.json': './package.json' },
      dsh: { client: { platform: 'web', inject: ['@deepseek-ai/dsh-client-ui-slots'] } },
    }),
    'index.mjs': `export { inject, apply } from ${JSON.stringify(import.meta.url)};\n`,
    'client.js': source.replace('__OFFICE_PANEL_CONFIG__', () => JSON.stringify(config)),
  };
  for (const [name, content] of Object.entries(files)) {
    const file = join(folder, name);
    if (!existsSync(file) || readFileSync(file, 'utf8') !== content) writeFileSync(file, content);
  }
}

export const inject = ['workspaceRegistry'];

export async function apply(ctx, { restrictedWorkspace } = {}) {
  if (!restrictedWorkspace || !isAbsolute(restrictedWorkspace)) return;
  const path = resolve(restrictedWorkspace);
  const canonical = existsSync(path) ? realpathSync.native(path) : path;
  for (const workspace of ctx.workspaceRegistry.list()) {
    // 只移除员工 profile 中的旧登记，保留目录和会话日志。
    if (workspace.path === canonical || workspace.path === path) await ctx.workspaceRegistry.delete(workspace.id);
  }
}
