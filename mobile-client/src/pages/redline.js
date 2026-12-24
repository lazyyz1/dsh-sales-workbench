import { businessTimestamp } from '../customer-logic.js';
import { draftLength } from '../draft-logic.js';
import { redlineActionResultLabels, redlineActions, redlineCategoryText, redlineErrorAction, redlineLevelMeta, redlineListPath, redlineNoteLimit, redlineResolvePath, redlineResolvePayload, redlineStatusFrom, redlineStatuses, sortRedlineAlerts } from '../redline-logic.js';
import { homePath } from '../router.js';
import { actionButton, actionLink, bossBottomDock, detailRow, element, emptyState, pageBack, toast } from '../ui.js';

// F9 红线处置页面：支持老板飞书会话及具备 quality:review 权限的销售/主管会话。

function redlineConflictToast(error) {
  if (error.code === 'ALREADY_RESOLVED') return '该告警已被处置，已刷新列表。';
  if (error.code === 'EVIDENCE_REVOKED') return '对应证据已撤回或变更，已刷新列表。';
  if (error.code === 'VERSION_CONFLICT') return '告警版本已更新，已刷新列表。';
  if (error.status === 404) return '找不到该红线告警，已刷新列表。';
  return error.message;
}

function openRedlineResolveDialog({ alert, action, request, signal, onResolved, onNeedRefresh, onForbidden }) {
  const title = redlineActions[action] || '处置红线告警';
  const meta = redlineLevelMeta(alert.level);
  const category = redlineCategoryText(alert.category, alert.reason);
  const dialog = element('dialog', undefined, 'customer-editor redline-dialog');
  dialog.setAttribute('aria-label', title);

  const form = element('form');
  const fields = element('fieldset');
  const quote = element('blockquote', alert.quoteRedacted || '（无摘录）',
    'redline-quote ' + meta.hitClass);
  const hint = element('p', meta.label + ' · ' + category, meta.ruleClass);

  const noteLabel = element('label', '处置备注（选填）');
  const textarea = element('textarea');
  textarea.placeholder = action === 'dismiss'
    ? '说明误报原因（如上下文为合规声明）'
    : action === 'remediate'
      ? '说明已采取的整改措施'
      : '记录核查结论与跟进要求';
  const counter = element('small', '0/' + redlineNoteLimit + ' 字', 'field-count');
  textarea.addEventListener('input', () => {
    const length = draftLength(textarea.value);
    counter.textContent = length + '/' + redlineNoteLimit + ' 字';
    counter.classList.toggle('over', length > redlineNoteLimit);
  });
  noteLabel.append(textarea, counter);

  const errorLine = element('p', '', 'form-error');
  errorLine.setAttribute('role', 'alert');

  const cancel = actionButton('取消', () => dialog.close());
  const submit = element('button', '提交' + title, 'action primary');
  submit.type = 'submit';
  const actions = element('div', undefined, 'editor-actions');
  actions.append(cancel, submit);

  fields.append(hint, quote, noteLabel, errorLine);
  form.append(element('h2', title), fields, actions);
  dialog.append(form);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    errorLine.textContent = '';
    let payload;
    try {
      payload = redlineResolvePayload(alert, action, textarea.value);
    } catch (validationError) {
      errorLine.textContent = validationError.message;
      return;
    }
    fields.disabled = submit.disabled = cancel.disabled = true;
    const original=submit.textContent;
    submit.textContent='正在提交…';
    form.setAttribute('aria-busy','true');
    try {
      const updated = await request(redlineResolvePath(alert.id), {
        method: 'POST',
        json: payload,
        signal,
      });
      if (signal.aborted) return;
      dialog.close('resolved');
      onResolved(updated);
    } catch (error) {
      if (signal.aborted || error.code === 'PAGE_LEFT') return;
      const reaction = redlineErrorAction(error);
      if (reaction === 'forbidden') {
        dialog.close('forbidden');
        onForbidden(error.message);
        return;
      }
      if (reaction === 'refresh') {
        dialog.close('refresh');
        onNeedRefresh(redlineConflictToast(error));
        return;
      }
      errorLine.textContent = error.message;
      submit.textContent=original;
      form.setAttribute('aria-busy','false');
      fields.disabled = submit.disabled = cancel.disabled = false;
    }
  });

  document.body.append(dialog);
  const close = () => dialog.close();
  signal.addEventListener('abort', close, { once: true });
  dialog.addEventListener('close', () => {
    signal.removeEventListener('abort', close);
    dialog.remove();
  }, { once: true });
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  textarea.focus();
}

