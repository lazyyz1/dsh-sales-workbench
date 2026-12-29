import { createHash, randomUUID } from 'node:crypto';
import { withinSignal } from '../../ai-shadow.mjs';
import { validOpenId } from '../directives/notifications/feishu-card.mjs';
import { sendPrivateFeishuCard } from '../directives/notifications/private-card-transport.mjs';
import { readSnapshot } from '../mobile-api/shared.mjs';
import { switchHash } from '../read-tools/policy.mjs';
import { bossDirectivesEnabled } from './policy.mjs';
import { listEligibleDailyBriefBosses, resolveDailyBriefBoss } from './channel-auth.mjs';
import { briefPeriod, buildBossDailyBriefCard, buildOnlineBossDailyBrief } from './daily-brief.mjs';
import { sanitizePublicBriefInput, verifyPublicBriefComment } from './daily-brief-ai.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const keyOf = row => [row.tenant_key,row.boss_person_id,row.business_date];
const keyWhere = 'tenant_key=? AND boss_person_id=? AND business_date=?';
const leased = `${keyWhere} AND lease_token=? AND delivery_status='sending' AND lease_until>?`;
const retryable = `delivery_status IN ('pending','failed') AND attempts<3 AND message_id IS NULL AND next_attempt_at<=?`;
const expired = 'BACKFILL_WINDOW_EXPIRED';
const unmapped = 'OPEN_ID_UNMAPPED';

