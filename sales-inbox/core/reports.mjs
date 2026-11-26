import { join } from 'node:path';
import { createCustomerMaster } from '../customer-master.mjs';
import { createDailyUpload } from '../daily-upload.mjs';
import { businessDate, createSalesDaily, DailyError } from '../sales-daily.mjs';
import { createFunnelLedger } from '../business-facts.mjs';
import { replyKnowledgeFor } from '../feishu-reply-knowledge.mjs';

export function createReportServices({ folder, originalCustomers, wecomReportTable, feishuConfig, feishuReportTables,
  feishuTransport, storage, dossierConfig, localWeCom, dossiers, autoGradeEnabled, gradeSuggestions,
  callFeishu, getLead, readMessages, env = process.env, firstResponseColumns, sandbox, unifiedAnalysis, intakeOverrides,
  business, dateFor = businessDate, atDate }) {
  const preflight = (destination, key, fields) => sandbox?.check('feishu', false, '写表格',
    { destination, key, fields });
  const masterTable = originalCustomers ? wecomReportTable : env.DSH_SALES_FEISHU_MASTER_TABLE || '';
  const masterConfigured = Boolean(masterTable && feishuConfig.base);
  function checkFeishu() {
    if (storage.readOnly) return feishuTransport.status();
    const wiki = business?.knowledge.wikiUrl || env.DSH_SALES_FEISHU_WIKI_URL || 'https://open.feishu.cn/wiki/';
    const docs = business ? [...new Set(business.products.flatMap(row => [row.knowledgeNode, row.principlesNode]).filter(Boolean))]
      : replyKnowledgeFor(env).map(source => source.token).filter(Boolean);
    return feishuTransport.check({
      baseToken: feishuConfig.base,
      tables: [wecomReportTable, masterTable, feishuReportTables.daily.id],
      wikiSpace: env.DSH_SALES_FEISHU_WIKI_SPACE,
      docUrls: docs.map(token => wiki + token),
    });
  }
  const masterOptions = {
    file: join(folder, originalCustomers ? 'customer-dossier-sync.json' : 'customer-master-sync.json'), table: masterTable,
    url: new URL('?table=' + masterTable, feishuConfig.url).href,
    configured: masterConfigured,
    original: originalCustomers, originalRows: originalCustomers ? dossierConfig.rows : {},
    dialogueColumns: Array.isArray(dossierConfig?.dialogueColumns) ? dossierConfig.dialogueColumns : [],
    fieldMapping: business?.feishu.masterFields,
    dossierFor: dossiers.view, dossierJob: localWeCom.dossierJob, projectionPending: localWeCom.projectionPending,
    autoGradeBasis: autoGradeEnabled, preflight,
    loadAutomaticGrade: gradeSuggestions.automatic,
    loadPurchaseRating: gradeSuggestions.rating,
    callFeishu, dateFor, loadLead: id => getLead(id),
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
    file: join(folder, 'personnel-feishu-sync.json'), table: feishuReportTables.daily.id,
    url: feishuReportTables.daily.url, callFeishu, dateFor, firstResponseColumns, preflight,
    fieldMapping: business?.feishu.dailyFields, atDate,
    aliasesFor: id => storage.readOnly ? [] : storage.read(db => db.prepare(
      'SELECT legacy_id FROM people_aliases WHERE person_id = ? ORDER BY legacy_id').all(id).map(row => row.legacy_id)),
  });
  return { masterConfigured, customerMaster, intakeMaster, dailyUpload, checkFeishu };
}

export function createDailyService({ load, updateLead, storage, peopleFor, includeDailyLead, chatWorkspace, projectCustomer, readRecordings,
  gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews, customerMaster, dailyUpload, dossiers,
  localWeCom, leadBusy, readSyncConfig, feishuReportTables, feishuConfig, firstResponse, ai, logger = console, now = Date.now,
  portraitAcceptance = false, readProfile, collectionFor, dateFor = businessDate, uploadTargetVersion }) {
  return createSalesDaily({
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
    uploadConfigured: () => Boolean(feishuReportTables.daily.id && feishuConfig.base), ai,
    reportUploadError: (error, id, date) => logger.error('[sales-inbox] 日报自动上传待重试', id, date, error.code || error.message),
  });
}
