    const stamp = entry => entry.occurredAt ?? entry.occurred_at;
    const markdownFor = entries => entries.map(e => '- ' + dateOf(new Date(stamp(e))) + ' ' + clock(stamp(e)) +
      ' [' + category(e.category) + '] ' + e.summary + (e.note ? '（' + e.note + '）' : '')).join('\n');
    function downloadMarkdown(text, filename) {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url; link.download = filename; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    function TimelineView({ day, personId, viewer }) {
      const [range, setRange] = useState(() => period('daily', day));
      const [search, setSearch] = useState('');
      const [filter, setFilter] = useState('');
      const [breakdown, setBreakdown] = useState(false);
      const [editor, setEditor] = useState(null);
      const [review, setReview] = useState(false);
      const [question, setQuestion] = useState('');
      const [conversation, setConversation] = useState([]);
      const action = useAction();
      const state = useResource(validRange(range) && query('/timeline', { ...range, personId }));
      const activity = useResource(validRange(range) && query('/app-activity', { ...range, personId }));
      const all = rowsOf(state.data, 'entries');
      const annotationTags = id => ['wp:annotation', ...String(id).match(/.{1,55}/gu).map((s, i) => 'ref' + i + ':' + s)];
      const annotations = new Map();
      for (const e of all) if (e.source === 'manual' && e.tags?.[0] === 'wp:annotation') {
        const id = e.tags.slice(1).map(s => s.replace(/^ref\d+:/, '')).join('');
        annotations.set(id, [...(annotations.get(id) || []), e]);
      }
      const entries = all.filter(e => (!filter || e.category === filter) &&
        [e.summary, e.note, e.project, e.appId, category(e.category), sourceLabels[e.source]].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
        .sort((a, b) => Date.parse(stamp(a)) - Date.parse(stamp(b)));
      const own = viewer.personId === personId;
      const totals = {};
      for (const e of entries) {
        const sec = e.durationSec ?? e.activeSeconds;
        if (sec != null) totals[e.category] = (totals[e.category] || 0) + Number(sec);
      }
      const stats = state.data?.stats || {};
      const appTotals = {};
      for (const app of rowsOf(activity.data, 'table')) appTotals[app.category] = (appTotals[app.category] || 0) + app.activeSeconds;
      const seconds = Object.keys(totals).length ? Object.values(totals).reduce((a, b) => a + b, 0) : null;
      const categorySeconds = stats.categorySeconds || (activity.data ? appTotals : totals);
      function save() {
        return action.run(async () => {
          const base = '/timeline' + (editor.id ? '/' + idPath(editor.id) : '');
          const note = editor.id && editor.source !== 'manual';
          // Objective events are immutable. Keep each annotation as a linked, editable manual entry.
          const body = note ? { summary: editor.text, category: editor.category, occurredAt: stamp(editor), tags: annotationTags(editor.id) } : { summary: editor.text, category: editor.category,
            occurredAt: new Date(editor.localTime + '+08:00').toISOString() };
          await request(note ? '/timeline' : base, { method: editor.id && !note ? 'PATCH' : 'POST', body });
          setEditor(null); state.refresh();
        }, '记录已保存。');
      }
      function edit(entry) {
        setEditor({ ...entry, category: entry.category || 'other',
          text: entry.source === 'manual' ? entry.summary || '' : entry.note || '',
          localTime: stamp(entry) ? dateOf(new Date(stamp(entry))) + 'T' + clock(stamp(entry)) :
            (range.to || day) + 'T' + clock(new Date().toISOString()) });
      }
      function copyRecent(minutes) {
        return action.run(async () => {
          const today = dateOf(new Date());
          const start = minutes ? Date.now() - minutes * 60000 : Date.parse(today + 'T00:00:00+08:00');
          const data = await read(query('/timeline', { from: dateOf(new Date(start)), to: today, personId }));
          const recent = rowsOf(data, 'entries').filter(e => Date.parse(stamp(e)) >= start && Date.parse(stamp(e)) <= Date.now());
          if (!recent.length) throw new Error('该时段没有可复制的记录。');
          await navigator.clipboard.writeText(markdownFor(recent));
        }, '已复制到剪贴板。');
      }
      function ask() {
        const prompt = question.trim();
        return action.run(async () => {
          const data = (await request('/timeline/review', { method: 'POST', body: { ...range, personId, question: prompt, messages: conversation } })).data;
          const answer = data.answer || data.summary || data.markdown;
          if (!answer) throw new Error('未收到复盘内容，请重试。');
          setConversation([...conversation, { role: 'user', content: prompt }, { role: 'assistant', content: answer }]); setQuestion('');
        });
      }
      function editorFields() {
        if (editor.deleting) return row(muted('删除这条手动记录？'), button('确认删除', () => action.run(async () => {
          await request('/timeline/' + idPath(editor.id), { method: 'DELETE' }); setEditor(null); state.refresh();
        }, '手动记录已删除。'), { disabled: action.busy }), button('取消', () => setEditor(null)));
        return box('stack', field(editor.source === 'manual' ? '记录内容' : '备注', area(editor.text, text => setEditor({ ...editor, text }))),
          editor.source === 'manual' && row(select('记录分类', editor.category, category => setEditor({ ...editor, category }), Object.entries(CATEGORY_LABELS)),
            field('发生时间（北京时间）', input(editor.localTime, localTime => setEditor({ ...editor, localTime }), { type: 'datetime-local', step: 1 }))),
          row(primary('保存记录', save, !editor.text.trim() || action.busy || (editor.source === 'manual' && !editor.localTime)),
            editor.id && button('取消', () => setEditor(null))));
      }
      return box('stack', card('时间线筛选', row(button('与 AI 对话复盘', () => setReview(true), { disabled: !validRange(range) }),
        own && primary('+ 添加记录', () => edit({ source: 'manual' }))),
        box('stack', rangePicker(range, r => { setRange(r); setConversation([]); }),
          row(input(search, setSearch, { type: 'search', placeholder: '搜索记录、项目或备注', 'aria-label': '全文搜索' }),
            select('分类', filter, setFilter, [['', '全部分类'], ...Object.entries(CATEGORY_LABELS)]),
            button('导出 Markdown', () => downloadMarkdown(markdownFor(entries), '工作时间线-' + range.from + '.md'), { disabled: !entries.length })),
          row(muted('快速复制'), ...[[30, '近30分'], [60, '近1小时'], [0, '今天']].map(([n, label]) =>
            button(label, () => copyRecent(n), { key: label, disabled: action.busy }))))),
        feedback(action), resourceState(state),
        state.data && card('时段概览', button('分类时长', () => setBreakdown(!breakdown), { 'aria-expanded': breakdown }),
          kpis([['记录条数', entries.length], ['专注时长', hours(filter ? categorySeconds[filter] ?? seconds : stats.activeSeconds ?? activity.data?.kpis?.activeSeconds ?? seconds)],
            ['活跃时段', entries.length ? clock(stamp(entries[0])).slice(0, 5) + ' — ' + clock(stamp(entries.at(-1))).slice(0, 5) : '—']]),
          breakdown && row(...Object.entries(categorySeconds).map(([c, sec]) => h('span', { key: c }, category(c) + ' ' + hours(sec))),
            !Object.keys(categorySeconds).length && muted('暂无分类时长数据'))),
        state.data && card('活动记录', null, entries.length ? h('ol', { className: 'wp-timeline' }, ...entries.map(e =>
          h('li', { key: e.id }, box('note', row(h('time', { dateTime: stamp(e) }, clock(stamp(e))), muted(dateOf(new Date(stamp(e)))), tag(e.category), pill(sourceLabels[e.source] || e.source)),
            h('p', null, e.summary), e.note && h('p', null, muted(e.note)),
            ...(annotations.get(e.id) || []).map(n => h('p', { key: n.id }, muted('备注 · ' + n.summary))),
            own && (editor?.id === e.id ? editorFields() : row(button(e.source === 'manual' ? '编辑' : '添加备注', () => edit(e)),
              e.source === 'manual' && button('删除', () => setEditor({ ...e, deleting: true })))))))) : empty('这个范围内没有匹配的记录。')),
        editor && !editor.id && h(Dialog, { title: '添加记录', close: () => setEditor(null) }, editorFields(), feedback(action)),
        review && h(Dialog, { title: '与 AI 对话复盘', drawer: true, close: () => setReview(false) }, box('stack',
          muted(range.from + ' 至 ' + range.to), ...conversation.map((m, i) => h('div', { key: i, className: 'wp-note wp-text' }, h('strong', null, m.role === 'user' ? '我的问题' : 'AI 复盘'), h('p', null, m.content))),
          field('复盘问题', area(question, setQuestion)), primary('发送问题', ask, !question.trim() || action.busy), feedback(action))));
    }
