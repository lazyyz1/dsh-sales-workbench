
    function TeamSalesPanel() {
      const parseRoute = () => {
        const raw = window.location.hash || '';
        const qIndex = raw.indexOf('?');
        const baseHash = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
        const hashQuery = qIndex >= 0 ? new URLSearchParams(raw.slice(qIndex + 1)) : new URLSearchParams();
        const searchQuery = new URLSearchParams(window.location.search);
        const params = new URLSearchParams({ desktop: '1' });
        if (searchQuery.get('sales-entry') === 'setup') params.set('setup', '1');
        for (const key of ['customer', 'quality', 'collectorPair', 'collector', 'connect', 'bind', 'device', 'firstResponse', 'followupRound', 'setup']) {
          const value = hashQuery.get(key) || searchQuery.get(key);
          if (value) params.set(key, value);
        }
        const hash = salesSettingsHash(raw) || (baseHash === '#sales-workspace' || reportHashes.includes(baseHash) ? baseHash : '');
        return '/sales/team?' + params.toString() + hash;
      };
      const [src, setSrc] = useState(parseRoute);
      const [mode, setMode] = useState('team');
      useEffect(() => {
        const controller = new AbortController();
        const update = () => setSrc(parseRoute());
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
      return h('iframe', { title: '团队销售工作台', src,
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
          const params = new URLSearchParams(window.location.search);
          if (!params.has('sales-entry') && params.has('panel') && !['sales-mine', 'sales-archive'].includes(params.get('panel'))) return;
          const rawHash = window.location.hash || '';
          const queryIndex = rawHash.indexOf('?');
          const baseHash = queryIndex === -1 ? rawHash : rawHash.slice(0, queryIndex);
          // 退役入口的旧书签统一落到真实客户工作台。
          if (['#sales', '#sales-feishu', '#sales-feishu-sync'].includes(baseHash)) {
            window.location.hash = '#sales-mine' + (queryIndex === -1 ? '' : rawHash.slice(queryIndex));
            navigate(mine);
            return;
          }
          if (baseHash === '#sales-archive') return navigate(archive);
          const settings = salesSettingsHash(rawHash);
          if (settings && baseHash !== '#sales-settings') {
            const query = new URLSearchParams(queryIndex === -1 ? '' : rawHash.slice(queryIndex + 1));
            query.set('section', new URLSearchParams(settings.split('?')[1]).get('section'));
            window.location.hash = '#sales-settings?' + query;
            return navigate(mine);
          }
          if (baseHash === '#sales-mine' || baseHash === '#sales-workspace' ||
              reportHashes.includes(baseHash) && baseHash !== '#sales-boss-board' ||
              params.has('sales-entry')) navigate(mine);
        };

        ctx.slots.inject('main', () => {
          const unregister = [ctx.slots.register({ name: 'main', key: mine },
            () => h(TeamSalesPanel, {}))];
          unregister.push(ctx.slots.register({ name: 'main', key: archive }, () => h(ArchivePanel, {})));
          ready = true;
          queueMicrotask(activateLink);
          return () => { ready = false; unregister.forEach(dispose => dispose()); };
        });
        ctx.slots.inject('sidebar.panellist', () => {
          // 每个部门插件只占侧栏一个入口（销售 / 人事 / …），部门内的页面用页内标签切换，方便以后合并。
          // 企微归档仍可从 #sales-archive 打开；接入检查等管理功能放在页内「设置」里。
          const removeMine = ctx.slots.register({
            name: 'sidebar.panellist', id: mine, order: 0, label: () => '销售',
          }, salesIcon);
          return () => { removeMine(); };
        });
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
