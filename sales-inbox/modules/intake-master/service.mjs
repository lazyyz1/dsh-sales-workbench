import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RequestError } from '../../core/request-error.mjs';
import { createFeishuApi } from '../../feishu-api.mjs';
import { createWeComCallback, decryptWeComCallback } from '../../wecom-callback.mjs';
import { createWeComContactApi } from '../../wecom-contact-api.mjs';
import { relationKey, validWeComId, WECOM_DELETE_TRANSFER_SOURCE } from '../shared/contracts.mjs';
import { openIntakeDatabase } from './schema.mjs';
import { createIntakeStore } from './store.mjs';
import { createIntakePublisher } from './publisher.mjs';

// Standalone deployments can store env:NAME references. Hosts can inject their own unsealer.
function environmentSecret(reference) {
  const name = /^env:([A-Za-z_][A-Za-z_0-9]*)$/.exec(reference)?.[1];
  if (!name || !process.env[name]) throw new RequestError(503, '未配置主体密钥');
  return process.env[name];
}

export function createIntakeMasterService({ dataDir = 'data', dbFile = join(dataDir, 'intake-master.sqlite'),
  fetchImpl = fetch, createWeComApi, createFeishuClient, forwardDirectoryEvent, isUniquePublisher,
  decryptSecret = environmentSecret, now = Date.now, logger = console } = {}) {
  if (dbFile !== ':memory:') mkdirSync(dirname(dbFile), { recursive: true });
  const db = openIntakeDatabase(dbFile);
  const store = createIntakeStore(db, { now });
  const publisher = createIntakePublisher({ store, now, logger, isUniquePublisher,
    createFeishuClient: createFeishuClient ?? (async (corp, { beforeRequest }) => createFeishuApi({
      appId: corp.feishu_app_id, appSecret: await decryptSecret(corp.feishu_app_secret_enc, corp.corp_id), now,
      fetchImpl: async (...args) => { await beforeRequest(); return fetchImpl(...args); },
    })) });
  const members = new Map();
  const clients = new Map();
  const scans = new Map();
  const nextPoll = new Map();
  let timer, forwarding, publishing;

  async function apiFor(corp) {
    const previous = clients.get(corp.corp_id);
    if (previous?.corp === corp.secret_enc && previous.agent === corp.agent_id) return previous.api;
    const api = createWeComApi ? await createWeComApi(corp) :
      createWeComContactApi({ corpId: corp.corp_id, secret: await decryptSecret(corp.secret_enc, corp.corp_id) }, { fetchImpl, now });
    clients.set(corp.corp_id, { corp: corp.secret_enc, agent: corp.agent_id, api });
    return api;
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
    } catch {
      // A contact-only application can lack directory or department permissions.
    }
    const profile = { followNameSnapshot, deptName };
    members.set(key, { until: now() + 30 * 60_000, profile });
    return profile;
  }

  async function addedDetails(api, corpId, externalId, userId, requireTime) {
    const [detail, profile] = await Promise.all([
      api.detail(externalId).catch(error => {
        if (requireTime) throw error;
        return null;
      }), memberInfo(api, corpId, userId),
    ]);
    const follow = detail?.follows?.find(f => f.userid === userId);
    const seconds = Number(follow?.createtime);
    const enteredAt = Number.isSafeInteger(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : undefined;
    if (requireTime && !enteredAt) throw new Error('轮询未取得该跟进关系的添加时间');
    return { ...profile, customerName: detail?.name, enteredAt, addWay: follow?.add_way, stateCode: follow?.state || detail?.state };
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
      return ack;
    }
    const type = { add_external_contact: 'added', del_follow_user: 'deleted_by_customer', transfer_fail: 'transfer_fail',
      del_external_contact: source === WECOM_DELETE_TRANSFER_SOURCE ? 'transfer_deleted' : 'deleted_by_staff' }[event.type];
    if (!type) return ack;
    let details;
    if (type === 'added') {
      try { details = await addedDetails(await apiFor(corp), corpId, externalId, memberId, false); }
      catch { details = { followNameSnapshot: memberId }; }
    }
    store.recordRelationEvent({ ...details, eventKey: id, corpId, externalId, followUserId: memberId, type, source,
      stateCode: event.state || details?.stateCode, occurredAt: occurred * 1000 });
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
  function pollCorp(id) {
    if (!scans.has(id)) scans.set(id, scan(id).finally(() => scans.delete(id)));
    return scans.get(id);
  }

  function drainDirectoryQueue(limit = 50) {
    forwarding ??= (async () => {
      if (!forwardDirectoryEvent) return;
      for (const row of store.listDueDirectoryEvents(limit)) {
        try {
          const result = await forwardDirectoryEvent({ ...JSON.parse(row.payload_json), id: row.event_id, type: row.event_type,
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
    await Promise.allSettled([publishing, forwarding, ...scans.values()]);
    db.close();
  }
  return { store, publisher, handleWeComCallback, pollCorp, drainDirectoryQueue, health: store.health, start, close };
}
