    // UI v4 · 2026-12-12 可视化工作台。仅作用于销售工作台，不向宿主、日报和其它插件注入通用规则。
    const visualWorkbenchStyles = `
      .sales-visual .v-directive-bar { display:flex; justify-content:space-between; align-items:center;
        background:var(--red-soft); color:var(--err); border:0; border-bottom:1px solid var(--red-stroke);
        border-left:3px solid var(--red); font:inherit; font-weight:600; padding:9px 18px; cursor:pointer; flex:none; }
      .sales-visual .v-directives { inset:0 0 0 auto; margin:0; box-sizing:border-box; width:min(470px,100%);
        max-width:100%; height:100%; max-height:100%; overflow:auto; overscroll-behavior:contain; padding:18px;
        border:0; border-left:1px solid var(--line); color:var(--ink); background:var(--card); }
      .v-directives::backdrop { background:var(--ui-scrim,rgba(15,23,42,.26)); }
      .v-directives header,.v-directive-actions { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
      .v-directives header { justify-content:space-between; font-size:15px; }
      .v-directive-actions { margin-block:10px; }
      .v-directive-actions [aria-pressed=true] { background:var(--red-soft); color:var(--err); }
      .v-directives article { border:1px solid var(--line); border-radius:12px; padding:14px; margin:12px 0; overflow-wrap:anywhere; }
      .v-directives article[data-focus=true] { border-color:var(--red); }
      .v-directives textarea { width:100%; box-sizing:border-box; padding:10px; border-radius:8px; resize:vertical;
        font:inherit; color:inherit; background:var(--surface); border:1px solid var(--line); }
      .v-directive-warning,.v-directives [role=alert] { display:block; color:var(--err); background:var(--red-soft); padding:6px; }
      .v-directive-text,.v-directive-receipt { margin-block:10px; white-space:pre-wrap; }
      .v-directive-receipt { background:var(--green-soft); color:var(--ok); padding:10px; border-radius:8px; }
      .sales-visual .v-list-tools .v-add-customer {
        flex:none; gap:3px; padding-inline:6px; color:var(--focus); border-color:var(--blue-stroke);
      }
      .sales-visual .v-add-customer ~ .plain { padding-inline:3px; gap:3px; flex:none; }
      .sales-visual .v-add-customer ~ select { min-width:0; }
      .sales-visual .v-list-tools:has(.v-add-customer):has(.v-shot-tray) { gap:2px; }
      .sales-visual .v-add-customer ~ .v-shot-tray span,
      .sales-visual .v-add-customer + .plain:has(~ .v-shot-tray) svg { display:none; }
      .sales-visual .v-add-customer ~ .ico { width:24px; }
      .sales-visual .person .v-person-body .v-manual-tag { font-size:10.5px; padding:0 3px; line-height:16px; color:var(--muted); }
      .sales-visual .person .v-entered:has(.v-manual-tag) .v-added { font-size:10.5px; }
      .sales-visual .chatTop .row.v-manual-meta { gap:5px; }
      .sales-visual .v-manual-meta .cut { max-width:24%; }
      .sales-visual .v-manual-meta .cut:first-child { flex:none; }
      .sales-visual .v-manual-notice {
        position:absolute; z-index:20; bottom:128px; left:50%; transform:translateX(-50%); pointer-events:none;
        padding:7px 14px; border-radius:9px; background:var(--bg); border:1px solid var(--line); box-shadow:var(--modal-shadow);
      }
      .sales-visual .sales-modal-box[data-variant="manual-customer"] {
        width:min(440px,calc(100vw - 32px)); background:var(--bg); overflow-wrap:anywhere;
      }
      .sales-visual .sales-modal-box[data-variant="manual-customer"] textarea { resize:vertical; }
      .sales-visual .v-more .v-delete-customer { color:var(--err); }
      .sales-visual .sales-button.v-delete-customer { color:var(--err); border-color:var(--red-stroke); }
      .sales-visual .sales-button.v-delete-customer:hover:not(:disabled) { background:var(--red-soft); }
      .sales-visual .v-upload-split { padding:6px 14px 0; color:var(--muted); font-size:12px; }
      .sales-visual .v-disposition { margin-top:8px; padding:8px 12px; border:1px solid var(--line);
        background:var(--bg); border-radius:8px; font-size:12px; flex-wrap:wrap; gap:8px; }
      .sales-visual .v-disposition fieldset { padding:0; margin:0; border:0; min-width:0; }
      .sales-visual .v-disposition label { display:inline-flex; gap:5px; align-items:center; margin:6px 14px 0 0; }
      .sales-visual .v-disposition input[type=radio] { width:14px; height:14px; margin:0; }
      .sales-visual .v-disposition textarea { width:100%; margin:8px 0; padding:6px; border:1px solid var(--line); resize:vertical; }
      .sales-visual .v-disposition-note { overflow-wrap:anywhere; white-space:pre-wrap; max-height:5em; overflow:auto; }
      .sales-visual .v-disposition [role=alert] { color:var(--warn); }
      .sales-visual .v-disposition button, .sales-visual .v-disposition-open { padding:3px 8px; font-size:12px; }
      .sales-visual .v-disposition button[type=submit] { background:var(--blue); color:var(--bg); border-radius:6px; }
      .sales-visual .v-disposition-open { margin-top:5px; }
      .sales-visual .leftTop .v-material-focus {
        display:flex; align-items:center; justify-content:center; gap:8px; width:100%;
        min-height:26px; margin:0 0 8px; padding:3px 8px; border-radius:14px;
        color:var(--blue); background:var(--surface-hover); font-size:12px; white-space:nowrap;
      }
      .sales-visual .v-overnight { margin:0 0 8px; border:1px solid var(--line); border-radius:10px; }
      .sales-visual .leftTop .v-overnight-toggle { width:100%; min-height:26px; font-size:12px; color:var(--blue); }
      .sales-visual .v-overnight-toggle::after { content:'＋'; margin-left:6px; }
      .sales-visual .v-overnight-toggle[aria-expanded=true]::after { content:'−'; }
      .sales-visual .v-overnight-list { max-height:min(34vh, 330px); overflow:auto; overscroll-behavior:contain;
        padding:0 10px; font-size:12px; line-height:1.55; overflow-wrap:anywhere; }
      .sales-visual .v-overnight-list p { margin:4px 0; }
      .sales-visual .v-overnight-list article { padding:6px 0; border-top:1px solid var(--line); }
      .sales-visual .v-overnight-list small { display:block; color:var(--muted); }
      .sales-visual .leftTop .v-overnight-customer { display:flex; gap:6px; width:100%; padding:4px 0; font-size:12px; }
      .sales-visual .v-overnight-customer strong { color:var(--blue); }
      .sales-visual .v-overnight-customer span { margin-left:auto; }
      .sales-visual .v-material-focus small { color:var(--muted); font-size:11px; }
      .sales-visual .v-material-items button { flex-wrap:wrap; }
      .sales-visual .v-material-items b { max-width:15em; }
      .sales-visual .v-material-items span { font-size:12px; color:var(--blue); }
      .sales-visual .private-review {
        box-sizing: border-box; flex: none; width: 100%; max-width: 100%; min-width: 0; margin: 0;
        display: block; color: var(--heading); font-size: 12.5px; line-height: 1.55; overflow-wrap: anywhere;
        padding: 12px 13px; border-radius: var(--ui-r-card, 12px);
        border: 1px solid var(--blue-stroke);
        background: var(--bg);
        background: linear-gradient(180deg, color-mix(in srgb, var(--blue-soft) 52%, var(--bg)) 0%, var(--bg) 52%);
      }
      .sales-visual .private-review > summary {
        cursor: pointer; list-style: none; padding: 0;
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        font-weight: 650; font-size: 13px; line-height: 1.4; color: var(--heading);
      }
      .sales-visual .private-review > summary::-webkit-details-marker { display: none; }
      .sales-visual .pr-title { display: inline-flex; align-items: center; gap: 6px; }
      .sales-visual .pr-title svg { color: var(--focus); flex: none; }
      .sales-visual .pr-lock {
        font-size: 10.5px; font-weight: 500; color: var(--muted);
        padding: 1px 6px; border-radius: 999px; background: var(--surface); border: 1px solid var(--line);
      }
      .sales-visual .pr-body { display: flex; flex-direction: column; gap: 9px; margin-top: 9px; }
      .sales-visual .pr-summary {
        margin: 0; font-size: 12.8px; font-weight: 500; line-height: 1.58; color: var(--heading);
      }
      .sales-visual .pr-focus {
        display: flex; flex-direction: column; gap: 3px;
        padding: 8px 10px; border-radius: 9px;
        background: color-mix(in srgb, var(--blue-soft) 72%, var(--bg));
        border-left: 3px solid var(--focus);
      }
      .sales-visual .pr-focus-k {
        font-size: 10.5px; font-weight: 650; color: var(--focus); letter-spacing: .02em;
      }
      .sales-visual .pr-focus-v {
        margin: 0; font-size: 12.5px; font-weight: 600; line-height: 1.5; color: var(--heading);
      }
      .sales-visual .pr-drafts { display: flex; flex-direction: column; gap: 7px; }
      .sales-visual .pr-section-k {
        font-size: 11px; font-weight: 600; color: var(--muted); letter-spacing: .01em;
      }
      .sales-visual .private-review-draft {
        margin: 0; padding: 9px 10px; border-radius: 9px;
        border: 1px solid var(--line); background: var(--bg);
        display: flex; flex-direction: column; gap: 7px;
      }
      .sales-visual .private-review-draft.is-guarded {
        background: color-mix(in srgb, var(--orange-soft) 32%, var(--bg));
        border-color: var(--orange-stroke);
      }
      .sales-visual .private-review-draft p { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--ink); }
      .sales-visual .pr-draft-foot { display: flex; align-items: center; justify-content: flex-end; gap: 6px; }
      .sales-visual .pr-copy-btn {
        min-height: 24px; padding: 2px 10px; border-radius: 7px;
        font-size: 11.5px; font-weight: 600;
        color: var(--focus); background: var(--blue-soft); border: 1px solid var(--blue-stroke);
      }
      .sales-visual .pr-copy-btn:hover { background: color-mix(in srgb, var(--focus) 16%, var(--bg)); }
      .sales-visual .pr-guard-tip {
        width: 100%; font-size: 11px; line-height: 1.4; color: var(--warn);
      }
      .sales-visual .pr-caveats {
        border-top: 1px dashed var(--line); padding-top: 7px;
      }
      .sales-visual .pr-caveats > summary {
        cursor: pointer; font-size: 11.5px; font-weight: 500; color: var(--muted);
        list-style-position: inside; user-select: none; padding: 2px 0;
      }
      .sales-visual .pr-caveats > summary:hover { color: var(--heading); }
      .sales-visual .pr-caveat-list {
        margin: 6px 0 0; padding: 0 0 0 15px; display: flex; flex-direction: column; gap: 5px;
        font-size: 11.8px; line-height: 1.5; color: var(--muted);
      }
      .sales-visual .pr-disclaimer {
        margin: 0; font-size: 10.5px; line-height: 1.4; color: var(--subtle);
      }
      .sales-visual .private-review[hidden] { display:none; }
      ${v10Ui ? `

      /* 本人待核对 · 零挤压悬浮灵动浮岛。仅占顶部极轻浮标位，展开列表悬空浮层，不挤压下方三栏高度。 */
      @keyframes v10-orb-pulse {
        0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--ui-accent, var(--blue)) 42%, transparent); transform: scale(1); }
        50% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--ui-accent, var(--blue)) 0%, transparent); transform: scale(1.06); }
      }
      .sales-visual .cohort-review-sky {
        flex: none;
        display: flex;
        justify-content: center;
        padding: 7px 14px;
        border-bottom: 1px solid var(--line);
        background: var(--surface);
        position: relative;
        z-index: 40;
      }
      .sales-visual .cohort-review {
        position: relative;
        overflow: visible;
        max-width: 100%;
        border: 1px solid var(--line-strong);
        border-radius: 999px;
        background: var(--bg);
        box-shadow: 0 1px 3px rgba(17, 19, 24, .05);
        color: var(--heading);
        font-size: 12.5px;
        transition: box-shadow .18s ease, border-color .16s ease;
      }
      .sales-visual .cohort-review:hover {
        border-color: color-mix(in srgb, var(--ui-accent, var(--blue)) 32%, var(--line-strong));
      }
      .sales-visual .cohort-review.is-clear {
        border-color: var(--green-stroke);
      }
      .sales-visual .cohort-review.is-partial {
        border-color: var(--orange-stroke);
      }
      .cohort-review :is(.review-head,.review-title,.review-actions,.review-person,.review-foot,.review-foot-r,.review-link,.review-inline-msg,.review-foot>span) {
        display: flex; align-items: center; gap: 7px;
      }
      .cohort-review .review-head {
        min-height: 36px;
        padding: 4px 8px 4px 13px;
        flex-wrap: wrap;
        gap: 4px 10px;
      }
      .cohort-review .review-title { font-weight: 650; font-size: 13px; white-space: nowrap; letter-spacing: -.01em; }
      .cohort-review .review-orb {
        width: 8px; height: 8px; border-radius: 50%; flex: none;
        background: var(--ui-accent, var(--blue));
        animation: v10-orb-pulse 2.4s ease-in-out infinite;
      }
      .cohort-review.is-clear .review-orb { background: var(--green); animation: none; }
      .cohort-review.is-partial .review-orb { background: var(--orange); animation: none; }
      .cohort-review :is(.review-note,.review-link) { color: var(--focus); }
      .cohort-review .review-count {
        font-size: 12px; font-weight: 650;
        color: var(--ui-on-accent, #fff);
        background: var(--ui-accent, var(--blue));
        padding: 1px 8px; border-radius: 999px; line-height: 18px;
      }
      .cohort-review.is-clear .review-count {
        background: var(--green-soft); color: var(--ok); border: 1px solid var(--green-stroke);
      }
      .cohort-review .review-avatars { display: inline-flex; align-items: center; margin-left: -2px; }
      .cohort-review .review-avatars i {
        width: 21px; height: 21px; border-radius: 50%; font-style: normal;
        display: grid; place-items: center; font-size: 10.5px; font-weight: 650;
        color: var(--focus); background: var(--blue-soft);
        border: 1.5px solid var(--bg); margin-left: -5px;
      }
      .cohort-review .review-avatars i:first-child { margin-left: 0; }
      .cohort-review :is(.review-meta,.review-foot,.review-note,.review-inline-msg) { font-size: 12px; }
      .cohort-review :is(.review-meta,.review-foot,.review-inline-msg,.review-text>span) { color: var(--quiet); }
      .cohort-review.is-partial .review-inline-msg { color: var(--warn); }
      .cohort-review .review-actions { margin-left: 2px; gap: 2px; }
      .cohort-review .review-action {
        gap: 4px; border: 0; background: transparent; color: var(--focus);
        padding: 3px 8px; min-height: 26px; font-size: 12px; border-radius: 999px;
      }
      .cohort-review .review-actions button { color: var(--quiet); }
      .sales-visual .cohort-review .review-actions button:last-child {
        background: var(--blue-soft); color: var(--focus); font-weight: 600;
      }
      .sales-visual .cohort-review button:hover { color: var(--focus); background: var(--blue-soft); }
      .sales-visual .cohort-review button:focus-visible { outline-offset: -2px; }
      .cohort-review .review-popover {
        position: absolute;
        top: calc(100% + 8px);
        left: 50%;
        transform: translateX(-50%);
        width: min(680px, calc(100vw - 32px));
        z-index: 45;
        border: 1px solid var(--line-strong);
        border-radius: var(--ui-r-island, 16px);
        background: var(--bg);
        box-shadow: var(--ui-shadow-popover, 0 22px 54px -18px rgba(20, 22, 26, .26)), 0 4px 14px rgba(20, 22, 26, .08);
        overflow: hidden;
      }
      .cohort-review .review-items {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        max-height: min(34vh, 286px);
        overflow: auto;
        scrollbar-width: thin;
      }
      .cohort-review button.review-person {
        position: relative; gap: 9px; justify-content: flex-start; text-align: left; color: inherit;
        border: 0; border-radius: 0; min-width: 0; padding: 11px 13px; white-space: normal; font-weight: 400;
        background: transparent;
      }
      .cohort-review .review-person:nth-child(n+4) { border-top: 1px solid var(--line); }
      .cohort-review .review-person:not(:nth-child(3n+1))::before { content: ''; position: absolute; left: 0; top: 13px; bottom: 13px; width: 1px; background: var(--line); }
      .cohort-review .review-text { flex: 1; min-width: 0; }
      .cohort-review .review-text strong { display: block; font-size: 13.5px; line-height: 20px; font-weight: 620; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .cohort-review .review-text>span { display: block; font-size: 12px; line-height: 18px; margin-top: 2px; }
      .cohort-review .review-avatar {
        display: grid; flex: none; width: 32px; height: 32px; place-items: center;
        color: var(--focus); background: var(--blue-soft); font-size: 13px; font-weight: 650; border-radius: 10px;
      }
      .cohort-review .review-link { flex: none; gap: 2px; font-size: 12px; font-weight: 500; }
      .cohort-review .review-foot {
        justify-content: space-between;
        padding: 6px 14px;
        min-height: 36px;
        border-top: 1px solid var(--line);
        background: var(--surface);
      }
      .cohort-review .review-foot-r { flex: none; gap: 10px; }
      .cohort-review .review-ruler { display: inline-flex; align-items: center; gap: 3px; height: 14px; }
      .cohort-review .review-ruler i { display: block; width: 1.5px; height: 6px; border-radius: 2px; background: var(--line-strong); }
      .cohort-review .review-ruler i.mid { height: 10px; background: var(--subtle); }
      .cohort-review .review-ruler i.hot { height: 14px; width: 2px; background: var(--ui-accent, var(--blue)); }
      .cohort-review svg { flex: none; }
      @media(max-width:1100px) {
        .cohort-review button.review-person { padding: 9px 10px; gap: 7px; }
        .cohort-review .review-avatar, .cohort-review .review-ruler { display: none; }
      }
      @media(max-height:770px), (max-width:900px) {
        .sales-visual .cohort-review-sky { padding: 6px 8px 0; }
        .cohort-review .review-head { min-height: 32px; padding: 2px 7px 2px 10px; }
        .cohort-review button.review-person { padding-block: 7px; }
        .cohort-review .review-foot { padding: 4px 10px; min-height: 30px; }
      }
      @media(max-width:900px) {
        .cohort-review .review-popover { width: min(520px, calc(100vw - 20px)); }
        .cohort-review .review-items { grid-template-columns: 1fr; max-height: min(28vh, 210px); }
        .cohort-review .review-person::before { display: none; }
        .cohort-review .review-person + .review-person { border-top: 1px solid var(--line); }
        .cohort-review .review-text { display: flex; flex-wrap: wrap; column-gap: 10px; }
        .cohort-review .review-text strong { max-width: 100%; }
        .cohort-review .review-meta, .cohort-review .review-avatars { display: none; }
        .cohort-review .review-note { display: none; }
      }
      @media(max-width:600px), (max-height:610px) {
        .cohort-review .review-title { font-size: 12.5px; gap: 5px; }
        .cohort-review .review-head { gap: 2px 5px; }
        .cohort-review .review-action { padding-inline: 5px; }
        .cohort-review .review-items { max-height: 22vh; }
        .cohort-review .review-foot { font-size: 11px; }
        .cohort-review .review-actions button svg, .cohort-review .review-foot svg { display: none; }
      }

      /* 通话补录 */
      dialog.call-edit { box-sizing:border-box; width:min(430px,94vw); max-height:85dvh; margin:auto; padding:18px; overflow:auto; border:1px solid var(--line,ButtonBorder); border-radius:14px; color:var(--ink,CanvasText); background:var(--bg,Canvas); font:14px/1.55 system-ui,sans-serif; overflow-wrap:anywhere; }
      dialog.call-edit::backdrop { background:var(--ui-backdrop,rgba(0,0,0,.3)); }
      .call-form:not([hidden]) { display:grid; grid-template-columns:minmax(0,1fr); gap:9px; }
      .call-edit>.call-line { margin-bottom:12px; justify-content:space-between; }
      .call-line:not([hidden]) { display:flex; gap:7px; align-items:center; flex-wrap:wrap; }
      .call-edit :is(select,input,textarea,audio) { box-sizing:border-box; width:100%; min-width:0; }
      .call-edit :is(select,input,textarea,button),.call-line button,.call-drop { color:inherit; font:inherit; border:1px solid var(--line,ButtonBorder); border-radius:8px; padding:7px 9px; background:var(--bg,Canvas); }
      .call-edit button,.call-line button,.call-drop { font-size:13px; color:var(--blue,LinkText); cursor:pointer; white-space:normal; overflow-wrap:anywhere; }
      .call-edit button.primary { background:var(--blue,LinkText); color:var(--ui-on-accent,Canvas); }
      .call-edit :is([role=alert],[data-warn=true]) { color:var(--red,MarkText); }
      .call-edit button:disabled { opacity:.6; }
      .call-drop { box-sizing:border-box; display:block; border-style:dashed; margin-block:4px; width:100%; max-width:100%; background:var(--blue-soft,ButtonFace); text-align:center; }
      .call-line .call-drop { width:auto; }
      @media(pointer:coarse){ .call-edit button,.call-line button,.call-drop { min-height:40px; } .call-edit :is(input,select,textarea) { font-size:16px; } }
      .sales-visual .call-gap { min-height:16px; flex:none; align-self:center; padding:0 12px; margin-block:-8px; font-size:11px; opacity:0; color:var(--blue); border:0; background:var(--bg); z-index:1; border-radius:6px; }
      .sales-visual .call-gap:is(:hover,:focus-visible,[data-drag]),.sales-visual .call-drop[data-drag] { opacity:1; background:var(--blue-soft); }
      .sales-visual .call-position { align-self:stretch; overflow-wrap:anywhere; }
      .sales-visual .call-position .call-line { justify-content:center; }
      @media(pointer:coarse){.sales-visual .call-gap { opacity:1; min-height:32px; margin-block:-4px; }}

      .sales-visual {
        font-size: 13px; line-height: 1.54; background: var(--bg); color: var(--ink);
        font-variant-numeric: tabular-nums; -webkit-font-smoothing: antialiased;
        display: flex; flex-direction: column; flex: 1; min-height: 0; position: relative;
      }
      /* Keep the action surface compact; details and historical tools open on demand. */
      .sales-visual .v-title { background: none; border: 0; padding: 0; min-height: 0; text-align: left; color: var(--ink); }
      .sales-visual .v-title:hover { color: var(--focus); }
      .sales-visual .v-title.v-truncate { justify-content: flex-start; overflow: hidden; }
      .sales-visual .stepNode { padding: 0; }
      .sales-visual .v-no-time { margin: auto; z-index: 1; border-inline: 12px solid var(--bg); background: var(--bg); color: var(--muted); font-size: 12px; }
      .sales-visual .v-resume { padding: 4px 18px; border-bottom: 1px solid var(--line); }
      .sales-visual .v-account { max-width: 180px; }
      .sales-visual .v-next { width: 100%; padding: 10px; }
      .sales-visual .v-empty { grid-column: 2 / -1; }
      .sales-visual .v-more { position: relative; }
      .sales-visual .v-more > summary { text-align: center; width: 29px; height: 28px; list-style: none; display: grid; place-items: center; border-radius: 7px; cursor: pointer; }
      .sales-visual .v-more > summary::-webkit-details-marker { display: none; }
      .sales-visual .v-more[open] > summary, .sales-visual .v-more > summary:hover { background: var(--surface-hover); }
      .sales-visual .v-menu { z-index: 12; position: absolute; width: min(350px, 87vw); background: var(--bg); right: 0; top: 34px; border: 1px solid var(--line-strong); border-radius: 10px; padding: 8px 12px; max-height: 60dvh; overflow: auto; box-shadow: var(--menu-shadow); }
      .sales-visual .v-menu .sales-ctx-strip { margin: 6px 0; }
      .sales-visual .v-menu .sales-tag-pills, .sales-visual .v-menu details { margin: 9px 0; }
      .sales-visual .v-menu .sales-quick-chips { flex-wrap: wrap; }
      .sales-visual .v-more .opt { gap: 8px; }
      .sales-visual .v-more .opt > svg:first-child { margin-left: 0; }
      .sales-visual .v-transcript-open { padding: 0; min-height: 20px; font-size: 12px; }
      .sales-visual .v-fact-origin { display: grid; gap: 4px; padding: 10px; border: 1px solid var(--line); background: var(--surface); border-radius: 9px; }
      .sales-visual .v-fact-origin b { font-size: 14px; overflow-wrap: anywhere; }
      .sales-visual .v-pop { margin-top: 12px; display: grid; gap: 12px; overflow-wrap: anywhere; }
      .sales-visual .sales-modal-box { font-size: 13px; }
      .sales-visual .v-new-plan { min-height: 21px; height: 21px; gap: 2px; padding: 0 5px; font-size: 11.5px; font-weight: 500;
        background: var(--blue-soft); border: 1px solid var(--blue-stroke); color: var(--focus); border-radius: 6px; }
      .sales-visual .v-new-plan svg { width: 13px; height: 13px; }
      .sales-visual .v-new-plan:hover { background: var(--blue); color: var(--ui-on-accent); }
      .sales-visual .v-plan-overlap { padding: 8px 10px; margin: 0; background: var(--orange-soft, var(--surface)); border-radius: 8px; display: grid; gap: 6px; font-size: 12px; color: var(--warn); }
      .sales-visual .v-plan-overlap button { padding: 1px 6px; min-height: 24px; }
      .sales-visual .v-plan-advice { border-radius: 8px; background: var(--blue-soft); padding: 8px 10px; margin-top: 8px; overflow-wrap: anywhere; }
      .sales-visual .v-plan-advice small { display: block; margin-top: 5px; }
      .sales-visual .v-review-link { max-width: 100%; min-height: 24px; }
      .sales-visual .v-saved-plan { max-width: 100%; color: var(--ok); }
      .sales-visual .v-agenda-open { display: grid; place-items: center; }
      .sales-visual .v-agenda-open button.txt { min-height: 20px; padding: 0; }
      .sales-visual .v-source-note { display: block; max-width: 100%; margin-top: 2px; }
      .sales-visual .sales-plan-panel { padding: 0; border: 0; background: none; }
      .sales-visual .v-groups { flex-shrink: 0; }
      .sales-visual .v-flow { flex-basis: 0; }
      .sales-visual .v-flow .sales-plan-warn { margin: 4px 0; }
      .sales-visual .v-coach-content:not([hidden]) { display: grid; min-width: 0; gap: 10px; }
      .sales-visual .v-coach-content[hidden] { display: none; }
      .sales-visual aside > .tabs[role=tablist] { justify-content: flex-start; gap: 22px; }
      .sales-visual aside > .tabs > button.narrow { margin-left: auto; }
      .sales-visual .v-archive-link { display:inline-flex; align-items:center; gap:4px; padding:2px 6px; min-height:26px; border:0; font-size:12px; color:var(--focus); background:none; text-decoration:none; white-space:nowrap; }
      .sales-visual .v-archive-link svg { width:14px; height:14px; }
      .sales-visual .v-archive-link:hover { background:var(--blue-soft); border-radius:6px; }
      .sales-visual .v-archive-issue { color:var(--warn); }
      .sales-visual .v-archive-message { margin:16px 0; overflow-wrap:anywhere; }
      .sales-modal-box[data-variant=archive] { width:min(410px,calc(100vw - 24px)); }
      @media (max-width: 800px) {
        .sales-visual .v-archive-label,.sales-visual .v-archive-link svg:last-child:not(:only-child) { display:none; }
      }
      .sales-visual .v-people { overflow-anchor: none; }
      .sales-visual .v-outside { padding: 8px 12px; color: var(--muted); background: var(--surface); display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
      .sales-visual .v-only-filter { margin-left: 0; }
      .sales-visual .v-people .rowTime { flex-shrink: 0; }
      @media(max-width:745px) {
        .sales-visual .v-empty { grid-column: 1; }
        .sales-visual .v-menu { right: -4px; }
      }
      :where(.sales-visual) * { box-sizing: border-box; }
      :where(.sales-visual) h1, :where(.sales-visual) h2, :where(.sales-visual) h3, :where(.sales-visual) p { margin: 0; }
      :where(.sales-visual) button, :where(.sales-visual) input, :where(.sales-visual) textarea, :where(.sales-visual) select { font: inherit; color: inherit; background: transparent; border: 0; border-radius: 7px; min-width: 0; }
      :where(.sales-visual) input, :where(.sales-visual) textarea, :where(.sales-visual) select { max-width: 100%; }
      :where(.sales-visual) button, :where(.sales-visual) select, :where(.sales-visual) summary { cursor: pointer; }
      :where(.sales-visual) button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap; min-height: 28px; padding: 3px 9px; font-size: 12px; font-weight: 500; border: 1px solid var(--line-strong); background: var(--bg); }
      :where(.sales-visual) button:hover { background: var(--surface-hover); }
      :where(.sales-visual) button:active { transform: translateY(1px); }
      :where(.sales-visual) button:disabled { opacity: .48; cursor: default; transform: none; }
      .sales-visual button:focus-visible, .sales-visual input:focus-visible, .sales-visual textarea:focus-visible, .sales-visual summary:focus-visible, .sales-visual select:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
      :where(.sales-visual) svg { width: 16px; height: 16px; flex: none; stroke-width: 1.75; }
      :where(.sales-visual) b, :where(.sales-visual) h1, :where(.sales-visual) h2, :where(.sales-visual) h3, :where(.sales-visual) strong { font-weight: 600; }
      :where(.sales-visual) small, .sales-visual .minor { font-size: 12px; color: var(--muted); }
      .sales-visual .minor, :where(.sales-visual) strong, .sales-visual .break { overflow-wrap: anywhere; }
      :where(.sales-visual) h1 { font-size: 17px; line-height: 1.45; }
      :where(.sales-visual) h2 { font-size: 14px; }
      :where(.sales-visual) h3 { font-size: 13px; }
      .sales-visual .mono { font-family: ui-monospace,Consolas,monospace; font-size: 11px; }
      .sales-visual .row, .sales-visual .line, .sales-visual .controls, .sales-visual .top, .sales-visual .tabs, .sales-visual .name, .sales-visual .composeFoot, .sales-visual .file, .sales-visual .avatar { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .sales-visual .line { justify-content: space-between; }
      .sales-visual .grow { flex: 1; min-width: 0; }
      .sales-visual .push { margin-left: auto; }
      .sales-visual .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
      .sales-visual .wrap { flex-wrap: wrap; }
      .sales-visual .quiet { color: var(--muted); }
      .sales-visual .blue { color: var(--focus); }
      .sales-visual .good { color: var(--ok); }
      .sales-visual .red { color: var(--err); }
      .sales-visual .orange { color: var(--warn); }
      .sales-visual .primary {
        background: var(--ui-accent-grad, var(--cta-bg));
        color: var(--cta-fg);
        border-color: transparent;
        box-shadow: var(--ui-shadow-cta, none);
        transition: transform .15s ease, box-shadow .18s ease, opacity .15s ease;
      }
      .sales-visual .primary:hover { background: var(--ui-accent-grad, var(--cta-bg)); opacity: .94; transform: translateY(-0.5px); }
      .sales-visual .v-ai-btn {
        color: var(--ui-ai-accent, var(--purple));
        background: var(--ui-ai-soft, var(--purple-soft));
        border-color: var(--ui-ai-stroke, var(--purple-stroke));
        font-weight: 600;
      }
      .sales-visual .v-ai-btn:hover { background: color-mix(in srgb, var(--ui-ai-accent, var(--purple)) 16%, transparent); }
      .sales-visual .v-dossier-toggle[aria-expanded="true"] {
        background: var(--surface);
        border-color: var(--line);
        color: var(--heading);
      }
      .sales-visual button.v-stage-pill {
        min-height: 22px;
        padding: 1px 8px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 600;
      }
      .sales-visual button.v-stage-pill:hover {
        background: color-mix(in srgb, var(--ui-accent, var(--blue)) 18%, transparent);
      }
      .sales-visual .plain, .sales-visual .ico, .sales-visual .txt { background: none; border-color: transparent; }
      .sales-visual .ico { width: 29px; padding: 0; flex: none; }
      .sales-visual .txt { padding: 2px 4px; color: var(--focus); min-height: 24px; }
      .sales-visual .dot { height: 7px; width: 7px; display: inline-block; flex: none; background: var(--green); border-radius: 50%; }
      .sales-visual .sep { height: 16px; border-left: 1px solid var(--line-strong); margin: 0 5px; }
      .sales-visual .pill { display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; white-space: nowrap; font-size: 11.5px; font-weight: 500; line-height: 17px; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); color: var(--quiet); }
      .sales-visual .pill svg { width: 12px; height: 12px; }
      .sales-visual .pill.blue { background: var(--blue-soft); color: var(--focus); border-color: var(--blue-stroke); }
      .sales-visual .pill.green { background: var(--green-soft); color: var(--ok); border-color: var(--green-stroke); }
      .sales-visual .pill.red { background: var(--red-soft); color: var(--err); border-color: var(--red-stroke); }
      .sales-visual .pill.purple { background: var(--purple-soft); color: var(--purple); border-color: var(--purple-stroke); }
      .sales-visual .pill.orange { background: var(--orange-soft); color: var(--warn); border-color: var(--orange-stroke); }
      .sales-visual .pill.gold { background: var(--gold-soft); color: var(--gold); border-color: var(--gold-stroke); }
      .sales-visual .top { min-height: 48px; padding: 0 19px; border-bottom: 1px solid var(--line); gap: 12px; }
      .sales-visual .brand { font-size: 14px; letter-spacing: .2px; white-space: nowrap; }
      .sales-visual .top .controls { gap: 6px; }
      .sales-visual .top .tabs { height: 47px; }
      .sales-visual .tabs { gap: 15px; flex: none; }
      .sales-visual .tabs button { background: none; position: relative; font-size: 13px; align-self: stretch; color: var(--muted); border: 0; border-radius: 0; padding: 0 5px; min-height: 32px; }
      .sales-visual .tabs button.on { color: var(--ink); font-weight: 600; }
      .sales-visual .tabs button.on:after { position: absolute; content: ""; height: 2px; bottom: -1px; left: 3px; right: 3px; background: var(--ink); border-radius: 2px; }
      .sales-visual .tabs button:not(.on):hover { color: var(--ink); }
      .sales-visual .container {
        display: grid; min-height: 0; flex: 1;
        padding: 0;
        gap: 0;
        grid-template-columns: var(--left, 282px) minmax(0, 1fr) 316px;
        position: relative;
        background: var(--bg);
      }
      .sales-visual .container.hideR { grid-template-columns: var(--left, 282px) minmax(0, 1fr); }
      .sales-visual .hideR aside.dossier-island { display: none; }
      /* 第三栏：核心情报归纳（纯白细线分栏） */
      .sales-visual .dossier-island {
        border-left: 1px solid var(--line);
        background: var(--bg);
      }
      .sales-visual .dos-head {
        flex: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        min-height: 46px;
        padding: 8px 12px 8px 15px;
        border-bottom: 1px solid var(--line);
      }
      .sales-visual .dos-head strong { font-size: 13.5px; letter-spacing: -.01em; color: var(--heading); }
      .sales-visual .dos-scroll { padding: 12px 13px 16px; display: flex; flex-direction: column; gap: 12px; }
      .sales-visual .dos-block {
        display: flex; flex-direction: column; gap: 8px;
        padding: 11px 12px;
        border-radius: var(--ui-r-card, 12px);
        border: 1px solid var(--line);
        background: var(--surface);
      }
      .sales-visual .dos-summary-block {
        background: color-mix(in srgb, var(--orange-soft) 55%, var(--bg));
        border-color: var(--orange-stroke);
      }
      .sales-visual .dos-ai-block {
        background: linear-gradient(145deg, var(--ui-ai-soft, var(--purple-soft)), var(--bg));
        border-color: var(--ui-ai-stroke, var(--purple-stroke));
      }
      .sales-visual .dos-label {
        display: flex; align-items: center; justify-content: space-between;
        font-size: 11.5px; font-weight: 650; color: var(--muted); letter-spacing: .02em;
      }
      .sales-visual .dos-label > span { display: inline-flex; align-items: center; gap: 6px; }
      .sales-visual .dos-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--subtle); }
      .sales-visual .dos-dot.accent { background: var(--ui-accent, var(--blue)); }
      .sales-visual .dos-dot.warn { background: var(--orange); }
      .sales-visual .dos-dot.ai { background: var(--ui-ai-accent, var(--purple)); }
      .sales-visual .dossier-island .sales-ctx-strip {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 6px;
        margin: 0;
        padding: 0;
        border: 0;
        background: transparent;
      }
      .sales-visual .dossier-island .sales-ctx-chip {
        display: flex; flex-direction: column; align-items: flex-start; gap: 3px;
        padding: 7px 9px;
        border-radius: 9px;
        border: 1px solid var(--line);
        background: var(--bg);
        min-width: 0;
      }
      .sales-visual .dossier-island .sales-ctx-k { font-size: 11px; color: var(--muted); }
      .sales-visual .dossier-island .sales-ctx-btn,
      .sales-visual .dossier-island .sales-ctx-val {
        font-size: 12.5px; font-weight: 600; color: var(--heading);
        max-width: 100%; text-align: left; white-space: normal; overflow-wrap: anywhere;
        padding: 0; min-height: 0; border: 0; background: transparent;
      }
      .sales-visual .dossier-island .sales-ctx-btn:hover { color: var(--focus); background: transparent; }
      .sales-visual .dossier-island .journey {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 5px;
        margin-top: 2px;
        max-width: none;
      }
      .sales-visual .dossier-island .journey button {
        width: 100%;
        min-height: 28px;
        padding: 4px 8px;
        border: 1px solid var(--line);
        border-radius: 8px;
        background: var(--bg);
        justify-content: flex-start;
        gap: 6px;
        font-size: 11.5px;
      }
      .sales-visual .dossier-island .journey button:after { display: none; }
      .sales-visual .dossier-island .journey button.here {
        border-color: var(--blue-stroke);
        background: var(--blue-soft);
        color: var(--focus);
      }
      .sales-visual .dossier-island .journey button.past {
        border-color: var(--green-stroke);
        background: color-mix(in srgb, var(--green-soft) 55%, var(--bg));
      }
      .sales-visual .sales-facts-missing-toggle {
        white-space: normal;
        justify-content: flex-start;
        align-items: flex-start;
        text-align: left;
        width: 100%;
        height: auto;
        min-height: 34px;
        padding: 7px 10px;
        line-height: 1.5;
        border-radius: 9px;
      }
      .sales-visual .dossier-island .card { margin-bottom: 0; padding: 10px 11px; border-radius: 10px; }
      .sales-visual .v-ai-cta {
        width: 100%;
        min-height: 38px;
        padding: 8px 12px;
        border-radius: 11px;
        border: 1px solid var(--ui-ai-stroke, var(--purple-stroke));
        background: var(--ui-ai-accent, var(--purple));
        color: #fff;
        font-weight: 600;
        font-size: 13px;
        letter-spacing: .01em;
        box-shadow: 0 8px 18px -10px color-mix(in srgb, var(--ui-ai-accent, var(--purple)) 72%, transparent);
      }
      .sales-visual .v-ai-cta:hover { background: var(--ui-ai-accent, var(--purple)); opacity: .92; }
      .sales-visual .v-list-tools { display: flex; align-items: center; gap: 6px; margin-bottom: 10px; }
      .sales-visual .v-list-tools select { flex: 1; height: 28px; padding: 0 8px; border: 1px solid var(--line-strong); border-radius: 7px; background: var(--bg); font-size: 12px; color: var(--ink); }
      .sales-visual .v-exposed-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
      .sales-visual .v-exposed-chip { display: inline-flex; align-items: center; gap: 4px; min-height: 26px; padding: 2px 8px; border-radius: 6px; border: 1px solid var(--line-strong); background: var(--surface); font-size: 12px; color: var(--heading); }
      .sales-visual .v-exposed-chip:hover { background: var(--surface-hover); border-color: var(--blue-stroke); }
      .sales-visual .v-exposed-chip strong { font-weight: 600; }
      .sales-visual .v-quick-bar { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 8px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface); }
      .sales-visual .v-quick-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .sales-visual .v-deals-stack { display: flex; flex-direction: column; gap: 12px; padding: 16px 22px; }
      .sales-visual .v-deals-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
      .sales-visual .v-deals-summary div { display: flex; flex-direction: column; gap: 2px; }
      .sales-visual .v-deals-summary small { font-size: 11.5px; color: var(--muted); }
      .sales-visual .v-deals-summary strong { font-size: 15px; color: var(--heading); }
      .sales-visual .v-deal-item { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); }
      .sales-visual .v-deal-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
      .sales-visual .v-deal-side { display: flex; align-items: center; gap: 10px; flex: none; }
      .sales-visual .v-profile-tab { padding: 16px 22px; display: flex; flex-direction: column; gap: 14px; }
      .sales-visual .v-transfer-list { display: flex; flex-direction: column; gap: 8px; }
      .sales-visual .v-transfer-card { padding: 10px 12px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface); display: flex; flex-direction: column; gap: 6px; }
      .sales-visual .col {
        display: flex; flex-direction: column; min-height: 0; min-width: 0;
        background: var(--bg);
        border: 0;
        border-radius: 0;
        box-shadow: none;
        overflow: hidden;
        position: relative;
      }
      .sales-visual .scroll { overflow-y: auto; min-height: 0; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--ui-scroll-thumb, var(--line-strong)) var(--ui-scroll-track, transparent); flex: 1; }
      .sales-visual .customers { border-right: 1px solid var(--line); }
      .sales-visual .leftTop { padding: 13px 13px 0; border-bottom: 1px solid var(--line); }
      .sales-visual .seg { display: flex; padding: 3px; background: var(--well); border: 1px solid var(--line); border-radius: 10px; gap: 2px; margin-bottom: 10px; }
      .sales-visual .seg button { border: 0; flex: 1; background: none; color: var(--muted); line-height: 18px; min-height: 26px; padding: 2px 6px; border-radius: 7px; }
      .sales-visual .seg .on { background: var(--pill-active-bg); color: var(--ink); box-shadow: var(--pill-active-shadow); font-weight: 600; }
      .sales-visual .search { border: 1px solid var(--line-strong); height: 33px; font-size: 12px; color: var(--muted); padding: 0 10px; border-radius: 10px; gap: 6px; background: var(--surface); }
      .sales-visual .search:focus-within { border-color: var(--blue); background: var(--bg); box-shadow: 0 0 0 3px var(--blue-soft); }
      .sales-visual .search input { flex: 1; outline: none; color: var(--ink); width: 100%; }
      .sales-visual .search kbd { font: 11px inherit; color: var(--muted); white-space: nowrap; font-size: 10px; }
      .sales-visual .leftTop .tabs { height: 39px; gap: 0; justify-content: space-between; }
      .sales-visual .leftTop .tabs button { font-size: 12px; padding: 0 3px; }
      .sales-visual .v-people { padding: 6px; }
      .sales-visual .person {
        display: flex; align-items: flex-start; white-space: normal;
        padding: 10px 11px; margin-bottom: 3px;
        border: 1px solid transparent; border-radius: 11px;
        width: 100%; gap: 10px; text-align: left;
        transition: background .14s ease, border-color .14s ease;
      }
      .sales-visual .person:hover { background: var(--surface); }
      .sales-visual .person.on {
        background: var(--blue-soft);
        border-color: var(--blue-stroke);
        box-shadow: inset 3px 0 0 var(--blue);
      }
      .sales-visual .person .name { gap: 6px; }
      .sales-visual .person b { font-size: 13px; }
      .sales-visual .person .detail { font-weight: 400; margin: 3px 0; color: var(--heading); }
      .sales-visual .person small { font-size: 11.5px; font-weight: 400; }
      .sales-visual .avatar { height: 31px; width: 31px; border-radius: 10px; background: var(--well); color: var(--muted); justify-content: center; flex: none; font-size: 13px; font-weight: 600; }
      .sales-visual .on .avatar { background: var(--bg); color: var(--focus); border: 1px solid var(--blue-stroke); }
      .sales-visual .afoot { border-top: 1px solid var(--line); padding: 7px 10px; font-size: 12px; color: var(--muted); background: var(--surface); gap: 4px; }
      .sales-visual .afoot > span, .sales-visual .afoot [role="status"] { white-space: nowrap; flex: none; }
      .sales-visual .sash { position: absolute; top: 0; bottom: 0; width: 7px; cursor: col-resize; touch-action: none; z-index: 2; }
      .sales-visual .sash:hover { background: var(--blue-soft); }
      .sales-visual .customers .sash { right: -4px; }
      .sales-visual aside .sash { left: -4px; }
      .sales-visual .chatTop { padding: 14px 20px 0; border-bottom: 1px solid var(--line); }
      .sales-visual .chatTop .row.meta { margin-top: 4px; font-size: 12px; color: var(--muted); gap: 8px; }
      .sales-visual .chatTop .tabs { height: 37px; margin-top: 5px; }
      .sales-visual .chatTop .tabs button { font-size: 12.5px; padding: 0 3px; }
      .sales-visual .chatTop .tabs button.on:after, .sales-visual aside .tabs .on:after { background: var(--blue); left: 0; right: 0; }
      .sales-visual .chatTop .tabs button.on { color: var(--focus); }
      .sales-visual .chatTop .name { gap: 8px; flex: 1 1 200px; min-width: 0; }
      .sales-visual .chatTop > .line:first-child { flex-wrap: wrap; gap: 6px 10px; }
      .sales-visual .chatTop .controls { gap: 5px; flex-wrap: wrap; }
      .sales-visual .chatTop .controls button { padding: 3px 8px; gap: 4px; font-size: 12px; border-radius: 8px; }
      .sales-visual .chatTop .line { gap: 6px; }
      .sales-visual .chatTop h1 { letter-spacing: -.02em; }
      .sales-visual .v-flow { padding: 12px 22px 16px; display: flex; flex-direction: column; gap: 15px; }
      .sales-visual .v-flow>* { flex: none; }
      .sales-visual .v-latest-day { display: flex; flex-direction: column; min-height: 100%; gap: inherit; }
      .sales-visual .v-latest-day>* { flex: none; }
      .sales-visual .dater { margin: 2px 0; display: flex; align-items: center; justify-content: center; font-size: 11.5px; color: var(--muted); gap: 12px; }
      .sales-visual .dater:before, .sales-visual .dater:after { content: ""; height: 1px; background: var(--line-soft); flex: 1; }
      .sales-visual .entry { display: flex; gap: 9px; align-items: flex-start; }
      .sales-visual .entry.mine { flex-direction: row-reverse; }
      .sales-visual .entry .avatar { border: 1px solid var(--line); background: var(--surface); }
      .sales-visual .mine .avatar { background: var(--blue-soft); color: var(--focus); border-color: var(--blue-stroke); }
      .sales-visual .words { max-width: 82%; }
      .sales-visual .who { font-size: 11.5px; color: var(--muted); display: flex; align-items: center; gap: 8px; min-height: 18px; margin-bottom: 4px; }
      .sales-visual .mine .who { justify-content: flex-end; }
      .sales-visual .who .txt { font-size: 11.5px; padding: 0 1px; min-height: 18px; color: var(--muted); }
      .sales-visual .who .txt:hover { color: var(--focus); }
      .sales-visual .bubble { padding: 9px 13px; color: var(--heading); font-size: 14px; line-height: 1.65; border: 1px solid var(--line); background: var(--surface); border-radius: 2px 10px 10px 10px; overflow-wrap: anywhere; white-space: pre-line; }
      .sales-visual .mine .bubble { border-color: var(--blue-stroke); background: var(--blue-soft); border-radius: 10px 2px 10px 10px; }
      .sales-visual .callout { width: min(92%, 480px); margin: 2px auto; border: 1px solid var(--ui-hairline-strong, var(--line)); padding: 11px 14px; border-radius: 13px; background: var(--surface); box-shadow: 0 4px 14px -8px rgba(20, 22, 26, .12); }
      .sales-visual .sound { height: 23px; display: flex; align-items: center; gap: 2px; overflow: hidden; max-width: 170px; padding: 0 4px; }
      .sales-visual .sound i { flex: 1; min-width: 1px; border-radius: 2px; background: var(--blue); opacity: .72; }
      .sales-visual .callout summary { display: flex; align-items: center; gap: 7px; list-style: none; font-size: 12px; }
      .sales-visual .callout summary::marker { content: ""; }
      .sales-visual .callout summary>svg { color: var(--blue); }
      .sales-visual .callout .minor { margin-top: 7px; }
      .sales-visual .callout[open] .trans { margin-top: 9px; padding-top: 8px; border-top: 1px solid var(--line); }
      .sales-visual .internal { margin: 0 22px; background: var(--surface); padding: 9px 13px; border-radius: 10px; border: 1px solid var(--line); border-left: 3px solid var(--blue-stroke); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
      .sales-visual .internal svg { width: 14px; }
      .sales-visual .inputArea { padding: 6px 18px 14px; }
      .sales-visual .quick { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 4px 0 8px; }
      .sales-visual .quick button { font-size: 12px; min-height: 25px; padding: 2px 9px; color: var(--quiet); border-color: var(--line); border-radius: 999px; }
      .sales-visual .quick button.on { background: var(--blue-soft); color: var(--focus); border-color: var(--blue-stroke); }
      .sales-visual .box { border: 1px solid var(--line-strong); border-radius: 14px; box-shadow: var(--composer-shadow); background: var(--bg); transition: border-color .16s ease, box-shadow .18s ease; }
      .sales-visual .box:focus-within { border-color: var(--blue); box-shadow: 0 0 0 3px var(--blue-soft), var(--composer-shadow); }
      .sales-visual .box textarea { display: block; width: 100%; min-height: 54px; max-height: 104px; resize: none; padding: 12px 14px 4px; outline: none; line-height: 1.55; font-size: 14px; }
      .sales-visual .composeFoot { padding: 7px 10px 9px; gap: 3px; flex-wrap: wrap; }
      .sales-visual .composeFoot small { margin-left: 6px; font-size: 11.5px; gap: 4px; }
      .sales-visual .composeFoot small svg { width: 13px; }
      .sales-visual .composeFoot .primary { min-height: 31px; padding-inline: 14px; }
      .sales-visual .composeFoot .ico { color: var(--quiet); width: 30px; }
      .sales-visual .attRow { padding: 7px 9px 0; display: flex; gap: 6px; overflow: auto; }
      .sales-visual .attRow:empty { display: none; }
      .sales-visual .file { border: 1px solid var(--line); border-radius: 7px; font-size: 12px; padding: 3px 5px; max-width: 240px; flex: none; gap: 4px; }
      .sales-visual .file .ico { min-height: 23px; width: 24px; }
      .sales-visual .file img { width: 26px; height: 26px; object-fit: cover; border-radius: 4px; }
      .sales-visual .file .txt { min-width: 0; display: block; }
      .sales-visual .ropad { padding: 14px 19px; border-top: 1px solid var(--line); color: var(--muted); background: var(--surface); font-size: 12px; }
      .sales-visual .overlayDrop { position: absolute; inset: 0; pointer-events: none; background: var(--blue-soft); backdrop-filter: blur(5px); border: 2px dashed var(--blue); display: grid; place-items: center; z-index: 5; }
      .sales-visual .overlayDrop b { background: var(--bg); font-size: 15px; padding: 16px 22px; border-radius: 12px; }
      .sales-visual .v-groups { height: 40px; justify-content: space-between; padding: 0 13px; border-bottom: 1px solid var(--line); gap: 4px; }
      .sales-visual .v-groups button { flex: 1; font-size: 12.5px; padding: 0 4px; }
      .sales-visual .v-customer-sort { flex: none; padding: 2px 13px; font-size: 12px; color: var(--muted); border-bottom: 1px solid var(--line-soft); }
      .sales-visual .v-customer-sort select { color: var(--ink); background: var(--bg); height: 28px; text-align: right; }
      .sales-visual .person .v-entered { margin-top: 4px; gap: 6px; font-variant-numeric: tabular-nums; }
      .sales-visual .person .v-entered .pill { font-size: 10.5px; line-height: 15px; padding: 0 6px; border-radius: 999px; }
      .sales-visual .person .v-person-body { display: flex; flex-direction: column; min-width: 0; }
      .sales-visual .person .name { gap: 6px; align-items: center; }
      .sales-visual .person .name .pill { flex: none; }
      .sales-visual .person .v-row-left { min-width: 0; flex: 1; gap: 4px; }
      .sales-visual .person .v-added { white-space: nowrap; flex: none; color: var(--muted); }
      .sales-visual .person .v-owner { color: var(--muted); }
      .sales-visual .person .v-row-badges { flex: none; gap: 5px; }
      .sales-visual .person .v-flag { font-size: 10.5px; font-weight: 600; white-space: nowrap; }
      .sales-visual .person .v-ro-tag { display: inline-flex; align-items: center; gap: 2px; font-size: 10.5px; color: var(--muted); flex: none; white-space: nowrap; }
      .sales-visual .person .v-ro-tag svg { width: 11px; height: 11px; }
      .sales-visual .ctaNext { display: none; }
      .sales-visual .person .name b { font-size: 13.5px; }
      .sales-visual .alert { color: var(--err); }
      .sales-visual aside { border-left: 1px solid var(--line); }
      .sales-visual aside .tabs { padding: 0 16px; height: 47px; justify-content: space-between; gap: 8px; border-bottom: 1px solid var(--line); }
      .sales-visual aside .tabs button.on { color: var(--focus); }
      .sales-visual .rs { background: var(--surface); padding: 12px; }
      .sales-visual .card, .sales-visual .item { border: 1px solid var(--line); border-radius: 10px; background: var(--bg); padding: 14px; margin-bottom: 11px; }
      .sales-visual .card:last-child { margin: 0; }
      .sales-visual .card p { font-size: 13px; line-height: 1.65; margin: 9px 0; white-space: pre-line; overflow-wrap: anywhere; }
      .sales-visual .txt.sm { font-size: 11.5px; }
      .sales-visual .quote { border-left: 2px solid var(--blue-stroke); padding: 7px 10px; color: var(--muted); background: var(--surface); font-size: 12px; border-radius: 0 6px 6px 0; margin-top: 9px; }
      .sales-visual .section { padding: 14px 0; border-top: 1px solid var(--line); }
      .sales-visual .opt { display: flex; width: 100%; min-height: 42px; text-align: left; justify-content: flex-start; border: 0; border-bottom: 1px solid var(--line-soft); padding: 10px 6px; white-space: normal; font-size: 13px; }
      .sales-visual .opt svg:last-child { margin-left: auto; color: var(--muted); }
      .sales-visual .opt>svg:first-child { margin-left: 0; }
      .sales-visual .empty { margin: auto; padding: 26px 14px; color: var(--muted); text-align: center; }
      .sales-visual .empty button { margin: 10px auto 0; }
      .sales-visual .fine { font-size: 12px; color: var(--quiet); line-height: 1.7; }
      .sales-visual .rin { display: none; }
      .sales-visual .mob, .sales-visual .narrow { display: none; }
      .sales-visual .scrim { display: none; }
      @media(max-width:1200px) {
        .sales-visual .container { grid-template-columns: var(--left, 246px) minmax(0, 1fr) 292px; gap: 0; padding: 0; }
        .sales-visual .container.hideR { grid-template-columns: var(--left, 246px) minmax(0, 1fr); }
        .sales-visual .top { padding: 0 11px; gap: 8px; }
        .sales-visual .top .tabs { gap: 11px; }
        .sales-visual .v-flow { padding: 11px 15px; gap: 12px; }
        .sales-visual .inputArea { padding-inline: 14px; }
        .sales-visual .chatTop { padding: 12px 15px 0; }
        .sales-visual .rs { padding: 10px; }
        .sales-visual .person { padding: 10px; }
        .sales-visual .card { padding: 12px; }
        .sales-visual .wide { display: none; }
        .sales-visual .bubble { font-size: 13.5px; }
      }
      @media(max-height:820px) {
        .sales-visual .v-flow { gap: 10px; padding-block: 9px; }
        .sales-visual .person { padding-block: 9px; }
        .sales-visual .card { padding: 12px; }
        .sales-visual .chatTop { padding-top: 10px; }
        .sales-visual .inputArea { padding-bottom: 10px; }
        .sales-visual .box textarea { min-height: 45px; padding-top: 9px; }
        .sales-visual .callout { padding-block: 9px; }
      }
      @media(max-width:1160px) {
        .sales-visual .container, .sales-visual .container.hideR { grid-template-columns: 248px minmax(0, 1fr); }
        .sales-visual aside.col { display: none; }
        .sales-visual .container.showR aside.col { display: flex; position: absolute; inset: 8px 8px 8px auto; width: min(354px, 92%); z-index: 8; box-shadow: var(--ui-shadow-popover, 0 22px 54px -18px rgba(20, 22, 26, .24)); }
        .sales-visual .narrow { display: inline-flex; }
        .sales-visual .sash, .sales-visual .top .sep { display: none; }
        .sales-visual .container.showR .scrim { display: block; position: absolute; inset: 0; z-index: 6; background: var(--ui-scrim); }
        .sales-visual .top .controls { gap: 2px; }
      }
      @media(max-width:810px) {
        .sales-visual .top .tabs { display: none; }
        .sales-visual .rin { display: inline-flex; }
        .sales-visual .box .composeFoot .ico { width: 27px; }
        .sales-visual .composeFoot small { font-size: 11px; }
        .sales-visual .person { padding-block: 13px; }
        .sales-visual .controls { gap: 2px; }
      }
      @media(max-width:745px) {
        .sales-visual .container, .sales-visual .container.hideR { grid-template-columns: minmax(0,1fr); padding: 0; gap: 0; }
        .sales-visual .col { border-radius: 0; }
        .sales-visual .customers { display: none; }
        .sales-visual .container.showL .customers { display: flex; position: absolute; inset: 4px auto 4px 4px; z-index: 8; width: min(340px,92%); box-shadow: var(--ui-shadow-popover, 0 22px 54px -18px rgba(20, 22, 26, .24)); }
        .sales-visual .container.showL .scrim { display: block; position: absolute; inset: 0; z-index: 5; background: var(--ui-scrim); }
        .sales-visual .mob { display: inline-flex; }
        .sales-visual .desk { display: none!important; }
        .sales-visual .top { gap: 6px; min-height: 43px; padding: 0 10px; }
        .sales-visual .top .ico { width: 31px; min-height: 32px; }
        .sales-visual .brand { font-size: 13px; }
        .sales-visual .chatTop { padding: 12px 13px 0; }
        .sales-visual .chatTop h1 { font-size: 15px; }
        .sales-visual .chatTop .meta { gap: 5px!important; flex-wrap: wrap; font-size: 11.5px!important; }
        .sales-visual .chatTop .tabs { height: 35px; }
        .sales-visual .chatTop .name { gap: 6px; }
        .sales-visual .chatTop .ico { width: 27px; }
        .sales-visual .chatTop .name .pill { padding-inline: 4px; }
        .sales-visual .ctaNext { border: 1px solid var(--blue-stroke); background: var(--blue-soft); display: flex; justify-content: flex-start; width: 100%; padding: 7px 9px; font-size: 12px; color: var(--focus); margin-top: 9px; white-space: normal; text-align: left; }
      ` : `

      /* 本人待核对。只占用工作区顶端，不覆盖到期提醒、客户队列或编辑框。 */
      .sales-visual .cohort-review {
        flex: none; margin: 12px 15px; overflow: hidden; border: 1px solid var(--blue-stroke);
        border-radius: 11px; background: var(--bg); color: var(--heading); font-size: 13px;
      }
      .sales-visual .cohort-review.compact { margin-block: 8px; }
      .cohort-review :is(.review-head,.review-title,.review-actions,.review-person,.review-foot,.review-link,.review-message,.review-foot>span) {
        display: flex; align-items: center; gap: 8px;
      }
      .cohort-review .review-head { min-height: 42px; padding: 5px 17px; flex-wrap: wrap; gap: 5px 15px; background: linear-gradient(100deg,var(--blue-soft),var(--bg)); }
      .cohort-review:not(.compact) .review-head { border-bottom: 1px solid var(--line); }
      .cohort-review .review-title { font-weight: 650; font-size: 15px; white-space: nowrap; }
      .cohort-review :is(.review-title>svg,.review-note,.review-message>svg,.review-link) { color: var(--focus); }
      .cohort-review .review-count { font-size: 13px; color: var(--focus); background: var(--blue-soft); padding: 1px 9px; border-radius: 6px; }
      .cohort-review :is(.review-meta,.review-foot,.review-note) { font-size: 12px; }
      .cohort-review :is(.review-meta,.review-foot,.review-message,.review-text>span) { color: var(--quiet); }
      .cohort-review .review-actions { margin-left: auto; gap: 3px; }
      .cohort-review .review-action { gap: 5px; border: none; background: transparent; color: var(--focus); padding: 5px 7px; font-size: 12.5px; }
      .cohort-review .review-actions button { color: var(--quiet); }
      .cohort-review .review-items { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); max-height: min(30vh,294px); overflow: auto; scrollbar-width: thin; }
      .cohort-review button.review-person {
        position: relative; gap: 11px; justify-content: flex-start; text-align: left; color: inherit;
        border: 0; border-radius: 0; min-width: 0; padding: 11px 16px; white-space: normal; font-weight: 400;
      }
      .sales-visual .cohort-review button:hover { color: var(--focus); background: var(--blue-soft); }
      .sales-visual .cohort-review button:focus-visible { outline-offset: -2px; }
      .cohort-review .review-person:nth-child(n+4) { border-top: 1px solid var(--line); }
      .cohort-review .review-person:not(:nth-child(3n+1))::before { content: ''; position: absolute; left: 0; top: 14px; bottom: 14px; width: 1px; background: var(--line-strong); }
      .cohort-review .review-text { flex: 1; min-width: 0; }
      .cohort-review .review-text strong { display: block; font-size: 14px; line-height: 21px; font-weight: 620; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .cohort-review .review-text>span { display: block; font-size: 12.5px; line-height: 20px; margin-top: 2px; }
      .cohort-review .review-avatar { display: grid; flex: none; width: 34px; height: 34px; place-items: center; color: var(--focus); background: var(--blue-soft); font-size: 14px; font-weight: 600; border-radius: 10px; }
      .cohort-review .review-link { flex: none; gap: 2px; font-size: 12.5px; }
      .cohort-review .review-foot { justify-content: space-between; padding: 3px 16px 4px; min-height: 34px; border-top: 1px solid var(--line); background: var(--surface); }
      .cohort-review .review-message { padding: 10px 17px; }
      .cohort-review svg { flex: none; }
      @media(max-width:1100px) {
        .cohort-review button.review-person { padding: 9px 10px; gap: 7px; }
        .cohort-review .review-avatar { display: none; }
      }
      @media(max-height:770px), (max-width:900px) {
        .sales-visual .cohort-review { margin: 6px 10px; }
        .cohort-review .review-head { min-height: 35px; padding: 2px 10px; }
        .cohort-review button.review-person { padding-block: 7px; }
        .cohort-review .review-foot { padding: 0 10px; min-height: 29px; }
      }
      @media(max-width:900px) {
        .cohort-review .review-items { grid-template-columns: 1fr; max-height: min(24vh,180px); }
        .cohort-review .review-person::before { display: none; }
        .cohort-review .review-person + .review-person { border-top: 1px solid var(--line); }
        .cohort-review .review-text { display: flex; flex-wrap: wrap; column-gap: 10px; }
        .cohort-review .review-text strong { max-width: 100%; }
        .cohort-review .review-meta { order: 3; }
        .cohort-review .review-note { display: none; }
      }
      @media(max-width:600px), (max-height:610px) {
        .cohort-review .review-title { font-size: 13px; gap: 4px; }
        .cohort-review .review-head { gap: 2px 4px; }
        .cohort-review .review-action { padding-inline: 3px; }
        .cohort-review .review-items { max-height: 18vh; }
        .cohort-review .review-foot { font-size: 11px; }
        .cohort-review .review-actions button svg, .cohort-review .review-foot svg { display: none; }
      }

      /* 通话补录 */
      dialog.call-edit { box-sizing:border-box; width:min(430px,94vw); max-height:85dvh; margin:auto; padding:18px; overflow:auto; border:1px solid var(--line,ButtonBorder); border-radius:14px; color:var(--ink,CanvasText); background:var(--bg,Canvas); font:14px/1.55 system-ui,sans-serif; overflow-wrap:anywhere; }
      dialog.call-edit::backdrop { background:var(--ui-backdrop,rgba(0,0,0,.3)); }
      .call-form:not([hidden]) { display:grid; grid-template-columns:minmax(0,1fr); gap:9px; }
      .call-edit>.call-line { margin-bottom:12px; justify-content:space-between; }
      .call-line:not([hidden]) { display:flex; gap:7px; align-items:center; flex-wrap:wrap; }
      .call-edit :is(select,input,textarea,audio) { box-sizing:border-box; width:100%; min-width:0; }
      .call-edit :is(select,input,textarea,button),.call-line button,.call-drop { color:inherit; font:inherit; border:1px solid var(--line,ButtonBorder); border-radius:8px; padding:7px 9px; background:var(--bg,Canvas); }
      .call-edit button,.call-line button,.call-drop { font-size:13px; color:var(--blue,LinkText); cursor:pointer; white-space:normal; overflow-wrap:anywhere; }
      .call-edit button.primary { background:var(--blue,LinkText); color:var(--ui-on-accent,Canvas); }
      .call-edit :is([role=alert],[data-warn=true]) { color:var(--red,MarkText); }
      .call-edit button:disabled { opacity:.6; }
      .call-drop { box-sizing:border-box; display:block; border-style:dashed; margin-block:4px; width:100%; max-width:100%; background:var(--blue-soft,ButtonFace); text-align:center; }
      .call-line .call-drop { width:auto; }
      @media(pointer:coarse){ .call-edit button,.call-line button,.call-drop { min-height:40px; } .call-edit :is(input,select,textarea) { font-size:16px; } }
      .sales-visual .call-gap { min-height:16px; flex:none; align-self:center; padding:0 12px; margin-block:-8px; font-size:11px; opacity:0; color:var(--blue); border:0; background:var(--bg); z-index:1; border-radius:6px; }
      .sales-visual .call-gap:is(:hover,:focus-visible,[data-drag]),.sales-visual .call-drop[data-drag] { opacity:1; background:var(--blue-soft); }
      .sales-visual .call-position { align-self:stretch; overflow-wrap:anywhere; }
      .sales-visual .call-position .call-line { justify-content:center; }
      @media(pointer:coarse){.sales-visual .call-gap { opacity:1; min-height:32px; margin-block:-4px; }}

      .sales-visual {
        font-size: 13px; line-height: 1.54; background: var(--bg); color: var(--ink);
        font-variant-numeric: tabular-nums; -webkit-font-smoothing: antialiased;
        display: flex; flex-direction: column; flex: 1; min-height: 0; position: relative;
      }
      /* Keep the action surface compact; details and historical tools open on demand. */
      .sales-visual .v-title { background: none; border: 0; padding: 0; min-height: 0; text-align: left; color: var(--ink); }
      .sales-visual .v-title:hover { color: var(--focus); }
      .sales-visual .v-title.v-truncate { justify-content: flex-start; overflow: hidden; }
      .sales-visual .stepNode { padding: 0; }
      .sales-visual .v-no-time { margin: auto; z-index: 1; border-inline: 12px solid var(--bg); background: var(--bg); color: var(--muted); font-size: 12px; }
      .sales-visual .v-resume { padding: 4px 18px; border-bottom: 1px solid var(--line); }
      .sales-visual .v-account { max-width: 180px; }
      .sales-visual .v-next { width: 100%; padding: 10px; }
      .sales-visual .v-empty { grid-column: 2 / -1; }
      .sales-visual .v-more { position: relative; }
      .sales-visual .v-more > summary { text-align: center; width: 29px; height: 28px; list-style: none; display: grid; place-items: center; border-radius: 7px; cursor: pointer; }
      .sales-visual .v-more > summary::-webkit-details-marker { display: none; }
      .sales-visual .v-more[open] > summary, .sales-visual .v-more > summary:hover { background: var(--surface-hover); }
      .sales-visual .v-menu { z-index: 12; position: absolute; width: min(350px, 87vw); background: var(--bg); right: 0; top: 34px; border: 1px solid var(--line-strong); border-radius: 10px; padding: 8px 12px; max-height: 60dvh; overflow: auto; box-shadow: var(--menu-shadow); }
      .sales-visual .v-menu .sales-ctx-strip { margin: 6px 0; }
      .sales-visual .v-menu .sales-tag-pills, .sales-visual .v-menu details { margin: 9px 0; }
      .sales-visual .v-menu .sales-quick-chips { flex-wrap: wrap; }
      .sales-visual .v-more .opt { gap: 8px; }
      .sales-visual .v-more .opt > svg:first-child { margin-left: 0; }
      .sales-visual .v-transcript-open { padding: 0; min-height: 20px; font-size: 12px; }
      .sales-visual .v-fact-origin { display: grid; gap: 4px; padding: 10px; border: 1px solid var(--line); background: var(--surface); border-radius: 9px; }
      .sales-visual .v-fact-origin b { font-size: 14px; overflow-wrap: anywhere; }
      .sales-visual .v-pop { margin-top: 12px; display: grid; gap: 12px; overflow-wrap: anywhere; }
      .sales-visual .sales-modal-box { font-size: 13px; }
      .sales-visual .v-new-plan { min-height: 21px; height: 21px; gap: 2px; padding: 0 5px; font-size: 11.5px; font-weight: 500;
        background: var(--blue-soft); border: 1px solid var(--blue-stroke); color: var(--focus); border-radius: 6px; }
      .sales-visual .v-new-plan svg { width: 13px; height: 13px; }
      .sales-visual .v-new-plan:hover { background: var(--blue); color: var(--ui-on-accent); }
      .sales-visual .v-plan-overlap { padding: 8px 10px; margin: 0; background: var(--orange-soft, var(--surface)); border-radius: 8px; display: grid; gap: 6px; font-size: 12px; color: var(--warn); }
      .sales-visual .v-plan-overlap button { padding: 1px 6px; min-height: 24px; }
      .sales-visual .v-plan-advice { border-radius: 8px; background: var(--blue-soft); padding: 8px 10px; margin-top: 8px; overflow-wrap: anywhere; }
      .sales-visual .v-plan-advice small { display: block; margin-top: 5px; }
      .sales-visual .v-review-link { max-width: 100%; min-height: 24px; }
      .sales-visual .v-saved-plan { max-width: 100%; color: var(--ok); }
      .sales-visual .v-agenda-open { display: grid; place-items: center; }
      .sales-visual .v-agenda-open button.txt { min-height: 20px; padding: 0; }
      .sales-visual .v-source-note { display: block; max-width: 100%; margin-top: 2px; }
      .sales-visual .sales-plan-panel { padding: 0; border: 0; background: none; }
      .sales-visual .v-groups { flex-shrink: 0; }
      .sales-visual .v-flow { flex-basis: 0; }
      .sales-visual .v-flow .sales-plan-warn { margin: 4px 0; }
      .sales-visual .v-coach-content:not([hidden]) { display: grid; min-width: 0; gap: 10px; }
      .sales-visual .v-coach-content[hidden] { display: none; }
      .sales-visual aside > .tabs[role=tablist] { justify-content: flex-start; gap: 22px; }
      .sales-visual aside > .tabs > button.narrow { margin-left: auto; }
      .sales-visual .v-archive-link { display:inline-flex; align-items:center; gap:4px; padding:2px 6px; min-height:26px; border:0; font-size:12px; color:var(--focus); background:none; text-decoration:none; white-space:nowrap; }
      .sales-visual .v-archive-link svg { width:14px; height:14px; }
      .sales-visual .v-archive-link:hover { background:var(--blue-soft); border-radius:6px; }
      .sales-visual .v-archive-issue { color:var(--warn); }
      .sales-visual .v-archive-message { margin:16px 0; overflow-wrap:anywhere; }
      .sales-modal-box[data-variant=archive] { width:min(410px,calc(100vw - 24px)); }
      @media (max-width: 800px) {
        .sales-visual .v-archive-label,.sales-visual .v-archive-link svg:last-child:not(:only-child) { display:none; }
      }
      .sales-visual .v-people { overflow-anchor: none; }
      .sales-visual .v-outside { padding: 8px 12px; color: var(--muted); background: var(--surface); display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
      .sales-visual .v-only-filter { margin-left: 0; }
      .sales-visual .v-people .rowTime { flex-shrink: 0; }
      @media(max-width:745px) {
        .sales-visual .v-empty { grid-column: 1; }
        .sales-visual .v-menu { right: -4px; }
      }
      :where(.sales-visual) * { box-sizing: border-box; }
      :where(.sales-visual) h1, :where(.sales-visual) h2, :where(.sales-visual) h3, :where(.sales-visual) p { margin: 0; }
      :where(.sales-visual) button, :where(.sales-visual) input, :where(.sales-visual) textarea, :where(.sales-visual) select { font: inherit; color: inherit; background: transparent; border: 0; border-radius: 7px; min-width: 0; }
      :where(.sales-visual) input, :where(.sales-visual) textarea, :where(.sales-visual) select { max-width: 100%; }
      :where(.sales-visual) button, :where(.sales-visual) select, :where(.sales-visual) summary { cursor: pointer; }
      :where(.sales-visual) button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; white-space: nowrap; min-height: 28px; padding: 3px 9px; font-size: 12px; font-weight: 500; border: 1px solid var(--line-strong); background: var(--bg); }
      :where(.sales-visual) button:hover { background: var(--surface-hover); }
      :where(.sales-visual) button:active { transform: translateY(1px); }
      :where(.sales-visual) button:disabled { opacity: .48; cursor: default; transform: none; }
      .sales-visual button:focus-visible, .sales-visual input:focus-visible, .sales-visual textarea:focus-visible, .sales-visual summary:focus-visible, .sales-visual select:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
      :where(.sales-visual) svg { width: 16px; height: 16px; flex: none; stroke-width: 1.75; }
      :where(.sales-visual) b, :where(.sales-visual) h1, :where(.sales-visual) h2, :where(.sales-visual) h3, :where(.sales-visual) strong { font-weight: 600; }
      :where(.sales-visual) small, .sales-visual .minor { font-size: 12px; color: var(--muted); }
      .sales-visual .minor, :where(.sales-visual) strong, .sales-visual .break { overflow-wrap: anywhere; }
      :where(.sales-visual) h1 { font-size: 17px; line-height: 1.45; }
      :where(.sales-visual) h2 { font-size: 14px; }
      :where(.sales-visual) h3 { font-size: 13px; }
      .sales-visual .mono { font-family: ui-monospace,Consolas,monospace; font-size: 11px; }
      .sales-visual .row, .sales-visual .line, .sales-visual .controls, .sales-visual .top, .sales-visual .tabs, .sales-visual .name, .sales-visual .composeFoot, .sales-visual .file, .sales-visual .avatar { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .sales-visual .line { justify-content: space-between; }
      .sales-visual .grow { flex: 1; min-width: 0; }
      .sales-visual .push { margin-left: auto; }
      .sales-visual .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
      .sales-visual .wrap { flex-wrap: wrap; }
      .sales-visual .quiet { color: var(--muted); }
      .sales-visual .blue { color: var(--focus); }
      .sales-visual .good { color: var(--ok); }
      .sales-visual .red { color: var(--err); }
      .sales-visual .orange { color: var(--warn); }
      .sales-visual .primary { background: var(--cta-bg); color: var(--cta-fg); border-color: transparent; }
      .sales-visual .primary:hover { background: var(--cta-bg); opacity: .86; }
      .sales-visual .plain, .sales-visual .ico, .sales-visual .txt { background: none; border-color: transparent; }
      .sales-visual .ico { width: 29px; padding: 0; flex: none; }
      .sales-visual .txt { padding: 2px 4px; color: var(--focus); min-height: 24px; }
      .sales-visual .dot { height: 7px; width: 7px; display: inline-block; flex: none; background: var(--green); border-radius: 50%; }
      .sales-visual .sep { height: 16px; border-left: 1px solid var(--line-strong); margin: 0 5px; }
      .sales-visual .pill { display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; white-space: nowrap; font-size: 11.5px; font-weight: 500; line-height: 17px; border: 1px solid var(--line); border-radius: 5px; background: var(--surface); color: var(--quiet); }
      .sales-visual .pill svg { width: 12px; height: 12px; }
      .sales-visual .pill.blue { background: var(--blue-soft); color: var(--focus); border-color: var(--blue-stroke); }
      .sales-visual .pill.green { background: var(--green-soft); color: var(--ok); border-color: var(--green-stroke); }
      .sales-visual .pill.red { background: var(--red-soft); color: var(--err); border-color: var(--red-stroke); }
      .sales-visual .pill.purple { background: var(--purple-soft); color: var(--purple); border-color: var(--purple-stroke); }
      .sales-visual .pill.orange { background: var(--orange-soft); color: var(--warn); border-color: var(--orange-stroke); }
      .sales-visual .pill.gold { background: var(--gold-soft); color: var(--gold); border-color: var(--gold-stroke); }
      .sales-visual .top { min-height: 48px; padding: 0 19px; border-bottom: 1px solid var(--line); gap: 12px; }
      .sales-visual .brand { font-size: 14px; letter-spacing: .2px; white-space: nowrap; }
      .sales-visual .top .controls { gap: 6px; }
      .sales-visual .top .tabs { height: 47px; }
      .sales-visual .tabs { gap: 15px; flex: none; }
      .sales-visual .tabs button { background: none; position: relative; font-size: 13px; align-self: stretch; color: var(--muted); border: 0; border-radius: 0; padding: 0 5px; min-height: 32px; }
      .sales-visual .tabs button.on { color: var(--ink); font-weight: 600; }
      .sales-visual .tabs button.on:after { position: absolute; content: ""; height: 2px; bottom: -1px; left: 3px; right: 3px; background: var(--ink); border-radius: 2px; }
      .sales-visual .tabs button:not(.on):hover { color: var(--ink); }
      .sales-visual .container { display: grid; min-height: 0; flex: 1; grid-template-columns: var(--left,296px) minmax(0,1fr); position: relative; }
      .sales-visual .container.hideR { grid-template-columns: var(--left,296px) minmax(0,1fr); }
      .sales-visual .hideR aside { display: none; }
      .sales-visual .v-list-tools { display: flex; align-items: center; gap: 6px; margin-bottom: 10px; }
      .sales-visual .v-list-tools select { flex: 1; height: 28px; padding: 0 8px; border: 1px solid var(--line-strong); border-radius: 7px; background: var(--bg); font-size: 12px; color: var(--ink); }
      .sales-visual .v-exposed-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
      .sales-visual .v-exposed-chip { display: inline-flex; align-items: center; gap: 4px; min-height: 26px; padding: 2px 8px; border-radius: 6px; border: 1px solid var(--line-strong); background: var(--surface); font-size: 12px; color: var(--heading); }
      .sales-visual .v-exposed-chip:hover { background: var(--surface-hover); border-color: var(--blue-stroke); }
      .sales-visual .v-exposed-chip strong { font-weight: 600; }
      .sales-visual .v-quick-bar { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 8px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface); }
      .sales-visual .v-quick-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .sales-visual .v-deals-stack { display: flex; flex-direction: column; gap: 12px; padding: 16px 22px; }
      .sales-visual .v-deals-summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
      .sales-visual .v-deals-summary div { display: flex; flex-direction: column; gap: 2px; }
      .sales-visual .v-deals-summary small { font-size: 11.5px; color: var(--muted); }
      .sales-visual .v-deals-summary strong { font-size: 15px; color: var(--heading); }
      .sales-visual .v-deal-item { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 11px 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--bg); }
      .sales-visual .v-deal-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
      .sales-visual .v-deal-side { display: flex; align-items: center; gap: 10px; flex: none; }
      .sales-visual .v-profile-tab { padding: 16px 22px; display: flex; flex-direction: column; gap: 14px; }
      .sales-visual .v-transfer-list { display: flex; flex-direction: column; gap: 8px; }
      .sales-visual .v-transfer-card { padding: 10px 12px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface); display: flex; flex-direction: column; gap: 6px; }
      .sales-visual .col { display: flex; flex-direction: column; min-height: 0; min-width: 0; background: var(--bg); position: relative; }
      .sales-visual .scroll { overflow-y: auto; min-height: 0; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent; flex: 1; }
      .sales-visual .customers { border-right: 1px solid var(--line); }
      .sales-visual .leftTop { padding: 14px 13px 0; border-bottom: 1px solid var(--line); }
      .sales-visual .seg { display: flex; padding: 3px; background: var(--well); border: 1px solid var(--line); border-radius: 8px; gap: 2px; margin-bottom: 12px; }
      .sales-visual .seg button { border: 0; flex: 1; background: none; color: var(--muted); line-height: 18px; min-height: 25px; padding: 2px 6px; }
      .sales-visual .seg .on { background: var(--pill-active-bg); color: var(--ink); box-shadow: var(--pill-active-shadow); font-weight: 600; }
      .sales-visual .search { border: 1px solid var(--line-strong); height: 32px; font-size: 12px; color: var(--muted); padding: 0 9px; border-radius: 7px; gap: 6px; }
      .sales-visual .search:focus-within { border-color: var(--blue); }
      .sales-visual .search input { flex: 1; outline: none; color: var(--ink); width: 100%; }
      .sales-visual .search kbd { font: 11px inherit; color: var(--muted); white-space: nowrap; font-size: 10px; }
      .sales-visual .leftTop .tabs { height: 40px; gap: 0; justify-content: space-between; }
      .sales-visual .leftTop .tabs button { font-size: 12px; padding: 0 3px; }
      .sales-visual .person { display: flex; align-items: flex-start; white-space: normal; padding: 14px; border: 0; border-radius: 0; border-bottom: 1px solid var(--line-soft); width: 100%; gap: 10px; text-align: left; }
      .sales-visual .person.on { background: var(--blue-soft); box-shadow: inset 3px 0 var(--blue); }
      .sales-visual .person .name { gap: 6px; }
      .sales-visual .person b { font-size: 13px; }
      .sales-visual .person .detail { font-weight: 400; margin: 3px 0; color: var(--heading); }
      .sales-visual .person small { font-size: 11.5px; font-weight: 400; }
      .sales-visual .avatar { height: 31px; width: 31px; border-radius: 9px; background: var(--well); color: var(--muted); justify-content: center; flex: none; font-size: 13px; font-weight: 600; }
      .sales-visual .on .avatar { background: var(--blue-soft); color: var(--focus); }
      .sales-visual .afoot { border-top: 1px solid var(--line); padding: 7px 13px; font-size: 12px; color: var(--muted); }
      .sales-visual .sash { position: absolute; top: 0; bottom: 0; width: 7px; cursor: col-resize; touch-action: none; z-index: 2; }
      .sales-visual .sash:hover { background: var(--blue-soft); }
      .sales-visual .customers .sash { right: -4px; }
      .sales-visual aside .sash { left: -4px; }
      .sales-visual .chatTop { padding: 16px 21px 0; border-bottom: 1px solid var(--line); }
      .sales-visual .chatTop .row.meta { margin-top: 4px; font-size: 12px; color: var(--muted); gap: 8px; }
      .sales-visual .chatTop .tabs { height: 39px; margin-top: 5px; }
      .sales-visual .chatTop .tabs button { font-size: 12px; padding: 0 2px; }
      .sales-visual .chatTop .tabs button.on:after, .sales-visual aside .tabs .on:after { background: var(--blue); left: 0; right: 0; }
      .sales-visual .chatTop .tabs button.on { color: var(--focus); }
      .sales-visual .chatTop .name { gap: 8px; }
      .sales-visual .chatTop .line { gap: 5px; }
      .sales-visual .chatTop h1 { letter-spacing: -.2px; }
      .sales-visual .v-flow { padding: 12px 22px 16px; display: flex; flex-direction: column; gap: 15px; }
      .sales-visual .v-flow>* { flex: none; }
      .sales-visual .v-latest-day { display: flex; flex-direction: column; min-height: 100%; gap: inherit; }
      .sales-visual .v-latest-day>* { flex: none; }
      .sales-visual .dater { margin: 2px 0; display: flex; align-items: center; justify-content: center; font-size: 11.5px; color: var(--muted); gap: 12px; }
      .sales-visual .dater:before, .sales-visual .dater:after { content: ""; height: 1px; background: var(--line-soft); flex: 1; }
      .sales-visual .entry { display: flex; gap: 9px; align-items: flex-start; }
      .sales-visual .entry.mine { flex-direction: row-reverse; }
      .sales-visual .entry .avatar { border: 1px solid var(--line); background: var(--surface); }
      .sales-visual .mine .avatar { background: var(--blue-soft); color: var(--focus); border-color: var(--blue-stroke); }
      .sales-visual .words { max-width: 82%; }
      .sales-visual .who { font-size: 11.5px; color: var(--muted); display: flex; align-items: center; gap: 8px; min-height: 18px; margin-bottom: 4px; }
      .sales-visual .mine .who { justify-content: flex-end; }
      .sales-visual .who .txt { font-size: 11.5px; padding: 0 1px; min-height: 18px; color: var(--muted); }
      .sales-visual .who .txt:hover { color: var(--focus); }
      .sales-visual .bubble { padding: 9px 13px; color: var(--heading); font-size: 14px; line-height: 1.65; border: 1px solid var(--line); background: var(--surface); border-radius: 2px 10px 10px 10px; overflow-wrap: anywhere; white-space: pre-line; }
      .sales-visual .mine .bubble { border-color: var(--blue-stroke); background: var(--blue-soft); border-radius: 10px 2px 10px 10px; }
      .sales-visual .callout { width: min(90%,465px); margin: 1px auto; border: 1px solid var(--line); padding: 11px 13px; border-radius: 10px; background: var(--bg); }
      .sales-visual .sound { height: 23px; display: flex; align-items: center; gap: 2px; overflow: hidden; max-width: 170px; padding: 0 4px; }
      .sales-visual .sound i { flex: 1; min-width: 1px; border-radius: 2px; background: var(--blue); opacity: .63; }
      .sales-visual .callout summary { display: flex; align-items: center; gap: 7px; list-style: none; font-size: 12px; }
      .sales-visual .callout summary::marker { content: ""; }
      .sales-visual .callout summary>svg { color: var(--blue); }
      .sales-visual .callout .minor { margin-top: 7px; }
      .sales-visual .callout[open] .trans { margin-top: 9px; padding-top: 8px; border-top: 1px solid var(--line); }
      .sales-visual .internal { margin: 0 25px; background: var(--surface); padding: 9px 13px; border-left: 2px solid var(--line-strong); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
      .sales-visual .internal svg { width: 14px; }
      .sales-visual .inputArea { padding: 4px 19px 15px; }
      .sales-visual .quick { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin: 6px 0 9px; }
      .sales-visual .quick button { font-size: 12px; min-height: 25px; padding: 2px 8px; color: var(--quiet); border-color: var(--line); }
      .sales-visual .quick button.on { background: var(--blue-soft); color: var(--focus); border-color: var(--blue-stroke); }
      .sales-visual .box { border: 1px solid var(--line-strong); border-radius: 12px; box-shadow: var(--composer-shadow); background: var(--bg); }
      .sales-visual .box:focus-within { border-color: var(--blue); box-shadow: 0 0 0 3px var(--blue-soft); }
      .sales-visual .box textarea { display: block; width: 100%; min-height: 54px; max-height: 104px; resize: none; padding: 12px 14px 4px; outline: none; line-height: 1.55; font-size: 14px; }
      .sales-visual .composeFoot { padding: 7px 10px 9px; gap: 3px; flex-wrap: wrap; }
      .sales-visual .composeFoot small { margin-left: 6px; font-size: 11.5px; gap: 4px; }
      .sales-visual .composeFoot small svg { width: 13px; }
      .sales-visual .composeFoot .primary { min-height: 31px; padding-inline: 14px; }
      .sales-visual .composeFoot .ico { color: var(--quiet); width: 30px; }
      .sales-visual .attRow { padding: 7px 9px 0; display: flex; gap: 6px; overflow: auto; }
      .sales-visual .attRow:empty { display: none; }
      .sales-visual .file { border: 1px solid var(--line); border-radius: 7px; font-size: 12px; padding: 3px 5px; max-width: 240px; flex: none; gap: 4px; }
      .sales-visual .file .ico { min-height: 23px; width: 24px; }
      .sales-visual .file img { width: 26px; height: 26px; object-fit: cover; border-radius: 4px; }
      .sales-visual .file .txt { min-width: 0; display: block; }
      .sales-visual .ropad { padding: 14px 19px; border-top: 1px solid var(--line); color: var(--muted); background: var(--surface); font-size: 12px; }
      .sales-visual .overlayDrop { position: absolute; inset: 0; pointer-events: none; background: var(--blue-soft); backdrop-filter: blur(5px); border: 2px dashed var(--blue); display: grid; place-items: center; z-index: 5; }
      .sales-visual .overlayDrop b { background: var(--bg); font-size: 15px; padding: 16px 22px; border-radius: 12px; }
      .sales-visual .v-groups { height: 40px; justify-content: space-between; padding: 0 13px; border-bottom: 1px solid var(--line); gap: 4px; }
      .sales-visual .v-groups button { flex: 1; font-size: 12.5px; padding: 0 4px; }
      .sales-visual .v-customer-sort { flex: none; padding: 2px 13px; font-size: 12px; color: var(--muted); border-bottom: 1px solid var(--line-soft); }
      .sales-visual .v-customer-sort select { color: var(--ink); background: var(--bg); height: 28px; text-align: right; }
      .sales-visual .person .v-entered { margin-top: 4px; gap: 6px; font-variant-numeric: tabular-nums; }
      .sales-visual .person .v-entered .pill { font-size: 10.5px; line-height: 15px; padding: 0 6px; border-radius: 999px; }
      .sales-visual .person .v-person-body { display: flex; flex-direction: column; min-width: 0; }
      .sales-visual .person .name { gap: 6px; align-items: center; }
      .sales-visual .person .name .pill { flex: none; }
      .sales-visual .person .v-row-left { min-width: 0; flex: 1; gap: 4px; }
      .sales-visual .person .v-added { white-space: nowrap; flex: none; color: var(--muted); }
      .sales-visual .person .v-owner { color: var(--muted); }
      .sales-visual .person .v-row-badges { flex: none; gap: 5px; }
      .sales-visual .person .v-flag { font-size: 10.5px; font-weight: 600; white-space: nowrap; }
      .sales-visual .person .v-ro-tag { display: inline-flex; align-items: center; gap: 2px; font-size: 10.5px; color: var(--muted); flex: none; white-space: nowrap; }
      .sales-visual .person .v-ro-tag svg { width: 11px; height: 11px; }
      .sales-visual .ctaNext { display: none; }
      .sales-visual .person .name b { font-size: 13.5px; }
      .sales-visual .alert { color: var(--err); }
      .sales-visual aside { border-left: 1px solid var(--line); }
      .sales-visual aside .tabs { padding: 0 16px; height: 47px; justify-content: space-between; gap: 8px; border-bottom: 1px solid var(--line); }
      .sales-visual aside .tabs button.on { color: var(--focus); }
      .sales-visual .rs { background: var(--surface); padding: 12px; }
      .sales-visual .card, .sales-visual .item { border: 1px solid var(--line); border-radius: 10px; background: var(--bg); padding: 14px; margin-bottom: 11px; }
      .sales-visual .card:last-child { margin: 0; }
      .sales-visual .card p { font-size: 13px; line-height: 1.65; margin: 9px 0; white-space: pre-line; overflow-wrap: anywhere; }
      .sales-visual .txt.sm { font-size: 11.5px; }
      .sales-visual .quote { border-left: 2px solid var(--blue-stroke); padding: 7px 10px; color: var(--muted); background: var(--surface); font-size: 12px; border-radius: 0 6px 6px 0; margin-top: 9px; }
      .sales-visual .section { padding: 14px 0; border-top: 1px solid var(--line); }
      .sales-visual .opt { display: flex; width: 100%; min-height: 42px; text-align: left; justify-content: flex-start; border: 0; border-bottom: 1px solid var(--line-soft); padding: 10px 6px; white-space: normal; font-size: 13px; }
      .sales-visual .opt svg:last-child { margin-left: auto; color: var(--muted); }
      .sales-visual .opt>svg:first-child { margin-left: 0; }
      .sales-visual .empty { margin: auto; padding: 26px 14px; color: var(--muted); text-align: center; }
      .sales-visual .empty button { margin: 10px auto 0; }
      .sales-visual .fine { font-size: 12px; color: var(--quiet); line-height: 1.7; }
      .sales-visual .rin { display: none; }
      .sales-visual .mob, .sales-visual .narrow { display: none; }
      .sales-visual .scrim { display: none; }
      @media(max-width:1250px) {
        .sales-visual .container { grid-template-columns: var(--left,256px) minmax(0,1fr); }
        .sales-visual .top { padding: 0 11px; gap: 8px; }
        .sales-visual .top .tabs { gap: 11px; }
        .sales-visual .v-flow { padding: 11px 15px; gap: 12px; }
        .sales-visual .inputArea { padding-inline: 14px; }
        .sales-visual .chatTop { padding: 12px 15px 0; }
        .sales-visual .rs { padding: 10px; }
        .sales-visual .person { padding: 12px 11px; }
        .sales-visual .card { padding: 12px; }
        .sales-visual .wide { display: none; }
        .sales-visual .bubble { font-size: 13.5px; }
      }
      @media(max-height:820px) {
        .sales-visual .v-flow { gap: 10px; padding-block: 9px; }
        .sales-visual .person { padding-block: 10px; }
        .sales-visual .card { padding: 12px; }
        .sales-visual .chatTop { padding-top: 11px; }
        .sales-visual .inputArea { padding-bottom: 11px; }
        .sales-visual .box textarea { min-height: 45px; padding-top: 9px; }
        .sales-visual .callout { padding-block: 9px; }
      }
      @media(max-width:1070px) {
        .sales-visual .container, .sales-visual .container.hideR { grid-template-columns: 252px minmax(0,1fr); }
        .sales-visual aside.col { display: none; }
        .sales-visual .container.showR aside { display: flex; position: absolute; inset: 0 0 0 auto; width: min(354px,94%); z-index: 6; }
        .sales-visual .narrow { display: inline-flex; }
        .sales-visual .sash, .sales-visual .top .sep { display: none; }
        .sales-visual .container.showR .scrim { display: block; position: absolute; inset: 0; z-index: 5; background: var(--ui-scrim); }
        .sales-visual .top .controls { gap: 2px; }
      }
      @media(max-width:810px) {
        .sales-visual .top .tabs { display: none; }
        .sales-visual .rin { display: inline-flex; }
        .sales-visual .box .composeFoot .ico { width: 27px; }
        .sales-visual .composeFoot small { font-size: 11px; }
        .sales-visual .person { padding-block: 13px; }
        .sales-visual .controls { gap: 2px; }
      }
      @media(max-width:745px) {
        .sales-visual .container, .sales-visual .container.hideR { grid-template-columns: minmax(0,1fr); }
        .sales-visual .customers { display: none; }
        .sales-visual .container.showL .customers { display: flex; position: absolute; inset: 0 auto 0 0; z-index: 6; width: min(340px,94%); }
        .sales-visual .container.showL .scrim { display: block; position: absolute; inset: 0; z-index: 5; background: var(--ui-scrim); }
        .sales-visual .mob { display: inline-flex; }
        .sales-visual .desk { display: none!important; }
        .sales-visual .top { gap: 6px; min-height: 43px; padding: 0 10px; }
        .sales-visual .top .ico { width: 31px; min-height: 32px; }
        .sales-visual .brand { font-size: 13px; }
        .sales-visual .chatTop { padding: 12px 13px 0; }
        .sales-visual .chatTop h1 { font-size: 15px; }
        .sales-visual .chatTop .meta { gap: 5px!important; flex-wrap: wrap; font-size: 11.5px!important; }
        .sales-visual .chatTop .tabs { height: 35px; }
        .sales-visual .chatTop .name { gap: 6px; }
        .sales-visual .chatTop .ico { width: 27px; }
        .sales-visual .chatTop .name .pill { padding-inline: 4px; }
        .sales-visual .ctaNext { border: 1px solid var(--blue-stroke); background: var(--blue-soft); display: flex; justify-content: flex-start; width: 100%; padding: 7px 9px; font-size: 12px; color: var(--focus); margin-top: 9px; white-space: normal; text-align: left; }
      `}
        .sales-visual .inputArea { padding: 2px 10px calc(8px + env(safe-area-inset-bottom)); }
        .sales-visual .quick { margin: 4px 0 6px; gap: 5px; }
        .sales-visual .quick button { padding: 3px 7px; font-size: 11.5px; min-height: 29px; }
        .sales-visual .composeFoot { padding: 4px 6px 6px; }
        .sales-visual .composeFoot .primary { padding-inline: 10px; }
        .sales-visual .composeFoot .ico, .sales-visual .box .composeFoot .ico { width: 31px; height: 31px; }
        .sales-visual .composeFoot small { margin-left: 1px; }
        .sales-visual .box textarea { font-size: 13px; min-height: 42px; }
        .sales-visual .avatar { width: 25px; height: 25px; font-size: 12px; border-radius: 7px; }
        .sales-visual .entry { gap: 6px; }
        .sales-visual .words { max-width: 87%; }
        .sales-visual .v-flow { padding: 10px 12px 13px; gap: 13px; }
        .sales-visual .bubble { font-size: 13.5px; padding: 7px 10px; }
        .sales-visual .callout { width: 100%; padding: 10px; }
        .sales-visual .internal { margin-inline: 0; }
        .sales-visual .sound { max-width: 85px; gap: 1px; }
        .sales-visual .person .avatar { height: 31px; width: 31px; }
        .sales-visual .who { gap: 5px; }
        .sales-visual .col aside { width: 95%; }
        .sales-visual .tabs { gap: 14px; }
        .sales-visual .chatTop .txt { font-size: 11px; }
        .sales-visual .card { border-radius: 14px; }
        .sales-visual .leftTop .tabs button { min-height: 36px; }
      }
      @media(max-height:625px) and (max-width:745px) {
        .sales-visual .top { display: none; }
        .sales-visual .meta, .sales-visual .quick, .sales-visual .ctaNext { display: none!important; }
        .sales-visual .chatTop { padding-block: 4px 0; }
        .sales-visual .chatTop .tabs { margin-top: 0; }
      }
      @media(max-width:355px) {
        .sales-visual .brand { font-size: 12px; }
        .sales-visual .top .minor { display: none; }
        .sales-visual .composeFoot small { font-size: 10px; }
        .sales-visual .composeFoot .primary { padding-inline: 8px; }
        .sales-visual .quick { gap: 4px; }
        .sales-visual .quick button { padding-inline: 6px; }
      }
      .sales-visual [hidden] { display: none!important; }
      @media(min-width:746px) {
        .sales-visual .search kbd { font-family: ui-monospace,Consolas,monospace; }
        .sales-visual .leftTop .filter { display: none; }
        .sales-visual .afoot .plain { padding-inline: 4px; }
      }
      .sales-visual .afoot .plain:first-of-type { margin-left: auto; }
      ${officeSalesFrame ? `
      .sales-visual .afoot.line { gap: 3px; padding-inline: 9px; flex-wrap: wrap; }
      .sales-visual .afoot [role="status"] { white-space: nowrap; }
      ` : ''}
      .sales-visual .card h2 { font-size: 13px; }
      .sales-visual .entry.mine .bubble { background: var(--blue-soft); }
      @media(max-width:745px) {
        .sales-visual .chatTop .tabs { height: 37px; }
        .sales-visual .quick button { min-height: 31px; }
        .sales-visual .composeFoot .ico, .sales-visual .box .composeFoot .ico { height: 34px; width: 34px; }
        .sales-visual .composeFoot .primary { min-height: 34px; }
        .sales-visual .chatTop .name { flex: 1; }
        .sales-visual .narrow.txt { padding-right: 0; }
        .sales-visual .rs { padding-bottom: 18px; }
      }
      @media(max-height:620px) and (max-width:745px) {
        .sales-visual .top { display: flex; min-height: 35px; }
      }
      .sales-visual .dial { width: var(--sz); height: var(--sz); display: inline-grid; place-items: center; position: relative; flex: none; }
      .sales-visual .dial svg { width: 100%; height: 100%; position: absolute; inset: 0; transform: rotate(-.1deg); }
      .sales-visual .dial b { font-size: calc(var(--sz)*.245); letter-spacing: -.4px; font-weight: 650; }
      .sales-visual .dprogress { border: none; background: transparent; justify-content: flex-start; gap: 10px; padding: 0 6px; text-align: left; margin-right: 10px; }
      .sales-visual .progressHead { min-height: 78px; display: grid; grid-template-columns: var(--left,286px) minmax(0,1fr) auto; align-items: stretch; border-bottom: 1px solid var(--line); padding: 0 17px 0 0; flex: none; }
      .sales-visual .progressHead .dprogress { margin: 9px 0 9px 14px; padding-right: 20px; border-right: 1px solid var(--line); border-radius: 0; }
      .sales-visual .dialLegend { display: grid; line-height: 1.45; gap: 1px; }
      .sales-visual .dialLegend span { color: var(--muted); font-size: 12px; }
      .sales-visual .dialLegend strong { font-size: 20px; line-height: 1.25; }
      .sales-visual .dialLegend em { font-style: normal; font-size: 13px; color: var(--quiet); font-weight: 500; }
      .sales-visual .trackWrap { display: grid; align-content: center; padding: 0 24px; min-width: 0; overflow: hidden; }
      .sales-visual .trackTime { display: flex; position: relative; justify-content: space-evenly; align-items: stretch; height: 68px; gap: 2px; }
      .sales-visual .trackTime:before { content: ""; position: absolute; inset: 50% 0 auto; height: 2px; background: var(--line-strong); border-radius: 5px; }
      .sales-visual .tick { flex: 1; flex-direction: column; position: relative; border: none; background: none; gap: 0; height: 100%; line-height: 1.1; padding: 0; min-width: 0; color: var(--quiet); }
      .sales-visual .tick .nHead, .sales-visual .tick .nTail { font-size: 11.5px; font-weight: 500; display: block; line-height: 18px; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
      .sales-visual .tick .nHead { font-size: 12.5px; font-weight: 600; color: var(--ink); }
      .sales-visual .tick.conflict :is(.nHead, .nTail, .tickIcon) { color: var(--warn); font-weight: 600; }
      .sales-visual .tickIcon { display: inline-flex; align-items: center; justify-content: center; width: 25px; height: 25px; border: 1px solid var(--line-strong); border-radius: 50%; background: var(--bg); color: var(--muted); box-shadow: 0 0 0 3px var(--bg); margin: 1px 0; }
      .sales-visual .tickIcon svg { width: 14px; height: 14px; stroke-width: 2; }
      .sales-visual .tick.next .tickIcon { background: var(--blue); color: var(--ui-on-accent); border-color: var(--blue); box-shadow: 0 0 0 4px var(--blue-soft); }
      .sales-visual .tick.next .nTail, .sales-visual .tick.next .nHead { color: var(--focus); font-weight: 600; }
      .sales-visual .tick.past .nHead, .sales-visual .tick.past .nTail { color: var(--err); }
      .sales-visual .tick.past .tickIcon { border-color: var(--red-stroke); color: var(--err); background: var(--bg); }
      .sales-visual .tick:hover { background: var(--blue-soft); }
      .sales-visual .tick.past:hover { background: var(--red-soft); }
      .sales-visual .now { flex: none; z-index: 1; display: grid; align-content: space-between; justify-items: center; padding: 2px 0; font-size: 10.5px; position: relative; color: var(--muted); }
      .sales-visual .now i { position: absolute; left: 50%; top: 19px; bottom: 19px; width: 1px; background: var(--subtle); }
      .sales-visual .now i:after { position: absolute; content: ""; left: -3px; top: calc(50% - 3px); width: 7px; height: 7px; background: var(--ink); border-radius: 100%; }
      .sales-visual .headTools { display: flex; align-items: center; gap: 12px; }
      .sales-visual .smallStack { display: grid; border-left: 1px solid var(--line); padding-left: 15px; }
      .sales-visual .smallStack button { min-height: 25px; justify-content: start; padding: 2px 6px; gap: 6px; }
      .sales-visual .smallStack button b { margin-left: auto; }
      .sales-visual .smallStack svg { height: 14px; width: 14px; }
      .sales-visual .dayBtn { min-height: 31px; }
      .sales-visual .mstrip { display: none; }
      .sales-visual .mstrip .dayBtn { border: 0; color: var(--focus); background: transparent; }
      .sales-visual .rowTime, .sales-visual .jobRow, .sales-visual .jobP { display: inline-flex; align-items: center; gap: 5px; }
      .sales-visual .rowTime svg, .sales-visual .jobP svg, .sales-visual .jobRow svg, .sales-visual .jobRow .row svg { width: 14px; height: 14px; }
      .sales-visual .jobRow { display: flex; height: 22px; gap: 7px; }
      .sales-visual .jobRow>svg { color: var(--subtle); width: 12px; height: 12px; }
      .sales-visual .jobRow .cut { font-size: 11.5px; }
      .sales-visual .person .jobP { font-weight: 500; flex: none; }
      .sales-visual .person .jobRow { margin: 3px 0 2px; }
      .sales-visual .person.on .jobP:not(.good) { color: var(--focus); }
      .sales-visual .jobP:not(.red, .sales-visual .good) svg { color: var(--focus); }
      .sales-visual .person .detail>.row { gap: 4px; }
      .sales-visual .person .muted { color: var(--muted); }
      .sales-visual .person { padding: 10px 14px; }
      .sales-visual .person .avatar { width: 30px; height: 30px; }
      .sales-visual .chatTop { padding-top: 12px; position: relative; }
      .sales-visual .chatTop .row.meta { font-size: 11.5px; }
      .sales-visual .chatTop .name .pill.red { line-height: 16px; }
      .sales-visual .journey { display: flex; align-items: center; justify-content: space-between; gap: 5px; max-width: 490px; margin-top: 6px; }
      .sales-visual .journey button { border: none; background: transparent; padding: 0; gap: 5px; line-height: 19px; font-size: 12px; color: var(--muted); min-height: 25px; }
      .sales-visual .journey button:not(:last-child) { flex: 1; }
      .sales-visual .journey button:not(:last-child):after { content: ""; flex: 1; border-bottom: 1px dashed var(--line-strong); margin: 0 5px; }
      .sales-visual .journey button.past:after { border-bottom: 1px solid var(--blue-stroke); }
      .sales-visual .journey i { display: grid; place-items: center; width: 15px; height: 15px; border-radius: 50%; border: 1px solid var(--line-strong); flex: none; }
      .sales-visual .journey .past i { color: var(--ok); background: var(--green-soft); border-color: var(--green-stroke); }
      .sales-visual .journey i svg { width: 11px; height: 11px; stroke-width: 2.6; }
      .sales-visual .journey .here i { background: var(--blue-soft); border-color: var(--blue); }
      .sales-visual .journey .here s { height: 7px; width: 7px; background: var(--blue); border-radius: 50%; }
      .sales-visual .journey .here, .sales-visual .journey button:hover { font-weight: 600; color: var(--focus); }
      .sales-visual .chatTop .tabs { margin: 2px 0 0; height: 34px; }
      .sales-visual .paused { display: flex; gap: 6px; align-items: center; color: var(--muted); margin-top: 10px; }
      .sales-visual mark { border-radius: 3px; color: var(--focus); font-weight: 500; background: var(--blue-soft); padding: 0 2px; }
      .sales-visual .planCard, .sales-visual .faceV, .sales-visual .calV { padding: 12px 13px; }
      .sales-visual .planCard {
        --plan-surface: var(--bg, #ffffff); --plan-muted: var(--surface, #f8f9fb); --plan-line: var(--line, #eaecef); --plan-accent: var(--blue, #266df0);
        background: var(--plan-surface); border: 1px solid var(--plan-line);
      }
      .sales-visual .planCard :is(.txt,.v-choice,.v-plan-task b,.v-plan-proposal b) { color: var(--plan-accent); }
      .sales-visual .planCard .primary { color: var(--ui-on-accent, #ffffff); background: var(--plan-accent); border-color: var(--plan-accent); }
      .sales-visual .planCard .acts { gap: 6px; }
      .sales-visual .planCard .acts button { font-size: 12px; padding: 3px 5px; }
      .sales-visual .v-plan-task, .sales-visual .v-plan-proposal, .sales-visual .v-plan-inline {
        display: grid; grid-template-columns: minmax(0,1fr); gap: 5px; margin-top: 9px; padding: 9px;
        border-radius: 8px; border: 1px solid var(--plan-line); background: var(--plan-muted); font-size: 13px;
      }
      .sales-visual .v-plan-task small, .sales-visual .v-plan-proposal small { color: var(--muted); font-size: 12px; }
      .sales-visual .v-plan-proposal { border: 1px dashed var(--plan-accent); background: var(--plan-surface); }
      .sales-visual .v-plan-quote { display: flex; min-width: 0; text-align: left; padding: 0; border: 0; background: transparent; }
      .sales-visual .v-plan-quote .cut { display: block; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .sales-visual .v-plan-dates { display: grid; grid-template-columns: 1.4fr 1fr; gap: 5px; }
      .sales-visual .v-plan-inline input { min-width: 0; width: 100%; color: var(--ink, inherit); background: var(--plan-surface); border: 1px solid var(--plan-line); border-radius: 6px; padding: 6px; }
      .sales-visual .v-plan-inline .v-choice[aria-pressed=true] { border-color: var(--plan-accent); }
      .sales-visual .v-plan-inline .v-choice:disabled { color: var(--muted); opacity: .55; }
      .sales-visual .micro6 { display: flex; gap: 3px; }
      .sales-visual .micro6 i { width: 13px; height: 5px; border-radius: 2px; display: block; background: var(--track); }
      .sales-visual .micro6 i { width: 10px; height: 8px; background: var(--blue); opacity: .7; }
      .sales-visual .micro6 .blank { border: 1px dashed var(--orange); background: transparent; opacity: 1; }
      .sales-visual .stepsV { margin-top: 8px; }
      .sales-visual .stepV { display: flex; align-items: start; gap: 10px; position: relative; padding: 0 0 15px; }
      .sales-visual .stepV:last-child { padding-bottom: 0; }
      .sales-visual .stepV:not(:last-child):before { content: ""; position: absolute; left: 13px; top: 31px; bottom: 2px; border-left: 1px dashed var(--line-strong); }
      .sales-visual .stepV.complete:before { border-color: var(--green-stroke); }
      .sales-visual .stepNode { width: 28px; height: 28px; background: var(--surface); border: 1px solid var(--line); border-radius: 50%; flex: none; display: grid; place-items: center; color: var(--muted); }
      .sales-visual .primaryJob .stepNode { background: var(--blue-soft); color: var(--focus); border-color: var(--blue-stroke); }
      .sales-visual .miss .stepNode { background: var(--red-soft); color: var(--err); border-color: var(--red-stroke); }
      .sales-visual .complete .stepNode { background: var(--green-soft); border-color: var(--green-stroke); color: var(--ok); }
      .sales-visual .complete .subLine { color: var(--ok); }
      .sales-visual .complete b { color: var(--muted); text-decoration: line-through; }
      .sales-visual .stepV .line { gap: 3px; }
      .sales-visual .stepV .line b { font-size: 13px; }
      .sales-visual .stepV .txt.sm { color: var(--muted); font-size: 11px; }
      .sales-visual .stepV .txt.sm svg { width: 13px; }
      .sales-visual .subLine { gap: 5px; color: var(--muted); font-size: 11.5px; }
      .sales-visual .subLine svg { width: 13px; height: 13px; }
      .sales-visual .miss .subLine { color: var(--err); }
      .sales-visual .acts { margin-top: 7px; }
      .sales-visual .acts button { min-height: 26px; padding-block: 2px; }
      .sales-visual .noticeOnly { color: var(--quiet); font-size: 12px; padding-top: 10px; }
      .sales-visual .factGrid { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; margin-top: 10px; background: var(--line); border: 1px solid var(--line); border-radius: 7px; overflow: hidden; }
      .sales-visual .fact { min-width: 0; display: block; text-align: left; padding: 7px 9px; white-space: normal; border: 0; border-radius: 0; overflow-wrap: anywhere; }
      .sales-visual .fact b { font-weight: 500; font-size: 12.5px; display: block; line-height: 19px; margin-top: 3px; }
      .sales-visual .fact .row { font-size: 11px; color: var(--muted); gap: 4px; }
      .sales-visual .fact svg { width: 13px; height: 13px; }
      .sales-visual .fact.missing { background: var(--surface); }
      .sales-visual .fact.missing b { color: var(--warn); }
      .sales-visual .fact.missing b:after { content: "  ›"; float: right; font-size: 17px; }
      .sales-visual .fact.filled b { color: var(--ok); }
      .sales-visual .fact:hover { background: var(--surface-hover); }
      .sales-visual .eGrid { display: grid; grid-template-columns: 33px repeat(7,minmax(0,1fr)); gap: 4px; align-items: center; margin-top: 5px; font-size: 11px; color: var(--muted); text-align: center; }
      .sales-visual .eGrid b { text-align: left; font-weight: 500; }
      .sales-visual .evt { padding: 0; min-height: 25px; border: 0; border-radius: 5px; }
      .sales-visual .evt svg { width: 15px; height: 15px; }
      .sales-visual .evt.them { background: var(--blue-soft); color: var(--focus); }
      .sales-visual .evt.us { background: var(--green-soft); color: var(--ok); }
      .sales-visual .evt.gapEvent { background: var(--surface); font-size: 14px; }
      .sales-visual .evt:hover { outline: 1px solid var(--blue); }
      .sales-visual .keyV { font-size: 10.5px; gap: 4px; margin-top: 10px; color: var(--quiet); }
      .sales-visual .keyV svg { width: 13px; height: 13px; }
      .sales-visual .keyV svg:not(:first-child) { margin-left: 3px; }
      @media(max-height:850px) and (min-width:746px) {
        .sales-visual .progressHead { min-height: 68px; }
        .sales-visual .trackTime { height: 66px; }
        .sales-visual .tickIcon { height: 23px; width: 23px; }
        .sales-visual .rs { padding: 9px; }
        .sales-visual .rs .card { padding: 10px 12px; margin-bottom: 9px; }
        .sales-visual .fact { padding-block: 5px; }
        .sales-visual .stepsV { margin-top: 5px; }
        .sales-visual .stepV { padding-bottom: 10px; }
        .sales-visual .factGrid { margin-top: 7px; }
        .sales-visual .keyV { margin-top: 7px; }
        .sales-visual .v-flow { gap: 8px; }
        .sales-visual .quick { margin-block: 4px 6px; }
        .sales-visual .chatTop { padding-top: 10px; }
        .sales-visual .bubble { padding: 6px 11px; }
        .sales-visual .chatTop .tabs { height: 31px; }
        .sales-visual .who { margin-bottom: 3px; }
        .sales-visual .person { padding-block: 8px; }
        .sales-visual .acts { margin-top: 5px; }
        .sales-visual aside.col>.tabs { height: 42px; }
        .sales-visual .dprogress { margin-block: 6px!important; }
      }
      @media(max-width:1250px) {
        .sales-visual .progressHead { grid-template-columns: var(--left,256px) minmax(0,1fr) auto; }
        .sales-visual .trackWrap { padding: 0 15px; }
        .sales-visual .headTools { gap: 7px; }
        .sales-visual .smallStack { padding-left: 9px; }
        .sales-visual .tick .nTail { font-size: 11px; }
        .sales-visual .controls .plain { padding-inline: 4px; }
      }
      @media(min-width:746px) and (max-width:1070px) {
        .sales-visual .progressHead { grid-template-columns: 178px minmax(0,1fr) auto; }
        .sales-visual .trackWrap { padding: 0 8px; }
        .sales-visual .smallStack { display: none; }
        .sales-visual .headTools { gap: 3px; }
        .sales-visual .tick .nTail { font-size: 10.5px; }
        .sales-visual .progressHead .dprogress { margin-left: 5px; padding-right: 8px; }
      }
      @media(max-width:900px) {
        .sales-visual .tick .nTail { font-size: 10px; }
        .sales-visual .progressHead { padding-right: 4px; grid-template-columns: 157px minmax(0,1fr) auto; }
        .sales-visual .progressHead .dprogress { gap: 4px; }
        .sales-visual .headTools .ico { display: none; }
        .sales-visual .dayBtn { padding: 4px 7px; }
      }
      @media(max-width:745px) {
        .sales-visual .progressHead, .sales-visual .journey, .sales-visual .paused { display: none; }
        .sales-visual .mstrip { display: flex; justify-content: space-between; gap: 2px; background: var(--surface); padding: 2px 10px; min-height: 41px; border-bottom: 1px solid var(--line); }
        .sales-visual .mstrip button { padding: 0 3px; min-height: 34px; gap: 4px; }
        .sales-visual .mstrip .dial { margin-right: 1px; }
        .sales-visual .mstrip .dial b { font-size: 9px; }
        .sales-visual .top .controls .mob { display: none; }
        .sales-visual .mstrip button>svg { height: 15px; width: 15px; }
        .sales-visual .chatTop { padding-top: 10px; }
        .sales-visual .chatTop .tabs { height: 34px; }
        .sales-visual .ctaNext { padding: 6px 8px; }
        .sales-visual .row.meta { margin-top: 2px; }
        .sales-visual .v-flow { gap: 11px; }
        .sales-visual .chatTop .line .tabs { margin-top: 0; }
        .sales-visual .fact { padding: 8px; }
        .sales-visual .evt { min-height: 30px; }
        .sales-visual .stepV .acts button { min-height: 32px; }
      }
      @media(max-width:355px) {
        .sales-visual .mstrip { padding-inline: 4px; }
        .sales-visual .fact { padding: 6px; }
        .sales-visual .chatTop h1 { font-size: 14px; }
        .sales-visual .stepV .line b { font-size: 12px; }
      }
      @media(max-height:660px) and (max-width:745px) {
        .sales-visual .mstrip { display: none; }
        .sales-visual .top .controls .mob { display: inline-flex; }
      }
      .sales-visual .fact b { text-wrap: balance; }
      .sales-visual .dayBtn { font-variant-numeric: tabular-nums; }
      .sales-visual .jobRow .jobP span { white-space: nowrap; }
      @media(min-width:746px) {
        .sales-visual .fact b { font-size: 12px; }
        .sales-visual .dayBtn { padding-inline: 7px; }
        .sales-visual .top .seg { margin: 0; }
        .sales-visual .trackWrap { padding-inline: 17px; }
      }
      @media(min-width:746px) and (max-width:940px) {
        .sales-visual .trackWrap { padding-inline: 4px; }
        .sales-visual .tick .nTail { font-size: 10px; }
        .sales-visual .headTools { margin-left: 6px; }
        .sales-visual .tick { gap: 0; }
      }
      @media(max-width:745px) and (min-height:770px) {
        .sales-visual .v-flow { gap: 9px; padding-block: 7px 9px; }
        .sales-visual .bubble { padding-block: 6px; }
        .sales-visual .who { margin-bottom: 2px; }
        .sales-visual .callout { padding: 8px; }
        .sales-visual .chatTop { padding-top: 9px; }
      }
      @media(max-width:370px) {
        .sales-visual .entry .avatar { display: none; }
        .sales-visual .words { max-width: 96%; }
        .sales-visual .quick .push { margin-left: auto; }
        .sales-visual .composeFoot .ico, .sales-visual .box .composeFoot .ico { width: 28px; }
        .sales-visual .rowTime { font-size: 11px; }
      }
      /* V10 Upload-First · 扁平单层研判条、极简关键事实行、精简快捷栏 */
      .sales-visual .v-judge-strip {
        box-sizing: border-box;
        display: flex; flex-direction: column; gap: 6px;
        padding: 10px 12px;
        border-radius: var(--ui-r-card, 12px);
        border: 1px solid var(--line);
        background: var(--surface);
      }
      .sales-visual .v-judge-top {
        display: flex; align-items: center; justify-content: space-between;
        gap: 6px; flex-wrap: wrap;
      }
      .sales-visual .v-judge-main {
        display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap;
      }
      .sales-visual .v-judge-main .pill {
        font-weight: 600; font-size: 12px; padding: 2px 8px; border-radius: 6px;
      }
      .sales-visual .v-judge-src {
        font-size: 11px; font-weight: 500; color: var(--subtle); white-space: nowrap;
      }
      .sales-visual .v-judge-basis {
        margin: 0; font-size: 12px; line-height: 1.48; color: var(--muted); overflow-wrap: anywhere;
      }
      .sales-visual .v-judge-tags {
        display: flex; align-items: center; gap: 5px; flex-wrap: wrap;
      }
      .sales-visual .dos-facts-block { gap: 6px; padding: 10px 12px; }
      .sales-visual .v-facts-flat { gap: 6px; }
      .sales-visual .v-facts-meta { display: flex; flex-wrap: wrap; gap: 5px; }
      .sales-visual .v-facts-meta-tag {
        font-size: 10.5px; font-weight: 500; color: var(--muted);
        padding: 1px 6px; border-radius: 999px; background: var(--bg); border: 1px solid var(--line);
      }
      .sales-visual .v-facts-meta-tag[data-tone="green"] { color: var(--ok); border-color: var(--green-stroke); background: var(--green-soft); }
      .sales-visual .v-facts-meta-tag[data-tone="orange"] { color: var(--warn); border-color: var(--orange-stroke); background: var(--orange-soft); }
      .sales-visual .v-facts-meta-tag[data-tone="red"] { color: var(--err); border-color: var(--red-stroke); background: var(--red-soft); }
      .sales-visual .v-facts-flat .sales-facts-groups { display: flex; flex-direction: column; gap: 8px; }
      .sales-visual .v-facts-flat .sales-facts-group {
        padding: 0; border: 0; background: transparent; gap: 2px;
      }
      .sales-visual .v-facts-flat .sales-facts-group-title {
        margin: 0 0 2px; padding: 0; font-size: 11px; font-weight: 600; color: var(--subtle);
      }
      .sales-visual .v-facts-flat .sales-facts-fields { display: flex; flex-direction: column; gap: 0; }
      .sales-visual .v-facts-flat .sales-facts-field {
        padding: 6px 0; border: 0; border-top: 1px solid var(--line); border-radius: 0; background: transparent;
        gap: 3px;
      }
      .sales-visual .v-facts-flat .sales-facts-field:first-child { border-top: 0; padding-top: 2px; }
      .sales-visual .v-facts-flat .sales-facts-field-head {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
      }
      .sales-visual .v-facts-flat .sales-facts-field-label {
        font-size: 11.5px; font-weight: 500; color: var(--muted);
      }
      .sales-visual .v-facts-flat .sales-facts-field-head button {
        min-height: 20px; padding: 0 5px; font-size: 11px; color: var(--subtle); border: 0; background: transparent;
      }
      .sales-visual .v-facts-flat .sales-facts-field-head button:hover { color: var(--heading); background: var(--surface-hover); }
      .sales-visual .v-fact-entries { display: flex; flex-direction: column; gap: 4px; }
      .sales-visual .v-fact-line {
        display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap;
      }
      .sales-visual .v-fact-main {
        display: inline-flex; align-items: center; gap: 5px; min-width: 0; flex: 1 1 auto;
      }
      .sales-visual .v-fact-val {
        font-size: 13px; font-weight: 600; color: var(--heading); line-height: 1.45; overflow-wrap: anywhere;
      }
      .sales-visual .v-fact-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
      .sales-visual .v-fact-dot.orange { background: var(--orange); }
      .sales-visual .v-fact-dot.red { background: var(--red); }
      .sales-visual .v-fact-count { font-size: 11px; color: var(--subtle); }
      .sales-visual .v-fact-links {
        display: inline-flex; align-items: center; gap: 4px; flex: none;
      }
      .sales-visual .v-fact-links button {
        min-height: 20px; padding: 0 5px; font-size: 11px; font-weight: 500;
        color: var(--muted); border: 0; background: transparent; border-radius: 4px;
      }
      .sales-visual .v-fact-links button:hover { color: var(--focus); background: var(--blue-soft); }
      .sales-visual .v-quick-compact {
        display: flex; align-items: center; justify-content: space-between;
        gap: 8px; padding: 2px 0 6px; flex-wrap: wrap;
      }
      .sales-visual .v-quick-miss {
        min-height: 26px; padding: 2px 10px; border-radius: 999px;
        font-size: 12px; font-weight: 500;
        color: var(--muted); background: var(--surface); border: 1px solid var(--line);
        transition: background .14s ease, border-color .14s ease, color .14s ease;
      }
      .sales-visual .v-quick-miss:hover {
        color: var(--ink); background: var(--surface-hover); border-color: var(--line-strong);
      }
      .sales-visual .v-quick-miss[aria-pressed="true"],
      .sales-visual .v-quick-miss.on {
        color: var(--warn); background: var(--orange-soft); border-color: var(--orange-stroke);
        font-weight: 600;
      }
      .sales-visual .v-quick-more-btn {
        min-height: 26px; padding: 2px 8px; border-radius: 7px;
        border: 1px solid transparent; background: transparent;
        font-size: 12px; font-weight: 500; color: var(--muted);
      }
      .sales-visual .v-quick-more-btn:hover {
        color: var(--heading); background: var(--surface-hover);
      }
      .sales-visual .v-quick-more-btn[aria-expanded="true"] {
        color: var(--focus); background: var(--blue-soft);
      }
      .sales-visual .v-facts-missing-quiet {
        display: inline-flex; align-items: center; justify-content: flex-start; gap: 5px;
        width: auto; min-height: 24px; padding: 2px 6px; margin-top: 2px;
        border: 0; border-radius: 6px; background: transparent;
        font-size: 12px; font-weight: 500; line-height: 1.45;
        color: var(--muted); white-space: normal; text-align: left;
      }
      .sales-visual .v-facts-missing-quiet:hover {
        color: var(--heading); background: var(--surface-hover);
      }
      .sales-visual .v-facts-missing-quiet[aria-expanded="true"] {
        color: var(--heading);
      }
      @media(prefers-reduced-motion:reduce) {
        :where(.sales-visual) * { transition: none!important; animation: none!important; }
      }
      @media(max-width:745px) {
        .sales-visual .chat .v-flow>.dater:first-child, .sales-visual .chat .v-latest-day>.dater[data-today] { display: none; }
        .sales-visual .bubble { text-wrap: balance; }
        .sales-visual .evt { min-height: 29px; }
      }
      @media(min-width:746px) and (max-width:840px) {
        .sales-visual .trackWrap { padding-inline: 4px; }
        .sales-visual .trackTime { gap: 1px; }
        .sales-visual .now { font-size: 10px; }
        .sales-visual .tick .nTail { font-size: 10px; }
        .sales-visual .tick .nHead { font-size: 11px; }
        .sales-visual .progressHead { grid-template-columns: 145px minmax(0,1fr) auto; }
        .sales-visual .headTools .dayBtn svg { display: none; }
      }
      @media(max-width:340px) {
        .sales-visual .mstrip button { font-size: 11.5px; }
      }
    `;
