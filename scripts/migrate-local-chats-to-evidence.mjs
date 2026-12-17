#!/usr/bin/env node
// 只处理已经合库的 workbench.sqlite。试运行不启动服务，不初始化任何表。
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { backupDatabase } from './migrate-crm-v2.mjs';
import { readServiceConfig } from '../sales-inbox/service-config.mjs';
import { createWorkbenchConfig, readOptionalConfig } from '../sales-inbox/workbench-config.mjs';
import { createWorkbench } from '../sales-inbox/store/index.mjs';
import { connect, databaseName, immediate } from '../sales-inbox/store/schema.mjs';
import { hasTable, tableColumns } from '../sales-inbox/customer-identity-db.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { isWeComCustomerId, validWeComId, weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

function counter() {
  const counts = { total: 0, insert: 0, customers: 0, skipped: 0, reasons: {} };
  const customers = new Set();
  return {
    counts,
    skip(reason) {
      counts.skipped++;
      counts.reasons[reason] = (counts.reasons[reason] || 0) + 1;
    },
    add(id) {
      counts.insert++;
      counts.customers = customers.add(id).size;
    },
  };
}

function migrate(db, settings, apply) {
  const tenantKey = settings.get('company')?.tenantKey;
  if (!/^[A-Za-z0-9_-]{4,128}$/.test(tenantKey || '')) throw new Error('缺少有效的工作台公司租户，请核对 --config');
  let sourceIds;
  const customers = new Map();
  const customer = db.prepare('SELECT body FROM customers WHERE id=?');
  function lookup(id) {
    if (!customers.has(id)) {
      const row = customer.get(id);
      const lead = row && JSON.parse(row.body);
      if (lead && lead.id !== id) throw new Error('客户编号与主键不一致');
      customers.set(id, lead);
    }
    return customers.get(id);
  }
  const messages = counter(), claims = counter();
  const localIds = new Set();
  const pending = [];
  const restoreTimes = [];
  const seen = new Map();
  const evidenceFields = tableColumns(db, 'evidence_messages');
  const existing = evidenceFields.size && db.prepare(`SELECT id,tenant_key,customer_id,occurred_at,
    ${evidenceFields.has('legacy_sender_id') ? 'legacy_sender_id' : 'NULL'} AS sender,
    ${evidenceFields.has('legacy_sent_at') ? 'legacy_sent_at' : 'NULL'} AS originalAt FROM evidence_messages
    WHERE source='legacy_collector' AND corp_id=? AND native_id=? LIMIT 1`);
  if (hasTable(db, 'local_chat_messages')) {
    const fields = tableColumns(db, 'local_chat_messages');
    // 交接后的同 ID 镜像沿用原工作台优先级，当前负责人优先，其次取较新版本。
    const rows = db.prepare(`SELECT m.*, ${fields.has('kind') ? 'kind' : "'text'"} AS message_kind
      FROM local_chat_messages m LEFT JOIN customers c ON c.id=m.lead
      ORDER BY m.lead,m.id,m.owner=c.owner_id DESC,m.sent_at DESC,m.owner`).all();
    for (const row of rows) {
      if (!apply) localIds.add(row.lead);
      messages.counts.total++;
      const lead = lookup(row.lead);
      if (!lead || !isWeComCustomerId(lead.id)) { messages.skip('unknownCustomer'); continue; }
      if (lead.wecom === true) sourceIds ??= settings.get('dossier')?.sourceIds || {};
      const wecom = lead.wecom === true ? sourceIds[lead.id] : lead.wecom;
      const { corpId, externalId } = wecom || {};
      if ((lead.tenantKey != null && lead.tenantKey !== tenantKey) || !validWeComId(corpId) ||
          (externalId != null && (!validWeComId(externalId) || weComCustomerId(corpId, externalId) !== lead.id))) {
        messages.skip('invalidScope'); continue;
      }
      if (!['text', 'link', 'placeholder'].includes(row.message_kind)) { messages.skip('unsupportedType'); continue; }
      if (typeof row.id !== 'string' || !row.id.trim() || !['incoming', 'outgoing'].includes(row.direction) ||
          !Number.isFinite(Date.parse(row.sent_at)) || typeof row.body !== 'string' ||
          (!row.body.trim() && row.message_kind !== 'placeholder')) {
        messages.skip('invalidMessage'); continue;
      }
      const key = JSON.stringify([corpId, row.id]);
      const old = existing && existing.get(corpId, row.id);
      if (old && (old.tenant_key !== tenantKey || old.customer_id !== lead.id) ||
          seen.has(key) && seen.get(key) !== lead.id) throw new Error('历史消息 ID 跨客户或租户冲突，已停止迁移');
      if (old) {
        // 首版脚本已规整时间。只为原发送人、同一时刻的历史行补存原串，不改证据时间及版本。
        if (old.originalAt == null && old.sender === row.owner && old.occurred_at === new Date(row.sent_at).toISOString()) {
          restoreTimes.push([row.sent_at, old.id]);
        }
        messages.skip('alreadyMigrated');
        continue;
      }
      if (seen.has(key)) { messages.skip('mirror'); continue; }
      seen.set(key, lead.id);
      // 传原始 sent_at，证据库同时保存分页用的 UTC 时间与聊天签名用的原串。
      pending.push({ tenantKey, corpId, customerId: lead.id, externalUserid: externalId,
        source: 'legacy_collector', nativeId: row.id, id: 'collector-' + corpId + ':' + row.id,
        occurredAt: row.sent_at, observedAt: row.sent_at, direction: row.direction,
        msgType: row.message_kind, content: row.body, legacySenderId: row.owner, legacyRawType: row.raw_type });
      messages.add(lead.id);
    }
  }

  const changes = new Map();
  if (hasTable(db, 'employee_chat_claim_events')) {
    for (const row of db.prepare('SELECT claim,lead,body FROM employee_chat_claim_events ORDER BY rowid DESC').all()) {
      claims.counts.total++;
      const lead = lookup(row.lead);
      if (!lead || !isWeComCustomerId(lead.id)) { claims.skip('unknownCustomer'); continue; }
      if (lead.tenantKey != null && lead.tenantKey !== tenantKey) { claims.skip('invalidScope'); continue; }
      let event;
      try { event = JSON.parse(row.body); } catch { claims.skip('invalidClaim'); continue; }
      if (!event?.id || event.type !== 'identity-claim' || !Number.isFinite(Date.parse(event.at))) {
        claims.skip('invalidClaim'); continue;
      }
      const events = changes.get(lead.id) ?? [];
      if (lead.events?.some(item => item.id === event.id) || events.some(item => item.id === event.id)) {
        claims.skip('alreadyMigrated'); continue;
      }
      events.push(event);
      changes.set(lead.id, events);
      claims.add(lead.id);
    }
  }
  if (restoreTimes.length) messages.counts.restoreTimes = restoreTimes.length;
  if (apply) {
    const result = createEvidenceStore(db).appendMessages(pending);
    if (result.inserted !== pending.length) throw new Error('写入数量与计划不一致，已回滚');
    const restore = db.prepare(`UPDATE evidence_messages SET legacy_sent_at=?
      WHERE id=? AND source='legacy_collector' AND legacy_sent_at IS NULL`);
    for (const values of restoreTimes) restore.run(...values);
    const update = db.prepare('UPDATE customers SET body=?,version=version+1,updated_at=? WHERE id=?');
    const now = new Date().toISOString();
    for (const [id, events] of changes) {
      const lead = lookup(id);
      lead.events = [...events, ...(lead.events || [])].sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
      update.run(JSON.stringify(lead), now, id);
    }
  }
  const report = { messages: messages.counts, claims: claims.counts };
  if (!apply) {
    // 同时核对客户卡和历史消息里的编号，缺卡的旧编号也不能漏报。
    const ids = new Set(localIds), profileOnly = [];
    for (const { id, chats } of db.prepare("SELECT id,json_array_length(body,'$.profile.chats') AS chats FROM customers").iterate()) {
      ids.add(id);
      if (chats > 0 && !localIds.has(id)) profileOnly.push(id);
    }
    const nonWecom = [...ids].filter(id => typeof id === 'string' && !id.startsWith('WECOM-'));
    report.nonWecomCustomers = { count: nonWecom.length, customerIds: nonWecom.sort() };
    report.profileChatsOnly = { count: profileOnly.length, customerIds: profileOnly.sort() };
  }
  return report;
}

