
    const conversationLabels = { effective: '聊到了具体业务', insufficient: '提了一句，不确定算不算', none: '没聊业务' };
    const confidenceLabel = confidence => ({ high: '比较确定', medium: '不太确定', low: '拿不准' })[confidence] || '';

    function BusinessFactNote({ item, onEdit, onRevoke, locked }) {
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
        item.canConfirm && (fact || item.revokedByOwner) && button(item.revokedByOwner ? '重新登记' :
          item.source === 'system' ? '改一下' : '修订记录', { disabled: locked, onClick: () => onEdit(item) }),
        item.canConfirm && fact && button('撤销确认', { disabled: locked, onClick: () => onRevoke(item) }));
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

    function DailyReviewCard({ kind, item, date, role, onUpdate, onEdit, onRevoke, locked }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [reason, setReason] = useState(item.confirmation?.reason || '');
      const spec = reviewKinds[kind];
      const draft = item.suggestion;
      const confirmed = item.confirmation;
      const confirmable = item.canConfirm && (!confirmed || item.stale) && Boolean(draft);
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
              onBehalfOf: item.onBehalfOf, eventId: item.factHistory?.at(-1)?.eventId || confirmed?.eventId, revision: item.factHistory?.at(-1)?.revision }) });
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
          draft ? pill('AI 判断 · ' + (appointmentTime ? '已约 ' + appointmentTime.slice(5).replace('T', ' ').replace('-', '/') : spec.statuses[draft.status] || '未识别')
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
        item.source === 'manual' && caption(item.revokedByOwner ? '人工已撤销，未计入日报。'
          : confirmed?.decision === 'none' ? '人工认定未达成，未计入日报。' : '人工已确认，已计入日报。'),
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
        item.aiRecognized && caption('已计入日报，可由负责销售修改。'),
        evidence.length > 0 && h('details', null, h('summary', null, '看聊天原话'), evidenceList(evidence, spec.label + '的原话')),
        h(BusinessFactNote, { item, onEdit, onRevoke, locked: disabled }));
    }

    const reviewedMetrics = {
      conversation: ['communicationConfirmed', 'communicationAiRecognized'],
      booking: ['appointmentConfirmed', 'appointmentAiRecognized'],
      diagnosis: ['diagnosisConfirmed', 'diagnosisAiRecognized'],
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
