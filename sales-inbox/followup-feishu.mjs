import { randomUUID } from 'node:crypto';
import { contextHash } from './customer-ai-context.mjs';
import { RequestError } from './core/request-error.mjs';
import { customerMasterFields } from './customer-master.mjs';
import { createDocxLedger, sections, splitFollowupField } from './followup-docx-ledger.mjs';
import { createFollowupBitable, syncFollowupBitable } from './followup-bitable.mjs';
import { reconcileFollowupAcl } from './followup-acl.mjs';

const enc = encodeURIComponent;
const atom = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,150}$/.test(value);
const error = (status, message) => new RequestError(status, message);
const guard = (ok, status, message) => { if (!ok) throw error(status, message); };
const displayTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const time = value => !value ? '待确认' : /^\d{4}-\d{2}-\d{2}$/.test(value) ? value :
  Number.isFinite(Date.parse(value)) ? displayTime.format(new Date(value)) : '待确认';
const titleFor = snapshot => snapshot.customerId + '｜' + snapshot.name + '｜跟进档案';
const activeStatus = value => ({ open: '在谈', paused: '暂停', stopped: '停止联系', closed: '已关闭', won: '已成交' })[value] || '待判断';
const actionType = value => ({ plan: '销售计划', internal: '内部安排', appointment: '客户已约定' })[value] || '待核';
const fieldState = value => value?.state === 'cleared' ? '已人工清空' : value?.value || '待确认';

export function renderFollowupOverview(snapshot) {
  const { picture, coverage } = snapshot;
  const active = picture.purchases.find(purchase => purchase.id === picture.activePurchaseId);
  const advice = snapshot.recommendation;
  return [
    '客户跟进档案｜' + snapshot.name,
    '负责人 ' + snapshot.owner.name, '当前进展 ' + (snapshot.progress?.text || snapshot.picture.stage),
    '当前事项 ' + (active?.name || (picture.purchases.length > 1 ? '多事项，见下文' : '待判断')),
    '联系状态 ' + (picture.contact.stopped ? '停止联系' : picture.contact.description || (!picture.contact.canFollow ? '主动跟进受限' : '按已确认渠道沟通')),
    '销售最近联系 ' + time(snapshot.lastSales), '客户最近回复 ' + time(snapshot.lastReply),
    '覆盖 ' + coverage.done + '/' + coverage.total + ' 个来源单元，至 ' + time(coverage.through),
    ...(picture.legacy ? ['旧等级 ' + (picture.legacy.grade || (picture.legacy.cleared ? '已清空' : '待判断')),
      '旧等级依据 ' + picture.legacy.reason] : []),
    ...(advice ? ['跟进判断 ' + advice.label, '判断理由 ' + advice.why, '卡点 ' + advice.blocker, '建议 ' + advice.action,
      ...(advice.time ? [({ activation: '建议激活日', review: '内部回看日', appointment: '已确认预约', plan: '已保存内部计划' })[advice.time.type] +
        ' ' + time(advice.time.at || advice.time.date)] : []),
      ...advice.evidence.map(item => item.label + ' ' + time(item.at) + ' · ' + item.text)] : []),
    '', '购买事项',
    ...picture.purchases.flatMap(item => [item.name, '事项状态 ' + activeStatus(item.restriction),
      '生效评级 ' + (item.gradeCleared ? '已人工清空' : item.grade || '待判断'),
      ...(item.gradeSource ? ['评级来源 ' + ({ manual: '人工', adopted: '人工采用', system: '系统' })[item.gradeSource]] : []),
      ...(item.review ? ['评级状态 待复核'] : []), ...(item.suggestion ? ['AI 建议评级 ' + item.suggestion] : []),
      '需求 ' + fieldState(item.fields.needs), '预算 ' + fieldState(item.fields.budget), '决策 ' + fieldState(item.fields.decision),
      '主要卡点 ' + (item.blockers.join('、') || '待确认'),
      ...(item.next ? ['AI 建议（未执行） ' + item.next] : [])]),
    '', '行动安排',
    ...picture.actions.flatMap(item => ['安排类型 ' + actionType(item.type), '安排内容 ' + item.text,
      '执行人 ' + item.owner.name, '安排时间 ' + time(item.at),
      '状态 ' + (item.blocked ? '受联系限制' : ({ completed: '已完成', cancelled: '已取消', pending: '待处理' })[item.state] || '待处理'),
      ...(item.proof ? ['依据 ' + item.proof] : [])]),
  ].flatMap(splitFollowupField);
}

