import { createHash, randomUUID } from 'node:crypto';
import { isFeishuPermissionDenied } from '../../feishu-api.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { isRestrictedKnowledgeResource, readRestrictionPolicy, registerRestrictedResource, restrictionVersion }
  from '../sidebar/restricted-knowledge-sources.mjs';
import { blockText } from './doc-tree.mjs';
import { parseStrictBlockMapJson, templateIdPattern, validatePlaybookBlockMap } from './block-map.mjs';

export const MAX_FRESHNESS_MS = 2 * 60 * 60 * 1000;
export const PLAYBOOK_SCENE_DOC_SPECS = Object.freeze([
  ['overview', '总览与待复核清单'], ['icebreak', '破冰'], ['discovery', '需求挖掘'],
  ['price', '价格异议'], ['time_partner', '时间与家人商量'], ['wakeup_rescue', '唤醒与救场'],
  ['close_invite', '成交邀约'], ['pitfalls', '避坑'],
].map(([sceneKey, label], i) => Object.freeze({ sceneKey, title: String(i).padStart(2, '0') + '_' + label })));

export function isPlaybookDocFresh(docRow, { now = Date.now(), maxFreshnessMs = MAX_FRESHNESS_MS } = {}) {
  const fresh = at => Number.isFinite(at) && now >= at && now - at <= maxFreshnessMs;
  return docRow?.sync_frozen === 0 && docRow.sync_status === 'ok' && Number.isFinite(maxFreshnessMs) &&
    fresh(docRow.last_pull_at) && fresh(docRow.acl_verified_at);
}

const identity = 'identity_review_needed', format = 'format_review_needed', denied = 'permission_denied';
const token = s => typeof s === 'string' && /^[\w-]{1,160}$/.test(s);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const passed = result => result === true || result?.ok === true;
const getDoc = (db, tenant, scene) => db.prepare(
  'SELECT * FROM sales_playbook_feishu_docs WHERE tenant_key=? AND scene_key=?').get(tenant, scene);
const getIntent = (db, tenant, scene) => db.prepare(
  'SELECT * FROM sales_playbook_create_intents WHERE tenant_key=? AND scene_key=?').get(tenant, scene);
const templatesFor = (db, row) => db.prepare(
  'SELECT * FROM sales_playbook_templates WHERE tenant_key=? AND scene_key=? ORDER BY template_id')
  .all(row.tenant_key, row.scene_key);
const openOp = (db, row) => db.prepare(
  "SELECT * FROM sales_playbook_sync_ops WHERE tenant_key=? AND document_id=? AND status<>'committed'")
  .get(row.tenant_key, row.document_id);

