import { endReasons, nextBusinessDay, shanghaiDay, stageLabels, stagePatch, stageRequirement, tagCaption, tagKinds } from '../customer-logic.js';
import { quickDateChips } from '../components.js';
import { actionButton, choiceSelect, element } from '../ui.js';

function formInput(type, value, options = {}) {
  const input = element('input');
  Object.assign(input, { type, value: value ?? '' }, options);
  return input;
}

function field(parent, label, control) {
  const wrap = element('label', label);
  wrap.append(control);
  parent.append(wrap);
  return control;
}

const wakeInput = value => formInput('date', value, { min: nextBusinessDay(), required: true });

function editStage(parent, card, submit) {
  const stage = field(parent, '客户阶段', choiceSelect(stageLabels, card.stage));
  const extra = element('div');
  parent.append(extra);
  let value;
  function selectStage() {
    extra.replaceChildren();
    value = null;
    const required = stageRequirement(stage.value);
    submit.textContent = required === 'deal' ? '去登记成交' : '保存';
    if (required === 'terminalReason') {
      value = field(extra, '结束原因', choiceSelect(endReasons, card.terminalReason, '请选择原因'));
      value.required = true;
    } else if (required === 'wakeAt') {
      const initialWake = card.wakeAt && card.wakeAt >= nextBusinessDay() ? card.wakeAt : nextBusinessDay();
      value = field(extra, '唤醒日（默认下一工作日，可手动修改）', wakeInput(initialWake));
      value.parentNode.append(quickDateChips({ input: value, minDate: nextBusinessDay() }));
    }
  }
  stage.addEventListener('change', selectStage);
  selectStage();
  return () => stage.value === 'won' ? { openDeal: true } : { patch: stagePatch(stage.value, value?.value, card) };
}

function editTags(parent, card) {
  const tags = (card.tags || []).map(({ kind, value }) => ({ kind, value }));
  const list = element('ul', undefined, 'tag-editor');
  parent.append(list);
  const kind = field(parent, '标签类型', choiceSelect({ custom: '自定义', ...tagKinds }, 'custom'));
  const value = field(parent, '标签内容', formInput('text', '', { maxLength: 60 }));
  function draw() {
    list.replaceChildren();
    tags.forEach((tag, index) => {
      const li = element('li');
      const remove = actionButton('移除', () => { tags.splice(index, 1); draw(); });
      remove.setAttribute('aria-label', '移除标签 ' + tag.value);
      li.append(element('span', tagCaption(tag.kind) + ' · ' + tag.value), remove);
      list.append(li);
    });
  }
  function add() {
    if (!value.value.trim()) return;
    if (tags.length >= 30) throw new Error('最多保留 30 个标签。');
    if (!tags.some(tag => tag.kind === kind.value && tag.value === value.value.trim())) tags.push({ kind: kind.value, value: value.value.trim() });
    value.value = '';
    draw();
  }
  parent.append(actionButton('添加标签', () => {
    try { add(); } catch (error) { value.setCustomValidity(error.message); value.reportValidity(); value.setCustomValidity(''); }
  }));
  draw();
  return () => { add(); return { patch: { tags } }; };
}

function manualCustomerFields(parent) {
  const name = field(parent, '客户称呼（必填）', formInput('text', '', { required: true, maxLength: 60 }));
  const organization = field(parent, '机构名称（选填）', formInput('text', '', { maxLength: 80 }));
  const contact = field(parent, '联系方式（选填）', formInput('text', '', { maxLength: 80, placeholder: '微信号或手机号' }));
  const sourceNote = field(parent, '来源备注（选填）', element('textarea'));
  sourceNote.maxLength = 300;
  sourceNote.rows = 3;
  parent.append(element('p', '保存后归属我的客户，自动发飞书新客播报并同步客户总表。'));
  let idempotencyKey = crypto.randomUUID();
  parent.addEventListener('input', () => { idempotencyKey = crypto.randomUUID(); });
  return () => {
    if (!name.value.trim()) { name.focus(); throw new Error('请填写客户称呼。'); }
    return { name: name.value.trim(), organization: organization.value.trim(), contact: contact.value.trim(),
      sourceNote: sourceNote.value.trim(), idempotencyKey };
  };
}

