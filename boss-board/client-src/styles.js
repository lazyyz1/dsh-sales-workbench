    const boardStyles = `
      .bb-shell[data-brain="open"] .bb-body { min-height:0; }
      .bb-brain { flex:1; min-height:0; display:grid; grid-template-columns:208px minmax(0,1fr);
        grid-template-rows:minmax(0,1fr); font-size:14px; line-height:1.6; overflow-wrap:anywhere; }
      .bb-brain-mobile { display:none; }
      @media (min-width:1101px) {
        .bb-brain.bb-with-directives[data-directives-open="false"] { grid-template-columns:208px minmax(0, 1fr); }
        .bb-brain.bb-with-directives[data-directives-open="true"] {
          grid-template-columns:clamp(156px,17%,208px) minmax(0,1fr) clamp(318px,32%,420px); }
        .bb-directives[data-expanded="false"] { display:none; }
      }
      .bb-directive-head { display:flex; justify-content:space-between; align-items:center; }
      .bb-brain .bb-directives-btn { margin-left:auto; color:var(--bb-blue); border-color:var(--bb-blue-stroke); flex-wrap:wrap; }
      .bb-brain .bb-directives-btn[aria-expanded="true"] { background:var(--bb-blue-fill); }
      .bb-directives { min-height:0; display:flex; flex-direction:column; border-left:1px solid var(--bb-line); }
      .bb-directive-list { display:grid; align-content:start; grid-template-columns:minmax(0,1fr); gap:14px;
        overflow:auto; overscroll-behavior:contain; padding:16px; }
      .bb-directive-toggle { display:none; }
      .bb-directive { display:grid; grid-template-columns:minmax(0,1fr); gap:10px; padding:14px;
        background:var(--bb-bg); border:1px solid var(--bb-line); border-radius:12px; font-size:13px; }
      .bb-directive[data-status] { border-left:3px solid var(--bb-accent,var(--bb-line-strong)); }
      .bb-directive[data-overdue="true"] { border-left-color:var(--bb-red); }
      .bb-directive label { display:grid; gap:4px; }
      .bb-directive label.bb-directive-ack { display:flex; align-items:center; color:var(--bb-red); }
      .bb-directive input:not([type="checkbox"]),.bb-directive textarea,.bb-brain select {
        min-width:0; max-width:100%; font:inherit; color:inherit; border:1px solid var(--bb-line-strong);
        padding:7px; border-radius:7px; background:var(--bb-surface); box-sizing:border-box; }
      .bb-directive textarea { resize:vertical; }
      .bb-directive-text,.bb-directive-receipt { white-space:pre-wrap; }
      .bb-directive-alert,.bb-directive-receipt { border-radius:6px; padding:6px 9px; font-size:13px; }
      .bb-directive-alert,.bb-directive .bb-directive-alert { color:var(--bb-red); background:var(--bb-red-fill); }
      .bb-directive-receipt { color:var(--bb-green); background:var(--bb-green-fill); }
      .bb-tpl-bar { display:flex; flex-wrap:wrap; gap:6px; }
      .bb-tpl-chip { font:inherit; font-size:12px; padding:4px 10px; border-radius:999px; cursor:pointer;
        border:1px solid var(--bb-line-strong); background:var(--bb-bg); color:var(--bb-heading); transition:all 120ms ease; }
      .bb-tpl-chip:hover:not(:disabled) { border-color:var(--bb-blue); color:var(--bb-blue); background:var(--bb-blue-fill); }
      .bb-tpl-chip[data-selected="true"] { border-color:var(--bb-blue); background:var(--bb-blue-fill); color:var(--bb-blue); font-weight:600; }
      .bb-tpl-chip:disabled { opacity:0.5; cursor:not-allowed; }
      .bb-batch-rule { font-size:12px; color:var(--bb-muted); background:var(--bb-surface);
        border:1px solid var(--bb-line); border-radius:8px; padding:8px 10px; line-height:1.5; }
      .bb-batch-tabs { display:inline-flex; gap:4px; padding:2px; border-radius:8px;
        background:var(--bb-surface); border:1px solid var(--bb-line); }
      .bb-batch-tab { font:inherit; font-size:12px; border:0; background:transparent; color:var(--bb-muted);
        padding:4px 10px; border-radius:6px; cursor:pointer; font-weight:500; }
      .bb-batch-tab[aria-pressed="true"] { background:var(--bb-bg); color:var(--bb-blue); font-weight:600;
        box-shadow:var(--bb-pill-active-shadow); }
      .bb-batch-list { display:grid; gap:6px; max-height:220px; overflow:auto; }
      .bb-batch-target { display:flex; align-items:flex-start; gap:8px; padding:8px 10px; border-radius:8px;
        border:1px solid var(--bb-line); background:var(--bb-bg); font-size:12.5px; }
      .bb-batch-target[data-selected="true"] { border-color:var(--bb-blue-stroke); background:var(--bb-blue-fill); }
      .bb-batch-target[data-dnd="true"] { border-color:var(--bb-red-stroke); background:var(--bb-red-fill); }
      .bb-batch-target input[type="checkbox"] { margin-top:2px; flex:none; accent-color:var(--bb-blue); }
      .bb-batch-main { flex:1; min-width:0; display:grid; gap:3px; }
      .bb-batch-progress { display:grid; gap:6px; padding:10px; border-radius:8px;
        border:1px solid var(--bb-line); background:var(--bb-surface); }
      .bb-batch-item { display:flex; align-items:flex-start; justify-content:space-between; gap:8px;
        padding-top:6px; border-top:1px solid var(--bb-line-soft); font-size:12px; }
      .bb-batch-item:first-of-type { padding-top:0; border-top:0; }
      .bb-batch-idem { font-family:ui-monospace,Consolas,monospace; font-size:11px; color:var(--bb-subtle); }
      @media (max-width:1100px) {
        .bb-brain.bb-with-directives { position:relative; grid-template-columns:190px minmax(0,1fr);
          grid-template-rows:minmax(0,1fr) auto; }
        .bb-directives { grid-column:1/-1; border-left:0; background:var(--bb-bg); }
        .bb-directive-head,.bb-directives[data-expanded="false"] .bb-directive-list { display:none; }
        .bb-directive-toggle { display:flex; align-items:center; flex-wrap:wrap; gap:6px; padding:12px 16px; color:var(--bb-blue);
          font:inherit; cursor:pointer; border:0; border-top:1px solid var(--bb-line); background:var(--bb-surface); }
        .bb-directive-toggle > span:last-child { margin-left:auto; }
        .bb-directives[data-expanded="true"] { position:absolute; inset:0; z-index:3; }
        .bb-directive-list { padding-bottom:max(16px,env(safe-area-inset-bottom)); }
      }
      @media (max-width:760px) {
        .bb-brain.bb-with-directives { grid-template-columns:minmax(0,1fr); grid-template-rows:auto minmax(0,1fr) auto; }
        .bb-directive input,.bb-directive textarea,.bb-brain select { font-size:16px; }
      }
      .bb-brain-side,.bb-brain-main { display:flex; flex-direction:column; min-height:0; min-width:0; }
      .bb-brain-side { padding:18px 14px; border-right:1px solid var(--bb-line); background:var(--bb-surface); }
      .bb-brain .bb-btn { min-height:32px; height:auto; padding-block:5px; }
      .bb-brain .bb-btn.bb-brain-new,.bb-brain-compose .bb-btn[type="submit"] { background:var(--bb-blue); color:var(--bb-bg);
        border-color:transparent; font-size:13px; font-weight:600; min-height:36px; }
      .bb-brain .bb-btn.bb-brain-new:hover:not(:disabled),.bb-brain-compose .bb-btn[type="submit"]:hover:not(:disabled) {
        background:var(--bb-blue); opacity:.88; }
      .bb-brain-side h3 { margin:22px 8px 8px; font-size:12px; color:var(--bb-muted); font-weight:500; }
      .bb-brain-history { flex:1; overflow:auto; }
      .bb-brain-history > div { display:flex; border-radius:var(--bb-radius-sm); margin-bottom:4px; }
      .bb-brain-history > div:hover { background:var(--bb-well); }
      .bb-brain-history [data-active="true"] { color:var(--bb-blue); background:var(--bb-blue-fill); }
      .bb-brain-history button { font:inherit; font-size:13px; color:inherit; border:0; background:none;
        cursor:pointer; text-align:left; padding:9px; }
      .bb-brain-history button:first-child { flex:1; min-width:0; }
      .bb-brain-history button:last-child { color:var(--bb-muted); }
      .bb-brain-history button:last-child:hover { color:var(--bb-text); }
      .bb-brain-history span { display:block; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
      .bb-brain small,.bb-brain-note { display:block; color:var(--bb-muted); font-size:12px; }
      .bb-brain-sockets { background:var(--bb-card); padding:12px; font-size:12px; margin-top:10px;
        border:1px solid var(--bb-line); border-radius:var(--bb-radius); }
      .bb-brain-sockets strong,.bb-brain-sockets div,.bb-brain-row,.bb-brain-main header,.bb-brain-prompts {
        display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
      .bb-brain-sockets div { margin-top:6px; justify-content:space-between; color:var(--bb-muted); }
      .bb-brain-sockets span,.bb-brain-sockets svg,.bb-brain-links .bb-btn { color:var(--bb-blue); }
      .bb-brain-main { --gutter:clamp(14px,3cqi,44px); }
      .bb-brain-main header { padding:16px var(--gutter) 10px; gap:12px; font-size:16px; }
      .bb-brain-prompts { padding:0 var(--gutter) 14px; border-bottom:1px solid var(--bb-line); }
      .bb-brain-prompts .bb-btn { border-radius:24px; color:var(--bb-blue); border-color:var(--bb-blue-stroke); }
      .bb-brain-log { position:relative; flex:1; min-height:0; overflow:auto; padding:18px var(--gutter); background:var(--bb-surface);
        overscroll-behavior:contain; }
      .bb-brain-empty { text-align:center; color:var(--bb-muted); padding:clamp(24px,12vh,140px) 0 12px; font-size:13px; }
      .bb-brain-empty svg { color:var(--bb-blue); }
      .bb-brain-empty h2 { font-size:20px; color:var(--bb-heading); margin:10px 0 4px; }
      .bb-brain-user { margin:0 0 14px auto; padding:10px 15px; width:fit-content; max-width:85%;
        white-space:pre-wrap; background:var(--bb-blue-fill); border-radius:14px 14px 3px 14px; }
      .bb-brain-answer { border:1px solid var(--bb-line); border-radius:14px; padding:clamp(14px,2cqi,26px);
        background:var(--bb-card); box-shadow:var(--bb-card-shadow); margin-bottom:22px; }
      .bb-brain-answer h3,.bb-brain-answer h4,.bb-brain-answer p { margin:6px 0; }
      .bb-brain-answer h3 { font-size:16px; }
      .bb-brain-answer ul,.bb-brain-answer ol { margin:6px 0; padding-left:21px; }
      .bb-brain-trace { color:var(--bb-muted); padding-bottom:12px; margin-bottom:12px;
        border-bottom:1px solid var(--bb-line); font-size:12px; }
      .bb-brain-trace time { margin-left:auto; font-variant-numeric:tabular-nums; }
      .bb-brain-row > span:not(.bb-pill),.bb-brain-row > strong { font-size:12px; padding:2px 7px; background:var(--bb-well); border-radius:5px; }
      .bb-brain-trace > span[data-dept]:not(.bb-pill) { border-radius:999px; padding:2px 9px;
        color:var(--bb-accent); background:var(--bb-tint); border:1px solid var(--bb-stroke); }
      .bb-brain-row > strong { background:var(--bb-blue-fill); color:var(--bb-blue); }
      .bb-brain-warning { padding:9px 12px; color:var(--bb-heading); background:var(--bb-blue-fill);
        border-left:3px solid var(--bb-blue); font-size:13px; font-weight:600; }
      .bb-brain-progress { border:1px solid var(--bb-blue-stroke); background:var(--bb-bg);
        border-radius:12px; padding:12px 14px; margin-bottom:16px; display:grid; gap:10px;
        box-shadow:var(--bb-card-shadow); }
      .bb-progress-head { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
      .bb-progress-head strong { font-size:13px; color:var(--bb-blue); display:inline-flex; align-items:center; gap:6px; }
      .bb-progress-head .bb-btn { margin-left:auto; min-height:28px; font-size:12px; padding:3px 10px; }
      .bb-progress-spin { display:inline-block; width:12px; height:12px; border-radius:999px;
        border:2px solid var(--bb-blue-stroke); border-top-color:var(--bb-blue);
        animation:bb-spin 0.8s linear infinite; }
      @keyframes bb-spin { to { transform:rotate(360deg); } }
      .bb-progress-steps { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:8px; }
      .bb-progress-step { border:1px solid var(--bb-line); background:var(--bb-surface); border-radius:8px;
        padding:7px 9px; font-size:12px; color:var(--bb-muted); }
      .bb-progress-step[data-state="active"] { border-color:var(--bb-blue); background:var(--bb-blue-fill);
        color:var(--bb-blue); font-weight:600; }
      .bb-progress-step[data-state="done"] { border-color:var(--bb-green-stroke); background:var(--bb-green-fill);
        color:var(--bb-green); font-weight:600; }
      .bb-progress-step[data-state="failed"] { border-color:var(--bb-red-stroke); background:var(--bb-red-fill);
        color:var(--bb-red); font-weight:600; }
      .bb-progress-tools { display:flex; flex-wrap:wrap; gap:6px; }
      .bb-progress-meta { display:flex; justify-content:space-between; flex-wrap:wrap; gap:6px;
        font-size:11px; color:var(--bb-subtle); font-family:ui-monospace,Consolas,monospace; }
      .bb-brain-card { margin:16px 0 10px; padding:14px; font-size:13px; border:1px solid var(--bb-line);
        border-radius:var(--bb-radius); overflow-x:auto; }
      .bb-brain-card h4 { display:flex; align-items:center; gap:8px; margin:0 0 12px; font-size:14px; color:var(--bb-heading); }
      .bb-brain-card dl { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(106px,100%),1fr)); gap:8px; margin:0; }
      .bb-brain-card dl + .bb-pill { margin-top:10px; }
      .bb-brain-card dl div,.bb-cohort dl div { background:var(--bb-tint); border-radius:8px; padding:10px 12px;
        border-top:3px solid var(--bb-accent); }
      .bb-brain-card dt,.bb-cohort dt { color:var(--bb-muted); font-size:12px; font-weight:500; }
      .bb-brain-card dd { margin:2px 0 0; font-size:24px; line-height:1.3; font-weight:650; color:var(--bb-accent); }
      .bb-brain-table { width:100%; min-width:410px; border-collapse:separate; border-spacing:0 6px; text-align:left; table-layout:fixed; }
      .bb-brain-table :is(th,td) { padding:10px 7px; }
      .bb-brain-table th { font-size:12px; font-weight:500; color:var(--bb-muted); padding-block:4px; }
      .bb-brain-table th:nth-child(2) { width:15%; }
      .bb-brain-table th:last-child { width:36%; }
      .bb-brain-table td { background:var(--bb-surface); border-block:1px solid var(--bb-line); }
      .bb-brain-table td:first-child { border-left:1px solid var(--bb-line); border-radius:8px 0 0 8px; padding-left:12px; }
      .bb-brain-table td:last-child { border-right:1px solid var(--bb-line); border-radius:0 8px 8px 0; }
      .bb-brain-table tr:hover td { background:var(--bb-surface-hover); }
      .bb-brain-table .bb-pill[data-status] { white-space:normal; height:auto; padding-block:2px; }
      .bb-brain-links { border-top:1px solid var(--bb-line); margin-top:12px; padding-top:12px; }
      .bb-brain-links .bb-btn { white-space:normal; overflow-wrap:anywhere; max-width:100%; }
      .bb-brain-compose { display:flex; align-items:flex-end; gap:10px; border:1px solid var(--bb-line-strong);
        margin:12px var(--gutter) max(18px,env(safe-area-inset-bottom)); border-radius:12px; padding:10px; }
      .bb-brain-compose:focus-within { border-color:var(--bb-blue); }
      .bb-brain-compose textarea { flex:1; min-width:0; border:0; outline:none; padding:4px; color:inherit;
        font:inherit; background:transparent; resize:none; }
      .bb-brain-compose .bb-btn[type="submit"] { padding-inline:18px; }
      .bb-brain-compose .bb-brain-mic { flex:0 0 36px; min-height:36px; padding:0; color:var(--bb-blue);
        border-color:var(--bb-line); background:var(--bb-bg); }
      .bb-brain-voice { display:flex; align-items:center; justify-content:flex-end; gap:8px;
        padding:0 var(--gutter); font-size:13px; color:var(--bb-muted); }
      .bb-brain-voice[data-recording="true"] { color:var(--bb-red); }
      .bb-brain-compose .bb-brain-mic[data-recording="true"] { color:var(--bb-red);
        background:var(--bb-red-fill); border-color:var(--bb-red-stroke); }
      @media (max-width:760px) {
        .bb-brain { position:relative; grid-template-columns:minmax(0,1fr); grid-template-rows:auto minmax(0,1fr); }
        .bb-brain-mobile { display:flex; justify-content:space-between; padding:8px 12px; }
        .bb-brain-side { display:none; position:absolute; inset:52px 0 0; z-index:2; border-top:1px solid var(--bb-line); }
        .bb-brain-side[data-expanded="true"] { display:flex; }
        .bb-brain-side > .bb-btn,.bb-brain-main header { display:none; }
        .bb-brain-side h3 { margin-top:0; }
        .bb-brain-main { --gutter:12px; }
        .bb-brain-prompts { flex-wrap:nowrap; overflow:auto; padding-bottom:8px; }
        .bb-brain-answer { padding:12px; }
        .bb-progress-steps { grid-template-columns:repeat(2,minmax(0,1fr)); }
        .bb-brain-card { padding:10px; }
        .bb-brain-trace time { margin:0; width:100%; }
        .bb-brain-table th:nth-child(2) { width:16%; }
        .bb-brain-table th:last-child { width:34%; }
        .bb-brain-table :is(th,td) { padding:8px 3px; }
        .bb-brain-table .bb-brain-row { gap:3px; }
        .bb-brain-compose { margin-top:4px; margin-bottom:max(10px,env(safe-area-inset-bottom)); }
        .bb-brain-compose textarea { font-size:16px; }
      }
      .bb-cohort { margin:0; padding:16px 22px; background:var(--bb-surface); border-bottom:1px solid var(--bb-line);
        color:var(--bb-muted); font-size:12px; line-height:1.6; overflow-wrap:anywhere; }
      .bb-cohort-head,.bb-cohort-notes { display:flex; align-items:center; flex-wrap:wrap; gap:4px 16px; }
      .bb-cohort h2 { margin:0; font-size:15px; color:var(--bb-heading); font-weight:600; }
      .bb-cohort dl { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:10px; margin:12px 0; }
      .bb-cohort dd { color:var(--bb-accent); font-size:20px; margin:0; font-weight:600; }
      .bb-cohort-stack { display:flex; height:8px; border-radius:999px; background:var(--bb-track); overflow:hidden; margin:14px 0; }
      .bb-cohort-stack span { background:var(--bb-accent); }
      @container (max-width:660px) {
        .bb-cohort dl { grid-template-columns:repeat(2,minmax(0,1fr)); }
        .bb-cohort dl div:last-child { grid-column:1/-1; }
      }
      .bb-acq { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); margin:12px 0; padding:16px 0 0;
        background:var(--bb-surface); border:1px solid var(--bb-line); border-radius:13px; }
      .bb-acq div { padding:0 18px; border-left:1px solid var(--bb-line); }
      .bb-acq div:first-child { border:0; }
      .bb-acq strong { color:var(--bb-heading); font-size:23px; margin-right:4px; font-weight:600; font-variant-numeric:tabular-nums; }
      .bb-acq div:nth-child(2) strong { color:var(--bb-blue); }
      .bb-acq small:first-child { display:block; margin-bottom:5px; }
      .bb-acq small,.bb-acq p { color:var(--bb-muted); font-size:12px; }
      .bb-acq p { grid-column:1/-1; margin:14px 18px 0; padding-block:10px; border-top:1px solid var(--bb-line); line-height:1.6; }
      @container (max-width:620px){.bb-acq{grid-template-columns:repeat(2,minmax(0,1fr));row-gap:10px}}
      /* Attio / Linear Modern Light Precision CRM — Full-Bleed Architectural Hairline Grid */
      .bb-root {
        color-scheme: light;
        --bb-scroll-track: #ffffff;
        --bb-scroll-thumb: #e2e8f0;
        --bb-scroll-thumb-hover: #cbd5e1;
        --bb-card-shadow: 0 3px 14px rgba(26, 43, 73, 0.05), 0 1px 2px rgba(26, 43, 73, 0.03);
        --bb-teal: #0d9488;
        --bb-teal-fill: rgba(13, 148, 136, 0.08);
        --bb-teal-stroke: rgba(13, 148, 136, 0.24);
        --bb-indigo: #4f46e5;
        --bb-indigo-fill: rgba(79, 70, 229, 0.08);
        --bb-indigo-stroke: rgba(79, 70, 229, 0.24);
        --bb-bg: #ffffff;
        --bb-surface: #f8f9fb;
        --bb-surface-hover: #f3f5f8;
        --bb-card: #ffffff;
        --bb-well: #f4f5f8;
        --bb-well-hover: #eceef3;
        --bb-text: #111318;
        --bb-heading: #1c1f26;
        --bb-muted: #5c6370;
        --bb-subtle: #8b93a2;
        --bb-line: #eaecef;
        --bb-line-soft: #f2f3f6;
        --bb-line-strong: #d9dde5;
        --bb-track: #eceef2;
        --bb-cta-bg: #266df0;
        --bb-cta-fg: #ffffff;
        --bb-pill-active-bg: #ffffff;
        --bb-pill-active-shadow: 0 1px 2px rgba(17, 19, 24, 0.06);
        --bb-blue: #266df0;
        --bb-blue-fill: rgba(38, 109, 240, 0.08);
        --bb-blue-stroke: rgba(38, 109, 240, 0.22);
        --bb-green: #18a058;
        --bb-green-fill: rgba(24, 160, 88, 0.08);
        --bb-green-stroke: rgba(24, 160, 88, 0.22);
        --bb-orange: #d97706;
        --bb-orange-fill: rgba(217, 119, 6, 0.09);
        --bb-orange-stroke: rgba(217, 119, 6, 0.24);
        --bb-red: #e5484d;
        --bb-red-fill: rgba(229, 72, 77, 0.08);
        --bb-red-stroke: rgba(229, 72, 77, 0.24);
        --bb-purple: #7c5cff;
        --bb-purple-fill: rgba(124, 92, 255, 0.08);
        --bb-purple-stroke: rgba(124, 92, 255, 0.22);
        --bb-cyan: #0ea5e9;
        --bb-gold: #b45309;
        --bb-gold-fill: rgba(245, 158, 11, 0.10);
        --bb-gold-stroke: rgba(217, 119, 6, 0.28);
        --bb-coral: #e5484d;
        --bb-radius: 10px;
        --bb-radius-sm: 7px;
        font-family: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        color: var(--bb-text);
        background: var(--bb-bg);
        height: 100%;
        min-height: 420px;
        overflow-y: auto;
        box-sizing: border-box;
        -webkit-font-smoothing: antialiased;
        font-feature-settings: "cv02", "cv03", "cv04", "cv11";
      }

      /* Optional Clean Neutral Charcoal Dark Mode (Zero Neon Glow, Zero Muddy Blue-Purple) */
      .bb-root[data-theme="dark"] {
        color-scheme: dark;
        --bb-scroll-track: #111317;
        --bb-scroll-thumb: #394150;
        --bb-scroll-thumb-hover: #536074;
        --bb-card-shadow: 0 3px 12px rgba(0, 0, 0, 0.22);
        --bb-teal: #5eead4;
        --bb-teal-fill: rgba(94, 234, 212, 0.12);
        --bb-teal-stroke: rgba(94, 234, 212, 0.28);
        --bb-indigo: #a5b4fc;
        --bb-indigo-fill: rgba(165, 180, 252, 0.12);
        --bb-indigo-stroke: rgba(165, 180, 252, 0.28);
        --bb-bg: #0b0c0e;
        --bb-surface: #111317;
        --bb-surface-hover: #17191f;
        --bb-card: #0b0c0e;
        --bb-well: #16181d;
        --bb-well-hover: #1e2128;
        --bb-text: #f3f4f6;
        --bb-heading: #e4e6eb;
        --bb-muted: #98a0ad;
        --bb-subtle: #6d7482;
        --bb-line: #1e2128;
        --bb-line-soft: #171a20;
        --bb-line-strong: #2b303a;
        --bb-track: #1f2229;
        --bb-cta-bg: #5c9dff;
        --bb-cta-fg: #ffffff;
        --bb-pill-active-bg: #22252d;
        --bb-pill-active-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
        --bb-blue: #5c9dff;
        --bb-blue-fill: rgba(92, 157, 255, 0.12);
        --bb-blue-stroke: rgba(92, 157, 255, 0.28);
        --bb-green: #30c472;
        --bb-green-fill: rgba(48, 196, 114, 0.12);
        --bb-green-stroke: rgba(48, 196, 114, 0.28);
        --bb-orange: #f59e0b;
        --bb-orange-fill: rgba(245, 158, 11, 0.12);
        --bb-orange-stroke: rgba(245, 158, 11, 0.28);
        --bb-red: #f87171;
        --bb-red-fill: rgba(248, 113, 113, 0.13);
        --bb-red-stroke: rgba(248, 113, 113, 0.28);
        --bb-purple: #a78bfa;
        --bb-purple-fill: rgba(167, 139, 250, 0.12);
        --bb-purple-stroke: rgba(167, 139, 250, 0.28);
        --bb-cyan: #38bdf8;
        --bb-gold: #fbbf24;
        --bb-gold-fill: rgba(251, 191, 36, 0.13);
        --bb-gold-stroke: rgba(251, 191, 36, 0.30);
        --bb-coral: #f87171;
      }

      .bb-root *, .bb-root *::before, .bb-root *::after { box-sizing: border-box; }
      .bb-root, .bb-root * { scrollbar-color:var(--bb-scroll-thumb) var(--bb-scroll-track); scrollbar-width:thin; }
      @supports selector(::-webkit-scrollbar) {
        .bb-root, .bb-root * { scrollbar-width:auto; scrollbar-color:auto; }
      }
      .bb-root::-webkit-scrollbar, .bb-root *::-webkit-scrollbar { width: 8px; height: 8px; }
      .bb-root::-webkit-scrollbar-track, .bb-root *::-webkit-scrollbar-track,
      .bb-root::-webkit-scrollbar-corner, .bb-root *::-webkit-scrollbar-corner { background:var(--bb-scroll-track); }
      .bb-root::-webkit-scrollbar-thumb, .bb-root *::-webkit-scrollbar-thumb {
        background:var(--bb-scroll-thumb); border: 2px solid var(--bb-scroll-track); border-radius: 999px;
      }
      .bb-root::-webkit-scrollbar-thumb:hover, .bb-root *::-webkit-scrollbar-thumb:hover { background:var(--bb-scroll-thumb-hover); }

      .bb-root :is([data-tone="blue"],[data-dept="sales"],[data-status="dispatched"],[data-status="accepted"]) {
        --bb-accent:var(--bb-blue); --bb-tint:var(--bb-blue-fill); --bb-stroke:var(--bb-blue-stroke); }
      .bb-root :is([data-tone="indigo"],[data-dept="directives"],[data-status="draft"]) {
        --bb-accent:var(--bb-indigo); --bb-tint:var(--bb-indigo-fill); --bb-stroke:var(--bb-indigo-stroke); }
      .bb-root :is([data-tone="green"],[data-status="completed"]) {
        --bb-accent:var(--bb-green); --bb-tint:var(--bb-green-fill); --bb-stroke:var(--bb-green-stroke); }
      .bb-root [data-tone="teal"] { --bb-accent:var(--bb-teal); --bb-tint:var(--bb-teal-fill); --bb-stroke:var(--bb-teal-stroke); }
      .bb-root [data-tone="orange"] { --bb-accent:var(--bb-orange); --bb-tint:var(--bb-orange-fill); --bb-stroke:var(--bb-orange-stroke); }
      .bb-root [data-tone="red"] { --bb-accent:var(--bb-red); --bb-tint:var(--bb-red-fill); --bb-stroke:var(--bb-red-stroke); }
      .bb-num { font-variant-numeric: tabular-nums; }

      .bb-shell { display:flex; width:100%; height:100%; background:var(--bb-bg); }
      .bb-main-col { flex:1; min-width:0; min-height:0; display:flex; flex-direction:column; overflow:auto; container-type:inline-size; }
      .bb-topbar {
        position:sticky; top:0; z-index:25; flex:none; min-height:56px; padding:10px 20px;
        background:var(--bb-bg); border-bottom:1px solid var(--bb-line); display:flex;
        align-items:center; justify-content:space-between; gap:8px 14px; flex-wrap:wrap;
      }
      .bb-top-left { display:flex; align-items:center; gap:8px; min-width:0; color:var(--bb-muted); font-size:13px; }
      .bb-top-left strong { color:var(--bb-heading); font-size:15px; }
      .bb-nav-rail {
        width:224px; flex:none; border-right:1px solid var(--bb-line); background:var(--bb-card);
        display:flex; flex-direction:column; min-height:0;
      }
      .bb-nav-head { display:flex; flex:none; height:56px; padding:0 12px 0 18px;
        align-items:center; justify-content:space-between; border-bottom:1px solid var(--bb-line); }
      .bb-brand-bars { display:inline-flex; align-items:flex-end; justify-content:center; gap:3px;
        width:26px; height:26px; padding-bottom:6px; border-radius:7px; background:var(--bb-blue); }
      .bb-brand-bars i { width:2px; height:10px; background:var(--bb-bg); border-radius:2px; }
      .bb-brand-bars i:nth-child(2) { height:14px; }
      .bb-brand-bars i:nth-child(3) { height:7px; }
      .bb-brand-title { display:inline-flex; align-items:center; gap:9px; font-size:15px; font-weight:650; white-space:nowrap; }
      .bb-dept-nav { display:flex; flex-direction:column; gap:4px; padding:14px 10px; overflow:auto; }
      .bb-nav-label { margin:6px 10px 4px; color:var(--bb-muted); font-size:11.5px; font-weight:500; }
      .bb-nav-label:not(:first-child) { padding-top:18px; margin-top:12px; border-top:1px solid var(--bb-line); }
      .bb-nav-rail button {
        flex:none; font:inherit; font-size:13px; border:0; display:flex; align-items:center; gap:10px;
        background:transparent; color:var(--bb-muted); cursor:pointer; border-radius:var(--bb-radius-sm);
      }
      .bb-nav-rail button:hover { color:var(--bb-heading); background:var(--bb-surface-hover); }
      .bb-nav-rail button:focus-visible { outline:2px solid var(--bb-blue); outline-offset:-2px; }
      .bb-nav-toggle,.bb-dept-chev { width:30px; height:30px; justify-content:center; padding:0; }
      .bb-dept-parent { display:flex; align-items:center; gap:2px; }
      .bb-dept-parent .bb-dept-tab { flex:1; min-width:0; }
      .bb-nav-rail .bb-dept-tab { height:38px; padding:0 10px; font-weight:500; color:var(--bb-heading); }
      .bb-dept-tab span:first-of-type { white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
      .bb-dept-tab svg { flex:none; }
      .bb-dept-tab .bb-dot { margin-left:auto; }
      .bb-nav-rail .bb-dept-tab[data-unconfigured="true"],.bb-nav-rail .bb-dept-sub[data-preview] { color:var(--bb-muted); }
      .bb-nav-rail .bb-dept-tab[aria-selected="true"],.bb-nav-rail .bb-dept-sub[aria-current] {
        color:var(--bb-blue); background:var(--bb-blue-fill); font-weight:600;
      }
      .bb-dept-group[data-open="true"] .bb-dept-chev svg { transform:rotate(90deg); }
      .bb-dept-children { margin:4px 0 6px 18px; padding-left:9px; border-left:1px solid var(--bb-line); display:grid; gap:3px; }
      .bb-nav-rail .bb-dept-sub { font-size:12.5px; min-height:34px; padding:6px 8px; text-align:left; }
      .bb-nav-rail[data-collapsed="true"] { width:56px; }
      .bb-nav-rail[data-collapsed="true"] .bb-nav-head { justify-content:center; padding:0; }
      .bb-nav-rail[data-collapsed="true"] .bb-dept-nav { padding-inline:8px; }
      .bb-nav-rail[data-collapsed="true"] :is(.bb-brand-title,.bb-nav-label,.bb-dept-children,.bb-dept-chev,.bb-dept-tab span) { display:none; }
      .bb-nav-rail[data-collapsed="true"] .bb-dept-tab { justify-content:center; padding:0; width:38px; }
      @media (max-width:760px) {
        .bb-shell { flex-direction:column; position:relative; }
        .bb-shell .bb-nav-rail { width:100%; height:48px; flex-direction:row; border-right:0; border-bottom:1px solid var(--bb-line); }
        .bb-nav-head { height:100%; border:0; width:100%; }
        .bb-nav-rail[data-collapsed="true"] .bb-nav-head { width:48px; }
        .bb-nav-rail[data-collapsed="true"] .bb-dept-nav { flex-direction:row; padding:4px 6px; gap:6px; }
        .bb-nav-rail[data-collapsed="false"] .bb-dept-nav { position:absolute; inset:48px 0 auto; z-index:30; max-height:calc(100% - 48px);
          box-shadow:var(--bb-card-shadow); border-bottom:1px solid var(--bb-line); background:var(--bb-card); }
        .bb-shell .bb-topbar { padding:8px 12px; min-height:44px; }
        .bb-controls { gap:5px; }
        .bb-controls .bb-meta-line { order:1; }
      }

      .bb-controls {
        display: flex;
        align-items: center;
        gap: 7px;
        flex-wrap: wrap;
      }
      .bb-meta-line {
        font-size: 11.5px;
        color: var(--bb-subtle);
        line-height: 1.4;
      }

      /* Hairline Segmented Control (Linear / Attio style) */
      .bb-seg {
        display: inline-flex;
        align-items: center;
        padding: 2px;
        border-radius: 8px;
        background: var(--bb-well);
        border: 1px solid var(--bb-line);
        gap: 1px;
      }
      .bb-seg button {
        border: 1px solid transparent;
        background: transparent;
        color: var(--bb-muted);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        height: 24px;
        padding: 0 10px;
        border-radius: 6px;
        cursor: pointer;
        transition: color 120ms ease, background 120ms ease;
        white-space: nowrap;
      }
      .bb-seg button:hover { color: var(--bb-text); }
      .bb-seg button[aria-pressed="true"] {
        background: var(--bb-pill-active-bg);
        border-color: var(--bb-line-strong);
        box-shadow: var(--bb-pill-active-shadow);
        color: var(--bb-text);
        font-weight: 600;
      }

      /* Precision Buttons */
      .bb-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        height: 28px;
        padding: 0 10px;
        border-radius: 7px;
        border: 1px solid var(--bb-line-strong);
        background: var(--bb-bg);
        color: var(--bb-heading);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        text-decoration: none;
        cursor: pointer;
        transition: background 120ms ease, border-color 120ms ease;
        white-space: nowrap;
      }
      .bb-btn:hover:not(:disabled) { background: var(--bb-surface-hover); }
      .bb-btn:disabled { opacity: 0.45; cursor: not-allowed; }
      .bb-btn-primary {
        background: var(--bb-cta-bg);
        color: var(--bb-cta-fg);
        border-color: var(--bb-cta-bg);
        font-weight: 500;
        padding: 0 12px;
      }
      .bb-btn-primary:hover:not(:disabled) { opacity: 0.88; background: var(--bb-cta-bg); }
      .bb-btn-ghost {
        background: transparent;
        border-color: transparent;
        color: var(--bb-muted);
        padding: 0 6px;
      }
      .bb-btn-ghost:hover:not(:disabled) { background: var(--bb-well); color: var(--bb-text); }
      .bb-btn-icon { width: 28px; padding: 0; }
      .bb-btn-link {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        border: 0;
        background: transparent;
        color: var(--bb-blue);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        padding: 3px 6px;
        border-radius: 5px;
        white-space: nowrap;
      }
      .bb-btn-link:hover { background: var(--bb-blue-fill); }
      .bb-spin { animation: bb-spin 0.9s linear infinite; }
      @keyframes bb-spin { to { transform: rotate(360deg); } }

      .bb-progress { flex:none; height: 2px; background: transparent; overflow: hidden; }
      .bb-progress[data-loading="true"] {
        background: linear-gradient(90deg, transparent, var(--bb-blue), transparent);
        background-size: 36% 100%;
        animation: bb-slide 1.05s ease-in-out infinite;
      }
      @keyframes bb-slide { from { background-position: -40% 0; } to { background-position: 140% 0; } }

      .bb-body {
        flex: 1;
        display: flex;
        flex-direction: column;
        transition: opacity 150ms ease;
      }
      .bb-body[data-refreshing="true"] { opacity: 0.72; }

      /* Dots & Attio Restrained 22px Badges */
      .bb-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--bb-subtle);
        display: inline-block;
        flex: none;
      }
      .bb-dot[data-tone="green"] { background: var(--bb-green); }
      .bb-dot[data-tone="orange"] { background: var(--bb-orange); }
      .bb-dot[data-tone="red"] { background: var(--bb-red); }
      .bb-dot[data-tone="blue"] { background: var(--bb-blue); }
      .bb-dot[data-tone="indigo"] { background:var(--bb-indigo); }
      .bb-dot[data-tone="purple"] { background: var(--bb-purple); }
      .bb-dot[data-tone="cyan"] { background: var(--bb-cyan); }

      .bb-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 21px;
        padding: 0 7px;
        border-radius: 6px;
        font-size: 11px;
        font-weight: 500;
        background: var(--bb-surface);
        color: var(--bb-muted);
        border: 1px solid var(--bb-line);
        white-space: nowrap;
      }
      .bb-pill:is([data-tone],[data-status]) { background:var(--bb-tint,var(--bb-surface));
        color:var(--bb-accent,var(--bb-muted)); border-color:var(--bb-stroke,var(--bb-line)); }
      .bb-pill[data-tone="purple"] { background: var(--bb-purple-fill); color: var(--bb-purple); border-color: var(--bb-purple-stroke); }
      .bb-pill[data-grade="S"] { background: var(--bb-gold-fill); color: var(--bb-gold); border-color: var(--bb-gold-stroke); font-weight: 600; }
      .bb-pill[data-grade="A"] { background: var(--bb-red-fill); color: var(--bb-coral); border-color: var(--bb-red-stroke); font-weight: 600; }
      .bb-brain-table .bb-pill[data-grade="A"] { background:var(--bb-indigo-fill); color:var(--bb-indigo); border-color:var(--bb-indigo-stroke); }
      .bb-pill[data-grade="B"] { background:var(--bb-blue-fill); color:var(--bb-blue); border-color:var(--bb-blue-stroke); }
      .bb-pill[data-grade="C"] { background:var(--bb-teal-fill); color:var(--bb-teal); border-color:var(--bb-teal-stroke); }

      /* ======================================================================
         ROW 1: Full-Bleed 4-Col Hairline KPI Strip with Embedded Micro-Visuals
         ====================================================================== */
      .bb-kpi-band {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        border-bottom: 1px solid var(--bb-line);
        background: var(--bb-bg);
      }
      .bb-kpi-cell {
        box-shadow:inset 0 3px var(--bb-accent);
        padding: 15px 20px;
        border-left: 1px solid var(--bb-line);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        min-width: 0;
        transition: background 120ms ease;
      }
      .bb-kpi-cell:first-child { border-left: 0; }
      .bb-root button.bb-kpi-cell { font: inherit; text-align: left; cursor: pointer; color: inherit; background: transparent; border-top: none; border-right: none; border-bottom: none; }
      .bb-root .bb-kpi-cell:focus-visible, .bb-root .bb-row-clickable:focus-visible { outline: 2px solid var(--bb-blue); outline-offset: -2px; }
      .bb-kpi-cell:hover { background: var(--bb-surface); }
      .bb-kpi-main { display: grid; gap: 5px; min-width: 0; flex: 1; }
      .bb-kpi-eyebrow {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        font-weight: 500;
        color: var(--bb-muted);
        white-space: nowrap;
      }
      .bb-kpi-val {
        font-size: 26px;
        font-weight: 600;
        line-height: 1.1;
        letter-spacing: -0.025em;
        color: var(--bb-text);
        display: flex;
        align-items: baseline;
        gap: 5px;
        white-space: nowrap;
      }
      .bb-kpi-val[data-tone="red"] { color: var(--bb-red); }
      .bb-kpi-val[data-tone="orange"] { color: var(--bb-orange); }
      .bb-kpi-val[data-tone="green"] { color: var(--bb-green); }
      .bb-kpi-val[data-tone="blue"] { color: var(--bb-blue); }
      .bb-kpi-val[data-tone="indigo"] { color: var(--bb-indigo); }
      .bb-kpi-val[data-tone="teal"] { color: var(--bb-teal); }
      .bb-kpi-val small { font-size: 12.5px; font-weight: 500; color: var(--bb-subtle); letter-spacing: 0; }
      .bb-kpi-sub {
        font-size: 11.5px;
        color: var(--bb-subtle);
        display: flex;
        align-items: center;
        gap: 6px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .bb-root button.bb-kpi-cell:hover { background: var(--bb-surface); }
      .bb-mini-ring {
        flex: none;
        width: 46px;
        height: 46px;
        position: relative;
        display: grid;
        place-items: center;
      }
      .bb-mini-ring svg { display: block; }
      .bb-mini-ring-val {
        position: absolute;
        font-size: 10.5px;
        font-weight: 600;
        color: var(--bb-heading);
      }
      .bb-ring-arc { transition: stroke-dashoffset 360ms cubic-bezier(.22,1,.36,1); }
      .bb-ring-arc[data-tone="green"] { stroke: var(--bb-green); }
      .bb-ring-arc[data-tone="blue"] { stroke: var(--bb-blue); }
      .bb-ring-arc[data-tone="orange"] { stroke: var(--bb-orange); }
      .bb-ring-arc[data-tone="red"] { stroke: var(--bb-red); }

      /* ======================================================================
         ROW 2: 56% / 44% Hairline Analytics Band (Funnel + Stage Snapshot)
         ====================================================================== */
      .bb-grid-row {
        display: grid;
        border-bottom: 1px solid var(--bb-line);
      }
      .bb-grid-row:last-child { border-bottom: 0; flex: 1; }
      .bb-row-analytics { grid-template-columns: minmax(0, 1.28fr) minmax(0, 1fr); }
      .bb-row-exec { grid-template-columns: minmax(0, 1.62fr) minmax(0, 1fr); }
      .bb-row-exec[data-section="team"] { grid-template-columns:minmax(0,1fr); }
      .bb-row-focus { grid-template-columns:repeat(2,minmax(0,1fr)); }

      .bb-pane {
        padding: 16px 20px;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .bb-pane + .bb-pane { border-left: 1px solid var(--bb-line); }
      .bb-pane-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
      }
      .bb-pane-title {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        min-width: 0;
      }
      .bb-pane-title h2, .bb-pane-title h3 {
        margin: 0;
        font-size: 13px;
        font-weight: 600;
        color: var(--bb-heading);
        letter-spacing: -0.01em;
      }

      /* Chart 1: Stepped Precision Funnel + Auto Bottleneck Callout */
      .bb-funnel { display: grid; gap: 8px; }
      .bb-funnel-row {
        display: grid;
        grid-template-columns: 112px minmax(0, 1fr) 58px;
        align-items: center;
        gap: 10px;
      }
      .bb-funnel-name { font-size: 12px; color: var(--bb-muted); white-space: nowrap; }
      .bb-funnel-track {
        height: 16px;
        border-radius: 5px;
        background: var(--bb-surface);
        border: 1px solid var(--bb-line-soft);
        overflow: hidden;
      }
      .bb-funnel-bar {
        height: 100%;
        border-radius: 4px;
        transition: width 340ms cubic-bezier(.22,1,.36,1);
      }
      .bb-funnel-bar[data-stage="0"] { background: #266df0; }
      .bb-funnel-bar[data-stage="1"] { background: #5a8ef4; }
      .bb-funnel-bar[data-stage="2"] { background: #89aff7; }
      .bb-funnel-bar[data-stage="3"] { background: var(--bb-green); }
      .bb-funnel-bar[data-bottleneck="true"] { background: var(--bb-orange); }
      .bb-funnel-val {
        text-align: right;
        font-size: 13px;
        font-weight: 600;
        color: var(--bb-text);
        white-space: nowrap;
      }
      .bb-funnel-val small { font-size: 11px; font-weight: 400; color: var(--bb-subtle); margin-left: 2px; }

      /* Chart 2: Attio 10px Flat Stage Bar + Crisp 5-Col Legend (Overflow-Safe) */
      .bb-prop-bar {
        display: flex;
        gap: 2px;
        height: 10px;
        border-radius: 6px;
        overflow: hidden;
        background: var(--bb-track);
        min-width: 0;
      }
      .bb-prop-seg {
        min-width: 0;
        height: 100%;
        transition: flex 300ms ease;
      }
      .bb-prop-seg:first-child { border-radius: 6px 0 0 6px; }
      .bb-prop-seg:last-child { border-radius: 0 6px 6px 0; }
      .bb-prop-seg[data-tone="blue"] { background: #266df0; }
      .bb-prop-seg[data-tone="amber"] { background: #f59e0b; }
      .bb-prop-seg[data-tone="purple"] { background: #7c5cff; }
      .bb-prop-seg[data-tone="cyan"] { background: #0ea5e9; }
      .bb-prop-seg[data-tone="green"] { background: #18a058; }
      .bb-prop-seg[data-tone="gold"] { background: #d97706; }
      .bb-prop-seg[data-tone="coral"] { background: #e5484d; }

      .bb-stage-legend {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: 6px 0;
        padding-top: 2px;
      }
      .bb-stage-cell {
        padding: 2px 10px;
        border-left: 1px solid var(--bb-line-soft);
        display: grid;
        gap: 3px;
        min-width: 0;
      }
      .bb-stage-cell:first-child { border-left: 0; padding-left: 0; }
      .bb-stage-lbl {
        font-size: 11px;
        color: var(--bb-muted);
        display: flex;
        align-items: center;
        gap: 5px;
        white-space: nowrap;
      }
      .bb-stage-num {
        font-size: 17px;
        font-weight: 600;
        color: var(--bb-text);
        letter-spacing: -0.02em;
        display: flex;
        align-items: baseline;
        gap: 4px;
      }
      .bb-stage-num small { font-size: 10.5px; font-weight: 400; color: var(--bb-subtle); }

      .bb-closed-strip {
        margin-top: auto;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding-top: 10px;
        border-top: 1px solid var(--bb-line-soft);
        font-size: 11.5px;
        color: var(--bb-subtle);
      }

      /* ======================================================================
         Chart 3: Symmetric "Output vs Backlog" Diverging Bar Chart (Collapsible)
         ====================================================================== */
      .bb-diverge {
        padding: 10px 12px;
        border-radius: 8px;
        background: var(--bb-surface);
        border: 1px solid var(--bb-line);
        display: grid;
        gap: 6px;
      }
      .bb-diverge-head {
        display: grid;
        grid-template-columns: 132px minmax(0, 1fr) 12px minmax(0, 1fr);
        align-items: center;
        font-size: 11px;
        color: var(--bb-subtle);
        padding-bottom: 4px;
        border-bottom: 1px solid var(--bb-line-soft);
      }
      .bb-diverge-row {
        display: grid;
        grid-template-columns: 132px minmax(0, 1fr) 12px minmax(0, 1fr);
        align-items: center;
        gap: 0;
        height: 22px;
      }
      .bb-diverge-name {
        font-size: 12px;
        font-weight: 500;
        color: var(--bb-heading);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        padding-right: 8px;
      }
      .bb-diverge-left {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 6px;
        min-width: 0;
      }
      .bb-diverge-right {
        display: flex;
        align-items: center;
        justify-content: flex-start;
        gap: 6px;
        min-width: 0;
      }
      .bb-diverge-axis {
        display: flex;
        justify-content: center;
        height: 100%;
        align-items: stretch;
      }
      .bb-diverge-axis::after {
        content: "";
        width: 1px;
        background: var(--bb-line-strong);
      }
      .bb-dbar-out {
        height: 8px;
        border-radius: 3px 0 0 3px;
        background: var(--bb-blue);
        min-width: 2px;
        transition: width 280ms ease;
      }
      .bb-dbar-risk {
        height: 8px;
        border-radius: 0 3px 3px 0;
        background: var(--bb-orange);
        min-width: 2px;
        transition: width 280ms ease;
      }
      .bb-pool-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
      .bb-pool-stat {
        padding: 9px 11px; border-radius: 8px; border: 1px solid var(--bb-line); background: var(--bb-surface);
        display: grid; gap: 3px; min-width: 0;
      }
      .bb-pool-stat[data-tone="blue"] { background: var(--bb-blue-fill); border-color: var(--bb-blue-stroke); }
      .bb-pool-stat[data-tone="indigo"] { background: var(--bb-indigo-fill); border-color: var(--bb-indigo-stroke); }
      .bb-pool-stat small { font-size: 11px; color: var(--bb-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .bb-pool-stat[data-tone="blue"] small, .bb-pool-stat[data-tone="blue"] strong { color: var(--bb-blue); }
      .bb-pool-stat[data-tone="indigo"] small, .bb-pool-stat[data-tone="indigo"] strong { color: var(--bb-indigo); }
      .bb-pool-stat strong { font-size: 17px; font-weight: 650; letter-spacing: -0.02em; color: var(--bb-heading); }
      .bb-dbar-up { height: 8px; border-radius: 0 3px 3px 0; background: var(--bb-teal); min-width: 2px; transition: width 280ms ease; }
      .bb-dbar-risk[data-danger="true"] { background: var(--bb-red); }
      .bb-dbar-num { font-size: 11px; color: var(--bb-muted); flex: none; }

      /* Filters, Search & Attio Precision Hairline Table */
      .bb-toolbar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .bb-chips { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .bb-chip {
        height: 24px;
        padding: 0 9px;
        border-radius: 6px;
        border: 1px solid var(--bb-line);
        background: transparent;
        color: var(--bb-muted);
        font: inherit;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: all 120ms ease;
        white-space: nowrap;
      }
      .bb-chip:hover { color: var(--bb-text); background: var(--bb-surface); }
      .bb-chip[aria-pressed="true"] {
        background: var(--bb-cta-bg);
        color: var(--bb-cta-fg);
        border-color: var(--bb-cta-bg);
        font-weight: 500;
      }
      .bb-search {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 8px;
        border-radius: 6px;
        background: var(--bb-surface);
        border: 1px solid var(--bb-line);
        color: var(--bb-subtle);
      }
      .bb-search:focus-within { border-color: var(--bb-line-strong); background: var(--bb-bg); }
      .bb-search input {
        border: 0;
        outline: 0;
        background: transparent;
        color: var(--bb-text);
        font: inherit;
        font-size: 12px;
        width: 116px;
      }

      .bb-table-wrap { overflow-x: auto; margin: 0 -20px; }
      .bb-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
      .bb-table th {
        text-align: left;
        font-size: 11px;
        font-weight: 500;
        color: var(--bb-subtle);
        background: var(--bb-surface);
        padding: 7px 10px;
        border-top: 1px solid var(--bb-line);
        border-bottom: 1px solid var(--bb-line);
        white-space: nowrap;
      }
      .bb-table th:first-child, .bb-table td:first-child { padding-left: 20px; }
      .bb-table th:last-child, .bb-table td:last-child { padding-right: 20px; }
      .bb-table td {
        padding: 10px 10px;
        border-bottom: 1px solid var(--bb-line-soft);
        vertical-align: middle;
        white-space: nowrap;
        color: var(--bb-text);
      }
      .bb-table tbody tr:last-child td { border-bottom: 0; }
      .bb-table tbody tr:hover td { background: var(--bb-surface); }
      .bb-person-cell { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; color: var(--bb-text); }
      .bb-avatar {
        width: 24px;
        height: 24px;
        border-radius: 6px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 11.5px;
        font-weight: 600;
        flex: none;
        background: var(--bb-well);
        color: var(--bb-heading);
        border: 1px solid var(--bb-line);
      }


      /* Right Action Rail: Tabbed [待决雷达 | S/A 重点] */
      .bb-rail-tabs {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 2px;
        border-radius: 8px;
        background: var(--bb-well);
        border: 1px solid var(--bb-line);
      }
      .bb-rail-tab {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 25px;
        padding: 0 10px;
        border-radius: 6px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--bb-muted);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        white-space: nowrap;
      }
      .bb-rail-tab:hover { color: var(--bb-text); }
      .bb-rail-tab[aria-selected="true"] {
        background: var(--bb-pill-active-bg);
        border-color: var(--bb-line-strong);
        box-shadow: var(--bb-pill-active-shadow);
        color: var(--bb-text);
        font-weight: 600;
      }
      .bb-rail-badge {
        font-size: 10.5px;
        font-weight: 600;
        padding: 0 5px;
        min-width: 18px;
        height: 16px;
        border-radius: 4px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--bb-well-hover);
        color: var(--bb-muted);
      }
      .bb-rail-badge[data-tone="orange"] { background: var(--bb-orange-fill); color: var(--bb-orange); }
      .bb-rail-badge[data-tone="red"] { background: var(--bb-red-fill); color: var(--bb-red); }

      .bb-list { list-style: none; margin: 0; padding: 0; display: grid; }
      .bb-list-row {
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 10px 2px;
        border-bottom: 1px solid var(--bb-line-soft);
      }
      .bb-list-row:last-child { border-bottom: 0; }
      .bb-list-row.is-handled { opacity: 0.48; }
      .bb-list-main { display: grid; gap: 2px; min-width: 0; flex: 1; }
      .bb-list-title { font-size: 12.5px; font-weight: 500; color: var(--bb-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bb-alert-text { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-height: 1.45; }
      .bb-list-sub { font-size: 11px; color: var(--bb-subtle); }
      .bb-check-btn {
        width: 17px;
        height: 17px;
        border-radius: 50%;
        border: 1.5px solid var(--bb-line-strong);
        background: transparent;
        color: transparent;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 0;
        cursor: pointer;
        flex: none;
      }
      .bb-check-btn:hover { border-color: var(--bb-green); }
      .bb-check-btn[aria-checked="true"] { background: var(--bb-green); border-color: var(--bb-green); color: #ffffff; }

      .bb-focus-btn {
        width: 100%;
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 9px 6px;
        margin: 0 -6px;
        border: 0;
        border-bottom: 1px solid var(--bb-line-soft);
        background: transparent;
        color: var(--bb-text);
        font: inherit;
        text-align: left;
        cursor: pointer;
        border-radius: 6px;
        transition: background 110ms ease;
      }
      .bb-list li:last-child .bb-focus-btn { border-bottom: 0; }
      .bb-focus-btn:hover { background: var(--bb-surface); }

      .bb-empty-ok {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 10px 12px;
        border-radius: 8px;
        background: var(--bb-green-fill);
        color: var(--bb-green);
        border: 1px solid var(--bb-green-stroke);
        font-size: 12px;
        font-weight: 500;
      }
      .bb-empty-muted { padding: 24px 10px; text-align: center; font-size: 12px; color: var(--bb-subtle); }

      /* Overview, Fallback & Error Blocks (Clean Attio Surfaces) */
      .bb-container-pad { padding: 20px; display: grid; gap: 16px; }
      .bb-card {
        background: var(--bb-card);
        border: 1px solid var(--bb-line);
        border-radius: var(--bb-radius);
        padding: 16px 18px;
        display: grid;
        gap: 12px;
        align-content: start;
        min-width: 0;
      }
      .bb-card-dashed { border-style: dashed; border-color: var(--bb-line-strong); }
      .bb-overview-dept { box-shadow:var(--bb-card-shadow); }
      .bb-overview-dept .bb-card-title svg { color:var(--bb-blue); }
      .bb-overview-dept .bb-mini-stat { background:var(--bb-surface); padding:10px 12px; border:0; border-radius:8px; }
      .bb-overview-foot { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:4px;
        color:var(--bb-muted); font-size:11.5px; }
      .bb-card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
      .bb-card-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .bb-card-title h2, .bb-card-title h3 { margin: 0; font-size: 13.5px; font-weight: 600; color: var(--bb-heading); }
      .bb-bento-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
      .bb-mini-metrics { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 16px; }
      .bb-mini-stat { padding-top: 8px; border-top: 1px solid var(--bb-line-soft); display: grid; gap: 2px; }
      .bb-mini-stat span { font-size: 11.5px; color: var(--bb-muted); }
      .bb-mini-stat strong { font-size: 19px; font-weight: 600; color: var(--bb-text); letter-spacing: -0.02em; }
      .bb-mini-stat small { font-size: 11px; color: var(--bb-subtle); }
      .bb-code {
        margin: 0;
        padding: 12px 14px;
        border-radius: 8px;
        background: var(--bb-surface);
        border: 1px solid var(--bb-line);
        font-size: 12px;
        line-height: 1.55;
        overflow-x: auto;
        color: var(--bb-muted);
      }

      /* Access Gate */
      .bb-access-gate {
        align-self:flex-start;
        max-width: 440px;
        margin: 72px auto;
        padding: 28px 26px;
        border-radius: 12px;
        background: var(--bb-bg);
        border: 1px solid var(--bb-line);
        text-align: center;
        display: grid;
        justify-items: center;
        gap: 12px;
      }
      .bb-access-icon { width: 44px; height: 44px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; }
      .bb-access-icon[data-tone="orange"] { background: var(--bb-orange-fill); color: var(--bb-orange); }
      .bb-access-icon[data-tone="blue"] { background: var(--bb-blue-fill); color: var(--bb-blue); }
      .bb-access-gate h2 { margin: 4px 0 0; font-size: 17px; font-weight: 600; }
      .bb-access-desc { margin: 0; font-size: 12.5px; color: var(--bb-muted); line-height: 1.6; }
      .bb-access-tips {
        width: 100%;
        margin: 4px 0;
        padding: 10px 14px 10px 26px;
        border-radius: 8px;
        background: var(--bb-surface);
        border: 1px solid var(--bb-line);
        text-align: left;
        font-size: 12px;
        color: var(--bb-muted);
        display: grid;
        gap: 4px;
      }
      .bb-access-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 4px; }

      /* Attio Precision Modals & Pure-White Right-Sliding Read-Only Drawer */
      .bb-modal-backdrop, .bb-drawer-backdrop {
        position: fixed;
        inset: 0;
        z-index: 60;
        background: rgba(17, 19, 24, 0.28);
        display: flex;
      }
      .bb-root[data-theme="dark"] .bb-modal-backdrop,
      .bb-root[data-theme="dark"] .bb-drawer-backdrop {
        background: rgba(0, 0, 0, 0.56);
      }
      .bb-modal-backdrop { align-items: center; justify-content: center; padding: 20px; }
      .bb-modal {
        width: min(540px, 100%);
        max-height: 85vh;
        overflow-y: auto;
        padding: 18px 20px;
        border-radius: 12px;
        background: var(--bb-bg);
        border: 1px solid var(--bb-line-strong);
        box-shadow: 0 18px 48px rgba(17, 19, 24, 0.14);
        display: grid;
        gap: 14px;
      }
      .bb-health-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 2px;
        border-bottom: 1px solid var(--bb-line-soft);
      }
      .bb-health-item:last-child { border-bottom: 0; }
      .bb-drawer-backdrop { justify-content: flex-end; }
      .bb-drawer {
        width: min(500px, 94vw);
        height: 100%;
        overflow-y: auto;
        padding: 18px 22px 32px;
        background: var(--bb-bg);
        border-left: 1px solid var(--bb-line-strong);
        box-shadow: -12px 0 36px rgba(17, 19, 24, 0.10);
        display: grid;
        gap: 16px;
        align-content: start;
      }
      .bb-drawer-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--bb-line);
      }
      .bb-drawer-head h3 { margin: 0; font-size: 15.5px; font-weight: 600; color: var(--bb-text); }
      .bb-drawer-section {
        padding-top: 12px;
        border-top: 1px solid var(--bb-line-soft);
        display: grid;
        gap: 9px;
      }
      .bb-drawer-section:first-of-type { border-top: 0; padding-top: 0; }
      .bb-drawer-section h4 { margin: 0; font-size: 11px; font-weight: 600; color: var(--bb-subtle); text-transform: uppercase; letter-spacing: 0.03em; }
      .bb-portrait-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 18px; border-top: 1px solid var(--bb-line-soft); }
      .bb-portrait-cell { display: grid; gap: 2px; padding: 9px 0; border-bottom: 1px solid var(--bb-line-soft); align-content: start; }
      .bb-portrait-cell small { font-size: 11px; color: var(--bb-subtle); }
      .bb-portrait-cell strong { font-size: 12.5px; font-weight: 500; color: var(--bb-text); line-height: 1.4; }
      .bb-portrait-quote { font-size: 11px; color: var(--bb-muted); line-height: 1.4; font-style: italic; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bb-drawer-img { width: 100%; max-height: 360px; object-fit: contain; border-radius: 8px; background: #111318; }
      .bb-drawer-bubbles { list-style: none; margin: 0; padding: 0; display: grid; gap: 7px; }
      .bb-drawer-bubble { padding: 8px 11px; border-radius: 8px; font-size: 12.5px; line-height: 1.5; display: grid; gap: 4px; max-width: 90%; }
      .bb-drawer-bubble[data-side="incoming"] { background: var(--bb-surface); border: 1px solid var(--bb-line); justify-self: start; }
      .bb-drawer-bubble[data-side="outgoing"] { background: var(--bb-blue-fill); border: 1px solid var(--bb-blue-stroke); justify-self: end; }
      .bb-drawer-bubble small { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 10.5px; color: var(--bb-subtle); }

      /* V5 Interactive Matrix Scope Sync + Inline Communication Conversion Bar */
      .bb-row-clickable { cursor: pointer; transition: background 110ms ease; }
      .bb-row-clickable.is-selected td { background: var(--bb-blue-fill); }
      .bb-row-clickable.is-selected td:first-child { box-shadow: inset 2.5px 0 0 var(--bb-blue); }
      .bb-person-scope-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 6px 10px; border-radius: 7px; font-size: 12px; color: var(--bb-blue);
        background: var(--bb-blue-fill); border: 1px solid var(--bb-blue-stroke);
      }

      @container (max-width: 960px) {
        .bb-kpi-band { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .bb-kpi-cell:nth-child(3) { border-left: 0; }
        .bb-kpi-cell:nth-child(3), .bb-kpi-cell:nth-child(4) { border-top: 1px solid var(--bb-line); }
        .bb-row-analytics, .bb-row-exec, .bb-bento-2 { grid-template-columns:minmax(0,1fr); }
        .bb-grid-row:not(.bb-row-focus) .bb-pane + .bb-pane { border-left:0; border-top:1px solid var(--bb-line); }
        .bb-stage-legend { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      }
      @container (max-width: 700px) {
        .bb-row-focus { grid-template-columns:minmax(0,1fr); }
        .bb-row-focus .bb-pane + .bb-pane { border-left:0; border-top:1px solid var(--bb-line); }
      }
      @container (max-width: 540px) {
        .bb-kpi-band { grid-template-columns: 1fr; }
        .bb-kpi-cell { border-left: 0; border-top: 1px solid var(--bb-line); }
        .bb-kpi-cell:first-child { border-top: 0; }
        .bb-diverge-head, .bb-diverge-row { grid-template-columns: 84px minmax(0, 1fr) 10px minmax(0, 1fr); }
      }
    `;
