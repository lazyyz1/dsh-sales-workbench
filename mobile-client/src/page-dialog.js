// 页内确认、提示和输入弹层，电脑端与手机端共用。企微和内嵌窗口会拦掉浏览器自带弹窗，因此不再使用。
export function pageDialog(message, { title = '', input = false, notice = false, allowEmpty = false, value = '', maxLength = 0,
  okLabel = '', cancelLabel = '取消', signal } = {}) {
  const dismissed = input ? null : false;
  if (signal?.aborted) return Promise.resolve(dismissed);
  return new Promise(resolve => {
    const make = (tag, text, cls) => {
      const node = document.createElement(tag);
      if (text) node.textContent = text;
      if (cls) node.className = cls;
      return node;
    };
    const dialog = make('dialog', null, 'page-dialog');
    dialog.setAttribute('aria-label', title || (notice ? '提示' : input ? '请填写' : '请确认'));
    dialog.append(make('style', pageDialogStyles()));
    if (title) dialog.append(make('strong', title, 'pd-title'));
    dialog.append(make('p', message, 'pd-text'));
    let done = false;
    const finish = result => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', leave);
      if (dialog.open) dialog.close?.();
      dialog.remove();
      resolve(result);
    };
    const leave = () => finish(dismissed);
    let field = null, problem = null;
    const accept = () => {
      if (!input) return finish(true);
      const text = field.value.trim();
      if (!text && !allowEmpty) {
        problem.textContent = '内容不能为空';
        field.focus();
        return;
      }
      finish(text);
    };
    if (input) {
      field = make('input', null, 'pd-input');
      field.type = 'text';
      field.value = value;
      if (maxLength) field.maxLength = maxLength;
      field.setAttribute('aria-label', message);
      field.onkeydown = event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        accept();
      };
      problem = make('small', null, 'pd-problem');
      problem.setAttribute('role', 'alert');
      dialog.append(field, problem);
    }
    const choice = (label, run, cls) => {
      const node = make('button', label, cls);
      node.type = 'button';
      node.onclick = event => { event?.stopPropagation?.(); run(); };
      return node;
    };
    const actions = make('div', null, 'pd-actions');
    const ok = choice(okLabel || (notice ? '知道了' : '确定'), accept, 'pd-ok');
    if (!notice) actions.append(choice(cancelLabel, leave, 'pd-cancel'));
    actions.append(ok);
    dialog.append(actions);
    dialog.addEventListener('cancel', event => { event.preventDefault(); leave(); });
    dialog.addEventListener('close', leave);
    signal?.addEventListener('abort', leave, { once: true });
    (document.querySelector('.sales-native') || document.body).append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    (field || ok).focus();
  });
}

export function pageConfirm(message, options) {
  return pageDialog(message, options);
}

export function pageAlert(message, options) {
  return pageDialog(message, { ...options, notice: true });
}

export function pagePrompt(message, value, options) {
  return pageDialog(message, { ...options, input: true, value });
}

function pageDialogStyles() {
  return `
dialog.page-dialog{box-sizing:border-box;width:min(400px,calc(100vw - 40px));max-height:85dvh;margin:auto;padding:18px;overflow:auto;
  border:1px solid var(--line-strong,#d5dae3);border-radius:14px;background:var(--bg,#fff);color:var(--ink,#111318);
  box-shadow:0 20px 56px rgba(17,19,24,.18);font:14px/1.65 var(--font,system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif)}
dialog.page-dialog::backdrop{background:rgba(17,19,24,.32)}
.page-dialog .pd-title{display:block;margin:0 0 8px;font-size:15px;font-weight:600}
.page-dialog .pd-text{margin:0 0 14px;color:inherit;font-size:14px;white-space:pre-line;overflow-wrap:anywhere}
.page-dialog .pd-input{box-sizing:border-box;width:100%;height:38px;padding:0 10px;border:1px solid var(--line-strong,#d5dae3);border-radius:8px;
  background:var(--bg,#fff);color:inherit;font:inherit;font-size:16px}
.page-dialog .pd-problem{display:block;min-height:20px;margin-bottom:6px;color:var(--red,#e5484d);font-size:12px}
.page-dialog .pd-actions{display:flex;justify-content:flex-end;gap:8px}
.page-dialog .pd-actions button{min-height:36px;padding:0 14px;border:1px solid var(--line-strong,#d5dae3);border-radius:8px;
  background:var(--bg,#fff);color:inherit;font:inherit;font-size:13px;cursor:pointer}
.page-dialog .pd-actions .pd-ok{border-color:var(--cta-bg,#111318);background:var(--cta-bg,#111318);color:var(--cta-fg,#fff)}
@media(pointer:coarse){.page-dialog .pd-actions button{min-height:42px}}
`;
}
