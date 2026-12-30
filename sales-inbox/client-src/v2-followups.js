    // The team uses the same authenticated m-api as H5. The queue is per actor,
    // never reconstructed from a (possibly filtered or read-only) page of customers.
    const planBuckets = {
      active: '我的待办', late: '尚未登记', soon: '近 60 分钟', later: '今天稍后', free: '未定时',
      review: '建议待确认', retry: '待定下一步', future: '未来安排', hold: '已暂停', done: '今日完成', conflict: '时间冲突',
    };
    const planTypes = { call: '回电', paper: '发资料', message: '文字跟进', check: '内部核对' };
    const planTone = { late: 'red', soon: 'blue', review: 'purple', retry: 'orange', free: 'orange', done: 'green' };
    const planRestrictions = { stop: '客户已限制主动联系', wait: '等待客户主动联系', text: '仅文字沟通，不安排电话', closed: '该客户已结案或暂不跟进' };
    const planResults = { miss: '未接通', partial: '接通未谈完', talked: '已完成沟通', sent: '已发', checked: '已核对' };

    function planEndpoint(filters) {
      const query = new URLSearchParams({ bucket: filters.bucket, limit: '20' });
      for (const key of ['q', 'kind', 'cursor', 'time', 'wecomAccount']) if (filters[key]) query.set(key, filters[key]);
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
        const schedule = ms => { clearTimeout(timer); timer = setTimeout(read, ms); timer?.unref?.(); };
        const doc = typeof document === 'undefined' ? null : document;
        const nav = typeof navigator === 'undefined' ? null : navigator;
        async function read() {
          if (dead || doc?.hidden || current) return;
          if (nav?.onLine === false) { offline(); return; }
          const req = current = new AbortController();
          // Keep the last successful snapshot while a slow poll is outstanding.
          const pending = setTimeout(() => {
            if (!dead && req === current) setDisplay(prev => ({ ...(prev.path === path ? prev : {}),path,reading:true }));
          },350);
          pending?.unref?.();
          try {
            const data = await v2Request(path, { signal: req.signal });
            if (dead || req.signal.aborted) return;
            if (!Array.isArray(data?.items)) throw new Error('计划数据格式不正确');
            setDisplay({ path, data, receivedAt:Date.now() });
            schedule(delay(data));
          } catch (error) {
            if (dead || req.signal.aborted) return;
            const denied = [401, 403, 404, 405].includes(error.status);
            setDisplay(old => ({ path, error, receivedAt:!denied && old.path === path ? old.receivedAt : null, data: !denied && old.path === path ? old.data : null }));
            if (!denied && error.status !== 400) schedule(30000);
          } finally {
            clearTimeout(pending);
            if (req === current) current = null;
          }
        }
        function offline() {
          current?.abort(); current = null; clearTimeout(timer);
          setDisplay(old => ({ path, data: old.path === path ? old.data : null, error: new Error('已离线，计划待同步') }));
        }
        function wake() {
          if (!doc?.hidden) schedule(80);
        }
        void read();
        window.addEventListener('online', wake);
        window.addEventListener('offline', offline);
        window.addEventListener('focus', wake);
        doc?.addEventListener('visibilitychange', wake);
        return () => {
          dead = true; current?.abort(); clearTimeout(timer);
          window.removeEventListener('online', wake);
          window.removeEventListener('offline', offline);
          window.removeEventListener('focus', wake);
          doc?.removeEventListener('visibilitychange', wake);
        };
      }, [path, revision, tick, suspend]);
      return { ...(display.path === path ? display : {reading:!suspend}), refresh };
    }

    function PlanQueue({ initial, onPick, onClose, revision }) {
      const [filters, setFilters] = useState(typeof initial === 'string' ? { bucket: initial } : initial);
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
          caption(filters.time ? '仅显示今天 ' + filters.time + ' 的任务，点分组可查看其他时间。' :
            '按事项计算，含往日未完成。建议、暂停和未谈完单独列出。'),
          h('div', { className: 'sales-plan-filters' },
            ...Object.entries(planBuckets).map(([key, label]) => quietButton(label + (Number.isFinite(counts?.[key]) ? ' ' + counts[key] : ''), {
              key, 'aria-pressed': filters.bucket === key, onClick: () => change({ bucket: key, time: '' }),
            }))),
          h('div', { className: 'sales-plan-search' },
            h('input', { type: 'search', 'aria-label': '搜索计划', placeholder: '搜索客户或计划', value: input, maxLength: 40,
              onChange: event => setInput(event.target.value) }),
            h('select', { value: filters.kind || '', 'aria-label': '动作类型', onChange: e => change({ kind: e.target.value }) },
              h('option', { value: '' }, '全部动作'), ...Object.entries(planTypes).map(([key, title]) => h('option', { key, value: key }, title)))),
          error && h('div', { role: 'alert', className: 'sales-plan-warn' }, error.message, ' ',
            quietButton('重新读取首页', { onClick: () => { change({}); refresh(); } })),
          !error && !data && h(ReadStatus,{text:'正在读取个人计划…'}),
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

    function planInitial(item, retry, today, restriction) {
      return {
        purchaseId: item?.purchaseId || '',
        title: retry ? '核对后续安排 · ' + item.title.slice(0, 95) : item?.title || '',
        kind: retry ? 'check' : item?.kind || (restriction === 'text' ? 'message' : 'call'),
        day: retry ? crmAddBusinessDays(today, 1) : item?.day || crmShift(today, 1),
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

    function planReminderPreview(form, serverNow) {
      if (form.day === crmToday(serverNow) && !form.start) return '今天未定时，仅列入今日待办。明天跟进可切到明天。';
      if (!form.day || !form.start) return '未定时 · 只列入计划，不弹出提醒';
      const instant = value => Date.parse(form.day + 'T' + value + ':00+08:00');
      const at = instant(form.start), now = Date.parse(serverNow);
      if (!Number.isFinite(at)) return '';
      if (at <= now) return '该时刻已到或已过。白天已处理可直接记速记，需要明日提醒请切到明天。';
      if (Number(form.lead) < 0) return '仅列入计划，未开启提醒';
      const due = at - Number(form.lead) * 60000;
      return due <= now ? '提醒时间已到，保存后会在工作台提示。' : '预计提醒 · ' + crmStamp(due) + '（北京时间）';
    }

    function planMonday(today) {
      return crmShift(today, 7 - (new Date(today).getUTCDay() + 6) % 7);
    }

    function planTomorrow(item, today) {
      const form = planInitial(item, false, today);
      form.day = crmShift(today, 1);
      if (item.origin === 'evidence') form.reason = '销售一键顺延至明日跟进';
      return form;
    }

    function planQuickDays(today) {
      const days = [[crmShift(today, 1), '明天'], [crmShift(today, 2), '后天'], [crmShift(today, 3), '3天后'],
        [planMonday(today), '下周一'], [today, '今天']];
      return days.filter(([day], i) => days.findIndex(([value]) => day === value) === i);
    }

    function planDuplicate(choice, form, today) {
      return Boolean(choice?.existingId && choice.kind === form.kind && (choice.day || crmShift(today, 1)) === form.day &&
        (choice.start || '') === form.start);
    }

    function PlanAvailability({ id, values, item, disabled, onPick }) {
      const { day,start,end } = values;
      const [result,setResult] = useState(null);
      const query = new URLSearchParams({ day,start, ...(end && {end}), ...(item && {exclude:item.id}) });
      const route = '/customers/' + encodeURIComponent(id) + '/followups/availability?' + query;
      useEffect(() => {
        if (!start || !day || end && end <= start || disabled) return;
        const controller = new AbortController();
        const timer = setTimeout(() => {
          void v2Request(route, { signal:controller.signal }).then(value => {
            if (!controller.signal.aborted) setResult({route,value});
          }, () => { if (!controller.signal.aborted) setResult({route,error:true}); });
        },300);
        return () => { clearTimeout(timer); controller.abort(); };
      },[route,disabled]);
      if (result?.route !== route || disabled) return null;
      if (result.error) return h('small',null,'暂时无法检查时间冲突。');
      if (!result.value?.count) return null;
      return h('div', { className:'v-plan-overlap', role:'status' },
        h('span',null,'同时段已有 ' + result.value.count + ' 件安排。已约时间请先与客户核对。'),
        result.value.alternatives?.length > 0 && h('div', { className:'row wrap' }, '可改到',
          ...result.value.alternatives.map(option => visButton(option.start + (option.end ? '–' + option.end : ''),
            () => onPick(option), 'v-choice', null, {key:option.start}))));
    }

    function PlanEditor({ id, customerName, data, draft, onClose, onSave, onEdit, busy, stale, today, restriction, error }) {
      const { item, action } = draft;
      const title = { create: '新建跟进计划', edit: '编辑跟进计划', retry: '安排下一次', accept: '核对并采纳' }[action];
      const create = action === 'create';
      const enabled = create && data.recognition?.available;
      const blank = () => {
        const initial = planInitial(item, action === 'retry', today, restriction);
        initial.purchaseId ||= data.activePurchaseId || '';
        if (create && data.profileEdit?.selected?.channel === '微信文字优先') initial.kind = 'message';
        return initial;
      };
      const [values, setValues] = useState(() => draft.form || draft.choices?.[0]?.form || blank());
      const [problem, setProblem] = useState('');
      const [sentence, setSentence] = useState(draft.sentence || (create && draft.form?.title) || '');
      const [choices, setChoices] = useState(draft.choices || []);
      const [selected, setSelected] = useState(draft.choices?.length ? 0 : -1);
      const [status, setStatus] = useState(draft.suggestion ? '这是一项建议，核对后再保存。' : draft.choices?.length ? '上一项已保存，请继续核对。' : '');
      const [pending, setPending] = useState(false);
      const touched = useRef(false);
      const current = useRef(null);
      const active = choices[selected];
      const duplicate = planDuplicate(active, values, today);
      const linked = active?.existingId && data.items.find(it => it.id === active.existingId);
      const unavailable = stale || busy || pending;
      function fill(rows, index) {
        setChoices(rows); setSelected(index); setProblem('');
        if (index >= 0) { setValues(rows[index].form); touched.current = false; }
      }
      function select(index) {
        if (index === selected) return;
        const rows = choices.map((row,i) => i === selected ? { ...row, form: values } : row);
        fill(rows,index);
      }
      async function recognize(text) {
        if (current.current || stale || busy) return;
        const token = current.current = new AbortController();
        setPending(true); setStatus('正在识别…'); setProblem('');
        try {
          const result = await v2Request('/customers/' + encodeURIComponent(id) + '/followups/recognize', {
            method: 'POST', json: text.trim() ? { mode: 'sentence', text: text.trim() } : { mode: 'recent' },
            signal: token.signal, timeoutMs: 22000,
          });
          if (token.signal.aborted) return;
          const rows = result.items.map(it => ({ ...it, form: planInitial(it, false, today, restriction) }));
          if (rows.length) fill(rows, touched.current ? -1 : 0);
          else { fill([], -1); if (!touched.current) setValues(blank()); }
          setStatus(result.message + (rows.length && touched.current ? '。选择一项替换下方内容。' : ''));
        } catch (e) {
          if (!token.signal.aborted) {
            fill([], -1);
            if (!touched.current) setValues(blank());
            setStatus((e.message || '暂时无法识别') + ' 仍可手动填写。');
          }
        } finally {
          if (!token.signal.aborted) { current.current = null; setPending(false); }
        }
      }
      useEffect(() => {
        // Only an explicit “提取计划” click supplies a sentence. Typing or
        // opening the ordinary form never calls a model.
        const timer = enabled && draft.sentence && setTimeout(() => void recognize(draft.sentence), 0);
        return () => { clearTimeout(timer); current.current?.abort(); current.current = null; };
      }, []);
      function update(key, value) {
        touched.current = true; setProblem('');
        setValues(old => ({ ...old, [key]: value, ...(key === 'start' && !value && { end: '' }) }));
      }
      function field(key, name, type, props = {}) {
        const common = { disabled: unavailable, value: values[key], onChange: e => update(key, e.target.value), ...props };
        return h('label', null, name,
          typeof type === 'string' ? h('input', { type, ...common })
            : h('select', common, ...Object.entries(type).map(([k, v]) => h('option', { key: k, value: k }, v))));
      }
      function submit(e) {
        e.preventDefault();
        if (unavailable || duplicate) return;
        try {
          if (restriction === 'text' && values.kind === 'call') throw new Error('客户只允许文字沟通，请改用其他动作。');
          const fields = planFields(values, today, item, action === 'retry');
          if (data.purchases?.length) {
            fields.purchaseId = values.purchaseId || null;
            if (values.kind !== 'check') fields.actionType = 'outreach';
            if (values.kind === 'message') fields.channel = 'wecom_text';
            if (values.kind === 'call') fields.channel = 'phone';
          }
          if (active?.anchor) fields.anchor = active.anchor;
          setProblem('');
          onSave(action, item, fields, remaining);
        } catch (e) { setProblem(e.message); }
      }
      const remaining = selected >= 0 ? choices.filter((row,i) => i !== selected && !row.existingId) : [];
      const reminderOptions = { '-1': '仅列入计划', 0: '到点提示', 5: '提前 5 分钟', 10: '提前 10 分钟',
        15: '提前 15 分钟', 20: '提前 20 分钟', 30: '提前 30 分钟', 60: '提前 1 小时' };
      if (values.lead && !Object.hasOwn(reminderOptions, values.lead))
        reminderOptions[values.lead] = '提前 ' + values.lead + ' 分钟';
      const kinds = { ...planTypes };
      if (restriction === 'text') delete kinds.call;
      const tool = enabled && h('div', { className: 'v-plan-smart' },
        h('div', { className: 'line' }, h('b', null, '一句话填计划'),
          h('small', null, data.recognition.model ? '智能识别 · 保存前可修改' : '自动提取时间与动作')),
        h('div', { className: 'row' },
          h('textarea', { rows: 2, 'aria-label': '一句话填计划', value: sentence, disabled: unavailable, maxLength: 2000,
            placeholder: '例：明天下午三点半回电确认排课，提前20分钟提醒',
            onChange: e => {
              setSentence(e.target.value);
              if (choices.length) {
                fill([], -1);
                setStatus('已改输入，可重新识别。');
                if (!touched.current) setValues(blank());
              }
            } }),
          visButton(pending ? '识别中' : sentence.trim() ? '识别填写' : '从沟通提取',
            () => void recognize(sentence), 'txt', 'sparkles', { disabled: unavailable })),
        status && h('small', { role: 'status' }, status),
        choices.length > 0 && h('div', { className: 'v-draft-choices' }, ...choices.map((it,i) => {
          const label = (it.existingId ? '已有 · ' : '') + it.title + ' · ' + planTime(it, data.serverNow);
          return visButton(h('span', { className: 'cut' }, label), () => select(i), 'v-choice', selected === i ? 'check' : null,
            { key: i, title: label, disabled: unavailable, 'aria-pressed': selected === i });
        })),
        active?.reason && active.reason !== '从销售速记提取，请核对' && h('small', null, active.reason),
        active?.quote && !sentence.trim() && h('blockquote', null, active.quote),
        active?.existingId && !duplicate && h('small',null,'时间或动作已改，将另建一项，原计划保留。'),
        duplicate && (linked && ['open','review','retry'].includes(linked.state) && !linked.readOnly && !planDisabled(linked, restriction)
          ? visButton(linked.state === 'review' ? '核对待确认建议' : '编辑已有计划 · 不重复新建',
            () => onEdit({ action: linked.state === 'review' ? 'accept' : linked.state === 'retry' ? 'retry' : 'edit', item: linked }), 'txt')
          : h('small', null, '已有相关计划，请从计划详情查看。')));
      return h(Modal, { title, onClose: busy ? undefined : onClose, variant: 'plan-edit' },
        h('form', { className: 'sales-plan-form', onSubmit: submit },
          h('div', { className: 'line' }, h('strong', null, title),
            h('small', { className: 'cut' }, customerName), h(CloseButton, { onClose: busy ? undefined : onClose })),
          tool,
          create && data.guidance && !choices.length && h('div', { className:'v-plan-advice' },
            h('small', null, 'AI 建议 · ' + data.guidance.title),
            visButton('填入计划', () => fill([{...data.guidance,form:planInitial(data.guidance,false,today,restriction)}],0),
              'txt', 'sparkles', {disabled:unavailable})),
          (restriction === 'text' || data.profile?.preference) &&
            h('small',null,restriction === 'text' ? '只接受文字沟通，已禁用电话' : '联系偏好 · ' + data.profile.preference),
          item?.quote && h('blockquote', null, item.quote, item.timeQuote && h('div', null,'相邻消息 · ' + item.timeQuote)),
          action === 'accept' && item?.proposed && !(restriction === 'text' && item.proposed.kind === 'call') &&
            h('div', { className:'v-plan-smart' },
              h('b',null,'可能的安排 · ' + item.proposed.title + ' · ' + planTime(item.proposed,data.serverNow)),
              h('small',null,'按 ' + item.proposed.sourceDay + ' 解读。请核对说话人和实际发生日期，上传时间可能与沟通时间不同。'),
              visButton('我已核实，填入表单',() => {
                touched.current = true;
                setValues({ ...planInitial(item.proposed,false,today,restriction),
                  reason:'销售已核实说话人和' + item.proposed.sourceDay + '的沟通时间' });
                setProblem('');
              },'txt','calendar-event',{disabled:unavailable})),
          item && caption('原安排 · ' + planTime(item, data.serverNow) + '　' + item.title),
          data.purchases?.length > 1 && field('purchaseId', '购买事项',
            Object.fromEntries([['', '请选择购买事项'], ...data.purchases.map(p => [p.id,p.name])]),
            { value: values.purchaseId ?? '' }),
          field('title', '具体事项', 'text', { required: true, maxLength: 120, placeholder: '可直接填写，例如回电确认试听日期' }),
          h('div', { className: 'sales-plan-fields' }, field('kind', '跟进动作', kinds),
            field('day', '计划日期（北京时间）', 'date', { min: today, required: true })),
          h('div', { className: 'row v-day-choices' }, ...planQuickDays(today).map(([day, name]) =>
            visButton(name, () => update('day', day), 'v-choice', null, { key: day, disabled: unavailable, 'aria-pressed': values.day === day }))),
          h('div', { className: 'sales-plan-fields' }, field('start', '开始时间（可不填）', 'time'),
            field('end', '最晚时间（可不填）', 'time', { disabled: unavailable || !values.start })),
          data.availability && h(PlanAvailability, { id, values, item, disabled: unavailable, onPick: choice => {
            touched.current = true;
            setValues(old => ({ ...old, start:choice.start, end:choice.end || '' }));
          } }),
          field('lead', '站内提醒', reminderOptions, { disabled: unavailable || !values.start }),
          h('small', { className: 'v-due-tip' }, visIcon('clock'), planReminderPreview(values, data.serverNow),
            values.day === today && (!values.start || Date.parse(today + 'T' + values.start + ':00+08:00') <= Date.parse(data.serverNow)) &&
              visButton('切到明天', () => update('day',crmShift(today,1)), 'txt', null, {disabled:unavailable})),
          item && field('reason', '调整依据', 'text', { maxLength: 240, placeholder: '例如客户刚改约到明天，原话会保留' }),
          (stale || problem || error) && caption(stale ? '任务或权限已变化，已保留输入。请核对最新内容后重新打开。' : problem || error,
            { role: 'alert', className: 'sales-plan-warn' }),
          h('div', { className: 'line wrap v-plan-footer' },
            h('small', null, '仅在工作台打开时提醒'),
            h('div', { className: 'sales-actions' },
              quietButton('取消', { disabled: busy, onClick: onClose }),
              button(busy ? '保存中…' : action === 'accept' ? '调整并采纳' : remaining.length ? '保存并继续' : '保存计划', {
                type: 'submit', className: 'sales-button sales-primary', disabled: unavailable || duplicate,
              })))));
    }

    function planAcceptGroup(proposals, serverNow) {
      // A short, visible group of explicit independent actions only. Ambiguous,
      // expired or conflicting proposals always require an individual decision.
      return proposals.length >= 2 && proposals.length <= 3 &&
        new Set(proposals.map(item => item.kind)).size === proposals.length &&
        proposals.every(item => item.origin === 'evidence' && item.quote && !item.change && !item.timeLink && !item.readOnly &&
          !item.holdCode && item.kind !== 'check' && !(item.conflictCount > 1) && !item.overlapCount &&
          (!item.day || item.day >= crmToday(serverNow)));
    }

    function PlanEntry({ item, data, focused, locked, onEdit, onAction, initialRecording = false }) {
      const [recording, setRecording] = useState(initialRecording);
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
      const origin = legacy ? '旧版日期计划' : item.origin === 'evidence' ? '沟通材料' : item.origin === 'note' ? '销售速记' : item.origin === 'assisted' ? 'AI 辅助 · 销售已确认' : item.origin === 'rule' ? '规则建议' : '销售安排';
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
          h('blockquote', null, item.quote, item.timeQuote && h('div', null, '相邻消息 · ' + item.timeQuote))) : caption(origin),
        item.reason && !['客户原话，待确认', '我方安排，待确认'].includes(item.reason) && (review || !item.reason.includes('待确认')) && caption(item.reason),
        review && item.overlapCount > 0 && caption('同一时段已安排 ' + item.overlapCount + ' 件，请先核对再采纳。', { className: 'sales-plan-warn' }),
        item.conflictCount > 1 && state === 'open' && caption('同一时段有 ' + item.conflictCount + ' 件安排，请核对时间。', { className: 'sales-plan-warn' }),
        legacy && caption('在客户名旁的「…」中选择「原计划 · 下一步」维护。'),
        blockedReason && caption(blockedReason, { className: 'sales-plan-warn' }),
        bucket === 'late' && caption('尚未登记，白天已处理可直接记录结果。'),
        state === 'retry' && caption((planResults[item.result] || '本次未完成') + '，已停止本次提醒，后续需另排。'),
        modify && h('div', { className: 'sales-actions' },
          review ? h(Fragment, null,
            !blocked && !passed && !item.timeLink && !(item.kind === 'check' && item.origin === 'evidence') && action(item.change === 'cancel' ? '核对取消' : item.change === 'reschedule' ? '确认改约' : '采纳', 'accept', null, true),
            !blocked && editor(passed ? '更正时间后采纳' : item.timeLink ? '核对时间后采纳' : '调整', 'accept'),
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

    function useCustomerPlan({ id, customerName, editable, revision, focusTask, onChanged, ready }) {
      const path = '/customers/' + encodeURIComponent(id) + '/followups';
      const [busy, setBusy] = useState(false);
      const [draft, setDraft] = useState(null);
      const [note, setNote] = useState(null);
      useEffect(() => {
        if (note && !note.bad) {
          const timer = setTimeout(() => setNote(null), 5000);
          return () => clearTimeout(timer);
        }
      },[note]);
      const submit = useRef(null);
      const scope = useRef(null);
      const retry = useRef(null);
      const { data, error, refresh, reading, receivedAt } = usePlanRead(path, revision, busy || !ready);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        return () => controller.abort();
      }, [id]);
      const canEdit = editable && data?.canEdit === true;
      const locked = !canEdit || busy || !!error;
      function edit(next) { setNote(null); setDraft(next); }

      async function write(action, item, fields = {}, remaining = [], fallback, followup) {
        if (locked || submit.current) return;
        const signal = scope.current.signal;
        const payload = { action, ...(item && { id: item.id, version: item.version }), ...fields };
        const key = JSON.stringify(payload);
        if (key !== retry.current?.key) retry.current = { key, requestId: crypto.randomUUID() };
        submit.current = true;
        setBusy(true); setNote(null);
        try {
          // 写接口允许时段重叠。快捷操作先用现有可用性查询，冲突时交回编辑器。
          if (fallback && data.availability && fields.start) {
            const query = new URLSearchParams({ day:fields.day, start:fields.start,
              ...(fields.end && {end:fields.end}), ...(item && {exclude:item.id}) });
            const availability = await v2Request(path + '/availability?' + query, {signal});
            if (signal.aborted) return;
            if (availability.count) {
              setDraft(fallback);
              setNote({bad:true,text:'该时段已有安排，请核对或选择其他时间。'});
              return;
            }
          }
          let saved = await v2Request(path, { method: 'POST', signal, json: { ...payload, requestId: retry.current.requestId } });
          if (signal.aborted) return;
          if (followup) {
            // 先处置变更，再按回执版本执行销售明确确认的取消或恢复。中断时保留暂停。
            const target = saved.items?.find(it => it.id === followup.target.id);
            if (!target || target.state !== 'hold' || target.holdCode !== 'change' ||
                target.readOnly || target.title !== followup.target.title ||
                saved.items.some(it => it.state === 'review' && it.change && (it.changeKind || it.kind) === target.kind)) {
              throw new Error('原计划有变化，请在管理中核对。');
            }
            saved = await v2Request(path, {method:'POST',signal,json:{ action:followup.action, id:target.id,
              version:target.version, requestId:crypto.randomUUID() }});
            if (signal.aborted) return;
          }
          const changed = Array.isArray(saved?.items) && saved.changedId && saved.items.find(it => it.id === saved.changedId && it.customerId === id);
          if (!Array.isArray(saved?.items) || action === 'create' && !changed)
            throw new Error('未取得当前客户的保存回执，请核对计划。用原内容重试不会重复创建。');
          retry.current = null;
          setDraft(remaining.length ? { action: 'create', choices: remaining } : null);
          const open = changed?.state === 'open' && ['create','edit','accept','retry'].includes(action);
          if (open && action === 'create') draft?.onCreated?.(changed);
          setNote({ id: open ? changed.id : null, text: fields.result === 'miss' || fields.result === 'partial'
            ? '已保留联系目标，请核对下一步，未记为完成。' : open
              ? '已保存 · ' + planTime(changed, saved.serverNow) + ' · ' + changed.title : action === 'ignore' && !followup ? '已忽略建议' : '计划已更新' });
          onChanged();
        } catch (failure) {
          if (signal.aborted) return;
          if (followup) {
            setNote({bad:true,text:'请先核对变更和原计划的最新状态。' + failure.message});
            onChanged();
            return;
          }
          if (failure.status === 409 && fallback) {
            setDraft(fallback);
            setNote({bad:true, text:failure.message || '计划有变更，请核对购买事项和时间。'});
            return;
          }
          const specific = ['PLAN_SOURCE_CHANGED','PURCHASE_SELECTION_REQUIRED','PURCHASE_TARGET_MISMATCH','CONTACT_CHANNEL_BLOCKED'].includes(failure.code);
          setNote({ bad: true, text: specific ? failure.message :
            failure.status === 409 ? '任务已变化，请核对最新版本。' :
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
          : '';
        const signal = scope.current.signal;
        if (warning && !await askConfirm(warning, '确认')) return;
        if (signal.aborted) return;
        if (name === 'tomorrow') return quickSave(item, planTomorrow(item, crmToday(data.serverNow)));
        if (name === 'accept' && item.change !== 'cancel') {
          const fallback = {action:'accept',item};
          if (item.overlapCount || item.kind === 'check' || item.timeLink) return edit(fallback);
          return write(name,item,{},[],fallback);
        }
        return write(name, item, result ? { result } : {});
      }
      async function decideChange(target, proposal, action) {
        const signal = scope.current.signal;
        const warning = action === 'cancel' ? '确认客户取消并关闭「' + target.title + '」？不会记为完成。'
          : '已核对客户最新要求，确认忽略变更并恢复「' + target.title + '」？';
        if (!await askConfirm(warning, '确认') || signal.aborted) return;
        return write(action === 'cancel' ? 'accept' : 'ignore', proposal, {}, [], null, {target,action});
      }
      function quickSave(item, form) {
        const action = !item ? 'create' : item.state === 'retry' ? 'retry' : 'edit';
        const fallback = {action,item,form};
        if (data.purchases?.length > 1 && !form.purchaseId) return edit(fallback);
        try {
          const fields = planFields(form, crmToday(data.serverNow), item, action === 'retry');
          if (item) {
            for (const key of ['purchaseId','channel','actionType']) if (item[key] !== undefined) fields[key] = item[key];
          }
          return write(action,item,fields,[],fallback);
        } catch (error) { setNote({bad:true,text:error.message}); }
      }
      const canCreate = canEdit && (!data.restriction || data.restriction === 'text');
      const draw = item => h(PlanEntry, { key: item.id, item, locked, data: { ...data, canEdit },
        focused: focusTask?.id === item.id ? focusTask : null, onEdit: edit, onAction: perform });
      const open = data?.items.filter(item => !['done', 'cancel'].includes(item.state)) || [];
      const history = data?.items.filter(item => ['done', 'cancel'].includes(item.state)) || [];
      const proposals = open.filter(item => item.state === 'review' && !item.holdCode);
      const safeBatch = planAcceptGroup(proposals, data?.serverNow);
      async function submitGroup(group, action) {
        if (locked || submit.current || !group.length || action === 'accept' && !safeBatch) return;
        const signal = scope.current.signal;
        submit.current = true;
        setBusy(true);
        setNote(null);
        let count = 0;
        try {
          // Distinct versions and receipts: never re-accept rows already saved after an interruption.
          for (const item of group) {
            if (signal.aborted) return;
            await v2Request(path, { method: 'POST', signal, json: {
              id: item.id, version: item.version, action, requestId: crypto.randomUUID(),
            } });
            count++;
          }
          if (!signal.aborted) setNote({ text: action === 'ignore' ? '已忽略 ' + count + ' 条建议' : '已采纳 ' + count + ' 项，仅在工作台内提醒。' });
        } catch (failure) {
          if (!signal.aborted) setNote({ bad: true, text: '已处理 ' + count + ' 项，剩余结果请刷新核对。' + failure.message });
        } finally {
          submit.current = false;
          if (!signal.aborted) { setBusy(false); onChanged(); }
        }
      }
      const adoptGroup = () => submitGroup(proposals,'accept');
      const ignoreGroup = () => submitGroup(proposals.filter(it => !it.change && !it.readOnly),'ignore');
      const pinned = open.find(item => item.id === focusTask?.id);
      if (pinned) open.unshift(...open.splice(open.indexOf(pinned), 1));
      const old = draft?.item;
      const stale = !canCreate || !!error || old && !open.some(item => item.id === old.id &&
        item.version === old.version && item.state === old.state && item.holdCode === old.holdCode && !item.readOnly);
      const activeCount = open.filter(it => it.state !== 'review').length;
      const panel = h('section', { className: 'sales-soft-card sales-rail-card sales-plan-panel', 'aria-label': '客户跟进计划' },
        h('div', { className: 'sales-toolbar' }, h('strong', null, '跟进计划', activeCount ? ' · ' + activeCount + ' 项待办' : ''),
          canCreate && quietButton('新增计划', { onClick: () => edit({ action: 'create' }), disabled: locked })),
        proposals.length > 0 && caption('有 ' + proposals.length + ' 条建议，请核对来源和时间。'),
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
        !data && error && caption('暂时无法取得计划。'));
      const editor = draft && !draft.inline && data && h(PlanEditor, { key: [draft.action,draft.item?.id,draft.choices?.length].join('/'),
        draft, id, data, customerName: data.items[0]?.customerName || customerName, onEdit: edit, onClose: () => setDraft(null), onSave: write,
        error: note?.bad ? note.text : '', busy, stale, today: crmToday(data.serverNow), restriction: data.restriction });
      const items = visualTaskPair(data?.items || [], focusTask, data?.serverNow);
      return { data, items, error, refresh, reading, receivedAt, busy, canEdit, canCreate, note, locked, perform, edit,
        proposals, safeBatch, adoptGroup, ignoreGroup, quickSave, decideChange, inline:draft?.inline && draft.form,
        focusId:focusTask?.id, panel, editor };
    }
