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
      if (day < todayStr) return { text: '逾期 · ' + day.slice(5), tone: 'red' };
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
                    h('strong', { style: { opacity: f?.value ? 1 : 0.42 } }, val),
                    f?.quote && h('span', { className: 'bb-portrait-quote' }, '“' + f.quote + '”'));
                }))),
            h('div', { className: 'bb-drawer-section' },
              h('h4', null, '推进计划与三层标签'),
              h('div', { style: { fontSize: '12.5px', fontWeight: 500 } }, '下一步：' + (cust.nextStep?.trim() || '未安排') + (cust.nextFollowAt ? '（' + cust.nextFollowAt + '）' : '')),
              h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px' } },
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
              ...cust.events.slice(0, 6).map((ev, i) => h('div', { key: i, style: { fontSize: '12.5px', display: 'grid', gap: '2px', borderTop: i ? '1px solid var(--bb-line-soft)' : 'none', paddingTop: i ? '6px' : 0 } },
                h('span', { className: 'bb-meta-line' }, (ev.actor || '系统') + ' · ' + String(ev.at || '').slice(5, 16).replace('T', ' ')),
                h('span', null, ev.text || '—')))))));
    }

    function SalesExecutiveView({ dept, period, timezone, onNavigate }) {
      const [alertFilter, setAlertFilter] = useState('all');
      const [focusGrade, setFocusGrade] = useState('all');
      const [matrixQuery, setMatrixQuery] = useState('');
      const [onlyIssues, setOnlyIssues] = useState(false);
      const [showDiverge, setShowDiverge] = useState(true);
      const [handledOverrides, setHandledOverrides] = useState({});
      const [radarBusy, setRadarBusy] = useState(false);
      const [radarNote,setRadarNote] = useState(null);
      const radarWrite = useRef(null);
      useEffect(() => {
        setHandledOverrides({});
        setRadarNote(null);
        setRadarBusy(false);
        return () => { radarWrite.current?.abort(); radarWrite.current=null; };
      },[dept]);
      const [drawerCustomer, setDrawerCustomer] = useState(null);
      const [selectedPersonId, setSelectedPersonId] = useState('');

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
          { key: 'added', label: '新加好友', count: v2Summary.newCustomers ?? getMetric('sales.funnel.wechatAdded')?.value ?? 0, definition: '所选周期内新增或回流好友' },
          { key: 'firstContacted', label: '已首联', count: getMetric('sales.funnel.wechatAdded')?.value ?? 0, definition: '周期内完成首次触达的客户' },
          { key: 'effectiveComm', label: '有效沟通', count: getMetric('sales.funnel.communicationConfirmed')?.value ?? 0, definition: '周期内确认入档且含客户发言' },
          { key: 'won', label: '成交', count: getMetric('sales.funnel.sales')?.value ?? 0, definition: '周期内已确认成交单数' },
        ];
      }, [dept.v2Funnel, v2Summary, metricsById]);
      const flowMax = Math.max(1, ...flowRows.map(s => s.count || 0));

      const bottleneck = useMemo(() => {
        let worst = null;
        for (let i = 1; i < flowRows.length; i++) {
          const prev = flowRows[i - 1]?.count || 0;
          const cur = flowRows[i]?.count || 0;
          if (prev <= 0) continue;
          const rate = Math.round((cur / prev) * 100);
          if (!worst || rate < worst.rate) {
            worst = { index: i, fromLabel: flowRows[i - 1].label, toLabel: flowRows[i].label, rate };
          }
        }
        return worst;
      }, [flowRows]);

      const stageSnapshot = useMemo(() => (
        Array.isArray(dept.v2Funnel?.stages) && dept.v2Funnel.stages.length > 0 ? dept.v2Funnel.stages : []
      ), [dept.v2Funnel]);
      const stageTotal = stageSnapshot.reduce((sum, s) => sum + (s.count || 0), 0);
      const closedCounts = dept.v2Funnel?.closed || { sleeping: 0, lost: 0 };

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
        if (!targets.length || radarBusy || !window.confirm('确认将当前筛选的 ' + targets.length + ' 条提醒标记为已处理？')) return;
        const items=targets.map(row=>({id:row.id,label:formatAlertText(row)}));
        void postRadarHandled({action:'mark-many',items},Object.fromEntries(items.map(item=>[item.id,true])));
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
      const shownAlerts = (alertFilter === 'handled'
        ? handledAlerts
        : sortedAlerts.filter(a => alertFilter === 'all' || alertGroup(a.category) === alertFilter))
        .filter(a => !selectedPersonId || !a.personId || a.personId === selectedPersonId);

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
      const filteredFocus = focusRows.filter(r =>
        (focusGrade === 'all' || r.grade === focusGrade) && (!selectedPersonId || r.personId === selectedPersonId)
      );
      const selectedPersonName = selectedPersonId ? (memberById.get(selectedPersonId)?.name || bySales.find(s => s.personId === selectedPersonId)?.personName || '指定销售') : '';
      const accHealthCounts = byWecomAccount.reduce((acc, r) => {
        if (r.health === 'healthy') acc.healthy += 1;
        else if (r.health === 'warning') acc.warning += 1;
        else if (r.health === 'danger') acc.danger += 1;
        return acc;
      }, { healthy: 0, warning: 0, danger: 0 });
      const endToEndRate = flowRows.length >= 2 && (flowRows[0]?.count || 0) > 0
        ? Math.round(((flowRows[flowRows.length - 1]?.count || 0) / flowRows[0].count) * 1000) / 10
        : null;
      function renderCommCell(first, eff) {
        const f = Number(first) || 0;
        const e = Number(eff) || 0;
        const pct = f > 0 ? Math.min(100, Math.round((e / f) * 100)) : 0;
        const tone = pct >= 70 ? 'green' : pct >= 45 ? 'blue' : 'orange';
        return h('div', { className: 'bb-comm-cell bb-num', title: f > 0 ? '首联→有效转化 ' + pct + '%' : undefined },
          h('span', null, f + ' / ' + e),
          f > 0 && h('span', { className: 'bb-comm-track' }, h('span', { className: 'bb-comm-fill', 'data-tone': tone, style: { width: pct + '%' } })));
      }

      // Right Action Rail Tab: defaults to 'radar' when active alerts exist, otherwise 'focus'
      const [railTab, setRailTab] = useState(() => (rawAlerts.some(a => !a.handled) ? 'radar' : 'focus'));

      // Row 1 KPI Metrics (Deduplicated, 4 Executive Dimensions)
      const wonDeals = flowRows.find(f => f.key === 'won')?.count ?? getMetric('sales.funnel.sales')?.value ?? 0;
      const payCount = getMetric('sales.funnel.payments')?.value ?? 0;
      const payPct = wonDeals > 0 ? Math.min(100, Math.round((payCount / wonDeals) * 100)) : 0;
      const newAdded = flowRows.find(f => f.key === 'added')?.count ?? v2Summary.newCustomers ?? getMetric('sales.funnel.wechatAdded')?.value ?? 0;
      const firstContacted = flowRows.find(f => f.key === 'firstContacted')?.count ?? 0;
      const effectiveComm = flowRows.find(f => f.key === 'effectiveComm')?.count ?? getMetric('sales.funnel.communicationConfirmed')?.value ?? 0;
      const commRate = newAdded > 0 ? Math.min(100, Math.round((effectiveComm / newAdded) * 100)) : (effectiveComm > 0 ? 100 : 0);

      const uploadDone = v2Summary.uploadWeekDone ?? getMetric('v2_upload_week_done')?.value ?? 0;
      const uploadSug = v2Summary.uploadSuggested ?? getMetric('v2_upload_suggested')?.value ?? 0;
      const uploadDenom = uploadDone + uploadSug;
      const uploadPct = uploadDenom > 0 ? Math.round((uploadDone / uploadDenom) * 100) : 100;

      const riskyAccCount = v2Summary.riskyAccounts ?? getMetric('v2_risky_accounts')?.value ?? 0;
      const deletedCount = v2Summary.deletedByCustomer ?? getMetric('v2_deleted_by_customer')?.value ?? 0;
      const delRate = typeof v2Summary.singleDeleteRate === 'number'
        ? v2Summary.singleDeleteRate
        : (typeof getMetric('v2_single_delete_rate')?.value === 'number' ? getMetric('v2_single_delete_rate').value : null);
      const retentionPct = delRate !== null ? Math.max(0, Math.round((1 - delRate) * 100))
        : (byWecomAccount.length > 0 ? Math.round(((byWecomAccount.length - riskyAccCount) / byWecomAccount.length) * 100) : 100);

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

      // Matrix filtering & Chart 3 (Symmetric Output vs Backlog Diverging Bars)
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

      const divergeRows = useMemo(() => {
        const raw = activeMode === 'accounts'
          ? filteredAccounts.slice(0, 8).map(r => ({
            key: (r.corpId || 'x') + ':' + (r.userId || r.displayName),
            label: r.displayName || '未关联',
            output: (r.effectiveComm || 0) + (r.uploadWeekDone || 0),
            outputTip: '有效沟通 ' + (r.effectiveComm || 0) + ' + 传图 ' + (r.uploadWeekDone || 0),
            risk: (r.p0Urgent || 0) + (r.p1Overdue || 0) + (r.deletedByCustomer || 0),
            riskTip: 'P0 ' + (r.p0Urgent || 0) + ' · P1 ' + (r.p1Overdue || 0) + ' · 单删 ' + (r.deletedByCustomer || 0),
            danger: (r.p0Urgent || 0) > 0 || r.health === 'danger',
          }))
          : activeMode === 'sales'
            ? filteredSales.slice(0, 8).map(r => ({
              key: r.personId,
              label: r.personName,
              output: (r.effectiveComm || 0) + (r.uploadWeekDone || 0),
              outputTip: '有效沟通 ' + (r.effectiveComm || 0) + ' + 传图 ' + (r.uploadWeekDone || 0),
              risk: (r.p0Urgent || 0) + (r.p1Overdue || 0) + (r.deletedByCustomer || 0),
              riskTip: 'P0 ' + (r.p0Urgent || 0) + ' · P1 ' + (r.p1Overdue || 0) + ' · 单删 ' + (r.deletedByCustomer || 0),
              danger: (r.p0Urgent || 0) > 0 || r.health === 'danger',
            }))
            : filteredLegacyMembers.slice(0, 8).map(m => ({
              key: m.personId,
              label: m.name,
              output: (m.businessActivity?.followed || 0) + (m.screenshotUpload?.weekDone || 0),
              outputTip: '跟进 ' + (m.businessActivity?.followed || 0) + ' + 传图 ' + (m.screenshotUpload?.weekDone || 0),
              risk: m.screenshotUpload?.suggested || 0,
              riskTip: '建议补传 ' + (m.screenshotUpload?.suggested || 0),
              danger: false,
            }));
        const maxOut = Math.max(1, ...raw.map(i => i.output));
        const maxRisk = Math.max(1, ...raw.map(i => i.risk));
        return raw.map(i => ({
          ...i,
          outPct: i.output > 0 ? Math.max(6, Math.round((i.output / maxOut) * 100)) : 0,
          riskPct: i.risk > 0 ? Math.max(6, Math.round((i.risk / maxRisk) * 100)) : 0,
        }));
      }, [activeMode, filteredAccounts, filteredSales, filteredLegacyMembers]);

      function renderUploadProgress(done, suggested) {
        const total = (done || 0) + (suggested || 0);
        if (total === 0) {
          return h('span', { className: 'bb-meta-line bb-num', title: '本周暂无建议补传任务' }, '无需补传');
        }
        const pct = Math.round(((done || 0) / total) * 100);
        const tone = pct >= 75 ? 'green' : pct >= 45 ? 'orange' : 'red';
        return h('span', { className: 'bb-micro-bar bb-num', title: '本周已传 ' + (done || 0) + ' 户 / 待补传 ' + (suggested || 0) + ' 户' },
          h('span', { className: 'bb-micro-track' }, h('span', { className: 'bb-micro-fill', 'data-tone': tone, style: { width: pct + '%' } })),
          h('span', null, (done || 0) + '/' + total));
      }

      return h(Fragment, null,
        // ROW 1: Full-Bleed 4-Col Hairline KPI Strip with Embedded Micro-Visuals
        h('section', { className: 'bb-kpi-band', 'aria-label': '核心经营指标' },
          // Col 1: Confirmed Deals
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-main' },
              h('div', { className: 'bb-kpi-eyebrow' },
                h('span', null, '确认成交'),
                h('span', { className: 'bb-pill', 'data-tone': 'green' }, '已核实')),
              h('div', { className: 'bb-kpi-val bb-num' }, wonDeals, h('small', null, '单')),
              h('div', { className: 'bb-kpi-sub bb-num' }, '确认付款 ' + payCount + ' 笔'),
              h('div', { className: 'bb-kpi-bar-wrap', title: '付款核实率 ' + payPct + '%' },
                h('div', { className: 'bb-kpi-bar-fill', style: { width: payPct + '%' } })))),

          // Col 2: New Added & Effective Communication
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-main' },
              h('div', { className: 'bb-kpi-eyebrow' }, h('span', null, '新增与有效沟通')),
              h('div', { className: 'bb-kpi-val bb-num' },
                newAdded,
                h('span', { className: 'bb-kpi-arrow' }, '→'),
                effectiveComm,
                h('small', null, '位')),
              h('div', { className: 'bb-kpi-sub bb-num' }, '已首联 ' + firstContacted + ' 位 · 沟通率 ' + commRate + '%')),
            h(MiniVectorRing, { pct: commRate, tone: commRate >= 60 ? 'blue' : 'orange', label: commRate + '%' })),

          // Col 3: Upload Coverage & WeCom Health
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-main' },
              h('div', { className: 'bb-kpi-eyebrow' },
                h('span', null, '传图与企微健康'),
                riskyAccCount > 0
                  ? h('span', { className: 'bb-pill', 'data-tone': 'orange' }, '风险号 ' + riskyAccCount)
                  : uploadSug > 0
                    ? h('span', { className: 'bb-pill' }, '待补 ' + uploadSug)
                    : h('span', { className: 'bb-pill', 'data-tone': 'green' }, '健康')),
              h('div', { className: 'bb-kpi-val bb-num' }, uploadPct + '%', h('small', null, '覆盖')),
              h('div', { className: 'bb-kpi-sub bb-num' },
                '已传 ' + uploadDone + ' / 待补 ' + uploadSug + ' · 留存 ' + retentionPct + '%' + (deletedCount > 0 ? ' (-' + deletedCount + ')' : ''))),
            h(MiniVectorRing, {
              pct: uploadPct,
              innerPct: retentionPct,
              tone: uploadPct >= 70 ? 'green' : uploadPct >= 45 ? 'orange' : 'red',
              innerTone: riskyAccCount > 0 ? 'orange' : 'blue',
            })),

          // Col 4: Urgent & Risk Governance + S/A Count
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-main' },
              h('div', { className: 'bb-kpi-eyebrow' },
                h('span', null, '急跟与风控'),
                h('button', {
                  type: 'button',
                  className: 'bb-pill bb-pill-btn bb-num',
                  'data-tone': overdueFocus > 0 ? 'orange' : undefined,
                  title: '点击查看右侧 S/A 重点客户',
                  onClick: () => setRailTab('focus'),
                }, 'S/A ' + saPipeline + (overdueFocus > 0 ? ' · 逾期 ' + overdueFocus : ' 位'))),
              h('div', {
                className: 'bb-kpi-val bb-num',
                'data-tone': p0Urgent > 0 || (redlineTotal || 0) > 0 ? 'red' : p1Overdue > 0 ? 'orange' : 'green',
                style: { cursor: 'pointer' },
                title: '点击切到右侧待决雷达',
                onClick: () => setRailTab('radar'),
              }, urgentRiskTotal, h('small', null, '项')),
              h('div', { className: 'bb-kpi-sub bb-num' },
                'P0 ' + p0Urgent + ' · P1 ' + p1Overdue + (redlineTotal !== null ? ' · 红线 ' + redlineTotal : ' · 重点跟进正常')),
              h('div', { className: 'bb-kpi-bar-wrap', title: urgentRiskTotal > 0 ? '待处理急跟与风险占比' : '风险清零' },
                h('div', {
                  className: 'bb-kpi-bar-fill',
                  'data-tone': p0Urgent > 0 || (redlineTotal || 0) > 0 ? 'red' : p1Overdue > 0 ? 'orange' : 'green',
                  style: { width: urgentRiskTotal > 0 ? Math.min(100, Math.max(12, urgentRiskTotal * 14)) + '%' : '100%' },
                }))))),

        // ROW 2: 56% / 44% Hairline Analytics Band
        h('div', { className: 'bb-grid-row bb-row-analytics' },
          // Left: Chart 1 — Stepped Precision Funnel + Auto Bottleneck Callout
          h('section', { className: 'bb-pane', 'aria-label': '期间转化效率' },
            h('div', { className: 'bb-pane-head' },
              h('div', { className: 'bb-pane-title' },
                h('h2', null, '期间转化效率'),
                endToEndRate !== null
                  ? h('span', { className: 'bb-pill bb-num', 'data-tone': endToEndRate >= 8 ? 'green' : 'blue' }, '全链成交 ' + endToEndRate + '%')
                  : h('span', { className: 'bb-meta-line' }, '期间流量口径')),
              bottleneck
                ? h('span', { className: 'bb-pill bb-num', 'data-tone': bottleneck.rate < 30 ? 'orange' : undefined },
                  '最大卡点：' + bottleneck.fromLabel + '→' + bottleneck.toLabel + ' ' + bottleneck.rate + '%')
                : h('span', { className: 'bb-meta-line' }, '悬停行可查看指标定义')),
            h('div', { className: 'bb-funnel' },
              ...flowRows.map((stage, i) => {
                const prev = i > 0 ? flowRows[i - 1].count : null;
                const rate = prev && prev > 0 ? Math.min(999, Math.round(((stage.count || 0) / prev) * 100)) : null;
                const pct = (stage.count || 0) > 0 ? Math.max(4, Math.round(((stage.count || 0) / flowMax) * 100)) : 0;
                const isWorst = Boolean(bottleneck && bottleneck.index === i && bottleneck.rate < 50);
                return h('div', { key: stage.key, className: 'bb-funnel-row', title: stage.definition || undefined },
                  h('span', { className: 'bb-funnel-name' }, stage.label),
                  h('div', { className: 'bb-funnel-track' },
                    pct > 0 && h('div', {
                      className: 'bb-funnel-bar',
                      'data-stage': String(i),
                      'data-bottleneck': isWorst ? 'true' : undefined,
                      style: { width: pct + '%' },
                    })),
                  h('span', { className: 'bb-funnel-val bb-num' }, stage.count ?? 0, h('small', null, stage.key === 'won' ? '单' : '位')),
                  h('span', { className: 'bb-funnel-conv bb-num', 'data-bottleneck': isWorst ? 'true' : undefined },
                    i === 0 ? '基线' : (rate !== null ? ('→ ' + rate + '%') : '—')));
              }))),

          // Right: Chart 2 — Attio 10px Flat Stage Segmented Bar + 5-Stage Legend
          h('section', { className: 'bb-pane', 'aria-label': '当前在池阶段分布' },
            h('div', { className: 'bb-pane-head' },
              h('div', { className: 'bb-pane-title' },
                h('h2', null, '当前在池阶段分布')),
              h('span', { className: 'bb-pill bb-num' }, '活跃 ' + stageTotal + ' 位')),
            stageTotal > 0
              ? h('div', { className: 'bb-prop-bar', 'aria-label': '在池阶段比例条' },
                ...stageSnapshot.filter(s => (s.count || 0) > 0).map(s => {
                  const pct = Math.round((s.count / stageTotal) * 100);
                  return h('div', {
                    key: s.key,
                    className: 'bb-prop-seg',
                    'data-tone': stageToneMap[s.key] || 'blue',
                    style: { flex: s.count },
                    title: s.label + ' ' + s.count + ' 位（' + pct + '%）',
                  });
                }))
              : h('div', { className: 'bb-meta-line', style: { padding: '6px 0' } }, '当前暂无在池客户阶段快照'),
            stageSnapshot.length > 0 && h('div', { className: 'bb-stage-legend' },
              ...stageSnapshot.map(s => {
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
            h('div', { className: 'bb-closed-strip bb-num' },
              h('span', null, '已结案归档'),
              h('span', null, '休眠 ' + (closedCounts.sleeping ?? 0) + ' 位 · 流失 ' + (closedCounts.lost ?? 0) + ' 位')))),

        // ROW 3: 62% Team Execution Matrix + Diverging Chart | 38% Tabbed Attention Rail
        h('div', { className: 'bb-grid-row bb-row-exec' },
          h('section', { className: 'bb-pane', 'aria-label': '团队执行矩阵' },
            h('div', { className: 'bb-pane-head' },
              h('div', { className: 'bb-pane-title' },
                h('h2', null, '团队执行矩阵'),
                hasV2Matrix && h('div', { className: 'bb-seg', role: 'group', 'aria-label': '切换企微号或销售矩阵' },
                  h('button', { type: 'button', 'aria-pressed': activeMode === 'accounts', onClick: () => setTeamViewMode('accounts') }, '按企微号 (' + byWecomAccount.length + ')'),
                  h('button', { type: 'button', 'aria-pressed': activeMode === 'sales', onClick: () => setTeamViewMode('sales') }, '按销售 (' + bySales.length + ')')),
                (accHealthCounts.healthy + accHealthCounts.warning + accHealthCounts.danger) > 0 && h('span', { className: 'bb-meta-line bb-num' },
                  '健康 ' + accHealthCounts.healthy + (accHealthCounts.warning ? ' · 注意 ' + accHealthCounts.warning : '') + (accHealthCounts.danger ? ' · 风险 ' + accHealthCounts.danger : ''))),
              h('div', { className: 'bb-toolbar' },
                divergeRows.length > 0 && h('button', {
                  type: 'button',
                  className: 'bb-chip',
                  'aria-pressed': showDiverge,
                  onClick: () => setShowDiverge(v => !v),
                }, '产出/积压图'),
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

            // Chart 3: Symmetric "Output vs Backlog" Diverging Bar Chart
            showDiverge && divergeRows.length > 0 && h('div', { className: 'bb-diverge', 'aria-label': '产出与风险积压双向对比图' },
              h('div', { className: 'bb-diverge-head' },
                h('span', null, activeMode === 'accounts' ? '接待企微号' : '销售成员'),
                h('span', { style: { textAlign: 'right', paddingRight: '4px' } }, '正向产出（有效沟通 + 传图）'),
                h('span', null),
                h('span', { style: { paddingLeft: '4px' } }, '风险积压（P0 + P1 + 单删）')),
              ...divergeRows.map(item => h('div', { key: item.key, className: 'bb-diverge-row' },
                h('span', { className: 'bb-diverge-name', title: item.label }, item.label),
                h('div', { className: 'bb-diverge-left', title: item.outputTip },
                  h('span', { className: 'bb-dbar-num bb-num' }, item.output),
                  item.outPct > 0 && h('span', { className: 'bb-dbar-out', style: { width: Math.round(item.outPct * 0.78) + '%' } })),
                h('span', { className: 'bb-diverge-axis', 'aria-hidden': true }),
                h('div', { className: 'bb-diverge-right', title: item.riskTip },
                  item.riskPct > 0 && h('span', { className: 'bb-dbar-risk', 'data-danger': item.danger ? 'true' : undefined, style: { width: Math.round(item.riskPct * 0.78) + '%' } }),
                  h('span', {
                    className: 'bb-dbar-num bb-num',
                    style: { color: item.danger ? 'var(--bb-red)' : item.risk > 0 ? 'var(--bb-orange)' : undefined },
                  }, item.risk))))),

            // Matrix Table
            activeMode === 'accounts'
              ? (filteredAccounts.length > 0
                ? h('div', { className: 'bb-table-wrap' },
                  h('table', { className: 'bb-table' },
                    h('thead', null, h('tr', null,
                      h('th', null, '接待企微号'),
                      h('th', null, '负责 / 代管'),
                      h('th', null, '在池 / 新 / 删'),
                      h('th', null, '首联 / 有效'),
                      h('th', null, 'P0 / P1 / S·A'),
                      h('th', null, '本周传图'),
                      canViewRedline && h('th', null, '红线'))),
                    h('tbody', null, ...filteredAccounts.map(row => {
                      const hm = healthMeta(row.health);
                      const rKey = (row.corpId || 'unlinked') + ':' + (row.userId || row.displayName);
                      const isPicked = Boolean(row.personId && selectedPersonId === row.personId);
                      return h('tr', {
                        key: rKey,
                        className: row.personId ? ('bb-row-clickable' + (isPicked ? ' is-selected' : '')) : undefined,
                        title: row.personId ? '点击联动筛选右侧该成员的预警与 S/A 重点客户' : undefined,
                        onClick: () => { if (row.personId) setSelectedPersonId(cur => cur === row.personId ? '' : row.personId); },
                      },
                        h('td', null,
                          h('div', { style: { display: 'grid', gap: '2px' } },
                            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 500 } },
                              h('span', { className: 'bb-dot', 'data-tone': hm.tone, title: '账号健康：' + hm.label }),
                              row.displayName || '未关联企微号'),
                            h('span', { className: 'bb-meta-line' }, hm.label))),
                        h('td', null,
                          row.personName ? h('span', null, row.personName) : h('span', { className: 'bb-meta-line' }, '待认领'),
                          row.deputyName && h('span', { className: 'bb-pill', 'data-tone': 'orange', style: { marginLeft: '6px' } }, row.deputyName + ' 代管')),
                        h('td', { className: 'bb-num' }, (row.customers ?? 0) + ' / +' + (row.newCustomers ?? 0) + (row.deletedByCustomer ? ' / -' + row.deletedByCustomer : '')),
                        h('td', null, renderCommCell(row.firstContacted, row.effectiveComm)),
                        h('td', { className: 'bb-num' },
                          h('span', { style: { color: row.p0Urgent > 0 ? 'var(--bb-red)' : undefined, fontWeight: row.p0Urgent > 0 ? 600 : 400 } }, row.p0Urgent ?? 0),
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
                        h('th', null, '在池 / 新 / 删'),
                        h('th', null, '首联 / 有效'),
                        h('th', null, 'P0 / P1 / S·A'),
                        h('th', null, '本周传图'),
                        canViewRedline && h('th', null, '红线'),
                        h('th', null, '日报'))),
                      h('tbody', null, ...filteredSales.map(row => {
                        const hm = healthMeta(row.health);
                        const daily = dailyByPerson.get(row.personId) || '—';
                        const isPicked = selectedPersonId === row.personId;
                        return h('tr', {
                          key: row.personId,
                          className: 'bb-row-clickable' + (isPicked ? ' is-selected' : ''),
                          title: '点击联动筛选右侧该成员的预警与 S/A 重点客户',
                          onClick: () => setSelectedPersonId(cur => cur === row.personId ? '' : row.personId),
                        },
                          h('td', null,
                            h('div', { style: { display: 'grid', gap: '2px' } },
                              h('span', { className: 'bb-person-cell' },
                                h('span', { className: 'bb-avatar' }, [...(row.personName || '销')][0]),
                                row.personName,
                                row.health && h('span', { className: 'bb-dot', 'data-tone': hm.tone, title: '企微健康：' + hm.label })),
                              (row.accounts || []).length > 0 && h('span', { className: 'bb-meta-line' },
                                row.accounts.map(a => a.displayName).join(' · ')))),
                          h('td', { className: 'bb-num' }, (row.customers ?? 0) + ' / +' + (row.newCustomers ?? 0) + (row.deletedByCustomer ? ' / -' + row.deletedByCustomer : '')),
                          h('td', null, renderCommCell(row.firstContacted, row.effectiveComm)),
                          h('td', { className: 'bb-num' },
                            h('span', { style: { color: row.p0Urgent > 0 ? 'var(--bb-red)' : undefined, fontWeight: row.p0Urgent > 0 ? 600 : 400 } }, row.p0Urgent ?? 0),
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
                          h('span', { className: 'bb-avatar' }, [...(row.name || '销')][0]),
                          row.name)),
                        h('td', null, renderUploadProgress(row.screenshotUpload?.weekDone, row.screenshotUpload?.suggested)),
                        h('td', { className: 'bb-num' }, row.businessActivity
                          ? '跟进 ' + (row.businessActivity.followed ?? 0) + ' · 电话 ' + (row.businessActivity.phoneCalls ?? 0) + ' · 新客 ' + (row.businessActivity.newCustomers ?? 0) : '—'),
                        h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(row.daily) }, row.daily || '—')))))))
                  : h('div', { className: 'bb-empty-muted' }, '暂无销售团队数据'))),

          // Right 38% Rail: Balanced Tab Switcher [待决雷达 | S/A 重点]
          h('section', { className: 'bb-pane', 'aria-label': '需要你关注' },
            h('div', { className: 'bb-pane-head' },
              h('div', { className: 'bb-rail-tabs', role: 'tablist', 'aria-label': '切换雷达或重点客户' },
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
                  h('span', { className: 'bb-rail-badge bb-num', 'data-tone': overdueFocus > 0 ? 'red' : undefined }, focusRows.length))),
              railTab === 'radar' && alertFilter !== 'handled' && shownAlerts.length > 1 && shownAlerts.length <= 200 && shownAlerts.every(row=>row.id) && h('button', {
                type: 'button', className: 'bb-btn-link', disabled: radarBusy, onClick: markShownHandled,
              }, '全标已处理')),

            railTab === 'radar' && (radarBusy || radarNote) && h('p',{
              role:radarNote?.error ? 'alert' : 'status',className:'bb-meta-line',
              style:radarNote?.error ? {color:'var(--red)'} : undefined
            },radarBusy ? '正在提交处理结果…' : radarNote.text),
            selectedPersonId && h('div', { className: 'bb-person-scope-bar' },
              h('span', null, '已按成员联动：', h('strong', null, selectedPersonName)),
              h('button', { type: 'button', className: 'bb-btn-link', onClick: () => setSelectedPersonId('') }, '查看全团队 ×')),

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
                          row.at && h('span', { className: 'bb-list-sub bb-num' }, formatTime(row.at, timezone))),
                        !done && row.drilldown && h('button', {
                          type: 'button', className: 'bb-btn-link',
                          onClick: () => onNavigate?.(row.drilldown),
                        }, alertAction(row.category), h(Icon, { name: 'arrowUpRight', size: 12 })),
                        done && row.id && h('button', {
                          type: 'button', className: 'bb-btn-link', disabled: radarBusy,
                          onClick: () => toggleAlertHandled(row, idx),
                        }, '恢复'));
                    }))
                  : h('div', { className: 'bb-empty-ok' },
                    h(Icon, { name: 'check', size: 14 }),
                    h('span', null, alertFilter === 'handled' ? '暂无已处理项' : '当前没有需要你操心的风险项')))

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
                  : h('div', { className: 'bb-empty-muted' }, '当前暂无 ' + (focusGrade === 'all' ? 'S/A' : focusGrade + ' 级') + ' 重点客户')))),

        drawerCustomer && h(ReadOnlyCustomerDrawer, {
          target: drawerCustomer,
          onClose: () => setDrawerCustomer(null),
          onNavigate,
        }));
    }