function memoUnits(snapshot, previous = {}) {
  const { picture } = snapshot;
  const notes = (snapshot.publicationNotes || snapshot.notes).map(note => {
    const id = 'memo:' + (note.unit || note.group);
    const label = time(note.at) + ' · ' + note.channel;
    const lines = [
      '参与人 ' + (note.actors.join('、') || '历史参与人待核'), '来源 ' + note.origin,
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
      ]),
    ].flatMap(splitFollowupField);
    return { id, version: contextHash([note.sourceVersion, label, lines]), label, lines, at: note.at };
  });
  const events = snapshot.events.map(item => {
    const label = time(item.at) + ' · ' + ({ handoff: '客户转交', grade: '评级变更', 'purchase-grade': '事项评级',
      'queue-status': '跟进状态', follow: '撤销跟进' })[item.type];
    const lines = splitFollowupField(item.text);
    return { id: 'event:' + item.id, label, lines, version: contextHash([label, lines, item.revoked]), at: item.at };
  });
  const current = new Set([...notes, ...events].map(unit => unit.id));
  const pending = new Set((snapshot.publicationPending || []).map(id => 'memo:' + id));
  const removed = Object.entries(previous).flatMap(([id, entry]) => current.has(id) || pending.has(id) || !id.startsWith('memo:') ? [] :
    [{ id, version: 'withdrawn', label: entry.label, lines: ['来源证据已撤销或修订，本条旧纪要失效。'] }]);
  return [...notes, ...events].sort((a, b) => (a.at || '').localeCompare(b.at || '') || a.id.localeCompare(b.id)).concat(removed);
}

export function renderFollowupDocument(snapshot) {
  return [sections[0], ...renderFollowupOverview(snapshot), sections[1],
    ...memoUnits(snapshot).flatMap(unit => [unit.label, ...unit.lines]), sections[2]];
}

export function validateFollowupTarget(value, original) {
  if (!value || value.enabled !== true) return null;
  const { space, rootNode, parents, linkField, progressField, baseUrl } = value;
  const keyField = original?.keyField;
  guard(atom(space) && atom(rootNode) && parents && typeof parents === 'object' && !Array.isArray(parents) &&
    Object.entries(parents).every(([id, node]) => atom(id) && atom(node)) && Object.keys(parents).length &&
    new Set(Object.values(parents)).size === Object.keys(parents).length &&
    typeof linkField === 'string' && linkField.trim() && typeof progressField === 'string' && progressField.trim() &&
    new Set([linkField, progressField, keyField]).size === 3 &&
    !customerMasterFields.some(field => field.name === progressField || field.name === linkField) &&
    atom(original?.base) && atom(original?.table), 400,
  '请配置客户跟进空间、销售子节点、原表及字段映射');
  let origin;
  try { origin = new URL(baseUrl || original.url).origin; } catch { throw error(400, '飞书链接域名有误'); }
  guard(/^https:\/\/(?:[a-z0-9-]+\.)?feishu\.cn$/i.test(origin), 400, '请使用公司的飞书域名');
  return { id: contextHash([space, rootNode, original.base, original.table, keyField, linkField, progressField]),
    space, rootNode, parents, linkField, progressField, origin, keyField, base: original.base,
    table: original.table, auto: value.auto === true, allowMove: value.allowMove === true };
}

export function createFollowupFeishuTransport(api, { accessTokenFor } = {}) {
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
  async function readRevision(id) {
    const doc = (await data(paths(id))).document;
    guard(doc?.document_id === id && Number.isInteger(doc.revision_id) && doc.revision_id > 0, 502, '无法确认飞书文档版本');
    return doc.revision_id;
  }
  return {
    readRevision,
    ...createFollowupBitable((path, { method, query, payload } = {}) =>
      data(path + (query ? '?' + new URLSearchParams(query) : ''), method, payload)),
    ...api.followupPermissions?.(accessTokenFor),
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
      const revision = await readRevision(id);
      const blocks = await pages(paths(id) + '/blocks', { page_size: '500', document_revision_id: String(revision) });
      const byId = new Map(blocks.map(block => [block.block_id, block]));
      const children = byId.get(id)?.children || [];
      const order = new Map(children.map((child, index) => [child, index]));
      blocks.sort((a, b) => (order.get(a.block_id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.block_id) ?? Number.MAX_SAFE_INTEGER));
      const shape = block => {
        const content = Object.values(block).find(value => Array.isArray(value?.elements));
        const children = (block.children || []).map(child => byId.get(child)).filter(Boolean).map(shape);
        return { id: block.block_id, parent: block.parent_id, type: block.block_type,
          text: content?.elements.map(item => item.text_run?.content || item.equation?.content || '').join('') || '',
          style: contextHash([block, children.map(child => child.style)]), raw: block };
      };
      return { revision, blocks: blocks.filter(block => block.block_id !== id).map(shape) };
    },
    async append(id, revision, token, blocks, index) {
      return data(paths(id) + '/blocks/' + enc(id) + '/children' + query(revision, token), 'POST',
        { index, children: blocks.map(content => ({ block_type: 2, text: { elements: elements(content), style: {} } })) });
    },
    async patch(id, revision, token, blocks) {
      return data(paths(id) + '/blocks/batch_update' + query(revision, token), 'PATCH', {
        requests: blocks.map(block => ({ block_id: block.id, update_text_elements: { elements: elements(block.text) } })),
      });
    },
    remove(id, revision, token, start, end) {
      return data(paths(id) + '/blocks/' + enc(id) + '/children/batch_delete' + query(revision, token), 'DELETE',
        { start_index: start, end_index: end });
    },
  };
}

