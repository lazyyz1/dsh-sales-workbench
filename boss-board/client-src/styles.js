    const boardStyles = `
      .bb-root {
        --bb-bg: var(--dsw-alias-bg-base, light-dark(#f6f7f9, #111317));
        --bb-surface: var(--dsw-alias-bg-layer-1, light-dark(#ffffff, #191c22));
        --bb-surface-2: var(--dsw-alias-bg-layer-2, light-dark(#f8f9fb, #20242c));
        --bb-ink: var(--dsw-alias-label-primary, light-dark(#0f1115, #f2f4f8));
        --bb-muted: var(--dsw-alias-label-secondary, light-dark(#5b626d, #a0a8b6));
        --bb-subtle: var(--dsw-alias-label-tertiary, light-dark(#868e9a, #717987));
        --bb-line: var(--dsw-alias-border-l2, light-dark(rgba(15, 17, 21, 0.09), rgba(255, 255, 255, 0.10)));
        --bb-line-strong: var(--dsw-alias-border-l3, light-dark(rgba(15, 17, 21, 0.16), rgba(255, 255, 255, 0.18)));
        --bb-hover: var(--dsw-alias-interactive-bg-hover, light-dark(rgba(38, 49, 72, 0.055), rgba(255, 255, 255, 0.07)));
        --bb-brand: light-dark(#2f66e0, #7ca6ff);
        --bb-brand-soft: light-dark(rgba(47, 102, 224, 0.10), rgba(124, 166, 255, 0.16));
        --bb-green: light-dark(#1b7f3c, #5bd48a);
        --bb-green-soft: light-dark(rgba(27, 127, 60, 0.11), rgba(91, 212, 138, 0.16));
        --bb-orange: light-dark(#b35900, #f6ad55);
        --bb-orange-soft: light-dark(rgba(230, 126, 0, 0.12), rgba(246, 173, 85, 0.16));
        --bb-red: light-dark(#c92a2a, #ff8787);
        --bb-red-soft: light-dark(rgba(201, 42, 42, 0.11), rgba(255, 135, 135, 0.16));
        --bb-purple: light-dark(#5b4bc4, #a5b4fc);
        --bb-purple-soft: light-dark(rgba(91, 75, 196, 0.11), rgba(165, 180, 252, 0.16));
        --bb-gold: light-dark(#9a5b00, #fbbf24);
        --bb-gold-soft: light-dark(rgba(245, 158, 11, 0.15), rgba(251, 191, 36, 0.18));
        --bb-coral: light-dark(#c42b3a, #ff7b86);
        --bb-coral-soft: light-dark(rgba(239, 68, 68, 0.12), rgba(255, 123, 134, 0.18));
        --bb-shadow: light-dark(0 1px 2px rgba(15, 17, 21, 0.04), 0 1px 3px rgba(0, 0, 0, 0.28));
        --bb-shadow-pop: light-dark(0 12px 32px rgba(15, 17, 21, 0.12), 0 14px 36px rgba(0, 0, 0, 0.48));
        min-height: 100%;
        background: var(--bb-bg);
        color: var(--bb-ink);
        font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        box-sizing: border-box;
      }
      .bb-root *, .bb-root *::before, .bb-root *::after { box-sizing: border-box; }
      .bb-root button, .bb-root input { font: inherit; color: inherit; }
      .bb-root button { cursor: pointer; }
      .bb-num { font-variant-numeric: tabular-nums; }

      .bb-shell {
        max-width: 1280px;
        margin: 0 auto;
        padding: 20px 26px 44px;
        display: grid;
        gap: 16px;
      }

      /* Top sticky command header */
      .bb-topbar {
        position: sticky;
        top: 0;
        z-index: 12;
        background: color-mix(in srgb, var(--bb-bg) 88%, transparent);
        backdrop-filter: blur(12px);
        margin: -20px -26px 0;
        padding: 16px 26px 12px;
        border-bottom: 1px solid var(--bb-line);
        display: grid;
        gap: 12px;
      }
      .bb-topbar-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .bb-title-group {
        display: flex;
        align-items: baseline;
        flex-wrap: wrap;
        gap: 10px;
      }
      .bb-title-group h1 {
        margin: 0;
        font-size: 20px;
        font-weight: 600;
        letter-spacing: -0.01em;
      }
      .bb-meta-line {
        font-size: 12.5px;
        color: var(--bb-muted);
      }
      .bb-controls {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
      }

      /* Apple Segmented Control */
      .bb-seg {
        display: inline-flex;
        padding: 3px;
        border-radius: 10px;
        background: var(--bb-hover);
        border: 1px solid var(--bb-line);
        gap: 2px;
      }
      .bb-seg button {
        height: 28px;
        padding: 0 12px;
        border: 0;
        border-radius: 7px;
        background: transparent;
        color: var(--bb-muted);
        font-size: 13px;
        font-weight: 500;
        transition: background 140ms ease, color 140ms ease, box-shadow 140ms ease;
      }
      .bb-seg button:hover { color: var(--bb-ink); }
      .bb-seg button[aria-pressed="true"] {
        background: var(--bb-surface);
        color: var(--bb-ink);
        box-shadow: var(--bb-shadow);
      }

      .bb-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 32px;
        padding: 0 11px;
        border-radius: 9px;
        border: 1px solid var(--bb-line);
        background: var(--bb-surface);
        color: var(--bb-ink);
        font-size: 12.5px;
        font-weight: 500;
        transition: background 140ms ease, border-color 140ms ease;
      }
      .bb-btn:hover { background: var(--bb-hover); border-color: var(--bb-line-strong); }
      .bb-btn:disabled { opacity: 0.55; cursor: not-allowed; }
      .bb-btn-ghost {
        background: transparent;
        border-color: transparent;
        color: var(--bb-muted);
      }
      .bb-btn-ghost:hover { background: var(--bb-hover); color: var(--bb-ink); border-color: transparent; }
      .bb-btn-link {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 4px 8px;
        border-radius: 7px;
        border: 0;
        background: transparent;
        color: var(--bb-brand);
        font-size: 12.5px;
        font-weight: 500;
      }
      .bb-btn-link:hover { background: var(--bb-brand-soft); }

      /* Department Switcher Bar */
      .bb-dept-nav {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
      }
      .bb-dept-tab {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        height: 34px;
        padding: 0 12px;
        border-radius: 10px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--bb-muted);
        font-size: 13px;
        font-weight: 500;
        transition: all 140ms ease;
      }
      .bb-dept-tab:hover { background: var(--bb-hover); color: var(--bb-ink); }
      .bb-dept-tab[aria-selected="true"] {
        background: var(--bb-surface);
        color: var(--bb-ink);
        border-color: var(--bb-line);
        box-shadow: var(--bb-shadow);
      }
      .bb-dept-tab[data-unconfigured="true"] { color: var(--bb-subtle); }
      .bb-dept-sep {
        width: 1px;
        height: 18px;
        background: var(--bb-line);
        margin: 0 4px;
      }

      /* Status dot & semantic pills */
      .bb-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        flex: none;
        background: var(--bb-subtle);
      }
      .bb-dot[data-tone="green"] { background: var(--bb-green); }
      .bb-dot[data-tone="orange"] { background: var(--bb-orange); }
      .bb-dot[data-tone="red"] { background: var(--bb-red); }
      .bb-dot[data-tone="blue"] { background: var(--bb-brand); }
      .bb-dot[data-tone="purple"] { background: var(--bb-purple); }

      .bb-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 500;
        background: var(--bb-hover);
        color: var(--bb-muted);
        white-space: nowrap;
      }
      .bb-pill[data-tone="green"] { background: var(--bb-green-soft); color: var(--bb-green); }
      .bb-pill[data-tone="orange"] { background: var(--bb-orange-soft); color: var(--bb-orange); }
      .bb-pill[data-tone="red"] { background: var(--bb-red-soft); color: var(--bb-red); }
      .bb-pill[data-tone="blue"] { background: var(--bb-brand-soft); color: var(--bb-brand); }
      .bb-pill[data-tone="purple"] { background: var(--bb-purple-soft); color: var(--bb-purple); }
      .bb-pill[data-grade="S"] { background: var(--bb-gold-soft); color: var(--bb-gold); font-weight: 600; }
      .bb-pill[data-grade="A"] { background: var(--bb-coral-soft); color: var(--bb-coral); font-weight: 600; }

      /* Smooth loading hairline (no flash to blank) */
      .bb-progress {
        height: 2px;
        border-radius: 2px;
        overflow: hidden;
        background: transparent;
        margin-top: -12px;
      }
      .bb-progress[data-loading="true"] {
        background: var(--bb-brand-soft);
      }
      .bb-progress[data-loading="true"]::after {
        content: "";
        display: block;
        width: 38%;
        height: 100%;
        background: var(--bb-brand);
        animation: bb-slide 1.1s ease-in-out infinite;
      }
      @keyframes bb-slide {
        0% { transform: translateX(-110%); }
        100% { transform: translateX(300%); }
      }
      .bb-spin { animation: bb-rotate 0.8s linear infinite; }
      @keyframes bb-rotate { to { transform: rotate(360deg); } }

      .bb-body {
        display: grid;
        gap: 16px;
        transition: opacity 160ms ease;
      }
      .bb-body[data-refreshing="true"] { opacity: 0.68; }

      /* Cards */
      .bb-card {
        background: var(--bb-surface);
        border: 1px solid var(--bb-line);
        border-radius: 16px;
        padding: 18px 20px;
        box-shadow: var(--bb-shadow);
        display: grid;
        gap: 14px;
        align-content: start;
      }
      .bb-card-dashed {
        border-style: dashed;
        box-shadow: none;
        background: color-mix(in srgb, var(--bb-surface) 70%, transparent);
      }
      .bb-card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
      }
      .bb-card-title {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .bb-card-title h2, .bb-card-title h3 {
        margin: 0;
        font-size: 15px;
        font-weight: 600;
      }
      .bb-icon-tile {
        width: 32px;
        height: 32px;
        border-radius: 9px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--bb-brand-soft);
        color: var(--bb-brand);
        flex: none;
      }
      .bb-icon-tile[data-tone="green"] { background: var(--bb-green-soft); color: var(--bb-green); }
      .bb-icon-tile[data-tone="orange"] { background: var(--bb-orange-soft); color: var(--bb-orange); }
      .bb-icon-tile[data-tone="red"] { background: var(--bb-red-soft); color: var(--bb-red); }
      .bb-icon-tile[data-tone="purple"] { background: var(--bb-purple-soft); color: var(--bb-purple); }
      .bb-icon-tile[data-tone="gold"] { background: var(--bb-gold-soft); color: var(--bb-gold); }
      .bb-icon-tile[data-tone="muted"] { background: var(--bb-hover); color: var(--bb-muted); }

      /* Layer 1: 4 Hero KPI Cards */
      .bb-kpi-grid {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 12px;
      }
      .bb-kpi {
        background: var(--bb-surface);
        border: 1px solid var(--bb-line);
        border-radius: 16px;
        padding: 16px 18px;
        box-shadow: var(--bb-shadow);
        display: grid;
        gap: 8px;
        align-content: space-between;
      }
      .bb-kpi-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .bb-kpi-label {
        font-size: 12.5px;
        font-weight: 500;
        color: var(--bb-muted);
      }
      .bb-kpi-value {
        font-size: 26px;
        font-weight: 650;
        line-height: 1.15;
        letter-spacing: -0.02em;
        display: flex;
        align-items: baseline;
        gap: 4px;
      }
      .bb-kpi-unit {
        font-size: 13px;
        font-weight: 500;
        color: var(--bb-muted);
      }
      .bb-kpi-foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        flex-wrap: wrap;
        font-size: 12px;
        color: var(--bb-subtle);
      }

      /* Asymmetric 2-column grids */
      .bb-split-62 {
        display: grid;
        grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
        gap: 16px;
        align-items: stretch;
      }
      .bb-split-64 {
        display: grid;
        grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr);
        gap: 16px;
        align-items: start;
      }
      .bb-bento-2 {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(380px, 1fr));
        gap: 16px;
      }

      /* Visual 6-stage Funnel */
      .bb-funnel {
        display: grid;
        gap: 10px;
      }
      .bb-funnel-row {
        display: grid;
        grid-template-columns: 82px minmax(0, 1fr) 74px;
        align-items: center;
        gap: 12px;
      }
      .bb-funnel-name {
        font-size: 13px;
        font-weight: 500;
        color: var(--bb-ink);
        white-space: nowrap;
      }
      .bb-funnel-track {
        height: 28px;
        border-radius: 8px;
        background: var(--bb-surface-2);
        border: 1px solid var(--bb-line);
        overflow: hidden;
        position: relative;
        display: flex;
        align-items: center;
      }
      .bb-funnel-bar {
        height: 100%;
        border-radius: 7px;
        background: linear-gradient(90deg, var(--bb-brand), color-mix(in srgb, var(--bb-brand) 68%, var(--bb-purple)));
        transition: width 320ms cubic-bezier(0.22, 1, 0.36, 1);
        min-width: 4px;
      }
      .bb-funnel-bar[data-stage="4"], .bb-funnel-bar[data-stage="5"] {
        background: linear-gradient(90deg, var(--bb-green), color-mix(in srgb, var(--bb-green) 72%, #22c55e));
      }
      .bb-funnel-rate {
        position: absolute;
        right: 9px;
        font-size: 11.5px;
        font-weight: 500;
        color: var(--bb-muted);
      }
      .bb-funnel-val {
        text-align: right;
        font-size: 15px;
        font-weight: 600;
        color: var(--bb-ink);
      }
      .bb-funnel-val small {
        font-size: 11.5px;
        font-weight: 400;
        color: var(--bb-subtle);
        margin-left: 2px;
      }

      /* Filter chips */
      .bb-chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .bb-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 26px;
        padding: 0 9px;
        border-radius: 999px;
        border: 1px solid var(--bb-line);
        background: transparent;
        color: var(--bb-muted);
        font-size: 12px;
        font-weight: 500;
      }
      .bb-chip:hover { background: var(--bb-hover); color: var(--bb-ink); }
      .bb-chip[aria-pressed="true"] {
        background: var(--bb-ink);
        color: var(--bb-surface);
        border-color: var(--bb-ink);
      }

      /* Alert list & Focus watchlist */
      .bb-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 6px;
        max-height: 330px;
        overflow-y: auto;
      }
      .bb-list-row {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 9px 11px;
        border-radius: 11px;
        background: var(--bb-surface-2);
        border: 1px solid transparent;
        transition: border-color 140ms ease, background 140ms ease;
      }
      .bb-list-row:hover { border-color: var(--bb-line-strong); }
      .bb-list-row.is-handled { opacity: 0.62; }
      .bb-list-row.is-handled .bb-list-title { text-decoration: line-through; color: var(--bb-ink-muted); }
      .bb-check-btn {
        flex: none;
        width: 20px;
        height: 20px;
        padding: 0;
        border-radius: 6px;
        border: 1.5px solid var(--bb-line-strong, #cbd5e1);
        background: var(--bb-surface, #fff);
        color: transparent;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: all 140ms ease;
      }
      .bb-check-btn:hover { border-color: #16a34a; background: #f0fdf4; color: #16a34a; }
      .bb-check-btn[aria-checked="true"] { border-color: #16a34a; background: #16a34a; color: #fff; }
      .bb-check-btn:disabled { opacity: 0.5; cursor: default; }
      .bb-list-main {
        flex: 1;
        min-width: 0;
        display: grid;
        gap: 2px;
      }
      .bb-list-title {
        font-size: 13px;
        font-weight: 500;
        color: var(--bb-ink);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .bb-list-sub {
        font-size: 11.5px;
        color: var(--bb-subtle);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .bb-focus-btn {
        width: 100%;
        text-align: left;
        border: 1px solid transparent;
        background: var(--bb-surface-2);
        border-radius: 11px;
        padding: 9px 11px;
        display: flex;
        align-items: center;
        gap: 10px;
        transition: border-color 140ms ease, background 140ms ease;
      }
      .bb-focus-btn:hover { border-color: var(--bb-brand); background: var(--bb-surface); }

      /* Healthy empty banner */
      .bb-empty-ok {
        padding: 18px 16px;
        border-radius: 12px;
        background: var(--bb-green-soft);
        color: var(--bb-green);
        font-size: 13px;
        font-weight: 500;
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .bb-empty-muted {
        padding: 20px 16px;
        border-radius: 12px;
        background: var(--bb-surface-2);
        color: var(--bb-muted);
        font-size: 13px;
        text-align: center;
      }

      /* Team performance table */
      .bb-toolbar {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .bb-search {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 30px;
        padding: 0 10px;
        border-radius: 8px;
        border: 1px solid var(--bb-line);
        background: var(--bb-surface-2);
        color: var(--bb-muted);
      }
      .bb-search input {
        border: 0;
        outline: 0;
        background: transparent;
        width: 120px;
        font-size: 12.5px;
        color: var(--bb-ink);
      }
      .bb-table-wrap { overflow-x: auto; }
      .bb-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 13px;
      }
      .bb-table th {
        text-align: left;
        font-size: 11.5px;
        font-weight: 500;
        color: var(--bb-subtle);
        padding: 8px 10px;
        border-bottom: 1px solid var(--bb-line);
        white-space: nowrap;
      }
      .bb-table td {
        padding: 10px;
        border-bottom: 1px solid var(--bb-line);
        vertical-align: middle;
        white-space: nowrap;
      }
      .bb-table tbody tr:last-child td { border-bottom: 0; }
      .bb-table tbody tr:hover td { background: var(--bb-surface-2); }
      .bb-person-cell {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-weight: 500;
      }
      .bb-avatar {
        width: 26px;
        height: 26px;
        border-radius: 8px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        font-weight: 600;
        flex: none;
      }
      .bb-avatar[data-tone="0"] { background: light-dark(#e8f0fe, rgba(124,166,255,.2)); color: light-dark(#2457c5, #93b8ff); }
      .bb-avatar[data-tone="1"] { background: light-dark(#e6f6ec, rgba(91,212,138,.2)); color: light-dark(#1b7f3c, #6ee7a0); }
      .bb-avatar[data-tone="2"] { background: light-dark(#fef3e2, rgba(246,173,85,.2)); color: light-dark(#b35900, #fbbf24); }
      .bb-avatar[data-tone="3"] { background: light-dark(#eeecfe, rgba(165,180,252,.2)); color: light-dark(#5b4bc4, #c4b5fd); }
      .bb-avatar[data-tone="4"] { background: light-dark(#fdeced, rgba(255,135,135,.2)); color: light-dark(#c42b3a, #fda4af); }

      /* Mini metric grid inside overview bento & fallback */
      .bb-mini-metrics {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
        gap: 10px;
      }
      .bb-mini-stat {
        padding: 11px 12px;
        border-radius: 12px;
        background: var(--bb-surface-2);
        display: grid;
        gap: 3px;
      }
      .bb-mini-stat span { font-size: 11.5px; color: var(--bb-muted); }
      .bb-mini-stat strong { font-size: 18px; font-weight: 600; }
      .bb-mini-stat small { font-size: 11px; color: var(--bb-subtle); }

      /* Modal drawer for Department Health */
      .bb-modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 90;
        background: rgba(10, 12, 16, 0.42);
        backdrop-filter: blur(4px);
        display: grid;
        place-items: center;
        padding: 20px;
      }
      .bb-modal {
        width: min(100%, 580px);
        max-height: 82vh;
        overflow-y: auto;
        background: var(--bb-surface);
        border: 1px solid var(--bb-line);
        border-radius: 18px;
        padding: 20px 22px;
        box-shadow: var(--bb-shadow-pop);
        display: grid;
        gap: 14px;
      }
      .bb-health-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 14px;
        border-radius: 12px;
        background: var(--bb-surface-2);
        border: 1px solid var(--bb-line);
      }

      /* Code snippet hint inside unconfigured department card */
      .bb-code {
        margin: 0;
        padding: 12px 14px;
        border-radius: 10px;
        background: var(--bb-surface-2);
        border: 1px solid var(--bb-line);
        font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        color: var(--bb-muted);
        overflow-x: auto;
      }

      /* Access-denied / login-required centered empty state */
      .bb-access-gate {
        max-width: 480px;
        width: 100%;
        margin: 64px auto;
        padding: 36px 32px;
        border-radius: 18px;
        background: var(--bb-surface);
        border: 1px solid var(--bb-line);
        box-shadow: var(--bb-shadow);
        text-align: center;
        display: grid;
        justify-items: center;
        gap: 12px;
      }
      .bb-access-icon {
        width: 52px;
        height: 52px;
        border-radius: 14px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--bb-orange-soft);
        color: var(--bb-orange);
      }
      .bb-access-icon[data-tone="blue"] {
        background: var(--bb-brand-soft);
        color: var(--bb-brand);
      }
      .bb-access-gate h2 {
        margin: 4px 0 0;
        font-size: 19px;
        font-weight: 600;
        color: var(--bb-ink);
      }
      .bb-access-desc {
        margin: 0;
        font-size: 13.5px;
        line-height: 1.6;
        color: var(--bb-muted);
      }
      .bb-access-tips {
        width: 100%;
        margin: 6px 0 2px;
        padding: 12px 16px 12px 30px;
        border-radius: 12px;
        background: var(--bb-surface-2);
        border: 1px solid var(--bb-line);
        text-align: left;
        font-size: 12.5px;
        line-height: 1.65;
        color: var(--bb-muted);
        display: grid;
        gap: 4px;
      }
      .bb-access-actions {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 10px;
        margin-top: 8px;
      }
      .bb-btn-primary {
        background: var(--bb-ink);
        color: var(--bb-surface);
        border-color: var(--bb-ink);
        text-decoration: none;
      }
      .bb-btn-primary:hover {
        background: color-mix(in srgb, var(--bb-ink) 86%, var(--bb-surface));
        border-color: color-mix(in srgb, var(--bb-ink) 86%, var(--bb-surface));
      }

      @media (max-width: 1040px) {
        .bb-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .bb-split-62, .bb-split-64 { grid-template-columns: 1fr; }
      }
      @media (max-width: 640px) {
        .bb-shell { padding: 14px 14px 32px; }
        .bb-topbar { margin: -14px -14px 0; padding: 12px 14px 10px; }
        .bb-kpi-grid { grid-template-columns: 1fr; }
      }
          /* 雷达提醒最多两行，完整内容放在鼠标悬停提示里 */
      .bb-root .bb-list-title.bb-alert-text { white-space: normal; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-height: 1.5; }
    `;
