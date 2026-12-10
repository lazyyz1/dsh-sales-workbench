const shared = new Set(['全部日报', '今天', '按销售']);
// 不再统计的旧列：保留数据，只在视图里隐藏（含首响下线留下的 3 列）。
export const retired = ['跟进客户', '约了时间', '完成诊断', '今天该跟', '过期没跟', '手上SA级客户', '已回复新客户', '平均几分钟回复', '超时没回'];

// Both Feishu transports use the same v1 view shape. Persisted sorting uses Base v3.
export async function callViewApi(action, args, base, table, request) {
  const path = '/bitable/v1/apps/' + encodeURIComponent(base) + '/tables/' + encodeURIComponent(table) + '/views';
  if (action === '+view-list') {
    const items = [], seen = new Set();
    let token;
    do {
      const data = await request(path + '?' + new URLSearchParams({ page_size: 100, ...(token && { page_token: token }) }));
      if (!Array.isArray(data.items)) throw new Error('无法读取日报视图列表');
      items.push(...data.items);
      token = data.has_more && data.page_token;
      if (data.has_more && (!token || seen.has(token))) throw new Error('日报视图分页异常');
      seen.add(token);
    } while (token);
    return items;
  }
  if (action === '+view-create') return (await request(path, { method: 'POST', payload: args[0] })).view;
  const [id, payload] = args;
  if (!/^vew[A-Za-z0-9_]+$/.test(id)) throw new Error('无效的日报视图编号');
  if (action === '+view-get') return (await request(path + '/' + id)).view;
  if (action === '+view-update') return (await request(path + '/' + id, { method: 'PATCH', payload })).view;
  if (action === '+view-get-sort' || action === '+view-set-sort') {
    const sortPath = path.replace('/bitable/v1/apps/', '/base/v3/bases/') + '/' + id + '/sort';
    return request(sortPath, action === '+view-get-sort' ? undefined : { method: 'PUT', payload });
  }
  throw new Error('未知的日报视图操作');
}

export function createDailyViews({ table, callFeishu, fieldMapping = {}, logger = console, now = Date.now,
  former = () => false, registry = new Map() }) {
  let recent, inflight, sortDenied = false;
  const nameOf = name => fieldMapping[name] || name;
  async function reconcile(roster) {
    const call = (action, ...args) => callFeishu(action, args, table);
    const { fields } = await call('+field-list');
    const ids = new Map(fields.map(f => [f.name, f.id ?? f.field_id]));
    const sales = ids.get(nameOf('销售'));
    if (!sales || !ids.get(nameOf('日期'))) throw new Error('日报视图缺少销售或日期字段 ID');
    const views = await call('+view-list');
    const retiredIds = retired.map(key => ids.get(nameOf(key))).filter(Boolean);
    for (const view of views.filter(v => retiredIds.length && shared.has(v.view_name) && v.view_type === 'grid')) {
      try {
        const detail = await call('+view-get', view.view_id);
        const old = detail.property?.hidden_fields || [];
        if (retiredIds.some(id => !old.includes(id))) await call('+view-update', view.view_id,
          { property: { hidden_fields: [...new Set([...old, ...retiredIds])] } });
      } catch (error) { logger.warn?.('[sales-inbox] 日报旧列隐藏失败', view.view_name, error.message); }
    }
    const people = new Map(roster.filter(p => p.id !== 'manager' && p.name && p.status !== 'placeholder').map(p => [p.id, p]));
    for (const [id, saved] of registry.entries()) {
      if (!people.has(id) && former(id)) people.set(id, { id, name: saved.name, status: 'disabled' });
    }
    const names = Map.groupBy([...people.values()], p => p.name);
    for (const person of people.values()) {
      try {
        if (shared.has(person.name) || names.get(person.name).length > 1) throw new Error('视图重名，请核对销售姓名');
        const gone = ['disabled', 'dismissed'].includes(person.status);
        const name = person.name + (gone ? '（已离职）' : '');
        const saved = registry.get(person.id);
        let view = views.find(v => v.view_id === saved?.id) || views.find(v => v.view_name === name) ||
          views.find(v => v.view_name === person.name + (gone ? '' : '（已离职）'));
        if (!view && gone) continue;
        if (!view) view = await call('+view-create', { view_name: name, view_type: 'grid' });
        if (view.view_type !== 'grid' || shared.has(view.view_name)) throw new Error('同名视图类型不匹配');
        const id = view.view_id;
        if (saved?.name !== person.name || saved.id !== id) registry.set(person.id, { id, name: person.name });
        if (gone) {
          if (view.view_name !== name) await call('+view-update', id, { view_name: name });
          continue;
        }
        const detail = await call('+view-get', id);
        const hidden = detail.property?.hidden_fields || [];
        const hide = [...new Set([...hidden, ...retiredIds])];
        const filter = { conjunction: 'and', conditions: [{ field_id: sales, operator: 'is', value: JSON.stringify([person.name]) }] };
        const current = detail.property?.filter_info;
        if (name !== view.view_name || hide.length !== hidden.length || current?.conjunction !== 'and' ||
            current.conditions?.length !== 1 || Object.entries(filter.conditions[0]).some(([k,v]) => current.conditions[0][k] !== v)) {
          await call('+view-update', id, { view_name: name, property: { filter_info: filter, hidden_fields: hide } });
        }
        // 排序走飞书 Base v3 接口，应用缺该权限时只提醒一次，视图本身照常可用（可在飞书里手动设日期倒序）。
        if (!sortDenied) try {
          const order = await call('+view-get-sort', id);
          const rules = order?.sort_config ?? order;
          if (!Array.isArray(rules) || rules.length !== 1 || !rules[0].desc ||
              ![nameOf('日期'), ids.get(nameOf('日期'))].includes(rules[0].field)) {
            await call('+view-set-sort', id, { sort_config: [{ field: nameOf('日期'), desc: true }] });
          }
        } catch (error) {
          if (!/99991672|权限/.test(error.message)) throw error;
          sortDenied = true;
          logger.warn?.('[sales-inbox] 飞书应用没有视图排序权限，个人视图请在飞书里手动设为日期倒序');
        }
      } catch (error) { logger.warn?.('[sales-inbox] 日报个人视图待核对', person.id, error.message); recent = null; }
    }
  }
  return async roster => {
    if (inflight) await inflight;
    const key = JSON.stringify(roster.map(p => [p.id, p.name, p.status]));
    if (recent?.key === key && recent.until > now()) return;
    recent = { key, until: now() + 60000 };
    inflight = reconcile(roster).catch(error => {
      logger.warn?.('[sales-inbox] 日报视图维护失败', error.message);
    }).finally(() => { inflight = null; });
    await inflight;
  };
}
