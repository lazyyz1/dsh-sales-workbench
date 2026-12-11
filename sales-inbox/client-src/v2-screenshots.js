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
        direction: message.direction === 'incoming' || message.direction === 'outgoing' ? message.direction : '',
        content: message.content || '', time: shotLocalTime(message.occurredAt), timeText: message.timeText || '',
        estimated: message.timeEstimated === true }));
    }
    function shotPayload(rows) {
      return rows.map(row => ({ content: row.content.trim(), direction: row.direction, occurredAt: new Date(row.time).toISOString() }));
    }
    function shotProblem(rows) {
      if (!rows.length) return '没有要保存的消息';
      if (rows.some(row => !row.direction)) return '还有消息没选是谁说的';
      if (rows.some(row => !row.content.trim())) return '有消息内容是空的，删掉或补上';
      if (rows.some(row => !Number.isFinite(new Date(row.time).getTime()))) return '有消息时间不对，请补上';
      return '';
    }

    function ScreenshotImport({ lead, onSaved, compact = false, triggerUploadRef = null }) {
      const picker = useRef(null);
      const scope = useRef(null);
      const [busy, setBusy] = useState('');
      const [draft, setDraft] = useState(null);
      const [rows, setRows] = useState([]);
      const [notice, setNotice] = useState(null);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        return () => controller.abort();
      }, [lead.id]);
      const live = () => !scope.current?.signal.aborted;
      const path = '/customers/' + encodeURIComponent(lead.id) + '/screenshots';

      async function upload(files) {
        const problem = pcShotError(files);
        if (problem) return setNotice({ error: true, text: problem });
        const body = new FormData();
        for (const file of files) body.append('images', file, file.name || 'screenshot.png');
        setBusy('reading');
        setNotice({ text: '正在识别截图，大约需要半分钟…' });
        try {
          const result = await v2Request(path, { method: 'POST', body, signal: scope.current.signal, timeoutMs: 90000 });
          if (!live()) return;
          setDraft(result);
          setRows(shotDraftRows(result.messages));
          setNotice({ text: '识别好了，请逐条核对，改好后保存。' });
        } catch (error) {
          if (live()) setNotice({ error: true, text: error.message });
        } finally {
          if (live()) setBusy('');
        }
      }
      if (triggerUploadRef) triggerUploadRef.current = files => { if (!busy) void upload(files); };
      async function save() {
        const problem = shotProblem(rows);
        if (problem) return setNotice({ error: true, text: problem });
        setBusy('saving');
        try {
          const result = await v2Request(path + '/confirm', { method: 'POST', signal: scope.current.signal,
            json: { pendingBatchId: draft.pendingBatchId, messages: shotPayload(rows) } });
          if (!live()) return;
          setDraft(null); setRows([]);
          const dedupTotal = Number(result.dedupSkippedCount ?? result.dedupedCount) || 0;
          const skipped = dedupTotal ? '，重复的 ' + dedupTotal + ' 条已跳过' : '';
          setNotice({ text: '已保存 ' + (result.insertedCount || 0) + ' 条到聊天记录' + skipped + '。画像和飞书档案会随后更新。' });
          onSaved?.(result);
        } catch (error) {
          if (live()) setNotice({ error: true, text: error.message });
        } finally {
          if (live()) setBusy('');
        }
      }
      async function discard() {
        const id = draft?.pendingBatchId;
        setDraft(null); setRows([]); setNotice({ text: '已放弃这批截图。' });
        if (id) await v2Request(path + '/discard', { method: 'POST', json: { pendingBatchId: id }, signal: scope.current.signal }).catch(() => undefined);
      }
      const change = (key, patch) => setRows(list => list.map(row => row.key === key ? { ...row, ...patch } : row));

      if (!draft) {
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
      return h('section', { className: 'sales-soft-card sales-shot-import', 'aria-label': '核对截图识别结果' },
        h('h3', { className: 'sales-card-title' }, '核对识别结果 · ' + rows.length + ' 条'),
        draft.mismatchWarning && caption((mismatchText[draft.mismatchReason] || '截图和当前客户需要确认') +
          '。截图聊天对象：' + (draft.partnerTitle || '未识别') + '；当前客户：' + (draft.customerName || lead.name) + '。确认是这位再保存。',
          { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        Array.isArray(draft.duplicateImages) && draft.duplicateImages.length > 0 && caption('本批有 ' + draft.duplicateImages.length + ' 张重复截图，已自动跳过识别。', { className: 'sales-muted' }),
        draft.alreadyUploaded && caption('提示：部分截图之前已上传入档，确认时重复消息将自动跳过。', { className: 'sales-warning' }),
        unknown > 0 && caption('有 ' + unknown + ' 条识别不出是谁说的，请选「客户」或「我方」。', { className: 'sales-warning' }),
        h('ol', { className: 'sales-shot-rows' }, ...rows.map(row => h('li', { key: row.key, className: 'sales-shot-row', 'data-missing': !row.direction || undefined },
          h('div', { className: 'sales-shot-row-head' },
            h('select', { value: row.direction, 'aria-label': '谁说的', disabled: busy === 'saving', onChange: event => change(row.key, { direction: event.target.value }) },
              h('option', { value: '' }, '谁说的？'), ...shotSpeakers.map(([value, label]) => h('option', { key: value, value }, label))),
            h('input', { type: 'datetime-local', value: row.time, 'aria-label': '时间', disabled: busy === 'saving',
              onChange: event => change(row.key, { time: event.target.value, estimated: false }) }),
            quietButton('删除', { disabled: busy === 'saving', onClick: () => setRows(list => list.filter(item => item.key !== row.key)) })),
          (row.timeText || row.estimated) && h('small', { className: 'sales-muted' },
            row.estimated ? '截图上没看到时间，按前一条推算，请核对' : '截图上的时间：' + row.timeText),
          h('textarea', { rows: Math.min(6, Math.max(1, Math.ceil(row.content.length / 40))), value: row.content, maxLength: 2000,
            'aria-label': '消息内容', disabled: busy === 'saving', onChange: event => change(row.key, { content: event.target.value }) })))),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        h('div', { className: 'sales-actions' },
          button(busy === 'saving' ? '正在保存…' : '保存到聊天记录', { className: 'sales-button sales-primary', disabled: Boolean(busy) || !rows.length, onClick: () => void save() }),
          quietButton('放弃这批', { disabled: Boolean(busy), onClick: () => void discard() })));
    }
