// 一次性补录：从升级前备份的 leads.json 里恢复「企微成员 → 企微显示名」，
// 供飞书原客户表的「接待员工 / 负责人」继续写企微显示名。可重复执行。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

export function seedWeComMemberNames({ dataDir, backupLeads, apply = false }) {
  const leads = JSON.parse(readFileSync(backupLeads, 'utf8').replace(/^﻿/, ''));
  const legacyNames = new Map();
  for (const lead of Array.isArray(leads) ? leads : []) {
    if (typeof lead?.owner?.id === 'string' && lead.owner.id.startsWith('wecom-') && lead.owner.name) {
      legacyNames.set(lead.owner.id, String(lead.owner.name).trim());
    }
  }
  const storage = initializeWorkbench(dataDir, { requirePeople: true, log: () => {} });
  if (storage.readOnly) throw new Error('工作台数据处于只读状态，不能补录');
  const rows = storage.read(db => db.prepare(`SELECT a.legacy_id, p.wecom_user_id FROM people_aliases a
    JOIN people p ON p.id = a.person_id WHERE p.wecom_user_id IS NOT NULL`).all());
  const names = storage.doc('wecom-member-names');
  const planned = rows.flatMap(row => legacyNames.has(row.legacy_id) ? [[row.wecom_user_id, legacyNames.get(row.legacy_id)]] : []);
  const changes = planned.filter(([memberId, name]) => names.get(memberId) !== name);
  if (apply) for (const [memberId, name] of changes) names.set(memberId, name);
  return { mode: apply ? 'apply' : 'dry-run', members: planned.length, changed: changes.length };
}

if (import.meta.url === new URL(process.argv[1], 'file:').href || process.argv[1]?.endsWith('seed-wecom-member-names.mjs')) {
  const { values } = parseArgs({ options: { 'data-dir': { type: 'string' }, 'backup-leads': { type: 'string' }, apply: { type: 'boolean' } } });
  if (!values['data-dir'] || !values['backup-leads']) {
    throw new Error('用法：node scripts/seed-wecom-member-names.mjs --data-dir <数据目录> --backup-leads <升级前 leads.json> [--apply]');
  }
  console.log(JSON.stringify(seedWeComMemberNames({ dataDir: resolve(values['data-dir']), backupLeads: resolve(values['backup-leads']), apply: values.apply })));
}
