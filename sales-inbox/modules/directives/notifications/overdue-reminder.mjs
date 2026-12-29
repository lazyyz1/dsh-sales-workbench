import { createHash, randomUUID } from 'node:crypto';
import { businessTimezone, dateInTimezone } from '../../../business-clock.mjs';
import { purchaseProjection } from '../../../purchase-grading.mjs';
import { bossDirectivesEnabled } from '../../brain/policy.mjs';
import { readSnapshot } from '../../mobile-api/shared.mjs';
import { contactRestrictions } from '../../shared/contact-restrictions.mjs';
import { definitelyRejected, publicDomain, safeMd, validMessageId, validOpenId } from './feishu-card.mjs';

const hour = new Intl.DateTimeFormat('en-GB', { timeZone:businessTimezone, hour:'2-digit', hourCycle:'h23' });
function workingDay(at) {
  const h = Number(hour.format(at));
  return h >= 9 && h < 21 ? dateInTimezone(at) : null;
}

export function buildOverdueReminderCard({ id, title, dueAt, actionType }, { publicOrigin } = {}) {
  const lines = ['**标题**：' + safeMd(title)];
  if (dueAt != null && Number.isFinite(new Date(dueAt).getTime())) {
    const due = new Date(dueAt).toLocaleString('zh-CN',{timeZone:businessTimezone,hour12:false});
    lines.push('**截止时间（北京时间）**：' + safeMd(due));
  }
  if (actionType === 'internal_check') lines.push('仅限内部核查，禁止对外联系。');
  lines.push('请抽空核对办理进度，如已处理，请在交办中填写回执。');
  const elements = [{ tag:'markdown', content:lines.join('\n') }];
  const origin = publicDomain(publicOrigin);
  if (origin && /^DIR-[0-9a-f]{24}$/.test(id)) {
    const pc = origin + '/sales/team?directive=' + id;
    const mobile = origin + '/sales/m/#directives/' + id;
    elements.push({ tag:'button', type:'primary', text:{tag:'plain_text',content:'查看交办'},
      behaviors:[{type:'open_url',default_url:pc,pc_url:pc,ios_url:mobile,android_url:mobile}] });
  }
  return { schema:'2.0', header:{template:'orange',title:{tag:'plain_text',content:'⏰ 上级交办已超期提醒'}},
    body:{elements} };
}

const overdue = `d.department='sales' AND d.confirmed_at IS NOT NULL AND d.status IN ('dispatched','accepted')
  AND d.due_at IS NOT NULL AND d.due_at<?`;
const retryable = `delivery_status IN ('pending','failed') AND message_id IS NULL AND attempts<3 AND next_attempt_at<=?`;

// The transport marks some connection timeouts as definitelyNotSent. Reminders
// take the conservative path for all timeouts, including token acquisition.
function retryAllowed(error) {
  const code = error?.diagnostic?.causeCode ?? error?.cause?.code ?? error?.code;
  const name = error?.diagnostic?.causeName ?? error?.name;
  if (['AbortError','TimeoutError'].includes(name) || ['ETIMEDOUT','ECONNRESET','UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT'].includes(code)) return false;
  return definitelyRejected(error);
}

function event(db, row, status, at, error) {
  db.prepare(`INSERT INTO directive_events(directive_id,tenant_key,actor_type,event_type,detail_json,created_at)
    VALUES(?,?,'system',?,?,?)`).run(row.directive_id,row.tenant_key,'overdue_reminder_'+status,
    JSON.stringify({businessDate:row.business_date,attempts:row.attempts,error}),at);
}

function customerBlocked(db, row, today) {
  if (row.context_kind !== 'sales.customer' || !row.context_id) return false;
  const customer = db.prepare('SELECT body FROM customers WHERE id=? AND owner_id=?')
    .get(row.context_id,row.assignee_person_id);
  if (!customer) return true;
  const lead = JSON.parse(customer.body);
  const saved = db.prepare("SELECT body FROM documents WHERE namespace='sales-grade-suggestions' AND key=?").get(row.context_id);
  const rating = purchaseProjection(lead, saved && JSON.parse(saved.body), { today });
  return contactRestrictions(lead,rating,today).fullDnd || lead.fullDnd || lead.crmV2?.fullDnd;
}

