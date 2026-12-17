import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';
import { createFollowupBitable, syncFollowupBitable } from '../sales-inbox/followup-bitable.mjs';
import { createFollowupFeishuTransport, createFollowupPublisher, parseWikiNodeToken, validateFollowupTarget, verifyWikiNodeInScope } from '../sales-inbox/followup-feishu.mjs';
import { createRichMinutesLedger } from '../sales-inbox/followup-docx-ledger.mjs';
import { buildRichTodoAndLinksBlocks } from '../sales-inbox/followup-minutes-renderer.mjs';
import { createCustomerFollowup } from '../sales-inbox/customer-followup.mjs';
import { createFollowupServices } from '../sales-inbox/core/followup.mjs';
import { renderFollowupGraphics } from '../sales-inbox/followup-graphics.mjs';
import { businessDate } from '../sales-inbox/sales-daily.mjs';
import { baseAt, customer, msg, owner, scope, secondOwner } from './fixtures/followup-data.mjs';

function richFakeFeishu() {
  const spaces = [{ space_id: 'space-100', name: '销售客户跟进知识库', description: '全员一户一档' }];
  const nodes = new Map([
    ['root-sales', { node_token: 'root-sales', parent_node_token: '', space_id: 'space-100', node_type: 'origin', obj_type: 'docx', title: '客户跟进总目录', has_child: true }],
    ['team-east', { node_token: 'team-east', parent_node_token: 'root-sales', space_id: 'space-100', node_type: 'origin', obj_type: 'docx', title: '华东一组', has_child: true }],
    ['folder-a', { node_token: 'folder-a', parent_node_token: 'team-east', space_id: 'space-100', node_type: 'origin', obj_type: 'docx', title: '测试销售甲｜客户档案', has_child: false }],
    ['folder-other-root', { node_token: 'folder-other-root', parent_node_token: '', space_id: 'space-100', node_type: 'origin', obj_type: 'docx', title: '财务制度（禁止写入）', has_child: false }],
  ]);
  const documents = new Map();
  const tableFields = new Map([['同步键', 1], ['人工备注', 1]]);
  const tableRow = { record_id: 'recSmart1', fields: { 同步键: [{ text: customer }], 人工备注: '老板保留' } };
  const uploads = [];
  const replacedImages = [];
  const grants = [];
  const moves = [];
  let seq = 0;

  return {
    spacesList: spaces, nodes, documents, tableFields, tableRow, uploads, replacedImages, grants, moves,
    async spaces() { return structuredClone(spaces); },
    async node(token) { return structuredClone(nodes.get(token)); },
    async children(space, parent) {
      return [...nodes.values()].filter(n => n.space_id === space && (parent ? n.parent_node_token === parent : !n.parent_node_token));
    },
    async create(space, parent, title) {
      const id = ++seq;
      const node = { node_token: 'wiki-doc-' + id, obj_token: 'docx-' + id, obj_type: 'docx', node_type: 'origin',
        space_id: space, parent_node_token: parent || '', title, has_child: false };
      nodes.set(node.node_token, node);
      documents.set(node.obj_token, {
        revision: 1,
        blocks: [{ id: 'human-bottom', parent: node.obj_token, type: 2, text: '销售手写私密备注', style: 'human', raw: { block_id: 'human-bottom', block_type: 2 } }],
      });
      return structuredClone(node);
    },
    async createFolder(space, parent, title) {
      const id = ++seq;
      const node = { node_token: 'wiki-dir-' + id, obj_token: 'dir-doc-' + id, obj_type: 'docx', node_type: 'origin',
        space_id: space, parent_node_token: parent || '', title, has_child: false };
      nodes.set(node.node_token, node);
      return structuredClone(node);
    },
    async move(space, token, parent) {
      moves.push({ space, token, parent });
      nodes.get(token).parent_node_token = parent;
      return structuredClone(nodes.get(token));
    },
    async readDoc(id) {
      const doc = documents.get(id);
      if (!doc) throw Object.assign(new Error('文档不存在'), { status: 404 });
      return structuredClone(doc);
    },
    async appendRich(id, revision, _token, { childrenId, descendants, index }) {
      const doc = documents.get(id);
      if (doc.revision !== revision) throw Object.assign(new Error('版本冲突'), { status: 409 });
      const byTemp = new Map(descendants.map(n => [n.block_id, n]));
      const idMap = new Map();
      for (const n of descendants) idMap.set(n.block_id, 'rb-' + (++seq));
      const rootAdded = [];
      const childAdded = [];
      for (const n of descendants) {
        const realId = idMap.get(n.block_id);
        const isRoot = childrenId.includes(n.block_id);
        const parentNode = descendants.find(p => (p.children || []).includes(n.block_id));
        const parentId = isRoot ? id : (parentNode ? idMap.get(parentNode.block_id) : id);
        const contentObj = Object.values(n).find(v => Array.isArray(v?.elements));
        const text = contentObj ? contentObj.elements.map(e => e.text_run?.content || '').join('') : '';
        const block = {
          id: realId, parent: parentId, type: n.block_type, text,
          style: 'rich-' + n.block_type + '-' + text,
          raw: { ...n, block_id: realId, parent_id: parentId, children: (n.children || []).map(c => idMap.get(c)) },
        };
        if (isRoot) rootAdded.push(block);
        else childAdded.push(block);
      }
      // Order rootAdded strictly by childrenId
      const orderedRoots = childrenId.map(tid => rootAdded.find(b => b.id === idMap.get(tid))).filter(Boolean);
      const currentRoots = doc.blocks.filter(b => b.parent === id);
      const nonRoots = doc.blocks.filter(b => b.parent !== id);
      currentRoots.splice(index, 0, ...orderedRoots);
      doc.blocks = [...currentRoots, ...nonRoots, ...childAdded];
      doc.revision++;
      return {
        document_revision_id: doc.revision,
        block_id_relations: [...idMap.entries()].map(([temporary_block_id, block_id]) => ({ temporary_block_id, block_id })),
      };
    },
    async remove(id, revision, _token, start, end) {
      const doc = documents.get(id);
      if (doc.revision !== revision) throw Object.assign(new Error('版本冲突'), { status: 409 });
      const roots = doc.blocks.filter(b => b.parent === id);
      const removedIds = new Set(roots.slice(start, end).map(b => b.id));
      assert.ok(!removedIds.has('human-bottom'), '不可删除底部人工备注');
      roots.splice(start, end - start);
      doc.blocks = [...roots, ...doc.blocks.filter(b => b.parent !== id && !removedIds.has(b.parent))];
      doc.revision++;
      return { document_revision_id: doc.revision };
    },
    async uploadImage(imageBlockId, fileName, buffer) {
      uploads.push({ imageBlockId, fileName, size: buffer.length });
      return 'file_tok_' + uploads.length;
    },
    async replaceImage(docId, imageBlockId, revision, _token, { fileToken, width, height }) {
      const doc = documents.get(docId);
      if (doc.revision !== revision) throw Object.assign(new Error('版本冲突'), { status: 409 });
      replacedImages.push({ docId, imageBlockId, fileToken, width, height });
      const blk = doc.blocks.find(b => b.id === imageBlockId);
      if (blk) blk.raw.image = { token: fileToken, width, height };
      doc.revision++;
      return { document_revision_id: doc.revision };
    },
    async grant(resource, member) { grants.push({ resource, member }); },
    async members() { return []; },
    async linkSharing() { return 'closed'; },
    async probeAccess() { return 'denied'; },
    ...createFollowupBitable(async (path, { method = 'GET', payload } = {}) => {
      if (path.endsWith('/fields') && method === 'GET') {
        return { has_more: false, items: [...tableFields.entries()].map(([field_name, type]) => ({ field_name, type })) };
      }
      if (path.endsWith('/fields') && method === 'POST') {
        tableFields.set(payload.field_name, payload.type);
        return { field: { field_id: 'fld_' + tableFields.size, field_name: payload.field_name, type: payload.type } };
      }
      if (path.endsWith('/records/search')) {
        return { has_more: false, items: [structuredClone(tableRow)] };
      }
      if (method === 'PUT') {
        Object.assign(tableRow.fields, payload.fields);
        return { record: structuredClone(tableRow) };
      }
      throw new Error('Unexpected bitable path: ' + path);
    }),
  };
}

