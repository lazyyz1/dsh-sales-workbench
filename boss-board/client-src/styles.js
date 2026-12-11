    const boardStyles = `
      /* Apple Liquid Glass Design Spec — Strict Subtraction, Neutral Charcoal, Zero Neon Glow */
      .bb-root {
        --bb-bg: #090a0c;
        --bb-top-light: radial-gradient(60% 200px at 50% 0%, rgba(255, 255, 255, 0.035), transparent);
        --bb-card: #111215;
        --bb-card-hover: #16181c;
        --bb-well: rgba(255, 255, 255, 0.025);
        --bb-well-hover: rgba(255, 255, 255, 0.06);
        --bb-glass-ctrl: rgba(255, 255, 255, 0.08);
        --bb-glass-ctrl-sheen: inset 0 1px 0 rgba(255, 255, 255, 0.16);
        --bb-text: #f5f5f7;
        --bb-heading: #d1d1d6;
        --bb-muted: #86868b;
        --bb-subtle: #6e6e73;
        --bb-line: rgba(255, 255, 255, 0.06);
        --bb-line-soft: rgba(255, 255, 255, 0.045);
        --bb-line-strong: rgba(255, 255, 255, 0.11);
        --bb-track: rgba(255, 255, 255, 0.08);
        --bb-sheen: inset 0 1px 0 rgba(255, 255, 255, 0.08);
        --bb-shadow: none;
        --bb-cta-bg: #f5f5f7;
        --bb-cta-fg: #090a0c;
        --bb-blue: #64d2ff;
        --bb-blue-fill: rgba(100, 210, 255, 0.14);
        --bb-blue-stroke: rgba(100, 210, 255, 0.28);
        --bb-green: #32d74b;
        --bb-green-fill: rgba(50, 215, 75, 0.14);
        --bb-green-stroke: rgba(50, 215, 75, 0.28);
        --bb-orange: #ff9f0a;
        --bb-orange-fill: rgba(255, 159, 10, 0.14);
        --bb-orange-stroke: rgba(255, 159, 10, 0.28);
        --bb-red: #ff453a;
        --bb-red-fill: rgba(255, 69, 58, 0.14);
        --bb-red-stroke: rgba(255, 69, 58, 0.28);
        --bb-purple: #bf5af2;
        --bb-purple-fill: rgba(191, 90, 242, 0.14);
        --bb-purple-stroke: rgba(191, 90, 242, 0.28);
        --bb-gold: #ffd60a;
        --bb-gold-fill: rgba(255, 214, 10, 0.14);
        --bb-gold-stroke: rgba(255, 214, 10, 0.28);
        --bb-coral: #ff375f;
        --bb-radius: 16px;
        --bb-radius-sm: 10px;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        color: var(--bb-text);
        background-color: var(--bb-bg);
        background-image: var(--bb-top-light);
        background-repeat: no-repeat;
        height: 100%;
        min-height: 100dvh;
        overflow-y: auto;
        box-sizing: border-box;
        -webkit-font-smoothing: antialiased;
      }

      /* Clean Apple Light Mode (Rule 6: zero dark-mode glow leaks) */
      .bb-root[data-theme="light"] {
        --bb-bg: #f5f6f8;
        --bb-top-light: none;
        --bb-card: #ffffff;
        --bb-card-hover: #fafbfc;
        --bb-well: rgba(0, 0, 0, 0.025);
        --bb-well-hover: rgba(0, 0, 0, 0.05);
        --bb-glass-ctrl: rgba(255, 255, 255, 0.78);
        --bb-glass-ctrl-sheen: inset 0 1px 0 rgba(255, 255, 255, 0.96);
        --bb-text: #1d1d1f;
        --bb-heading: #1d1d1f;
        --bb-muted: #6e6e73;
        --bb-subtle: #86868b;
        --bb-line: rgba(0, 0, 0, 0.06);
        --bb-line-soft: rgba(0, 0, 0, 0.045);
        --bb-line-strong: rgba(0, 0, 0, 0.11);
        --bb-track: rgba(0, 0, 0, 0.07);
        --bb-sheen: none;
        --bb-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
        --bb-cta-bg: #1d1d1f;
        --bb-cta-fg: #ffffff;
        --bb-blue: #0071e3;
        --bb-blue-fill: rgba(0, 113, 227, 0.10);
        --bb-blue-stroke: rgba(0, 113, 227, 0.24);
        --bb-green: #248a3d;
        --bb-green-fill: rgba(36, 138, 61, 0.10);
        --bb-green-stroke: rgba(36, 138, 61, 0.24);
        --bb-orange: #c96400;
        --bb-orange-fill: rgba(201, 100, 0, 0.10);
        --bb-orange-stroke: rgba(201, 100, 0, 0.24);
        --bb-red: #d70015;
        --bb-red-fill: rgba(215, 0, 21, 0.10);
        --bb-red-stroke: rgba(215, 0, 21, 0.24);
        --bb-purple: #8944ab;
        --bb-purple-fill: rgba(137, 68, 171, 0.10);
        --bb-purple-stroke: rgba(137, 68, 171, 0.24);
        --bb-gold: #9a6700;
        --bb-gold-fill: rgba(154, 103, 0, 0.10);
        --bb-gold-stroke: rgba(154, 103, 0, 0.24);
        --bb-coral: #d70015;
      }

      .bb-root *, .bb-root *::before, .bb-root *::after { box-sizing: border-box; }
      .bb-num { font-variant-numeric: tabular-nums; }

      .bb-shell {
        max-width: 1320px;
        margin: 0 auto;
        padding: 18px 24px 48px;
        display: grid;
        gap: 14px;
      }

      /* Top Command Bar — Clean flat bar, Liquid Glass ONLY on interactive capsules */
      .bb-topbar {
        position: sticky;
        top: 0;
        z-index: 20;
        padding: 12px 16px;
        border-radius: var(--bb-radius);
        background: var(--bb-card);
        border: 1px solid var(--bb-line);
        box-shadow: var(--bb-sheen), var(--bb-shadow);
        display: grid;
        gap: 10px;
      }
      .bb-topbar-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .bb-title-group { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
      .bb-title-group h1 { margin: 0; font-size: 17px; font-weight: 600; letter-spacing: -0.02em; color: var(--bb-text); }
      .bb-meta-line { font-size: 12px; color: var(--bb-muted); line-height: 1.45; }
      .bb-controls { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

      /* TRUE Liquid Glass Control Layer: Period Switcher & Tab Capsules */
      .bb-seg {
        display: inline-flex;
        padding: 3px;
        border-radius: 999px;
        background: var(--bb-glass-ctrl);
        border: 1px solid var(--bb-line);
        box-shadow: var(--bb-glass-ctrl-sheen);
        backdrop-filter: blur(16px) saturate(140%);
        -webkit-backdrop-filter: blur(16px) saturate(140%);
        gap: 2px;
      }
      .bb-seg button {
        border: 0;
        background: transparent;
        color: var(--bb-muted);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        height: 26px;
        padding: 0 12px;
        border-radius: 999px;
        cursor: pointer;
        transition: background 140ms ease, color 140ms ease;
      }
      .bb-seg button:hover { color: var(--bb-text); }
      .bb-seg button[aria-pressed="true"] {
        background: var(--bb-cta-bg);
        color: var(--bb-cta-fg);
        font-weight: 600;
      }

      /* Secondary Department Navigation */
      .bb-dept-nav { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .bb-dept-tab {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 28px;
        padding: 0 11px;
        border-radius: 999px;
        border: 1px solid transparent;
        background: transparent;
        color: var(--bb-muted);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: all 140ms ease;
      }
      .bb-dept-tab:hover { color: var(--bb-text); background: var(--bb-well-hover); }
      .bb-dept-tab[aria-selected="true"] {
        background: var(--bb-glass-ctrl);
        border-color: var(--bb-line-strong);
        box-shadow: var(--bb-glass-ctrl-sheen);
        backdrop-filter: blur(16px) saturate(140%);
        -webkit-backdrop-filter: blur(16px) saturate(140%);
        color: var(--bb-text);
        font-weight: 600;
      }
      .bb-dept-tab[data-unconfigured="true"] { opacity: 0.48; }
      .bb-dept-sep { width: 1px; height: 14px; background: var(--bb-line); margin: 0 2px; }

      /* Clean Buttons */
      .bb-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        height: 30px;
        padding: 0 12px;
        border-radius: 999px;
        border: 1px solid var(--bb-line);
        background: var(--bb-glass-ctrl);
        box-shadow: var(--bb-glass-ctrl-sheen);
        backdrop-filter: blur(16px) saturate(140%);
        -webkit-backdrop-filter: blur(16px) saturate(140%);
        color: var(--bb-text);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        text-decoration: none;
        cursor: pointer;
        transition: background 140ms ease, border-color 140ms ease;
      }
      .bb-btn:hover:not(:disabled) { background: var(--bb-well-hover); border-color: var(--bb-line-strong); }
      .bb-btn:disabled { opacity: 0.45; cursor: not-allowed; }
      .bb-btn-primary {
        background: var(--bb-cta-bg);
        color: var(--bb-cta-fg);
        border-color: transparent;
        box-shadow: none;
        backdrop-filter: none;
        font-weight: 600;
        padding: 0 14px;
      }
      .bb-btn-primary:hover:not(:disabled) { opacity: 0.88; background: var(--bb-cta-bg); }
      .bb-btn-ghost { background: transparent; border-color: transparent; box-shadow: none; backdrop-filter: none; padding: 0 7px; }
      .bb-btn-link {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border: 0;
        background: transparent;
        color: var(--bb-blue);
        font: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        padding: 4px 6px;
        border-radius: 6px;
        white-space: nowrap;
      }
      .bb-btn-link:hover { background: var(--bb-blue-fill); }
      .bb-spin { animation: bb-spin 0.9s linear infinite; }
      @keyframes bb-spin { to { transform: rotate(360deg); } }

      .bb-progress { height: 2px; border-radius: 999px; overflow: hidden; background: transparent; margin-top: -10px; }
      .bb-progress[data-loading="true"] {
        background: linear-gradient(90deg, transparent, var(--bb-blue), transparent);
        background-size: 40% 100%;
        animation: bb-slide 1.1s ease-in-out infinite;
      }
      @keyframes bb-slide { from { background-position: -40% 0; } to { background-position: 140% 0; } }

      .bb-body { display: grid; gap: 14px; transition: opacity 160ms ease; }
      .bb-body[data-refreshing="true"] { opacity: 0.72; }

      /* Single-Layer Dark Inset Content Card (Rule 1: NO backdrop-filter, NO neon shadow) */
      .bb-card {
        background: var(--bb-card);
        border: 1px solid var(--bb-line);
        border-radius: var(--bb-radius);
        padding: 18px 20px;
        box-shadow: var(--bb-sheen), var(--bb-shadow);
        display: grid;
        gap: 14px;
        align-content: start;
        min-width: 0;
        overflow: hidden;
      }
      .bb-card-dashed { border-style: dashed; border-color: var(--bb-line-strong); }
      .bb-card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
      .bb-card-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .bb-card-title h2, .bb-card-title h3 { margin: 0; font-size: 14px; font-weight: 600; color: var(--bb-heading); letter-spacing: -0.01em; }

      /* Subtle Status Dots & Restrained 22px Badges (Rule 3: 14% fill + 28% stroke, ZERO glow) */
      .bb-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--bb-subtle); display: inline-block; flex: none; }
      .bb-dot[data-tone="green"] { background: var(--bb-green); }
      .bb-dot[data-tone="orange"] { background: var(--bb-orange); }
      .bb-dot[data-tone="red"] { background: var(--bb-red); }
      .bb-dot[data-tone="blue"] { background: var(--bb-blue); }
      .bb-dot[data-tone="purple"] { background: var(--bb-purple); }

      .bb-pill {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 22px;
        padding: 0 8px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 500;
        background: var(--bb-well);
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

      .bb-icon-tile {
        width: 24px;
        height: 24px;
        border-radius: 6px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        background: var(--bb-well);
        color: var(--bb-muted);
        flex: none;
      }
      .bb-icon-tile[data-tone="green"] { background: var(--bb-green-fill); color: var(--bb-green); }
      .bb-icon-tile[data-tone="orange"] { background: var(--bb-orange-fill); color: var(--bb-orange); }
      .bb-icon-tile[data-tone="red"] { background: var(--bb-red-fill); color: var(--bb-red); }
      .bb-icon-tile[data-tone="purple"] { background: var(--bb-purple-fill); color: var(--bb-purple); }
      .bb-icon-tile[data-tone="gold"] { background: var(--bb-gold-fill); color: var(--bb-gold); }

      /* Rule 4: Top 4 Bento Cards — Balanced "Left-Numbers / Right-Vector-Ring" Horizontal Layout */
      .bb-bento-rings {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 12px;
      }
      .bb-ring-tile {
        padding: 16px 18px;
        border-radius: var(--bb-radius);
        background: var(--bb-card);
        border: 1px solid var(--bb-line);
        box-shadow: var(--bb-sheen), var(--bb-shadow);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        min-height: 118px;
      }
      .bb-ring-left {
        display: grid;
        gap: 6px;
        min-width: 0;
        align-content: space-between;
        height: 100%;
      }
      .bb-ring-title-row {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: nowrap;
        white-space: nowrap;
      }
      .bb-ring-title {
        font-size: 12.5px;
        font-weight: 500;
        color: var(--bb-muted);
      }
      .bb-ring-big {
        font-size: 30px;
        font-weight: 600;
        line-height: 1.08;
        letter-spacing: -0.025em;
        color: var(--bb-text);
        display: flex;
        align-items: baseline;
        gap: 5px;
      }
      .bb-ring-big small { font-size: 13px; font-weight: 500; color: var(--bb-muted); letter-spacing: 0; }
      .bb-ring-legend {
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 12px;
        color: var(--bb-subtle);
        white-space: nowrap;
      }
      .bb-ring-legend span { display: inline-flex; align-items: center; gap: 5px; }
      .bb-ring-right {
        flex: none;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        justify-content: center;
        gap: 6px;
      }
      .bb-ring-wrap {
        width: 80px;
        height: 80px;
        position: relative;
        display: grid;
        place-items: center;
      }
      .bb-ring-wrap svg { display: block; }
      /* Rule 3: Sharp Apple Watch Vector Strokes, ZERO drop-shadow */
      .bb-ring-arc { transition: stroke-dashoffset 420ms cubic-bezier(.22,1,.36,1); }
      .bb-ring-arc[data-tone="green"] { stroke: var(--bb-green); }
      .bb-ring-arc[data-tone="blue"] { stroke: var(--bb-blue); }
      .bb-ring-arc[data-tone="orange"] { stroke: var(--bb-orange); }
      .bb-ring-arc[data-tone="red"] { stroke: var(--bb-red); }
      .bb-ring-center-icon { color: var(--bb-subtle); display: flex; }

      /* Row 2: Benchmark Borderless 4-Col KPI Strip (Rule 2 Reference Density) */
      .bb-kpi-strip {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        padding: 16px 20px;
        border-radius: var(--bb-radius);
        background: var(--bb-card);
        border: 1px solid var(--bb-line);
        box-shadow: var(--bb-sheen), var(--bb-shadow);
      }
      .bb-kpi-cell { display: grid; gap: 5px; padding: 2px 20px; border-left: 1px solid var(--bb-line-soft); }
      .bb-kpi-cell:first-child { border-left: 0; padding-left: 2px; }
      .bb-kpi-cell:last-child { padding-right: 2px; }
      .bb-kpi-eyebrow { font-size: 12px; color: var(--bb-muted); display: flex; align-items: center; justify-content: space-between; }
      .bb-kpi-big { font-size: 28px; font-weight: 600; letter-spacing: -0.025em; color: var(--bb-text); display: flex; align-items: baseline; gap: 5px; }
      .bb-kpi-big[data-tone="red"] { color: var(--bb-red); }
      .bb-kpi-big[data-tone="orange"] { color: var(--bb-orange); }
      .bb-kpi-big[data-tone="green"] { color: var(--bb-green); }
      .bb-kpi-unit { font-size: 12px; font-weight: 500; color: var(--bb-muted); }
      .bb-kpi-sub { font-size: 11.5px; color: var(--bb-subtle); }

      /* Layouts */
      .bb-split-58 { display: grid; grid-template-columns: minmax(0, 1.32fr) minmax(0, 1fr); gap: 14px; align-items: stretch; }
      .bb-split-65 { display: grid; grid-template-columns: minmax(0, 1.85fr) minmax(0, 1fr); gap: 14px; align-items: start; }
      .bb-stack { display: grid; gap: 14px; align-content: start; }
      .bb-bento-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }

      /* V2 Period Flow Funnel — Matching 18% tint + 42% crisp border (ZERO glow) */
      .bb-funnel { display: grid; gap: 10px; }
      .bb-funnel-row { display: grid; grid-template-columns: 74px minmax(0, 1fr) 64px; align-items: center; gap: 12px; }
      .bb-funnel-name { font-size: 12.5px; color: var(--bb-muted); }
      .bb-funnel-track {
        position: relative;
        height: 28px;
        border-radius: 8px;
        background: var(--bb-well);
        overflow: hidden;
        display: flex;
        align-items: center;
      }
      .bb-funnel-bar {
        height: 100%;
        border-radius: 8px;
        transition: width 360ms cubic-bezier(.22,1,.36,1);
      }
      .bb-funnel-bar[data-stage="0"] { background: rgba(100, 210, 255, 0.18); border: 1px solid rgba(100, 210, 255, 0.42); }
      .bb-funnel-bar[data-stage="1"] { background: rgba(191, 90, 242, 0.18); border: 1px solid rgba(191, 90, 242, 0.42); }
      .bb-funnel-bar[data-stage="2"] { background: rgba(255, 159, 10, 0.18); border: 1px solid rgba(255, 159, 10, 0.42); }
      .bb-funnel-bar[data-stage="3"] { background: rgba(50, 215, 75, 0.18); border: 1px solid rgba(50, 215, 75, 0.42); }
      .bb-root[data-theme="light"] .bb-funnel-bar[data-stage="0"] { background: rgba(0, 113, 227, 0.14); border-color: rgba(0, 113, 227, 0.36); }
      .bb-root[data-theme="light"] .bb-funnel-bar[data-stage="1"] { background: rgba(137, 68, 171, 0.14); border-color: rgba(137, 68, 171, 0.36); }
      .bb-root[data-theme="light"] .bb-funnel-bar[data-stage="2"] { background: rgba(201, 100, 0, 0.14); border-color: rgba(201, 100, 0, 0.36); }
      .bb-root[data-theme="light"] .bb-funnel-bar[data-stage="3"] { background: rgba(36, 138, 61, 0.14); border-color: rgba(36, 138, 61, 0.36); }
      .bb-funnel-rate { position: absolute; right: 10px; font-size: 11px; font-weight: 500; color: var(--bb-muted); }
      .bb-funnel-val { text-align: right; font-size: 14px; font-weight: 600; color: var(--bb-text); }
      .bb-funnel-val small { font-size: 11px; font-weight: 400; color: var(--bb-subtle); margin-left: 2px; }

      /* Rule 3: 34px Translucent Gem Segmented Bar (18% fill + 1px 42% crisp stroke, 4px gap, 8px radius, ZERO outer box) */
      .bb-prop-bar {
        display: flex;
        gap: 4px;
        height: 34px;
        min-width: 0;
        overflow: hidden;
      }
      .bb-prop-seg {
        min-width: 0;
        border-radius: 8px;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0 6px;
        font-size: 11px;
        font-weight: 600;
        color: #f5f5f7;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        transition: flex 320ms ease;
      }
      .bb-root[data-theme="light"] .bb-prop-seg { color: #1d1d1f; }
      .bb-prop-seg[data-tone="blue"] { background: rgba(100, 210, 255, 0.18); border: 1px solid rgba(100, 210, 255, 0.42); }
      .bb-prop-seg[data-tone="amber"] { background: rgba(255, 159, 10, 0.18); border: 1px solid rgba(255, 159, 10, 0.42); }
      .bb-prop-seg[data-tone="purple"] { background: rgba(191, 90, 242, 0.18); border: 1px solid rgba(191, 90, 242, 0.42); }
      .bb-prop-seg[data-tone="cyan"] { background: rgba(90, 200, 250, 0.18); border: 1px solid rgba(90, 200, 250, 0.42); }
      .bb-prop-seg[data-tone="green"] { background: rgba(50, 215, 75, 0.18); border: 1px solid rgba(50, 215, 75, 0.42); }
      .bb-prop-seg[data-tone="gold"] { background: rgba(255, 214, 10, 0.18); border: 1px solid rgba(255, 214, 10, 0.42); }
      .bb-prop-seg[data-tone="coral"] { background: rgba(255, 55, 95, 0.18); border: 1px solid rgba(255, 55, 95, 0.42); }

      /* Rule 2: Flattened 5-Col Stage Data Strip (NO inner boxes, ONLY 1px 0.05 vertical hairlines!) */
      .bb-stage-legend {
        display: grid;
        grid-template-columns: repeat(5, minmax(0, 1fr));
        padding-top: 4px;
      }
      .bb-stage-cell {
        padding: 4px 10px;
        border-left: 1px solid var(--bb-line-soft);
        display: grid;
        gap: 4px;
      }
      .bb-stage-cell:first-child { border-left: 0; padding-left: 2px; }
      .bb-stage-cell span { font-size: 11px; color: var(--bb-muted); display: flex; align-items: center; gap: 5px; }
      .bb-stage-cell strong { font-size: 19px; font-weight: 600; color: var(--bb-text); letter-spacing: -0.02em; }
      /* Rule 2: Flattened Archive Footer — Top 1px hairline ONLY, NO rounded inner box */
      .bb-closed-strip {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding-top: 12px;
        border-top: 1px solid var(--bb-line-soft);
        font-size: 12px;
        color: var(--bb-muted);
      }

      /* Rule 2: Flattened Team Spectrum Summary — NO inner rounded box, ONLY bottom 1px hairline */
      .bb-spectrum-row {
        display: grid;
        grid-template-columns: 108px minmax(0, 1fr) 96px;
        align-items: center;
        gap: 16px;
        padding: 4px 2px 14px;
        border-bottom: 1px solid var(--bb-line);
      }
      .bb-spectrum-stat { display: grid; gap: 3px; }
      .bb-spectrum-stat span { font-size: 11px; color: var(--bb-subtle); }
      .bb-spectrum-stat strong { font-size: 22px; font-weight: 600; color: var(--bb-text); letter-spacing: -0.02em; }
      .bb-spectrum-bars {
        display: flex;
        align-items: flex-end;
        gap: 8px;
        height: 54px;
        padding: 4px 0 0;
      }
      .bb-mbar-col {
        flex: 1;
        min-width: 12px;
        height: 100%;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: flex-end;
        gap: 5px;
      }
      .bb-mbar {
        width: 100%;
        max-width: 16px;
        min-height: 4px;
        border-radius: 4px 4px 2px 2px;
        background: rgba(255, 255, 255, 0.22);
        transition: height 300ms ease;
      }
      .bb-root[data-theme="light"] .bb-mbar { background: rgba(0, 0, 0, 0.14); }
      .bb-mbar[data-peak="true"] { background: #f5f5f7; }
      .bb-root[data-theme="light"] .bb-mbar[data-peak="true"] { background: #1d1d1f; }
      .bb-mbar[data-risk="true"] { background: var(--bb-orange); }
      .bb-mbar-lbl {
        font-size: 10.5px;
        color: var(--bb-subtle);
        max-width: 78px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      /* Chips, Search & Toolbar */
      .bb-chips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .bb-chip {
        height: 25px;
        padding: 0 10px;
        border-radius: 999px;
        border: 1px solid var(--bb-line);
        background: transparent;
        color: var(--bb-muted);
        font: inherit;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: all 130ms ease;
      }
      .bb-chip:hover { color: var(--bb-text); border-color: var(--bb-line-strong); }
      .bb-chip[aria-pressed="true"] { background: var(--bb-cta-bg); color: var(--bb-cta-fg); border-color: transparent; font-weight: 600; }
      .bb-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .bb-search {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 29px;
        padding: 0 10px;
        border-radius: 999px;
        background: var(--bb-well);
        border: 1px solid var(--bb-line);
        color: var(--bb-subtle);
      }
      .bb-search input { border: 0; outline: 0; background: transparent; color: var(--bb-text); font: inherit; font-size: 12px; width: 126px; }

      /* Rule 2: Flattened Matrix Table — Hairline Rows ONLY (rgba 0.04), Zero Outer Box */
      .bb-table-wrap { overflow-x: auto; }
      .bb-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
      .bb-table th { text-align: left; font-size: 11px; font-weight: 500; color: var(--bb-subtle); padding: 6px 8px 10px; border-bottom: 1px solid var(--bb-line); white-space: nowrap; }
      .bb-table td { padding: 11px 8px; border-bottom: 1px solid var(--bb-line-soft); vertical-align: middle; white-space: nowrap; color: var(--bb-text); }
      .bb-table tbody tr:last-child td { border-bottom: 0; }
      .bb-table tbody tr:hover td { background: var(--bb-well); }
      .bb-person-cell { display: inline-flex; align-items: center; gap: 8px; font-weight: 600; }
      .bb-avatar { width: 26px; height: 26px; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 600; flex: none; }
      .bb-avatar[data-tone="0"] { background: var(--bb-blue-fill); color: var(--bb-blue); }
      .bb-avatar[data-tone="1"] { background: var(--bb-green-fill); color: var(--bb-green); }
      .bb-avatar[data-tone="2"] { background: var(--bb-purple-fill); color: var(--bb-purple); }
      .bb-avatar[data-tone="3"] { background: var(--bb-orange-fill); color: var(--bb-orange); }
      .bb-avatar[data-tone="4"] { background: var(--bb-red-fill); color: var(--bb-coral); }

      .bb-micro-bar { display: inline-flex; align-items: center; gap: 7px; }
      .bb-micro-track { width: 48px; height: 4px; border-radius: 999px; background: var(--bb-track); overflow: hidden; }
      .bb-micro-fill { height: 100%; border-radius: 999px; background: var(--bb-green); }
      .bb-micro-fill[data-tone="orange"] { background: var(--bb-orange); }
      .bb-micro-fill[data-tone="red"] { background: var(--bb-red); }

      /* Rule 2: Flattened Lists (Radar & S/A Wall) — Hairline Separators, NO Nested Card Boxes */
      .bb-list { list-style: none; margin: 0; padding: 0; display: grid; }
      .bb-list-row {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 11px 2px;
        border-bottom: 1px solid var(--bb-line-soft);
      }
      .bb-list-row:last-child { border-bottom: 0; padding-bottom: 2px; }
      .bb-list-row.is-handled { opacity: 0.48; }
      .bb-list-main { display: grid; gap: 2px; min-width: 0; flex: 1; }
      .bb-list-title { font-size: 13px; font-weight: 500; color: var(--bb-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .bb-alert-text { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-height: 1.45; }
      .bb-list-sub { font-size: 11.5px; color: var(--bb-subtle); }
      .bb-check-btn {
        width: 18px; height: 18px; border-radius: 999px;
        border: 1.5px solid var(--bb-line-strong);
        background: transparent; color: transparent;
        display: inline-flex; align-items: center; justify-content: center;
        padding: 0; cursor: pointer; flex: none;
      }
      .bb-check-btn:hover { border-color: var(--bb-green); }
      .bb-check-btn[aria-checked="true"] { background: var(--bb-green); border-color: var(--bb-green); color: #090a0c; }

      .bb-focus-btn {
        width: 100%;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 10px 4px;
        border: 0;
        border-bottom: 1px solid var(--bb-line-soft);
        background: transparent;
        color: var(--bb-text);
        font: inherit;
        text-align: left;
        cursor: pointer;
        border-radius: 6px;
        transition: background 120ms ease;
      }
      .bb-list li:last-child .bb-focus-btn { border-bottom: 0; }
      .bb-focus-btn:hover { background: var(--bb-well); }

      /* Rule 2: Restrained Inset Green Strip (ZERO glow) & Borderless Empty State */
      .bb-empty-ok {
        display: flex; align-items: center; gap: 8px; padding: 11px 14px; border-radius: 10px;
        background: rgba(50, 215, 75, 0.08); color: var(--bb-green); border: 1px solid rgba(50, 215, 75, 0.16);
        font-size: 12.5px; font-weight: 500;
      }
      .bb-empty-muted { padding: 18px 8px; text-align: center; font-size: 12.5px; color: var(--bb-subtle); }

      /* Overview & Fallback */
      .bb-mini-metrics { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
      .bb-mini-stat { padding: 6px 0; border-top: 1px solid var(--bb-line-soft); display: grid; gap: 3px; }
      .bb-mini-stat span { font-size: 11.5px; color: var(--bb-muted); }
      .bb-mini-stat strong { font-size: 19px; font-weight: 600; color: var(--bb-text); letter-spacing: -0.02em; }
      .bb-mini-stat small { font-size: 11px; color: var(--bb-subtle); }
      .bb-code { margin: 0; padding: 12px 14px; border-radius: 10px; background: var(--bb-well); border: 1px solid var(--bb-line); font-size: 12px; line-height: 1.55; overflow-x: auto; color: var(--bb-muted); }

      /* Access Gate */
      .bb-access-gate {
        max-width: 460px; margin: 64px auto; padding: 32px 28px; border-radius: var(--bb-radius);
        background: var(--bb-card); border: 1px solid var(--bb-line); box-shadow: var(--bb-sheen), var(--bb-shadow);
        text-align: center; display: grid; justify-items: center; gap: 12px;
      }
      .bb-access-icon { width: 48px; height: 48px; border-radius: 12px; display: inline-flex; align-items: center; justify-content: center; }
      .bb-access-icon[data-tone="orange"] { background: var(--bb-orange-fill); color: var(--bb-orange); }
      .bb-access-icon[data-tone="blue"] { background: var(--bb-blue-fill); color: var(--bb-blue); }
      .bb-access-gate h2 { margin: 4px 0 0; font-size: 18px; font-weight: 600; }
      .bb-access-desc { margin: 0; font-size: 13px; color: var(--bb-muted); line-height: 1.6; }
      .bb-access-tips { width: 100%; margin: 4px 0; padding: 10px 14px 10px 26px; border-radius: 10px; background: var(--bb-well); text-align: left; font-size: 12px; color: var(--bb-muted); display: grid; gap: 4px; }
      .bb-access-actions { display: flex; gap: 10px; flex-wrap: wrap; justify-content: center; margin-top: 6px; }

      /* Modals & Right-Sliding Read-Only Drawer */
      .bb-modal-backdrop, .bb-drawer-backdrop {
        position: fixed; inset: 0; z-index: 60;
        background: rgba(0, 0, 0, 0.56);
        backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);
        display: flex;
      }
      .bb-modal-backdrop { align-items: center; justify-content: center; padding: 20px; }
      .bb-modal {
        width: min(560px, 100%); max-height: 85vh; overflow-y: auto; padding: 20px 22px; border-radius: var(--bb-radius);
        background: var(--bb-card); border: 1px solid var(--bb-line-strong);
        box-shadow: var(--bb-sheen), 0 24px 60px rgba(0, 0, 0, 0.45); display: grid; gap: 14px;
      }
      .bb-health-item { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 2px; border-bottom: 1px solid var(--bb-line-soft); }
      .bb-health-item:last-child { border-bottom: 0; }
      .bb-drawer-backdrop { justify-content: flex-end; }
      .bb-drawer {
        width: min(520px, 94vw); height: 100%; overflow-y: auto; padding: 20px 22px 32px;
        background: var(--bb-card); border-left: 1px solid var(--bb-line-strong);
        box-shadow: -16px 0 48px rgba(0, 0, 0, 0.42);
        display: grid; gap: 16px; align-content: start;
      }
      .bb-drawer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; padding-bottom: 12px; border-bottom: 1px solid var(--bb-line); }
      .bb-drawer-head h3 { margin: 0; font-size: 16px; font-weight: 600; }
      .bb-drawer-section { padding-top: 12px; border-top: 1px solid var(--bb-line-soft); display: grid; gap: 10px; }
      .bb-drawer-section:first-of-type { border-top: 0; padding-top: 0; }
      .bb-drawer-section h4 { margin: 0; font-size: 11.5px; font-weight: 600; color: var(--bb-muted); }
      .bb-portrait-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; }
      .bb-portrait-cell { display: grid; gap: 2px; }
      .bb-portrait-cell small { font-size: 11px; color: var(--bb-subtle); }
      .bb-portrait-cell strong { font-size: 13px; font-weight: 500; }
      .bb-drawer-img { width: 100%; max-height: 360px; object-fit: contain; border-radius: 10px; background: #000; }
      .bb-drawer-bubbles { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
      .bb-drawer-bubble { padding: 9px 12px; border-radius: 10px; font-size: 12.5px; line-height: 1.5; display: grid; gap: 4px; max-width: 90%; }
      .bb-drawer-bubble[data-side="incoming"] { background: var(--bb-well); border: 1px solid var(--bb-line); justify-self: start; }
      .bb-drawer-bubble[data-side="outgoing"] { background: var(--bb-blue-fill); border: 1px solid var(--bb-blue-stroke); justify-self: end; }
      .bb-drawer-bubble small { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11px; color: var(--bb-subtle); }

      @media (max-width: 1120px) {
        .bb-bento-rings, .bb-kpi-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .bb-kpi-cell:nth-child(3) { border-left: 0; padding-left: 2px; }
        .bb-split-58, .bb-split-65, .bb-bento-2 { grid-template-columns: 1fr; }
        .bb-stage-legend { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      }
      @media (max-width: 640px) {
        .bb-shell { padding: 12px 12px 32px; }
        .bb-bento-rings, .bb-kpi-strip, .bb-spectrum-row { grid-template-columns: 1fr; }
      }
    `;
