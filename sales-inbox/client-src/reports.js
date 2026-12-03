
    function CustomerMaster({ role, customers, initialId, onBack, onCustomer, configured, masterName }) {
      const [id, setId] = useState(() => customers.find(item => item.id === initialId)?.id ??
        [...customers].sort((a, b) => (Date.parse(b.chatFacts?.lastAt || b.lastChatAt) || 0) -
          (Date.parse(a.chatFacts?.lastAt || a.lastChatAt) || 0))[0]?.id ?? '');
      const [data, setData] = useState(null);
      const [fillPreview, setFillPreview] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        if (!id) return;
        const request = new AbortController();
        setError('');
        dailyRequest(role, null, request.signal, 'customer-master', id).then(result => {
          if (!request.signal.aborted) setData(result);
        }).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        return () => request.abort();
      }, [role, id, revision]);
      const customer = data?.id === id ? data : null;
      const selected = customers.find(item => item.id === id);
      async function upload() {
        setBusy(true);
        setError('');
        try {
          setData(await dailyRequest(role, { action: 'master-upload', id }));
          setFillPreview(null);
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      async function seeChanges() {
        setBusy(true);
        setError('');
        try {
          if (customer?.tableName && !customer.url && selected?.capabilities?.edit) {
            setData(await dailyRequest(role, { action: 'master-upload', id }));
          }
          setFillPreview(await dailyRequest(role, null, undefined, 'customer-fill-preview', id));
        }
        catch (error) { setError(error.message); }
        finally { setBusy(false); }
      }
      const receipt = customer?.receipt;
      const syncLabel = customer?.queued?.issue || (customer?.queued ? '已排入自动同步' : null) ||
        { unconfigured: '飞书客户主表尚未配置', 'not-uploaded': '尚未上传',
        synced: receipt?.written === false ? '已核对，无需写入' : '已上传', updated: '有更新待上传',
        'needs-review': '上次同步情况待确认', retryable: '上次未发送，可重试' }[customer?.syncState];
      return h('section', { className: 'sales-daily', 'aria-label': masterName },
        h('div', { className: 'sales-sync-head' },
          h('h2', null, masterName),
          button(role === 'manager' ? '返回团队日报' : '返回我的日报', { disabled: busy, onClick: onBack })),
        !configured && caption('飞书客户主表尚未配置，可以先查看本地客户资料。'),
        customers.length ? h('div', { className: 'sales-actions sales-master-actions' },
          h('label', null, '客户 ', h('select', { value: id, disabled: busy, onChange: event => {
            setData(null);
            setFillPreview(null);
            setId(event.target.value);
          } }, ...customers.map(item => h('option', { key: item.id, value: item.id },
            item.name + ((item.owner?.name || (typeof item.owner === 'string' && item.owner)) ?
              ' · ' + (item.owner.name || item.owner) : ''))))),
          configured && selected?.capabilities?.edit && button(busy ? '正在上传…' : '手动上传飞书', { disabled: busy || !customer,
            className: 'sales-button sales-primary', onClick: () => void upload() }),
          configured && button(customer?.tableName ? '查看总表记录' : '预览自动填充', { disabled: busy || !customer, onClick: () => void seeChanges() }),
          httpsLink(customer?.url) && h('a', { href: (receipt?.target === customer.url && httpsLink(receipt.url)) || httpsLink(customer.url),
            target: '_blank', rel: 'noreferrer' }, '打开' + masterName)) : caption('暂无客户'),
        error && h('div', { className: 'sales-actions' }, caption(error, { role: 'alert' }),
          !customer && button('重新读取', { onClick: () => setRevision(value => value + 1) })),
        syncLabel && h('p', { role: 'status', className: 'sales-master-receipt' },
          syncLabel + (receipt?.at ? ' · 上次检查 ' + when(receipt.at) : '') +
            (receipt?.protectedCount ? ' · 保留 ' + receipt.protectedCount + ' 项原值' : '')),
        fillPreview?.id === id && h('section', { className: 'sales-section', 'aria-label': '飞书填充差异' },
          h('h3', null, customer?.tableName ? '总表记录' : '飞书填充差异'),
          httpsLink(fillPreview.url) ? h('a', { href: httpsLink(fillPreview.url), target: '_blank', rel: 'noreferrer' }, '打开客户所在行') :
          !fillPreview.linked ? caption('还没找到这位客户对应的飞书原行。') : h(Fragment, null,
            fillPreview.changes.length ? h('dl', { className: 'sales-facts sales-master-facts' },
              ...fillPreview.changes.map(item => fact(item.field, (item.before ?? '空白') + ' → ' + (item.value ?? '清空'))))
              : caption('这条原行暂无需要写入的变化。'),
            fillPreview.protected.length > 0 && caption('保留原值 · ' + fillPreview.protected.join('、'))),
          fillPreview.formalCandidates?.length > 0 && h('details', null,
            h('summary', null, '23 列业务主表候选'),
            caption('候选来自当前档案。核实业务主表里的客户原行后才可同步。'),
            h('ol', { className: 'sales-grade-evidence' },
              ...fillPreview.formalCandidates.map(item => h('li', { key: item.field },
                caption([item.field, item.origin, item.at && when(item.at)].filter(Boolean).join(' · ')),
                h('span', null, item.field === '最近沟通时间' ? when(item.value) : item.value ?? '人工清空'),
                item.evidence && h('p', null, item.evidence)))))),
        id && !customer && !error && caption('正在读取客户…', { role: 'status' }),
        customer && h(Fragment, null,
          h(DossierFields, { dossier: customer.dossier }),
          h('dl', { className: 'sales-facts sales-master-facts' },
            fact('当前进度', status(customer.stage)),
            fact('正式评级', h(Fragment, null, gradeLabel(customer.grade), customer.gradeSource && caption(customer.gradeSource + '评级'))),
            customer.gradeBasis && fact('评级依据', customer.gradeBasis),
            fact('最新跟进', customer.latest || '暂无跟进'),
            fact('下一步', customer.stage === '已结束' ? '无活动计划' : [customer.nextStep, customer.nextAt].filter(Boolean).join(' · ') || '待安排'),
            customer.portrait && fact('客户画像', customer.portrait),
            customer.suggestion && fact('评级建议', customer.suggestion)),
          h('details', { className: 'sales-personnel-sources' },
            h('summary', null, '跟进与分级历史（' + customer.history.length + '）'),
            customer.history.length ? h('ol', { className: 'sales-grade-evidence sales-master-history' },
              ...customer.history.map((item, index) => h('li', { key: item.type + item.at + index },
                caption(when(item.at) + ' · ' + item.type), h('span', null, item.detail)))) : caption('暂无历史记录')),
          h('div', { className: 'sales-actions' },
            button('打开客户卡', { disabled: busy, onClick: () => onCustomer(customer.id) }))));
    }

    // 成交：AI 从聊天里发现的「可能成交」等销售确认；下面列最近 30 天确认过的成交
    function DealsPanel({ role, today, onCustomer, onChanged }) {
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState('');
      const [edits, setEdits] = useState({});
      const [revision, setRevision] = useState(0);
      const currentRequest = useRef(null);
      const refresh = () => setRevision(value => value + 1);
      useEffect(() => {
        const controller = new AbortController();
        currentRequest.current = controller;
        setState(null);
        setEdits({});
        setBusy('');
        setError('');
        void dailyRequest(role, null, controller.signal, 'deals').then(result => {
          if (!controller.signal.aborted) setState({ role, ...result });
        }, failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
      }, [role, revision]);
      async function act(body) {
        const signal = currentRequest.current?.signal;
        if (busy || signal?.aborted) return;
        setBusy(body.dealId);
        setError('');
        try {
          const result = await dailyRequest(role, body, signal);
          if (signal?.aborted) return;
          refresh();
          await onChanged?.(result);
        } catch (failure) {
          if (!signal?.aborted) setError(failure.message);
        } finally {
          if (!signal?.aborted) setBusy('');
        }
      }
      const scoped = state?.role === role ? state : null;
      const pending = scoped?.pending || [];
      const recent = scoped?.recent || [];
      const edit = (id, key, value) => setEdits(current => ({ ...current, [id]: { ...current[id], [key]: value } }));
      const money = value => '¥' + Number(value || 0).toLocaleString('zh-CN');
      return h('section', { className: 'sales-deals', 'aria-label': '成交' },
        h('div', { className: 'sales-actions' }, quietButton('刷新成交', { disabled: Boolean(busy), onClick: refresh })),
        !scoped && !error && caption('正在读取成交…'),
        scoped && !pending.length && !recent.length && caption('近期暂无成交'),
        pending.length > 0 && h(Fragment, null,
          h('h2', null, '可能成交了', h('small', null, 'AI 从聊天里看到的，确认后算进日报')),
          ...pending.map(row => {
            const draft = { amount: row.amount ?? '', paid: '', product: row.product || '', date: row.date, ...edits[row.id] };
            return h('article', { key: row.id, className: 'sales-deal-card' },
              h('div', { className: 'sales-deal-head' },
                h('button', { type: 'button', className: 'sales-link-button', onClick: () => onCustomer?.(row.customerId) }, row.customerName),
                h('small', null, [role === 'manager' && row.ownerName, row.date].filter(Boolean).join(' · '))),
              row.quote && h('blockquote', null, '客户说：「' + row.quote + '」'),
              row.canConfirm && h('div', { className: 'sales-deal-form' },
                h('label', null, '产品', h('input', { value: draft.product, onChange: event => edit(row.id, 'product', event.target.value) })),
                h('label', null, '成交金额', h('input', { inputMode: 'decimal', value: draft.amount, placeholder: '元', onChange: event => edit(row.id, 'amount', event.target.value) })),
                h('label', null, '已收款', h('input', { inputMode: 'decimal', value: draft.paid, placeholder: '没收写 0', onChange: event => edit(row.id, 'paid', event.target.value) })),
                h('label', null, '成交日期', h('input', { type: 'date', max: today, value: draft.date, onChange: event => edit(row.id, 'date', event.target.value) }))),
              row.canConfirm && h('div', { className: 'sales-actions' },
                button(busy === row.id ? '保存中…' : '确认成交', { className: 'sales-button sales-primary', disabled: Boolean(busy),
                  onClick: () => void act({ action: 'deal-confirm', dealId: row.id, ...draft }) }),
                quietButton('不是成交', { disabled: Boolean(busy), onClick: () => void act({ action: 'deal-dismiss', dealId: row.id }) })));
          })),
        recent.length > 0 && h('details', { className: 'sales-deal-recent', open: !pending.length },
          h('summary', null, '最近 30 天成交 ' + recent.length + ' 单 · ' + money(recent.reduce((sum, row) => sum + Math.round((row.amount || 0) * 100), 0) / 100)),
          h('ul', null, ...recent.map(row => h('li', { key: row.id },
            h('span', null, h('b', null, row.customerName), h('small', null, [row.date, role === 'manager' && row.ownerName, row.product,
              row.source === 'ai' ? 'AI 发现' : '手动登记'].filter(Boolean).join(' · '))),
            h('span', { className: 'sales-actions' }, h('strong', null, money(row.amount)),
              row.paid > 0 && h('small', null, '已收 ' + money(row.paid)),
              row.canRevoke && quietButton('撤销', { disabled: Boolean(busy), onClick: async () => {
                const reason = await askText('为什么撤销这笔成交？（比如退款、登记错了）');
                if (reason?.trim()) void act({ action: 'deal-revoke', dealId: row.id, reason });
              } })))))),
        error && caption(error, { role: 'alert' }));
    }

    function DealRegister({ lead, role, today, canAdd, onSaved }) {
      const [form, setForm] = useState(null);
      const [busy, setBusy] = useState(false);
      const inFlight = useRef(false);
      const [note, setNote] = useState(null);
      const [history, setHistory] = useState(null);
      const [historyError, setHistoryError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        const controller = new AbortController();
        setHistoryError('');
        void dailyRequest(role, null, controller.signal, 'deals', lead.id).then(result => {
          if (!controller.signal.aborted) setHistory({ role, id: lead.id, deals: result.deals || [] });
        }, failure => {
          if (!controller.signal.aborted) setHistoryError(failure.message);
        });
        return () => controller.abort();
      }, [lead.id, role, revision]);

      async function save(body) {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setNote(null);
        try {
          const result = await dailyRequest(role, body);
          const revoked = body.action === 'deal-revoke';
          const date = result.deal?.date || body.date;
          const text = revoked ? '已撤销 ' + date + ' 的成交，该日日报会更新'
            : '已登记 ' + date + ' 成交，会算进该日日报';
          if (revoked) setHistory(current => current && { ...current, deals: current.deals.filter(row => row.id !== body.dealId) });
          else setForm(null);
          setRevision(value => value + 1);
          setNote({ text });
          try { await onSaved?.(result); }
          catch (failure) { setNote({ text: text + '。客户列表刷新失败：' + failure.message, error: true }); }
        } catch (failure) { setNote({ text: failure.message, error: true }); }
        finally { inFlight.current = false; setBusy(false); }
      }
      const confirmed = history?.role === role && history.id === lead.id ? history.deals : [];
      const edit = key => event => setForm(current => ({ ...current, [key]: event.target.value }));
      function open() {
        const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
        setNote(null);
        setForm({ product: '', amount: '', paid: '', date: today, requestId });
      }
      return h('section', { className: 'sales-deal-register', 'aria-label': '成交' },
        confirmed.length > 0 && h('div', { className: 'sales-deal-recent' },
          h('h3', null, '已确认成交'),
          h('ul', null, ...confirmed.map(row => h('li', { key: row.id },
            h('span', null, row.date + ' · ¥' + row.amount + (row.product ? ' · ' + row.product : ''),
              row.paid > 0 && h('small', null, '已收 ¥' + row.paid)),
            row.canRevoke && quietButton('撤销', { disabled: busy, onClick: async () => {
              const reason = await askText('为什么撤销这笔成交？（比如退款、登记错了）');
              if (reason?.trim()) void save({ action: 'deal-revoke', dealId: row.id, reason });
            } }))))),
        canAdd && (form ? h('div', { className: 'sales-deal-form' },
          h('label', null, '产品', h('input', { value: form.product, disabled: busy, onChange: edit('product'), placeholder: '比如：线下赋能营' })),
          h('label', null, '成交金额', h('input', { inputMode: 'decimal', value: form.amount, disabled: busy, onChange: edit('amount'), placeholder: '元' })),
          h('label', null, '已收款', h('input', { inputMode: 'decimal', value: form.paid, disabled: busy, onChange: edit('paid'), placeholder: '没收写 0' })),
          h('label', null, '成交日期', h('input', { type: 'date', max: today, value: form.date, disabled: busy, onChange: edit('date') })),
          h('div', { className: 'sales-actions' }, button(busy ? '保存中…' : '保存成交', { className: 'sales-button sales-primary', disabled: busy,
            onClick: () => void save({ action: 'deal-add', id: lead.id, ...form }) }),
            quietButton('取消', { disabled: busy, onClick: () => setForm(null) })))
          : button('登记成交', { disabled: busy, onClick: open })),
        historyError && caption('成交历史刷新失败：' + historyError, { role: 'alert' }),
        note && caption(note.text, { role: note.error ? 'alert' : 'status' }));
    }

    function DailyBackfillCard({ onDone }) {
      const [preview, setPreview] = useState(null);
      const [from, setFrom] = useState('');
      const [to, setTo] = useState('');
      const [loading, setLoading] = useState(false);
      const [running, setRunning] = useState(false);
      const [progress, setProgress] = useState('');
      const [result, setResult] = useState(null);
      const [error, setError] = useState('');
      const cancelRef = useRef(false);

      async function loadPreview(nextFrom = from, nextTo = to) {
        setLoading(true);
        setError('');
        try {
          const query = new URLSearchParams({ view: 'backfill-preview' });
          if (!teamMode) query.set('actor', 'manager');
          if (nextFrom) query.set('from', nextFrom);
          if (nextTo) query.set('to', nextTo);
          const response = await fetch((teamMode ? teamApi + 'daily' : '/api/sales/daily') + '?' + query);
          checkSession(response);
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || '无法计算历史日报范围');
          setPreview(data);
          if (!nextFrom) setFrom(data.from || '');
          if (!nextTo) setTo(data.to || '');
        } catch (err) {
          setError(err.message);
        } finally {
          setLoading(false);
        }
      }

      useEffect(() => { void loadPreview('', ''); }, []);

      async function startBackfill() {
        if (running) return;
        cancelRef.current = false;
        setRunning(true);
        setError('');
        setResult(null);
        let cursor = from || preview?.from || '';
        let uploaded = 0;
        let skippedSynced = 0;
        let skippedLocked = 0;
        let failed = 0;
        const errors = [];
        try {
          while (!cancelRef.current) {
            setProgress('正在按天补传到飞书（从 ' + (cursor || '最早客资日期') + ' 起，已补 ' + uploaded + ' 条）…');
            const batch = await dailyRequest('manager', {
              action: 'daily-backfill',
              from: from || 'auto',
              to: to || 'auto',
              cursorDate: cursor || undefined,
              includePending: true,
              notify: false,
              maxUploads: 15,
            });
            uploaded += batch.uploaded || 0;
            skippedSynced += batch.skippedSynced || 0;
            skippedLocked += batch.skippedLocked || 0;
            failed += batch.failed || 0;
            if (Array.isArray(batch.errors)) errors.push(...batch.errors);
            if (batch.done || !batch.nextDate || (batch.nextDate === cursor && !batch.uploaded)) break;
            cursor = batch.nextDate;
          }
          setResult({ uploaded, skippedSynced, skippedLocked, failed, cancelled: cancelRef.current, errors: errors.slice(0, 8) });
          setProgress('');
          await loadPreview(from, to);
          onDone?.();
        } catch (err) {
          setError(err.message);
          setProgress('');
        } finally {
          setRunning(false);
        }
      }

      return h('section', { className: 'sales-soft-card', 'aria-label': '补传历史日报到飞书' },
        h('div', { className: 'sales-section-title' },
          h('h3', null, '不依赖销售 · 按天补传历史日报到飞书'),
          preview?.earliestDate && h('span', { className: 'sales-label' }, '最早客资记录：' + preview.earliestDate)),
        caption('按云端已同步的客资与聊天数据按天汇总并幂等写入飞书「人员日报」表（不会重复写行、不会覆盖已锁定日报、不刷屏发群通知；待确认项会自动标注状态）。'),
        h('div', { className: 'sales-actions' },
          h('label', null, '起始日期 ', h('input', {
            type: 'date', value: from, max: to || preview?.to || undefined, disabled: running || loading,
            onChange: event => { setFrom(event.target.value); void loadPreview(event.target.value, to); },
          })),
          h('label', null, '截止日期 ', h('input', {
            type: 'date', value: to, min: from || undefined, max: preview?.to || undefined, disabled: running || loading,
            onChange: event => { setTo(event.target.value); void loadPreview(from, event.target.value); },
          })),
          quietButton(loading ? '计算中…' : '重新计算范围', { disabled: running || loading, onClick: () => void loadPreview(from, to) })),
        preview && !preview.configured && caption('尚未配置飞书「人员日报」表，请先在「设置 → 飞书表格」完成配置。', { role: 'alert' }),
        preview && preview.configured && caption(
          '覆盖 ' + preview.totalDays + ' 个有业务日期（' + preview.from + ' 至 ' + preview.to + '），共 ' + preview.totalRows +
          ' 条：待补传 ' + preview.toUpload + ' 条 · 已同步 ' + preview.alreadySynced + ' 条' +
          (preview.skippedLocked ? ' · 已锁定跳过 ' + preview.skippedLocked + ' 条' : '')),
        progress && caption(progress, { role: 'status' }),
        result && caption(
          (result.cancelled ? '已停止补传：' : '补传完成：') + '成功补传 ' + result.uploaded + ' 条，已同步跳过 ' + result.skippedSynced +
          ' 条' + (result.skippedLocked ? '，已锁定跳过 ' + result.skippedLocked + ' 条' : '') +
          (result.failed ? '，失败 ' + result.failed + ' 条' : '') + '。',
          { role: result.failed ? 'alert' : 'status' }),
        result?.errors?.length > 0 && caption('部分失败：' + result.errors.map(item => item.date + ' ' + item.personName + '（' + item.error + '）').join('；'), { role: 'alert' }),
        error && caption(error, { role: 'alert' }),
        h('div', { className: 'sales-actions' },
          button(running ? '正在按天补传…' : '一键按天补传到飞书' + (preview?.toUpload ? '（' + preview.toUpload + ' 条）' : ''), {
            className: 'sales-button sales-primary',
            disabled: running || loading || !preview?.configured || !preview?.toUpload,
            onClick: () => void startBackfill(),
          }),
          running && quietButton('停止', { onClick: () => { cancelRef.current = true; } })));
    }

    function DailyDashboard({ role, masterCustomers, masterConfigured, masterName, masterOpen, selectedId, onCustomer, canUploadDaily, onBack, timezone }) {
      const [report, setReport] = useState(null);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      const [date, setDate] = useState(() => businessTimeInput(timezone).slice(0, 10));
      const [uploading, setUploading] = useState(false);
      const [uploadFeedback, setUploadFeedback] = useState(null);
      const [editor, setEditor] = useState(null);
      const [factBusy, setFactBusy] = useState(false);
      const [factError, setFactError] = useState('');
      const [reviewFilter, setReviewFilter] = useState('all');
      const [batchChoices, setBatchChoices] = useState({});
      const [yesterdayUploaded, setYesterdayUploaded] = useState(false);
      const factEditor = useRef(null);
      const today = businessTimeInput(timezone).slice(0, 10);
      const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
      const showMaster = masterOpen && masterCustomers;
      useEffect(() => { if (editor) factEditor.current?.scrollIntoView({ block: 'nearest' }); }, [editor]);
      useEffect(() => {
        if (showMaster) return;
        const request = new AbortController();
        setReport(null);
        setError('');
        setBatchChoices({});
        dailyRequest(role, null, request.signal, 'personnel-preview', null, date).then(setReport).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        return () => request.abort();
      }, [role, revision, date, showMaster]);
      useEffect(() => {
        if (showMaster || role === 'manager') return;
        const request = new AbortController();
        dailyRequest(role, null, request.signal, 'receipt', null, yesterday)
          .then(result => setYesterdayUploaded(Boolean(result.receipt)), () => {});
        return () => request.abort();
      }, [role, showMaster, yesterday, revision]);
      function chooseDate(day) {
        setUploadFeedback(null);
        setFactError('');
        setEditor(null);
        setDate(day);
      }

      async function uploadDaily(action = 'daily-confirm-upload') {
        setUploading(true);
        setUploadFeedback(null);
        try {
          const choices = report.pendingReviews.filter(item => batchChoices[item.kind + '|' + item.id])
            .map(({ kind, id }) => ({ kind, id, decision: 'none' }));
          const { receipt, groupNotice } = await dailyRequest(role, { action, date,
            version: report.batchVersion, decisions: choices });
          const text = receipt.mode === 'withdrawn' ? '飞书已读回撤回状态' :
            receipt.mode === 'manual' ? '已锁定' : receipt.created ? '已上传到飞书' : '飞书日报原行已更新';
          setUploadFeedback({ text: text + (groupNotice?.ok ? '，群播报已发送' :
            groupNotice ? '，群播报失败：' + groupNotice.error : '') });
          setRevision(value => value + 1);
        } catch (error) {
          setUploadFeedback({ text: error.message, error: true });
          setRevision(value => value + 1);
        } finally {
          setUploading(false);
        }
      }
      async function editFact(kind, item, fields) {
        setFactBusy(true);
        setFactError('');
        try {
          await dailyRequest(role, { id: item.id, date, action: kind + '-confirm', eventId: item.confirmation?.eventId,
            revision: item.factHistory?.at(-1)?.revision, onBehalfOf: item.onBehalfOf, ...fields });
          setEditor(null);
          setRevision(value => value + 1);
        } catch (error) {
          setFactError(error.message);
        } finally { setFactBusy(false); }
      }
      const factActions = kind => ({
        onEdit: item => setEditor({ kind, item, override: Boolean(item.suggestion) }),
        onRevoke: async item => {
          if (await askConfirm('撤销后将更新该日期的日报，历史记录会保留。')) void editFact(kind, item, { operation: 'revoke' });
        },
      });
      if (showMaster) {
        return h(CustomerMaster, { role, customers: masterCustomers, initialId: selectedId, onCustomer, configured: masterConfigured, masterName,
          onBack: onBack || (() => { window.location.hash = '#sales-daily'; }) });
      }
      if (!report) return h('section', { className: 'sales-daily' }, caption(error || '正在读取人员日报…', { role: error ? 'alert' : 'status' }),
        error && button('返回今天', { onClick: () => {
          setDate(businessTimeInput(timezone).slice(0, 10));
          setRevision(value => value + 1);
        } }));
      const max = Math.max(1, ...report.rows.map(row => row.wechatAdded));
      const activity = report.activity || [];
      const activityById = new Map(activity.map(row => [row.id, row]));
      const reviews = [['communication', report.reviews], ['appointment', report.appointments], ['diagnosis', report.diagnoses]]
        .flatMap(([kind, items]) => (items || []).map(item => ({ kind, item })));
      const pending = reviews.filter(({ item }) => item.needsConfirmation);
      const automatic = reviews.filter(({ item }) => !item.needsConfirmation && (item.source === 'system' || item.sourceLabel === '系统判断'));
      const pendingByKey = new Map(report.pendingReviews.map(item => [item.kind + '|' + item.id, item]));
      const batchReady = report.pendingReviews.every(item => item.decision || batchChoices[item.kind + '|' + item.id]);
      const reviewCard = ({ kind, item }) => {
        const key = kind + '|' + item.id;
        const batch = pendingByKey.get(key);
        return h(DailyReviewCard, { key, kind, item, date, role, ...factActions(kind), locked: uploading,
          batchChoice: batchChoices[key], onBatchChoice: canUploadDaily && !batch?.decision && batch?.canConfirmNegative
            ? checked => setBatchChoices(current => ({ ...current, [key]: checked })) : null,
          onUpdate: () => setRevision(value => value + 1) });
      };
      const pendingNote = count => count ? count + ' 项待确认' : '已算进去';
      const cells = (row, withBar) => report.metrics.map(({ id, status }) => {
        const reviewed = reviewedMetrics[id];
        const funnelValue = row[{ newLeads: 'newLeads', sale: 'sales', payment: 'payments' }[id]];
        const value = id === 'wechatAdded'
          ? h('span', { className: 'sales-daily-meter' }, h('strong', null, row.wechatAdded),
            withBar && row.wechatAdded > 0 && h('i', { 'aria-hidden': true, style: { width: 42 * row.wechatAdded / max + 'px' } }))
          : reviewed
            ? h('span', { className: 'sales-conversation-count' }, h('strong', null, row[reviewed[0]]),
              row[reviewed[1]] > 0 && h('small', { className: 'sales-muted' }, row[reviewed[1]] + ' ' + reviewed[2]))
            : h('span', { className: 'sales-muted', 'aria-label': status },
              funnelValue > 0 || status !== '缺来源' ? (funnelValue ?? '—') : '—',
              id === 'sale' || id === 'payment' ? h('small', null, ' · ¥' + (row[id === 'sale' ? 'saleAmount' : 'paymentAmount'] || 0).toLocaleString('zh-CN')) : null);
        return h('td', { key: id }, value);
      });
      const showReceipts = role === 'manager' || teamMode;
      return h('section', { className: 'sales-daily', 'aria-label': role === 'manager' ? '团队日报' : '我的日报' },
        role === 'manager' && h(DailyBackfillCard, { onDone: () => setRevision(value => value + 1) }),
        h(DealsPanel, { role, today, onCustomer, onChanged: () => setRevision(value => value + 1) }),
        canUploadDaily && h('div', { className: 'sales-daily-upload' }, button(uploading ? '正在上传…' : '确认无误，上传到飞书', {
          className: 'sales-button sales-primary', disabled: uploading || !batchReady, onClick: () => void uploadDaily(),
          title: batchReady ? undefined : '还有事没确认，先确认完',
        }), h('div', { className: 'sales-actions' },
          quietButton('锁定日报', { disabled: uploading || report.pendingReviews.length > 0,
            onClick: async () => { if (await askConfirm('锁定后，系统不会再自动改这份日报。')) void uploadDaily('daily-finalize'); } }),
          report.receipt && report.receipt.mode !== 'withdrawn' && quietButton('撤回日报', { disabled: uploading,
            onClick: async () => { if (await askConfirm('将飞书原记录标记为已撤回。')) void uploadDaily('daily-withdraw'); } }))),
        h('div', { className: 'sales-toolbar sales-report-toolbar' },
          h('div', { className: 'sales-chips' },
            ...[[report.today, '今天 ' + report.today.slice(5).replace('-', '/')], [yesterday, '昨天' + (yesterdayUploaded ? ' · 已上传' : '')]]
              .map(([day, label]) => button(label, { key: day, className: 'sales-chip', 'aria-pressed': day === date,
                disabled: uploading, onClick: () => chooseDate(day) })),
            h('label', { className: 'sales-chip sales-date-chip', 'data-selected': ![report.today, yesterday].includes(date) },
              [report.today, yesterday].includes(date) ? '选择日期' : date,
              h('input', { type: 'date', 'aria-label': '选择日期', value: date, max: report.today, disabled: uploading,
                onClick: event => { try { event.currentTarget.showPicker?.(); } catch { /* native date control remains available */ } },
                onChange: event => { if (event.target.value) chooseDate(event.target.value); } }))),
          h('div', { className: 'sales-actions' }, h('span', { className: 'sales-label' }, '根据今天的聊天、补记和电话自动汇总'),
            quietButton('刷新', { disabled: uploading, onClick: () => setRevision(value => value + 1) }))),
        h('div', { className: 'sales-stats', 'data-columns': 5 },
          stat('新加的好友', report.totals.wechatAdded, '企微里新加的'),
          stat('跟进客户', report.activityTotal?.followed ?? 0,
            '聊天 ' + (report.activityTotal?.chatFollowed ?? 0) + ' · 电话 ' + (report.activityTotal?.phoneCalls ?? 0) +
            ' 通 · 导入 ' + (report.activityTotal?.recordingsImported ?? 0) + ' 份'),
          stat('有效沟通', report.totals.communicationConfirmed, pendingNote(report.totals.communicationPending)),
          stat('预约', report.totals.appointmentConfirmed, pendingNote(report.totals.appointmentPending)),
          stat('完成诊断', report.totals.diagnosisConfirmed, pendingNote(report.totals.diagnosisPending))),
        uploadFeedback && caption(uploadFeedback.text, { role: uploadFeedback.error ? 'alert' : 'status' }),
        factError && caption(factError, { role: 'alert' }),
        h('div', { className: 'sales-section-title' }, h('h3', null, role === 'manager' ? '待确认' : '待你确认'),
          h('span', null, 'AI 拿不准的，看一眼原话，点一下算不算')),
        pending.length ? h('div', { className: 'sales-review-list' }, ...pending.map(reviewCard)) : caption('没有要确认的。'),
        h('details', { className: 'sales-disclosure' },
          h('summary', null, '系统已算进去 ' + automatic.length + ' 项 ', h('span', { className: 'sales-label' }, '· 点开可以查看、修改')),
          automatic.length ? h('div', { className: 'sales-review-list' }, ...automatic.map(reviewCard)) : caption('系统还没算进去任何一项。')),
        editor && h('form', { key: editor.kind + ':' + editor.item.id, className: 'sales-form sales-card', ref: factEditor, onSubmit(event) {
          event.preventDefault();
          const fields = Object.fromEntries(new FormData(event.currentTarget));
          const changedTime = editor.kind === 'appointment' && fields.scheduledAt && fields.scheduledAt !== editor.item.suggestion?.scheduledAt;
          void editFact(editor.kind, editor.item, { ...fields, manual: true,
            aiVerdict: editor.override ? changedTime ? 'override' : reviewVerdict(editor.kind, editor.item.suggestion, fields.decision) : undefined });
        } },
          h('div', { className: 'sales-actions' },
            h('label', null, '客户 ', h('select', { value: editor.item.id, disabled: Boolean(editor.item.confirmation || editor.override),
              onChange: event => setEditor({ ...editor, item: report.manualTargets.find(row => row.id === event.target.value) }) },
              ...(editor.override || editor.item.confirmation ? [editor.item] : report.manualTargets).map(row => h('option', { key: row.id, value: row.id }, row.name)))),
            h('label', null, '事项 ', h('select', { value: editor.kind, disabled: Boolean(editor.item.confirmation || editor.override),
              onChange: event => setEditor({ ...editor, kind: event.target.value }) },
              h('option', { value: 'communication' }, '有效沟通'), h('option', { value: 'appointment' }, '预约'),
              h('option', { value: 'diagnosis' }, '完成诊断')))),
          h('label', null, editor.kind === 'appointment' ? '客户同意时间（业务时间）' : '实际发生时间（业务时间）',
            h('input', { type: 'datetime-local', name: 'occurredAt', required: true,
              defaultValue: editor.item.confirmation?.occurredAt
                ? businessTimeInput(timezone, new Date(editor.item.confirmation.occurredAt))
                : '' })),
          editor.kind === 'appointment' && h('label', null, '约定时间 ',
            h('input', { type: 'datetime-local', name: 'scheduledAt',
              defaultValue: editor.item.confirmation?.scheduledAt || editor.item.suggestion?.scheduledAt || '' })),
          h('select', { name: 'decision', 'aria-label': '确认结果', key: editor.kind,
            defaultValue: editor.item.confirmation?.decision || 'effective' },
            h('option', { value: 'effective' }, { communication: '有效沟通', appointment: '已达成预约', diagnosis: '已完成诊断' }[editor.kind]),
            h('option', { value: 'none' }, { communication: '无有效沟通', appointment: '未达成预约', diagnosis: '未完成诊断' }[editor.kind])),
          h('label', null, '事实和依据', h('textarea', { name: 'reason', required: true, maxLength: 200,
            defaultValue: editor.item.confirmation?.reason || '' })),
          h('div', { className: 'sales-actions' }, button('保存事实', { type: 'submit', disabled: factBusy }),
            button('取消登记', { onClick: () => setEditor(null) }))),
        report.manualTargets?.length > 0 && !editor && h('div', { className: 'sales-actions' }, quietButton('手动补一条（预约 / 诊断 / 成交）', {
          onClick: () => setEditor({ kind: 'communication', item: report.manualTargets[0] }),
        })),
        h('details', { className: 'sales-disclosure' }, h('summary', null, '日报的其他内容'),
        h('div', { className: 'sales-daily' },
        report.availableDates.length > 0 && h('div', { className: 'sales-actions sales-personnel-dates', 'aria-label': '有记录的日期' },
          h('span', { className: 'sales-muted' }, '有记录的日期'),
          ...report.availableDates.slice(0, 6).map(day => button(day, {
            key: day, className: 'sales-button sales-personnel-date', 'aria-pressed': day === date,
            disabled: uploading, onClick: () => { setUploadFeedback(null); setEditor(null); setDate(day); },
          }))),
        h('h2', null, '人员汇总'),
        h('div', { className: 'sales-daily-table sales-personnel-table' }, h('table', { 'aria-label': '人员日报' },
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, '销售'),
            ...report.metrics.map(metric => h('th', { key: metric.id, scope: 'col' }, metric.label, h('small', null, metric.status))),
            h('th', { scope: 'col' }, '跟进客户'), h('th', { scope: 'col' }, '企微聊天'), h('th', { scope: 'col' }, '人工记录'),
            h('th', { scope: 'col' }, '跟进记录'), h('th', { scope: 'col' }, '电话客户'),
            showReceipts && h('th', { scope: 'col' }, '日报状态'))),
          h('tbody', null, ...report.rows.map(row => {
            const activity = activityById.get(row.id);
            const receipt = activity?.receipt;
            return h('tr', { key: row.id },
              h('th', { scope: 'row' }, row.name), ...cells(row, true),
              h('td', null, activity?.followed ?? 0), h('td', null, activity?.chatFollowed ?? 0), h('td', null, activity?.manualFollowed ?? 0),
              h('td', null, activity?.followEvents ?? 0), h('td', null, activity?.phoneCustomers ?? 0),
              showReceipts && h('td', null, activity?.dailyStatus || '今天没业务',
                activity?.syncState === 'updated' && caption('有更新待上传'),
                httpsLink(receipt?.url) && h('a', { href: httpsLink(receipt.url), target: '_blank', rel: 'noreferrer' }, ' · 上次结果')));
          })),
          h('tfoot', null, h('tr', null, h('th', { scope: 'row' }, '合计'), ...cells(report.totals, false),
            ...['followed', 'chatFollowed', 'manualFollowed'].map(key => h('td', { key }, report.activityTotal?.[key] ?? 0)),
            h('td', null, activity.reduce((sum, item) => sum + (item.followEvents ?? 0), 0)),
            h('td', null, activity.reduce((sum, item) => sum + (item.phoneCustomers ?? 0), 0)),
            showReceipts && h('td', null, activity.filter(item => item.receipt).length + ' / ' + report.rows.length))))),
        caption('表内按事实发生日和当时的负责人汇总，统计日期使用业务时间。'),
        report.leadCohort && h('section', { 'aria-label': '当日新增线索批次转化' }, h('h2', null, '当日新增线索批次转化'),
          caption('截至 ' + report.today + ' 已确认：' +
            [['size', '线索'], ['added', '加微'], ['communication', '有效沟通'], ['appointment', '预约'],
              ['diagnosis', '完成诊断'], ['sale', '成交'], ['payment', '付款']]
              .map(([key, label]) => label + ' ' + (report.leadCohort[key] ?? 0)).join(' · '))),
        report.firstResponse && h('section', { 'aria-label': '首响统计' }, h('h2', null, '首响统计'),
          h(FirstResponseReport, { rows: report.firstResponse })),
        h('div', { className: 'sales-actions', role: 'group', 'aria-label': '筛选' },
          ...[['all', '全部'], ['pending', role === 'manager' ? '待确认' : '待你确认'],
            ...(role === 'manager' ? [['system', '系统判断']] : [])].map(([value, label]) =>
            button(label, { key: value, 'aria-pressed': reviewFilter === value, onClick: () => setReviewFilter(value) }))),
        h('div', { className: 'sales-review-list' }, ...reviews.filter(({ item }) => reviewFilter === 'all' ||
          (reviewFilter === 'pending' ? item.needsConfirmation : item.source === 'system' || item.sourceLabel === '系统判断')).map(reviewCard)),
        h('details', { className: 'sales-personnel-sources' }, h('summary', null, '这些数是怎么算的'),
          h('dl', null, ...report.metrics.map(metric => h(Fragment, { key: metric.id },
            h('dt', null, h('strong', null, metric.label)), h('dd', { className: 'sales-muted' }, metric.detail))))))),
        date === report.today && h(Fragment, null, h('h2', null, '今天该跟、已经过期的客户'),
          report.overdueDaily?.length > 0 && h('ul', { 'aria-label': '昨日日报待确认' },
            report.overdueDaily.map(row => h('li', { key: row.id }, row.name + '昨日日报待确认 ' + row.needsConfirmation + ' 项'))),
          report.pending.length ? h('div', { className: 'sales-daily-pending' }, ...report.pending.map(item =>
            h('button', { key: item.id, type: 'button', className: 'sales-daily-todo', onClick: () => onCustomer(item.id) },
              h('span', { className: 'sales-daily-person' }, gradeLabel(item.grade), h('strong', null, item.name)),
              h('span', { className: 'sales-daily-step' }, [item.purchase, item.nextStep].filter(Boolean).join(' · ')),
              h('span', { className: 'sales-muted' }, item.owner + ' · ' + item.nextAt),
              h('span', { className: 'sales-status', 'data-stage': item.overdue ? '逾期' : '今日到期' }, item.overdue ? '逾期' : '今日到期'))))
            : caption('没有今天该跟或过期的客户。')));
    }

    function teamAlerts({ gone = new Set(), leads, ledger, pendingClaims, report, onCustomer, onClaims, onSettings, onReports }) {
      const people = (ledger?.collectionEmployees || []).filter(row => !gone.has(row.ownerId || row.employeeId) && !gone.has(row.memberId));
      const actions = [];
      for (const row of (ledger?.noContactPermission || []).filter(row => !gone.has(row.memberId))) {
        const name = people.find(person => person.memberId === row.memberId)?.name || row.memberId;
        actions.push({ key: 'permission:' + row.memberId, tone: 'red',
          text: name + ' 的企微账号没有「客户联系」权限，新客户进不来', label: '查看处理办法', run: () => onSettings('wecom') });
      }
      const timeouts = new Set((ledger?.notifications?.recent || []).filter(row =>
        ['first-response', 'first-response-15', 'first-response-30'].includes(row.type) && dateKey(row.updated) === report.today).map(row => row.lead));
      const late = leads.filter(item => timeouts.has(item.id) || item.firstResponse?.overdue === true);
      for (const lead of late) {
        const first = lead.firstResponse;
        const detail = first?.state === 'replied' ? '首响用了 ' + first.minutes + ' 分钟' : '首响超时';
        actions.push({ key: 'late:' + lead.id, tone: 'orange', text: lead.name + ' ' + detail +
          (lead.owner?.name ? '（负责人：' + lead.owner.name + '）' : ''), label: '查看客户', run: () => onCustomer(lead.id) });
      }
      const overdue = (report.firstResponse || []).reduce((sum, row) => sum + (row.overdue || 0), 0);
      if (overdue > late.length) actions.push({ key: 'overdue', tone: 'orange',
        text: '另有 ' + (overdue - late.length) + ' 位客户首响超时', label: '查看首响', run: () => onReports('first') });
      if (pendingClaims > 0) actions.push({ key: 'claims', tone: 'blue',
        text: pendingClaims + ' 段企微聊天还不知道是哪个客户的', label: '去认领', run: onClaims });
      for (const person of people.filter(row => row.freshness === 'stale' || row.state === 'offline')) {
        actions.push({ key: 'collection:' + person.employeeId, tone: 'orange', text: person.name + ' 的企微聊天很久没同步了',
          label: '看看同步情况', run: () => onSettings('connection') });
      }
      const unsubmitted = new Map();
      for (const row of (report.overdueDaily || []).filter(row => !gone.has(row.id))) unsubmitted.set(row.id, row.name + ' 的昨日日报还有 ' + row.needsConfirmation + ' 项待确认');
      for (const row of (report.activity || []).filter(row => !gone.has(row.id))) {
        if (row.hasBusiness && !row.receipt && !unsubmitted.has(row.id)) unsubmitted.set(row.id, row.name + ' 的今日日报尚未上传');
      }
      for (const [id, text] of unsubmitted) actions.push({ key: 'report:' + id, tone: 'orange',
        text, label: '查看日报', run: () => onReports('daily') });
      return actions;
    }

    function TeamDashboard({ data, admin, masterName, onCustomer, onClaims, onSettings, onReports, onMaster }) {
      const [report, setReport] = useState(null);
      const [ledger, setLedger] = useState(null);
      const [directory, setDirectory] = useState([]);
      const [error, setError] = useState('');
      const [ledgerError, setLedgerError] = useState('');
      const [revision, setRevision] = useState(0);
      const [showBackfill, setShowBackfill] = useState(false);
      useEffect(() => {
        const request = new AbortController();
        const read = (promise, set, failure) => promise.then(result => {
          if (!request.signal.aborted) set(result);
        }, error => { if (!request.signal.aborted) failure?.(error.message); });
        setError('');
        setLedgerError('');
        void read(dailyRequest('manager', null, request.signal, 'personnel-preview'), setReport, setError);
        void read(salesApi('notification-status', null, request.signal), setLedger, setLedgerError);
        if (admin) void read(salesApi('people', null, request.signal), result => setDirectory(result.people || []));
        return () => request.abort();
      }, [admin, revision, data.person?.id]);
      if (!report) return h('section', { className: 'sales-daily' },
        caption(error || '正在读取团队数据…', { role: error ? 'alert' : 'status' }),
        error && button('重新读取', { onClick: () => setRevision(value => value + 1) }));
      // 已离职的人：不进「今天每个人」，也不再提醒他的同步、日报
      const gone = new Set([...directory.filter(row => row.status === 'disabled').flatMap(row => [row.id, row.wecomUserId].filter(Boolean)),
        ...report.rows.filter(row => row.status === 'disabled').map(row => row.id)]);
      const employee = (ledger?.collectionEmployees || []).filter(row => !gone.has(row.ownerId || row.employeeId) && !gone.has(row.memberId));
      const roster = new Map([
        ...employee.map(row => [row.ownerId || row.employeeId, { id: row.ownerId || row.employeeId, name: row.name }]),
        ...report.rows.filter(row => row.id !== 'manager' && !gone.has(row.id)).map(row => [row.id, row]),
        ...directory.filter(row => row.status !== 'disabled').map(row => [row.id, row]),
      ]);
      const responseRows = report.firstResponse || data.firstResponseToday || [];
      const replied = responseRows.reduce((sum, row) => sum + (row.replied || 0), 0);
      const average = replied ? Math.round(responseRows.reduce((sum, row) => sum + (row.averageMinutes || 0) * (row.replied || 0), 0) / replied * 10) / 10 : null;
      const overdue = responseRows.reduce((sum, row) => sum + (row.overdue || 0), 0);
      const activity = report.activity || [];
      const alerts = teamAlerts({ gone, leads: data.leads || [], ledger, report, pendingClaims: data.pendingClaims,
        onCustomer, onClaims, onSettings, onReports });
      const activityById = new Map(activity.map(row => [row.id, row]));
      const summaryRows = new Map(report.rows.map(row => [row.id, row]));
      const collectState = { fresh: '正常', waiting: '等待同步', stale: '断线', 'off-hours': '非工作时段' };
      return h('section', { className: 'sales-daily sales-team-overview', 'aria-label': '团队' },
        h('div', { className: 'sales-stats', 'data-columns': 4 },
          stat('今天新客', report.totals.wechatAdded, roster.size + ' 人'),
          stat('平均多久回复', average == null ? '—' : average + ' 分钟', overdue ? '超时没回 ' + overdue + ' 位' : '没有超时'),
          stat('跟进客户', report.activityTotal?.followed ?? 0, '聊天 ' + (report.activityTotal?.chatFollowed ?? 0) +
            ' · 电话 ' + (report.activityTotal?.phoneCalls ?? 0) + ' 通 · 导入 ' + (report.activityTotal?.recordingsImported ?? 0) + ' 份'),
          stat('日报', activity.filter(row => row.receipt && row.id !== 'manager').length + ' / ' + roster.size, '已上传 / 团队人数')),
        h('div', { className: 'sales-section-title' }, h('h3', null, '需要你处理')),
        (error || ledgerError) && caption(error || ledgerError, { role: 'alert' }),
        alerts.length ? h('ul', { className: 'sales-items' }, ...alerts.map(row =>
          h('li', { className: 'sales-team-alert', key: row.key },
            h('span', null, h('i', { className: 'sales-dot-state', 'data-tone': row.tone, 'aria-hidden': true }), row.text),
            quietButton(row.label, { onClick: row.run })))) : caption(ledger ? '没有要处理的事。' : '正在读取…'),
        h('div', { className: 'sales-section-title' }, h('h3', null, '今天每个人')),
        h('div', { className: 'sales-daily-table sales-team-table' }, h('table', { 'aria-label': '今天每个人' },
          h('thead', null, h('tr', null, ...['人员', '新客', '平均多久回复', '超时没回', '跟进客户', '聊天同步', '日报']
            .map(label => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, ...[...roster.values()].map(person => {
            const source = employee.find(row => row.employeeId === person.id || row.ownerId === person.id);
            const row = activityById.get(person.id);
            const first = responseRows.find(item => item.id === person.id);
            const synced = row?.dailyStatus === '已上传' && row?.syncState !== 'updated';
            const wecom = person.status === 'pending-login' ? '企微 · 未登录' : person.wecomBound || source ? '企微已绑定' : '';
            return h('tr', { key: person.id },
              h('th', { scope: 'row' }, h('span', { className: 'sales-team-person' },
                h('span', { className: 'sales-tile', 'aria-hidden': true }, [...person.name][0]),
                h('span', null, h('strong', null, person.name), wecom && h('small', null, wecom)))),
              h('td', null, summaryRows.get(person.id)?.wechatAdded ?? '—'),
              h('td', null, first?.averageMinutes == null ? '—' : first.averageMinutes + ' 分钟'),
              h('td', { className: first?.overdue > 0 ? 'sales-warning' : undefined }, first?.overdue ?? '—'),
              h('td', null, row?.followed ?? '—'),
              h('td', { className: source?.freshness === 'fresh' ? 'sales-positive' : source?.freshness === 'stale' ? 'sales-warning' : undefined },
                source ? collectState[source.freshness] || '待确认' : '还没同步过'),
              h('td', { className: synced ? 'sales-positive' : row?.needsConfirmation ? 'sales-warning' : undefined },
                row?.syncState === 'updated' ? '有更新待上传' : row?.dailyStatus || '—'));
          })))),
        (() => {
          // 客户移交记录：企微后台移交的、工作台转交的，都在这里
          const md = at => { const d = new Date(at); return Number.isFinite(d.getTime()) ? (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') : ''; };
          const moves = (data.leads || []).flatMap(lead => (lead.transfers || []).map(row => ({ ...row, lead })))
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
          const tally = new Map();
          for (const row of moves) {
            for (const [who, key] of [[row.from, 'out'], [row.to, 'in']]) {
              const name = who?.name || '?';
              const entry = tally.get(name) || { name, in: 0, out: 0 };
              entry[key]++;
              tally.set(name, entry);
            }
          }
          return h(Fragment, null,
            h('div', { className: 'sales-section-title' }, h('h3', null, '客户移交'),
              h('span', { className: 'sales-label' }, moves.length ? '共 ' + moves.length + ' 次' : '')),
            moves.length ? h(Fragment, null,
              h('p', { className: 'sales-transfer-tally' }, ...[...tally.values()].map(entry =>
                h('span', { key: entry.name }, h('b', null, entry.name), ' 转进 ' + entry.in + ' · 转出 ' + entry.out))),
              h('div', { className: 'sales-daily-table sales-team-table sales-transfer-table' }, h('table', { 'aria-label': '客户移交' },
                h('thead', null, h('tr', null, ...['时间', '客户', '从', '给', '怎么转的'].map(label => h('th', { key: label, scope: 'col' }, label)))),
                h('tbody', null, ...moves.slice(0, 50).map(row => h('tr', { key: row.lead.id + row.at },
                  h('td', null, md(row.at)),
                  h('th', { scope: 'row' }, h('button', { type: 'button', className: 'sales-link-button', onClick: () => onCustomer?.(row.lead.id) }, row.lead.name)),
                  h('td', null, row.from?.name || '?'), h('td', null, row.to?.name || '?'),
                  h('td', null, row.via + (row.by ? ' · ' + row.by : '')))))))) :
              caption('还没有客户移交过。在企微后台移交客户后，这里会自动出现。'),
            caption('要移交客户，请在企微管理后台操作（客户联系 → 在职继承 / 离职继承），工作台会自动跟上。'));
        })(),
        showBackfill && h(DailyBackfillCard, { onDone: () => setRevision(value => value + 1) }),
        h('div', { className: 'sales-actions' },
          quietButton(showBackfill ? '收起历史日报补传' : '补传历史日报到飞书', { onClick: () => setShowBackfill(v => !v) }),
          quietButton('团队日报明细', { onClick: () => onReports('daily') }),
          onMaster && quietButton(masterName, { onClick: onMaster }),
          quietButton('刷新团队', { onClick: () => setRevision(value => value + 1) })));
    }
