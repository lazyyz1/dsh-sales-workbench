(() => {
const bundle = {
  id: 'dsh-boss-board',
  factory(require, options) {
    const standaloneMode = options?.standalone === true;
    const { createElement: h, Component, Fragment, useEffect, useMemo, useRef, useState } = require('react');
    const panelId = 'boss-board';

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

    const iconPaths = {
      dashboard: 'M3.5 3.5h7v7h-7zM13.5 3.5h7v7h-7zM3.5 13.5h7v7h-7zM13.5 13.5h7v7h-7z',
      sales: 'M4 19V10M10 19V5M16 19v-7M22 19H2',
      hr: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a3.5 3.5 0 0 1 0 6.74',
      am: 'M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.5-7 10-7 10z',
      production: 'M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM10 9.5l5 2.5-5 2.5v-5z',
      overview: 'M3 5h8v6H3zM13 5h8v4h-8zM13 11h8v8h-8zM3 13h8v6H3z',
      refresh: 'M20 11a8 8 0 1 0 2 5.3M20 4v7h-7',
      plug: 'M9 3.5v5M15 3.5v5M6.5 8.5h11V12a5.5 5.5 0 0 1-11 0zM12 17.5v3',
      alert: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18.2A2 2 0 0 0 3.5 21h17a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z',
      check: 'M20 6 9 17l-5-5',
      clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
      wallet: 'M4 7.5h15.5v11H4zM4 7.5l11-3v3M16 13h.5',
      zap: 'M13 3 5 13.5h6L10 21l8-10.5h-6z',
      target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12 12.5v-1',
      arrowUpRight: 'M7 17 17 7M9 7h8v8',
      search: 'M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0zm3 9-4-4',
      chevronRight: 'M9 6l6 6-6 6',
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

    const avatarTone = name => {
      let hash = 0;
      for (const ch of String(name || '')) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
      return hash % 5;
    };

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

    const deptIconName = id => ({ sales: 'sales', hr: 'hr', am: 'am', production: 'production' })[id] || 'overview';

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
      if (!nextAt) return { text: '待安排', tone: '' };
      const day = String(nextAt).slice(0, 10);
      if (day < todayStr) return { text: '已逾期 · ' + day.slice(5), tone: 'red' };
      if (day === todayStr) return { text: '今日待跟', tone: 'orange' };
      return { text: day.slice(5), tone: 'blue' };
    }

    // Rule 4: Compact Horizontal "Left-Numbers / Right-Vector-Ring" Bento Card (Zero Neon Glow)
    function RingGaugeTile({ pct, innerPct, tone = 'green', innerTone = 'blue', title, badge, badgeTone, footLeft, footRight, centerIcon = 'check' }) {
      const outer = Math.max(0, Math.min(100, Math.round(pct)));
      const inner = innerPct == null ? Math.max(8, Math.min(100, Math.round(outer * 0.78))) : Math.max(0, Math.min(100, Math.round(innerPct)));
      const r1 = 33;
      const c1 = 2 * Math.PI * r1;
      const r2 = 22.5;
      const c2 = 2 * Math.PI * r2;
      return h('div', { className: 'bb-ring-tile' },
        h('div', { className: 'bb-ring-left' },
          h('div', { className: 'bb-ring-title-row' },
            h('span', { className: 'bb-ring-title' }, title),
            badge && h('span', { className: 'bb-pill', 'data-tone': badgeTone || undefined }, badge)),
          h('div', { className: 'bb-ring-big bb-num' }, outer + '%'),
          h('div', { className: 'bb-ring-legend bb-num' },
            footLeft && h('span', null, h('span', { className: 'bb-dot', 'data-tone': tone }), footLeft),
            footRight && h('span', null, h('span', { className: 'bb-dot', 'data-tone': innerTone }), footRight))),
        h('div', { className: 'bb-ring-right' },
          h('div', { className: 'bb-ring-wrap' },
            h('svg', { width: 80, height: 80, viewBox: '0 0 80 80', 'aria-hidden': true },
              h('circle', { cx: 40, cy: 40, r: r1, fill: 'none', stroke: 'var(--bb-track)', strokeWidth: 7 }),
              h('circle', { cx: 40, cy: 40, r: r2, fill: 'none', stroke: 'var(--bb-track)', strokeWidth: 5.5 }),
              h('circle', {
                cx: 40, cy: 40, r: r1, fill: 'none', strokeWidth: 7, strokeLinecap: 'round',
                className: 'bb-ring-arc', 'data-tone': tone,
                strokeDasharray: c1.toFixed(1), strokeDashoffset: (c1 * (1 - outer / 100)).toFixed(1),
                transform: 'rotate(-90 40 40)',
              }),
              h('circle', {
                cx: 40, cy: 40, r: r2, fill: 'none', strokeWidth: 5.5, strokeLinecap: 'round',
                className: 'bb-ring-arc', 'data-tone': innerTone,
                strokeDasharray: c2.toFixed(1), strokeDashoffset: (c2 * (1 - inner / 100)).toFixed(1),
                transform: 'rotate(-90 40 40)',
              })),
            h('span', { className: 'bb-ring-center-icon', style: { position: 'absolute' } }, h(Icon, { name: centerIcon, size: 15 })))));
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
      const token = await bbGetMobileToken();
      const res = await fetch(url, { headers: { authorization: 'Bearer ' + token }, signal });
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

      useEffect(() => {
        const controller = new AbortController();
        setLoading(true); setError(''); setDetail(null); setPortrait(null); setEvidence(null); setImgPreview(null); setAudioMap({});
        const cid = encodeURIComponent(target.id);
        Promise.all([
          bbMobileJson('/customers/' + cid, controller.signal),
          bbMobileJson('/customers/' + cid + '/portrait', controller.signal).catch(() => null),
          bbMobileJson('/customers/' + cid + '/evidence?limit=30', controller.signal).catch(() => null),
        ]).then(([d, p, ev]) => {
          if (controller.signal.aborted) return;
          setDetail(d); setPortrait(p); setEvidence(ev); setLoading(false);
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
          const blob = await bbMobileBlob(url);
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
          const blob = await bbMobileBlob(rec.mediaUrl);
          const obj = URL.createObjectURL(blob);
          blobs.current.push(obj);
          setAudioMap(cur => ({ ...cur, [rec.recordingId]: { url: obj } }));
        } catch (err) {
          setAudioMap(cur => ({ ...cur, [rec.recordingId]: { error: err?.message || '录音加载失败' } }));
        }
      }

      const cust = detail?.customer;
      const stageMap = { new: '未首联', contacting: '沟通中', proposal: '方案报价', appointed: '已约时间', sleeping: '休眠', lost: '已流失', won: '已成交' };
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
                h('span', { className: 'bb-pill', 'data-tone': 'orange' }, '只读穿透')),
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
            pFields && h('div', { className: 'bb-drawer-section' },
              h('h4', null, '6 维客户画像'),
              h('div', { className: 'bb-portrait-grid' },
                ...portraitKeys.map(([key, fallbackLabel]) => {
                  const f = pFields[key];
                  const val = f?.value || '未明确';
                  return h('div', { key, className: 'bb-portrait-cell', title: f?.quote ? '原文依据：' + f.quote : undefined },
                    h('small', null, f?.label || fallbackLabel),
                    h('strong', { style: { opacity: f?.value ? 1 : 0.45 } }, val));
                }))),
            h('div', { className: 'bb-drawer-section' },
              h('h4', null, '推进计划与三层标签'),
              h('div', { style: { fontSize: '13px', fontWeight: 500 } }, '下一步：' + (cust.nextStep?.trim() || '未安排') + (cust.nextFollowAt ? '（' + cust.nextFollowAt + '）' : '')),
              h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
                ...(cust.systemTags || []).map(t => h('span', { key: 's:' + t, className: 'bb-pill', 'data-tone': 'orange' }, t)),
                ...(cust.productTags || []).map(t => h('span', { key: 'p:' + t, className: 'bb-pill', 'data-tone': 'blue' }, t)),
                ...(cust.customTags || []).map(t => h('span', { key: 'c:' + t, className: 'bb-pill' }, t)))),
            recordings.length > 0 && h('div', { className: 'bb-drawer-section' },
              h('h4', null, '通话录音（' + recordings.length + ' 条）'),
              ...recordings.map(rec => {
                const slot = audioMap[rec.recordingId];
                return h('div', { key: rec.recordingId, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                  h('span', { className: 'bb-meta-line bb-num' }, String(rec.occurredAt || '').slice(0, 16).replace('T', ' ') + (Number.isFinite(rec.duration) ? ' · ' + Math.round(rec.duration) + '秒' : '')),
                  slot?.url ? h('audio', { controls: true, autoPlay: true, src: slot.url, style: { height: '30px', width: '100%' } })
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
              h('h4', null, '最近聊天证据（' + messages.length + ' 条）'),
              messages.length > 0
                ? h('ul', { className: 'bb-drawer-bubbles' }, ...messages.slice(-15).map(m => h('li', { key: m.id, className: 'bb-drawer-bubble', 'data-side': m.direction === 'outgoing' ? 'outgoing' : 'incoming' },
                  h('span', null, m.content || '[非文本消息]'),
                  h('small', null,
                    h('span', null, (m.direction === 'outgoing' ? '销售' : '客户') + ' · ' + String(m.occurredAt || '').slice(5, 16).replace('T', ' ')),
                    m.imageUrl && h('button', { type: 'button', className: 'bb-btn-link', onClick: () => void openImage(m.imageUrl) }, '查看原图')))))
                : h('span', { className: 'bb-meta-line' }, '暂无已入档聊天证据')),
            (cust.events || []).length > 0 && h('div', { className: 'bb-drawer-section' },
              h('h4', null, '最近跟进动态'),
              ...cust.events.slice(0, 6).map((ev, i) => h('div', { key: i, style: { fontSize: '12.5px', display: 'grid', gap: '2px', borderTop: i ? '1px solid var(--bb-line)' : 'none', paddingTop: i ? '6px' : 0 } },
                h('span', { className: 'bb-meta-line' }, (ev.actor || '系统') + ' · ' + String(ev.at || '').slice(5, 16).replace('T', ' ')),
                h('span', null, ev.text || '—')))))));
    }

    function SalesExecutiveView({ dept, period, timezone, onNavigate }) {
      const [alertFilter, setAlertFilter] = useState('all');
      const [focusGrade, setFocusGrade] = useState('all');
      const [matrixQuery, setMatrixQuery] = useState('');
      const [onlyIssues, setOnlyIssues] = useState(false);
      const [handledOverrides, setHandledOverrides] = useState({});
      const [radarBusy, setRadarBusy] = useState(false);
      const [drawerCustomer, setDrawerCustomer] = useState(null);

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

      // V2 Funnel: Period Flow (4 stages) + Current Stage Snapshot (5 active + 2 closed)
      const flowRows = useMemo(() => {
        if (Array.isArray(dept.v2Funnel?.flow) && dept.v2Funnel.flow.length > 0) {
          return dept.v2Funnel.flow;
        }
        return [
          { key: 'added', label: '新加好友', count: v2Summary.newCustomers ?? getMetric('sales.funnel.wechatAdded')?.value ?? 0, definition: '所选周期内新增或回流好友' },
          { key: 'firstContacted', label: '已首联', count: getMetric('sales.funnel.wechatAdded')?.value ?? 0, definition: '周期内完成首次触达的客户' },
          { key: 'effectiveComm', label: '有效沟通', count: getMetric('sales.funnel.communicationConfirmed')?.value ?? 0, definition: '周期内确认入档且含客户发言' },
          { key: 'won', label: '成交', count: getMetric('sales.funnel.sales')?.value ?? 0, definition: '周期内已确认成交单数' },
        ];
      }, [dept.v2Funnel, v2Summary, metricsById]);
      const flowMax = Math.max(1, ...flowRows.map(s => s.count || 0));

      const stageSnapshot = useMemo(() => {
        if (Array.isArray(dept.v2Funnel?.stages) && dept.v2Funnel.stages.length > 0) {
          return dept.v2Funnel.stages;
        }
        return [];
      }, [dept.v2Funnel]);
      const stageTotal = stageSnapshot.reduce((sum, s) => sum + (s.count || 0), 0);
      const closedCounts = dept.v2Funnel?.closed || { sleeping: 0, lost: 0 };

      // Alerts & Radar
      const rawAlerts = dept.alerts || [];
      const alertKeyOf = (row, idx) => row.id || (row.category + ':' + (row.personId || '') + ':' + (row.label || idx));
      const isAlertHandled = (row, idx) => {
        const key = alertKeyOf(row, idx);
        return Object.hasOwn(handledOverrides, key) ? handledOverrides[key] : Boolean(row.handled);
      };
      async function postRadarHandled(payload) {
        setRadarBusy(true);
        const init = {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(payload),
        };
        try {
          const response = await fetch('/sales/team-api/boss-radar', init);
          if (!response.ok && !standaloneMode && [401, 404].includes(response.status)) {
            await fetch('/api/sales/boss-radar', init);
          }
        } catch {}
        finally { setRadarBusy(false); }
      }
      function toggleAlertHandled(row, idx) {
        const key = alertKeyOf(row, idx);
        const next = !isAlertHandled(row, idx);
        setHandledOverrides(prev => ({ ...prev, [key]: next }));
        void postRadarHandled(next ? { action: 'mark', id: key, label: formatAlertText(row) } : { action: 'unmark', id: key });
      }
      function markShownHandled() {
        const targets = shownAlerts.filter((row, idx) => !isAlertHandled(row, idx));
        if (!targets.length) return;
        const patch = {};
        const items = [];
        for (const row of targets) {
          const key = alertKeyOf(row, 0);
          patch[key] = true;
          items.push({ id: key, label: formatAlertText(row) });
        }
        setHandledOverrides(prev => ({ ...prev, ...patch }));
        void postRadarHandled({ action: 'mark-many', items });
      }
      const alertGroup = cat => ({ customer: 'customer', people: 'people', daily: 'people', quality: 'people', system: 'system' })[cat] || 'people';
      const alertOrder = { customer: 0, people: 1, system: 2 };
      const alertRank = row => (row.category === 'system' && row.severity === 'danger') ? -1 : (alertOrder[alertGroup(row.category)] ?? 9);
      const alerts = useMemo(() => rawAlerts.filter((row, idx) => !isAlertHandled(row, idx)), [rawAlerts, handledOverrides]);
      const handledAlerts = useMemo(() => rawAlerts.filter((row, idx) => isAlertHandled(row, idx)), [rawAlerts, handledOverrides]);
      const sortedAlerts = useMemo(() => [...alerts].sort((a, b) => alertRank(a) - alertRank(b)), [alerts]);
      const alertCounts = useMemo(() => ({
        all: alerts.length,
        customer: alerts.filter(a => alertGroup(a.category) === 'customer').length,
        people: alerts.filter(a => alertGroup(a.category) === 'people').length,
        system: alerts.filter(a => alertGroup(a.category) === 'system').length,
        handled: handledAlerts.length,
      }), [alerts, handledAlerts]);
      const shownAlerts = alertFilter === 'handled'
        ? handledAlerts
        : sortedAlerts.filter(a => alertFilter === 'all' || alertGroup(a.category) === alertFilter);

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
      const focusRows = dept.focus || [];
      const todayStr = period?.to || new Date().toISOString().slice(0, 10);
      const sCount = focusRows.filter(r => r.grade === 'S').length;
      const aCount = focusRows.filter(r => r.grade === 'A').length;
      const overdueFocus = focusRows.filter(r => r.nextAt && String(r.nextAt).slice(0, 10) < todayStr).length;
      const filteredFocus = focusRows.filter(r => focusGrade === 'all' || r.grade === focusGrade);

      // KPI Strip Values (aligned with V2 Summary + Flow + Legacy metrics)
      const wonDeals = flowRows.find(f => f.key === 'won')?.count ?? getMetric('sales.funnel.sales')?.value ?? 0;
      const payCount = getMetric('sales.funnel.payments')?.value ?? 0;
      const newAdded = flowRows.find(f => f.key === 'added')?.count ?? v2Summary.newCustomers ?? getMetric('sales.funnel.wechatAdded')?.value ?? 0;
      const firstContacted = flowRows.find(f => f.key === 'firstContacted')?.count ?? 0;
      const effectiveComm = flowRows.find(f => f.key === 'effectiveComm')?.count ?? getMetric('sales.funnel.communicationConfirmed')?.value ?? 0;
      const saPipeline = v2Summary.saPipeline ?? focusRows.length;
      const p0Urgent = v2Summary.p0Urgent ?? getMetric('v2_p0_urgent')?.value ?? 0;
      const p1Overdue = v2Summary.p1Overdue ?? getMetric('v2_p1_overdue')?.value ?? 0;
      const canViewRedline = hasV2Matrix
        ? [...byWecomAccount, ...bySales].some(r => r.redlineOpen !== null && r.redlineOpen !== undefined)
        : Boolean(getMetric('v2_redline_open'));
      const redlineTotal = canViewRedline
        ? (bySales.length ? bySales.reduce((s, r) => s + (r.redlineOpen || 0), 0) : (v2Summary.redlineOpen ?? getMetric('v2_redline_open')?.value ?? 0))
        : null;
      const urgentRiskTotal = p0Urgent + p1Overdue + (redlineTotal || 0);

      // 3-Col Bento Concentric Ring Gauges
      const uploadDone = v2Summary.uploadWeekDone ?? getMetric('v2_upload_week_done')?.value ?? 0;
      const uploadSug = v2Summary.uploadSuggested ?? getMetric('v2_upload_suggested')?.value ?? 0;
      const uploadDenom = uploadDone + uploadSug;
      const uploadPct = uploadDenom > 0 ? Math.round((uploadDone / uploadDenom) * 100) : 100;

      const focusHealthPct = focusRows.length > 0 ? Math.round(((focusRows.length - overdueFocus) / focusRows.length) * 100) : 100;

      const riskyAccCount = v2Summary.riskyAccounts ?? getMetric('v2_risky_accounts')?.value ?? 0;
      const deletedCount = v2Summary.deletedByCustomer ?? getMetric('v2_deleted_by_customer')?.value ?? 0;
      const delRate = typeof v2Summary.singleDeleteRate === 'number'
        ? v2Summary.singleDeleteRate
        : (typeof getMetric('v2_single_delete_rate')?.value === 'number' ? getMetric('v2_single_delete_rate').value : null);
      const retentionPct = delRate !== null ? Math.max(0, Math.round((1 - delRate) * 100))
        : (byWecomAccount.length > 0 ? Math.round(((byWecomAccount.length - riskyAccCount) / byWecomAccount.length) * 100) : 100);

      // Matrix filtering & Team Momentum Bars
      const activeMode = hasV2Matrix ? teamViewMode : 'legacy';
      const queryLower = matrixQuery.trim().toLowerCase();
      const hasRowIssue = row => (row.p0Urgent || 0) > 0 || (row.p1Overdue || 0) > 0 || (row.redlineOpen || 0) > 0 || ['warning', 'danger'].includes(row.health) || (row.uploadSuggested || 0) > 0;
      const filteredAccounts = byWecomAccount.filter(row => {
        if (queryLower && ![row.displayName, row.personName, row.deputyName].some(v => String(v || '').toLowerCase().includes(queryLower))) return false;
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

      const momentumItems = useMemo(() => {
        const list = activeMode === 'accounts'
          ? byWecomAccount.slice(0, 12).map(r => ({
            key: (r.corpId || 'x') + ':' + (r.userId || r.displayName),
            label: r.displayName || '未关联',
            score: (r.effectiveComm || 0) + (r.uploadWeekDone || 0) + (r.newCustomers || 0),
            detail: '有效沟通 ' + (r.effectiveComm || 0) + ' · 传图 ' + (r.uploadWeekDone || 0) + ' · 新增 ' + (r.newCustomers || 0),
            risk: ['warning', 'danger'].includes(r.health) || (r.p0Urgent || 0) > 0,
          }))
          : activeMode === 'sales'
            ? bySales.slice(0, 12).map(r => ({
              key: r.personId,
              label: r.personName,
              score: (r.effectiveComm || 0) + (r.uploadWeekDone || 0) + (r.newCustomers || 0),
              detail: '有效沟通 ' + (r.effectiveComm || 0) + ' · 传图 ' + (r.uploadWeekDone || 0) + ' · 新增 ' + (r.newCustomers || 0),
              risk: ['warning', 'danger'].includes(r.health) || (r.p0Urgent || 0) > 0,
            }))
            : members.slice(0, 12).map(m => ({
              key: m.personId,
              label: m.name,
              score: (m.businessActivity?.followed || 0) + (m.screenshotUpload?.weekDone || 0),
              detail: '跟进 ' + (m.businessActivity?.followed || 0) + ' · 传图 ' + (m.screenshotUpload?.weekDone || 0),
              risk: (m.screenshotUpload?.suggested || 0) > 0,
            }));
        const max = Math.max(1, ...list.map(i => i.score));
        return list.map(i => ({ ...i, pct: Math.max(12, Math.round((i.score / max) * 100)), isPeak: i.score === max && i.score > 0 }));
      }, [activeMode, byWecomAccount, bySales, members]);

      const deptStatus = statusMeta[dept.status] || statusMeta.delayed;

      function renderUploadProgress(done, suggested) {
        const total = (done || 0) + (suggested || 0);
        const pct = total > 0 ? Math.round(((done || 0) / total) * 100) : 100;
        const tone = pct >= 70 ? '' : pct >= 40 ? 'orange' : 'red';
        return h('span', { className: 'bb-micro-bar bb-num', title: '本周已传 ' + (done || 0) + ' 户 / 待补传 ' + (suggested || 0) + ' 户' },
          h('span', { className: 'bb-micro-track' }, h('span', { className: 'bb-micro-fill', 'data-tone': tone || undefined, style: { width: pct + '%' } })),
          h('span', null, (done || 0) + '/' + total));
      }

      return h(Fragment, null,
        // Compact Executive Status Bar
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            h('span', { className: 'bb-pill', 'data-tone': deptStatus.tone },
              h('span', { className: 'bb-dot', 'data-tone': deptStatus.tone }), deptStatus.label),
            h('span', { className: 'bb-meta-line bb-num' },
              '在池 S/A ' + saPipeline + ' 位 · 客户单删 ' + deletedCount + ' 位' + (riskyAccCount > 0 ? ' · 风险企微号 ' + riskyAccCount : ''))),
          dept.workbenchLink && h('button', {
            type: 'button',
            className: 'bb-btn bb-btn-primary',
            onClick: () => onNavigate?.(dept.workbenchLink),
          }, '进入销售工作台', h(Icon, { name: 'arrowUpRight', size: 14 }))),

        // Layer 1: Rule 4 — 4 Balanced "Left-Number / Right-Vector-Ring" Bento Cards
        h('section', { className: 'bb-bento-rings', 'aria-label': '核心执行健康环' },
          h(RingGaugeTile, {
            pct: uploadPct,
            innerPct: newAdded > 0 ? Math.min(100, Math.round((firstContacted / newAdded) * 100)) : 100,
            tone: uploadPct >= 70 ? 'green' : uploadPct >= 40 ? 'orange' : 'red',
            innerTone: 'blue',
            title: '传图覆盖率',
            badge: uploadSug > 0 ? '待补 ' + uploadSug : '健康',
            badgeTone: uploadSug > 0 ? 'orange' : 'green',
            footLeft: '已传 ' + uploadDone,
            footRight: '建议 ' + uploadSug,
            centerIcon: 'zap',
          }),
          h(RingGaugeTile, {
            pct: focusHealthPct,
            innerPct: focusRows.length > 0 ? Math.round((sCount / focusRows.length) * 100) : 0,
            tone: overdueFocus === 0 ? 'green' : focusHealthPct >= 65 ? 'orange' : 'red',
            innerTone: 'blue',
            title: 'S/A 推进健康',
            badge: overdueFocus > 0 ? '逾期 ' + overdueFocus : '按计划',
            badgeTone: overdueFocus > 0 ? 'orange' : 'green',
            footLeft: 'S 级 ' + sCount,
            footRight: 'A 级 ' + aCount,
            centerIcon: 'target',
          }),
          h(RingGaugeTile, {
            pct: retentionPct,
            innerPct: byWecomAccount.length > 0 ? Math.round(((byWecomAccount.length - riskyAccCount) / byWecomAccount.length) * 100) : 100,
            tone: riskyAccCount > 0 ? 'orange' : 'blue',
            innerTone: 'green',
            title: delRate !== null ? '好友留存率' : '企微健康率',
            badge: riskyAccCount > 0 ? '风险 ' + riskyAccCount : '稳定',
            badgeTone: riskyAccCount > 0 ? 'orange' : 'green',
            footLeft: '风险号 ' + riskyAccCount,
            footRight: '单删 ' + deletedCount,
            centerIcon: 'shield',
          }),
          h('div', { className: 'bb-ring-tile' },
            h('div', { className: 'bb-ring-left' },
              h('div', { className: 'bb-ring-title-row' },
                h('span', { className: 'bb-ring-title' }, '确认成交'),
                h('span', { className: 'bb-pill', 'data-tone': 'green' }, '已核实')),
              h('div', { className: 'bb-ring-big bb-num' }, wonDeals, h('small', null, '单')),
              h('div', { className: 'bb-ring-legend bb-num' },
                h('span', null, h('span', { className: 'bb-dot', 'data-tone': 'green' }), '确认付款 ' + payCount + ' 笔'))),
            h('div', { className: 'bb-ring-right' },
              h('div', { className: 'bb-ring-wrap' },
                h('svg', { width: 80, height: 80, viewBox: '0 0 80 80', 'aria-hidden': true },
                  h('circle', { cx: 40, cy: 40, r: 33, fill: 'none', stroke: 'var(--bb-track)', strokeWidth: 7 }),
                  h('circle', {
                    cx: 40, cy: 40, r: 33, fill: 'none', strokeWidth: 7, strokeLinecap: 'round',
                    className: 'bb-ring-arc', 'data-tone': 'green',
                    strokeDasharray: (2 * Math.PI * 33).toFixed(1),
                    strokeDashoffset: (2 * Math.PI * 33 * (1 - (wonDeals > 0 ? Math.min(1, payCount / wonDeals) : 0))).toFixed(1),
                    transform: 'rotate(-90 40 40)',
                  })),
                h('span', { className: 'bb-ring-center-icon', style: { position: 'absolute' } }, h(Icon, { name: 'wallet', size: 16 })))))),

        // Layer 2: Ref 1 Borderless Typographic KPI Strip
        h('section', { className: 'bb-kpi-strip', 'aria-label': '销售核心结果指标' },
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-eyebrow' }, h('span', null, '新增好友'), h(Icon, { name: 'sales', size: 13 })),
            h('div', { className: 'bb-kpi-big bb-num' }, h('span', null, newAdded), h('span', { className: 'bb-kpi-unit' }, '位')),
            h('div', { className: 'bb-kpi-sub bb-num' }, '已首联 ' + firstContacted + ' 位')),
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-eyebrow' }, h('span', null, '有效沟通'), h(Icon, { name: 'zap', size: 13 })),
            h('div', { className: 'bb-kpi-big bb-num' }, h('span', null, effectiveComm), h('span', { className: 'bb-kpi-unit' }, '位')),
            h('div', { className: 'bb-kpi-sub bb-num' }, '确认入档含客户回复')),
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-eyebrow' }, h('span', null, 'S / A 储备'), h(Icon, { name: 'target', size: 13 })),
            h('div', { className: 'bb-kpi-big bb-num' }, h('span', null, saPipeline), h('span', { className: 'bb-kpi-unit' }, '位')),
            h('div', { className: 'bb-kpi-sub bb-num' }, 'S 级 ' + sCount + ' · A 级 ' + aCount)),
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-eyebrow' }, h('span', null, '急跟与风控'), h(Icon, { name: 'shield', size: 13 })),
            h('div', { className: 'bb-kpi-big bb-num', 'data-tone': p0Urgent > 0 || (redlineTotal || 0) > 0 ? 'red' : p1Overdue > 0 ? 'orange' : 'green' },
              h('span', null, urgentRiskTotal), h('span', { className: 'bb-kpi-unit' }, '项')),
            h('div', { className: 'bb-kpi-sub bb-num' }, 'P0 ' + p0Urgent + ' · P1 ' + p1Overdue + (redlineTotal !== null ? ' · 红线 ' + redlineTotal : '')))),

        // Layer 3: V2 Dual Funnel (Period Flow + Current Stage Snapshot Proportional Bar)
        h('div', { className: 'bb-split-58' },
          h('section', { className: 'bb-card', 'aria-label': '期间转化漏斗' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile' }, h(Icon, { name: 'funnel', size: 15 })),
                h('h2', null, '期间转化漏斗')),
              h('span', { className: 'bb-meta-line' }, 'V2 期间流量口径 · 悬停查看定义')),
            h('div', { className: 'bb-funnel' },
              ...flowRows.map((stage, i) => {
                const prev = i > 0 ? flowRows[i - 1].count : null;
                const rate = prev && prev > 0 ? Math.min(999, Math.round(((stage.count || 0) / prev) * 100)) : null;
                const pct = (stage.count || 0) > 0 ? Math.max(8, Math.round(((stage.count || 0) / flowMax) * 100)) : 0;
                return h('div', { key: stage.key, className: 'bb-funnel-row', title: stage.definition || undefined },
                  h('span', { className: 'bb-funnel-name' }, stage.label),
                  h('div', { className: 'bb-funnel-track' },
                    pct > 0 && h('div', { className: 'bb-funnel-bar', 'data-stage': String(i), style: { width: pct + '%' } }),
                    rate !== null && h('span', { className: 'bb-funnel-rate bb-num' }, '转化 ' + rate + '%')),
                  h('span', { className: 'bb-funnel-val bb-num' }, stage.count ?? 0, h('small', null, stage.key === 'won' ? '单' : '位')));
              }))),

          h('section', { className: 'bb-card', 'aria-label': '当前在池阶段分布' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile', 'data-tone': 'purple' }, h(Icon, { name: 'overview', size: 15 })),
                h('h2', null, '当前在池阶段分布')),
              h('span', { className: 'bb-pill bb-num' }, '活跃 ' + stageTotal + ' 位')),
            stageTotal > 0
              ? h('div', { className: 'bb-prop-bar', 'aria-label': '在池阶段比例条' },
                ...stageSnapshot.filter(s => (s.count || 0) > 0).map(s => {
                  const pct = Math.round((s.count / stageTotal) * 100);
                  return h('div', {
                    key: s.key,
                    className: 'bb-prop-seg bb-num',
                    'data-tone': stageToneMap[s.key] || 'blue',
                    style: { flex: s.count },
                    title: s.label + ' ' + s.count + ' 位（' + pct + '%）',
                  }, pct >= 24 ? (s.label + ' ' + pct + '%') : (pct + '%'));
                }))
              : h('div', { className: 'bb-empty-muted', style: { padding: '12px' } }, '当前暂无在池客户阶段快照'),
            stageSnapshot.length > 0 && h('div', { className: 'bb-stage-legend' },
              ...stageSnapshot.map(s => h('div', { key: s.key, className: 'bb-stage-cell' },
                h('span', null,
                  h('span', { className: 'bb-dot', 'data-tone': stageToneMap[s.key] === 'amber' ? 'orange' : stageToneMap[s.key] === 'cyan' ? 'blue' : stageToneMap[s.key] }),
                  s.label),
                h('strong', { className: 'bb-num' }, s.count ?? 0)))),
            h('div', { className: 'bb-closed-strip bb-num' },
              h('span', null, '已结案归档'),
              h('span', null, '休眠 ' + (closedCounts.sleeping ?? 0) + ' 位 · 流失 ' + (closedCounts.lost ?? 0) + ' 位')))),

        // Layer 4: 65% Team Momentum + Dual Matrix (byWecomAccount / bySales) | 35% Boss Radar + S/A Wall
        h('div', { className: 'bb-split-65' },
          h('section', { className: 'bb-card', 'aria-label': '战报与企微号矩阵' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile', 'data-tone': 'purple' }, h(Icon, { name: 'hr', size: 15 })),
                h('h2', null, '销售团队战报'),
                hasV2Matrix && h('div', { className: 'bb-seg', role: 'group', 'aria-label': '切换企微号或销售矩阵' },
                  h('button', { type: 'button', 'aria-pressed': activeMode === 'accounts', onClick: () => setTeamViewMode('accounts') }, '按企微号 (' + byWecomAccount.length + ')'),
                  h('button', { type: 'button', 'aria-pressed': activeMode === 'sales', onClick: () => setTeamViewMode('sales') }, '按销售 (' + bySales.length + ')'))),
              h('div', { className: 'bb-toolbar' },
                h('label', { className: 'bb-search' },
                  h(Icon, { name: 'search', size: 13 }),
                  h('input', {
                    type: 'search',
                    placeholder: activeMode === 'accounts' ? '搜企微号 / 负责人' : '搜索销售姓名',
                    'aria-label': '搜索战报矩阵',
                    value: matrixQuery,
                    onChange: e => setMatrixQuery(e.target.value),
                  })),
                h('button', {
                  type: 'button',
                  className: 'bb-chip',
                  'aria-pressed': onlyIssues,
                  onClick: () => setOnlyIssues(v => !v),
                }, '仅看异常'))),

            // Ref 2 Exact Monochrome Glowing Spectrum Bars
            momentumItems.length > 0 && h('div', { className: 'bb-spectrum-row', 'aria-label': '团队活跃势能分布' },
              h('div', { className: 'bb-spectrum-stat' },
                h('span', null, '有效沟通'),
                h('strong', { className: 'bb-num' }, effectiveComm + ' 位'),
                h('span', null, activeMode === 'accounts' ? byWecomAccount.length + ' 个企微号' : bySales.length + ' 位销售')),
              h('div', { className: 'bb-spectrum-bars' },
                ...momentumItems.map(item => h('div', { key: item.key, className: 'bb-mbar-col', title: item.label + '：' + item.detail },
                  h('div', {
                    className: 'bb-mbar',
                    'data-peak': item.isPeak ? 'true' : undefined,
                    'data-risk': !item.isPeak && item.risk ? 'true' : undefined,
                    style: { height: item.pct + '%' },
                  }),
                  h('span', { className: 'bb-mbar-lbl' }, item.label)))),
              h('div', { className: 'bb-spectrum-stat', style: { textAlign: 'right' } },
                h('span', null, '本周传图'),
                h('strong', { className: 'bb-num' }, uploadDone + ' 户'),
                h('span', null, '待补 ' + uploadSug + ' 户'))),

            // Matrix Table
            activeMode === 'accounts'
              ? (filteredAccounts.length > 0
                ? h('div', { className: 'bb-table-wrap' },
                  h('table', { className: 'bb-table' },
                    h('thead', null, h('tr', null,
                      h('th', null, '接待企微号'),
                      h('th', null, '负责 / 代管'),
                      h('th', null, '在池 / 新增 / 单删'),
                      h('th', null, '首联 / 有效沟通'),
                      h('th', null, 'P0 / P1 / S·A'),
                      h('th', null, '本周传图'),
                      canViewRedline && h('th', null, '红线'))),
                    h('tbody', null, ...filteredAccounts.map(row => {
                      const hm = healthMeta(row.health);
                      const rKey = (row.corpId || 'unlinked') + ':' + (row.userId || row.displayName);
                      return h('tr', { key: rKey },
                        h('td', null,
                          h('div', { style: { display: 'grid', gap: '2px' } },
                            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 600 } },
                              h('span', { className: 'bb-dot', 'data-tone': hm.tone, title: '账号健康：' + hm.label }),
                              row.displayName || '未关联企微号'),
                            h('span', { className: 'bb-meta-line' }, hm.label))),
                        h('td', null,
                          row.personName ? h('span', null, row.personName) : h('span', { className: 'bb-meta-line' }, '待认领'),
                          row.deputyName && h('span', { className: 'bb-pill', 'data-tone': 'orange', style: { marginLeft: '6px' } }, row.deputyName + ' 代管')),
                        h('td', { className: 'bb-num' }, (row.customers ?? 0) + ' / +' + (row.newCustomers ?? 0) + (row.deletedByCustomer ? ' / -' + row.deletedByCustomer : '')),
                        h('td', { className: 'bb-num' }, (row.firstContacted ?? 0) + ' / ' + (row.effectiveComm ?? 0)),
                        h('td', { className: 'bb-num' },
                          h('span', { style: { color: row.p0Urgent > 0 ? 'var(--bb-red)' : undefined, fontWeight: row.p0Urgent > 0 ? 700 : 400 } }, row.p0Urgent ?? 0),
                          ' / ',
                          h('span', { style: { color: row.p1Overdue > 0 ? 'var(--bb-orange)' : undefined } }, row.p1Overdue ?? 0),
                          ' / ',
                          row.saPipeline ?? 0),
                        h('td', null, renderUploadProgress(row.uploadWeekDone, row.uploadSuggested)),
                        canViewRedline && h('td', { className: 'bb-num' },
                          row.redlineOpen === null ? '—'
                            : row.redlineOpen > 0 ? h('span', { className: 'bb-pill', 'data-tone': 'red' }, row.redlineOpen) : '0'));
                    }))))
                : h('div', { className: 'bb-empty-muted' }, '没有符合筛选条件的接待企微号'))
              : activeMode === 'sales'
                ? (filteredSales.length > 0
                  ? h('div', { className: 'bb-table-wrap' },
                    h('table', { className: 'bb-table' },
                      h('thead', null, h('tr', null,
                        h('th', null, '销售成员'),
                        h('th', null, '在池 / 新增 / 单删'),
                        h('th', null, '首联 / 有效沟通'),
                        h('th', null, 'P0 / P1 / S·A'),
                        h('th', null, '本周传图'),
                        canViewRedline && h('th', null, '红线'),
                        h('th', null, '日报'))),
                      h('tbody', null, ...filteredSales.map(row => {
                        const hm = healthMeta(row.health);
                        const daily = dailyByPerson.get(row.personId) || '—';
                        return h('tr', { key: row.personId },
                          h('td', null,
                            h('div', { style: { display: 'grid', gap: '3px' } },
                              h('span', { className: 'bb-person-cell' },
                                h('span', { className: 'bb-avatar', 'data-tone': String(avatarTone(row.personName)) }, [...(row.personName || '销')][0]),
                                row.personName,
                                row.health && h('span', { className: 'bb-dot', 'data-tone': hm.tone, title: '企微健康：' + hm.label })),
                              (row.accounts || []).length > 0 && h('span', { className: 'bb-meta-line' },
                                row.accounts.map(a => a.displayName).join(' · ')))),
                          h('td', { className: 'bb-num' }, (row.customers ?? 0) + ' / +' + (row.newCustomers ?? 0) + (row.deletedByCustomer ? ' / -' + row.deletedByCustomer : '')),
                          h('td', { className: 'bb-num' }, (row.firstContacted ?? 0) + ' / ' + (row.effectiveComm ?? 0)),
                          h('td', { className: 'bb-num' },
                            h('span', { style: { color: row.p0Urgent > 0 ? 'var(--bb-red)' : undefined, fontWeight: row.p0Urgent > 0 ? 700 : 400 } }, row.p0Urgent ?? 0),
                            ' / ',
                            h('span', { style: { color: row.p1Overdue > 0 ? 'var(--bb-orange)' : undefined } }, row.p1Overdue ?? 0),
                            ' / ',
                            row.saPipeline ?? 0),
                          h('td', null, renderUploadProgress(row.uploadWeekDone, row.uploadSuggested)),
                          canViewRedline && h('td', { className: 'bb-num' },
                            row.redlineOpen === null ? '—'
                              : row.redlineOpen > 0 ? h('span', { className: 'bb-pill', 'data-tone': 'red' }, row.redlineOpen) : '0'),
                          h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(daily) }, daily)));
                      }))))
                  : h('div', { className: 'bb-empty-muted' }, '没有符合筛选条件的销售成员'))
                : (filteredLegacyMembers.length > 0
                  ? h('div', { className: 'bb-table-wrap' },
                    h('table', { className: 'bb-table' },
                      h('thead', null, h('tr', null,
                        h('th', null, '销售'),
                        h('th', null, '本周传图'),
                        h('th', null, '跟进 / 电话 / 新客'),
                        h('th', null, '日报状态'))),
                      h('tbody', null, ...filteredLegacyMembers.map(row => h('tr', { key: row.personId },
                        h('td', null, h('span', { className: 'bb-person-cell' },
                          h('span', { className: 'bb-avatar', 'data-tone': String(avatarTone(row.name)) }, [...(row.name || '销')][0]),
                          row.name)),
                        h('td', null, renderUploadProgress(row.screenshotUpload?.weekDone, row.screenshotUpload?.suggested)),
                        h('td', { className: 'bb-num' }, row.businessActivity
                          ? '跟进 ' + (row.businessActivity.followed ?? 0) + ' · 电话 ' + (row.businessActivity.phoneCalls ?? 0) + ' · 新客 ' + (row.businessActivity.newCustomers ?? 0) : '—'),
                        h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(row.daily) }, row.daily || '—')))))))
                  : h('div', { className: 'bb-empty-muted' }, '暂无销售团队数据'))),

          // Right Stack: Boss Radar + S/A Focus Wall
          h('div', { className: 'bb-stack' },
            h('section', { className: 'bb-card', 'data-rim': alerts.length > 0 ? 'amber' : undefined, 'aria-label': '老板关注雷达' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h('span', { className: 'bb-icon-tile', 'data-tone': alerts.length ? 'orange' : 'green' },
                    h(Icon, { name: alerts.length ? 'alert' : 'check', size: 15 })),
                  h('h2', null, '老板关注雷达')),
                alerts.length > 0 && h('span', { className: 'bb-pill bb-num', 'data-tone': 'orange' }, alerts.length + ' 项')),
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
                  }, label + ' ' + c)),
                alertFilter !== 'handled' && shownAlerts.length > 1 && h('button', {
                  type: 'button', className: 'bb-chip', disabled: radarBusy,
                  onClick: markShownHandled,
                }, '全标已处理')),
              shownAlerts.length > 0
                ? h('ul', { className: 'bb-list' },
                  ...shownAlerts.map((row, idx) => {
                    const done = isAlertHandled(row, idx);
                    return h('li', { key: alertKeyOf(row, idx), className: 'bb-list-row' + (done ? ' is-handled' : '') },
                      h('button', {
                        type: 'button', role: 'checkbox',
                        'aria-checked': String(done),
                        'aria-label': done ? '恢复这条提醒' : '标记为已处理',
                        className: 'bb-check-btn', disabled: radarBusy,
                        onClick: () => toggleAlertHandled(row, idx),
                      }, h(Icon, { name: 'check', size: 11 })),
                      h('span', { className: 'bb-dot', 'data-tone': done ? 'green' : alertDotTone(row) }),
                      h('div', { className: 'bb-list-main' },
                        h('span', { className: 'bb-list-title bb-alert-text', title: formatAlertText(row) }, formatAlertText(row)),
                        row.at && h('span', { className: 'bb-list-sub bb-num' }, formatTime(row.at, timezone))),
                      !done && row.drilldown && h('button', {
                        type: 'button', className: 'bb-btn-link',
                        onClick: () => onNavigate?.(row.drilldown),
                      }, alertAction(row.category), h(Icon, { name: 'arrowUpRight', size: 13 })),
                      done && h('button', {
                        type: 'button', className: 'bb-btn-link', disabled: radarBusy,
                        onClick: () => toggleAlertHandled(row, idx),
                      }, '恢复'));
                  }))
                : h('div', { className: 'bb-empty-ok' },
                  h(Icon, { name: 'check', size: 15 }),
                  h('span', null, alertFilter === 'handled' ? '暂无已处理项' : '当前没有要你操心的风险项'))),

            h('section', { className: 'bb-card', 'aria-label': 'S/A 重点客户推进墙' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h('span', { className: 'bb-icon-tile', 'data-tone': 'gold' }, h(Icon, { name: 'target', size: 15 })),
                  h('h2', null, 'S/A 重点客户')),
                h('div', { className: 'bb-chips', role: 'group', 'aria-label': '按客户等级筛选' },
                  ...[
                    ['all', '全部 ' + focusRows.length],
                    ['S', 'S ' + sCount],
                    ['A', 'A ' + aCount],
                  ].map(([key, label]) => h('button', {
                    key, type: 'button', className: 'bb-chip bb-num',
                    'aria-pressed': focusGrade === key,
                    onClick: () => setFocusGrade(key),
                  }, label)))),
              focusRows.length > 0 && (sCount > 0 || aCount > 0) && h('div', { className: 'bb-prop-bar', style: { height: '28px' }, 'aria-label': 'S/A 客户占比分布' },
                sCount > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'gold', style: { flex: sCount } }, 'S ' + Math.round((sCount / focusRows.length) * 100) + '%'),
                aCount > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'coral', style: { flex: aCount } }, 'A ' + Math.round((aCount / focusRows.length) * 100) + '%')),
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
                        h(Icon, { name: 'chevronRight', size: 14 })));
                  }))
                : h('div', { className: 'bb-empty-muted' }, '当前暂无 ' + (focusGrade === 'all' ? 'S/A' : focusGrade + ' 级') + ' 重点客户')))),

        drawerCustomer && h(ReadOnlyCustomerDrawer, {
          target: drawerCustomer,
          onClose: () => setDrawerCustomer(null),
          onNavigate,
        }));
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
        return h('section', { className: 'bb-card bb-card-dashed' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-icon-tile', 'data-tone': 'muted' }, h(Icon, { name: deptIconName(id), size: 17 })),
              h('h2', null, label + '看板 · ' + st.label)),
            h('span', { className: 'bb-pill' }, '独立插件插槽已就绪')),
          h('p', { className: 'bb-meta-line', style: { margin: 0 } },
            (healthItem?.description ? healthItem.description + '。' : '') +
            '该部门由负责对应业务的同事独立开发维护：接入后端数据接口后将自动展示，并可通过前端插槽完全自定义页面布局。'),
          h('pre', { className: 'bb-code' }, snippet));
      }

      if (dept.status === 'forbidden') {
        return h('section', { className: 'bb-card bb-card-dashed' },
          h('div', { className: 'bb-card-title' },
            h('span', { className: 'bb-icon-tile', 'data-tone': 'muted' }, h(Icon, { name: 'shield', size: 16 })),
            h('h2', null, label + '看板 · 无访问权限')),
          h('p', { className: 'bb-meta-line', style: { margin: 0 } }, '当前账号未开通该部门看板权限。'));
      }

      const metrics = dept.metrics || [];
      const members = dept.members || [];
      const alerts = dept.alerts || [];
      return h(Fragment, null,
        h('section', { className: 'bb-card' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-icon-tile' }, h(Icon, { name: deptIconName(id), size: 16 })),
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
              h('span', { className: 'bb-icon-tile', 'data-tone': 'orange' }, h(Icon, { name: 'alert', size: 15 })),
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
              h('span', { className: 'bb-icon-tile', 'data-tone': 'purple' }, h(Icon, { name: 'hr', size: 15 })),
              h('h3', null, label + '成员状态'),
              h('span', { className: 'bb-pill bb-num' }, members.length + ' 人'))),
          h('div', { className: 'bb-table-wrap' },
            h('table', { className: 'bb-table' },
              h('thead', null, h('tr', null, h('th', null, '成员'), h('th', null, '今日考勤'))),
              h('tbody', null, ...members.map(row => {
                const att = attendanceMeta[row.attendance] || attendanceMeta.unknown;
                return h('tr', { key: row.personId },
                  h('td', null, h('span', { className: 'bb-person-cell' },
                    h('span', { className: 'bb-avatar', 'data-tone': String(avatarTone(row.name)) }, [...(row.name || '员')][0]),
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

      return h(Fragment, null,
        // Cross-department attention strip
        allAlerts.length > 0
          ? h('section', { className: 'bb-card', 'aria-label': '全公司重点关注' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile', 'data-tone': 'orange' }, h(Icon, { name: 'alert', size: 15 })),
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
            h(Icon, { name: 'check', size: 16 }),
            h('span', null, '各已接入部门当前运行正常，暂无待处理异常')),

        // Bento grid of active departments
        h('div', { className: 'bb-bento-2' },
          ...activeDepts.map(dept => {
            const st = statusMeta[dept.status] || statusMeta.delayed;
            const topMetrics = (dept.metrics || []).filter(m => !m.metricId.includes('.funnel.') || m.metricId.endsWith('.sales')).slice(0, 4);
            return h('section', { key: dept.department, className: 'bb-card' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h('span', { className: 'bb-icon-tile' }, h(Icon, { name: deptIconName(dept.department), size: 16 })),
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
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', color: 'var(--bb-subtle)' } },
                h('span', { className: 'bb-num' }, (dept.members?.length || 0) + ' 位成员 · ' + (dept.alerts || []).filter(a => !a.handled).length + ' 项提醒'),
                dept.watermark && h('span', { className: 'bb-num' }, '截至 ' + formatClock(dept.watermark, timezone))));
          }),

          ...upcomingDepts.map(dept => {
            const info = (healthList || []).find(item => item.id === dept.department);
            return h('section', { key: dept.department, className: 'bb-card bb-card-dashed' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h('span', { className: 'bb-icon-tile', 'data-tone': 'muted' }, h(Icon, { name: deptIconName(dept.department), size: 16 })),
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

        // Unified company member pulse
        members.length > 0 && h('section', { className: 'bb-card', 'aria-label': '全员工作态汇总' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-icon-tile', 'data-tone': 'purple' }, h(Icon, { name: 'hr', size: 15 })),
              h('h2', null, '全员工作态总表'),
              h('span', { className: 'bb-pill bb-num' }, members.length + ' 人'))),
          h('div', { className: 'bb-table-wrap' },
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
                    h('span', { className: 'bb-avatar', 'data-tone': String(avatarTone(row.name)) }, [...(row.name || '员')][0]),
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
              h('span', { className: 'bb-icon-tile' }, h(Icon, { name: 'plug', size: 16 })),
              h('h2', null, '各部门插件接入状态')),
            h('div', { className: 'bb-controls' },
              h('button', { type: 'button', className: 'bb-btn', onClick: onRefresh }, h(Icon, { name: 'refresh', size: 13 }), '刷新'),
              h('button', { type: 'button', className: 'bb-btn bb-btn-ghost', 'aria-label': '关闭', onClick: onClose }, h(Icon, { name: 'x', size: 15 })))),
          h('p', { className: 'bb-meta-line', style: { margin: 0 } },
            '老板看板通过标准快照契约（Boss Board v1）聚合各独立部门插件。任一部门超时或故障均自动降级，不影响其他部门。'),
          h('div', { style: { display: 'grid', gap: '8px' } },
            ...(departments || []).map(item => {
              const st = statusMeta[item.status] || statusMeta.unconfigured;
              const customUi = Boolean(viewRegistry.getDepartmentView(item.id));
              return h('div', { key: item.id, className: 'bb-health-item' },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 } },
                  h('span', { className: 'bb-icon-tile', 'data-tone': st.tone || 'muted' }, h(Icon, { name: deptIconName(item.id), size: 15 })),
                  h('div', { style: { display: 'grid', gap: '2px' } },
                    h('strong', { style: { fontSize: '13.5px' } }, item.label,
                      customUi && h('span', { className: 'bb-pill', 'data-tone': 'blue', style: { marginLeft: '6px' } }, '自定义前端')),
                    h('span', { className: 'bb-meta-line bb-num' },
                      item.watermark ? '水位 ' + formatTime(item.watermark, timezone) : (item.description || '按标准契约接入')))),
                h('div', { style: { display: 'grid', justifyItems: 'end', gap: '4px' } },
                  h('span', { className: 'bb-pill', 'data-tone': st.tone }, st.label),
                  item.latencyMs != null && h('span', { className: 'bb-meta-line bb-num' },
                    item.latencyMs + ' ms' + (item.cacheAgeMs != null ? ' · 缓存 ' + Math.round(item.cacheAgeMs / 1000) + 's' : ''))));
            }))));
    }

    async function fetchBoardJson(url, signal) {
      const response = await fetch(url, { signal, headers: { accept: 'application/json' } });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        const error = new Error(data?.error || '老板看板暂时无法读取');
        error.status = response.status;
        error.payload = data;
        throw error;
      }
      return data;
    }

    function BossBoardApp({ onNavigate, onSessionExpired }) {
      const [range, setRange] = useState('today');
      const [selectedTab, setSelectedTab] = useState('');
      const [board, setBoard] = useState(null);
      const [healthList, setHealthList] = useState([]);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [accessDenied, setAccessDenied] = useState(null);
      const [tick, setTick] = useState(0);
      const [healthOpen, setHealthOpen] = useState(false);
      const [viewTick, setViewTick] = useState(0);
      const [fallbackDepts, setFallbackDepts] = useState(() => new Set());
      const [theme, setTheme] = useState(() => {
        try {
          const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('dsh_boss_theme_mode') : '';
          return ['dark', 'light'].includes(saved) ? saved : 'dark';
        } catch {
          return 'dark';
        }
      });

      const cycleTheme = () => {
        setTheme(cur => {
          const next = cur === 'dark' ? 'light' : 'dark';
          try { if (typeof localStorage !== 'undefined') localStorage.setItem('dsh_boss_theme_mode', next); } catch {}
          return next;
        });
      };
      const themeAttr = theme;
      const themeLabel = theme === 'dark' ? '暗黑玻璃' : '磨砂亮色';

      useEffect(() => viewRegistry.subscribe(() => setViewTick(v => v + 1)), []);

      useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError('');
        Promise.all([
          fetchBoardJson('/api/boss-board/v1/board?range=' + range, controller.signal),
          fetchBoardJson('/api/boss-board/v1/departments', controller.signal).catch(() => null),
        ]).then(([boardData, healthData]) => {
          if (controller.signal.aborted) return;
          setAccessDenied(null);
          setBoard(boardData);
          if (healthData?.departments) setHealthList(healthData.departments);
          setSelectedTab(current => {
            const visible = (boardData.departments || []).filter(d => d.status !== 'forbidden');
            if (current && (current === 'overview' || visible.some(d => d.department === current))) return current;
            const active = visible.filter(d => d.status !== 'unconfigured');
            // Smart default: if 1 department is active (e.g. sales), land directly on it;
            // once multiple departments connect, boss can switch freely between Overview and each department.
            if (active.length === 1) return active[0].department;
            if (active.length > 1) return 'overview';
            return visible[0]?.department || 'overview';
          });
          setLoading(false);
        }, failure => {
          if (controller.signal.aborted) return;
          setLoading(false);
          if (failure.status === 401 || failure.status === 403) {
            setBoard(null);
            setHealthList([]);
            setAccessDenied({
              status: failure.status,
              code: failure.payload?.code || (failure.status === 401 ? 'LOGIN_REQUIRED' : 'BOSS_BOARD_FORBIDDEN'),
              error: failure.payload?.error || (failure.status === 401 ? '请先使用公司飞书账号登录' : '仅管理层可查看老板看板'),
              hint: failure.payload?.hint || (failure.status === 401
                ? '登录后系统将按你的工作台角色自动匹配可查看的看板内容。'
                : '老板看板汇总全公司及各部门经营数据，目前仅向超级管理员及已授权主管开放。'),
              fallbackHref: failure.payload?.fallbackHref || null,
              fallbackHash: failure.payload?.fallbackHash || null,
              fallbackLabel: failure.payload?.fallbackLabel || '前往销售工作台',
              loginHref: failure.payload?.loginHref || '/sales/team',
            });
            if (failure.status === 401 && onSessionExpired) onSessionExpired();
            return;
          }
          setAccessDenied(null);
          setError(failure.message);
        });
        return () => controller.abort();
      }, [range, tick]);

      const refreshHealthOnly = () => {
        fetchBoardJson('/api/boss-board/v1/departments').then(res => {
          if (res?.departments) setHealthList(res.departments);
        }).catch(() => {});
      };

      const visibleDepts = useMemo(() => {
        const fromBoard = (board?.departments || []).filter(d => d.status !== 'forbidden');
        const map = new Map(fromBoard.map(d => [d.department, d]));
        // Merge any custom registered department views so new plugin UIs appear immediately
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
      const activeDept = visibleDepts.find(d => d.department === selectedTab);
      const customDescriptor = selectedTab && selectedTab !== 'overview' && !fallbackDepts.has(selectedTab)
        ? viewRegistry.getDepartmentView(selectedTab)
        : null;

      function handleNavigate(drilldown) {
        if (!drilldown) return;
        if (onNavigate) return onNavigate(drilldown);
        if (!standaloneMode && drilldown.harnessHash) {
          window.location.hash = drilldown.harnessHash;
        } else if (drilldown.webHref) {
          window.location.assign(drilldown.webHref);
        }
      }

      const tabDotTone = status => status === 'ok' ? 'green' : status === 'delayed' ? 'orange' : '';

      if (accessDenied) {
        const isLogin = accessDenied.status === 401;
        return h('div', { className: 'bb-root', 'data-theme': themeAttr },
          h('style', null, boardStyles),
          h('div', { className: 'bb-shell' },
            h('section', { className: 'bb-access-gate', role: 'alert' },
              h('div', { className: 'bb-access-icon', 'data-tone': isLogin ? 'blue' : 'orange' },
                h(Icon, { name: isLogin ? 'shield' : 'lock', size: 24 })),
              h('h2', null, accessDenied.error),
              h('p', { className: 'bb-access-desc' }, accessDenied.hint),
              !isLogin && h('ul', { className: 'bb-access-tips' },
                h('li', null, '销售同事可在销售工作台直接跟进与查看自己名下的客户'),
                h('li', null, '如需开通管理层视角，请联系公司管理员在「成员管理」调整角色后点击下方重新检测')),
              h('div', { className: 'bb-access-actions' },
                isLogin
                  ? h('a', { className: 'bb-btn bb-btn-primary', href: accessDenied.loginHref }, '去飞书登录')
                  : (accessDenied.fallbackHref || accessDenied.fallbackHash) && h('button', {
                    type: 'button',
                    className: 'bb-btn bb-btn-primary',
                    onClick: () => handleNavigate({ harnessHash: accessDenied.fallbackHash, webHref: accessDenied.fallbackHref }),
                  }, accessDenied.fallbackLabel, h(Icon, { name: 'arrowUpRight', size: 14 })),
                h('button', {
                  type: 'button',
                  className: 'bb-btn',
                  disabled: loading,
                  onClick: () => setTick(v => v + 1),
                }, h(Icon, { name: 'refresh', size: 14, className: loading ? 'bb-spin' : '' }), loading ? '检测中…' : '重新检测权限')))));
      }

      return h('div', { className: 'bb-root', 'data-theme': themeAttr },
        h('style', null, boardStyles),
        h('div', { className: 'bb-shell' },
          h('header', { className: 'bb-topbar' },
            h('div', { className: 'bb-topbar-row' },
              h('div', { className: 'bb-title-group' },
                h('h1', null, '老板看板'),
                board?.period && h('span', { className: 'bb-meta-line bb-num' },
                  board.period.from + (board.period.to !== board.period.from ? ' 至 ' + board.period.to : '') +
                  ' · ' + timezone +
                  (board.asOf ? ' · 更新于 ' + formatClock(board.asOf, timezone) : ''))),
              h('div', { className: 'bb-controls' },
                h('div', { className: 'bb-seg', role: 'group', 'aria-label': '统计周期' },
                  ...[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([val, label]) =>
                    h('button', {
                      key: val,
                      type: 'button',
                      'aria-pressed': range === val,
                      onClick: () => setRange(val),
                    }, label))),
                h('button', {
                  type: 'button',
                  className: 'bb-btn bb-num',
                  onClick: () => { setHealthOpen(true); refreshHealthOnly(); },
                }, h(Icon, { name: 'plug', size: 14 }), '接入 ' + configuredCount + '/' + (totalCount || 4)),
                h('button', {
                  type: 'button',
                  className: 'bb-btn',
                  onClick: cycleTheme,
                  'aria-label': '切换看板主题',
                  title: '切换暗黑 / 亮色 / 跟随系统',
                }, h(Icon, { name: theme === 'light' ? 'sun' : 'moon', size: 14 }), themeLabel),
                h('button', {
                  type: 'button',
                  className: 'bb-btn',
                  disabled: loading,
                  onClick: () => setTick(v => v + 1),
                  'aria-label': '刷新看板数据',
                }, h(Icon, { name: 'refresh', size: 14, className: loading ? 'bb-spin' : '' }), '刷新'))),

            visibleDepts.length > 0 && h('nav', { className: 'bb-dept-nav', role: 'tablist', 'aria-label': '切换部门看板' },
              ...visibleDepts.map(dept => h('button', {
                key: dept.department,
                type: 'button',
                role: 'tab',
                className: 'bb-dept-tab',
                'aria-selected': selectedTab === dept.department,
                'data-unconfigured': dept.status === 'unconfigured' ? 'true' : undefined,
                onClick: () => setSelectedTab(dept.department),
              },
                h(Icon, { name: deptIconName(dept.department), size: 15 }),
                h('span', null, dept.label),
                h('span', { className: 'bb-dot', 'data-tone': tabDotTone(dept.status) }))),
              h('span', { className: 'bb-dept-sep', 'aria-hidden': true }),
              h('button', {
                type: 'button',
                role: 'tab',
                className: 'bb-dept-tab',
                'aria-selected': selectedTab === 'overview',
                onClick: () => setSelectedTab('overview'),
              }, h(Icon, { name: 'overview', size: 15 }), h('span', null, '全公司总览')))),

          h('div', { className: 'bb-progress', 'data-loading': loading ? 'true' : 'false' }),

          error && h('section', { className: 'bb-card', role: 'alert' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile', 'data-tone': 'orange' }, h(Icon, { name: 'alert', size: 16 })),
                h('h3', null, error)),
              h('button', { type: 'button', className: 'bb-btn', onClick: () => setTick(v => v + 1) }, '重试'))),

          !board && loading && !error && h('section', { className: 'bb-card', role: 'status' },
            h('div', { className: 'bb-meta-line' }, '正在汇总各部门数据…')),

          board && h('main', { className: 'bb-body', 'data-refreshing': loading ? 'true' : 'false' },
            selectedTab === 'overview'
              ? h(CompanyOverviewView, {
                board,
                healthList,
                timezone,
                onSelectDepartment: id => setSelectedTab(id),
                onNavigate: handleNavigate,
              })
              : customDescriptor && !(customDescriptor.requiresSnapshot && ['unconfigured', 'disabled'].includes(activeDept?.status))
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
                  refresh: () => setTick(v => v + 1),
                  onNavigate: handleNavigate,
                }))
                : selectedTab === 'sales' && activeDept && !['unconfigured', 'forbidden'].includes(activeDept.status)
                  ? h(SalesExecutiveView, {
                    dept: activeDept,
                    period: board.period,
                    timezone,
                    onNavigate: handleNavigate,
                  })
                  : h(DepartmentFallbackView, {
                    dept: activeDept,
                    healthItem: healthList.find(item => item.id === selectedTab),
                    timezone,
                    onNavigate: handleNavigate,
                  }))),

        healthOpen && h(DepartmentHealthModal, {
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
