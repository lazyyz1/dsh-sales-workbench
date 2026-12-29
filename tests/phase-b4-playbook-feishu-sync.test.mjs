import { createPlaybookService } from '../sales-inbox/modules/playbook/index.mjs';
import test from 'node:test';
import { checkSuppression } from '../sales-inbox/modules/playbook/distiller.mjs';
import { normalizeContentHash } from '../sales-inbox/modules/playbook/guard.mjs';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createFeishuApi, createFeishuTransport } from '../sales-inbox/feishu-api.mjs';
import { createFollowupFeishuTransport } from '../sales-inbox/followup-feishu.mjs';
import { ensurePlaybookSchema } from '../sales-inbox/modules/playbook/schema.mjs';
import { PlaybookDocTreeError, verifyDocBlocks } from '../sales-inbox/modules/playbook/doc-tree.mjs';
import { parseStrictBlockMapJson, validatePlaybookBlockMap } from '../sales-inbox/modules/playbook/block-map.mjs';
import { PLAYBOOK_SCENE_DOC_SPECS, MAX_FRESHNESS_MS, classifySync409, ensureSceneDoc,
  recoverOpenSyncOps, resumePlaybookDoc, isPlaybookDocFresh, syncPlaybookPull, syncPlaybookPush,
  verifyPlaybookRootAndAcl } from '../sales-inbox/modules/playbook/feishu-sync.mjs';
import { readRestrictionPolicy, restrictionVersion } from '../sales-inbox/modules/sidebar/restricted-knowledge-sources.mjs';

const root = (children = [], block_id = 'doc') => ({ block_id, children, block_type: 1 });
const rich = content => ({ elements: [{ text_run: { content } }] });
const text = (block_id, content = '', parent_id = 'doc', children = []) =>
  ({ block_id, parent_id, block_type: 2, text: rich(content), children });

function reader(blocks) {
  return createFollowupFeishuTransport({ async authorized(path) {
    if (!path.includes('/blocks')) return { data: { document: { document_id: 'doc', revision_id: 7 } } };
    const params = new URL(path, 'https://example.invalid').searchParams;
    assert.equal(params.get('page_size'), '500');
    assert.equal(params.get('document_revision_id'), '7');
    return { data: params.has('page_token') ? { items: blocks.slice(1) } :
      { items: blocks.slice(0, 1), has_more: true, page_token: 'p' } };
  } });
}

test('B44 原始分页先拒缺根、重号、引用缺失/重复、孤块、父子不一致、环及超界，旧读取保持原行为', async () => {
  const deep = n => [root(['0']), ...Array.from({ length: n }, (_, i) =>
    text(String(i), '', i ? String(i - 1) : 'doc', i + 1 < n ? [String(i + 1)] : []))];
  for (const blocks of [
    [text('a')], [{ block_id: 'doc' }], [root(), root()], [root(['a','a']), text('a')],
    [root(['b']), text('a')], [root(), text('a')], [root(['a']), text('a', '', 'other')],
    [root(['a']), text('a', '', 'doc', ['b'])], [root(['a']), text('a', '', 'doc', ['b','b']), text('b','','a')],
    [root(['doc'])], [root(), text('a','','a',['a'])], [root(), text('a','','b',['b']), text('b','','a',['a'])],
    deep(33), deep(5000),
  ]) await assert.rejects(reader(blocks).readVerifiedDoc('doc'), e =>
    e instanceof PlaybookDocTreeError && e.syncStatus === 'format_review_needed' && !!e.code && !!e.reason);
  assert.equal(verifyDocBlocks('doc', deep(32)).maxDepthReached, 32);
  // Real Feishu brand-new empty docx omits `children` on the page root block.
  const emptyFeishuPage = [{ block_id: 'doc', block_type: 1, page: { elements: [{ text_run: { content: '00_总览' } }], style: { align: 1 } }, parent_id: '' }];
  const emptyVerified = verifyDocBlocks('doc', emptyFeishuPage);
  assert.equal(emptyVerified.ok, true);
  assert.deepEqual(emptyVerified.rootChildren, []);
  assert.equal(verifyDocBlocks('doc', [...emptyFeishuPage, text('a')]).ok, false);
  const long = deep(12000);
  long.at(-1).children.push('0');
  assert.equal(verifyDocBlocks('doc', long, { maxDepth: 15000, maxBlocks: 15000 }).ok, false);
  assert.deepEqual((await reader([root(['a','a','b']), text('a','旧')]).readDoc('doc')).blocks.map(b => b.text), ['旧']);
});

