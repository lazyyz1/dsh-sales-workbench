import { randomUUID } from 'node:crypto';
import { contextHash } from './customer-ai-context.mjs';
import { RequestError } from './core/request-error.mjs';

const enc = encodeURIComponent;
const atom = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,150}$/.test(value);
const error = (status, message) => new RequestError(status, message);
const guard = (ok, status, message) => { if (!ok) throw error(status, message); };
const displayTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const time = value => !value ? '待确认' : /^\d{4}-\d{2}-\d{2}$/.test(value) ? value :
  Number.isFinite(Date.parse(value)) ? displayTime.format(new Date(value)) : '待确认';
const same = (a, b) => contextHash(a ?? null) === contextHash(b ?? null);
const link = value => typeof value === 'string' ? value : value?.link || null;
const titleFor = snapshot => snapshot.customerId + '｜' + snapshot.name + '｜跟进档案';
const activeStatus = value => ({ open: '在谈', paused: '暂停', stopped: '停止联系', closed: '已关闭', won: '已成交' })[value] || '待判断';
const actionType = value => ({ plan: '销售计划', internal: '内部安排', appointment: '客户已约定' })[value] || '待核';
const fieldState = value => value?.state === 'cleared' ? '已人工清空' : value?.value || '待确认';

export function renderFollowupDocument(snapshot, marker) {
  const { picture, coverage } = snapshot;
  const active = picture.purchases.find(purchase => purchase.id === picture.activePurchaseId);
  const advice = snapshot.recommendation;
  const lines = [
    marker, '客户跟进档案｜' + snapshot.name, '档案版本 ' + snapshot.version.slice(0, 16),
    '负责人 ' + snapshot.owner.name + ' · 当前进展 ' + (snapshot.progress?.text || snapshot.picture.stage),
    '当前事项 ' + (active?.name || (picture.purchases.length > 1 ? '多事项，见下文' : '待判断')),
    '联系状态 ' + (picture.contact.stopped ? '停止联系' : picture.contact.description || (!picture.contact.canFollow ? '主动跟进受限' : '按已确认渠道沟通')),
    '销售最近联系 ' + time(snapshot.lastSales) + ' · 客户最近回复 ' + time(snapshot.lastReply),
    '覆盖 ' + coverage.done + '/' + coverage.total + ' 个来源单元，至 ' + time(coverage.through),
    ...(picture.legacy ? ['旧等级 ' + (picture.legacy.grade || (picture.legacy.cleared ? '已清空' : '待判断')) + ' · ' + picture.legacy.reason] : []),
    ...(advice ? ['', '跟进判断', advice.label + ' · ' + advice.why, '卡点 ' + advice.blocker, '建议 ' + advice.action,
      ...(advice.time ? [({ activation: '建议激活日', review: '内部回看日', appointment: '已确认预约', plan: '已保存内部计划' })[advice.time.type] +
        ' ' + time(advice.time.at || advice.time.date)] : []),
      ...advice.evidence.map(item => item.label + ' ' + time(item.at) + ' · ' + item.text)] : []),
    '', '购买事项',
    ...picture.purchases.flatMap(item => [item.name + ' · ' + activeStatus(item.restriction),
      '生效评级 ' + (item.gradeCleared ? '已人工清空' : item.grade || '待判断') + (item.gradeSource ? ' · ' + ({ manual: '人工', adopted: '人工采用', system: '系统' })[item.gradeSource] : '') +
        (item.review ? ' · 待复核' : '') + (item.suggestion ? ' · AI 建议 ' + item.suggestion : ''),
      '需求 ' + fieldState(item.fields.needs) + ' · 预算 ' + fieldState(item.fields.budget) + ' · 决策 ' + fieldState(item.fields.decision),
      '主要卡点 ' + (item.blockers.join('、') || '待确认'),
      ...(item.next ? ['AI 建议（未执行） ' + item.next] : [])]),
    '', '行动安排',
    ...picture.actions.map(item => actionType(item.type) + ' · ' + item.text + ' · ' + item.owner.name + ' · ' + time(item.at) +
      ' · ' + (item.blocked ? '受联系限制' : ({ completed: '已完成', cancelled: '已取消', pending: '待处理' })[item.state] || '待处理') +
      (item.proof ? ' · ' + item.proof : '')),
    '', '历次沟通纪要',
    ...snapshot.notes.flatMap(note => [
      time(note.at) + ' · ' + note.channel + ' · ' + (note.actors.join('、') || '历史参与人待核') + ' · ' + note.origin,
      ...(note.recordedAt ? ['录入于 ' + time(note.recordedAt)] : []),
      ...(note.correction ? ['人工修正 ' + (note.correction.text || '已人工清空')] : [
        ...note.customer.map(item => '客户原话 ' + item.text + ' · ' + time(item.at) + ' · ' + item.source),
        ...note.sales.map(item => (item.from === '补录' ? '销售补录 ' : '销售原话 ') + item.text + ' · ' + time(item.at)),
        ...note.results.map(item => '结果依据 ' + item.from + ' · ' + item.text + ' · ' + time(item.at)),
        ...note.blockers.map(item => '待核卡点 ' + item.text + ' · ' + time(item.at)),
      ]),
      ...(note.suggestion && picture.contact.canFollow ? ['AI 建议（未执行） ' + note.suggestion] : []),
      ...(note.reviewHistory || []).slice(0, 1).flatMap(review => [
        '本次复盘 ' + time(review.at) + (review.stale ? ' · 待更新' : ''),
        ...(review.effective ? ['做得好 ' + review.effective] : []),
        ...(review.gap ? ['可改进 ' + review.gap] : []),
        ...(review.next && picture.contact.canFollow ? ['下次建议（未执行） ' + review.next] : []),
        ...review.evidence.map(item => '复盘依据 ' + time(item.at) + ' · ' + item.text),
      ]), '',
    ]),
    ...snapshot.events.map(item => time(item.at) + ' · ' + ({ handoff: '客户转交', grade: '评级变更', 'purchase-grade': '事项评级',
      'queue-status': '跟进状态', follow: '撤销跟进' })[item.type] + ' · ' + item.text),
  ];
  // Fixed first paragraph is the recovery marker. Render the rest without dropping history.
  const blocks = [lines.shift()];
  let current = '';
  for (const line of lines) {
    const candidate = current ? current + '\n' + line : line;
    if (candidate.length > 1200) {
      if (current) blocks.push(current);
      current = line;
    } else current = candidate;
  }
  if (current) blocks.push(current);
  return blocks;
}

