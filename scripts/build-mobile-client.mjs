import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const defaultRoot = fileURLToPath(new URL('../mobile-client/', import.meta.url));
const hashedAsset = /^app-[0-9a-f]{8}\.(?:js|css)$/;
const readSource = path => readFileSync(path, 'utf8').replace(/\r\n?/g, '\n');
const hash = content => createHash('sha256').update(content).digest('hex').slice(0, 8);

function bundleScript(src) {
  const clock = resolve(src, '../../sales-inbox/business-clock.mjs');
  const media = resolve(src, '../../sales-inbox/customer-media.mjs');
  const seen = new Set();
  const pending = new Set();
  const modules = [];
  function visit(file) {
    if (pending.has(file)) throw new Error('手机端源码循环导入：' + file);
    if (seen.has(file)) return;
    pending.add(file);
    const lines = readSource(file).split('\n');
    const body = [];
    for (const line of lines) {
      const dependency = /^import \{ [\w, ]+ \} from '(\.{1,2}\/[./\w-]+\.m?js)';$/.exec(line);
      if (dependency) {
        const target = resolve(dirname(file), dependency[1]);
        if (!target.startsWith(resolve(src) + sep) && target !== clock && target !== media) throw new Error('手机端导入范围外：' + target);
        visit(target);
      }
      else {
        if (/^\s*(?:import\b|export\s+(?!const |function |async function |class ))/.test(line)) {
          throw new Error('手机端模块语法不受支持：' + file + ' ' + line);
        }
        body.push(line.replace(/^export /, ''));
      }
    }
    modules.push(body.join('\n'));
    seen.add(file);
    pending.delete(file);
  }
  visit(resolve(src, 'main.js'));
  return "(() => {\n'use strict';\n" + modules.join('\n') + '\n})();\n';
}

export function buildMobileClient({ root = defaultRoot, check = false } = {}) {
  const src = join(root, 'src');
  const dist = join(root, 'dist');
  const assets = join(dist, 'assets');
  const js = bundleScript(src);
  const css = readSource(join(src, 'app.css'));
  const jsName = 'app-' + hash(js) + '.js';
  const cssName = 'app-' + hash(css) + '.css';
  const html = readSource(join(src, 'index.html')).replace('{{script}}', jsName).replace('{{style}}', cssName);
  const outputs = new Map([[join(assets, jsName), js], [join(assets, cssName), css], [join(dist, 'index.html'), html]]);
  try {
    if (!check) mkdirSync(assets, { recursive: true });
    const extra = readdirSync(assets).filter(name => !outputs.has(join(assets, name)));
    if (check) {
      return !extra.length && readdirSync(dist).every(name => name === 'assets' || name === 'index.html')
        && [...outputs].every(([path, content]) => readFileSync(path).equals(Buffer.from(content)));
    }
    for (const [path, content] of outputs) writeFileSync(path, content);
    for (const name of extra.filter(name => hashedAsset.test(name))) unlinkSync(join(assets, name));
    return true;
  } catch (error) {
    if (check && error.code === 'ENOENT') return false;
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (!buildMobileClient({ check: process.argv.includes('--check') })) {
    console.error('请运行 node scripts/build-mobile-client.mjs，并检查 dist 中是否有额外文件。');
    process.exitCode = 1;
  }
}