test('B44 禁止容器整树剪除，保留完整 byId，禁止容器内的坏引用仍拒绝', async () => {
  for (const kind of [31,32,27,23,18,30,36,999,29,26,33,'table','table_cell','image','file','sheet','bitable',
    'synced_block','mindnote','iframe','view']) {
    const blocks = [root(['a','ok']), text('ok','安全'), { block_id: 'a', parent_id: 'doc', children: ['cell'],
      ...(typeof kind === 'string' ? { [kind]: {} } : { block_type: kind }) },
    { block_id: 'cell', parent_id: 'a', children: ['nested'], block_type: 32 }, text('nested','不进入','cell')];
    const doc = await reader(blocks).readVerifiedDoc('doc');
    assert.deepEqual(doc.blocks.map(b => b.id), ['a','cell','nested','ok']);
    assert.deepEqual(doc.prunedBlocks.map(b => b.text), ['安全']);
    assert.equal(doc.byId.size, 5);
    blocks[2].children.push('bad');
    await assert.rejects(reader(blocks).readVerifiedDoc('doc'), PlaybookDocTreeError);
  }
});

test('B39 反序列化前拒顶层、嵌套和转义等价重复键，字符串内括号和不同作用域不误判', () => {
  for (const raw of ['{"PB-0001":{},"PB-0001":{}}', '{"a":{"x":1,"x":2}}',
    String.raw`{"a":[{"anchorBlockId":1,"\u0061nchorBlockId":2}]}`,
    String.raw`{"a":1,"\u0061":2}`]) assert.equal(parseStrictBlockMapJson(raw).code, 'DUPLICATE_JSON_KEY');
  for (const raw of ['null','[]','1','true','{','{"a": NaN}','{"a":1,}',String.raw`{"\u00zz":1}`])
    assert.equal(parseStrictBlockMapJson(raw).ok, false);
  const obj = { a: { x: '}"x":' }, b: [{ x: '\\' }] };
  assert.deepEqual(parseStrictBlockMapJson(JSON.stringify(obj)).value, obj);
});

test('B39 映射的作用域、版本、锚点身份、存在性和三类区块唯一性', () => {
  const ids = ['a','b','c','d','e','f'];
  const tree = verifyDocBlocks('doc', [root(ids), ...ids.map(i => text(i, i === 'a' ? 'PB-0001' : i === 'd' ? 'PB-0002' : '正文'))]);
  const first = { anchorBlockId: 'a', metaBlockId: 'b', bodyBlockIds: ['c'] };
  const second = { anchorBlockId: 'd', metaBlockId: 'e', bodyBlockIds: ['f'] };
  const blockMap = { 'PB-0001': first, 'PB-0002': second };
  const currentTemplates = Object.keys(blockMap).map(template_id => ({ template_id, tenant_key: 't', scene_key: 'price' }));
  const check = opts => validatePlaybookBlockMap({ tenantKey: 't', sceneKey: 'price', documentId: 'doc',
    verifiedTree: { ...tree, revision: 3 }, revision: 3, formatVersion: 1, blockMap, currentTemplates, ...opts });
  assert.equal(check().ok, true);
  for (const change of [{ anchorBlockId: 'a' }, { metaBlockId: 'b' }, { bodyBlockIds: ['c'] },
    { bodyBlockIds: ['e'] }, { bodyBlockIds: ['missing'] }, { bodyBlockIds: [] }, { metaBlockId: '' }])
    assert.equal(check({ blockMap: { ...blockMap, 'PB-0002': { ...second, ...change } } }).ok, false);
  for (const opts of [{ tenantKey: 'other' }, { sceneKey: 'icebreak' }, { formatVersion: 2 }, { expectedRevision: 4 },
    { revision: 4 }, { currentTemplates: [] }, { blockMap: 1 }, { rawBlockMapJson: '{"a":1,"a":2}' },
    { blockMap: { ['PB-1234\0']: first } }, { verifiedTree: { ...tree, treeVerified: false } }])
    assert.equal(check(opts).ok, false);
  for (const value of ['PB-0003','PB-0001 PB-0002','无身份']) {
    tree.byId.get('a').text = rich(value);
    assert.equal(check().syncStatus, 'identity_review_needed');
  }
});

