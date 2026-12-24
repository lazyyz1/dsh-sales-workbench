import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const clientTemplate = readFileSync(new URL('./office-external-panel-client.js', import.meta.url), 'utf8');
const PATCH_BLOCK =
  '- insert:\n' +
  '    - id: office-external-panels\n' +
  '      name: ./office-external-panels/index.mjs\n';

const sha256Hex = content => createHash('sha256').update(content, 'utf8').digest('hex');

export function prepareOfficeExternalPanels(profile, personId, plugins = []) {
  const entries = [];
  if (Array.isArray(plugins) && plugins.includes('media')) {
    entries.push({ id: 'media-workbench', label: '新媒体工作台', href: '/media', order: 3 });
  }
  if (!entries.length) {
    return { enabled: false, patchBlock: '', outputSha256: '' };
  }
  const folder = join(profile, 'office-external-panels');
  mkdirSync(folder, { recursive: true });
  const config = {
    entries,
    storageKey: 'dsh.office-panel.' + personId,
  };
  const clientCode = clientTemplate.replace('__OFFICE_EXTERNAL_PANEL_CONFIG__', () => JSON.stringify(config));
  const files = {
    'package.json': JSON.stringify({
      name: 'dsh-office-external-panels',
      version: '1.0.0',
      type: 'module',
      exports: { '.': './index.mjs', './client': './client.js', './package.json': './package.json' },
      dsh: { client: { platform: 'web', inject: ['@deepseek-ai/dsh-client-ui-slots'] } },
    }),
    'index.mjs': 'export function apply() {}\n',
    'client.js': clientCode,
  };
  for (const [name, content] of Object.entries(files)) {
    const file = join(folder, name);
    if (!existsSync(file) || readFileSync(file, 'utf8') !== content) {
      writeFileSync(file, content, { mode: 0o600 });
    }
  }
  return {
    enabled: true,
    patchBlock: PATCH_BLOCK,
    outputSha256: sha256Hex(files['package.json'] + '\n' + files['client.js']),
  };
}
