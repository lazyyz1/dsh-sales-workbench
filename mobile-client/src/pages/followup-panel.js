import { followupActions, followupBuckets, followupDisplayReason, followupDisplayTitle, followupKinds, followupPageMerge, followupMutation, followupReadScope, followupTime, watchFollowups } from '../followups.js';
import { actionButton, choiceSelect, element, iconSvg, toast } from '../ui.js';
import { chatPlanOrder } from './chat-workspace.js';
import { addBusinessDays, businessTimestamp, shanghaiDay } from '../customer-logic.js';

const followupActionText = {
  create: '新建计划', accept: '采纳', adjust: '改后采纳', ignore: '忽略', edit: '改期或编辑',
  miss: '未接通', partial: '已接通未谈完', talked: '完成回电', checked: '完成核实', sent: '确认已发',
  retry: '重排时间', pause: '暂停', resume: '恢复', cancel: '取消计划',
};
const followupStopReason = {
  stop: '客户已设勿扰', wait: '等待客户主动联系', text: '仅可文字联系', closed: '客户已结案',
};

function followupEditor(task, intent, data, save, back) {
  const today = shanghaiDay(Date.parse(data.serverNow));
  const retry = intent === 'retry';
  const form = element('form', undefined, 'fu-editor');
  const title = element('input');
  Object.assign(title, { required: true, value: retry ? '核对后续安排 · ' + task.title.slice(0, 95) : task?.title || '', maxLength: 120, placeholder: '例如，核对试点班次和师资' });
  const kinds = { ...followupKinds };
  if (data.restriction === 'text') delete kinds.call;
  const kind = choiceSelect(kinds, retry ? 'check' : task?.kind || Object.keys(kinds)[0]);
  const day = element('input');
  Object.assign(day, { type: 'date', min: today, required: true, value: retry ? addBusinessDays(today, 1) : task?.day && task.day >= today ? task.day : today });
  const start = element('input'), end = element('input');
  Object.assign(start, { type: 'time', value: retry ? '' : task?.start || '' });
  Object.assign(end, { type: 'time', value: retry ? '' : task?.end || '' });
  const options = { 0: '到点', 10: '提前 10 分钟', 5: '提前 5 分钟', 15: '提前 15 分钟', 20: '提前 20 分钟', 30: '提前 30 分钟', 60: '提前 1 小时' };
  if (task?.leadMinutes != null && !options[task.leadMinutes]) options[task.leadMinutes] = '提前 ' + task.leadMinutes + ' 分钟';
  const lead = choiceSelect(options, String(task?.start && !retry ? task.leadMinutes ?? '' : 10), '不提醒');
  function updateTime() {
    start.disabled = !day.value;
    lead.disabled = end.disabled = !day.value || !start.value;
    end.min = start.value;
  }
  day.addEventListener('input', updateTime);
  start.addEventListener('input', updateTime);
  updateTime();
  const reason = element('input');
  Object.assign(reason, { maxLength: 240, placeholder: task?.origin === 'evidence' && !retry ? '改约请填写依据' : '选填' });
  function label(text, field) {
    const box = element('label', text);
    box.append(field);
    return box;
  }
  const fields = element('div', undefined, 'fu-grid');
  fields.append(label('类型', kind), label('日期', day), label('开始（选填）', start), label('结束（选填）', end));
  const submit = element('button', intent === 'adjust' ? '保存并采纳' : '保存计划', 'action primary');
  submit.type = 'submit';
  const actions = element('div', undefined, 'inline-actions');
  actions.append(submit, actionButton('返回', back));
  form.append(element('strong', followupActionText[intent] + ' · 北京时间'));
  if (task) form.append(element('small', '原安排 · ' + followupTime(task, data.serverNow) + ' ' + task.title, 'fu-note'));
  form.append(label('下一步', title), fields,
    label('站内提醒', lead), element('small', '页面打开时提醒，未定时不提醒。', 'fu-note'), label('说明', reason), actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (submit.disabled) return;
    if (!title.value.trim()) return toast('请填写下一步');
    if (!retry && task?.origin === 'evidence' && !reason.value.trim() &&
      (task.day !== day.value || (task.start || '') !== start.value || (task.end || '') !== end.value)) {
      reason.focus();
      return toast('请补充改约依据');
    }
    if (!end.disabled && end.value && end.value <= start.value) return toast('结束时间要晚于开始时间');
    void save({
      kind: kind.value, title: title.value.trim(), day: day.value || null,
      start: start.disabled ? null : start.value || null, end: end.disabled ? null : end.value || null,
      leadMinutes: lead.disabled || !lead.value ? null : Number(lead.value), ...(reason.value.trim() && { reason: reason.value.trim() }),
    });
  });
  return form;
}

