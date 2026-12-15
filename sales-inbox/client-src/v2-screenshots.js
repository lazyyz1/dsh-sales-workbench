    // —— 聊天截图入档：选图 → 识别 → 逐条核对修改 → 保存到聊天记录 ——
    // 哪些客户值得上传由销售自己判断；AI 只负责识别，保存前每条都能改，谁说的识别不出来必须人工选。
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

    // 核对气泡用纯文本可编辑区；不受控，避免每次输入回写文字导致光标跳动。
    let shotEditMode = '';
    function shotEditable() {
      if (shotEditMode) return shotEditMode;
      try {
        const probe = document.createElement('div');
        probe.contentEditable = 'plaintext-only';
        shotEditMode = probe.contentEditable === 'plaintext-only' ? 'plaintext-only' : 'true';
      } catch { shotEditMode = 'true'; }
      return shotEditMode;
    }
    function ShotBubble({ value, disabled, onChange, onFocus }) {
      const node = useRef(null);
      useEffect(() => {
        const el = node.current;
        if (el && el.innerText.replace(/\n$/, '') !== value) el.textContent = value;
      }, [value]);
      return h('div', { ref: node, className: 'sales-shot-bubble', role: 'textbox', 'aria-multiline': true, 'aria-label': '消息内容',
        contentEditable: disabled ? 'false' : shotEditable(), suppressContentEditableWarning: true, onFocus,
        onPaste: event => {
          const text = event.clipboardData?.getData('text/plain');
          if (text === undefined) return;
          event.preventDefault();
          document.execCommand('insertText', false, text);
        },
        onInput: event => onChange(event.currentTarget.innerText.replace(/\n$/, '').slice(0, 2000)) });
    }
    function shotTimeLabel(row) {
      const clock = row.time ? row.time.slice(11, 16) : '';
      if (row.estimated) return clock + '（按前条推算，请核对）';
      return row.timeText || (row.time ? row.time.slice(5, 10).replace('-', '/') + ' ' + clock : '时间待补');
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
      const [selected, setSelected] = useState('');
      const [timing, setTiming] = useState('');
      // 正在对照的原图序号；null 表示没打开原图面板。
      const [original, setOriginal] = useState(null);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        const saved = shotDrafts?.current?.get(lead.id);
        const restore = saved && (!saved.draft.expiresAt || Date.parse(saved.draft.expiresAt) > Date.now());
        if (!restore) shotDrafts?.current?.delete(lead.id);
        pending.current = !!restore;
        setBusy(''); setDraft(restore ? saved.draft : null); setRows(restore ? saved.rows : []); setNotice(null); setReviewOpen(false); setOriginal(null);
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
          setDraft(draft); setRows(rows); setOriginal(null);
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
      const locked = busy === 'saving';
      const originals = embedded && Array.isArray(draft.originals) ? draft.originals : [];
      const viewing = Number.isInteger(original) && original >= 0 && original < originals.length ? original : null;
      // 点别的消息时收起上一条的改时间框。
      const select = key => { setSelected(key); if (timing !== key) setTiming(''); };
      // 微信式左右气泡：客户在左，我方在右；时间相同的连续消息只显示一次时间条。
      function shotBubbleRows() {
        const items = [];
        let lastTime = null;
        for (const row of rows) {
          if (row.time !== lastTime || row.estimated) {
            items.push(h('li', { key: 'time:' + row.key, className: 'sales-shot-time', 'data-estimated': row.estimated || undefined },
              h('button', { type: 'button', disabled: locked, 'aria-label': '修改时间：' + shotTimeLabel(row),
                onClick: () => { setSelected(row.key); setTiming(row.key); } }, shotTimeLabel(row))));
          }
          lastTime = row.time;
          const side = row.direction === 'incoming' ? 'in' : row.direction === 'outgoing' ? 'out' : 'unknown';
          const flip = side === 'in' ? 'outgoing' : 'incoming';
          const swap = () => { change(row.key, { direction: flip }); setSelected(row.key); };
          items.push(h('li', { key: row.key, className: 'sales-shot-row', 'data-side': side,
            'data-selected': selected === row.key || undefined, onClick: () => select(row.key) },
            side !== 'unknown' && h('button', { type: 'button', className: 'sales-shot-avatar', disabled: locked,
              'aria-label': '换成' + (side === 'in' ? '我方' : '客户') + '说的', onClick: swap }, side === 'in' ? '客' : '我'),
            h('div', { className: 'sales-shot-body' },
              h('div', { className: 'sales-shot-meta' },
                side === 'unknown' && h('small', { 'data-warn': true }, '没认出是谁说的'),
                draft.multiImage && (Number.isInteger(row.imageIndex) && originals[row.imageIndex]
                  // 点「图 N」直接在左侧打开这条消息所在的原图。
                  ? h('button', { type: 'button', className: 'sales-shot-imgtag', 'data-on': viewing === row.imageIndex || undefined,
                    title: '对照原图 ' + (row.imageIndex + 1), onClick: event => {
                      // 打开原图后列表变窄、行会重排，让刚点的这条留在视野里。
                      const item = event.currentTarget.closest('li');
                      setOriginal(row.imageIndex);
                      requestAnimationFrame(() => item?.scrollIntoView?.({ block: 'nearest' }));
                    } }, '图 ' + (row.imageIndex + 1))
                  : h('small', null, Number.isInteger(row.imageIndex) ? '图 ' + (row.imageIndex + 1) : '原图待核对'))),
              h(ShotBubble, { value: row.content, disabled: locked, onFocus: () => select(row.key),
                onChange: content => change(row.key, { content }) }),
              side === 'unknown' && h('div', { className: 'sales-shot-pick' },
                button('← 客户说的', { disabled: locked, onClick: () => change(row.key, { direction: 'incoming' }) }),
                button('我方说的 →', { disabled: locked, 'data-side': 'out', onClick: () => change(row.key, { direction: 'outgoing' }) })),
              selected === row.key && h('div', { className: 'sales-shot-tools' },
                side !== 'unknown' && button('⇄ 换到' + (side === 'in' ? '我方' : '客户'), { disabled: locked, onClick: swap }),
                button('改时间', { disabled: locked, onClick: event => { event.stopPropagation(); setTiming(timing === row.key ? '' : row.key); } }),
                button('删除', { disabled: locked, 'data-danger': true, onClick: event => { event.stopPropagation(); remove(row.key); } })),
              timing === row.key && h('input', { type: 'datetime-local', className: 'sales-shot-time-input', value: row.time,
                'aria-label': '时间', disabled: locked, onChange: event => change(row.key, { time: event.target.value, estimated: false }) }))));
        }
        return items;
      }
      if (embedded && !reviewOpen) return h('button', { className: 'v-review-hint', type: 'button', onClick: () => setReviewOpen(true) },
        '继续核对截图 · ' + rows.length + ' 条待确认');
      // 打开原图后左右对照：左边原图（长截图按宽度铺满、上下滚动），右边逐条核对。
      const editor = h('section', { className: 'sales-soft-card sales-shot-import', 'aria-label': '核对截图识别结果',
        'data-split': viewing !== null || undefined },
        h('h3', { className: 'sales-card-title' }, (embedded ? lead.name + ' · ' : '') + '核对识别结果 · ' + rows.length + ' 条'),
        viewing !== null && h(VisualShotOriginals, { files: originals, duplicate: draft.duplicateImages, index: viewing,
          onPick: setOriginal, onClose: () => setOriginal(null) }),
        h('div', { className: 'sales-shot-main' },
        originals.length > 0 && viewing === null && h('div', { className: 'sales-shot-originals' },
          ...originals.map((file, i) => h('button', { type: 'button', key: i, title: file.name, onClick: () => setOriginal(i) },
            '查看原图' + (originals.length > 1 ? ' ' + (i + 1) : '') + (draft.duplicateImages?.includes(i) ? ' · 重复' : '')))),
        draft.mismatchWarning && caption((mismatchText[draft.mismatchReason] || '截图和当前客户需要确认') +
          '。截图聊天对象：' + (draft.partnerTitle || '未识别') + '；当前客户：' + (draft.customerName || lead.name) + '。确认是这位再保存。',
          { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        Array.isArray(draft.duplicateImages) && draft.duplicateImages.length > 0 && caption('本批有 ' + draft.duplicateImages.length + ' 张重复截图，已自动跳过识别。', { className: 'sales-muted' }),
        draft.alreadyUploaded && caption('提示：部分截图之前已上传入档，确认时重复消息将自动跳过。', { className: 'sales-warning' }),
        h('div', { className: 'sales-shot-legend' },
          h('span', null, h('i', { className: 'sales-shot-key' }), '客户', h('i', { className: 'sales-shot-key out' }), '我方'),
          h('span', null, '点气泡改文字 · 点头像换边')),
        h('ol', { className: 'sales-shot-rows' }, ...shotBubbleRows()),
        unknown > 0 && caption('有 ' + unknown + ' 条没认出是谁说的，请点「客户说的」或「我方说的」。', { className: 'sales-warning' }),
        // 勾选后随确认一起记一次「挖出痛点」，计入当天有效沟通；只传截图不计。
        h('label', { className: 'sales-nset-ctrl', style: { fontSize: '12px', color: 'var(--muted)', cursor: 'pointer' } },
          h('input', { type: 'checkbox', className: 'sales-switch-input', checked: Boolean(draft.painPoint), disabled: busy === 'saving',
            onChange: event => { const checked = event.target.checked; setDraft(current => current && { ...current, painPoint: checked }); } }),
          '这批聊天里挖出了客户痛点'),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        h('div', { className: 'sales-actions' },
          button(busy === 'saving' ? '正在保存…' : '保存到聊天记录', { className: 'sales-button sales-primary', disabled: Boolean(busy) || !rows.length, onClick: () => void save() }),
          embedded && quietButton('稍后核对', { disabled: Boolean(busy), onClick: () => setReviewOpen(false) }),
          quietButton('放弃这批', { disabled: Boolean(busy), onClick: () => void discard() }))));
      return embedded ? h(Modal, { title: '核对截图识别结果', variant: viewing !== null ? 'shot-review-split' : 'shot-review',
        onClose: () => { if (!busy) setReviewOpen(false); } }, editor) : editor;
    }
