import { businessTimestamp, gradeLabels, tagCaption } from '../customer-logic.js';
import { draftLength, redlineLabel } from '../draft-logic.js';
import { createHandoffDraft, markedPromises, submitterLabel } from '../legacy-handoff.js';
import { actionButton, detailRow, element, emptyState, loading, pageBack, toast } from '../ui.js';
import { customerTimeline } from './customer.js';

function renderPacket(packet, expanded, personId) {
  const { body } = packet;
  const card = element('details', undefined, 'detail-card packet');
  card.open = expanded;
  const summary = element('summary', '版本 ' + packet.version);
  summary.append(element('small', businessTimestamp(packet.createdAt) + ' · 提交人 ' + submitterLabel(packet, personId)),
    element('small', body.promises.length + ' 条承诺 · ' + body.redlineHits.length + ' 项红线命中'));
  card.append(summary);
  if (expanded) card.append(packetContents(body));
  else card.addEventListener('toggle', function reveal() {
    if (!card.open) return;
    card.removeEventListener('toggle', reveal);
    card.append(packetContents(body));
  });
  return card;
}

function packetContents(body) {
  const content = document.createDocumentFragment();
  const meta = element('dl');
  for (const [label, value] of [['客户', body.customerName], ['客户版本', body.customerVersion],
    ['负责人', body.owner.name || body.owner.id], ['评级', (gradeLabels[body.grade.grade] || '待评估') + (body.grade.decayed ? ' · 已降级' : '')],
    ['标签', body.tags.map(tag => tagCaption(tag.kind) + ' · ' + tag.value).join('，')]]) {
    meta.append(detailRow(label, value === '' ? '无' : value ?? '未记录'));
  }
  content.append(meta, element('h3', '成交记录'));
  for (const deal of body.deals) content.append(element('p', [deal.product || '未填写产品', deal.amount == null ? '金额未记录' : deal.amount + ' 元', deal.id].join(' · ')));
  if (!body.deals.length) content.append(element('p', '暂无已确认成交记录'));
  content.append(element('h3', '承诺与红线'));
  const lines = element('ol', undefined, 'promise-list');
  for (const line of markedPromises(body)) {
    const item = element('li', line.text, line.level ? 'hit-' + line.level : '');
    for (const hit of line.hits) {
      const level = hit.level === 'block' ? '阻断' : hit.level === 'warn' ? '提醒' : hit.level;
      item.append(element('small', level + ' · ' + redlineLabel(hit.rule), 'rule-' + hit.level));
    }
    lines.append(item);
  }
  content.append(body.promises.length ? lines : element('p', '无承诺'), element('h3', '备注'),
    element('p', body.notes || '无备注', 'draft-text'), customerTimeline(body.timeline));
  return content;
}

function warnBlocked(packet, signal) {
  const blocked = markedPromises(packet.body).filter(line => line.level === 'block');
  if (!blocked.length) return;
  const title = '版本 ' + packet.version + ' 已保存，以下承诺命中阻断规则';
  const dialog = element('dialog', undefined, 'block-notice');
  dialog.setAttribute('aria-label', title);
  dialog.append(element('h2', title));
  const list = element('ul');
  for (const line of blocked) list.append(element('li', '第 ' + line.number + ' 条 · ' + line.text + '（' +
    line.hits.filter(hit => hit.level === 'block').map(hit => redlineLabel(hit.rule)).join('、') + '）'));
  const actions = element('div', undefined, 'editor-actions');
  const confirm = actionButton('知道了', () => dialog.close());
  confirm.classList.add('primary');
  actions.append(confirm);
  dialog.append(list, actions);
  if (typeof dialog.showModal !== 'function') { window.alert(title + '\n' + [...list.children].map(row => row.textContent).join('\n')); return; }
  document.body.append(dialog);
  const close = () => dialog.close();
  signal.addEventListener('abort', close, { once: true });
  dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); }, { once: true });
  dialog.showModal();
}