export function createDirectiveOverdueReminders({ storage, accounts, sourceEnv = {}, explicitBoss, companyIdentity,
  feishu, sandbox, publicOrigin, enabled = () => false, validateDelivery, now = Date.now, maxPerAssigneePerTick = 5 }) {
  const write = work => storage.transaction(() => storage.read(work));
  const blocked = () => sourceEnv.DSH_BOSS_DIRECTIVES_OVERDUE_REMINDER !== '1' || !enabled() ||
    storage.readOnly || sandbox.settings().enabled;

  function issuerCurrent(row) {
    const id = row.issuer_person_id;
    if (companyIdentity()?.tenantKey !== row.tenant_key || !bossDirectivesEnabled(sourceEnv,id) ||
        explicitBoss(id) !== true) return false;
    const person = accounts.directory.get(id);
    if (!person || person.status !== 'active' || person.feishu_tenant !== row.tenant_key ||
        person.sales_epoch !== row.issuer_epoch || person.sales_removed || person.roster_dismissed || person.placeholder)
      return false;
    const roles = accounts.officeRolesFor(person);
    return roles.boss === 'boss' && Boolean(roles.sales);
  }

  function recipient(row, app) {
    if (!app || !feishu.configured() || feishu.appId() !== app || feishu.tenantKey() !== row.tenant_key) return null;
    const openId = accounts.directory.feishuOpenIdFor(row.assignee_person_id,app,row.tenant_key);
    return validOpenId(openId) ? openId : null;
  }

  function disqualified(db, row, day) {
    if (!row || !issuerCurrent(row) || !validateDelivery(db,row)) return 'DIRECTIVE_INVALID';
    if (customerBlocked(db,row,day)) return 'CONTACT_RESTRICTED';
    if (db.prepare(`SELECT 1 FROM directive_feishu_cards WHERE directive_id=? AND tenant_key=? AND assignee_person_id=?
      AND delivery_status IN ('pending','sending','unknown') LIMIT 1`)
      .get(row.id,row.tenant_key,row.assignee_person_id)) return 'FIRST_CARD_UNRESOLVED';
    return null;
  }

  function recover() {
    if (blocked() || !workingDay(now()) || storage.read(db => db.isTransaction)) return;
    const at = now();
    const expired = "delivery_status='sending' AND (lease_until IS NULL OR lease_until<=?)";
    if (!storage.read(db => db.prepare(`SELECT 1 FROM directive_overdue_reminders WHERE ${expired} LIMIT 1`).get(at))) return;
    write(db => {
      const rows = db.prepare(`UPDATE directive_overdue_reminders SET delivery_status='unknown',
        lease_token=NULL,lease_until=NULL,last_error='DELIVERY_UNKNOWN',updated_at=? WHERE ${expired}
        RETURNING directive_id,tenant_key,business_date,attempts`).all(at,at);
      for (const row of rows) event(db,row,'unknown',at,'LEASE_EXPIRED');
    });
  }

  // Enqueue and lease one candidate at a time. No lease runs down while another POST is in flight.
  function claim(candidate, day) {
    return write(db => {
      const at = now();
      if (workingDay(at) !== day) return;
      const row = db.prepare(`SELECT d.* FROM directives d WHERE d.id=? AND d.tenant_key=?
        AND d.assignee_person_id=? AND ${overdue}`).get(candidate.id,candidate.tenant_key,candidate.assignee_person_id,at);
      if (disqualified(db,row,day)) return;
      const key = [row.tenant_key,row.id,day];
      const app = feishu.appId() || '';
      const openId = recipient(row,app);
      const uuid = createHash('sha256').update(JSON.stringify(['directive-overdue',...key])).digest('hex').slice(0,48);
      const inserted = db.prepare(`INSERT INTO directive_overdue_reminders(tenant_key,directive_id,business_date,
        app_id,assignee_person_id,assignee_epoch,open_id,send_uuid,delivery_status,last_error,next_attempt_at,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_key,directive_id,business_date) DO NOTHING RETURNING *`)
        .get(...key,app,row.assignee_person_id,row.assignee_epoch,openId,uuid,openId?'pending':'unmapped',
          openId?null:'OPEN_ID_UNMAPPED',at,at,at);
      if (inserted && !openId) {
        event(db,inserted,'unmapped',at,inserted.last_error);
        return;
      }
      return db.prepare(`UPDATE directive_overdue_reminders SET delivery_status='sending',lease_token=?,lease_until=?,
        attempts=attempts+1,updated_at=? WHERE tenant_key=? AND directive_id=? AND business_date=?
        AND ${retryable} RETURNING rowid AS key,*`).get(randomUUID(),at+120_000,at,...key,at);
    });
  }

  function readCurrent(db, job) {
    const at = now();
    if (workingDay(at) !== job.business_date) return {error:'OUTSIDE_WINDOW'};
    const row = db.prepare(`SELECT d.* FROM directives d JOIN directive_overdue_reminders r
      ON d.id=r.directive_id AND d.tenant_key=r.tenant_key AND d.assignee_person_id=r.assignee_person_id
      AND d.assignee_epoch=r.assignee_epoch WHERE r.rowid=? AND r.lease_token=? AND r.delivery_status='sending'
      AND r.lease_until>? AND r.business_date=? AND ${overdue}`).get(job.key,job.lease_token,at,job.business_date,at);
    const error = disqualified(db,row,job.business_date);
    if (error) return {error};
    if (!validOpenId(job.open_id) || recipient(row,job.app_id) !== job.open_id) return {error:'OPEN_ID_UNMAPPED'};
    return {row};
  }

  function finish(job, status, error = null, messageId = null) {
    write(db => {
      const at = now();
      const next = status === 'failed' ? at + 15_000 * 2 ** (job.attempts-1) : at;
      const saved = db.prepare(`UPDATE directive_overdue_reminders SET delivery_status=?,message_id=?,last_error=?,
        open_id=?,next_attempt_at=?,updated_at=?,lease_token=NULL,lease_until=NULL,attempts=attempts-?
        WHERE rowid=? AND lease_token=? AND delivery_status='sending' AND lease_until>? RETURNING *`)
        .get(status,messageId,error,status==='unmapped'?null:job.open_id,next,at,Number(status==='pending'),
          job.key,job.lease_token,at);
      if (saved) event(db,saved,status,at,error);
    });
  }

  function reject(job, error) {
    if (error === 'OPEN_ID_UNMAPPED') return finish(job,'unmapped',error);
    if (error === 'FIRST_CARD_UNRESOLVED' || error === 'PAUSED') return finish(job,'pending',error);
    return finish(job,'suppressed',error);
  }

  async function deliver(job, paused) {
    const currentDelivery = () => readSnapshot(storage, () => storage.read(db => readCurrent(db,job)));
    const {row,error} = currentDelivery();
    if (error) return reject(job,error);
    const render = current => JSON.stringify(buildOverdueReminderCard({id:current.id,title:current.title,
      dueAt:current.due_at,actionType:current.action_type},{publicOrigin:publicOrigin()}));
    const payload = {content:render(row),receive_id:job.open_id,msg_type:'interactive',uuid:job.send_uuid};
    let rejection;
    const preSend = () => {
      const current = paused() ? {error:'PAUSED'} : currentDelivery();
      rejection = current.error;
      if (!rejection) {
        payload.content = render(current.row);
        const at = now();
        if (at >= job.lease_until || workingDay(at) !== job.business_date) rejection = 'OUTSIDE_WINDOW';
      }
      if (rejection) throw new Error('Overdue reminder blocked');
    };
    let result;
    try {
      result = await feishu.application().authorized('/im/v1/messages?receive_id_type=open_id',{
        method:'POST',payload,retryLimit:0,retryInvalidToken:false,preSend,
      });
    } catch (error) {
      if (rejection) return reject(job,rejection);
      if (retryAllowed(error)) return finish(job,'failed','SEND_FAILED');
      return finish(job,'unknown','DELIVERY_UNKNOWN');
    }
    const id = result?.data?.message_id;
    if (!validMessageId(id)) return finish(job,'unknown','DELIVERY_UNKNOWN');
    finish(job,'sent',null,id);
  }

  async function tick(stopped = () => false) {
    const paused = () => stopped() || blocked();
    if (paused()) return;
    const at = now(), day = workingDay(at);
    if (!day || storage.read(db => db.isTransaction)) return;
    recover();
    const tenant = companyIdentity()?.tenantKey;
    if (!tenant) return;
    // An unresolved POST blocks future days too, until its outcome is reconciled.
    const candidates = storage.read(db => db.prepare(`SELECT d.id,d.tenant_key,d.assignee_person_id FROM directives d
      LEFT JOIN directive_overdue_reminders r ON r.tenant_key=d.tenant_key AND r.directive_id=d.id AND r.business_date=?
      WHERE d.tenant_key=? AND ${overdue} AND (r.directive_id IS NULL OR (${retryable}))
        AND NOT EXISTS (SELECT 1 FROM directive_overdue_reminders u WHERE u.tenant_key=d.tenant_key
          AND u.directive_id=d.id AND u.delivery_status IN ('sending','unknown'))
      ORDER BY d.due_at,d.id`).all(day,tenant,at,at));
    const counts = new Map();
    for (const candidate of candidates) {
      if (paused() || workingDay(now()) !== day) break;
      const person = candidate.assignee_person_id;
      const used = counts.get(person) ?? 0;
      if (used >= maxPerAssigneePerTick) continue;
      const job = claim(candidate,day);
      if (!job) continue;
      counts.set(person,used+1);
      await deliver(job,paused);
    }
  }

  return { tick, recover };
}
