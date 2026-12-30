import { otherDailyAccountId } from '../daily-accounts.mjs';
import { dailyInputs, dailyWindow, effectiveCommunications } from '../daily-metrics.mjs';
import { createDailyChanges } from '../daily-changes.mjs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { validChatId } from '../feishu-notify.mjs';
import { createCustomerMaster } from '../customer-master.mjs';
import { isRetired } from '../retired-tables.mjs';
import { createDailyUpload } from '../daily-upload.mjs';
import { businessDate, createSalesDaily, DailyError } from '../sales-daily.mjs';
import { createFunnelLedger } from '../business-facts.mjs';
import { replyKnowledgeFor } from '../feishu-reply-knowledge.mjs';
import { createAppBaseCaller } from '../feishu-app-base.mjs';

export function createReportServices({ gradeView, folder, originalCustomers, wecomReportTable, feishuConfig,
  feishuTransport, storage, dossierConfig, dossierQueue, dossiers, autoGradeEnabled, gradeSuggestions,
  callFeishu, getLead, readMessages, env = process.env, sandbox, unifiedAnalysis, intakeOverrides,
  business, dateFor = businessDate, atDate, logger, dailyTarget, masterTarget, wecomTarget, targets, attachmentTenant }) {
  const preflight = (destination, key, fields) => sandbox?.check('feishu', false, '写表格',
    { destination, key, fields });
  const masterTable = originalCustomers ? wecomReportTable : env.DSH_SALES_FEISHU_MASTER_TABLE || '';
  const masterBase = masterTarget?.base || feishuConfig.base;
  const retired = (base, table) => targets ? targets.retired(base, table).status === 'retired' : isRetired(table);
  const masterConfigured = Boolean(masterTable && masterBase);
  const explicit = targets && !targets.legacyEnabled();
  const dailyConfigured = Boolean(dailyTarget.table && dailyTarget.base && !retired(dailyTarget.base, dailyTarget.table));
  function checkFeishu() {
    if (storage.readOnly) return feishuTransport.status();
    const wiki = (!explicit && business?.knowledge.wikiUrl) || env.DSH_SALES_FEISHU_WIKI_URL || 'https://open.feishu.cn/wiki/';
    const tokens = !explicit && business
      ? [...business.products.flatMap(row => [row.knowledgeNode, row.principlesNode]), env.DSH_SALES_FEISHU_INDUSTRY_NODE]
      : replyKnowledgeFor(env, explicit ? targets.knowledge()?.slots : undefined).map(source => source.token);
    const docs = [...new Set(tokens.filter(Boolean))];
    const tableTargets = [explicit && targets.aiTable(), wecomTarget || { base: feishuConfig.base, table: wecomReportTable },
      masterTarget || { base: masterBase, table: masterTable }, dailyTarget]
      .filter(row => row?.base && row.table && !retired(row.base, row.table));
    if (explicit && !tableTargets.length && !env.DSH_SALES_FEISHU_WIKI_SPACE && !docs.length) return { ...feishuTransport.status(), status: 'unconfigured' };
    return feishuTransport.check({
      tableTargets,
      wikiSpace: env.DSH_SALES_FEISHU_WIKI_SPACE,
      docUrls: docs.map(token => wiki + token),
    });
  }
  const masterOptions = {
    file: join(folder, originalCustomers ? 'customer-dossier-sync.json' : 'customer-master-sync.json'), table: masterTable,
    url: masterTarget?.url || new URL('?table=' + masterTable, feishuConfig.url).href,
    configured: masterConfigured, retired: table => retired(masterBase, table),
    original: originalCustomers, originalRows: originalCustomers ? dossierConfig.rows : {},
    dialogueColumns: Array.isArray(dossierConfig?.dialogueColumns) ? dossierConfig.dialogueColumns : [],
    fieldMapping: business?.feishu.masterFields,
    dossierFor: dossiers.publicationView ?? dossiers.view, dossierJob: dossierQueue.dossierJob, projectionPending: dossierQueue.projectionPending,
    autoGradeBasis: autoGradeEnabled, preflight,
    gradeView, loadAutomaticGrade: gradeSuggestions.automatic,
    loadPurchaseRating: gradeSuggestions.rating,
    callFeishu: (action, args, table) => callFeishu(action, args, table, masterBase), dateFor, loadLead: id => getLead(id),
    // 先用导入时记下的企微显示名；老客户没有时，按负责人绑定的企微成员查升级时补录的显示名
    weComName(lead) {
      if (lead.wecom?.memberName) return lead.wecom.memberName;
      if (storage.readOnly) return null;
      const corpId = lead.wecom?.corpId;
      const memberId = lead.wecom?.memberId;
      const account = storage.read(db => memberId && corpId
        ? db.prepare("SELECT name, user_id FROM employee_wecom_accounts WHERE corp_id=? AND user_id=? ORDER BY (status='active') DESC,id DESC LIMIT 1")
          .get(corpId, memberId)
        : db.prepare("SELECT name, user_id FROM employee_wecom_accounts WHERE employee_id=? AND status='active' AND is_primary=1")
          .get(lead.wecomOwnerId ?? lead.owner?.id ?? ''));
      const recorded = (memberId || account?.user_id) && storage.doc('wecom-member-names').get(memberId || account.user_id);
      return typeof recorded === 'string' && recorded ? recorded : account?.name || null;
    },
    readMessages,
    loadSuggestion(lead) { return gradeSuggestions?.inspect(lead).suggestion; },
    loadPortrait(lead) {
      const service = unifiedAnalysis?.();
      if (service) {
        const current = service.latest(lead);
        return current ? { ...current, stale: current.signature !== service.signature(lead) } : null;
      }
      const stored = storage.readFile('chat-workspace.json', {});
      return Object.values(stored.analyses || {}).filter(item => item.leadId === lead.id && item.kind === 'portrait' && !item.shadow)
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    },
  };
  const customerMaster = createCustomerMaster(masterOptions);
  const intakeMaster = intakeOverrides ? createCustomerMaster({ ...masterOptions, ...intakeOverrides }) : customerMaster;
  const dailyUpload = createDailyUpload({
    file: join(folder, 'personnel-feishu-sync.json'), table: dailyTarget.table, url: dailyTarget.url,
    callFeishu: explicit ? (action, args, table) => callFeishu(action, args, table, dailyTarget.base) : env.DSH_SALES_FEISHU_DAILY_BASE
      ? createAppBaseCaller({ app: () => feishuTransport.application(), base: () => dailyTarget.base }) : callFeishu,
    dateFor, preflight, viewOptions: { logger, registry: storage.doc?.('daily-views-' + dailyTarget.base + '-' + dailyTarget.table) }, attachmentTenant,
    fieldMapping: business?.feishu.dailyFields, atDate,
    aliasesFor: id => storage.readOnly ? [] : storage.read(db => db.prepare(
      'SELECT legacy_id FROM people_aliases WHERE person_id = ? ORDER BY legacy_id').all(id).map(row => row.legacy_id)),
  });
  return { masterConfigured, dailyConfigured, customerMaster, intakeMaster, dailyUpload, checkFeishu };
}

