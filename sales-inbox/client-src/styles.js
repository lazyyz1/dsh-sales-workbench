    const styles = `
      /* Apple Liquid Glass Design Spec — Strict Subtraction, Neutral Charcoal, Zero Neon Glow */
      .sales-native {
        --bg: #090a0c;
        --top-light: radial-gradient(60% 200px at 50% 0%, rgba(255, 255, 255, 0.035), transparent);
        --card: #111215;
        --panel: #111215;
        --glass-strong: #15161a;
        --glass-ctrl: rgba(255, 255, 255, 0.08);
        --glass-ctrl-sheen: inset 0 1px 0 rgba(255, 255, 255, 0.16);
        --soft: rgba(255, 255, 255, 0.025);
        --well: rgba(255, 255, 255, 0.025);
        --well-hover: rgba(255, 255, 255, 0.06);
        --ink: #f5f5f7;
        --heading: #d1d1d6;
        --muted: #86868b;
        --subtle: #6e6e73;
        --line: rgba(255, 255, 255, 0.06);
        --line-soft: rgba(255, 255, 255, 0.045);
        --line-strong: rgba(255, 255, 255, 0.11);
        --track: rgba(255, 255, 255, 0.08);
        --sheen: inset 0 1px 0 rgba(255, 255, 255, 0.08);
        --shadow: none;
        --cta-bg: #f5f5f7;
        --cta-fg: #090a0c;
        --blue: #64d2ff;
        --blue-soft: rgba(100, 210, 255, 0.14);
        --blue-stroke: rgba(100, 210, 255, 0.28);
        --green: #32d74b;
        --green-soft: rgba(50, 215, 75, 0.14);
        --green-stroke: rgba(50, 215, 75, 0.28);
        --orange: #ff9f0a;
        --orange-soft: rgba(255, 159, 10, 0.14);
        --orange-stroke: rgba(255, 159, 10, 0.28);
        --red: #ff453a;
        --red-soft: rgba(255, 69, 58, 0.14);
        --red-stroke: rgba(255, 69, 58, 0.28);
        --purple: #bf5af2;
        --purple-soft: rgba(191, 90, 242, 0.14);
        --purple-stroke: rgba(191, 90, 242, 0.28);
        --gold: #ffd60a;
        --gold-soft: rgba(255, 214, 10, 0.14);
        --gold-stroke: rgba(255, 214, 10, 0.28);
        --radius: 16px;
        --radius-sm: 10px;
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        color: var(--ink);
        background-color: var(--bg);
        background-image: var(--top-light);
        background-repeat: no-repeat;
        height: 100%;
        min-height: 100dvh;
        overflow: auto;
        box-sizing: border-box;
        -webkit-font-smoothing: antialiased;
      }
      .sales-native[data-theme="light"] {
        --bg: #f5f6f8;
        --top-light: none;
        --card: #ffffff;
        --panel: #ffffff;
        --glass-strong: #ffffff;
        --glass-ctrl: rgba(255, 255, 255, 0.78);
        --glass-ctrl-sheen: inset 0 1px 0 rgba(255, 255, 255, 0.96);
        --soft: rgba(0, 0, 0, 0.025);
        --well: rgba(0, 0, 0, 0.025);
        --well-hover: rgba(0, 0, 0, 0.05);
        --ink: #1d1d1f;
        --heading: #1d1d1f;
        --muted: #6e6e73;
        --subtle: #86868b;
        --line: rgba(0, 0, 0, 0.06);
        --line-soft: rgba(0, 0, 0, 0.045);
        --line-strong: rgba(0, 0, 0, 0.11);
        --track: rgba(0, 0, 0, 0.07);
        --sheen: none;
        --shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
        --cta-bg: #1d1d1f;
        --cta-fg: #ffffff;
        --blue: #0071e3;
        --blue-soft: rgba(0, 113, 227, 0.10);
        --blue-stroke: rgba(0, 113, 227, 0.24);
        --green: #248a3d;
        --green-soft: rgba(36, 138, 61, 0.10);
        --green-stroke: rgba(36, 138, 61, 0.24);
        --orange: #c96400;
        --orange-soft: rgba(201, 100, 0, 0.10);
        --orange-stroke: rgba(201, 100, 0, 0.24);
        --red: #d70015;
        --red-soft: rgba(215, 0, 21, 0.10);
        --red-stroke: rgba(215, 0, 21, 0.24);
        --purple: #8944ab;
        --purple-soft: rgba(137, 68, 171, 0.10);
        --purple-stroke: rgba(137, 68, 171, 0.24);
        --gold: #9a6700;
        --gold-soft: rgba(154, 103, 0, 0.10);
        --gold-stroke: rgba(154, 103, 0, 0.24);
      }
      .sales-native *, .sales-native *::before, .sales-native *::after { box-sizing: border-box; }
      .sales-glyph { flex: none; display: inline-block; }

      .sales-page {
        max-width: 1440px;
        margin: 0 auto;
        padding: 14px 20px 32px;
        display: grid;
        gap: 12px;
      }

      /* 48px Clean Top Command Bar */
      .sales-cmdbar {
        position: sticky;
        top: 0;
        z-index: 25;
        min-height: 48px;
        padding: 7px 14px;
        border-radius: var(--radius);
        background: var(--card);
        border: 1px solid var(--line);
        box-shadow: var(--sheen), var(--shadow);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
      }
      .sales-cmdbar-left { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .sales-cmdbar-right { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .sales-brand-pill { display: inline-flex; align-items: center; gap: 7px; font-size: 14px; font-weight: 600; letter-spacing: -0.015em; padding: 0 6px 0 2px; }
      .sales-brand-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--green); }

      /* TRUE Liquid Glass Control Layer: Primary Tabs */
      .sales-tabs {
        display: inline-flex;
        padding: 3px;
        border-radius: 999px;
        background: var(--glass-ctrl);
        border: 1px solid var(--line);
        box-shadow: var(--glass-ctrl-sheen);
        backdrop-filter: blur(16px) saturate(140%);
        -webkit-backdrop-filter: blur(16px) saturate(140%);
        gap: 2px;
      }
      .sales-tab {
        display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 12px;
        border-radius: 999px; border: 0; background: transparent; color: var(--muted);
        font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; transition: all 140ms ease;
      }
      .sales-tab:hover { color: var(--ink); }
      .sales-tab[aria-current="page"] { background: var(--cta-bg); color: var(--cta-fg); font-weight: 600; }

      .sales-acct-select {
        height: 29px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--line);
        background: var(--glass-ctrl); box-shadow: var(--glass-ctrl-sheen);
        backdrop-filter: blur(16px) saturate(140%); -webkit-backdrop-filter: blur(16px) saturate(140%);
        color: var(--ink); font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; max-width: 170px;
      }
      .sales-acct-select option { background: #111215; color: #f5f5f7; }
      .sales-native[data-theme="light"] .sales-acct-select option { background: #ffffff; color: #1d1d1f; }

      /* Buttons */
      .sales-button {
        display: inline-flex; align-items: center; justify-content: center; gap: 5px;
        height: 31px; padding: 0 13px; border-radius: 999px; border: 1px solid var(--line);
        background: var(--glass-ctrl); box-shadow: var(--glass-ctrl-sheen);
        color: var(--ink); font: inherit; font-size: 12px; font-weight: 500; text-decoration: none;
        cursor: pointer; transition: background 140ms ease; white-space: nowrap;
      }
      .sales-button:hover:not(:disabled) { background: var(--well-hover); border-color: var(--line-strong); }
      .sales-button:disabled { opacity: 0.45; cursor: not-allowed; }
      .sales-primary { background: var(--cta-bg); color: var(--cta-fg); border-color: transparent; box-shadow: none; font-weight: 600; }
      .sales-primary:hover:not(:disabled) { opacity: 0.88; background: var(--cta-bg); }
      .sales-small-button, .sales-quiet {
        height: 26px; padding: 0 10px; font-size: 11.5px; border-radius: 999px;
        border: 1px solid var(--line); background: var(--well); color: var(--ink);
        cursor: pointer; display: inline-flex; align-items: center; gap: 4px;
      }
      .sales-small-button:hover:not(:disabled), .sales-quiet:hover:not(:disabled) { background: var(--well-hover); border-color: var(--line-strong); }
      .sales-cmd-btn {
        display: inline-flex; align-items: center; gap: 5px; height: 29px; padding: 0 10px;
        border-radius: 999px; border: 1px solid var(--line); background: var(--glass-ctrl);
        box-shadow: var(--glass-ctrl-sheen); backdrop-filter: blur(16px) saturate(140%); -webkit-backdrop-filter: blur(16px) saturate(140%);
        color: var(--ink); font: inherit; font-size: 11.5px; font-weight: 500; cursor: pointer; transition: background 140ms ease;
      }
      .sales-cmd-btn:hover:not(:disabled) { background: var(--well-hover); border-color: var(--line-strong); }
      .sales-cmd-btn[data-tone="primary"] { background: var(--cta-bg); color: var(--cta-fg); border-color: transparent; box-shadow: none; backdrop-filter: none; font-weight: 600; }
      .sales-cmd-btn[data-tone="danger"] { background: var(--red-soft); color: var(--red); border-color: var(--red-stroke); box-shadow: none; }
      .sales-kbd { font-size: 10px; padding: 1px 5px; border-radius: 5px; background: var(--well); border: 1px solid var(--line); color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
      .sales-icon-button { width: 28px; height: 28px; border-radius: 999px; border: 1px solid var(--line); background: var(--well); color: var(--ink); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; }
      .sales-icon-button:hover { background: var(--well-hover); }

      /* Badges & Grades (Rule 3: 22px, 14% fill + 28% stroke, ZERO glow) */
      .sales-pill { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 11px; font-weight: 500; background: var(--well); color: var(--muted); border: 1px solid var(--line); white-space: nowrap; }
      .sales-pill[data-tone="green"] { background: var(--green-soft); color: var(--green); border-color: var(--green-stroke); }
      .sales-pill[data-tone="orange"] { background: var(--orange-soft); color: var(--orange); border-color: var(--orange-stroke); }
      .sales-pill[data-tone="red"] { background: var(--red-soft); color: var(--red); border-color: var(--red-stroke); }
      .sales-pill[data-tone="blue"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); }
      .sales-pill[data-tone="muted"] { opacity: 0.72; }

      .sales-grade { display: inline-flex; align-items: center; height: 21px; padding: 0 7px; border-radius: 999px; font-size: 11px; font-weight: 600; background: var(--well); color: var(--muted); border: 1px solid var(--line); }
      .sales-grade[data-grade="S"] { background: var(--gold-soft); color: var(--gold); border-color: var(--gold-stroke); }
      .sales-grade[data-grade="A"] { background: var(--red-soft); color: var(--red); border-color: var(--red-stroke); }
      .sales-grade[data-grade="B"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); }
      .sales-grade[data-grade="C"] { background: var(--well); color: var(--subtle); }

      .sales-tag-pills { display: flex; flex-wrap: wrap; gap: 5px; }
      .sales-tag-pill { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 11px; background: var(--well); color: var(--muted); border: 1px solid var(--line); }
      .sales-tag-pill[data-kind="system"] { background: var(--orange-soft); color: var(--orange); border-color: var(--orange-stroke); }
      .sales-tag-pill[data-kind="product"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); }
      .sales-tag-pill[data-kind="custom"] { background: var(--purple-soft); color: var(--purple); border-color: var(--purple-stroke); }
      .sales-v2-chip-remove { border: 0; background: transparent; color: inherit; font-size: 13px; line-height: 1; padding: 0 2px; cursor: pointer; opacity: 0.72; }
      .sales-v2-chip-remove:hover { opacity: 1; }

      .sales-muted { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.5; }
      .sales-warning { margin: 0; font-size: 12px; color: var(--orange); line-height: 1.5; }
      .sales-label { font-size: 11.5px; color: var(--subtle); }
      .sales-feedback { padding: 8px 12px; border-radius: 10px; background: var(--green-soft); color: var(--green); border: 1px solid var(--green-stroke); font-size: 12px; }
      .sales-feedback[data-error="true"] { background: var(--red-soft); color: var(--red); border-color: var(--red-stroke); }
      .sales-banner { padding: 9px 13px; border-radius: 10px; background: var(--orange-soft); color: var(--orange); border: 1px solid var(--orange-stroke); font-size: 12px; margin: 0; }
      .sales-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sales-empty { margin: 0; padding: 24px 14px; text-align: center; font-size: 12.5px; color: var(--subtle); }

      /* Personal Sales Pulse Strip (Flat Single-Layer Inset Card) */
      .sales-pulse-bar {
        padding: 14px 18px;
        border-radius: var(--radius);
        background: var(--card);
        border: 1px solid var(--line);
        box-shadow: var(--sheen), var(--shadow);
        display: grid;
        grid-template-columns: auto minmax(0, 1.35fr) minmax(0, 1.15fr) auto;
        align-items: center;
        gap: 18px;
      }
      .sales-pulse-ring { display: flex; align-items: center; gap: 12px; }
      .sales-ring-box { position: relative; width: 52px; height: 52px; display: grid; place-items: center; flex: none; }
      .sales-ring-box svg { position: absolute; inset: 0; }
      .sales-ring-num { font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .sales-pulse-kpi { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
      .sales-pk-cell { display: grid; gap: 2px; padding-left: 12px; border-left: 1px solid var(--line-soft); }
      .sales-pk-cell:first-child { border-left: 0; padding-left: 0; }
      .sales-pk-cell span { font-size: 11px; color: var(--muted); }
      .sales-pk-cell strong { font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
      .sales-pk-cell strong[data-tone="red"] { color: var(--red); }
      .sales-pk-cell strong[data-tone="orange"] { color: var(--orange); }
      .sales-pk-cell strong[data-tone="green"] { color: var(--green); }

      /* Translucent Gem Pipeline Bar (18% tint + 42% stroke, ZERO outer box) */
      .sales-prop-wrap { display: grid; gap: 5px; }
      .sales-prop-bar { display: flex; gap: 4px; height: 28px; }
      .sales-prop-seg { min-width: 14px; border-radius: 7px; color: #f5f5f7; font: inherit; font-size: 11px; font-weight: 600; cursor: pointer; padding: 0 7px; white-space: nowrap; overflow: hidden; }
      .sales-native[data-theme="light"] .sales-prop-seg { color: #1d1d1f; }
      .sales-prop-seg[data-tone="orange"] { background: rgba(255, 159, 10, 0.18); border: 1px solid rgba(255, 159, 10, 0.42); }
      .sales-prop-seg[data-tone="red"] { background: rgba(255, 69, 58, 0.18); border: 1px solid rgba(255, 69, 58, 0.42); }
      .sales-prop-seg[data-tone="blue"] { background: rgba(100, 210, 255, 0.18); border: 1px solid rgba(100, 210, 255, 0.42); }
      .sales-prop-seg[data-tone="purple"] { background: rgba(191, 90, 242, 0.18); border: 1px solid rgba(191, 90, 242, 0.42); }
      .sales-prop-seg[data-tone="green"] { background: rgba(50, 215, 75, 0.18); border: 1px solid rgba(50, 215, 75, 0.42); }

      /* Split Workbench */
      .sales-todo-split { display: grid; grid-template-columns: 386px minmax(0, 1fr); gap: 14px; align-items: start; }
      .sales-todo-list-col {
        background: var(--card); border: 1px solid var(--line); border-radius: var(--radius);
        padding: 14px; box-shadow: var(--sheen), var(--shadow);
        display: grid; gap: 10px; max-height: calc(100vh - 150px); overflow-y: auto;
      }
      .sales-todo-detail-col {
        background: var(--card); border: 1px solid var(--line); border-radius: var(--radius);
        padding: 20px 22px; box-shadow: var(--sheen), var(--shadow);
        display: grid; gap: 14px; align-content: start; min-height: 560px;
      }

      /* Filters */
      .sales-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .sales-chips { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .sales-chip { display: inline-flex; align-items: center; gap: 4px; height: 25px; padding: 0 9px; border-radius: 999px; border: 1px solid var(--line); background: transparent; color: var(--muted); font: inherit; font-size: 11px; font-weight: 500; cursor: pointer; }
      .sales-chip:hover { color: var(--ink); border-color: var(--line-strong); }
      .sales-chip[aria-pressed="true"] { background: var(--cta-bg); color: var(--cta-fg); border-color: transparent; font-weight: 600; }
      .sales-chip small { font-variant-numeric: tabular-nums; opacity: 0.78; }

      .sales-search-field { display: flex; align-items: center; gap: 7px; height: 33px; padding: 0 11px; border-radius: 10px; background: var(--well); border: 1px solid var(--line); color: var(--subtle); width: 100%; }
      .sales-search-field input { border: 0; outline: 0; background: transparent; color: var(--ink); font: inherit; font-size: 12.5px; width: 100%; }
      .sales-filter-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .sales-filter-row select { height: 26px; padding: 0 8px; border-radius: 8px; border: 1px solid var(--line); background: var(--well); color: var(--ink); font: inherit; font-size: 11px; }
      .sales-filter-row select option { background: #111215; color: #f5f5f7; }
      .sales-native[data-theme="light"] .sales-filter-row select option { background: #ffffff; color: #1d1d1f; }

      /* Flattened Queue Rows — Hairline Separators, Subtle Selected Tint */
      .sales-items { list-style: none; margin: 0; padding: 0; display: grid; }
      .sales-customer-row {
        width: 100%; display: grid; grid-template-columns: 32px minmax(0, 1fr) auto;
        align-items: start; gap: 10px; padding: 11px 10px; border: 0; border-bottom: 1px solid var(--line-soft);
        border-radius: 10px; background: transparent; color: var(--ink); font: inherit; text-align: left; cursor: pointer;
        transition: background 120ms ease;
      }
      .sales-items li:last-child .sales-customer-row { border-bottom: 0; }
      .sales-customer-row:hover { background: var(--well); }
      .sales-customer-row[data-selected="true"] { background: var(--well-hover); box-shadow: inset 2px 0 0 var(--blue); }
      .sales-tile { width: 32px; height: 32px; border-radius: 9px; display: inline-flex; align-items: center; justify-content: center; font-size: 13px; font-weight: 600; flex: none; }
      .sales-tile[data-tone="0"] { background: var(--blue-soft); color: var(--blue); }
      .sales-tile[data-tone="1"] { background: var(--green-soft); color: var(--green); }
      .sales-tile[data-tone="2"] { background: var(--purple-soft); color: var(--purple); }
      .sales-tile[data-tone="3"] { background: var(--orange-soft); color: var(--orange); }
      .sales-tile[data-tone="4"] { background: var(--red-soft); color: var(--red); }
      .sales-item-main { display: grid; gap: 3px; min-width: 0; }
      .sales-item-title { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; font-size: 13px; font-weight: 600; }
      .sales-row-headline { font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-row-meta { font-size: 11px; color: var(--subtle); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-item-side { display: grid; justify-items: end; gap: 4px; font-size: 11px; color: var(--subtle); font-variant-numeric: tabular-nums; }

      /* Right 5-Tab Inspector */
      .sales-inspector-hero { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
      .sales-inspector-title { display: grid; gap: 4px; min-width: 0; }
      .sales-inspector-title h2 { margin: 0; font-size: 18px; font-weight: 600; letter-spacing: -0.02em; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sales-inspector-tabs { display: inline-flex; gap: 3px; padding: 3px; border-radius: 11px; background: var(--glass-ctrl); border: 1px solid var(--line); box-shadow: var(--glass-ctrl-sheen); backdrop-filter: blur(16px) saturate(140%); overflow-x: auto; }
      .sales-inspector-tab { border: 0; background: transparent; color: var(--muted); font: inherit; font-size: 12px; font-weight: 500; height: 28px; padding: 0 12px; border-radius: 8px; cursor: pointer; white-space: nowrap; }
      .sales-inspector-tab:hover { color: var(--ink); }
      .sales-inspector-tab[aria-selected="true"] { background: var(--cta-bg); color: var(--cta-fg); font-weight: 600; }

      /* Flattened 6-Field Portrait Grid */
      .sales-portrait-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 20px; }
      .sales-portrait-card { padding: 10px 0; border-bottom: 1px solid var(--line-soft); display: grid; gap: 5px; }
      .sales-portrait-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; font-size: 11.5px; color: var(--subtle); }
      .sales-portrait-val { font-size: 13.5px; font-weight: 600; line-height: 1.4; }
      .sales-portrait-val.is-empty { color: var(--subtle); font-weight: 400; }
      .sales-portrait-quote { font-size: 11.5px; color: var(--muted); padding-left: 9px; border-left: 2px solid var(--blue-stroke); }
      .sales-portrait-cand { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 6px 9px; border-radius: 8px; background: var(--orange-soft); color: var(--orange); border: 1px solid var(--orange-stroke); font-size: 11.5px; }

      /* Sections, AI Card & Key Facts (Flattened, Hairline Divided) */
      .sales-v2-status { display: grid; gap: 14px; }
      .sales-soft-card, .sales-section { padding: 14px 16px; border-radius: 12px; background: var(--well); border: 1px solid var(--line); display: grid; gap: 10px; }
      .sales-ai-card { background: rgba(255, 159, 10, 0.06); border: 1px solid rgba(255, 159, 10, 0.20); }
      .sales-ai-quote { padding: 7px 10px; border-radius: 8px; background: var(--well); border-left: 2px solid var(--orange); }
      .sales-readonly-bar { padding: 8px 12px; border-radius: 10px; background: var(--orange-soft); color: var(--orange); border: 1px solid var(--orange-stroke); font-size: 12px; font-weight: 500; }

      .sales-setting-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 20px; }
      .sales-setting-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 0; border-bottom: 1px solid var(--line-soft); }
      .sales-setting-row.is-full { grid-column: 1 / -1; flex-wrap: wrap; }
      .sales-setting-copy { font-size: 12px; color: var(--subtle); }
      .sales-detail-value { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 500; flex-wrap: wrap; justify-content: flex-end; }

      /* Quick-Note Dock & Forms */
      .sales-quick-note-dock { padding-top: 12px; border-top: 1px solid var(--line-soft); display: grid; gap: 9px; }
      .sales-quick-chips { display: flex; flex-wrap: wrap; gap: 5px; }
      .sales-quick-chip { height: 24px; padding: 0 9px; border-radius: 999px; border: 1px solid var(--line); background: transparent; color: var(--muted); font: inherit; font-size: 11px; cursor: pointer; }
      .sales-quick-chip[aria-pressed="true"] { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-stroke); font-weight: 600; }
      .sales-quick-note-row { display: flex; gap: 8px; align-items: center; }
      .sales-quick-note-row input { flex: 1; height: 34px; padding: 0 11px; border-radius: 10px; border: 1px solid var(--line-strong); background: var(--well); color: var(--ink); font: inherit; font-size: 12.5px; }

      .sales-form { display: grid; gap: 10px; }
      .sales-form label { display: grid; gap: 5px; font-size: 12px; color: var(--muted); }
      .sales-form input:not([type="checkbox"]):not([type="radio"]),
      .sales-form select,
      .sales-form textarea { width: 100%; padding: 8px 11px; border-radius: 10px; border: 1px solid var(--line-strong); background: var(--well); color: var(--ink); font: inherit; font-size: 12.5px; }
      .sales-daily-plan { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }

      /* Disclosures, Evidence & Events */
      .sales-disclosure { padding: 12px 0; border-top: 1px solid var(--line-soft); display: grid; gap: 10px; }
      .sales-disclosure summary { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--heading); list-style: none; display: flex; align-items: center; justify-content: space-between; }
      .sales-disclosure summary::-webkit-details-marker { display: none; }
      .sales-v2-evidence { list-style: none; margin: 0; padding: 0; display: grid; gap: 7px; }
      .sales-v2-evidence li { padding: 9px 12px; border-radius: 10px; max-width: 88%; font-size: 12.5px; line-height: 1.5; display: grid; gap: 4px; }
      .sales-v2-evidence li[data-side="customer"] { background: var(--well); border: 1px solid var(--line); justify-self: start; }
      .sales-v2-evidence li[data-side="sales"] { background: var(--blue-soft); border: 1px solid var(--blue-stroke); justify-self: end; }
      .sales-v2-evidence li p { margin: 0; white-space: pre-wrap; }
      .sales-v2-evidence li small { font-size: 11px; color: var(--subtle); }
      .sales-v2-recordings { display: grid; gap: 7px; padding: 10px 12px; border-radius: 10px; background: var(--well); border: 1px solid var(--line); }
      .sales-v2-recording-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 12px; }
      .sales-v2-answer { display: grid; gap: 10px; }
      .sales-v2-text { margin: 0; font-size: 13px; line-height: 1.6; white-space: pre-wrap; }
      .sales-v2-draft-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .sales-v2-redline blockquote { margin: 0; padding: 8px 12px; border-radius: 8px; background: var(--well); border-left: 2.5px solid var(--red); font-size: 13px; }
      .sales-shot-rows { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
      .sales-shot-row { padding: 10px; border-radius: 10px; background: var(--well); border: 1px solid var(--line); display: grid; gap: 6px; }
      .sales-shot-row[data-missing="true"] { border-color: var(--orange-stroke); }
      .sales-shot-row-head { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
      .sales-events { list-style: none; margin: 0; padding: 0; display: grid; }
      .sales-events li { padding: 9px 0; border-bottom: 1px solid var(--line-soft); font-size: 12.5px; display: grid; gap: 2px; }
      .sales-events li:last-child { border-bottom: 0; }

      /* Floating Overlay Modals */
      .sales-modal-box {
        border: 1px solid var(--line-strong); border-radius: var(--radius); padding: 20px;
        width: min(680px, calc(100vw - 32px)); max-height: 86vh; overflow: auto;
        background: var(--glass-strong); color: var(--ink);
        box-shadow: var(--sheen), 0 28px 68px rgba(0, 0, 0, 0.52);
      }
      .sales-modal-box::backdrop { background: rgba(0, 0, 0, 0.56); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px); }
      .sales-modal-box[data-variant="settings"] { width: min(980px, calc(100vw - 36px)); height: min(760px, calc(100vh - 48px)); padding: 0; overflow: hidden; }
      .sales-modal-box[data-variant="cmdk"] { width: min(560px, calc(100vw - 32px)); padding: 14px; }

      /* Settings 2-Col Modal */
      .sales-set { display: grid; grid-template-columns: 214px minmax(0, 1fr); height: 100%; min-height: 540px; }
      .sales-set-nav { padding: 18px 12px; background: var(--bg); border-right: 1px solid var(--line); display: flex; flex-direction: column; gap: 3px; overflow-y: auto; }
      .sales-set-nav h2 { margin: 0 8px 10px; font-size: 15px; font-weight: 600; }
      .sales-set-group { font-size: 10.5px; font-weight: 600; color: var(--subtle); padding: 10px 10px 4px; letter-spacing: 0.04em; }
      .sales-set-item { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 10px; border-radius: 9px; border: 0; background: transparent; color: var(--muted); font: inherit; font-size: 12.5px; font-weight: 500; cursor: pointer; text-align: left; }
      .sales-set-item:hover { background: var(--well-hover); color: var(--ink); }
      .sales-set-item[aria-current="page"] { background: var(--cta-bg); color: var(--cta-fg); font-weight: 600; }
      .sales-set-badge { margin-left: auto; padding: 1px 6px; border-radius: 999px; background: var(--orange-soft); color: var(--orange); font-size: 11px; }
      .sales-set-logout { margin-top: auto; color: var(--red); }
      .sales-set-main { padding: 20px 24px 28px; overflow-y: auto; display: grid; gap: 14px; align-content: start; }
      .sales-set-head { display: grid; gap: 4px; position: relative; padding-right: 36px; }
      .sales-set-close { position: absolute; right: 0; top: 0; }
      .sales-set-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sales-set-title h1 { margin: 0; font-size: 18px; font-weight: 600; }
      .sales-set-head p { margin: 0; font-size: 12.5px; color: var(--muted); }
      .sales-set-stack { display: grid; gap: 12px; }
      .sales-set-card { padding: 14px 16px; border-radius: 12px; background: var(--well); border: 1px solid var(--line); display: grid; gap: 10px; }
      .sales-set-card h3 { margin: 0; font-size: 13.5px; font-weight: 600; }
      .sales-set-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; font-size: 13px; }
      .sales-set-row small { display: block; font-size: 11.5px; color: var(--subtle); }
      .sales-set-rows { list-style: none; margin: 0; padding: 0; display: grid; }
      .sales-set-rows li { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 0; border-bottom: 1px solid var(--line-soft); font-size: 12.5px; }
      .sales-set-rows li:last-child { border-bottom: 0; }
      .sales-set-list, .sales-set-grid { display: grid; gap: 8px; }
      .sales-set-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .sales-set-issue, .sales-set-ok { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--line); background: var(--well); color: var(--ink); font: inherit; cursor: pointer; text-align: left; }
      .sales-set-issue-text { display: grid; gap: 2px; flex: 1; }
      .sales-set-issue-text small, .sales-set-ok small { font-size: 11.5px; color: var(--muted); }
      .sales-set-choices { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
      .sales-set-choice { padding: 12px; border-radius: 10px; border: 1px solid var(--line); background: var(--well); color: var(--ink); font: inherit; text-align: left; display: grid; gap: 4px; cursor: pointer; }
      .sales-set-choice[aria-pressed="true"] { border-color: var(--blue-stroke); background: var(--blue-soft); }
      .sales-set-tech { padding: 10px 12px; border-radius: 10px; background: var(--well); border: 1px solid var(--line); display: grid; gap: 8px; }
      .sales-set-savebar { display: flex; justify-content: flex-end; gap: 8px; }

      /* Tables & Stats */
      .sales-table-wrap { overflow-x: auto; }
      .sales-native table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
      .sales-native th { text-align: left; font-size: 11px; color: var(--subtle); padding: 8px; border-bottom: 1px solid var(--line); }
      .sales-native td { padding: 10px 8px; border-bottom: 1px solid var(--line-soft); }
      .sales-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
      .sales-stat { padding: 14px 16px; border-radius: var(--radius); background: var(--card); border: 1px solid var(--line); box-shadow: var(--sheen), var(--shadow); display: grid; gap: 4px; }
      .sales-stat span { font-size: 11.5px; color: var(--muted); }
      .sales-stat strong { font-size: 24px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .sales-stat small { font-size: 11px; color: var(--subtle); }

      /* Command Palette (Ctrl+K) */
      .sales-cmdk-list { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 2px; max-height: 360px; overflow-y: auto; }
      .sales-cmdk-item { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 12px; border-radius: 9px; border: 0; background: transparent; color: var(--ink); font: inherit; font-size: 13px; cursor: pointer; text-align: left; }
      .sales-cmdk-item:hover { background: var(--well-hover); }

      /* Onboarding */
      .sales-onboarding { min-height: 70vh; display: grid; place-items: center; padding: 24px; }
      .sales-onboarding-inner { width: min(460px, 100%); padding: 28px; border-radius: var(--radius); background: var(--card); border: 1px solid var(--line); box-shadow: var(--sheen), var(--shadow); display: grid; gap: 12px; }

      @media (max-width: 1080px) {
        .sales-pulse-bar { grid-template-columns: 1fr; }
        .sales-todo-split { grid-template-columns: 1fr; }
        .sales-todo-list-col { max-height: 440px; }
        .sales-setting-list, .sales-portrait-grid { grid-template-columns: 1fr; }
      }
    `;
