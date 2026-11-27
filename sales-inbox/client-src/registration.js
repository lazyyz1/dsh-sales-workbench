
    function TeamSalesPanel() {
      const parseRoute = () => {
        const raw = window.location.hash || '';
        const qIndex = raw.indexOf('?');
        const baseHash = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
        const hashQuery = qIndex >= 0 ? new URLSearchParams(raw.slice(qIndex + 1)) : new URLSearchParams();
        const searchQuery = new URLSearchParams(window.location.search);
        const customer = hashQuery.get('customer') || searchQuery.get('customer') || '';
        const quality = hashQuery.get('quality') || searchQuery.get('quality') || '';
        const hash = baseHash === '#sales-workspace' || reportHashes.includes(baseHash) ? baseHash : '';
        return { hash, customer, quality };
      };
      const [nav, setNav] = useState(parseRoute);
      const [mode, setMode] = useState('');
      useEffect(() => {
        const controller = new AbortController();
        const update = () => setNav(parseRoute());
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
      const params = new URLSearchParams({ desktop: '1' });
      const setup = !nav.hash && !nav.customer && !nav.quality && new URLSearchParams(window.location.search).get('sales-entry') === 'setup';
      if (setup) params.set('setup', '1');
      if (nav.customer) params.set('customer', nav.customer);
      if (nav.quality) params.set('quality', nav.quality);
      return h('iframe', { title: '团队销售工作台', src: '/sales/team?' + params.toString() + nav.hash,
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
          const rawHash = window.location.hash || '';
          const baseHash = rawHash.includes('?') ? rawHash.slice(0, rawHash.indexOf('?')) : rawHash;
          // 退役入口的旧书签统一落到真实客户工作台。
          if (['#sales', '#sales-feishu', '#sales-feishu-sync'].includes(baseHash)) {
            window.location.hash = '#sales-mine';
            navigate(mine);
          }
          if (baseHash === '#sales-mine') navigate(mine);
          if (baseHash === '#sales-workspace') navigate(mine);
          if (reportHashes.includes(baseHash) && baseHash !== '#sales-boss-board') navigate(mine);
          if (baseHash === '#sales-archive') navigate(archive);
          if (baseHash === '#sales-conn') navigate(conn);
          if (!baseHash && new URLSearchParams(window.location.search).has('sales-entry')) navigate(mine);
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
          // 每个部门插件只占侧栏一个入口（销售 / 人事 / …），部门内的页面用页内标签切换，方便以后合并。
          // 企微归档仍可从 #sales-archive 打开；接入检查等管理功能放在页内「设置」和 Harness 设置弹窗里。
          const removeMine = ctx.slots.register({
            name: 'sidebar.panellist', id: mine, order: 0, label: () => '销售',
          }, salesIcon);
          return () => { removeMine(); };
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
