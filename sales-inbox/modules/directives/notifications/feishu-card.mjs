import { createHash, randomUUID } from 'node:crypto';
import { publicHttpsOrigin } from '../../../core/trusted-web.mjs';
import { isFeishuPermissionDenied, feishuInterrupted, feishuResponseRejected } from '../../../feishu-api.mjs';
import { validOpenId, validMessageId } from '../../shared/feishu-identifiers.mjs';

const headers = {
  dispatched:['blue','📌 收到新的上级交办'],
  accepted:['blue','📌 上级交办处理中'],
  completed:['green','✅ 上级交办已完成'],
  cancelled:['grey','上级交办已取消'],
};
const reasons = {
  boss_cancelled:'下发人已撤回', customer_deleted:'客户已删除', customer_transferred:'客户已转交',
  assignee_offboarded:'执行人已离职或失去资格', issuer_offboarded:'下发人已离职或失去资格',
  dnd_restricted:'客户已设为勿扰', pool_exited:'客户已退出跟进池',
};

export function safeMd(value, max = 120) {
  const plain = String(value ?? '').replace(/[\r\n]+/g,' ').trim()
    .replace(/[\u200b-\u200d\ufeff]/g,'').replace(/\p{Nd}(?:[ -]?\p{Nd}){10,}/gu,'＊＊＊')
    .replaceAll('<','＜').replaceAll('>','＞');
  return [...plain].slice(0,max).join('').replace(/([\\*~[\]()`_#|!])/g,'\\$1');
}

export function publicDomain(value) {
  const origin = publicHttpsOrigin(value);
  if (!origin) return null;
  const { hostname } = new URL(origin);
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(hostname) ||
      /\.(?:localhost|local|internal|lan|home|arpa)$/.test(hostname)) return null;
  return origin;
}

export function buildDirectiveCard(directive, { publicOrigin } = {}) {
  const { id, status, title, issuerName, actionType, contextLabel, instruction, dueAt, receiptText, cancelReason } = directive;
  const [template, content] = headers[status];
  // A cancelled card can remain visible to the previous owner. Remove customer and task text.
  const lines = [];
  if (status === 'cancelled') {
    lines.push('**取消原因**：' + (Object.hasOwn(reasons,cancelReason) ? reasons[cancelReason] : '交办已失效'));
  } else {
    lines.push('**标题**：' + safeMd(title), '**下发人**：' + (safeMd(issuerName,60) || '上级'),
      '**任务类型**：' + (actionType === 'customer_followup' ? '客户跟进' : '仅限内部核查 · 禁止对外联系'));
    if (contextLabel) lines.push('**关联客户**：' + safeMd(contextLabel,80));
    if (dueAt != null && Number.isFinite(new Date(dueAt).getTime())) {
      const due = new Date(dueAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
      lines.push('**截止时间（北京时间）**：' + safeMd(due));
    }
    lines.push('**具体要求**：' + safeMd(instruction,400));
    if (status === 'completed') lines.push('**办理回执**：' + safeMd(receiptText,300));
  }
  const elements = [{ tag:'markdown', content:lines.join('\n') }];
  const origin = publicDomain(publicOrigin);
  if (origin && status !== 'cancelled' && /^DIR-[0-9a-f]{24}$/.test(id)) {
    const pc = origin + '/sales/team?directive=' + id;
    const mobile = origin + '/sales/m/#directives/' + id;
    elements.push({ tag:'button', type:'primary', text:{tag:'plain_text',content:'查看交办'},
      behaviors:[{type:'open_url',default_url:pc,pc_url:pc,ios_url:mobile,android_url:mobile}] });
  }
  return { schema:'2.0', config:{update_multi:true}, header:{template,title:{tag:'plain_text',content}}, body:{elements} };
}

export { validOpenId, validMessageId };

export function permissionDenied(error) {
  if (!error || error.hasMessageId || feishuInterrupted(error)) return false;
  const status = error.httpStatus ?? error.diagnostic?.httpStatus ?? error.status;
  // A permission code inside a gateway failure is not a reliable rejection.
  return status === 403 || ((status == null || status === 200) && isFeishuPermissionDenied(error));
}

export function definitelyRejected(error) {
  if (!error || error.hasMessageId || feishuInterrupted(error)) return false;
  const code = error.diagnostic?.causeCode ?? error.cause?.code ?? error.code;
  if (error.beforeMessageSend || ['ENOTFOUND','ECONNREFUSED'].includes(code)) return true;
  // The API wrapper uses a local 502 even for a failed connection or an HTTP 200 rejection.
  const httpStatus = error.httpStatus ?? error.diagnostic?.httpStatus;
  if (httpStatus != null) return feishuResponseRejected({ ...error, httpStatus });
  if (error.diagnostic?.stage === 'fetch') return error.definitelyNotSent === true;
  if (error.status != null) return feishuResponseRejected({ ...error, httpStatus:error.status });
  return error.definitelyNotSent === true;
}

function event(db, row, type, at, detail = {}) {
  db.prepare(`INSERT INTO directive_events(directive_id,tenant_key,actor_type,event_type,detail_json,created_at)
    VALUES(?,?,'system',?,?,?)`).run(row.directive_id,row.tenant_key,type,JSON.stringify(detail),at);
}

export function createDirectiveFeishuCards({ storage, directory, feishu, publicOrigin, enabled, sandbox,
  validateDelivery, now = Date.now, logger = console }) {
  function recipient(personId, appId, tenant) {
    if (!appId || !feishu.configured() || feishu.tenantKey() !== tenant || feishu.appId() !== appId) return null;
    const openId = directory.feishuOpenIdFor(personId,appId,tenant);
    return validOpenId(openId) ? openId : null;
  }

  function enqueue(db, directive) {
    const { id, tenant_key:tenant, assignee_person_id:person, assignee_epoch:epoch, card_version:version } = directive;
    const app = feishu.appId() || '';
    const openId = recipient(person,app,tenant);
    const uuid = createHash('sha256').update(JSON.stringify(['directive-card',tenant,app,id,person])).digest('hex').slice(0,48);
    const at = now();
    db.prepare(`INSERT INTO directive_feishu_cards(directive_id,tenant_key,app_id,assignee_person_id,
      assignee_epoch,open_id,send_uuid,delivery_status,target_card_version,synced_card_version,next_attempt_at,last_error,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,0,?,?,?)`).run(id,tenant,app,person,epoch,openId,uuid,openId ? 'pending':'unmapped',
      version,at,openId ? null:'OPEN_ID_UNMAPPED',at);
    if (!openId) event(db,{directive_id:id,tenant_key:tenant},'feishu_unmapped',at);
  }

  const write = work => storage.transaction(() => storage.read(work));
  const due = `next_attempt_at<=? AND (
    (delivery_status IN ('pending','failed') AND message_id IS NULL AND attempts<3 AND last_error IS NOT 'PERMISSION_DENIED') OR
    (delivery_status='sent' AND message_id IS NOT NULL AND synced_card_version<target_card_version AND attempts<6))`;

  function recover() {
    const at = now();
    const expired = "delivery_status='sending' AND (lease_until IS NULL OR lease_until<=?)";
    if (!storage.read(db => db.prepare(`SELECT 1 FROM directive_feishu_cards WHERE ${expired} LIMIT 1`).get(at))) return;
    const count = write(db => {
      const rows = db.prepare(`UPDATE directive_feishu_cards SET lease_token=NULL,lease_until=NULL,
        delivery_status=CASE WHEN message_id IS NULL THEN 'unknown' ELSE 'sent' END,
        last_error=CASE WHEN message_id IS NULL THEN 'DELIVERY_UNKNOWN' ELSE last_error END,
        next_attempt_at=?,updated_at=? WHERE ${expired} RETURNING directive_id,tenant_key,message_id`).all(at,at,at);
      const unknown = rows.filter(row => row.message_id === null);
      for (const row of unknown) event(db,row,'feishu_delivery_unknown',at,{reason:'LEASE_EXPIRED'});
      return unknown.length;
    });
    if (count) logger.warn?.('[sales-inbox] 交办卡片租约过期，停止自动重发',count);
  }

  function claim(key) {
    return write(db => {
      const at = now();
      return db.prepare(`UPDATE directive_feishu_cards SET delivery_status='sending',lease_token=?,lease_until=?,
        attempts=attempts+(message_id IS NULL),updated_at=? WHERE rowid=? AND ${due} RETURNING rowid AS key,*`)
        .get(randomUUID(),at+120_000,at,key,at);
    });
  }

  function readCurrent(db, job) {
    const row = db.prepare(`SELECT d.* FROM directives d JOIN directive_feishu_cards c
      ON d.id=c.directive_id AND d.tenant_key=c.tenant_key AND d.assignee_person_id=c.assignee_person_id
      AND d.assignee_epoch=c.assignee_epoch WHERE c.rowid=? AND c.lease_token=? AND c.delivery_status='sending'
      AND c.lease_until>? AND d.confirmed_at IS NOT NULL`).get(job.key,job.lease_token,now());
    if (!row || (!job.message_id && !['dispatched','accepted'].includes(row.status)) ||
        (job.message_id !== null && !validMessageId(job.message_id)) ||
        (row.status !== 'cancelled' && !validateDelivery(db,row))) return {error:'DIRECTIVE_INVALID'};
    if (!validOpenId(job.open_id) || recipient(job.assignee_person_id,job.app_id,job.tenant_key) !== job.open_id)
      return {error:'OPEN_ID_UNMAPPED'};
    return {row};
  }

  function finish(job, { status, type, messageId=job.message_id, version=job.synced_card_version,
    attempts=job.attempts, error=null, next=now() }) {
    return write(db => {
      const at = now();
      const saved = db.prepare(`UPDATE directive_feishu_cards SET delivery_status=?,message_id=?,synced_card_version=?,
        attempts=?,last_error=?,next_attempt_at=?,updated_at=?,lease_token=NULL,lease_until=NULL,open_id=?
        WHERE rowid=? AND lease_token=? AND delivery_status='sending' RETURNING target_card_version`)
        .get(status,messageId,version,attempts,error,next,at,status==='unmapped'?null:job.open_id,job.key,job.lease_token);
      if (!saved) return false;
      event(db,job,type,at,{ version, attempts, error });
      return status === 'sent' && !error && version > job.synced_card_version && saved.target_card_version > version;
    });
  }

  function failed(job, error) {
    const patch = job.message_id !== null;
    if (!patch && permissionDenied(error)) return reject(job,'PERMISSION_DENIED');
    if (!patch && !definitelyRejected(error)) {
      logger.warn?.('[sales-inbox] 交办卡片送达结果未知，停止自动重发',job.directive_id);
      return finish(job,{status:'unknown',type:'feishu_delivery_unknown',error:'DELIVERY_UNKNOWN'});
    }
    const attempts = job.attempts + Number(patch);
    const delay = 15_000 * 2 ** (attempts-1);
    return finish(job,{status:patch?'sent':'failed',type:patch?'feishu_patch_failed':'feishu_failed',
      error:patch?'PATCH_FAILED':'SEND_FAILED',attempts,next:now()+delay});
  }

  function reject(job, error) {
    if (job.message_id !== null) return failed(job);
    if (error === 'OPEN_ID_UNMAPPED') return finish(job,{status:'unmapped',type:'feishu_unmapped',error});
    return finish(job,{status:'failed',type:'feishu_failed',error,next:Number.MAX_SAFE_INTEGER});
  }

  function render(row) {
    return JSON.stringify(buildDirectiveCard({
      id:row.id, status:row.status, title:row.title, issuerName:directory.get(row.issuer_person_id)?.name,
      actionType:row.action_type, contextLabel:row.context_label, dueAt:row.due_at, instruction:row.instruction,
      receiptText:row.receipt_text, cancelReason:row.cancel_reason,
    },{publicOrigin:publicOrigin()}));
  }

  async function deliver(job, blocked) {
    const patch = job.message_id !== null;
    const {row,error} = storage.read(db => readCurrent(db,job));
    if (error) return reject(job,error);
    let version = row.card_version;
    const content = render(row);
    const path = '/im/v1/messages' + (patch ? '/'+job.message_id : '?receive_id_type=open_id');
    const payload = patch ? {content} : {content,receive_id:job.open_id,msg_type:'interactive',uuid:job.send_uuid};
    // Token acquisition is asynchronous. Recheck the lease and grants immediately before the HTTP write.
    let rejection;
    const preSend = () => {
      if (blocked()) throw Object.assign(new Error('Delivery paused'),{definitelyNotSent:true});
      const current = storage.read(db => readCurrent(db,job));
      if (current.error) {
        rejection = current.error;
        throw new Error('Delivery blocked');
      }
      if (current.row.card_version !== version) {
        payload.content = render(current.row);
        version = current.row.card_version;
      }
    };
    let result;
    try {
      result = await feishu.application().authorized(path,{
        method:patch?'PATCH':'POST',payload,retryLimit:0,retryInvalidToken:false,preSend,
      });
    } catch (error) {
      if (rejection) return reject(job,rejection);
      return failed(job,error);
    }
    const messageId = patch ? job.message_id : result?.data?.message_id;
    if (!validMessageId(messageId)) return failed(job);
    return finish(job,{status:'sent',type:patch?'feishu_patched':'feishu_sent',messageId,version});
  }

  async function tick(stopped = () => false) {
    const blocked = () => stopped() || !enabled() || storage.readOnly || sandbox.settings().enabled;
    if (blocked() || storage.read(db => db.isTransaction)) return;
    recover();
    const batch = storage.read(db => db.prepare(`SELECT rowid AS key FROM directive_feishu_cards WHERE ${due}
      ORDER BY next_attempt_at,rowid LIMIT 20`).all(now()));
    for (const {key} of batch) {
      while (!blocked()) {
        const job = claim(key);
        if (!job || !await deliver(job,blocked)) break;
      }
    }
  }

  return { enqueue, tick, statusReader };
}

export function statusReader(db) {
  const query = db.prepare(`SELECT delivery_status FROM directive_feishu_cards WHERE directive_id=? AND tenant_key=?
    AND assignee_person_id=? AND assignee_epoch=? ORDER BY updated_at DESC LIMIT 1`);
  return row => query.get(row.id,row.tenant_key,row.assignee_person_id,row.assignee_epoch)?.delivery_status;
}
