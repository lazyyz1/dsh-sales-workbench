import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { PLAYBOOK_SCENE_DOC_SPECS } from '../sales-inbox/modules/playbook/feishu-sync.mjs';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';
import { createFollowupFeishuTransport } from '../sales-inbox/followup-feishu.mjs';

const valid = s => typeof s === 'string' && !!s.trim();
const token = s => valid(s) && /^[\w-]{1,160}$/.test(s);
const mask = id => valid(id) ? '#' + createHash('sha256').update(id).digest('hex').slice(0, 12) : null;
const scenes = PLAYBOOK_SCENE_DOC_SPECS.map(spec => spec.sceneKey);
const productionPathError = '拒绝生产数据目录，仅可核查副本';

function copyPath(file) {
  if (!valid(file)) throw Error('需要指定副本路径');
  const roots = ['/var/lib/dsh-sales', process.env.DSH_SALES_DATA_DIR, process.env.SALES_INBOX_DATA_DIR]
    .filter(valid).flatMap(dir => existsSync(dir) ? [resolve(dir), realpathSync(dir)] : [resolve(dir)]);
  function check(path) {
    for (const root of roots) {
      const rel = relative(root, path);
      if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
        throw Error(productionPathError);
    }
    return path;
  }
  return check(realpathSync(check(resolve(file))));
}

export function readSceneDocs(file, tenantKey) {
  file = copyPath(file);
  if (!valid(tenantKey) || ['-wal','-journal','-shm'].some(suffix => existsSync(file + suffix)))
    throw Error('需要指定租户及独立的完整数据库副本');
  const uri = new URL('?mode=ro&immutable=1', pathToFileURL(file));
  const db = new DatabaseSync(uri, { readOnly:true });
  try {
    db.exec('PRAGMA query_only=ON');
    return db.prepare('SELECT scene_key,node_token,document_id FROM sales_playbook_feishu_docs WHERE tenant_key=? ORDER BY scene_key')
      .all(tenantKey);
  } finally { db.close(); }
}