export function validateFollowupTarget(value, original) {
  if (!value || value.enabled !== true) return null;
  const { space, rootNode, parents, linkField, progressField, baseUrl } = value;
  const keyField = original?.keyField;
  guard(atom(space) && atom(rootNode) && parents && typeof parents === 'object' && !Array.isArray(parents) &&
    Object.entries(parents).every(([id, node]) => atom(id) && atom(node)) && Object.keys(parents).length &&
    new Set(Object.values(parents)).size === Object.keys(parents).length &&
    typeof linkField === 'string' && linkField.trim() && typeof progressField === 'string' && progressField.trim() &&
    new Set([linkField, progressField, keyField]).size === 3 && atom(original?.base) && atom(original?.table), 400,
  '请配置客户跟进空间、销售子节点、原表及字段映射');
  let origin;
  try { origin = new URL(baseUrl || original.url).origin; } catch { throw error(400, '飞书链接域名有误'); }
  guard(/^https:\/\/(?:[a-z0-9-]+\.)?feishu\.cn$/i.test(origin), 400, '请使用公司的飞书域名');
  return { id: contextHash([space, rootNode, original.base, original.table, keyField, linkField, progressField]),
    space, rootNode, parents, linkField, progressField, origin, keyField, base: original.base,
    table: original.table, auto: value.auto === true, allowMove: value.allowMove === true };
}

