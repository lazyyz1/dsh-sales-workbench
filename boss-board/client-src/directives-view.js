    const directiveStates = { draft:'草稿待确认', dispatched:'已下发待接收', accepted:'销售处理中',
      completed:'已完成', cancelled:'已取消' };
    const directiveRoot = '/api/boss-board/v1/directives';
    const DIRECTIVE_BATCH_MAX = 5;
    const batchRetryHint = '有拟稿结果尚未核对，请先点击「原键安全重试」，避免重复生成草稿。';
    function batchSignature(key, payload) {
      return JSON.stringify([key, payload.assigneePersonId, payload.contextKind, payload.contextId,
        payload.actionType, payload.title.trim(), payload.instruction.trim(), payload.dueAt]);
    }
    const DIRECTIVE_TEMPLATES = [
      { id:'yesterday-unuploaded', label:'核实昨日未上传', actionType:'internal_check',
        title:'核实昨日新客实际跟进并补传材料',
        instruction:'请核对近两日企微实际沟通进展，若已有有效沟通请补传聊天截图或录音；如确属加错或非购买目的请在客户卡标注「本次无需上传」。' },
      { id:'sa-focus-push', label:'S/A 重点客推进', actionType:'customer_followup',
        title:'跟进 S/A 重点客当前卡点并反馈下一步',
        instruction:'该客户近期无新依据，请核实当前顾虑（预算、决策人或时间安排），推进明确下一步并在交办中填写具体回执。' },
      { id:'schedule-check', label:'核实开班档期与意向', actionType:'customer_followup',
        title:'核实开班档期与参训人数确认',
        instruction:'请与客户确认近期开班档期和实际参训人数，严禁私自承诺折扣或赠送名额，核实后回传确认结果。' },
      { id:'dnd-internal-review', label:'勿扰客户内部复盘', actionType:'internal_check',
        title:'内部核查历史沟通记录（严禁对外联系）',
        instruction:'仅在工作台内部复盘历史材料与拒绝原因，确认归档信息完整，绝对禁止主动发微信或打电话联系客户。' },
    ];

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

    function directiveTemplateBar(selectedId, disabled, onApply) {
      return h('div', { className:'bb-tpl-bar', role:'group', 'aria-label':'快捷交办模板' },
        ...DIRECTIVE_TEMPLATES.map(tpl => h('button', {
          key:tpl.id, type:'button', className:'bb-tpl-chip', disabled,
          'data-selected':selectedId === tpl.id ? 'true' : undefined,
          onClick:() => onApply(tpl),
        }, tpl.label)));
    }

    function extractBatchCustomers(turns, assignees) {
      const byName = new Map();
      for (const person of assignees || []) {
        const key = (person.name || '').trim();
        if (!key) continue;
        byName.set(key, byName.has(key) ? null : person.personId);
      }
      const seen = new Map();
      const list = Array.isArray(turns) ? turns : [];
      for (let i = list.length - 1; i >= 0; i--) {
        const cards = list[i]?.payload?.cards;
        if (!Array.isArray(cards)) continue;
        for (const card of cards) {
          if (card?.toolId !== 'sales.customers.search.v1' || !Array.isArray(card.data?.items)) continue;
          for (const row of card.data.items) {
            if (!row?.customerId || seen.has(row.customerId)) continue;
            const matchedAssigneeId = byName.get((row.ownerName || '').trim()) || '';
            seen.set(row.customerId, {
              customerId:row.customerId,
              displayName:row.displayName || '未命名客户',
              organization:row.organization || '',
              grade:row.grade || null,
              ownerName:row.ownerName || '',
              fullDnd:row.fullDnd === true,
              contactRestricted:row.contactRestricted === true,
              matchedAssigneeId,
            });
          }
        }
      }
      return [...seen.values()];
    }

    function DirectiveComposer({ assignees, busy, submit }) {
      const [tplId, setTplId] = useState('');
      const [form, set] = useState({ assigneePersonId:'', actionType:'internal_check', title:'', instruction:'', due:'' });
      const select = key => ({ disabled:busy, value:form[key], onChange:e => set({ ...form, [key]:e.target.value }) });
      const valid = form.assigneePersonId && form.title.trim() && form.instruction.trim();
      const applyTemplate = tpl => {
        setTplId(tpl.id);
        set(old => ({ ...old, actionType:tpl.actionType, title:tpl.title, instruction:tpl.instruction }));
      };
      return h('form', { className:'bb-directive', onSubmit:e => {
        e.preventDefault();
        if (!valid || busy) return;
        const { due, ...fields } = form;
        submit({ ...fields, dueAt:due ? Date.parse(due) : null });
      } },
        directiveTemplateBar(tplId, busy, applyTemplate),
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

    function DirectiveBatchComposer({ assignees, customers, busy, batchEntries, onRunBatch, onRetryEntry, onClearBatch }) {
      const hasCustomers = customers.length > 0;
      const [source, setSource] = useState(() => hasCustomers ? 'customers' : 'sales');
      const [tplId, setTplId] = useState(DIRECTIVE_TEMPLATES[0].id);
      const [form, set] = useState({
        actionType:DIRECTIVE_TEMPLATES[0].actionType,
        title:DIRECTIVE_TEMPLATES[0].title,
        instruction:DIRECTIVE_TEMPLATES[0].instruction,
        due:'',
      });
      const [selected, setSelected] = useState([]);
      const [assigneeOverrides, setAssigneeOverrides] = useState({});
      const effectiveSource = source === 'customers' && !hasCustomers ? 'sales' : source;
      const assigneeById = new Map((assignees || []).map(a => [a.personId, a.name || '未命名']));

      const targets = effectiveSource === 'customers'
        ? customers.map(c => ({
            key:'cust:' + c.customerId,
            label:c.displayName + (c.organization ? ' · ' + c.organization : ''),
            assigneePersonId:assigneeOverrides[c.customerId] ?? c.matchedAssigneeId ?? '',
            ownerName:c.ownerName,
            grade:c.grade,
            contextKind:'sales.customer',
            contextId:c.customerId,
            fullDnd:c.fullDnd,
            contactRestricted:c.contactRestricted,
          }))
        : (assignees || []).map(p => ({
            key:'sales:' + p.personId,
            label:(p.name || '未命名') + ' · ' + p.personId.slice(-6),
            assigneePersonId:p.personId,
            ownerName:p.name || '未命名',
            grade:null,
            contextKind:null,
            contextId:null,
            fullDnd:false,
            contactRestricted:false,
          }));

      const targetMap = new Map(targets.map(t => [t.key, t]));
      const activeSelected = selected.filter(key => targetMap.has(key)).slice(0, DIRECTIVE_BATCH_MAX);
      const selectedTargets = activeSelected.map(key => targetMap.get(key));
      const dndBlocked = form.actionType === 'customer_followup' && selectedTargets.some(t => t.fullDnd);
      const missingAssignee = selectedTargets.some(t => !t.assigneePersonId);
      const overlapsUnknown = selectedTargets.some(target => batchEntries.some(entry =>
        entry.state === 'unknown' && entry.signature === batchSignature(target.key, buildPayload(target))));
      const valid = !busy && !overlapsUnknown && activeSelected.length > 0 && activeSelected.length <= DIRECTIVE_BATCH_MAX &&
        form.title.trim() && form.instruction.trim() && !dndBlocked && !missingAssignee;

      function applyTemplate(tpl) {
        setTplId(tpl.id);
        set(old => ({ ...old, actionType:tpl.actionType, title:tpl.title, instruction:tpl.instruction }));
      }
      function toggleTarget(key, checked) {
        setSelected(old => {
          const validOld = old.filter(k => targetMap.has(k));
          if (checked) return validOld.includes(key) || validOld.length >= DIRECTIVE_BATCH_MAX ? validOld : [...validOld, key];
          return validOld.filter(k => k !== key);
        });
      }
      function buildPayload(target) {
        const payload = {
          assigneePersonId:target.assigneePersonId,
          actionType:form.actionType,
          title:form.title.trim(),
          instruction:form.instruction.trim(),
          dueAt:form.due ? Date.parse(form.due) : null,
        };
        if (target.contextKind && target.contextId) {
          payload.contextKind = target.contextKind;
          payload.contextId = target.contextId;
        }
        return payload;
      }
      function submitBatch(e) {
        e.preventDefault();
        if (!valid) return;
        const plan = selectedTargets.map(target => ({
          key:target.key,
          label:target.label,
          assigneeName:assigneeById.get(target.assigneePersonId) || target.ownerName || '未命名',
          fullDnd:target.fullDnd,
          payload:buildPayload(target),
        }));
        onRunBatch(plan);
      }

      const stateLabels = {
        pending:['待执行', 'indigo'], running:['提交中…', 'blue'], ok:['草稿已生成', 'green'],
        failed:['已阻断', 'red'], unknown:['结果不明', 'orange'], stopped:['已中止', 'orange'],
      };
      const okCount = batchEntries.filter(x => x.state === 'ok').length;
      const failCount = batchEntries.filter(x => x.state === 'failed' || x.state === 'stopped').length;
      const unkCount = batchEntries.filter(x => x.state === 'unknown').length;

      return h('form', { className:'bb-directive bb-batch-form', onSubmit:submitBatch },
        h('div', { className:'bb-batch-rule' },
          '单批最多选 ', DIRECTIVE_BATCH_MAX, ' 项，逐条独立拟稿并绑定独立幂等键，仅生成待确认草稿；全面勿扰客户仅限内部核查，且必须在下方逐卡单独勾选确认，禁止批量确认。'),
        h('div', { className:'bb-brain-row' },
          h('div', { className:'bb-batch-tabs', role:'group', 'aria-label':'批量目标来源' },
            h('button', { type:'button', className:'bb-batch-tab', 'aria-pressed':effectiveSource === 'sales',
              disabled:busy, onClick:() => { setSource('sales'); setSelected([]); } }, '按销售（≤5）'),
            h('button', { type:'button', className:'bb-batch-tab', 'aria-pressed':effectiveSource === 'customers',
              disabled:busy || !hasCustomers, onClick:() => { setSource('customers'); setSelected([]); } },
              '按检索客户（' + customers.length + '）')),
          h('span', { className:'bb-pill bb-num', 'data-tone':'blue' }, '已选 ' + activeSelected.length + ' / ' + DIRECTIVE_BATCH_MAX)),
        directiveTemplateBar(tplId, busy, applyTemplate),
        h('label', null, '任务类型', h('select', { disabled:busy, value:form.actionType,
          onChange:e => set({ ...form, actionType:e.target.value }) },
          h('option', { value:'internal_check' }, '仅限内部核查'),
          h('option', { value:'customer_followup' }, '客户跟进'))),
        directiveFields(form, set, busy),
        h('div', { className:'bb-batch-list', role:'group', 'aria-label':'勾选批量拟稿目标' },
          !targets.length && h('small', null, effectiveSource === 'customers'
            ? '先在左侧向大脑检索客户后可在此勾选批量拟稿。' : '暂无可选销售'),
          ...targets.map(target => {
            const checked = activeSelected.includes(target.key);
            const capDisabled = busy || (!checked && activeSelected.length >= DIRECTIVE_BATCH_MAX);
            return h('div', { key:target.key, className:'bb-batch-target',
              'data-selected':checked ? 'true' : undefined, 'data-dnd':target.fullDnd ? 'true' : undefined },
              h('input', { type:'checkbox', checked, disabled:capDisabled,
                'aria-label':'选择 ' + target.label,
                onChange:e => toggleTarget(target.key, e.target.checked) }),
              h('div', { className:'bb-batch-main' },
                h('div', { className:'bb-brain-row' },
                  h('strong', null, target.label),
                  target.grade && h('span', { className:'bb-pill', 'data-grade':target.grade }, target.grade + ' 级'),
                  target.fullDnd && h('span', { className:'bb-pill', 'data-tone':'red' }, '全面勿扰'),
                  !target.fullDnd && target.contactRestricted && h('span', { className:'bb-pill', 'data-tone':'orange' }, '联系受限')),
                target.contextKind === 'sales.customer' && !target.assigneePersonId &&
                  h('select', { disabled:busy, 'aria-label':'为 ' + target.label + ' 选择执行人', value:'',
                    onChange:e => setAssigneeOverrides(old => ({ ...old, [target.contextId]:e.target.value })) },
                    h('option', { value:'' }, '请核对并选择主责销售'),
                    ...(assignees || []).map(p => h('option', { key:p.personId, value:p.personId },
                      (p.name || '未命名') + ' · ' + p.personId.slice(-6)))),
                target.fullDnd && h('small', { className:'bb-directive-alert' }, '全面勿扰仅限内部核查，确认下发须逐户单勾')));
          })),
        dndBlocked && h('div', { role:'alert', className:'bb-directive-alert' },
          '已选目标含全面勿扰客户，禁止「客户跟进」，请切换为「仅限内部核查」或取消勾选勿扰客户。'),
        overlapsUnknown && h('div', { role:'alert', className:'bb-directive-alert' }, batchRetryHint),
        missingAssignee && h('div', { role:'alert', className:'bb-directive-alert' }, '请为所选客户确认负责销售后再拟稿。'),
        h('div', { className:'bb-brain-row' },
          h('button', { type:'submit', disabled:!valid, className:'bb-btn bb-brain-new' },
            '受控生成 ' + activeSelected.length + ' 条草稿'),
          batchEntries.length > 0 && directiveButton('清空进度', onClearBatch, busy || unkCount > 0)),
        batchEntries.length > 0 && h('div', { className:'bb-batch-progress', role:'status' },
          h('div', { className:'bb-brain-row' },
            h('strong', null, '批量拟稿进度'),
            h('span', { className:'bb-pill bb-num', 'data-tone':unkCount || failCount ? 'orange' : 'green' },
              '成功 ' + okCount + ' · 阻断 ' + failCount + ' · 待核 ' + unkCount)),
          ...batchEntries.map(entry => {
            const [label, tone] = stateLabels[entry.state] || ['待处理', 'blue'];
            const canRetry = !busy && (entry.state === 'unknown' || entry.state === 'failed' || entry.state === 'stopped');
            const retryPayload = entry.state === 'unknown' ? entry.payload : {
              ...entry.payload,
              actionType:form.actionType,
              title:form.title.trim() || entry.payload.title,
              instruction:form.instruction.trim() || entry.payload.instruction,
              dueAt:form.due ? Date.parse(form.due) : entry.payload.dueAt,
            };
            return h('div', { key:entry.idempotencyKey, className:'bb-batch-item', 'data-state':entry.state },
              h('div', null,
                h('div', { className:'bb-brain-row' },
                  h('strong', null, entry.label),
                  h('span', { className:'bb-pill', 'data-tone':tone }, label)),
                entry.state === 'unknown' && h('div', null, entry.payload.title),
                entry.message && h('div', null, entry.message),
                h('div', { className:'bb-batch-idem' }, '幂等键 ' + entry.idempotencyKey.slice(0, 14))),
              canRetry && directiveButton(
                entry.state === 'unknown' ? '原键安全重试' : '单条重试',
                () => onRetryEntry(entry.idempotencyKey, retryPayload),
                busy,
                entry.state === 'unknown'));
          })));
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
      const [composeMode, setComposeMode] = useState(''); // '' | 'single' | 'batch'
      const [expanded, setExpanded] = useState(false);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [batchEntries, setBatchEntries] = useState([]);
      const scope = useRef(null);
      const opKeys = useRef(new Map());
      const batchRef = useRef([]);

      function setBatch(next) {
        batchRef.current = next;
        setBatchEntries(next);
      }
      function clearBatch() {
        const active = scope.current;
        if (!active || active.busy) return;
        if (active.locks.size) return setError(batchRetryHint);
        setError('');
        setBatch([]);
      }
      function updateBatchEntry(entry, patch) {
        const next = batchRef.current.map(row => row.idempotencyKey === entry.idempotencyKey ? { ...row, ...patch } : row);
        setBatch(next);
      }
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
      function keyForOperation(opKey, signature) {
        const existing = opKeys.current.get(opKey);
        if (existing?.signature === signature) return existing.idempotencyKey;
        const idempotencyKey = crypto.randomUUID();
        opKeys.current.set(opKey, { signature, idempotencyKey });
        return idempotencyKey;
      }
      async function run(path = '', method = 'GET', fields) {
        const active = scope.current;
        if (!active || active.busy) return;
        active.busy = true;
        if (!fields) active.duringRead = [];
        setBusy(true);
        setError('');
        const opKey = method + ':' + path;
        try {
          let body;
          if (fields) {
            if (path === '/draft' && active.locks.has(batchSignature('sales:' + fields.assigneePersonId, fields)))
              return setError(batchRetryHint);
            const signature = JSON.stringify([method,path,fields]);
            body = { ...fields, idempotencyKey:keyForOperation(opKey, signature) };
          }
          const data = await brain.requestDirective(path, method, body);
          if (scope.current !== active) return;
          if (!fields) setItems(mergeDrafts(data.items.filter(item => /^DIR-[0-9a-f]{24}$/.test(item.id)), active.duringRead));
          else {
            const item = data.directive;
            setItems(old => [item, ...old.filter(d => d.id !== item.id)]);
            opKeys.current.delete(opKey);
            if (path === '/draft') setComposeMode('');
            setFilter('全部');
          }
        } catch (err) {
          if (scope.current !== active) return;
          if ([401,403,404].includes(err.status)) {
            setItems([]);
            opKeys.current.clear();
            // 交办入口的 404 不代表登录会话已切换，不能丢掉其他待核原键。
            setBatch([...active.locks.values()]);
          }
          setError(err.status && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '无法确认操作结果，请刷新交办列表。');
        } finally {
          if (scope.current === active) { active.busy = false; active.duringRead = null; setBusy(false); }
        }
      }

      async function executeBatchEntry(active, entry) {
        // 发出时即保留原请求，切走标签页再回来也只能按原键核对。
        active.locks.set(entry.signature, { ...entry, state:'unknown', message:batchRetryHint });
        updateBatchEntry(entry, { state:'running', message:'正在生成待确认草稿…', errorCode:null });
        try {
          const data = await brain.requestDirective('/draft', 'POST', {
            ...entry.payload,
            idempotencyKey:entry.idempotencyKey,
          });
          if (scope.current !== active) return 'aborted';
          const item = data.directive;
          setItems(old => [item, ...old.filter(d => d.id !== item.id)]);
          setFilter('全部');
          active.locks.delete(entry.signature);
          updateBatchEntry(entry, { state:'ok', directiveId:item.id, errorCode:null,
            message:'草稿已生成，请在下方确认卡核对后下发。' });
          return 'ok';
        } catch (err) {
          if (scope.current !== active) return 'aborted';
          const status = err?.status;
          const code = err?.code || err?.payload?.code || null;
          const msg = status && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '';
          if ([401,403,404].includes(status)) {
            setItems([]);
            opKeys.current.clear();
            const authMsg = msg || '登录或权限已失效，批量拟稿已中止。';
            setError(authMsg);
            if (entry.state !== 'unknown') active.locks.delete(entry.signature);
            updateBatchEntry(entry, { state:entry.state === 'unknown' ? 'unknown' : 'stopped', errorCode:code, message:authMsg });
            return 'auth_stop';
          }
          const rejected = status >= 400 && status < 500 && status !== 408;
          if (rejected) active.locks.delete(entry.signature);
          if (status === 429) {
            const limitMsg = msg || '触发服务端拟稿限流或待确认草稿上限，已暂停剩余项。';
            setError(limitMsg);
            updateBatchEntry(entry, { state:'failed', errorCode:code, message:limitMsg });
            return 'rate_stop';
          }
          if (rejected) {
            updateBatchEntry(entry, { state:'failed', errorCode:code,
              message:msg || '该客户当前业务校验未通过，不影响其余项。' });
            return 'failed';
          }
          // Network, 408 or 5xx error: outcome is unknown. Lock the original idempotencyKey & payload.
          updateBatchEntry(entry, { state:'unknown', errorCode:code,
            message:'网络或服务超时结果不明，已锁定原幂等键，请点击「原键安全重试」避免重复建草稿。' });
          return 'unknown';
        }
      }

      async function runBatch(plan) {
        const active = scope.current;
        if (!active || active.busy || !Array.isArray(plan) || !plan.length || plan.length > DIRECTIVE_BATCH_MAX) return;
        active.busy = true;
        setBusy(true);
        setError('');
        const entries = plan.map(item => {
          const signature = batchSignature(item.key, item.payload);
          const locked = active.locks.get(signature);
          if (locked) return locked;
          return { ...item, signature, idempotencyKey:crypto.randomUUID(), state:'pending',
            directiveId:null, errorCode:null, message:'等待逐条生成草稿…' };
        });
        // 新批次不得覆盖尚未核对的其他目标或同一目标的其他内容。
        setBatch([...active.locks.values()].filter(row => !entries.includes(row)).concat(entries));
        try {
          for (let i = 0; i < entries.length; i++) {
            if (scope.current !== active) break;
            const outcome = await executeBatchEntry(active, entries[i]);
            if (outcome === 'aborted') break;
            if (outcome === 'auth_stop' || outcome === 'rate_stop') {
              const reason = outcome === 'auth_stop'
                ? '身份或权限已变化，未执行此项。' : '已触发服务端限流或草稿上限，此项已暂停。';
              const next = batchRef.current.map(item => item.state === 'pending'
                ? { ...item, state:'stopped', message:reason } : item);
              setBatch(next);
              break;
            }
          }
        } finally {
          if (scope.current === active) { active.busy = false; setBusy(false); }
        }
      }

      async function retryBatchEntry(idempotencyKey, nextPayload) {
        const active = scope.current;
        if (!active || active.busy) return;
        const current = batchRef.current.find(e => e.idempotencyKey === idempotencyKey);
        if (!current || !['unknown','failed','stopped'].includes(current.state)) return;
        active.busy = true;
        setBusy(true);
        setError('');
        try {
          // Unknown outcome MUST reuse the exact original payload & idempotencyKey.
          let target = current;
          if (current.state !== 'unknown' && nextPayload) {
            const nextSig = batchSignature(current.key, nextPayload);
            if (active.locks.has(nextSig)) return setError(batchRetryHint);
            if (nextSig !== current.signature) {
              target = { ...current, payload:nextPayload, signature:nextSig, idempotencyKey:crypto.randomUUID() };
              updateBatchEntry(current, { payload:target.payload, signature:target.signature,
                idempotencyKey:target.idempotencyKey });
            }
          }
          await executeBatchEntry(active, target);
        } finally {
          if (scope.current === active) { active.busy = false; setBusy(false); }
        }
      }

      useEffect(() => {
        if (!enabled) return;
        const locks = brain.batchLocks ?? new Map();
        scope.current = { locks };
        setBatch([...locks.values()]);
        const detach = brain.attachDraftSync?.(syncDrafts);
        run();
        return () => { detach?.(); scope.current = null; opKeys.current.clear(); batchRef.current = []; setBatchEntries([]); setComposeMode(''); };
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
      const batchCustomers = extractBatchCustomers(brain.chat?.turns, brain.meta.assignees);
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
              directiveButton(composeMode === 'single' ? '收起表单' : '＋ 起草交办',
                () => setComposeMode(m => m === 'single' ? '' : 'single'), busy, true),
              directiveButton(composeMode === 'batch' ? '收起批量' : '批量拟稿',
                () => setComposeMode(m => m === 'batch' ? '' : 'batch'), busy)),
            error && h('div', { role:'alert', className:'bb-directive-alert' }, error),
            composeMode === 'single' && h(DirectiveComposer, {
              assignees:brain.meta.assignees || [], busy, submit:body => run('/draft','POST',body),
            }),
            composeMode === 'batch' && h(DirectiveBatchComposer, {
              assignees:brain.meta.assignees || [], customers:batchCustomers, busy,
              batchEntries, onRunBatch:runBatch, onRetryEntry:retryBatchEntry, onClearBatch:clearBatch,
            }),
            !visible.length && h('small', null, busy ? '正在读取…' : '暂无交办'),
            ...visible.map(card)))
      };
    }
