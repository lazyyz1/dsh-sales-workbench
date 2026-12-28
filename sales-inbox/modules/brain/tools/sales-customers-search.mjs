import { createHash } from 'node:crypto';
import { resolveDrilldown } from '../../../../boss-board/drilldowns.mjs';
import { crmBusinessDate, dateInTimezone } from '../../../business-clock.mjs';
import { isManualCustomer } from '../../../customer-keys.mjs';
import { contactType } from '../../../customer-fact-materials.mjs';
import { contactPolicy } from '../../../customer-ai-context.mjs';
import { followupPool } from '../../../followup-pool.mjs';
import { planPermission } from '../../../plan-contact.mjs';
import { purchaseProjection } from '../../../purchase-grading.mjs';
import { crmStages, sabcGrades, sabcGradeView } from '../../crm-v2/legacy-mapping.mjs';
import { actionBucket } from '../../crm-v2/view.mjs';
import { waivedDispositions } from '../../disposition/index.mjs';
import { dispositionApplyEnabled } from '../../merge/auto-filing-policy.mjs';
import { uploadedCustomerIds } from '../../mobile-api/followup-plan-board.mjs';
import { organization } from '../../mobile-api/followup-plan-profile.mjs';
import { correctedOrganizations } from '../../mobile-api/plan-profile-edit.mjs';
import { forbidden } from '../../read-tools/scope.mjs';
import { companyCohortStates } from '../../read-tools/tools/cohort.mjs';
import { label, queryRule } from './sales-roster.mjs';

export const salesCustomersSearch = {
  id:'sales.customers.search.v1', title:'客户检索', metricVersion:'sales-customers-search-v1',
  description:'仅按姓名或机构名检索在职销售主责的跟进池，最多返回 20 户。默认不限上传状态，按截图、录音、已核 MD 和粘贴判断。指定完整业务日按企微进线后依据判断，含有效速记。时间待核不算未上传，未上传不代表未联系。限制摘要不授予联系权限。',
  inputSchema:{ type:'object', additionalProperties:false, properties:{
    query:queryRule,
    grades:{ type:'array', minItems:1, items:{ type:'string', enum:['S','A','B','C'] } },
    ownerPersonId:{ type:'string', minLength:1, maxLength:128 },
    cohortDate:{ type:'string', format:'date', pattern:'^\\d{4}-\\d{2}-\\d{2}$' },
    uploadState:{ type:'string', enum:['all','uploaded','unuploaded','waived'], default:'all' },
    overdueOnly:{ type:'boolean', default:false },
    limit:{ type:'integer', minimum:1, maximum:20, default:10 },
  } },
  execute:search,
};

// Only static paths appear in SQL. Never materialize the whole card, notes,
// paste text, plan titles, private reviews or suggestion bodies for a search.
const fields = (alias, names) => names.split(' ').map(key =>
  `'${key}',json(${alias}->'$.${key}')`).join(',');
const cards = `SELECT c.id,c.version,json_object(
  ${fields('c.body','id tenantKey name displayName organization grade activePurchaseId contactRestriction contactRestricted createdAt lastFollowAt nextFollowAt localWeComImported feishuPilot')},
  'owner',json_object('id',c.owner_id),
  'manualEntry',json_object(${fields("c.body->'$.manualEntry'",'origin organization')}),
  'wecom',json_object(${fields("c.body->'$.wecom'",'corpId memberId externalId local addedAt corpName remark_corp_name')}),
  'crmV2',json_object(${fields("c.body->'$.crmV2'",'stage terminalType sabcGrade gradeReviewAt gradeLastCustomerAt contactRestricted firstContactAt lastTouchAt nextFollowAt wakeAt gradeReturnReason')}),
  'events',(SELECT json_group_array(json_object(
    ${fields('e.value','id type source at recordedAt revokedAt quickTags toGrade decision memberId takeoverAt handoffAt')},
    'fromOwner',CASE WHEN e.value->>'$.fromOwner.id' IS NOT NULL THEN json_object('id',e.value->>'$.fromOwner.id') END,
    'toOwner',CASE WHEN e.value->>'$.toOwner.id' IS NOT NULL THEN json_object('id',e.value->>'$.toOwner.id') END))
    FROM json_each(c.body,'$.events') e WHERE e.type='object')
  ) card FROM customers c
  WHERE c.owner_id IN (SELECT value FROM json_each(?)) AND c.owner_id=c.body->>'$.owner.id'
    AND c.id=c.body->>'$.id' AND coalesce(c.body->>'$.tenantKey',?)=?
    AND NOT coalesce(c.body->>'$.deleted',0) AND NOT coalesce(c.body->>'$.wecom.removed',0)
    AND c.body->>'$.deletedAt' IS NULL ORDER BY c.id`;

