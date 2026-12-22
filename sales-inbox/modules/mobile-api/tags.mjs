import { historicalProduct, productMatches } from '../../business-profile.mjs';
import { reply } from '../../core/http.mjs';
import { isMasterCustomer } from '../../customer-master.mjs';
import { can } from '../../platform/authorization.mjs';
import { cleanTags } from '../crm-v2/command.mjs';
import { invalid, mobileTenantRoute, object, parameters, tenantForbidden, wrongMethod } from './shared.mjs';

export const tagSuggestionsRouteSpec = { path: '/sales/m-api/tags/suggestions', kind: 'exact', transport: 'web', access: 'team' };

function tagValue(value) {
  if (typeof value !== 'string') throw invalid();
  const tag = value.normalize('NFKC').trim();
  if (!tag || [...tag].length > 20) throw invalid();
  return tag;
}

function productLabel(products, tag) {
  return historicalProduct(products, { name: tag.value, productId: tag.productId })?.name ?? tag.value;
}

// 只投影产品标签，其他分组保持原值和顺序，读取时不触碰客户版本和审计。
export function displayTags(tags, readProfile) {
  if (!readProfile || !tags.some(tag => tag.kind === 'product')) return tags;
  const { products } = readProfile();
  const seen = new Set();
  return tags.flatMap(tag => {
    if (tag.kind !== 'product') return [tag];
    const value = productLabel(products, tag);
    if (seen.has(value)) return [];
    seen.add(value);
    return [{ kind: 'product', value }];
  });
}

export function tagFilter(value, products) {
  const label = productLabel(products, { value });
  return tag => tag.value === value || tag.kind === 'product' && productLabel(products, tag) === label;
}

function group(values, kind, products, stored) {
  if (!Array.isArray(values)) throw invalid();
  const tags = new Map();
  for (const input of values) {
    let value = tagValue(input);
    if (kind === 'product') {
      const matches = productMatches(products, value);
      if (matches.length === 1) value = tagValue(matches[0].name);
      else {
        // 手机编辑自定义标签时会一同提交产品组。只允许保留本客户已有的历史项。
        const prior = historicalProduct(products, { name: value });
        if (matches.length || !prior || !stored.some(tag => tag.kind === 'product' && productLabel(products, tag) === prior.name)) throw invalid();
        value = tagValue(prior.name);
      }
    }
    const key = value.toLowerCase();
    if (!tags.has(key)) tags.set(key, { kind, value });
  }
  if (kind === 'custom' && tags.size > 15) throw invalid();
  return [...tags.values()];
}

export function crmTagPatch(body, readProfile, stored = []) {
  const patch = body.patch === undefined ? {} : body.patch;
  if (!object(patch)) throw invalid();
  const groups = {};
  const rest = { ...patch };
  for (const kind of ['custom','product']) {
    const key = kind + 'Tags';
    if (!Object.hasOwn(body, key) && !Object.hasOwn(patch, key)) continue;
    if (Object.hasOwn(patch, 'tags') || Object.hasOwn(body, key) && Object.hasOwn(patch, key)) throw invalid();
    groups[kind] = group(Object.hasOwn(body, key) ? body[key] : patch[key], kind, kind === 'product' ? readProfile().products : [], stored);
    delete rest[key];
  }
  if (Object.keys(groups).length) return { patch: rest, tagGroups: groups };
  if (body.patch === undefined) throw invalid();
  // Older mobile clients submit all kinds together. Preserve whole-array replacement and clear.
  if (rest.tags === null) rest.tags = [];
  if (Object.hasOwn(rest, 'tags')) {
    rest.tags = cleanTags(rest.tags);
    for (const kind of ['custom','product']) {
      const matches = rest.tags.filter(tag => tag.kind === kind);
      if (matches.length) {
        const cleaned = group(matches.map(tag => tag.value), kind, kind === 'product' ? readProfile().products : [], stored);
        rest.tags = [...rest.tags.filter(tag => !matches.includes(tag)), ...cleaned];
      }
    }
  }
  return { patch: rest };
}

function customValues(tags) {
  return (tags ?? []).filter(tag => tag.kind === 'custom').map(tag => tag.value);
}

function lastSetAt(crm, row) {
  if (crm.customTagsSetAt) return crm.customTagsSetAt;
  // Before the group timestamp existed, only a recorded change to the custom group dates it.
  for (const entry of crm.audit ?? []) {
    const change = entry.changes?.tags;
    if (change && JSON.stringify(customValues(change[0])) !== JSON.stringify(customValues(change[1]))) return entry.at;
  }
  return row.version === 1 ? row.updated_at : null;
}

export function createTagSuggestionsRoute({ storage, mobileAuth, readProfile, now = Date.now }) {
  return mobileTenantRoute(mobileAuth, (request, { actor }, url) => {
    if (request.method !== 'GET') throw wrongMethod();
    parameters(url.searchParams, []);
    if (!can(actor, 'customers:read') && !can(actor, 'settings:manage')) throw tenantForbidden();
    const time = now(), counts = new Map();
    const rows = storage.read(db => db.prepare(`SELECT c.id,c.version,c.updated_at,
      json_extract(c.body,'$.crmV2') AS crm,json_extract(c.body,'$.feishuPilot') AS feishuPilot
      FROM customers c LEFT JOIN people p ON p.id=c.owner_id
      LEFT JOIN unclaimed_wecom_accounts u ON u.corp_id=json_extract(c.body,'$.wecom.corpId')
        AND u.user_id=json_extract(c.body,'$.wecom.memberId') AND u.owner_key=c.owner_id
      WHERE coalesce(json_extract(c.body,'$.tenantKey'),p.feishu_tenant,u.tenant_key)=?
        AND json_array_length(c.body,'$.crmV2.tags')>0 ORDER BY c.id`).all(actor.tenantId));
    for (const row of rows) {
      if (!isMasterCustomer(row)) continue;
      const crm = JSON.parse(row.crm);
      const at = Date.parse(lastSetAt(crm, row));
      if (!Number.isFinite(at) || at < time - 90 * 86400000 || at > time) continue;
      const seen = new Set();
      for (const value of customValues(crm.tags)) {
        const tag = value.normalize('NFKC').trim(), key = tag.toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const item = counts.get(key) ?? { tag, count: 0 };
        item.count++;
        counts.set(key, item);
      }
    }
    const customHot = [...counts.values()].sort((a,b) => b.count - a.count || a.tag.localeCompare(b.tag,'zh-CN')).slice(0,30);
    return reply(200, { customHot, productTags: readProfile().products.map(product => product.name.normalize('NFKC').trim()) });
  });
}