const config = { tenantKey: 't', spaceId: 'space', rootNodeToken: 'root', now: 1000 };
function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE sales_private_reviews(id TEXT PRIMARY KEY,tenant_key TEXT NOT NULL,' +
    'status TEXT,payload_json TEXT,lease TEXT,lease_expires_at INTEGER,invalidated_reason TEXT,invalidated_at INTEGER,updated_at INTEGER)');
  ensurePlaybookSchema(db);
  const nodes = new Map(), docs = new Map(), writes = [];
  let seq = 0;
  const add = (node_token, title, parent_node_token) => {
    const obj_token = 'doc_' + node_token;
    const node = { node_token, title, parent_node_token, obj_token, node_type: 'origin', obj_type: 'docx', space_id: 'space' };
    nodes.set(node_token, node);
    docs.set(obj_token, { revision: 1, blocks: [root([], obj_token)] });
    return node;
  };
  add('root', '根', 'parent');
  const api = {
    node: async id => nodes.get(id), linkSharing: async () => 'closed', probeWrite: async () => true,
    members: async () => [], children: async (space, parent) => [...nodes.values()].filter(n => n.parent_node_token === parent),
    create: async (space, parent, title) => add('n' + ++seq, title, parent),
    async readVerifiedDoc(id) {
      assert.equal(db.isTransaction, false);
      const { revision, blocks } = docs.get(id);
      const doc = verifyDocBlocks(id, structuredClone(blocks));
      if (!doc.ok) throw new PlaybookDocTreeError(doc.code, doc.reason);
      return { ...doc, revision, blocks: doc.orderedBlocks };
    },
    async append(id, rev, clientToken, lines) {
      const doc = docs.get(id);
      assert.equal(db.isTransaction, false);
      assert.equal(doc.revision, rev);
      assert.ok(readRestrictionPolicy(db, 't').denied.has(id));
      const children = lines.map(line => text('b' + ++seq, line, id));
      doc.blocks.push(...children);
      doc.blocks[0].children.push(...children.map(b => b.block_id));
      writes.push({ id, rev, clientToken, lines });
      return { children, document_revision_id: ++doc.revision };
    },
    async patch(id, rev, clientToken, blocks) {
      const doc = docs.get(id);
      assert.equal(doc.revision, rev);
      assert.equal(db.isTransaction, false);
      for (const b of blocks) doc.blocks.find(x => x.block_id === b.id).text = rich(b.text);
      writes.push({ id, rev, clientToken, blocks });
      return { document_revision_id: ++doc.revision };
    },
  };
  const ctx = { db, api, storage: db, ...config };
  const ensure = (sceneKey = 'price') => ensureSceneDoc({ ...ctx, parentNodeToken: 'root', sceneKey,
    title: PLAYBOOK_SCENE_DOC_SPECS.find(s => s.sceneKey === sceneKey).title });
  const row = (scene = 'price') => db.prepare('SELECT * FROM sales_playbook_feishu_docs WHERE scene_key=?').get(scene);
  const remote = (scene = 'price') => docs.get(row(scene).document_id);
  const template = (id = 'PB-0001') => db.prepare('SELECT * FROM sales_playbook_templates WHERE template_id=?').get(id);
  function seed(id = 'PB-0001') {
    db.prepare("INSERT INTO sales_playbook_templates (tenant_key,template_id,scene_key,style_tag,title,trigger_pattern,thinking_logic," +
      "reply_skeleton,status,last_evidenced_at,created_at,updated_at) VALUES ('t',?,'price','专业顾问型','沟通','询问情况'," +
      "'先核实目前实际情况','再询问对方时间安排','active',1,1,1)").run(id);
    db.prepare("INSERT INTO sales_playbook_content_versions VALUES ('t',?,1,'hash',1)").run(id);
    db.prepare("INSERT INTO sales_playbook_template_sources (tenant_key,template_id,content_version,source_group_id,source_type," +
      "source_ref,created_at) VALUES ('t',?,1,'g','customer','private-source',1)").run(id);
  }
  const push = (opts = {}, scene) => syncPlaybookPush({ ...ctx, docRow: row(scene), ...opts });
  const pull = opts => syncPlaybookPull({ ...ctx, validateEditedCard: () => true, ...opts });
  const edit = title => {
    remote().blocks[3].text = rich('标题：' + title);
    remote().revision++;
  };
  return { ...ctx, ctx, nodes, docs, add, ensure, row, remote, template, seed, push, pull, edit, writes };
}

async function published(t, all = false) {
  const f = fixture(t);
  if (all) for (const { sceneKey } of PLAYBOOK_SCENE_DOC_SPECS.slice(1)) await f.ensure(sceneKey);
  else await f.ensure();
  f.seed();
  const result = await f.push();
  assert.equal(result.ok, true, JSON.stringify(result));
  return f;
}

test('B09 根 ACL 持续核验，隔离在分享失败时仍永久保留，未知权限不得放行', async t => {
  const f = fixture(t);
  const check = () => verifyPlaybookRootAndAcl({ ...f.ctx, playbookRoot: 'root', allowedEditors: ['editor'] });
  assert.equal((await check()).restrictionVersion, 2);
  f.api.members = async () => [{ member_type: 'openid', member_id: 'other', perm: 'edit' }];
  assert.equal((await check()).aclVerified, false);
  f.api.members = async () => [{ member_type: 'openid', member_id: 'editor', perm: 'full_access' }];
  f.api.linkSharing = async r => r.type === 'docx' ? 'tenant_readable' : 'closed';
  assert.equal((await check()).ok, true);
  f.api.probeWrite = async () => undefined;
  assert.equal((await check()).ok, false);
  f.api.linkSharing = async () => 'anyone_readable';
  assert.equal((await check()).status, 'permission_denied');
  assert.equal(restrictionVersion(f.db, 't'), 2);
});

