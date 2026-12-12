    // The team uses the same authenticated m-api as H5. The queue is per actor,
    // never reconstructed from a (possibly filtered or read-only) page of customers.
    const planBuckets = {
      active: '我的待办', late: '超时待核', soon: '近 60 分钟', later: '今天稍后', free: '未定时',
      review: '建议待确认', retry: '待定下一步', future: '未来安排', hold: '已暂停', done: '今日完成', conflict: '时间冲突',
    };
    const planTypes = { call: '回电', paper: '发资料', message: '文字跟进', check: '内部核对' };
    const planTone = { late: 'red', soon: 'blue', review: 'purple', retry: 'orange', free: 'orange', done: 'green' };
    const planRestrictions = { stop: '客户已限制主动联系', wait: '等待客户主动联系', text: '仅文字沟通，不安排电话', closed: '该客户已结案或暂不跟进' };
    const planResults = { miss: '未接通', partial: '接通未谈完', talked: '已完成沟通', sent: '已发', checked: '已核对' };

    function planEndpoint(filters) {
      const query = new URLSearchParams({ bucket: filters.bucket, limit: '20' });
      for (const key of ['q', 'kind', 'cursor']) if (filters[key]) query.set(key, filters[key]);
      return '/customers/followups?' + query;
    }
    function planTime(item, serverNow) {
      const day = item.day && crmDateOk(item.day) ? crmDue(item.day, serverNow || Date.now()) : '日期待定';
      if (!item.day && !item.start) return '未定时';
      return day + (item.start ? ' ' + item.start + (item.end ? '–' + item.end : '') : ' · 未定时');
    }
    function planDisabled(item, restriction) {
      return !!(item?.holdCode && item.holdCode !== 'manual') ||
        !!(restriction && (restriction !== 'text' || item?.kind === 'call'));
    }

    // Only active views poll. Abort older reads *before* changing the filters
    // or writing, so late replies cannot restore an obsolete version.
    function usePlanRead(path, revision, suspend = false) {
      const [display, setDisplay] = useState({});
      const [tick, setTick] = useState(0);
      const refresh = () => setTick(n => n + 1);
      useEffect(() => {
        if (suspend) return;
        let dead = false, current, timer;
        const delay = data => {
          const until = Date.parse(data?.nextChangeAt) - Date.parse(data?.serverNow);
          return Number.isFinite(until) && until > 0 ? Math.min(30000, Math.max(1200, until + 250)) : 30000;
        };
        const schedule = ms => { clearTimeout(timer); timer = setTimeout(read, ms); };
        async function read() {
          if (dead || document.hidden || current) return;
          if (navigator.onLine === false) { offline(); return; }
          const req = current = new AbortController();
          try {
            const data = await v2Request(path, { signal: req.signal });
            if (dead || req.signal.aborted) return;
            if (!Array.isArray(data?.items)) throw new Error('计划数据格式不正确');
            setDisplay({ path, data });
            schedule(delay(data));
          } catch (error) {
            if (dead || req.signal.aborted) return;
            const denied = [401, 403, 404, 405].includes(error.status);
            setDisplay(old => ({ path, error, data: !denied && old.path === path ? old.data : null }));
            if (!denied && error.status !== 400) schedule(30000);
          } finally {
            if (req === current) current = null;
          }
        }
        function offline() {
          current?.abort(); current = null; clearTimeout(timer);
          setDisplay(old => ({ path, data: old.path === path ? old.data : null, error: new Error('已离线，计划待同步') }));
        }
        function wake() {
          if (!document.hidden) schedule(80);
        }
        void read();
        window.addEventListener('online', wake);
        window.addEventListener('offline', offline);
        window.addEventListener('focus', wake);
        document.addEventListener('visibilitychange', wake);
        return () => {
          dead = true; current?.abort(); clearTimeout(timer);
          window.removeEventListener('online', wake);
          window.removeEventListener('offline', offline);
          window.removeEventListener('focus', wake);
          document.removeEventListener('visibilitychange', wake);
        };
      }, [path, revision, tick, suspend]);
      return { ...(display.path === path ? display : {}), refresh };
    }

    function PlanQueue({ initial, onPick, onClose, revision }) {
      const [filters, setFilters] = useState({ bucket: initial });
      const [input, setInput] = useState('');
      const [back, setBack] = useState([]);
      const area = useRef(null);
      const path = planEndpoint(filters);
      const { data, error, refresh } = usePlanRead(path, revision);
      function change(next) {
        setBack([]);
        setFilters(old => ({ ...old, ...next, cursor: '' }));
      }
      useEffect(() => {
        const q = input.trim();
        if (q === (filters.q || '')) return;
        const wait = setTimeout(() => change({ q }), 300);
        return () => clearTimeout(wait);
      }, [input, filters.q]);
      useEffect(() => { if (area.current) area.current.scrollTop = 0; }, [path]);
      const counts = data?.counts;
      const pages = data?.nextCursor;
      return h(Modal, { title: '我的跟进计划', variant: 'followups', onClose },
        h('div', { className: 'sales-plan-dialog' },
          h('div', { className: 'sales-toolbar' },
            h('strong', null, '我的跟进计划'),
            h('div', { className: 'sales-actions' },
              data && h('small', null, '更新于 ' + clock(data.serverNow)),
              quietButton('刷新', { onClick: refresh }), h(CloseButton, { onClose }))),
          caption('按事项计算，含往日未完成。建议、暂停和未谈完单独列出。'),
          h('div', { className: 'sales-plan-filters' },
            ...Object.entries(planBuckets).map(([key, label]) => quietButton(label + (Number.isFinite(counts?.[key]) ? ' ' + counts[key] : ''), {
              key, 'aria-pressed': filters.bucket === key, onClick: () => change({ bucket: key }),
            }))),
          h('div', { className: 'sales-plan-search' },
            h('input', { type: 'search', 'aria-label': '搜索计划', placeholder: '搜索客户或计划', value: input, maxLength: 40,
              onChange: event => setInput(event.target.value) }),
            h('select', { value: filters.kind || '', 'aria-label': '动作类型', onChange: e => change({ kind: e.target.value }) },
              h('option', { value: '' }, '全部动作'), ...Object.entries(planTypes).map(([key, title]) => h('option', { key, value: key }, title)))),
          error && h('div', { role: 'alert', className: 'sales-plan-warn' }, error.message, ' ',
            quietButton('重新读取首页', { onClick: () => { change({}); refresh(); } })),
          !error && !data && caption('正在读取个人计划…'),
          h('div', { ref: area, className: 'sales-plan-rows' },
            data && !data.items.length && caption('当前条件下没有任务。'),
            ...(data?.items || []).map(item => h('button', { key: item.id, type: 'button', className: 'sales-plan-row',
              onClick: () => onPick(item), disabled: !!error },
              h('span', { className: 'sales-pill', 'data-tone': planTone[item.bucket] }, planBuckets[item.bucket] || item.bucket),
              h('span', null, h('b', null, item.customerName || '未命名客户'), ' · ', item.title,
                item.conflictCount > 1 && h('small', { className: 'sales-plan-warn' }, ' 同时段 ' + item.conflictCount + ' 件')),
              h('span', null, planTime(item, data.serverNow)), glyph('chevronDown', 12)))),
          h('div', { className: 'sales-toolbar' },
            quietButton('上一页', { disabled: !back.length, onClick: () => {
              setFilters({ ...filters, cursor: back[back.length - 1] }); setBack(back.slice(0, -1));
            } }),
            h('small', null, '第 ' + (back.length + 1) + ' 页'),
            quietButton('下一页', { disabled: !pages || !!error, onClick: () => {
              setBack([...back, filters.cursor || '']); setFilters({ ...filters, cursor: pages });
            } }))));
    }

    function PlanStrip({ onPick, revision, fallback, visible, onSummaries }) {
      const [filter, setFilter] = useState('');
      const [slim, setSlim] = useState(false);
      const ids = visible && visible.split(',').filter(id => /^[A-Za-z0-9_\.-]{1,128}$/.test(id)).slice(0, 50);
      const url = '/customers/followups?bucket=active&limit=1' + (ids?.length ? '&visible=' + encodeURIComponent(ids.join(',')) : '');
      const { data, error, refresh } = usePlanRead(url, revision);
      useEffect(() => { onSummaries?.(data?.summaryByCustomer || null); }, [data, onSummaries]);
      if (error?.status === 404 || error?.status === 405) return fallback;
      const totals = data?.counts;
      const due = !error && data?.due?.first;
      const actions = [
        ['active', '我的待办', 'note'], ['late', '超时待核', 'follow'], ['soon', '近 60 分钟', 'clock'],
        ['later', '今天稍后', 'clock'], ['free', '未定时', 'calendar'], ['review', '建议待确认', 'sparkle'],
      ];
      return h(Fragment, null,
        h('section', { className: 'sales-plan-summary' + (slim ? ' is-slim' : ''), 'aria-label': '我的计划' },
          ...(slim ? actions.slice(0, 1) : actions).map(([key, label, name]) => h('button', {
            key, type: 'button', disabled: !!error, 'data-tone': planTone[key] || (key === 'active' ? 'blue' : ''),
            onClick: () => setFilter(key), title: '本人全部工作号 · ' + label,
          }, glyph(name), h('span', null, label), h('strong', null,
            totals?.[key] ?? '—', key === 'active' && Number.isFinite(totals?.people)
              ? h('small', null, ' 件 / ' + totals.people + ' 人') : h('small', null, key === 'review' ? ' 条' : ' 件')))),
          !slim && h('div', { className: 'sales-plan-extra' }, ...['retry', totals?.conflict ? 'conflict' : 'done'].map(key =>
            h('button', { type: 'button', key, onClick: () => setFilter(key), disabled: !!error },
              glyph(key === 'done' ? 'check' : 'follow', 13), planBuckets[key], h('b', null, totals?.[key] ?? '—')))),
          h('div', { className: 'sales-plan-tools' },
            h('button', { type: 'button', title: error?.message || '刷新个人计划', onClick: refresh,
              className: error ? 'sales-plan-warn' : '' },
              error ? '同步中断 · 重试' : data ? '更新 ' + clock(data.serverNow) : '读取中…'),
            quietButton(slim ? '展开计划' : '收起', { onClick: () => setSlim(v => !v) }))),
        due && h('div', { className: 'sales-plan-alert', role: 'status' },
          glyph('clock', 15), '提醒已到 · ' + data.due.count + ' 件',
          h('strong', null, due.customerName + ' · ' + due.title),
          quietButton('查看任务', { onClick: () => onPick(due) })),
        filter && h(PlanQueue, { initial: filter, revision, onClose: () => setFilter(''), onPick: item => {
          setFilter(''); onPick(item);
        } }));
    }

    function planInitial(item, retry, today) {
      return {
        title: retry ? '核对后续安排 · ' + item.title.slice(0, 95) : item?.title || '',
        kind: retry ? 'check' : item?.kind || 'call',
        day: retry ? crmAddBusinessDays(today, 1) : item?.day || today,
        start: retry ? '' : item?.start || '',
        end: retry ? '' : item?.end || '',
        lead: String(!retry && item?.start ? item.leadMinutes ?? -1 : 10), reason: '',
      };
    }

    function planFields(form, today, item, retry) {
      const { day, start, end, lead, kind } = form;
      const title = form.title.trim(), reason = form.reason.trim();
      if (!title || [...title].length > 120) throw new Error('请填写 1 到 120 字的具体事项。');
      if (!crmDateOk(day) || day < today) throw new Error('请选择今天或之后的日期。');
      if (end && (!start || end <= start)) throw new Error('请先选择开始时间，最晚时间须晚于开始时间。');
      if (!retry && item?.origin === 'evidence' && (item.day !== day || (item.start || '') !== start ||
          (item.end || '') !== end) && !reason) throw new Error('调整原约定时请补充改约或时间更正依据。');
      return { title, kind, day, start: start || null, end: end || null,
        leadMinutes: start && Number(lead) >= 0 ? Number(lead) : null, ...(reason && { reason }) };
    }

    function PlanEditor({ draft, onClose, onSave, busy, stale, today, restriction, error }) {
      const { item, action } = draft;
      const title = { create: '手动建计划', edit: '调整计划', retry: '安排下一次', accept: '核对并采纳' }[action];
      const [values, setValues] = useState(() => planInitial(item, action === 'retry', today));
      const [problem, setProblem] = useState('');
      function field(key, name, type, props = {}) {
        const common = { disabled: busy, value: values[key], onChange: e => setValues({ ...values, [key]: e.target.value }), ...props };
        return h('label', null, name,
          typeof type === 'string' ? h('input', { type, ...common })
            : h('select', common, ...Object.entries(type).map(([k, v]) => h('option', { key: k, value: k }, v))));
      }
      function submit(e) {
        e.preventDefault();
        if (busy || stale) return;
        try {
          if (restriction === 'text' && values.kind === 'call') throw new Error('客户只允许文字沟通，请改用其他动作。');
          const fields = planFields(values, today, item, action === 'retry');
          setProblem('');
          onSave(action, item, fields);
        } catch (e) { setProblem(e.message); }
      }
      const reminderOptions = { '-1': '仅列入计划', 0: '到点提示', 10: '提前 10 分钟', 20: '提前 20 分钟',
        30: '提前 30 分钟', 60: '提前 1 小时' };
      if (values.lead && !Object.hasOwn(reminderOptions, values.lead))
        reminderOptions[values.lead] = '提前 ' + values.lead + ' 分钟';
      return h(Modal, { title, onClose: busy ? undefined : onClose, variant: 'plan-edit' },
        h('form', { className: 'sales-plan-form', onSubmit: submit },
          h('div', { className: 'sales-toolbar' }, h('strong', null, title), h(CloseButton, { onClose: busy ? undefined : onClose })),
          item?.quote && h('blockquote', null, item.quote),
          item && caption('原安排 · ' + planTime(item) + '　' + item.title),
          field('title', '具体事项', 'text', { required: true, maxLength: 120, placeholder: '例如回电确认试听日期' }),
          h('div', { className: 'sales-plan-fields' }, field('kind', '跟进动作', planTypes),
            field('day', '计划日期（北京时间）', 'date', { min: today, required: true }),
            field('start', '开始时间（可不填）', 'time'),
            field('end', '最晚时间（可不填）', 'time')),
          field('lead', '站内提醒', reminderOptions, { disabled: busy || !values.start }),
          caption('只选日期进入未定时。提前量不改变原约定，关闭页面后请勿依赖站内提醒。'),
          item && field('reason', '调整依据', 'text', { maxLength: 240, placeholder: '例如客户刚改约到明天，原话会保留' }),
          (stale || problem || error) && caption(stale ? '任务或权限已变化，已保留输入。请核对最新内容后重新打开。' : problem || error,
            { role: 'alert', className: 'sales-plan-warn' }),
          h('div', { className: 'sales-actions' },
            quietButton('取消', { disabled: busy, onClick: onClose }),
            button(busy ? '保存中…' : title === '核对并采纳' ? '调整并采纳' : '保存计划', {
              type: 'submit', className: 'sales-button sales-primary', disabled: busy || stale,
            }))));
    }

    function planAcceptGroup(proposals, serverNow) {
      // A short, visible group of explicit independent actions only. Ambiguous,
      // expired or conflicting proposals always require an individual decision.
      return proposals.length >= 2 && proposals.length <= 3 &&
        new Set(proposals.map(item => item.kind)).size === proposals.length &&
        proposals.every(item => item.origin === 'evidence' && item.quote && !item.change && !item.readOnly &&
          !item.holdCode && item.kind !== 'check' && !(item.conflictCount > 1) && !item.overlapCount &&
          (!item.day || item.day >= crmToday(serverNow)));
    }

    function PlanEntry({ item, data, focused, locked, onEdit, onAction }) {
      const [recording, setRecording] = useState(false);
      const root = useRef(null);
      useEffect(() => {
        if (focused) root.current?.scrollIntoView?.({ block: 'nearest' });
      }, [focused]);
      const { kind, state, bucket, readOnly, blockedReason } = item;
      const legacy = item.origin === 'legacy';
      const blocked = planDisabled(item, data.restriction);
      const modify = data.canEdit && !legacy && !readOnly && state !== 'done' && state !== 'cancel';
      const action = (label, name, result, main = false) => button(label, {
        className: main ? 'sales-button sales-primary' : 'sales-button sales-small-button',
        disabled: locked, onClick: () => onAction(name, item, result),
      });
      const editor = (label, type) => quietButton(label, { disabled: locked, onClick: () => onEdit({ action: type, item }) });
      const review = state === 'review';
      const time = planTime(item, data.serverNow);
      const passed = item.day && item.day < crmToday(data.serverNow);
      const origin = legacy ? '旧版日期计划' : item.origin === 'evidence' ? '沟通材料' : item.origin === 'rule' ? '规则建议' : '销售安排';
      const due = item.remindAt && state === 'open' && !blocked && !legacy;
      return h('article', { className: 'sales-plan-item', ref: root, 'data-focused': !!focused, 'data-plan-id': item.id },
        h('div', { className: 'sales-toolbar' },
          h('strong', null, item.title),
          h('span', { className: 'sales-pill', 'data-tone': planTone[bucket] },
            state === 'cancel' ? '已取消' : state === 'done' ? '已完成' : planBuckets[bucket] || '待核对')),
        state === 'done' && item.result && caption((planResults[item.result] || '已处理') + (item.completedAt ? ' · ' + crmStamp(item.completedAt) : '')),
        h('div', { className: 'sales-plan-label' }, glyph('clock', 13), time),
        due && bucket !== 'late' && caption('站内提醒 ' + crmStamp(item.remindAt)),
        item.originalSchedule?.day && ['day','start','end'].some(field => item.originalSchedule[field] !== item[field]) &&
          caption('原约定 · ' + planTime(item.originalSchedule, data.serverNow)),
        item.lastAttemptAt && caption('已拨 ' + item.attemptCount + ' 次 · 最近 ' + crmStamp(item.lastAttemptAt)),
        item.quote ? h('details', { open: review || undefined }, h('summary', null, origin + (item.sourceAt ? ' · ' + crmStamp(item.sourceAt) : '')),
          h('blockquote', null, item.quote)) : caption(origin),
        item.reason && !['客户原话，待确认', '我方安排，待确认'].includes(item.reason) && (review || !item.reason.includes('待确认')) && caption(item.reason),
        review && item.overlapCount > 0 && caption('同一时段已安排 ' + item.overlapCount + ' 件，请先核对再采纳。', { className: 'sales-plan-warn' }),
        item.conflictCount > 1 && state === 'open' && caption('同一时段有 ' + item.conflictCount + ' 件安排，请核对时间。', { className: 'sales-plan-warn' }),
        legacy && caption('在客户头部「下一步」维护此项。'),
        blockedReason && caption(blockedReason, { className: 'sales-plan-warn' }),
        bucket === 'late' && caption('时间已过，请先核实实际结果。'),
        state === 'retry' && caption((planResults[item.result] || '本次未完成') + '，已停止本次提醒，后续需另排。'),
        modify && h('div', { className: 'sales-actions' },
          review ? h(Fragment, null,
            !blocked && !passed && action(item.change === 'cancel' ? '核对取消' : item.change === 'reschedule' ? '确认改约' : '采纳', 'accept', null, true),
            !blocked && editor(passed ? '更正时间后采纳' : '调整', 'accept'),
            action('忽略', 'ignore'))
            : state === 'hold' ? ((!blocked || ['change', 'source'].includes(item.holdCode) &&
                !planDisabled(null, data.restriction)) && action('核对并恢复', 'resume'))
              : state === 'retry' ? (!blocked && editor('安排下一次', 'retry'))
                : state === 'open' && !blocked && h(Fragment, null,
                  kind === 'call' ? quietButton(recording ? '收起结果' : '记录通话结果', {
                    disabled: locked, onClick: () => setRecording(v => !v), 'aria-expanded': recording,
                  }) : kind === 'check' ? action('核对完成', 'result', 'checked') : action('确认已发', 'result', 'sent'),
                  editor('调整', 'edit'), action('暂停', 'pause')),
          ['hold', 'open', 'retry'].includes(state) && action('取消此项', 'cancel')),
        modify && recording && kind === 'call' && state === 'open' && !blocked &&
          h('div', { className: 'sales-actions sales-plan-results' }, action('未接通', 'result', 'miss'),
            action('接通未谈完', 'result', 'partial'), action('已接通并谈完', 'result', 'talked')));
    }

    function FollowupPanel({ id, editable, revision, focusTask, onChanged }) {
      const path = '/customers/' + encodeURIComponent(id) + '/followups';
      const [busy, setBusy] = useState(false);
      const [draft, setDraft] = useState(null);
      const [note, setNote] = useState(null);
      const submit = useRef(null);
      const scope = useRef(null);
      const retry = useRef(null);
      const { data, error, refresh } = usePlanRead(path, revision, busy);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        return () => controller.abort();
      }, [id]);
      const canEdit = editable && data?.canEdit === true;
      const locked = !canEdit || busy || !!error;
      function edit(next) { setNote(null); setDraft(next); }

      async function write(action, item, fields = {}) {
        if (locked || submit.current) return;
        const signal = scope.current.signal;
        const payload = { action, ...(item && { id: item.id, version: item.version }), ...fields };
        const key = JSON.stringify(payload);
        if (key !== retry.current?.key) retry.current = { key, requestId: crypto.randomUUID() };
        submit.current = true;
        setBusy(true); setNote(null);
        try {
          await v2Request(path, { method: 'POST', signal, json: { ...payload, requestId: retry.current.requestId } });
          if (signal.aborted) return;
          retry.current = null;
          setDraft(null);
          setNote({ text: fields.result === 'miss' || fields.result === 'partial'
            ? '已保留联系目标，请核对下一步，未记为完成。' : '计划已更新' });
          onChanged();
        } catch (failure) {
          if (signal.aborted) return;
          setNote({ bad: true, text: failure.status === 409 ? '任务已变化，请核对最新版本。' :
            failure.code === 'REQUEST_TIMEOUT' || failure.code === 'NETWORK_ERROR'
              ? '结果暂不确定，将重新读取。请先核实，重试同一操作不会重复入账。' : failure.message });
        } finally {
          submit.current = false;
          if (!signal.aborted) setBusy(false);
        }
      }
      async function perform(name, item, result) {
        const warning = name === 'resume' ? '已核对客户最新要求，并确认可以恢复「' + item.title + '」？'
          : name === 'cancel' ? '取消「' + item.title + '」？不会记为已完成。'
          : name === 'ignore' ? '忽略这条建议？' : result === 'sent' ? '确认已经通过其他渠道发出「' + item.title + '」？这里只记录结果。'
            : result === 'talked' ? '确认已接通，并已完成「' + item.title + '」？' : '';
        const signal = scope.current.signal;
        if (warning && !await askConfirm(warning, '确认')) return;
        if (!signal.aborted) void write(name, item, result ? { result } : {});
      }
      if (error?.status === 404 || error?.status === 405) return null;
      const canCreate = canEdit && (!data.restriction || data.restriction === 'text');
      const draw = item => h(PlanEntry, { key: item.id, item, locked, data: { ...data, canEdit },
        focused: focusTask?.id === item.id ? focusTask : null, onEdit: edit, onAction: perform });
      const open = data?.items.filter(item => !['done', 'cancel'].includes(item.state)) || [];
      const history = data?.items.filter(item => ['done', 'cancel'].includes(item.state)) || [];
      const proposals = open.filter(item => item.state === 'review' && !item.holdCode);
      const safeBatch = planAcceptGroup(proposals, data?.serverNow);
      async function adoptGroup() {
        if (locked || submit.current || !safeBatch) return;
        const signal = scope.current.signal;
        submit.current = true;
        setBusy(true);
        setNote(null);
        let count = 0;
        try {
          // Distinct versions and receipts: never re-accept rows already saved after an interruption.
          for (const item of proposals) {
            if (signal.aborted) return;
            await v2Request(path, { method: 'POST', signal, json: {
              id: item.id, version: item.version, action: 'accept', requestId: crypto.randomUUID(),
            } });
            count++;
          }
          if (!signal.aborted) setNote({ text: '已采纳 ' + count + ' 项，仅在工作台内提醒。' });
        } catch (failure) {
          if (!signal.aborted) setNote({ bad: true, text: '已确认 ' + count + ' 项，剩余结果请刷新核对。' + failure.message });
        } finally {
          submit.current = false;
          if (!signal.aborted) { setBusy(false); onChanged(); }
        }
      }
      const pinned = open.find(item => item.id === focusTask?.id);
      if (pinned) open.unshift(...open.splice(open.indexOf(pinned), 1));
      const old = draft?.item;
      const stale = !canCreate || !!error || old && !open.some(item => item.id === old.id &&
        item.version === old.version && item.state === old.state && item.holdCode === old.holdCode && !item.readOnly);
      return h('section', { className: 'sales-soft-card sales-rail-card sales-plan-panel', 'aria-label': '客户跟进计划' },
        h('div', { className: 'sales-toolbar' }, h('strong', null, '跟进计划', open.length ? ' · ' + open.length : ''),
          canCreate && quietButton('新增计划', { onClick: () => edit({ action: 'create' }), disabled: locked })),
        proposals.length > 0 && caption('从已核对的沟通材料提取 ' + proposals.length + ' 条建议，请核对原话。'),
        canCreate && safeBatch && button('采纳 ' + proposals.length + ' 项', {
          className: 'sales-button sales-primary', disabled: locked, onClick: adoptGroup,
        }),
        data?.restrictionSource?.quote && h('blockquote', null, data.restrictionSource.quote),
        error && h('div', { role: 'alert', className: 'sales-plan-warn' }, error.message, quietButton('刷新', { onClick: refresh })),
        note && caption(note.text, { role: 'status', className: note.bad ? 'sales-plan-warn' : 'sales-muted' }),
        data?.restriction && caption(planRestrictions[data.restriction] || '联系受限'),
        !data && !error && caption('读取计划中…'),
        data && !open.length && caption('暂无待办或待确认建议'),
        ...open.map(draw),
        history.length > 0 && h('details', { open: history.some(item => item.id === focusTask?.id) },
          h('summary', null, '处理记录 · ' + history.length), ...history.map(draw)),
        draft && data && h(PlanEditor, { draft, onClose: () => setDraft(null), onSave: write,
          error: note?.bad ? note.text : '', busy, stale, today: crmToday(data.serverNow), restriction: data.restriction }));
    }