test('PNG infographic renderer generates valid summary-card and journey-flow PNGs on Windows and degrades safely elsewhere', async () => {
  const snapshot = {
    customerId: customer, name: '星辰教培张总', owner,
    picture: {
      stage: '跟进中', activePurchaseId: 'item-a',
      contact: { stopped: false, canFollow: true, description: '企微优先' },
      fields: { company: { value: '星辰教培机构' }, needs: { value: '5人团队短视频内训' }, budget: { value: '3-5万' }, decision: { value: '本人拍板' } },
      purchases: [{ id: 'item-a', name: '年度陪跑营', grade: 'A', restriction: 'open', blockers: ['待确认专票与团购价'],
        fields: { needs: { value: '团队转化提升' }, budget: { value: '3-5万' }, decision: { value: '本人拍板' } } }],
      actions: [{ id: 'a1', type: 'appointment', state: 'pending', text: '电话核对5人团报方案', owner, at: '2026-11-27T15:00:00+08:00' }],
    },
    coverage: { done: 3, total: 3, through: baseAt },
    lastSales: baseAt, lastReply: baseAt,
    recommendation: { state: 'reply', label: '优先回复费用问题', why: '客户追问团购价', blocker: '5人团购报价待发', action: '发送书面报价并电话确认', days: 1, attempts: 1 },
    notes: [{ at: baseAt, channel: '企微', title: '确认5人参训意向', summary: '客户希望开6%专票', customer: [{ text: '5个人能不能优惠点', at: baseAt }], sales: [], results: [] }],
  };
  const degraded = await renderFollowupGraphics(snapshot, { platform: 'linux' });
  assert.equal(degraded.degraded, true);
  assert.equal(degraded.summaryPng, null);

  if (process.platform === 'win32') {
    const rendered = await renderFollowupGraphics(snapshot);
    assert.equal(rendered.degraded, false);
    assert.ok(rendered.summaryPng?.buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])));
    assert.ok(rendered.journeyPng?.buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])));
    assert.equal(rendered.summaryPng.width, 1360);
    assert.equal(rendered.journeyPng.width, 560);
  }
});