const ownApp = { member_type: 'app', member_id: 'cli_test_app', perm: 'full_access' };
const editor = { member_type: 'openid', member_id: 'ou_editor_1', perm: 'edit' };
function aclTransport(f) {
  const members = { wiki: [ownApp, editor], docx: [ownApp, editor] };
  const fetchImpl = async url => {
    const { pathname, searchParams } = new URL(url);
    const ok = data => Response.json({ code: 0, data });
    if (pathname.endsWith('/auth/v3/tenant_access_token/internal'))
      return Response.json({ code: 0, tenant_access_token: 'fixture-token', expire: 7200 });
    if (pathname.endsWith('/wiki/v2/spaces/get_node')) return ok({ node: f.nodes.get(searchParams.get('token')) });
    if (pathname.endsWith('/public')) return ok({ permission_public: { link_share_entity: 'closed' } });
    if (pathname.endsWith('/members')) return ok({ items: members[searchParams.get('type')], has_more: false });
    if (pathname.endsWith('/members/auth')) return ok({ auth_result: true });
    const match = pathname.match(/\/docx\/v1\/documents\/([^/]+)(\/blocks)?$/);
    if (match) {
      const doc = f.docs.get(match[1]);
      return ok(match[2] ? { items: doc.blocks, has_more: false } :
        { document: { document_id: match[1], revision_id: doc.revision } });
    }
    assert.fail(pathname);
  };
  const api = createFeishuApi({ appId: 'cli_test_app', appSecret: 'sec', fetchImpl });
  const transport = createFollowupFeishuTransport(api);
  const allowedEditors = ['ou_editor_1'];
  const check = (allowed = allowedEditors) =>
    verifyPlaybookRootAndAcl({ ...f.ctx, api: transport, playbookRoot: 'root', allowedEditors: allowed });
  return { api, transport, members, allowedEditors, check };
}

test('B09 默认应用与跟进传输只暴露只读 appId，严格名单下根及场景均通过且不冻结', async t => {
  const f = await published(t);
  const { api, transport, allowedEditors, check } = aclTransport(f);
  const wrapper = createFeishuTransport({ env: {
    DSH_SALES_FEISHU_APP_ID: ' cli_test_app ', DSH_SALES_FEISHU_APP_SECRET: 'sec',
  } });
  for (const client of [api, wrapper.application(), transport]) {
    assert.equal(client.appId, 'cli_test_app');
    assert.equal('appSecret' in client, false);
    assert.throws(() => { client.appId = 'cli_other_app'; }, TypeError);
    assert.equal(Reflect.defineProperty(client, 'appId', { value: 'cli_other_app' }), false);
    assert.equal(Reflect.deleteProperty(client, 'appId'), false);
    assert.equal(client.appId, 'cli_test_app');
  }
  assert.equal((await check()).aclVerified, true);
  const result = await f.pull({ api: transport, allowedEditors });
  assert.deepEqual(result.failures, []);
  assert.equal(f.row().sync_frozen, 0);
  assert.equal(f.row().last_pull_at, config.now);
});

test('B09 两层独立规范化应用 ID，空白与非字符串不成为身份', () => {
  for (const appId of [undefined, null, '', '  ', 42, ['cli_test_app'], ' cli_test_app ']) {
    const expected = appId === ' cli_test_app ' ? 'cli_test_app' : null;
    assert.equal(createFeishuApi({ appId }).appId, expected);
    const source = { appId };
    const transport = createFollowupFeishuTransport(source);
    source.appId = 'cli_other_app';
    assert.equal(transport.appId, expected);
  }
});

test('B09 严格名单拒绝其他应用、陌生人和冒用应用或名单 ID 的成员', async t => {
  const { members, check } = aclTransport(fixture(t));
  members.wiki = [editor];
  members.docx = [editor];
  assert.equal((await check()).ok, true);
  for (const member of [
    { ...ownApp, member_id: 'cli_other_app', perm: 'edit' },
    { ...editor, member_id: 'ou_other' }, { ...editor, member_id: ownApp.member_id },
    { ...ownApp, member_id: 'CLI_TEST_APP' }, { ...ownApp, member_id: 'cli_test_app ' },
    { ...ownApp, member_type: 'APP' }, { ...ownApp, type: 'user' }, { ...editor, type: 'chat' },
    ...['app', 'appid', 'openchat', 'unknown', undefined].map(member_type => ({ ...editor, member_type })),
  ]) {
    members.docx = [editor, member];
    const result = await check();
    assert.equal(result.reason, 'UNKNOWN_EDITOR', JSON.stringify(member));
    assert.equal(result.ok, false);
  }
});

test('B09 即使名单中有同值也拒绝非人员成员和畸形 ID', async t => {
  const { members, check } = aclTransport(fixture(t));
  members.wiki = [];
  for (const member of [
    { ...ownApp, member_id: 'cli_other_app' }, { ...editor, member_type: 'groupid' },
    ...[42, '', ' ', ' ou_editor_1'].map(member_id => ({ ...editor, member_id })),
  ]) {
    members.docx = [member];
    assert.equal((await check([member.member_id])).reason, 'UNKNOWN_EDITOR', JSON.stringify(member));
  }
});

test('B09 无写探针时仅文档自身应用的编辑或管理权限能证明可写', async t => {
  const { transport, members, check } = aclTransport(fixture(t));
  delete transport.probeWrite;
  members.wiki = [editor];
  for (const member of [ownApp, { ...ownApp, member_type: 'appid', perm: 'edit' }]) {
    members.docx = [editor, member];
    assert.equal((await check()).ok, true);
  }
  members.wiki = [ownApp];
  for (const items of [[editor], [editor, { ...ownApp, perm: 'view' }]]) {
    members.docx = items;
    assert.equal((await check()).reason, 'WRITE_UNVERIFIED');
  }
});

