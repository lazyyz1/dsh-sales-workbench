    async function fetchBoardJson(url, signal, options = {}) {
      const timeout = AbortSignal.timeout(options.method === 'POST' ? 42000 : 20000);
      const response = await fetch(url, { ...options, signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
        cache:'no-store', headers: { accept: 'application/json', ...options.headers } });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || ((url.startsWith(brainPath + '/') || url.startsWith(directiveRoot)) && response.status !== 200)) {
        const hints = {
          UNSUPPORTED_MEDIA_TYPE: '提交格式不受支持，请使用 JSON。',
          UPSTREAM_UNAVAILABLE: '工作台服务暂不可用，请稍后重试。',
          BOSS_BRAIN_UNAVAILABLE: '老板大脑暂时不可用，请稍后再试。',
          BOSS_BRAIN_BUSY: '上一条提问还在处理中，请稍后再试。',
          DIRECTIVE_NOT_FOUND: '找不到这条交办，请刷新列表。',
          DIRECTIVE_VERSION_CONFLICT: '交办已更新，请刷新后再操作。',
          DIRECTIVE_INVALID_STATE: '当前交办状态不允许此操作。',
          DIRECTIVE_DND_BLOCKS_FOLLOWUP: '客户已设勿扰，只能交办内部核查。',
          DIRECTIVE_DND_ACK_REQUIRED: '请确认仅作内部核查，不对客联系。',
          DIRECTIVE_CHANNEL_BLOCKED: '此交办违反联系限制，请核对渠道和内容。',
          DIRECTIVE_RECEIPT_REQUIRED: '请填写 5 至 500 字的办理回执。',
          DIRECTIVE_ASSIGNEE_INVALID: '执行人的销售资格已变化，请重新选择。',
          DIRECTIVE_CONTEXT_INVALID: '客户归属、跟进范围或购买事项已变化，请重新核对。',
          IDEMPOTENCY_CONFLICT: '该请求标识已用于其他内容，请刷新后重试。',
          BOSS_BRAIN_RATE_LIMITED: '今日 AI 调用次数已达上限。',
          BOSS_BRAIN_PAUSED: '老板大脑的模型调用已暂停。',
        };
        const error = new Error((Object.hasOwn(hints, data?.code) && hints[data.code]) || data?.error || '老板看板暂时无法读取');
        error.status = response.status;
        error.payload = data;
        throw error;
      }
      return data;
    }

    function withoutSalesCohort(board) {
      return { ...board, departments: board.departments.map(dept => {
        if (dept.department !== 'sales') return dept;
        const { cohort, ...rest } = dept;
        return rest;
      }) };
    }

    // Beijing 22:00 is 14:00 UTC. A sleeping tab may receive yesterday's response after the cutoff.
    function cohortCutoff(board) {
      if (board.range !== 'today' || !board.departments.some(d => d.department === 'sales' && d.cohort !== undefined))
        return null;
      const at = Date.parse(board.asOf);
      if (!Number.isFinite(at)) return null;
      const end = new Date(at).setUTCHours(14, 0, 0, 0);
      return at < end ? end : end + 86400000;
    }

    function BossBoardApp({ onNavigate, onSessionExpired }) {
      const [range, setRange] = useState('today');
      const [selectedTab, setSelectedTab] = useState('');
      const brain = useBossBrain(selectedTab, setSelectedTab, onSessionExpired);
      const [board, setBoard] = useState(null);
      const [healthList, setHealthList] = useState([]);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [accessDenied, setAccessDenied] = useState(null);
      const [tick, setTick] = useState(0);
      const [healthOpen, setHealthOpen] = useState(false);
      const [receivedAt,setReceivedAt] = useState('');
      const [healthError,setHealthError] = useState('');
      const boardRequest = useRef(null);
      const healthRequest = useRef(null);
      const [viewTick, setViewTick] = useState(0);
      const [fallbackDepts, setFallbackDepts] = useState(() => new Set());
      const [theme, setTheme] = useState(() => {
        try {
          const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('dsh_boss_theme_v2') : '';
          return ['light', 'dark'].includes(saved) ? saved : 'light';
        } catch {
          return 'light';
        }
      });

      const cycleTheme = () => {
        setTheme(cur => {
          const next = cur === 'light' ? 'dark' : 'light';
          try { if (typeof localStorage !== 'undefined') localStorage.setItem('dsh_boss_theme_v2', next); } catch {}
          return next;
        });
      };
      const themeAttr = theme;

      useEffect(() => viewRegistry.subscribe(() => setViewTick(v => v + 1)), []);

      function clearSnapshot() {
        brain.suspend();
        boardRequest.current?.abort();
        healthRequest.current?.abort();
        bbMobileToken = null;
        setBoard(null);
        setHealthList([]);
        setHealthOpen(false);
        setReceivedAt('');
        setHealthError('');
      }

      function refreshBoard() {
        clearSnapshot();
        setLoading(true);
        setTick(v => v + 1);
      }

      useEffect(() => {
        // The office cookie may change in another tab or while this page is in the back/forward cache.
        const visibility = () => { if (document.hidden) clearSnapshot(); else refreshBoard(); };
        const restore = event => { if (event.persisted) refreshBoard(); };
        const logout = () => { brain.reset(); clearSnapshot(); };
        let channel;
        try {
          channel = new BroadcastChannel('dsh-office-session-v1');
          channel.onmessage = ({ data }) => {
            if (data?.type !== 'OFFICE_LOGOUT' || !Number.isFinite(data.at)) return;
            logout();
            if (!document.hidden) refreshBoard();
          };
        } catch { /* Visibility changes still force a fresh grant. */ }
        window.addEventListener('pagehide', logout);
        document.addEventListener('visibilitychange', visibility);
        window.addEventListener('pageshow', restore);
        return () => {
          channel?.close();
          window.removeEventListener('pagehide', logout);
          document.removeEventListener('visibilitychange', visibility);
          window.removeEventListener('pageshow', restore);
        };
      }, []);

      useEffect(() => {
        clearSnapshot();
        const controller = new AbortController();
        boardRequest.current = controller;
        let cutoffTimer;
        setLoading(true);
        setError('');
        fetchBoardJson('/api/boss-board/v1/board?range=' + range, controller.signal).then(async boardData => {
          if (controller.signal.aborted) return;
          if (!Array.isArray(boardData?.departments) || !boardData.period || boardData.range !== range)
            throw new Error('看板数据不完整，请重试。');
          const summary = boardData.boardSummaryOnly === true;
          if (summary) {
            brain.reset();
            boardData = withoutSalesCohort(boardData);
          }
          const healthData = summary ? null : await fetchBoardJson('/api/boss-board/v1/departments', controller.signal).catch(error => {
            if ([401,403].includes(error.status)) throw error;
            return null;
          });
          if (controller.signal.aborted) return;
          setAccessDenied(null);
          if (!summary) brain.probe();
          const expire = () => {
            if (controller.signal.aborted) return;
            setBoard({ ...withoutSalesCohort(boardData), cohortExpired: true });
          };
          const cutoff = cohortCutoff(boardData);
          if (cutoff !== null && cutoff <= Date.now()) expire();
          else {
            setBoard(boardData);
            if (cutoff !== null) cutoffTimer = setTimeout(expire, cutoff - Date.now());
          }
          setHealthList(Array.isArray(healthData?.departments) ? healthData.departments : []);
          setHealthError(summary || Array.isArray(healthData?.departments) ? '' : '部门连接状态未更新，请刷新核对。');
          setReceivedAt(new Date().toLocaleTimeString('zh-CN',{hour12:false}));
          setSelectedTab(current => {
            const visible = (boardData.departments || []).filter(d => d.status !== 'forbidden');
            if (current === 'brain' && !summary) return current;
            if (current && (current === 'overview' || visible.some(d => d.department === current))) return current;
            const active = visible.filter(d => d.status !== 'unconfigured');
            if (active.some(d => d.department === 'sales')) return 'sales';
            if (active.length === 1) return active[0].department;
            if (active.length > 1) return 'overview';
            return visible[0]?.department || 'overview';
          });
          setLoading(false);
        }).catch(failure => {
          if (controller.signal.aborted) return;
          clearSnapshot();
          setLoading(false);
          if (failure.status === 401 || failure.status === 403) {
            brain.reset();
            setAccessDenied({
              status: failure.status,
              code: failure.payload?.code || (failure.status === 401 ? 'LOGIN_REQUIRED' : 'BOSS_BOARD_FORBIDDEN'),
              error: failure.status === 401 ? failure.payload?.error || '请先使用公司飞书账号登录' : '仅已授权的管理员可查看老板看板',
              hint: (failure.status === 401
                ? '登录后系统将按你的工作台角色自动匹配可查看的看板内容。'
                : '当前账号没有老板看板权限。'),
              fallbackHref: failure.payload?.fallbackHref || null,
              fallbackHash: failure.payload?.fallbackHash || null,
              fallbackLabel: failure.payload?.fallbackLabel || '前往销售工作台',
              loginHref: /^\/(?![\/\\])/.test(failure.payload?.loginHref) ? failure.payload.loginHref : '/office-login?next=%2Fboss-board',
            });
            if (failure.status === 401 && onSessionExpired) onSessionExpired();
            return;
          }
          setAccessDenied(null);
          setError(/[一-鿿]/.test(failure.message) ? failure.message : '看板连接中断，请重试。');
        });
        return () => {
          controller.abort();
          healthRequest.current?.abort();
          clearTimeout(cutoffTimer);
        };
      }, [range, tick]);

      const canReadHealth = board && !board.boardSummaryOnly && !loading;
      const snapshotRequest = boardRequest.current;
      const refreshHealthOnly = () => {
        if (!canReadHealth || snapshotRequest?.signal.aborted) return;
        healthRequest.current?.abort();
        const controller = new AbortController();
        healthRequest.current = controller;
        fetchBoardJson('/api/boss-board/v1/departments', controller.signal).then(res => {
          if (controller.signal.aborted) return;
          if (!Array.isArray(res?.departments)) throw new Error('状态读取失败');
          setHealthError('');
          setHealthList(res.departments);
        }).catch(error => {
          if (controller.signal.aborted) return;
          clearSnapshot();
          if ([401,403].includes(error.status)) {
            brain.reset();
            setTick(v => v + 1);
          }
          else setError('部门状态未更新，请刷新核对。');
        });
      };

      const visibleDepts = useMemo(() => {
        const fromBoard = (board?.departments || []).filter(d => d.status !== 'forbidden');
        const map = new Map(fromBoard.map(d => [d.department, d]));
        if (board?.boardSummaryOnly) return fromBoard;
        for (const custom of viewRegistry.listDepartmentViews()) {
          if (custom.requiresSnapshot && !map.has(custom.id)) continue;
          if (!map.has(custom.id)) {
            map.set(custom.id, { department: custom.id, label: custom.label || custom.id, status: 'ok', metrics: [], members: [], alerts: [] });
          }
        }
        return [...map.values()];
      }, [board, viewTick]);

      const configuredCount = visibleDepts.filter(d => !['unconfigured', 'disabled'].includes(d.status)).length;
      const totalCount = Math.max(visibleDepts.length, healthList.filter(d => d.status !== 'forbidden').length);
      const timezone = board?.timezone || 'Asia/Shanghai';
      const showBrain = board && !board.boardSummaryOnly && brain.meta?.enabled === true;
      const inBrain = selectedTab === 'brain';
      const activeDept = visibleDepts.find(d => d.department === selectedTab);
      const customDescriptor = !board?.boardSummaryOnly && selectedTab && selectedTab !== 'overview' && !fallbackDepts.has(selectedTab)
        ? viewRegistry.getDepartmentView(selectedTab)
        : null;
      const salesWorkbenchLink = visibleDepts.find(d => d.department === 'sales')?.workbenchLink || null;

      function handleNavigate(drilldown) {
        if (!drilldown) return;
        if (onNavigate) return onNavigate(drilldown);
        if (!standaloneMode && drilldown.harnessHash?.startsWith('#')) {
          window.location.hash = drilldown.harnessHash;
        } else if (/^\/(?![\/\\])/.test(drilldown.webHref)) {
          window.location.assign(drilldown.webHref);
        }
      }

      const tabDotTone = status => status === 'ok' ? 'green' : status === 'delayed' ? 'orange' : '';

      if (accessDenied) {
        const isLogin = accessDenied.status === 401;
        return h('div', { className: 'bb-root', 'data-theme': themeAttr },
          h('style', null, boardStyles),
          h('div', { className: 'bb-shell' },
            h('section', { className: 'bb-access-gate', role: 'alert' },
              h('div', { className: 'bb-access-icon', 'data-tone': isLogin ? 'blue' : 'orange' },
                h(Icon, { name: isLogin ? 'shield' : 'lock', size: 22 })),
              h('h2', null, accessDenied.error),
              h('p', { className: 'bb-access-desc' }, accessDenied.hint),
              !isLogin && h('ul', { className: 'bb-access-tips' },
                h('li', null, '销售同事可在销售工作台直接跟进与查看自己名下的客户'),
                h('li', null, '如需查看，请联系公司管理员核对授权后重新检测。')),
              h('div', { className: 'bb-access-actions' },
                isLogin
                  ? h('a', { className: 'bb-btn bb-btn-primary', href: accessDenied.loginHref }, '去飞书登录')
                  : (accessDenied.fallbackHref || accessDenied.fallbackHash) && h('button', {
                    type: 'button',
                    className: 'bb-btn bb-btn-primary',
                    onClick: () => handleNavigate({ harnessHash: accessDenied.fallbackHash, webHref: accessDenied.fallbackHref }),
                  }, accessDenied.fallbackLabel, h(Icon, { name: 'arrowUpRight', size: 13 })),
                h('button', {
                  type: 'button',
                  className: 'bb-btn',
                  disabled: loading,
                  onClick: () => setTick(v => v + 1),
                }, h(Icon, { name: 'refresh', size: 13, className: loading ? 'bb-spin' : '' }), loading ? '检测中…' : '重新检测权限')))));
      }

      const periodLabel = board?.period
        ? (board.period.from === board.period.to ? board.period.from.slice(5) : board.period.from.slice(5) + ' ~ ' + board.period.to.slice(5))
          + (board.asOf ? ' · ' + formatClock(board.asOf, timezone) : '')
        : '';

      return h('div', { className: 'bb-root', 'data-theme': themeAttr },
        h('style', null, boardStyles),
        h('div', { className: 'bb-shell', 'data-brain':showBrain ? (inBrain ? 'open' : 'ready') : undefined },
          h('header', { className: 'bb-topbar' },
            h('div', { className: 'bb-top-left' },
              h('span', { className: 'bb-brand-title' }, h('span', { className: 'bb-brand-bars', 'aria-hidden': true }, h('i'), h('i'), h('i')), '老板看板'),
              visibleDepts.length > 0 && h('span', { className: 'bb-vdiv', 'aria-hidden': true }),
              (visibleDepts.length > 0 || showBrain) && h('nav', { className: 'bb-dept-nav', role: 'tablist', 'aria-label': '切换部门看板' },
                ...visibleDepts.map(dept => h('button', {
                  key: dept.department,
                  type: 'button',
                  role: 'tab',
                  className: 'bb-dept-tab',
                  'aria-selected': selectedTab === dept.department,
                  'data-unconfigured': dept.status === 'unconfigured' ? 'true' : undefined,
                  onClick: () => setSelectedTab(dept.department),
                },
                  h('span', { className: 'bb-dot', 'data-tone': tabDotTone(dept.status) }),
                  h('span', null, dept.label))),
                h('button', {
                  type: 'button',
                  role: 'tab',
                  className: 'bb-dept-tab',
                  'aria-selected': selectedTab === 'overview',
                  onClick: () => setSelectedTab('overview'),
                }, h('span', null, '全公司总览')),
                showBrain && h('button', { type:'button', role:'tab', className:'bb-dept-tab bb-brain-tab',
                  'aria-selected':inBrain, onClick:() => setSelectedTab('brain') },
                  h(Icon, { name:'zap', size:14 }), 'AI 公司大脑'))),

            h('div', { className: 'bb-controls' },
              !inBrain && receivedAt && h('span',{className:'bb-meta-line bb-num',role:'status'},loading ? '更新中…' : '读取于 ' + receivedAt),
              !inBrain && periodLabel && h('span', { className: 'bb-meta-line bb-num', title: (board?.period?.from || '') + ' 至 ' + (board?.period?.to || '') + ' (' + timezone + ')' }, periodLabel),
              !inBrain && h('div', { className: 'bb-seg', role: 'group', 'aria-label': '统计周期' },
                ...[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([val, label]) =>
                  h('button', {
                    key: val,
                    type: 'button',
                    'aria-pressed': range === val,
                    disabled:loading,
                    onClick: () => { if (range !== val) { clearSnapshot(); setLoading(true); setRange(val); } },
                  }, label))),
              canReadHealth && h('button', {
                type: 'button',
                className: 'bb-btn bb-num',
                onClick: () => { setHealthOpen(true); refreshHealthOnly(); },
                title: '查看各部门数据接入状态',
              }, h(Icon, { name: 'plug', size: 13 }), totalCount ? '接入 ' + configuredCount + '/' + totalCount : '接入状态'),
              h('button', {
                type: 'button',
                className: 'bb-btn bb-btn-icon',
                onClick: cycleTheme,
                'aria-label': theme === 'light' ? '切换到深色模式' : '切换到浅色模式',
                title: theme === 'light' ? '切换到深色模式' : '切换到浅色模式',
              }, h(Icon, { name: theme === 'light' ? 'moon' : 'sun', size: 14 })),
              h('button', {
                type: 'button',
                className: 'bb-btn bb-btn-icon',
                disabled: loading,
                onClick: refreshBoard,
                'aria-label': '刷新看板数据',
                title: '刷新数据',
              }, h(Icon, { name: 'refresh', size: 13, className: loading ? 'bb-spin' : '' })),
              salesWorkbenchLink && h('button', {
                type: 'button',
                className: 'bb-btn bb-btn-primary',
                onClick: () => handleNavigate(salesWorkbenchLink),
              }, '工作台', h(Icon, { name: 'arrowUpRight', size: 13 })))),

          h('div', { className: 'bb-progress', 'data-loading': loading ? 'true' : 'false' }),

          healthError && board && !loading && h('div',{className:'bb-container-pad bb-meta-line',role:'status'},healthError),
          !inBrain && board?.cohortExpired && h('p', { className: 'bb-cohort', role: 'status' }, '北京时间已过 22 点，请刷新看板查看新批次。'),
          error && h('div', { className: 'bb-container-pad' },
            h('section', { className: 'bb-card', role: 'alert' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h('span', { className: 'bb-dot', 'data-tone': 'orange' }),
                  h('h3', null, error)),
                h('button', { type: 'button', className: 'bb-btn', onClick: () => setTick(v => v + 1) }, '重试')))),

          !board && loading && !error && h('div', { className: 'bb-container-pad' },
            h('div', { className: 'bb-meta-line', role: 'status' }, '正在汇总各部门数据…')),

          board && h('main', { className: 'bb-body', 'data-refreshing': loading ? 'true' : 'false' },
            inBrain ? (showBrain ? h(BrainView, { brain, board, onNavigate:handleNavigate,
              key:brain.meta.contextId + ':' + brain.meta.directivesEnabled })
              : h('div', { className:'bb-container-pad bb-meta-line', role:'status' }, '正在核验访问权限…'))
            : selectedTab === 'overview'
              ? h(CompanyOverviewView, {
                board,
                healthList,
                timezone,
                onSelectDepartment: id => setSelectedTab(id),
                onNavigate: handleNavigate,
              })
              : customDescriptor && !(customDescriptor.requiresSnapshot && ['unconfigured', 'disabled'].includes(activeDept?.status))
                ? h(DepartmentErrorBoundary, {
                  resetKey: selectedTab + ':' + range + ':' + tick,
                  label: activeDept?.label || selectedTab,
                  onFallback: () => setFallbackDepts(prev => new Set([...prev, selectedTab])),
                }, h(customDescriptor.render, {
                  range,
                  period: board.period,
                  timezone,
                  data: activeDept,
                  board,
                  loading,
                  refresh: refreshBoard,
                  onNavigate: handleNavigate,
                }))
                : selectedTab === 'sales' && activeDept && !['unconfigured', 'forbidden'].includes(activeDept.status)
                  ? h(SalesExecutiveView, {
                    dept: activeDept,
                    range,
                    asOf: board?.asOf,
                    period: board.period,
                    timezone,
                    onNavigate: handleNavigate,
                  })
                  : h(DepartmentFallbackView, {
                    dept: activeDept,
                    healthItem: healthList.find(item => item.id === selectedTab),
                    timezone,
                    onNavigate: handleNavigate,
                  }))),

        canReadHealth && healthOpen && h(DepartmentHealthModal, {
          departments: healthList.length ? healthList : visibleDepts.map(d => ({
            id: d.department, label: d.label, status: d.status, watermark: d.watermark,
          })),
          timezone,
          onClose: () => setHealthOpen(false),
          onRefresh: refreshHealthOnly,
        }));
    }
