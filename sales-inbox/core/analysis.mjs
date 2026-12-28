import { reply } from './http.mjs';
import { join } from 'node:path';
import { createCustomerAnalysis, createCustomerAnalysisQueue } from '../customer-analysis.mjs';
import { createCustomerDossiers } from '../customer-dossier.mjs';
import { createGradeSuggestions } from '../sales-grading.mjs';
import { createCommunicationReviews } from '../communication-review.mjs';
import { createAppointmentReviews } from '../appointment-review.mjs';
import { createDiagnosisReviews } from '../diagnosis-review.mjs';
import { businessDate } from '../sales-daily.mjs';
import { isWeComCustomerId } from '../wecom-leads.mjs';
import { storeLead } from '../store/index.mjs';
import { mergeSuggestion, suggestionFromAnalysis } from '../modules/crm-v2/suggestion.mjs';

export function createAnalysisProjections({ folder, customerFacts, readMessages, readRecordings, hasModel, unifiedAnalysis, readContext, ai, fieldVersion, generateDossier,
  portraitAcceptance = false, enablePurchases = false, dateFor = businessDate }) {
  const dossiers = createCustomerDossiers({
    file: join(folder, 'customer-dossiers.json'),
    readMessages, customerFacts, hasModel, fieldVersion, generate: generateDossier, previewOnly: portraitAcceptance,
  });
  const gradeSuggestions = createGradeSuggestions({
    file: join(folder, 'sales-grade-suggestions.json'), unifiedAnalysis,
    readMessages,
    readContext, enablePurchases,
  });
  const communicationReviews = createCommunicationReviews({
    file: join(folder, 'communication-reviews.json'), unifiedAnalysis, ai, dateFor,
    readMessages, readRecordings,
  });
  const appointmentReviews = createAppointmentReviews({
    file: join(folder, 'appointment-reviews.json'), unifiedAnalysis, ai, dateFor,
    readMessages, readRecordings,
  });
  const diagnosisReviews = createDiagnosisReviews({
    file: join(folder, 'diagnosis-reviews.json'), unifiedAnalysis, ai, dateFor,
    readMessages, readRecordings,
  });
  return { dossiers, gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews };
}

export function createAnalysisServices({ folder, storage, logger = console, readMessages, readRecordings, chatWorkspace, getLead, dossierQueue, reconcileAutoStage,
  fieldVersion, hasModel, profileModel, generateCustomerAnalysis,
  dossiers, originalCustomers, customerMaster, ai, now = Date.now, portraitAcceptance = false, enablePurchases = false,
  readProfile, quality, chatGrading, dateFor = businessDate, autoPublish = () => true }) {
  const customerAnalysis = createCustomerAnalysis({
    folder, now, readMessages, readRecordings, readContext: (lead, persist) => chatWorkspace.readAnalysisContext(lead, persist),
    refreshLead: id => getLead(id),
    commitFiles: dossierQueue.commitCustomerAnalysis, dateFor, fieldVersion, readProfile, quality, chatGrading,
    onPortraitCommitted(analysis) {
      if (analysis.kind !== 'portrait' || !analysis.unified) return;
      // 合并分析在采纳评级之后才写入预约事实，提交后按最终事实再核对一次。
      reconcileAutoStage?.(analysis.leadId, { triggerGrade:false });
      try {
        storeLead(storage, analysis.leadId, lead => {
          // 其他进程可能已提交新画像或换了负责人；只处理当前客户的最新画像。
          if (!lead?.crmV2 || ['won', 'lost'].includes(lead.crmV2.terminalType) || customerAnalysis.latest(lead)?.id !== analysis.id) return;
          const { at, signature } = analysis;
          const outcome = analysis.portrait.card?.outcome;
          if (outcome?.state === 'won') return;
          const suggestion = suggestionFromAnalysis({ outcome, at, signature, analysisId: analysis.id,
            lastIncomingAt: chatWorkspace.customerFacts(lead).lastIncomingAt });
          const crmV2 = mergeSuggestion(lead.crmV2, suggestion, { at, signature });
          if (crmV2) return { ...lead, crmV2 };
        });
      } catch (error) {
        logger.warn('[sales-inbox] 画像已保存，crmV2 建议写入失败', analysis.leadId, error.message);
      }
    },
    hasModel, model: profileModel, generate: generateCustomerAnalysis, autoGrade: !portraitAcceptance,
    autoAdopt: () => !portraitAcceptance && (!readProfile || readProfile().automation.autoAdoptInternal),
    ai, dossiers, organizeHistory: !portraitAcceptance, enablePurchases,
  });
  const tick = createCustomerAnalysisQueue({
    dossierQueue, loadLead: getLead, analysis: customerAnalysis, hasModel,
    onAnalyzed(id) {
      if (chatGrading?.records?.get(id)?.gradeQueued) reconcileAutoStage?.(id);
    },
    retainEvidence: dossiers.retainEvidence,
    uploadCustomer: id => autoPublish() && originalCustomers() && isWeComCustomerId(id) ? customerMaster.upload(id) : undefined,
    coverage: dossiers.coverage, customerFacts: dossiers.customerFacts,
  });
  return { customerAnalysis, tick };
}

export function analyzeLeads({ body, leads, readMessages, hasModel, customerAnalysis, payload, load, withLeadRefresh }) {
  return withLeadRefresh(async () => {
    const selected = leads.filter(lead => (!body.id || lead.id === body.id) && readMessages(lead).length);
    const report = { total: selected.length, done: 0, skipped: 0, failed: 0, errors: [] };
    if (!hasModel()) return reply(200, { ...payload(load()), ai: { ok: false, message: '没有找到 DEEPSEEK_API_KEY' } });
    for (const lead of selected) {
      const previous = customerAnalysis.latest(lead);
      try {
        const result = await customerAnalysis.analyze(lead);
        report[result.id === previous?.id ? 'skipped' : 'done']++;
      } catch (error) {
        report.failed++;
        report.errors.push(error.message);
      }
    }
    return reply(200, { ...payload(load()), ai: { ok: true, ...report } });
  });
}
