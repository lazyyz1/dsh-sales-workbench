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
          const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('dsh_boss_theme_mode') : '';
          return ['dark', 'light', 'auto'].includes(saved) ? saved : 'dark';
        } catch {
          return 'dark';
        }
      });

      const cycleTheme = () => {
        setTheme(cur => {
          const next = cur === 'dark' ? 'light' : cur === 'light' ? 'auto' : 'dark';
          try { if (typeof localStorage !== 'undefined') localStorage.setItem('dsh_boss_theme_mode', next); } catch {}
          return next;
        });
      };
      const themeAttr = theme === 'auto' ? undefined : theme;
      const themeLabel = theme === 'dark' ? '暗黑' : theme === 'light' ? '亮色' : '自动';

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
            // Smart default: if 1 department is active (e.g. sales), land directly on it;
            // once multiple departments connect, boss can switch freely between Overview and each department.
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
        // Merge any custom registered department views so new plugin UIs appear immediately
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
                h(Icon, { name: isLogin ? 'shield' : 'lock', size: 24 })),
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
                  }, accessDenied.fallbackLabel, h(Icon, { name: 'arrowUpRight', size: 14 })),
                h('button', {
                  type: 'button',
                  className: 'bb-btn',
                  disabled: loading,
                  onClick: () => setTick(v => v + 1),
                }, h(Icon, { name: 'refresh', size: 14, className: loading ? 'bb-spin' : '' }), loading ? '检测中…' : '重新检测权限')))));
      }

      return h('div', { className: 'bb-root', 'data-theme': themeAttr },
        h('style', null, boardStyles),
        h('div', { className: 'bb-shell' },
          h('header', { className: 'bb-topbar' },
            h('div', { className: 'bb-topbar-row' },
              h('div', { className: 'bb-title-group' },
                h('h1', null, '老板看板'),
                board?.period && h('span', { className: 'bb-meta-line bb-num' },
                  board.period.from + (board.period.to !== board.period.from ? ' 至 ' + board.period.to : '') +
                  ' · ' + timezone +
                  (board.asOf ? ' · 更新于 ' + formatClock(board.asOf, timezone) : ''))),
              h('div', { className: 'bb-controls' },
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
                }, h(Icon, { name: 'plug', size: 14 }), '接入 ' + configuredCount + '/' + (totalCount || 4)),
                h('button', {
                  type: 'button',
                  className: 'bb-btn',
                  onClick: cycleTheme,
                  'aria-label': '切换看板主题',
                  title: '切换暗黑 / 亮色 / 跟随系统',
                }, h(Icon, { name: theme === 'light' ? 'sun' : 'moon', size: 14 }), themeLabel),
                h('button', {
                  type: 'button',
                  className: 'bb-btn',
                  disabled: loading,
                  onClick: () => setTick(v => v + 1),
                  'aria-label': '刷新看板数据',
                }, h(Icon, { name: 'refresh', size: 14, className: loading ? 'bb-spin' : '' }), '刷新'))),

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
                h(Icon, { name: deptIconName(dept.department), size: 15 }),
                h('span', null, dept.label),
                h('span', { className: 'bb-dot', 'data-tone': tabDotTone(dept.status) }))),
              h('span', { className: 'bb-dept-sep', 'aria-hidden': true }),
              h('button', {
                type: 'button',
                role: 'tab',
                className: 'bb-dept-tab',
                'aria-selected': selectedTab === 'overview',
                onClick: () => setSelectedTab('overview'),
              }, h(Icon, { name: 'overview', size: 15 }), h('span', null, '全公司总览')))),

          h('div', { className: 'bb-progress', 'data-loading': loading ? 'true' : 'false' }),

          error && h('section', { className: 'bb-card', role: 'alert' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile', 'data-tone': 'orange' }, h(Icon, { name: 'alert', size: 16 })),
                h('h3', null, error)),
              h('button', { type: 'button', className: 'bb-btn', onClick: () => setTick(v => v + 1) }, '重试'))),

          !board && loading && !error && h('section', { className: 'bb-card', role: 'status' },
            h('div', { className: 'bb-meta-line' }, '正在汇总各部门数据…')),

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
