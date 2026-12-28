import { blockText } from './doc-tree.mjs';

const plain = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const id = value => typeof value === 'string' && !!value.trim() && !value.includes('\0');
export const templateIdPattern = /^PB-\d{4,13}$/;
const scenes = new Set(['overview', 'icebreak', 'discovery', 'price', 'time_partner',
  'wakeup_rescue', 'close_invite', 'pitfalls']);

const escapes = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const invalid = { ok: false, code: 'INVALID_JSON', reason: '映射必须是有效 JSON 对象' };

export function parseStrictBlockMapJson(rawJson) {
  if (typeof rawJson !== 'string') return { ...invalid };
  // Scan quoted tokens before JSON.parse can collapse keys. Syntax outside strings
  // is checked by the native parser after all object scopes have been scanned.
  const scopes = [];
  for (let i = 0; i < rawJson.length; i++) {
    const ch = rawJson[i];
    if (ch === '{') scopes.push(new Set());
    if (ch === '}' && !scopes.pop()) return { ...invalid };
    if (ch !== '"') continue;
    let value = '';
    while (++i < rawJson.length && rawJson[i] !== '"') {
      if (rawJson[i] < ' ') return { ...invalid };
      if (rawJson[i] !== '\\') {
        value += rawJson[i];
        continue;
      }
      const esc = rawJson[++i];
      if (esc === 'u') {
        const hex = rawJson.slice(i + 1, i + 5);
        if (!/^[\da-f]{4}$/i.test(hex)) return { ...invalid };
        value += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      } else if (Object.hasOwn(escapes, esc)) value += escapes[esc];
      else return { ...invalid };
    }
    if (i >= rawJson.length) return { ...invalid };
    while (/[ \t\r\n]/.test(rawJson[i + 1])) i++;
    if (rawJson[i + 1] !== ':') continue;
    const keys = scopes.at(-1);
    if (!keys) return { ...invalid };
    if (keys.has(value)) return { ok: false, code: 'DUPLICATE_JSON_KEY', reason: '映射对象存在重复属性' };
    keys.add(value);
  }
  try {
    const value = JSON.parse(rawJson);
    if (plain(value)) return { ok: true, value };
  } catch { /* No raw parser diagnostics in the sync log. */ }
  return { ...invalid };
}

export function validatePlaybookBlockMap({ tenantKey, sceneKey, documentId, revision, expectedRevision,
  formatVersion, rawBlockMapJson, blockMap, verifiedTree: tree, currentTemplates }) {
  const fail = (code, reason, affectedTemplateIds = [], identity = false) => ({
    ok: false, code, reason, affectedTemplateIds,
    syncStatus: identity ? 'identity_review_needed' : 'format_review_needed',
  });
  if (rawBlockMapJson !== undefined) {
    const parsed = parseStrictBlockMapJson(rawBlockMapJson);
    if (!parsed.ok) return fail(parsed.code, parsed.reason);
    blockMap = parsed.value;
  }
  if (!plain(blockMap)) return fail('INVALID_MAP', invalid.reason);
  if (!id(tenantKey) || !/^[\w-]{1,160}$/.test(tenantKey) || !scenes.has(sceneKey) || !id(documentId) ||
      (tree?.documentId != null && tree.documentId !== documentId) ||
      (tree?.tenantKey != null && tree.tenantKey !== tenantKey) ||
      (tree?.sceneKey != null && tree.sceneKey !== sceneKey))
    return fail('INVALID_SCOPE', '租户或文档归属异常', [], true);
  if (formatVersion !== 1) return fail('UNKNOWN_FORMAT', '映射版本不受支持');
  if (tree?.treeVerified !== true || !(tree.byId instanceof Map) || !tree.byId.has(documentId) ||
      tree.byId.get(documentId)?.parent_id ||
      !Number.isSafeInteger(revision) || revision <= 0 || (tree.revision !== undefined && tree.revision !== revision) ||
      (expectedRevision !== undefined && expectedRevision !== revision))
    return fail('UNVERIFIED_REVISION', '文档树或版本未核实');

  const templates = currentTemplates instanceof Map ? currentTemplates :
    new Map(Array.isArray(currentTemplates) ? currentTemplates.map(t => [t.template_id ?? t.templateId, t]) :
      Object.entries(currentTemplates ?? {}));
  const allowed = tree.prunedBlocks && new Set(tree.prunedBlocks.map(b => b.id ?? b.block_id));
  const used = new Map();
  for (const [key, entry] of Object.entries(blockMap)) {
    if (!templateIdPattern.test(key)) return fail('INVALID_TEMPLATE_ID', '模板编号无效');
    const t = templates.get(key);
    if (!t || (t.template_id ?? t.templateId ?? key) !== key || (t.tenant_key ?? t.tenantKey) !== tenantKey ||
        (t.scene_key ?? t.sceneKey) !== sceneKey || sceneKey === 'overview')
      return fail('TEMPLATE_SCOPE', '模板不存在或归属不一致', [key], true);
    if (!plain(entry) || !Object.hasOwn(entry, 'anchorBlockId') || !Object.hasOwn(entry, 'bodyBlockIds') ||
        !Array.isArray(entry.bodyBlockIds) || !entry.bodyBlockIds.length ||
        Object.keys(entry).some(k => !['anchorBlockId', 'metaBlockId', 'bodyBlockIds'].includes(k)))
      return fail('INVALID_ENTRY', '映射条目无效', [key]);
    const ids = [entry.anchorBlockId, ...entry.bodyBlockIds];
    if (Object.hasOwn(entry, 'metaBlockId') && entry.metaBlockId !== null) ids.push(entry.metaBlockId);
    for (const bid of ids) {
      if (!id(bid) || bid === documentId || !tree.byId.has(bid) || (allowed && !allowed.has(bid)))
        return fail('MISSING_BLOCK', '映射块缺失或不可使用', [key]);
      if (used.has(bid)) return fail('SHARED_BLOCK', '区块被重复分配', [...new Set([used.get(bid), key])]);
      used.set(bid, key);
    }
  }
  for (const [key, entry] of Object.entries(blockMap)) {
    const text = blockText(tree.byId.get(entry.anchorBlockId));
    const matches = text.match(/\bPB-\d+\b/g);
    if (matches?.length !== 1 || matches[0] !== key)
      return fail('ANCHOR_DRIFT', '锚点编号不一致', [key], true);
  }
  return { ok: true, blockMap };
}
