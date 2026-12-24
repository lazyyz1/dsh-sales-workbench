import { createHash, createHmac, randomBytes } from 'node:crypto';
import { actorContext, can } from '../../core/authorization.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { activeStreamsFor } from './active-streams.mjs';

const hash = token => createHash('sha256').update(token).digest('hex');
const validToken = token => typeof token === 'string' && /^dsh_m_[A-Za-z0-9_-]{43}$/.test(token);
const validBinding = id => Number.isSafeInteger(id) && id > 0;
const pcTtlMs = 2 * 60 * 60 * 1000;
const deny = (status, code, message) => { throw new RequestError(status, message, { code }); };
const invalid = () => deny(401, 'MOBILE_SESSION_INVALID', '请重新登录手机工作台');
const bindingRevoked = () => deny(403, 'MOBILE_BINDING_REVOKED', '企微账号的绑定已失效');
const denialMessage = {
  MOBILE_BINDING_REVOKED: '企微账号的绑定已失效',
  MOBILE_PERSON_INACTIVE: '员工未在职或已停用',
  MOBILE_SALES_REVOKED: '销售岗位已撤销',
  MOBILE_ACCESS_REVOKED: '员工授权已变化',
};

function abortAfterCommit(storage, filter, reason) {
  storage.afterCommit(() => activeStreamsFor(storage).abort(filter, reason));
}

// Called inside the same transaction that removes the Feishu team session.
export function revokePcMobileSessions(storage, personId, pcSessionKey, reason = 'MOBILE_LOGOUT') {
  storage.doc('sales-accounts').update(personId, row => {
    const linked = row?.mobileSessions?.filter(s => s.origin === 'pc' && s.pcSessionKey === pcSessionKey);
    if (!linked?.length) return;
    for (const { tokenHash } of linked) abortAfterCommit(storage, { personId, tokenHash }, reason);
    return { ...row, mobileSessions: row.mobileSessions.filter(s => !linked.includes(s)) };
  });
}

// 人员管理也调用此入口，不依赖登录服务或 HTTP 路由已装配。
export function revokeMobilePerson(storage, personId, { bindingId } = {}, reason = 'MOBILE_ACCESS_REVOKED') {
  if (!personId || (bindingId !== undefined && !validBinding(bindingId))) throw new TypeError('无效的撤权范围');
  const code = bindingId === undefined ? reason : 'MOBILE_BINDING_REVOKED';
  return storage.transaction(() => {
    storage.read(db => {
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='coach_chat_turns'").get()) {
        db.prepare('DELETE FROM coach_chat_turns WHERE person_id=? AND (? IS NULL OR binding_id=?)')
          .run(personId, bindingId ?? null, bindingId ?? null);
      }
    });
    // 发码后尚未换出的会话也在撤权范围内，避免恢复岗位后旧码重新生效。
    storage.read(db => db.prepare(`UPDATE mobile_one_time SET payload=json_set(payload, '$.denial', ?)
      WHERE kind='exchange' AND payload->>'$.personId'=? AND (? IS NULL OR payload->>'$.bindingId'=?)
        AND payload->>'$.denial' IS NULL`).run(code, personId, bindingId ?? null, bindingId ?? null));
    storage.doc('sales-accounts').update(personId, row => {
      if (!row?.mobileSessions?.length) return;
      const removed = row.mobileSessions.filter(s => bindingId === undefined || s.bindingId === bindingId);
      if (!removed.length) return;
      // 删除授权后仍能给原 token 返回 403。拒绝记录不含身份，不能用于登录。
      storage.read(db => {
        const record = db.prepare('INSERT OR REPLACE INTO mobile_session_denials VALUES (?,?,?)');
        for (const s of removed) record.run(s.tokenHash, s.expiresAt, code);
      });
      return { ...row, mobileSessions: row.mobileSessions.filter(s => !removed.includes(s)) };
    });
    const filter = bindingId === undefined ? { personId } : { personId, bindingId };
    abortAfterCommit(storage, filter, code);
  });
}

