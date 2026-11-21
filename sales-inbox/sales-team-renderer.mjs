import React from 'react';
import { createRoot } from 'react-dom/client';

let factoryPromise;

function loadFactory() {
  if (!factoryPromise) {
    factoryPromise = (async () => {
      const symbol = Symbol.for('dsh-sales-inbox.team-view');
      let factory;
      window[symbol] = value => { factory = value; };
      try {
        await import('/sales/team-static/workbench.js');
        if (typeof factory !== 'function') throw new Error('无法载入工作台组件');
        return factory;
      } finally {
        delete window[symbol];
      }
    })();
  }
  return factoryPromise;
}

export async function mountSalesWorkbench(node, data, { onLogout, onSessionExpired }) {
  const createSalesView = await loadFactory();
  const { SalesPanel } = createSalesView(name => {
    if (name !== 'react') throw new Error('无法加载工作台依赖 ' + name);
    return React;
  }, { team: true, onSessionExpired });
  const root = createRoot(node);
  root.render(React.createElement(SalesPanel, {
    view: 'sales-mine',
    initialData: {
      ...data, agents: [data.person], dailyAgents: [data.person],
      chatWorkspaceReady: true, gradeSuggestionReady: true,
    },
    onLogout,
  }));
  return () => root.unmount();
}
