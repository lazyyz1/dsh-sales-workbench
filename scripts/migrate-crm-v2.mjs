#!/usr/bin/env node
// crmV2 存量迁移。默认只试运行并写报告；加 --apply 才写库，写库前先把数据库完整备份一份。
//   node scripts/migrate-crm-v2.mjs --data-dir <数据目录> [--config <core.json>]            试运行
//   node scripts/migrate-crm-v2.mjs --data-dir <数据目录> [--config <core.json>] --apply    正式迁移
// 报告默认写在数据目录（不进 Git），只含客户编号、负责人编号和标记。
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { readServiceConfig } from '../sales-inbox/service-config.mjs';
import { connect, databaseName } from '../sales-inbox/store/schema.mjs';

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

export function backupDatabase(dataDir) {
  const source = join(dataDir, databaseName);
  if (!existsSync(source)) throw new Error('找不到工作台数据库：' + source);
  const target = join(dataDir, databaseName + '.before-crm-v2-' + stamp());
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

  const core = createWorkbenchCore({
    dataDir,
    config: { ...serviceOptions, workerHome: serviceOptions.workerHome || dataDir, prepareHost: false, syncDaemon: false, harnessEntry: false },
    logger: quiet,
  });
  try {
    // 已迁移且未要求补算时不用备份；需要写库时先完整备份
    const writes = values.apply && (values.force || !core.crmV2Migration.applied());
    const backup = writes ? backupDatabase(dataDir) : null;
    const result = core.crmV2Migration.run({ apply: values.apply, force: values.force });
    const reportPath = values.report ? resolve(values.report)
      : join(dataDir, 'crm-v2-migration-' + (values.apply ? 'applied' : 'dry-run') + '-' + stamp() + '.json');
    if (result.report) writeFileSync(reportPath, JSON.stringify({ ...result, backup }, null, 2), { mode: 0o600 });
    const { customers: _customers, ...summary } = result.report || {};
    console.log(JSON.stringify({ applied: result.applied, alreadyApplied: result.alreadyApplied,
      completedAt: result.completedAt, backup, report: result.report ? reportPath : null, summary }, null, 2));
  } finally {
    await core.stop?.();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('迁移失败，数据库未改动（事务已回滚）：' + (error?.message || error));
    process.exit(1);
  });
}