export async function auditPlaybookAcl({ transport, spaceId, playbookRoot, allowedEditors = [], sceneDocs = [] }) {
  if (!token(playbookRoot) || !token(spaceId) || !Array.isArray(sceneDocs) || !Array.isArray(allowedEditors) || !allowedEditors.every(valid))
    throw Error('盘点参数不完整');
  const appId = token(transport.appId) ? transport.appId : null;
  const counts = { expected_scenes:scenes.length, registered_scenes:0, discovered_scenes:0, wiki_resources:0, docx_resources:0 };
  const registered = new Set(), covered = new Set(), duplicates = new Set();
  const known = new Map(), documents = new Set(), appWriters = new Set();
  const report = {
    counts, missing_scenes:[], duplicate_scenes:[], unregistered_nodes:[], db_provided:false, app_editor_verified:false,
    resources:[], unsafe_sharing:[], unknown_editors:[], app_id_missing:!appId,
    app_editor_match_summary:[], unverified:[], allowlist_empty:!allowedEditors.length,
  };
  const issue = (node, reason) => report.unverified.push({ node:mask(node), reason });
  async function inspect(node, scene, type, id) {
    const resource = { type, token:id };
    const ref = { node:mask(node), scene, type };
    const entry = { ...ref, resource_id:mask(id), linkSharing:null, members:null };
    report.resources.push(entry);
    counts[type + '_resources']++;
    try {
      const sharing = await transport.linkSharing(resource);
      entry.linkSharing = valid(sharing) && /^[a-z_]+$/.test(sharing) ? sharing : 'unknown';
      if (!['closed','tenant_readable'].includes(sharing)) report.unsafe_sharing.push({ ...ref, linkSharing:entry.linkSharing });
    } catch { issue(node, type + '_sharing_unavailable'); }
    try {
      const members = await transport.members(resource);
      if (!Array.isArray(members)) throw Error();
      if (!members.length) issue(node, type + '_empty_members');
      entry.members = members.map(member => {
        const { member_type, member_id, perm, type: entityType } = member ?? {};
        const row = { member_type:valid(member_type) && /^[a-z_]+$/.test(member_type) ? member_type : 'unknown',
          member_id:mask(member_id), perm:['view','edit','full_access'].includes(perm) ? perm : 'unknown' };
        if (!row.member_id || row.member_type === 'unknown' || row.perm === 'unknown') issue(node, type + '_invalid_member');
        // 与 sales-inbox/modules/playbook/feishu-sync.mjs verifyAcl 保持完全一致：支持 app/appid，白名单仅放行人类成员类型。
        const app = (member_type === 'app' || member_type === 'appid') && (entityType === undefined || entityType === 'app');
        const match = app && appId !== null && member_id === appId;
        // 与 verifyAcl 无写入探测时一致，每个节点都要在 Docx 上确认应用可编辑。
        if (match && type === 'docx' && ['edit','full_access'].includes(perm)) appWriters.add(node);
        const person = ['openid', 'userid', 'unionid', 'email'].includes(member_type) &&
          (entityType === undefined || entityType === 'user') && valid(member_id) && !/\s/.test(member_id);
        if (app) report.app_editor_match_summary.push({ ...ref, ...row, matches_app_id:appId ? match : null });
        if (perm !== 'view' && !match && !(person && allowedEditors.includes(member_id)))
          report.unknown_editors.push({ ...ref, ...row });
        return row;
      });
    } catch { issue(node, type + '_members_unavailable'); }
  }

  // 先枚举实际树，再逐一核对副本中的节点。子目录读取失败不掩盖已知场景的权限。
  for (const row of sceneDocs) {
    const { scene_key:scene, node_token:id, document_id:doc } = row ?? {};
    if (!scenes.includes(scene) || !token(id) || id === playbookRoot || !token(doc)) {
      issue(id, 'invalid_scene_node');
      continue;
    }
    if (registered.has(scene)) duplicates.add(scene);
    registered.add(scene);
    if (known.has(id) || documents.has(doc)) issue(id, 'duplicate_resource');
    known.set(id, row);
    documents.add(doc);
  }
  counts.registered_scenes = registered.size;
  report.db_provided = registered.size > 0;
  const pending = new Map([[playbookRoot, null]]);
  const listed = new Set();
  async function visit(id, parent) {
    if (!token(id)) return issue(id, 'invalid_node');
    let node;
    try { node = await transport.node(id); }
    catch { return issue(id, 'node_unavailable'); }
    if (node?.node_token !== id || String(node.space_id) !== spaceId || node.node_type !== 'origin' ||
        (node.obj_type && node.obj_type !== 'docx') || !token(node.obj_token))
      return issue(id, 'invalid_identity');
    const row = known.get(id);
    if (!parent && documents.has(node.obj_token)) issue(id, 'duplicate_resource');
    if ((parent && node.parent_node_token !== parent) ||
        (row && (node.obj_token !== row.document_id || node.parent_node_token !== playbookRoot))) {
      issue(id, 'scene_mismatch');
    } else if (row && parent === playbookRoot && listed.has(id)) {
      covered.add(row.scene_key);
    }
    // 无副本时仅按标准标题序号显示场景提示，不输出飞书标题或用标题判断身份。
    const prefix = /^0([0-7])_/.exec(node.title ?? '');
    const scene = id === playbookRoot ? 'root' : scenes.includes(row?.scene_key) ? row.scene_key :
      parent === playbookRoot && prefix ? scenes[Number(prefix[1])] : 'child';
    await inspect(id, scene, 'wiki', id);
    await inspect(id, scene, 'docx', node.obj_token);
    if (node.has_child === false) return;
    try {
      const children = await transport.children(spaceId, id);
      if (!Array.isArray(children)) throw Error();
      for (const child of children) {
        const key = child?.node_token;
        if (!token(key) || pending.has(key)) {
          if (known.has(key)) duplicates.add(known.get(key).scene_key);
          issue(id, 'invalid_child');
          continue;
        }
        if (id === playbookRoot) listed.add(key);
        if (!known.has(key)) report.unregistered_nodes.push(mask(key));
        pending.set(key, id);
      }
    } catch { issue(id, 'children_unavailable'); }
  }
  await visit(playbookRoot, null);
  for (const id of known.keys()) {
    if (pending.has(id)) continue;
    issue(id, 'scene_not_listed');
    pending.set(id, playbookRoot);
  }
  for (const [id, parent] of pending) if (parent) await visit(id, parent);
  counts.discovered_scenes = listed.size;
  report.missing_scenes = scenes.filter(scene => !covered.has(scene));
  report.duplicate_scenes = scenes.filter(scene => duplicates.has(scene));
  report.app_editor_verified = !!appId && [...pending.keys()].every(id => appWriters.has(id));
  report.ready_for_strict_allowlist = !report.app_id_missing && !report.allowlist_empty &&
    !report.unverified.length && !report.unsafe_sharing.length && !report.unknown_editors.length &&
    report.db_provided && !report.missing_scenes.length && !report.duplicate_scenes.length &&
    !report.unregistered_nodes.length && report.resources.every(r => r.members?.length) && report.app_editor_verified;
  return report;
}

async function main() {
  const { values } = parseArgs({ options:{ config:{ type:'string' }, db:{ type:'string' }, json:{ type:'boolean' } } });
  const configPath = copyPath(values.config);
  const dbPath = values.db === undefined ? null : copyPath(values.db);
  const config = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  const targets = config.feishuTargets;
  const target = targets.knowledge;
  const tenants = [config.company?.tenantKey, targets.tenantKey, target.tenantKey].filter(valid);
  if (new Set(tenants).size > 1 || target.enabled === false) throw Error();
  const sceneDocs = dbPath ? readSceneDocs(dbPath, tenants[0]) : [];
  const auth = config.feishuOAuth ?? config.feishu ?? {};
  const appId = auth.appId ?? process.env.DSH_SALES_FEISHU_APP_ID;
  const appSecret = auth.appSecretEnv ? process.env[auth.appSecretEnv] :
    auth.appSecret ?? (appId === process.env.DSH_SALES_FEISHU_APP_ID ? process.env.DSH_SALES_FEISHU_APP_SECRET : undefined);
  if (!valid(appId) || !valid(appSecret)) throw Error();
  // 保留同步链路实际暴露的身份，不能用配置值补齐传输对象缺失的 appId。
  const api = createFeishuApi({ appId, appSecret });
  const transport = createFollowupFeishuTransport(api);
  const report = await auditPlaybookAcl({ transport, spaceId:target.space, playbookRoot:target.playbookRoot,
    allowedEditors:config.playbookAllowedEditors, sceneDocs });
  if (values.json) console.log(JSON.stringify(report));
  else console.dir(report, { depth:null, maxArrayLength:null });
  if (!report.ready_for_strict_allowlist) process.exitCode = 2;
}

if (import.meta.main) main().catch(error => {
  console.error(error.message === productionPathError ? productionPathError : '盘点失败，请核对 --config <core.json 副本> [--db <数据库副本>] [--json]、租户和应用凭据。');
  process.exitCode = 1;
});
