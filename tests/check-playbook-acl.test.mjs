import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditPlaybookAcl, readSceneDocs } from '../scripts/check-playbook-acl.mjs';

const root = 'private_root_token';
const self = { member_type:'app', member_id:'cli_private_app', perm:'edit' };
const owner = { member_type:'openid', member_id:'ou_owner', perm:'full_access' };
const reader = { member_type:'openid', member_id:'ou_reader', perm:'view' };
const scenes = ['overview','icebreak','discovery','price','time_partner','wakeup_rescue','close_invite','pitfalls']
  .map(scene_key => ({ scene_key, node_token:'node_' + scene_key, document_id:'doc_' + scene_key }));
const input = { spaceId:'space', playbookRoot:root, allowedEditors:[owner.member_id] };

function fixture(overrides = {}) {
  const calls = [];
  const api = {
    appId:self.member_id, appSecret:'private_secret',
    node(id) {
      const row = scenes.find(r => r.node_token === id);
      return { node_token:id, obj_token:row?.document_id ?? 'private_doc_token', node_type:'origin',
        obj_type:'docx', space_id:'space', parent_node_token:row && root, has_child:id === root };
    },
    children(space, parent) {
      assert.equal(space, 'space');
      assert.equal(parent, root);
      return scenes.map(({ node_token }) => ({ node_token }));
    },
    linkSharing({ type }) { return type === 'wiki' ? 'closed' : 'tenant_readable'; },
    members() { return [owner, reader, self]; },
    ...overrides,
  };
  const transport = new Proxy(api, { get(target, key) {
    calls.push(key);
    return target[key];
  } });
  return { transport, calls };
}

test('只读遍历根和八个场景的 Wiki 与 Docx，白名单和应用自身通过，阅读者不算编辑', async () => {
  const { transport, calls } = fixture();
  const result = await auditPlaybookAcl({ ...input, transport });
  assert.equal(result.ready_for_strict_allowlist, true);
  assert.equal(result.app_id_missing, false);
  assert.deepEqual(result.unsafe_sharing, []);
  assert.deepEqual(result.unknown_editors, []);
  assert.equal(result.resources.length, 18);
  for (const type of ['wiki','docx']) {
    const rows = result.resources.filter(r => r.type === type);
    assert.equal(rows.length, 9);
    assert.equal(new Set(rows.map(r => r.resource_id)).size, 9);
    assert.ok(rows.every(r => r.members.length === 3));
  }
  assert.equal(result.app_editor_match_summary.length, 18);
  assert.ok(result.app_editor_match_summary.every(r => r.matches_app_id === true));
  assert.doesNotMatch(JSON.stringify(result), /private_|cli_private_app|node_price|doc_price|ou_reader|ou_owner/);
  assert.deepEqual(new Set(calls), new Set(['appId','node','children','linkSharing','members']));
});

test('节点和正文的危险分享独立告警，仍枚举编辑者', async () => {
  const { transport } = fixture({ linkSharing({ token }) {
    return [root,'doc_price'].includes(token) ? 'anyone_editable' : 'closed';
  } });
  const result = await auditPlaybookAcl({ ...input, transport, sceneDocs:scenes });
  assert.deepEqual(result.unsafe_sharing.map(r => [r.scene, r.type]), [['root','wiki'],['price','docx']]);
  assert.equal(result.ready_for_strict_allowlist, false);
  assert.equal(result.resources.length, 18);
});

test('非名单编辑、其他应用及冒用应用 ID 的普通成员均不能豁免', async () => {
  const { transport } = fixture({ members({ token }) {
    return token === 'doc_price' ? [self, { ...owner, member_id:'ou_stranger' },
      { ...self, member_id:'cli_other' }, { ...self, member_type:'openid' }] : [];
  } });
  const result = await auditPlaybookAcl({ ...input, transport });
  assert.equal(result.unknown_editors.length, 3);
  assert.deepEqual(result.app_editor_match_summary.map(r => r.matches_app_id), [true,false]);
  assert.equal(result.ready_for_strict_allowlist, false);
  assert.doesNotMatch(JSON.stringify(result), /ou_stranger|cli_other|cli_private_app/);
});

