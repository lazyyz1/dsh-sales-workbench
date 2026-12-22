import { HARD_CONSTRAINTS } from '../shared/contracts.mjs';
import { isWeComCustomerId } from '../../wecom-leads.mjs';
import { INTERNAL_TRANSFER_ADD_WAYS, operationKey } from './store.mjs';

const columnSpecs = [
  { key: 'customerId', aliases: ['客户编号'], fallback: '客户编号', type: 1 },
  { key: 'customerName', aliases: ['客户称呼', '客户'], fallback: '客户', type: 1 },
  { key: 'owner', aliases: ['负责销售'], fallback: '负责销售', type: 1 },
  { key: 'wecomAccount', aliases: ['接待企微账号'], optional: true },
  { key: 'addWay', aliases: ['客户来源', '从哪来'], fallback: '从哪来', type: 1 },
  { key: 'stateCode', aliases: ['渠道活码', '渠道来源'], fallback: '渠道来源', type: 1 },
  { key: 'enteredAt', aliases: ['加微时间', '加好友时间'], fallback: '加好友时间', type: 5 },
  { key: 'friendStatus', aliases: ['好友状态'], fallback: '好友状态', type: 1 },
  { key: 'lostAt', aliases: ['流失时间'], fallback: '流失时间', type: 5 },
];
const labels = { active: '正常', deleted_by_customer: '客户单删', deleted_by_staff: '销售删除', transferred: '已转接' };
const ways = { 0: '未知来源', 1: '扫描二维码', 2: '搜索手机号', 3: '名片分享', 4: '群聊',
  5: '手机通讯录', 6: '微信联系人', 8: '第三方应用', 9: '搜索邮箱', 10: '视频号添加',
  11: '日程参与人添加', 12: '会议参与人添加', 13: '微信好友对应企微', 14: '智慧硬件客服',
  15: '上门服务客服', 16: '获客链接', 17: '定制开发添加', 18: '需求回复添加',
  21: '第三方售前客服', 22: '商务伙伴添加', 24: '接受好友申请', 201: '内部成员共享', 202: '管理员/负责人分配' };
