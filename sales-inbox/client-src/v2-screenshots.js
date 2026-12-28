    // —— 聊天截图入档：选图 → 识别 → 逐条核对修改 → 保存到聊天记录 ——
    // 哪些客户值得上传由销售自己判断；AI 只负责识别，保存前每条都能改，谁说的识别不出来必须人工选。
    const pad2 = value => String(value).padStart(2, '0');
    // 上传前压缩、切长图用手机端的 image-compress.js 和 image-slice.js（构建时拼进来）。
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
        estimated: message.timeEstimated === true, cut: message.cut === true }));
    }
    function shotReviewHotspots(rows) {
      const hits = [], byKey = new Map();
      const counts = { unknown: 0, estimated: 0, attention: 0 };
      for (const row of rows) {
        const unknown = !row.direction, estimated = row.estimated === true;
        const attention = row.cut === true || /[0-9０-９￥¥$]|[零〇一二三四五六七八九十百千万亿两]+(?:元|块钱|月|日|号)|引用消息|聊天记录|转发自|撤回了一条/.test(row.content);
        if (!unknown && !estimated && !attention) continue;
        if (unknown) counts.unknown++;
        if (estimated) counts.estimated++;
        if (attention) counts.attention++;
        hits.push(row);
        byKey.set(row.key, { unknown, estimated, attention });
      }
      return { hits, byKey, counts };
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

    // 每张上传图片的小写 SHA-256，只给服务端做查重提示。算不出来就不传，不影响上传。
    async function shotRawHashes(files) {
      const subtle = typeof crypto !== 'undefined' ? crypto.subtle : null;
      if (!subtle) return null;
      const hashes = await Promise.all(files.map(async file => {
        try {
          const digest = new Uint8Array(await subtle.digest('SHA-256', await file.arrayBuffer()));
          return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
        } catch { return null; }
      }));
      return hashes.some(Boolean) ? hashes : null;
    }
    const shotIds = list => [...new Set((Array.isArray(list) ? list : []).filter(id => typeof id === 'string' && id))];
    // 上传回执：兼容旧的单个 pendingBatchId 和逐图查重的新字段。
    function shotReceipt(result) {
      const items = Array.isArray(result?.items) ? result.items : [];
      return {
        allReused: result?.status === 'all_reused',
        pendingBatchIds: shotIds([...shotIds(result?.pendingBatchIds), result?.pendingBatchId]),
        contextBatchIds: result?.coachReuseEligible === false ? [] : shotIds(result?.coachContextBatchIds),
        // 批次是别的上传留下的时，本次选的文件和它的图号对不上，不能拿来当原图。
        ownsBatch: id => !items.length || items.some(item => item?.pendingBatchId === id && item.dedupeState === 'new'),
        warnings: [
          items.some(item => item?.crossCustomerWarning === true) && '疑似其他客户聊天截图，请核对客户对象',
          items.some(item => item?.sameBinding === false) && '有截图是用另一个企微工作号上传的，请切换到该工作号查看',
        ].filter(Boolean),
      };
    }
    // 高风险说明：服务端给的中文原因直接显示，内部代码不展示。
    function shotRiskText(reasons) {
      const known = (Array.isArray(reasons) ? reasons : []).filter(text => typeof text === 'string' && /[一-鿿]/.test(text));
      return (known.join('；') || '这批截图可能不属于当前客户，或与已有记录冲突') + '。请逐条核对全部消息后再确认。';
    }
    // 只有没有任何风险提示、每条消息都识别完整的批次，才能不展开直接确认。
    const shotQuickOk = (rows, draft) => draft.highRisk !== true && !draft.mismatchWarning && !draft.alreadyUploaded &&
      !draft.warnings?.length && !rows.some(row => row.estimated) && !shotProblem(rows, draft);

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

    // —— 截图后台识别：本人名下识别中、待核对的批次。切客户、刷新都从服务端恢复 ——
    // 有识别中的批次每 3 秒查一次，否则 30 秒；页面在后台时 60 秒。会话不能查（非企微销售）就停，等下次上传再查。
    const shotJobs = (() => {
      let items = [], timer = 0, inflight = null, blocked = false, want = '', started = false;
      let changed = false;
      const listeners = new Set();
      const originals = new Map(), warnings = new Map();
      // 批次可能在首次轮询前已经完成。只跟踪本次会话提交或轮询见到识别中的批次。
      const watching = new Map(), checking = new Map(), settled = new Set();
      const retryCounts = new Map(), maxRetries = 3;
      const imports = new Map(), background = new Set();
      let account, session, sessionGeneration = v2SessionGeneration;
      function resume() {
        if (started && listeners.size && v2Token && !session) void refresh();
      }
      function reset() {
        cancelTimer(timer);
        timer = 0;
        session?.abort();
        session = inflight = null;
        changed = blocked = false;
        for (const map of [watching, checking, settled, retryCounts, originals, warnings]) map.clear();
        items = []; want = '';
        for (const listener of listeners) listener(items);
        resume();
      }
      v2SessionListeners.add(() => {
        if (!v2Token || sessionGeneration !== v2SessionGeneration) {
          sessionGeneration = v2SessionGeneration;
          reset();
        } else resume();
      });
      async function checkBatch(id, customerId, feedback, signal) {
        if (checking.has(id) || settled.has(id)) return;
        if (!imports.has(customerId) && !(feedback && background.size)) return;
        const generation = v2SessionGeneration;
        const path = '/customers/' + encodeURIComponent(customerId) + '/screenshots/pending';
        checking.set(id, signal);
        try {
          const data = await v2Request(path + (feedback ? '?batchId=' + encodeURIComponent(id) : ''), { signal });
          if (signal.aborted || generation !== v2SessionGeneration || settled.has(id) ||
              !Array.isArray(data?.items) || items.some(item => item.pendingBatchId === id)) return;
          const item = data.items.find(entry => entry.pendingBatchId === id);
          const terminal = feedback && !item && data.terminal?.pendingBatchId === id &&
            data.terminal.customerId === customerId ? data.terminal : null;
          // 回包时重新找当前客户的组件。切客后只通知列表，不持有原详情的回调。
          const receive = imports.get(customerId);
          if (terminal?.status === 'committed') {
            settled.add(id);
            if (!receive) for (const notify of background) notify(terminal);
          }
          receive?.(id, item, terminal);
        } catch (error) {
          if (signal.aborted || generation !== v2SessionGeneration || settled.has(id)) return;
          if (!(error?.status >= 500 || ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(error?.code))) return;
          const retries = retryCounts.get(id) || 0;
          if (retries >= maxRetries) {
            // 停止追查。只有服务端的 committed 回执才能通知入档。
            settled.add(id);
            return;
          }
          retryCounts.set(id, retries + 1);
          watching.set(id, customerId);
          schedule();
        } finally {
          if (settled.has(id)) retryCounts.delete(id);
          if (checking.get(id) === signal) checking.delete(id);
        }
      }
      const hidden = () => typeof document !== 'undefined' && document.hidden;
      // 测试环境可能没有计时器，没有就只在上传、放弃时手动刷新。
      const later = (fn, ms) => typeof setTimeout === 'function' ? setTimeout(fn, ms) : 0;
      const cancelTimer = id => { if (id && typeof clearTimeout === 'function') clearTimeout(id); };
      function schedule() {
        cancelTimer(timer);
        if (!started || !listeners.size || blocked) return;
        const delay = hidden() ? 60000 : watching.size ? 3000 : 30000;
        timer = later(() => void refresh(), delay);
      }
      function refresh() {
        cancelTimer(timer);
        if (inflight) return inflight;
        changed = false;
        session ??= new AbortController();
        const { signal } = session;
        inflight = v2Request('/screenshot-jobs', { timeoutMs: 15000, signal }).then(data => {
          if (changed || signal.aborted || !Array.isArray(data?.items)) return;
          blocked = false;
          items = data.items;
          const live = new Set(items.map(item => item.pendingBatchId));
          for (const item of items) {
            if (item.status === 'recognizing' && item.sameBinding !== false)
              watching.set(item.pendingBatchId, item.customerId);
            else watching.delete(item.pendingBatchId);
          }
          for (const map of [originals, warnings]) for (const id of map.keys()) if (!live.has(id)) map.delete(id);
          for (const listener of listeners) listener(items);
          for (const [id, customerId] of watching) if (!live.has(id)) {
            watching.delete(id);
            void checkBatch(id, customerId, data.uploadFeedback === true, signal);
          }
        }, error => { if (!signal.aborted && !changed && [401, 403].includes(error?.status)) blocked = true; })
          .finally(() => {
            if (signal.aborted) return;
            inflight = null;
            if (changed) return refresh();
            schedule();
          });
        return inflight;
      }
      return {
        items: () => items,
        track(customerId, ids) { for (const id of ids) watching.set(id, customerId); },
        onBatch(customerId, receive) {
          imports.set(customerId, receive);
          return () => { if (imports.get(customerId) === receive) imports.delete(customerId); };
        },
        onBackground(key, notify) {
          if (account !== undefined && key !== account) reset();
          account = key;
          background.add(notify);
          return () => background.delete(notify);
        },
        subscribe(listener) {
          if (!listeners.size && typeof window !== 'undefined') window.addEventListener?.('sales-account-changed', reset);
          listeners.add(listener);
          listener(items);
          return () => {
            listeners.delete(listener);
            if (!listeners.size) {
              cancelTimer(timer);
              timer = 0;
              if (typeof window !== 'undefined') window.removeEventListener?.('sales-account-changed', reset);
            }
          };
        },
        // 顶栏入口挂载、或刚提交了后台识别时才开始轮询；只渲染单个客户时不额外请求。
        start() { if (!started || !timer && !inflight) { started = true; void refresh(); } },
        // 上传或放弃后立即刷新；被会话拦下过的也重新试一次。
        kick(submitted = false) {
          if (submitted) started = true;
          if (!started) return Promise.resolve();
          blocked = false; changed = Boolean(inflight);
          return refresh();
        },
        originals, warnings,
        // 从任务入口点进来的批次：打开该客户后直接弹出核对。
        want(id) {
          if (id !== undefined) {
            want = id;
            // 聚焦入口也可能选中当前正在看的客户，此时不会重新挂载核对区。
            if (id && v2Token?.materialFocus) for (const listener of listeners) listener([...items]);
          }
          return want;
        },
      };
    })();
    function useShotJobs() {
      const [items, setItems] = useState(shotJobs.items());
      useEffect(() => shotJobs.subscribe(setItems), []);
      return items;
    }
    const shotPhaseText = { queued: '排队中', running: '识别中', retrying: '识别出错，稍后自动重试' };
    // 识别中的批次说明：排队中、已识别 3/7 段、出错重试。progress 按实际识别的段数计，没切的图算 1 段。
    function shotProgressText(item) {
      const total = item?.progress?.total || 0, done = Math.min(total, item?.progress?.completed || 0);
      if (item?.phase === 'retrying') return shotPhaseText.retrying + (total > 1 ? '（已识别 ' + done + '/' + total + ' 段）' : '');
      if (item?.phase === 'running' && total > 1) return '已识别 ' + done + '/' + total + ' 段';
      return shotPhaseText[item?.phase] || '识别中';
    }
    // 顶栏入口：本人所有识别中、待核对的截图，点一条直接打开该客户的核对。
    function ShotJobsTray({ onOpen }) {
      const items = useShotJobs();
      const [open, setOpen] = useState(false);
      useEffect(() => { shotJobs.start(); }, []);
      if (!items.length) return null;
      const running = items.filter(item => item.status === 'recognizing').length;
      const ready = items.length - running;
      const label = [running && '识别中 ' + running, ready && '待核对 ' + ready].filter(Boolean).join(' · ');
      return h(Fragment, null,
        visButton(h(Fragment, null, visIcon('photo'), h('span', null, '截图 ' + label)),
          () => setOpen(true), 'plain v-shot-tray' + (ready ? ' ready' : ''), null,
          { 'aria-label': '截图识别：' + label, title: '截图识别：' + label }),
        open && h(Modal, { title: '截图识别', onClose: () => setOpen(false) },
          h('div', { className: 'line' }, h('h2', null, '截图识别'), h(CloseButton, { onClose: () => setOpen(false) })),
          caption('识别在后台进行，可以先处理别的客户。识别好的批次保留 24 小时，过期未核对会自动放弃。', { className: 'sales-muted' }),
          h('ul', { className: 'v-shot-jobs' }, ...items.map(item => h('li', { key: item.pendingBatchId },
            h('button', { type: 'button', disabled: item.sameBinding === false,
              title: item.sameBinding === false ? '这批截图是用另一个企微号上传的，请切换到该企微号后核对' : undefined,
              onClick: () => { setOpen(false); onOpen?.(item); } },
              h('b', { className: 'cut' }, item.customerName || '客户'),
              h('span', { className: 'push ' + (item.status === 'recognizing' ? 'muted' : 'orange') },
                item.status === 'recognizing' ? shotProgressText(item) : '待核对')))))));
    }

    function ScreenshotImport({ lead, onSaved, compact = false, triggerUploadRef = null, quickShotPicker, shotDrafts, embedded = false, hideTrigger = false, onReviewChange, onReuse, onEvidenceRevoked }) {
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
      const materialReviewUi = useV2UiFlag('materialReviewUi');
      const [focusOnly, setFocusOnly] = useState(false);
      const [editing, setEditing] = useState('');
      const bubbleList = useRef(null);
      const hotspots = materialReviewUi ? shotReviewHotspots(rows) : null;
      const hits = hotspots?.hits || [];
      const filtered = focusOnly && hits.length > 0;
      const hiddenHighRisk = draft?.highRisk === true && filtered && hits.length < rows.length;
      useEffect(() => {
        setFocusOnly(false); setEditing('');
        if (materialReviewUi) { setSelected(''); setTiming(''); }
      }, [lead.id, draft?.pendingBatchId, materialReviewUi]);
      useEffect(() => {
        if (!hits.length && !editing) setFocusOnly(false);
      }, [hits.length, editing]);
      // 后台识别：这位客户在本企微号下识别中、待核对的批次；识别失败的批次单独提示。
      const jobs = useShotJobs();
      const mine = jobs.filter(item => item.customerId === lead.id && item.sameBinding !== false);
      const running = mine.find(item => item.status === 'recognizing');
      const wantedBatch = v2Token?.materialFocus ? shotJobs.want() : '';
      const ready = (wantedBatch && mine.find(item => item.pendingBatchId === wantedBatch && item.status === 'pending_confirmation')) ||
        mine.find(item => item.status === 'pending_confirmation');
      const live = useRef({});
      live.current = { running, ready, draft, reviewOpen };
      const loaded = useRef('');
      const receiveBatch = useRef(null);
      const [failed, setFailed] = useState(null);
      // 军师页的低风险批次先给摘要，一键确认；展开后逐条核对。
      const [expanded, setExpanded] = useState(false);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        const saved = shotDrafts?.current?.get(lead.id);
        const restore = saved && (!saved.draft.expiresAt || Date.parse(saved.draft.expiresAt) > Date.now());
        if (!restore) shotDrafts?.current?.delete(lead.id);
        pending.current = !!restore;
        loaded.current = ''; setFailed(null);
        setBusy(''); setDraft(restore ? saved.draft : null); setRows(restore ? saved.rows : []); setNotice(null); setReviewOpen(false); setOriginal(null); setExpanded(false);
        const target = files => { if (!controller.signal.aborted) return upload(files); };
        if (triggerUploadRef) triggerUploadRef.current = target;
        const unsubscribe = shotJobs.onBatch(lead.id, (id, item, terminal) => {
          if (!controller.signal.aborted) receiveBatch.current(lead.id, id, item, terminal);
        });
        return () => {
          unsubscribe();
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
      // 识别好了：载入待核对内容，出现「继续核对截图」；从顶栏入口点进来的直接打开核对。
      useEffect(() => {
        if (!ready || busy) return;
        const wanted = shotJobs.want() === ready.pendingBatchId;
        if (draft?.pendingBatchId === ready.pendingBatchId) {
          if (wanted && embedded) { shotJobs.want(''); setReviewOpen(true); }
          return;
        }
        const picked = wanted && embedded && wantedBatch === ready.pendingBatchId;
        if (picked && draft) {
          shotJobs.want('');
          if (reviewOpen) return;
        }
        if (!picked && (draft || loaded.current === ready.pendingBatchId)) return;
        loaded.current = ready.pendingBatchId;
        setNotice(cur => cur?.submitted ? null : cur);
        void loadPending(ready.pendingBatchId, wanted, picked ? draft : null);
      }, [ready?.pendingBatchId, draft?.pendingBatchId, busy, wantedBatch, reviewOpen]);
      receiveBatch.current = (customerId, id, item, terminal) => {
        if (customerId !== lead.id || scope.current?.signal.aborted) return;
        if (item) return showPending(id, item, false);
        if (terminal?.status === 'revoked') return dropRevoked(id);
        if (terminal?.status !== 'committed') {
          setNotice(cur => cur?.submitted?.includes(id) ? null : cur);
          return;
        }
        clearBatch(id);
        setNotice({ text: terminal.filing === 'automatic-double-read' ? '截图已自动入档。' : '截图已入档。' });
        onSaved?.(terminal);
      };

      async function loadPending(id, open, replace = null) {
        const signal = scope.current?.signal;
        if (!signal || signal.aborted) return;
        try {
          const data = await v2Request(path + '/pending', { signal, timeoutMs: 20000 });
          if (signal.aborted || loaded.current !== id) return;
          const item = (data?.items || []).find(entry => entry.pendingBatchId === id);
          if (item) showPending(id, item, open, replace);
          else setNotice(cur => cur?.submitted?.includes(id) ? null : cur);
        } catch (error) {
          if (!signal.aborted) setNotice({ error: true, text: error.message });
        }
      }
      function showPending(id, item, open, replace = null) {
        // 等待新批次期间仍可继续核对旧草稿。仅替换点选时那份仍收起的草稿。
        if (replace && (live.current.draft !== replace || live.current.reviewOpen)) return;
        if (item.status === 'failed') {
          setNotice(null);
          return setFailed(item);
        }
        if (item.status !== 'pending_confirmation' || !Array.isArray(item.messages) || (pending.current && !replace)) return;
        const files = shotJobs.originals.get(id);
        const next = { ...item, targetId: lead.id, warnings: shotJobs.warnings.get(id), ...screenshotDraftImages(item, files) };
        const nextRows = shotDraftRows(item.messages);
        pending.current = true;
        shotDrafts?.current?.set(lead.id, { draft: next, rows: nextRows });
        setFailed(null);
        setDraft(next); setRows(nextRows); setOriginal(null); setExpanded(false);
        if (open && shotJobs.want() === id) shotJobs.want('');
        if (embedded) setReviewOpen(open);
        setNotice({ text: '截图识别好了，请逐条核对，改好后保存。' });
      }
      // 取消识别中的批次，或清掉识别失败的批次。
      async function drop(id, text) {
        const signal = scope.current?.signal;
        if (!signal || signal.aborted || !id) return;
        setFailed(null);
        setNotice(text ? { text } : null);
        await v2Request(path + '/discard', { method: 'POST', json: { pendingBatchId: id }, signal }).catch(() => undefined);
        if (!signal.aborted) void shotJobs.kick();
      }

      async function upload(files) {
        const signal = scope.current?.signal;
        if (!signal || signal.aborted) return;
        if (pending.current) return setNotice({ error: true, text: '本批截图还在处理，请先核对保存或放弃，再添加新截图。' });
        const { running: busyJob, ready: readyJob } = live.current;
        if (busyJob || readyJob) return setNotice({ error: true,
          text: '这位客户还有一批截图' + (busyJob ? '在识别' : '待核对') + '，处理完再传新的。' });
        if (files.length > pcShotLimits.count) return setNotice({ error: true, text: pcShotError(files) });
        pending.current = true;
        setFailed(null);
        setBusy('reading');
        setNotice({ text: '正在识别截图，大约需要半分钟…' });
        try {
          // 先在本机压缩再校验大小：原图超限但压缩后够小的也能传。
          const ready = await compressScreenshots(files);
          if (signal.aborted) return;
          const problem = pcShotError(ready);
          if (problem) { pending.current = false; setNotice({ error: true, text: problem }); return; }
          // 长截图切成几段并行识别，原图照常上传留作证据；切不了就只传原图。
          const slices = await sliceScreenshots(ready);
          if (signal.aborted) return;
          const body = new FormData();
          for (const file of ready) body.append('images', file, file.name || 'screenshot.png');
          for (const { file, image, part, parts, top, height } of slices) {
            body.append(['segment', image, part, parts, top, height].join('.'), file, file.name);
          }
          const hashes = await shotRawHashes(ready);
          if (signal.aborted) return;
          if (hashes) body.append('rawHashes', JSON.stringify(hashes));
          const result = await v2Request(path + '?async=1', { method: 'POST', body, signal, timeoutMs: 90000 });
          if (signal.aborted) return;
          const receipt = shotReceipt(result);
          const say = text => setNotice({ text: [text, ...receipt.warnings].join('。') + '。', error: receipt.warnings.length > 0 });
          if (receipt.contextBatchIds.length) onReuse?.(receipt.contextBatchIds);
          if (receipt.warnings.length) for (const id of receipt.pendingBatchIds) shotJobs.warnings.set(id, receipt.warnings);
          // 全部图片都是已核对过的：不再识别，历史批次已附入下一轮军师。
          if (receipt.allReused) {
            pending.current = false;
            say('已复用历史已核对截图（无需重复识别）');
            return true;
          }
          // 后台识别：服务端收下就返回，识别好了再从任务列表载入核对内容。
          if (result?.status === 'recognizing' && receipt.pendingBatchIds.length) {
            pending.current = false;
            if (embedded) for (const id of receipt.pendingBatchIds) if (receipt.ownsBatch(id)) shotJobs.originals.set(id, ready);
            setNotice({
              text: ['已提交识别，可以先处理别的客户。需要核对时会提醒你', ...receipt.warnings].join('。') + '。',
              error: receipt.warnings.length > 0,
              submitted: receipt.pendingBatchIds,
            });
            shotJobs.track(lead.id, receipt.pendingBatchIds.filter(id => id === result.pendingBatchId || receipt.ownsBatch(id)));
            void shotJobs.kick(true);
            return true;
          }
          // 没有新图、只有以前上传后还没核对的批次：直接载入第一批，其余的随任务列表依次出现。
          if (receipt.pendingBatchIds.length && !Array.isArray(result.messages)) {
            pending.current = false;
            loaded.current = receipt.pendingBatchIds[0];
            say('这些截图已在待核对批次里，请先核对');
            void shotJobs.kick(true);
            await loadPending(receipt.pendingBatchIds[0], true);
            return true;
          }
          if (!result?.pendingBatchId || !Array.isArray(result.messages)) throw new Error('无法读取截图批次，请重新识别。');
          setExpanded(false);
          const draft = { ...result, warnings: receipt.warnings, multiImage: files.length > 1, targetId: lead.id,
            ...((embedded || v2Token?.materialReviewUi) && { originals: files }) };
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
        const highRisk = draft.highRisk === true;
        if (highRisk && hiddenHighRisk) return setFocusOnly(false);
        if (highRisk && !draft.riskChecked) return setNotice({ error: true, text: '请逐条核对消息，并勾选确认后再保存。' });
        const schema = highRisk ? 2 : draft.confirmationSchema;
        setBusy('saving');
        try {
          const result = await v2Request(path + '/confirm', { method: 'POST', signal,
            json: { pendingBatchId: draft.pendingBatchId, ...(schema === 2 && { confirmationSchema: 2 }),
              ...(rows.some(row=>row.insertDraft) && {includeAnchors:true}),
              messages: shotPayload(rows, schema), ...(draft.painPoint && { painPoint: true }),
              ...(highRisk && { highRiskConfirmed: true, riskVersion: draft.riskVersion }) } });
          if (signal.aborted) return;
          await finishDraftCalls(rows,result,{request:v2Request,id:lead.id,signal});
          if(signal.aborted)return;
          pending.current = false;
          setDraft(null); setRows([]);
          shotDrafts?.current?.delete(lead.id);
          const dedupTotal = Number(result.dedupSkippedCount ?? result.dedupedCount) || 0;
          const skipped = dedupTotal ? '，重复的 ' + dedupTotal + ' 条已跳过' : '';
          const pain = draft.painPoint ? '，已记挖出痛点' : '';
          setNotice(compact && onSaved ? null : { text: '已保存 ' + (result.insertedCount || 0) + ' 条到聊天记录' + skipped + pain + '。' });
          onSaved?.(draft.painPoint ? { ...result, painPointRecorded: true } : result);
          void shotJobs.kick();
        } catch (error) {
          if (signal.aborted) return;
          if (error.code === 'EVIDENCE_REVOKED') return dropRevoked(draft.pendingBatchId);
          if (['HIGH_RISK_REVIEW_REQUIRED', 'DIRECTION_REQUIRED'].includes(error.code)) { setExpanded(true); if (embedded) setReviewOpen(true); }
          setNotice({ error: true, text: error.code === 'ALREADY_RESOLVED' ? '本批已处理，请刷新聊天记录核对结果。' : error.message });
          if (error.code === 'HIGH_RISK_REVIEW_REQUIRED') await reloadRisk(draft, signal);
        } finally {
          if (!signal.aborted) setBusy('');
        }
      }
      function clearBatch(id) {
        setFailed(cur => cur?.pendingBatchId === id ? null : cur);
        if (shotDrafts?.current?.get(lead.id)?.draft?.pendingBatchId === id) shotDrafts.current.delete(lead.id);
        if (draft?.pendingBatchId !== id) return;
        pending.current = false;
        loaded.current = id;
        setDraft(null); setRows([]); setReviewOpen(false); setExpanded(false); setOriginal(null);
      }
      // 证据已撤回：本批草稿和附给军师的批次一起清掉。
      function dropRevoked(id) {
        clearBatch(id);
        setNotice({ error: true, text: '这批截图的证据已撤回，已清理本批，请重新上传。' });
        onEvidenceRevoked?.(id);
        void shotJobs.kick();
      }
      // 风险版本变化后重新拉取本批。消息没变时保留已做的修改，变了就按最新内容重新核对。
      async function reloadRisk(old, signal) {
        try {
          const data = await v2Request(path + '/pending', { signal, timeoutMs: 20000 });
          if (signal.aborted) return;
          const item = (data?.items || []).find(entry => entry.pendingBatchId === old.pendingBatchId);
          if (!item || !Array.isArray(item.messages)) return setNotice({ error: true, text: '本批状态已变化，请刷新后重新核对。' });
          const same = JSON.stringify(item.messages) === JSON.stringify(old.messages);
          setDraft(current => current && { ...current, highRisk: true, riskChecked: false, riskVersion: item.riskVersion,
            riskReasons: item.riskReasons, messages: item.messages });
          if (!same) setRows(shotDraftRows(item.messages));
        } catch (error) {
          if (!signal.aborted) setNotice({ error: true, text: '最新批次读取失败，请重试。' + error.message });
        }
      }
      async function discard() {
        const id = draft?.pendingBatchId;
        shotDrafts?.current?.delete(lead.id);
        pending.current = false;
        setDraft(null); setRows([]); setNotice({ text: '已放弃这批截图。' });
        if (id) await v2Request(path + '/discard', { method: 'POST', json: { pendingBatchId: id }, signal: scope.current.signal }).catch(() => undefined);
        if (id) void shotJobs.kick();
      }
      function invalidateRiskCheck() {
        if (materialReviewUi && draft?.highRisk && draft.riskChecked)
          setDraft(current => current && { ...current, riskChecked: false });
      }
      const change = (key, patch) => {
        invalidateRiskCheck();
        setRows(list => list.map(row => row.key === key ? { ...row, ...patch } : row));
      };
      const remove = key => {
        const next = rows.filter(item => item.key !== key);
        const problem = shotMappingProblem(next, draft);
        if (problem) return setNotice({ error: true, text: problem });
        invalidateRiskCheck();
        setRows(next);
        setNotice(null);
      };

      if (!draft || draft.targetId !== lead.id) {
        if (embedded && running) return h('div', { className: 'minor v-review-hint v-shot-running', role: 'status' },
          h('span', null, '截图' + shotProgressText(running) + '，可以先处理别的客户'),
          quietButton('取消', { onClick: () => void drop(running.pendingBatchId, '已取消这批截图识别。') }),
          notice?.error && h('span', { role: 'alert', style: { flexBasis: '100%', color: 'var(--red)' } }, notice.text));
        if (embedded && failed) return h('div', { className: 'minor v-review-hint', role: 'alert', 'data-error': true },
          h('span', null, '截图识别没有成功：' + (v2Messages[failed.code] || '请换清晰的截图重新上传。').replace(/[。.]$/, '') + '。'),
          quietButton('知道了', { onClick: () => void drop(failed.pendingBatchId, '') }));
        if (embedded) return notice?.text && caption(notice.text, { role: notice.error ? 'alert' : 'status',
          className: 'minor v-review-hint', 'data-error': notice.error });
        if (compact) {
          const showNotice = Boolean(notice?.text) && !(hideTrigger && failed) && !(hideTrigger && running && notice?.submitted && !notice?.error);
          return h(Fragment, null,
            h('input', { ref: picker, type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true,
              onChange: event => { const files = Array.from(event.target.files || []); event.target.value = ''; void upload(files); } }),
            !hideTrigger && button(busy === 'reading' ? '正在识别…' : '上传聊天截图', {
              className: 'sales-button', disabled: Boolean(busy), onClick: () => picker.current?.click(),
            }),
            hideTrigger && running && h('div', { className: 'minor v-review-hint v-shot-running', role: 'status' },
              h('span', null, '截图' + shotProgressText(running) + '，可先继续提问'),
              quietButton('取消', { onClick: () => void drop(running.pendingBatchId, '已取消这批截图识别。') })),
            hideTrigger && failed && h('div', { className: 'minor v-review-hint', role: 'alert', 'data-error': true },
              h('span', null, '截图识别没有成功：' + (v2Messages[failed.code] || '请换清晰的截图重新上传。').replace(/[。.]$/, '') + '。'),
              quietButton('知道了', { onClick: () => void drop(failed.pendingBatchId, '') })),
            showNotice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error, style: { flexBasis: '100%' } }));
        }
        return h('section', { className: 'sales-soft-card sales-shot-import', 'aria-label': '上传聊天截图' },
          h('input', { ref: picker, type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true,
            onChange: event => { const files = Array.from(event.target.files || []); event.target.value = ''; void upload(files); } }),
          h('div', { className: 'sales-actions' },
            button(busy === 'reading' ? '正在识别…' : '上传聊天截图', { className: 'sales-button sales-primary', disabled: Boolean(busy), onClick: () => picker.current?.click() }),
            caption('最多 9 张，压缩后每张不超过 10 MB，合计不超过 30 MB。识别后先核对再保存。')),
          notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }));
      }

      if (compact && !embedded && !expanded && shotQuickOk(rows, draft)) return h('section', { className: 'sales-soft-card', 'aria-label': '截图识别结果' },
        h('strong', null, '识别到 ' + rows.length + ' 条消息，确认属于「' + (draft.customerName || lead.name) + '」？'),
        ...rows.slice(0, 3).map(row => h('small', { key: row.key, className: 'sales-muted' },
          (row.direction === 'incoming' ? '客户：' : '我方：') + row.content.slice(0, 60))),
        rows.length > 3 && h('small', { className: 'sales-muted' }, '还有 ' + (rows.length - 3) + ' 条，可展开查看'),
        notice?.error && caption(notice.text, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        h('div', { className: 'sales-actions' },
          button(busy === 'saving' ? '正在保存…' : '确认入档', { className: 'sales-button sales-primary', disabled: Boolean(busy), onClick: () => void save() }),
          quietButton('展开核对', { disabled: Boolean(busy), onClick: () => setExpanded(true) }),
          quietButton('放弃这批', { disabled: Boolean(busy), onClick: () => void discard() })));

      // 只过滤渲染列表。编辑、删除、校验和提交始终使用完整 rows。
      // 连续输入时即便暂时删光数字，也不要卸载正在编辑的气泡或时间框。
      const visibleRows = !filtered ? rows : !editing || hotspots.byKey.has(editing) ? hits
        : rows.filter(row => row.key === editing || hotspots.byKey.has(row.key));
      const unknown = hotspots?.counts.unknown ?? rows.filter(row => !row.direction).length;
      const locked = busy === 'saving';
      const calls = rows.filter(row => screenshotCall(row.content));
      const batch = files => batchCalls({rows,files,signal:scope.current.signal,stage:(row,callDraft)=>change(row.key,{callDraft})});
      function attach(row,files) {
        if (locked) return;
        if (files?.length > 1) return batch(files);
        openCallEditor({request:v2Request,id:lead.id,signal:scope.current.signal,slot:callDraftSlot(row),files,
          context:[rows[rows.indexOf(row)-1]?.content,rows[rows.indexOf(row)+1]?.content].filter(Boolean).map(t=>t.slice(0,80)).join(' / '),
          staged:row.callDraft,stage:callDraft=>change(row.key,{callDraft})});
      }
      const originals = (embedded || materialReviewUi) && Array.isArray(draft.originals) ? draft.originals : [];
      const viewing = Number.isInteger(original) && original >= 0 && original < originals.length ? original : null;
      const hasOriginal = index => Number.isInteger(index) && index >= 0 && index < originals.length && !!originals[index];
      const selectedRow = rows.find(row => row.key === selected);
      // 点别的消息时收起上一条的改时间框。
      const select = key => { setSelected(key); if (timing !== key) setTiming(''); };
      function locate(row) {
        select(row.key);
        if (viewing !== null && hasOriginal(row.imageIndex)) setOriginal(row.imageIndex);
        requestAnimationFrame(() => bubbleList.current?.querySelector('[data-position="' + row.position + '"]')
          ?.scrollIntoView({ block: 'center' }));
      }
      function reviewNavigation() {
        const { unknown, estimated, attention } = hotspots.counts;
        const next = hits.findIndex(row => row.position > (selectedRow?.position ?? -1));
        const index = next < 0 ? 0 : next;
        return h('div', { className: 'sales-shot-nav', role: 'group', 'aria-label': '重点核对导航' },
          h('span', null, hits.length
            ? '待重点核对 ' + hits.length + ' 处：方向待选 ' + unknown + ' · 时间待核 ' + estimated + ' · 含数字/特殊内容 ' + attention
            : '未发现方向、时间或数字重点项，可核对原图后保存'),
          hits.length > 0 && h('div', { className: 'sales-actions' },
            quietButton('全部 ' + rows.length + ' 条', { 'aria-pressed': !filtered, onClick: () => setFocusOnly(false) }),
            quietButton('仅看重点 ' + hits.length + ' 条', { 'aria-pressed': filtered, onClick: () => setFocusOnly(true) }),
            quietButton('定位下一处（' + (index + 1) + '/' + hits.length + '）', { onClick: () => locate(hits[index]) })),
          hiddenHighRisk && h('strong', { role: 'alert' }, '高风险批次提交前请切回「全部消息」逐条核对'));
      }
      // 微信式左右气泡：客户在左，我方在右；时间相同的连续消息只显示一次时间条。
      function shotBubbleRows() {
        const items = [];
        let lastTime = null;
        for (const row of visibleRows) {
          const hotspot = hotspots?.byKey.get(row.key);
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
            ...(materialReviewUi && { 'data-position': row.position,
              onFocus: e => { if (e.target.isContentEditable || e.target.type === 'datetime-local') setEditing(row.key); },
              onBlur: () => setEditing('') }),
            'data-selected': selected === row.key || undefined, onClick: () => select(row.key) },
            side !== 'unknown' && h('button', { type: 'button', className: 'sales-shot-avatar', disabled: locked,
              'aria-label': '换成' + (side === 'in' ? '我方' : '客户') + '说的', onClick: swap }, side === 'in' ? '客' : '我'),
            h('div', { className: 'sales-shot-body' },
              h('div', { className: 'sales-shot-meta' },
                side === 'unknown' && h('small', { 'data-warn': true }, '没认出是谁说的'),
                hotspot?.estimated && h('small', { 'data-warn': true }, '时间待核'),
                hotspot?.attention && h('small', { 'data-warn': true }, '含数字/特殊内容'),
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
                onChange: content => change(row.key, { content,callDraft:null }) }),
              screenshotCall(row.content) && h('button',{type:'button',disabled:locked,className:'call-drop',
                onClick:()=>attach(row),onDragOver:e=>{e.preventDefault();e.stopPropagation();},
                onDrop:e=>{e.preventDefault();e.stopPropagation();attach(row,[...e.dataTransfer.files]);}},
                row.callDraft?.label || '补录音 · 拖到这里或点击添加'),
              side === 'unknown' && h('div', { className: 'sales-shot-pick' },
                button('← 客户说的', { disabled: locked, onClick: () => change(row.key, { direction: 'incoming' }) }),
                button('我方说的 →', { disabled: locked, 'data-side': 'out', onClick: () => change(row.key, { direction: 'outgoing' }) })),
              row.insertDraft && h('small',null,(row.insertDraft.input.side==='before'?'之前':'之后')+'插入 · '+row.insertDraft.label),
              selected === row.key && h('div', { className: 'sales-shot-tools' },
                button('插入通话',{disabled:locked,onClick:event=>{
                  event.stopPropagation();
                  openCallEditor({request:v2Request,id:lead.id,signal:scope.current.signal,
                    anchor:{...row,occurredAt:callDraftSlot(row).at},staged:row.insertDraft,context:row.content.slice(0,80),
                    stage:insertDraft=>change(row.key,{insertDraft})});
                }}),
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
        viewing !== null && h(VisualShotOriginals, { customerId:lead.id, files: originals, duplicate: draft.duplicateImages, index: viewing,
          onPick: setOriginal, onClose: () => setOriginal(null) }),
        h('div', { className: 'sales-shot-main', 'data-review-ui': materialReviewUi || undefined },
        originals.length > 0 && viewing === null && h('div', { className: 'sales-shot-originals' },
          materialReviewUi ? quietButton('分栏对照原图', { disabled: !originals.some(Boolean),
            onClick: () => setOriginal(hasOriginal(selectedRow?.imageIndex) ? selectedRow.imageIndex : originals.findIndex(Boolean)) })
          : originals.map((file, i) => h('button', { type: 'button', key: i, title: file?.name, disabled: !file, onClick: () => setOriginal(i) },
            '查看原图' + (originals.length > 1 ? ' ' + (i + 1) : '') + (draft.duplicateImages?.includes(i) ? ' · 重复' : '')))),
        ...(draft.warnings || []).map(text => caption(text + '。', { key: text, role: 'alert', className: 'sales-feedback', 'data-error': true })),
        draft.highRisk === true && caption(shotRiskText(draft.riskReasons), { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        draft.mismatchWarning && caption((mismatchText[draft.mismatchReason] || '截图和当前客户需要确认') +
          '。截图聊天对象：' + (draft.partnerTitle || '未识别') + '；当前客户：' + (draft.customerName || lead.name) + '。确认是这位再保存。',
          { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        Array.isArray(draft.duplicateImages) && draft.duplicateImages.length > 0 && caption('本批有 ' + draft.duplicateImages.length + ' 张重复截图，已自动跳过识别。', { className: 'sales-muted' }),
        draft.alreadyUploaded && caption('提示：部分截图之前已上传入档，确认时重复消息将自动跳过。', { className: 'sales-warning' }),
        h('div', { className: 'sales-shot-legend' },
          h('span', null, h('i', { className: 'sales-shot-key' }), '客户', h('i', { className: 'sales-shot-key out' }), '我方'),
          h('span', null, '点气泡改文字 · 点头像换边')),
        calls.length > 0 && h('div',{className:'sales-actions'},
          h('small',null,'识别到 '+calls.length+' 次通话 · 可先入档，稍后补录'),
          quietButton('定位下一条',{disabled:locked,onClick:e=>{
            const index = calls.findIndex(r=>r.key===selected);
            const next = (index+1)%calls.length;
            if (materialReviewUi) {
              if (filtered && !hotspots.byKey.has(calls[next].key)) setFocusOnly(false);
              return locate(calls[next]);
            }
            select(calls[next].key);
            e.currentTarget.closest('.sales-shot-main')?.querySelectorAll('.call-drop')[next]?.scrollIntoView({block:'center'});
          }}),
          quietButton('批量添加录音',{disabled:locked,onClick:()=>batch()})),
        materialReviewUi && reviewNavigation(),
        h('ol', { className: 'sales-shot-rows', ref: bubbleList }, ...shotBubbleRows()),
        unknown > 0 && caption('有 ' + unknown + ' 条没认出是谁说的，请点「客户说的」或「我方说的」。', { className: 'sales-warning' }),
        h('small', { className:'quiet' }, '新增聊天截图确认后计入上传日的有效沟通，同一客户每天一次。'),
        h('label', { className: 'sales-nset-ctrl', style: { fontSize: '12px', color: 'var(--muted)', cursor: 'pointer' } },
          h('input', { type: 'checkbox', className: 'sales-switch-input', checked: Boolean(draft.painPoint), disabled: busy === 'saving',
            onChange: event => { const checked = event.target.checked; setDraft(current => current && { ...current, painPoint: checked }); } }),
          '这批聊天里挖出了客户痛点'),
        draft.highRisk === true && h('label', { className: 'sales-nset-ctrl', style: { fontSize: '12px', color: 'var(--ink)', cursor: 'pointer' } },
          h('input', { type: 'checkbox', className: 'sales-switch-input', checked: Boolean(draft.riskChecked), disabled: locked || hiddenHighRisk,
            onChange: event => { const checked = event.target.checked; setDraft(current => current && { ...current, riskChecked: checked }); } }),
          '我已逐条核对全部消息，确认属于当前客户'),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        h('div', { className: 'sales-actions' },
          button(busy === 'saving' ? '正在保存…' : '保存到聊天记录', { className: 'sales-button sales-primary', disabled: Boolean(busy) || !rows.length || hiddenHighRisk || (draft.highRisk === true && !draft.riskChecked), onClick: () => void save() }),
          embedded && quietButton('稍后核对', { disabled: Boolean(busy), onClick: () => setReviewOpen(false) }),
          quietButton('放弃这批', { disabled: Boolean(busy), onClick: () => void discard() }))));
      // 军师页平时内嵌核对，展开原图时复用同一个宽弹窗。
      if (!embedded && viewing === null) return editor;
      return h(Modal, { title: '核对截图识别结果', variant: viewing !== null ? 'shot-review-split' : 'shot-review',
        onClose: () => {
          if (busy) return;
          if (embedded) setReviewOpen(false);
          else setOriginal(null);
        } }, editor);
    }