// Keep proof kinds and timestamps for purchase/channel rules, never quotes.
// Without fresh evidence a claimed recontact allowance cannot authorize contact.
function restrictionsFor(db, leads, today) {
  const byId = new Map();
  const rows = db.prepare(`SELECT d.key,d.body->>'$.automatic.grade' grade,
    (SELECT json_group_array(json_object('id',i.value->>'$.id','proofs',
      (SELECT json_group_array(json_object('kind',p.value->>'$.kind',
        'evidence',json_object('at',p.value->>'$.evidence.at')))
       FROM json_each(i.value,'$.proofs') p)))
     FROM json_each(d.body,'$.purchases.items') i) items
    FROM documents d WHERE d.namespace='sales-grade-suggestions'
      AND d.key IN (SELECT value FROM json_each(?))`).iterate(JSON.stringify(leads.map(l => l.id)));
  for (const row of rows) byId.set(row.key, { automatic:{ grade:row.grade }, purchases:{ items:JSON.parse(row.items) } });
  return lead => {
    const rating = purchaseProjection(lead, byId.get(lead.id), { today });
    const policy = contactPolicy(lead.contactRestriction);
    const formal = contactType(lead.contactRestriction);
    const blocked = plan => planPermission(lead, rating, { ...plan, day:today }).code;
    const fullDnd = lead.contactRestricted === true || policy.stopped || formal === 'stop' ||
      blocked({ kind:'check', actionType:'internal_verify' }) === 'CONTACT_RESTRICTED';
    const contactRestricted = fullDnd || policy.calls || formal === 'textOnly' || Boolean(blocked({ kind:'call', channel:'phone' }) ||
      blocked({ kind:'message', channel:'wecom_text' }));
    return { contactRestricted, fullDnd };
  };
}

function verifyVersions(db, expected) {
  const hash = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  const current = db.prepare('SELECT id,version FROM customers WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id')
    .all(JSON.stringify(expected.map(([id]) => id))).map(row => [row.id, row.version]);
  if (hash(current) !== hash(expected)) throw forbidden();
}

const date = value => crmBusinessDate(value) ? value : null;
const unavailable = source => ({ status:'unavailable', coverage:{ [source]:'unavailable' },
  data:{ totalMatched:null, returnedCount:null, truncated:null, items:[] } });

function uploadStatusFor(id, states, uploaded, waived, materials) {
  if (states) {
    const judgment = states.get(id);
    if (judgment.state === 'followed') return 'uploaded';
    if (judgment.state === 'timePending') return 'timePending';
    return judgment.marked ? 'waived' : 'unuploaded';
  }
  if (uploaded.has(id)) return 'uploaded';
  if (!materials) return null;
  return waived?.has(id) ? 'waived' : 'unuploaded';
}

