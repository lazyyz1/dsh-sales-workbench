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

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const output = new URL('client.js', root);
  const generated = buildBossBoardClient();
  if (process.argv.includes('--check')) {
    if (normalize(readFileSync(output, 'utf8')) !== generated) {
      console.error('boss-board/client.js is out of date. Run node scripts/build-boss-board-client.mjs.');
      process.exitCode = 1;
    }
  } else {
    writeFileSync(output, generated);
  }
}
