    async function fetchBoardJson(url, signal) {
      const response = await fetch(url, { signal, headers: { accept: 'application/json' } });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        const error = new Error(data?.error || '老板看板暂时无法读取');
        error.status = response.status;
        error.payload = data;
        throw error;
      }
      return data;
    }

    function BossBoardApp({ onNavigate, onSessionExpired }) {
      const [range, setRange] = useState('today');
      const [selectedTab, setSelectedTab] = useState('');
      const [board, setBoard] = useState(null);
      const [healthList, setHealthList] = useState([]);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [accessDenied, setAccessDenied] = useState(null);
      const [tick, setTick] = useState(0);
      const [healthOpen, setHealthOpen] = useState(false);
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

      useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError('');
        Promise.all([
          fetchBoardJson('/api/boss-board/v1/board?range=' + range, controller.signal),
          fetchBoardJson('/api/boss-board/v1/departments', controller.signal).catch(() => null),
        ]).then(([boardData, healthData]) => {
          if (controller.signal.aborted) return;
          setAccessDenied(null);
          setBoard(boardData);
          if (healthData?.departments) setHealthList(healthData.departments);
          setSelectedTab(current => {
            const visible = (boardData.departments || []).filter(d => d.status !== 'forbidden');
            if (current && (current === 'overview' || visible.some(d => d.department === current))) return current;
            const active = visible.filter(d => d.status !== 'unconfigured');
            if (active.length === 1) return active[0].department;
            if (active.length > 1) return 'overview';
            return visible[0]?.department || 'overview';
          });
          setLoading(false);
        }, failure => {
          if (controller.signal.aborted) return;
          setLoading(false);
          if (failure.status === 401 || failure.status === 403) {
            setBoard(null);
            setHealthList([]);
            setAccessDenied({
              status: failure.status,
              code: failure.payload?.code || (failure.status === 401 ? 'LOGIN_REQUIRED' : 'BOSS_BOARD_FORBIDDEN'),
              error: failure.payload?.error || (failure.status === 401 ? '请先使用公司飞书账号登录' : '仅管理层可查看老板看板'),
              hint: failure.payload?.hint || (failure.status === 401
                ? '登录后系统将按你的工作台角色自动匹配可查看的看板内容。'
                : '老板看板汇总全公司及各部门经营数据，目前仅向超级管理员及已授权主管开放。'),
              fallbackHref: failure.payload?.fallbackHref || null,
              fallbackHash: failure.payload?.fallbackHash || null,
              fallbackLabel: failure.payload?.fallbackLabel || '前往销售工作台',
              loginHref: failure.payload?.loginHref || '/sales/team',
            });
            if (failure.status === 401 && onSessionExpired) onSessionExpired();
            return;
          }
          setAccessDenied(null);
          setError(failure.message);
        });
        return () => controller.abort();
      }, [range, tick]);

      const refreshHealthOnly = () => {
        fetchBoardJson('/api/boss-board/v1/departments').then(res => {
          if (res?.departments) setHealthList(res.departments);
        }).catch(() => {});
      };

      const visibleDepts = useMemo(() => {
        const fromBoard = (board?.departments || []).filter(d => d.status !== 'forbidden');
        const map = new Map(fromBoard.map(d => [d.department, d]));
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
      const activeDept = visibleDepts.find(d => d.department === selectedTab);
      const customDescriptor = selectedTab && selectedTab !== 'overview' && !fallbackDepts.has(selectedTab)
        ? viewRegistry.getDepartmentView(selectedTab)
        : null;
      const salesWorkbenchLink = visibleDepts.find(d => d.department === 'sales')?.workbenchLink || null;

      function handleNavigate(drilldown) {
        if (!drilldown) return;
        if (onNavigate) return onNavigate(drilldown);
        if (!standaloneMode && drilldown.harnessHash) {
          window.location.hash = drilldown.harnessHash;
        } else if (drilldown.webHref) {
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
                h('li', null, '如需开通管理层视角，请联系公司管理员在「成员管理」调整角色后点击下方重新检测')),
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
        h('div', { className: 'bb-shell' },
          h('header', { className: 'bb-topbar' },
            h('div', { className: 'bb-top-left' },
              h('span', { className: 'bb-brand-title' }, '老板看板'),
              visibleDepts.length > 0 && h('span', { className: 'bb-vdiv', 'aria-hidden': true }),
              visibleDepts.length > 0 && h('nav', { className: 'bb-dept-nav', role: 'tablist', 'aria-label': '切换部门看板' },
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
                }, h('span', null, '全公司总览')))),

            h('div', { className: 'bb-controls' },
              periodLabel && h('span', { className: 'bb-meta-line bb-num', title: (board?.period?.from || '') + ' 至 ' + (board?.period?.to || '') + ' (' + timezone + ')' }, periodLabel),
              h('div', { className: 'bb-seg', role: 'group', 'aria-label': '统计周期' },
                ...[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([val, label]) =>
                  h('button', {
                    key: val,
                    type: 'button',
                    'aria-pressed': range === val,
                    onClick: () => setRange(val),
                  }, label))),
              h('button', {
                type: 'button',
                className: 'bb-btn bb-num',
                onClick: () => { setHealthOpen(true); refreshHealthOnly(); },
                title: '查看各部门数据接入状态',
              }, h(Icon, { name: 'plug', size: 13 }), '接入 ' + configuredCount + '/' + (totalCount || 4)),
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
                onClick: () => setTick(v => v + 1),
                'aria-label': '刷新看板数据',
                title: '刷新数据',
              }, h(Icon, { name: 'refresh', size: 13, className: loading ? 'bb-spin' : '' })),
              salesWorkbenchLink && h('button', {
                type: 'button',
                className: 'bb-btn bb-btn-primary',
                onClick: () => handleNavigate(salesWorkbenchLink),
              }, '工作台', h(Icon, { name: 'arrowUpRight', size: 13 })))),

          h('div', { className: 'bb-progress', 'data-loading': loading ? 'true' : 'false' }),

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
            selectedTab === 'overview'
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
                  refresh: () => setTick(v => v + 1),
                  onNavigate: handleNavigate,
                }))
                : selectedTab === 'sales' && activeDept && !['unconfigured', 'forbidden'].includes(activeDept.status)
                  ? h(SalesExecutiveView, {
                    dept: activeDept,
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

        healthOpen && h(DepartmentHealthModal, {
          departments: healthList.length ? healthList : visibleDepts.map(d => ({
            id: d.department, label: d.label, status: d.status, watermark: d.watermark,
          })),
          timezone,
          onClose: () => setHealthOpen(false),
          onRefresh: refreshHealthOnly,
        }));
    }
