
    const SALES_SIDEBAR_NAV_KEY = Symbol.for('dsh-sales-inbox.sidebar-nav');
    const SALES_SIDEBAR_HOST_KEY = Symbol.for('dsh-sales-inbox.sidebar-host-active');
    const SALES_SIDEBAR_PENDING_KEY = Symbol.for('dsh-sales-inbox.sidebar-pending');

    function TeamSalesPanel() {
      const parseRoute = () => {
        const raw = window.location.hash || '';
        const qIndex = raw.indexOf('?');
        const baseHash = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
        const hashQuery = qIndex >= 0 ? new URLSearchParams(raw.slice(qIndex + 1)) : new URLSearchParams();
        const searchQuery = new URLSearchParams(window.location.search);
        const params = new URLSearchParams({ desktop: '1' });
        if (searchQuery.get('sales-entry') === 'setup') params.set('setup', '1');
        for (const key of ['customer', 'quality', 'bind', 'setup']) {
          const value = hashQuery.get(key) || searchQuery.get(key);
          if (value) params.set(key, value);
        }
        const normalizedBase = ['#sales', '#sales-archive', '#sales-workspace', '#sales-feishu', '#sales-feishu-sync'].includes(baseHash)
          ? '#sales-mine' : baseHash;
        const hash = salesSettingsHash(raw) || (normalizedBase === '#sales-mine' ? '' : (reportHashes.includes(normalizedBase) ? normalizedBase : ''));
        return '/sales/team?' + params.toString() + hash;
      };
      const [src, setSrc] = useState(parseRoute);
      const [mode, setMode] = useState('team');
      const iframeRef = useRef(null);
      const generationRef = useRef(0);
      const navStateRef = useRef({
        activeModule: 'customers',
        salesAccess: true,
        capabilities: { viewTeamDaily: false, viewTeamDealDetails: false, backfillAllDaily: false, qualityReview: false },
        badges: {},
      });
      const pendingNavRef = useRef(null);
      const inFlightNavRef = useRef(null);
      const seenLogoutRef = useRef(new Set());

      useEffect(() => {
        generationRef.current += 1;
        const currentGeneration = generationRef.current;
        const origin = window.location.origin;
        const dispatchSync = () => {
          try { window.dispatchEvent(new CustomEvent('dsh-sales-sidebar-sync')); } catch {}
        };
        const postToIframe = payload => {
          const target = iframeRef.current?.contentWindow;
          if (!target) return false;
          try {
            target.postMessage({ version: SALES_NAV_VERSION, ...payload }, origin);
            return true;
          } catch { return false; }
        };
        const sendHostAck = () => {
          postToIframe({
            type: 'SALES_HOST_ACK',
            generation: currentGeneration,
            submenuAvailable: Boolean(window[SALES_SIDEBAR_HOST_KEY]),
            activeModule: navStateRef.current.activeModule,
          });
        };
        const sendNavigate = (module, rawParams) => {
          if (!SALES_NAV_MODULES.includes(module)) return false;
          const params = sanitizeSalesNavParams(module, rawParams);
          const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID() : ('nav-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
          const message = { type: 'SALES_NAVIGATE', requestId, generation: currentGeneration, module, params };
          inFlightNavRef.current = { requestId, generation: currentGeneration, module };
          if (!postToIframe(message)) {
            pendingNavRef.current = { module, params };
            return false;
          }
          return true;
        };
        const broadcastLogout = () => {
          const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID() : ('out-' + Date.now());
          seenLogoutRef.current.add(requestId);
          postToIframe({ type: 'SALES_LOGOUT', requestId, generation: currentGeneration });
        };

        const bridge = {
          getState: () => ({ ...navStateRef.current }),
          navigate: sendNavigate,
          logout: broadcastLogout,
        };
        window[SALES_SIDEBAR_NAV_KEY] = bridge;
        if (window[SALES_SIDEBAR_PENDING_KEY]?.module) {
          pendingNavRef.current = window[SALES_SIDEBAR_PENDING_KEY];
          delete window[SALES_SIDEBAR_PENDING_KEY];
        }

        const onMessage = event => {
          if (event.origin !== origin) return;
          if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
          const msg = event.data;
          if (!msg || typeof msg !== 'object' || msg.version !== SALES_NAV_VERSION || typeof msg.type !== 'string') return;
          if (msg.type === 'SALES_READY' || msg.type === 'SALES_STATE_SYNC') {
            if (msg.type === 'SALES_STATE_SYNC' && Number.isSafeInteger(msg.generation) && msg.generation !== currentGeneration) return;
            const nextModule = SALES_NAV_MODULES.includes(msg.module) ? msg.module : navStateRef.current.activeModule;
            const nextCaps = normalizeSalesCapabilities({ capabilities: msg.capabilities }, { salesAccess: msg.salesAccess !== false });
            navStateRef.current = {
              activeModule: nextModule,
              salesAccess: msg.salesAccess !== false,
              capabilities: nextCaps,
              badges: msg.badges && typeof msg.badges === 'object' ? { ...msg.badges } : {},
            };
            dispatchSync();
            if (msg.type === 'SALES_READY') {
              sendHostAck();
              if (pendingNavRef.current) {
                const queued = pendingNavRef.current;
                pendingNavRef.current = null;
                sendNavigate(queued.module, queued.params);
              }
            }
            return;
          }
          if (msg.type === 'SALES_NAVIGATED') {
            if (msg.generation !== currentGeneration) return;
            const inflight = inFlightNavRef.current;
            if (!inflight || inflight.requestId !== msg.requestId || inflight.generation !== msg.generation) return;
            inFlightNavRef.current = null;
            if (msg.ok && SALES_NAV_MODULES.includes(msg.module)) {
              navStateRef.current = { ...navStateRef.current, activeModule: msg.module };
              dispatchSync();
            }
            return;
          }
          if (msg.type === 'SALES_LOGOUT') {
            if (typeof msg.requestId === 'string' && seenLogoutRef.current.has(msg.requestId)) return;
            if (typeof msg.requestId === 'string') seenLogoutRef.current.add(msg.requestId);
            navStateRef.current = {
              activeModule: 'customers',
              salesAccess: false,
              capabilities: { viewTeamDaily: false, viewTeamDealDetails: false, backfillAllDaily: false, qualityReview: false },
              badges: {},
            };
            dispatchSync();
          }
        };
        const onHostChange = () => sendHostAck();
        window.addEventListener('message', onMessage);
        window.addEventListener('dsh-sales-sidebar-host-change', onHostChange);
        return () => {
          generationRef.current += 1;
          inFlightNavRef.current = null;
          window.removeEventListener('message', onMessage);
          window.removeEventListener('dsh-sales-sidebar-host-change', onHostChange);
          if (window[SALES_SIDEBAR_NAV_KEY] === bridge) delete window[SALES_SIDEBAR_NAV_KEY];
        };
      }, [src]);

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
      return h('iframe', { ref: iframeRef, title: '团队销售工作台', src,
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
          if (['#sales', '#sales-archive', '#sales-feishu', '#sales-feishu-sync'].includes(baseHash)) {
            window.location.hash = '#sales-mine' + (queryIndex === -1 ? '' : rawHash.slice(queryIndex));
            navigate(mine);
            return;
          }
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
          ready = true;
          queueMicrotask(activateLink);
          return () => { ready = false; unregister.forEach(dispose => dispose()); };
        });
        ctx.slots.inject('sidebar.panellist', () => {
          // 每个部门插件只占侧栏一个入口（销售 / 人事 / …），部门内的页面用页内标签切换，方便以后合并。
          // 旧归档书签由 activateLink 引回客户工作台。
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
