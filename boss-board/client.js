(() => {
const bundle = {
  id: 'dsh-boss-board',
  factory(require, options) {
    const standaloneMode = options?.standalone === true;
    const { createElement: h, Component, Fragment, useEffect, useMemo, useRef, useState } = require('react');
    const panelId = 'boss-board';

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
        grid-template-columns: 64px minmax(0, 1fr) 54px 58px;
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
      if (day < todayStr) return { text: '逾期 · ' + day.slice(5), tone: 'red' };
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
                    h('strong', { style: { opacity: f?.value ? 1 : 0.42 } }, val),
                    f?.quote && h('span', { className: 'bb-portrait-quote' }, '“' + f.quote + '”'));
                }))),
            h('div', { className: 'bb-drawer-section' },
              h('h4', null, '推进计划与三层标签'),
              h('div', { style: { fontSize: '12.5px', fontWeight: 500 } }, '下一步：' + (cust.nextStep?.trim() || '未安排') + (cust.nextFollowAt ? '（' + cust.nextFollowAt + '）' : '')),
              h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '5px' } },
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
              ...cust.events.slice(0, 6).map((ev, i) => h('div', { key: i, style: { fontSize: '12.5px', display: 'grid', gap: '2px', borderTop: i ? '1px solid var(--bb-line-soft)' : 'none', paddingTop: i ? '6px' : 0 } },
                h('span', { className: 'bb-meta-line' }, (ev.actor || '系统') + ' · ' + String(ev.at || '').slice(5, 16).replace('T', ' ')),
                h('span', null, ev.text || '—')))))));
    }

    function SalesExecutiveView({ dept, period, timezone, onNavigate }) {
      const [alertFilter, setAlertFilter] = useState('all');
      const [focusGrade, setFocusGrade] = useState('all');
      const [matrixQuery, setMatrixQuery] = useState('');
      const [onlyIssues, setOnlyIssues] = useState(false);
      const [showDiverge, setShowDiverge] = useState(true);
      const [handledOverrides, setHandledOverrides] = useState({});
      const [radarBusy, setRadarBusy] = useState(false);
      const [radarNote,setRadarNote] = useState(null);
      const radarWrite = useRef(null);
      useEffect(() => {
        setHandledOverrides({});
        setRadarNote(null);
        setRadarBusy(false);
        return () => { radarWrite.current?.abort(); radarWrite.current=null; };
      },[dept]);
      const [drawerCustomer, setDrawerCustomer] = useState(null);
      const [selectedPersonId, setSelectedPersonId] = useState('');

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
          { key: 'added', label: '新加好友', count: v2Summary.newCustomers ?? getMetric('sales.funnel.wechatAdded')?.value ?? 0, definition: '所选周期内新增或回流好友' },
          { key: 'firstContacted', label: '已首联', count: getMetric('sales.funnel.wechatAdded')?.value ?? 0, definition: '周期内完成首次触达的客户' },
          { key: 'effectiveComm', label: '有效沟通', count: getMetric('sales.funnel.communicationConfirmed')?.value ?? 0, definition: '周期内确认入档且含客户发言' },
          { key: 'won', label: '成交', count: getMetric('sales.funnel.sales')?.value ?? 0, definition: '周期内已确认成交单数' },
        ];
      }, [dept.v2Funnel, v2Summary, metricsById]);
      const flowMax = Math.max(1, ...flowRows.map(s => s.count || 0));

      const bottleneck = useMemo(() => {
        let worst = null;
        for (let i = 1; i < flowRows.length; i++) {
          const prev = flowRows[i - 1]?.count || 0;
          const cur = flowRows[i]?.count || 0;
          if (prev <= 0) continue;
          const rate = Math.round((cur / prev) * 100);
          if (!worst || rate < worst.rate) {
            worst = { index: i, fromLabel: flowRows[i - 1].label, toLabel: flowRows[i].label, rate };
          }
        }
        return worst;
      }, [flowRows]);

      const stageSnapshot = useMemo(() => (
        Array.isArray(dept.v2Funnel?.stages) && dept.v2Funnel.stages.length > 0 ? dept.v2Funnel.stages : []
      ), [dept.v2Funnel]);
      const stageTotal = stageSnapshot.reduce((sum, s) => sum + (s.count || 0), 0);
      const closedCounts = dept.v2Funnel?.closed || { sleeping: 0, lost: 0 };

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
        if (!targets.length || radarBusy || !window.confirm('确认将当前筛选的 ' + targets.length + ' 条提醒标记为已处理？')) return;
        const items=targets.map(row=>({id:row.id,label:formatAlertText(row)}));
        void postRadarHandled({action:'mark-many',items},Object.fromEntries(items.map(item=>[item.id,true])));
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
      const shownAlerts = (alertFilter === 'handled'
        ? handledAlerts
        : sortedAlerts.filter(a => alertFilter === 'all' || alertGroup(a.category) === alertFilter))
        .filter(a => !selectedPersonId || !a.personId || a.personId === selectedPersonId);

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
      const filteredFocus = focusRows.filter(r =>
        (focusGrade === 'all' || r.grade === focusGrade) && (!selectedPersonId || r.personId === selectedPersonId)
      );
      const selectedPersonName = selectedPersonId ? (memberById.get(selectedPersonId)?.name || bySales.find(s => s.personId === selectedPersonId)?.personName || '指定销售') : '';
      const accHealthCounts = byWecomAccount.reduce((acc, r) => {
        if (r.health === 'healthy') acc.healthy += 1;
        else if (r.health === 'warning') acc.warning += 1;
        else if (r.health === 'danger') acc.danger += 1;
        return acc;
      }, { healthy: 0, warning: 0, danger: 0 });
      const endToEndRate = flowRows.length >= 2 && (flowRows[0]?.count || 0) > 0
        ? Math.round(((flowRows[flowRows.length - 1]?.count || 0) / flowRows[0].count) * 1000) / 10
        : null;
      function renderCommCell(first, eff) {
        const f = Number(first) || 0;
        const e = Number(eff) || 0;
        const pct = f > 0 ? Math.min(100, Math.round((e / f) * 100)) : 0;
        const tone = pct >= 70 ? 'green' : pct >= 45 ? 'blue' : 'orange';
        return h('div', { className: 'bb-comm-cell bb-num', title: f > 0 ? '首联→有效转化 ' + pct + '%' : undefined },
          h('span', null, f + ' / ' + e),
          f > 0 && h('span', { className: 'bb-comm-track' }, h('span', { className: 'bb-comm-fill', 'data-tone': tone, style: { width: pct + '%' } })));
      }

      // Right Action Rail Tab: defaults to 'radar' when active alerts exist, otherwise 'focus'
      const [railTab, setRailTab] = useState(() => (rawAlerts.some(a => !a.handled) ? 'radar' : 'focus'));

      // Row 1 KPI Metrics (Deduplicated, 4 Executive Dimensions)
      const wonDeals = flowRows.find(f => f.key === 'won')?.count ?? getMetric('sales.funnel.sales')?.value ?? 0;
      const payCount = getMetric('sales.funnel.payments')?.value ?? 0;
      const payPct = wonDeals > 0 ? Math.min(100, Math.round((payCount / wonDeals) * 100)) : 0;
      const newAdded = flowRows.find(f => f.key === 'added')?.count ?? v2Summary.newCustomers ?? getMetric('sales.funnel.wechatAdded')?.value ?? 0;
      const firstContacted = flowRows.find(f => f.key === 'firstContacted')?.count ?? 0;
      const effectiveComm = flowRows.find(f => f.key === 'effectiveComm')?.count ?? getMetric('sales.funnel.communicationConfirmed')?.value ?? 0;
      const commRate = newAdded > 0 ? Math.min(100, Math.round((effectiveComm / newAdded) * 100)) : (effectiveComm > 0 ? 100 : 0);

      const uploadDone = v2Summary.uploadWeekDone ?? getMetric('v2_upload_week_done')?.value ?? 0;
      const uploadSug = v2Summary.uploadSuggested ?? getMetric('v2_upload_suggested')?.value ?? 0;
      const uploadDenom = uploadDone + uploadSug;
      const uploadPct = uploadDenom > 0 ? Math.round((uploadDone / uploadDenom) * 100) : 100;

      const riskyAccCount = v2Summary.riskyAccounts ?? getMetric('v2_risky_accounts')?.value ?? 0;
      const deletedCount = v2Summary.deletedByCustomer ?? getMetric('v2_deleted_by_customer')?.value ?? 0;
      const delRate = typeof v2Summary.singleDeleteRate === 'number'
        ? v2Summary.singleDeleteRate
        : (typeof getMetric('v2_single_delete_rate')?.value === 'number' ? getMetric('v2_single_delete_rate').value : null);
      const retentionPct = delRate !== null ? Math.max(0, Math.round((1 - delRate) * 100))
        : (byWecomAccount.length > 0 ? Math.round(((byWecomAccount.length - riskyAccCount) / byWecomAccount.length) * 100) : 100);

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

      // Matrix filtering & Chart 3 (Symmetric Output vs Backlog Diverging Bars)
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

      const divergeRows = useMemo(() => {
        const raw = activeMode === 'accounts'
          ? filteredAccounts.slice(0, 8).map(r => ({
            key: (r.corpId || 'x') + ':' + (r.userId || r.displayName),
            label: r.displayName || '未关联',
            output: (r.effectiveComm || 0) + (r.uploadWeekDone || 0),
            outputTip: '有效沟通 ' + (r.effectiveComm || 0) + ' + 传图 ' + (r.uploadWeekDone || 0),
            risk: (r.p0Urgent || 0) + (r.p1Overdue || 0) + (r.deletedByCustomer || 0),
            riskTip: 'P0 ' + (r.p0Urgent || 0) + ' · P1 ' + (r.p1Overdue || 0) + ' · 单删 ' + (r.deletedByCustomer || 0),
            danger: (r.p0Urgent || 0) > 0 || r.health === 'danger',
          }))
          : activeMode === 'sales'
            ? filteredSales.slice(0, 8).map(r => ({
              key: r.personId,
              label: r.personName,
              output: (r.effectiveComm || 0) + (r.uploadWeekDone || 0),
              outputTip: '有效沟通 ' + (r.effectiveComm || 0) + ' + 传图 ' + (r.uploadWeekDone || 0),
              risk: (r.p0Urgent || 0) + (r.p1Overdue || 0) + (r.deletedByCustomer || 0),
              riskTip: 'P0 ' + (r.p0Urgent || 0) + ' · P1 ' + (r.p1Overdue || 0) + ' · 单删 ' + (r.deletedByCustomer || 0),
              danger: (r.p0Urgent || 0) > 0 || r.health === 'danger',
            }))
            : filteredLegacyMembers.slice(0, 8).map(m => ({
              key: m.personId,
              label: m.name,
              output: (m.businessActivity?.followed || 0) + (m.screenshotUpload?.weekDone || 0),
              outputTip: '跟进 ' + (m.businessActivity?.followed || 0) + ' + 传图 ' + (m.screenshotUpload?.weekDone || 0),
              risk: m.screenshotUpload?.suggested || 0,
              riskTip: '建议补传 ' + (m.screenshotUpload?.suggested || 0),
              danger: false,
            }));
        const maxOut = Math.max(1, ...raw.map(i => i.output));
        const maxRisk = Math.max(1, ...raw.map(i => i.risk));
        return raw.map(i => ({
          ...i,
          outPct: i.output > 0 ? Math.max(6, Math.round((i.output / maxOut) * 100)) : 0,
          riskPct: i.risk > 0 ? Math.max(6, Math.round((i.risk / maxRisk) * 100)) : 0,
        }));
      }, [activeMode, filteredAccounts, filteredSales, filteredLegacyMembers]);

      function renderUploadProgress(done, suggested) {
        const total = (done || 0) + (suggested || 0);
        if (total === 0) {
          return h('span', { className: 'bb-meta-line bb-num', title: '本周暂无建议补传任务' }, '无需补传');
        }
        const pct = Math.round(((done || 0) / total) * 100);
        const tone = pct >= 75 ? 'green' : pct >= 45 ? 'orange' : 'red';
        return h('span', { className: 'bb-micro-bar bb-num', title: '本周已传 ' + (done || 0) + ' 户 / 待补传 ' + (suggested || 0) + ' 户' },
          h('span', { className: 'bb-micro-track' }, h('span', { className: 'bb-micro-fill', 'data-tone': tone, style: { width: pct + '%' } })),
          h('span', null, (done || 0) + '/' + total));
      }

      return h(Fragment, null,
        // ROW 1: Full-Bleed 4-Col Hairline KPI Strip with Embedded Micro-Visuals
        h('section', { className: 'bb-kpi-band', 'aria-label': '核心经营指标' },
          // Col 1: Confirmed Deals
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-main' },
              h('div', { className: 'bb-kpi-eyebrow' },
                h('span', null, '确认成交'),
                h('span', { className: 'bb-pill', 'data-tone': 'green' }, '已核实')),
              h('div', { className: 'bb-kpi-val bb-num' }, wonDeals, h('small', null, '单')),
              h('div', { className: 'bb-kpi-sub bb-num' }, '确认付款 ' + payCount + ' 笔'),
              h('div', { className: 'bb-kpi-bar-wrap', title: '付款核实率 ' + payPct + '%' },
                h('div', { className: 'bb-kpi-bar-fill', style: { width: payPct + '%' } })))),

          // Col 2: New Added & Effective Communication
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-main' },
              h('div', { className: 'bb-kpi-eyebrow' }, h('span', null, '新增与有效沟通')),
              h('div', { className: 'bb-kpi-val bb-num' },
                newAdded,
                h('span', { className: 'bb-kpi-arrow' }, '→'),
                effectiveComm,
                h('small', null, '位')),
              h('div', { className: 'bb-kpi-sub bb-num' }, '已首联 ' + firstContacted + ' 位 · 沟通率 ' + commRate + '%')),
            h(MiniVectorRing, { pct: commRate, tone: commRate >= 60 ? 'blue' : 'orange', label: commRate + '%' })),

          // Col 3: Upload Coverage & WeCom Health
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-main' },
              h('div', { className: 'bb-kpi-eyebrow' },
                h('span', null, '传图与企微健康'),
                riskyAccCount > 0
                  ? h('span', { className: 'bb-pill', 'data-tone': 'orange' }, '风险号 ' + riskyAccCount)
                  : uploadSug > 0
                    ? h('span', { className: 'bb-pill' }, '待补 ' + uploadSug)
                    : h('span', { className: 'bb-pill', 'data-tone': 'green' }, '健康')),
              h('div', { className: 'bb-kpi-val bb-num' }, uploadPct + '%', h('small', null, '覆盖')),
              h('div', { className: 'bb-kpi-sub bb-num' },
                '已传 ' + uploadDone + ' / 待补 ' + uploadSug + ' · 留存 ' + retentionPct + '%' + (deletedCount > 0 ? ' (-' + deletedCount + ')' : ''))),
            h(MiniVectorRing, {
              pct: uploadPct,
              innerPct: retentionPct,
              tone: uploadPct >= 70 ? 'green' : uploadPct >= 45 ? 'orange' : 'red',
              innerTone: riskyAccCount > 0 ? 'orange' : 'blue',
            })),

          // Col 4: Urgent & Risk Governance + S/A Count
          h('div', { className: 'bb-kpi-cell' },
            h('div', { className: 'bb-kpi-main' },
              h('div', { className: 'bb-kpi-eyebrow' },
                h('span', null, '急跟与风控'),
                h('button', {
                  type: 'button',
                  className: 'bb-pill bb-pill-btn bb-num',
                  'data-tone': overdueFocus > 0 ? 'orange' : undefined,
                  title: '点击查看右侧 S/A 重点客户',
                  onClick: () => setRailTab('focus'),
                }, 'S/A ' + saPipeline + (overdueFocus > 0 ? ' · 逾期 ' + overdueFocus : ' 位'))),
              h('div', {
                className: 'bb-kpi-val bb-num',
                'data-tone': p0Urgent > 0 || (redlineTotal || 0) > 0 ? 'red' : p1Overdue > 0 ? 'orange' : 'green',
                style: { cursor: 'pointer' },
                title: '点击切到右侧待决雷达',
                onClick: () => setRailTab('radar'),
              }, urgentRiskTotal, h('small', null, '项')),
              h('div', { className: 'bb-kpi-sub bb-num' },
                'P0 ' + p0Urgent + ' · P1 ' + p1Overdue + (redlineTotal !== null ? ' · 红线 ' + redlineTotal : ' · 重点跟进正常')),
              h('div', { className: 'bb-kpi-bar-wrap', title: urgentRiskTotal > 0 ? '待处理急跟与风险占比' : '风险清零' },
                h('div', {
                  className: 'bb-kpi-bar-fill',
                  'data-tone': p0Urgent > 0 || (redlineTotal || 0) > 0 ? 'red' : p1Overdue > 0 ? 'orange' : 'green',
                  style: { width: urgentRiskTotal > 0 ? Math.min(100, Math.max(12, urgentRiskTotal * 14)) + '%' : '100%' },
                }))))),

        // ROW 2: 56% / 44% Hairline Analytics Band
        h('div', { className: 'bb-grid-row bb-row-analytics' },
          // Left: Chart 1 — Stepped Precision Funnel + Auto Bottleneck Callout
          h('section', { className: 'bb-pane', 'aria-label': '期间转化效率' },
            h('div', { className: 'bb-pane-head' },
              h('div', { className: 'bb-pane-title' },
                h('h2', null, '期间转化效率'),
                endToEndRate !== null
                  ? h('span', { className: 'bb-pill bb-num', 'data-tone': endToEndRate >= 8 ? 'green' : 'blue' }, '全链成交 ' + endToEndRate + '%')
                  : h('span', { className: 'bb-meta-line' }, '期间流量口径')),
              bottleneck
                ? h('span', { className: 'bb-pill bb-num', 'data-tone': bottleneck.rate < 30 ? 'orange' : undefined },
                  '最大卡点：' + bottleneck.fromLabel + '→' + bottleneck.toLabel + ' ' + bottleneck.rate + '%')
                : h('span', { className: 'bb-meta-line' }, '悬停行可查看指标定义')),
            h('div', { className: 'bb-funnel' },
              ...flowRows.map((stage, i) => {
                const prev = i > 0 ? flowRows[i - 1].count : null;
                const rate = prev && prev > 0 ? Math.min(999, Math.round(((stage.count || 0) / prev) * 100)) : null;
                const pct = (stage.count || 0) > 0 ? Math.max(4, Math.round(((stage.count || 0) / flowMax) * 100)) : 0;
                const isWorst = Boolean(bottleneck && bottleneck.index === i && bottleneck.rate < 50);
                return h('div', { key: stage.key, className: 'bb-funnel-row', title: stage.definition || undefined },
                  h('span', { className: 'bb-funnel-name' }, stage.label),
                  h('div', { className: 'bb-funnel-track' },
                    pct > 0 && h('div', {
                      className: 'bb-funnel-bar',
                      'data-stage': String(i),
                      'data-bottleneck': isWorst ? 'true' : undefined,
                      style: { width: pct + '%' },
                    })),
                  h('span', { className: 'bb-funnel-val bb-num' }, stage.count ?? 0, h('small', null, stage.key === 'won' ? '单' : '位')),
                  h('span', { className: 'bb-funnel-conv bb-num', 'data-bottleneck': isWorst ? 'true' : undefined },
                    i === 0 ? '基线' : (rate !== null ? ('→ ' + rate + '%') : '—')));
              }))),

          // Right: Chart 2 — Attio 10px Flat Stage Segmented Bar + 5-Stage Legend
          h('section', { className: 'bb-pane', 'aria-label': '当前在池阶段分布' },
            h('div', { className: 'bb-pane-head' },
              h('div', { className: 'bb-pane-title' },
                h('h2', null, '当前在池阶段分布')),
              h('span', { className: 'bb-pill bb-num' }, '活跃 ' + stageTotal + ' 位')),
            stageTotal > 0
              ? h('div', { className: 'bb-prop-bar', 'aria-label': '在池阶段比例条' },
                ...stageSnapshot.filter(s => (s.count || 0) > 0).map(s => {
                  const pct = Math.round((s.count / stageTotal) * 100);
                  return h('div', {
                    key: s.key,
                    className: 'bb-prop-seg',
                    'data-tone': stageToneMap[s.key] || 'blue',
                    style: { flex: s.count },
                    title: s.label + ' ' + s.count + ' 位（' + pct + '%）',
                  });
                }))
              : h('div', { className: 'bb-meta-line', style: { padding: '6px 0' } }, '当前暂无在池客户阶段快照'),
            stageSnapshot.length > 0 && h('div', { className: 'bb-stage-legend' },
              ...stageSnapshot.map(s => {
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
            h('div', { className: 'bb-closed-strip bb-num' },
              h('span', null, '已结案归档'),
              h('span', null, '休眠 ' + (closedCounts.sleeping ?? 0) + ' 位 · 流失 ' + (closedCounts.lost ?? 0) + ' 位')))),

        // ROW 3: 62% Team Execution Matrix + Diverging Chart | 38% Tabbed Attention Rail
        h('div', { className: 'bb-grid-row bb-row-exec' },
          h('section', { className: 'bb-pane', 'aria-label': '团队执行矩阵' },
            h('div', { className: 'bb-pane-head' },
              h('div', { className: 'bb-pane-title' },
                h('h2', null, '团队执行矩阵'),
                hasV2Matrix && h('div', { className: 'bb-seg', role: 'group', 'aria-label': '切换企微号或销售矩阵' },
                  h('button', { type: 'button', 'aria-pressed': activeMode === 'accounts', onClick: () => setTeamViewMode('accounts') }, '按企微号 (' + byWecomAccount.length + ')'),
                  h('button', { type: 'button', 'aria-pressed': activeMode === 'sales', onClick: () => setTeamViewMode('sales') }, '按销售 (' + bySales.length + ')')),
                (accHealthCounts.healthy + accHealthCounts.warning + accHealthCounts.danger) > 0 && h('span', { className: 'bb-meta-line bb-num' },
                  '健康 ' + accHealthCounts.healthy + (accHealthCounts.warning ? ' · 注意 ' + accHealthCounts.warning : '') + (accHealthCounts.danger ? ' · 风险 ' + accHealthCounts.danger : ''))),
              h('div', { className: 'bb-toolbar' },
                divergeRows.length > 0 && h('button', {
                  type: 'button',
                  className: 'bb-chip',
                  'aria-pressed': showDiverge,
                  onClick: () => setShowDiverge(v => !v),
                }, '产出/积压图'),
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

            // Chart 3: Symmetric "Output vs Backlog" Diverging Bar Chart
            showDiverge && divergeRows.length > 0 && h('div', { className: 'bb-diverge', 'aria-label': '产出与风险积压双向对比图' },
              h('div', { className: 'bb-diverge-head' },
                h('span', null, activeMode === 'accounts' ? '接待企微号' : '销售成员'),
                h('span', { style: { textAlign: 'right', paddingRight: '4px' } }, '正向产出（有效沟通 + 传图）'),
                h('span', null),
                h('span', { style: { paddingLeft: '4px' } }, '风险积压（P0 + P1 + 单删）')),
              ...divergeRows.map(item => h('div', { key: item.key, className: 'bb-diverge-row' },
                h('span', { className: 'bb-diverge-name', title: item.label }, item.label),
                h('div', { className: 'bb-diverge-left', title: item.outputTip },
                  h('span', { className: 'bb-dbar-num bb-num' }, item.output),
                  item.outPct > 0 && h('span', { className: 'bb-dbar-out', style: { width: Math.round(item.outPct * 0.78) + '%' } })),
                h('span', { className: 'bb-diverge-axis', 'aria-hidden': true }),
                h('div', { className: 'bb-diverge-right', title: item.riskTip },
                  item.riskPct > 0 && h('span', { className: 'bb-dbar-risk', 'data-danger': item.danger ? 'true' : undefined, style: { width: Math.round(item.riskPct * 0.78) + '%' } }),
                  h('span', {
                    className: 'bb-dbar-num bb-num',
                    style: { color: item.danger ? 'var(--bb-red)' : item.risk > 0 ? 'var(--bb-orange)' : undefined },
                  }, item.risk))))),

            // Matrix Table
            activeMode === 'accounts'
              ? (filteredAccounts.length > 0
                ? h('div', { className: 'bb-table-wrap' },
                  h('table', { className: 'bb-table' },
                    h('thead', null, h('tr', null,
                      h('th', null, '接待企微号'),
                      h('th', null, '负责 / 代管'),
                      h('th', null, '在池 / 新 / 删'),
                      h('th', null, '首联 / 有效'),
                      h('th', null, 'P0 / P1 / S·A'),
                      h('th', null, '本周传图'),
                      canViewRedline && h('th', null, '红线'))),
                    h('tbody', null, ...filteredAccounts.map(row => {
                      const hm = healthMeta(row.health);
                      const rKey = (row.corpId || 'unlinked') + ':' + (row.userId || row.displayName);
                      const isPicked = Boolean(row.personId && selectedPersonId === row.personId);
                      return h('tr', {
                        key: rKey,
                        className: row.personId ? ('bb-row-clickable' + (isPicked ? ' is-selected' : '')) : undefined,
                        title: row.personId ? '点击联动筛选右侧该成员的预警与 S/A 重点客户' : undefined,
                        onClick: () => { if (row.personId) setSelectedPersonId(cur => cur === row.personId ? '' : row.personId); },
                      },
                        h('td', null,
                          h('div', { style: { display: 'grid', gap: '2px' } },
                            h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 500 } },
                              h('span', { className: 'bb-dot', 'data-tone': hm.tone, title: '账号健康：' + hm.label }),
                              row.displayName || '未关联企微号'),
                            h('span', { className: 'bb-meta-line' }, hm.label))),
                        h('td', null,
                          row.personName ? h('span', null, row.personName) : h('span', { className: 'bb-meta-line' }, '待认领'),
                          row.deputyName && h('span', { className: 'bb-pill', 'data-tone': 'orange', style: { marginLeft: '6px' } }, row.deputyName + ' 代管')),
                        h('td', { className: 'bb-num' }, (row.customers ?? 0) + ' / +' + (row.newCustomers ?? 0) + (row.deletedByCustomer ? ' / -' + row.deletedByCustomer : '')),
                        h('td', null, renderCommCell(row.firstContacted, row.effectiveComm)),
                        h('td', { className: 'bb-num' },
                          h('span', { style: { color: row.p0Urgent > 0 ? 'var(--bb-red)' : undefined, fontWeight: row.p0Urgent > 0 ? 600 : 400 } }, row.p0Urgent ?? 0),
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
                        h('th', null, '在池 / 新 / 删'),
                        h('th', null, '首联 / 有效'),
                        h('th', null, 'P0 / P1 / S·A'),
                        h('th', null, '本周传图'),
                        canViewRedline && h('th', null, '红线'),
                        h('th', null, '日报'))),
                      h('tbody', null, ...filteredSales.map(row => {
                        const hm = healthMeta(row.health);
                        const daily = dailyByPerson.get(row.personId) || '—';
                        const isPicked = selectedPersonId === row.personId;
                        return h('tr', {
                          key: row.personId,
                          className: 'bb-row-clickable' + (isPicked ? ' is-selected' : ''),
                          title: '点击联动筛选右侧该成员的预警与 S/A 重点客户',
                          onClick: () => setSelectedPersonId(cur => cur === row.personId ? '' : row.personId),
                        },
                          h('td', null,
                            h('div', { style: { display: 'grid', gap: '2px' } },
                              h('span', { className: 'bb-person-cell' },
                                h('span', { className: 'bb-avatar' }, [...(row.personName || '销')][0]),
                                row.personName,
                                row.health && h('span', { className: 'bb-dot', 'data-tone': hm.tone, title: '企微健康：' + hm.label })),
                              (row.accounts || []).length > 0 && h('span', { className: 'bb-meta-line' },
                                row.accounts.map(a => a.displayName).join(' · ')))),
                          h('td', { className: 'bb-num' }, (row.customers ?? 0) + ' / +' + (row.newCustomers ?? 0) + (row.deletedByCustomer ? ' / -' + row.deletedByCustomer : '')),
                          h('td', null, renderCommCell(row.firstContacted, row.effectiveComm)),
                          h('td', { className: 'bb-num' },
                            h('span', { style: { color: row.p0Urgent > 0 ? 'var(--bb-red)' : undefined, fontWeight: row.p0Urgent > 0 ? 600 : 400 } }, row.p0Urgent ?? 0),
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
                          h('span', { className: 'bb-avatar' }, [...(row.name || '销')][0]),
                          row.name)),
                        h('td', null, renderUploadProgress(row.screenshotUpload?.weekDone, row.screenshotUpload?.suggested)),
                        h('td', { className: 'bb-num' }, row.businessActivity
                          ? '跟进 ' + (row.businessActivity.followed ?? 0) + ' · 电话 ' + (row.businessActivity.phoneCalls ?? 0) + ' · 新客 ' + (row.businessActivity.newCustomers ?? 0) : '—'),
                        h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(row.daily) }, row.daily || '—')))))))
                  : h('div', { className: 'bb-empty-muted' }, '暂无销售团队数据'))),

          // Right 38% Rail: Balanced Tab Switcher [待决雷达 | S/A 重点]
          h('section', { className: 'bb-pane', 'aria-label': '需要你关注' },
            h('div', { className: 'bb-pane-head' },
              h('div', { className: 'bb-rail-tabs', role: 'tablist', 'aria-label': '切换雷达或重点客户' },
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
                  h('span', { className: 'bb-rail-badge bb-num', 'data-tone': overdueFocus > 0 ? 'red' : undefined }, focusRows.length))),
              railTab === 'radar' && alertFilter !== 'handled' && shownAlerts.length > 1 && shownAlerts.length <= 200 && shownAlerts.every(row=>row.id) && h('button', {
                type: 'button', className: 'bb-btn-link', disabled: radarBusy, onClick: markShownHandled,
              }, '全标已处理')),

            railTab === 'radar' && (radarBusy || radarNote) && h('p',{
              role:radarNote?.error ? 'alert' : 'status',className:'bb-meta-line',
              style:radarNote?.error ? {color:'var(--red)'} : undefined
            },radarBusy ? '正在提交处理结果…' : radarNote.text),
            selectedPersonId && h('div', { className: 'bb-person-scope-bar' },
              h('span', null, '已按成员联动：', h('strong', null, selectedPersonName)),
              h('button', { type: 'button', className: 'bb-btn-link', onClick: () => setSelectedPersonId('') }, '查看全团队 ×')),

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
                          row.at && h('span', { className: 'bb-list-sub bb-num' }, formatTime(row.at, timezone))),
                        !done && row.drilldown && h('button', {
                          type: 'button', className: 'bb-btn-link',
                          onClick: () => onNavigate?.(row.drilldown),
                        }, alertAction(row.category), h(Icon, { name: 'arrowUpRight', size: 12 })),
                        done && row.id && h('button', {
                          type: 'button', className: 'bb-btn-link', disabled: radarBusy,
                          onClick: () => toggleAlertHandled(row, idx),
                        }, '恢复'));
                    }))
                  : h('div', { className: 'bb-empty-ok' },
                    h(Icon, { name: 'check', size: 14 }),
                    h('span', null, alertFilter === 'handled' ? '暂无已处理项' : '当前没有需要你操心的风险项')))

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
                focusRows.length > 0 && (sCount > 0 || aCount > 0) && h('div', { className: 'bb-prop-bar', style: { height: '6px' }, 'aria-label': 'S/A 客户占比分布' },
                  sCount > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'gold', style: { flex: sCount }, title: 'S 级 ' + sCount + ' 位' }),
                  aCount > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'coral', style: { flex: aCount }, title: 'A 级 ' + aCount + ' 位' })),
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
            const topMetrics = (dept.metrics || []).filter(m => !m.metricId.includes('.funnel.') || m.metricId.endsWith('.sales')).slice(0, 4);
            return h('section', { key: dept.department, className: 'bb-card' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h('span', { className: 'bb-dot', 'data-tone': st.tone }),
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
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11.5px', color: 'var(--bb-subtle)' } },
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

    async function fetchBoardJson(url, signal) {
      const timeout = AbortSignal.timeout(20000);
      const response = await fetch(url, { signal:signal ? AbortSignal.any([signal,timeout]) : timeout, cache:'no-store', headers: { accept: 'application/json' } });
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
      const [receivedAt,setReceivedAt] = useState('');
      const [healthError,setHealthError] = useState('');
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

      useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError('');
        Promise.all([
          fetchBoardJson('/api/boss-board/v1/board?range=' + range, controller.signal).then(data=>{
            if (!Array.isArray(data?.departments) || !data?.period) throw new Error('看板数据不完整，请重试。');
            return data;
          }),
          fetchBoardJson('/api/boss-board/v1/departments',controller.signal).catch(error=>{
            if ([401,403].includes(error.status)) throw error;
            return null;
          }),
        ]).then(([boardData, healthData]) => {
          if (controller.signal.aborted) return;
          setAccessDenied(null);
          setBoard(boardData);
          setHealthList(Array.isArray(healthData?.departments) ? healthData.departments : []);
          setHealthError(Array.isArray(healthData?.departments) ? '' : '部门连接状态未更新，请刷新核对。');
          setReceivedAt(new Date().toLocaleTimeString('zh-CN',{hour12:false}));
          setSelectedTab(current => {
            const visible = (boardData.departments || []).filter(d => d.status !== 'forbidden');
            if (current && (current === 'overview' || visible.some(d => d.department === current))) return current;
            const active = visible.filter(d => d.status !== 'unconfigured');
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
            setHealthOpen(false); setReceivedAt(''); setHealthError('');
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
              loginHref: failure.payload?.loginHref || '/sales/team',
            });
            if (failure.status === 401 && onSessionExpired) onSessionExpired();
            return;
          }
          setAccessDenied(null);
          setError(/[一-鿿]/.test(failure.message) ? failure.message : '看板连接中断，请重试。');
        });
        return () => controller.abort();
      }, [range, tick]);

      const refreshHealthOnly = () => {
        fetchBoardJson('/api/boss-board/v1/departments').then(res => {
          if (!Array.isArray(res?.departments)) throw new Error('状态读取失败');
          setHealthError('');
          setHealthList(res.departments);
        }).catch(error => {
          setHealthError('部门状态未更新，请刷新核对。');
          if ([401,403].includes(error.status)) {
            setHealthOpen(false);setBoard(null);setHealthList([]);setTick(v=>v+1);
          }
        });
      };

      const visibleDepts = useMemo(() => {
        const fromBoard = (board?.departments || []).filter(d => d.status !== 'forbidden');
        const map = new Map(fromBoard.map(d => [d.department, d]));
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
      const salesWorkbenchLink = visibleDepts.find(d => d.department === 'sales')?.workbenchLink || null;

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

      return h('div', { className: 'bb-root', 'data-theme': themeAttr },
        h('style', null, boardStyles),
        h('div', { className: 'bb-shell' },
          h('header', { className: 'bb-topbar' },
            h('div', { className: 'bb-top-left' },
              h('span', { className: 'bb-brand-title' }, '老板看板'),
              visibleDepts.length > 0 && h('span', { className: 'bb-vdiv', 'aria-hidden': true }),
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
                  h('span', { className: 'bb-dot', 'data-tone': tabDotTone(dept.status) }),
                  h('span', null, dept.label))),
                h('button', {
                  type: 'button',
                  role: 'tab',
                  className: 'bb-dept-tab',
                  'aria-selected': selectedTab === 'overview',
                  onClick: () => setSelectedTab('overview'),
                }, h('span', null, '全公司总览')))),

            h('div', { className: 'bb-controls' },
              receivedAt && h('span',{className:'bb-meta-line bb-num',role:'status'},loading ? '更新中…' : '读取于 ' + receivedAt),
              periodLabel && h('span', { className: 'bb-meta-line bb-num', title: (board?.period?.from || '') + ' 至 ' + (board?.period?.to || '') + ' (' + timezone + ')' }, periodLabel),
              h('div', { className: 'bb-seg', role: 'group', 'aria-label': '统计周期' },
                ...[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([val, label]) =>
                  h('button', {
                    key: val,
                    type: 'button',
                    'aria-pressed': range === val,
                    disabled:loading,
                    onClick: () => {if (range!==val) {setBoard(null);setReceivedAt('');setLoading(true);setRange(val);}},
                  }, label))),
              h('button', {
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
                onClick: () => setTick(v => v + 1),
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
