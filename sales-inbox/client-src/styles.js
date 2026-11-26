
    // 与 DeepSeek Harness 原生页面一致：白底、960 内容列、20px 标题、黑色主按钮、12px 圆角、无边框列表行。
    const styles = `
      .sales-native {
        --ink: var(--dsw-alias-label-primary, #0f1115);
        --muted: var(--dsw-alias-label-secondary, #61666b);
        --subtle: var(--dsw-alias-label-tertiary, #81858c);
        --paper: var(--dsw-alias-bg-base, #ffffff);
        --soft: var(--dsw-alias-bg-secondary, light-dark(#f9fafb, color-mix(in srgb, var(--ink) 5%, var(--paper))));
        --hover: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06));
        --line: color-mix(in srgb, var(--ink) 8%, transparent);
        --line-strong: color-mix(in srgb, var(--ink) 12%, transparent);
        --accent: var(--dsw-alias-state-business-primary, #4176e6);
        --accent-soft: color-mix(in srgb, var(--accent) 10%, transparent);
        --green: var(--dsw-alias-state-success-primary, light-dark(#24783a, #83d49a)); --green-soft: rgba(43,138,62,.1);
        --orange: var(--dsw-alias-state-warn-primary, light-dark(#b35c00, #f0ad63)); --orange-soft: rgba(217,115,13,.12);
        --red: var(--dsw-alias-state-danger-primary, light-dark(#c62f35, #ff9092)); --red-soft: rgba(229,72,77,.1);
        --primary-bg: var(--ink); --primary-ink: var(--paper);
        --desk: var(--paper); --card-shadow: none;
        /* Apple HIG 语义色（亮 / 暗随宿主 color-scheme 自适应） */
        --c-brand: light-dark(#2f66e0, #7ca6ff); --c-brand-soft: light-dark(rgba(65,118,230,.10), rgba(124,166,255,.16));
        --c-green: light-dark(#1b7f3c, #5bd48a); --c-green-soft: light-dark(rgba(48,164,108,.12), rgba(91,212,138,.15));
        --c-orange: light-dark(#b35900, #f6ad55); --c-orange-soft: light-dark(rgba(245,148,11,.13), rgba(246,173,85,.16));
        --c-red: light-dark(#c92a2a, #ff8787); --c-red-soft: light-dark(rgba(229,72,77,.11), rgba(255,135,135,.15));
        --c-indigo: light-dark(#5b4bc4, #a5b4fc); --c-indigo-soft: light-dark(rgba(99,102,241,.11), rgba(165,180,252,.16));
        --c-s: light-dark(#9a5b00, #fbbf24); --c-s-soft: light-dark(rgba(245,158,11,.15), rgba(251,191,36,.16)); --c-s-line: light-dark(rgba(217,119,6,.25), rgba(251,191,36,.32));
        --c-a: light-dark(#c42b3a, #ff7b86); --c-a-soft: light-dark(rgba(239,68,68,.12), rgba(255,123,134,.16)); --c-a-line: light-dark(rgba(239,68,68,.24), rgba(255,123,134,.32));
        --c-b: light-dark(#2563eb, #60a5fa); --c-b-soft: light-dark(rgba(59,130,246,.12), rgba(96,165,250,.16)); --c-b-line: light-dark(rgba(59,130,246,.24), rgba(96,165,250,.32));
        --c-c: light-dark(#5c6672, #94a3b8); --c-c-soft: light-dark(rgba(100,116,139,.12), rgba(148,163,184,.15)); --c-c-line: light-dark(rgba(100,116,139,.22), rgba(148,163,184,.3));
        --c-placeholder: light-dark(rgba(15,17,21,.38), rgba(255,255,255,.36));
        background: var(--paper); color: var(--ink); min-width: 0; min-height: 100%;
        container-type: inline-size; font-size: 14px; line-height: 1.5;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Helvetica, Arial, sans-serif;
      }
      .sales-native *, .sales-native *::before { box-sizing: border-box; }
      .sales-native button, .sales-native input, .sales-native select, .sales-native textarea { font: inherit; color: inherit; }
      .sales-native :is(button,input,select,textarea,a):focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
      .sales-native :is(h1,h2,h3,p,dl) { margin: 0; }
      .sales-native h1 { font-size: 20px; font-weight: 500; line-height: 28px; }
      .sales-native h2 { font-size: 16px; font-weight: 500; line-height: 24px; }
      .sales-native h3 { font-size: 14px; font-weight: 500; line-height: 22px; }
      .sales-native a { color: inherit; }

      /* ── 页面骨架 ─────────────────────────────────────────── */
      .sales-native .sales-page { max-width: 1008px; margin: 0 auto; padding: 28px 24px 40px; display: grid; gap: 18px; min-width: 0; position: relative; }
      .sales-native .sales-page-head { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-start; justify-content: space-between; }
      .sales-native .sales-page-title { display: grid; gap: 4px; }
      .sales-native .sales-subtitle { font-size: 13px; color: var(--muted); }
      .sales-native .sales-tabs { display: flex; flex-wrap: wrap; gap: 4px; }
      .sales-native .sales-tab { height: 28px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; color: var(--muted); font-size: 13px; display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
      .sales-native .sales-tab:hover { color: var(--ink); }
      .sales-native .sales-tab[aria-current="page"] { background: var(--hover); color: var(--ink); }
      .sales-native .sales-tab small { font-size: 11px; color: var(--red); }
      .sales-native .sales-toolbar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; }
      .sales-native .sales-chips { display: flex; flex-wrap: wrap; gap: 6px; }
      .sales-native .sales-chip { height: 28px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--line-strong); background: var(--paper); font-size: 13px; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; }
      .sales-native .sales-chip small { color: var(--subtle); font-size: 12px; }
      .sales-native .sales-chip[aria-pressed="true"] { background: var(--primary-bg); border-color: var(--primary-bg); color: var(--primary-ink); }
      .sales-native .sales-chip[aria-pressed="true"] small { color: inherit; opacity: .7; }
      .sales-native .sales-section-title { display: flex; align-items: baseline; gap: 8px; padding-top: 6px; }
      .sales-native .sales-section-title span { font-size: 12px; color: var(--subtle); }
      .sales-native .sales-pill { display: inline-flex; align-items: center; gap: 5px; height: 20px; padding: 0 8px; border-radius: 999px; font-size: 12px; font-weight: 500; white-space: nowrap; color: var(--muted); background: var(--hover); }
      .sales-native .sales-pill[data-tone="orange"] { color: var(--orange); background: var(--orange-soft); }
      .sales-native .sales-pill[data-tone="green"] { color: var(--green); background: var(--green-soft); }
      .sales-native .sales-pill[data-tone="red"] { color: var(--red); background: var(--red-soft); }
      .sales-native .sales-pill[data-tone="blue"] { color: var(--accent); background: var(--accent-soft); }
      .sales-native .sales-pill[data-tone="dark"] { color: var(--primary-ink); background: var(--primary-bg); }
      .sales-native .sales-dot-state { width: 6px; height: 6px; border-radius: 50%; background: var(--subtle); display: inline-block; }
      .sales-native .sales-dot-state[data-tone="green"] { background: #2b8a3e; }
      .sales-native .sales-dot-state[data-tone="orange"] { background: #d9730d; }
      .sales-native .sales-dot-state[data-tone="red"] { background: #e5484d; }
      .sales-native .sales-dot-state[data-tone="blue"] { background: var(--accent); }
      .sales-native .sales-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
      .sales-native .sales-stats[data-columns="4"] { grid-template-columns: repeat(4, minmax(0, 1fr)); }
      .sales-native .sales-stats[data-columns="5"] { grid-template-columns: repeat(5, minmax(0, 1fr)); }
      .sales-native .sales-stat { background: var(--soft); border-radius: 16px; padding: 14px 16px; display: grid; gap: 4px; min-width: 0; }
      .sales-native .sales-stat > span { font-size: 12px; color: var(--subtle); }
      .sales-native .sales-stat strong { font-size: 22px; font-weight: 500; line-height: 30px; font-variant-numeric: tabular-nums; }
      .sales-native .sales-stat small { font-size: 12px; color: var(--muted); }
      .sales-native .sales-card { border: 1px solid var(--line); border-radius: 16px; padding: 14px 16px; display: grid; gap: 8px; min-width: 0; background: var(--paper); }
      .sales-native .sales-soft-card { background: var(--soft); border-radius: 16px; padding: 14px 16px; display: grid; gap: 8px; min-width: 0; }
      .sales-native .sales-banner { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 14px; border-radius: 14px; background: var(--soft); font-size: 13px; color: var(--muted); }
      .sales-native .sales-banner[data-tone="orange"] { background: var(--orange-soft); color: var(--orange); }
      .sales-native .sales-banner strong { color: var(--ink); font-weight: 500; }
      .sales-native .sales-setting-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--line); }
      .sales-native .sales-setting-row > :first-child { display: grid; gap: 2px; min-width: 0; }
      .sales-native .sales-setting-row small { font-size: 12px; color: var(--subtle); }

      /* ── 列表行（原生插件页的行） ──────────────────────────── */
      .sales-native .sales-items { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
      .sales-native .sales-item { width: 100%; display: flex; gap: 14px; align-items: center; padding: 8px; border: 0; border-radius: 20px; background: transparent; text-align: start; cursor: pointer; color: inherit; }
      .sales-native .sales-item:hover { background: var(--hover); }
      .sales-native .sales-item[data-hot="true"] { background: color-mix(in srgb, #d9730d 5%, transparent); }
      .sales-native .sales-item.sales-first-row { cursor: default; background: transparent; }
      .sales-native .sales-list-line { display: flex; align-items: center; gap: 6px; padding: 10px 8px; border-bottom: 1px solid var(--line); font-size: 13px; }
      .sales-native .sales-list-line > :last-child { margin-left: auto; }
      .sales-native .sales-positive { color: var(--green); }
      .sales-native .sales-warning { color: var(--orange); }
      .sales-native .sales-pill.sales-collection-pill { height: 28px; padding: 0 10px; }
      .sales-native .sales-disclosure { padding: 12px 0; border-top: 1px solid var(--line); }
      .sales-native .sales-disclosure[open] > summary { margin-bottom: 10px; }
      .sales-native .sales-tile { width: 44px; height: 44px; flex: none; border-radius: 14px; border: 1px solid var(--line-strong); display: inline-grid; place-items: center; color: var(--muted); font-weight: 500; }
      .sales-native :is(.sales-tile, .sales-customer-avatar)[data-tone] { border: 0; font-weight: 600; }
      .sales-native :is(.sales-tile, .sales-customer-avatar)[data-tone="0"] { background: light-dark(#e6eefc, rgba(124,166,255,.18)); color: light-dark(#2f5fc4, #a9c4ff); }
      .sales-native :is(.sales-tile, .sales-customer-avatar)[data-tone="1"] { background: light-dark(#dff3f0, rgba(94,234,212,.15)); color: light-dark(#16756c, #7fdccf); }
      .sales-native :is(.sales-tile, .sales-customer-avatar)[data-tone="2"] { background: light-dark(#fbf0dc, rgba(251,191,36,.16)); color: light-dark(#8a5a00, #f5c76a); }
      .sales-native :is(.sales-tile, .sales-customer-avatar)[data-tone="3"] { background: light-dark(#ecebfb, rgba(165,180,252,.18)); color: light-dark(#5246b8, #b9c2fd); }
      .sales-native :is(.sales-tile, .sales-customer-avatar)[data-tone="4"] { background: light-dark(#fbe7ec, rgba(251,146,170,.16)); color: light-dark(#b23a5a, #f9a8bf); }
      .sales-native .sales-item-main { flex: 1; min-width: 0; display: grid; gap: 3px; }
      .sales-native .sales-item-title { display: flex; align-items: center; gap: 8px; font-weight: 500; min-width: 0; }
      .sales-native .sales-item-title > span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-native .sales-item-desc { font-size: 13px; color: var(--subtle); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-native .sales-item-side { display: grid; justify-items: end; gap: 4px; flex: none; font-size: 12px; color: var(--subtle); }

      /* ── 会话工作区（三栏） ────────────────────────────────── */
      .sales-native .sales-convo { display: grid; grid-template-columns: 290px minmax(0, 1fr); height: 100dvh; min-height: 0; }
      .sales-native .sales-threads { border-right: 1px solid var(--line); display: flex; flex-direction: column; min-height: 0; }
      .sales-native .sales-threads-head { padding: 18px 16px 10px; display: grid; gap: 10px; }
      .sales-native .sales-threads-head .sales-search-field { min-width: 0; }
      .sales-native .sales-back { justify-self: start; border: 0; background: transparent; color: var(--muted); font-size: 13px; padding: 0; cursor: pointer; }
      .sales-native .sales-thread-list { list-style: none; margin: 0; padding: 0 8px 12px; overflow: auto; display: grid; gap: 2px; align-content: start; }
      .sales-native .sales-thread { width: 100%; display: flex; gap: 10px; align-items: center; padding: 8px; border: 0; border-radius: 14px; background: transparent; text-align: start; cursor: pointer; }
      .sales-native .sales-thread:hover { background: var(--hover); }
      .sales-native .sales-thread { position: relative; }
      .sales-native .sales-thread[aria-current="true"] { background: color-mix(in srgb, var(--c-brand) 7%, transparent); }
      .sales-native .sales-thread[aria-current="true"]::before { content: ''; position: absolute; left: 0; top: 10px; bottom: 10px; width: 3px; border-radius: 0 3px 3px 0; background: var(--c-brand); }
      .sales-native .sales-thread-name { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .sales-native .sales-thread-name .sales-grade { height: 16px; padding: 0 4px; font-size: 10.5px; }
      .sales-native .sales-thread .sales-tile { width: 36px; height: 36px; border-radius: 12px; font-size: 13px; }
      .sales-native .sales-thread-main { flex: 1; min-width: 0; display: grid; gap: 2px; }
      .sales-native .sales-thread-main > span { display: flex; justify-content: space-between; gap: 6px; min-width: 0; }
      .sales-native .sales-thread-main strong { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-native .sales-thread-main small { font-size: 12px; color: var(--subtle); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-native .sales-convo-main { min-width: 0; min-height: 0; display: flex; flex-direction: column; }
      .sales-native .sales-convo-main .sales-workspace-pane { flex: 1; min-height: 0; display: flex; flex-direction: column; }
      .sales-native .sales-convo-main .sales-chat-embedded { flex: 1; min-height: 0; display: flex; flex-direction: column; }

      /* ── 弹窗（同原生设置弹窗） ────────────────────────────── */
      .sales-native .sales-modal-box { width: min(calc(100% - 48px), 900px); max-height: min(calc(100dvh - 48px), 804px); overflow: hidden; padding: 0; border: 0; color: var(--ink); background: var(--paper); border-radius: 20px; box-shadow: 0 16px 48px rgba(15,17,21,.16); }
      .sales-native .sales-modal-box::backdrop { background: rgba(15,17,21,.28); }
      .sales-native .sales-modal-box[data-variant="settings"] { width: min(calc(100% - 48px), 860px); }
      .sales-native .sales-modal-box:focus { outline: none; }
      .sales-native .sales-icon-button { width: 28px; height: 28px; flex: none; display: grid; place-items: center; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--muted); cursor: pointer; }
      .sales-native .sales-icon-button:hover { background: var(--hover); }
      .sales-native .sales-split { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: 0; min-height: min(420px, calc(100dvh - 48px)); max-height: min(calc(100dvh - 48px), 804px); }
      .sales-native .sales-split-nav { padding: 18px 12px; display: grid; gap: 2px; align-content: start; border-right: 1px solid var(--line); overflow: auto; }
      .sales-native .sales-split-nav h2 { padding: 0 8px 12px; }
      .sales-native .sales-split-nav button { display: flex; align-items: center; gap: 10px; height: 34px; padding: 0 10px; border: 0; border-radius: 10px; background: transparent; text-align: start; cursor: pointer; color: var(--ink); }
      .sales-native .sales-split-nav button[aria-current="step"] { background: var(--hover); }
      .sales-native .sales-split-nav button.sales-logout { margin-top: 12px; color: var(--muted); }
      .sales-native .sales-split-nav hr { border: 0; border-top: 1px solid var(--line); margin: 8px; }
      .sales-native .sales-settings-split nav h2 { padding-bottom: 2px; }
      .sales-native .sales-settings-progress { padding: 0 8px 12px; }
      .sales-native .sales-settings-main > header { padding-bottom: 8px; }
      .sales-native .sales-setup-step .sales-setting-row input:not([type="checkbox"]), .sales-native .sales-setup-step .sales-setting-row select {
        background: var(--soft); max-width: 100%;
      }
      .sales-native .sales-settings-footer { padding-top: 14px; justify-content: flex-end; }
      .sales-native .sales-split-main { padding: 18px 24px 22px; min-width: 0; min-height: 0; overflow: auto; display: grid; gap: 4px; align-content: start; }
      .sales-native .sales-detail-main { gap: 14px; line-height: 1.32; }
      .sales-native .sales-detail-main .sales-soft-card > p { line-height: 22px; }
      .sales-native .sales-detail-value { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 13px; }
      .sales-native .sales-detail-actions { justify-content: flex-end; }
      .sales-native .sales-form .sales-detail-actions label { display: flex; align-items: center; gap: 6px; }
      .sales-native .sales-detail-split nav small { margin-inline-start: auto; color: var(--subtle); }
      /* 客户详情：SF 风格线性图标导航 + Apple 设置风资料行 */
      .sales-native .sales-glyph { flex: none; display: inline-block; vertical-align: -2px; }
      .sales-native .sales-detail-split nav button .sales-glyph { color: var(--muted); }
      .sales-native .sales-detail-split nav button[aria-current="step"] { font-weight: 500; }
      .sales-native .sales-detail-split nav button[aria-current="step"] .sales-glyph { color: var(--c-brand); }
      .sales-native .sales-customer-identity { display: flex; align-items: center; gap: 12px; min-width: 0; }
      .sales-native .sales-customer-identity .sales-customer-avatar { width: 40px; height: 40px; flex: none; font-size: 16px; }
      .sales-native .sales-soft-card.sales-ai-card { background: linear-gradient(160deg, var(--c-brand-soft), transparent 70%), var(--soft); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--c-brand) 12%, transparent); }
      .sales-native .sales-ai-card .sales-pill .sales-glyph { margin-inline-start: -2px; }
      .sales-native .sales-ai-card > p { color: var(--ink); }
      .sales-native .sales-ai-quote { padding-inline-start: 10px; border-inline-start: 2px solid color-mix(in srgb, var(--c-brand) 45%, transparent); }
      .sales-native .sales-stale-note { color: var(--c-orange); }
      .sales-native .sales-setting-list { display: grid; padding: 0 14px; border-radius: 14px; background: var(--soft); }
      .sales-native .sales-setting-list > .sales-setting-row:last-child { border-bottom: 0; }
      .sales-native .sales-setting-row > .sales-setting-label { display: flex; align-items: center; gap: 10px; }
      .sales-native .sales-setting-copy { display: grid; gap: 2px; min-width: 0; }
      .sales-native .sales-row-icon { width: 22px; height: 22px; flex: none; border-radius: 6px; display: inline-grid; place-items: center; color: var(--c-brand); background: var(--c-brand-soft); }
      .sales-native .sales-row-icon[data-tone="orange"] { color: var(--c-orange); background: var(--c-orange-soft); }
      .sales-native .sales-row-icon[data-tone="green"] { color: var(--c-green); background: var(--c-green-soft); }
      .sales-native .sales-row-icon[data-tone="indigo"] { color: var(--c-indigo); background: var(--c-indigo-soft); }
      .sales-native .sales-row-icon[data-tone="s"] { color: var(--c-s); background: var(--c-s-soft); }
      .sales-native .is-placeholder { color: var(--c-placeholder); font-weight: 400; }
      .sales-native .sales-card-title { display: flex; align-items: center; gap: 8px; }
      .sales-native .sales-recordings .sales-events li { background: var(--paper); border-inline-start: 3px solid var(--line-strong); }
      .sales-native .sales-recordings .sales-events li[data-recording-state="ready"] { border-inline-start-color: var(--c-green); }
      .sales-native .sales-recordings .sales-events li[data-recording-state="running"], .sales-native .sales-recordings .sales-events li[data-recording-state="queued"] { border-inline-start-color: var(--c-brand); }
      .sales-native .sales-recordings .sales-events li[data-recording-state="failed"] { border-inline-start-color: var(--c-red); }
      .sales-native .sales-detail-main .sales-events li { border-radius: 12px; }
      .sales-native .sales-detail-main .sales-event-head strong { font-weight: 500; }

      .sales-native .sales-onboarding { min-height: 100dvh; display: grid; place-items: center; padding: 40px 24px; }
      .sales-native .sales-onboarding-inner { width: min(100%, 560px); display: grid; gap: 22px; }
      .sales-native .sales-onboarding header { display: grid; gap: 6px; text-align: center; }
      .sales-native .sales-onboarding header h1 { font-size: 22px; }
      .sales-native .sales-onboarding-steps { gap: 10px; }
      .sales-native .sales-onboarding-steps li { display: flex; align-items: center; flex-wrap: wrap; gap: 14px; border: 1px solid var(--line); border-radius: 16px; padding: 14px 16px; }
      .sales-native .sales-onboarding-steps li[data-step-state="current"] { border-color: var(--ink); }
      .sales-native .sales-onboarding-mark { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; flex: none; font-size: 13px; font-weight: 600; background: var(--hover); color: var(--subtle); }
      .sales-native [data-step-state="done"] .sales-onboarding-mark { background: var(--primary-bg); color: var(--primary-ink); }
      .sales-native [data-step-state="current"] .sales-onboarding-mark { background: var(--paper); color: var(--ink); border: 1.5px solid var(--ink); }
      .sales-native .sales-onboarding-steps strong { font-weight: 500; }
      .sales-native .sales-onboarding-steps small { color: var(--subtle); font-size: 13px; }
      .sales-native .sales-onboarding-steps .sales-positive { font-size: 12px; }
      .sales-native .sales-onboarding-help ol { display: grid; gap: 6px; margin: 0; padding-left: 18px; color: var(--muted); font-size: 13px; }
      .sales-native .sales-onboarding-inner > .sales-actions { justify-content: center; }
      .sales-native .sales-onboarding a.sales-button { text-decoration: none; color: var(--primary-ink); }

      /* ── 通用控件 ─────────────────────────────────────────── */
      .sales-native :is(input, select, textarea) { border: 1px solid var(--line-strong); border-radius: 10px; min-width: 0; padding: 6px 10px; background: var(--paper); font-size: 13px; }
      .sales-native textarea { border-radius: 12px; line-height: 1.6; }
      .sales-native .sales-button { height: 32px; padding: 0 12px; border: 1px solid var(--line-strong); border-radius: 12px; background: var(--paper); font-size: 13px; cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
      .sales-native .sales-button:hover { background: var(--hover); }
      .sales-native .sales-button:disabled { opacity: .45; cursor: default; }
      .sales-native .sales-button.sales-small-button { height: 28px; border-radius: 10px; padding: 0 10px; font-size: 12px; }
      .sales-native .sales-primary, .sales-native .sales-button.sales-primary { background: var(--primary-bg); color: var(--primary-ink); border-color: var(--primary-bg); }
      .sales-native .sales-primary:hover { background: var(--primary-bg); opacity: .86; }
      .sales-native .sales-search-field { display: flex; align-items: center; gap: 6px; height: 32px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: 10px; min-width: 240px; color: var(--subtle); }
      .sales-native .sales-search-field input { border: 0; padding: 0; flex: 1; min-width: 0; background: transparent; outline: 0; }
      .sales-native .sales-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .sales-native .sales-actions label { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 13px; }
      .sales-native .sales-muted { color: var(--muted); font-size: 13px; line-height: 1.6; }
      .sales-native .sales-label { font-size: 12px; color: var(--subtle); }
      .sales-native .sales-empty { padding: 32px 16px; text-align: center; color: var(--subtle); }
      .sales-native .sales-feedback { font-size: 13px; color: var(--muted); }
      .sales-native .sales-feedback[data-error="true"] { color: var(--red); }
      .sales-native details > summary { cursor: pointer; }
      .sales-native .sales-form { display: grid; gap: 8px; }
      .sales-native .sales-form label { display: grid; gap: 4px; color: var(--muted); font-size: 13px; }
      .sales-native .sales-form textarea { resize: vertical; min-height: 62px; width: 100%; }
      .sales-native .sales-submit { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px; }
      .sales-native .sales-submit label, .sales-native .sales-submit select { flex: 1; }

      /* ── 旧组件换成原生样式（客户资料、日报、认领等沿用） ───── */
      .sales-native .sales-head { display: none; }
      .sales-native .sales-status { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 999px; background: var(--hover); color: var(--muted); font-size: 12px; font-weight: 500; white-space: nowrap; }
      .sales-native .sales-status[data-stage="初次跟进"], .sales-native .sales-status[data-stage="待首联"] { color: var(--orange); background: var(--orange-soft); }
      .sales-native .sales-status[data-stage="跟进中"], .sales-native .sales-status[data-stage="已跟进"] { color: var(--accent); background: var(--accent-soft); }
      .sales-native .sales-status[data-stage="逾期"] { color: var(--red); background: var(--red-soft); }
      .sales-native .sales-grade { display: inline-flex; align-items: center; flex: none; height: 18px; padding: 0 6px; border: 1px solid var(--line-strong); border-radius: 6px; color: var(--muted); font-size: 11px; font-weight: 600; white-space: nowrap; background: transparent; }
      .sales-native .sales-grade[data-grade="S"] { color: var(--c-s); background: var(--c-s-soft); border-color: var(--c-s-line); }
      .sales-native .sales-grade[data-grade="A"] { color: var(--c-a); background: var(--c-a-soft); border-color: var(--c-a-line); }
      .sales-native .sales-grade[data-grade="B"] { color: var(--c-b); background: var(--c-b-soft); border-color: var(--c-b-line); }
      .sales-native .sales-grade[data-grade="C"] { color: var(--c-c); background: var(--c-c-soft); border-color: var(--c-c-line); }
      .sales-native .sales-grade[data-grade=""] { font-weight: 400; color: var(--c-placeholder); border-style: dashed; }
      .sales-native .sales-sync-tag { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 999px; background: var(--hover); color: var(--muted); font-size: 12px; white-space: nowrap; }
      .sales-native .sales-person { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
      .sales-native .sales-facts { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 16px; padding: 12px 0; }
      .sales-native .sales-facts dt { color: var(--subtle); font-size: 12px; margin-bottom: 2px; }
      .sales-native .sales-facts dd { margin: 0; font-weight: 500; overflow-wrap: anywhere; }
      .sales-native .sales-note { line-height: 1.65; color: var(--muted); overflow-wrap: anywhere; }
      .sales-native .sales-customer-header { display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 12px; }
      .sales-native .sales-customer-name { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
      .sales-native .sales-customer-name h2 { font-size: 18px; overflow-wrap: anywhere; }
      .sales-native .sales-customer-meta { margin-top: 4px; }
      .sales-native .sales-customer-avatar { display: inline-grid; place-items: center; width: 36px; height: 36px; border-radius: 12px; border: 1px solid var(--line-strong); color: var(--muted); font-weight: 500; }
      .sales-native .sales-overview { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 12px; margin: 16px 0; }
      .sales-native .sales-next-card, .sales-native .sales-activity-card { min-width: 0; padding: 14px 16px; border-radius: 16px; background: var(--soft); }
      .sales-native .sales-overview-label { font-size: 12px; color: var(--subtle); }
      .sales-native .sales-next-title { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
      .sales-native p.sales-next-text { margin: 6px 0; font-size: 15px; font-weight: 500; line-height: 1.5; overflow-wrap: anywhere; }
      .sales-native .sales-activity-numbers { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 9px; margin: 6px 0 10px; }
      .sales-native .sales-activity-numbers strong { display: block; font-size: 20px; font-weight: 500; font-variant-numeric: tabular-nums; }
      .sales-native .sales-activity-numbers span { font-size: 12px; color: var(--subtle); }
      .sales-native .sales-chat-strip { height: 4px; display: flex; border-radius: 4px; overflow: hidden; background: var(--line); margin-bottom: 6px; }
      .sales-native .sales-chat-strip span:first-child { background: var(--accent); }
      .sales-native .sales-chat-strip span:last-child { background: #d9730d; }
      .sales-native .sales-chat-legend { display: flex; gap: 12px; flex-wrap: wrap; font-size: 12px; color: var(--muted); }
      .sales-native .sales-customer-disclosure summary { display: flex; align-items: center; gap: 8px; font-weight: 500; }
      .sales-native .sales-customer-disclosure[open] summary { margin-bottom: 12px; }
      .sales-native .sales-section { border-top: 1px solid var(--line); margin-top: 14px; padding-top: 14px; }
      .sales-native .sales-section h3 { margin-bottom: 8px; }
      .sales-native .sales-events { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
      .sales-native .sales-events li { padding: 10px 12px; border-radius: 12px; background: var(--soft); overflow-wrap: anywhere; }
      .sales-native .sales-events p { margin-top: 4px; white-space: pre-wrap; line-height: 1.55; }
      .sales-native .sales-event-head { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 13px; }
      .sales-native .sales-events li[data-revoked="true"] > p { color: var(--subtle); }
      .sales-native .sales-grade-assessment { display: grid; gap: 8px; padding: 12px 14px; margin: 10px 0; border-radius: 16px; background: var(--soft); }
      .sales-native .sales-grade-assessment-head { display: flex; gap: 8px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
      .sales-native .sales-grade-evidence { display: grid; gap: 4px; padding: 0; margin: 0; list-style: none; }
      .sales-native .sales-grade-evidence li { display: grid; gap: 2px; font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
      .sales-native .sales-grade-history { padding: 8px 0; border-bottom: 1px solid var(--line); }
      .sales-native .sales-daily-plan { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
      .sales-native .sales-daily-plan input, .sales-native .sales-daily-plan select { width: 100%; }
      .sales-native .sales-daily-form-details { border-top: 1px solid var(--line); margin-top: 10px; padding-top: 10px; }
      .sales-native .sales-daily-form-details summary { font-weight: 500; margin-bottom: 6px; }
      .sales-native .sales-daily { min-width: 0; display: grid; gap: 14px; align-content: start; }
      .sales-native .sales-daily[aria-label="我的日报"], .sales-native .sales-team-overview { gap: 18px; }
      .sales-native :is(.sales-daily-upload,.sales-page-action) { position: absolute; right: 24px; top: 28px; }
      .sales-native .sales-report-master { order: 1; }
      .sales-native .sales-review-list { display: grid; gap: 8px; min-width: 0; }
      .sales-native .sales-review-quote { font-size: 13px; overflow-wrap: anywhere; }
      .sales-native .sales-date-chip { position: relative; }
      .sales-native .sales-date-chip:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
      .sales-native .sales-date-chip[data-selected="true"] { background: var(--primary-bg); color: var(--primary-ink); }
      .sales-native .sales-date-chip input { cursor: pointer; position: absolute; inset: 0; width: 100%; opacity: 0; }
      .sales-native .sales-team-alert { display: flex; justify-content: space-between; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 8px; border-bottom: 1px solid var(--line); font-size: 13px; }
      .sales-native .sales-team-alert > span { display: flex; align-items: center; gap: 8px; }
      .sales-native .sales-team-alert i { flex: none; }
      .sales-native .sales-team-table table { min-width: 760px; }
      .sales-native .sales-team-table tbody tr { border-top: 0; }
      .sales-native .sales-team-table :is(td, th):first-child { width: 25%; }
      .sales-native .sales-team-person { display: flex; align-items: center; gap: 10px; }
      .sales-native .sales-team-person .sales-tile { width: 32px; height: 32px; border-radius: 10px; }
      .sales-native .sales-team-person strong { display: block; font-weight: 500; }
      .sales-native .sales-team-person small { display: block; color: var(--subtle); font-size: 12px; }
      .sales-native .sales-daily h2 { font-size: 14px; margin: 6px 0 0; }
      .sales-native .sales-daily-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
      .sales-native .sales-daily-kpi { display: grid; align-content: start; gap: 4px; padding: 14px 16px; border-radius: 16px; background: var(--soft); min-width: 0; color: var(--subtle); font-size: 12px; }
      .sales-native .sales-daily-kpi strong { color: var(--ink); font-size: 22px; font-weight: 500; line-height: 30px; font-variant-numeric: tabular-nums; }
      .sales-native .sales-kpi-meta { font-size: 12px; color: var(--muted); }
      .sales-native .sales-kpi-meta[data-pending="true"] { color: var(--orange); }
      .sales-native .sales-daily-table { overflow-x: auto; }
      .sales-native .sales-daily-table table { border-collapse: collapse; min-width: 640px; width: 100%; font-size: 13px; font-variant-numeric: tabular-nums; }
      .sales-native .sales-daily-table thead { color: var(--subtle); font-size: 12px; }
      .sales-native .sales-daily-table :is(th, td) { padding: 10px 8px; text-align: start; white-space: nowrap; font-weight: 400; }
      .sales-native .sales-daily-table tbody tr { border-top: 1px solid var(--line); }
      .sales-native .sales-daily-meter { display: inline-flex; align-items: center; gap: 7px; }
      .sales-native .sales-daily-meter i { height: 4px; border-radius: 3px; background: var(--accent); }
      .sales-native .sales-personnel-dates { display: flex; flex-wrap: wrap; gap: 6px; }
      .sales-native .sales-personnel-date { border-radius: 999px; }
      .sales-native .sales-personnel-date[aria-pressed="true"] { background: var(--primary-bg); color: var(--primary-ink); border-color: var(--primary-bg); }
      .sales-native .sales-personnel-table tfoot { border-top: 1px solid var(--line-strong); }
      .sales-native .sales-personnel-table th > small { display: block; font-size: 11px; color: var(--subtle); }
      .sales-native .sales-personnel-sources summary { font-weight: 500; }
      .sales-native .sales-personnel-sources dl { display: grid; grid-template-columns: minmax(82px, max-content) 1fr; gap: 6px 12px; margin-top: 8px; }
      .sales-native .sales-daily-pending { display: grid; gap: 2px; }
      .sales-native .sales-daily-todo { display: grid; grid-template-columns: minmax(115px, 1fr) minmax(0, 2fr) minmax(105px, .8fr) auto; align-items: center; gap: 10px; min-height: 44px; padding: 8px 10px; width: 100%; border: 0; border-radius: 14px; background: transparent; text-align: start; cursor: pointer; }
      .sales-native .sales-daily-todo:hover { background: var(--hover); }
      .sales-native .sales-daily-person { display: flex; align-items: center; gap: 6px; overflow-wrap: anywhere; }
      .sales-native .sales-conversation-card { display: grid; gap: 8px; border: 1px solid var(--line); border-radius: 16px; padding: 14px 16px; }
      .sales-native .sales-conversation-count { display: inline-flex; align-items: baseline; flex-wrap: wrap; gap: 6px; }
      .sales-native .sales-master-actions { margin: 4px 0; }
      .sales-native .sales-facts.sales-master-facts { padding: 14px 16px; border-radius: 16px; background: var(--soft); }
      .sales-native .sales-master-receipt { color: var(--green); }
      .sales-native .sales-claims { display: grid; gap: 10px; }
      .sales-native .sales-claims > summary { font-weight: 500; }
      .sales-native .sales-claim { display: grid; gap: 8px; border: 1px solid var(--line); border-radius: 16px; padding: 14px 16px; }
      .sales-native .sales-claim-candidate { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 12px; border-radius: 12px; }
      .sales-native .sales-claim-candidate[data-recommended="true"] { background: color-mix(in srgb, var(--accent) 6%, transparent); }
      .sales-native .sales-claim-candidate .sales-pill { margin-inline-start: 6px; }
      .sales-native .sales-claim-more { color: var(--muted); font-size: 12px; }
      .sales-native .sales-claim-more[open] > summary { margin-bottom: 8px; }
      .sales-native .sales-claim table { border-collapse: collapse; width: 100%; font-size: 13px; }
      .sales-native .sales-claim :is(th, td) { text-align: start; padding: 6px 8px; border-top: 1px solid var(--line); font-weight: 400; }
      .sales-native .sales-knowledge-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; }
      .sales-native .sales-knowledge-grid > section { min-width: 0; padding: 14px 16px; border-radius: 16px; background: var(--soft); }
      .sales-native .sales-knowledge-grid ul { margin: 8px 0 0; padding: 0; list-style: none; }
      .sales-native .sales-knowledge-grid li { padding: 8px 0; border-bottom: 1px solid var(--line); }
      .sales-native .sales-knowledge-grid p { margin-top: 8px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
      .sales-native .sales-conn { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); align-content: start; }
      .sales-native .sales-conn-card { border-radius: 16px; padding: 14px 16px; background: var(--soft); }
      .sales-native .sales-conn-card h3 { margin: 0 0 8px; }
      .sales-native .sales-conn-row { display: grid; grid-template-columns: 10px 1fr auto; align-items: baseline; gap: 8px; padding: 8px 0; border-top: 1px solid var(--line); }
      .sales-native .sales-conn-row:first-of-type { border-top: 0; }
      .sales-native .sales-conn-main { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; min-width: 0; }
      .sales-native .sales-conn-sub { font-size: 12px; color: var(--subtle); overflow-wrap: anywhere; text-align: end; }
      .sales-native .sales-dot { width: 7px; height: 7px; border-radius: 50%; background: #e5484d; align-self: start; margin-top: 7px; }
      .sales-native .sales-dot[data-ok="true"] { background: #2b8a3e; }
      .sales-native .sales-statusbar { margin: 2px 0 0; }

      /* 本机企微接入向导（桌面引导）沿用结构，换成原生配色 */
      .sales-native .wecom-setup { --setup-ink: var(--ink); --setup-muted: var(--muted); --setup-line: var(--line); --setup-background: var(--paper); --setup-blue: var(--ink); --setup-blue-ink: var(--ink); --setup-blue-soft: var(--hover); padding: 0; color: var(--ink); background: transparent; }
      .wecom-setup__card { display: grid; grid-template-columns: 200px minmax(0, 1fr); width: 100%; min-height: 480px; border: 1px solid var(--setup-line); border-radius: 20px; overflow: hidden; background: var(--setup-background); }
      .wecom-setup__rail { display: flex; flex-direction: column; gap: 22px; padding: 18px 12px; border-right: 1px solid var(--setup-line); }
      .wecom-setup__brand { display: grid; gap: 3px; padding: 0 10px; }
      .wecom-setup__brand strong { font-size: 16px; font-weight: 500; }
      .wecom-setup__brand span, .wecom-setup__rail-note { font-size: 12px; color: var(--setup-muted); }
      .wecom-setup__steps { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
      .wecom-setup__step { display: flex; gap: 9px; align-items: center; min-height: 34px; padding: 0 10px; border-radius: 10px; color: var(--setup-muted); }
      .wecom-setup__step b { font-weight: 500; }
      .wecom-setup__step[aria-current=step] { background: var(--setup-blue-soft); color: var(--setup-ink); }
      .wecom-setup__step[data-done=true] { color: var(--setup-ink); }
      .wecom-setup__indicator { display: grid; place-items: center; width: 20px; height: 20px; flex: 0 0 20px; border: 1px solid var(--line-strong); border-radius: 50%; font-size: 11px; }
      .wecom-setup__step[aria-current=step] .wecom-setup__indicator { border-color: var(--setup-ink); }
      .wecom-setup__step[data-done=true] .wecom-setup__indicator { background: var(--primary-bg); color: var(--primary-ink); border-color: var(--primary-bg); }
      .wecom-setup__rail .wecom-setup__rail-note { margin-top: auto; padding: 12px 10px 0; border-top: 1px solid var(--setup-line); line-height: 1.6; }
      .wecom-setup__main { display: flex; flex-direction: column; min-width: 0; padding: 22px 24px; }
      .sales-native .wecom-setup__main h2 { font-size: 18px; font-weight: 500; }
      .sales-native .wecom-setup__lead { margin-top: 6px; font-size: 13px; color: var(--setup-muted); line-height: 1.65; }
      .wecom-setup__body { display: grid; gap: 12px; margin-top: 18px; min-width: 0; }
      .wecom-setup__notice, .wecom-setup__account, .wecom-setup__receipt, .wecom-setup__review { padding: 14px 16px; border-radius: 16px; background: var(--soft); min-width: 0; }
      .wecom-setup__notice { color: var(--setup-muted); line-height: 1.55; overflow-wrap: anywhere; }
      .wecom-setup__notice[data-error=true] { color: var(--red); background: var(--red-soft); }
      .wecom-setup__account { display: grid; gap: 6px; overflow-wrap: anywhere; }
      .wecom-setup__account strong { font-size: 16px; font-weight: 500; }
      .wecom-setup__account small, .wecom-setup__hint { color: var(--setup-muted); font-size: 13px; line-height: 1.55; }
      .wecom-setup__choices { display: grid; gap: 8px; max-height: 260px; overflow: auto; }
      .wecom-setup__choice { display: flex; align-items: flex-start; gap: 10px; cursor: pointer; }
      .wecom-setup__choice:has(:checked) { box-shadow: inset 0 0 0 1px var(--ink); }
      .wecom-setup__choice input { margin: 4px 0 0; accent-color: var(--ink); }
      .wecom-setup__choice span { display: grid; gap: 4px; min-width: 0; }
      .wecom-setup__identify { justify-self: start; }
      .wecom-setup__identity-form { display: grid; gap: 8px; }
      .wecom-setup__identity-form label { display: grid; gap: 4px; }
      .wecom-setup__identity-form input { width: 100%; }
      .wecom-setup__receipt { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
      .wecom-setup__metric { display: grid; gap: 4px; align-content: start; }
      .wecom-setup__metric dt { color: var(--setup-muted); font-size: 12px; }
      .wecom-setup__metric dd { margin: 0; font-size: 20px; font-weight: 500; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
      .wecom-setup__review { display: grid; gap: 9px; }
      .wecom-setup__review-list { display: grid; gap: 8px; max-height: 180px; overflow: auto; }
      .wecom-setup__review-list label { display: flex; gap: 8px; align-items: center; line-height: 1.5; overflow-wrap: anywhere; }
      .wecom-setup__footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; margin-top: auto; padding-top: 22px; gap: 12px; }
      .sales-native .wecom-setup__primary { height: 36px; padding: 0 16px; border: 0; border-radius: 12px; background: var(--primary-bg); color: var(--primary-ink); font-size: 13px; cursor: pointer; }
      .sales-native .wecom-setup__primary:hover:not(:disabled) { opacity: .86; }
      .wecom-setup__primary:disabled { opacity: .45; cursor: default; }
      .sales-native .wecom-setup__link { border: 0; border-radius: 8px; padding: 6px 4px; background: transparent; color: var(--setup-muted); cursor: pointer; }
      .sales-native .wecom-setup__link:hover { color: var(--setup-ink); }

      /* ── 窄屏 ─────────────────────────────────────────────── */
      @container (max-width: 760px) {
        .sales-native .sales-page { padding: 18px 14px 28px; }
        .sales-native .sales-stats[data-columns] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .sales-native .sales-first-row { flex-wrap: wrap; }
        .sales-native :is(.sales-daily-upload,.sales-page-action) { position: static; justify-self: start; }
        .sales-native .sales-search-field { min-width: 0; flex: 1; }
        .sales-native .sales-convo { grid-template-columns: minmax(0, 1fr); height: auto; }
        .sales-native .sales-threads { border-right: 0; }
        .sales-native .sales-thread-list { display: none; }
        .sales-native .sales-threads-head .sales-search-field { display: none; }
        .sales-native .sales-split { grid-template-columns: minmax(0, 1fr); }
        .sales-native .sales-split-nav { border-right: 0; border-bottom: 1px solid var(--line); grid-auto-flow: column; align-items: center; overflow-x: auto; padding: 8px; }
        .sales-native .sales-split-nav > * { white-space: nowrap; }
        .sales-native .sales-split-nav h2 { padding: 0 8px; }
        .sales-native .sales-split-nav button.sales-logout { margin-top: 0; }
        .sales-native .sales-split-main { padding: 14px; }
        .sales-native .sales-onboarding { padding: 28px 14px; }
        .sales-native .sales-overview, .sales-native .sales-knowledge-grid { grid-template-columns: minmax(0,1fr); }
        .sales-native .sales-daily-todo { grid-template-columns: minmax(0,1fr) auto; }
        .wecom-setup__card { grid-template-columns: minmax(0, 1fr); min-height: 0; }
        .wecom-setup__rail { border-right: 0; border-bottom: 1px solid var(--setup-line); }
        .wecom-setup__receipt { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
      .sales-business-center { max-width: 820px; }
      .sales-config-group { min-width: 0; display: grid; gap: 10px; padding: 12px; border: 1px solid var(--sales-line, #dce1e8); border-radius: 12px; }
      .sales-config-group legend { padding: 0 6px; font-weight: 600; }
      .sales-config-detail { display: grid; padding: 8px 0; }
      .sales-config-detail summary { cursor: pointer; }
      .sales-config-detail .sales-set-field { margin: 8px 0; }
      .sales-business-center .sales-set-field { display: grid; gap: 4px; }
      .sales-business-center .sales-set-input { width: 100%; padding: 7px 9px; color: var(--ink); background: var(--paper); border: 1px solid var(--line-strong); border-radius: 8px; }
      .sales-boss-board { display: grid; gap: 14px; max-width: 1100px; margin: 18px auto; }
      .sales-boss-board h2, .sales-board-card h3, .sales-board-card h4 { margin: 0; }
      .sales-board-card { display: grid; gap: 12px; border: 1px solid var(--sales-line, #dce1e8); border-radius: 18px; padding: 16px 18px; }
      .sales-board-card[data-state="unconfigured"], .sales-board-card[data-state="forbidden"] { border-style: dashed; }
      .sales-board-metrics { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(126px, 1fr)); }
      .sales-board-metrics .sales-stat { border-radius: 12px; padding: 10px 12px; }
    `;
