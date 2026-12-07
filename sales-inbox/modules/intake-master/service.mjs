import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RequestError } from '../../core/request-error.mjs';
import { createFeishuApi } from '../../feishu-api.mjs';
import { createWeComCallback, decryptWeComCallback } from '../../wecom-callback.mjs';
import { createWeComContactApi } from '../../wecom-contact-api.mjs';
import { relationKey, validWeComId, WECOM_DELETE_TRANSFER_SOURCE } from '../shared/contracts.mjs';
import { openIntakeDatabase } from './schema.mjs';
import { createIntakeStore } from './store.mjs';
import { createIntakePublisher, isFeishuWrite } from './publisher.mjs';

// Standalone deployments can store env:NAME references. Hosts can inject their own unsealer.
function environmentSecret(reference) {
  const name = /^env:([A-Za-z_][A-Za-z_0-9]*)$/.exec(reference)?.[1];
  if (!name || !process.env[name]) throw new RequestError(503, '未配置主体密钥');
  return process.env[name];
}

export function createIntakeMasterService({ dataDir = 'data', dbFile = join(dataDir, 'intake-master.sqlite'),
  fetchImpl = fetch, createWeComApi, createFeishuClient, forwardDirectoryEvent, isUniquePublisher,
  requestIntervalMs = 100, decryptSecret = environmentSecret, now = Date.now, logger = console } = {}) {
  if (dbFile !== ':memory:') mkdirSync(dirname(dbFile), { recursive: true });
  const db = openIntakeDatabase(dbFile);
  const store = createIntakeStore(db, { now });
  async function feishuFor(corp, { beforeRequest }) {
    const client = createFeishuApi({ appId: corp.feishu_app_id, now,
      appSecret: await decryptSecret(corp.feishu_app_secret_enc, corp.corp_id),
      async fetchImpl(url, options) {
        await beforeRequest(isFeishuWrite(new URL(url).pathname, options?.method));
        return fetchImpl(url, options);
      },
    });
    return { authorized: client.authorized, guardsTransport: true };
  }
  const publisher = createIntakePublisher({ store, now, logger, isUniquePublisher,
    createFeishuClient: createFeishuClient ?? feishuFor });
  const members = new Map();
  const clients = new Map();
  const scans = new Map();
  const nextPoll = new Map();
  const failures = new Map();
  let timer, forwarding, publishing;

  async function apiFor(corp) {
    const previous = clients.get(corp.corp_id);
    if (previous && previous.corp === corp.secret_enc && previous.agent === corp.agent_id) return previous.api;
    const api = createWeComApi ? await createWeComApi(corp) :
      createWeComContactApi({ corpId: corp.corp_id, secret: await decryptSecret(corp.secret_enc, corp.corp_id) }, { fetchImpl, now });
    let nextRequestAt = 0;
    async function throttled(method, ...args) {
      const delay = nextRequestAt - Date.now();
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
      nextRequestAt = Date.now() + requestIntervalMs;
      return api[method](...args);
    }
    const limited = { get: (...args) => throttled('get', ...args), detail: id => throttled('detail', id) };
    clients.set(corp.corp_id, { corp: corp.secret_enc, agent: corp.agent_id, api: limited });
    return limited;
  }

  async function memberInfo(api, corpId, userId) {
    const key = corpId + ':' + userId;
    const cached = members.get(key);
    if (cached && cached.until > now()) return cached.profile;
    let followNameSnapshot = userId;
    let deptName;
    try {
      const user = await api.get('/user/get', { userid: userId });
      followNameSnapshot = user.name?.trim() || userId;
      const department = user.main_department || user.department?.[0];
      if (department) deptName = (await api.get('/department/get', { id: department })).department?.name;
    } catch (error) {
      // A contact-only application can lack permanent directory or department permissions.
      if (![48002, 301002, 60011].includes(error.code)) throw error;
    }
    const profile = { followNameSnapshot, deptName };
    for (const [id, entry] of members) if (entry.until <= now()) members.delete(id);
    if (!members.has(key) && members.size >= 500) members.delete(members.keys().next().value);
    members.set(key, { until: now() + 30 * 60_000, profile });
    return profile;
  }

  async function addedDetails(api, corpId, externalId, userId, requireTime) {
    const detail = await api.detail(externalId);
    const profile = await memberInfo(api, corpId, userId);
    const follow = detail?.follows?.find(f => f.userid === userId);
    const seconds = Number(follow?.createtime);
    const enteredAt = Number.isSafeInteger(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : undefined;
    if (requireTime && !enteredAt) throw new Error('轮询未取得该跟进关系的添加时间');
    return { ...profile, remark: follow?.remark, customerName: detail?.name, enteredAt, addWay: follow?.add_way, stateCode: follow?.state || detail?.state };
  }

  async function handleWeComCallback(request, pathCorpId) {
    const corp = pathCorpId === undefined ? store.getDefaultCorp() : store.getCorp(pathCorpId);
    if (!corp || corp.status !== 'active') throw new RequestError(404, '未找到启用的主体');
    const corpId = corp.corp_id;
    const callback = { enabled: true, token: await decryptSecret(corp.callback_token_enc, corpId),
      encodingAESKey: await decryptSecret(corp.aes_key_enc, corpId) };
    if (!/^[A-Za-z0-9]{1,32}$/.test(callback.token || '') || !/^[A-Za-z0-9+/]{43}$/.test(callback.encodingAESKey || '')) {
      throw new RequestError(503, '企微回调配置不完整');
    }
    if (request.method === 'GET') {
      const query = new URL(request.url).searchParams;
      return new Response(decryptWeComCallback(query, query.get('echostr'), { ...callback, corpId }, now()));
    }
    // The shared handler verifies ReceiveId and ToUserName and derives the legacy replay key.
    let event;
    const parse = createWeComCallback({ now, readConfig: () => ({ corpId, intake: { callback } }), enqueue: e => { event = e; } });
    const ack = await parse(request);
    if (!event) return ack;
    const { id, memberId, externalId, occurred, source } = event;
    if (event.type === 'delete_user') {
      store.enqueueDirectoryEvent({ eventId: id, corpId, eventType: event.type, memberId, occurred, payload: event });
      void drainDirectoryQueue().catch(error => logger.warn?.('离职事件转发失败', error.message));
      return ack;
    }
    const type = { edit_external_contact: 'profile_edit', add_external_contact: 'added', del_follow_user: 'deleted_by_customer', transfer_fail: 'transfer_fail',
      del_external_contact: source === WECOM_DELETE_TRANSFER_SOURCE ? 'transfer_deleted' : 'deleted_by_staff' }[event.type];
    if (!type) return ack;
    store.recordRelationEvent({ eventKey: id, corpId, externalId, followUserId: memberId, type, source,
      needsEnrichment: type === 'added' || type === 'profile_edit', customerName: event.name,
      stateCode: event.state, occurredAt: occurred * 1000 });
    return ack;
  }

  async function scan(corpId) {
    const corp = store.getCorp(corpId);
    if (corp?.status !== 'active') throw new Error('未找到启用的主体');
    const start = store.watermark();
    const api = await apiFor(corp);
    const directory = await api.get('/externalcontact/get_follow_user_list');
    if (!Array.isArray(directory.follow_user) || !directory.follow_user.every(validWeComId)) throw new Error('企微成员列表不完整');
    const seen = new Set();
    const additions = [];
    for (const user of new Set(directory.follow_user)) {
      const list = await api.get('/externalcontact/list', { userid: user });
      // WeCom can omit the repeated external_userid field for an empty list.
      const ids = list.external_userid === undefined ? [] : list.external_userid;
      if (!Array.isArray(ids) || !ids.every(validWeComId) || list.next_cursor) throw new Error('企微客户列表不完整');
      for (const externalId of new Set(ids)) {
        const key = relationKey(corpId, externalId, user);
        seen.add(key);
        const prev = store.getRelation(corpId, externalId, user);
        if (prev?.friend_status === 'active') continue;
        const details = await addedDetails(api, corpId, externalId, user, true);
        if (prev?.deleted_at && details.enteredAt <= prev.deleted_at) continue;
        additions.push({ ...details, eventKey: 'poll:' + key + ':' + (prev?.relation_epoch ?? 0) + ':' + details.enteredAt,
          type: 'added', corpId, externalId, followUserId: user, occurredAt: prev ? now() : details.enteredAt });
      }
    }
    store.finishScan(corpId, start, seen, additions);
    return { observed: seen.size };
  }
  async function enrich(corpId) {
    const rows = store.pendingEnrichment(corpId);
    if (!rows.length) return;
    const corp = store.getCorp(corpId);
    if (corp?.status !== 'active') return;
    const api = await apiFor(corp);
    let failure;
    for (const row of rows) {
      try {
        const details = await addedDetails(api, corpId, row.external_userid, row.follow_userid, false);
        store.applyEnrichment(row, details);
      } catch (error) { failure = error; }
    }
    if (failure) throw failure;
  }

  function batch(id, scanFirst) {
    const active = scans.get(id);
    if (active) {
      if (scanFirst && !active.scanFirst) return active.promise.then(() => batch(id, true));
      return active.promise;
    }
    if (failures.get(id)?.nextPollAllowedAt > now()) return Promise.resolve({ deferred: true });
    const promise = (async () => {
      const result = scanFirst && await scan(id);
      await enrich(id);
      failures.delete(id);
      return result;
    })().catch(error => {
      const consecutiveFailures = (failures.get(id)?.consecutiveFailures || 0) + 1;
      failures.set(id, { consecutiveFailures, nextPollAllowedAt: now() + Math.min(600_000, 1000 * 2 ** Math.min(10, consecutiveFailures - 1)) });
      throw error;
    }).finally(() => scans.delete(id));
    scans.set(id, { scanFirst, promise });
    return promise;
  }
  const pollCorp = id => batch(id, true);
  const enrichPending = id => id === undefined
    ? Promise.all(store.listCorps({ activeOnly: true }).map(corp => batch(corp.corp_id, false))) : batch(id, false);

  function drainDirectoryQueue(limit = 50) {
    forwarding ??= (async () => {
      if (!forwardDirectoryEvent) return;
      for (const row of store.listDueDirectoryEvents(limit)) {
        try {
          const result = await forwardDirectoryEvent({ ...JSON.parse(row.payload_json), id: row.event_id, type: row.event_type,
            eventId: row.event_id, eventType: row.event_type, userid: row.member_id, occurredAt: row.occurred,
            corpId: row.corp_id, memberId: row.member_id, occurred: row.occurred });
          if (result === false || result?.ok === false) throw new Error('宿主未确认离职事件');
          store.markDirectoryEvent(row.event_id, { ok: true });
        } catch (error) {
          store.markDirectoryEvent(row.event_id, { ok: false, error: error.message });
        }
      }
    })().finally(() => { forwarding = undefined; });
    return forwarding;
  }

  function tick() {
    const warn = error => logger.warn?.('客资后台任务失败', error.message);
    if (!publishing) publishing = publisher.drain().catch(warn).finally(() => { publishing = undefined; });
    if (!forwarding) void drainDirectoryQueue().catch(warn);
    for (const corp of store.listCorps({ activeOnly: true })) {
      const id = corp.corp_id;
      if (scans.has(id) || nextPoll.get(id) > now()) continue;
      nextPoll.set(id, now() + corp.poll_interval_sec * 1000);
      void pollCorp(id).catch(warn);
    }
  }
  function start() { timer ??= setInterval(tick, 1000).unref(); }
  async function close() {
    clearInterval(timer);
    await Promise.allSettled([publishing, forwarding, ...Array.from(scans.values(), entry => entry.promise)]);
    db.close();
  }
  return { store, publisher, handleWeComCallback, pollCorp, enrichPending, drainDirectoryQueue, drainHostForwardQueue: drainDirectoryQueue,
    hasForwarder: () => typeof forwardDirectoryEvent === 'function',
    setForwarder(handler) { forwardDirectoryEvent = handler; }, health: store.health, start, close };
}