export function isFeishuWrite(path, method = 'GET') {
  const endpoint = path.split(/[?#]/)[0].replace(/\/+$/, '');
  method = method.toUpperCase();
  if (method === 'POST') return /\/(?:tables|fields|records)(?:\/batch_(?:create|update|delete))?$|\/im\/v1\/messages$/.test(endpoint);
  return ['PUT', 'PATCH', 'DELETE'].includes(method) && /\/(?:tables|fields|records)\/[^/]+$/.test(endpoint);
}

const way = n => ways[n ?? 0] ?? '企微添加方式 ' + n;
const businessTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const plain = s => String(s ?? '').replace(/[<>\r\n]/g, ' ').trim().slice(0, 160);
const mdPlain = s => plain(s).replace(/([*~\[\]()])/g, '\\$1');
const tablePath = (base, table) => '/bitable/v1/apps/' + encodeURIComponent(base) + '/tables/' + encodeURIComponent(table);
function recordId(id) {
  if (!/^rec[A-Za-z0-9_]+$/.test(id ?? '')) throw new Error('飞书未确认记录 ID');
  return id;
}

async function ensureTableColumns(feishu, base, table, store) {
  const basePath = tablePath(base, table);
  const path = basePath + '/fields';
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

  const idSpec = columnSpecs.find(spec => spec.key === 'customerId');
  const hasIdColumn = idSpec.aliases.some(name => present.has(name));
  if (!hasIdColumn) {
    const { data: probe } = await feishu(basePath + '/records/search?page_size=1', { method: 'POST', payload: {} });
    const probeItems = probe?.items;
    const isEmptyTable = Array.isArray(probeItems) && probeItems.length === 0 &&
      probe?.has_more === false && (probe?.total === undefined || probe.total === 0);
    if (!isEmptyTable) {
      throw new Error('飞书非空表缺少客户编号列，拒绝自动新建空列以防重复建行');
    }
  }

  const cols = {};
  for (const spec of columnSpecs) {
    const matched = spec.aliases.find(name => present.has(name));
    const token = operationKey(['field', base, table, spec.fallback]);
    if (matched) {
      if (!spec.optional) store.releaseCreate(token);
      cols[spec.key] = matched;
    } else if (spec.optional) {
      cols[spec.key] = null;
    } else {
      const { data } = await feishu(path + '?client_token=' + token, { method: 'POST',
        payload: { field_name: spec.fallback, type: spec.type } }, token);
      if (data?.field?.field_name !== spec.fallback) throw new Error('飞书建字段回执待核对');
      cols[spec.key] = spec.fallback;
    }
  }
  return cols;
}

async function findRecord(feishu, path, customerId, idField = '客户编号') {
  const { data } = await feishu(path + '/records/search?page_size=2', { method: 'POST', payload: {
    field_names: [idField], filter: { conjunction: 'and', conditions: [{ field_name: idField, operator: 'is', value: [customerId] }] },
  } });
  const items = data?.items ?? (data?.total === 0 ? [] : null);
  const totalInvalid = data?.total !== undefined && (!Number.isSafeInteger(data.total) || data.total < 0 ||
    !Array.isArray(items) || data.total !== items.length || data.total > 1);
  if (!Array.isArray(items) || data?.has_more !== false || items.length > 1 || totalInvalid) {
    throw new Error('飞书客户编号查询结果不唯一或不完整');
  }
  if (!items.length) return null;
  const value = items[0].fields?.[idField];
  if ((Array.isArray(value) ? value.map(v => v.text).join('') : value) !== customerId) throw new Error('飞书客户编号不匹配');
  return recordId(items[0].record_id);
}

export function buildNoticeCard(p, id, workbenchBaseUrl = process.env.DSH_SALES_WORKBENCH_URL || 'https://sales.ipcontenthub.com') {
  const url = new URL('https://feishu.cn/base/' + encodeURIComponent(p.base));
  url.search = new URLSearchParams({ table: p.table, record: id });
  const wbBase = String(workbenchBaseUrl || 'https://sales.ipcontenthub.com').replace(/\/+$/, '');
  const customerId = p?.customerId;
  const workbenchUrl = isWeComCustomerId(customerId)
    ? wbBase + '/sales/m/c/' + encodeURIComponent(customerId)
    : wbBase + '/sales/m/';
  const isReAdd = p.type === 're_added';
  const template = isReAdd ? 'orange' : 'blue';
  const accent = isReAdd ? 'orange' : 'blue';
  const bg = isReAdd ? 'orange-50' : 'blue-50';
  const tagColor = isReAdd ? 'orange' : 'turquoise';
  const addWayLabel = way(p.addWay);
  const follow = mdPlain(p.followNameSnapshot || p.followUserId);
  const deptTag = p.deptName ? `  <text_tag color='${accent}'>${mdPlain(p.deptName)}</text_tag>` : '';
  const customer = mdPlain(p.customerName || p.externalId);
  const entered = businessTime.format(new Date(p.enteredAt));
  const titleText = isReAdd ? '企微老客重加' : '企微新客进线';
  const secondRight = p.stateCode
    ? `<font color='grey'>渠道活码 / 归因</font>\n${mdPlain(p.stateCode)}`
    : `<font color='grey'>好友类型</font>\n${isReAdd ? '老客重加' : '新加好友'}`;
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      width_mode: 'default',
      summary: { content: `${titleText}｜${plain(p.followNameSnapshot || p.followUserId)} · ${addWayLabel}` },
      style: {
        text_size: {
          account_focus: { default: 'heading-2', pc: 'heading-2', mobile: 'heading-3' },
        },
      },
    },
    header: {
      title: { tag: 'plain_text', content: titleText },
      subtitle: { tag: 'plain_text', content: '按企微接待账号播报 · 请对应账号值班同事及时跟进' },
      template,
      icon: { tag: 'standard_icon', token: 'larkcommunity_colorful' },
      text_tag_list: [
        { tag: 'text_tag', text: { tag: 'plain_text', content: addWayLabel }, color: tagColor },
      ],
    },
    body: {
      direction: 'vertical',
      padding: '12px 12px 16px 12px',
      elements: [
        {
          tag: 'column_set',
          flex_mode: 'none',
          background_style: bg,
          margin: '0px 0px 12px 0px',
          columns: [
            {
              tag: 'column',
              width: 'weighted',
              weight: 1,
              padding: '12px',
              vertical_spacing: '4px',
              elements: [
                { tag: 'markdown', content: "<font color='grey'>接待企微账号</font>", text_size: 'notation' },
                { tag: 'markdown', content: `**<font color='${accent}'>${follow}</font>**${deptTag}`, text_size: 'account_focus' },
              ],
            },
          ],
        },
        {
          tag: 'column_set',
          flex_mode: 'none',
          horizontal_spacing: '12px',
          margin: '0px 0px 12px 0px',
          columns: [
            {
              tag: 'column',
              width: 'weighted',
              weight: 1,
              vertical_spacing: '8px',
              elements: [
                { tag: 'markdown', content: `<font color='grey'>客户称呼</font>\n**${customer}**` },
                { tag: 'markdown', content: `<font color='grey'>添加方式</font>\n${addWayLabel}` },
              ],
            },
            {
              tag: 'column',
              width: 'weighted',
              weight: 1,
              vertical_spacing: '8px',
              elements: [
                { tag: 'markdown', content: `<font color='grey'>加微时间（北京时间）</font>\n${entered}` },
                { tag: 'markdown', content: secondRight },
              ],
            },
          ],
        },
        {
          tag: 'markdown',
          content: "<at id=all></at> <font color='grey'>请对应企微账号同事及时跟进（在职/离职继承 201/202 已自动静默不播报）</font>",
          text_size: 'notation',
          margin: '0px 0px 10px 0px',
        },
        {
          tag: 'column_set',
          flex_mode: 'none',
          horizontal_spacing: '8px',
          columns: [
            {
              tag: 'column',
              width: 'weighted',
              weight: 1,
              elements: [
                {
                  tag: 'button',
                  text: { tag: 'plain_text', content: '查看客户总表' },
                  type: 'primary_filled',
                  width: 'fill',
                  behaviors: [{ type: 'open_url', default_url: url.href }],
                },
              ],
            },
            {
              tag: 'column',
              width: 'weighted',
              weight: 1,
              elements: [
                {
                  tag: 'button',
                  text: { tag: 'plain_text', content: '打开销售工作台' },
                  type: 'default',
                  width: 'fill',
                  behaviors: [{ type: 'open_url', default_url: workbenchUrl }],
                },
              ],
            },
          ],
        },
      ],
    },
  };
}