export function createMobileSessions({ storage, accounts, now = Date.now, ttlMs = 12 * 60 * 60 * 1000 }) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new RangeError('ttlMs 必须是正整数');
  const records = storage.doc('sales-accounts');
  const indexedPerson = key => storage.read(db =>
    db.prepare('SELECT person_id FROM mobile_session_index WHERE token_hash=?').get(key)?.person_id);

  function verifiedBinding(personId, { bindingId, corpId, userId }, issuing) {
    // 签发可以按回调的企业和成员定位，续验必须同时匹配签发时的三个字段。
    if (bindingId !== null && !validBinding(bindingId)) bindingRevoked();
    if ([corpId, userId].some(v => v !== null && (typeof v !== 'string' || !v))) bindingRevoked();
    if (!bindingId && !(issuing && corpId && userId)) bindingRevoked();
    if (!issuing && (!corpId || !userId)) bindingRevoked();
    const binding = storage.read(db => db.prepare(`SELECT id AS bindingId, corp_id AS corpId, user_id AS userId
      FROM employee_wecom_accounts WHERE employee_id=$personId AND status='active' AND binding_status='verified'
        AND ($bindingId IS NULL OR id=$bindingId) AND ($corpId IS NULL OR corp_id=$corpId)
        AND ($userId IS NULL OR user_id=$userId)`).get({ personId, bindingId, corpId, userId }));
    if (!binding) bindingRevoked();
    return binding;
  }

  function requireSalesRole(person) {
    if (!accounts.officeRolesFor(person).sales) deny(403, 'MOBILE_SALES_REVOKED', '销售岗位已撤销');
  }

  function authorize(personId, identity, assertCurrent, issuing = false) {
    const person = accounts.directory.get(personId);
    if (person?.status !== 'active') deny(403, 'MOBILE_PERSON_INACTIVE', '员工未在职或已停用');
    const boss = identity.sessionKind === 'boss_feishu';
    const summary = boss && !identity.salesView && person.sales_removed && accounts.boardSummaryOnly?.(person);
    if (person.sales_removed && !summary) deny(403, 'MOBILE_SALES_REVOKED', '销售岗位已撤销');
    const pcOnly = identity.origin === 'pc' && identity.sessionKind === 'sales_pc';
    const feishuSales = !identity.origin && identity.sessionKind === 'sales_feishu';
    if (!boss && !pcOnly && !feishuSales && identity.sessionKind !== 'sales_wecom') invalid();
    const roles = identity.salesView ? ['sales'] : boss ? accounts.boardRolesFor(person) : accounts.rolesFor(person);
    const baseActor = actorContext(personId, roles, assertCurrent, {
      tenantId: person.feishu_tenant, teamIds: accounts.directory.access(personId).teamIds,
      teamsFor: id => accounts.directory.access(id).teamIds,
    });
    const boardPermission = p => p === 'boss:board' || p === 'sales:board:read';
    const actor = boss ? Object.freeze({ ...baseActor, sessionKind: identity.sessionKind,
      ...(summary && { boardSummaryOnly:true, scopeOf: p => boardPermission(p) ? baseActor.scopeOf(p) : undefined }),
      permissions: Object.freeze(baseActor.permissions.filter(p => summary ? boardPermission(p) : p !== 'customers:write')) }) : baseActor;
    let binding;
    if (boss) {
      if (!can(actor, 'boss:board') || !can(actor, 'sales:board:read')) deny(403, 'MOBILE_BOARD_FORBIDDEN', '销售看板权限已撤销');
    } else {
      requireSalesRole(person);
      const state = accounts.receptionState?.(person) ?? 'disabled';
      if (feishuSales) {
        // A phone without a verified reception number has no corporate, member or binding claim.
        if (state === 'disabled' || state === 'exempt' || (issuing && !['missing', 'conflict'].includes(state))) {
          deny(403, 'MOBILE_ACCESS_REVOKED', '接待资格已变化，请重新用飞书登录');
        }
      } else if (!pcOnly) {
        if (!['disabled', 'ready'].includes(accounts.protectedReceptionState?.(person) ?? state)) bindingRevoked();
        binding = verifiedBinding(personId, identity, issuing);
      }
    }
    const credentialEpoch = accounts.credentialEpoch(personId, { mobile: true });
    return { person, actor, binding, salesEpoch: person.sales_epoch, credentialEpoch };
  }

  function issuanceGrant(personId, options) {
    const { sessionKind, bindingId = null, corpId = null, userId = null } = options ?? {};
    const pc = options?.origin === 'pc';
    if (typeof personId !== 'string' || !personId || !(['sales_wecom', 'boss_feishu'].includes(sessionKind) ||
        pc && sessionKind === 'sales_pc' || !pc && sessionKind === 'sales_feishu') ||
        (sessionKind !== 'sales_wecom' && [bindingId, corpId, userId].some(v => v !== null))) {
      deny(400, 'MOBILE_SESSION_ARGUMENT', '手机会话类型或参数无效');
    }
    const identity = { sessionKind, bindingId, corpId, userId, ...(pc && { origin: 'pc', salesView: Boolean(options.salesView) }) };
    const { salesEpoch, credentialEpoch, binding, actor } = authorize(personId, identity, undefined, true);
    return { ...identity, ...binding, salesEpoch, credentialEpoch, ...(actor.boardSummaryOnly && { boardSummaryOnly:true }) };
  }

  function checkEpochs(saved, current) {
    if (saved.salesEpoch !== current.salesEpoch) deny(403, 'MOBILE_SALES_REVOKED', '销售岗位授权已变化');
    if (saved.credentialEpoch !== current.credentialEpoch) deny(403, 'MOBILE_CREDENTIAL_REVOKED', '登录凭据已撤销');
    if (Boolean(saved.boardSummaryOnly) !== Boolean(current.boardSummaryOnly))
      deny(403, 'MOBILE_ACCESS_REVOKED', '看板范围已变化，请重新登录');
  }

  // 后台任务不保存登录令牌，也不延长会话。每次执行重新读取人员、岗位、绑定和撤权版本。
  function authorizeSalesTask(personId, grant) {
    const session = { ...grant, sessionKind: 'sales_wecom' };
    const current = authorize(personId, session);
    checkEpochs(session, current);
    return { actor: current.actor, person: current.person, session };
  }

  function issue(personId, options, expected) {
    return storage.transaction(() => {
      const grant = issuanceGrant(personId, options);
      if (expected) checkEpochs(expected, grant);
      const pc = options.origin === 'pc';
      const issuedAt = now();
      let nonce, token;
      if (pc) {
        const parent = accounts.activeTeamLogin(personId, options.pcSessionKey);
        if (!parent || Boolean(parent.session.salesView) !== grant.salesView ||
            (grant.boardSummaryOnly && (parent.session.salesEpoch ?? 0) !== grant.salesEpoch) ||
            typeof options.parentToken !== 'string' || hash(options.parentToken) !== options.pcSessionKey) invalid();
        // The random HttpOnly parent cookie is the HMAC key. Neither bearer is stored in SQLite.
        const derive = salt => 'dsh_m_' + createHmac('sha256', options.parentToken).update('pc-mobile-v1:' + salt).digest('base64url');
        const reusable = parent.account.mobileSessions?.find(s => s.pcSessionKey === options.pcSessionKey &&
          // 剩余不足 10 分钟就新签：电脑端在剩 2 分钟时会来换票，复用快到期的票只会让它反复来换
          s.nonce && s.expiresAt - issuedAt > 10 * 60_000 && s.boardSummaryOnly === grant.boardSummaryOnly &&
          Object.keys(grant).every(k => s[k] === grant[k]));
        if (reusable) return { token: derive(reusable.nonce), expiresAt: reusable.expiresAt };
        const limits = storage.doc('pc-mobile-issuance');
        limits.update(personId, previous => {
          const window = previous?.until > issuedAt ? previous : { until: issuedAt + 3600_000, count: 0 };
          if (window.count >= 30) deny(429, 'RATE_LIMITED', '签发过于频繁，请稍后重试');
          return { ...window, count: window.count + 1 };
        });
        nonce = randomBytes(32).toString('base64url');
        token = derive(nonce);
      } else {
        token = 'dsh_m_' + randomBytes(32).toString('base64url');
      }
      const expiresAt = issuedAt + (pc ? pcTtlMs : ttlMs);
      storage.read(db => db.prepare('DELETE FROM mobile_session_denials WHERE expires_at <= ?').run(issuedAt));
      const session = { tokenHash: hash(token), ...grant, issuedAt, expiresAt,
        ...(pc && { nonce, pcSessionKey: options.pcSessionKey }) };
      records.update(personId, row => {
        const previous = row?.mobileSessions ?? [];
        const live = previous.filter(s => s.expiresAt > issuedAt);
        const sameOrigin = s => (s.origin === 'pc') === pc;
        const keepSame = live.filter(sameOrigin).slice(pc ? -1 : -7);
        const keep = live.filter(s => !sameOrigin(s) || keepSame.includes(s));
        for (const s of previous) {
          if (!keep.includes(s)) abortAfterCommit(storage, { personId, tokenHash: s.tokenHash },
            s.expiresAt <= issuedAt ? 'MOBILE_SESSION_EXPIRED' : 'MOBILE_SESSION_EVICTED');
        }
        return { ...row, mobileSessions: [...keep, session] };
      });
      return { token, expiresAt };
    });
  }

  function verifyHash(key) {
    const personId = indexedPerson(key);
    const session = personId && records.get(personId)?.mobileSessions?.find(s => s.tokenHash === key);
    if (!session) {
      const denial = storage.read(db => db.prepare('SELECT code FROM mobile_session_denials WHERE token_hash=? AND expires_at>?').get(key, now()));
      if (denial) deny(403, denial.code, denialMessage[denial.code]);
      invalid();
    }
    if (!(session.expiresAt > now())) deny(401, 'MOBILE_SESSION_EXPIRED', '手机会话已过期');
    if (session.origin === 'pc') {
      const parent = accounts.activeTeamLogin(personId, session.pcSessionKey);
      if (!parent || Boolean(session.salesView) !== Boolean(parent.session.salesView) ||
          (session.boardSummaryOnly && (parent.session.salesEpoch ?? 0) !== session.salesEpoch)) invalid();
    }
    const { person, actor, salesEpoch, credentialEpoch } = authorize(personId, session, () => {
      const current = inspect(key);
      if (JSON.stringify(current.actor.roles) !== JSON.stringify(actor.roles) ||
          JSON.stringify(current.actor.teamIds) !== JSON.stringify(actor.teamIds) || current.actor.tenantId !== actor.tenantId) {
        deny(403, 'MOBILE_ACCESS_REVOKED', '员工授权已变化');
      }
      return personId;
    });
    checkEpochs(session, { salesEpoch, credentialEpoch, boardSummaryOnly:actor.boardSummaryOnly });
    return { person, session, actor };
  }

  function inspect(key) {
    // 多次查询在同一快照内完成。写入前的 assertCurrent 直接复用当前写事务。
    return storage.read(db => storage.runOn(db, () => {
      if (db.isTransaction) return verifyHash(key);
      db.exec('BEGIN');
      try { return verifyHash(key); } finally { db.exec('ROLLBACK'); }
    }));
  }

  function verify(token) {
    if (!validToken(token)) invalid();
    return inspect(hash(token));
  }

  function revoke(token) {
    if (!validToken(token)) return;
    const tokenHash = hash(token);
    storage.transaction(() => {
      const personId = indexedPerson(tokenHash);
      if (!personId) {
        storage.read(db => db.prepare('DELETE FROM mobile_session_denials WHERE token_hash=?').run(tokenHash));
        return;
      }
      records.update(personId, row => ({ ...row, mobileSessions: row.mobileSessions.filter(s => s.tokenHash !== tokenHash) }));
      abortAfterCommit(storage, { personId, tokenHash }, 'MOBILE_LOGOUT');
    });
  }
  return { requireSalesRole, issuanceGrant, authorizeSalesTask, issue, verify, revoke, revokePerson: (id, options) => revokeMobilePerson(storage, id, options) };
}
