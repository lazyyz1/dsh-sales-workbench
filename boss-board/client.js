(() => {
const bundle = {
  id: 'dsh-boss-board',
  factory(require, options) {
    const standaloneMode = options?.standalone === true;
    const { createElement: h, Component, Fragment, useEffect, useMemo, useRef, useState } = require('react');
    const panelId = 'boss-board';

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
      .bb-brain-card dl div { background:var(--bb-surface); border:1px solid var(--bb-line); border-radius:8px; padding:10px 12px; }
      .bb-cohort dl div { background:var(--bb-bg); border:1px solid var(--bb-line); border-radius:8px; padding:10px 12px; }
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
      .bb-acq { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); margin:12px 0; padding:14px 0 0;
        background:var(--bb-surface); border:1px solid var(--bb-line); border-radius:12px; }
      .bb-acq div { padding:0 18px; border-left:1px solid var(--bb-line-soft); }
      .bb-acq div:first-child { border:0; }
      .bb-acq strong { color:var(--bb-heading); font-size:23px; margin-right:4px; font-weight:600; font-variant-numeric:tabular-nums; }
      .bb-acq div:nth-child(2) strong { color:var(--bb-blue); }
      .bb-acq small:first-child { display:block; margin-bottom:5px; }
      .bb-acq small,.bb-acq p { color:var(--bb-muted); font-size:12px; }
      .bb-acq p { grid-column:1/-1; margin:8px 18px 0; padding:4px 0 12px; color:var(--bb-subtle); line-height:1.6; }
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
        --bb-brand-ink: #25272d;
        --bb-brand-dot: #d93f36;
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
        --bb-brand-ink: #ffffff;
        --bb-brand-dot: #d93f36;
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
      .bb-nav-head { display:flex; flex:none; height:72px; padding:0 12px 0 14px;
        align-items:center; justify-content:space-between; border-bottom:1px solid var(--bb-line); }
      .bb-brand-mark { display:block; width:46px; height:32px; flex:none; }
      .bb-brand-bars-path { fill:var(--bb-brand-ink); stroke:var(--bb-brand-ink); stroke-width:0.75; stroke-linejoin:round; }
      .bb-brand-dot { fill:var(--bb-brand-dot); }
      .bb-brand-title { display:inline-flex; align-items:center; gap:10px; white-space:nowrap; color:var(--bb-brand-ink); }
      .bb-brand-copy { display:flex; flex-direction:column; gap:2px; }
      .bb-brand-name { font-family:"Noto Serif SC","Source Han Serif SC","STZhongsong","Songti SC","SimSun",Georgia,serif;
        font-size:18.5px; font-weight:800; letter-spacing:0.03em; line-height:1.15; }
      .bb-brand-ai { font-family:Georgia,"Times New Roman",serif; color:var(--bb-brand-dot); font-weight:800; letter-spacing:0.02em; }
      .bb-brand-sub { font-size:9.5px; letter-spacing:0.24em; color:var(--bb-subtle); font-weight:600; line-height:1.2; }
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
        .bb-brand-mark { width:34px; height:23px; }
        .bb-brand-name { font-size:16px; }
        .bb-brand-sub { display:none; }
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

      /* Chart 2: Crisp 5-Col Stage Distribution (Overflow-Safe) */

      .bb-stage-legend {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        gap: 6px 10px;
        padding-top: 2px;
      }
      .bb-stage-cell {
        padding: 4px 2px;
        display: grid;
        gap: 3px;
        min-width: 0;
      }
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
        padding-top: 6px;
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
      .bb-pool-stat[data-tone="orange"] { background: var(--bb-orange-fill); border-color: var(--bb-orange-stroke); }
      .bb-pool-stat small { font-size: 11px; color: var(--bb-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .bb-pool-stat[data-tone="blue"] small, .bb-pool-stat[data-tone="blue"] strong { color: var(--bb-blue); }
      .bb-pool-stat[data-tone="indigo"] small, .bb-pool-stat[data-tone="indigo"] strong { color: var(--bb-indigo); }
      .bb-pool-stat[data-tone="orange"] small, .bb-pool-stat[data-tone="orange"] strong { color: var(--bb-orange); }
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

    const iconPaths = {
      dashboard: 'M3.5 3.5h7v7h-7zM13.5 3.5h7v7h-7zM3.5 13.5h7v7h-7zM13.5 13.5h7v7h-7z',
      sales: 'M4 19V10M10 19V5M16 19v-7M22 19H2',
      hr: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a3.5 3.5 0 0 1 0 6.74',
      am: 'M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.5-7 10-7 10z',
      production: 'M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM10 9.5l5 2.5-5 2.5v-5z',
      overview: 'M3 5h8v6H3zM13 5h8v4h-8zM13 11h8v8h-8zM3 13h8v6H3z',
      refresh: 'M20 11a8 8 0 1 0 2 5.3M20 4v7h-7',
      plug: 'M9 3.5v5M15 3.5v5M6.5 8.5h11V12a5.5 5.5 0 0 1-11 0zM12 17.5v3',
      mic: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1M12 19v3',
      stop: 'M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
      alert: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18.2A2 2 0 0 0 3.5 21h17a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z',
      check: 'M20 6 9 17l-5-5',
      clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
      wallet: 'M4 7.5h15.5v11H4zM4 7.5l11-3v3M16 13h.5',
      zap: 'M13 3 5 13.5h6L10 21l8-10.5h-6z',
      target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12 12.5v-1',
      arrowUpRight: 'M7 17 17 7M9 7h8v8',
      search: 'M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0zm3 9-4-4',
      chevronRight: 'M9 6l6 6-6 6',
      panelLeft: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM9 4v16m7-11-3 3 3 3',
      panelRight: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM9 4v16m4-11 3 3-3 3',
      checklist: 'M9 6h12M9 12h12M9 18h12M3 6l1 1 2-2M3 12l1 1 2-2M3 18l1 1 2-2',
      x: 'M18 6 6 18M6 6l12 12',
      shield: 'M12 3.5l7.5 3v5.5c0 4.5-3.2 7.6-7.5 8.5-4.3-.9-7.5-4-7.5-8.5V6.5zM9 12l2 2 4-4',
      lock: 'M6 11h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2zm2 0V8a4 4 0 1 1 8 0v3',
      funnel: 'M3 5h18l-7 8v5l-4 2v-7L3 5z',
      sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 3v2M12 19v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M3 12h2M19 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
      moon: 'M20 14.5A8 8 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5z',
    };

    const Icon = ({ name, size = 16, className = '' }) => h('svg', {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.7,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      className: className || undefined,
      'aria-hidden': true,
    }, h('path', { d: iconPaths[name] || iconPaths.dashboard }));

    const SidebarIcon = props => h(Icon, { name: 'dashboard', size: props?.size || 16 });

    const formatTime = (value, timezone = 'Asia/Shanghai') => {
      if (!value) return '—';
      const ms = Date.parse(value);
      if (!Number.isFinite(ms)) return '—';
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone: timezone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).format(new Date(ms));
    };

    const formatClock = (value, timezone = 'Asia/Shanghai') => {
      if (!value) return '—';
      const ms = Date.parse(value);
      if (!Number.isFinite(ms)) return '—';
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).format(new Date(ms));
    };

    const statusMeta = {
      ok: { label: '运行正常', tone: 'green' },
      delayed: { label: '数据延迟', tone: 'orange' },
      unconfigured: { label: '待接入', tone: '' },
      disabled: { label: '已停用', tone: '' },
      forbidden: { label: '无权限', tone: '' },
    };

    const attendanceMeta = {
      present: { label: '出勤', tone: 'green' },
      late: { label: '迟到', tone: 'orange' },
      absent: { label: '缺勤', tone: 'red' },
      leave: { label: '请假', tone: 'blue' },
      'off-duty': { label: '休息', tone: '' },
      unknown: { label: '未知', tone: '' },
    };

    // Pluggable per-department frontend view registry:
    // Any department plugin (HR, AM, Production, etc.) can register its own React renderer
    // via window.__DSH_BOSS_BOARD__.registerDepartmentView(id, { label, order, render })
    // without touching Boss Board shell or Sales view code.
    const viewRegistry = (() => {
      const views = new Map();
      const listeners = new Set();
      const emit = () => { for (const fn of listeners) fn(); };
      const api = {
        registerDepartmentView(id, descriptor) {
          if (typeof id !== 'string' || !id || typeof descriptor?.render !== 'function') return () => {};
          views.set(id, { id, ...descriptor });
          emit();
          return () => {
            if (views.get(id)?.render === descriptor.render) {
              views.delete(id);
              emit();
            }
          };
        },
        unregisterDepartmentView(id) {
          if (views.delete(id)) emit();
        },
        getDepartmentView(id) {
          return views.get(id) || null;
        },
        listDepartmentViews() {
          return [...views.values()];
        },
        subscribe(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      };
      if (typeof window !== 'undefined') {
        const existing = window.__DSH_BOSS_BOARD__;
        if (existing?._queued) {
          for (const [id, desc] of existing._queued) api.registerDepartmentView(id, desc);
        }
        window.__DSH_BOSS_BOARD__ = api;
        window.addEventListener('dsh-boss-board:register-view', event => {
          const detail = event?.detail;
          if (detail?.id && typeof detail?.render === 'function') {
            api.registerDepartmentView(detail.id, detail);
          }
        });
      }
      return api;
    })();

    class DepartmentErrorBoundary extends Component {
      constructor(props) {
        super(props);
        this.state = { crashed: false, message: '' };
      }
      static getDerivedStateFromError(error) {
        return { crashed: true, message: error?.message || '部门视图渲染异常' };
      }
      componentDidUpdate(prevProps) {
        if (prevProps.resetKey !== this.props.resetKey && this.state.crashed) {
          this.setState({ crashed: false, message: '' });
        }
      }
      render() {
        if (this.state.crashed) {
          return h('section', { className: 'bb-card bb-card-dashed', role: 'alert' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile', 'data-tone': 'orange' }, h(Icon, { name: 'alert' })),
                h('h3', null, (this.props.label || '部门') + '自定义前端视图发生异常（已自动隔离）')),
              h('button', {
                type: 'button',
                className: 'bb-btn',
                onClick: () => this.props.onFallback?.(),
              }, '改用默认视图')),
            h('p', { className: 'bb-meta-line', style: { margin: 0 } },
              '不影响老板看板与其他部门。错误信息：' + this.state.message));
        }
        return this.props.children;
      }
    }

    const qualityCopy = {
      perfunctory_reply: '回复偏敷衍',
      over_promise: '疑似承诺过头',
      missing_discovery: '关键问题未问全',
      contact_limit_breach: '触达了拒联客户',
      private_contact: '引导私下联系',
      private_payment: '引导私下付款',
      illegal_promise: '违规承诺',
      outcome_promise: '承诺效果',
      ad_absolute: '广告法极限词',
      service_attitude: '服务态度违规',
    };

    const dailyTone = text => {
      if (!text || text === '今天没业务') return '';
      if (text === '已上传') return 'green';
      if (text.includes('待确认')) return 'orange';
      if (text.includes('改动') || text.includes('待上传')) return 'blue';
      return 'orange';
    };

    const stageToneMap = {
      new: 'blue',
      contacting: 'amber',
      proposal: 'purple',
      appointed: 'cyan',
      won: 'green',
    };

    const healthMeta = status => {
      if (status === 'danger') return { label: '封控风险', tone: 'red' };
      if (status === 'warning') return { label: '需注意', tone: 'orange' };
      if (status === 'healthy') return { label: '健康', tone: 'green' };
      return { label: '未观测', tone: '' };
    };

    function classifyFocusDate(nextAt, todayStr) {
      if (!nextAt) return { text: '时间待核对', tone: '' };
      const day = String(nextAt).slice(0, 10);
      if (day < todayStr) return { text: '待核对 · ' + day.slice(5), tone: 'red' };
      if (day === todayStr) return { text: '今日待跟', tone: 'orange' };
      return { text: day.slice(5), tone: 'blue' };
    }

    // Embedded 46px Precision Mini Vector Ring for Row 1 KPI cells (Zero Glow)
    function MiniVectorRing({ pct, innerPct = null, tone = 'blue', innerTone = 'green', label }) {
      const outer = Math.max(0, Math.min(100, Math.round(pct)));
      const inner = innerPct == null ? null : Math.max(0, Math.min(100, Math.round(innerPct)));
      const r1 = 19;
      const c1 = 2 * Math.PI * r1;
      const r2 = 13.5;
      const c2 = 2 * Math.PI * r2;
      return h('div', { className: 'bb-mini-ring', 'aria-hidden': true },
        h('svg', { width: 46, height: 46, viewBox: '0 0 46 46' },
          h('circle', { cx: 23, cy: 23, r: r1, fill: 'none', stroke: 'var(--bb-track)', strokeWidth: 4 }),
          inner !== null && h('circle', { cx: 23, cy: 23, r: r2, fill: 'none', stroke: 'var(--bb-track)', strokeWidth: 3 }),
          h('circle', {
            cx: 23, cy: 23, r: r1, fill: 'none', strokeWidth: 4, strokeLinecap: 'round',
            className: 'bb-ring-arc', 'data-tone': tone,
            strokeDasharray: c1.toFixed(1), strokeDashoffset: (c1 * (1 - outer / 100)).toFixed(1),
            transform: 'rotate(-90 23 23)',
          }),
          inner !== null && h('circle', {
            cx: 23, cy: 23, r: r2, fill: 'none', strokeWidth: 3, strokeLinecap: 'round',
            className: 'bb-ring-arc', 'data-tone': innerTone,
            strokeDasharray: c2.toFixed(1), strokeDashoffset: (c2 * (1 - inner / 100)).toFixed(1),
            transform: 'rotate(-90 23 23)',
          })),
        label != null && h('span', { className: 'bb-mini-ring-val bb-num' }, label));
    }

    let bbMobileToken = null;
    async function bbGetMobileToken() {
      if (bbMobileToken && bbMobileToken.expiresAt - Date.now() > 60000) return bbMobileToken.token;
      const res = await fetch('/sales/team-api/pc-mobile-session', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.token) throw new Error(data?.error || '只读查看通道暂未开通');
      bbMobileToken = { token: data.token, expiresAt: typeof data.expiresAt === 'number' ? data.expiresAt : Date.now() + 25 * 60000 };
      return bbMobileToken.token;
    }
    async function bbMobileJson(path, signal) {
      const token = await bbGetMobileToken();
      const res = await fetch('/sales/m-api' + path, { headers: { accept: 'application/json', authorization: 'Bearer ' + token }, signal });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw Object.assign(new Error(data?.error || '读取客户档案失败'), { status: res.status, code: data?.code });
      return data;
    }
    async function bbMobileBlob(url, signal) {
      const resource = new URL(url, window.location.href);
      if (resource.origin !== window.location.origin || !resource.pathname.startsWith('/sales/m-api/')) throw new Error('请从客户工作台核对原件');
      const token = await bbGetMobileToken();
      const res = await fetch(resource, { headers: { authorization: 'Bearer ' + token }, signal, redirect: 'error' });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw Object.assign(new Error(res.status === 410 ? '原图已过 30 天留存期' : data?.error || '媒体加载失败'), { status: res.status, code: data?.code });
      }
      return res.blob();
    }

    const portraitKeys = [
      ['city', '所在城市'],
      ['subject', '经营科目'],
      ['scale', '校区规模'],
      ['needDirection', '核心需求'],
      ['blocker', '未转化卡点'],
      ['decision', '决策人关系'],
    ];

    function ReadOnlyCustomerDrawer({ target, onClose, onNavigate }) {
      const [detail, setDetail] = useState(null);
      const [portrait, setPortrait] = useState(null);
      const [evidence, setEvidence] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [imgPreview, setImgPreview] = useState(null);
      const [audioMap, setAudioMap] = useState({});
      const blobs = useRef([]);
      const mediaController = useRef(null);
      const [plans, setPlans] = useState(null);

      useEffect(() => {
        const controller = new AbortController();
        setLoading(true); setError(''); setDetail(null); setPortrait(null); setEvidence(null); setImgPreview(null); setAudioMap({});
        mediaController.current = controller;
        setPlans(null);
        const cid = encodeURIComponent(target.id);
        Promise.all([
          bbMobileJson('/customers/' + cid, controller.signal),
          bbMobileJson('/customers/' + cid + '/portrait', controller.signal).catch(() => null),
          bbMobileJson('/customers/' + cid + '/evidence?limit=30', controller.signal).catch(() => null),
          bbMobileJson('/customers/' + cid + '/followups', controller.signal).catch(() => null),
        ]).then(([d, p, ev, tasks]) => {
          if (controller.signal.aborted) return;
          setDetail(d); setPortrait(p); setEvidence(ev); setPlans(tasks); setLoading(false);
        }, err => {
          if (!controller.signal.aborted) { setError(err?.message || '暂无法读取客户详情'); setLoading(false); }
        });
        return () => {
          controller.abort();
          for (const u of blobs.current) { try { URL.revokeObjectURL(u); } catch {} }
          blobs.current = [];
        };
      }, [target.id]);

      async function openImage(url) {
        setImgPreview({ loading: true, url: '', error: '' });
        try {
          const signal = mediaController.current.signal;
          const blob = await bbMobileBlob(url, signal);
          if (signal.aborted) return;
          const obj = URL.createObjectURL(blob);
          blobs.current.push(obj);
          setImgPreview({ loading: false, url: obj, error: '' });
        } catch (err) {
          setImgPreview({ loading: false, url: '', error: err?.message || '原图加载失败' });
        }
      }
      async function loadAudio(rec) {
        if (!rec?.mediaUrl || audioMap[rec.recordingId]?.url) return;
        setAudioMap(cur => ({ ...cur, [rec.recordingId]: { loading: true } }));
        try {
          const signal = mediaController.current.signal;
          const blob = await bbMobileBlob(rec.mediaUrl, signal);
          if (signal.aborted) return;
          const obj = URL.createObjectURL(blob);
          blobs.current.push(obj);
          setAudioMap(cur => ({ ...cur, [rec.recordingId]: { url: obj } }));
        } catch (err) {
          setAudioMap(cur => ({ ...cur, [rec.recordingId]: { error: err?.message || '录音加载失败' } }));
        }
      }

      const cust = detail?.customer;
      const mediaLink = label => target.drilldown?.webHref
        ? h('button', { type: 'button', className: 'bb-btn-link', onClick: () => onNavigate?.(target.drilldown) }, '在工作台' + label)
        : h('span', { className: 'bb-meta-line' }, '请到客户工作台' + label);
      const stageMap = { new: '新客 · 待上传', contacting: '沟通中', proposal: '方案报价', appointed: '已约时间', sleeping: '休眠', lost: '已流失', won: '已成交' };
      const messages = evidence?.messages || [];
      const recordings = evidence?.recordings || [];
      const pFields = portrait?.fields || null;

      return h('div', { className: 'bb-drawer-backdrop', onClick: e => { if (e.target === e.currentTarget) onClose(); } },
        h('aside', { className: 'bb-drawer', role: 'dialog', 'aria-label': '只读客户档案抽屉' },
          h('div', { className: 'bb-drawer-head' },
            h('div', { style: { display: 'grid', gap: '4px', minWidth: 0 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                target.grade && h('span', { className: 'bb-pill', 'data-grade': target.grade }, target.grade + ' 级'),
                h('h3', null, cust?.name || target.name),
                h('span', { className: 'bb-pill', 'data-tone': 'orange' }, '只读')),
              h('span', { className: 'bb-meta-line' }, [
                cust?.wecomAccountName,
                cust?.ownerName && '负责：' + cust.ownerName,
                cust?.stage && (stageMap[cust.stage] || cust.stage),
              ].filter(Boolean).join(' · ')),
              (detail?.portraitSummary || portrait?.summary) && h('span', { className: 'bb-meta-line' }, detail?.portraitSummary || portrait?.summary)),
            h('div', { style: { display: 'flex', gap: '6px', flex: 'none' } },
              target.drilldown && h('button', { type: 'button', className: 'bb-btn', onClick: () => onNavigate?.(target.drilldown) }, '工作台打开', h(Icon, { name: 'arrowUpRight', size: 13 })),
              h('button', { type: 'button', className: 'bb-btn bb-btn-ghost', onClick: onClose, 'aria-label': '关闭抽屉' }, h(Icon, { name: 'x', size: 15 })))),
          loading && h('div', { className: 'bb-meta-line' }, '正在通过只读通道读取一客一档、6 维画像与聊天证据…'),
          error && h('div', { className: 'bb-drawer-section' },
            h('span', { className: 'bb-meta-line' }, error),
            target.drilldown && h('button', { type: 'button', className: 'bb-btn', onClick: () => onNavigate?.(target.drilldown) }, '直接跳往工作台查看', h(Icon, { name: 'arrowUpRight', size: 13 }))),
          cust && h(Fragment, null,
            h('div', { className: 'bb-drawer-section' },
              h('h4', null, '跟进计划 · 只读'),
              cust.contactRestricted && h('span', { className: 'bb-pill', 'data-tone': 'orange' }, '勿扰 · 暂停主动联系'),
              !Array.isArray(plans?.items) ? h('span', { className: 'bb-meta-line' }, '没有取得计划明细，请在工作台核实。')
                : !plans.items.length ? h('span', { className: 'bb-meta-line' }, '暂无计划记录')
                  : plans.items.slice(0, 5).map(task => h('div', { key: task.id },
                    h('span', { className: 'bb-pill' }, ({ open: '待跟进', done: '已完成', retry: '待重排', cancelled: '已取消' })[task.state] || '待核对'),
                    ' ', task.title || '跟进', ' ', task.day || '', ' ', task.start || ''))),
            pFields && h('div', { className: 'bb-drawer-section' },
              h('h4', null, '6 维客户画像'),
              h('div', { className: 'bb-portrait-grid' },
                ...portraitKeys.map(([key, fallbackLabel]) => {
                  const f = pFields[key];
                  const val = f?.value || '未明确';
                  return h('div', { key, className: 'bb-portrait-cell', title: f?.quote ? '原文依据：' + f.quote : undefined },
                    h('small', null, f?.label || fallbackLabel),
                    h('strong', { style: { opacity: f?.value ? 1 : 0.42 } }, val),
                    f?.quote && h('span', { className: 'bb-portrait-quote' }, '“' + f.quote + '”'));
                }))),
            h('div', { className: 'bb-drawer-section' },
              h('h4', null, '客户标签'),
              h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px' } },
                ...(cust.systemTags || []).map(t => h('span', { key: 's:' + t, className: 'bb-pill', 'data-tone': 'orange' }, t)),
                ...(cust.productTags || []).map(t => h('span', { key: 'p:' + t, className: 'bb-pill', 'data-tone': 'blue' }, t)),
                ...(cust.customTags || []).map(t => h('span', { key: 'c:' + t, className: 'bb-pill' }, t)))),
            recordings.length > 0 && h('div', { className: 'bb-drawer-section' },
              h('h4', null, '通话录音（' + recordings.length + ' 条）'),
              ...recordings.map(rec => {
                const slot = audioMap[rec.recordingId];
                return h('div', { key: rec.recordingId, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                  h('span', { className: 'bb-meta-line bb-num' }, formatTime(rec.occurredAt) + (Number.isFinite(rec.duration) ? ' · ' + Math.round(rec.duration) + '秒' : '')),
                  standaloneMode ? mediaLink('播放录音') : slot?.url ? h('audio', { controls: true, autoPlay: true, src: slot.url, style: { height: '30px', width: '100%' } })
                    : slot?.error ? h('span', { className: 'bb-meta-line' }, slot.error)
                      : h('button', { type: 'button', className: 'bb-btn', disabled: Boolean(slot?.loading), onClick: () => void loadAudio(rec) }, slot?.loading ? '加载中…' : '播放录音'));
              })),
            imgPreview && h('div', { className: 'bb-drawer-section' },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
                h('h4', null, '聊天截图原图'),
                h('button', { type: 'button', className: 'bb-btn', onClick: () => setImgPreview(null) }, '收起')),
              imgPreview.loading && h('span', { className: 'bb-meta-line' }, '正在加载加密原图…'),
              imgPreview.error && h('span', { className: 'bb-meta-line' }, imgPreview.error),
              imgPreview.url && h('img', { src: imgPreview.url, alt: '截图原图', className: 'bb-drawer-img' })),
            h('div', { className: 'bb-drawer-section' },
              h('h4', null, '最近聊天证据（' + Math.min(messages.length, 15) + ' 条）'),
              messages.length > 0
                ? h('ul', { className: 'bb-drawer-bubbles' }, ...messages.slice(0, 15).map(m => h('li', { key: m.id, className: 'bb-drawer-bubble', 'data-side': m.direction === 'outgoing' ? 'outgoing' : 'incoming' },
                  h('span', null, m.content || '[非文本消息]'),
                  h('small', null,
                    h('span', null, (m.direction === 'outgoing' ? '销售' : m.direction === 'incoming' ? '客户' : '方向待核对') + ' · ' + formatTime(m.occurredAt)),
                    m.imageUrl && (standaloneMode ? mediaLink('查看原图') : h('button', { type: 'button', className: 'bb-btn-link', onClick: () => void openImage(m.imageUrl) }, '查看原图'))))))
                : h('span', { className: 'bb-meta-line' }, evidence ? '暂无已入档聊天证据' : '没有取得聊天证据，请稍后重试。')),
            (cust.events || []).length > 0 && h('div', { className: 'bb-drawer-section' },
              h('h4', null, '最近跟进动态'),
              ...cust.events.slice(0, 6).map((ev, i) => h('div', { key: i, style: { fontSize: '12.5px', display: 'grid', gap: '2px', borderTop: i ? '1px solid var(--bb-line-soft)' : 'none', paddingTop: i ? '6px' : 0 } },
                h('span', { className: 'bb-meta-line' }, (ev.actor || '系统') + ' · ' + String(ev.at || '').slice(5, 16).replace('T', ' ')),
                h('span', null, ev.text || '—')))))));
    }

    // 页内确认层，沿用看板弹层样式。内嵌窗口会拦掉浏览器自带弹窗。
    function BoardConfirm({ text, onCancel, onConfirm }) {
      return h('div', {
        className: 'bb-modal-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-label': '请确认',
        onClick: e => { if (e.target === e.currentTarget) onCancel(); },
        onKeyDown: e => { if (e.key === 'Escape') { e.stopPropagation(); onCancel(); } },
      },
        h('div', { className: 'bb-modal', style: { width: 'min(400px, 100%)' } },
          h('p', { style: { margin: 0 } }, text),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
            h('button', { type: 'button', className: 'bb-btn', onClick: onCancel }, '取消'),
            h('button', { type: 'button', className: 'bb-btn bb-btn-primary', autoFocus: true, onClick: onConfirm }, '确认'))));
    }

    const cohortBuckets = [
      ['followed', '有跟进依据', 'green'], ['timePending', '时间待核', 'blue'],
      ['attemptOnly', '仅尝试联系', 'orange'], ['noEvidence', '暂无跟进依据', 'red'],
    ];
    const cohortDetails = [
      ['first', '首次新客'], ['unknownFirst', '首获待核'], ['transferred', '已转交'],
      ['restricted', '勿扰'], ['closed', '已结案'], ['outOfPool', '已移出跟进池'], ['unassigned', '待分配'],
    ];

    // The legacy bundle runs without module imports. Keep this boundary in sync with cohortSummary.
    function validCohort(c, asOf) {
      if (c?.schemaVersion !== 1 || !['ok', 'partial'].includes(c.status) ||
          typeof c.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(c.date)) return false;
      const [start, end, at] = [c.window?.start, c.window?.end, c.asOf].map(value =>
        typeof value === 'string' ? Date.parse(value) : NaN);
      if (end - start !== 86400000 || new Date(end).toISOString() !== c.date + 'T14:00:00.000Z' ||
          !(at >= end && at - end < 86400000) || new Date(at).toISOString() !== asOf) return false;
      const count = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
      if (!count(c.total, Number.MAX_SAFE_INTEGER) || !count(c.actionable, c.total) ||
          [...cohortBuckets, ...cohortDetails].some(([key]) => !count(c[key], c.total)) ||
          c.followed + c.attemptOnly + c.noEvidence + c.timePending !== c.total ||
          c.first + c.unknownFirst > c.total || c.actionable > c.noEvidence + c.attemptOnly) return false;
      const version = Object.hasOwn(c, 'actionableRuleVersion');
      if (version && !['legacy-v1', 'disposition-v1'].includes(c.actionableRuleVersion)) return false;
      if (Object.hasOwn(c, 'waived') && (!version || !count(c.waived, c.total))) return false;
      return !Object.hasOwn(c, 'shadowActionable') ||
        (version && c.actionableRuleVersion === 'legacy-v1' && count(c.shadowActionable, c.actionable));
    }

    function cohortStack(c) {
      if (!Number.isFinite(c?.total) || c.total <= 0) return null;
      return h('div', { className:'bb-cohort-stack', 'aria-hidden':true },
        ...cohortBuckets.map(([key, label, tone]) => {
          const value = c[key];
          const known = Number.isFinite(value) && value >= 0 && value <= c.total;
          return h('span', { key, 'data-tone':tone, title:known ? label + ' ' + value + ' 位' : undefined,
            style:{ width:known ? (value / c.total * 100) + '%' : '0%' } });
        }));
    }

    function cohortCard(c, range, asOf) {
      if (range !== 'today' || c === undefined) return null;
      if (!validCohort(c, asOf)) return h('p', { className: 'bb-cohort', role: 'status' },
        '上个业务日进线跟踪暂不可用，请稍后刷新。');
      const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai',
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
      const time = value => clock.format(Date.parse(value));
      const details = cohortDetails.filter(([key]) => c[key] > 0);
      if (Object.hasOwn(c, 'waived')) details.push(['waived', '本次无需上传']);
      if (Object.hasOwn(c, 'shadowActionable')) details.push(['shadowActionable', '影子口径可复核']);
      return h('section', { className: 'bb-cohort', 'aria-label': '上个业务日进线' },
        h('div', { className: 'bb-cohort-head' },
          h('h2', null, '上个业务日进线 · ', c.total, ' 位'),
          c.status === 'partial' && h('span', { className: 'bb-pill', 'data-tone': 'orange' }, '数据不全，仅供参考'),
          h('span', null, time(c.window.start), ' 至 ', time(c.window.end), ' · 跟进截至 ', time(asOf), '（北京时间）')),
        h('dl', null, ...[...cohortBuckets, ['actionable', '可复核', c.actionable > 0 ? 'red' : 'green']].map(([key, label, tone]) =>
          h('div', { key, 'data-tone':tone },
            h('dt', null, label), h('dd', { className: 'bb-num' }, c[key], ' 位')))),
        h('div', { className: 'bb-cohort-notes' },
          ...details.map(([key, label]) => h('span', { key }, label, ' ', c[key], ' 位')),
          h('span', null, '可复核人数已包含在仅尝试和暂无依据中。补充状态可重叠，暂无依据不代表未联系。')));
    }

    function SalesExecutiveView({ dept, period, range, asOf, timezone, onNavigate, section = 'all', onSectionChange }) {
      const showOverview = section === 'all' || section === 'overview';
      const showTeam = section === 'all' || section === 'team';
      const [alertFilter, setAlertFilter] = useState('all');
      const [focusGrade, setFocusGrade] = useState('all');
      const [poolScope, setPoolScope] = useState('all');
      const [matrixQuery, setMatrixQuery] = useState('');
      const [onlyIssues, setOnlyIssues] = useState(false);
      const [showDiverge, setShowDiverge] = useState(true);
      const [handledOverrides, setHandledOverrides] = useState({});
      const [radarBusy, setRadarBusy] = useState(false);
      const [radarNote,setRadarNote] = useState(null);
      const [pendingMark, setPendingMark] = useState(null);
      const radarWrite = useRef(null);
      useEffect(() => {
        setHandledOverrides({});
        setPendingMark(null);
        setRadarNote(null);
        setRadarBusy(false);
        return () => { radarWrite.current?.abort(); radarWrite.current=null; };
      },[dept]);
      const [drawerCustomer, setDrawerCustomer] = useState(null);
      const [selectedPersonId, setSelectedPersonId] = useState('');
      const [account, setAccount] = useState('');
      const accountKey = row => row.corpId && row.userId ? row.corpId + ':' + row.userId : '';
      const matchesScope = row => account ? (accountKey(row) || row.wecomAccount) === account
        : !selectedPersonId || row.personId === selectedPersonId;
      function clearScope() { setAccount(''); setSelectedPersonId(''); }
      function selectMode(mode) { clearScope(); setTeamViewMode(mode); }
      function rowEvents(key, setter) {
        if (!key) return {};
        const toggle = () => { setter(cur => cur === key ? '' : key); setAlertFilter('all'); setFocusGrade('all'); };
        return { tabIndex: 0, onClick: toggle, onKeyDown(event) {
          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); }
        } };
      }

      const byWecomAccount = Array.isArray(dept.byWecomAccount) ? dept.byWecomAccount : [];
      const bySales = Array.isArray(dept.bySales) ? dept.bySales : [];
      const hasV2Matrix = byWecomAccount.length > 0 || bySales.length > 0;
      const [teamViewMode, setTeamViewMode] = useState(() => (byWecomAccount.length > 0 ? 'accounts' : 'sales'));

      const metricsById = useMemo(
        () => new Map((dept.metrics || []).map(row => [row.metricId, row])),
        [dept.metrics],
      );
      const getMetric = id => metricsById.get(id);
      const v2Summary = dept.v2Summary || {};
      const members = dept.members || [];
      const memberById = useMemo(() => new Map(members.map(m => [m.personId, m])), [members]);
      const dailyByPerson = useMemo(() => new Map(members.map(m => [m.personId, m.daily || '—'])), [members]);

      // V2 Funnel: Period Flow (4 stages) + Auto Bottleneck Detection
      const flowRows = useMemo(() => {
        if (Array.isArray(dept.v2Funnel?.flow) && dept.v2Funnel.flow.length > 0) {
          return dept.v2Funnel.flow;
        }
        return [
          { key: 'added', label: '新加好友', count: v2Summary.newCustomers ?? getMetric('sales.funnel.wechatAdded')?.value },
          { key: 'firstContacted', label: '已首联', count: getMetric('sales.funnel.firstContacted')?.value },
          { key: 'effectiveComm', label: '有效沟通', count: getMetric('sales.funnel.communicationConfirmed')?.value },
          { key: 'won', label: '已登记成交', count: getMetric('sales.funnel.sales')?.value },
        ];
      }, [dept.v2Funnel, v2Summary, metricsById]);
      const flowMax = Math.max(1, ...flowRows.map(s => s.count || 0));

      const stageSnapshot = useMemo(() => (
        Array.isArray(dept.v2Funnel?.stages) && dept.v2Funnel.stages.length > 0 ? dept.v2Funnel.stages : []
      ), [dept.v2Funnel]);
      const pool = dept.customerPool || null;
      const shownStages = pool && poolScope === 'all' && Array.isArray(pool.stagesAll) && pool.stagesAll.length > 0
        ? pool.stagesAll : stageSnapshot;
      const shownClosed = pool && poolScope === 'all' && pool.closedAll ? pool.closedAll : dept.v2Funnel?.closed;
      const stageTotal = shownStages.reduce((sum, s) => sum + (s.count || 0), 0);
      const closedCounts = shownClosed;

      // Alerts & Radar
      const rawAlerts = dept.alerts || [];
      const alertKeyOf = (row, idx) => row.id || (row.category + ':' + (row.personId || '') + ':' + (row.label || idx));
      const isAlertHandled = (row, idx) => {
        const key = alertKeyOf(row, idx);
        return Object.hasOwn(handledOverrides, key) ? handledOverrides[key] : Boolean(row.handled);
      };
      async function postRadarHandled(payload,patch) {
        if (radarBusy || radarWrite.current) return;
        const request = radarWrite.current = new AbortController();
        setRadarBusy(true);
        setRadarNote(null);
        const init = {
          method:'POST',signal:AbortSignal.any([request.signal,AbortSignal.timeout(18000)]),
          headers:{'content-type':'application/json',accept:'application/json'},
          body:JSON.stringify(payload),
        };
        try {
          let response = await fetch('/sales/team-api/boss-radar',init);
          if (!standaloneMode && [401,404].includes(response.status)) response = await fetch('/api/sales/boss-radar',init);
          const data = await response.json().catch(()=>null);
          if (request.signal.aborted) return;
          if (!response.ok || data?.ok !== true || !data.handled || typeof data.handled !== 'object' ||
              Array.isArray(data.handled) || !Object.entries(patch).every(([id,marked]) =>
                marked ? Object.hasOwn(data.handled,id) && Boolean(data.handled[id]?.at) : !Object.hasOwn(data.handled,id))) {
            return setRadarNote({error:true,text:response.status===403 ? '当前账号无权处理提醒。' : '没有取得处理回执，请刷新核对后重试。'});
          }
          setHandledOverrides(prev=>({...prev,...patch}));
          setRadarNote({text:payload.action==='unmark' ? '已恢复这条提醒' : '已处理 ' + Object.keys(patch).length + ' 条提醒'});
        } catch {
          if (!request.signal.aborted) setRadarNote({error:true,text:'处理结果未确认，请刷新核对。'});
        } finally {
          if (radarWrite.current===request) { radarWrite.current=null; setRadarBusy(false); }
        }
      }
      function toggleAlertHandled(row,idx) {
        if (!row.id) return;
        const next = !isAlertHandled(row,idx);
        void postRadarHandled(next ? { action:'mark', id:row.id, label:formatAlertText(row) } :
          { action:'unmark', id:row.id },{[row.id]:next});
      }
      function markShownHandled() {
        const targets = shownAlerts.filter((row,idx)=>row.id && !isAlertHandled(row,idx));
        if (!targets.length || radarBusy) return;
        // 打开确认层时就定下这一批，期间看板刷新也只提交已确认的条目。
        setPendingMark(targets.map(row=>({id:row.id,label:formatAlertText(row)})));
      }
      function confirmMark() {
        const items = pendingMark;
        setPendingMark(null);
        if (items?.length) void postRadarHandled({action:'mark-many',items},Object.fromEntries(items.map(item=>[item.id,true])));
      }
      const alertGroup = cat => ({ customer: 'customer', people: 'people', daily: 'people', quality: 'people', system: 'system' })[cat] || 'people';
      const alertOrder = { customer: 0, people: 1, system: 2 };
      const alertRank = row => (row.category === 'system' && row.severity === 'danger') ? -1 : (alertOrder[alertGroup(row.category)] ?? 9);
      const teamAlerts = rawAlerts.filter((row, idx) => !isAlertHandled(row, idx));
      const alerts = teamAlerts.filter(matchesScope);
      const handledAlerts = rawAlerts.filter((row, idx) => isAlertHandled(row, idx) && matchesScope(row));
      const sortedAlerts = useMemo(() => [...alerts].sort((a, b) => alertRank(a) - alertRank(b)), [alerts]);
      const alertCounts = useMemo(() => ({
        all: alerts.length,
        customer: alerts.filter(a => alertGroup(a.category) === 'customer').length,
        people: alerts.filter(a => alertGroup(a.category) === 'people').length,
        system: alerts.filter(a => alertGroup(a.category) === 'system').length,
        handled: handledAlerts.length,
      }), [alerts, handledAlerts]);
      const shownAlerts = (alertFilter === 'handled'
        ? handledAlerts
        : sortedAlerts.filter(a => alertFilter === 'all' || alertGroup(a.category) === alertFilter));

      function formatAlertText(row) {
        const who = memberById.get(row.personId)?.name || '销售成员';
        if (row.category === 'daily') return who + ' 日报：' + row.label;
        if (row.category === 'quality') return who + '：' + (qualityCopy[row.riskCategory] || row.label);
        if (['customer', 'people', 'system'].includes(row.category)) return row.label;
        return who + '：' + row.label;
      }
      const alertDotTone = row => {
        if (row?.severity === 'danger') return 'red';
        return ({ customer: 'red', people: 'orange', daily: 'orange', quality: 'purple', system: '' })[row?.category] || '';
      };
      const alertAction = cat => ({ customer: '打开客户', quality: '核对', system: '去处理' })[cat] || '查看';

      // Focus S/A Wall
      const focusRows = (dept.focus || []).filter(matchesScope);
      const todayStr = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone || 'Asia/Shanghai' }).format(new Date());
      const sCount = focusRows.filter(r => r.grade === 'S').length;
      const aCount = focusRows.filter(r => r.grade === 'A').length;
      const filteredFocus = focusRows.filter(r => focusGrade === 'all' || r.grade === focusGrade);
      const accountLabel = byWecomAccount.find(row => accountKey(row) === account)?.displayName;

      const selectedPersonName = selectedPersonId ? (memberById.get(selectedPersonId)?.name || bySales.find(s => s.personId === selectedPersonId)?.personName || '指定销售') : '';
      const accHealthCounts = byWecomAccount.reduce((acc, r) => {
        if (r.health === 'healthy') acc.healthy += 1;
        else if (r.health === 'warning') acc.warning += 1;
        else if (r.health === 'danger') acc.danger += 1;
        return acc;
      }, { healthy: 0, warning: 0, danger: 0 });
      function renderCommCell(first, eff) {
        return h('span', { className: 'bb-num' }, first ?? '—', ' / ', eff ?? '—');
      }

      // Right Action Rail Tab: defaults to 'radar' when active alerts exist, otherwise 'focus'
      const [selectedRail, setRailTab] = useState(() => (rawAlerts.some(a => !a.handled) ? 'radar' : 'focus'));
      function selectAttention(tab) {
        clearScope();
        setRailTab(tab);
        if (tab === 'focus') setFocusGrade('all');
        else setAlertFilter('all');
        if (section === 'overview') onSectionChange?.('focus');
      }

      const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
      const sa = count(v2Summary.saPipeline ?? getMetric('v2_sa_pipeline')?.value);
      const late = count(v2Summary.saOverdue);
      const health = sa > 0 && late != null && late <= sa ? Math.round(100 * (sa - late) / sa) : null;
      const uploadDone = count(v2Summary.uploadWeekDone ?? getMetric('v2_upload_week_done')?.value);
      const uploadSug = count(v2Summary.uploadSuggested ?? getMetric('v2_upload_suggested')?.value);
      const risk = count(v2Summary.riskyAccounts ?? getMetric('v2_risky_accounts')?.value);
      const redlineCount = count(v2Summary.redlineOpen ?? getMetric('v2_redline_open')?.value);
      const explicitLate = count(pool?.explicitOverduePlans);
      const poolUploadPct = pool && pool.total > 0 ? Math.round((pool.uploadedTotal / pool.total) * 100) : null;
      const todayDue = count(v2Summary.todayFollowup?.dueCustomers);
      const todayDone = count(v2Summary.todayFollowup?.completedCustomers);
      const todayPct = todayDue > 0 && todayDone != null && todayDone <= todayDue ? Math.round((todayDone * 100) / todayDue) : null;
      function metricCell(title, value, unit, hint, pct, tone, activate) {
        return h(activate ? 'button' : 'div', { className: 'bb-kpi-cell', 'data-tone': tone || 'blue',
          ...(activate && { type: 'button', onClick: activate }) },
          h('div', { className: 'bb-kpi-main' },
            h('div', { className: 'bb-kpi-eyebrow' }, title),
            h('div', { className: 'bb-kpi-val bb-num', 'data-tone': tone }, value ?? '—', h('small', null, unit)),
            h('div', { className: 'bb-kpi-sub bb-num' }, hint)),
          pct != null && h(MiniVectorRing, { pct, tone: tone || 'blue', label: pct + '%' }));
      }
      const canViewRedline = hasV2Matrix
        ? [...byWecomAccount, ...bySales].some(r => r.redlineOpen !== null && r.redlineOpen !== undefined)
        : Boolean(getMetric('v2_redline_open'));

      // Matrix filtering & Upload-Driven Diverging Chart (Effective Comm vs Uploaded Coverage — zero fake overdue)
      const activeMode = hasV2Matrix ? teamViewMode : 'legacy';
      const queryLower = matrixQuery.trim().toLowerCase();
      const hasRowIssue = row => (row.explicitOverduePlans || 0) > 0 || (row.redlineOpen || 0) > 0 || ['warning', 'danger'].includes(row.health);
      const isMeaningfulAccount = row => Boolean(
        row.personId || (row.totalCustomers || 0) > 0 || (row.customers || 0) > 0 ||
        (row.newCustomers || 0) > 0 || (row.effectiveComm || 0) > 0 ||
        (row.uploadedCustomers || 0) > 0 || (row.redlineOpen || 0) > 0 ||
        ['warning', 'danger'].includes(row.health)
      );
      const displayWecomAccounts = useMemo(() => {
        const active = byWecomAccount.filter(isMeaningfulAccount);
        return active.length > 0 ? active : byWecomAccount;
      }, [byWecomAccount]);
      const filteredAccounts = displayWecomAccounts.filter(row => {
        if (queryLower && ![row.displayName, row.personName].some(v => String(v || '').toLowerCase().includes(queryLower))) return false;
        if (onlyIssues && !hasRowIssue(row)) return false;
        return true;
      });
      const filteredSales = bySales.filter(row => {
        if (queryLower && ![row.personName, ...(row.accounts || []).map(a => a.displayName)].some(v => String(v || '').toLowerCase().includes(queryLower))) return false;
        if (onlyIssues && !hasRowIssue(row)) return false;
        return true;
      });
      const filteredLegacyMembers = members.filter(m => {
        if (queryLower && !String(m.name || '').toLowerCase().includes(queryLower)) return false;
        if (onlyIssues && !(m.screenshotUpload?.suggested > 0)) return false;
        return true;
      });

      const divergeRows = useMemo(() => {
        const rows = activeMode === 'accounts' ? filteredAccounts : activeMode === 'sales' ? filteredSales : [];
        const raw = rows.slice(0, 8).map(row => ({
          key: activeMode === 'accounts' ? accountKey(row) || row.displayName : row.personId,
          label: activeMode === 'accounts' ? row.displayName || '未关联' : row.personName,
          output: count(row.effectiveComm) ?? 0, outputTip: '所选期间有效沟通',
          uploaded: count(row.uploadedCustomers ?? row.uploadWeekDone) ?? 0, uploadedTip: '已上传沟通材料客户数',
        }));
        const maxOut = Math.max(1, ...raw.map(i => i.output));
        const maxUp = Math.max(1, ...raw.map(i => i.uploaded));
        return raw.map(i => ({
          ...i,
          outPct: i.output > 0 ? Math.max(6, Math.round((i.output / maxOut) * 100)) : 0,
          upPct: i.uploaded > 0 ? Math.max(6, Math.round((i.uploaded / maxUp) * 100)) : 0,
        }));
      }, [activeMode, filteredAccounts, filteredSales, filteredLegacyMembers]);

      function renderPoolCountCell(row) {
        const total = count(row.totalCustomers);
        const active = count(row.customers) ?? 0;
        const hist = count(row.historicalHoldCustomers) ?? 0;
        if (total == null) return h('span', { className: 'bb-num' }, active + ' / +' + (row.newCustomers ?? 0));
        return h('span', { className: 'bb-num', title: '总客资 ' + total + '（日常池 ' + active + ' / 历史池 ' + hist + '）' },
          h('strong', null, total),
          h('small', { style: { color: 'var(--bb-subtle)', marginLeft: '4px' } }, '(' + active + '/' + hist + ')'));
      }
      function renderUploadedCell(row) {
        const up = count(row.uploadedCustomers);
        const un = count(row.unuploadedCustomers);
        if (up == null) return h('span', { className: 'bb-num' }, (row.uploadWeekDone ?? '—') + ' 本周');
        return h('span', { className: 'bb-num', title: '累计已上传 ' + up + ' 位，待上传 ' + (un ?? 0) + ' 位（未上传不代表未联系）' },
          h('span', { className: 'bb-pill', 'data-tone': up > 0 ? 'green' : '' }, up + ' 已传'),
          ' / ',
          h('span', { style: { color: 'var(--bb-muted)' } }, un ?? 0));
      }
      function renderUploadProgress(done, suggested) {
        return h('span', { className: 'bb-num', title: '本周已传 / 当前建议补传' },
          done ?? '—', ' / ', suggested ?? '—');
      }

      const poolFunnelRows = useMemo(() => {
        if (!pool) return [];
        if (poolScope === 'active') {
          const newCount = stageSnapshot.find(s => s.key === 'new')?.count ?? 0;
          const activeProg = stageSnapshot.filter(s => ['contacting', 'proposal', 'appointed'].includes(s.key)).reduce((n, s) => n + (s.count || 0), 0);
          return [
            { key: 'active', label: '日常跟进池', count: pool.activePool, tone: 'blue' },
            { key: 'upActive', label: '在池已上传', count: pool.uploadedActivePool, tone: 'teal' },
            { key: 'newPending', label: '新客 · 待上传', count: newCount, tone: 'orange' },
            { key: 'progActive', label: '沟通 / 方案预约', count: activeProg, tone: 'indigo' },
          ];
        }
        const allProg = (pool.stagesAll || []).filter(s => ['contacting', 'proposal', 'appointed'].includes(s.key)).reduce((n, s) => n + (s.count || 0), 0);
        const allWon = (pool.stagesAll || []).find(s => s.key === 'won')?.count ?? 0;
        return [
          { key: 'total', label: '全量总客资', count: pool.total, tone: 'indigo' },
          { key: 'upAll', label: '已上传沟通材料', count: pool.uploadedTotal, tone: 'blue' },
          { key: 'progAll', label: '推进中 / 方案预约', count: allProg, tone: 'teal' },
          { key: 'wonAll', label: '累计已成交', count: allWon, tone: 'green' },
        ];
      }, [pool, poolScope, stageSnapshot]);
      const poolFunnelMax = Math.max(1, ...poolFunnelRows.map(r => r.count || 0));

      return h(Fragment, null,
        // ROW 1: Upload-Driven Full-Bleed 4-Col Hairline KPI Strip (Zero Fake Overdue)
        showOverview && h('section', { className: 'bb-kpi-band', 'aria-label': '核心经营指标' },
          pool
            ? metricCell('全公司累计总客资', pool.total, '位',
              '日常池 ' + pool.activePool + ' · 历史池 ' + pool.historicalHold + (pool.unclaimedOrFormer ? ' · 待认领/原归属 ' + pool.unclaimedOrFormer : ''),
              null, 'indigo')
            : metricCell('当前在池客资', count(dept.acquisitions?.held) ?? stageTotal, '位', '本期新加好友 ' + (count(v2Summary.newCustomers) ?? 0) + ' 位', null, 'indigo'),
          pool
            ? metricCell('已上传材料客资', pool.uploadedTotal, '位',
              '日常池已传 ' + pool.uploadedActivePool + '/' + pool.activePool + ' · 本周新传 ' + (uploadDone ?? 0) + (pool.waived ? ' · 无需上传 ' + pool.waived : ''),
              poolUploadPct, 'green')
            : metricCell('本周已上传材料', uploadDone, '位已传', '风险企微号 ' + (risk ?? 0) + ' 个', null, risk > 0 ? 'orange' : 'teal'),
          metricCell('S/A 高意向重点池', sa, '位',
            sa === 0 ? '暂无重点客户 · 须客户本人原话' : (health != null ? '未逾期 ' + health + '% · ' : '') + '含老师 ' + count(v2Summary.saTeachers ?? 0) + ' 位 · 近7天无新材料 ' + (uploadSug ?? 0) + ' 位',
            health, 'blue', () => selectAttention('focus')),
          metricCell('真实异常与红线雷达', teamAlerts.length, '条',
            '红线 ' + (redlineCount ?? 0) + ' · 明确计划逾期 ' + (explicitLate ?? 0) + (risk > 0 ? ' · 风险号 ' + risk : ' · 零假逾期') +
              (todayPct != null ? ' · 今日跟进进度 ' + todayDone + '/' + todayDue + ' (' + todayPct + '%)' : ''),
            null, teamAlerts.length ? 'red' : 'green', () => selectAttention('radar'))),

        showOverview && !dept.boardSummaryOnly && cohortCard(dept.cohort, range, asOf),
        showOverview && h('div', { className: 'bb-grid-row bb-row-analytics' },
          pool
            ? h('section', { className: 'bb-pane', 'aria-label': '全公司客资总盘构成与上传转化' },
              h('div', { className: 'bb-pane-head' },
                h('div', { className: 'bb-pane-title' },
                  h('span', { className: 'bb-dot', 'data-tone': 'indigo' }),
                  h('h2', null, '全公司客资总盘构成与上传转化')),
                h('div', { className: 'bb-seg', role: 'group', 'aria-label': '切换全量总盘与日常跟进池' },
                  h('button', { type: 'button', 'aria-pressed': poolScope === 'all', onClick: () => setPoolScope('all') }, '全量总盘 (' + pool.total + ')'),
                  h('button', { type: 'button', 'aria-pressed': poolScope === 'active', onClick: () => setPoolScope('active') }, '日常跟进池 (' + pool.activePool + ')'))),
              h('div', { className: 'bb-pool-grid' },
                h('div', { className: 'bb-pool-stat', 'data-tone': 'blue' },
                  h('small', null, '日常跟进池（活跃）'), h('strong', { className: 'bb-num' }, pool.activePool + ' 位')),
                h('div', { className: 'bb-pool-stat', 'data-tone': 'indigo' },
                  h('small', null, '历史归档池（可唤醒）'), h('strong', { className: 'bb-num' }, pool.historicalHold + ' 位')),
                h('div', { className: 'bb-pool-stat', 'data-tone': pool.unclaimedOrFormer > 0 ? 'orange' : undefined },
                  h('small', null, '待认领 / 原归属'), h('strong', { className: 'bb-num' }, pool.unclaimedOrFormer + ' 位'))),
              h('div', { className: 'bb-funnel' },
                ...poolFunnelRows.map((row, i) => h('div', { key: row.key, className: 'bb-funnel-row' },
                  h('span', { className: 'bb-funnel-name' }, row.label),
                  h('div', { className: 'bb-funnel-track' },
                    h('div', { className: 'bb-funnel-bar', 'data-stage': String(i),
                      style: { width: (100 * (row.count || 0) / poolFunnelMax) + '%' } })),
                  h('span', { className: 'bb-funnel-val bb-num' }, row.count ?? 0, h('small', null, '位'))))))
            : h('section', { className: 'bb-pane', 'aria-label': '本期业务量' },
              h('div', { className: 'bb-pane-head' }, h('div', { className: 'bb-pane-title' }, h('h2', null, '本期业务量')),
                h('span', { className: 'bb-meta-line' }, '各项独立统计，含老客户')),
              h('div', { className: 'bb-funnel' },
                ...flowRows.map((stage, i) => h('div', { key: stage.key, className: 'bb-funnel-row', title: stage.definition },
                  h('span', { className: 'bb-funnel-name' }, stage.label),
                  h('div', { className: 'bb-funnel-track' },
                    h('div', { className: 'bb-funnel-bar', 'data-stage': String(i),
                      style: { width: (100 * (count(stage.count) ?? 0) / flowMax) + '%' } })),
                  h('span', { className: 'bb-funnel-val bb-num' }, count(stage.count) ?? '—', h('small', null, stage.key === 'won' ? '单' : '位')))))),
          // Right: Stage Distribution (Switchable 全量总盘 / 日常跟进池) + Period Business Volume
          h('section', { className: 'bb-pane', 'aria-label': '当前客户阶段分布' },
            h('div', { className: 'bb-pane-head' },
              h('div', { className: 'bb-pane-title' },
                h('h2', null, pool && poolScope === 'all' ? '全量总盘阶段分布' : '日常跟进池阶段分布')),
              h('span', { className: 'bb-pill bb-num' }, shownStages.length ? '共 ' + stageTotal + ' 位' : '暂无快照')),
            !shownStages.length && h('div', { className: 'bb-meta-line', style: { padding: '6px 0' } }, '当前暂无客户阶段快照'),
            shownStages.length > 0 && h('div', { className: 'bb-stage-legend' },
              ...shownStages.map(s => {
                const pct = stageTotal > 0 ? Math.round(((s.count || 0) / stageTotal) * 100) : 0;
                const dotTone = stageToneMap[s.key] === 'amber' ? 'orange' : stageToneMap[s.key];
                return h('div', { key: s.key, className: 'bb-stage-cell' },
                  h('span', { className: 'bb-stage-lbl' },
                    h('span', { className: 'bb-dot', 'data-tone': dotTone }),
                    s.label),
                  h('div', { className: 'bb-stage-num bb-num' },
                    s.count ?? 0,
                    stageTotal > 0 && h('small', null, pct + '%')));
              })),
            pool && h('div', { className: 'bb-funnel', style: { paddingTop: '6px' } },
              ...flowRows.map((stage, i) => h('div', { key: stage.key, className: 'bb-funnel-row', title: stage.definition },
                h('span', { className: 'bb-funnel-name' }, '本期' + stage.label),
                h('div', { className: 'bb-funnel-track' },
                  h('div', { className: 'bb-funnel-bar', 'data-stage': String(i),
                    style: { width: (100 * (count(stage.count) ?? 0) / flowMax) + '%' } })),
                h('span', { className: 'bb-funnel-val bb-num' }, count(stage.count) ?? '—', h('small', null, stage.key === 'won' ? '单' : '位'))))),
            closedCounts && h('div', { className: 'bb-closed-strip bb-num' },
              h('span', null, '休眠与流失（未上传不代表未联系）'),
              h('span', null, '休眠 ' + (closedCounts.sleeping ?? 0) + ' 位 · 流失 ' + (closedCounts.lost ?? 0) + ' 位')))),

        // ROW 3: 62% Upload-Driven Team Execution Matrix | 38% Tabbed Attention Rail
        showTeam && h('div', { className: 'bb-grid-row bb-row-exec', 'data-section':section },
          h('section', { className: 'bb-pane', 'aria-label': '团队执行矩阵' },
            h('div', { className: 'bb-pane-head' },
              h('div', { className: 'bb-pane-title' },
                h('h2', null, '团队客资盘子与上传产出矩阵'),
                hasV2Matrix && h('div', { className: 'bb-seg', role: 'group', 'aria-label': '切换企微号或销售矩阵' },
                  h('button', { type: 'button', 'aria-pressed': activeMode === 'accounts', onClick: () => selectMode('accounts') }, '按企微号 (' + displayWecomAccounts.length + ')'),
                  h('button', { type: 'button', 'aria-pressed': activeMode === 'sales', onClick: () => selectMode('sales') }, '按销售 (' + bySales.length + ')')),
                (accHealthCounts.healthy + accHealthCounts.warning + accHealthCounts.danger) > 0 && h('span', { className: 'bb-meta-line bb-num' },
                  '健康 ' + accHealthCounts.healthy + (accHealthCounts.warning ? ' · 注意 ' + accHealthCounts.warning : '') + (accHealthCounts.danger ? ' · 风险 ' + accHealthCounts.danger : ''))),
              h('div', { className: 'bb-toolbar' },
                divergeRows.length > 0 && h('button', {
                  type: 'button',
                  className: 'bb-chip',
                  'aria-pressed': showDiverge,
                  onClick: () => setShowDiverge(v => !v),
                }, '产出对比图'),
                h('label', { className: 'bb-search' },
                  h(Icon, { name: 'search', size: 12 }),
                  h('input', {
                    type: 'search',
                    placeholder: activeMode === 'accounts' ? '搜企微号 / 负责人' : '搜销售姓名',
                    'aria-label': '搜索团队矩阵',
                    value: matrixQuery,
                    onChange: e => setMatrixQuery(e.target.value),
                  })),
                h('button', {
                  type: 'button',
                  className: 'bb-chip',
                  'aria-pressed': onlyIssues,
                  onClick: () => setOnlyIssues(v => !v),
                }, '仅看异常'))),

            // Chart 3: Upload-Driven Symmetric Comparison (Effective Comm vs Uploaded Coverage — zero fake overdue)
            showDiverge && divergeRows.length > 0 && h('div', { className: 'bb-diverge', 'aria-label': '本期有效沟通与已上传覆盖' },
              h('div', { className: 'bb-diverge-head' },
                h('span', null, activeMode === 'accounts' ? '接待企微号' : '销售成员'),
                h('span', { style: { textAlign: 'right', paddingRight: '4px' } }, '本期有效沟通'),
                h('span', null),
                h('span', { style: { paddingLeft: '4px' } }, '已上传材料客户')),
              ...divergeRows.map(item => h('div', { key: item.key, className: 'bb-diverge-row' },
                h('span', { className: 'bb-diverge-name', title: item.label }, item.label),
                h('div', { className: 'bb-diverge-left', title: item.outputTip },
                  h('span', { className: 'bb-dbar-num bb-num' }, item.output),
                  item.outPct > 0 && h('span', { className: 'bb-dbar-out', style: { width: Math.round(item.outPct * 0.78) + '%' } })),
                h('span', { className: 'bb-diverge-axis', 'aria-hidden': true }),
                h('div', { className: 'bb-diverge-right', title: item.uploadedTip },
                  item.upPct > 0 && h('span', { className: 'bb-dbar-up', style: { width: Math.round(item.upPct * 0.78) + '%' } }),
                  h('span', { className: 'bb-dbar-num bb-num', style: { color: item.uploaded > 0 ? 'var(--bb-teal)' : undefined } }, item.uploaded))))),

            dept.acquisitions && h('section',{className:'bb-acq','aria-label':'获客口径'},
              ...[['实际加微','actual','次'],['日报新增','daily','位'],['首次新客','first','位'],['日常在池','held','位']].map(([title,key,unit])=>
                h('div',{key},h('small',null,title),h('strong',null,dept.acquisitions[key]),h('small',null,unit))),
              h('p',null,'新增待认领 ',dept.acquisitions.unclaimed,' 位 · 存量待认领 ',dept.acquisitions.unclaimedHeld,
                ' 位 · 归属冲突 ',dept.acquisitions.conflictHeld || 0,
                ' 位 · 原号待接管 ',dept.acquisitions.takeoverHeld || 0,' 位 · 原销售新增 ',dept.acquisitions.former || 0,' 位 · 归属待核 ',dept.acquisitions.pending,' 条 · 首获历史待核 ',dept.acquisitions.unknownFirst,' 位')),
            // Upload-Driven Matrix Table (zero fake overdue columns, crisp spacing so nothing clips)
            activeMode === 'accounts'
              ? (filteredAccounts.length > 0
                ? h('div', { className: 'bb-table-wrap' },
                  h('table', { className: 'bb-table' },
                    h('thead', null, h('tr', null,
                      h('th', null, '接待企微号'),
                      h('th', null, '负责人'),
                      h('th', null, '总客资 (日常/历史)'),
                      h('th', null, '已上传 / 待上传'),
                      h('th', null, '本期有效 / 新客'),
                      h('th', null, 'S·A'),
                      canViewRedline && h('th', null, '红线'))),
                    h('tbody', null, ...filteredAccounts.map(row => {
                      const hm = healthMeta(row.health);
                      const rKey = (row.corpId || 'unlinked') + ':' + (row.userId || row.displayName);
                      const key = accountKey(row);
                      const isPicked = key && account === key;
                      return h('tr', {
                        key: rKey,
                        className: key ? ('bb-row-clickable' + (isPicked ? ' is-selected' : '')) : undefined,
                        title: key ? '查看此工作号的提醒和重点客户' : '未关联工作号，无法下钻',
                        ...rowEvents(key, setAccount),
                      },
                        h('td', null,
                          h('div', { style: { display: 'grid', gap: '2px' } },
                            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 500 } },
                              h('span', { className: 'bb-dot', 'data-tone': hm.tone, title: '账号健康：' + hm.label }),
                              row.displayName || '未关联企微号'),
                            h('span', { className: 'bb-meta-line' }, hm.label))),
                        h('td', null,
                          row.personName ? h('span', null, row.personName) : h('span', { className: 'bb-meta-line' }, '待认领')),
                        h('td', null, renderPoolCountCell(row)),
                        h('td', null, renderUploadedCell(row)),
                        h('td', { className: 'bb-num' }, (row.effectiveComm ?? 0) + ' / +' + (row.newCustomers ?? 0)),
                        h('td', { className: 'bb-num' }, row.saPipeline ?? 0),
                        canViewRedline && h('td', { className: 'bb-num' },
                          row.redlineOpen == null ? '—'
                            : row.redlineOpen > 0 ? h('span', { className: 'bb-pill', 'data-tone': 'red' }, row.redlineOpen) : '0'));
                    }))))
                : h('div', { className: 'bb-empty-muted' }, '没有符合筛选条件的接待企微号'))
              : activeMode === 'sales'
                ? (filteredSales.length > 0
                  ? h('div', { className: 'bb-table-wrap' },
                    h('table', { className: 'bb-table' },
                      h('thead', null, h('tr', null,
                        h('th', null, '销售成员'),
                        h('th', null, '总客资 (日常/历史)'),
                        h('th', null, '已上传 / 待上传'),
                        h('th', null, '本期有效 / 新客'),
                        h('th', null, 'S·A'),
                        canViewRedline && h('th', null, '红线'),
                        h('th', null, '日报'))),
                      h('tbody', null, ...filteredSales.map(row => {
                        const hm = healthMeta(row.health);
                        const daily = dailyByPerson.get(row.personId) || '—';
                        const isPicked = selectedPersonId === row.personId;
                        return h('tr', {
                          key: row.personId,
                          className: 'bb-row-clickable' + (isPicked ? ' is-selected' : ''),
                          title: '点击筛选该成员的预警与 S/A 重点客户',
                          ...rowEvents(row.personId, setSelectedPersonId),
                        },
                          h('td', null,
                            h('div', { style: { display: 'grid', gap: '2px' } },
                              h('span', { className: 'bb-person-cell' },
                                h('span', { className: 'bb-avatar' }, [...(row.personName || '销')][0]),
                                row.personName,
                                row.health && h('span', { className: 'bb-dot', 'data-tone': hm.tone, title: '企微健康：' + hm.label })),
                              (row.accounts || []).length > 0 && h('span', { className: 'bb-meta-line' },
                                row.accounts.map(a => a.displayName).join(' · ')))),
                          h('td', null, renderPoolCountCell(row)),
                          h('td', null, renderUploadedCell(row)),
                          h('td', { className: 'bb-num' }, (row.effectiveComm ?? 0) + ' / +' + (row.newCustomers ?? 0)),
                          h('td', { className: 'bb-num' }, row.saPipeline ?? 0),
                          canViewRedline && h('td', { className: 'bb-num' },
                            row.redlineOpen == null ? '—'
                              : row.redlineOpen > 0 ? h('span', { className: 'bb-pill', 'data-tone': 'red' }, row.redlineOpen) : '0'),
                          h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(daily) }, daily)));
                      }))))
                  : h('div', { className: 'bb-empty-muted' }, '没有符合筛选条件的销售成员'))
                : (filteredLegacyMembers.length > 0
                  ? h('div', { className: 'bb-table-wrap' },
                    h('table', { className: 'bb-table' },
                      h('thead', null, h('tr', null,
                        h('th', null, '销售'),
                        h('th', null, '已传 / 建议'),
                        h('th', null, '跟进 / 电话 / 新客'),
                        h('th', null, '日报状态'))),
                      h('tbody', null, ...filteredLegacyMembers.map(row => h('tr', { key: row.personId },
                        h('td', null, h('span', { className: 'bb-person-cell' },
                          h('span', { className: 'bb-avatar' }, [...(row.name || '销')][0]),
                          row.name)),
                        h('td', null, renderUploadProgress(row.screenshotUpload?.weekDone, row.screenshotUpload?.suggested)),
                        h('td', { className: 'bb-num' }, row.businessActivity
                          ? '跟进 ' + (row.businessActivity.followed ?? 0) + ' · 电话 ' + (row.businessActivity.phoneCalls ?? 0) + ' · 新客 ' + (row.businessActivity.newCustomers ?? 0) : '—'),
                        h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(row.daily) }, row.daily || '—')))))))
                  : h('div', { className: 'bb-empty-muted' }, '暂无销售团队数据'))),

          section === 'all' && attentionPane(selectedRail)),
        section === 'focus' && h('div', { className:'bb-grid-row bb-row-focus' },
          attentionPane('focus'), attentionPane('radar')),

        pendingMark && h(BoardConfirm, {
          text: '确认将当前筛选的 ' + pendingMark.length + ' 条提醒标记为已处理？',
          onCancel: () => setPendingMark(null), onConfirm: confirmMark,
        }),
        drawerCustomer && h(ReadOnlyCustomerDrawer, {
          key: drawerCustomer.id, target: drawerCustomer,
          onClose: () => setDrawerCustomer(null),
          onNavigate,
        }));

      function attentionPane(railTab) {
        const radar = railTab === 'radar';
        const title = radar ? '待决雷达' : 'S/A 重点客户';
        const unknownAccount = account && (radar ? rawAlerts : dept.focus || [])
          .some(row => !accountKey(row) && !row.wecomAccount);
        return h('section', { className: 'bb-pane', 'aria-label': section === 'focus' ? title : '需要你关注' },
            h('div', { className: 'bb-pane-head' },
              section === 'focus' ? h('div', { className:'bb-pane-title' },
                h('h2', null, title),
                h('span', { className:'bb-pill bb-num', 'data-tone':radar ? 'orange' : 'blue' },
                  radar ? alerts.length : focusRows.length))
              : h('div', { className: 'bb-rail-tabs', role: 'tablist', 'aria-label': '切换雷达或重点客户' },
                h('button', {
                  type: 'button',
                  role: 'tab',
                  className: 'bb-rail-tab',
                  'aria-selected': railTab === 'radar',
                  onClick: () => setRailTab('radar'),
                },
                  '待决雷达',
                  h('span', { className: 'bb-rail-badge bb-num', 'data-tone': alerts.length > 0 ? 'orange' : undefined }, alerts.length)),
                h('button', {
                  type: 'button',
                  role: 'tab',
                  className: 'bb-rail-tab',
                  'aria-selected': railTab === 'focus',
                  onClick: () => setRailTab('focus'),
                },
                  'S/A 重点',
                  h('span', { className: 'bb-rail-badge bb-num', 'data-tone': late > 0 ? 'red' : undefined }, focusRows.length))),
              railTab === 'radar' && alertFilter !== 'handled' && shownAlerts.length > 1 && shownAlerts.length <= 200 && shownAlerts.every(row=>row.id) && h('button', {
                type: 'button', className: 'bb-btn-link', disabled: radarBusy, onClick: markShownHandled,
              }, '标记本组已处理')),

            railTab === 'radar' && (radarBusy || radarNote) && h('p',{
              role:radarNote?.error ? 'alert' : 'status',className:'bb-meta-line',
              style:radarNote?.error ? {color:'var(--red)'} : undefined
            },radarBusy ? '正在提交处理结果…' : radarNote.text),
            (account || selectedPersonId) && h('div', { className: 'bb-person-scope-bar' },
              h('span', null, account ? '工作号 · ' : '销售 · ', h('strong', null, account ? accountLabel || '已选工作号' : selectedPersonName)),
              h('button', { type: 'button', className: 'bb-btn-link', onClick: clearScope }, '查看全团队 ×')),
            railTab === 'focus' && !account && !selectedPersonId && sa !== null && sa !== focusRows.length &&
              h('p', { className: 'bb-meta-line' }, '已返回 ' + focusRows.length + ' 位客户明细，汇总 ' + sa + ' 位，请核对范围。'),
            unknownAccount && h('p', { className: 'bb-meta-line' }, '缺少工作号归属的明细未列入，请切换到按销售核对。'),

            railTab === 'radar'
              ? h(Fragment, null,
                (alerts.length > 0 || handledAlerts.length > 0) && h('div', { className: 'bb-chips', role: 'group', 'aria-label': '按预警类型筛选' },
                  ...[
                    ['all', '全部', alertCounts.all],
                    ['customer', '客户', alertCounts.customer],
                    ['people', '人', alertCounts.people],
                    ['system', '系统', alertCounts.system],
                    ['handled', '已处理', alertCounts.handled],
                  ].filter(([k, , c]) => k === 'all' || c > 0).map(([key, label, c]) =>
                    h('button', {
                      key, type: 'button', className: 'bb-chip bb-num',
                      'aria-pressed': alertFilter === key,
                      onClick: () => setAlertFilter(key),
                    }, label + ' ' + c))),
                shownAlerts.length > 0
                  ? h('ul', { className: 'bb-list' },
                    ...shownAlerts.map((row, idx) => {
                      const done = isAlertHandled(row, idx);
                      return h('li', { key: alertKeyOf(row, idx), className: 'bb-list-row' + (done ? ' is-handled' : '') },
                        h('button', {
                          type: 'button', role: 'checkbox',
                          'aria-checked': String(done),
                          'aria-label': done ? '恢复这条提醒' : '标记为已处理',
                          className: 'bb-check-btn', disabled: !row.id || radarBusy,
                          onClick: () => toggleAlertHandled(row, idx),
                        }, h(Icon, { name: 'check', size: 10 })),
                        h('span', { className: 'bb-dot', 'data-tone': done ? 'green' : alertDotTone(row) }),
                        h('div', { className: 'bb-list-main' },
                          h('span', { className: 'bb-list-title bb-alert-text', title: formatAlertText(row) }, formatAlertText(row)),
                          h('span', { className: 'bb-list-sub bb-num' }, [memberById.get(row.personId)?.name,
                            byWecomAccount.find(a => accountKey(a) && accountKey(a) === (accountKey(row) || row.wecomAccount))?.displayName,
                            row.at && formatTime(row.at, timezone)].filter(Boolean).join(' · '))),
                        !done && row.drilldown && h('button', {
                          type: 'button', className: 'bb-btn-link',
                          onClick: () => row.drilldown.target === 'sales.customer' && row.drilldown.ref
                            ? setDrawerCustomer({ id: row.drilldown.ref, name: row.customerName, drilldown: row.drilldown })
                            : onNavigate?.(row.drilldown),
                        }, alertAction(row.category), h(Icon, { name: 'arrowUpRight', size: 12 })),
                        done && row.id && h('button', {
                          type: 'button', className: 'bb-btn-link', disabled: radarBusy,
                          onClick: () => toggleAlertHandled(row, idx),
                        }, '恢复'));
                    }))
                  : h('div', { className: 'bb-empty-ok' },
                    h(Icon, { name: 'check', size: 14 }),
                    h('span', null, alertFilter === 'handled' ? '暂无已处理项' : '当前筛选下没有匹配的提醒')))

              : h(Fragment, null,
                h('div', { className: 'bb-chips', role: 'group', 'aria-label': '按客户等级筛选' },
                  ...[
                    ['all', '全部 ' + focusRows.length],
                    ['S', 'S 级 ' + sCount],
                    ['A', 'A 级 ' + aCount],
                  ].map(([key, label]) => h('button', {
                    key, type: 'button', className: 'bb-chip bb-num',
                    'aria-pressed': focusGrade === key,
                    onClick: () => setFocusGrade(key),
                  }, label))),
                filteredFocus.length > 0
                  ? h('ul', { className: 'bb-list' },
                    ...filteredFocus.map(row => {
                      const ownerName = memberById.get(row.personId)?.name || '';
                      const plan = classifyFocusDate(row.nextAt, todayStr);
                      return h('li', { key: row.id },
                        h('button', {
                          type: 'button', className: 'bb-focus-btn',
                          onClick: () => setDrawerCustomer({ id: row.id, name: row.name, grade: row.grade, drilldown: row.drilldown }),
                        },
                          h('span', { className: 'bb-pill', 'data-grade': row.grade }, row.grade + ' 级'),
                          h('span', { className: 'bb-list-main' },
                            h('span', { className: 'bb-list-title' }, row.name),
                            ownerName && h('span', { className: 'bb-list-sub' }, '负责：' + ownerName)),
                          h('span', { className: 'bb-pill bb-num', 'data-tone': plan.tone }, plan.text),
                          h(Icon, { name: 'chevronRight', size: 13 })));
                    }))
                  : h('div', { className: 'bb-empty-muted' }, '当前暂无 ' + (focusGrade === 'all' ? 'S/A' : focusGrade + ' 级') + ' 重点客户')));
      }
    }

    function DepartmentFallbackView({ dept, healthItem, timezone, onNavigate }) {
      const st = statusMeta[dept?.status || healthItem?.status || 'unconfigured'] || statusMeta.unconfigured;
      const id = dept?.department || healthItem?.id || 'department';
      const label = dept?.label || healthItem?.label || id;

      if (!dept || dept.status === 'unconfigured' || dept.status === 'disabled') {
        const snippet = [
          `// 1. 后端实现快照端点: POST /internal/boss-board/v1/departments/${id}/snapshot`,
          `// 2. 前端自由定制本部门看板页面（可选，不写则自动走默认卡片）:`,
          `window.__DSH_BOSS_BOARD__?.registerDepartmentView('${id}', {`,
          `  label: '${label}',`,
          `  render({ range, period, data, onNavigate }) { /* 你的部门专属页面 */ }`,
          `});`,
        ].join('\n');
        return h('div', { className: 'bb-container-pad' },
          h('section', { className: 'bb-card bb-card-dashed' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-dot' }),
                h('h2', null, label + '看板 · ' + st.label)),
              h('span', { className: 'bb-pill' }, '独立插件插槽已就绪')),
            h('p', { className: 'bb-meta-line', style: { margin: 0 } },
              (healthItem?.description ? healthItem.description + '。' : '') +
              '该部门由负责对应业务的同事独立开发维护：接入后端数据接口后将自动展示，并可通过前端插槽完全自定义页面布局。'),
            h('pre', { className: 'bb-code' }, snippet)));
      }

      if (dept.status === 'forbidden') {
        return h('div', { className: 'bb-container-pad' },
          h('section', { className: 'bb-card bb-card-dashed' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-dot' }),
              h('h2', null, label + '看板 · 无访问权限')),
            h('p', { className: 'bb-meta-line', style: { margin: 0 } }, '当前账号未开通该部门看板权限。')));
      }

      const metrics = dept.metrics || [];
      const members = dept.members || [];
      const alerts = dept.alerts || [];
      return h('div', { className: 'bb-container-pad' },
        h('section', { className: 'bb-card' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-dot', 'data-tone': st.tone }),
              h('h2', null, label + '指标总览'),
              h('span', { className: 'bb-pill', 'data-tone': st.tone }, st.label)),
            dept.watermark && h('span', { className: 'bb-meta-line bb-num' }, '数据截至 ' + formatTime(dept.watermark, timezone))),
          metrics.length > 0
            ? h('div', { className: 'bb-mini-metrics' },
              ...metrics.map(m => h('div', { key: m.metricId, className: 'bb-mini-stat', title: m.definition },
                h('span', null, m.label || m.metricId),
                h('strong', { className: 'bb-num' }, m.value === null ? '—' : m.value + (m.unit ? ' ' + m.unit : '')),
                (m.note || m.sampleSize > 0) && h('small', null, m.note || ('样本 ' + m.sampleSize)))))
            : h('div', { className: 'bb-empty-muted' }, '当前周期暂无上报指标')),

        alerts.length > 0 && h('section', { className: 'bb-card' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-dot', 'data-tone': 'orange' }),
              h('h3', null, '异常与提醒'))),
          h('ul', { className: 'bb-list' }, ...alerts.map((a, idx) =>
            h('li', { key: a.alertId || a.id || idx, className: 'bb-list-row' },
              h('span', { className: 'bb-dot', 'data-tone': a.severity === 'danger' ? 'red' : 'orange' }),
              h('div', { className: 'bb-list-main' }, h('span', { className: 'bb-list-title' }, a.label)),
              a.drilldown && h('button', { type: 'button', className: 'bb-btn-link', onClick: () => onNavigate?.(a.drilldown) },
                '查看', h(Icon, { name: 'arrowUpRight', size: 13 })))))),

        members.length > 0 && h('section', { className: 'bb-card' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('h3', null, label + '成员状态'),
              h('span', { className: 'bb-pill bb-num' }, members.length + ' 人'))),
          h('div', { className: 'bb-table-wrap', style: { margin: '0 -18px' } },
            h('table', { className: 'bb-table' },
              h('thead', null, h('tr', null, h('th', null, '成员'), h('th', null, '今日考勤'))),
              h('tbody', null, ...members.map(row => {
                const att = attendanceMeta[row.attendance] || attendanceMeta.unknown;
                return h('tr', { key: row.personId },
                  h('td', null, h('span', { className: 'bb-person-cell' },
                    h('span', { className: 'bb-avatar' }, [...(row.name || '员')][0]),
                    row.name || row.personId)),
                  h('td', null, h('span', { className: 'bb-pill', 'data-tone': att.tone }, att.label)));
              }))))));
    }

    function memberReportLink(row) {
      const ref = row.attributes?.['wp.report_ref'];
      if (typeof ref !== 'string' || !/^[\w-]{1,128}$/.test(ref)) return null;
      return '/work-pulse?report=' + encodeURIComponent(ref) + '&personId=' + encodeURIComponent(row.personId);
    }

    function CompanyOverviewView({ board, healthList, timezone, onSelectDepartment, onNavigate }) {
      const departments = (board?.departments || []).filter(d => d.status !== 'forbidden');
      const activeDepts = departments.filter(d => d.status !== 'unconfigured');
      const upcomingDepts = departments.filter(d => d.status === 'unconfigured');
      const activeAlerts = (board?.alerts || []).filter(a => !a.handled);
      const allAlerts = activeAlerts.slice(0, 8);
      const members = board?.members || [];
      const hasAttendance = members.some(m => m.attendance && m.attendance !== 'unknown');
      const hasPulse = members.some(m => m.attributes?.['wp.active_seconds'] != null || m.attributes?.['wp.headline']);

      return h('div', { className: 'bb-container-pad' },
        allAlerts.length > 0
          ? h('section', { className: 'bb-card', 'aria-label': '全公司重点关注' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-dot', 'data-tone': 'orange' }),
                h('h2', null, '跨部门重点关注'),
                h('span', { className: 'bb-pill bb-num', 'data-tone': 'orange' }, activeAlerts.length + ' 项'))),
            h('ul', { className: 'bb-list' }, ...allAlerts.map((a, idx) => {
              const deptObj = departments.find(d => d.department === a.department);
              const who = members.find(m => m.personId === a.personId)?.name;
              return h('li', { key: a.id || a.alertId || idx, className: 'bb-list-row' },
                h('span', { className: 'bb-pill', 'data-tone': a.category === 'sla' ? 'red' : 'orange' }, deptObj?.label || a.department),
                h('span', { className: 'bb-list-main' },
                  h('span', { className: 'bb-list-title' }, (who ? who + ' · ' : '') + (a.label || '') + (a.count ? '（' + a.count + ' 次）' : ''))),
                a.drilldown && h('button', { type: 'button', className: 'bb-btn-link', onClick: () => onNavigate?.(a.drilldown) },
                  '处理', h(Icon, { name: 'arrowUpRight', size: 13 })));
            })))
          : h('div', { className: 'bb-empty-ok' },
            h(Icon, { name: 'check', size: 15 }),
            h('span', null, '各已接入部门当前运行正常，暂无待处理异常')),

        h('div', { className: 'bb-bento-2' },
          ...activeDepts.map(dept => {
            const st = statusMeta[dept.status] || statusMeta.delayed;
            const topMetrics = dept.department === 'sales' && dept.customerPool
              ? [
                { metricId: 'pool.total', label: '累计总客资', value: dept.customerPool.total, unit: '位', definition: '日常池 ' + dept.customerPool.activePool + ' · 历史池 ' + dept.customerPool.historicalHold },
                { metricId: 'pool.uploaded', label: '已上传材料', value: dept.customerPool.uploadedTotal, unit: '位', definition: '全量总盘已上传材料客户数' },
                { metricId: 'pool.eff', label: '本期有效沟通', value: dept.v2Funnel?.flow?.find(f => f.key === 'effectiveComm')?.count ?? 0, unit: '位', definition: '本期有效沟通客户数' },
                { metricId: 'pool.sa', label: 'S/A 重点池', value: dept.v2Summary?.saPipeline ?? 0, unit: '位', definition: '在跟高意向 S/A 客户' },
              ]
              : (dept.metrics || []).filter(m => !m.metricId.includes('.funnel.') || m.metricId.endsWith('.sales')).slice(0, 4);
            return h('section', { key: dept.department, className: 'bb-card bb-overview-dept' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h(Icon, { name:dept.department, size:18 }),
                  h('h2', null, dept.label),
                  h('span', { className: 'bb-pill', 'data-tone': st.tone }, st.label)),
                h('button', {
                  type: 'button',
                  className: 'bb-btn-link',
                  onClick: () => onSelectDepartment(dept.department),
                }, '进入' + dept.label + '看板', h(Icon, { name: 'chevronRight', size: 14 }))),
              h('div', { className: 'bb-mini-metrics' },
                ...topMetrics.map(m => h('div', { key: m.metricId, className: 'bb-mini-stat', title: m.definition },
                  h('span', null, m.label),
                  h('strong', { className: 'bb-num' }, m.value === null ? '—' : m.value + (m.unit ? ' ' + m.unit : '')),
                  m.note && h('small', null, m.note)))),
              h('div', { className:'bb-overview-foot' },
                h('span', { className: 'bb-num' }, (dept.members?.length || 0) + ' 位成员 · ' + (dept.alerts || []).filter(a => !a.handled).length + ' 项提醒'),
                dept.watermark && h('span', { className: 'bb-num' }, '截至 ' + formatClock(dept.watermark, timezone))));
          }),

          ...upcomingDepts.map(dept => {
            const info = (healthList || []).find(item => item.id === dept.department);
            return h('section', { key: dept.department, className: 'bb-card bb-card-dashed' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h('span', { className: 'bb-dot' }),
                  h('h3', null, dept.label),
                  h('span', { className: 'bb-pill' }, '待接入')),
                h('button', {
                  type: 'button',
                  className: 'bb-btn-link',
                  onClick: () => onSelectDepartment(dept.department),
                }, '接入说明', h(Icon, { name: 'chevronRight', size: 14 }))),
              h('p', { className: 'bb-meta-line', style: { margin: 0 } },
                info?.description || '该部门独立插件接入后，将在此自动展示指标摘要并支持切换专属前端页面。'));
          })),

        members.length > 0 && h('section', { className: 'bb-card', 'aria-label': '全员工作态汇总' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('h2', null, '全员工作态总表'),
              h('span', { className: 'bb-pill bb-num' }, members.length + ' 人'))),
          h('div', { className: 'bb-table-wrap', style: { margin: '0 -18px' } },
            h('table', { className: 'bb-table' },
              h('thead', null, h('tr', null,
                h('th', null, '成员'),
                hasAttendance && h('th', null, '今日考勤'),
                h('th', null, '业务动态'),
                hasPulse && h('th', null, '专注时长'),
                hasPulse && h('th', null, '工作摘要'),
                h('th', null, '日报'))),
              h('tbody', null, ...members.map(row => {
                const att = attendanceMeta[row.attendance] || attendanceMeta.unknown;
                const seconds = row.attributes?.['wp.active_seconds'];
                const link = memberReportLink(row);
                return h('tr', { key: row.personId },
                  h('td', null, h('span', { className: 'bb-person-cell' },
                    h('span', { className: 'bb-avatar' }, [...(row.name || '员')][0]),
                    row.name)),
                  hasAttendance && h('td', null, h('span', { className: 'bb-pill', 'data-tone': att.tone }, att.label)),
                  h('td', { className: 'bb-num' }, row.businessActivity
                    ? '跟进 ' + (row.businessActivity.followed ?? 0) + ' · 电话 ' + (row.businessActivity.phoneCalls ?? 0)
                    : '—'),
                  hasPulse && h('td', { className: 'bb-num' }, Number.isFinite(seconds) ? (seconds / 3600).toFixed(1) + 'h' : '—'),
                  hasPulse && h('td', { title: row.attributes?.['wp.headline'], style: { maxWidth: '32ch', overflow: 'hidden', textOverflow: 'ellipsis' } }, row.attributes?.['wp.headline'] || '—'),
                  h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(row.daily) }, row.daily || '—'),
                    link && h('a', { href: link, target: '_blank', rel: 'noopener noreferrer', style: { marginLeft: 6 } }, '详报 ↗')));
              }))))));
    }

    function DepartmentHealthModal({ departments, timezone, onClose, onRefresh }) {
      return h('div', {
        className: 'bb-modal-backdrop',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '部门插件接入与健康状态',
        onClick: e => { if (e.target === e.currentTarget) onClose(); },
      },
        h('div', { className: 'bb-modal' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('h2', null, '各部门插件接入状态')),
            h('div', { className: 'bb-controls' },
              h('button', { type: 'button', className: 'bb-btn', onClick: onRefresh }, h(Icon, { name: 'refresh', size: 13 }), '刷新'),
              h('button', { type: 'button', className: 'bb-btn bb-btn-ghost', 'aria-label': '关闭', onClick: onClose }, h(Icon, { name: 'x', size: 15 })))),
          h('p', { className: 'bb-meta-line', style: { margin: 0 } },
            '老板看板通过标准快照契约（Boss Board v1）聚合各独立部门插件。任一部门超时或故障均自动降级，不影响其他部门。'),
          h('div', { style: { display: 'grid' } },
            ...(departments || []).map(item => {
              const st = statusMeta[item.status] || statusMeta.unconfigured;
              const customUi = Boolean(viewRegistry.getDepartmentView(item.id));
              return h('div', { key: item.id, className: 'bb-health-item' },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 } },
                  h('span', { className: 'bb-dot', 'data-tone': st.tone }),
                  h('div', { style: { display: 'grid', gap: '2px' } },
                    h('strong', { style: { fontSize: '13px', fontWeight: 600 } }, item.label,
                      customUi && h('span', { className: 'bb-pill', 'data-tone': 'blue', style: { marginLeft: '6px' } }, '自定义前端')),
                    h('span', { className: 'bb-meta-line bb-num' },
                      item.watermark ? '水位 ' + formatTime(item.watermark, timezone) : (item.description || '按标准契约接入')))),
                h('div', { style: { display: 'grid', justifyItems: 'end', gap: '3px' } },
                  h('span', { className: 'bb-pill', 'data-tone': st.tone }, st.label),
                  item.latencyMs != null && h('span', { className: 'bb-meta-line bb-num' },
                    item.latencyMs + ' ms' + (item.cacheAgeMs != null ? ' · 缓存 ' + Math.round(item.cacheAgeMs / 1000) + 's' : ''))));
            }))));
    }

    const directiveStates = { draft:'草稿待确认', dispatched:'已下发待接收', accepted:'销售处理中',
      completed:'已完成', cancelled:'已取消' };
    const directiveRoot = '/api/boss-board/v1/directives';
    const DIRECTIVE_BATCH_MAX = 5;
    const batchRetryHint = '有拟稿结果尚未核对，请先点击「原键安全重试」，避免重复生成草稿。';
    function batchSignature(key, payload) {
      return JSON.stringify([key, payload.assigneePersonId, payload.contextKind, payload.contextId,
        payload.actionType, payload.title.trim(), payload.instruction.trim(), payload.dueAt]);
    }
    const DIRECTIVE_TEMPLATES = [
      { id:'yesterday-unuploaded', label:'核实昨日未上传', actionType:'internal_check',
        title:'核实昨日新客实际跟进并补传材料',
        instruction:'请核对近两日企微实际沟通进展，若已有有效沟通请补传聊天截图或录音；如确属加错或非购买目的请在客户卡标注「本次无需上传」。' },
      { id:'sa-focus-push', label:'S/A 重点客推进', actionType:'customer_followup',
        title:'跟进 S/A 重点客当前卡点并反馈下一步',
        instruction:'该客户近期无新依据，请核实当前顾虑（预算、决策人或时间安排），推进明确下一步并在交办中填写具体回执。' },
      { id:'schedule-check', label:'核实开班档期与意向', actionType:'customer_followup',
        title:'核实开班档期与参训人数确认',
        instruction:'请与客户确认近期开班档期和实际参训人数，严禁私自承诺折扣或赠送名额，核实后回传确认结果。' },
      { id:'dnd-internal-review', label:'勿扰客户内部复盘', actionType:'internal_check',
        title:'内部核查历史沟通记录（严禁对外联系）',
        instruction:'仅在工作台内部复盘历史材料与拒绝原因，确认归档信息完整，绝对禁止主动发微信或打电话联系客户。' },
    ];

    function dueInput(at) {
      if (!at) return '';
      const date = new Date(at);
      return Number.isFinite(date.getTime()) ? new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0,16) : '';
    }

    function directiveFields(values, set, disabled) {
      const field = (key, title, props, tag = 'input') => h('label', null, title,
        h(tag, { ...props, disabled, value:values[key], onChange:e => set({ ...values, [key]:e.target.value }) }));
      return h(Fragment, null,
        field('title', '标题', { required:true, maxLength:120 }),
        field('instruction', '具体要求', { required:true, maxLength:2000, rows:3 }, 'textarea'),
        field('due', '截止时间（本地时间，可选）', { type:'datetime-local' }));
    }

    function directiveButton(title, onClick, disabled, primary = false) {
      return h('button', { className:'bb-btn' + (primary ? ' bb-brain-new' : ''), type:'button', disabled, onClick }, title);
    }

    function directivePills({ draftCount, overdueCount }) {
      return h(Fragment, null,
        draftCount > 0 && h('span', { className:'bb-pill bb-num', 'data-tone':'indigo' }, '待确认 ' + draftCount),
        overdueCount > 0 && h('span', { className:'bb-pill bb-num', 'data-tone':'red' }, '逾期 ' + overdueCount));
    }

    function directiveTemplateBar(selectedId, disabled, onApply) {
      return h('div', { className:'bb-tpl-bar', role:'group', 'aria-label':'快捷交办模板' },
        ...DIRECTIVE_TEMPLATES.map(tpl => h('button', {
          key:tpl.id, type:'button', className:'bb-tpl-chip', disabled,
          'data-selected':selectedId === tpl.id ? 'true' : undefined,
          onClick:() => onApply(tpl),
        }, tpl.label)));
    }

    function extractBatchCustomers(turns, assignees) {
      const byName = new Map();
      for (const person of assignees || []) {
        const key = (person.name || '').trim();
        if (!key) continue;
        byName.set(key, byName.has(key) ? null : person.personId);
      }
      const seen = new Map();
      const list = Array.isArray(turns) ? turns : [];
      for (let i = list.length - 1; i >= 0; i--) {
        const cards = list[i]?.payload?.cards;
        if (!Array.isArray(cards)) continue;
        for (const card of cards) {
          if (card?.toolId !== 'sales.customers.search.v1' || !Array.isArray(card.data?.items)) continue;
          for (const row of card.data.items) {
            if (!row?.customerId || seen.has(row.customerId)) continue;
            const matchedAssigneeId = byName.get((row.ownerName || '').trim()) || '';
            seen.set(row.customerId, {
              customerId:row.customerId,
              displayName:row.displayName || '未命名客户',
              organization:row.organization || '',
              grade:row.grade || null,
              ownerName:row.ownerName || '',
              fullDnd:row.fullDnd === true,
              contactRestricted:row.contactRestricted === true,
              matchedAssigneeId,
            });
          }
        }
      }
      return [...seen.values()];
    }

    function DirectiveComposer({ assignees, busy, submit }) {
      const [tplId, setTplId] = useState('');
      const [form, set] = useState({ assigneePersonId:'', actionType:'internal_check', title:'', instruction:'', due:'' });
      const select = key => ({ disabled:busy, value:form[key], onChange:e => set({ ...form, [key]:e.target.value }) });
      const valid = form.assigneePersonId && form.title.trim() && form.instruction.trim();
      const applyTemplate = tpl => {
        setTplId(tpl.id);
        set(old => ({ ...old, actionType:tpl.actionType, title:tpl.title, instruction:tpl.instruction }));
      };
      return h('form', { className:'bb-directive', onSubmit:e => {
        e.preventDefault();
        if (!valid || busy) return;
        const { due, ...fields } = form;
        submit({ ...fields, dueAt:due ? Date.parse(due) : null });
      } },
        directiveTemplateBar(tplId, busy, applyTemplate),
        h('label', null, '执行人', h('select', select('assigneePersonId'),
          h('option', { value:'' }, '请选择销售'),
          ...assignees.map(({ personId, name }) => h('option', { key:personId, value:personId },
            (name || '未命名') + ' · ' + personId.slice(-6))))),
        h('label', null, '任务类型', h('select', select('actionType'),
          h('option', { value:'internal_check' }, '仅限内部核查'),
          h('option', { value:'customer_followup' }, '客户跟进'))),
        directiveFields(form, set, busy),
        h('button', { type:'submit', disabled:busy || !valid, className:'bb-btn bb-brain-new' }, '生成草稿'));
    }

    function DirectiveBatchComposer({ assignees, customers, busy, batchEntries, onRunBatch, onRetryEntry, onClearBatch }) {
      const hasCustomers = customers.length > 0;
      const [source, setSource] = useState(() => hasCustomers ? 'customers' : 'sales');
      const [tplId, setTplId] = useState(DIRECTIVE_TEMPLATES[0].id);
      const [form, set] = useState({
        actionType:DIRECTIVE_TEMPLATES[0].actionType,
        title:DIRECTIVE_TEMPLATES[0].title,
        instruction:DIRECTIVE_TEMPLATES[0].instruction,
        due:'',
      });
      const [selected, setSelected] = useState([]);
      const [assigneeOverrides, setAssigneeOverrides] = useState({});
      const effectiveSource = source === 'customers' && !hasCustomers ? 'sales' : source;
      const assigneeById = new Map((assignees || []).map(a => [a.personId, a.name || '未命名']));

      const targets = effectiveSource === 'customers'
        ? customers.map(c => ({
            key:'cust:' + c.customerId,
            label:c.displayName + (c.organization ? ' · ' + c.organization : ''),
            assigneePersonId:assigneeOverrides[c.customerId] ?? c.matchedAssigneeId ?? '',
            ownerName:c.ownerName,
            grade:c.grade,
            contextKind:'sales.customer',
            contextId:c.customerId,
            fullDnd:c.fullDnd,
            contactRestricted:c.contactRestricted,
          }))
        : (assignees || []).map(p => ({
            key:'sales:' + p.personId,
            label:(p.name || '未命名') + ' · ' + p.personId.slice(-6),
            assigneePersonId:p.personId,
            ownerName:p.name || '未命名',
            grade:null,
            contextKind:null,
            contextId:null,
            fullDnd:false,
            contactRestricted:false,
          }));

      const targetMap = new Map(targets.map(t => [t.key, t]));
      const activeSelected = selected.filter(key => targetMap.has(key)).slice(0, DIRECTIVE_BATCH_MAX);
      const selectedTargets = activeSelected.map(key => targetMap.get(key));
      const dndBlocked = form.actionType === 'customer_followup' && selectedTargets.some(t => t.fullDnd);
      const missingAssignee = selectedTargets.some(t => !t.assigneePersonId);
      const overlapsUnknown = selectedTargets.some(target => batchEntries.some(entry =>
        entry.state === 'unknown' && entry.signature === batchSignature(target.key, buildPayload(target))));
      const valid = !busy && !overlapsUnknown && activeSelected.length > 0 && activeSelected.length <= DIRECTIVE_BATCH_MAX &&
        form.title.trim() && form.instruction.trim() && !dndBlocked && !missingAssignee;

      function applyTemplate(tpl) {
        setTplId(tpl.id);
        set(old => ({ ...old, actionType:tpl.actionType, title:tpl.title, instruction:tpl.instruction }));
      }
      function toggleTarget(key, checked) {
        setSelected(old => {
          const validOld = old.filter(k => targetMap.has(k));
          if (checked) return validOld.includes(key) || validOld.length >= DIRECTIVE_BATCH_MAX ? validOld : [...validOld, key];
          return validOld.filter(k => k !== key);
        });
      }
      function buildPayload(target) {
        const payload = {
          assigneePersonId:target.assigneePersonId,
          actionType:form.actionType,
          title:form.title.trim(),
          instruction:form.instruction.trim(),
          dueAt:form.due ? Date.parse(form.due) : null,
        };
        if (target.contextKind && target.contextId) {
          payload.contextKind = target.contextKind;
          payload.contextId = target.contextId;
        }
        return payload;
      }
      function submitBatch(e) {
        e.preventDefault();
        if (!valid) return;
        const plan = selectedTargets.map(target => ({
          key:target.key,
          label:target.label,
          assigneeName:assigneeById.get(target.assigneePersonId) || target.ownerName || '未命名',
          fullDnd:target.fullDnd,
          payload:buildPayload(target),
        }));
        onRunBatch(plan);
      }

      const stateLabels = {
        pending:['待执行', 'indigo'], running:['提交中…', 'blue'], ok:['草稿已生成', 'green'],
        failed:['已阻断', 'red'], unknown:['结果不明', 'orange'], stopped:['已中止', 'orange'],
      };
      const okCount = batchEntries.filter(x => x.state === 'ok').length;
      const failCount = batchEntries.filter(x => x.state === 'failed' || x.state === 'stopped').length;
      const unkCount = batchEntries.filter(x => x.state === 'unknown').length;

      return h('form', { className:'bb-directive bb-batch-form', onSubmit:submitBatch },
        h('div', { className:'bb-batch-rule' },
          '单批最多选 ', DIRECTIVE_BATCH_MAX, ' 项，逐条独立拟稿并绑定独立幂等键，仅生成待确认草稿；全面勿扰客户仅限内部核查，且必须在下方逐卡单独勾选确认，禁止批量确认。'),
        h('div', { className:'bb-brain-row' },
          h('div', { className:'bb-batch-tabs', role:'group', 'aria-label':'批量目标来源' },
            h('button', { type:'button', className:'bb-batch-tab', 'aria-pressed':effectiveSource === 'sales',
              disabled:busy, onClick:() => { setSource('sales'); setSelected([]); } }, '按销售（≤5）'),
            h('button', { type:'button', className:'bb-batch-tab', 'aria-pressed':effectiveSource === 'customers',
              disabled:busy || !hasCustomers, onClick:() => { setSource('customers'); setSelected([]); } },
              '按检索客户（' + customers.length + '）')),
          h('span', { className:'bb-pill bb-num', 'data-tone':'blue' }, '已选 ' + activeSelected.length + ' / ' + DIRECTIVE_BATCH_MAX)),
        directiveTemplateBar(tplId, busy, applyTemplate),
        h('label', null, '任务类型', h('select', { disabled:busy, value:form.actionType,
          onChange:e => set({ ...form, actionType:e.target.value }) },
          h('option', { value:'internal_check' }, '仅限内部核查'),
          h('option', { value:'customer_followup' }, '客户跟进'))),
        directiveFields(form, set, busy),
        h('div', { className:'bb-batch-list', role:'group', 'aria-label':'勾选批量拟稿目标' },
          !targets.length && h('small', null, effectiveSource === 'customers'
            ? '先在左侧向大脑检索客户后可在此勾选批量拟稿。' : '暂无可选销售'),
          ...targets.map(target => {
            const checked = activeSelected.includes(target.key);
            const capDisabled = busy || (!checked && activeSelected.length >= DIRECTIVE_BATCH_MAX);
            return h('div', { key:target.key, className:'bb-batch-target',
              'data-selected':checked ? 'true' : undefined, 'data-dnd':target.fullDnd ? 'true' : undefined },
              h('input', { type:'checkbox', checked, disabled:capDisabled,
                'aria-label':'选择 ' + target.label,
                onChange:e => toggleTarget(target.key, e.target.checked) }),
              h('div', { className:'bb-batch-main' },
                h('div', { className:'bb-brain-row' },
                  h('strong', null, target.label),
                  target.grade && h('span', { className:'bb-pill', 'data-grade':target.grade }, target.grade + ' 级'),
                  target.fullDnd && h('span', { className:'bb-pill', 'data-tone':'red' }, '全面勿扰'),
                  !target.fullDnd && target.contactRestricted && h('span', { className:'bb-pill', 'data-tone':'orange' }, '联系受限')),
                target.contextKind === 'sales.customer' && !target.assigneePersonId &&
                  h('select', { disabled:busy, 'aria-label':'为 ' + target.label + ' 选择执行人', value:'',
                    onChange:e => setAssigneeOverrides(old => ({ ...old, [target.contextId]:e.target.value })) },
                    h('option', { value:'' }, '请核对并选择主责销售'),
                    ...(assignees || []).map(p => h('option', { key:p.personId, value:p.personId },
                      (p.name || '未命名') + ' · ' + p.personId.slice(-6)))),
                target.fullDnd && h('small', { className:'bb-directive-alert' }, '全面勿扰仅限内部核查，确认下发须逐户单勾')));
          })),
        dndBlocked && h('div', { role:'alert', className:'bb-directive-alert' },
          '已选目标含全面勿扰客户，禁止「客户跟进」，请切换为「仅限内部核查」或取消勾选勿扰客户。'),
        overlapsUnknown && h('div', { role:'alert', className:'bb-directive-alert' }, batchRetryHint),
        missingAssignee && h('div', { role:'alert', className:'bb-directive-alert' }, '请为所选客户确认负责销售后再拟稿。'),
        h('div', { className:'bb-brain-row' },
          h('button', { type:'submit', disabled:!valid, className:'bb-btn bb-brain-new' },
            '受控生成 ' + activeSelected.length + ' 条草稿'),
          batchEntries.length > 0 && directiveButton('清空进度', onClearBatch, busy || unkCount > 0)),
        batchEntries.length > 0 && h('div', { className:'bb-batch-progress', role:'status' },
          h('div', { className:'bb-brain-row' },
            h('strong', null, '批量拟稿进度'),
            h('span', { className:'bb-pill bb-num', 'data-tone':unkCount || failCount ? 'orange' : 'green' },
              '成功 ' + okCount + ' · 阻断 ' + failCount + ' · 待核 ' + unkCount)),
          ...batchEntries.map(entry => {
            const [label, tone] = stateLabels[entry.state] || ['待处理', 'blue'];
            const canRetry = !busy && (entry.state === 'unknown' || entry.state === 'failed' || entry.state === 'stopped');
            const retryPayload = entry.state === 'unknown' ? entry.payload : {
              ...entry.payload,
              actionType:form.actionType,
              title:form.title.trim() || entry.payload.title,
              instruction:form.instruction.trim() || entry.payload.instruction,
              dueAt:form.due ? Date.parse(form.due) : entry.payload.dueAt,
            };
            return h('div', { key:entry.idempotencyKey, className:'bb-batch-item', 'data-state':entry.state },
              h('div', null,
                h('div', { className:'bb-brain-row' },
                  h('strong', null, entry.label),
                  h('span', { className:'bb-pill', 'data-tone':tone }, label)),
                entry.state === 'unknown' && h('div', null, entry.payload.title),
                entry.message && h('div', null, entry.message),
                h('div', { className:'bb-batch-idem' }, '幂等键 ' + entry.idempotencyKey.slice(0, 14))),
              canRetry && directiveButton(
                entry.state === 'unknown' ? '原键安全重试' : '单条重试',
                () => onRetryEntry(entry.idempotencyKey, retryPayload),
                busy,
                entry.state === 'unknown'));
          })));
    }

    function DirectiveCard({ item, busy, save, onNavigate }) {
      const { status, title, instruction, dueAt, restrictionSnapshot, contextId } = item;
      const draft = status === 'draft';
      const fullDnd = restrictionSnapshot?.fullDnd === true;
      const internal = item.actionType === 'internal_check';
      const [ack, setAck] = useState(false);
      const [form, set] = useState({ title, instruction, due:dueInput(dueAt) });
      const changed = title !== form.title || instruction !== form.instruction || dueInput(dueAt) !== form.due;
      const edit = () => save(item, 'edit', { title:form.title, instruction:form.instruction,
        ...(form.due !== dueInput(dueAt) && { dueAt:form.due ? Date.parse(form.due) : null }) });
      const blocked = busy || changed || (fullDnd && (!ack || !internal));
      const confirm = () => {
        if (!blocked) save(item, 'confirm', fullDnd ? { ackContactRestricted:true } : {});
      };
      // The boss can inspect the file even when the sales action has no outreach link.
      const query = '?customer=' + encodeURIComponent(contextId || '');
      const link = { target:'sales.customer', ref:contextId, label:item.contextLabel || '查看客户档案',
        webHref:'/sales/team' + query, harnessHash:'#sales-mine' + query };
      return h('article', { className:'bb-directive', 'data-status':status, 'data-overdue':item.overdue ? 'true' : undefined },
        h('div', { className:'bb-brain-row' },
          h('strong', null, directiveStates[status]),
          item.deliveryStatus === 'unmapped' && h('span', null, '站内已达，飞书未绑定'),
          item.deliveryStatus === 'unknown' && h('span', null, '飞书送达结果未知，已停止自动重发'),
          item.overdue && h('strong', { className:'bb-directive-alert' }, '已逾期'),
          h('span', { className:'bb-pill', 'data-tone':internal ? 'red' : 'blue' }, internal ? '仅限内部核查' : '客户跟进')),
        h('div', { className:'bb-brain-row' }, '执行人 · ' + (item.assigneeName || '姓名不可用'),
          item.contextKind === 'sales.customer' && brainLink(link) &&
            directiveButton(link.label, () => onNavigate(link), busy)),
        fullDnd && h('strong', { role:'alert', className:'bb-directive-alert' }, '该客户为全面勿扰，仅限内部核查，禁止对外联系'),
        !fullDnd && restrictionSnapshot?.blockedChannels?.includes('phone') && h('strong', { className:'bb-directive-alert' }, '禁止电话联系'),
        draft ? directiveFields(form, set, busy) : h(Fragment, null,
          h('strong', null, title), h('div', { className:'bb-directive-text' }, instruction),
          dueAt && h('small', null, '截止 ' + new Date(dueAt).toLocaleString('zh-CN'))),
        draft && fullDnd && h('label', { className:'bb-directive-ack' },
          h('input', { type:'checkbox', checked:ack, disabled:busy, onChange:e => setAck(e.target.checked) }),
          '确认仅下发内部核查任务'),
        status === 'completed' && h('div', { className:'bb-directive-receipt' }, '销售回执 · ' + item.receiptText),
        ['draft','dispatched','accepted'].includes(status) && h('div', { className:'bb-brain-row' },
          draft && changed && directiveButton('保存修改', edit, busy || !form.title.trim() || !form.instruction.trim(), true),
          draft && directiveButton('确认下发', confirm, blocked, !changed),
          directiveButton(draft ? '取消草稿' : '撤回指令', () => save(item, 'cancel'), busy)));
    }

    function useDirectives(brain, enabled, onNavigate) {
      const [items, setItems] = useState([]);
      const [filter, setFilter] = useState('全部');
      const [composeMode, setComposeMode] = useState(''); // '' | 'single' | 'batch'
      const [expanded, setExpanded] = useState(false);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [batchEntries, setBatchEntries] = useState([]);
      const scope = useRef(null);
      const opKeys = useRef(new Map());
      const batchRef = useRef([]);

      function setBatch(next) {
        batchRef.current = next;
        setBatchEntries(next);
      }
      function clearBatch() {
        const active = scope.current;
        if (!active || active.busy) return;
        if (active.locks.size) return setError(batchRetryHint);
        setError('');
        setBatch([]);
      }
      function updateBatchEntry(entry, patch) {
        const next = batchRef.current.map(row => row.idempotencyKey === entry.idempotencyKey ? { ...row, ...patch } : row);
        setBatch(next);
      }
      function syncDrafts(drafts) {
        const active = scope.current;
        if (!active) return;
        const fresh = drafts.filter(d => /^DIR-[0-9a-f]{24}$/.test(d?.id) && d.status === 'draft' && d.confirmedAt == null);
        if (!fresh.length) return;
        active.duringRead?.push(...fresh);
        setItems(old => mergeDrafts(old, fresh));
        setFilter('全部');
      }
      function mergeDrafts(items, drafts) {
        const byId = new Map(drafts.map(d => [d.id, d]));
        for (const item of items) {
          if (!byId.has(item.id) || byId.get(item.id).version <= item.version) byId.set(item.id, item);
        }
        return [...byId.values()];
      }
      function keyForOperation(opKey, signature) {
        const existing = opKeys.current.get(opKey);
        if (existing?.signature === signature) return existing.idempotencyKey;
        const idempotencyKey = crypto.randomUUID();
        opKeys.current.set(opKey, { signature, idempotencyKey });
        return idempotencyKey;
      }
      async function run(path = '', method = 'GET', fields) {
        const active = scope.current;
        if (!active || active.busy) return;
        active.busy = true;
        if (!fields) active.duringRead = [];
        setBusy(true);
        setError('');
        const opKey = method + ':' + path;
        try {
          let body;
          if (fields) {
            if (path === '/draft' && active.locks.has(batchSignature('sales:' + fields.assigneePersonId, fields)))
              return setError(batchRetryHint);
            const signature = JSON.stringify([method,path,fields]);
            body = { ...fields, idempotencyKey:keyForOperation(opKey, signature) };
          }
          const data = await brain.requestDirective(path, method, body);
          if (scope.current !== active) return;
          if (!fields) setItems(mergeDrafts(data.items.filter(item => /^DIR-[0-9a-f]{24}$/.test(item.id)), active.duringRead));
          else {
            const item = data.directive;
            setItems(old => [item, ...old.filter(d => d.id !== item.id)]);
            opKeys.current.delete(opKey);
            if (path === '/draft') setComposeMode('');
            setFilter('全部');
          }
        } catch (err) {
          if (scope.current !== active) return;
          if ([401,403,404].includes(err.status)) {
            setItems([]);
            opKeys.current.clear();
            // 交办入口的 404 不代表登录会话已切换，不能丢掉其他待核原键。
            setBatch([...active.locks.values()]);
          }
          setError(err.status && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '无法确认操作结果，请刷新交办列表。');
        } finally {
          if (scope.current === active) { active.busy = false; active.duringRead = null; setBusy(false); }
        }
      }

      async function executeBatchEntry(active, entry) {
        // 发出时即保留原请求，切走标签页再回来也只能按原键核对。
        active.locks.set(entry.signature, { ...entry, state:'unknown', message:batchRetryHint });
        updateBatchEntry(entry, { state:'running', message:'正在生成待确认草稿…', errorCode:null });
        try {
          const data = await brain.requestDirective('/draft', 'POST', {
            ...entry.payload,
            idempotencyKey:entry.idempotencyKey,
          });
          if (scope.current !== active) return 'aborted';
          const item = data.directive;
          setItems(old => [item, ...old.filter(d => d.id !== item.id)]);
          setFilter('全部');
          active.locks.delete(entry.signature);
          updateBatchEntry(entry, { state:'ok', directiveId:item.id, errorCode:null,
            message:'草稿已生成，请在下方确认卡核对后下发。' });
          return 'ok';
        } catch (err) {
          if (scope.current !== active) return 'aborted';
          const status = err?.status;
          const code = err?.code || err?.payload?.code || null;
          const msg = status && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '';
          if ([401,403,404].includes(status)) {
            setItems([]);
            opKeys.current.clear();
            const authMsg = msg || '登录或权限已失效，批量拟稿已中止。';
            setError(authMsg);
            if (entry.state !== 'unknown') active.locks.delete(entry.signature);
            updateBatchEntry(entry, { state:entry.state === 'unknown' ? 'unknown' : 'stopped', errorCode:code, message:authMsg });
            return 'auth_stop';
          }
          const rejected = status >= 400 && status < 500 && status !== 408;
          if (rejected) active.locks.delete(entry.signature);
          if (status === 429) {
            const limitMsg = msg || '触发服务端拟稿限流或待确认草稿上限，已暂停剩余项。';
            setError(limitMsg);
            updateBatchEntry(entry, { state:'failed', errorCode:code, message:limitMsg });
            return 'rate_stop';
          }
          if (rejected) {
            updateBatchEntry(entry, { state:'failed', errorCode:code,
              message:msg || '该客户当前业务校验未通过，不影响其余项。' });
            return 'failed';
          }
          // Network, 408 or 5xx error: outcome is unknown. Lock the original idempotencyKey & payload.
          updateBatchEntry(entry, { state:'unknown', errorCode:code,
            message:'网络或服务超时结果不明，已锁定原幂等键，请点击「原键安全重试」避免重复建草稿。' });
          return 'unknown';
        }
      }

      async function runBatch(plan) {
        const active = scope.current;
        if (!active || active.busy || !Array.isArray(plan) || !plan.length || plan.length > DIRECTIVE_BATCH_MAX) return;
        active.busy = true;
        setBusy(true);
        setError('');
        const entries = plan.map(item => {
          const signature = batchSignature(item.key, item.payload);
          const locked = active.locks.get(signature);
          if (locked) return locked;
          return { ...item, signature, idempotencyKey:crypto.randomUUID(), state:'pending',
            directiveId:null, errorCode:null, message:'等待逐条生成草稿…' };
        });
        // 新批次不得覆盖尚未核对的其他目标或同一目标的其他内容。
        setBatch([...active.locks.values()].filter(row => !entries.includes(row)).concat(entries));
        try {
          for (let i = 0; i < entries.length; i++) {
            if (scope.current !== active) break;
            const outcome = await executeBatchEntry(active, entries[i]);
            if (outcome === 'aborted') break;
            if (outcome === 'auth_stop' || outcome === 'rate_stop') {
              const reason = outcome === 'auth_stop'
                ? '身份或权限已变化，未执行此项。' : '已触发服务端限流或草稿上限，此项已暂停。';
              const next = batchRef.current.map(item => item.state === 'pending'
                ? { ...item, state:'stopped', message:reason } : item);
              setBatch(next);
              break;
            }
          }
        } finally {
          if (scope.current === active) { active.busy = false; setBusy(false); }
        }
      }

      async function retryBatchEntry(idempotencyKey, nextPayload) {
        const active = scope.current;
        if (!active || active.busy) return;
        const current = batchRef.current.find(e => e.idempotencyKey === idempotencyKey);
        if (!current || !['unknown','failed','stopped'].includes(current.state)) return;
        active.busy = true;
        setBusy(true);
        setError('');
        try {
          // Unknown outcome MUST reuse the exact original payload & idempotencyKey.
          let target = current;
          if (current.state !== 'unknown' && nextPayload) {
            const nextSig = batchSignature(current.key, nextPayload);
            if (active.locks.has(nextSig)) return setError(batchRetryHint);
            if (nextSig !== current.signature) {
              target = { ...current, payload:nextPayload, signature:nextSig, idempotencyKey:crypto.randomUUID() };
              updateBatchEntry(current, { payload:target.payload, signature:target.signature,
                idempotencyKey:target.idempotencyKey });
            }
          }
          await executeBatchEntry(active, target);
        } finally {
          if (scope.current === active) { active.busy = false; setBusy(false); }
        }
      }

      useEffect(() => {
        if (!enabled) return;
        const locks = brain.batchLocks ?? new Map();
        scope.current = { locks };
        setBatch([...locks.values()]);
        const detach = brain.attachDraftSync?.(syncDrafts);
        run();
        return () => { detach?.(); scope.current = null; opKeys.current.clear(); batchRef.current = []; setBatchEntries([]); setComposeMode(''); };
      }, [enabled, brain.meta.contextId]);
      if (!enabled) return {};
      function save(item, action, fields) {
        if (!/^DIR-[0-9a-f]{24}$/.test(item.id)) return;
        const edit = action === 'edit';
        return run('/' + item.id + (edit ? '' : '/' + action), edit ? 'PATCH' : 'POST',
          { expectedVersion:item.version, ...fields });
      }
      const card = item => h(DirectiveCard, { key:item.id + ':' + item.version, item, busy, save, onNavigate });
      const visible = items.filter(item => filter === '全部' || (filter === '待确认草稿' && item.status === 'draft') ||
        (filter === '进行中' && ['dispatched','accepted'].includes(item.status)) || (filter === '已完成' && item.status === 'completed'));
      const draftCount = items.filter(i => i.status === 'draft').length;
      const overdueCount = items.filter(i => i.overdue && ['dispatched','accepted'].includes(i.status)).length;
      const directiveStats = { total:items.length, draftCount, overdueCount };
      const toggleDirectives = () => setExpanded(v => !v);
      const batchCustomers = extractBatchCustomers(brain.chat?.turns, brain.meta.assignees);
      return {
        directivesOpen:expanded, toggleDirectives,
        directiveStats,
        renderDirective(ref) {
          const item = items.find(d => d.id === (ref?.id || ref));
          return item && card(item);
        },
        panel:h('aside', { className:'bb-directives', 'data-expanded':expanded },
          h('button', { type:'button', className:'bb-directive-toggle', 'aria-expanded':expanded,
            onClick:toggleDirectives }, '我下发的交办', directivePills(directiveStats), h('span', null, expanded ? '收起' : '展开')),
          h('div', { className:'bb-directive-list' },
            h('div', { className:'bb-directive-head' },
              h('strong', { className:'bb-directive-heading' }, '我下发的交办'),
              directiveButton('收起', toggleDirectives, false)),
            h('div', { className:'bb-brain-row' },
              h('select', { 'aria-label':'交办状态', value:filter, onChange:e => setFilter(e.target.value) },
                ...['全部','待确认草稿','进行中','已完成'].map(value => h('option', { key:value }, value))),
              directiveButton('刷新', () => run(), busy),
              directiveButton(composeMode === 'single' ? '收起表单' : '＋ 起草交办',
                () => setComposeMode(m => m === 'single' ? '' : 'single'), busy, true),
              directiveButton(composeMode === 'batch' ? '收起批量' : '批量拟稿',
                () => setComposeMode(m => m === 'batch' ? '' : 'batch'), busy)),
            error && h('div', { role:'alert', className:'bb-directive-alert' }, error),
            composeMode === 'single' && h(DirectiveComposer, {
              assignees:brain.meta.assignees || [], busy, submit:body => run('/draft','POST',body),
            }),
            composeMode === 'batch' && h(DirectiveBatchComposer, {
              assignees:brain.meta.assignees || [], customers:batchCustomers, busy,
              batchEntries, onRunBatch:runBatch, onRetryEntry:retryBatchEntry, onClearBatch:clearBatch,
            }),
            !visible.length && h('small', null, busy ? '正在读取…' : '暂无交办'),
            ...visible.map(card)))
      };
    }

    const voiceRate = 16000;
    const voiceLimit = 60;

    function brainWav(samples, sampleRate) {
      const frames = Math.min(voiceRate * voiceLimit, Math.round(samples.length * voiceRate / sampleRate));
      if (frames < voiceRate * 0.15) throw Error('录音太短，请重新录制。');
      const buffer = new ArrayBuffer(44 + frames * 2);
      const view = new DataView(buffer);
      const tag = (offset, text) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
      };
      tag(0, 'RIFF');
      view.setUint32(4, buffer.byteLength - 8, true);
      tag(8, 'WAVEfmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, voiceRate, true);
      view.setUint32(28, voiceRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      tag(36, 'data');
      view.setUint32(40, frames * 2, true);
      // Interpolate across the entire recording, including audio callback boundaries.
      for (let i = 0; i < frames; i++) {
        const position = i * sampleRate / voiceRate;
        const left = Math.floor(position);
        const a = samples[left], b = samples[left + 1] ?? a;
        const value = Math.max(-1, Math.min(1, a + (b - a) * (position - left)));
        view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
      }
      return { blob:new Blob([buffer], { type:'audio/wav' }), durationSec:frames / voiceRate };
    }

    function createBrainRecorder(onLimit) {
      let context, stream, source, processor, samples, timeout;
      let closed = false, length = 0;
      const stopTracks = media => media.getTracks().forEach(track => track.stop());
      function cancel() {
        if (closed) return;
        closed = true;
        clearTimeout(timeout);
        if (processor) processor.onaudioprocess = null;
        source?.disconnect();
        processor?.disconnect();
        if (stream) stopTracks(stream);
        context?.close().catch(() => {});
        samples = null;
      }
      async function start() {
        const Audio = window.AudioContext || window.webkitAudioContext;
        if (window.isSecureContext === false) throw Error('请使用 HTTPS 或 localhost 打开看板后再录音。');
        if (!Audio || !navigator.mediaDevices?.getUserMedia) throw Error('当前浏览器不支持麦克风录音。');
        try {
          // Resume from the click gesture, before waiting for the permission dialog.
          context = new Audio();
          await Promise.all([
            context.state === 'suspended' && context.resume(),
            navigator.mediaDevices.getUserMedia({ audio:true }).then(media => {
              if (closed) stopTracks(media);
              else stream = media;
            }),
          ]);
          if (closed) return;
          samples = new Float32Array(context.sampleRate * voiceLimit);
          source = context.createMediaStreamSource(stream);
          // One input channel lets Web Audio downmix. Leave the output silent.
          processor = context.createScriptProcessor(2048, 1, 1);
          processor.onaudioprocess = event => {
            if (closed) return;
            const chunk = event.inputBuffer.getChannelData(0).subarray(0, samples.length - length);
            samples.set(chunk, length);
            length += chunk.length;
            if (length === samples.length) onLimit();
          };
          source.connect(processor);
          processor.connect(context.destination);
          timeout = setTimeout(onLimit, voiceLimit * 1000);
        } catch (error) {
          cancel();
          if (['NotAllowedError','SecurityError'].includes(error.name)) throw Error('请允许浏览器使用麦克风。');
          if (error.name === 'NotFoundError') throw Error('未找到麦克风，请检查设备。');
          throw Error('无法启动录音，请检查麦克风是否被占用或更换浏览器。');
        }
      }
      function stop() {
        const audio = samples.subarray(0, length), rate = context.sampleRate;
        cancel();
        return brainWav(audio, rate);
      }
      return { start, stop, cancel };
    }

    function voiceError(status) {
      return ({
        400:'录音无效，请重新录制。', 413:'录音过长，请缩短后重试。', 415:'录音格式不受支持，请更换浏览器。',
        422:'未听清语音，请重新录制。', 429:'语音输入过于频繁，请稍后重试。', 503:'语音识别服务暂不可用，请稍后重试。',
      })[status] || '语音识别失败，请检查网络后重试。';
    }

    function useBrainVoice(enabled, interactive, setChat, transcribe) {
      const active = useRef(null);
      const input = useRef(null);
      const [phase, setPhase] = useState('');
      const [seconds, setSeconds] = useState(0);
      const report = error => setChat(old => ({ ...old, error }));
      function cancel() {
        const job = active.current;
        if (!job) return;
        active.current = null;
        clearInterval(job.timer);
        job.recorder.cancel();
        job.controller.abort();
        setPhase('');
      }
      async function finish(job) {
        if (active.current !== job || !job?.recording) return;
        job.recording = false;
        clearInterval(job.timer);
        let blob;
        try {
          ({ blob } = job.recorder.stop());
          setPhase('recognizing');
          const result = await transcribe(blob, job.controller.signal);
          if (active.current !== job || !interactive()) return;
          const text = result.schemaVersion === 1 && typeof result.text === 'string' && result.text.trim();
          if (!text) return report(voiceError(422));
          setChat(old => {
            const combined = old.draft ? old.draft + ' ' + text : text;
            const draft = combined.slice(0, 1000).replace(/[\uD800-\uDBFF]$/, '');
            return { ...old, draft, error:combined.length > 1000 ? '已达到 1000 字上限，部分语音未填入。' : '' };
          });
          input.current?.focus();
        } catch (error) {
          if (active.current === job) report(blob ? voiceError(error.status) : error.message);
        } finally {
          if (active.current === job) {
            active.current = null;
            setPhase('');
          }
        }
      }
      async function begin() {
        if (!enabled || !interactive() || active.current) return;
        const job = { controller:new AbortController(), recorder:createBrainRecorder(() => finish(job)) };
        active.current = job;
        report('');
        setPhase('starting');
        try {
          await job.recorder.start();
          if (active.current !== job) return;
          job.recording = true;
          setSeconds(0);
          setPhase('recording');
          const started = Date.now();
          job.timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
        } catch (error) {
          if (active.current !== job) return;
          cancel();
          report(error.message);
        }
      }
      return { input, phase, seconds, begin, stop:() => finish(active.current), cancel, isActive:() => !!active.current };
    }

    const brainPath = '/api/boss-board/v1/brain';
    const emptyChat = () => ({ list:[], id:'', turns:[], draft:'', pending:'', busy:'', error:'', expanded:false });
    const validConversation = id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id);
    const progressStages = [
      { stage:'verifying_scope', label:'核验老板权限与业务日' },
      { stage:'planning', label:'理解问题与规划查询' },
      { stage:'calling_tools', label:'核对实时只读工具数据' },
      { stage:'synthesizing', label:'汇总脱敏真数卡片' },
    ];
    const progressStageMap = new Map(progressStages.map(item => [item.stage, item.label]));
    const defaultProgress = clientRequestId => ({
      clientRequestId, state:'running', stage:'verifying_scope', round:0, pendingSync:true,
      steps:progressStages.map((item, i) => ({ ...item, status:i === 0 ? 'active' : 'pending' })),
    });
    function normalizeBrainProgress(raw, expectedId) {
      if (!raw || typeof raw !== 'object' || raw.clientRequestId !== expectedId) return null;
      if (!['running','completed','degraded','failed','aborted'].includes(raw.state)) return null;
      const stage = progressStageMap.has(raw.stage) ? raw.stage : null;
      const steps = Array.isArray(raw.steps)
        ? raw.steps.filter(step => step && progressStageMap.has(step.stage) &&
            ['pending','active','done','failed'].includes(step.status))
            .map(step => ({
              stage:step.stage,
              label:typeof step.label === 'string' && step.label.trim() ? step.label.trim().slice(0,40) : progressStageMap.get(step.stage),
              status:step.status,
              ...(step.stage === 'calling_tools' && Array.isArray(step.tools) && {
                tools:step.tools.filter(t => t && typeof t.toolId === 'string' && typeof t.title === 'string' &&
                  ['running','done','failed'].includes(t.status)).slice(0,8).map(t => ({
                  toolId:t.toolId.slice(0,64),
                  department:typeof t.department === 'string' ? t.department.slice(0,32) : '',
                  title:t.title.trim().slice(0,40),
                  status:t.status,
                })),
              }),
            }))
        : [];
      return {
        clientRequestId:expectedId, state:raw.state, stage,
        round:Number.isSafeInteger(raw.round) && raw.round >= 0 ? raw.round : 0,
        steps:steps.length ? steps : defaultProgress(expectedId).steps,
        pendingSync:false,
      };
    }

    // Keep conversation state above the tab views. Snapshot refresh hides it
    // until meta revalidates the same login, without cancelling a running turn.
    function useBossBrain(selectedTab, setSelectedTab, onSessionExpired) {
      const probeRequest = useRef(null);
      const session = useRef(null);
      const activeRun = useRef({ token:0, controller:null, timer:null, clientRequestId:'' });
      const [meta, setMeta] = useState(null);
      const [chat, setChat] = useState(emptyChat);
      const [progress, setProgress] = useState(null);
      const update = patch => setChat(old => ({ ...old, ...patch }));
      const current = session.current;
      const live = () => current && current === session.current && !current.controller.signal.aborted;
      const interactive = () => live() && probeRequest.current && !current.locked;
      const voice = useBrainVoice(meta?.voiceInputEnabled === true, interactive, setChat,
        (blob, signal) => request('/voice-transcribe', 'POST', blob, brainPath, signal));

      function stopActiveTurn(abort = false) {
        const run = activeRun.current;
        if (run.timer) {
          clearTimeout(run.timer);
          run.timer = null;
        }
        if (abort) {
          run.token++;
          run.controller?.abort();
          run.controller = null;
          run.clientRequestId = '';
        }
        setProgress(null);
      }

      function suspend() {
        voice.cancel();
        probeRequest.current?.abort();
        probeRequest.current = null;
        setMeta(null);
      }
      function reset() {
        stopActiveTurn(true);
        suspend();
        session.current?.controller.abort();
        session.current = null;
        setChat(emptyChat());
        setSelectedTab(tab => tab === 'brain' ? 'overview' : tab);
      }
      useEffect(() => () => {
        stopActiveTurn(true);
        voice.cancel();
        probeRequest.current?.abort();
        session.current?.controller.abort();
      }, []);

      async function probe() {
        suspend();
        const controller = new AbortController();
        probeRequest.current = controller;
        try {
          const result = await fetchBoardJson(brainPath + '/meta', controller.signal, { redirect:'error' });
          if (controller.signal.aborted) return;
          if (result.enabled !== true) return reset();
          if (!session.current || session.current.contextId !== result.contextId) {
            session.current?.controller.abort();
            session.current = { contextId:result.contextId, controller:new AbortController(), revision:0, batchLocks:new Map() };
            setChat(emptyChat());
          }
          setMeta(result);
        } catch (error) {
          if (controller.signal.aborted) return;
          reset();
          if (error.status === 401) onSessionExpired?.();
        }
      }

      async function request(path, method = 'GET', body, root = brainPath, operationSignal) {
        if (!live()) throw Error();
        const sessionSignal = current.controller.signal;
        const signal = operationSignal ? AbortSignal.any([sessionSignal, operationSignal]) : sessionSignal;
        const wav = path === '/voice-transcribe';
        const headers = {};
        if (current.contextId) headers['x-boss-brain-context'] = current.contextId;
        if (body) headers['content-type'] = wav ? 'audio/wav' : 'application/json';
        try {
          return await fetchBoardJson(root + path, signal,
            { method, headers, body:wav ? body : JSON.stringify(body), redirect:'error' });
        } catch (error) {
          if (signal.aborted) throw error;
          if (live() && root === directiveRoot && error.status === 404) {
            setMeta(old => old && { ...old, directivesEnabled:false, assignees:undefined });
            throw error;
          }
          if (live() && [401,403,404].includes(error.status)) {
            const recheck = error.status === 404 && probeRequest.current && !document.hidden;
            reset();
            if (error.status === 401) onSessionExpired?.();
            // A deleted conversation and a disabled entry both return 404.
            if (recheck) probe();
          }
          throw error;
        }
      }
      async function loadList() {
        const revision = ++current.revision;
        try {
          const data = await request('/conversations');
          if (live() && current.revision === revision)
            update({ list:data.conversations.filter(row => validConversation(row.id)).slice(0,20) });
        } catch {
          if (live() && current.revision === revision) update({ error:'最近问答加载失败，请稍后重试。' });
        }
      }
      useEffect(() => {
        if (meta && selectedTab === 'brain' && live() && !current.locked) loadList();
      }, [meta, selectedTab]);

      async function perform(busy, action, pending = '') {
        if (!interactive()) return;
        const lockId = current.lockId = (current.lockId || 0) + 1;
        current.locked = true;
        update({ busy, pending, error:'', expanded:false });
        try {
          await action();
        } catch (error) {
          if (!live() || current.lockId !== lockId) return;
          const message = error.status && /[\u4e00-\u9fff]/.test(error.message) ? error.message
            : busy === '发送中' ? '网络异常，未能确认回答。请先查看最近问答，避免重复提问。' : '网络异常，请稍后重试。';
          update({ error:message });
        } finally {
          if (current.lockId === lockId) {
            current.locked = false;
            if (live()) update({ busy:'', pending:'' });
          }
        }
      }
      function start() {
        if (!interactive()) return;
        stopActiveTurn(true);
        voice.cancel();
        setChat(old => ({ ...emptyChat(), list:old.list }));
      }
      function open(id) {
        return perform('读取中', async () => {
          stopActiveTurn(true);
          voice.cancel();
          const data = await request('/conversations/' + id);
          if (!live()) return;
          if (data.conversation.id !== id || !Array.isArray(data.turns)) throw Error();
          update({ id, turns:data.turns, draft:'' });
        });
      }
      function remove(row) {
        if (!interactive()) return;
        return perform('删除中', async () => {
          stopActiveTurn(true);
          voice.cancel();
          const data = await request('/conversations/' + row.id, 'DELETE');
          if (!live() || !data.deleted) return;
          setChat(old => ({ ...(old.id === row.id ? emptyChat() : old), list:old.list.filter(item => item.id !== row.id) }));
          loadList();
        });
      }
      function pollProgress(clientRequestId, runToken, signal) {
        const headers = current?.contextId ? { 'x-boss-brain-context':current.contextId } : {};
        async function step() {
          if (signal.aborted || !live() || activeRun.current.token !== runToken) return;
          try {
            const raw = await fetchBoardJson(brainPath + '/progress/' + encodeURIComponent(clientRequestId),
              signal, { method:'GET', headers, redirect:'error' });
            if (signal.aborted || !live() || activeRun.current.token !== runToken) return;
            const parsed = normalizeBrainProgress(raw, clientRequestId);
            if (parsed) {
              setProgress(parsed);
              if (parsed.state !== 'running') return;
            }
          } catch (error) {
            if (signal.aborted || !live() || activeRun.current.token !== runToken) return;
            // Progress 404 (not registered yet or already cleaned) must NEVER clear the active conversation.
            if (error.status === 401 || error.status === 403) {
              reset();
              if (error.status === 401) onSessionExpired?.();
              return;
            }
            if (error.status !== 404) return;
          }
          if (signal.aborted || !live() || activeRun.current.token !== runToken) return;
          activeRun.current.timer = setTimeout(step, 700);
        }
        activeRun.current.timer = setTimeout(step, 350);
      }

      function cancelSend() {
        if (!live() || !activeRun.current.controller) return;
        current.lockId = (current.lockId || 0) + 1;
        stopActiveTurn(true);
        current.locked = false;
        update({ busy:'', pending:'', error:'' });
      }

      function send(text) {
        const message = text.trim();
        if (!message || voice.isActive()) return;
        return perform('发送中', async () => {
          const idempotencyKey = crypto.randomUUID();
          const progressEnabled = meta?.turnProgressEnabled === true;
          const clientRequestId = progressEnabled ? 'req_' + crypto.randomUUID().replaceAll('-', '').slice(0, 24) : '';
          const body = { message, idempotencyKey, ...(chat.id && { conversationId:chat.id }),
            ...(progressEnabled && { clientRequestId }) };
          const turnController = new AbortController();
          const runToken = ++activeRun.current.token;
          if (activeRun.current.timer) clearTimeout(activeRun.current.timer);
          activeRun.current = { token:runToken, controller:turnController, timer:null, clientRequestId };
          if (progressEnabled) {
            setProgress(defaultProgress(clientRequestId));
            pollProgress(clientRequestId, runToken, AbortSignal.any([current.controller.signal, turnController.signal]));
          }
          try {
            const payload = await request('/chat', 'POST', body, brainPath, turnController.signal);
            if (!live() || activeRun.current.token !== runToken) return;
            const id = payload.conversationId;
            if (!validConversation(id) || (chat.id && chat.id !== id)) throw Error();
            if (Array.isArray(payload.draftDirectives) && payload.draftDirectives.length)
              current.syncDrafts?.(payload.draftDirectives);
            update({ id, draft:text === chat.draft ? '' : chat.draft,
              turns:[...chat.turns, { id:idempotencyKey, role:'user', content:message },
                { id:payload.turnId, role:'assistant', content:payload.answer, payload }] });
            loadList();
          } catch (error) {
            if (turnController.signal.aborted && activeRun.current.token !== runToken) return;
            throw error;
          } finally {
            if (activeRun.current.token === runToken) stopActiveTurn(true);
          }
        }, message);
      }
      return { meta, chat, progress, voice, reset, suspend, probe, start, open, remove, send, cancelSend,
        batchLocks:current?.batchLocks,
        attachDraftSync(syncDrafts) {
          if (!live()) return;
          current.syncDrafts = syncDrafts;
          return () => { if (current.syncDrafts === syncDrafts) delete current.syncDrafts; };
        },
        requestDirective:(path, method, body) => request(path, method, body, directiveRoot),
        edit:draft => { if (interactive()) update({ draft }); },
        toggle:() => { if (interactive()) update({ expanded:!chat.expanded }); } };
    }

    function brainText(content) {
      const inline = text => text.split(/(\*\*[^*\n]+\*\*)/g).map((part, i) =>
        i % 2 ? h('strong', { key:i }, part.slice(2,-2)) : part);
      const blocks = [];
      let list;
      for (const line of content.split(/\r?\n/)) {
        const bullet = line.match(/^\s*([-*+]|\d+[.)、])\s+(.+)/);
        if (bullet) {
          const tag = /^\d/.test(bullet[1]) ? 'ol' : 'ul';
          if (list?.tag !== tag) {
            list = { tag, items:[] };
            blocks.push(list);
          }
          list.items.push(h('li', { key:list.items.length }, ...inline(bullet[2])));
        } else {
          list = null;
          if (!line.trim()) continue;
          const heading = line.match(/^#{1,6}\s+(.+)/);
          blocks.push({ tag:heading ? 'h3' : 'p', items:inline(heading ? heading[1] : line) });
        }
      }
      return blocks.map(({ tag, items }, i) => h(tag, { key:'t-' + i }, ...items));
    }

    function brainMetrics(toolId, data) {
      const { flow, companyCohort:c } = data;
      const risk = value => value > 0 ? 'red' : 'green';
      const due = value => value > 0 ? 'orange' : 'teal';
      switch (toolId) {
        case 'directives.status.v1': {
          const c = data.counts || {};
          const open = Number.isFinite(c.dispatched) && Number.isFinite(c.accepted) ? c.dispatched + c.accepted : null;
          return [['进行中', open, 'blue'], ['已完成', c.completed, 'green'],
            ['已逾期', c.overdue, risk(c.overdue)], ['草稿', c.draft, 'indigo']];
        }
        case 'sales.summary.v1': return [
          ...(data.customerPool ? [
            ['累计总客资', data.customerPool.total, 'indigo'],
            ['已上传材料', data.customerPool.uploadedTotal, 'teal'],
          ] : []),
          ['新客', flow?.newCustomers, 'blue'], ['有效沟通', flow?.effectiveComm, 'green'],
          ['电话', flow?.phoneCalls, 'teal'], ['确认成交', flow?.dealsConfirmed, 'indigo'],
        ];
        case 'sales.focusCustomers.v1': return [['S/A 在跟', data.totalPipeline, 'blue'], ['S 级', data.byGrade?.S, 'orange'],
          ['A 级', data.byGrade?.A, 'indigo'], ['已逾期', data.overduePipelineCount, risk(data.overduePipelineCount)],
          ['七天截图提示', data.screenshotSuggested7d, 'teal']];
        case 'sales.cohort.v1': return [['同批新客', c?.total, 'blue'], ['有依据', c?.followed, 'green'],
          ['时间待核', c?.timePending, 'teal'], ['仅尝试', c?.attemptOnly, 'orange'],
          ['暂无依据', c?.noEvidence, risk(c?.noEvidence)], ['可核对', c?.actionable, risk(c?.actionable)]];
        case 'sales.workItems.v1': return [
          ['待核截图', data.materialPending?.pendingScreenshots, 'blue'],
          ['逾期计划', data.scheduledPlans?.overduePlans, risk(data.scheduledPlans?.overduePlans)],
          ['今日到期', data.scheduledPlans?.dueTodayPlans, due(data.scheduledPlans?.dueTodayPlans)],
          ['同批待核', data.cohortReview?.actionableCount, due(data.cohortReview?.actionableCount)],
          ['待认领', data.ownershipAndIntake?.unclaimedHeld, 'blue'], ['归属冲突', data.ownershipAndIntake?.conflictHeld, 'blue'],
          ['红线未处置', data.complianceAndRisk?.redlineOpen, risk(data.complianceAndRisk?.redlineOpen)]];
        case 'sales.roster.v1': return [['在职销售', data.total, 'blue']];
        default: return [];
      }
    }

    const brainDepartment = id => id === 'sales' ? '销售' : id === 'directives' ? '交办' : id;
    const brainCount = n => Number.isFinite(n) ? n : '—';
    function customerTable({ totalMatched, returnedCount, truncated, items = [] }) {
      const uploads = { uploaded:'已上传', unuploaded:'未上传', waived:'已豁免', timePending:'时间待核' };
      const uploadTones = { uploaded:'green', unuploaded:'orange', waived:'teal', timePending:'blue' };
      const stageTones = { new:'blue', contacting:'teal', proposal:'indigo', appointed:'blue', won:'green' };
      const pill = (label, tone) => h('span', { className:'bb-pill', 'data-tone':tone }, label);
      const stages = { new:'新客 · 待上传', contacting:'沟通中', proposal:'方案中', appointed:'已预约',
        won:'已成交', sleeping:'休眠', lost:'流失' };
      return h(Fragment, null,
        h('p', { className:'bb-brain-note' }, '匹配 ' + brainCount(totalMatched) + ' 户 · 返回 ' + brainCount(returnedCount) + ' 户',
          truncated && ' · 结果已截断，请缩小查询范围'),
        items.length > 0 && h('table', { className:'bb-brain-table' },
          h('thead', null, h('tr', null, ...['客户','评级','负责人','状态'].map(title => h('th', { key:title, scope:'col' }, title)))),
          h('tbody', null, ...items.map(row => h('tr', { key:row.customerId },
            h('td', null, h('strong', null, row.displayName), row.organization && h('small', null, row.organization)),
            h('td', null, h('span', { className:'bb-pill', 'data-grade':row.grade },
              row.grade === 'pending' ? '待评' : row.grade || '—')),
            h('td', null, row.ownerName || '—'),
            h('td', null, h('div', { className:'bb-brain-row' },
              stages[row.stage] && pill(stages[row.stage], stageTones[row.stage]),
              pill(uploads[row.uploadStatus] || '上传未知', uploadTones[row.uploadStatus]),
              row.overdue && pill('逾期', 'red'),
              row.fullDnd ? pill('勿扰', 'red') : row.contactRestricted && pill('联系受限', 'red'))))))));
    }

    function directiveTable({ totalMatched, returnedCount, truncated, items = [] }) {
      return h(Fragment, null,
        h('p', { className:'bb-brain-note' }, '匹配 ' + brainCount(totalMatched) + ' 项 · 返回 ' + brainCount(returnedCount) + ' 项',
          truncated && ' · 仅展示最近更新的部分交办'),
        items.length > 0 && h('table', { className:'bb-brain-table' },
          h('thead', null, h('tr', null, ...['交办','执行人','进度','回执'].map(label => h('th', { key:label, scope:'col' }, label)))),
          h('tbody', null, ...items.map(row => h('tr', { key:row.id },
            h('td', null, row.title, row.contextLabel && h('small', null, row.contextLabel)),
            h('td', null, row.assigneeName || '—'),
            h('td', null, h('span', { className:'bb-pill', 'data-status':row.status }, directiveStates[row.status] || '—'),
              row.overdue && h('span', { className:'bb-pill', 'data-tone':'red' }, '已逾期')),
            h('td', null, row.receiptText ? h('div', { className:'bb-directive-receipt' }, row.receiptText) : '—'))))));
    }

    function brainCard({ toolId, data, title, status }, key) {
      const c = toolId === 'sales.cohort.v1' && data.companyCohort;
      const period = data.companyCohort?.date || (data.from && (data.from === data.to ? data.from : data.from + ' 至 ' + data.to));
      return h('section', { className:'bb-brain-card', key:'c-' + key },
        h('h4', null, h('span', { className:'bb-dot', 'data-tone':toolId === 'directives.status.v1' ? 'indigo' : 'blue' }),
          title, period && ' · ' + period, status === 'partial' && ' · 部分数据可用'),
        c && cohortStack(c),
        toolId === 'sales.customers.search.v1' ? customerTable(data)
          : h('dl', null, ...brainMetrics(toolId, data).map(([label, value, tone]) =>
            h('div', { key:label, 'data-tone':tone }, h('dt', null, label), h('dd', { className:'bb-num' }, brainCount(value))))),
        Number.isFinite(c?.waived) && c.waived > 0 && h('span', { className:'bb-pill', 'data-tone':'teal' },
          '本次无需上传 ' + c.waived + ' 位'),
        toolId === 'directives.status.v1' && directiveTable(data));
    }

    // Only accept the exact paired routes produced by resolveDrilldown.
    function brainLink(link) {
      if (!link?.label) return false;
      if (link.target === 'sales.customer' && typeof link.ref === 'string' && link.ref.length <= 128 &&
          link.ref && !/[\r\n\t\\]|\.\.|^\/\//.test(link.ref)) {
        const query = '?customer=' + encodeURIComponent(link.ref);
        return link.webHref === '/sales/team' + query && link.harnessHash === '#sales-mine' + query;
      }
      const hash = link.target === 'sales.daily' ? '#sales-reports' : link.target === 'sales.team' ? '#sales-team' : null;
      return hash && link.harnessHash === hash && link.webHref === '/sales/team' + hash;
    }

    function brainAnswer(turn, onNavigate, renderDirective) {
      const { toolTraces = [], cards = [], drilldowns = [], dataAsOf, degraded, draftDirectives = [] } = turn.payload || {};
      const links = drilldowns.filter(brainLink);
      const caveats = [...new Set(cards.flatMap(card => card.caveats || []))];
      const directives = renderDirective ? draftDirectives.map((ref, i) =>
        h(Fragment, { key:'d-' + (ref?.id || ref) + '-' + i }, renderDirective(ref))) : [];
      return h('article', { className:'bb-brain-answer', key:turn.id },
        h('div', { className:'bb-brain-row bb-brain-trace', key:'trace' },
          h(Icon, { name:'plug', size:14 }), draftDirectives.length ? '本轮工具' : toolTraces.length ? '只读工具' : '未调用工具',
          ...toolTraces.map((trace, i) => h('span', { key:i, title:trace.metricVersion, 'data-dept':trace.department },
            trace.department && brainDepartment(trace.department) + ' · ', trace.title)),
          dataAsOf && h('time', { dateTime:dataAsOf }, '数据截至 ' + new Date(dataAsOf).toLocaleString('zh-CN',
            { timeZone:'Asia/Shanghai', hour12:false }) + ' 北京时间')),
        degraded && h('div', { className:'bb-brain-warning', role:'status', key:'warning' }, '降级展示 · 仅显示本轮已核验的只读数据'),
        ...brainText(turn.content || ''),
        ...cards.map(brainCard),
        ...caveats.map(note => h('p', { className:'bb-brain-note', key:'n-' + note }, note)),
        links.length > 0 && h('div', { className:'bb-brain-row bb-brain-links', key:'links' },
          ...links.map(link => h('button', { type:'button', key:link.webHref, className:'bb-btn',
            onClick:() => onNavigate(link) }, h(Icon, { name:'arrowUpRight', size:13 }), link.label))),
        ...directives);
    }

    function brainProgressCard(progress, onCancel) {
      const steps = progress.steps || [];
      const active = steps.find(step => step.status === 'active') || steps.at(-1);
      const toolStep = steps.find(step => step.stage === 'calling_tools' && step.tools?.length);
      const title = progress.pendingSync ? '正在连接大脑并核验权限与业务日…' : (active?.label || '正在处理提问') + '…';
      return h('section', { className:'bb-brain-progress', role:'status', 'aria-live':'polite' },
        h('div', { className:'bb-progress-head' },
          h('strong', null, h('span', { className:'bb-progress-spin', 'aria-hidden':'true' }), title),
          h('span', { className:'bb-pill', 'data-tone':'blue' }, '真实可验证阶段'),
          onCancel && h('button', { type:'button', className:'bb-btn bb-btn-ghost', onClick:onCancel }, '取消本次提问')),
        h('div', { className:'bb-progress-steps' },
          ...steps.map((step, i) => h('div', { key:step.stage, className:'bb-progress-step', 'data-state':step.status },
            step.status === 'done' ? '✓ ' : (i + 1) + '. ', step.label))),
        toolStep && h('div', { className:'bb-progress-tools' },
          ...toolStep.tools.map((tool, i) => h('span', { key:tool.toolId + '-' + i, className:'bb-pill',
            'data-tone':tool.status === 'done' ? 'green' : tool.status === 'failed' ? 'red' : 'blue' },
            tool.department ? brainDepartment(tool.department) + ' · ' : '', tool.title,
            tool.status === 'done' ? ' ✓' : tool.status === 'failed' ? ' 失败' : ' 查询中'))),
        h('div', { className:'bb-progress-meta' },
          h('span', null, '绑定请求标识：' + progress.clientRequestId),
          h('span', null, '零推理草稿 · 零原始参数 · 零未核验数字')));
    }

    function BrainView({ brain, onNavigate, board }) {
      const { chat, meta, progress, voice, start, open, remove, edit, toggle, send, cancelSend } = brain;
      useEffect(() => () => voice?.cancel(), []);
      const { panel, renderDirective, directivesOpen, toggleDirectives, directiveStats } =
        useDirectives(brain, meta?.directivesEnabled === true && !board?.boardSummaryOnly, onNavigate);
      const { list, id, turns, draft, busy, pending, error, expanded } = chat;
      const [removal, setRemoval] = useState(null);
      function askRemoval(row) {
        const text = '确定删除问答「' + row.title + '」及全部消息？删除后无法恢复。';
        // Browser views always use the board dialog. A non-DOM host can supply its own confirmation.
        const { confirm:hostConfirm } = window.document ? {} : window;
        if (hostConfirm) {
          if (hostConfirm(text) === true) remove(row);
          return;
        }
        setRemoval({ row, text });
      }
      const log = useRef(null);
      useEffect(() => {
        if (!log.current) return;
        const last = log.current.lastElementChild;
        log.current.scrollTop = last?.classList.contains('bb-brain-answer') ? last.offsetTop - 16 : log.current.scrollHeight;
      }, [turns, pending]);
      const locked = !!busy;
      const recording = voice?.phase === 'recording';
      const sendLocked = locked || !!voice?.phase;
      const micLabel = recording ? '停止录音' : '语音输入';
      const newButton = h('button', { type:'button', className:'bb-btn bb-brain-new', disabled:locked, onClick:start }, '＋ 新建问答');
      return h('div', { className:'bb-brain' + (panel ? ' bb-with-directives' : ''), 'data-directives-open':directivesOpen },
        h('div', { className:'bb-brain-mobile' },
          h('button', { type:'button', className:'bb-btn', 'aria-expanded':expanded, onClick:toggle },
            expanded ? '收起问答' : '最近问答', h(Icon, { name:'chevronRight', size:14 })), newButton),
        h('aside', { className:'bb-brain-side', 'data-expanded':expanded },
          newButton,
          h('h3', null, '最近问答'),
          h('div', { className:'bb-brain-history' },
            !list.length && h('span', { className:'bb-brain-note' }, '暂无历史问答'),
            ...list.map(row => h('div', { key:row.id, 'data-active':id === row.id },
              h('button', { type:'button', title:row.title, 'aria-current':id === row.id, disabled:locked, onClick:() => open(row.id) },
                h('span', null, row.title),
                h('small', null, new Date(row.updatedAt).toLocaleDateString('zh-CN', { timeZone:'Asia/Shanghai' }),
                  ' · ', Math.floor(row.turnCount / 2), ' 轮')),
              h('button', { type:'button', title:'删除问答', 'aria-label':'删除问答 ' + row.title,
                disabled:locked, onClick:() => askRemoval(row) }, h(Icon, { name:'x', size:15 }))))),
          h('div', { className:'bb-brain-sockets' },
            h('strong', null, h(Icon, { name:'plug', size:14 }), '已挂载大脑插座'),
            h('div', null, (meta.departments || []).map(brainDepartment).join('、') || '暂无部门',
              h('span', null, (meta.tools || []).length, panel ? ' 个工具' : ' 个只读工具')))),
        h('section', { className:'bb-brain-main', 'aria-label':'AI 公司大脑' },
          h('header', null, h('strong', null, 'AI 公司大脑'), h('span', { className:'bb-brain-note' },
            panel ? '经营问答 · 交办需确认下发' : '经营问答 · 只读查询'),
            panel && h('button', { type:'button', className:'bb-btn bb-directives-btn',
              'aria-expanded':directivesOpen, onClick:toggleDirectives },
              h(Icon, { name:'checklist', size:16 }), directivesOpen ? '收起交办栏' : '我下发的交办',
              directivePills(directiveStats))),
          h('div', { className:'bb-brain-prompts' },
            ...(meta.quickPrompts || []).map(prompt => h('button', { key:prompt, type:'button', disabled:sendLocked,
              className:'bb-btn', onClick:() => send(prompt) }, prompt))),
          h('div', { className:'bb-brain-log', role:'log', ref:log },
            !turns.length && !busy && h('div', { className:'bb-brain-empty' }, h(Icon, { name:'sales', size:28 }),
              h('h2', null, '想了解哪项经营数据？'),
              h('p', null, '选择上方问题，或输入时间范围、指标和客户条件。')),
            ...turns.map(turn => turn.role === 'user'
              ? h('div', { className:'bb-brain-user', key:turn.id }, turn.content)
              : brainAnswer(turn, onNavigate, renderDirective)),
            pending && h('div', { className:'bb-brain-user' }, pending),
            busy === '发送中' && progress && meta?.turnProgressEnabled === true
              ? brainProgressCard(progress, cancelSend)
              : busy && h('div', { className:'bb-brain-note', role:'status' }, busy + '…')),
          error && h('div', { className:'bb-brain-warning', role:'alert' }, error),
          voice?.phase && h('div', { className:'bb-brain-voice', 'data-recording':recording },
            h('span', { role:'status' }, recording ? '录音中' : voice.phase === 'starting' ? '正在打开麦克风…' : '语音识别中…'),
            recording && h('span', { className:'bb-num' }, '00:' + String(voice.seconds).padStart(2,'0') + ' / 60s'),
            h('button', { type:'button', className:'bb-btn bb-btn-ghost', onClick:voice.cancel }, '取消')),
          h('form', { className:'bb-brain-compose', onSubmit:event => { event.preventDefault(); send(draft); } },
            h('textarea', { ref:voice?.input, rows:2, maxLength:1000, value:draft, disabled:locked, 'aria-label':'经营问题',
              placeholder:'输入经营问题，回车发送，Shift + 回车换行',
              onChange:event => edit(event.target.value),
              onKeyDown:event => {
                if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent?.isComposing || event.keyCode === 229) return;
                event.preventDefault();
                send(draft);
              } }),
            meta.voiceInputEnabled === true && h('button', { type:'button', className:'bb-btn bb-brain-mic',
              'aria-label':micLabel, title:micLabel, 'data-recording':recording,
              disabled:locked || (!!voice.phase && !recording), onClick:recording ? voice.stop : voice.begin },
              h(Icon, { name:recording ? 'stop' : 'mic', size:19 })),
            h('button', { type:'submit', className:'bb-btn', disabled:sendLocked || !draft.trim() },
              pending ? '发送中…' : '发送'))), panel,
        removal && h(BoardConfirm, { text:removal.text, onCancel:() => setRemoval(null),
          onConfirm:() => { setRemoval(null); remove(removal.row); } }));
    }

    const BOSS_ERROR_HINTS = {
      INVALID_ARGUMENT: '提交参数不合法，请核对后重试。',
      LOGIN_REQUIRED: '登录已失效，请重新登录工作台。',
      FORBIDDEN_SCOPE: '当前权限或登录状态已变化，请刷新页面。',
      NOT_FOUND: '找不到此操作或功能未启用。',
      METHOD_NOT_ALLOWED: '请求方式不受支持。',
      BODY_TOO_LARGE: '提交内容超过大小限制。',
      UNSUPPORTED_MEDIA_TYPE: '提交格式不受支持，请使用 JSON。',
      UPSTREAM_UNAVAILABLE: '工作台服务暂不可用，请稍后重试。',
      RATE_LIMITED: '操作过于频繁，请稍后再试。',
      BOSS_BRAIN_UNAVAILABLE: '老板大脑暂时不可用，请稍后再试。',
      BOSS_BRAIN_BUSY: '上一条提问还在处理中，请稍后再试。',
      DIRECTIVE_NOT_FOUND: '找不到这条交办，请刷新列表。',
      DIRECTIVE_VERSION_CONFLICT: '交办已更新，请刷新后再操作。',
      DIRECTIVE_INVALID_STATE: '当前交办状态不允许此操作。',
      DIRECTIVE_DND_BLOCKS_FOLLOWUP: '客户已设勿扰，只能交办内部核查。',
      DIRECTIVE_DND_ACK_REQUIRED: '请确认仅作内部核查，不对客联系。',
      DIRECTIVE_CHANNEL_BLOCKED: '此交办违反联系限制，请核对渠道和内容。',
      DIRECTIVE_RECEIPT_REQUIRED: '请填写 5 至 500 字的办理回执。',
      DIRECTIVE_ASSIGNEE_INVALID: '执行人的销售资格已变化，请重新选择。',
      DIRECTIVE_CONTEXT_INVALID: '客户归属、跟进范围或购买事项已变化，请重新核对。',
      DIRECTIVE_DRAFT_BACKLOG_LIMIT: '待确认交办草稿已达上限，请先确认下发或取消旧草稿。',
      IDEMPOTENCY_CONFLICT: '该请求标识已用于其他内容，请刷新后重试。',
      BOSS_BRAIN_RATE_LIMITED: '今日 AI 调用次数已达上限。',
      BOSS_BRAIN_PAUSED: '老板大脑的模型调用已暂停。',
      VOICE_INVALID_AUDIO: '录音无效，请重新录制。',
      VOICE_TOO_LARGE: '录音过长，请缩短至 60 秒以内重试。',
      VOICE_EMPTY: '未听清语音，请重新录制。',
      VOICE_UNAVAILABLE: '语音输入暂不可用，请稍后再试。',
      VOICE_ASR_UNAVAILABLE: '语音识别服务暂不可用，请稍后再试。',
    };

    async function fetchBoardJson(url, signal, options = {}) {
      const timeout = AbortSignal.timeout(options.method === 'POST' ? 42000 : 20000);
      const response = await fetch(url, { ...options, signal:signal ? AbortSignal.any([signal,timeout]) : timeout,
        cache:'no-store', headers: { accept: 'application/json', ...options.headers } });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || ((url.startsWith(brainPath + '/') || url.startsWith(directiveRoot)) && response.status !== 200)) {
        const error = new Error((Object.hasOwn(BOSS_ERROR_HINTS, data?.code) && BOSS_ERROR_HINTS[data.code]) || data?.error || '老板看板暂时无法读取');
        error.status = response.status;
        error.code = data?.code || null;
        error.payload = data;
        throw error;
      }
      return data;
    }

    function withoutSalesCohort(board) {
      return { ...board, departments: board.departments.map(dept => {
        if (dept.department !== 'sales') return dept;
        const { cohort, ...rest } = dept;
        return rest;
      }) };
    }

    // Beijing 22:00 is 14:00 UTC. A sleeping tab may receive yesterday's response after the cutoff.
    function cohortCutoff(board) {
      if (board.range !== 'today' || !board.departments.some(d => d.department === 'sales' && d.cohort !== undefined))
        return null;
      const at = Date.parse(board.asOf);
      if (!Number.isFinite(at)) return null;
      const end = new Date(at).setUTCHours(14, 0, 0, 0);
      return at < end ? end : end + 86400000;
    }

    const salesSections = [
      ['overview', '经营总览与同批核对'],
      ['team', '团队执行与企微号'],
      ['focus', 'S/A 重点客与待决雷达'],
    ];
    const mobileDirectory = () => !!window.matchMedia?.('(max-width:760px)').matches;

    function BossBoardApp({ onNavigate, onSessionExpired }) {
      const [range, setRange] = useState('today');
      const [selectedTab, setSelectedTab] = useState('');
      const [salesSection, setSalesSection] = useState('all');
      const [navCollapsed, setNavCollapsed] = useState(mobileDirectory);
      const [openGroups, setOpenGroups] = useState({});
      const mainColumn = useRef(null);
      useEffect(() => {
        if (mainColumn.current) mainColumn.current.scrollTop = 0;
      }, [selectedTab, salesSection]);
      useEffect(() => {
        const media = window.matchMedia?.('(max-width:760px)');
        const closeDrawer = () => { if (media.matches) setNavCollapsed(true); };
        media?.addEventListener?.('change', closeDrawer);
        return () => media?.removeEventListener?.('change', closeDrawer);
      }, []);
      const brain = useBossBrain(selectedTab, setSelectedTab, onSessionExpired);
      const [board, setBoard] = useState(null);
      const [healthList, setHealthList] = useState([]);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [accessDenied, setAccessDenied] = useState(null);
      const [tick, setTick] = useState(0);
      const [healthOpen, setHealthOpen] = useState(false);
      const [receivedAt,setReceivedAt] = useState('');
      const [healthError,setHealthError] = useState('');
      const boardRequest = useRef(null);
      const healthRequest = useRef(null);
      const [viewTick, setViewTick] = useState(0);
      const [fallbackDepts, setFallbackDepts] = useState(() => new Set());
      const [theme, setTheme] = useState(() => {
        try {
          const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('dsh_boss_theme_v2') : '';
          return ['light', 'dark'].includes(saved) ? saved : 'light';
        } catch {
          return 'light';
        }
      });

      const cycleTheme = () => {
        setTheme(cur => {
          const next = cur === 'light' ? 'dark' : 'light';
          try { if (typeof localStorage !== 'undefined') localStorage.setItem('dsh_boss_theme_v2', next); } catch {}
          return next;
        });
      };
      const themeAttr = theme;

      useEffect(() => viewRegistry.subscribe(() => setViewTick(v => v + 1)), []);

      function clearSnapshot() {
        brain.suspend();
        boardRequest.current?.abort();
        healthRequest.current?.abort();
        bbMobileToken = null;
        setBoard(null);
        setHealthList([]);
        setHealthOpen(false);
        setReceivedAt('');
        setHealthError('');
      }

      function refreshBoard() {
        clearSnapshot();
        setLoading(true);
        setTick(v => v + 1);
      }

      useEffect(() => {
        // The office cookie may change in another tab or while this page is in the back/forward cache.
        const visibility = () => { if (document.hidden) clearSnapshot(); else refreshBoard(); };
        const restore = event => { if (event.persisted) refreshBoard(); };
        const logout = () => { brain.reset(); clearSnapshot(); };
        let channel;
        try {
          channel = new BroadcastChannel('dsh-office-session-v1');
          channel.onmessage = ({ data }) => {
            if (data?.type !== 'OFFICE_LOGOUT' || !Number.isFinite(data.at)) return;
            logout();
            if (!document.hidden) refreshBoard();
          };
        } catch { /* Visibility changes still force a fresh grant. */ }
        window.addEventListener('pagehide', logout);
        document.addEventListener('visibilitychange', visibility);
        window.addEventListener('pageshow', restore);
        return () => {
          channel?.close();
          window.removeEventListener('pagehide', logout);
          document.removeEventListener('visibilitychange', visibility);
          window.removeEventListener('pageshow', restore);
        };
      }, []);

      useEffect(() => {
        clearSnapshot();
        const controller = new AbortController();
        boardRequest.current = controller;
        let cutoffTimer;
        setLoading(true);
        setError('');
        const handleAuthFailure = failure => {
          clearSnapshot();
          setLoading(false);
          if (failure.status === 401 || failure.status === 403) {
            brain.reset();
            setAccessDenied({
              status: failure.status,
              code: failure.payload?.code || (failure.status === 401 ? 'LOGIN_REQUIRED' : 'BOSS_BOARD_FORBIDDEN'),
              error: failure.status === 401 ? failure.payload?.error || '请先使用公司飞书账号登录' : '仅已授权的管理员可查看老板看板',
              hint: (failure.status === 401
                ? '登录后系统将按你的工作台角色自动匹配可查看的看板内容。'
                : '当前账号没有老板看板权限。'),
              fallbackHref: failure.payload?.fallbackHref || null,
              fallbackHash: failure.payload?.fallbackHash || null,
              fallbackLabel: failure.payload?.fallbackLabel || '前往销售工作台',
              loginHref: /^\/(?![\/\\])/.test(failure.payload?.loginHref) ? failure.payload.loginHref : '/office-login?next=%2Fboss-board',
            });
            if (failure.status === 401 && onSessionExpired) onSessionExpired();
            return true;
          }
          return false;
        };
        fetchBoardJson('/api/boss-board/v1/board?range=' + range, controller.signal).then(boardData => {
          if (controller.signal.aborted) return;
          if (!Array.isArray(boardData?.departments) || !boardData.period || boardData.range !== range)
            throw new Error('看板数据不完整，请重试。');
          const summary = boardData.boardSummaryOnly === true;
          if (summary) {
            brain.reset();
            boardData = withoutSalesCohort(boardData);
          }
          setAccessDenied(null);
          const expire = () => {
            if (controller.signal.aborted) return;
            setBoard({ ...withoutSalesCohort(boardData), cohortExpired: true });
          };
          const cutoff = cohortCutoff(boardData);
          if (cutoff !== null && cutoff <= Date.now()) expire();
          else {
            setBoard(boardData);
            if (cutoff !== null) cutoffTimer = setTimeout(expire, cutoff - Date.now());
          }
          setReceivedAt(new Date().toLocaleTimeString('zh-CN',{hour12:false}));
          setSelectedTab(current => {
            const visible = (boardData.departments || []).filter(d => d.status !== 'forbidden');
            if (current === 'brain' && !summary) return current;
            if (current && (current === 'overview' || visible.some(d => d.department === current))) return current;
            const active = visible.filter(d => d.status !== 'unconfigured');
            if (active.some(d => d.department === 'sales')) return 'sales';
            if (active.length === 1) return active[0].department;
            if (active.length > 1) return 'overview';
            return visible[0]?.department || 'overview';
          });
          setLoading(false);
          if (!summary) {
            fetchBoardJson('/api/boss-board/v1/departments', controller.signal).then(healthData => {
              if (controller.signal.aborted) return;
              setHealthList(Array.isArray(healthData?.departments) ? healthData.departments : []);
              setHealthError(Array.isArray(healthData?.departments) ? '' : '部门连接状态未更新，请刷新核对。');
            }).catch(error => {
              if (controller.signal.aborted) return;
              if (handleAuthFailure(error)) return;
              setHealthList([]);
              setHealthError('部门连接状态未更新，请刷新核对。');
            });
            brain.probe();
          }
        }).catch(failure => {
          if (controller.signal.aborted) return;
          if (handleAuthFailure(failure)) return;
          setAccessDenied(null);
          setError(/[一-鿿]/.test(failure.message) ? failure.message : '看板连接中断，请重试。');
        });
        return () => {
          controller.abort();
          healthRequest.current?.abort();
          clearTimeout(cutoffTimer);
        };
      }, [range, tick]);

      const canReadHealth = board && !board.boardSummaryOnly && !loading;
      const snapshotRequest = boardRequest.current;
      const refreshHealthOnly = () => {
        if (!canReadHealth || snapshotRequest?.signal.aborted) return;
        healthRequest.current?.abort();
        const controller = new AbortController();
        healthRequest.current = controller;
        fetchBoardJson('/api/boss-board/v1/departments', controller.signal).then(res => {
          if (controller.signal.aborted) return;
          if (!Array.isArray(res?.departments)) throw new Error('状态读取失败');
          setHealthError('');
          setHealthList(res.departments);
        }).catch(error => {
          if (controller.signal.aborted) return;
          clearSnapshot();
          if ([401,403].includes(error.status)) {
            brain.reset();
            setTick(v => v + 1);
          }
          else setError('部门状态未更新，请刷新核对。');
        });
      };

      const visibleDepts = useMemo(() => {
        const fromBoard = (board?.departments || []).filter(d => d.status !== 'forbidden');
        const map = new Map(fromBoard.map(d => [d.department, d]));
        if (board?.boardSummaryOnly) return fromBoard;
        for (const custom of viewRegistry.listDepartmentViews()) {
          if (custom.requiresSnapshot && !map.has(custom.id)) continue;
          if (!map.has(custom.id)) {
            map.set(custom.id, { department: custom.id, label: custom.label || custom.id, status: 'ok', metrics: [], members: [], alerts: [] });
          }
        }
        return [...map.values()];
      }, [board, viewTick]);

      const configuredCount = visibleDepts.filter(d => !['unconfigured', 'disabled'].includes(d.status)).length;
      const totalCount = Math.max(visibleDepts.length, healthList.filter(d => d.status !== 'forbidden').length);
      const timezone = board?.timezone || 'Asia/Shanghai';
      const showBrain = board && !board.boardSummaryOnly && brain.meta?.enabled === true;
      const inBrain = selectedTab === 'brain';
      const activeDept = visibleDepts.find(d => d.department === selectedTab);
      const customDescriptor = !board?.boardSummaryOnly && selectedTab && selectedTab !== 'overview' && !fallbackDepts.has(selectedTab)
        ? viewRegistry.getDepartmentView(selectedTab)
        : null;
      const salesWorkbenchLink = visibleDepts.find(d => d.department === 'sales')?.workbenchLink || null;

      function handleNavigate(drilldown) {
        if (!drilldown) return;
        if (onNavigate) return onNavigate(drilldown);
        if (!standaloneMode && drilldown.harnessHash?.startsWith('#')) {
          window.location.hash = drilldown.harnessHash;
        } else if (/^\/(?![\/\\])/.test(drilldown.webHref)) {
          window.location.assign(drilldown.webHref);
        }
      }

      const tabDotTone = status => status === 'ok' ? 'green' : status === 'delayed' ? 'orange' : '';

      function selectView(id, section = 'all') {
        setSelectedTab(id);
        setSalesSection(section);
        if (mobileDirectory()) setNavCollapsed(true);
      }

      function departmentGroup(dept) {
        const { department:id, label, status } = dept;
        const preview = ['unconfigured', 'disabled'].includes(status);
        const isOpen = openGroups[id] ?? !preview;
        const selected = selectedTab === id;
        const children = preview ? [['all', '待接入 · 查看接入说明']]
          : id === 'sales' && !board?.boardSummaryOnly ? salesSections : [['all', label + '看板']];
        return h('div', { key:id, className:'bb-dept-group', 'data-open':isOpen ? 'true' : 'false' },
          h('div', { className:'bb-dept-parent' },
            h('button', { type:'button', role:'tab', className:'bb-dept-tab', 'aria-selected':selected,
              title:label, 'aria-label':label, 'data-unconfigured':status === 'unconfigured' ? 'true' : undefined,
              onClick:() => selectView(id) },
              h(Icon, { name:id, size:17 }), h('span', null, label),
              h('span', { className:'bb-dot', 'data-tone':tabDotTone(status) })),
            h('button', { type:'button', className:'bb-dept-chev', 'aria-expanded':isOpen,
              'aria-label':(isOpen ? '收起' : '展开') + label + '子菜单',
              onClick:() => setOpenGroups(old => ({ ...old, [id]:!isOpen })) },
              h(Icon, { name:'chevronRight', size:15 }))),
          isOpen && h('div', { className:'bb-dept-children' },
            ...children.map(([key, title]) => h('button', { key, type:'button', className:'bb-dept-sub',
              'data-preview':preview || undefined, 'aria-current':selected && salesSection === key ? 'page' : undefined,
              onClick:() => selectView(id, key) }, title))));
      }

      if (accessDenied) {
        const isLogin = accessDenied.status === 401;
        return h('div', { className: 'bb-root', 'data-theme': themeAttr },
          h('style', null, boardStyles),
          h('div', { className: 'bb-shell' },
            h('section', { className: 'bb-access-gate', role: 'alert' },
              h('div', { className: 'bb-access-icon', 'data-tone': isLogin ? 'blue' : 'orange' },
                h(Icon, { name: isLogin ? 'shield' : 'lock', size: 22 })),
              h('h2', null, accessDenied.error),
              h('p', { className: 'bb-access-desc' }, accessDenied.hint),
              !isLogin && h('ul', { className: 'bb-access-tips' },
                h('li', null, '销售同事可在销售工作台直接跟进与查看自己名下的客户'),
                h('li', null, '如需查看，请联系公司管理员核对授权后重新检测。')),
              h('div', { className: 'bb-access-actions' },
                isLogin
                  ? h('a', { className: 'bb-btn bb-btn-primary', href: accessDenied.loginHref }, '去飞书登录')
                  : (accessDenied.fallbackHref || accessDenied.fallbackHash) && h('button', {
                    type: 'button',
                    className: 'bb-btn bb-btn-primary',
                    onClick: () => handleNavigate({ harnessHash: accessDenied.fallbackHash, webHref: accessDenied.fallbackHref }),
                  }, accessDenied.fallbackLabel, h(Icon, { name: 'arrowUpRight', size: 13 })),
                h('button', {
                  type: 'button',
                  className: 'bb-btn',
                  disabled: loading,
                  onClick: () => setTick(v => v + 1),
                }, h(Icon, { name: 'refresh', size: 13, className: loading ? 'bb-spin' : '' }), loading ? '检测中…' : '重新检测权限')))));
      }

      const periodLabel = board?.period
        ? (board.period.from === board.period.to ? board.period.from.slice(5) : board.period.from.slice(5) + ' ~ ' + board.period.to.slice(5))
          + (board.asOf ? ' · ' + formatClock(board.asOf, timezone) : '')
        : '';

      const sectionTitle = selectedTab === 'sales' && !board?.boardSummaryOnly &&
        salesSections.find(([key]) => key === salesSection)?.[1];
      const title = inBrain && showBrain ? 'AI 公司大脑' : activeDept?.label || '全公司总览';
      const collapseLabel = navCollapsed ? '展开左侧目录' : '收起左侧目录';
      return h('div', { className: 'bb-root', 'data-theme': themeAttr },
        h('style', null, boardStyles),
        h('div', { className: 'bb-shell', 'data-brain':showBrain ? (inBrain ? 'open' : 'ready') : undefined },
          h('aside', { className:'bb-nav-rail', 'data-collapsed':navCollapsed ? 'true' : 'false' },
            h('header', { className:'bb-nav-head' },
              h('span', { className: 'bb-brand-title' },
                h('svg', { className: 'bb-brand-mark', viewBox: '0 0 64 44', 'aria-hidden': true, focusable: false },
                  h('path', { className: 'bb-brand-bars-path', d: 'M20.71 41.37C14.15 41.16 8.9 40.69 4.57 39.93C3.68 39.77 2.83 39.64 2.68 39.64C1.29 39.62 5.48 38.85 9.38 38.4C15.7 37.68 17.42 37.62 31.94 37.62C46.8 37.62 48.85 37.69 55.51 38.49C58.64 38.86 62.23 39.46 61.9 39.56C61.47 39.68 56.79 40.39 55.08 40.59C48.78 41.34 31.88 41.72 20.71 41.37ZM21.09 28.12C17.7 27.96 13.19 27.58 13.05 27.43C13 27.38 13.1 27.35 13.27 27.35C13.45 27.35 15.12 27.2 17 27.02C22.07 26.55 42.09 26.56 47.3 27.04C49.31 27.22 50.99 27.41 51.03 27.46C51.07 27.5 50.99 27.54 50.84 27.54C50.69 27.54 49.23 27.67 47.59 27.83C44.1 28.17 26.48 28.36 21.09 28.12ZM24.26 18.5C22.36 18.4 20.67 18.26 20.52 18.19C19.95 17.92 23.24 17.79 31.56 17.77C39.85 17.75 43.75 17.86 43.75 18.13C43.75 18.52 29.8 18.78 24.26 18.5Z' }),
                  h('circle', { className: 'bb-brand-dot', cx: 32, cy: 5.73, r: 3.8 })),
                h('span', { className: 'bb-brand-copy' },
                  h('span', { className: 'bb-brand-name' }, '鑫世界 ', h('span', { className: 'bb-brand-ai' }, 'AI')),
                  h('small', { className: 'bb-brand-sub' }, 'XIN WORLD'))),
              h('button', { type:'button', className:'bb-nav-toggle', title:collapseLabel,
                'aria-label':collapseLabel, 'aria-expanded':!navCollapsed, onClick:() => setNavCollapsed(v => !v) },
                h(Icon, { name:navCollapsed ? 'panelRight' : 'panelLeft', size:18 }))),
            h('nav', { className:'bb-dept-nav', role:'tablist', 'aria-label':'切换部门看板' },
              h('div', { className:'bb-nav-label' }, '经营中枢'),
              showBrain && h('button', { type:'button', role:'tab', className:'bb-dept-tab bb-brain-tab',
                'aria-label':'AI 公司大脑', title:'AI 公司大脑', 'aria-selected':inBrain, onClick:() => selectView('brain') },
                h(Icon, { name:'zap', size:17 }), h('span', null, 'AI 公司大脑')),
              h('button', { type:'button', role:'tab', className:'bb-dept-tab', title:'全公司总览',
                'aria-label':'全公司总览', 'aria-selected':selectedTab === 'overview', onClick:() => selectView('overview') },
                h(Icon, { name:'overview', size:17 }), h('span', null, '全公司总览')),
              visibleDepts.length > 0 && h('div', { className:'bb-nav-label' }, '业务部门'),
              ...visibleDepts.map(departmentGroup))),
          h('div', { className:'bb-main-col', ref:mainColumn },
          h('header', { className: 'bb-topbar' },
            h('div', { className:'bb-top-left' },
              h('strong', null, board ? title : '老板看板'),
              sectionTitle && h(Icon, { name:'chevronRight', size:14 }),
              sectionTitle && h('span', null, sectionTitle)),

            h('div', { className: 'bb-controls' },
              !inBrain && receivedAt && h('span',{className:'bb-meta-line bb-num',role:'status'},loading ? '更新中…' : '读取于 ' + receivedAt),
              !inBrain && periodLabel && h('span', { className: 'bb-meta-line bb-num', title: (board?.period?.from || '') + ' 至 ' + (board?.period?.to || '') + ' (' + timezone + ')' }, periodLabel),
              !inBrain && h('div', { className: 'bb-seg', role: 'group', 'aria-label': '统计周期' },
                ...[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([val, label]) =>
                  h('button', {
                    key: val,
                    type: 'button',
                    'aria-pressed': range === val,
                    disabled:loading,
                    onClick: () => { if (range !== val) { clearSnapshot(); setLoading(true); setRange(val); } },
                  }, label))),
              canReadHealth && h('button', {
                type: 'button',
                className: 'bb-btn bb-num',
                onClick: () => { setHealthOpen(true); refreshHealthOnly(); },
                title: '查看各部门数据接入状态',
              }, h(Icon, { name: 'plug', size: 13 }), totalCount ? '接入 ' + configuredCount + '/' + totalCount : '接入状态'),
              h('button', {
                type: 'button',
                className: 'bb-btn bb-btn-icon',
                onClick: cycleTheme,
                'aria-label': theme === 'light' ? '切换到深色模式' : '切换到浅色模式',
                title: theme === 'light' ? '切换到深色模式' : '切换到浅色模式',
              }, h(Icon, { name: theme === 'light' ? 'moon' : 'sun', size: 14 })),
              h('button', {
                type: 'button',
                className: 'bb-btn bb-btn-icon',
                disabled: loading,
                onClick: refreshBoard,
                'aria-label': '刷新看板数据',
                title: '刷新数据',
              }, h(Icon, { name: 'refresh', size: 13, className: loading ? 'bb-spin' : '' })),
              salesWorkbenchLink && h('button', {
                type: 'button',
                className: 'bb-btn bb-btn-primary',
                onClick: () => handleNavigate(salesWorkbenchLink),
              }, '工作台', h(Icon, { name: 'arrowUpRight', size: 13 })))),

          h('div', { className: 'bb-progress', 'data-loading': loading ? 'true' : 'false' }),

          healthError && board && !loading && h('div',{className:'bb-container-pad bb-meta-line',role:'status'},healthError),
          !inBrain && board?.cohortExpired && h('p', { className: 'bb-cohort', role: 'status' }, '北京时间已过 22 点，请刷新看板查看新批次。'),
          error && h('div', { className: 'bb-container-pad' },
            h('section', { className: 'bb-card', role: 'alert' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h('span', { className: 'bb-dot', 'data-tone': 'orange' }),
                  h('h3', null, error)),
                h('button', { type: 'button', className: 'bb-btn', onClick: () => setTick(v => v + 1) }, '重试')))),

          !board && loading && !error && h('div', { className: 'bb-container-pad' },
            h('div', { className: 'bb-meta-line', role: 'status' }, '正在汇总各部门数据…')),

          board && h('main', { className: 'bb-body', 'data-refreshing': loading ? 'true' : 'false' },
            inBrain ? (showBrain ? h(BrainView, { brain, board, onNavigate:handleNavigate,
              key:brain.meta.contextId + ':' + brain.meta.directivesEnabled })
              : h('div', { className:'bb-container-pad bb-meta-line', role:'status' }, '正在核验访问权限…'))
            : selectedTab === 'overview'
              ? h(CompanyOverviewView, {
                board,
                healthList,
                timezone,
                onSelectDepartment: selectView,
                onNavigate: handleNavigate,
              })
              : customDescriptor && !['unconfigured', 'disabled'].includes(activeDept?.status)
                ? h(DepartmentErrorBoundary, {
                  resetKey: selectedTab + ':' + range + ':' + tick,
                  label: activeDept?.label || selectedTab,
                  onFallback: () => setFallbackDepts(prev => new Set([...prev, selectedTab])),
                }, h(customDescriptor.render, {
                  range,
                  period: board.period,
                  timezone,
                  data: activeDept,
                  board,
                  loading,
                  refresh: refreshBoard,
                  onNavigate: handleNavigate,
                }))
                : selectedTab === 'sales' && activeDept && !['unconfigured', 'disabled', 'forbidden'].includes(activeDept.status)
                  ? h(SalesExecutiveView, {
                    dept: activeDept,
                    section: board.boardSummaryOnly ? 'all' : salesSection,
                    onSectionChange: setSalesSection,
                    range,
                    asOf: board?.asOf,
                    period: board.period,
                    timezone,
                    onNavigate: handleNavigate,
                  })
                  : h(DepartmentFallbackView, {
                    dept: activeDept,
                    healthItem: healthList.find(item => item.id === selectedTab),
                    timezone,
                    onNavigate: handleNavigate,
                  })))),

        canReadHealth && healthOpen && h(DepartmentHealthModal, {
          departments: healthList.length ? healthList : visibleDepts.map(d => ({
            id: d.department, label: d.label, status: d.status, watermark: d.watermark,
          })),
          timezone,
          onClose: () => setHealthOpen(false),
          onRefresh: refreshHealthOnly,
        }));
    }

    if (standaloneMode) return { BossBoardApp, viewRegistry };

    return {
      inject: ['slots'],
      apply(ctx) {
        let layout;
        let ready = false;
        const activate = () => {
          if (!ready || !layout) return;
          const params = new URLSearchParams(window.location.search);
          if (params.has('sales-entry') || (params.has('panel') && params.get('panel') !== panelId)) return;
          const hVal = window.location.hash || '';
          if (hVal === '#boss-board' || hVal === '#sales-boss-board' || hVal.startsWith('#boss-board?')) {
            layout.selectPanel(panelId);
          }
        };

        ctx.slots.inject('main', () => {
          const dispose = ctx.slots.register({ name: 'main', key: panelId }, () => h(BossBoardApp, {}));
          ready = true;
          queueMicrotask(activate);
          return () => { ready = false; dispose(); };
        });

        ctx.slots.inject('sidebar.panellist', () => {
          const remove = ctx.slots.register({
            name: 'sidebar.panellist',
            id: panelId,
            order: 2,
            label: () => '老板看板',
          }, SidebarIcon);
          return () => { remove(); };
        });

        ctx.inject(['layout'], scope => {
          layout = scope.layout;
          queueMicrotask(activate);
          window.addEventListener('hashchange', activate);
          return () => window.removeEventListener('hashchange', activate);
        });
      },
    };
  },
};

const registerStandalone = window[Symbol.for('dsh-boss-board.standalone-view')];
if (typeof registerStandalone === 'function') registerStandalone(bundle.factory);
else window.__ModuleLoader__.load(bundle);
})();
