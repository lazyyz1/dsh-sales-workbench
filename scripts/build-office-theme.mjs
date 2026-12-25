// Each document is served independently. Keep its existing resource allowlist and CSP.
import { readFileSync, writeFileSync } from 'node:fs';

const read = url => readFileSync(url, 'utf8').replaceAll('\r\n', '\n');
const theme = read(new URL('./office-theme.css', import.meta.url)).trimEnd();
const start = '/* Generated from scripts/office-theme.css */';
const end = '/* End office theme */';

for (const file of [
  'sales-inbox/web-sales/standalone.css',
  'boss-board/web-src/summary.css',
  'deploy/linux/office-lobby.html',
  'sales-inbox/sales-team.html',
  'sales-inbox/client-src/styles.js',
]) {
  const url = new URL('../' + file, import.meta.url);
  const source = read(url);
  const first = source.indexOf(start);
  const last = source.indexOf(end);
  if (first < 0 || last < first || first !== source.lastIndexOf(start) || last !== source.lastIndexOf(end)) {
    throw Error('Expected one office theme block in ' + file);
  }
  const indent = source.slice(source.lastIndexOf('\n', first) + 1, first);
  const css = file.endsWith('.js') ? theme.replaceAll(':root', '.sales-native') : theme;
  const generated = [start, css, end].join('\n').replaceAll('\n', '\n' + indent);
  if (source.slice(first, last + end.length) === generated) continue;
  if (process.argv.includes('--check')) {
    console.error(file + ' is out of date. Run node scripts/build-office-theme.mjs and rebuild the sales client.');
    process.exitCode = 1;
  } else {
    writeFileSync(url, source.slice(0, first) + generated + source.slice(last + end.length));
  }
}
