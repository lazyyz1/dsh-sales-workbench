import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';
import { validChatId } from '../../feishu-notify.mjs';
import { redactFollowupText } from '../../sales-grading.mjs';
import { publicDomain, validMessageId } from '../directives/notifications/feishu-card.mjs';
import { containsContact } from '../mobile-api/shared.mjs';
import { resolveFeishuBossDirectiveActor } from './channel-auth.mjs';
import { cleanAnswer } from './output.mjs';
import { feishuBossDirectivesEntryEnabled } from './policy.mjs';
import { label, maskedIdentity } from './tools/sales-roster.mjs';

const confirm = 'boss-directive-confirm', cancel = 'boss-directive-cancel';
const lifetime = 30 * 60_000;
const denied = () => new RequestError(403,'仅限当前有权限的下发人本人操作原卡片',{ code:'FORBIDDEN_SCOPE' });
const stale = message => new RequestError(409,message,{ code:'DIRECTIVE_INVALID_STATE' });
const digest = token => createHash('sha256').update(token).digest();
const plain = content => ({ tag:'plain_text', content });
const paragraph = content => ({ tag:'div', text:plain(content) });
const types = new Map([['customer_followup','客户跟进'],['internal_check','仅限内部核查']]);
const channels = new Map([['wechat','微信文字'],['phone','电话'],['any','不限']]);
const priorities = new Map([['high','高'],['normal','普通']]);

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

function preview(directive, { fullDnd = false, restrictionChanged, valid, webOnly, liveRestriction, identityRedacted } = {}) {
  fullDnd = !!(fullDnd || directive.restrictionSnapshot?.fullDnd || liveRestriction?.fullDnd);
  const { dueAt, actionType, purchaseItemId } = directive;
  const type = types.get(actionType);
  const channel = actionType === 'internal_check' ? (directive.channel == null ? '无（仅限内部核查）' : null)
    : channels.get(directive.channel);
  const priority = priorities.get(directive.priority);
  const due = dueAt == null ? '未指定' : Number.isSafeInteger(dueAt) && dueAt > 0 && Number.isFinite(new Date(dueAt).getTime())
    ? new Date(dueAt).toLocaleString('zh-CN',{ timeZone:'Asia/Shanghai',hour12:false }) : null;
  const title = summary(directive.title,120), instruction = summary(directive.instruction,400);
  const assignee = summary(label(directive.assigneeName),60), customer = summary(label(directive.contextLabel),80);
  const reasons = [];
  if (fullDnd) reasons.push('全面勿扰，仅限内部核查，禁止对外联系。');
  else if (restrictionChanged || valid === false) reasons.push('客户联系限制或办理条件已变化。');
  if (identityRedacted || maskedIdentity(directive.assigneeName) || maskedIdentity(directive.contextLabel))
    reasons.push('执行人或客户姓名已脱敏或无法核实。');
  if (!title || !instruction || title !== directive.title || instruction !== directive.instruction)
    reasons.push('标题或要求已截断、清理或脱敏。');
  if (purchaseItemId != null) reasons.push('关联购买事项的名称须在网页核对。');
  if (!type || !priority || !channel || !due || !assignee || assignee !== directive.assigneeName ||
      (directive.contextId && !customer) || (directive.contextLabel && customer !== directive.contextLabel) ||
      (directive.department && directive.department !== 'sales') ||
      (directive.contextKind && directive.contextKind !== 'sales.customer'))
    reasons.push('部分执行信息无法完整展示。');
  const content = [
    '标题　' + title,
    '执行人　' + (assignee || '姓名未提供'),
    '类型　' + (type || '待核对'),
    '联系渠道　' + (channel || '待核对'),
    '优先级　' + (priority || '待核对'),
    customer && '客户　' + customer,
    purchaseItemId != null && '关联购买事项　' + (summary(purchaseItemId,128) || '请在网页查看'),
    '截止时间（北京时间）　' + (due || '待核对'),
    '要求　' + instruction,
    '草稿尚未下发，卡片操作 30 分钟内有效。',
  ].filter(Boolean).join('\n');
  return { fullDnd, webOnly:!!webOnly || reasons.length > 0, reason:reasons.join(''), content };
}