function handoffForm({ draft, signal, saved, rejected }) {
  const form = element('form', undefined, 'draft-form');
  const fields = element('fieldset');
  const rows = element('div');
  const count = element('legend');
  const add = actionButton('添加承诺', () => addPromise());
  const entries = [];
  function numberRows() {
    count.textContent = '承诺（' + entries.length + '/20 条）';
    add.disabled = entries.length >= 20;
    entries.forEach(({ caption, remove }, index) => {
      caption.textContent = '承诺 ' + (index + 1);
      remove.setAttribute('aria-label', '移除承诺 ' + (index + 1));
    });
  }
  function addPromise() {
    if (entries.length >= 20) return;
    const row = element('div', undefined, 'promise-row');
    const label = element('label');
    const caption = element('span');
    const input = element('textarea');
    const counter = element('small', '0/200 字');
    input.addEventListener('input', () => { counter.textContent = draftLength(input.value) + '/200 字'; });
    label.append(caption, input, counter);
    const entry = { caption, input };
    entry.remove = actionButton('移除', () => {
      entries.splice(entries.indexOf(entry), 1);
      row.remove();
      numberRows();
    });
    entries.push(entry);
    row.append(label, entry.remove);
    rows.append(row);
    numberRows();
    input.focus();
  }
  const notes = element('textarea');
  const notesCount = element('small', '0/2000 字');
  notes.addEventListener('input', () => { notesCount.textContent = draftLength(notes.value) + '/2000 字'; });
  const label = element('label', '备注');
  label.append(notes, notesCount);
  fields.append(count, rows, add, label);
  numberRows();
  const notice = element('p');
  notice.setAttribute('role', 'status');
  const submit = element('button', '保存交接草稿', 'action primary');
  submit.type = 'submit';
  form.append(element('h2', '新建交接草稿'), fields, notice, submit);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    fields.disabled = submit.disabled = true;
    notice.textContent = '';
    try {
      if (draft.version === null) {
        await draft.refreshCustomer();
        notice.textContent = '客户已更新，请确认后再提交';
        return;
      }
      const packet = await draft.submit(entries.map(entry => entry.input.value), notes.value);
      if (!signal.aborted) saved(packet);
    } catch (error) {
      if (signal.aborted || rejected(error)) return;
      notice.textContent = error.code === 'VERSION_CONFLICT' ? '客户已更新，请确认后再提交' : error.message;
      if (draft.uncertain) notice.textContent += ' 请用原内容重试，以免重复登记。';
    } finally {
      fields.disabled = draft.uncertain;
      submit.disabled = false;
      submit.textContent = draft.version === null ? '刷新客户信息' : draft.uncertain ? '用原内容重试' : '保存交接草稿';
    }
  });
  return form;
}

export function handoffPage({ request, id, show, back, signal, personId }) {
  const path = '/customers/' + encodeURIComponent(id);
  const main = emptyState('成交交接');
  main.className = 'crm-page';
  const historyBox = element('section');
  const refreshStatus = element('div');
  const editor = element('section', undefined, 'detail-card soft-card');
  main.prepend(pageBack('回客户详情', back));
  main.append(element('h2', '历史版本'), historyBox, refreshStatus, editor);
  let version, packets = [], openId;
  let historyRead = 0;
  function rejected(error) {
    if (error.code === 'NOT_WON') { toast('仅已成交客户可生成交接'); back(); return true; }
    if (error.status === 404) {
      const missing = emptyState('客户不存在或无权查看');
      missing.prepend(pageBack('回客户详情', back));
      show(missing);
      return true;
    }
    return false;
  }
  function drawHistory() {
    historyBox.replaceChildren(...packets.sort((a, b) => b.version - a.version).map(packet => renderPacket(packet, packet.id === openId, personId)));
    if (!packets.length) historyBox.append(element('p', '暂无交接版本'));
  }
  async function refreshHistory() {
    const read = ++historyRead;
    refreshStatus.replaceChildren();
    try {
      const result = await request(path + '/handoffs', { signal });
      if (signal.aborted || read !== historyRead) return;
      packets = result.items;
      drawHistory();
    } catch (error) {
      if (!signal.aborted && read === historyRead && !rejected(error)) refreshStatus.append(element('p', '历史版本刷新失败。' + error.message), actionButton('重试刷新', refreshHistory));
    }
  }
  function openForm() {
    const draft = createHandoffDraft({ request, path, version, signal });
    editor.replaceChildren(handoffForm({ draft, signal, rejected, saved(packet) {
      version = draft.version;
      openId = packet.id;
      packets = [packet, ...packets.filter(item => item.id !== packet.id)];
      drawHistory();
      editor.replaceChildren(actionButton('新建交接草稿', openForm));
      historyBox.querySelector('details[open]')?.scrollIntoView({ block: 'start' });
      toast('已保存版本 ' + packet.version);
      refreshHistory();
      warnBlocked(packet, signal);
    } }));
  }
  async function loadPage() {
    show(loading('正在读取成交交接…'));
    try {
      const [detail, history] = await Promise.all([request(path, { signal }), request(path + '/handoffs', { signal })]);
      if (signal.aborted) return;
      version = detail.version;
      packets = history.items;
      drawHistory();
      if (detail.readOnly || detail.canEdit === false || detail.customer.readOnly || detail.customer.canEdit === false ||
          history.readOnly || history.canEdit === false) {
        editor.replaceChildren(element('p', '当前仅可查看交接记录'));
      } else if (detail.customer.terminalType === 'won') openForm();
      else {
        const guide = element('p', '这位客户尚未登记成交，登记成交后即可在此生成合规交接包。');
        const goBack = actionButton('返回客户页登记成交', back);
        goBack.classList.add('primary');
        editor.replaceChildren(guide, goBack);
      }
      main.querySelector('h1').textContent = (detail.customer.name || '客户') + ' · 成交交接';
      show(main);
      window.scrollTo(0, 0);
    } catch (error) {
      if (!signal.aborted && !rejected(error)) {
        const failed = emptyState('交接加载失败', error.message);
        failed.prepend(pageBack('回客户详情', back));
        show(failed, actionButton('重试', loadPage));
      }
    }
  }
  loadPage();
}