export function createBossDailyBriefDelivery({ storage, accounts, sourceEnv = {}, explicitBoss, companyIdentity,
  configuredCorps, cohortCheckpoint, feishu, sandbox, enabled = () => false, now = Date.now, logger = console,
  backfillCutoffHour = 10, buildAiComment = null }) {
  if (!Number.isInteger(backfillCutoffHour) || backfillCutoffHour < 0 || backfillCutoffHour > 22)
    throw new RangeError('INVALID_BACKFILL_CUTOFF');
  const auth = { accounts, sourceEnv, explicitBoss, companyIdentity };
  const deliverySwitches = job => digest([switchHash(sourceEnv),bossDirectivesEnabled(sourceEnv,job.boss_person_id)]);
  const write = work => storage.transaction(() => storage.read(work));
  const disabled = () => sourceEnv.DSH_BOSS_DAILY_BRIEF_PUSH !== '1' || enabled() !== true || storage.readOnly ||
    sourceEnv.DSH_SALES_SANDBOX_LOCAL === '1' || sourceEnv.DSH_SALES_SANDBOX === '1' ||
    sandbox?.settings?.()?.enabled !== false;

  function schedule(at) {
    const { lastCompletedBusinessDate:date, window } = briefPeriod(at);
    // Beijing 22:00 + 2 hours is midnight on the following calendar day.
    const cutoff = window.end + (2 + backfillCutoffHour) * 3_600_000;
    return { date, cutoff, open:at >= window.end + 300_000 && at < cutoff };
  }

  function recipient(personId, appId, tenant) {
    if (!appId || !feishu.configured() || feishu.appId() !== appId || feishu.tenantKey() !== tenant) return null;
    const openId = accounts.directory.feishuOpenIdFor(personId,appId,tenant);
    return validOpenId(openId) ? openId : null;
  }

  function recover() {
    if (disabled() || storage.read(db => db.isTransaction)) return;
    const tenant = companyIdentity()?.tenantKey;
    if (!tenant) return;
    const at = now();
    const { date, cutoff } = schedule(at);
    const abandoned = "tenant_key=? AND delivery_status='sending' AND (lease_until IS NULL OR lease_until<=?)";
    const overdue = `tenant_key=? AND delivery_status IN ('pending','failed') AND business_date ${at >= cutoff ? '<=' : '<'} ?`;
    if (!storage.read(db => db.prepare(`SELECT 1 FROM boss_daily_brief_deliveries
      WHERE (${abandoned}) OR (${overdue}) LIMIT 1`).get(tenant,at,tenant,date))) return;
    const count = write(db => {
      const unknown = db.prepare(`UPDATE boss_daily_brief_deliveries SET delivery_status='unknown',
        lease_token=NULL,lease_until=NULL,last_error='LEASE_EXPIRED',updated_at=?
        WHERE ${abandoned}`)
        .run(at,tenant,at);
      db.prepare(`UPDATE boss_daily_brief_deliveries SET delivery_status='blocked',last_error=?,updated_at=?
        WHERE ${overdue}`)
        .run(expired,at,tenant,date);
      return unknown.changes;
    });
    if (count) logger.warn?.('[sales-inbox] 经营简报租约过期，停止自动重发',count);
  }

  function enqueue(tenant, date) {
    // Avoid a write lock and repeated identity lookups on idle polls.
    const grants = readSnapshot(storage,() => storage.read(db => {
      const queued = db.prepare(`SELECT boss_person_id FROM boss_daily_brief_deliveries
        WHERE tenant_key=? AND business_date=?`).all(tenant,date);
      return listEligibleDailyBriefBosses(auth,new Set(queued.map(row => row.boss_person_id)));
    }));
    if (!grants.length) return;
    write(db => {
      const at = now();
      const current = schedule(at);
      if (!current.open || current.date !== date) return;
      const insert = db.prepare(`INSERT INTO boss_daily_brief_deliveries
        (tenant_key,boss_person_id,business_date,issuer_epoch,app_id,open_id,send_uuid,
          delivery_status,next_attempt_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,'pending',?,?,?) ON CONFLICT(tenant_key,boss_person_id,business_date) DO NOTHING`);
      for (const grant of grants) {
        if (grant.tenantKey !== tenant) continue;
        const key = [tenant,grant.personId,date];
        const app = feishu.appId() || '';
        const openId = recipient(grant.personId,app,tenant);
        insert.run(...key,grant.salesEpoch,app,openId,digest(['boss-daily-brief',...key]).slice(0,48),at,at,at);
      }
    });
  }

  function claim(key) {
    return write(db => {
      const at = now();
      const current = schedule(at);
      if (!current.open || current.date !== key[2]) return;
      return db.prepare(`UPDATE boss_daily_brief_deliveries SET delivery_status='sending',lease_token=?,lease_until=?,
        attempts=attempts+1,updated_at=? WHERE ${keyWhere} AND ${retryable} RETURNING *`)
        .get(randomUUID(),at+120_000,at,...key,at);
    });
  }

  function finish(job, { outcome, errorCode = null, messageId = null }) {
    const status = outcome === 'blocked' && errorCode === unmapped ? 'unmapped' : outcome;
    write(db => {
      const at = now();
      const next = status === 'failed' && job.attempts < 3 ? at + 15_000 * 2 ** (job.attempts-1) : at;
      db.prepare(`UPDATE boss_daily_brief_deliveries SET delivery_status=?,message_id=?,last_error=?,
        next_attempt_at=?,updated_at=?,lease_token=NULL,lease_until=NULL WHERE ${leased}`)
        .run(status,messageId,errorCode,next,at,...keyOf(job),job.lease_token,at);
    });
  }

  function check(job, paused, switches) {
    if (paused() || storage.read(db => db.isTransaction)) return 'DELIVERY_PAUSED';
    return readSnapshot(storage,() => storage.read(db => {
      const grant = resolveDailyBriefBoss({ ...auth, personId:job.boss_person_id });
      if (!grant || grant.tenantKey !== job.tenant_key || grant.salesEpoch !== job.issuer_epoch ||
          switches !== deliverySwitches(job)) return 'AUTH_REVOKED';
      if (!job.open_id || recipient(job.boss_person_id,job.app_id,job.tenant_key) !== job.open_id) return unmapped;
      const at = now();
      const current = schedule(at);
      if (!current.open || current.date !== job.business_date) return expired;
      const live = db.prepare(`SELECT 1 FROM boss_daily_brief_deliveries WHERE ${leased}
        AND issuer_epoch=? AND app_id=? AND open_id=? AND send_uuid=? AND message_id IS NULL`)
        .get(...keyOf(job),job.lease_token,at,job.issuer_epoch,job.app_id,job.open_id,job.send_uuid);
      if (!live) return 'LEASE_INVALID';
    }));
  }

  async function optionalComment(brief) {
    try {
      if (sourceEnv.DSH_SALES_PAUSE_AI === '1' || storage.read(db => db.isTransaction)) return null;
      // No private fields or references to the deterministic card cross the hook boundary.
      const { tenantKey, businessDate } = brief.meta;
      const input = sanitizePublicBriefInput(brief);
      const signal = AbortSignal.timeout(10_000);
      const raw = await withinSignal(buildAiComment({ meta:{ tenantKey,businessDate }, ...input },{ signal }),signal);
      if (sourceEnv.DSH_BOSS_DAILY_BRIEF_AI !== '1' || sourceEnv.DSH_SALES_PAUSE_AI === '1') return null;
      return verifyPublicBriefComment(raw,sanitizePublicBriefInput(brief));
    } catch {
      return null;
    }
  }

  async function deliver(job, paused) {
    const switches = deliverySwitches(job);
    const preSend = () => check(job,paused,switches);
    const errorCode = preSend();
    if (errorCode) return finish(job,{ outcome:'blocked', errorCode });
    let card;
    try {
      const brief = buildOnlineBossDailyBrief({ ...auth, storage, configuredCorps, cohortCheckpoint,
        personId:job.boss_person_id, at:now(), businessDate:job.business_date });
      const aiComment = sourceEnv.DSH_BOSS_DAILY_BRIEF_AI === '1' && typeof buildAiComment === 'function'
        ? await optionalComment(brief) : null;
      card = buildBossDailyBriefCard(brief,{ aiComment });
    } catch (error) {
      const denied = error.message === 'CONTEXT';
      return finish(job,{ outcome:denied ? 'blocked' : 'failed',
        errorCode:denied ? 'AUTH_REVOKED' : 'BRIEF_BUILD_FAILED' });
    }
    const hash = digest(card);
    const saved = write(db => db.prepare(`UPDATE boss_daily_brief_deliveries SET payload_hash=? WHERE ${leased}`)
      .run(hash,...keyOf(job),job.lease_token,now()).changes);
    if (!saved) return;
    // Token acquisition and POST must run outside both the write transaction and the read snapshot.
    const result = await sendPrivateFeishuCard({ feishu, appId:job.app_id, openId:job.open_id,
      sendUuid:job.send_uuid, card, preSend });
    finish(job,result);
  }

  async function tick(stopped = () => false) {
    const paused = () => stopped() || disabled();
    if (paused() || storage.read(db => db.isTransaction)) return;
    recover();
    const { open, date } = schedule(now());
    const tenant = companyIdentity()?.tenantKey;
    if (!open || !tenant) return;
    enqueue(tenant,date);
    // Also examine previously queued jobs whose issuer has since lost eligibility.
    const due = storage.read(db => db.prepare(`SELECT boss_person_id FROM boss_daily_brief_deliveries
      WHERE tenant_key=? AND business_date=? AND ${retryable} ORDER BY next_attempt_at,boss_person_id`)
      .all(tenant,date,now()));
    for (const row of due) {
      if (paused()) break;
      const job = claim([tenant,row.boss_person_id,date]);
      if (job) await deliver(job,paused);
    }
  }

  return { tick, recover };
}