export function buildBossDraftPreviewCard(directive, options = {}) {
  const { publicOrigin, createdAt = Date.now() } = options;
  const { id:directiveId, version:expectedVersion } = directive;
  const { content, webOnly, reason } = preview(directive,options);
  const expiresAt = createdAt + lifetime;
  const elements = [paragraph(content)];
  // Independent capabilities prevent changing cancel into confirm or vice versa.
  function button(action, text, type) {
    const value = { action, directiveId, expectedVersion, expiresAt, actionToken:randomBytes(32).toString('base64url') };
    elements.push({ tag:'button', type, text:plain(text), behaviors:[{ type:'callback', value }] });
  }
  if (webOnly) {
    elements.push(paragraph(reason + '仅限网页端核对完整内容后确认。'));
    const origin = publicDomain(publicOrigin);
    if (origin) elements.push({ tag:'button', type:'primary', text:plain('前往网页端确认'),
      behaviors:[{ type:'open_url', default_url:origin + '/boss-board' }] });
  } else button(confirm,'确认下发','primary');
  button(cancel,'取消草稿','default');
  return card('交办草稿 · 待本人确认',webOnly ? 'orange' : 'blue',elements);
}

const validToken = token => typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token) &&
  Buffer.from(token,'base64url').toString('base64url') === token;

export function draftCardIntent(directive, card, createdAt, inspection) {
  const { fullDnd, webOnly, content } = preview(directive,inspection);
  const expiresAt = createdAt + lifetime;
  const hashes = {};
  if (card.body.elements[0]?.text?.content !== content ||
      card.header.template !== (webOnly ? 'orange' : 'blue')) throw denied();
  for (const item of card.body.elements) for (const { value } of item.behaviors ?? []) {
    if (!value) continue;
    if (![confirm,cancel].includes(value.action) || hashes[value.action] || !validToken(value.actionToken) ||
        value.directiveId !== directive.id || value.expectedVersion !== directive.version ||
        value.expiresAt !== expiresAt) throw denied();
    hashes[value.action] = digest(value.actionToken).toString('hex');
  }
  if (!hashes[cancel] || !!hashes[confirm] === webOnly || hashes[cancel] === hashes[confirm]) throw denied();
  return { expiresAt, fullDnd:Number(fullDnd), webOnly:Number(webOnly), hashes:JSON.stringify(hashes) };
}

function matchesToken(row, action, token) {
  const hash = JSON.parse(row.action_token_hash ?? '{}')[row.full_dnd || row.web_only ? cancel : action];
  return typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) &&
    timingSafeEqual(digest(token),Buffer.from(hash,'hex'));
}

