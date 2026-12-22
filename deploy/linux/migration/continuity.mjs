import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { checkPrefix, requireIntakeRunning } from '../../../sales-inbox/modules/intake-master/rollback.mjs';
import { prefixHash } from '../../../sales-inbox/modules/intake-master/schema.mjs';
import { snapshotEvents } from '../../../sales-inbox/modules/intake-master/store.mjs';
import { validateIntakeEvent, weComCustomerId } from '../../../sales-inbox/modules/shared/contracts.mjs';
import { regularFile } from './verify.mjs';

const coreFile = 'workbench.sqlite';
const masterFile = 'intake-master.sqlite';

export function requireOfflinePair(folder) {
  for (const name of [coreFile, masterFile]) {
    const file = join(folder, name);
    regularFile(file);
    if (['-journal', '-wal', '-shm'].some(suffix => existsSync(file + suffix))) throw Error('M1 restore requires offline snapshots');
  }
}

// Core 的 default 游标是正式消费边界，不能用 replay 游标或最大事件号替代。
function inspectPair(folder, manifest, inspect) {
  if (!manifest.databases[masterFile]) throw Error('Same-source restore requires an M1 backup');
  requireOfflinePair(folder);
  const core = new DatabaseSync(join(folder, coreFile), { readOnly: true });
  try {
    const master = new DatabaseSync(join(folder, masterFile), { readOnly: true });
    try {
      requireIntakeRunning(core);
      const cursor = checkPrefix(core, master);
      const { instance_epoch: epoch, last_prefix_hash: checkpoint } =
        core.prepare("SELECT * FROM intake_consumer_state WHERE source_key='default'").get();
      if (!epoch.trim() || !Number.isSafeInteger(cursor) || cursor < 0) throw Error('Invalid M1 checkpoint');
      if (master.prepare("SELECT 1 FROM publish_receipts WHERE status='sending' LIMIT 1").get())
        throw Error('M1 publication still in flight');

      // 已消费部分核验回执之外，还要检查未消费的尾部，防止恢复成功后第一次取页才发现断链。
      const fact = core.prepare("SELECT 1 FROM pragma_table_info('intake_event_facts') WHERE name='source_seq'").get() &&
        core.prepare('SELECT * FROM intake_event_facts WHERE event_key=? AND source_seq IS NOT NULL');
      let watermark = 0, hash = '';
      for (const event of snapshotEvents(master)) {
        hash = prefixHash(hash, ++watermark, event.eventKey);
        if (event.seq !== watermark || event.prefixHash !== hash || event.eventVersion == null ||
            !validateIntakeEvent(event, { allowUnknownMetadata: true }) ||
            event.customerId !== weComCustomerId(event.corpId, event.externalId)) throw Error('Invalid M1 event or prefix');
        const saved = fact?.get(event.eventKey);
        if (saved && (saved.prefix_hash !== hash || saved.follow_userid !== event.followUserId ||
            saved.relation_epoch !== event.relationEpoch || saved.event_type !== event.type ||
            saved.platform_at !== event.occurredAt)) throw Error('M1 event conflicts with Core fact');
      }
      const sequence = master.prepare("SELECT seq FROM sqlite_sequence WHERE name='intake_events'").get()?.seq ?? 0;
      if (sequence !== watermark) throw Error('M1 event log truncated');
      // 旧库可能尚无事实表。已有正式来源坐标的事实不能超出游标或脱离回执。
      if (fact) {
        const mismatch = core.prepare('SELECT 1 FROM intake_event_facts f LEFT JOIN intake_consumed_events r ' +
          'ON f.event_key=r.event_key WHERE f.source_seq IS NOT NULL AND (f.source_epoch IS NOT ? OR ' +
          'r.seq IS NOT f.source_seq OR r.customer_id IS NOT f.customer_id OR r.corp_id IS NOT f.corp_id) LIMIT 1').get(epoch);
        if (mismatch) throw Error('M1 fact without matching receipt');
      }
      return inspect(master, { epoch, cursor, checkpoint, watermark, prefixHash: hash,
        coreSha256: manifest.databases[coreFile].sha256, masterSha256: manifest.databases[masterFile].sha256 });
    } finally { master.close(); }
  } finally { core.close(); }
}

// 有独立目标快照时，目标的整个 M1 日志（含未消费部分）必须是待恢复日志的前缀。
// 同一事件键的业务负载也要相同，不能仅比较最后一条键或水位。
function compareTarget(master, pair, target, prior) {
  if (pair.epoch !== prior.epoch) throw Error('M1 target epoch mismatch');
  if (pair.cursor < prior.cursor || pair.watermark < prior.watermark) throw Error('M1 target would be truncated');
  const current = snapshotEvents(master);
  try {
    for (const event of snapshotEvents(target)) {
      if (!isDeepStrictEqual(event, current.next().value)) throw Error('M1 target event prefix diverged');
    }
  } finally { current.return(); }
  const receipt = master.prepare('SELECT * FROM publish_receipts WHERE op_key=?');
  for (const row of target.prepare('SELECT * FROM publish_receipts').iterate()) {
    const next = receipt.get(row.op_key);
    if (!next || next.kind !== row.kind || next.target_key !== row.target_key || next.customer_id !== row.customer_id ||
        next.corp_id !== row.corp_id || next.attempts < row.attempts ||
        (row.status !== 'pending' && next.status !== row.status) ||
        (row.feishu_record_id && next.feishu_record_id !== row.feishu_record_id) ||
        (row.feishu_msg_id && next.feishu_msg_id !== row.feishu_msg_id)) throw Error('M1 publication receipt missing or changed');
  }
}

export function verifyContinuity(stage, manifest, referenceDir, referenceManifest) {
  return inspectPair(stage, manifest, (master, pair) => {
    const audit = { mode: 'same-source', verifiedAt: new Date().toISOString(), ...pair };
    if (referenceDir) inspectPair(referenceDir, referenceManifest, (target, prior) => {
      compareTarget(master, pair, target, prior);
      audit.reference = prior;
    });
    return audit;
  });
}