function search(input) {
  const { db, context, deps, args } = input;
  const { tenantKey, actor, allowedPersonIds, asOf } = context;
  const { storage, accounts, customerAccess, sourceEnv } = deps;
  const { cohortDate, ownerPersonId, limit, uploadState, overdueOnly } = args;
  const grades = args.grades && new Set(args.grades);
  const at = Date.parse(asOf), today = dateInTimezone(at);
  const query = args.query?.normalize('NFKC').trim().toLowerCase() ?? '';
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
  const apply = dispositionApplyEnabled(sourceEnv);
  if (cohortDate && (!context.cohortAllowed || !tables.has('intake_event_facts'))) return unavailable('cohort');
  if (apply && !tables.has('sales_customer_dispositions')) return unavailable('disposition');
  const materials = ['evidence_messages','phone_recordings','transcript_materials','speaker_reviews']
    .every(table => tables.has(table));
  if (cohortDate && (!materials || !tables.has('confirmed_screenshot_batches'))) return unavailable('cohort');
  const states = cohortDate && companyCohortStates(input, cohortDate);
  if (cohortDate && !states) return unavailable('cohort');
  if (!materials && uploadState !== 'all') return unavailable('materials');

  const directory = customerAccess.snapshot({ actor, session:{ sessionKind:actor.sessionKind },
    workspaceTenant:() => tenantKey, ownerTenantFor:id => accounts.directory.get(id)?.feishu_tenant });
  const inPool = followupPool(storage);
  const owners = [...allowedPersonIds].filter(id => !ownerPersonId || id === ownerPersonId);
  const candidates = [];
  for (const row of db.prepare(cards).iterate(JSON.stringify(owners), tenantKey, tenantKey)) {
    if (states && !states.has(row.id)) continue;
    const lead = JSON.parse(row.card);
    if (!allowedPersonIds.has(lead.owner.id) || !inPool(lead) || !directory.access(lead)) continue;
    const view = sabcGradeView(lead.crmV2, at);
    const grade = sabcGrades.includes(view.grade) ? view.grade : null;
    if (grades && !grades.has(grade)) continue;
    candidates.push({ lead, version:row.version, grade, view });
  }
  const corrected = correctedOrganizations(db, candidates.map(row => row.lead.id));
  const selected = [];
  for (const row of candidates) {
    const { lead } = row;
    const manual = isManualCustomer(lead);
    const org = label(corrected.get(lead.id) ?? lead.organization ??
      (manual ? lead.manualEntry.organization : organization(lead)));
    const name = label(lead.name), displayName = label(lead.displayName) || name;
    if (query && ![name, displayName, org].some(text => text.toLowerCase().includes(query))) continue;
    selected.push({ ...row, displayName, organization:org, sourceKind:manual ? 'manual' : 'wecom' });
  }
  const leads = selected.map(row => row.lead);
  const uploaded = !states && uploadedCustomerIds(storage, tenantKey, leads);
  const waived = !states && apply ? waivedDispositions(db, tenantKey, leads) : null;
  const restrictions = restrictionsFor(db, leads, today);
  const matched = [], items = [];
  for (const { lead, version, grade, view, displayName, organization, sourceKind } of selected) {
    const { id:customerId, crmV2:crm } = lead;
    const uploadStatus = uploadStatusFor(customerId, states, uploaded, waived, materials);
    if (uploadState !== 'all' && uploadStatus !== uploadState) continue;
    const { contactRestricted, fullDnd } = restrictions(lead);
    const overdue = !fullDnd && actionBucket(crm, null, { now:at, grade:view, today }).bucket === 'P1_OVERDUE';
    if (overdueOnly && !overdue) continue;
    const drilldown = resolveDrilldown({ target:'sales.customer', ref:customerId }, 'sales');
    if (!drilldown) continue;
    matched.push([customerId, version]);
    if (items.length >= limit) continue;
    const ownerPersonId = lead.owner.id;
    items.push({ customerId, version, displayName, organization, grade,
      stage:crmStages.includes(crm.stage) ? crm.stage : null, ownerPersonId,
      ownerName:label(context.nameOf(ownerPersonId)), sourceKind, uploadStatus,
      lastFollowAt:date(crm.lastTouchAt ?? lead.lastFollowAt), nextFollowAt:date(crm.nextFollowAt ?? lead.nextFollowAt),
      overdue, contactRestricted, fullDnd, drilldown });
  }
  verifyVersions(db, matched);
  return { status:materials ? 'ok' : 'partial',
    coverage:{ customers:'ok', [states ? 'cohort' : 'materials']:materials ? 'ok' : 'partial' },
    data:{ totalMatched:matched.length, returnedCount:items.length, truncated:matched.length > limit, items } };
}