test('未暴露 appId 显式告警，不能默认豁免应用或以空名单放行', async () => {
  const { transport } = fixture({ appId:undefined });
  const result = await auditPlaybookAcl({ ...input, transport });
  assert.equal(result.app_id_missing, true);
  assert.equal(result.unknown_editors.length, 18);
  assert.ok(result.app_editor_match_summary.every(r => r.matches_app_id === null));
  assert.equal(result.ready_for_strict_allowlist, false);
  const empty = await auditPlaybookAcl({ ...input, allowedEditors:[], transport:fixture({ members:() => [self] }).transport });
  assert.equal(empty.allowlist_empty, true);
  assert.equal(empty.ready_for_strict_allowlist, false);
});

test('目录缺失和成员读取失败仍核对副本已知场景，错误信息不泄漏', async () => {
  const { transport } = fixture({
    children() { throw Error('private_token'); },
    members({ token }) { if (token === 'doc_price') throw Error('private_secret'); return [self]; },
  });
  const result = await auditPlaybookAcl({ ...input, transport, sceneDocs:scenes });
  assert.equal(result.resources.length, 18);
  assert.equal(result.resources.find(r => r.scene === 'price' && r.type === 'docx').members, null);
  assert.ok(result.unverified.some(r => r.reason === 'children_unavailable'));
  assert.equal(result.ready_for_strict_allowlist, false);
  assert.doesNotMatch(JSON.stringify(result), /private_token|private_secret/);
});

test('仅查指定租户副本，文件内容、时间和目录不变，缺库不创建', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'acl-copy-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const file = join(dir, 'copy #1.sqlite');
  const db = new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE sales_playbook_feishu_docs(tenant_key TEXT,scene_key TEXT,node_token TEXT,document_id TEXT)');
    const insert = db.prepare('INSERT INTO sales_playbook_feishu_docs VALUES (?,?,?,?)');
    for (const row of scenes) insert.run('tenant', row.scene_key, row.node_token, row.document_id);
    insert.run('other', 'price', 'foreign_node', 'foreign_doc');
  } finally { db.close(); }
  const snapshot = () => ({ files:readdirSync(dir), bytes:readFileSync(file), mtime:statSync(file, { bigint:true }).mtimeNs });
  const before = snapshot();
  const sceneDocs = readSceneDocs(file, 'tenant');
  assert.equal(sceneDocs.length, 8);
  const result = await auditPlaybookAcl({ ...input, sceneDocs, transport:fixture().transport });
  assert.equal(result.ready_for_strict_allowlist, true);
  assert.equal(result.resources.filter(r => r.scene === 'price').length, 2);
  assert.throws(() => readSceneDocs(join(dir, 'missing.sqlite'), 'tenant'));
  assert.deepEqual(snapshot(), before);
});

test('兼容 Drive SDK appid 且白名单不放行群组/未知非人员类型', async () => {
  const { transport: okAppid } = fixture({ members:() => [{ ...self, member_type:'appid', type:'app' }, owner] });
  const pass = await auditPlaybookAcl({ ...input, transport:okAppid });
  assert.equal(pass.ready_for_strict_allowlist, true);
  assert.equal(pass.app_editor_match_summary.length, 18);
  assert.ok(pass.app_editor_match_summary.every(r => r.matches_app_id === true));

  const { transport: nonPerson } = fixture({ members:({ token }) =>
    token === 'doc_price' ? [self, { member_type:'openchat', member_id:'ou_owner', perm:'edit' }] : [self, owner] });
  const fail = await auditPlaybookAcl({ ...input, transport:nonPerson });
  assert.equal(fail.ready_for_strict_allowlist, false);
  assert.equal(fail.unknown_editors.length, 1);
  assert.equal(fail.unknown_editors[0].member_type, 'openchat');
});
