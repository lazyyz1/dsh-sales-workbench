import { createHash, randomBytes } from 'node:crypto';
import { businessFile } from './store/index.mjs';
import { createReviewData } from './communication-review.mjs';

const cookieName = 'sales_workbench';
const sessionSeconds = 8 * 60 * 60;
const hash = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(24).toString('base64url');
const noCache = { 'cache-control': 'no-store' };
const appIdentity = (row, appId) => row?.feishuByApp?.[appId] ?? (row?.feishu?.appId === appId ? row.feishu : null);

export function createSalesAccounts({ file, ownerFile, people }) {
  const { load, store, update, transaction } = createReviewData(file);
  const ownerData = ownerFile && businessFile(ownerFile);

  function members(records = load()) {
    const current = new Map(people().map(person => [person.id, person]));
    for (const [id, row] of Object.entries(records)) {
      if (id.startsWith('feishu-') && row.member?.name && !current.has(id)) {
        current.set(id, { id, name: row.member.name });
      }
    }
    return [...current.values()];
  }

  function list(appId) {
    const records = load();
    const owner = teamOwner();
    return members(records).map(person => {
      const row = records[person.id];
      const identity = appId ? appIdentity(row, appId) : row?.feishu;
      return { ...person, feishuBound: Boolean(identity), feishuName: identity?.name,
        role: identity && owner && owner.appId === appId && owner.openId === identity.openId ? 'owner' : 'sales' };
    });
  }

  function teamOwner() {
    return ownerData?.get('value') ?? null;
  }

  function setTeamOwner(id, appId, tenantKey) {
    if (!ownerFile || !appId || !tenantKey || typeof id !== 'string') return false;
    return transaction(() => {
      const records = load();
      const selected = members(records).find(person => person.id === id);
      const identity = selected && appIdentity(records[id], appId);
      if (id && !identity?.openId) return false;
      const value = identity ? { appId, tenantKey, openId: identity.openId } : null;
      ownerData.set('value', value);
      return true;
    });
  }

  function resolve(rawCookie) {
    const token = (rawCookie || '').split(';').map(value => value.trim())
      .find(value => value.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    if (!/^[A-Za-z0-9_-]{32}$/.test(token || '')) return null;
    const value = hash(token);
    const records = load();
    const now = Date.now();
    const person = members(records).find(item => records[item.id]?.sessions?.some(session => session.key === value && session.until > now));
    if (!person) return null;
    const account = records[person.id];
    const session = account.sessions.find(item => item.key === value && item.until > now);
    return { person, key: value, account, method: session.method, identity: session.identity };
  }

  function cookie(token, maxAge, secure) {
    return cookieName + '=' + token + '; Path=/sales; HttpOnly; SameSite=Strict; Max-Age=' + maxAge + (secure ? '; Secure' : '');
  }

  function teamSession(rawCookie, appId, tenantKey) {
    const session = resolve(rawCookie);
    const identity = session?.identity;
    if (!appId || !tenantKey || session?.method !== 'feishu' ||
        identity?.appId !== appId || identity?.tenantKey !== tenantKey ||
        appIdentity(session.account, appId)?.openId !== identity.openId) return null;
    const owner = teamOwner();
    const role = owner?.appId === appId && owner.tenantKey === tenantKey &&
      owner.openId === identity.openId ? 'owner' : 'sales';
    return { ...session, role };
  }

  function openSession(person, secure, identity) {
    const token = random();
    const now = Date.now();
    update(person.id, row => {
      const sessions = (row?.sessions || []).filter(session => session.until > now).slice(-7);
      return { ...row, sessions: [...sessions, { key: hash(token), until: now + sessionSeconds * 1000, method: 'feishu',
        identity: { appId: identity.appId, tenantKey: identity.tenantKey, openId: identity.openId } }] };
    });
    return Response.json({ person }, { headers: { ...noCache, 'set-cookie': cookie(token, sessionSeconds, secure) } });
  }

  function loginCompanyFeishu(identity, company, secure) {
    if (!company?.tenantKey || identity.tenantKey !== company.tenantKey) return null;
    return transaction(() => {
      const records = load();
      const available = members(records);
      let person = available.find(({ id }) => appIdentity(records[id], identity.appId)?.openId === identity.openId);
      if (person) {
        const row = records[person.id];
        const prior = appIdentity(row, identity.appId);
        if (prior.tenantKey !== identity.tenantKey) {
          const binding = { ...prior, tenantKey: identity.tenantKey };
          store(person.id, row.feishuByApp?.[identity.appId]
            ? { feishuByApp: { ...row.feishuByApp, [identity.appId]: binding } } : { feishu: binding });
        }
        return openSession(person, secure, identity);
      }

      // Carry over the verified existing identity across apps. Display names are never used for customer access.
      if (identity.unionId && identity.unionId === company.legacyIdentity?.unionId) {
        person = available.find(({ id }) => records[id]?.feishu?.openId === company.legacyIdentity.openId);
        if (person && appIdentity(records[person.id], identity.appId)) person = null;
      }
      const name = String(identity.name || '').trim().slice(0, 100) || '飞书用户';
      const newMember = !person;
      person ||= { id: 'feishu-' + hash(JSON.stringify([identity.tenantKey, identity.appId, identity.openId])).slice(0, 32), name };
      const row = records[person.id];
      const binding = { appId: identity.appId, openId: identity.openId, name, tenantKey: identity.tenantKey };
      store(person.id, {
        ...(newMember ? { member: { name } } : {}),
        ...(row?.feishu ? { feishuByApp: { ...row.feishuByApp, [identity.appId]: binding } } : { feishu: binding }),
      });
      return openSession(person, secure, identity);
    });
  }

  function linkWeCom(session, identity) {
    return transaction(() => {
      const id = session.person.id;
      const records = load();
      const row = records[id];
      if (!row?.sessions?.some(item => item.key === session.key && item.method === 'feishu' && item.until > Date.now())) return false;
      if (id.startsWith('wecom-') && id !== identity.ownerId) return false;
      if (row.wecom && row.wecom.ownerId !== identity.ownerId) return false;
      const ownedElsewhere = Object.entries(records).some(([other, record]) => other !== id &&
        (record.wecom?.ownerId === identity.ownerId || (other === identity.ownerId && record.feishu)));
      if (ownedElsewhere) return false;
      store(id, { wecom: identity });
      return true;
    });
  }

  function salesPerson(session, useWeCom) {
    const binding = useWeCom && session.account.wecom;
    if (!binding) return session.person;
    return people().find(person => person.id === binding.ownerId) || { id: binding.ownerId, name: binding.name };
  }

  function mappedMembers(corpId) {
    const records = load();
    const sales = new Map();
    for (const person of members(records)) {
      const wecom = records[person.id]?.wecom;
      if (!person.id.startsWith('feishu-') && (!wecom?.corpId || wecom.corpId !== corpId)) continue;
      const mapped = wecom?.corpId && wecom.corpId === corpId
        ? { id: wecom.ownerId, name: wecom.name } : person;
      if (!sales.has(mapped.id)) sales.set(mapped.id, mapped);
    }
    return [...sales.values()];
  }

  function logout(session, secure) {
    if (session) update(session.person.id, row => row && ({ ...row, sessions: row.sessions.filter(item => item.key !== session.key) }));
    return Response.json({ ok: true }, { headers: { ...noCache, 'set-cookie': cookie('', 0, secure) } });
  }

  const mappedWeComUserIds = corpId => Object.values(load()).filter(row => row.wecom?.corpId === corpId)
    .map(row => row.wecom.userId).filter(Boolean);

  function collectionMembers(tenant, corpId) {
    const records = load();
    const boss = teamOwner();
    return members(records).flatMap(person => {
      const row = records[person.id];
      if (boss?.tenantKey === tenant && boss.openId && appIdentity(row, boss.appId)?.openId === boss.openId) {
        return [{ employeeId: person.id, role: 'owner' }];
      }
      if (!row || ![row.feishu, ...Object.values(row.feishuByApp || {})].some(item => item?.tenantKey === tenant) &&
        !row.sessions?.some(item => item.identity?.tenantKey === tenant)) return [];
      const wecom = row.wecom?.corpId === corpId ? row.wecom : null;
      return [{ employeeId: person.id, name: person.name, ownerId: wecom?.ownerId || person.id, memberId: wecom?.userId || '' }];
    });
  }

  return { list, members, setTeamOwner, teamSession, loginCompanyFeishu, linkWeCom, salesPerson, mappedMembers, mappedWeComUserIds,
    collectionMembers, logout };
}

export function createSalesTeam({ accounts, leadsFor, ownedLeadsFor = leadsFor, daily, chatWorkspace, localWeCom, feishuLogin, companyIdentity,
  wecomLogin, masterConfigured = false, secure = false, notificationStatus, collectionStatus, transcriptionAvailable }) {
  const json = (value, status = 200) => Response.json(value, { status, headers: noCache });
  return async request => {
    const url = new URL(request.url);
    const host = request.headers.get('host') || url.host;
    const origin = request.headers.get('origin');
    if ((origin && origin !== url.protocol + '//' + host) || request.headers.get('sec-fetch-site') === 'cross-site') {
      return json({ error: '请在当前工作台内操作' }, 403);
    }
    const endpoint = url.pathname.split('/').at(-1);
    if (['feishu-start', 'feishu-poll'].includes(endpoint) && request.method === 'POST') {
      if (!feishuLogin) return json({ error: '飞书扫码登录尚未配置' }, 503);
      if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: '登录格式有误' }, 415);
      return feishuLogin.web(request, endpoint, secure);
    }
    const appId = await feishuLogin?.teamAppId?.();
    const session = accounts.teamSession(request.headers.get('cookie'), appId, companyIdentity?.()?.tenantKey);
    if (endpoint === 'logout' && request.method === 'POST') return accounts.logout(session, secure);
    if (!session) return json({ error: '请用公司的飞书账号扫码登录' }, 401);
    const setup = wecomLogin?.status(session);
    if (endpoint === 'wecom-status' && request.method === 'GET' && setup) return json(setup);
    if (endpoint === 'wecom-connection' && request.method === 'GET' && wecomLogin) return wecomLogin.checkConnection(session);
    if (request.method === 'POST' && wecomLogin) {
      if (endpoint === 'wecom-start') return wecomLogin.begin(session);
      if (endpoint === 'wecom-confirm') return wecomLogin.confirm(session);
    }
    const person = accounts.salesPerson(session, setup?.linked);
    if (session.role === 'sales' && person.id === 'manager') return json({ error: '销售账号身份无效' }, 403);
    const actor = session.role === 'owner' ? 'manager' : person.id;
    if (endpoint === 'customers' && request.method === 'GET') {
      const capabilities = { viewTeam: session.role === 'owner', uploadDaily: session.role === 'sales' };
      return json({ person: { ...person, role: session.role, feishuBound: true, capabilities },
        leads: leadsFor(actor), transcriptionAvailable, customerMaster: { configured: masterConfigured } });
    }
    if (endpoint === 'daily') return daily(request, actor);
    if (endpoint === 'chat') return chatWorkspace(request, actor, session.person.id);
    if (endpoint === 'local-wecom' && request.method === 'POST' && localWeCom) {
      return localWeCom.receive(request, actor, ownedLeadsFor);
    }
    if (endpoint === 'local-wecom-onboarding' && localWeCom) {
      return localWeCom.onboard(request, {
        tenant: session.identity?.tenantKey, employee: session.person.id, owner: actor, name: person.name,
      }, ownedLeadsFor);
    }
    if (endpoint === 'customer-claims' && localWeCom) {
      return localWeCom.claims(request, {
        tenant: session.identity?.tenantKey, employee: session.person.id, owner: actor, name: person.name,
      }, ownedLeadsFor);
    }
    if (endpoint === 'notification-status' && request.method === 'GET' && notificationStatus) {
      return actor === 'manager' ? json(await notificationStatus()) : json({ error: '请使用老板账号查看通知台账' }, 403);
    }
    if (endpoint === 'collection-status' && collectionStatus) {
      return collectionStatus.receive(request, {
        tenant: session.identity?.tenantKey, employee: session.person.id, owner: actor, name: person.name,
      });
    }
    return json({ error: '找不到此操作' }, 404);
  };
}
