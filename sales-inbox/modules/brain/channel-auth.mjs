import { actorContext, can } from '../../platform/authorization.mjs';
import { parseEmployeeAllowlist } from '../merge/auto-filing-policy.mjs';

function dailyBriefEmployees(env) {
  return env?.DSH_BOSS_DAILY_BRIEF_PUSH === '1'
    ? parseEmployeeAllowlist(env.DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES) : null;
}

// A channel grants access only to its own operation. No browser or brain grant is issued.
function currentBoss({ accounts, companyIdentity, explicitBoss, personId }) {
  const tenantKey = companyIdentity()?.tenantKey;
  if (typeof tenantKey !== 'string' || !tenantKey.trim()) return null;
  const person = accounts.directory?.get(personId);
  if (!person || person.id !== personId || person.feishu_tenant !== tenantKey ||
      person.status !== 'active' || person.sales_removed || person.roster_dismissed || person.placeholder ||
      person.company_departure_source || !Number.isSafeInteger(person.sales_epoch) ||
      explicitBoss(personId) !== true || !accounts.officeRolesFor(person)?.sales) return null;
  const roles = accounts.boardRolesFor(person);
  if (!Array.isArray(roles) || !roles.includes('boss')) return null;
  return { tenantKey, personId, salesEpoch:person.sales_epoch };
}

function readOnlyBoardActor(grant, assertCurrent) {
  const actor = actorContext(grant.personId,'boss',assertCurrent,{ tenantId:grant.tenantKey });
  const required = ['customers:read','boss:board','sales:board:read'];
  if (!required.every(key => can(actor,key) && actor.scopeOf(key) === 'ALL')) return null;
  const permissions = Object.freeze([...required,'quality:review'].filter(key => can(actor,key)));
  return Object.freeze({ ...actor, permissions,
    scopeOf:key => permissions.includes(key) ? actor.scopeOf(key) : undefined });
}

export function resolveDailyBriefBoss(input) {
  const resolve = () => dailyBriefEmployees(input.sourceEnv)?.has(input.personId) ? currentBoss(input) : null;
  const grant = resolve();
  if (!grant) return null;
  const boardActor = readOnlyBoardActor(grant,() => {
    const live = resolve();
    if (!live || live.tenantKey !== grant.tenantKey || live.personId !== grant.personId ||
        live.salesEpoch !== grant.salesEpoch) throw new Error('CONTEXT');
    return grant.personId;
  });
  return boardActor && Object.freeze({ ...grant, boardActor });
}

export function listEligibleDailyBriefBosses(input, alreadyQueued = new Set()) {
  return [...(dailyBriefEmployees(input.sourceEnv) ?? [])]
    .filter(personId => !alreadyQueued.has(personId))
    .map(personId => resolveDailyBriefBoss({ ...input, personId })).filter(Boolean);
}
