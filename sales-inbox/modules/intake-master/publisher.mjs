import { HARD_CONSTRAINTS } from '../shared/contracts.mjs';
import { INTERNAL_TRANSFER_ADD_WAYS } from './store.mjs';

const fields = new Map([['客户编号', 1], ['客户', 1], ['负责销售', 1], ['从哪来', 1], ['渠道来源', 1],
  ['加好友时间', 5], ['好友状态', 1], ['流失时间', 5]]);
const labels = { active: '正常', deleted_by_customer: '客户单删', deleted_by_staff: '销售删除', transferred: '已转接' };
const ways = { 0: '未知来源', 1: '扫描二维码', 2: '搜索手机号', 3: '名片分享', 4: '群聊',
  5: '手机通讯录', 6: '微信联系人', 8: '第三方应用', 9: '搜索邮箱', 10: '视频号添加',
  11: '日程参与人添加', 12: '会议参与人添加', 13: '微信好友对应企微', 14: '智慧硬件客服',
  15: '上门服务客服', 16: '获客链接', 17: '定制开发添加', 18: '需求回复添加',
  21: '第三方售前客服', 22: '商务伙伴添加', 24: '接受好友申请', 201: '内部成员共享', 202: '管理员/负责人分配' };
export function isFeishuWrite(path, method = 'GET') {
  const endpoint = path.split('?')[0];
  return (method === 'POST' && /\/(records(?:\/batch_(?:create|update))?|im\/v1\/messages)$/.test(endpoint)) ||
    (method === 'PUT' && /\/records\/[^/]+$/.test(endpoint));
}

const way = n => ways[n] ?? '企微添加方式 ' + n;
const businessTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const plain = s => String(s ?? '').replace(/[<>\r\n]/g, ' ').trim().slice(0, 160);
const tablePath = (base, table) => '/bitable/v1/apps/' + encodeURIComponent(base) + '/tables/' + encodeURIComponent(table);
function recordId(id) {
  if (!/^rec[A-Za-z0-9_]+$/.test(id ?? '')) throw new Error('飞书未确认记录 ID');
  return id;
}

async function ensureTableColumns(feishu, base, table) {
  const path = tablePath(base, table) + '/fields';
  const present = new Set();
  const cursors = new Set();
  let cursor = '';
  do {
    const query = new URLSearchParams({ page_size: '100' });
    if (cursor) query.set('page_token', cursor);
    const { data } = await feishu(path + '?' + query);
    if (!Array.isArray(data?.items) || typeof data.has_more !== 'boolean') throw new Error('飞书字段列表不完整');
    for (const item of data.items) present.add(item.field_name);
    cursor = data.has_more && data.page_token;
    if (data.has_more && (!cursor || cursors.has(cursor))) throw new Error('飞书字段分页不完整');
    cursors.add(cursor);
  } while (cursor);
  for (const [name, type] of fields) {
    if (!present.has(name)) await feishu(path, { method: 'POST', payload: { field_name: name, type } });
  }
}

async function findRecord(feishu, path, customerId) {
  const { data } = await feishu(path + '/records/search?page_size=2', { method: 'POST', payload: {
    field_names: ['客户编号'], filter: { conjunction: 'and', conditions: [{ field_name: '客户编号', operator: 'is', value: [customerId] }] },
  } });
  const items = data?.items ?? (data?.total === 0 ? [] : null);
  if (!Array.isArray(items) || data.has_more !== false || items.length > 1) throw new Error('飞书客户编号查询结果不唯一或不完整');
  if (!items.length) return null;
  const value = items[0].fields?.['客户编号'];
  if ((Array.isArray(value) ? value.map(v => v.text).join('') : value) !== customerId) throw new Error('飞书客户编号不匹配');
  return recordId(items[0].record_id);
}

function notice(p, id) {
  const url = new URL('https://feishu.cn/base/' + encodeURIComponent(p.base));
  url.search = new URLSearchParams({ table: p.table, record: id });
  return [p.type === 're_added' ? '企微老客重加' : '企微新客添加', '加微时间　' + businessTime.format(new Date(p.enteredAt)) + '（北京时间）',
    '接待企微　' + plain(p.followNameSnapshot) + (p.deptName ? '（' + plain(p.deptName) + '）' : ''),
    '客户称呼　' + plain(p.customerName || p.externalId), '添加方式　' + way(p.addWay),
    ...(p.stateCode ? ['渠道活码 state　' + plain(p.stateCode)] : []), '查看客资　' + url.href].join('\n');
}

