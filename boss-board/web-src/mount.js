// Use the same factory as the Harness plugin. No sample board or cached customer data here.
(() => {
  const root = document.getElementById('bb-app');
  const key = Symbol.for('dsh-boss-board.standalone-view');
  function failed() {
    delete window[key];
    const message = document.createElement('p');
    message.textContent = '看板组件加载失败，请刷新重试。';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.textContent = '刷新看板';
    retry.onclick = () => window.location.reload();
    root.replaceChildren(message, retry);
  }
  window[key] = factory => {
    delete window[key];
    try {
      const { BossBoardApp } = factory(() => window.React, { standalone: true });
      window.ReactDOM.createRoot(root).render(window.React.createElement(BossBoardApp, {}));
    } catch { failed(); }
  };
  const declared = document.querySelector('script[data-boss-board-client]');
  if (declared) {
    declared.addEventListener('error', failed, { once: true });
    declared.addEventListener('load', () => { if (window[key]) failed(); }, { once: true });
    return;
  }
  const client = document.createElement('script');
  client.src = '/boss-board-static/boss-board.js';
  client.onerror = failed;
  client.onload = () => { if (window[key]) failed(); };
  document.head.append(client);
})();
