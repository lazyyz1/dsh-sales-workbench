    const qualityCopy = {
      perfunctory_reply: '回复偏敷衍',
      over_promise: '疑似承诺过头',
      missing_discovery: '关键问题未问全',
      contact_limit_breach: '触达了拒联客户',
      private_contact: '引导私下联系',
      private_payment: '引导私下付款',
      illegal_promise: '违规承诺',
      outcome_promise: '承诺效果',
      ad_absolute: '广告法极限词',
      service_attitude: '服务态度违规',
    };

    const dailyTone = text => {
      if (!text || text === '今天没业务') return '';
      if (text === '已上传') return 'green';
      if (text.includes('待确认')) return 'orange';
      if (text.includes('改动') || text.includes('待上传')) return 'blue';
      return 'orange';
    };

    const stageToneMap = {
      new: 'blue',
      contacting: 'amber',
      proposal: 'purple',
      appointed: 'cyan',
      won: 'green',
    };

    const healthMeta = status => {
      if (status === 'danger') return { label: '封控风险', tone: 'red' };
      if (status === 'warning') return { label: '需注意', tone: 'orange' };
      if (status === 'healthy') return { label: '健康', tone: 'green' };
      return { label: '未观测', tone: '' };
    };

    function classifyFocusDate(nextAt, todayStr) {
      if (!nextAt) return { text: '时间待核对', tone: '' };
      const day = String(nextAt).slice(0, 10);
      if (day < todayStr) return { text: '待核对 · ' + day.slice(5), tone: 'red' };
      if (day === todayStr) return { text: '今日待跟', tone: 'orange' };
      return { text: day.slice(5), tone: 'blue' };
    }

    // Embedded 46px Precision Mini Vector Ring for Row 1 KPI cells (Zero Glow)
    function MiniVectorRing({ pct, innerPct = null, tone = 'blue', innerTone = 'green', label }) {
      const outer = Math.max(0, Math.min(100, Math.round(pct)));
      const inner = innerPct == null ? null : Math.max(0, Math.min(100, Math.round(innerPct)));
      const r1 = 19;
      const c1 = 2 * Math.PI * r1;
      const r2 = 13.5;
      const c2 = 2 * Math.PI * r2;
      return h('div', { className: 'bb-mini-ring', 'aria-hidden': true },
        h('svg', { width: 46, height: 46, viewBox: '0 0 46 46' },
          h('circle', { cx: 23, cy: 23, r: r1, fill: 'none', stroke: 'var(--bb-track)', strokeWidth: 4 }),
          inner !== null && h('circle', { cx: 23, cy: 23, r: r2, fill: 'none', stroke: 'var(--bb-track)', strokeWidth: 3 }),
          h('circle', {
            cx: 23, cy: 23, r: r1, fill: 'none', strokeWidth: 4, strokeLinecap: 'round',
            className: 'bb-ring-arc', 'data-tone': tone,
            strokeDasharray: c1.toFixed(1), strokeDashoffset: (c1 * (1 - outer / 100)).toFixed(1),
            transform: 'rotate(-90 23 23)',
          }),
          inner !== null && h('circle', {
            cx: 23, cy: 23, r: r2, fill: 'none', strokeWidth: 3, strokeLinecap: 'round',
            className: 'bb-ring-arc', 'data-tone': innerTone,
            strokeDasharray: c2.toFixed(1), strokeDashoffset: (c2 * (1 - inner / 100)).toFixed(1),
            transform: 'rotate(-90 23 23)',
          })),
        label != null && h('span', { className: 'bb-mini-ring-val bb-num' }, label));
    }

    let bbMobileToken = null;
    async function bbGetMobileToken() {
      if (bbMobileToken && bbMobileToken.expiresAt - Date.now() > 60000) return bbMobileToken.token;
      const res = await fetch('/sales/team-api/pc-mobile-session', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.token) throw new Error(data?.error || '只读查看通道暂未开通');
      bbMobileToken = { token: data.token, expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : Date.now() + 25 * 60000 };
      return bbMobileToken.token;
    }
    async function bbMobileJson(path, signal) {
      const token = await bbGetMobileToken();
      const res = await fetch('/sales/m-api' + path, { headers: { accept: 'application/json', authorization: 'Bearer ' + token }, signal });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw Object.assign(new Error(data?.error || '读取客户档案失败'), { status: res.status, code: data?.code });
      return data;
    }
    async function bbMobileBlob(url, signal) {
      const resource = new URL(url, window.location.href);
      if (resource.origin !== window.location.origin || !resource.pathname.startsWith('/sales/m-api/')) throw new Error('请从客户工作台核对原件');
      const token = await bbGetMobileToken();
      const res = await fetch(resource, { headers: { authorization: 'Bearer ' + token }, signal, redirect: 'error' });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw Object.assign(new Error(res.status === 410 ? '原图已过 30 天留存期' : data?.error || '媒体加载失败'), { status: res.status, code: data?.code });
      }
      return res.blob();
    }

    const portraitKeys = [
      ['city', '所在城市'],
      ['subject', '经营科目'],
      ['scale', '校区规模'],
      ['needDirection', '核心需求'],
      ['blocker', '未转化卡点'],
      ['decision', '决策人关系'],
    ];

    function ReadOnlyCustomerDrawer({ target, onClose, onNavigate }) {
      const [detail, setDetail] = useState(null);
      const [portrait, setPortrait] = useState(null);
      const [evidence, setEvidence] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [imgPreview, setImgPreview] = useState(null);
      const [audioMap, setAudioMap] = useState({});
      const blobs = useRef([]);
      const mediaController = useRef(null);
      const [plans, setPlans] = useState(null);

      useEffect(() => {
        const controller = new AbortController();
        setLoading(true); setError(''); setDetail(null); setPortrait(null); setEvidence(null); setImgPreview(null); setAudioMap({});
        mediaController.current = controller;
        setPlans(null);
        const cid = encodeURIComponent(target.id);
        Promise.all([
          bbMobileJson('/customers/' + cid, controller.signal),
          bbMobileJson('/customers/' + cid + '/portrait', controller.signal).catch(() => null),
          bbMobileJson('/customers/' + cid + '/evidence?limit=30', controller.signal).catch(() => null),
          bbMobileJson('/customers/' + cid + '/followups', controller.signal).catch(() => null),
        ]).then(([d, p, ev, tasks]) => {
          if (controller.signal.aborted) return;
          setDetail(d); setPortrait(p); setEvidence(ev); setPlans(tasks); setLoading(false);
        }, err => {
          if (!controller.signal.aborted) { setError(err?.message || '暂无法读取客户详情'); setLoading(false); }
        });
        return () => {
          controller.abort();
          for (const u of blobs.current) { try { URL.revokeObjectURL(u); } catch {} }
          blobs.current = [];
        };
      }, [target.id]);

      async function openImage(url) {
        setImgPreview({ loading: true, url: '', error: '' });
        try {
          const signal = mediaController.current.signal;
          const blob = await bbMobileBlob(url, signal);
          if (signal.aborted) return;
          const obj = URL.createObjectURL(blob);
          blobs.current.push(obj);
          setImgPreview({ loading: false, url: obj, error: '' });
        } catch (err) {
          setImgPreview({ loading: false, url: '', error: err?.message || '原图加载失败' });
        }
      }
      async function loadAudio(rec) {
        if (!rec?.mediaUrl || audioMap[rec.recordingId]?.url) return;
        setAudioMap(cur => ({ ...cur, [rec.recordingId]: { loading: true } }));
        try {
          const signal = mediaController.current.signal;
          const blob = await bbMobileBlob(rec.mediaUrl, signal);
          if (signal.aborted) return;
          const obj = URL.createObjectURL(blob);
          blobs.current.push(obj);
          setAudioMap(cur => ({ ...cur, [rec.recordingId]: { url: obj } }));
        } catch (err) {
          setAudioMap(cur => ({ ...cur, [rec.recordingId]: { error: err?.message || '录音加载失败' } }));
        }
      }

      const cust = detail?.customer;
      const mediaLink = label => target.drilldown?.webHref
        ? h('button', { type: 'button', className: 'bb-btn-link', onClick: () => onNavigate?.(target.drilldown) }, '在工作台' + label)
        : h('span', { className: 'bb-meta-line' }, '请到客户工作台' + label);
      const stageMap = { new: '新客 · 待上传', contacting: '沟通中', proposal: '方案报价', appointed: '已约时间', sleeping: '休眠', lost: '已流失', won: '已成交' };
      const messages = evidence?.messages || [];
      const recordings = evidence?.recordings || [];
      const pFields = portrait?.fields || null;

      return h('div', { className: 'bb-drawer-backdrop', onClick: e => { if (e.target === e.currentTarget) onClose(); } },
        h('aside', { className: 'bb-drawer', role: 'dialog', 'aria-label': '只读客户档案抽屉' },
          h('div', { className: 'bb-drawer-head' },
            h('div', { style: { display: 'grid', gap: '4px', minWidth: 0 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                target.grade && h('span', { className: 'bb-pill', 'data-grade': target.grade }, target.grade + ' 级'),
                h('h3', null, cust?.name || target.name),
                h('span', { className: 'bb-pill', 'data-tone': 'orange' }, '只读')),
              h('span', { className: 'bb-meta-line' }, [
                cust?.wecomAccountName,
                cust?.ownerName && '负责：' + cust.ownerName,
                cust?.stage && (stageMap[cust.stage] || cust.stage),
              ].filter(Boolean).join(' · ')),
              (detail?.portraitSummary || portrait?.summary) && h('span', { className: 'bb-meta-line' }, detail?.portraitSummary || portrait?.summary)),
            h('div', { style: { display: 'flex', gap: '6px', flex: 'none' } },
              target.drilldown && h('button', { type: 'button', className: 'bb-btn', onClick: () => onNavigate?.(target.drilldown) }, '工作台打开', h(Icon, { name: 'arrowUpRight', size: 13 })),
              h('button', { type: 'button', className: 'bb-btn bb-btn-ghost', onClick: onClose, 'aria-label': '关闭抽屉' }, h(Icon, { name: 'x', size: 15 })))),
          loading && h('div', { className: 'bb-meta-line' }, '正在通过只读通道读取一客一档、6 维画像与聊天证据…'),
          error && h('div', { className: 'bb-drawer-section' },
            h('span', { className: 'bb-meta-line' }, error),
            target.drilldown && h('button', { type: 'button', className: 'bb-btn', onClick: () => onNavigate?.(target.drilldown) }, '直接跳往工作台查看', h(Icon, { name: 'arrowUpRight', size: 13 }))),
          cust && h(Fragment, null,
            h('div', { className: 'bb-drawer-section' },
              h('h4', null, '跟进计划 · 只读'),
              cust.contactRestricted && h('span', { className: 'bb-pill', 'data-tone': 'orange' }, '勿扰 · 暂停主动联系'),
              !Array.isArray(plans?.items) ? h('span', { className: 'bb-meta-line' }, '没有取得计划明细，请在工作台核实。')
                : !plans.items.length ? h('span', { className: 'bb-meta-line' }, '暂无计划记录')
                  : plans.items.slice(0, 5).map(task => h('div', { key: task.id },
                    h('span', { className: 'bb-pill' }, ({ open: '待跟进', done: '已完成', retry: '待重排', cancelled: '已取消' })[task.state] || '待核对'),
                    ' ', task.title || '跟进', ' ', task.day || '', ' ', task.start || ''))),
            pFields && h('div', { className: 'bb-drawer-section' },
              h('h4', null, '6 维客户画像'),
              h('div', { className: 'bb-portrait-grid' },
                ...portraitKeys.map(([key, fallbackLabel]) => {
                  const f = pFields[key];
                  const val = f?.value || '未明确';
                  return h('div', { key, className: 'bb-portrait-cell', title: f?.quote ? '原文依据：' + f.quote : undefined },
                    h('small', null, f?.label || fallbackLabel),
                    h('strong', { style: { opacity: f?.value ? 1 : 0.42 } }, val),
                    f?.quote && h('span', { className: 'bb-portrait-quote' }, '“' + f.quote + '”'));
                }))),
            h('div', { className: 'bb-drawer-section' },
              h('h4', null, '客户标签'),
              h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px' } },
                ...(cust.systemTags || []).map(t => h('span', { key: 's:' + t, className: 'bb-pill', 'data-tone': 'orange' }, t)),
                ...(cust.productTags || []).map(t => h('span', { key: 'p:' + t, className: 'bb-pill', 'data-tone': 'blue' }, t)),
                ...(cust.customTags || []).map(t => h('span', { key: 'c:' + t, className: 'bb-pill' }, t)))),
            recordings.length > 0 && h('div', { className: 'bb-drawer-section' },
              h('h4', null, '通话录音（' + recordings.length + ' 条）'),
              ...recordings.map(rec => {
                const slot = audioMap[rec.recordingId];
                return h('div', { key: rec.recordingId, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                  h('span', { className: 'bb-meta-line bb-num' }, formatTime(rec.occurredAt) + (Number.isFinite(rec.duration) ? ' · ' + Math.round(rec.duration) + '秒' : '')),
                  standaloneMode ? mediaLink('播放录音') : slot?.url ? h('audio', { controls: true, autoPlay: true, src: slot.url, style: { height: '30px', width: '100%' } })
                    : slot?.error ? h('span', { className: 'bb-meta-line' }, slot.error)
                      : h('button', { type: 'button', className: 'bb-btn', disabled: Boolean(slot?.loading), onClick: () => void loadAudio(rec) }, slot?.loading ? '加载中…' : '播放录音'));
              })),
            imgPreview && h('div', { className: 'bb-drawer-section' },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
                h('h4', null, '聊天截图原图'),
                h('button', { type: 'button', className: 'bb-btn', onClick: () => setImgPreview(null) }, '收起')),
              imgPreview.loading && h('span', { className: 'bb-meta-line' }, '正在加载加密原图…'),
              imgPreview.error && h('span', { className: 'bb-meta-line' }, imgPreview.error),
              imgPreview.url && h('img', { src: imgPreview.url, alt: '截图原图', className: 'bb-drawer-img' })),
            h('div', { className: 'bb-drawer-section' },
              h('h4', null, '最近聊天证据（' + Math.min(messages.length, 15) + ' 条）'),
              messages.length > 0
                ? h('ul', { className: 'bb-drawer-bubbles' }, ...messages.slice(0, 15).map(m => h('li', { key: m.id, className: 'bb-drawer-bubble', 'data-side': m.direction === 'outgoing' ? 'outgoing' : 'incoming' },
                  h('span', null, m.content || '[非文本消息]'),
                  h('small', null,
                    h('span', null, (m.direction === 'outgoing' ? '销售' : m.direction === 'incoming' ? '客户' : '方向待核对') + ' · ' + formatTime(m.occurredAt)),
                    m.imageUrl && (standaloneMode ? mediaLink('查看原图') : h('button', { type: 'button', className: 'bb-btn-link', onClick: () => void openImage(m.imageUrl) }, '查看原图'))))))
                : h('span', { className: 'bb-meta-line' }, evidence ? '暂无已入档聊天证据' : '没有取得聊天证据，请稍后重试。')),
            (cust.events || []).length > 0 && h('div', { className: 'bb-drawer-section' },
              h('h4', null, '最近跟进动态'),
              ...cust.events.slice(0, 6).map((ev, i) => h('div', { key: i, style: { fontSize: '12.5px', display: 'grid', gap: '2px', borderTop: i ? '1px solid var(--bb-line-soft)' : 'none', paddingTop: i ? '6px' : 0 } },
                h('span', { className: 'bb-meta-line' }, (ev.actor || '系统') + ' · ' + String(ev.at || '').slice(5, 16).replace('T', ' ')),
                h('span', null, ev.text || '—')))))));
    }

    // 页内确认层，沿用看板弹层样式。内嵌窗口会拦掉浏览器自带弹窗。
    function BoardConfirm({ text, onCancel, onConfirm }) {
      return h('div', {
        className: 'bb-modal-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-label': '请确认',
        onClick: e => { if (e.target === e.currentTarget) onCancel(); },
        onKeyDown: e => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } },
      },
        h('div', { className: 'bb-modal', style: { width: 'min(400px, 100%)' } },
          h('p', { style: { margin: 0 } }, text),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
            h('button', { type: 'button', className: 'bb-btn', onClick: onCancel }, '取消'),
            h('button', { type: 'button', className: 'bb-btn bb-btn-primary', autoFocus: true, onClick: onConfirm }, '确认'))));
    }

    const cohortBuckets = [
      ['followed', '有跟进依据', 'green'], ['timePending', '时间待核', 'blue'],
      ['attemptOnly', '仅尝试联系', 'orange'], ['noEvidence', '暂无跟进依据', 'red'],
    ];
    const cohortDetails = [
      ['first', '首次新客'], ['unknownFirst', '首获待核'], ['transferred', '已转交'],
      ['restricted', '勿扰'], ['closed', '已结案'], ['outOfPool', '已移出跟进池'], ['unassigned', '待分配'],
    ];

    // The legacy bundle runs without module imports. Keep this boundary in sync with cohortSummary.
    function validCohort(c, asOf) {
      if (c?.schemaVersion !== 1 || !['ok', 'partial'].includes(c.status) ||
          typeof c.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(c.date)) return false;
      const [start, end, at] = [c.window?.start, c.window?.end, c.asOf].map(value =>
        typeof value === 'string' ? Date.parse(value) : NaN);
      if (end - start !== 86400000 || new Date(end).toISOString() !== c.date + 'T14:00:00.000Z' ||
          !(at >= end && at - end < 86400000) || new Date(at).toISOString() !== asOf) return false;
      const count = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
      if (!count(c.total, Number.MAX_SAFE_INTEGER) || !count(c.actionable, c.total) ||
          [...cohortBuckets, ...cohortDetails].some(([key]) => !count(c[key], c.total)) ||
          c.followed + c.attemptOnly + c.noEvidence + c.timePending !== c.total ||
          c.first + c.unknownFirst > c.total || c.actionable > c.noEvidence + c.attemptOnly) return false;
      const version = Object.hasOwn(c, 'actionableRuleVersion');
      if (version && !['legacy-v1', 'disposition-v1'].includes(c.actionableRuleVersion)) return false;
      if (Object.hasOwn(c, 'waived') && (!version || !count(c.waived, c.total))) return false;
      return !Object.hasOwn(c, 'shadowActionable') ||
        (version && c.actionableRuleVersion === 'legacy-v1' && count(c.shadowActionable, c.actionable));
    }

    function cohortStack(c) {
      if (!Number.isFinite(c?.total) || c.total <= 0) return null;
      return h('div', { className:'bb-cohort-stack', 'aria-hidden':true },
        ...cohortBuckets.map(([key, label, tone]) => {
          const value = c[key];
          const known = Number.isFinite(value) && value >= 0 && value <= c.total;
          return h('span', { key, 'data-tone':tone, title:known ? label + ' ' + value + ' 位' : undefined,
            style:{ width:known ? (value / c.total * 100) + '%' : '0%' } });
        }));
    }

    function cohortCard(c, range, asOf) {
      if (range !== 'today' || c === undefined) return null;
      if (!validCohort(c, asOf)) return h('p', { className: 'bb-cohort', role: 'status' },
        '上个业务日进线跟踪暂不可用，请稍后刷新。');
      const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai',
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      const time = value => clock.format(Date.parse(value));
      const details = cohortDetails.filter(([key]) => c[key] > 0);
      if (Object.hasOwn(c, 'waived')) details.push(['waived', '本次无需上传']);
      if (Object.hasOwn(c, 'shadowActionable')) details.push(['shadowActionable', '影子口径可复核']);
      return h('section', { className: 'bb-cohort', 'aria-label': '上个业务日进线' },
        h('div', { className: 'bb-cohort-head' },
          h('h2', null, '上个业务日进线 · ', c.total, ' 位'),
          c.status === 'partial' && h('span', { className: 'bb-pill', 'data-tone': 'orange' }, '数据不全，仅供参考'),
          h('span', null, time(c.window.start), ' 至 ', time(c.window.end), ' · 跟进截至 ', time(asOf), '（北京时间）')),
        cohortStack(c),
        h('dl', null, ...[...cohortBuckets, ['actionable', '可复核', c.actionable > 0 ? 'red' : 'green']].map(([key, label, tone]) =>
          h('div', { key, 'data-tone':tone },
            h('dt', null, label), h('dd', { className: 'bb-num' }, c[key], ' 位')))),
        h('div', { className: 'bb-cohort-notes' },
          ...details.map(([key, label]) => h('span', { key }, label, ' ', c[key], ' 位')),
          h('span', null, '可复核人数已包含在仅尝试和暂无依据中。补充状态可重叠，暂无依据不代表未联系。')));
    }

    function SalesExecutiveView({ dept, period, range, asOf, timezone, onNavigate, section = 'all', onSectionChange }) {
      const showOverview = section === 'all' || section === 'overview';
      const showTeam = section === 'all' || section === 'team';
      const [alertFilter, setAlertFilter] = useState('all');
      const [focusGrade, setFocusGrade] = useState('all');
      const [poolScope, setPoolScope] = useState('all');
      const [matrixQuery, setMatrixQuery] = useState('');
      const [onlyIssues, setOnlyIssues] = useState(false);
      const [showDiverge, setShowDiverge] = useState(true);
      const [handledOverrides, setHandledOverrides] = useState({});
      const [radarBusy, setRadarBusy] = useState(false);
      const [radarNote,setRadarNote] = useState(null);
      const [pendingMark, setPendingMark] = useState(null);
      const radarWrite = useRef(null);
      useEffect(() => {
        setHandledOverrides({});
        setPendingMark(null);
        setRadarNote(null);
        setRadarBusy(false);
        return () => { radarWrite.current?.abort(); radarWrite.current=null; };
      },[dept]);
      const [drawerCustomer, setDrawerCustomer] = useState(null);
      const [selectedPersonId, setSelectedPersonId] = useState('');
      const [account, setAccount] = useState('');
      const accountKey = row => row.corpId && row.userId ? row.corpId + ':' + row.userId : '';
      const matchesScope = row => account ? (accountKey(row) || row.wecomAccount) === account
        : !selectedPersonId || row.personId === selectedPersonId;
      function clearScope() { setAccount(''); setSelectedPersonId(''); }
      function selectMode(mode) { clearScope(); setTeamViewMode(mode); }
      function rowEvents(key, setter) {
        if (!key) return {};
        const toggle = () => { setter(cur => cur === key ? '' : key); setAlertFilter('all'); setFocusGrade('all'); };
        return { tabIndex: 0, onClick: toggle, onKeyDown(event) {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); }
        } };
      }

      const byWecomAccount = Array.isArray(dept.byWecomAccount) ? dept.byWecomAccount : [];
      const bySales = Array.isArray(dept.bySales) ? dept.bySales : [];
      const hasV2Matrix = byWecomAccount.length > 0 || bySales.length > 0;
      const [teamViewMode, setTeamViewMode] = useState(() => (byWecomAccount.length > 0 ? 'accounts' : 'sales'));

      const metricsById = useMemo(
        () => new Map((dept.metrics || []).map(row => [row.metricId, row])),
        [dept.metrics],
      );
      const getMetric = id => metricsById.get(id);
      const v2Summary = dept.v2Summary || {};
      const members = dept.members || [];
      const memberById = useMemo(() => new Map(members.map(m => [m.personId, m])), [members]);
      const dailyByPerson = useMemo(() => new Map(members.map(m => [m.personId, m.daily || '—'])), [members]);

      // V2 Funnel: Period Flow (4 stages) + Auto Bottleneck Detection
      const flowRows = useMemo(() => {
        if (Array.isArray(dept.v2Funnel?.flow) && dept.v2Funnel.flow.length > 0) {
          return dept.v2Funnel.flow;
        }
        return [
          { key: 'added', label: '新加好友', count: v2Summary.newCustomers ?? getMetric('sales.funnel.wechatAdded')?.value },
          { key: 'firstContacted', label: '已首联', count: getMetric('sales.funnel.firstContacted')?.value },
          { key: 'effectiveComm', label: '有效沟通', count: getMetric('sales.funnel.communicationConfirmed')?.value },
          { key: 'won', label: '已登记成交', count: getMetric('sales.funnel.sales')?.value },
        ];
      }, [dept.v2Funnel, v2Summary, metricsById]);
      const flowMax = Math.max(1, ...flowRows.map(s => s.count || 0));

      const stageSnapshot = useMemo(() => (
        Array.isArray(dept.v2Funnel?.stages) && dept.v2Funnel.stages.length > 0 ? dept.v2Funnel.stages : []
      ), [dept.v2Funnel]);
      const pool = dept.customerPool || null;
      const shownStages = pool && poolScope === 'all' && Array.isArray(pool.stagesAll) && pool.stagesAll.length > 0
        ? pool.stagesAll : stageSnapshot;
      const shownClosed = pool && poolScope === 'all' && pool.closedAll ? pool.closedAll : dept.v2Funnel?.closed;
      const stageTotal = shownStages.reduce((sum, s) => sum + (s.count || 0), 0);
      const closedCounts = shownClosed;

      // Alerts & Radar
      const rawAlerts = dept.alerts || [];
      const alertKeyOf = (row, idx) => row.id || (row.category + ':' + (row.personId || '') + ':' + (row.label || idx));
      const isAlertHandled = (row, idx) => {
        const key = alertKeyOf(row, idx);
        return Object.hasOwn(handledOverrides, key) ? handledOverrides[key] : Boolean(row.handled);
      };
      async function postRadarHandled(payload,patch) {
        if (radarBusy || radarWrite.current) return;
        const request = radarWrite.current = new AbortController();
        setRadarBusy(true);
        setRadarNote(null);
        const init = {
          method:'POST',signal:AbortSignal.any([request.signal,AbortSignal.timeout(18000)]),
          headers:{'content-type':'application/json',accept:'application/json'},
          body:JSON.stringify(payload),
        };
        try {
          let response = await fetch('/sales/team-api/boss-radar',init);
          if (!standaloneMode && [401,404].includes(response.status)) response = await fetch('/api/sales/boss-radar',init);
          const data = await response.json().catch(()=>null);
          if (request.signal.aborted) return;
          if (!response.ok || data?.ok !== true || !data.handled || typeof data.handled !== 'object' ||
              Array.isArray(data.handled) || !Object.entries(patch).every(([id,marked]) =>
                marked ? Object.hasOwn(data.handled,id) && Boolean(data.handled[id]?.at) : !Object.hasOwn(data.handled,id))) {
            return setRadarNote({error:true,text:response.status===403 ? '当前账号无权处理提醒。' : '没有取得处理回执，请刷新核对后重试。'});
          }
          setHandledOverrides(prev=>({...prev,...patch}));
          setRadarNote({text:payload.action==='unmark' ? '已恢复这条提醒' : '已处理 ' + Object.keys(patch).length + ' 条提醒'});
        } catch {
          if (!request.signal.aborted) setRadarNote({error:true,text:'处理结果未确认，请刷新核对。'});
        } finally {
          if (radarWrite.current===request) { radarWrite.current=null; setRadarBusy(false); }
        }
      }
      function toggleAlertHandled(row,idx) {
        if (!row.id) return;
        const next = !isAlertHandled(row,idx);
        void postRadarHandled(next ? { action:'mark', id:row.id, label:formatAlertText(row) } :
          { action:'unmark', id:row.id },{[row.id]:next});
      }
      function markShownHandled() {
        const targets = shownAlerts.filter((row,idx)=>row.id && !isAlertHandled(row,idx));
        if (!targets.length || radarBusy) return;
        // 打开确认层时就定下这一批，期间看板刷新也只提交已确认的条目。
        setPendingMark(targets.map(row=>({id:row.id,label:formatAlertText(row)})));
      }
      function confirmMark() {
        const items = pendingMark;
        setPendingMark(null);
        if (items?.length) void postRadarHandled({action:'mark-many',items},Object.fromEntries(items.map(item=>[item.id,true])));
      }
      const alertGroup = cat => ({ customer: 'customer', people: 'people', daily: 'people', quality: 'people', system: 'system' })[cat] || 'people';
      const alertOrder = { customer: 0, people: 1, system: 2 };
      const alertRank = row => (row.category === 'system' && row.severity === 'danger') ? -1 : (alertOrder[alertGroup(row.category)] ?? 9);
      const teamAlerts = rawAlerts.filter((row, idx) => !isAlertHandled(row, idx));
      const alerts = teamAlerts.filter(matchesScope);
      const handledAlerts = rawAlerts.filter((row, idx) => isAlertHandled(row, idx) && matchesScope(row));
      const sortedAlerts = useMemo(() => [...alerts].sort((a, b) => alertRank(a) - alertRank(b)), [alerts]);
      const alertCounts = useMemo(() => ({
        all: alerts.length,
        customer: alerts.filter(a => alertGroup(a.category) === 'customer').length,
        people: alerts.filter(a => alertGroup(a.category) === 'people').length,
        system: alerts.filter(a => alertGroup(a.category) === 'system').length,
        handled: handledAlerts.length,
      }), [alerts, handledAlerts]);
      const shownAlerts = (alertFilter === 'handled'
        ? handledAlerts
        : sortedAlerts.filter(a => alertFilter === 'all' || alertGroup(a.category) === alertFilter));

      function formatAlertText(row) {
        const who = memberById.get(row.personId)?.name || '销售成员';
        if (row.category === 'daily') return who + ' 日报：' + row.label;
        if (row.category === 'quality') return who + '：' + (qualityCopy[row.riskCategory] || row.label);
        if (['customer', 'people', 'system'].includes(row.category)) return row.label;
        return who + '：' + row.label;
      }
      const alertDotTone = row => {
        if (row?.severity === 'danger') return 'red';
        return ({ customer: 'red', people: 'orange', daily: 'orange', quality: 'purple', system: '' })[row?.category] || '';
      };
      const alertAction = cat => ({ customer: '打开客户', quality: '核对', system: '去处理' })[cat] || '查看';

      // Focus S/A Wall
      const focusRows = (dept.focus || []).filter(matchesScope);
      const todayStr = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone || 'Asia/Shanghai' }).format(new Date());
      const sCount = focusRows.filter(r => r.grade === 'S').length;
      const aCount = focusRows.filter(r => r.grade === 'A').length;
      const filteredFocus = focusRows.filter(r => focusGrade === 'all' || r.grade === focusGrade);
      const accountLabel = byWecomAccount.find(row => accountKey(row) === account)?.displayName;

      const selectedPersonName = selectedPersonId ? (memberById.get(selectedPersonId)?.name || bySales.find(s => s.personId === selectedPersonId)?.personName || '指定销售') : '';
      const accHealthCounts = byWecomAccount.reduce((acc, r) => {
        if (r.health === 'healthy') acc.healthy += 1;
        else if (r.health === 'warning') acc.warning += 1;
        else if (r.health === 'danger') acc.danger += 1;
        return acc;
      }, { healthy: 0, warning: 0, danger: 0 });
      function renderCommCell(first, eff) {
        return h('span', { className: 'bb-num' }, first ?? '—', ' / ', eff ?? '—');
      }

      // Right Action Rail Tab: defaults to 'radar' when active alerts exist, otherwise 'focus'
      const [selectedRail, setRailTab] = useState(() => (rawAlerts.some(a => !a.handled) ? 'radar' : 'focus'));
      function selectAttention(tab) {
        clearScope();
        setRailTab(tab);
        if (tab === 'focus') setFocusGrade('all');
        else setAlertFilter('all');
        if (section === 'overview') onSectionChange?.('focus');
      }

      const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
      const sa = count(v2Summary.saPipeline ?? getMetric('v2_sa_pipeline')?.value);
      const late = count(v2Summary.saOverdue);
      const health = sa > 0 && late != null && late <= sa ? Math.round(100 * (sa - late) / sa) : null;
      const uploadDone = count(v2Summary.uploadWeekDone ?? getMetric('v2_upload_week_done')?.value);
      const uploadSug = count(v2Summary.uploadSuggested ?? getMetric('v2_upload_suggested')?.value);
      const risk = count(v2Summary.riskyAccounts ?? getMetric('v2_risky_accounts')?.value);
      const redlineCount = count(v2Summary.redlineOpen ?? getMetric('v2_redline_open')?.value);
      const explicitLate = count(pool?.explicitOverduePlans);
      const poolUploadPct = pool && pool.total > 0 ? Math.round((pool.uploadedTotal / pool.total) * 100) : null;
      const todayDue = count(v2Summary.todayFollowup?.dueCustomers);
      const todayDone = count(v2Summary.todayFollowup?.completedCustomers);
      const todayPct = todayDue > 0 && todayDone != null && todayDone <= todayDue ? Math.round((todayDone * 100) / todayDue) : null;
      function metricCell(title, value, unit, hint, pct, tone, activate) {
        return h(activate ? 'button' : 'div', { className: 'bb-kpi-cell', 'data-tone': tone || 'blue',
          ...(activate && { type: 'button', onClick: activate }) },
          h('div', { className: 'bb-kpi-main' },
            h('div', { className: 'bb-kpi-eyebrow' }, title),
            h('div', { className: 'bb-kpi-val bb-num', 'data-tone': tone }, value ?? '—', h('small', null, unit)),
            h('div', { className: 'bb-kpi-sub bb-num' }, hint)),
          pct != null && h(MiniVectorRing, { pct, tone: tone || 'blue', label: pct + '%' }));
      }
      const canViewRedline = hasV2Matrix
        ? [...byWecomAccount, ...bySales].some(r => r.redlineOpen !== null && r.redlineOpen !== undefined)
        : Boolean(getMetric('v2_redline_open'));

      // Matrix filtering & Upload-Driven Diverging Chart (Effective Comm vs Uploaded Coverage — zero fake overdue)
      const activeMode = hasV2Matrix ? teamViewMode : 'legacy';
      const queryLower = matrixQuery.trim().toLowerCase();
      const hasRowIssue = row => (row.explicitOverduePlans || 0) > 0 || (row.redlineOpen || 0) > 0 || ['warning', 'danger'].includes(row.health);
      const filteredAccounts = byWecomAccount.filter(row => {
        if (queryLower && ![row.displayName, row.personName].some(v => String(v || '').toLowerCase().includes(queryLower))) return false;
        if (onlyIssues && !hasRowIssue(row)) return false;
        return true;
      });
      const filteredSales = bySales.filter(row => {
        if (queryLower && ![row.personName, ...(row.accounts || []).map(a => a.displayName)].some(v => String(v || '').toLowerCase().includes(queryLower))) return false;
        if (onlyIssues && !hasRowIssue(row)) return false;
        return true;
      });
      const filteredLegacyMembers = members.filter(m => {
        if (queryLower && !String(m.name || '').toLowerCase().includes(queryLower)) return false;
        if (onlyIssues && !(m.screenshotUpload?.suggested > 0)) return false;
        return true;
      });

      const divergeRows = useMemo(() => {
        const rows = activeMode === 'accounts' ? filteredAccounts : activeMode === 'sales' ? filteredSales : [];
        const raw = rows.slice(0, 8).map(row => ({
          key: activeMode === 'accounts' ? accountKey(row) || row.displayName : row.personId,
          label: activeMode === 'accounts' ? row.displayName || '未关联' : row.personName,
          output: count(row.effectiveComm) ?? 0, outputTip: '所选期间有效沟通',
          uploaded: count(row.uploadedCustomers ?? row.uploadWeekDone) ?? 0, uploadedTip: '已上传沟通材料客户数',
        }));
        const maxOut = Math.max(1, ...raw.map(i => i.output));
        const maxUp = Math.max(1, ...raw.map(i => i.uploaded));
        return raw.map(i => ({
          ...i,
          outPct: i.output > 0 ? Math.max(6, Math.round((i.output / maxOut) * 100)) : 0,
          upPct: i.uploaded > 0 ? Math.max(6, Math.round((i.uploaded / maxUp) * 100)) : 0,
        }));
      }, [activeMode, filteredAccounts, filteredSales, filteredLegacyMembers]);

      function renderPoolCountCell(row) {
        const total = count(row.totalCustomers);
        const active = count(row.customers) ?? 0;
        const hist = count(row.historicalHoldCustomers) ?? 0;
        if (total == null) return h('span', { className: 'bb-num' }, active + ' / +' + (row.newCustomers ?? 0));
        return h('span', { className: 'bb-num', title: '总客资 ' + total + '（日常池 ' + active + ' / 历史池 ' + hist + '）' },
          h('strong', null, total),
          h('small', { style: { color: 'var(--bb-subtle)', marginLeft: '4px' } }, '(' + active + '/' + hist + ')'));
      }
      function renderUploadedCell(row) {
        const up = count(row.uploadedCustomers);
        const un = count(row.unuploadedCustomers);
        if (up == null) return h('span', { className: 'bb-num' }, (row.uploadWeekDone ?? '—') + ' 本周');
        return h('span', { className: 'bb-num', title: '累计已上传 ' + up + ' 位，待上传 ' + (un ?? 0) + ' 位（未上传不代表未联系）' },
          h('span', { className: 'bb-pill', 'data-tone': up > 0 ? 'green' : '' }, up + ' 已传'),
          ' / ',
          h('span', { style: { color: 'var(--bb-muted)' } }, un ?? 0));
      }
      function renderUploadProgress(done, suggested) {
        return h('span', { className: 'bb-num', title: '本周已传 / 当前建议补传' },
          done ?? '—', ' / ', suggested ?? '—');
      }

      const poolFunnelRows = useMemo(() => {
        if (!pool) return [];
        if (poolScope === 'active') {
          const newCount = stageSnapshot.find(s => s.key === 'new')?.count ?? 0;
          const activeProg = stageSnapshot.filter(s => ['contacting', 'proposal', 'appointed'].includes(s.key)).reduce((n, s) => n + (s.count || 0), 0);
          return [
            { key: 'active', label: '日常跟进池', count: pool.activePool, tone: 'blue' },
            { key: 'upActive', label: '在池已上传', count: pool.uploadedActivePool, tone: 'teal' },
            { key: 'newPending', label: '新客 · 待上传', count: newCount, tone: 'orange' },
            { key: 'progActive', label: '沟通 / 方案预约', count: activeProg, tone: 'indigo' },
          ];
        }
        const allProg = (pool.stagesAll || []).filter(s => ['contacting', 'proposal', 'appointed'].includes(s.key)).reduce((n, s) => n + (s.count || 0), 0);
        const allWon = (pool.stagesAll || []).find(s => s.key === 'won')?.count ?? 0;
        return [
          { key: 'total', label: '全量总客资', count: pool.total, tone: 'indigo' },
          { key: 'upAll', label: '已上传沟通材料', count: pool.uploadedTotal, tone: 'blue' },
          { key: 'progAll', label: '推进中 / 方案预约', count: allProg, tone: 'teal' },
          { key: 'wonAll', label: '累计已成交', count: allWon, tone: 'green' },
        ];
      }, [pool, poolScope, stageSnapshot]);
      const poolFunnelMax = Math.max(1, ...poolFunnelRows.map(r => r.count || 0));

      return h(Fragment, null,
        // ROW 1: Upload-Driven Full-Bleed 4-Col Hairline KPI Strip (Zero Fake Overdue)
        showOverview && h('section', { className: 'bb-kpi-band', 'aria-label': '核心经营指标' },
          pool
            ? metricCell('全公司累计总客资', pool.total, '位',
              '日常池 ' + pool.activePool + ' · 历史池 ' + pool.historicalHold + (pool.unclaimedOrFormer ? ' · 待认领/原归属 ' + pool.unclaimedOrFormer : ''),
              null, 'indigo')
            : metricCell('当前在池客资', count(dept.acquisitions?.held) ?? stageTotal, '位', '本期新加好友 ' + (count(v2Summary.newCustomers) ?? 0) + ' 位', null, 'indigo'),
          pool
            ? metricCell('已上传材料客资', pool.uploadedTotal, '位',
              '日常池已传 ' + pool.uploadedActivePool + '/' + pool.activePool + ' · 本周新传 ' + (uploadDone ?? 0) + (pool.waived ? ' · 无需上传 ' + pool.waived : ''),
              poolUploadPct, 'green')
            : metricCell('本周已上传材料', uploadDone, '位已传', '风险企微号 ' + (risk ?? 0) + ' 个', null, risk > 0 ? 'orange' : 'teal'),
          metricCell('S/A 高意向重点池', sa, '位',
            sa === 0 ? '暂无重点客户 · 须客户本人原话' : (health != null ? '未逾期 ' + health + '% · ' : '') + '含老师 ' + count(v2Summary.saTeachers ?? 0) + ' 位 · 近7天无新材料 ' + (uploadSug ?? 0) + ' 位',
            health, 'blue', () => selectAttention('focus')),
          metricCell('真实异常与红线雷达', teamAlerts.length, '条',
            '红线 ' + (redlineCount ?? 0) + ' · 明确计划逾期 ' + (explicitLate ?? 0) + (risk > 0 ? ' · 风险号 ' + risk : ' · 零假逾期') +
              (todayPct != null ? ' · 今日跟进进度 ' + todayDone + '/' + todayDue + ' (' + todayPct + '%)' : ''),
            null, teamAlerts.length ? 'red' : 'green', () => selectAttention('radar'))),

        showOverview && !dept.boardSummaryOnly && cohortCard(dept.cohort, range, asOf),
        showOverview && h('div', { className: 'bb-grid-row bb-row-analytics' },
          pool
            ? h('section', { className: 'bb-pane', 'aria-label': '全公司客资总盘构成与上传转化' },
              h('div', { className: 'bb-pane-head' },
                h('div', { className: 'bb-pane-title' },
                  h('span', { className: 'bb-dot', 'data-tone': 'indigo' }),
                  h('h2', null, '全公司客资总盘构成与上传转化')),
                h('div', { className: 'bb-seg', role: 'group', 'aria-label': '切换全量总盘与日常跟进池' },
                  h('button', { type: 'button', 'aria-pressed': poolScope === 'all', onClick: () => setPoolScope('all') }, '全量总盘 (' + pool.total + ')'),
                  h('button', { type: 'button', 'aria-pressed': poolScope === 'active', onClick: () => setPoolScope('active') }, '日常跟进池 (' + pool.activePool + ')'))),
              pool.total > 0 && h('div', { className: 'bb-prop-bar', 'aria-label': '总客资三层比例条' },
                pool.activePool > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'blue', style: { flex: pool.activePool }, title: '日常跟进池 ' + pool.activePool + ' 位' }),
                pool.historicalHold > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'purple', style: { flex: pool.historicalHold, opacity: 0.72 }, title: '历史归档池 ' + pool.historicalHold + ' 位' }),
                pool.unclaimedOrFormer > 0 && h('div', { className: 'bb-prop-seg', style: { flex: pool.unclaimedOrFormer, background: 'var(--bb-line-strong)' }, title: '待认领 / 原归属 ' + pool.unclaimedOrFormer + ' 位' })),
              h('div', { className: 'bb-pool-grid' },
                h('div', { className: 'bb-pool-stat', 'data-tone': 'blue' },
                  h('small', null, '日常跟进池（活跃）'), h('strong', { className: 'bb-num' }, pool.activePool + ' 位')),
                h('div', { className: 'bb-pool-stat', 'data-tone': 'indigo' },
                  h('small', null, '历史归档池（可唤醒）'), h('strong', { className: 'bb-num' }, pool.historicalHold + ' 位')),
                h('div', { className: 'bb-pool-stat' },
                  h('small', null, '待认领 / 原归属'), h('strong', { className: 'bb-num' }, pool.unclaimedOrFormer + ' 位'))),
              h('div', { className: 'bb-funnel' },
                ...poolFunnelRows.map((row, i) => h('div', { key: row.key, className: 'bb-funnel-row' },
                  h('span', { className: 'bb-funnel-name' }, row.label),
                  h('div', { className: 'bb-funnel-track' },
                    h('div', { className: 'bb-funnel-bar', 'data-stage': String(i),
                      style: { width: (100 * (row.count || 0) / poolFunnelMax) + '%' } })),
                  h('span', { className: 'bb-funnel-val bb-num' }, row.count ?? 0, h('small', null, '位'))))))
            : h('section', { className: 'bb-pane', 'aria-label': '本期业务量' },
              h('div', { className: 'bb-pane-head' }, h('div', { className: 'bb-pane-title' }, h('h2', null, '本期业务量')),
                h('span', { className: 'bb-meta-line' }, '各项独立统计，含老客户')),
              h('div', { className: 'bb-funnel' },
                ...flowRows.map((stage, i) => h('div', { key: stage.key, className: 'bb-funnel-row', title: stage.definition },
                  h('span', { className: 'bb-funnel-name' }, stage.label),
                  h('div', { className: 'bb-funnel-track' },
                    h('div', { className: 'bb-funnel-bar', 'data-stage': String(i),
                      style: { width: (100 * (count(stage.count) ?? 0) / flowMax) + '%' } })),
                  h('span', { className: 'bb-funnel-val bb-num' }, count(stage.count) ?? '—', h('small', null, stage.key === 'won' ? '单' : '位')))))),
          // Right: Stage Distribution (Switchable 全量总盘 / 日常跟进池) + Period Business Volume
          h('section', { className: 'bb-pane', 'aria-label': '当前客户阶段分布' },
            h('div', { className: 'bb-pane-head' },
              h('div', { className: 'bb-pane-title' },
                h('h2', null, pool && poolScope === 'all' ? '全量总盘阶段分布' : '日常跟进池阶段分布')),
              h('span', { className: 'bb-pill bb-num' }, shownStages.length ? '共 ' + stageTotal + ' 位' : '暂无快照')),
            stageTotal > 0
              ? h('div', { className: 'bb-prop-bar', 'aria-label': '阶段比例条' },
                ...shownStages.filter(s => (s.count || 0) > 0).map(s => {
                  const pct = Math.round((s.count / stageTotal) * 100);
                  return h('div', {
                    key: s.key,
                    className: 'bb-prop-seg',
                    'data-tone': stageToneMap[s.key] || 'blue',
                    style: { flex: s.count },
                    title: s.label + ' ' + s.count + ' 位（' + pct + '%）',
                  });
                }))
              : h('div', { className: 'bb-meta-line', style: { padding: '6px 0' } }, '当前暂无客户阶段快照'),
            shownStages.length > 0 && h('div', { className: 'bb-stage-legend' },
              ...shownStages.map(s => {
                const pct = stageTotal > 0 ? Math.round(((s.count || 0) / stageTotal) * 100) : 0;
                const dotTone = stageToneMap[s.key] === 'amber' ? 'orange' : stageToneMap[s.key];
                return h('div', { key: s.key, className: 'bb-stage-cell' },
                  h('span', { className: 'bb-stage-lbl' },
                    h('span', { className: 'bb-dot', 'data-tone': dotTone }),
                    s.label),
                  h('div', { className: 'bb-stage-num bb-num' },
                    s.count ?? 0,
                    stageTotal > 0 && h('small', null, pct + '%')));
              })),
            pool && h('div', { className: 'bb-funnel', style: { paddingTop: '10px', borderTop: '1px solid var(--bb-line-soft)' } },
              ...flowRows.map((stage, i) => h('div', { key: stage.key, className: 'bb-funnel-row', title: stage.definition },
                h('span', { className: 'bb-funnel-name' }, '本期' + stage.label),
                h('div', { className: 'bb-funnel-track' },
                  h('div', { className: 'bb-funnel-bar', 'data-stage': String(i),
                    style: { width: (100 * (count(stage.count) ?? 0) / flowMax) + '%' } })),
                h('span', { className: 'bb-funnel-val bb-num' }, count(stage.count) ?? '—', h('small', null, stage.key === 'won' ? '单' : '位'))))),
            closedCounts && h('div', { className: 'bb-closed-strip bb-num' },
              h('span', null, '休眠与流失（未上传不代表未联系）'),
              h('span', null, '休眠 ' + (closedCounts.sleeping ?? 0) + ' 位 · 流失 ' + (closedCounts.lost ?? 0) + ' 位')))),

        // ROW 3: 62% Upload-Driven Team Execution Matrix | 38% Tabbed Attention Rail
        showTeam && h('div', { className: 'bb-grid-row bb-row-exec', 'data-section':section },
          h('section', { className: 'bb-pane', 'aria-label': '团队执行矩阵' },
            h('div', { className: 'bb-pane-head' },
              h('div', { className: 'bb-pane-title' },
                h('h2', null, '团队客资盘子与上传产出矩阵'),
                hasV2Matrix && h('div', { className: 'bb-seg', role: 'group', 'aria-label': '切换企微号或销售矩阵' },
                  h('button', { type: 'button', 'aria-pressed': activeMode === 'accounts', onClick: () => selectMode('accounts') }, '按企微号 (' + byWecomAccount.length + ')'),
                  h('button', { type: 'button', 'aria-pressed': activeMode === 'sales', onClick: () => selectMode('sales') }, '按销售 (' + bySales.length + ')')),
                (accHealthCounts.healthy + accHealthCounts.warning + accHealthCounts.danger) > 0 && h('span', { className: 'bb-meta-line bb-num' },
                  '健康 ' + accHealthCounts.healthy + (accHealthCounts.warning ? ' · 注意 ' + accHealthCounts.warning : '') + (accHealthCounts.danger ? ' · 风险 ' + accHealthCounts.danger : ''))),
              h('div', { className: 'bb-toolbar' },
                divergeRows.length > 0 && h('button', {
                  type: 'button',
                  className: 'bb-chip',
                  'aria-pressed': showDiverge,
                  onClick: () => setShowDiverge(v => !v),
                }, '产出对比图'),
                h('label', { className: 'bb-search' },
                  h(Icon, { name: 'search', size: 12 }),
                  h('input', {
                    type: 'search',
                    placeholder: activeMode === 'accounts' ? '搜企微号 / 负责人' : '搜销售姓名',
                    'aria-label': '搜索团队矩阵',
                    value: matrixQuery,
                    onChange: e => setMatrixQuery(e.target.value),
                  })),
                h('button', {
                  type: 'button',
                  className: 'bb-chip',
                  'aria-pressed': onlyIssues,
                  onClick: () => setOnlyIssues(v => !v),
                }, '仅看异常'))),

            // Chart 3: Upload-Driven Symmetric Comparison (Effective Comm vs Uploaded Coverage — zero fake overdue)
            showDiverge && divergeRows.length > 0 && h('div', { className: 'bb-diverge', 'aria-label': '本期有效沟通与已上传覆盖' },
              h('div', { className: 'bb-diverge-head' },
                h('span', null, activeMode === 'accounts' ? '接待企微号' : '销售成员'),
                h('span', { style: { textAlign: 'right', paddingRight: '4px' } }, '本期有效沟通'),
                h('span', null),
                h('span', { style: { paddingLeft: '4px' } }, '已上传材料客户')),
              ...divergeRows.map(item => h('div', { key: item.key, className: 'bb-diverge-row' },
                h('span', { className: 'bb-diverge-name', title: item.label }, item.label),
                h('div', { className: 'bb-diverge-left', title: item.outputTip },
                  h('span', { className: 'bb-dbar-num bb-num' }, item.output),
                  item.outPct > 0 && h('span', { className: 'bb-dbar-out', style: { width: Math.round(item.outPct * 0.78) + '%' } })),
                h('span', { className: 'bb-diverge-axis', 'aria-hidden': true }),
                h('div', { className: 'bb-diverge-right', title: item.uploadedTip },
                  item.upPct > 0 && h('span', { className: 'bb-dbar-up', style: { width: Math.round(item.upPct * 0.78) + '%' } }),
                  h('span', { className: 'bb-dbar-num bb-num', style: { color: item.uploaded > 0 ? 'var(--bb-teal)' : undefined } }, item.uploaded))))),

            dept.acquisitions && h('section',{className:'bb-acq','aria-label':'获客口径'},
              ...[['实际加微','actual','次'],['日报新增','daily','位'],['首次新客','first','位'],['日常在池','held','位']].map(([title,key,unit])=>
                h('div',{key},h('small',null,title),h('strong',null,dept.acquisitions[key]),h('small',null,unit))),
              h('p',null,'新增待认领 ',dept.acquisitions.unclaimed,' 位 · 存量待认领 ',dept.acquisitions.unclaimedHeld,
                ' 位 · 归属冲突 ',dept.acquisitions.conflictHeld || 0,
                ' 位 · 原号待接管 ',dept.acquisitions.takeoverHeld || 0,' 位 · 原销售新增 ',dept.acquisitions.former || 0,' 位 · 归属待核 ',dept.acquisitions.pending,' 条 · 首获历史待核 ',dept.acquisitions.unknownFirst,' 位')),
            // Upload-Driven Matrix Table (zero fake overdue columns, crisp spacing so nothing clips)
            activeMode === 'accounts'
              ? (filteredAccounts.length > 0
                ? h('div', { className: 'bb-table-wrap' },
                  h('table', { className: 'bb-table' },
                    h('thead', null, h('tr', null,
                      h('th', null, '接待企微号'),
                      h('th', null, '负责人'),
                      h('th', null, '总客资 (日常/历史)'),
                      h('th', null, '已上传 / 待上传'),
                      h('th', null, '本期有效 / 新客'),
                      h('th', null, 'S·A'),
                      canViewRedline && h('th', null, '红线'))),
                    h('tbody', null, ...filteredAccounts.map(row => {
                      const hm = healthMeta(row.health);
                      const rKey = (row.corpId || 'unlinked') + ':' + (row.userId || row.displayName);
                      const key = accountKey(row);
                      const isPicked = key && account === key;
                      return h('tr', {
                        key: rKey,
                        className: key ? ('bb-row-clickable' + (isPicked ? ' is-selected' : '')) : undefined,
                        title: key ? '查看此工作号的提醒和重点客户' : '未关联工作号，无法下钻',
                        ...rowEvents(key, setAccount),
                      },
                        h('td', null,
                          h('div', { style: { display: 'grid', gap: '2px' } },
                            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 500 } },
                              h('span', { className: 'bb-dot', 'data-tone': hm.tone, title: '账号健康：' + hm.label }),
                              row.displayName || '未关联企微号'),
                            h('span', { className: 'bb-meta-line' }, hm.label))),
                        h('td', null,
                          row.personName ? h('span', null, row.personName) : h('span', { className: 'bb-meta-line' }, '待认领')),
                        h('td', null, renderPoolCountCell(row)),
                        h('td', null, renderUploadedCell(row)),
                        h('td', { className: 'bb-num' }, (row.effectiveComm ?? 0) + ' / +' + (row.newCustomers ?? 0)),
                        h('td', { className: 'bb-num' }, row.saPipeline ?? 0),
                        canViewRedline && h('td', { className: 'bb-num' },
                          row.redlineOpen == null ? '—'
                            : row.redlineOpen > 0 ? h('span', { className: 'bb-pill', 'data-tone': 'red' }, row.redlineOpen) : '0'));
                    }))))
                : h('div', { className: 'bb-empty-muted' }, '没有符合筛选条件的接待企微号'))
              : activeMode === 'sales'
                ? (filteredSales.length > 0
                  ? h('div', { className: 'bb-table-wrap' },
                    h('table', { className: 'bb-table' },
                      h('thead', null, h('tr', null,
                        h('th', null, '销售成员'),
                        h('th', null, '总客资 (日常/历史)'),
                        h('th', null, '已上传 / 待上传'),
                        h('th', null, '本期有效 / 新客'),
                        h('th', null, 'S·A'),
                        canViewRedline && h('th', null, '红线'),
                        h('th', null, '日报'))),
                      h('tbody', null, ...filteredSales.map(row => {
                        const hm = healthMeta(row.health);
                        const daily = dailyByPerson.get(row.personId) || '—';
                        const isPicked = selectedPersonId === row.personId;
                        return h('tr', {
                          key: row.personId,
                          className: 'bb-row-clickable' + (isPicked ? ' is-selected' : ''),
                          title: '点击筛选该成员的预警与 S/A 重点客户',
                          ...rowEvents(row.personId, setSelectedPersonId),
                        },
                          h('td', null,
                            h('div', { style: { display: 'grid', gap: '2px' } },
                              h('span', { className: 'bb-person-cell' },
                                h('span', { className: 'bb-avatar' }, [...(row.personName || '销')][0]),
                                row.personName,
                                row.health && h('span', { className: 'bb-dot', 'data-tone': hm.tone, title: '企微健康：' + hm.label })),
                              (row.accounts || []).length > 0 && h('span', { className: 'bb-meta-line' },
                                row.accounts.map(a => a.displayName).join(' · ')))),
                          h('td', null, renderPoolCountCell(row)),
                          h('td', null, renderUploadedCell(row)),
                          h('td', { className: 'bb-num' }, (row.effectiveComm ?? 0) + ' / +' + (row.newCustomers ?? 0)),
                          h('td', { className: 'bb-num' }, row.saPipeline ?? 0),
                          canViewRedline && h('td', { className: 'bb-num' },
                            row.redlineOpen == null ? '—'
                              : row.redlineOpen > 0 ? h('span', { className: 'bb-pill', 'data-tone': 'red' }, row.redlineOpen) : '0'),
                          h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(daily) }, daily)));
                      }))))
                  : h('div', { className: 'bb-empty-muted' }, '没有符合筛选条件的销售成员'))
                : (filteredLegacyMembers.length > 0
                  ? h('div', { className: 'bb-table-wrap' },
                    h('table', { className: 'bb-table' },
                      h('thead', null, h('tr', null,
                        h('th', null, '销售'),
                        h('th', null, '已传 / 建议'),
                        h('th', null, '跟进 / 电话 / 新客'),
                        h('th', null, '日报状态'))),
                      h('tbody', null, ...filteredLegacyMembers.map(row => h('tr', { key: row.personId },
                        h('td', null, h('span', { className: 'bb-person-cell' },
                          h('span', { className: 'bb-avatar' }, [...(row.name || '销')][0]),
                          row.name)),
                        h('td', null, renderUploadProgress(row.screenshotUpload?.weekDone, row.screenshotUpload?.suggested)),
                        h('td', { className: 'bb-num' }, row.businessActivity
                          ? '跟进 ' + (row.businessActivity.followed ?? 0) + ' · 电话 ' + (row.businessActivity.phoneCalls ?? 0) + ' · 新客 ' + (row.businessActivity.newCustomers ?? 0) : '—'),
                        h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(row.daily) }, row.daily || '—')))))))
                  : h('div', { className: 'bb-empty-muted' }, '暂无销售团队数据'))),

          section === 'all' && attentionPane(selectedRail)),
        section === 'focus' && h('div', { className:'bb-grid-row bb-row-focus' },
          attentionPane('focus'), attentionPane('radar')),

        pendingMark && h(BoardConfirm, {
          text: '确认将当前筛选的 ' + pendingMark.length + ' 条提醒标记为已处理？',
          onCancel: () => setPendingMark(null), onConfirm: confirmMark,
        }),
        drawerCustomer && h(ReadOnlyCustomerDrawer, {
          key: drawerCustomer.id, target: drawerCustomer,
          onClose: () => setDrawerCustomer(null),
          onNavigate,
        }));

      function attentionPane(railTab) {
        const radar = railTab === 'radar';
        const title = radar ? '待决雷达' : 'S/A 重点客户';
        const unknownAccount = account && (radar ? rawAlerts : dept.focus || [])
          .some(row => !accountKey(row) && !row.wecomAccount);
        return h('section', { className: 'bb-pane', 'aria-label': section === 'focus' ? title : '需要你关注' },
            h('div', { className: 'bb-pane-head' },
              section === 'focus' ? h('div', { className:'bb-pane-title' },
                h('h2', null, title),
                h('span', { className:'bb-pill bb-num', 'data-tone':radar ? 'orange' : 'blue' },
                  radar ? alerts.length : focusRows.length))
              : h('div', { className: 'bb-rail-tabs', role: 'tablist', 'aria-label': '切换雷达或重点客户' },
                h('button', {
                  type: 'button',
                  role: 'tab',
                  className: 'bb-rail-tab',
                  'aria-selected': railTab === 'radar',
                  onClick: () => setRailTab('radar'),
                },
                  '待决雷达',
                  h('span', { className: 'bb-rail-badge bb-num', 'data-tone': alerts.length > 0 ? 'orange' : undefined }, alerts.length)),
                h('button', {
                  type: 'button',
                  role: 'tab',
                  className: 'bb-rail-tab',
                  'aria-selected': railTab === 'focus',
                  onClick: () => setRailTab('focus'),
                },
                  'S/A 重点',
                  h('span', { className: 'bb-rail-badge bb-num', 'data-tone': late > 0 ? 'red' : undefined }, focusRows.length))),
              railTab === 'radar' && alertFilter !== 'handled' && shownAlerts.length > 1 && shownAlerts.length <= 200 && shownAlerts.every(row=>row.id) && h('button', {
                type: 'button', className: 'bb-btn-link', disabled: radarBusy, onClick: markShownHandled,
              }, '标记本组已处理')),

            railTab === 'radar' && (radarBusy || radarNote) && h('p',{
              role:radarNote?.error ? 'alert' : 'status',className:'bb-meta-line',
              style:radarNote?.error ? {color:'var(--red)'} : undefined
            },radarBusy ? '正在提交处理结果…' : radarNote.text),
            (account || selectedPersonId) && h('div', { className: 'bb-person-scope-bar' },
              h('span', null, account ? '工作号 · ' : '销售 · ', h('strong', null, account ? accountLabel || '已选工作号' : selectedPersonName)),
              h('button', { type: 'button', className: 'bb-btn-link', onClick: clearScope }, '查看全团队 ×')),
            railTab === 'focus' && !account && !selectedPersonId && sa !== null && sa !== focusRows.length &&
              h('p', { className: 'bb-meta-line' }, '已返回 ' + focusRows.length + ' 位客户明细，汇总 ' + sa + ' 位，请核对范围。'),
            unknownAccount && h('p', { className: 'bb-meta-line' }, '缺少工作号归属的明细未列入，请切换到按销售核对。'),

            railTab === 'radar'
              ? h(Fragment, null,
                (alerts.length > 0 || handledAlerts.length > 0) && h('div', { className: 'bb-chips', role: 'group', 'aria-label': '按预警类型筛选' },
                  ...[
                    ['all', '全部', alertCounts.all],
                    ['customer', '客户', alertCounts.customer],
                    ['people', '人', alertCounts.people],
                    ['system', '系统', alertCounts.system],
                    ['handled', '已处理', alertCounts.handled],
                  ].filter(([k, , c]) => k === 'all' || c > 0).map(([key, label, c]) =>
                    h('button', {
                      key, type: 'button', className: 'bb-chip bb-num',
                      'aria-pressed': alertFilter === key,
                      onClick: () => setAlertFilter(key),
                    }, label + ' ' + c))),
                shownAlerts.length > 0
                  ? h('ul', { className: 'bb-list' },
                    ...shownAlerts.map((row, idx) => {
                      const done = isAlertHandled(row, idx);
                      return h('li', { key: alertKeyOf(row, idx), className: 'bb-list-row' + (done ? ' is-handled' : '') },
                        h('button', {
                          type: 'button', role: 'checkbox',
                          'aria-checked': String(done),
                          'aria-label': done ? '恢复这条提醒' : '标记为已处理',
                          className: 'bb-check-btn', disabled: !row.id || radarBusy,
                          onClick: () => toggleAlertHandled(row, idx),
                        }, h(Icon, { name: 'check', size: 10 })),
                        h('span', { className: 'bb-dot', 'data-tone': done ? 'green' : alertDotTone(row) }),
                        h('div', { className: 'bb-list-main' },
                          h('span', { className: 'bb-list-title bb-alert-text', title: formatAlertText(row) }, formatAlertText(row)),
                          h('span', { className: 'bb-list-sub bb-num' }, [memberById.get(row.personId)?.name,
                            byWecomAccount.find(a => accountKey(a) && accountKey(a) === (accountKey(row) || row.wecomAccount))?.displayName,
                            row.at && formatTime(row.at, timezone)].filter(Boolean).join(' · '))),
                        !done && row.drilldown && h('button', {
                          type: 'button', className: 'bb-btn-link',
                          onClick: () => row.drilldown.target === 'sales.customer' && row.drilldown.ref
                            ? setDrawerCustomer({ id: row.drilldown.ref, name: row.customerName, drilldown: row.drilldown })
                            : onNavigate?.(row.drilldown),
                        }, alertAction(row.category), h(Icon, { name: 'arrowUpRight', size: 12 })),
                        done && row.id && h('button', {
                          type: 'button', className: 'bb-btn-link', disabled: radarBusy,
                          onClick: () => toggleAlertHandled(row, idx),
                        }, '恢复'));
                    }))
                  : h('div', { className: 'bb-empty-ok' },
                    h(Icon, { name: 'check', size: 14 }),
                    h('span', null, alertFilter === 'handled' ? '暂无已处理项' : '当前筛选下没有匹配的提醒')))

              : h(Fragment, null,
                h('div', { className: 'bb-chips', role: 'group', 'aria-label': '按客户等级筛选' },
                  ...[
                    ['all', '全部 ' + focusRows.length],
                    ['S', 'S 级 ' + sCount],
                    ['A', 'A 级 ' + aCount],
                  ].map(([key, label]) => h('button', {
                    key, type: 'button', className: 'bb-chip bb-num',
                    'aria-pressed': focusGrade === key,
                    onClick: () => setFocusGrade(key),
                  }, label))),
                focusRows.length > 0 && (sCount > 0 || aCount > 0) && h('div', { className: 'bb-prop-bar', style: { height: '6px' }, 'aria-label': 'S/A 客户占比分布' },
                  sCount > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'gold', style: { flex: sCount }, title: 'S 级 ' + sCount + ' 位' }),
                  aCount > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'coral', style: { flex: aCount }, title: 'A 级 ' + aCount + ' 位' })),
                filteredFocus.length > 0
                  ? h('ul', { className: 'bb-list' },
                    ...filteredFocus.map(row => {
                      const ownerName = memberById.get(row.personId)?.name || '';
                      const plan = classifyFocusDate(row.nextAt, todayStr);
                      return h('li', { key: row.id },
                        h('button', {
                          type: 'button', className: 'bb-focus-btn',
                          onClick: () => setDrawerCustomer({ id: row.id, name: row.name, grade: row.grade, drilldown: row.drilldown }),
                        },
                          h('span', { className: 'bb-pill', 'data-grade': row.grade }, row.grade + ' 级'),
                          h('span', { className: 'bb-list-main' },
                            h('span', { className: 'bb-list-title' }, row.name),
                            ownerName && h('span', { className: 'bb-list-sub' }, '负责：' + ownerName)),
                          h('span', { className: 'bb-pill bb-num', 'data-tone': plan.tone }, plan.text),
                          h(Icon, { name: 'chevronRight', size: 13 })));
                    }))
                  : h('div', { className: 'bb-empty-muted' }, '当前暂无 ' + (focusGrade === 'all' ? 'S/A' : focusGrade + ' 级') + ' 重点客户')));
      }
    }
