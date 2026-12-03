    function HistoryView({ selectedReport, personId }) {
      const state = useResource(selectedReport ? query('/reports/' + idPath(selectedReport), { personId }) : '/reports');
      const action = useAction();
      const [opened, setOpened] = useState(selectedReport || '');
      const reports = selectedReport && state.data ? [state.data.report || state.data] : rowsOf(state.data, 'reports');
      return box('stack', feedback(action), resourceState(state), state.data && card('报告归档', muted(reports.length + ' 份'),
        reports.length ? box('stack', ...reports.map(r => h('article', { key: reportId(r), className: 'wp-note wp-stack' },
          box('card-head', h('h3', null, r.title), muted((r.from || r.fromDate || '') + ' 至 ' + (r.to || r.toDate || ''))),
          r.headline && h('p', null, r.headline), publishStatus(r),
          row(button(opened === reportId(r) ? '收起正文' : '查看正文', () => setOpened(opened === reportId(r) ? '' : reportId(r))),
            !personId && button('重新发布', () => action.run(async signal => {
              try {
                await jobResult(await request('/reports/' + idPath(reportId(r)) + '/publish', { method: 'POST', body: {}, signal }), signal);
              } finally { state.refresh(); }
            }, '已更新发布状态。'), { disabled: action.busy })),
          opened === reportId(r) && h('p', { className: 'wp-text' }, r.markdown)))):
          empty('暂无历史报告。')));
    }
    const departmentChoices = [['', '全部'], ['sales', '销售'], ['hr', '人事'], ['am', '客户经理'], ['production', '拍剪'], ['general', '运营']];
    async function loadTeam(path, signal) {
      const params = new URLSearchParams(path.split('?')[1]);
      const date = params.get('date');
      const people = rowsOf(await read(path, signal), 'people');
      const members = [];
      for (let i = 0; i < people.length && !signal.aborted; i += 4) {
        const group = await Promise.all(people.slice(i, i + 4).map(async person => {
          const params = { personId: person.personId, date };
          const [overview, history] = await Promise.allSettled([
            read(query('/overview', params), signal), read(query('/reports', params), signal),
          ]);
          const report = rowsOf(history.value, 'reports').find(r => r.from === date && r.to === date && !r.withdrawnAt);
          return { ...person, ...overview.value?.stats, headline: report?.headline || overview.value?.summaryText,
            docUrl: docUrl(report), unavailable: overview.status === 'rejected' || history.status === 'rejected' };
        }));
        members.push(...group);
      }
      return { members };
    }
    function TeamView({ day, inspect, viewer }) {
      const [date, setDate] = useState(day);
      const [departmentId, setDepartment] = useState('');
      const state = useResource(date && query('/team/people', { date, departmentId }), loadTeam);
      const action = useAction();
      const members = rowsOf(state.data, 'members').filter(m => !departmentId || m.departmentId === departmentId);
      return box('stack', card('团队工作概览', field('巡检日期', input(date, setDate, { type: 'date' })),
        box('stack', segments('筛选部门', departmentId, setDepartment, departmentChoices.filter(([id]) =>
          !id || viewer.role !== 'manager' || viewer.managedDepartments?.includes(id))),
          resourceState(state), state.data && table(['员工', '专注时长', '主要工作', '工作摘要', '详报', '查看'], members.map(m =>
            [m.personId, m.displayName || m.name, hours(m.activeSeconds), m.primaryCategory ? category(m.primaryCategory) : '—', m.headline || (m.unavailable ? '暂时无法读取' : '—'),
              reportLink(docUrl(m) || m.reportRef) || '—', row(button('概览', () => inspect(m.personId, 'overview', date)),
                button('时间线', () => inspect(m.personId, 'timeline', date)))])),
          state.data && !members.length && empty('所选部门没有可查看的成员。'))),
        card('团队详报补传', muted(date), row(primary('按天批量补传团队详报', () => action.run(async signal => {
          await request('/team/backfills', { method: 'POST', signal, body: { date, ...(departmentId && { departmentId }) } });
          state.refresh();
        }, '团队补传请求已提交。'), !date || action.busy))), feedback(action));
    }
    const lines = value => value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    function PrivacyForm({ data, refresh }) {
      const policy = data.privacy || data;
      const [apps, setApps] = useState((policy.apps || policy.excludedApps || []).join('\n'));
      const [titles, setTitles] = useState((policy.titlePatterns || policy.titleKeywords || []).join('\n'));
      const [l2, setL2] = useState(!!policy.l2Enabled);
      const action = useAction();
      return card('个人隐私设置', icon('shield'), box('stack',
        field('排除应用（每行一个）', area(apps, setApps)), field('跳过的窗口标题关键词（每行一个）', area(titles, setTitles)),
        check('启用 L2 画面理解', l2, setL2),
        row(primary('保存隐私设置', () => action.run(async () => {
          await request('/privacy', { method: 'PUT', body: { ...policy, apps: lines(apps), titlePatterns: lines(titles), l2Enabled: l2 } });
          refresh();
        }, '隐私设置已保存。'), action.busy)), feedback(action)));
    }
    function TargetForm({ data, departmentId, refresh }) {
      const target = data.target || data;
      const [values, setValues] = useState(() => ({
        wikiSpaceId: target.wikiSpaceId || '', wikiParentNode: target.wikiParentNode || '',
        bitableAppToken: target.bitableAppToken || '', bitableTableId: target.bitableTableId || '',
      }));
      const action = useAction();
      const path = '/departments/' + idPath(departmentId);
      const dirty = Object.entries(values).some(([key, value]) => value !== (target[key] || ''));
      return box('stack', ...Object.entries({ wikiSpaceId: 'Wiki 空间 ID', wikiParentNode: 'Wiki 父节点',
        bitableAppToken: '多维表格 App Token', bitableTableId: '数据表 ID' }).map(([key, label]) =>
        h('label', { className: 'wp-field', key }, h('span', null, label), input(values[key], value => setValues({ ...values, [key]: value })))),
        row(primary('保存部门目标', () => action.run(async () => {
          await request(path + '/target', { method: 'PUT', body: values, version: target.configVersion }); refresh();
        }, '部门目标已保存。'), action.busy || !dirty),
        button('配置飞书表', () => action.run(async () => {
          await request(path + '/provision', { method: 'POST', body: {} }); refresh();
        }, '飞书表配置已提交。'), { disabled: action.busy || dirty })), feedback(action));
    }
    function SettingsView({ viewer }) {
      const [departmentId, setDepartment] = useState(viewer.departmentId || 'general');
      const admin = viewer.permissions?.includes('work-pulse:admin');
      const privacy = useResource('/privacy');
      const target = useResource(admin && '/departments/' + idPath(departmentId) + '/target');
      return box('stack', resourceState(privacy), privacy.data && h(PrivacyForm, { data: privacy.data, refresh: privacy.refresh }),
        admin && card('部门飞书表与隐私设置', select('部门', departmentId, setDepartment, DEPARTMENTS.map(d => [d.id, d.label])),
          resourceState(target), target.data && h(TargetForm, { key: departmentId, data: target.data, departmentId, refresh: target.refresh })));
    }
