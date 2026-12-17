import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, lstatSync, renameSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const candidate = fileURLToPath(new URL('../sales-inbox/', import.meta.url));
const projections = ['daily-acquisitions', 'daily-accounts', 'daily-metrics', 'business-ownership',
  'modules/intake-master/acquisition', 'modules/mobile-api/customer-company', 'customer-keys',
  'wecom-takeovers', 'platform/boss-board', 'platform/boss-board-v2-signals'];
function release(root) {
  const files = new Map(), hash = createHash('sha256');
  function collect(dir) {
    for (const name of readdirSync(join(root, dir)).sort()) {
      const key = dir + '/' + name;
      const stat = lstatSync(join(root,key));
      if (stat.isDirectory()) collect(key);
      else if (stat.isFile()) {
        const data = readFileSync(join(root,key));
        hash.update(JSON.stringify([key, data.length])).update(data);
        files.set(key, data);
      } else throw Error('Unexpected release entry');
    }
  }
  for (const name of ['sales-inbox','company','integrations','plugins','boss-board','mobile-client']) {
    if (!lstatSync(join(root,name)).isDirectory()) throw Error('Invalid release directory');
    collect(name);
  }
  return { files, digest:hash.digest('hex') };
}

// Hash of the six runtime directories from git archive --format=tar dbc3342 (LF).
export function buildRollback(old, output) {
  const { files, digest } = release(old);
  if (digest !== 'fb02b8925ba0319aab76d0eff39e2baddcdb7fa03ba29f4e7d1855f75e329e18')
    throw Error('Expected unmodified dbc3342 release archive');
  if (existsSync(output)) throw Error('Rollback destination already exists');
  const stage = output + '.building';
  mkdirSync(stage, { mode:0o700 });
  for (const name of [...projections, 'modules/intake-master/rollback']) {
    files.set('sales-inbox/' + name + '.mjs', readFileSync(join(candidate, name + '.mjs')));
  }
  // The old consumer does not understand V2. Never run it over live V2 receipts.
  files.set('sales-inbox/modules/intake-master/host-sync.mjs', `
    export function createIntakeHostSync() { throw Error('M1 rollback requires disabled event feed'); }
    export const intakeEventsFetcher = createIntakeHostSync;
  `);
  function guard(name, declaration, code) {
    const key = 'sales-inbox/' + name + '.mjs';
    const original = files.get(key).toString();
    if (original.split(declaration).length !== 2) throw Error('Unexpected rollback entry point');
    files.set(key, original.replace(declaration, declaration + '\n    ' + code));
  }
  guard('employee-wecom-accounts', 'function assignUnclaimed(corpId, userId, id, actorId) {',
    "throw new RequestError(409, '回退期间暂不开放存量认领');");
  guard('core/index', 'profile: readProfile(), fullDirectory, configuredCorps: configuredCorps(), mobileAccess,',
    "  companyRollup: query.companyRollup === true && query.scope === 'ALL',");
  guard('store/index', 'export function initializeWorkbench(folder, { log = console.error, requirePeople = false } = {}) {',
    'const checkpoint = connect(join(folder, databaseName), true); try { verifyPause(checkpoint); } finally { checkpoint.close(); }');
  const index = 'sales-inbox/store/index.mjs';
  files.set(index, "import { verifyPause } from '../modules/intake-master/rollback.mjs';\n" + files.get(index));
  for (const [path, data] of files) {
    const dest = join(stage, path);
    mkdirSync(dirname(dest), {recursive:true});
    writeFileSync(dest, data, {flag:'wx'});
  }
  renameSync(stage, output);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4) throw Error('Usage: build-intake-rollback.mjs EXTRACTED_RELEASE NEW_DIRECTORY');
  buildRollback(resolve(process.argv[2]), resolve(process.argv[3]));
}