export function createIntakePublisher({ store, createFeishuClient, hasLegacyNotices, adoptLegacyNotice, isUniquePublisher = () => false, now = Date.now, logger = console }) {
  const verified = new Set();
  let draining;
  async function deliver(row) {
    const p = JSON.parse(row.payload_json);
    const key = row.op_key, generation = row.leaseGeneration;
    let firstAttempt = row.first_attempt_at;
    let started = false;
    async function beforeRequest(write = false) {
      if (await isUniquePublisher(row.corp_id, row.target_key, row.kind) !== true || store.getCorp(row.corp_id)?.status !== 'active') {
        store.deferReceipt(key, generation, '当前实例没有此目标的发布权');
        throw new Error('当前实例没有此目标的发布权');
      }
      if (!store.ownsLease(key, generation)) throw new Error('发布租约已失效');
      const at = now();
      if (at >= row.next_attempt_at) throw new Error('发布租约已失效');
      if (write && firstAttempt != null && at - firstAttempt >= HARD_CONSTRAINTS.feishuIdempotencyWindowMs) {
        // markRetry closes the expired window and reconciles the ledger in one transaction.
        throw new Error('飞书幂等窗口已到期');
      }
      if (write && !started) {
        if (!store.markAttemptStarted(key, generation, at)) throw new Error('发布租约已失效');
        firstAttempt ??= at;
        started = true;
      }
    }
    try {
      if (row.kind === 'group_notice' && row.first_attempt_at === null && hasLegacyNotices?.()) {
        await beforeRequest();
        if (adoptLegacyNotice(row, p)) return;
      }
      let id = p.tableKey ? store.getCustomerRecordId(row.corp_id, row.customer_id, p.tableKey) : null;
      if (row.kind !== 'bitable_create' && !id && !(row.kind === 'group_notice' && p.text)) {
        store.deferReceipt(key, generation, '等待表格行回执');
        return;
      }
      await beforeRequest();
      const client = await createFeishuClient(store.getCorp(row.corp_id), { beforeRequest });
      const feishu = async (path, options = {}) => {
        const write = isFeishuWrite(path, options.method);
        await beforeRequest(write && !client.guardsTransport);
        return client.authorized(path, { ...options, retryLimit: 0 });
      };
      if (row.kind === 'group_notice') {
        const relation = p.followUserId ? store.getRelation?.(row.corp_id, row.external_userid, p.followUserId) : null;
        if (!p.text && (INTERNAL_TRANSFER_ADD_WAYS.has(Number(p.addWay)) || INTERNAL_TRANSFER_ADD_WAYS.has(Number(relation?.add_way)))) {
          store.cancelReceipt?.(key, generation, 'suppressed_internal_transfer_add_way');
          return;
        }
        const { data } = await feishu('/im/v1/messages?receive_id_type=chat_id', { method: 'POST', payload: {
          receive_id: row.target_key, msg_type: 'text', uuid: row.idempotency_uuid, content: JSON.stringify({ text: p.text ?? notice(p, id) }),
        } });
        if (!/^om_[A-Za-z0-9_-]+$/.test(data?.message_id ?? '')) throw new Error('飞书未确认群消息');
        store.markPublished(key, generation, { recordId: id, messageId: data.message_id });
        return;
      }
      const target = JSON.stringify([row.corp_id, row.target_key]);
      if (!verified.has(target)) {
        await ensureTableColumns(feishu, p.base, p.table);
        if (verified.size >= 512) verified.delete(verified.values().next().value);
        verified.add(target);
      }
      const path = tablePath(p.base, p.table);
      if (row.kind === 'bitable_create') {
        id = await findRecord(feishu, path, row.customer_id);
        if (!id) {
          const { data } = await feishu(path + '/records?client_token=' + encodeURIComponent(row.op_key), {
            method: 'POST', payload: { fields: { 客户编号: p.customerId, 客户: p.customerName || p.externalId,
              负责销售: p.followNameSnapshot, 从哪来: way(p.addWay), 渠道来源: p.stateCode || '',
              加好友时间: Date.parse(p.enteredAt), 好友状态: '正常' } },
          });
          id = recordId(data?.record?.record_id);
        }
      } else {
        const owner = store.primaryRelation(row.corp_id, row.external_userid);
        // An older retry must carry the newest aggregate state, even after a re-add.
        const latest = store.latestCardUpdate(row);
        const { data } = await feishu(path + '/records/' + encodeURIComponent(id), { method: 'PUT', payload: { fields: {
          ...(owner && { 负责销售: owner.follow_name_snapshot || owner.follow_userid }),
          ...(owner && p.profileUpdate && { 客户: owner.customer_name || p.externalId,
            从哪来: way(owner.add_way), 渠道来源: owner.state_code || '', 加好友时间: Date.parse(owner.entered_at) }),
          好友状态: labels[latest.friendStatus], 流失时间: latest.friendStatus === 'active' ? null : Date.parse(latest.occurredAt),
        } } });
        if (recordId(data?.record?.record_id) !== id) throw new Error('飞书更新回执记录不匹配');
      }
      store.markPublished(key, generation, { recordId: id });
    } catch (error) {
      if (store.markRetry(key, generation, error.message)) {
        logger.warn?.('客资发布延后', row.kind, row.op_key, error.message);
      }
    }
  }
  function drain(limit = 50) {
    draining ??= (async () => {
      // Claim at dispatch so slow calls do not consume another operation's lease or safety window.
      for (let i = 0; i < limit; i++) {
        const row = store.claimNextReceipt(now());
        if (!row) break;
        await deliver(row);
      }
    })().finally(() => { draining = undefined; });
    return draining;
  }
  return { drain, runOnce: () => drain(1) };
}
