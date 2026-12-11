    const styles = `
      /* Attio / Linear Modern Light Precision CRM — Exact Twin of Boss Board */
      .sales-native {
        --bg: #ffffff;
        --surface: #f8f9fb;
        --surface-hover: #f3f5f8;
        --card: #ffffff;
        --panel: #ffffff;
        --glass-strong: #ffffff;
        --soft: #f8f9fb;
        --well: #f4f5f8;
        --well-hover: #eceef3;
        --ink: #111318;
        --heading: #1c1f26;
        --muted: #5c6370;
        --subtle: #8b93a2;
        --line: #eaecef;
        --line-soft: #f2f3f6;
        --line-strong: #d9dde5;
        --track: #eceef2;
        --cta-bg: #111318;
        --cta-fg: #ffffff;
        --pill-active-bg: #ffffff;
        --pill-active-shadow: 0 1px 2px rgba(17, 19, 24, 0.06);
        --blue: #266df0;
        --blue-soft: rgba(38, 109, 240, 0.08);
        --blue-stroke: rgba(38, 109, 240, 0.22);
        --green: #18a058;
        --green-soft: rgba(24, 160, 88, 0.08);
        --green-stroke: rgba(24, 160, 88, 0.22);
        --orange: #d97706;
        --orange-soft: rgba(217, 119, 6, 0.09);
        --orange-stroke: rgba(217, 119, 6, 0.24);
        --red: #e5484d;
        --red-soft: rgba(229, 72, 77, 0.08);
        --red-stroke: rgba(229, 72, 77, 0.24);
        --purple: #7c5cff;
        --purple-soft: rgba(124, 92, 255, 0.08);
        --purple-stroke: rgba(124, 92, 255, 0.22);
        --gold: #b45309;
        --gold-soft: rgba(245, 158, 11, 0.10);
        --gold-stroke: rgba(217, 119, 6, 0.28);
        --radius: 10px;
        --radius-sm: 7px;
        font-family: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        color-scheme: light;
        color: var(--ink);
        background: var(--bg);
        height: 100%;
        min-height: 100dvh;
        overflow: auto;
        box-sizing: border-box;
        -webkit-font-smoothing: antialiased;
        font-feature-settings: "cv02", "cv03", "cv04", "cv11";
      }

      /* Clean Neutral Charcoal Dark Toggle (Zero Glow — Full Surface Coverage) */
      .sales-native[data-theme="dark"] {
        color-scheme: dark;
        --bg: #0b0c0e;
        --surface: #111317;
        --surface-hover: #17191f;
        --card: #0b0c0e;
        --panel: #0b0c0e;
        --glass-strong: #111317;
        --soft: #111317;
        --well: #16181d;
        --well-hover: #1e2128;
        --ink: #f3f4f6;
        --heading: #e4e6eb;
        --muted: #98a0ad;
        --subtle: #6d7482;
        --line: #1e2128;
        --line-soft: #171a20;
        --line-strong: #2b303a;
        --track: #1f2229;
        --cta-bg: #f3f4f6;
        --cta-fg: #0b0c0e;
        --pill-active-bg: #22252d;
        --pill-active-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
        --blue: #5c9dff;
        --blue-soft: rgba(92, 157, 255, 0.12);
        --blue-stroke: rgba(92, 157, 255, 0.28);
        --green: #30c472;
        --green-soft: rgba(48, 196, 114, 0.12);
        --green-stroke: rgba(48, 196, 114, 0.28);
        --orange: #f59e0b;
        --orange-soft: rgba(245, 158, 11, 0.12);
        --orange-stroke: rgba(245, 158, 11, 0.28);
        --red: #f87171;
        --red-soft: rgba(248, 113, 113, 0.13);
        --red-stroke: rgba(248, 113, 113, 0.28);
        --purple: #a78bfa;
        --purple-soft: rgba(167, 139, 250, 0.12);
        --purple-stroke: rgba(167, 139, 250, 0.28);
        --gold: #fbbf24;
        --gold-soft: rgba(251, 191, 36, 0.13);
        --gold-stroke: rgba(251, 191, 36, 0.30);
      }
      .sales-native[data-theme="dark"] .sales-page,
      .sales-native[data-theme="dark"] .sales-cmdbar,
      .sales-native[data-theme="dark"] .sales-chat-header,
      .sales-native[data-theme="dark"] .sales-composer,
      .sales-native[data-theme="dark"] .sales-list-controls,
      .sales-native[data-theme="dark"] .sales-todo-list-col,
      .sales-native[data-theme="dark"] .sales-todo-detail-col {
        background: #0b0c0e;
        color: #f3f4f6;
      }
      .sales-native[data-theme="dark"] .sales-rail-pane,
      .sales-native[data-theme="dark"] .sales-rail-tabs {
        background: #111317;
        color: #f3f4f6;
      }
      .sales-native[data-theme="dark"] input,
      .sales-native[data-theme="dark"] select,
      .sales-native[data-theme="dark"] textarea {
        color-scheme: dark;
      }
      .sales-native input[type="date"],
      .sales-native input[type="time"],
      .sales-native input[type="datetime-local"] {
        color-scheme: light;
      }
      .sales-native[data-theme="dark"] input[type="date"],
      .sales-native[data-theme="dark"] input[type="time"],
      .sales-native[data-theme="dark"] input[type="datetime-local"] {
        color-scheme: dark;
      }

      .sales-native *, .sales-native *::before, .sales-native *::after { box-sizing: border-box; }
      .sales-glyph { flex: none; display: inline-block; }

      /* Full-bleed architectural canvas — blends natively beside Harness left sidebar */
      .sales-page {
        width: 100%;
        min-height: 100%;
        display: flex;
        flex-direction: column;
        background: var(--bg);
      }

      /* Single-Row 48px Attio Sticky Command Topbar (Exact Boss Board Twin) */
      .sales-cmdbar {
        position: sticky;
        top: 0;
        z-index: 25;
        min-height: 48px;
        padding: 0 20px;
        background: var(--bg);
        border-bottom: 1px solid var(--line);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .sales-cmdbar-left { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; min-width: 0; }
      .sales-cmdbar-right { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .sales-brand-pill {
        display: inline-flex; align-items: center; gap: 7px;
        font-size: 13.5px; font-weight: 600; color: var(--ink); letter-spacing: -0.015em; white-space: nowrap;
      }
      .sales-brand-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--green); flex: none; }
      .sales-vdiv { width: 1px; height: 16px; background: var(--line); flex: none; }

      /* Attio Underline Primary Tabs (2 Main Views: 客户工作台 | 日报与总表) */
      .sales-tabs { display: flex; align-items: center; gap: 2px; }
      .sales-tab {
        position: relative;
        display: inline-flex; align-items: center; gap: 5px;
        height: 48px; padding: 0 11px;
        border: 0; background: transparent; color: var(--muted);
        font: inherit; font-size: 12.5px; font-weight: 500; cursor: pointer;
        transition: color 120ms ease; white-space: nowrap;
      }
      .sales-tab:hover { color: var(--ink); }
      .sales-tab[aria-current="page"] { color: var(--ink); font-weight: 600; }
      .sales-tab[aria-current="page"]::after {
        content: "";
        position: absolute; left: 11px; right: 11px; bottom: 0;
        height: 2px; border-radius: 2px 2px 0 0; background: var(--ink);
      }

      .sales-acct-select {
        height: 28px; padding: 0 9px; border-radius: 7px;
        border: 1px solid var(--line-strong); background: var(--bg);
        color: var(--heading); font: inherit; font-size: 12px; font-weight: 500;
        cursor: pointer; max-width: 175px;
      }
      .sales-acct-select:hover { background: var(--surface); }
      .sales-acct-select option { background: var(--bg); color: var(--ink); }

      /* Precision Buttons */
      .sales-button {
        display: inline-flex; align-items: center; justify-content: center; gap: 5px;
        height: 30px; padding: 0 12px; border-radius: 7px;
        border: 1px solid var(--line-strong); background: var(--bg);
        color: var(--heading); font: inherit; font-size: 12px; font-weight: 500;
        text-decoration: none; cursor: pointer; transition: background 120ms ease; white-space: nowrap;
      }
      .sales-button:hover:not(:disabled) { background: var(--surface-hover); }
      .sales-button:disabled { opacity: 0.45; cursor: not-allowed; }
      .sales-primary {
        background: var(--cta-bg); color: var(--cta-fg); border-color: var(--cta-bg); font-weight: 500;
      }
      .sales-primary:hover:not(:disabled) { opacity: 0.88; background: var(--cta-bg); }
      .sales-small-button, .sales-quiet {
        height: 25px; padding: 0 9px; font-size: 11.5px; border-radius: 6px;
        border: 1px solid var(--line); background: var(--bg); color: var(--muted);
        font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
      }
      .sales-small-button:hover:not(:disabled), .sales-quiet:hover:not(:disabled) {
        background: var(--surface); color: var(--ink); border-color: var(--line-strong);
      }
      .sales-quiet:disabled { opacity: 0.45; cursor: not-allowed; }
      .sales-link-button {
        border: 0; background: transparent; color: var(--blue); font: inherit; font-weight: 500;
        cursor: pointer; padding: 2px 4px; border-radius: 4px; text-align: left;
      }
      .sales-link-button:hover { background: var(--blue-soft); }

      .sales-cmd-btn {
        display: inline-flex; align-items: center; justify-content: center; gap: 5px;
        height: 28px; padding: 0 10px; border-radius: 7px;
        border: 1px solid var(--line-strong); background: var(--bg);
        color: var(--heading); font: inherit; font-size: 12px; font-weight: 500;
        text-decoration: none; cursor: pointer; transition: background 120ms ease; white-space: nowrap;
      }
      .sales-cmd-btn:hover:not(:disabled) { background: var(--surface-hover); }
      .sales-cmd-btn:disabled { opacity: 0.45; cursor: not-allowed; }
      .sales-cmd-btn[data-icon-only="true"] { width: 28px; padding: 0; }
      .sales-cmd-btn[data-tone="primary"] { background: var(--cta-bg); color: var(--cta-fg); border-color: var(--cta-bg); }
      .sales-cmd-btn[data-tone="primary"]:hover:not(:disabled) { opacity: 0.88; background: var(--cta-bg); }
      .sales-cmd-btn[data-tone="danger"] { background: var(--red-soft); color: var(--red); border-color: var(--red-stroke); }
      .sales-kbd {
        font-size: 10px; padding: 1px 4px; border-radius: 4px;
        background: var(--surface); border: 1px solid var(--line); color: var(--subtle);
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      }
      .sales-icon-button {
        width: 28px; height: 28px; border-radius: 7px; border: 1px solid var(--line);
        background: transparent; color: var(--muted); display: inline-flex; align-items: center;
        justify-content: center; cursor: pointer; padding: 0;
      }
      .sales-icon-button:hover { background: var(--surface); color: var(--ink); }

      /* Attio Restrained 21px Badges & Grades */
      .sales-pill {
        display: inline-flex; align-items: center; gap: 4px;
        height: 21px; padding: 0 7px; border-radius: 6px;
        font-size: 11px; font-weight: 500;
        background: var(--surface); color: var(--muted); border: 1px solid var(--line);
        white-space: nowrap;
      }
      .sales-pill[data-tone="green"] { background: var(--green-soft); color: var(--green); border-color: var(--green-stroke); }
      .sales-pill[data-tone="orange"] { background: var(--orange-soft); color: var(--orange); border-color: var(--orange-stroke); }
      .sales-pill[data-tone="red"] { background: var(--red-soft); color: var(--red); border-color: var(--red-stroke); }
      .sales-pill[data-tone="blue"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); }
      .sales-pill[data-tone="purple"] { background: var(--purple-soft); color: var(--purple); border-color: var(--purple-stroke); }
      .sales-pill[data-tone="muted"] { opacity: 0.7; }

      .sales-grade {
        display: inline-flex; align-items: center; height: 20px; padding: 0 6px; border-radius: 5px;
        font-size: 11px; font-weight: 600; background: var(--surface); color: var(--muted); border: 1px solid var(--line);
        white-space: nowrap;
      }
      .sales-grade[data-grade="S"] { background: var(--gold-soft); color: var(--gold); border-color: var(--gold-stroke); }
      .sales-grade[data-grade="A"] { background: var(--red-soft); color: var(--red); border-color: var(--red-stroke); }
      .sales-grade[data-grade="B"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); }
      .sales-grade[data-grade="C"] { background: var(--surface); color: var(--subtle); }

      /* Calm Neutral-First Tags (No Rainbow Soup!) */
      .sales-tag-pills { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
      .sales-tag-pill {
        display: inline-flex; align-items: center; gap: 4px;
        height: 22px; padding: 0 8px; border-radius: 6px; font-size: 11px;
        background: var(--well); color: var(--heading); border: 1px solid var(--line);
        white-space: nowrap;
      }
      .sales-tag-pill[data-kind="system"] { background: var(--orange-soft); color: var(--orange); border-color: var(--orange-stroke); }
      .sales-tag-pill[data-kind="product"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); }
      .sales-tag-pill[data-kind="custom"] { background: var(--surface); color: var(--heading); border-color: var(--line-strong); }
      .sales-tag-more {
        height: 22px; padding: 0 7px; border-radius: 6px; font-size: 11px; font-weight: 500;
        border: 1px dashed var(--line-strong); background: transparent; color: var(--muted); cursor: pointer;
      }
      .sales-tag-more:hover { color: var(--ink); border-color: var(--ink); }
      .sales-meta-flag {
        font-size: 11px; font-weight: 500; color: var(--muted);
        padding: 1px 6px; border-radius: 5px; background: var(--well); border: 1px solid var(--line);
        white-space: nowrap;
      }
      .sales-meta-flag[data-tone="warn"] { background: var(--orange-soft); color: var(--orange); border-color: var(--orange-stroke); }
      .sales-v2-chip-remove { border: 0; background: transparent; color: inherit; font-size: 13px; line-height: 1; padding: 0 2px; cursor: pointer; opacity: 0.65; }
      .sales-v2-chip-remove:hover { opacity: 1; }

      .sales-muted { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.5; }
      .sales-warning { margin: 0; font-size: 12px; color: var(--orange); line-height: 1.5; }
      .sales-label { font-size: 11.5px; color: var(--subtle); }
      .sales-positive { color: var(--green); font-weight: 500; }
      .sales-dot-state { width: 6px; height: 6px; border-radius: 50%; display: inline-block; margin-right: 7px; background: var(--subtle); flex: none; }
      .sales-dot-state[data-tone="red"] { background: var(--red); }
      .sales-dot-state[data-tone="orange"] { background: var(--orange); }
      .sales-dot-state[data-tone="green"] { background: var(--green); }
      .sales-feedback {
        margin: 0; padding: 8px 12px; border-radius: 7px;
        background: var(--green-soft); color: var(--green); border: 1px solid var(--green-stroke);
        font-size: 12px;
      }
      .sales-feedback[data-error="true"] { background: var(--red-soft); color: var(--red); border-color: var(--red-stroke); }
      .sales-banner {
        margin: 0; padding: 8px 20px; border-bottom: 1px solid var(--orange-stroke);
        background: var(--orange-soft); color: var(--orange); font-size: 12px;
      }
      .sales-actions { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
      .sales-empty { margin: 0; padding: 32px 16px; text-align: center; font-size: 12.5px; color: var(--subtle); }

      /* ======================================================================
         Slim 38px Personal Focus Ribbon (Single Source of Truth, Zero Duplication)
         ====================================================================== */
      .sales-pulse-ribbon {
        min-height: 38px;
        padding: 6px 20px;
        background: var(--surface);
        border-bottom: 1px solid var(--line);
        display: flex;
        align-items: center;
        gap: 16px;
        flex-wrap: wrap;
      }
      .sales-ribbon-clear {
        display: inline-flex; align-items: center; gap: 8px;
        border: 0; background: transparent; color: var(--ink); font: inherit;
        font-size: 12px; cursor: pointer; padding: 2px 6px 2px 0; border-radius: 6px;
      }
      .sales-ribbon-clear:hover { color: var(--blue); }
      .sales-ribbon-clear strong { font-weight: 600; font-variant-numeric: tabular-nums; }
      .sales-ribbon-bar-wrap { flex: 1; min-width: 140px; max-width: 360px; }
      .sales-ribbon-right { margin-left: auto; display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sales-closure-chip {
        height: 23px; padding: 0 9px; border-radius: 6px; font: inherit; font-size: 11px; font-weight: 500;
        cursor: pointer; border: 1px solid var(--line-strong); background: var(--bg); color: var(--heading);
        display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
      }
      .sales-closure-chip[data-tone="orange"] { background: var(--orange-soft); color: var(--orange); border-color: var(--orange-stroke); }
      .sales-closure-chip[data-tone="blue"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); }
      .sales-closure-chip:hover { opacity: 0.85; }
      .sales-chat-pane { position: relative; }
      .sales-chat-pane.is-drop-active { box-shadow: inset 0 0 0 2px var(--blue); }
      .sales-drop-overlay {
        position: absolute; inset: 10px; z-index: 20; border-radius: 12px;
        border: 2px dashed var(--blue); background: rgba(38, 109, 240, 0.08);
        backdrop-filter: blur(4px); display: grid; place-content: center; text-align: center; gap: 4px;
        pointer-events: none; color: var(--blue);
      }
      .sales-drop-overlay strong { font-size: 14px; }
      .sales-drop-overlay span { font-size: 12px; color: var(--heading); }
      .sales-pipeline-receipt {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
        padding: 9px 12px; border-radius: 8px; background: var(--green-soft);
        border: 1px solid var(--green-stroke); color: var(--green); font-size: 12px; font-weight: 500;
      }
      .sales-gap-ask-btn {
        height: 22px; padding: 0 7px; border-radius: 5px; font: inherit; font-size: 11px; font-weight: 500;
        border: 1px solid var(--blue-stroke); background: var(--blue-soft); color: var(--blue);
        cursor: pointer; display: inline-flex; align-items: center; gap: 3px;
      }
      .sales-gap-ask-btn:hover { background: var(--blue); color: #fff; }

      .sales-prop-bar {
        display: flex; gap: 2px; height: 6px; border-radius: 99px;
        overflow: hidden; background: var(--track); min-width: 0;
      }
      .sales-prop-seg {
        min-width: 6px; height: 100%; border: 0; padding: 0; cursor: pointer; transition: opacity 120ms ease;
      }
      .sales-prop-seg:hover { opacity: 0.82; }
      .sales-prop-seg[data-tone="orange"] { background: #f59e0b; }
      .sales-prop-seg[data-tone="red"] { background: #e5484d; }
      .sales-prop-seg[data-tone="purple"] { background: #7c5cff; }
      .sales-prop-seg[data-tone="blue"] { background: #266df0; }
      .sales-prop-seg[data-tone="green"] { background: #18a058; }

      /* ======================================================================
         Full-Bleed 3-Pane Chat-Center: Left 286px Queue | Center Chat | Right 332px Rail
         ====================================================================== */
      .sales-todo-split {
        flex: 0 0 calc(100dvh - 88px);
        display: grid;
        grid-template-columns: 286px minmax(0, 1fr);
        grid-template-rows: minmax(0, 1fr);
        align-items: stretch;
        height: calc(100dvh - 88px);
        max-height: calc(100dvh - 88px);
        min-height: 520px;
        overflow: hidden;
      }
      .sales-todo-list-col {
        background: var(--bg);
        border-right: 1px solid var(--line);
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        overflow-y: auto;
      }
      .sales-list-controls {
        position: sticky;
        top: 0;
        z-index: 10;
        background: var(--bg);
        padding: 10px 12px 0;
        border-bottom: 1px solid var(--line);
        display: grid;
        gap: 8px;
      }
      .sales-search-row { display: flex; align-items: center; gap: 6px; }
      .sales-filter-toggle {
        flex: none; display: inline-flex; align-items: center; gap: 4px;
        height: 30px; padding: 0 9px; border-radius: 7px;
        border: 1px solid var(--line); background: var(--surface); color: var(--muted);
        font: inherit; font-size: 11.5px; font-weight: 500; cursor: pointer; white-space: nowrap;
      }
      .sales-filter-toggle:hover { color: var(--ink); border-color: var(--line-strong); }
      .sales-filter-toggle[data-active="true"],
      .sales-filter-toggle[aria-expanded="true"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); }
      .sales-filter-count {
        min-width: 15px; height: 15px; padding: 0 4px; border-radius: 99px;
        background: var(--blue); color: #fff; font-size: 10px; font-weight: 600;
        display: inline-flex; align-items: center; justify-content: center; font-variant-numeric: tabular-nums;
      }
      .sales-bucket-bar {
        display: flex; align-items: center; gap: 2px; overflow-x: auto; scrollbar-width: none;
        margin: 0 -2px;
      }
      .sales-bucket-bar::-webkit-scrollbar { display: none; }
      .sales-bucket-tab {
        position: relative; flex: none;
        display: inline-flex; align-items: center; gap: 3px;
        height: 32px; padding: 0 5.5px; border: 0; background: transparent;
        color: var(--muted); font: inherit; font-size: 11.5px; font-weight: 500;
        cursor: pointer; white-space: nowrap; transition: color 120ms ease;
      }
      .sales-bucket-tab:hover { color: var(--ink); }
      .sales-bucket-tab small { font-size: 11px; color: var(--subtle); font-variant-numeric: tabular-nums; }
      .sales-bucket-tab[data-urgent="P0_URGENT"] small { color: var(--orange); font-weight: 600; }
      .sales-bucket-tab[data-urgent="P1_OVERDUE"] small { color: var(--red); font-weight: 600; }
      .sales-bucket-tab[aria-pressed="true"] { color: var(--ink); font-weight: 600; }
      .sales-bucket-tab[aria-pressed="true"]::after {
        content: ""; position: absolute; left: 6px; right: 6px; bottom: 0;
        height: 2px; border-radius: 2px 2px 0 0; background: var(--ink);
      }
      .sales-filter-drawer {
        padding: 8px 0 10px; border-top: 1px solid var(--line-soft);
        display: grid; gap: 7px;
      }
      .sales-todo-detail-col {
        background: var(--bg);
        padding: 0;
        display: flex;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
        height: 100%;
        overflow: hidden;
      }

      /* Filters & Search */
      .sales-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .sales-chips { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
      .sales-chip {
        display: inline-flex; align-items: center; gap: 4px;
        height: 24px; padding: 0 8px; border-radius: 6px;
        border: 1px solid var(--line); background: transparent;
        color: var(--muted); font: inherit; font-size: 11px; font-weight: 500; cursor: pointer;
        white-space: nowrap;
      }
      .sales-chip:hover { color: var(--ink); background: var(--surface); }
      .sales-chip[aria-pressed="true"] { background: var(--cta-bg); color: var(--cta-fg); border-color: var(--cta-bg); font-weight: 500; }
      .sales-chip small { font-variant-numeric: tabular-nums; opacity: 0.78; }
      .sales-date-chip { position: relative; overflow: hidden; }
      .sales-date-chip input[type="date"] { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
      .sales-date-chip[data-selected="true"] { background: var(--cta-bg); color: var(--cta-fg); border-color: var(--cta-bg); }

      .sales-search-field {
        display: flex; align-items: center; gap: 7px; height: 30px; padding: 0 10px;
        border-radius: 7px; background: var(--surface); border: 1px solid var(--line);
        color: var(--subtle); width: 100%;
      }
      .sales-search-field:focus-within { border-color: var(--line-strong); background: var(--bg); }
      .sales-search-field input { border: 0; outline: 0; background: transparent; color: var(--ink); font: inherit; font-size: 12px; width: 100%; }
      .sales-filter-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .sales-filter-row select {
        height: 24px; padding: 0 7px; border-radius: 6px;
        border: 1px solid var(--line); background: var(--surface);
        color: var(--heading); font: inherit; font-size: 11px; cursor: pointer;
      }

      /* Attio Queue Rows — Strict 3-Line Ceiling, Faint Cobalt Active Bar */
      .sales-items { list-style: none; margin: 0; padding: 0; display: grid; }
      .sales-customer-row {
        width: 100%; display: grid; grid-template-columns: 28px minmax(0, 1fr) auto;
        align-items: start; gap: 10px; padding: 11px 14px;
        border: 0; border-bottom: 1px solid var(--line-soft);
        background: transparent; color: var(--ink); font: inherit; text-align: left; cursor: pointer;
        transition: background 100ms ease;
      }
      .sales-customer-row:hover { background: var(--surface); }
      .sales-customer-row[data-selected="true"] {
        background: var(--blue-soft);
        box-shadow: inset 2.5px 0 0 var(--blue);
      }
      .sales-tile {
        width: 28px; height: 28px; border-radius: 7px;
        display: inline-flex; align-items: center; justify-content: center;
        font-size: 12px; font-weight: 600; flex: none;
        background: var(--well); color: var(--heading); border: 1px solid var(--line);
      }
      .sales-item-main { display: grid; gap: 2px; min-width: 0; }
      .sales-item-title { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; font-size: 13px; font-weight: 600; color: var(--ink); }
      .sales-row-headline { font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-row-meta { font-size: 11px; color: var(--subtle); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-item-side { display: grid; justify-items: end; gap: 4px; font-size: 11px; color: var(--subtle); font-variant-numeric: tabular-nums; flex: none; }
      .sales-row-status, .sales-hero-status {
        display: inline-flex; align-items: center; gap: 5px;
        font-size: 11.5px; font-weight: 500; color: var(--muted); white-space: nowrap;
      }
      .sales-row-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--subtle); flex: none; }
      .sales-row-status[data-tone="orange"], .sales-hero-status[data-tone="orange"] { color: var(--orange); }
      .sales-row-status[data-tone="orange"] .sales-row-dot, .sales-hero-status[data-tone="orange"] .sales-row-dot { background: var(--orange); }
      .sales-row-status[data-tone="red"], .sales-hero-status[data-tone="red"] { color: var(--red); }
      .sales-row-status[data-tone="red"] .sales-row-dot, .sales-hero-status[data-tone="red"] .sales-row-dot { background: var(--red); }
      .sales-hero-status { font-size: 12px; padding: 1px 8px; border-radius: 99px; background: var(--surface); border: 1px solid var(--line); }
      .sales-hero-status[data-tone="orange"] { background: var(--orange-soft); border-color: var(--orange-stroke); }
      .sales-hero-status[data-tone="red"] { background: var(--red-soft); border-color: var(--red-stroke); }
      .sales-hero-sub { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }

      /* ======================================================================
         3-Pane Chat-Center Detail (Center Chat + Sticky Composer | Right Context Rail)
         ====================================================================== */
      .sales-v2-status { display: flex; flex-direction: column; flex: 1; min-width: 0; }
      .sales-3pane {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 332px;
        grid-template-rows: minmax(0, 1fr);
        height: 100%;
        min-height: 0;
        overflow: hidden;
      }
      .sales-3pane.is-rail-collapsed { grid-template-columns: minmax(0, 1fr); }

      /* Center Chat Canvas */
      .sales-chat-pane {
        display: flex;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
        height: 100%;
        background: var(--bg);
        overflow: hidden;
      }
      .sales-chat-header {
        flex: none;
        background: var(--bg);
        border-bottom: 1px solid var(--line);
        padding: 12px 18px 0;
        display: grid;
        gap: 9px;
      }
      .sales-chat-title-row {
        display: flex; align-items: flex-start; justify-content: space-between; gap: 10px;
      }
      .sales-chat-title-main { display: grid; gap: 3px; min-width: 0; }
      .sales-chat-title-main h2 {
        margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -0.02em;
        color: var(--ink); display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
      }

      /* 1-Line Clickable Status Context Bar (Zero 6-Row Form Bloat!) */
      .sales-ctx-strip {
        display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
      }
      .sales-ctx-chip {
        display: inline-flex; align-items: center; gap: 4px;
        min-height: 24px; padding: 2px 7px; border-radius: 6px;
        background: var(--surface); border: 1px solid var(--line);
        font-size: 11.5px; color: var(--heading); max-width: 100%;
      }
      .sales-ctx-k { color: var(--subtle); font-size: 11px; flex: none; }
      .sales-ctx-val { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 240px; }
      .sales-ctx-btn {
        display: inline-flex; align-items: center; gap: 3px;
        border: 0; background: transparent; color: var(--ink); font: inherit; font-weight: 500;
        padding: 0 2px; border-radius: 4px; cursor: pointer; max-width: 240px;
      }
      .sales-ctx-btn span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-ctx-btn:hover { color: var(--blue); }
      .sales-ctx-caret { color: var(--subtle); font-size: 10px; }

      .sales-stream-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
        padding-top: 2px;
      }
      .sales-stream-tabs { display: flex; align-items: center; gap: 2px; }
      .sales-stream-tab {
        position: relative; display: inline-flex; align-items: center; gap: 5px;
        height: 34px; padding: 0 10px; border: 0; background: transparent; color: var(--muted);
        font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap;
      }
      .sales-stream-tab:hover { color: var(--ink); }
      .sales-stream-tab[aria-selected="true"] { color: var(--ink); font-weight: 600; }
      .sales-stream-tab[aria-selected="true"]::after {
        content: ""; position: absolute; left: 10px; right: 10px; bottom: 0;
        height: 2px; border-radius: 2px 2px 0 0; background: var(--blue);
      }

      .sales-chat-scroll {
        flex: 1;
        overflow-y: auto;
        padding: 14px 18px 20px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .sales-recent-compact {
        padding-top: 12px;
        border-top: 1px dashed var(--line);
      }

      /* Sticky Bottom 30s Quick-Note + Next-Follow Schedule Composer */
      .sales-composer {
        flex: none;
        padding: 10px 18px 12px;
        background: var(--bg);
        border-top: 1px solid var(--line);
        display: grid;
        gap: 7px;
      }
      .sales-composer-chips {
        display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
      }
      .sales-composer-dates {
        display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap;
      }

      /* Right Collapsible Context Rail (332px: 画像与标签 | AI 军师 | 成交与交接) */
      .sales-rail-pane {
        display: flex;
        flex-direction: column;
        min-width: 0;
        min-height: 0;
        height: 100%;
        background: var(--surface);
        border-left: 1px solid var(--line);
        overflow: hidden;
      }
      .sales-rail-tabs {
        flex: none;
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        background: var(--surface);
        border-bottom: 1px solid var(--line);
        padding: 0 8px;
      }
      .sales-rail-tab {
        position: relative;
        display: inline-flex; align-items: center; justify-content: center; gap: 4px;
        height: 40px; padding: 0 6px; border: 0; background: transparent;
        color: var(--muted); font: inherit; font-size: 12px; font-weight: 500;
        cursor: pointer; white-space: nowrap;
      }
      .sales-rail-tab:hover { color: var(--ink); }
      .sales-rail-tab[aria-selected="true"] { color: var(--ink); font-weight: 600; }
      .sales-rail-tab[aria-selected="true"]::after {
        content: ""; position: absolute; left: 8px; right: 8px; bottom: 0;
        height: 2px; border-radius: 2px 2px 0 0; background: var(--blue);
      }
      .sales-rail-body {
        flex: 1;
        overflow-y: auto;
        padding: 12px 13px 24px;
        display: grid;
        gap: 12px;
        align-content: start;
      }
      .sales-rail-card { background: var(--bg); padding: 12px 13px; }

      /* Compact Single-Column 6-Dim Portrait inside 332px Rail */
      .sales-portrait-wrap { display: grid; gap: 8px; }
      .sales-portrait-summary-bar {
        padding: 10px 12px; border-radius: var(--radius); background: var(--bg); border: 1px solid var(--line);
        display: grid; gap: 4px;
      }
      .sales-portrait-summary-text { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.45; }
      .sales-portrait-grid {
        display: grid; grid-template-columns: 1fr;
        border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden;
        background: var(--bg);
      }
      .sales-portrait-card {
        padding: 10px 12px; border-bottom: 1px solid var(--line-soft);
        display: grid; gap: 4px; align-content: start;
      }
      .sales-portrait-card:last-child { border-bottom: 0; }
      .sales-portrait-card.is-empty-card { background: var(--surface); }
      .sales-portrait-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--subtle); }
      .sales-portrait-label { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .sales-portrait-val { font-size: 12.5px; font-weight: 500; line-height: 1.45; color: var(--ink); }
      .sales-portrait-val.is-empty { color: var(--subtle); font-weight: 400; font-size: 12px; }
      .sales-portrait-quote { font-size: 11px; color: var(--muted); padding-left: 8px; border-left: 2px solid var(--line-strong); }
      .sales-portrait-cand {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
        padding: 5px 8px; border-radius: 6px; background: var(--orange-soft); color: var(--orange);
        border: 1px solid var(--orange-stroke); font-size: 11px;
      }

      /* Restrained Sections, AI Strip (2px Cobalt Left Bar), Key Facts */
      .sales-soft-card, .sales-section {
        padding: 14px 16px; border-radius: var(--radius);
        background: var(--surface); border: 1px solid var(--line);
        display: grid; gap: 10px;
      }
      .sales-ai-card {
        background: var(--surface);
        border: 1px solid var(--line);
        border-left: 2.5px solid var(--blue);
      }
      .sales-ai-quote { padding: 6px 10px; border-radius: 6px; background: var(--bg); border-left: 2px solid var(--line-strong); }
      .sales-readonly-bar {
        padding: 8px 24px; background: var(--orange-soft); color: var(--orange);
        border-bottom: 1px solid var(--orange-stroke); font-size: 12px; font-weight: 500;
      }
      .sales-redline-warn {
        display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
        padding: 6px 10px; border-radius: 6px;
        background: var(--orange-soft); color: var(--orange); border: 1px solid var(--orange-stroke);
        font-size: 11.5px; font-weight: 500;
      }

      /* Slim Inline AI Suggestion Strip (Cobalt Accent, No Giant Card Bloat) */
      .sales-ai-strip {
        display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap;
        padding: 10px 14px; border-radius: var(--radius);
        background: var(--surface); border: 1px solid var(--line); border-left: 2.5px solid var(--blue);
      }
      .sales-ai-strip-body { display: grid; gap: 3px; min-width: 0; flex: 1; }
      .sales-ai-strip-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; font-size: 12.5px; color: var(--ink); }
      .sales-ai-badge {
        display: inline-flex; align-items: center; gap: 4px;
        font-size: 11px; font-weight: 600; color: var(--blue);
      }
      .sales-ai-strip-reason { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.45; }
      .sales-ai-strip-quote { font-size: 11.5px; color: var(--subtle); font-style: italic; }
      .sales-ai-strip-ops { display: flex; align-items: center; gap: 6px; flex: none; }
      .sales-ai-accept { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); height: 27px; padding: 0 11px; }
      .sales-ai-accept:hover:not(:disabled) { background: var(--blue); color: #fff; border-color: var(--blue); }

      /* Attio Compact 2-Column Left-Aligned Property Card */
      .sales-prop-card {
        border: 1px solid var(--line); border-radius: var(--radius); background: var(--bg); overflow: hidden;
      }
      .sales-setting-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .sales-setting-row {
        display: grid; grid-template-columns: 74px minmax(0, 1fr); align-items: center; gap: 8px;
        padding: 9px 14px; border-bottom: 1px solid var(--line-soft);
      }
      .sales-setting-row:nth-child(2n):not(.is-full) { border-left: 1px solid var(--line-soft); }
      .sales-setting-row:last-child { border-bottom: 0; }
      .sales-setting-row.is-full { grid-column: 1 / -1; align-items: start; padding-top: 10px; padding-bottom: 10px; }
      .sales-setting-copy { font-size: 11.5px; color: var(--subtle); white-space: nowrap; }
      .sales-detail-value { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
      .sales-detail-main { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; flex: 1; font-size: 12.5px; font-weight: 500; color: var(--ink); line-height: 1.45; }
      .sales-detail-act { flex: none; display: inline-flex; align-items: center; }

      /* Elevated 30-Second Quick-Note Card (Top-of-Fold Hero Action!) */
      .sales-quick-note-dock {
        padding: 12px 14px; border-radius: var(--radius);
        background: var(--surface); border: 1px solid var(--line);
        display: grid; gap: 8px;
      }
      .sales-quick-chips { display: flex; flex-wrap: wrap; gap: 5px; }
      .sales-quick-chip {
        height: 24px; padding: 0 9px; border-radius: 6px;
        border: 1px solid var(--line); background: var(--bg); color: var(--muted);
        font: inherit; font-size: 11.5px; font-weight: 500; cursor: pointer;
      }
      .sales-quick-chip:hover { color: var(--ink); border-color: var(--line-strong); background: var(--surface); }
      .sales-quick-chip[aria-pressed="true"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); font-weight: 600; }
      .sales-quick-note-row { display: flex; gap: 8px; align-items: center; }
      .sales-quick-note-row input {
        flex: 1; height: 34px; padding: 0 11px; border-radius: 7px;
        border: 1px solid var(--line-strong); background: var(--bg); color: var(--ink);
        font: inherit; font-size: 12.5px;
      }
      .sales-quick-note-row input:focus { outline: none; border-color: var(--blue); }
      .sales-quick-note-row .sales-primary { height: 34px; padding: 0 14px; }

      /* Tab 3 Inverted Compact Media Toolbar + Direct Stream */
      .sales-evidence-toolbar {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
        padding: 10px 14px; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--line);
      }
      .sales-evidence-stream { display: grid; gap: 12px; }
      .sales-coach-attach {
        padding: 8px 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg);
      }
      .sales-timeline-block { display: grid; gap: 10px; }

      .sales-form { display: grid; gap: 10px; }
      .sales-form label { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
      .sales-form input:not([type="checkbox"]):not([type="radio"]),
      .sales-form select,
      .sales-form textarea {
        width: 100%; padding: 7px 10px; border-radius: 7px;
        border: 1px solid var(--line-strong); background: var(--bg); color: var(--ink);
        font: inherit; font-size: 12.5px;
      }
      .sales-form input:focus, .sales-form select:focus, .sales-form textarea:focus { outline: none; border-color: var(--blue); }
      .sales-daily-plan { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }

      /* Batch 3 Moments v2 Rhythm, Ratio & Nurture Styles */
      .sales-moments-wrap { display: grid; gap: 14px; }
      .sales-moments-top {
        display: flex; align-items: center; justify-content: space-between; gap: 10px;
        padding-bottom: 10px; border-bottom: 1px solid var(--line); flex-wrap: wrap;
      }
      .sales-moments-top h2 { margin: 0; font-size: 15.5px; font-weight: 600; color: var(--ink); }
      .sales-slots-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
      .sales-slot-card {
        padding: 9px 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--surface);
        display: grid; gap: 3px;
      }
      .sales-slot-card[data-done="true"] { background: var(--green-soft); border-color: var(--green-stroke); }
      .sales-slot-time { display: flex; align-items: center; justify-content: space-between; font-size: 11px; color: var(--subtle); font-variant-numeric: tabular-nums; }
      .sales-slot-label { font-size: 12px; font-weight: 600; color: var(--heading); }
      .sales-col-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 7px; }
      .sales-col-btn {
        padding: 9px 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg);
        color: var(--heading); font: inherit; text-align: left; cursor: pointer; display: grid; gap: 2px;
      }
      .sales-col-btn:hover:not(:disabled) { background: var(--surface); border-color: var(--line-strong); }
      .sales-col-btn[aria-pressed="true"] { background: var(--blue-soft); border-color: var(--blue-stroke); color: var(--blue); }
      .sales-col-btn:disabled { opacity: 0.42; cursor: not-allowed; }
      .sales-col-btn strong { font-size: 12.5px; font-weight: 600; }
      .sales-col-btn small { font-size: 10.5px; color: var(--subtle); }
      .sales-nurture-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
        padding: 9px 12px; border-radius: 8px; background: var(--surface); border: 1px solid var(--line);
      }
      .sales-nurture-bar[data-active="true"] { background: var(--orange-soft); border-color: var(--orange-stroke); }
      .sales-ratio-bar { display: flex; gap: 2px; height: 7px; border-radius: 5px; overflow: hidden; background: var(--track); }

      /* Disclosures, Evidence & Events */
      .sales-disclosure { padding: 12px 0; border-top: 1px solid var(--line-soft); display: grid; gap: 10px; }
      .sales-disclosure summary { cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--heading); list-style: none; display: flex; align-items: center; justify-content: space-between; }
      .sales-disclosure summary::-webkit-details-marker { display: none; }
      .sales-disclosure summary::after { content: "▸"; color: var(--subtle); font-size: 12px; transition: transform 140ms ease; }
      .sales-disclosure[open] > summary::after { transform: rotate(90deg); }
      .sales-daily input[type="date"], .sales-daily select {
        height: 28px; padding: 0 9px; border-radius: 7px; border: 1px solid var(--line-strong);
        background: var(--bg); color: var(--ink); font: inherit; font-size: 12px;
      }
      .sales-v2-evidence { list-style: none; margin: 0; padding: 0; display: grid; gap: 7px; }
      .sales-v2-evidence li { padding: 8px 11px; border-radius: 8px; max-width: 88%; font-size: 12.5px; line-height: 1.5; display: grid; gap: 4px; }
      .sales-v2-evidence li[data-side="customer"] { background: var(--surface); border: 1px solid var(--line); justify-self: start; }
      .sales-v2-evidence li[data-side="sales"] { background: var(--blue-soft); border: 1px solid var(--blue-stroke); justify-self: end; }
      .sales-v2-evidence li p { margin: 0; white-space: pre-wrap; }
      .sales-v2-evidence li small { font-size: 10.5px; color: var(--subtle); }
      .sales-v2-recordings { display: grid; gap: 7px; padding: 10px 12px; border-radius: 8px; background: var(--surface); border: 1px solid var(--line); }
      .sales-v2-recording-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 12px; }
      .sales-v2-answer { display: grid; gap: 10px; }
      .sales-v2-text { margin: 0; font-size: 13px; line-height: 1.65; white-space: pre-wrap; color: var(--ink); }
      .sales-v2-draft-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .sales-v2-refs { margin: 0; padding-left: 16px; font-size: 11.5px; color: var(--muted); display: grid; gap: 3px; }
      .sales-v2-refs a { color: var(--blue); text-decoration: none; }
      .sales-v2-refs a:hover { text-decoration: underline; }
      .sales-v2-redline blockquote { margin: 0; padding: 8px 12px; border-radius: 6px; background: var(--bg); border-left: 2.5px solid var(--red); font-size: 12.5px; }
      .sales-shot-rows { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
      .sales-shot-row { padding: 10px; border-radius: 8px; background: var(--bg); border: 1px solid var(--line); display: grid; gap: 6px; }
      .sales-shot-row[data-missing="true"] { border-color: var(--orange-stroke); }
      .sales-shot-row-head { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
      .sales-events { list-style: none; margin: 0; padding: 0 0 0 14px; border-left: 1px solid var(--line); display: grid; gap: 10px; }
      .sales-events li { position: relative; padding: 0; font-size: 12.5px; display: grid; gap: 2px; line-height: 1.5; }
      .sales-events li::before {
        content: ""; position: absolute; left: -18px; top: 6px;
        width: 7px; height: 7px; border-radius: 50%; background: var(--line-strong); border: 2px solid var(--bg);
      }
      .sales-events li:first-child::before { background: var(--blue); }
      .sales-list-line { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--line-soft); font-size: 12px; flex-wrap: wrap; }
      .sales-list-line:last-child { border-bottom: 0; }

      /* ======================================================================
         Reports, Daily & Feishu Customer Master Workspace
         ====================================================================== */
      .sales-reports-subbar {
        padding: 10px 20px; background: var(--surface); border-bottom: 1px solid var(--line);
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
      }
      .sales-daily { padding: 18px 20px 36px; display: grid; gap: 16px; align-content: start; }
      .sales-daily-upload {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
        padding: 10px 14px; border-radius: 8px; background: var(--surface); border: 1px solid var(--line);
      }
      .sales-daily-table { overflow-x: auto; border: 1px solid var(--line); border-radius: var(--radius); background: var(--bg); }
      .sales-native table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
      .sales-native th {
        text-align: left; font-size: 11px; font-weight: 500; color: var(--subtle);
        background: var(--surface); padding: 8px 12px; border-bottom: 1px solid var(--line); white-space: nowrap;
      }
      .sales-native td { padding: 10px 12px; border-bottom: 1px solid var(--line-soft); font-variant-numeric: tabular-nums; }
      .sales-native tbody tr:last-child td, .sales-native tbody tr:last-child th { border-bottom: 0; }
      .sales-native tbody tr:hover td, .sales-native tbody tr:hover th { background: var(--surface); }
      .sales-native tfoot th, .sales-native tfoot td {
        border-top: 1px solid var(--line); border-bottom: 0; background: var(--surface); font-weight: 600;
      }
      .sales-stats {
        display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
        border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; background: var(--bg);
      }
      .sales-stat { padding: 14px 16px; border-left: 1px solid var(--line); display: grid; gap: 3px; }
      .sales-stat:first-child { border-left: 0; }
      .sales-stat span { font-size: 11.5px; color: var(--muted); }
      .sales-stat strong { font-size: 24px; font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: -0.025em; }
      .sales-stat small { font-size: 11px; color: var(--subtle); }

      /* Visual Reports Funnel Strip & Inline Cell Comparison Bars */
      .sales-report-funnel {
        padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--radius);
        background: var(--bg); display: grid; gap: 10px;
      }
      .sales-funnel-steps {
        display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px;
      }
      .sales-funnel-step {
        padding: 10px 12px; border-radius: 8px; background: var(--surface); border: 1px solid var(--line);
        display: grid; gap: 5px;
      }
      .sales-funnel-step-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11.5px; color: var(--muted); }
      .sales-funnel-step strong { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; color: var(--ink); }
      .sales-funnel-track { height: 5px; border-radius: 99px; background: var(--track); overflow: hidden; }
      .sales-funnel-fill { height: 100%; border-radius: 99px; background: var(--blue); transition: width 220ms ease; }
      .sales-funnel-fill[data-tone="green"] { background: var(--green); }
      .sales-funnel-fill[data-tone="purple"] { background: var(--purple); }
      .sales-funnel-fill[data-tone="orange"] { background: var(--orange); }
      .sales-cell-bar { display: grid; gap: 4px; min-width: 72px; }
      .sales-cell-bar-val { font-weight: 500; font-variant-numeric: tabular-nums; color: var(--ink); }
      .sales-cell-track { height: 4px; border-radius: 99px; background: var(--track); overflow: hidden; }
      .sales-cell-fill { height: 100%; border-radius: 99px; background: var(--blue); }
      .sales-cell-fill[data-tone="green"] { background: var(--green); }
      .sales-cell-fill[data-tone="purple"] { background: var(--purple); }
      .sales-cell-fill[data-tone="orange"] { background: var(--orange); }

      /* Clean Linear/iOS Toggle Switch for Slim Settings */
      .sales-switch-row {
        display: flex; align-items: center; justify-content: space-between; gap: 14px;
        padding: 9px 0; border-bottom: 1px solid var(--line-soft); cursor: pointer;
      }
      .sales-switch-row:last-child { border-bottom: 0; }
      .sales-switch-copy { display: grid; gap: 2px; min-width: 0; }
      .sales-switch-copy span { font-size: 12.5px; font-weight: 500; color: var(--ink); }
      .sales-switch-copy small { font-size: 11px; color: var(--subtle); }
      .sales-switch-input {
        appearance: none; -webkit-appearance: none; flex: none;
        width: 34px; height: 20px; border-radius: 99px; background: var(--line-strong);
        position: relative; cursor: pointer; transition: background 140ms ease; margin: 0;
      }
      .sales-switch-input::after {
        content: ""; position: absolute; top: 2px; left: 2px;
        width: 16px; height: 16px; border-radius: 50%; background: #ffffff;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2); transition: transform 140ms ease;
      }
      .sales-switch-input:checked { background: var(--blue); }
      .sales-switch-input:checked::after { transform: translateX(14px); }
      .sales-switch-input:disabled { opacity: 0.45; cursor: not-allowed; }
      .sales-sabc-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
      .sales-sabc-card {
        padding: 9px 11px; border-radius: 8px; background: var(--surface); border: 1px solid var(--line);
        display: grid; gap: 4px;
      }
      .sales-section-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .sales-section-title h3 { margin: 0; font-size: 13.5px; font-weight: 600; color: var(--heading); }
      .sales-sync-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
      .sales-sync-head h2 { margin: 0; font-size: 16px; font-weight: 600; }
      .sales-team-alert {
        display: flex; align-items: center; justify-content: space-between; gap: 10px;
        padding: 9px 12px; border-bottom: 1px solid var(--line-soft); font-size: 12.5px;
      }
      .sales-team-person { display: inline-flex; align-items: center; gap: 8px; }
      .sales-team-person small { display: block; font-size: 11px; color: var(--subtle); font-weight: 400; }
      .sales-deals { display: grid; gap: 10px; }
      .sales-deals h2 { margin: 0; font-size: 14px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
      .sales-deals h2 small { font-size: 11.5px; font-weight: 400; color: var(--subtle); }
      .sales-deal-card { padding: 12px 14px; border-radius: var(--radius); border: 1px solid var(--line); background: var(--surface); display: grid; gap: 8px; }
      .sales-deal-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .sales-deal-form { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
      .sales-deal-form label { display: grid; gap: 3px; font-size: 11px; color: var(--muted); }
      .sales-deal-form input { padding: 6px 8px; border-radius: 6px; border: 1px solid var(--line-strong); background: var(--bg); color: var(--ink); font: inherit; font-size: 12px; }
      .sales-deal-recent { padding: 10px 14px; border-radius: var(--radius); border: 1px solid var(--line); background: var(--bg); }
      .sales-deal-recent summary { cursor: pointer; font-size: 12.5px; font-weight: 600; color: var(--heading); }
      .sales-deal-recent ul { list-style: none; margin: 8px 0 0; padding: 0; display: grid; }
      .sales-deal-recent li { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 0; border-top: 1px solid var(--line-soft); font-size: 12.5px; }
      .sales-deal-recent li small { color: var(--subtle); margin-left: 6px; }
      .sales-facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 20px; margin: 0; padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--bg); }
      .sales-facts dt { font-size: 11px; color: var(--subtle); }
      .sales-facts dd { margin: 2px 0 0; font-size: 13px; color: var(--ink); }
      .sales-transfer-tally { margin: 0; display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px; color: var(--muted); }
      .sales-knowledge-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
      .sales-knowledge-grid section { padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--bg); display: grid; gap: 8px; align-content: start; }
      .sales-knowledge-grid h3 { margin: 0; font-size: 13px; font-weight: 600; }
      .sales-knowledge-grid ul { margin: 0; padding-left: 16px; display: grid; gap: 5px; font-size: 12.5px; }
      .sales-knowledge-grid a { color: var(--blue); text-decoration: none; }
      .sales-account-pills { display: flex; flex-wrap: wrap; gap: 6px; }

      /* ======================================================================
         Pure-White Attio Floating Overlay Modals & 4-Group Settings Center
         ====================================================================== */
      .sales-modal-box {
        border: 1px solid var(--line-strong); border-radius: 12px; padding: 18px 20px;
        width: min(760px, calc(100vw - 32px)); max-height: 88vh; overflow: auto;
        background: var(--glass-strong); color: var(--ink);
        box-shadow: 0 20px 56px rgba(17, 19, 24, 0.16);
        outline: none;
      }
      .sales-modal-box:focus { outline: none; }
      .sales-native[data-theme="dark"] .sales-modal-box { box-shadow: 0 24px 64px rgba(0, 0, 0, 0.52); }
      .sales-modal-box::backdrop { background: rgba(17, 19, 24, 0.28); }
      .sales-native[data-theme="dark"] .sales-modal-box::backdrop { background: rgba(0, 0, 0, 0.56); }
      .sales-modal-box[data-variant="settings"] { width: min(980px, calc(100vw - 36px)); height: min(720px, calc(100vh - 48px)); padding: 0; overflow: hidden; }
      .sales-modal-box[data-variant="cmdk"] { width: min(540px, calc(100vw - 32px)); padding: 12px; }

      .sales-set { display: grid; grid-template-columns: 208px minmax(0, 1fr); height: 100%; min-height: 520px; }
      .sales-set-nav {
        padding: 16px 10px; background: var(--surface); border-right: 1px solid var(--line);
        display: flex; flex-direction: column; gap: 2px; overflow-y: auto;
      }
      .sales-set-nav h2 { margin: 0 8px 8px; font-size: 14px; font-weight: 600; color: var(--ink); }
      .sales-set-group { font-size: 10.5px; font-weight: 600; color: var(--subtle); padding: 10px 8px 4px; letter-spacing: 0.04em; }
      .sales-set-item {
        display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 9px;
        border-radius: 7px; border: 0; background: transparent; color: var(--muted);
        font: inherit; font-size: 12.5px; font-weight: 500; cursor: pointer; text-align: left; text-decoration: none;
      }
      .sales-set-item:hover { background: var(--well-hover); color: var(--ink); }
      .sales-set-item[aria-current="page"] { background: var(--pill-active-bg); color: var(--ink); font-weight: 600; box-shadow: var(--pill-active-shadow); border: 1px solid var(--line); }
      .sales-set-badge { margin-left: auto; padding: 0 5px; height: 17px; border-radius: 5px; background: var(--orange-soft); color: var(--orange); font-size: 10.5px; display: inline-flex; align-items: center; }
      .sales-set-logout { margin-top: auto; color: var(--red); }
      .sales-set-main { padding: 20px 24px 28px; overflow-y: auto; display: grid; gap: 14px; align-content: start; background: var(--bg); }
      .sales-set-head { display: grid; gap: 4px; position: relative; padding-right: 34px; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
      .sales-set-close { position: absolute; right: 0; top: 0; }
      .sales-set-crumb { border: 0; background: transparent; color: var(--blue); font: inherit; font-size: 12px; padding: 0; cursor: pointer; justify-self: start; }
      .sales-set-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sales-set-title h1 { margin: 0; font-size: 17px; font-weight: 600; color: var(--ink); }
      .sales-set-head p { margin: 0; font-size: 12.5px; color: var(--muted); }
      .sales-set-stack { display: grid; gap: 12px; }
      .sales-set-card { padding: 14px 16px; border-radius: var(--radius); background: var(--surface); border: 1px solid var(--line); display: grid; gap: 10px; }
      .sales-set-card h3 { margin: 0; font-size: 13px; font-weight: 600; color: var(--heading); }
      .sales-set-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 12.5px; }
      .sales-set-row small { display: block; font-size: 11px; color: var(--subtle); }
      .sales-set-rows { list-style: none; margin: 0; padding: 0; display: grid; }
      .sales-set-rows li { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--line-soft); font-size: 12.5px; }
      .sales-set-rows li:last-child { border-bottom: 0; }
      .sales-set-list, .sales-set-grid { display: grid; gap: 8px; }
      .sales-set-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .sales-set-issue, .sales-set-ok {
        display: flex; align-items: center; gap: 10px; padding: 11px 13px; border-radius: 8px;
        border: 1px solid var(--line); background: var(--bg); color: var(--ink);
        font: inherit; cursor: pointer; text-align: left;
      }
      .sales-set-issue:hover, .sales-set-ok:hover { background: var(--surface); border-color: var(--line-strong); }
      .sales-set-issue-text { display: grid; gap: 2px; flex: 1; }
      .sales-set-issue-text small, .sales-set-ok small { font-size: 11px; color: var(--muted); }
      .sales-set-choices { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
      .sales-set-choice {
        padding: 11px 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg);
        color: var(--ink); font: inherit; text-align: left; display: grid; gap: 3px; cursor: pointer;
      }
      .sales-set-choice[aria-pressed="true"] { border-color: var(--blue-stroke); background: var(--blue-soft); }
      .sales-set-tech { padding: 10px 12px; border-radius: 8px; background: var(--surface); border: 1px solid var(--line); display: grid; gap: 8px; }
      .sales-set-savebar { display: flex; justify-content: flex-end; gap: 8px; }
      .sales-config-group { border: 1px solid var(--line); border-radius: var(--radius); padding: 14px 16px; margin: 0; display: grid; gap: 10px; background: var(--bg); }
      .sales-config-group legend { font-size: 12.5px; font-weight: 600; color: var(--heading); padding: 0 6px; }
      .sales-set-field { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
      .sales-set-input { padding: 7px 10px; border-radius: 7px; border: 1px solid var(--line-strong); background: var(--bg); color: var(--ink); font: inherit; font-size: 12.5px; }
      .sales-readonly { border: 0; padding: 0; margin: 0; }
      .sales-readonly-note { margin: 0 0 10px; padding: 8px 12px; border-radius: 7px; background: var(--orange-soft); color: var(--orange); font-size: 12px; }
      .sales-signal-row { display: grid; gap: 3px; padding: 8px 0; border-bottom: 1px solid var(--line-soft); }
      .sales-signal-head { display: flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 600; }

      /* Command Palette (Ctrl+K) */
      .sales-cmdk-list { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 2px; max-height: 360px; overflow-y: auto; }
      .sales-cmdk-item {
        width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px;
        padding: 8px 10px; border-radius: 7px; border: 0; background: transparent;
        color: var(--ink); font: inherit; font-size: 12.5px; cursor: pointer; text-align: left;
      }
      .sales-cmdk-item:hover, .sales-cmdk-item[data-active="true"] { background: var(--surface); }
      .sales-cmdk-foot {
        margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--line);
        display: flex; align-items: center; gap: 14px; font-size: 11px; color: var(--subtle);
      }

      /* Onboarding */
      .sales-onboarding { min-height: 70vh; display: grid; place-items: center; padding: 24px; background: var(--surface); }
      .sales-onboarding-inner {
        width: min(460px, 100%); padding: 26px; border-radius: 12px;
        background: var(--bg); border: 1px solid var(--line); display: grid; gap: 12px;
      }

      @media (max-width: 1020px) {
        .sales-todo-split { flex: none; grid-template-columns: 1fr; height: auto; max-height: none; overflow: visible; }
        .sales-todo-list-col { max-height: 360px; border-right: 0; border-bottom: 1px solid var(--line); }
        .sales-todo-detail-col { height: auto; overflow: visible; }
        .sales-3pane { grid-template-columns: 1fr; grid-template-rows: auto; height: auto; overflow: visible; }
        .sales-rail-pane { border-left: 0; border-top: 1px solid var(--line); height: auto; }
        .sales-setting-list, .sales-deal-form, .sales-slots-grid, .sales-col-grid, .sales-knowledge-grid, .sales-funnel-steps, .sales-sabc-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
      @media (max-width: 680px) {
        .sales-setting-list, .sales-deal-form, .sales-slots-grid, .sales-col-grid, .sales-knowledge-grid, .sales-funnel-steps, .sales-sabc-grid { grid-template-columns: 1fr; }
        .sales-setting-row:nth-child(2n):not(.is-full) { border-left: 0; }
      }
    `;