// 复用单个计划节点，画像、截图等局部请求完成时不清空尚未提交的计划。
export function customerFollowups({ request, id, signal, focusId, onAccessLost, onRestriction, onSnapshot, onChanged, onSource, drawer = false }) {
  const root = element('section', undefined, 'fu-panel');
  root.hidden = true;
  root.setAttribute('aria-label', '跟进计划');
  const path = '/customers/' + encodeURIComponent(id) + '/followups';
  const reads = followupReadScope(request, signal, onAccessLost);
  const content = element('div');
  const status = element('div', undefined, 'fu-status');
  status.setAttribute('role', 'status');
  root.append(content, status);
  let data, editing = false, writing = false, unavailable = false, expanded = false;
  let readOnly = true, restricted = false, lastVersion, pending, lastId = focusId, mounted = false;
  let stale = false;
  function permitted(task) {
    return followupActions(task, { ...data, restriction: restricted || data.restriction }, readOnly);
  }
  function hide() {
    data = null;
    editing = false;
    content.replaceChildren();
    root.hidden = true;
    unavailable = true;
  }
  function forCustomer(result) {
    const items = result.items.filter(item => item.customerId === id);
    return { ...result, items: followupPageMerge([], items) };
  }
  function paint(result) {
    if (!result || typeof result.canEdit !== 'boolean') return hide();
    data = forCustomer(result);
    onRestriction?.(result.restriction);
    onSnapshot?.(data);
    root.hidden = false;
    scheduleRefresh(result);
    status.replaceChildren();
    render();
  }
  async function refresh() {
    if (signal.aborted || unavailable || writing || stale) return;
    try {
      const result = await reads.read(path);
      if (result === undefined || writing || signal.aborted) return;
      if (data?.canEdit && !result?.canEdit) {
        onAccessLost?.();
        if (signal.aborted) return;
      }
      if (!result) return hide();
      if (editing) {
        const same = !editing.task || result.items.some(item => item.customerId === id && item.id === editing.task.id &&
          item.version === editing.task.version && item.state === editing.task.state && item.holdCode === editing.task.holdCode && !item.readOnly);
        if (!result.canEdit || result.restriction !== data.restriction || !same) {
          data = forCustomer(result);
          freezeEditor();
        } else scheduleRefresh(result);
      } else paint(result);
    } catch (error) {
      if (!signal.aborted && !editing && !writing) {
        root.hidden = false;
        status.replaceChildren(element('span', '计划未更新'), actionButton('重试', refresh));
      }
    }
  }
  function freezeEditor() {
    stale = true;
    const submit = content.querySelector('button[type=submit]');
    if (submit) submit.disabled = true;
    status.textContent = '计划或权限已变化，已保留输入。请返回核对最新安排。';
  }
  async function write(task, intent, fields = {}) {
    if (writing || stale || signal.aborted || !permitted(task).includes(intent)) return;
    if (intent === 'resume' && ['source', 'change'].includes(task.holdCode) &&
      !window.confirm('原安排的依据已变更。已核对最新情况，确认恢复这项计划？')) return;
    if (intent === 'cancel' && !window.confirm('取消「' + task.title + '」？')) return;
    writing = true;
    reads.cancel();
    content.inert = true;
    status.textContent = '正在保存…';
    try {
      const key = JSON.stringify([task?.id, task?.version, intent, fields]);
      if (pending?.key !== key) pending = { key, body: followupMutation(task, intent, fields, crypto.randomUUID()) };
      const saved = await request(path, { method: 'POST', json: pending.body, signal });
      if (signal.aborted) return;
      pending = null;
      editing = false;
      lastId = ['create', 'miss', 'partial', 'edit', 'retry', 'adjust', 'accept', 'resume', 'pause'].includes(intent)
        ? saved?.changedId || task?.id : null;
      if (!Array.isArray(saved?.items)) {
        status.textContent = '请刷新核对保存结果';
        return;
      }
      paint(saved);
      onChanged?.();
      toast(saved.replayed ? '已读取原操作结果，未重复提交' :
        ['miss', 'partial'].includes(intent) ? '已记录，请重排跟进时间' : '跟进计划已更新');
    } catch (error) {
      if (signal.aborted) return;
      if ([401, 403, 404, 405, 501].includes(error.status)) {
        hide();
        if ([401, 403, 404].includes(error.status)) onAccessLost?.();
        toast('当前计划已不可操作，请刷新客户');
      } else if (error.status === 409) {
        pending = null;
        if (editing) return freezeEditor();
        editing = false;
        content.replaceChildren();
        toast('计划有变更，请核对后重试');
        writing = false;
        await refresh();
      } else {
        status.textContent = error.message || '保存未确认，请用原内容重试';
      }
    } finally {
      writing = false;
      content.inert = false;
    }
  }
  function act(task, intent) {
    if (writing) return;
    if (!['create', 'edit', 'retry', 'adjust'].includes(intent)) return void write(task, intent);
    editing = { task };
    reads.cancel();
    status.replaceChildren();
    const editor = followupEditor(task, intent, data, fields => write(task, intent, fields), () => {
      editing = false;
      stale = false;
      status.replaceChildren();
      render();
      void refresh();
    });
    content.replaceChildren(editor);
    editor.querySelector('input')?.focus();
  }
  function render() {
    const visible = data.items.filter(item => !['cancel', 'done'].includes(item.state) || item.id === lastId);
    const items = drawer ? chatPlanOrder(visible) : visible;
    const selected = items.find(item => item.id === lastId);
    if (selected) items.unshift(...items.splice(items.indexOf(selected), 1));
    const head = element('div', undefined, 'fu-head');
    head.append(element('strong', '跟进计划' + (items.length ? ' · ' + items.length : '')));
    if (drawer) {
      const actionable = data.items.filter(task => ['done','open','retry'].includes(task.state) &&
        (!task.day || task.day === shanghaiDay(Date.parse(data.serverNow))));
      if (actionable.length) {
        const booked = actionable.filter(task => task.state === 'done').length;
        const meter = element('span', undefined, 'chat-meter');
        for (let i = 0; i < Math.min(actionable.length, 6); i++) meter.append(element('i', undefined, i < booked ? 'filled' : ''));
        head.append(meter, element('small', booked + ' / ' + actionable.length));
      }
    }
    if (permitted(null).includes('create')) head.append(actionButton('＋ 新建', () => act(null, 'create')));
    content.replaceChildren(head);
    const flags = [
      (readOnly || !data.canEdit) && '只读',
      followupStopReason[restricted || data.restriction],
    ].filter(Boolean);
    if (flags.length) content.append(element('small', flags.join(' · '), 'fu-note'));
    if (data.restrictionSource?.quote) content.append(element('small', '“' + data.restrictionSource.quote + '”', 'fu-note'));
    for (const task of expanded || drawer ? items : items.slice(0, 1)) {
      const row = element('article', undefined, 'fu-task');
      if (drawer) {
        row.dataset.kind = task.kind;
        row.append(iconSvg(task.kind, 14));
      }
      const timing = element('div', undefined, 'fu-time');
      const label = task.bucket === 'done' ? '已完成' : task.bucket === 'cancel' ? '已取消' : followupBuckets[task.bucket] || '';
      if (drawer && ['soon', 'later', 'free'].includes(task.bucket)) timing.append(iconSvg('clock', 12));
      else timing.append(element('span', label, task.bucket === 'late' ? 'fu-late' : 'fu-emphasis'));
      timing.append(element('span', followupTime(task, data.serverNow)));
      const name = element('strong', drawer ? task.title || followupKinds[task.kind] : followupDisplayTitle(task));
      if (drawer && onSource && (task.sourceId || task.quote)) {
        const source = actionButton('原话', () => onSource(task));
        source.classList.add('chat-source');
        source.prepend(iconSvg('quote', 13));
        row.append(source);
      }
      if (drawer) row.append(name, timing);
      else row.append(timing, name);
      if (task.originalSchedule?.day && (task.originalSchedule.day !== task.day ||
          task.originalSchedule.start !== task.start || task.originalSchedule.end !== task.end)) {
        row.append(element('small', '原约定 · ' + followupTime(task.originalSchedule, data.serverNow), 'fu-note'));
      }
      if (task.lastAttemptAt) row.append(element('small', '已拨 ' + task.attemptCount + ' 次 · 最近 ' + businessTimestamp(task.lastAttemptAt), 'fu-note'));
      if (task.blockedReason) row.append(element('small', task.blockedReason, 'fu-note'));
      if (task.state === 'review' && task.overlapCount > 0) row.append(element('small', '同一时段已安排 ' + task.overlapCount + ' 件，请先核对', 'fu-late'));
      if (task.conflictCount > 1 && task.state === 'open') row.append(element('small', '同一时段有 ' + task.conflictCount + ' 项，请核对时间', 'fu-late'));
      if (task.state === 'retry') row.append(element('small', (task.result === 'miss' ? '未接通' : '未谈完') + '，请另排下一步', 'fu-note'));
      if (task.origin === 'legacy') row.append(element('small', '原跟进日，请从客户操作中维护', 'fu-note'));
      const reason = followupDisplayReason(task);
      if (reason && !['客户原话，待确认', '我方安排，待确认'].includes(reason)) row.append(element('small', reason, 'fu-note'));
      if (!readOnly && data.canEdit && task.state === 'open' && task.bucket !== 'late' && task.remindAt && !task.holdCode) {
        const reached = Date.parse(task.remindAt) <= Date.parse(data.serverNow);
        if (drawer) timing.append(element('span', reached ? '到点提醒' : task.leadMinutes ? '提前 ' + task.leadMinutes + ' 分钟' : '到点提醒', reached ? 'fu-late' : ''));
        else row.append(element('small', (reached ? '已到提醒时间 · ' : '站内提醒 · ') + businessTimestamp(task.remindAt),
          reached ? 'fu-late' : 'fu-note'));
      }
      if (task.quote || task.sourceAt || ['rule', 'evidence'].includes(task.origin)) {
        const proof = element('details');
        const origin = { evidence: '客户证据', rule: '规则建议', manual: '手工安排', legacy: '原跟进计划' };
        proof.append(element('summary', origin[task.origin] || '依据'));
        proof.open = task.state === 'review';
        if (task.quote) proof.append(element('p', task.quote));
        if (task.sourceAt) proof.append(element('small', businessTimestamp(task.sourceAt)));
        row.append(proof);
      }
      const actions = element('div', undefined, 'fu-actions');
      const menu = element('details', undefined, 'fu-extra');
      menu.append(element('summary', '更多'));
      const callResults = drawer && task.kind === 'call' && permitted(task).includes('miss') ? element('div', undefined, 'fu-actions') : null;
      if (callResults) {
        callResults.hidden = true;
        const toggle = actionButton('记录结果', () => {
          callResults.hidden = !callResults.hidden;
          toggle.setAttribute('aria-expanded', String(!callResults.hidden));
        });
        actions.append(toggle);
      }
      for (const intent of permitted(task)) {
        if (intent === 'accept' && task.day && task.day < shanghaiDay(Date.parse(data.serverNow))) continue;
        const label = intent === 'sent' && task.kind === 'message' ? '已发消息' :
          drawer && intent === 'edit' ? '改期' :
          intent === 'resume' && ['change', 'source'].includes(task.holdCode) ? '核对并恢复' :
          intent === 'accept' && task.change === 'cancel' ? '已核对取消请求' : followupActionText[intent];
        const btn = actionButton(label, () => act(task, intent));
        if (['accept', 'retry', 'talked', 'sent', 'checked'].includes(intent)) btn.classList.add('primary');
        if (callResults && ['miss', 'partial', 'talked'].includes(intent)) callResults.append(btn);
        else if (['cancel', 'pause'].includes(intent)) menu.append(btn);
        else actions.append(btn);
      }
      if (menu.childElementCount > 1) actions.append(menu);
      if (actions.childElementCount) row.append(actions);
      if (callResults) row.append(callResults);
      content.append(row);
    }
    if (!drawer && items.length > 1) content.append(actionButton(expanded ? '收起' : '另有 ' + (items.length - 1) + ' 项', () => {
      expanded = !expanded;
      render();
    }));
  }
  const scheduleRefresh = watchFollowups(signal, refresh);
  function mount(detail) {
    const card = detail.customer;
    const nextReadOnly = Boolean(detail.readOnly || detail.canEdit === false || card.readOnly || card.canEdit === false);
    const nextRestricted = card.contactRestricted ? 'stop' : card.terminalType ? 'closed' : false;
    if (readOnly !== nextReadOnly || restricted !== nextRestricted) {
      readOnly = nextReadOnly;
      restricted = nextRestricted;
      editing = false;
      stale = false;
      if (data) render();
    }
    if (!mounted || lastVersion !== detail.version) {
      mounted = true;
      lastVersion = detail.version;
      void refresh();
    }
    return root;
  }
  function perform(task, intent) {
    if (signal.aborted || !data || unavailable) return;
    if (editing || stale) return toast('请先在画像与计划中处理未保存的安排');
    if (writing) return toast('正在保存，请稍候');
    const latest = task && data.items.find(item => item.id === task.id && item.version === task.version);
    if (task && !latest || !permitted(latest).includes(intent)) return toast('计划已变化，请重新核对');
    act(latest, intent);
  }
  return { mount, refresh, perform };
}
