    const icons = {
      pulse: 'M2 12h5l3-8 4 16 3-8h5', overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
      tasks: 'M4 12l5 5L20 6', report: 'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h6',
      timeline: 'M5 3v18 M9 6h11 M9 12h7 M9 18h10', heatmap: 'M4 20V10h3v10z M10 20V4h3v16z M16 20v-8h3v8z',
      apps: 'M3 4h18v14H3z M8 21h8 M12 18v3', history: 'M3 10a9 9 0 1 1 1 8 M3 4v6h6 M12 7v6l4 2',
      team: 'M8 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M2 21v-2a6 6 0 0 1 12 0v2 M16 5a4 4 0 0 1 0 7 M17 15a5 5 0 0 1 5 5',
      settings: 'M3 6h18 M3 12h18 M3 18h18 M8 3v6 M16 9v6 M10 15v6', shield: 'M12 2l8 4v6c0 5-5 8-8 10-3-2-8-5-8-10V6z M8 12l3 3 5-6',
    };
    function icon(name, size = 18) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d: icons[name] }));
    }
    const box = (cls, ...children) => h('div', { className: 'wp-' + cls }, ...children);
    const row = (...children) => box('row', ...children);
    const button = (label, onClick, props = {}) => h('button', { type: 'button', onClick, ...props }, label);
    const primary = (label, onClick, disabled) => button(label, onClick, { className: 'wp-primary', disabled });
    const field = (label, input) => h('label', { className: 'wp-field' }, h('span', null, label), input);
    const input = (value, change, props = {}) => h('input', { value, onChange: e => change(e.target.value), ...props });
    const area = (value, change, props = {}) => h('textarea', { value, onChange: e => change(e.target.value), ...props });
    function select(label, value, change, choices, props = {}) {
      return h('select', { 'aria-label': label, value, onChange: e => change(e.target.value), ...props },
        ...choices.map(([v, name]) => h('option', { key: v, value: v }, name)));
    }
    const check = (label, checked, change, disabled) => h('label', { className: 'wp-check' },
      h('input', { type: 'checkbox', checked, disabled, onChange: e => change(e.target.checked) }), label);
    const pill = (label, tone = '') => h('span', { className: 'wp-pill', 'data-tone': tone }, label);
    const tag = key => pill(category(key), key);
    const muted = text => h('span', { className: 'wp-muted' }, text);
    const empty = text => h('p', { className: 'wp-empty' }, text);
    const card = (title, action, ...body) => h('section', { className: 'wp-card' },
      box('card-head', h('h2', null, title), action), ...body);
    const reportLink = (value, label = '飞书详报 ↗') => safeLink(value) &&
      h('a', { href: safeLink(value), target: '_blank', rel: 'noopener noreferrer' }, label);
    function segments(label, value, change, choices) {
      return h('div', { className: 'wp-segments', role: 'group', 'aria-label': label },
        ...choices.map(([key, name]) => button(name, () => change(key), { key, 'aria-pressed': key === value })));
    }
    function kpis(items) {
      return h('dl', { className: 'wp-kpis' }, ...items.map(([label, value]) =>
        h('div', { key: label }, h('dt', null, label), h('dd', null, value ?? '—'))));
    }
    function rangePicker(range, change) {
      return row(field('开始日期', input(range.from, from => change({ ...range, from }), { type: 'date', max: range.to })),
        muted('至'), field('结束日期', input(range.to, to => change({ ...range, to }), { type: 'date', min: range.from })),
        !validRange(range) && muted('请选择一年以内的有效日期范围'));
    }
    function feedback(action) {
      return action.error ? h('p', { className: 'wp-error', role: 'alert' }, action.error) :
        (action.busy || action.message) && h('p', { className: 'wp-notice', role: 'status' }, action.busy ? '处理中…' : action.message);
    }
    function resourceState(state) {
      if (state.error) return box('error', h('span', { role: 'alert' }, state.error.message),
        state.error.status === 401 && h('a', { href: '/work-pulse/auth/start' }, '飞书登录'),
        button('重新加载', state.refresh));
      return state.loading && h('p', { className: 'wp-muted', role: 'status' }, '正在读取…');
    }
    function Dialog({ title, close, drawer, children }) {
      const ref = useRef(null);
      useEffect(() => {
        const dialog = ref.current;
        dialog?.showModal();
        return () => dialog?.close();
      }, []);
      return h('dialog', { ref, className: drawer ? 'wp-dialog wp-drawer' : 'wp-dialog', 'aria-label': title,
        onCancel: e => { e.preventDefault(); close(); } }, box('card-head', h('h2', null, title), button('关闭', close)), children);
    }
    const rowsOf = (data, name) => Array.isArray(data) ? data : (data?.[name] || data?.items || []);
    function countDays(days, entries) {
      const byDate = new Map(days.map(d => [d.date, { ...d, entryCount: 0, hours: Array(24).fill(0) }]));
      for (const e of entries) {
        const at = e.occurredAt;
        if (!Number.isFinite(Date.parse(at))) continue;
        const day = byDate.get(e.businessDate || dateOf(new Date(at)));
        if (day) { day.entryCount++; day.hours[Number(clock(at).slice(0, 2))]++; }
      }
      return [...byDate.values()];
    }
    const palette = ['#edf2ef', '#dcfce7', '#abedc1', '#6ed992', '#28ae5c', '#148148'];
    function heatColor(count, max) {
      return !count ? palette[0] : palette[Math.min(5, Math.max(1, Math.ceil(5 * count / (max || 1))))];
    }
    function HourGrid({ days, compact = false }) {
      const max = Math.max(1, ...days.flatMap(d => d.hours || []));
      return box('scroll', h('table', { className: 'wp-heat', 'aria-label': '逐小时活动记录' },
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, '日期'),
          ...Array.from({ length: 24 }, (_, i) => h('th', { key: i, scope: 'col', title: i + ':00' }, i + ':00')),
          !compact && h('th', null, '专注'))),
        h('tbody', null, ...days.map(day => h('tr', { key: day.date },
          h('th', { scope: 'row', title: day.date }, compact ? day.label || day.date : day.date),
          ...Array.from({ length: 24 }, (_, i) => {
            const count = Number(day.hours?.[i]) || 0;
            const color = heatColor(count, max);
            return h('td', { key: i, style: { background: color, color: color === palette[5] ? '#fff' : '#164c2b' },
              title: day.date + ' ' + i + ':00 · ' + count + ' 条' }, count);
          }), !compact && h('th', null, hours(day.activeSeconds)))))));
    }
    function table(headers, rows) {
      return box('scroll', h('table', { className: 'wp-table' },
        h('thead', null, h('tr', null, ...headers.map(name => h('th', { key: name }, name)))),
        h('tbody', null, ...rows.map(([key, ...cells]) => h('tr', { key }, ...cells.map((v, i) => h('td', { key: i }, v)))))));
    }
