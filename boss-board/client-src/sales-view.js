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
      if (!nextAt) return { text: '待安排', tone: '' };
      const day = String(nextAt).slice(0, 10);
      if (day < todayStr) return { text: '已逾期 · ' + day.slice(5), tone: 'red' };
      if (day === todayStr) return { text: '今日待跟', tone: 'orange' };
      return { text: day.slice(5), tone: 'blue' };
    }

    // Rule 4: Compact Horizontal "Left-Numbers / Right-Vector-Ring" Bento Card (Zero Neon Glow)
    function RingGaugeTile({ pct, innerPct, tone = 'green', innerTone = 'blue', title, badge, badgeTone, footLeft, footRight, centerIcon = 'check' }) {
      const outer = Math.max(0, Math.min(100, Math.round(pct)));
      const inner = innerPct == null ? Math.max(8, Math.min(100, Math.round(outer * 0.78))) : Math.max(0, Math.min(100, Math.round(innerPct)));
      const r1 = 33;
      const c1 = 2 * Math.PI * r1;
      const r2 = 22.5;
      const c2 = 2 * Math.PI * r2;
      return h('div', { className: 'bb-ring-tile' },
        h('div', { className: 'bb-ring-left' },
          h('div', { className: 'bb-ring-title-row' },
            h('span', { className: 'bb-ring-title' }, title),
            badge && h('span', { className: 'bb-pill', 'data-tone': badgeTone || undefined }, badge)),
          h('div', { className: 'bb-ring-big bb-num' }, outer + '%'),
          h('div', { className: 'bb-ring-legend bb-num' },
            footLeft && h('span', null, h('span', { className: 'bb-dot', 'data-tone': tone }), footLeft),
            footRight && h('span', null, h('span', { className: 'bb-dot', 'data-tone': innerTone }), footRight))),
        h('div', { className: 'bb-ring-right' },
          h('div', { className: 'bb-ring-wrap' },
            h('svg', { width: 80, height: 80, viewBox: '0 0 80 80', 'aria-hidden': true },
              h('circle', { cx: 40, cy: 40, r: r1, fill: 'none', stroke: 'var(--bb-track)', strokeWidth: 7 }),
              h('circle', { cx: 40, cy: 40, r: r2, fill: 'none', stroke: 'var(--bb-track)', strokeWidth: 5.5 }),
              h('circle', {
                cx: 40, cy: 40, r: r1, fill: 'none', strokeWidth: 7, strokeLinecap: 'round',
                className: 'bb-ring-arc', 'data-tone': tone,
                strokeDasharray: c1.toFixed(1), strokeDashoffset: (c1 * (1 - outer / 100)).toFixed(1),
                transform: 'rotate(-90 40 40)',
              }),
              h('circle', {
                cx: 40, cy: 40, r: r2, fill: 'none', strokeWidth: 5.5, strokeLinecap: 'round',
                className: 'bb-ring-arc', 'data-tone': innerTone,
                strokeDasharray: c2.toFixed(1), strokeDashoffset: (c2 * (1 - inner / 100)).toFixed(1),
                transform: 'rotate(-90 40 40)',
              })),
            h('span', { className: 'bb-ring-center-icon', style: { position: 'absolute' } }, h(Icon, { name: centerIcon, size: 15 })))));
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
      const token = await bbGetMobileToken();
      const res = await fetch(url, { headers: { authorization: 'Bearer ' + token }, signal });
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

      useEffect(() => {
        const controller = new AbortController();
        setLoading(true); setError(''); setDetail(null); setPortrait(null); setEvidence(null); setImgPreview(null); setAudioMap({});
        const cid = encodeURIComponent(target.id);
        Promise.all([
          bbMobileJson('/customers/' + cid, controller.signal),
          bbMobileJson('/customers/' + cid + '/portrait', controller.signal).catch(() => null),
          bbMobileJson('/customers/' + cid + '/evidence?limit=30', controller.signal).catch(() => null),
        ]).then(([d, p, ev]) => {
          if (controller.signal.aborted) return;
          setDetail(d); setPortrait(p); setEvidence(ev); setLoading(false);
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
          const blob = await bbMobileBlob(url);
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
          const blob = await bbMobileBlob(rec.mediaUrl);
          const obj = URL.createObjectURL(blob);
          blobs.current.push(obj);
          setAudioMap(cur => ({ ...cur, [rec.recordingId]: { url: obj } }));
        } catch (err) {
          setAudioMap(cur => ({ ...cur, [rec.recordingId]: { error: err?.message || '录音加载失败' } }));
        }
      }

      const cust = detail?.customer;
      const stageMap = { new: '未首联', contacting: '沟通中', proposal: '方案报价', appointed: '已约时间', sleeping: '休眠', lost: '已流失', won: '已成交' };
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
                h('span', { className: 'bb-pill', 'data-tone': 'orange' }, '只读穿透')),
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
            pFields && h('div', { className: 'bb-drawer-section' },
              h('h4', null, '6 维客户画像'),
              h('div', { className: 'bb-portrait-grid' },
                ...portraitKeys.map(([key, fallbackLabel]) => {
                  const f = pFields[key];
                  const val = f?.value || '未明确';
                  return h('div', { key, className: 'bb-portrait-cell', title: f?.quote ? '原文依据：' + f.quote : undefined },
                    h('small', null, f?.label || fallbackLabel),
                    h('strong', { style: { opacity: f?.value ? 1 : 0.45 } }, val));
                }))),
            h('div', { className: 'bb-drawer-section' },
              h('h4', null, '推进计划与三层标签'),
              h('div', { style: { fontSize: '13px', fontWeight: 500 } }, '下一步：' + (cust.nextStep?.trim() || '未安排') + (cust.nextFollowAt ? '（' + cust.nextFollowAt + '）' : '')),
              h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
                ...(cust.systemTags || []).map(t => h('span', { key: 's:' + t, className: 'bb-pill', 'data-tone': 'orange' }, t)),
                ...(cust.productTags || []).map(t => h('span', { key: 'p:' + t, className: 'bb-pill', 'data-tone': 'blue' }, t)),
                ...(cust.customTags || []).map(t => h('span', { key: 'c:' + t, className: 'bb-pill' }, t)))),
            recordings.length > 0 && h('div', { className: 'bb-drawer-section' },
              h('h4', null, '通话录音（' + recordings.length + ' 条）'),
              ...recordings.map(rec => {
                const slot = audioMap[rec.recordingId];
                return h('div', { key: rec.recordingId, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                  h('span', { className: 'bb-meta-line bb-num' }, String(rec.occurredAt || '').slice(0, 16).replace('T', ' ') + (Number.isFinite(rec.duration) ? ' · ' + Math.round(rec.duration) + '秒' : '')),
                  slot?.url ? h('audio', { controls: true, autoPlay: true, src: slot.url, style: { height: '30px', width: '100%' } })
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
              h('h4', null, '最近聊天证据（' + messages.length + ' 条）'),
              messages.length > 0
                ? h('ul', { className: 'bb-drawer-bubbles' }, ...messages.slice(-15).map(m => h('li', { key: m.id, className: 'bb-drawer-bubble', 'data-side': m.direction === 'outgoing' ? 'outgoing' : 'incoming' },
                  h('span', null, m.content || '[非文本消息]'),
                  h('small', null,
                    h('span', null, (m.direction === 'outgoing' ? '销售' : '客户') + ' · ' + String(m.occurredAt || '').slice(5, 16).replace('T', ' ')),
                    m.imageUrl && h('button', { type: 'button', className: 'bb-btn-link', onClick: () => void openImage(m.imageUrl) }, '查看原图')))))
                : h('span', { className: 'bb-meta-line' }, '暂无已入档聊天证据')),
            (cust.events || []).length > 0 && h('div', { className: 'bb-drawer-section' },
              h('h4', null, '最近跟进动态'),
              ...cust.events.slice(0, 6).map((ev, i) => h('div', { key: i, style: { fontSize: '12.5px', display: 'grid', gap: '2px', borderTop: i ? '1px solid var(--bb-line)' : 'none', paddingTop: i ? '6px' : 0 } },
                h('span', { className: 'bb-meta-line' }, (ev.actor || '系统') + ' · ' + String(ev.at || '').slice(5, 16).replace('T', ' ')),
                h('span', null, ev.text || '—')))))));
    }

    function SalesExecutiveView({ dept, period, timezone, onNavigate }) {
      const [alertFilter, setAlertFilter] = useState('all');
      const [focusGrade, setFocusGrade] = useState('all');
      const [matrixQuery, setMatrixQuery] = useState('');
      const [onlyIssues, setOnlyIssues] = useState(false);
      const [handledOverrides, setHandledOverrides] = useState({});
      const [radarBusy, setRadarBusy] = useState(false);
      const [drawerCustomer, setDrawerCustomer] = useState(null);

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

      // V2 Funnel: Period Flow (4 stages) + Current Stage Snapshot (5 active + 2 closed)
      const flowRows = useMemo(() => {
        if (Array.isArray(dept.v2Funnel?.flow) && dept.v2Funnel.flow.length > 0) {
          return dept.v2Funnel.flow;
        }
        return [
          { key: 'added', label: '新加好友', count: v2Summary.newCustomers ?? getMetric('sales.funnel.wechatAdded')?.value ?? 0, definition: '所选周期内新增或回流好友' },
          { key: 'firstContacted', label: '已首联', count: getMetric('sales.funnel.wechatAdded')?.value ?? 0, definition: '周期内完成首次触达的客户' },
          { key: 'effectiveComm', label: '有效沟通', count: getMetric('sales.funnel.communicationConfirmed')?.value ?? 0, definition: '周期内确认入档且含客户发言' },
          { key: 'won', label: '成交', count: getMetric('sales.funnel.sales')?.value ?? 0, definition: '周期内已确认成交单数' },
        ];
      }, [dept.v2Funnel, v2Summary, metricsById]);
      const flowMax = Math.max(1, ...flowRows.map(s => s.count || 0));

      const stageSnapshot = useMemo(() => {
        if (Array.isArray(dept.v2Funnel?.stages) && dept.v2Funnel.stages.length > 0) {
          return dept.v2Funnel.stages;
        }
        return [];
      }, [dept.v2Funnel]);
      const stageTotal = stageSnapshot.reduce((sum, s) => sum + (s.count || 0), 0);
      const closedCounts = dept.v2Funnel?.closed || { sleeping: 0, lost: 0 };

      // Alerts & Radar
      const rawAlerts = dept.alerts || [];
      const alertKeyOf = (row, idx) => row.id || (row.category + ':' + (row.personId || '') + ':' + (row.label || idx));
      const isAlertHandled = (row, idx) => {
        const key = alertKeyOf(row, idx);
        return Object.hasOwn(handledOverrides, key) ? handledOverrides[key] : Boolean(row.handled);
      };
      async function postRadarHandled(payload) {
        setRadarBusy(true);
        const init = {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(payload),
        };
        try {
          const response = await fetch('/sales/team-api/boss-radar', init);
          if (!response.ok && !standaloneMode && [401, 404].includes(response.status)) {
            await fetch('/api/sales/boss-radar', init);
          }
        } catch {}
        finally { setRadarBusy(false); }
      }
      function toggleAlertHandled(row, idx) {
        const key = alertKeyOf(row, idx);
        const next = !isAlertHandled(row, idx);
        setHandledOverrides(prev => ({ ...prev, [key]: next }));
        void postRadarHandled(next ? { action: 'mark', id: key, label: formatAlertText(row) } : { action: 'unmark', id: key });
      }
      function markShownHandled() {
        const targets = shownAlerts.filter((row, idx) => !isAlertHandled(row, idx));
        if (!targets.length) return;
        const patch = {};
        const items = [];
        for (const row of targets) {
          const key = alertKeyOf(row, 0);
          patch[key] = true;
          items.push({ id: key, label: formatAlertText(row) });
        }
        setHandledOverrides(prev => ({ ...prev, ...patch }));
        void postRadarHandled({ action: 'mark-many', items });
      }
      const alertGroup = cat => ({ customer: 'customer', people: 'people', daily: 'people', quality: 'people', system: 'system' })[cat] || 'people';
      const alertOrder = { customer: 0, people: 1, system: 2 };
      const alertRank = row => (row.category === 'system' && row.severity === 'danger') ? -1 : (alertOrder[alertGroup(row.category)] ?? 9);
      const alerts = useMemo(() => rawAlerts.filter((row, idx) => !isAlertHandled(row, idx)), [rawAlerts, handledOverrides]);
      const handledAlerts = useMemo(() => rawAlerts.filter((row, idx) => isAlertHandled(row, idx)), [rawAlerts, handledOverrides]);
      const sortedAlerts = useMemo(() => [...alerts].sort((a, b) => alertRank(a) - alertRank(b)), [alerts]);
      const alertCounts = useMemo(() => ({
        all: alerts.length,
        customer: alerts.filter(a => alertGroup(a.category) === 'customer').length,
        people: alerts.filter(a => alertGroup(a.category) === 'people').length,
        system: alerts.filter(a => alertGroup(a.category) === 'system').length,
        handled: handledAlerts.length,
      }), [alerts, handledAlerts]);
      const shownAlerts = alertFilter === 'handled'
        ? handledAlerts
        : sortedAlerts.filter(a => alertFilter === 'all' || alertGroup(a.category) === alertFilter);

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
      const focusRows = dept.focus || [];
      const todayStr = period?.to || new Date().toISOString().slice(0, 10);
      const sCount = focusRows.filter(r => r.grade === 'S').length;
      const aCount = focusRows.filter(r => r.grade === 'A').length;
      const overdueFocus = focusRows.filter(r => r.nextAt && String(r.nextAt).slice(0, 10) < todayStr).length;
      const filteredFocus = focusRows.filter(r => focusGrade === 'all' || r.grade === focusGrade);

      // KPI Strip Values (aligned with V2 Summary + Flow + Legacy metrics)
      const wonDeals = flowRows.find(f => f.key === 'won')?.count ?? getMetric('sales.funnel.sales')?.value ?? 0;
      const payCount = getMetric('sales.funnel.payments')?.value ?? 0;
      const newAdded = flowRows.find(f => f.key === 'added')?.count ?? v2Summary.newCustomers ?? getMetric('sales.funnel.wechatAdded')?.value ?? 0;
      const firstContacted = flowRows.find(f => f.key === 'firstContacted')?.count ?? 0;
      const effectiveComm = flowRows.find(f => f.key === 'effectiveComm')?.count ?? getMetric('sales.funnel.communicationConfirmed')?.value ?? 0;
      const saPipeline = v2Summary.saPipeline ?? focusRows.length;
      const p0Urgent = v2Summary.p0Urgent ?? getMetric('v2_p0_urgent')?.value ?? 0;
      const p1Overdue = v2Summary.p1Overdue ?? getMetric('v2_p1_overdue')?.value ?? 0;
      const canViewRedline = hasV2Matrix
        ? [...byWecomAccount, ...bySales].some(r => r.redlineOpen !== null && r.redlineOpen !== undefined)
        : Boolean(getMetric('v2_redline_open'));
      const redlineTotal = canViewRedline
        ? (bySales.length ? bySales.reduce((s, r) => s + (r.redlineOpen || 0), 0) : (v2Summary.redlineOpen ?? getMetric('v2_redline_open')?.value ?? 0))
        : null;
      const urgentRiskTotal = p0Urgent + p1Overdue + (redlineTotal || 0);

      // 3-Col Bento Concentric Ring Gauges
      const uploadDone = v2Summary.uploadWeekDone ?? getMetric('v2_upload_week_done')?.value ?? 0;
      const uploadSug = v2Summary.uploadSuggested ?? getMetric('v2_upload_suggested')?.value ?? 0;
      const uploadDenom = uploadDone + uploadSug;
      const uploadPct = uploadDenom > 0 ? Math.round((uploadDone / uploadDenom) * 100) : 100;

      const focusHealthPct = focusRows.length > 0 ? Math.round(((focusRows.length - overdueFocus) / focusRows.length) * 100) : 100;

      const riskyAccCount = v2Summary.riskyAccounts ?? getMetric('v2_risky_accounts')?.value ?? 0;
      const deletedCount = v2Summary.deletedByCustomer ?? getMetric('v2_deleted_by_customer')?.value ?? 0;
      const delRate = typeof v2Summary.singleDeleteRate === 'number'
        ? v2Summary.singleDeleteRate
        : (typeof getMetric('v2_single_delete_rate')?.value === 'number' ? getMetric('v2_single_delete_rate').value : null);
      const retentionPct = delRate !== null ? Math.max(0, Math.round((1 - delRate) * 100))
        : (byWecomAccount.length > 0 ? Math.round(((byWecomAccount.length - riskyAccCount) / byWecomAccount.length) * 100) : 100);

      // Matrix filtering & Team Momentum Bars
      const activeMode = hasV2Matrix ? teamViewMode : 'legacy';
      const queryLower = matrixQuery.trim().toLowerCase();
      const hasRowIssue = row => (row.p0Urgent || 0) > 0 || (row.p1Overdue || 0) > 0 || (row.redlineOpen || 0) > 0 || ['warning', 'danger'].includes(row.health) || (row.uploadSuggested || 0) > 0;
      const filteredAccounts = byWecomAccount.filter(row => {
        if (queryLower && ![row.displayName, row.personName, row.deputyName].some(v => String(v || '').toLowerCase().includes(queryLower))) return false;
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

      const momentumItems = useMemo(() => {
        const list = activeMode === 'accounts'
          ? byWecomAccount.slice(0, 12).map(r => ({
            key: (r.corpId || 'x') + ':' + (r.userId || r.displayName),
            label: r.displayName || '未关联',
            score: (r.effectiveComm || 0) + (r.uploadWeekDone || 0) + (r.newCustomers || 0),
            detail: '有效沟通 ' + (r.effectiveComm || 0) + ' · 传图 ' + (r.uploadWeekDone || 0) + ' · 新增 ' + (r.newCustomers || 0),
            risk: ['warning', 'danger'].includes(r.health) || (r.p0Urgent || 0) > 0,
          }))
          : activeMode === 'sales'
            ? bySales.slice(0, 12).map(r => ({
              key: r.personId,
              label: r.personName,
              score: (r.effectiveComm || 0) + (r.uploadWeekDone || 0) + (r.newCustomers || 0),
              detail: '有效沟通 ' + (r.effectiveComm || 0) + ' · 传图 ' + (r.uploadWeekDone || 0) + ' · 新增 ' + (r.newCustomers || 0),
              risk: ['warning', 'danger'].includes(r.health) || (r.p0Urgent || 0) > 0,
            }))
            : members.slice(0, 12).map(m => ({
              key: m.personId,
              label: m.name,
              score: (m.businessActivity?.followed || 0) + (m.screenshotUpload?.weekDone || 0),
              detail: '跟进 ' + (m.businessActivity?.followed || 0) + ' · 传图 ' + (m.screenshotUpload?.weekDone || 0),
              risk: (m.screenshotUpload?.suggested || 0) > 0,
            }));
        const max = Math.max(1, ...list.map(i => i.score));
        return list.map(i => ({ ...i, pct: Math.max(12, Math.round((i.score / max) * 100)), isPeak: i.score === max && i.score > 0 }));
      }, [activeMode, byWecomAccount, bySales, members]);

      const deptStatus = statusMeta[dept.status] || statusMeta.delayed;

      function renderUploadProgress(done, suggested) {
        const total = (done || 0) + (suggested || 0);
        const pct = total > 0 ? Math.round(((done || 0) / total) * 100) : 100;
        const tone = pct >= 70 ? '' : pct >= 40 ? 'orange' : 'red';
        return h('span', { className: 'bb-micro-bar bb-num', title: '本周已传 ' + (done || 0) + ' 户 / 待补传 ' + (suggested || 0) + ' 户' },
          h('span', { className: 'bb-micro-track' }, h('span', { className: 'bb-micro-fill', 'data-tone': tone || undefined, style: { width: pct + '%' } })),
          h('span', null, (done || 0) + '/' + total));
      }

      return h(Fragment, null,
        // Compact Executive Status Bar
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            h('span', { className: 'bb-pill', 'data-tone': deptStatus.tone },
              h('span', { className: 'bb-dot', 'data-tone': deptStatus.tone }), deptStatus.label),
            h('span', { className: 'bb-meta-line bb-num' },
              '在池 S/A ' + saPipeline + ' 位 · 客户单删 ' + deletedCount + ' 位' + (riskyAccCount > 0 ? ' · 风险企微号 ' + riskyAccCount : ''))),
          dept.workbenchLink && h('button', {
            type: 'button',
            className: 'bb-btn bb-btn-primary',
            onClick: () => onNavigate?.(dept.workbenchLink),
          }, '进入销售工作台', h(Icon, { name: 'arrowUpRight', size: 14 }))),

        // Layer 1: Rule 4 — 4 Balanced "Left-Number / Right-Vector-Ring" Bento Cards
        h('section', { className: 'bb-bento-rings', 'aria-label': '核心执行健康环' },
          h(RingGaugeTile, {
            pct: uploadPct,
            innerPct: newAdded > 0 ? Math.min(100, Math.round((firstContacted / newAdded) * 100)) : 100,
            tone: uploadPct >= 70 ? 'green' : uploadPct >= 40 ? 'orange' : 'red',
            innerTone: 'blue',
            title: '传图覆盖率',
            badge: uploadSug > 0 ? '待补 ' + uploadSug : '健康',
            badgeTone: uploadSug > 0 ? 'orange' : 'green',
            footLeft: '已传 ' + uploadDone,
            footRight: '建议 ' + uploadSug,
            centerIcon: 'zap',
          }),
          h(RingGaugeTile, {
            pct: focusHealthPct,
            innerPct: focusRows.length > 0 ? Math.round((sCount / focusRows.length) * 100) : 0,
            tone: overdueFocus === 0 ? 'green' : focusHealthPct >= 65 ? 'orange' : 'red',
            innerTone: 'blue',
            title: 'S/A 推进健康',
            badge: overdueFocus > 0 ? '逾期 ' + overdueFocus : '按计划',
            badgeTone: overdueFocus > 0 ? 'orange' : 'green',
            footLeft: 'S 级 ' + sCount,
            footRight: 'A 级 ' + aCount,
            centerIcon: 'target',
          }),
          h(RingGaugeTile, {
            pct: retentionPct,
            innerPct: byWecomAccount.length > 0 ? Math.round(((byWecomAccount.length - riskyAccCount) / byWecomAccount.length) * 100) : 100,
            tone: riskyAccCount > 0 ? 'orange' : 'blue',
            innerTone: 'green',
            title: delRate !== null ? '好友留存率' : '企微健康率',
            badge: riskyAccCount > 0 ? '风险 ' + riskyAccCount : '稳定',
            badgeTone: riskyAccCount > 0 ? 'orange' : 'green',
            footLeft: '风险号 ' + riskyAccCount,
            footRight: '单删 ' + deletedCount,
            centerIcon: 'shield',
          }),
          h('div', { className: 'bb-ring-tile' },
            h('div', { className: 'bb-ring-left' },
              h('div', { className: 'bb-ring-title-row' },
                h('span', { className: 'bb-ring-title' }, '确认成交'),
                h('span', { className: 'bb-pill', 'data-tone': 'green' }, '已核实')),
              h('div', { className: 'bb-ring-big bb-num' }, wonDeals, h('small', null, '单')),
              h('div', { className: 'bb-ring-legend bb-num' },
                h('span', null, h('span', { className: 'bb-dot', 'data-tone': 'green' }), '确认付款 ' + payCount + ' 笔'))),
            h('div', { className: 'bb-ring-right' },
              h('div', { className: 'bb-ring-wrap' },
                h('svg', { width: 80, height: 80, viewBox: '0 0 80 80', 'aria-hidden': true },
                  h('circle', { cx: 40, cy: 40, r: 33, fill: 'none', stroke: 'var(--bb-track)', strokeWidth: 7 }),
                  h('circle', {
                    cx: 40, cy: 40, r: 33, fill: 'none', strokeWidth: 7, strokeLinecap: 'round',
                    className: 'bb-ring-arc', 'data-tone': 'green',
                    strokeDasharray: (2 * Math.PI * 33).toFixed(1),
                    strokeDashoffset: (2 * Math.PI * 33 * (1 - (wonDeals > 0 ? Math.min(1, payCount / wonDeals) : 0))).toFixed(1),
                    transform: 'rotate(-90 40 40)',
                  })),
                h('span', { className: 'bb-ring-center-icon', style: { position: 'absolute' } }, h(Icon, { name: 'wallet', size: 16 })))))),

        // Layer 2: Ref 1 Borderless Typographic KPI Strip
        h('section', { className: 'bb-kpi-strip', 'aria-label': '销售核心结果指标' },
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-eyebrow' }, h('span', null, '新增好友'), h(Icon, { name: 'sales', size: 13 })),
            h('div', { className: 'bb-kpi-big bb-num' }, h('span', null, newAdded), h('span', { className: 'bb-kpi-unit' }, '位')),
            h('div', { className: 'bb-kpi-sub bb-num' }, '已首联 ' + firstContacted + ' 位')),
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-eyebrow' }, h('span', null, '有效沟通'), h(Icon, { name: 'zap', size: 13 })),
            h('div', { className: 'bb-kpi-big bb-num' }, h('span', null, effectiveComm), h('span', { className: 'bb-kpi-unit' }, '位')),
            h('div', { className: 'bb-kpi-sub bb-num' }, '确认入档含客户回复')),
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-eyebrow' }, h('span', null, 'S / A 储备'), h(Icon, { name: 'target', size: 13 })),
            h('div', { className: 'bb-kpi-big bb-num' }, h('span', null, saPipeline), h('span', { className: 'bb-kpi-unit' }, '位')),
            h('div', { className: 'bb-kpi-sub bb-num' }, 'S 级 ' + sCount + ' · A 级 ' + aCount)),
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-eyebrow' }, h('span', null, '急跟与风控'), h(Icon, { name: 'shield', size: 13 })),
            h('div', { className: 'bb-kpi-big bb-num', 'data-tone': p0Urgent > 0 || (redlineTotal || 0) > 0 ? 'red' : p1Overdue > 0 ? 'orange' : 'green' },
              h('span', null, urgentRiskTotal), h('span', { className: 'bb-kpi-unit' }, '项')),
            h('div', { className: 'bb-kpi-sub bb-num' }, 'P0 ' + p0Urgent + ' · P1 ' + p1Overdue + (redlineTotal !== null ? ' · 红线 ' + redlineTotal : '')))),

        // Layer 3: V2 Dual Funnel (Period Flow + Current Stage Snapshot Proportional Bar)
        h('div', { className: 'bb-split-58' },
          h('section', { className: 'bb-card', 'aria-label': '期间转化漏斗' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile' }, h(Icon, { name: 'funnel', size: 15 })),
                h('h2', null, '期间转化漏斗')),
              h('span', { className: 'bb-meta-line' }, 'V2 期间流量口径 · 悬停查看定义')),
            h('div', { className: 'bb-funnel' },
              ...flowRows.map((stage, i) => {
                const prev = i > 0 ? flowRows[i - 1].count : null;
                const rate = prev && prev > 0 ? Math.min(999, Math.round(((stage.count || 0) / prev) * 100)) : null;
                const pct = (stage.count || 0) > 0 ? Math.max(8, Math.round(((stage.count || 0) / flowMax) * 100)) : 0;
                return h('div', { key: stage.key, className: 'bb-funnel-row', title: stage.definition || undefined },
                  h('span', { className: 'bb-funnel-name' }, stage.label),
                  h('div', { className: 'bb-funnel-track' },
                    pct > 0 && h('div', { className: 'bb-funnel-bar', 'data-stage': String(i), style: { width: pct + '%' } }),
                    rate !== null && h('span', { className: 'bb-funnel-rate bb-num' }, '转化 ' + rate + '%')),
                  h('span', { className: 'bb-funnel-val bb-num' }, stage.count ?? 0, h('small', null, stage.key === 'won' ? '单' : '位')));
              }))),

          h('section', { className: 'bb-card', 'aria-label': '当前在池阶段分布' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile', 'data-tone': 'purple' }, h(Icon, { name: 'overview', size: 15 })),
                h('h2', null, '当前在池阶段分布')),
              h('span', { className: 'bb-pill bb-num' }, '活跃 ' + stageTotal + ' 位')),
            stageTotal > 0
              ? h('div', { className: 'bb-prop-bar', 'aria-label': '在池阶段比例条' },
                ...stageSnapshot.filter(s => (s.count || 0) > 0).map(s => {
                  const pct = Math.round((s.count / stageTotal) * 100);
                  return h('div', {
                    key: s.key,
                    className: 'bb-prop-seg bb-num',
                    'data-tone': stageToneMap[s.key] || 'blue',
                    style: { flex: s.count },
                    title: s.label + ' ' + s.count + ' 位（' + pct + '%）',
                  }, pct >= 24 ? (s.label + ' ' + pct + '%') : (pct + '%'));
                }))
              : h('div', { className: 'bb-empty-muted', style: { padding: '12px' } }, '当前暂无在池客户阶段快照'),
            stageSnapshot.length > 0 && h('div', { className: 'bb-stage-legend' },
              ...stageSnapshot.map(s => h('div', { key: s.key, className: 'bb-stage-cell' },
                h('span', null,
                  h('span', { className: 'bb-dot', 'data-tone': stageToneMap[s.key] === 'amber' ? 'orange' : stageToneMap[s.key] === 'cyan' ? 'blue' : stageToneMap[s.key] }),
                  s.label),
                h('strong', { className: 'bb-num' }, s.count ?? 0)))),
            h('div', { className: 'bb-closed-strip bb-num' },
              h('span', null, '已结案归档'),
              h('span', null, '休眠 ' + (closedCounts.sleeping ?? 0) + ' 位 · 流失 ' + (closedCounts.lost ?? 0) + ' 位')))),

        // Layer 4: 65% Team Momentum + Dual Matrix (byWecomAccount / bySales) | 35% Boss Radar + S/A Wall
        h('div', { className: 'bb-split-65' },
          h('section', { className: 'bb-card', 'aria-label': '战报与企微号矩阵' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile', 'data-tone': 'purple' }, h(Icon, { name: 'hr', size: 15 })),
                h('h2', null, '销售团队战报'),
                hasV2Matrix && h('div', { className: 'bb-seg', role: 'group', 'aria-label': '切换企微号或销售矩阵' },
                  h('button', { type: 'button', 'aria-pressed': activeMode === 'accounts', onClick: () => setTeamViewMode('accounts') }, '按企微号 (' + byWecomAccount.length + ')'),
                  h('button', { type: 'button', 'aria-pressed': activeMode === 'sales', onClick: () => setTeamViewMode('sales') }, '按销售 (' + bySales.length + ')'))),
              h('div', { className: 'bb-toolbar' },
                h('label', { className: 'bb-search' },
                  h(Icon, { name: 'search', size: 13 }),
                  h('input', {
                    type: 'search',
                    placeholder: activeMode === 'accounts' ? '搜企微号 / 负责人' : '搜索销售姓名',
                    'aria-label': '搜索战报矩阵',
                    value: matrixQuery,
                    onChange: e => setMatrixQuery(e.target.value),
                  })),
                h('button', {
                  type: 'button',
                  className: 'bb-chip',
                  'aria-pressed': onlyIssues,
                  onClick: () => setOnlyIssues(v => !v),
                }, '仅看异常'))),

            // Ref 2 Exact Monochrome Glowing Spectrum Bars
            momentumItems.length > 0 && h('div', { className: 'bb-spectrum-row', 'aria-label': '团队活跃势能分布' },
              h('div', { className: 'bb-spectrum-stat' },
                h('span', null, '有效沟通'),
                h('strong', { className: 'bb-num' }, effectiveComm + ' 位'),
                h('span', null, activeMode === 'accounts' ? byWecomAccount.length + ' 个企微号' : bySales.length + ' 位销售')),
              h('div', { className: 'bb-spectrum-bars' },
                ...momentumItems.map(item => h('div', { key: item.key, className: 'bb-mbar-col', title: item.label + '：' + item.detail },
                  h('div', {
                    className: 'bb-mbar',
                    'data-peak': item.isPeak ? 'true' : undefined,
                    'data-risk': !item.isPeak && item.risk ? 'true' : undefined,
                    style: { height: item.pct + '%' },
                  }),
                  h('span', { className: 'bb-mbar-lbl' }, item.label)))),
              h('div', { className: 'bb-spectrum-stat', style: { textAlign: 'right' } },
                h('span', null, '本周传图'),
                h('strong', { className: 'bb-num' }, uploadDone + ' 户'),
                h('span', null, '待补 ' + uploadSug + ' 户'))),

            // Matrix Table
            activeMode === 'accounts'
              ? (filteredAccounts.length > 0
                ? h('div', { className: 'bb-table-wrap' },
                  h('table', { className: 'bb-table' },
                    h('thead', null, h('tr', null,
                      h('th', null, '接待企微号'),
                      h('th', null, '负责 / 代管'),
                      h('th', null, '在池 / 新增 / 单删'),
                      h('th', null, '首联 / 有效沟通'),
                      h('th', null, 'P0 / P1 / S·A'),
                      h('th', null, '本周传图'),
                      canViewRedline && h('th', null, '红线'))),
                    h('tbody', null, ...filteredAccounts.map(row => {
                      const hm = healthMeta(row.health);
                      const rKey = (row.corpId || 'unlinked') + ':' + (row.userId || row.displayName);
                      return h('tr', { key: rKey },
                        h('td', null,
                          h('div', { style: { display: 'grid', gap: '2px' } },
                            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 600 } },
                              h('span', { className: 'bb-dot', 'data-tone': hm.tone, title: '账号健康：' + hm.label }),
                              row.displayName || '未关联企微号'),
                            h('span', { className: 'bb-meta-line' }, hm.label))),
                        h('td', null,
                          row.personName ? h('span', null, row.personName) : h('span', { className: 'bb-meta-line' }, '待认领'),
                          row.deputyName && h('span', { className: 'bb-pill', 'data-tone': 'orange', style: { marginLeft: '6px' } }, row.deputyName + ' 代管')),
                        h('td', { className: 'bb-num' }, (row.customers ?? 0) + ' / +' + (row.newCustomers ?? 0) + (row.deletedByCustomer ? ' / -' + row.deletedByCustomer : '')),
                        h('td', { className: 'bb-num' }, (row.firstContacted ?? 0) + ' / ' + (row.effectiveComm ?? 0)),
                        h('td', { className: 'bb-num' },
                          h('span', { style: { color: row.p0Urgent > 0 ? 'var(--bb-red)' : undefined, fontWeight: row.p0Urgent > 0 ? 700 : 400 } }, row.p0Urgent ?? 0),
                          ' / ',
                          h('span', { style: { color: row.p1Overdue > 0 ? 'var(--bb-orange)' : undefined } }, row.p1Overdue ?? 0),
                          ' / ',
                          row.saPipeline ?? 0),
                        h('td', null, renderUploadProgress(row.uploadWeekDone, row.uploadSuggested)),
                        canViewRedline && h('td', { className: 'bb-num' },
                          row.redlineOpen === null ? '—'
                            : row.redlineOpen > 0 ? h('span', { className: 'bb-pill', 'data-tone': 'red' }, row.redlineOpen) : '0'));
                    }))))
                : h('div', { className: 'bb-empty-muted' }, '没有符合筛选条件的接待企微号'))
              : activeMode === 'sales'
                ? (filteredSales.length > 0
                  ? h('div', { className: 'bb-table-wrap' },
                    h('table', { className: 'bb-table' },
                      h('thead', null, h('tr', null,
                        h('th', null, '销售成员'),
                        h('th', null, '在池 / 新增 / 单删'),
                        h('th', null, '首联 / 有效沟通'),
                        h('th', null, 'P0 / P1 / S·A'),
                        h('th', null, '本周传图'),
                        canViewRedline && h('th', null, '红线'),
                        h('th', null, '日报'))),
                      h('tbody', null, ...filteredSales.map(row => {
                        const hm = healthMeta(row.health);
                        const daily = dailyByPerson.get(row.personId) || '—';
                        return h('tr', { key: row.personId },
                          h('td', null,
                            h('div', { style: { display: 'grid', gap: '3px' } },
                              h('span', { className: 'bb-person-cell' },
                                h('span', { className: 'bb-avatar', 'data-tone': String(avatarTone(row.personName)) }, [...(row.personName || '销')][0]),
                                row.personName,
                                row.health && h('span', { className: 'bb-dot', 'data-tone': hm.tone, title: '企微健康：' + hm.label })),
                              (row.accounts || []).length > 0 && h('span', { className: 'bb-meta-line' },
                                row.accounts.map(a => a.displayName).join(' · ')))),
                          h('td', { className: 'bb-num' }, (row.customers ?? 0) + ' / +' + (row.newCustomers ?? 0) + (row.deletedByCustomer ? ' / -' + row.deletedByCustomer : '')),
                          h('td', { className: 'bb-num' }, (row.firstContacted ?? 0) + ' / ' + (row.effectiveComm ?? 0)),
                          h('td', { className: 'bb-num' },
                            h('span', { style: { color: row.p0Urgent > 0 ? 'var(--bb-red)' : undefined, fontWeight: row.p0Urgent > 0 ? 700 : 400 } }, row.p0Urgent ?? 0),
                            ' / ',
                            h('span', { style: { color: row.p1Overdue > 0 ? 'var(--bb-orange)' : undefined } }, row.p1Overdue ?? 0),
                            ' / ',
                            row.saPipeline ?? 0),
                          h('td', null, renderUploadProgress(row.uploadWeekDone, row.uploadSuggested)),
                          canViewRedline && h('td', { className: 'bb-num' },
                            row.redlineOpen === null ? '—'
                              : row.redlineOpen > 0 ? h('span', { className: 'bb-pill', 'data-tone': 'red' }, row.redlineOpen) : '0'),
                          h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(daily) }, daily)));
                      }))))
                  : h('div', { className: 'bb-empty-muted' }, '没有符合筛选条件的销售成员'))
                : (filteredLegacyMembers.length > 0
                  ? h('div', { className: 'bb-table-wrap' },
                    h('table', { className: 'bb-table' },
                      h('thead', null, h('tr', null,
                        h('th', null, '销售'),
                        h('th', null, '本周传图'),
                        h('th', null, '跟进 / 电话 / 新客'),
                        h('th', null, '日报状态'))),
                      h('tbody', null, ...filteredLegacyMembers.map(row => h('tr', { key: row.personId },
                        h('td', null, h('span', { className: 'bb-person-cell' },
                          h('span', { className: 'bb-avatar', 'data-tone': String(avatarTone(row.name)) }, [...(row.name || '销')][0]),
                          row.name)),
                        h('td', null, renderUploadProgress(row.screenshotUpload?.weekDone, row.screenshotUpload?.suggested)),
                        h('td', { className: 'bb-num' }, row.businessActivity
                          ? '跟进 ' + (row.businessActivity.followed ?? 0) + ' · 电话 ' + (row.businessActivity.phoneCalls ?? 0) + ' · 新客 ' + (row.businessActivity.newCustomers ?? 0) : '—'),
                        h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(row.daily) }, row.daily || '—')))))))
                  : h('div', { className: 'bb-empty-muted' }, '暂无销售团队数据'))),

          // Right Stack: Boss Radar + S/A Focus Wall
          h('div', { className: 'bb-stack' },
            h('section', { className: 'bb-card', 'data-rim': alerts.length > 0 ? 'amber' : undefined, 'aria-label': '老板关注雷达' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h('span', { className: 'bb-icon-tile', 'data-tone': alerts.length ? 'orange' : 'green' },
                    h(Icon, { name: alerts.length ? 'alert' : 'check', size: 15 })),
                  h('h2', null, '老板关注雷达')),
                alerts.length > 0 && h('span', { className: 'bb-pill bb-num', 'data-tone': 'orange' }, alerts.length + ' 项')),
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
                  }, label + ' ' + c)),
                alertFilter !== 'handled' && shownAlerts.length > 1 && h('button', {
                  type: 'button', className: 'bb-chip', disabled: radarBusy,
                  onClick: markShownHandled,
                }, '全标已处理')),
              shownAlerts.length > 0
                ? h('ul', { className: 'bb-list' },
                  ...shownAlerts.map((row, idx) => {
                    const done = isAlertHandled(row, idx);
                    return h('li', { key: alertKeyOf(row, idx), className: 'bb-list-row' + (done ? ' is-handled' : '') },
                      h('button', {
                        type: 'button', role: 'checkbox',
                        'aria-checked': String(done),
                        'aria-label': done ? '恢复这条提醒' : '标记为已处理',
                        className: 'bb-check-btn', disabled: radarBusy,
                        onClick: () => toggleAlertHandled(row, idx),
                      }, h(Icon, { name: 'check', size: 11 })),
                      h('span', { className: 'bb-dot', 'data-tone': done ? 'green' : alertDotTone(row) }),
                      h('div', { className: 'bb-list-main' },
                        h('span', { className: 'bb-list-title bb-alert-text', title: formatAlertText(row) }, formatAlertText(row)),
                        row.at && h('span', { className: 'bb-list-sub bb-num' }, formatTime(row.at, timezone))),
                      !done && row.drilldown && h('button', {
                        type: 'button', className: 'bb-btn-link',
                        onClick: () => onNavigate?.(row.drilldown),
                      }, alertAction(row.category), h(Icon, { name: 'arrowUpRight', size: 13 })),
                      done && h('button', {
                        type: 'button', className: 'bb-btn-link', disabled: radarBusy,
                        onClick: () => toggleAlertHandled(row, idx),
                      }, '恢复'));
                  }))
                : h('div', { className: 'bb-empty-ok' },
                  h(Icon, { name: 'check', size: 15 }),
                  h('span', null, alertFilter === 'handled' ? '暂无已处理项' : '当前没有要你操心的风险项'))),

            h('section', { className: 'bb-card', 'aria-label': 'S/A 重点客户推进墙' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h('span', { className: 'bb-icon-tile', 'data-tone': 'gold' }, h(Icon, { name: 'target', size: 15 })),
                  h('h2', null, 'S/A 重点客户')),
                h('div', { className: 'bb-chips', role: 'group', 'aria-label': '按客户等级筛选' },
                  ...[
                    ['all', '全部 ' + focusRows.length],
                    ['S', 'S ' + sCount],
                    ['A', 'A ' + aCount],
                  ].map(([key, label]) => h('button', {
                    key, type: 'button', className: 'bb-chip bb-num',
                    'aria-pressed': focusGrade === key,
                    onClick: () => setFocusGrade(key),
                  }, label)))),
              focusRows.length > 0 && (sCount > 0 || aCount > 0) && h('div', { className: 'bb-prop-bar', style: { height: '28px' }, 'aria-label': 'S/A 客户占比分布' },
                sCount > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'gold', style: { flex: sCount } }, 'S ' + Math.round((sCount / focusRows.length) * 100) + '%'),
                aCount > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'coral', style: { flex: aCount } }, 'A ' + Math.round((aCount / focusRows.length) * 100) + '%')),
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
                        h(Icon, { name: 'chevronRight', size: 14 })));
                  }))
                : h('div', { className: 'bb-empty-muted' }, '当前暂无 ' + (focusGrade === 'all' ? 'S/A' : focusGrade + ' 级') + ' 重点客户')))),

        drawerCustomer && h(ReadOnlyCustomerDrawer, {
          target: drawerCustomer,
          onClose: () => setDrawerCustomer(null),
          onNavigate,
        }));
    }
