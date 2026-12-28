import { createHash } from 'node:crypto';
import { can } from '../../core/authorization.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { BRAIN_CONTEXT_HEADER } from './contract.mjs';
import { bossBrainEntryEnabled, bossBrainEnabled, bossDirectivesEntryEnabled, bossDirectivesEnabled, brainSwitchHash } from './policy.mjs';

const missing = () => new RequestError(404, '找不到此操作', { code:'NOT_FOUND' });
const denied = () => new RequestError(403, '没有老板业务权限', { code:'FORBIDDEN_SCOPE' });
const expired = () => new RequestError(401, '请重新登录工作台', { code:'LOGIN_REQUIRED' });
const restricted = value => value.salesView || value.boardSummaryOnly || value.salesRevoked || value.boardReauthRequired;

export function employeeCookie(raw, hasAuthorization) {
  const cookies = (raw || '').split(';').map(item => item.trim()).filter(item => /^sales_workbench\s*(?:=|$)/.test(item));
  if (hasAuthorization || cookies.length > 1) throw denied();
  if (!/^sales_workbench=[A-Za-z0-9_-]{32}$/.test(cookies[0] || '')) throw expired();
  return cookies[0];
}

function readGrant(request, deps, env, requireSwitch, touch, pinnedAppId) {
  const { teamAppId, businessDate } = deps;
  const brain = requireSwitch === 'brain';
  if (brain ? !bossBrainEntryEnabled(env) : requireSwitch !== 'directives' || !bossDirectivesEntryEnabled(env))
    throw missing();
  if (new URL(request.url).searchParams.has('teamId'))
    throw new RequestError(400, '暂不支持团队参数', { code:'INVALID_ARGUMENT' });
  const cookie = employeeCookie(request.headers.get('cookie'), request.headers.has('authorization'));
  const day = businessDate();
  const switchHash = brainSwitchHash(env);
  const check = appId => verifySession({ request, deps, env, brain, cookie, day, switchHash, appId, touch });
  return pinnedAppId ? check(pinnedAppId) : Promise.resolve(teamAppId()).then(check);
}

function verifySession({ request, deps, env, brain, cookie, day, switchHash, appId, touch }) {
  const { accounts, companyIdentity, explicitBoss, businessDate } = deps;
  request.signal.throwIfAborted();
  if (day !== businessDate() || switchHash !== brainSwitchHash(env)) throw denied();
  const tenantKey = companyIdentity()?.tenantKey;
  if (!appId || !tenantKey) throw denied();
  const session = accounts.teamSession(cookie, appId, tenantKey, { touch });
  if (!session?.key || session.identity?.appId !== appId || session.identity.tenantKey !== tenantKey) throw expired();
  const personId = session.person.id;
  if (!(brain ? bossBrainEnabled : bossDirectivesEnabled)(env, personId)) throw missing();
  const person = accounts.directory.get(personId);
  if (!person || person.id !== personId || person.feishu_tenant !== tenantKey || person.status !== 'active' ||
      person.sales_removed || person.roster_dismissed || person.placeholder || !Number.isSafeInteger(person.sales_epoch) ||
      session.salesEpoch !== person.sales_epoch || restricted(session) || session.configuredBoardRole !== 'boss' ||
      explicitBoss(personId) !== true || !session.pluginRoles?.sales) throw denied();
  const sales = accounts.officeRolesFor(person).sales;
  const boardActor = accounts.boardActorFor(session);
  if (!sales || !boardActor || restricted(boardActor) || boardActor.realActorId !== personId ||
      boardActor.tenantId !== tenantKey || !['boss:board','sales:board:read'].every(permission =>
        can(boardActor, permission) && boardActor.scopeOf?.(permission) === 'ALL')) throw denied();

  const authVersion = createHash('sha256').update(JSON.stringify([
    appId, tenantKey, personId, person.sales_epoch, session.configuredBoardRole, sales, boardActor.permissions,
    brain && deps.historyScope?.(personId),
  ])).digest('hex');
  // A precondition only. Cookies and live grants above are always required.
  const contextId = createHash('sha256').update(JSON.stringify(['brain', session.key, authVersion])).digest('hex');
  const expected = request.headers.get(BRAIN_CONTEXT_HEADER);
  if (brain && expected !== null && expected !== contextId) throw denied();
  return { key:session.key, day, appId, context:{
    contextId,
    personId, personName:person.name, tenantKey, salesEpoch:person.sales_epoch, authVersion,
    scopeLevel:'ALL', switchHash, boardActor,
  } };
}

// Tool execution accepts only an original Cookie grant for this Core, never
// a caller-supplied board actor, a copied object or a directives-only grant.
const grants = new WeakMap();
export function isBrainGrant(actor, { accounts, sourceEnv }) {
  const grant = grants.get(actor);
  return !!grant && grant.accounts === accounts && grant.env === sourceEnv;
}

export async function resolveBossBrainActor({ request, deps, env, requireSwitch = 'brain', touch = true }) {
  const initial = await readGrant(request, deps, env, requireSwitch, touch);
  function checked(current) {
    if (initial.key !== current.key || initial.day !== current.day ||
        initial.context.authVersion !== current.context.authVersion ||
        initial.context.switchHash !== current.context.switchHash) throw denied();
    const actor = Object.freeze({ ...current.context, reverify });
    if (requireSwitch === 'brain') grants.set(actor, { accounts:deps.accounts, env });
    return actor;
  }
  async function live() {
    return checked(await readGrant(request, deps, env, requireSwitch, false));
  }
  // Never yield in a synchronous SQLite snapshot. The two live checks on
  // either side independently resolve the app id and compare authVersion.
  function reverify({ snapshot = false } = {}) {
    return snapshot ? checked(readGrant(request, deps, env, requireSwitch, false, initial.appId)) : live();
  }
  return checked(initial);
}