test('Feishu API uploadMedia posts multipart/form-data and Bitable ensureLinkField creates trailing URL column', async () => {
  let captured;
  const api = createFeishuApi({
    appId: 'cli_test', appSecret: 'sec_test',
    async fetchImpl(url, init) {
      if (String(url).includes('/tenant_access_token/')) return Response.json({ code: 0, tenant_access_token: 'tok', expire: 7200 });
      captured = { url: String(url), method: init.method, headers: init.headers, body: Buffer.from(init.body).toString('utf8') };
      return Response.json({ code: 0, data: { file_token: 'boxcnImg123' } });
    },
  });
  const token = await api.uploadMedia({ fileName: 'summary-card.png', buffer: Buffer.from('PNGDATA'), parentNode: 'blkImg01' });
  assert.equal(token, 'boxcnImg123');
  assert.match(captured.url, /\/drive\/v1\/medias\/upload_all$/);
  assert.match(captured.headers['content-type'], /^multipart\/form-data; boundary=/);
  assert.match(captured.body, /name="parent_type"\r\n\r\ndocx_image/);
  assert.match(captured.body, /name="parent_node"\r\n\r\nblkImg01/);
  assert.match(captured.body, /filename="summary-card\.png"/);

  const fake = richFakeFeishu();
  const target = { base: 'base1', table: 'tbl1', keyField: '同步键', linkField: '跟进纪要', progressField: '' };
  const created = await fake.ensureLinkField(target);
  assert.equal(created.created, true);
  assert.equal(created.type, 'url');
  const again = await fake.ensureLinkField(target);
  assert.equal(again.existed, true);
  const receipt = await syncFollowupBitable({
    api: fake, target, customer, url: 'https://corp.feishu.cn/wiki/wiki-doc-1', linkText: '客户A · 跟进纪要', active() {},
  });
  assert.equal(receipt.id, 'recSmart1');
  assert.deepEqual(fake.tableRow.fields.跟进纪要, { text: '客户A · 跟进纪要', link: 'https://corp.feishu.cn/wiki/wiki-doc-1' });
  assert.equal(fake.tableRow.fields.人工备注, '老板保留');
});

