// Bundled into both sales clients. Only items returned by the current session are actionable.
export function salesDirectiveParam(params) {
  const values = params.getAll('directive');
  return values.length === 1 && /^DIR-[0-9a-f]{24}$/.test(values[0]) ? values[0] : '';
}

export function pendingDirective(item) {
  return item.status === 'dispatched' || item.status === 'accepted';
}

export function salesDirectiveItem(item) {
  const pending = pendingDirective(item);
  const internal = item.actionType === 'internal_check' || item.restrictionSnapshot?.fullDnd === true;
  const link = item.actionLinks?.customer;
  const ref = link?.ref;
  // Never follow a server-supplied URL. Navigate by the verified customer reference.
  const customer = pending && !internal && item.actionType === 'customer_followup' &&
    link?.target === 'sales.customer' && ref === item.contextId && typeof ref === 'string' &&
    /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(ref) && !ref.includes('..') ? ref : null;
  const warning = internal ? '仅限内部核查 · 禁止对外联系' :
    item.restrictionSnapshot?.blockedChannels?.includes('phone') ? '禁止电话联系' : '';
  const state = { dispatched:'待接收', accepted:'处理中', completed:'已完成', cancelled:'已取消' }[item.status];
  const due = item.dueAt ? '截止 ' + new Date(item.dueAt).toLocaleString('zh-CN') : '无截止时间';
  return { ...item, pending, customer, warning, state, meta:(item.issuerName || '上级') + ' 交办 · ' + due };
}

export function validDirectiveReceipt(value) {
  const size = [...value.trim()].length;
  return size >= 5 && size <= 500;
}

export function salesDirectiveInbox({ request, signal, publish, target = '' }) {
  let items = [], busy = false, finished = false, focus = target, loaded = false;
  const drafts = new Map();
  const snapshot = (error = '') => {
    const visible = items.filter(item => item.pending !== finished);
    const selected = visible.find(item => item.id === focus);
    publish({ loaded, busy, finished, error, focus, count:items.filter(item => item.pending).length,
      visible:selected ? [selected, ...visible.filter(item => item !== selected)] : visible });
  };
  function clear() {
    drafts.clear();
    items = [];
    loaded = false;
    focus = '';
  }
  signal.addEventListener('abort', clear, { once:true });
  function select(done) {
    finished = done;
    focus = '';
    snapshot();
  }
  async function run(id, action) {
    if (busy || signal.aborted) return;
    const item = items.find(row => row.id === id);
    const complete = action === 'complete';
    const receiptText = drafts.get(id)?.trim() || '';
    if (action && (!item?.pending || (!complete && (action !== 'accept' || item.status !== 'dispatched')))) return;
    if (complete && !validDirectiveReceipt(receiptText)) return snapshot('请填写 5–500 字的办理回执。');
    busy = true;
    snapshot();
    let error = '';
    try {
      if (action) {
        const json = { expectedVersion:item.version, idempotencyKey:crypto.randomUUID(), ...(complete && { receiptText }) };
        await request('/directives/' + id + '/' + action, { method:'POST', json, signal });
        if (signal.aborted) return;
        if (complete) drafts.delete(id);
        focus = id;
      }
      const result = await request('/directives', { signal });
      if (signal.aborted) return;
      items = result.items.filter(row => /^DIR-[0-9a-f]{24}$/.test(row.id) &&
        ['dispatched','accepted','completed','cancelled'].includes(row.status)).map(salesDirectiveItem);
      loaded = true;
      for (const key of drafts.keys()) if (!items.some(row => row.id === key && row.pending)) drafts.delete(key);
      const selected = items.find(row => row.id === focus);
      if (selected) finished = !selected.pending;
      else if (focus) error = '该交办已失效或当前账号无权查看。';
    } catch (err) {
      if (signal.aborted) return;
      if ([401,403,404].includes(err.status)) clear();
      else {
        // A failed refresh must not leave stale customer links or write controls enabled.
        items = [];
        error = err.status && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '交办状态未确认，请刷新列表。';
      }
    } finally {
      busy = false;
      if (!signal.aborted) snapshot(error);
    }
  }
  return { drafts, select, refresh:() => run(), act:run };
}
