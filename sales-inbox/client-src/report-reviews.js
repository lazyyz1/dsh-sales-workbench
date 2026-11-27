
    const conversationLabels = { effective: '聊到了具体业务', insufficient: '提了一句，不确定算不算', none: '没聊业务' };
    const confidenceLabel = confidence => ({ high: '比较确定', medium: '不太确定', low: '拿不准' })[confidence] || '';

    function BusinessFactNote({ item, onEdit, onRevoke }) {
      const fact = item.confirmation;
      if (!fact && !item.legacyIncomplete && !item.factHistory?.length) return null;
      return h('div', { className: 'sales-actions' },
        item.needsReview && caption(item.needsReview, { role: 'status' }),
        item.legacyIncomplete && caption('旧记录的时间或结果不完整，原记录已保留。'),
        item.factHistory?.length > 0 && h('details', null, h('summary', null, '以前的确认记录'),
          ...item.factHistory.map((row, index) => h('div', { key: row.eventId + ':' + index },
            caption([row.source, row.byName, row.at && when(row.at), row.confirmed ? '已确认' : '已撤销',
              row.confirmed ? row.reason : row.revokeReason]
              .filter(Boolean).join(' · ')),
            row.evidence?.length > 0 && evidenceList(row.evidence, '当时依据')))),
        item.canConfirm && fact && button(item.sourceLabel === '系统判断' ? '改一下' : '修订记录', { onClick: () => onEdit(item) }),
        item.canConfirm && fact && button('撤销确认', { onClick: () => onRevoke(item) }));
    }

    const reviewKinds = {
      communication: { label: '有效沟通', positive: 'effective', yes: '算有效', no: '不算', suggest: '让 AI 看看',
        statuses: conversationLabels, none: '没有有效沟通' },
      appointment: { label: '预约', positive: 'ready', yes: '算约上了', no: '没约成', suggest: '让 AI 看看约没约',
        statuses: { ready: '客户同意了具体时间', pending: '约了但时间没定', none: '没约' }, none: '没约成' },
      diagnosis: { label: '完成诊断', positive: 'completed', yes: '算完成了', no: '没完成', suggest: '让 AI 看看',
        statuses: { completed: '有完成诊断的记录', scheduled: '只是约了或在准备', unclear: '说完成了，还要确认', none: '没有诊断记录' }, none: '没完成诊断' },
    };

    function reviewVerdict(kind, suggestion, decision) {
      return suggestion ? (suggestion.status === (decision === 'none' ? 'none' : reviewKinds[kind].positive) ? 'adopt' : 'override') : undefined;
    }

    function DailyReviewCard({ kind, item, date, role, onUpdate, onEdit, onRevoke, batchChoice, onBatchChoice, locked }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [reason, setReason] = useState(item.confirmation?.reason || '');
      const spec = reviewKinds[kind];
      const draft = item.suggestion;
      const confirmed = item.confirmation;
      const confirmable = item.canConfirm && (!confirmed || item.stale) && (item.needsConfirmation || draft?.status === spec.positive);
      const positive = draft?.status === spec.positive;
      const appointmentTime = kind === 'appointment' && draft?.scheduledAt;
      const evidence = draft?.evidence || [];
      const quote = evidence.find(row => row.from === '客户') || evidence[0];
      const confidence = confidenceLabel(draft?.confidence);
      async function run(operation, decision) {
        setBusy(true);
        setError('');
        try {
          await dailyRequest(role, { action: kind + '-' + operation, id: item.id, date, version: item.version,
            decision, reason, ...(operation === 'confirm' && { aiVerdict: reviewVerdict(kind, draft, decision),
              onBehalfOf: item.onBehalfOf, eventId: confirmed?.eventId, revision: item.factHistory?.at(-1)?.revision }) });
          onUpdate();
        } catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      const disabled = busy || locked;
      const adopt = decision => ({ disabled, className: 'sales-button sales-small-button sales-primary',
        onClick: () => void run('confirm', decision) });
      return h('article', { className: 'sales-conversation-card', 'aria-label': item.name + ' · ' + spec.label },
        h('div', { className: 'sales-grade-assessment-head' },
          h('div', { className: 'sales-actions' }, h('strong', null, item.name), h('small', { className: 'sales-label' }, spec.label),
            role === 'manager' && item.owner?.name && h('small', { className: 'sales-label' },
              item.onBehalfOf ? '代办 · ' + item.owner.name : item.owner.name)),
          draft ? pill('AI 觉得：' + (appointmentTime ? '已约 ' + appointmentTime.slice(5).replace('T', ' ').replace('-', '/') : spec.statuses[draft.status] || '待确认')
            + (confidence ? ' · ' + confidence : ''), 'blue')
            : item.sourceLabel && pill(item.sourceLabel)),
        error && caption(error, { role: 'alert' }),
        draft ? h(Fragment, null,
          draft.reason && caption(draft.reason),
          quote && h('p', { className: 'sales-review-quote' }, '“' + quote.text + '”',
            quote.at && h('span', { className: 'sales-label' }, ' · ' + clock(quote.at))),
          draft.completedOn && caption('实际完成日期 · ' + draft.completedOn))
          : h('div', { className: 'sales-actions' }, caption('当天有 ' + item.sourceCount + ' 条记录'),
            quietButton(busy ? '核对中…' : spec.suggest, { disabled, onClick: () => void run('suggest') })),
        confirmed && caption([item.sourceLabel, confirmed.byName, confirmed.at && when(confirmed.at), confirmed.reason,
          confirmed.scheduledAt && '预约 ' + confirmed.scheduledAt.replace('T', ' ')].filter(Boolean).join(' · ')),
        draft && confirmable && h(Fragment, null,
          kind === 'communication' && !positive && draft.status !== 'none' && h('label', { className: 'sales-form' }, '觉得算有效的话，写一句当天聊了什么业务',
            h('input', { type: 'text', maxLength: 200, value: reason, onChange: event => setReason(event.target.value) })),
          h('div', { className: 'sales-actions' },
            (positive || kind === 'communication' && draft.status !== 'none') && quietButton(
              appointmentTime ? '确认 ' + appointmentTime.slice(11, 16) : spec.yes, adopt(kind === 'communication' ? 'effective' : undefined)),
            draft.status === 'none' ? quietButton('确认' + spec.none, adopt('none'))
              : kind !== 'appointment' && quietButton(spec.no, { disabled, onClick: () => void run('confirm', 'none') }),
            kind === 'appointment' ? quietButton('改时间 / 不算', { disabled, onClick: () => onEdit(item) })
              : quietButton('改一下', { disabled, onClick: () => onEdit(item) })),
          kind === 'communication' && positive && h('details', null, h('summary', null, '补充说明'),
            h('input', { type: 'text', 'aria-label': '补充说明', maxLength: 200, value: reason, onChange: event => setReason(event.target.value) }))),
        kind === 'appointment' && draft && confirmable && draft.status !== 'none' &&
          h('details', null, h('summary', null, '直接记为没约成'),
            quietButton(spec.no, { disabled, onClick: () => void run('confirm', 'none') })),
        draft && !confirmed && !item.canConfirm && caption('负责的销售确认后，才算进日报。'),
        evidence.length > 0 && h('details', null, h('summary', null, '看聊天原话'), evidenceList(evidence, spec.label + '的原话')),
        onBatchChoice && h('label', { className: 'sales-actions' }, h('input', { type: 'checkbox', checked: Boolean(batchChoice), disabled,
          onChange: event => onBatchChoice(event.target.checked) }), '上传日报时，按「' + spec.none + '」算'),
        h(BusinessFactNote, { item, onEdit, onRevoke }));
    }

    const reviewedMetrics = {
      conversation: ['communicationConfirmed', 'communicationPending', '位待确认'],
      booking: ['appointmentConfirmed', 'appointmentPending', '位待确认'],
      diagnosis: ['diagnosisConfirmed', 'diagnosisPending', '位待确认'],
    };

    function DossierFields({ dossier }) {
      if (!dossier) return null;
      const values = Object.values(dossier.fields).filter(item => item.value || item.manual || item.candidates?.length || item.withdrawn);
      const source = item => caption([when(item.at), item.actor === '销售' ? '销售记录' : '客户自述', '“' + item.excerpt + '”'].join(' · '));
      return h(Fragment, null,
        dossier.unresolvedIdentity && caption('以前有个同名客户，不确定是不是同一个人。', { role: 'status' }),
        values.length ? h('dl', { className: 'sales-facts sales-master-facts' },
          ...values.map(item => h('div', { key: item.label },
            h('dt', null, item.label), h('dd', null, item.value ? item.value + (item.manual ? ' · 人工修正' : '') :
              item.manual ? '已人工清空' : item.withdrawn ? '已撤回或未批准' : '待确认'),
            item.items?.length > 0 && h('details', null, h('summary', null, '查看各项依据（' + item.items.length + '）'),
              ...item.items.map(evidence => h('div', { key: evidence.id }, h('strong', null, evidence.value), source(evidence)))),
            item.candidates?.length > 0 && h('details', null, h('summary', null, item.manual ? '与人工值不同的聊天依据' : '可能是这几位'),
              ...item.candidates.map(evidence => h('div', { key: evidence.id }, h('strong', null, evidence.value), source(evidence)))))))
          : caption('聊天中暂未识别到明确的客户资料。'));
    }

    function CustomerDossier({ lead, role, canEdit, onLoaded }) {
      const [dossier, setDossier] = useState(null);
      const [error, setError] = useState('');
      const [editing, setEditing] = useState(false);
      const [busy, setBusy] = useState(false);
      const [repair, setRepair] = useState(null);
      const [sorting, setSorting] = useState(false);
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        const request = new AbortController();
        dailyRequest(role, null, request.signal, 'customer-dossier', lead.id).then(data => {
          if (!request.signal.aborted) setDossier(data);
        }).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        return () => request.abort();
      }, [role, lead.id, lead.events?.length, lead.chatFacts?.version, revision]);
      useEffect(() => { if (dossier) onLoaded?.(dossier); }, [dossier, onLoaded]);

      async function save(changes) {
        setBusy(true);
        setError('');
        try {
          setDossier(await dailyRequest(role, { action: 'dossier-edit', id: lead.id, version: dossier.version, changes }));
          setEditing(false);
        } catch (error) {
          setError(error.message);
          setRevision(value => value + 1);
        } finally { setBusy(false); }
      }

      async function organize(preview) {
        setBusy(true);
        setSorting(!preview);
        setError('');
        setRepair(null);
        try {
          const result = await dailyRequest(role, { id: lead.id, retry: dossier.history?.state === 'failed',
            action: preview ? 'dossier-repair-preview' : 'dossier-organize' });
          if (preview) setRepair(result);
          else setDossier(result);
        } catch (error) {
          setError(error.message);
        } finally { setBusy(false); setSorting(false); }
      }

      function submit(event) {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const changes = Object.fromEntries(Object.entries(dossier.fields)
          .filter(([key,item]) => values.get(key).trim() !== item.value)
          .map(([key]) => [key, { value: values.get(key) }]));
        if (changes.contact) changes.contact.reason = values.get('contactCorrectionReason');
        if (!Object.keys(changes).length) { setEditing(false); return; }
        void save(changes);
      }
      const rows = dossier?.activities || [];
      const history = dossier?.history;
      const progress = { complete: '历史资料整理完成', pending: '历史资料待继续整理', organizing: '正在整理历史资料',
        failed: '历史资料部分失败，可重试', unavailable: '历史资料等待配置分析模型' };
      return h('section', { className: 'sales-section', 'aria-label': '客户档案' },
        h('div', { className: 'sales-actions' }, h('h3', null, '客户档案'),
          canEdit && dossier && button(editing ? '收起修正' : '修正资料', {
            disabled: busy, onClick: () => setEditing(value => !value),
          })),
        error && caption(error, { role: 'alert' }),
        !dossier && !error && caption('正在读取客户档案…', { role: 'status' }),
        history?.total > 0 && caption((sorting ? '正在整理历史资料' : progress[history.state]) + ' · ' +
          history.done + ' / ' + history.total + ' 条', { role: 'status' }),
        history?.previewOnly && caption('历史资料仅开放差异预览。'),
        history?.total > 0 && !['unavailable', 'complete'].includes(history.state) && h('div', { className: 'sales-actions' },
          button('预览下一批资料差异', { disabled: busy, onClick: () => void organize(true) }),
          canEdit && !history.previewOnly && button(history.state === 'failed' ? '重试历史整理' : '继续整理历史资料',
            { disabled: busy, onClick: () => void organize(false) })),
        repair && h('details', { open: true }, h('summary', null, '本批差异预览'),
          caption('预计整理到 ' + repair.done + ' / ' + repair.total + ' 条 · 当前档案与飞书均未写入'),
          repair.state === 'failed' && caption('本批分析失败，已完成范围保留。', { role: 'alert' }),
          ...((repair.changes || []).map(item => caption(item.label + ' · ' + (item.preserved ? '保留人工值 ' + (item.after || '已清空') :
            (item.before || '待补充') + ' → ' + (item.after || '待补充')), { key: item.field }))),
          ...[['新增自动事实', repair.added], ['旧自动事实失效', repair.inactive]].filter(([,items]) => items?.length)
            .map(([label, items]) => h('details', { key: label }, h('summary', null, label + '（' + items.length + '）'),
              ...items.map(item => caption((dossier.fields[item.field]?.label || item.field) + ' · ' + item.value + ' · “' + item.excerpt + '”',
                { key: item.id })))),
          repair.summary?.after && caption('飞书摘要预览 · ' + repair.summary.after)),
        dossier && !editing && h(DossierFields, { dossier }),
        editing && dossier && h('form', { className: 'sales-form', onSubmit: submit, key: dossier.version },
          ...Object.entries(dossier.fields).map(([key,item]) => h('div', { key },
            h('label', null, item.label, h('textarea', { name: key, defaultValue: item.value, rows: 1, maxLength: 800, disabled: busy })),
            key === 'contact' && h('label', null, '联系限制修正依据', h('input', { name: 'contactCorrectionReason', maxLength: 500, disabled: busy })),
            item.manual && button('恢复自动整理', { disabled: busy, onClick: () => void save({ [key]: { restore: true } }) }))),
          button(busy ? '保存中…' : '保存修正', { type: 'submit', disabled: busy })),
        dossier && h('details', { className: 'sales-customer-disclosure' },
          h('summary', null, '跟进过程（' + rows.length + '）'),
          rows.length ? h('ol', { className: 'sales-grade-evidence' },
            ...rows.map(item => h('li', { key: item.id }, caption(when(item.at) + ' · ' + item.type),
              h('span', null, item.detail), item.excerpt && h('details', null,
                h('summary', null, '查看聊天依据'), h('p', null, item.excerpt)))))
            : caption('暂无实质跟进记录。')));
    }
