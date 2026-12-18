import assert from 'node:assert/strict';
import { join } from 'node:path';
import { resolveDailyTarget } from '../../sales-inbox/core/feishu.mjs';
import { createDailyUpload, dailyUploadFields } from '../../sales-inbox/daily-upload.mjs';
import { businessDate } from '../../sales-inbox/sales-daily.mjs';

// Match the unconfigured workbench target and persist normal, versioned receipts.
export function offlineDailyUpload(folder) {
  const rows = new Map();
  return createDailyUpload({ ...resolveDailyTarget({ dailyTable: '' }), dateFor: businessDate,
    file: join(folder, 'personnel-feishu-sync.json'),
    async callFeishu(action, args) {
      if (action === '+field-list') return { fields: Object.entries(dailyUploadFields).map(([name, type]) => ({ name, type })) };
      if (action === '+record-list') {
        const key = JSON.parse(args[args.indexOf('--filter-json') + 1]).conditions[0][2];
        const row = rows.get(key), fields = Object.keys(dailyUploadFields);
        return { fields, record_id_list: row ? [row.id] : [], data: row ? [fields.map(name => row.fields[name])] : [] };
      }
      assert.equal(action, '+record-upsert');
      const fields = JSON.parse(args[args.indexOf('--json') + 1]);
      const id = rows.get(fields.同步键)?.id || 'rec' + (rows.size + 1);
      rows.set(fields.同步键, { id, fields });
      return { record_id: id };
    },
  });
}
