#!/usr/bin/env node
// crmV2 存量迁移。默认只试运行并写报告；加 --apply 才写库，写库前先把数据库完整备份一份。
//   node scripts/migrate-crm-v2.mjs --data-dir <数据目录> [--config <core.json>]            试运行
//   node scripts/migrate-crm-v2.mjs --data-dir <数据目录> [--config <core.json>] --apply    正式迁移
// 报告默认写在数据目录（不进 Git），只含客户编号、负责人编号和标记。
import { accessSync, constants, existsSync, lstatSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { readServiceConfig } from '../sales-inbox/service-config.mjs';
import { crmV2CompletedAt } from '../sales-inbox/modules/crm-v2/migrate.mjs';
import { withReadOnlyWorkbench } from '../sales-inbox/store/index.mjs';
import { connect, databaseName } from '../sales-inbox/store/schema.mjs';

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

export function backupDatabase(dataDir) {
  const source = join(dataDir, databaseName);
  if (!existsSync(source)) throw new Error('找不到工作台数据库：' + source);
  const target = join(dataDir, databaseName + '.bak-' + stamp());
  const db = connect(source, true);
  try { db.prepare('VACUUM INTO ?').run(target); } finally { db.close(); }
  return target;
}

async function main() {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string', default: process.env.DSH_SALES_DATA_DIR || '' },
      config: { type: 'string', default: process.env.DSH_SALES_CORE_CONFIG || '' },
      apply: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      report: { type: 'string', default: '' },
    },
  });
  if (!values['data-dir']) {
    console.error('用法：node scripts/migrate-crm-v2.mjs --data-dir <数据目录> [--config <core.json>] [--apply] [--force] [--report <文件>]');
    process.exit(1);
  }
  const dataDir = resolve(values['data-dir']);
  const fileConfig = values.config ? readServiceConfig(resolve(values.config)) : {};
  const { port: _port, proxyToken: _proxyToken, ...serviceOptions } = fileConfig;
  const quiet = { log() {}, warn() {}, error() {} };

  async function run() {
    const core = createWorkbenchCore({ dataDir, logger: quiet, config: { ...serviceOptions,
      workerHome: serviceOptions.workerHome || dataDir, prepareHost: false, syncDaemon: false, harnessEntry: false } });
    try { return core.crmV2Migration.run({ apply: values.apply, force: values.force }); }
    finally { await core.stop(); }
  }

  const source = join(dataDir, databaseName);
  const reportPath = values.report ? resolve(values.report)
    : join(dataDir, 'crm-v2-migration-' + (values.apply ? 'applied' : 'dry-run') + '-' + stamp() + '.json');
  const reportFile = statSync(reportPath, { throwIfNoEntry: false, bigint: true });
  for (const file of [source, source + '-wal', source + '-shm', source + '-journal']) {
    const dbFile = reportFile && statSync(file, { throwIfNoEntry: false, bigint: true });
    if (resolve(file) === reportPath || dbFile && dbFile.dev === reportFile.dev && dbFile.ino === reportFile.ino) {
      throw new Error('报告路径与工作台数据库冲突');
    }
  }
  if (lstatSync(reportPath, { throwIfNoEntry: false })) throw new Error('报告路径已存在：' + reportPath);
  const reportDir = dirname(reportPath);
  if (!statSync(reportDir).isDirectory()) throw new Error('报告目录无效：' + reportDir);
  accessSync(reportDir, constants.W_OK | constants.X_OK);
  const db = connect(source, true);
  let completedAt;
  try { completedAt = crmV2CompletedAt(db); } finally { db.close(); }
  let result, backup = null;
  if (completedAt && !values.force) {
    result = { applied: false, alreadyApplied: true, completedAt };
  } else if (values.apply) {
    // 核心的初始化也可能升级表结构，须先备份。
    backup = backupDatabase(dataDir);
    result = await run();
  } else {
    result = await withReadOnlyWorkbench(dataDir, run);
  }
  if (result.report) {
    try { writeFileSync(reportPath, JSON.stringify({ ...result, backup }, null, 2), { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      if (result.applied) throw new Error('数据库迁移已提交，备份文件：' + backup + '；写入报告失败：' + error.message, { cause: error });
      throw error;
    }
  }
  const { customers: _customers, ...summary } = result.report || {};
  console.log(JSON.stringify({ applied: result.applied, alreadyApplied: result.alreadyApplied,
    completedAt: result.completedAt, backup, report: result.report ? reportPath : null, summary }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('迁移命令失败：' + (error?.message || error));
    process.exit(1);
  });
}