export function migrateLocalChats(args) {
  const { values } = parseArgs({ args, options: {
    'data-dir': { type: 'string', default: process.env.DSH_SALES_DATA_DIR || '' },
    config: { type: 'string', default: process.env.DSH_SALES_CORE_CONFIG || '' },
    apply: { type: 'boolean', default: false },
  } });
  if (!values['data-dir']) throw new Error('用法：node scripts/migrate-local-chats-to-evidence.mjs --data-dir <数据目录> [--config <core.json>] [--apply]');
  const folder = resolve(values['data-dir']);
  const config = values.config ? readServiceConfig(resolve(values.config)) : {};
  const apply = values.apply;
  const backup = apply ? backupDatabase(folder) : null;
  const db = connect(join(folder, databaseName), !apply);
  try {
    const storage = createWorkbench(folder, null, { sqlite: true, previewOnly: true });
    const settings = createWorkbenchConfig(folder, { readOnly: true, env: config.env, storage,
      deployment: config.company ? { company: config.company } : {},
      platform: config.cloud ? 'linux' : process.platform,
      legacy: () => ({ company: readOptionalConfig(folder, 'sales-feishu-company.json', null),
        get dossier() {
          const name = 'customer-dossier-target.json';
          return storage.readFile(name, readOptionalConfig(folder, name, null));
        } }) });
    const run = () => storage.runOn(db, () => migrate(db, settings, apply));
    if (!apply) db.exec('BEGIN');
    return { applied: apply, backup, ...(apply ? immediate(db, run) : run()) };
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(migrateLocalChats(process.argv.slice(2)), null, 2)); }
  catch (error) {
    console.error('迁移命令失败：' + error.message);
    process.exitCode = 1;
  }
}
