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
  feishuTransport, storage, dossierConfig, localWeCom, dossiers, autoGradeEnabled, gradeSuggestions,
  callFeishu, getLead, readMessages, env = process.env, firstResponseColumns, sandbox, unifiedAnalysis, intakeOverrides,
  business, dateFor = businessDate, atDate, dailyExtras, dailyTarget, masterTarget, wecomTarget, targets, attachmentTenant }) {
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
      : replyKnowledgeFor(env).map(source => source.token);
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
    dossierFor: dossiers.view, dossierJob: localWeCom.dossierJob, projectionPending: localWeCom.projectionPending,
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
    dateFor, firstResponseColumns, preflight, extrasFor: dailyExtras, attachmentTenant,
    fieldMapping: business?.feishu.dailyFields, atDate,
    aliasesFor: id => storage.readOnly ? [] : storage.read(db => db.prepare(
      'SELECT legacy_id FROM people_aliases WHERE person_id = ? ORDER BY legacy_id').all(id).map(row => row.legacy_id)),
  });
  return { masterConfigured, dailyConfigured, customerMaster, intakeMaster, dailyUpload, checkFeishu };
}

export function createDailyGroupNotice({ storage, dailyAllowed = () => true, readSyncConfig, sendFeishuGroupText, groupTarget = (_, fallback) => fallback,
  routeChat = (_, fallback) => fallback, now = Date.now, logger = console }) {
  const ledger = storage.doc('daily-group-notices');
  const running = new Map();
  const count = value => Number.isFinite(value) ? value : 0;
  const versionKey = (id, date, version) => JSON.stringify([id, date, version]);
  const groupFor = id => routeChat(id, groupTarget('daily', readSyncConfig().notify?.feishu?.dailyChatId));

  async function deliver(key, job) {
    if (running.has(key)) return running.get(key);
    job = ledger.get(key) || job; // 扫描期间，手动上传可能已完成同一条播报。
    if (job.status === 'superseded') return;
    if (job.status === 'sent') return { ok: true };
    if (job.status === 'failed' || job.retryAt > now()) return { ok: false, error: job.error || '群播报待补发' };
    // 飞书消息 UUID 的去重窗口为一小时。结果不明确时保留五分钟余量。
    if (groupFor(job.personId) !== job.chatId || job.uncertainSince != null && now() - job.uncertainSince >= 55 * 60000) {
      const error = '播报群已变化或发送回执待核对，请核对群消息';
      ledger.set(key, { ...job, status: 'failed', error });
      return { ok: false, error };
    }
    const work = Promise.resolve().then(async () => {
      const attempt = { ...job, attempts: job.attempts + 1, uncertainSince: job.uncertainSince ?? now() };
      ledger.set(key, attempt); // 进程中断后沿用原消息 UUID。
      try {
        await sendFeishuGroupText({ chatId: job.chatId, text: job.text, idempotencyKey: job.idempotencyKey });
      } catch (error) {
        const message = error?.message || '飞书群播报失败';
        ledger.set(key, { ...attempt, error: message, retryAt: now() + Math.min(30, 2 ** Math.min(5, job.attempts)) * 60000,
          uncertainSince: error?.definitelyNotSent ? job.uncertainSince : attempt.uncertainSince });
        if (!job.attempts) logger.warn?.('[sales-inbox] 日报已上传，群播报待补发', job.personId, job.date, message);
        return { ok: false, error: message };
      }
      storage.transaction(() => {
        ledger.set(job.idempotencyKey, { version: job.version });
        ledger.set(key, { status: 'sent', version: job.version });
      });
      return { ok: true };
    }).finally(() => running.delete(key));
    running.set(key, work);
    return work;
  }

  async function notify(person, date, receipt) {
    if (receipt.mode === 'withdrawn' || !dailyAllowed(person.id, date)) return;
    const chatId = groupFor(person.id);
    if (!validChatId(chatId)) return;
    const key = versionKey(person.id, date, receipt.version);
    const existing = ledger.get(key);
    if (existing) return deliver(key, existing);
    const idempotencyKey = 'daily-upload-' + createHash('sha256')
      .update([chatId, person.id, date, receipt.version].join('|')).digest('hex').slice(0, 32);
    if (ledger.get(idempotencyKey)) {
      ledger.set(key, { status: 'sent', version: receipt.version });
      return { ok: true };
    }
    const fields = receipt.confirmedFields;
    const average = fields.平均几分钟回复;
    const text = [
      date + ' · ' + person.name + '的日报已上传',
      '新加好友 ' + count(fields.新加好友) + ' 人，跟进客户 ' + count(fields.跟进客户) + ' 人。',
      '有效沟通 ' + count(fields.有效沟通) + ' 人，约了时间 ' + count(fields.约了时间) + ' 人，完成诊断 ' + count(fields.完成诊断) + ' 人。',
      '成交 ' + count(fields.成交单数) + ' 单，成交金额 ¥' + count(fields.成交金额) + '，已收 ¥' + count(fields.收款金额) + '。',
      '已回复新客户 ' + count(fields.已回复新客户) + ' 人，平均回复 ' + (Number.isFinite(average) ? average + ' 分钟' : '暂无数据') +
        '，超时没回 ' + count(fields.超时没回) + ' 人。',
      '飞书人员日报表 ' + receipt.target,
    ].join('\n');
    return deliver(key, { status: 'pending', attempts: 0, date, personId: person.id, target: receipt.target, version: receipt.version, chatId, idempotencyKey, text });
  }
  notify.retry = async (stopped, latestReceipt) => {
    for (const [key, job] of ledger.entries()) {
      if (stopped()) break;
      if (job.status !== 'pending' || job.retryAt > now() || !dailyAllowed(job.personId, job.date)) continue;
      const current = latestReceipt(job.personId, job.date);
      if (current?.version !== job.version || current.mode === 'withdrawn' || current.target !== job.target) {
        ledger.set(key, { status: 'superseded', version: job.version });
        continue;
      }
      await deliver(key, job);
    }
  };
  notify.status = (id, date, version) => ledger.get(versionKey(id, date, version))?.status;
  return notify;
}