test('B09 自定义传输中相等的非字符串或空白 ID 也不能证明应用可写', async t => {
  const f = fixture(t);
  delete f.api.probeWrite;
  for (const appId of [42, ' ', 'cli_test_app ', ['cli_test_app']]) {
    f.api.appId = appId;
    f.api.members = async () => [{ ...ownApp, member_id: appId }];
    const result = await verifyPlaybookRootAndAcl({ ...f.ctx, playbookRoot: 'root' });
    assert.equal(result.reason, 'WRITE_UNVERIFIED');
  }
});

test('B09 超时建成只核对唯一候选，隔离世代推进，同名冲突或并发均不重建', async t => {
  const f = fixture(t);
  const create = f.api.create;
  let sent = 0;
  f.api.create = async (...args) => {
    sent++;
    assert.equal(f.db.isTransaction, false);
    await create(...args);
    throw Object.assign(new Error('敏感信息'), { code: 'ETIMEDOUT' });
  };
  assert.equal((await f.ensure()).status, 'unknown');
  const row = await f.ensure();
  assert.equal(row.document_id, f.row().document_id);
  assert.equal(sent, 1);
  const policy = readRestrictionPolicy(f.db, 't');
  assert.equal(policy.version, 4);
  assert.ok(policy.denied.has(row.node_token) && policy.denied.has(row.document_id));
  assert.equal(f.db.prepare('SELECT status FROM sales_playbook_create_intents').get().status, 'committed');
  assert.equal((await f.ensure('pitfalls')).status, 'unknown');
  f.add('duplicate', PLAYBOOK_SCENE_DOC_SPECS.at(-1).title, 'root');
  assert.equal((await f.ensure('pitfalls')).status, 'blocked');
  assert.equal(sent, 2);
  f.api.create = async (...args) => { sent++; return create(...args); };
  await Promise.all([f.ensure('discovery'), f.ensure('discovery')]);
  assert.equal(sent, 3);
  assert.ok(f.row('discovery'));
});

test('B29 两次追加逐步推进版本，回执丢失后从真实区块和账本原子恢复', async t => {
  const f = fixture(t);
  await f.ensure();
  f.seed();
  f.seed('PB-0002');
  const append = f.api.append;
  f.api.append = async (...args) => {
    const result = await append(...args);
    if (f.writes.length === 2) throw Object.assign(new Error('丢失回执'), { status: 503 });
    return result;
  };
  assert.equal((await f.push()).ok, false);
  assert.deepEqual(f.writes.map(w => w.rev), [1,2]);
  assert.equal(f.template('PB-0002').remote_content_version, 0);
  const recovered = await recoverOpenSyncOps({ ...f.ctx, docRow: f.row() });
  assert.equal(recovered.status, 'committed');
  assert.equal(f.row().last_synced_revision, 3);
  assert.equal(f.template('PB-0002').remote_content_version, 1);
  assert.equal((await f.push()).ok, true);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.db.prepare('SELECT * FROM sales_playbook_sync_ops ORDER BY expected_revision').all()
    .map(op => [op.expected_revision, op.result_revision, op.status]), [[1,2,'committed'],[2,3,'committed']]);
});

const digest = s => createHash('sha256').update(JSON.stringify([[s, [[], []]]])).digest('hex');
test('B29 409 依目标区块、树与版本区分五态', () => {
  const op = { document_id: 'doc', target_block_ids_json: '["a"]', expected_revision: 5,
    before_hash: digest('旧'), after_hash: digest('新') };
  const classify = (s, valid = true) => classifySync409({ op, doc: {
    ...verifyDocBlocks('doc', s ? [root(['a']), text('a', s)] : [root()]), revision: 6, treeVerified: valid } });
  assert.equal(classify('新'), 'already_applied');
  assert.equal(classify('旧'), 'unrelated_concurrent_edit');
  assert.equal(classify('人工'), 'human_conflict');
  assert.equal(classify(''), 'target_missing');
  assert.equal(classify('新', false), 'identity_or_tree_invalid');
});

test('B29 六个开放态逐一核对，冲突阻断，树不完整立即冻结', async t => {
  for (const status of ['prepared','sending','verifying','unknown','conflict','blocked']) {
    const f = fixture(t);
    await f.ensure();
    f.seed();
    const append = f.api.append;
    f.api.append = async (...args) => {
      if (status !== 'prepared') await append(...args);
      throw Object.assign(new Error('中断'), { status: 503 });
    };
    await f.push();
    f.db.prepare('UPDATE sales_playbook_sync_ops SET status=?').run(status);
    const recovery = await recoverOpenSyncOps({ ...f.ctx, docRow: f.row() });
    assert.equal(recovery.status, ['blocked','conflict'].includes(status) ? status :
      status === 'prepared' ? 'abandoned' : 'committed');
    if (!recovery.ok) assert.equal((await f.push()).blocked, true);
  }
  const f = await published(t);
  f.db.exec("UPDATE sales_playbook_sync_ops SET status='sending'");
  f.remote().blocks[0].children.push('unknown');
  await recoverOpenSyncOps({ ...f.ctx, docRow: f.row() });
  assert.equal(f.row().sync_status, 'format_review_needed');
  assert.equal(f.row().sync_frozen, 1);
});

