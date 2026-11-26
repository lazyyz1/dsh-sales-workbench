import { RequestError } from './core/request-error.mjs';

export const followupLinkField = '跟进档案';
export const followupProgressField = '工作台跟进摘要';

const requireTable = (ok, message) => { if (!ok) throw new RequestError(409, message); };
const tablePath = target => '/bitable/v1/apps/' + encodeURIComponent(target.base) + '/tables/' + encodeURIComponent(target.table);
const normalizeType = type => ({ 1: 'text', 15: 'url', Text: 'text', Url: 'url' })[type] || type;
const textCell = value => Array.isArray(value) && value.every(part => typeof part?.text === 'string')
  ? value.map(part => part.text).join('') : value;
const blank = value => value == null || value === '';

export function createFollowupBitable(request) {
  return {
    async preflight(target) {
      const types = new Map();
      const seen = new Set();
      let cursor;
      do {
        const page = await request(tablePath(target) + '/fields', { query: { page_size: 100, ...(cursor && { page_token: cursor }) } });
        requireTable(Array.isArray(page.items), '飞书原表字段预检结果不完整');
        for (const field of page.items) types.set(field.field_name, normalizeType(field.type));
        cursor = page.has_more ? page.page_token : null;
        requireTable(!page.has_more || cursor && !seen.has(cursor), '飞书原表字段分页结果不完整');
        if (cursor) seen.add(cursor);
      } while (cursor);
      const link = types.get(target.linkField);
      requireTable(types.get(target.keyField) === 'text' && ['url', 'text'].includes(link) &&
        types.get(target.progressField) === 'text', '原表缺少匹配键、档案链接或专属跟进摘要字段，或字段类型不符');
      return { link };
    },
    async row(target, customer) {
      const fields = [target.keyField, target.linkField, target.progressField];
      const result = await request(tablePath(target) + '/records/search', { method: 'POST', query: { page_size: 2 },
        payload: { field_names: fields, filter: { conjunction: 'and', conditions: [{ field_name: target.keyField, operator: 'is', value: [customer] }] } } });
      const row = result.items?.[0];
      requireTable(result.has_more === false && result.items?.length === 1 && /^rec[A-Za-z0-9_]+$/.test(row?.record_id || ''),
        '未匹配唯一的飞书原表客户行');
      requireTable(textCell(row.fields?.[target.keyField]) === customer, '原表字段或客户匹配键有变化');
      return { id: row.record_id, fields: row.fields };
    },
    writeRow(target, id, fields) {
      return request(tablePath(target) + '/records/' + encodeURIComponent(id), { method: 'PUT', payload: { fields } });
    },
  };
}

export async function syncFollowupBitable({ api, target, customer, url, progress, previous, expected, active }) {
  const { link } = await api.preflight(target);
  const fields = { [target.linkField]: link === 'url' ? { text: '跟进档案', link: url } : url,
    [target.progressField]: progress };
  const matches = (name, remote, value) => {
    if (blank(remote) && blank(value)) return true;
    if (link === 'url' && name === target.linkField) {
      return Boolean(value && remote && typeof remote === 'object' && remote.link === value.link && remote.text === value.text);
    }
    return textCell(remote) === textCell(value);
  };
  const before = await api.row(target, customer);
  requireTable(before && (!previous?.id || previous.id === before.id) && (!expected?.recordId || expected.recordId === before.id),
    '原表行与既有客户绑定不一致');
  const columns = Object.keys(fields);
  for (const name of columns) {
    const remote = before.fields[name];
    const baseline = previous?.fields?.[name];
    requireTable(matches(name, remote, fields[name]) || matches(name, remote, baseline), '飞书原表托管字段已有人工修改，请先核对');
  }
  if (!columns.every(name => matches(name, before.fields[name], fields[name]))) {
    active();
    await api.writeRow(target, before.id, fields);
  }
  const after = await api.row(target, customer);
  requireTable(after?.id === before.id && columns.every(name => matches(name, after.fields[name], fields[name])),
    '档案链接或进度摘要未能读回确认');
  return { id: before.id, fields };
}
