
    // —— 电脑端 V2 客户跟进：五个待办分组的列表、客户状态卡、改阶段 / 计划 / 评级 / 标签、AI 建议采纳或忽略、登记成交 ——
    // 接口与手机端相同（/sales/m-api/customers…），经 v2Request 带电脑端换来的销售令牌调用。
    const crmBuckets = { P0_URGENT: '等我回', P1_OVERDUE: '已逾期', P1_DUE: '今天跟进', P2_WAITING: '等客户', P3_CLOSED: '已结案', GRADE_UPDATE: '今日待更新' };
    const crmBucketTone = { P0_URGENT: 'orange', P1_OVERDUE: 'red', P1_DUE: 'red' };
    const crmReasons = { terminal_closed: '已结案', sleeping_waiting: '等待唤醒', sleeping_overdue: '唤醒日已过',
      sleeping_due: '今天需唤醒', never_contacted: '尚未首联', awaiting_reply: '客户来信待回复', follow_overdue: '跟进已逾期',
      follow_due: '今天需跟进', waiting: '等待客户回复' };
    const crmStages = { new: '新客户', contacting: '跟进中', proposal: '方案沟通', appointed: '已预约', sleeping: '休眠', lost: '已结束', won: '已成交' };
    const crmGrades = { S: 'S', A: 'A', B: 'B', C: 'C', pending: '待评估' };
    const crmEndReasons = { refused: '明确拒绝', budget: '预算不符', irrelevant: '同行或广告', customer_deleted: '客户删好友' };
    const crmLegacyEnd = { legacy_closed: '旧系统已结束（原因未记录）', pc_closed: '在旧版工作台手动结束（未选原因）' };
    const crmTagKinds = { need: '需求', budget: '预算', decision: '决策人', other: '其他' };
    const crmTagCaption = kind => crmTagKinds[kind] || ({ channel: '渠道', product: '产品' })[kind] || kind;
    const crmEventNames = { import: '客户入池', follow: '跟进记录', grade: '评级调整', 'grade-confirmed': '确认等级不变', 'grade-downgrade': '评级自动降级', 'queue-status': '跟进状态变更',
      handoff: '客户转交', assign: '客户分配', stage: '阶段变更', deal: '成交登记', note: '客户备注', memo: '客户备注',
      'purchase-grade': '购买事项评级', 'purchase-fact': '购买信息更新', 'wecom-inherited': '企微客户接替',
      'wecom-transfer-failed': '企微接替失败', 'wecom-removed': '企微好友删除', 'wecom-restored': '企微好友恢复',
      'identity-claim': '客户身份认领' };
    Object.assign(v2Messages, {
      CURSOR_INVALID: '分页已失效，已回到第一页。',
      VERSION_CONFLICT: '客户已被别人更新，已刷新为最新内容。',
      NO_SUGGESTION: '这条建议已经处理过了，已刷新。',
      SUGGESTION_CHANGED: '建议已变化，已刷新为最新内容。',
      CRM_NOT_MIGRATED: '这位客户还没迁移到新版跟进，请联系管理员。',
      DEAL_REQUIRED: '请先登记成交。',
      DEAL_REQUEST_CONFLICT: '这次登记与已有成交记录不一致，请刷新核对。',
      CONTACT_RESTRICTED: '客户限制联系，暂时不能安排跟进。',
      METHOD_NOT_ALLOWED: '这个操作方式不受支持。',
    });

    const crmDateOk = value => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const at = new Date(value + 'T00:00:00Z');
      return Number.isFinite(+at) && at.toISOString().slice(0, 10) === value;
    };
    const crmDayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
    const crmToday = (now = Date.now()) => crmDayFormat.format(new Date(now));
    const crmShift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
    const crmTomorrow = (now = Date.now()) => crmShift(crmToday(now), 1);
    function crmDue(date, now = Date.now()) {
      if (!crmDateOk(date)) return '';
      if (date === crmToday(now)) return '今天';
      if (date === crmTomorrow(now)) return '明天';
      return Number(date.slice(5, 7)) + '月' + Number(date.slice(8)) + '日';
    }
    const crmClock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    function crmStamp(value) {
      if (!value) return '未记录';
      if (crmDateOk(value)) return value;
      let instant = value;
      if (typeof value === 'string') {
        if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(value)) instant = value.replace(' ', 'T') + '+08:00';
        else if (!/(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) return '未记录';
      }
      const at = new Date(instant);
      return Number.isFinite(+at) ? crmToday(at) + ' ' + crmClock.format(at) : '未记录';
    }

    function crmStagePatch(stage, value, current, now = Date.now()) {
      if (!Object.hasOwn(crmStages, stage)) throw new Error('请选择阶段。');
      const patch = { stage };
      if (stage === 'lost') {
        if (!Object.hasOwn(crmEndReasons, value)) throw new Error('请选择结束原因。');
        patch.terminalReason = value;
      } else if (stage === 'sleeping') {
        if (!crmDateOk(value) || value < crmTomorrow(now)) throw new Error('唤醒日最早为明天。');
        patch.wakeAt = value;
      } else if (stage === 'won') throw new Error('请先登记成交。');
      if (current.stage === 'sleeping' && stage !== 'sleeping') patch.wakeAt = null;
      return patch;
    }
    const crmPlanBlocked = card => card.contactRestricted ? '客户限制联系，不能安排跟进计划。'
      : card.terminalType ? '客户已结案，重新激活后才能安排跟进。' : '';
    // missing：客户已不可见；refresh：数据已变，重读详情；firstPage：分页失效，回第一页。
    const crmErrorAction = ({ status, code }) => status === 404 || ['CUSTOMER_NOT_FOUND', 'CUSTOMER_ACCESS_REVOKED'].includes(code) ? 'missing'
      : code === 'CURSOR_INVALID' ? 'firstPage'
        : status === 409 && ['VERSION_CONFLICT', 'NO_SUGGESTION', 'SUGGESTION_CHANGED'].includes(code) ? 'refresh' : 'message';
    const crmDefaultBucket = counts => Object.keys(crmBuckets).find(key => counts?.[key] > 0) || 'P0_URGENT';
    const crmGradeMarks = grade => [grade?.reviewDue && '待复核 · 今日待更新', grade?.scale === 'chain' && '连锁',
      grade?.nonTarget && '非目标', grade?.returning && '回流客户'].filter(Boolean).map(label => pill(label, 'orange'));
    const crmGradeLabel = grade => gradeLabel(/^[SABC]$/.test(grade || '') ? grade : '');

    function crmListQuery(filters, page) {
      const query = new URLSearchParams();
      for (const key of ['bucket', 'stage', 'grade', 'q']) if (filters[key]) query.set(key, filters[key]);
      if (page) { query.set('asOf', page.asOf); query.set('cursor', page.nextCursor); }
      return query;
    }

    function CrmRow({ card, onOpen }) {
      const { bucket, reason, dueDate } = card.actionBucket;
      const date = dueDate || card.nextFollowAt;
      const meta = [crmReasons[reason] || reason, card.nextStep?.trim() && '下一步 · ' + card.nextStep.trim()].filter(Boolean).join(' · ');
      return h('li', null, h('button', { type: 'button', className: 'sales-item sales-customer-row', 'data-hot': bucket === 'P0_URGENT' || undefined,
        onClick: () => onOpen(card.id) },
        avatarTile(card.name),
        h('span', { className: 'sales-item-main' },
          h('span', { className: 'sales-item-title' }, h('span', null, card.name || '未命名客户'), crmGradeLabel(card.grade?.grade), ...crmGradeMarks(card.grade),
            h('span', { className: 'sales-label' }, crmStages[card.stage] || '')),
          h('span', { className: 'sales-item-desc sales-row-headline' }, meta),
          (card.grade?.decayed || card.contactRestricted || card.gradeSuggestion || card.aiPendingSuggestion) && h('span', { className: 'sales-row-meta' },
            [(card.gradeSuggestion || card.aiPendingSuggestion) && 'AI 建议待确认', card.contactRestricted && '限制联系', card.grade?.decayed && '已降级'].filter(Boolean).join(' · '))),
        h('span', { className: 'sales-item-side' },
          h('span', { className: 'sales-pill', 'data-tone': crmBucketTone[bucket] || '' }, bucket === 'P1_DUE' ? '今天到期' : crmBuckets[bucket] || '待确认'),
          crmDateOk(date) && h('span', null, '下次 ' + Number(date.slice(5, 7)) + '/' + Number(date.slice(8))))));
    }

    // 「待办」页：五个分组带计数，按阶段、评级、关键词筛选，翻页沿用同一时刻的快照。
    function CrmTodoBoard({ onOpen, revision }) {
      const [filters, setFilters] = useState({ bucket: '', stage: '', grade: '', q: '' });
      const [search, setSearch] = useState('');
      const [page, setPage] = useState(null);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const cycle = useRef(null);
      async function first(next) {
        cycle.current?.abort();
        const controller = new AbortController();
        cycle.current = controller;
        setLoading(true);
        setError('');
        try {
          const auto = !next.bucket;
          let chosen = { ...next, bucket: next.bucket || 'P0_URGENT' };
          let data = await v2Request('/customers?' + crmListQuery(chosen), { signal: controller.signal });
          if (auto && crmDefaultBucket(data.counts) !== chosen.bucket) {
            chosen = { ...chosen, bucket: crmDefaultBucket(data.counts) };
            data = await v2Request('/customers?' + crmListQuery(chosen), { signal: controller.signal });
          }
          if (controller.signal.aborted) return;
          setFilters(chosen);
          setPage(data);
        } catch (failure) {
          if (!controller.signal.aborted) { setPage(null); setError(failure.message); }
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      }
      async function more() {
        if (!page?.nextCursor || loading) return;
        const controller = cycle.current;
        setLoading(true);
        try {
          const data = await v2Request('/customers?' + crmListQuery(filters, page), { signal: controller.signal });
          if (controller.signal.aborted) return;
          const cards = new Map(page.items.map(card => [card.id, card]));
          for (const card of data.items) cards.set(card.id, card);
          setPage({ ...data, items: [...cards.values()] });
        } catch (failure) {
          if (controller.signal.aborted) return;
          if (crmErrorAction(failure) === 'firstPage') return void first(filters);
          setError(failure.message);
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      }
      useEffect(() => { void first(filters); return () => cycle.current?.abort(); }, [revision]);
      useEffect(() => {
        const value = Array.from(search).slice(0, 40).join('');
        if (value === filters.q) return undefined;
        const timer = setTimeout(() => void first({ ...filters, bucket: '', q: value }), 300);
        return () => clearTimeout(timer);
      }, [search]);
      const refilter = change => void first({ ...filters, bucket: '', ...change });
      const counts = page?.counts;
      return h(Fragment, null,
        h('div', { className: 'sales-toolbar' },
          h('div', { className: 'sales-chips', role: 'group', 'aria-label': '待办分组' },
            ...Object.entries(crmBuckets).map(([key, label]) => h('button', { key, type: 'button', className: 'sales-chip',
              'aria-pressed': filters.bucket === key, disabled: loading, onClick: () => void first({ ...filters, bucket: key }) },
            label, h('small', null, counts ? counts[key] ?? 0 : '—')))),
          h('label', { className: 'sales-search-field' }, searchIcon({ size: 14 }), h('input', { type: 'search', placeholder: '搜索客户称呼、企微名称或备注',
            'aria-label': '搜索待办客户', value: search, onChange: event => setSearch(event.target.value) }))),
        h('div', { className: 'sales-grade-filter', role: 'group', 'aria-label': '按阶段和评级筛选' }, h('span', null, '筛选'),
          h('select', { 'aria-label': '阶段', value: filters.stage, disabled: loading, onChange: event => refilter({ stage: event.target.value }) },
            h('option', { value: '' }, '全部阶段'), ...Object.entries(crmStages).map(([value, label]) => h('option', { key: value, value }, label))),
          h('select', { 'aria-label': '评级', value: filters.grade, disabled: loading, onChange: event => refilter({ grade: event.target.value }) },
            h('option', { value: '' }, '全部评级'), ...Object.entries(crmGrades).map(([value, label]) => h('option', { key: value, value }, label))),
          quietButton(loading ? '读取中…' : '刷新', { disabled: loading, onClick: () => void first(filters) })),
        error && h('div', { className: 'sales-actions' }, caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          quietButton('重试', { onClick: () => void first(filters) })),
        page ? page.items.length ? h('ul', { className: 'sales-items' }, ...page.items.map(card => h(CrmRow, { key: card.id, card, onOpen })))
          : h('p', { className: 'sales-empty' }, '当前分组没有符合条件的客户。')
          : !error && h('p', { className: 'sales-empty' }, '正在读取待办…'),
        page?.nextCursor && h('div', { className: 'sales-actions' }, quietButton(loading ? '加载中…' : '加载更多', { disabled: loading, onClick: () => void more() })),
        caption('按新版跟进规则分组：客户来信未回排最前，其次是逾期和今天要跟进的。'));
    }

    // 编辑表单（内嵌在状态卡下方，不再叠一层对话框）。
    function CrmEditor({ type, card, suggestion, busy, onSave, onCancel }) {
      const [stage, setStage] = useState(card.stage);
      const [tags, setTags] = useState(() => (card.tags || []).map(({ kind, value }) => ({ kind, value })));
      const [tagKind, setTagKind] = useState('need');
      const [tagValue, setTagValue] = useState('');
      const [error, setError] = useState('');
      const requestId = useRef(null);
      requestId.current ??= crypto.randomUUID();
      const today = crmToday();
      const field = (label, control) => h('label', null, label, control);
      const option = (value, label) => h('option', { key: value, value }, label);
      const select = (name, labels, value, placeholder, props = {}) => h('select', { name, defaultValue: value ?? '', ...props },
        placeholder !== undefined && option('', placeholder), ...Object.entries(labels).map(([key, label]) => option(key, label)));
      function addTag() {
        const value = tagValue.trim();
        if (!value) return tags;
        if (tags.length >= 30) throw new Error('最多保留 30 个标签。');
        const next = tags.some(tag => tag.kind === tagKind && tag.value === value) ? tags : [...tags, { kind: tagKind, value }];
        setTags(next);
        setTagValue('');
        return next;
      }
      function read(form) {
        const get = name => form.get(name);
        if (type === 'stage') {
          if (stage === 'won') return { openDeal: true };
          return { endpoint: 'crm', body: { patch: crmStagePatch(stage, stage === 'lost' ? get('terminalReason') : get('wakeAt'), card) } };
        }
        if (type === 'plan') return { endpoint: 'crm', body: { patch: { nextFollowAt: get('nextFollowAt') || null, nextStep: get('nextStep').trim() || null } } };
        if (type === 'grade') {
          if (!/^[SABC]$/.test(get('sabcGrade'))) throw new Error('请选择评级。');
          return { endpoint: 'crm', body: { patch: { sabcGrade: get('sabcGrade'), gradeReason: get('gradeReason').trim() } } };
        }
        if (type === 'tags') return { endpoint: 'crm', body: { patch: { tags: addTag() } } };
        if (type === 'wake') return { endpoint: 'crm/suggestion', body: { signature: suggestion.signature, decision: 'accept',
          wakeAt: crmStagePatch('sleeping', get('wakeAt'), card).wakeAt } };
        const amount = Number(get('amount'));
        const paid = Number(get('paid') || 0);
        if (!(amount > 0)) throw new Error('请填写成交金额。');
        if (paid < 0 || paid > amount) throw new Error('已付金额不能超过成交金额。');
        if (!crmDateOk(get('date')) || get('date') > today) throw new Error('成交日期不能晚于今天。');
        return { endpoint: 'deals', body: { requestId: requestId.current, amount, paid, date: get('date'), product: get('product').trim() } };
      }
      async function submit(event) {
        event.preventDefault();
        setError('');
        let data;
        try { data = read(new FormData(event.currentTarget)); }
        catch (failure) { return setError(failure.message); }
        try { await onSave(type, data); }
        catch (failure) {
          setError(type === 'deal' && ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(failure.code)
            ? failure.message + ' 登记结果未确认，请保留此表单并重试。' : failure.message);
        }
      }
      const titles = { stage: '改阶段', plan: '跟进计划', grade: '评级', tags: '标签', deal: '登记成交', wake: '采纳休眠建议' };
      return h('form', { className: 'sales-soft-card sales-form sales-v2-editor', onSubmit: submit, 'aria-label': titles[type] },
        h('strong', null, titles[type]),
        type === 'stage' && h(Fragment, null,
          field('客户阶段', h('select', { value: stage, onChange: event => setStage(event.target.value) },
            ...Object.entries(crmStages).map(([key, label]) => option(key, label)))),
          stage === 'lost' && field('结束原因', select('terminalReason', crmEndReasons, crmEndReasons[card.terminalReason] ? card.terminalReason : '', '请选择原因', { required: true })),
          stage === 'sleeping' && field('唤醒日', h('input', { name: 'wakeAt', type: 'date', min: crmTomorrow(), defaultValue: card.wakeAt || '', required: true })),
          stage === 'won' && caption('成交需要先登记金额，保存后会进入登记成交。')),
        type === 'plan' && h(Fragment, null,
          h('div', { className: 'sales-daily-plan' },
            field('下次跟进日', h('input', { name: 'nextFollowAt', type: 'date', defaultValue: card.nextFollowAt || '' })),
            field('下一步', h('input', { name: 'nextStep', maxLength: 200, defaultValue: card.nextStep || '' }))),
          caption('两项都清空即取消计划。')),
        type === 'grade' && h('div', { className: 'sales-daily-plan' },
          field('评级', select('sabcGrade', { S: 'S 级', A: 'A 级', B: 'B 级', C: 'C 级' }, /^[SABC]$/.test(card.grade?.grade) ? card.grade.grade : '', '请选择', { required: true })),
          field('理由（选填）', h('input', { name: 'gradeReason', maxLength: 200 }))),
        type === 'tags' && h(Fragment, null,
          tags.length ? h('div', { className: 'sales-actions' }, ...tags.map((tag, index) => h('span', { key: tag.kind + tag.value, className: 'sales-pill' },
            crmTagCaption(tag.kind) + ' · ' + tag.value,
            h('button', { type: 'button', className: 'sales-v2-chip-remove', 'aria-label': '移除标签 ' + tag.value,
              onClick: () => setTags(list => list.filter((_, at) => at !== index)) }, '×')))) : caption('还没有标签。'),
          h('div', { className: 'sales-daily-plan' },
            field('标签类型', h('select', { value: tagKind, onChange: event => setTagKind(event.target.value) },
              ...Object.entries(crmTagKinds).map(([key, label]) => option(key, label)))),
            field('标签内容', h('input', { value: tagValue, maxLength: 60, onChange: event => setTagValue(event.target.value) }))),
          h('div', null, quietButton('添加标签', { onClick: () => { try { addTag(); } catch (failure) { setError(failure.message); } } }))),
        type === 'wake' && field('确认唤醒日', h('input', { name: 'wakeAt', type: 'date', min: crmTomorrow(), required: true,
          defaultValue: suggestion?.wakeAt >= crmTomorrow() ? suggestion.wakeAt : crmTomorrow() })),
        type === 'deal' && h('div', { className: 'sales-daily-plan' },
          field('成交金额（元）', h('input', { name: 'amount', type: 'number', min: '0.01', step: '0.01', required: true, defaultValue: suggestion?.amount ?? '' })),
          field('已付金额（元）', h('input', { name: 'paid', type: 'number', min: '0', step: '0.01' })),
          field('成交日期', h('input', { name: 'date', type: 'date', max: today, defaultValue: today, required: true })),
          field('产品（选填）', h('input', { name: 'product', maxLength: 40, defaultValue: suggestion?.product ?? '' }))),
        error && caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        h('div', { className: 'sales-actions' },
          button(busy ? '保存中…' : type === 'deal' ? '确认登记' : type === 'stage' && stage === 'won' ? '去登记成交' : '保存',
            { type: 'submit', className: 'sales-button sales-primary', disabled: busy }),
          button('取消', { disabled: busy, onClick: onCancel })));
    }

    // 客户详情里的「客户状态」：新版跟进的状态卡、AI 建议、最近动态，能跟进的客户可以直接改。
    function CrmStatusPanel({ id, canEdit, onChanged }) {
      const [detail, setDetail] = useState(null);
      const [error, setError] = useState('');
      const [gone, setGone] = useState(false);
      const [editor, setEditor] = useState(null);
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      const scope = useRef(null);
      const registered = useRef(null);
      // 最新版本号单独记：连续两次写入（登记成交后再采纳建议）时，第二次不能用渲染时的旧版本。
      const version = useRef(null);
      const path = '/customers/' + encodeURIComponent(id);
      async function load(signal = scope.current?.signal) {
        try {
          const data = await v2Request(path, { signal });
          if (signal?.aborted) return null;
          version.current = data.version;
          setDetail(data);
          setError('');
          return data;
        } catch (failure) {
          if (signal?.aborted) return null;
          if (crmErrorAction(failure) === 'missing') setGone(true);
          else setError(failure.message);
          return null;
        }
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        setDetail(null); setGone(false); setEditor(null); setNotice(null); setError('');
        registered.current = null;
        void load(controller.signal);
        return () => controller.abort();
      }, [id]);

      // 带版本写入；版本冲突或建议已变时重读详情并提示，客户不可见时整页换成说明。
      async function write(endpoint, body) {
        const signal = scope.current.signal;
        try {
          const result = await v2Request(path + '/' + endpoint, { method: 'POST', json: { ...body, version: version.current ?? detail.version }, signal });
          if (Number.isSafeInteger(result?.version)) version.current = result.version;
          if (!signal.aborted) setDetail(current => ({ ...current, version: result.version, customer: { ...current.customer, ...result.customer } }));
          return result;
        } catch (failure) {
          if (signal.aborted) throw failure;
          const action = crmErrorAction(failure);
          if (action === 'missing') setGone(true);
          if (action === 'refresh') await load(signal);
          throw Object.assign(failure, { handled: action });
        }
      }
      async function run(task, success) {
        if (busy) return;
        setBusy(true);
        setNotice(null);
        const signal = scope.current.signal;
        try {
          await task();
          if (signal.aborted) return;
          setEditor(null);
          setNotice({ text: success });
          onChanged?.();
          await load(signal);
        } catch (failure) {
          if (signal.aborted) return;
          if (failure.handled === 'refresh') { setEditor(null); setNotice({ error: true, text: failure.message }); return; }
          throw failure;
        } finally {
          if (!signal.aborted) setBusy(false);
        }
      }
      const decide = (suggestion, decision, fields = {}) => write('crm/suggestion', { signature: suggestion.signature, decision, ...fields });
      async function save(type, data) {
        if (data.openDeal) return setEditor({ type: 'deal' });
        const suggestion = editor?.suggestion;
        await run(async () => {
          if (type !== 'deal') return write(data.endpoint, data.body);
          // 从 AI 建议发起的成交带上建议签名，服务端在同一次登记里完成采纳
          const receipt = await write('deals', suggestion ? { ...data.body, suggestionSignature: suggestion.signature } : data.body);
          if (suggestion) {
            registered.current = { signature: suggestion.signature, dealId: receipt.deal.id };
            // 旧服务端不认签名时（没有 suggestionResolved 字段）才补一次采纳；建议已被清掉就不补。
            // 成交已入账后，采纳失败也按成功处理，避免销售以为没存上而重复登记。
            if (receipt.suggestionResolved === undefined && receipt.customer?.aiPendingSuggestion?.signature === suggestion.signature) {
              try { await decide(suggestion, 'accept', { dealId: receipt.deal.id }); }
              catch (failure) { if (scope.current.signal.aborted) throw failure; }
            }
          }
        }, type === 'deal' ? '成交已登记' : '已保存');
      }
      function accept(suggestion) {
        if (suggestion.type === 'sleeping') return setEditor({ type: 'wake', suggestion });
        if (suggestion.type === 'won' && registered.current?.signature !== suggestion.signature) return setEditor({ type: 'deal', suggestion });
        const fields = suggestion.type === 'won' ? { dealId: registered.current.dealId } : {};
        void run(() => decide(suggestion, 'accept', fields), '已采纳').catch(failure => setNotice({ error: true, text: failure.message }));
      }
      const dismiss = suggestion => void run(() => decide(suggestion, 'dismiss'), '已忽略')
        .catch(failure => setNotice({ error: true, text: failure.message }));

      if (gone) return h('section', { className: 'sales-soft-card', 'aria-label': '客户状态' },
        caption('客户不存在或已不在你可查看的范围内。请关闭详情后刷新列表。', { role: 'alert' }));
      if (!detail) return h('section', { className: 'sales-section', 'aria-label': '客户状态' },
        error ? h(Fragment, null, caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          quietButton('重试', { onClick: () => void load() }))
          : caption('正在读取新版跟进状态…', { role: 'status' }));
      const card = detail.customer;
      const bucket = card.actionBucket;
      const suggestions = [card.aiPendingSuggestion, card.gradeSuggestion].filter(Boolean);
      const blocked = crmPlanBlocked(card);
      const edit = (type, label) => canEdit && quietButton(label, { disabled: busy || (type === 'plan' && Boolean(blocked)),
        'aria-label': label === '改' ? '修改' + ({ stage: '阶段', plan: '跟进计划', grade: '评级', tags: '标签' })[type] : undefined,
        onClick: () => setEditor({ type }) });
      const row = (label, value, action) => h('div', { className: 'sales-setting-row', key: label },
        h('div', { className: 'sales-setting-label' }, h('span', { className: 'sales-setting-copy' }, label)),
        h('div', { className: 'sales-detail-value' }, value, action));
      const tags = (card.tags || []).map(tag => crmTagCaption(tag.kind) + ' · ' + tag.value).join('，');
      return h('section', { className: 'sales-v2-status', 'aria-label': '客户状态' },
        h('div', { className: 'sales-actions' }, h('span', { className: 'sales-pill', 'data-tone': crmBucketTone[bucket.bucket] || '' },
          crmBuckets[bucket.bucket] || '待确认'), crmGradeLabel(card.grade?.grade), ...crmGradeMarks(card.grade), h('span', { className: 'sales-label' },
          [crmStages[card.stage], detail.evidenceCoverage === 'none' && '暂无聊天记录，判断仅供参考'].filter(Boolean).join(' · '))),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        ...suggestions.map(suggestion => h('section', { key: suggestion.type, className: 'sales-soft-card sales-ai-card', 'aria-label': 'AI 建议' },
          h('div', { className: 'sales-actions' }, pill(h(Fragment, null, glyph('sparkle', 12), 'AI 建议'), 'blue'),
            h('strong', null, suggestion.type === 'grade' ? 'AI 建议改为 ' + suggestion.grade + ' 级' : crmStages[suggestion.type] || '待确认')),
          (suggestion.reason || !suggestion.quote) && h('p', null, crmEndReasons[suggestion.reason] || suggestion.reason || '暂无判断依据'),
          suggestion.quote && caption('“' + suggestion.quote + '”', { className: 'sales-muted sales-ai-quote' }),
          suggestion.wakeAt && caption('建议唤醒日 · ' + suggestion.wakeAt),
          !suggestion.signature && caption('建议缺少签名，暂时无法确认。'),
          canEdit && h('div', { className: 'sales-actions' },
            button('采纳', { className: 'sales-button sales-primary', disabled: busy || !suggestion.signature, onClick: () => accept(suggestion) }),
            button('忽略', { disabled: busy || !suggestion.signature, onClick: () => dismiss(suggestion) })))),
        h('div', { className: 'sales-setting-list' },
          row('阶段', crmStages[card.stage] || card.stage, edit('stage', '改')),
          row('评级', (crmGrades[card.grade?.grade] || '待评估') + (card.grade?.decayed ? ' · 已降级' : ''), edit('grade', '改')),
          canEdit && !card.terminalType && /^[SABC]$/.test(card.grade.grade) && quietButton('确认等级不变', { disabled: busy,
            onClick: () => void run(() => write('crm/confirm-grade', {}), '已确认等级').catch(failure => setNotice({ error: true, text: failure.message })) }),
          row('待办分组', (crmBuckets[bucket.bucket] || '—') + ' · ' + (crmReasons[bucket.reason] || bucket.reason || '')),
          card.stage === 'sleeping' ? row('唤醒日', card.wakeAt || '未安排')
            : row('下次跟进日', card.nextFollowAt ? card.nextFollowAt + '（' + crmDue(card.nextFollowAt) + '）' : '未安排'),
          row('下一步', card.nextStep?.trim() || '未安排', edit('plan', '改')),
          row('标签', tags || '—', edit('tags', '改')),
          card.terminalReason && row('结案原因', crmEndReasons[card.terminalReason] || crmLegacyEnd[card.terminalReason] || card.terminalReason),
          card.contactRestricted && row('联系许可', '限制联系')),
        blocked && canEdit && caption(blocked),
        canEdit && !editor && card.terminalType !== 'won' && h('div', { className: 'sales-actions' },
          button('登记成交', { className: 'sales-button sales-primary', disabled: busy, onClick: () => setEditor({ type: 'deal' }) })),
        editor && h(CrmEditor, { key: editor.type, type: editor.type, card, suggestion: editor.suggestion, busy,
          onSave: save, onCancel: () => setEditor(null) }),
        h('details', { className: 'sales-disclosure', open: true }, h('summary', null, '最近动态'),
          (card.events || []).length ? h('ol', { className: 'sales-events' }, ...card.events.slice(0, 20).map((event, index) =>
            h('li', { key: event.at + ':' + index },
              h('div', { className: 'sales-event-head' },
                h('strong', null, (crmEventNames[event.type] || (/[\u3400-\u9fff]/.test(event.type) ? event.type : '客户动态')) +
                  (event.actor ? ' · ' + event.actor : '')),
                h('time', { className: 'sales-muted' }, crmStamp(event.at))),
              h('p', null, event.text || '未记录内容')))) : caption('暂无动态。')),
        /^WECOM-[a-f0-9]{24}$/.test(id) && h(CrmEvidence, { id }),
        h(CrmHandoff, { id, version: detail.version, won: canEdit && card.terminalType === 'won', onVersion: () => load() }));
    }
