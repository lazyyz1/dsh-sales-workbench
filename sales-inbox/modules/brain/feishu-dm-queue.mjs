import { randomUUID } from 'node:crypto';
import { validChatId } from '../../feishu-notify.mjs';
import { replyUuid } from '../../store/feishu-bot-events.mjs';
import { definitelyRejected, validMessageId } from '../directives/notifications/feishu-card.mjs';
import { readSnapshot } from '../mobile-api/shared.mjs';
import { resolveFeishuBossDmActor } from './channel-auth.mjs';
import { buildBossDraftPreviewCard } from './feishu-draft-cards.mjs';
import { feishuBossBrainEntryEnabled } from './policy.mjs';
import { cleanAnswer } from './output.mjs';

const key = 'tenant_key=? AND app_id=? AND message_id=?';
const leased = `${key} AND lease_token=? AND lease_until>? AND reply_message_id IS NULL`;
const leaseArgs = (job, at) => [job.tenant_key,job.app_id,job.message_id,job.lease_token,at];
const clear = 'question_text=NULL,card_json=NULL,lease_token=NULL,lease_until=NULL';
const unavailable = '本轮没有取得可核实的数据，暂时无法回答。请稍后再试。';
const notices = new Map([
  ['BOSS_BRAIN_BUSY','上一条提问还在处理中，请稍后再试。'],
  ['BOSS_BRAIN_RATE_LIMITED','今日 AI 调用次数已达上限，请下个业务日再试。'],
  ['BOSS_BRAIN_PAUSED','老板大脑已暂停，暂时无法查询。'],
]);

// Only aggregate fields from verifiedOutput. Never serialize the original tool
// payload, customer IDs, receipts, drilldowns or model-supplied card markup.
function figures({ toolId, data:d, title, status }) {
  if (!d || !['ok','partial'].includes(status)) return '';
  const lines = [];
  function counts(source, labels) {
    for (const [field,label] of Object.entries(labels)) {
      const value = source?.[field];
      if (Number.isSafeInteger(value) && value >= 0) lines.push(label+' '+value);
    }
  }
  switch (toolId) {
    case 'sales.summary.v1':
      counts(d.flow,{ newCustomers:'新增客户', effectiveComm:'有效沟通', phoneCalls:'电话', dealsConfirmed:'成交', paymentCount:'回款笔数' });
      counts(d.currentStock,{ held:'当前持有', saPipeline:'当前 S/A 客户', saOverdue:'S/A 逾期' });
      counts(d.customerPool,{ total:'客户总量', activePool:'在池客户' });
      break;
    case 'sales.cohort.v1':
      counts(d.companyCohort,{ total:'同批新客', followed:'有依据', timePending:'时间待核', attemptOnly:'仅尝试',
        noEvidence:'暂无依据', actionable:'可核对' });
      break;
    case 'sales.focusCustomers.v1':
      counts(d,{ totalPipeline:'S/A 客户' });
      counts(d.byGrade,{ S:'S 级', A:'A 级' });
      counts(d.signals,{ overduePipelineCount:'已逾期', screenshotSuggested7d:'近七天截图提示' });
      break;
    case 'sales.workItems.v1':
      counts(d.materialPending,{ pendingScreenshots:'待核截图', highRiskScreenshots:'高风险截图',
        recognizingScreenshots:'识别中截图', multiSpeakerAudioReviews:'多人录音待核', mdPrimarySpeakerReviews:'转录主讲人待核' });
      counts(d.scheduledPlans,{ overduePlans:'逾期计划', dueTodayPlans:'今日到期计划' });
      counts(d.cohortReview,{ actionableCount:'同批待核' });
      counts(d.ownershipAndIntake,{ takeoverHeld:'待接手', unclaimedHeld:'待认领', conflictHeld:'归属冲突', pendingAcquisitions:'待处理进线' });
      counts(d.complianceAndRisk,{ redlineOpen:'未处理红线', riskyWecomAccounts:'风险工作号' });
      break;
    case 'sales.roster.v1': counts(d,{ total:'匹配在职销售' }); break;
    case 'sales.customers.search.v1': counts(d,{ totalMatched:'匹配客户' }); break;
    case 'directives.status.v1': counts(d.counts,{ total:'交办总数', completed:'已完成', overdue:'逾期' }); break;
  }
  if (!lines.length) return '';
  const date = d.companyCohort?.date || (d.from && d.to ? d.from+' 至 '+d.to : '');
  return [title,date,lines.join(' · '),status === 'partial' && '数据覆盖不全，缺项未计为零。'].filter(Boolean).join('\n');
}

