    // —— 聊天截图入档：选图 → 识别 → 逐条核对修改 → 保存到聊天记录 ——
    // 哪些客户值得上传由销售自己判断；AI 只负责识别，保存前每条都能改，谁说的识别不出来必须人工选。
    const shotSpeakers = [['incoming', '客户'], ['outgoing', '我方']];
    const pad2 = value => String(value).padStart(2, '0');
    function shotLocalTime(iso) {
      const date = new Date(iso);
      if (!Number.isFinite(date.getTime())) return '';
      return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) + 'T' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
    }
    function shotDraftRows(messages) {
      return (messages || []).map((message, index) => ({ key: index + ':' + (message.index ?? index),
        sourceIndex: message.sourceIndex ?? message.index, position: index, imageIndex: message.imageIndex,
        originalTime: message.occurredAt,
        direction: message.direction === 'incoming' || message.direction === 'outgoing' ? message.direction : '',
        content: message.content || '', time: shotLocalTime(message.occurredAt), timeText: message.timeText || '',
        estimated: message.timeEstimated === true }));
    }
    function shotPayload(rows, schema) {
      return rows.map(row => ({ content: row.content.trim(), direction: row.direction,
        occurredAt: row.time === shotLocalTime(row.originalTime) ? row.originalTime : new Date(row.time).toISOString(),
        ...(schema === 2 && { sourceIndex: row.sourceIndex }) }));
    }
    function shotMappingProblem(rows, draft) {
      if (draft?.confirmationSchema === 2) {
        const source = new Set(rows.map(row => row.sourceIndex));
        if (source.size !== rows.length || rows.some(row => !Number.isSafeInteger(row.sourceIndex) || row.sourceIndex < 0)) {
          return '原始消息行号缺失或重复，请重新识别后核对。';
        }
      } else if (draft?.multiImage && rows.some((row, index) => row.position !== index &&
        (!Number.isInteger(row.imageIndex) || row.imageIndex !== draft.messages[index]?.imageIndex))) {
        return '当前服务无法确认删行后的原图归属。请从末行删除，或分图上传。';
      }
      return '';
    }
    function shotProblem(rows, draft) {
      if (!rows.length) return '没有要保存的消息';
      if (rows.some(row => !row.direction)) return '还有消息没选是谁说的';
      if (rows.some(row => !row.content.trim())) return '有消息内容是空的，删掉或补上';
      if (rows.some(row => !Number.isFinite(new Date(row.time).getTime()))) return '有消息时间不对，请补上';
      return shotMappingProblem(rows, draft);
    }

    function ScreenshotImport({ lead, onSaved, compact = false, triggerUploadRef = null, quickShotPicker, shotDrafts, embedded = false, onReviewChange }) {
      const localPicker = useRef(null);
      const picker = quickShotPicker || localPicker;
      const scope = useRef(null);
      const pending = useRef(false);
      const [busy, setBusy] = useState('');
      const [draft, setDraft] = useState(null);
      const [rows, setRows] = useState([]);
      const [notice, setNotice] = useState(null);
      const [reviewOpen, setReviewOpen] = useState(false);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        const saved = shotDrafts?.current?.get(lead.id);
        const restore = saved && (!saved.draft.expiresAt || Date.parse(saved.draft.expiresAt) > Date.now());
        if (!restore) shotDrafts?.current?.delete(lead.id);
        pending.current = !!restore;
        setBusy(''); setDraft(restore ? saved.draft : null); setRows(restore ? saved.rows : []); setNotice(null); setReviewOpen(false);
        const target = files => { if (!controller.signal.aborted) return upload(files); };
        if (triggerUploadRef) triggerUploadRef.current = target;
        return () => {
          controller.abort();
          if (triggerUploadRef?.current === target) triggerUploadRef.current = null;
        };
      }, [lead.id, triggerUploadRef, shotDrafts]);
      useEffect(() => {
        if (draft?.targetId === lead.id && pending.current) shotDrafts?.current?.set(lead.id, { draft, rows });
      }, [draft, rows, lead.id, shotDrafts]);
      useEffect(() => {
        onReviewChange?.(draft?.targetId === lead.id);
      }, [draft, lead.id, onReviewChange]);
      const path = '/customers/' + encodeURIComponent(lead.id) + '/screenshots';

      async function upload(files) {
        const signal = scope.current?.signal;
        if (!signal || signal.aborted) return;
        if (pending.current) return setNotice({ error: true, text: '本批截图还在处理，请先核对保存或放弃，再添加新截图。' });
        const problem = pcShotError(files);
        if (problem) return setNotice({ error: true, text: problem });
        const body = new FormData();
        for (const file of files) body.append('images', file, file.name || 'screenshot.png');
        pending.current = true;
        setBusy('reading');
        setNotice({ text: '正在识别截图，大约需要半分钟…' });
        try {
          const result = await v2Request(path, { method: 'POST', body, signal, timeoutMs: 90000 });
          if (signal.aborted) return;
          if (!result?.pendingBatchId || !Array.isArray(result.messages)) throw new Error('无法读取截图批次，请重新识别。');
          const draft = { ...result, multiImage: files.length > 1, targetId: lead.id, ...(embedded && { originals: files }) };
          const rows = shotDraftRows(result.messages);
          shotDrafts?.current?.set(lead.id, { draft, rows });
          setDraft(draft); setRows(rows);
          if (embedded) setReviewOpen(true);
          setNotice({ text: '识别好了，请逐条核对，改好后保存。' });
          return true;
        } catch (error) {
          if (!signal.aborted) { pending.current = false; setNotice({ error: true, text: error.message }); }
        } finally {
          if (!signal.aborted) setBusy('');
        }
      }
      async function save() {
        const signal = scope.current.signal;
        if (signal.aborted || busy || draft?.targetId !== lead.id) return;
        const problem = shotProblem(rows, draft);
        if (problem) return setNotice({ error: true, text: problem });
        setBusy('saving');
        try {
          const result = await v2Request(path + '/confirm', { method: 'POST', signal,
            json: { pendingBatchId: draft.pendingBatchId, ...(draft.confirmationSchema === 2 && { confirmationSchema: 2 }),
              messages: shotPayload(rows, draft.confirmationSchema), ...(draft.painPoint && { painPoint: true }) } });
          if (signal.aborted) return;
          pending.current = false;
          setDraft(null); setRows([]);
          shotDrafts?.current?.delete(lead.id);
          const dedupTotal = Number(result.dedupSkippedCount ?? result.dedupedCount) || 0;
          const skipped = dedupTotal ? '，重复的 ' + dedupTotal + ' 条已跳过' : '';
          const pain = draft.painPoint ? '，已记挖出痛点' : '';
          setNotice(compact && onSaved ? null : { text: '已保存 ' + (result.insertedCount || 0) + ' 条到聊天记录' + skipped + pain + '。' });
          onSaved?.(draft.painPoint ? { ...result, painPointRecorded: true } : result);
        } catch (error) {
          if (!signal.aborted) setNotice({ error: true, text: error.code === 'ALREADY_RESOLVED' ? '本批已处理，请刷新聊天记录核对结果。' : error.message });
        } finally {
          if (!signal.aborted) setBusy('');
        }
      }
      async function discard() {
        const id = draft?.pendingBatchId;
        shotDrafts?.current?.delete(lead.id);
        pending.current = false;
        setDraft(null); setRows([]); setNotice({ text: '已放弃这批截图。' });
        if (id) await v2Request(path + '/discard', { method: 'POST', json: { pendingBatchId: id }, signal: scope.current.signal }).catch(() => undefined);
      }
      const change = (key, patch) => setRows(list => list.map(row => row.key === key ? { ...row, ...patch } : row));
      const remove = key => {
        const next = rows.filter(item => item.key !== key);
        const problem = shotMappingProblem(next, draft);
        if (problem) return setNotice({ error: true, text: problem });
        setRows(next);
        setNotice(null);
      };

      if (!draft || draft.targetId !== lead.id) {
        if (embedded) return notice && caption(notice.text, { role: notice.error ? 'alert' : 'status',
          className: 'minor v-review-hint', 'data-error': notice.error });
        if (compact) {
          return h(Fragment, null,
            h('input', { ref: picker, type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true,
              onChange: event => { const files = Array.from(event.target.files || []); event.target.value = ''; void upload(files); } }),
            button(busy === 'reading' ? '正在识别…' : '上传聊天截图', {
              className: 'sales-button', disabled: Boolean(busy), onClick: () => picker.current?.click(),
            }),
            notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error, style: { flexBasis: '100%' } }));
        }
        return h('section', { className: 'sales-soft-card sales-shot-import', 'aria-label': '上传聊天截图' },
          h('input', { ref: picker, type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true,
            onChange: event => { const files = Array.from(event.target.files || []); event.target.value = ''; void upload(files); } }),
          h('div', { className: 'sales-actions' },
            button(busy === 'reading' ? '正在识别…' : '上传聊天截图', { className: 'sales-button sales-primary', disabled: Boolean(busy), onClick: () => picker.current?.click() }),
            caption('沟通多的客户才需要上传。最多 9 张，合计 10 MB；识别后先核对再保存。')),
          notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }));
      }

      const unknown = rows.filter(row => !row.direction).length;
      if (embedded && !reviewOpen) return h('button', { className: 'v-review-hint', type: 'button', onClick: () => setReviewOpen(true) },
        '继续核对截图 · ' + rows.length + ' 条待确认');
      const editor = h('section', { className: 'sales-soft-card sales-shot-import', 'aria-label': '核对截图识别结果' },
        h('h3', { className: 'sales-card-title' }, (embedded ? lead.name + ' · ' : '') + '核对识别结果 · ' + rows.length + ' 条'),
        embedded && draft.originals?.length > 0 && h(VisualShotOriginals, { files: draft.originals, duplicate: draft.duplicateImages }),
        draft.mismatchWarning && caption((mismatchText[draft.mismatchReason] || '截图和当前客户需要确认') +
          '。截图聊天对象：' + (draft.partnerTitle || '未识别') + '；当前客户：' + (draft.customerName || lead.name) + '。确认是这位再保存。',
          { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        Array.isArray(draft.duplicateImages) && draft.duplicateImages.length > 0 && caption('本批有 ' + draft.duplicateImages.length + ' 张重复截图，已自动跳过识别。', { className: 'sales-muted' }),
        draft.alreadyUploaded && caption('提示：部分截图之前已上传入档，确认时重复消息将自动跳过。', { className: 'sales-warning' }),
        unknown > 0 && caption('有 ' + unknown + ' 条识别不出是谁说的，请选「客户」或「我方」。', { className: 'sales-warning' }),
        h('ol', { className: 'sales-shot-rows' }, ...rows.map(row => h('li', { key: row.key, className: 'sales-shot-row', 'data-missing': !row.direction || undefined },
          h('div', { className: 'sales-shot-row-head' },
            draft.multiImage && h('span', { className: 'sales-label' }, Number.isInteger(row.imageIndex) ? '图 ' + (row.imageIndex + 1) : '原图待核对'),
            h('select', { value: row.direction, 'aria-label': '谁说的', disabled: busy === 'saving', onChange: event => change(row.key, { direction: event.target.value }) },
              h('option', { value: '' }, '谁说的？'), ...shotSpeakers.map(([value, label]) => h('option', { key: value, value }, label))),
            h('input', { type: 'datetime-local', value: row.time, 'aria-label': '时间', disabled: busy === 'saving',
              onChange: event => change(row.key, { time: event.target.value, estimated: false }) }),
            quietButton('删除', { disabled: busy === 'saving', onClick: () => remove(row.key) })),
          (row.timeText || row.estimated) && h('small', { className: 'sales-muted' },
            row.estimated ? '截图上没看到时间，按前一条推算，请核对' : '截图上的时间：' + row.timeText),
          h('textarea', { rows: Math.min(6, Math.max(1, Math.ceil(row.content.length / 40))), value: row.content, maxLength: 2000,
            'aria-label': '消息内容', disabled: busy === 'saving', onChange: event => change(row.key, { content: event.target.value }) })))),
        // 勾选后随确认一起记一次「挖出痛点」，计入当天有效沟通；只传截图不计。
        h('label', { className: 'sales-nset-ctrl', style: { fontSize: '12px', color: 'var(--muted)', cursor: 'pointer' } },
          h('input', { type: 'checkbox', className: 'sales-switch-input', checked: Boolean(draft.painPoint), disabled: busy === 'saving',
            onChange: event => { const checked = event.target.checked; setDraft(current => current && { ...current, painPoint: checked }); } }),
          '这批聊天里挖出了客户痛点'),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        h('div', { className: 'sales-actions' },
          button(busy === 'saving' ? '正在保存…' : '保存到聊天记录', { className: 'sales-button sales-primary', disabled: Boolean(busy) || !rows.length, onClick: () => void save() }),
          embedded && quietButton('稍后核对', { disabled: Boolean(busy), onClick: () => setReviewOpen(false) }),
          quietButton('放弃这批', { disabled: Boolean(busy), onClick: () => void discard() })));
      return embedded ? h(Modal, { title: '核对截图识别结果', variant: 'shot-review',
        onClose: () => { if (!busy) setReviewOpen(false); } }, editor) : editor;
    }
