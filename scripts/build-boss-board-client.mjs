import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = new URL('../boss-board/', import.meta.url);
const normalize = text => text.replaceAll('\r\n', '\n');

export function buildBossBoardClient() {
  const sources = new URL('client-src/', root);
  const files = JSON.parse(readFileSync(new URL('files.json', sources), 'utf8'));
  return files.map(file => normalize(readFileSync(new URL(file, sources), 'utf8'))).join('\n');
}

export function buildBossWebEntry() {
  const vendor = '../plugins/dsh-work-pulse/client-src/vendor/';
  const files = ['react.production.min.js', 'react-dom.production.min.js'].map(file => vendor + file);
  return [...files, 'web-src/mount.js'].map(file => normalize(readFileSync(new URL(file, root), 'utf8'))).join('\n;\n');
}

// Core and the separately packaged board plugin cannot import one another.
export function buildBoardSummary() {
  return '// Generated from sales-inbox/platform/board-summary.mjs. Do not edit.\n' +
    normalize(readFileSync(new URL('../sales-inbox/platform/board-summary.mjs', root), 'utf8'));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  for (const [file, generated] of [['client.js', buildBossBoardClient()], ['web-entry.js', buildBossWebEntry()],
    ['summary.mjs', buildBoardSummary()]]) {
    const output = new URL(file, root);
    if (process.argv.includes('--check')) {
      if (normalize(readFileSync(output, 'utf8')) !== generated) {
        console.error('boss-board/' + file + ' is out of date. Run node scripts/build-boss-board-client.mjs.');
        process.exitCode = 1;
      }
    } else writeFileSync(output, generated);
  }
}
