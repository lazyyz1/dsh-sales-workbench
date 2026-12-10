    const qualityCopy = {
      perfunctory_reply: '回复偏敷衍',
      over_promise: '疑似承诺过头',
      missing_discovery: '关键问题未问全',
      contact_limit_breach: '触达了拒联客户',
    };

    const dailyTone = text => {
      if (!text || text === '今天没业务') return '';
      if (text === '已上传') return 'green';
      if (text.includes('待确认')) return 'orange';
      if (text.includes('改动') || text.includes('待上传')) return 'blue';
      return 'orange';
    };

    function classifyFocusDate(nextAt, todayStr) {
      if (!nextAt) return { text: '待安排', tone: '' };
      const day = String(nextAt).slice(0, 10);
      if (day < todayStr) return { text: '已逾期 · ' + day.slice(5), tone: 'red' };
      if (day === todayStr) return { text: '今日待跟', tone: 'orange' };
      return { text: day.slice(5), tone: 'blue' };
    }

    function RingGaugeCard({ pct, tone = 'green', title, sub }) {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      const r = 21;
      const c = 2 * Math.PI * r;
      const offset = c * (1 - clamped / 100);
      return h('div', { className: 'bb-ring-card' },
        h('div', { className: 'bb-ring-wrap' },
          h('svg', { width: 54, height: 54, viewBox: '0 0 54 54', 'aria-hidden': true },
            h('circle', { cx: 27, cy: 27, r, fill: 'none', stroke: 'var(--bb-line-strong)', strokeWidth: 4.5 }),
            h('circle', {
              cx: 27, cy: 27, r, fill: 'none', strokeWidth: 4.5, strokeLinecap: 'round',
              className: 'bb-ring-arc', 'data-tone': tone,
              strokeDasharray: c.toFixed(1), strokeDashoffset: offset.toFixed(1),
              transform: 'rotate(-90 27 27)',
            })),
          h('span', { className: 'bb-ring-val' }, clamped + '%')),
        h('div', { className: 'bb-ring-meta' },
          h('strong', null, title),
          sub && h('small', { className: 'bb-num' }, sub)));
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

    function ReadOnlyCustomerDrawer({ target, onClose, onNavigate }) {
      const [detail, setDetail] = useState(null);
      const [evidence, setEvidence] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [imgPreview, setImgPreview] = useState(null);
      const [audioMap, setAudioMap] = useState({});
      const blobs = useRef([]);

      useEffect(() => {
        const controller = new AbortController();
        setLoading(true); setError(''); setDetail(null); setEvidence(null); setImgPreview(null); setAudioMap({});
        const cid = encodeURIComponent(target.id);
        Promise.all([
          bbMobileJson('/customers/' + cid, controller.signal),
          bbMobileJson('/customers/' + cid + '/evidence?limit=30', controller.signal).catch(() => null),
        ]).then(([d, ev]) => {
          if (controller.signal.aborted) return;
          setDetail(d); setEvidence(ev); setLoading(false);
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
      const stageMap = { new: '新客户', contacting: '跟进中', proposal: '方案沟通', appointed: '已预约', sleeping: '休眠', lost: '已结束', won: '已成交' };
      const messages = evidence?.messages || [];
      const recordings = evidence?.recordings || [];
      return h('div', { className: 'bb-drawer-backdrop', onClick: e => { if (e.target === e.currentTarget) onClose(); } },
        h('aside', { className: 'bb-drawer', role: 'dialog', 'aria-label': '只读客户档案抽屉' },
          h('div', { className: 'bb-drawer-head' },
            h('div', { style: { display: 'grid', gap: '4px' } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                target.grade && h('span', { className: 'bb-pill', 'data-grade': target.grade }, target.grade + ' 级'),
                h('h3', null, cust?.name || target.name),
                h('span', { className: 'bb-pill', 'data-tone': 'orange' }, '老板只读穿透')),
              h('span', { className: 'bb-meta-line' }, [cust?.wecomAccountName, cust?.ownerName && '负责：' + cust.ownerName, cust?.stage && (stageMap[cust.stage] || cust.stage)].filter(Boolean).join(' · '))),
            h('div', { style: { display: 'flex', gap: '6px', flex: 'none' } },
              target.drilldown && h('button', { type: 'button', className: 'bb-btn', onClick: () => onNavigate?.(target.drilldown) }, '工作台打开', h(Icon, { name: 'arrowUpRight', size: 13 })),
              h('button', { type: 'button', className: 'bb-btn', onClick: onClose, 'aria-label': '关闭抽屉' }, h(Icon, { name: 'x', size: 14 })))),
          loading && h('div', { className: 'bb-meta-line' }, '正在通过只读通道读取一客一档与聊天证据…'),
          error && h('div', { className: 'bb-drawer-section' },
            h('span', { className: 'bb-meta-line' }, error),
            target.drilldown && h('button', { type: 'button', className: 'bb-btn', onClick: () => onNavigate?.(target.drilldown) }, '直接跳往工作台查看', h(Icon, { name: 'arrowUpRight', size: 13 }))),
          cust && h(Fragment, null,
            h('div', { className: 'bb-drawer-section' },
              h('h4', null, '推进状态与三层标签'),
              h('div', { style: { fontSize: '13px' } }, '下一步：' + (cust.nextStep?.trim() || '未安排') + (cust.nextFollowAt ? '（' + cust.nextFollowAt + '）' : '')),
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
      const [memberQuery, setMemberQuery] = useState('');
      const [onlyIssues, setOnlyIssues] = useState(false);
      const [handledOverrides, setHandledOverrides] = useState({});
      const [radarBusy, setRadarBusy] = useState(false);
      const [teamViewMode, setTeamViewMode] = useState('members');
      const [wecomAccounts, setWecomAccounts] = useState([]);
      const [drawerCustomer, setDrawerCustomer] = useState(null);

      useEffect(() => {
        const controller = new AbortController();
        bbMobileJson('/wecom-accounts', controller.signal).then(data => {
          if (!controller.signal.aborted && Array.isArray(data?.accounts)) setWecomAccounts(data.accounts);
        }).catch(() => {});
        return () => controller.abort();
      }, []);

      const metricsById = useMemo(
        () => new Map((dept.metrics || []).map(row => [row.metricId, row])),
        [dept.metrics],
      );
      const getVal = id => metricsById.get(id)?.value ?? null;
      const getMetric = id => metricsById.get(id);

      const funnelStages = [
        { id: 'sales.funnel.wechatAdded', label: '新加好友' },
        { id: 'sales.funnel.communicationConfirmed', label: '有效沟通' },
        { id: 'sales.funnel.appointmentConfirmed', label: '预约时间' },
        { id: 'sales.funnel.diagnosisConfirmed', label: '完成诊断' },
        { id: 'sales.funnel.sales', label: '确认成交' },
        { id: 'sales.funnel.payments', label: '确认付款' },
      ].map((stage, idx) => {
        const m = getMetric(stage.id);
        return { ...stage, idx, value: m?.value ?? 0, unit: m?.unit || '项', note: m?.note || '', tone: m?.tone || 'neutral' };
      });
      const funnelMax = Math.max(1, ...funnelStages.map(s => s.value || 0));

      const members = dept.members || [];
      const memberById = useMemo(() => new Map(members.map(m => [m.personId, m])), [members]);
      const hasAttendance = members.some(m => m.attendance && m.attendance !== 'unknown');

      const focusRows = dept.focus || [];
      const todayStr = period?.to || new Date().toISOString().slice(0, 10);
      const sCount = focusRows.filter(r => r.grade === 'S').length;
      const aCount = focusRows.filter(r => r.grade === 'A').length;
      const overdueFocus = focusRows.filter(r => r.nextAt && String(r.nextAt).slice(0, 10) < todayStr).length;

      const filteredFocus = focusRows.filter(r => focusGrade === 'all' || r.grade === focusGrade);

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
        } catch { /* 保持本地已勾选状态 */ }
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
      // 雷达分三类：客户（跟钱有关）→ 人 → 系统和数据
      const alertGroup = cat => ({ customer: 'customer', people: 'people', daily: 'people', quality: 'people', system: 'system' })[cat] || 'people';
      const alertOrder = { customer: 0, people: 1, system: 2 };
      const alertRank = row => (row.category === 'system' && row.severity === 'danger')
        ? -1 : (alertOrder[alertGroup(row.category)] ?? 9);
      const alerts = useMemo(
        () => rawAlerts.filter((row, idx) => !isAlertHandled(row, idx)),
        [rawAlerts, handledOverrides],
      );
      const handledAlerts = useMemo(
        () => rawAlerts.filter((row, idx) => isAlertHandled(row, idx)),
        [rawAlerts, handledOverrides],
      );
      const sortedAlerts = useMemo(
        () => [...alerts].sort((a, b) => alertRank(a) - alertRank(b)),
        [alerts],
      );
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

      const issuePersonIds = useMemo(() => new Set(alerts.map(a => a.personId).filter(Boolean)), [alerts]);
      const filteredMembers = members.filter(m => {
        if (memberQuery.trim() && !String(m.name || '').toLowerCase().includes(memberQuery.trim().toLowerCase())) return false;
        if (onlyIssues && !issuePersonIds.has(m.personId) && !(m.screenshotUpload?.suggested > 0)) return false;
        return true;
      });

      const newLeads = getMetric('sales.newLeads');
      const wechatAdded = getMetric('sales.funnel.wechatAdded');
      const commConfirmed = getMetric('sales.funnel.communicationConfirmed');
      const salesMetric = getMetric('sales.funnel.sales');
      const payMetric = getMetric('sales.funnel.payments');
      const uploadSuggestedMetric = getMetric('v2_upload_suggested');
      const uploadWeekDoneMetric = getMetric('v2_upload_week_done');
      const followedTotal = members.reduce((sum, m) => sum + (m.businessActivity?.followed || 0), 0);
      const phoneTotal = members.reduce((sum, m) => sum + (m.businessActivity?.phoneCalls || 0), 0);
      const customerAlertsCount = alerts.filter(a => a.category === 'customer').length;
      const systemDangerCount = alerts.filter(a => a.category === 'system' && a.severity === 'danger').length;
      const dataDelayed = dept.status === 'delayed';

      const deptStatus = statusMeta[dept.status] || statusMeta.delayed;

      const v2SignalDefs = [
        { id: 'v2_redline_open', label: '待处置红线', attentionTone: 'red' },
        { id: 'v2_risky_accounts', label: '风险企微账号', attentionTone: 'orange' },
        { id: 'v2_p0_urgent', label: '需要立即联系', attentionTone: 'red' },
        { id: 'v2_p1_overdue', label: '逾期跟进', attentionTone: 'orange' },
        { id: 'v2_upload_suggested', label: '建议上传截图', attentionTone: 'orange' },
        { id: 'v2_upload_week_done', label: '本周已上传', attentionTone: '' },
        { id: 'v2_deleted_by_customer', label: '客户单删', attentionTone: 'orange' },
        { id: 'v2_single_delete_rate', label: '客户单删率', attentionTone: 'orange' },
        { id: 'v2_new_customers', label: 'V2 新增客户', attentionTone: '' },
        { id: 'v2_sa_pipeline', label: '跟进中 S/A', attentionTone: '' },
      ];
      const v2Signals = v2SignalDefs.map(def => {
        const m = getMetric(def.id);
        if (!m) return null;
        const raw = typeof m.value === 'number' && Number.isFinite(m.value) ? m.value : null;
        const isRatio = m.unit === '比例';
        const text = raw === null ? '—'
          : isRatio ? (Math.round(raw * 1000) / 10) + '%'
            : (Number.isInteger(raw) ? String(raw) : String(Math.round(raw * 10) / 10)) + (m.unit || '');
        const tone = def.attentionTone && raw !== null && raw > 0
          ? def.attentionTone
          : m.tone === 'danger' ? 'red' : m.tone === 'warning' ? 'orange' : '';
        return { id: def.id, label: m.label || def.label, text, tone, title: m.definition || m.note || undefined };
      }).filter(Boolean);
      const hasV2Alert = v2Signals.some(s => s.tone === 'red' || s.tone === 'orange');

      const uploadDone = uploadWeekDoneMetric?.value ?? 0;
      const uploadSug = uploadSuggestedMetric?.value ?? 0;
      const uploadTotal = uploadDone + uploadSug;
      const ringCards = [];
      if (uploadWeekDoneMetric?.value != null || uploadSuggestedMetric?.value != null) {
        const pct = uploadTotal > 0 ? Math.round((uploadDone / uploadTotal) * 100) : 100;
        ringCards.push({
          key: 'upload',
          pct,
          tone: pct >= 70 ? 'green' : pct >= 40 ? 'orange' : 'red',
          title: '本周传图覆盖',
          sub: '已传 ' + uploadDone + ' / 建议 ' + uploadSug + ' 户',
        });
      }
      if (focusRows.length > 0) {
        const healthy = Math.max(0, focusRows.length - overdueFocus);
        const pct = Math.round((healthy / focusRows.length) * 100);
        ringCards.push({
          key: 'focus-health',
          pct,
          tone: overdueFocus === 0 ? 'green' : pct >= 60 ? 'orange' : 'red',
          title: 'S/A 推进健康度',
          sub: overdueFocus > 0 ? '逾期 ' + overdueFocus + ' / 共 ' + focusRows.length + ' 位' : '全部按计划推进',
        });
      }
      if ((wechatAdded?.value || 0) > 0) {
        const pct = Math.min(100, Math.round(((commConfirmed?.value || 0) / wechatAdded.value) * 100));
        ringCards.push({
          key: 'comm-rate',
          pct,
          tone: pct >= 55 ? 'blue' : 'orange',
          title: '建联有效沟通率',
          sub: '有效沟通 ' + (commConfirmed?.value ?? 0) + ' / 新好友 ' + wechatAdded.value,
        });
      }

      const kpiCards = [
        {
          key: 'deals',
          label: '成交与付款',
          icon: 'wallet',
          iconTone: 'green',
          value: salesMetric?.value ?? 0,
          unit: '单',
          sub: '确认付款 ' + (payMetric?.value ?? 0) + ' 笔',
          pillText: salesMetric?.tone === 'warning' ? '部分日期缺数据' : '已核实口径',
          pillTone: salesMetric?.tone === 'warning' ? 'orange' : 'green',
          title: salesMetric?.definition,
        },
        {
          key: 'intake',
          label: '新增与建联',
          icon: 'sales',
          iconTone: '',
          value: wechatAdded?.value ?? 0,
          unit: '位新好友',
          sub: '线索 ' + (newLeads?.value ?? 0) + ' 条 · 有效沟通 ' + (commConfirmed?.value ?? 0),
          pillText: newLeads?.note || '周期统计',
          pillTone: newLeads?.tone === 'warning' ? 'orange' : 'blue',
          title: wechatAdded?.definition,
        },
        {
          key: 'activity',
          label: '聊单跟进与卡点',
          icon: 'zap',
          iconTone: systemDangerCount > 0 ? 'red' : (customerAlertsCount > 0 || dataDelayed) ? 'orange' : 'green',
          value: dataDelayed && followedTotal === 0 ? '—' : followedTotal,
          unit: dataDelayed && followedTotal === 0 ? '' : '位跟进',
          sub: '电话 ' + phoneTotal + ' 通' + (uploadWeekDoneMetric?.value != null ? ' · 本周已传 ' + uploadWeekDoneMetric.value + ' 户' : ''),
          pillText: systemDangerCount > 0
            ? '账号风控告警 ' + systemDangerCount
            : customerAlertsCount > 0
              ? '待关注卡点 ' + customerAlertsCount + ' 项'
              : (uploadSuggestedMetric?.value || 0) > 0
                ? '建议上传 ' + uploadSuggestedMetric.value + ' 户'
                : dataDelayed
                  ? '数据待同步'
                  : '跟进正常',
          pillTone: systemDangerCount > 0 ? 'red' : (customerAlertsCount > 0 || (uploadSuggestedMetric?.value || 0) > 0 || dataDelayed) ? 'orange' : 'green',
          title: '合并企微外发聊单与人工跟进（含电话录音与聊天截图上传情况）',
        },
        {
          key: 'focus',
          label: 'S / A 重点储备',
          icon: 'target',
          iconTone: 'gold',
          value: focusRows.length,
          unit: '位',
          sub: 'S 级 ' + sCount + ' · A 级 ' + aCount,
          pillText: overdueFocus > 0 ? '逾期未跟 ' + overdueFocus + ' 位' : '按计划推进',
          pillTone: overdueFocus > 0 ? 'orange' : 'blue',
          title: getMetric('sales.focus')?.definition,
        },
      ];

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

      return h(Fragment, null,
        // Status strip & quick jump
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            h('span', { className: 'bb-pill', 'data-tone': deptStatus.tone },
              h('span', { className: 'bb-dot', 'data-tone': deptStatus.tone }), deptStatus.label),
            uploadSuggestedMetric?.value != null && h('span', { className: 'bb-meta-line bb-num' },
              '建议上传截图 ' + uploadSuggestedMetric.value + ' 户 · 本周已上传 ' + (uploadWeekDoneMetric?.value ?? 0) + ' 户')),
          dept.workbenchLink && h('button', {
            type: 'button',
            className: 'bb-btn',
            onClick: () => onNavigate?.(dept.workbenchLink),
          }, '进入销售工作台', h(Icon, { name: 'arrowUpRight', size: 14 }))),

        // Layer 1: 4 Hero KPI Command Cards
        h('section', { className: 'bb-kpi-grid', 'aria-label': '销售核心结果指标' },
          ...kpiCards.map(card => h('article', { key: card.key, className: 'bb-kpi', title: card.title },
            h('div', { className: 'bb-kpi-top' },
              h('span', { className: 'bb-kpi-label' }, card.label),
              h('span', { className: 'bb-icon-tile', 'data-tone': card.iconTone || undefined },
                h(Icon, { name: card.icon, size: 16 }))),
            h('div', { className: 'bb-kpi-value bb-num' },
              h('span', null, card.value),
              card.unit && h('span', { className: 'bb-kpi-unit' }, card.unit)),
            h('div', { className: 'bb-kpi-foot' },
              h('span', { className: 'bb-num' }, card.sub),
              h('span', { className: 'bb-pill', 'data-tone': card.pillTone }, card.pillText))))),

        // Bento SVG Ring Gauges Strip
        ringCards.length > 0 && h('section', { className: 'bb-rings-grid', 'aria-label': '关键执行健康环' },
          ...ringCards.map(item => h(RingGaugeCard, { key: item.key, pct: item.pct, tone: item.tone, title: item.title, sub: item.sub }))),

        // Incremental V2 Risk & Operations Strip (keeps all legacy KPI/funnel/radar/team views untouched)
        v2Signals.length > 0 && h('section', { className: 'bb-card', 'data-rim': hasV2Alert ? 'amber' : undefined, 'aria-label': '企微风控与 V2 运营信号' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-icon-tile', 'data-tone': hasV2Alert ? 'orange' : 'green' },
                h(Icon, { name: hasV2Alert ? 'alert' : 'check', size: 15 })),
              h('h2', null, '企微风控与待办信号')),
            h('span', { className: 'bb-meta-line' }, '增量补充口径 · 原看板数据保持不变')),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
            ...v2Signals.map(item => h('span', {
              key: item.id,
              className: 'bb-pill bb-num',
              'data-tone': item.tone || undefined,
              title: item.title,
            },
            item.tone && h('span', { className: 'bb-dot', 'data-tone': item.tone }),
            item.label + ' ' + item.text)))),

        // Layer 2: Asymmetric 62% Visual Funnel + 38% Alert Radar
        h('div', { className: 'bb-split-62' },
          h('section', { className: 'bb-card', 'aria-label': '销售转化漏斗' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile' }, h(Icon, { name: 'funnel', size: 15 })),
                h('h2', null, '六级转化漏斗')),
              h('span', { className: 'bb-meta-line' }, '按当时负责销售口径 · 含环节转化率')),
            h('div', { className: 'bb-funnel' },
              ...funnelStages.map((stage, i) => {
                const prev = i > 0 ? funnelStages[i - 1].value : null;
                const rate = prev && prev > 0 ? Math.round((stage.value / prev) * 100) : null;
                const pct = stage.value > 0 ? Math.max(6, Math.round((stage.value / funnelMax) * 100)) : 0;
                return h('div', { key: stage.id, className: 'bb-funnel-row', title: stage.note || undefined },
                  h('span', { className: 'bb-funnel-name' }, stage.label),
                  h('div', { className: 'bb-funnel-track' },
                    pct > 0 && h('div', { className: 'bb-funnel-bar', 'data-stage': String(i), style: { width: pct + '%' } }),
                    rate !== null && h('span', { className: 'bb-funnel-rate bb-num' }, '转化 ' + rate + '%')),
                  h('span', { className: 'bb-funnel-val bb-num' }, stage.value, h('small', null, stage.unit)));
              })),
            funnelStages.some(s => s.note) && h('div', { className: 'bb-meta-line' },
              '数据覆盖提示：' + [...new Set(funnelStages.map(s => s.note).filter(Boolean))].join(' · '))),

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
                title: '把当前列表里的提醒全部打勾标为已处理',
                onClick: markShownHandled,
              }, '全标已处理')),
            shownAlerts.length > 0
              ? h('ul', { className: 'bb-list' },
                ...shownAlerts.map((row, idx) => {
                  const done = isAlertHandled(row, idx);
                  return h('li', { key: alertKeyOf(row, idx), className: 'bb-list-row' + (done ? ' is-handled' : '') },
                    h('button', {
                      type: 'button',
                      role: 'checkbox',
                      'aria-checked': String(done),
                      'aria-label': done ? '恢复这条提醒' : '标记为已处理',
                      title: done ? '点一下恢复到待处理' : '打勾标记为已处理',
                      className: 'bb-check-btn',
                      disabled: radarBusy,
                      onClick: () => toggleAlertHandled(row, idx),
                    }, h(Icon, { name: 'check', size: 12 })),
                    h('span', { className: 'bb-dot', 'data-tone': done ? 'green' : alertDotTone(row) }),
                    h('div', { className: 'bb-list-main' },
                      h('span', { className: 'bb-list-title bb-alert-text', title: formatAlertText(row) }, formatAlertText(row)),
                      row.at && h('span', { className: 'bb-list-sub bb-num' }, formatTime(row.at, timezone))),
                    !done && row.drilldown && h('button', {
                      type: 'button',
                      className: 'bb-btn-link',
                      onClick: () => onNavigate?.(row.drilldown),
                    }, alertAction(row.category), h(Icon, { name: 'arrowUpRight', size: 13 })),
                    done && h('button', {
                      type: 'button',
                      className: 'bb-btn-link',
                      disabled: radarBusy,
                      onClick: () => toggleAlertHandled(row, idx),
                    }, '恢复'));
                }))
              : h('div', { className: 'bb-empty-ok' },
                h(Icon, { name: 'check', size: 16 }),
                h('span', null, alertFilter === 'handled' ? '暂无已处理项' : '今天没有要你操心的事')))),

        // Layer 3: Asymmetric 64% Sales Team Matrix + 36% S/A Focus Wall
        h('div', { className: 'bb-split-64' },
          h('section', { className: 'bb-card', 'aria-label': '销售团队战报与同步态' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile', 'data-tone': 'purple' }, h(Icon, { name: 'hr', size: 15 })),
                h('h2', null, '销售团队战报'),
                h('span', { className: 'bb-pill bb-num' }, teamViewMode === 'accounts' ? wecomAccounts.length + ' 个企微号' : members.length + ' 人'),
                wecomAccounts.length > 0 && h('div', { className: 'bb-chips', role: 'group', 'aria-label': '切换人员或企微号矩阵' },
                  h('button', { type: 'button', className: 'bb-chip', 'aria-pressed': teamViewMode === 'members', onClick: () => setTeamViewMode('members') }, '按人员'),
                  h('button', { type: 'button', className: 'bb-chip', 'aria-pressed': teamViewMode === 'accounts', onClick: () => setTeamViewMode('accounts') }, '按企微号'))),
              teamViewMode === 'members' && h('div', { className: 'bb-toolbar' },
                h('label', { className: 'bb-search' },
                  h(Icon, { name: 'search', size: 13 }),
                  h('input', {
                    type: 'search',
                    placeholder: '搜索姓名',
                    'aria-label': '搜索销售姓名',
                    value: memberQuery,
                    onChange: e => setMemberQuery(e.target.value),
                  })),
                h('button', {
                  type: 'button',
                  className: 'bb-chip',
                  'aria-pressed': onlyIssues,
                  onClick: () => setOnlyIssues(v => !v),
                }, '仅看有异常'))),
            teamViewMode === 'accounts'
              ? h('div', { className: 'bb-table-wrap' },
                h('table', { className: 'bb-table' },
                  h('thead', null, h('tr', null,
                    h('th', null, '企微工作号'),
                    h('th', null, '负责销售'),
                    h('th', null, '请假代管'),
                    h('th', null, '名下客户'),
                    h('th', null, '绑定状态'))),
                  h('tbody', null, ...wecomAccounts.map(acc => h('tr', { key: acc.corpId + ':' + acc.userId },
                    h('td', null, h('strong', null, acc.displayName || acc.name || acc.userId)),
                    h('td', null, acc.ownerName || '未认领'),
                    h('td', null, acc.deputy?.name ? h('span', { className: 'bb-pill', 'data-tone': 'orange' }, acc.deputy.name + ' 代管') : '—'),
                    h('td', { className: 'bb-num' }, (acc.customerCount ?? 0) + ' 户'),
                    h('td', null, h('span', { className: 'bb-pill', 'data-tone': acc.bindingStatus === 'verified' ? 'green' : 'orange' },
                      acc.bindingStatus === 'verified' ? '已验证' : acc.status || '待确认')))))))
              : filteredMembers.length > 0
              ? h('div', { className: 'bb-table-wrap' },
                h('table', { className: 'bb-table' },
                  h('thead', null, h('tr', null,
                    h('th', null, '销售'),
                    hasAttendance && h('th', null, '今日考勤'),
                    h('th', null, '截图上传情况'),
                    h('th', null, '跟进 / 电话 / 新客'),
                    h('th', null, '日报状态'))),
                  h('tbody', null, ...filteredMembers.map(row => {
                    const att = attendanceMeta[row.attendance] || attendanceMeta.unknown;
                    const up = row.screenshotUpload;
                    const act = row.businessActivity;
                    return h('tr', { key: row.personId },
                      h('td', null, h('span', { className: 'bb-person-cell' },
                        h('span', { className: 'bb-avatar', 'data-tone': String(avatarTone(row.name)) }, [...(row.name || '销')][0]),
                        row.name)),
                      hasAttendance && h('td', null, h('span', { className: 'bb-pill', 'data-tone': att.tone }, att.label)),
                      h('td', { className: 'bb-num' }, up
                        ? '建议上传 ' + (up.suggested ?? 0) + ' · 本周已传 ' + (up.weekDone ?? 0)
                        : '—'),
                      h('td', { className: 'bb-num' }, act
                        ? '跟进 ' + (act.followed ?? 0) + ' · 电话 ' + (act.phoneCalls ?? 0) + ' · 新客 ' + (act.newCustomers ?? 0)
                        : '—'),
                      h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(row.daily) }, row.daily || '—')));
                  }))))
              : h('div', { className: 'bb-empty-muted' }, memberQuery || onlyIssues ? '没有符合筛选条件的销售成员' : '暂无成员数据')),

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
            focusRows.length > 0 && (sCount > 0 || aCount > 0) && h('div', { className: 'bb-prop-bar', 'aria-label': 'S/A 客户占比分布' },
              sCount > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'gold', style: { flex: sCount } }, 'S 级 ' + Math.round((sCount / focusRows.length) * 100) + '%'),
              aCount > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'coral', style: { flex: aCount } }, 'A 级 ' + Math.round((aCount / focusRows.length) * 100) + '%')),
            filteredFocus.length > 0
              ? h('ul', { className: 'bb-list' },
                ...filteredFocus.map(row => {
                  const ownerName = memberById.get(row.personId)?.name || '';
                  const plan = classifyFocusDate(row.nextAt, todayStr);
                  return h('li', { key: row.id },
                    h('button', {
                      type: 'button',
                      className: 'bb-focus-btn',
                      onClick: () => setDrawerCustomer({ id: row.id, name: row.name, grade: row.grade, drilldown: row.drilldown }),
                    },
                      h('span', { className: 'bb-pill', 'data-grade': row.grade }, row.grade + ' 级'),
                      h('span', { className: 'bb-list-main' },
                        h('span', { className: 'bb-list-title' }, row.name),
                        ownerName && h('span', { className: 'bb-list-sub' }, '负责：' + ownerName)),
                      h('span', { className: 'bb-pill bb-num', 'data-tone': plan.tone }, plan.text),
                      h(Icon, { name: 'chevronRight', size: 14 })));
                }))
              : h('div', { className: 'bb-empty-muted' }, '当前暂无 ' + (focusGrade === 'all' ? 'S/A' : focusGrade + ' 级') + ' 重点客户'))),
        drawerCustomer && h(ReadOnlyCustomerDrawer, {
          target: drawerCustomer,
          onClose: () => setDrawerCustomer(null),
          onNavigate,
        }));
    }
