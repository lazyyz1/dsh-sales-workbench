    function YearGrid({ days, year }) {
      const index = new Map(days.map(d => [d.date, d]));
      const start = year + '-01-01';
      const end = year + '-12-31';
      const leading = (new Date(start + 'T00:00:00Z').getUTCDay() + 6) % 7;
      const cells = Array.from({ length: leading }, (_, i) => h('span', { key: 'blank-' + i }));
      const max = Math.max(1, ...days.map(d => d.entryCount || 0));
      for (let date = start; date <= end; date = shiftDay(date, 1)) {
        const count = index.get(date)?.entryCount || 0;
        const title = date + ' · ' + count + ' 条';
        cells.push(h('span', { key: date, 'data-date': date, title, 'aria-label': title,
          style: { background: heatColor(count, max) } }));
      }
      return box('scroll', h('div', { className: 'wp-year', role: 'img', 'aria-label': year + ' 年活动贡献图' }, ...cells));
    }
    function HeatmapView({ day, viewer }) {
      const [tab, setTab] = useState('heat');
      const [scale, setScale] = useState('hours');
      const [range, setRange] = useState(() => ({ from: shiftDay(day, -6), to: day }));
      const [year, setYear] = useState(day.slice(0, 4));
      const team = viewer.permissions?.includes('work-pulse:team:read');
      const annual = tab === 'heat' && scale === 'year';
      const selected = annual ? { from: year + '-01-01', to: year + '-12-31' } : range;
      const state = useResource(validRange(selected) && query('/heatmap', { ...selected, mode: tab === 'rank' && team ? 'team' : 'personal' }));
      const recordsState = useResource(tab === 'heat' && validRange(selected) && query('/timeline', selected));
      const rawDays = rowsOf(state.data, 'days');
      const days = recordsState.data ? countDays(rawDays, rowsOf(recordsState.data, 'entries')) : rawDays;
      const count = days.reduce((n, d) => n + (d.entryCount || 0), 0);
      const active = days.filter(d => d.activeSeconds > 0 || d.entryCount > 0).length;
      const stats = state.data?.kpis || {};
      const records = stats.entryCount ?? (recordsState.data ? count : null);
      const span = 1 + (Date.parse(selected.to) - Date.parse(selected.from)) / 86400000;
      return box('stack', card('活动分布', team && segments('热力与排行', tab, setTab, [['heat', '热力图'], ['rank', '排行榜']]),
        box('stack', tab === 'heat' && segments('时间粒度', scale, setScale, [['hours', '时段'], ['year', '年度']]),
          annual ? field('年份', select('年份', year, setYear, Array.from({ length: 10 }, (_, i) => {
            const y = String(Number(day.slice(0, 4)) - i); return [y, y + ' 年'];
          }))) : rangePicker(range, setRange))),
        resourceState(state), resourceState(recordsState), state.data && (tab === 'rank' && team ? card('团队排行榜', muted('按专注时长排序'),
          table(['名次', '成员', '专注时长'], [...rowsOf(state.data, 'leaderboard')].sort((a, b) => b.activeSeconds - a.activeSeconds)
            .map((m, i) => [m.personId, i + 1, m.displayName || m.name, hours(m.activeSeconds)]))) :
          box('stack', card('时段统计', null, kpis([['记录条数', records], ['专注时长', hours(stats.activeSeconds ?? days.reduce((n, d) => n + (d.activeSeconds || 0), 0))],
            ['活跃天数', stats.activeDays ?? active], ['日均记录', stats.dailyAverage ?? (records == null ? '—' : (records / span).toFixed(1))]])),
          card(annual ? '年度贡献' : '逐日热力图', muted(selected.from + ' 至 ' + selected.to),
            recordsState.data && (annual ? h(YearGrid, { days, year }) : days.length ? h(HourGrid, { days }) : empty('该时段暂无活动。'))))));
    }
