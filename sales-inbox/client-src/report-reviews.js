
    const conversationLabels = { effective: '有具体业务交流', insufficient: '提到业务，交流待证实', none: '未见具体业务交流' };
    const confidenceLabel = confidence => ({ high: '把握高', medium: '把握一般', low: '把握低' })[confidence] || '';

    function BusinessFactNote({ item, onEdit, onRevoke }) {
      const fact = item.confirmation;
      if (!fact && !item.legacyIncomplete && !item.factHistory?.length) return null;
      return h('div', { className: 'sales-actions' },
        item.needsReview && caption(item.needsReview, { role: 'status' }),
        item.legacyIncomplete && caption('旧记录的时间或结果不完整，原记录已保留。'),
        item.factHistory?.length > 0 && h('details', null, h('summary', null, '确认历史与依据'),
          ...item.factHistory.map((row, index) => h('div', { key: row.eventId + ':' + index },
            caption([row.source, row.byName, row.at && when(row.at), row.confirmed ? '已确认' : '已撤销',
              row.confirmed ? row.reason : row.revokeReason]
              .filter(Boolean).join(' · ')),
            row.evidence?.length > 0 && evidenceList(row.evidence, '当时依据')))),
        item.canConfirm && fact && button(item.sourceLabel === '系统判定' ? '改判' : '修订记录', { onClick: () => onEdit(item) }),
        item.canConfirm && fact && button('撤销确认', { onClick: () => onRevoke(item) }));
    }

    function CommunicationReview({ item, date, role, onUpdate, onEdit, onRevoke }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [reason, setReason] = useState(item.confirmation?.reason || '');
      async function run(action, decision) {
        setBusy(true);
        setError('');
        try {
          await dailyRequest(role, { action, id: item.id, date, version: item.version, decision, reason });
          onUpdate();
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      const draft = item.suggestion;
      return h('article', { className: 'sales-conversation-card', 'aria-label': item.name },
        h('div', { className: 'sales-grade-assessment-head' },
          h('div', { className: 'sales-person' }, h('strong', null, item.name), caption(item.owner.name)),
          h('span', { className: 'sales-sync-tag' }, item.sourceLabel + (item.confirmation
            ? item.confirmation.decision === 'effective' ? ' · 有效' : ' · 无有效沟通'
            : item.revokedByOwner ? ' · 已撤销' : ''))),
        error && caption(error, { role: 'alert' }),
        draft ? h(Fragment, null,
          h('strong', null, 'AI 核对 · ' + conversationLabels[draft.status]),
          caption(draft.reason),
          evidenceList(draft.evidence, '沟通依据'))
          : h('div', { className: 'sales-actions' },
            caption(item.sourceCount + ' 条当天记录可核对'),
            button(busy ? '核对中…' : 'AI 核对', { disabled: busy, onClick: () => void run('communication-suggest') })),
        item.confirmation && caption(item.confirmation.byName + ' · ' + when(item.confirmation.at) +
          (item.confirmation.reason ? ' · ' + item.confirmation.reason : '')),
        draft && item.canConfirm && (!item.confirmation || item.stale) && h(Fragment, null,
          h('label', { className: 'sales-form' }, draft.status === 'effective' ? '补充说明（选填）' : '如确认为有效，补充当天的业务依据',
            h('input', { type: 'text', maxLength: 200, value: reason, onChange: event => setReason(event.target.value) })),
          h('div', { className: 'sales-actions' },
            button('确认有效', { disabled: busy, onClick: () => void run('communication-confirm', 'effective') }),
            button('确认无有效沟通', { disabled: busy, onClick: () => void run('communication-confirm', 'none') }))),
        draft && !item.confirmation && !item.canConfirm && caption('由负责人确认后计入日报。'),
        h(BusinessFactNote, { item, onEdit, onRevoke }));
    }

    const appointmentLabels = { ready: '客户已同意具体时间', pending: '预约待确认', none: '未见预约' };

    function AppointmentReview({ item, date, role, onUpdate, onEdit, onRevoke }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const draft = item.suggestion;
      const confirmed = item.confirmation;
      async function run(action, decision) {
        setBusy(true);
        setError('');
        try {
          await dailyRequest(role, { action, id: item.id, date, version: item.version, decision });
          onUpdate();
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      return h('article', { className: 'sales-conversation-card', 'aria-label': item.name },
        h('div', { className: 'sales-grade-assessment-head' },
          h('div', { className: 'sales-person' }, h('strong', null, item.name), caption(item.owner.name)),
          h('span', { className: 'sales-sync-tag' }, item.sourceLabel + (confirmed
            ? confirmed.decision === 'none' ? ' · 无预约' : ' · 有预约'
            : item.revokedByOwner ? ' · 已撤销' : ''))),
        error && caption(error, { role: 'alert' }),
        draft ? h(Fragment, null,
          h('strong', null, 'AI 核对 · ' + appointmentLabels[draft.status]),
          caption(draft.reason),
          draft.status === 'ready' && caption('预约时间 · ' + when(draft.scheduledAt + ':00+08:00')
            + '　客户同意 · ' + when(draft.acceptedAt)),
          evidenceList(draft.evidence, '预约依据'))
          : h('div', { className: 'sales-actions' },
            caption(item.sourceCount + ' 条当天记录可核对'),
            button(busy ? '核对中…' : 'AI 核对预约', { disabled: busy, onClick: () => void run('appointment-suggest') })),
        confirmed && caption(confirmed.byName + ' · ' + when(confirmed.at) + ' 确认'),
        draft?.status === 'ready' && (!confirmed || item.stale) && (item.canConfirm
          ? h('div', null, button('确认预约', { disabled: busy, onClick: () => void run('appointment-confirm') }))
          : caption('由负责人核对后确认。')),
        draft && item.canConfirm && item.needsConfirmation &&
          button('确认未达成预约', { disabled: busy, onClick: () => void run('appointment-confirm', 'none') }),
        confirmed?.scheduledAt && caption('预约时间 · ' + when(confirmed.scheduledAt + ':00+08:00')),
        h(BusinessFactNote, { item, onEdit, onRevoke }));
    }

    const diagnosisLabels = { completed: '有诊断完成记录', scheduled: '仅预约或准备', unclear: '诊断完成待核实', none: '未见诊断记录' };

    function DiagnosisReview({ item, date, role, onUpdate, onEdit, onRevoke }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const draft = item.suggestion;
      const confirmed = item.confirmation;
      async function run(action, decision) {
        setBusy(true);
        setError('');
        try {
          await dailyRequest(role, { action, id: item.id, date, version: item.version, decision });
          onUpdate();
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      return h('article', { className: 'sales-conversation-card', 'aria-label': item.name },
        h('div', { className: 'sales-grade-assessment-head' },
          h('div', { className: 'sales-person' }, h('strong', null, item.name), caption(item.owner.name)),
          h('span', { className: 'sales-sync-tag' }, item.sourceLabel + (confirmed
            ? confirmed.decision === 'none' ? ' · 未完成诊断' : ' · 已完成诊断'
            : item.revokedByOwner ? ' · 已撤销' : ''))),
        error && caption(error, { role: 'alert' }),
        draft ? h(Fragment, null,
          h('strong', null, 'AI 核对 · ' + diagnosisLabels[draft.status]),
          caption(draft.reason),
          draft.completedOn && caption('实际完成日期 · ' + draft.completedOn),
          evidenceList(draft.evidence, '诊断完成依据'))
          : h('div', { className: 'sales-actions' },
            caption(item.sourceCount + ' 条当天记录可核对'),
            button(busy ? '核对中…' : 'AI 核对诊断', { disabled: busy, onClick: () => void run('diagnosis-suggest') })),
        confirmed && caption(confirmed.byName + ' · ' + when(confirmed.at) + ' 确认'),
        draft?.status === 'completed' && (!confirmed || item.stale) && (item.canConfirm
          ? h('div', null, button('确认完成诊断', { disabled: busy, onClick: () => void run('diagnosis-confirm') }))
          : caption('由负责人核对后确认。')),
        draft && item.canConfirm && item.needsConfirmation &&
          button('确认未完成诊断', { disabled: busy, onClick: () => void run('diagnosis-confirm', 'none') }),
        h(BusinessFactNote, { item, onEdit, onRevoke }));
    }

    const reviewedMetrics = {
      conversation: ['communicationConfirmed', 'communicationPending', '位待核'],
      booking: ['appointmentConfirmed', 'appointmentPending', '位待确认'],
      diagnosis: ['diagnosisConfirmed', 'diagnosisPending', '位待核'],
    };

    function DossierFields({ dossier }) {
      if (!dossier) return null;
      const values = Object.values(dossier.fields).filter(item => item.value || item.manual);
      return h(Fragment, null,
        dossier.unresolvedIdentity && caption('发现同名历史客资，身份待核对。', { role: 'status' }),
        values.length ? h('dl', { className: 'sales-facts sales-master-facts' },
          ...values.map(item => fact(item.label, (item.value || '已人工清空') + (item.manual ? ' · 人工修正' : ''))))
          : caption('聊天中暂未识别到明确的客户资料。'));
    }

    function CustomerDossier({ lead, role, canEdit, onLoaded }) {
      const [dossier, setDossier] = useState(null);
      const [error, setError] = useState('');
      const [editing, setEditing] = useState(false);
      const [busy, setBusy] = useState(false);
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

      function submit(event) {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const changes = Object.fromEntries(Object.entries(dossier.fields)
          .filter(([key,item]) => values.get(key).trim() !== item.value)
          .map(([key]) => [key, { value: values.get(key) }]));
        if (!Object.keys(changes).length) { setEditing(false); return; }
        void save(changes);
      }
      const rows = dossier?.activities || [];
      return h('section', { className: 'sales-section', 'aria-label': '客户档案' },
        h('div', { className: 'sales-actions' }, h('h3', null, '客户档案'),
          canEdit && dossier && button(editing ? '收起修正' : '修正资料', {
            disabled: busy, onClick: () => setEditing(value => !value),
          })),
        error && caption(error, { role: 'alert' }),
        !dossier && !error && caption('正在读取客户档案…', { role: 'status' }),
        dossier && !editing && h(DossierFields, { dossier }),
        editing && dossier && h('form', { className: 'sales-form', onSubmit: submit, key: dossier.version },
          ...Object.entries(dossier.fields).map(([key,item]) => h('div', { key },
            h('label', null, item.label, h('textarea', { name: key, defaultValue: item.value, rows: 1, maxLength: 800, disabled: busy })),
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
