
    // 与 DeepSeek Harness 原生页面一致：白底、960 内容列、20px 标题、黑色主按钮、12px 圆角、无边框列表行。
    const styles = `
      .sales-native {
        --ink: var(--dsw-alias-label-primary, light-dark(#0f1115, #f4f6fb));
        --muted: var(--dsw-alias-label-secondary, light-dark(#56606d, #a1a9b8));
        --subtle: var(--dsw-alias-label-tertiary, light-dark(#7c8594, #6c7585));
        --paper: var(--dsw-alias-bg-base, light-dark(#eef1f7, #080a0f));
        --soft: var(--dsw-alias-bg-secondary, light-dark(rgba(255, 255, 255, 0.84), rgba(18, 22, 31, 0.84)));
        --hover: var(--dsw-alias-interactive-bg-hover, light-dark(rgba(30, 41, 59, 0.055), rgba(255, 255, 255, 0.075)));
        --line: light-dark(rgba(15, 23, 42, 0.075), rgba(255, 255, 255, 0.095));
        --line-strong: light-dark(rgba(15, 23, 42, 0.14), rgba(255, 255, 255, 0.16));
        --accent: var(--dsw-alias-state-business-primary, light-dark(#2b60db, #68a4ff));
        --accent-soft: color-mix(in srgb, var(--accent) 13%, transparent);
        --green: var(--dsw-alias-state-success-primary, light-dark(#157a4a, #4ade80)); --green-soft: light-dark(rgba(21, 122, 74, 0.12), rgba(74, 222, 128, 0.16));
        --orange: var(--dsw-alias-state-warn-primary, light-dark(#b45309, #fbbf24)); --orange-soft: light-dark(rgba(245, 158, 11, 0.13), rgba(251, 191, 36, 0.15));
        --red: var(--dsw-alias-state-danger-primary, light-dark(#c62828, #ff7b86)); --red-soft: light-dark(rgba(220, 38, 38, 0.11), rgba(255, 123, 134, 0.15));
        --primary-bg: light-dark(#0f1115, #f5f7fa); --primary-ink: light-dark(#ffffff, #090b10);
        --desk: var(--paper);
        --glass-l1: light-dark(rgba(255, 255, 255, 0.86), rgba(18, 22, 31, 0.84));
        --glass-l1-hover: light-dark(rgba(255, 255, 255, 0.98), rgba(26, 31, 44, 0.92));
        --glass-sheen: light-dark(linear-gradient(180deg, rgba(255,255,255,0.94) 0%, rgba(255,255,255,0.74) 100%), linear-gradient(180deg, rgba(255,255,255,0.068) 0%, rgba(255,255,255,0.018) 38%, rgba(255,255,255,0.006) 100%));
        --glass-l2: light-dark(rgba(226, 232, 244, 0.66), rgba(6, 8, 13, 0.72));
        --glass-highlight: light-dark(inset 0 1px 0 rgba(255,255,255,0.98), inset 0 1px 0 rgba(255,255,255,0.13), inset 0 0 0 0.5px rgba(255,255,255,0.04));
        --card-shadow: light-dark(0 2px 8px rgba(15, 23, 42, 0.04), 0 12px 30px rgba(0, 0, 0, 0.44));
        --rim-cyan: light-dark(rgba(43, 96, 219, 0.42), rgba(96, 165, 250, 0.54));
        --rim-amber: light-dark(rgba(217, 119, 6, 0.44), rgba(251, 191, 36, 0.52));
        --rim-danger: light-dark(rgba(220, 38, 38, 0.42), rgba(255, 123, 134, 0.54));
        --bleed-amber: light-dark(radial-gradient(ellipse 85% 48% at 50% 0%, rgba(217,119,6,0.08), transparent 72%), radial-gradient(ellipse 85% 48% at 50% 0%, rgba(251,191,36,0.15), transparent 72%));
        --bleed-cyan: light-dark(radial-gradient(ellipse 85% 48% at 50% 0%, rgba(43,96,219,0.07), transparent 72%), radial-gradient(ellipse 85% 48% at 50% 0%, rgba(96,165,250,0.14), transparent 72%));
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

      /* ── 页面骨架（收紧留白、对齐 1220px 桌面宽屏） ──────────────── */
      .sales-native .sales-page { max-width: 1220px; margin: 0 auto; padding: 18px 20px 32px; display: grid; gap: 14px; min-width: 0; position: relative; }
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
      .sales-native .sales-stat { background: var(--glass-sheen), var(--glass-l1); border: 1px solid var(--line); box-shadow: var(--glass-highlight), var(--card-shadow); border-radius: 14px; padding: 13px 15px; display: grid; gap: 4px; min-width: 0; }
      .sales-native .sales-stat > span { font-size: 12px; color: var(--subtle); }
      .sales-native .sales-stat strong { font-size: 22px; font-weight: 600; line-height: 28px; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
      .sales-native .sales-stat small { font-size: 12px; color: var(--muted); }
      .sales-native .sales-card { border: 1px solid var(--line); border-radius: 14px; padding: 13px 15px; display: grid; gap: 8px; min-width: 0; background: var(--glass-sheen), var(--glass-l1); box-shadow: var(--glass-highlight), var(--card-shadow); }
      .sales-native .sales-soft-card { background: var(--glass-sheen), var(--glass-l1); border: 1px solid var(--line); box-shadow: var(--glass-highlight); border-radius: 14px; padding: 13px 15px; display: grid; gap: 8px; min-width: 0; }
      .sales-native .sales-ai-card { border-color: var(--rim-amber); background: var(--bleed-amber), var(--glass-sheen), var(--glass-l1); }
      .sales-native .sales-ai-quote { padding: 8px 11px; border-radius: 10px; background: var(--glass-l2); border: 1px solid var(--line); color: var(--ink); }
      .sales-native .sales-account-pills { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
      .sales-native .sales-account-pill { height: 27px; padding: 0 11px; border-radius: 999px; border: 1px solid var(--line); background: var(--glass-l1); color: var(--muted); font-size: 12px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; }
      .sales-native .sales-account-pill small { opacity: .7; font-variant-numeric: tabular-nums; }
      .sales-native .sales-account-pill[aria-pressed="true"] { background: var(--bleed-cyan), var(--glass-l1-hover); border-color: var(--rim-cyan); color: var(--ink); }
      .sales-native .sales-readonly-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 12px; border-radius: 12px; border: 1px solid var(--rim-amber); background: var(--bleed-amber), var(--orange-soft); color: var(--orange); font-size: 12.5px; font-weight: 500; }
      .sales-native .sales-quick-note-dock { display: grid; gap: 8px; padding: 11px 13px; border-radius: 14px; border: 1px solid var(--rim-cyan); background: var(--bleed-cyan), var(--glass-sheen), var(--glass-l1); }
      .sales-native .sales-quick-note-row { display: flex; gap: 8px; align-items: center; }
      .sales-native .sales-quick-note-row input { flex: 1; height: 32px; border-radius: 10px; background: var(--glass-l2); }
      .sales-native .sales-quick-chips { display: flex; flex-wrap: wrap; gap: 5px; }
      .sales-native .sales-quick-chip { height: 24px; padding: 0 9px; border-radius: 999px; border: 1px solid var(--line); background: var(--glass-l2); color: var(--muted); font-size: 11.5px; cursor: pointer; }
      .sales-native .sales-quick-chip[aria-pressed="true"] { border-color: var(--rim-cyan); background: var(--accent-soft); color: var(--accent); }
      .sales-native .sales-tag-pills { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
      .sales-native .sales-tag-pill { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 11.5px; border: 1px solid var(--line); background: var(--glass-l2); color: var(--muted); }
      .sales-native .sales-tag-pill[data-kind="product"] { background: var(--accent-soft); color: var(--accent); border-color: color-mix(in srgb, var(--accent) 26%, transparent); }
      .sales-native .sales-tag-pill[data-kind="custom"] { background: var(--glass-l1-hover); color: var(--ink); border-color: var(--line-strong); }
      /* ── PC 待办真分屏驾驶舱（左 5 分组队列 + 右实时一客一档） ── */
      .sales-native .sales-todo-split { display: grid; grid-template-columns: minmax(340px, 430px) minmax(0, 1fr); gap: 14px; align-items: start; }
      .sales-native .sales-todo-list-col { display: grid; gap: 10px; min-width: 0; }
      .sales-native .sales-todo-detail-col {
        position: sticky; top: 14px; max-height: calc(100dvh - 110px); overflow-y: auto;
        padding: 15px 17px; border-radius: 16px; border: 1px solid var(--line);
        background: var(--glass-sheen), var(--glass-l1); box-shadow: var(--glass-highlight), var(--card-shadow);
        display: grid; gap: 12px; min-width: 0;
      }
      .sales-native .sales-todo-detail-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 10px; border-bottom: 1px solid var(--line); }
      .sales-native .sales-todo-detail-head h2 { margin: 0; font-size: 15px; font-weight: 600; }
      .sales-native .sales-item[data-selected="true"] { border-color: var(--rim-cyan); background: var(--bleed-cyan), var(--glass-l1-hover); }
      .sales-native .sales-v2-recordings { display: grid; gap: 6px; padding: 10px 12px; border-radius: 12px; background: var(--glass-l2); border: 1px solid var(--line); }
      .sales-native .sales-v2-recording-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: 12.5px; }
      .sales-native .sales-v2-lightbox { border-color: var(--rim-cyan); }
      @container (max-width: 860px) {
        .sales-native .sales-todo-split { grid-template-columns: minmax(0, 1fr); }
        .sales-native .sales-todo-detail-col { position: static; max-height: none; }
      }
      .sales-native ::-webkit-scrollbar { width: 5px; height: 5px; }
      .sales-native ::-webkit-scrollbar-thumb { background: var(--line-strong); border-radius: 999px; }
      .sales-native .sales-banner { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 14px; border-radius: 14px; background: var(--soft); font-size: 13px; color: var(--muted); }
      .sales-native .sales-banner[data-tone="orange"] { background: var(--orange-soft); color: var(--orange); }
      .sales-native .sales-banner strong { color: var(--ink); font-weight: 500; }
      .sales-native .sales-setting-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--line); }
      .sales-native .sales-setting-row > :first-child { display: grid; gap: 2px; min-width: 0; }
      .sales-native .sales-setting-row small { font-size: 12px; color: var(--subtle); }

      /* ── 列表行（Apple 折射玻璃紧凑行） ──────────────────── */
      .sales-native .sales-items { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
      .sales-native .sales-item { width: 100%; display: flex; gap: 12px; align-items: center; padding: 9px 12px; border: 1px solid var(--line); border-radius: 14px; background: var(--glass-sheen), var(--glass-l1); box-shadow: var(--glass-highlight); text-align: start; cursor: pointer; color: inherit; transition: background 140ms ease, border-color 140ms ease; }
      .sales-native .sales-item:hover { background: var(--glass-l1-hover); border-color: var(--line-strong); }
      .sales-native .sales-item[data-hot="true"] { border-color: var(--rim-amber); background: var(--bleed-amber), var(--glass-sheen), var(--glass-l1); }
      .sales-native .sales-list-line { display: flex; align-items: center; gap: 6px; padding: 10px 8px; border-bottom: 1px solid var(--line); font-size: 13px; }
      .sales-native .sales-list-line > :last-child { margin-left: auto; }
      .sales-native .sales-positive { color: var(--green); }
      .sales-native .sales-warning { color: var(--orange); }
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
      .sales-native .sales-v2-modal { padding: 4px 24px 24px; display: grid; gap: 14px; max-height: min(calc(100dvh - 104px), 748px); overflow: auto; }
      .sales-native .sales-v2-modal h2 { margin: 0; font-size: 18px; font-weight: 500; }
      .sales-native .sales-v2-modal-head { display: flex; justify-content: flex-end; padding: 14px 16px 0; }
      .sales-native .sales-v2-styles { border: 0; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 14px; color: var(--muted); font-size: 13px; }
      .sales-native .sales-v2-styles legend { padding: 0; margin-bottom: 4px; }
      .sales-native .sales-v2-styles label { display: inline-flex; align-items: center; gap: 6px; }
      .sales-native .sales-v2-answer { display: grid; gap: 10px; }
      .sales-native .sales-v2-text { margin: 0; white-space: pre-line; color: var(--ink); line-height: 22px; }
      .sales-native .sales-v2-draft-head { display: flex; align-items: center; gap: 8px; }
      .sales-native .sales-v2-draft-head strong { font-weight: 500; margin-inline-end: auto; }
      .sales-native .sales-v2-draft-head small { color: var(--muted); font-size: 12px; }
      .sales-native .sales-v2-refs { margin: 0; padding-inline-start: 18px; color: var(--muted); font-size: 12px; }
      .sales-native .sales-v2-status { display: grid; gap: 12px; }
      .sales-native .sales-v2-evidence { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 8px; max-height: 420px; overflow-y: auto; }
      .sales-native .sales-v2-evidence li { max-width: 78%; padding: 8px 12px; border-radius: 12px; background: var(--soft); display: grid; gap: 2px; }
      .sales-native .sales-v2-evidence li[data-side="sales"] { justify-self: end; background: var(--accent-soft); }
      .sales-native .sales-v2-evidence li p { margin: 0; line-height: 22px; white-space: pre-wrap; overflow-wrap: anywhere; }
      .sales-native .sales-v2-evidence li small, .sales-native .sales-v2-promises small { color: var(--subtle); font-size: 12px; }
      .sales-native .sales-v2-packet { display: grid; gap: 6px; }
      .sales-native .sales-v2-packet > summary { font-size: 13px; cursor: pointer; }
      .sales-native .sales-v2-promises { margin: 0; padding-left: 20px; display: grid; gap: 6px; }
      .sales-native .sales-v2-promises li { line-height: 22px; overflow-wrap: anywhere; }
      .sales-native .sales-v2-promises li small { display: block; }
      .sales-native .sales-v2-promises li[data-level="block"], .sales-native .sales-v2-promises small[data-level="block"] { color: var(--red); }
      .sales-native .sales-v2-promises small[data-level="warn"] { color: var(--orange); }
      .sales-native .sales-v2-promise-row { display: flex; gap: 8px; align-items: flex-end; }
      .sales-native .sales-v2-promise-row label { flex: 1; display: grid; gap: 4px; }
      .sales-native .sales-v2-promise-row textarea { width: 100%; box-sizing: border-box; }
      .sales-native .sales-v2-blocked > button { justify-self: start; }
      .sales-native .sales-v2-packet > summary { font-weight: 400; }
      .sales-native .sales-v2-blocked { box-shadow: inset 0 0 0 1px var(--red-soft); }
      .sales-native .sales-v2-blocked strong { color: var(--red); font-weight: 500; }
      .sales-native .sales-v2-blocked ul { margin: 0; padding-left: 18px; }
      .sales-native .sales-v2-redline blockquote { margin: 0; padding: 4px 10px; border-left: 3px solid var(--line-strong); color: var(--ink); overflow-wrap: anywhere; }
      .sales-native .sales-v2-redline[data-level="P0"] blockquote { border-left-color: var(--red); }
      .sales-native .sales-v2-redline[data-level="P1"] blockquote { border-left-color: var(--orange); }
      .sales-native .sales-v2-editor > strong { font-weight: 500; }
      .sales-native .sales-shot-import { display: grid; gap: 10px; margin-bottom: 12px; }
      .sales-native .sales-shot-rows { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; max-height: 60vh; overflow: auto; }
      .sales-native .sales-shot-row { display: grid; gap: 4px; padding: 8px; border: 1px solid var(--line); border-radius: 8px; }
      .sales-native .sales-shot-row[data-missing] { border-color: var(--orange, #ff7d00); }
      .sales-native .sales-shot-row-head { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .sales-native .sales-shot-row textarea { width: 100%; resize: vertical; font: inherit; }
      .sales-native .sales-v2-chip-remove { border: 0; background: none; color: inherit; cursor: pointer; padding: 0 0 0 2px; font: inherit; }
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


      /* ── 窄屏 ─────────────────────────────────────────────── */
      @container (max-width: 760px) {
        .sales-native .sales-page { padding: 18px 14px 28px; }
        .sales-native .sales-stats[data-columns] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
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
      /* ═══ 整体改版 v3：与右侧画像 / 跟进卡片同一套风格 ═══ */
      .sales-native { --shadow-card: 0 1px 2px color-mix(in srgb, var(--ink) 5%, transparent), 0 6px 20px -12px color-mix(in srgb, var(--ink) 18%, transparent); }
      /* 顶部标签：分段按钮 */
      .sales-native .sales-tabs { display: inline-flex; gap: 2px; padding: 3px; border-radius: 11px; background: color-mix(in srgb, var(--ink) 5%, transparent); }
      .sales-native .sales-tab { height: 30px; padding: 0 13px; border-radius: 8px; font-size: 13px; color: var(--muted); }
      .sales-native .sales-tab:hover { color: var(--ink); background: color-mix(in srgb, var(--paper) 60%, transparent); }
      .sales-native .sales-tab[aria-current="page"] { background: var(--paper); color: var(--ink); font-weight: 600; box-shadow: 0 1px 2px color-mix(in srgb, var(--ink) 12%, transparent); }
      .sales-native .sales-tab small { display: inline-grid; place-items: center; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; background: var(--c-red-soft); color: var(--c-red); font-weight: 600; }
      /* 数字卡片 */
      .sales-native .sales-stat { background: var(--paper); border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px; box-shadow: var(--shadow-card); gap: 2px; }
      .sales-native .sales-stat > span { font-size: 12px; color: var(--muted); letter-spacing: .02em; }
      .sales-native .sales-stat strong { font-size: 26px; font-weight: 650; line-height: 34px; letter-spacing: -.01em; }
      .sales-native .sales-stat small, .sales-native .sales-stat .sales-muted { font-size: 12px; color: var(--muted); line-height: 1.5; }
      .sales-native .sales-stat[data-tone="warning"] strong { color: var(--c-orange); }
      /* 小节标题：灰色小字 */
      .sales-native .sales-section-title { padding-top: 10px; }
      .sales-native .sales-section-title h3, .sales-native .sales-boss-board h4, .sales-native .sales-board-alerts h4 { font-size: 13px; font-weight: 600; color: var(--ink); }
      .sales-native .sales-section-title > span { font-size: 12px; color: var(--muted); }
      /* 「需要你处理」列表 → 一张卡片 */
      .sales-native .sales-team-alert { padding: 12px 16px; border-bottom: 1px solid var(--line); background: var(--paper); }
      .sales-native .sales-team-alert:first-of-type { border-radius: 14px 14px 0 0; }
      .sales-native .sales-team-alert:last-of-type { border-bottom: 0; border-radius: 0 0 14px 14px; }
      .sales-native :has(> .sales-team-alert) { border: 1px solid var(--line); border-radius: 14px; box-shadow: var(--shadow-card); background: var(--paper); }
      /* 表格 */
      .sales-native .sales-daily-table { border: 1px solid var(--line); border-radius: 14px; background: var(--paper); box-shadow: var(--shadow-card); }
      .sales-native .sales-daily-table thead { background: color-mix(in srgb, var(--ink) 3%, transparent); }
      .sales-native .sales-daily-table :is(th, td) { padding: 11px 14px; }
      .sales-native .sales-daily-table tbody tr:hover { background: color-mix(in srgb, var(--ink) 2.5%, transparent); }
      /* 折叠块 */
      .sales-native .sales-disclosure { border: 1px solid var(--line); border-radius: 12px; padding: 0 14px; background: var(--paper); }
      .sales-native .sales-disclosure > summary { min-height: 42px; display: flex; align-items: center; cursor: pointer; font-size: 13px; font-weight: 550; }
      .sales-native .sales-disclosure[open] > summary { color: var(--c-brand); }
      /* 待认领卡片 */
      .sales-native .sales-claim { background: var(--paper); border-radius: 16px; padding: 14px 16px; box-shadow: var(--shadow-card); gap: 10px; }
      .sales-native .sales-claim .sales-person strong { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 14px; }
      .sales-native .sales-claim-preview { list-style: none; margin: 0; padding: 10px 12px; display: grid; gap: 6px; border-radius: 12px; background: color-mix(in srgb, var(--ink) 3.5%, transparent); }
      .sales-native .sales-claim-preview li { display: grid; grid-template-columns: 34px minmax(0, 1fr); gap: 8px; font-size: 12.5px; line-height: 1.55; }
      .sales-native .sales-claim-preview li > span { color: var(--muted); font-size: 11.5px; padding-top: 1px; }
      .sales-native .sales-claim-preview li[data-from="incoming"] > span { color: var(--c-brand); font-weight: 600; }
      .sales-native .sales-claim-preview p { margin: 0; color: var(--ink); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; white-space: pre-line; }
      .sales-native .sales-claim-candidate { border: 1px solid var(--line); }
      .sales-native .sales-claim-candidate[data-recommended="true"] { border-color: color-mix(in srgb, var(--c-brand) 30%, transparent); background: var(--c-brand-soft); }
      .sales-native .sales-claim-actions { align-items: center; gap: 6px; }
      .sales-native .sales-claim-bulk { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; padding: 12px 16px;
        border-radius: 14px; background: var(--c-orange-soft); }
      .sales-native .sales-claim-bulk strong { font-size: 13.5px; }
      .sales-native .sales-claim-bulk .sales-muted { margin-top: 2px; }
      .sales-native .sales-banner { border-radius: 14px; }
      /* 老板看板 */
      .sales-native .sales-board-card { border-color: var(--line); border-radius: 18px; background: var(--paper); box-shadow: var(--shadow-card); }
      .sales-native .sales-board-metrics .sales-stat { box-shadow: none; background: color-mix(in srgb, var(--ink) 2.5%, transparent); border-color: transparent; }
      .sales-native .sales-board-alerts { display: grid; gap: 6px; }
      .sales-native .sales-board-alerts .sales-items { border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
      .sales-native .sales-board-alert { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-top: 1px solid var(--line); font-size: 13px; }
      .sales-native .sales-board-alert:first-child { border-top: 0; }
      .sales-native .sales-board-alert > span { flex: 1; min-width: 0; }
      .sales-native .sales-board-alert > i { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--muted); }
      .sales-native .sales-board-alert[data-kind="quality"] > i { background: var(--c-orange); }
      .sales-native .sales-board-alert[data-kind="sla"] > i { background: var(--c-red); }
      .sales-native .sales-board-alert[data-kind="daily"] > i { background: var(--c-brand); }
      /* 设置导航分组 */
      .sales-native .sales-nav-group { display: flex; align-items: center; justify-content: space-between; margin: 14px 10px 4px; font-size: 11px; color: var(--subtle); letter-spacing: .06em; }
      .sales-native .sales-nav-group small { font-size: 11px; color: var(--c-brand); letter-spacing: 0; }
      .sales-native .sales-split-nav > h2 + .sales-nav-group { margin-top: 6px; }
      /* 客户列表：状态小标签更轻 */
      .sales-native .sales-thread[aria-current="true"], .sales-native .sales-thread[aria-selected="true"] { box-shadow: inset 3px 0 0 var(--c-brand); }
      /* ── 业务规则页 v3 ── */
      .sales-native .sales-business-center { gap: 14px; }
      .sales-native .sales-config-group { gap: 12px; padding: 14px 16px 16px; border: 1px solid var(--line); border-radius: 16px; background: var(--paper); box-shadow: var(--shadow-card); }
      .sales-native .sales-config-group legend { float: left; width: 100%; padding: 0 0 2px; font-size: 14px; font-weight: 650; }
      .sales-native .sales-config-group legend + * { clear: both; }
      .sales-native .sales-business-center .sales-set-field { font-size: 12.5px; color: var(--muted); }
      .sales-native .sales-business-center .sales-set-input { color: var(--ink); font-size: 13px; }
      .sales-native .sales-config-detail { padding: 0 12px; border: 1px solid var(--line); border-radius: 12px; }
      .sales-native .sales-config-detail > summary { min-height: 40px; display: flex; align-items: center; font-size: 13px; font-weight: 550; }
      .sales-native .sales-config-detail > summary small { font-weight: 400; color: var(--muted); }
      .sales-native .sales-config-detail[open] { padding-bottom: 12px; }
      .sales-native .sales-signal-row { display: grid; gap: 8px; padding: 12px 0; border-top: 1px solid var(--line); }
      .sales-native .sales-signal-row:first-of-type { border-top: 0; }
      .sales-native .sales-signal-head { display: flex; align-items: center; gap: 8px; font-size: 13px; }
      .sales-native .sales-signal-head b { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 7px; color: #fff; font-size: 13px; background: var(--c-c); }
      .sales-native .sales-signal-head b[data-grade="S"] { background: var(--c-s); }
      .sales-native .sales-signal-head b[data-grade="A"] { background: var(--c-a); }
      .sales-native .sales-signal-head b[data-grade="B"] { background: var(--c-b); }
      .sales-native .sales-signal-head span { font-weight: 600; }
      .sales-native .sales-signal-head small { margin-left: auto; font-size: 11.5px; color: var(--muted); }
      .sales-native .sales-signal-chips { display: flex; flex-wrap: wrap; gap: 6px; }
      .sales-native .sales-signal-chip { display: inline-flex; align-items: center; gap: 5px; padding: 4px 10px; border: 1px solid var(--line-strong); border-radius: 999px;
        font-size: 12.5px; color: var(--muted); cursor: pointer; user-select: none; }
      .sales-native .sales-signal-chip input { position: absolute; opacity: 0; pointer-events: none; }
      .sales-native .sales-signal-chip[data-on="true"] { border-color: color-mix(in srgb, var(--c-brand) 45%, transparent); background: var(--c-brand-soft); color: var(--c-brand); font-weight: 550; }
      .sales-native .sales-signal-chip[data-on="true"]::before { content: "✓"; font-size: 11px; }
      .sales-native .sales-signal-chip:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
      .sales-native .sales-toggle-row { font-size: 13px; }
      .sales-native .sales-config-advanced { border: 1px dashed var(--line-strong); border-radius: 16px; padding: 0 14px; }
      .sales-native .sales-config-advanced > summary { min-height: 44px; display: flex; align-items: center; cursor: pointer; font-size: 13px; color: var(--muted); }
      .sales-native .sales-config-advanced[open] { display: grid; gap: 12px; padding-bottom: 14px; }
      .sales-native .sales-config-save { position: sticky; bottom: 0; padding: 12px 0; background: linear-gradient(to top, var(--paper) 70%, transparent); }
      /* ── 客户详情弹窗 v3 ── */
      .sales-native .sales-detail-main .sales-row-icon { display: none; }
      .sales-native .sales-detail-main .sales-setting-list { border: 1px solid var(--line); border-radius: 14px; background: var(--paper); box-shadow: var(--shadow-card); }
      .sales-native .sales-detail-main .sales-setting-row { padding: 11px 16px; }
      .sales-native .sales-detail-main .sales-setting-copy { font-size: 13px; }
      .sales-native .sales-detail-main .sales-setting-copy small { font-size: 11.5px; color: var(--muted); }
      .sales-native .sales-ai-card { border-radius: 14px; }
      .sales-native .sales-ai-headline { font-size: 15px; font-weight: 650; line-height: 1.5; margin: 4px 0 2px; }
      .sales-native .sales-ai-mark { display: inline-block; margin-left: 6px; padding: 0 5px; border-radius: 5px; background: var(--c-brand-soft); color: var(--c-brand);
        font-size: 10px; font-weight: 650; line-height: 16px; vertical-align: 1px; cursor: help; }
      /* ── 客户列表 v3 ── */
      .sales-native .sales-grade-filter { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: -6px; }
      .sales-native .sales-grade-filter > span { font-size: 12px; color: var(--muted); margin-right: 2px; }
      .sales-native .sales-grade-chip { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: 999px;
        background: var(--paper); font-size: 12.5px; cursor: pointer; }
      .sales-native .sales-grade-chip small { font-size: 11px; color: var(--subtle); }
      .sales-native .sales-grade-chip[data-grade="S"] { color: var(--c-s); }
      .sales-native .sales-grade-chip[data-grade="A"] { color: var(--c-a); }
      .sales-native .sales-grade-chip[data-grade="B"] { color: var(--c-b); }
      .sales-native .sales-grade-chip[data-grade="C"] { color: var(--c-c); }
      .sales-native .sales-grade-chip[aria-pressed="true"] { background: var(--primary-bg); border-color: var(--primary-bg); color: var(--primary-ink); }
      .sales-native .sales-grade-chip[aria-pressed="true"] small { color: inherit; opacity: .7; }
      .sales-native .sales-customer-row { align-items: flex-start; padding-top: 12px; padding-bottom: 12px; }
      .sales-native .sales-customer-row .sales-item-main { gap: 2px; }
      .sales-native .sales-row-headline { color: var(--ink) !important; font-size: 13px; }
      .sales-native .sales-row-meta { font-size: 11.5px; color: var(--subtle); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-native .sales-grade-suggest { display: inline-flex; align-items: center; height: 18px; padding: 0 6px; border: 1px dashed var(--c-b); border-radius: 6px;
        color: var(--c-b); font-size: 11px; }
      /* ── 客户移交 ── */
      .sales-native .sales-transfer-tag { display: inline-flex; align-items: center; height: 18px; padding: 0 7px; border-radius: 6px; font-size: 11px;
        background: var(--c-brand-soft); color: var(--c-brand); white-space: nowrap; }
      .sales-native .sales-transfer-tag[data-away] { background: var(--line); color: var(--muted); }
      .sales-native .sales-away-row { display: block; padding: 0; }
      .sales-native .sales-away-row > summary { display: flex; align-items: flex-start; gap: 12px; padding: 12px 14px; cursor: pointer; list-style: none; }
      .sales-native .sales-away-row > summary::-webkit-details-marker { display: none; }
      .sales-native .sales-away-row > summary .sales-item-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
      .sales-native .sales-away-chat { list-style: none; margin: 0 14px 12px 58px; padding: 10px 12px; border-radius: 10px; background: var(--line); display: grid; gap: 6px; font-size: 12.5px; }
      .sales-native .sales-away-chat b { font-weight: 600; color: var(--muted); margin-right: 4px; }
      .sales-native .sales-away-chat li[data-from="customer"] b { color: var(--c-brand); }
      .sales-native .sales-owner-history { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 4px 0 0; font-size: 12px; color: var(--muted); }
      .sales-native .sales-owner-history [data-current] { color: var(--ink); font-weight: 500; }
      .sales-native .sales-owner-history .sales-owner-arrow { color: var(--subtle); cursor: help; }
      .sales-native .sales-owner-history small { padding: 0 6px; border-radius: 5px; background: var(--c-brand-soft); color: var(--c-brand); font-size: 11px; }
      .sales-native .sales-transfer-tally { display: flex; flex-wrap: wrap; gap: 8px 18px; margin: 0; font-size: 13px; color: var(--muted); }
      .sales-native .sales-transfer-tally b { color: var(--ink); font-weight: 500; margin-right: 2px; }
      .sales-native .sales-transfer-table table { min-width: 560px; }
      .sales-native .sales-link-button { border: 0; padding: 0; background: none; color: var(--ink); font: inherit; font-weight: 500; cursor: pointer; text-align: left; }
      .sales-native .sales-link-button:hover { color: var(--c-brand); text-decoration: underline; }
      .sales-native .sales-transfer-hint { margin: 6px 0 0; padding: 10px 12px; border-radius: 10px; background: var(--c-brand-soft); font-size: 12.5px; line-height: 1.6; }
      /* ── 自动跟进状态 ── */
      .sales-native .sales-auto-status { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 6px; margin: 0; padding: 10px 12px; border-radius: 10px;
        background: var(--c-brand-soft); font-size: 13px; }
      .sales-native .sales-auto-status[data-status="reactivate"] { background: light-dark(rgba(234,88,12,.08), rgba(251,146,60,.14)); }
      .sales-native .sales-auto-status[data-status="closed"] { background: var(--line); }
      .sales-native .sales-auto-status small { margin-left: auto; font-size: 11.5px; color: var(--subtle); }
      .sales-native .sales-auto-status em { flex-basis: 100%; font-style: normal; font-size: 12px; color: light-dark(#b45309, #fbbf24); }
      /* ── 弹窗滚动修复：左右分栏的弹窗固定高度，右边内容自己滚动（以前右边被撑高，长页面滑不动） ── */
      .sales-native .sales-modal-box > .sales-split, .sales-native .sales-modal-box .sales-split { height: min(calc(100dvh - 48px), 804px);
        grid-template-rows: minmax(0, 1fr); min-height: 0; }
      .sales-native .sales-split > .sales-split-main, .sales-native .sales-split > .sales-split-nav { min-height: 0; max-height: 100%; overflow-y: auto; overscroll-behavior: contain; }
      @media (max-width: 720px) {
        .sales-native .sales-modal-box .sales-split { grid-template-rows: auto minmax(0, 1fr); }
      }
      .sales-native .sales-readonly { border: 0; padding: 0; margin: 0; min-width: 0; display: grid; gap: 10px; }
      .sales-native .sales-readonly-note { margin: 0; padding: 8px 12px; border-radius: 10px; background: var(--c-brand-soft); color: var(--c-brand); font-size: 12.5px; }
      .sales-native .sales-role-line { display: flex; align-items: center; gap: 8px; margin: 4px 0; font-size: 13px; }
      /* ── 设置页（整页，不再是弹窗） ── */
      .sales-native .sales-set-page { min-height: 100vh; background: var(--soft); }
      .sales-native .sales-set { display: grid; grid-template-columns: 232px minmax(0, 1fr); min-height: 100vh; }
      .sales-native .sales-set-nav { position: sticky; top: 0; align-self: start; height: 100vh; overflow-y: auto; display: flex; flex-direction: column; gap: 2px;
        padding: 16px 12px; border-right: 1px solid var(--line); background: var(--paper); }
      .sales-native .sales-set-back { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent;
        color: var(--muted); font-size: 13px; cursor: pointer; align-self: flex-start; }
      .sales-native .sales-set-back:hover { background: var(--hover); color: var(--ink); }
      .sales-native .sales-set-nav h2 { font-size: 18px; font-weight: 600; margin: 10px 10px 4px; }
      .sales-native .sales-set-group { font-size: 11.5px; color: var(--subtle); padding: 14px 10px 4px; }
      .sales-native .sales-set-item { display: flex; align-items: center; gap: 10px; min-height: 36px; padding: 0 10px; border: 0; border-radius: 10px; background: transparent;
        color: var(--ink); font: inherit; font-size: 13.5px; text-align: left; cursor: pointer; }
      .sales-native .sales-set-item svg { color: var(--muted); flex: none; }
      .sales-native .sales-set-item:hover { background: var(--hover); }
      .sales-native .sales-set-item[aria-current="page"] { background: var(--hover); font-weight: 600; }
      .sales-native .sales-set-item[aria-current="page"] svg { color: var(--ink); }
      .sales-native .sales-set-badge { margin-left: auto; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 999px; display: grid; place-items: center;
        background: var(--c-orange); color: #fff; font-size: 11px; font-weight: 600; }
      .sales-native .sales-set-logout { margin-top: auto; color: var(--muted); }
      .sales-native .sales-set-main { min-width: 0; padding: 28px 40px 60px; }
      .sales-native .sales-set-main > * { max-width: 780px; }
      .sales-native .sales-set-head { margin-bottom: 18px; display: grid; gap: 6px; }
      .sales-native .sales-set-title { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .sales-native .sales-set-head h1 { font-size: 22px; font-weight: 600; margin: 0; }
      .sales-native .sales-set-head p { margin: 0; color: var(--muted); font-size: 13.5px; line-height: 1.6; }
      .sales-native .sales-set-crumb { justify-self: start; border: 0; background: transparent; color: var(--muted); font-size: 13px; padding: 0; cursor: pointer; }
      .sales-native .sales-set-crumb:hover { color: var(--ink); }
      .sales-native .sales-set-stack { display: grid; gap: 14px; min-width: 0; }
      .sales-native .sales-set-card { display: grid; gap: 2px; min-width: 0; padding: 16px 18px; border: 1px solid var(--line); border-radius: 14px; background: var(--paper); box-shadow: var(--shadow-card); }
      .sales-native .sales-set-card > h3, .sales-native .sales-set-card-head h3 { font-size: 14px; font-weight: 600; margin: 0 0 4px; }
      .sales-native .sales-set-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .sales-native .sales-set-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 10px 0; border-top: 1px solid var(--line); }
      .sales-native .sales-set-card > h3 + .sales-set-row { border-top: 0; }
      .sales-native .sales-set-row > span:first-child { display: grid; gap: 2px; min-width: 0; }
      .sales-native .sales-set-row > span:first-child > span { font-size: 13.5px; color: var(--ink); }
      .sales-native .sales-set-row small, .sales-native .sales-set-rows small { font-size: 12px; color: var(--muted); line-height: 1.5; }
      .sales-native .sales-set-hint { margin: 4px 0 0; font-size: 12.5px; color: var(--muted); line-height: 1.6; }
      .sales-native .sales-set-caption { margin: 6px 0 0; font-size: 12px; color: var(--subtle); }
      .sales-native .sales-set-list { display: grid; gap: 10px; }
      .sales-native .sales-set-issue { display: flex; align-items: center; gap: 14px; width: 100%; padding: 14px 16px; border: 1px solid var(--c-orange-soft); border-radius: 14px;
        background: var(--paper); text-align: left; cursor: pointer; color: var(--ink); font: inherit; box-shadow: var(--shadow-card); }
      .sales-native .sales-set-issue:hover { border-color: var(--c-orange); }
      .sales-native .sales-set-issue-icon { width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; background: var(--c-orange-soft); color: var(--c-orange); flex: none; }
      .sales-native .sales-set-issue[data-tone="red"] .sales-set-issue-icon { background: var(--c-red-soft); color: var(--c-red); }
      .sales-native .sales-set-issue-text { display: grid; gap: 2px; flex: 1; min-width: 0; }
      .sales-native .sales-set-issue-text strong { font-size: 14px; font-weight: 600; }
      .sales-native .sales-set-issue-text small { font-size: 12.5px; color: var(--muted); line-height: 1.5; overflow-wrap: anywhere; }
      .sales-native .sales-set-issue-go { font-size: 13px; color: var(--muted); white-space: nowrap; }
      .sales-native .sales-set-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 10px; }
      .sales-native .sales-set-ok { display: grid; gap: 4px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--paper); text-align: left; color: var(--ink); font: inherit; cursor: pointer; }
      .sales-native .sales-set-ok:hover { background: var(--hover); }
      .sales-native .sales-set-ok > span { display: flex; align-items: center; gap: 8px; font-size: 13.5px; font-weight: 500; }
      .sales-native .sales-set-ok > span svg { color: var(--c-green); }
      .sales-native .sales-set-ok small { font-size: 12px; color: var(--muted); line-height: 1.5; }
      .sales-native .sales-set-gate { cursor: default; }
      .sales-native .sales-set-gate:hover { background: var(--paper); }
      .sales-native .sales-set-rows { list-style: none; margin: 0; padding: 0; display: grid; }
      .sales-native .sales-set-rows li { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid var(--line); }
      .sales-native .sales-set-rows li:first-child { border-top: 0; }
      .sales-native .sales-set-rows li > span:first-child { display: grid; gap: 2px; min-width: 0; }
      .sales-native .sales-set-rows b { font-weight: 500; font-size: 13.5px; }
      .sales-native .sales-set-rate { font-size: 13px; white-space: nowrap; }
      .sales-native .sales-set-filters { display: grid; gap: 8px; padding-bottom: 10px; margin-bottom: 4px; border-bottom: 1px solid var(--line); }
      .sales-native .sales-set-filters select, .sales-native .sales-set-card > select, .sales-native .sales-set-row select {
        height: 32px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--paper); color: var(--ink); font: inherit; font-size: 13px; }
      .sales-native .sales-set-main input[type="checkbox"] { appearance: none; -webkit-appearance: none; flex: none; width: 36px; height: 20px; margin: 0; border-radius: 999px;
        background: var(--line-strong); position: relative; cursor: pointer; transition: background .15s; }
      .sales-native .sales-set-main input[type="checkbox"]::after { content: ''; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
        background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.25); transition: transform .15s; }
      .sales-native .sales-set-main input[type="checkbox"]:checked { background: var(--primary-bg); }
      .sales-native .sales-set-main input[type="checkbox"]:checked::after { transform: translateX(16px); }
      .sales-native .sales-set-main input[type="checkbox"]:disabled { opacity: .5; cursor: not-allowed; }
      .sales-native .sales-set-switch { cursor: pointer; }
      .sales-native label.sales-set-switch:not(.sales-set-row) { display: inline-flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--muted); }
      .sales-native .sales-set-choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
      .sales-native .sales-set-choice { display: grid; gap: 4px; padding: 12px 14px; border: 1px solid var(--line-strong); border-radius: 12px; background: var(--paper);
        text-align: left; cursor: pointer; color: var(--ink); font: inherit; }
      .sales-native .sales-set-choice strong { font-size: 13.5px; font-weight: 600; }
      .sales-native .sales-set-choice small { font-size: 12px; color: var(--muted); line-height: 1.5; }
      .sales-native .sales-set-choice[aria-pressed="true"] { border-color: var(--ink); box-shadow: inset 0 0 0 1px var(--ink); }
      .sales-native .sales-set-tech { min-width: 0; border: 1px dashed var(--line-strong); border-radius: 12px; padding: 10px 14px; }
      .sales-native .sales-set-tech > summary { cursor: pointer; font-size: 13px; color: var(--muted); }
      .sales-native .sales-set-tech[open] { display: grid; gap: 10px; }
      .sales-native .sales-set-tech label { display: grid; gap: 4px; font-size: 12.5px; color: var(--muted); }
      .sales-native .sales-set-tech input:not([type="checkbox"]), .sales-native .sales-set-tech textarea { min-height: 32px; padding: 0 10px; border: 1px solid var(--line-strong);
        border-radius: 8px; background: var(--paper); color: var(--ink); font: inherit; font-size: 13px; }
      .sales-native .sales-set-tech textarea { padding: 8px 10px; }
      .sales-native .sales-set-savebar, .sales-native .sales-set-main .sales-settings-footer, .sales-native .sales-set-main .sales-config-save {
        position: sticky; bottom: 0; z-index: 2; display: flex; justify-content: flex-end; gap: 8px; padding: 12px 0; margin-top: 4px;
        background: color-mix(in srgb, var(--soft) 88%, transparent); backdrop-filter: blur(6px); }
      .sales-native .sales-set-device { display: grid; gap: 4px; padding: 12px 0; border-top: 1px solid var(--line); }
      .sales-native .sales-set-device-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .sales-native .sales-set-device p { margin: 0; font-size: 12.5px; }
      .sales-native .sales-set-device small { font-size: 12px; color: var(--muted); }
      /* 旧面板放进设置页后统一成卡片 */
      .sales-native .sales-set-main .sales-setup-step { display: grid; gap: 6px; padding: 16px 18px; border: 1px solid var(--line); border-radius: 14px; background: var(--paper); box-shadow: var(--shadow-card); }
      .sales-native .sales-set-main .sales-config-group { margin: 0; padding: 14px 18px; border: 1px solid var(--line); border-radius: 14px; background: var(--paper); box-shadow: var(--shadow-card); }
      .sales-native .sales-set-main .sales-config-group > legend { float: left; width: 100%; padding: 0 0 8px; font-size: 14px; font-weight: 600; }
      .sales-native .sales-set-main > .sales-daily, .sales-native .sales-set-main > .sales-section, .sales-native .sales-set-main > section:not(.sales-set-card) {
        padding: 16px 18px; border: 1px solid var(--line); border-radius: 14px; background: var(--paper); box-shadow: var(--shadow-card); }
      .sales-native .sales-set-main .sales-person > h2 { display: none; }
      @media (max-width: 760px) {
        .sales-native .sales-set { grid-template-columns: minmax(0, 1fr); }
        .sales-native .sales-set-nav { position: static; height: auto; flex-direction: row; overflow-x: auto; border-right: 0; border-bottom: 1px solid var(--line); padding: 8px; }
        .sales-native .sales-set-group, .sales-native .sales-set-nav h2 { display: none; }
        .sales-native .sales-set-item { white-space: nowrap; }
        .sales-native .sales-set-logout { margin-top: 0; }
        .sales-native .sales-set-main { padding: 18px 16px 40px; }
      }
      .sales-native .sales-set-main > :has(.sales-config-group), .sales-native .sales-set-main > .sales-readonly { padding: 0; border: 0; background: transparent; box-shadow: none; display: grid; gap: 14px; }
      .sales-native .sales-set-main .sales-person:has(> h2) { display: none; }
      .sales-native .sales-set-main article.sales-section { display: grid; gap: 6px; padding: 14px 0; border-top: 1px solid var(--line); }
      .sales-native .sales-set-main article.sales-section:first-of-type { border-top: 0; padding-top: 0; }
      .sales-native .sales-set-main article.sales-section > h3 { margin: 0; font-size: 14px; font-weight: 600; }
      /* ── 设置弹窗：宽 1040、高 760，左边菜单不动，右边内容自己滚 ── */
      .sales-native .sales-modal-box[data-variant="settings"] { width: min(calc(100% - 64px), 1040px); height: min(calc(100dvh - 64px), 760px);
        max-height: none; border-radius: 18px; }
      .sales-native .sales-modal-box[data-variant="settings"] > .sales-set { height: 100%; min-height: 0; grid-template-columns: 212px minmax(0, 1fr); }
      .sales-native .sales-modal-box .sales-set-nav { position: static; height: 100%; padding: 20px 12px 14px; }
      .sales-native .sales-modal-box .sales-set-nav h2 { margin-top: 0; }
      .sales-native .sales-modal-box .sales-set-main { height: 100%; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 24px 32px 0;
        background: var(--soft); }
      .sales-native .sales-modal-box .sales-set-main > * { max-width: none; }
      .sales-native .sales-modal-box .sales-set-main > :last-child { margin-bottom: 24px; }
      .sales-native .sales-set-head { position: relative; padding-right: 40px; }
      .sales-native .sales-set-close { position: absolute; top: -6px; right: -10px; }
      .sales-native .sales-modal-box .sales-set-savebar, .sales-native .sales-modal-box .sales-set-main .sales-settings-footer,
      .sales-native .sales-modal-box .sales-set-main .sales-config-save { margin-bottom: 0; }
      @media (max-width: 760px) {
        .sales-native .sales-modal-box[data-variant="settings"] { width: 100%; height: 100dvh; border-radius: 0; }
        .sales-native .sales-modal-box[data-variant="settings"] > .sales-set { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
        .sales-native .sales-modal-box .sales-set-nav { height: auto; }
        .sales-native .sales-modal-box .sales-set-main { padding: 16px 16px 0; }
      }
      /* ── 成交 ── */
      .sales-native .sales-deals { display: grid; gap: 10px; }
      .sales-native .sales-deals > h2 { display: flex; align-items: baseline; gap: 10px; margin: 0; font-size: 16px; }
      .sales-native .sales-deals > h2 small { font-size: 12px; font-weight: 400; color: var(--muted); }
      .sales-native .sales-deal-card { display: grid; gap: 8px; padding: 14px 16px; border: 1px solid var(--c-green-soft); border-radius: 14px; background: var(--paper); box-shadow: var(--shadow-card); }
      .sales-native .sales-deal-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
      .sales-native .sales-deal-head small { font-size: 12px; color: var(--muted); }
      .sales-native .sales-deal-card blockquote { margin: 0; padding: 8px 12px; border-radius: 10px; background: var(--c-green-soft); color: var(--ink); font-size: 13px; }
      .sales-native .sales-deal-form { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px 12px; }
      .sales-native .sales-deal-form label { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
      .sales-native .sales-deal-form input { height: 32px; padding: 0 10px; border: 1px solid var(--line-strong); border-radius: 8px; background: var(--paper); color: var(--ink); font: inherit; font-size: 13px; }
      .sales-native .sales-deal-form .sales-actions { grid-column: 1 / -1; }
      .sales-native .sales-deal-recent { padding: 10px 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--paper); }
      .sales-native .sales-deal-recent > summary { cursor: pointer; font-size: 13px; }
      .sales-native .sales-deal-recent ul { list-style: none; margin: 8px 0 0; padding: 0; display: grid; }
      .sales-native .sales-deal-recent li { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 0; border-top: 1px solid var(--line); }
      .sales-native .sales-deal-recent li > span:first-child { display: grid; gap: 2px; }
      .sales-native .sales-deal-recent small { font-size: 12px; color: var(--muted); }
      .sales-native .sales-deal-register { display: grid; gap: 8px; }
    `;
