    const styles = `
      ${v10Ui ? `
      /* Generated from scripts/office-theme.css */
      /* Shared defaults. The sales client scopes these to .sales-native inside its host. */
      .sales-native {
        --ui-canvas: #f8f9fb;
        --ui-bg: #ffffff;
        --ui-surface: #f8f9fb;
        --ui-recessed: #f4f5f8;
        --ui-hover: #f3f5f8;
        --ui-rail-bg: #ffffff;
        --ui-nav-bg: transparent;
        --ui-glass: rgba(255, 255, 255, .92);
        --ui-glass-strong: rgba(255, 255, 255, .98);
        --ui-ink: #111318;
        --ui-heading: #1c1f26;
        --ui-muted: #5c6370;
        --ui-subtle: #8b93a2;
        --ui-line: #eaecef;
        --ui-line-strong: #d9dde5;
        --ui-accent: #266df0;
        --ui-accent-deep: #1d58cc;
        --ui-accent-soft: color-mix(in srgb, var(--ui-accent) 8%, transparent);
        --ui-accent-stroke: color-mix(in srgb, var(--ui-accent) 24%, transparent);
        --ui-accent-glow: color-mix(in srgb, var(--ui-accent) 22%, transparent);
        --ui-on-accent: #ffffff;
        --ui-focus: var(--ui-accent);
        --ui-action-bg: var(--ui-accent);
        --ui-action-fg: var(--ui-on-accent);
        --ui-ai-accent: #4f46e5;
        --ui-ai-soft: rgba(79, 70, 229, .08);
        --ui-ai-stroke: rgba(79, 70, 229, .24);
        --ui-boss-accent: #266df0;
        --ui-boss-soft: rgba(38, 109, 240, .08);
        --ui-boss-stroke: rgba(38, 109, 240, .24);
        --ui-teal: #0d9488;
        --ui-teal-soft: rgba(13, 148, 136, .08);
        --ui-teal-stroke: rgba(13, 148, 136, .24);
        --ui-success: #18a058;
        --ui-success-soft: rgba(24, 160, 88, .08);
        --ui-danger: #e5484d;
        --ui-danger-soft: rgba(229, 72, 77, .08);
        --ui-warning: #d97706;
        --ui-warning-text: #b45309;
        --ui-success-text: #15803d;
        --ui-danger-text: #d93025;
        --ui-scroll-track: #ffffff;
        --ui-scroll-thumb: #e2e8f0;
        --ui-scroll-thumb-hover: #cbd5e1;
        --ui-scrim: rgba(17, 19, 24, .18);
        --ui-backdrop: rgba(17, 19, 24, .26);
        --ui-shadow: 0 1px 2px rgba(17, 19, 24, .035), 0 6px 20px -12px rgba(17, 19, 24, .08);
        --ui-shadow-pill: 0 2px 6px rgba(17, 19, 24, .05), 0 10px 26px -10px rgba(17, 19, 24, .12);
        --ui-shadow-popover: 0 4px 12px rgba(17, 19, 24, .06), 0 24px 52px -16px rgba(17, 19, 24, .16);
        --ui-login-shadow: 0 4px 14px rgba(17, 19, 24, .05), 0 20px 48px -18px rgba(17, 19, 24, .14);
        --ui-qr-bg: #ffffff;
        --ui-r-island: 12px;
        --ui-spring: cubic-bezier(.32, 1.18, .45, 1);
        --ui-smooth: cubic-bezier(.22, 1, .36, 1);
      }
      .sales-native[data-theme="dark"] {
        --ui-canvas: #0b0c0e;
        --ui-bg: #0b0c0e;
        --ui-surface: #111317;
        --ui-recessed: #16181d;
        --ui-hover: #1e2128;
        --ui-rail-bg: #111317;
        --ui-nav-bg: transparent;
        --ui-glass: rgba(17, 19, 23, .92);
        --ui-glass-strong: rgba(22, 24, 29, .96);
        --ui-ink: #f3f4f6;
        --ui-heading: #e4e6eb;
        --ui-muted: #98a0ad;
        --ui-subtle: #6d7482;
        --ui-line: #1e2128;
        --ui-line-strong: #2b303a;
        --ui-accent: #5c9dff;
        --ui-accent-deep: #3b82f6;
        --ui-accent-soft: color-mix(in srgb, var(--ui-accent) 13%, transparent);
        --ui-accent-stroke: color-mix(in srgb, var(--ui-accent) 28%, transparent);
        --ui-accent-glow: color-mix(in srgb, var(--ui-accent) 30%, transparent);
        --ui-on-accent: #ffffff;
        --ui-focus: #82b1ff;
        --ui-action-bg: var(--ui-accent);
        --ui-action-fg: #ffffff;
        --ui-ai-accent: #a5b4fc;
        --ui-ai-soft: rgba(165, 180, 252, .12);
        --ui-ai-stroke: rgba(165, 180, 252, .28);
        --ui-boss-accent: #5c9dff;
        --ui-boss-soft: rgba(92, 157, 255, .12);
        --ui-boss-stroke: rgba(92, 157, 255, .28);
        --ui-teal: #5eead4;
        --ui-teal-soft: rgba(94, 234, 212, .12);
        --ui-teal-stroke: rgba(94, 234, 212, .28);
        --ui-success: #30c472;
        --ui-success-soft: rgba(48, 196, 114, .12);
        --ui-danger: #f87171;
        --ui-danger-soft: rgba(248, 113, 113, .13);
        --ui-warning: #f59e0b;
        --ui-warning-text: #fcd34d;
        --ui-success-text: #6ee7b7;
        --ui-danger-text: #fca5a5;
        --ui-scroll-track: #111317;
        --ui-scroll-thumb: #394150;
        --ui-scroll-thumb-hover: #536074;
        --ui-backdrop: rgba(0, 0, 0, .56);
        --ui-shadow: 0 0 0 1px rgba(255, 255, 255, .06), 0 12px 32px rgba(0, 0, 0, .38);
        --ui-shadow-pill: 0 2px 8px rgba(0, 0, 0, .35), 0 14px 32px rgba(0, 0, 0, .48), inset 0 1px 0 rgba(255, 255, 255, .08);
        --ui-shadow-popover: 0 12px 44px rgba(0, 0, 0, .58), inset 0 1px 0 rgba(255, 255, 255, .08);
      }
      /* Preserve selected states in older embedded browsers. */
      @supports not (color: color-mix(in srgb, red, transparent)) {
        .sales-native {
          --ui-accent-soft: rgba(38, 109, 240, .08);
          --ui-accent-stroke: rgba(38, 109, 240, .24);
          --ui-accent-glow: rgba(38, 109, 240, .22);
        }
        .sales-native[data-theme="dark"] {
          --ui-accent-soft: rgba(92, 157, 255, .13);
          --ui-accent-stroke: rgba(92, 157, 255, .28);
          --ui-accent-glow: rgba(92, 157, 255, .3);
        }
      }
      /* End office theme */
      ` : `
      /* Classic theme from bd2cfa1 */
      /* Shared defaults. The sales client scopes these to .sales-native inside its host. */
      .sales-native {
        --ui-bg: #fff;
        --ui-surface: #f8f9fb;
        --ui-recessed: var(--ui-surface);
        --ui-hover: #f3f5f8;
        --ui-rail-bg: var(--ui-bg);
        --ui-nav-bg: var(--ui-rail-bg);
        --ui-ink: #111318;
        --ui-heading: #1c1f26;
        --ui-muted: #5c6370;
        --ui-subtle: #8b93a2;
        --ui-line: #eaecef;
        --ui-line-strong: #d9dde5;
        --ui-accent: #205ed2;
        --ui-accent-soft: color-mix(in srgb, var(--ui-accent) 8%, transparent);
        --ui-accent-stroke: color-mix(in srgb, var(--ui-accent) 22%, transparent);
        --ui-on-accent: #fff;
        --ui-focus: var(--ui-accent);
        --ui-action-bg: var(--ui-ink);
        --ui-action-fg: var(--ui-bg);
        --ui-success: #18a058;
        --ui-success-soft: rgba(24, 160, 88, .08);
        --ui-danger: #e5484d;
        --ui-danger-soft: rgba(229, 72, 77, .08);
        --ui-warning: #d97706;
        --ui-warning-text: #ab5a03;
        --ui-success-text: #107946;
        --ui-danger-text: #ce313e;
        --ui-scrim: #13182040;
        --ui-backdrop: rgba(17, 19, 24, .28);
        --ui-shadow: 0 2px 10px rgba(17, 19, 24, .04);
        --ui-login-shadow: 0 15px 44px -28px #19294645;
        --ui-qr-bg: #fff;
      }
      .sales-native[data-theme="dark"] {
        --ui-bg: #0b0c0e;
        --ui-surface: #111317;
        --ui-recessed: #16181d;
        --ui-hover: #1e2128;
        --ui-ink: #f3f4f6;
        --ui-heading: #e4e6eb;
        --ui-muted: #98a0ad;
        --ui-subtle: #6d7482;
        --ui-line: #1e2128;
        --ui-line-strong: #2b303a;
        --ui-accent: #5c9dff;
        --ui-accent-soft: color-mix(in srgb, var(--ui-accent) 12%, transparent);
        --ui-accent-stroke: color-mix(in srgb, var(--ui-accent) 28%, transparent);
        --ui-on-accent: #0b0c0e;
        --ui-focus: #82b1ff;
        --ui-success: #30c472;
        --ui-success-soft: rgba(48, 196, 114, .12);
        --ui-danger: #f87171;
        --ui-danger-soft: rgba(248, 113, 113, .13);
        --ui-warning: #f59e0b;
        --ui-warning-text: #fcb44c;
        --ui-success-text: #52d794;
        --ui-danger-text: #fc8686;
        --ui-backdrop: rgba(0, 0, 0, .56);
        --ui-shadow: none;
      }
      /* Preserve selected states in older embedded browsers. */
      @supports not (color: color-mix(in srgb, red, transparent)) {
        .sales-native {
          --ui-accent-soft: rgba(32, 94, 210, .08);
          --ui-accent-stroke: rgba(32, 94, 210, .22);
        }
        .sales-native[data-theme="dark"] {
          --ui-accent-soft: rgba(92, 157, 255, .12);
          --ui-accent-stroke: rgba(92, 157, 255, .28);
        }
      }
      /* End classic theme */
      `}
      /* Compatibility aliases for existing sales components, including styles-only pages. */
      .sales-native {
        --ink: var(--ui-ink);
        --heading: var(--ui-heading);
        --muted: var(--ui-muted);
        --subtle: var(--ui-subtle);
        --line: var(--ui-line);
        --line-strong: var(--ui-line-strong);
        --bg: var(--ui-bg);
        --surface: var(--ui-surface);
        --surface-hover: var(--ui-hover);
        --card: var(--ui-bg);
        --panel: var(--ui-bg);
        --glass-strong: var(--ui-bg);
        --soft: var(--ui-surface);
        --cta-bg: var(--ui-action-bg);
        --cta-fg: var(--ui-action-fg);
        --pill-active-bg: var(--ui-bg);
        --blue: var(--ui-accent);
        --blue-soft: var(--ui-accent-soft);
        --blue-stroke: var(--ui-accent-stroke);
        --green: var(--ui-success);
        --green-soft: var(--ui-success-soft);
        --orange: var(--ui-warning);
        --red: var(--ui-danger);
        --red-soft: var(--ui-danger-soft);
        --quiet: var(--ui-muted);
        --focus: var(--ui-focus);
        --warn: var(--ui-warning-text);
        --ok: var(--ui-success-text);
        --err: var(--ui-danger-text);
        --shot-in: var(--card);
        --shot-out: color-mix(in srgb, var(--ui-accent) 12%, var(--card));
        --menu-shadow: 0 8px 24px #14192019;
        --composer-shadow: 0 2px 6px #10182807;
        --toggle-knob: #fff;
        --toggle-shadow: 0 1px 2px rgba(0, 0, 0, .2);
        --modal-shadow: 0 20px 56px rgba(17, 19, 24, .16);
        --well: #f4f5f8;
        --well-hover: #eceef3;
        --line-soft: #f2f3f6;
        --track: #eceef2;
        --pill-active-shadow: 0 1px 2px rgba(17, 19, 24, 0.06);
        --green-stroke: rgba(24, 160, 88, 0.22);
        --orange-soft: rgba(217, 119, 6, 0.09);
        --orange-stroke: rgba(217, 119, 6, 0.24);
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

      /* Dark component overrides inherit the shared palette. */
      .sales-native[data-theme="dark"] {
        color-scheme: dark;
        --surface-hover: #17191f;
        --glass-strong: var(--ui-surface);
        --pill-active-bg: #22252d;
        --quiet: #adb5c1;
        --shot-in: #1b1e25;
        --shot-out: color-mix(in srgb, var(--ui-accent) 22%, var(--card));
        --modal-shadow: 0 24px 64px rgba(0, 0, 0, .56);
        --well: var(--ui-recessed);
        --well-hover: #1e2128;
        --line-soft: #171a20;
        --track: #1f2229;
        --pill-active-shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
        --green-stroke: rgba(48, 196, 114, 0.28);
        --orange-soft: rgba(245, 158, 11, 0.12);
        --orange-stroke: rgba(245, 158, 11, 0.28);
        --red-stroke: rgba(248, 113, 113, 0.28);
        --purple: #a78bfa;
        --purple-soft: rgba(167, 139, 250, 0.12);
        --purple-stroke: rgba(167, 139, 250, 0.28);
        --gold: #fbbf24;
        --gold-soft: rgba(251, 191, 36, 0.13);
        --gold-stroke: rgba(251, 191, 36, 0.30);
      }
      @supports not (color: color-mix(in srgb, red, transparent)) {
        .sales-native, .sales-native[data-theme="dark"] { --shot-out: var(--ui-accent-soft); }
      }
      .sales-native[data-theme="dark"] .sales-page,
      .sales-native[data-theme="dark"] .sales-cmdbar {
        background: var(--bg);
        color: var(--ink);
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
      .sales-native, .sales-native * {
        scrollbar-width: thin;
        scrollbar-color: var(--ui-scroll-thumb, #e2e8f0) var(--ui-scroll-track, #ffffff);
      }
      .sales-native::-webkit-scrollbar, .sales-native *::-webkit-scrollbar { width: 8px; height: 8px; }
      .sales-native::-webkit-scrollbar-track, .sales-native *::-webkit-scrollbar-track { background: var(--ui-scroll-track, #ffffff); }
      .sales-native::-webkit-scrollbar-thumb, .sales-native *::-webkit-scrollbar-thumb {
        background: var(--ui-scroll-thumb, #e2e8f0);
        border: 2px solid var(--ui-scroll-track, #ffffff);
        border-radius: 999px;
      }
      .sales-native::-webkit-scrollbar-thumb:hover, .sales-native *::-webkit-scrollbar-thumb:hover {
        background: var(--ui-scroll-thumb-hover, #cbd5e1);
      }
      @supports selector(::-webkit-scrollbar) {
        .sales-native, .sales-native * { scrollbar-width: auto; scrollbar-color: auto; }
      }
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
      /* V3.1 轻量 5 模块兜底栏（仅在未接入 Harness 路线 1 侧栏或握手超时时显示） */
      .sales-fallback-bar {
        position: sticky;
        top: 0;
        z-index: 26;
        min-height: 44px;
        padding: 0 16px;
        background: var(--bg);
        border-bottom: 1px solid var(--line);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .sales-fallback-nav {
        display: flex;
        align-items: center;
        gap: 4px;
        overflow-x: auto;
      }
      .sales-fallback-item {
        height: 30px;
        padding: 0 11px;
        border: 0;
        border-radius: 7px;
        background: transparent;
        color: var(--muted);
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        white-space: nowrap;
      }
      .sales-fallback-item:hover { background: var(--surface-hover); color: var(--ink); }
      .sales-fallback-item[aria-current="page"] { background: var(--blue-soft); color: var(--blue); font-weight: 600; }
      .sales-fallback-tools { display: flex; align-items: center; gap: 6px; flex: none; }
      .sales-module-shell {
        max-width: 1120px;
        width: 100%;
        margin: 0 auto;
        padding: 20px 24px 32px;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }
      .sales-module-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding-bottom: 12px;
        border-bottom: 1px solid var(--line);
      }
      .sales-module-head h2 { margin: 0; font-size: 17px; font-weight: 600; color: var(--heading); }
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
      .sales-gap-ask-btn:hover { background: var(--blue); color: var(--ui-on-accent); }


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
      .sales-item-title > span:first-child { min-width: 0; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
      .sales-item-title { display: flex; align-items: center; gap: 5px; font-size: 13px; font-weight: 600; color: var(--ink); }
      .sales-row-headline svg { vertical-align: -2px; margin-right: 4px; }
      .sales-row-headline { font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-row-meta { font-size: 11px; color: var(--subtle); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-item-side { display: grid; justify-items: end; gap: 4px; font-size: 11px; color: var(--subtle); font-variant-numeric: tabular-nums; flex: none; }

      /* 1-Line Attio Borderless Inline Property Strip (Zero Heavy Box Bloat) */
      .sales-ctx-strip {
        display: flex; align-items: center; gap: 2px; flex-wrap: wrap;
        margin-left: -6px;
      }
      .sales-ctx-chip {
        position: relative;
        display: inline-flex; align-items: center; gap: 5px;
        min-height: 26px; padding: 2px 8px; border-radius: 6px;
        background: transparent; border: 1px solid transparent;
        font-size: 12px; color: var(--heading); max-width: 100%;
        transition: background 110ms ease, border-color 110ms ease;
      }
      .sales-ctx-chip + .sales-ctx-chip::before {
        content: ""; position: absolute; left: -1px; top: 6px; bottom: 6px;
        width: 1px; background: var(--line);
      }
      .sales-ctx-chip:hover { background: var(--surface); border-color: var(--line); }
      .sales-ctx-chip:hover::before, .sales-ctx-chip:hover + .sales-ctx-chip::before { opacity: 0; }
      .sales-ctx-k { color: var(--subtle); font-size: 11px; flex: none; }
      .sales-ctx-val { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 240px; }
      .sales-ctx-btn {
        display: inline-flex; align-items: center; gap: 3px;
        border: 0; background: transparent; color: var(--ink); font: inherit; font-weight: 500;
        padding: 0 2px; border-radius: 4px; cursor: pointer; max-width: 240px;
      }
      .sales-ctx-btn span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-ctx-btn:hover { color: var(--blue); }
      .sales-ctx-caret { color: var(--subtle); font-size: 10px; opacity: 0.65; }

      .sales-composer-chips {
        display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
      }
      .sales-composer-dates {
        display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap;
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
        transition: background 110ms ease;
      }
      .sales-portrait-card:hover { background: var(--surface); }
      .sales-portrait-card:last-child { border-bottom: 0; }
      .sales-portrait-card.is-empty-card { background: transparent; }
      .sales-portrait-card.is-empty-card:hover { background: var(--surface); }
      .sales-portrait-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11px; color: var(--subtle); }
      .sales-portrait-head .sales-actions { opacity: 0.35; transition: opacity 120ms ease; }
      .sales-portrait-card:hover .sales-portrait-head .sales-actions,
      .sales-portrait-card:focus-within .sales-portrait-head .sales-actions { opacity: 1; }
      .sales-portrait-label { display: inline-flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .sales-portrait-val { font-size: 12.5px; font-weight: 500; line-height: 1.45; color: var(--ink); }
      .sales-portrait-val.is-empty { color: var(--subtle); font-weight: 400; font-size: 12px; }
      .sales-portrait-quote { font-size: 11px; color: var(--muted); padding-left: 8px; border-left: 2px solid var(--line-strong); }
      .sales-portrait-cand {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
        padding: 5px 8px; border-radius: 6px; background: var(--orange-soft); color: var(--orange);
        border: 1px solid var(--orange-stroke); font-size: 11px;
      }

      /* 四组客户事实画像（PC 工作台，沿用现有配色与深色模式变量） */
      .sales-facts-wrap { display: grid; gap: 10px; min-width: 0; max-width: 100%; overflow-wrap: anywhere; }
      .sales-facts-head {
        display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;
        padding: 10px 12px; border-radius: var(--radius); background: var(--bg); border: 1px solid var(--line);
      }
      .sales-facts-progress { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
      .sales-facts-changes {
        display: grid; gap: 6px; padding: 10px 12px; border-radius: var(--radius);
        background: var(--surface); border: 1px solid var(--line);
      }
      .sales-facts-changes-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .sales-facts-changes-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 5px; }
      .sales-facts-changes-list li { display: flex; align-items: flex-start; gap: 6px; font-size: 12px; color: var(--ink); }
      .sales-facts-groups { display: grid; gap: 10px; }
      .sales-facts-group {
        display: grid; gap: 6px; padding: 10px 12px; border-radius: var(--radius);
        background: var(--surface); border: 1px solid var(--line);
      }
      .sales-facts-group-title { margin: 0; font-size: 12.5px; font-weight: 600; color: var(--heading); }
      .sales-facts-fields { display: grid; gap: 7px; }
      .sales-facts-field {
        display: grid; gap: 6px; padding: 9px 11px; border-radius: var(--radius-sm);
        background: var(--bg); border: 1px solid var(--line-soft);
      }
      .sales-facts-field-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
      .sales-facts-field-label { font-size: 12px; font-weight: 600; color: var(--muted); }
      .sales-facts-restricted { margin: 0; font-size: 12px; color: var(--muted); font-style: italic; }
      .sales-facts-entries { display: grid; gap: 6px; }
      .sales-facts-entry {
        display: grid; gap: 5px; padding: 7px 9px; border-radius: var(--radius-sm);
        background: var(--surface); border: 1px solid var(--line-soft);
      }
      .sales-facts-entry[data-kind="candidate"] { background: var(--orange-soft); border-color: var(--orange-stroke); }
      .sales-facts-entry-top { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
      .sales-facts-entry-val { font-size: 12.5px; font-weight: 500; color: var(--ink); line-height: 1.45; overflow-wrap: anywhere; }
      .sales-facts-entry-ops { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
      .sales-facts-missing { display: grid; gap: 6px; }
      .sales-facts-missing-toggle {
        width: 100%; min-height: 36px; padding: 7px 10px; border-radius: var(--radius-sm);
        border: 1px dashed var(--line-strong); background: var(--surface); color: var(--muted);
        text-align: left; font-size: 12px; line-height: 1.45; overflow-wrap: anywhere;
      }
      .sales-facts-missing-toggle:hover { background: var(--surface-hover); color: var(--ink); }
      .sales-facts-missing-list { display: grid; gap: 6px; }
      .sales-facts-missing-item {
        display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px;
        padding: 6px 10px; border-radius: var(--radius-sm); background: var(--bg); border: 1px solid var(--line);
      }
      .sales-facts-grade-hint {
        display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px;
        padding: 4px 9px; border-radius: var(--radius-sm);
        border: 1px solid var(--orange-stroke); background: var(--orange-soft); color: var(--ink);
        font-size: 12px; text-align: left; max-width: 100%; overflow-wrap: anywhere;
      }
      .sales-facts-grade-hint:hover { filter: brightness(0.97); }
      .sales-facts-ev-list { display: grid; gap: 10px; }
      .sales-facts-ev-card {
        display: grid; gap: 6px; padding: 10px 12px; border-radius: var(--radius-sm);
        background: var(--surface); border: 1px solid var(--line); overflow-wrap: anywhere;
      }
      .sales-facts-ev-quote {
        margin: 0; padding: 7px 10px; border-radius: 6px; background: var(--bg);
        border-left: 3px solid var(--blue); color: var(--ink); font-size: 12.5px; line-height: 1.5;
      }
      .sales-facts-ev-meta { font-size: 11.5px; color: var(--muted); }
      .sales-events li.v-match { border-color: var(--blue); box-shadow: 0 0 0 2px var(--blue-soft); border-radius: 6px; padding: 6px 8px; }
      @media (pointer: coarse), (max-width: 640px) {
        .sales-facts-wrap button, .sales-facts-grade-hint, .sales-facts-ev-card button { min-height: 40px; min-width: 40px; }
      }

      /* Restrained Sections, AI Strip (2px Cobalt Left Bar), Key Facts */
      .sales-soft-card, .sales-section {
        padding: 14px 16px; border-radius: var(--radius);
        background: var(--surface); border: 1px solid var(--line);
        display: grid; gap: 10px;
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
      .sales-ai-accept:hover:not(:disabled) { background: var(--blue); color: var(--ui-on-accent); border-color: var(--blue); }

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
      .sales-evidence-stream { display: grid; gap: 12px; }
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
      .sales-v2-evidence { list-style: none; margin: 0; padding: 0; display: grid; gap: 15px; }
      .sales-v2-evidence li { max-width: 88%; font-size: 14px; line-height: 1.6; min-width: 0; display: grid; justify-items: start; justify-self: start; gap: 5px; }
      .sales-v2-evidence li[data-side="sales"] { justify-self: end; justify-items: end; }
      .sales-v2-evidence li p { margin: 0; padding: 8px 12px; border-radius: 2px 10px 10px 10px; background: var(--surface); border: 1px solid var(--line); white-space: pre-wrap; overflow-wrap: anywhere; max-width: 100%; box-sizing: border-box; }
      .sales-v2-evidence li[data-side="sales"] p { background: var(--blue-soft); border-color: var(--blue-stroke); border-radius: 10px 2px 10px 10px; }
      .sales-v2-evidence li small { grid-row: 1; font-size: 11.5px; color: var(--muted); }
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
      .sales-events { list-style: none; margin: 0; padding: 0 0 0 14px; border-left: 1px solid var(--line); display: grid; gap: 10px; }
      .sales-events li { position: relative; padding: 0; font-size: 12.5px; display: grid; gap: 2px; line-height: 1.5; }
      .sales-events li::before {
        content: ""; position: absolute; left: -18px; top: 6px;
        width: 7px; height: 7px; border-radius: 50%; background: var(--line-strong); border: 2px solid var(--bg);
      }
      .sales-events li:first-child::before { background: var(--blue); }

      /* ======================================================================
         Reports, Daily & Feishu Customer Master Workspace
         ====================================================================== */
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

      /* Visual Reports Funnel Strip (Boss Board 3px Top Semantic Accent Twin) & Inline Cell Bars */
      .sales-report-funnel {
        padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--radius);
        background: var(--bg); display: grid; gap: 12px;
      }
      .sales-funnel-steps {
        display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));
        border: 1px solid var(--line); border-radius: 9px; overflow: hidden; background: var(--bg);
      }
      .sales-funnel-step {
        padding: 13px 16px; background: var(--bg);
        border-left: 1px solid var(--line);
        box-shadow: inset 0 3px var(--step-accent, var(--blue));
        display: grid; gap: 5px;
      }
      .sales-funnel-step:first-child { border-left: 0; }
      .sales-funnel-step[data-tone="blue"] { --step-accent: var(--blue); }
      .sales-funnel-step[data-tone="green"] { --step-accent: var(--green); }
      .sales-funnel-step[data-tone="teal"] { --step-accent: var(--ui-teal, #0d9488); }
      .sales-funnel-step[data-tone="indigo"] { --step-accent: var(--ui-ai-accent, #4f46e5); }
      .sales-funnel-step[data-tone="orange"] { --step-accent: var(--orange); }
      .sales-funnel-step[data-tone="red"] { --step-accent: var(--red); }
      .sales-funnel-step-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 12px; color: var(--muted); }
      .sales-funnel-step strong { font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; color: var(--step-accent, var(--ink)); }
      .ds-metric-label { display:inline-flex; align-items:center; color:var(--muted); font-size:12.5px; gap:6px; font-weight: 500; }
      .ds-metric-label svg { width:14px; height:14px; color:var(--step-accent, var(--blue)); }
      .sales-redline-kpi-band {
        display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
        border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden;
        background: var(--bg); margin-bottom: 12px;
      }
      .sales-redline-kpi-band .sales-funnel-step { padding: 13px 16px; }
      .sales-team-cohort-grid {
        display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px;
      }
      .sales-team-cohort-card {
        padding: 12px 14px; border: 1px solid var(--line); border-radius: 9px;
        background: var(--surface); display: grid; gap: 6px;
      }
      .sales-team-cohort-nums {
        display: flex; flex-wrap: wrap; gap: 10px 16px; font-size: 12px; color: var(--muted);
      }
      .sales-team-cohort-nums b { font-size: 15px; color: var(--heading); margin-right: 3px; font-variant-numeric: tabular-nums; }
      @media (max-width: 1020px) {
        .sales-funnel-steps { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .sales-funnel-step:nth-child(3) { border-left: 0; border-top: 1px solid var(--line); }
        .sales-funnel-step:nth-child(4) { border-top: 1px solid var(--line); }
        .sales-team-cohort-grid { grid-template-columns: 1fr; }
      }
      @media (max-width: 680px) {
        .sales-funnel-steps, .sales-redline-kpi-band { grid-template-columns: 1fr; }
        .sales-funnel-step, .sales-redline-kpi-band .sales-funnel-step { border-left: 0; border-top: 1px solid var(--line); }
        .sales-funnel-step:first-child, .sales-redline-kpi-band .sales-funnel-step:first-child { border-top: 0; }
      }
      .ds-setup-hint { display:grid; justify-items:start; gap:8px; padding:18px; background:var(--surface); border-radius:10px; border:1px solid var(--line); }
      .ds-setup-hint strong { font-size:14px; }
      .sales-cell-bar { display: grid; gap: 4px; min-width: 72px; }
      .sales-cell-bar-val { font-weight: 500; font-variant-numeric: tabular-nums; color: var(--ink); }
      .sales-cell-track { height: 4px; border-radius: 99px; background: var(--track); overflow: hidden; }
      .sales-cell-fill { height: 100%; border-radius: 99px; background: var(--blue); }
      .sales-cell-fill[data-tone="green"] { background: var(--green); }
      .sales-cell-fill[data-tone="purple"] { background: var(--purple); }
      .sales-cell-fill[data-tone="orange"] { background: var(--orange); }

      /* Clean Linear/iOS Toggle Switch for Slim Settings */
      .sales-switch-row {
        display: flex; align-items: center; justify-content: space-between; gap: 20px;
        min-height: 48px; padding: 11px 0; border-bottom: 1px solid var(--line-soft); cursor: pointer;
      }
      .sales-switch-row:last-child { border-bottom: 0; }
      .sales-switch-copy { display: grid; gap: 2px; min-width: 0; flex: 1; }
      .sales-switch-copy span { font-size: 13px; font-weight: 500; color: var(--ink); line-height: 1.4; }
      .sales-switch-copy small { font-size: 11.5px; color: var(--subtle); line-height: 1.45; }
      .sales-switch-input {
        appearance: none; -webkit-appearance: none; flex: none;
        width: 34px; height: 20px; border-radius: 99px; background: var(--line-strong);
        position: relative; cursor: pointer; transition: background 140ms ease; margin: 0;
      }
      .sales-switch-input::after {
        content: ""; position: absolute; top: 2px; left: 2px;
        width: 16px; height: 16px; border-radius: 50%; background: var(--toggle-knob);
        box-shadow: var(--toggle-shadow); transition: transform 140ms ease;
      }
      .sales-switch-input:checked { background: var(--blue); }
      .sales-switch-input:checked::after { transform: translateX(14px); }
      .sales-switch-input:disabled { opacity: 0.45; cursor: not-allowed; }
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

      /* ======================================================================
         Antigravity / Harness Native Flat-Row Overlay Modals & Settings Center
         ====================================================================== */
      .sales-modal-box {
        border: 1px solid var(--line-strong); border-radius: 12px; padding: 18px 20px;
        width: min(760px, calc(100vw - 32px)); max-height: 88vh; overflow: auto;
        background: var(--glass-strong); color: var(--ink);
        box-shadow: var(--modal-shadow);
        outline: none;
      }
      .sales-modal-box:focus { outline: none; }
      .sales-modal-box::backdrop { background: var(--ui-backdrop); }
      .sales-modal-box[data-variant="settings"] {
        width: min(940px, calc(100vw - 36px));
        height: min(690px, calc(100vh - 48px));
        padding: 0; overflow: hidden;
      }
      .sales-modal-box[data-variant="cmdk"] { width: min(540px, calc(100vw - 32px)); padding: 12px; }

      .sales-set { display: grid; grid-template-columns: 212px minmax(0, 1fr); height: 100%; min-height: 520px; }
      .sales-set-nav {
        padding: 16px 10px 14px; background: var(--surface); border-right: 1px solid var(--line);
        display: flex; flex-direction: column; gap: 1px; overflow-y: auto;
      }
      .sales-set-nav h2 { margin: 0 10px 6px; font-size: 13.5px; font-weight: 600; color: var(--ink); letter-spacing: -0.01em; }
      .sales-set-group { font-size: 11px; font-weight: 500; color: var(--subtle); padding: 12px 10px 4px; }
      .sales-set-item {
        display: flex; align-items: center; gap: 8px; height: 31px; padding: 0 10px;
        border-radius: 7px; border: 0; background: transparent; color: var(--muted);
        font: inherit; font-size: 12.5px; font-weight: 500; cursor: pointer; text-align: left; text-decoration: none;
        transition: background 110ms ease, color 110ms ease;
      }
      .sales-set-item svg { opacity: 0.72; flex: none; }
      .sales-set-item:hover { background: var(--well); color: var(--ink); }
      .sales-set-item:hover svg { opacity: 0.92; }
      /* Clean Harness / Antigravity flat neutral active pill — zero box border or drop shadow */
      .sales-set-item[aria-current="page"] {
        background: var(--well-hover); color: var(--ink); font-weight: 600;
        border: 0; box-shadow: none;
      }
      .sales-set-item[aria-current="page"] svg { opacity: 1; color: var(--ink); }
      .sales-set-badge { margin-left: auto; padding: 0 5px; height: 17px; border-radius: 5px; background: var(--orange-soft); color: var(--orange); font-size: 10.5px; font-weight: 600; display: inline-flex; align-items: center; }
      .sales-set-admin-link { margin-top: auto; padding-top: 0; }
      .sales-set-logout { margin-top: 2px; color: var(--red); }
      .sales-set-nav .sales-set-logout:first-of-type { margin-top: auto; }
      .sales-set-admin-link + .sales-set-logout { margin-top: 2px; }

      .sales-set-main {
        padding: 24px 32px 36px; overflow-y: auto; display: flex; flex-direction: column; gap: 0;
        background: var(--bg);
      }
      /* Universal clean form control normalization inside Settings — zero raw browser inputs */
      .sales-set-main input:not([type="checkbox"]):not([type="radio"]):not([type="file"]),
      .sales-set-main select,
      .sales-set-main textarea {
        height: 31px; padding: 0 10px; border-radius: 7px;
        border: 1px solid var(--line-strong); background: var(--bg); color: var(--ink);
        font: inherit; font-size: 12.5px; line-height: 1.4;
        transition: border-color 120ms ease, box-shadow 120ms ease;
      }
      .sales-set-main textarea { height: auto; padding: 7px 10px; line-height: 1.5; }
      .sales-set-main input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):focus,
      .sales-set-main select:focus,
      .sales-set-main textarea:focus {
        outline: none; border-color: var(--blue); box-shadow: 0 0 0 2.5px var(--blue-soft);
      }
      .sales-set-main input:disabled,
      .sales-set-main select:disabled,
      .sales-set-main textarea:disabled { opacity: 0.52; cursor: not-allowed; }

      .sales-set-head {
        display: grid; gap: 4px; position: relative;
        padding: 0 36px 16px 0; margin-bottom: 6px;
        border-bottom: 1px solid var(--line);
      }
      .sales-set-close { position: absolute; right: 0; top: -2px; }
      .sales-set-close .sales-icon-button { border: 0; background: transparent; color: var(--muted); }
      .sales-set-close .sales-icon-button:hover { background: var(--well); color: var(--ink); }
      .sales-set-crumb { border: 0; background: transparent; color: var(--blue); font: inherit; font-size: 12px; font-weight: 500; padding: 0; cursor: pointer; justify-self: start; }
      .sales-set-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sales-set-title h1 { margin: 0; font-size: 17px; font-weight: 600; color: var(--ink); letter-spacing: -0.02em; }
      .sales-set-head p { margin: 0; font-size: 12.5px; color: var(--muted); line-height: 1.5; }

      /* Flat Native Hairline Section & Row Primitives (ZERO box-in-box nesting) */
      .sales-set-stack { display: grid; gap: 0; }
      .sales-nset-section { display: grid; gap: 0; }
      .sales-nset-section + .sales-nset-section,
      .sales-nset-section + .sales-nset-disclosure,
      .sales-nset-disclosure + .sales-nset-section { margin-top: 12px; }
      .sales-nset-heading {
        display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
        padding: 14px 0 8px; border-bottom: 1px solid var(--line);
      }
      .sales-nset-section:first-child > .sales-nset-heading { padding-top: 6px; }
      .sales-nset-heading h3 {
        margin: 0; font-size: 12px; font-weight: 600; color: var(--muted); letter-spacing: 0.01em;
      }
      .sales-nset-heading small { font-size: 11.5px; color: var(--subtle); font-weight: 400; }

      .sales-nset-row {
        display: flex; align-items: center; justify-content: space-between; gap: 20px;
        min-height: 50px; padding: 11px 0; border-bottom: 1px solid var(--line-soft);
      }
      .sales-nset-row:last-child { border-bottom: 0; }
      .sales-nset-row.is-top { align-items: flex-start; }
      .sales-nset-row.is-stack { flex-direction: column; align-items: stretch; gap: 8px; padding: 12px 0; }
      .sales-nset-row.is-clickable {
        width: 100%; border: 0; border-bottom: 1px solid var(--line-soft); background: transparent;
        color: var(--ink); font: inherit; text-align: left; cursor: pointer;
        border-radius: 0; transition: background 110ms ease;
      }
      .sales-nset-row.is-clickable:hover {
        background: var(--surface);
        box-shadow: -10px 0 0 var(--surface), 10px 0 0 var(--surface);
        border-radius: 6px;
      }
      .sales-nset-row.is-clickable:last-child { border-bottom: 0; }

      .sales-nset-meta { display: grid; gap: 2px; min-width: 0; flex: 1; }
      .sales-nset-label { font-size: 13px; font-weight: 500; color: var(--ink); line-height: 1.4; display: inline-flex; align-items: center; gap: 7px; flex-wrap: wrap; }
      .sales-nset-sub { font-size: 11.5px; color: var(--subtle); line-height: 1.45; margin: 0; overflow-wrap: anywhere; }
      .sales-nset-ctrl { display: flex; align-items: center; gap: 8px; flex-shrink: 0; flex-wrap: wrap; justify-content: flex-end; }
      .sales-nset-val { font-size: 12.5px; color: var(--heading); font-weight: 500; text-align: right; }
      .sales-nset-input-md { width: 240px; max-width: 100%; }
      .sales-nset-input-sm { width: 240px; max-width: 100%; font-variant-numeric: tabular-nums; }
      .sales-nset-inline-form { display: flex; align-items: center; gap: 8px; width: 100%; }
      .sales-nset-inline-form input { flex: 1; min-width: 0; }

      .sales-nset-status {
        display: inline-flex; align-items: center; gap: 6px;
        font-size: 12px; font-weight: 500; color: var(--muted); white-space: nowrap;
      }
      .sales-nset-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--subtle); flex: none; }
      .sales-nset-status[data-tone="green"] { color: var(--green); }
      .sales-nset-status[data-tone="green"] .sales-nset-dot { background: var(--green); }
      .sales-nset-status[data-tone="orange"] { color: var(--orange); }
      .sales-nset-status[data-tone="orange"] .sales-nset-dot { background: var(--orange); }
      .sales-nset-status[data-tone="red"] { color: var(--red); }
      .sales-nset-status[data-tone="red"] .sales-nset-dot { background: var(--red); }
      .sales-nset-icon {
        width: 28px; height: 28px; border-radius: 7px; flex: none;
        display: inline-flex; align-items: center; justify-content: center;
        background: var(--surface); color: var(--heading);
      }
      .sales-nset-chev { color: var(--subtle); font-size: 14px; line-height: 1; margin-left: 2px; }
      .sales-nset-code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px; color: var(--heading); background: var(--surface);
        padding: 3px 8px; border-radius: 6px; overflow-wrap: anywhere;
      }

      /* Clean Flat Tree Browser & Collapsible Disclosures (NO nested card chrome) */
      .sales-nset-tree {
        padding: 10px 0 6px; border-bottom: 1px solid var(--line-soft); display: grid; gap: 6px;
      }
      .sales-nset-tree-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        font-size: 11.5px; color: var(--subtle); padding: 4px 0;
      }
      .sales-nset-disclosure {
        padding: 11px 0; border-top: 1px solid var(--line-soft); border-bottom: 1px solid var(--line-soft);
        display: grid; gap: 8px;
      }
      .sales-nset-disclosure + .sales-nset-disclosure { border-top: 0; }
      .sales-nset-disclosure > summary {
        cursor: pointer; list-style: none; font-size: 12.5px; font-weight: 500; color: var(--heading);
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
      }
      .sales-nset-disclosure > summary::-webkit-details-marker { display: none; }
      .sales-nset-disclosure > summary::after { content: "▸"; color: var(--subtle); font-size: 12px; transition: transform 130ms ease; }
      .sales-nset-disclosure[open] > summary::after { transform: rotate(90deg); }
      .sales-nset-disclosure-body { padding: 4px 0 4px 12px; border-left: 2px solid var(--line-soft); display: grid; gap: 8px; }

      /* Flat Member / Account Rows (PeoplePanel & WecomAccountsManager) */
      .sales-nset-member {
        display: grid; gap: 6px; padding: 12px 0; border-bottom: 1px solid var(--line-soft);
        background: transparent; border-top: 0; border-left: 0; border-right: 0; border-radius: 0;
      }
      .sales-nset-member:last-of-type { border-bottom: 0; }
      .sales-nset-member-name { font-size: 13px; font-weight: 600; color: var(--ink); line-height: 1.35; }
      .sales-nset-member-bar {
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
      }
      .sales-nset-member-controls {
        display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
      }
      .sales-nset-member-controls label {
        display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--muted);
      }
      .sales-nset-acc-fields {
        display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr) auto; gap: 8px; align-items: end;
      }
      .sales-nset-acc-fields label { display: grid; gap: 4px; font-size: 11px; line-height: 1.35; color: var(--subtle); }
      .sales-nset-acc-fields input, .sales-nset-acc-fields select { width: 100%; }
      .sales-work-id.sales-nset-member { margin:10px 0; padding:14px; border:1px solid var(--line); border-radius:12px; gap:11px; }
      .sales-work-id[data-alert=true] { border-left:3px solid var(--orange); }
      .sales-work-id summary { color:var(--blue); cursor:pointer; font-size:12px; }
      .sales-work-id[data-alert=true] summary { color:var(--warn); }
      .sales-work-id details .sales-nset-acc-fields { display:flex; gap:10px; flex-wrap:wrap; }
      .sales-work-id details label { flex:1 1 126px; }
      .sales-id-primary { padding:3px 7px; border-radius:6px; color:var(--blue); background:var(--blue-soft); }
      .sales-acl-stages { display:flex; gap:8px; flex-wrap:wrap; padding:12px 0 6px; font-size:12px; }
      .sales-acl-stages span { border-radius:7px; background:var(--orange-soft); color:var(--warn); padding:5px 9px; }
      .sales-acl-stages [data-ok=true] { background:var(--green-soft); color:var(--ok); }
      .sales-acq { display:grid; grid-template-columns:repeat(auto-fit,minmax(128px,1fr)); gap:14px;
        margin:8px 0 16px; padding:16px; border-radius:12px; border:1px solid var(--line); background:var(--surface); }
      .sales-acq b { font-size:20px; margin-right:4px; font-variant-numeric:tabular-nums; }
      .sales-acq div:nth-child(2) b { color:var(--blue); }
      .sales-acq small:first-child { display:block; margin-bottom:6px; }
      .sales-acq small,.sales-acq p { color:var(--muted); font-size:12px; }
      .sales-acq p { grid-column:1/-1; margin:0; border-top:1px solid var(--line); padding-top:10px; }

      /* Segmented 2-option AI Mode Picker (Zero bulky card boxes) */
      .sales-nset-choices {
        display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 10px 0 6px;
      }
      .sales-nset-choice {
        padding: 11px 13px; border-radius: 8px; border: 1px solid var(--line); background: transparent;
        color: var(--ink); font: inherit; text-align: left; display: grid; gap: 3px; cursor: pointer;
        transition: border-color 120ms ease, background 120ms ease;
      }
      .sales-nset-choice:hover { background: var(--surface); border-color: var(--line-strong); }
      .sales-nset-choice[aria-pressed="true"] { border-color: var(--blue); background: var(--blue-soft); }
      .sales-nset-choice strong { font-size: 12.5px; font-weight: 600; color: var(--ink); }
      .sales-nset-choice small { font-size: 11.5px; color: var(--muted); line-height: 1.45; }

      /* Knowledge preview */
      .sales-nset-quote {
        margin: 8px 0 0; padding: 2px 0 2px 12px; border-left: 2px solid var(--line-strong);
        display: grid; gap: 5px;
      }
      .sales-nset-quote a { font-size: 12.5px; font-weight: 600; color: var(--blue); text-decoration: none; }
      .sales-nset-quote a:hover { text-decoration: underline; }
      .sales-nset-quote p { margin: 0; font-size: 12.5px; color: var(--muted); line-height: 1.6; }

      .sales-nset-footer {
        display: flex; align-items: center; justify-content: flex-end; gap: 8px;
        margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--line);
      }
      .sales-nset-hint { margin: 6px 0 0; font-size: 11.5px; color: var(--subtle); line-height: 1.5; }
      .sales-nset-rate { font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--ink); }
      .sales-nset-grid2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; padding: 10px 0; }
      .sales-nset-grid2 label { display: grid; gap: 4px; font-size: 11.5px; color: var(--muted); }
      .sales-nset-grid2 input, .sales-nset-grid2 select { width: 100%; }

      /* Keep backwards-compatible flat styling if legacy classes appear anywhere in Settings */
      .sales-set-card { padding: 0; border-radius: 0; background: transparent; border: 0; display: grid; gap: 0; }
      .sales-set-card h3 { margin: 0; padding: 14px 0 8px; border-bottom: 1px solid var(--line); font-size: 12px; font-weight: 600; color: var(--muted); }
      .sales-set-field { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
      .sales-readonly { border: 0; padding: 0; margin: 0; }
      .sales-readonly-note { margin: 0 0 10px; padding: 8px 12px; border-radius: 7px; background: var(--orange-soft); color: var(--orange); font-size: 12px; }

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
        .sales-deal-form, .sales-funnel-steps { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      }
      @media (max-width: 680px) {
        .sales-deal-form, .sales-funnel-steps { grid-template-columns: 1fr; }
      }
      /* Follow-up queue and task-specific result controls. */
      .sales-plan-dialog small { color: var(--muted); font-size: 11.5px; font-weight: 400; }
      .sales-plan-row:hover { background: var(--surface-hover); }
      .sales-plan-row:disabled { opacity: .6; cursor: default; }
      .sales-plan-panel .sales-actions { flex-wrap: wrap; }
      .sales-plan-panel .sales-plan-item { padding: 12px; border-radius: 9px; background: var(--bg); border: 1px solid var(--line); }
      .sales-plan-panel .sales-plan-item .sales-toolbar { align-items: center; }
      .sales-plan-panel .sales-plan-item strong { font-size: 13.5px; }
      .sales-plan-panel .sales-plan-item summary { color: var(--blue); font-size: 12px; }
      .sales-native .sales-page[data-followups] { height: 100dvh; min-height: 0; overflow: hidden; }
      .sales-plan-warn { color: var(--orange); font-size: 12px; line-height: 1.5; }
      .sales-plan-alert {
        background: var(--blue-soft); color: var(--blue); padding: 6px 16px; font-size: 12px;
        display: flex; align-items: center; gap: 9px; flex-wrap: wrap; border-bottom: 1px solid var(--blue-stroke);
      }
      .sales-plan-alert strong { max-width: min(540px, 100%); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .sales-plan-dialog, .sales-plan-form { display: grid; gap: 12px; min-width: 0; }
      .sales-plan-dialog > *, .sales-plan-form > * { min-width: 0; }
      .sales-plan-dialog .sales-muted { margin: 0; }
      .sales-plan-filters { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .sales-plan-filters [aria-pressed="true"] { color: var(--blue); border-color: var(--blue-stroke); background: var(--blue-soft); }
      .sales-plan-search { display: grid; grid-template-columns: minmax(0,1fr) minmax(108px, 22%); gap: 9px; }
      .sales-plan-form input, .sales-plan-form select, .sales-plan-search input, .sales-plan-search select {
        box-sizing: border-box; min-width: 0; width: 100%; font: inherit; font-size: 13px;
        padding: 7px 9px; background: var(--bg); color: var(--ink); border: 1px solid var(--line-strong); border-radius: 7px;
      }
      .sales-plan-rows { max-height: 47vh; overflow: auto; min-height: 60px; }
      .sales-plan-row {
        display: grid; grid-template-columns: 91px minmax(0,1fr) auto 12px; gap: 9px; align-items: center;
        padding: 12px 6px; text-align: left; width: 100%; border: 0; border-bottom: 1px solid var(--line);
        cursor: pointer; font: inherit; font-size: 13px; background: var(--bg); color: var(--ink);
        font-variant-numeric: tabular-nums; overflow-wrap: anywhere; white-space: normal; line-height: 1.5;
      }
      .sales-plan-row .sales-pill { justify-self: start; }
      .sales-plan-row > span:nth-child(2) { min-width: 0; }
      .sales-plan-row small.sales-plan-warn { display: block; color: var(--orange); }
      .sales-plan-row > svg { transform: rotate(-90deg); }
      .sales-modal-box[data-variant="plan-edit"] { width: min(470px, calc(100vw - 28px)); }
      .sales-modal-box[data-variant="plan-edit"] .v-plan-footer { position: sticky; bottom: -18px; z-index: 1;
        background: var(--bg); padding: 10px 0 16px; margin-bottom: -16px; border-top: 1px solid var(--line); }
      @media(max-height:850px) {
        .sales-modal-box[data-variant="plan-edit"] { max-height: calc(100dvh - 32px); }
        .sales-modal-box[data-variant="plan-edit"] .sales-plan-form { gap: 8px; }
      }
      .sales-plan-form .v-plan-smart { border: 1px solid var(--blue-stroke); border-radius: 10px; padding: 10px; display: grid; gap: 7px; background: var(--blue-soft); }
      .v-plan-smart > * { min-width: 0; }
      .sales-plan-form .v-plan-smart textarea { box-sizing: border-box; font: inherit; resize: vertical; min-width: 0; width: 100%; padding: 7px 9px; background: var(--bg); border: 1px solid var(--line); border-radius: 7px; font-size: 12px; color: var(--ink); }
      .sales-plan-form .v-choice { min-width: 0; justify-content: flex-start; font-size: 12px; }
      .sales-plan-form .v-choice[aria-pressed=true] { background: var(--blue-soft); border-color: var(--blue-stroke); color: var(--blue); }
      .v-plan-smart .v-draft-choices { display: grid; min-width: 0; gap: 4px; }
      .v-plan-smart .v-draft-choices .v-choice[aria-pressed=true] { background: var(--bg); }
      .sales-plan-form .v-due-tip { color: var(--blue); font-size: 12px; display: flex; align-items: center; gap: 6px; }
      .sales-plan-form .v-day-choices { justify-content: flex-end; flex-wrap: wrap; gap: 5px; margin-top: -5px; }
      .sales-plan-form .v-day-choices .v-choice { min-height: 24px; padding-block: 0; }
      .sales-visual .composeFoot .v-extract { color: var(--blue); gap: 3px; padding-inline: 4px; flex-shrink: 0; }
      @media (max-width: 464px) {
        .sales-plan-form .v-plan-smart .row { flex-wrap: wrap; }
        .sales-plan-form .v-plan-smart .row .txt { margin-left: auto; }
        .sales-visual .composeFoot .v-extract svg { display: none; }
        .sales-visual .composeFoot:has(.v-extract) small { display: none; }
      }
      .sales-plan-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
      .sales-plan-form label { display: grid; gap: 4px; min-width: 0; color: var(--muted); font-size: 12px; }
      .sales-plan-panel { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
      .sales-plan-panel > .sales-toolbar strong { font-size: 13px; }
      .sales-plan-panel .sales-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 5px; }
      .sales-plan-panel summary, .sales-legacy-quick summary { font-size: 12px; cursor: pointer; color: var(--muted); }
      .sales-plan-panel .sales-muted { font-size: 12px; line-height: 1.6; margin: 0; }
      .sales-plan-item { border-top: 1px solid var(--line); padding-top: 10px; display: grid; gap: 6px; overflow-wrap: anywhere; }
      .sales-plan-panel .sales-plan-item[data-focused="true"] { border-color: var(--blue-stroke); box-shadow: inset 2px 0 var(--blue); }
      .sales-plan-item strong { flex: 1; min-width: 86px; font-size: 13px; line-height: 1.6; }
      .sales-plan-panel .sales-actions { gap: 5px; }
      .sales-plan-panel .sales-button { padding-inline: 7px; }
      .sales-plan-results { padding: 7px 0; border-top: 1px dashed var(--line-strong); }
      .sales-plan-label { display: flex; align-items: center; gap: 5px; font-size: 12px; font-variant-numeric: tabular-nums; color: var(--heading); }
      .sales-plan-panel blockquote, .sales-plan-form blockquote { border-left: 2px solid var(--blue-stroke); margin: 5px 0; font-size: 12px; background: var(--surface); padding: 7px; color: var(--muted); overflow-wrap: anywhere; }
      .sales-legacy-quick[open] summary { margin-bottom: 8px; }
      @media (max-width: 600px) {
        .sales-plan-row { grid-template-columns: auto minmax(0,1fr); padding: 9px 1px; }
        .sales-plan-row > span:nth-child(3) { grid-column: 2; color: var(--muted); }
        .sales-plan-row > svg { display: none; }
      }
      .sales-view-switch-bar {
        display: flex; align-items: center; justify-content: flex-end; gap: 8px;
        padding: 4px 14px; border-bottom: 1px solid var(--line); background: var(--surface);
      }
    `;
