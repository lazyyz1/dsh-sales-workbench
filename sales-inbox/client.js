(() => {
const bundle = {
  id: 'dsh-sales-inbox',
  factory(require, options) {
    const teamMode = options?.team === true;
    const teamApi = '/sales/team-api/';
    const workspaceAssets = teamMode ? '/sales/team-static/' : '/api/sales/';
    function checkSession(response) {
      if (teamMode && response.status === 401) options.onSessionExpired();
      if (teamMode && response.status === 409) void response.clone().json().then(data => {
        if (data.code === 'WECOM_BINDING_REQUIRED') window.dispatchEvent(new Event('sales-binding-required'));
      }, () => undefined);
    }
    const { createElement: h, Fragment, useEffect, useRef, useState } = require('react');
    const inbox = 'sales-inbox';
    const mine = 'sales-mine';
    const archive = 'sales-archive';
    let preferredLeadId;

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


    const httpsLink = value => {
      const url = typeof value === 'string' && URL.parse(value);
      return url?.protocol === 'https:' && !url.username && !url.password ? url.href : null;
    };
    const timeFormat = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    // 旧数据里有缺时间或时间写错的记录（如企微存量导入），格式化失败会让整页渲染中断，统一显示「时间未记录」。
    const safeDate = value => { const date = new Date(value ?? NaN); return Number.isNaN(date.getTime()) ? null : date; };
    const when = iso => { const date = safeDate(iso); return date ? timeFormat.format(date) : '时间未记录'; };
    const clockFormat = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const clock = value => { const date = safeDate(value); return date ? clockFormat.format(date) : '--:--'; };
    const icon = path => ({ size = 16 } = {}) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round', 'aria-hidden': true,
    }, h('path', { d: path }));
    const inboxIcon = icon('M4 5h16l2 10v4H2v-4L4 5zm-2 10h6l2 2h4l2-2h6');
    const archiveIcon = icon('M3 7h18v13H3zM3 4h18v3H3zM9 12h6');
    const salesIcon = icon('M4 19V9M10 19V5M16 19v-7M22 19H2');
    const peopleIcon = icon('M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4m-5-6a4 4 0 1 1-8 0 4 4 0 0 1 8 0zm6 0a3 3 0 0 0-3-3');
    const connIcon = icon('M9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0zM3.6 9a9 9 0 0 1 4.4-4.6M20.4 9a9 9 0 0 0-4.4-4.6M3.6 15a9 9 0 0 0 4.4 4.6M20.4 15a9 9 0 0 1-4.4 4.6');
    const searchIcon = icon('M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0zm3 9-4-4');
    // SF Symbols 风格线性图标（与 workspace.js 同一套路径）：aria-hidden、无文字节点。
    const glyphPaths = {
      overview: 'M4 4.5h7v7H4zM13 4.5h7v4h-7zM13 10.5h7v9h-7zM4 13.5h7v6H4z',
      chat: 'M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5z',
      reply: 'M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5zM12.5 8.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z',
      follow: 'M12 21a9 9 0 1 0-9-9M12 7v5l3 2M3 16v5h5',
      sparkle: 'M11 3.5l1.6 4.4 4.4 1.6-4.4 1.6L11 15.5l-1.6-4.4L5 9.5l4.4-1.6zM18 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z',
      zap: 'M13 3 5 13.5h6L10 21l8-10.5h-6z',
      calendar: 'M4 5.5h16v15H4zM4 10h16M8.5 3v4M15.5 3v4',
      award: 'M12 15a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM8.8 13.8 7.5 21l4.5-2.5 4.5 2.5-1.3-7.2',
      target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12 12.5v-1',
      wallet: 'M4 7.5h15.5v11H4zM4 7.5l11-3v3M16 13h.5',
      message: 'M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5z',
      mic: 'M12 3.5a3 3 0 0 0-3 3V11a3 3 0 0 0 6 0V6.5a3 3 0 0 0-3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5v3',
      note: 'M6 3.5h8.5l3.5 3.5v13.5H6zM14 3.5V7.5h4M9 12h6M9 15.5h4',
      quote: 'M6 7h4v4c0 3.2-1.4 5-4 6M14 7h4v4c0 3.2-1.4 5-4 6',
      desktop: 'M3.5 5h17v11h-17zM9 20h6M12 16v4',
      folder: 'M3.5 6.5h6l2 2h9v10h-17z',
      plug: 'M9 3.5v5M15 3.5v5M6.5 8.5h11V12a5.5 5.5 0 0 1-11 0zM12 17.5v3',
      sliders: 'M5 4v16M12 4v16M19 4v16M3 9h4M10 15h4M17 7h4',
      book: 'M5 4.5h10a3 3 0 0 1 3 3v12.5H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h10',
      users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.8c1.8.7 3 2.6 3 5.2',
      shield: 'M12 3.5l7.5 3v5.5c0 4.5-3.2 7.6-7.5 8.5-4.3-.9-7.5-4-7.5-8.5V6.5zM9 12l2 2 4-4',
      back: 'M15 5l-7 7 7 7',
      lock: 'M6 11h12v9.5H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
      user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c0-4 3.4-6.5 7.5-6.5s7.5 2.5 7.5 6.5',
    };
    const glyph = (name, size = 16) => h('svg', {
      className: 'sales-glyph', width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false',
    }, h('path', { d: glyphPaths[name] }));
    // 按名字哈希出 0..4 的柔和头像色组，与 workspace.js 的 avatarTone 同一算法，列表与会话头像颜色一致。
    const avatarTone = name => {
      let hash = 0;
      for (const char of String(name || '')) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
      return hash % 5;
    };
    const avatarTile = (name, className = 'sales-tile') => h('span', { className, 'data-tone': avatarTone(name), 'aria-hidden': true }, [...(name || '客')][0]);
    const placeholderText = value => /^(?:待补充|待确认|待安排|未提及|待判断|还不知道|还没安排|还没定|有几个说法，待确认)$/.test(String(value ?? '').trim());
    const quietValue = value => placeholderText(value) ? h('span', { className: 'is-placeholder' }, value) : value;

    // 侧栏红点：链路异常才亮，正常时保持干净
    let health = null;
    const healthListeners = new Set();

    function healthOk(value) {
      if (!value || value.error) return false;
      return Boolean(value.wecom?.token) && Boolean(value.wecom?.permission)
        && Boolean(value.archive?.online) && Boolean(value.sync?.running);
    }

    async function refreshHealth() {
      try {
        const response = await fetch('/sales/api/status', { headers: { accept: 'application/json' } });
        const result = await response.json();
        health = response.ok ? result : { error: true };
      } catch {
        health = { error: true };
      }
      for (const listener of healthListeners) listener(health);
    }

    /** 「连接状态」的侧栏图标：异常时右上角挂一个红点。 */
    function ConnGlyph(props) {
      const [value, setValue] = useState(health);
      useEffect(() => {
        healthListeners.add(setValue);
        void refreshHealth();
        const timer = window.setInterval(() => { void refreshHealth(); }, 60000);
        return () => {
          healthListeners.delete(setValue);
          window.clearInterval(timer);
        };
      }, []);
      const bad = value !== null && !healthOk(value);
      return h('span', { style: { position: 'relative', display: 'inline-flex' } },
        connIcon(props),
        bad && h('span', {
          style: {
            position: 'absolute', right: '-1px', top: '-1px', width: '6px', height: '6px',
            borderRadius: '50%', background: 'var(--dsw-alias-state-danger-primary,#ff7875)',
          },
        }));
    }

    let customerRead;
    function getLead(payload, signal) {
      if (!teamMode || payload || signal) return fetchLead(payload, signal);
      return customerRead ??= fetchLead(null, AbortSignal.timeout(15000)).finally(() => { customerRead = undefined; });
    }

    async function fetchLead(payload, signal) {
      const request = payload ? {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      } : { signal };
      const endpoint = teamMode ? teamApi + (payload ? 'customers' : 'customers?view=list') : payload ? '/sales/api/lead' : '/api/sales/lead';
      const response = await fetch(endpoint, request);
      checkSession(response);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '操作暂时不可用');
      if (teamMode) return { ...result, agents: [result.person], dailyAgents: [result.person],
        chatWorkspaceReady: true, gradeSuggestionReady: true };
      return result;
    }

    async function wecomFollow(payload) {
      const response = await fetch('/api/sales/wecom-follow', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '企微客户操作失败');
      return data;
    }

    const button = (label, props = {}) => h('button', { className: 'sales-button', type: 'button', ...props }, label);
    const caption = (text, props = {}) => h('p', { className: 'sales-muted', ...props }, text);
    const status = stage => h('span', { className: 'sales-status', 'data-stage': stage }, stage);
    const resolveAgentName = (id, agents = []) => Array.isArray(agents) && agents.find(agent => agent.id === id)?.name ||
      (!id || /^P-/.test(id) ? '未知操作人' : id);
    const quietButton = (label, props = {}) => button(label, { className: 'sales-button sales-small-button', ...props });
    const stat = (label, value, note) => h('div', { className: 'sales-stat', key: label },
      h('span', null, label), h('strong', null, value), note && h('small', null, note));
    const eventLabel = { assign: '分派客资', follow: '记录跟进', import: '新增客户', handoff: '客户交接', grade: '调整等级',
      'purchase-grade': '事项评级', 'purchase-fact': '修改事项资料', 'purchase-decision': '确认购买事项',
      'queue-status': '更新状态', 'wecom-removed': '企微客户流失', 'wecom-restored': '企微客户恢复', 'identity-claim': '认领会话' };
    const queueLabels = { current: '全部在跟', first: '刚加上', following: '跟进中', reactivate: '待二次激活', closed: '已结束' };
    const inCurrentQueue = item => !['reactivate', 'closed'].includes(item.queueStatus);
    const queueLabel = item => queueLabels[item.queueStatus] || item.stage;
    const fact = (label, value) => h('div', { key: label }, h('dt', null, label), h('dd', null, value));

    const gradeLabel = value => h('span', { className: 'sales-grade', 'data-grade': value || '' }, value ? value + ' 级' : '待分级');
    const displayGrade = lead => lead.effectiveGrade ?? lead.grade;
    const businessTimeInput = (timeZone = 'Asia/Shanghai', date = new Date()) => new Intl.DateTimeFormat('sv-SE', {
      timeZone, dateStyle: 'short', timeStyle: 'short',
    }).format(date).replace(' ', 'T');

    // 页面里自己画的确认框 / 填写框。
    // 工作台嵌在 DeepSeek Harness 和侧边栏里时，浏览器自带的 confirm / prompt 会被拦掉（直接当作「取消」），
    // 所以「办理离职」「解绑」「退出登录」这类要确认的操作一律用这个。
    function askDialog(message, { input = false, okLabel = '确定', placeholder = '' } = {}) {
      return new Promise(resolve => {
        const dialog = document.createElement('dialog');
        dialog.setAttribute('aria-label', '请确认');
        dialog.style.cssText = 'border:0;border-radius:16px;padding:20px 22px 16px;width:min(420px,calc(100vw - 40px));' +
          'box-shadow:0 18px 48px rgba(15,17,21,.22);font:14px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;' +
          'color:#0f1115;background:#fff;';
        const text = document.createElement('p');
        text.textContent = message;
        text.style.cssText = 'margin:0 0 14px;white-space:pre-line;';
        dialog.append(text);
        let field = null;
        if (input) {
          field = document.createElement('textarea');
          field.rows = 3;
          field.placeholder = placeholder;
          field.style.cssText = 'width:100%;box-sizing:border-box;margin:0 0 14px;padding:8px 10px;border:1px solid rgba(15,17,21,.16);' +
            'border-radius:10px;font:inherit;resize:vertical;';
          dialog.append(field);
        }
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;';
        const make = (label, primary) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = label;
          button.style.cssText = 'height:32px;padding:0 14px;border-radius:9px;font:inherit;cursor:pointer;' + (primary
            ? 'border:0;background:#0f1115;color:#fff;' : 'border:1px solid rgba(15,17,21,.16);background:#fff;color:#0f1115;');
          return button;
        };
        const cancel = make('取消', false);
        const ok = make(okLabel, true);
        row.append(cancel, ok);
        dialog.append(row);
        let done = false;
        const finish = value => {
          if (done) return;
          done = true;
          dialog.close();
          dialog.remove();
          resolve(value);
        };
        cancel.addEventListener('click', () => finish(input ? null : false));
        ok.addEventListener('click', () => {
          if (!input) return finish(true);
          const value = field.value.trim();
          if (!value) { field.focus(); field.style.borderColor = '#c92a2a'; return; }
          finish(value);
        });
        dialog.addEventListener('cancel', event => { event.preventDefault(); finish(input ? null : false); });
        document.body.append(dialog);
        dialog.showModal();
        (field || ok).focus();
      });
    }
    const askConfirm = (message, okLabel) => askDialog(message, { okLabel });
    const askText = (message, placeholder) => askDialog(message, { input: true, placeholder });

    async function dailyRequest(actor, payload, signal, view, id, date) {
      const options = payload ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal,
      } : { signal };
      const query = new URLSearchParams(teamMode ? {} : { actor });
      if (view) query.set('view', view);
      if (id) query.set('id', id);
      if (date) query.set('date', date);
      const response = await fetch((teamMode ? teamApi + 'daily' : '/api/sales/daily') + '?' + query, options);
      checkSession(response);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '日报暂不可用');
      return data;
    }

    function salesSettingsHash(hash) {
      const [path, query] = hash.split('?');
      const legacy = { '#sales-wecom': 'status', '#sales-conn': 'status', '#sales-team-accounts': 'accounts' };
      if (Object.hasOwn(legacy, path)) return '#sales-settings?section=' + legacy[path];
      if (path !== '#sales-settings') return '';
      const section = new URLSearchParams(query).get('section');
      return section ? '#sales-settings?section=' + encodeURIComponent(section) : '#sales-settings';
    }
    function linkedSettingsSection() {
      const hash = salesSettingsHash(window.location.hash);
      return hash ? new URLSearchParams(hash.split('?')[1]).get('section') || '' : null;
    }
    const reportHashes = ['#sales-daily', '#sales-feishu-master', '#sales-boss-board', '#sales-team', '#sales-reports', '#sales-settings'];

    const conversationLabels = { effective: '聊到了具体业务', insufficient: '提了一句，不确定算不算', none: '没聊业务' };
    const confidenceLabel = confidence => ({ high: '比较确定', medium: '不太确定', low: '拿不准' })[confidence] || '';

    function BusinessFactNote({ item, onEdit, onRevoke, locked }) {
      const fact = item.confirmation;
      if (!fact && !item.legacyIncomplete && !item.factHistory?.length) return null;
      return h('div', { className: 'sales-actions' },
        item.needsReview && caption(item.needsReview, { role: 'status' }),
        item.legacyIncomplete && caption('旧记录的时间或结果不完整，原记录已保留。'),
        item.factHistory?.length > 0 && h('details', null, h('summary', null, '以前的确认记录'),
          ...item.factHistory.map((row, index) => h('div', { key: row.eventId + ':' + index },
            caption([row.source, row.byName, row.at && when(row.at), row.confirmed ? '已确认' : '已撤销',
              row.confirmed ? row.reason : row.revokeReason]
              .filter(Boolean).join(' · ')),
            row.evidence?.length > 0 && evidenceList(row.evidence, '当时依据')))),
        item.canConfirm && (fact || item.revokedByOwner) && button(item.revokedByOwner ? '重新登记' :
          item.source === 'system' ? '改一下' : '修订记录', { disabled: locked, onClick: () => onEdit(item) }),
        item.canConfirm && fact && button('撤销确认', { disabled: locked, onClick: () => onRevoke(item) }));
    }

    const reviewKinds = {
      communication: { label: '有效沟通', positive: 'effective', yes: '算有效', no: '不算', suggest: '让 AI 看看',
        statuses: conversationLabels, none: '没有有效沟通' },
      appointment: { label: '预约', positive: 'ready', yes: '算约上了', no: '没约成', suggest: '让 AI 看看约没约',
        statuses: { ready: '客户同意了具体时间', pending: '约了但时间没定', none: '没约' }, none: '没约成' },
      diagnosis: { label: '完成诊断', positive: 'completed', yes: '算完成了', no: '没完成', suggest: '让 AI 看看',
        statuses: { completed: '有完成诊断的记录', scheduled: '只是约了或在准备', unclear: '说完成了，还要确认', none: '没有诊断记录' }, none: '没完成诊断' },
    };

    function reviewVerdict(kind, suggestion, decision) {
      return suggestion ? (suggestion.status === (decision === 'none' ? 'none' : reviewKinds[kind].positive) ? 'adopt' : 'override') : undefined;
    }

    function DailyReviewCard({ kind, item, date, role, onUpdate, onEdit, onRevoke, locked }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [reason, setReason] = useState(item.confirmation?.reason || '');
      const spec = reviewKinds[kind];
      const draft = item.suggestion;
      const confirmed = item.confirmation;
      const confirmable = item.canConfirm && (!confirmed || item.stale) && Boolean(draft);
      const positive = draft?.status === spec.positive;
      const appointmentTime = kind === 'appointment' && draft?.scheduledAt;
      const evidence = draft?.evidence || [];
      const quote = evidence.find(row => row.from === '客户') || evidence[0];
      const confidence = confidenceLabel(draft?.confidence);
      async function run(operation, decision) {
        setBusy(true);
        setError('');
        try {
          await dailyRequest(role, { action: kind + '-' + operation, id: item.id, date, version: item.version,
            decision, reason, ...(operation === 'confirm' && { aiVerdict: reviewVerdict(kind, draft, decision),
              onBehalfOf: item.onBehalfOf, eventId: item.factHistory?.at(-1)?.eventId || confirmed?.eventId, revision: item.factHistory?.at(-1)?.revision }) });
          onUpdate();
        } catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      const disabled = busy || locked;
      const adopt = decision => ({ disabled, className: 'sales-button sales-small-button sales-primary',
        onClick: () => void run('confirm', decision) });
      return h('article', { className: 'sales-conversation-card', 'aria-label': item.name + ' · ' + spec.label },
        h('div', { className: 'sales-grade-assessment-head' },
          h('div', { className: 'sales-actions' }, h('strong', null, item.name), h('small', { className: 'sales-label' }, spec.label),
            role === 'manager' && item.owner?.name && h('small', { className: 'sales-label' },
              item.onBehalfOf ? '代办 · ' + item.owner.name : item.owner.name)),
          draft ? pill('AI 判断 · ' + (appointmentTime ? '已约 ' + appointmentTime.slice(5).replace('T', ' ').replace('-', '/') : spec.statuses[draft.status] || '未识别')
            + (confidence ? ' · ' + confidence : ''), 'blue')
            : item.sourceLabel && pill(item.sourceLabel)),
        error && caption(error, { role: 'alert' }),
        draft ? h(Fragment, null,
          draft.reason && caption(draft.reason),
          quote && h('p', { className: 'sales-review-quote' }, '“' + quote.text + '”',
            quote.at && h('span', { className: 'sales-label' }, ' · ' + clock(quote.at))),
          draft.completedOn && caption('实际完成日期 · ' + draft.completedOn))
          : h('div', { className: 'sales-actions' }, caption('当天有 ' + item.sourceCount + ' 条记录'),
            quietButton(busy ? '核对中…' : spec.suggest, { disabled, onClick: () => void run('suggest') })),
        item.source === 'manual' && caption(item.revokedByOwner ? '人工已撤销，未计入日报。'
          : confirmed?.decision === 'none' ? '人工认定未达成，未计入日报。' : '人工已确认，已计入日报。'),
        confirmed && caption([item.sourceLabel, confirmed.byName, confirmed.at && when(confirmed.at), confirmed.reason,
          confirmed.scheduledAt && '预约 ' + confirmed.scheduledAt.replace('T', ' ')].filter(Boolean).join(' · ')),
        draft && confirmable && h(Fragment, null,
          kind === 'communication' && !positive && draft.status !== 'none' && h('label', { className: 'sales-form' }, '觉得算有效的话，写一句当天聊了什么业务',
            h('input', { type: 'text', maxLength: 200, value: reason, onChange: event => setReason(event.target.value) })),
          h('div', { className: 'sales-actions' },
            (positive || kind === 'communication' && draft.status !== 'none') && quietButton(
              appointmentTime ? '确认 ' + appointmentTime.slice(11, 16) : spec.yes, adopt(kind === 'communication' ? 'effective' : undefined)),
            draft.status === 'none' ? quietButton('确认' + spec.none, adopt('none'))
              : kind !== 'appointment' && quietButton(spec.no, { disabled, onClick: () => void run('confirm', 'none') }),
            kind === 'appointment' ? quietButton('改时间 / 不算', { disabled, onClick: () => onEdit(item) })
              : quietButton('改一下', { disabled, onClick: () => onEdit(item) })),
          kind === 'communication' && positive && h('details', null, h('summary', null, '补充说明'),
            h('input', { type: 'text', 'aria-label': '补充说明', maxLength: 200, value: reason, onChange: event => setReason(event.target.value) }))),
        kind === 'appointment' && draft && confirmable && draft.status !== 'none' &&
          h('details', null, h('summary', null, '直接记为没约成'),
            quietButton(spec.no, { disabled, onClick: () => void run('confirm', 'none') })),
        item.aiRecognized && caption('已计入日报，可由负责销售修改。'),
        evidence.length > 0 && h('details', null, h('summary', null, '看聊天原话'), evidenceList(evidence, spec.label + '的原话')),
        h(BusinessFactNote, { item, onEdit, onRevoke, locked: disabled }));
    }

    const reviewedMetrics = {
      conversation: ['communicationConfirmed', 'communicationAiRecognized'],
      booking: ['appointmentConfirmed', 'appointmentAiRecognized'],
      diagnosis: ['diagnosisConfirmed', 'diagnosisAiRecognized'],
    };

    function DossierFields({ dossier }) {
      if (!dossier) return null;
      const values = Object.values(dossier.fields).filter(item => item.value || item.manual || item.candidates?.length || item.withdrawn);
      const source = item => caption([when(item.at), item.actor === '销售' ? '销售记录' : '客户自述', '“' + item.excerpt + '”'].join(' · '));
      return h(Fragment, null,
        dossier.unresolvedIdentity && caption('以前有个同名客户，不确定是不是同一个人。', { role: 'status' }),
        values.length ? h('dl', { className: 'sales-facts sales-master-facts' },
          ...values.map(item => h('div', { key: item.label },
            h('dt', null, item.label), h('dd', null, item.value ? item.value + (item.manual ? ' · 人工修正' : '') :
              item.manual ? '已人工清空' : item.withdrawn ? '已撤回或未批准' : '待确认'),
            item.items?.length > 0 && h('details', null, h('summary', null, '查看各项依据（' + item.items.length + '）'),
              ...item.items.map(evidence => h('div', { key: evidence.id }, h('strong', null, evidence.value), source(evidence)))),
            item.candidates?.length > 0 && h('details', null, h('summary', null, item.manual ? '与人工值不同的聊天依据' : '可能是这几位'),
              ...item.candidates.map(evidence => h('div', { key: evidence.id }, h('strong', null, evidence.value), source(evidence)))))))
          : caption('聊天中暂未识别到明确的客户资料。'));
    }

    function CustomerDossier({ lead, role, canEdit, onLoaded }) {
      const [dossier, setDossier] = useState(null);
      const [error, setError] = useState('');
      const [editing, setEditing] = useState(false);
      const [busy, setBusy] = useState(false);
      const [repair, setRepair] = useState(null);
      const [sorting, setSorting] = useState(false);
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        const request = new AbortController();
        dailyRequest(role, null, request.signal, 'customer-dossier', lead.id).then(data => {
          if (!request.signal.aborted) setDossier(data);
        }).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        return () => request.abort();
      }, [role, lead.id, lead.events?.length, lead.chatFacts?.version, revision]);
      useEffect(() => { if (dossier) onLoaded?.(dossier); }, [dossier, onLoaded]);

      async function save(changes) {
        setBusy(true);
        setError('');
        try {
          setDossier(await dailyRequest(role, { action: 'dossier-edit', id: lead.id, version: dossier.version, changes }));
          setEditing(false);
        } catch (error) {
          setError(error.message);
          setRevision(value => value + 1);
        } finally { setBusy(false); }
      }

      async function organize(preview) {
        setBusy(true);
        setSorting(!preview);
        setError('');
        setRepair(null);
        try {
          const result = await dailyRequest(role, { id: lead.id, retry: dossier.history?.state === 'failed',
            action: preview ? 'dossier-repair-preview' : 'dossier-organize' });
          if (preview) setRepair(result);
          else setDossier(result);
        } catch (error) {
          setError(error.message);
        } finally { setBusy(false); setSorting(false); }
      }

      function submit(event) {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const changes = Object.fromEntries(Object.entries(dossier.fields)
          .filter(([key,item]) => values.get(key).trim() !== item.value)
          .map(([key]) => [key, { value: values.get(key) }]));
        if (changes.contact) changes.contact.reason = values.get('contactCorrectionReason');
        if (!Object.keys(changes).length) { setEditing(false); return; }
        void save(changes);
      }
      const rows = dossier?.activities || [];
      const history = dossier?.history;
      const progress = { complete: '历史资料整理完成', pending: '历史资料待继续整理', organizing: '正在整理历史资料',
        failed: '历史资料部分失败，可重试', unavailable: '历史资料等待配置分析模型' };
      return h('section', { className: 'sales-section', 'aria-label': '客户档案' },
        h('div', { className: 'sales-actions' }, h('h3', null, '客户档案'),
          canEdit && dossier && button(editing ? '收起修正' : '修正资料', {
            disabled: busy, onClick: () => setEditing(value => !value),
          })),
        error && caption(error, { role: 'alert' }),
        !dossier && !error && caption('正在读取客户档案…', { role: 'status' }),
        history?.total > 0 && caption((sorting ? '正在整理历史资料' : progress[history.state]) + ' · ' +
          history.done + ' / ' + history.total + ' 条', { role: 'status' }),
        history?.previewOnly && caption('历史资料仅开放差异预览。'),
        history?.total > 0 && !['unavailable', 'complete'].includes(history.state) && h('div', { className: 'sales-actions' },
          button('预览下一批资料差异', { disabled: busy, onClick: () => void organize(true) }),
          canEdit && !history.previewOnly && button(history.state === 'failed' ? '重试历史整理' : '继续整理历史资料',
            { disabled: busy, onClick: () => void organize(false) })),
        repair && h('details', { open: true }, h('summary', null, '本批差异预览'),
          caption('预计整理到 ' + repair.done + ' / ' + repair.total + ' 条 · 当前档案与飞书均未写入'),
          repair.state === 'failed' && caption('本批分析失败，已完成范围保留。', { role: 'alert' }),
          ...((repair.changes || []).map(item => caption(item.label + ' · ' + (item.preserved ? '保留人工值 ' + (item.after || '已清空') :
            (item.before || '待补充') + ' → ' + (item.after || '待补充')), { key: item.field }))),
          ...[['新增自动事实', repair.added], ['旧自动事实失效', repair.inactive]].filter(([,items]) => items?.length)
            .map(([label, items]) => h('details', { key: label }, h('summary', null, label + '（' + items.length + '）'),
              ...items.map(item => caption((dossier.fields[item.field]?.label || item.field) + ' · ' + item.value + ' · “' + item.excerpt + '”',
                { key: item.id })))),
          repair.summary?.after && caption('飞书摘要预览 · ' + repair.summary.after)),
        dossier && !editing && h(DossierFields, { dossier }),
        editing && dossier && h('form', { className: 'sales-form', onSubmit: submit, key: dossier.version },
          ...Object.entries(dossier.fields).map(([key,item]) => h('div', { key },
            h('label', null, item.label, h('textarea', { name: key, defaultValue: item.value, rows: 1, maxLength: 800, disabled: busy })),
            key === 'contact' && h('label', null, '联系限制修正依据', h('input', { name: 'contactCorrectionReason', maxLength: 500, disabled: busy })),
            item.manual && button('恢复自动整理', { disabled: busy, onClick: () => void save({ [key]: { restore: true } }) }))),
          button(busy ? '保存中…' : '保存修正', { type: 'submit', disabled: busy })),
        dossier && h('details', { className: 'sales-customer-disclosure' },
          h('summary', null, '跟进过程（' + rows.length + '）'),
          rows.length ? h('ol', { className: 'sales-grade-evidence' },
            ...rows.map(item => h('li', { key: item.id }, caption(when(item.at) + ' · ' + item.type),
              h('span', null, item.detail), item.excerpt && h('details', null,
                h('summary', null, '查看聊天依据'), h('p', null, item.excerpt)))))
            : caption('暂无实质跟进记录。')));
    }

    function CustomerMaster({ role, customers, initialId, onBack, onCustomer, configured, masterName }) {
      const [id, setId] = useState(() => customers.find(item => item.id === initialId)?.id ??
        [...customers].sort((a, b) => (Date.parse(b.chatFacts?.lastAt || b.lastChatAt) || 0) -
          (Date.parse(a.chatFacts?.lastAt || a.lastChatAt) || 0))[0]?.id ?? '');
      const [data, setData] = useState(null);
      const [fillPreview, setFillPreview] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        if (!id) return;
        const request = new AbortController();
        setError('');
        dailyRequest(role, null, request.signal, 'customer-master', id).then(result => {
          if (!request.signal.aborted) setData(result);
        }).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        return () => request.abort();
      }, [role, id, revision]);
      const customer = data?.id === id ? data : null;
      const selected = customers.find(item => item.id === id);
      async function upload() {
        setBusy(true);
        setError('');
        try {
          setData(await dailyRequest(role, { action: 'master-upload', id }));
          setFillPreview(null);
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      async function seeChanges() {
        setBusy(true);
        setError('');
        try {
          if (customer?.tableName && !customer.url && selected?.capabilities?.edit) {
            setData(await dailyRequest(role, { action: 'master-upload', id }));
          }
          setFillPreview(await dailyRequest(role, null, undefined, 'customer-fill-preview', id));
        }
        catch (error) { setError(error.message); }
        finally { setBusy(false); }
      }
      const receipt = customer?.receipt;
      const syncLabel = customer?.queued?.issue || (customer?.queued ? '已排入自动同步' : null) ||
        { unconfigured: '飞书客户主表尚未配置', 'not-uploaded': '尚未上传',
        synced: receipt?.written === false ? '已核对，无需写入' : '已上传', updated: '有更新待上传',
        'needs-review': '上次同步情况待确认', retryable: '上次未发送，可重试' }[customer?.syncState];
      return h('section', { className: 'sales-daily', 'aria-label': masterName },
        h('div', { className: 'sales-sync-head' },
          h('h2', null, masterName),
          button(role === 'manager' ? '返回团队日报' : '返回我的日报', { disabled: busy, onClick: onBack })),
        !configured && caption('飞书客户主表尚未配置，可以先查看本地客户资料。'),
        customers.length ? h('div', { className: 'sales-actions sales-master-actions' },
          h('label', null, '客户 ', h('select', { value: id, disabled: busy, onChange: event => {
            setData(null);
            setFillPreview(null);
            setId(event.target.value);
          } }, ...customers.map(item => h('option', { key: item.id, value: item.id },
            item.name + ((item.owner?.name || (typeof item.owner === 'string' && item.owner)) ?
              ' · ' + (item.owner.name || item.owner) : ''))))),
          configured && selected?.capabilities?.edit && button(busy ? '正在上传…' : '手动上传飞书', { disabled: busy || !customer,
            className: 'sales-button sales-primary', onClick: () => void upload() }),
          configured && button(customer?.tableName ? '查看总表记录' : '预览自动填充', { disabled: busy || !customer, onClick: () => void seeChanges() }),
          httpsLink(customer?.url) && h('a', { href: (receipt?.target === customer.url && httpsLink(receipt.url)) || httpsLink(customer.url),
            target: '_blank', rel: 'noreferrer' }, '打开' + masterName)) : caption('暂无客户'),
        error && h('div', { className: 'sales-actions' }, caption(error, { role: 'alert' }),
          !customer && button('重新读取', { onClick: () => setRevision(value => value + 1) })),
        syncLabel && h('p', { role: 'status', className: 'sales-master-receipt' },
          syncLabel + (receipt?.at ? ' · 上次检查 ' + when(receipt.at) : '') +
            (receipt?.protectedCount ? ' · 保留 ' + receipt.protectedCount + ' 项原值' : '')),
        fillPreview?.id === id && h('section', { className: 'sales-section', 'aria-label': '飞书填充差异' },
          h('h3', null, customer?.tableName ? '总表记录' : '飞书填充差异'),
          httpsLink(fillPreview.url) ? h('a', { href: httpsLink(fillPreview.url), target: '_blank', rel: 'noreferrer' }, '打开客户所在行') :
          !fillPreview.linked ? caption('还没找到这位客户对应的飞书原行。') : h(Fragment, null,
            fillPreview.changes.length ? h('dl', { className: 'sales-facts sales-master-facts' },
              ...fillPreview.changes.map(item => fact(item.field, (item.before ?? '空白') + ' → ' + (item.value ?? '清空'))))
              : caption('这条原行暂无需要写入的变化。'),
            fillPreview.protected.length > 0 && caption('保留原值 · ' + fillPreview.protected.join('、'))),
          fillPreview.formalCandidates?.length > 0 && h('details', null,
            h('summary', null, '23 列业务主表候选'),
            caption('候选来自当前档案。核实业务主表里的客户原行后才可同步。'),
            h('ol', { className: 'sales-grade-evidence' },
              ...fillPreview.formalCandidates.map(item => h('li', { key: item.field },
                caption([item.field, item.origin, item.at && when(item.at)].filter(Boolean).join(' · ')),
                h('span', null, item.field === '最近沟通时间' ? when(item.value) : item.value ?? '人工清空'),
                item.evidence && h('p', null, item.evidence)))))),
        id && !customer && !error && caption('正在读取客户…', { role: 'status' }),
        customer && h(Fragment, null,
          h(DossierFields, { dossier: customer.dossier }),
          h('dl', { className: 'sales-facts sales-master-facts' },
            fact('当前进度', status(customer.stage)),
            fact('正式评级', h(Fragment, null, gradeLabel(customer.grade), customer.gradeSource && caption(customer.gradeSource + '评级'))),
            customer.gradeBasis && fact('评级依据', customer.gradeBasis),
            fact('最新跟进', customer.latest || '暂无跟进'),
            fact('下一步', customer.stage === '已结束' ? '无活动计划' : [customer.nextStep, customer.nextAt].filter(Boolean).join(' · ') || '待安排'),
            customer.portrait && fact('客户画像', customer.portrait),
            customer.suggestion && fact('评级建议', customer.suggestion)),
          h('details', { className: 'sales-personnel-sources' },
            h('summary', null, '跟进与分级历史（' + customer.history.length + '）'),
            customer.history.length ? h('ol', { className: 'sales-grade-evidence sales-master-history' },
              ...customer.history.map((item, index) => h('li', { key: item.type + item.at + index },
                caption(when(item.at) + ' · ' + item.type), h('span', null, item.detail)))) : caption('暂无历史记录')),
          h('div', { className: 'sales-actions' },
            button('打开客户卡', { disabled: busy, onClick: () => onCustomer(customer.id) }))));
    }

    // 成交：AI 从聊天里发现的「可能成交」等销售确认；下面列最近 30 天确认过的成交
    function DealsPanel({ role, today, onCustomer, onChanged }) {
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState('');
      const [edits, setEdits] = useState({});
      const [revision, setRevision] = useState(0);
      const currentRequest = useRef(null);
      const refresh = () => setRevision(value => value + 1);
      useEffect(() => {
        const controller = new AbortController();
        currentRequest.current = controller;
        setState(null);
        setEdits({});
        setBusy('');
        setError('');
        void dailyRequest(role, null, controller.signal, 'deals').then(result => {
          if (!controller.signal.aborted) setState({ role, ...result });
        }, failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
      }, [role, revision]);
      async function act(body) {
        const signal = currentRequest.current?.signal;
        if (busy || signal?.aborted) return;
        setBusy(body.dealId);
        setError('');
        try {
          const result = await dailyRequest(role, body, signal);
          if (signal?.aborted) return;
          refresh();
          await onChanged?.(result);
        } catch (failure) {
          if (!signal?.aborted) setError(failure.message);
        } finally {
          if (!signal?.aborted) setBusy('');
        }
      }
      const scoped = state?.role === role ? state : null;
      const pending = scoped?.pending || [];
      const recent = scoped?.recent || [];
      const edit = (id, key, value) => setEdits(current => ({ ...current, [id]: { ...current[id], [key]: value } }));
      const money = value => '¥' + Number(value || 0).toLocaleString('zh-CN');
      return h('section', { className: 'sales-deals', 'aria-label': '成交' },
        h('div', { className: 'sales-actions' }, quietButton('刷新成交', { disabled: Boolean(busy), onClick: refresh })),
        !scoped && !error && caption('正在读取成交…'),
        scoped && !pending.length && !recent.length && caption('近期暂无成交'),
        pending.length > 0 && h(Fragment, null,
          h('h2', null, '可能成交了', h('small', null, 'AI 从聊天里看到的，确认后算进日报')),
          ...pending.map(row => {
            const draft = { amount: row.amount ?? '', paid: '', product: row.product || '', date: row.date, ...edits[row.id] };
            return h('article', { key: row.id, className: 'sales-deal-card' },
              h('div', { className: 'sales-deal-head' },
                h('button', { type: 'button', className: 'sales-link-button', onClick: () => onCustomer?.(row.customerId) }, row.customerName),
                h('small', null, [role === 'manager' && row.ownerName, row.date].filter(Boolean).join(' · '))),
              row.quote && h('blockquote', null, '客户说：「' + row.quote + '」'),
              row.canConfirm && h('div', { className: 'sales-deal-form' },
                h('label', null, '产品', h('input', { value: draft.product, onChange: event => edit(row.id, 'product', event.target.value) })),
                h('label', null, '成交金额', h('input', { inputMode: 'decimal', value: draft.amount, placeholder: '元', onChange: event => edit(row.id, 'amount', event.target.value) })),
                h('label', null, '已收款', h('input', { inputMode: 'decimal', value: draft.paid, placeholder: '没收写 0', onChange: event => edit(row.id, 'paid', event.target.value) })),
                h('label', null, '成交日期', h('input', { type: 'date', max: today, value: draft.date, onChange: event => edit(row.id, 'date', event.target.value) }))),
              row.canConfirm && h('div', { className: 'sales-actions' },
                button(busy === row.id ? '保存中…' : '确认成交', { className: 'sales-button sales-primary', disabled: Boolean(busy),
                  onClick: () => void act({ action: 'deal-confirm', dealId: row.id, ...draft }) }),
                quietButton('不是成交', { disabled: Boolean(busy), onClick: () => void act({ action: 'deal-dismiss', dealId: row.id }) })));
          })),
        recent.length > 0 && h('details', { className: 'sales-deal-recent', open: !pending.length },
          h('summary', null, '最近 30 天成交 ' + recent.length + ' 单 · ' + money(recent.reduce((sum, row) => sum + Math.round((row.amount || 0) * 100), 0) / 100)),
          h('ul', null, ...recent.map(row => h('li', { key: row.id },
            h('span', null, h('b', null, row.customerName), h('small', null, [row.date, role === 'manager' && row.ownerName, row.product,
              row.source === 'ai' ? 'AI 发现' : '手动登记'].filter(Boolean).join(' · '))),
            h('span', { className: 'sales-actions' }, h('strong', null, money(row.amount)),
              row.paid > 0 && h('small', null, '已收 ' + money(row.paid)),
              row.canRevoke && quietButton('撤销', { disabled: Boolean(busy), onClick: async () => {
                const reason = await askText('为什么撤销这笔成交？（比如退款、登记错了）');
                if (reason?.trim()) void act({ action: 'deal-revoke', dealId: row.id, reason });
              } })))))),
        error && caption(error, { role: 'alert' }));
    }

    function DealRegister({ lead, role, today, canAdd, onSaved }) {
      const [form, setForm] = useState(null);
      const [busy, setBusy] = useState(false);
      const inFlight = useRef(false);
      const [note, setNote] = useState(null);
      const [history, setHistory] = useState(null);
      const [historyError, setHistoryError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        const controller = new AbortController();
        setHistoryError('');
        void dailyRequest(role, null, controller.signal, 'deals', lead.id).then(result => {
          if (!controller.signal.aborted) setHistory({ role, id: lead.id, deals: result.deals || [] });
        }, failure => {
          if (!controller.signal.aborted) setHistoryError(failure.message);
        });
        return () => controller.abort();
      }, [lead.id, role, revision]);

      async function save(body) {
        if (inFlight.current) return;
        inFlight.current = true;
        setBusy(true);
        setNote(null);
        try {
          const result = await dailyRequest(role, body);
          const revoked = body.action === 'deal-revoke';
          const date = result.deal?.date || body.date;
          const text = revoked ? '已撤销 ' + date + ' 的成交，该日日报会更新'
            : '已登记 ' + date + ' 成交，会算进该日日报';
          if (revoked) setHistory(current => current && { ...current, deals: current.deals.filter(row => row.id !== body.dealId) });
          else setForm(null);
          setRevision(value => value + 1);
          setNote({ text });
          try { await onSaved?.(result); }
          catch (failure) { setNote({ text: text + '。客户列表刷新失败：' + failure.message, error: true }); }
        } catch (failure) { setNote({ text: failure.message, error: true }); }
        finally { inFlight.current = false; setBusy(false); }
      }
      const confirmed = history?.role === role && history.id === lead.id ? history.deals : [];
      const edit = key => event => setForm(current => ({ ...current, [key]: event.target.value }));
      function open() {
        const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
        setNote(null);
        setForm({ product: '', amount: '', paid: '', date: today, requestId });
      }
      return h('section', { className: 'sales-deal-register', 'aria-label': '成交' },
        confirmed.length > 0 && h('div', { className: 'sales-deal-recent' },
          h('h3', null, '已确认成交'),
          h('ul', null, ...confirmed.map(row => h('li', { key: row.id },
            h('span', null, row.date + ' · ¥' + row.amount + (row.product ? ' · ' + row.product : ''),
              row.paid > 0 && h('small', null, '已收 ¥' + row.paid)),
            row.canRevoke && quietButton('撤销', { disabled: busy, onClick: async () => {
              const reason = await askText('为什么撤销这笔成交？（比如退款、登记错了）');
              if (reason?.trim()) void save({ action: 'deal-revoke', dealId: row.id, reason });
            } }))))),
        canAdd && (form ? h('div', { className: 'sales-deal-form' },
          h('label', null, '产品', h('input', { value: form.product, disabled: busy, onChange: edit('product'), placeholder: '比如：线下赋能营' })),
          h('label', null, '成交金额', h('input', { inputMode: 'decimal', value: form.amount, disabled: busy, onChange: edit('amount'), placeholder: '元' })),
          h('label', null, '已收款', h('input', { inputMode: 'decimal', value: form.paid, disabled: busy, onChange: edit('paid'), placeholder: '没收写 0' })),
          h('label', null, '成交日期', h('input', { type: 'date', max: today, value: form.date, disabled: busy, onChange: edit('date') })),
          h('div', { className: 'sales-actions' }, button(busy ? '保存中…' : '保存成交', { className: 'sales-button sales-primary', disabled: busy,
            onClick: () => void save({ action: 'deal-add', id: lead.id, ...form }) }),
            quietButton('取消', { disabled: busy, onClick: () => setForm(null) })))
          : button('登记成交', { disabled: busy, onClick: open })),
        historyError && caption('成交历史刷新失败：' + historyError, { role: 'alert' }),
        note && caption(note.text, { role: note.error ? 'alert' : 'status' }));
    }

    function DailyBackfillCard({ onDone }) {
      const [preview, setPreview] = useState(null);
      const [from, setFrom] = useState('');
      const [to, setTo] = useState('');
      const [loading, setLoading] = useState(false);
      const [running, setRunning] = useState(false);
      const [progress, setProgress] = useState('');
      const [result, setResult] = useState(null);
      const [error, setError] = useState('');
      const cancelRef = useRef(false);

      async function loadPreview(nextFrom = from, nextTo = to) {
        setLoading(true);
        setError('');
        try {
          const query = new URLSearchParams({ view: 'backfill-preview' });
          if (!teamMode) query.set('actor', 'manager');
          if (nextFrom) query.set('from', nextFrom);
          if (nextTo) query.set('to', nextTo);
          const response = await fetch((teamMode ? teamApi + 'daily' : '/api/sales/daily') + '?' + query);
          checkSession(response);
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || '无法计算历史日报范围');
          setPreview(data);
          if (!nextFrom) setFrom(data.from || '');
          if (!nextTo) setTo(data.to || '');
        } catch (err) {
          setError(err.message);
        } finally {
          setLoading(false);
        }
      }

      useEffect(() => { void loadPreview('', ''); }, []);

      async function startBackfill() {
        if (running) return;
        cancelRef.current = false;
        setRunning(true);
        setError('');
        setResult(null);
        let cursor = from || preview?.from || '';
        let uploaded = 0;
        let skippedSynced = 0;
        let skippedLocked = 0;
        let failed = 0;
        const errors = [];
        try {
          while (!cancelRef.current) {
            setProgress('正在按天补传到飞书（从 ' + (cursor || '最早客资日期') + ' 起，已补 ' + uploaded + ' 条）…');
            const batch = await dailyRequest('manager', {
              action: 'daily-backfill',
              from: from || 'auto',
              to: to || 'auto',
              cursorDate: cursor || undefined,
              notify: false,
              maxUploads: 15,
            });
            uploaded += batch.uploaded || 0;
            skippedSynced += batch.skippedSynced || 0;
            skippedLocked += batch.skippedLocked || 0;
            failed += batch.failed || 0;
            if (Array.isArray(batch.errors)) errors.push(...batch.errors);
            if (batch.done || !batch.nextDate || (batch.nextDate === cursor && !batch.uploaded)) break;
            cursor = batch.nextDate;
          }
          setResult({ uploaded, skippedSynced, skippedLocked, failed, cancelled: cancelRef.current, errors: errors.slice(0, 8) });
          setProgress('');
          await loadPreview(from, to);
          onDone?.();
        } catch (err) {
          setError(err.message);
          setProgress('');
        } finally {
          setRunning(false);
        }
      }

      return h('section', { className: 'sales-soft-card', 'aria-label': '补传历史日报到飞书' },
        h('div', { className: 'sales-section-title' },
          h('h3', null, '不依赖销售 · 按天补传历史日报到飞书'),
          preview?.earliestDate && h('span', { className: 'sales-label' }, '最早客资记录：' + preview.earliestDate)),
        caption('补传已过统计截点的日报，按人、按日期更新飞书原记录。补传会跳过已锁定的日报，群里不发播报。'),
        h('div', { className: 'sales-actions' },
          h('label', null, '起始日期 ', h('input', {
            type: 'date', value: from, max: to || preview?.to || undefined, disabled: running || loading,
            onChange: event => { setFrom(event.target.value); void loadPreview(event.target.value, to); },
          })),
          h('label', null, '截止日期 ', h('input', {
            type: 'date', value: to, min: from || undefined, max: preview?.to || undefined, disabled: running || loading,
            onChange: event => { setTo(event.target.value); void loadPreview(from, event.target.value); },
          })),
          quietButton(loading ? '计算中…' : '重新计算范围', { disabled: running || loading, onClick: () => void loadPreview(from, to) })),
        preview && !preview.configured && caption('尚未配置飞书「人员日报」表，请先在「设置 → 飞书表格」完成配置。', { role: 'alert' }),
        preview && preview.configured && caption(
          '覆盖 ' + preview.totalDays + ' 个有业务日期（' + preview.from + ' 至 ' + preview.to + '），共 ' + preview.totalRows +
          ' 条：待补传 ' + preview.toUpload + ' 条 · 已同步 ' + preview.alreadySynced + ' 条' +
          (preview.skippedLocked ? ' · 已锁定跳过 ' + preview.skippedLocked + ' 条' : '')),
        progress && caption(progress, { role: 'status' }),
        result && caption(
          (result.cancelled ? '已停止补传：' : '补传完成：') + '成功补传 ' + result.uploaded + ' 条，已同步跳过 ' + result.skippedSynced +
          ' 条' + (result.skippedLocked ? '，已锁定跳过 ' + result.skippedLocked + ' 条' : '') +
          (result.failed ? '，失败 ' + result.failed + ' 条' : '') + '。',
          { role: result.failed ? 'alert' : 'status' }),
        result?.errors?.length > 0 && caption('部分失败：' + result.errors.map(item => item.date + ' ' + item.personName + '（' + item.error + '）').join('；'), { role: 'alert' }),
        error && caption(error, { role: 'alert' }),
        h('div', { className: 'sales-actions' },
          button(running ? '正在按天补传…' : '一键按天补传到飞书' + (preview?.toUpload ? '（' + preview.toUpload + ' 条）' : ''), {
            className: 'sales-button sales-primary',
            disabled: running || loading || !preview?.configured || !preview?.toUpload,
            onClick: () => void startBackfill(),
          }),
          running && quietButton('停止', { onClick: () => { cancelRef.current = true; } })));
    }

    function DailyDashboard({ role, masterCustomers, masterConfigured, masterName, masterOpen, selectedId, onCustomer, canUploadDaily, onBack, timezone }) {
      const [report, setReport] = useState(null);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      const [date, setDate] = useState(() => businessTimeInput(timezone).slice(0, 10));
      const [uploading, setUploading] = useState(false);
      const [uploadFeedback, setUploadFeedback] = useState(null);
      const today = businessTimeInput(timezone).slice(0, 10);
      const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
      const showMaster = masterOpen && masterCustomers;
      useEffect(() => {
        if (showMaster) return;
        const request = new AbortController();
        setReport(null);
        setError('');
        dailyRequest(role, null, request.signal, 'personnel-preview', null, date).then(setReport).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        return () => request.abort();
      }, [role, revision, date, showMaster]);
      function chooseDate(day) {
        setUploadFeedback(null);
        setDate(day);
      }
      async function uploadDaily(action = 'daily-upload') {
        setUploading(true);
        setUploadFeedback(null);
        try {
          const { receipt } = await dailyRequest(role, { action, date });
          const text = receipt.mode === 'withdrawn' ? '飞书已读回撤回状态' :
            receipt.mode === 'manual' ? '已锁定' : receipt.created ? '已上传到飞书' : '飞书日报原行已更新';
          setUploadFeedback({ text });
          setRevision(value => value + 1);
        } catch (error) {
          setUploadFeedback({ text: error.message, error: true });
          setRevision(value => value + 1);
        } finally {
          setUploading(false);
        }
      }
      if (showMaster) {
        return h(CustomerMaster, { role, customers: masterCustomers, initialId: selectedId, onCustomer, configured: masterConfigured, masterName,
          onBack: onBack || (() => { window.location.hash = '#sales-daily'; }) });
      }
      if (!report) return h('section', { className: 'sales-daily' }, caption(error || '正在读取人员日报…', { role: error ? 'alert' : 'status' }),
        error && button('返回今天', { onClick: () => {
          setDate(businessTimeInput(timezone).slice(0, 10));
          setRevision(value => value + 1);
        } }));
      const activityById = new Map(report.activity.map(row => [row.id, row]));
      const cells = row => report.metrics.map(({ id }) => h('td', { key: id },
        ['saleAmount', 'paymentAmount'].includes(id) ? '¥' + row[id].toLocaleString('zh-CN') : row[id]));
      return h('section', { className: 'sales-daily', 'aria-label': role === 'manager' ? '团队日报' : '我的日报' },
        role === 'manager' && h(DailyBackfillCard, { onDone: () => setRevision(value => value + 1) }),
        h(DealsPanel, { role, today, onCustomer, onChanged: () => setRevision(value => value + 1) }),
        canUploadDaily && h('div', { className: 'sales-daily-upload' }, button(uploading ? '正在上传…' : '上传日报到飞书', {
          className: 'sales-button sales-primary', disabled: uploading, onClick: () => void uploadDaily(),
        }), h('div', { className: 'sales-actions' },
          quietButton('锁定日报', { disabled: uploading,
            onClick: async () => { if (await askConfirm('锁定后，系统不会再自动改这份日报。')) void uploadDaily('daily-finalize'); } }),
          report.receipt && report.receipt.mode !== 'withdrawn' && quietButton('撤回日报', { disabled: uploading,
            onClick: async () => { if (await askConfirm('将飞书原记录标记为已撤回。')) void uploadDaily('daily-withdraw'); } }))),
        h('div', { className: 'sales-toolbar sales-report-toolbar' },
          h('div', { className: 'sales-chips' },
            ...[[report.today, '今天 ' + report.today.slice(5).replace('-', '/')], [yesterday, '昨天']]
              .map(([day, label]) => button(label, { key: day, className: 'sales-chip', 'aria-pressed': day === date,
                disabled: uploading, onClick: () => chooseDate(day) })),
            h('label', { className: 'sales-chip sales-date-chip', 'data-selected': ![report.today, yesterday].includes(date) },
              [report.today, yesterday].includes(date) ? '选择日期' : date,
              h('input', { type: 'date', 'aria-label': '选择日期', value: date, max: report.today, disabled: uploading,
                onClick: event => { try { event.currentTarget.showPicker?.(); } catch { /* native date control remains available */ } },
                onChange: event => { if (event.target.value) chooseDate(event.target.value); } }))),
          h('div', { className: 'sales-actions' }, h('span', { className: 'sales-label' }, report.window.label + '（' + report.window.timezone + '）'),
            quietButton('刷新', { disabled: uploading, onClick: () => setRevision(value => value + 1) }))),
        uploadFeedback && caption(uploadFeedback.text, { role: uploadFeedback.error ? 'alert' : 'status' }),
        h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '人员日报' },
          h('thead', null, h('tr', null, ...['销售', ...report.metrics.map(m => m.label), '日报状态'].map(label =>
            h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, ...report.rows.map(row => {
            const { receipt, dailyStatus } = activityById.get(row.id) || {};
            const href = httpsLink(receipt?.url);
            return h('tr', { key: row.id }, h('th', { scope: 'row' }, row.name), ...cells(row),
              h('td', null, dailyStatus, href && h('a', { href, target: '_blank', rel: 'noreferrer' }, ' · 上次结果')));
          })),
          h('tfoot', null, h('tr', null, h('th', { scope: 'row' }, '合计'), ...cells(report.totals), h('td'))))),
        caption('有效沟通按时段内上传并确认、含客户发言的截图去重计客户。电话按上传录音计，成交和收款按登记时间计。'));
    }

    function teamAlerts({ ledger, report, onSettings, onReports }) {
      const actions = [];
      for (const row of ledger?.noContactPermission || []) {
        const name = row.name || row.memberId;
        actions.push({ key: 'permission:' + row.memberId, tone: 'red',
          text: name + ' 的企微账号没有「客户联系」权限，新客户进不来', label: '查看处理办法', run: () => onSettings('wecom') });
      }
      const unsubmitted = new Map();
      for (const row of report.overdueDaily || []) unsubmitted.set(row.id, row.name + ' 的昨日日报 · ' + row.dailyStatus);
      for (const row of report.activity || []) {
        if (row.hasBusiness && !row.receipt && !unsubmitted.has(row.id)) unsubmitted.set(row.id, row.name + ' 的今日日报尚未上传');
      }
      for (const [id, text] of unsubmitted) actions.push({ key: 'report:' + id, tone: 'orange',
        text, label: '查看日报', run: () => onReports('daily') });
      return actions;
    }

    function TeamDashboard({ data, admin, masterName, onCustomer, onSettings, onReports, onMaster }) {
      const [report, setReport] = useState(null);
      const [ledger, setLedger] = useState(null);
      const [directory, setDirectory] = useState([]);
      const [error, setError] = useState('');
      const [ledgerError, setLedgerError] = useState('');
      const [revision, setRevision] = useState(0);
      const [showBackfill, setShowBackfill] = useState(false);
      useEffect(() => {
        const request = new AbortController();
        const read = (promise, set, failure) => promise.then(result => {
          if (!request.signal.aborted) set(result);
        }, error => { if (!request.signal.aborted) failure?.(error.message); });
        setError('');
        setLedgerError('');
        void read(dailyRequest('manager', null, request.signal, 'personnel-preview'), setReport, setError);
        void read(salesApi('notification-status', null, request.signal), setLedger, setLedgerError);
        if (admin) void read(salesApi('people', null, request.signal), result => setDirectory(result.people || []));
        return () => request.abort();
      }, [admin, revision, data.person?.id]);
      if (!report) return h('section', { className: 'sales-daily' },
        caption(error || '正在读取团队数据…', { role: error ? 'alert' : 'status' }),
        error && button('重新读取', { onClick: () => setRevision(value => value + 1) }));
      const excluded = directory.filter(outsideSalesRoster);
      const gone = new Set(excluded.flatMap(person => [person.id, person.wecomUserId].filter(Boolean)));
      const directoryById = new Map(directory.map(person => [person.id, person]));
      const roster = new Map(report.rows.filter(person =>
        person.id !== 'manager' && !outsideSalesRoster(person) && !gone.has(person.id))
        .map(person => [person.id, { ...person, ...directoryById.get(person.id) }]));
      const activity = (report.activity || []).filter(row => roster.has(row.id));
      const alerts = teamAlerts({ leads: (data.leads || []).filter(lead => roster.has(lead.owner?.id)),
        ledger: { ...ledger, noContactPermission: ledger?.noContactPermission?.filter(row => !gone.has(row.memberId)) },
        report: { ...report, activity, overdueDaily: report.overdueDaily?.filter(row => roster.has(row.id)) },
        onCustomer, onSettings, onReports });
      const activityById = new Map(activity.map(row => [row.id, row]));
      const summaryRows = new Map(report.rows.map(row => [row.id, row]));
      return h('section', { className: 'sales-daily sales-team-overview', 'aria-label': '团队' },
        h('div', { className: 'sales-stats', 'data-columns': 3 },
          stat('今天新客', report.totals.wechatAdded, roster.size + ' 人'),
          stat('有效沟通', report.totals.communicationConfirmed, '打电话 ' + report.totals.phoneCalls + ' 通'),
          stat('日报', activity.filter(row => row.receipt && row.receipt.mode !== 'withdrawn').length + ' / ' + roster.size, '已上传 / 团队人数')),
        h('div', { className: 'sales-section-title' }, h('h3', null, '需要你处理')),
        (error || ledgerError) && caption(error || ledgerError, { role: 'alert' }),
        alerts.length ? h('ul', { className: 'sales-items' }, ...alerts.map(row =>
          h('li', { className: 'sales-team-alert', key: row.key },
            h('span', null, h('i', { className: 'sales-dot-state', 'data-tone': row.tone, 'aria-hidden': true }), row.text),
            quietButton(row.label, { onClick: row.run })))) : caption(ledger ? '没有要处理的事。' : '正在读取…'),
        h('div', { className: 'sales-section-title' }, h('h3', null, '今天每个人')),
        h('div', { className: 'sales-daily-table sales-team-table' }, h('table', { 'aria-label': '今天每个人' },
          h('thead', null, h('tr', null, ...['人员', '新客', '有效沟通', '日报']
            .map(label => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, ...[...roster.values()].map(person => {
            const row = activityById.get(person.id);
            const synced = row?.dailyStatus === '已上传' && row?.syncState !== 'updated';
            const wecom = person.status === 'pending-login' ? '企微 · 未登录' : person.wecomBound ? '企微已绑定' : '';
            return h('tr', { key: person.id },
              h('th', { scope: 'row' }, h('span', { className: 'sales-team-person' },
                h('span', { className: 'sales-tile', 'aria-hidden': true }, [...person.name][0]),
                h('span', null, h('strong', null, person.name), wecom && h('small', null, wecom)))),
              h('td', null, summaryRows.get(person.id)?.wechatAdded ?? '—'),
              h('td', null, summaryRows.get(person.id)?.communicationConfirmed ?? '—'),
              h('td', { className: synced ? 'sales-positive' : undefined },
                row?.dailyStatus || '—',
                row?.aiRecognized > 0 && caption('AI 识别 ' + row.aiRecognized + ' 项，可修改')));
          })))),
        (() => {
          // 客户移交记录：企微后台移交的、工作台转交的，都在这里
          const md = at => { const d = new Date(at); return Number.isFinite(d.getTime()) ? (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') : ''; };
          const moves = (data.leads || []).flatMap(lead => (lead.transfers || []).map(row => ({ ...row, lead })))
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
          const tally = new Map();
          for (const row of moves) {
            for (const [who, key] of [[row.from, 'out'], [row.to, 'in']]) {
              const name = who?.name || '?';
              const entry = tally.get(name) || { name, in: 0, out: 0 };
              entry[key]++;
              tally.set(name, entry);
            }
          }
          return h(Fragment, null,
            h('div', { className: 'sales-section-title' }, h('h3', null, '客户移交'),
              h('span', { className: 'sales-label' }, moves.length ? '共 ' + moves.length + ' 次' : '')),
            moves.length ? h(Fragment, null,
              h('p', { className: 'sales-transfer-tally' }, ...[...tally.values()].map(entry =>
                h('span', { key: entry.name }, h('b', null, entry.name), ' 转进 ' + entry.in + ' · 转出 ' + entry.out))),
              h('div', { className: 'sales-daily-table sales-team-table sales-transfer-table' }, h('table', { 'aria-label': '客户移交' },
                h('thead', null, h('tr', null, ...['时间', '客户', '从', '给', '怎么转的'].map(label => h('th', { key: label, scope: 'col' }, label)))),
                h('tbody', null, ...moves.slice(0, 50).map(row => h('tr', { key: row.lead.id + row.at },
                  h('td', null, md(row.at)),
                  h('th', { scope: 'row' }, h('button', { type: 'button', className: 'sales-link-button', onClick: () => onCustomer?.(row.lead.id) }, row.lead.name)),
                  h('td', null, row.from?.name || '?'), h('td', null, row.to?.name || '?'),
                  h('td', null, row.via + (row.by ? ' · ' + row.by : '')))))))) :
              caption('还没有客户移交记录。'),
            caption('管理员可在人员管理中批量转交已离职或已移出人员的客户。企微后台办理的客户继承也会同步到这里。'));
        })(),
        showBackfill && h(DailyBackfillCard, { onDone: () => setRevision(value => value + 1) }),
        h('div', { className: 'sales-actions' },
          quietButton(showBackfill ? '收起历史日报补传' : '补传历史日报到飞书', { onClick: () => setShowBackfill(v => !v) }),
          quietButton('团队日报明细', { onClick: () => onReports('daily') }),
          onMaster && quietButton(masterName, { onClick: onMaster }),
          quietButton('刷新团队', { onClick: () => setRevision(value => value + 1) })));
    }

    // —— 电脑端调用 V2 业务接口（/sales/m-api）——
    // 先用电脑端登录换一张短期销售令牌（POST team-api/pc-mobile-session），再带 Bearer 调与手机端相同的接口，
    // 权限、AI 次数、撤权都由服务端按同一套规则判定。令牌只放在内存里，不写本地存储。
    const v2Base = '/sales/m-api';
    const v2Messages = {
      MOBILE_SESSION_INVALID: '登录已失效，请刷新页面后重试。',
      MOBILE_SESSION_EXPIRED: '登录已到期，请刷新页面后重试。',
      MOBILE_SESSION_VIEW_CHANGED: '查看视角已切换，请刷新页面。',
      IDEMPOTENCY_KEY_REUSED: '这份交接单刚提交过不同的内容，请刷新后重新填写。',
      MOBILE_PERSON_INACTIVE: '员工账号已停用，请联系管理员。',
      MOBILE_SALES_REVOKED: '你目前没有销售岗位权限，请联系管理员。',
      MOBILE_CREDENTIAL_REVOKED: '登录凭证已撤销，请重新登录。',
      MOBILE_BINDING_REVOKED: '企业微信绑定已失效，请重新绑定企业微信。',
      MOBILE_ACCESS_REVOKED: '工作台权限已变更，请刷新页面。',
      MOBILE_LOGOUT: '当前账号已退出登录。',
      MOBILE_SCOPE_FORBIDDEN: '当前账号不能使用这个功能。',
      WECOM_BINDING_REQUIRED: '这项功能需要先绑定企业微信工作账号，请联系管理员绑定后再用。',
      WECOM_BINDING_AMBIGUOUS: '你绑定了多个企业微信账号，请联系管理员确认主账号。',
      INVALID_ARGUMENT: '提交内容有误，请检查后重试。',
      CUSTOMER_NOT_FOUND: '只能对自己名下的客户使用，客户可能已转交。',
      CUSTOMER_ACCESS_REVOKED: '这位客户已不在你名下。',
      BODY_TOO_LARGE: '提交内容过大，请缩小后重试。',
      PAYLOAD_TOO_LARGE: '提交内容过大，请缩小后重试。',
      AI_QUOTA_EXCEEDED: '今天的 AI 使用次数已用完，明天再试。',
      AI_OUTPUT_INVALID: '生成结果未通过校验，请重新生成。',
      AI_UPSTREAM_ERROR: '模型服务暂不可用，请稍后重试。',
      AI_DISABLED: 'AI 功能尚未启用，请联系管理员。',
      AI_TIMEOUT: '生成超时，请稍后重试。',
      MODEL_LIMIT: '模型额度已用完，请稍后再试。',
      MODEL_PAUSED: '模型服务已暂停，请稍后重试。',
      SANDBOX_BLOCKED: '当前环境禁止模型调用。',
      EMPTY_EXTRACTION: '没有识别到聊天消息，请换清晰的截图。',
      SCREENSHOT_MISMATCH: '截图与客户名称不一致，请核对。',
      RATE_LIMITED: '操作太频繁，请稍后重试。',
      VLM_UNCONFIGURED: '截图识别尚未配置，请联系管理员。',
      VLM_CONFIG_INVALID: '截图识别配置有误，请联系管理员。',
      VLM_UPSTREAM_ERROR: '截图识别服务暂不可用，请稍后重试。',
      VLM_TIMEOUT: '截图识别超时，请稍后重试。',
      BATCH_NOT_CONFIRMED: '请先确认截图与客户匹配。',
      CLIENT_DISCONNECTED: '连接已中断，请重试。',
      STREAM_INCOMPLETE: '回答中断了，请重新生成。',
    };
    const v2Error = (code, status, fallback) => Object.assign(
      new Error(Object.hasOwn(v2Messages, code) ? v2Messages[code] : fallback || '请求失败，请稍后重试。'), { code, status });
    const v2Revoked = new Set(['MOBILE_PERSON_INACTIVE', 'MOBILE_SALES_REVOKED', 'MOBILE_CREDENTIAL_REVOKED',
      'MOBILE_BINDING_REVOKED', 'MOBILE_ACCESS_REVOKED', 'MOBILE_LOGOUT']);
    // session：令牌已失效，换一张再试；customer：这位客户已不可见。
    const v2Revocation = code => typeof code !== 'string' ? null
      : /^MOBILE_SESSION_/.test(code) || v2Revoked.has(code) ? 'session'
        : ['CUSTOMER_ACCESS_REVOKED', 'CUSTOMER_NOT_FOUND'].includes(code) ? 'customer' : null;

    let v2Token = null;
    let v2TokenRead = null;
    function v2Session(force = false) {
      if (!force && v2Token && v2Token.expiresAt - Date.now() > 120000) return Promise.resolve(v2Token.token);
      if (force) v2Token = null;
      v2TokenRead ??= (async () => {
        const response = await fetch(teamApi + 'pc-mobile-session', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        });
        // 只有电脑端登录失效（401）才回到登录页；没绑企微等 409 只在当前功能区提示，不整页跳走
        if (response.status === 401) checkSession(response);
        let data = {};
        try { data = await response.json(); } catch { data = {}; }
        if (!response.ok || typeof data.token !== 'string') throw v2Error(data.code, response.status, data.error);
        const expiresAt = typeof data.expiresAt === 'number' ? data.expiresAt : Date.parse(data.expiresAt);
        v2Token = { token: data.token, expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 30 * 60000 };
        return data.token;
      })().finally(() => { v2TokenRead = null; });
      return v2TokenRead;
    }

    // 发请求；令牌过期或被撤时换一张新令牌重试一次（电脑端登录仍有效时才能换到）。
    async function v2Fetch(path, init, signal, timeoutMs) {
      const controller = new AbortController();
      const leave = () => controller.abort('leave');
      if (signal?.aborted) leave();
      else signal?.addEventListener('abort', leave, { once: true });
      const timer = timeoutMs && setTimeout(() => controller.abort('timeout'), timeoutMs);
      try {
        for (let attempt = 0; ; attempt += 1) {
          const token = await v2Session(attempt > 0);
          const headers = new Headers(init.headers);
          headers.set('authorization', 'Bearer ' + token);
          const response = await fetch(v2Base + path, { ...init, headers, signal: controller.signal, redirect: 'error' });
          if (response.ok) return { response, controller, release: () => { clearTimeout(timer); signal?.removeEventListener('abort', leave); } };
          let data = null;
          try { data = JSON.parse(await response.text()); } catch { data = null; }
          if (attempt === 0 && v2Revocation(data?.code) === 'session' && [401, 403].includes(response.status)) {
            if (v2Token?.token === token) v2Token = null;
            continue;
          }
          throw v2Error(data?.code, response.status, data?.error);
        }
      } catch (error) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', leave);
        if (error.code || error.status) throw error;
        if (controller.signal.reason === 'leave') throw Object.assign(new Error('已停止。'), { code: 'PAGE_LEFT' });
        if (controller.signal.reason === 'timeout') throw Object.assign(new Error('请求超时，请稍后重试。'), { code: 'REQUEST_TIMEOUT' });
        throw Object.assign(new Error('网络连接失败，请检查网络后重试。'), { code: 'NETWORK_ERROR' });
      }
    }

    async function v2Request(path, { method = 'GET', json, body, signal, timeoutMs = 20000 } = {}) {
      const headers = { accept: 'application/json', ...(json !== undefined && { 'content-type': 'application/json' }) };
      const { response, release } = await v2Fetch(path, { method, headers, body: json !== undefined ? JSON.stringify(json) : body },
        signal, timeoutMs);
      try {
        if (response.status === 204) return null;
        try { return await response.json(); }
        catch { throw v2Error('INVALID_RESPONSE', response.status, '服务返回的内容无法读取。'); }
      } finally { release(); }
    }

    async function v2FetchBlob(url, { signal, timeoutMs = 30000 } = {}) {
      const rel = typeof url === 'string' && url.startsWith(v2Base) ? url.slice(v2Base.length) : url;
      const { response, release } = await v2Fetch(rel, { method: 'GET', headers: {} }, signal, timeoutMs);
      try { return await response.blob(); }
      finally { release(); }
    }

    // SSE：首字节前最多等 75 秒（服务端要先读客户、检索知识库），之后 40 秒没有任何数据（含心跳）判为断流。
    async function v2Stream(path, { json, signal, onChunk }) {
      const { response, controller, release } = await v2Fetch(path, {
        method: 'POST', headers: { accept: 'text/event-stream', 'content-type': 'application/json' }, body: JSON.stringify(json),
      }, signal, 75000);
      let idle;
      const arm = () => { clearTimeout(idle); idle = setTimeout(() => controller.abort('timeout'), 40000); };
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          arm();
          onChunk(decoder.decode(value, { stream: true }));
        }
        const rest = decoder.decode();
        if (rest) onChunk(rest);
      } catch {
        await reader.cancel().catch(() => {});
        if (controller.signal.reason === 'leave') throw Object.assign(new Error('已停止生成。'), { code: 'PAGE_LEFT' });
        if (controller.signal.reason === 'timeout') throw Object.assign(new Error('长时间没有收到回答，请重试。'), { code: 'REQUEST_TIMEOUT' });
        throw Object.assign(new Error('网络连接中断，请重试。'), { code: 'NETWORK_ERROR' });
      } finally {
        clearTimeout(idle);
        reader.releaseLock();
        release();
      }
    }

    // 逐块解析 SSE：注释行（心跳）忽略，同一事件的多行 data 以换行拼接，跨块的 \r\n 正确拼接。
    function v2SseParser(onEvent) {
      let buffer = '', event = '', data = [], pendingCr = false;
      const line = text => {
        if (text === '') {
          if (data.length) onEvent({ event: event || 'message', data: data.join('\n') });
          event = ''; data = [];
          return;
        }
        if (text.startsWith(':')) return;
        const colon = text.indexOf(':');
        const field = colon < 0 ? text : text.slice(0, colon);
        let value = colon < 0 ? '' : text.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') event = value;
        else if (field === 'data') data.push(value);
      };
      return chunk => {
        let text = chunk;
        if (pendingCr && text.startsWith('\n')) text = text.slice(1);
        pendingCr = false;
        buffer += text;
        let match;
        while ((match = /\r\n|\r|\n/.exec(buffer))) {
          if (match[0] === '\r' && match.index === buffer.length - 1) pendingCr = true;
          line(buffer.slice(0, match.index));
          buffer = buffer.slice(match.index + match[0].length);
        }
      };
    }

    const coachSectionNames = { diagnosis: '诊断', approach: '跟进做法' };
    const coachFail = (state, code, message) => ({ ...state, status: 'error',
      error: { code, message: Object.hasOwn(v2Messages, code) ? v2Messages[code] : message || '生成失败，请重试。' } });
    function coachReduce(state, { event, data }) {
      if (state.status !== 'streaming') return state;
      let payload;
      try { payload = JSON.parse(data); } catch { return coachFail(state, 'AI_OUTPUT_INVALID'); }
      if (event === 'meta') return { ...state, meta: { knowledge: Array.isArray(payload.knowledge) ? payload.knowledge : [],
        knowledgeStatus: payload.knowledgeStatus, evidenceCoverage: payload.evidenceCoverage } };
      if (event === 'section') return Object.hasOwn(coachSectionNames, payload.name) ? { ...state, section: payload.name } : coachFail(state, 'AI_OUTPUT_INVALID');
      if (event === 'delta') return state.section && typeof payload.text === 'string'
        ? { ...state, text: { ...state.text, [state.section]: state.text[state.section] + payload.text } } : coachFail(state, 'AI_OUTPUT_INVALID');
      if (event === 'drafts') return Array.isArray(payload.items) ? { ...state, drafts: payload.items.filter(item => typeof item?.text === 'string')
        .map(item => ({ id: String(item.id), text: item.text, refs: Array.isArray(item.refs) ? item.refs : [] })) } : coachFail(state, 'AI_OUTPUT_INVALID');
      if (event === 'done') return { ...state, status: 'done' };
      if (event === 'error') return coachFail(state, typeof payload.code === 'string' ? payload.code : 'AI_UPSTREAM_ERROR', payload.message);
      return state;
    }

    const v2Length = value => Array.from(value).length;
    // 电脑端经公司网关上传，整包按 10 MB 控制（网关单次请求上限 11 MB）。
    const pcShotLimits = { count: 9, total: 10 * 1024 * 1024 };
    const shotTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
    function pcShotError(files) {
      if (!files.length) return '请选择截图';
      if (files.length > pcShotLimits.count) return '一次最多选 ' + pcShotLimits.count + ' 张截图';
      if (files.some(file => file.type && !shotTypes.has(file.type))) return '只支持 JPG、PNG、WebP 截图';
      const total = files.reduce((sum, file) => sum + file.size + 256, 128);
      if (total > pcShotLimits.total) return '截图合计不能超过 10 MB，请分几次上传';
      return '';
    }
    const wecomCustomerId = id => typeof id === 'string' && /^WECOM-[a-f0-9]{24}$/.test(id);
    const mismatchText = { title_mismatch: '截图里的聊天对象和当前客户名字不一致', missing_title: '截图里没有识别到聊天对象的名字',
      ambiguous_name: '有同名客户，需要你确认是这一位' };

    async function copyDraft(text, node) {
      try {
        await navigator.clipboard.writeText(text);
        return '已复制';
      } catch {
        if (node?.isConnected) {
          const range = document.createRange();
          range.selectNodeContents(node);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        }
        return '已选中，请按 Ctrl+C 复制';
      }
    }

    function KnowledgeRefs({ knowledge, refs }) {
      const byRef = new Map((knowledge || []).map(item => [item.ref, item]));
      const rows = refs.map(ref => byRef.get(ref) && [ref, byRef.get(ref)]).filter(Boolean);
      if (!rows.length) return null;
      return h('ul', { className: 'sales-v2-refs', 'aria-label': '引用知识' }, ...rows.map(([ref, source]) => {
        const url = httpsLink(source.url) || (typeof source.url === 'string' && URL.parse(source.url)?.protocol === 'http:' ? source.url : null);
        const name = source.title || ref;
        return h('li', { key: ref }, url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, name) : name);
      }));
    }

    function DraftCard({ title, text, refs, knowledge }) {
      const body = useRef(null);
      const [note, setNote] = useState('');
      return h('article', { className: 'sales-soft-card sales-v2-draft' },
        h('div', { className: 'sales-v2-draft-head' }, h('strong', null, title),
          quietButton('复制', { onClick: async () => setNote(await copyDraft(text, body.current)) }),
          note && h('small', { role: 'status' }, note)),
        h('p', { ref: body, className: 'sales-v2-text' }, text),
        refs?.length > 0 && h(KnowledgeRefs, { knowledge, refs }));
    }

    // —— 客户详情里的「AI 军师」：粘贴聊天 / 上传截图 → 流式给出诊断、跟进做法和回复草稿，只供参考，不会自动发送 ——
    function CoachPanel({ lead }) {
      const [pasted, setPasted] = useState('');
      const [question, setQuestion] = useState('');
      const [batches, setBatches] = useState([]);
      const [uploading, setUploading] = useState(false);
      const [running, setRunning] = useState(false);
      const [answer, setAnswer] = useState(null);
      const [notice, setNotice] = useState(null);
      const [locked, setLocked] = useState('');
      const [gone, setGone] = useState(false);
      const scope = useRef(null);
      const stream = useRef(null);
      const picker = useRef(null);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        setPasted(''); setQuestion(''); setBatches([]); setAnswer(null); setNotice(null); setLocked(''); setGone(false);
        return () => controller.abort();
      }, [lead.id]);
      const screenshotsAllowed = wecomCustomerId(lead.id);
      const live = () => !scope.current?.signal.aborted;

      async function upload(files) {
        const problem = pcShotError(files);
        if (problem) return setNotice({ error: true, text: problem });
        const signal = scope.current.signal;
        const body = new FormData();
        for (const file of files) body.append('images', file, file.name || 'screenshot');
        setUploading(true);
        setNotice({ text: '正在识别截图…' });
        try {
          const path = '/customers/' + encodeURIComponent(lead.id) + '/screenshots';
          let result = await v2Request(path, { method: 'POST', body, signal, timeoutMs: 90000 });
          // 服务端一律先给识别草稿；军师这里不逐条修改，名字对得上就直接入档，对不上才问
          if (result?.status === 'pending_confirmation') {
            const ok = !result.mismatchWarning || await askConfirm((mismatchText[result.mismatchReason] || '截图与当前客户需要确认') +
              '\n截图聊天对象：' + (result.partnerTitle || '未识别') + '\n当前客户：' + (result.customerName || lead.name), '是这位，继续');
            if (!ok || !live()) return setNotice(live() ? { text: '已取消这批截图。' } : null);
            result = await v2Request(path + '/confirm', { method: 'POST', json: { pendingBatchId: result.pendingBatchId }, signal });
          }
          if (!live()) return;
          setBatches(list => [...list, { batchId: result.batchId, count: (result.insertedCount || 0) + (result.dedupedCount || 0) }]);
          setNotice({ text: '截图已识别，可以问军师了。' });
        } catch (error) {
          if (!live()) return;
          if (v2Revocation(error.code) === 'customer') return setGone(true);
          setNotice({ error: true, text: error.message });
        } finally {
          if (live()) setUploading(false);
        }
      }

      async function ask(event) {
        event.preventDefault();
        if (running || uploading || locked) return;
        const pastedText = pasted.trim(), ask = question.trim();
        if (v2Length(pastedText) > 6000) return setNotice({ error: true, text: '粘贴的聊天最多 6000 字' });
        if (v2Length(ask) > 300) return setNotice({ error: true, text: '问题最多 300 字' });
        const json = { customerId: lead.id, batchIds: batches.map(batch => batch.batchId),
          ...(pastedText && { pastedText }), ...(ask && { question: ask }) };
        const controller = new AbortController();
        const leave = () => controller.abort();
        scope.current.signal.addEventListener('abort', leave, { once: true });
        stream.current = controller;
        setRunning(true);
        setNotice(null);
        let state = { status: 'streaming', meta: null, section: null, text: { diagnosis: '', approach: '' }, drafts: [], error: null };
        setAnswer(state);
        const feed = v2SseParser(item => {
          state = coachReduce(state, item);
          if (state.status === 'error' && v2Revocation(state.error.code)) controller.abort();
          if (live()) setAnswer(state);
        });
        try {
          await v2Stream('/sidebar/coach', { json, signal: controller.signal, onChunk: feed });
          if (state.status === 'streaming') state = coachFail(state, 'STREAM_INCOMPLETE');
        } catch (failure) {
          if (state.status === 'streaming') state = { ...state, status: 'error',
            error: { code: failure.code, message: failure.code === 'PAGE_LEFT' ? '已停止生成。' : failure.message } };
        } finally {
          scope.current?.signal.removeEventListener('abort', leave);
          stream.current = null;
        }
        if (!live()) return;
        setRunning(false);
        const code = state.error?.code;
        if (v2Revocation(code) === 'customer') return setGone(true);
        if (['AI_DISABLED', 'SANDBOX_BLOCKED', 'MOBILE_SCOPE_FORBIDDEN', 'MOBILE_SALES_REVOKED', 'WECOM_BINDING_REQUIRED',
          'WECOM_BINDING_AMBIGUOUS'].includes(code)) setLocked(state.error.message);
        if (code === 'BATCH_NOT_CONFIRMED') setBatches([]);
        setAnswer(state);
      }

      if (gone) return h('section', { className: 'sales-soft-card', 'aria-label': 'AI 军师' },
        caption('这位客户已不在你名下，或已转交给别人。请关闭详情后刷新客户列表。', { role: 'alert' }));
      const knowledge = answer?.meta?.knowledge || [];
      return h(Fragment, null,
        h('form', { className: 'sales-soft-card sales-ai-card sales-form sales-v2-coach', 'aria-label': '问 AI 军师', onSubmit: ask, noValidate: true },
          h('h3', { className: 'sales-card-title' }, h('span', { className: 'sales-row-icon', 'aria-hidden': true }, glyph('sparkle', 13)), '问 AI 军师'),
          caption('军师只给建议和回复草稿，供你参考后自己发送，不会自动回复客户。'),
          h('label', null, '聊天内容（选填）', h('textarea', { rows: 5, value: pasted, disabled: running, placeholder: '把最近的聊天粘贴进来，军师判断会更准',
            onChange: event => setPasted(event.target.value) }),
          h('small', { className: v2Length(pasted) > 6000 ? 'sales-warning' : 'sales-muted' }, v2Length(pasted) + '/6000 字')),
          screenshotsAllowed && h('div', { className: 'sales-actions' },
            h('input', { ref: picker, type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true,
              onChange: event => { const files = Array.from(event.target.files || []); event.target.value = ''; void upload(files); } }),
            button(uploading ? '正在识别…' : '上传聊天截图', { disabled: uploading || running, onClick: () => picker.current?.click() }),
            caption('最多 9 张，合计 10 MB，识别后作为聊天依据')),
          batches.length > 0 && h('div', { className: 'sales-actions', 'aria-label': '已识别的截图' },
            ...batches.map((batch, index) => h('span', { key: batch.batchId, className: 'sales-pill', 'data-tone': 'blue' },
              '截图 ' + batch.count + ' 条消息',
              h('button', { type: 'button', className: 'sales-v2-chip-remove', 'aria-label': '移除这批截图', disabled: running,
                onClick: () => setBatches(list => list.filter((_, at) => at !== index)) }, '×')))),
          h('label', null, '想问什么（选填）', h('input', { type: 'text', value: question, maxLength: 600, disabled: running,
            placeholder: '比如：客户嫌贵怎么回？', onChange: event => setQuestion(event.target.value) }),
          h('small', { className: v2Length(question) > 300 ? 'sales-warning' : 'sales-muted' }, v2Length(question) + '/300 字')),
          notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
          locked && caption(locked, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          h('div', { className: 'sales-actions' },
            button(running ? '军师正在想…' : answer ? '重新生成' : '问军师', { type: 'submit', className: 'sales-button sales-primary',
              disabled: running || uploading || Boolean(locked) }),
            running && button('停止', { onClick: () => stream.current?.abort() }))),
        answer && h('section', { className: 'sales-v2-answer', 'aria-live': 'polite', 'aria-label': '军师的回答' },
          answer.meta?.knowledgeStatus && answer.meta.knowledgeStatus !== 'matched' && caption('没有匹配到知识库，下面是通用建议。'),
          answer.status === 'streaming' && !answer.section && caption('军师正在看聊天…', { role: 'status' }),
          ...['diagnosis', 'approach'].filter(name => answer.text[name] || answer.section === name).map(name =>
            h('article', { key: name, className: 'sales-soft-card' }, h('strong', null, coachSectionNames[name]),
              h('p', { className: 'sales-v2-text' }, answer.text[name]))),
          ...answer.drafts.map((draft, index) => h(DraftCard, { key: draft.id + ':' + index, title: '回复草稿 ' + (index + 1),
            text: draft.text, refs: draft.refs, knowledge })),
          answer.status === 'error' && caption(answer.error.message, { role: 'alert', className: 'sales-feedback', 'data-error': true })));
    }

    // —— 朋友圈文案：选场景和风格，按知识库生成几条文案供复制 ——
    const momentScenes = { new_product: '新品介绍', customer_case: '客户案例', promotion: '优惠活动', daily_share: '日常分享', holiday: '节日问候' };
    function MomentsPanel() {
      const [scene, setScene] = useState('');
      const [presets, setPresets] = useState([]);
      const [custom, setCustom] = useState('');
      const [product, setProduct] = useState('');
      const [extra, setExtra] = useState('');
      const [busy, setBusy] = useState(false);
      const [result, setResult] = useState(null);
      const [notice, setNotice] = useState(null);
      const [locked, setLocked] = useState(false);
      const scope = useRef(null);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        return () => controller.abort();
      }, []);
      async function generate(event) {
        event.preventDefault();
        if (busy || locked) return;
        const styles = [...new Set([...presets, ...custom.split('、').map(value => value.trim()).filter(Boolean)])];
        if (!Object.hasOwn(momentScenes, scene)) return setNotice({ error: true, text: '请选择场景。' });
        if (styles.length > 3 || styles.some(value => v2Length(value) > 40)) return setNotice({ error: true, text: '最多 3 种风格，每种限 40 字。' });
        if (v2Length(product) > 128) return setNotice({ error: true, text: '产品编号不能超过 128 字。' });
        if (v2Length(extra) > 500) return setNotice({ error: true, text: '补充说明不能超过 500 字。' });
        const signal = scope.current.signal;
        setBusy(true);
        setResult(null);
        setNotice({ text: '正在生成，最多约 30 秒…' });
        try {
          const data = await v2Request('/moments/draft', { method: 'POST', signal, timeoutMs: 35000,
            json: { scene, styles, productId: product.trim(), extra: extra.trim() } });
          if (signal.aborted) return;
          setResult(data);
          setNotice({ text: '已生成 ' + data.drafts.length + ' 条文案。' });
        } catch (error) {
          if (signal.aborted) return;
          if (['AI_DISABLED', 'SANDBOX_BLOCKED', 'MOBILE_SCOPE_FORBIDDEN', 'MOBILE_SALES_REVOKED', 'WECOM_BINDING_REQUIRED',
            'WECOM_BINDING_AMBIGUOUS'].includes(error.code)) setLocked(true);
          setNotice({ error: true, text: error.message });
        } finally {
          if (!signal.aborted) setBusy(false);
        }
      }
      const knowledge = result?.knowledge || [];
      return h('div', { className: 'sales-v2-modal' },
        h('form', { className: 'sales-form sales-v2-moments', onSubmit: generate, noValidate: true },
          h('h2', null, '朋友圈文案'),
          caption('按公司知识库生成几条朋友圈文案，复制后自己发布。'),
          h('div', { className: 'sales-daily-plan' },
            h('label', null, '场景', h('select', { value: scene, disabled: busy, onChange: event => setScene(event.target.value) },
              h('option', { value: '' }, '请选择场景'),
              ...Object.entries(momentScenes).map(([value, label]) => h('option', { key: value, value }, label)))),
            h('label', null, '产品编号（选填）', h('input', { value: product, maxLength: 128, disabled: busy, onChange: event => setProduct(event.target.value) }))),
          h('fieldset', { className: 'sales-v2-styles', disabled: busy }, h('legend', null, '风格（选填，最多 3 种）'),
            ...['自然', '简洁'].map(style => h('label', { key: style }, h('input', { type: 'checkbox', checked: presets.includes(style),
              onChange: event => setPresets(list => event.target.checked ? [...list, style] : list.filter(item => item !== style)) }), style))),
          h('label', null, '自定义风格（多项用顿号分隔）', h('input', { value: custom, disabled: busy, onChange: event => setCustom(event.target.value) })),
          h('label', null, '补充说明（选填）', h('textarea', { rows: 3, value: extra, disabled: busy, onChange: event => setExtra(event.target.value) }),
            h('small', { className: v2Length(extra) > 500 ? 'sales-warning' : 'sales-muted' }, v2Length(extra) + '/500 字')),
          notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
          h('div', { className: 'sales-actions' },
            button(busy ? '生成中…' : result ? '重新生成' : '生成文案', { type: 'submit', className: 'sales-button sales-primary', disabled: busy || locked }))),
        result && h('section', { className: 'sales-v2-answer', 'aria-label': '生成结果' },
          result.knowledgeStatus !== 'matched' && caption('未匹配到知识库，文案为通用版本。'),
          ...result.drafts.map((draft, index) => h(DraftCard, { key: index, title: draft.style || '文案 ' + (index + 1),
            text: draft.text, refs: draft.refs, knowledge }))));
    }
    // —— 聊天截图入档：选图 → 识别 → 逐条核对修改 → 保存到聊天记录 ——
    // 哪些客户值得上传由销售自己判断；AI 只负责识别，保存前每条都能改，谁说的识别不出来必须人工选。
    const shotSpeakers = [['incoming', '客户'], ['outgoing', '我方']];
    const pad2 = value => String(value).padStart(2, '0');
    function shotLocalTime(iso) {
      const date = new Date(iso);
      if (!Number.isFinite(date.getTime())) return '';
      return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) + 'T' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
    }
    function shotDraftRows(messages) {
      return (messages || []).map((message, index) => ({ key: index + ':' + (message.index ?? index),
        direction: message.direction === 'incoming' || message.direction === 'outgoing' ? message.direction : '',
        content: message.content || '', time: shotLocalTime(message.occurredAt), timeText: message.timeText || '',
        estimated: message.timeEstimated === true }));
    }
    function shotPayload(rows) {
      return rows.map(row => ({ content: row.content.trim(), direction: row.direction, occurredAt: new Date(row.time).toISOString() }));
    }
    function shotProblem(rows) {
      if (!rows.length) return '没有要保存的消息';
      if (rows.some(row => !row.direction)) return '还有消息没选是谁说的';
      if (rows.some(row => !row.content.trim())) return '有消息内容是空的，删掉或补上';
      if (rows.some(row => !Number.isFinite(new Date(row.time).getTime()))) return '有消息时间不对，请补上';
      return '';
    }

    function ScreenshotImport({ lead, onSaved }) {
      const picker = useRef(null);
      const scope = useRef(null);
      const [busy, setBusy] = useState('');
      const [draft, setDraft] = useState(null);
      const [rows, setRows] = useState([]);
      const [notice, setNotice] = useState(null);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        return () => controller.abort();
      }, [lead.id]);
      const live = () => !scope.current?.signal.aborted;
      const path = '/customers/' + encodeURIComponent(lead.id) + '/screenshots';

      async function upload(files) {
        const problem = pcShotError(files);
        if (problem) return setNotice({ error: true, text: problem });
        const body = new FormData();
        for (const file of files) body.append('images', file, file.name || 'screenshot');
        setBusy('reading');
        setNotice({ text: '正在识别截图，大约需要半分钟…' });
        try {
          const result = await v2Request(path, { method: 'POST', body, signal: scope.current.signal, timeoutMs: 90000 });
          if (!live()) return;
          setDraft(result);
          setRows(shotDraftRows(result.messages));
          setNotice({ text: '识别好了，请逐条核对，改好后保存。' });
        } catch (error) {
          if (live()) setNotice({ error: true, text: error.message });
        } finally {
          if (live()) setBusy('');
        }
      }
      async function save() {
        const problem = shotProblem(rows);
        if (problem) return setNotice({ error: true, text: problem });
        setBusy('saving');
        try {
          const result = await v2Request(path + '/confirm', { method: 'POST', signal: scope.current.signal,
            json: { pendingBatchId: draft.pendingBatchId, messages: shotPayload(rows) } });
          if (!live()) return;
          setDraft(null); setRows([]);
          const dedupTotal = Number(result.dedupSkippedCount ?? result.dedupedCount) || 0;
          const skipped = dedupTotal ? '，重复的 ' + dedupTotal + ' 条已跳过' : '';
          setNotice({ text: '已保存 ' + (result.insertedCount || 0) + ' 条到聊天记录' + skipped + '。画像和飞书档案会随后更新。' });
          onSaved?.();
        } catch (error) {
          if (live()) setNotice({ error: true, text: error.message });
        } finally {
          if (live()) setBusy('');
        }
      }
      async function discard() {
        const id = draft?.pendingBatchId;
        setDraft(null); setRows([]); setNotice({ text: '已放弃这批截图。' });
        if (id) await v2Request(path + '/discard', { method: 'POST', json: { pendingBatchId: id }, signal: scope.current.signal }).catch(() => undefined);
      }
      const change = (key, patch) => setRows(list => list.map(row => row.key === key ? { ...row, ...patch } : row));

      if (!draft) return h('section', { className: 'sales-soft-card sales-shot-import', 'aria-label': '上传聊天截图' },
        h('input', { ref: picker, type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true,
          onChange: event => { const files = Array.from(event.target.files || []); event.target.value = ''; void upload(files); } }),
        h('div', { className: 'sales-actions' },
          button(busy === 'reading' ? '正在识别…' : '上传聊天截图', { className: 'sales-button sales-primary', disabled: Boolean(busy), onClick: () => picker.current?.click() }),
          caption('沟通多的客户才需要上传。最多 9 张，合计 10 MB；识别后先核对再保存。')),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }));

      const unknown = rows.filter(row => !row.direction).length;
      return h('section', { className: 'sales-soft-card sales-shot-import', 'aria-label': '核对截图识别结果' },
        h('h3', { className: 'sales-card-title' }, '核对识别结果 · ' + rows.length + ' 条'),
        draft.mismatchWarning && caption((mismatchText[draft.mismatchReason] || '截图和当前客户需要确认') +
          '。截图聊天对象：' + (draft.partnerTitle || '未识别') + '；当前客户：' + (draft.customerName || lead.name) + '。确认是这位再保存。',
          { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        Array.isArray(draft.duplicateImages) && draft.duplicateImages.length > 0 && caption('本批有 ' + draft.duplicateImages.length + ' 张重复截图，已自动跳过识别。', { className: 'sales-muted' }),
        draft.alreadyUploaded && caption('提示：部分截图之前已上传入档，确认时重复消息将自动跳过。', { className: 'sales-warning' }),
        unknown > 0 && caption('有 ' + unknown + ' 条识别不出是谁说的，请选「客户」或「我方」。', { className: 'sales-warning' }),
        h('ol', { className: 'sales-shot-rows' }, ...rows.map(row => h('li', { key: row.key, className: 'sales-shot-row', 'data-missing': !row.direction || undefined },
          h('div', { className: 'sales-shot-row-head' },
            h('select', { value: row.direction, 'aria-label': '谁说的', disabled: busy === 'saving', onChange: event => change(row.key, { direction: event.target.value }) },
              h('option', { value: '' }, '谁说的？'), ...shotSpeakers.map(([value, label]) => h('option', { key: value, value }, label))),
            h('input', { type: 'datetime-local', value: row.time, 'aria-label': '时间', disabled: busy === 'saving',
              onChange: event => change(row.key, { time: event.target.value, estimated: false }) }),
            quietButton('删除', { disabled: busy === 'saving', onClick: () => setRows(list => list.filter(item => item.key !== row.key)) })),
          (row.timeText || row.estimated) && h('small', { className: 'sales-muted' },
            row.estimated ? '截图上没看到时间，按前一条推算，请核对' : '截图上的时间：' + row.timeText),
          h('textarea', { rows: Math.min(6, Math.max(1, Math.ceil(row.content.length / 40))), value: row.content, maxLength: 2000,
            'aria-label': '消息内容', disabled: busy === 'saving', onChange: event => change(row.key, { content: event.target.value }) })))),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        h('div', { className: 'sales-actions' },
          button(busy === 'saving' ? '正在保存…' : '保存到聊天记录', { className: 'sales-button sales-primary', disabled: Boolean(busy) || !rows.length, onClick: () => void save() }),
          quietButton('放弃这批', { disabled: Boolean(busy), onClick: () => void discard() })));
    }

    // —— 电脑端 V2 客户跟进：五个待办分组的列表、客户状态卡、改阶段 / 计划 / 评级 / 标签、AI 建议采纳或忽略、登记成交 ——
    // 接口与手机端相同（/sales/m-api/customers…），经 v2Request 带电脑端换来的销售令牌调用。
    const crmBuckets = { P0_URGENT: '等我回', P1_OVERDUE: '已逾期', P1_DUE: '今天跟进', P2_WAITING: '等客户', P3_CLOSED: '已结案', GRADE_UPDATE: '今日待更新' };
    const crmBucketTone = { P0_URGENT: 'orange', P1_OVERDUE: 'red', P1_DUE: 'red' };
    const crmReasons = { terminal_closed: '已结案', sleeping_waiting: '等待唤醒', sleeping_overdue: '唤醒日已过',
      sleeping_due: '今天需唤醒', never_contacted: '尚未首联', returning: '回流待联系', contact_restricted: '客户已设勿扰',
      touched_today: '今日已跟进', follow_overdue: '跟进已逾期', follow_due: '今天需跟进', waiting: '等待客户回复' };
    const crmStages = { new: '新客户', contacting: '跟进中', proposal: '方案沟通', appointed: '已预约', sleeping: '休眠', lost: '已结束', won: '已成交' };
    const crmGrades = { S: 'S', A: 'A', B: 'B', C: 'C', pending: '待评估' };
    const crmEndReasons = { refused: '明确拒绝', budget: '预算不符', irrelevant: '同行或广告', customer_deleted: '客户删好友' };
    const crmLegacyEnd = { legacy_closed: '旧系统已结束（原因未记录）', pc_closed: '在旧版工作台手动结束（未选原因）' };
    const crmTagKinds = { custom: '自定义', need: '需求', budget: '预算', decision: '决策人', other: '其他' };
    const crmTagCaption = kind => crmTagKinds[kind] || ({ channel: '渠道', product: '产品' })[kind] || kind;
    const crmQuickNotePresets = ['已核规模', '挖出痛点', '已约时间', '未接通', '嫌贵', '需商量'];
    const crmEventNames = { import: '客户入池', follow: '跟进记录', grade: '评级调整', 'grade-confirmed': '确认等级不变', 'grade-downgrade': '评级自动降级', 'queue-status': '跟进状态变更',
      handoff: '客户转交', assign: '客户分配', stage: '阶段变更', deal: '成交登记', note: '客户备注', memo: '客户备注',
      'purchase-grade': '购买事项评级', 'purchase-fact': '购买信息更新', 'wecom-inherited': '企微客户接替',
      'wecom-transfer-failed': '企微接替失败', 'wecom-removed': '企微好友删除', 'wecom-restored': '企微好友恢复',
      'identity-claim': '客户身份认领', touch: '触达记录' };
    Object.assign(v2Messages, {
      CURSOR_INVALID: '分页已失效，已回到第一页。',
      VERSION_CONFLICT: '客户已被别人更新，已刷新为最新内容。',
      NO_SUGGESTION: '这条建议已经处理过了，已刷新。',
      SUGGESTION_CHANGED: '建议已变化，已刷新为最新内容。',
      CRM_NOT_MIGRATED: '这位客户还没迁移到新版跟进，请联系管理员。',
      DEAL_REQUIRED: '请先登记成交。',
      DEAL_REQUEST_CONFLICT: '这次登记与已有成交记录不一致，请刷新核对。',
      CONTACT_RESTRICTED: '客户已设勿扰，暂停主动跟进与军师话术建议。',
      METHOD_NOT_ALLOWED: '这个操作方式不受支持。',
      READ_ONLY: '当前为只读模式，无法保存。',
      WECOM_ACCOUNT_NOT_FOUND: '企微账号不存在或暂无权限。',
      CUSTOMER_CLOSED: '客户已结案，不能安排新的跟进日期。',
      MEDIA_EXPIRED: '原图或录音已过留存期。',
      MEDIA_LINK_INVALID: '查看链接已过期，请刷新后重试。',
      MEDIA_NOT_FOUND: '找不到对应的原图或录音文件。',
    });

    const crmDateOk = value => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const at = new Date(value + 'T00:00:00Z');
      return Number.isFinite(+at) && at.toISOString().slice(0, 10) === value;
    };
    const crmDayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
    const crmToday = (now = Date.now()) => crmDayFormat.format(new Date(now));
    const crmShift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
    const crmTomorrow = (now = Date.now()) => crmShift(crmToday(now), 1);
    function crmAddBusinessDays(dateStr, workdays) {
      let cur = dateStr;
      let added = 0;
      while (added < workdays) {
        cur = crmShift(cur, 1);
        const wd = new Date(cur + 'T00:00:00Z').getUTCDay();
        if (wd !== 0 && wd !== 6) added++;
      }
      return cur;
    }
    function crmDue(date, now = Date.now()) {
      if (!crmDateOk(date)) return '';
      if (date === crmToday(now)) return '今天';
      if (date === crmTomorrow(now)) return '明天';
      return Number(date.slice(5, 7)) + '月' + Number(date.slice(8)) + '日';
    }
    const crmClock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    function crmStamp(value) {
      if (!value) return '未记录';
      if (crmDateOk(value)) return value;
      let instant = value;
      if (typeof value === 'string') {
        if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(value)) instant = value.replace(' ', 'T') + '+08:00';
        else if (!/(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) return '未记录';
      }
      const at = new Date(instant);
      return Number.isFinite(+at) ? crmToday(at) + ' ' + crmClock.format(at) : '未记录';
    }

    function crmStagePatch(stage, value, current, now = Date.now()) {
      if (!Object.hasOwn(crmStages, stage)) throw new Error('请选择阶段。');
      const patch = { stage };
      if (stage === 'lost') {
        if (!Object.hasOwn(crmEndReasons, value)) throw new Error('请选择结束原因。');
        patch.terminalReason = value;
      } else if (stage === 'sleeping') {
        if (!crmDateOk(value) || value < crmTomorrow(now)) throw new Error('唤醒日最早为明天。');
        patch.wakeAt = value;
      } else if (stage === 'won') throw new Error('请先登记成交。');
      if (current.stage === 'sleeping' && stage !== 'sleeping') patch.wakeAt = null;
      return patch;
    }
    const crmPlanBlocked = card => card.contactRestricted ? '客户限制联系，不能安排跟进计划。'
      : card.terminalType ? '客户已结案，重新激活后才能安排跟进。' : '';
    // missing：客户已不可见；refresh：数据已变，重读详情；firstPage：分页失效，回第一页。
    const crmErrorAction = ({ status, code }) => status === 404 || ['CUSTOMER_NOT_FOUND', 'CUSTOMER_ACCESS_REVOKED'].includes(code) ? 'missing'
      : code === 'CURSOR_INVALID' ? 'firstPage'
        : status === 409 && ['VERSION_CONFLICT', 'NO_SUGGESTION', 'SUGGESTION_CHANGED'].includes(code) ? 'refresh' : 'message';
    const crmDefaultBucket = counts => Object.keys(crmBuckets).find(key => counts?.[key] > 0) || 'P0_URGENT';
    const crmGradeMarks = grade => [grade?.reviewDue && '待复核 · 今日待更新', grade?.scale === 'chain' && '连锁',
      grade?.scale === 'small' && '小校区(封顶B)', grade?.nonTarget && '非目标', grade?.returning && '回流客户'].filter(Boolean).map(label => pill(label, 'orange'));
    const crmGradeLabel = grade => gradeLabel(/^[SABC]$/.test(grade || '') ? grade : '');

    function crmListQuery(filters, page) {
      const query = new URLSearchParams();
      for (const key of ['bucket', 'stage', 'grade', 'q', 'wecomAccount']) if (filters[key]) query.set(key, filters[key]);
      if (page) { query.set('asOf', page.asOf); query.set('cursor', page.nextCursor); }
      return query;
    }

    function CrmRow({ card, selected, onOpen }) {
      const { bucket, reason, dueDate } = card.actionBucket;
      const date = dueDate || card.nextFollowAt;
      const meta = [crmReasons[reason] || reason, card.nextStep?.trim() && '下一步 · ' + card.nextStep.trim()].filter(Boolean).join(' · ');
      const extraMeta = [
        card.wecomAccountName && card.wecomAccountName,
        (card.gradeSuggestion || card.aiPendingSuggestion) && 'AI 建议待确认',
        card.contactRestricted && '限制联系',
        card.grade?.decayed && '已降级',
      ].filter(Boolean);
      const quickTags = [
        ...(card.productTags || []).slice(0, 1).map(v => ({ kind: 'product', v })),
        ...(card.customTags || []).slice(0, 1).map(v => ({ kind: 'custom', v })),
      ];
      return h('li', null, h('button', { type: 'button', className: 'sales-item sales-customer-row',
        'data-hot': bucket === 'P0_URGENT' || undefined,
        'data-selected': selected || undefined,
        onClick: () => onOpen(card.id) },
        avatarTile(card.name),
        h('span', { className: 'sales-item-main' },
          h('span', { className: 'sales-item-title' }, h('span', null, card.name || '未命名客户'), crmGradeLabel(card.grade?.grade), ...crmGradeMarks(card.grade),
            h('span', { className: 'sales-label' }, crmStages[card.stage] || ''),
            ...quickTags.map(t => h('span', { key: t.kind + ':' + t.v, className: 'sales-tag-pill', 'data-kind': t.kind }, t.v))),
          h('span', { className: 'sales-item-desc sales-row-headline' }, meta),
          extraMeta.length > 0 && h('span', { className: 'sales-row-meta' }, extraMeta.join(' · '))),
        h('span', { className: 'sales-item-side' },
          h('span', { className: 'sales-pill', 'data-tone': crmBucketTone[bucket] || '' }, bucket === 'P1_DUE' ? '今天到期' : crmBuckets[bucket] || '待确认'),
          crmDateOk(date) && h('span', null, '下次 ' + Number(date.slice(5, 7)) + '/' + Number(date.slice(8))))));
    }

    // 「待办」页：五个分组带计数，支持动态企微号切换，按阶段、评级、关键词筛选，翻页沿用同一时刻的快照。
    function CrmTodoBoard({ onOpen, revision }) {
      const [filters, setFilters] = useState({ bucket: '', stage: '', grade: '', q: '', wecomAccount: '' });
      const [search, setSearch] = useState('');
      const [page, setPage] = useState(null);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const [accounts, setAccounts] = useState([]);
      const [selectedId, setSelectedId] = useState('');
      const cycle = useRef(null);
      async function first(next) {
        cycle.current?.abort();
        const controller = new AbortController();
        cycle.current = controller;
        setLoading(true);
        setError('');
        try {
          const auto = !next.bucket;
          let chosen = { ...next, bucket: next.bucket || 'P0_URGENT' };
          let data = await v2Request('/customers?' + crmListQuery(chosen), { signal: controller.signal });
          if (auto && crmDefaultBucket(data.counts) !== chosen.bucket) {
            chosen = { ...chosen, bucket: crmDefaultBucket(data.counts) };
            data = await v2Request('/customers?' + crmListQuery(chosen), { signal: controller.signal });
          }
          if (controller.signal.aborted) return;
          setFilters(chosen);
          setPage(data);
        } catch (failure) {
          if (!controller.signal.aborted) { setPage(null); setError(failure.message); }
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      }
      async function more() {
        if (!page?.nextCursor || loading) return;
        const controller = cycle.current;
        setLoading(true);
        try {
          const data = await v2Request('/customers?' + crmListQuery(filters, page), { signal: controller.signal });
          if (controller.signal.aborted) return;
          const cards = new Map(page.items.map(card => [card.id, card]));
          for (const card of data.items) cards.set(card.id, card);
          setPage({ ...data, items: [...cards.values()] });
        } catch (failure) {
          if (controller.signal.aborted) return;
          if (crmErrorAction(failure) === 'firstPage') return void first(filters);
          setError(failure.message);
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      }
      useEffect(() => { void first(filters); return () => cycle.current?.abort(); }, [revision]);
      useEffect(() => {
        const controller = new AbortController();
        v2Request('/wecom-accounts', { signal: controller.signal }).then(data => {
          if (!controller.signal.aborted && Array.isArray(data?.accounts)) setAccounts(data.accounts);
        }).catch(() => {});
        return () => controller.abort();
      }, [revision]);
      useEffect(() => {
        const value = Array.from(search).slice(0, 40).join('');
        if (value === filters.q) return undefined;
        const timer = setTimeout(() => void first({ ...filters, bucket: '', q: value }), 300);
        return () => clearTimeout(timer);
      }, [search]);
      const refilter = change => void first({ ...filters, bucket: '', ...change });
      const counts = page?.counts;
      const activeId = selectedId && page?.items?.some(c => c.id === selectedId) ? selectedId : (page?.items?.[0]?.id || '');
      const activeCard = page?.items?.find(c => c.id === activeId) || null;
      return h(Fragment, null,
        accounts.length > 0 && h('div', { className: 'sales-account-pills', role: 'group', 'aria-label': '按企微号筛选' },
          h('button', {
            type: 'button', className: 'sales-account-pill',
            'aria-pressed': !filters.wecomAccount, disabled: loading,
            onClick: () => refilter({ wecomAccount: '' }),
          }, '全部企微号'),
          ...accounts.map(acc => {
            const key = acc.corpId + ':' + acc.userId;
            return h('button', {
              key, type: 'button', className: 'sales-account-pill',
              'aria-pressed': filters.wecomAccount === key, disabled: loading,
              onClick: () => refilter({ wecomAccount: key }),
            }, acc.displayName || acc.name || acc.userId,
            acc.customerCount != null && h('small', null, acc.customerCount));
          })),
        h('div', { className: 'sales-toolbar' },
          h('div', { className: 'sales-chips', role: 'group', 'aria-label': '待办分组' },
            ...Object.entries(crmBuckets).map(([key, label]) => h('button', { key, type: 'button', className: 'sales-chip',
              'aria-pressed': filters.bucket === key, disabled: loading, onClick: () => void first({ ...filters, bucket: key }) },
            label, h('small', null, counts ? counts[key] ?? 0 : '—')))),
          h('label', { className: 'sales-search-field' }, searchIcon({ size: 14 }), h('input', { type: 'search', placeholder: '搜索客户称呼、企微名称或备注',
            'aria-label': '搜索待办客户', value: search, onChange: event => setSearch(event.target.value) }))),
        h('div', { className: 'sales-grade-filter', role: 'group', 'aria-label': '按阶段和评级筛选' }, h('span', null, '筛选'),
          h('select', { 'aria-label': '阶段', value: filters.stage, disabled: loading, onChange: event => refilter({ stage: event.target.value }) },
            h('option', { value: '' }, '全部阶段'), ...Object.entries(crmStages).map(([value, label]) => h('option', { key: value, value }, label))),
          h('select', { 'aria-label': '评级', value: filters.grade, disabled: loading, onChange: event => refilter({ grade: event.target.value }) },
            h('option', { value: '' }, '全部评级'), ...Object.entries(crmGrades).map(([value, label]) => h('option', { key: value, value }, label))),
          quietButton(loading ? '读取中…' : '刷新', { disabled: loading, onClick: () => void first(filters) })),
        error && h('div', { className: 'sales-actions' }, caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          quietButton('重试', { onClick: () => void first(filters) })),
        h('div', { className: 'sales-todo-split' },
          h('div', { className: 'sales-todo-list-col' },
            page ? page.items.length ? h('ul', { className: 'sales-items' }, ...page.items.map(card => h(CrmRow, {
              key: card.id, card, selected: card.id === activeId, onOpen: id => setSelectedId(id),
            })))
              : h('p', { className: 'sales-empty' }, '当前分组没有符合条件的客户。')
              : !error && h('p', { className: 'sales-empty' }, '正在读取待办…'),
            page?.nextCursor && h('div', { className: 'sales-actions' }, quietButton(loading ? '加载中…' : '加载更多', { disabled: loading, onClick: () => void more() })),
            caption('按新版跟进规则分组：客户来信未回排最前，其次是逾期和今天要跟进的。')),
          h('aside', { className: 'sales-todo-detail-col', 'aria-label': '分屏一客一档' },
            activeId && activeCard ? h(Fragment, null,
              h('div', { className: 'sales-todo-detail-head' },
                h('h2', null, activeCard.name || '未命名客户'),
                h('div', { className: 'sales-actions' },
                  quietButton('打开完整详情 ↗', { onClick: () => onOpen(activeId) }))),
              h(CrmStatusPanel, {
                key: activeId, id: activeId, canEdit: activeCard.canEdit !== false && !activeCard.readOnly,
                onChanged: () => void first(filters),
              }))
              : h('p', { className: 'sales-empty' }, '从左侧选择一位客户，直接在此处查看一客一档、聊天原图、通话录音并快速记跟进。'))));
    }

    // 编辑表单（内嵌在状态卡下方，不再叠一层对话框）。
    function CrmEditor({ type, card, suggestion, busy, onSave, onCancel }) {
      const [stage, setStage] = useState(card.stage);
      const [tags, setTags] = useState(() => (card.tags || []).map(({ kind, value }) => ({ kind, value })));
      const [tagKind, setTagKind] = useState('custom');
      const [tagValue, setTagValue] = useState('');
      const [error, setError] = useState('');
      const today = crmToday();
      const tomorrow = crmTomorrow();
      const [wakeDate, setWakeDate] = useState(() => (type === 'wake'
        ? (suggestion?.wakeAt >= tomorrow ? suggestion.wakeAt : tomorrow)
        : (card.wakeAt && card.wakeAt >= tomorrow ? card.wakeAt : tomorrow)));
      const [planDate, setPlanDate] = useState(() => card.nextFollowAt || '');
      const requestId = useRef(null);
      requestId.current ??= crypto.randomUUID();
      const quickDates = [
        ['明天', tomorrow],
        ['+3 工作日', crmAddBusinessDays(today, 3)],
        ['+7 天', crmShift(today, 7)],
      ];
      const quickDateRow = (current, setter) => h('div', { className: 'sales-quick-chips', role: 'group', 'aria-label': '快捷日期' },
        ...quickDates.map(([label, val]) => h('button', {
          key: label, type: 'button', className: 'sales-quick-chip',
          'aria-pressed': current === val,
          onClick: () => setter(val),
        }, label)));
      const field = (label, control) => h('label', null, label, control);
      const option = (value, label) => h('option', { key: value, value }, label);
      const select = (name, labels, value, placeholder, props = {}) => h('select', { name, defaultValue: value ?? '', ...props },
        placeholder !== undefined && option('', placeholder), ...Object.entries(labels).map(([key, label]) => option(key, label)));
      function addTag() {
        const value = tagValue.trim();
        if (!value) return tags;
        if (tags.length >= 30) throw new Error('最多保留 30 个标签。');
        const next = tags.some(tag => tag.kind === tagKind && tag.value === value) ? tags : [...tags, { kind: tagKind, value }];
        setTags(next);
        setTagValue('');
        return next;
      }
      function read(form) {
        const get = name => form.get(name);
        if (type === 'stage') {
          if (stage === 'won') return { openDeal: true };
          return { endpoint: 'crm', body: { patch: crmStagePatch(stage, stage === 'lost' ? get('terminalReason') : get('wakeAt'), card) } };
        }
        if (type === 'plan') return { endpoint: 'crm', body: { patch: { nextFollowAt: get('nextFollowAt') || null, nextStep: get('nextStep').trim() || null } } };
        if (type === 'grade') {
          if (!/^[SABC]$/.test(get('sabcGrade'))) throw new Error('请选择评级。');
          return { endpoint: 'crm', body: { patch: { sabcGrade: get('sabcGrade'), gradeReason: get('gradeReason').trim() } } };
        }
        if (type === 'tags') return { endpoint: 'crm', body: { patch: { tags: addTag() } } };
        if (type === 'wake') return { endpoint: 'crm/suggestion', body: { signature: suggestion.signature, decision: 'accept',
          wakeAt: crmStagePatch('sleeping', get('wakeAt'), card).wakeAt } };
        const amount = Number(get('amount'));
        const paid = Number(get('paid') || 0);
        if (!(amount > 0)) throw new Error('请填写成交金额。');
        if (paid < 0 || paid > amount) throw new Error('已付金额不能超过成交金额。');
        if (!crmDateOk(get('date')) || get('date') > today) throw new Error('成交日期不能晚于今天。');
        return { endpoint: 'deals', body: { requestId: requestId.current, amount, paid, date: get('date'), product: get('product').trim() } };
      }
      async function submit(event) {
        event.preventDefault();
        setError('');
        let data;
        try { data = read(new FormData(event.currentTarget)); }
        catch (failure) { return setError(failure.message); }
        try { await onSave(type, data); }
        catch (failure) {
          setError(type === 'deal' && ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(failure.code)
            ? failure.message + ' 登记结果未确认，请保留此表单并重试。' : failure.message);
        }
      }
      const titles = { stage: '改阶段', plan: '跟进计划', grade: '评级', tags: '标签', deal: '登记成交', wake: '采纳休眠建议' };
      return h('form', { className: 'sales-soft-card sales-form sales-v2-editor', onSubmit: submit, 'aria-label': titles[type] },
        h('strong', null, titles[type]),
        type === 'stage' && h(Fragment, null,
          field('客户阶段', h('select', { value: stage, onChange: event => setStage(event.target.value) },
            ...Object.entries(crmStages).map(([key, label]) => option(key, label)))),
          stage === 'lost' && field('结束原因', select('terminalReason', crmEndReasons, crmEndReasons[card.terminalReason] ? card.terminalReason : '', '请选择原因', { required: true })),
          stage === 'sleeping' && h(Fragment, null,
            field('唤醒日', h('input', { name: 'wakeAt', type: 'date', min: tomorrow, value: wakeDate, onChange: event => setWakeDate(event.target.value), required: true })),
            quickDateRow(wakeDate, setWakeDate)),
          stage === 'won' && caption('成交需要先登记金额，保存后会进入登记成交。')),
        type === 'plan' && h(Fragment, null,
          h('div', { className: 'sales-daily-plan' },
            field('下次跟进日', h('input', { name: 'nextFollowAt', type: 'date', value: planDate, onChange: event => setPlanDate(event.target.value) })),
            field('下一步', h('input', { name: 'nextStep', maxLength: 200, defaultValue: card.nextStep || '' }))),
          quickDateRow(planDate, setPlanDate),
          caption('两项都清空即取消计划。')),
        type === 'grade' && h('div', { className: 'sales-daily-plan' },
          field('评级', select('sabcGrade', { S: 'S 级', A: 'A 级', B: 'B 级', C: 'C 级' }, /^[SABC]$/.test(card.grade?.grade) ? card.grade.grade : '', '请选择', { required: true })),
          field('理由（选填）', h('input', { name: 'gradeReason', maxLength: 200 }))),
        type === 'tags' && h(Fragment, null,
          tags.length ? h('div', { className: 'sales-actions' }, ...tags.map((tag, index) => h('span', { key: tag.kind + tag.value, className: 'sales-pill' },
            crmTagCaption(tag.kind) + ' · ' + tag.value,
            h('button', { type: 'button', className: 'sales-v2-chip-remove', 'aria-label': '移除标签 ' + tag.value,
              onClick: () => setTags(list => list.filter((_, at) => at !== index)) }, '×')))) : caption('还没有标签。'),
          h('div', { className: 'sales-daily-plan' },
            field('标签类型', h('select', { value: tagKind, onChange: event => setTagKind(event.target.value) },
              ...Object.entries(crmTagKinds).map(([key, label]) => option(key, label)))),
            field('标签内容', h('input', { value: tagValue, maxLength: 60, onChange: event => setTagValue(event.target.value) }))),
          h('div', null, quietButton('添加标签', { onClick: () => { try { addTag(); } catch (failure) { setError(failure.message); } } }))),
        type === 'wake' && h(Fragment, null,
          field('确认唤醒日', h('input', { name: 'wakeAt', type: 'date', min: tomorrow, required: true, value: wakeDate, onChange: event => setWakeDate(event.target.value) })),
          quickDateRow(wakeDate, setWakeDate)),
        type === 'deal' && h('div', { className: 'sales-daily-plan' },
          field('成交金额（元）', h('input', { name: 'amount', type: 'number', min: '0.01', step: '0.01', required: true, defaultValue: suggestion?.amount ?? '' })),
          field('已付金额（元）', h('input', { name: 'paid', type: 'number', min: '0', step: '0.01' })),
          field('成交日期', h('input', { name: 'date', type: 'date', max: today, defaultValue: today, required: true })),
          field('产品（选填）', h('input', { name: 'product', maxLength: 40, defaultValue: suggestion?.product ?? '' }))),
        error && caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        h('div', { className: 'sales-actions' },
          button(busy ? '保存中…' : type === 'deal' ? '确认登记' : type === 'stage' && stage === 'won' ? '去登记成交' : '保存',
            { type: 'submit', className: 'sales-button sales-primary', disabled: busy }),
          button('取消', { disabled: busy, onClick: onCancel })));
    }

    // 客户详情里的「客户状态」：新版跟进的状态卡、AI 建议、最近动态，能跟进的客户可以直接改。
    function CrmStatusPanel({ id, canEdit, onChanged }) {
      const [detail, setDetail] = useState(null);
      const [error, setError] = useState('');
      const [gone, setGone] = useState(false);
      const [editor, setEditor] = useState(null);
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      const [noteText, setNoteText] = useState('');
      const [noteTags, setNoteTags] = useState([]);
      const [noteBusy, setNoteBusy] = useState(false);
      const [tagInput, setTagInput] = useState('');
      const [tagSuggestions, setTagSuggestions] = useState([]);
      const scope = useRef(null);
      const registered = useRef(null);
      // 最新版本号单独记：连续两次写入（登记成交后再采纳建议）时，第二次不能用渲染时的旧版本。
      const version = useRef(null);
      const path = '/customers/' + encodeURIComponent(id);
      async function load(signal = scope.current?.signal) {
        try {
          const data = await v2Request(path, { signal });
          if (signal?.aborted) return null;
          version.current = data.version;
          setDetail(data);
          setError('');
          return data;
        } catch (failure) {
          if (signal?.aborted) return null;
          if (crmErrorAction(failure) === 'missing') setGone(true);
          else setError(failure.message);
          return null;
        }
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        setDetail(null); setGone(false); setEditor(null); setNotice(null); setError('');
        registered.current = null;
        void load(controller.signal);
        v2Request('/tags/suggestions', { signal: controller.signal }).then(data => {
          if (controller.signal.aborted) return;
          const hot = Array.isArray(data?.customHot) ? data.customHot.map(item => typeof item === 'string' ? item : item?.tag).filter(Boolean) : [];
          setTagSuggestions(hot.slice(0, 8));
        }).catch(() => {});
        return () => controller.abort();
      }, [id]);

      // 带版本写入；版本冲突或建议已变时重读详情并提示，客户不可见时整页换成说明。
      async function write(endpoint, body) {
        const signal = scope.current.signal;
        try {
          const result = await v2Request(path + '/' + endpoint, { method: 'POST', json: { ...body, version: version.current ?? detail.version }, signal });
          if (Number.isSafeInteger(result?.version)) version.current = result.version;
          if (!signal.aborted) setDetail(current => ({ ...current, version: result.version, customer: { ...current.customer, ...result.customer } }));
          return result;
        } catch (failure) {
          if (signal.aborted) throw failure;
          const action = crmErrorAction(failure);
          if (action === 'missing') setGone(true);
          if (action === 'refresh') await load(signal);
          throw Object.assign(failure, { handled: action });
        }
      }
      async function run(task, success) {
        if (busy) return;
        setBusy(true);
        setNotice(null);
        const signal = scope.current.signal;
        try {
          await task();
          if (signal.aborted) return;
          setEditor(null);
          setNotice({ text: success });
          onChanged?.();
          await load(signal);
        } catch (failure) {
          if (signal.aborted) return;
          if (failure.handled === 'refresh') { setEditor(null); setNotice({ error: true, text: failure.message }); return; }
          throw failure;
        } finally {
          if (!signal.aborted) setBusy(false);
        }
      }
      const decide = (suggestion, decision, fields = {}) => write('crm/suggestion', { signature: suggestion.signature, decision, ...fields });
      async function save(type, data) {
        if (data.openDeal) return setEditor({ type: 'deal' });
        const suggestion = editor?.suggestion;
        await run(async () => {
          if (type !== 'deal') return write(data.endpoint, data.body);
          // 从 AI 建议发起的成交带上建议签名，服务端在同一次登记里完成采纳
          const receipt = await write('deals', suggestion ? { ...data.body, suggestionSignature: suggestion.signature } : data.body);
          if (suggestion) {
            registered.current = { signature: suggestion.signature, dealId: receipt.deal.id };
            // 旧服务端不认签名时（没有 suggestionResolved 字段）才补一次采纳；建议已被清掉就不补。
            // 成交已入账后，采纳失败也按成功处理，避免销售以为没存上而重复登记。
            if (receipt.suggestionResolved === undefined && receipt.customer?.aiPendingSuggestion?.signature === suggestion.signature) {
              try { await decide(suggestion, 'accept', { dealId: receipt.deal.id }); }
              catch (failure) { if (scope.current.signal.aborted) throw failure; }
            }
          }
        }, type === 'deal' ? '成交已登记' : '已保存');
      }
      function accept(suggestion) {
        if (suggestion.type === 'sleeping') return setEditor({ type: 'wake', suggestion });
        if (suggestion.type === 'won' && registered.current?.signature !== suggestion.signature) return setEditor({ type: 'deal', suggestion });
        const fields = suggestion.type === 'won' ? { dealId: registered.current.dealId } : {};
        void run(() => decide(suggestion, 'accept', fields), '已采纳').catch(failure => setNotice({ error: true, text: failure.message }));
      }
      const dismiss = suggestion => void run(() => decide(suggestion, 'dismiss'), '已忽略')
        .catch(failure => setNotice({ error: true, text: failure.message }));

      if (gone) return h('section', { className: 'sales-soft-card', 'aria-label': '客户状态' },
        caption('客户不存在或已不在你可查看的范围内。请关闭详情后刷新列表。', { role: 'alert' }));
      if (!detail) return h('section', { className: 'sales-section', 'aria-label': '客户状态' },
        error ? h(Fragment, null, caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          quietButton('重试', { onClick: () => void load() }))
          : caption('正在读取新版跟进状态…', { role: 'status' }));
      const card = detail.customer;
      const bucket = card.actionBucket;
      const editable = Boolean(canEdit && !detail.readOnly && !card.readOnly && card.canEdit !== false);
      const suggestions = [card.aiPendingSuggestion, card.gradeSuggestion].filter(Boolean);
      const blocked = crmPlanBlocked(card);
      const edit = (type, label) => editable && quietButton(label, { disabled: busy || (type === 'plan' && Boolean(blocked)),
        'aria-label': label === '改' ? '修改' + ({ stage: '阶段', plan: '跟进计划', grade: '评级', tags: '标签' })[type] : undefined,
        onClick: () => setEditor({ type }) });
      const row = (label, value, action) => h('div', { className: 'sales-setting-row', key: label },
        h('div', { className: 'sales-setting-label' }, h('span', { className: 'sales-setting-copy' }, label)),
        h('div', { className: 'sales-detail-value' }, value, action));
      const legacyTags = (card.tags || []).map(tag => crmTagCaption(tag.kind) + ' · ' + tag.value);
      const customTags = Array.isArray(card.customTags) ? card.customTags : [];
      const productTags = Array.isArray(card.productTags) ? card.productTags : [];
      const hasAnyTag = legacyTags.length || customTags.length || productTags.length;

      async function saveCustomTags(nextCustom) {
        const cleaned = [...new Set(nextCustom.map(t => String(t || '').trim()).filter(Boolean))].slice(0, 20);
        await run(() => write('crm', { customTags: cleaned }), '标签已更新').catch(failure => setNotice({ error: true, text: failure.message }));
      }
      function addInlineCustomTag(value) {
        const clean = String(value || tagInput).trim();
        if (!clean || busy) return;
        setTagInput('');
        if (customTags.includes(clean)) return;
        void saveCustomTags([...customTags, clean]);
      }
      async function saveQuickNote(event) {
        event.preventDefault();
        const textVal = noteText.trim();
        if (!textVal && !noteTags.length) return;
        setNoteBusy(true);
        setNotice(null);
        const signal = scope.current?.signal;
        try {
          const updated = await v2Request(path + '/quick-note', {
            method: 'POST',
            json: { version: version.current ?? detail.version, text: textVal, quickTags: noteTags, source: 'note' },
            signal,
          });
          if (signal?.aborted) return;
          if (Number.isSafeInteger(updated?.version)) version.current = updated.version;
          if (updated?.customer) setDetail(updated);
          setNoteText('');
          setNoteTags([]);
          setNotice({ text: '跟进速记已保存' });
          onChanged?.();
          if (!updated?.customer) await load(signal);
        } catch (failure) {
          if (!signal?.aborted) setNotice({ error: true, text: failure.message || '速记保存失败' });
        } finally {
          if (!signal?.aborted) setNoteBusy(false);
        }
      }

      const tagValueNode = hasAnyTag
        ? h('div', { className: 'sales-tag-pills' },
          ...productTags.map(t => h('span', { key: 'p:' + t, className: 'sales-tag-pill', 'data-kind': 'product' }, t)),
          ...customTags.map(t => h('span', { key: 'c:' + t, className: 'sales-tag-pill', 'data-kind': 'custom' }, t,
            editable && h('button', {
              type: 'button', className: 'sales-v2-chip-remove', 'aria-label': '移除自定义标签 ' + t, disabled: busy,
              onClick: () => void saveCustomTags(customTags.filter(item => item !== t)),
            }, '×'))),
          ...legacyTags.map((label, idx) => h('span', { key: 'l:' + idx, className: 'sales-tag-pill' }, label)))
        : '—';

      return h('section', { className: 'sales-v2-status', 'aria-label': '客户状态' },
        !editable && (detail.readOnly || card.readOnly) && h('div', { className: 'sales-readonly-bar', role: 'status' },
          h('span', null, '只读视角 · 仅支持查看客户档案与沟通记录')),
        h('div', { className: 'sales-actions' }, h('span', { className: 'sales-pill', 'data-tone': crmBucketTone[bucket.bucket] || '' },
          crmBuckets[bucket.bucket] || '待确认'), crmGradeLabel(card.grade?.grade), ...crmGradeMarks(card.grade), h('span', { className: 'sales-label' },
          [crmStages[card.stage], card.wecomAccountName, detail.evidenceCoverage === 'none' && '暂无聊天记录，判断仅供参考'].filter(Boolean).join(' · '))),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        ...suggestions.map(suggestion => h('section', { key: suggestion.type, className: 'sales-soft-card sales-ai-card', 'aria-label': 'AI 建议' },
          h('div', { className: 'sales-actions' }, pill(h(Fragment, null, glyph('sparkle', 12), 'AI 建议'), 'blue'),
            h('strong', null, suggestion.type === 'grade' ? 'AI 建议改为 ' + suggestion.grade + ' 级' : crmStages[suggestion.type] || '待确认')),
          (suggestion.reason || !suggestion.quote) && h('p', null, crmEndReasons[suggestion.reason] || suggestion.reason || '暂无判断依据'),
          suggestion.quote && caption('“' + suggestion.quote + '”', { className: 'sales-muted sales-ai-quote' }),
          suggestion.wakeAt && caption('建议唤醒日 · ' + suggestion.wakeAt),
          !suggestion.signature && caption('建议缺少签名，暂时无法确认。'),
          editable && h('div', { className: 'sales-actions' },
            button('采纳', { className: 'sales-button sales-primary', disabled: busy || !suggestion.signature, onClick: () => accept(suggestion) }),
            button('忽略', { disabled: busy || !suggestion.signature, onClick: () => dismiss(suggestion) })))),
        h('div', { className: 'sales-setting-list' },
          row('阶段', crmStages[card.stage] || card.stage, edit('stage', '改')),
          row('评级', (crmGrades[card.grade?.grade] || '待评估') + (card.grade?.decayed ? ' · 已降级' : ''), edit('grade', '改')),
          editable && !card.terminalType && /^[SABC]$/.test(card.grade.grade) && quietButton('确认等级不变', { disabled: busy,
            onClick: () => void run(() => write('crm/confirm-grade', {}), '已确认等级').catch(failure => setNotice({ error: true, text: failure.message })) }),
          row('待办分组', (crmBuckets[bucket.bucket] || '—') + ' · ' + (crmReasons[bucket.reason] || bucket.reason || '')),
          card.stage === 'sleeping' ? row('唤醒日', card.wakeAt || '未安排')
            : row('下次跟进日', card.nextFollowAt ? card.nextFollowAt + '（' + crmDue(card.nextFollowAt) + '）' : '未安排'),
          row('下一步', card.nextStep?.trim() || '未安排', edit('plan', '改')),
          row('标签', tagValueNode, edit('tags', '改')),
          editable && h('div', { className: 'sales-setting-row' },
            h('div', { className: 'sales-quick-note-row', style: { width: '100%' } },
              h('input', {
                type: 'text', value: tagInput, maxLength: 32, placeholder: '输入自定义标签并回车（如：价格敏感 / 暑假班）',
                'aria-label': '快速添加自定义标签', disabled: busy,
                onChange: event => setTagInput(event.target.value),
                onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); addInlineCustomTag(); } },
              }),
              quietButton('添加标签', { disabled: busy || !tagInput.trim(), onClick: () => addInlineCustomTag() })),
            tagSuggestions.length > 0 && h('div', { className: 'sales-quick-chips', style: { width: '100%' } },
              ...tagSuggestions.filter(t => !customTags.includes(t)).slice(0, 6).map(t => h('button', {
                key: t, type: 'button', className: 'sales-quick-chip', disabled: busy,
                onClick: () => addInlineCustomTag(t),
              }, '+ ' + t)))),
          card.terminalReason && row('结案原因', crmEndReasons[card.terminalReason] || crmLegacyEnd[card.terminalReason] || card.terminalReason),
          card.contactRestricted && row('联系许可', '限制联系')),
        blocked && editable && caption(blocked),
        editable && !editor && card.terminalType !== 'won' && h('div', { className: 'sales-actions' },
          button('登记成交', { className: 'sales-button sales-primary', disabled: busy, onClick: () => setEditor({ type: 'deal' }) })),
        editor && h(CrmEditor, { key: editor.type, type: editor.type, card, suggestion: editor.suggestion, busy,
          onSave: save, onCancel: () => setEditor(null) }),
        editable && h('form', { className: 'sales-quick-note-dock', onSubmit: saveQuickNote, 'aria-label': '30秒跟进速记' },
          h('div', { className: 'sales-quick-chips', role: 'group', 'aria-label': '常用跟进标签' },
            ...crmQuickNotePresets.map(tag => {
              const active = noteTags.includes(tag);
              return h('button', {
                key: tag, type: 'button', className: 'sales-quick-chip', 'aria-pressed': active, disabled: noteBusy,
                onClick: () => setNoteTags(list => active ? list.filter(x => x !== tag) : [...list, tag]),
              }, tag);
            })),
          h('div', { className: 'sales-quick-note-row' },
            h('input', {
              type: 'text', value: noteText, maxLength: 300, placeholder: '30 秒跟进速记（如：约了明晚 8 点家长回访）',
              'aria-label': '跟进速记内容', disabled: noteBusy,
              onChange: event => setNoteText(event.target.value),
            }),
            button(noteBusy ? '保存中…' : '记跟进', {
              type: 'submit', className: 'sales-button sales-primary',
              disabled: noteBusy || (!noteText.trim() && !noteTags.length),
            }))),
        h('details', { className: 'sales-disclosure', open: true }, h('summary', null, '最近动态'),
          (card.events || []).length ? h('ol', { className: 'sales-events' }, ...card.events.slice(0, 20).map((event, index) =>
            h('li', { key: event.at + ':' + index },
              h('div', { className: 'sales-event-head' },
                h('strong', null, (crmEventNames[event.type] || (/[\u3400-\u9fff]/.test(event.type) ? event.type : '客户动态')) +
                  (event.actor ? ' · ' + event.actor : '')),
                h('time', { className: 'sales-muted' }, crmStamp(event.at))),
              h('p', null, event.text || '未记录内容')))) : caption('暂无动态。')),
        /^WECOM-[a-f0-9]{24}$/.test(id) && h(CrmEvidence, { id }),
        h(CrmHandoff, { id, version: detail.version, won: editable && card.terminalType === 'won', onVersion: () => load() }));
    }

    // —— 电脑端：聊天记录（证据）、成交交接草稿、红线处置。接口与手机端相同，经 v2Request 调用 ——
    Object.assign(v2Messages, {
      NOT_WON: '请先确认客户已成交，再生成交接草稿。',
      FORBIDDEN_SCOPE: '当前账号无权处理这条记录。',
      ALREADY_RESOLVED: '这条告警已被处置，已刷新列表。',
      EVIDENCE_REVOKED: '对应证据已撤回或变更，已刷新列表。',
    });
    const redlineRules = { private_contact: '引导私下联系', private_payment: '引导向个人账户付款',
      illegal_promise: '绝对化或违规承诺', service_attitude: '辱骂或人身攻击' };
    const redlineRule = rule => Object.hasOwn(redlineRules, rule) ? redlineRules[rule] : rule;
    const hitLevel = level => level === 'block' ? '阻断' : level === 'warn' ? '提醒' : level;

    // 聊天记录：接口按时间倒序分页，界面按时间正序，「更早的记录」往前补；同一条消息只显示一次。
    const evidenceSources = { wecom_archive: '会话存档', screenshot_vlm: '截图识别', phone_asr: '电话转写' };
    const evidenceCoverageNote = { covered: '已接入企微会话存档。', partial: '只有截图或电话转写，记录可能不完整。',
      none: '还没有聊天记录。接入企微会话存档或上传确认截图后会出现在这里；粘贴的聊天只用于当次提问，不会保存。' };
    const evidenceTypes = { image: '[图片]', voice: '[语音]', video: '[视频]', file: '[文件]', link: '[链接]', emotion: '[表情]',
      location: '[位置]', card: '[名片]', miniprogram: '[小程序]' };
    const evidenceText = message => (typeof message?.content === 'string' && message.content.trim()) || evidenceTypes[message?.msgType] || '[消息]';
    function mergeEvidence(current, page) {
      const seen = new Set(current.messages.map(message => message.id));
      const older = (page.messages || []).filter(message => message?.id != null && !seen.has(message.id) && seen.add(message.id));
      const curRecs = Array.isArray(current.recordings) ? current.recordings : [];
      const seenRec = new Set(curRecs.map(r => r.recordingId));
      const addedRecs = (page.recordings || []).filter(r => r?.recordingId && !seenRec.has(r.recordingId) && seenRec.add(r.recordingId));
      return {
        messages: [...older.reverse(), ...current.messages],
        recordings: [...curRecs, ...addedRecs],
        nextCursor: page.nextCursor || null,
        coverage: current.loaded ? current.coverage : page.coverage || 'none',
        loaded: true,
      };
    }

    function CrmEvidence({ id }) {
      const [state, setState] = useState({ messages: [], recordings: [], nextCursor: null, coverage: null, loaded: false });
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const [preview, setPreview] = useState(null);
      const [audioUrls, setAudioUrls] = useState({});
      const scope = useRef(null);
      const blobs = useRef([]);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        return () => {
          controller.abort();
          for (const url of blobs.current) { try { URL.revokeObjectURL(url); } catch {} }
          blobs.current = [];
        };
      }, [id]);
      async function openImage(imageUrl) {
        setPreview({ loading: true, url: '', error: '' });
        try {
          const blob = await v2FetchBlob(imageUrl, { signal: scope.current?.signal });
          if (scope.current?.signal.aborted) return;
          const objUrl = URL.createObjectURL(blob);
          blobs.current.push(objUrl);
          setPreview({ loading: false, url: objUrl, error: '' });
        } catch (failure) {
          if (!scope.current?.signal.aborted) {
            setPreview({ loading: false, url: '', error: failure.code === 'MEDIA_EXPIRED' ? '原图已过 30 天留存期。' : failure.message });
          }
        }
      }
      function closePreview() {
        if (preview?.url) { try { URL.revokeObjectURL(preview.url); } catch {} }
        setPreview(null);
      }
      async function playRecording(rec) {
        if (!rec?.mediaUrl || audioUrls[rec.recordingId]?.url) return;
        setAudioUrls(cur => ({ ...cur, [rec.recordingId]: { loading: true } }));
        try {
          const blob = await v2FetchBlob(rec.mediaUrl, { signal: scope.current?.signal });
          if (scope.current?.signal.aborted) return;
          const objUrl = URL.createObjectURL(blob);
          blobs.current.push(objUrl);
          setAudioUrls(cur => ({ ...cur, [rec.recordingId]: { url: objUrl } }));
        } catch (failure) {
          if (!scope.current?.signal.aborted) {
            setAudioUrls(cur => ({ ...cur, [rec.recordingId]: { error: failure.message || '录音加载失败' } }));
          }
        }
      }
      async function load(current = state) {
        if (loading) return;
        const signal = scope.current?.signal;
        setLoading(true);
        setError('');
        try {
          const query = new URLSearchParams({ limit: '30', ...(current.loaded && current.nextCursor && { cursor: current.nextCursor }) });
          const page = await v2Request('/customers/' + encodeURIComponent(id) + '/evidence?' + query, { signal });
          if (!signal?.aborted) setState(mergeEvidence(current, page));
        } catch (failure) {
          if (signal?.aborted) return;
          // 客户已转交或不可见：连同已显示的聊天一起清掉，不能继续留着原文
          if (crmErrorAction(failure) === 'missing') {
            setState({ messages: [], recordings: [], nextCursor: null, coverage: null, loaded: true });
            setError('客户不存在或无权查看。');
          } else setError(failure.message);
        } finally {
          if (!signal?.aborted) setLoading(false);
        }
      }
      const recordings = state.recordings || [];
      return h('details', { className: 'sales-disclosure', onToggle: event => {
        if (event.currentTarget.open && !state.loaded) void load();
      } }, h('summary', null, '聊天记录（会话存档、截图、电话转写）'),
        state.coverage && caption(evidenceCoverageNote[state.coverage] || '', { className: state.coverage === 'partial' ? 'sales-warning' : 'sales-muted' }),
        recordings.length > 0 && h('div', { className: 'sales-v2-recordings' },
          h('strong', null, '通话录音（' + recordings.length + ' 条）'),
          ...recordings.map(rec => {
            const audio = audioUrls[rec.recordingId];
            const dur = Number.isFinite(rec.duration) ? Math.round(rec.duration) + ' 秒' : '';
            return h('div', { key: rec.recordingId, className: 'sales-v2-recording-row' },
              h('span', null, crmStamp(rec.occurredAt) + (dur ? ' · ' + dur : '')),
              audio?.url
                ? h('audio', { controls: true, autoPlay: true, src: audio.url, style: { height: '30px', maxWidth: '240px' } })
                : audio?.error
                  ? caption(audio.error, { className: 'sales-feedback', 'data-error': true })
                  : quietButton(audio?.loading ? '加载中…' : '播放录音', { disabled: Boolean(audio?.loading), onClick: () => void playRecording(rec) }));
          })),
        preview && h('div', { className: 'sales-soft-card sales-v2-lightbox', role: 'dialog', 'aria-label': '聊天截图原图' },
          h('div', { className: 'sales-actions', style: { justifyContent: 'space-between' } },
            h('strong', null, '截图原图'),
            quietButton('关闭原图', { onClick: closePreview })),
          preview.loading && caption('正在加载加密原图…'),
          preview.error && caption(preview.error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          preview.url && h('img', { src: preview.url, alt: '聊天截图原图', style: { maxWidth: '100%', maxHeight: '420px', borderRadius: '10px', objectFit: 'contain' } })),
        state.loaded && state.nextCursor && quietButton(loading ? '正在加载…' : '更早的记录', { disabled: loading, onClick: () => void load() }),
        state.messages.length ? h('ol', { className: 'sales-v2-evidence' }, ...state.messages.map(message =>
          h('li', { key: message.id, 'data-side': message.direction === 'incoming' ? 'customer' : message.direction === 'outgoing' ? 'sales' : 'unknown' },
            h('p', null, evidenceText(message)),
            h('small', null, crmStamp(message.occurredAt) + ' · ' + (evidenceSources[message.source] || '其他来源'),
              message.imageUrl && h('button', {
                type: 'button', className: 'sales-quiet', style: { marginLeft: '8px', fontSize: '11.5px', height: '22px', padding: '0 7px' },
                onClick: () => void openImage(message.imageUrl),
              }, '查看原图')))))
          : !state.loaded && !error && caption('正在读取聊天记录…'),
        error && h('div', { className: 'sales-actions' }, caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          quietButton('重试', { onClick: () => void load() })));
    }

    // 成交交接：历史版本 + 新建草稿（承诺逐条，红线命中按条标注；阻断项保存后单独提醒）。
    function markedPromises(body) {
      return body.promises.map((text, index) => {
        const hits = (body.redlineHits || []).filter(hit => hit.index === index);
        const level = hits.some(hit => hit.level === 'block') ? 'block' : hits.some(hit => hit.level === 'warn') ? 'warn' : '';
        return { number: index + 1, text, hits, level };
      });
    }
    function handoffInput(promises, notes) {
      if (promises.length > 20) throw new Error('最多可添加 20 条承诺。');
      const lines = promises.map((value, index) => {
        if (!value.trim()) throw new Error('请填写或移除第 ' + (index + 1) + ' 条空承诺。');
        if (v2Length(value) > 200) throw new Error('第 ' + (index + 1) + ' 条承诺超过 200 字。');
        return value.trim();
      });
      if (v2Length(notes) > 2000) throw new Error('备注不能超过 2000 字。');
      return { promises: lines, notes: notes.trim() };
    }

    function HandoffPacket({ packet, open, personId }) {
      const { body } = packet;
      const by = packet.createdByName?.trim() || (personId && personId === packet.createdBy ? '我' : '同事');
      return h('details', { className: 'sales-disclosure sales-v2-packet', open: open || undefined },
        h('summary', null, '版本 ' + packet.version + ' · ' + crmStamp(packet.createdAt) + ' · 提交人 ' + by + ' · ' +
          body.promises.length + ' 条承诺 · ' + body.redlineHits.length + ' 项红线命中'),
        caption(['客户 ' + (body.customerName || '未记录'), '负责人 ' + (body.owner?.name || body.owner?.id || '未记录'),
          '评级 ' + (crmGrades[body.grade?.grade] || '待评估') + (body.grade?.decayed ? '（已降级）' : ''),
          body.tags?.length ? '标签 ' + body.tags.map(tag => crmTagCaption(tag.kind) + ' · ' + tag.value).join('，') : ''].filter(Boolean).join(' · ')),
        h('strong', null, '成交记录'),
        body.deals.length ? h('ul', { className: 'sales-v2-refs' }, ...body.deals.map(deal => h('li', { key: deal.id },
          [deal.product || '未填写产品', deal.amount == null ? '金额未记录' : deal.amount + ' 元'].join(' · ')))) : caption('暂无已确认成交记录。'),
        h('strong', null, '承诺与红线'),
        body.promises.length ? h('ol', { className: 'sales-v2-promises' }, ...markedPromises(body).map(line =>
          h('li', { key: line.number, 'data-level': line.level || undefined }, line.text,
            ...line.hits.map((hit, index) => h('small', { key: index, 'data-level': hit.level }, hitLevel(hit.level) + ' · ' + redlineRule(hit.rule))))))
          : caption('无承诺。'),
        h('strong', null, '备注'), h('p', { className: 'sales-v2-text' }, body.notes || '无备注'));
    }

    function CrmHandoff({ id, version, won, personId, onVersion }) {
      const [packets, setPackets] = useState(null);
      const [promises, setPromises] = useState(['']);
      const [notes, setNotes] = useState('');
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      const [blocked, setBlocked] = useState(null);
      const [openId, setOpenId] = useState('');
      const pending = useRef(null);
      const scope = useRef(null);
      const path = '/customers/' + encodeURIComponent(id);
      async function history(signal = scope.current?.signal) {
        try {
          const result = await v2Request(path + '/handoffs', { signal });
          if (!signal?.aborted) setPackets(result.items);
        } catch (failure) {
          if (!signal?.aborted) setNotice({ error: true, text: '历史版本读取失败：' + failure.message });
        }
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        void history(controller.signal);
        return () => controller.abort();
      }, [id]);
      async function submit(event) {
        event.preventDefault();
        if (busy) return;
        let fields;
        try { fields = handoffInput(promises, notes); }
        catch (failure) { return setNotice({ error: true, text: failure.message }); }
        // 上次结果未确认时只能用原内容重试，沿用同一个幂等键，避免重复登记。
        if (pending.current && pending.current.fields !== JSON.stringify(fields)) {
          return setNotice({ error: true, text: '上次保存结果未确认，请用原内容重试。' });
        }
        pending.current ??= { key: crypto.randomUUID(), fields: JSON.stringify(fields) };
        const signal = scope.current.signal;
        setBusy(true);
        setNotice(null);
        setBlocked(null);
        try {
          const packet = await v2Request(path + '/handoffs', { method: 'POST', signal,
            json: { customerVersion: version, idempotencyKey: pending.current.key, ...fields } });
          if (signal.aborted) return;
          pending.current = null;
          setPromises(['']);
          setNotes('');
          setOpenId(packet.id);
          setPackets(list => [packet, ...(list || []).filter(item => item.id !== packet.id)]);
          setNotice({ text: '已保存版本 ' + packet.version + '。' });
          const blockedLines = markedPromises(packet.body).filter(line => line.level === 'block');
          if (blockedLines.length) setBlocked({ version: packet.version, lines: blockedLines });
          void history(signal);
        } catch (failure) {
          if (signal.aborted) return;
          if (failure.code === 'VERSION_CONFLICT') {
            pending.current = null;
            await onVersion?.();
            return setNotice({ error: true, text: '客户已更新，请确认后再提交。' });
          }
          if (failure.code === 'NOT_WON' || failure.code === 'DEAL_REQUIRED' || crmErrorAction(failure) === 'missing') pending.current = null;
          const uncertain = !failure.status || failure.status >= 500 || failure.code === 'INVALID_RESPONSE';
          if (!uncertain) pending.current = null;
          setNotice({ error: true, text: failure.message + (uncertain ? ' 请用原内容重试，以免重复登记。' : '') });
        } finally {
          if (!signal.aborted) setBusy(false);
        }
      }
      const ordered = [...(packets || [])].sort((a, b) => b.version - a.version);
      return h('details', { className: 'sales-disclosure', open: won || undefined }, h('summary', null, '成交交接'),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        blocked && h('section', { className: 'sales-soft-card sales-v2-blocked', role: 'alert' },
          h('strong', null, '版本 ' + blocked.version + ' 已保存，以下承诺命中阻断规则'),
          h('ul', null, ...blocked.lines.map(line => h('li', { key: line.number }, '第 ' + line.number + ' 条 · ' + line.text + '（' +
            line.hits.filter(hit => hit.level === 'block').map(hit => redlineRule(hit.rule)).join('、') + '）'))),
          quietButton('知道了', { onClick: () => setBlocked(null) })),
        packets === null ? caption('正在读取交接版本…') : ordered.length
          ? h('div', { className: 'sales-v2-answer' }, ...ordered.map(packet => h(HandoffPacket, { key: packet.id, packet, open: packet.id === openId, personId })))
          : caption('暂无交接版本。'),
        won ? h('form', { className: 'sales-soft-card sales-form', onSubmit: submit, 'aria-label': '新建交接草稿' },
          h('strong', null, '新建交接草稿'),
          caption('写下对客户的承诺，保存时会按红线规则逐条核对。'),
          ...promises.map((value, index) => h('div', { key: index, className: 'sales-v2-promise-row' },
            h('label', null, '承诺 ' + (index + 1), h('textarea', { rows: 2, value, disabled: busy || Boolean(pending.current),
              onChange: event => setPromises(list => list.map((item, at) => at === index ? event.target.value : item)) }),
            h('small', { className: v2Length(value) > 200 ? 'sales-warning' : 'sales-muted' }, v2Length(value) + '/200 字')),
            quietButton('移除', { disabled: busy || Boolean(pending.current), 'aria-label': '移除承诺 ' + (index + 1),
              onClick: () => setPromises(list => list.filter((_, at) => at !== index)) }))),
          h('div', null, quietButton('添加承诺', { disabled: busy || promises.length >= 20 || Boolean(pending.current),
            onClick: () => setPromises(list => [...list, '']) }), h('small', { className: 'sales-muted' }, ' ' + promises.length + '/20 条')),
          h('label', null, '备注', h('textarea', { rows: 3, value: notes, disabled: busy || Boolean(pending.current), onChange: event => setNotes(event.target.value) }),
            h('small', { className: v2Length(notes) > 2000 ? 'sales-warning' : 'sales-muted' }, v2Length(notes) + '/2000 字')),
          h('div', { className: 'sales-actions' }, button(busy ? '保存中…' : pending.current ? '用原内容重试' : '保存交接草稿',
            { type: 'submit', className: 'sales-button sales-primary', disabled: busy })))
          : caption('仅已成交客户可生成交接。'));
    }

    // 红线处置：按状态查看告警，待处置的可以确认违规、标记已整改或误报忽略。需要质检复核权限。
    const redlineStatuses = { open: '待处置', confirmed: '已确认违规', remediated: '已整改', dismissed: '误报忽略' };
    const redlineActions = { confirm: '确认违规', remediate: '标记已整改', dismiss: '误报忽略' };
    const redlineResults = { confirm: '确认违规', remediate: '已整改', dismiss: '误报忽略' };
    const redlineLevel = level => level === 'P0' ? { label: 'P0 阻断', tone: 'red' } : level === 'P1' ? { label: 'P1 提醒', tone: 'orange' }
      : { label: level || '提醒', tone: '' };
    const redlineCategory = (category, reason) => {
      const mapped = category ? redlineRule(category) : '';
      return mapped && mapped !== category ? mapped : reason?.trim() || mapped || '红线告警';
    };
    function redlinePayload(alert, action, note = '') {
      if (!Number.isSafeInteger(alert?.version) || alert.version < 1) throw new Error('告警版本缺失，请刷新后重试。');
      if (!Number.isSafeInteger(alert.evidenceVersion) || alert.evidenceVersion < 1) throw new Error('证据版本缺失，请刷新后重试。');
      if (!Object.hasOwn(redlineActions, action)) throw new Error('请选择有效的处置动作。');
      const trimmed = typeof note === 'string' ? note.trim() : '';
      if (v2Length(trimmed) > 500) throw new Error('处置备注不能超过 500 字。');
      return { expectedVersion: alert.version, expectedEvidenceVersion: alert.evidenceVersion, action, note: trimmed };
    }
    const redlineSort = alerts => (Array.isArray(alerts) ? alerts : []).map((alert, index) => ({ alert, index }))
      .sort((a, b) => (({ P0: 0, P1: 1 })[a.alert.level] ?? 2) - (({ P0: 0, P1: 1 })[b.alert.level] ?? 2) ||
        String(b.alert.createdAt || '').localeCompare(String(a.alert.createdAt || '')) || a.index - b.index).map(entry => entry.alert);

    function RedlineBoard({ onCustomer }) {
      const [status, setStatus] = useState('open');
      const [alerts, setAlerts] = useState(null);
      const [error, setError] = useState('');
      const [forbidden, setForbidden] = useState('');
      const [acting, setActing] = useState(null);
      const [note, setNote] = useState('');
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      const cycle = useRef(null);
      async function load(next = status) {
        cycle.current?.abort();
        const controller = new AbortController();
        cycle.current = controller;
        setAlerts(null);
        setError('');
        try {
          const result = await v2Request('/redline/alerts?' + new URLSearchParams({ status: next, limit: '200' }), { signal: controller.signal });
          if (!controller.signal.aborted) setAlerts(redlineSort(result));
        } catch (failure) {
          if (controller.signal.aborted) return;
          if (failure.status === 403) setForbidden(failure.code === 'FORBIDDEN_SCOPE' || !failure.code ? '当前账号未开通质检复核权限，请联系管理员。' : failure.message);
          else setError(failure.message);
        }
      }
      useEffect(() => { void load(status); return () => cycle.current?.abort(); }, [status]);
      async function resolve(event) {
        event.preventDefault();
        if (busy || !acting) return;
        let payload;
        try { payload = redlinePayload(acting.alert, acting.action, note); }
        catch (failure) { return setNotice({ error: true, text: failure.message }); }
        setBusy(true);
        setNotice(null);
        try {
          await v2Request('/redline/alerts/' + encodeURIComponent(acting.alert.id) + '/resolve', { method: 'POST', json: payload });
          setNotice({ text: '已完成处置：' + redlineActions[acting.action] });
          setActing(null);
          setNote('');
          void load();
        } catch (failure) {
          if (failure.status === 403 && failure.code === 'FORBIDDEN_SCOPE') { setActing(null); setForbidden(failure.message); return; }
          if (failure.status === 404 || (failure.status === 409 && ['VERSION_CONFLICT', 'ALREADY_RESOLVED', 'EVIDENCE_REVOKED'].includes(failure.code))) {
            setActing(null);
            setNotice({ error: true, text: failure.status === 404 ? '找不到该红线告警，已刷新列表。' : failure.code === 'VERSION_CONFLICT'
              ? '告警版本已更新，已刷新列表。' : failure.message });
            void load();
            return;
          }
          setNotice({ error: true, text: failure.message });
        } finally { setBusy(false); }
      }
      if (forbidden) return h('section', { className: 'sales-section' }, h('h3', null, '暂无红线处置权限'), caption(forbidden));
      return h(Fragment, null,
        h('div', { className: 'sales-toolbar' },
          h('div', { className: 'sales-chips', role: 'group', 'aria-label': '处置状态' },
            ...Object.entries(redlineStatuses).map(([key, label]) => h('button', { key, type: 'button', className: 'sales-chip',
              'aria-pressed': status === key, onClick: () => { setActing(null); setNotice(null); setStatus(key); } }, label))),
          quietButton('刷新', { disabled: alerts === null && !error, onClick: () => void load() })),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        error && h('div', { className: 'sales-actions' }, caption('读取红线告警失败：' + error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          quietButton('重试', { onClick: () => void load() })),
        alerts === null ? !error && caption('正在读取红线告警…', { role: 'status' }) : !alerts.length
          ? h('p', { className: 'sales-empty' }, status === 'open' ? '当前没有待处置的红线告警。' : '当前状态暂无红线记录。')
          : h('div', { className: 'sales-v2-answer' }, ...alerts.map(alert => {
            const level = redlineLevel(alert.level);
            const category = redlineCategory(alert.category, alert.reason);
            const facts = [alert.reason && alert.reason !== category && '命中说明 · ' + alert.reason,
              '负责销售 · ' + (alert.ownerName || (alert.ownerId ? '已离开团队的同事' : '未指定')),
              alert.status !== 'open' && '处置结果 · ' + (redlineResults[alert.resolvedAction] || redlineStatuses[alert.status] || alert.status),
              alert.status !== 'open' && '处置人 · ' + (alert.resolvedByName || (alert.resolvedBy ? '已离开团队的同事' : '—')) + ' · ' + crmStamp(alert.resolvedAt),
              alert.resolvedNote?.trim() && '处置备注 · ' + alert.resolvedNote.trim()].filter(Boolean);
            const open = acting?.alert.id === alert.id;
            return h('article', { key: alert.id, className: 'sales-soft-card sales-v2-redline', 'data-level': alert.level },
              h('div', { className: 'sales-actions' }, h('span', { className: 'sales-pill', 'data-tone': level.tone }, level.label),
                h('strong', null, category), h('small', { className: 'sales-muted' }, crmStamp(alert.createdAt))),
              h('blockquote', null, alert.quoteRedacted || '（无摘录）'),
              ...facts.map(text => caption(text, { key: text })),
              alert.customerId && h('div', { className: 'sales-actions' }, caption('关联客户 · ' + alert.customerId),
                onCustomer && quietButton('查看客户', { onClick: () => onCustomer(alert.customerId) })),
              alert.status === 'open' && !open && h('div', { className: 'sales-actions' },
                ...Object.entries(redlineActions).map(([action, label]) => button(label, { key: action,
                  className: action === 'confirm' ? 'sales-button sales-primary' : 'sales-button',
                  onClick: () => { setActing({ alert, action }); setNote(''); setNotice(null); } }))),
              open && h('form', { className: 'sales-form', onSubmit: resolve, 'aria-label': redlineActions[acting.action] },
                h('label', null, '处置备注（选填）', h('textarea', { rows: 2, value: note, disabled: busy,
                  placeholder: acting.action === 'dismiss' ? '说明误报原因（如上下文为合规声明）' : acting.action === 'remediate'
                    ? '说明已采取的整改措施' : '记录核查结论与跟进要求', onChange: event => setNote(event.target.value) }),
                h('small', { className: v2Length(note) > 500 ? 'sales-warning' : 'sales-muted' }, v2Length(note) + '/500 字')),
                h('div', { className: 'sales-actions' },
                  button(busy ? '提交中…' : '提交' + redlineActions[acting.action], { type: 'submit', className: 'sales-button sales-primary', disabled: busy }),
                  button('取消', { disabled: busy, onClick: () => setActing(null) }))));
          })));
    }

    function evidenceList(items, label) {
      return h('ol', { className: 'sales-grade-evidence', 'aria-label': label },
        ...items.map(item => h('li', { key: item.label + item.ref },
          caption([item.label, item.source, item.from, item.at && when(item.at), item.ref].filter(Boolean).join(' · ')),
          h('span', null, item.text))));
    }

    function GradeAssessment({ lead, role, onAdopt }) {
      const [data, setData] = useState(null);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      useEffect(() => {
        const request = new AbortController();
        setData(null);
        setError('');
        dailyRequest(role, null, request.signal, 'grade-suggestion', lead.id).then(setData).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        return () => request.abort();
      }, [role, lead.id, lead.chatFacts?.version ?? lead.profile?.chatsUpdatedAt, lead.events]);

      async function generate() {
        setLoading(true);
        setError('');
        try {
          setData(await dailyRequest(role, { action: 'grade-suggest', id: lead.id }));
        } catch (error) {
          setError(error.message);
        } finally {
          setLoading(false);
        }
      }

      const suggestion = data?.suggestion;
      return h('section', { className: 'sales-grade-assessment', 'aria-label': 'AI 分级建议' },
        h('div', { className: 'sales-grade-assessment-head' },
          suggestion ? h('div', { className: 'sales-person' },
            h('strong', null, 'AI 建议'), gradeLabel(suggestion.grade),
            caption(suggestion.reason))
            : caption(data?.stale ? '分级标准或依据有更新，请重新初评。' : '根据企微聊天和有效跟进给出分级建议。'),
          !suggestion && button(loading ? 'AI 正在初评…' : 'AI初评', {
            disabled: loading,
            onClick: () => void generate(),
          })),
        error && caption(error, { role: 'alert' }),
        suggestion && h(Fragment, null,
          caption('依据 ' + data.messageCount + ' 条企微聊天' + (data.followupCount ? '、' + data.followupCount + ' 条有效跟进' : '')),
          suggestion.evidence.length ? evidenceList(suggestion.evidence, '定级依据') : caption('现有记录还不足以确认具体需求。'),
          suggestion.missing.length > 0 && caption('待确认 · ' + suggestion.missing.join('、')),
          suggestion.nextAction && caption('建议下一步 · ' + suggestion.nextAction),
          suggestion.grade && onAdopt && h('div', { className: 'sales-actions' },
            button('采用建议', { onClick: () => onAdopt(suggestion) }),
            caption('填入下方等级，保存后生效。'))));
    }

    function DailyCustomerActions({ lead, role, busy, onSubmit, gradingReady, canEdit, suggestedStep, timezone }) {
      const scoped = Boolean(lead.purchaseRating);
      const savedGrade = lead.autoGradeEnabled ? lead.gradeLocked ? lead.manualGrade || '__clear' : '__auto' : lead.grade || '';
      const [chosenGrade, setChosenGrade] = useState(savedGrade);
      const [cReason, setCReason] = useState(lead.cReason || '');
      const [adoptedAt, setAdoptedAt] = useState('');
      const history = (lead.events || []).filter(event => event.type === 'grade');
      useEffect(() => {
        setChosenGrade(savedGrade);
        setCReason(lead.cReason || '');
        setAdoptedAt('');
      }, [savedGrade, lead.cReason, history[0]?.at]);
      const submit = (event, name) => onSubmit(event, name);
      const option = (value, label = value) => h('option', { key: value, value }, label);
      const label = (name, field) => h('label', null, name, field);
      const primary = text => button(text, { type: 'submit', disabled: busy, className: 'sales-button sales-primary' });
      return h('section', { className: 'sales-section sales-daily-customer', 'aria-label': '分级和下一步' },
        h('div', { className: 'sales-person' }, h('h3', null, '分级和下一步'), gradeLabel(displayGrade(lead)),
          lead.gradeSource && caption(lead.gradeSource + '评级'),
          displayGrade(lead) === 'C' && lead.cReason && caption(lead.cReason)),
        lead.automaticGrade && h('div', { className: 'sales-grade-evidence' },
          caption(lead.automaticGrade.reason),
          evidenceList(lead.automaticGrade.evidence, '系统评级依据')),
        scoped && caption('等级和依据在「画像」页最上面。'),
        gradingReady && !scoped && !lead.autoGradeEnabled && h(GradeAssessment, { lead, role, onAdopt: canEdit ? suggestion => {
          setChosenGrade(suggestion.grade);
          setCReason(suggestion.grade === 'C' ? suggestion.reason : '');
          setAdoptedAt(suggestion.at);
        } : undefined }),
        canEdit && h('form', { className: 'sales-form', onSubmit: event => submit(event, 'plan') },
          adoptedAt && h('input', { name: 'adoptedAt', type: 'hidden', value: adoptedAt }),
          h('div', { className: 'sales-daily-plan' },
            !scoped && label('客户分级', h('select', { name: 'grade', value: chosenGrade, onChange: event => {
              setChosenGrade(event.target.value);
              setAdoptedAt('');
            } },
              ...(lead.autoGradeEnabled
                ? [option('__auto', '跟随系统评级'), option('__clear', '人工清空评级')]
                : [option('', '待分级')]), ...['S', 'A', 'B', 'C'].map(item => option(item, item + ' 级')))),
            lead.queueStatus !== 'closed' &&
              label('计划跟进日期', h('input', { name: 'nextAt', type: 'date', defaultValue: lead.nextAt || '' }))),
          lead.queueStatus !== 'closed' &&
            label('下一步跟进', h('input', { key: suggestedStep || 'saved', name: 'nextStep', type: 'text', maxLength: 240, defaultValue: suggestedStep || lead.nextStep || '' })),
          lead.purchaseRating?.canProactiveOutreach === false && caption('提示：该客户有联系偏好或受限记录，排期前请核对联系限制。'),
          label('联系限制', h('input', { name: 'contactRestriction', type: 'text', maxLength: 240, defaultValue: lead.contactRestriction || '' })),
          label('客户备注', h('textarea', { name: 'note', maxLength: 500, defaultValue: lead.note || '' })),
          !scoped && chosenGrade === 'C' && label('C 级原因', h('select', { name: 'cReason', value: cReason, onChange: event => {
            setCReason(event.target.value);
            setAdoptedAt('');
          } }, option('', '请选择原因'), option('待了解'), option('暂无意向'))),
          !scoped && (chosenGrade !== savedGrade || adoptedAt || (chosenGrade === 'C' && cReason !== (lead.cReason || ''))) &&
            label('分级理由（选填）', h('input', { name: 'gradeReason', type: 'text', maxLength: 200 })),
          h('div', null, primary(scoped ? '保存跟进计划' : '保存分级和计划'))),
        history.length > 0 && h('details', { className: 'sales-daily-form-details' },
          h('summary', null, '分级历史（' + history.length + '）'),
          ...history.map((event, index) => h('div', { className: 'sales-grade-history', key: event.at + ':' + index },
            h('strong', null, event.fromGrade === event.toGrade ? '确认 ' + (event.toGrade || '待分级')
              : (event.fromGrade || '待分级') + ' → ' + (event.toGrade || '待分级')),
            caption([event.actor, when(event.at), event.decision === 'adopted' ? '采用 AI 建议' : event.decision === 'manual' ? '人工确认' : '',
              event.rulesVersion === 'private-domain-2026-10-16' ? '私域标准 2026-10-16' : ''].filter(Boolean).join(' · ')),
            event.cReason && caption('C 级原因 · ' + event.cReason),
            event.gradeReason && caption('人工理由 · ' + event.gradeReason),
            event.suggestedGrade && caption('当时 AI 建议 · ' + event.suggestedGrade + ' 级' + (event.suggestedReason ? ' · ' + event.suggestedReason : '')),
            event.confirmedNextStep && caption('当时计划 · ' + [event.confirmedNextStep, event.confirmedNextAt].filter(Boolean).join(' · ')),
            event.evidence?.length > 0 && evidenceList(event.evidence, '定级依据')))),
        canEdit && h('details', { className: 'sales-daily-form-details' }, h('summary', null, '补录一条跟进'),
          h('form', { className: 'sales-form', onSubmit: event => submit(event, 'backfill') },
            h('div', { className: 'sales-daily-plan' },
              label('实际发生时间（业务时间）', h('input', { name: 'occurredAt', type: 'datetime-local', defaultValue: businessTimeInput(timezone), required: true })),
              label('沟通渠道', h('select', { name: 'channel', defaultValue: '企微' }, ...['企微', '电话', '其他'].map(item => option(item))))),
            label('补录沟通结果', h('textarea', { name: 'note', maxLength: 500, required: true })),
            h('div', null, primary('保存补录')))));
    }

    const recordingStates = { queued: '排队中', running: '转写中', ready: '已转写', failed: '转写失败', revoked: '已撤销' };

    function CustomerRecordings({ leadId, timezone }) {
      const [data, setData] = useState(null);
      const [detail, setDetail] = useState(null);
      const [editing, setEditing] = useState('');
      const [busy, setBusy] = useState(false);
      const [feedback, setFeedback] = useState(null);
      const controller = useRef(null);
      const params = id => new URLSearchParams({ customerId: leadId, ...(id && { recordingId: id }) });
      const fetchList = signal => salesApi('recordings?' + params(), null, signal);
      useEffect(() => {
        const scope = new AbortController();
        controller.current = scope;
        let timer;
        async function poll() {
          try { setData(await fetchList(scope.signal)); }
          catch (error) {
            if (!scope.signal.aborted) {
              if ([401, 403, 404].includes(error.status)) { setData(null); setDetail(null); setEditing(''); }
              setFeedback({ error: true, text: error.message });
            }
          }
          if (!scope.signal.aborted) timer = setTimeout(poll, 3500);
        }
        void poll();
        return () => { scope.abort(); clearTimeout(timer); };
      }, [leadId]);
      const perform = async operation => {
        const signal = controller.current.signal;
        setBusy(true);
        setFeedback(null);
        try { await operation(signal); }
        catch (error) { if (!signal.aborted) setFeedback({ error: true, text: error.message }); }
        finally { if (!signal.aborted) setBusy(false); }
      };
      const changed = async signal => {
        setData(await fetchList(signal));
        document.dispatchEvent(new Event('sales-recordings-changed'));
      };
      const upload = event => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        const file = fields.get('file');
        if (!file?.size || file.size > 50 * 1024 * 1024) {
          setFeedback({ error: true, text: '请选择一份不超过 50 MiB 的音频文件' });
          return;
        }
        void perform(async signal => {
          const query = params();
          query.set('extension', file.name.split('.').at(-1).toLowerCase());
          query.set('occurredAt', fields.get('occurredAt') + '+08:00');
          if (fields.get('callId')) query.set('callId', fields.get('callId'));
          const response = await fetch(teamApi + 'recordings-upload?' + query, {
            method: 'POST', body: file, signal,
            headers: { 'content-type': 'application/octet-stream', 'x-sales-recording-metadata': encodeURIComponent(JSON.stringify({
              note: fields.get('note'), participants: fields.get('participants'),
            })) },
          });
          checkSession(response);
          const result = await response.json().catch(() => null);
          if (!response.ok) throw new Error(result?.error || (response.status === 413 ? '录音文件超过服务器限制（最大 50 MiB）' : '录音上传失败（HTTP ' + response.status + '）'));
          if (!result) throw new Error('录音上传返回异常，请刷新重试');
          form.reset();
          setFeedback({ text: result.duplicate ? '这份录音已导入' : '录音已上传，等待转写' });
          await changed(signal);
        });
      };
      const openTranscript = row => perform(async signal => {
        const result = await salesApi('recordings?' + params(row.id), null, signal);
        setEditing('');
        setDetail(result.recording);
      });
      const write = (row, action, values = {}) => perform(async signal => {
        const result = await salesApi('recordings?' + params(row.id), { action, version: row.transcriptVersion, ...values }, signal);
        setEditing('');
        setDetail(action === 'correct' ? result.recording : null);
        setFeedback({ text: { correct: '转写已修订，相关分析与纪要待更新', retry: '已重新排队', revoke: '已撤销录音，相关分析与纪要待更新' }[action] });
        await changed(signal);
      });
      const correct = event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const segments = detail.transcript.segments.map((part, index) => ({
          ...part, text: form.get('text-' + index), speaker: form.get('speaker-' + index),
        }));
        void write(detail, 'correct', { segments });
      };
      return h('section', { className: 'sales-soft-card sales-recordings', 'aria-label': '电话录音' },
        h('h3', { className: 'sales-card-title' }, h('span', { className: 'sales-row-icon', 'data-tone': 'indigo', 'aria-hidden': true }, glyph('mic', 13)), '电话录音'),
        data?.asrConfigured === false && caption('提示：云端尚未配置硅基流动语音转写密钥（DSH_SALES_ASR_API_KEY），录音可先上传保存，配置后点「重新转写」即可自动转文字。'),
        data?.canUpload && h('form', { className: 'sales-form', onSubmit: upload },
          h('label', null, '录音文件', h('input', { name: 'file', type: 'file', accept: '.mp3,.wav,.m4a,.ogg,.aac,.amr', required: true })),
          h('label', null, '实际通话时间（UTC+8）', h('input', { name: 'occurredAt', type: 'datetime-local', defaultValue: businessTimeInput(timezone), required: true })),
          data.manualCalls.length > 0 && h('label', null, '关联已有电话补录', h('select', { name: 'callId' },
            h('option', { value: '' }, '按通话时间核对'),
            ...data.manualCalls.map(row => h('option', { key: row.id, value: row.id },
              when(row.occurredAt) + ' · ' + row.text.slice(0, 60))))),
          h('label', null, '参与人（选填，以逗号分隔）', h('input', { name: 'participants', maxLength: 240 })),
          h('label', null, '备注（选填）', h('textarea', { name: 'note', maxLength: 500, rows: 2 })),
          button(busy ? '处理中…' : '上传录音', { type: 'submit', disabled: busy })),
        feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status' }),
        !data && !feedback && caption('正在读取电话录音…'),
        data && (data.recordings.length ? h('ol', { className: 'sales-events' }, ...data.recordings.map(row => {
          const media = row.mediaRef;
          const current = detail?.id === row.id && detail.transcriptVersion === row.transcriptVersion;
          return h('li', { key: row.id, 'data-revoked': Boolean(row.revokedAt), 'data-recording-state': row.state },
            h('strong', null, when(row.occurredAt) + ' · ' + recordingStates[row.state]),
            row.note && h('p', null, row.note),
            row.issue && caption(row.issue, { role: 'status' }),
            !row.revokedAt && h(Fragment, null,
              h('audio', { src: media, controls: true, preload: 'none', 'aria-label': '播放电话录音' }),
              h('div', { className: 'sales-actions' },
                h('a', { href: media + '&download=1' }, '下载录音'),
                row.state === 'ready' && button(current ? '收起原文' : '查看转写原文', {
                  disabled: busy, onClick: () => current ? (setDetail(null), setEditing('')) : openTranscript(row),
                }),
                data.canEdit && row.state === 'failed' && button('重试转写', { disabled: busy, onClick: () => write(row, 'retry') }),
                data.canEdit && button('撤销录音', { disabled: busy, onClick: () => setEditing('revoke:' + row.id) })),
              editing === 'revoke:' + row.id && h('form', { className: 'sales-form', onSubmit: event => {
                event.preventDefault();
                void write(row, 'revoke', { reason: new FormData(event.currentTarget).get('reason') });
              } },
              h('label', null, '撤销原因', h('input', { name: 'reason', required: true, maxLength: 500 })),
              button('确认撤销', { type: 'submit', disabled: busy }),
              button('取消', { onClick: () => setEditing('') })),
              current && detail.transcript && h(Fragment, null,
                caption('转写版本 ' + row.transcriptVersion),
                editing === 'correct' ? h('form', { className: 'sales-form', onSubmit: correct },
                  ...detail.transcript.segments.map((part, index) => h('div', { key: index },
                    h('label', null, part.startSec + '–' + part.endSec + ' 秒 · 说话人',
                      h('input', { name: 'speaker-' + index, defaultValue: part.speaker, maxLength: 80 })),
                    h('label', null, '转写文本', h('textarea', { name: 'text-' + index, defaultValue: part.text, required: true, rows: 2 })))),
                  button('保存纠错并重新分析', { type: 'submit', disabled: busy }),
                  button('取消', { onClick: () => setEditing('') })) :
                  h(Fragment, null, ...detail.transcript.segments.map((part, index) =>
                    h('p', { key: index }, part.startSec + '–' + part.endSec + ' 秒 · ' + part.speaker + ' · ' + part.text)),
                  data.canEdit && button('纠错', { disabled: busy, onClick: () => setEditing('correct') })))));
        })) : caption('暂无导入的电话录音。')));
    }

    const detailChatReads = new Map();
    function readDetailChat(id, version) {
      const key = JSON.stringify([id, version]);
      if (!detailChatReads.has(key)) {
        const query = new URLSearchParams({ lead: id, mode: 'single' });
        detailChatReads.set(key, salesApi('chat?' + query, null, AbortSignal.timeout(15000))
          .finally(() => detailChatReads.delete(key)));
      }
      return detailChatReads.get(key);
    }

    function CustomerDetail({ lead, agents, dailyAgents, role, busy, onSubmit, onRevokeBackfill, gradingReady,
      readOnly, onMasterUpload, masterReceipt, initialPanel = 'overview', onClose, feedback, onOpenChat, phoneUnavailable, timezone, onDealSaved, onCrmChanged }) {
      const [panel, setPanel] = useState(initialPanel);
      useEffect(() => setPanel(initialPanel), [initialPanel, lead?.id]);
      const [editor, setEditor] = useState('');
      const [replyGeneration, setReplyGeneration] = useState(false);
      const [confirmBackfill, setConfirmBackfill] = useState('');
      const [chat, setChat] = useState(null);
      const [dossier, setDossier] = useState(null);
      const [followDate, setFollowDate] = useState(lead?.nextAt || '');
      // 补记草稿放在详情这一层：切到别的分区再回来，已写的内容还在；保存成功（出现新记录）后清空
      const [followDraft, setFollowDraft] = useState({});
      // AI 军师打开过就一直挂着（切走时只隐藏）：已生成或正在生成的回答不会因为切分区丢掉，额度也不白扣
      const [coachMounted, setCoachMounted] = useState(false);
      useEffect(() => { if (panel === 'coach') setCoachMounted(true); }, [panel]);
      useEffect(() => setCoachMounted(false), [lead?.id]);
      const [followIssue, setFollowIssue] = useState('');
      const latestEventId = lead?.events?.[0]?.id || '';
      useEffect(() => { setFollowDraft({}); setFollowIssue(''); }, [lead?.id, latestEventId]);
      const draftField = name => ({ defaultValue: followDraft[name] ?? '', onInput: event => {
        const { value } = event.target;
        setFollowDraft(current => ({ ...current, [name]: value }));
        setFollowIssue('');
      } });
      const [chatError, setChatError] = useState('');
      const [chatRefresh, setChatRefresh] = useState(0);
      const chatVersion = lead?.chatFacts?.version ?? lead?.profile?.chatsUpdatedAt;
      const planEditor = useRef(null);
      useEffect(() => { if (editor) planEditor.current?.scrollIntoView({ block: 'nearest' }); }, [editor]);
      useEffect(() => setFollowDate(lead?.nextAt || ''), [lead?.nextAt]);
      useEffect(() => {
        if (!teamMode || !lead) return;
        let active = true;
        setChatError('');
        readDetailChat(lead.id, chatVersion).then(result => {
          if (active && result.active?.id === lead.id) setChat(result.active);
        }, failure => { if (active) setChatError(failure.message); });
        return () => { active = false; };
      }, [lead?.id, chatVersion, chatRefresh]);
      if (!lead) return caption('请选择客户。');
      const assignable = !readOnly && !lead.owner && role === 'manager';
      const canFollow = lead.capabilities?.edit === true;
      const events = lead.events || [];
      const followups = events.filter(event => event.type === 'follow' && !event.revokedAt);
      const recentChats = chat?.messages ?? recentChatsFor(lead);
      const portrait = chat?.id === lead.id ? chat?.portraitHistory?.[0] : null;
      const item = chat?.purchaseRating?.active;
      const advice = (chat?.purchaseRating ? item?.candidate?.nextAction : '') || portrait?.approach;
      const evidence = chat?.messages?.filter(message => portrait?.evidence?.includes(message.id)) || [];
      const fields = (dossier?.id === lead.id ? dossier.fields : chat?.id === lead.id ? chat?.dossier?.fields : null) || {};
      const card = portrait?.portrait?.card || null;
      const value = key => {
        const field = (key === 'needs' || key === 'budget') && chat?.purchaseRating?.items.length ? item?.fields[key] : fields[key];
        return field?.state === 'cleared' ? '已手动清空' : field?.value || (field?.candidates?.length ? '有几个说法，待确认' : '还不知道');
      };
      const aiValue = (key, guess) => {
        const known = value(key);
        return known !== '还不知道' || !guess ? known : h(Fragment, null, guess, h('span', { className: 'sales-ai-mark', title: 'AI 从聊天里看出来的，还没人工确认' }, 'AI'));
      };
      const legacyGrade = chat?.purchaseRating?.legacy && !chat.purchaseRating.legacy.cleared ? chat.purchaseRating.legacy.grade : '';
      const shownGrade = displayGrade(lead) || item?.effective?.grade || legacyGrade || '';
      const customerStatus = customerState(lead);
      const note = (lead.note || '').trim();
      const showNote = note && !/^企微新增(?:测试)?客户，等待接待人记录首联。?$/.test(note);
      const setPlan = () => setEditor('suggestion');
      const openReply = generate => { setReplyGeneration(generate); setPanel('reply'); };
      // AI 军师走 V2 销售接口，只对自己能跟进的客户开放（与手机端同一权限）。
      const coachAvailable = teamMode && Boolean(lead.owner) && canFollow;
      const nav = [['overview', '概览'], ...(teamMode ? [['status', '客户状态']] : []), ['chat', '聊天记录'], ['reply', '回复草稿'], ...(coachAvailable ? [['coach', 'AI 军师']] : []),
        ['follow', '跟进记录'], ...(teamMode && lead.owner ? [['phone', '电话录音']] : [])];
      const setting = (label, hint, content, action, icon = '', tone = '') => h('div', { className: 'sales-setting-row', key: label },
        h('div', { className: 'sales-setting-label' }, icon && h('span', { className: 'sales-row-icon', 'data-tone': tone, 'aria-hidden': true }, glyph(icon, 13)),
          h('span', { className: 'sales-setting-copy' }, label, hint && h('small', null, hint))),
        h('div', { className: 'sales-detail-value' }, typeof content === 'string' ? quietValue(content) : content, action));
      const followForm = (phone = false) => assignable ? h('form', { className: 'sales-submit', onSubmit: e => onSubmit(e, 'assign') },
        h('select', { name: 'owner', 'aria-label': '跟进人', defaultValue: '', required: true },
          h('option', { value: '' }, '选择跟进人'),
          ...agents.map(agent => h('option', { key: agent.id, value: agent.id }, agent.name))),
        button('确认分派', { type: 'submit', disabled: busy, className: 'sales-button sales-primary' }))
        : canFollow ? h('form', { className: 'sales-form', onSubmit: e => { setFollowIssue(''); onSubmit(e, phone && teamMode ? 'backfill' : 'follow'); },
          // 浏览器的必填气泡在弹窗里常被挡住：没填的项在保存按钮下面写明
          onInvalidCapture: event => {
            const label = event.target.closest('label')?.firstChild?.textContent || '必填项';
            setFollowIssue('请先填写「' + label.replace(/（.*$/, '') + '」');
          },
          key: 'follow-' + latestEventId + (phone ? '-phone' : '') },
          h('label', null, phone ? '电话里聊了什么' : '补记一条跟进', h('textarea', {
            name: 'note', rows: 2, required: true, maxLength: 500, ...draftField(phone ? 'phoneNote' : 'note'),
            placeholder: '电话或线下沟通的情况写在这里，企微聊天会自动记录',
          })),
          phone && teamMode && h(Fragment, null, h('input', { type: 'hidden', name: 'channel', value: '电话' }),
            h('label', null, '实际通话时间（UTC+8）', h('input', { type: 'datetime-local', name: 'occurredAt', required: true }))),
          !phone && teamMode && lead.queueStatus !== 'closed' && followDate && followDate !== (lead.nextAt || '') && !lead.nextStep &&
            h('label', null, '下一步跟进（改了下次跟进日期就要写）', h('input', { name: 'followNextStep', required: true, maxLength: 240,
              placeholder: '例如：周五发报价单', ...draftField('followNextStep') })),
          h('div', { className: 'sales-actions sales-detail-actions' },
            !phone && teamMode && h('label', null, '渠道', h('select', { name: 'channel', defaultValue: '企微' },
              ...['企微', '电话', '其他'].map(channel => h('option', { key: channel }, channel)))),
            !phone && lead.queueStatus !== 'closed' && h('label', null, '下次跟进', h('input', { name: 'nextAt', type: 'date',
              value: followDate, onChange: event => setFollowDate(event.target.value) })),
            button('保存', { type: 'submit', disabled: busy, className: 'sales-button sales-primary' })),
          followIssue && caption(followIssue, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          // 保存结果写在表单旁边：详情顶部的提示在弹窗滚到下面时看不到
          !followIssue && feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error })) : null;
      const plan = dailyAgents && h('details', { className: 'sales-disclosure', ref: planEditor, open: editor ? true : undefined,
        onToggle: event => { if (!event.currentTarget.open && editor) setEditor(''); } },
        h('summary', null, canFollow ? '改等级和下一步' : '看等级和下一步'),
        h(DailyCustomerActions, { lead, role, busy, onSubmit, gradingReady, timezone, canEdit: canFollow,
          suggestedStep: editor === 'suggestion' ? advice : undefined }));
      const history =           events.length ? h('ol', { className: 'sales-events' }, events.map((event, i) => {
            const backfill = event.type === 'follow' && event.recordedBy && event.id;
            const mayRevoke = dailyAgents && backfill && !event.revokedAt && canFollow && event.recordedBy === role;
            return h('li', { key: event.id || event.at + ':' + i, 'data-revoked': Boolean(event.revokedAt) },
              h('div', { className: 'sales-event-head' },
                h('div', { className: 'sales-person' },
                  h('strong', null, (event.actorName || resolveAgentName(event.actor, agents)) + ' · ' +
                    (event.channel || eventLabel[event.type] || '更新客资') + (backfill ? ' · 补录' : '')),
                  event.revokedAt && h('span', { className: 'sales-sync-tag' }, '已撤销')),
                h('time', { dateTime: event.at, className: 'sales-muted' }, when(event.at))),
              h('p', null, event.text),
              event.archivedPlan && caption('历史计划 · ' + [event.archivedPlan.nextStep, event.archivedPlan.nextAt].filter(Boolean).join(' · ')),
              event.nextAt && caption('下次跟进 ' + event.nextAt),
              event.revokedAt && caption((event.revokedByName || '记录人员') + ' · ' + when(event.revokedAt) + ' 撤销'),
              mayRevoke && h('div', { className: 'sales-actions sales-event-revoke' },
                confirmBackfill === event.id
                  ? h(Fragment, null,
                    caption('撤销后这条记录将从日报统计中移除。'),
                    button('确认撤销', { disabled: busy, onClick: () => {
                      setConfirmBackfill('');
                      onRevokeBackfill(event.id);
                    } }),
                    button('取消', { disabled: busy, onClick: () => setConfirmBackfill('') }))
                  : button('撤销补录', { disabled: busy, onClick: () => setConfirmBackfill(event.id) })));
          }))
            : caption('分派和沟通结果会显示在这里。');
      return h('div', { className: 'sales-split sales-detail-split' },
        h('nav', { className: 'sales-split-nav', 'aria-label': '客户详情分区' },
          h('h2', null, '客户详情'),
          ...nav.map(([id, label]) => h('button', { key: id, type: 'button', 'aria-current': panel === id ? 'step' : undefined,
            onClick: () => id === 'reply' ? openReply(false) : setPanel(id) }, glyph(id === 'phone' ? 'mic' : id === 'coach' ? 'sparkle' : id === 'status' ? 'target' : id), label,
          id === 'chat' && h('small', null, lead.chatFacts?.count ?? recentChats.length)))),
        h('div', { className: 'sales-split-main sales-detail-main' },
          h('header', { className: 'sales-customer-header' },
            h('div', { className: 'sales-customer-identity' }, avatarTile(lead.name, 'sales-customer-avatar'),
              h('div', null, h('div', { className: 'sales-customer-name' }, h('h2', null, lead.name),
              shownGrade && gradeLabel(shownGrade), pill(customerStatus.text, customerStatus.tone),
              lead.identityPending && status('身份还没对上')),
            caption([lead.source, lead.enteredAt && when(lead.enteredAt) + ' 加入', lead.owner?.name ? '负责人 ' + lead.owner.name : '未分派'].filter(Boolean).join(' · ')),
            lead.transfers?.length > 0 && (() => {
              // 负责过的人：杨杨（11/20–11/24）→ 周佳玥（11/24 至今）
              const md = at => { const d = new Date(at); return Number.isFinite(d.getTime()) ? (d.getMonth() + 1) + '/' + d.getDate() : '?'; };
              const rows = lead.transfers;
              const spans = [{ name: rows[0].from?.name, start: lead.enteredAt, end: rows[0].at },
                ...rows.map((row, index) => ({ name: row.to?.name, start: row.at, end: rows[index + 1]?.at, via: row.via, by: row.by }))];
              return h('p', { className: 'sales-owner-history' }, h('span', { className: 'sales-label' }, '负责过'),
                ...spans.flatMap((span, index) => [index > 0 && h('span', { key: 'a' + index, className: 'sales-owner-arrow', title: span.via + (span.by ? ' · ' + span.by + ' 操作' : '') }, '→'),
                  h('span', { key: 'p' + index, 'data-current': !span.end || undefined }, (span.name || '?') + '（' + (span.start ? md(span.start) : '?') + '–' + (span.end ? md(span.end) : '至今') + '）')]).filter(Boolean),
                h('small', null, rows.at(-1).via));
            })())),
            h(CloseButton, { onClose })),
          feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error }),
          panel === 'overview' && h(Fragment, null,
            h('section', { className: 'sales-soft-card sales-ai-card', 'aria-label': 'AI 建议' },
              h('div', { className: 'sales-actions' }, pill(h(Fragment, null, glyph('sparkle', 12), 'AI 看这个客户'), 'blue'), h('span', { className: 'sales-label' },
                [portrait?.coverage && '看了 ' + portrait.coverage.count + ' 条聊天', portrait?.at && when(portrait.at)].filter(Boolean).join(' · '))),
              portrait?.stale && caption('后面又有新聊天，画像可以更新一下了', { role: 'status', className: 'sales-muted sales-stale-note' }),
              (card?.headline || portrait?.summary) && h('p', { className: 'sales-ai-headline' }, card?.headline || portrait.summary),
              h('p', { className: advice ? undefined : 'is-placeholder' }, advice ? '下一步：' + ({ '先确认当前要推进的购买事项。': '先问清楚客户最想要哪个产品。' }[advice] || advice) :
                recentChats.length ? (portrait ? 'AI 还没给出下一步，在会话右边的「画像」里点「更新画像」。' : '还没生成画像，在会话右边的「画像」里点一下就有。') : '还没有聊天，等客户发消息或记一条跟进。'),
              ...evidence.slice(0, 2).map(message => caption('“' + message.text + '” · ' + when(message.at), { key: message.id, className: 'sales-muted sales-ai-quote' })),
              h('div', { className: 'sales-actions' },
                teamMode && button('生成回复草稿', { className: 'sales-button sales-primary', disabled: !recentChats.length && !followups.length,
                  onClick: () => openReply(true) }),
                coachAvailable && button('问 AI 军师', { onClick: () => setPanel('coach') }),
                canFollow && dailyAgents && advice && !portrait?.stale && chat?.purchaseRating?.canProactiveOutreach !== false &&
                  lead.queueStatus !== 'closed' && button('设为下一步', { onClick: setPlan }))),
            teamMode && h(DealRegister, { key: lead.id + '|' + role, lead, role, canAdd: canFollow,
              today: businessTimeInput(timezone).slice(0, 10), onSaved: onDealSaved }),
            h('div', { className: 'sales-setting-list' },
              setting('下一步', '到日子会提醒负责人', [lead.nextStep, lead.nextAt].filter(Boolean).join(' · ') || '还没安排',
                canFollow && dailyAgents && quietButton('改', { onClick: () => setEditor('plan') })),
              setting('客户等级', legacyGrade && !displayGrade(lead) ? '以前定的' : 'AI 先定，你确认后生效', h(Fragment, null, shownGrade ? gradeLabel(shownGrade) : quietValue('还没定'),
                item?.name && h('small', null, item.name),
                confidenceLabel(lead.automaticGrade?.confidence) && h('small', null, 'AI ' + confidenceLabel(lead.automaticGrade.confidence))),
                canFollow && dailyAgents && quietButton('改一下', { onClick: () => setEditor('plan') })),
              setting('客户想要什么', '从聊天里看出来的，可以改', aiValue('needs', card?.want)),
              card?.city && setting('所在城市', '', aiValue('city', card.city)),
              setting('预算', '客户自己说过的', value('budget')),
              setting('联系方式', '客户希望怎么联系', value('contact'))),
            followForm(),
            teamMode && lead.owner && h('div', { className: 'sales-actions' },
              button(canFollow && !phoneUnavailable ? '导入电话录音' : '查看电话录音', { onClick: () => setPanel('phone') })),
            plan,
            teamMode && h('details', { className: 'sales-disclosure' }, h('summary', null, '全部资料（可以改）'),
              h(CustomerDossier, { lead, role, canEdit: canFollow, onLoaded: setDossier })),
            showNote && h('p', { className: 'sales-note' }, note),
            lead.statusReason && h('p', { className: 'sales-auto-status', 'data-status': lead.queueStatus },
              h('b', null, queueLabel(lead)), ' · ', lead.statusReason,
              h('small', null, lead.statusByAi ? 'DeepSeek 看聊天自动判断' : '工作台按聊天时间自动判断'),
              lead.statusUncertain && h('em', null, lead.statusUncertain)),
            canFollow && onMasterUpload && h('div', { className: 'sales-actions' },
              button('现在同步到飞书客户表', { disabled: busy, onClick: onMasterUpload }),
              masterReceipt?.url && h('a', { href: masterReceipt.url, target: '_blank', rel: 'noreferrer' }, '看上次同步的飞书记录')),
            !teamMode && lead.wecom && h('section', { className: 'sales-section' },
              caption('飞书客户表 · ' + (lead.feishuSync || '待同步')),
              canFollow && lead.feishuSync !== '已同步' && button('重试飞书同步', { disabled: busy, onClick: e => onSubmit(e, 'sync') }))),
          panel === 'chat' && h(Fragment, null,
            // 聊天记录只来自销售上传的截图：名下的企微客户可以直接上传、核对、保存
            teamMode && canFollow && wecomCustomerId(lead.id) && h(ScreenshotImport, { lead, key: lead.id,
              onSaved: () => { setChatRefresh(value => value + 1); onCrmChanged?.(); } }),
            onOpenChat && button('打开会话工作区', { onClick: onOpenChat }),
            chatError && h(Fragment, null, caption(chatError, { role: 'alert' }),
              quietButton('重新读取聊天', { onClick: () => setChatRefresh(value => value + 1) })),
            recentChats.length ? h('ol', { className: 'sales-events' }, ...recentChats.map((item, i) =>
              h('li', { key: item.id || item.at + ':' + i }, h('div', { className: 'sales-event-head' },
                h('strong', null, item.from || (item.direction === 'outgoing' ? '销售' : '客户')),
                item.at && h('time', { dateTime: item.at, className: 'sales-muted' }, when(item.at))),
              h('p', null, item.text)))) : caption('还没有聊天记录。沟通多的客户，上传聊天截图后会显示在这里。')),
          panel === 'reply' && (teamMode ? h(NativeChatWorkspace, { leadId: lead.id, role, initialTab: 'reply',
            assistantOnly: true, customer: lead, generateOnOpen: replyGeneration, onEvidence: onOpenChat })
            : caption('请在团队工作台查看回复草稿。')),
          panel === 'status' && teamMode && h(CrmStatusPanel, { id: lead.id, key: lead.id, canEdit: canFollow, onChanged: onCrmChanged }),
          coachAvailable && (coachMounted || panel === 'coach') && h('div', { hidden: panel !== 'coach' }, h(CoachPanel, { lead, key: lead.id })),
          panel === 'coach' && !coachAvailable && caption('只能对自己名下的客户使用 AI 军师。'),
          (panel === 'follow' || panel === 'phone') && h(Fragment, null,
            panel === 'phone' && teamMode && h(CustomerRecordings, { leadId: lead.id, timezone, key: lead.id }),
            followForm(panel === 'phone'),
            teamMode && panel === 'follow' && h(NativeChatWorkspace, { leadId: lead.id, role, initialTab: 'followup', assistantOnly: true, customer: lead }),
            h('details', { className: 'sales-disclosure' }, h('summary', null, '原始跟进与分级记录'), history),
            teamMode && h(CustomerDossier, { lead, role, canEdit: canFollow }))));
    }

    function NativeChatWorkspace({ leadId, role, cachedAt, initialTab, customer, onOpenDetail, onOpenPhone, onUploadShots,
      assistantOnly, generateOnOpen, onEvidence, initialMessage, phoneUnavailable }) {
      const mount = useRef(null);
      const workspace = useRef(null);
      const current = useRef(null);
      current.current = { customer, onOpenDetail, onOpenPhone, onEvidence, onUploadShots };
      const [error, setError] = useState('');
      useEffect(() => {
        const node = mount.current;
        let disposed = false;
        let release;
        import(workspaceAssets + 'workspace.js').then(({ mountChatWorkspace }) => {
          if (!disposed) workspace.current = release = mountChatWorkspace(node, { actor: role, leadId, embedded: true, initialTab,
            assistantOnly, generateOnOpen, initialMessage, phoneUnavailable, onSession: checkSession, customer: () => current.current.customer,
            onOpenDetail: onOpenDetail ? () => current.current.onOpenDetail() : undefined,
            onOpenPhone: onOpenPhone ? () => current.current.onOpenPhone() : undefined,
            onUploadShots: onUploadShots ? () => current.current.onUploadShots() : undefined,
            onEvidence: onEvidence ? id => current.current.onEvidence(id) : undefined,
            autoRefresh: teamMode && !assistantOnly,
            chatEndpoint: teamMode ? teamApi + 'chat' : undefined });
        }).catch(() => {
          if (!disposed) setError('无法载入聊单分析，请刷新页面。');
        });
        return () => {
          disposed = true;
          workspace.current = null;
          release?.();
        };
      }, [leadId, role, initialTab, assistantOnly, generateOnOpen, initialMessage, phoneUnavailable]);
      useEffect(() => { void workspace.current?.refresh(); }, [cachedAt]);
      return h('section', { className: 'sales-workspace-pane', 'aria-label': '聊单分析' },
        h('link', { rel: 'stylesheet', href: workspaceAssets + 'workspace.css' }),
        error ? caption(error, { role: 'alert' }) : null,
        h('div', { ref: mount }));
    }

    function FeishuConnectionDetails({ feishu }) {
      if (!feishu?.mode) return null;
      const detail = feishu.token;
      return h(Fragment, null,
        caption('飞书模式 · ' + (feishu.mode === 'app' ? '应用直连（app）' : '命令行（cli）')),
        feishu.mode === 'app' && caption('应用令牌 · ' + (detail ? (detail.ok ? '最近获取成功 ' : '最近获取失败 ') +
          when(detail.at) + (detail.message ? ' · ' + detail.message : '') : '尚未获取'), { role: detail?.ok === false ? 'alert' : 'status' }),
        caption('知识库权限 · ' + (({ readable: '可读取', denied: '无读取权限' })[feishu.knowledgePermission] || '尚未验证')),
        feishu.permissionHints?.map(hint => caption(hint, { key: hint, role: 'alert' })));
    }

    function NotificationLedger({ notifications, newFriendGroup, denied = [], analysisCalls, feishu, intake }) {
      return h(Fragment, null,
        h(FeishuConnectionDetails, { feishu }),
        newFriendGroup?.enabled && caption('新客群提醒已开启 · ' + (newFriendGroup.chatName || '已配置的飞书群') +
          ' · 自 ' + when(newFriendGroup.since) + ' 起已发送 ' + newFriendGroup.sent + ' 条' +
          (newFriendGroup.awaitingReceipt ? ' · 待确认 ' + newFriendGroup.awaitingReceipt + ' 条' : ''), { role: 'status' }),
        analysisCalls && caption('今日统一分析 ' + analysisCalls.calls + ' 次 · 失败 ' + analysisCalls.failures +
          ' 次 · 平均耗时 ' + analysisCalls.averageMs + ' 毫秒'),
        intake && h('details', null, h('summary', null, '新客户 · ' + (feishu?.aiTableOnly ? '客户跟进总表 ' : '飞书主表 ') + intake.uploads.pending +
          ' · 企微回调 ' + intake.callbacks.pending),
          h('ul', null, ...[...intake.uploads.recent, ...intake.callbacks.recent].map((job, index) =>
            h('li', { key: job.customerId || job.type + ':' + index },
              [job.customerId || job.type, '已尝试 ' + job.attempts + ' 次', job.issue, job.next && '下次 ' + when(job.next)]
                .filter(Boolean).join(' · '))))),
        Boolean(denied.length) && h('p', null, '无客户联系权限 · ' + denied.map(row => row.memberId).join('、')),
        notifications && h('details', null,
          h('summary', null, '通知 · ' + (notifications.channel === 'wecom' ? '企微' : '飞书') + ' · ' +
            (notifications.enabled ? '已开启' : '没开启，只记录不发出')),
          notifications.recent.length ? h('ul', null, notifications.recent.map(entry =>
            h('li', { key: JSON.stringify([entry.type, entry.lead, entry.batch, entry.recipient]) },
              when(entry.updated) + ' · ' + (entry.channel === 'wecom' ? '企微' : '飞书') + ' · ' + entry.label +
              ' · ' + (entry.recipient || '无收件人') + ' · ' + ({
                pending: '待发送', sent: '已发送', failed: '失败', 'dry-run': '没发（通知没开）', skipped: '已跳过',
              })[entry.status] + (entry.reason ? ' · ' + entry.reason : '') +
              (entry.card_issue ? ' · 卡片更新 ' + entry.card_issue : '')))) : h('p', null, '暂无通知记录')));
    }

    function SalesKnowledgePanel({ onClose }) {
      const [content, setContent] = useState(null);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        const controller = new AbortController();
        setContent(null);
        setError('');
        fetch(teamMode ? teamApi + 'knowledge' : '/api/sales/knowledge', { signal: controller.signal }).then(async response => {
          checkSession(response);
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '无法读取飞书知识库。');
          if (!controller.signal.aborted) setContent(result);
        }).catch(error => {
          if (!controller.signal.aborted) setError(error.message);
        });
        return () => controller.abort();
      }, [revision]);
      const link = (label, url) => {
        const href = httpsLink(url);
        return href ? h('a', { href, target: '_blank', rel: 'noreferrer' }, label) : label;
      };
      return h('section', { className: 'sales-daily', 'aria-label': '飞书知识库' },
        h('div', { className: 'sales-sync-head' },
          h('h2', null, content?.title || '飞书知识库'),
          h('div', { className: 'sales-actions' },
            content?.home && link('在飞书打开知识库', content.home),
            button('重新读取', { onClick: () => setRevision(current => current + 1) }),
            button('返回工作台', { onClick: onClose }))),
        error && caption(error, { role: 'alert' }),
        !content && !error && caption('正在读取飞书知识库…', { role: 'status' }),
        content && h('div', { className: 'sales-knowledge-grid' },
          h('section', { 'aria-label': '知识库目录' },
            h('h3', null, '知识库目录'),
            h('ul', null, ...content.nodes.map(item => h('li', { key: item.url }, link(item.title, item.url)))),
            content.hasMore && caption('更多目录可在飞书中查看。')),
          h('section', { 'aria-label': '产品资料预览' },
            h('h3', null, '产品资料预览'),
            content.sample ? h(Fragment, null,
              link(content.sample.title, content.sample.url),
              h('p', null, content.sample.content.replace(/^#+\s*/gm, '')))
              : caption('正文预览暂不可读，可从目录打开飞书原文。'))),
        h('section', { className: 'sales-set-card', 'aria-label': '飞书知识库多槽位预留' },
          h('h3', null, '知识库业务槽位规划（销售底座 / 公用底座）'),
          caption('为后续公司飞书知识库全量落地预留的槽位映射，已连通目录自动作为 AI 军师与朋友圈参考源。'),
          h('div', { className: 'sales-account-pills' },
            ...[
              ['销售底座 · SOP 与话术库', content?.nodes?.length ? '已接通' : '待配置'],
              ['公用底座 · 教培产品目录', content?.sample ? '已接通' : '预留'],
              ['脱敏成交案例库', '预留'],
              ['异议处理与红线词典', '预留'],
            ].map(([slot, status]) => h('span', { key: slot, className: 'sales-pill', 'data-tone': status === '已接通' ? 'green' : '' }, slot + ' · ' + status)))));
    }

    // 动态企微工作号管理（改显示别名 / 请假托管，直接对接 Batch 1 接口 POST /wecom-accounts/:corpId/:userId）。
    function WecomAccountsManager() {
      const [accounts, setAccounts] = useState([]);
      const [people, setPeople] = useState([]);
      const [loading, setLoading] = useState(true);
      const [busyKey, setBusyKey] = useState('');
      const [notice, setNotice] = useState('');
      const [drafts, setDrafts] = useState({});

      async function reload(signal) {
        setLoading(true);
        try {
          const [accData, pplData] = await Promise.all([
            v2Request('/wecom-accounts', { signal }),
            salesApi('people', null, signal).catch(() => ({ people: [] })),
          ]);
          if (signal?.aborted) return;
          const list = Array.isArray(accData?.accounts) ? accData.accounts : [];
          setAccounts(list);
          setPeople(Array.isArray(pplData?.people) ? pplData.people.filter(p => p.status === 'active') : []);
          setDrafts(Object.fromEntries(list.map(acc => {
            const key = acc.corpId + ':' + acc.userId;
            return [key, {
              displayName: acc.displayName || acc.name || '',
              deputyId: acc.deputy?.personId || '',
              deputyUntil: acc.deputy?.until ? String(acc.deputy.until).slice(0, 10) : '',
            }];
          })));
        } catch (err) {
          if (!signal?.aborted) setNotice(err?.message || '暂无法读取动态企微工作号');
        } finally {
          if (!signal?.aborted) setLoading(false);
        }
      }

      useEffect(() => {
        const controller = new AbortController();
        void reload(controller.signal);
        return () => controller.abort();
      }, []);

      async function saveAccount(acc) {
        const key = acc.corpId + ':' + acc.userId;
        const draft = drafts[key] || {};
        setBusyKey(key);
        setNotice('');
        try {
          const body = { displayName: (draft.displayName || '').trim() };
          if (draft.deputyId) {
            if (!draft.deputyUntil) throw new Error('设置请假代管时必须选择截止日期。');
            body.deputy = { personId: draft.deputyId, until: draft.deputyUntil + 'T23:59:59+08:00' };
          } else {
            body.deputy = null;
          }
          await v2Request('/wecom-accounts/' + encodeURIComponent(acc.corpId) + '/' + encodeURIComponent(acc.userId), {
            method: 'POST', json: body,
          });
          setNotice('已保存「' + (body.displayName || acc.name) + '」的工作号配置。');
          await reload();
        } catch (err) {
          setNotice(err?.message || '保存工作号配置失败');
        } finally {
          setBusyKey('');
        }
      }

      const patchDraft = (key, patch) => setDrafts(cur => ({ ...cur, [key]: { ...(cur[key] || {}), ...patch } }));
      return h('section', { className: 'sales-set-card', 'aria-label': '企微工作号管理' },
        h('div', { className: 'sales-actions', style: { justifyContent: 'space-between' } },
          h('h3', null, '动态企微工作号（' + accounts.length + ' 个）'),
          quietButton(loading ? '读取中…' : '刷新', { disabled: loading, onClick: () => void reload() })),
        caption('不限账号数量。可修改展示别名，或在销售请假时临时指定代管人及截止日期（改绑负责人请走下方人员交接流程）。'),
        notice && caption(notice, { role: 'status', className: 'sales-feedback' }),
        accounts.length === 0 && !loading && caption('当前暂无已登记企微工作号。'),
        ...accounts.map(acc => {
          const key = acc.corpId + ':' + acc.userId;
          const draft = drafts[key] || { displayName: acc.displayName || '', deputyId: '', deputyUntil: '' };
          const saving = busyKey === key;
          return h('div', { key, className: 'sales-soft-card', style: { gap: '8px' } },
            h('div', { className: 'sales-actions', style: { justifyContent: 'space-between' } },
              h('strong', null, acc.displayName || acc.name || acc.userId),
              h('div', { className: 'sales-actions' },
                acc.ownerName && pill('负责 · ' + acc.ownerName),
                pill((acc.customerCount ?? 0) + ' 户', 'blue'),
                acc.deputy?.name && pill('代管 · ' + acc.deputy.name, 'orange'))),
            h('div', { className: 'sales-daily-plan' },
              h('label', null, '展示别名',
                h('input', {
                  type: 'text', value: draft.displayName, maxLength: 40, disabled: saving,
                  onChange: e => patchDraft(key, { displayName: e.target.value }),
                })),
              h('label', null, '请假代管人（选填）',
                h('select', {
                  value: draft.deputyId, disabled: saving,
                  onChange: e => patchDraft(key, { deputyId: e.target.value }),
                },
                h('option', { value: '' }, '不设代管'),
                ...people.filter(p => p.id !== acc.ownerId).map(p => h('option', { key: p.id, value: p.id }, p.name)))),
              draft.deputyId && h('label', null, '代管截止日',
                h('input', {
                  type: 'date', value: draft.deputyUntil, disabled: saving,
                  onChange: e => patchDraft(key, { deputyUntil: e.target.value }),
                }))),
            h('div', { className: 'sales-actions' },
              button(saving ? '保存中…' : '保存工作号', { className: 'sales-button sales-primary', disabled: saving, onClick: () => void saveAccount(acc) }),
              draft.deputyId && quietButton('取消代管', { disabled: saving, onClick: () => patchDraft(key, { deputyId: '', deputyUntil: '' }) })));
        }));
    }

    // 只读穿透查看审计（管理员专属，对接 GET /sales/m-api/view-audit）。
    function ViewAuditPanel() {
      const [items, setItems] = useState([]);
      const [loaded, setLoaded] = useState(false);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const resourceNames = { detail: '客户详情', evidence: '聊天证据', screenshot: '截图原图', recording: '通话录音' };

      async function load() {
        setLoading(true);
        setError('');
        try {
          const data = await v2Request('/view-audit?limit=50');
          setItems(Array.isArray(data?.items) ? data.items : []);
          setLoaded(true);
        } catch (err) {
          setError(err?.message || '无法读取查看审计记录');
        } finally {
          setLoading(false);
        }
      }

      return h('details', { className: 'sales-disclosure', onToggle: e => { if (e.currentTarget.open && !loaded) void load(); } },
        h('summary', null, '老板/主管只读穿透查看审计（近 50 条）'),
        h('div', { className: 'sales-actions', style: { marginBottom: '8px' } },
          caption('仅记录非本人/非托管客户详情、聊天证据、截图原图与录音的查看留痕，保留 180 天。'),
          quietButton(loading ? '读取中…' : '刷新', { disabled: loading, onClick: () => void load() })),
        error && caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        loaded && !items.length && caption('暂无只读穿透查看记录。'),
        items.length > 0 && h('ul', { className: 'sales-items' }, ...items.map(row =>
          h('li', { key: row.id || (row.at + row.customerId), className: 'sales-list-line' },
            h('strong', null, row.viewerName || row.viewerId),
            h('span', null, '查看了 ' + (row.customerName || row.customerId) + ' · ' + (resourceNames[row.resourceType] || row.resourceType)),
            h('small', { className: 'sales-muted' }, crmStamp(row.at))))));
    }

    function outsideSalesRoster(person) {
      return person.status === 'dismissed' || person.status === 'disabled';
    }

    function PeoplePanel({ currentPersonId, onClose, onChanged }) {
      const [people, setPeople] = useState([]);
      const [rolesEditable, setRolesEditable] = useState(false);
      const [linesEditable, setLinesEditable] = useState(false);
      const [working, setWorking] = useState(true);
      const [message, setMessage] = useState('');
      async function request(body) {
        const response = await fetch(teamApi + 'people', body ? {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        } : {});
        checkSession(response);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        setPeople(data.people);
        setRolesEditable(data.rolesEditable === true);
        setLinesEditable(data.linesEditable === true);
      }
      useEffect(() => {
        request().catch(error => setMessage(error.message)).finally(() => setWorking(false));
      }, []);
      async function save(body) {
        setWorking(true);
        setMessage('');
        try {
          await request(body);
          if (['transfer-all', 'dismiss', 'restore'].includes(body.action)) await onChanged();
          setMessage({
            disable: '已停用，他不能再登录和同步了。',
            enable: '已恢复。该员工需重新登录飞书。',
            dismiss: '已移出销售名单。名下客户已保留，可在「已移出」中批量转交。',
            restore: '已恢复到销售名单。',
            'transfer-all': '客户已转交。移交记录可在团队页查看。',
            access: '角色和团队已保存。该员工需重新登录飞书。',
            rebind: '企微已重新绑定。该员工需重新登录飞书。',
            unbind: '企微已解绑，原来那台电脑不能再同步了。',
            'confirm-wecom': '企微已手动确认。',
            'business-line': '业务线已保存，之后的新客提醒和日报会发到对应的群。',
          }[body.action]);
        } catch (error) {
          setMessage(error.message);
        } finally {
          setWorking(false);
        }
      }
      const option = (value, title) => h('option', { key: value, value }, title);
      const recipients = people.filter(person => person.status === 'active' && person.wecomBound &&
        (person.roles || [person.role]).some(role => ['sales', 'sales_rep'].includes(role)));
      const wecomLabels = { todo: '待绑定企业微信', verified: '企微已确认', 'pending-verify': '企微待确认', mismatch: '企微账号不一致' };
      const submit = (event, data) => {
        event.preventDefault();
        void save({ ...Object.fromEntries(new FormData(event.currentTarget)), ...data });
      };
      const archivedGroup = (status, label) => {
        const members = people.filter(person => person.status === status);
        return members.length > 0 && h('details', { className: 'sales-disclosure' },
          h('summary', null, label + '（' + members.length + ' 人）'),
          ...members.map(person => h('article', { className: 'sales-section', key: person.id },
            h('h3', null, person.name),
            Number.isInteger(person.customerCount) && caption('名下客户 ' + person.customerCount + ' 位'),
            status === 'dismissed' && rolesEditable && button('恢复', { disabled: working,
              onClick: async () => await askConfirm('将「' + person.name + '」恢复到销售名单？') &&
                void save({ action: 'restore', id: person.id }) }),
            status === 'disabled' && person.feishuBound && button('恢复在职', { disabled: working,
              onClick: async () => await askConfirm('恢复「' + person.name + '」的登录资格？员工需重新登录飞书。') &&
                void save({ action: 'enable', id: person.id }) }),
            rolesEditable && person.customerCount > 0 && (recipients.length
              ? h('form', { className: 'sales-actions', onSubmit: async event => {
                event.preventDefault();
                const recipient = recipients.find(row => row.id === event.currentTarget.elements.recipient.value);
                if (recipient && await askConfirm('将「' + person.name + '」名下全部客户转给「' + recipient.name + '」？')) {
                  void save({ action: 'transfer-all', fromId: person.id, id: recipient.id });
                }
              } }, h('label', null, '接手销售 ', h('select', { name: 'recipient', defaultValue: '', required: true, disabled: working },
                option('', '选择在职销售'), ...recipients.map(row => option(row.id, row.name)))),
              button('批量转移客户', { type: 'submit', disabled: working }))
              : caption('尚无已绑定企微的在职销售可以接手。')))));
      };
      return h('section', { className: 'sales-daily', 'aria-busy': working },
        h('div', { className: 'sales-person' }, h('h2', null, '人员管理'), button('关闭', { onClick: onClose })),
        message && h('p', { role: 'status' }, message),
        ...people.filter(person => !outsideSalesRoster(person)).map(person => h('article', { className: 'sales-section', key: person.id },
          h('h3', null, person.name),
          caption([person.status === 'pending-login' ? '未登录' :
            (wecomLabels[person.wecomBindingStatus] || wecomLabels.todo),
          Number.isInteger(person.customerCount) ? person.customerCount + ' 位客户' : null].filter(Boolean).join(' · ')),
          // 权限只分三种：超级管理员（可以有多位，能改所有设置）、主管（看全员，设置只读）、销售（只看自己）
          person.role === 'admin' && (person.id === currentPersonId || !rolesEditable) ?
            h('p', { className: 'sales-role-line' }, h('b', null, '超级管理员'), ' · 能改所有设置') :
            person.feishuBound && rolesEditable ? h('label', { className: 'sales-role-line' }, '角色 ',
              h('select', { value: ['admin', 'manager'].includes(person.role) ? person.role : 'sales', disabled: working,
                onChange: async event => {
                  const next = event.target.value;
                  const label = { admin: '超级管理员（能改所有设置）', manager: '主管', sales: '销售' }[next];
                  if (await askConfirm('把「' + person.name + '」改成' + label + '？改完需要重新登录。')) {
                    void save({ id: person.id, action: 'role', role: next });
                  }
                } },
              option('admin', '超级管理员（所有设置都能改）'),
              option('manager', '主管（看全员客户，设置只能看）'), option('sales', '销售（只看自己的客户）'))) :
            h('p', { className: 'sales-role-line' }, person.role === 'manager' ? '主管' : '销售'),
          person.role !== 'admin' && (linesEditable ? h('label', { className: 'sales-role-line' }, '业务线 ',
            h('select', { value: person.businessLine || '', disabled: working,
              onChange: event => void save({ id: person.id, action: 'business-line', line: event.target.value }) },
            option('', '未设置（发默认群）'), option('b', 'B 端'), option('c', 'C 端'))) :
            person.businessLine && h('p', { className: 'sales-role-line' }, '业务线 ' + (person.businessLine === 'b' ? 'B 端' : 'C 端'))),
          person.status === 'active' && h('div', { className: 'sales-actions' },
            person.wecomBindingStatus === 'pending-verify' && button('手动确认企微', { disabled: working,
              onClick: async () => await askConfirm('已人工核对这位员工的企微账号？') && void save({ action: 'confirm-wecom', id: person.id }) }),
            person.wecomBound && button('解绑企微', { disabled: working,
              onClick: async () => await askConfirm('解绑将撤回原登录和设备权限，继续吗？') && void save({ action: 'unbind', id: person.id }) }),
            h('details', { className: 'sales-set-tech' }, h('summary', null, person.wecomBound ? '换绑企微账号' : '手动绑定企微账号'),
              h('form', { className: 'sales-actions', onSubmit: async event => {
                event.preventDefault();
                const form = event.currentTarget;
                if (await askConfirm('确认用这个企微成员 ID 绑定？绑定后员工要重新登录。')) submit({ preventDefault() {}, currentTarget: form }, { action: 'rebind', id: person.id });
              } },
              h('label', null, '企微成员 ID ', h('input', { name: 'userId', required: true, maxLength: 128 })),
              button(person.wecomBound ? '换绑' : '绑定', { type: 'submit', disabled: working })))),
          person.id !== currentPersonId && person.status === 'pending-login' && !person.feishuBound && rolesEditable && button('移出销售名单', { disabled: working,
            onClick: async () => await askConfirm('将「' + person.name + '」移出销售名单？通讯录同步会保留此设置。名下客户仍会保留，管理员可另行转交。') &&
              void save({ action: 'dismiss', id: person.id }) }),
          person.id !== currentPersonId && button('办理离职', { disabled: working,
            onClick: async () => await askConfirm('停用「' + person.name + '」的登录和同步权限？客户资料会保留。') &&
              void save({ action: 'disable', id: person.id }) }))),
        archivedGroup('dismissed', '已移出'),
        archivedGroup('disabled', '已离职'));
    }


    function OwnSalesAccount({ data }) {
      const person = data.person;
      const binding = data.wecomBindingStatus || data.wecomSetup?.bindingStatus;
      return h('section', { className: 'sales-set-card' },
        h('h3', null, person.name),
        caption(person.feishuBound ? '公司飞书已登录' : '已登录销售工作台'),
        caption(({ verified: '企业微信已确认', 'pending-verify': '企业微信待确认', mismatch: '企业微信账号不一致' })[binding] || '企业微信待绑定'),
        h('a', { href: '/sales/team', target: '_blank', rel: 'noreferrer' }, '打开销售登录页'));
    }

    function TeamLoginSettings({ onCompanyLogin, request = (body, signal) => salesApi('team-login', body, signal) }) {
      const [info, setInfo] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [saved, setSaved] = useState(false);
      useEffect(() => {
        const controller = new AbortController();
        request(null, controller.signal).then(result => {
          if (!controller.signal.aborted) setInfo(result);
        }, failure => { if (!controller.signal.aborted) setError(failure.message); });
        return () => controller.abort();
      }, []);
      async function configure(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        setBusy(true);
        setError('');
        setSaved(false);
        try {
          await request({ action: 'configure-feishu-team-app',
            appId: fields.get('appId'), appSecret: fields.get('appSecret') });
          form.reset();
          setSaved(true);
          setInfo(await request());
        } catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      return h('section', { className: 'sales-set-card' },
        h('h3', null, '团队飞书扫码'),
        info && caption(info.teamFeishuReady ? '已配置' : '待配置'),
        info?.separateLogin ? h('form', { className: 'sales-form', onSubmit: configure, autoComplete: 'off' },
          h('a', { href: 'https://open.feishu.cn/app', target: '_blank', rel: 'noreferrer' }, '打开飞书开发者后台'),
          h('label', null, '应用 ID', h('input', { name: 'appId', required: true, maxLength: 68 })),
          h('label', null, '应用密钥', h('input', { name: 'appSecret', type: 'password', autoComplete: 'new-password', required: true, maxLength: 350 })),
          button('验证并保存', { type: 'submit', disabled: busy }))
          : info && button('配置公司飞书登录', { onClick: onCompanyLogin }),
        h('a', { href: httpsLink(info?.loginUrl) ? info.loginUrl : '/sales/team', target: '_blank', rel: 'noreferrer' }, '打开销售登录页'),
        error && caption(error, { role: 'alert' }), saved && caption('团队登录应用已保存。', { role: 'status' }));
    }

    // 首位管理员只能通过已有的 Harness 主机管理接口指定，团队网关不提供此接口。
    function HostAccountBootstrap({ initial, onClose }) {
      const [people, setPeople] = useState(initial.accounts?.people || []);
      const [feishu, setFeishu] = useState(initial.feishu);
      const [section, setSection] = useState(initial.initialSection);
      const [message, setMessage] = useState('');
      const [busy, setBusy] = useState(false);
      function select(id) {
        setSection(id);
        window.history.replaceState(null, '', '#sales-settings?section=' + id);
      }
      async function hostRequest(path, body, signal) {
        const response = await fetch('/api/sales/' + path, body ? {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        } : { signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '无法读取销售设置');
        return result;
      }
      const request = (body, signal) => hostRequest('sales-accounts?view=bootstrap', body, signal);
      async function appoint(event) {
        event.preventDefault();
        const id = new FormData(event.currentTarget).get('id');
        const person = people.find(row => row.id === id);
        if (!person || !await askConfirm('指定' + person.name + '为首位管理员？该账号将可以管理团队。')) return;
        setBusy(true);
        try { await request({ action: 'set-team-owner', id }); onClose(); }
        catch (failure) { setMessage(failure.message); setBusy(false); }
      }
      const sections = [
        feishu && ['company-login', '公司飞书', '公司', 'message'],
        initial.accounts?.people && ['accounts', '销售账号', '团队', 'users'],
      ].filter(Boolean);
      const renderSection = id => id === 'company-login' ? h(SetupStep, { step: feishu, onStep: next => setFeishu(next),
        requestSetup: body => hostRequest('setup', body) }) : h('div', { className: 'sales-set-stack' },
        h(TeamLoginSettings, { onCompanyLogin: () => select('feishu'), request }),
        h('section', { className: 'sales-set-card' },
          h('h3', null, '指定首位管理员'),
          caption('请先让管理员用公司飞书登录销售工作台并绑定企业微信，再刷新账号名单。'),
          h('form', { className: 'sales-form', onSubmit: appoint },
            h('label', null, '销售账号', h('select', { name: 'id', defaultValue: '', required: true },
              h('option', { value: '' }, '请选择'),
              ...people.filter(row => row.feishuBound && row.wecomBound && row.status === 'active')
                .map(row => h('option', { key: row.id, value: row.id }, row.name)))),
            button('指定管理员', { type: 'submit', disabled: busy }),
            quietButton('刷新账号名单', { disabled: busy, onClick: async () => {
              try { setPeople((await request()).people); setMessage(''); } catch (failure) { setMessage(failure.message); }
            } }))),
        message && caption(message, { role: 'alert' }));
      return h('div', { className: 'sales-native' }, h('style', null, styles),
        h(Modal, { title: '设置', variant: 'settings', onClose }, h(SetupWizard, { admin: false,
          section: section === 'feishu' ? 'company-login' : section, sections,
          onSelect: id => select(id === 'company-login' ? 'feishu' : id), renderSection, onClose })));
    }

    // ── 工作台外壳：弹窗、员工引导、设置向导（接口见 r4-api-contract.md） ──
    async function salesApi(name, body, signal) {
      const response = await fetch(teamApi + name, body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
      } : { signal });
      checkSession(response);
      let data = {};
      try { data = await response.json(); } catch { data = {}; }
      if (!response.ok) {
        throw Object.assign(new Error(data.error || '暂时不可用，请稍后重试'), { code: data.code, status: response.status });
      }
      return data;
    }

    const toneOf = state => ({ ok: 'green', warn: 'orange', error: 'red', todo: '' })[state] || '';
    const stateText = { ok: '已完成', warn: '需留意', error: '有问题', todo: '待配置' };
    const pill = (text, tone = '', props = {}) => h('span', { className: 'sales-pill', 'data-tone': tone, ...props }, text);

    function FollowupSettings() {
      const [status, setStatus] = useState(null);
      const [spaces, setSpaces] = useState([]);
      const [tree, setTree] = useState(null);
      const [spaceId, setSpaceId] = useState('');
      const [spaceName, setSpaceName] = useState('');
      const [rootNode, setRootNode] = useState('');
      const [linkField, setLinkField] = useState('跟进纪要');
      const [message, setMessage] = useState('');
      const [busy, setBusy] = useState(false);
      const [candidates, setCandidates] = useState([]);
      const loadStatus = () => salesApi('followup-settings').then(next => {
        setStatus(next);
        const cfg = next?.config || {};
        setSpaceId(cfg.space || '');
        setSpaceName(cfg.spaceName || '');
        setRootNode(cfg.rootNode || '');
        setLinkField(cfg.linkField || '跟进纪要');
      });
      useEffect(() => { loadStatus().catch(error => setMessage(error.message)); }, []);
      async function run(body, reload = true) {
        setBusy(true);
        setMessage('');
        try {
          const result = await salesApi('followup-settings', body);
          if (result.candidates) setCandidates(result.candidates);
          if (result.spaces) setSpaces(result.spaces);
          if (result.nodes) setTree(result);
          setMessage(result.message || result.warning || (result.url ? '原文档已绑定' :
            result.spaces ? '已读取 ' + result.spaces.length + ' 个知识库' : result.nodes ? '' : '设置已保存'));
          if (reload) await loadStatus();
        } catch (error) { setMessage(error.message); }
        finally { setBusy(false); }
      }
      function save(event) {
        event.preventDefault();
        const input = Object.fromEntries(new FormData(event.currentTarget));
        try {
          const parents = JSON.parse(input.parents || '{}');
          void run({ action: 'save', config: {
            enabled: Boolean(input.enabled),
            auto: Boolean(input.auto),
            allowMove: Boolean(input.allowMove),
            allowSalesSelfSelect: Boolean(input.allowSalesSelfSelect),
            allowSalesCreateFolder: Boolean(input.allowSalesCreateFolder),
            bitableEnabled: Boolean(input.bitableEnabled),
            enableGraphics: Boolean(input.enableGraphics),
            renderMode: input.renderMode || 'rich-minutes',
            model: (input.model || '').trim(),
            space: spaceId.trim(),
            spaceName: spaceName.trim(),
            rootNode: rootNode.trim(),
            parents,
            linkField: linkField.trim(),
            progressField: (input.progressField || '').trim(),
          } });
        } catch { setMessage('销售目录映射须为 JSON 对象。'); }
      }
      const config = status?.config || {};
      const defaultSelf = config.allowSalesSelfSelect !== undefined ? config.allowSalesSelfSelect === true : true;
      const defaultCreate = config.allowSalesCreateFolder !== undefined ? config.allowSalesCreateFolder === true : true;
      const defaultGraphics = config.enableGraphics !== undefined ? config.enableGraphics === true : true;
      const defaultBitable = config.bitableEnabled !== undefined ? config.bitableEnabled === true : true;
      const toggle = (name, label, note, checked) => h('label', { key: name, className: 'sales-set-switch sales-set-row' },
        h('span', null, h('span', null, label), note && h('small', null, note)),
        h('input', { name, type: 'checkbox', defaultChecked: checked, disabled: busy }));
      return h('div', { className: 'sales-set-stack', 'aria-label': '客户跟进档案设置' },
        status && h('form', { className: 'sales-set-stack', onSubmit: save },
          h('section', { className: 'sales-set-card' }, h('h3', null, '跟进档案存到哪'),
            h('div', { className: 'sales-set-row' },
              h('span', null, h('span', null, '飞书知识库'), h('small', null, spaceName || (spaceId ? '已选（' + spaceId + '）' : '还没选'))),
              button(spaces.length ? '重新读取' : '选择知识库', { disabled: busy || !status.transportReady, onClick: () => void run({ action: 'spaces' }, false) })),
            spaces.length > 0 && h('select', { value: spaceId, disabled: busy, 'aria-label': '选择知识库', onChange: event => {
              const chosen = spaces.find(item => item.spaceId === event.target.value);
              setSpaceId(event.target.value);
              if (chosen) setSpaceName(chosen.name);
              setTree(null);
            } }, h('option', { value: '' }, '选一个知识库'), ...spaces.map(item => h('option', { key: item.spaceId, value: item.spaceId }, item.name))),
            h('div', { className: 'sales-set-row' },
              h('span', null, h('span', null, '总目录'), h('small', null, rootNode ? '只能存在选定的目录下面' : '整个知识库都可以')),
              spaceId && button('选目录', { disabled: busy || !status.transportReady, onClick: () => void run({ action: 'tree', space: spaceId }, false) })),
            tree && h('ul', { className: 'sales-set-rows' }, ...(tree.nodes.length ? tree.nodes.map(node =>
              h('li', { key: node.nodeToken }, h('span', null, h('b', null, node.title)),
                h('span', { className: 'sales-actions' },
                  quietButton('就用这个', { disabled: busy, onClick: () => { setRootNode(node.nodeToken); setTree(null); } }),
                  node.hasChild && quietButton('看下一级', { disabled: busy, onClick: () => void run({ action: 'tree', space: spaceId, parent: node.nodeToken }, false) }))))
              : [h('li', { key: 'none' }, caption('这一层下面没有目录了'))]))),
          h('section', { className: 'sales-set-card' }, h('h3', null, '怎么写档案'),
            toggle('enabled', '把跟进档案写进飞书知识库', '一个客户一份档案。', config.enabled === true),
            toggle('bitableEnabled', '建好后把档案链接写回飞书客户表', '', defaultBitable),
            toggle('enableGraphics', '档案里生成图文卡片', '客户全景卡和推进流程图。', defaultGraphics),
            toggle('auto', '后台自动整理', '建议关：平时由销售在跟进页手动整理。', config.auto === true),
            h('label', { className: 'sales-set-row' }, h('span', null, h('span', null, '档案排版')),
              h('select', { name: 'renderMode', defaultValue: config.renderMode || 'rich-minutes', disabled: busy },
                h('option', { value: 'rich-minutes' }, '图文版（推荐）'), h('option', { value: 'classic' }, '纯文字版')))),
          h('section', { className: 'sales-set-card' }, h('h3', null, '销售自己的目录'),
            toggle('allowSalesSelfSelect', '销售可以自己选存放目录', '在上面的总目录范围内选。', defaultSelf),
            toggle('allowSalesCreateFolder', '销售可以自己新建个人目录', '', defaultCreate),
            toggle('allowMove', '客户换人或换目录时，旧档案一起移过去', '', config.allowMove === true),
            status.locations?.length > 0 && h('ul', { className: 'sales-set-rows' }, ...status.locations.map(item => h('li', { key: item.id },
              h('span', null, h('b', null, item.name), h('small', null, item.location
                ? (item.location.pathTitles?.join(' / ') || item.location.title) + (item.location.source === 'self' ? ' · 自己选的' : ' · 管理员配的')
                : '还没选目录')))))),
          h('details', { className: 'sales-set-tech' }, h('summary', null, '技术信息（一般不用改）'),
            caption(status.runtime.ready ? '整理服务正常' + (status.runtime.model ? ' · ' + status.runtime.model : '') : status.runtime.reason),
            caption(!status.targetReady ? '还没选存放位置' : !status.writePermitted ? '飞书现在只能读不能写' : status.transportReady ? '飞书应用正常' : '飞书应用还没配好'),
            h('label', null, '知识库空间 ID', h('input', { name: 'space', value: spaceId, disabled: busy, onChange: event => setSpaceId(event.target.value) })),
            h('label', null, '知识库显示名', h('input', { name: 'spaceName', value: spaceName, disabled: busy, onChange: event => setSpaceName(event.target.value) })),
            h('label', null, '总目录节点（Token 或飞书链接，留空表示整个知识库）', h('input', { name: 'rootNode', value: rootNode, disabled: busy, onChange: event => setRootNode(event.target.value) })),
            h('label', null, '整理用的 AI 模型（留空用默认）', h('input', { name: 'model', defaultValue: config.model || '', disabled: busy })),
            h('label', null, '客户表里放档案链接的列名', h('input', { name: 'linkField', value: linkField, disabled: busy, onChange: event => setLinkField(event.target.value) })),
            status.original.configured && quietButton('在客户表里建这一列', { disabled: busy || !status.transportReady || !status.writePermitted,
              onClick: () => void run({ action: 'ensure-link-field', fieldName: linkField || '跟进纪要' }, false) }),
            h('label', null, '客户表里放跟进摘要的列名（选填）', h('input', { name: 'progressField', defaultValue: config.progressField || '', disabled: busy })),
            h('label', null, '手动指定销售目录（JSON，旧配置兼容用）', h('textarea', { name: 'parents', defaultValue: JSON.stringify(config.parents || {}, null, 2), rows: 3, disabled: busy }))),
          h('div', { className: 'sales-set-savebar' },
            quietButton('核对目录和字段', { disabled: busy, onClick: () => void run({ action: 'check' }, false) }),
            button(busy ? '保存中…' : '保存', { type: 'submit', className: 'sales-button sales-primary', disabled: busy }))),
        status?.targetReady && h('details', { className: 'sales-set-tech' }, h('summary', null, '把以前就有的客户文档绑上来'),
          h('form', { className: 'sales-form', onSubmit: event => {
            event.preventDefault();
            if (!status.writePermitted) return;
            void run({ action: 'bind', ...Object.fromEntries(new FormData(event.currentTarget)) });
          } }, h('label', null, '客户编号', h('input', { name: 'id', required: true })),
            quietButton('找找候选文档', { disabled: busy, onClick: event => void run({ action: 'candidates', id: event.currentTarget.form.elements.id.value }, false) }),
            ...candidates.map(item => caption(item.title, { key: item.nodeToken })),
            status.writePermitted && h(Fragment, null,
              h('label', null, '要绑定的文档节点', h('input', { name: 'nodeToken', required: true })),
              button('绑定', { type: 'submit', disabled: busy })))),
        message && caption(message, { role: 'status' }));
    }

    function MyFollowupLocation({ personName }) {
      const [info, setInfo] = useState(null);
      const [tree, setTree] = useState(null);
      const [stack, setStack] = useState([]);
      const [pasteUrl, setPasteUrl] = useState('');
      const [newTitle, setNewTitle] = useState((personName || '我') + '｜客户跟进');
      const [migrate, setMigrate] = useState(false);
      const [busy, setBusy] = useState(false);
      const [message, setMessage] = useState('');
      const loadInfo = () => salesApi('followup-location').then(setInfo);
      const loadTree = async (parent = '', nextStack = []) => {
        setBusy(true);
        setMessage('');
        try {
          const query = new URLSearchParams({ view: 'tree', ...(parent && { parent }) });
          const result = await salesApi('followup-location?' + query);
          setTree(result);
          setStack(nextStack);
        } catch (error) { setMessage(error.message); }
        finally { setBusy(false); }
      };
      useEffect(() => {
        loadInfo().catch(error => setMessage(error.message));
      }, []);
      async function commit(body) {
        setBusy(true);
        setMessage('');
        try {
          const result = await salesApi('followup-location', body);
          const movedText = result.migration ? ' · 已迁移 ' + result.migration.moved + ' 份旧文档' : '';
          setMessage((result.created ? '已新建并绑定个人目录' : result.cleared ? '已清除个人目录选择' : '个人飞书目录已保存') + movedText);
          setPasteUrl('');
          await loadInfo();
          if (tree) await loadTree(tree.parent || '', stack);
        } catch (error) { setMessage(error.message); }
        finally { setBusy(false); }
      }
      return h('section', { className: 'sales-section', 'aria-label': '我的飞书档案位置' },
        h('h3', null, '我的飞书跟进档案位置'),
        caption('选择保存在公司指定飞书知识库中属于你的那部分目录，后续手动整理客户纪要时会自动归档到此目录。'),
        !info && !message && caption('正在读取飞书知识库设置…'),
        info && !info.configured && caption('管理员尚未配置公司的飞书客户跟进知识库，请联系管理员先完成配置。'),
        info && info.configured && h(Fragment, null,
          h('div', { className: 'sales-soft-card' },
            caption('目标知识库 · ' + (info.space.name || info.space.id)),
            info.current
              ? h(Fragment, null,
                h('p', null, h('strong', null, '当前归档目录：'), (info.current.pathTitles || [info.current.title]).join(' / ')),
                h('div', { className: 'sales-actions' },
                  httpsLink(info.current.url) && h('a', { href: info.current.url, target: '_blank', rel: 'noreferrer', className: 'sales-button' }, '在飞书打开目录'),
                  info.allowSelfSelect && info.current.source === 'self' && quietButton('解除自选', { disabled: busy, onClick: () => void commit({ action: 'clear' }) })))
              : caption('尚未选择个人目录，请从下方知识库目录树中选择或一键新建。')),
          info.allowSelfSelect && h(Fragment, null,
            info.existingDocCount > 0 && info.allowMove && h('label', null,
              h('input', { type: 'checkbox', checked: migrate, disabled: busy, onChange: event => setMigrate(event.target.checked) }),
              ' 切换目录时，同时将名下已有 ' + info.existingDocCount + ' 份客户文档移动到新目录'),
            h('div', { className: 'sales-actions' },
              button(tree ? '刷新知识库目录树' : '浏览知识库目录选择', {
                className: 'sales-button sales-primary', disabled: busy,
                onClick: () => void loadTree(tree?.parent || '', stack),
              }),
              stack.length > 0 && quietButton('返回上一级', { disabled: busy, onClick: () => {
                const prev = stack.slice(0, -1);
                void loadTree(prev.at(-1)?.nodeToken || '', prev);
              } })),
            tree && h('div', { className: 'sales-soft-card' },
              caption('当前位置：' + (tree.breadcrumb?.length ? tree.breadcrumb.join(' / ') : (tree.spaceName || '知识库根目录'))),
              tree.nodes.length ? h('ul', { className: 'sales-items' }, ...tree.nodes.map(node =>
                h('li', { key: node.nodeToken, className: 'sales-actions' },
                  h('strong', null, node.title),
                  node.isMine && pill('当前已选', 'green'),
                  node.claimedByOther && pill('已被 ' + node.ownerName + ' 使用', 'orange'),
                  !node.claimedByOther && !node.isMine && button('选为我的目录', {
                    disabled: busy, onClick: () => void commit({ action: 'select', nodeToken: node.nodeToken, migrateExisting: migrate }),
                  }),
                  node.hasChild && quietButton('进入下级', {
                    disabled: busy, onClick: () => void loadTree(node.nodeToken, [...stack, node]),
                  }))))
                : caption('当前目录下暂无子节点，你可以直接在这里新建自己的目录。'),
              info.allowCreateFolder && h('form', { className: 'sales-actions', onSubmit: event => {
                event.preventDefault();
                void commit({ action: 'create', parentToken: tree.parent || '', title: newTitle, migrateExisting: migrate });
              } },
              h('input', { value: newTitle, disabled: busy, maxLength: 80, onChange: event => setNewTitle(event.target.value), placeholder: '新目录名称' }),
              button('在此处新建我的目录', { type: 'submit', disabled: busy || !newTitle.trim() }))),
            h('form', { className: 'sales-actions', onSubmit: event => {
              event.preventDefault();
              void commit({ action: 'select', url: pasteUrl, migrateExisting: migrate });
            } },
            h('input', { value: pasteUrl, disabled: busy, onChange: event => setPasteUrl(event.target.value),
              placeholder: '或直接粘贴你的飞书知识库节点链接 https://xxx.feishu.cn/wiki/...' }),
            button('按链接绑定', { type: 'submit', disabled: busy || !pasteUrl.trim() })))),
        message && caption(message, { role: 'status' }));
    }

    function CloseButton({ onClose }) {
      return onClose && h('button', { type: 'button', className: 'sales-icon-button', 'aria-label': '关闭', onClick: onClose },
        icon('M6 6l12 12M18 6L6 18')());
    }

    function Modal({ title, onClose, children, variant }) {
      const dialog = useRef(null);
      useEffect(() => {
        const node = dialog.current;
        if (node) {
          node.showModal();
          node.focus({ preventScroll: true });
        }
        return () => node?.close();
      }, []);
      return h('dialog', { className: 'sales-modal-box', 'data-variant': variant, 'aria-label': title, ref: dialog,
        onCancel: event => { event.preventDefault(); onClose?.(); },
        onClick: event => { if (event.target === event.currentTarget) onClose?.(); } }, children);
    }

    const onboardingLabels = {
      feishu: ['飞书登录', '确认你是公司的人'],
      wecom: ['绑定企业微信', '用自己的企微扫一下'],
      ready: ['开通完成', '进入销售工作台'],
    };
    const stepDone = step => ['done', 'verified'].includes(step.status) || step.id === 'wecom' && step.status === 'pending-verify';
    const onboardingComplete = steps => Boolean(steps?.length && steps.every(stepDone));
    function OnboardingSteps({ initial, steps = initial, name, onClose, onEnter, onRetry, onBack, stateError }) {
      if (!steps?.length || onboardingComplete(steps) && !onEnter) return null;
      return h('main', { className: 'sales-onboarding', 'aria-label': '员工首次登录' },
        h('div', { className: 'sales-onboarding-inner' },
          h('h1', null, '欢迎' + (name ? '，' + name : '')),
          ...steps.map(step => h('p', { key: step.id }, onboardingLabels[step.id]?.[0], ' · ',
            stepDone(step) ? '已完成' : step.message || '待完成')),
          steps.some(step => step.id === 'wecom' && !stepDone(step)) &&
            button('绑定企业微信', { onClick: () => window.dispatchEvent(new Event('sales-binding-required')) }),
          stateError && caption(stateError, { role: 'alert' }),
          stateError && button('重试', { onClick: onRetry }),
          onEnter && button('进入工作台', { onClick: onEnter }),
          onBack && quietButton('返回', { onClick: onBack }),
          onClose && quietButton('退出登录', { onClick: onClose })));
    }

    function useOnboarding(enabled, personId) {
      const [state, setState] = useState({ steps: null, error: '' });
      const [revision, setRevision] = useState(0);
      const [review, setReview] = useState(false);
      const wasPending = useRef(false);
      const ready = onboardingComplete(state.steps);
      useEffect(() => {
        if (!enabled || ready) return;
        const controller = new AbortController();
        let reading = false;
        async function load() {
          if (reading) return;
          reading = true;
          try {
            const result = await salesApi('onboarding', null,
              AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]));
            if (!controller.signal.aborted) {
              const steps = Array.isArray(result.steps) ? result.steps : [];
              if (onboardingComplete(steps) && wasPending.current) setReview(true);
              if (steps.length && !onboardingComplete(steps)) wasPending.current = true;
              setState({ steps, canEnterWorkbench: result.canEnterWorkbench === true, error: '' });
            }
          } catch (failure) {
            if (!controller.signal.aborted) setState(current => ({ ...current,
              ...(failure.status === 404 ? { steps: [], error: '' } : { error: failure.message }) }));
          } finally { reading = false; }
        }
        void load();
        const timer = window.setInterval(load, 15000);
        const onFocus = () => { if (!document.hidden) void load(); };
        window.addEventListener('focus', onFocus);
        return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
      }, [enabled, personId, ready, revision]);
      return { ...state, complete: ready && !review, review,
        enter: () => setReview(false), retry: () => setRevision(value => value + 1) };
    }

    async function copyText(value) {
      try { await navigator.clipboard.writeText(value); return true; } catch { return false; }
    }

    function CopyRow({ label, value }) {
      const [done, setDone] = useState('');
      return h('div', { className: 'sales-setting-row' },
          h('span', null, h('span', null, label), label === '当前出口 IP' &&
            h('small', null, '复制后填到企微后台：应用管理 → 自建应用 → 企业可信 IP')),
        h('span', { className: 'sales-actions' },
          h('code', { style: { fontSize: '13px', background: 'var(--soft)', borderRadius: '8px', padding: '4px 8px', overflowWrap: 'anywhere' } }, value),
          button(done || '复制', { onClick: async () => {
            setDone(await copyText(value) ? '已复制' : '请手动复制');
            window.setTimeout(() => setDone(''), 2000);
          } })));
    }

    function initialValues(fields = []) {
      return Object.fromEntries(fields.map(field => [field.key,
        field.type === 'secret' ? '' : field.type === 'toggle' ? Boolean(field.value) : field.value ?? '']));
    }

    function SetupField({ field, value, onChange, disabled }) {
      const id = 'setup-' + field.key;
      const common = { id, name: field.key, disabled };
      let control;
      if (field.type === 'toggle') {
        control = h('input', { ...common, type: 'checkbox', checked: Boolean(value), onChange: event => onChange(event.target.checked) });
      } else if (field.type === 'select') {
        control = h('select', { ...common, value: value ?? '', onChange: event => onChange(event.target.value), style: { width: '260px' } },
          ...(field.options || []).map(option => h('option', { key: option.value, value: option.value }, option.label)));
      } else {
        const secretSet = field.type === 'secret' && field.value?.set;
        control = h('input', {
          ...common, autoComplete: 'off', value: value ?? '', style: { width: '260px', height: '32px' },
          type: field.type === 'secret' ? 'password' : ['number', 'time'].includes(field.type) ? field.type : 'text',
          placeholder: field.type === 'secret' ? (secretSet ? '已填写，留空表示不修改' : '请粘贴') : '',
          onChange: event => onChange(event.target.value),
        });
      }
      return h('div', { className: 'sales-setting-row' },
        h('label', { htmlFor: id }, h('span', null, field.label + (field.required ? ' *' : '')), field.help && h('small', null, field.help)),
        control);
    }

    function SetupStep({ step, onStep, onConnect, requestSetup = body => salesApi('setup', body) }) {
      const [draft, setDraft] = useState(null);
      const [busy, setBusy] = useState('');
      const [note, setNote] = useState(null);
      const [groups, setGroups] = useState(null);
      const [groupId, setGroupId] = useState('');
      const fields = (step.fields || []).map(field => groups && ['chatId', 'dailyChatId', 'bChatId', 'cChatId'].includes(field.key) ? { ...field,
        options: [...field.options, ...groups.filter(group => !field.options.some(option => option.value === group.chatId))
          .map(group => ({ value: group.chatId, label: group.name }))] } : field);
      const baseline = initialValues(fields);
      const values = { ...baseline, ...draft?.values };
      const version = draft?.version ?? step.version;
      function edit(key, value) {
        setDraft(current => {
          const changed = { ...current?.values, [key]: value };
          if (value === baseline[key]) delete changed[key];
          return Object.keys(changed).length ? { version: current?.version ?? step.version, values: changed } : null;
        });
      }
      function mergeGroup(result) {
        setDraft(current => {
          if (!current) return null;
          const values = { ...current.values };
          delete values.chatId;
          return Object.keys(values).length ? { version: result.version, values } : null;
        });
        setGroups(null);
        onStep(result);
      }
      async function run(label, body, after) {
        setBusy(label);
        setNote(null);
        try {
          const result = await requestSetup(body);
          if (after) after(result); else onStep(result, body.action !== 'save');
          return result;
        } catch (error) {
          setNote({ text: error.message, error: true });
          return null;
        } finally { setBusy(''); }
      }
      async function saveAndCheck(event) {
        event.preventDefault();
        const saved = await run('保存中…', { action: 'save', step: step.id, values: draft?.values || {}, version });
        if (!saved) return;
        setDraft(null);
        const checked = await run('检测中…', { action: 'check', step: step.id, version: saved.version });
        if (checked) setNote({ text: checked.status === 'ok' ? '已保存，检测通过' : '已保存，检测结果见下方' });
      }
      const actions = step.actions || [];
      return h('div', { className: 'sales-setup-step', 'aria-busy': Boolean(busy) },
        note && h('p', { className: 'sales-feedback', 'data-error': note.error, role: note.error ? 'alert' : 'status' }, note.text),
        fields.length > 0 && h('form', { id: 'sales-setup-form', onSubmit: event => void saveAndCheck(event) },
          ...fields.map(field => h(Fragment, { key: field.key },
            field.key === 'bChatId' && h('h3', null, 'B 端 / C 端分群'),
            h(SetupField, { field, value: values[field.key], disabled: Boolean(busy), onChange: value => edit(field.key, value) }),
            field.key === 'dailyCollectAt' && values.dailyCollectAt !== '18:30' &&
              quietButton('恢复默认 18:30', { disabled: Boolean(busy), onClick: () => edit(field.key, '18:30') }))),
          step.id === 'notify' && values.chatId !== values.dailyChatId && (values.chatId || values.dailyChatId) &&
            quietButton('两个播报共用一群', { disabled: Boolean(busy),
              onClick: () => edit(values.chatId ? 'dailyChatId' : 'chatId', values.chatId || values.dailyChatId) })),
        // 技术信息（安装包校验值、证书指纹）收起来，配置后台需要的地址和 IP 照常显示
        ...(step.copy || []).filter(row => !/SHA|指纹|证书/.test(row.label)).map(row => h(CopyRow, { key: row.label, label: row.label, value: row.value })),
        (step.copy || []).some(row => /SHA|指纹|证书/.test(row.label)) && h('details', { className: 'sales-set-tech' }, h('summary', null, '技术信息（一般用不到）'),
          ...step.copy.filter(row => /SHA|指纹|证书/.test(row.label)).map(row => h(CopyRow, { key: row.label, label: row.label, value: row.value }))),
        step.qr && h('div', { className: 'sales-setting-row' },
          h('span', null, h('span', null, '员工安装指引二维码'), h('small', null, '在办公内网打开安装指引。')),
          h('img', { alt: '员工安装指引二维码', width: 136, height: 136, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(step.qr) })),
        h('div', { className: 'sales-person', style: { paddingTop: '14px' } }, h('h3', null, '检测结果'),
          h('span', { className: 'sales-actions' },
            ...actions.filter(action => action.id !== 'list-groups').map(action => button(busy === action.label ? '处理中…' : action.label,
              { key: action.id, disabled: Boolean(busy) || action.disabled || (action.id === 'test-notify' && Boolean(draft?.values.chatId !== undefined)),
                onClick: () => void (action.id === 'create-group' ? run(action.label, { action: action.id, version }, mergeGroup) :
                  action.id === 'test-notify' ? run(action.label, { action: 'test-notify', version }, result => setNote({
                    text: (result.patched ? '群通知验证卡已发送并更新' : '群通知验证卡已发送，卡片更新失败') + ' · ' + result.mentionNote,
                    error: !result.patched })) : run(action.label, { action: action.id })) })),
            actions.some(action => action.id === 'list-groups') && button('选择播报群', { disabled: Boolean(busy),
              onClick: () => void run('读取群…', { action: 'list-groups' }, result => setGroups(result.groups || [])) }),
            quietButton(busy === '检测中…' ? '检测中…' : '重新检测', { disabled: Boolean(busy), onClick: () => void run('检测中…', { action: 'check', step: step.id }) }))),
        groups && (groups.length ? h('div', { className: 'sales-actions' },
          h('select', { value: groupId, onChange: event => setGroupId(event.target.value), 'aria-label': '播报群' },
            h('option', { value: '' }, '选择一个群'), ...groups.map(group => h('option', { key: group.chatId, value: group.chatId }, group.name))),
          button('使用这个群', { className: 'sales-button sales-primary', disabled: !groupId || Boolean(busy),
            onClick: () => void run('保存群…', { action: 'select-group', chatId: groupId, version }, mergeGroup) }))
          : caption('机器人还不在任何群里：先在飞书新建群「销售通知播报」，把应用机器人拉进群，再点「选择播报群」。')),
        (step.checks || []).length ? h('ul', { className: 'sales-items', style: { gap: '6px' } },
          ...step.checks.map(check => h('li', { key: check.id, style: { display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '6px 0' } },
            pill(stateText[check.status] || stateText.todo, toneOf(check.status)),
            h('span', { style: { display: 'grid', gap: '2px', minWidth: 0 } }, h('span', null, check.label),
              check.message && caption(check.message),
              check.fix && check.status !== 'ok' && caption('怎么处理：' + check.fix)))))
          : caption('还没有检测。'),
        h('div', { className: 'sales-actions sales-settings-footer' },
          fields.length > 0 && h('button', { type: 'submit', form: 'sales-setup-form', className: 'sales-button sales-primary',
            disabled: Boolean(busy) }, busy || '保存并检测')));
    }

    const setupLabels = { feishu: '公司飞书', wecom: '企业微信', tables: '飞书表格', notify: '消息提醒', model: 'AI 模型' };
    const setupIcons = { feishu: 'message', wecom: 'chat', tables: 'overview', notify: 'zap', model: 'sparkle' };
    const setupBlurbs = {
      feishu: '用公司飞书登录工作台，读写飞书表格和知识库。', wecom: '读取企业微信里的客户和聊天。',
      tables: '客户和日报写进哪几张飞书表，字段齐不齐。', notify: '客户等太久没人回时，在飞书群里提醒。',
      model: '画像、回复、跟进判断都用这个 AI 模型。',
    };
    // 一项连接的问题摘要：取第一条没通过的检测
    const stepIssue = step => {
      const bad = (step.checks || []).find(check => check.status !== 'ok');
      if (!bad) return step.status === 'ok' ? '正常' : step.message || '还没检测';
      // 长长的字段名、成员编号列表收成一句话
      const missing = /缺少字段[：:] *(.+)/.exec(bad.message || '');
      const text = missing ? '缺 ' + missing[1].split(/[、,，]/).filter(Boolean).length + ' 个字段' : String(bad.message || '');
      return bad.label + (text ? '：' + (text.length > 48 ? text.slice(0, 48) + '…' : text) : '');
    };

    function ConnectOverview({ steps, onOpen }) {
      const pending = steps.filter(step => step.status !== 'ok');
      const fine = steps.filter(step => step.status === 'ok');
      return h('div', { className: 'sales-set-stack' },
        pending.length > 0 && h('div', { className: 'sales-set-list' }, ...pending.map(step =>
          h('button', { key: step.id, type: 'button', className: 'sales-set-issue', 'data-tone': toneOf(step.status), onClick: () => onOpen(step.id) },
            h('span', { className: 'sales-set-issue-icon' }, glyph(setupIcons[step.id] || 'plug', 18)),
            h('span', { className: 'sales-set-issue-text' }, h('strong', null, setupLabels[step.id] || step.title), h('small', null, stepIssue(step))),
            h('span', { className: 'sales-set-issue-go' }, '去处理 ›')))),
        fine.length > 0 && h(Fragment, null,
          pending.length > 0 && h('p', { className: 'sales-set-caption' }, '正常的'),
          h('div', { className: 'sales-set-grid' }, ...fine.map(step =>
            h('button', { key: step.id, type: 'button', className: 'sales-set-ok', onClick: () => onOpen(step.id) },
              h('span', null, glyph(setupIcons[step.id] || 'plug', 16), setupLabels[step.id] || step.title),
              h('small', null, '正常'))))));
    }

    // 设置页：整页显示（不再是弹窗）。左边菜单分「我的 / 公司 / 团队」，右边统一「标题 + 说明 + 卡片」。
    function SetupWizard({ initial = null, admin = true, section = '', sections = [], onSelect, renderSection,
      onClose, onLogout, onSetupChanged, onConnect }) {
      const [setup, setSetup] = useState(initial);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        if (initial || !admin) return;
        const controller = new AbortController();
        salesApi('setup', null, controller.signal).then(result => {
          if (!controller.signal.aborted) { setError(''); setSetup(result); }
        }, failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
      }, [admin, revision]);
      const steps = admin ? setup?.steps || [] : [];
      const connections = steps.filter(item => item.id !== 'notify');
      const pendingCount = connections.filter(step => step.status !== 'ok').length;
      const connectionLink = section !== 'notify' && Object.hasOwn(setupLabels, section);
      const current = sections.find(([id]) => id === (connectionLink ? 'connect' : section)) || sections[0] || [];
      const selected = current[0];
      const step = selected === 'notify' ? steps.find(item => item.id === 'notify') : selected === 'connect' ? connections.find(item => item.id === section) : null;
      function replace(next, checkCompletion = true) {
        if (next?.id) setSetup(previous => ({ ...previous, steps: previous.steps.map(item => item.id === next.id ? next : item) }));
        if (checkCompletion) void onSetupChanged?.();
      }
      const groups = ['我的', '公司', '团队'];
      const heading = step && selected === 'connect' ? setupLabels[step.id] || step.title : current[1] || '设置';
      const blurb = step && selected === 'connect' ? setupBlurbs[step.id] || '' : current[4] || '';
      return h('div', { className: 'sales-set' },
        h('nav', { className: 'sales-set-nav', 'aria-label': '设置' },
          h('h2', null, '设置'),
          ...groups.flatMap(group => {
            const items = sections.filter(row => row[2] === group);
            return items.length ? [h('span', { key: 'g-' + group, className: 'sales-set-group' }, group),
              ...items.map(([id, label, , icon]) => h('button', { key: id, type: 'button', className: 'sales-set-item',
                'aria-current': id === selected ? 'page' : undefined, onClick: () => onSelect?.(id) },
                glyph(icon || 'overview', 16), h('span', null, label),
                id === 'connect' && pendingCount > 0 && h('small', { className: 'sales-set-badge' }, pendingCount)))] : [];
          }),
          onLogout && h('button', { type: 'button', className: 'sales-set-item sales-set-logout',
            onClick: async () => await askConfirm('确定退出登录？退出后要重新用飞书扫码登录。') && onLogout() }, glyph('back', 16), h('span', null, '退出登录'))),
        h('main', { className: 'sales-set-main' },
          h('header', { className: 'sales-set-head' },
            h('span', { className: 'sales-set-close' }, h(CloseButton, { onClose })),
            step && selected === 'connect' && h('button', { type: 'button', className: 'sales-set-crumb', onClick: () => onSelect?.('connect') }, '‹ 连接'),
            h('div', { className: 'sales-set-title' }, h('h1', null, heading),
              selected === 'connect' && !step && steps.length > 0 && h('span', { className: 'sales-pill', 'data-tone': pendingCount ? 'orange' : 'green' },
                pendingCount ? pendingCount + ' 项要处理' : '全部正常'),
              step && h('span', { className: 'sales-pill', 'data-tone': toneOf(step.status) }, stateText[step.status] || '还没检测')),
            blurb && h('p', null, blurb)),
          selected === 'connect' || selected === 'notify'
            ? (step ? h(SetupStep, { key: step.id, step, onStep: replace, onConnect })
              : selected === 'connect' && connections.length ? h(ConnectOverview, { steps: connections, onOpen: onSelect })
              : error ? h(Fragment, null, caption(error, { role: 'alert' }), button('重新读取', { onClick: () => setRevision(value => value + 1) }))
              : caption('正在读取连接状态…', { role: 'status' }))
            : renderSection?.(selected)));
    }

    function AiShadowSettings() {
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      useEffect(() => { salesApi('ai-shadow').then(setState, failure => setError(failure.message)); }, []);
      async function save(body) {
        setBusy(true);
        setError('');
        try { setState(await salesApi('ai-shadow', body)); } catch (failure) { setError(failure.message); } finally { setBusy(false); }
      }
      if (!state) return error ? caption(error, { role: 'alert' }) : caption('正在读取…');
      const labels = { communication: '有效沟通', appointment: '约了时间', diagnosis: '做完诊断', grade: '客户等级' };
      const choose = async mode => {
        if (mode === state.mode) return;
        if (mode === 'auto' && !(await askConfirm('改成「AI 有把握的直接算」后，从今天起 AI 把握高的判断会直接记进日报，确定吗？'))) return;
        void save({ action: 'set-mode', mode });
      };
      const option = (mode, title, note) => h('button', { type: 'button', className: 'sales-set-choice', 'aria-pressed': state.mode === mode,
        disabled: busy, onClick: () => choose(mode) }, h('strong', null, title), h('small', null, note));
      return h('div', { className: 'sales-set-stack' },
        error && caption(error, { role: 'alert' }),
        h('section', { className: 'sales-set-card' }, h('h3', null, 'AI 的判断怎么算进日报'),
          h('div', { className: 'sales-set-choices' },
            option('shadow', '先给建议，销售确认后才算', '稳妥。AI 只给建议，销售点确认才记进日报。'),
            option('auto', 'AI 有把握的直接算', '省事。AI 把握高的判断直接记进日报，拿不准的仍要人确认。')),
          h('p', { className: 'sales-set-hint' }, '客户自己说出来的资料（科目、城市、学员人数等）不管选哪种，都会自动记进客户档案。')),
        h('section', { className: 'sales-set-card' }, h('h3', null, 'AI 判断准不准'),
          h('ul', { className: 'sales-set-rows' }, ...Object.entries(labels).map(([key, label]) => {
            const row = state.stats?.[key] || {};
            return h('li', { key }, h('span', null, h('b', null, label),
              h('small', null, 'AI 判断了 ' + (row.judged || 0) + ' 次，人工核对过 ' + (row.reviewed || 0) + ' 次')),
            h('span', { className: 'sales-set-rate' }, row.rate == null ? '还没人核对' : '和人一致 ' + Math.round(row.rate * 100) + '%'));
          })),
          state.daily && h('p', { className: 'sales-set-hint' }, '今天 AI 用了 ' + state.daily.used + ' 次，' + (state.daily.limit ? '每天最多 ' + state.daily.limit + ' 次' : '不限次数') +
            (state.daily.paused ? '，已暂停，' + when(state.daily.pausedUntil) + ' 恢复' : '') + '。',
            state.daily.paused && quietButton('立即恢复', { disabled: busy, onClick: () => void save({ action: 'resume-model' }) }))));
    }
    const automationLabels = {
      autoAdoptInternal: 'AI 的建议自动采用（只影响内部）',
      autoPublishFeishuDossier: '客户档案自动写进飞书',
      autoUploadDaily: '日报自动上传',
      autoQualityAlert: '发现销售严重问题时自动提醒',
    };
    const riskLabels = { perfunctory_reply: '回复太敷衍', over_promise: '承诺说过头',
      missing_discovery: '有关键问题没问', contact_limit_breach: '违反联系限制' };
    const tableLabels = { leadsTable: '新客户表', wecomTable: '企微客户表', masterTable: '客户主表', dailyTable: '日报表', focusTable: '重点客户表' };
    const boardStatus = { ok: '可用', delayed: '数据还没更新完', unconfigured: '待接入', forbidden: '无权限' };
    const qualityText = { perfunctory_reply: '有回复太敷衍', over_promise: '有承诺说过头了', missing_discovery: '有关键问题没问', contact_limit_breach: '联系了说过别联系的客户' };
    const attendanceLabels = { present: '出勤', late: '迟到', absent: '缺勤', leave: '请假', 'off-duty': '休息', unknown: '未知' };
    const boardTime = (value, timezone) => value && safeDate(value) ? new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(value)) : '—';

    function BusinessProfileSettings() {
      const [saved, setSaved] = useState(null);
      const [draft, setDraft] = useState(null);
      const [preview, setPreview] = useState(null);
      const [feedback, setFeedback] = useState(null);
      const [busy, setBusy] = useState(false);
      async function load() {
        try {
          const profile = await salesApi('business-profile');
          setSaved(profile);
          setDraft(profile);
          setFeedback(null);
        } catch (error) { setFeedback({ error: true, text: error.message }); }
      }
      useEffect(() => { void load(); }, []);
      const update = (key, value) => setDraft(current => ({ ...current, [key]: value }));
      const field = (label, props) => h('label', { className: 'sales-set-field', key: label }, label,
        h('input', { className: 'sales-set-input', disabled: busy, ...props }));
      const text = (label, value, change) => field(label, { value, onChange: event => change(event.target.value) });
      const number = (label, value, change, min, max, step = 1) =>
        field(label, { type: 'number', min, max, step, value, onChange: event => change(Number(event.target.value)) });
      const list = (label, values, change) => field(label, { defaultValue: values.join('、'),
        onBlur: event => change(event.target.value.split(/[、,，\n]+/).map(item => item.trim()).filter(Boolean)) });
      const group = (title, ...children) => h('fieldset', { className: 'sales-config-group' }, h('legend', null, title), ...children);
      async function submit(action) {
        setBusy(true);
        setFeedback(null);
        try {
          if (action === 'preview-products') {
            setPreview(await salesApi('business-profile', { action, products: draft.products }));
          } else {
            const values = Object.fromEntries(Object.entries(draft).filter(([key, value]) =>
              key !== 'revision' && JSON.stringify(saved[key]) !== JSON.stringify(value)));
            const profile = await salesApi('business-profile', { action, revision: saved.revision, profile: values });
            setSaved(profile);
            setDraft(profile);
            setPreview(null);
            setFeedback({ text: '已保存，新规则从现在开始生效。' });
          }
        } catch (error) { setFeedback({ error: true, text: error.message }); }
        finally { setBusy(false); }
      }
      if (!draft) return caption(feedback?.text || '正在读取…', { role: feedback?.error ? 'alert' : 'status' });
      const product = (index, key, value) => {
        update('products', draft.products.map((row, i) => i === index ? { ...row, [key]: value } : row));
        setPreview(null);
      };
      const configure = (group, name, value) => update(group, { ...draft[group], [name]: value });
      const mappedField = (group, name) => field(name, { value: draft.feishu[group]?.[name] || '', placeholder: name,
        onChange: event => {
          const fields = { ...draft.feishu[group] };
          if (event.target.value) fields[name] = event.target.value;
          else delete fields[name];
          configure('feishu', group, fields);
        } });
      const stageNames = { initial: '刚加上时要问', evaluation: '了解需求时要问', proposal: '报价时要问' };
      return h('div', { className: 'sales-daily sales-business-center', key: saved.revision },
        caption('这里定的是全公司的规则：卖哪些产品、客户怎么分 S/A/B/C、销售必须问哪些问题。改完记得点最下面的「保存」。'),
        group('公司信息',
          text('公司名称', draft.companyName, value => update('companyName', value)),
          text('部门名称', draft.departmentName, value => update('departmentName', value))),
        group('我们卖的产品',
          caption('AI 会按这里的名字和叫法，认出客户聊的是哪个产品。'),
          text('产品资料库（飞书知识库链接）', draft.knowledge.wikiUrl, value => configure('knowledge', 'wikiUrl', value)),
          ...draft.products.map((row, i) => h('details', { key: i, className: 'sales-config-detail' },
            h('summary', null, row.name || '新产品', row.aliases?.length > 0 && h('small', null, ' · 也叫 ' + row.aliases.slice(0, 3).join('、'))),
            text('名称', row.name, value => product(i, 'name', value)),
            list('客户可能怎么叫它（用顿号隔开）', row.aliases, value => product(i, 'aliases', value)),
            text('产品资料在飞书哪一页', row.knowledgeNode, value => product(i, 'knowledgeNode', value)),
            text('这个产品的销售注意事项在飞书哪一页', row.principlesNode, value => product(i, 'principlesNode', value)),
            text('产品编号（一般不用改）', row.productId, value => product(i, 'productId', value)),
            quietButton('删掉这个产品', { disabled: busy, onClick: () => {
              update('products', draft.products.filter((_, index) => index !== i)); setPreview(null);
            } }))),
          h('div', { className: 'sales-actions' },
            button('加一个产品', { disabled: busy, onClick: () => update('products', [...draft.products,
              { productId: '', name: '', aliases: [], knowledgeNode: '', principlesNode: '' }]) }),
            quietButton('看看以前聊过的能对上哪些产品', { disabled: busy, onClick: () => void submit('preview-products') })),
          preview && h('div', { role: 'status' },
            caption('以前聊过的 ' + preview.opportunities.length + ' 个意向里，能对上产品的有 ' + preview.opportunities.filter(row => row.productId).length + ' 个' +
              (preview.aliases.length ? '；有 ' + preview.aliases.length + ' 个叫法同时指向好几个产品，要改一下' : '')),
            ...preview.aliases.map(row => caption('「' + row.alias + '」同时指向 ' + row.productIds.join('、'), { key: row.alias })),
            h('ul', { className: 'sales-items' }, ...preview.opportunities.map(row =>
              h('li', { key: row.leadId + row.opportunityId }, row.name + ' → ' + (row.productId || '对不上')))))),
        group('客户怎么分 S / A / B / C（全公司统一标准，只看聊天记录）',
          caption('AI 根据聊天和录音转写定级，S、A、B 须有客户原话。人工定过级后，AI 有不同判断会给出可采纳或忽略的建议。'),
          ...[['S', '即将成交', '机构老板说清卡点并主动问产品、价格、开课或线下，或已约电话、到访、谈定金'],
            ['A', '高意向', '机构老板有真实需求，或小机构、个人老师主动问产品。个人老师最高 A'],
            ['B', '有回应', '回复了地区、规模等信息，但还没有说需求'],
            ['C', '低意向或非目标', '只了解、寒暄或明确无意向。家长、同行、其他非目标客户固定 C']]
            .map(([grade, name, rule]) => h('div', { className: 'sales-signal-row', key: grade },
              h('div', { className: 'sales-signal-head' }, h('b', { 'data-grade': grade }, grade), h('span', null, grade + ' 级 · ' + name)),
              caption(rule))),
          caption('S/A 满 1 个工作日待复核，满 2 个工作日降一级（有未来约期期间冻结计时）。B 满 7 天降为 C。上传有客户发言的新截图、新录音或确认等级不变后重新计时。没有依据的客户待评估。')),
        group('销售必须问的问题',
          caption('AI 抽查聊天时，会看销售有没有问到这些。用顿号隔开。'),
          ...Object.entries(draft.quality.discovery).map(([stage, values]) => list(stageNames[stage] || stage,
            values, value => configure('quality', 'discovery', { ...draft.quality.discovery, [stage]: value })))),
        group('自动做的事',
          ...Object.entries(automationLabels).map(([key, label]) => h('label', { key, className: 'sales-actions sales-toggle-row' },
            h('input', { type: 'checkbox', checked: draft.automation[key], disabled: busy,
              onChange: event => configure('automation', key, event.target.checked) }), label)),
          caption('「自动提醒」要等抽查攒够一定数量、误报够少才会真的发。'),
          field('日报统计及播报截点', { type: 'time', value: draft.daily.cutoff,
            onChange: event => configure('daily', 'cutoff', event.target.value) })),
        group('客户状态怎么自动分',
          number('加好友几天内、还没聊过，算「刚加上」', draft.daily.newDays ?? 2, value => configure('daily', 'newDays', value), 1, 14),
          number('我们发了消息，客户几天没回，算「待二次激活」', draft.daily.waitDays ?? 3, value => configure('daily', 'waitDays', value), 1, 30),
          caption('「已结束」由 DeepSeek 每天 18:30 看聊天判断：客户明确说不需要、买了别家、让别联系才算；客户说「以后再说」会进「待二次激活」并记下再联系的日子。客户删好友也算结束。客户再开口会自动回到「跟进中」。')),
        h('details', { className: 'sales-config-advanced' }, h('summary', null, '高级设置（一般不用动）'),
          group('抽查规则细节',
            ...Object.entries(draft.quality.rules).map(([kind, rule]) => {
              const set = (key, value) => configure('quality', 'rules', { ...draft.quality.rules, [kind]: { ...rule, [key]: value } });
              return h('details', { key: kind, className: 'sales-config-detail' }, h('summary', null, riskLabels[kind]),
                h('label', { className: 'sales-set-field' }, '有多严重', h('select', { className: 'sales-set-input', disabled: busy,
                  value: rule.severity, onChange: event => set('severity', event.target.value) },
                ...[['low', '轻微'], ['medium', '一般'], ['high', '严重']].map(([value, label]) => h('option', { key: value, value }, label)))),
                list('AI 判断时参考的说法', rule.phrases, value => set('phrases', value)),
                list('发现后提醒谁（人员编号）', rule.notifyPeople, value => set('notifyPeople', value)),
                number('至少人工看过几条，才开始自动提醒', rule.minSamples, value => set('minSamples', value), 1, 10000),
                number('最多允许多少误报（0.1 就是 10%）', rule.maxFalsePositiveRate, value => set('maxFalsePositiveRate', value), 0, 1, 0.01),
                number('误报到几次就先暂停', rule.pauseFalsePositives, value => set('pauseFalsePositives', value), 1, 10000),
                number('其中企微聊天至少几条', rule.minPerSource.wecom, value => set('minPerSource', { ...rule.minPerSource, wecom: value }), 0, 10000),
                number('其中电话至少几条', rule.minPerSource.call, value => set('minPerSource', { ...rule.minPerSource, call: value }), 0, 10000));
            })),
          group('飞书表格和字段名',
            caption('只有飞书表格改了名字或换了表，才需要改这里。'),
            ...Object.entries(tableLabels).map(([key, label]) => text(label, draft.feishu.tables[key] || '',
              value => configure('feishu', 'tables', { ...draft.feishu.tables, [key]: value }))),
            h('details', { className: 'sales-config-detail' }, h('summary', null, '客户主表的列名'),
              ...['同步键', '客户 ID', '客户称呼', '负责人', '当前进度', '最新跟进情况', '最新客户画像', '正式评级',
                '评级建议', '下一步', '计划日期', '最后同步时间', '接待员工', '首联状态', '首联时间', '下次跟进时间',
                '最近联系时间', '评级依据'].map(name => mappedField('masterFields', name))),
            h('details', { className: 'sales-config-detail' }, h('summary', null, '日报表的列名'),
              ...['同步键', '日期', '销售', '新加好友', '有效沟通', '打电话',
                '成交单数', '成交金额', '收款金额', '数据状态']
                .map(name => mappedField('dailyFields', name)))),
          group('其他',
            text('时区', draft.timezone, value => update('timezone', value)),
            number('飞书资料缓存多久（秒）', draft.knowledge.ttlSeconds, value => configure('knowledge', 'ttlSeconds', value), 0, 3600),
            text('抽查规则版本号', draft.quality.ruleVersion, value => configure('quality', 'ruleVersion', value)))),
        h('div', { className: 'sales-actions sales-config-save' },
          button(busy ? '正在保存…' : '保存', { className: 'sales-button sales-primary', disabled: busy, onClick: () => void submit('save') }),
          quietButton('撤销没保存的改动', { disabled: busy, onClick: () => void load() })),
        feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status' }));
    }

    function QualityReviews({ initialId, onCustomer, people }) {
      const [state, setState] = useState(null);
      const [kind, setKind] = useState('all');
      const [who, setWho] = useState('all');
      const [pendingOnly, setPendingOnly] = useState(false);
      const [shown, setShown] = useState(20);
      const [proof, setProof] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const refresh = () => salesApi('behavior-quality').then(setState, failure => setError(failure.message));
      useEffect(() => { void refresh(); }, []);
      async function review(id, action, verdict) {
        setBusy(true);
        setError('');
        try {
          const result = await salesApi('behavior-quality', { id, action, verdict });
          if (action === 'evidence') setProof(result);
          else { setProof(null); await refresh(); }
        } catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      async function resume(category) {
        setBusy(true);
        setError('');
        try { await salesApi('behavior-quality', { action: 'resume-category', category }); await refresh(); }
        catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      // 列表：人名代替内部编号；按类型、按人、是否已核对筛选；一次显示 20 条
      const nameOf = id => people?.get(id) || '同事';
      const all = state?.rows.slice().sort((a, b) => Number(b.id === initialId) - Number(a.id === initialId)) || [];
      const peopleIn = [...new Set(all.map(row => row.personId))];
      const rows = all.filter(row => (kind === 'all' || row.category === kind) && (who === 'all' || row.personId === who) &&
        (!pendingOnly || !row.verdict));
      const chip = (active, label, onClick, count) => h('button', { type: 'button', className: 'sales-grade-chip', 'aria-pressed': active, onClick },
        label, count != null && h('small', null, count));
      return h('div', { className: 'sales-set-stack', 'aria-label': '销售行为抽查' },
        error && caption(error, { role: 'alert' }),
        state && h('div', { className: 'sales-set-grid' }, ...Object.entries(state.gates).map(([key, gate]) =>
          h('div', { className: 'sales-set-ok sales-set-gate', key },
            h('span', null, riskLabels[key]),
            h('small', null, (gate.paused ? '提醒已暂停' : gate.ready ? '会发提醒' : '先试运行，不发提醒') +
              ' · 看过 ' + gate.reviewed + ' 条 · 误报 ' + gate.falsePositives),
            state.canResume && gate.paused && quietButton('恢复提醒', { disabled: busy, onClick: () => void resume(key) })))),
        initialId && !all.some(row => row.id === initialId) && button('看看提醒的依据',
          { disabled: busy, onClick: () => void review(initialId, 'evidence') }),
        state && all.length > 0 && h('section', { className: 'sales-set-card' },
          h('div', { className: 'sales-set-filters' },
            h('div', { className: 'sales-grade-filter' }, h('span', null, '类型'), chip(kind === 'all', '全部', () => { setKind('all'); setShown(20); }, all.length),
              ...Object.keys(state.gates).map(key => chip(kind === key, riskLabels[key], () => { setKind(key); setShown(20); },
                all.filter(row => row.category === key).length))),
            h('div', { className: 'sales-grade-filter' }, h('span', null, '销售'),
              h('select', { value: who, onChange: event => { setWho(event.target.value); setShown(20); } },
                h('option', { value: 'all' }, '全部'), ...peopleIn.map(id => h('option', { key: id, value: id }, nameOf(id)))),
              h('label', { className: 'sales-set-switch' }, h('input', { type: 'checkbox', checked: pendingOnly, onChange: event => setPendingOnly(event.target.checked) }),
                h('span', null, '只看还没核对的')))),
          rows.length ? h('ul', { className: 'sales-set-rows' }, ...rows.slice(0, shown).map(row => h('li', { key: row.id },
            h('span', null, h('b', null, riskLabels[row.category]), h('small', null, nameOf(row.personId) + ' · ' + when(row.at))),
            row.verdict ? pill(row.verdict === 'confirmed' ? '属实' : '误报', row.verdict === 'confirmed' ? 'red' : '')
              : quietButton('核对原文', { disabled: busy, onClick: () => void review(row.id, 'evidence') }))))
            : caption('没有符合条件的记录。'),
          rows.length > shown && quietButton('再显示 20 条（还有 ' + (rows.length - shown) + ' 条）', { onClick: () => setShown(value => value + 20) })),
        state && !all.length && caption('现在没有要核对的。'),
        proof && h(Modal, { title: '抽查依据', onClose: () => setProof(null) },
          h('div', { className: 'sales-daily' },
            proof.proof.excerpts ? h('ul', { className: 'sales-items' }, ...proof.proof.excerpts.map(row =>
              h('li', { key: row.ref }, caption(row.from + ' · ' + when(row.at) + (row.startSec == null ? '' : ' · 通话 ' + row.startSec + ' 秒')),
                h('blockquote', null, row.quote)))) :
              caption(when(proof.proof.from) + ' 至 ' + when(proof.proof.to) + ' · ' +
                ({ initial: '初次接触', evaluation: '需求评估', proposal: '方案报价' })[proof.proof.stage] +
                ' · 必问 ' + proof.proof.checklist.join('、') + ' · 可能漏问 ' + proof.proof.missing.join('、')),
            h('div', { className: 'sales-actions' },
              button('确认属实', { disabled: busy, onClick: () => void review(proof.id, 'review', 'confirmed') }),
              quietButton('误报忽略', { disabled: busy, onClick: () => void review(proof.id, 'review', 'false_positive') }),
              onCustomer && quietButton('打开客户会话', { onClick: () => onCustomer(proof.customerId) })))));
    }

    function BossBoard({ onCustomer, qualityId, onQuality }) {
      const [range, setRange] = useState('today');
      const [board, setBoard] = useState(null);
      const [error, setError] = useState('');
      const [refresh, setRefresh] = useState(0);
      const [showQuality, setShowQuality] = useState(Boolean(qualityId));
      useEffect(() => {
        const controller = new AbortController();
        setError('');
        setBoard(null);
        salesApi('boss-board?range=' + range, null, controller.signal).then(setBoard, failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
      }, [range, refresh]);
      const renderMetrics = (metrics, label) => h('div', { className: 'sales-board-metrics', 'aria-label': label },
        ...metrics.map(row => h('div', { key: row.metricId, className: 'sales-stat', title: row.definition, 'data-tone': row.tone },
          h('span', null, row.label), h('strong', null, row.value === null ? '—' : row.value + ' ' + row.unit),
          row.note && caption(row.note))));
      return h('div', { className: 'sales-boss-board' },
        h('header', { className: 'sales-person' }, h('h2', null, '老板看板'),
          h('div', { className: 'sales-chips', role: 'group', 'aria-label': '统计日期' },
            ...[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([value, label]) =>
              h('button', { key: value, type: 'button', className: 'sales-chip', 'aria-pressed': range === value,
                onClick: () => setRange(value) }, label)),
            quietButton('刷新', { onClick: () => setRefresh(value => value + 1) }))),
        error ? caption(error, { role: 'alert' }) : !board ? caption('正在汇总各部门数据…', { role: 'status' }) :
          caption(board.period.from + ' 至 ' + board.period.to + ' · ' + board.timezone),
        (board?.departments || []).some(dept => dept.status === 'unconfigured') && caption(
          (board.departments.filter(dept => dept.status === 'unconfigured').map(dept => dept.label).join('、')) + ' 还没接入，接入后会显示在这里。'),
        ...(board?.departments || []).filter(dept => !['unconfigured', 'forbidden'].includes(dept.status)).map(dept => h('section', { key: dept.department,
          className: 'sales-board-card', 'data-state': dept.status },
          h('header', { className: 'sales-person' }, h('div', { className: 'sales-actions' },
            dept.department === 'sales' ? salesIcon() : peopleIcon(), h('h3', null, dept.label)),
            pill(boardStatus[dept.status], dept.status === 'ok' ? 'green' : ''),
            dept.watermark && caption('数据截至 ' + boardTime(dept.watermark, dept.timezone))),
          dept.metrics.length > 0 && renderMetrics(dept.metrics.filter(row => !row.metricId.includes('.funnel.')), '部门指标'),
          dept.department === 'sales' && dept.metrics.length > 0 && h(Fragment, null,
            h('h4', null, '成交漏斗'), renderMetrics(dept.metrics.filter(row => row.metricId.includes('.funnel.')), '成交漏斗'),
            dept.focus && h('details', { className: 'sales-disclosure' }, h('summary', null, 'S/A 重点客户 · ' + dept.focus.length),
              h('ul', { className: 'sales-items' }, ...dept.focus.map(row => h('li', { key: row.id, className: 'sales-list-line' },
                button(row.name, { onClick: () => onCustomer(row.id) }), pill(row.grade), caption(row.nextAt || '待安排')))))),
          dept.members.length > 0 && h('div', { className: 'sales-daily-table' },
            h('table', { 'aria-label': dept.label + '人员工作态' },
              h('thead', null, h('tr', null, ...['人员', ...(dept.members.some(row => row.attendance !== 'unknown') ? ['考勤'] : []), ...(dept.department === 'sales' ? [] : ['电脑', '最近同步']), '今天做了', '日报'].map(label => h('th', { key: label }, label)))),
              h('tbody', null, ...dept.members.map(row => h('tr', { key: row.personId },
                h('th', { scope: 'row' }, row.name), dept.members.some(person => person.attendance !== 'unknown') && h('td', null, attendanceLabels[row.attendance]),
                dept.department !== 'sales' && h('td', null, row.deviceOnline === null ? '—' : row.deviceOnline ? '在线' : '离线'),
                dept.department !== 'sales' && h('td', null, boardTime(row.lastSyncAt, dept.timezone)),
                h('td', null, row.businessActivity ? '跟进 ' + row.businessActivity.followed + ' · 电话 ' + row.businessActivity.phoneCalls : '—'),
                h('td', null, row.daily || '—')))))),
          dept.alerts.length > 0 && h('div', { className: 'sales-board-alerts' }, h('h4', null, '需要留意 · ' + dept.alerts.length),
            h('ul', { className: 'sales-items' }, ...dept.alerts.map((row, index) =>
            h('li', { key: row.id || row.category + row.personId + index, className: 'sales-board-alert', 'data-kind': row.category },
              h('i', { 'aria-hidden': true }),
              h('span', null, h('strong', null, dept.members.find(person => person.personId === row.personId)?.name || '某位同事'),
                ' ' + (({ daily: '的日报：' + row.label, sla: '有客户回复超时' })[row.category] || '：' + (qualityText[row.riskCategory] || row.label)) +
                (row.count ? '（' + row.count + ' 次）' : '') + (row.at && row.category === 'quality' ? ' · ' + boardTime(row.at, dept.timezone) : '')),
              row.category === 'quality' && quietButton('看看', { onClick: () => { setShowQuality(true); onQuality?.(row.id); } }))))))),
        showQuality && h(QualityReviews, { initialId: qualityId, onCustomer }));
    }
    const timestamp = value => typeof value === 'number' ? value : Date.parse(value);
    const minutesSince = value => Number.isFinite(timestamp(value)) ? Math.max(0, Math.round((Date.now() - timestamp(value)) / 60000)) : null;
    const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const dateKey = at => Number.isFinite(timestamp(at)) ? new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(timestamp(at))) : '';


    function customerState(item) {
      const due = typeof item.nextAt === 'string' ? item.nextAt.slice(0, 10) : '';
      if (due && item.queueStatus !== 'closed') {
        const today = todayKey();
        if (due < today) return { text: '过了该跟的日子', tone: 'red' };
        if (due === today) return { text: '今天该跟了', tone: 'red' };
      }
      return { text: queueLabel(item), tone: '' };
    }

    const recentChatsFor = item => item.chatFacts?.recent ?? item.profile?.chats ?? [];
    function lastCustomerChat(item) {
      return recentChatsFor(item).reduce((latest, chat) => {
        if (!chat.text?.trim()) return latest;
        return !latest || (Date.parse(chat.at) || 0) >= (Date.parse(latest.at) || 0) ? chat : latest;
      }, null);
    }
    function customerDescription(item, manager) {
      const last = lastCustomerChat(item);
      const speaker = last?.direction === 'outgoing' || ['我', '销售'].includes(last?.from) ? '销售' : '客户';
      return [item.nextStep?.trim() || (last && speaker + '：' + last.text.trim()) || item.source, manager && item.owner?.name]
        .filter(Boolean).join(' · ') || '暂无记录';
    }

    const daysAgo = at => { const n = Date.parse(at); if (!Number.isFinite(n)) return ''; const d = Math.floor((Date.now() - n) / 86400000);
      return d <= 0 ? '今天' : d === 1 ? '昨天' : d + ' 天前'; };
    const monthDay = at => { const d = new Date(at); return Number.isFinite(d.getTime()) ? (d.getMonth() + 1) + '/' + d.getDate() : ''; };
    // 最近一次转到现在这位负责人手里的移交
    const transferIn = item => (item.transfers || []).filter(row => row.to?.id === item.owner?.id).at(-1);
    function CustomerRow({ item, manager, onOpen }) {
      const state = customerState(item);
      const moved = transferIn(item);
      const grade = displayGrade(item);
      const suggested = !grade && /^[SABC]$/.test(item.suggestedGrade || '') ? item.suggestedGrade : '';
      const purchase = item.purchaseRating?.active;
      const recent = recentChatsFor(item);
      const lastIn = [...recent].reverse().find(chat => chat.direction === 'incoming' && chat.text?.trim());
      const facts = item.chatFacts || {};
      const lastIncomingAt = facts.lastIncomingAt || lastIn?.at;
      const desc = item.headline || (lastIn ? '客户：' + lastIn.text.trim() : item.nextStep?.trim() || item.source || '还没聊过');
      const meta = [item.statusReason && (item.statusUncertain ? item.statusReason + '（同步不全）' : item.statusReason), manager && item.owner?.name, purchase?.name, !item.statusReason && (lastIncomingAt ? '客户' + daysAgo(lastIncomingAt) + '回过' : facts.count ? '客户还没回过' : ''),
        facts.count ? '聊了 ' + facts.count + ' 条' : '', item.gradeOrigin === 'legacy' && grade ? '等级是以前定的' : '',
        purchase?.review && '等级要重新看'].filter(Boolean).join(' · ');
      return h('li', null, h('button', { type: 'button', className: 'sales-item sales-customer-row', 'data-hot': state.hot || undefined, onClick: () => onOpen(item.id) },
        avatarTile(item.name),
        h('span', { className: 'sales-item-main' },
          h('span', { className: 'sales-item-title' }, h('span', null, item.name), grade ? gradeLabel(grade) :
            suggested && h('span', { className: 'sales-grade-suggest', title: 'AI 建议的等级，还没确认' }, 'AI 建议 ' + suggested),
            ...crmGradeMarks(item.chatGrade), moved && h('span', { className: 'sales-transfer-tag', title: moved.via + (moved.by ? ' · ' + moved.by + ' 操作' : '') },
              (manager ? (moved.from?.name || '?') + ' → ' + (moved.to?.name || '?') : '从 ' + (moved.from?.name || '?') + ' 转来') + ' · ' + monthDay(moved.at))),
          h('span', { className: 'sales-item-desc sales-row-headline' }, desc),
          meta && h('span', { className: 'sales-row-meta' }, meta)),
        h('span', { className: 'sales-item-side' },
          h('span', { className: 'sales-pill', 'data-tone': state.tone }, state.text),
          // 只是提示：沟通中的重点客户 7 天没上传聊天截图，不拦截任何操作
          item.screenshotUpload?.suggested && h('span', { className: 'sales-pill', 'data-tone': 'blue', title: '这位客户沟通较多，近 7 天没有上传聊天截图' }, '建议上传截图'),
          item.nextAt ? h('span', null, '下次 ' + item.nextAt.slice(5, 10).replace('-', '/')) :
            facts.lastAt && h('span', null, daysAgo(facts.lastAt)))));
    }

    // 被转走的客户：只读，能看到转给了谁、以前最后聊了什么
    function TransferredAwayRow({ row }) {
      return h('li', null, h('details', { className: 'sales-item sales-away-row' },
        h('summary', null, avatarTile(row.name),
          h('span', { className: 'sales-item-main' },
            h('span', { className: 'sales-item-title' }, h('span', null, row.name), h('span', { className: 'sales-transfer-tag', 'data-away': true }, '已转给 ' + (row.to || '?'))),
            h('span', { className: 'sales-row-meta' }, [monthDay(row.at) + ' ' + row.via, row.messages?.length ? '点开看以前的聊天' : '没有聊天记录'].join(' · '))),
          h('span', { className: 'sales-item-side' }, h('span', { className: 'sales-pill', 'data-tone': 'muted' }, '只能看'))),
        row.messages?.length > 0 && h('ul', { className: 'sales-away-chat' }, ...row.messages.map((message, index) =>
          h('li', { key: index, 'data-from': message.direction === 'incoming' ? 'customer' : 'us' },
            h('b', null, message.direction === 'incoming' ? '客户' : '我们'), ' ', message.text)))));
    }

    function SalesPanel(props) {
      if (props.initialData?.hostBootstrap) return h(HostAccountBootstrap, { initial: props.initialData.hostBootstrap,
        onClose: () => window.location.replace(window.location.pathname + window.location.search) });
      return h(SalesWorkbench, props);
    }

    function SalesWorkbench({ view, navigate, initialData, onLogout }) {
      const link = teamMode ? new URLSearchParams(window.location.search) : new URLSearchParams();
      const linkedId = link.get('customer');
      const [data, setData] = useState(initialData || null);
      const role = teamMode && data?.person && !['admin', 'manager', 'owner'].includes(data.role ?? data.person.role)
        ? data.person.id : 'manager';
      const manager = role === 'manager';
      const admin = data?.role === 'admin' || Boolean(data?.peopleAdmin);
      const temporarySalesView = data?.viewMode === 'sales';
      const salesAccess = data?.salesAccess !== false;
      const boardAccess = teamMode ? data?.bossBoard === true : manager;
      const [qualityId, setQualityId] = useState(link.get('quality'));
      const companySetup = data?.settingsAdmin ?? admin;
      // 设置只有一套：「我的」每个人都能改；「公司」「团队」只有超级管理员能改，主管能看客户规则和 AI 设置但不能改
      // 每项：[id, 菜单名, 分组, 图标, 一句话说明]
      const readOnlyCompany = manager && !companySetup;
      const peopleAdmin = data?.peopleAdmin ?? admin;
      const teamAccounts = companySetup || peopleAdmin;
      const settingsSections = [
        salesAccess && teamMode && ['my-followup-location', '我的飞书目录', '我的', 'folder', '你名下客户的跟进档案，存到飞书知识库的哪个目录。'],
        salesAccess && !teamAccounts && ['accounts', '我的账号', '我的', 'user', '你的登录账号和企业微信绑定状态。'],
        companySetup && ['status', '连接状态', '公司', 'plug', '查看企业微信、同步器和飞书的运行情况。'],
        companySetup && ['connect', '连接', '公司', 'plug', '工作台用到的外部服务。有问题的排在最前面，点一项进去处理。'],
        (companySetup || readOnlyCompany) && ['business', '客户规则', '公司', 'sliders', '产品、客户分级、客户状态和日报时间怎么算。'],
        (companySetup || readOnlyCompany) && ['ai', 'AI 与跟进档案', '公司', 'sparkle', 'AI 的判断要不要人工确认，客户跟进档案存到飞书哪里。'],
        salesAccess && (companySetup || !admin && data?.salesAccountsReady) && ['knowledge', '销售资料库', '公司', 'book', 'AI 写回复时参考的产品和话术资料。'],
        companySetup && ['notify', '通知设置', '公司', 'message', '设置通知通道、播报群和提醒时间。'],
        teamAccounts && ['accounts', '销售账号', '团队', 'users', '查看团队登录方式和账号状态。'],
        data?.qualityReview && ['quality', '行为抽查', '团队', 'shield', 'AI 抽查销售回复里的问题，你确认后才算数。'],
        teamMode && data?.qualityReview && data?.person && ['redline', '红线处置', '团队', 'shield', '销售会话命中红线规则的告警，确认违规、标记整改或误报忽略。'],
      ].filter(Boolean);
      // 旧链接里的设置项名字，换成新的
      const sectionAlias = { followup: 'ai', people: 'accounts' };
      const initialTab = () => {
        const linked = linkedSettingsSection();
        if (linked !== null) return ['settings', linked];
        if (boardAccess && (qualityId || !salesAccess || window.location.hash === '#sales-boss-board')) return ['boss', ''];
        if (qualityId && data?.qualityReview) return ['settings', 'quality'];
        if (!salesAccess) return ['settings', ''];
        if (window.location.hash === '#sales-team' && manager) return ['team', ''];
        if (window.location.hash === '#sales-reports') return ['daily', ''];
        if (companySetup && link.get('setup') === '1') return ['settings', ''];
        if (window.location.hash === '#sales-feishu-master') return [manager ? 'team' : 'daily', 'master'];
        if (window.location.hash === '#sales-daily') return [manager ? 'team' : 'daily', ''];
        return ['customers', ''];
      };
      const [[tab, subView], setRoute] = useState(initialTab);
      const [settingsSection, setSettingsSection] = useState(() => initialTab()[0] === 'settings' ? initialTab()[1] : '');
      const [settingsReturn, setSettingsReturn] = useState(['customers', '']);
      const [setupError, setSetupError] = useState('');
      const showSelfOnboarding = teamMode && tab === 'onboarding';
      const [enteredFor, setEnteredFor] = useState(null);
      const entered = Boolean(enteredFor && enteredFor === data?.person?.id);
      const onboarding = useOnboarding(salesAccess && teamMode && Boolean(data?.person) && !temporarySalesView &&
        (!manager || showSelfOnboarding || entered), data?.person?.id);
      const onboardingPending = salesAccess && !manager && teamMode && !temporarySalesView && !onboarding.complete && onboarding.steps?.length !== 0 &&
        !(entered && onboarding.canEnterWorkbench) &&
        data?.wecomBindingStatus !== 'verified' && !onboarding.steps?.some(step => step.id === 'wecom' && step.status === 'verified');
      const [openId, setOpenId] = useState(linkedId && initialData?.chatWorkspaceReady ? linkedId : '');
      const [detailId, setDetailId] = useState(linkedId && !initialData?.chatWorkspaceReady ? linkedId : '');
      const [detailPanel, setDetailPanel] = useState('overview');
      const [detailAttempt, setDetailAttempt] = useState(0);
      const [focusedMessage, setFocusedMessage] = useState('');
      const [search, setSearch] = useState('');
      const [momentsOpen, setMomentsOpen] = useState(false);
      const [crmRevision, setCrmRevision] = useState(0);
      const [crmDetailId, setCrmDetailId] = useState('');
      const [queueFilter, setQueueFilter] = useState(() => {
        const linked = initialData?.leads?.find(item => item.id === linkedId);
        return linked && !inCurrentQueue(linked) ? linked.queueStatus : 'current';
      });
      const [gradeFilter, setGradeFilter] = useState('all');
      const [transferFilter, setTransferFilter] = useState('all');
      const [mineOnly, setMineOnly] = useState(false);
      const [busy, setBusy] = useState(false);
      const [feedback, setFeedback] = useState(null);
      const [masterReceipts, setMasterReceipts] = useState({});
      const go = (next, sub = '') => {
        setRoute([next, sub]);
        setOpenId('');
        setFeedback(null);
        const hash = sub === 'master' ? '#sales-feishu-master' : ({
          boss: '#sales-boss-board', daily: '#sales-reports', team: '#sales-team', settings: '#sales-settings',
        })[next] || '#sales-mine';
        if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
      };
      const selectSection = section => {
        setSettingsSection(section);
        const hash = '#sales-settings' + (section ? '?section=' + encodeURIComponent(section) : '');
        window.history.replaceState(null, '', hash);
      };
      const showSettings = section => {
        if (tab !== 'settings') setSettingsReturn([tab, subView]);
        go('settings');
        selectSection(section || '');
      };
      function exitSelfOnboarding() {
        if (onboarding.canEnterWorkbench) setEnteredFor(data.person.id);
        onboarding.enter();
        const target = new URL(window.location.href);
        target.searchParams.delete('connect');
        window.history.replaceState(null, '', target.pathname + target.search + target.hash);
        go('customers');
      }
      const standaloneTeamWeb = teamMode && (() => { try { return window.top === window; } catch { return true; } })();
      const openStandaloneBoard = () => {
        try {
          if (window.top && window.top !== window && window.top.location.origin === window.location.origin) {
            window.top.location.hash = '#boss-board';
            return true;
          }
        } catch {}
        if (teamMode) {
          window.location.assign('/boss-board');
          return true;
        }
        return false;
      };
      useEffect(() => {
        if (!boardAccess) return;
        if (window.location.hash === '#sales-boss-board' || (!salesAccess && !qualityId && linkedSettingsSection() === null)) {
          openStandaloneBoard();
        }
      }, [boardAccess, salesAccess, qualityId]);
      useEffect(() => {
        const onHash = () => {
          if (window.location.hash === '#sales-feishu-master') setRoute([manager ? 'team' : 'daily', 'master']);
          else if (window.location.hash === '#sales-daily') setRoute([manager ? 'team' : 'daily', '']);
          else if (window.location.hash === '#sales-reports') setRoute(['daily', '']);
          else if (window.location.hash === '#sales-team' && manager) setRoute(['team', '']);
          else if (linkedSettingsSection() !== null) {
            setSettingsSection(linkedSettingsSection());
            setRoute(['settings', '']);
          }
          else if (window.location.hash === '#sales-boss-board' && boardAccess) {
            if (!openStandaloneBoard()) setRoute(['boss', '']);
          }
        };
        window.addEventListener('hashchange', onHash);
        return () => window.removeEventListener('hashchange', onHash);
      }, [manager, boardAccess]);

      const leads = (data?.leads || []).filter(item => item.id !== 'DEMO-001' && !item.feishuPilot);
      const agents = data?.agents || [];
      const visible = leads.filter(item => manager ? !mineOnly || item.owner?.id === data?.person?.id : item.owner?.id === role);
      const queueCounts = { current: 0, first: 0, following: 0, reactivate: 0, closed: 0 };
      for (const item of visible) {
        if (Object.hasOwn(queueCounts, item.queueStatus) && item.queueStatus !== 'current') queueCounts[item.queueStatus]++;
        if (inCurrentQueue(item)) queueCounts.current++;
      }
      const filtered = visible.filter(item => queueFilter === 'current' ? inCurrentQueue(item)
        : item.queueStatus === queueFilter);
      const query = search.trim().toLocaleLowerCase();
      const matchesQuery = item => [item.name, item.owner?.name, item.source, item.note, item.contact, item.phone]
        .some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(query));
      const gradeOf = item => /^[SABC]$/.test(displayGrade(item) || '') ? displayGrade(item) : 'none';
      const counted = filtered.filter(item => !item.chatGrade?.nonTarget || !['S','A'].includes(gradeOf(item)));
      const gradeCounts = counted.reduce((counts, item) => ({ ...counts, [gradeOf(item)]: (counts[gradeOf(item)] || 0) + 1 }), {});
      const byGrade = gradeFilter === 'all' ? filtered : counted.filter(item => gradeOf(item) === gradeFilter);
      const away = manager ? [] : data?.transferredAway || [];
      const movedIn = byGrade.filter(item => transferIn(item));
      const byTransfer = transferFilter === 'in' ? movedIn : byGrade;
      const displayed = (query ? byTransfer.filter(matchesQuery) : byTransfer).slice().sort((a, b) =>
        'SABC~'.indexOf(displayGrade(a) || '~') - 'SABC~'.indexOf(displayGrade(b) || '~') ||
        Number(b.chatGrade?.scale === 'chain') - Number(a.chatGrade?.scale === 'chain'));
      const awayShown = query ? away.filter(row => [row.name, row.to].some(value => String(value || '').toLocaleLowerCase().includes(query))) : away;
      const lead = leads.find(item => item.id === (detailId || openId));
      const conversation = leads.find(item => item.id === openId);
      async function readFullCustomer(id, signal) {
        const { lead: full } = await salesApi('customers?id=' + encodeURIComponent(id), null, signal);
        if (full?.id !== id) throw new Error('客户详情暂时不可用');
        return full;
      }
      const compactDetail = teamMode && detailId && lead?._compact ? lead : null;
      useEffect(() => {
        if (!compactDetail) return;
        const controller = new AbortController();
        readFullCustomer(compactDetail.id, controller.signal).then(full => {
          if (controller.signal.aborted) return;
          // A refresh or a successful edit may have replaced this exact list row while loading.
          setData(current => ({ ...current, leads: current.leads.map(item => item === compactDetail ? full : item) }));
        }).catch(error => {
          if (controller.signal.aborted) return;
          if (error.status === 404) {
            setData(current => ({ ...current, leads: current.leads.filter(item => item !== compactDetail) }));
            setDetailId('');
          }
          setFeedback({ text: error.message, error: true, failedDetail: compactDetail });
        });
        return () => controller.abort();
      }, [compactDetail, detailAttempt]);

      async function refresh(expectedLead = lead) {
        const result = await getLead();
        // Refresh an open detail in place so a saved form keeps its current tab.
        const row = teamMode && detailId && lead && !lead._compact && result.leads?.find(item => item.id === detailId);
        let full;
        if (row?._compact) {
          try { full = await readFullCustomer(detailId); }
          catch { /* Publish the fresh list; the detail loader handles removal or retry. */ }
        }
        setData(current => {
          const next = { ...current, ...result, bootstrap: false };
          if (!full) return next;
          const latest = current.leads.find(item => item.id === detailId);
          if (!latest) return { ...next, leads: next.leads.filter(item => item !== row) };
          const saved = latest !== expectedLead && !latest._compact && latest.owner?.id === full.owner?.id &&
            latest.capabilities?.edit === full.capabilities?.edit;
          return { ...next, leads: next.leads.map(item => item === row ? (saved ? latest : full) : item) };
        });
      }
      async function switchViewMode() {
        setBusy(true);
        setFeedback(null);
        try {
          await salesApi('view-mode', { mode: data.viewMode === 'sales' ? 'admin' : 'sales' });
          window.location.reload();
        } catch (error) {
          setFeedback({ text: error.message, error: true });
          setBusy(false);
        }
      }
      async function checkSetupComplete() {
        if (!admin) return;
        try {
          const session = await salesApi('session-info');
          setSetupError('');
          setData(current => ({ ...current, setupComplete: session.setupComplete }));
        } catch (failure) { setSetupError(failure.message); }
      }
      const needsCustomers = ['customers', 'team'].includes(tab) || subView === 'master' ||
        tab === 'settings' && ['accounts', 'people'].includes(settingsSection) && admin;
      useEffect(() => {
        if (!teamMode || !salesAccess || !needsCustomers || !data?.bootstrap || onboardingPending) return;
        let active = true;
        getLead().then(result => {
          if (active) {
            if (linkedId) {
              const linked = result.leads?.find(item => item.id === linkedId);
              if (linked && !inCurrentQueue(linked)) setQueueFilter(linked.queueStatus);
            }
            setData(current => ({ ...current, ...result, bootstrap: false }));
          }
        }, error => { if (active) setFeedback({ text: error.message, error: true }); });
        return () => { active = false; };
      }, [salesAccess, needsCustomers, data?.bootstrap, onboardingPending, linkedId]);


      async function commit(action, fields = {}) {
        if (busy) return;
        setBusy(true);
        setFeedback(null);
        try {
          if (teamMode && action === 'master-upload') {
            const { receipt } = await dailyRequest(role, { action, id: lead.id });
            setMasterReceipts(current => ({ ...current, [lead.id]: receipt }));
            return;
          }
          if (['plan', 'backfill', 'revoke-backfill', 'queue-status'].includes(action) || (teamMode && action === 'follow')) {
            const { followNextStep, nextAt, ...rest } = fields;
            const result = await dailyRequest(role, { ...rest, ...(action === 'follow' ? {} : { nextAt }),
              action, id: lead?.id });
            setData(current => ({ ...current, leads: current.leads.map(item => item.id === result.lead.id ? result.lead : item) }));
            if (action === 'follow' && nextAt !== undefined && nextAt !== (lead.nextAt || '')) {
              try {
                const grade = lead.autoGradeEnabled ? lead.gradeLocked ? lead.manualGrade || '__clear' : '__auto' : lead.grade || '';
                const saved = await dailyRequest(role, { action: 'plan', id: lead.id, grade, cReason: lead.cReason,
                  nextAt, nextStep: nextAt ? followNextStep || lead.nextStep : '' });
                setData(current => ({ ...current, leads: current.leads.map(item => item.id === saved.lead.id ? saved.lead : item) }));
                setFeedback({ text: '跟进与下次计划已保存。' });
              } catch (error) { setFeedback({ text: '跟进已保存。下次计划保存失败：' + error.message, error: true }); }
              return;
            }
            setFeedback({ text: {
              plan: '分级和计划已保存。', backfill: '补录已保存，日报按实际发生时间更新。', follow: '跟进已保存。',
              'queue-status': '客户状态已保存为「' + queueLabel(result.lead) + '」。', 'revoke-backfill': '补录已撤销，日报已更新。',
            }[action] });
            return;
          }
          const payload = { ...fields, action, actor: role, id: lead?.id };
          const result = lead?.wecom && (action === 'follow' || action === 'sync') ? await wecomFollow(payload) : await getLead(payload);
          setData(current => result.lead.wecom ? result : { ...result, leads: [...(current?.leads || []).filter(item => item.wecom), ...result.leads],
            agents: current?.agents || result.agents });
          setFeedback({ text: action === 'sync' ? '飞书客户表 · ' + result.lead.feishuSync : '跟进已保存。' });
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        } finally { setBusy(false); }
      }

      function submit(event, action) {
        event.preventDefault();
        void commit(action, action === 'sync' ? {} : Object.fromEntries(new FormData(event.currentTarget)));
      }

      async function chatSync() {
        if (busy) return;
        setBusy(true);
        setFeedback({ text: '正在刷新…' });
        try {
          await refresh();
          setFeedback({ text: '已刷新。' });
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        } finally { setBusy(false); }
      }

      function openCustomer(id, message = '') {
        preferredLeadId = id;
        setFocusedMessage(message);
        if (data?.chatWorkspaceReady) { setOpenId(id); setDetailId(''); }
        else { setDetailPanel('overview'); setDetailId(id); }
      }

      const masterCustomers = data?.customerMaster ? leads : data?.masterCustomers;
      const masterName = data?.customerMaster?.aiTableOnly ? '客户跟进总表' : '飞书客户主表';
      const masterConfigured = data?.customerMaster?.configured ?? Boolean(data?.masterCustomers);
      const canViewDaily = manager || data?.dailyAgents?.some(person => person.id === role);
      const tabs = [
        salesAccess && ['customers', '客户'],
        salesAccess && teamMode && data?.person && !data?.boardOnly && ['todo', '待办'],
        salesAccess && ['daily', '日报'],
        salesAccess && manager && ['team', '团队'],
        ['settings', '设置'],
      ].filter(Boolean);

      const closeDetail = () => { setDetailId(''); setFeedback(null); if (tab === 'todo') setCrmRevision(value => value + 1); };
      const detailModal = lead && detailId && h(Modal, { title: '客户详情', onClose: closeDetail },
        compactDetail ? feedback?.failedDetail === compactDetail
          ? h('div', null, caption(feedback.text, { role: 'alert' }),
            quietButton('重试', { onClick: () => { setFeedback(null); setDetailAttempt(value => value + 1); } }))
          : h('p', { className: 'sales-empty', role: 'status' }, '正在加载客户详情…')
        : h(CustomerDetail, { key: lead.id, lead, agents, role, busy, onSubmit: submit,
          onDealSaved: async result => {
            if (result.lead) setData(current => ({ ...current,
              leads: current.leads.map(item => item.id === result.lead.id ? result.lead : item) }));
            await refresh(result.lead || lead);
          },
          // 「客户状态」里改了阶段、评级、下一步后，重读客户，让概览、标题和列表跟着变
          onCrmChanged: () => void refresh(lead).catch(() => undefined),
          onClose: closeDetail, initialPanel: detailPanel, feedback, phoneUnavailable: data?.transcriptionAvailable === false,
          onOpenChat: data?.chatWorkspaceReady ? message => { closeDetail(); openCustomer(lead.id, typeof message === 'string' ? message : ''); } : null,
          onRevokeBackfill: eventId => void commit('revoke-backfill', { eventId }),
          dailyAgents: teamMode ? data.dailyAgents : null, readOnly: manager && lead.capabilities?.edit !== true,
          gradingReady: data?.gradeSuggestionReady,
          timezone: data?.businessTimezone,
          onMasterUpload: teamMode && (!manager || lead.capabilities?.edit === true) ? () => void commit('master-upload') : null,
          masterReceipt: masterReceipts[lead.id] || null }));

      const closeSettings = () => {
        if (!salesAccess) {
          selectSection('');
          if (boardAccess) go('boss');
          return;
        }
        if (onboardingPending) go('customers');
        else go(...settingsReturn);
      };
      if (tab === 'settings') {
        // 主管看公司规则：整块只读
        const readOnly = content => companySetup ? content : h('fieldset', { className: 'sales-readonly', disabled: true },
          h('p', { className: 'sales-readonly-note' }, '这里只有超级管理员能改，你只能看。'), content);
        const renderSection = section => {
          const back = () => selectSection(admin ? '' : 'accounts');
            return section === 'status' ? h(StatusBlock)
            : section === 'my-followup-location' ? h(MyFollowupLocation, { personName: data?.person?.name })
            : section === 'business' ? readOnly(h(BusinessProfileSettings))
            : section === 'redline' ? h(RedlineBoard, { onCustomer(id) { go('customers'); setDetailPanel('status'); setDetailId(id); } })
            : section === 'quality' ? h(QualityReviews, { initialId: qualityId, people: new Map(leads.flatMap(item => item.owner?.id ? [[item.owner.id, item.owner.name]] : [])) })
            : section === 'accounts' ? h('div', { className: 'sales-set-stack' },
              companySetup && h(TeamLoginSettings, { onCompanyLogin: () => selectSection('feishu') }),
              companySetup && h(WecomAccountsManager),
              peopleAdmin && h(PeoplePanel, { currentPersonId: data?.person?.id, onChanged: chatSync, onClose: back }),
              companySetup && h(ViewAuditPanel),
              !teamAccounts && h(OwnSalesAccount, { data }))
            : section === 'knowledge' ? h(SalesKnowledgePanel, { onClose: back })
            : section === 'ai' ? h('div', { className: 'sales-set-stack' }, readOnly(h(AiShadowSettings)), companySetup && h(FollowupSettings))
            : null;
        };
        const sections = settingsSections;
        const section = sectionAlias[settingsSection] || settingsSection || '';
        return h('div', { className: 'sales-native' }, h('style', null, styles),
          h(Modal, { title: '设置', variant: 'settings', onClose: closeSettings },
            setupError && caption(setupError, { role: 'alert' }),
            h(SetupWizard, { initial: companySetup ? data?.setup : null, admin: companySetup, section, sections,
              onSelect: selectSection, renderSection,
              onClose: closeSettings, onLogout: teamMode ? onLogout : null, onSetupChanged: checkSetupComplete })));
      }
      if (onboardingPending || showSelfOnboarding) return h('div', { className: 'sales-native' }, h('style', null, styles),
        onboarding.steps?.length ? h(OnboardingSteps, { steps: onboarding.steps, name: data.person.name,
          onClose: onLogout, onRetry: onboarding.retry,
          canEnterWorkbench: onboarding.canEnterWorkbench,
          onBack: showSelfOnboarding ? exitSelfOnboarding : undefined, stateError: onboarding.error,
          onEnter: showSelfOnboarding || onboarding.canEnterWorkbench ? exitSelfOnboarding : onboarding.review ? onboarding.enter : undefined })
          : h('section', { className: 'sales-onboarding', 'aria-label': '员工首次登录' },
              h('div', { className: 'sales-onboarding-inner' },
                caption(onboarding.error || '正在读取员工开通状态…', { role: onboarding.error ? 'alert' : 'status' }),
                onboarding.error && button('重试', { onClick: onboarding.retry }),
                showSelfOnboarding && quietButton('返回工作台', { onClick: exitSelfOnboarding }),
                quietButton('退出登录', { onClick: onLogout }))));

      // ── 会话工作区（三栏：会话列表 / 聊天 / AI 助手） ──
      if (tab === 'customers' && conversation) {
        const lead = conversation;
        const conversations = visible.filter(item => inCurrentQueue(item) && (!query || matchesQuery(item)));
        const threads = conversations.some(item => item.id === lead.id) ? conversations : [lead, ...conversations];
        return h('div', { className: 'sales-native' }, h('style', null, styles),
          h('div', { className: 'sales-convo' },
            h('aside', { className: 'sales-threads', 'aria-label': '会话列表' },
              h('div', { className: 'sales-threads-head' },
                h('button', { type: 'button', className: 'sales-back', onClick: () => setOpenId('') }, '‹ 销售'),
                h('label', { className: 'sales-search-field' }, searchIcon({ size: 14 }), h('input', { type: 'search', placeholder: '搜索客户', 'aria-label': '搜索客户',
                  value: search, onChange: event => setSearch(event.target.value) }))),
              h('ul', { className: 'sales-thread-list' }, ...threads.map(item => {
                const state = customerState(item);
                const last = lastCustomerChat(item);
                const grade = displayGrade(item);
                return h('li', { key: item.id }, h('button', { type: 'button', className: 'sales-thread', 'aria-current': item.id === lead.id ? 'true' : undefined,
                  onClick: () => openCustomer(item.id) },
                avatarTile(item.name),
                h('span', { className: 'sales-thread-main' },
                  h('span', null, h('span', { className: 'sales-thread-name' }, h('strong', null, item.name), /^[SABC]$/.test(grade || '') && gradeLabel(grade)),
                    h('small', null, last?.at ? dateKey(last.at) === todayKey() ? clock(last.at) : when(last.at).split(' ')[0] : '')),
                  h('span', null, h('small', null, last?.text || item.source || ''),
                    state.tone && h('span', { className: 'sales-pill', 'data-tone': state.tone }, state.text)))));
              }))),
            h('section', { className: 'sales-convo-main' },
              h(NativeChatWorkspace, { key: lead.id + ':' + role, leadId: lead.id, role,
                customer: lead, cachedAt: lead._compact ? lead.chatFacts : lead.chatFacts?.version ?? lead.profile?.chatsUpdatedAt, initialTab: 'portrait', initialMessage: focusedMessage,
                onOpenDetail: () => { setDetailPanel('overview'); setDetailId(lead.id); },
                onOpenPhone: () => { setDetailPanel('phone'); setDetailId(lead.id); },
                // 聊天只靠截图入档：名下企微客户在工作区顶部直接上传，打开详情的「聊天记录」核对保存
                onUploadShots: teamMode && lead.capabilities?.edit === true && wecomCustomerId(lead.id)
                  ? () => { setDetailPanel('chat'); setDetailId(lead.id); } : undefined,
                phoneUnavailable: data?.transcriptionAvailable === false }))),
          detailModal);
      }

      const page = (() => {
        if (data?.bootstrap && (subView === 'master' || tab === 'customers')) {
          return feedback?.error ? quietButton('重新读取客户', { disabled: busy, onClick: () => void chatSync() })
            : caption('正在读取客户…', { role: 'status' });
        }
        if (tab === 'boss' && boardAccess) {
          return h(BossBoard, { onCustomer: id => { go('customers'); openCustomer(id); }, qualityId, onQuality: setQualityId });
        }
        if (tab === 'team' && !subView) {
          return manager && h(TeamDashboard, { data, admin, masterName,
            onCustomer: id => { go('customers'); openCustomer(id); },
            onSettings: section => showSettings(section === 'wecom' && !companySetup ? 'accounts' : section),
            onReports: view => go(view), onMaster: masterCustomers ? () => go('team', 'master') : null });
        }
        if (tab === 'daily' || tab === 'team') {
          return h(Fragment, null,
            masterCustomers && !manager && subView !== 'master' && h('div', { className: 'sales-report-master' },
              quietButton(masterName, { onClick: () => go(tab, 'master') })),
            canViewDaily ? h(DailyDashboard, { role, masterCustomers, masterConfigured, masterName, masterOpen: subView === 'master', selectedId: lead?.id,
              canUploadDaily: data?.person?.capabilities?.uploadDaily, timezone: data?.businessTimezone, onBack: () => go(tab),
              onCustomer(id) { go('customers'); setDetailPanel('overview'); setDetailId(id); } })
              : caption('当前身份没有人员日报。'));
        }
        if (tab === 'todo') {
          return h(CrmTodoBoard, { revision: crmRevision, onOpen(id) {
            if (leads.some(item => item.id === id)) { setDetailPanel('status'); setDetailId(id); }
            else setCrmDetailId(id);
          } });
        }
        // 客户列表
        return h(Fragment, null,
          h('div', { className: 'sales-toolbar' },
            h('div', { className: 'sales-chips', role: 'group', 'aria-label': '客户状态筛选' },
              ...Object.entries({ current: '全部在跟', following: '跟进中', reactivate: '待二次激活', closed: '已结束', first: '刚加上' }).map(([key, label]) => h('button', { key, type: 'button', className: 'sales-chip',
                'aria-pressed': queueFilter === key, disabled: busy, onClick: () => setQueueFilter(key) },
              label, h('small', null, queueCounts[key])))),
            h('label', { className: 'sales-search-field' }, searchIcon({ size: 14 }), h('input', { type: 'search', placeholder: '搜索客户、备注、手机号', 'aria-label': '搜索客户',
              value: search, onChange: event => setSearch(event.target.value) }))),
          manager && h('div', { className: 'sales-grade-filter', role: 'group', 'aria-label': '看谁的客户' }, h('span', null, '范围'),
            ...[[false, '全员'], [true, '只看我的']].map(([value, label]) => h('button', { key: label, type: 'button', className: 'sales-grade-chip',
              'aria-pressed': mineOnly === value, onClick: () => setMineOnly(value) }, label))),
          h('div', { className: 'sales-grade-filter', role: 'group', 'aria-label': '按等级筛选' }, h('span', null, '等级'),
            ...[['all', '全部', filtered.length], ['S', 'S', gradeCounts.S], ['A', 'A', gradeCounts.A], ['B', 'B', gradeCounts.B], ['C', 'C', gradeCounts.C], ['none', '还没定', gradeCounts.none]]
              .map(([key, label, count]) => h('button', { key, type: 'button', className: 'sales-grade-chip', 'data-grade': key, 'aria-pressed': gradeFilter === key,
                onClick: () => setGradeFilter(key) }, label, h('small', null, count || 0)))),
          (movedIn.length > 0 || away.length > 0 || transferFilter !== 'all') && h('div', { className: 'sales-grade-filter', role: 'group', 'aria-label': '按移交筛选' }, h('span', null, '移交'),
            ...[['all', '全部', null], ['in', manager ? '移交过的' : '转来的', movedIn.length], ...(manager ? [] : [['away', '转走的', away.length]])]
              .map(([key, label, count]) => h('button', { key, type: 'button', className: 'sales-grade-chip', 'aria-pressed': transferFilter === key,
                onClick: () => setTransferFilter(key) }, label, count != null && h('small', null, count)))),
          transferFilter === 'away' ? (awayShown.length ? h('ul', { className: 'sales-items' }, ...awayShown.map(row => h(TransferredAwayRow, { key: row.id, row })))
            : h('p', { className: 'sales-empty' }, '没有被转走的客户。')) :
          displayed.length ? h('ul', { className: 'sales-items' }, ...displayed.map(item => h(CustomerRow, { key: item.id, item, manager, onOpen: openCustomer })))
            : h('p', { className: 'sales-empty' }, data ? (query ? '没有找到符合条件的客户。' : '暂无「' + (queueLabels[queueFilter] || '刚加上') + '」客户。') : '正在读取客户…'),
          caption(transferFilter === 'away' ? '这些客户已经被移交给别的同事，只能看，不能再跟进。' : manager ? (mineOnly ? '只显示你自己名下的客户。' : '你能看到全员的客户。') : '只显示你名下的客户。'));
      })();

      return h('div', { className: 'sales-native' }, h('style', null, styles),
        h('div', { className: 'sales-page' },
          h('header', { className: 'sales-page-head' },
            h('div', { className: 'sales-page-title' }, h('h1', null, '销售'), h('p', { className: 'sales-subtitle' },
              temporarySalesView ? data.person.name + ' · 销售视角' : '新客户、回复速度、跟进和日报，都在这里')),
            tab === 'customers' && h('div', { className: 'sales-actions' },
              standaloneTeamWeb && boardAccess && quietButton('老板看板 ↗', { onClick: () => window.location.assign('/boss-board') }),
              data?.viewMode && button(data.viewMode === 'sales' ? '返回管理员视角' : '进入销售视角',
                { disabled: busy, onClick: () => void switchViewMode() }),
              teamMode && salesAccess && data?.person && !data?.boardOnly && button('朋友圈文案', { onClick: () => setMomentsOpen(true) }),
              button(busy ? '刷新中…' : '刷新', { disabled: busy || !data, onClick: () => void chatSync() })),
            data?.boardOnly && h('a', { href: '/sales/team?bind=1' }, '绑定企微')),
          data?.upgradeMessage && h('p', { className: 'sales-banner', 'data-tone': 'orange', role: 'status' }, data.upgradeMessage),
          h('nav', { className: 'sales-tabs', 'aria-label': '销售页面' }, ...tabs.map(([id, label, badge]) =>
            h('button', { key: id, type: 'button', className: 'sales-tab', 'aria-current': tab === id ? 'page' : undefined,
              onClick: () => id === 'settings' ? showSettings() : go(id) },
              label, badge ? h('small', null, badge) : null))),
          feedback && tab !== 'settings' && caption(feedback.text, { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error }),
          page),
        detailModal,
        crmDetailId && h(Modal, { title: '客户状态', onClose: () => { setCrmDetailId(''); setCrmRevision(value => value + 1); } },
          h('div', { className: 'sales-v2-modal-head' }, h(CloseButton, { onClose: () => { setCrmDetailId(''); setCrmRevision(value => value + 1); } })),
          h('div', { className: 'sales-v2-modal' }, h('h2', null, '客户状态'),
            h(CrmStatusPanel, { id: crmDetailId, key: crmDetailId, canEdit: true }))),
        momentsOpen && h(Modal, { title: '朋友圈文案', onClose: () => setMomentsOpen(false) },
          h('div', { className: 'sales-v2-modal-head' }, h(CloseButton, { onClose: () => setMomentsOpen(false) })),
          h(MomentsPanel)));
    }

    function ArchivePanel() {
      const [data, setData] = useState({ conversations: [], totalMessages: 0 });
      const [activeId, setActiveId] = useState(null);
      const [detail, setDetail] = useState(null);
      const [note, setNote] = useState(null);

      const loadList = async () => {
        try {
          const response = await fetch('/sales/api/archive');
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '读不到归档库');
          setData(result);
          if (!activeId && result.conversations?.length) setActiveId(result.conversations[0].id);
          return result;
        } catch (error) {
          setNote({ error: true, text: error.message });
          return null;
        }
      };
      const loadDetail = async id => {
        try {
          const response = await fetch('/sales/api/archive?id=' + encodeURIComponent(id));
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '读不到会话');
          setDetail(result);
        } catch (error) {
          setNote({ error: true, text: error.message });
        }
      };

      useEffect(() => { void loadList(); }, []);
      useEffect(() => { if (activeId) void loadDetail(activeId); }, [activeId]);

      const conversations = data.conversations || [];

      return h('div', { className: 'sales-native' },
        h('style', null, styles),
        h('header', { className: 'sales-head' },
          h('div', null,
            h('div', { className: 'sales-label' }, '销售工作台 · 归档'),
            h('h1', null, '企微归档'),
            h('p', { className: 'sales-muted sales-statusbar' }, conversations.length + ' 个会话 · ' + data.totalMessages + ' 条消息'),
            note && h('p', { className: 'sales-muted sales-feedback sales-statusbar', 'data-error': note.error ? 'true' : 'false' }, note.text))),
        h('div', { className: 'sales-grid' },
          h('section', { className: 'sales-list' },
            h('div', { className: 'sales-list-head' },
              h('h3', null, '会话')),
            h('div', { className: 'sales-queue' },
              conversations.length
                ? conversations.map(conv => h('button', {
                  key: conv.id,
                  className: 'sales-row',
                  'aria-pressed': conv.id === activeId,
                  onClick: () => setActiveId(conv.id),
                },
                  h('div', null,
                    h('strong', null, conv.name || conv.id),
                    h('div', { className: 'sales-muted' },
                      conv.count + ' 条 · ' + (conv.lastAt ? when(conv.lastAt) : '—'))),
                  h('span', { className: 'sales-status' }, conv.lastFrom || '—')))
                : h('div', { className: 'sales-empty sales-muted' }, '还没有数据，点右上角「同步」'))),
          h('aside', { className: 'sales-side' }, detail
            ? h('div', null,
              h('div', { className: 'sales-list-head' },
                h('h2', null, detail.conversation.name || detail.conversation.id),
                h('span', { className: 'sales-muted' }, detail.messages.length + ' 条')),
              h('ol', { className: 'sales-events' }, detail.messages.map((msg, i) => h('li', { key: msg.at + ':' + i },
                h('div', { className: 'sales-event-head' },
                  h('strong', null, msg.from),
                  h('time', { dateTime: msg.at, className: 'sales-muted' }, when(msg.at))),
                h('p', null, msg.text || '（无文本）')))))
            : h('p', { className: 'sales-muted' }, '选左边一个会话'))));
    }

    // 连接状态：一眼看出企微 / 同步器 / 飞书三条链路是否正常
    function StatusBlock() {
      const [status, setStatus] = useState(null);
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [message, setMessage] = useState('');
      async function load(signal) {
        const next = await salesApi('connection-status', null, signal);
        if (!signal?.aborted) setStatus(next);
      }
      useEffect(() => {
        const controller = new AbortController();
        load(controller.signal).catch(failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
      }, []);
      async function refresh(connect) {
        setBusy(connect ? 'connect' : 'refresh');
        setError('');
        setMessage('');
        try {
          if (connect) {
            const sync = await salesApi('connection-status', { action: 'connect' });
            setMessage(sync.errorCode ? '同步未完成，请检查企业微信的连接状态。' : sync.running
              ? '客户同步器已连接。' : sync.reason || '同步器尚未启动，请检查企业微信配置。');
          }
          await load();
        } catch (failure) { setError(failure.message); }
        finally { setBusy(''); }
      }
      const { wecom, sync, feishu } = status || {};
      const row = (label, value) => h('div', { className: 'sales-set-row' }, h('strong', null, label), h('span', null, value));
      return h('div', { className: 'sales-set-stack' },
        h('section', { className: 'sales-set-card', 'aria-label': '服务状态' },
          row('企业微信', !wecom ? '等待读取' : wecom.token && wecom.permission
            ? '令牌有效 · 已开通客户联系权限 · ' + wecom.members + ' 名成员' : wecom.message || '未连通'),
          row('同步器', !sync ? '等待读取' : sync.running ? (sync.pid ? '运行中 · PID ' + sync.pid : '运行中') +
            (sync.lastPoll ? ' · 最近同步 ' + when(sync.lastPoll) : Number.isInteger(sync.seen) ? ' · 存量 ' + sync.seen + ' 位' : '') : '未运行'),
          row('飞书', !feishu ? '等待读取' : feishu.synced + ' 已同步 / ' + feishu.leads + ' 位客户' +
            (feishu.failed ? ' · ' + feishu.failed + ' 条异常' : '')),
          status && h('details', null, h('summary', null, '连接明细'),
            wecom?.corpId && row('企业 ID', wecom.corpId),
            wecom?.ip && row('出口 IP', wecom.ip),
            sync?.baselineDone !== undefined && row('同步基线', sync.baselineDone ? '已建立' : '未建立'),
            Number.isInteger(sync?.pending) && row('待重试客户', sync.pending + ' 位'),
            (sync?.lastScan || sync?.lastPoll) && row('最近扫描', sync.lastScan || when(sync.lastPoll)),
            feishu?.lastWrite && row('最近写入飞书', when(feishu.lastWrite))),
          h('div', { className: 'sales-actions' },
            button(busy === 'connect' ? '连接中…' : '一键连接', { disabled: Boolean(busy) || !status, onClick: () => void refresh(true) }),
            quietButton(busy === 'refresh' ? '刷新中…' : '刷新状态', { disabled: Boolean(busy), onClick: () => void refresh(false) })),
          error && caption(error, { role: 'alert' }), message && caption(message, { role: 'status' })),
        status && h('section', { className: 'sales-set-card', 'aria-label': '同步明细' },
          h(NotificationLedger, { notifications: status.notifications, newFriendGroup: status.newFriendGroup,
            denied: sync?.noContactPermission, analysisCalls: status.analysisCalls, feishu, intake: status.intake })));
    }
    const OVL_POS = 'dsh-sales-inbox.pos.v2';
    const OVL_OPEN = 'dsh-sales-inbox.open';
    const OVL_W = 296;

    const overlayStyles = `
      .sales-ovl-root { position: fixed; z-index: 60; font-size: 12px; }
      .sales-ovl-card {
        width: 100%; box-sizing: border-box;
        background: var(--dsw-alias-bg-base, #fafbfc); color: var(--dsw-alias-label-primary, #1a1a1f);
        border: 1px solid var(--dsw-alias-line-secondary, rgba(0,0,0,.12)); border-radius: 10px;
        box-shadow: 0 8px 24px rgba(0,0,0,.14); overflow: hidden;
      }
      .sales-ovl-head { display: flex; align-items: center; gap: 7px; padding: 8px 10px; cursor: pointer; user-select: none; }
      .sales-ovl-title { flex: 1; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .sales-ovl-mark { color: var(--dsw-alias-label-tertiary, #76768a); font-size: 11px; }
      .sales-ovl-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
      .sales-ovl-body { border-top: 1px solid var(--dsw-alias-line-secondary, rgba(0,0,0,.12)); padding: 6px 10px 10px; }
      .sales-ovl-row { display: flex; align-items: baseline; gap: 6px; padding: 4px 0; }
      .sales-ovl-k { color: var(--dsw-alias-label-tertiary, #76768a); flex: none; width: 62px; }
      .sales-ovl-v { flex: 1; overflow-wrap: anywhere; }
      .sales-ovl-actions { display: flex; gap: 6px; margin-top: 8px; }
      .sales-ovl-btn {
        flex: 1; border: 1px solid var(--dsw-alias-line-secondary, rgba(0,0,0,.12)); border-radius: 6px;
        background: transparent; color: inherit; padding: 5px 6px; cursor: pointer; font-size: 12px;
      }
      .sales-ovl-btn:hover { background: var(--dsw-alias-bg-hover, rgba(0,0,0,.05)); }
      .sales-ovl-btn:disabled { opacity: .5; cursor: default; }
      .sales-ovl-err { color: var(--dsw-alias-state-danger-primary, #ff7875); margin-top: 6px; overflow-wrap: anywhere; }
      .sales-ovl-steps { margin-top: 8px; display: grid; gap: 3px; }
      .sales-ovl-step { display: flex; align-items: baseline; gap: 6px; overflow-wrap: anywhere; }
    `;

    function readOvlPos() {
      const fallback = { x: Math.max(16, window.innerWidth - OVL_W - 24), y: 72 };
      try {
        const raw = window.localStorage.getItem(OVL_POS);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
            return {
              x: Math.min(Math.max(parsed.x, 0), Math.max(0, window.innerWidth - OVL_W)),
              y: Math.min(Math.max(parsed.y, 0), Math.max(0, window.innerHeight - 60)),
            };
          }
        }
      } catch { return fallback; }
      return fallback;
    }

    function readOvlOpen() {
      try {
        const raw = window.localStorage.getItem(OVL_OPEN);
        if (raw === '0') return false;
        if (raw === '1') return true;
      } catch { return false; }
      return false;
    }

    function SalesOverlay() {
      const [open, setOpen] = useState(readOvlOpen);
      const [pos, setPos] = useState(readOvlPos);
      const [status, setStatus] = useState(null);
      const [error, setError] = useState(null);
      const [busy, setBusy] = useState(false);
      const [repairing, setRepairing] = useState(false);
      const [steps, setSteps] = useState([]);
      const drag = useRef(null);
      const moved = useRef(false);

      const load = async () => {
        try {
          const response = await fetch('/sales/api/status', { headers: { accept: 'application/json' } });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '读不到连接状态');
          setStatus(result);
          setError(null);
        } catch (caught) {
          setError(caught.message);
        }
      };

      useEffect(() => {
        void load();
        const timer = window.setInterval(() => { void load(); }, 60000);
        return () => window.clearInterval(timer);
      }, []);

      useEffect(() => {
        try { window.localStorage.setItem(OVL_POS, JSON.stringify(pos)); } catch { return; }
      }, [pos]);
      useEffect(() => {
        try { window.localStorage.setItem(OVL_OPEN, open ? '1' : '0'); } catch { return; }
      }, [open]);

      const onPointerDown = event => {
        if (event.button !== 0) return;
        moved.current = false;
        drag.current = { dx: event.clientX - pos.x, dy: event.clientY - pos.y };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { return; }
      };
      const onPointerMove = event => {
        if (!drag.current) return;
        moved.current = true;
        setPos({
          x: Math.min(Math.max(event.clientX - drag.current.dx, 0), Math.max(0, window.innerWidth - OVL_W)),
          y: Math.min(Math.max(event.clientY - drag.current.dy, 0), Math.max(0, window.innerHeight - 40)),
        });
      };
      const onPointerUp = () => { drag.current = null; };

      const wecom = status?.wecom;
      const sync = status?.sync;
      const feishuStat = status?.feishu;

      const wecomOk = Boolean(wecom?.token) && Boolean(wecom?.permission);
      const syncOk = Boolean(sync?.running);
      const feishuOk = (feishuStat?.failed ?? 0) === 0 && (feishuStat?.leads ?? 0) > 0;
      const allOk = wecomOk && syncOk;

      const dotColor = error
        ? 'var(--dsw-alias-state-danger-primary,#ff7875)'
        : status === null
          ? 'var(--dsw-alias-label-tertiary,#76768a)'
          : allOk
            ? 'var(--dsw-alias-state-success-primary,#3fb950)'
            : 'var(--dsw-alias-state-warn-primary,#f59e0b)';

      const headline = error
        ? '企微：不可用'
        : status === null
          ? '企微：检查中…'
          : allOk
            ? '企微：正常'
            : '企微：有问题';

      const row = (key, ok, text) => h('div', { className: 'sales-ovl-row', key },
        h('span', {
          className: 'sales-ovl-dot',
          style: { background: ok ? 'var(--dsw-alias-state-success-primary,#3fb950)' : 'var(--dsw-alias-state-danger-primary,#ff7875)' },
        }),
        h('span', { className: 'sales-ovl-k' }, key),
        h('span', { className: 'sales-ovl-v' }, text));

      return h('div', { className: 'sales-ovl-root', style: { left: pos.x + 'px', top: pos.y + 'px', width: OVL_W + 'px' } },
        h('style', null, overlayStyles),
        h('div', { className: 'sales-ovl-card' },
          h('div', {
            className: 'sales-ovl-head',
            onPointerDown,
            onPointerMove,
            onPointerUp,
            onClick: () => { if (!moved.current) setOpen(value => !value); },
            title: '拖动可移动，点击展开/收起',
          },
            h('span', { className: 'sales-ovl-dot', style: { background: dotColor } }),
            h('span', { className: 'sales-ovl-title' }, open ? '企微连接' : headline),
            h('span', { className: 'sales-ovl-mark' }, open ? '−' : '+')),
          open && h('div', { className: 'sales-ovl-body' },
            row('企业微信', wecomOk, wecomOk
              ? '令牌有效 · ' + (wecom.members ?? 0) + ' 名成员'
              : (wecom?.message || '未连通')),
            row('同步器', syncOk, syncOk
              ? 'PID ' + sync.pid + ' · 存量 ' + (sync.seen ?? 0) + ' 位'
              : '未运行'),
            row('飞书', feishuOk, (feishuStat?.synced ?? 0) + ' 同步 / ' + (feishuStat?.leads ?? 0) + ' 客资'),
            error && h('div', { className: 'sales-ovl-err' }, error),
            steps.length > 0 && h('div', { className: 'sales-ovl-steps' },
              steps.map(step => h('div', { className: 'sales-ovl-step', key: step.key },
                h('span', {
                  className: 'sales-ovl-dot',
                  style: { background: step.ok
                    ? 'var(--dsw-alias-state-success-primary,#3fb950)'
                    : 'var(--dsw-alias-state-danger-primary,#ff7875)' },
                }),
                h('span', null, step.text)))),
            h('div', { className: 'sales-ovl-actions' },
              h('button', {
                className: 'sales-ovl-btn',
                disabled: repairing || busy,
                onClick: async (event) => {
                  event.stopPropagation();
                  setRepairing(true);
                  setSteps([]);
                  try {
                    const response = await fetch('/sales/api/lead', {
                      method: 'POST',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify({ action: 'repair' }),
                    });
                    const result = await response.json();
                    if (!response.ok) throw new Error(result.error || '连接失败');
                    setSteps(result.repair?.steps || []);
                    await load();
                  } catch (caught) {
                    setError(caught.message);
                  } finally {
                    setRepairing(false);
                  }
                },
              }, repairing ? '连接中…' : '一键连接'),
              h('button', {
                className: 'sales-ovl-btn',
                disabled: busy || repairing,
                onClick: async (event) => {
                  event.stopPropagation();
                  setBusy(true);
                  await load();
                  setBusy(false);
                },
              }, busy ? '检查中…' : '检查'),
              h('button', {
                className: 'sales-ovl-btn',
                onClick: (event) => { event.stopPropagation(); window.location.hash = '#sales-mine'; },
              }, '工作台')))));
    }

    function TeamSalesPanel() {
      const parseRoute = () => {
        const raw = window.location.hash || '';
        const qIndex = raw.indexOf('?');
        const baseHash = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
        const hashQuery = qIndex >= 0 ? new URLSearchParams(raw.slice(qIndex + 1)) : new URLSearchParams();
        const searchQuery = new URLSearchParams(window.location.search);
        const params = new URLSearchParams({ desktop: '1' });
        if (searchQuery.get('sales-entry') === 'setup') params.set('setup', '1');
        for (const key of ['customer', 'quality', 'bind', 'setup']) {
          const value = hashQuery.get(key) || searchQuery.get(key);
          if (value) params.set(key, value);
        }
        const hash = salesSettingsHash(raw) || (baseHash === '#sales-workspace' || reportHashes.includes(baseHash) ? baseHash : '');
        return '/sales/team?' + params.toString() + hash;
      };
      const [src, setSrc] = useState(parseRoute);
      const [mode, setMode] = useState('team');
      useEffect(() => {
        const controller = new AbortController();
        const update = () => setSrc(parseRoute());
        window.addEventListener('hashchange', update);
        fetch('/api/sales/entry-mode', { signal: controller.signal })
          .then(response => {
            if (!response.ok) throw new Error();
            return response.json();
          })
          .then(result => { if (!controller.signal.aborted) setMode(result.mode); })
          .catch(() => { if (!controller.signal.aborted) setMode('unavailable'); });
        return () => { controller.abort(); window.removeEventListener('hashchange', update); };
      }, []);
      if (mode !== 'team') return caption(mode ? '暂时无法打开团队工作台' : '正在打开团队工作台…');
      return h('iframe', { title: '团队销售工作台', src,
        style: { width: '100%', height: '100%', minHeight: '600px', border: 0, display: 'block' } });
    }

    if (teamMode) return { SalesPanel };
    return {
      inject: ['slots'],
      apply(ctx) {
        let layout;
        let ready = false;
        const navigate = panel => layout?.selectPanel(panel);
        const activateLink = () => {
          if (!ready || !layout) return;
          const params = new URLSearchParams(window.location.search);
          if (!params.has('sales-entry') && params.has('panel') && !['sales-mine', 'sales-archive'].includes(params.get('panel'))) return;
          const rawHash = window.location.hash || '';
          const queryIndex = rawHash.indexOf('?');
          const baseHash = queryIndex === -1 ? rawHash : rawHash.slice(0, queryIndex);
          // 退役入口的旧书签统一落到真实客户工作台。
          if (['#sales', '#sales-feishu', '#sales-feishu-sync'].includes(baseHash)) {
            window.location.hash = '#sales-mine' + (queryIndex === -1 ? '' : rawHash.slice(queryIndex));
            navigate(mine);
            return;
          }
          if (baseHash === '#sales-archive') return navigate(archive);
          const settings = salesSettingsHash(rawHash);
          if (settings && baseHash !== '#sales-settings') {
            const query = new URLSearchParams(queryIndex === -1 ? '' : rawHash.slice(queryIndex + 1));
            query.set('section', new URLSearchParams(settings.split('?')[1]).get('section'));
            window.location.hash = '#sales-settings?' + query;
            return navigate(mine);
          }
          if (baseHash === '#sales-mine' || baseHash === '#sales-workspace' ||
              reportHashes.includes(baseHash) && baseHash !== '#sales-boss-board' ||
              params.has('sales-entry')) navigate(mine);
        };

        ctx.slots.inject('main', () => {
          const unregister = [ctx.slots.register({ name: 'main', key: mine },
            () => h(TeamSalesPanel, {}))];
          unregister.push(ctx.slots.register({ name: 'main', key: archive }, () => h(ArchivePanel, {})));
          ready = true;
          queueMicrotask(activateLink);
          return () => { ready = false; unregister.forEach(dispose => dispose()); };
        });
        ctx.slots.inject('sidebar.panellist', () => {
          // 每个部门插件只占侧栏一个入口（销售 / 人事 / …），部门内的页面用页内标签切换，方便以后合并。
          // 企微归档仍可从 #sales-archive 打开；接入检查等管理功能放在页内「设置」里。
          const removeMine = ctx.slots.register({
            name: 'sidebar.panellist', id: mine, order: 0, label: () => '销售',
          }, salesIcon);
          return () => { removeMine(); };
        });
        ctx.inject(['layout'], scope => {
          layout = scope.layout;
          queueMicrotask(activateLink);
          window.addEventListener('hashchange', activateLink);
          return () => window.removeEventListener('hashchange', activateLink);
        });
      },
    };
  },
};
const registerTeamView = window[Symbol.for('dsh-sales-inbox.team-view')];
if (typeof registerTeamView === 'function') registerTeamView(bundle.factory);
else window.__ModuleLoader__.load(bundle);
})();
