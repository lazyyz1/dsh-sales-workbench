    const appColors = ['#167742', '#249752', '#47ad65', '#73c382', '#a5d9a9', '#17675a', '#318f7b', '#68ac9c', '#597c65', '#9bb7a2'];
    function AppChart({ apps, mode }) {
      const max = apps[0]?.activeSeconds || 1;
      if (mode === 'bar') return box('bars', ...apps.map(a => h('div', { className: 'wp-bar', key: a.appId },
        h('span', null, a.appId), box('bar-track', h('i', { style: { width: (a.activeSeconds / max) * 100 + '%' } })), h('strong', null, hours(a.activeSeconds)))));
      const total = apps.reduce((n, a) => n + a.activeSeconds, 0);
      let offset = 0;
      const arcs = apps.filter(a => a.activeSeconds > 0).map((a, i) => {
        const fraction = a.activeSeconds / total;
        const start = offset * Math.PI * 2 - Math.PI / 2;
        offset += fraction;
        const end = offset * Math.PI * 2 - Math.PI / 2;
        const x = angle => 100 + 92 * Math.cos(angle);
        const y = angle => 100 + 92 * Math.sin(angle);
        const shape = fraction >= 1 ? { cx: 100, cy: 100, r: 92 } :
          { d: 'M100 100 L' + x(start) + ' ' + y(start) + ' A92 92 0 ' + (fraction > .5 ? 1 : 0) + ' 1 ' + x(end) + ' ' + y(end) + 'Z' };
        return h(fraction >= 1 ? 'circle' : 'path', { ...shape, key: a.appId, fill: appColors[i] }, h('title', null, a.appId + ' ' + hours(a.activeSeconds)));
      });
      return box('chart', h('svg', { width: 200, height: 200, viewBox: '0 0 200 200', role: 'img', 'aria-label': '应用专注时长占比' },
        ...arcs, mode === 'donut' && h('circle', { cx: 100, cy: 100, r: 55, fill: '#fff' })),
        box('legend', ...apps.map((a, i) => h('span', { key: a.appId }, h('i', { style: { background: appColors[i] } }), a.appId + ' · ' + hours(a.activeSeconds)))));
    }
    function AppsView({ day }) {
      const [kind, setKind] = useState('daily');
      const [range, setRange] = useState(() => period('daily', day));
      const [mode, setMode] = useState('bar');
      const state = useResource(validRange(range) && query('/app-activity', range));
      const apps = [...rowsOf(state.data, 'table')].sort((a, b) => b.activeSeconds - a.activeSeconds);
      const stats = state.data?.kpis || {};
      const active = stats.activeSeconds ?? apps.reduce((n, a) => n + (a.activeSeconds || 0), 0);
      const days = 1 + (Date.parse(range.to) - Date.parse(range.from)) / 86400000;
      return box('stack', card('使用概况', segments('应用统计范围', kind, k => {
        setKind(k); if (k !== 'custom') setRange(period(k, day));
      }, [['daily', '今日'], ['weekly', '本周'], ['monthly', '本月'], ['custom', '自定义']]),
        box('stack', kind === 'custom' ? rangePicker(range, setRange) : muted(range.from + ' 至 ' + range.to), resourceState(state),
          state.data && kpis([['总应用数', stats.totalApps ?? apps.length], ['活跃时长', hours(active)],
            ['空闲时长', hours(stats.idleSeconds)], ['日均时长', hours(stats.dailyAvgSeconds ?? active / days)],
            ['应用切换次数', stats.appSwitchCount], ['最长连续专注', hours(stats.longestFocusSeconds)]]))),
        state.data && card('应用时长 Top 10', segments('图表类型', mode, setMode, [['bar', '条形图'], ['donut', '环形图'], ['pie', '饼图']]),
          apps.length && active > 0 ? h(AppChart, { apps: apps.slice(0, 10), mode }) : empty('该时段暂无应用时长。')),
        state.data && card('全部应用明细', muted(apps.length + ' 个应用'),
          table(['应用名称', '工作分类', '活跃时长', '空闲时长', '记录条数'], apps.map(a => [
            a.appId, a.appId, tag(a.category), hours(a.activeSeconds), hours(a.idleSeconds), a.entryCount ?? '—']))));
    }