// Called inside the receipt transaction, including recovery by a verified click.
export function settleDmTask(db, job, at) {
  const ids = [job.tenant_key,job.app_id,job.message_id];
  const key = 'tenant_key=? AND app_id=? AND message_id=?';
  const rows = db.prepare(`SELECT status,reply_message_id,last_error FROM feishu_boss_dm_deliveries
    WHERE ${key} ORDER BY seq`).all(...ids);
  if (!rows.length || rows.some(r => ['sending','pending'].includes(r.status))) return;
  const failure = ['unknown','failed','blocked'].map(status => rows.find(r => r.status === status)).find(Boolean);
  const first = rows.find(r => r.status === 'sent');
  db.prepare(`UPDATE feishu_boss_dm_tasks SET status=?,reply_message_id=?,last_error=?,updated_at=?,
    lease_token=NULL,lease_until=NULL,question_text=NULL,card_json=NULL
    WHERE ${key} AND status IN ('replying','unknown')`)
    .run(failure?.status ?? 'sent',first?.reply_message_id ?? null,failure?.last_error ?? job.notice ?? null,at,...ids);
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

  function bind(db, actor, chatId, openMessageId, directiveId, version, createdAt, intent) {
    db.prepare(`INSERT INTO feishu_boss_draft_cards
      (tenant_key,app_id,open_message_id,directive_id,chat_id,issuer_person_id,issuer_epoch,issuer_open_id,
       expected_version,action_token_hash,full_dnd,web_only,expires_at,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(actor.tenantKey,actor.appId,openMessageId,directiveId,chatId,actor.personId,actor.salesEpoch,actor.openId,
        version,intent.hashes,intent.fullDnd,intent.webOnly,intent.expiresAt,createdAt,now());
  }

  function registerDraftCard(db, { actor, chatId, openMessageId, directive, card, createdAt, inspection, webOnly }) {
    const at = now();
    if (!validMessageId(openMessageId) || !validChatId(chatId) || !actor.directivesDraftAllowed ||
        !Number.isSafeInteger(createdAt) || createdAt > at || createdAt + lifetime <= at) throw denied();
    const live = directiveBus.inspectDraftForBoss(actor,directive.id);
    if (live.directive.version !== directive.version) throw stale('交办草稿已更新，请在网页端核对');
    const intent = draftCardIntent(live.directive,card,createdAt,{
      identityRedacted:live.identityRedacted || inspection?.identityRedacted,
      fullDnd:live.fullDnd || inspection?.fullDnd,
      restrictionChanged:live.restrictionChanged || inspection?.restrictionChanged, webOnly });
    bind(db,actor,chatId,openMessageId,directive.id,directive.version,createdAt,intent);
  }

  function recoverBinding(db, actor, command) {
    const { tenantKey, appId, openMessageId, directiveId, expectedVersion, expiresAt, chatId, action, actionToken } = command;
    const at = now();
    if (!validChatId(chatId) || !validMessageId(openMessageId) || expiresAt <= at ||
        db.prepare(`SELECT 1 FROM feishu_boss_draft_cards WHERE tenant_key=? AND app_id=? AND open_message_id=?`)
          .get(tenantKey,appId,openMessageId)) throw denied();
    const matches = db.prepare(`SELECT d.rowid,d.* FROM feishu_boss_dm_deliveries d
      JOIN feishu_boss_dm_tasks t USING (tenant_key,app_id,message_id)
      WHERE d.tenant_key=? AND d.app_id=? AND d.directive_id=? AND d.expected_version=? AND d.expires_at=?
        AND d.kind='draft' AND d.status='unknown' AND d.reply_message_id IS NULL
        AND t.person_id=? AND t.sales_epoch=? AND t.open_id=? AND t.chat_id=? AND t.status='unknown'`)
      .all(tenantKey,appId,directiveId,expectedVersion,expiresAt,actor.personId,actor.salesEpoch,actor.openId,chatId)
      .filter(row => matchesToken(row,action,actionToken));
    if (matches.length !== 1) throw denied();
    const [row] = matches;
    if (!db.prepare(`UPDATE feishu_boss_dm_deliveries SET status='sent',reply_message_id=?,last_error=NULL,
      updated_at=? WHERE rowid=? AND status='unknown' AND reply_message_id IS NULL`).run(openMessageId,at,row.rowid).changes)
      throw denied();
    bind(db,actor,chatId,openMessageId,directiveId,expectedVersion,row.created_at,{
      hashes:row.action_token_hash, fullDnd:row.full_dnd, webOnly:row.web_only, expiresAt });
    settleDmTask(db,row,at);
  }

  // The event store owns BEGIN IMMEDIATE, rollback and the 800 ms busy timeout.
  function handleCardAction(command) {
    const { tenantKey, appId, operatorOpenId, openMessageId, directiveId, expectedVersion,
      action, actionToken, expiresAt, chatId } = command;
    return storage.read(db => {
      if (!db.isTransaction || ![confirm,cancel].includes(action) || !validToken(actionToken)) throw denied();
      const actor = resolve(tenantKey,appId,operatorOpenId);
      if (!actor) throw denied();
      const find = db.prepare(`SELECT rowid,* FROM feishu_boss_draft_cards
        WHERE tenant_key=? AND app_id=? AND open_message_id=? AND directive_id=?`);
      const key = [tenantKey,appId,openMessageId,directiveId];
      let row = find.get(...key);
      if (!row) {
        recoverBinding(db,actor,command);
        row = find.get(...key);
      }
      if (!row || row.issuer_open_id !== operatorOpenId || row.issuer_person_id !== actor.personId ||
          row.issuer_epoch !== actor.salesEpoch || row.expected_version !== expectedVersion ||
          row.expires_at !== expiresAt || (chatId !== undefined && row.chat_id !== chatId) ||
          !matchesToken(row,action,actionToken)) throw denied();
      const confirming = action === confirm;
      if (row.card_status !== 'pending') throw stale('此卡片已处理或失效，请查看最新交办状态');
      if (expiresAt <= now()) throw stale('此卡片已过期，请在网页端查看草稿');
      if (confirming && row.full_dnd) throw new RequestError(409,
        '全面勿扰客户仅支持在网页端二次确认，飞书卡片不可直接下发',{ code:'DIRECTIVE_DND_ACK_REQUIRED' });
      if (confirming && row.web_only) throw stale('该交办草稿须在网页端核对完整内容后确认');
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
    WHERE ((c.patch_status='pending' OR (c.patch_status='paused' AND ?)) AND c.patch_next_attempt_at<=?)
       OR (c.patch_status='patching' AND coalesce(c.patch_lease_until,0)<=?)
       OR (c.patch_status='idle' AND c.card_status='pending')
       OR (c.patch_status='synced' AND c.card_status='confirmed' AND c.synced_state NOT IN ('completed','withdrawn'))
    )
    SELECT * FROM states WHERE state IS NOT NULL AND (patch_status<>'synced' OR state<>synced_state)
    ORDER BY patch_next_attempt_at,key LIMIT 1`;

  function claim(running) {
    const at = now();
    const args = [at,Number(running),at,at];
    if (!storage.read(db => db.prepare(due).get(...args))) return;
    return write(db => {
      const job = db.prepare(due).get(...args);
      if (!job) return;
      const attempts = job.patch_status === 'synced' ? 1 : job.patch_attempts + 1;
      if (attempts > 3) {
        db.prepare(`UPDATE feishu_boss_draft_cards SET patch_status='failed',patch_lease_token=NULL,
          patch_lease_until=NULL,last_error='PATCH_FAILED',updated_at=? WHERE rowid=?`).run(at,job.key);
        return;
      }
      const status = ['cancelled','expired'].includes(job.state) ? job.state : 'confirmed';
      if (!running) {
        db.prepare(`UPDATE feishu_boss_draft_cards SET card_status=?,patch_status='paused',
          patch_lease_token=NULL,patch_lease_until=NULL,patch_attempts=?,last_error='DELIVERY_PAUSED',updated_at=?
          WHERE rowid=?`).run(status,attempts-1,at,job.key);
        return;
      }
      const token = randomUUID();
      db.prepare(`UPDATE feishu_boss_draft_cards SET card_status=?,patch_status='patching',
        patch_lease_token=?,patch_lease_until=?,patch_attempts=?,updated_at=? WHERE rowid=?`)
        .run(status,token,at+60_000,attempts,at,job.key);
      return { ...job,token,attempts };
    });
  }

  async function tick(stopped = () => false) {
    if (storage.readOnly || storage.read(db => db.isTransaction)) return;
    function paused() {
      if (stopped() || !permitted()) return true;
      if (!readBotConfig) return false;
      const cfg = readBotConfig();
      return cfg?.allowDm !== true || !['ws','callback'].includes(cfg.mode);
    }
    const job = claim(!paused());
    if (!job) return;
    let api, status = 'synced', error = null;
    function checkPause() {
      if (paused()) {
        status = 'paused';
        throw denied();
      }
    }
    function preSend() {
      checkPause();
      status = 'revoked';
      const actor = resolve(job.tenant_key,job.app_id,job.issuer_open_id);
      if (!actor || actor.personId !== job.issuer_person_id || actor.salesEpoch !== job.issuer_epoch ||
          api?.appId !== job.app_id || !storage.read(db => !db.isTransaction && db.prepare(`SELECT 1
            FROM feishu_boss_draft_cards WHERE rowid=? AND patch_status='patching'
              AND patch_lease_token=? AND patch_lease_until>?`).get(job.key,job.token,now()))) throw denied();
      status = 'synced';
    }
    try {
      checkPause();
      api = feishu.application();
      preSend();
      await api.patchCardMessage(job.open_message_id,{ card:finalCard(job.state),preSend,signal:AbortSignal.timeout(30000) });
    } catch (cause) {
      if (cause?.code === 'SANDBOX_BLOCKED') status = 'paused';
      if (status === 'synced') status = job.attempts < 3 ? 'pending' : 'failed';
      error = status === 'paused' ? 'DELIVERY_PAUSED' : status === 'revoked' ? 'AUTH_REVOKED' : 'PATCH_FAILED';
    }
    const at = now();
    const next = status === 'pending' ? at + 15_000 * 2 ** (job.attempts-1) : at;
    write(db => db.prepare(`UPDATE feishu_boss_draft_cards SET patch_status=?,patch_lease_token=NULL,
      patch_lease_until=NULL,patch_next_attempt_at=?,last_error=?,updated_at=?,patch_attempts=?,
      synced_state=CASE WHEN ?='synced' THEN ? ELSE synced_state END
      WHERE rowid=? AND patch_status='patching' AND patch_lease_token=? AND patch_lease_until>?`)
      .run(status,next,error,at,job.attempts-Number(status === 'paused'),status,job.state,job.key,job.token,at));
  }

  return { registerDraftCard, handleCardAction, tick };
}
