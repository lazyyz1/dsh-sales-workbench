    const OVL_POS = 'dsh-sales-inbox.pos.v2';
    const OVL_OPEN = 'dsh-sales-inbox.open';
    const OVL_W = 296;

    const overlayStyles = `
      .sales-ovl-root { position: fixed; z-index: 60; font-size: 12px; }
      .sales-ovl-card {
        width: 100%; box-sizing: border-box;
        background: var(--dsw-alias-bg-base, #fafbfc); color: var(--dsw-alias-label-primary, #1a1a1f);
        border: 1px solid var(--dsw-alias-line-secondary, rgba(0,0,0,.12)); border-radius: 10px;
        box-shadow: 0 8px 24px rgba(0,0,0,.14); overflow: hidden;
      }
      .sales-ovl-head { display: flex; align-items: center; gap: 7px; padding: 8px 10px; cursor: pointer; user-select: none; }
      .sales-ovl-title { flex: 1; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .sales-ovl-mark { color: var(--dsw-alias-label-tertiary, #76768a); font-size: 11px; }
      .sales-ovl-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
      .sales-ovl-body { border-top: 1px solid var(--dsw-alias-line-secondary, rgba(0,0,0,.12)); padding: 6px 10px 10px; }
      .sales-ovl-row { display: flex; align-items: baseline; gap: 6px; padding: 4px 0; }
      .sales-ovl-k { color: var(--dsw-alias-label-tertiary, #76768a); flex: none; width: 62px; }
      .sales-ovl-v { flex: 1; overflow-wrap: anywhere; }
      .sales-ovl-actions { display: flex; gap: 6px; margin-top: 8px; }
      .sales-ovl-btn {
        flex: 1; border: 1px solid var(--dsw-alias-line-secondary, rgba(0,0,0,.12)); border-radius: 6px;
        background: transparent; color: inherit; padding: 5px 6px; cursor: pointer; font-size: 12px;
      }
      .sales-ovl-btn:hover { background: var(--dsw-alias-bg-hover, rgba(0,0,0,.05)); }
      .sales-ovl-btn:disabled { opacity: .5; cursor: default; }
      .sales-ovl-err { color: var(--dsw-alias-state-danger-primary, #ff7875); margin-top: 6px; overflow-wrap: anywhere; }
      .sales-ovl-steps { margin-top: 8px; display: grid; gap: 3px; }
      .sales-ovl-step { display: flex; align-items: baseline; gap: 6px; overflow-wrap: anywhere; }
    `;

    function readOvlPos() {
      const fallback = { x: Math.max(16, window.innerWidth - OVL_W - 24), y: 72 };
      try {
        const raw = window.localStorage.getItem(OVL_POS);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
            return {
              x: Math.min(Math.max(parsed.x, 0), Math.max(0, window.innerWidth - OVL_W)),
              y: Math.min(Math.max(parsed.y, 0), Math.max(0, window.innerHeight - 60)),
            };
          }
        }
      } catch { return fallback; }
      return fallback;
    }

    function readOvlOpen() {
      try {
        const raw = window.localStorage.getItem(OVL_OPEN);
        if (raw === '0') return false;
        if (raw === '1') return true;
      } catch { return false; }
      return false;
    }

    function SalesOverlay() {
      const [open, setOpen] = useState(readOvlOpen);
      const [pos, setPos] = useState(readOvlPos);
      const [status, setStatus] = useState(null);
      const [error, setError] = useState(null);
      const [busy, setBusy] = useState(false);
      const [repairing, setRepairing] = useState(false);
      const [steps, setSteps] = useState([]);
      const drag = useRef(null);
      const moved = useRef(false);

      const load = async () => {
        try {
          const response = await fetch('/sales/api/status', { headers: { accept: 'application/json' } });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '读不到连接状态');
          setStatus(result);
          setError(null);
        } catch (caught) {
          setError(caught.message);
        }
      };

      useEffect(() => {
        void load();
        const timer = window.setInterval(() => { void load(); }, 60000);
        return () => window.clearInterval(timer);
      }, []);

      useEffect(() => {
        try { window.localStorage.setItem(OVL_POS, JSON.stringify(pos)); } catch { return; }
      }, [pos]);
      useEffect(() => {
        try { window.localStorage.setItem(OVL_OPEN, open ? '1' : '0'); } catch { return; }
      }, [open]);

      const onPointerDown = event => {
        if (event.button !== 0) return;
        moved.current = false;
        drag.current = { dx: event.clientX - pos.x, dy: event.clientY - pos.y };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { return; }
      };
      const onPointerMove = event => {
        if (!drag.current) return;
        moved.current = true;
        setPos({
          x: Math.min(Math.max(event.clientX - drag.current.dx, 0), Math.max(0, window.innerWidth - OVL_W)),
          y: Math.min(Math.max(event.clientY - drag.current.dy, 0), Math.max(0, window.innerHeight - 40)),
        });
      };
      const onPointerUp = () => { drag.current = null; };

      const wecom = status?.wecom;
      const archive = status?.archive;
      const sync = status?.sync;
      const feishuStat = status?.feishu;

      const wecomOk = Boolean(wecom?.token) && Boolean(wecom?.permission);
      const archiveOk = Boolean(archive?.online);
      const syncOk = Boolean(sync?.running);
      const feishuOk = (feishuStat?.failed ?? 0) === 0 && (feishuStat?.leads ?? 0) > 0;
      const allOk = wecomOk && archiveOk && syncOk;

      const dotColor = error
        ? 'var(--dsw-alias-state-danger-primary,#ff7875)'
        : status === null
          ? 'var(--dsw-alias-label-tertiary,#76768a)'
          : allOk
            ? 'var(--dsw-alias-state-success-primary,#3fb950)'
            : 'var(--dsw-alias-state-warn-primary,#f59e0b)';

      const headline = error
        ? '企微：不可用'
        : status === null
          ? '企微：检查中…'
          : allOk
            ? '企微：正常'
            : '企微：有问题';

      const row = (key, ok, text) => h('div', { className: 'sales-ovl-row', key },
        h('span', {
          className: 'sales-ovl-dot',
          style: { background: ok ? 'var(--dsw-alias-state-success-primary,#3fb950)' : 'var(--dsw-alias-state-danger-primary,#ff7875)' },
        }),
        h('span', { className: 'sales-ovl-k' }, key),
        h('span', { className: 'sales-ovl-v' }, text));

      return h('div', { className: 'sales-ovl-root', style: { left: pos.x + 'px', top: pos.y + 'px', width: OVL_W + 'px' } },
        h('style', null, overlayStyles),
        h('div', { className: 'sales-ovl-card' },
          h('div', {
            className: 'sales-ovl-head',
            onPointerDown,
            onPointerMove,
            onPointerUp,
            onClick: () => { if (!moved.current) setOpen(value => !value); },
            title: '拖动可移动，点击展开/收起',
          },
            h('span', { className: 'sales-ovl-dot', style: { background: dotColor } }),
            h('span', { className: 'sales-ovl-title' }, open ? '企微连接' : headline),
            h('span', { className: 'sales-ovl-mark' }, open ? '−' : '+')),
          open && h('div', { className: 'sales-ovl-body' },
            row('企业微信', wecomOk, wecomOk
              ? '令牌有效 · ' + (wecom.members ?? 0) + ' 名成员'
              : (wecom?.message || '未连通')),
            row('归档器', archiveOk, archiveOk
              ? (archive.conversations ?? 0) + ' 个会话 · ' + (archive.messages ?? 0) + ' 条'
              : '未运行'),
            row('同步器', syncOk, syncOk
              ? 'PID ' + sync.pid + ' · 存量 ' + (sync.seen ?? 0) + ' 位'
              : '未运行'),
            row('飞书', feishuOk, (feishuStat?.synced ?? 0) + ' 同步 / ' + (feishuStat?.leads ?? 0) + ' 客资'),
            error && h('div', { className: 'sales-ovl-err' }, error),
            steps.length > 0 && h('div', { className: 'sales-ovl-steps' },
              steps.map(step => h('div', { className: 'sales-ovl-step', key: step.key },
                h('span', {
                  className: 'sales-ovl-dot',
                  style: { background: step.ok
                    ? 'var(--dsw-alias-state-success-primary,#3fb950)'
                    : 'var(--dsw-alias-state-danger-primary,#ff7875)' },
                }),
                h('span', null, step.text)))),
            h('div', { className: 'sales-ovl-actions' },
              h('button', {
                className: 'sales-ovl-btn',
                disabled: repairing || busy,
                onClick: async (event) => {
                  event.stopPropagation();
                  setRepairing(true);
                  setSteps([]);
                  try {
                    const response = await fetch('/sales/api/lead', {
                      method: 'POST',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify({ action: 'repair' }),
                    });
                    const result = await response.json();
                    if (!response.ok) throw new Error(result.error || '连接失败');
                    setSteps(result.repair?.steps || []);
                    await load();
                  } catch (caught) {
                    setError(caught.message);
                  } finally {
                    setRepairing(false);
                  }
                },
              }, repairing ? '连接中…' : '一键连接'),
              h('button', {
                className: 'sales-ovl-btn',
                disabled: busy || repairing,
                onClick: async (event) => {
                  event.stopPropagation();
                  setBusy(true);
                  await load();
                  setBusy(false);
                },
              }, busy ? '检查中…' : '检查'),
              h('button', {
                className: 'sales-ovl-btn',
                onClick: (event) => { event.stopPropagation(); window.location.hash = '#sales-mine'; },
              }, '工作台')))));
    }

