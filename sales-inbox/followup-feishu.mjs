import { publicArchive } from './customer-finance.mjs';
import { archiveDecision, historyMatches, inspectArchiveTree, possibleOriginal } from './followup-recovery.mjs';
import { customerGradeText } from './chat-grading.mjs';
import { FeishuApiError, isFeishuPermissionDenied } from './feishu-api.mjs';
import { randomUUID } from 'node:crypto';
import { contextHash } from './customer-ai-context.mjs';
import { RequestError } from './core/request-error.mjs';
import { isRetired } from './retired-tables.mjs';
import { customerMasterFields } from './customer-master.mjs';
import { createDocxLedger, createRichMinutesLedger, sections, splitFollowupField } from './followup-docx-ledger.mjs';
import { createFollowupBitable, followupLinkField, syncFollowupBitable } from './followup-bitable.mjs';
import { reconcileFollowupAcl } from './followup-acl.mjs';
import { PlaybookDocTreeError, verifyDocBlocks } from './modules/playbook/doc-tree.mjs';

const enc = encodeURIComponent;
const atom = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,150}$/.test(value);
const error = (status, message) => new RequestError(status, message);
const guard = (ok, status, message) => { if (!ok) throw error(status, message); };
const displayTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const time = value => !value ? '待确认' : /^\d{4}-\d{2}-\d{2}$/.test(value) ? value :
  Number.isFinite(Date.parse(value)) ? displayTime.format(new Date(value)) : '待确认';
const titleFor = (snapshot, target) => target?.renderMode === 'rich-minutes'
  ? snapshot.name + '｜跟进纪要（' + snapshot.customerId.slice(-6) + '）'
  : snapshot.customerId + '｜' + snapshot.name + '｜跟进档案';
const activeStatus = value => ({ open: '在谈', paused: '暂停', stopped: '停止联系', closed: '已关闭', won: '已成交' })[value] || '待判断';
const actionType = value => ({ plan: '销售计划', internal: '内部安排', appointment: '客户已约定' })[value] || '待核';
const fieldState = value => value?.state === 'cleared' ? '已人工清空' : value?.value || '待确认';

export function parseWikiNodeToken(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return '';
  if (atom(raw)) return raw;
  try {
    const url = new URL(raw);
    if (!/^https:\/\/(?:[a-z0-9-]+\.)?feishu\.cn$/i.test(url.origin)) return '';
    const match = url.pathname.match(/^\/wiki\/([A-Za-z0-9_-]{1,150})/);
    return match?.[1] || '';
  } catch {
    return '';
  }
}

export async function verifyWikiNodeInScope(api, target, nodeToken) {
  guard(atom(nodeToken), 400, '飞书知识库节点标识无效');
  const node = await api.node(nodeToken);
  guard(node?.node_token === nodeToken && String(node.space_id) === target.space && node.node_type === 'origin',
    409, '所选目录不在公司指定的飞书知识库中');
  const pathTitles = [node.title || node.node_token];
  if (!target.rootNode || nodeToken === target.rootNode) {
    return { node, pathTitles };
  }
  if (node.parent_node_token === target.rootNode) {
    let rootTitle = '';
    try { rootTitle = (await api.node(target.rootNode))?.title || ''; } catch { /* Direct child already matches rootNode. */ }
    if (rootTitle) pathTitles.unshift(rootTitle);
    return { node, pathTitles };
  }
  const visited = new Set([nodeToken]);
  let cursor = node.parent_node_token;
  for (let depth = 0; depth < 10 && cursor; depth++) {
    if (visited.has(cursor)) break;
    visited.add(cursor);
    const parent = await api.node(cursor);
    if (cursor === target.rootNode) {
      if (parent?.title) pathTitles.unshift(parent.title);
      return { node, pathTitles };
    }
    if (!parent || String(parent.space_id) !== target.space) break;
    pathTitles.unshift(parent.title || parent.node_token);
    cursor = parent.parent_node_token;
  }
  throw error(409, '所选目录不在公司指定的客户跟进知识库范围内');
}

export function renderFollowupOverview(snapshot) {
  snapshot=publicArchive(snapshot);
  const { picture, coverage } = snapshot;
  const active = picture.purchases.find(purchase => purchase.id === picture.activePurchaseId);
  const advice = snapshot.recommendation;
  return [
    '客户跟进档案｜' + snapshot.name,
    ...(picture.transcribing ? ['录音已保存，等待转写'] : picture.asrFailed ? ['录音已保存，转写失败待重试'] : []),
    '负责人 ' + snapshot.owner.name, '当前进展 ' + (snapshot.progress?.text || snapshot.picture.stage),
    ...(picture.customerGrade ? ['客户等级 ' + customerGradeText(picture.customerGrade)] : []),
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
      '需求 ' + fieldState(item.fields.needs), '决策 ' + fieldState(item.fields.decision),
      '主要卡点 ' + (item.blockers.join('、') || '待确认'),
      ...(item.next ? ['AI 建议（未执行） ' + item.next] : [])]),
    '', '行动安排',
    ...picture.actions.flatMap(item => ['安排类型 ' + actionType(item.type), '安排内容 ' + item.text,
      '执行人 ' + item.owner.name, '安排时间 ' + time(item.at),
      '状态 ' + (item.blocked ? '受联系限制' : ({ completed: '已完成', cancelled: '已取消', pending: '待处理' })[item.state] || '待处理'),
      ...(item.proof ? ['依据 ' + item.proof] : [])]),
  ].flatMap(splitFollowupField);
}

