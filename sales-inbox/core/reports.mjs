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

export function createReportServices({ folder, originalCustomers, wecomReportTable, feishuConfig,
  feishuTransport, storage, dossierConfig, localWeCom, dossiers, autoGradeEnabled, gradeSuggestions,
  callFeishu, getLead, readMessages, env = process.env, firstResponseColumns, sandbox, unifiedAnalysis, intakeOverrides,
  business, dateFor = businessDate, atDate, dailyExtras, dailyTarget, masterTarget, wecomTarget, targets }) {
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
    const docs = !explicit && business ? [...new Set(business.products.flatMap(row => [row.knowledgeNode, row.principlesNode]).filter(Boolean))]
      : replyKnowledgeFor(env).map(source => source.token).filter(Boolean);
    const tableTargets = [wecomTarget || { base: feishuConfig.base, table: wecomReportTable },
      masterTarget || { base: masterBase, table: masterTable }, dailyTarget]
      .filter(row => row.base && row.table && !retired(row.base, row.table));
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
    loadAutomaticGrade: gradeSuggestions.automatic,
    loadPurchaseRating: gradeSuggestions.rating,
    callFeishu: (action, args, table) => callFeishu(action, args, table, masterBase), dateFor, loadLead: id => getLead(id),
    // 先用导入时记下的企微显示名；老客户没有时，按负责人绑定的企微成员查升级时补录的显示名
    weComName(lead) {
      if (lead.wecom?.memberName) return lead.wecom.memberName;
      if (storage.readOnly) return null;
      const memberId = lead.wecom?.memberId ||
        storage.read(db => db.prepare('SELECT wecom_user_id FROM people WHERE id = ?').get(lead.owner?.id)?.wecom_user_id);
      const name = memberId && storage.doc('wecom-member-names').get(memberId);
      return typeof name === 'string' && name ? name : null;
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
    dateFor, firstResponseColumns, preflight, extrasFor: dailyExtras,
    fieldMapping: business?.feishu.dailyFields, atDate,
    aliasesFor: id => storage.readOnly ? [] : storage.read(db => db.prepare(
      'SELECT legacy_id FROM people_aliases WHERE person_id = ? ORDER BY legacy_id').all(id).map(row => row.legacy_id)),
  });
  return { masterConfigured, dailyConfigured, customerMaster, intakeMaster, dailyUpload, checkFeishu };
}

export function createDailyGroupNotice({ storage, readSyncConfig, sendFeishuGroupText, groupTarget = (_, fallback) => fallback,
  routeChat = (_, fallback) => fallback, logger = console }) {
  const running = new Map();
  const count = value => Number.isFinite(value) ? value : 0;
  return async (person, date, receipt) => {
    try {
      if (receipt.mode === 'withdrawn') return;
      // 销售属于 B 端或 C 端时发到该业务线的群，否则发默认日报群
      const chatId = routeChat(person.id, groupTarget('daily', readSyncConfig().notify?.feishu?.dailyChatId));
      if (typeof chatId !== 'string' || !validChatId(chatId)) return;
      const idempotencyKey = 'daily-upload-' + createHash('sha256')
        .update([chatId, person.id, date, receipt.version].join('|')).digest('hex').slice(0, 32);
      const sent = storage.doc('daily-group-notices');
      if (sent.get(idempotencyKey)) return { ok: true };
      if (running.has(idempotencyKey)) return await running.get(idempotencyKey);
      const work = Promise.resolve().then(async () => {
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
        await sendFeishuGroupText({ chatId, text, idempotencyKey });
        sent.set(idempotencyKey, { version: receipt.version });
        return { ok: true };
      }).finally(() => running.delete(idempotencyKey));
      running.set(idempotencyKey, work);
      return await work;
    } catch (error) {
      const message = error?.message || '飞书群播报失败';
      logger.warn?.('[sales-inbox] 日报已上传，飞书群播报失败', person.id, date, message);
      return { ok: false, error: message };
    }
  };
}

export function createDailyService({ load, updateLead, storage, peopleFor, includeDailyLead, chatWorkspace, projectCustomer, readRecordings,
  gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews, customerMaster, dailyUpload, dossiers,
  localWeCom, leadBusy, readSyncConfig, uploadConfigured, firstResponse, ai, logger = console, now = Date.now,
  portraitAcceptance = false, readProfile, collectionFor, dateFor = businessDate, uploadTargetVersion, deals, notifyDaily, gradeOf }) {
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
    uploadConfigured, ai, notifyDaily,
    reportUploadError: (error, id, date) => logger.error('[sales-inbox] 日报自动上传待重试', id, date, error.code || error.message,
      ...(error.diagnostic ? [JSON.stringify(error.diagnostic)] : [])),
  });
}