export function dailyGroupCard(date, { rows, totals, window }, target) {
  const [, month, day] = date.split('-').map(Number);
  const plain = content => ({ tag: 'plain_text', content });
  const money = value => '¥' + Number(value || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  const columns = [['name', '销售'], ['communicationConfirmed', '有效沟通'], ['wechatAdded', '新加好友'],
    ['phoneCalls', '打电话'], ['sales', '成交'], ['amount', '金额']];
  const active = [], idle = [];
  for (const row of [...rows].sort((a,b) => b.communicationConfirmed - a.communicationConfirmed || a.name.localeCompare(b.name, 'zh-CN'))) {
    if ([row.wechatAdded, row.communicationConfirmed, row.phoneCalls, row.sales, row.saleAmount, row.paymentAmount].some(Boolean)) {
      active.push(Object.fromEntries(columns.map(([key]) => [key, key === 'amount' ? money(row.saleAmount) : String(row[key])])));
    } else idle.push(row.name);
  }
  return { config: { wide_screen_mode: true }, header: { template: 'purple', title: plain('销售日报 · ' + month + '月' + day + '日'),
    subtitle: plain(window.label + ' · ' + rows.filter(row => row.id !== otherDailyAccountId).length + ' 个号') },
    elements: [
      { tag: 'div', text: plain('团队合计\n新加好友 ' + totals.wechatAdded + ' · 有效沟通 ' + totals.communicationConfirmed +
        ' · 打电话 ' + totals.phoneCalls + ' · 成交 ' + totals.sales + ' 单\n成交金额 ' + money(totals.saleAmount) + ' / 收款 ' + money(totals.paymentAmount) +
        (totals.saPipeline==null?'':'\n跟进中 S/A '+totals.saPipeline+' 位，其中老师 '+totals.saTeachers+' 位')) },
      ...(active.length ? [{ tag: 'table', page_size: 10, columns: columns.map(([name, display_name]) =>
        ({ name, display_name, data_type: 'text', width: 'auto' })), rows: active }] : []),
      ...(idle.length ? [{ tag: 'note', elements: [plain('今日无数据：' + idle.join('、'))] }] : []),
      { tag: 'action', actions: [{ tag: 'button', type: 'primary', text: plain('打开人员日报表'), url: target }] },
      { tag: 'note', elements: [plain('有效沟通按上传或保存日统计，新增聊天截图、跟进记录、录音或核实的通话转录，同一客户每天计一次。打电话只按录音和核实的通话转录去重计次。成交按确认时间计。')] },
    ] };
}

export function createDailyGroupNotice({ storage, paused = () => false, readSyncConfig, sendCard, groupTarget = (_, fallback) => fallback,
  now = Date.now, logger = console }) {
  const ledger = storage.doc('daily-team-notices');
  const pending = storage.doc('daily-team-notices-pending');
  const running = new Map();
  const group = () => groupTarget('daily', readSyncConfig().notify?.feishu?.dailyChatId);
  async function deliver(key, job) {
    if (paused() || job.status !== 'pending' || job.retryAt > now()) return;
    if (running.has(key)) return running.get(key);
    if (group() !== job.chatId || job.uncertainSince != null && now() - job.uncertainSince >= 55 * 60000) {
      storage.transaction(() => { ledger.set(key, { ...job, status: 'needs-review' }); pending.delete(key); });
      logger.warn?.('[sales-inbox] 日报群或发送回执待人工核对', job.date);
      return;
    }
    const work = Promise.resolve().then(async () => {
      const attempt = { ...job, attempts: job.attempts + 1, uncertainSince: job.uncertainSince ?? now() };
      ledger.set(key, attempt);
      try {
        await sendCard({ chatId: job.chatId, card: job.card, idempotencyKey: key });
      } catch (error) {
        ledger.set(key, { ...attempt, retryAt: now() + Math.min(30, 2 ** Math.min(job.attempts, 5)) * 60000,
          uncertainSince: error.definitelyNotSent ? job.uncertainSince : attempt.uncertainSince });
        logger.warn?.('[sales-inbox] 日报卡片待重试', job.date, error.message);
        return;
      }
      storage.transaction(() => { ledger.set(key, { status: 'sent', date: job.date }); pending.delete(key); });
    }).finally(() => running.delete(key));
    running.set(key, work);
    await work;
  }
  async function notify(date, preview, target) {
    if (paused()) return;
    const chatId = group();
    if (!validChatId(chatId) || !target) {
      logger.warn?.('[sales-inbox] 日报表已处理，请核对日报群和表格地址', date);
      return false;
    }
    const key = createHash('sha256').update(JSON.stringify([date, chatId])).digest('hex').slice(0, 48);
    const job = storage.transaction(() => {
      const existing = ledger.get(key);
      if (existing) return existing;
      const next = { status: 'pending', date, chatId, attempts: 0, card: dailyGroupCard(date, preview, target) };
      ledger.set(key, next);
      pending.set(key, date);
      return next;
    });
    await deliver(key, job);
    return true;
  }
  notify.retry = async (stopped, allowed = () => true) => {
    if (paused() || stopped()) return;
    for (const [key] of pending.entries()) {
      if (stopped() || paused()) break;
      const job = ledger.get(key);
      if (job?.status !== 'pending') continue;
      if (allowed(job.date)) await deliver(key, job);
      else storage.transaction(() => { ledger.set(key, { ...job, status: 'table-only' }); pending.delete(key); });
    }
  };
  return notify;
}

export function createDailyService({ paused, tenantForDaily, load, updateLead, storage, peopleFor, dailyPeople, includeDailyLead, projectCustomer, readRecordings,
  gradeSuggestions, communicationReviews, appointmentReviews, reconcileAutoStage, diagnosisReviews, customerMaster, dailyUpload, dossiers,
  dossierQueue, leadBusy, readSyncConfig, uploadConfigured, ai, logger = console, now = Date.now,
  portraitAcceptance = false, readProfile, dateFor = businessDate, uploadTargetVersion, deals, notifyDaily, gradeOf, gradeView }) {
  const runState = storage.doc('daily-team-runs');
  if (!storage.readOnly && paused?.() && !runState.get('paused')) {
    storage.transaction(() => { runState.set('paused', true); runState.delete('armed-day'); });
  } else if (!storage.readOnly && !paused?.() && runState.get('paused')) {
    const at = now(), today = dateFor(at);
    const window = dailyWindow(today, readProfile?.());
    const through = at >= window.end ? today : dateFor(window.start);
    storage.transaction(() => { runState.set('table-only-through', through); runState.delete('paused'); });
  }
  return createSalesDaily({
    storage, gradeOf, gradeView, tenantForDaily,
    deals,
    now,
    loadLeads: load, updateLead, transaction: storage.transaction, peopleFor, dailyPeople, includeLead: includeDailyLead,
    readRecordings,
    projectCustomer,
    gradeSuggestions, communicationReviews, appointmentReviews, reconcileAutoStage, diagnosisReviews,
    funnelLedger: createFunnelLedger({ storage, dateFor, ErrorType: DailyError }),
    customerMaster, dailyUpload, dossiers, queueDossier: portraitAcceptance ? undefined : dossierQueue.queueDossier,
    leadBusy,
    readDailyConfig: () => readSyncConfig().daily,
    readProfile, dateFor, uploadTargetVersion,
    uploadConfigured, ai, notifyDaily,
    paused, runState, changes: createDailyChanges(storage),
    // Even after a fact is withdrawn a locked remote receipt may still contain it.
    mixedReceipts: date => {
      const tenant = tenantForDaily?.();
      if (!tenant || storage.readOnly && !storage.sqlite) return new Set();
      return storage.read(db => new Set(db.prepare(`SELECT DISTINCT body->>'$.accountId' AS id FROM documents
        WHERE namespace='daily-acquisition-receipts' AND key->>0=? AND body->>'$.date'=? AND body->>'$.mixedOperators'=1`)
        .all(tenant, date).map(row => row.id)));
    },
    recordAcquisitionReceipt: entry => {
      const tenant = tenantForDaily?.();
      if (!tenant || storage.readOnly) return;
      const id = JSON.stringify([tenant, entry.date, entry.accountId, entry.recordId, entry.recordedAt]);
      storage.doc('daily-acquisition-receipts').set(id, entry);
    },
    readInputs: (start, end, rosterStart) => storage.readOnly && !storage.sqlite ? {} :
      storage.read(db => dailyInputs(db, tenantForDaily?.(), start, end, rosterStart)),
    sourceTimes: () => storage.readOnly && !storage.sqlite ? [] : storage.read(db => {
      const tenant = tenantForDaily?.() || '';
      const times = [];
      // 补传先发现有业务的日期，历史客户可能当天只有速记。录音由补传入口单独枚举。
      const directory = dailyPeople?.();
      for (const lead of load()) {
        if ((includeDailyLead && !includeDailyLead(lead)) || (lead.tenantKey && lead.tenantKey !== tenant) ||
            (directory?.includes && !directory.includes(lead))) continue;
        times.push(...effectiveCommunications(lead));
        for (const relation of lead.wecom?.relations ?? []) times.push({ at: relation.enteredAt });
      }
      if (db.prepare("SELECT 1 FROM pragma_table_info('evidence_messages') WHERE name='observed_at'").get())
        times.push(...db.prepare("SELECT DISTINCT observed_at AS at FROM evidence_messages WHERE tenant_key=? AND source='screenshot_vlm' AND revoked_at IS NULL").all(tenant));
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='transcript_materials'").get())
        times.push(...db.prepare('SELECT DISTINCT created_at AS at FROM transcript_materials WHERE tenant=?').all(tenant));
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='confirmed_screenshot_batches'").get())
        times.push(...db.prepare('SELECT DISTINCT committed_at AS at FROM confirmed_screenshot_batches WHERE tenant_id=?').all(tenant));
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='intake_event_facts'").get())
        times.push(...db.prepare("SELECT DISTINCT occurred_at AS at FROM intake_event_facts WHERE tenant_key=? AND state_changed=1 AND event_type IN ('added','re_added')").all(tenant));
      return times.map(row => row.at);
    }),
    reportUploadError: (error, id, date) => logger.error('[sales-inbox] 日报自动上传待重试', id, date, error.code || error.message,
      ...(error.diagnostic ? [JSON.stringify(error.diagnostic)] : [])),
  });
}
