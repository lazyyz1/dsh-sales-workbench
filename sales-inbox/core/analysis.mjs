import { reply } from './http.mjs';
import { join } from 'node:path';
import { createCustomerAnalysis, createCustomerAnalysisQueue } from '../customer-analysis.mjs';
import { createCustomerDossiers } from '../customer-dossier.mjs';
import { createGradeSuggestions } from '../sales-grading.mjs';
import { createCommunicationReviews } from '../communication-review.mjs';
import { createAppointmentReviews } from '../appointment-review.mjs';
import { createDiagnosisReviews } from '../diagnosis-review.mjs';
import { businessDate } from '../sales-daily.mjs';

export function createAnalysisProjections({ folder, readMessages, hasModel, unifiedAnalysis, readContext }) {
  const dossiers = createCustomerDossiers({
    file: join(folder, 'customer-dossiers.json'),
    readMessages, hasModel,
  });
  const gradeSuggestions = createGradeSuggestions({
    file: join(folder, 'sales-grade-suggestions.json'), unifiedAnalysis,
    readMessages,
    readContext,
  });
  const communicationReviews = createCommunicationReviews({
    file: join(folder, 'communication-reviews.json'), unifiedAnalysis, dateFor: businessDate,
    readMessages,
  });
  const appointmentReviews = createAppointmentReviews({
    file: join(folder, 'appointment-reviews.json'), unifiedAnalysis, dateFor: businessDate,
    readMessages,
  });
  const diagnosisReviews = createDiagnosisReviews({
    file: join(folder, 'diagnosis-reviews.json'), unifiedAnalysis, dateFor: businessDate,
    readMessages,
  });
  return { dossiers, gradeSuggestions, communicationReviews, appointmentReviews, diagnosisReviews };
}

export function createAnalysisServices({ folder, readMessages, chatWorkspace, getLead, localWeCom,
  fieldVersion, hasModel, profileModel, generateCustomerAnalysis, autoGradeEnabled, dailySettings, readSyncConfig,
  dossiers, originalCustomers, customerMaster, now = Date.now }) {
  const customerAnalysis = createCustomerAnalysis({
    folder, now, readMessages, readContext: chatWorkspace.readAnalysisContext,
    refreshLead: id => getLead(id),
    commitFiles: localWeCom.commitCustomerAnalysis, dateFor: businessDate, fieldVersion,
    hasModel, model: profileModel, generate: generateCustomerAnalysis, autoGrade: autoGradeEnabled,
    autoAdopt: () => dailySettings(readSyncConfig().daily).autoAdopt,
  });
  const tick = createCustomerAnalysisQueue({
    localWeCom, loadLead: getLead, analysis: customerAnalysis, hasModel,
    retainEvidence: dossiers.retainEvidence, uploadCustomer: originalCustomers ? customerMaster.upload : undefined,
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
