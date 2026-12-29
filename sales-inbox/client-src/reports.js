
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
        if (busy || !configured || !selected?.capabilities?.edit || !customer) return;
        setBusy('upload');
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
        if (busy || !customer || !configured) return;
        setBusy('preview');
        setError('');
        setFillPreview(null);
        try {
          const preview = await dailyRequest(role,null,undefined,'customer-fill-preview',id);
          if (preview?.id !== id) throw new Error('未取得这位客户的总表预览，请重新读取。');
          setFillPreview(preview);
        } catch (error) { setError(error.message); }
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
          button('返回客户工作台', { disabled: busy, onClick: onBack })),
        !configured && caption('飞书客户主表尚未配置，可以先查看本地客户资料。'),
        customers.length ? h('div', { className: 'sales-actions sales-master-actions' },
          h('label', null, '客户 ', h('select', { value: id, disabled: busy, onChange: event => {
            setData(null);
            setFillPreview(null);
            setId(event.target.value);
          } }, ...customers.map(item => h('option', { key: item.id, value: item.id },
            item.name + ((item.owner?.name || (typeof item.owner === 'string' && item.owner)) ?
              ' · ' + (item.owner.name || item.owner) : ''))))),
          configured && selected?.capabilities?.edit && button(busy === 'upload' ? '正在上传…' : '手动上传飞书', { disabled: busy || !customer,
            className: 'sales-button sales-primary', onClick: () => void upload() }),
          configured && button(busy === 'preview' ? '正在读取…' : customer?.tableName ? '查看总表记录' : '预览自动填充', { disabled: busy || !customer, onClick: () => void seeChanges() }),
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
        id && !customer && !error && h(ReadStatus,{text:'正在读取客户…'}),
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
    function DealsPanel({ role, onCustomer }) {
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
          await dailyRequest(role, body, signal);
          if (signal?.aborted) return;
          refresh();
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
      return h('section', { className: 'sales-daily sales-deals', 'aria-label': '成交管理' },
        h('div', { className: 'sales-section-title' },
          h('h3', null, '成交确认与近 30 天记录'),
          quietButton('刷新成交', { disabled: Boolean(busy), onClick: refresh })),
        !scoped && !error && h(ReadStatus,{text:'正在读取历史记录…',compact:true}),
        scoped && !pending.length && !recent.length && caption('近期暂无成交。新成交请在客户卡中登记。'),
        pending.length > 0 && h(Fragment, null,
          h('h2', null, '可能成交了', h('small', null, 'AI 从聊天中识别，确认后计入业绩')),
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
                h('label', null, '成交日期', h('input', { type: 'date', max: crmToday(), value: draft.date, onChange: event => edit(row.id, 'date', event.target.value) }))),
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

    // These are different populations, not stages of a single conversion funnel.
    function reportMetrics(totals) {
      const metric = (key,alternate) => {
        const value = totals?.[key] ?? totals?.[alternate];
        return value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
      };
      const count = (key,unit) => metric(key) === null ? '—' : metric(key).toLocaleString('zh-CN') + ' ' + unit;
      const amount = (key,alternate) => metric(key,alternate) === null ? '—' : '¥' + metric(key,alternate).toLocaleString('zh-CN');
      return [
        ['新加好友',count('wechatAdded','位'),'本期新增客户','users','blue'],
        ['有效沟通',count('communicationConfirmed','位'),'按客户去重','message-circle','green'],
        ['打电话',count('phoneCalls','通'),'本期已计入','phone-call','teal'],
        ['确认成交',amount('saleAmount','salesAmount'),count('sales','单') + ' · 收款 ' + amount('paymentAmount','paidAmount'),'circle-check','indigo'],
      ];
    }
    function ReportMetrics({ totals, title = '当日数据', uploaded, total }) {
      return h('section',{className:'sales-report-funnel','aria-label':title},
        h('div',{className:'sales-toolbar'},
          h('strong',{style:{fontSize:'14px',color:'var(--heading)'}},title),
          total === 0 ? caption('暂无应传日报') : h(ReadCount,{title:'已传日报',value:uploaded,total})),
        h('div',{className:'sales-funnel-steps'},
          ...reportMetrics(totals).map(([name,value,desc,icon,tone]) =>
            h('div',{key:name,className:'sales-funnel-step','data-tone':tone || 'blue'},
              h('div',{className:'sales-funnel-step-head'},h('span',{className:'ds-metric-label'},visIcon(icon),name)),
              h('strong',null,value),h('span',{className:'sales-label'},desc)))));
    }

    // 团队历史批次核验（对接 GET /sales/m-api/team-cohort/history；未开灰度开关或无权时自动静默隐藏）
    function TeamCohortHistorySection({ defaultDate, maxDate }) {
      const [queryDate, setQueryDate] = useState(defaultDate || '');
      const [state, setState] = useState({ status: 'idle', data: null, error: '' });
      useEffect(() => {
        if (defaultDate && !queryDate) setQueryDate(defaultDate);
      }, [defaultDate, queryDate]);
      useEffect(() => {
        const controller = new AbortController();
        setState(prev => ({ ...prev, status: prev.data ? 'refreshing' : 'loading', error: '' }));
        const qs = queryDate ? '?date=' + encodeURIComponent(queryDate) : '';
        v2Request('/team-cohort/history' + qs, { signal: controller.signal }).then(result => {
          if (controller.signal.aborted) return;
          if (!result || !Array.isArray(result.batches)) {
            setState({ status: 'hidden', data: null, error: '' });
            return;
          }
          setState({ status: 'ready', data: result, error: '' });
        }).catch(failure => {
          if (controller.signal.aborted) return;
          if (failure?.status === 404 || failure?.status === 403) {
            setState({ status: 'hidden', data: null, error: '' });
          } else {
            setState({ status: 'error', data: null, error: failure?.message || '历史批次暂不可用' });
          }
        });
        return () => controller.abort();
      }, [queryDate]);
      if (state.status === 'idle' || state.status === 'hidden') return null;
      const batch = state.data?.batches?.[0] || null;
      const statusText = batch?.status === 'ok' ? '证据连续' : batch?.status === 'partial' ? '部分待补核' : '暂不可用';
      const statusTone = batch?.status === 'ok' ? 'green' : batch?.status === 'partial' ? 'orange' : '';
      const renderSide = (title, stats, extra) => h('div', { className: 'sales-team-cohort-card' },
        h('strong', { style: { fontSize: '12.5px', color: 'var(--heading)' } }, title),
        stats ? h('div', { className: 'sales-team-cohort-nums' },
          h('span', null, h('b', null, stats.total ?? 0), '进线'),
          h('span', null, h('b', null, stats.followed ?? 0), '有跟进依据'),
          h('span', null, h('b', null, stats.attemptOnly ?? 0), '仅尝试'),
          h('span', null, h('b', null, stats.noEvidence ?? 0), '暂无依据'),
          h('span', null, h('b', null, stats.actionable ?? 0), '可复核'),
          extra) : caption('该日期暂无可核验记录'));
      return h('details', { className: 'sales-disclosure' },
        h('summary', null, '团队历史批次归因核验' + (batch?.businessDate ? '（' + batch.businessDate + ' · ' + statusText + '）' : '')),
        h('div', { className: 'sales-toolbar' },
          h('label', { className: 'sales-label' }, '已截日批次 ',
            h('input', {
              type: 'date', value: queryDate || batch?.businessDate || '', max: maxDate || undefined,
              onChange: event => { if (event.target.value) setQueryDate(event.target.value); },
            })),
          batch && h('span', { className: 'sales-pill', 'data-tone': statusTone || undefined }, statusText)),
        state.status === 'loading' && h(ReadStatus, { text: '正在读取团队历史批次…', compact: true }),
        state.status === 'error' && caption(state.error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        batch && h(Fragment, null,
          h('div', { className: 'sales-team-cohort-grid' },
            renderSide('按获客归因（进线当日归属）', batch.acquisitionAttribution,
              batch.acquisitionAttribution?.transferredOut > 0 && h('span', null, h('b', null, batch.acquisitionAttribution.transferredOut), '后续转出')),
            renderSide('按处理归因（当前接手负责）', batch.handlingAttribution,
              batch.handlingAttribution?.transferredIn > 0 && h('span', null, h('b', null, batch.handlingAttribution.transferredIn), '转入承接'))),
          Array.isArray(batch.byTeam) && batch.byTeam.length > 0 && h('div', { className: 'sales-daily-table' },
            h('table', { 'aria-label': '按团队归因拆解' },
              h('thead', null, h('tr', null, ...['团队', '获客进线', '获客有依据', '处理承接', '处理有依据', '可复核'].map(label =>
                h('th', { key: label, scope: 'col' }, label)))),
              h('tbody', null, ...batch.byTeam.map(row => h('tr', { key: row.teamId },
                h('th', { scope: 'row' }, row.teamId),
                h('td', null, row.acquisitionAttribution?.total ?? 0),
                h('td', null, row.acquisitionAttribution?.followed ?? 0),
                h('td', null, row.handlingAttribution?.total ?? 0),
                h('td', null, row.handlingAttribution?.followed ?? 0),
                h('td', null, row.handlingAttribution?.actionable ?? 0))))))));
    }

    function reportBarCell(val, maxVal, tone = '', isMoney = false) {
      if (val == null || val === '' || !Number.isFinite(Number(val))) return '—';
      const num = Number(val);
      const width = maxVal > 0 && num > 0 ? Math.max(6, Math.min(100, Math.round((num / maxVal) * 100))) : 0;
      return h('div', { className: 'sales-cell-bar' },
        h('span', { className: 'sales-cell-bar-val' }, isMoney ? '¥' + num.toLocaleString('zh-CN') : num),
        h('div', { className: 'sales-cell-track' },
          h('div', { className: 'sales-cell-fill', 'data-tone': tone || undefined, style: { width: width + '%' } })));
    }

    function checkedDailyPreview(report) {
      if (typeof report?.today !== 'string' || typeof report.window?.label !== 'string' ||
          !Array.isArray(report.metrics) || !Array.isArray(report.rows) ||
          (report.activity != null && !Array.isArray(report.activity))) {
        throw new Error('日报数据不完整，请重新读取。');
      }
      return report;
    }
    function DailyDealDetails({ date, accountId = '', accountName = '', onCustomer, onClose }) {
      const [data, setData] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      useEffect(() => {
        const controller = new AbortController();
        setData(null);
        setLoading(true);
        setError('');
        const query = new URLSearchParams({ view: 'deal-details', date });
        if (accountId) query.set('accountId', accountId);
        fetch((teamMode ? teamApi + 'daily' : '/api/sales/daily') + '?' + query, { signal: controller.signal })
          .then(async response => {
            checkSession(response);
            const result = await response.json();
            if (!response.ok) throw new Error(result.error || '成交明细暂不可用');
            const summaryOk = Boolean(result?.summary && typeof result.summary === 'object' && !Array.isArray(result.summary));
            const accountOk = accountId
              ? result?.accountId === accountId
              : (result?.accountId === null || result?.accountId === undefined || result?.accountId === '');
            const rowsOk = Array.isArray(result?.dealDetails) &&
              result.dealDetails.every(row => row && typeof row === 'object' && !Array.isArray(row));
            if (!result || typeof result !== 'object' || Array.isArray(result) ||
                typeof result.date !== 'string' || result.date !== date || !accountOk || !summaryOk || !rowsOk) {
              throw new Error('成交明细响应不完整或与筛选条件不匹配，请重试。');
            }
            return result;
          })
          .then(result => { if (!controller.signal.aborted) setData(result); })
          .catch(failure => { if (!controller.signal.aborted) setError(failure.message || '读取成交明细失败'); })
          .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
      }, [date, accountId]);
      const isNum = value => typeof value === 'number' && Number.isFinite(value);
      const money = value => isNum(value) ? '¥' + value.toLocaleString('zh-CN') : '—';
      const countText = value => isNum(value) ? String(value) : '—';
      const items = Array.isArray(data?.dealDetails) ? data.dealDetails : [];
      const summary = data?.summary || null;
      return h('section', { className: 'sales-soft-card', 'aria-label': '当日成交明细' },
        h('div', { className: 'sales-toolbar' },
          h('strong', { style: { fontSize: '13.5px', color: 'var(--heading)' } },
            date + ' 成交明细' + (accountName ? ' · ' + accountName : '（团队合计）')),
          quietButton('收起明细', { onClick: onClose })),
        loading && h(ReadStatus, { text: '正在读取当日成交明细…', compact: true }),
        error && caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        data && summary && h(Fragment, null,
          caption('成交 ' + countText(summary.sales) + ' 单 · 金额 ' + money(summary.saleAmount) +
            ' · 收款 ' + countText(summary.payments) + ' 笔 · 已收 ' + money(summary.paymentAmount)),
          items.length > 0
            ? h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '团队当日成交明细' },
              h('thead', null, h('tr', null, ...['客户', '产品', '成交金额', '已收款', '成交日期', '登记销售', '当前负责人'].map(label =>
                h('th', { key: label, scope: 'col' }, label)))),
              h('tbody', null, ...items.map(row => h('tr', { key: row.dealId },
                h('th', { scope: 'row' },
                  onCustomer
                    ? h('button', { type: 'button', className: 'sales-link-button', onClick: () => onCustomer(row.customerId) }, row.customerName || row.customerId)
                    : (row.customerName || row.customerId),
                  row.readOnly && h('span', { className: 'sales-pill', style: { marginLeft: '6px' } }, '只读')),
                h('td', null, row.product || '—'),
                h('td', null, money(row.amount)),
                h('td', null, money(row.paid)),
                h('td', null, row.date || '—'),
                h('td', null, row.confirmedOwnerName || '—'),
                h('td', null, row.currentOwnerName || '—'))))))
            : caption('该统计窗口内暂无确认成交记录。')));
    }

    function DailyDashboard({ role, leads = [], masterName, onCustomer, initialDate = '', canUploadDaily, canBackfillAllDaily, canViewDealDetails, onMaster, onSettings, timezone }) {
      const [report, setReport] = useState(null);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      const [requestedDate, setDate] = useState(initialDate || '');
      useEffect(() => { if (initialDate) setDate(initialDate); }, [initialDate]);
      const [uploading, setUploading] = useState(false);
      const [uploadFeedback, setUploadFeedback] = useState(null);
      const [showBackfill, setShowBackfill] = useState(false);
      const [dealDetailScope, setDealDetailScope] = useState(null);
      const [ledger, setLedger] = useState(null);
      const [receivedAt,setReceivedAt] = useState(null);
      const [alertsError,setAlertsError] = useState('');
      const allowBackfill = canBackfillAllDaily != null ? Boolean(canBackfillAllDaily) : role === 'manager';
      const allowDealDetails = canViewDealDetails != null ? Boolean(canViewDealDetails) : role === 'manager';
      // Let the server choose today's business date, including the reporting cut-off.
      const today = report?.today || businessTimeInput(timezone).slice(0,10);
      const date = requestedDate || report?.date || today;
      const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
      useEffect(() => {
        const request = new AbortController();
        setReport(null);
        setError('');
        setLedger(null);
        setAlertsError('');
        dailyRequest(role, null, request.signal, 'personnel-preview', null, requestedDate).then(data => {
          if (!request.signal.aborted) {
            if (requestedDate && data?.date && data.date !== requestedDate) throw new Error('返回的日报日期不匹配，请重试。');
            setReport(checkedDailyPreview(data));
            setReceivedAt(Date.now());
          }
        }).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        if (role === 'manager' && teamMode) {
          salesApi('notification-status', null, request.signal).then(res => {
            if (!request.signal.aborted) setLedger(res);
          }, () => { if (!request.signal.aborted) setAlertsError('团队提醒暂时未能更新。'); });
        }
        return () => request.abort();
      }, [role, revision, requestedDate]);
      function chooseDate(day) {
        setUploadFeedback(null);
        setDate(day === today ? '' : day);
      }
      async function uploadDaily(action = 'daily-upload') {
        if (uploading) return;
        setUploading(true);
        setUploadFeedback(null);
        try {
          const { receipt, rows } = await dailyRequest(role,{action,date});
          if (!receipt || (Array.isArray(rows) && !rows.length)) throw new Error('没有取得日报回执，请核对工作号与飞书状态。');
          if (Array.isArray(rows) && rows.some(row => !row?.receipt)) throw new Error('部分工作号缺少日报回执，请刷新核对。');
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
      if (!report) return h('section', { className: 'sales-daily' },
        h(ReadStatus,{text:'正在读取' + (requestedDate || '今天') + '的人员日报…',error,retry:()=>setRevision(n=>n+1)}),
        error && button('返回今天', { onClick: () => {
          setDate('');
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
      return h('section', { className: 'sales-daily', 'aria-label': '团队日报' },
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
            receivedAt && h('span',{className:'sales-label',role:'status'},'更新于 ' + syncClock(receivedAt)),
            onMaster && quietButton(masterName, { onClick: onMaster }),
            allowDealDetails && quietButton(dealDetailScope && !dealDetailScope.accountId ? '收起成交明细' : '当日成交明细', {
              onClick: () => setDealDetailScope(cur => cur && !cur.accountId ? null : { accountId: '', accountName: '' }),
            }),
            allowBackfill && quietButton(showBackfill ? '收起历史补传' : '补传历史日报', { onClick: () => setShowBackfill(v => !v) }),
            quietButton('刷新', { disabled: uploading, onClick: () => setRevision(value => value + 1) }))),

        report.acquisitions && h('div',{className:'sales-acq', 'aria-label':'获客口径核对'},
          ...[['实际加微','actual','次'],['日报新增','daily','位'],['首次新客','first','位'],['当前持有','held','位']].map(([label,key,unit])=>
            h('div',{key},h('small',null,label),h('b',null,report.acquisitions[key]),h('small',null,unit))),
          h('p',null,'按同一客户当天首次有效添加归账 · 待认领新增 ',report.acquisitions.unclaimed,
            ' 位 · 存量待认领 ',report.acquisitions.unclaimedHeld || 0,' 位 · 原号待接管 ',report.acquisitions.takeoverHeld || 0,
            ' 位 · 归属冲突 ',report.acquisitions.conflictHeld || 0,
            ' 位 · 待核 ',report.acquisitions.pending,' 条 · 首获历史待核 ',report.acquisitions.unknownFirst,' 位')),
        mgrAlerts.length > 0 && h('div', { className: 'sales-redline-warn', role: 'status' },
          glyph('shield', 13),
          h('span', null, '待处理提醒：' + mgrAlerts.slice(0, 3).map(a => a.text).join('；') + (mgrAlerts.length > 3 ? ' 等 ' + mgrAlerts.length + ' 项' : '')),
          mgrAlerts.some(a => a.key.startsWith('permission:')) && quietButton('查看企微权限', { onClick: () => onSettings?.('wecom') })),

        alertsError && h(ReadStatus,{error:alertsError,compact:true,retry:()=>setRevision(n=>n+1)}),
        h(ReportMetrics,{totals,title:'团队日报',uploaded:uploadedCount,total:report.rows.length}),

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
                allowDealDetails && Number(row.sales || 0) > 0 && quietButton('成交明细', {
                  style: { marginLeft: '6px' },
                  onClick: () => setDealDetailScope(cur => cur?.accountId === row.id ? null : { accountId: row.id, accountName: row.name }),
                }),
                href && h('a', { href, target: '_blank', rel: 'noreferrer', style: { marginLeft: '6px', color: 'var(--blue)', textDecoration: 'none' } }, '查看 ↗')));
          })),
          h('tfoot', null, h('tr', null, h('th', { scope: 'row' }, '合计'), ...cells(totals, false), h('td'))))),

        allowDealDetails && dealDetailScope && h(DailyDealDetails, {
          key: date + ':' + (dealDetailScope.accountId || 'all'),
          date,
          accountId: dealDetailScope.accountId,
          accountName: dealDetailScope.accountName,
          onCustomer,
          onClose: () => setDealDetailScope(null),
        }),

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
        role === 'manager' && teamMode && h(TeamCohortHistorySection, {
          defaultDate: date < report.today ? date : yesterday,
          maxDate: yesterday,
        }),
        allowBackfill && showBackfill && h(DailyBackfillCard, { onDone: () => setRevision(value => value + 1) }),
        caption('有效沟通按上传或保存日统计，新增聊天截图、跟进记录、录音或核实的通话转录，同一客户每天计一次。打电话只按录音和核实的通话转录去重计次。成交按确认时间计。'));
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
        setLedger(null); setDirectory([]); setReport(null);
        void read(dailyRequest('manager', null, request.signal, 'personnel-preview').then(checkedDailyPreview), setReport, setError);
        void read(salesApi('notification-status', null, request.signal), setLedger, setLedgerError);
        if (admin) void read(salesApi('people', null, request.signal), result => setDirectory(result.people || []),setLedgerError);
        return () => request.abort();
      }, [admin, revision, data.person?.id]);
      if (!report) return h('section', { className: 'sales-daily' },
        h(ReadStatus,{error,text:'正在读取团队数据…'}),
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
        h(ReportMetrics,{totals:report.totals,title:'今日团队战报',uploaded:uploadedTeam,total:roster.size}),
        h('div', { className: 'sales-section-title' }, h('h3', null, '需要你处理')),
        (error || ledgerError) && h(ReadStatus,{error:error || ledgerError,retry:()=>setRevision(n=>n+1),compact:true}),
        alerts.length ? h('ul', { className: 'sales-items' }, ...alerts.map(row =>
          h('li', { className: 'sales-team-alert', key: row.key },
            h('span', null, h('i', { className: 'sales-dot-state', 'data-tone': row.tone, 'aria-hidden': true }), row.text),
            quietButton(row.label, { onClick: row.run })))) : !ledgerError && (ledger ? caption('没有要处理的事。') : h(ReadStatus,{text:'正在读取团队提醒…',compact:true})),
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
