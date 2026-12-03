(() => {
const bundle = {
  id: 'dsh-work-pulse',
  factory(require, options = {}) {
    const { createElement: h, Fragment, useEffect, useState, useRef } = require('react');
    const contract = {
  "CATEGORY_LABELS": {
    "communication": "沟通",
    "writing": "写作",
    "editing": "创作剪辑",
    "development": "开发",
    "research": "调研分析",
    "customer": "客户跟进",
    "other": "其他办公"
  },
  "DEPARTMENTS": [
    {
      "id": "sales",
      "label": "私域销售部",
      "usesSalesDailyAttach": true
    },
    {
      "id": "hr",
      "label": "人事部",
      "usesSalesDailyAttach": false
    },
    {
      "id": "am",
      "label": "客户经理部",
      "usesSalesDailyAttach": false
    },
    {
      "id": "production",
      "label": "拍剪部",
      "usesSalesDailyAttach": false
    },
    {
      "id": "general",
      "label": "运营与通用",
      "usesSalesDailyAttach": false
    }
  ],
  "REPORT_TEMPLATES": [
    {
      "id": "outcome-daily",
      "name": "成果导向日报",
      "summary": "以业务成果和价值输出为核心，弱化过程流水账，适合日常汇报。",
      "badge": "默认",
      "departments": [
        "all"
      ],
      "sections": [
        "今日核心产出",
        "分时段工作轨迹",
        "应用与专注统计",
        "部门业务实绩",
        "待推进与明日计划"
      ]
    },
    {
      "id": "trajectory-daily",
      "name": "AI 工作轨迹日报",
      "summary": "基于全天桌面活动时间线自动整理，清晰呈现各时段精力分配。",
      "badge": "轨迹",
      "departments": [
        "all"
      ],
      "sections": [
        "今日时间分布概览",
        "上午/下午/晚间轨迹",
        "应用时长 Top5",
        "关键交付物",
        "明日重点"
      ]
    },
    {
      "id": "sales-battle-daily",
      "name": "销售战报型日报",
      "summary": "融合企微新客、有效沟通、电话录音、成交与全天工作轨迹。",
      "badge": "销售",
      "departments": [
        "sales"
      ],
      "sections": [
        "今日销售核心战果",
        "重点客户推进明细",
        "全天工作时间线",
        "应用与首响效率",
        "明日跟进计划"
      ]
    },
    {
      "id": "production-delivery-daily",
      "name": "拍剪交付日报",
      "summary": "突出视频脚本、剪映/PR 成片进度、素材交付与修改卡点。",
      "badge": "拍剪",
      "departments": [
        "production"
      ],
      "sections": [
        "今日成片与交付清单",
        "制作中项目进度",
        "剪辑与创作时长统计",
        "需协作/素材卡点",
        "明日排期"
      ]
    },
    {
      "id": "hr-ops-daily",
      "name": "人事招聘与事务日报",
      "summary": "梳理招聘筛选、面试推进、入离职办理与考勤行政事务。",
      "badge": "人事",
      "departments": [
        "hr"
      ],
      "sections": [
        "招聘与面试进展",
        "员工关系与考勤处理",
        "文档与制度工作",
        "待确认事项",
        "明日安排"
      ]
    },
    {
      "id": "am-service-daily",
      "name": "客户经理服务日报",
      "summary": "汇总在服客户交付进度、问题响应、续费预警与满意度推进。",
      "badge": "客经",
      "departments": [
        "am"
      ],
      "sections": [
        "今日重点客户服务",
        "交付里程碑与风险",
        "沟通与工单统计",
        "待跨部门协同",
        "明日跟进"
      ]
    },
    {
      "id": "boss-one-minute",
      "name": "老板一分钟日报",
      "summary": "极简高管视角：3 条结果 + 1 个卡点 + 1 句明日动作。",
      "badge": "精简",
      "departments": [
        "all"
      ],
      "sections": [
        "核心结果（3条）",
        "当前最大卡点",
        "明日最优先动作"
      ]
    },
    {
      "id": "top3-daily",
      "name": "TOP3 重点日报",
      "summary": "只保留当天最重要的三件事与可验证产出，拒绝流水账。",
      "badge": "聚焦",
      "departments": [
        "all"
      ],
      "sections": [
        "TOP 1 核心产出",
        "TOP 2 关键推进",
        "TOP 3 支撑事项",
        "明日 TOP 3"
      ]
    },
    {
      "id": "custom-daily",
      "name": "自定义模板",
      "summary": "按你输入的自定义指令和结构生成个性化日报/周报/月报。",
      "badge": "自定义",
      "departments": [
        "all"
      ],
      "sections": [
        "按自定义指令生成"
      ]
    }
  ],
  "WORK_PULSE_API_PREFIX": "/work-pulse/api/v1",
  "MAX_DATE_RANGE_DAYS": 366
};
    const { CATEGORY_LABELS, DEPARTMENTS, REPORT_TEMPLATES, WORK_PULSE_API_PREFIX, MAX_DATE_RANGE_DAYS } = contract;
    const navigation = {
      overview: '今日工作', tasks: '待办', report: '生成报告', timeline: '工作时间线',
      heatmap: '时段热力图', apps: '应用记录', history: '历史报告', team: '团队巡检', settings: '设备与隐私设置',
    };
    const sourceLabels = {
      auto_l1: '自动记录', vision_l2: '画面理解', manual: '手动补录', task_done: '任务完成',
      feishu_bot: '飞书补录', sales_fact: '销售实绩', hr_fact: '人事实绩',
    };
    const timeZone = 'Asia/Shanghai';
    const idPath = encodeURIComponent;
    const category = key => CATEGORY_LABELS[key] || '其他办公';
    const hours = seconds => Number.isFinite(Number(seconds)) && seconds != null
      ? (Number(seconds) / 3600).toFixed(1) + 'h' : '—';
    const dateOf = value => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit',
      day: '2-digit' }).format(value);
    const clock = value => !value || !Number.isFinite(Date.parse(value)) ? '—' :
      new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(value));
    function shiftDay(date, days) {
      const d = new Date(date + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + days);
      return d.toISOString().slice(0, 10);
    }
    function period(kind, day = dateOf(new Date())) {
      let from = day;
      if (kind === 'weekly') from = shiftDay(day, -((new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7));
      if (kind === 'monthly') from = day.slice(0, 8) + '01';
      return { from, to: day };
    }
    const validRange = ({ from, to }) => Boolean(from && to && from <= to &&
      (Date.parse(to) - Date.parse(from)) / 86400000 < MAX_DATE_RANGE_DAYS);
    const query = (path, values) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(values)) if (value != null && value !== '') params.set(key, value);
      return path + (params.size ? '?' + params : '');
    };
    function safeLink(value) {
      if (typeof value !== 'string' || /[\\\s\u0000-\u001f]/.test(value)) return '';
      if (/^\/work-pulse(?:[/?#]|$)/.test(value)) return value;
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password &&
          /(^|\.)(feishu\.cn|larksuite\.com)$/i.test(url.hostname) ? url.href : '';
      } catch { return ''; }
    }
    async function request(path, { method = 'GET', body, version, signal } = {}) {
      const headers = { Accept: 'application/json' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (version != null) headers['If-Match'] = String(version);
      const res = await fetch(WORK_PULSE_API_PREFIX + path, { method, credentials: 'same-origin',
        cache: 'no-store', headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
      const data = res.status === 204 ? {} : await res.json().catch(() => null);
      if (!res.ok || data == null || data.ok === false) {
        const message = [409, 412].includes(res.status) ? '数据已更新，请刷新后重试。' :
          (data?.error?.message || data?.message || data?.error || '工作脉搏服务暂不可用');
        throw Object.assign(new Error(String(message)), { status: res.status });
      }
      return { data, status: res.status };
    }
    async function read(path, signal) { return (await request(path, { signal })).data; }
    function useResource(path, load = read) {
      const [tick, setTick] = useState(0);
      const [snapshot, setSnapshot] = useState({});
      const key = path + ':' + tick;
      useEffect(() => {
        if (!path) return;
        const ctrl = new AbortController();
        load(path, ctrl.signal).then(data => {
          if (!ctrl.signal.aborted) setSnapshot({ key, path, data });
        }, error => { if (!ctrl.signal.aborted) setSnapshot({ key, error }); });
        return () => ctrl.abort();
      }, [key]);
      return { ...(path && (snapshot.key === key || snapshot.path === path) ? snapshot : { loading: Boolean(path) }), refresh: () => setTick(n => n + 1) };
    }
    function useAction() {
      const [busy, setBusy] = useState(false);
      const [message, setMessage] = useState('');
      const [error, setError] = useState('');
      const pending = useRef(null);
      useEffect(() => () => pending.current?.abort(), []);
      async function run(work, success = '') {
        if (pending.current) return;
        const ctrl = new AbortController();
        pending.current = ctrl;
        setBusy(true); setError(''); setMessage('');
        try {
          await work(ctrl.signal);
          if (!ctrl.signal.aborted) setMessage(success);
        } catch (err) {
          if (!ctrl.signal.aborted) setError(err.message);
        } finally {
          pending.current = null;
          if (!ctrl.signal.aborted) setBusy(false);
        }
      }
      return { busy, message, error, run };
    }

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

    const styles = `
.wp-root {
  --line:rgba(15,23,42,.08);
  --green:#16a34a;
  --ink:#17251c;
  --muted:#59665e;
  display:grid;
  grid-template-columns:202px minmax(0,1fr);
  min-height:100dvh;
  color:var(--ink);
  background:#f7f8fa;
  font:14px/1.55 Inter,"Segoe UI","Microsoft YaHei",sans-serif;
  font-variant-numeric:tabular-nums;
  color-scheme:light;
}

.wp-root *,.wp-dialog * {
  box-sizing:border-box;
}

.wp-root h1,.wp-root h2,.wp-root h3,.wp-root p,.wp-root dl,.wp-root dd {
  margin:0;
}

.wp-root h1 {
  font-size:clamp(24px,3vw,34px);
  line-height:1.2;
  letter-spacing:-.045em;
}

.wp-root h2 {
  font-size:17px;
  letter-spacing:-.025em;
}

.wp-root h3 {
  font-size:15px;
}

.wp-root a {
  color:#10743a;
  text-decoration:underline;
  text-underline-offset:3px;
}

.wp-root button,.wp-root input,.wp-root select,.wp-root textarea {
  font:inherit;
  color:inherit;
}

.wp-root button,.wp-root select,.wp-root input:not([type=checkbox]),.wp-root textarea {
  border:1px solid #d8e0da;
  border-radius:8px;
  background:#fff;
  padding:7px 11px;
  min-height:36px;
}

.wp-root button,.wp-root select {
  cursor:pointer;
}

.wp-root button {
  font-weight:550;
  white-space:nowrap;
}

.wp-root button:hover:not(:disabled) {
  background:#eff8f1;
  border-color:#acd6b7;
}

.wp-root button:disabled {
  opacity:.55;
  cursor:wait;
}

.wp-root :focus-visible {
  outline:3px solid #15964e;
  outline-offset:2px;
}

.wp-root input[type=checkbox] {
  accent-color:var(--green);
  width:16px;
  height:16px;
}

.wp-root textarea {
  width:100%;
  min-height:100px;
  resize:vertical;
}

.wp-root button.wp-primary {
  background:#168843;
  color:#fff;
  border-color:#168843;
}

.wp-root button.wp-primary:hover:not(:disabled) {
  background:#107138;
}

.wp-nav {
  background:white;
  border-right:1px solid var(--line);
  padding:26px 14px;
  display:flex;
  flex-direction:column;
  gap:5px;
}

.wp-brand {
  display:flex;
  align-items:center;
  gap:10px;
  font-weight:720;
  font-size:18px;
  letter-spacing:-.04em;
  padding:0 9px 26px;
}

.wp-brand-mark {
  background:#16a34a;
  color:white;
  border-radius:10px;
  display:grid;
  place-items:center;
  width:34px;
  height:34px;
}

.wp-nav button {
  display:flex;
  align-items:center;
  gap:12px;
  text-align:left;
  width:100%;
  background:transparent;
  border:0;
  color:#506057;
  padding:10px 14px;
  font-weight:500;
}

.wp-nav button[aria-current=page] {
  background:#ecfdf5;
  color:#117a3a;
  font-weight:650;
}

.wp-nav .wp-identity {
  margin-top:auto;
  padding:28px 12px 0;
  color:var(--muted);
  font-size:13px;
}

.wp-nav button[data-settings=true] {
  margin-top:18px;
  border-top:1px solid var(--line);
  border-radius:0;
}

.wp-main {
  margin:0 auto;
  width:100%;
  max-width:1520px;
  min-width:0;
  padding:32px clamp(18px,3.2vw,52px) 48px;
}

.wp-top,.wp-row,.wp-card-head,.wp-check,.wp-segments,.wp-privacy {
  display:flex;
  align-items:center;
  gap:10px;
  flex-wrap:wrap;
}

.wp-top,.wp-card-head {
  justify-content:space-between;
}

.wp-top {
  margin-bottom:25px;
}

.wp-top time,.wp-muted,.wp-field>span {
  color:var(--muted);
  font-size:12px;
}

.wp-top time {
  display:block;
  margin-bottom:6px;
  letter-spacing:.04em;
}

.wp-stack {
  display:grid;
  align-content:start;
  gap:16px;
  min-width:0;
}

.wp-card,.wp-panel {
  border:1px solid rgba(15,23,42,.08);
  border-radius:14px;
  background:#ffffff;
  padding:clamp(15px,2vw,25px);
  min-width:0;
}

.wp-card-head {
  margin-bottom:16px;
}

.wp-card-head:only-child {
  margin:0;
}

.wp-summary {
  border-radius:9px;
  background:#ecfdf5;
  color:#165e37;
  padding:13px 15px;
  margin-bottom:18px;
}

.wp-privacy {
  font-size:12px;
  color:#23653d;
}

.wp-kpis {
  display:flex;
  flex-wrap:wrap;
  gap:18px 0;
}

.wp-kpis>div {
  flex:1;
  min-width:110px;
  padding:0 16px;
  border-left:1px solid var(--line);
}

.wp-kpis>div:first-child {
  padding-left:0;
  border:0;
}

.wp-kpis dt {
  font-size:12px;
  color:var(--muted);
}

.wp-kpis dd {
  font-size:clamp(21px,2vw,30px);
  font-weight:650;
  letter-spacing:-.045em;
}

.wp-scroll {
  max-width:100%;
  overflow:auto;
}

.wp-heat {
  width:100%;
  min-width:745px;
  border-spacing:3px 5px;
  table-layout:fixed;
}

.wp-heat th {
  font-size:10px;
  font-weight:500;
  color:var(--muted);
  white-space:nowrap;
}

.wp-heat th:first-child {
  width:74px;
  text-align:left;
}

.wp-heat td {
  text-align:center;
  border-radius:4px;
  height:29px;
  font:600 11px/1.2 Inter,sans-serif;
}

.wp-devices,.wp-board,.wp-templates,.wp-split {
  display:grid;
  gap:12px;
}

.wp-devices {
  grid-template-columns:repeat(auto-fit,minmax(min(265px,100%),1fr));
}

.wp-device,.wp-task,.wp-lane,.wp-note {
  border:1px solid var(--line);
  border-radius:10px;
  padding:14px;
}

.wp-device .wp-card-head {
  margin-bottom:10px;
}

.wp-display {
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:8px;
  padding:10px 0;
  border-bottom:1px solid var(--line);
}

.wp-display:last-child {
  border:0;
}

.wp-check {
  gap:6px;
  font-size:13px;
}

.wp-pill {
  font-size:11px;
  padding:3px 8px;
  border-radius:99px;
  background:#f0f3f1;
  color:#4c5b52;
  display:inline-flex;
  white-space:nowrap;
}

.wp-pill[data-tone=ok],.wp-pill[data-tone=customer] {
  color:#126431;
  background:#dcfce7;
}

.wp-pill[data-tone=communication] {
  color:#245888;
  background:#e6f2ff;
}

.wp-pill[data-tone=editing] {
  color:#63468e;
  background:#f0eafa;
}

.wp-pill[data-tone=writing] {
  color:#7c512a;
  background:#fbefdd;
}

.wp-pill[data-tone=development] {
  color:#264d72;
  background:#e8eff8;
}

.wp-pill[data-tone=research] {
  color:#286862;
  background:#e5f4f2;
}

.wp-pill[data-tone=high] {
  color:#a13730;
  background:#fcebe8;
}

.wp-segments {
  gap:2px;
  padding:3px;
  background:#edf1ee;
  border-radius:10px;
}

.wp-segments button {
  border:0;
  background:transparent;
  min-height:29px;
  padding:4px 10px;
  font-size:13px;
}

.wp-segments button[aria-pressed=true] {
  background:#fff;
  color:#166638;
  box-shadow:0 1px 3px #142d1817;
}

.wp-field {
  display:grid;
  gap:5px;
  min-width:0;
}

.wp-field input,.wp-field select {
  max-width:100%;
}

.wp-dialog {
  border:1px solid var(--line);
  border-radius:14px;
  width:min(500px,94vw);
  max-height:88dvh;
  overflow:auto;
  padding:24px;
  color:var(--ink);
  box-shadow:0 16px 80px #142d1826;
}

.wp-dialog::backdrop {
  background:#14241a55;
}

.wp-drawer {
  margin:0 0 0 auto;
  height:100dvh;
  max-height:100dvh;
  border-radius:14px 0 0 14px;
}

.wp-dialog .wp-stack {
  gap:14px;
}

.wp-notice,.wp-error,.wp-empty {
  padding:12px 15px;
  border-radius:8px;
  font-size:13px;
}

.wp-notice,.wp-empty {
  background:#f1f6f2;
  color:#47614f;
}

.wp-error {
  background:#fff1ed;
  color:#982f20;
}

.wp-error>* {
  margin-right:8px;
}

.wp-table {
  width:100%;
  border-collapse:collapse;
}

.wp-table th,.wp-table td {
  text-align:left;
  padding:11px 9px;
  border-bottom:1px solid var(--line);
  vertical-align:middle;
}

.wp-table th {
  font-size:12px;
  color:var(--muted);
  white-space:nowrap;
}

.wp-table tr:last-child td {
  border:0;
}

.wp-timeline {
  list-style:none;
  margin:0;
  padding:0 0 0 12px;
}

.wp-timeline li {
  position:relative;
  padding:0 0 16px 22px;
  border-left:1px solid #a9d9b8;
}

.wp-timeline li:last-child {
  padding-bottom:0;
}

.wp-timeline li:before {
  content:'';
  position:absolute;
  left:-5px;
  top:19px;
  width:9px;
  height:9px;
  border-radius:50%;
  background:var(--green);
  outline:3px solid #ecfdf5;
}

.wp-note p,.wp-task p {
  margin:8px 0;
  white-space:pre-wrap;
  overflow-wrap:anywhere;
}

.wp-note time {
  font-weight:650;
}

.wp-board,.wp-templates {
  grid-template-columns:repeat(3,minmax(0,1fr));
}

.wp-lane {
  background:#f6f8f6;
}

.wp-task {
  background:#fff;
  display:grid;
  gap:7px;
}

.wp-task h3 {
  overflow-wrap:anywhere;
}

.wp-task-group {
  display:grid;
  gap:8px;
}

.wp-task-group h3 {
  margin:10px 0 2px;
}

.wp-split {
  grid-template-columns:minmax(0,1.45fr) minmax(250px,.85fr);
  align-items:start;
}

.wp-templates button {
  display:grid;
  align-content:start;
  gap:6px;
  text-align:left;
  white-space:normal;
  min-height:107px;
  padding:12px;
}

.wp-templates button[aria-pressed=true] {
  border-color:#16a34a;
  background:#ecfdf5;
}

.wp-templates small {
  color:var(--muted);
  font-size:11px;
  font-weight:400;
}

.wp-outline {
  padding-left:24px;
}

.wp-outline li {
  padding:6px 0;
}

.wp-editor {
  min-height:260px!important;
  font-family:ui-monospace,monospace!important;
}

.wp-year {
  display:grid;
  grid-template-rows:repeat(7,12px);
  grid-auto-flow:column;
  grid-auto-columns:12px;
  gap:4px;
  width:max-content;
}

.wp-year span {
  border-radius:3px;
}

.wp-bars {
  display:grid;
  gap:10px;
}

.wp-bar {
  display:grid;
  grid-template-columns:minmax(100px,.65fr) 2fr 50px;
  align-items:center;
  gap:12px;
}

.wp-bar-track {
  background:#eff5f0;
  height:12px;
  border-radius:3px;
  overflow:hidden;
}

.wp-bar-track i {
  display:block;
  height:100%;
  background:#22a658;
}

.wp-chart {
  display:flex;
  align-items:center;
  justify-content:center;
  gap:30px;
  flex-wrap:wrap;
}

.wp-legend {
  display:grid;
  gap:5px;
}

.wp-legend i {
  display:inline-block;
  width:10px;
  height:10px;
  border-radius:3px;
  margin-right:6px;
}

.wp-text {
  white-space:pre-wrap;
  overflow-wrap:anywhere;
}

@media(max-width:1000px) {
  .wp-root {
    grid-template-columns:164px minmax(0,1fr);
  }
  .wp-split {
    grid-template-columns:1fr;
  }
  .wp-board {
    grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));
  }
}

@media(max-width:700px) {
  .wp-root {
    display:block;
  }
  .wp-nav {
    padding:10px;
    flex-direction:row;
    align-items:center;
    overflow-x:auto;
    gap:3px;
    border-right:0;
    border-bottom:1px solid var(--line);
  }
  .wp-nav button {
    width:auto;
    flex:none;
    min-height:44px;
    padding:8px;
  }
  .wp-nav .wp-brand {
    padding:0 5px;
  }
  .wp-nav .wp-brand-name,.wp-nav .wp-identity,.wp-nav button svg {
    display:none;
  }
  .wp-nav button[data-settings=true] {
    margin:0;
    border:0;
  }
  .wp-main {
    padding:20px 12px 40px;
  }
  .wp-top {
    gap:12px;
    margin-bottom:16px;
  }
  .wp-templates {
    grid-template-columns:repeat(2,minmax(0,1fr));
  }
  .wp-kpis>div {
    min-width:80px;
    padding:0 8px;
  }
  .wp-root button {
    min-height:40px;
  }
  .wp-board {
    grid-template-columns:1fr;
  }
}

.wp-template-check {
  display:inline-grid;
  place-items:center;
  width:18px;
  height:18px;
  border-radius:50%;
  background:#16a34a;
  color:#fff;
  font-size:12px;
}
`;

    function OverviewView({ overview, viewer, personId, members, inspect, refresh, day }) {
      const [showPrevious, setPrevious] = useState(true);
      const [pairing, setPairing] = useState(false);
      const [pairId, setPairId] = useState('');
      const [code, setCode] = useState('');
      const [requested, setRequested] = useState({});
      const action = useAction();
      const own = personId === viewer.personId;
      const team = viewer.permissions?.includes('work-pulse:team:read');
      function devicePatch(device, policy) {
        return action.run(async () => {
          await request('/devices/' + idPath(device.deviceId) + '/policy', { method: 'PATCH', body: policy });
          setRequested(prev => ({ ...prev, [device.deviceId]: { ...prev[device.deviceId], ...policy } }));
          refresh();
        }, '设备策略已提交。');
      }
      const devices = overview.devices || [];
      const stats = overview.stats || {};
      const records = useResource(query('/timeline', { from: shiftDay(day, -2), to: day, personId }));
      const days = records.data && countDays(overview.days || [], rowsOf(records.data, 'entries'));
      return box('stack',
        row(h('span', { className: 'wp-privacy' }, icon('shield'), '截图分析后即刻销毁 · 敏感应用自动跳过'),
          team && select('选择员工', personId, id => inspect(id, 'overview'),
            [[viewer.personId, viewer.displayName + '（我）'], ...members.filter(m => m.personId !== viewer.personId).map(m => [m.personId, m.displayName || m.name])])),
        card('工作概览', muted(overview.person?.displayName || day),
          overview.summaryText && box('summary', overview.summaryText),
          kpis([['记录条数', stats.entryCount], ['专注时长', hours(stats.activeSeconds)], ['主要工作', stats.primaryCategory ? category(stats.primaryCategory) : '—']])),
        card('时段热力', check('展示前两日时段热力', showPrevious, setPrevious),
          resourceState(records), days && h(HourGrid, { days: showPrevious ? days : days.slice(-1), compact: true })),
        card('已连接的电脑与显示器', row(button('刷新设备', refresh), own && button('配对新电脑', () => setPairing(true))),
          devices.length ? box('devices', ...devices.map(device => {
            const policy = requested[device.deviceId] || {};
            const paused = policy.paused ?? device.paused;
            const enabled = d => policy.enabledDisplays ? policy.enabledDisplays.includes(d.id) : !!d.enabled;
            const pending = paused !== device.paused || device.displays?.some(d => enabled(d) !== !!d.enabled);
            return h('article', { className: 'wp-device', key: device.deviceId },
              box('card-head', row(icon('apps'), h('h3', null, device.deviceName)), pill(device.paused ? '已暂停' : device.online ? '在线' : '离线', device.online && !device.paused ? 'ok' : '')),
              row(pill('L1 · 活动记录'), pill('L2 · ' + (device.l2Enabled ? device.l2Status || '已开启' : '已关闭')),
                pending && pill('等待电脑应用'), own && button(paused ? '恢复记录' : '暂停记录', () => devicePatch(device, { paused: !paused }), { disabled: action.busy })),
              ...(device.displays || []).map(display => h('div', { key: display.id, className: 'wp-display' },
                check(display.label || display.id, enabled(display), checked => devicePatch(device, {
                  enabledDisplays: device.displays.filter(d => d.id === display.id ? checked : enabled(d)).map(d => d.id),
                }), !own || action.busy), muted(display.width + ' × ' + display.height))));
          })) : empty('还没有已配对的电脑。')),
        feedback(action),
        own && pairing && h(Dialog, { title: '配对新电脑', close: () => setPairing(false) },
          box('stack', muted('在电脑助手中查看配对编号和短码，核对后批准连接。'),
            field('配对编号', input(pairId, setPairId)), field('配对短码', input(code, setCode, { autoComplete: 'one-time-code' })),
            primary('批准配对', () => action.run(async () => {
              await request('/pairings/' + idPath(pairId.trim()) + '/approve', { method: 'POST', body: { shortCode: code.trim() } });
              setPairing(false); setPairId(''); setCode(''); refresh();
            }, '配对已批准。'), !pairId.trim() || !code.trim() || action.busy), feedback(action))));
    }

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

    const reportId = r => r?.id || r?.reportId;
    const revisionOf = r => r?.currentRevision ?? r?.current_revision ?? r?.revision ?? r?.version;
    const docUrl = r => r?.feishuDocUrl || r?.feishu_doc_url || r?.docUrl;
    function publishStatus(report) {
      const doc = report.docStatus || report.doc_status || 'draft';
      const status = report.rowStatus || report.row_status || 'pending';
      return row(pill((doc === 'doc_verified' ? '文档已核验 ' : '文档 ') + doc, doc === 'doc_verified' ? 'ok' : ''),
        muted('→'), pill((status === 'synced' ? '日报表已挂载 ' : '日报表 ') + status, status === 'synced' ? 'ok' : ''), reportLink(docUrl(report)));
    }
    async function jobResult(response, signal, progress) {
      if (response.status !== 202) return response.data;
      const jobId = response.data.jobId || response.data.job?.id || response.data.id;
      if (!jobId) throw new Error('服务已受理请求，但没有返回任务编号。');
      for (let i = 0; i < 180 && !signal.aborted; i++) {
        const data = await read('/jobs/' + idPath(jobId), signal);
        const job = data.job || data;
        if (job.status === 'completed') return job.result || job;
        if (['failed', 'needs_review', 'cancelled'].includes(job.status)) throw new Error(job.error || '任务需要复核。');
        if (job.result || job.doc_status || job.docStatus) progress?.(job.result || job);
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      throw new Error('任务仍在处理中，请稍后查看历史报告。');
    }
    async function resolveReport(response, signal, progress) {
      const result = await jobResult(response, signal, progress);
      const item = result.report || result;
      if (typeof item.markdown === 'string' && reportId(item)) return item;
      const id = reportId(item);
      if (!id) throw new Error('未收到生成的报告。');
      const data = await read('/reports/' + idPath(id), signal);
      return data.report || data;
    }
    function ReportView({ day }) {
      const [kind, setKind] = useState('daily');
      const [range, setRange] = useState(() => period('daily', day));
      const [templateId, setTemplate] = useState(REPORT_TEMPLATES[0].id);
      const [prompt, setPrompt] = useState('');
      const [draftPrompt, setDraftPrompt] = useState(null);
      const [report, setReport] = useState(null);
      const [markdown, setMarkdown] = useState('');
      const [conflict, setConflict] = useState(null);
      const action = useAction();
      const template = REPORT_TEMPLATES.find(t => t.id === templateId);
      const dirty = report && markdown !== report.markdown;
      function generate() {
        return action.run(async signal => {
          const response = await request('/reports/generate', { method: 'POST', signal,
            body: { reportType: kind, templateId, ...range, customPrompt: prompt } });
          const item = await resolveReport(response, signal);
          setReport(item); setMarkdown(item.markdown);
        }, '报告已生成。');
      }
      function save() {
        return action.run(async signal => {
          const id = reportId(report);
          let response;
          try {
            response = await request('/reports/' + idPath(id), { method: 'PATCH', signal, version: revisionOf(report), body: { markdown, version: revisionOf(report) } });
          } catch (err) {
            if ([409, 412].includes(err.status)) {
              const latest = await read('/reports/' + idPath(id), signal);
              setConflict(latest.report || latest);
            }
            throw err;
          }
          const updated = response.data.report || response.data;
          const data = revisionOf(updated) != null ? updated : await read('/reports/' + idPath(id), signal);
          const saved = data.report || data;
          setReport({ ...report, ...saved, markdown: saved.markdown ?? markdown }); setMarkdown(saved.markdown ?? markdown);
        }, '修改已保存。');
      }
      function publish() {
        return action.run(async signal => {
          const id = reportId(report);
          const progress = data => {
            const receipt = data.report || data;
            setReport(prev => ({ ...prev, ...receipt, docStatus: receipt.docStatus ?? receipt.doc_status ?? prev.docStatus,
              rowStatus: receipt.rowStatus ?? receipt.row_status ?? prev.rowStatus }));
          };
          try {
            const response = await request('/reports/' + idPath(id) + '/publish', { method: 'POST', body: {}, signal });
            progress(await jobResult(response, signal, progress));
          } finally {
            if (!signal.aborted) progress(await read('/reports/' + idPath(id), signal));
          }
        });
      }
      return box('stack', box('split',
        card('报告设置', null, box('stack',
          segments('报告类型', kind, k => { setKind(k); setRange(period(k, day)); }, [['daily', '日报'], ['weekly', '周报'], ['monthly', '月报']]),
          kind === 'daily' ? field('报告日期', input(range.to, date => setRange({ from: date, to: date }), { type: 'date' })) :
            rangePicker(range, setRange), h('h3', null, '选择模板'),
          box('templates', ...REPORT_TEMPLATES.map(t => button(h(Fragment, null,
            row(pill(t.badge, t.id === templateId ? 'ok' : ''), t.id === templateId && h('span', { className: 'wp-template-check', 'aria-label': '已选中' }, '✓')),
            h('strong', null, t.name), h('small', null, t.summary)), () => setTemplate(t.id), { key: t.id, 'aria-pressed': t.id === templateId }))),
          button('自定义提示词', () => setDraftPrompt(prompt)))),
        card('模板大纲预览', null, box('stack', h('strong', null, template.name), muted(range.from + ' 至 ' + range.to),
          h('ol', { className: 'wp-outline' }, ...template.sections.map(s => h('li', { key: s }, s))),
          prompt && h('p', { className: 'wp-text' }, prompt),
          primary('开始生成报告', generate, !validRange(range) || action.busy || !!dirty),
          dirty && muted('请先保存对当前报告的修改。')))),
        feedback(action), report && card(report.title || '报告正文', muted('修订 ' + (revisionOf(report) ?? '—')), box('stack',
          field('Markdown 正文', area(markdown, setMarkdown, { className: 'wp-editor' })),
          conflict && box('note', h('h3', null, '服务器最新修订 ' + revisionOf(conflict)),
            h('p', { className: 'wp-text' }, conflict.markdown),
            button('已核对最新版本，继续编辑草稿', () => { setReport(conflict); setConflict(null); })),
          row(button('保存修改', save, { disabled: !dirty || !!conflict || action.busy || revisionOf(report) == null }),
            primary('写入飞书详报并挂载日报表', publish, action.busy || !!dirty)), publishStatus(report))),
        draftPrompt !== null && h(Dialog, { title: '自定义报告指令', close: () => setDraftPrompt(null) }, box('stack',
          field('写作要求与结构', area(draftPrompt, setDraftPrompt)), primary('应用指令', () => { setPrompt(draftPrompt.trim()); setDraftPrompt(null); }))));
    }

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

    function DepartmentPulse({ data, period: boardPeriod, onNavigate }) {
      const members = data?.members || [];
      const metrics = data?.metrics || [];
      const heading = { am: '客户服务与交付', production: '拍剪制作与交付', 'work-pulse': '团队工作概览' }[data?.department] || '部门工作概览';
      function metricCard(m) {
        const active = m.metricId === 'wp.active_seconds';
        return h('div', { key: m.metricId, className: 'bb-mini-stat' },
          h('span', null, m.label || (active ? '有效办公时长' : m.metricId)),
          h('strong', null, active ? hours(m.value) : m.value == null ? '—' : m.value + (m.unit || '')),
          m.note && h('small', null, m.note));
      }
      const sections = data?.sections || [];
      return h('section', { className: 'bb-card' },
        h('div', { className: 'bb-card-head' }, h('h2', null, heading), h('a', { href: '/work-pulse?page=team' }, '团队巡检 ↗')),
        h('div', { className: 'bb-mini-metrics' }, ...metrics.filter(m => !sections.some(s => s.metricIds?.includes(m.metricId))).map(metricCard)),
        ...sections.map(s => h('section', { key: s.sectionId, className: 'bb-card' },
          h('h3', null, s.title || heading), s.subtitle && h('p', { className: 'bb-meta-line' }, s.subtitle),
          s.metricIds?.length > 0 && h('div', { className: 'bb-mini-metrics' }, ...metrics.filter(m => s.metricIds.includes(m.metricId)).map(metricCard)),
          ...(s.rows || []).map((r, i) => h('div', { className: 'bb-list-row', key: r.id || i },
            h('strong', null, String(r.label || r.title || r.name || '')), h('span', null, String(r.summary || r.status || '')),
            r.drilldown && button('查看', () => onNavigate?.(r.drilldown), { className: 'bb-btn-link' }))))),
        members.length ? h('div', { className: 'bb-table-wrap' }, h('table', { className: 'bb-table' },
          h('thead', null, h('tr', null, ...['成员', '专注时长', '工作摘要', '详报'].map(label => h('th', { key: label }, label)))),
          h('tbody', null, ...members.map(m => {
            const a = m.attributes || {};
            return h('tr', { key: m.personId }, h('td', null, m.name || m.displayName), h('td', null, hours(a['wp.active_seconds'])),
              h('td', null, a['wp.headline'] || '—'), h('td', null, reportLink(pulseReportHref(a['wp.report_ref'], m.personId), '详报 ↗') || '—'));
          })))) : h('p', { className: 'bb-meta-line' }, '本期暂无成员工作记录。'),
        ...(data?.focus || []).map(f => h('div', { key: f.id, className: 'bb-list-row' }, h('strong', null, f.name), f.nextAt,
          f.drilldown && button('查看进展', () => onNavigate?.(f.drilldown), { className: 'bb-btn-link' }))),
        ...(data?.alerts || []).map((a, i) => h('div', { key: a.id || i, className: 'bb-list-row' }, h('span', { className: 'bb-dot', 'data-tone': 'orange' }),
          a.label, a.drilldown && button('查看提醒', () => onNavigate?.(a.drilldown), { className: 'bb-btn-link' }))),
        boardPeriod?.from && h('small', null, boardPeriod.from + ' 至 ' + boardPeriod.to));
    }
    function pulseReportHref(ref, personId) {
      if (safeLink(ref)) return ref;
      return typeof ref === 'string' && /^[a-z0-9_-]{1,128}$/i.test(ref) ?
        query('/work-pulse', { report: ref, personId }) : '';
    }
    function registerDepartments() {
      const registry = window.__DSH_BOSS_BOARD__ ||= { _queued: [] };
      const remove = [];
      for (const [id, label] of [['work-pulse', '工作脉搏'], ['am', '客户经理交付'], ['production', '拍剪交付']]) {
        const descriptor = { label, render: DepartmentPulse, requiresSnapshot: true };
        if (registry.registerDepartmentView) remove.push(registry.registerDepartmentView(id, descriptor));
        else {
          const pair = [id, descriptor];
          registry._queued.push(pair);
          remove.push(() => {
            if (registry._queued.includes(pair)) registry._queued.splice(registry._queued.indexOf(pair), 1);
            const live = window.__DSH_BOSS_BOARD__;
            if (live.getDepartmentView?.(id)?.render === descriptor.render) live.unregisterDepartmentView(id);
          });
        }
      }
      return () => remove.forEach(dispose => dispose?.());
    }
    if (options.standalone) return { WorkPulseApp };
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(registerDepartments);
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'work-pulse' }, () => h(WorkPulseApp)));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'work-pulse', order: 3, label: () => '工作脉搏',
        }, () => icon('pulse')));
        ctx.inject(['layout'], scope => {
          const selectPanel = () => { if (/^#work-pulse(?:\?|$)/.test(window.location.hash)) scope.layout.selectPanel('work-pulse'); };
          queueMicrotask(selectPanel);
          window.addEventListener('hashchange', selectPanel);
          return () => window.removeEventListener('hashchange', selectPanel);
        });
      },
    };
  },
};
const standalone = window[Symbol.for('dsh-work-pulse.standalone-view')];
if (standalone) standalone(bundle.factory);
else window.__ModuleLoader__.load(bundle);
})();
