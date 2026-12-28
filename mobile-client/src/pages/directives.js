import { salesDirectiveInbox, pendingDirective, validDirectiveReceipt } from '../directive-logic.js';
import { actionButton, actionLink, element, loading, topBar } from '../ui.js';
import { homePath } from '../router.js';

export function directiveEntry({ headBar, active, currentToken, request, signal }) {
  let entry, revision = 0;
  async function read() {
    const version = ++revision;
    try {
      const { items } = await request('/directives', { signal, token:active.token });
      if (version !== revision || signal.aborted || currentToken() !== active.token) return;
      const count = items.filter(pendingDirective).length;
      entry?.remove();
      if (!count) return;
      entry = actionLink('上级交办（' + count + ' 条待处理）', homePath + '#directives');
      entry.className = 'directive-entry';
      entry.append(element('span', '查看 ›'));
      headBar.append(entry);
    } catch { if (version === revision) entry?.remove(); }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) read(); }, { signal });
  read();
}

function directiveTask(d, view, inbox) {
  const task = element('article', undefined, 'directive-task');
  task.dataset.focus = String(view.focus === d.id);
  task.append(element('h2', d.title), element('small', d.state + ' · ' + d.meta));
  if (d.overdue) task.append(element('strong', '已逾期', 'directive-warning'));
  if (d.warning) task.append(element('strong', d.warning, 'directive-warning'));
  if (d.contextLabel) task.append(element('small', '关联客户 · ' + d.contextLabel));
  task.append(element('div', d.instruction, 'directive-text'));
  if (d.receiptText) task.append(element('div', '办理回执 · ' + d.receiptText, 'directive-receipt'));
  if (!d.pending) return task;
  if (d.customer && !view.busy) task.append(actionLink('直达客户卡', homePath + 'c/' + encodeURIComponent(d.customer)));
  if (d.status === 'dispatched') {
    const accept = actionButton('收到处理中', () => inbox.act(d.id, 'accept'));
    accept.disabled = view.busy;
    task.append(accept);
  }
  const input = element('textarea');
  input.rows = 3;
  input.value = inbox.drafts.get(d.id) || '';
  input.placeholder = '填写办理结果（5–500 字）';
  input.setAttribute('aria-label', '办理回执');
  input.disabled = view.busy;
  const hint = element('small');
  const submit = actionButton('提交并完成', () => inbox.act(d.id, 'complete'));
  submit.classList.add('primary');
  function update() {
    hint.textContent = [...input.value.trim()].length + ' 字 · 需 5–500 字';
    submit.disabled = view.busy || !validDirectiveReceipt(input.value);
  }
  input.addEventListener('input', () => { inbox.drafts.set(d.id, input.value); update(); });
  update();
  task.append(input, hint, submit);
  return task;
}

export function directivesPage({ request, signal, show, navigate, active, currentToken, target }) {
  const main = element('main');
  const back = () => navigate(homePath, true);
  const live = () => !signal.aborted && currentToken() === active.token;
  main.append(loading('正在核对权限…'));
  show(main);
  const inbox = salesDirectiveInbox({ signal, target, publish,
    request:(path, options) => {
      if (!live()) throw Error();
      return request(path, { ...options, token:active.token });
    } });
  function publish(view) {
    if (!live()) return;
    if (!view.loaded && !view.error) {
      if (!view.busy) back();
      return;
    }
    function tab(label, done) {
      const button = actionButton(label, () => inbox.select(done));
      button.setAttribute('aria-pressed', String(done === view.finished));
      button.disabled = view.busy;
      return button;
    }
    const toolbar = element('div', undefined, 'directive-toolbar');
    const refresh = actionButton(view.busy ? '更新中…' : '刷新', inbox.refresh);
    refresh.disabled = view.busy;
    toolbar.append(tab('待处理', false), tab('已完结', true), refresh);
    main.workbenchHeader = topBar('上级交办', back);
    main.replaceChildren(toolbar);
    if (view.error) {
      const error = element('div', view.error, 'directive-warning');
      error.setAttribute('role', 'alert');
      main.append(error);
    } else if (!view.visible.length) main.append(element('p', '暂无交办'));
    for (const item of view.visible) main.append(directiveTask(item, view, inbox));
    show(main);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) inbox.refresh(); }, { signal });
  inbox.refresh();
}