export function memoUnits(snapshot, previous = {}) {
  snapshot=publicArchive(snapshot);
  const { picture } = snapshot;
  const notes = (snapshot.publicationNotes || snapshot.notes).map(note => {
    const id = 'memo:' + (note.unit || note.group);
    const label = time(note.at) + ' · ' + note.channel;
    const richTitle = label + (note.title ? '｜' + note.title : '');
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
    const quotes = note.correction ? [{ prefix: '人工修正', text: note.correction.text || '已人工清空', suffix: '' }] : [
      ...note.customer.map(item => ({ prefix: '客户原话', text: item.text, suffix: time(item.at) + ' · ' + item.source })),
      ...note.sales.map(item => ({ prefix: item.from === '补录' ? '销售补录' : '销售原话', text: item.text, suffix: time(item.at) })),
      ...note.results.map(item => ({ prefix: '推进结果', text: item.text, suffix: item.from + ' · ' + time(item.at) })),
      ...note.blockers.map(item => ({ prefix: '待核卡点', text: item.text, suffix: time(item.at) })),
    ];
    const latestReview = (note.reviewHistory || [])[0] || null;
    return {
      id, version: contextHash([note.sourceVersion, richTitle, note.summary || '', note.factsUpdated || [], lines]),
      label, richTitle, lines, at: note.at,
      summary: note.summary || '',
      factsUpdated: note.factsUpdated || [],
      metaLine: ['参与人 ' + (note.actors.join('、') || '待核'), '来源 ' + note.origin,
        note.recordedAt ? '录入于 ' + time(note.recordedAt) : ''].filter(Boolean).join(' · '),
      quotes,
      extraBullets: note.suggestion && picture.contact.canFollow ? ['AI 建议（未执行）：' + note.suggestion] : [],
      review: latestReview ? {
        effective: latestReview.effective || '', gap: latestReview.gap || '',
        next: picture.contact.canFollow && !latestReview.stale ? latestReview.next || '' : '',
      } : null,
    };
  });
  const events = snapshot.events.map(item => {
    const label = time(item.at) + ' · ' + ({ handoff: '客户转交', grade: '评级变更', 'purchase-grade': '事项评级',
      'queue-status': '跟进状态', attempt: '联系尝试（未接通）', follow: '撤销跟进' })[item.type];
    const lines = splitFollowupField(item.text);
    return { id: 'event:' + item.id, label, richTitle: label, lines, extraBullets: lines, quotes: [],
      version: contextHash([label, lines, item.revoked]), at: item.at };
  });
  const current = new Set([...notes, ...events].map(unit => unit.id));
  const pending = new Set((snapshot.publicationPending || []).map(id => 'memo:' + id));
  const removed = Object.entries(previous).flatMap(([id, entry]) => current.has(id) || pending.has(id) || !id.startsWith('memo:') ? [] :
    [{ id, version: 'withdrawn', label: entry.label, richTitle: entry.label + '（已失效）',
      lines: ['来源证据已撤销或修订，本条旧纪要失效。'], extraBullets: ['来源证据已撤销或修订，本条旧纪要失效。'], quotes: [] }]);
  return [...notes, ...events].sort((a, b) => (a.at || '').localeCompare(b.at || '') || a.id.localeCompare(b.id)).concat(removed);
}

export function renderFollowupDocument(snapshot) {
  return [sections[0], ...renderFollowupOverview(snapshot), sections[1],
    ...memoUnits(snapshot).flatMap(unit => [unit.label, ...unit.lines]), sections[2]];
}

export function validateFollowupTarget(value, original) {
  if (!value || value.enabled !== true) return null;
  const allowSalesSelfSelect = value.allowSalesSelfSelect === true;
  const allowSalesCreateFolder = allowSalesSelfSelect && value.allowSalesCreateFolder !== false;
  const space = String(value.space || '').trim();
  const rootNode = parseWikiNodeToken(value.rootNode || '');
  const parents = value.parents && typeof value.parents === 'object' && !Array.isArray(value.parents) ? value.parents : {};
  const parentEntries = Object.entries(parents).filter(([id, node]) => id && node);
  const linkField = String(value.linkField ?? (allowSalesSelfSelect ? followupLinkField : '')).trim();
  const progressField = String(value.progressField ?? '').trim();
  const keyField = original?.keyField || '';
  const hasOriginal = Boolean(atom(original?.base) && atom(original?.table) && keyField);
  const bitableEnabled = value.bitableEnabled === false || (original?.retired ?? isRetired(original?.table)) ? false : Boolean(hasOriginal && linkField);

  guard(atom(space), 400, '请配置客户跟进知识库空间 ID');
  guard(allowSalesSelfSelect || atom(rootNode), 400, '请配置客户跟进知识库根节点');
  guard(!value.rootNode || atom(rootNode), 400, '客户跟进根节点格式有误');
  guard(parentEntries.every(([id, node]) => atom(id) && atom(node)), 400, '销售目录映射格式有误');
  guard(new Set(parentEntries.map(([, node]) => node)).size === parentEntries.length, 400, '不同销售不能映射到同一个目录节点');
  guard(allowSalesSelfSelect || parentEntries.length > 0 || (value.autoPrepareFolders === true && atom(rootNode)),
    400, '请配置销售目录映射或开启后台自动准备目录');

  if (!allowSalesSelfSelect && value.bitableEnabled !== false) {
    guard(hasOriginal && Boolean(linkField) && Boolean(progressField), 400, '请配置客户跟进空间、销售子节点、原表及字段映射');
  }
  if (bitableEnabled) {
    guard(hasOriginal && Boolean(linkField), 400, '请先配置飞书客户主表及跟进档案链接字段');
    const names = [keyField, linkField, ...(progressField ? [progressField] : [])];
    guard(new Set(names).size === names.length, 400, '主表匹配键、档案链接与跟进摘要字段不能重名');
    guard(!customerMasterFields.some(field => field.name === linkField || (progressField && field.name === progressField)),
      400, '档案链接或跟进摘要字段不能占用客户主表固有字段');
  }

  let origin;
  const rawOrigin = value.baseUrl || original?.url || 'https://feishu.cn';
  try { origin = new URL(rawOrigin).origin; } catch { throw error(400, '飞书链接域名有误'); }
  guard(/^https:\/\/(?:[a-z0-9-]+\.)?feishu\.cn$/i.test(origin), 400, '请使用公司的飞书域名');

  const cleanParents = Object.fromEntries(parentEntries);
  const renderMode = value.renderMode === 'classic' ? 'classic' : 'rich-minutes';
  const id = !allowSalesSelfSelect && bitableEnabled && progressField
    ? contextHash([space, rootNode, original.base, original.table, keyField, linkField, progressField])
    : contextHash([space, rootNode || '', bitableEnabled ? original.base : '', bitableEnabled ? original.table : '',
      bitableEnabled ? keyField : '', bitableEnabled ? linkField : '', bitableEnabled ? progressField : '']);

  return {
    id, space, spaceName: typeof value.spaceName === 'string' ? value.spaceName.trim().slice(0, 80) : '',
    rootNode: rootNode || null, parents: cleanParents,
    allowSalesSelfSelect, allowSalesCreateFolder, autoPrepareFolders:value.autoPrepareFolders===true,
    renderMode, enableGraphics: value.enableGraphics !== false,
    model: typeof value.model === 'string' ? value.model.trim().slice(0, 80) : '',
    bitableEnabled, linkField: bitableEnabled ? linkField : '', progressField: bitableEnabled ? progressField : '',
    origin, keyField: bitableEnabled ? keyField : '', base: bitableEnabled ? original.base : '',
    table: bitableEnabled ? original.table : '',
    auto: value.auto === true, allowMove: value.allowMove === true,
  };
}

