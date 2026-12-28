    // The visual workbench uses the existing authenticated evidence, upload and quick-note endpoints.
    const visualConversationStyles = `
      .sales-visual .v-flow { overflow-anchor: none; }
      .sales-visual .v-flow .words { min-width: 0; }
      .sales-visual .v-flow .who { flex-wrap: wrap; overflow-wrap: anywhere; }
      .sales-visual .v-flow .who .cut { max-width: 12em; }
      .sales-visual .v-flow .who .v-origin, .sales-visual .v-flow .who .v-origin:hover {
        display: inline-flex; align-items: center; gap: 6px; border: 1px solid transparent;
        color: var(--muted); cursor: default; white-space: nowrap;
      }
      .sales-visual .v-flow .v-match .bubble, .sales-visual .v-flow .callout.v-match, .sales-visual .v-flow .internal.v-match {
        border-color: var(--blue); box-shadow: 0 0 0 2px var(--blue-soft);
      }
      .sales-visual .v-flow .callout audio, .sales-visual .v-file-media audio { width: 100%; height: 34px; }
      .sales-visual .v-flow .callout summary { cursor: pointer; flex-wrap: wrap; }
      .sales-visual .v-flow .callout .v-audio-track { position: relative; min-width: 0; height: 23px; }
      .sales-visual .v-flow .callout .v-audio-track::before {
        content: ""; position: absolute; inset: 0 4px;
        background: linear-gradient(to right, var(--blue) var(--played, 0%), var(--blue-stroke) var(--played, 0%));
        mask: repeating-linear-gradient(90deg, #000 0 2px, transparent 2px 4px) center / 100% 8px no-repeat,
          repeating-linear-gradient(90deg, #000 0 2px, transparent 2px 20px) center / 100% 16px no-repeat;
      }
      .sales-visual .v-flow .callout .v-audio-duration { font-variant-numeric: tabular-nums; white-space: nowrap; }
      .sales-visual .v-flow .v-note { overflow-wrap: anywhere; text-align: center; font-size: 12px; color: var(--muted); }
      .sales-visual .v-review-hint, .sales-visual .v-draft-report { margin: 5px 0; font-size: 12px; overflow-wrap: anywhere; }
      .sales-visual .v-draft-report { max-height: 60px; overflow: auto; }
      /* 截图后台识别：顶栏入口、任务列表、当前客户的识别中提示 */
      .sales-visual .v-shot-tray { gap: 5px; font-size: 12px; color: var(--muted); }
      .sales-visual .v-shot-tray.ready { color: var(--warn); background: var(--orange-soft); border-color: var(--orange-stroke); }
      .sales-visual .v-shot-jobs { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 6px; min-width: min(420px, 80vw); }
      .sales-visual .v-shot-jobs button { width: 100%; display: flex; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); color: var(--ink); text-align: left; font-weight: 400; }
      .sales-visual .v-shot-jobs button:hover:not(:disabled) { background: var(--surface-hover); }
      .sales-visual .v-shot-jobs small { color: var(--subtle); flex: none; }
      .sales-visual .v-shot-jobs .muted { color: var(--muted); } .sales-visual .v-shot-jobs .orange { color: var(--warn); }
      .sales-visual .v-shot-running, .sales-visual .v-review-hint[data-error=true] { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sales-visual .v-shot-running { color: var(--muted); }
      .sales-visual .v-review-hint[data-error=true], .sales-visual .v-draft-report[role=alert],
      .sales-visual .v-flow [role=alert], .sales-visual .file[data-failed=true] { color: var(--red); }
      .sales-visual .file .txt.cut { flex: 1; text-align: left; }
      .sales-visual .file .ico { flex: none; }
      .sales-visual .v-file-media { display: grid; gap: 12px; overflow-wrap: anywhere; }
      .sales-visual .v-file-media img { max-width: 100%; max-height: 66dvh; object-fit: contain; margin-inline: auto; }
      .sales-visual .v-flow .v-archive-file { overflow-wrap: anywhere; min-width: 0; }
      .sales-visual .v-flow .v-archive-file button { flex: none; }
      .sales-visual .inputArea input[hidden] { display: none; }
      .sales-visual .inputArea .attRow .file { min-width: 0; }
      .sales-visual .inputArea .composeFoot small { min-width: 0; max-width: 45%; white-space: nowrap; }
      .sales-visual .inputArea .composeFoot small svg { flex: none; }
      @media (max-width:745px) { .sales-visual .inputArea .v-submit { margin-left: auto; } }
      .sales-visual .chat .overlayDrop { pointer-events: none; }
      .sales-visual .chat .overlayDrop[hidden] { display: none; }
      .sales-visual .sales-modal-box[data-variant^="shot-review"] { width: min(670px, 94vw); max-height: 88dvh; overflow: auto; }
      .sales-visual .sales-modal-box[data-variant="shot-review-split"] { width: min(1180px, 96vw); height: 88dvh; }
      .sales-visual .sales-modal-box[data-variant^="shot-review"][open] { display: flex; flex-direction: column; overflow: hidden; }
      .sales-visual .sales-shot-import .sales-actions { flex-wrap: wrap; }
      /* 核对截图：微信式左右气泡，客户在左、我方在右（工作台浅蓝） */
      .sales-visual .sales-modal-box[data-variant^="shot-review"] .sales-shot-import { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 8px; }
      .sales-visual .sales-shot-main { flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
      .sales-visual .sales-shot-originals { display: flex; flex-wrap: wrap; gap: 6px; }
      .sales-shot-main[data-review-ui=true] { overflow: auto; overscroll-behavior: contain; }
      .sales-shot-main[data-review-ui=true] .sales-shot-meta { flex-wrap: wrap; }
      .sales-shot-nav { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; padding: 7px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--ink); font-size: 12px; }
      .sales-shot-nav .sales-actions { display: flex; flex-wrap: wrap; gap: 5px; }
      .sales-shot-nav button[aria-pressed=true] { color: var(--focus); background: var(--blue-soft); border-color: var(--blue-stroke); }
      .sales-shot-nav strong { color: var(--orange); }
      /* 打开原图：左原图、右核对；长截图在左栏按宽度铺满、上下滚动 */
      .sales-visual .sales-modal-box .sales-shot-import[data-split=true] { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); grid-template-rows: auto minmax(0, 1fr); gap: 10px 16px; }
      .sales-visual .sales-modal-box .sales-shot-import[data-split=true] > h3 { grid-column: 1 / -1; }
      .sales-visual .v-shot-originals { min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); overflow: hidden; }
      .sales-visual .v-shot-originals-head { display: flex; align-items: center; gap: 6px; padding: 6px; border-bottom: 1px solid var(--line); background: var(--bg); }
      .sales-visual .v-shot-originals-tabs { flex: 1; min-width: 0; display: flex; gap: 4px; overflow-x: auto; }
      .sales-visual .v-shot-originals-head button { min-height: 26px; padding: 0 8px; font-weight: 400; flex: none; }
      .sales-visual .v-shot-originals-tabs button[aria-pressed=true] { color: var(--focus); background: var(--blue-soft); border-color: var(--blue-stroke); }
      .sales-visual .v-shot-originals-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
      .sales-visual .v-shot-originals-body .v-review-image { display: block; max-width: 100%; height: auto; margin: 0 auto; cursor: zoom-in; }
      .sales-visual .v-shot-originals-body[data-actual=true] .v-review-image { max-width: none; cursor: zoom-out; }
      @media (max-width: 900px) {
        .sales-visual .sales-modal-box .sales-shot-import[data-split=true] { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 42dvh) minmax(0, 1fr); }
      }
      .sales-visual .sales-shot-legend { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--muted); }
      .sales-visual .sales-shot-legend > span:first-child { display: inline-flex; align-items: center; gap: 4px; }
      .sales-visual .sales-shot-key { width: 10px; height: 10px; border-radius: 3px; border: 1px solid var(--line-strong); background: var(--shot-in); }
      .sales-visual .sales-shot-key.out { margin-left: 8px; background: var(--shot-out); border-color: var(--blue-stroke); }
      .sales-visual .sales-shot-rows { flex: 1; min-height: 160px; overflow: auto; overscroll-behavior: contain; list-style: none; margin: 0; padding: 4px 14px 14px; display: block; border-radius: 8px; border: 1px solid var(--line); background: var(--surface); }
      .sales-visual .sales-shot-time { text-align: center; margin: 12px 0 8px; }
      .sales-visual .sales-shot-time button { border: 0; background: transparent; min-height: 0; padding: 2px 7px; border-radius: 5px; font-size: 11px; font-weight: 400; color: var(--subtle); }
      .sales-visual .sales-shot-time button:hover { background: var(--surface-hover); }
      .sales-visual .sales-shot-time[data-estimated=true] button { color: var(--orange); background: var(--orange-soft); }
      .sales-visual .sales-shot-row { display: flex; gap: 9px; align-items: flex-start; margin: 0 0 12px; padding: 0; border: 0; background: transparent; }
      .sales-visual .sales-shot-row[data-side=out] { flex-direction: row-reverse; }
      .sales-visual .sales-shot-row[data-side=unknown] { justify-content: center; }
      .sales-visual .sales-shot-avatar { width: 34px; height: 34px; min-height: 0; padding: 0; flex: none; border-radius: 7px; font-size: 13px; font-weight: 600; color: var(--muted); background: var(--shot-in); border: 1px solid var(--line); }
      .sales-visual .sales-shot-row[data-side=out] .sales-shot-avatar { background: var(--blue); border-color: var(--blue); color: var(--ui-on-accent); }
      .sales-visual .sales-shot-body { max-width: 72%; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; }
      .sales-visual .sales-shot-row[data-side=out] .sales-shot-body { align-items: flex-end; }
      .sales-visual .sales-shot-row[data-side=unknown] .sales-shot-body { max-width: 86%; align-items: center; }
      .sales-visual .sales-shot-meta { display: flex; gap: 5px; margin: 0 2px 3px; }
      .sales-visual .sales-shot-meta:empty { display: none; }
      .sales-visual .sales-shot-meta small { font-size: 10.5px; color: var(--subtle); padding: 0 5px; border-radius: 4px; background: var(--line-soft); }
      .sales-visual .sales-shot-meta small[data-warn=true] { color: var(--orange); background: var(--orange-soft); }
      .sales-visual .sales-shot-imgtag { min-height: 0; padding: 0 5px; border: 0; border-radius: 4px; font-size: 10.5px; font-weight: 400; color: var(--subtle); background: var(--line-soft); }
      .sales-visual .sales-shot-imgtag:hover, .sales-visual .sales-shot-imgtag[data-on=true] { color: var(--focus); background: var(--blue-soft); }
      .sales-visual .sales-shot-bubble { position: relative; min-width: 40px; padding: 8px 11px; border-radius: 6px; font-size: 13.5px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; outline: none; cursor: text; color: var(--ink); background: var(--shot-in); border: 1px solid var(--line); }
      .sales-visual .sales-shot-bubble::before { content: ""; position: absolute; top: 11px; border: 6px solid transparent; }
      .sales-visual .sales-shot-row[data-side=in] .sales-shot-bubble::before { left: -12px; border-right-color: var(--shot-in); }
      .sales-visual .sales-shot-row[data-side=out] .sales-shot-bubble { background: var(--shot-out); border-color: var(--blue-stroke); }
      .sales-visual .sales-shot-row[data-side=out] .sales-shot-bubble::before { right: -12px; border-left-color: var(--shot-out); }
      .sales-visual .sales-shot-row[data-side=unknown] .sales-shot-bubble { border: 1.5px dashed var(--orange); }
      .sales-visual .sales-shot-bubble:focus { box-shadow: 0 0 0 2px var(--blue-stroke); }
      .sales-visual .sales-shot-pick { display: flex; gap: 8px; margin-top: 6px; }
      .sales-visual .sales-shot-pick button { border-radius: 14px; color: var(--muted); font-weight: 400; }
      .sales-visual .sales-shot-pick button[data-side=out] { color: var(--blue); border-color: var(--blue-stroke); }
      .sales-visual .sales-shot-tools { display: flex; gap: 4px; margin-top: 5px; }
      .sales-visual .sales-shot-tools button { min-height: 24px; padding: 0 8px; font-size: 11.5px; font-weight: 400; color: var(--muted); border-color: var(--line); }
      .sales-visual .sales-shot-tools button[data-danger=true] { color: var(--red); }
      .sales-visual .sales-shot-time-input { margin-top: 5px; font-size: 12px; padding: 3px 6px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--bg); }
    `;

    const visualImageAccept = '.jpg,.jpeg,.png,.webp';
    const visualAudioAccept = pcAudioTypes.map(type => '.' + type).join(',')+',.md';
    const visualTime = stamp => Number.isFinite(Date.parse(stamp)) ? crmClock.format(new Date(stamp)) : '时间待核';
    function visualDuration(seconds) {
      if (!Number.isFinite(seconds) || seconds < 0) return '';
      const total = Math.round(seconds);
      return [Math.floor(total / 60), total % 60].map(n => String(n).padStart(2, '0')).join(':');
    }

    // The tick marks are a playback ruler. The evidence endpoint supplies no waveform or transcript.
    function visualPlayback(event) {
      const audio = event.currentTarget;
      const track = audio.closest('details')?.querySelector('.v-audio-track');
      if (!track || !Number.isFinite(audio.duration) || !audio.duration || !Number.isFinite(audio.currentTime)) return;
      const percent = Math.min(100, Math.max(0, Math.round(audio.currentTime / audio.duration * 100)));
      track.style.setProperty('--played', percent + '%');
      track.setAttribute('aria-valuenow', String(percent));
      track.title = '播放进度 ' + visualDuration(audio.currentTime) + ' / ' + visualDuration(audio.duration);
    }

    function visualChronology(state, events, filesOnly) {
      const rows = [];
      const seenImages = new Set();
      for (const message of state.messages) {
        if (filesOnly) {
          if (!message.imageUrl && !['file', 'image'].includes(message.msgType)) continue;
          if (message.imageUrl && seenImages.has(message.imageUrl)) continue;
          if (message.imageUrl) seenImages.add(message.imageUrl);
        }
        rows.push({ key: 'message:' + message.id, at: message.occurredAt, message });
      }
      for (const rec of state.recordings || []) {
        rows.push({ key: 'recording:' + rec.recordingId, at: rec.occurredAt, rec });
      }
      if (!filesOnly) for (const [index, event] of (events || []).entries()) {
        if (event.type !== 'follow' || !['note', 'paste'].includes(event.source) || event.revokedAt) continue;
        rows.push({ key: 'note:' + (event.id || event.at + ':' + index), at: event.at, note: event });
      }
      const time = row => Number.isFinite(Date.parse(row.at)) ? Date.parse(row.at) : -Infinity;
      rows.sort((a, b) => time(a) - time(b));
      return filesOnly ? rows : positionRows(rows,state.positions);
    }

    function visualSource(rows, jump) {
      const id = jump?.sourceId ?? jump?.id;
      if (!id && jump?.origin !== 'note') return null;
      if (jump?.origin === 'note') {
        const matchedNote = profileFindNoteEvent(rows.filter(item => item.note).map(item => item.note), {
          eventId: id, at: jump.at, excerpt: jump.quote,
        });
        const noteRow = matchedNote && rows.find(item => item.note === matchedNote);
        if (noteRow) return { key: noteRow.key };
        return { hint: '未找到对应速记原文，可能已撤回或超出最近记录范围。' };
      }
      const rec = /^recording:(.+):\d+$/.exec(id);
      if (rec || jump.sourceType === 'phone_asr' || jump.sourceType === 'material') {
        const row = rows.find(item => item.rec?.recordingId === (rec?.[1] || id));
        if (jump.sourceType === 'material' && row) return { key:row.key, hint:'已定位待核材料，请查看转写并核对发言人。' };
        if (row) return { key: row.key, hint: '已定位原录音，请播放核对。' };
        if (rec) return { hint: '对应录音已不可用，请核对最新材料。' };
      }
      const position = rows.find(item=>item.slot?.side==='at' && item.slot.anchor===id);
      if(position)return {key:position.key};
      const row = rows.find(item => item.message && (jump.fromFacts ? profileMessageMatches(item.message, id) : String(item.message.id) === String(id)));
      if (!row) {
        if (jump?.origin === 'unknown') {
          const matchedNote = profileFindNoteEvent(rows.filter(item => item.note).map(item => item.note), {
            eventId: id, at: jump.at, excerpt: jump.quote,
          });
          const noteRow = matchedNote && rows.find(item => item.note === matchedNote);
          if (noteRow) return { key: noteRow.key };
        }
        return { missing: true };
      }
      if (!jump?.fromFacts) {
        const version = jump.sourceVersion ?? jump.version;
        if ((version != null && row.message.version !== version) ||
            (jump.sourceType && jump.sourceType !== row.message.source)) {
          return { hint: '来源版本已变化，请核对最新记录。' };
        }
      }
      return { key: row.key };
    }

    function visualBubble(text, quote, incoming) {
      const start = quote ? text.indexOf(quote) : -1;
      if (start >= 0) return h(Fragment, null, text.slice(0, start), h('mark', null, quote), text.slice(start + quote.length));
      if (!incoming) return text;
      // Emphasise literal document names and times only. Never manufacture an appointment from them.
      const fragments = text.split(/((?:[一二三四五六七八九十\d]+个?校区的?)?(?:试点)?(?:排期表|报价单|报价表|课程安排|师资介绍|课程介绍|课表)|(?:今天|明天|后天)?(?:下午|上午|晚上|早上)?[一二三四五六七八九十两\d]{1,3}点(?:半|[一二三四五六七八九十\d]{1,3}分)?|(?:[01]?\d|2[0-3])[:：][0-5]\d(?:\s*(?:至|到|[-~—])\s*(?:[01]?\d|2[0-3])[:：][0-5]\d)?)/u);
      return fragments.map((part, i) => i % 2 ? h('mark', { key: i }, part) : part);
    }

    function VisualEvidence({ card, id, signal, onCallSaved, canPosition, clearDrag, filesOnly, flow, jump, state, loading, error, load, audioUrls, playRecording,
      preview, openImage, closePreview, onTranscript }) {
      const rows = visualChronology(state, state.denied ? [] : card.events, filesOnly);
      const writable = canPosition && !filesOnly && !state.denied;
      const edit = (slot,anchor,side,files) => openCallEditor({request:v2Request,id,signal,slot,anchor,side,files,
        context:slot ? callRowContext(state.messages,slot) : anchor.content.slice(0,100),onDone:onCallSaved});
      const place = (slot,anchor,side) => ({
        onClick:()=>edit(slot,anchor,side),
        onDragOver:e=>{e.preventDefault();e.stopPropagation();clearDrag();e.currentTarget.dataset.drag='true';},
        onDragLeave:e=>{delete e.currentTarget.dataset.drag;},
        onDrop:e=>{e.preventDefault();e.stopPropagation();clearDrag();delete e.currentTarget.dataset.drag;
          edit(slot,anchor,side,[...e.dataTransfer.files]);}
      });
      const target = visualSource(rows, filesOnly ? null : jump);
      const anchor = useRef(null);
      const previous = useRef(null);
      const focused = useRef(null);
      const firstLoad = useRef(true);
      const lastFeed = useRef(filesOnly);
      const tail = useRef(null);
      const search = useRef({ jump, pages: 0 });
      // The plan shortcuts and attachment tray can resize the viewport after
      // the first paint. Follow the tail only if the reader was already there.
      useEffect(() => {
        const root = flow.current;
        if (!root || filesOnly || typeof ResizeObserver === 'undefined') return;
        let lastHeight = root.clientHeight;
        const observer = new ResizeObserver(() => {
          const tailGap = root.scrollHeight - root.scrollTop - lastHeight;
          if (Math.abs(tailGap) < 3 && !previous.current) root.scrollTop = root.scrollHeight;
          lastHeight = root.clientHeight;
        });
        observer.observe(root);
        return () => observer.disconnect();
      }, [filesOnly]);
      useEffect(() => {
        if (!state.loaded || loading || error) return;
        const root = flow.current;
        if (!root) return;
        if (search.current.jump !== jump) search.current = { jump, pages: 0 };
        // Bound automatic lookups. Older pages remain accessible via the explicit history control.
        const maxLookupPages = jump?.fromFacts ? 20 : 3;
        if (target?.missing && state.nextCursor && search.current.pages < maxLookupPages) {
          search.current.pages++;
          void load();
          return;
        }
        if (target && (focused.current?.jump !== jump || focused.current?.key !== target.key) && anchor.current) {
          anchor.current.scrollIntoView({ block: 'center', behavior: 'auto' });
          focused.current = { jump, key: target.key };
        } else if (previous.current) {
          const old = previous.current;
          root.scrollTop = old.top + root.scrollHeight - old.height;
        } else if (firstLoad.current || lastFeed.current !== filesOnly ||
            (rows.at(-1)?.note && rows.at(-1).key !== tail.current)) {
          root.scrollTop = filesOnly ? 0 : root.scrollHeight;
        }
        lastFeed.current = filesOnly;
        tail.current = rows.at(-1)?.key;
        firstLoad.current = false;
        previous.current = null;
      }, [state, card.events, loading, error, jump, filesOnly]);
      const loadEarlier = () => {
        const root = flow.current;
        previous.current = root && { top: root.scrollTop, height: root.scrollHeight };
        void load();
      };
      const content = [];
      const pending = state.positions?.filter(p=>['pending','later','failed'].includes(p.status)) || [];
      if(writable && pending.length) content.push(h('button',{type:'button',key:'pending-calls',className:'txt',
        onClick:()=>callPendingList({request:v2Request,signal,customerId:id,onSelect:slot=>void openPendingCall(slot,v2Request,signal,onCallSaved)})},
        '通话 '+state.positions.length+' 次 · 待处理 '+pending.length+' 次'));
      if (!filesOnly && (state.coverage === 'partial' || state.messages.some(msg => msg.source === 'legacy_collector'))) {
        content.push(h('div', { key: 'coverage', className: 'v-note' }, '仅显示已入档的沟通，记录可能不完整。'));
      }
      if (state.nextCursor) content.push(h('button', { key: 'earlier', type: 'button', className: 'txt',
        disabled: loading, onClick: loadEarlier }, loading ? '正在读取…' : '更早的记录'));
      if (target && !target.key && state.loaded && !loading && !error) {
        content.push(h('div', { key: 'missing', ref: anchor, role: 'status', className: 'internal' },
          target.hint || (state.nextCursor ? '当前记录中未找到原话，可继续查看更早的记录。' : '未找到对应原话，材料可能已更新或撤回。')));
      }
      let day = '', startOfDay = 0;
      for (const [rowIndex,row] of rows.entries()) {
        const at = Date.parse(row.at);
        const stamp = Number.isFinite(at) ? crmToday(at) : null;
        if (day !== stamp) {
          day = stamp;
          startOfDay = content.length;
          const date = day && day.split('-').map(Number);
          const today = crmToday();
          const prefix = day === today ? '今天 · ' : date && !today.startsWith(date[0] + '-') ? date[0] + ' 年 ' : '';
          content.push(h('div', { key: 'day:' + row.key, className: 'dater', 'data-today': day === today || undefined },
            date ? prefix + date[1] + ' 月 ' + date[2] + ' 日' : '日期待核对'));
        }
        const { rec, message, note } = row;
        const match = row.key === target?.key;
        const props = { key: row.key, ref: match ? anchor : undefined, 'data-source-id': rec?.recordingId || message?.id };
        const time = visualTime(rec?.occurredAt || row.at);
        if (row.slot) {
          const slot=row.slot;
          if(writable && slot.side==='at' && row.original===state.messages[0]) content.push(h('button',{
            type:'button',key:'before:'+row.key,className:'call-gap',...place(null,row.original,'before')},'＋ 在此之前插入通话'));
          content.push(h('div',{...props,className:'internal call-position','data-source-id':slot.side==='at'?slot.anchor:slot.id},
            h('div',{className:'call-line'},visIcon('phone-incoming'),
              h('strong',null,slot.channel),slot.seconds ? callDuration(slot.seconds)+' · ' : '',callLabel(slot),
              slot.side==='at' && row.original.imageUrl && h('button',{type:'button',className:'txt',onClick:()=>openImage(row.original.imageUrl)},'原图'),
              writable && h('button',{type:'button',className:'call-drop',...place(slot)},
                slot.recordingIds.length ? '管理录音' : '补录音 · 可拖入')),
            slot.note && h('small',null,'销售速记 · '+slot.note)));
          if(writable && slot.side==='at' && row.original===state.messages.at(-1)) content.push(h('button',{
            type:'button',key:'after:'+row.key,className:'call-gap',...place(null,row.original,'after')},'＋ 在此之后插入通话'));
        } else if (note) {
          content.push(h('div', { ...props, className: 'internal' + (match ? ' v-match' : ''), 'data-source-id': note.id || undefined },
            h('div', { className: 'row quiet' }, visIcon('lock'), '内部记录 · ' + time + (note.actor ? ' · ' + note.actor : '')),
            [note.text, ...(note.quickTags || [])].filter(Boolean).join(' · ')));
        } else if (rec?.kind==='markdown') {
          content.push(h('div',{...props,className:'internal call-position' + (match && jump?.sourceType === 'material' ? ' v-match' : '')},
            h('div',{className:'call-line'},visIcon('file'),h('b',null,rec.phoneTranscript?'MD · 通话转录（按通话去重）':'MD 转写文档 · 未计通话'),visualTime(rec.occurredAt),
              h('button',{type:'button',className:'txt',onClick:()=>onTranscript(rec)},'查看转写'))));
        } else if (rec) {
          const audio = audioUrls[rec.recordingId];
          content.push(h('details', { ...props, className: 'callout' + (match ? ' v-match' : ''), open: match || undefined,
            onToggle: e => { if (!e.currentTarget.open) e.currentTarget.querySelector('audio')?.pause(); } },
            h('summary', { onClick: e => {
              if (!e.currentTarget.parentElement.open && rec.mediaUrl && !audio?.url && !audio?.loading) void playRecording(rec);
            } }, visIcon('phone-incoming'), h('b', null, '通话录音'),
              h('span', { className: 'quiet' }, time),
              h('span', { className: 'sound grow v-audio-track', role: 'progressbar', title: '播放进度',
                'aria-label': '录音播放进度', 'aria-valuenow': 0 }),
              h('span', { className: 'v-audio-duration' }, visualDuration(rec.duration)),
              rec.state && onTranscript
                ? h('button', { type:'button', className:'txt push v-transcript-open', 'aria-label':'查看通话转写 · ' + time,
                    onClick: e => { e.preventDefault(); e.stopPropagation(); e.currentTarget.closest('details')?.querySelector('audio')?.pause(); onTranscript(rec); } },
                  (writable && rec.speakerReviewPending) ? '核对发言人' : !rec.asrConfigured && rec.state === 'queued' ? '转写未启用' : transcriptionLabel(rec.state))
                : h('span', { className: 'blue push' }, rec.mediaUrl ? '播放录音' : '暂不可用'), visIcon('chevron-down')),
            match && h('div', { className: 'minor' }, target.hint),
            h('div', { className: 'trans fine' },
              audio?.url ? h('audio', { controls: true, src: audio.url, onError:audio.onError, 'aria-label': '通话录音 ' + time, onTimeUpdate: visualPlayback,
                onLoadedMetadata: e => {
                  const player = e.currentTarget;
                  if (player.closest('details')?.open) void player.play().catch(() => {});
                } }) :
                h(Fragment, null, audio?.error && h('div', { role: 'alert' }, audio.error),
                  rec.mediaUrl ? h('button', { type: 'button', disabled: !!audio?.loading, onClick: () => void playRecording(rec) },
                    audio?.loading ? '正在加载…' : audio?.error ? '重试播放' : '播放录音') : '录音暂不可用'))));
        } else {
          const mine = message.direction === 'outgoing';
          const who = mine ? (card.readOnly ? card.ownerName || '我方' : '我') :
            message.direction === 'incoming' ? visName(card).name : '说话人待核对';
          const source = evidenceSources[message.source] || '其他来源';
          const image = message.imageUrl && h('button', { type: 'button', className: 'txt', title: '查看原图',
            'aria-label': '查看原图 · ' + time, onClick: () => void openImage(message.imageUrl) }, visIcon('photo'), filesOnly ? '查看原图' : source);
          if(writable && (message===state.messages[0] || rows[rowIndex-1]?.slot || rows[rowIndex-1]?.positioned)) content.push(h('button',{type:'button',key:'before:'+row.key,
            className:'call-gap',...place(null,message,'before')},'＋ 在此之前插入通话'));
          content.push(filesOnly
            ? h('div', { ...props, className: 'card line v-archive-file' },
              h('span', { className: 'grow' }, source + ' · ' + time), image || '没有可查看的原件')
            : h('div', { ...props, className: 'entry' + (mine ? ' mine' : '') + (match ? ' v-match' : ''), 'data-stamp': time },
              h('span', { className: 'avatar', 'aria-hidden': true }, [...who][0]),
              h('div', { className: 'words' },
                h('div', { className: 'who' }, h('span', { className: 'cut' }, who),
                  h('span', null, time + (message.timeEstimated ? '（估算）' : '')), image ||
                    (message.source === 'screenshot_vlm' ? h('span', { className: 'txt v-origin', title: '来源为截图识别，当前没有可供预览的原图' },
                      visIcon('photo'), source) : h('span', null, source))),
                h('div', { className: 'bubble' }, visualBubble(evidenceText(message), match && jump?.quote, message.direction === 'incoming')))));
          if(writable) content.push(h('button',{type:'button',key:'after:'+row.key,className:'call-gap',
            ...place(null,message,'after')},'＋ 插入通话或拖入录音'));
        }
      }
      // Keep a full conversation from the latest day together. A short
      // exchange still shares the viewport with yesterday's context.
      if (!filesOnly && startOfDay > 0 && content.slice(startOfDay).filter(item=>item?.props?.className!=='call-gap').length >= 5) {
        const latest = content.splice(startOfDay);
        content.push(h('div', { key: 'latest:' + day, className: 'v-latest-day' }, ...latest));
      }
      if (state.loaded && !error && !rows.length) content.push(h('div', { key: 'empty', className: 'empty' },
        filesOnly ? '当前已加载的记录中暂无附件。' : '还没有聊天记录。'));
      if (!state.loaded && !error) content.push(h(ReadStatus,{key:'loading',text:'正在读取聊天记录…'}));
      if (error) content.push(h('div', { key: 'error', className: 'v-note', role: 'alert' }, error, ' ',
        h('button', { type: 'button', onClick: () => void load() }, '重试')));
      if (preview) content.push(h(Modal, { key: 'photo', title: '截图原图', onClose: closePreview },
        h('div', { className: 'v-file-media' }, h('div', { className: 'line' }, h('strong', null, '截图原图'), h(CloseButton, { onClose: closePreview })),
          preview.loading && '正在加载加密原图…', preview.error && h('p', { role: 'alert' }, preview.error),
          preview.url && h('img', { src: preview.url, alt: '聊天截图原图' }))));
      return h(Fragment, null, ...content);
    }

    function visualFiles(existing, incoming, canUseImages) {
      const files = existing.slice();
      const warnings = [];
      for (const file of incoming) {
        const name = file.name || '剪贴板图片';
        const image = shotTypes.has(file.type) || (!file.type && /\.(jpe?g|png|webp)$/i.test(name));
        const key = JSON.stringify([name, file.size, file.lastModified]);
        if (files.some(item => item.key === key)) { warnings.push(name + ' 已在草稿中'); continue; }
        if (files.length >= 16) { warnings.push('每次最多暂存 16 件，请分批处理'); break; }
        if (!file.size) { warnings.push(name + ' 为空'); continue; }
        if (image) {
          if (!canUseImages) { warnings.push('当前客户不支持截图入档'); continue; }
          const error = pcShotError([...files.filter(item => item.image).map(item => item.file), file], true);
          if (error) { warnings.push(name + ' · ' + error); continue; }
        } else {
          try { pcAudioExtension(file); }
          catch (error) { warnings.push(name + ' · ' + error.message); continue; }
        }
        files.push({ key, name, image, file, status: 'draft' });
      }
      return { files, warning: [...new Set(warnings)].join('；') };
    }

    function visualDraft(id, store) {
      const saved = store?.current?.get(id);
      const files = (saved?.files || []).map(row => ['queued', 'uploading'].includes(row.status)
        ? { ...row, status: 'failed', text: '上次上传结果未知，请核对后再重试' } : row);
      return { id, text: saved?.text || '', files };
    }

    function useLocalMedia(file) {
      const [preview, setPreview] = useState(null);
      useEffect(() => {
        if (!file) return;
        const src = URL.createObjectURL(file);
        setPreview({ file, src });
        return () => URL.revokeObjectURL(src);
      }, [file]);
      return preview && preview.file === file ? preview.src : null;
    }
    // 核对截图的原图面板：长截图默认按面板宽度铺满、上下滚动；点图片在「适合宽度」和「原始大小」之间切换。
    function VisualShotOriginals({ customerId, files, duplicate, index, onPick, onClose }) {
      const [actual, setActual] = useState(false);
      const [remote, setRemote] = useState(null);
      const source = files[index];
      useEffect(() => {
        setActual(false);
        if (typeof source !== 'string') return;
        const controller = new AbortController();
        const { signal } = controller;
        setRemote(null);
        readSessionMedia(source, { customerId, request:v2Request, signal, load: path=>v2FetchBlob(path,{signal}) })
          .then(file => { if (!signal.aborted) setRemote({source,file}); })
          .catch(error => { if (!signal.aborted) setRemote({source,error:error.message || '原图暂不可用'}); });
        return () => controller.abort();
      }, [customerId,source,index]);
      const current = source === remote?.source ? remote : null;
      const url = useLocalMedia(typeof source === 'string' ? current?.file : source);
      return h('aside', { className: 'v-shot-originals', 'aria-label': '截图原图' },
        h('div', { className: 'v-shot-originals-head' },
          h('div', { className: 'v-shot-originals-tabs' }, ...files.map((file, i) => h('button', { type: 'button', key: i,
            'aria-pressed': i === index, title: file?.name, disabled: !file, onClick: () => onPick(i) },
            (files.length > 1 ? '原图 ' + (i + 1) : '原图') + (duplicate?.includes(i) ? ' · 重复' : '')))),
          h('button', { type: 'button', onClick: () => setActual(!actual) }, actual ? '适合宽度' : '原始大小'),
          h('button', { type: 'button', onClick: onClose }, '收起')),
        // 换图时重新挂载，滚动回到顶部。
        h('div', { key: index, className: 'v-shot-originals-body', 'data-actual': actual || undefined },
          !url && h('span',{role:current?.error?'alert':'status'}, current?.error || '正在读取原图…'),
          url && h('img', { className: 'v-review-image', alt: '待核对原图 ' + (index + 1), src: url,
            title: actual ? '点击适合宽度' : '点击查看原始大小', onClick: () => setActual(!actual) })));
    }
    function VisualFilePreview({ entry, name, close, setTime }) {
      const url = useLocalMedia(entry.file);
      return h(Modal, { title: '本地预览', onClose: close },
        h('div', { className: 'v-file-media' }, h('div', { className: 'line' },
          h('strong', null, '本地预览 · ' + name), h(CloseButton, { onClose: close })),
        h('span', null, entry.name),
        url && (entry.image ? h('img', { src: url, alt: '暂存截图' }) : h('audio', { src: url, controls: true })),
        !entry.image && h(Fragment, null,
          h('span', { className: 'minor' }, '本地播放取决于浏览器对录音格式的支持。'),
          h('label', { className: 'row wrap' }, '实际通话时间',
            h('input', { type: 'datetime-local', value: entry.occurredAt ? shotLocalTime(entry.occurredAt) : '',
              disabled: !setTime, max: shotLocalTime(new Date()), onChange: e => setTime(e.target.value) })),
          h('small', null, '使用本机时区。未填时按上传时间入档。'))));
    }
    function VisualAttachment({ item, open, remove, retry, disabled }) {
      const thumb = useLocalMedia(item.image ? item.file : null);
      const failed = ['failed', 'invalid'].includes(item.status);
      return h('div', { className: 'file', 'data-failed': failed, title: [item.name, item.text].filter(Boolean).join(' · ') },
        item.image ? thumb && h('img', { src: thumb, alt: '' }) : visIcon('file-music'),
        h('button', { type: 'button', className: 'txt cut', onClick: open }, item.name),
        failed ? h('button', { type: 'button', className: 'txt', onClick: retry, disabled }, '重试') :
          item.text && h('small', null, item.text),
        h('button', { type: 'button', className: 'ico', 'aria-label': '移除附件 ' + item.name,
          disabled, onClick: remove }, visIcon('x')));
    }

    const mdBatchBusy = '当前有 MD 文档正在顺序核对，请先完成或结束本批';
    async function reviewMdBatch({ id, files, controller, onSaved, setReport }) {
      const { signal } = controller;
      const total = files.length;
      const missing = [];
      let saved = 0;
      let lastFailure = '';
      const request = async (path, options) => {
        try { return await v2Request(path, options); }
        catch (error) {
          if (!signal.aborted && (error.status === 401 || error.status === 403 || v2Revocation(error.code))) {
            setReport('当前无法核实写入权限，已停止本批 MD 核对。');
            controller.abort();
          }
          throw error;
        }
      };
      for (const [i, file] of files.entries()) {
        if (signal.aborted) return;
        // 推进点只有弹窗移除后的回调，预览、冲突重载和入档各自使用这一份的原协议。
        const result = await new Promise(resolve => openSpeakerReview({
          id, file, request, signal, batch: { index: i + 1, total }, onFinish: resolve,
        }));
        if (signal.aborted || result.status === 'aborted') return;
        if (result.status === 'saved') {
          saved++;
          onSaved('audio');
          continue;
        }
        missing.push(file.name);
        const next = files[i + 1];
        const problem = result.reason ? '（' + result.reason + '）' : '';
        if (!next) { lastFailure = result.reason || ''; break; }
        if (!await pageConfirm(file.name + ' 未入档' + problem + '，是否继续核对下一份（' +
            (i + 2) + '/' + total + '：' + next.name + '）？', {
          okLabel: '继续下一份', cancelLabel: '结束剩余队列', signal,
        })) break;
      }
      if (signal.aborted) return;
      const remaining = total - saved - missing.length;
      setReport('本批 ' + total + ' 份 MD ' + (remaining ? '提前结束' : '处理完成') +
        '：已入档 ' + saved + ' 份，未入档 ' + missing.length + ' 份' +
        (missing.length ? '（' + missing.join('、') + '）' : '') +
        (remaining ? '，已停止剩余 ' + remaining + ' 份' : '') +
        (lastFailure ? '。最后一份未入档原因：' + lastFailure : ''));
    }

    function VisualConversation({ id, card, editable, actions, feed, setFeed, heading, children, evidenceRevision,
      draftStore, shotDrafts, quickShotPicker, onSaved, onSubmitNote, onDraftChange, onDraftPlan, onTranscript, jump, quickActions, legacyActions, hasNoteTags = false }) {
      const workbench = workbenchCustomerId(id);
      // 旧企微详情可能没有 actions。手动客资始终需要服务端明确放行。
      const allowed = key => actions?.[key] === true || (!actions && wecomCustomerId(id));
      const canShot = workbench && allowed('uploadScreenshot') && allowed('confirmScreenshot');
      const canRecord = workbench && allowed('uploadRecording');
      const materialReviewUi = useV2UiFlag('materialReviewUi');
      const mdBatch = useV2UiFlag('mdBatch');
      const mdQueue = useRef(null);
      const batchWithNote = useRef(false);
      const name = visName(card).name;
      const flow = useRef(null);
      const allPicker = useRef(null);
      const localPicker = useRef(null);
      const imagePicker = quickShotPicker || localPicker;
      const audioPicker = useRef(null);
      const images = useRef(null);
      const audio = useRef(null);
      const scope = useRef(null);
      const submitting = useRef(false);
      const batch = useRef([]);
      const [dragging, setDragging] = useState(false);
      const [saving, setSaving] = useState(false);
      const [review, setReview] = useState(!!shotDrafts?.current?.has(id));
      const [report, setReport] = useState('');
      const [local, setLocal] = useState(null);
      const [draft, setDraft] = useState(visualDraft(id, editable && draftStore));
      const current = useRef(draft);
      const hasData = editable && (review || hasNoteTags || !!draft.text || draft.files.length > 0);
      const sending = files => files.some(row => ['queued', 'uploading'].includes(row.status));
      const busy = saving || sending(draft.files);
      const inDialog = event => event.target?.closest?.('dialog') || document.querySelector('dialog[open]');

      function patch(next) {
        if (scope.current?.aborted || !editable || current.current?.id !== id) return;
        const value = { ...current.current, ...next };
        current.current = value;
        if (value.text || value.files.length) draftStore?.current?.set(id, value);
        else draftStore?.current?.delete(id);
        setDraft(value);
      }
      async function startMdBatch(files) {
        const parent = scope.current;
        const controller = new AbortController();
        mdQueue.current = controller;
        const stop = () => controller.abort();
        const checkSession = () => {
          if (v2Token?.mdBatch === true) return;
          setReport('会话或开关已变化，已停止本批 MD 核对。');
          stop();
        };
        // 原生弹窗挂在对话区外面。阻止拖入的文件让浏览器跳走，也在当前弹窗内提示。
        const blockFiles = event => {
          const data = event.dataTransfer || event.clipboardData;
          if (!data?.files?.length && !data?.types?.includes('Files')) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.type === 'dragover') return;
          setReport(mdBatchBusy);
          const dialog = event.target?.closest?.('dialog[open]');
          if (!dialog || dialog.querySelector('.md-batch-warning')) return;
          const warning = document.createElement('small');
          warning.className = 'md-batch-warning';
          warning.setAttribute('role', 'alert');
          warning.textContent = mdBatchBusy;
          (dialog.querySelector('.sp-status') || dialog).append(warning);
        };
        for (const type of ['dragover', 'drop', 'paste']) {
          window.addEventListener(type, blockFiles, { capture:true, signal:controller.signal });
        }
        parent.addEventListener('abort', stop, { once: true });
        controller.signal.addEventListener('abort', () => {
          parent.removeEventListener('abort', stop);
          v2SessionListeners.delete(checkSession);
          if (mdQueue.current === controller) mdQueue.current = null;
        }, { once: true });
        v2SessionListeners.add(checkSession);
        setReport('');
        try {
          await reviewMdBatch({ id, files, controller, onSaved, setReport });
        } catch (error) {
          if (!controller.signal.aborted) setReport('本批 MD 已停止，请核对入档记录。' + error.message);
        } finally { stop(); }
      }
      function add(files) {
        if (!editable || !scope.current || scope.current.aborted || current.current?.id !== id || !files.length) return;
        if (mdQueue.current) return setReport(mdBatchBusy);
        if (submitting.current || sending(current.current.files)) return setReport('本批正在保存，请完成后再添加附件。');
        if (!canRecord && Array.from(files).some(file => !/^image\//.test(file.type))) return setReport('当前不可上传录音。');
        const docs=Array.from(files).filter(file=>/\.md$/i.test(file.name));
        if(docs.length) {
          if (files.length !== 1) {
            if (!mdBatch || v2Token?.mdBatch !== true) return setReport('请逐份核对 MD 文档，音频和图片请分开添加。');
            if (docs.length !== files.length) return setReport('请将 MD 文档与图片、录音分开添加');
            if (docs.length > 10) return setReport('单次最多顺序核对 10 份 MD 文档，请分批添加');
            return void startMdBatch(docs);
          }
          return openSpeakerReview({id,request:v2Request,signal:scope.current,file:docs[0],onSaved:()=>onSaved('audio')});
        }
        const next = visualFiles(current.current.files, files, canShot);
        patch({ files: next.files });
        setReport(next.warning);
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller.signal;
        if (!editable) {
          draftStore?.current?.delete(id);
          shotDrafts?.current?.delete(id);
        }
        const restored = visualDraft(id, draftStore);
        current.current = restored;
        setDraft(restored);
        setReport(''); setSaving(false); setLocal(null); setDragging(false);
        setReview(!!shotDrafts?.current?.has(id));
        submitting.current = false;
        return () => controller.abort();
      }, [id, editable, canShot, canRecord, draftStore, shotDrafts]);
      useEffect(() => {
        if (!editable) return;
        const paste = event => {
          if (event.defaultPrevented || inDialog(event) ||
              event.target?.closest?.('input,select,textarea:not([data-v-memo]),[contenteditable=true]')) return;
          const files = Array.from(event.clipboardData?.files || []);
          if (!files.length) for (const item of Array.from(event.clipboardData?.items || [])) {
            const file = item.kind === 'file' && item.getAsFile();
            if (file) files.push(file);
          }
          if (!files.length) return;
          event.preventDefault();
          add(files);
        };
        window.addEventListener('paste', paste);
        return () => window.removeEventListener('paste', paste);
      }, [id, editable, canShot, canRecord, draftStore, mdBatch]);
      useEffect(() => { onDraftChange?.(id, hasData); }, [id, hasData]);
      useEffect(() => {
        if (feed !== 'chat' && flow.current) flow.current.scrollTop = 0;
      }, [feed]);

      // Each file retains its identity and occurrence time on retry. Only acknowledged rows leave the tray.
      function queueChanged(updates) {
        const updatesById = new Map(updates.map(item => [item.key, item]));
        patch({ files: current.current.files.flatMap(row => {
          const change = updatesById.get(row.key);
          return change?.status === 'saved' ? [] : [change ? { ...row, ...change } : row];
        }) });
      }
      async function save(retryKey) {
        const signal = scope.current;
        if (!editable || !signal || signal.aborted || submitting.current || sending(current.current.files)) return;
        const snapshot = current.current;
        const text = snapshot.text.trim();
        const entries = snapshot.files.filter(item => !retryKey || item.key === retryKey);
        const photos = entries.filter(item => item.image);
        const clips = entries.filter(item => !item.image);
        if (photos.length && !canShot || clips.length && !canRecord) return setReport('附件权限已变化，请移除附件后再保存。');
        if (photos.length && (review || shotDrafts?.current?.has(id))) return setReport('请先核对上一批截图，或将这批截图移出草稿。');
        if (photos.length && !images.current || clips.length && !audio.current) return setReport('上传组件正在准备，请稍后重试。');
        submitting.current = true;
        batchWithNote.current = !retryKey && Boolean(text || hasNoteTags);
        setSaving(true);
        setReport('');
        try {
          // Save the note before the uploads change the CRM version. Attachment-only saves do not create empty notes.
          if (!retryKey && (text || hasNoteTags)) {
            const response = await onSubmitNote(text);
            if (signal.aborted || response === false) return;
            patch({ text: '' });
          }
          if (signal.aborted) return;
          setFeed('chat');
          const ready = entries.map(item => ({ ...item, status: 'queued', text: '等待上传',
            occurredAt: item.occurredAt || null }));
          batch.current = ready.map(item=>item.key);
          const byKey = new Map(ready.map(item => [item.key, item]));
          patch({ files: current.current.files.map(row => byKey.get(row.key) || row) });
          if (clips.length) audio.current(ready.filter(item => !item.image));
          if (photos.length) {
            queueChanged(photos.map(item => ({ key: item.key, status: 'uploading', text: '识别中' })));
            const result = await images.current(photos.map(item => item.file));
            if (!signal.aborted) queueChanged(photos.map(item => ({ key: item.key, status: result ? 'saved' : 'failed',
              text: result ? '等待核对' : '识别失败，可重试' })));
          }
        } catch (error) {
          if (!signal.aborted) setReport(error.message || '保存失败，请核对后重试。');
        } finally {
          if (!signal.aborted) { submitting.current = false; setSaving(false); }
        }
      }
      const onPick = event => {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        add(files);
      };
      const choose = (ref, iconName, title) => h('button', { type: 'button', className: 'ico', 'aria-label': title, title,
        disabled: busy, onClick: () => ref.current?.click() }, visIcon(iconName));
      const submitDisabled = busy || !(draft.text.trim() || hasNoteTags || draft.files.length);
      // 速记先保存并清空，混合批次在附件上传期间仍显示“保存中”。
      const withNote = busy ? batchWithNote.current : draft.text.trim() || hasNoteTags;
      const submitLabel = !materialReviewUi || !draft.files.length ? (busy ? '保存中…' : '记录跟进')
        : withNote ? (busy ? '保存中…' : '上传并记录') : (busy ? '上传中…' : '上传存档');
      const placeholder = materialReviewUi && canShot && canRecord
        ? '粘贴聊天截图、拖入录音或 MD 转写，也可顺手记一条内部速记…'
        : canShot && canRecord ? '记下跟进内容，或粘贴截图、拖入录音…'
        : canShot ? '记下跟进内容，或粘贴截图…' : canRecord ? '记下跟进内容，或拖入录音…' : '记下跟进内容…';
      const filesOnly = feed === 'files';
      const readOnly = !editable || draft.id !== id;
      const failed = draft.files.find(row => row.status === 'failed' || row.status === 'invalid');
      const batchKeys = batch.current ?? [];
      const inFlight = draft.files.filter(row => ['queued','uploading'].includes(row.status) && batchKeys.includes(row.key));
      const finished = batchKeys.length - inFlight.length;
      return h('main', { className: 'chat col',
        onDragOver: event => {
          if (!event.dataTransfer?.types?.includes('Files')) return;
          event.preventDefault();
          if (!readOnly && !inDialog(event)) setDragging(!event.target.closest?.('.v-flow') ||
            !Array.from(event.dataTransfer?.items || []).some(item=>item.type.startsWith('audio/')));
        },
        onDragLeave: event => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false); },
        onDrop: event => {
          setDragging(false);
          if (!event.dataTransfer?.files?.length) return;
          event.preventDefault();
          if (!readOnly && (mdQueue.current || !inDialog(event))) add(Array.from(event.dataTransfer.files));
        } },
        heading,
        h('div', { className: 'scroll v-flow', ref: flow, 'aria-label': filesOnly ? '附件' : feed === 'activity' ? '全部动态' : '聊天与录音' },
          children,
          filesOnly && !readOnly && draft.files.length > 0 && h(Fragment, null,
            h('div', { className: 'dater' }, '本地草稿 · ' + draft.files.length + ' 件'),
            ...draft.files.map(item => h('div', { key: item.key, className: 'card line v-archive-file' },
              h('span', { className: 'grow cut' }, item.name), h('small', null, item.text || '未上传'),
              h('button', { type: 'button', onClick: () => setLocal(item) }, '预览')))),
          ['chat', 'files'].includes(feed) && (workbench
            ? h(CrmEvidence, { key: id + ':' + evidenceRevision, id, defaultOpen: true, bare: true,
              visual: { card, id, canPosition:!readOnly && canRecord, clearDrag:()=>setDragging(false), onCallSaved:()=>onSaved('audio'), filesOnly, flow, jump, onTranscript } })
            : h('div', { className: 'v-note' }, '非企微客户暂不支持聊天原图证据流，可使用内部跟进记录。'))),
        readOnly ? h('div', { className: 'ropad row' }, visIcon('lock'),
          '只读视角 · ' + (card.ownerName ? '由' + card.ownerName + '负责，' : '') + '可查看资料和记录') :
          h('div', { className: 'inputArea' },
            quickActions,
            legacyActions,
            canShot && h(ScreenshotImport, { key: 'shots:' + id, lead: { id, name }, triggerUploadRef: images, shotDrafts,
              embedded: true, compact: true, onReviewChange: setReview, onSaved: receipt => onSaved('shot', receipt) }),
            canRecord && h(CrmAudioUploader, { key: 'clips:' + id, id, triggerAudioRef: audio, onQueue: queueChanged,
              onUploaded: receipt => onSaved('audio', receipt) }),
            inFlight.length > 0 && h(ReadCount,{title:'已处理附件',value:finished,total:batchKeys.length}),
            (report || failed) && h('div', { className: 'v-draft-report', role: 'alert' }, report || failed.name + ' · ' + failed.text),
            h('div', { className: 'box' },
              h('div', { className: 'attRow' }, ...draft.files.map(item => h(VisualAttachment, {
                key: item.key, item, disabled: busy, open: () => setLocal(item), retry: () => void save(item.key),
                remove: () => { patch({ files: current.current.files.filter(row => row.key !== item.key) }); setReport(''); },
              }))),
              h('textarea', { rows: 2, maxLength: 500, 'aria-label': '内部跟进记录', 'data-v-memo': true,
                disabled: saving, value: draft.text, placeholder,
                onChange: event => patch({ text: event.target.value }), onKeyDown: event => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' &&
                      !event.nativeEvent?.isComposing && !event.isComposing && event.keyCode !== 229) {
                    event.preventDefault();
                    if (!submitDisabled) void save();
                  }
                } }),
              h('div', { className: 'composeFoot' },
                h('input', { type: 'file', hidden: true, multiple: true, ref: allPicker,
                  accept: canShot ? visualImageAccept + ',' + visualAudioAccept : visualAudioAccept, onChange: onPick }),
                canShot && h('input', { type: 'file', hidden: true, multiple: true, ref: imagePicker, accept: visualImageAccept, onChange: onPick }),
                h('input', { type: 'file', hidden: true, multiple: true, ref: audioPicker, accept: visualAudioAccept, onChange: onPick }),
                canRecord && canShot && choose(allPicker, 'plus', '添加截图和录音'),
                canShot && choose(imagePicker, 'photo', '选择截图'),
                canRecord && choose(audioPicker, 'microphone', '选择通话录音或 MD 转写文档'),
                h('small', { className: 'row' }, visIcon('lock'), '只存内部',
                  h('span', { className: 'wide cut' }, ' · ' + name + ' · 不发客户')),
                draft.text.trim() && onDraftPlan
                  ? h('button', { type: 'button', className: 'txt push v-extract', disabled: busy,
                    title: '把这段文字提取成计划草稿，原文仍保留在输入框', onClick: () => onDraftPlan(draft.text.trim()) }, visIcon('sparkles'), '提取计划')
                  : h('span', { className: 'push quiet mono desk' }, 'Ctrl ↵'),
                h('button', { type: 'button', className: 'primary v-submit', disabled: submitDisabled,
                  onClick: () => void save() }, submitLabel))),
            local && h(VisualFilePreview, { entry: local, name, close: () => setLocal(null),
              setTime: busy || local.status !== 'draft' ? null : value => {
                const at = Date.parse(value);
                if (value && (!Number.isFinite(at) || at > Date.now())) return;
                const occurredAt = value ? new Date(at).toISOString() : null;
                const next = { ...local, occurredAt };
                setLocal(next);
                patch({ files: current.current.files.map(item => item.key === local.key ? next : item) });
              } })),
        dragging && h('div', { className: 'overlayDrop', 'aria-hidden': true }, h('b', null,
          '添加到 ' + name + (card.wecomAccountName ? ' · ' + card.wecomAccountName : '') + ' 的草稿')));
    }