test('Smart-minutes rich Docx ledger writes 5 Heading anchors, Grid+Image, Table, Todo, preserves human notes and writes Bitable link', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-smart-minutes-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storage = initializeWorkbench(dir);
  const api = richFakeFeishu();
  await api.ensureLinkField({ base: 'base1', table: 'tbl1', keyField: '同步键', linkField: '跟进纪要' });

  const target = validateFollowupTarget({
    enabled: true, allowSalesSelfSelect: true, allowSalesCreateFolder: true,
    space: 'space-100', spaceName: '销售客户跟进知识库', rootNode: 'root-sales',
    linkField: '跟进纪要', progressField: '', bitableEnabled: true,
    renderMode: 'rich-minutes', enableGraphics: true, baseUrl: 'https://corp.feishu.cn',
  }, { base: 'base1', table: 'tbl1', keyField: '同步键', url: 'https://corp.feishu.cn/base/base1' });

  const ownerLocations = storage.doc('followup-owner-locations');
  ownerLocations.set(owner.id, { personId: owner.id, space: 'space-100', nodeToken: 'folder-a', title: '测试销售甲｜客户档案',
    pathTitles: ['客户跟进总目录', '华东一组', '测试销售甲｜客户档案'] });

  const lead = { id: customer, name: '星辰教培张总', owner, events: [], stage: '跟进中' };
  const messages = [
    msg('m1', '我们有5个老师需要培训，想问下团报价格和开票方式'),
    msg('m2', '可以走企业团报通道，明下午3点电话把方案过一遍', 'outgoing'),
  ];
  let publisher;
  const service = createCustomerFollowup({
    storage, getLead: id => id === customer ? lead : null, readMessages: () => messages,
    dossierFor: () => ({ fields: { company: { label: '机构', value: '星辰教培', state: 'value' } } }),
    ratingFor: () => ({ activePurchaseId: 'item-a', active: scope[0], items: scope, canFollow: true }),
    readTarget: () => target, ownerLocationFor: id => ownerLocations.get(id), dateFor: businessDate,
    publish: { run: (...args) => publisher.run(...args), tick: () => publisher.tick(),
      aclStatus: (...args) => publisher.aclStatus(...args), needsMigration: id => publisher.needsMigration(id) },
  });
  const fakePng = { buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), width: 1360, height: 640, fileName: 'summary-card.png' };
  const fakeFlow = { buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]), width: 560, height: 420, fileName: 'journey-flow.png' };
  publisher = createFollowupPublisher({
    storage, source: service.source, readTarget: () => target, transport: () => api,
    ownerLocationFor: id => ownerLocations.get(id),
    workbenchUrlFor: id => 'https://sales.example.com/sales/team?customer=' + id,
    checkInput: service.checkInput, membersFor: id => [{ member_id: id, member_type: 'userid' }],
    generateGraphics: async () => ({ specs: { summaryHash: 'h1', journeyHash: 'h2' }, summaryPng: fakePng, journeyPng: fakeFlow }),
  });

  const task = service.requestTask(customer, owner.id, true, undefined, { manual: true });
  const claim = service.claim(task.id);
  const ctx = service.service.context(claim, {});
  const u = ctx.units[0];
  const saved = await service.service.save(claim, {
    inputVersion: ctx.inputVersion,
    minutes: {
      tldr: '客户计划5人团队参训，核心关注团报折扣与开票方式，已约定明下午电话确认方案。',
      summaryCard: {
        headline: '客户全景档案：星辰教培张总',
        needs: ['5人团队短视频与转化内训'],
        purchases: ['销售工作台 · A级 · 预算2万'],
        progress: ['已约明下午3点电话沟通方案'],
        blockers: ['团报价格与专票口径待确认'],
        strategy: ['准备5人团报方案并在电话中锁定时间'],
        journeySteps: [{ label: '确认5人意向', at: '11-25 15:30', detail: '追问团报价格与开票', tone: 'teal' }],
      },
      topics: [{ title: '核心诉求与报价', points: ['5位老师共同参训', '关注企业团报折扣与开票'] }],
      milestones: [{ date: '2026-11-25', actor: '张总 / 测试销售甲', summary: '明确5人团报意向，约好次日电话' }],
      todos: [{ kind: 'confirmed', text: '明下午3点电话核对5人团报方案', due: '2026-11-26 15:00' }],
    },
    notes: [{
      unit: u.id, title: '确认5人团报意向与开票需求', summary: '客户明确5人参训，约定明下午电话细聊',
      factsUpdated: ['明确参训人数为5人'],
      customer: [{ ref: u.sources[0].ref, text: '5个老师需要培训' }],
      sales: [{ ref: u.sources[1].ref, text: '可以走企业团报通道' }],
      results: [{ ref: u.sources[1].ref, text: '明下午3点电话把方案过一遍' }],
      blockers: [], purchaseIds: ['item-a'],
    }],
  });
  assert.equal(saved.publish.synced, true);
  assert.equal(saved.publish.document.rich, true);

  const doc = [...api.documents.values()][0];
  const types = new Set(doc.blocks.map(b => b.type));
  assert.ok(types.has(3), 'Heading 1 outline anchors');
  assert.ok(types.has(4), 'Heading 2 titled minutes');
  assert.ok(types.has(15), 'Quote verified evidence');
  assert.ok(types.has(17), 'Todo checkboxes');
  assert.ok(types.has(24) && types.has(25), '2-column Grid layout');
  assert.ok(types.has(27), 'Image blocks');
  assert.ok(types.has(31) && types.has(32), 'Native Feishu Table');
  assert.equal(api.uploads.length, 2, 'Both summary-card and journey-flow PNGs uploaded');
  assert.equal(api.replacedImages.length, 2, 'Both image blocks bound via replace_image');
  assert.ok(doc.blocks.some(b => b.id === 'human-bottom' && b.text === '销售手写私密备注'), 'Human notes untouched');
  assert.equal(api.tableRow.fields.跟进纪要.link, saved.publish.url, 'Main table URL auto-written');
  assert.equal(api.tableRow.fields.跟进纪要.text, '星辰教培张总 · 跟进纪要');
});

