import { dossierTableFields, customerMasterFields } from '../customer-master.mjs';
import { dailyFirstResponseFields, dailyUploadFields } from '../daily-upload.mjs';
import { dialogueDossierFields } from '../customer-dossier-extraction.mjs';

const typeCodes = { text: 1, number: 2, select: 3, datetime: 5 };
const responseFields = [
  { name: '同步键', type: 'text' }, { name: '联调记录', type: 'text' }, { name: '接待员工', type: 'text' },
  { name: '添加方式', type: 'text' }, { name: '添加时间', type: 'datetime' },
  { name: '首联状态', type: 'select', options: [{ name: '待首联' }, { name: '已首联' }] },
  { name: '首联时间', type: 'datetime' }, { name: '下次跟进时间', type: 'datetime' },
];
const token = value => /^[A-Za-z0-9_-]{1,128}$/.test(value || '');
const fieldsByName = fields => [...new Map(fields.map(field => [field.name, field])).values()];
const fieldBody = ({ name, type, options }) => ({ field_name: name, type: typeCodes[type], ...(options && { property: { options } }) });
const columns = Object.entries({ ...dailyUploadFields, ...dailyFirstResponseFields }).map(([name, type]) => ({ name, type }));

export async function reconcileSetupTables({ api, config, provision, signal }) {
  const request = async (path, payload) => {
    signal.throwIfAborted();
    const result = await api.authorized(path, payload === undefined ? {} : { method: 'POST', payload });
    signal.throwIfAborted();
    return result.data || {};
  };
  async function pages(path) {
    const rows = [];
    const seen = new Set();
    let next;
    do {
      const query = new URLSearchParams({ page_size: 100, ...(next && { page_token: next }) });
      const data = await request(path + '?' + query);
      if (!Array.isArray(data.items) && data.total !== 0) throw new Error('飞书返回的表格结构无法读取');
      rows.push(...(data.items || []));
      next = data.has_more ? data.page_token : null;
      if (data.has_more && (!next || seen.has(next))) throw new Error('飞书表格分页异常');
      seen.add(next);
    } while (next);
    return rows;
  }
  const save = patch => {
    signal.throwIfAborted();
    config.setMany({ feishu: { ...config.stored('feishu'), ...patch } });
  };
  let feishu = config.get('feishu') || {};
  let base = feishu.base;
  if (!base && provision) {
    const result = await request('/bitable/v1/apps', { name: '销售工作台', time_zone: 'Asia/Singapore' });
    base = result.app?.app_token;
    if (!token(base)) throw new Error('飞书未返回新建多维表格的标识');
    save({ base });
  }
  if (!token(base)) return ['请先自动创建多维表格', '请先自动创建人员日报表', '请先自动创建客户主表'];
  const path = '/bitable/v1/apps/' + encodeURIComponent(base) + '/tables';
  const originalTable = config.get('dossier')?.table;
  const master = feishu.masterTable || feishu.wecomTable || originalTable;
  const original = Boolean(master && originalTable === master);
  const masterFields = original ? fieldsByName([...dossierTableFields, ...responseFields,
    ...Object.entries(dialogueDossierFields).filter(([id]) => config.get('dossier')?.dialogueColumns?.includes(id))
      .map(([, name]) => ({ name, type: 'text' })),
    ...(config.get('dossier')?.autoGrade ? [{ name: '评级依据', type: 'text' }] : []),
  ]) : customerMasterFields;
  const tables = provision && (!master || !feishu.dailyTable) ? await pages(path) : [];
  async function table(id, name, fields, patch) {
    if (!id && provision) {
      const existing = tables.filter(row => row.name === name);
      if (existing.length > 1) throw new Error('存在重名的飞书数据表，请先核对');
      const result = existing.length ? existing[0] : await request(path, {
        table: { name, default_view_name: '全部', fields: fields.map(fieldBody) },
      });
      id = result.table_id;
      if (!token(id)) throw new Error('飞书未返回有效的数据表标识');
      save(patch(id));
    }
    return token(id) ? path + '/' + encodeURIComponent(id) + '/fields' : null;
  }
  async function check(fieldsPath, fields, stored) {
    if (!fieldsPath) return '还没有连接数据表';
    const byName = new Map(stored.map(field => [field.field_name, field.type]));
    const wrong = [];
    const missing = [];
    for (const field of fields) {
      if (!byName.has(field.name)) missing.push(field);
      else if (byName.get(field.name) !== typeCodes[field.type]) wrong.push(field.name);
    }
    if (provision) for (const field of missing) await request(fieldsPath, fieldBody(field));
    return [wrong.length ? '字段类型需调整：' + wrong.join('、') : '',
      !provision && missing.length ? '缺少字段：' + missing.map(field => field.name).join('、') : ''].filter(Boolean).join('。');
  }
  const masterPath = await table(master, '客户主表', fieldsByName([...masterFields, ...responseFields]), id => ({ masterTable: id, wecomTable: id }));
  if (provision && master && (!feishu.masterTable || !feishu.wecomTable)) {
    save({ ...(!feishu.masterTable && { masterTable: master }), ...(!feishu.wecomTable && { wecomTable: master }) });
  }
  const dailyPath = await table(feishu.dailyTable, '人员日报', columns, id => ({ dailyTable: id }));
  feishu = config.get('feishu') || {};
  const responsePath = feishu.wecomTable && feishu.wecomTable !== master
    && masterPath !== path + '/' + encodeURIComponent(feishu.wecomTable) + '/fields'
    ? path + '/' + encodeURIComponent(feishu.wecomTable) + '/fields' : masterPath;
  const [masterStored, dailyStored, responseStored] = await Promise.all([
    masterPath ? pages(masterPath) : [], dailyPath ? pages(dailyPath) : [],
    responsePath && responsePath !== masterPath ? pages(responsePath) : [],
  ]);
  const dailyIssue = await check(dailyPath, columns, dailyStored);
  if (provision && dailyPath && !dailyIssue) save({ dailyFirstResponse: true, dailyFirstResponseTable: feishu.dailyTable });
  return [
    await check(masterPath, masterFields.filter(field => !responseFields.some(other => other.name === field.name)), masterStored),
    dailyIssue,
    await check(responsePath, responseFields, responsePath === masterPath ? masterStored : responseStored),
  ];
}
