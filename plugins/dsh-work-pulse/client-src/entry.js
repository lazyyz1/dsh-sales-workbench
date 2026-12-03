(() => {
const bundle = {
  id: 'dsh-work-pulse',
  factory(require, options = {}) {
    const { createElement: h, Fragment, useEffect, useState, useRef } = require('react');
    /* @frozen-contract */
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
