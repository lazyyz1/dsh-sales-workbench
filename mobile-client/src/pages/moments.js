import { copyDraftText, draftLength, momentScenes, momentsError, momentsFields } from '../draft-logic.js';
import { actionButton, choiceSelect, element, emptyState, toast } from '../ui.js';

function momentResult(result, signal) {
  const section = element('section');
  section.append(element('h2', '生成结果'));
  if (result.knowledgeStatus !== 'matched') section.append(element('p', '未匹配到知识库，文案为通用版本', 'coverage'));
  const references = new Map(result.knowledge.map(item => [item.ref, item]));
  for (const draft of result.drafts) {
    const card = element('article', undefined, 'detail-card');
    const content = element('p', draft.text, 'draft-text');
    const copy = actionButton('复制', async () => {
      const status = await copyDraftText(draft.text, navigator.clipboard, () => {
        if (signal.aborted || !content.isConnected) return;
        const range = document.createRange();
        range.selectNodeContents(content);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      });
      if (!signal.aborted && content.isConnected) toast(status === 'copied' ? '已复制文案' : '已选中文案，请长按复制');
    });
    card.append(element('h3', draft.style), content, copy);
    if (draft.refs.length) {
      const refs = element('ul', undefined, 'knowledge-refs');
      for (const ref of draft.refs) {
        const source = references.get(ref);
        if (!source) continue;
        const li = element('li');
        const name = ref + ' · ' + source.title;
        let url;
        try { url = new URL(source.url); } catch { /* 缺少有效链接时保留出处文字。 */ }
        if (url && ['https:', 'http:'].includes(url.protocol)) {
          const link = element('a', name);
          Object.assign(link, { href: url.href, target: '_blank', rel: 'noopener noreferrer' });
          li.append(link);
        } else li.textContent = name;
        refs.append(li);
      }
      card.append(element('h4', '引用知识'), refs);
    }
    section.append(card);
  }
  return section;
}

export function momentsPage({ request, signal, show, back }) {
  const main = emptyState('朋友圈文案');
  main.className = 'crm-page';
  const backButton = actionButton('回客户列表', back);
  backButton.classList.add('page-back');
  main.prepend(backButton);
  const form = element('form', undefined, 'draft-form detail-card');
  const fields = element('fieldset');
  function labeled(label, control) {
    const row = element('label', label);
    row.append(control);
    fields.append(row);
    return row;
  }
  const scene = choiceSelect(momentScenes, '', '请选择场景');
  scene.required = true;
  labeled('场景', scene);
  const styleGroup = element('fieldset', undefined, 'style-options');
  styleGroup.append(element('legend', '风格（选填，最多 3 种）'));
  const presets = ['自然', '简洁'].map(style => {
    const label = element('label');
    const input = element('input');
    Object.assign(input, { type: 'checkbox', value: style });
    label.append(input, document.createTextNode(style));
    styleGroup.append(label);
    return input;
  });
  fields.append(styleGroup);
  const styles = element('input');
  labeled('自定义风格（多项用顿号分隔）', styles);
  const product = element('input');
  labeled('产品编号（选填）', product);
  const extra = element('textarea');
  const count = element('small', '0/500 字');
  extra.addEventListener('input', () => { count.textContent = draftLength(extra.value) + '/500 字'; });
  labeled('补充说明（选填）', extra).append(count);
  const status = element('p');
  status.setAttribute('role', 'status');
  const generate = element('button', '生成文案', 'action primary');
  generate.type = 'submit';
  const results = element('div');
  form.append(fields, status, generate);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (generate.disabled) return;
    let locked = false;
    try {
      const chosen = presets.filter(input => input.checked).map(input => input.value);
      const custom = styles.value.split('、').map(value => value.trim()).filter(Boolean);
      const json = momentsFields(scene.value, [...new Set([...chosen, ...custom])], product.value, extra.value);
      fields.disabled = generate.disabled = true;
      generate.textContent = '生成中…';
      status.textContent = '正在生成，最多约 30 秒';
      results.replaceChildren();
      // 服务端 30 秒包含检索和生成，额外留出接收超时回执的时间。
      const result = await request('/moments/draft', { method: 'POST', json, signal, timeoutMs: 35000 });
      if (signal.aborted) return;
      results.replaceChildren(momentResult(result, signal));
      status.textContent = '已生成 ' + result.drafts.length + ' 条文案';
      generate.textContent = '重新生成';
    } catch (error) {
      if (signal.aborted) return;
      const action = momentsError(error);
      locked = action.disabled;
      status.textContent = action.message;
      generate.textContent = action.retry ? '重试生成' : '生成文案';
    } finally {
      fields.disabled = false;
      generate.disabled = locked;
    }
  });
  main.append(form, results);
  show(main);
  window.scrollTo(0, 0);
}