test('Sales self-service wiki location enforces scope ancestor chain, prevents duplicate claims, creates folders and migrates docs', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-wiki-loc-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storage = initializeWorkbench(dir);
  const api = richFakeFeishu();
  const settingsData = new Map([['followup', {
    enabled: true, allowSalesSelfSelect: true, allowSalesCreateFolder: true, allowMove: true,
    bitableEnabled: false, space: 'space-100', spaceName: '销售客户跟进知识库', rootNode: 'root-sales',
    baseUrl: 'https://corp.feishu.cn',
  }]]);
  const settings = { env: {}, get: k => settingsData.get(k), setMany: obj => Object.entries(obj).forEach(([k, v]) => settingsData.set(k, v)) };
  const accounts = {
    list: () => [owner, secondOwner],
    directory: {
      get: id => ({ id, feishu_tenant: 't1', feishu_user_id: 'uid_' + id }),
      feishuOpenIdFor: () => null, feishuUnionIdFor: () => null,
    },
    credentialEpoch: () => 1,
  };
  const lead = { id: customer, name: '归档测试客户', owner, events: [], stage: '跟进中' };
  const services = createFollowupServices({
    storage, settings, accounts, getLead: id => id === customer ? lead : null,
    readMessages: () => [msg('m1', '想了解产品报价')],
    dossiers: { view: () => ({ fields: {} }) }, gradeSuggestions: { rating: () => ({ items: [], canFollow: true }) },
    appointmentReviews: { load: () => ({}) },
    feishuTransport: { application: () => null },
    feishuConfig: { base: '', url: 'https://corp.feishu.cn' },
    originalCustomers: () => false, wecomReportTable: () => '', customerMaster: { originalReceipt: () => null },
    canWrite: () => true, isSandbox: () => false, folder: dir, now: () => Date.parse(baseAt),
    companyIdentity: () => ({ tenantKey: 't1' }), autoPublish: () => true,
  });

  // Verify URL parser & multi-level ancestor scope check
  assert.equal(parseWikiNodeToken('https://corp.feishu.cn/wiki/folder-a?from=copy'), 'folder-a');
  const validNested = await verifyWikiNodeInScope(api, validateFollowupTarget(settings.get('followup'), {}), 'folder-a');
  assert.deepEqual(validNested.pathTitles, ['客户跟进总目录', '华东一组', '测试销售甲｜客户档案']);
  await assert.rejects(verifyWikiNodeInScope(api, validateFollowupTarget(settings.get('followup'), {}), 'folder-other-root'), /不在公司指定的客户跟进知识库范围内/);

  // Test location API via custom service wired to richFakeFeishu
  const locService = createFollowupServices({
    storage, settings, accounts, getLead: id => id === customer ? lead : null,
    readMessages: () => [msg('m1', '想了解产品报价')],
    dossiers: { view: () => ({ fields: {} }) }, gradeSuggestions: { rating: () => ({ items: [], canFollow: true }) },
    appointmentReviews: { load: () => ({}) },
    feishuTransport: { application: () => ({ authorized: () => { throw new Error('unused'); } }) },
    feishuConfig: { base: '', url: 'https://corp.feishu.cn' },
    originalCustomers: () => false, wecomReportTable: () => '', customerMaster: { originalReceipt: () => null },
    canWrite: () => true, isSandbox: () => false, folder: dir, now: () => Date.parse(baseAt),
    companyIdentity: () => ({ tenantKey: 't1' }), autoPublish: () => true,
  });
  // Direct location tests using a real-transport-compatible fake authorized handler
  const fakeAppApi = {
    async authorized(path, { method = 'GET', payload } = {}) {
      const u = new URL(path, 'https://open.feishu.cn');
      if (u.pathname === '/wiki/v2/spaces') return { data: { has_more: false, items: api.spacesList } };
      if (u.pathname === '/wiki/v2/spaces/get_node') return { data: { node: await api.node(u.searchParams.get('token')) } };
      if (u.pathname === '/wiki/v2/spaces/space-100/nodes' && method === 'GET') {
        return { data: { has_more: false, items: await api.children('space-100', u.searchParams.get('parent_node_token')) } };
      }
      if (u.pathname === '/wiki/v2/spaces/space-100/nodes' && method === 'POST') {
        return { data: { node: await api.createFolder('space-100', payload.parent_node_token, payload.title) } };
      }
      if (u.pathname.endsWith('/move') && method === 'POST') {
        const token = u.pathname.split('/')[6];
        return { data: { node: await api.move('space-100', token, payload.target_parent_token) } };
      }
      if (u.pathname.includes('/permissions/')) return { data: { items: [] } };
      return { data: {} };
    },
    followupPermissions: () => ({ grant: (r, m) => api.grant(r, m),
      members: r => api.grants.filter(g => g.resource.token === r.token).map(g=>({...g.member,perm:'edit',perm_type:'container'})),
      revoke: () => {}, linkSharing: () => 'closed', probeAccess: () => 'denied' }),
  };
  const live = createFollowupServices({
    storage, settings, accounts, getLead: id => id === customer ? lead : null,
    readMessages: () => [msg('m1', '想了解产品报价')],
    dossiers: { view: () => ({ fields: {} }) }, gradeSuggestions: { rating: () => ({ items: [], canFollow: true }) },
    appointmentReviews: { load: () => ({}) },
    feishuTransport: { application: () => fakeAppApi },
    feishuConfig: { base: '', url: 'https://corp.feishu.cn' },
    originalCustomers: () => false, wecomReportTable: () => '', customerMaster: { originalReceipt: () => null },
    canWrite: () => true, isSandbox: () => false, folder: dir, now: () => Date.parse(baseAt),
    companyIdentity: () => ({ tenantKey: 't1' }), autoPublish: () => true,
  });
  assert.ok(services && locService);
  const saveConfig = () => live.configuration(new Request('https://local.example/api/sales/followup-config',{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({action:'save',config:settingsData.get('followup')}),
  }));
  settings.deploymentManaged = () => true;
  await assert.rejects(saveConfig(),{status:409});
  settings.deploymentManaged = () => false;
  assert.equal((await saveConfig()).status,200);

  // 1. Salesperson A selects nested folder-a via pasted Feishu wiki URL
  const selectA = await live.location(new Request('http://127.0.0.1/sales/team-api/followup-location', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'select', url: 'https://corp.feishu.cn/wiki/folder-a' }),
  }), owner.id);
  assert.equal(selectA.status, 200);
  const bodyA = await selectA.json();
  assert.deepEqual(bodyA.current.pathTitles, ['客户跟进总目录', '华东一组', '测试销售甲｜客户档案']);

  // 2. Salesperson B browses team-east and sees folder-a claimed by A, and is rejected (409) if trying to steal it
  const treeB = await (await live.location(new Request('http://127.0.0.1/sales/team-api/followup-location?view=tree&parent=team-east'), secondOwner.id)).json();
  const seenA = treeB.nodes.find(n => n.nodeToken === 'folder-a');
  assert.equal(seenA.claimedByOther, true);
  assert.equal(seenA.ownerName, owner.name);
  await assert.rejects(live.location(new Request('http://127.0.0.1/sales/team-api/followup-location', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'select', nodeToken: 'folder-a' }),
  }), secondOwner.id), { status: 409 });

  // 3. Salesperson B creates their own personal folder under team-east
  const createB = await (await live.location(new Request('http://127.0.0.1/sales/team-api/followup-location', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'create', parentToken: 'team-east', title: '测试销售乙专属客户库' }),
  }), secondOwner.id)).json();
  assert.equal(createB.created, true);
  assert.deepEqual(createB.current.pathTitles, ['客户跟进总目录', '华东一组', '测试销售乙专属客户库']);
  assert.equal(api.grants.length, 1);
  const repeated = await live.location(new Request('http://127.0.0.1/sales/team-api/followup-location', {
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({action:'create',parentToken:'team-east',title:'测试销售乙专属客户库'}),
  }),secondOwner.id);
  assert.equal((await repeated.json()).current.nodeToken,createB.current.nodeToken);
  assert.equal(api.grants.length,1);

  // 4. Salesperson B cannot select a node outside root-sales
  await assert.rejects(live.location(new Request('http://127.0.0.1/sales/team-api/followup-location', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'select', nodeToken: 'folder-other-root' }),
  }), secondOwner.id), { status: 409 });

  // 5. Salesperson A migrates an existing bound doc when creating a new folder with migrateExisting: true
  const targetId = validateFollowupTarget(settings.get('followup'), {}).id;
  const boundDoc = await api.create('space-100', 'folder-a', '归档测试客户｜跟进纪要');
  storage.doc('customer-followup-bindings').set(customer + '|' + targetId, {
    nodeToken: boundDoc.node_token, documentId: boundDoc.obj_token, parent: 'folder-a', owner: owner.id, space: 'space-100',
  });
  const movedA = await (await live.location(new Request('http://127.0.0.1/sales/team-api/followup-location', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'create', parentToken: 'team-east', title: '测试销售甲新目录', migrateExisting: true }),
  }), owner.id)).json();
  assert.equal(movedA.migration.moved, 1);
  assert.equal(api.nodes.get(boundDoc.node_token).parent_node_token, movedA.current.nodeToken);
});

