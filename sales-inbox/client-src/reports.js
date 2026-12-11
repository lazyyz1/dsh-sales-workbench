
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
        h('div', { className: 'sales-section-title' },
          h('h3', null, '成交确认与近 30 天记录'),
          quietButton('刷新成交', { disabled: Boolean(busy), onClick: refresh })),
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
            h('span', null, row.date + ' · ¥' + Number(row.amount || 0).toLocaleString('zh-CN') + (row.product ? ' · ' + row.product : ''),
              row.paid > 0 && h('small', null, '已收 ¥' + Number(row.paid).toLocaleString('zh-CN'))),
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
        caption('补传已过统计截点的日报，按人、按日期更新飞书原记录。补传会跳过已锁定的日报，群里不发播报。'),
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
        preview && !preview.configured && caption('尚未配置飞书「人员日报」表，请先在「设置 → 连接 → 飞书表格」完成配置。', { role: 'alert' }),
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

    // 日报 / 团队页共享的 4 步转化漏斗条 + 单元格内嵌横向对比条
    function ReportFunnelStrip({ totals, title = '当日转化漏斗' }) {
      const added = Number(totals?.wechatAdded || 0);
      const comm = Number(totals?.communicationConfirmed || 0);
      const calls = Number(totals?.phoneCalls || 0);
      const deals = Number(totals?.sales || 0);
      const saleAmt = Number(totals?.saleAmount ?? totals?.salesAmount ?? 0);
      const payAmt = Number(totals?.paymentAmount ?? totals?.paidAmount ?? 0);
      const base = Math.max(1, added, comm, calls, deals);
      const pct = (num, den) => den > 0 ? Math.min(100, Math.round((num / den) * 100)) + '%' : '—';
      const steps = [
        { key: 'added', label: '新加好友', value: added + ' 位', sub: '漏斗基数', ratio: added ? Math.round((added / base) * 100) : 0, tone: '' },
        { key: 'comm', label: '有效沟通', value: comm + ' 位', sub: '沟通转化 ' + pct(comm, added), ratio: comm ? Math.round((comm / base) * 100) : 0, tone: 'purple' },
        { key: 'calls', label: '通话录音', value: calls + ' 通', sub: '通话占比 ' + pct(calls, comm || added), ratio: calls ? Math.round((calls / base) * 100) : 0, tone: 'orange' },
        { key: 'deals', label: '确认成交', value: '¥' + saleAmt.toLocaleString('zh-CN'), sub: deals + ' 单 · 收款 ¥' + payAmt.toLocaleString('zh-CN'), ratio: deals ? Math.max(8, Math.round((deals / base) * 100)) : 0, tone: 'green' },
      ];
      return h('section', { className: 'sales-report-funnel', 'aria-label': title },
        h('div', { className: 'sales-toolbar' },
          h('strong', { style: { fontSize: '12.5px', color: 'var(--heading)' } }, title),
          h('span', { className: 'sales-label' }, '新客 → 有效沟通 ' + pct(comm, added) + ' · 成交 ' + deals + ' 单')),
        h('div', { className: 'sales-funnel-steps' },
          ...steps.map(step => h('div', { key: step.key, className: 'sales-funnel-step' },
            h('div', { className: 'sales-funnel-step-head' },
              h('span', null, step.label),
              h('span', { className: 'sales-label' }, step.sub)),
            h('strong', null, step.value),
            h('div', { className: 'sales-funnel-track' },
              h('div', { className: 'sales-funnel-fill', 'data-tone': step.tone || undefined, style: { width: step.ratio + '%' } }))))));
    }

    function reportBarCell(val, maxVal, tone = '', isMoney = false) {
      const num = Number(val || 0);
      const width = maxVal > 0 && num > 0 ? Math.max(6, Math.min(100, Math.round((num / maxVal) * 100))) : 0;
      return h('div', { className: 'sales-cell-bar' },
        h('span', { className: 'sales-cell-bar-val' }, isMoney ? '¥' + num.toLocaleString('zh-CN') : num),
        h('div', { className: 'sales-cell-track' },
          h('div', { className: 'sales-cell-fill', 'data-tone': tone || undefined, style: { width: width + '%' } })));
    }

    function DailyDashboard({ role, leads = [], masterCustomers, masterConfigured, masterName, masterOpen, selectedId, onCustomer, canUploadDaily, onBack, onMaster, onSettings, timezone }) {
      const [report, setReport] = useState(null);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      const [date, setDate] = useState(() => businessTimeInput(timezone).slice(0, 10));
      const [uploading, setUploading] = useState(false);
      const [uploadFeedback, setUploadFeedback] = useState(null);
      const [showBackfill, setShowBackfill] = useState(false);
      const [ledger, setLedger] = useState(null);
      const today = businessTimeInput(timezone).slice(0, 10);
      const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
      const showMaster = masterOpen && masterCustomers;
      useEffect(() => {
        if (showMaster) return;
        const request = new AbortController();
        setReport(null);
        setError('');
        dailyRequest(role, null, request.signal, 'personnel-preview', null, date).then(setReport).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        if (role === 'manager' && teamMode) {
          salesApi('notification-status', null, request.signal).then(res => {
            if (!request.signal.aborted) setLedger(res);
          }, () => {});
        }
        return () => request.abort();
      }, [role, revision, date, showMaster]);
      function chooseDate(day) {
        setUploadFeedback(null);
        setDate(day);
      }
      async function uploadDaily(action = 'daily-upload') {
        setUploading(true);
        setUploadFeedback(null);
        try {
          const { receipt } = await dailyRequest(role, { action, date });
          const text = receipt.mode === 'withdrawn' ? '飞书已读回撤回状态' :
            receipt.mode === 'manual' ? '已锁定' : receipt.created ? '已上传到飞书' : '飞书日报原行已更新';
          setUploadFeedback({ text });
          setRevision(value => value + 1);
        } catch (error) {
          setUploadFeedback({ text: error.message, error: true });
          setRevision(value => value + 1);
        } finally {
          setUploading(false);
        }
      }
      if (showMaster) {
        return h(CustomerMaster, { role, customers: masterCustomers, initialId: selectedId, onCustomer, configured: masterConfigured, masterName,
          onBack: onBack || (() => { window.location.hash = '#sales-daily'; }) });
      }
      if (!report) return h('section', { className: 'sales-daily' }, caption(error || '正在读取人员日报…', { role: error ? 'alert' : 'status' }),
        error && button('返回今天', { onClick: () => {
          setDate(businessTimeInput(timezone).slice(0, 10));
          setRevision(value => value + 1);
        } }));
      const activityById = new Map((report.activity || []).map(row => [row.id, row]));
      const maxByMetric = Object.fromEntries((report.metrics || []).map(({ id }) => [
        id,
        Math.max(1, ...(report.rows || []).map(row => Number(row[id] || 0))),
      ]));
      const metricTone = id => /amount|sales$/i.test(id) ? 'green' : /comm/i.test(id) ? 'purple' : /phone|call/i.test(id) ? 'orange' : '';
      const barMetrics = new Set(['wechatAdded', 'communicationConfirmed', 'phoneCalls', 'salesAmount', 'saleAmount']);
      const cells = (row, withBars = false) => (report.metrics || []).map(({ id }) => h('td', { key: id },
        withBars && barMetrics.has(id)
          ? reportBarCell(row[id], maxByMetric[id], metricTone(id), /amount/i.test(id))
          : (/amount/i.test(id) ? '¥' + Number(row[id] || 0).toLocaleString('zh-CN') : row[id])));
      const totals = report.totals || {};
      const uploadedCount = (report.activity || []).filter(row => row.receipt && row.receipt.mode !== 'withdrawn').length;
      const mgrAlerts = role === 'manager' ? teamAlerts({
        ledger, report,
        onSettings: s => onSettings?.(s),
        onReports: () => {},
      }).filter(a => a.key.startsWith('permission:') || a.key.startsWith('report:')) : [];
      const transfers = role === 'manager'
        ? (leads || []).flatMap(lead => (lead.transfers || []).map(row => ({ ...row, lead }))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        : [];
      const mdShort = at => { const d = new Date(at); return Number.isFinite(d.getTime()) ? (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') : ''; };
      return h('section', { className: 'sales-daily', 'aria-label': role === 'manager' ? '团队日报' : '我的日报' },
        h('div', { className: 'sales-toolbar sales-report-toolbar' },
          h('div', { className: 'sales-chips' },
            ...[[report.today, '今天 ' + report.today.slice(5).replace('-', '/')], [yesterday, '昨天']]
              .map(([day, label]) => button(label, { key: day, className: 'sales-chip', 'aria-pressed': day === date,
                disabled: uploading, onClick: () => chooseDate(day) })),
            h('label', { className: 'sales-chip sales-date-chip', 'data-selected': ![report.today, yesterday].includes(date) },
              [report.today, yesterday].includes(date) ? '选择日期' : date,
              h('input', { type: 'date', 'aria-label': '选择日期', value: date, max: report.today, disabled: uploading,
                onClick: event => { try { event.currentTarget.showPicker?.(); } catch { /* native date control remains available */ } },
                onChange: event => { if (event.target.value) chooseDate(event.target.value); } }))),
          h('div', { className: 'sales-actions' },
            h('span', { className: 'sales-label' }, report.window.label),
            onMaster && quietButton(masterName, { onClick: onMaster }),
            role === 'manager' && quietButton(showBackfill ? '收起历史补传' : '补传历史日报', { onClick: () => setShowBackfill(v => !v) }),
            quietButton('刷新', { disabled: uploading, onClick: () => setRevision(value => value + 1) }))),

        mgrAlerts.length > 0 && h('div', { className: 'sales-redline-warn', role: 'status' },
          glyph('shield', 13),
          h('span', null, '待处理提醒：' + mgrAlerts.slice(0, 3).map(a => a.text).join('；') + (mgrAlerts.length > 3 ? ' 等 ' + mgrAlerts.length + ' 项' : '')),
          mgrAlerts.some(a => a.key.startsWith('permission:')) && quietButton('查看企微权限', { onClick: () => onSettings?.('wecom') })),

        h(ReportFunnelStrip, { totals, title: (role === 'manager' ? '团队战报转化漏斗' : '个人当日转化漏斗') + ' · 已传日报 ' + uploadedCount + '/' + report.rows.length }),

        canUploadDaily && h('div', { className: 'sales-daily-upload' },
          h('div', { className: 'sales-actions' },
            button(uploading ? '正在上传…' : '上传日报到飞书', {
              className: 'sales-button sales-primary', disabled: uploading, onClick: () => void uploadDaily(),
            }),
            h('span', { className: 'sales-label' }, '自动汇总当日入档新客、有效沟通、录音与成交')),
          h('div', { className: 'sales-actions' },
            quietButton('锁定日报', { disabled: uploading,
              onClick: async () => { if (await askConfirm('锁定后，系统不会再自动改这份日报。')) void uploadDaily('daily-finalize'); } }),
            report.receipt && report.receipt.mode !== 'withdrawn' && quietButton('撤回日报', { disabled: uploading,
              onClick: async () => { if (await askConfirm('将飞书原记录标记为已撤回。')) void uploadDaily('daily-withdraw'); } }))),
        uploadFeedback && caption(uploadFeedback.text, { role: uploadFeedback.error ? 'alert' : 'status' }),

        h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '人员日报' },
          h('thead', null, h('tr', null, ...['接待企微号 / 销售', ...report.metrics.map(m => m.label), '日报状态'].map(label =>
            h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, ...report.rows.map(row => {
            const { receipt, dailyStatus } = activityById.get(row.id) || {};
            const href = httpsLink(receipt?.url);
            const stTone = dailyStatus && dailyStatus.includes('已上传') ? 'green' : dailyStatus && dailyStatus !== '今天没业务' ? 'orange' : '';
            return h('tr', { key: row.id }, h('th', { scope: 'row' }, row.name), ...cells(row, true),
              h('td', null, h('span', { className: 'sales-pill', 'data-tone': stTone || undefined }, dailyStatus || '—'),
                href && h('a', { href, target: '_blank', rel: 'noreferrer', style: { marginLeft: '6px', color: 'var(--blue)', textDecoration: 'none' } }, '查看 ↗')));
          })),
          h('tfoot', null, h('tr', null, h('th', { scope: 'row' }, '合计'), ...cells(totals, false), h('td'))))),

        h(DealsPanel, { role, today, onCustomer, onChanged: () => setRevision(value => value + 1) }),
        role === 'manager' && h('details', { className: 'sales-disclosure' },
          h('summary', null, '客户移交记录（' + transfers.length + ' 条）'),
          transfers.length
            ? h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '客户移交' },
              h('thead', null, h('tr', null, ...['时间', '客户', '原负责', '接手人', '途径'].map(label => h('th', { key: label, scope: 'col' }, label)))),
              h('tbody', null, ...transfers.slice(0, 50).map(row => h('tr', { key: row.lead.id + row.at },
                h('td', null, mdShort(row.at)),
                h('th', { scope: 'row' }, h('button', { type: 'button', className: 'sales-link-button', onClick: () => onCustomer?.(row.lead.id) }, row.lead.name)),
                h('td', null, row.from?.name || '?'), h('td', null, row.to?.name || '?'),
                h('td', null, row.via + (row.by ? ' · ' + row.by : '')))))))
            : caption('暂无客户移交记录。离职自动交接与工作台转交均会记录在此。')),
        role === 'manager' && showBackfill && h(DailyBackfillCard, { onDone: () => setRevision(value => value + 1) }),
        caption('有效沟通按时段内上传并确认、含客户发言的截图去重计客户；电话按录音计；成交与收款按登记时间计。'));
    }

    function teamAlerts({ ledger, report, onSettings, onReports }) {
      const actions = [];
      for (const row of ledger?.noContactPermission || []) {
        const name = row.name || row.memberId;
        actions.push({ key: 'permission:' + row.memberId, tone: 'red',
          text: name + ' 的企微账号没有「客户联系」权限，新客户进不来', label: '查看处理办法', run: () => onSettings('wecom') });
      }
      const unsubmitted = new Map();
      for (const row of report.overdueDaily || []) unsubmitted.set(row.id, row.name + ' 的昨日日报 · ' + row.dailyStatus);
      for (const row of report.activity || []) {
        if (row.hasBusiness && !row.receipt && !unsubmitted.has(row.id)) unsubmitted.set(row.id, row.name + ' 的今日日报尚未上传');
      }
      for (const [id, text] of unsubmitted) actions.push({ key: 'report:' + id, tone: 'orange',
        text, label: '查看日报', run: () => onReports('daily') });
      return actions;
    }

    function TeamDashboard({ data, admin, masterName, onCustomer, onSettings, onReports, onMaster }) {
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
      const excluded = directory.filter(outsideSalesRoster);
      const gone = new Set(excluded.flatMap(person => [person.id, person.wecomUserId].filter(Boolean)));
      const directoryById = new Map(directory.map(person => [person.id, person]));
      const roster = new Map(report.rows.filter(person =>
        person.id !== 'manager' && !outsideSalesRoster(person) && !gone.has(person.id))
        .map(person => [person.id, { ...person, ...directoryById.get(person.id) }]));
      const activity = (report.activity || []).filter(row => roster.has(row.id));
      const alerts = teamAlerts({ leads: (data.leads || []).filter(lead => roster.has(lead.owner?.id)),
        ledger: { ...ledger, noContactPermission: ledger?.noContactPermission?.filter(row => !gone.has(row.memberId)) },
        report: { ...report, activity, overdueDaily: report.overdueDaily?.filter(row => roster.has(row.id)) },
        onCustomer, onSettings, onReports });
      const activityById = new Map(activity.map(row => [row.id, row]));
      const summaryRows = new Map(report.rows.map(row => [row.id, row]));
      const rosterList = [...roster.values()];
      const maxAdded = Math.max(1, ...rosterList.map(p => Number(summaryRows.get(p.id)?.wechatAdded || 0)));
      const maxComm = Math.max(1, ...rosterList.map(p => Number(summaryRows.get(p.id)?.communicationConfirmed || 0)));
      const uploadedTeam = activity.filter(row => row.receipt && row.receipt.mode !== 'withdrawn').length;
      return h('section', { className: 'sales-daily sales-team-overview', 'aria-label': '团队' },
        h(ReportFunnelStrip, { totals: report.totals, title: '今日团队战报 · 日报已传 ' + uploadedTeam + ' / ' + roster.size }),
        h('div', { className: 'sales-section-title' }, h('h3', null, '需要你处理')),
        (error || ledgerError) && caption(error || ledgerError, { role: 'alert' }),
        alerts.length ? h('ul', { className: 'sales-items' }, ...alerts.map(row =>
          h('li', { className: 'sales-team-alert', key: row.key },
            h('span', null, h('i', { className: 'sales-dot-state', 'data-tone': row.tone, 'aria-hidden': true }), row.text),
            quietButton(row.label, { onClick: row.run })))) : caption(ledger ? '没有要处理的事。' : '正在读取…'),
        h('div', { className: 'sales-section-title' }, h('h3', null, '今天每个人（横向对比）')),
        h('div', { className: 'sales-daily-table sales-team-table' }, h('table', { 'aria-label': '今天每个人' },
          h('thead', null, h('tr', null, ...['人员', '新客', '有效沟通', '日报']
            .map(label => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, ...rosterList.map(person => {
            const row = activityById.get(person.id);
            const synced = row?.dailyStatus && row.dailyStatus.includes('已上传');
            const wecom = person.status === 'pending-login' ? '企微 · 未登录' : person.wecomBound ? '企微已绑定' : '';
            return h('tr', { key: person.id },
              h('th', { scope: 'row' }, h('span', { className: 'sales-team-person' },
                h('span', { className: 'sales-tile', 'aria-hidden': true }, [...person.name][0]),
                h('span', null, h('strong', null, person.name), wecom && h('small', null, wecom)))),
              h('td', null, reportBarCell(summaryRows.get(person.id)?.wechatAdded ?? 0, maxAdded)),
              h('td', null, reportBarCell(summaryRows.get(person.id)?.communicationConfirmed ?? 0, maxComm, 'purple')),
              h('td', null,
                h('span', { className: 'sales-pill', 'data-tone': synced ? 'green' : row?.dailyStatus && row.dailyStatus !== '今天没业务' ? 'orange' : undefined },
                  row?.dailyStatus || '—'),
                row?.aiRecognized > 0 && caption('AI 识别 ' + row.aiRecognized + ' 项')));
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
              caption('还没有客户移交记录。'),
            caption('管理员可在人员管理中批量转交已离职或已移出人员的客户。企微后台办理的客户继承也会同步到这里。'));
        })(),
        showBackfill && h(DailyBackfillCard, { onDone: () => setRevision(value => value + 1) }),
        h('div', { className: 'sales-actions' },
          quietButton(showBackfill ? '收起历史日报补传' : '补传历史日报到飞书', { onClick: () => setShowBackfill(v => !v) }),
          quietButton('团队日报明细', { onClick: () => onReports('daily') }),
          onMaster && quietButton(masterName, { onClick: onMaster }),
          quietButton('刷新团队', { onClick: () => setRevision(value => value + 1) })));
    }