function redlineAlertCard(alert, { sessionKind, onAction }) {
  const meta = redlineLevelMeta(alert.level);
  const category = redlineCategoryText(alert.category, alert.reason);
  const card = element('article', undefined, 'detail-card redline-card');

  const heading = element('div', undefined, 'card-heading redline-card-head');
  heading.append(
    element('span', meta.label, 'status-badge ' + meta.tone),
    element('strong', category, meta.ruleClass),
    element('small', businessTimestamp(alert.createdAt)),
  );
  card.append(heading);

  const quote = element('blockquote', alert.quoteRedacted || '（无摘录）',
    'redline-quote ' + meta.hitClass);
  card.append(quote);

  const details = element('dl');
  if (alert.reason && alert.reason !== category) {
    details.append(detailRow('命中说明', alert.reason));
  }
  const canOpenCustomer = ['sales_wecom','sales_feishu','boss_feishu'].includes(sessionKind) && typeof alert.customerId === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(alert.customerId);
  const customerHref = homePath + 'c/' + encodeURIComponent(alert.customerId || '') + (sessionKind === 'boss_feishu' ? '?from=boss' : '');
  const customerDisplay = alert.customerName?.trim() || alert.customerId || '—';
  const customerRow = canOpenCustomer
    ? detailRow('关联客户', customerDisplay, actionLink(sessionKind === 'boss_feishu' ? '只读查看' : '查看客户', customerHref))
    : detailRow('关联客户', customerDisplay);
  const idSpan = customerRow.querySelector('dd > span');
  if (idSpan && alert.customerId) {
    idSpan.title = alert.customerId;
  }
  details.append(customerRow);
  const ownerDisplay = alert.ownerName?.trim() || (alert.ownerId ? '已离开团队的同事' : '未指定');
  details.append(detailRow('负责销售', ownerDisplay));
  if (alert.status !== 'open') {
    const resultText = redlineActionResultLabels[alert.resolvedAction] || redlineStatuses[alert.status] || alert.status;
    details.append(detailRow('处置结果', resultText));
    details.append(detailRow('处置人', alert.resolvedByName?.trim() || alert.resolvedBy || '—'));
    details.append(detailRow('处置时间', businessTimestamp(alert.resolvedAt)));
    if (alert.resolvedNote?.trim()) details.append(detailRow('处置备注', alert.resolvedNote.trim()));
  }
  card.append(details);

  if (alert.status === 'open') {
    const row = element('div', undefined, 'redline-actions');
    const confirmBtn = actionButton(redlineActions.confirm, () => onAction(alert, 'confirm'));
    confirmBtn.classList.add('danger-outline');
    const remediateBtn = actionButton(redlineActions.remediate, () => onAction(alert, 'remediate'));
    const dismissBtn = actionButton(redlineActions.dismiss, () => onAction(alert, 'dismiss'));
    dismissBtn.classList.add('quiet');
    row.append(confirmBtn, remediateBtn, dismissBtn);
    card.append(row);
  }
  return card;
}

