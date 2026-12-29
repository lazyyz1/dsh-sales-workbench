// 截图后台识别：本人名下识别中、待核对的批次，全应用共用一份。
// 切客户、刷新都从服务端恢复；页面切换不会中断识别。
// 有识别中的批次每 3 秒查一次，否则 30 秒；页面在后台时 60 秒。
// 会话不能查（非企微销售、老板看板）就停下，等下次上传再试。
export function createShotJobs({ schedule = setTimeout, cancel = clearTimeout, isHidden = () => document.hidden } = {}) {
  let request = null, items = [], timer = 0, inflight = null, blocked = false, started = false, want = '';
  let generation = 0, changed = false;
  const listeners = new Set();
  const originals = new Map();

  function clearTimer() {
    if (timer) cancel(timer);
    timer = 0;
  }
  function plan() {
    clearTimer();
    if (!started || !request || !listeners.size || blocked) return;
    const delay = isHidden() ? 60000 : items.some(item => item.status === 'recognizing') ? 3000 : 30000;
    timer = schedule(() => void refresh(), delay);
  }
  function publish(next) {
    items = next;
    const live = new Set(items.map(item => item.pendingBatchId));
    for (const id of originals.keys()) if (!live.has(id)) originals.delete(id);
    for (const listener of [...listeners]) listener(items);
  }
  function refresh() {
    clearTimer();
    if (!request) return Promise.resolve(items);
    if (inflight) return inflight;
    const epoch = generation;
    changed = false;
    inflight = request('/screenshot-jobs', { timeoutMs: 15000 }).then(data => {
      if (epoch !== generation || changed) return;
      blocked = false;
      publish(Array.isArray(data?.items) ? data.items : []);
    }, error => { if (epoch === generation && !changed && [401, 403].includes(error?.status)) blocked = true; })
      .finally(() => {
        if (epoch !== generation) return;
        inflight = null;
        if (changed) return refresh();
        plan();
      });
    return inflight;
  }

  return {
    // 主程序登录后绑定请求函数；换账号或退出时传 null 清空。
    bind(next) {
      if (next === request) return;
      generation++;
      request = next || null;
      blocked = false; started = false; want = ''; inflight = null;
      clearTimer();
      originals.clear();
      publish([]);
    },
    items: () => items,
    // 删除客资后立即撤下该户托盘项，忽略删除前已发出的查询结果。
    forgetCustomer(id) {
      if (inflight) changed = true;
      const removed = items.filter(item => item.customerId === id);
      if (!removed.length) return;
      for (const item of removed) {
        originals.delete(item.pendingBatchId);
        if (item.pendingBatchId === want) want = '';
      }
      items = items.filter(item => item.customerId !== id);
      for (const listener of [...listeners]) listener(items);
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(items);
      return () => { listeners.delete(listener); if (!listeners.size) clearTimer(); else plan(); };
    },
    // 有界面要显示识别状态、或刚提交了后台识别时才开始轮询。
    start() { if (!started) { started = true; void refresh(); } else if (!timer && !inflight) plan(); },
    // 上传、保存、放弃后立即刷新；被会话拦下过的也重新试一次。
    kick() { started = true; blocked = false; changed = Boolean(inflight); return refresh(); },
    // 页面回到前台时补一次，避免按后台节奏等 60 秒。
    wake() { if (started && listeners.size && !blocked) void refresh(); },
    originals,
    // 从任务入口点进来的批次：打开该客户后直接弹出核对。
    want(id) { if (id !== undefined) want = id; return want; },
  };
}

export const shotJobs = createShotJobs();

export const shotPhaseText = { queued: '排队中', running: '识别中', retrying: '识别出错，稍后自动重试' };

// 识别中的批次说明：排队中、已识别 3/7 段、出错重试。progress 按实际识别的段数计，没切的图算 1 段。
export function shotProgressText(item) {
  const total = item?.progress?.total || 0, done = Math.min(total, item?.progress?.completed || 0);
  if (item?.phase === 'retrying') return shotPhaseText.retrying + (total > 1 ? '（已识别 ' + done + '/' + total + ' 段）' : '');
  if (item?.phase === 'running' && total > 1) return '已识别 ' + done + '/' + total + ' 段';
  return Object.hasOwn(shotPhaseText, item?.phase) ? shotPhaseText[item.phase] : '识别中';
}
