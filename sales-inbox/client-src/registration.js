    function TeamSalesPanel() {
      const route = () => {
        const hash = window.location.hash;
        return hash === '#sales-workspace' || reportHashes.includes(hash) ? hash : '';
      };
      const [hash, setHash] = useState(route);
      const [mode, setMode] = useState('');
      useEffect(() => {
        const controller = new AbortController();
        const update = () => setHash(route());
        window.addEventListener('hashchange', update);
        fetch('/api/sales/entry-mode', { signal: controller.signal })
          .then(response => {
            if (!response.ok) throw new Error();
            return response.json();
          })
          .then(result => { if (!controller.signal.aborted) setMode(result.mode); })
          .catch(() => { if (!controller.signal.aborted) setMode('unavailable'); });
        return () => { controller.abort(); window.removeEventListener('hashchange', update); };
      }, []);
      if (mode !== 'team') return caption(mode ? '暂时无法打开团队工作台' : '正在打开团队工作台…');
      const setup = !hash && new URLSearchParams(window.location.search).get('sales-entry') === 'setup';
      return h('iframe', { title: '团队销售工作台', src: '/sales/team?desktop=1' + (setup ? '&setup=1' : '') + hash,
        style: { width: '100%', height: '100%', minHeight: '600px', border: 0, display: 'block' } });
    }

    if (teamMode) return { SalesPanel };
    return {
      inject: ['slots'],
      apply(ctx) {
        let layout;
        let ready = false;
        const navigate = panel => layout?.selectPanel(panel);
        const activateLink = () => {
          if (!ready || !layout) return;
          // 退役入口的旧书签统一落到真实客户工作台。
          if (['#sales', '#sales-feishu', '#sales-feishu-sync'].includes(window.location.hash)) {
            window.location.hash = '#sales-mine';
            navigate(mine);
          }
          if (window.location.hash === '#sales-mine') navigate(mine);
          if (window.location.hash === '#sales-workspace') navigate(mine);
          if (reportHashes.includes(window.location.hash)) navigate(mine);
          if (window.location.hash === '#sales-archive') navigate(archive);
          if (window.location.hash === '#sales-conn') navigate(conn);
          if (!window.location.hash && new URLSearchParams(window.location.search).has('sales-entry')) navigate(mine);
        };

        ctx.slots.inject('main', () => {
          const unregister = [ctx.slots.register({ name: 'main', key: mine },
            () => h(TeamSalesPanel, {}))];
          unregister.push(ctx.slots.register({ name: 'main', key: archive }, () => h(ArchivePanel, {})));
          unregister.push(ctx.slots.register({ name: 'main', key: conn }, () => h(ConnPanel, {})));
          ready = true;
          queueMicrotask(activateLink);
          return () => { ready = false; unregister.forEach(dispose => dispose()); };
        });
        ctx.slots.inject('sidebar.panellist', () => {
          const removeMine = ctx.slots.register({
            name: 'sidebar.panellist', id: mine, order: 0, label: () => '我的客户',
          }, peopleIcon);
          const removeArchive = ctx.slots.register({
            name: 'sidebar.panellist', id: archive, order: 1, label: () => '企微归档',
          }, archiveIcon);
          // 「连接状态」不再占侧栏：设置页「企微 / WeCom」已有完整状态块 + 一键连接。
          // 想看链路细节去那里，销售侧栏只保留客户和企微归档入口。
          const removeConn = () => {};
          return () => { removeConn(); removeArchive(); removeMine(); };
        });
        // 设置页：DSH 设置里的「企微 / WeCom」分组
        ctx.slots.inject('settings.section', () => ctx.slots.register(
          { name: 'settings.section', id: 'sales-wecom', order: 61, label: () => '企微 / WeCom' }, WeComSettings));
        ctx.slots.inject('settings.section', () => ctx.slots.register(
          { name: 'settings.section', id: 'sales-team-accounts', order: 62, label: () => '销售账号' }, SalesAccountsPanel));
        // 悬浮状态卡已并入设置页（「企微 / WeCom」里的连接状态块），主页不再常驻显示
        // ctx.slots.inject('shell.overlay', () => ctx.slots.register(
        //   { name: 'shell.overlay', id: 'sales-overlay', order: 20 }, SalesOverlay));
        ctx.inject(['layout'], scope => {
          layout = scope.layout;
          queueMicrotask(activateLink);
          window.addEventListener('hashchange', activateLink);
          return () => window.removeEventListener('hashchange', activateLink);
        });
      },
    };
  },
};
const registerTeamView = window[Symbol.for('dsh-sales-inbox.team-view')];
if (typeof registerTeamView === 'function') registerTeamView(bundle.factory);
else window.__ModuleLoader__.load(bundle);
})();


