import { createHash, randomUUID } from 'node:crypto';
import { DEPARTMENTS } from '../contracts/protocol.mjs';
import { ensureDepartments, fail, hash, iso, secret } from './db.mjs';

export function createAuth({ store, now, config, feishuApi, salesBridge }) {
  const { one, all, run, transaction } = store;
  const latestOffboarding = (tenant, id) => one(`SELECT employment_epoch, may_restore FROM wp_offboarding
    WHERE tenant_id=? AND person_id=? ORDER BY employment_epoch DESC LIMIT 1`, tenant, id);
  const localProfile = (tenant, id) => one('SELECT status,employment_epoch FROM wp_profiles WHERE tenant_id=? AND person_id=?', tenant, id);
  const validEpoch = epoch => Number.isSafeInteger(epoch) && epoch >= 0;
  const tenantAllowed = (id) =>
    typeof id === 'string' &&
    !!id &&
    (!config.tenantId || config.tenantId === id) &&
    (!config.tenantIds || config.tenantIds.includes(id));

  // Called by trusted directory/bootstrap code. HTTP exchange accepts only a verifier's identity.
  function provision(p) {
    if (
      !tenantAllowed(p.tenantId) ||
      !p.personId ||
      !p.displayName ||
      !DEPARTMENTS.some((d) => d.id === p.departmentId) ||
      !['employee', 'manager', 'boss', 'admin'].includes(p.role)
    )
      fail(400, 'INVALID_PROFILE');
    return transaction(() => {
      const current = localProfile(p.tenantId, p.personId);
      const epoch = p.employmentEpoch ?? current?.employment_epoch ?? 0;
      if (!validEpoch(epoch) || epoch < (current?.employment_epoch ?? 0) ||
          epoch <= (latestOffboarding(p.tenantId, p.personId)?.employment_epoch ?? -1)) fail(409, 'OFFBOARDED_EMPLOYEE');
      if (current && epoch > current.employment_epoch) revokeCredentials(p.tenantId, p.personId);
      const at = iso(now());
      ensureDepartments(store, p.tenantId, at);
      run(
        `INSERT INTO wp_profiles(tenant_id,person_id,display_name,department_id,status,created_at,updated_at,employment_epoch)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,person_id) DO UPDATE SET display_name=excluded.display_name,
        department_id=excluded.department_id,status=excluded.status,updated_at=excluded.updated_at,
        employment_epoch=excluded.employment_epoch,authz_version=authz_version+1`,
        p.tenantId,
        p.personId,
        p.displayName,
        p.departmentId,
        p.status ?? 'active',
        at,
        at,
        epoch,
      );
      run(
        'UPDATE wp_memberships SET effective_to=? WHERE tenant_id=? AND person_id=? AND effective_to IS NULL',
        at,
        p.tenantId,
        p.personId,
      );
      run(
        `INSERT INTO wp_memberships(id,tenant_id,person_id,department_id,role,managed_departments_json,effective_from,created_at)
        VALUES(?,?,?,?,?,?,?,?)`,
        randomUUID(),
        p.tenantId,
        p.personId,
        p.departmentId,
        p.role,
        JSON.stringify(p.managedDepartments ?? []),
        at,
        at,
      );
      for (const i of p.identities ?? []) {
        const bound = one(
          'SELECT person_id FROM wp_identities WHERE tenant_id=? AND provider=? AND app_id=? AND subject=?',
          p.tenantId,
          i.provider,
          i.appId,
          i.subject,
        );
        if (bound && bound.person_id !== p.personId) fail(409, 'IDENTITY_ALREADY_BOUND');
        run(
          `INSERT OR IGNORE INTO wp_identities(tenant_id,provider,app_id,subject,person_id,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?)`,
          p.tenantId,
          i.provider,
          i.appId,
          i.subject,
          p.personId,
          at,
          at,
        );
      }
    });
  }
  function person(tenant, id) {
    const p = one("SELECT * FROM wp_profiles WHERE tenant_id=? AND person_id=? AND status='active'", tenant, id);
    if (!p) return null;
    const at = iso(now());
    const memberships = all(
      `SELECT role,managed_departments_json FROM wp_memberships WHERE tenant_id=? AND person_id=?
      AND effective_from<=? AND (effective_to IS NULL OR effective_to>?)`,
      tenant,
      id,
      at,
      at,
    );
    if (!memberships.length) return null;
    const role = ['admin', 'boss', 'manager', 'employee'].find((r) => memberships.some((m) => m.role === r));
    const managedDepartments = [
      ...new Set(
        memberships
          .filter((m) => m.role === 'manager' || m.role === 'boss' || m.role === 'admin')
          .flatMap((m) => JSON.parse(m.managed_departments_json)),
      ),
    ];
    const permissions = ['work-pulse:self'];
    if (role !== 'employee') permissions.push('work-pulse:team:read');
    if (['admin', 'boss'].includes(role)) permissions.push('work-pulse:board:read', 'work-pulse:admin');
    return {
      tenantId: tenant,
      personId: id,
      displayName: p.display_name,
      departmentId: p.department_id,
      role,
      managedDepartments,
      permissions,
    };
  }
  function issue(tenant, id) {
    if (!tenantAllowed(tenant) || !person(tenant, id)) fail(403, 'INACTIVE_OR_UNKNOWN_PERSON');
    const token = secret(),
      at = now(),
      expiresAt = at + (config.sessionTtlMs ?? 8 * 3600000);
    run(
      `INSERT INTO wp_sessions(token_hash,tenant_id,person_id,authz_version,expires_at,created_at,last_seen_at)
      SELECT ?,tenant_id,person_id,authz_version,?,?,? FROM wp_profiles WHERE tenant_id=? AND person_id=?`,
      hash(token),
      expiresAt,
      at,
      at,
      tenant,
      id,
    );
    return { token, expiresAt };
  }
  function revokeCredentials(tenant, id) {
    const at = now(), time = iso(at);
    const sessions = run('UPDATE wp_sessions SET revoked_at=? WHERE tenant_id=? AND person_id=? AND revoked_at IS NULL', at, tenant, id).changes;
    const devices = run('UPDATE wp_devices SET revoked_at=?,updated_at=? WHERE tenant_id=? AND person_id=? AND revoked_at IS NULL', time, time, tenant, id).changes;
    const pairings = run('DELETE FROM wp_pairings WHERE tenant_id=? AND person_id=? AND claimed_at IS NULL', tenant, id).changes;
    return { sessions, devices, pairings };
  }
  function offboard(tenant, id, epoch = 0, detectedAt = now()) {
    if (!tenantAllowed(tenant) || typeof id !== 'string' || !/^P-[\w-]{1,78}$/.test(id) ||
        !validEpoch(epoch) || !validEpoch(detectedAt)) fail(400, 'INVALID_EMPLOYEE');
    return transaction(() => {
      const previous = one('SELECT receipt FROM wp_offboarding WHERE tenant_id=? AND person_id=? AND employment_epoch=?', tenant, id, epoch);
      if (previous) return JSON.parse(previous.receipt);
      const profile = localProfile(tenant, id), last = latestOffboarding(tenant, id);
      // 只撤销当前任期。已经复职时，迟到的旧通知不能动新设备和新会话。
      const stale = epoch < Math.max(profile?.employment_epoch ?? 0, last?.employment_epoch ?? -1);
      const mayRestore = !stale && (profile?.status === 'active' || Boolean(last?.may_restore && last.employment_epoch === profile?.employment_epoch));
      const receipt = stale ? { disabled: false, sessions: 0, devices: 0, pairings: 0 } :
        { disabled: Boolean(profile), ...revokeCredentials(tenant, id) };
      if (!stale) run("UPDATE wp_profiles SET status='disabled',employment_epoch=?,authz_version=authz_version+1,updated_at=? WHERE tenant_id=? AND person_id=?",
        epoch, iso(now()), tenant, id);
      run('INSERT INTO wp_offboarding(tenant_id,person_id,employment_epoch,detected_at,may_restore,receipt) VALUES(?,?,?,?,?,?)',
        tenant, id, epoch, detectedAt, Number(mayRestore), JSON.stringify(receipt));
      return receipt;
    });
  }
  function resolveBrowserSession(token) {
    if (!token) fail(401, 'SESSION_REQUIRED');
    const digest = hash(token);
    const p = one(
      `SELECT s.tenant_id,s.person_id FROM wp_sessions s JOIN wp_profiles p USING(tenant_id,person_id)
      WHERE s.token_hash=? AND s.expires_at>? AND s.revoked_at IS NULL AND p.status='active' AND s.authz_version=p.authz_version`,
      digest,
      now(),
    );
    const actor = p && tenantAllowed(p.tenant_id) && person(p.tenant_id, p.person_id);
    if (!actor) fail(401, 'SESSION_REVOKED');
    run('UPDATE wp_sessions SET last_seen_at=? WHERE token_hash=?', now(), digest);
    return actor;
  }
  function authorizeTargetPerson(actor, id = actor.personId, write = false) {
    if (id === actor.personId) return id;
    if (write || actor.role === 'employee') fail(403, 'SELF_ONLY');
    const target = person(actor.tenantId, id);
    if (!target || (actor.role === 'manager' && !actor.managedDepartments.includes(target.departmentId)))
      fail(403, 'OUT_OF_SCOPE');
    return id;
  }
  function visiblePersonIds(actor, department, team = false) {
    if (team && actor.role === 'employee') fail(403, 'TEAM_ACCESS_REQUIRED');
    if (department && actor.role === 'manager' && !actor.managedDepartments.includes(department))
      fail(403, 'OUT_OF_SCOPE');
    return all(
      "SELECT person_id,department_id FROM wp_profiles WHERE tenant_id=? AND status='active' ORDER BY person_id",
      actor.tenantId,
    )
      .filter(
        (p) =>
          (!department || p.department_id === department) &&
          (['boss', 'admin'].includes(actor.role) ||
            (actor.role === 'manager' && actor.managedDepartments.includes(p.department_id)) ||
            (!team && p.person_id === actor.personId)),
      )
      .map((p) => p.person_id);
  }
  async function exchange(input, headers) {
    const salesVerifier = salesBridge?.verifySession?.bind(salesBridge);
    const verify = input.source === 'sales' ? salesVerifier : (config.verifyGatewaySession ?? salesVerifier);
    if (!verify) fail(503, 'SESSION_VERIFIER_UNCONFIGURED');
    const verified = await verify(input, headers);
    if (!verified || verified.active === false || !tenantAllowed(verified.tenantId))
      fail(401, 'INVALID_UPSTREAM_SESSION');
    const id =
      verified.personId ??
      one(
        'SELECT person_id FROM wp_identities WHERE tenant_id=? AND provider=? AND app_id=? AND subject=?',
        verified.tenantId,
        verified.provider ?? '',
        verified.appId ?? '',
        verified.subject ?? '',
      )?.person_id;
    if (!id) fail(401, 'INVALID_UPSTREAM_SESSION');
    const epoch = verified.employmentEpoch ?? 0;
    if (!validEpoch(epoch)) fail(401, 'INVALID_UPSTREAM_SESSION');
    const last = latestOffboarding(verified.tenantId, id);
    const profile = localProfile(verified.tenantId, id);
    if (epoch <= (last?.employment_epoch ?? -1) || epoch < (profile?.employment_epoch ?? 0)) fail(403, 'OFFBOARDED_EMPLOYEE');
    if (profile && epoch > profile.employment_epoch) {
      transaction(() => {
        revokeCredentials(verified.tenantId, id);
        const status = last?.may_restore && last.employment_epoch === profile.employment_epoch ? 'active' : profile.status;
        run('UPDATE wp_profiles SET status=?,employment_epoch=?,authz_version=authz_version+1,updated_at=? WHERE tenant_id=? AND person_id=?',
          status, epoch, iso(now()), verified.tenantId, id);
      });
    } else if (!profile && last) {
      const configured = config.profiles?.find(row => row.tenantId === verified.tenantId && row.personId === id);
      if (configured) provision({ ...configured, employmentEpoch: epoch });
    }
    return issue(verified.tenantId, id);
  }
  const oauth = config.oauth ?? {};
  function start(next) {
    if (!oauth.appId || !oauth.redirectUri) fail(503, 'OAUTH_UNCONFIGURED');
    const state = secret(),
      verifier = secret();
    const safe = typeof next === 'string' && /^\/work-pulse(?:\/[A-Za-z0-9/_-]*)?$/.test(next) ? next : '/work-pulse';
    run('DELETE FROM wp_oauth_states WHERE expires_at<=?', now());
    run(
      'INSERT INTO wp_oauth_states(state_hash,pkce_verifier,redirect_next,expires_at) VALUES(?,?,?,?)',
      hash(state),
      verifier,
      safe,
      now() + 600000,
    );
    const url = new URL(oauth.authorizeUrl ?? 'https://accounts.feishu.cn/open-apis/authen/v1/authorize');
    url.search = new URLSearchParams({
      client_id: oauth.appId,
      response_type: 'code',
      redirect_uri: oauth.redirectUri,
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    return { state, url: url.href };
  }
  async function callback({ state, code }, browserState) {
    if (!state || state !== browserState || !code) fail(401, 'INVALID_OAUTH_STATE');
    const flow = one(
      `UPDATE wp_oauth_states SET consumed_at=? WHERE state_hash=? AND consumed_at IS NULL AND expires_at>?
      RETURNING pkce_verifier,redirect_next`,
      now(),
      hash(state),
      now(),
    );
    if (!flow) fail(401, 'INVALID_OAUTH_STATE');
    let identity;
    if (feishuApi?.exchangeOAuth) {
      identity = await feishuApi.exchangeOAuth({
        code,
        codeVerifier: flow.pkce_verifier,
        redirectUri: oauth.redirectUri,
        appId: oauth.appId,
      });
    } else {
      const request = async (path, options) => {
        const response = await fetch('https://open.feishu.cn/open-apis/authen/' + path, {
          ...options,
          signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) fail(401, 'OAUTH_EXCHANGE_FAILED');
        const body = await response.json();
        if (body.code || body.error) fail(401, 'OAUTH_EXCHANGE_FAILED');
        return body;
      };
      const token = await request('v2/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: oauth.appId,
          client_secret: oauth.appSecret,
          redirect_uri: oauth.redirectUri,
          code_verifier: flow.pkce_verifier,
          code,
        }),
      });
      if (!token.access_token) fail(401, 'OAUTH_EXCHANGE_FAILED');
      const { data } = await request('v1/user_info', { headers: { Authorization: 'Bearer ' + token.access_token } });
      identity = { tenantId: data?.tenant_key, subject: data?.open_id };
    }
    if (!identity || !tenantAllowed(identity.tenantId) || !identity.subject || identity.active === false)
      fail(403, 'OAUTH_IDENTITY_DENIED');
    const binding = one(
      "SELECT person_id FROM wp_identities WHERE tenant_id=? AND provider='feishu' AND app_id=? AND subject=?",
      identity.tenantId,
      oauth.appId,
      identity.subject,
    );
    if (!binding) fail(403, 'OAUTH_IDENTITY_DENIED');
    return { ...issue(identity.tenantId, binding.person_id), next: flow.redirect_next };
  }
  return {
    provision,
    person,
    issue,
    exchange,
    offboard,
    resolveBrowserSession,
    authorizeTargetPerson,
    visiblePersonIds,
    start,
    callback,
    revoke: (token) => run('UPDATE wp_sessions SET revoked_at=? WHERE token_hash=?', now(), hash(token)),
  };
}
