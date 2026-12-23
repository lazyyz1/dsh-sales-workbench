window.__ModuleLoader__.load({
  id: 'dsh-office-external-panels',
  factory() {
    const { entries, storageKey } = __OFFICE_EXTERNAL_PANEL_CONFIG__;
    const byId = new Map(entries.map(item => [item.id, item]));
    const allowedHref = href => typeof href === 'string' && href.startsWith('/') && !href.startsWith('//') && !href.includes('\\');

    function SidebarIcon() {
      const React = window.React;
      if (!React || typeof React.createElement !== 'function') return null;
      return React.createElement(
        'svg',
        {
          width: 16,
          height: 16,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.75,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        React.createElement('rect', { x: 3, y: 5, width: 18, height: 14, rx: 2 }),
        React.createElement('polygon', { points: '10,9 15,12 10,15', fill: 'currentColor', stroke: 'none' }),
      );
    }

    function RedirectView({ href, label }) {
      const React = window.React;
      if (React && typeof React.useEffect === 'function') {
        React.useEffect(() => {
          if (allowedHref(href)) window.location.assign(href);
        }, [href]);
      } else if (allowedHref(href)) {
        window.location.assign(href);
      }
      if (!React || typeof React.createElement !== 'function') return null;
      return React.createElement(
        'div',
        { style: { padding: '32px', color: 'var(--dsw-alias-label-secondary, #555)', fontSize: '14px' } },
        '正在前往 ' + label + '…',
      );
    }

    return {
      inject: ['layout', 'slots'],
      apply(ctx) {
        const cleanups = [];
        for (const item of entries) {
          if (!allowedHref(item.href)) continue;
          cleanups.push(ctx.slots.inject('sidebar.panellist', () => {
            const remove = ctx.slots.register({
              name: 'sidebar.panellist',
              id: item.id,
              order: item.order,
              label: () => item.label,
            }, SidebarIcon);
            return () => remove();
          }));
          cleanups.push(ctx.slots.inject('main', () => {
            const dispose = ctx.slots.register({ name: 'main', key: item.id }, () => {
              const React = window.React;
              return React && typeof React.createElement === 'function'
                ? React.createElement(RedirectView, { href: item.href, label: item.label })
                : null;
            });
            return () => dispose();
          }));
        }

        // Top-level same-origin navigation on selection; never persist external panel in sessionStorage restore key.
        const stopPanel = ctx.layout.panelInfo.subscribe(() => {
          const active = ctx.layout.panelInfo.getSnapshot().activePanelId;
          const target = byId.get(active);
          if (!target || !allowedHref(target.href)) return;
          try {
            if (storageKey && sessionStorage.getItem(storageKey) === target.id) {
              sessionStorage.removeItem(storageKey);
            }
          } catch {}
          window.location.assign(target.href);
        });

        return () => {
          stopPanel();
          for (const fn of cleanups) {
            try { fn?.(); } catch {}
          }
        };
      },
    };
  },
});
