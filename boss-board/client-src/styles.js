    const boardStyles = `
      /* Attio / Linear Modern Light Precision CRM — Full-Bleed Architectural Hairline Grid */
      .bb-root {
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
        --bb-cta-bg: #111318;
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
        min-height: 100dvh;
        overflow-y: auto;
        box-sizing: border-box;
        -webkit-font-smoothing: antialiased;
        font-feature-settings: "cv02", "cv03", "cv04", "cv11";
      }

      /* Optional Clean Neutral Charcoal Dark Mode (Zero Neon Glow, Zero Muddy Blue-Purple) */
      .bb-root[data-theme="dark"] {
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
        --bb-cta-bg: #f3f4f6;
        --bb-cta-fg: #0b0c0e;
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
      .bb-num { font-variant-numeric: tabular-nums; }

      /* Full-bleed architectural canvas — blends seamlessly next to Harness left sidebar */
      .bb-shell {
        width: 100%;
        min-height: 100%;
        display: flex;
        flex-direction: column;
        background: var(--bb-bg);
      }

      /* Single-Row 48px Attio Sticky Command Topbar */
      .bb-topbar {
        position: sticky;
        top: 0;
        z-index: 25;
        min-height: 48px;
        padding: 0 20px;
        background: var(--bb-bg);
        border-bottom: 1px solid var(--bb-line);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .bb-top-left {
        display: flex;
        align-items: center;
        gap: 14px;
        min-width: 0;
        flex-wrap: wrap;
      }
      .bb-brand-bars { display: inline-flex; align-items: flex-end; justify-content: center; gap: 2px; width: 24px; height: 24px; padding-bottom: 6px; margin-right: 8px; vertical-align: middle; border-radius: 6px; background: var(--bb-text); }
      .bb-brand-bars i { width: 2px; height: 10px; background: var(--bb-bg); border-radius: 2px; }
      .bb-brand-bars i:nth-child(2) { height: 14px; }
      .bb-brand-bars i:nth-child(3) { height: 7px; }
      .bb-brand-title {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        font-size: 13.5px;
        font-weight: 600;
        color: var(--bb-text);
        letter-spacing: -0.015em;
        white-space: nowrap;
      }
      .bb-vdiv {
        width: 1px;
        height: 16px;
        background: var(--bb-line);
        flex: none;
      }
      .bb-dept-nav {
        display: flex;
        align-items: center;
        gap: 2px;
        flex-wrap: wrap;
      }
      .bb-dept-tab {
        position: relative;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 48px;
        padding: 0 10px;
        border: 0;
        background: transparent;
        color: var(--bb-muted);
        font: inherit;
        font-size: 12.5px;
        font-weight: 500;
        cursor: pointer;
        transition: color 120ms ease;
        white-space: nowrap;
      }
      .bb-dept-tab:hover { color: var(--bb-text); }
      .bb-dept-tab[aria-selected="true"] {
        color: var(--bb-text);
        font-weight: 600;
      }
      .bb-dept-tab[aria-selected="true"]::after {
        content: "";
        position: absolute;
        left: 10px;
        right: 10px;
        bottom: 0;
        height: 2px;
        border-radius: 2px 2px 0 0;
        background: var(--bb-text);
      }
      .bb-dept-tab[data-unconfigured="true"] { opacity: 0.45; }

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

      .bb-progress { height: 2px; background: transparent; overflow: hidden; }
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
      .bb-pill[data-tone="green"] { background: var(--bb-green-fill); color: var(--bb-green); border-color: var(--bb-green-stroke); }
      .bb-pill[data-tone="orange"] { background: var(--bb-orange-fill); color: var(--bb-orange); border-color: var(--bb-orange-stroke); }
      .bb-pill[data-tone="red"] { background: var(--bb-red-fill); color: var(--bb-red); border-color: var(--bb-red-stroke); }
      .bb-pill[data-tone="blue"] { background: var(--bb-blue-fill); color: var(--bb-blue); border-color: var(--bb-blue-stroke); }
      .bb-pill[data-tone="purple"] { background: var(--bb-purple-fill); color: var(--bb-purple); border-color: var(--bb-purple-stroke); }
      .bb-pill[data-grade="S"] { background: var(--bb-gold-fill); color: var(--bb-gold); border-color: var(--bb-gold-stroke); font-weight: 600; }
      .bb-pill[data-grade="A"] { background: var(--bb-red-fill); color: var(--bb-coral); border-color: var(--bb-red-stroke); font-weight: 600; }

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
      .bb-kpi-val small { font-size: 12.5px; font-weight: 500; color: var(--bb-subtle); letter-spacing: 0; }
      .bb-kpi-arrow { font-size: 16px; color: var(--bb-subtle); font-weight: 400; margin: 0 1px; }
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
      .bb-kpi-bar-wrap {
        margin-top: 2px;
        width: 100%;
        max-width: 128px;
        height: 4px;
        border-radius: 999px;
        background: var(--bb-track);
        overflow: hidden;
      }
      .bb-kpi-bar-fill { height: 100%; border-radius: 999px; background: var(--bb-green); transition: width 320ms ease; }
      .bb-kpi-bar-fill[data-tone="orange"] { background: var(--bb-orange); }
      .bb-kpi-bar-fill[data-tone="red"] { background: var(--bb-red); }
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
        grid-template-columns: 82px minmax(0, 1fr) 58px;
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
      .bb-funnel-conv {
        text-align: right;
        font-size: 11px;
        color: var(--bb-subtle);
        white-space: nowrap;
      }
      .bb-funnel-conv[data-bottleneck="true"] {
        color: var(--bb-orange);
        font-weight: 600;
      }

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

      .bb-micro-bar { display: inline-flex; align-items: center; gap: 7px; font-size: 12px; color: var(--bb-muted); }
      .bb-micro-track { display: block; width: 44px; height: 4px; border-radius: 999px; background: var(--bb-track); overflow: hidden; flex: none; }
      .bb-micro-fill { display: block; height: 100%; border-radius: 999px; background: var(--bb-blue); }
      .bb-micro-fill[data-tone="green"] { background: var(--bb-green); }
      .bb-micro-fill[data-tone="orange"] { background: var(--bb-orange); }
      .bb-micro-fill[data-tone="red"] { background: var(--bb-red); }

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
      .bb-pill-btn { cursor: pointer; font-family: inherit; transition: opacity 120ms ease; }
      .bb-pill-btn:hover { opacity: 0.82; }
      .bb-row-clickable { cursor: pointer; transition: background 110ms ease; }
      .bb-row-clickable.is-selected td { background: var(--bb-blue-fill); }
      .bb-row-clickable.is-selected td:first-child { box-shadow: inset 2.5px 0 0 var(--bb-blue); }
      .bb-comm-cell { display: grid; gap: 3px; min-width: 60px; }
      .bb-comm-track { display: block; height: 3px; border-radius: 99px; background: var(--bb-track); overflow: hidden; }
      .bb-comm-fill { display: block; height: 100%; border-radius: 99px; background: var(--bb-blue); }
      .bb-comm-fill[data-tone="green"] { background: var(--bb-green); }
      .bb-comm-fill[data-tone="orange"] { background: var(--bb-orange); }
      .bb-person-scope-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 6px 10px; border-radius: 7px; font-size: 12px; color: var(--bb-blue);
        background: var(--bb-blue-fill); border: 1px solid var(--bb-blue-stroke);
      }

      @media (max-width: 1060px) {
        .bb-kpi-band { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .bb-kpi-cell:nth-child(3) { border-left: 0; }
        .bb-kpi-cell:nth-child(3), .bb-kpi-cell:nth-child(4) { border-top: 1px solid var(--bb-line); }
        .bb-row-analytics, .bb-row-exec, .bb-bento-2 { grid-template-columns: 1fr; }
        .bb-pane + .bb-pane { border-left: 0; border-top: 1px solid var(--bb-line); }
        .bb-stage-legend { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      }
      @media (max-width: 640px) {
        .bb-topbar { padding: 8px 14px; }
        .bb-dept-tab { height: 34px; }
        .bb-kpi-band { grid-template-columns: 1fr; }
        .bb-kpi-cell { border-left: 0; border-top: 1px solid var(--bb-line); }
        .bb-kpi-cell:first-child { border-top: 0; }
        .bb-diverge-head, .bb-diverge-row { grid-template-columns: 84px minmax(0, 1fr) 10px minmax(0, 1fr); }
      }
    `;