export function createFollowupFeishuTransport(api) {
  const data = async (path, method, payload) => {
    const response = await api.authorized(path, { method, payload });
    guard(response?.data && typeof response.data === 'object', 502, '飞书结果待核对');
    return response.data;
  };
  async function pages(path, params = {}) {
    const result = [], seen = new Set();
    let cursor;
    do {
      const page = await data(path + '?' + new URLSearchParams({ page_size: '50', ...params, ...(cursor && { page_token: cursor }) }));
      guard(Array.isArray(page.items) || page.total === 0 && !page.has_more, 502, '飞书分页结果不完整');
      result.push(...(page.items || []));
      cursor = page.has_more ? page.page_token : null;
      guard(!page.has_more || cursor && !seen.has(cursor), 502, '飞书分页游标无效');
      if (cursor) seen.add(cursor);
    } while (cursor);
    return result;
  }
  const paths = id => '/docx/v1/documents/' + enc(id);
  const spacePath = space => '/wiki/v2/spaces/' + enc(space) + '/nodes';
  const elements = content => [{ text_run: { content, text_element_style: {} } }];
  const query = (revision, token) => '?' + new URLSearchParams({ document_revision_id: revision, client_token: token });
  const baseArgs = target => ['--base-token', target.base, '--table-id', target.table];
  return {
    async node(token) { return (await data('/wiki/v2/spaces/get_node?token=' + enc(token))).node; },
    children: (space, token) => pages(spacePath(space), { parent_node_token: token }),
    async create(space, parent, title) {
      return (await data(spacePath(space), 'POST', { obj_type: 'docx', node_type: 'origin', parent_node_token: parent, title })).node;
    },
    async move(space, node, parent) {
      return (await data(spacePath(space) + '/' + enc(node) + '/move', 'POST',
        { target_space_id: space, target_parent_token: parent })).node;
    },
    async readDoc(id) {
      const doc = (await data(paths(id))).document;
      guard(doc?.document_id === id && Number.isInteger(doc.revision_id) && doc.revision_id > 0, 502, '无法确认飞书文档版本');
      const blocks = await pages(paths(id) + '/blocks', { document_revision_id: String(doc.revision_id) });
      return { revision: doc.revision_id, blocks: blocks.map(block => ({
        id: block.block_id, parent: block.parent_id, type: block.block_type,
        text: block.text?.elements?.map(item => item.text_run?.content || '').join('') || '',
        style: contextHash(block.text?.elements || []),
      })) };
    },
    async append(id, revision, token, blocks) {
      return data(paths(id) + '/blocks/' + enc(id) + '/children' + query(revision, token), 'POST',
        { index: -1, children: blocks.map(content => ({ block_type: 2, text: { elements: elements(content), style: {} } })) });
    },
    async patch(id, revision, token, blocks) {
      return data(paths(id) + '/blocks/batch_update' + query(revision, token), 'PATCH', {
        requests: blocks.map(block => ({ block_id: block.id, update_text_elements: { elements: elements(block.text) } })),
      });
    },
    async row(target, customer) {
      const names = [target.keyField, target.linkField, target.progressField];
      const result = await api.call(['base', '+record-list', ...baseArgs(target), '--limit', '2',
        ...names.flatMap(name => ['--field-id', name]), '--filter-json', JSON.stringify({ logic: 'and', conditions: [[target.keyField, '==', customer]] })]);
      guard(!result.has_more && result.data.length <= 1, 409, '飞书原表有重复客户行，等待核对');
      if (!result.data.length) return null;
      const fields = Object.fromEntries(result.fields.map((name, index) => [name, result.data[0][index]]));
      guard(fields[target.keyField] === customer, 409, '飞书原表匹配到其他客户');
      return { id: result.record_id_list[0], fields, linkType: result.field_type_list?.[result.fields.indexOf(target.linkField)] };
    },
    writeRow(target, id, fields) {
      return api.call(['base', '+record-upsert', ...baseArgs(target), '--record-id', id, '--json', JSON.stringify(fields)]);
    },
  };
}

