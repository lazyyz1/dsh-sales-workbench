import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { validChatId } from '../../feishu-notify.mjs';
import { redactFollowupText } from '../../sales-grading.mjs';
import { publicDomain, validMessageId } from '../directives/notifications/feishu-card.mjs';
import { containsContact } from '../mobile-api/shared.mjs';
import { resolveFeishuBossDirectiveActor } from './channel-auth.mjs';
import { cleanAnswer } from './output.mjs';
import { feishuBossDirectivesEntryEnabled } from './policy.mjs';
import { label } from './tools/sales-roster.mjs';

const confirm = 'boss-directive-confirm', cancel = 'boss-directive-cancel';
const lifetime = 30 * 60_000;
const denied = () => new RequestError(403,'仅限当前有权限的下发人本人操作原卡片',{ code:'FORBIDDEN_SCOPE' });
const stale = message => new RequestError(409,message,{ code:'DIRECTIVE_INVALID_STATE' });
const digest = token => createHash('sha256').update(token).digest();
const plain = content => ({ tag:'plain_text', content });
const paragraph = content => ({ tag:'div', text:plain(content) });

function summary(value, max) {
  const text = cleanAnswer(String(value ?? '').normalize('NFKC')).replace(/\s+/g,' ')
    .replace(/\p{Nd}(?:[ -]?\p{Nd}){10,}/gu,'***').replace(/\b(?:ou|oc|om)_[\w-]+/g,'***');
  const masked = redactFollowupText(text,text.length);
  return containsContact(masked) ? '***' : [...masked].slice(0,max).join('');
}

function card(title, template, elements) {
  return { schema:'2.0', config:{ enable_forward:false, update_multi:true },
    header:{ template, title:plain(title) }, body:{ elements } };
}

export function buildBossDraftPreviewCard(directive, { publicOrigin, createdAt = Date.now() } = {}) {
  const { id:directiveId, version:expectedVersion, dueAt, restrictionSnapshot } = directive;
  const fullDnd = !!restrictionSnapshot?.fullDnd;
  const expiresAt = createdAt + lifetime;
  const due = dueAt && Number.isFinite(new Date(dueAt).getTime())
    ? new Date(dueAt).toLocaleString('zh-CN',{ timeZone:'Asia/Shanghai',hour12:false }) : '未指定';
  const elements = [paragraph([
    '标题　' + summary(directive.title,120),
    '执行人　' + (summary(label(directive.assigneeName),60) || '姓名未提供'),
    '类型　' + (directive.actionType === 'customer_followup' ? '客户跟进' : '仅限内部核查'),
    directive.contextLabel && '客户　' + summary(label(directive.contextLabel),80),
    '截止时间（北京时间）　' + due,
    '要求　' + summary(directive.instruction,400),
    '草稿尚未下发，卡片操作 30 分钟内有效。',
  ].filter(Boolean).join('\n'))];
  // Independent capabilities prevent changing cancel into confirm or vice versa.
  function button(action, text, type) {
    const value = { action, directiveId, expectedVersion, expiresAt, actionToken:randomBytes(32).toString('base64url') };
    elements.push({ tag:'button', type, text:plain(text), behaviors:[{ type:'callback', value }] });
  }
  if (fullDnd) {
    elements.push(paragraph('全面勿扰，仅限内部核查，禁止对外联系。须在网页端二次确认。'));
    const origin = publicDomain(publicOrigin);
    if (origin) elements.push({ tag:'button', type:'primary', text:plain('前往网页端确认'),
      behaviors:[{ type:'open_url', default_url:origin + '/boss-board' }] });
  } else button(confirm,'确认下发','primary');
  button(cancel,'取消草稿','default');
  return card('交办草稿 · 待本人确认',fullDnd ? 'orange' : 'blue',elements);
}