export function createFollowupFeishuTransport(api, { accessTokenFor } = {}) {
  const appId = api?.appId;
  const data = async (path, method, payload) => {
    const response = await api.authorized(path, { method, payload });
    guard(response?.data && typeof response.data === 'object', 502, '飞书结果待核对');
    return response.data;
  };
  async function pages(path, params = {}) {
    const result = [], seen = new Set();
    let cursor;
    do {
      const cleanParams = Object.fromEntries(Object.entries({ page_size: '50', ...params, ...(cursor && { page_token: cursor }) })
        .filter(([, value]) => value !== undefined && value !== null && value !== ''));
      const page = await data(path + '?' + new URLSearchParams(cleanParams));
      // 飞书对空目录返回 { has_more: false, page_token: '' }，不带 items 字段，这是正常的空结果。
      guard(Array.isArray(page.items) || page.items == null && !page.has_more, 502, '飞书分页结果不完整');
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
  const transport = {
    readRevision,
    async probeWrite(id) {
      // 探针只在飞书明确答复「无编辑权限」时拦截；探针本身失败（应用没开该接口权限、网络抖动）不拦，交给真实写入判断。
      let result;
      try { result = await data('/drive/v1/permissions/' + enc(id) + '/members/auth?type=docx&action=edit'); } catch { return; }
      if (result?.auth_result === false) throw new FeishuApiError(403, '飞书档案缺少编辑权限');
      return result?.auth_result === true;
    },
    ...createFollowupBitable((path, { method, query, payload } = {}) =>
      data(path + (query ? '?' + new URLSearchParams(query) : ''), method, payload)),
    ...api.followupPermissions?.(accessTokenFor),
    spaces: () => pages('/wiki/v2/spaces'),
    async node(token) { return (await data('/wiki/v2/spaces/get_node?token=' + enc(token))).node; },
    children: (space, token) => pages(spacePath(space), token ? { parent_node_token: token } : {}),
    async create(space, parent, title) {
      return (await data(spacePath(space), 'POST', {
        obj_type: 'docx', node_type: 'origin', ...(parent ? { parent_node_token: parent } : {}), title,
      })).node;
    },
    async createFolder(space, parent, title) {
      return (await data(spacePath(space), 'POST', {
        obj_type: 'docx', node_type: 'origin', ...(parent ? { parent_node_token: parent } : {}), title,
      })).node;
    },
    async move(space, node, parent) {
      return (await data(spacePath(space) + '/' + enc(node) + '/move', 'POST',
        { target_space_id: space, target_parent_token: parent })).node;
    },
    async readVerifiedDoc(id) {
      const revision = await readRevision(id);
      const rawBlocks = await pages(paths(id) + '/blocks', { page_size: '500', document_revision_id: String(revision) });
      const verified = verifyDocBlocks(id, rawBlocks);
      if (!verified.ok) throw new PlaybookDocTreeError(verified.code, verified.reason);
      return { revision, rootChildren: verified.rootChildren, blocks: verified.orderedBlocks,
        prunedBlocks: verified.prunedBlocks, byId: verified.byId, treeVerified: true };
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
        const nested = (block.children || []).map(child => byId.get(child)).filter(Boolean).map(shape);
        return { id: block.block_id, parent: block.parent_id, type: block.block_type,
          text: content?.elements.map(item => item.text_run?.content || item.equation?.content || '').join('') || '',
          style: contextHash([block, nested.map(child => child.style)]), raw: block };
      };
      return { revision, blocks: blocks.filter(block => block.block_id !== id).map(shape) };
    },
    async append(id, revision, token, blocks, index) {
      return data(paths(id) + '/blocks/' + enc(id) + '/children' + query(revision, token), 'POST',
        { index, children: blocks.map(content => ({ block_type: 2, text: { elements: elements(content), style: {} } })) });
    },
    async appendRich(id, revision, token, { childrenId, descendants, index }) {
      return data(paths(id) + '/blocks/' + enc(id) + '/descendant' + query(revision, token), 'POST',
        { children_id: childrenId, descendants, index });
    },
    async uploadImage(imageBlockId, fileName, buffer) {
      guard(typeof api.uploadMedia === 'function', 502, '飞书素材上传未就绪');
      return api.uploadMedia({ fileName, buffer, parentType: 'docx_image', parentNode: imageBlockId, contentType: 'image/png' });
    },
    async replaceImage(id, imageBlockId, revision, token, { fileToken, width, height }) {
      return data(paths(id) + '/blocks/' + enc(imageBlockId) + query(revision, token), 'PATCH', {
        replace_image: { token: fileToken, ...(width ? { width } : {}), ...(height ? { height } : {}) },
      });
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
  return Object.defineProperty(transport, 'appId', {
    value: typeof appId === 'string' ? appId.trim() || null : null,
    enumerable: true, writable: false, configurable: false,
  });
}

export function createFollowupPublisher({ storage, source, readTarget, transport, checkInput,
  expectedRow = () => null, membersFor = () => [], formerOwnersFor = () => [], ownerFor = id => checkInput(id)?.owner,
  ownerLocationFor = () => null, ensureParent, eligibleOwner = () => true, claimFor = () => null, isCurrentMember,
  recordedApproval = () => null, isPlaceholder = () => false, departmentException = async () => null,
  activeOnly = false, historyFor = () => null, customerScope = () => null, publishAllowed = () => true,
  workbenchUrlFor = () => '', canWrite = () => true, requireOwnerApproval = false,
  now = Date.now, safeCapacity, dateFor, autoPublish = () => true, generateGraphics }) {
  const bindings = storage.doc('customer-followup-bindings');
  const creates = storage.doc('customer-followup-create-claims');
  const publishClassicDoc = createDocxLedger({ storage, safeCapacity, now });
  const publishRichDoc = createRichMinutesLedger({ storage, now, dateFor, ...(generateGraphics && { generateGraphics }) });
  const aclAudit = storage.doc('customer-followup-acl-audit');
  const denied = storage.doc('customer-followup-write-denials');
  const cooldown = 30 * 60000;
  const aclCooling = (binding, owner) => binding.acl?.status === 'acl-review-needed' && binding.acl.owner === owner &&
    Date.parse(binding.acl.at) + cooldown > now();
  const running = new Set();
  const { outbox, versions, files } = source;
  const date = () => new Date(now()).toISOString();
  const boundKey = (id, target) => id + '|' + target.id;
  const leaseLength = 240000;
  const resolveParentToken = (ownerId, target) => {
    const selfSelected = ownerLocationFor(ownerId);
    if (selfSelected?.space === target.space && atom(selfSelected.nodeToken)) return selfSelected.nodeToken;
    return target.parents?.[ownerId] || null;
  };
  // A customer claim is not permission to move an existing document. Bind the
  // approval to this customer, handoff, original document, employee and destination.
  function approvalFor(customer, owner, binding, target) {
    if (!binding) return null;
    const claim = claimFor(customer);
    if (!binding.recovered && !claim && !binding.owner?.startsWith('unclaimed-') && !(requireOwnerApproval && binding.owner!==owner)) return null;
    if (!binding.recovered && claim && binding.createdForClaim === claim && binding.owner === owner && binding.parent === resolveParentToken(owner,target)) return null;
    const version = contextHash([customer,owner,claim,target.id,binding.nodeToken,binding.documentId,
      resolveParentToken(owner,target),target.allowMove]);
    return binding.acl?.approvedClaim === version && binding.owner === owner ? null : version;
  }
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
  function active(op, target, expectedParent) {
    const current = checkInput(op.customerId);
    const targetNow = readTarget();
    const parentNow = targetNow && resolveParentToken(op.owner, targetNow);
    guard(canWrite() && publishAllowed(op.customerId) && current && eligibleOwner(op.owner,op.customerId) && !current.identityPending && current.owner === op.owner &&
      current.inputVersion === op.inputVersion && files.get(op.customerId)?.operationId === op.id &&
      targetNow?.id === target.id && (!expectedParent || parentNow === expectedParent) &&
      op.lease.until > now(), 409, '客户、负责人或配置已变化，旧发布待核对');
    if (op.lease.until - now() < 60000) hold(op, { lease: { ...op.lease, until: now() + leaseLength } });
    return current;
  }
  // A changed target must never clear an earlier create claim, even when the
  // response was lost. The final check is inside the same transaction as reserve.
  function guardNewDocument(customer) {
    const prefix = customer + '|';
    guard(!bindings.entries().some(([key]) => key.startsWith(prefix)), 409, '客户已有其他目录原件，须先核对原件');
    guard(!creates.entries().some(([key]) => key.startsWith(prefix)), 409, '创建结果待核对，请绑定已找到的原文档');
    guard(!files.get(customer)?.identityHistory?.some(row => row.documentLinks?.length),409,'客户合并前的档案待核对');
  }
  function saveBinding(key, op, target, node, parent, createdForClaim) {
    guard(node?.obj_type === 'docx' && atom(node.obj_token) && atom(node.node_token) &&
      node.parent_node_token === parent && String(node.space_id) === target.space, 409, '文档身份或目录无法核验');
    const binding = { nodeToken: node.node_token, documentId: node.obj_token, parent: node.parent_node_token, owner: op.owner,
      ...(createdForClaim && {createdForClaim}),
      url: target.origin + '/wiki/' + node.node_token, space: target.space, rootNode: target.rootNode,
      base: target.base, table: target.table };
    return storage.transaction(() => {
      const sameDoc = bindings.entries().some(([id, item]) => id !== key && item.documentId === binding.documentId);
      guard(!sameDoc && !bindings.entries().some(([k]) => k.startsWith(op.customerId + '|')), 409, '此文档已绑定或客户档案已有主文档');
      bindings.set(key, binding);
      return binding;
    });
  }
  async function parentFor(op, target, api) {
    const parent = resolveParentToken(op.owner, target) ||
      (op.lease && await ensureParent?.(op.owner,target,api,()=>active(op,target)));
    guard(parent, 409, target.allowSalesSelfSelect
      ? '请先在「我的飞书档案位置」选择你在知识库中的个人目录'
      : '未配置当前负责销售的客户跟进目录');
    await verifyWikiNodeInScope(api, target, parent);
    return parent;
  }

  async function verifyBinding(binding, target, api) {
    const verified = await api.node(binding.nodeToken);
    guard(verified?.node_token === binding.nodeToken && verified?.obj_token === binding.documentId && verified?.obj_type === 'docx' &&
      String(verified.space_id) === target.space, 409, '原文档已移动、删除或权限待核对，保留原绑定');
    return verified;
  }
  function recordAcl(key, next) {
    const signature = ({ status, owner, former, moved, granted, issues, departmentException, approvalReceipt }) =>
      contextHash({ status, owner, former, moved, granted, issues, departmentException, approvalReceipt });
    storage.transaction(() => {
      const hash = signature(next.acl);
      let previous = bindings.get(key)?.lastAclAuditHash;
      if (!previous) {
        // Old bindings have no fingerprint. Read only the newest audit for this binding.
        const row = storage.read(db => db.prepare(`SELECT body FROM documents
          WHERE namespace = ? AND key >= ? AND key < ? ORDER BY rowid DESC LIMIT 1`)
          .get('customer-followup-acl-audit', key + '|', key + '}'));
        if (row) previous = signature(JSON.parse(row.body));
      }
      if (hash !== previous) aclAudit.set(key + '|' + randomUUID(), next.acl);
      bindings.set(key, { ...next, lastAclAuditHash: hash });
    });
  }
  async function reconcile(key, binding, owner, parent, target, api, checked, force = false, receipt = null) {
    if (!force && approvalFor(key.split('|')[0],owner,binding,target)) throw error(409,'存量档案需管理员单独确认迁移');
    if (!force && aclCooling(binding, owner)) return binding;
    const verified = await verifyBinding(binding, target, api);
    if (!force && binding.owner === owner && binding.acl?.status !== 'acl-review-needed') {
      guard(verified.parent_node_token === parent || verified.parent_node_token === binding.parent, 409, '原文档位置有变化，请核对目录权限，保留原绑定');
      return binding;
    }
    checked();
    const previous = binding.recovered || binding.acl?.owner === owner ? binding.acl : null;
    const knownFormer = [...new Set([...(previous?.former || []), binding.owner, ...formerOwnersFor(key.split('|')[0])])]
      .filter(id => id && id !== owner && !isPlaceholder(id));
    const pending = { status: 'acl-review-needed', owner, at: date(), former: knownFormer,
      fromDirectory: previous?.fromDirectory || binding.parent, issues: ['客户转接后正在核对原档案权限'] };
    const cooling = storage.transaction(() => {
      const latest = bindings.get(key);
      if (!force && aclCooling(latest, owner)) return latest;
      bindings.set(key, { ...latest, acl: pending });
      return null;
    });
    if (cooling) return cooling;
    const approval=approvalFor(key.split('|')[0],owner,binding,target);
    const retainedDepartmentEditor=receipt && approval && binding.recovered ?
      await departmentException({customer:key.split('|')[0],owner,former:knownFormer,space:target.space,
        node:binding.nodeToken,doc:binding.documentId,destination:parent,approval}) : null;
    checked();
    const acl = await reconcileFollowupAcl({ api, retainedDepartmentEditor, isPlaceholder, binding: { ...binding, acl: pending }, target, owner, parent, verified,
      membersFor, active: checked, now, formerOwners: knownFormer, isCurrentMember });
    checked();
    if (receipt) acl.approvalReceipt = receipt;
    if (acl.status === 'verified' && force) {
      const version = approvalFor(key.split('|')[0],owner,binding,target);
      if (version || binding.acl?.approvedClaim) acl.approvedClaim = version || binding.acl.approvedClaim;
    }
    const next = { ...bindings.get(key), acl, ...(acl.moved && { owner, parent }) };
    recordAcl(key, next);
    return next;
  }
  async function checkOriginal(op, snapshot, target, api, key) {
    const history = historyFor(target);
    if (activeOnly) {
      guard(!history && target.rootNode,409,'现行档案范围待核实');
      await verifyWikiNodeInScope(api,target,target.rootNode);
      const nodes=await inspectArchiveTree(api,target,null,()=>active(op,target));
      guard(!nodes.some(node=>possibleOriginal(node,op.customerId,snapshot.name)),
        409,'现行目录内可能已有该客户的原件，请先核对绑定');
      return;
    }
    if (!history) return;
    const id = op.customerId;
    const scope=customerScope(id);
    guard(scope && history.tenant===scope.tenant && history.space===target.space && history.rootNode===target.rootNode,
      409,'历史核对范围与当前公司或目录不一致');
    const nodes=await inspectArchiveTree(api,target,history,()=>active(op,target));
    const matches=historyMatches(history,id,snapshot.name,nodes);
    const decision=archiveDecision(history,{id,corp:scope.corp},{matches,complete:true});
    guard(decision!=='review',409,'历史档案疑似重复或原件未核实，请管理员核对');
    if (decision!=='recover') return;
    const b=history.records[id].binding;
    const node=await verifyBinding(b,target,api);
    guard(node.parent_node_token===b.parent && node.node_type==='origin',409,'历史原件位置已变更，请先核对');
    storage.transaction(()=>{
      active(op,target);
      guardNewDocument(id);
      guard(!bindings.entries().some(([,entry])=>entry.documentId===b.documentId),409,'原件已关联其他客户');
      // Only reserve. ACL verification and any move require a separate, versioned approval.
      bindings.set(key,{...b, recovered:true, rootNode:target.rootNode, url:target.origin+'/wiki/'+b.nodeToken});
    });
  }
  async function locate(op, snapshot, target, api, key, parent) {
    let binding = bindings.get(key);
    if (!binding) {
      guardNewDocument(op.customerId);
      const children = await api.children(target.space, parent);
      const docTitle = titleFor(snapshot, target);
      guard(!children.some(node => possibleOriginal(node,snapshot.customerId,snapshot.name) || node.title === docTitle),
        409, '找到可能的旧档案，请先核对并绑定');
      active(op, target, parent);
      storage.transaction(() => {
        guardNewDocument(op.customerId);
        creates.set(key, { operation: op.id, at: date() });
        hold(op, { createRequested: true, phase: 'creating' });
      });
      let node;
      try { node = await api.create(target.space, parent, docTitle); }
      catch (failure) {
        if (failure.definitelyNotSent || isFeishuPermissionDenied(failure)) storage.transaction(() => {
          creates.delete(key);
          hold(op, { createRequested: false });
        });
        throw failure;
      }
      // Retain the returned identifiers even if verification fails or the service restarts.
      storage.transaction(()=>{
        const claim=creates.get(key);
        guard(claim?.operation===op.id,409,'创建回执已变化，请先核对原件');
        creates.set(key,{...claim,nodeToken:node.node_token,documentId:node.obj_token});
      });
      const verified = await api.node(node.node_token);
      active(op,target,parent);
      guard(verified?.node_token === node.node_token && verified?.obj_token === node.obj_token,409,'新建文档读回不一致，保留建档回执');
      binding = saveBinding(key, op, target, verified, parent, claimFor(op.customerId));
    }

    return reconcile(key, binding, op.owner, parent, target, api, () => active(op, target, parent));
  }
  const missingImages = op => Object.values(op.document?.images || {}).some(image => image.status !== 'success');
  function finish(op, table) {
    const attempts = (op.imageAttempts || 0) + 1;
    const retry = missingImages(op);
    hold(op, { ...table, tableIssue: null, phase: retry ? (attempts < 5 ? 'retry' : 'needs-review') : 'synced',
      issue: retry ? '档案正文已同步，部分配图待补发' : null, imageAttempts: retry ? attempts : 0,
      due: retry && attempts < 5 ? now() + 15000 * 2 ** attempts : null });
  }
  async function writeTable(op, api, target, key, binding, content) {
    if (!target.bitableEnabled) {
      finish(op, { table: null, tableSkipped: true });
      return;
    }
    if (op.table?.version === op.version) return finish(op, {});
    const useRich = target.renderMode === 'rich-minutes' && typeof api.appendRich === 'function';
    const row = await syncFollowupBitable({
      api, target, customer: op.customerId, url: binding.url,
      linkText: useRich ? (content.name ? content.name + ' · 跟进纪要' : '跟进纪要') : '跟进档案',
      progress: (content.minutes?.tldr || content.progress?.text || content.picture.stage || '').slice(0, 150) +
        ' · 档案 ' + content.version.slice(0, 12),
      previous: binding.row, expected: expectedRow(op.customerId), active: () => active(op, target),
    });
    active(op, target);
    storage.transaction(() => {
      bindings.set(key, { ...bindings.get(key), row });
      finish(op, { table: { version: op.version, verifiedAt: date(), recordId: row.id }, tableSkipped: false });
    });
  }
  async function run(id, { retry = false, manual = false, decision } = {}) {
    if (storage.readOnly) return;
    const customerId = outbox.get(id)?.customerId;
    if (!customerId || !publishAllowed(customerId) || running.has(customerId)) {
      if (decision) throw error(409, '档案正在同步，请稍后刷新');
      return;
    }
    const op = acquire(id, retry);
    if (!op) {
      if (decision) throw error(409, '档案冲突已变化，请刷新档案');
      return;
    }
    running.add(customerId);
    let documentKey;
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
      const content = publicArchive(versions.get(op.customerId + '|' + op.version));
      guard(content?.version === op.version, 409, '找不到本次已保存的档案版本');
      const current = active(op, target);
      const key = boundKey(op.customerId, target);
      if (!bindings.get(key) && (op.manual || manual || current.autoEligible)) {
        guardNewDocument(customerId);
        await checkOriginal(op,content,target,api,key);
        active(op,target);
      }
      const existing = bindings.get(key);
      if (approvalFor(customerId,op.owner,existing,target)) {
        hold(op, { phase:'needs-review',issue:'转接后的飞书访问权限待核对',due:null });
        return;
      }
      if (op.basic && existing && existing.recovered) {
        hold(op,{phase:'superseded',issue:'保留原件，等待最新完整纪要'});
        return;
      }
      if (manual && !op.manual) hold(op, { manual: true });
      documentKey = key;
      const denial = denied.get(key);
      if (denial?.due > now()) {
        hold(op, { phase: 'permission-denied', issue: '飞书档案缺少编辑权限', due: denial.due });
        return;
      }
      const oldTask = !existing && op.manual == null && source.tasks?.get(files.get(customerId)?.latestTask);
      const manualCreation = op.manual ?? (oldTask && oldTask.operationId === op.id ? oldTask.manual : !target.auto);
      if (!existing && !manualCreation && !current.autoEligible) {
        hold(op, { phase: 'ineligible', issue: '暂无已提交的沟通记录' });
        return;
      }
      let binding;
      let resolvedParent;
      if (existing && aclCooling(existing, op.owner)) {
        binding = existing;
      } else if (op.document && !missingImages(op) && existing?.owner === op.owner && existing.acl?.status !== 'acl-review-needed') {
        binding = existing;
      } else {
        resolvedParent = await parentFor(op, target, api);
        binding = await locate(op, content, target, api, key, resolvedParent);
      }
      if (binding.acl?.status === 'acl-review-needed') {
        hold(op, { phase: 'needs-review', issue: '转接后的飞书访问权限待核对', url: binding.url });
        if (decision) throw error(409, '转接后的飞书访问权限待核对');
        return;
      }
      if (!op.document || decision || missingImages(op)) {
        const checked = () => { decision?.assertCurrent?.(); active(op, target, resolvedParent); };
        const useRich = target.renderMode === 'rich-minutes' && typeof api.appendRich === 'function' &&
          (!binding.ledger?.anchors || binding.ledger.rich === true);
        if (missingImages(op) && !decision) {
          guard(useRich && target.enableGraphics !== false && op.document.documentId === binding.documentId &&
            Object.entries(op.document.images).every(([slot, image]) =>
              image.blockId && image.blockId === binding.ledger?.images?.[slot]?.blockId),
          409, '档案配图或发布模式已变化，请核对');
        }
        const rowUrl = target.bitableEnabled ? target.origin + '/base/' + target.base + '?table=' + target.table +
          (binding.row?.id ? '&record=' + binding.row.id : '') : '';
        const workbenchUrl = workbenchUrlFor(op.customerId) || '';
        await api.probeWrite?.(binding.documentId);
        checked();
        const result = useRich
          ? await publishRichDoc({
            key, binding, api, target, op, content, units: previous => memoUnits(content, previous),
            rowUrl, workbenchUrl, active: checked, decision,
            reportConflict: conflict => hold(op, { conflict, phase: 'needs-review', issue: '飞书 AI 概览已有人工修改' }),
          })
          : await publishClassicDoc({
            key, binding, api, target, op, decision,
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
          ...(result.images && { images: result.images, documentId: binding.documentId }),
          rich: Boolean(result.rich), overview: result.frozen ? 'kept-feishu' : 'synced' },
        url: binding.url, conflict: null, phase: 'partial', issue: null });
      }
      if (denial) denied.delete(key);
      documentKey = null;
      await writeTable(op, api, target, key, binding, content);
    } catch (failure) {
      if (documentKey && isFeishuPermissionDenied(failure) && !(decision && failure instanceof RequestError)) {
        const due = now() + cooldown;
        storage.transaction(() => {
          denied.set(documentKey, { status: 'permission-denied', due });
          hold(op, { phase: 'permission-denied', issue: '飞书档案缺少编辑权限', due });
        });
        return;
      }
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
    const history = historyFor(target);
    guard(publishAllowed(id) && (!history || !Object.hasOwn(history.records,id)),409,'历史档案须先恢复原件并核验');
    const virtual = { customerId: id, owner };
    const parent = await parentFor(virtual, target, api);
    const node = await api.node(nodeToken);
    guard(checkInput(id)?.owner === owner && !checkInput(id)?.identityPending, 409, '客户身份或负责人已变化');
    return saveBinding(boundKey(id, target), virtual, target, node, parent);
  }
  async function migrateOwnerDocuments(ownerId, newParentToken) {
    const target = readTarget();
    const api = target && canWrite() && transport();
    if (!target || !api || !target.allowMove) return { moved: 0, skipped: 0, failed: [] };
    let moved = 0, skipped = 0;
    const failed = [];
    for (const [key, binding] of bindings.entries()) {
      const [customerId, targetId] = key.split('|');
      if (!publishAllowed(customerId) || targetId !== target.id || binding.owner !== ownerId || ownerFor(customerId) !== ownerId) continue;
      if (approvalFor(customerId,ownerId,binding,target)) { skipped++; continue; }
      if (binding.parent === newParentToken) { skipped++; continue; }
      try {
        const check = () => guard(canWrite() && eligibleOwner(ownerId,customerId) && readTarget()?.id === target.id && readTarget().allowMove &&
          ownerFor(customerId) === ownerId && resolveParentToken(ownerId,readTarget()) === newParentToken &&
          bindings.get(key)?.documentId === binding.documentId,409,'归属或目录已变化');
        await verifyWikiNodeInScope(api,target,newParentToken);
        check();
        const updated = await reconcile(key,binding,ownerId,newParentToken,target,api,check,true);
        if (updated.acl?.status === 'verified') moved++;
        else failed.push({customerId,reason:updated.acl?.issues?.[0] || '移动后父目录未确认'});
      } catch (err) {
        failed.push({ customerId, reason: err.message || '移动失败' });
      }
    }
    return { moved, skipped, failed };
  }
  async function syncLinkBackfill(customerId) {
    const target = readTarget();
    if (!target?.bitableEnabled || !canWrite() || storage.readOnly) return false;
    const opId = files.get(customerId)?.operationId;
    const op = opId && outbox.get(opId);
    if (!op || !op.document || op.table?.version === op.version) return false;
    await run(opId, { retry: true });
    return outbox.get(opId)?.table?.version === op.version;
  }

  function aclStatus(customer, owner) {
    const target = readTarget();
    const key = target && boundKey(customer, target);
    const binding = key && bindings.get(key);
    if (!binding) return null;
    const claimVersion = approvalFor(customer,owner,binding,target);
    if (claimVersion) {
      const authorized=Boolean(recordedApproval(customer,owner,claimVersion));
      const issues=authorized && binding.acl?.issues?.length ? binding.acl.issues :
        [authorized?'已收到授权，后台将自动续办原件迁移':'请管理员授权将原件迁至现负责人目录'];
      return {status:'acl-review-needed',claimVersion,authorized,at:binding.acl?.at,issues};
    }
    if (binding.acl?.owner !== owner && binding.owner !== owner) {
      return { status: 'acl-review-needed', issues: ['客户已转接，飞书档案权限待核对'] };
    }
    if (denied.get(key)) return { status: 'permission-denied', issues: ['飞书档案缺少编辑权限'] };
    const acl = binding.acl;
    return acl ? { status:acl.status, issues:acl.issues, at:acl.at, organizationReadable:acl.organizationReadable,
      ...(acl.departmentException && {departmentException:true}),
      checks:{ directory:!!acl.directoryVerified, document:!!acl.documentVerified, moved:!!acl.moved,
        incoming:!!acl.granted, former:!!acl.formerVerified } } : null;
  }
  function needsMigration(customer) {
    const target = readTarget();
    const binding = target && bindings.get(boundKey(customer, target));
    return Boolean(binding && !binding.ledger?.anchors);
  }
  async function tickAcl(only, authorized = () => {}, confirmation) {
    const target = readTarget(), api = target && canWrite() && transport();
    if (storage.readOnly || !api) return;
    for (const [key, binding] of bindings.entries()) {
      const [customer, targetId] = key.split('|');
      if (targetId !== target.id || !publishAllowed(customer) || running.has(customer) || only && customer !== only) continue;
      const owner = ownerFor(customer);
      const approval = approvalFor(customer,owner,binding,target);
      const receipt=approval && recordedApproval(customer,owner,approval);
      if (approval && (only ? confirmation!==approval : !receipt)) continue;
      if (only && confirmation && approval !== confirmation) continue;
      const resume=receipt && (receipt!==binding.acl?.approvalReceipt ||
        binding.acl?.issues?.includes('负责人飞书身份待核对') && binding.acl.former?.some(isPlaceholder));
      if (!owner || !only && !resume && (binding.owner === owner && binding.acl?.status !== 'acl-review-needed' ||
          aclCooling(binding, owner))) continue;
      running.add(customer);
      let expectedParent = resolveParentToken(owner, target);
      const checked = () => {
        authorized();
        if (receipt) guard(recordedApproval(customer,owner,approval)===receipt &&
          approvalFor(customer,owner,binding,target)===approval,409,'迁档授权或目标目录已变化');
        guard(!checkInput(customer)?.identityPending && claimFor(customer) === expectedClaim,
          409,'客户身份或认领批次待核对');
        guard(canWrite() && eligibleOwner(owner,customer) && readTarget()?.id === target.id && readTarget().allowMove === target.allowMove &&
          resolveParentToken(owner, readTarget()) === expectedParent && ownerFor(customer) === owner &&
          bindings.get(key)?.documentId === binding.documentId && bindings.get(key)?.nodeToken === binding.nodeToken,
          409, '档案归属或目录配置已变更');
      };
      const expectedClaim = claimFor(customer);
      try {
        checked();
        if (!expectedParent && only && ensureParent) {
          const token = await ensureParent(owner,target,api,checked);
          if (token) expectedParent = token;
          checked();
        }
        let parent;
        try { parent = await parentFor({ owner }, target, api); }
        catch { checked(); }
        const updated = await reconcile(key, binding, owner, parent, target, api, checked, Boolean(only || receipt),receipt);
        if (updated.acl?.status === 'verified') {
          if (only && denied.get(key)) {
            guard(await api.probeWrite?.(binding.documentId) === true,409,'飞书正文编辑权限尚未确认');
            checked();
            denied.delete(key);
          }
          // Imported bindings can have no local publishing job. Verification is
          // already complete and must not be overwritten by an invalid lookup.
          const operationId = files.get(customer)?.operationId;
          const op = operationId && outbox.get(operationId);
          if (op?.owner === owner && op.phase === 'needs-review' && op.issue === '转接后的飞书访问权限待核对') {
            outbox.set(op.id, { ...op, phase: 'queued', due: null });
          }
        }
      } catch {
        try {
          checked();
          const acl = { ...bindings.get(key)?.acl, status: 'acl-review-needed', owner, at: date(),
            issues: ['原档案或新负责人目录无法核验'], ...(receipt && {approvalReceipt:receipt}) };
          recordAcl(key, { ...bindings.get(key), acl });
        } catch { /* A newer handoff will be reconciled on the next pass. */ }
      } finally {
        running.delete(customer);
      }
      break;
    }
  }
  function permissionDeniedCount() {
    const target = readTarget();
    return target ? denied.entries().filter(([key]) => key.endsWith('|' + target.id)).length : 0;
  }
  function isBound(customer) {
    const target = readTarget();
    return Boolean(target && bindings.get(boundKey(customer, target)));
  }
  // 列表筛选一次取全，不逐户查绑定。
  function boundCustomers() {
    const target = readTarget(), suffix = target && '|' + target.id;
    return new Set(target ? bindings.entries().filter(([key]) => key.endsWith(suffix)).map(([key]) => key.slice(0, -suffix.length)) : []);
  }
  async function retryAcl(id, authorized, confirmation) {
    guard(id && isBound(id) && canWrite() && !storage.readOnly && transport() && !running.has(id),409,'档案不可用或正在核验');
    const target = readTarget(), owner = ownerFor(id);
    const approval = approvalFor(id,owner,bindings.get(boundKey(id,target)),target);
    guard(!checkInput(id)?.identityPending && (!approval || confirmation === approval && typeof authorized === 'function'),
      409,'客户身份、目录或档案审批信息已变化，请重新核验');
    await tickAcl(id, authorized, confirmation);
    return aclStatus(id,ownerFor(id));
  }
  return { run, bind, aclStatus, isBound, boundCustomers, permissionDeniedCount, needsMigration, tickAcl, retryAcl, migrateOwnerDocuments, syncLinkBackfill, async tick() {
    const target = readTarget();
    if (!target || !canWrite() || storage.readOnly) return;
    if (!autoPublish()) return;
    await tickAcl();
    const found = outbox.entries().find(([, row]) => publishAllowed(row.customerId) && ['queued', 'waiting-target', 'retry', 'permission-denied', 'partial', 'creating', 'writing-document'].includes(row.phase) &&
      (!row.lease || row.lease.until <= now()) && (!row.due || row.due <= now()));
    if (found) await run(found[0]);
  } };
}