export function createFollowupPublisher({ storage, source, readTarget, transport, checkInput,
  expectedRow = () => null, canWrite = () => true, now = Date.now }) {
  const bindings = storage.doc('customer-followup-bindings');
  const creates = storage.doc('customer-followup-create-claims');
  const appends = storage.doc('customer-followup-append-claims');
  const { outbox, versions, files } = source;
  const date = () => new Date(now()).toISOString();
  const boundKey = (id, target) => id + '|' + target.id;
  const leaseLength = 240000;
  const hold = (op, patch) => storage.transaction(() => {
    const current = outbox.get(op.id);
    guard(current?.lease?.key === op.lease.key, 409, '飞书发布任务版本已变化');
    outbox.set(op.id, { ...current, ...patch });
    Object.assign(op, patch);
  });
  function acquire(id, retry) {
    return storage.transaction(() => {
      const row = outbox.get(id);
      if (!row || ['synced', 'superseded'].includes(row.phase) || row.lease?.until > now() ||
          !retry && (row.phase === 'needs-review' || row.due > now())) return null;
      const sibling = outbox.entries().some(([, item]) => item.id !== id && item.customerId === row.customerId && item.lease?.until > now());
      if (sibling) return null;
      const op = { ...row, lease: { key: randomUUID(), until: now() + leaseLength } };
      outbox.set(id, op);
      return op;
    });
  }
  function active(op, target) {
    const current = checkInput(op.customerId);
    const targetNow = readTarget();
    guard(canWrite() && current && !current.identityPending && current.owner === op.owner &&
      current.inputVersion === op.inputVersion && files.get(op.customerId)?.operationId === op.id &&
      targetNow?.id === target.id && targetNow.parents[op.owner] === target.parents[op.owner] &&
      op.lease.until > now(), 409, '客户、负责人或配置已变化，旧发布待核对');
  }
  function saveBinding(key, op, target, node) {
    guard(node?.obj_type === 'docx' && atom(node.obj_token) && atom(node.node_token) &&
      node.parent_node_token === target.parents[op.owner] && String(node.space_id) === target.space, 409, '文档身份或目录无法核验');
    const binding = { nodeToken: node.node_token, documentId: node.obj_token, parent: node.parent_node_token, owner: op.owner,
      url: target.origin + '/wiki/' + node.node_token, marker: '销售工作台同步区｜' + contextHash(key).slice(0, 24), blocks: [] };
    return storage.transaction(() => {
      const sameDoc = bindings.entries().some(([id, item]) => id !== key && item.documentId === binding.documentId);
      guard(!sameDoc && !bindings.get(key), 409, '此文档已绑定或客户档案已有主文档');
      bindings.set(key, binding);
      return binding;
    });
  }
  async function parentFor(op, target, api) {
    const parent = target.parents[op.owner];
    guard(parent, 409, '未配置当前负责销售的客户跟进目录');
    const node = await api.node(parent);
    guard(node?.node_token === parent && String(node.space_id) === target.space && node.parent_node_token === target.rootNode &&
      node.node_type === 'origin', 409, '当前销售目录与客户跟进根节点不匹配');
    return parent;
  }
  async function locate(op, snapshot, target, api, key, parent) {
    let binding = bindings.get(key);
    if (!binding) {
      // An unknown create cannot be retried. Titles are candidates for an administrator, never proof.
      guard(!creates.get(key), 409, '创建结果待核对，请绑定已找到的原文档');
      const children = await api.children(target.space, parent);
      guard(!children.some(node => node.title?.startsWith(snapshot.customerId + '｜')), 409, '找到可能的旧档案，请先核对并绑定');
      active(op, target);
      storage.transaction(() => {
        guard(!creates.get(key), 409, '已有另一个文档创建操作待核对');
        creates.set(key, { operation: op.id, at: date() });
        hold(op, { createRequested: true, phase: 'creating' });
      });
      let node;
      try { node = await api.create(target.space, parent, titleFor(snapshot)); }
      catch (failure) {
        if (failure.definitelyNotSent) storage.transaction(() => {
          creates.delete(key);
          hold(op, { createRequested: false });
        });
        throw failure;
      }
      binding = saveBinding(key, op, target, node);
    }
    const verified = await api.node(binding.nodeToken);
    guard(verified?.obj_token === binding.documentId && verified?.obj_type === 'docx' &&
      String(verified.space_id) === target.space, 409, '原文档已移动、删除或权限待核对，保留原绑定');
    if (verified.parent_node_token !== parent) {
      guard(target.allowMove && binding.owner !== op.owner && verified.parent_node_token === binding.parent,
        409, '原文档位置有变化，请核对目录权限，保留原绑定');
      active(op, target);
      await api.move(target.space, binding.nodeToken, parent);
      const moved = await api.node(binding.nodeToken);
      guard(moved?.parent_node_token === parent && moved.obj_token === binding.documentId, 409, '原文档移动等待核对');
      binding = { ...binding, parent, owner: op.owner };
      bindings.set(key, binding);
    }
    return binding;
  }
  function expectedBlocks(remote, ids) {
    const all = new Map(remote.blocks.map(block => [block.id, block]));
    const chosen = ids.map(id => all.get(id));
    guard(chosen.every(block => block?.type === 2 && block.id), 409, '系统托管区块已变更');
    return chosen;
  }
  async function writeDocument(op, api, target, key, binding, content) {
    const blocks = renderFollowupDocument(content, binding.marker);
    guard(blocks.length <= 40 && blocks.every(line => line.length <= 1200), 409, '档案超出本次飞书区块容量，完整资料保留在工作台');
    let remote = await api.readDoc(binding.documentId);
    const ids = binding.blocks.map(block => block.id);
    let desired = [...blocks];
    while (desired.length < ids.length) desired.push('（暂无更多内容）');
    let owned = expectedBlocks(remote, ids);
    guard(!appends.get(key) || appends.get(key)?.operation === op.id, 409, '原托管区块创建结果待核对，避免重复新增');
    if (op.append) {
      const intended = op.append;
      if (ids.length < desired.length) {
        const additions = remote.blocks.filter(block => block.type === 2 && block.parent === binding.documentId &&
          !intended.previousIds.includes(block.id) && typeof block.text === 'string');
        const recovered = additions.length === intended.text.length && same(additions.map(block => block.text), intended.text);
        guard(recovered, 409, '新增托管区块的结果待核对');
        ids.push(...additions.map(block => block.id));
      }
    }
    if (owned.some((block, index) => block.text !== desired[index]) || !op.edit) {
      guard(owned.every((block, index) => block.text === binding.blocks[index].text && block.style === binding.blocks[index].style),
        409, '飞书系统区已有人工修改，请核对后再同步');
    }
    if (ids.length < desired.length) {
      active(op, target);
      const pending = { token: randomUUID(), previousIds: remote.blocks.map(block => block.id), text: desired.slice(ids.length) };
      storage.transaction(() => {
        appends.set(key, { operation: op.id, at: date() });
        hold(op, { append: pending, phase: 'writing-document' });
      });
      try { await api.append(binding.documentId, remote.revision, pending.token, pending.text); }
      catch (failure) {
        if (failure.definitelyNotSent) storage.transaction(() => {
          appends.delete(key);
          hold(op, { append: null });
        });
        throw failure;
      }
      remote = await api.readDoc(binding.documentId);
      const added = remote.blocks.filter(block => block.type === 2 && block.parent === binding.documentId && !pending.previousIds.includes(block.id));
      guard(same(added.map(block => block.text), pending.text), 409, '飞书新增区块待核对');
      ids.push(...added.map(block => block.id));
    }
    owned = expectedBlocks(remote, ids);
    if (!same(owned.map(block => block.text), desired)) {
      guard(binding.blocks.every((block, index) => owned[index]?.text === block.text && owned[index]?.style === block.style),
        409, '编辑时发现托管区已有其他修改');
      active(op, target);
      const update = op.edit?.token || randomUUID();
      hold(op, { edit: { token: update }, phase: 'writing-document' });
      await api.patch(binding.documentId, remote.revision, update, ids.map((id, index) => ({ id, text: desired[index] })));
      remote = await api.readDoc(binding.documentId);
      owned = expectedBlocks(remote, ids);
    }
    guard(same(owned.map(block => block.text), desired), 409, '未能读回确认该版本的档案正文');
    storage.transaction(() => {
      const next = { ...binding, blocks: owned.map(({ id, text, style }) => ({ id, text, style })) };
      bindings.set(key, next);
      if (appends.get(key)?.operation === op.id) appends.delete(key);
      hold(op, { document: { version: op.version, verifiedAt: date(), revision: remote.revision }, url: binding.url,
        phase: 'partial', append: null, edit: null });
    });
  }
  async function writeTable(op, api, target, key, binding, content) {
    const row = await api.row(target, op.customerId);
    guard(row, 409, '文档已确认，原表客户行待匹配');
    const previous = binding.row;
    const prior = expectedRow(op.customerId);
    guard((!previous || previous.id === row.id) && (!prior?.recordId || prior.recordId === row.id), 409, '原表行与既有客户绑定不一致');
    guard(['url', 'text'].includes(row.linkType), 409, '跟进档案字段须为超链接或文本');
    const fields = { [target.linkField]: row.linkType === 'url' ? { text: '跟进档案', link: binding.url } : binding.url,
      [target.progressField]: (content.progress?.text || content.picture.stage).slice(0, 150) + ' · 档案 ' + content.version.slice(0, 12) };
    const matches = (name, lhs, rhs) => name === target.linkField ? link(lhs) === link(rhs) : same(lhs, rhs);
    for (const name of Object.keys(fields)) {
      const remote = row.fields[name];
      const baseline = Object.hasOwn(previous?.fields || {}, name) ? previous.fields[name] : prior?.confirmedFields?.[name];
      const conflict = baseline === undefined ? remote != null && remote !== '' : !matches(name, remote, baseline);
      if (!matches(name, remote, fields[name]) && conflict) {
        throw error(409, '飞书原表字段已有人工修改，请先核对');
      }
    }
    active(op, target);
    if (!Object.keys(fields).every(name => matches(name, row.fields[name], fields[name]))) {
      await api.writeRow(target, row.id, fields);
    }
    const latest = await api.row(target, op.customerId);
    guard(latest?.id === row.id && Object.keys(fields).every(name => matches(name, latest.fields[name], fields[name])),
      409, '档案链接或进度摘要未能读回确认');
    storage.transaction(() => {
      bindings.set(key, { ...binding, row: { id: row.id, fields } });
      hold(op, { table: { version: op.version, verifiedAt: date(), recordId: row.id }, phase: 'synced', issue: null });
    });
  }
  async function run(id, { retry = false } = {}) {
    if (storage.readOnly) return;
    const op = acquire(id, retry);
    if (!op) return;
    try {
      const target = readTarget();
      if (!target || !canWrite()) {
        hold(op, { phase: 'waiting-target', issue: !target ? '未配置飞书档案位置' : '当前验收模式飞书只读' });
        return;
      }
      if (!op.targetId) hold(op, { targetId: target.id });
      guard(op.targetId === target.id, 409, '发布目标已变化，旧操作保留待核对');
      if (files.get(op.customerId)?.operationId !== id) {
        hold(op, { phase: 'superseded', issue: '已有更新的档案版本' });
        return;
      }
      const api = transport();
      guard(api, 409, '未配置飞书发布应用');
      const content = versions.get(op.customerId + '|' + op.version);
      guard(content?.version === op.version, 409, '找不到本次已保存的档案版本');
      active(op, target);
      const key = boundKey(op.customerId, target);
      const capacity = renderFollowupDocument(content, '销售工作台同步区｜' + contextHash(key).slice(0, 24));
      guard(capacity.length <= 40 && capacity.every(line => line.length <= 1200), 409, '档案超出飞书区块容量，完整资料保留在工作台');
      const parent = await parentFor(op, target, api);
      let binding = await locate(op, content, target, api, key, parent);
      if (!op.document) {
        await writeDocument(op, api, target, key, binding, content);
        binding = bindings.get(key);
      } else {
        const doc = await api.readDoc(binding.documentId);
        const current = expectedBlocks(doc, binding.blocks.map(block => block.id));
        guard(current.every((block, index) => block.text === binding.blocks[index].text &&
          block.style === binding.blocks[index].style), 409, '已发布的系统区有新修改，请核对后再重试');
      }
      await writeTable(op, api, target, key, binding, content);
    } catch (failure) {
      const known = bindings.entries().some(([key]) => key === op.customerId + '|' + op.targetId);
      const canRetry = failure.status === 429 || failure.definitelyNotSent && failure.status !== 403 ||
        failure.status === 502 && (known || !op.createRequested);
      const attempts = (op.attempts || 0) + 1;
      const phase = canRetry && attempts < 5 ? 'retry' : 'needs-review';
      hold(op, { phase, attempts, issue: op.createRequested && !known
        ? '原文档创建结果待核对，禁止再次创建' : String(failure.message || '飞书结果待核对').slice(0, 220),
      ...(phase === 'retry' && { due: now() + Math.min(1800000, 15000 * 2 ** attempts) }) });
    } finally {
      hold(op, { lease: null });
    }
  }
  async function bind(id, owner, nodeToken) {
    const target = readTarget();
    guard(target && canWrite() && atom(nodeToken), 409, '当前未配置可用的飞书发布位置');
    const api = transport();
    guard(api, 409, '未配置飞书发布应用');
    const virtual = { customerId: id, owner };
    await parentFor(virtual, target, api);
    const node = await api.node(nodeToken);
    guard(checkInput(id)?.owner === owner && !checkInput(id)?.identityPending, 409, '客户身份或负责人已变化');
    return saveBinding(boundKey(id, target), virtual, target, node);
  }
  return { run, bind, async tick() {
    const target = readTarget();
    if (!target || !canWrite()) return;
    const found = outbox.entries().find(([, row]) => ['queued', 'waiting-target', 'retry', 'partial', 'creating', 'writing-document'].includes(row.phase) &&
      (!row.lease || row.lease.until <= now()) && (!row.due || row.due <= now()));
    if (found) await run(found[0]);
  } };
}
