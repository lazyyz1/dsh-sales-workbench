(() => {
const bundle = {
  id: 'dsh-boss-board',
  factory(require, options) {
    const standaloneMode = options?.standalone === true;
    const { createElement: h, Component, Fragment, useEffect, useMemo, useRef, useState } = require('react');
    const panelId = 'boss-board';

    const boardStyles = `
      .bb-root {
        color-scheme: light dark;
        --bb-bg: var(--dsw-alias-bg-base, light-dark(#eef1f7, #07090e));
        --bb-surface: var(--dsw-alias-bg-layer-1, light-dark(rgba(255, 255, 255, 0.88), rgba(18, 22, 31, 0.84)));
        --bb-surface-2: var(--dsw-alias-bg-layer-2, light-dark(rgba(226, 232, 244, 0.66), rgba(6, 8, 13, 0.72)));
        --bb-sheen: light-dark(
          linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(255, 255, 255, 0.76) 100%),
          linear-gradient(180deg, rgba(255, 255, 255, 0.068) 0%, rgba(255, 255, 255, 0.018) 38%, rgba(255, 255, 255, 0.006) 100%)
        );
        --bb-highlight: light-dark(
          inset 0 1px 0 rgba(255, 255, 255, 0.98),
          inset 0 1px 0 rgba(255, 255, 255, 0.13), inset 0 0 0 0.5px rgba(255, 255, 255, 0.04)
        );
        --bb-bleed-amber: light-dark(
          radial-gradient(ellipse 85% 48% at 50% 0%, rgba(217, 119, 6, 0.08), transparent 72%),
          radial-gradient(ellipse 85% 48% at 50% 0%, rgba(251, 191, 36, 0.15), transparent 72%)
        );
        --bb-bleed-cyan: light-dark(
          radial-gradient(ellipse 85% 48% at 50% 0%, rgba(43, 96, 219, 0.07), transparent 72%),
          radial-gradient(ellipse 85% 48% at 50% 0%, rgba(96, 165, 250, 0.14), transparent 72%)
        );
        --bb-rim-amber: light-dark(rgba(217, 119, 6, 0.44), rgba(251, 191, 36, 0.52));
        --bb-rim-cyan: light-dark(rgba(43, 96, 219, 0.42), rgba(96, 165, 250, 0.54));
        --bb-ink: var(--dsw-alias-label-primary, light-dark(#0f1115, #f4f6fb));
        --bb-muted: var(--dsw-alias-label-secondary, light-dark(#56606d, #a1a9b8));
        --bb-subtle: var(--dsw-alias-label-tertiary, light-dark(#7c8594, #6c7585));
        --bb-line: var(--dsw-alias-border-l2, light-dark(rgba(15, 23, 42, 0.075), rgba(255, 255, 255, 0.095)));
        --bb-line-strong: var(--dsw-alias-border-l3, light-dark(rgba(15, 23, 42, 0.14), rgba(255, 255, 255, 0.16)));
        --bb-hover: var(--dsw-alias-interactive-bg-hover, light-dark(rgba(30, 41, 59, 0.055), rgba(255, 255, 255, 0.075)));
        --bb-brand: light-dark(#2b60db, #68a4ff);
        --bb-brand-soft: light-dark(rgba(43, 96, 219, 0.11), rgba(104, 164, 255, 0.16));
        --bb-green: light-dark(#157a4a, #4ade80);
        --bb-green-soft: light-dark(rgba(21, 122, 74, 0.12), rgba(74, 222, 128, 0.16));
        --bb-orange: light-dark(#b45309, #fbbf24);
        --bb-orange-soft: light-dark(rgba(245, 158, 11, 0.13), rgba(251, 191, 36, 0.16));
        --bb-red: light-dark(#c62828, #ff7b86);
        --bb-red-soft: light-dark(rgba(220, 38, 38, 0.11), rgba(255, 123, 134, 0.16));
        --bb-purple: light-dark(#5b4bc4, #a78bfa);
        --bb-purple-soft: light-dark(rgba(91, 75, 196, 0.11), rgba(167, 139, 250, 0.16));
        --bb-gold: light-dark(#9a5b00, #fbbf24);
        --bb-gold-soft: light-dark(rgba(245, 158, 11, 0.15), rgba(251, 191, 36, 0.18));
        --bb-coral: light-dark(#c42b3a, #ff7b86);
        --bb-coral-soft: light-dark(rgba(239, 68, 68, 0.12), rgba(255, 123, 134, 0.18));
        --bb-shadow: light-dark(0 2px 8px rgba(15, 23, 42, 0.04), 0 12px 32px rgba(0, 0, 0, 0.48));
        --bb-shadow-pop: light-dark(0 12px 32px rgba(15, 23, 42, 0.12), 0 18px 44px rgba(0, 0, 0, 0.56));
        min-height: 100%;
        background: var(--bb-bg);
        background-image:
          radial-gradient(circle at 14% 0%, color-mix(in srgb, var(--bb-brand) 9%, transparent), transparent 44%),
          radial-gradient(circle at 86% 12%, color-mix(in srgb, var(--bb-orange) 6%, transparent), transparent 38%);
        color: var(--bb-ink);
        font: 14px/1.45 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        box-sizing: border-box;
      }
      .bb-root[data-theme="dark"] { color-scheme: dark; --dsw-alias-bg-base: #07090e; --dsw-alias-bg-layer-1: rgba(18, 22, 31, 0.84); --dsw-alias-bg-layer-2: rgba(6, 8, 13, 0.72); --dsw-alias-label-primary: #f4f6fb; --dsw-alias-label-secondary: #a1a9b8; --dsw-alias-label-tertiary: #6c7585; --dsw-alias-border-l2: rgba(255, 255, 255, 0.095); --dsw-alias-border-l3: rgba(255, 255, 255, 0.16); --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.075); }
      .bb-root[data-theme="light"] { color-scheme: light; --dsw-alias-bg-base: #eef1f7; --dsw-alias-bg-layer-1: rgba(255, 255, 255, 0.88); --dsw-alias-bg-layer-2: rgba(226, 232, 244, 0.66); --dsw-alias-label-primary: #0f1115; --dsw-alias-label-secondary: #56606d; --dsw-alias-label-tertiary: #7c8594; --dsw-alias-border-l2: rgba(15, 23, 42, 0.075); --dsw-alias-border-l3: rgba(15, 23, 42, 0.14); --dsw-alias-interactive-bg-hover: rgba(30, 41, 59, 0.055); }
      .bb-root ::-webkit-scrollbar { width: 5px; height: 5px; }
      .bb-root ::-webkit-scrollbar-thumb { background: var(--bb-line-strong); border-radius: 999px; }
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

      /* Cards（Apple Liquid-Glass 折射与顶光流光） */
      .bb-card {
        background: var(--bb-sheen), var(--bb-surface);
        backdrop-filter: blur(22px) saturate(160%);
        -webkit-backdrop-filter: blur(22px) saturate(160%);
        border: 1px solid var(--bb-line);
        border-radius: 14px;
        padding: 15px 17px;
        box-shadow: var(--bb-highlight), var(--bb-shadow);
        display: grid;
        gap: 12px;
        align-content: start;
      }
      .bb-card[data-rim="amber"] { border-color: var(--bb-rim-amber); background: var(--bb-bleed-amber), var(--bb-sheen), var(--bb-surface); }
      .bb-card[data-rim="cyan"] { border-color: var(--bb-rim-cyan); background: var(--bb-bleed-cyan), var(--bb-sheen), var(--bb-surface); }
      .bb-rings-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
      .bb-ring-card {
        display: flex; align-items: center; gap: 12px; padding: 12px 14px; border-radius: 14px;
        background: var(--bb-sheen), var(--bb-surface); border: 1px solid var(--bb-line);
        box-shadow: var(--bb-highlight), var(--bb-shadow);
      }
      .bb-ring-wrap { position: relative; width: 54px; height: 54px; flex: none; display: grid; place-items: center; }
      .bb-ring-val { position: absolute; font-size: 12.5px; font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
      .bb-ring-arc { transition: stroke-dashoffset 280ms ease; }
      .bb-ring-arc[data-tone="green"] { stroke: var(--bb-green); filter: drop-shadow(0 0 5px color-mix(in srgb, var(--bb-green) 42%, transparent)); }
      .bb-ring-arc[data-tone="orange"] { stroke: var(--bb-orange); filter: drop-shadow(0 0 5px color-mix(in srgb, var(--bb-orange) 42%, transparent)); }
      .bb-ring-arc[data-tone="blue"] { stroke: var(--bb-brand); filter: drop-shadow(0 0 5px color-mix(in srgb, var(--bb-brand) 42%, transparent)); }
      .bb-ring-arc[data-tone="red"] { stroke: var(--bb-red); filter: drop-shadow(0 0 5px color-mix(in srgb, var(--bb-red) 42%, transparent)); }
      .bb-ring-meta { display: grid; gap: 2px; min-width: 0; }
      .bb-ring-meta strong { font-size: 13px; font-weight: 600; }
      .bb-ring-meta small { font-size: 11.5px; color: var(--bb-subtle); }
      .bb-prop-bar { display: flex; gap: 4px; height: 24px; width: 100%; }
      .bb-prop-seg {
        display: flex; align-items: center; justify-content: center; min-width: 14px; border-radius: 7px;
        font-size: 11px; font-weight: 600; padding: 0 6px; overflow: hidden; white-space: nowrap;
        background: var(--bb-brand-soft); border: 1px solid color-mix(in srgb, var(--bb-brand) 36%, transparent); color: var(--bb-brand);
      }
      .bb-prop-seg[data-tone="gold"] { background: var(--bb-gold-soft); border-color: color-mix(in srgb, var(--bb-gold) 38%, transparent); color: var(--bb-gold); }
      .bb-prop-seg[data-tone="coral"] { background: var(--bb-coral-soft); border-color: color-mix(in srgb, var(--bb-coral) 38%, transparent); color: var(--bb-coral); }
      .bb-prop-seg[data-tone="green"] { background: var(--bb-green-soft); border-color: color-mix(in srgb, var(--bb-green) 38%, transparent); color: var(--bb-green); }
      /* Right-sliding Read-Only Customer Drawer (Batch 1/2 Boss Penetration) */
      .bb-drawer-backdrop {
        position: fixed; inset: 0; z-index: 60;
        background: rgba(5, 7, 12, 0.56); backdrop-filter: blur(8px);
        display: flex; justify-content: flex-end;
      }
      .bb-drawer {
        width: min(500px, 96vw); height: 100%; overflow-y: auto;
        background: var(--bb-sheen), var(--bb-surface);
        backdrop-filter: blur(28px) saturate(170%); -webkit-backdrop-filter: blur(28px) saturate(170%);
        border-left: 1px solid var(--bb-line-strong);
        box-shadow: var(--bb-highlight), -18px 0 48px rgba(0, 0, 0, 0.52);
        padding: 18px 20px 28px; display: grid; gap: 14px; align-content: start;
      }
      .bb-drawer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; border-bottom: 1px solid var(--bb-line); padding-bottom: 12px; }
      .bb-drawer-head h3 { margin: 0; font-size: 16px; font-weight: 600; }
      .bb-drawer-section { display: grid; gap: 8px; padding: 12px 14px; border-radius: 12px; background: var(--bb-surface-2); border: 1px solid var(--bb-line); }
      .bb-drawer-section h4 { margin: 0; font-size: 12.5px; color: var(--bb-muted); font-weight: 600; }
      .bb-drawer-bubbles { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; max-height: 300px; overflow-y: auto; }
      .bb-drawer-bubble { padding: 8px 11px; border-radius: 11px; font-size: 13px; line-height: 1.45; border: 1px solid var(--bb-line); background: var(--bb-surface); display: grid; gap: 4px; }
      .bb-drawer-bubble[data-side="outgoing"] { background: var(--bb-brand-soft); border-color: color-mix(in srgb, var(--bb-brand) 28%, transparent); }
      .bb-drawer-bubble small { font-size: 11px; color: var(--bb-subtle); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .bb-drawer-img { max-width: 100%; max-height: 320px; border-radius: 10px; object-fit: contain; border: 1px solid var(--bb-line); }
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
        background: var(--bb-sheen), var(--bb-surface);
        border: 1px solid var(--bb-line);
        border-radius: 14px;
        padding: 14px 16px;
        box-shadow: var(--bb-highlight), var(--bb-shadow);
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
    };

    const dailyTone = text => {
      if (!text || text === '今天没业务') return '';
      if (text === '已上传') return 'green';
      if (text.includes('待确认')) return 'orange';
      if (text.includes('改动') || text.includes('待上传')) return 'blue';
      return 'orange';
    };

    function classifyFocusDate(nextAt, todayStr) {
      if (!nextAt) return { text: '待安排', tone: '' };
      const day = String(nextAt).slice(0, 10);
      if (day < todayStr) return { text: '已逾期 · ' + day.slice(5), tone: 'red' };
      if (day === todayStr) return { text: '今日待跟', tone: 'orange' };
      return { text: day.slice(5), tone: 'blue' };
    }

    function RingGaugeCard({ pct, tone = 'green', title, sub }) {
      const clamped = Math.max(0, Math.min(100, Math.round(pct)));
      const r = 21;
      const c = 2 * Math.PI * r;
      const offset = c * (1 - clamped / 100);
      return h('div', { className: 'bb-ring-card' },
        h('div', { className: 'bb-ring-wrap' },
          h('svg', { width: 54, height: 54, viewBox: '0 0 54 54', 'aria-hidden': true },
            h('circle', { cx: 27, cy: 27, r, fill: 'none', stroke: 'var(--bb-line-strong)', strokeWidth: 4.5 }),
            h('circle', {
              cx: 27, cy: 27, r, fill: 'none', strokeWidth: 4.5, strokeLinecap: 'round',
              className: 'bb-ring-arc', 'data-tone': tone,
              strokeDasharray: c.toFixed(1), strokeDashoffset: offset.toFixed(1),
              transform: 'rotate(-90 27 27)',
            })),
          h('span', { className: 'bb-ring-val' }, clamped + '%')),
        h('div', { className: 'bb-ring-meta' },
          h('strong', null, title),
          sub && h('small', { className: 'bb-num' }, sub)));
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

    function ReadOnlyCustomerDrawer({ target, onClose, onNavigate }) {
      const [detail, setDetail] = useState(null);
      const [evidence, setEvidence] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [imgPreview, setImgPreview] = useState(null);
      const [audioMap, setAudioMap] = useState({});
      const blobs = useRef([]);

      useEffect(() => {
        const controller = new AbortController();
        setLoading(true); setError(''); setDetail(null); setEvidence(null); setImgPreview(null); setAudioMap({});
        const cid = encodeURIComponent(target.id);
        Promise.all([
          bbMobileJson('/customers/' + cid, controller.signal),
          bbMobileJson('/customers/' + cid + '/evidence?limit=30', controller.signal).catch(() => null),
        ]).then(([d, ev]) => {
          if (controller.signal.aborted) return;
          setDetail(d); setEvidence(ev); setLoading(false);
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
      const stageMap = { new: '新客户', contacting: '跟进中', proposal: '方案沟通', appointed: '已预约', sleeping: '休眠', lost: '已结束', won: '已成交' };
      const messages = evidence?.messages || [];
      const recordings = evidence?.recordings || [];
      return h('div', { className: 'bb-drawer-backdrop', onClick: e => { if (e.target === e.currentTarget) onClose(); } },
        h('aside', { className: 'bb-drawer', role: 'dialog', 'aria-label': '只读客户档案抽屉' },
          h('div', { className: 'bb-drawer-head' },
            h('div', { style: { display: 'grid', gap: '4px' } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                target.grade && h('span', { className: 'bb-pill', 'data-grade': target.grade }, target.grade + ' 级'),
                h('h3', null, cust?.name || target.name),
                h('span', { className: 'bb-pill', 'data-tone': 'orange' }, '老板只读穿透')),
              h('span', { className: 'bb-meta-line' }, [cust?.wecomAccountName, cust?.ownerName && '负责：' + cust.ownerName, cust?.stage && (stageMap[cust.stage] || cust.stage)].filter(Boolean).join(' · '))),
            h('div', { style: { display: 'flex', gap: '6px', flex: 'none' } },
              target.drilldown && h('button', { type: 'button', className: 'bb-btn', onClick: () => onNavigate?.(target.drilldown) }, '工作台打开', h(Icon, { name: 'arrowUpRight', size: 13 })),
              h('button', { type: 'button', className: 'bb-btn', onClick: onClose, 'aria-label': '关闭抽屉' }, h(Icon, { name: 'x', size: 14 })))),
          loading && h('div', { className: 'bb-meta-line' }, '正在通过只读通道读取一客一档与聊天证据…'),
          error && h('div', { className: 'bb-drawer-section' },
            h('span', { className: 'bb-meta-line' }, error),
            target.drilldown && h('button', { type: 'button', className: 'bb-btn', onClick: () => onNavigate?.(target.drilldown) }, '直接跳往工作台查看', h(Icon, { name: 'arrowUpRight', size: 13 }))),
          cust && h(Fragment, null,
            h('div', { className: 'bb-drawer-section' },
              h('h4', null, '推进状态与三层标签'),
              h('div', { style: { fontSize: '13px' } }, '下一步：' + (cust.nextStep?.trim() || '未安排') + (cust.nextFollowAt ? '（' + cust.nextFollowAt + '）' : '')),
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
      const [memberQuery, setMemberQuery] = useState('');
      const [onlyIssues, setOnlyIssues] = useState(false);
      const [handledOverrides, setHandledOverrides] = useState({});
      const [radarBusy, setRadarBusy] = useState(false);
      const [teamViewMode, setTeamViewMode] = useState('members');
      const [wecomAccounts, setWecomAccounts] = useState([]);
      const [drawerCustomer, setDrawerCustomer] = useState(null);

      useEffect(() => {
        const controller = new AbortController();
        bbMobileJson('/wecom-accounts', controller.signal).then(data => {
          if (!controller.signal.aborted && Array.isArray(data?.accounts)) setWecomAccounts(data.accounts);
        }).catch(() => {});
        return () => controller.abort();
      }, []);

      const metricsById = useMemo(
        () => new Map((dept.metrics || []).map(row => [row.metricId, row])),
        [dept.metrics],
      );
      const getVal = id => metricsById.get(id)?.value ?? null;
      const getMetric = id => metricsById.get(id);

      const funnelStages = [
        { id: 'sales.funnel.wechatAdded', label: '新加好友' },
        { id: 'sales.funnel.communicationConfirmed', label: '有效沟通' },
        { id: 'sales.funnel.appointmentConfirmed', label: '预约时间' },
        { id: 'sales.funnel.diagnosisConfirmed', label: '完成诊断' },
        { id: 'sales.funnel.sales', label: '确认成交' },
        { id: 'sales.funnel.payments', label: '确认付款' },
      ].map((stage, idx) => {
        const m = getMetric(stage.id);
        return { ...stage, idx, value: m?.value ?? 0, unit: m?.unit || '项', note: m?.note || '', tone: m?.tone || 'neutral' };
      });
      const funnelMax = Math.max(1, ...funnelStages.map(s => s.value || 0));

      const members = dept.members || [];
      const memberById = useMemo(() => new Map(members.map(m => [m.personId, m])), [members]);
      const hasAttendance = members.some(m => m.attendance && m.attendance !== 'unknown');

      const focusRows = dept.focus || [];
      const todayStr = period?.to || new Date().toISOString().slice(0, 10);
      const sCount = focusRows.filter(r => r.grade === 'S').length;
      const aCount = focusRows.filter(r => r.grade === 'A').length;
      const overdueFocus = focusRows.filter(r => r.nextAt && String(r.nextAt).slice(0, 10) < todayStr).length;

      const filteredFocus = focusRows.filter(r => focusGrade === 'all' || r.grade === focusGrade);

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
        } catch { /* 保持本地已勾选状态 */ }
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
      // 雷达分三类：客户（跟钱有关）→ 人 → 系统和数据
      const alertGroup = cat => ({ customer: 'customer', people: 'people', daily: 'people', quality: 'people', system: 'system' })[cat] || 'people';
      const alertOrder = { customer: 0, people: 1, system: 2 };
      const alertRank = row => (row.category === 'system' && row.severity === 'danger')
        ? -1 : (alertOrder[alertGroup(row.category)] ?? 9);
      const alerts = useMemo(
        () => rawAlerts.filter((row, idx) => !isAlertHandled(row, idx)),
        [rawAlerts, handledOverrides],
      );
      const handledAlerts = useMemo(
        () => rawAlerts.filter((row, idx) => isAlertHandled(row, idx)),
        [rawAlerts, handledOverrides],
      );
      const sortedAlerts = useMemo(
        () => [...alerts].sort((a, b) => alertRank(a) - alertRank(b)),
        [alerts],
      );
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

      const issuePersonIds = useMemo(() => new Set(alerts.map(a => a.personId).filter(Boolean)), [alerts]);
      const filteredMembers = members.filter(m => {
        if (memberQuery.trim() && !String(m.name || '').toLowerCase().includes(memberQuery.trim().toLowerCase())) return false;
        if (onlyIssues && !issuePersonIds.has(m.personId) && !(m.screenshotUpload?.suggested > 0)) return false;
        return true;
      });

      const newLeads = getMetric('sales.newLeads');
      const wechatAdded = getMetric('sales.funnel.wechatAdded');
      const commConfirmed = getMetric('sales.funnel.communicationConfirmed');
      const salesMetric = getMetric('sales.funnel.sales');
      const payMetric = getMetric('sales.funnel.payments');
      const uploadSuggestedMetric = getMetric('v2_upload_suggested');
      const uploadWeekDoneMetric = getMetric('v2_upload_week_done');
      const followedTotal = members.reduce((sum, m) => sum + (m.businessActivity?.followed || 0), 0);
      const phoneTotal = members.reduce((sum, m) => sum + (m.businessActivity?.phoneCalls || 0), 0);
      const customerAlertsCount = alerts.filter(a => a.category === 'customer').length;
      const systemDangerCount = alerts.filter(a => a.category === 'system' && a.severity === 'danger').length;
      const dataDelayed = dept.status === 'delayed';

      const deptStatus = statusMeta[dept.status] || statusMeta.delayed;

      const v2SignalDefs = [
        { id: 'v2_redline_open', label: '待处置红线', attentionTone: 'red' },
        { id: 'v2_risky_accounts', label: '风险企微账号', attentionTone: 'orange' },
        { id: 'v2_p0_urgent', label: '需要立即联系', attentionTone: 'red' },
        { id: 'v2_p1_overdue', label: '逾期跟进', attentionTone: 'orange' },
        { id: 'v2_upload_suggested', label: '建议上传截图', attentionTone: 'orange' },
        { id: 'v2_upload_week_done', label: '本周已上传', attentionTone: '' },
        { id: 'v2_deleted_by_customer', label: '客户单删', attentionTone: 'orange' },
        { id: 'v2_single_delete_rate', label: '客户单删率', attentionTone: 'orange' },
        { id: 'v2_new_customers', label: 'V2 新增客户', attentionTone: '' },
        { id: 'v2_sa_pipeline', label: '跟进中 S/A', attentionTone: '' },
      ];
      const v2Signals = v2SignalDefs.map(def => {
        const m = getMetric(def.id);
        if (!m) return null;
        const raw = typeof m.value === 'number' && Number.isFinite(m.value) ? m.value : null;
        const isRatio = m.unit === '比例';
        const text = raw === null ? '—'
          : isRatio ? (Math.round(raw * 1000) / 10) + '%'
            : (Number.isInteger(raw) ? String(raw) : String(Math.round(raw * 10) / 10)) + (m.unit || '');
        const tone = def.attentionTone && raw !== null && raw > 0
          ? def.attentionTone
          : m.tone === 'danger' ? 'red' : m.tone === 'warning' ? 'orange' : '';
        return { id: def.id, label: m.label || def.label, text, tone, title: m.definition || m.note || undefined };
      }).filter(Boolean);
      const hasV2Alert = v2Signals.some(s => s.tone === 'red' || s.tone === 'orange');

      const uploadDone = uploadWeekDoneMetric?.value ?? 0;
      const uploadSug = uploadSuggestedMetric?.value ?? 0;
      const uploadTotal = uploadDone + uploadSug;
      const ringCards = [];
      if (uploadWeekDoneMetric?.value != null || uploadSuggestedMetric?.value != null) {
        const pct = uploadTotal > 0 ? Math.round((uploadDone / uploadTotal) * 100) : 100;
        ringCards.push({
          key: 'upload',
          pct,
          tone: pct >= 70 ? 'green' : pct >= 40 ? 'orange' : 'red',
          title: '本周传图覆盖',
          sub: '已传 ' + uploadDone + ' / 建议 ' + uploadSug + ' 户',
        });
      }
      if (focusRows.length > 0) {
        const healthy = Math.max(0, focusRows.length - overdueFocus);
        const pct = Math.round((healthy / focusRows.length) * 100);
        ringCards.push({
          key: 'focus-health',
          pct,
          tone: overdueFocus === 0 ? 'green' : pct >= 60 ? 'orange' : 'red',
          title: 'S/A 推进健康度',
          sub: overdueFocus > 0 ? '逾期 ' + overdueFocus + ' / 共 ' + focusRows.length + ' 位' : '全部按计划推进',
        });
      }
      if ((wechatAdded?.value || 0) > 0) {
        const pct = Math.min(100, Math.round(((commConfirmed?.value || 0) / wechatAdded.value) * 100));
        ringCards.push({
          key: 'comm-rate',
          pct,
          tone: pct >= 55 ? 'blue' : 'orange',
          title: '建联有效沟通率',
          sub: '有效沟通 ' + (commConfirmed?.value ?? 0) + ' / 新好友 ' + wechatAdded.value,
        });
      }

      const kpiCards = [
        {
          key: 'deals',
          label: '成交与付款',
          icon: 'wallet',
          iconTone: 'green',
          value: salesMetric?.value ?? 0,
          unit: '单',
          sub: '确认付款 ' + (payMetric?.value ?? 0) + ' 笔',
          pillText: salesMetric?.tone === 'warning' ? '部分日期缺数据' : '已核实口径',
          pillTone: salesMetric?.tone === 'warning' ? 'orange' : 'green',
          title: salesMetric?.definition,
        },
        {
          key: 'intake',
          label: '新增与建联',
          icon: 'sales',
          iconTone: '',
          value: wechatAdded?.value ?? 0,
          unit: '位新好友',
          sub: '线索 ' + (newLeads?.value ?? 0) + ' 条 · 有效沟通 ' + (commConfirmed?.value ?? 0),
          pillText: newLeads?.note || '周期统计',
          pillTone: newLeads?.tone === 'warning' ? 'orange' : 'blue',
          title: wechatAdded?.definition,
        },
        {
          key: 'activity',
          label: '聊单跟进与卡点',
          icon: 'zap',
          iconTone: systemDangerCount > 0 ? 'red' : (customerAlertsCount > 0 || dataDelayed) ? 'orange' : 'green',
          value: dataDelayed && followedTotal === 0 ? '—' : followedTotal,
          unit: dataDelayed && followedTotal === 0 ? '' : '位跟进',
          sub: '电话 ' + phoneTotal + ' 通' + (uploadWeekDoneMetric?.value != null ? ' · 本周已传 ' + uploadWeekDoneMetric.value + ' 户' : ''),
          pillText: systemDangerCount > 0
            ? '账号风控告警 ' + systemDangerCount
            : customerAlertsCount > 0
              ? '待关注卡点 ' + customerAlertsCount + ' 项'
              : (uploadSuggestedMetric?.value || 0) > 0
                ? '建议上传 ' + uploadSuggestedMetric.value + ' 户'
                : dataDelayed
                  ? '数据待同步'
                  : '跟进正常',
          pillTone: systemDangerCount > 0 ? 'red' : (customerAlertsCount > 0 || (uploadSuggestedMetric?.value || 0) > 0 || dataDelayed) ? 'orange' : 'green',
          title: '合并企微外发聊单与人工跟进（含电话录音与聊天截图上传情况）',
        },
        {
          key: 'focus',
          label: 'S / A 重点储备',
          icon: 'target',
          iconTone: 'gold',
          value: focusRows.length,
          unit: '位',
          sub: 'S 级 ' + sCount + ' · A 级 ' + aCount,
          pillText: overdueFocus > 0 ? '逾期未跟 ' + overdueFocus + ' 位' : '按计划推进',
          pillTone: overdueFocus > 0 ? 'orange' : 'blue',
          title: getMetric('sales.focus')?.definition,
        },
      ];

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

      return h(Fragment, null,
        // Status strip & quick jump
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            h('span', { className: 'bb-pill', 'data-tone': deptStatus.tone },
              h('span', { className: 'bb-dot', 'data-tone': deptStatus.tone }), deptStatus.label),
            uploadSuggestedMetric?.value != null && h('span', { className: 'bb-meta-line bb-num' },
              '建议上传截图 ' + uploadSuggestedMetric.value + ' 户 · 本周已上传 ' + (uploadWeekDoneMetric?.value ?? 0) + ' 户')),
          dept.workbenchLink && h('button', {
            type: 'button',
            className: 'bb-btn',
            onClick: () => onNavigate?.(dept.workbenchLink),
          }, '进入销售工作台', h(Icon, { name: 'arrowUpRight', size: 14 }))),

        // Layer 1: 4 Hero KPI Command Cards
        h('section', { className: 'bb-kpi-grid', 'aria-label': '销售核心结果指标' },
          ...kpiCards.map(card => h('article', { key: card.key, className: 'bb-kpi', title: card.title },
            h('div', { className: 'bb-kpi-top' },
              h('span', { className: 'bb-kpi-label' }, card.label),
              h('span', { className: 'bb-icon-tile', 'data-tone': card.iconTone || undefined },
                h(Icon, { name: card.icon, size: 16 }))),
            h('div', { className: 'bb-kpi-value bb-num' },
              h('span', null, card.value),
              card.unit && h('span', { className: 'bb-kpi-unit' }, card.unit)),
            h('div', { className: 'bb-kpi-foot' },
              h('span', { className: 'bb-num' }, card.sub),
              h('span', { className: 'bb-pill', 'data-tone': card.pillTone }, card.pillText))))),

        // Bento SVG Ring Gauges Strip
        ringCards.length > 0 && h('section', { className: 'bb-rings-grid', 'aria-label': '关键执行健康环' },
          ...ringCards.map(item => h(RingGaugeCard, { key: item.key, pct: item.pct, tone: item.tone, title: item.title, sub: item.sub }))),

        // Incremental V2 Risk & Operations Strip (keeps all legacy KPI/funnel/radar/team views untouched)
        v2Signals.length > 0 && h('section', { className: 'bb-card', 'data-rim': hasV2Alert ? 'amber' : undefined, 'aria-label': '企微风控与 V2 运营信号' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-icon-tile', 'data-tone': hasV2Alert ? 'orange' : 'green' },
                h(Icon, { name: hasV2Alert ? 'alert' : 'check', size: 15 })),
              h('h2', null, '企微风控与待办信号')),
            h('span', { className: 'bb-meta-line' }, '增量补充口径 · 原看板数据保持不变')),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' } },
            ...v2Signals.map(item => h('span', {
              key: item.id,
              className: 'bb-pill bb-num',
              'data-tone': item.tone || undefined,
              title: item.title,
            },
            item.tone && h('span', { className: 'bb-dot', 'data-tone': item.tone }),
            item.label + ' ' + item.text)))),

        // Layer 2: Asymmetric 62% Visual Funnel + 38% Alert Radar
        h('div', { className: 'bb-split-62' },
          h('section', { className: 'bb-card', 'aria-label': '销售转化漏斗' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile' }, h(Icon, { name: 'funnel', size: 15 })),
                h('h2', null, '六级转化漏斗')),
              h('span', { className: 'bb-meta-line' }, '按当时负责销售口径 · 含环节转化率')),
            h('div', { className: 'bb-funnel' },
              ...funnelStages.map((stage, i) => {
                const prev = i > 0 ? funnelStages[i - 1].value : null;
                const rate = prev && prev > 0 ? Math.round((stage.value / prev) * 100) : null;
                const pct = stage.value > 0 ? Math.max(6, Math.round((stage.value / funnelMax) * 100)) : 0;
                return h('div', { key: stage.id, className: 'bb-funnel-row', title: stage.note || undefined },
                  h('span', { className: 'bb-funnel-name' }, stage.label),
                  h('div', { className: 'bb-funnel-track' },
                    pct > 0 && h('div', { className: 'bb-funnel-bar', 'data-stage': String(i), style: { width: pct + '%' } }),
                    rate !== null && h('span', { className: 'bb-funnel-rate bb-num' }, '转化 ' + rate + '%')),
                  h('span', { className: 'bb-funnel-val bb-num' }, stage.value, h('small', null, stage.unit)));
              })),
            funnelStages.some(s => s.note) && h('div', { className: 'bb-meta-line' },
              '数据覆盖提示：' + [...new Set(funnelStages.map(s => s.note).filter(Boolean))].join(' · '))),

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
                title: '把当前列表里的提醒全部打勾标为已处理',
                onClick: markShownHandled,
              }, '全标已处理')),
            shownAlerts.length > 0
              ? h('ul', { className: 'bb-list' },
                ...shownAlerts.map((row, idx) => {
                  const done = isAlertHandled(row, idx);
                  return h('li', { key: alertKeyOf(row, idx), className: 'bb-list-row' + (done ? ' is-handled' : '') },
                    h('button', {
                      type: 'button',
                      role: 'checkbox',
                      'aria-checked': String(done),
                      'aria-label': done ? '恢复这条提醒' : '标记为已处理',
                      title: done ? '点一下恢复到待处理' : '打勾标记为已处理',
                      className: 'bb-check-btn',
                      disabled: radarBusy,
                      onClick: () => toggleAlertHandled(row, idx),
                    }, h(Icon, { name: 'check', size: 12 })),
                    h('span', { className: 'bb-dot', 'data-tone': done ? 'green' : alertDotTone(row) }),
                    h('div', { className: 'bb-list-main' },
                      h('span', { className: 'bb-list-title bb-alert-text', title: formatAlertText(row) }, formatAlertText(row)),
                      row.at && h('span', { className: 'bb-list-sub bb-num' }, formatTime(row.at, timezone))),
                    !done && row.drilldown && h('button', {
                      type: 'button',
                      className: 'bb-btn-link',
                      onClick: () => onNavigate?.(row.drilldown),
                    }, alertAction(row.category), h(Icon, { name: 'arrowUpRight', size: 13 })),
                    done && h('button', {
                      type: 'button',
                      className: 'bb-btn-link',
                      disabled: radarBusy,
                      onClick: () => toggleAlertHandled(row, idx),
                    }, '恢复'));
                }))
              : h('div', { className: 'bb-empty-ok' },
                h(Icon, { name: 'check', size: 16 }),
                h('span', null, alertFilter === 'handled' ? '暂无已处理项' : '今天没有要你操心的事')))),

        // Layer 3: Asymmetric 64% Sales Team Matrix + 36% S/A Focus Wall
        h('div', { className: 'bb-split-64' },
          h('section', { className: 'bb-card', 'aria-label': '销售团队战报与同步态' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile', 'data-tone': 'purple' }, h(Icon, { name: 'hr', size: 15 })),
                h('h2', null, '销售团队战报'),
                h('span', { className: 'bb-pill bb-num' }, teamViewMode === 'accounts' ? wecomAccounts.length + ' 个企微号' : members.length + ' 人'),
                wecomAccounts.length > 0 && h('div', { className: 'bb-chips', role: 'group', 'aria-label': '切换人员或企微号矩阵' },
                  h('button', { type: 'button', className: 'bb-chip', 'aria-pressed': teamViewMode === 'members', onClick: () => setTeamViewMode('members') }, '按人员'),
                  h('button', { type: 'button', className: 'bb-chip', 'aria-pressed': teamViewMode === 'accounts', onClick: () => setTeamViewMode('accounts') }, '按企微号'))),
              teamViewMode === 'members' && h('div', { className: 'bb-toolbar' },
                h('label', { className: 'bb-search' },
                  h(Icon, { name: 'search', size: 13 }),
                  h('input', {
                    type: 'search',
                    placeholder: '搜索姓名',
                    'aria-label': '搜索销售姓名',
                    value: memberQuery,
                    onChange: e => setMemberQuery(e.target.value),
                  })),
                h('button', {
                  type: 'button',
                  className: 'bb-chip',
                  'aria-pressed': onlyIssues,
                  onClick: () => setOnlyIssues(v => !v),
                }, '仅看有异常'))),
            teamViewMode === 'accounts'
              ? h('div', { className: 'bb-table-wrap' },
                h('table', { className: 'bb-table' },
                  h('thead', null, h('tr', null,
                    h('th', null, '企微工作号'),
                    h('th', null, '负责销售'),
                    h('th', null, '请假代管'),
                    h('th', null, '名下客户'),
                    h('th', null, '绑定状态'))),
                  h('tbody', null, ...wecomAccounts.map(acc => h('tr', { key: acc.corpId + ':' + acc.userId },
                    h('td', null, h('strong', null, acc.displayName || acc.name || acc.userId)),
                    h('td', null, acc.ownerName || '未认领'),
                    h('td', null, acc.deputy?.name ? h('span', { className: 'bb-pill', 'data-tone': 'orange' }, acc.deputy.name + ' 代管') : '—'),
                    h('td', { className: 'bb-num' }, (acc.customerCount ?? 0) + ' 户'),
                    h('td', null, h('span', { className: 'bb-pill', 'data-tone': acc.bindingStatus === 'verified' ? 'green' : 'orange' },
                      acc.bindingStatus === 'verified' ? '已验证' : acc.status || '待确认')))))))
              : filteredMembers.length > 0
              ? h('div', { className: 'bb-table-wrap' },
                h('table', { className: 'bb-table' },
                  h('thead', null, h('tr', null,
                    h('th', null, '销售'),
                    hasAttendance && h('th', null, '今日考勤'),
                    h('th', null, '截图上传情况'),
                    h('th', null, '跟进 / 电话 / 新客'),
                    h('th', null, '日报状态'))),
                  h('tbody', null, ...filteredMembers.map(row => {
                    const att = attendanceMeta[row.attendance] || attendanceMeta.unknown;
                    const up = row.screenshotUpload;
                    const act = row.businessActivity;
                    return h('tr', { key: row.personId },
                      h('td', null, h('span', { className: 'bb-person-cell' },
                        h('span', { className: 'bb-avatar', 'data-tone': String(avatarTone(row.name)) }, [...(row.name || '销')][0]),
                        row.name)),
                      hasAttendance && h('td', null, h('span', { className: 'bb-pill', 'data-tone': att.tone }, att.label)),
                      h('td', { className: 'bb-num' }, up
                        ? '建议上传 ' + (up.suggested ?? 0) + ' · 本周已传 ' + (up.weekDone ?? 0)
                        : '—'),
                      h('td', { className: 'bb-num' }, act
                        ? '跟进 ' + (act.followed ?? 0) + ' · 电话 ' + (act.phoneCalls ?? 0) + ' · 新客 ' + (act.newCustomers ?? 0)
                        : '—'),
                      h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(row.daily) }, row.daily || '—')));
                  }))))
              : h('div', { className: 'bb-empty-muted' }, memberQuery || onlyIssues ? '没有符合筛选条件的销售成员' : '暂无成员数据')),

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
            focusRows.length > 0 && (sCount > 0 || aCount > 0) && h('div', { className: 'bb-prop-bar', 'aria-label': 'S/A 客户占比分布' },
              sCount > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'gold', style: { flex: sCount } }, 'S 级 ' + Math.round((sCount / focusRows.length) * 100) + '%'),
              aCount > 0 && h('div', { className: 'bb-prop-seg', 'data-tone': 'coral', style: { flex: aCount } }, 'A 级 ' + Math.round((aCount / focusRows.length) * 100) + '%')),
            filteredFocus.length > 0
              ? h('ul', { className: 'bb-list' },
                ...filteredFocus.map(row => {
                  const ownerName = memberById.get(row.personId)?.name || '';
                  const plan = classifyFocusDate(row.nextAt, todayStr);
                  return h('li', { key: row.id },
                    h('button', {
                      type: 'button',
                      className: 'bb-focus-btn',
                      onClick: () => setDrawerCustomer({ id: row.id, name: row.name, grade: row.grade, drilldown: row.drilldown }),
                    },
                      h('span', { className: 'bb-pill', 'data-grade': row.grade }, row.grade + ' 级'),
                      h('span', { className: 'bb-list-main' },
                        h('span', { className: 'bb-list-title' }, row.name),
                        ownerName && h('span', { className: 'bb-list-sub' }, '负责：' + ownerName)),
                      h('span', { className: 'bb-pill bb-num', 'data-tone': plan.tone }, plan.text),
                      h(Icon, { name: 'chevronRight', size: 14 })));
                }))
              : h('div', { className: 'bb-empty-muted' }, '当前暂无 ' + (focusGrade === 'all' ? 'S/A' : focusGrade + ' 级') + ' 重点客户'))),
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
          return ['dark', 'light', 'auto'].includes(saved) ? saved : 'dark';
        } catch {
          return 'dark';
        }
      });

      const cycleTheme = () => {
        setTheme(cur => {
          const next = cur === 'dark' ? 'light' : cur === 'light' ? 'auto' : 'dark';
          try { if (typeof localStorage !== 'undefined') localStorage.setItem('dsh_boss_theme_mode', next); } catch {}
          return next;
        });
      };
      const themeAttr = theme === 'auto' ? undefined : theme;
      const themeLabel = theme === 'dark' ? '暗黑' : theme === 'light' ? '亮色' : '自动';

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
