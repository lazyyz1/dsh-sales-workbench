    // Shared by the workbench and the real, per-customer task controls.
    const visActions = {
      call: ['回电', 'phone-call'], paper: ['发资料', 'file-description'],
      check: ['确认', 'calendar-check'], message: ['文字', 'message-circle'],
    };
    const visTitle = card => card?.name || card?.customerName || '未命名客户';
    function visName(card) {
      const title = visTitle(card);
      const parts = title.split(/\s+·\s+/u);
      return { title, name: parts[0], organization: card.organization || parts.slice(1).join(' · ') };
    }
    function visButton(label, onClick, className = '', icon, props = {}) {
      return h('button', { type: 'button', className, onClick, ...props }, icon && visIcon(icon), label);
    }
    const visTool = (name, label, onClick, className = '') => visButton(null, onClick, 'ico ' + className, name,
      { title: label, 'aria-label': label });
    const visPill = (label, tone = '') => h('span', { className: 'pill ' + tone }, label);
    function visGrade(card) {
      const grade = card.grade?.grade;
      return /^[SABC]$/.test(grade) ? visPill(grade + ' 级', ({ S: 'gold', A: 'red', B: 'blue' })[grade] || '') : visPill('待分级');
    }

    function CallTranscript({ id, recording, plan, onAdjust, onClose, onRefreshed }) {
      const host = useRef(null);
      const latest = useRef(null);
      latest.current = { plan, onAdjust, onClose, onRefreshed };
      useEffect(() => {
        for (const other of host.current.closest('.sales-visual')?.querySelectorAll('audio') || []) other.pause();
        const player = mountCallTranscript(host.current, {
          id, recording, request: v2Request, formatTime: crmStamp,
          mediaPath: pcRecordingUrl(id, recording.recordingId),
          close: () => latest.current.onClose(),
          refresh: () => {
            latest.current.plan.refresh();
            latest.current.onRefreshed?.();
          },
          plan: () => {
            const p = latest.current.plan;
            return { canEdit: p.canEdit, locked: p.locked, items: p.data?.items };
          },
          adjust: item => latest.current.onAdjust(item),
        });
        return player.dispose;
      }, [id, recording.recordingId]);
      return h('div', { ref: host, className: 'call-replay-host' });
    }

    function WorkbenchFact({ id, fact, data, enabled, onSaved, onReload, onFull }) {
      const { key, name, value, evidence } = fact;
      // Keep the exact version the sales rep started from. Background polling
      // must not silently replace a draft or allow a stale correction.
      const [meta] = useState(data?.profileEdit);
      const [content, setContent] = useState(value || '');
      const [channel, setChannel] = useState(meta?.channels.includes(meta.selected?.channel) ? meta.selected.channel : '');
      const [period, setPeriod] = useState(meta?.selected?.period || '');
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const scope = useRef(null);
      useEffect(() => {
        scope.current = new AbortController();
        return () => scope.current?.abort();
      }, [id]);
      const preference = key === 'preference';
      const editable = enabled && meta?.editable.includes(key);
      const changed = meta && data?.profileEdit?.version !== meta.version;
      const ready = preference ? channel || period : content.trim();
      async function save(restore) {
        if (!editable || busy || changed) return;
        if (restore && !await askConfirm('移除这项人工修改，并重新按当前可用资料展示？', '恢复自动值')) return;
        const signal = scope.current.signal;
        if (signal.aborted) return;
        setBusy(true); setError('');
        try {
          const result = await v2Request('/customers/' + encodeURIComponent(id) + '/followups/profile', {
            method: 'POST', signal, json: { field: key, version: meta.version,
              ...(restore ? { restore: true } : { value: preference ? { channel, period } : content.trim() }) },
          });
          if (!signal.aborted) onSaved(result);
        } catch (failure) {
          if (signal.aborted) return;
          if ([401,403,404,409].includes(failure.status)) onReload();
          setError(failure.status === 409 ? '档案已更新，请核对后再操作。' : failure.message);
        } finally { if (!signal.aborted) setBusy(false); }
      }
      const select = (label, list, selected, change) => h('label', null, label,
        h('select', { value: selected, onChange: e => change(e.target.value), disabled: busy },
          h('option', { value: '' }, '未指定'), ...list.map(item => h('option', { key: item, value: item }, item))));
      return h('form', { className: 'sales-plan-form', onSubmit: e => { e.preventDefault(); if (ready) void save(false); } },
        h('div', { className: 'v-fact-origin' }, h('b', null, value || '待确认'),
          h('small', null, evidence?.source || '暂无已核实资料'),
          evidence?.excerpt && h('blockquote', null, evidence.excerpt),
          evidence?.underlying && caption('原资料 · ' + evidence.underlying)),
        editable && (preference
          ? h(Fragment, null, select('沟通方式',meta.channels,channel,setChannel),
            select('方便时段',meta.periods,period,setPeriod), caption('只记录客户偏好，不改变联系权限或自动创建提醒。'))
          : h('label', null, '修改' + name, h('input', { type: 'text', required: true, maxLength: 60, value: content,
            placeholder: '填写' + name, disabled: busy, onChange: e => setContent(e.target.value) }))),
        (changed || error) && h('div', { role: 'alert', className: 'sales-plan-warn' },
          changed ? '有更新，当前值为「' + (data?.profile?.[key] || '待确认') + '」。输入已保留，请重新打开核对。' : error),
        h('div', { className: 'line wrap' },
          visButton('完整画像与标签', onFull, 'txt', null, { disabled: busy }),
          editable && h('div', { className: 'row wrap' },
            meta.manual.includes(key) && visButton('恢复自动值', () => void save(true), '', null, { disabled: busy || changed }),
            h('button', { type: 'submit', className: 'primary', disabled: busy || changed || !ready }, busy ? '保存中…' : '保存修改'))));
    }

    function VisualTop({ theme, onTheme, account, accounts, onAccount, onAccounts, onDeals, onReports, onMaster, masterName, receptionState,
      onCommand, onSettings, onRefresh, onAdmin, onQuality, switchView, viewMode, busy, onQueue, onList, onHome, temporary, activity, onShotJob }) {
      const [menu, setMenu] = useState('');
      const callScope = useRef(null);
      useEffect(()=>{
        const scope=new AbortController();
        callScope.current=scope;
        return ()=>scope.abort();
      },[]);
      const doThenClose = fn => () => { setMenu(''); fn(); };
      const current = accounts.find(a => a.corpId + ':' + a.userId === account);
      const reminders = accounts.filter(a => a.canEditRestriction && a.restriction?.reminder);
      const accountName = v => v.displayName || v.name || v.userId;
      const name = account ? (current ? accountName(current) : '当前工作号') : '全部工作号';
      const pick = value => doThenClose(() => onAccount(value));
      const choice = (label, fn, icon, disabled) => visButton(label, doThenClose(fn), 'opt', icon, { disabled });
      const title = menu === 'accounts' ? '按工作号筛选' : '工作台工具';
      return h('header', { className: 'top' },
        visTool('menu-2', '客户列表', onList, 'mob'),
        h('div', { className: 'brand row' }, h('i', { className: 'dot' }), temporary || '销售工作台'),
        h('i', { className: 'sep desk' }),
        h('div', { className: 'tabs' }, visButton('客户工作台', onHome, 'on', null, { 'aria-current': 'page' }),
          visButton('成交管理', onDeals)),
        h('div', { className: 'controls push' },
          h(ShotJobsTray, { onOpen: onShotJob }),
          visButton('待补录音',()=>callPendingList({request:v2Request,signal:callScope.current.signal,onSelect:slot=>{
            const signal=callScope.current.signal;
            void openPendingCall(slot,v2Request,signal,()=>onShotJob({customerId:slot.customerId,call:true}));
          }}),'plain desk','phone-incoming'),
          onAccounts && reminders.length > 0 && visButton('限加提醒 ' + reminders.length, onAccounts, 'plain', null,
            { title: reminders.map(a => accountName(a) + ' · ' + a.restriction.label).join('，') }),
          activity && h(DeskSync,{activity,onRefresh}),
          visButton(h(Fragment, null, h('span', { className: 'desk' }, '更多工具'), visIcon('info-circle')),
            () => setMenu('tools'), 'plain quiet', null, { 'aria-label': '工作台工具' }),
          h('span', { className: 'sep desk' }),
          receptionState && ['missing','conflict'].includes(receptionState) && visButton(
            receptionState === 'missing' ? '核验接待号' : '接待号待复核', onAccounts, 'plain', 'brand-wechat'),
          !receptionState && visButton(h(Fragment, null, h('span', { className: 'cut' }, name), visIcon('chevron-down')), () => setMenu('accounts'),
            'desk v-account', 'brand-wechat', { 'aria-label': '按接待企微号筛选', title: name }),
          visTool('calendar-event', '我的安排', onQueue, 'mob'),
          visTool(theme === 'dark' ? 'sun' : 'moon', '切换亮暗主题', onTheme),
          visTool('settings', '设置', onSettings),
          visTool('dots', '更多页面', () => setMenu('tools'), 'rin')),
        menu && h(Modal, { title, onClose: () => setMenu('') },
          h('div', { className: 'line' }, h('h2', null, title), h(CloseButton, { onClose: () => setMenu('') })),
          menu === 'accounts'
            ? h(Fragment, null, visButton('全部工作号', pick(''), 'opt', !account ? 'check' : 'brand-wechat'),
              ...accounts.map(a => {
                const id = a.corpId + ':' + a.userId;
                return visButton(accountName(a) + ' · ' + a.userId, pick(id), 'opt', account === id ? 'check' : 'brand-wechat', { key: id });
              }))
            : h(Fragment, null, choice('我的计划', onQueue, 'calendar-event'),
              onAccounts && receptionState !== 'exempt' && choice(receptionState ? '接待状态与交接' : '我的企微账号', onAccounts, 'brand-wechat'),
              choice('成交管理', onDeals, 'history'),
              onMaster && choice(masterName, onMaster, 'file-description'),
              onReports && choice('团队日报', onReports, 'calendar-event'),
              !receptionState && visButton('工作号 · ' + name, () => setMenu('accounts'), 'opt', 'brand-wechat'),
              choice('快捷命令', onCommand, 'search'), choice('刷新数据', onRefresh, 'refresh', busy),
              onQuality && choice('红线复核', onQuality, 'shield-check'),
              onAdmin && choice('老板看板', onAdmin, 'arrow-up-right'),
              switchView && choice(viewMode === 'sales' ? '返回管理员' : '销售视角', switchView, 'user', busy))));
    }

    function VisualRing({ today, size }) {
      const { totalPeople: n, donePeople: done } = today || {};
      const pct = n ? Math.min(100, Math.max(0, done * 100 / n)) : 0;
      const circle = { cx: 22, cy: 22, r: 18, fill: 'none', strokeWidth: 4 };
      return h('span', { className: 'dial', style: { '--sz': size + 'px' } },
        h('svg', { viewBox: '0 0 44 44', 'aria-hidden': true },
          h('circle', { ...circle, stroke: 'var(--track)' }),
          h('circle', { ...circle, stroke: n && done === n ? 'var(--green)' : 'var(--blue)', pathLength: 100,
            strokeLinecap: 'round', strokeDasharray: pct + ' 100', transform: 'rotate(-90 22 22)', opacity: pct ? 1 : 0 })),
        h('b', null, n ? Math.round(pct) + '%' : '—'));
    }

    // One line at any workload. Keep imminent appointments and the selected
    // customer in view, and route multi-task moments to a filtered queue.
    function visiblePlanSlots(slots, now, activeId) {
      const compare = (a, b) => a.time.localeCompare(b.time);
      const all = [...slots].sort(compare);
      const keep = new Set();
      if (all.length > 4) {
        const add = s => { if (s && keep.size < 4) keep.add(s); };
        add(all.find(s => s.first.customerId === activeId));
        add(all.filter(s => s.time < now).at(-1));
        all.filter(s => s.time >= now).forEach(add);
        [...all].reverse().forEach(add);
      }
      const chosen = keep.size ? [...keep] : all;
      return [...chosen, { time: now, now: true }].sort((a,b) => compare(a,b) || Number(!!b.now) - Number(!!a.now));
    }

    function VisualTimeline({ data, error, onPick, queue, activeId, slim, setSlim, refresh }) {
      const { today, counts, due, serverNow } = data || {};
      const time = serverNow ? clock(serverNow) : '--:--';
      const slots = today?.slots || [];
      const at = visiblePlanSlots(slots, time, activeId);
      const active = counts?.active ?? '—';
      const open = filter => () => queue({ bucket: filter });
      const indicator = (size, mode) => visButton(h(Fragment, null, h(VisualRing, { today, size }),
        mode === 'pc' ? h('div', { className: 'dialLegend' },
          h('span', null, '今日跟进 · 客户'), h('strong', null, today?.donePeople ?? '—',
            h('em', null, ' / ' + (today?.totalPeople ?? '—') + ' 人')))
          : h('b', null, (today?.donePeople ?? '—') + ' / ' + (today?.totalPeople ?? '—') + ' 人')),
        open('active'), mode === 'pc' ? 'dprogress' : 'plain', null, { title: '按客户去重，所有当日任务完成才计一人。打开我的跟进计划' });
      const late = visButton(h(Fragment, null, '逾期 ', h('b', null, counts?.late ?? '—')), open('late'), 'plain red', 'clock-exclamation');
      const list = visButton('待办 ' + active + ' 件', open('active'), 'dayBtn', 'calendar-event',
        { title: '含往日逾期。共 ' + (counts?.people ?? '—') + ' 人，打开完整日程' });
      const tick = slot => {
        if (slot.now) return h('span', { key: 'clock', className: 'now' }, h('i'), h('b', null, '现在'), time);
        const { first: task, count } = slot;
        const action = visActions[task.kind] || visActions.check;
        const mode = task.bucket === 'late' ? 'past' : count > 1 ? 'conflict' : task.customerId === activeId ? 'next' : '';
        const text = count > 1 ? '同刻 ' + count + ' 件' : visName(task).name + ' · ' + action[0];
        return h('button', { key: slot.time, type: 'button', className: 'tick ' + mode, disabled: !!error,
          title: count > 1 ? '查看 ' + slot.time + ' 的 ' + count + ' 件任务' : task.customerName + ' · ' + task.title,
          onClick: count > 1 ? () => queue({ bucket: 'active', time: slot.time }) : () => onPick(task) },
          h('span', { className: 'nHead' }, slot.time), h('span', { className: 'tickIcon' }, visIcon(action[1])),
          h('span', { className: 'nTail' }, text));
      };
      return h(Fragment, null,
        slim ? h('div', { className: 'v-resume line' }, list, visButton('展开今日跟进', () => setSlim(false), 'txt', 'chevron-down'))
          : h(Fragment, null,
            h('div', { className: 'progressHead', 'aria-label': '我的计划' },
              indicator(47, 'pc'),
              h('div', { className: 'trackWrap' }, h('div', { className: 'trackTime' },
                ...(slots.length ? at.map(tick) : [h('span', { key: 'empty', className: 'v-no-time' },
                  error ? '日程未更新' : !data ? '正在核对日程…' : '今天暂无定时任务')]))),
              h('div', { className: 'headTools' }, h('div', { className: 'smallStack' },
                late, visButton(h(Fragment, null, '未定时 ', h('b', null, counts?.free ?? '—')), open('free'), 'plain quiet', 'clock')),
                h('div', { className: 'v-agenda-open' }, list,
                  (counts?.review > 0 || counts?.retry > 0) && visButton(counts.review > 0 ? '待确认 ' + counts.review : '待重排 ' + counts.retry,
                    open(counts.review > 0 ? 'review' : 'retry'), 'txt sm')),
                visTool('chevron-up', '收起今日跟进', () => setSlim(true)))),
            h('div', { className: 'mstrip' }, indicator(32, 'mobile'), late, list)),
        error ? h('div', { role: 'status', className: 'sales-plan-alert' }, error.message,
          serverNow && '最近更新 ' + time, quietButton('重试', { onClick: refresh }))
          : due?.first && h('div', { className: 'sales-plan-alert', role: 'status' },
            visIcon('clock'), '提醒已到 · ' + due.count + ' 件',
            h('strong', null, due.first.customerName + ' · ' + due.first.title),
            quietButton('查看任务', { onClick: () => onPick(due.first) })));
    }

    const visGroups = { all: '全部', late: '逾期', today: '今天', wait: '等待', done: '完成', stop: '勿扰' };
    const visUploadTabs = [['all', '全部'], ['uploaded', '已上传'], ['unuploaded', '未上传']];

    function VisualSchedule({ activeId, visible, account, revision, onPick, onSummary, onActivity, request }) {
      const [queue, setQueue] = useState(null);
      const [slim, setSlim] = useState(false);
      const params = new URLSearchParams({ bucket: 'active', limit: '1' });
      if (account) params.set('wecomAccount', account);
      if (visible) params.set('visible', visible);
      const { data, error, refresh, reading, receivedAt } = usePlanRead('/customers/followups?' + params, revision);
      useEffect(() => { onActivity?.({reading,error,receivedAt}); },[reading,error,receivedAt,onActivity]);
      useEffect(() => { onSummary(data); }, [data, onSummary]);
      useEffect(() => {
        if (request) setQueue(request);
      }, [request]);
      if (error?.status === 404 || error?.status === 405) return caption('当前版本暂不支持任务日程');
      return h(Fragment, null,
        h(VisualTimeline, { data, error, refresh, queue: setQueue, onPick, activeId, slim, setSlim }),
        queue && h(PlanQueue, {
          key: [queue.bucket, queue.time, account].join('/'), initial: { ...queue, wecomAccount: account },
          revision, onClose: () => setQueue(null), onPick: item => { setQueue(null); onPick(item); },
        }));
    }

    function materialFocusEntry(focus, onOpen) {
      if (!focus) return null;
      const { total, recognizing } = focus.counts;
      if (!total && !recognizing) return null;
      const close = () => focus.setExpanded(false);
      const progress = recognizing > 0 && h('small', null, '识别中 ' + recognizing);
      if (!total) return h('div', { className:'v-material-focus', role:'status' }, '今日材料', progress);
      return h(Fragment, null,
        visButton(h(Fragment, null, '今日材料待核 ' + total, progress), () => focus.setExpanded(true),
          'v-material-focus plain', null, { 'aria-haspopup':'dialog' }),
        focus.expanded && h(Modal, { title:'今日材料待核', onClose:close },
          h('div', { className:'line' }, h('h2', null, '今日材料待核 ' + total), h(CloseButton, { onClose:close })),
          h('ul', { className:'v-shot-jobs v-material-items' }, ...focus.items.map(item => {
            const shot = item.kind === 'screenshot';
            const disabled = shot && item.sameBinding === false;
            return h('li', { key:JSON.stringify([item.kind,item.customerId,item.id]) },
              h('button', { type:'button', disabled, onClick:() => {
                if (disabled || !focus.current()) return;
                close();
                if (shot) shotJobs.want(item.id);
                onOpen(item.customerId, null, item.kind === 'speaker_review' ? { customerId:item.customerId, id:item.id } : null);
              } },
              h('b', { className:'cut' }, item.customerName),
              h('span', { className:item.highRisk ? 'orange' : '' }, item.reason),
              h('small', { className:'push' }, crmStamp(item.at)),
              disabled && h('small', null, '请切换到上传截图的企微号')));
          }))));
    }

    function overnightCardEntry(card, onOpen) {
      if (!card?.items?.length) return null;
      const items = card.items.slice(0,3);
      const stamp = value => crmStamp(value).slice(5);
      const toggle = () => { if (card.current()) card.setExpanded(!card.expanded); };
      async function copy(draft) {
        if (!card.current() || !reviewDraftCopyable(draft)) return;
        let message;
        try { await navigator.clipboard.writeText(draft.text); message = '已复制'; }
        catch { message = '请手动复制'; }
        if (card.current()) card.setFeedback({ draft, message });
      }
      return h('section', { className:'v-overnight', ref:card.root },
        visButton('昨日重点复盘 · ' + items.length + ' 位', toggle, 'v-overnight-toggle plain', null,
          { 'aria-expanded':card.expanded }),
        card.expanded && h('div', { className:'v-overnight-list' },
          h('p', { className:'fine' }, card.disclaimer),
          ...items.map(item => {
            const review = item.review;
            return h('article', { key:item.customerId },
              h('button', { type:'button', className:'v-overnight-customer plain',
                onClick:() => { if (card.current()) onOpen(item.customerId); } },
                h('b', { className:'cut' }, item.customerName),
                h('strong', null, item.grade === 'pending' ? '待评级' : item.grade),
                h('span', null, item.reason)),
              h('small', null, '入档 ' + stamp(item.uploadedAt)),
              item.actualOccurredAt && h('small', { className:item.historicalBackfill ? 'orange' : '' },
                item.historicalBackfill ? '历史补传 · 实际沟通 ' : '实际沟通 ', stamp(item.actualOccurredAt)),
              review && h(Fragment, null,
                review.materialAsOf && h('small', null, '复盘材料截至 ' + stamp(review.materialAsOf)),
                h('p', null, review.summary),
                h('p', null, h('b', null, '下一步关注 '), review.nextFocus),
                ...(review.drafts || []).slice(0,2).map((draft,i) =>
                  h('div', { className:'private-review-draft', key:draft.id || i },
                    h('p', null, draft.text),
                    reviewDraftCopyable(draft)
                      ? quietButton(card.feedback?.draft === draft ? card.feedback.message : '复制话术',
                          { onClick:() => copy(draft) })
                      : h('small', null, '报价待核，不可一键复制')))));
          })));
    }

    function VisualList({ page, items, selected, summaries, drafts, filters, search, loading, error,
      focusOwner, focusRevision, onAddCustomer,
      onSearch, onChange, onOpen, more, showFilters, showAgenda, agendaCount = null, legacy, onRetryGrouping, currentLabel, now,
      account = '', accounts = [], onAccount = null, onShotJob = null, onPendingCall = null, receptionState, onReception }) {
      const totals = !legacy && page?.planCounts;
      const uploadTotals = !legacy && page?.uploadCounts;
      const split = useV2UiFlag('disposition') && v2Token?.disposition === true && page?.dispositionCounts;
      // 截图后台识别的状态挂在客户行上：待核对优先于识别中。
      const shots = new Map();
      const jobs = useShotJobs();
      for (const job of jobs) if (shots.get(job.customerId) !== 'pending_confirmation') shots.set(job.customerId, job.status);
      const listRevision = JSON.stringify([account, focusRevision,
        jobs.map(job => [job.pendingBatchId, job.status, job.sameBinding])]);
      const focus = usePersonalList(focusOwner, listRevision, 'materialFocus', '/material-focus/mine');
      const overnight = usePersonalList(focusOwner, listRevision, 'overnightCard', '/overnight-card/mine');
      const group = filters.planBucket || 'all';
      const uploadState = filters.uploadState || 'all';
      const pickUpload = key => onChange({ planBucket: 'all', uploadState: key, bucket: 'ALL' });
      const toggleStop = () => onChange({ planBucket: group === 'stop' ? 'all' : 'stop', uploadState: 'all', bucket: 'ALL' });
      const scope = value => onChange({ scope: value, planBucket: 'all', uploadState: 'all', bucket: 'ALL' });
      const pressed = ok => ({ 'aria-pressed': ok, disabled: loading });
      const outside = selected && selected === currentLabel?.id && !items.some(c => c.id === selected);
      const accountName = v => v.displayName || v.name || v.userId;
      const showSource = filters.scope !== 'mine' || (accounts.length > 1 && !account);
      const footerTotal = group === 'stop' ? totals?.stop : (uploadTotals?.[uploadState] ?? totals?.[group]);
      return h('nav', { className: 'customers col', 'aria-label': '客户列表' },
        h('div', { className: 'leftTop', style: { border: 0 } },
          h('div', { className: 'seg' },
            visButton('我的客户', () => scope('mine'), filters.scope === 'mine' ? 'on' : '', null, pressed(filters.scope === 'mine')),
            visButton(legacy ? '可见客户' : '全部客户', () => scope('all'), filters.scope !== 'mine' ? 'on' : '', null, pressed(filters.scope !== 'mine'))),
          (onAddCustomer || accounts.length > 0 || (!focus && (onShotJob || onPendingCall)) ||
            (focus && receptionState && receptionState !== 'exempt' && onReception)) && h('div', { className: 'v-list-tools' },
            onAddCustomer && visButton('添加客资', onAddCustomer, 'v-add-customer', 'plus'),
            receptionState && receptionState !== 'exempt' && onReception && visButton(
              receptionState === 'missing' ? '核验接待号' : receptionState === 'conflict' ? '接待号待复核' :
              accounts.some(a => a.canEditRestriction && a.restriction?.reminder) ? '限加提醒' : '接待与交接',
              onReception, 'plain', 'brand-wechat'),
            accounts.length > 0 && onAccount && h('select', {
              'aria-label': '按接待企微号筛选',
              value: account,
              disabled: loading,
              onChange: e => onAccount(e.target.value),
            },
            h('option', { value: '' }, '全部工作号'),
            ...accounts.map(a => {
              const key = a.corpId + ':' + a.userId;
              return h('option', { key, value: key }, accountName(a));
            })),
            !focus && onShotJob && h(ShotJobsTray, { onOpen: onShotJob }),
            !focus && onPendingCall && visTool('phone-incoming', '待补录音', onPendingCall)),
          materialFocusEntry(focus, onOpen),
          overnightCardEntry(overnight, onOpen),
          h('div', { className: 'row' },
            h('label', { className: 'row grow search' }, visIcon('search'),
              h('input', { type: 'search', value: search, maxLength: 40, placeholder: '搜索客户、机构或微信号',
                'aria-label': '搜索客户', onChange: e => onSearch(e.target.value) }),
              h('kbd', { className: 'desk' }, 'Ctrl K')),
            visTool('adjustments-horizontal', '更多筛选', showFilters, 'filter'))),
        legacy ? h('div', { className:'line v-groups',role:'status' },
          h('small',null,'计划分组暂不可用'),
          visButton('重试分组',onRetryGrouping,'txt','refresh',{disabled:loading,title:'重新读取我的客户与分组'}))
        : h('div', { className: 'tabs v-groups', 'aria-label': '客户分组' },
          ...visUploadTabs.map(([k, label]) => {
            const count = uploadTotals?.[k] ?? (k === 'all' ? totals?.all : undefined);
            const active = group !== 'stop' && uploadState === k;
            return visButton(label + ' ' + (count ?? '—'), () => pickUpload(k),
              active ? 'on' : '', null, { 'aria-pressed': active, disabled: loading || (k !== 'all' && !uploadTotals), key: k });
          })),
        split?.waived > 0 && Number.isSafeInteger(split.waived) && Number.isSafeInteger(split.pendingUnuploaded) &&
          split.pendingUnuploaded >= 0 && split.pendingUnuploaded + split.waived === uploadTotals?.unuploaded &&
          h('small', { className: 'v-upload-split' }, '未上传中：待处理 ' + split.pendingUnuploaded + ' · 本次无需上传 ' + split.waived),
        !legacy && filters.sort && h('label', { className: 'line v-customer-sort' }, '排序',
          h('select', { 'aria-label': '客户排序', value: filters.sort, disabled: loading,
            onChange: e => onChange({ sort: e.target.value }) },
            h('option', { value: 'newest' }, '最新添加优先'),
            h('option', { value: 'unuploaded' }, '未上传优先'),
            h('option', { value: 'grade' }, '按等级从高到低'),
            h('option', { value: 'oldest' }, '最早添加优先'))),
        h('div', { className: 'scroll v-people','aria-busy':loading },
          error && h('div', { className: 'empty', role: 'alert' }, error, visButton('重试', () => onChange({}))),
          !error && !items.length && (loading || !page ? h(ReadStatus,{text:'正在读取客户列表…'}) : h('div',{className:'empty'},'没有匹配的客户')),
          !error && outside && h('div', { className: 'fine v-outside cut', title: currentLabel.name }, '当前查看 · ' + currentLabel.name + '（列表外）'),
          ...items.map(card => h(CrmRow, { key: card.id, card, selected: selected === card.id, now: now || page.asOf,
            plan: summaries?.[card.id] || card.planSummary, draft: drafts.has(card.id), shot: shots.get(card.id), showSource, onOpen })),
          page?.nextCursor && visButton(loading ? '加载中…' : '加载更多', more, 'v-next txt', null, { disabled: loading })),
        h('div', { className: 'afoot line' }, h('span', {role:'status'}, loading ? '正在读取…' : !page ? '未更新' :
          footerTotal != null ? footerTotal + ' 位客户' : '已载入 ' + items.length + ' 位'),
          totals && visButton('勿扰 ' + totals.stop, toggleStop, group === 'stop' ? 'txt' : 'plain quiet', 'bell-off'),
          visButton('筛选', showFilters, 'plain quiet v-only-filter', 'adjustments-horizontal'),
          showAgenda && Number.isSafeInteger(agendaCount) && agendaCount > 0 && visButton('我的安排 ' + agendaCount,
            showAgenda, 'plain quiet', 'calendar-time', { title: '打开我的跟进安排与到期提醒队列' })),
        h(VisSplit, { side: 'left' }));
    }

    function VisSplit({ side }) {
      function resize(e) {
        const container = e.currentTarget.closest('.sales-visual');
        if (e.button !== 0 || !container) return;
        const handle = e.currentTarget;
        handle.setPointerCapture(e.pointerId);
        e.preventDefault();
        handle.onpointermove = event => {
          const r = container.getBoundingClientRect();
          const other = container.querySelector(side === 'left' ? 'aside.col' : 'nav.customers');
          const max = Math.min(side === 'left' ? 385 : 450, r.width - (other?.offsetWidth || 0) - 470);
          const px = side === 'left' ? event.clientX - r.left : r.right - event.clientX;
          container.style.setProperty('--' + side, Math.max(side === 'left' ? 248 : 292, Math.min(max, px)) + 'px');
        };
        handle.onlostpointercapture = () => { handle.onpointermove = null; };
      }
      return h('div', { className: 'sash', onPointerDown: resize, title: '拖动调整栏宽，双击还原',
        onDoubleClick: e => e.currentTarget.closest('.sales-visual')?.style.removeProperty('--' + side) });
    }

    const visStages = [['new', '初步接洽'], ['contacting', '确认需求'], ['proposal', '方案沟通'], ['appointed', '预约体验']];
    function VisualStages({ card, reached = [], onShow }) {
      if (card.contactRestricted || card.terminalType) return h('div', { className: 'paused' }, visIcon('bell-off'),
        card.contactRestricted ? '已限制主动联系' : crmStages[card.terminalType] || '暂不推进');
      const current = visStages.findIndex(([key]) => key === card.stage);
      return h('div', { className: 'journey', 'aria-label': '跟进阶段' },
        ...visStages.map(([key, label], i) => {
          const done = i < current && reached.includes(key);
          return h('button', { key, type: 'button', onClick: () => onShow(key), className: done ? 'past' : i === current ? 'here' : '',
            'aria-current': i === current ? 'step' : undefined, title: label + (done ? ' · 曾进入' : i === current ? ' · 当前' : ' · 暂无完成依据') },
            h('i', null, done ? visIcon('check') : i === current ? h('s') : null), h('span', null, label));
        }));
    }

    function VisualProfile({ data, card, onOpen }) {
      const values = { ...data?.profile };
      if (!Object.hasOwn(values, 'org')) values.org = visName(card).organization;
      const cells = [
        ['city', '所在城市', 'map-pin'], ['org', '所属机构', 'building'], ['need', '主要需求', 'list-check'],
        ['worry', '当前顾虑', 'alert-circle'], ['buyer', '决策关系', 'users'], ['preference', '联系偏好', 'phone'],
      ];
      const ready = cells.filter(([key]) => values[key]).length;
      return h('section', { className: 'card faceV', 'aria-label': '客户画像' },
        h('div', { className: 'line' }, h('h2', null, '客户画像'),
          h('span', { className: 'row', title: '有内容的字段数，不代表意向或人工确认率' },
            h('span', { className: 'micro6' }, ...cells.map(([key]) => h('i', { key, className: values[key] ? '' : 'blank' }))),
            h('small', null, data ? ready + '/6' : '—/6'))),
        h('div', { className: 'factGrid' }, ...cells.map(([key, name, icon]) =>
          h('button', { key, className: 'fact' + (!values[key] ? ' missing' : ''), type: 'button',
            onClick: () => onOpen({ key, name, value: values[key], evidence: data?.profileSources?.[key] }),
            title: values[key] || '查看档案或补充信息' },
            h('span', { className: 'row' }, visIcon(icon), name),
            h('b', { className: 'cut' }, values[key] || (data ? '待确认' : '—'))))));
    }

    function VisualMatrix({ data, onOpen }) {
      const types = { message: ['文字', 'message-circle'], call: ['通话', 'phone'], paper: ['资料', 'file-description'] };
      const days = data?.interactionDays || [];
      const grid = days.length === 7 ? h('div', { className: 'eGrid' }, h('span'),
        ...days.map(({ day }, i) => h('span', { key: day }, i === 6 ? '今' : Number(day.slice(-2)))),
        ...['customer', 'sales'].map((direction, i) => {
          const label = i ? '我方' : '客户';
          return h(Fragment, { key: direction }, h('b', null, label), ...days.map(row => {
            const event = row[direction];
            const type = types[event?.type];
            const name = row.day + ' ' + label + ' · ' + (type ? type[0] + ' ' + event.count + ' 条' : '无已核实材料');
            return visButton(type ? visIcon(type[1]) : '·', () => onOpen({ title: name, event }),
              'evt ' + (!type ? 'gapEvent' : i ? 'us' : 'them'), null, { key: row.day, title: name, 'aria-label': name });
          }));
        })) : h('div', { className: 'empty' }, data ? '互动明细暂不可用' : '正在同步…');
      return h('section', { className: 'card calV' },
        h('div', { className: 'line' }, h('h2', null, '近 7 天互动'),
          visTool('info-circle', '互动图说明', () => onOpen({ title: '互动图说明' }))),
        grid,
        h('div', { className: 'row keyV' }, visIcon('message-circle'), '文字', visIcon('phone'), '通话',
          visIcon('file-description'), '资料', h('span', { className: 'push' }, '· 未记录')));
    }

    // A paper requested ahead of a call stays independently actionable. A late
    // task, a selected queue row, or a hard restriction has higher priority.
    function visualTaskPair(items, focus, serverNow) {
      const live = items.filter(item => !['done', 'cancel'].includes(item.state));
      const lead = live.find(item => item.id === focus?.id) || live[0];
      const today = serverNow && crmToday(serverNow);
      const finished = items.filter(item => item.state === 'done' && item.completedAt &&
        today && crmToday(item.completedAt) === today && (!item.day || item.day === today));
      if (!lead) {
        const paper = finished.find(it => it.kind === 'paper');
        const call = paper && finished.find(it => it.kind === 'call' && it.customerId === paper.customerId);
        return paper && call ? [paper, call] : finished.slice(0, 2);
      }
      const pair = [lead, ...live.filter(item => item !== lead)].slice(0, 2);
      if (lead.kind === 'call' && ['open','retry'].includes(lead.state) && lead.bucket !== 'late' && lead.day) {
        const paper = [...live, ...finished].find(item => item.kind === 'paper' && item.customerId === lead.customerId &&
          (item.state === 'done' || (item.state === 'open' && !item.start)) && (item.day === lead.day || (!item.day && lead.day === today)));
        if (paper) return [paper, lead];
      }
      return pair;
    }
    function VisualTasks({ plan, onEvidence, onManage, onMaterial }) {
      const { data, items, error, refresh, canEdit, canCreate, note, locked, perform, edit, proposals = [], safeBatch, adoptGroup } = plan;
      const [picked, setPicked] = useState(null);
      const info = picked && data?.items.find(x => x.id === picked);
      const blocked = data?.restriction;
      const count = data?.items.filter(item => !['done', 'cancel'].includes(item.state)).length || 0;
      const shown = items.length;
      const extra = count - items.filter(it => it.state !== 'done').length;
      const hiddenReviews = proposals.filter(proposal => !items.some(it => it.id === proposal.id));
      const card = h('section', { className: 'card planCard', 'aria-label': '客户跟进计划' },
        h('div', { className: 'line' },
          h('div', { className: 'row' },
            visButton(h('h2', null, '跟进计划'), onManage, 'v-title', null, { title: '全部计划及历史' }),
            canCreate && visButton('新建', () => edit({ action: 'create' }), 'v-new-plan', 'plus',
              { disabled: locked, 'aria-label': '新建跟进计划', title: '直接手填或从一句话提取' })),
          visButton(h(Fragment, null,
            h('span', { className: 'checkSteps' }, ...items.map(item =>
              h('i', { key: item.id, className: item.state === 'done' ? 'checked' : '' }))),
            h('small', null, extra > 0 ? '共 ' + count + ' 项' : shown ?
              items.filter(it => it.state === 'done').length + ' / ' + shown : '查看')),
            onManage, 'v-title row', null, { 'aria-label': '全部跟进计划' })),
        error && h('div', { role: 'alert', className: 'fine' }, error.message, visButton('重试', refresh, 'txt')),
        (plan.busy || plan.reading && data) && h(ReadStatus,{text:plan.busy ? '正在保存计划…' : '正在更新计划…',compact:true}),
        data?.restriction && h('p', { className: 'fine' }, planRestrictions[blocked]),
        note && h('div', { role: 'status', className: note.bad ? 'orange fine' : 'fine' },
          note.id && data?.items.some(it => it.id === note.id && it.state === 'open')
            ? visButton(h('span',{ className:'cut' }, note.text), () => setPicked(note.id), 'txt v-saved-plan', 'circle-check', { title:note.text })
            : note.text),
        hiddenReviews.length > 0 && visButton(h('span',{className:'cut'}, hiddenReviews.length === 1
          ? '待确认 · ' + hiddenReviews[0].title : '待确认 ' + hiddenReviews.length + ' 条建议'),
          hiddenReviews.length === 1 ? () => setPicked(hiddenReviews[0].id) : onManage, 'txt v-review-link', 'sparkles'),
        canEdit && safeBatch && visButton('采纳 ' + proposals.length + ' 项', adoptGroup, 'primary', 'check', { disabled: locked }),
        canCreate && data?.guidance && h('div', { className:'v-plan-advice' },
          h('div', {className:'line'}, h('b',null,'AI 建议'),visButton('填入计划', () => edit({action:'create', suggestion:true,
            choices:[{...data.guidance,form:planInitial(data.guidance,false,crmToday(data.serverNow))}]}),'txt','sparkles',{disabled:locked})),
          h('p',null,data.guidance.title), h('small',null,'依据 · ' + data.guidance.quote)),
        !shown && !data?.guidance && !error && !blocked && h('div', { className: 'noticeOnly row' }, visIcon(canEdit ? 'calendar-plus' : 'info-circle'),
          !data ? h(ReadStatus,{text:'正在同步计划…',compact:true}) : canEdit ? '暂无待办，可手动添加或核对沟通材料。' : '暂无待办'),
        shown > 0 && h('div', { className: 'stepsV' }, ...items.map((item, i) => {
          const { state, kind, bucket, title } = item;
          const readOnly = item.readOnly || item.origin === 'legacy' || !canEdit;
          const done = state === 'done', late = bucket === 'late';
          const isFirst = !items.slice(0, i).some(it => it.state !== 'done');
          const tone = done ? 'complete' : late ? 'miss' : isFirst ? 'primaryJob' : '';
          const details = () => setPicked(item.id);
          const act = (label, fn, cls) => visButton(label, fn, cls, null, { disabled: locked });
          const proof = item.origin !== 'note' && item.quote && item.sourceId;
          const change = () => edit({ action: state === 'review' ? 'accept' : state === 'retry' ? 'retry' : 'edit', item });
          let actions;
          if (!done && !readOnly && !planDisabled(item, blocked)) {
            if (state === 'review' && item.timeLink) actions = h(Fragment, null,
              act('核对时间后采纳',change,'primary'),act('忽略',() => perform('ignore',item),'txt'));
            else if (state === 'review' && item.kind === 'check' && item.origin === 'evidence') actions = h(Fragment, null,
              act('核对并填写',change,'primary'),act('忽略',() => perform('ignore',item),'txt'));
            else if (state === 'review') actions = h(Fragment, null,
              act(item.change === 'reschedule' ? '确认改约' : item.change === 'cancel' ? '核对取消' : '采纳',
                () => perform('accept', item), 'primary'), act('调整', change, 'txt'), act('忽略', () => perform('ignore', item), 'txt'));
            else if (state === 'open') actions = kind === 'paper'
              ? h(Fragment, null, act('准备资料', () => onMaterial(item), 'primary'), act('标记已发', () => perform('result', item, 'sent'), 'txt'), act('编辑', change, 'txt'))
              : h(Fragment, null, act(kind === 'call' ? '记录结果' : kind === 'check' ? '标记完成' : '确认已发',
                () => kind === 'call' ? details() : perform('result', item, kind === 'check' ? 'checked' : 'sent'), isFirst ? 'primary' : ''),
                act('改期', change, 'txt'));
            else if (state === 'retry') actions = act('安排下一次', change, 'primary');
            else actions = act('核对暂停', details, 'txt');
          }
          const whenText = done ? '已完成' : state === 'retry' ? (planResults[item.result] || '通话未完成') + ' · 待重排' : state === 'hold' ? '已暂停' :
            (state === 'review' ? '待确认 · ' : '') + (!item.start && item.day === crmToday(data.serverNow)
              ? '今天 · 未定时' : planTime(item, data.serverNow)) + (late ? ' · 超时待核' : '');
          return h('section', { key: item.id, className: 'stepV ' + tone, 'data-plan-id': item.id },
            visButton(visIcon(done ? 'check' : (visActions[kind] || visActions.check)[1]), details, 'stepNode', null, { title: title + ' · 详情及更多操作' }),
            h('div', { className: 'grow' },
              h('div', { className: 'line' }, visButton(h('b', { className: 'cut' }, title), details, 'v-title v-truncate', null, { title }),
                visButton(proof ? '原话' : item.origin === 'note' ? '速记' : '详情', proof ? () => onEvidence(item) : details, 'txt sm', proof ? 'quote' : 'dots')),
              h('div', { className: 'row subLine' }, visIcon(done ? 'circle-check' : late ? 'clock-exclamation' : 'clock'), whenText),
              item.timeQuote && h('small', { className: 'v-source-note cut', title: item.timeQuote }, '相邻消息 · ' + item.timeQuote),
              state === 'review' && item.origin === 'note' && h('small', { className: 'v-source-note cut', title: item.quote }, item.quote),
              (item.conflictCount > 1 || item.overlapCount > 0) && h('small', { className: 'orange' }, '有时间冲突，请先核实'),
              actions && h('div', { className: 'row acts wrap' }, actions)));
        })),
        extra > hiddenReviews.length && visButton('另有 ' + (extra-hiddenReviews.length) + ' 项', onManage, 'txt'));
      return h(Fragment, null, card, info && h(Modal, { title: '计划详情', onClose: () => setPicked(null) },
        h('div', { className: 'line' }, h('h2', null, '计划详情'), h(CloseButton, { onClose: () => setPicked(null) })),
        h(PlanEntry, { item: info, initialRecording: info.kind === 'call', locked, data: { ...data, canEdit }, focused: false,
          onEdit: next => { setPicked(null); edit(next); },
          onAction: async (...args) => { await perform(...args); setPicked(null); } })));
    }