function replyCard(result, code, draftAllowed = false) {
  const facts = result?.cards?.map(figures).filter(Boolean) ?? [];
  const answer = cleanAnswer(result?.answer || '');
  const summary = !facts.length ? notices.get(code) ?? unavailable :
    result.degraded ? 'AI 总结暂时不可用，以下为本轮核实的数据。' :
      draftAllowed && /[\p{N}零〇一二三四五六七八九十百千万亿两]/u.test(answer) ? '本轮已核实的数据如下。' : answer;
  const text = [summary,...facts].filter(Boolean).join('\n\n');
  return { schema:'2.0', config:{ enable_forward:false },
    header:{ template:'blue', title:{ tag:'plain_text', content:'老板大脑 · 只读查询' } },
    body:{ elements:[{ tag:'div', text:{ tag:'plain_text', content:[...text].slice(0,4000).join('') } }] } };
}

export function createFeishuBossDmQueue({ storage, accounts, companyIdentity, explicitBoss, sourceEnv = {},
  businessDate, historyScope, brainStore, orchestrator, feishu, readBotConfig, sandbox,
  directiveBus = null, draftCards = null, publicOrigin = () => null,
  enabled = () => false, now = Date.now, logger = console }) {
  const write = (work, options) => storage.transaction(() => storage.read(work),options);
  const permitted = () => !storage.readOnly && feishuBossBrainEntryEnabled(sourceEnv) && enabled() === true &&
    sourceEnv.DSH_SALES_SANDBOX_LOCAL !== '1' && sourceEnv.DSH_SALES_SANDBOX !== '1' &&
    sandbox?.settings?.()?.enabled === false;
  const resolve = (tenantKey,appId,openId) => resolveFeishuBossDmActor({
    accounts,companyIdentity,explicitBoss,sourceEnv,businessDate,historyScope,tenantKey,appId,openId,
  });

  function handleIncoming({ cfg, header, sender, message, text, createdAt }) {
    if (!permitted() || cfg?.allowDm !== true || !['ws','callback'].includes(cfg.mode) || message?.chat_type !== 'p2p' ||
        message.message_type !== 'text' || sender?.sender_type !== 'user' ||
        header?.event_type !== 'im.message.receive_v1' || header.app_id !== cfg.appId || header.tenant_key !== cfg.tenant ||
        (sender.tenant_key !== undefined && sender.tenant_key !== cfg.tenant) ||
        !validMessageId(message.message_id) || !validChatId(message.chat_id) ||
        !header.event_id || typeof text !== 'string' || !text.trim() || !text.isWellFormed() || text.length > 512 ||
        !Number.isSafeInteger(createdAt) || createdAt <= cfg.enabledAt) return false;
    const openId = sender.sender_id?.open_id;
    if (openId === cfg.botOpenId) return false;
    const actor = resolve(cfg.tenant,cfg.appId,openId);
    if (!actor) return false;
    const ids = [cfg.tenant,cfg.appId,message.message_id];
    return write(db => {
      const at = now();
      if (createdAt > at || createdAt + 300000 <= at || businessDate(createdAt) !== actor.businessDate) return true;
      actor.reverify({ snapshot:true });
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='feishu_bot_events'").get() &&
          db.prepare(`SELECT 1 FROM feishu_bot_events WHERE ${key}`).get(...ids)) return true;
      db.prepare(`INSERT INTO feishu_boss_dm_tasks
        (tenant_key,app_id,message_id,event_id,chat_id,open_id,person_id,sales_epoch,auth_version,switch_hash,
         question_text,status,reply_uuid,next_attempt_at,created_at,expires_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending',?,?,?,?,?) ON CONFLICT DO NOTHING`)
        .run(...ids,header.event_id,message.chat_id,openId,actor.personId,actor.salesEpoch,actor.authVersion,
          actor.switchHash,text,replyUuid(...ids,'boss-dm'),at,createdAt,createdAt+300000,at);
      return true;
    },{ busyTimeoutMs:500 });
  }

  function claim() {
    const at = now();
    const due = `(status='pending' AND next_attempt_at<=?) OR
      (status IN ('running','replying') AND (lease_until IS NULL OR lease_until<=?))`;
    if (!storage.read(db => db.prepare(`SELECT 1 FROM feishu_boss_dm_tasks WHERE ${due} LIMIT 1`).get(at,at))) return;
    return write(db => {
      // Only inference is replayable. A lost POST acknowledgement is never a retry ticket.
      db.prepare(`UPDATE feishu_boss_dm_tasks SET status='unknown',${clear},last_error='LEASE_EXPIRED',updated_at=?
        WHERE status='replying' AND (lease_until IS NULL OR lease_until<=?)`).run(at,at);
      db.prepare(`UPDATE feishu_boss_dm_tasks SET status='pending',lease_token=NULL,lease_until=NULL,
        next_attempt_at=?,updated_at=? WHERE status='running' AND (lease_until IS NULL OR lease_until<=?)`).run(at,at,at);
      db.prepare(`UPDATE feishu_boss_dm_tasks SET status='blocked',${clear},last_error='EXPIRED',updated_at=?
        WHERE status='pending' AND (expires_at<=? OR attempts>=3)`).run(at,at);
      return db.prepare(`UPDATE feishu_boss_dm_tasks SET status='running',lease_token=?,lease_until=?,
        attempts=attempts+1,updated_at=? WHERE rowid=(SELECT rowid FROM feishu_boss_dm_tasks
        WHERE status='pending' AND next_attempt_at<=? ORDER BY created_at,rowid LIMIT 1) RETURNING *`)
        .get(randomUUID(),at+60000,at,at);
    });
  }

  function finish(job, phase, status, error = null, messageId = null) {
    const at = now();
    write(db => db.prepare(`UPDATE feishu_boss_dm_tasks SET status=?,${clear},last_error=?,reply_message_id=?,updated_at=?
      WHERE status=? AND ${leased}`).run(status,error,messageId,at,phase,...leaseArgs(job,at)));
  }

  function current(job, phase, stopped) {
    if (stopped() || !permitted() || storage.read(db => db.isTransaction)) return null;
    const cfg = readBotConfig();
    if (cfg?.allowDm !== true || !['ws','callback'].includes(cfg.mode) || cfg.appId !== job.app_id || cfg.tenant !== job.tenant_key ||
        job.created_at <= cfg.enabledAt || job.open_id === cfg.botOpenId) return null;
    return readSnapshot(storage, () => storage.read(db => {
      const actor = resolve(job.tenant_key,job.app_id,job.open_id);
      if (!actor || actor.personId !== job.person_id || actor.salesEpoch !== job.sales_epoch ||
          actor.authVersion !== job.auth_version || actor.switchHash !== job.switch_hash ||
          actor.businessDate !== businessDate(job.created_at)) return null;
      const at = now();
      const live = db.prepare(`SELECT 1 FROM feishu_boss_dm_tasks WHERE ${leased} AND status=? AND expires_at>?
        AND person_id=? AND sales_epoch=? AND open_id=? AND chat_id=? AND reply_uuid=?`)
        .get(...leaseArgs(job,at),phase,at,job.person_id,job.sales_epoch,job.open_id,job.chat_id,job.reply_uuid);
      return live ? actor : null;
    }));
  }

  async function processJob(job, stopped) {
    let phase = 'running', blocked = false;
    try {
      const actor = current(job,phase,stopped);
      if (!actor) return finish(job,phase,'blocked','AUTH_REVOKED');
      const conversationId = brainStore.findChannelConversation(actor,job.chat_id);
      let result, code;
      try {
        result = await orchestrator(actor, { message:job.question_text, conversationId, chatId:job.chat_id,
          idempotencyKey:`feishu-dm:${job.app_id}:${job.message_id}` }, { signal:AbortSignal.timeout(40000) });
      } catch (error) {
        if ([401,403,404].includes(error.status)) return finish(job,phase,'blocked','AUTH_REVOKED');
        code = notices.has(error.code) ? error.code : 'BOSS_BRAIN_UNAVAILABLE';
      }
      const drafts = draftCards && actor.directivesDraftAllowed ? result?.draftDirectives?.slice(0,2) ?? [] : [];
      // Roster/customer lookups are prerequisites for drafting. Keep genuine aggregate queries
      // in a separate read-only reply so later PATCHes cannot erase their figures.
      const aggregate = drafts.length && result.cards?.some(item =>
        !['sales.roster.v1','sales.customers.search.v1'].includes(item.toolId) && figures(item));
      const summary = !drafts.length ? replyCard(result,code,actor.directivesDraftAllowed) :
        aggregate ? replyCard({ ...result, answer:'本轮已核实的数据如下。' }) : null;
      const saved = write(db => {
        actor.reverify({ snapshot:true });
        const at = now();
        return db.prepare(`UPDATE feishu_boss_dm_tasks SET status='replying',lease_until=?,
          conversation_id=?,request_id=?,question_text=NULL,card_json=?,updated_at=? WHERE status='running' AND ${leased}`)
          .run(at+60000,result?.conversationId ?? conversationId,result?.requestId ?? null,summary && JSON.stringify(summary),
            at,...leaseArgs(job,at)).changes;
      });
      if (!saved) return;
      phase = 'replying';
      const api = feishu.application();
      function checkCurrent(directive) {
        blocked = true;
        const live = current(job,phase,stopped);
        if (!live || !api || api.appId !== job.app_id ||
            (feishu.appId && feishu.appId() !== job.app_id) || (feishu.tenantKey && feishu.tenantKey() !== job.tenant_key))
          throw new Error('DM_BLOCKED');
        if (directive && directiveBus) {
          const [draft] = directiveBus.listForBoss(live,{ id:directive.id,status:'draft' }).items;
          if (!draft || draft.version !== directive.version || draft.confirmedAt !== null) throw new Error('DRAFT_CHANGED');
        }
        blocked = false;
      }
      let firstId;
      for (const directive of summary ? [...drafts,null] : drafts) {
        const createdAt = now();
        const card = directive ? buildBossDraftPreviewCard(directive,{ createdAt,publicOrigin:publicOrigin() }) : summary;
        const uuid = firstId ? replyUuid(job.tenant_key,job.app_id,job.message_id,directive?.id ?? 'boss-dm-summary')
          : job.reply_uuid;
        const preSend = () => checkCurrent(directive);
        preSend();
        const id = await api.replyCardMessage(job.message_id,{ card,inGroup:false,uuid,preSend,signal:AbortSignal.timeout(30000) });
        if (!validMessageId(id)) return finish(job,phase,'unknown','INVALID_RECEIPT');
        firstId ??= id;
        if (directive) write(db => {
          if (!db.prepare(`SELECT 1 FROM feishu_boss_dm_tasks WHERE status='replying' AND ${leased}`)
            .get(...leaseArgs(job,now()))) throw new Error('DM_LEASE_LOST');
          draftCards.registerDraftCard(db,{ actor,chatId:job.chat_id,openMessageId:id,directive,card,createdAt });
        });
      }
      finish(job,phase,'sent',code,firstId);
    } catch (error) {
      if (phase === 'running' || blocked || error?.code === 'SANDBOX_BLOCKED')
        return finish(job,phase,'blocked','CONTEXT_INVALID');
      // Invalid receipts also surface as a local 502. Only trust explicit rejections.
      if (error?.definitelyNotSent && definitelyRejected(error)) return finish(job,phase,'failed','DELIVERY_REJECTED');
      logger.warn?.('[sales-inbox] 飞书私聊回复未确认，停止自动重发');
      finish(job,phase,'unknown','DELIVERY_UNKNOWN');
    }
  }

  async function tick(stopped = () => false) {
    if (stopped() || storage.readOnly || storage.read(db => db.isTransaction)) return;
    const job = claim();
    if (job) await processJob(job,stopped);
  }
  return { handleIncoming, tick };
}
