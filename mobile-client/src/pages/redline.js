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
  const card = element('article', undefined, 'detail-card soft-card redline-card');
  if (alert.status === 'open') card.dataset.rim = alert.level === 'P0' ? 'danger' : 'amber';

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
  const canOpenCustomer = (sessionKind === 'sales_wecom' || sessionKind === 'boss_feishu') && typeof alert.customerId === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(alert.customerId);
  const customerHref = homePath + 'c/' + encodeURIComponent(alert.customerId || '') + (sessionKind === 'boss_feishu' ? '?from=boss' : '');
  const customerRow = canOpenCustomer
    ? detailRow('关联客户', alert.customerId, actionLink(sessionKind === 'boss_feishu' ? '只读查看' : '查看客户', customerHref))
    : detailRow('关联客户', alert.customerId || '—');
  const idSpan = customerRow.querySelector('dd > span');
  if (idSpan && alert.customerId) {
    idSpan.classList.add('redline-id');
    idSpan.title = alert.customerId;
  }
  details.append(customerRow);
  details.append(detailRow('负责销售', alert.ownerId || '未指定'));
  if (alert.status !== 'open') {
    const resultText = redlineActionResultLabels[alert.resolvedAction] || redlineStatuses[alert.status] || alert.status;
    details.append(detailRow('处置结果', resultText));
    details.append(detailRow('处置人', alert.resolvedBy || '—'));
    details.append(detailRow('处置时间', businessTimestamp(alert.resolvedAt)));
    if (alert.resolvedNote?.trim()) details.append(detailRow('处置备注', alert.resolvedNote.trim()));
  }
  card.append(details);

  if (alert.status === 'open') {
    const row = element('div', undefined, 'inline-actions redline-actions');
    const confirmBtn = actionButton(redlineActions.confirm, () => onAction(alert, 'confirm'));
    confirmBtn.classList.add('primary');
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
  let cycle;
  signal.addEventListener('abort', () => cycle?.abort(), { once: true });

  const backLabel = sessionKind === 'boss_feishu' ? '回销售汇总' : '回客户列表';
  const main = element('main', undefined, 'crm-page redline-page');
  main.append(pageBack(backLabel, back));

  const head = element('div', undefined, 'redline-head');
  const titleGroup = element('div');
  titleGroup.append(element('h1', '红线处置'), element('small', '按权限查看并处置销售会话红线告警'));
  const refreshBtn = actionButton('刷新', () => load());
  head.append(titleGroup, refreshBtn);

  const tabs = element('nav', undefined, 'bucket-tabs');
  tabs.setAttribute('aria-label', '处置状态');
  const listWrap = element('section', undefined, 'redline-list');
  listWrap.setAttribute('aria-label', '红线告警列表');

  main.append(head, tabs, listWrap);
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
        const target = homePath + 'redline' + (key === 'open' ? '' : '?status=' + key);
        navigate(target, true);
      });
      button.classList.add('filter-pill');
      button.setAttribute('aria-pressed', String(key === status));
      tabs.append(button);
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
            load();
          },
          onNeedRefresh(message) {
            toast(message);
            load();
          },
          onForbidden(message) {
            showForbidden(message);
          },
        });
      },
    })));
  }

  async function load() {
    cycle?.abort();
    cycle = new AbortController();
    const current = cycle;
    drawTabs();
    listWrap.replaceChildren(element('div', '正在加载红线告警…', 'skeleton'));
    refreshBtn.disabled = true;
    try {
      const alerts = await request(redlineListPath(status, 50), { signal: current.signal });
      if (signal.aborted || current.signal.aborted) return;
      drawAlerts(alerts);
    } catch (error) {
      if (signal.aborted || current.signal.aborted || error.code === 'PAGE_LEFT') return;
      if (redlineErrorAction(error) === 'forbidden') {
        showForbidden(error.message);
        return;
      }
      listWrap.replaceChildren(
        element('p', '读取红线告警失败：' + error.message, 'list-state'),
        actionButton('重试', () => load()),
      );
    } finally {
      if (!current.signal.aborted) refreshBtn.disabled = false;
    }
  }

  drawTabs();
  show(main);
  load();
}
