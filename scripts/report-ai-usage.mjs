import { readFileSync, realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { requireCopy, readonlyCopyPath, withReadonlyCopy, checkReadOnly } from './verify-boss-4a-cohort.mjs';
import { buildAiUsageReport, formatAiUsageReportText } from '../sales-inbox/modules/brain/ai-usage-report.mjs';

export function reportAiUsageSnapshot({ db, at, date, config, allowReadonlyCopy = false }) {
  readonlyCopyPath(db.location(), allowReadonlyCopy);
  checkReadOnly(db);
  try {
    return buildAiUsageReport({ db, at, date, config });
  } finally {
    checkReadOnly(db);
  }
}

export async function reportAiUsageCopy({ dbPath, allowReadonlyCopy = false, at, date, config }) {
  // withReadonlyCopy runs readonlyCopyPath, rejects sidecars/WAL and verifies the original hash on close.
  return withReadonlyCopy(dbPath, allowReadonlyCopy, db => reportAiUsageSnapshot({ db, at, date, config, allowReadonlyCopy }));
}

function limits(file) {
  if (file === undefined) return {};
  requireCopy(file);
  const path = realpathSync(file);
  requireCopy(path);
  const config = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('INVALID_CONFIG');
  return { modelQuota:config.modelQuota, mobileAi:{ dailyLimit:config.mobileAi?.dailyLimit } };
}

export async function main(args = process.argv.slice(2)) {
  try {
    const string = { type:'string' }, boolean = { type:'boolean' };
    const { values, tokens } = parseArgs({ args, tokens:true, options:{
      db:string, config:string, at:string, date:string, json:boolean, 'allow-readonly-copy':boolean,
    } });
    if (tokens.length !== Object.keys(values).length) throw new Error('INVALID_ARGUMENT');
    requireCopy(values.db);
    const report = await reportAiUsageCopy({ dbPath:values.db, allowReadonlyCopy:values['allow-readonly-copy'],
      at:values.at, date:values.date, config:limits(values.config) });
    console.log(values.json ? JSON.stringify(report) : formatAiUsageReportText(report));
    return 0;
  } catch (error) {
    const issue = ['COPY_REQUIRED','COPY_CHANGED','READ_ONLY','INVALID_ARGUMENT','INVALID_AT','INVALID_DATE','INVALID_CONFIG']
      .includes(error.message) ? error.message : 'REPORT_ERROR';
    if (args.includes('--json')) console.log(JSON.stringify({ issue }));
    console.error(issue, '请使用 VACUUM INTO 独立副本。用法 --db copy.db [--config core.json] [--date YYYY-MM-DD] [--at ISO] [--allow-readonly-copy] [--json]');
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main();
