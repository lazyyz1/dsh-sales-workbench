import { dateInTimezone } from '../../../business-clock.mjs';
import { contactPolicy } from '../../../customer-ai-context.mjs';
import { contactType } from '../../../customer-fact-materials.mjs';
import { isMasterCustomer } from '../../../customer-keys.mjs';
import { boardScreenshotStats } from '../../../daily-metrics.mjs';
import { followupPool } from '../../../followup-pool.mjs';
import { planPermission } from '../../../plan-contact.mjs';
import { activeStages, sabcGradeView } from '../../crm-v2/legacy-mapping.mjs';
import { actionBucket, isPipelineProspect, screenshotUploadStatus } from '../../crm-v2/view.mjs';
import { uploadedCustomerIds } from '../../mobile-api/followup-plan-board.mjs';

const materialTables = ['evidence_messages', 'phone_recordings', 'transcript_materials', 'speaker_reviews'];

function textOnly(lead, rating, day) {
  const policy = contactPolicy(lead.contactRestriction);
  const formal = contactType(lead.contactRestriction);
  if (policy.stopped || formal === 'stop') return false;
  // A denied call alone is insufficient. The active purchase must still allow text today.
  if (planPermission(lead, rating, { kind: 'message', channel: 'wecom_text', day }).code) return false;
  return policy.calls || formal === 'textOnly' ||
    Boolean(planPermission(lead, rating, { kind: 'call', channel: 'phone', day }).code);
}

function screenshotSuggestions(db, tenantKey, atMs, leads, sales) {
  if (!leads.length) return 0;
  // Only lastAt is needed. No daily receipts or weekly completion metric here.
  const batches = Map.groupBy(boardScreenshotStats(db, tenantKey, [], atMs, atMs), b => b.customerId);
  let suggested = 0;
  for (const lead of leads) {
    const batch = batches.get(lead.id)?.find(b => b.corpId === lead.wecom.corpId);
    if (!screenshotUploadStatus(lead, batch?.lastAt, atMs).suggested) continue;
    suggested++;
    const row = sales.get(lead.owner.id);
    if (row) row.screenshotSuggested7d++;
  }
  return suggested;
}

export function execute({ db, context, args, deps }) {
  const { tenantKey, allowedPersonIds, actor } = context;
  const { storage, accounts, customerAccess, customerFactsCompact, ratingFor } = deps;
  const atMs = Date.parse(context.asOf);
  const today = dateInTimezone(atMs);
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  if (!tables.has('customers') || (storage.readOnly && !storage.sqlite)) return null;

  const { companyProof } = customerAccess.snapshot({
    actor, session: { sessionKind: actor.sessionKind }, workspaceTenant: () => tenantKey,
    ownerTenantFor: id => accounts.directory.get(id)?.feishu_tenant,
  });
  const inPool = followupPool(storage);
  const byGrade = { S: 0, A: 0 };
  const byStage = { new: 0, contacting: 0, proposal: 0, appointed: 0 };
  const sales = new Map();
  if (args.groupBy === 'sales') {
    for (const personId of allowedPersonIds) {
      sales.set(personId, { personId, personName: accounts.directory.get(personId).name,
        total: 0, sCount: 0, aCount: 0, screenshotSuggested7d: 0, overduePipelineCount: 0 });
    }
  }
  const pipelineLeads = [];
  let overduePipelineCount = 0, nonManualGradeCount = 0, reviewDueOrDowngradedCount = 0, textOnlyLimitCount = 0;
  for (const { body: lead } of storage.listCustomers({ ownerIds: allowedPersonIds })) {
    const crm = lead.crmV2;
    const owner = lead.owner?.id;
    if (!crm || !allowedPersonIds.has(owner) || !isMasterCustomer(lead) || !inPool(lead) ||
        (lead.tenantKey != null && lead.tenantKey !== tenantKey)) continue;
    const grade = sabcGradeView(crm, atMs);
    if (!isPipelineProspect(lead, grade) || companyProof(lead).decision !== 'keep') continue;

    pipelineLeads.push(lead);
    byGrade[grade.grade]++;
    if (activeStages.includes(crm.stage)) byStage[crm.stage]++;
    const row = sales.get(owner);
    if (row) {
      row.total++;
      if (grade.grade === 'S') row.sCount++;
      else row.aCount++;
    }
    const facts = crm.stage === 'new' && !crm.firstContactAt ? customerFactsCompact?.(lead) : null;
    if (actionBucket(crm, facts, { now: atMs, grade }).bucket === 'P1_OVERDUE') {
      overduePipelineCount++;
      if (row) row.overduePipelineCount++;
    }
    if (crm.gradeSource !== 'manual') nonManualGradeCount++;
    if (grade.reviewDue === true || grade.autoDowngraded === true) reviewDueOrDowngradedCount++;
    if (textOnly(lead, ratingFor(lead), today)) textOnlyLimitCount++;
  }

  const screenshotSuggested7d = tables.has('confirmed_screenshot_batches')
    ? screenshotSuggestions(db, tenantKey, atMs, pipelineLeads, sales) : null;
  // uploadedCustomerIds skips absent tables. Never report a partial set as an exact count.
  const uploadedMaterialCount = materialTables.every(name => tables.has(name))
    ? uploadedCustomerIds(storage, tenantKey, pipelineLeads).size : null;
  return { totalPipeline: pipelineLeads.length, byGrade, byStage, bySales: [...sales.values()],
    screenshotSuggested7d, uploadedMaterialCount, overduePipelineCount, nonManualGradeCount,
    reviewDueOrDowngradedCount, textOnlyLimitCount };
}