test('B10 人工改写形成新版本、有效来源和不可变快照，锁定后只更新元数据', async t => {
  const f = await published(t);
  f.edit('有效改写');
  const result = await f.pull();
  assert.deepEqual(result.edits, ['PB-0001']);
  const card = f.template();
  assert.equal(card.title, '有效改写');
  assert.equal(f.db.prepare('SELECT content_hash FROM sales_playbook_content_versions WHERE content_version=2')
    .get().content_hash, normalizeContentHash(card));
  assert.equal(card.human_locked, 1);
  assert.equal(card.content_version, 2);
  assert.equal(card.remote_content_version, 2);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM sales_playbook_template_sources').get().n, 2);
  assert.equal(f.db.prepare('SELECT change_source FROM sales_playbook_revisions').get().change_source, 'feishu_human_edit');
  assert.deepEqual((await f.pull()).edits, []);
  f.db.exec("UPDATE sales_playbook_templates SET evidence_count=2,ai_supplement_note='尚未采纳'");
  assert.equal((await f.push()).ok, true);
  assert.deepEqual(f.writes[1].blocks.map(b => b.id), [f.remote().blocks[2].block_id]);
  assert.equal(f.template().content_version, 2);
  assert.doesNotMatch(JSON.stringify(f.writes), /尚未采纳/);
});

test('B10 人工修改安检不通过永不进入召回，版本写入失败则整体回滚', async t => {
  const f = await published(t);
  f.edit('未核准');
  await f.pull({ validateEditedCard: () => ({ ok: false }) });
  assert.equal(f.template().status, 'quarantined');
  assert.equal(f.template().recall_paused, 1);
  assert.equal(f.template().title, '沟通');
  const g = await published(t);
  g.db.exec("UPDATE sales_playbook_template_sources SET source_status='revoked'");
  g.edit('来源失效');
  assert.equal((await g.pull()).ok, false);
  assert.equal(g.template().content_version, 1);
  assert.equal(g.db.prepare('SELECT count(*) AS n FROM sales_playbook_content_versions').get().n, 1);
});

function erase(f) {
  const doc = f.remote();
  const blocks = doc.blocks.splice(1);
  doc.blocks[0].children = [];
  doc.revision++;
  return blocks;
}

test('B12 全七场景五信号成立，同事务停用、抑制和审计，重跑不重复', async t => {
  const f = await published(t, true);
  const candidate={...f.template(),template_id:undefined};
  f.db.exec("INSERT INTO sales_playbook_template_sources (tenant_key,template_id,content_version,source_group_id,"+
    "source_type,source_ref,created_at) VALUES ('t','PB-0001',1,'second','customer','another-source',1)");
  erase(f);
  assert.deepEqual((await f.pull()).disabled, ['PB-0001']);
  assert.equal(checkSuppression(f.db,{tenantKey:'t',candidate}).tier,1);
  const edited={...candidate,reply_skeleton:candidate.reply_skeleton+'吗'};
  for (const sourceGroupId of ['g','second'])
    assert.equal(checkSuppression(f.db,{tenantKey:'t',candidate:edited,sourceGroupId}).tier,2);
  assert.equal(checkSuppression(f.db,{tenantKey:'t',candidate:edited,sourceGroupId:'new'}).tier,3);
  assert.equal(f.template().status, 'human_disabled');
  assert.equal(f.template().recall_paused, 1);
  assert.equal(f.row().block_map_json, '{}');
  assert.equal(f.db.prepare('SELECT origin_template_id FROM sales_playbook_suppressions').get().origin_template_id, 'PB-0001');
  assert.equal(f.db.prepare('SELECT change_source FROM sales_playbook_revisions').get().change_source, 'feishu_human_delete');
  assert.deepEqual((await f.pull()).disabled, []);
});

test('B12 移动、部分缺失和未拉齐均不得推断删除', async t => {
  for (const mode of ['move','partial','incomplete']) {
    const f = await published(t, mode !== 'incomplete');
    const erased = erase(f);
    if (mode !== 'incomplete') {
      const dest = f.remote(mode === 'move' ? 'discovery' : 'price');
      for (const b of mode === 'move' ? erased : erased.slice(0, 1)) {
        dest.blocks.push({ ...b, parent_id: dest.blocks[0].block_id });
        dest.blocks[0].children.push(b.block_id);
      }
      dest.revision++;
    }
    assert.equal((await f.pull()).ok, false);
    assert.equal(f.template().status, 'active');
    assert.equal(f.row().sync_frozen, 1);
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM sales_playbook_suppressions').get().n, 0);
  }
});

