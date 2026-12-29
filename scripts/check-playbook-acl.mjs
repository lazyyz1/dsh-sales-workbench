import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';
import { createFollowupFeishuTransport } from '../sales-inbox/followup-feishu.mjs';

const valid = s => typeof s === 'string' && !!s.trim();
const token = s => valid(s) && /^[\w-]{1,160}$/.test(s);
const mask = id => valid(id) ? '#' + createHash('sha256').update(id).digest('hex').slice(0, 12) : null;
const scenes = ['overview','icebreak','discovery','price','time_partner','wakeup_rescue','close_invite','pitfalls'];

export function readSceneDocs(file, tenantKey) {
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
  if (!token(playbookRoot) || !token(spaceId) || !Array.isArray(allowedEditors) || !allowedEditors.every(valid))
    throw Error('盘点参数不完整');
  const appId = valid(transport.appId) ? transport.appId : null;
  const report = {
    resources:[], unsafe_sharing:[], unknown_editors:[], app_id_missing:!appId,
    app_editor_match_summary:[], unverified:[], allowlist_empty:!allowedEditors.length,
  };
  const issue = (node, reason) => report.unverified.push({ node:mask(node), reason });
  async function inspect(node, scene, type, id) {
    const resource = { type, token:id };
    const ref = { node:mask(node), scene, type };
    const entry = { ...ref, resource_id:mask(id), linkSharing:null, members:null };
    report.resources.push(entry);
    try {
      const sharing = await transport.linkSharing(resource);
      entry.linkSharing = valid(sharing) && /^[a-z_]+$/.test(sharing) ? sharing : 'unknown';
      if (!['closed','tenant_readable'].includes(sharing)) report.unsafe_sharing.push({ ...ref, linkSharing:entry.linkSharing });
    } catch { issue(node, type + '_sharing_unavailable'); }
    try {
      const members = await transport.members(resource);
      if (!Array.isArray(members)) throw Error();
      entry.members = members.map(member => {
        const { member_type, member_id, perm, type: entityType } = member ?? {};
        const row = { member_type:valid(member_type) && /^[a-z_]+$/.test(member_type) ? member_type : 'unknown',
          member_id:mask(member_id), perm:['view','edit','full_access'].includes(perm) ? perm : 'unknown' };
        if (!row.member_id || row.member_type === 'unknown' || row.perm === 'unknown') issue(node, type + '_invalid_member');
        // 与 sales-inbox/modules/playbook/feishu-sync.mjs verifyAcl 保持完全一致：支持 app/appid，白名单仅放行人类成员类型。
        const app = (member_type === 'app' || member_type === 'appid') && (entityType === undefined || entityType === 'app');
        const match = app && token(appId) && member_id === appId;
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
  const known = new Map(sceneDocs.map(row => [row.node_token, row]));
  const pending = new Map([[playbookRoot, null]]);
  const seen = new Set();
  async function visit(id, parent) {
    if (!token(id)) return issue(id, 'invalid_node');
    seen.add(id);
    let node;
    try { node = await transport.node(id); }
    catch { return issue(id, 'node_unavailable'); }
    if (node?.node_token !== id || String(node.space_id) !== spaceId || node.node_type !== 'origin' ||
        (node.obj_type && node.obj_type !== 'docx') || !token(node.obj_token))
      return issue(id, 'invalid_identity');
    const row = known.get(id);
    if ((parent && node.parent_node_token !== parent) ||
        (row && (node.obj_token !== row.document_id || node.parent_node_token !== playbookRoot)))
      issue(id, 'scene_mismatch');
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
        if (!token(key) || pending.has(key) || seen.has(key)) issue(id, 'invalid_child');
        else pending.set(key, id);
      }
    } catch { issue(id, 'children_unavailable'); }
  }
  for (const id of known.keys()) {
    if (!token(id) || id === playbookRoot) issue(id, 'invalid_scene_node');
  }
  await visit(playbookRoot, null);
  for (const id of known.keys()) {
    if (!token(id) || pending.has(id)) continue;
    issue(id, 'scene_not_listed');
    pending.set(id, playbookRoot);
  }
  for (const [id, parent] of pending) if (!seen.has(id)) await visit(id, parent);
  report.ready_for_strict_allowlist = !report.app_id_missing && !report.allowlist_empty &&
    !report.unverified.length && !report.unsafe_sharing.length && !report.unknown_editors.length;
  return report;
}

async function main() {
  const { values } = parseArgs({ options:{ config:{ type:'string' }, db:{ type:'string' }, json:{ type:'boolean' } } });
  const config = JSON.parse(readFileSync(values.config, 'utf8').replace(/^\uFEFF/, ''));
  const targets = config.feishuTargets;
  const target = targets.knowledge;
  const tenants = [config.company?.tenantKey, targets.tenantKey, target.tenantKey].filter(valid);
  if (new Set(tenants).size > 1 || target.enabled === false) throw Error();
  const sceneDocs = values.db ? readSceneDocs(values.db, tenants[0]) : [];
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

if (import.meta.main) main().catch(() => {
  console.error('盘点失败，请核对 --config <core.json 副本> [--db <数据库副本>] [--json]、租户和应用凭据。');
  process.exitCode = 1;
});