export function createDailyService({ load, updateLead, storage, peopleFor, includeDailyLead, chatWorkspace, projectCustomer, readRecordings,
  gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews, customerMaster, dailyUpload, dossiers,
  localWeCom, leadBusy, readSyncConfig, uploadConfigured, firstResponse, ai, logger = console, now = Date.now,
  portraitAcceptance = false, readProfile, collectionFor, dateFor = businessDate, uploadTargetVersion, deals, notifyDaily, dailyAllowed, gradeOf }) {
  const logBook = storage.doc('daily-scheduler-log');
  return createSalesDaily({
    gradeOf,
    deals,
    now,
    loadLeads: load, updateLead, transaction: storage.transaction, peopleFor, includeLead: includeDailyLead,
    readMessages: chatWorkspace.readMessages, readRecordings, firstResponse,
    projectCustomer,
    gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews,
    funnelLedger: createFunnelLedger({ storage, dateFor, ErrorType: DailyError }),
    customerMaster, dailyUpload, dossiers, queueDossier: portraitAcceptance ? undefined : localWeCom.queueDossier,
    leadBusy,
    readDailyConfig: () => readSyncConfig().daily, commitReviewChanges: localWeCom.commitCustomerAnalysis,
    readProfile, collectionFor, dateFor, uploadTargetVersion,
    uploadConfigured, ai, notifyDaily, dailyAllowed,
    corrections: storage.doc('daily-report-corrections'),
    reportDailyInfo(today, id, date, reason) {
      const key = JSON.stringify([date, reason]);
      const fresh = storage.readOnly || storage.transaction(() => {
        const day = logBook.get(id);
        const keys = day?.date === today ? day.keys : [];
        if (keys.includes(key)) return false;
        logBook.set(id, { date: today, keys: [...keys, key] });
        return true;
      });
      if (fresh) (logger.info || logger.log)?.call(logger, '[sales-inbox] 日报调度', id, date, reason);
    },
    reportUploadError: (error, id, date) => logger.error('[sales-inbox] 日报自动上传待重试', id, date, error.code || error.message,
      ...(error.diagnostic ? [JSON.stringify(error.diagnostic)] : [])),
  });
}
