import { parseArgs } from 'node:util';
import { migrateJsonToSqlite } from '../sales-inbox/store/migrate.mjs';

try {
  const { values } = parseArgs({ options: {
    'data-dir': { type: 'string' }, 'dry-run': { type: 'boolean' }, apply: { type: 'boolean' },
  } });
  if (!values['data-dir'] || (values['dry-run'] && values.apply)) {
    throw new Error('用法：node scripts/migrate-json-to-sqlite.mjs --data-dir <目录> [--dry-run|--apply]');
  }
  console.log(JSON.stringify(migrateJsonToSqlite(values['data-dir'], { apply: values.apply }), null, 2));
} catch (error) {
  console.error('工作台迁移失败：' + error.message);
  process.exitCode = 1;
}
