import { createHash } from 'node:crypto';
import { actorContext, can } from '../../core/authorization.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { validBotOpenId } from '../../core/feishu-bot-config.mjs';
import { bossCohortEnabled } from '../merge/auto-filing-policy.mjs';
import { BRAIN_CONTEXT_HEADER } from './contract.mjs';
import { bossBrainEntryEnabled, bossBrainEnabled, bossDirectivesEntryEnabled, bossDirectivesEnabled,
  feishuBossBrainEntryEnabled, feishuBossBrainEnabled, feishuBossDirectivesEnabled,
  feishuBossDirectivesEntryEnabled, brainSwitchHash } from './policy.mjs';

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
    deps.historyScope?.(personId),
  ])).digest('hex');
  // A precondition only. Cookies and live grants above are always required.
  const contextId = createHash('sha256').update(JSON.stringify(['brain', session.key, authVersion])).digest('hex');
  const expected = request.headers.get(BRAIN_CONTEXT_HEADER);
  if (expected !== null && expected !== contextId) throw denied();
  return { key:session.key, day, appId, context:{
    contextId,
    personId, personName:person.name, tenantKey, salesEpoch:person.sales_epoch, authVersion,
    scopeLevel:'ALL', switchHash, boardActor,
  } };
}

// Shared checks alone issue neither a browser session nor a tool grant.
export function currentBoss({ accounts, companyIdentity, explicitBoss, personId }) {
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

export function readOnlyBoardActor(grant, assertCurrent) {
  const actor = actorContext(grant.personId,'boss',assertCurrent,{ tenantId:grant.tenantKey });
  const required = ['customers:read','boss:board','sales:board:read'];
  if (!required.every(key => can(actor,key) && actor.scopeOf(key) === 'ALL')) return null;
  const permissions = Object.freeze([...required,'quality:review'].filter(key => can(actor,key)));
  return Object.freeze({ ...actor, permissions,
    scopeOf:key => permissions.includes(key) ? actor.scopeOf(key) : undefined });
}

// Callback credentials never receive tool grants.
const grants = new WeakMap();
export function isBrainGrant(actor, { accounts, sourceEnv }) {
  const grant = grants.get(actor);
  return !!grant && grant.accounts === accounts && grant.env === sourceEnv;
}

export function resolveFeishuBossDmActor(input) {
  if (input.channel !== undefined && input.channel !== 'feishu_dm_readonly') return null;
  return resolveFeishuActor(input, 'feishu_dm');
}

export function resolveFeishuBossDirectiveActor(input) {
  if (!feishuBossDirectivesEntryEnabled(input?.sourceEnv)) return null;
  return resolveFeishuActor(input, 'feishu_directive');
}

function resolveFeishuActor({ accounts, companyIdentity, explicitBoss, sourceEnv:env,
  appId, tenantKey, openId, businessDate, historyScope }, channel) {
  const callback = channel === 'feishu_directive';
  if (!validBotOpenId(openId) ||
      ![appId,tenantKey].every(id => typeof id === 'string' && id.trim() && id === id.trim())) return null;

  function resolve() {
    if (!feishuBossBrainEntryEnabled(env) || companyIdentity()?.tenantKey !== tenantKey) return null;
    const directory = accounts.directory;
    // people_feishu is per app. The login app on people may legitimately differ.
    const person = directory.resolvePerson({ feishuTenant:tenantKey, feishuAppId:appId, feishuOpenId:openId });
    const personId = person?.id;
    const directivesDraftAllowed = feishuBossDirectivesEnabled(env,personId);
    if ((callback && !directivesDraftAllowed) ||
        (directivesDraftAllowed && typeof directory.feishuOpenIdFor !== 'function')) return null;
    if (!feishuBossBrainEnabled(env,personId) || person.feishu_tenant !== tenantKey || person.status !== 'active' ||
        person.sales_removed || person.roster_dismissed || person.placeholder || person.company_departure_source ||
        (directory.feishuOpenIdFor && directory.feishuOpenIdFor(personId,appId,tenantKey) !== openId)) return null;
    const grant = currentBoss({ accounts, companyIdentity, explicitBoss, personId });
    if (!grant || grant.tenantKey !== tenantKey || grant.salesEpoch < 0 || grant.salesEpoch !== person.sales_epoch) return null;
    const boardActor = readOnlyBoardActor(grant, () => checked().personId);
    const day = businessDate();
    if (!boardActor || typeof day !== 'string' || !day) return null;
    const authVersion = createHash('sha256').update(JSON.stringify([
      channel, tenantKey, appId, openId, personId, grant.salesEpoch, day, accounts.officeRolesFor(person).sales,
      boardActor.permissions, bossCohortEnabled(env,personId), bossDirectivesEnabled(env,personId), historyScope?.(personId),
      ...(directivesDraftAllowed ? [directivesDraftAllowed] : []),
    ])).digest('hex');
    return { ...grant, channel, sessionKind:'feishu_dm', appId, openId,
      ...(!callback && { directivesDraftAllowed, readOnlyChannel:!directivesDraftAllowed }),
      personName:person.name, scopeLevel:'ALL', boardActor, authVersion, businessDate:day, switchHash:brainSwitchHash(env) };
  }
  const initial = resolve();
  if (!initial) return null;
  function checked() {
    const live = resolve();
    if (!live || live.authVersion !== initial.authVersion || live.businessDate !== initial.businessDate ||
        live.switchHash !== initial.switchHash) throw denied();
    return actor;
  }
  function reverify({ snapshot = false } = {}) {
    return snapshot ? checked() : Promise.resolve().then(checked);
  }
  const actor = Object.freeze({ ...initial, reverify });
  if (!callback) grants.set(actor, { accounts, env });
  return actor;
}

export async function resolveBossBrainActor({ request, deps, env, requireSwitch = 'brain', touch = true }) {
  const initial = await readGrant(request, deps, env, requireSwitch, touch);
  function checked(current) {
    if (initial.key !== current.key || initial.day !== current.day ||
        initial.context.authVersion !== current.context.authVersion ||
        initial.context.switchHash !== current.context.switchHash) throw denied();
    const actor = Object.freeze({ ...current.context, channel:'web', sessionKind:'desktop_cookie', reverify });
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
