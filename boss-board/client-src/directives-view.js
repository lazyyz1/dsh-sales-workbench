    const directiveStates = { draft:'草稿待确认', dispatched:'已下发待接收', accepted:'销售处理中',
      completed:'已完成', cancelled:'已取消' };
    const directiveRoot = '/api/boss-board/v1/directives';

    function dueInput(at) {
      if (!at) return '';
      const date = new Date(at);
      return Number.isFinite(date.getTime()) ? new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0,16) : '';
    }

    function directiveFields(values, set, disabled) {
      const field = (key, title, props, tag = 'input') => h('label', null, title,
        h(tag, { ...props, disabled, value:values[key], onChange:e => set({ ...values, [key]:e.target.value }) }));
      return h(Fragment, null,
        field('title', '标题', { required:true, maxLength:120 }),
        field('instruction', '具体要求', { required:true, maxLength:2000, rows:3 }, 'textarea'),
        field('due', '截止时间（本地时间，可选）', { type:'datetime-local' }));
    }

    function directiveButton(title, onClick, disabled, primary = false) {
      return h('button', { className:'bb-btn' + (primary ? ' bb-brain-new' : ''), type:'button', disabled, onClick }, title);
    }

    function directivePills({ draftCount, overdueCount }) {
      return h(Fragment, null,
        draftCount > 0 && h('span', { className:'bb-pill bb-num', 'data-tone':'indigo' }, '待确认 ' + draftCount),
        overdueCount > 0 && h('span', { className:'bb-pill bb-num', 'data-tone':'red' }, '逾期 ' + overdueCount));
    }

    function DirectiveComposer({ assignees, busy, submit }) {
      const [form, set] = useState({ assigneePersonId:'', actionType:'internal_check', title:'', instruction:'', due:'' });
      const select = key => ({ disabled:busy, value:form[key], onChange:e => set({ ...form, [key]:e.target.value }) });
      const valid = form.assigneePersonId && form.title.trim() && form.instruction.trim();
      return h('form', { className:'bb-directive', onSubmit:e => {
        e.preventDefault();
        if (!valid || busy) return;
        const { due, ...fields } = form;
        submit({ ...fields, dueAt:due ? Date.parse(due) : null });
      } },
        h('label', null, '执行人', h('select', select('assigneePersonId'),
          h('option', { value:'' }, '请选择销售'),
          ...assignees.map(({ personId, name }) => h('option', { key:personId, value:personId },
            (name || '未命名') + ' · ' + personId.slice(-6))))),
        h('label', null, '任务类型', h('select', select('actionType'),
          h('option', { value:'internal_check' }, '仅限内部核查'),
          h('option', { value:'customer_followup' }, '客户跟进'))),
        directiveFields(form, set, busy),
        h('button', { type:'submit', disabled:busy || !valid, className:'bb-btn bb-brain-new' }, '生成草稿'));
    }

    function DirectiveCard({ item, busy, save, onNavigate }) {
      const { status, title, instruction, dueAt, restrictionSnapshot, contextId } = item;
      const draft = status === 'draft';
      const fullDnd = restrictionSnapshot?.fullDnd === true;
      const internal = item.actionType === 'internal_check';
      const [ack, setAck] = useState(false);
      const [form, set] = useState({ title, instruction, due:dueInput(dueAt) });
      const changed = title !== form.title || instruction !== form.instruction || dueInput(dueAt) !== form.due;
      const edit = () => save(item, 'edit', { title:form.title, instruction:form.instruction,
        ...(form.due !== dueInput(dueAt) && { dueAt:form.due ? Date.parse(form.due) : null }) });
      const blocked = busy || changed || (fullDnd && (!ack || !internal));
      const confirm = () => {
        if (!blocked) save(item, 'confirm', fullDnd ? { ackContactRestricted:true } : {});
      };
      // The boss can inspect the file even when the sales action has no outreach link.
      const query = '?customer=' + encodeURIComponent(contextId || '');
      const link = { target:'sales.customer', ref:contextId, label:item.contextLabel || '查看客户档案',
        webHref:'/sales/team' + query, harnessHash:'#sales-mine' + query };
      return h('article', { className:'bb-directive', 'data-status':status, 'data-overdue':item.overdue ? 'true' : undefined },
        h('div', { className:'bb-brain-row' },
          h('strong', null, directiveStates[status]),
          item.deliveryStatus === 'unmapped' && h('span', null, '站内已达，飞书未绑定'),
          item.deliveryStatus === 'unknown' && h('span', null, '飞书送达结果未知，已停止自动重发'),
          item.overdue && h('strong', { className:'bb-directive-alert' }, '已逾期'),
          h('span', { className:'bb-pill', 'data-tone':internal ? 'red' : 'blue' }, internal ? '仅限内部核查' : '客户跟进')),
        h('div', { className:'bb-brain-row' }, '执行人 · ' + (item.assigneeName || '姓名不可用'),
          item.contextKind === 'sales.customer' && brainLink(link) &&
            directiveButton(link.label, () => onNavigate(link), busy)),
        fullDnd && h('strong', { role:'alert', className:'bb-directive-alert' }, '该客户为全面勿扰，仅限内部核查，禁止对外联系'),
        !fullDnd && restrictionSnapshot?.blockedChannels?.includes('phone') && h('strong', { className:'bb-directive-alert' }, '禁止电话联系'),
        draft ? directiveFields(form, set, busy) : h(Fragment, null,
          h('strong', null, title), h('div', { className:'bb-directive-text' }, instruction),
          dueAt && h('small', null, '截止 ' + new Date(dueAt).toLocaleString('zh-CN'))),
        draft && fullDnd && h('label', { className:'bb-directive-ack' },
          h('input', { type:'checkbox', checked:ack, disabled:busy, onChange:e => setAck(e.target.checked) }),
          '确认仅下发内部核查任务'),
        status === 'completed' && h('div', { className:'bb-directive-receipt' }, '销售回执 · ' + item.receiptText),
        ['draft','dispatched','accepted'].includes(status) && h('div', { className:'bb-brain-row' },
          draft && changed && directiveButton('保存修改', edit, busy || !form.title.trim() || !form.instruction.trim(), true),
          draft && directiveButton('确认下发', confirm, blocked, !changed),
          directiveButton(draft ? '取消草稿' : '撤回指令', () => save(item, 'cancel'), busy)));
    }

    function useDirectives(brain, enabled, onNavigate) {
      const [items, setItems] = useState([]);
      const [filter, setFilter] = useState('全部');
      const [compose, setCompose] = useState(false);
      const [expanded, setExpanded] = useState(false);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const scope = useRef(null);
      const retry = useRef(null);
      function syncDrafts(drafts) {
        const active = scope.current;
        if (!active) return;
        const fresh = drafts.filter(d => /^DIR-[0-9a-f]{24}$/.test(d?.id) && d.status === 'draft' && d.confirmedAt == null);
        if (!fresh.length) return;
        active.duringRead?.push(...fresh);
        setItems(old => mergeDrafts(old, fresh));
        setFilter('全部');
      }
      function mergeDrafts(items, drafts) {
        const byId = new Map(drafts.map(d => [d.id, d]));
        for (const item of items) {
          if (!byId.has(item.id) || byId.get(item.id).version <= item.version) byId.set(item.id, item);
        }
        return [...byId.values()];
      }
      async function run(path = '', method = 'GET', fields) {
        const active = scope.current;
        if (!active || active.busy) return;
        active.busy = true;
        if (!fields) active.duringRead = [];
        setBusy(true);
        setError('');
        try {
          let body;
          if (fields) {
            const signature = JSON.stringify([method,path,fields]);
            if (retry.current?.signature !== signature) retry.current = { signature, idempotencyKey:crypto.randomUUID() };
            body = { ...fields, idempotencyKey:retry.current.idempotencyKey };
          }
          const data = await brain.requestDirective(path, method, body);
          if (scope.current !== active) return;
          if (!fields) setItems(mergeDrafts(data.items.filter(item => /^DIR-[0-9a-f]{24}$/.test(item.id)), active.duringRead));
          else {
            const item = data.directive;
            setItems(old => [item, ...old.filter(d => d.id !== item.id)]);
            retry.current = null;
            if (path === '/draft') setCompose(false);
            setFilter('全部');
          }
        } catch (err) {
          if (scope.current !== active) return;
          if ([401,403,404].includes(err.status)) setItems([]);
          setError(err.status && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '无法确认操作结果，请刷新交办列表。');
        } finally {
          if (scope.current === active) { active.busy = false; active.duringRead = null; setBusy(false); }
        }
      }
      useEffect(() => {
        if (!enabled) return;
        scope.current = {};
        const detach = brain.attachDraftSync?.(syncDrafts);
        run();
        return () => { detach?.(); scope.current = null; retry.current = null; };
      }, [enabled, brain.meta.contextId]);
      if (!enabled) return {};
      function save(item, action, fields) {
        if (!/^DIR-[0-9a-f]{24}$/.test(item.id)) return;
        const edit = action === 'edit';
        return run('/' + item.id + (edit ? '' : '/' + action), edit ? 'PATCH' : 'POST',
          { expectedVersion:item.version, ...fields });
      }
      const card = item => h(DirectiveCard, { key:item.id + ':' + item.version, item, busy, save, onNavigate });
      const visible = items.filter(item => filter === '全部' || (filter === '待确认草稿' && item.status === 'draft') ||
        (filter === '进行中' && ['dispatched','accepted'].includes(item.status)) || (filter === '已完成' && item.status === 'completed'));
      const draftCount = items.filter(i => i.status === 'draft').length;
      const overdueCount = items.filter(i => i.overdue && ['dispatched','accepted'].includes(i.status)).length;
      const directiveStats = { total:items.length, draftCount, overdueCount };
      const toggleDirectives = () => setExpanded(v => !v);
      return {
        directivesOpen:expanded, toggleDirectives,
        directiveStats,
        renderDirective(ref) {
          const item = items.find(d => d.id === (ref?.id || ref));
          return item && card(item);
        },
        panel:h('aside', { className:'bb-directives', 'data-expanded':expanded },
          h('button', { type:'button', className:'bb-directive-toggle', 'aria-expanded':expanded,
            onClick:toggleDirectives }, '我下发的交办', directivePills(directiveStats), h('span', null, expanded ? '收起' : '展开')),
          h('div', { className:'bb-directive-list' },
            h('div', { className:'bb-directive-head' },
              h('strong', { className:'bb-directive-heading' }, '我下发的交办'),
              directiveButton('收起', toggleDirectives, false)),
            h('div', { className:'bb-brain-row' },
              h('select', { 'aria-label':'交办状态', value:filter, onChange:e => setFilter(e.target.value) },
                ...['全部','待确认草稿','进行中','已完成'].map(value => h('option', { key:value }, value))),
              directiveButton('刷新', () => run(), busy),
              directiveButton(compose ? '收起表单' : '＋ 起草交办', () => setCompose(!compose), busy, true)),
            error && h('div', { role:'alert', className:'bb-directive-alert' }, error),
            compose && h(DirectiveComposer, { assignees:brain.meta.assignees || [], busy, submit:body => run('/draft','POST',body) }),
            !visible.length && h('small', null, busy ? '正在读取…' : '暂无交办'),
            ...visible.map(card)))
      };
    }