test('B30 总览只输出受控数字与 PB 编号，不复制传入的来源字段或原文', async t => {
  const f = fixture(t);
  await f.ensure('overview');
  const overviewStats = { active: 2, quarantined: 1, pendingIds: ['PB-0001','原文'], source_doc_hash: 'secret',
    customer_id: 'customer', document_id: 'source-document', summary: '原文' };
  assert.equal((await f.push({ overviewStats }, 'overview')).ok, true);
  assert.match(f.writes[0].lines[0], /PB-0001/);
  assert.doesNotMatch(f.writes[0].lines[0], /secret|source|customer|原文/);
});

function localEdit(f) {
  f.db.exec("UPDATE sales_playbook_templates SET title='本地新版',content_version=2,pending_content_version=2");
}

test('B46 本地待推仅在远端正文与样式未动时推进，B/C 并存立即冻结', async t => {
  for (const mode of ['clean','default-align','edited','align-change','style']) {
    const f = await published(t);
    localEdit(f);
    if (mode === 'default-align') {
      f.remote().blocks[3].text.style = { align: 1, folded: false };
      f.remote().blocks[3].text.elements[0].text_run.text_element_style = { bold: false, italic: false };
    }
    if (mode === 'edited') f.edit('人工新版');
    if (mode === 'align-change') {
      f.remote().blocks[3].text.style = { align: 2, folded: false };
      f.remote().revision++;
    }
    if (mode === 'style') {
      f.remote().blocks[3].text.style = { bold: true };
      f.remote().revision++;
    }
    const result = await f.pull();
    assert.equal(f.template().title, '本地新版');
    if (mode === 'clean' || mode === 'default-align') {
      assert.equal(result.ok, true);
      assert.equal((await f.push()).ok, true);
      assert.equal(f.template().remote_content_version, 2);
      assert.equal(f.remote().blocks[3].text.elements[0].text_run.content, '标题：本地新版');
    } else {
      assert.deepEqual(result.conflicts, ['price']);
      assert.equal(f.row().sync_frozen, 1);
      assert.equal((await f.push()).ok, false);
      assert.equal(f.writes.length, 1);
      if (mode === 'edited') assert.equal(f.remote().blocks[3].text.elements[0].text_run.content, '标题：人工新版');
    }
  }
});

test('B29/B46 真实 409 回读，不覆盖在途第三方改写，重启仍阻断', async t => {
  const f = await published(t);
  localEdit(f);
  f.api.patch = async () => { f.edit('第三方修改'); throw Object.assign(new Error(), { status: 409 }); };
  const result = await f.push();
  assert.equal(result.classification, 'human_conflict');
  assert.equal(f.template().title, '本地新版');
  assert.equal((await recoverOpenSyncOps({ ...f.ctx, docRow: f.row() })).status, 'conflict');
  assert.equal(f.row().sync_frozen, 1);
});

test('B47 明确失权、分享违规、替换对象、换空间或移出目录立即撤回召回，暂时失败只记受控码', async t => {
  for (const change of ['403','share','object','space','parent','network']) {
    const f = await published(t);
    assert.equal((await f.pull()).ok, true);
    const node = f.nodes.get(f.row().node_token);
    if (change === '403' || change === 'network') f.api.node = async () => {
      throw Object.assign(new Error('不可泄露'), { status: change === '403' ? 403 : 503 });
    };
    if (change === 'share') f.api.linkSharing = async () => 'anyone_readable';
    if (change === 'object') node.obj_token = 'replacement';
    if (change === 'space') node.space_id = 'new';
    if (change === 'parent') node.parent_node_token = 'other';
    assert.equal((await f.pull({ now: 1001 })).ok, false);
    assert.doesNotMatch(f.row().last_error, /不可泄露/);
    if (change === 'network') {
      assert.equal(f.row().sync_frozen, 0);
      assert.equal(f.row().last_pull_at, 1000);
      assert.equal(f.template().policy_version, 1);
    } else {
      assert.equal(f.row().sync_frozen, 1);
      assert.equal(f.row().sync_status, ['403','share'].includes(change) ? 'permission_denied' : 'identity_review_needed');
      assert.equal(f.template().recall_paused, 1);
      assert.equal(f.template().policy_version, 2);
    }
  }
});