export function createIntakePublisher({ store, createFeishuClient, hasLegacyNotices, adoptLegacyNotice, isUniquePublisher = () => false, now = Date.now, logger = console }) {
  const verified = new Map();
  let draining;
  async function deliver(row) {
    const p = JSON.parse(row.payload_json);
    const key = row.op_key, generation = row.leaseGeneration;
    let firstAttempt = row.first_attempt_at;
    let started = false;
    let metadata = false;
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
      // 字段单独占位，不提前消耗客户行和通知的业务幂等窗口。
      if (write && !metadata && !started) {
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
      const feishu = async (path, options = {}, createToken) => {
        const write = isFeishuWrite(path, options.method);
        metadata = write && /\/(?:fields|tables)(?:\?|$)/.test(path);
        await beforeRequest(write && !client.guardsTransport);
        if (createToken && !store.reserveCreate(createToken)) throw new Error('飞书创建结果待核对，禁止重复创建');
        try {
          return await client.authorized(path, { ...options, retryLimit: 0 });
        } catch (error) {
          if (createToken && error.definitelyNotSent) store.releaseCreate(createToken);
          throw error;
        }
      };
      if (row.kind === 'group_notice') {
        const relation = p.followUserId ? store.getRelation?.(row.corp_id, row.external_userid, p.followUserId) : null;
        if (!p.text && (INTERNAL_TRANSFER_ADD_WAYS.has(Number(p.addWay)) || INTERNAL_TRANSFER_ADD_WAYS.has(Number(relation?.add_way)))) {
          store.cancelReceipt?.(key, generation, 'suppressed_internal_transfer_add_way');
          return;
        }
        const msgPayload = p.text
          ? { receive_id: row.target_key, msg_type: 'text', uuid: row.idempotency_uuid, content: JSON.stringify({ text: p.text }) }
          : { receive_id: row.target_key, msg_type: 'interactive', uuid: row.idempotency_uuid, content: JSON.stringify(buildNoticeCard({ ...p, customerId: row.customer_id || p.customerId }, id)) };
        const { data } = await feishu('/im/v1/messages?receive_id_type=chat_id', { method: 'POST', payload: msgPayload });
        if (!/^om_[A-Za-z0-9_-]+$/.test(data?.message_id ?? '')) throw new Error('飞书未确认群消息');
        store.markPublished(key, generation, { recordId: id, messageId: data.message_id });
        return;
      }
      const target = JSON.stringify([row.corp_id, row.target_key]);
      let cols = verified.get(target);
      if (!cols) {
        cols = await ensureTableColumns(feishu, p.base, p.table, store);
        if (verified.size >= 512) verified.delete(verified.keys().next().value);
        verified.set(target, cols);
      }
      const path = tablePath(p.base, p.table);
      if (row.kind === 'bitable_create') {
        id = await findRecord(feishu, path, row.customer_id, cols.customerId);
        if (!id) {
          const { data } = await feishu(path + '/records?client_token=' + encodeURIComponent(row.op_key), {
            method: 'POST', payload: { fields: { [cols.customerId]: p.customerId, [cols.customerName]: p.customerName || p.externalId,
              [cols.owner]: p.followNameSnapshot, ...(cols.wecomAccount && { [cols.wecomAccount]: p.followNameSnapshot }),
              [cols.addWay]: way(p.addWay), [cols.stateCode]: p.stateCode || '',
              [cols.enteredAt]: Date.parse(p.enteredAt), [cols.friendStatus]: '正常' } },
          }, row.op_key);
          id = recordId(data?.record?.record_id);
        }
      } else {
        const owner = store.primaryRelation(row.corp_id, row.external_userid);
        const ownerName = owner && (owner.follow_name_snapshot || owner.follow_userid);
        const latest = store.latestCardUpdate(row);
        const { data } = await feishu(path + '/records/' + encodeURIComponent(id), { method: 'PUT', payload: { fields: {
          ...(owner && cols.wecomAccount && { [cols.wecomAccount]: ownerName }),
          ...(owner && p.profileUpdate && owner.customer_name && { [cols.customerName]: owner.customer_name }),
          ...(owner && p.profileUpdate && store.isOriginalRelation(owner) && {
            ...(owner.add_way && { [cols.addWay]: way(owner.add_way) }),
            ...(owner.state_code && { [cols.stateCode]: owner.state_code }),
            ...(owner.entered_at && { [cols.enteredAt]: Date.parse(owner.entered_at) }),
          }),
          [cols.friendStatus]: labels[latest.friendStatus], [cols.lostAt]: latest.friendStatus === 'active' ? null : Date.parse(latest.occurredAt),
        } } });
        if (recordId(data?.record?.record_id) !== id) throw new Error('飞书更新回执记录不匹配');
      }
      const saved = store.markPublished(key, generation, { recordId: id });
      if (saved && row.kind === 'bitable_create') store.releaseCreate(row.op_key);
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
