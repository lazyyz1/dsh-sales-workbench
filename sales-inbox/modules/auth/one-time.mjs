import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { RequestError } from '../../core/request-error.mjs';

const home = '/sales/m/';
const base = 'https://mobile.invalid';
const digest = value => createHash('sha256').update(value).digest('hex');
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(value);

export function safeMobileNext(value) {
  if (typeof value !== 'string' || !value.startsWith(home) || value.length > 4096 || /%(?![0-9a-f]{2})/i.test(value)) return home;
  try {
    let decoded = value;
    for (let i = 0; i < 5; i++) {
      const path = decoded.split(/[?#]/, 1)[0];
      if (/[\\\x00-\x1f\x7f]/.test(decoded) || !path.startsWith(home) || /\/\/|(?:^|\/)\.{1,2}(?:\/|$)|[a-z][\w+.-]*:/i.test(path) ||
          /%(?:2f|3f|23)/i.test(path)) return home;
      if (!/%[0-9a-f]{2}/i.test(decoded)) {
        const url = new URL(value, base);
        return url.origin === base && url.pathname.startsWith(home) ? url.pathname + url.search + url.hash : home;
      }
      decoded = decodeURIComponent(decoded);
    }
  } catch { /* 无法明确解析的跳转统一回手机首页。 */ }
  return home;
}

export function mobileExchangeLocation(next, code) {
  const url = new URL(safeMobileNext(next), base);
  url.searchParams.set('code', code);
  return url.pathname + url.search + url.hash;
}

function invalid(kind) {
  throw new RequestError(401, '一次性凭据无效或已过期', {
    code: kind === 'exchange' ? 'EXCHANGE_CODE_INVALID' : 'BIND_TICKET_INVALID',
  });
}

export function createOneTime({ storage, accounts, sessions, now = Date.now }) {
  function save(kind, payload, ttlMs = 60_000) {
    const secret = randomBytes(32).toString('base64url');
    const at = now();
    storage.read(db => {
      db.prepare('DELETE FROM mobile_one_time WHERE expires_at <= ?').run(at);
      db.prepare('INSERT INTO mobile_one_time (digest, kind, expires_at, payload) VALUES (?, ?, ?, ?)')
        .run(digest(secret), kind, at + ttlMs, JSON.stringify(payload));
    });
    return secret;
  }

  function lookup(kind, secret, consume) {
    if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secret)) invalid(kind);
    const condition = ' WHERE digest=? AND kind=? AND expires_at>?';
    const row = storage.read(db => db.prepare(consume ? 'DELETE FROM mobile_one_time' + condition + ' RETURNING payload'
      : 'SELECT payload FROM mobile_one_time' + condition).get(digest(secret), kind, now()));
    if (!row) invalid(kind);
    return JSON.parse(row.payload);
  }

  function issueExchangeCode({ personId, next, ...identity }) {
    return storage.transaction(() => save('exchange', {
      personId, ...sessions.issuanceGrant(personId, identity), next: safeMobileNext(next),
    }));
  }

  function verifyBindGuard(payload, bindGuard) {
    if (!payload.bindGuardDigest) return;
    if (typeof bindGuard !== 'string' || !bindGuard) invalid('bind');
    const actual = Buffer.from(digest(bindGuard), 'hex');
    const expected = Buffer.from(payload.bindGuardDigest, 'hex');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) invalid('bind');
  }

  function issueBindTicket({ corpId, userId, next, bindGuardDigest }) {
    if (!validId(corpId) || !validId(userId)) throw new RequestError(400, '企微身份无效', { code: 'BIND_IDENTITY_INVALID' });
    return storage.transaction(() => save('bind', {
      corpId, userId, next: safeMobileNext(next),
      ...(typeof bindGuardDigest === 'string' && bindGuardDigest && { bindGuardDigest }),
    }));
  }

  function exchange(code) {
    const result = storage.transaction(() => {
      const grant = lookup('exchange', code, true);
      if (grant.denial) return new RequestError(403, '员工授权已变化', { code: grant.denial });
      let issued;
      try { issued = sessions.issue(grant.personId, grant, grant); }
      catch (error) {
        // 身份拒绝发生在签发写入前，保留本次消费。存储异常则整体回滚。
        if (error instanceof RequestError && error.status === 403) return error;
        throw error;
      }
      const person = accounts.directory.get(grant.personId);
      const receptionState = grant.sessionKind !== 'boss_feishu' && accounts.receptionState?.(person);
      return { ...issued, sessionKind: grant.sessionKind, person: { id: person.id, name: person.name },
        ...(grant.boardSummaryOnly && { boardSummaryOnly: true }),
        ...(receptionState && receptionState !== 'disabled' && { receptionState }) };
    });
    if (result instanceof RequestError) throw result;
    return result;
  }

  function startWecomFlow(flow, ttlMs) {
    return storage.transaction(() => save('wecom_flow', flow, ttlMs));
  }

  function consumeWecomFlow({ state, flowCookie }, origin) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(flowCookie)) return null;
    // 错配的 state 不消耗其他浏览器的流程，正确回调仅一个实例能领取。
    const row = storage.transaction(() => storage.read(db => db.prepare(`DELETE FROM mobile_one_time
      WHERE kind='wecom_flow' AND digest=? AND expires_at>? AND payload->>'$.state'=? AND payload->>'$.origin'=?
      RETURNING payload, expires_at`).get(digest(flowCookie), now(), state, origin)));
    return row ? { ...JSON.parse(row.payload), expiresAt: row.expires_at } : null;
  }

  return { issueExchangeCode, issueBindTicket, exchange, startWecomFlow, consumeWecomFlow,
    issueReceptionTicket: payload => storage.transaction(() => save('reception', payload)),
    consumeReceptionTicket: ticket => lookup('reception', ticket, true),
    peekBindTicket: (ticket, bindGuard) => {
      const payload = lookup('bind', ticket, false);
      verifyBindGuard(payload, bindGuard);
      return payload;
    },
    consumeBindTicket: (ticket, bindGuard) => storage.transaction(() => {
      const payload = lookup('bind', ticket, false);
      verifyBindGuard(payload, bindGuard);
      return lookup('bind', ticket, true);
    }) };
}