export function createFollowupPublisher({ storage, source, readTarget, transport, checkInput,
  expectedRow = () => null, membersFor = () => [], formerOwnersFor = () => [], ownerFor = id => checkInput(id)?.owner, canWrite = () => true,
  now = Date.now, safeCapacity, autoPublish = () => true }) {
  const bindings = storage.doc('customer-followup-bindings');
  const creates = storage.doc('customer-followup-create-claims');
  const publishDoc = createDocxLedger({ storage, safeCapacity, now });
  const aclAudit = storage.doc('customer-followup-acl-audit');
  const running = new Set();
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
      const migrate = retry && row?.phase === 'synced' && needsMigration(row.customerId);
      if (!row || row.phase === 'synced' && !migrate || row.phase === 'superseded' || row.lease?.until > now() ||
          !retry && (row.phase === 'needs-review' || row.due > now())) return null;
      const sibling = outbox.entries().some(([, item]) => item.id !== id && item.customerId === row.customerId && item.lease?.until > now());
      if (sibling) return null;
      const op = { ...row, ...(migrate && { document: null, table: null, phase: 'queued' }),
        lease: { key: randomUUID(), until: now() + leaseLength } };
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
    if (op.lease.until - now() < 60000) hold(op, { lease: { ...op.lease, until: now() + leaseLength } });
  }
  function saveBinding(key, op, target, node) {
    guard(node?.obj_type === 'docx' && atom(node.obj_token) && atom(node.node_token) &&
      node.parent_node_token === target.parents[op.owner] && String(node.space_id) === target.space, 409, '文档身份或目录无法核验');
    const binding = { nodeToken: node.node_token, documentId: node.obj_token, parent: node.parent_node_token, owner: op.owner,
      url: target.origin + '/wiki/' + node.node_token, space: target.space, rootNode: target.rootNode,
      base: target.base, table: target.table };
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

  async function priorBinding(op, target, api, key) {
    const prior = bindings.entries().filter(([id, value]) => id.startsWith(op.customerId + '|') && id !== key &&
      (!value.space || value.space === target.space && value.rootNode === target.rootNode));
    for (const [oldKey, candidate] of prior) {
      const node = await api.node(candidate.nodeToken);
      const parent = node?.parent_node_token && await api.node(node.parent_node_token);
      if (node?.obj_token !== candidate.documentId || String(node.space_id) !== target.space ||
          parent?.parent_node_token !== target.rootNode) continue;
      active(op, target);
      return storage.transaction(() => {
        guard(!bindings.get(key) && bindings.get(oldKey)?.documentId === candidate.documentId, 409, '旧档案绑定已变化');
        const sameTable = candidate.base === target.base && candidate.table === target.table;
        const migrated = { ...candidate, space: target.space, rootNode: target.rootNode,
          base: target.base, table: target.table, row: sameTable ? candidate.row : null };
        bindings.set(key, migrated);
        bindings.delete(oldKey);
        return migrated;
      });
    }
    return null;
  }
  async function verifyBinding(binding, target, api) {
    const verified = await api.node(binding.nodeToken);
    guard(verified?.obj_token === binding.documentId && verified?.obj_type === 'docx' &&
      String(verified.space_id) === target.space, 409, '原文档已移动、删除或权限待核对，保留原绑定');
    return verified;
  }
  async function reconcile(key, binding, owner, parent, target, api, checked, force = false) {
    const verified = await verifyBinding(binding, target, api);
    if (!force && binding.owner === owner && binding.acl?.status !== 'acl-review-needed') {
      guard(verified.parent_node_token === parent, 409, '原文档位置有变化，请核对目录权限，保留原绑定');
      return binding;
    }
    checked();
    const previous = binding.acl?.owner === owner ? binding.acl : null;
    const knownFormer = [...new Set([...(previous?.former || []), binding.owner, ...formerOwnersFor(key.split('|')[0])])]
      .filter(id => id && id !== owner);
    const pending = { status: 'acl-review-needed', owner, former: knownFormer,
      fromDirectory: previous?.fromDirectory || binding.parent, issues: ['客户转接后正在核对原档案权限'] };
    bindings.set(key, { ...binding, acl: pending });
    const acl = await reconcileFollowupAcl({ api, binding: { ...binding, acl: pending }, target, owner, parent, verified,
      membersFor, active: checked, now, formerOwners: knownFormer });
    checked();
    const next = { ...bindings.get(key), acl, ...(acl.moved && { owner, parent }) };
    storage.transaction(() => {
      bindings.set(key, next);
      aclAudit.set(key + '|' + randomUUID(), acl);
    });
    return next;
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

    return reconcile(key, binding, op.owner, parent, target, api, () => active(op, target));
  }
  async function writeTable(op, api, target, key, binding, content) {
    const row = await syncFollowupBitable({ api, target, customer: op.customerId, url: binding.url,
      progress: (content.progress?.text || content.picture.stage || '').slice(0, 150) + ' · 档案 ' + content.version.slice(0, 12),
      previous: binding.row, expected: expectedRow(op.customerId), active: () => active(op, target) });
    active(op, target);
    storage.transaction(() => {
      bindings.set(key, { ...bindings.get(key), row });
      hold(op, { table: { version: op.version, verifiedAt: date(), recordId: row.id }, phase: 'synced', issue: null, tableIssue: null });
    });
  }
  async function run(id, { retry = false, decision } = {}) {
    if (storage.readOnly) return;
    const customerId = outbox.get(id)?.customerId;
    if (!customerId || running.has(customerId)) {
      if (decision) throw error(409, '档案正在同步，请稍后刷新');
      return;
    }
    const op = acquire(id, retry);
    if (!op) {
      if (decision) throw error(409, '档案冲突已变化，请刷新档案');
      return;
    }
    running.add(customerId);
    try {
      const target = readTarget();
      if (!target || !canWrite()) {
        if (decision) throw error(409, '当前无法写入飞书档案');
        hold(op, { phase: 'waiting-target', issue: !target ? '未配置飞书档案位置' : '当前验收模式飞书只读' });
        return;
      }
      if (!op.targetId) hold(op, { targetId: target.id });
      guard(op.targetId === target.id, 409, '发布目标已变化，旧操作保留待核对');
      if (files.get(op.customerId)?.operationId !== id) {
        hold(op, { phase: 'superseded', issue: '已有更新的档案版本' });
        if (decision) throw error(409, '档案已有更新版本，请刷新');
        return;
      }
      const api = transport();
      guard(api, 409, '未配置飞书发布应用');
      const content = versions.get(op.customerId + '|' + op.version);
      guard(content?.version === op.version, 409, '找不到本次已保存的档案版本');
      active(op, target);
      const key = boundKey(op.customerId, target);
      const existing = bindings.get(key);
      // A Bitable retry consumes the durable document receipt without touching the Docx.
      let binding = op.document && existing?.owner === op.owner && existing.acl?.status !== 'acl-review-needed' ? existing :
        await locate(op, content, target, api, key, await parentFor(op, target, api));
      if (binding.acl?.status === 'acl-review-needed') {
        hold(op, { phase: 'needs-review', issue: '转接后的飞书访问权限待核对', url: binding.url });
        if (decision) throw error(409, '转接后的飞书访问权限待核对');
        return;
      }
      if (!op.document || decision) {
        const checked = () => { decision?.assertCurrent?.(); active(op, target); };
        const result = await publishDoc({ key, binding, api, target, op, decision,
          overview: renderFollowupOverview(content), units: previous => memoUnits(content, previous),
          active: checked,
          async beforePageWrite() {
            const current = bindings.get(key);
            if (!current.acl?.former?.length) return;
            const updated = await reconcile(key, current, op.owner, current.parent, target, api, checked, true);
            guard(updated.acl.status === 'verified', 409, '转接后的飞书访问权限待核对');
          },
          reportConflict: conflict => hold(op, { conflict, phase: 'needs-review', issue: '飞书 AI 概览已有人工修改' }),
        });
        binding = bindings.get(key);
        if (result.conflict) {
          hold(op, { conflict: result.conflict, phase: 'needs-review', issue: '飞书 AI 概览已有人工修改', url: binding.url });
          return;
        }
        hold(op, { document: { version: op.version, verifiedAt: date(), revision: result.revision, pages: result.pages,
          overview: result.frozen ? 'kept-feishu' : 'synced' }, url: binding.url, conflict: null, phase: 'partial', issue: null });
      }
      await writeTable(op, api, target, key, binding, content);
    } catch (failure) {
      if (decision && failure.status === 409 && op.conflict) throw failure;
      const known = Boolean(op.targetId && bindings.get(boundKey(op.customerId, { id: op.targetId })));
      const canRetry = failure.status === 429 || failure.status === 502 && (known || !op.createRequested) ||
        failure.definitelyNotSent && failure.status !== 403;
      const attempts = (op.attempts || 0) + 1;
      const phase = canRetry && attempts < 5 ? 'retry' : 'needs-review';
      const issue = op.createRequested && !known ? '原文档创建结果待核对，禁止再次创建' :
        String(failure.message || '飞书结果待核对').slice(0, 220);
      hold(op, { phase, attempts, issue, ...(op.document && { tableIssue: issue }),
        due: phase === 'retry' ? now() + Math.min(1800000, 15000 * 2 ** attempts) : null });
      if (decision && !op.document) throw failure;
    } finally {
      running.delete(customerId);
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

  function aclStatus(customer, owner) {
    const target = readTarget();
    const key = target && boundKey(customer, target);
    const binding = key && bindings.get(key);
    if (!binding) return null;
    if (binding.acl?.owner !== owner && binding.owner !== owner) {
      return { status: 'acl-review-needed', issues: ['客户已转接，飞书档案权限待核对'] };
    }
    return binding.acl ? { status: binding.acl.status, issues: binding.acl.issues, at: binding.acl.at } : null;
  }
  function needsMigration(customer) {
    const target = readTarget();
    const binding = target && bindings.get(boundKey(customer, target));
    return Boolean(binding && !binding.ledger?.anchors);
  }
  async function tickAcl() {
    const target = readTarget(), api = target && canWrite() && transport();
    if (storage.readOnly || !api) return;
    for (const [key, binding] of bindings.entries()) {
      const [customer, targetId] = key.split('|');
      if (targetId !== target.id || running.has(customer)) continue;
      const owner = ownerFor(customer);
      if (!owner || binding.owner === owner && binding.acl?.status !== 'acl-review-needed' ||
          binding.acl?.owner === owner && Date.parse(binding.acl.at || 0) + 60000 > now()) continue;
      running.add(customer);
      const checked = () => guard(canWrite() && readTarget()?.id === target.id &&
        readTarget().parents[owner] === target.parents[owner] && ownerFor(customer) === owner &&
        bindings.get(key)?.documentId === binding.documentId, 409, '档案归属或目录配置已变更');
      try {
        let parent;
        try { parent = await parentFor({ owner }, target, api); }
        catch { checked(); }
        const updated = await reconcile(key, binding, owner, parent, target, api, checked);
        if (updated.acl?.status === 'verified') {
          const op = outbox.get(files.get(customer)?.operationId);
          if (op?.owner === owner && op.phase === 'needs-review' && op.issue === '转接后的飞书访问权限待核对') {
            outbox.set(op.id, { ...op, phase: 'queued', due: null });
          }
        }
      } catch {
        try {
          checked();
          const acl = { ...bindings.get(key)?.acl, status: 'acl-review-needed', owner, at: date(),
            issues: ['原档案或新负责人目录无法核验'] };
          storage.transaction(() => {
            bindings.set(key, { ...bindings.get(key), acl });
            aclAudit.set(key + '|' + randomUUID(), acl);
          });
        } catch { /* A newer handoff will be reconciled on the next pass. */ }
      } finally {
        running.delete(customer);
      }
      break;
    }
  }
  return { run, bind, aclStatus, needsMigration, tickAcl, async tick() {
    const target = readTarget();
    if (!target || !canWrite() || storage.readOnly) return;
    await tickAcl();
    if (!autoPublish()) return;
    const found = outbox.entries().find(([, row]) => ['queued', 'waiting-target', 'retry', 'partial', 'creating', 'writing-document'].includes(row.phase) &&
      (!row.lease || row.lease.until <= now()) && (!row.due || row.due <= now()));
    if (found) await run(found[0]);
  } };
}
