import { join } from 'node:path';
import { createCustomerMaster } from '../customer-master.mjs';
import { createDailyUpload } from '../daily-upload.mjs';
import { businessDate, createSalesDaily } from '../sales-daily.mjs';
import { replyKnowledgeFor } from '../feishu-reply-knowledge.mjs';

export function createReportServices({ folder, originalCustomers, wecomReportTable, feishuConfig, feishuReportTables,
  feishuTransport, storage, dossierConfig, localWeCom, dossiers, autoGradeEnabled, gradeSuggestions,
  callFeishu, getLead, readMessages, env = process.env, firstResponseColumns, sandbox }) {
  const preflight = (destination, key, fields) => sandbox?.check('feishu', false, '写表格',
    { destination, key, fields });
  const masterTable = originalCustomers ? wecomReportTable : env.DSH_SALES_FEISHU_MASTER_TABLE || '';
  const masterConfigured = Boolean(masterTable && feishuConfig.base);
  function checkFeishu() {
    if (storage.readOnly) return feishuTransport.status();
    const wiki = env.DSH_SALES_FEISHU_WIKI_URL || 'https://open.feishu.cn/wiki/';
    return feishuTransport.check({
      baseToken: feishuConfig.base,
      tables: [wecomReportTable, masterTable, feishuReportTables.daily.id],
      wikiSpace: env.DSH_SALES_FEISHU_WIKI_SPACE,
      docUrls: replyKnowledgeFor(env).filter(source => source.token).map(source => wiki + source.token),
    });
  }
  const customerMaster = createCustomerMaster({
    file: join(folder, originalCustomers ? 'customer-dossier-sync.json' : 'customer-master-sync.json'), table: masterTable,
    url: new URL('?table=' + masterTable, feishuConfig.url).href,
    configured: masterConfigured,
    original: originalCustomers, originalRows: originalCustomers ? dossierConfig.rows : {},
    dialogueColumns: Array.isArray(dossierConfig?.dialogueColumns) ? dossierConfig.dialogueColumns : [],
    dossierFor: dossiers.view, dossierJob: localWeCom.dossierJob,
    autoGradeBasis: autoGradeEnabled, preflight,
    loadAutomaticGrade: gradeSuggestions.automatic,
    callFeishu, dateFor: businessDate, loadLead: id => getLead(id),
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
      const stored = storage.readFile('chat-workspace.json', {});
      return Object.values(stored.analyses || {}).filter(item => item.leadId === lead.id && item.kind === 'portrait' && !item.shadow)
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
    },
  });
  const dailyUpload = createDailyUpload({
    file: join(folder, 'personnel-feishu-sync.json'), table: feishuReportTables.daily.id,
    url: feishuReportTables.daily.url, callFeishu, dateFor: businessDate, firstResponseColumns, preflight,
    aliasesFor: id => storage.readOnly ? [] : storage.read(db => db.prepare(
      'SELECT legacy_id FROM people_aliases WHERE person_id = ? ORDER BY legacy_id').all(id).map(row => row.legacy_id)),
  });
  return { masterConfigured, customerMaster, dailyUpload, checkFeishu };
}

export function createDailyService({ load, updateLead, storage, peopleFor, includeDailyLead, chatWorkspace, projectCustomer,
  gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews, customerMaster, dailyUpload, dossiers,
  localWeCom, leadBusy, readSyncConfig, feishuReportTables, feishuConfig, firstResponse, ai, logger = console, now = Date.now }) {
  return createSalesDaily({
    now,
    loadLeads: load, updateLead, transaction: storage.transaction, peopleFor, includeLead: includeDailyLead,
    readMessages: chatWorkspace.readMessages, firstResponse,
    projectCustomer,
    gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews,
    customerMaster, dailyUpload, dossiers, queueDossier: localWeCom.queueDossier,
    leadBusy,
    readDailyConfig: () => readSyncConfig().daily, commitReviewChanges: localWeCom.commitCustomerAnalysis,
    uploadConfigured: () => Boolean(feishuReportTables.daily.id && feishuConfig.base), ai,
    reportUploadError: (error, id, date) => logger.error('[sales-inbox] 日报自动上传待重试', id, date, error.code || error.message),
  });
}