export function redlinePage({ request, signal, show, back, navigate, sessionKind }) {
  let status = redlineStatusFrom(location.search);
  let level = '';
  let items = [];
  let nextCursor = null;
  let counts = null;
  let cycle;
  signal.addEventListener('abort', () => cycle?.abort(), { once: true });

  const backLabel = sessionKind === 'boss_feishu' ? '回销售汇总' : '回客户列表';
  const main = element('main', undefined, 'crm-page redline-page');
  main.append(pageBack(backLabel, back));

  const head = element('div', undefined, 'redline-head');
  const titleGroup = element('div');
  titleGroup.append(element('h1', '红线处置'), element('small', '按权限查看并处置销售会话红线告警'));
  const received=element('small',undefined,'detail-meta');
  received.setAttribute('role','status');
  titleGroup.append(received);
  const refreshBtn = actionButton('刷新', () => load(false));
  head.append(titleGroup, refreshBtn);

  const tabs = element('nav', undefined, 'bucket-tabs');
  tabs.setAttribute('aria-label', '处置状态');
  const levelBar = element('div', undefined, 'level-pills');
  levelBar.setAttribute('aria-label', '按红线级别筛选');
  const listWrap = element('section', undefined, 'redline-list');
  listWrap.setAttribute('aria-label', '红线告警列表');
  const tailWrap = element('div', undefined, 'list-tail');

  main.append(head, tabs, levelBar, listWrap, tailWrap);
  if (sessionKind === 'boss_feishu') {
    main.classList?.add('has-boss-dock');
    main.append(bossBottomDock('redline', navigate));
  }

  function drawTabs() {
    tabs.replaceChildren();
    for (const [key, label] of Object.entries(redlineStatuses)) {
      const button = actionButton(label, () => {
        if (key === status) return;
        status = key;
        level = '';
        const target = homePath + 'redline' + (key === 'open' ? '' : '?status=' + key);
        navigate(target, true);
      });
      button.classList.add('filter-pill');
      button.setAttribute('aria-pressed', String(key === status));
      tabs.append(button);
    }
  }

  function drawLevels() {
    levelBar.replaceChildren();
    const total = counts ? (counts.P0 || 0) + (counts.P1 || 0) + (counts.P2 || 0) : null;
    const defs = [
      ['', '全部' + (total != null ? ' ' + total : '')],
      ['P0', 'P0 阻断' + (counts ? ' ' + (counts.P0 || 0) : '')],
      ['P1', 'P1 提醒' + (counts ? ' ' + (counts.P1 || 0) : '')],
      ['P2', 'P2 观察' + (counts ? ' ' + (counts.P2 || 0) : '')],
    ];
    for (const [key, label] of defs) {
      const btn = actionButton(label, () => {
        if (level === key) return;
        level = key;
        load(false);
      });
      btn.classList.add('quick-chip');
      btn.setAttribute('aria-pressed', String(level === key));
      levelBar.append(btn);
    }
  }

  function showForbidden(message) {
    const blocked = emptyState('暂无红线处置权限', message || '当前账号未开通质检复核权限，请联系管理员。');
    blocked.className = 'crm-page redline-page';
    blocked.prepend(pageBack(backLabel, back));
    show(blocked);
  }

  function drawAlerts(alerts) {
    const ordered = sortRedlineAlerts(alerts);
    tailWrap.replaceChildren();
    if (!ordered.length) {
      const emptyText = status === 'open'
        ? '当前没有待处置的红线告警。'
        : '当前状态暂无红线记录。';
      listWrap.replaceChildren(element('p', emptyText, 'list-state'));
      return;
    }
    listWrap.replaceChildren(...ordered.map(alert => redlineAlertCard(alert, {
      sessionKind,
      onAction(target, action) {
        openRedlineResolveDialog({
          alert: target,
          action,
          request,
          signal,
          onResolved() {
            toast('已完成处置：' + (redlineActions[action] || action));
            load(false);
          },
          onNeedRefresh(message) {
            toast(message);
            load(false);
          },
          onForbidden(message) {
            showForbidden(message);
          },
        });
      },
    })));
    if (nextCursor) {
      tailWrap.append(actionButton('加载更多', () => load(true)));
    }
  }

  async function load(append = false) {
    cycle?.abort();
    cycle = new AbortController();
    const current = cycle;
    drawTabs();
    drawLevels();
    if (!append) {
      items = [];
      nextCursor = null;
      listWrap.replaceChildren(element('div', '正在加载红线告警…', 'skeleton'));
      tailWrap.replaceChildren();
    } else {
      tailWrap.replaceChildren(element('p', '正在加载更多…', 'list-state'));
    }
    refreshBtn.disabled = true;
    refreshBtn.textContent = '更新中…';
    listWrap.setAttribute('aria-busy','true');
    received.textContent='';
    try {
      const res = await request(redlineListPath(status, 50, { paged: true, level, cursor: append ? nextCursor : '' }), { signal: current.signal });
      if (signal.aborted || current.signal.aborted) return;
      if (!Array.isArray(res) && !Array.isArray(res?.items)) throw new Error('告警数据不完整，请重试。');
      const incoming = Array.isArray(res) ? res : res.items;
      if (!Array.isArray(res) && res?.counts) counts = res.counts;
      nextCursor = !Array.isArray(res) ? (res?.nextCursor || null) : null;
      const seen = new Set(items.map(x => x.id));
      items = append ? [...items, ...incoming.filter(x => !seen.has(x.id))] : incoming;
      drawLevels();
      drawAlerts(items);
      received.textContent=' · 更新于 ' + new Date().toLocaleTimeString('zh-CN',{hour12:false});
    } catch (error) {
      if (signal.aborted || current.signal.aborted || error.code === 'PAGE_LEFT') return;
      if (redlineErrorAction(error) === 'forbidden') {
        showForbidden(error.message);
        return;
      }
      const target=append ? tailWrap : listWrap;
      target.replaceChildren(
        element('p','读取红线告警失败 · ' + error.message,'list-state'),
        actionButton('重试',() => load(append))
      );
    } finally {
      if (!current.signal.aborted) {refreshBtn.disabled=false;refreshBtn.textContent='刷新';listWrap.setAttribute('aria-busy','false');}
    }
  }

  drawTabs();
  show(main);
  load(false);
}
