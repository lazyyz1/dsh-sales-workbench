import { callViewApi } from './daily-views.mjs';
// 用飞书应用接口读写多维表格，接口形状模仿飞书命令行的 base +field-list / +record-list / +record-upsert。
// 人员日报表建在「客户跟进档案（工作台）」知识库里，是应用建的，应用直接有权限，不需要本机飞书登录。
const typeNames = { 1: 'text', 2: 'number', 3: 'select', 5: 'datetime', 15: 'url' };
import { FeishuApiError } from './feishu-api.mjs';

const parameterError = message => new FeishuApiError(400, message, { definitelyNotSent: true });
const malformed = () => new FeishuApiError(502, '飞书表格返回的记录格式有误');
const recordId = value => typeof value === 'string' && /^rec[A-Za-z0-9_]+$/.test(value);
const plain = value => Array.isArray(value) ? value.map(item => item?.text ?? item?.name ?? item).join('') : value ?? null;

export function createAppBaseCaller({ app, base }) {
  const types = new Map();
  const tablePath = table => '/bitable/v1/apps/' + encodeURIComponent(base()) + '/tables/' + encodeURIComponent(table);
  async function call(path, options) {
    const transport = app();
    if (!transport) throw new Error('飞书应用还没配置好');
    const body = await transport.authorized(path, options);
    if (body?.code) throw new Error('飞书表格接口失败：' + (body.msg || body.code));
    return body?.data;
  }
  async function fieldList(table) {
    const data = await call(tablePath(table) + '/fields?page_size=100');
    const items = data?.items;
    if (!Array.isArray(items) || data.has_more || items.some(field => typeof field?.field_name !== 'string')) throw malformed();
    types.set(table, new Map(items.map(field => [field.field_name, field.type])));
    return { fields: items.map(field => ({ id: field.field_id, name: field.field_name, type: typeNames[field.type] || String(field.type) })) };
  }
  return async function callFeishu(action, args = [], table) {
    const option = name => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
    if (action.startsWith('+view-')) return callViewApi(action, args, base(), table, call);
    if (action === '+field-list') return fieldList(table);
    if (action === '+record-list') {
      const names = args.flatMap((value, index) => value === '--field-id' ? [args[index + 1]] : []);
      const filter = JSON.parse(option('--filter-json') || '{"conditions":[]}');
      const conditions = (filter.conditions || []).map(([field, operator, value]) => {
        if (operator !== '==') throw parameterError('飞书表格不支持这个筛选运算符');
        return { field_name: field, operator: 'is', value: [String(value)] };
      });
      const data = await call(tablePath(table) + '/records/search?page_size=' + Math.min(500, Number(option('--limit')) || 20),
        { method: 'POST', payload: { field_names: names, filter: { conjunction: 'and', conditions } } });
      const items = data?.items ?? (data?.total === 0 && data.has_more === false ? [] : undefined);
      if (!Array.isArray(items) || typeof data.has_more !== 'boolean' ||
          items.some(row => !recordId(row?.record_id) || !row.fields || typeof row.fields !== 'object' || Array.isArray(row.fields))) {
        throw malformed();
      }
      return { fields: names, data: items.map(row => names.map(name => plain(row.fields?.[name]))),
        record_id_list: items.map(row => row.record_id), has_more: Boolean(data.has_more) };
    }
    if (action === '+record-upsert') {
      const id = option('--record-id');
      if (id !== undefined && !recordId(id)) throw parameterError('飞书记录编号有误');
      if (!types.has(table)) await fieldList(table);
      const kinds = types.get(table);
      const fields = {};
      for (const [name, value] of Object.entries(JSON.parse(option('--json') || '{}'))) {
        if (!kinds.has(name)) continue;
        if (value === null || value === undefined) { if (id) fields[name] = null; continue; }
        const cell = kinds.get(name) === 5 && typeof value === 'string' ? Date.parse(value) : value;
        if (kinds.get(name) === 5 && !Number.isFinite(cell)) throw parameterError('日期字段格式有误：' + name);
        fields[name] = cell;
      }
      const data = id
        ? await call(tablePath(table) + '/records/' + encodeURIComponent(id), { method: 'PUT', payload: { fields } })
        : await call(tablePath(table) + '/records', { method: 'POST', payload: { fields } });
      const returned = data?.record?.record_id;
      if (!recordId(returned) || (id && returned !== id)) throw malformed();
      return { record_id: returned };
    }
    throw new Error('不支持的飞书表格操作：' + action);
  };
}
