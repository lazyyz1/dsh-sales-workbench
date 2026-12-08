export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function actionLink(text, href, primary = false) {
  const link = element('a', text, primary ? 'action primary' : 'action');
  link.href = href;
  return link;
}

export function choiceSelect(labels, value, placeholder) {
  const select = element('select');
  if (placeholder) select.add(new Option(placeholder, ''));
  for (const [key, label] of Object.entries(labels)) select.add(new Option(label, key));
  select.value = value || '';
  return select;
}

export function actionButton(text, onClick) {
  const button = element('button', text, 'action');
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

export function topBar(title, back) {
  const header = element('header');
  const bar = element('div', undefined, 'top-bar');
  if (back) bar.append(actionButton('返回', back));
  bar.append(element('span', title, 'brand'));
  header.append(bar);
  return header;
}

export function emptyState(title, detail) {
  const main = element('main');
  main.append(element('h1', title));
  if (detail) main.append(element('p', detail));
  return main;
}

export function loading(text = '加载中…') {
  const state = emptyState(text);
  state.setAttribute('role', 'status');
  state.setAttribute('aria-busy', 'true');
  return state;
}

let toastTimer;
export function toast(message) {
  const notice = document.getElementById('notice');
  notice.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { notice.textContent = ''; }, 4500);
}

export function bottomBar(...actions) {
  const footer = element('footer');
  const group = element('div', undefined, 'actions');
  group.append(...actions);
  footer.append(group);
  return footer;
}

export function confirmDialog(question) {
  const dialog = element('dialog');
  dialog.setAttribute('aria-label', question);
  const cancel = actionButton('取消', () => dialog.close());
  const confirm = actionButton('确认', () => dialog.close('confirm'));
  dialog.append(element('p', question), cancel, confirm);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'confirm');
    }, { once: true });
    dialog.showModal();
  });
}

export function pageBack(label, back) {
  const button = actionButton(label, back);
  button.classList.add('page-back');
  return button;
}

export function detailRow(label, value, action) {
  const row = element('div', undefined, 'detail-row');
  const data = element('dd');
  data.append(element('span', value));
  if (action) data.append(action);
  row.append(element('dt', label), data);
  return row;
}
