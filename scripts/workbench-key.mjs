import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { exportWorkbenchKey, reEncryptWorkbenchConfig, resealWorkbenchKey } from '../sales-inbox/workbench-config.mjs';
import { acquireSchedulerLease } from '../sales-inbox/core/scheduler.mjs';

const { positionals: [action], values } = parseArgs({ allowPositionals: true, options: {
  'data-dir': { type: 'string' }, file: { type: 'string' }, help: { type: 'boolean' },
} });
if (values.help || !values['data-dir'] || !['export', 're-seal', 're-encrypt'].includes(action) ||
    (action === 'export' && !values.file) || (action === 're-seal' && !values.file && !process.env.DSH_SALES_CONFIG_KEY)) {
  console.log('export --data-dir DIR --file PRIVATE_KEY_EXPORT\nre-seal --data-dir DIR [--file PRIVATE_KEY_EXPORT]\n' +
    're-encrypt --data-dir DIR [--file OLD_KEY_EXPORT]（新密钥通过 DSH_SALES_CONFIG_KEY 提供）\n' +
    '停服后用原 Windows 用户导出 DPAPI 主密钥。复制 SQLite 一致性备份到目标卷后，' +
    '在 Linux 上使用权限为 0600 的同一密钥文件 re-seal，或注入 DSH_SALES_CONFIG_KEY（32 字节的十六进制）。' +
    '密钥文件须与数据库备份分开保管。re-seal 校验整库配置并拒绝覆盖现有密钥文件。');
  process.exitCode = values.help ? 0 : 1;
} else {
  const folder = resolve(values['data-dir']);
  const release = acquireSchedulerLease(folder);
  try {
    const file = values.file && resolve(values.file);
    if (action === 'export') exportWorkbenchKey(folder, file);
    else if (action === 're-encrypt') reEncryptWorkbenchConfig(folder, { input: file });
    else resealWorkbenchKey(folder, { input: file });
    console.log('主密钥校验完成。');
  } finally { release(); }
}
