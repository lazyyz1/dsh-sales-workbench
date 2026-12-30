import { followupActions, followupBuckets, followupDisplayReason, followupDisplayTitle, followupKinds, followupPageMerge, followupMutation, followupReadScope, followupTime, followupTomorrow, watchFollowups } from '../followups.js';
import { actionButton, choiceSelect, element, iconSvg, toast } from '../ui.js';
import { pageConfirm } from '../page-dialog.js';
import { shiftBusinessDate } from '../../../sales-inbox/business-clock.mjs';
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

function followupEditor(task, intent, data, save, back, opts) {
  const today = shanghaiDay(Date.parse(data.serverNow));
  const tomorrow = shiftBusinessDate(today,1);
  const retry = intent === 'retry' && !opts.tomorrow;
  const form = element('form', undefined, 'fu-editor');
  const title = element('input');
  Object.assign(title, { required: true, value: retry ? '核对后续安排 · ' + task.title.slice(0, 95) : task?.title || '', maxLength: 120, placeholder: '例如，核对试点班次和师资' });
  const kinds = { ...followupKinds };
  if (data.restriction === 'text') delete kinds.call;
  const kind = choiceSelect(kinds, retry ? 'check' : task?.kind || (data.restriction === 'text' || data.profileEdit?.selected?.channel === '微信文字优先' ? 'message' : 'call'));
  const purchase = data.purchases?.length > 1 ? choiceSelect(Object.fromEntries(data.purchases.map(p => [p.id,p.name])),
    task?.purchaseId || data.activePurchaseId || '', '请选择购买事项') : null;
  const day = element('input');
  Object.assign(day, { type: 'date', min: today, required: true, value: opts.tomorrow ? tomorrow : retry ? addBusinessDays(today, 1) : task?.day && task.day >= today ? task.day : tomorrow });
  const start = element('input'), end = element('input');
  Object.assign(start, { type: 'time', value: retry ? '' : task?.start || '' });
  Object.assign(end, { type: 'time', value: retry ? '' : task?.end || '' });
  const options = { 0: '到点', 10: '提前 10 分钟', 5: '提前 5 分钟', 15: '提前 15 分钟', 20: '提前 20 分钟', 30: '提前 30 分钟', 60: '提前 1 小时' };
  if (task?.leadMinutes != null && !options[task.leadMinutes]) options[task.leadMinutes] = '提前 ' + task.leadMinutes + ' 分钟';
  const lead = choiceSelect(options, String(task?.start && !retry ? task.leadMinutes ?? '' : 10), '不提醒');
  function duplicate() {
    const row = choices[picked];
    return Boolean(row?.existingId && row.kind === kind.value && (row.day || tomorrow) === day.value &&
      (row.start || '') === start.value);
  }
  const quickDays = element('div', undefined, 'fu-dates');
  const reminder = element('small', undefined, 'fu-due-note');
  const quickKeys = new Map([[tomorrow,'明天'], [shiftBusinessDate(today,2),'后天']]);
  const monday = shiftBusinessDate(today, 7 - (new Date(today).getUTCDay()+6)%7);
  if (!quickKeys.has(monday)) quickKeys.set(monday,'下周一');
  quickKeys.set(today,'今天');
  const dateChoices = [];
  for (const [date,label] of quickKeys) {
    const button = actionButton(label, () => { day.value = date; manual = true; updateTime(); });
    dateChoices.push([button,date]);
    quickDays.append(button);
  }
  const overlap = element('div',undefined,'fu-overlap');
  overlap.setAttribute('role','status');
  let lastQuery = '', timer;
  function checkSchedule() {
    if (!data.availability) return;
    const path = day.value && start.value && (!end.value || end.value > start.value)
      ? String(new URLSearchParams({day:day.value,start:start.value,...(end.value && {end:end.value}),...(task && {exclude:task.id})})) : '';
    if (lastQuery === path) return;
    lastQuery = path;
    clearTimeout(timer);
    overlap.replaceChildren();
    if (!path) return;
    timer = setTimeout(async () => {
      if (opts.isStale()) return;
      try {
        const result = await opts.availability(path);
        if (opts.isStale() || lastQuery !== path || !result?.count) return;
        overlap.append(element('span','同时段已有 ' + result.count + ' 件安排。已约时间请先与客户核对。'));
        const other = element('div',undefined,'fu-dates');
        for (const choice of result.alternatives || []) {
          const button = actionButton('改到 ' + choice.start + (choice.end ? '–' + choice.end : ''),() => {
            start.value = choice.start;
            end.value = choice.end || '';
            manual = true; updateTime();
          });
          other.append(button);
        }
        overlap.append(other);
      } catch {
        if (!opts.isStale() && lastQuery === path) overlap.textContent = '暂时无法检查时间冲突。';
      }
    },300);
  }
  function updateTime() {
    start.disabled = !day.value;
    lead.disabled = end.disabled = !day.value || !start.value;
    end.min = start.value;
    if (!start.value) end.value = '';
    checkSchedule();
    if (choices[picked]?.existingId) drawChoices();
    for (const [button,date] of dateChoices) button.setAttribute('aria-pressed', String(day.value === date));
    const time = value => Date.parse(day.value + 'T' + value + ':00+08:00');
    const due = time(start.value) - Number(lead.value) * 60000;
    const now = Date.parse(data.serverNow);
    if (day.value === today && (lead.disabled || time(start.value) <= now)) {
      reminder.textContent = lead.disabled ? '今天未定时，仅列入今日待办。' : '该时刻已到或已过，白天已处理可直接记速记。';
      reminder.append(actionButton('切到明天', () => { day.value = tomorrow; manual = true; updateTime(); }));
      return;
    }
    reminder.textContent = lead.disabled ? '未定时 · 只列入计划，不弹出提醒' :
      !lead.value ? '未开启提醒' :
        due <= now ? '提醒时间已到，保存后会在工作台提示。' : '预计提醒 · ' + businessTimestamp(new Date(due).toISOString());
  }
  let manual = false, picked = -1, choices = [];
  for (const input of [title,day,kind,start,end,lead]) input.addEventListener('input', () => {
    manual = true; updateTime();
  });
  updateTime();
  const reason = element('input');
  Object.assign(reason, { value:opts.tomorrow?.reason || '', maxLength: 240, placeholder: task?.origin === 'evidence' && !retry ? '改约请填写依据' : '选填' });
  function label(text, field) {
    const box = element('label', text);
    box.append(field);
    return box;
  }
  const fields = element('div', undefined, 'fu-grid');
  fields.append(label('类型', kind), label('日期', day), label('开始（选填）', start), label('结束（选填）', end));
  const submit = element('button', intent === 'adjust' ? '保存并采纳' : '保存计划', 'action primary');
  submit.type = 'submit';
  const actions = element('div', undefined, 'inline-actions fu-save');
  actions.append(submit, actionButton('返回', back));
  form.append(element('strong', followupActionText[intent] + ' · 北京时间'));
  const smart = intent === 'create' && data.recognition?.available;
  const rows = element('div', undefined, 'fu-draft-rows');
  const feedback = element('small', undefined, 'fu-draft-feedback');
  const otherChoices = () => picked < 0 ? [] : choices.filter((item, index) => index !== picked && !item.existingId);
  function drawChoices() {
    rows.replaceChildren();
    const selected = choices[picked];
    submit.disabled = opts.isStale() || duplicate();
    submit.textContent = otherChoices().length ? '保存并继续' : '保存计划';
    for (const [index,item] of choices.entries()) {
      const label = (item.existingId ? '已有 · ' : '') + item.title + ' · ' + followupTime(item,data.serverNow);
      const choice = actionButton(label, () => pick(index));
      choice.setAttribute('aria-pressed',String(index === picked));
      rows.append(choice);
    }
    if (selected?.reason && selected.reason !== '从销售速记提取，请核对') rows.append(element('small',selected.reason));
    if (selected?.anchor && selected.quote) rows.append(element('small','“' + selected.quote + '”'));
    if (selected?.existingId && !duplicate()) rows.append(element('small','将另建一项，原计划保留。'));
    if (duplicate()) {
      const old = data.items.find(it => it.id === selected.existingId);
      const intent = old?.state === 'review' ? 'adjust' : old?.state === 'retry' ? 'retry' : 'edit';
      if (old && followupActions(old,data,false).includes(intent)) rows.append(actionButton(
        intent === 'adjust' ? '核对待确认建议' : '编辑已有计划', () => opts.editExisting(old,intent)));
      else rows.append(element('small','请从已有计划中处理此项。'));
    }
  }
  function pick(index) {
    if (opts.isStale() || index === picked) return;
    const previous = choices[picked];
    if (previous) previous.form = { title: title.value, kind: kind.value, day: day.value, start: start.value, end: end.value,
      leadMinutes: lead.value === '' ? null : Number(lead.value), reason: reason.value };
    picked = index;
    const it = choices[index].form || choices[index];
    title.value = it.title;
    kind.value = it.kind;
    day.value = it.day || tomorrow;
    start.value = it.start || '';
    end.value = it.end || '';
    reason.value = choices[index].form?.reason || '';
    if (it.leadMinutes != null && !Object.hasOwn(options, it.leadMinutes)) {
      options[it.leadMinutes] = '提前 ' + it.leadMinutes + ' 分钟';
      lead.add(new Option(options[it.leadMinutes], String(it.leadMinutes)));
    }
    lead.value = it.start ? String(it.leadMinutes ?? '') : '10';
    manual = false;
    updateTime();
    drawChoices();
  }
  if (smart) {
    const section = element('div', undefined, 'fu-smart');
    const sentence = element('textarea');
    sentence.rows = 2;
    sentence.maxLength = 2000;
    sentence.setAttribute('aria-label', '一句话填计划');
    sentence.value = opts.sentence || '';
    sentence.placeholder = '例：明天下午三点半回电，提前20分钟提醒';
    const recognize = actionButton('', async () => {
      if (recognize.disabled || opts.isStale()) return;
      feedback.textContent = '正在识别…';
      recognize.disabled = submit.disabled = sentence.disabled = true;
      try {
        const result = await opts.extract(sentence.value.trim());
        if (!result || opts.isStale()) return;
        feedback.textContent = result.message;
        if (!result.items.length) {
          choices = []; picked = -1;
          if (!manual) { title.value = ''; start.value = ''; end.value = ''; updateTime(); }
          drawChoices();
          return;
        }
        choices = result.items;
        picked = -1;
        if (manual) { feedback.textContent += '。选择一项替换下方内容。'; drawChoices(); }
        else pick(0);
      } catch (error) {
        if (!opts.isStale()) feedback.textContent = (error.message || '识别暂不可用') + ' 仍可手动填写。';
      } finally {
        recognize.disabled = sentence.disabled = false;
        submit.disabled = opts.isStale() || duplicate();
      }
    });
    function setLabel() { recognize.textContent = sentence.value.trim() ? '识别填写' : '从沟通提取'; }
    setLabel();
    sentence.addEventListener('input', () => {
      setLabel();
      if (!choices.length) return;
      choices = []; picked = -1;
      if (!manual) { title.value = ''; day.value = tomorrow; start.value = ''; end.value = ''; updateTime(); }
      feedback.textContent = '输入已改，可重新识别。';
      drawChoices();
    });
    const tools = element('div', undefined, 'fu-head');
    tools.append(element('strong','一句话填计划'),recognize);
    feedback.setAttribute('role','status');
    section.append(tools,sentence,feedback,rows);
    form.append(section);
    if (opts.choices?.length) {
      choices = opts.choices;
      feedback.textContent = opts.suggestion ? '这是一项建议，核对后再保存。' : '上一项已保存，请继续核对。';
      pick(0);
    } else if (opts.sentence) recognize.click();
  } else if (intent === 'create' && opts.choices?.length) {
    // An existing coach suggestion does not need the sentence recognition service.
    choices=opts.choices;
    feedback.textContent='请核对建议，可直接修改后保存。';
    form.append(feedback,rows);
    pick(0);
  }
  if (data.restriction === 'text' || data.profile?.preference) form.append(element('small',
    data.restriction === 'text' ? '只接受文字沟通，已禁用电话' : '联系偏好 · ' + data.profile.preference, 'fu-note'));
  if (task) form.append(element('small', '原安排 · ' + followupTime(task, data.serverNow) + ' ' + task.title, 'fu-note'));
  if (task?.quote) form.append(element('small', task.quote, 'fu-note'));
  if (intent === 'adjust' && task?.proposed && !(data.restriction === 'text' && task.proposed.kind === 'call')) {
    const hint = task.proposed;
    const preview = element('div', undefined, 'fu-smart');
    preview.append(element('strong','可能的安排 · ' + hint.title + ' · ' + followupTime(hint,data.serverNow)),
      element('small','按 ' + hint.sourceDay + ' 解读。请核对说话人和实际发生日期，上传时间可能与沟通时间不同。'),
      actionButton('我已核实，填入表单', () => {
        if (opts.isStale()) return;
        title.value = hint.title; kind.value = hint.kind; day.value = hint.day;
        start.value = hint.start; end.value = hint.end || ''; lead.value = String(hint.leadMinutes);
        reason.value = '销售已核实说话人和' + hint.sourceDay + '的沟通时间';
        manual = true;
        updateTime();
      }));
    form.append(preview);
  }
  if (task?.timeQuote) form.append(element('small', '相邻消息 · ' + task.timeQuote, 'fu-note'));
  if (purchase) form.append(label('购买事项', purchase));
  form.append(label('下一步', title), fields, quickDays, overlap,
    label('站内提醒', lead), reminder, element('small', '仅在工作台打开时提醒', 'fu-note'));
  if (task) form.append(label('调整依据',reason));
  form.append(actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (submit.disabled || opts.isStale()) return;
    if (!title.value.trim()) return toast('请填写下一步');
    if (!retry && task?.origin === 'evidence' && !reason.value.trim() &&
      (task.day !== day.value || (task.start || '') !== start.value || (task.end || '') !== end.value)) {
      reason.focus();
      return toast('请补充改约依据');
    }
    if (!end.disabled && end.value && end.value <= start.value) return toast('结束时间要晚于开始时间');
    void save({
      kind: kind.value, title: title.value.trim(), day: day.value || null,
      ...(purchase && { purchaseId:purchase.value || null,
        ...(kind.value !== 'check' && {actionType:'outreach'}),
        ...(kind.value === 'call' && {channel:'phone'}),
        ...(kind.value === 'message' && {channel:'wecom_text'}) }),
      start: start.disabled ? null : start.value || null, end: end.disabled ? null : end.value || null,
      leadMinutes: lead.disabled || !lead.value ? null : Number(lead.value), ...(reason.value.trim() && { reason: reason.value.trim() }),
      ...(choices[picked]?.anchor && { anchor: choices[picked].anchor }),
    }, otherChoices());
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
  let stale = false, recognition;
  function stopRecognition() { recognition?.abort(); recognition = null; }
  signal.addEventListener('abort', stopRecognition, { once: true });
  function permitted(task) {
    return followupActions(task, { ...data, restriction: restricted || data.restriction }, readOnly);
  }
  function hide() {
    stopRecognition();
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
    if (!data && !editing) {
      root.hidden = false;
      root.setAttribute('aria-busy','true');
      status.replaceChildren(element('i',undefined,'mobile-spinner'),element('span','正在读取跟进计划…'));
    }
    try {
      const result = await reads.read(path);
      if (result === undefined || writing || signal.aborted) return;
      if (data?.canEdit && !result?.canEdit) {
        onAccessLost?.();
        if (signal.aborted) return;
      }
      root.setAttribute('aria-busy','false');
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
        root.setAttribute('aria-busy','false');
        status.replaceChildren(element('span', data ? '计划未更新，显示上次结果。' : '计划未更新'), actionButton('重试', refresh));
      }
    }
  }
  function freezeEditor() {
    stopRecognition();
    stale = true;
    const submit = content.querySelector('button[type=submit]');
    if (submit) submit.disabled = true;
    status.textContent = '计划或权限已变化，已保留输入。请返回核对最新安排。';
  }
  async function write(task, intent, fields = {}, remaining = [], tomorrow = false) {
    if (writing || stale || signal.aborted || !permitted(task).includes(intent)) return;
    if (intent === 'resume' && ['source', 'change'].includes(task.holdCode) &&
      !await pageConfirm('原安排的依据已变更。已核对最新情况，确认恢复这项计划？', { okLabel: '恢复计划', signal })) return;
    if (intent === 'cancel' && !await pageConfirm('取消「' + task.title + '」？',
      { okLabel: '取消这项计划', cancelLabel: '返回', signal })) return;
    // 确认期间计划或权限可能已变化，写入前重新判断。
    if (writing || stale || signal.aborted || !permitted(task).includes(intent)) return;
    writing = true;
    reads.cancel();
    content.inert = true;
    status.textContent = '正在保存…';
    try {
      if (tomorrow && data.availability && fields.start) {
        const query = new URLSearchParams({day:fields.day,start:fields.start,exclude:task.id,...(fields.end && {end:fields.end})});
        const result = await request(path + '/availability?' + query,{signal});
        if (signal.aborted) return;
        if (result.count) {
          writing = false;
          act(task,intent,{tomorrow:fields});
          status.textContent = '该时段已有安排，请核对或选择其他时间。';
          return;
        }
      }
      const key = JSON.stringify([task?.id, task?.version, intent, fields]);
      if (pending?.key !== key) pending = { key, body: followupMutation(task, intent, fields, crypto.randomUUID()) };
      const saved = await request(path, { method: 'POST', json: pending.body, signal });
      if (signal.aborted) return;
      const changed=Array.isArray(saved?.items) && saved.changedId && saved.items.find(it=>it.id===saved.changedId && it.customerId===id);
      if (!Array.isArray(saved?.items) || intent==='create' && !changed) {
        status.textContent='未取得当前客户的保存回执，请核对计划后用原内容重试。';
        return;
      }
      pending = null;
      const onCreated=editing?.onCreated;
      editing = false;
      lastId = ['create', 'miss', 'partial', 'edit', 'retry', 'adjust', 'accept', 'resume', 'pause'].includes(intent)
        ? saved?.changedId || task?.id : null;
      paint(saved);
      if (intent==='create' && changed?.state==='open') onCreated?.(changed);
      if (remaining.length && permitted(null).includes('create')) act(null,'create',{ choices: remaining });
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
        if (editing && ['PURCHASE_SELECTION_REQUIRED','PURCHASE_TARGET_MISMATCH','CONTACT_CHANNEL_BLOCKED'].includes(error.code)) {
          status.textContent = error.message;
          return;
        }
        if (editing) return freezeEditor();
        editing = false;
        content.replaceChildren();
        writing = false;
        await refresh();
        const latest = data?.items.find(it => it.id === task?.id);
        if (tomorrow && !signal.aborted && latest && latest.version === task.version && permitted(latest).includes(intent)) {
          act(latest,intent,{tomorrow:fields});
          status.textContent = error.message || '请核对购买事项和时间。';
        } else toast('计划有变更，请核对后重试');
      } else {
        status.textContent = error.message || '保存未确认，请用原内容重试';
      }
    } finally {
      writing = false;
      content.inert = false;
    }
  }
  function act(task, intent, seed = {}) {
    if (writing && !seed.choices) return;
    stopRecognition();
    if (!['create', 'edit', 'retry', 'adjust'].includes(intent)) return void write(task, intent);
    editing = { task, onCreated:seed.onCreated };
    reads.cancel();
    status.replaceChildren();
    const ticket = editing;
    const editor = followupEditor(task, intent, data, (fields, remaining) => write(task, intent, fields, remaining), () => {
      stopRecognition();
      editing = false;
      stale = false;
      status.replaceChildren();
      render();
      void refresh();
    }, {
      ...seed, isStale: () => stale || signal.aborted || editing !== ticket,
      availability: query => request(path + '/availability?' + query,{signal}),
      editExisting: (old, next) => { if (editing === ticket && !stale && permitted(old).includes(next)) act(old,next); },
      async extract(text) {
        stopRecognition();
        const token = recognition = new AbortController();
        try {
          return await request(path + '/recognize', { method: 'POST', signal: token.signal, timeoutMs: 22000,
            json: text ? { mode:'sentence',text } : { mode:'recent' } });
        } catch (error) {
          if (!token.signal.aborted && [401,403].includes(error.status)) onAccessLost?.();
          if (!token.signal.aborted && error.status === 409) freezeEditor();
          throw error;
        } finally {
          if (recognition === token) recognition = null;
        }
      },
    });
    content.replaceChildren(editor);
    if (!seed.sentence && !seed.choices && !drawer) editor.querySelector('input')?.focus();
    else editor.scrollIntoView?.({ block: 'start' });
  }
  function render() {
    const visible = data.items.filter(item => !['cancel', 'done'].includes(item.state) || item.id === lastId);
    const items = drawer ? chatPlanOrder(visible) : visible;
    const selected = items.find(item => item.id === lastId);
    if (selected) items.unshift(...items.splice(items.indexOf(selected), 1));
    const head = element('div', undefined, 'fu-head');
    const count = items.filter(task => ['open','retry','hold'].includes(task.state)).length;
    head.append(element('strong', '跟进计划' + (count ? ' · ' + count + ' 项待办' : '')));
    if (permitted(null).includes('create')) head.append(actionButton('＋ 新建', () => act(null, 'create')));
    content.replaceChildren(head);
    const flags = [
      (readOnly || !data.canEdit) && '只读',
      followupStopReason[restricted || data.restriction],
    ].filter(Boolean);
    if (flags.length) content.append(element('small', flags.join(' · '), 'fu-note'));
    const review = drawer && items.find(it => it.state === 'review' && !it.holdCode);
    if (review && items.indexOf(review) > 0) {
      const jump = actionButton('待确认 · ' + review.title, () => {
        lastId = review.id;
        render();
        root.scrollIntoView?.({block:'start'});
      });
      jump.classList.add('fu-jump');
      content.append(jump);
    }
    if (data.guidance && permitted(null).includes('create')) {
      const advice = element('div', undefined, 'fu-smart fu-advice');
      advice.append(element('strong','AI 建议'), element('p',data.guidance.title),
        element('small','依据 · ' + data.guidance.quote), actionButton('填入计划', () => act(null,'create',{suggestion:true,choices:[data.guidance]})));
      content.append(advice);
    }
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
      if (drawer && onSource && task.origin !== 'note' && task.sourceId && task.quote) {
        const source = actionButton('原话', () => onSource(task));
        source.classList.add('chat-source');
        source.prepend(iconSvg('quote', 13));
        row.append(source);
      }
      if (drawer) row.append(name, timing);
      else row.append(timing, name);
      if (task.bucket === 'late') row.append(element('small','白天已处理可直接登记结果','fu-note'));
      if (task.state === 'review' && task.quote) row.append(element('small','“' + task.quote.slice(0,80) + '”','fu-note'));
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
        const origin = { evidence: '沟通材料', note: '销售速记', assisted: 'AI 辅助 · 销售已确认', rule: '规则建议', manual: '手工安排', legacy: '原跟进计划' };
        proof.append(element('summary', origin[task.origin] || '依据'));
        proof.open = task.state === 'review' && Boolean(task.timeQuote || task.quote?.length > 80);
        if (task.quote) proof.append(element('p', task.quote));
        if (task.timeQuote) proof.append(element('p', '相邻消息 · ' + task.timeQuote));
        if (task.sourceAt) proof.append(element('small', businessTimestamp(task.sourceAt)));
        row.append(proof);
      }
      const actions = element('div', undefined, 'fu-actions');
      const menu = element('details', undefined, 'fu-extra');
      menu.append(element('summary', '更多'));
      for (const intent of permitted(task)) {
        if (intent === 'accept' && (task.timeLink || task.kind === 'check' && task.origin === 'evidence' || task.day && task.day < shanghaiDay(Date.parse(data.serverNow)))) continue;
        const label = intent === 'sent' && task.kind === 'message' ? '已发消息' :
          drawer && intent === 'edit' ? '编辑' :
          intent === 'resume' && ['change', 'source'].includes(task.holdCode) ? '核对并恢复' :
          intent === 'accept' && task.change === 'cancel' ? '已核对取消请求' : followupActionText[intent];
        const btn = actionButton(label, () => act(task, intent));
        if (['accept', 'retry', 'talked', 'sent', 'checked'].includes(intent)) btn.classList.add('primary');
        if (['cancel', 'pause'].includes(intent)) menu.append(btn);
        else actions.append(btn);
      }
      const reschedule = task.state === 'retry' ? 'retry' : 'edit';
      if (permitted(task).includes(reschedule)) actions.append(actionButton('改到明天', () => {
        const fields = followupTomorrow(task,data.serverNow);
        if (data.purchases?.length > 1 && !task.purchaseId) act(task,reschedule,{tomorrow:fields});
        else void write(task,reschedule,fields,[],true);
      }));
      if (menu.childElementCount > 1) actions.append(menu);
      if (actions.childElementCount) row.append(actions);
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
      stopRecognition();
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
  function perform(task, intent, seed) {
    if (signal.aborted || !data || unavailable) return;
    if (editing || stale) return toast('请先在画像与计划中处理未保存的安排');
    if (writing) return toast('正在保存，请稍候');
    const latest = task && data.items.find(item => item.id === task.id && item.version === task.version);
    if (task && !latest || !permitted(latest).includes(intent)) return toast('计划已变化，请重新核对');
    act(latest, intent, seed);
  }
  return { mount, refresh, perform };
}
