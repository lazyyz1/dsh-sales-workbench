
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
        const directive = salesDirectiveParam(searchQuery);
        if (directive) return '/sales/team?desktop=1&directive=' + directive;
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
      const docSrc = src.split('#')[0];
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
      const navTimeoutRef = useRef(null);
      const iframeReadyRef = useRef(false);
      const loggedOutRef = useRef(false);
      const seenLogoutRef = useRef(new Set());

      useEffect(() => {
        generationRef.current += 1;
        const origin = window.location.origin;
        iframeReadyRef.current = false;
        // P0-02: 切 docSrc 时不提前清除 loggedOutRef，必须等新 iframe 文档实际触发 onLoad 才解除登出锁，彻底封死文档切换窗口
        const clearNavTimer = () => {
          if (navTimeoutRef.current) {
            clearTimeout(navTimeoutRef.current);
            navTimeoutRef.current = null;
          }
        };
        const resetSessionState = () => {
          // P0-02: 登出立即置已登出标记并递增宿主代次，彻底作废旧代次/零代次/缺失代次迟到的 READY 与 SYNC，直到 iframe 实际重载
          loggedOutRef.current = true;
          generationRef.current += 1;
          clearNavTimer();
          inFlightNavRef.current = null;
          pendingNavRef.current = null;
          iframeReadyRef.current = false;
          if (typeof window !== 'undefined' && window[SALES_SIDEBAR_PENDING_KEY]) {
            delete window[SALES_SIDEBAR_PENDING_KEY];
          }
          navStateRef.current = {
            activeModule: 'customers',
            salesAccess: false,
            capabilities: { viewTeamDaily: false, viewTeamDealDetails: false, backfillAllDaily: false, qualityReview: false },
            badges: {},
          };
        };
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
          if (!iframeReadyRef.current) return false;
          return postToIframe({
            type: 'SALES_HOST_ACK',
            generation: generationRef.current,
            submenuAvailable: Boolean(window[SALES_SIDEBAR_HOST_KEY]),
            activeModule: navStateRef.current.activeModule,
          });
        };
        const sendNavigate = (module, rawParams) => {
          if (!SALES_NAV_MODULES.includes(module)) return false;
          const validated = validateSalesNavParams(module, rawParams);
          if (!validated.ok) return false;
          const params = validated.params;
          // P1-01: iframe 未 READY 前只记录最后一次有效目标，不视为已投递；待 READY 后立即重发
          if (!iframeReadyRef.current) {
            pendingNavRef.current = { module, params };
            return true;
          }
          const gen = generationRef.current;
          const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID() : ('nav-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
          const message = { type: 'SALES_NAVIGATE', requestId, generation: gen, module, params };
          clearNavTimer();
          inFlightNavRef.current = { requestId, generation: gen, module };
          if (!postToIframe(message)) {
            inFlightNavRef.current = null;
            pendingNavRef.current = { module, params };
            return false;
          }
          navTimeoutRef.current = setTimeout(() => {
            if (inFlightNavRef.current?.requestId === requestId) {
              inFlightNavRef.current = null;
            }
            navTimeoutRef.current = null;
          }, 1500);
          return true;
        };
        const broadcastLogout = () => {
          const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID() : ('out-' + Date.now());
          seenLogoutRef.current.add(requestId);
          const wasReady = iframeReadyRef.current;
          const prevGen = generationRef.current;
          resetSessionState();
          dispatchSync();
          if (wasReady) postToIframe({ type: 'SALES_LOGOUT', requestId, generation: prevGen });
        };

        const bridge = {
          getState: () => ({ ...navStateRef.current }),
          navigate: sendNavigate,
          logout: broadcastLogout,
        };
        window[SALES_SIDEBAR_NAV_KEY] = bridge;
        if (window[SALES_SIDEBAR_PENDING_KEY]?.module) {
          const rawPending = window[SALES_SIDEBAR_PENDING_KEY];
          delete window[SALES_SIDEBAR_PENDING_KEY];
          const checked = validateSalesNavParams(rawPending.module, rawPending.params);
          if (SALES_NAV_MODULES.includes(rawPending.module) && checked.ok) {
            pendingNavRef.current = { module: rawPending.module, params: checked.params };
          }
        }

        const onMessage = event => {
          if (event.origin !== origin) return;
          if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
          const msg = event.data;
          if (!validateSalesNavEnvelope(msg)) return;
          const liveGen = generationRef.current;
          if (msg.type === 'SALES_READY') {
            // P0-02: 已登出状态下严禁接受任何迟到 READY（含 generation 缺失、0 或旧正整数），直到 iframe 重新加载（onLoad / docSrc 变更）
            if (loggedOutRef.current) return;
            const isInitial = msg.generation === undefined || msg.generation === 0;
            if (!isInitial && msg.generation !== liveGen) return;
            // P1-06: 未登出时，同址 window.location.reload()（如切换管理/销售视角）会发送新的初始 READY；递增代次并同步最新权限
            if (isInitial && iframeReadyRef.current) {
              generationRef.current += 1;
              clearNavTimer();
              inFlightNavRef.current = null;
            }
            const nextCaps = normalizeSalesCapabilities({ capabilities: msg.capabilities }, { salesAccess: msg.salesAccess === true });
            navStateRef.current = {
              activeModule: msg.module,
              salesAccess: msg.salesAccess === true,
              capabilities: nextCaps,
              badges: isPlainObj(msg.badges) ? { ...msg.badges } : {},
            };
            iframeReadyRef.current = true;
            dispatchSync();
            sendHostAck();
            if (pendingNavRef.current) {
              const queued = pendingNavRef.current;
              pendingNavRef.current = null;
              sendNavigate(queued.module, queued.params);
            }
            return;
          }
          if (msg.type === 'SALES_STATE_SYNC') {
            if (!iframeReadyRef.current || msg.generation !== liveGen) return;
            const nextCaps = normalizeSalesCapabilities({ capabilities: msg.capabilities }, { salesAccess: msg.salesAccess === true });
            navStateRef.current = {
              activeModule: msg.module,
              salesAccess: msg.salesAccess === true,
              capabilities: nextCaps,
              badges: isPlainObj(msg.badges) ? { ...msg.badges } : {},
            };
            dispatchSync();
            return;
          }
          if (msg.type === 'SALES_NAVIGATED') {
            if (!iframeReadyRef.current || msg.generation !== liveGen) return;
            const inflight = inFlightNavRef.current;
            if (!inflight || inflight.requestId !== msg.requestId || inflight.generation !== msg.generation) return;
            if (msg.ok && msg.module !== inflight.module) return;
            clearNavTimer();
            inFlightNavRef.current = null;
            if (msg.ok) {
              navStateRef.current = { ...navStateRef.current, activeModule: msg.module };
              dispatchSync();
            }
            return;
          }
          if (msg.type === 'SALES_LOGOUT') {
            if (!iframeReadyRef.current || msg.generation !== liveGen) return;
            if (seenLogoutRef.current.has(msg.requestId)) return;
            seenLogoutRef.current.add(msg.requestId);
            resetSessionState();
            dispatchSync();
          }
        };
        const onHostChange = () => sendHostAck();
        window.addEventListener('message', onMessage);
        window.addEventListener('dsh-sales-sidebar-host-change', onHostChange);
        return () => {
          generationRef.current += 1;
          clearNavTimer();
          inFlightNavRef.current = null;
          pendingNavRef.current = null;
          iframeReadyRef.current = false;
          window.removeEventListener('message', onMessage);
          window.removeEventListener('dsh-sales-sidebar-host-change', onHostChange);
          if (window[SALES_SIDEBAR_NAV_KEY] === bridge) delete window[SALES_SIDEBAR_NAV_KEY];
        };
      }, [docSrc]);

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
      return h('iframe', {
        ref: iframeRef,
        title: '团队销售工作台',
        src,
        onLoad: () => {
          if (loggedOutRef.current) {
            loggedOutRef.current = false;
            iframeReadyRef.current = false;
            generationRef.current += 1;
          }
        },
        style: { width: '100%', height: '100%', minHeight: '600px', border: 0, display: 'block' },
      });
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
              salesDirectiveParam(params) || params.has('sales-entry') || params.has('quality') || params.has('customer')) navigate(mine);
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
