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

const iconSvgNs = 'http://www.w3.org/2000/svg';
const uiIconPaths = Object.freeze({
  menu: ['M4 6h16M4 12h16M4 18h16'],
  office: ['M4 21V5l10-2v18M14 8l6 2v11M2 21h20M8 8h2M8 12h2M8 16h2'],
  location: ['M12 22s7-7 7-12a7 7 0 1 0-14 0c0 5 7 12 7 12Z','M12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 1 0 0 5Z'],
  people: ['M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z','M2 21v-1a6 6 0 0 1 6-5h2a6 6 0 0 1 6 5v1M16 4a4 4 0 0 1 0 8M17 15a6 6 0 0 1 5 6'],
  info: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20','M12 11v5m0-9v.5'],
  calendar: ['M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z','M8 3v4M16 3v4M3 10h18M8 15l2 2 5-4'],
  more: ['M5 12h.1M12 12h.1M19 12h.1','M5 11.6v.8M12 11.6v.8M19 11.6v.8'],
  calendarClock: ['M20 10V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6M7 2v4M16 2v4M3 9h17','M18 22a5 5 0 1 1 0-10 5 5 0 1 1 0 10Z','M18 15v2l1.5 1'],
  drawer: ['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z','M14 4v16'],
  paper: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z','M14 3v6h6M8 13h8M8 17h6'],
  call: ['M8 3H5a2 2 0 0 0-2 2c0 8 8 16 16 16a2 2 0 0 0 2-2v-3l-5-2-2 2a17 17 0 0 1-6-6l2-2Z','M15 4a6 6 0 0 1 5 5M15 8l1 1'],
  message: ['M4 18a9 9 0 1 1 4 2L3 21Z'],
  clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z','M12 7v5l3 2'],
  quote: ['M4 6h6v6l-4 5M14 6h6v6l-4 5'],
  lock: ['M7 10V7a5 5 0 0 1 10 0v3','M5 10h14v11H5Z','M12 14v3'],
  picture: ['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z','M3 17l6-6 4 4 3-3 5 5M16 8h.5'],
  chev: ['m9 6 6 6-6 6'],
  auto: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', 'M12 3v18'],
  moon: ['M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z'],
  sun: ['M12 4V2', 'M12 22v-2', 'M4.93 4.93 3.51 3.51', 'M20.49 20.49l-1.42-1.42', 'M2 12h2', 'M20 12h2', 'M4.93 19.07l-1.42 1.42', 'M20.49 3.51l-1.42 1.42', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z'],
  eye: ['M2.2 12S5.8 5.5 12 5.5 21.8 12 21.8 12 18.2 18.5 12 18.5 2.2 12 2.2 12Z', 'M12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6Z'],
  bolt: ['M13 2 4.5 13.5H12L11 22l8.5-11.5H12L13 2Z'],
  camera: ['M4 8.5A2.5 2.5 0 0 1 6.5 6h2l1.2-2h4.6l1.2 2h2A2.5 2.5 0 0 1 20 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5v-9Z', 'M12 10a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4Z'],
  mic: ['M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z', 'M19 11a7 7 0 0 1-14 0', 'M12 18v3', 'M8.5 21h7'],
  sparkles: ['M12 3l1.7 4.7L18.5 9.5l-4.8 1.8L12 16l-1.7-4.7-4.8-1.8 4.8-1.8L12 3Z', 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z'],
  sparkle: ['M12 3l1.7 4.7L18.5 9.5l-4.8 1.8L12 16l-1.7-4.7-4.8-1.8 4.8-1.8L12 3Z'],
  briefcase: ['M3 8.5A2.5 2.5 0 0 1 5.5 6h13A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-9Z', 'M8.5 6V4.5A1.5 1.5 0 0 1 10 3h4a1.5 1.5 0 0 1 1.5 1.5V6'],
  shield: ['M12 3 5 6v5.5c0 4.6 3 8.1 7 9.5 4-1.4 7-4.9 7-9.5V6l-7-3Z'],
  sliders: ['M4 7h10', 'M18 7h2', 'M14 5v4', 'M4 17h4', 'M12 17h8', 'M8 15v4'],
  edit: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z'],
  undo: ['M9 14 4 9l5-5', 'M20 20v-7a4 4 0 0 0-4-4H4'],
  check: ['M5 12.5 9.5 17 19 7.5'],
  x: ['M6 6l12 12', 'M18 6 6 18'],
  arrowRight: ['M5 12h14', 'M13 6l6 6-6 6'],
  copy: ['M9 9h10v10H9V9Z', 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1'],
  tag: ['M4 10.5V5a1 1 0 0 1 1-1h5.5l8.8 8.8a1.5 1.5 0 0 1 0 2.1l-4.4 4.4a1.5 1.5 0 0 1-2.1 0L4 10.5Z', 'M8.2 8.2h.01'],
  plus: ['M12 5v14', 'M5 12h14'],
  refresh: ['M20 12a8 8 0 1 1-2.3-5.6', 'M20 4v5h-5'],
  alert: ['M12 3 2.8 19a1.2 1.2 0 0 0 1 1.8h16.4a1.2 1.2 0 0 0 1-1.8L12 3Z', 'M12 9.5v4.5', 'M12 17h.01'],
});

export function iconSvg(name, size = 15) {
  const create = tag => typeof document.createElementNS === 'function'
    ? document.createElementNS(iconSvgNs, tag)
    : document.createElement(tag);
  const svg = create('svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ui-icon');
  for (const d of uiIconPaths[name] || uiIconPaths.auto) {
    const path = create('path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

const themeStorageKey = 'dsh_mobile_theme_v2';
const themeModes = ['light', 'dark'];
const themeMeta = Object.freeze({
  light: { icon: 'moon', label: '深色' },
  dark: { icon: 'sun', label: '浅色' },
});

export function getThemeMode() {
  try {
    const saved = localStorage.getItem(themeStorageKey);
    return themeModes.includes(saved) ? saved : 'light';
  } catch {
    return 'light';
  }
}

export function applyTheme(defaultMode = 'light') {
  const pref = getThemeMode();
  const effective = pref === 'dark' ? 'dark' : (defaultMode === 'dark' ? 'dark' : 'light');
  const root = document.documentElement;
  if (root?.dataset) root.dataset.theme = effective;
  return pref;
}

export function themeToggleButton(defaultMode = 'light') {
  const button = element('button', undefined, 'action quiet theme-toggle');
  button.type = 'button';
  button.setAttribute('aria-label', '切换外观主题');
  const syncLabel = mode => {
    const meta = themeMeta[mode] || themeMeta.light;
    button.replaceChildren(iconSvg(meta.icon, 13), element('span', meta.label));
  };
  syncLabel(applyTheme(defaultMode));
  button.addEventListener('click', () => {
    const current = getThemeMode();
    const next = current === 'light' ? 'dark' : 'light';
    try { localStorage.setItem(themeStorageKey, next); } catch { /* 存储受限时只更新本次视图 */ }
    applyTheme(next);
    syncLabel(next);
  });
  return button;
}

export function topBar(title, back, options = {}) {
  const header = element('header');
  const bar = element('div', undefined, 'top-bar');
  if (back) bar.append(actionButton('返回', back));
  bar.append(element('span', title, 'brand'));
  const tools = element('div', undefined, 'top-bar-tools');
  if (Array.isArray(options.actions) && options.actions.length) tools.append(...options.actions);
  tools.append(themeToggleButton(options.defaultTheme || 'light'));
  bar.append(tools);
  header.append(bar);
  return header;
}

export function readOnlyBanner({ label = '', backHref = '', backLabel = '返回老板看板', onBack } = {}) {
  const banner = element('div', undefined, 'readonly-banner');
  const copy = element('span', undefined, 'readonly-copy');
  copy.append(iconSvg('eye', 14), element('span', '老板只读视角' + (label ? ' · ' + label : '')));
  banner.append(copy);
  if (onBack) {
    const back = actionButton(backLabel, onBack);
    back.classList.add('readonly-back');
    banner.append(back);
  } else if (backHref) {
    const link = actionLink(backLabel, backHref);
    link.classList.add('readonly-back');
    banner.append(link);
  }
  return banner;
}

export function bossBottomDock(activeTab, navigate) {
  const nav = element('nav', undefined, 'boss-dock');
  nav.setAttribute('aria-label', '老板导航');
  const items = [
    { key: 'boss', label: '老板看板', icon: 'sparkle', href: '/sales/m/boss' },
    { key: 'workbench', label: '销售工作台', icon: 'briefcase', href: '/sales/m/?from=boss&view=workbench' },
    { key: 'redline', label: '红线处置', icon: 'shield', href: '/sales/m/redline' },
  ];
  for (const item of items) {
    const link = element('a', undefined, 'boss-dock-btn');
    link.href = item.href;
    if (activeTab === item.key) link.setAttribute('aria-current', 'page');
    link.append(iconSvg(item.icon, 16), element('span', item.label));
    if (typeof navigate === 'function') {
      link.addEventListener('click', event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        navigate(item.href);
      });
    }
    nav.append(link);
  }
  return nav;
}

export function emptyState(title, detail) {
  const main = element('main');
  main.append(element('h1', title));
  if (detail) main.append(element('p', detail));
  return main;
}

export function loading(text = '加载中…') {
  const state = element('main',undefined,'mobile-load');
  const title = element('h1');
  title.append(element('i',undefined,'mobile-spinner'),element('span',text));
  state.append(title);
  const preview = element('div',undefined,'mobile-load-preview');
  preview.setAttribute('aria-hidden','true');
  for (let i=0; i<3; i++) preview.append(element('i'));
  state.append(preview);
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
