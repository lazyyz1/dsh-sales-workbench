// Run from a clean checkout. Use a private temp directory for home and test data.
import { mkdtempSync, readdirSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(process.cwd());
const mode = process.argv[2] || '--target';
if (!['--target', '--full', '--list', '--checks'].includes(mode)) throw Error('Expected --target, --full, --list or --checks');
const suites = readdirSync(join(root, 'tests')).filter(name => name.endsWith('.test.mjs')).sort()
  .map(name => 'tests/' + name);
const v4 = /recording-compress|linux-cloud-runtime|sales-governance|sales-history-continuity|sales-m1-replay|sales-v4-|p0-claims|employee-wecom-accounts|followup-folders/;
const selected = suites.filter(file => v4.test(file) || /frontend-shell|pc-|followup-plan|mobile-|plan-suggestions|sales-v2-contracts|perf-optimizations|non-text-messages|standalone-workbench|b1-mobile|b1-readonly|b1-quick-note|crm-v2-|recordings-m4b|daily-(backfill|handoff-review)|customer-dossier|dossier-queue|office-|boss-board|daily-(deals|rebuild)|sales-feishu-login|sales-team|customer-followup|linux-cloud-readiness|infosec|sales-accounts|mobile|customer-archive|boss-onboarding|sales-standalone|customer-master|sales-daily|mobile-moment-card|front-ux|office-admin|harness-admin-gate|m3-platform|workspace|feishu-team|customer-media|sales-team|business-profile|wp-ui/.test(file));
if (!selected.length) throw Error('No matching tests');
if (mode === '--list') {
  console.log(selected.join('\n'));
  process.exit(0);
}

const folder = mkdtempSync(join(tmpdir(), 'dsh-verify-'));
const temp = join(folder, 'temp');
mkdirSync(temp);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(path|systemroot|windir|pathext|comspec|os|processor_architecture|localappdata|programfiles|programfiles\(x86\)|programdata|systemdrive)$/i.test(key)));
Object.assign(env, { HOME: folder, USERPROFILE: folder, TEMP: temp, TMP: temp, TMPDIR: temp });
console.error('Node', process.version, 'temporary files', folder);
function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
for (const script of ['build-office-theme', 'build-client', 'build-mobile-client', 'build-boss-board-client']) {
  run(['scripts/' + script + '.mjs', '--check']);
}
run(['--input-type=module', '-e',
  "await import('./sales-inbox/modules/mobile-api/customers-routes.mjs'); await import('./sales-inbox/core/routes.mjs')"]);
if (mode === '--checks') process.exit(0);
const files = mode === '--full' ? suites : selected;
console.error('Test files', files.length);
run(['--test', '--test-reporter=tap', '--test-concurrency=4', ...files]);
