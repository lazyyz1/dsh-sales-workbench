(() => {
const bundle = {
  id: 'dsh-work-journal',
  factory(require) {
    const { createElement: h, useEffect, useState } = require('react');
    const panelId = 'work-journal';
    const tabs = [['today', '今天'], ['reports', '日报'], ['settings', '设置']];
    const states = { draft: '草稿', pending: '待发布', retry: '待重试', published: '已发布', cancelled: '已停止发布' };
    // 源自销售 Harness 内嵌样式 sales-inbox/client-src/styles.js。沿用相同的 token、页宽、页签、控件和列表行。
    const css = `
      .journal-native {
        --ink: var(--dsw-alias-label-primary, #0f1115);
        --muted: var(--dsw-alias-label-secondary, #61666b);
        --subtle: var(--dsw-alias-label-tertiary, #81858c);
        --paper: var(--dsw-alias-bg-base, #ffffff);
        --soft: var(--dsw-alias-bg-secondary, light-dark(#f9fafb, color-mix(in srgb, var(--ink) 5%, var(--paper))));
        --hover: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06));
        --line: color-mix(in srgb, var(--ink) 8%, transparent);
        --line-strong: color-mix(in srgb, var(--ink) 12%, transparent);
        --accent: var(--dsw-alias-state-business-primary, #4176e6);
        --red: var(--dsw-alias-state-danger-primary, light-dark(#c62f35, #ff9092));
        background: var(--paper); color: var(--ink); min-width: 0; min-height: 100%; font-size: 14px; line-height: 1.5;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Helvetica, Arial, sans-serif;
      }
      .journal-native *, .journal-native *::before { box-sizing: border-box; }
      .journal-native :is(h1,h2,p,dl,dd) { margin: 0; }
      .journal-native h1 { font-size: 20px; font-weight: 500; line-height: 28px; }
      .journal-native h2 { font-size: 16px; font-weight: 500; line-height: 24px; }
      .journal-native :is(button,input,textarea) { font: inherit; color: inherit; }
      .journal-native :is(button,input,textarea,a):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
      .journal-native .journal-page { max-width: 1008px; margin: 0 auto; padding: 28px 24px 40px; display: grid; gap: 18px; min-width: 0; }
      .journal-native .journal-tabs { display: flex; flex-wrap: wrap; gap: 4px; }
      .journal-native .journal-tab { height: 28px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent;
        color: var(--muted); font-size: 13px; cursor: pointer; }
      .journal-native .journal-tab:hover { color: var(--ink); }
      .journal-native .journal-tab[aria-current="page"] { background: var(--hover); color: var(--ink); }
      .journal-native .journal-section { display: grid; gap: 10px; min-width: 0; }
      .journal-native .journal-toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; }
      .journal-native .journal-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: end; }
      .journal-native label { display: grid; min-width: 0; gap: 4px; }
      .journal-native :is(input,textarea) { min-width: 0; border: 1px solid var(--line-strong); border-radius: 8px;
        background: var(--paper); padding: 6px 9px; }
      .journal-native textarea { width: 100%; min-height: 80px; resize: vertical; }
      .journal-native .journal-button { align-self: end; min-height: 32px; padding: 5px 12px; border-radius: 8px;
        border: 1px solid var(--line-strong); background: var(--paper); cursor: pointer; }
      .journal-native .journal-primary { color: var(--paper); border-color: var(--ink); background: var(--ink); }
      .journal-native button:disabled { opacity: .5; cursor: default; }
      .journal-native .journal-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 12px; }
      .journal-native .journal-stat { background: var(--soft); border-radius: 16px; padding: 14px 16px; }
      .journal-native .journal-stat dt, .journal-native .journal-muted { color: var(--muted); font-size: 13px; }
      .journal-native .journal-stat dd { font-size: 22px; font-weight: 500; font-variant-numeric: tabular-nums; }
      .journal-native .journal-list { list-style: none; margin: 0; padding: 0; }
      .journal-native .journal-row { min-width: 0; padding: 10px 8px; border-bottom: 1px solid var(--line); }
      .journal-native .journal-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
      .journal-native .journal-tag { padding: 1px 8px; border-radius: 999px; background: var(--hover); color: var(--muted); font-size: 12px; }
      .journal-native .journal-text { white-space: pre-wrap; overflow-wrap: anywhere; }
      .journal-native .journal-preview { border: 1px solid var(--line); border-radius: 16px; padding: 14px 16px; }
      .journal-native .journal-error { color: var(--red); }
      .journal-native a { color: var(--accent); }
      @media (max-width: 540px) { .journal-native .journal-page { padding: 18px 16px 32px; } }
    `;

    async function call(action, { signal, body } = {}) {
      const response = await fetch('/office-api/work-journal/' + action, body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
      } : { signal });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.error || '工作记录暂不可用');
      }
      return response.json();
    }

    const button = (label, props) => h('button', { className: 'journal-button', type: 'button', ...props }, label);
    const stat = (label, value) => h('div', { key: label, className: 'journal-stat' }, h('dt', null, label), h('dd', null, value));
    const timeLabel = (entry, timezone) => entry.start ? entry.start + '–' + entry.end
      : new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .format(entry.createdAt);

    function Panel() {
      const [tab, setTab] = useState('today');
      const [today, setToday] = useState(null);
      const [history, setHistory] = useState([]);
      const [refresh, setRefresh] = useState(0);
      const [text, setText] = useState('');
      const [start, setStart] = useState('');
      const [end, setEnd] = useState('');
      const [draft, setDraft] = useState(null);
      const [selected, setSelected] = useState('');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');

      useEffect(() => {
        const controller = new AbortController();
        call('timeline', { signal: controller.signal }).then(setToday).catch(failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        if (tab === 'reports') call('history', { signal: controller.signal }).then(result => setHistory(result.reports)).catch(failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
      }, [tab, refresh]);

      async function submit(action) {
        setBusy(true);
        setError('');
        setNotice('');
        try {
          if (action === 'entry') {
            await call('entry', { body: { text, start, end } });
            setText('');
            setStart('');
            setEnd('');
            setNotice('已保存到今天的时间线');
          } else {
            const date = selected || today.date;
            setDraft({ date, ...(await call('draft', { body: { date } })) });
          }
          setRefresh(value => value + 1);
        } catch (failure) {
          setError(failure.message);
        } finally {
          setBusy(false);
        }
      }

      const todayView = today && h('div', { className: 'journal-section' },
        h('dl', { className: 'journal-stats' }, [stat('补录条数', today.stats.manualEntries),
          stat('有效办公时长', '待接入'), stat('专注时长', '待接入')]),
        h('form', { className: 'journal-section', onSubmit: event => { event.preventDefault(); void submit('entry'); } },
          h('label', null, h('h2', null, '补录工作'), h('textarea', { required: true, maxLength: 1200, value: text,
            placeholder: '记录工作进展，可用 #标签 归类', onChange: event => setText(event.target.value) })),
          h('div', { className: 'journal-actions' },
            h('label', null, '开始时间（选填）', h('input', { type: 'time', value: start, onChange: event => setStart(event.target.value) })),
            h('label', null, '结束时间（选填）', h('input', { type: 'time', value: end, onChange: event => setEnd(event.target.value) })),
            button('保存记录', { type: 'submit', className: 'journal-button journal-primary', disabled: busy || !text.trim() }))),
        h('h2', null, '时间线'),
        today.entries.length ? h('ol', { className: 'journal-list' }, today.entries.map(entry => h('li', { key: entry.id, className: 'journal-row' },
          h('time', { className: 'journal-muted' }, timeLabel(entry, today.timezone)), h('p', { className: 'journal-text' }, entry.text),
          entry.tags.length > 0 && h('div', { className: 'journal-tags' }, entry.tags.map(tag => h('span', { className: 'journal-tag', key: tag }, '#' + tag))))))
          : h('p', { className: 'journal-muted' }, '今天还没有工作记录。'));

      const reportView = today && h('div', { className: 'journal-section' },
        h('div', { className: 'journal-toolbar' }, h('h2', null, '日报草稿'),
          button(busy ? '生成中…' : '生成草稿', { className: 'journal-button journal-primary', disabled: busy, onClick: () => submit('draft') })),
        h('div', { className: 'journal-muted' }, (selected || today.date) + ' · ' + today.cutoff + ' 后自动发布'),
        draft && h('div', { className: 'journal-preview journal-section' },
          h('p', { className: 'journal-muted' }, draft.date + ' · ' + (draft.source === 'model' ? 'AI 整理' : '按补录整理')),
          h('p', { className: 'journal-text' }, draft.text)),
        h('h2', null, '历史日报'),
        history.length ? h('ul', { className: 'journal-list' }, history.map(item => h('li',
          { key: item.date, className: 'journal-row journal-toolbar' },
          h('span', null, item.date, ' · ', states[item.state] || item.state),
          h('div', { className: 'journal-actions' },
            button('预览草稿', { disabled: busy, onClick: () => { setSelected(item.date); setDraft(item.draft && { date: item.date, ...item.draft }); } }),
            item.published?.url && h('a', { href: item.published.url, target: '_blank', rel: 'noopener noreferrer' }, '查看飞书详报')))))
          : h('p', { className: 'journal-muted' }, '暂无历史日报。'));

      return h('section', { className: 'journal-native', 'aria-label': '工作记录' }, h('style', null, css),
        h('div', { className: 'journal-page' }, h('h1', null, '工作记录'),
          h('nav', { className: 'journal-tabs', 'aria-label': '工作记录页签' }, tabs.map(([id, label]) => h('button', {
            key: id, type: 'button', className: 'journal-tab', 'aria-current': tab === id ? 'page' : undefined,
            onClick: () => { setTab(id); setError(''); setNotice(''); },
          }, label))),
          error && h('p', { role: 'alert', className: 'journal-error' }, error),
          notice && h('p', { role: 'status', className: 'journal-muted' }, notice),
          tab === 'settings' ? h('div', { className: 'journal-section' }, h('h2', null, '采集说明'),
            h('p', { className: 'journal-muted' }, '电脑活动采集尚未接入，当前支持手动补录。'),
            h('h2', null, '隐私说明'),
            h('p', { className: 'journal-muted' }, '补录内容用于生成个人日报。请勿录入密码、密钥或无关的个人信息。日报按公司授权范围开放。'))
            : tab === 'reports' ? reportView : todayView,
          !today && !error && tab !== 'settings' && h('p', { role: 'status', className: 'journal-muted' }, '正在加载工作记录…')));
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panelId }, () => h(Panel)));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: panelId, order: 3, label: () => '工作记录',
        }, () => h('svg', { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
          h('rect', { x: 5, y: 3, width: 14, height: 18, rx: 2 }), h('path', { d: 'M9 8h6M9 12h6M9 16h4' }))));
      },
    };
  },
};
window.__ModuleLoader__.load(bundle);
})();