function atomic(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

class SyncError extends Error {
  constructor(status, code) {
    super(code);
    this.syncStatus = status;
    this.code = code;
  }
}
function requireProof(ok, status = identity, code = 'IDENTITY_UNVERIFIED') {
  if (!ok) throw new SyncError(status, code);
}
function failure(e) {
  if (isFeishuPermissionDenied(e) || e?.status === 401 || e?.code === 'permission_denied')
    return [denied, 'PERMISSION_DENIED'];
  if (e instanceof SyncError) return [e.syncStatus, e.code];
  if (e?.syncStatus === format || e?.status === 502 && e instanceof RequestError)
    return [format, 'INVALID_TREE'];
  if (e?.status === 429 || (e?.status >= 500 && e?.status < 600) ||
      ['ETIMEDOUT','ECONNRESET','ECONNREFUSED','ENOTFOUND','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT'].includes(e?.code) ||
      ['TimeoutError','AbortError'].includes(e?.name)) return [null, 'TEMPORARY_FAILURE'];
  return [identity, 'UNVERIFIED_REMOTE'];
}

function freeze(db, row, status, code, now) {
  const changed = db.prepare('UPDATE sales_playbook_feishu_docs SET sync_frozen=1, sync_status=?, last_error=?, updated_at=? ' +
    'WHERE tenant_key=? AND scene_key=? AND document_id=? AND (sync_frozen=0 OR sync_status<>? OR last_error<>?)')
    .run(status, code, now, row.tenant_key, row.scene_key, row.document_id, status, code);
  if (changed.changes) db.prepare('UPDATE sales_playbook_templates SET recall_paused=1, policy_version=policy_version+1, ' +
    'updated_at=? WHERE tenant_key=? AND scene_key=? AND (recall_paused=0 OR ?=0)')
    .run(now, row.tenant_key, row.scene_key, row.sync_frozen);
}
function reportFailure(db, row, e, now) {
  const [status, code] = failure(e);
  if (status) atomic(db, () => freeze(db, row, status, code, now));
  else db.prepare('UPDATE sales_playbook_feishu_docs SET last_error=?, updated_at=? WHERE tenant_key=? AND document_id=?')
    .run(code, now, row.tenant_key, row.document_id);
  return { ok: false, blocked: !!status, status, code, sceneKey: row.scene_key };
}

function checkNode(node, space, parent, nodeId, documentId) {
  requireProof(token(nodeId) && token(documentId) && node?.node_token === nodeId && node.obj_token === documentId &&
    node.node_type === 'origin' && (!node.obj_type || node.obj_type === 'docx') &&
    !!space && String(node.space_id) === space && (parent === undefined || token(parent) && node.parent_node_token === parent));
}

async function verifyAcl(api, node, allowedEditors = []) {
  const wiki = { type: 'wiki', token: node.node_token }, doc = { type: 'docx', token: node.obj_token };
  requireProof(Array.isArray(allowedEditors) && typeof api.linkSharing === 'function', denied, 'ACL_UNVERIFIED');
  let appWriter = false;
  for (const resource of [wiki, doc]) {
    requireProof(['closed','tenant_readable'].includes(await api.linkSharing(resource)), denied, 'UNSAFE_SHARING');
    if (allowedEditors.length || !api.probeWrite) {
      const members = await api.members?.(resource);
      requireProof(Array.isArray(members), denied, 'ACL_UNVERIFIED');
      for (const member of members) {
        if (member.perm === 'view') continue;
        requireProof(['edit','full_access'].includes(member.perm), denied, 'UNKNOWN_MEMBER');
        const app = member.member_type === 'app' && member.member_id === api.appId && !!api.appId;
        if (app && resource === doc) appWriter = true;
        requireProof(app || !allowedEditors.length || allowedEditors.includes(member.member_id), denied, 'UNKNOWN_EDITOR');
      }
    }
  }
  requireProof(api.probeWrite ? await api.probeWrite(doc.token) === true : appWriter, denied, 'WRITE_UNVERIFIED');
}

export async function verifyPlaybookRootAndAcl({ api, storage, tenantKey, spaceId, playbookRoot,
  allowedEditors = [], parentNodeToken, now = Date.now() }) {
  let rootNode, rootVerified = false, version;
  try {
    registerRestrictedResource(storage, tenantKey, playbookRoot, 'root');
    rootNode = await api.node(playbookRoot);
    if (token(rootNode?.obj_token)) registerRestrictedResource(storage, tenantKey, rootNode.obj_token, 'document');
    checkNode(rootNode, spaceId, parentNodeToken, playbookRoot, rootNode?.obj_token);
    version = restrictionVersion(storage, tenantKey);
    rootVerified = true;
    await verifyAcl(api, rootNode, allowedEditors);
    return { ok: true, rootVerified, aclVerified: true, spaceId, rootNode, restrictionVersion: version, reason: '', verifiedAt: now };
  } catch (e) {
    const [status, reason] = failure(e);
    return { ok: false, rootVerified, aclVerified: false, spaceId, rootNode, restrictionVersion: version, status, reason };
  }
}

function verifyIsolation(store, tenant, node, doc, minimum = 2) {
  const policy = readRestrictionPolicy(store, tenant);
  requireProof(node !== doc && policy.ok && policy.version >= minimum &&
    [node, doc].every(id => isRestrictedKnowledgeResource(policy, id)), identity, 'ISOLATION_UNVERIFIED');
}

export async function ensureSceneDoc({ db, storage = db, api, tenantKey, sceneKey, spaceId, parentNodeToken,
  title, allowedEditors = [], now = Date.now() }) {
  const existing = getDoc(db, tenantKey, sceneKey);
  if (existing) return existing;
  requireProof(token(parentNodeToken) && token(tenantKey) && spaceId && title?.trim());
  const root = await verifyPlaybookRootAndAcl({ api, storage, tenantKey, spaceId, playbookRoot: parentNodeToken, allowedEditors, now });
  if (!root.ok) return root;
  const intent = atomic(db, () => {
    db.prepare("INSERT INTO sales_playbook_create_intents (tenant_key,scene_key,space_id,parent_node_token,intended_title," +
      "intent_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?,'prepared',?,?) ON CONFLICT(tenant_key,scene_key) DO NOTHING")
      .run(tenantKey, sceneKey, spaceId, parentNodeToken, title, randomUUID(), now, now);
    return getIntent(db, tenantKey, sceneKey);
  });
  const transition = (from, to, node) => db.prepare("UPDATE sales_playbook_create_intents SET status=?,updated_at=?," +
    "node_token=coalesce(?,node_token),document_id=coalesce(?,document_id) WHERE tenant_key=? AND intent_id=? AND status=?")
    .run(to, now, node?.node_token ?? null, node?.obj_token ?? null, tenantKey, intent.intent_id, from).changes;
  const block = () => {
    transition(intent.status, 'blocked');
    return { ok: false, blocked: true, status: 'blocked' };
  };
  if (intent.status === 'committed' || intent.space_id !== spaceId ||
      intent.parent_node_token !== parentNodeToken || intent.intended_title !== title) return block();
  const list = await api.children(spaceId, parentNodeToken);
  const candidates = list.filter(n => n.title?.trim() === title.trim());
  if (candidates.length > 1 || intent.status === 'blocked') return block();
  let node = candidates[0];
  if (!node) {
    if (intent.status !== 'prepared') return { ok: false, blocked: true, status: intent.status };
    if (!transition('prepared', 'sending')) return { ok: false, blocked: true, status: 'sending' };
    intent.status = 'sending';
    try {
      node = await api.create(spaceId, parentNodeToken, title);
    } catch (e) {
      transition('sending', 'unknown');
      return { ok: false, status: 'unknown', reason: failure(e)[1] };
    }
  }
  try {
    checkNode(node, spaceId, parentNodeToken, node?.node_token, node?.obj_token);
    requireProof(node.title?.trim() === title.trim() && (!intent.node_token || intent.node_token === node.node_token) &&
      (!intent.document_id || intent.document_id === node.obj_token) && node.node_token !== parentNodeToken);
  } catch { return block(); }

  const before = readRestrictionPolicy(storage, tenantKey);
  requireProof(before.ok);
  const added = [node.node_token, node.obj_token].filter(id => !before.denied.has(id)).length;
  if (!transition(intent.status, 'verifying', node))
    return getDoc(db, tenantKey, sceneKey) ?? { ok: false, blocked: true, status: 'verifying' };
  registerRestrictedResource(storage, tenantKey, node.node_token, 'node');
  registerRestrictedResource(storage, tenantKey, node.obj_token, 'document');
  verifyIsolation(storage, tenantKey, node.node_token, node.obj_token, before.version + added);
  await verifyScene(db, api, { tenant_key: tenantKey, scene_key: sceneKey, node_token: node.node_token, document_id: node.obj_token },
    spaceId, parentNodeToken, allowedEditors);
  return atomic(db, () => {
    verifyIsolation(db, tenantKey, node.node_token, node.obj_token, before.version + added);
    const prior = getDoc(db, tenantKey, sceneKey);
    if (prior) return prior;
    const live = getIntent(db, tenantKey, sceneKey);
    requireProof(live.node_token === node.node_token && live.document_id === node.obj_token && transition('verifying', 'committed'));
    db.prepare('INSERT INTO sales_playbook_feishu_docs (tenant_key,scene_key,node_token,document_id,title,updated_at) ' +
      'VALUES (?,?,?,?,?,?)').run(tenantKey, sceneKey, node.node_token, node.obj_token, title, now);
    return getDoc(db, tenantKey, sceneKey);
  });
}

// Only these fields form the editable projection. Metadata and unpublished notes
// never feed back into the content hash or the approved snapshot.
const labels = ['标题', '触发', '思路', '话术骨架', '风险码'];
function renderBody(t) {
  return [t.title, t.trigger_pattern, t.thinking_logic, t.reply_skeleton, t.pitfall_codes_json]
    .map((v, i) => labels[i] + '：' + v);
}
const renderMeta = t => '状态：' + t.status + ' · 证据数：' + t.evidence_count;
const anchor = t => '【' + t.template_id + '】';
const contentFields = ['scene_key','method_class','style_tag','objection_tags_json','target_grades_json',
  'title','trigger_pattern','thinking_logic','reply_skeleton','pitfall_codes_json','exclude_when_json','is_anti_pattern'];
const snapshot = t => Object.fromEntries(contentFields.map(k => [k, t[k]]));
const idsFor = entry => [entry.anchorBlockId, ...entry.metaBlockId ? [entry.metaBlockId] : [], ...entry.bodyBlockIds];
const pending = t => t.pending_content_version != null || t.content_version > t.remote_content_version;
const baseline = t => t.human_locked ? t.last_pulled_content_hash : t.last_pushed_content_hash;

function parseCard(doc, entry, t) {
  const lines = entry.bodyBlockIds.map(id => blockText(doc.byId.get(id)));
  requireProof(lines.length === labels.length && lines.every((s, i) => s.startsWith(labels[i] + '：')), format, 'INVALID_CARD');
  const [title, trigger_pattern, thinking_logic, reply_skeleton, pitfall_codes_json] =
    lines.map((s, i) => s.slice(labels[i].length + 1));
  let codes;
  try { codes = JSON.parse(pitfall_codes_json); } catch { /* invalid risk codes */ }
  requireProof(Array.isArray(codes) && codes.every(c => typeof c === 'string'), format, 'INVALID_RISK_CODES');
  return { ...snapshot(t), template_id: t.template_id, title, trigger_pattern, thinking_logic, reply_skeleton,
    pitfall_codes_json: JSON.stringify(codes) };
}

// Ignore Feishu's empty style defaults. Retain non-default styling and run
// boundaries so a style-only edit is still a competing human edit.
function styleOf(block) {
  const text = block.text;
  const styles = style => Object.entries(style ?? {}).filter(([, v]) => !!v).sort(([a], [b]) => a.localeCompare(b));
  const runs = text?.elements?.map(el => [el.text_run?.content, styles(el.text_run?.text_element_style)]) ?? [];
  return [styles(text?.style), runs.some(([, style]) => style.length) ? runs : []];
}
const textHash = lines => hash(lines.map(s => [s, [[], []]]));
const targetHash = (doc, ids) => hash(ids.map(id => {
  const b = doc.byId.get(id);
  return [blockText(b), styleOf(b)];
}));

function checkedMap(row, doc, templates, blockMap) {
  requireProof(doc?.revision >= row.last_synced_revision, format, 'REVISION_ROLLBACK');
  const result = validatePlaybookBlockMap({ tenantKey: row.tenant_key, sceneKey: row.scene_key,
    documentId: row.document_id, revision: doc.revision, formatVersion: row.block_map_format_version,
    ...(blockMap === undefined ? { rawBlockMapJson: row.block_map_json } : { blockMap }),
    verifiedTree: doc, currentTemplates: templates });
  requireProof(result.ok, result.syncStatus, result.code);
  for (const entry of Object.values(result.blockMap)) {
    for (const id of idsFor(entry)) {
      const raw = doc.byId.get(id);
      requireProof(raw.block_type === 2 && raw.parent_id === row.document_id && !raw.children?.length &&
        Array.isArray(raw.text?.elements) && raw.text.elements.every(e => typeof e.text_run?.content === 'string'),
      format, 'UNSUPPORTED_CARD_BLOCK');
    }
  }
  return result.blockMap;
}

function storedMap(db, row, doc, templates) {
  const map = checkedMap(row, doc, templates);
  verifyCheckpoint(db, row, map);
  return map;
}

async function verifyScene(db, api, row, space, parent, allowedEditors) {
  requireProof(token(parent) && token(row.node_token) && token(row.document_id));
  const intent = getIntent(db, row.tenant_key, row.scene_key);
  if (intent) requireProof(intent.space_id === space && intent.parent_node_token === parent &&
    intent.node_token === row.node_token && intent.document_id === row.document_id);
  const node = await api.node(row.node_token);
  if (token(node?.obj_token) && node.obj_token !== row.document_id)
    registerRestrictedResource(db, row.tenant_key, node.obj_token, 'document');
  checkNode(node, space, parent, row.node_token, row.document_id);
  verifyIsolation(db, row.tenant_key, row.node_token, row.document_id);
  await verifyAcl(api, node, allowedEditors);
}

function assertCurrent(db, row, opId) {
  const live = getDoc(db, row.tenant_key, row.scene_key);
  requireProof(live?.document_id === row.document_id && live.node_token === row.node_token &&
    live.block_map_json === row.block_map_json && live.last_synced_revision === row.last_synced_revision &&
    live.sync_frozen === row.sync_frozen && live.sync_status === row.sync_status &&
    openOp(db, row)?.op_id === opId, identity, 'CONCURRENT_CHANGE');
}
const versionKey = templates => hash(templates.map(t => [t.template_id, t.content_version, t.policy_version,
  t.status, t.human_locked, t.recall_paused, t.remote_content_version, t.pending_content_version,
  t.last_pulled_content_hash, t.last_pushed_content_hash]));

// A deletion needs a previously proven mapping. Keep a digest, never customer
// material, in the existing tenant metadata alongside the document checkpoint.
const proofKey = row => 'verified_map:' + row.document_id;
const proofHash = (row, revision, map) => hash([row.scene_key, row.node_token, revision, map]);
function verifyCheckpoint(db, row, map) {
  const proof = db.prepare('SELECT value FROM sales_playbook_meta WHERE tenant_key=? AND key=?')
    .get(row.tenant_key, proofKey(row))?.value;
  if (proof === undefined) return false;
  requireProof(proof === proofHash(row, row.last_synced_revision, map), identity, 'MAPPING_CHANGED');
  return true;
}
function checkpoint(db, row, doc, map, now, push = false) {
  checkedMap(row, doc, templatesFor(db, row), map);
  const time = push ? 'last_push_at=?' : "last_pull_at=?, acl_verified_at=?, sync_frozen=0, sync_status='ok'";
  db.prepare('UPDATE sales_playbook_feishu_docs SET last_synced_revision=?, block_map_json=?, last_error=\'\', ' +
    time + ',updated_at=? WHERE tenant_key=? AND document_id=?')
    .run(doc.revision, JSON.stringify(map), ...push ? [now] : [now, now], now, row.tenant_key, row.document_id);
  db.prepare('INSERT INTO sales_playbook_meta (tenant_key,key,value,updated_at) VALUES (?,?,?,?) ' +
    'ON CONFLICT(tenant_key,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
    .run(row.tenant_key, proofKey(row), proofHash(row, doc.revision, map), now);
}

function opIds(op, doc) {
  const ids = JSON.parse(op.target_block_ids_json);
  if (ids.length) return ids;
  const returned = JSON.parse(op.returned_ids_json ?? '[]');
  if (returned.length) return returned;
  if (op.op_kind === 'update_overview') return doc.rootChildren;
  if (op.op_kind !== 'append_card') return [];
  const positions = doc.rootChildren.map((id, i) => blockText(doc.byId.get(id)) === anchor({ template_id: op.target_template_id }) ? i : -1)
    .filter(i => i >= 0);
  requireProof(positions.length <= 1);
  return positions.length ? doc.rootChildren.slice(positions[0], positions[0] + labels.length + 2) : [];
}

export function classifySync409({ op, doc, localBeforeHash = op.before_hash, localAfterHash = op.after_hash }) {
  if (!doc?.treeVerified || !(doc.byId instanceof Map) || !doc.byId.has(op.document_id) ||
      !Number.isSafeInteger(doc.revision) || doc.revision < op.expected_revision) return 'identity_or_tree_invalid';
  let ids;
  try { ids = opIds(op, doc); } catch { return 'identity_or_tree_invalid'; }
  if (!ids.length || ids.some(id => !doc.byId.has(id))) return 'target_missing';
  const actual = targetHash(doc, ids);
  if (actual === localAfterHash && doc.revision > op.expected_revision) return 'already_applied';
  if (actual === localBeforeHash) return 'unrelated_concurrent_edit';
  return 'human_conflict';
}

function resolveWrite(db, row, op, doc, now, rejected = false) {
  const templates = templatesFor(db, row);
  const kind = classifySync409({ op, doc });
  const map = storedMap(db, row, doc, templates);
  const ids = opIds(op, doc);
  const t = templates.find(t => t.template_id === op.target_template_id);
  const entry = map[op.target_template_id];
  const overview = op.op_kind === 'update_overview', append = op.op_kind === 'append_card';
  const meta = op.op_kind === 'patch_meta';
  requireProof(op.scene_key === row.scene_key && overview === (row.scene_key === 'overview'));
  if (!overview) {
    requireProof(t && (append ? !entry : !!entry));
    if (!append) requireProof(JSON.stringify(ids) === JSON.stringify(meta ? [entry.metaBlockId] : entry.bodyBlockIds));
  }
  return atomic(db, () => {
    assertCurrent(db, row, op.op_id);
    requireProof(versionKey(templatesFor(db, row)) === versionKey(templates), identity, 'LOCAL_VERSION_CONFLICT');
    const proof = db.prepare('SELECT value FROM sales_playbook_meta WHERE tenant_key=? AND key=?')
      .get(row.tenant_key, 'pending_write:' + row.document_id)?.value;
    const changed = proof && proof !== hash([op.op_id, versionKey(templates)]);
    db.prepare('DELETE FROM sales_playbook_meta WHERE tenant_key=? AND key=?')
      .run(row.tenant_key, 'pending_write:' + row.document_id);
    if (kind === 'unrelated_concurrent_edit' && rejected) {
      // A definite 409 with unchanged target is safe to replan after a fresh pull.
      db.prepare('DELETE FROM sales_playbook_sync_ops WHERE op_id=?').run(op.op_id);
      return { ok: false, blocked: false, status: kind };
    }
    if (changed || kind !== 'already_applied') {
      db.prepare("UPDATE sales_playbook_sync_ops SET status='conflict',updated_at=? WHERE op_id=?").run(now, op.op_id);
      freeze(db, row, identity, 'WRITE_CONFLICT', now);
      return { ok: false, blocked: true, status: 'conflict', classification: changed ? 'local_version_changed' : kind };
    }
    if (append) {
      requireProof(ids.length === labels.length + 2);
      map[t.template_id] = { anchorBlockId: ids[0], metaBlockId: ids[1], bodyBlockIds: ids.slice(2) };
    }
    if (!overview && !meta) {
      const body = map[t.template_id].bodyBlockIds;
      requireProof(!t.human_locked && targetHash(doc, body) === textHash(renderBody(t)) &&
        ['active','cold'].includes(t.status) && !t.recall_paused, identity, 'LOCAL_VERSION_CONFLICT');
      db.prepare('UPDATE sales_playbook_templates SET remote_content_version=content_version,pending_content_version=NULL,' +
        'last_pushed_content_hash=?,sync_revision=?,updated_at=? WHERE tenant_key=? AND template_id=?')
        .run(targetHash(doc, body), doc.revision, now, row.tenant_key, t.template_id);
    }
    checkpoint(db, row, doc, map, now, true);
    db.prepare("UPDATE sales_playbook_sync_ops SET status='committed', result_revision=?, returned_ids_json=?, updated_at=? WHERE op_id=?")
      .run(doc.revision, JSON.stringify(ids), now, op.op_id);
    return { ok: true, status: 'committed', classification: kind, revision: doc.revision };
  });
}

export async function recoverOpenSyncOps({ db, api, tenantKey, docRow, now = Date.now() }) {
  const row = getDoc(db, tenantKey, docRow.scene_key);
  requireProof(row && row.document_id === docRow.document_id && docRow.tenant_key === tenantKey);
  const op = openOp(db, row);
  if (!op) return { ok: true };
  if (['blocked','conflict'].includes(op.status)) return { ok: false, blocked: true, status: op.status };
  if (op.status === 'prepared') {
    const { changes } = db.prepare("DELETE FROM sales_playbook_sync_ops WHERE op_id=? AND status='prepared'").run(op.op_id);
    return { ok: !!changes, blocked: !changes, status: changes ? 'abandoned' : 'sending' };
  }
  try {
    const doc = await api.readVerifiedDoc(row.document_id);
    return resolveWrite(db, row, op, doc, now);
  } catch (e) {
    return reportFailure(db, row, e, now);
  }
}

function revision(db, t, source, now) {
  db.prepare('INSERT INTO sales_playbook_revisions (tenant_key,template_id,revision_seq,content_version,policy_version,' +
    'change_source,snapshot_json,created_at) SELECT ?,?,coalesce(max(revision_seq),0)+1,?,?,?,?,? ' +
    'FROM sales_playbook_revisions WHERE tenant_key=? AND template_id=?')
    .run(t.tenant_key, t.template_id, t.content_version, t.policy_version, source,
      JSON.stringify({ ...snapshot(t), status: t.status, algo_version: 'v1' }), now, t.tenant_key, t.template_id);
}

function acceptEdit(db, t, card, digest, now) {
  const key = [t.tenant_key, t.template_id, t.content_version];
  const next = t.content_version + 1;
  const updated = db.prepare('UPDATE sales_playbook_templates SET title=?,trigger_pattern=?,thinking_logic=?,reply_skeleton=?,' +
    'pitfall_codes_json=?,content_version=?,remote_content_version=?,human_locked=1,human_edited_at=?,last_pulled_content_hash=?,' +
    'updated_at=? WHERE tenant_key=? AND template_id=? AND content_version=? AND policy_version=?')
    .run(card.title, card.trigger_pattern, card.thinking_logic, card.reply_skeleton, card.pitfall_codes_json,
      next, next, now, digest, now, ...key, t.policy_version);
  requireProof(updated.changes === 1);
  db.prepare('INSERT INTO sales_playbook_content_versions (tenant_key,template_id,content_version,content_hash,created_at) VALUES (?,?,?,?,?)')
    .run(t.tenant_key, t.template_id, next, hash(snapshot(card)), now);
  const copied = db.prepare('INSERT INTO sales_playbook_template_sources (tenant_key,template_id,content_version,source_group_id,' +
    'customer_id,corp_id,source_type,source_ref,source_version,grant_revision,source_status,document_id,document_revision,created_at) ' +
    'SELECT tenant_key,template_id,?,source_group_id,customer_id,corp_id,source_type,source_ref,source_version,grant_revision,' +
    'source_status,document_id,document_revision,? FROM sales_playbook_template_sources ' +
    "WHERE tenant_key=? AND template_id=? AND content_version=? AND source_status='valid'").run(next, now, ...key);
  requireProof(copied.changes > 0, identity, 'SOURCE_UNVERIFIED');
  revision(db, { ...t, ...card, content_version: next }, 'feishu_human_edit', now);
}

function disable(db, t, now) {
  db.prepare("UPDATE sales_playbook_templates SET status='human_disabled',recall_paused=1,policy_version=policy_version+1," +
    "updated_at=? WHERE tenant_key=? AND template_id=?").run(now, t.tenant_key, t.template_id);
  const groups = db.prepare('SELECT DISTINCT source_group_id FROM sales_playbook_template_sources ' +
    'WHERE tenant_key=? AND template_id=? AND content_version=? ORDER BY source_group_id')
    .all(t.tenant_key, t.template_id, t.content_version).map(s => s.source_group_id);
  const normalized = renderBody(t).join('').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');
  const tokens = [...new Set(Array.from(normalized, (_, i) => normalized.slice(i, i + 2)))].slice(0, 128);
  db.prepare('INSERT INTO sales_playbook_suppressions (tenant_key,suppression_id,origin_template_id,scene_key,style_tag,' +
    'objection_tags_json,normalized_fingerprint,token_set_json,source_group_fingerprint,applicability_fingerprint,disabled_at) ' +
    'VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(t.tenant_key, randomUUID(), t.template_id, t.scene_key, t.style_tag,
      t.objection_tags_json, hash(normalized), JSON.stringify(tokens), hash(groups),
      hash([t.method_class, t.target_grades_json, t.exclude_when_json]), now);
  revision(db, { ...t, status: 'human_disabled', policy_version: t.policy_version + 1 }, 'feishu_human_delete', now);
}

function pullMap(db, row, doc, templates) {
  const parsed = parseStrictBlockMapJson(row.block_map_json);
  requireProof(parsed.ok && doc?.treeVerified === true && doc.byId instanceof Map, format, 'INVALID_MAP_OR_TREE');
  const map = parsed.value, removed = [];
  const known = verifyCheckpoint(db, row, map);
  // A missing individual block always fails checkedMap. An entire *previously
  // verified* card may retire only after the other six documents corroborate it.
  if (known && doc.revision > row.last_synced_revision) {
    for (const [id, entry] of Object.entries(map)) {
      if (idsFor(entry).every(bid => !doc.byId.has(bid))) {
        const t = templates.find(t => t.template_id === id);
        requireProof(t && !pending(t) && t.remote_content_version > 0);
        removed.push(t);
        delete map[id];
      }
    }
  }
  checkedMap(row, doc, templates, map);
  if (removed.length) {
    const accounted = new Set(Object.values(map).flatMap(idsFor));
    requireProof(doc.rootChildren.every(id => accounted.has(id) || !blockText(doc.byId.get(id)).trim() &&
      !doc.byId.get(id).children?.length), format, 'UNMAPPED_REMAINDER');
  }
  for (const t of templates) {
    if (t.remote_content_version > 0 && t.status !== 'human_disabled')
      requireProof(map[t.template_id] || removed.includes(t), identity, 'MISSING_TEMPLATE_MAPPING');
  }
  return { map, removed };
}

async function planEdits(doc, templates, map, validateEditedCard) {
  const edits = [];
  for (const t of templates) {
    const entry = map[t.template_id];
    if (!entry) continue;
    requireProof(t.remote_content_version > 0 && t.content_version >= t.remote_content_version &&
      (t.pending_content_version == null || t.pending_content_version === t.content_version) && baseline(t),
    identity, 'VERSION_UNVERIFIED');
    const digest = targetHash(doc, entry.bodyBlockIds);
    if (digest === baseline(t) || t.status === 'quarantined') continue;
    requireProof(!pending(t), identity, 'LOCAL_REMOTE_CONFLICT');
    requireProof(['active','cold'].includes(t.status) && !t.recall_paused, identity, 'INACTIVE_TEMPLATE');
    const card = parseCard(doc, entry, t);
    const safe = passed(await validateEditedCard?.(Object.freeze(card), Object.freeze(t)));
    edits.push({ t, card, digest, safe });
  }
  return edits;
}

export async function syncPlaybookPull({ db, api, tenantKey, spaceId, rootNodeToken, sceneDocs, allowedEditors = [],
  validateEditedCard, onHumanDisable, now = Date.now() }) {
  const rows = sceneDocs ?? db.prepare('SELECT * FROM sales_playbook_feishu_docs WHERE tenant_key=?').all(tenantKey);
  const plans = [], failures = [], disabled = [], conflicts = [], edits = [], quarantined = [];
  const seen = new Set(), locations = new Map();
  const root = await verifyPlaybookRootAndAcl({ api, storage: db, tenantKey, spaceId, playbookRoot: rootNodeToken, allowedEditors, now });
  for (const candidate of rows) {
    let row = getDoc(db, tenantKey, candidate.scene_key);
    if (!row || seen.has(row.scene_key) || row.document_id !== candidate.document_id || candidate.tenant_key !== tenantKey) {
      failures.push({ code: 'INVALID_SCOPE' });
      continue;
    }
    seen.add(row.scene_key);
    try {
      requireProof(root.ok, root.status, root.reason);
      await verifyScene(db, api, row, spaceId, rootNodeToken, allowedEditors);
      const recovery = await recoverOpenSyncOps({ db, api, tenantKey, docRow: row, now });
      if (!recovery.ok) { failures.push(recovery); continue; }
      row = getDoc(db, tenantKey, row.scene_key);
      if (row.sync_frozen || row.sync_status !== 'ok') {
        failures.push({ sceneKey: row.scene_key, status: row.sync_status, blocked: true });
        continue;
      }
      const doc = await api.readVerifiedDoc(row.document_id);
      const templates = templatesFor(db, row);
      const { map, removed } = pullMap(db, row, doc, templates);
      for (const [bid, block] of doc.byId) {
        if (row.scene_key === 'overview') break;
        for (const id of blockText(block).match(/\bPB-\d{4,13}\b/g) ?? []) {
          if (!locations.has(id)) locations.set(id, []);
          locations.get(id).push({ row, bid });
        }
      }
      const changes = await planEdits(doc, templates, map, validateEditedCard);
      plans.push({ row, doc, templates, map, removed, changes });
    } catch (e) {
      if (e.code === 'LOCAL_REMOTE_CONFLICT') conflicts.push(row.scene_key);
      failures.push(reportFailure(db, row, e, now));
    }
  }

  const complete = !failures.length && PLAYBOOK_SCENE_DOC_SPECS.slice(1).every(s => seen.has(s.sceneKey));
  const blocked = new Set();
  for (const { row, map, removed } of plans) {
    for (const t of removed) {
      if (!complete || locations.has(t.template_id)) blocked.add(row);
    }
    if (row.scene_key === 'overview') continue;
    for (const [id, places] of locations) {
      if (places.some(p => p.row === row && p.bid !== map[id]?.anchorBlockId)) blocked.add(row);
    }
  }
  if (blocked.size) for (const plan of plans) if (plan.removed.length) blocked.add(plan.row);
  for (const row of blocked) failures.push(reportFailure(db, row, new SyncError(identity, 'MOVE_OR_INCOMPLETE_PULL'), now));

  // No awaits inside the transaction. In particular a late source revocation,
  // change of owner/version or newly opened operation invalidates the whole plan.
  const ready = plans.filter(p => !blocked.has(p.row));
  try {
    atomic(db, () => {
      for (const { row, templates } of ready) {
        assertCurrent(db, row);
        requireProof(versionKey(templatesFor(db, row)) === versionKey(templates));
      }
      for (const { row, doc, map, changes, removed } of ready) {
        for (const { t, card, digest, safe } of changes) {
          if (safe) {
            acceptEdit(db, t, card, digest, now);
            edits.push(t.template_id);
          } else {
            db.prepare("UPDATE sales_playbook_templates SET status='quarantined',recall_paused=1,policy_version=policy_version+1," +
              "quarantine_reason='MANUAL_HOLD',updated_at=? WHERE tenant_key=? AND template_id=?").run(now, tenantKey, t.template_id);
            quarantined.push(t.template_id);
          }
        }
        for (const t of removed) {
          if (onHumanDisable) {
            requireProof(onHumanDisable.constructor.name !== 'AsyncFunction', identity, 'ASYNC_DISABLE_UNSUPPORTED');
            const result = onHumanDisable({ db, tenantKey, template: t, templateId: t.template_id, now });
            requireProof(!result?.then && result !== false && result?.ok !== false, identity, 'DISABLE_REJECTED');
          } else disable(db, t, now);
          disabled.push(t.template_id);
        }
        checkpoint(db, row, doc, map, now);
      }
    });
  } catch (e) {
    for (const { row } of ready) failures.push(reportFailure(db, row, e, now));
    disabled.length = edits.length = quarantined.length = 0;
  }
  return { ok: !failures.length, failures, conflicts, edits, quarantined, disabled };
}

function overviewText(stats = {}) {
  const count = key => Number.isSafeInteger(stats[key]) && stats[key] >= 0 ? stats[key] : '待核';
  const ids = Array.isArray(stats.pendingIds) ? stats.pendingIds.filter(id =>
    typeof id === 'string' && templateIdPattern.test(id)) : [];
  return '打法总览 · 生效 ' + count('active') + ' · 隔离 ' + count('quarantined') + ' · 待复核 ' +
    [...new Set(ids)].sort().slice(0, 100).join('、');
}

function nextWrite(row, doc, templates, map, selected, overviewStats) {
  if (row.scene_key === 'overview') {
    const ids = doc.rootChildren;
    const lines = [overviewText(overviewStats)];
    const block = doc.byId.get(ids[0]);
    requireProof(ids.length <= 1 && (!ids.length || block?.block_type === 2 && !block.children?.length &&
      doc.prunedBlocks.some(b => b.id === ids[0]) && blockText(block).startsWith('打法总览 · ')),
      format, 'UNKNOWN_OVERVIEW');
    if (targetHash(doc, ids) !== textHash(lines)) return { kind: 'update_overview', ids, lines };
    return;
  }
  for (const t of templates) {
    if (selected && !selected.has(t.template_id)) continue;
    if (!['active','cold'].includes(t.status) || t.recall_paused) continue;
    const entry = map[t.template_id];
    if (!entry) {
      requireProof(!t.remote_content_version && !t.human_locked &&
        ![...doc.byId.values()].some(b => blockText(b).includes(t.template_id)), identity, 'MISSING_TEMPLATE_MAPPING');
      return { kind: 'append_card', ids: [], lines: [anchor(t), renderMeta(t), ...renderBody(t)], t };
    }
    requireProof(t.remote_content_version > 0 && t.content_version >= t.remote_content_version &&
      (t.pending_content_version == null || t.pending_content_version === t.content_version) &&
      baseline(t) === targetHash(doc, entry.bodyBlockIds), identity, 'LOCAL_REMOTE_CONFLICT');
    if (pending(t) && !t.human_locked)
      return { kind: 'patch_system_body', ids: entry.bodyBlockIds, lines: renderBody(t), t };
    if (entry.metaBlockId && blockText(doc.byId.get(entry.metaBlockId)) !== renderMeta(t))
      return { kind: 'patch_meta', ids: [entry.metaBlockId], lines: [renderMeta(t)], t };
  }
}

async function sendWrite(db, api, row, doc, plan, versions, now) {
  const { kind, ids, lines, t } = plan;
  const op = atomic(db, () => {
    assertCurrent(db, row);
    requireProof(versionKey(templatesFor(db, row)) === versions, identity, 'LOCAL_VERSION_CONFLICT');
    const id = randomUUID();
    db.prepare('INSERT INTO sales_playbook_meta (tenant_key,key,value,updated_at) VALUES (?,?,?,?) ' +
      'ON CONFLICT(tenant_key,key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
      .run(row.tenant_key, 'pending_write:' + row.document_id, hash([id, versions]), now);
    db.prepare('INSERT INTO sales_playbook_sync_ops (op_id,tenant_key,scene_key,document_id,expected_revision,op_kind,' +
      'target_template_id,target_block_ids_json,before_hash,after_hash,client_token,status,created_at,updated_at) ' +
      "VALUES (?,?,?,?,?,?,?,?,?,?,?,'prepared',?,?)").run(id, row.tenant_key, row.scene_key, row.document_id,
        doc.revision, kind, t?.template_id ?? '', JSON.stringify(ids), targetHash(doc, ids), textHash(lines), randomUUID(), now, now);
    db.prepare("UPDATE sales_playbook_sync_ops SET status='sending' WHERE op_id=? AND status='prepared'").run(id);
    return openOp(db, row);
  });
  const args = [row.document_id, doc.revision, op.client_token];
  let rejected = false;
  try {
    const result = ids.length ?
      await api.patch(...args, ids.map((id, i) => ({ id, text: lines[i] }))) :
      await api.append(...args, lines, doc.rootChildren.length);
    const returned = result?.children?.map(b => b.block_id) ?? [];
    db.prepare("UPDATE sales_playbook_sync_ops SET status='verifying',returned_ids_json=?,updated_at=? WHERE op_id=? AND status='sending'")
      .run(JSON.stringify(returned), now, op.op_id);
    op.returned_ids_json = JSON.stringify(returned);
  } catch (e) {
    db.prepare("UPDATE sales_playbook_sync_ops SET status='unknown',updated_at=? WHERE op_id=? AND status='sending'")
      .run(now, op.op_id);
    if (e.status !== 409) throw e;
    rejected = true;
  }
  const actual = await api.readVerifiedDoc(row.document_id);
  return resolveWrite(db, row, op, actual, now, rejected);
}

export async function syncPlaybookPush({ db, api, tenantKey, docRow, templates, overviewStats, spaceId,
  rootNodeToken, allowedEditors = [], now = Date.now() }) {
  let row = getDoc(db, tenantKey, docRow.scene_key);
  requireProof(row && docRow.tenant_key === tenantKey && row.document_id === docRow.document_id);
  const intent = getIntent(db, tenantKey, row.scene_key);
  const space = spaceId ?? intent?.space_id, parent = rootNodeToken ?? intent?.parent_node_token;
  const selected = templates && new Set(templates.map(t => t.template_id));
  const results = [];
  try {
    if (row.sync_frozen || row.sync_status !== 'ok') return { ok: false, blocked: true, status: row.sync_status };
    const root = await verifyPlaybookRootAndAcl({ api, storage: db, tenantKey, spaceId: space, playbookRoot: parent, allowedEditors, now });
    requireProof(root.ok, root.status, root.reason);
    await verifyScene(db, api, row, space, parent, allowedEditors);
    const recovery = await recoverOpenSyncOps({ db, api, tenantKey, docRow: row, now });
    if (!recovery.ok) return recovery;
    // Re-read the database and the revision after each operation. The transport
    // response alone cannot authorize the next conditional write.
    const limit = templatesFor(db, row).length * 2 + 1;
    for (let step = 0; step <= limit; step++) {
      row = getDoc(db, tenantKey, row.scene_key);
      if (row.sync_frozen || row.sync_status !== 'ok' || openOp(db, row)) return { ok: false, blocked: true };
      if (step) await verifyScene(db, api, row, space, parent, allowedEditors);
      const doc = await api.readVerifiedDoc(row.document_id);
      const live = templatesFor(db, row);
      const map = storedMap(db, row, doc, live);
      if (row.last_synced_revision && doc.revision !== row.last_synced_revision)
        return { ok: false, blocked: true, status: 'pull_required' };
      const plan = nextWrite(row, doc, live, map, selected, overviewStats);
      if (!plan) return { ok: true, results, revision: doc.revision };
      const result = await sendWrite(db, api, row, doc, plan, versionKey(live), now);
      if (!result.ok) return result;
      results.push(result);
    }
    return { ok: false, blocked: true, status: 'pull_required' };
  } catch (e) {
    return reportFailure(db, row, e, now);
  }
}

export async function resumePlaybookDoc({ db, storage = db, api, tenantKey, sceneKey, spaceId, rootNodeToken,
  allowedEditors = [], verifySources, checkSuppressed, validateContent, now = Date.now() }) {
  const row = getDoc(db, tenantKey, sceneKey);
  if (!row) return { ok: false, blocked: true, status: identity };
  try {
    const root = await verifyPlaybookRootAndAcl({ api, storage, tenantKey, spaceId, playbookRoot: rootNodeToken, allowedEditors, now });
    requireProof(root.ok, root.status, root.reason);
    await verifyScene(db, api, row, spaceId, rootNodeToken, allowedEditors);
    requireProof(!openOp(db, row), identity, 'UNRESOLVED_OPERATION');
    const doc = await api.readVerifiedDoc(row.document_id);
    const templates = templatesFor(db, row);
    const map = storedMap(db, row, doc, templates);
    const versions = versionKey(templates);
    const resumable = [];
    for (const t of templates) {
      const entry = map[t.template_id];
      if (t.status === 'human_disabled' && !entry) continue;
      requireProof(entry && ['active','cold'].includes(t.status) && !pending(t) &&
        t.remote_content_version === t.content_version && t.policy_version > 0 &&
        targetHash(doc, entry.bodyBlockIds) === baseline(t), identity, 'VERSION_UNVERIFIED');
      const card = parseCard(doc, entry, t);
      requireProof(hash(snapshot(card)) === hash(snapshot(t)) && passed(await validateContent?.(card, t)),
        format, 'CONTENT_UNVERIFIED');
      const context = { tenantKey, templateId: t.template_id, contentVersion: t.content_version, policyVersion: t.policy_version };
      requireProof(passed(await verifySources?.(db, context)), identity, 'SOURCE_UNVERIFIED');
      const suppression = await checkSuppressed?.(t, context);
      requireProof(suppression === false || suppression?.ok === true && suppression.suppressed === false,
        identity, 'SUPPRESSION_UNVERIFIED');
      resumable.push(t);
    }
    await verifyScene(db, api, row, spaceId, rootNodeToken, allowedEditors);
    const latest = api.readRevision ? await api.readRevision(row.document_id) :
      (await api.readVerifiedDoc(row.document_id)).revision;
    requireProof(latest === doc.revision, identity, 'REMOTE_VERSION_CHANGED');
    atomic(db, () => {
      assertCurrent(db, row);
      requireProof(versionKey(templatesFor(db, row)) === versions);
      for (const t of resumable) {
        const args = [tenantKey, t.template_id, t.content_version];
        const source = db.prepare('SELECT count(*) AS total, count(*) FILTER(WHERE source_status<>\'valid\') AS invalid ' +
          'FROM sales_playbook_template_sources WHERE tenant_key=? AND template_id=? AND content_version=?').get(...args);
        requireProof(source.total > 0 && !source.invalid && !db.prepare('SELECT 1 FROM sales_playbook_suppressions ' +
          'WHERE tenant_key=? AND origin_template_id=? AND restored_at IS NULL').get(tenantKey, t.template_id),
        identity, 'SOURCE_OR_SUPPRESSION_CHANGED');
        db.prepare('UPDATE sales_playbook_templates SET recall_paused=0,policy_version=policy_version+1,updated_at=? ' +
          'WHERE tenant_key=? AND template_id=? AND content_version=? AND recall_paused=1').run(now, ...args);
      }
      checkpoint(db, row, doc, map, now);
    });
    return { ok: true, revision: doc.revision };
  } catch (e) {
    return reportFailure(db, row, e, now);
  }
}
