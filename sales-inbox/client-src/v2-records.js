
    // —— 电脑端：聊天记录（证据）、红线处置。接口与手机端相同，经 v2Request 调用 ——
    Object.assign(v2Messages, {
      TRANSCRIPT_FORMAT: '未识别出有效的多人转写，请检查 UTF-8 编码、发言人标签和正文。',
      CALL_CHANGED: '通话已更新或录音已关联，请刷新后核对。',
      NOT_WON: '当前客户状态不支持此操作。',
      FORBIDDEN_SCOPE: '当前账号无权处理这条记录。',
      ALREADY_RESOLVED: '这条告警已被处置，已刷新列表。',
      EVIDENCE_REVOKED: '对应证据已撤回或变更，已刷新列表。',
    });
    const redlineRules = { private_contact: '引导私下联系', private_payment: '引导向个人账户付款',
      illegal_promise: '绝对化或违规承诺', outcome_promise: '承诺效果', ad_absolute: '广告法极限词', service_attitude: '辱骂或人身攻击' };
    const redlineRule = rule => Object.hasOwn(redlineRules, rule) ? redlineRules[rule] : rule;

    // 聊天记录：接口按时间倒序分页，界面按时间正序，「更早的记录」往前补；同一条消息只显示一次。
    const evidenceSources = { wecom_archive: '会话存档', screenshot_vlm: '截图识别', phone_asr: '电话转写', legacy_collector: '历史聊天' };
    const evidenceCoverageNote = { covered: '以下为已入档的沟通，记录可能不完整。', partial: '仅有部分沟通材料，记录可能不完整。',
      none: '还没有聊天记录。上传截图并确认后可在这里查看。' };
    const evidenceTypes = { image: '[图片]', voice: '[语音]', video: '[视频]', file: '[文件]', link: '[链接]', emotion: '[表情]',
      location: '[位置]', card: '[名片]', miniprogram: '[小程序]' };
    const evidenceText = message => (typeof message?.content === 'string' && message.content.trim()) || evidenceTypes[message?.msgType] || '[消息]';
    function mergeEvidence(current, page) {
      const seen = new Set(current.messages.map(message => message.id));
      const older = (page.messages || []).filter(message => message?.id != null && !seen.has(message.id) && seen.add(message.id));
      const curRecs = Array.isArray(current.recordings) ? current.recordings : [];
      const seenRec = new Set(curRecs.map(r => r.recordingId));
      const addedRecs = (page.recordings || []).filter(r => r?.recordingId && !seenRec.has(r.recordingId) && seenRec.add(r.recordingId));
      return {
        messages: [...older.reverse(), ...current.messages],
        ...(page.positions && {positions:page.positions}),
        recordings: [...curRecs, ...addedRecs],
        nextCursor: page.nextCursor || null,
        coverage: current.loaded ? current.coverage : page.coverage || 'none',
        loaded: true,
      };
    }

    const pcAudioTypes = ['m4a', 'mp3', 'wav', 'aac', 'amr', 'ogg'];
    function pcAudioExtension(file) {
      const ext = /\.([a-z0-9]+)$/i.exec(file?.name || '')?.[1].toLowerCase();
      if (!file?.size) throw new Error('录音文件为空，请重新选择。');
      if (file.size > 300 * 1024 * 1024) throw new Error('录音文件不能超过 300 MB。');
      if (!pcAudioTypes.includes(ext)) throw new Error('请选择 ' + pcAudioTypes.join(' / ') + ' 格式的录音。');
      return ext;
    }

    function CrmAudioUploader({ id, onUploaded, compact = false, triggerAudioRef = null, onQueue }) {
      const picker = useRef(null);
      const queue = useRef(null);
      const onReceipt = useRef(onUploaded);
      const queueListener = useRef(onQueue);
      queueListener.current = onQueue;
      onReceipt.current = onUploaded;
      const [rows, setRows] = useState([]);
      useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const jobs = [];
        let active = false, seq = 0;
        const show = () => {
          const updates = jobs.map(({ key, name, status, text }) => ({ key, name, status, text }));
          if (queueListener.current) queueListener.current(updates);
          else setRows(updates);
        };
        async function drain() {
          if (active || signal.aborted) return;
          active = true;
          try {
            let job;
            while (!signal.aborted && (job = jobs.find(item => item.status === 'queued'))) {
              Object.assign(job, { status: 'uploading', text: '上传中…' });
              show();
              let receipt;
              try {
                // Preserve an explicitly entered call time. For an undated file the
                // mobile endpoint records its own receipt time and checks the hash.
                const prepared = needsRecordingCompression(job.file)
                  ? await prepareRecording(job.file, job.extension, signal, text => { job.text = text; show(); }) : job;
                if (signal.aborted) return;
                job.text = prepared.fallback ? '压缩不可用，上传原件…' : '上传中…';
                show();
                const query = new URLSearchParams({extension:prepared.extension,...(job.occurredAt && {occurredAt:job.occurredAt})});
                receipt = await v2Request('/customers/' + encodeURIComponent(id) + '/recordings?' + query, {
                  method: 'POST', body: recordingBody(prepared.file), signal, timeoutMs: 600000,
                });
                if (!receipt?.recording?.state && !receipt?.recording?.recordingId)
                  throw new Error('未取得录音回执，请先核对附件再重试。');
              } catch (failure) {
                if (signal.aborted) return;
                Object.assign(job, { status: 'failed', text: recordingUploadError(failure) });
                show();
                continue;
              }
              if (signal.aborted) return;
              Object.assign(job, { status: 'saved', file: null,
                text: receipt?.recording?.state === 'ready' ? '已入档，转写完成' : '已入档，可稍后查看转写状态' });
              show();
              onReceipt.current?.(receipt);
            }
          } finally {
            active = false;
            // In the visual composer the per-customer draft owns failed files and their retry times.
            if (queueListener.current) jobs.length = 0;
          }
        }
        function enqueue(input) {
          if (signal.aborted) return;
          const files = Array.isArray(input) ? input : [input];
          for (const entry of files.filter(Boolean)) {
            const file = queueListener.current ? entry.file : entry;
            const job = { key: queueListener.current ? entry.key : ++seq, name: file.name || '未命名录音' };
            try {
              Object.assign(job, { file, extension: pcAudioExtension(file), occurredAt: entry.occurredAt || (queueListener.current ? null : new Date().toISOString()),
                status: 'queued', text: '等待上传' });
            } catch (error) { Object.assign(job, { status: 'invalid', text: error.message }); }
            jobs.push(job);
          }
          show();
          void drain();
        }
        queue.current = { enqueue, retry(key) {
          const job = jobs.find(item => item.key === key && item.status === 'failed');
          if (!job || signal.aborted) return;
          Object.assign(job, { status: 'queued', text: '等待重试' });
          show();
          void drain();
        }, clear() {
          for (let i = jobs.length - 1; i >= 0; i--) if (!['queued', 'uploading'].includes(jobs[i].status)) jobs.splice(i, 1);
          show();
        } };
        if (triggerAudioRef) triggerAudioRef.current = enqueue;
        setRows([]);
        return () => {
          controller.abort();
          jobs.length = 0;
          queue.current = null;
          if (triggerAudioRef?.current === enqueue) triggerAudioRef.current = null;
        };
      }, [id, triggerAudioRef]);
      if (onQueue) return null;
      const busy = rows.some(row => ['queued', 'uploading'].includes(row.status));
      return h(compact ? Fragment : 'section', compact ? null : { className: 'sales-soft-card', 'aria-label': '上传通话录音' },
        h('input', { ref: picker, type: 'file', multiple: true, accept: pcAudioTypes.map(type => '.' + type).join(','), hidden: true,
          onChange: event => { const files = Array.from(event.target.files || []); event.target.value = ''; queue.current?.enqueue(files); } }),
        button(busy ? '添加更多录音' : '上传通话录音 (≤300 MB)', { disabled: false, onClick: () => picker.current?.click() }),
        !compact && caption('支持 ' + pcAudioTypes.join(' / ') + '，每段最多 300 MB，可多选。'),
        rows.length > 0 && h('div', { role: 'status', style: { flexBasis: '100%', overflowWrap: 'anywhere' } },
          ...rows.map(row => h('div', { key: row.key, className: 'sales-feedback', 'data-error': ['failed', 'invalid'].includes(row.status) },
            row.name + ' · ' + row.text, row.status === 'failed' && quietButton('重试', { onClick: () => queue.current?.retry(row.key) }))),
          !busy && quietButton('清除上传列表', { onClick: () => queue.current?.clear() })));
    }

    // Native audio requests carry the PC session cookie. The team route
    // rechecks the customer and recording on every Range request.
    function pcRecordingUrl(customerId, recordingId) {
      return teamApi + 'recording-media?' + new URLSearchParams({ customerId, recordingId });
    }

    function CrmEvidence({ id, defaultOpen = false, bare = false, visual = null }) {
      const [state, setState] = useState({ messages: [], recordings: [], nextCursor: null, coverage: null, loaded: false });
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const [preview, setPreview] = useState(null);
      const [audioUrls, setAudioUrls] = useState({});
      const scope = useRef(null);
      const blobs = useRef([]);
      const previewGeneration = useRef(0);
      function releaseMedia() {
        previewGeneration.current++;
        for (const url of blobs.current) { try { URL.revokeObjectURL(url); } catch {} }
        blobs.current = [];
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        return () => {
          controller.abort();
          releaseMedia();
        };
      }, [id]);
      async function openImage(imageUrl) {
        const signal = scope.current?.signal;
        const generation = ++previewGeneration.current;
        setPreview({ loading: true, url: '', error: '' });
        try {
          const blob = await readSessionMedia(imageUrl, { customerId:id, signal, request:v2Request, load: url => v2FetchBlob(url, { signal }) });
          if (signal?.aborted || generation !== previewGeneration.current) return;
          const objUrl = URL.createObjectURL(blob);
          blobs.current.push(objUrl);
          setPreview({ loading: false, url: objUrl, error: '' });
        } catch (failure) {
          if (!signal?.aborted && generation === previewGeneration.current) {
            setPreview({ loading: false, url: '', error: failure.code === 'MEDIA_EXPIRED' ? '原图已过 30 天留存期。' : failure.message });
          }
        }
      }
      function closePreview() {
        previewGeneration.current++;
        if (preview?.url) { try { URL.revokeObjectURL(preview.url); } catch {} }
        setPreview(null);
      }
      function playRecording(rec) {
        if (!rec?.recordingId || !rec.mediaUrl || scope.current?.signal.aborted) return;
        const key = rec.recordingId;
        setAudioUrls({ [key]: { url: pcRecordingUrl(id,key), onError: () => {
          if (!scope.current?.signal.aborted) setAudioUrls(cur => cur[key]?.url ?
            { [key]: { error: '无法播放，请核对登录状态和录音格式。' } } : cur);
        } } });
      }
      async function load(current = state) {
        if (loading) return;
        const signal = scope.current?.signal;
        setLoading(true);
        setError('');
        try {
          const query = new URLSearchParams({ limit: '30', ...(current.loaded && current.nextCursor && { cursor: current.nextCursor }) });
          const page = await v2Request('/customers/' + encodeURIComponent(id) + '/evidence?' + query, { signal });
          if (!signal?.aborted) setState(mergeEvidence(current, page));
        } catch (failure) {
          if (signal?.aborted) return;
          // 客户已转交或不可见：连同已显示的聊天一起清掉，不能继续留着原文
          if (crmErrorAction(failure) === 'missing' || [401, 403].includes(failure.status)) {
            releaseMedia();
            setPreview(null); setAudioUrls({});
            setState({ messages: [], recordings: [], nextCursor: null, coverage: null, loaded: true, denied: true });
            setError('客户不存在或无权查看。');
          } else setError(failure.message);
        } finally {
          if (!signal?.aborted) setLoading(false);
        }
      }
      useEffect(() => {
        if (defaultOpen && !state.loaded) void load();
      }, [id, defaultOpen]);
      if (visual) return h(VisualEvidence, { ...visual, signal:scope.current?.signal, state, loading, error, load, audioUrls, playRecording,
        preview, openImage, closePreview });
      const recordings = state.recordings || [];
      const content = [
        state.coverage && caption(evidenceCoverageNote[state.coverage] || '', { key: 'cov', className: state.coverage === 'partial' ? 'sales-warning' : 'sales-muted' }),
        recordings.length > 0 && h('div', { key: 'recs', className: 'sales-v2-recordings' },
          h('strong', null, '通话录音（' + recordings.length + ' 条）'),
          ...recordings.map(rec => {
            const audio = audioUrls[rec.recordingId];
            const dur = Number.isFinite(rec.duration) ? Math.round(rec.duration) + ' 秒' : '';
            return h('div', { key: rec.recordingId, className: 'sales-v2-recording-row' },
              h('span', null, crmStamp(rec.occurredAt) + (dur ? ' · ' + dur : '')),
              audio?.url
                ? h('audio', { controls: true, autoPlay: true, src: audio.url, onError:audio.onError, style: { height: '30px', maxWidth: '240px' } })
                : audio?.error
                  ? caption(audio.error, { className: 'sales-feedback', 'data-error': true })
                  : quietButton(audio?.loading ? '加载中…' : '播放录音', { disabled: Boolean(audio?.loading), onClick: () => void playRecording(rec) }));
          })),
        preview && h('div', { key: 'prev', className: 'sales-soft-card sales-v2-lightbox', role: 'dialog', 'aria-label': '聊天截图原图' },
          h('div', { className: 'sales-actions', style: { justifyContent: 'space-between' } },
            h('strong', null, '截图原图'),
            quietButton('关闭原图', { onClick: closePreview })),
          preview.loading && caption('正在加载加密原图…'),
          preview.error && caption(preview.error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          preview.url && h('img', { src: preview.url, alt: '聊天截图原图', style: { maxWidth: '100%', maxHeight: '420px', borderRadius: '10px', objectFit: 'contain' } })),
        state.loaded && state.nextCursor && quietButton(loading ? '正在加载…' : '更早的记录', { key: 'more', disabled: loading, onClick: () => void load() }),
        state.messages.length ? h('ol', { key: 'msgs', className: 'sales-v2-evidence' }, ...state.messages.map(message =>
          h('li', { key: message.id, 'data-side': message.direction === 'incoming' ? 'customer' : message.direction === 'outgoing' ? 'sales' : 'unknown' },
            h('p', null, evidenceText(message)),
            h('small', null, ({ incoming: '客户', outgoing: '我方' }[message.direction] || '待核对') + ' · ' +
              crmStamp(message.occurredAt) + (message.timeEstimated ? '（估算）' : '') + ' · ' + (evidenceSources[message.source] || '其他来源'),
              message.imageUrl && h('button', {
                type: 'button', className: 'sales-quiet', style: { marginLeft: '8px', fontSize: '11.5px', height: '22px', padding: '0 7px' },
                onClick: () => void openImage(message.imageUrl),
              }, '查看原图')))))
          : state.loaded && !error && !state.coverage && !recordings.length ? caption('暂无聊天记录。', { key: 'empty' })
          : !state.loaded && !error && caption('正在读取聊天记录…', { key: 'loading' }),
        error && h('div', { key: 'err', className: 'sales-actions' }, caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          quietButton('重试', { onClick: () => void load() })),
      ];
      if (bare) {
        return h('section', { className: 'sales-evidence-stream', 'aria-label': '聊天记录（会话存档、截图、电话转写）' }, ...content);
      }
      return h('details', { className: 'sales-disclosure', open: defaultOpen || undefined, onToggle: event => {
        if (event.currentTarget.open && !state.loaded) void load();
      } }, h('summary', null, '聊天记录（会话存档、截图、电话转写）'), ...content);
    }

    // 红线处置：按状态查看告警，待处置的可以确认违规、标记已整改或误报忽略。需要质检复核权限。
    const redlineStatuses = { open: '待处置', confirmed: '已确认违规', remediated: '已整改', dismissed: '误报忽略' };
    const redlineActions = { confirm: '确认违规', remediate: '标记已整改', dismiss: '误报忽略' };
    const redlineResults = { confirm: '确认违规', remediate: '已整改', dismiss: '误报忽略' };
    const redlineLevel = level => level === 'P0' ? { label: 'P0 阻断', tone: 'red' } : level === 'P1' ? { label: 'P1 提醒', tone: 'orange' }
      : { label: level || '提醒', tone: '' };
    const redlineCategory = (category, reason) => {
      const mapped = category ? redlineRule(category) : '';
      return mapped && mapped !== category ? mapped : reason?.trim() || mapped || '红线告警';
    };
    function redlinePayload(alert, action, note = '') {
      if (!Number.isSafeInteger(alert?.version) || alert.version < 1) throw new Error('告警版本缺失，请刷新后重试。');
      if (!Number.isSafeInteger(alert.evidenceVersion) || alert.evidenceVersion < 1) throw new Error('证据版本缺失，请刷新后重试。');
      if (!Object.hasOwn(redlineActions, action)) throw new Error('请选择有效的处置动作。');
      const trimmed = typeof note === 'string' ? note.trim() : '';
      if (v2Length(trimmed) > 500) throw new Error('处置备注不能超过 500 字。');
      return { expectedVersion: alert.version, expectedEvidenceVersion: alert.evidenceVersion, action, note: trimmed };
    }
    const redlineSort = alerts => (Array.isArray(alerts) ? alerts : []).map((alert, index) => ({ alert, index }))
      .sort((a, b) => (({ P0: 0, P1: 1 })[a.alert.level] ?? 2) - (({ P0: 0, P1: 1 })[b.alert.level] ?? 2) ||
        String(b.alert.createdAt || '').localeCompare(String(a.alert.createdAt || '')) || a.index - b.index).map(entry => entry.alert);

    function RedlineBoard({ onCustomer }) {
      const [status, setStatus] = useState('open');
      const [alerts, setAlerts] = useState(null);
      const [error, setError] = useState('');
      const [forbidden, setForbidden] = useState('');
      const [acting, setActing] = useState(null);
      const [note, setNote] = useState('');
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      const [levelFilter, setLevelFilter] = useState('');
      const [counts, setCounts] = useState(null);
      const [nextCursor, setNextCursor] = useState(null);
      const [loadingMore, setLoadingMore] = useState(false);
      const cycle = useRef(null);
      async function load(next = status, nextLevel = levelFilter, appendCursor = '') {
        if (!appendCursor) {
          cycle.current?.abort();
          const controller = new AbortController();
          cycle.current = controller;
          setAlerts(null);
          setCounts(null);
          setLoadingMore(false);
          setNextCursor(null);
        } else {
          setLoadingMore(true);
        }
        const signal = cycle.current?.signal;
        setError('');
        try {
          const query = new URLSearchParams({ status: next, paged: '1', limit: '50' });
          if (nextLevel) query.set('level', nextLevel);
          if (appendCursor) query.set('cursor', appendCursor);
          const result = await v2Request('/redline/alerts?' + query, { signal });
          if (signal?.aborted) return;
          if (!Array.isArray(result) && !Array.isArray(result?.items)) throw new Error('未取得有效的告警列表。');
          const items = Array.isArray(result) ? redlineSort(result) : result.items;
          if (!Array.isArray(result) && result?.counts) setCounts(result.counts);
          setNextCursor(!Array.isArray(result) ? (result?.nextCursor || null) : null);
          setAlerts(prev => appendCursor && Array.isArray(prev) ? [...prev, ...items] : items);
        } catch (failure) {
          if (signal?.aborted) return;
          if (failure.code === 'CURSOR_INVALID') {
            setNextCursor(null);
            return void load(next, nextLevel, '');
          }
          if (failure.status === 403) setForbidden(failure.code === 'FORBIDDEN_SCOPE' || !failure.code ? '当前账号未开通质检复核权限，请联系管理员。' : failure.message);
          else setError(failure.message);
        } finally {
          if (!signal?.aborted) setLoadingMore(false);
        }
      }
      useEffect(() => { void load(status, levelFilter, ''); return () => cycle.current?.abort(); }, [status, levelFilter]);
      async function resolve(event) {
        event.preventDefault();
        if (busy || !acting) return;
        let payload;
        try { payload = redlinePayload(acting.alert, acting.action, note); }
        catch (failure) { return setNotice({ error: true, text: failure.message }); }
        setBusy(true);
        setNotice(null);
        try {
          await v2Request('/redline/alerts/' + encodeURIComponent(acting.alert.id) + '/resolve', { method: 'POST', json: payload });
          setNotice({ text: '已完成处置：' + redlineActions[acting.action] });
          setActing(null);
          setNote('');
          void load(status, levelFilter, '');
        } catch (failure) {
          if (failure.status === 403 && failure.code === 'FORBIDDEN_SCOPE') { setActing(null); setForbidden(failure.message); return; }
          if (failure.status === 404 || (failure.status === 409 && ['VERSION_CONFLICT', 'ALREADY_RESOLVED', 'EVIDENCE_REVOKED'].includes(failure.code))) {
            setActing(null);
            setNotice({ error: true, text: failure.status === 404 ? '找不到该红线告警，已刷新列表。' : failure.code === 'VERSION_CONFLICT'
              ? '告警版本已更新，已刷新列表。' : failure.message });
            void load(status, levelFilter, '');
            return;
          }
          setNotice({ error: true, text: failure.message });
        } finally { setBusy(false); }
      }
      if (forbidden) return h('section', { className: 'sales-section' }, h('h3', null, '暂无红线处置权限'), caption(forbidden));
      const p0Count = counts?.P0 ?? (Array.isArray(alerts) ? alerts.filter(item => item.level === 'P0').length : null);
      const p1Count = counts?.P1 ?? (Array.isArray(alerts) ? alerts.filter(item => item.level === 'P1').length : null);
      const listCount = Array.isArray(alerts) ? alerts.length : null;
      return h(Fragment, null,
        h('div', { className: 'sales-redline-kpi-band', 'aria-label': '红线处置摘要' },
          h('div', { className: 'sales-funnel-step', 'data-tone': 'red' },
            h('div', { className: 'sales-funnel-step-head' }, h('span', null, 'P0 阻断红线')),
            h('strong', null, p0Count == null ? '—' : p0Count + ' 条'),
            h('span', { className: 'sales-label' }, status === 'open' ? '需优先复核处置' : redlineStatuses[status])),
          h('div', { className: 'sales-funnel-step', 'data-tone': 'orange' },
            h('div', { className: 'sales-funnel-step-head' }, h('span', null, 'P1 话术提醒')),
            h('strong', null, p1Count == null ? '—' : p1Count + ' 条'),
            h('span', { className: 'sales-label' }, '承诺或表述风险')),
          h('div', { className: 'sales-funnel-step', 'data-tone': 'blue' },
            h('div', { className: 'sales-funnel-step-head' }, h('span', null, '当前列表记录')),
            h('strong', null, listCount == null ? '—' : listCount + ' 条'),
            h('span', { className: 'sales-label' }, '筛选：' + redlineStatuses[status] + (levelFilter ? ' · ' + levelFilter : '')))),
        h('div', { className: 'sales-toolbar' },
          h('div', { className: 'sales-chips', role: 'group', 'aria-label': '处置状态' },
            ...Object.entries(redlineStatuses).map(([key, label]) => h('button', { key, type: 'button', className: 'sales-chip',
              'aria-pressed': status === key, onClick: () => { setActing(null); setNotice(null); setStatus(key); } }, label))),
          h('div', { className: 'sales-chips', role: 'group', 'aria-label': '风险级别' },
            ...[['', '全部'], ['P0', 'P0 阻断' + (counts ? ' ' + (counts.P0 ?? 0) : '')], ['P1', 'P1 提醒' + (counts ? ' ' + (counts.P1 ?? 0) : '')]].map(([lvl, label]) =>
              h('button', { key: lvl || 'all', type: 'button', className: 'sales-chip', 'aria-pressed': levelFilter === lvl,
                onClick: () => { setActing(null); setLevelFilter(lvl); } }, label))),
          quietButton('刷新', { disabled: alerts === null && !error, onClick: () => void load(status, levelFilter, '') })),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        error && h('div', { className: 'sales-actions' }, caption('读取红线告警失败：' + error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          quietButton('重试', { onClick: () => void load(status, levelFilter, '') })),
        alerts === null ? !error && h(ReadStatus,{text:'正在读取红线告警…'}) : !alerts.length
          ? h('p', { className: 'sales-empty' }, status === 'open' ? '当前没有待处置的红线告警。' : '当前状态暂无红线记录。')
          : h('div', { className: 'sales-v2-answer' }, ...alerts.map(alert => {
            const level = redlineLevel(alert.level);
            const category = redlineCategory(alert.category, alert.reason);
            const facts = [alert.reason && alert.reason !== category && '命中说明 · ' + alert.reason,
              '负责销售 · ' + (alert.ownerName || (alert.ownerId ? '已离开团队的同事' : '未指定')),
              alert.status !== 'open' && '处置结果 · ' + (redlineResults[alert.resolvedAction] || redlineStatuses[alert.status] || alert.status),
              alert.status !== 'open' && '处置人 · ' + (alert.resolvedByName || (alert.resolvedBy ? '已离开团队的同事' : '—')) + ' · ' + crmStamp(alert.resolvedAt),
              alert.resolvedNote?.trim() && '处置备注 · ' + alert.resolvedNote.trim()].filter(Boolean);
            const open = acting?.alert.id === alert.id;
            return h('article', { key: alert.id, className: 'sales-soft-card sales-v2-redline', 'data-level': alert.level },
              h('div', { className: 'sales-actions' }, h('span', { className: 'sales-pill', 'data-tone': level.tone }, level.label),
                h('strong', null, category), h('small', { className: 'sales-muted' }, crmStamp(alert.createdAt))),
              h('blockquote', null, alert.quoteRedacted || '（无摘录）'),
              ...facts.map(text => caption(text, { key: text })),
              alert.customerId && h('div', { className: 'sales-actions' }, caption('关联客户 · ' + (alert.customerName || alert.customerId)),
                onCustomer && quietButton('查看客户', { onClick: () => onCustomer(alert.customerId) })),
              alert.status === 'open' && !open && h('div', { className: 'sales-actions' },
                ...Object.entries(redlineActions).map(([action, label]) => button(label, { key: action,
                  className: action === 'confirm' ? 'sales-button sales-primary' : 'sales-button',
                  onClick: () => { setActing({ alert, action }); setNote(''); setNotice(null); } }))),
              open && h('form', { className: 'sales-form', onSubmit: resolve, 'aria-label': redlineActions[acting.action] },
                h('label', null, '处置备注（选填）', h('textarea', { rows: 2, value: note, disabled: busy,
                  placeholder: acting.action === 'dismiss' ? '说明误报原因（如上下文为合规声明）' : acting.action === 'remediate'
                    ? '说明已采取的整改措施' : '记录核查结论与跟进要求', onChange: event => setNote(event.target.value) }),
                h('small', { className: v2Length(note) > 500 ? 'sales-warning' : 'sales-muted' }, v2Length(note) + '/500 字')),
                h('div', { className: 'sales-actions' },
                  button(busy ? '提交中…' : '提交' + redlineActions[acting.action], { type: 'submit', className: 'sales-button sales-primary', disabled: busy }),
                  button('取消', { disabled: busy, onClick: () => setActing(null) }))));
          }),
          nextCursor && h('div', { className: 'sales-actions' },
            quietButton(loadingMore ? '加载中…' : '加载更多告警', { disabled: loadingMore, onClick: () => void load(status, levelFilter, nextCursor) }))));
    }
