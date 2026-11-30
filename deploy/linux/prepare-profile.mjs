/** Compose the Linux Web profile from the built-ins and installed bundle packages. */
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const plugins = resolve(here, '../../plugins');
const profile = resolve(process.argv[2]);
const file = join(profile, 'package.json');
const modules = join(profile, 'node_modules');
const packageName = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const stateField = 'x-dsh-sales-linux-bundles';
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const template = readJson(join(here, 'harness/package.json'));
const builtins = template.dsh.profile.bundles;

function exists(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function validName(name) {
  return typeof name === 'string' && packageName.test(name) && !builtins.includes(name);
}

function currentBundles() {
  if (!exists(file)) return [];
  const existing = readJson(file);
  const { [stateField]: names = [], ...base } = existing;
  const bundles = base.dsh?.profile?.bundles;
  assert.ok(Array.isArray(names) && names.every(validName) && new Set(names).size === names.length, 'Invalid managed bundle list');
  assert.deepEqual(bundles, [...builtins, ...names], 'Profile bundle list differs from the Linux template');
  base.dsh.profile.bundles = builtins;
  assert.deepEqual(base, template, 'Profile package.json differs from the Linux template');
  return names;
}

function discoverBundles() {
  const found = new Map();
  if (!exists(plugins)) return found;
  for (const entry of readdirSync(plugins, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const folder = join(plugins, entry.name);
    const manifest = join(folder, 'package.json');
    if (!exists(manifest)) continue;
    const { name, dsh } = readJson(manifest);
    const patch = dsh?.bundle?.patch;
    assert.ok(validName(name) && !found.has(name), `Invalid or duplicate plugin name in ${manifest}`);
    assert.ok(typeof patch === 'string' && patch.startsWith('./') && patch.split('/').every(part => part !== '..') &&
      exists(resolve(folder, patch))?.isFile(), `Missing bundle patch in ${manifest}`);
    found.set(name, folder);
  }
  return found;
}

function managedTarget(link) {
  const target = exists(link)?.isSymbolicLink() && resolve(dirname(link), readlinkSync(link));
  return target && dirname(target) === plugins ? target : undefined;
}

const previous = currentBundles();
const installed = discoverBundles();
const origin = installed.has('dsh-hr-workbench') && process.env.HR_WORKBENCH_PUBLIC_ORIGIN;
const url = origin && URL.parse(origin);
assert.ok(!origin || url?.protocol === 'https:' && url.href === url.origin + '/',
  'HR_WORKBENCH_PUBLIC_ORIGIN must be an HTTPS origin without a path');

for (const name of installed.keys()) {
  const link = join(modules, name);
  assert.ok(!exists(link) || managedTarget(link), `Unexpected plugin binding: ${link}`);
}

for (const [name, folder] of installed) {
  const link = join(modules, name);
  mkdirSync(dirname(link), { recursive: true });
  const target = managedTarget(link);
  if (target === folder) continue;
  const staged = link + '.' + process.pid + '.next';
  symlinkSync(folder, staged, 'dir');
  renameSync(staged, link);
}

const names = [...installed.keys()];
if (!exists(file) || names.join('\n') !== previous.join('\n')) {
  const staged = file + '.' + process.pid + '.next';
  template.dsh.profile.bundles = [...builtins, ...names];
  if (names.length) template[stateField] = names;
  writeFileSync(staged, JSON.stringify(template, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(staged, file);
}

for (const name of previous) {
  const link = join(modules, name);
  if (!installed.has(name) && managedTarget(link)) unlinkSync(link);
}
if (url) console.log(url.host);
