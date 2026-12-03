    const priorities = { high: '高', medium: '中', low: '低' };
    const taskStates = { todo: '待开始', doing: '进行中', done: '已完成' };
    function TasksView({ day }) {
      const [layout, setLayout] = useState('list');
      const [draft, setDraft] = useState(null);
      const [candidates, setCandidates] = useState(null);
      const state = useResource('/tasks');
      const action = useAction();
      const tasks = rowsOf(state.data, 'tasks').filter(t => t.status !== 'cancelled');
      const endWeek = shiftDay(period('weekly', day).from, 6);
      function group(t) {
        const due = (t.dueAt || t.due_at || '').slice(0, 10);
        if (t.status === 'done') return '已完成';
        if (!due || due > endWeek) return '稍后';
        if (due === day) return '今天';
        return due < day ? '逾期' : '本周';
      }
      async function createTask(body) { await request('/tasks', { method: 'POST', body }); }
      function changeTask(task, patch) {
        return action.run(async () => {
          try {
            await request('/tasks/' + idPath(task.taskId || task.id), {
              method: 'PATCH', version: task.version, body: { ...patch, version: task.version },
            });
          } finally { state.refresh(); }
        }, patch.status === 'done' ? '待办已完成，已写入工作时间线。' : '待办已更新。');
      }
      function extract() {
        return action.run(async () => {
          const data = (await request('/tasks/extract', { method: 'POST', body: { from: day, to: day } })).data;
          setCandidates(rowsOf(data, 'candidates').map((item, index) => ({ item, index, selected: false })));
        });
      }
      function confirmCandidates() {
        return action.run(async () => {
          for (const candidate of candidates.filter(c => c.selected)) {
            await createTask({ ...candidate.item, source: 'ai_extract' });
            setCandidates(prev => prev.filter(c => c.index !== candidate.index));
            state.refresh();
          }
          setCandidates(null);
        }, '所选待办已创建。');
      }
      function taskCard(task) {
        const subs = task.subtasks || [];
        return h('article', { className: 'wp-task', key: task.taskId || task.id },
          row(pill((priorities[task.priority] || '中') + '优先', task.priority), tag(task.category),
            (task.source?.includes('sales') || task.externalRef || task.external_ref) && pill('销售回访', 'ok')),
          h('h3', null, task.title), task.description && h('p', null, muted(task.description)),
          muted((task.dueAt || task.due_at || '').slice(0, 10) || '未定截止日'),
          subs.length > 0 && h('ul', { 'aria-label': '子任务' }, ...subs.map((sub, index) =>
            h('li', { key: index }, typeof sub === 'string' ? sub : sub.title || sub.text))),
          row(select('待办状态 · ' + task.title, task.status, status => changeTask(task, { status }), Object.entries(taskStates), { disabled: action.busy }),
            task.status !== 'done' && button('完成', () => changeTask(task, { status: 'done' }), { disabled: action.busy })));
      }
      return box('stack', card('我的待办', segments('待办视图', layout, setLayout, [['list', '列表'], ['board', '看板']]),
        row(primary('+ 新建待办', () => setDraft({ title: '', priority: 'medium', category: 'other', due: day, steps: '' })),
          button('时间线待办提取 AI', extract, { disabled: action.busy }))),
        feedback(action), resourceState(state), state.data && (layout === 'board' ?
          box('board', ...Object.entries(taskStates).map(([status, name]) => {
            const list = tasks.filter(t => t.status === status);
            return h('section', { key: status, className: 'wp-lane wp-stack' }, row(h('h2', null, name), pill(list.length)), ...list.map(taskCard), !list.length && muted('暂无待办'));
          })) : card('待办列表', muted(tasks.length + ' 项'), ...['今天', '本周', '逾期', '已完成', '稍后'].map(name => {
            const list = tasks.filter(t => group(t) === name);
            return list.length ? h('section', { className: 'wp-task-group', key: name }, h('h3', null, name), ...list.map(taskCard)) : null;
          }), !tasks.length && empty('尚未创建待办。'))),
        draft && h(Dialog, { title: '新建待办', close: () => setDraft(null) }, box('stack',
          field('待办名称', input(draft.title, title => setDraft({ ...draft, title }))),
          row(field('优先级', select('优先级', draft.priority, priority => setDraft({ ...draft, priority }), Object.entries(priorities))),
            field('分类', select('分类', draft.category, category => setDraft({ ...draft, category }), Object.entries(CATEGORY_LABELS)))),
          field('截止日期', input(draft.due, due => setDraft({ ...draft, due }), { type: 'date' })),
          field('子任务（每行一项）', area(draft.steps, steps => setDraft({ ...draft, steps }))),
          primary('创建待办', () => action.run(async () => {
            await createTask({ title: draft.title.trim(), priority: draft.priority, category: draft.category,
              dueAt: draft.due || null, subtasks: draft.steps.split('\n').map(s => s.trim()).filter(Boolean) });
            setDraft(null); state.refresh();
          }, '待办已创建。'), !draft.title.trim() || action.busy), feedback(action))),
        candidates && h(Dialog, { title: '确认 AI 提取的待办', close: () => setCandidates(null) }, box('stack',
          ...candidates.map(c => h('div', { key: c.index, className: 'wp-note' }, check(c.item.title, c.selected, selected =>
            setCandidates(items => items.map(x => x.index === c.index ? { ...x, selected } : x)), action.busy))),
          !candidates.length && empty('没有提取到候选待办。'),
          primary('创建所选待办', confirmCandidates, !candidates.some(c => c.selected) || action.busy), feedback(action))));
    }
