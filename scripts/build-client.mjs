import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const sales = new URL('../sales-inbox/', import.meta.url);
const normalize = text => text.replaceAll('\r\n', '\n');

export function buildClient() {
  const sources = new URL('client-src/', sales);
  const files = JSON.parse(readFileSync(new URL('files.json', sources), 'utf8'));
  return files.map(file => {
    const code = normalize(readFileSync(new URL(file, sources), 'utf8'));
    if (/\/(?:recording-logic|call-timeline)\.js$/.test(file)) {
      return code.replace(/^import \{ [\w, ]+ \} from '.+';\n/gm,'').replace(/^export /gm,'');
    }
    // The shared media helpers already precede the player in the desktop bundle.
    if (file === '../../mobile-client/src/call-transcript.js') {
      return code.replace(/^import \{ [\w, ]+ \} from '\.\.\/\.\.\/sales-inbox\/customer-media\.mjs';\n/, '')
        .replace(/^export function /gm, 'function ');
    }
    return ['../customer-media.mjs', '../../mobile-client/src/actor-name.js', '../../mobile-client/src/moment-card.js',
      '../../mobile-client/src/recording-compress.js', '../../mobile-client/src/image-compress.js', '../../mobile-client/src/image-slice.js'].includes(file)
      ? code.replace(/^export (?=(?:async )?function )/gm, '') : code;
  }).join('');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const output = new URL('client.js', sales);
  const generated = buildClient();
  if (process.argv.includes('--check')) {
    if (normalize(readFileSync(output, 'utf8')) !== generated) {
      console.error('sales-inbox/client.js is out of date. Run node scripts/build-client.mjs.');
      process.exitCode = 1;
    }
  } else {
    writeFileSync(output, generated);
  }
}