test('五个新标题、旧锚点刷新、迟到纪要按公司日期归组，批注始终保留', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-followup-days-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storage = initializeWorkbench(dir);
  const api = richFakeFeishu();
  const node = await api.create('space-100', 'folder-a', '测试');
  const key = 'fixture|target', id = node.obj_token;
  const bindings = storage.doc('customer-followup-bindings');
  bindings.set(key, { documentId: id });
  const publish = createRichMinutesLedger({ storage });
  const content = { owner, notes: [], picture: { wecomAccount: '接待乙', stage: '方案报价', purchases: [],
    customerGrade: 'B', systemTags: ['待复核'], contact: { canFollow: false },
    fields: { region: { state: 'value', value: '杭州', manual: true },
      scale: { state: 'value', value: '两所校区', items: [{ at: baseAt, excerpt: '两所校区，手机13800001111，卡号6222 0000 0000 1234' }] } },
    actions: [] }, recommendation: { label: '联络', action: '主动推销测试' }, minutes: {
      tldr: '已经核对校区', todos: [{ kind: 'ai_suggestion', text: '主动推销测试' }, { kind: 'confirmed', text: '客户已约明日交付' }] } };
  let units = [];
  const run = () => publish({ key, binding: bindings.get(key), api, target: { enableGraphics: false },
    op: { version: 'demo' }, content, units: () => units, active() {} });
  const doc = api.documents.get(id);
  const roots = () => doc.blocks.filter(block => block.parent === id);
  await run();
  const anchors = [...bindings.get(key).ledger.anchors];
  assert.deepEqual(roots().filter(block => block.type === 3).map(block => block.text),
    ['状态名片与画像', '沟通与电话纪要', 'AI 诊断与下一步约定', '相关链接', '人工与主管批注区']);
  const table = doc.blocks.find(block => block.type === 31);
  const byId = new Map(doc.blocks.map(block => [block.id, block]));
  const cells = table.raw.children.map(id => byId.get(byId.get(id).raw.children[0]).text);
  assert.deepEqual(cells.slice(0, 10), ['字段', '当前值', '客户原话', '时间', '来源', '所在城市', '杭州', '待确认', '待确认', '人工']);
  assert.equal(cells.length, 35);
  assert.match(cells[17], /两所校区.*号码已隐藏.*卡号已隐藏/);
  assert.equal(cells[19], 'AI');
  const text = doc.blocks.map(block => block.text).join(' ');
  for (const label of ['接待乙', '待复核', '勿扰', '已约明日交付', '已经核对校区']) assert.ok(text.includes(label));
  assert.doesNotMatch(text, /主动推销测试|13800001111|6222/);
  const normal = buildRichTodoAndLinksBlocks({ ...content, picture: { ...content.picture, contact: { canFollow: true } } });
  assert.match(JSON.stringify(normal.todoPayload), /AI建议·未执行/);

  const human = structuredClone(roots().at(-1));
  const revision = doc.revision;
  await run();
  assert.equal(doc.revision, revision, '相同输入没有正文写入');
  const old = ['总结', '跟进纪要', '待办', '相关链接', '人工备注'];
  anchors.forEach((anchor, i) => { byId.get(anchor).text = old[i]; });
  const unit = (id, at) => ({ id, at, version: id, label: id, quotes: [] });
  units.push(unit('第一通', '2026-12-09T16:01:00Z'), unit('次日来电', '2026-12-10T16:05:00Z'));
  content.picture.wecomAccount = '接待丙';
  await run();
  units.push(unit('补记', '2026-12-10T06:00:00Z'));
  const append = api.appendRich;
  api.appendRich = async (...args) => {
    await append(...args);
    throw new Error('模拟成功插入后回包中断');
  };
  await assert.rejects(run(), /回包中断/);
  api.appendRich = append;
  await run();
  await run();
  assert.deepEqual(roots().filter(block => [4, 5].includes(block.type)).map(block => block.text),
    ['2026-12-10', '第一通', '补记', '2026-12-11', '次日来电']);
  assert.deepEqual(roots().filter(block => block.type === 3).map(block => [block.id, block.text]), anchors.map((id, i) => [id, old[i]]));
  assert.deepEqual(roots().at(-1), human);
  assert.ok(doc.blocks.some(block => block.text.includes('接待丙')));
});
