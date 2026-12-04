window.__ModuleLoader__.load({
  id: 'dsh-office-panels',
  factory() {
    const { panels, storageKey } = __OFFICE_PANEL_CONFIG__;
    const selection = () => {
      try { return sessionStorage.getItem(storageKey); } catch { return null; }
    };
    return {
      inject: ['layout', 'slots'],
      apply(ctx) {
        const params = new URLSearchParams(window.location.search);
        const explicit = params.get('panel');
        const requested = explicit?.startsWith('hr-') ? 'hr-workbench' :
          params.has('sales-entry') ? (window.location.hash === '#sales-archive' ? 'sales-archive' : 'sales-mine') : explicit;
        const target = panels.includes(requested) ? requested : null;
        const remembered = selection();
        let initialized = false;
        const restore = () => {
          if (initialized) return;
          const active = ctx.layout.panelInfo.getSnapshot().activePanelId;
          const next = target || (panels.includes(active) && active) || (panels.includes(remembered) && remembered) || panels[0];
          if (!next || !ctx.slots.entries('main').some(entry => entry.options.key === next)) return;
          initialized = true;
          if (!target && active === null && remembered === 'conversation') return;
          if (active !== next) ctx.layout.selectPanel(next);
        };
        const stopSlots = ctx.slots.subscribe('main', () => queueMicrotask(restore));
        const stopPanel = ctx.layout.panelInfo.subscribe(() => {
          if (!initialized) return;
          const active = ctx.layout.panelInfo.getSnapshot().activePanelId;
          if (active !== null && !panels.includes(active)) return;
          try { sessionStorage.setItem(storageKey, active ?? 'conversation'); } catch {}
        });
        queueMicrotask(restore);
        return () => { initialized = true; stopSlots(); stopPanel(); };
      },
    };
  },
});
