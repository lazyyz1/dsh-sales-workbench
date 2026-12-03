    function locationView() {
      const url = new URL(window.location.href);
      const q = url.hash.startsWith('#work-pulse?') ? new URLSearchParams(url.hash.split('?')[1]) : url.searchParams;
      const report = q.get('report') || q.get('reportId') || '';
      return { page: report ? 'history' : q.get('page') || 'overview', person: q.get('personId') || '',
        date: q.get('date') || '', report };
    }
    function WorkPulseApp() {
      const [route, setRoute] = useState(locationView);
      const self = useResource('/overview');
      useEffect(() => {
        const sync = () => setRoute(locationView());
        window.addEventListener('popstate', sync); window.addEventListener('hashchange', sync);
        return () => { window.removeEventListener('popstate', sync); window.removeEventListener('hashchange', sync); };
      }, []);
      const viewer = self.data?.person;
      const team = !!viewer?.permissions?.includes('work-pulse:team:read');
      const page = Object.hasOwn(navigation, route.page) && (route.page !== 'team' || team) ? route.page : 'overview';
      const scopeable = ['overview', 'timeline'].includes(page) || (page === 'history' && route.report);
      const personId = team && scopeable && route.person || viewer?.personId;
      const day = scopeable && /^\d{4}-\d{2}-\d{2}$/.test(route.date) ? route.date : self.data?.date || dateOf(new Date());
      const different = personId !== viewer?.personId || day !== self.data?.date;
      const inspected = useResource(viewer && page === 'overview' && different && query('/overview', { personId, date: day }));
      const overview = different ? inspected : self;
      const directory = useResource(page === 'overview' && team && '/team/people');
      function navigate(next, id = '', date = '') {
        const person = team && id !== viewer.personId ? id : '';
        const path = query(options.standalone ? '/work-pulse' : '#work-pulse', { page: next, personId: person, date });
        window.history.pushState(null, '', path);
        setRoute({ page: next, date, person, report: '' });
      }
      const inspect = (id, next, date = day) => navigate(next, id, date);
      const shared = { viewer, day, personId, inspect };
      const people = rowsOf(directory.data, 'people');
      const name = people.find(m => m.personId === personId)?.displayName || overview.data?.person?.displayName || personId;
      return h('div', { className: 'wp-root' }, h('style', null, styles),
        h('nav', { className: 'wp-nav', 'aria-label': '工作脉搏导航' },
          box('brand', box('brand-mark', icon('pulse', 23)), h('span', { className: 'wp-brand-name' }, '工作脉搏')),
          ...Object.entries(navigation).filter(([key]) => key !== 'team' || team).map(([key, label]) =>
            button(h(Fragment, null, icon(key), label), () => navigate(key, ['overview', 'timeline'].includes(key) ? personId : '',
              ['overview', 'timeline'].includes(key) ? day : ''), { key, 'aria-current': page === key ? 'page' : undefined, 'data-settings': key === 'settings' })),
          viewer && box('identity', viewer.displayName)),
        h('main', { className: 'wp-main' }, box('top', h('div', null,
          h('time', { dateTime: day }, day.replaceAll('-', ' / ')), h('h1', null, navigation[page])),
          viewer && personId !== viewer.personId && row(pill(name), button('返回我的工作', () => navigate(page)))),
          resourceState(self), viewer && h('div', { key: [page, personId, day, route.report].join('/') },
            page === 'overview' && box('stack', resourceState(directory), different && resourceState(inspected),
              overview.data && h(OverviewView, { ...shared, overview: overview.data, members: people, refresh: overview.refresh })),
            page === 'timeline' && h(TimelineView, shared), page === 'tasks' && h(TasksView, shared),
            page === 'report' && h(ReportView, shared), page === 'heatmap' && h(HeatmapView, shared),
            page === 'apps' && h(AppsView, shared), page === 'history' && h(HistoryView, { selectedReport: route.report,
              personId: personId !== viewer.personId ? personId : '' }),
            page === 'team' && team && h(TeamView, shared), page === 'settings' && h(SettingsView, shared))));
    }
