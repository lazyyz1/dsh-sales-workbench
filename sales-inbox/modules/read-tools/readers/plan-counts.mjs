import { dateInTimezone } from '../../../business-clock.mjs';
import { followupPool } from '../../../followup-pool.mjs';
import { planInputs } from '../../mobile-api/followup-plan-store.mjs';
import { projectPlans } from '../../mobile-api/followup-plan-logic.mjs';
import { activeCustomerSql } from './material-metadata.mjs';

const empty = () => ({ overduePlans:0, dueTodayPlans:0 });

export function readPlanCounts({ db, context, deps, tables, companyProof }) {
  if (!tables.has('documents')) return null;
  const { tenantKey, allowedPersonIds, asOf, profile } = context;
  const at = Date.parse(asOf);
  const today = dateInTimezone(at, profile.timezone);
  const inPool = followupPool(deps.storage);
  // Limit the trusted evidence projection to authorized cards with saved tasks.
  const leads = [];
  const rows = db.prepare(`SELECT c.body FROM customers c JOIN documents d
    ON d.namespace='a-followup-plans-v1' AND d.key=json_array($tenant,c.body->>'$.wecom.corpId',c.id)
    WHERE ${activeCustomerSql} AND json_array_length(d.body)>0`)
    .iterate({ $tenant:tenantKey, $owners:JSON.stringify([...allowedPersonIds]) });
  for (const row of rows) {
    const lead = JSON.parse(row.body);
    if (companyProof(lead).decision === 'keep' && inPool(lead)) leads.push(lead);
  }

  const totals = empty();
  const bySales = new Map([...allowedPersonIds].map(id => [id, empty()]));
  for (const input of planInputs(db, tenantKey, leads, null, deps.ratingFor).values()) {
    const saved = new Set(input.saved.map(item => item.id));
    let field;
    for (const item of projectPlans(input, at, today).items) {
      if (!saved.has(item.id) || item.origin === 'legacy' ||
          (item.state !== 'open' && item.state !== 'retry')) continue;
      if (item.bucket === 'late') {
        field = 'overduePlans';
        break;
      }
      if (!item.day || item.day === today) field = 'dueTodayPlans';
    }
    if (field) {
      totals[field]++;
      bySales.get(input.lead.owner.id)[field]++;
    }
  }
  return { ...totals, bySales };
}
