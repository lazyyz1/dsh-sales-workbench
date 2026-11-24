
    function CustomerMaster({ role, customers, initialId, onBack, onCustomer, configured }) {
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
        try { setFillPreview(await dailyRequest(role, null, undefined, 'customer-fill-preview', id)); }
        catch (error) { setError(error.message); }
        finally { setBusy(false); }
      }
      const receipt = customer?.receipt;
      const syncLabel = customer?.queued?.issue || (customer?.queued ? '已排入自动同步' : null) ||
        { unconfigured: '飞书客户主表尚未配置', 'not-uploaded': '尚未上传',
        synced: receipt?.written === false ? '已核对，无需写入' : '已上传', updated: '有更新待上传',
        'needs-review': '待核对上次同步', retryable: '上次未发送，可重试' }[customer?.syncState];
      return h('section', { className: 'sales-daily', 'aria-label': '飞书客户主表' },
        h('div', { className: 'sales-sync-head' },
          h('h2', null, '飞书客户主表'),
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
          configured && button('预览自动填充', { disabled: busy || !customer, onClick: () => void seeChanges() }),
          customer?.url && h('a', { href: receipt?.target === customer.url && receipt?.url ? receipt.url : customer.url,
            target: '_blank', rel: 'noreferrer' }, '打开飞书客户主表')) : caption('暂无客户'),
        error && h('div', { className: 'sales-actions' }, caption(error, { role: 'alert' }),
          !customer && button('重新读取', { onClick: () => setRevision(value => value + 1) })),
        syncLabel && h('p', { role: 'status', className: 'sales-master-receipt' },
          syncLabel + (receipt?.at ? ' · 上次核验 ' + when(receipt.at) : '') +
            (receipt?.protectedCount ? ' · 保留 ' + receipt.protectedCount + ' 项原值' : '')),
        fillPreview?.id === id && h('section', { className: 'sales-section', 'aria-label': '飞书填充差异' },
          h('h3', null, '飞书填充差异'),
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

    function DailyDashboard({ role, masterCustomers, masterConfigured, masterOpen, selectedId, onCustomer, canUploadDaily }) {
      const [report, setReport] = useState(null);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      const [date, setDate] = useState(() => singaporeInput().slice(0, 10));
      const [uploading, setUploading] = useState(false);
      const [uploadFeedback, setUploadFeedback] = useState(null);
      const [editor, setEditor] = useState(null);
      const [factBusy, setFactBusy] = useState(false);
      const [factError, setFactError] = useState('');
      const [reviewFilter, setReviewFilter] = useState('all');
      const [batchChoices, setBatchChoices] = useState({});
      const showMaster = masterOpen && masterCustomers;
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
      async function uploadDaily() {
        setUploading(true);
        setUploadFeedback(null);
        try {
          const choices = report.pendingReviews.filter(item => batchChoices[item.kind + '|' + item.id])
            .map(({ kind, id }) => ({ kind, id, decision: 'none' }));
          const { receipt } = await dailyRequest(role, { action: 'daily-confirm-upload', date,
            version: report.batchVersion, decisions: choices });
          setUploadFeedback({ text: receipt.created ? '已上传到飞书' : '飞书日报原行已更新' });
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
          await dailyRequest(role, { id: item.id, date, action: kind + '-confirm', eventId: item.confirmation?.eventId, ...fields });
          setEditor(null);
          setRevision(value => value + 1);
        } catch (error) {
          setFactError(error.message);
        } finally { setFactBusy(false); }
      }
      const factActions = kind => ({
        onEdit: item => setEditor({ kind, item }),
        onRevoke: item => {
          if (window.confirm('撤销后将更新该日期的日报，历史记录会保留。')) void editFact(kind, item, { operation: 'revoke' });
        },
      });
      if (showMaster) {
        return h(CustomerMaster, { role, customers: masterCustomers, initialId: selectedId, onCustomer, configured: masterConfigured,
          onBack: () => { window.location.hash = '#sales-daily'; } });
      }
      if (!report) return h('section', { className: 'sales-daily' }, caption(error || '正在读取人员日报…', { role: error ? 'alert' : 'status' }),
        error && button('返回今天', { onClick: () => {
          setDate(singaporeInput().slice(0, 10));
          setRevision(value => value + 1);
        } }));
      const max = Math.max(1, ...report.rows.map(row => row.wechatAdded));
      const activity = report.activity || [];
      const activityById = new Map(activity.map(row => [row.id, row]));
      const reviewItems = items => items.filter(item => reviewFilter === 'all' ||
        (reviewFilter === 'pending' ? item.needsConfirmation : item.sourceLabel === '系统判定'));
      const reviewLabels = {
        communication: { topic: '有效沟通', effective: '有具体业务交流', none: '无有效沟通' },
        appointment: { topic: '预约', effective: '已达成预约', none: '未达成预约' },
        diagnosis: { topic: '诊断', effective: '已完成诊断', none: '未完成诊断' },
      };
      const batchReady = report.pendingReviews.every(item => item.decision || batchChoices[item.kind + '|' + item.id]);
      const tile = (label, value, pending, pendingLabel = '待确认') => h('div', { className: 'sales-daily-kpi' },
        h('span', null, label), h('strong', null, value),
        h('small', { className: 'sales-kpi-meta', 'data-pending': Boolean(pending) },
          pending ? pending + ' 位' + pendingLabel : pending === undefined ? '企微实际添加' : value ? '已确认' : '暂无确认'));
      const cells = (row, withBar) => report.metrics.map(({ id, status }) => {
        const reviewed = reviewedMetrics[id];
        const value = id === 'wechatAdded'
          ? h('span', { className: 'sales-daily-meter' }, h('strong', null, row.wechatAdded),
            withBar && row.wechatAdded > 0 && h('i', { 'aria-hidden': true, style: { width: 42 * row.wechatAdded / max + 'px' } }))
          : reviewed
            ? h('span', { className: 'sales-conversation-count' }, h('strong', null, row[reviewed[0]]),
              row[reviewed[1]] > 0 && h('small', { className: 'sales-muted' }, row[reviewed[1]] + ' ' + reviewed[2]))
            : h('span', { className: 'sales-muted', 'aria-label': status }, '—');
        return h('td', { key: id }, value);
      });
      const showReceipts = role === 'manager' || teamMode;
      return h('section', { className: 'sales-daily', 'aria-label': role === 'manager' ? '团队日报' : '我的日报' },
        h('div', { className: 'sales-list-head' },
          h('div', { className: 'sales-actions' },
            h('label', null, '统计日期 ', h('input', { type: 'date', value: date, max: report.today, disabled: uploading, onChange: event => {
              if (event.target.value) { setUploadFeedback(null); setEditor(null); setDate(event.target.value); }
            } })),
            date !== report.today && button('回到今天', { disabled: uploading, onClick: () => { setUploadFeedback(null); setEditor(null); setDate(report.today); } })),
          h('div', { className: 'sales-actions' },
            button('刷新日报', { onClick: () => setRevision(value => value + 1) }),
            canUploadDaily && button(uploading ? '正在上传…' : '确认并上传', {
              className: 'sales-button sales-primary', disabled: uploading || !batchReady, onClick: () => void uploadDaily(),
            }))),
        uploadFeedback && caption(uploadFeedback.text, { role: uploadFeedback.error ? 'alert' : 'status' }),
        factError && caption(factError, { role: 'alert' }),
        canUploadDaily && report.pendingReviews.length > 0 && h('details', { open: true },
          h('summary', null, '本次提交待确认 ' + report.pendingReviews.length + ' 项'),
          h('ul', null, report.pendingReviews.map(item => {
            const key = item.kind + '|' + item.id;
            const labels = reviewLabels[item.kind];
            const name = item.name + ' · ' + labels.topic;
            return h('li', { key }, h('strong', null, name),
              item.result && caption(item.result),
              item.decision ? caption('确认并上传时登记为「' + labels[item.decision] + '」')
                : item.canConfirmNegative ? h('label', null, h('input', { type: 'checkbox', checked: Boolean(batchChoices[key]),
                  disabled: uploading, onChange: event => setBatchChoices(current => ({ ...current, [key]: event.target.checked })) }),
                '确认' + labels.none)
                  : caption('请先核对聊天或登记实际业务结果。'));
          }))),
        report.manualTargets?.length > 0 && !editor && button('人工登记业务事实', {
          onClick: () => setEditor({ kind: 'communication', item: report.manualTargets[0] }),
        }),
        editor && h('form', { className: 'sales-form', onSubmit(event) {
          event.preventDefault();
          const fields = Object.fromEntries(new FormData(event.currentTarget));
          void editFact(editor.kind, editor.item, { ...fields, manual: true });
        } },
          h('div', { className: 'sales-actions' },
            h('label', null, '客户 ', h('select', { value: editor.item.id, disabled: Boolean(editor.item.confirmation),
              onChange: event => setEditor({ ...editor, item: report.manualTargets.find(row => row.id === event.target.value) }) },
              ...report.manualTargets.map(row => h('option', { key: row.id, value: row.id }, row.name)))),
            h('label', null, '事项 ', h('select', { value: editor.kind, disabled: Boolean(editor.item.confirmation),
              onChange: event => setEditor({ ...editor, kind: event.target.value }) },
              h('option', { value: 'communication' }, '有效沟通'), h('option', { value: 'appointment' }, '预约'),
              h('option', { value: 'diagnosis' }, '完成诊断')))),
          h('label', null, editor.kind === 'appointment' ? '客户同意时间（新加坡时间）' : '实际发生时间（新加坡时间）',
            h('input', { type: 'datetime-local', name: 'occurredAt', required: true,
              defaultValue: editor.item.confirmation?.occurredAt
                ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Singapore', dateStyle: 'short', timeStyle: 'short' })
                  .format(new Date(editor.item.confirmation.occurredAt)).replace(' ', 'T')
                : '' })),
          editor.kind === 'appointment' && h('label', null, '约定时间 ',
            h('input', { type: 'datetime-local', name: 'scheduledAt',
              defaultValue: editor.item.confirmation?.scheduledAt || '' })),
          h('select', { name: 'decision', 'aria-label': '确认结果', key: editor.kind,
            defaultValue: editor.item.confirmation?.decision || 'effective' },
            h('option', { value: 'effective' }, { communication: '有效沟通', appointment: '已达成预约', diagnosis: '已完成诊断' }[editor.kind]),
            h('option', { value: 'none' }, { communication: '无有效沟通', appointment: '未达成预约', diagnosis: '未完成诊断' }[editor.kind])),
          h('label', null, '事实和依据', h('textarea', { name: 'reason', required: true, maxLength: 200,
            defaultValue: editor.item.confirmation?.reason || '' })),
          h('div', { className: 'sales-actions' }, button('保存事实', { type: 'submit', disabled: factBusy }),
            button('取消登记', { onClick: () => setEditor(null) }))),
        report.availableDates.length > 0 && h('div', { className: 'sales-actions sales-personnel-dates', 'aria-label': '有记录的日期' },
          h('span', { className: 'sales-muted' }, '有记录的日期'),
          ...report.availableDates.slice(0, 6).map(day => button(day, {
            key: day, className: 'sales-button sales-personnel-date', 'aria-pressed': day === date,
            disabled: uploading, onClick: () => { setUploadFeedback(null); setEditor(null); setDate(day); },
          }))),
        h('div', { className: 'sales-daily-kpis' },
          tile('成功加微', report.totals.wechatAdded),
          tile('有效沟通', report.totals.communicationConfirmed, report.totals.communicationPending, '待核'),
          tile('预约', report.totals.appointmentConfirmed, report.totals.appointmentPending),
          tile('实际完成诊断', report.totals.diagnosisConfirmed, report.totals.diagnosisPending)),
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
              showReceipts && h('td', null, activity?.dailyStatus || '未产生业务',
                activity?.syncState === 'updated' && caption('有更新待上传'),
                receipt && h('a', { href: receipt.url, target: '_blank', rel: 'noreferrer' }, ' · 上次回执')));
          })),
          h('tfoot', null, h('tr', null, h('th', { scope: 'row' }, '合计'), ...cells(report.totals, false),
            ...['followed', 'chatFollowed', 'manualFollowed'].map(key => h('td', { key }, report.activityTotal?.[key] ?? 0)),
            h('td', null, activity.reduce((sum, item) => sum + item.followEvents, 0)),
            h('td', null, activity.reduce((sum, item) => sum + item.phoneCustomers, 0)),
            showReceipts && h('td', null, activity.filter(item => item.receipt).length + ' / ' + report.rows.length))))),
        caption('按客户负责人归属，同一天同一客户去重。统计日期使用新加坡时间。'),
        report.firstResponse && h('section', { 'aria-label': '首响统计' }, h('h2', null, '首响统计'),
          h('div', { className: 'sales-daily-table' }, h('table', null,
            h('thead', null, h('tr', null, ...['销售', '平均用时（分钟）', '中位用时（分钟）', '超时', '未知']
              .map(label => h('th', { key: label, scope: 'col' }, label)))),
            h('tbody', null, ...report.firstResponse.map(row => h('tr', { key: row.id },
              h('th', { scope: 'row' }, row.name), h('td', null, row.averageMinutes ?? '—'),
              h('td', null, row.medianMinutes ?? '—'), h('td', null, row.overdue), h('td', null, row.unknown))))))),
        h('div', { className: 'sales-actions', role: 'group', 'aria-label': '日报事项筛选' },
          ...[['all', '全部事项'], ['pending', role === 'manager' ? '待确认' : '待你确认'],
            ...(role === 'manager' ? [['system', '系统判定']] : [])].map(([value, label]) =>
            button(label, { key: value, 'aria-pressed': reviewFilter === value, onClick: () => setReviewFilter(value) }))),
        reviewItems(report.reviews).length > 0 && h('section', { 'aria-label': '沟通核对' },
          h('h2', null, '沟通核对'),
          ...reviewItems(report.reviews).map(item => h(CommunicationReview, {
            key: item.id, item, date, role, ...factActions('communication'), onUpdate: () => setRevision(value => value + 1),
          }))),
        reviewItems(report.appointments).length > 0 && h('section', { 'aria-label': '预约核对' },
          h('h2', null, '预约核对'),
          ...reviewItems(report.appointments).map(item => h(AppointmentReview, {
            key: item.id, item, date, role, ...factActions('appointment'), onUpdate: () => setRevision(value => value + 1),
          }))),
        reviewItems(report.diagnoses).length > 0 && h('section', { 'aria-label': '诊断完成核对' },
          h('h2', null, '诊断完成核对'),
          ...reviewItems(report.diagnoses).map(item => h(DiagnosisReview, {
            key: item.id, item, date, role, ...factActions('diagnosis'), onUpdate: () => setRevision(value => value + 1),
          }))),
        h('details', { className: 'sales-personnel-sources' }, h('summary', null, '查看统计口径和缺少的数据'),
          h('dl', null, ...report.metrics.map(metric => h(Fragment, { key: metric.id },
            h('dt', null, h('strong', null, metric.label)), h('dd', { className: 'sales-muted' }, metric.detail))))),
        date === report.today && h(Fragment, null, h('h2', null, '到期与逾期待办'),
          report.overdueDaily?.length > 0 && h('ul', { 'aria-label': '昨日日报待确认' },
            report.overdueDaily.map(row => h('li', { key: row.id }, row.name + '昨日日报待确认 ' + row.needsConfirmation + ' 项'))),
          report.pending.length ? h('div', { className: 'sales-daily-pending' }, ...report.pending.map(item =>
            h('button', { key: item.id, type: 'button', className: 'sales-daily-todo', onClick: () => onCustomer(item.id) },
              h('span', { className: 'sales-daily-person' }, gradeLabel(item.grade), h('strong', null, item.name)),
              h('span', { className: 'sales-daily-step' }, item.nextStep),
              h('span', { className: 'sales-muted' }, item.owner + ' · ' + item.nextAt),
              h('span', { className: 'sales-status', 'data-stage': item.overdue ? '逾期' : '今日到期' }, item.overdue ? '逾期' : '今日到期'))))
            : caption('当前没有到期或逾期待办。')));
    }