function editFields(type, parent, card, suggestion, submit) {
  if (type === 'manual') return manualCustomerFields(parent);
  if (type === 'stage') return editStage(parent, card, submit);
  if (type === 'tags') return editTags(parent, card);
  if (type === 'plan') {
    const date = field(parent, '下次跟进日', formInput('date', card.nextFollowAt));
    date.parentNode.append(quickDateChips({ input: date, minDate: shanghaiDay() }));
    const step = field(parent, '下一步', formInput('text', card.nextStep, { maxLength: 200 }));
    parent.append(actionButton('清空计划', () => { date.value = ''; step.value = ''; }));
    return () => ({ patch: { nextFollowAt: date.value || null, nextStep: step.value.trim() || null } });
  }
  if (type === 'grade') {
    const grade = field(parent, '评级', choiceSelect({ S: 'S', A: 'A', B: 'B', C: 'C' }, card.grade.grade, '请选择'));
    grade.required = true;
    const reason = field(parent, '理由（选填）', formInput('text', ''));
    return () => ({ patch: { sabcGrade: grade.value, gradeReason: reason.value.trim() } });
  }
  if (type === 'wake') {
    const date = field(parent, '确认唤醒日', wakeInput(suggestion.wakeAt >= nextBusinessDay() ? suggestion.wakeAt : nextBusinessDay()));
    date.parentNode.append(quickDateChips({ input: date, minDate: nextBusinessDay() }));
    return () => ({ wakeAt: stagePatch('sleeping', date.value, card).wakeAt });
  }
  const requestId = crypto.randomUUID();
  const amount = field(parent, '成交金额（元）', formInput('number', suggestion?.amount, { required: true, min: '0.01', step: '0.01' }));
  const paid = field(parent, '已付金额（元）', formInput('number', '', { min: '0', step: '0.01' }));
  const today = shanghaiDay();
  const date = field(parent, '成交日期', formInput('date', today, { required: true, max: today }));
  const product = field(parent, '产品（选填）', formInput('text', suggestion?.product, { maxLength: 40 }));
  return () => {
    if (Number(paid.value) > amount.valueAsNumber) throw new Error('已付金额不能超过成交金额。');
    return { requestId, amount: amount.valueAsNumber, paid: Number(paid.value), date: date.value, product: product.value.trim() };
  };
}

export const editorTitles = Object.freeze({ manual: '手动添加客资', stage: '改阶段', plan: '跟进日与下一步', grade: '评级', tags: '标签', deal: '登记成交', wake: '采纳休眠建议' });

export function customerEditor({ type, card, suggestion, signal, save }) {
  const dialog = element('dialog', undefined, 'customer-editor');
  const title = editorTitles[type];
  dialog.setAttribute('aria-label', title);
  const form = element('form');
  const controls = element('fieldset');
  const actions = element('div', undefined, 'editor-actions');
  const cancel = actionButton('取消', () => dialog.close());
  const submitLabel = type === 'deal' ? '确认登记' : type === 'manual' ? '添加客资' : '保存';
  const submit = element('button', submitLabel, 'action primary');
  submit.type = 'submit';
  const alert = element('p', '', 'form-error');
  alert.setAttribute('role', 'alert');
  const read = editFields(type, controls, card, suggestion, submit);
  actions.append(cancel, submit);
  form.append(controls, alert, actions);
  dialog.append(element('h2', title), form);
  document.body.append(dialog);
  const close = () => { if (dialog.open) dialog.close(); };
  signal.addEventListener('abort', close, { once: true });
  dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); }, { once: true });
  dialog.addEventListener('cancel', event => { if (submit.disabled) event.preventDefault(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled || signal.aborted || !dialog.open) return;
    alert.textContent = '';
    try {
      const data = read();
      controls.disabled = cancel.disabled = submit.disabled = true;
      if (type === 'manual') submit.textContent = '添加中…';
      await save(data, close);
      close();
    } catch (error) {
      if (!signal.aborted) alert.textContent = type === 'deal' && ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(error.code)
        ? error.message + ' 登记结果未确认，请保留此表单并重试。' : error.message;
    } finally {
      if (type === 'manual') submit.textContent = submitLabel;
      controls.disabled = cancel.disabled = submit.disabled = false;
    }
  });
  dialog.showModal();
}
