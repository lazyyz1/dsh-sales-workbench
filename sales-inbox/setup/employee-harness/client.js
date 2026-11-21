window.__ModuleLoader__.load({
  id: 'dsh-sales-inbox',
  factory(require) {
    const { createElement: h } = require('react');
    const panel = 'sales-employee';
    const open = () => {
      const icon = h('svg', { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': true },
      h('rect', { x: 3, y: 6, width: 18, height: 14, rx: 3 }),
      h('path', { d: 'M8 6V4h8v2M3 11h18M10 11v3h4v-3' }));
      return icon;
    };
    function SalesPanel() {
      return h('iframe', {
        title: '销售接入和我的客户',
        src: '/sales/team?setup=1&desktop=1',
        style: { width: '100%', height: '100%', minHeight: '580px', border: 0, display: 'block' },
      });
    }
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel }, SalesPanel));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: panel, order: 0, label: () => '销售接入',
        }, open));
        ctx.inject(['layout'], scope => {
          function selectFromAddress() {
            if (location.hash === '#sales-employee') scope.layout.selectPanel(panel);
          }
          queueMicrotask(selectFromAddress);
          window.addEventListener('hashchange', selectFromAddress);
          return () => window.removeEventListener('hashchange', selectFromAddress);
        });
      },
    };
  },
});
