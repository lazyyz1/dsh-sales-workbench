import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CATEGORY_LABELS, DEPARTMENTS, REPORT_TEMPLATES, WORK_PULSE_API_PREFIX, MAX_DATE_RANGE_DAYS } from '../plugins/dsh-work-pulse/contracts/protocol.mjs';

const root = new URL('../plugins/dsh-work-pulse/', import.meta.url);
const files = ['entry', 'shared', 'styles', 'overview-view', 'timeline-view', 'tasks-view',
  'report-view', 'heatmap-view', 'apps-view', 'history-team-view', 'shell', 'registration'];

export function buildWorkPulseClient() {
  const contract = { CATEGORY_LABELS, DEPARTMENTS, REPORT_TEMPLATES, WORK_PULSE_API_PREFIX, MAX_DATE_RANGE_DAYS };
  return files.map(name => readFileSync(new URL('client-src/' + name + '.js', root), 'utf8')
    .replaceAll('\r\n', '\n')).join('\n')
    .replace('/* @frozen-contract */', () => 'const contract = ' + JSON.stringify(contract, null, 2) + ';');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const output = new URL('client.js', root);
  const generated = buildWorkPulseClient();
  if (process.argv.includes('--check')) {
    if (readFileSync(output, 'utf8').replaceAll('\r\n', '\n') !== generated) {
      console.error('plugins/dsh-work-pulse/client.js is out of date. Run node scripts/build-work-pulse-client.mjs.');
      process.exitCode = 1;
    }
  } else {
    writeFileSync(output, generated);
  }
}
