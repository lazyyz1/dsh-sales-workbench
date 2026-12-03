/** Compose the Linux Web profile from the built-ins and installed bundle packages. */
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const packageName = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const stateField = 'x-dsh-sales-linux-bundles';
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

function exists(path) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function validName(name, builtins) {
  return typeof name === 'string' && packageName.test(name) && !builtins.includes(name);
}

function currentBundles(file, template, builtins) {
  if (!exists(file)) return [];
  const existing = readJson(file);
  const { [stateField]: names = [], ...base } = existing;
  const bundles = base.dsh?.profile?.bundles;
  assert.ok(Array.isArray(names) && names.every(name => validName(name, builtins)) && new Set(names).size === names.length, 'Invalid managed bundle list');
  assert.deepEqual(bundles, [...builtins, ...names], 'Profile bundle list differs from the Linux template');
  base.dsh.profile.bundles = builtins;
  assert.deepEqual(base, template, 'Profile package.json differs from the Linux template');
  return names;
}

function discoverBundles(plugins, builtins) {
  const found = new Map();
  if (!exists(plugins)) return found;
  for (const entry of readdirSync(plugins, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const folder = join(plugins, entry.name);
    const manifest = join(folder, 'package.json');
    if (!exists(manifest)) continue;
    const { name, dsh } = readJson(manifest);
    const patch = dsh?.bundle?.patch;
    assert.ok(validName(name, builtins) && !found.has(name), `Invalid or duplicate plugin name in ${manifest}`);
    assert.ok(typeof patch === 'string' && patch.startsWith('./') && patch.split('/').every(part => part !== '..') &&
      exists(resolve(folder, patch))?.isFile(), `Missing bundle patch in ${manifest}`);
    found.set(name, folder);
  }
  return found;
}

function managedTarget(link, plugins) {
  const target = exists(link)?.isSymbolicLink() && resolve(dirname(link), readlinkSync(link));
  return target && dirname(target) === plugins ? target : undefined;
}

function configureProfile(profile, linuxDir, env, checkOnly) {
  const plugins = resolve(linuxDir, '../../plugins');
  const file = join(profile, 'package.json');
  const modules = join(profile, 'node_modules');
  const template = readJson(join(linuxDir, 'harness/package.json'));
  const builtins = template.dsh.profile.bundles;
  const previous = currentBundles(file, template, builtins);
  const installed = discoverBundles(plugins, builtins);
  const origin = installed.has('dsh-hr-workbench') && env.HR_WORKBENCH_PUBLIC_ORIGIN;
  const url = origin && URL.parse(origin);
  assert.ok(!origin || url?.protocol === 'https:' && url.href === url.origin + '/',
    'HR_WORKBENCH_PUBLIC_ORIGIN must be an HTTPS origin without a path');

  const links = new Map();
  for (const [name, folder] of installed) {
    const link = join(modules, name);
    const target = managedTarget(link, plugins);
    assert.ok(!exists(link) || target, `Unexpected plugin binding: ${link}`);
    if (target !== folder) links.set(link, folder);
  }
  const names = [...installed.keys()];
  const updateFile = !exists(file) || names.join('\n') !== previous.join('\n');
  if (checkOnly) return !updateFile && !links.size;

  for (const [link, folder] of links) {
    mkdirSync(dirname(link), { recursive: true });
    const staged = link + '.' + process.pid + '.next';
    symlinkSync(folder, staged, 'dir');
    renameSync(staged, link);
  }

  if (updateFile) {
    const staged = file + '.' + process.pid + '.next';
    template.dsh.profile.bundles = [...builtins, ...names];
    if (names.length) template[stateField] = names;
    writeFileSync(staged, JSON.stringify(template, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(staged, file);
  }

  for (const name of previous) {
    const link = join(modules, name);
    if (!installed.has(name) && managedTarget(link, plugins)) unlinkSync(link);
  }
  if (url) console.log(url.host);
}

// Validate the writable manifest and plugin links even on a stamped gateway start.
export function profileIsCurrent(profile, linuxDir, env) {
  return configureProfile(profile, linuxDir, env, true);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  configureProfile(resolve(process.argv[2]), here, process.env, false);
}