test('B48 八项恢复复验逐一拒绝，全部通过才恢复，同步关停纯函数仍按两条时钟阻断', async t => {
  const f = await published(t);
  const opts = { ...f.ctx, sceneKey: 'price', verifySources: () => true, checkSuppressed: () => false, validateContent: () => true };
  const original = { ...f.api };
  f.db.exec("UPDATE sales_playbook_feishu_docs SET sync_frozen=1,sync_status='permission_denied';" +
    "UPDATE sales_playbook_templates SET recall_paused=1");
  for (const bad of [
    { api: { ...original, node: async () => null } },
    { api: { ...original, probeWrite: async () => false } },
    { api: { ...original, linkSharing: async () => 'unknown' } },
    { api: { ...original, readVerifiedDoc: async () => ({ treeVerified: false }) } },
    { validateContent: () => false }, { verifySources: () => false }, { checkSuppressed: () => true },
    { verifySources: () => { f.db.exec('UPDATE sales_playbook_templates SET policy_version=policy_version+1'); return true; } },
  ]) {
    assert.equal((await resumePlaybookDoc({ ...opts, ...bad })).ok, false);
    assert.equal(f.row().sync_frozen, 1);
    assert.equal(f.template().recall_paused, 1);
  }
  assert.equal((await resumePlaybookDoc(opts)).ok, true);
  assert.equal(f.template().recall_paused, 0);
  const now = 1000 + MAX_FRESHNESS_MS;
  assert.equal(isPlaybookDocFresh(f.row(), { now }), true);
  assert.equal(isPlaybookDocFresh(f.row(), { now: now + 1 }), false);
  for (const change of [{ sync_frozen: 1 }, { sync_status: 'error' }, { last_pull_at: null },
    { acl_verified_at: 999 }, { acl_verified_at: now + 1 }, { last_pull_at: 999 }])
    assert.equal(isPlaybookDocFresh({ ...f.row(), ...change }, { now }), false);
});

test('B12 抑制表写入失败回滚停用、版本和映射，保留原始映射待核对', async t => {
  const f = await published(t, true);
  const before = f.row().block_map_json;
  erase(f);
  f.db.exec("CREATE TRIGGER reject_suppression BEFORE INSERT ON sales_playbook_suppressions BEGIN SELECT raise(ABORT,'rejected'); END");
  const result = await f.pull();
  assert.equal(result.ok, false);
  assert.deepEqual(result.disabled, []);
  assert.equal(f.template().status, 'active');
  assert.equal(f.row().block_map_json, before);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM sales_playbook_revisions').get().n, 0);
});

test('B39 结构合法但元数据和正文被互换，读前拒绝并阻止锁定正文被覆盖', async t => {
  const f = await published(t);
  f.edit('锁定改写');
  await f.pull();
  const map = JSON.parse(f.row().block_map_json);
  const entry = map['PB-0001'];
  [entry.metaBlockId, entry.bodyBlockIds[0]] = [entry.bodyBlockIds[0], entry.metaBlockId];
  f.db.prepare('UPDATE sales_playbook_feishu_docs SET block_map_json=?').run(JSON.stringify(map));
  assert.equal((await f.push()).ok, false);
  assert.equal(f.writes.length, 1);
  assert.equal(f.row().sync_status, 'identity_review_needed');
});

test('B29 写入途中策略变化不提交回执，远端未生效且版本未变时保守阻断', async t => {
  for (const mode of ['changed','not_sent']) {
    const f = await published(t);
    localEdit(f);
    const patch = f.api.patch;
    f.api.patch = async (...args) => {
      if (mode === 'not_sent') throw Object.assign(new Error(), { status: 503 });
      const result = await patch(...args);
      f.db.exec('UPDATE sales_playbook_templates SET policy_version=policy_version+1');
      return result;
    };
    assert.equal((await f.push()).ok, false);
    assert.equal((await recoverOpenSyncOps({ ...f.ctx, docRow: f.row() })).status, 'conflict');
    assert.equal(f.template().remote_content_version, 1);
    assert.equal(f.row().sync_frozen, 1);
  }
});

test('B47 建档后根目录失权立即阻断写，场景权限恢复不能替代根权限', async t => {
  const f = await published(t);
  localEdit(f);
  f.api.linkSharing = async r => r.token === 'root' ? 'anyone_readable' : 'closed';
  assert.equal((await f.push()).status, 'permission_denied');
  assert.equal(f.template().recall_paused, 1);
  assert.equal(f.writes.length, 1);
});

test('B5 同步服务只在允许时执行，先验根与权限再完成各场景 Pull 和总览 Push',async t=>{
  const f=fixture(t);
  const sourceEnv={DSH_SALES_PRICING_SOURCE_GUARD:'1',DSH_SALES_PLAYBOOK:'1',DSH_SALES_PLAYBOOK_SYNC:'1'};
  let at=1000,paused=true;
  const service=createPlaybookService({storage:{read:fn=>fn(f.db)},sourceEnv,transport:f.api,now:()=>at,
    sandbox:{settings:()=>({enabled:paused})},readKnowledgeTarget:()=>({tenantKey:'t',space:'space',
      playbookRoot:'root',playbookParentNode:'parent'})});
  await service.tick();
  assert.equal(f.nodes.size,1);
  paused=false;
  await service.tick();
  const docs=f.db.prepare('SELECT * FROM sales_playbook_feishu_docs').all();
  assert.equal(docs.length,PLAYBOOK_SCENE_DOC_SPECS.length);
  assert.ok(docs.every(d=>isPlaybookDocFresh(d,{now:at})));
  assert.equal(f.writes.length,1);
  at+=60001;
  f.api.probeWrite=async()=>false;
  await service.tick();
  assert.equal(f.row().sync_frozen,1);
  assert.equal(f.row().sync_status,'permission_denied');
  await service.stop();
});
