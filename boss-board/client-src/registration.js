    if (standaloneMode) return { BossBoardApp, viewRegistry };

    return {
      inject: ['slots'],
      apply(ctx) {
        let layout;
        let ready = false;
        const activate = () => {
          if (!ready || !layout) return;
          const params = new URLSearchParams(window.location.search);
          if (params.has('sales-entry') || (params.has('panel') && params.get('panel') !== panelId)) return;
          const hVal = window.location.hash || '';
          if (hVal === '#boss-board' || hVal === '#sales-boss-board' || hVal.startsWith('#boss-board?')) {
            layout.selectPanel(panelId);
          }
        };

        ctx.slots.inject('main', () => {
          const dispose = ctx.slots.register({ name: 'main', key: panelId }, () => h(BossBoardApp, {}));
          ready = true;
          queueMicrotask(activate);
          return () => { ready = false; dispose(); };
        });

        ctx.slots.inject('sidebar.panellist', () => {
          const remove = ctx.slots.register({
            name: 'sidebar.panellist',
            id: panelId,
            order: 2,
            label: () => '老板看板',
          }, SidebarIcon);
          return () => { remove(); };
        });

        ctx.inject(['layout'], scope => {
          layout = scope.layout;
          queueMicrotask(activate);
          window.addEventListener('hashchange', activate);
          return () => window.removeEventListener('hashchange', activate);
        });
      },
    };
  },
};

const registerStandalone = window[Symbol.for('dsh-boss-board.standalone-view')];
if (typeof registerStandalone === 'function') registerStandalone(bundle.factory);
else window.__ModuleLoader__.load(bundle);
})();
