// node --expose-gc scripts/bench-customer-facts.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import { ensureEvidenceSchema, readChatMessages } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { withReadProjectionSync } from '../sales-inbox/store/projection.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const tenant = 'tenant-test', corpId = 'wwTest', perCustomer = 100;
const leads = Array.from({ length: 200 }, (_, i) => ({
  id: weComCustomerId(corpId, 'test' + i), owner: { id: 'seller' }, events: [],
}));

for (const mode of ['history', 'mixed', 'screenshot']) {
  const folder = mkdtempSync(join(tmpdir(), 'bench-customer-facts-'));
  const db = new DatabaseSync(join(folder, 'workbench.sqlite'));
  try {
    ensureEvidenceSchema(db);
    const insert = db.prepare(`INSERT INTO evidence_messages
      (tenant_key, corp_id, customer_id, id, occurred_at, observed_at, direction, content,
       source, native_id, legacy_sender_id, legacy_sent_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    db.exec('BEGIN IMMEDIATE');
    for (const [index, lead] of leads.entries()) {
      for (let i = 0; i < perCustomer; i++) {
        const at = new Date(Date.UTC(2026, 10, 30, 10, 0, i)).toISOString();
        const id = 'message-' + index + '-' + i;
        const body = '你好，课程时间我们需要和同事再确认一下，收到后尽快回复你。' + id;
        const history = mode === 'history' || (mode === 'mixed' && i < perCustomer / 2);
        insert.run(tenant, corpId, lead.id, id, at, at, i % 2 ? 'incoming' : 'outgoing', body,
          history ? 'legacy_collector' : 'screenshot_vlm', history ? id : null,
          history ? lead.owner.id : null, history ? at : null);
      }
    }
    db.exec('COMMIT');
    const chat = createChatWorkspace({ folder, evidenceMessages: lead => readChatMessages(db, tenant, corpId, lead.id) });
    const run = () => withReadProjectionSync(() => leads.map(lead => chat.customerFactsCompact(lead)));
    const times = [];
    run(); // 预热一次。每轮单独创建读取上下文，计时不含造数和断言。
    for (let i = 0; i < 9; i++) {
      global.gc?.();
      const start = performance.now();
      const rows = run();
      times.push(performance.now() - start);
      assert.equal(rows.length, leads.length);
      assert.ok(rows.every(row => row.count === perCustomer && row.recent.length === 1 && row.version === ''));
    }
    const medianMs = Number(times.sort((a, b) => a - b)[4].toFixed(2));
    console.log(JSON.stringify({ mode, customers: leads.length, perCustomer, medianMs }));
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