const statuses = {
  pending:'已入队等待飞书送达', sent:'飞书已送达', unmapped:'站内已达，飞书未绑定',
  unknown:'站内已达，飞书送达结果未知', failed:'站内已达，飞书投递失败',
  accepted:'执行人已接单', completed:'已完成', dispatched:'站内已达',
  withdrawn:'交办已撤回或失效', cancelled:'已取消草稿', expired:'预览已失效，请在网页端查看最新状态',
};

function finalCard(state) {
  const confirmed = !['cancelled','expired','withdrawn'].includes(state);
  return card('交办进度',confirmed ? 'green' : 'grey',
    [paragraph((confirmed ? '已确认下发 · ' : '') + statuses[state])]);
}

export function createFeishuBossDraftCards({ storage, accounts, companyIdentity, explicitBoss, sourceEnv = {},
  businessDate, historyScope, directiveBus, feishu, sandbox, readBotConfig, enabled = () => true, now = Date.now }) {
  const write = work => storage.transaction(() => storage.read(work));
  const permitted = () => !storage.readOnly && feishuBossDirectivesEntryEnabled(sourceEnv) && enabled() === true &&
    sourceEnv.DSH_SALES_SANDBOX_LOCAL !== '1' && sourceEnv.DSH_SALES_SANDBOX !== '1' && !sandbox?.settings().enabled;

  function resolve(tenantKey, appId, openId) {
    if (!permitted() || (feishu?.appId && feishu.appId() !== appId) ||
        (feishu?.tenantKey && feishu.tenantKey() !== tenantKey)) return null;
    if (readBotConfig) {
      const cfg = readBotConfig();
      if (cfg?.allowDm !== true || !['ws','callback'].includes(cfg.mode) || cfg.tenant !== tenantKey ||
          cfg.appId !== appId || cfg.botOpenId === openId) return null;
    }
    return resolveFeishuBossDirectiveActor({ accounts,companyIdentity,explicitBoss,sourceEnv,
      businessDate,historyScope,tenantKey,appId,openId });
  }

  function registerDraftCard(db, { actor, chatId, openMessageId, directive, card, createdAt }) {
    const { tenantKey, appId, openId, personId, salesEpoch } = actor.reverify({ snapshot:true });
    const at = now(), expiresAt = createdAt + lifetime;
    if (!validMessageId(openMessageId) || !validChatId(chatId) || !actor.directivesDraftAllowed ||
        !Number.isSafeInteger(createdAt) || createdAt > at || expiresAt <= at) throw denied();
    const row = db.prepare(`SELECT restriction_snapshot_json FROM directives WHERE id=? AND tenant_key=?
      AND issuer_person_id=? AND issuer_epoch=? AND status='draft' AND confirmed_at IS NULL AND version=?`)
      .get(directive.id,tenantKey,personId,salesEpoch,directive.version);
    if (!row) throw stale('交办草稿已更新，请在网页端核对');
    const fullDnd = !!JSON.parse(row.restriction_snapshot_json)?.fullDnd;
    const hashes = {};
    for (const item of card.body.elements) {
      const value = item.behaviors?.[0]?.value;
      if (!value) continue;
      if (![confirm,cancel].includes(value.action) || value.directiveId !== directive.id ||
          value.expectedVersion !== directive.version || value.expiresAt !== expiresAt) throw denied();
      hashes[value.action] = digest(value.actionToken).toString('hex');
    }
    if (!hashes[cancel] || !!hashes[confirm] === fullDnd || hashes[cancel] === hashes[confirm]) throw denied();
    db.prepare(`INSERT INTO feishu_boss_draft_cards
      (tenant_key,app_id,open_message_id,directive_id,chat_id,issuer_person_id,issuer_epoch,issuer_open_id,
       expected_version,action_token_hash,full_dnd,expires_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(tenantKey,appId,openMessageId,directive.id,chatId,personId,salesEpoch,openId,
        directive.version,JSON.stringify(hashes),Number(fullDnd),expiresAt,createdAt,at);
  }

  // The event store owns BEGIN IMMEDIATE, rollback and the 800 ms busy timeout.
  function handleCardAction(command) {
    const { tenantKey, appId, operatorOpenId, openMessageId, directiveId, expectedVersion,
      action, actionToken, expiresAt, chatId } = command;
    return storage.read(db => {
      if (!db.isTransaction || ![confirm,cancel].includes(action) || typeof actionToken !== 'string') throw denied();
      const actor = resolve(tenantKey,appId,operatorOpenId);
      if (!actor) throw denied();
      const row = db.prepare(`SELECT rowid,* FROM feishu_boss_draft_cards
        WHERE tenant_key=? AND app_id=? AND open_message_id=? AND directive_id=?`)
        .get(tenantKey,appId,openMessageId,directiveId);
      if (!row || row.issuer_open_id !== operatorOpenId || row.issuer_person_id !== actor.personId ||
          row.issuer_epoch !== actor.salesEpoch || row.expected_version !== expectedVersion ||
          row.expires_at !== expiresAt || (chatId !== undefined && row.chat_id !== chatId)) throw denied();
      const confirming = action === confirm;
      const hash = JSON.parse(row.action_token_hash)[row.full_dnd ? cancel : action];
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) ||
          !timingSafeEqual(digest(actionToken),Buffer.from(hash,'hex'))) throw denied();
      if (row.card_status !== 'pending') throw stale('此卡片已处理或失效，请查看最新交办状态');
      if (expiresAt <= now()) throw stale('此卡片已过期，请在网页端查看草稿');
      if (confirming && row.full_dnd) throw new RequestError(409,
        '全面勿扰客户仅支持在网页端二次确认，飞书卡片不可直接下发',{ code:'DIRECTIVE_DND_ACK_REQUIRED' });
      const input = { expectedVersion, idempotencyKey:
        'feishu-card:' + [appId,openMessageId,directiveId,action,'v'+expectedVersion].join(':') };
      const { directive } = confirming ? directiveBus.confirmDraftFromCard(actor,directiveId,input)
        : directiveBus.cancelDraftFromCard(actor,directiveId,input);
      const at = now();
      if (at >= expiresAt || !db.prepare(`UPDATE feishu_boss_draft_cards SET card_status=?,patch_status='pending',
        patch_next_attempt_at=?,updated_at=? WHERE rowid=? AND card_status='pending'`)
        .run(confirming ? 'confirmed' : 'cancelled',at,at,row.rowid).changes) throw stale('此卡片已失效');
      if (!confirming) return { toast:{ type:'info', content:'已取消该交办草稿' } };
      const content = directive.deliveryStatus === 'pending' ? '已确认下发，已落库并进入飞书推卡队列'
        : '已确认下发，' + (statuses[directive.deliveryStatus] ?? statuses.dispatched);
      return { toast:{ type:'success', content } };
    });
  }

  // Read the current delivery and business states independently. A successful PATCH
  // never implies that the sales card was delivered or that anyone accepted it.
  const due = `WITH states AS (
    SELECT c.rowid AS key,c.*,
      CASE WHEN d.id IS NULL THEN 'expired'
        WHEN d.status='cancelled' THEN CASE WHEN d.confirmed_at IS NULL THEN 'cancelled' ELSE 'withdrawn' END
        WHEN d.status='draft' THEN CASE WHEN d.version<>c.expected_version OR c.expires_at<=? THEN 'expired' END
        WHEN d.status IN ('accepted','completed') THEN d.status
        WHEN f.message_id IS NOT NULL THEN 'sent'
        WHEN f.delivery_status='sending' THEN 'pending'
        ELSE coalesce(f.delivery_status,'dispatched') END AS state
    FROM feishu_boss_draft_cards c
    LEFT JOIN directives d ON d.id=c.directive_id AND d.tenant_key=c.tenant_key
      AND d.issuer_person_id=c.issuer_person_id AND d.issuer_epoch=c.issuer_epoch
    LEFT JOIN directive_feishu_cards f ON f.directive_id=d.id AND f.tenant_key=d.tenant_key
      AND f.assignee_person_id=d.assignee_person_id AND f.assignee_epoch=d.assignee_epoch
    WHERE (c.patch_status='pending' AND c.patch_next_attempt_at<=?)
       OR (c.patch_status='patching' AND coalesce(c.patch_lease_until,0)<=?)
       OR (c.patch_status='idle' AND c.card_status='pending')
       OR (c.patch_status='synced' AND c.card_status='confirmed' AND c.synced_state NOT IN ('completed','withdrawn'))
    )
    SELECT * FROM states WHERE state IS NOT NULL AND (patch_status<>'synced' OR state<>synced_state)
    ORDER BY patch_next_attempt_at,key LIMIT 1`;

  function claim() {
    const at = now();
    if (!storage.read(db => db.prepare(due).get(at,at,at))) return;
    return write(db => {
      const job = db.prepare(due).get(at,at,at);
      if (!job) return;
      const attempts = job.patch_status === 'synced' ? 1 : job.patch_attempts + 1;
      if (attempts > 3) {
        db.prepare(`UPDATE feishu_boss_draft_cards SET patch_status='failed',patch_lease_token=NULL,
          patch_lease_until=NULL,last_error='LEASE_EXPIRED',updated_at=? WHERE rowid=?`).run(at,job.key);
        return;
      }
      const token = randomUUID();
      const status = ['cancelled','expired'].includes(job.state) ? job.state : 'confirmed';
      db.prepare(`UPDATE feishu_boss_draft_cards SET card_status=?,patch_status='patching',
        patch_lease_token=?,patch_lease_until=?,patch_attempts=?,updated_at=? WHERE rowid=?`)
        .run(status,token,at+60_000,attempts,at,job.key);
      return { ...job,token,attempts };
    });
  }

  async function tick(stopped = () => false) {
    if (stopped() || !permitted() || storage.read(db => db.isTransaction)) return;
    const job = claim();
    if (!job) return;
    let api, blocked = false, status = 'synced', error = null;
    function preSend() {
      blocked = true;
      const actor = resolve(job.tenant_key,job.app_id,job.issuer_open_id);
      if (stopped() || !actor || actor.personId !== job.issuer_person_id || actor.salesEpoch !== job.issuer_epoch ||
          api?.appId !== job.app_id || !storage.read(db => !db.isTransaction && db.prepare(`SELECT 1
            FROM feishu_boss_draft_cards WHERE rowid=? AND patch_status='patching'
              AND patch_lease_token=? AND patch_lease_until>?`).get(job.key,job.token,now()))) throw denied();
      blocked = false;
    }
    try {
      api = feishu.application();
      preSend();
      await api.patchCardMessage(job.open_message_id,{ card:finalCard(job.state),preSend,signal:AbortSignal.timeout(30000) });
    } catch {
      status = blocked ? 'idle' : job.attempts < 3 ? 'pending' : 'failed';
      error = blocked ? 'AUTH_REVOKED' : 'PATCH_FAILED';
    }
    const at = now();
    const next = status === 'pending' ? at + 15_000 * 2 ** (job.attempts-1) : at;
    write(db => db.prepare(`UPDATE feishu_boss_draft_cards SET patch_status=?,patch_lease_token=NULL,
      patch_lease_until=NULL,patch_next_attempt_at=?,last_error=?,updated_at=?,
      synced_state=CASE WHEN ?='synced' THEN ? ELSE synced_state END
      WHERE rowid=? AND patch_status='patching' AND patch_lease_token=? AND patch_lease_until>?`)
      .run(status,next,error,at,status,job.state,job.key,job.token,at));
  }

  return { registerDraftCard, handleCardAction, tick };
}
