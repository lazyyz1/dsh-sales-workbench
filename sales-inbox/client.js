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
    const conn = 'sales-conn';
    let preferredLeadId;

    // 与 DeepSeek Harness 原生页面一致：白底、960 内容列、20px 标题、黑色主按钮、12px 圆角、无边框列表行。
    const styles = `
      .sales-native {
        --ink: var(--dsw-alias-label-primary, #0f1115);
        --muted: var(--dsw-alias-label-secondary, #61666b);
        --subtle: var(--dsw-alias-label-tertiary, #81858c);
        --paper: var(--dsw-alias-bg-base, #ffffff);
        --soft: var(--dsw-alias-bg-secondary, light-dark(#f9fafb, color-mix(in srgb, var(--ink) 5%, var(--paper))));
        --hover: var(--dsw-alias-interactive-bg-hover, rgba(38,49,72,.06));
        --line: color-mix(in srgb, var(--ink) 8%, transparent);
        --line-strong: color-mix(in srgb, var(--ink) 12%, transparent);
        --accent: var(--dsw-alias-state-business-primary, #4176e6);
        --accent-soft: color-mix(in srgb, var(--accent) 10%, transparent);
        --green: var(--dsw-alias-state-success-primary, light-dark(#24783a, #83d49a)); --green-soft: rgba(43,138,62,.1);
        --orange: var(--dsw-alias-state-warn-primary, light-dark(#b35c00, #f0ad63)); --orange-soft: rgba(217,115,13,.12);
        --red: var(--dsw-alias-state-danger-primary, light-dark(#c62f35, #ff9092)); --red-soft: rgba(229,72,77,.1);
        --primary-bg: var(--ink); --primary-ink: var(--paper);
        --desk: var(--paper); --card-shadow: none;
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

      /* ── 页面骨架 ─────────────────────────────────────────── */
      .sales-native .sales-page { max-width: 1008px; margin: 0 auto; padding: 28px 24px 40px; display: grid; gap: 18px; min-width: 0; position: relative; }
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
      .sales-native .sales-stat { background: var(--soft); border-radius: 16px; padding: 14px 16px; display: grid; gap: 4px; min-width: 0; }
      .sales-native .sales-stat > span { font-size: 12px; color: var(--subtle); }
      .sales-native .sales-stat strong { font-size: 22px; font-weight: 500; line-height: 30px; font-variant-numeric: tabular-nums; }
      .sales-native .sales-stat small { font-size: 12px; color: var(--muted); }
      .sales-native .sales-card { border: 1px solid var(--line); border-radius: 16px; padding: 14px 16px; display: grid; gap: 8px; min-width: 0; background: var(--paper); }
      .sales-native .sales-soft-card { background: var(--soft); border-radius: 16px; padding: 14px 16px; display: grid; gap: 8px; min-width: 0; }
      .sales-native .sales-banner { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 14px; border-radius: 14px; background: var(--soft); font-size: 13px; color: var(--muted); }
      .sales-native .sales-banner[data-tone="orange"] { background: var(--orange-soft); color: var(--orange); }
      .sales-native .sales-banner strong { color: var(--ink); font-weight: 500; }
      .sales-native .sales-setting-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--line); }
      .sales-native .sales-setting-row > :first-child { display: grid; gap: 2px; min-width: 0; }
      .sales-native .sales-setting-row small { font-size: 12px; color: var(--subtle); }

      /* ── 列表行（原生插件页的行） ──────────────────────────── */
      .sales-native .sales-items { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
      .sales-native .sales-item { width: 100%; display: flex; gap: 14px; align-items: center; padding: 8px; border: 0; border-radius: 20px; background: transparent; text-align: start; cursor: pointer; color: inherit; }
      .sales-native .sales-item:hover { background: var(--hover); }
      .sales-native .sales-item[data-hot="true"] { background: color-mix(in srgb, #d9730d 5%, transparent); }
      .sales-native .sales-item.sales-first-row { cursor: default; background: transparent; }
      .sales-native .sales-list-line { display: flex; align-items: center; gap: 6px; padding: 10px 8px; border-bottom: 1px solid var(--line); font-size: 13px; }
      .sales-native .sales-list-line > :last-child { margin-left: auto; }
      .sales-native .sales-positive { color: var(--green); }
      .sales-native .sales-warning { color: var(--orange); }
      .sales-native .sales-pill.sales-collection-pill { height: 28px; padding: 0 10px; }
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

      /* 本机企微接入向导（桌面引导）沿用结构，换成原生配色 */
      .sales-native .wecom-setup { --setup-ink: var(--ink); --setup-muted: var(--muted); --setup-line: var(--line); --setup-background: var(--paper); --setup-blue: var(--ink); --setup-blue-ink: var(--ink); --setup-blue-soft: var(--hover); padding: 0; color: var(--ink); background: transparent; }
      .wecom-setup__card { display: grid; grid-template-columns: 200px minmax(0, 1fr); width: 100%; min-height: 480px; border: 1px solid var(--setup-line); border-radius: 20px; overflow: hidden; background: var(--setup-background); }
      .wecom-setup__rail { display: flex; flex-direction: column; gap: 22px; padding: 18px 12px; border-right: 1px solid var(--setup-line); }
      .wecom-setup__brand { display: grid; gap: 3px; padding: 0 10px; }
      .wecom-setup__brand strong { font-size: 16px; font-weight: 500; }
      .wecom-setup__brand span, .wecom-setup__rail-note { font-size: 12px; color: var(--setup-muted); }
      .wecom-setup__steps { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
      .wecom-setup__step { display: flex; gap: 9px; align-items: center; min-height: 34px; padding: 0 10px; border-radius: 10px; color: var(--setup-muted); }
      .wecom-setup__step b { font-weight: 500; }
      .wecom-setup__step[aria-current=step] { background: var(--setup-blue-soft); color: var(--setup-ink); }
      .wecom-setup__step[data-done=true] { color: var(--setup-ink); }
      .wecom-setup__indicator { display: grid; place-items: center; width: 20px; height: 20px; flex: 0 0 20px; border: 1px solid var(--line-strong); border-radius: 50%; font-size: 11px; }
      .wecom-setup__step[aria-current=step] .wecom-setup__indicator { border-color: var(--setup-ink); }
      .wecom-setup__step[data-done=true] .wecom-setup__indicator { background: var(--primary-bg); color: var(--primary-ink); border-color: var(--primary-bg); }
      .wecom-setup__rail .wecom-setup__rail-note { margin-top: auto; padding: 12px 10px 0; border-top: 1px solid var(--setup-line); line-height: 1.6; }
      .wecom-setup__main { display: flex; flex-direction: column; min-width: 0; padding: 22px 24px; }
      .sales-native .wecom-setup__main h2 { font-size: 18px; font-weight: 500; }
      .sales-native .wecom-setup__lead { margin-top: 6px; font-size: 13px; color: var(--setup-muted); line-height: 1.65; }
      .wecom-setup__body { display: grid; gap: 12px; margin-top: 18px; min-width: 0; }
      .wecom-setup__notice, .wecom-setup__account, .wecom-setup__receipt, .wecom-setup__review { padding: 14px 16px; border-radius: 16px; background: var(--soft); min-width: 0; }
      .wecom-setup__notice { color: var(--setup-muted); line-height: 1.55; overflow-wrap: anywhere; }
      .wecom-setup__notice[data-error=true] { color: var(--red); background: var(--red-soft); }
      .wecom-setup__account { display: grid; gap: 6px; overflow-wrap: anywhere; }
      .wecom-setup__account strong { font-size: 16px; font-weight: 500; }
      .wecom-setup__account small, .wecom-setup__hint { color: var(--setup-muted); font-size: 13px; line-height: 1.55; }
      .wecom-setup__choices { display: grid; gap: 8px; max-height: 260px; overflow: auto; }
      .wecom-setup__choice { display: flex; align-items: flex-start; gap: 10px; cursor: pointer; }
      .wecom-setup__choice:has(:checked) { box-shadow: inset 0 0 0 1px var(--ink); }
      .wecom-setup__choice input { margin: 4px 0 0; accent-color: var(--ink); }
      .wecom-setup__choice span { display: grid; gap: 4px; min-width: 0; }
      .wecom-setup__identify { justify-self: start; }
      .wecom-setup__identity-form { display: grid; gap: 8px; }
      .wecom-setup__identity-form label { display: grid; gap: 4px; }
      .wecom-setup__identity-form input { width: 100%; }
      .wecom-setup__receipt { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
      .wecom-setup__metric { display: grid; gap: 4px; align-content: start; }
      .wecom-setup__metric dt { color: var(--setup-muted); font-size: 12px; }
      .wecom-setup__metric dd { margin: 0; font-size: 20px; font-weight: 500; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
      .wecom-setup__review { display: grid; gap: 9px; }
      .wecom-setup__review-list { display: grid; gap: 8px; max-height: 180px; overflow: auto; }
      .wecom-setup__review-list label { display: flex; gap: 8px; align-items: center; line-height: 1.5; overflow-wrap: anywhere; }
      .wecom-setup__footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; margin-top: auto; padding-top: 22px; gap: 12px; }
      .sales-native .wecom-setup__primary { height: 36px; padding: 0 16px; border: 0; border-radius: 12px; background: var(--primary-bg); color: var(--primary-ink); font-size: 13px; cursor: pointer; }
      .sales-native .wecom-setup__primary:hover:not(:disabled) { opacity: .86; }
      .wecom-setup__primary:disabled { opacity: .45; cursor: default; }
      .sales-native .wecom-setup__link { border: 0; border-radius: 8px; padding: 6px 4px; background: transparent; color: var(--setup-muted); cursor: pointer; }
      .sales-native .wecom-setup__link:hover { color: var(--setup-ink); }

      /* ── 窄屏 ─────────────────────────────────────────────── */
      @container (max-width: 760px) {
        .sales-native .sales-page { padding: 18px 14px 28px; }
        .sales-native .sales-stats[data-columns] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .sales-native .sales-first-row { flex-wrap: wrap; }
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
        .wecom-setup__card { grid-template-columns: minmax(0, 1fr); min-height: 0; }
        .wecom-setup__rail { border-right: 0; border-bottom: 1px solid var(--setup-line); }
        .wecom-setup__receipt { grid-template-columns: repeat(2, minmax(0, 1fr)); }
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
    `;

    const httpsLink = value => {
      const url = typeof value === 'string' && URL.parse(value);
      return url?.protocol === 'https:' && !url.username && !url.password ? url.href : null;
    };
    const timeFormat = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const when = iso => timeFormat.format(new Date(iso));
    const clockFormat = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const clock = value => clockFormat.format(new Date(value));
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
    const placeholderText = value => /^(?:待补充|待核对|待安排|未提及|待确认|待判断)$/.test(String(value ?? '').trim());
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

    async function getLead(payload, signal) {
      const request = payload ? {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      } : { signal };
      const response = await fetch(teamMode ? teamApi + 'customers' : payload ? '/sales/api/lead' : '/api/sales/lead', request);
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
    const pendingResponse = item => ['waiting', 'unknown'].includes(item.firstResponse?.state);
    const quietButton = (label, props = {}) => button(label, { className: 'sales-button sales-small-button', ...props });
    const stat = (label, value, note) => h('div', { className: 'sales-stat', key: label },
      h('span', null, label), h('strong', null, value), note && h('small', null, note));
    const eventLabel = { assign: '分派客资', follow: '记录跟进', import: '新增客户', handoff: '客户交接', grade: '客户分级',
      'queue-status': '客资状态', 'wecom-removed': '企微客户流失', 'wecom-restored': '企微客户恢复', 'identity-claim': '认领会话' };
    const queueLabels = { current: '当前', first: '初次跟进', following: '跟进中', reactivate: '待二次激活', closed: '已结束' };
    const inCurrentQueue = item => !['reactivate', 'closed'].includes(item.queueStatus);
    const queueLabel = item => queueLabels[item.queueStatus] || item.stage;
    const fact = (label, value) => h('div', { key: label }, h('dt', null, label), h('dd', null, value));

    const gradeLabel = value => h('span', { className: 'sales-grade', 'data-grade': value || '' }, value ? value + ' 级' : '待分级');
    const displayGrade = lead => lead.effectiveGrade ?? lead.grade;
    const businessTimeInput = (timeZone = 'Asia/Shanghai', date = new Date()) => new Intl.DateTimeFormat('sv-SE', {
      timeZone, dateStyle: 'short', timeStyle: 'short',
    }).format(date).replace(' ', 'T');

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

    const reportHashes = ['#sales-daily', '#sales-feishu-master', '#sales-boss-board'];

    const conversationLabels = { effective: '有具体业务交流', insufficient: '提到业务，交流待证实', none: '未见具体业务交流' };
    const confidenceLabel = confidence => ({ high: '把握高', medium: '把握一般', low: '把握低' })[confidence] || '';

    function BusinessFactNote({ item, onEdit, onRevoke }) {
      const fact = item.confirmation;
      if (!fact && !item.legacyIncomplete && !item.factHistory?.length) return null;
      return h('div', { className: 'sales-actions' },
        item.needsReview && caption(item.needsReview, { role: 'status' }),
        item.legacyIncomplete && caption('旧记录的时间或结果不完整，原记录已保留。'),
        item.factHistory?.length > 0 && h('details', null, h('summary', null, '确认历史与依据'),
          ...item.factHistory.map((row, index) => h('div', { key: row.eventId + ':' + index },
            caption([row.source, row.byName, row.at && when(row.at), row.confirmed ? '已确认' : '已撤销',
              row.confirmed ? row.reason : row.revokeReason]
              .filter(Boolean).join(' · ')),
            row.evidence?.length > 0 && evidenceList(row.evidence, '当时依据')))),
        item.canConfirm && fact && button(item.sourceLabel === '系统判定' ? '改判' : '修订记录', { onClick: () => onEdit(item) }),
        item.canConfirm && fact && button('撤销确认', { onClick: () => onRevoke(item) }));
    }

    const reviewKinds = {
      communication: { label: '有效沟通', positive: 'effective', yes: '确认有效', no: '算无效', suggest: 'AI 核对',
        statuses: conversationLabels, none: '无有效沟通' },
      appointment: { label: '预约', positive: 'ready', yes: '确认预约', no: '确认未达成预约', suggest: 'AI 核对预约',
        statuses: { ready: '客户已同意具体时间', pending: '预约待确认', none: '未见预约' }, none: '未达成预约' },
      diagnosis: { label: '完成诊断', positive: 'completed', yes: '确认完成诊断', no: '确认未完成诊断', suggest: 'AI 核对诊断',
        statuses: { completed: '有诊断完成记录', scheduled: '仅预约或准备', unclear: '诊断完成待核实', none: '未见诊断记录' }, none: '未完成诊断' },
    };

    function reviewVerdict(kind, suggestion, decision) {
      return suggestion ? (suggestion.status === (decision === 'none' ? 'none' : reviewKinds[kind].positive) ? 'adopt' : 'override') : undefined;
    }

    function DailyReviewCard({ kind, item, date, role, onUpdate, onEdit, onRevoke, batchChoice, onBatchChoice, locked }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [reason, setReason] = useState(item.confirmation?.reason || '');
      const spec = reviewKinds[kind];
      const draft = item.suggestion;
      const confirmed = item.confirmation;
      const confirmable = item.canConfirm && (!confirmed || item.stale) && (item.needsConfirmation || draft?.status === spec.positive);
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
              onBehalfOf: item.onBehalfOf, eventId: confirmed?.eventId, revision: item.factHistory?.at(-1)?.revision }) });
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
          draft ? pill('AI 建议：' + (appointmentTime ? '已约 ' + appointmentTime.slice(5).replace('T', ' ').replace('-', '/') : spec.statuses[draft.status] || '待核对')
            + (confidence ? '（' + confidence + '）' : ''), 'blue')
            : item.sourceLabel && pill(item.sourceLabel)),
        error && caption(error, { role: 'alert' }),
        draft ? h(Fragment, null,
          draft.reason && caption(draft.reason),
          quote && h('p', { className: 'sales-review-quote' }, '“' + quote.text + '”',
            quote.at && h('span', { className: 'sales-label' }, ' · ' + clock(quote.at))),
          draft.completedOn && caption('实际完成日期 · ' + draft.completedOn))
          : h('div', { className: 'sales-actions' }, caption(item.sourceCount + ' 条当天记录可核对'),
            quietButton(busy ? '核对中…' : spec.suggest, { disabled, onClick: () => void run('suggest') })),
        confirmed && caption([item.sourceLabel, confirmed.byName, confirmed.at && when(confirmed.at), confirmed.reason,
          confirmed.scheduledAt && '预约 ' + confirmed.scheduledAt.replace('T', ' ')].filter(Boolean).join(' · ')),
        draft && confirmable && h(Fragment, null,
          kind === 'communication' && !positive && draft.status !== 'none' && h('label', { className: 'sales-form' }, '如确认为有效，补充当天的业务依据',
            h('input', { type: 'text', maxLength: 200, value: reason, onChange: event => setReason(event.target.value) })),
          h('div', { className: 'sales-actions' },
            (positive || kind === 'communication' && draft.status !== 'none') && quietButton(
              appointmentTime ? '确认 ' + appointmentTime.slice(11, 16) : spec.yes, adopt(kind === 'communication' ? 'effective' : undefined)),
            draft.status === 'none' ? quietButton('确认' + spec.none, adopt('none'))
              : kind !== 'appointment' && quietButton(spec.no, { disabled, onClick: () => void run('confirm', 'none') }),
            kind === 'appointment' ? quietButton('改时间 / 不算', { disabled, onClick: () => onEdit(item) })
              : quietButton('改判', { disabled, onClick: () => onEdit(item) })),
          kind === 'communication' && positive && h('details', null, h('summary', null, '补充说明'),
            h('input', { type: 'text', 'aria-label': '补充说明', maxLength: 200, value: reason, onChange: event => setReason(event.target.value) }))),
        kind === 'appointment' && draft && confirmable && draft.status !== 'none' &&
          h('details', null, h('summary', null, '直接登记为未达成预约'),
            quietButton(spec.no, { disabled, onClick: () => void run('confirm', 'none') })),
        draft && !confirmed && !item.canConfirm && caption('由负责人确认后计入日报。'),
        evidence.length > 0 && h('details', null, h('summary', null, '查看全部依据'), evidenceList(evidence, spec.label + '依据')),
        onBatchChoice && h('label', { className: 'sales-actions' }, h('input', { type: 'checkbox', checked: Boolean(batchChoice), disabled,
          onChange: event => onBatchChoice(event.target.checked) }), '上传时确认' + spec.none),
        h(BusinessFactNote, { item, onEdit, onRevoke }));
    }

    const reviewedMetrics = {
      conversation: ['communicationConfirmed', 'communicationPending', '位待核'],
      booking: ['appointmentConfirmed', 'appointmentPending', '位待确认'],
      diagnosis: ['diagnosisConfirmed', 'diagnosisPending', '位待核'],
    };

    function DossierFields({ dossier }) {
      if (!dossier) return null;
      const values = Object.values(dossier.fields).filter(item => item.value || item.manual || item.candidates?.length || item.withdrawn);
      const source = item => caption([when(item.at), item.actor === '销售' ? '销售记录' : '客户自述', '“' + item.excerpt + '”'].join(' · '));
      return h(Fragment, null,
        dossier.unresolvedIdentity && caption('发现同名历史客资，身份待核对。', { role: 'status' }),
        values.length ? h('dl', { className: 'sales-facts sales-master-facts' },
          ...values.map(item => h('div', { key: item.label },
            h('dt', null, item.label), h('dd', null, item.value ? item.value + (item.manual ? ' · 人工修正' : '') :
              item.manual ? '已人工清空' : item.withdrawn ? '已撤回或未批准' : '待核对'),
            item.items?.length > 0 && h('details', null, h('summary', null, '查看各项依据（' + item.items.length + '）'),
              ...item.items.map(evidence => h('div', { key: evidence.id }, h('strong', null, evidence.value), source(evidence)))),
            item.candidates?.length > 0 && h('details', null, h('summary', null, item.manual ? '与人工值不同的聊天依据' : '待核候选'),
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

    function CustomerMaster({ role, customers, initialId, onBack, onCustomer, configured }) {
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
        try { setFillPreview(await dailyRequest(role, null, undefined, 'customer-fill-preview', id)); }
        catch (error) { setError(error.message); }
        finally { setBusy(false); }
      }
      const receipt = customer?.receipt;
      const syncLabel = customer?.queued?.issue || (customer?.queued ? '已排入自动同步' : null) ||
        { unconfigured: '飞书客户主表尚未配置', 'not-uploaded': '尚未上传',
        synced: receipt?.written === false ? '已核对，无需写入' : '已上传', updated: '有更新待上传',
        'needs-review': '待核对上次同步', retryable: '上次未发送，可重试' }[customer?.syncState];
      return h('section', { className: 'sales-daily', 'aria-label': '飞书客户主表' },
        h('div', { className: 'sales-sync-head' },
          h('h2', null, '飞书客户主表'),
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
          configured && button('预览自动填充', { disabled: busy || !customer, onClick: () => void seeChanges() }),
          httpsLink(customer?.url) && h('a', { href: (receipt?.target === customer.url && httpsLink(receipt.url)) || httpsLink(customer.url),
            target: '_blank', rel: 'noreferrer' }, '打开飞书客户主表')) : caption('暂无客户'),
        error && h('div', { className: 'sales-actions' }, caption(error, { role: 'alert' }),
          !customer && button('重新读取', { onClick: () => setRevision(value => value + 1) })),
        syncLabel && h('p', { role: 'status', className: 'sales-master-receipt' },
          syncLabel + (receipt?.at ? ' · 上次核验 ' + when(receipt.at) : '') +
            (receipt?.protectedCount ? ' · 保留 ' + receipt.protectedCount + ' 项原值' : '')),
        fillPreview?.id === id && h('section', { className: 'sales-section', 'aria-label': '飞书填充差异' },
          h('h3', null, '飞书填充差异'),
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

    function DailyDashboard({ role, masterCustomers, masterConfigured, masterOpen, selectedId, onCustomer, canUploadDaily, onBack, timezone }) {
      const [report, setReport] = useState(null);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      const [date, setDate] = useState(() => businessTimeInput(timezone).slice(0, 10));
      const [uploading, setUploading] = useState(false);
      const [uploadFeedback, setUploadFeedback] = useState(null);
      const [editor, setEditor] = useState(null);
      const [factBusy, setFactBusy] = useState(false);
      const [factError, setFactError] = useState('');
      const [reviewFilter, setReviewFilter] = useState('all');
      const [batchChoices, setBatchChoices] = useState({});
      const [yesterdayUploaded, setYesterdayUploaded] = useState(false);
      const factEditor = useRef(null);
      const today = businessTimeInput(timezone).slice(0, 10);
      const yesterday = new Date(Date.parse(today + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
      const showMaster = masterOpen && masterCustomers;
      useEffect(() => { if (editor) factEditor.current?.scrollIntoView({ block: 'nearest' }); }, [editor]);
      useEffect(() => {
        if (showMaster) return;
        const request = new AbortController();
        setReport(null);
        setError('');
        setBatchChoices({});
        dailyRequest(role, null, request.signal, 'personnel-preview', null, date).then(setReport).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        return () => request.abort();
      }, [role, revision, date, showMaster]);
      useEffect(() => {
        if (showMaster || role === 'manager') return;
        const request = new AbortController();
        dailyRequest(role, null, request.signal, 'personnel-preview', null, yesterday)
          .then(result => setYesterdayUploaded(Boolean(result.receipt)), () => {});
        return () => request.abort();
      }, [role, showMaster, yesterday, revision]);
      function chooseDate(day) {
        setUploadFeedback(null);
        setFactError('');
        setEditor(null);
        setDate(day);
      }

      async function uploadDaily(action = 'daily-confirm-upload') {
        setUploading(true);
        setUploadFeedback(null);
        try {
          const choices = report.pendingReviews.filter(item => batchChoices[item.kind + '|' + item.id])
            .map(({ kind, id }) => ({ kind, id, decision: 'none' }));
          const { receipt } = await dailyRequest(role, { action, date,
            version: report.batchVersion, decisions: choices });
          setUploadFeedback({ text: receipt.mode === 'withdrawn' ? '飞书已读回撤回状态' :
            receipt.mode === 'manual' ? '已人工定版' : receipt.created ? '已上传到飞书' : '飞书日报原行已更新' });
          setRevision(value => value + 1);
        } catch (error) {
          setUploadFeedback({ text: error.message, error: true });
          setRevision(value => value + 1);
        } finally {
          setUploading(false);
        }
      }
      async function editFact(kind, item, fields) {
        setFactBusy(true);
        setFactError('');
        try {
          await dailyRequest(role, { id: item.id, date, action: kind + '-confirm', eventId: item.confirmation?.eventId,
            revision: item.factHistory?.at(-1)?.revision, onBehalfOf: item.onBehalfOf, ...fields });
          setEditor(null);
          setRevision(value => value + 1);
        } catch (error) {
          setFactError(error.message);
        } finally { setFactBusy(false); }
      }
      const factActions = kind => ({
        onEdit: item => setEditor({ kind, item, override: Boolean(item.suggestion) }),
        onRevoke: item => {
          if (window.confirm('撤销后将更新该日期的日报，历史记录会保留。')) void editFact(kind, item, { operation: 'revoke' });
        },
      });
      if (showMaster) {
        return h(CustomerMaster, { role, customers: masterCustomers, initialId: selectedId, onCustomer, configured: masterConfigured,
          onBack: onBack || (() => { window.location.hash = '#sales-daily'; }) });
      }
      if (!report) return h('section', { className: 'sales-daily' }, caption(error || '正在读取人员日报…', { role: error ? 'alert' : 'status' }),
        error && button('返回今天', { onClick: () => {
          setDate(businessTimeInput(timezone).slice(0, 10));
          setRevision(value => value + 1);
        } }));
      const max = Math.max(1, ...report.rows.map(row => row.wechatAdded));
      const activity = report.activity || [];
      const activityById = new Map(activity.map(row => [row.id, row]));
      const reviews = [['communication', report.reviews], ['appointment', report.appointments], ['diagnosis', report.diagnoses]]
        .flatMap(([kind, items]) => (items || []).map(item => ({ kind, item })));
      const pending = reviews.filter(({ item }) => item.needsConfirmation);
      const automatic = reviews.filter(({ item }) => !item.needsConfirmation && (item.source === 'system' || item.sourceLabel === '系统判定'));
      const pendingByKey = new Map(report.pendingReviews.map(item => [item.kind + '|' + item.id, item]));
      const batchReady = report.pendingReviews.every(item => item.decision || batchChoices[item.kind + '|' + item.id]);
      const reviewCard = ({ kind, item }) => {
        const key = kind + '|' + item.id;
        const batch = pendingByKey.get(key);
        return h(DailyReviewCard, { key, kind, item, date, role, ...factActions(kind), locked: uploading,
          batchChoice: batchChoices[key], onBatchChoice: canUploadDaily && !batch?.decision && batch?.canConfirmNegative
            ? checked => setBatchChoices(current => ({ ...current, [key]: checked })) : null,
          onUpdate: () => setRevision(value => value + 1) });
      };
      const pendingNote = count => count ? count + ' 项待确认' : '已计入';
      const cells = (row, withBar) => report.metrics.map(({ id, status }) => {
        const reviewed = reviewedMetrics[id];
        const funnelValue = row[{ newLeads: 'newLeads', sale: 'sales', payment: 'payments' }[id]];
        const value = id === 'wechatAdded'
          ? h('span', { className: 'sales-daily-meter' }, h('strong', null, row.wechatAdded),
            withBar && row.wechatAdded > 0 && h('i', { 'aria-hidden': true, style: { width: 42 * row.wechatAdded / max + 'px' } }))
          : reviewed
            ? h('span', { className: 'sales-conversation-count' }, h('strong', null, row[reviewed[0]]),
              row[reviewed[1]] > 0 && h('small', { className: 'sales-muted' }, row[reviewed[1]] + ' ' + reviewed[2]))
            : h('span', { className: 'sales-muted', 'aria-label': status },
              funnelValue > 0 || status !== '缺来源' ? (funnelValue ?? '—') : '—');
        return h('td', { key: id }, value);
      });
      const showReceipts = role === 'manager' || teamMode;
      return h('section', { className: 'sales-daily', 'aria-label': role === 'manager' ? '团队日报' : '我的日报' },
        canUploadDaily && h('div', { className: 'sales-daily-upload' }, button(uploading ? '正在上传…' : '确认并上传飞书', {
          className: 'sales-button sales-primary', disabled: uploading || !batchReady, onClick: () => void uploadDaily(),
          title: batchReady ? undefined : '请先核对待确认事项',
        }), h('div', { className: 'sales-actions' },
          quietButton('人工定版', { disabled: uploading || report.pendingReviews.length > 0,
            onClick: () => { if (window.confirm('人工定版后，自动任务会跳过这份日报。')) void uploadDaily('daily-finalize'); } }),
          report.receipt && report.receipt.mode !== 'withdrawn' && quietButton('撤回日报', { disabled: uploading,
            onClick: () => { if (window.confirm('将飞书原记录标记为已撤回。')) void uploadDaily('daily-withdraw'); } }))),
        h('div', { className: 'sales-toolbar sales-report-toolbar' },
          h('div', { className: 'sales-chips' },
            ...[[report.today, '今天 ' + report.today.slice(5).replace('-', '/')], [yesterday, '昨天' + (yesterdayUploaded ? ' · 已上传' : '')]]
              .map(([day, label]) => button(label, { key: day, className: 'sales-chip', 'aria-pressed': day === date,
                disabled: uploading, onClick: () => chooseDate(day) })),
            h('label', { className: 'sales-chip sales-date-chip', 'data-selected': ![report.today, yesterday].includes(date) },
              [report.today, yesterday].includes(date) ? '选择日期' : date,
              h('input', { type: 'date', 'aria-label': '选择日期', value: date, max: report.today, disabled: uploading,
                onClick: event => { try { event.currentTarget.showPicker?.(); } catch { /* native date control remains available */ } },
                onChange: event => { if (event.target.value) chooseDate(event.target.value); } }))),
          h('div', { className: 'sales-actions' }, h('span', { className: 'sales-label' }, '跟进按聊天、补录和电话记录汇总'),
            quietButton('刷新日报', { disabled: uploading, onClick: () => setRevision(value => value + 1) }))),
        h('div', { className: 'sales-stats', 'data-columns': 5 },
          stat('新加微', report.totals.wechatAdded, '来自企微'),
          stat('跟进客户', report.activityTotal?.followed ?? 0,
            '聊天 ' + (report.activityTotal?.chatFollowed ?? 0) + ' · 电话 ' + (report.activityTotal?.phoneCalls ?? 0) +
            ' 通 · 导入 ' + (report.activityTotal?.recordingsImported ?? 0) + ' 份'),
          stat('有效沟通', report.totals.communicationConfirmed, pendingNote(report.totals.communicationPending)),
          stat('预约', report.totals.appointmentConfirmed, pendingNote(report.totals.appointmentPending)),
          stat('完成诊断', report.totals.diagnosisConfirmed, pendingNote(report.totals.diagnosisPending))),
        uploadFeedback && caption(uploadFeedback.text, { role: uploadFeedback.error ? 'alert' : 'status' }),
        factError && caption(factError, { role: 'alert' }),
        h('div', { className: 'sales-section-title' }, h('h3', null, role === 'manager' ? '待确认' : '待你确认'),
          h('span', null, '请核对原话和实际业务结果')),
        pending.length ? h('div', { className: 'sales-review-list' }, ...pending.map(reviewCard)) : caption('暂无待确认事项。'),
        h('details', { className: 'sales-disclosure' },
          h('summary', null, '已自动计入 ' + automatic.length + ' 项 ', h('span', { className: 'sales-label' }, '· 点开查看和改判')),
          automatic.length ? h('div', { className: 'sales-review-list' }, ...automatic.map(reviewCard)) : caption('暂无自动计入的事项。')),
        editor && h('form', { key: editor.kind + ':' + editor.item.id, className: 'sales-form sales-card', ref: factEditor, onSubmit(event) {
          event.preventDefault();
          const fields = Object.fromEntries(new FormData(event.currentTarget));
          const changedTime = editor.kind === 'appointment' && fields.scheduledAt && fields.scheduledAt !== editor.item.suggestion?.scheduledAt;
          void editFact(editor.kind, editor.item, { ...fields, manual: true,
            aiVerdict: editor.override ? changedTime ? 'override' : reviewVerdict(editor.kind, editor.item.suggestion, fields.decision) : undefined });
        } },
          h('div', { className: 'sales-actions' },
            h('label', null, '客户 ', h('select', { value: editor.item.id, disabled: Boolean(editor.item.confirmation || editor.override),
              onChange: event => setEditor({ ...editor, item: report.manualTargets.find(row => row.id === event.target.value) }) },
              ...(editor.override || editor.item.confirmation ? [editor.item] : report.manualTargets).map(row => h('option', { key: row.id, value: row.id }, row.name)))),
            h('label', null, '事项 ', h('select', { value: editor.kind, disabled: Boolean(editor.item.confirmation || editor.override),
              onChange: event => setEditor({ ...editor, kind: event.target.value }) },
              h('option', { value: 'communication' }, '有效沟通'), h('option', { value: 'appointment' }, '预约'),
              h('option', { value: 'diagnosis' }, '完成诊断')))),
          h('label', null, editor.kind === 'appointment' ? '客户同意时间（业务时间）' : '实际发生时间（业务时间）',
            h('input', { type: 'datetime-local', name: 'occurredAt', required: true,
              defaultValue: editor.item.confirmation?.occurredAt
                ? businessTimeInput(timezone, new Date(editor.item.confirmation.occurredAt))
                : '' })),
          editor.kind === 'appointment' && h('label', null, '约定时间 ',
            h('input', { type: 'datetime-local', name: 'scheduledAt',
              defaultValue: editor.item.confirmation?.scheduledAt || editor.item.suggestion?.scheduledAt || '' })),
          h('select', { name: 'decision', 'aria-label': '确认结果', key: editor.kind,
            defaultValue: editor.item.confirmation?.decision || 'effective' },
            h('option', { value: 'effective' }, { communication: '有效沟通', appointment: '已达成预约', diagnosis: '已完成诊断' }[editor.kind]),
            h('option', { value: 'none' }, { communication: '无有效沟通', appointment: '未达成预约', diagnosis: '未完成诊断' }[editor.kind])),
          h('label', null, '事实和依据', h('textarea', { name: 'reason', required: true, maxLength: 200,
            defaultValue: editor.item.confirmation?.reason || '' })),
          h('div', { className: 'sales-actions' }, button('保存事实', { type: 'submit', disabled: factBusy }),
            button('取消登记', { onClick: () => setEditor(null) }))),
        report.manualTargets?.length > 0 && !editor && h('div', { className: 'sales-actions' }, quietButton('人工登记业务事实', {
          onClick: () => setEditor({ kind: 'communication', item: report.manualTargets[0] }),
        })),
        h('details', { className: 'sales-disclosure' }, h('summary', null, '更多日报明细'),
        h('div', { className: 'sales-daily' },
        report.availableDates.length > 0 && h('div', { className: 'sales-actions sales-personnel-dates', 'aria-label': '有记录的日期' },
          h('span', { className: 'sales-muted' }, '有记录的日期'),
          ...report.availableDates.slice(0, 6).map(day => button(day, {
            key: day, className: 'sales-button sales-personnel-date', 'aria-pressed': day === date,
            disabled: uploading, onClick: () => { setUploadFeedback(null); setEditor(null); setDate(day); },
          }))),
        h('h2', null, '人员汇总'),
        h('div', { className: 'sales-daily-table sales-personnel-table' }, h('table', { 'aria-label': '人员日报' },
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, '销售'),
            ...report.metrics.map(metric => h('th', { key: metric.id, scope: 'col' }, metric.label, h('small', null, metric.status))),
            h('th', { scope: 'col' }, '跟进客户'), h('th', { scope: 'col' }, '企微聊天'), h('th', { scope: 'col' }, '人工记录'),
            h('th', { scope: 'col' }, '跟进记录'), h('th', { scope: 'col' }, '电话客户'),
            showReceipts && h('th', { scope: 'col' }, '日报状态'))),
          h('tbody', null, ...report.rows.map(row => {
            const activity = activityById.get(row.id);
            const receipt = activity?.receipt;
            return h('tr', { key: row.id },
              h('th', { scope: 'row' }, row.name), ...cells(row, true),
              h('td', null, activity?.followed ?? 0), h('td', null, activity?.chatFollowed ?? 0), h('td', null, activity?.manualFollowed ?? 0),
              h('td', null, activity?.followEvents ?? 0), h('td', null, activity?.phoneCustomers ?? 0),
              showReceipts && h('td', null, activity?.dailyStatus || '未产生业务',
                activity?.syncState === 'updated' && caption('有更新待上传'),
                httpsLink(receipt?.url) && h('a', { href: httpsLink(receipt.url), target: '_blank', rel: 'noreferrer' }, ' · 上次回执')));
          })),
          h('tfoot', null, h('tr', null, h('th', { scope: 'row' }, '合计'), ...cells(report.totals, false),
            ...['followed', 'chatFollowed', 'manualFollowed'].map(key => h('td', { key }, report.activityTotal?.[key] ?? 0)),
            h('td', null, activity.reduce((sum, item) => sum + (item.followEvents ?? 0), 0)),
            h('td', null, activity.reduce((sum, item) => sum + (item.phoneCustomers ?? 0), 0)),
            showReceipts && h('td', null, activity.filter(item => item.receipt).length + ' / ' + report.rows.length))))),
        caption('表内按事实发生日和当时的负责人汇总，统计日期使用业务时间。'),
        report.leadCohort && h('section', { 'aria-label': '当日新增线索批次转化' }, h('h2', null, '当日新增线索批次转化'),
          caption('截至 ' + report.today + ' 已核验：' +
            [['size', '线索'], ['added', '加微'], ['communication', '有效沟通'], ['appointment', '预约'],
              ['diagnosis', '完成诊断'], ['sale', '成交'], ['payment', '付款']]
              .map(([key, label]) => label + ' ' + (report.leadCohort[key] ?? 0)).join(' · '))),
        report.firstResponse && h('section', { 'aria-label': '首响统计' }, h('h2', null, '首响统计'),
          h(FirstResponseReport, { rows: report.firstResponse })),
        h('div', { className: 'sales-actions', role: 'group', 'aria-label': '日报事项筛选' },
          ...[['all', '全部事项'], ['pending', role === 'manager' ? '待确认' : '待你确认'],
            ...(role === 'manager' ? [['system', '系统判定']] : [])].map(([value, label]) =>
            button(label, { key: value, 'aria-pressed': reviewFilter === value, onClick: () => setReviewFilter(value) }))),
        h('div', { className: 'sales-review-list' }, ...reviews.filter(({ item }) => reviewFilter === 'all' ||
          (reviewFilter === 'pending' ? item.needsConfirmation : item.source === 'system' || item.sourceLabel === '系统判定')).map(reviewCard)),
        h('details', { className: 'sales-personnel-sources' }, h('summary', null, '查看统计口径和缺少的数据'),
          h('dl', null, ...report.metrics.map(metric => h(Fragment, { key: metric.id },
            h('dt', null, h('strong', null, metric.label)), h('dd', { className: 'sales-muted' }, metric.detail))))))),
        date === report.today && h(Fragment, null, h('h2', null, '到期与逾期待办'),
          report.overdueDaily?.length > 0 && h('ul', { 'aria-label': '昨日日报待确认' },
            report.overdueDaily.map(row => h('li', { key: row.id }, row.name + '昨日日报待确认 ' + row.needsConfirmation + ' 项'))),
          report.pending.length ? h('div', { className: 'sales-daily-pending' }, ...report.pending.map(item =>
            h('button', { key: item.id, type: 'button', className: 'sales-daily-todo', onClick: () => onCustomer(item.id) },
              h('span', { className: 'sales-daily-person' }, gradeLabel(item.grade), h('strong', null, item.name)),
              h('span', { className: 'sales-daily-step' }, [item.purchase, item.nextStep].filter(Boolean).join(' · ')),
              h('span', { className: 'sales-muted' }, item.owner + ' · ' + item.nextAt),
              h('span', { className: 'sales-status', 'data-stage': item.overdue ? '逾期' : '今日到期' }, item.overdue ? '逾期' : '今日到期'))))
            : caption('当前没有到期或逾期待办。')));
    }

    function teamAlerts({ leads, ledger, pendingClaims, report, onCustomer, onClaims, onSettings, onReports }) {
      const people = ledger?.collectionEmployees || [];
      const actions = [];
      for (const row of ledger?.noContactPermission || []) {
        const name = people.find(person => person.memberId === row.memberId)?.name || row.memberId;
        actions.push({ key: 'permission:' + row.memberId, tone: 'red',
          text: name + ' 的企微账号没有「客户联系」权限，新客户进不来', label: '查看处理办法', run: () => onSettings('wecom') });
      }
      const timeouts = new Set((ledger?.notifications?.recent || []).filter(row =>
        ['first-response', 'first-response-15', 'first-response-30'].includes(row.type) && dateKey(row.updated) === report.today).map(row => row.lead));
      const late = leads.filter(item => timeouts.has(item.id) || item.firstResponse?.overdue === true);
      for (const lead of late) {
        const first = lead.firstResponse;
        const detail = first?.state === 'replied' ? '首响用了 ' + first.minutes + ' 分钟' : '首响超时';
        actions.push({ key: 'late:' + lead.id, tone: 'orange', text: lead.name + ' ' + detail +
          (lead.owner?.name ? '（负责人：' + lead.owner.name + '）' : ''), label: '查看客户', run: () => onCustomer(lead.id) });
      }
      const overdue = (report.firstResponse || []).reduce((sum, row) => sum + (row.overdue || 0), 0);
      if (overdue > late.length) actions.push({ key: 'overdue', tone: 'orange',
        text: '另有 ' + (overdue - late.length) + ' 位客户首响超时', label: '查看首响', run: () => onReports('first') });
      if (pendingClaims > 0) actions.push({ key: 'claims', tone: 'blue',
        text: pendingClaims + ' 个本机会话等确认属于哪位客户', label: '去认领', run: onClaims });
      for (const person of people.filter(row => row.freshness === 'stale' || row.state === 'offline')) {
        actions.push({ key: 'collection:' + person.employeeId, tone: 'orange', text: person.name + ' 的采集已超过工作时段的更新期限',
          label: '查看采集状态', run: () => onSettings('connection') });
      }
      const unsubmitted = new Map();
      for (const row of report.overdueDaily || []) unsubmitted.set(row.id, row.name + ' 的昨日日报还有 ' + row.needsConfirmation + ' 项待确认');
      for (const row of report.activity || []) {
        if (row.hasBusiness && !row.receipt && !unsubmitted.has(row.id)) unsubmitted.set(row.id, row.name + ' 的今日日报尚未上传');
      }
      for (const [id, text] of unsubmitted) actions.push({ key: 'report:' + id, tone: 'orange',
        text, label: '查看日报', run: () => onReports('daily') });
      return actions;
    }

    function TeamDashboard({ data, admin, onCustomer, onClaims, onSettings, onReports, onMaster }) {
      const [report, setReport] = useState(null);
      const [ledger, setLedger] = useState(null);
      const [directory, setDirectory] = useState([]);
      const [error, setError] = useState('');
      const [ledgerError, setLedgerError] = useState('');
      const [revision, setRevision] = useState(0);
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
      }, [admin, revision, data]);
      if (!report) return h('section', { className: 'sales-daily' },
        caption(error || '正在读取团队数据…', { role: error ? 'alert' : 'status' }),
        error && button('重新读取', { onClick: () => setRevision(value => value + 1) }));
      const employee = ledger?.collectionEmployees || [];
      const roster = new Map([
        ...employee.map(row => [row.ownerId || row.employeeId, { id: row.ownerId || row.employeeId, name: row.name }]),
        ...report.rows.filter(row => row.id !== 'manager').map(row => [row.id, row]),
        ...directory.filter(row => row.status !== 'disabled').map(row => [row.id, row]),
      ]);
      const responseRows = report.firstResponse || data.firstResponseToday || [];
      const replied = responseRows.reduce((sum, row) => sum + (row.replied || 0), 0);
      const average = replied ? Math.round(responseRows.reduce((sum, row) => sum + (row.averageMinutes || 0) * (row.replied || 0), 0) / replied * 10) / 10 : null;
      const overdue = responseRows.reduce((sum, row) => sum + (row.overdue || 0), 0);
      const activity = report.activity || [];
      const alerts = teamAlerts({ leads: data.leads || [], ledger, report, pendingClaims: data.pendingClaims,
        onCustomer, onClaims, onSettings, onReports });
      const activityById = new Map(activity.map(row => [row.id, row]));
      const summaryRows = new Map(report.rows.map(row => [row.id, row]));
      const collectState = { fresh: '正常', waiting: '等待采集', stale: '断线', 'off-hours': '非工作时段' };
      return h('section', { className: 'sales-daily sales-team-overview', 'aria-label': '团队' },
        h('div', { className: 'sales-stats', 'data-columns': 4 },
          stat('今天新客', report.totals.wechatAdded, roster.size + ' 人'),
          stat('平均首响', average == null ? '—' : average + ' 分钟', '超时 ' + overdue + ' 位'),
          stat('跟进客户', report.activityTotal?.followed ?? 0, '聊天 ' + (report.activityTotal?.chatFollowed ?? 0) +
            ' · 电话 ' + (report.activityTotal?.phoneCalls ?? 0) + ' 通 · 导入 ' + (report.activityTotal?.recordingsImported ?? 0) + ' 份'),
          stat('日报', activity.filter(row => row.receipt && row.id !== 'manager').length + ' / ' + roster.size, '已上传 / 团队人数')),
        h('div', { className: 'sales-section-title' }, h('h3', null, '需要你处理')),
        (error || ledgerError) && caption(error || ledgerError, { role: 'alert' }),
        alerts.length ? h('ul', { className: 'sales-items' }, ...alerts.map(row =>
          h('li', { className: 'sales-team-alert', key: row.key },
            h('span', null, h('i', { className: 'sales-dot-state', 'data-tone': row.tone, 'aria-hidden': true }), row.text),
            quietButton(row.label, { onClick: row.run })))) : caption(ledger ? '当前暂无待处理事项。' : '正在读取通知和采集状态…'),
        h('div', { className: 'sales-section-title' }, h('h3', null, '今天每个人')),
        h('div', { className: 'sales-daily-table sales-team-table' }, h('table', { 'aria-label': '今天每个人' },
          h('thead', null, h('tr', null, ...['人员', '新客', '平均首响', '超时', '跟进客户', '采集', '日报']
            .map(label => h('th', { key: label, scope: 'col' }, label)))),
          h('tbody', null, ...[...roster.values()].map(person => {
            const source = employee.find(row => row.employeeId === person.id || row.ownerId === person.id);
            const row = activityById.get(person.id);
            const first = responseRows.find(item => item.id === person.id);
            const synced = row?.dailyStatus === '已上传' && row?.syncState !== 'updated';
            const wecom = person.status === 'pending-login' ? '企微 · 未登录' : person.wecomBound || source ? '企微已绑定' : '';
            return h('tr', { key: person.id },
              h('th', { scope: 'row' }, h('span', { className: 'sales-team-person' },
                h('span', { className: 'sales-tile', 'aria-hidden': true }, [...person.name][0]),
                h('span', null, h('strong', null, person.name), wecom && h('small', null, wecom)))),
              h('td', null, summaryRows.get(person.id)?.wechatAdded ?? '—'),
              h('td', null, first?.averageMinutes == null ? '—' : first.averageMinutes + ' 分钟'),
              h('td', { className: first?.overdue > 0 ? 'sales-warning' : undefined }, first?.overdue ?? '—'),
              h('td', null, row?.followed ?? '—'),
              h('td', { className: source?.freshness === 'fresh' ? 'sales-positive' : source?.freshness === 'stale' ? 'sales-warning' : undefined },
                source ? collectState[source.freshness] || '待核对' : '暂无采集状态'),
              h('td', { className: synced ? 'sales-positive' : row?.needsConfirmation ? 'sales-warning' : undefined },
                row?.syncState === 'updated' ? '有更新待上传' : row?.dailyStatus || '—'));
          })))),
        h('div', { className: 'sales-actions' },
          quietButton('团队日报明细', { onClick: () => onReports('daily') }),
          onMaster && quietButton('飞书客户主表', { onClick: onMaster }),
          quietButton('刷新团队', { onClick: () => setRevision(value => value + 1) })));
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
          suggestion.evidence.length ? evidenceList(suggestion.evidence, '分级证据') : caption('现有记录还不足以确认具体需求。'),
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
        scoped && caption('购买事项的等级、依据和人工确认在画像首屏查看。'),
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
            event.evidence?.length > 0 && evidenceList(event.evidence, '分级证据')))),
        canEdit && h('details', { className: 'sales-daily-form-details' }, h('summary', null, '补录一条跟进'),
          h('form', { className: 'sales-form', onSubmit: event => submit(event, 'backfill') },
            h('div', { className: 'sales-daily-plan' },
              label('实际发生时间（业务时间）', h('input', { name: 'occurredAt', type: 'datetime-local', defaultValue: businessTimeInput(timezone), required: true })),
              label('沟通渠道', h('select', { name: 'channel', defaultValue: '企微' }, ...['企微', '电话', '其他'].map(item => option(item))))),
            label('补录沟通结果', h('textarea', { name: 'note', maxLength: 500, required: true })),
            h('div', null, primary('保存补录')))));
    }

    function FirstResponseReport({ rows }) {
      return h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '首响统计' },
        h('thead', null, h('tr', null, ...['销售', '当日进线', '当日接管', '批次按时', '批次未达标', '平均工作分钟',
          '中位工作分钟', '当日实际触发超时', '批次待核']
          .map(label => h('th', { key: label, scope: 'col' }, label)))),
        h('tbody', null, ...rows.map(row => h('tr', { key: row.id },
          h('th', { scope: 'row' }, row.name), h('td', null, row.cohort?.intake ?? 0), h('td', null, row.cohort?.handoff ?? 0),
          h('td', null, row.cohort?.withinSla ?? 0), h('td', null, row.cohort?.missed ?? 0),
          h('td', null, row.averageMinutes ?? '—'),
          h('td', null, row.medianMinutes ?? '—'), h('td', null, row.overdue), h('td', null, row.unknown))))));
    }

    function FirstResponsePanel({ response, owner, confirming, matching, candidates, busy, onAsk, onConfirm, onMatch, onConfirmMatch }) {
      const label = response.state === 'replied' ? '已首响 · ' + response.minutes + ' 工作分钟 · ' +
        ({ chat: '聊天', manual: '点击确认', backfill: '实际回复补录' }[response.source] || '已核验') : response.state === 'waiting' ? '待人工首响' :
        response.state === 'not-tracked' ? '未纳入首响统计' : response.reason === 'possible-reply' ? '可能已回复（待匹配）' :
        response.reason === 'collection-not-fresh' ? '首响未知 · 采集未更新' :
        response.reason === 'unverified-message-type' ? '首响未知 · 消息类型待核' : '首响未知 · 会话未匹配';
      return h('section', { className: 'sales-section', 'aria-label': '首响' },
        caption(label, { role: 'status' }),
        response.reason === 'possible-reply' && onMatch && button('确认是这位客户', { onClick: onMatch }),
        owner && matching && candidates.map(candidate => h('div', { key: candidate.id, className: 'sales-actions' },
          h('a', { href: '/sales/team?' + new URLSearchParams({ customer: candidate.id }), target: '_blank', rel: 'noreferrer' },
            '核对本机会话 · ' + candidate.name),
          button('确认关联', { disabled: busy, onClick: () => onConfirmMatch(candidate.id) }))),
        owner && ['waiting', 'unknown'].includes(response.state) &&
          button(confirming ? '确认已回复' : '我已回复', { disabled: busy, onClick: confirming ? onConfirm : onAsk }));
    }

    const recordingStates = { queued: '排队中', running: '转写中', ready: '已转写', failed: '转写失败', revoked: '已撤销' };

    function CustomerRecordings({ leadId }) {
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
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '录音上传失败');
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
        data?.canUpload && h('form', { className: 'sales-form', onSubmit: upload },
          h('label', null, '录音文件', h('input', { name: 'file', type: 'file', accept: '.mp3,.wav,.m4a,.ogg,.aac,.amr', required: true })),
          h('label', null, '实际通话时间（UTC+8）', h('input', { name: 'occurredAt', type: 'datetime-local', required: true })),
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

    function CustomerDetail({ lead, agents, dailyAgents, role, busy, onSubmit, onRevokeBackfill, gradingReady,
      readOnly, onMasterUpload, masterReceipt, firstResponsePanel, initialPanel = 'overview', onClose, feedback, onOpenChat, phoneUnavailable, timezone }) {
      const [panel, setPanel] = useState(initialPanel);
      const [editor, setEditor] = useState('');
      const [replyGeneration, setReplyGeneration] = useState(false);
      const [confirmBackfill, setConfirmBackfill] = useState('');
      const [chat, setChat] = useState(null);
      const [dossier, setDossier] = useState(null);
      const [followDate, setFollowDate] = useState(lead?.nextAt || '');
      const [chatError, setChatError] = useState('');
      const planEditor = useRef(null);
      useEffect(() => { if (editor) planEditor.current?.scrollIntoView({ block: 'nearest' }); }, [editor]);
      useEffect(() => setFollowDate(lead?.nextAt || ''), [lead?.nextAt]);
      useEffect(() => {
        if (!teamMode || !lead) return;
        const request = new AbortController();
        salesApi('chat?' + new URLSearchParams({ lead: lead.id }), null, request.signal).then(result => {
          if (result.active?.id === lead.id) setChat(result.active);
        }, failure => { if (!request.signal.aborted) setChatError(failure.message); });
        return () => request.abort();
      }, [lead?.id, lead?.chatFacts?.version, dossier?.id === lead?.id ? dossier?.version : null]);
      if (!lead) return caption('请选择客户。');
      const assignable = !readOnly && !lead.owner && role === 'manager';
      const canFollow = lead.capabilities?.edit === true;
      const events = lead.events || [];
      const followups = events.filter(event => event.type === 'follow' && !event.revokedAt);
      const recentChats = chat?.messages ?? recentChatsFor(lead);
      const portrait = chat?.id === lead.id ? chat?.portraitHistory?.[0] : null;
      const item = chat?.purchaseRating?.active;
      const advice = chat?.purchaseRating ? item?.candidate?.nextAction : portrait?.approach;
      const evidence = chat?.messages?.filter(message => portrait?.evidence?.includes(message.id)) || [];
      const fields = (dossier?.id === lead.id ? dossier.fields : chat?.id === lead.id ? chat?.dossier?.fields : null) || {};
      const value = key => {
        const field = (key === 'needs' || key === 'budget') && chat?.purchaseRating?.items.length ? item?.fields[key] : fields[key];
        return field?.state === 'cleared' ? '已人工清空' : field?.value || (field?.candidates?.length ? '待核对' : '待补充');
      };
      const customerStatus = customerState(lead);
      const note = (lead.note || '').trim();
      const showNote = note && !/^企微新增(?:测试)?客户，等待接待人记录首联。?$/.test(note);
      const setPlan = () => setEditor('suggestion');
      const openReply = generate => { setReplyGeneration(generate); setPanel('reply'); };
      const nav = [['overview', '概览'], ['chat', '聊天记录'], ['reply', '回复草稿'], ['follow', '跟进记录']];
      const setting = (label, hint, content, action, icon = '', tone = '') => h('div', { className: 'sales-setting-row', key: label },
        h('div', { className: 'sales-setting-label' }, icon && h('span', { className: 'sales-row-icon', 'data-tone': tone, 'aria-hidden': true }, glyph(icon, 13)),
          h('span', { className: 'sales-setting-copy' }, label, hint && h('small', null, hint))),
        h('div', { className: 'sales-detail-value' }, typeof content === 'string' ? quietValue(content) : content, action));
      const first = lead.firstResponse;
      const followForm = (phone = false) => assignable ? h('form', { className: 'sales-submit', onSubmit: e => onSubmit(e, 'assign') },
        h('select', { name: 'owner', 'aria-label': '跟进人', defaultValue: '', required: true },
          h('option', { value: '' }, '选择跟进人'),
          ...agents.map(agent => h('option', { key: agent.id, value: agent.id }, agent.name))),
        button('确认分派', { type: 'submit', disabled: busy, className: 'sales-button sales-primary' }))
        : canFollow ? h('form', { className: 'sales-form', onSubmit: e => onSubmit(e, phone && teamMode ? 'backfill' : 'follow'),
          key: 'follow-' + (lead.events?.[0]?.id || '') },
          h('label', null, phone ? '电话沟通记录' : '记录跟进', h('textarea', {
            name: 'note', rows: 2, required: true, maxLength: 500,
            placeholder: '电话或线下沟通的情况写在这里，企微聊天会自动记录',
          })),
          phone && teamMode && h(Fragment, null, h('input', { type: 'hidden', name: 'channel', value: '电话' }),
            h('label', null, '实际通话时间（UTC+8）', h('input', { type: 'datetime-local', name: 'occurredAt', required: true }))),
          !phone && teamMode && lead.queueStatus !== 'closed' && followDate && followDate !== (lead.nextAt || '') && !lead.nextStep &&
            h('label', null, '下一步跟进', h('input', { name: 'followNextStep', required: true, maxLength: 240 })),
          h('div', { className: 'sales-actions sales-detail-actions' },
            !phone && teamMode && h('label', null, '渠道', h('select', { name: 'channel', defaultValue: '企微' },
              ...['企微', '电话', '其他'].map(channel => h('option', { key: channel }, channel)))),
            !phone && lead.queueStatus !== 'closed' && h('label', null, '下次跟进', h('input', { name: 'nextAt', type: 'date',
              value: followDate, onChange: event => setFollowDate(event.target.value) })),
            button('保存', { type: 'submit', disabled: busy, className: 'sales-button sales-primary' }))) : null;
      const plan = dailyAgents && h('details', { className: 'sales-disclosure', ref: planEditor, open: editor ? true : undefined,
        onToggle: event => { if (!event.currentTarget.open && editor) setEditor(''); } },
        h('summary', null, canFollow ? '编辑分级和跟进计划' : '查看分级和跟进计划'),
        h(DailyCustomerActions, { lead, role, busy, onSubmit, gradingReady, timezone, canEdit: canFollow,
          suggestedStep: editor === 'suggestion' ? advice : undefined }));
      const history =           events.length ? h('ol', { className: 'sales-events' }, events.map((event, i) => {
            const backfill = event.type === 'follow' && event.recordedBy && event.id;
            const mayRevoke = dailyAgents && backfill && !event.revokedAt && canFollow && event.recordedBy === role;
            return h('li', { key: event.id || event.at + ':' + i, 'data-revoked': Boolean(event.revokedAt) },
              h('div', { className: 'sales-event-head' },
                h('div', { className: 'sales-person' },
                  h('strong', null, event.actor + ' · ' + (event.channel || eventLabel[event.type] || '更新客资') + (backfill ? ' · 补录' : '')),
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
          ...nav.map(([id, label]) => h('button', { key: id, type: 'button', 'aria-current': (panel === id || panel === 'phone' && id === 'follow') ? 'step' : undefined,
            onClick: () => id === 'reply' ? openReply(false) : setPanel(id) }, glyph(id), label,
          id === 'chat' && h('small', null, lead.chatFacts?.count ?? recentChats.length)))),
        h('div', { className: 'sales-split-main sales-detail-main' },
          h('header', { className: 'sales-customer-header' },
            h('div', { className: 'sales-customer-identity' }, avatarTile(lead.name, 'sales-customer-avatar'),
              h('div', null, h('div', { className: 'sales-customer-name' }, h('h2', null, lead.name),
              displayGrade(lead) && gradeLabel(displayGrade(lead)), pill(customerStatus.text, customerStatus.tone),
              lead.identityPending && status('待统一身份')),
            caption([lead.source, lead.enteredAt && when(lead.enteredAt) + ' 加入', lead.owner?.name ? '负责人 ' + lead.owner.name : '未分派'].filter(Boolean).join(' · ')))),
            h(CloseButton, { onClose })),
          feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error }),
          panel === 'overview' && h(Fragment, null,
            h('section', { className: 'sales-soft-card sales-ai-card', 'aria-label': 'AI 建议' },
              h('div', { className: 'sales-actions' }, pill(h(Fragment, null, glyph('sparkle', 12), 'AI 建议'), 'blue'), h('span', { className: 'sales-label' },
                [portrait?.coverage && '分析覆盖 ' + portrait.coverage.count + ' 条记录', portrait?.at && when(portrait.at)].filter(Boolean).join(' · '))),
              portrait?.stale && caption('画像待更新 · 有新资料尚未分析', { role: 'status', className: 'sales-muted sales-stale-note' }),
              h('p', { className: advice ? undefined : 'is-placeholder' }, advice || '有聊天或跟进记录后，可以生成回复草稿。'),
              ...evidence.slice(0, 2).map(message => caption('“' + message.text + '” · ' + when(message.at), { key: message.id, className: 'sales-muted sales-ai-quote' })),
              h('div', { className: 'sales-actions' },
                teamMode && button('生成回复草稿', { className: 'sales-button sales-primary', disabled: !recentChats.length && !followups.length,
                  onClick: () => openReply(true) }),
                canFollow && dailyAgents && advice && !portrait?.stale && chat?.purchaseRating?.canProactiveOutreach !== false &&
                  lead.queueStatus !== 'closed' && button('设为下一步', { onClick: setPlan }))),
            h('div', { className: 'sales-setting-list' },
              setting('首响', '加入到第一条人工回复', first?.state === 'replied' ? h(Fragment, null,
                '用时 ' + first.minutes + ' 分钟', pill('已首响', 'green')) : firstResponsePanel || '待核对', null, 'zap', 'orange'),
              setting('下一步', '到期会提醒负责人', [lead.nextStep, lead.nextAt].filter(Boolean).join(' · ') || '待安排',
                canFollow && dailyAgents && quietButton('改', { onClick: () => setEditor('plan') }), 'calendar', 'blue'),
              setting('客户等级', 'AI 初评，确认后生效', h(Fragment, null, gradeLabel(displayGrade(lead)),
                item?.name && h('small', null, item.name),
                confidenceLabel(lead.automaticGrade?.confidence) && h('small', null, 'AI ' + confidenceLabel(lead.automaticGrade.confidence))),
                canFollow && dailyAgents && quietButton('改判', { onClick: () => setEditor('plan') }), 'award', 's'),
              setting('核心需求', '从聊天里提取，可修正', value('needs'), null, 'target', 'blue'),
              setting('预算', '根据客户表达整理', value('budget'), null, 'wallet', 'orange'),
              setting('联系方式', '客户的偏好', value('contact'), null, 'message', 'green')),
            followForm(),
            teamMode && lead.owner && h('div', { className: 'sales-actions' },
              button(canFollow && !phoneUnavailable ? '导入电话录音' : '查看电话录音', { onClick: () => setPanel('phone') })),
            plan,
            teamMode && h('details', { className: 'sales-disclosure' }, h('summary', null, '完整档案与修正'),
              h(CustomerDossier, { lead, role, canEdit: canFollow, onLoaded: setDossier })),
            showNote && h('p', { className: 'sales-note' }, note),
            teamMode && canFollow && h('details', { className: 'sales-disclosure' }, h('summary', null, '调整客资状态'),
              h('form', { className: 'sales-submit', onSubmit: event => onSubmit(event, 'queue-status') },
                h('label', null, '客资状态', h('select', { name: 'queue', defaultValue: lead.queueOverride || (lead.queueStatus === 'closed' ? 'closed' : 'auto'),
                  key: lead.queueOverride || lead.queueStatus },
                  h('option', { value: 'auto' }, '按跟进记录识别'), h('option', { value: 'following' }, '跟进中'),
                  h('option', { value: 'reactivate' }, '待二次激活'), h('option', { value: 'closed' }, '已结束'))),
                button('保存状态', { type: 'submit', disabled: busy }))),
            canFollow && onMasterUpload && h('div', { className: 'sales-actions' },
              button('手动上传飞书', { disabled: busy, onClick: onMasterUpload }),
              masterReceipt?.url && h('a', { href: masterReceipt.url, target: '_blank', rel: 'noreferrer' }, '上次飞书上传记录')),
            !teamMode && lead.wecom && h('section', { className: 'sales-section' },
              caption('飞书联调表 · ' + (lead.feishuSync || '待同步')),
              canFollow && lead.feishuSync !== '已同步' && button('重试飞书同步', { disabled: busy, onClick: e => onSubmit(e, 'sync') }))),
          panel === 'chat' && h(Fragment, null,
            onOpenChat && button('打开会话工作区', { onClick: onOpenChat }),
            chatError && caption(chatError, { role: 'alert' }),
            recentChats.length ? h('ol', { className: 'sales-events' }, ...recentChats.map((item, i) =>
              h('li', { key: item.id || item.at + ':' + i }, h('div', { className: 'sales-event-head' },
                h('strong', null, item.from || (item.direction === 'outgoing' ? '销售' : '客户')),
                item.at && h('time', { dateTime: item.at, className: 'sales-muted' }, when(item.at))),
              h('p', null, item.text)))) : caption('暂无已同步聊天。')),
          panel === 'reply' && (teamMode ? h(NativeChatWorkspace, { leadId: lead.id, role, initialTab: 'reply',
            assistantOnly: true, customer: lead, generateOnOpen: replyGeneration, onEvidence: onOpenChat })
            : caption('请在团队工作台查看回复草稿。')),
          (panel === 'follow' || panel === 'phone') && h(Fragment, null,
            panel === 'phone' && teamMode && h(CustomerRecordings, { leadId: lead.id, key: lead.id }),
            followForm(panel === 'phone'),
            teamMode && panel === 'follow' && h(NativeChatWorkspace, { leadId: lead.id, role, initialTab: 'followup', assistantOnly: true, customer: lead }),
            h('details', { className: 'sales-disclosure' }, h('summary', null, '原始跟进与分级记录'), history),
            teamMode && h(CustomerDossier, { lead, role, canEdit: canFollow }))));
    }

    function NativeChatWorkspace({ leadId, role, cachedAt, initialTab, customer, onOpenDetail, onOpenPhone,
      assistantOnly, generateOnOpen, onEvidence, initialMessage, phoneUnavailable, canSyncWeCom }) {
      const mount = useRef(null);
      const workspace = useRef(null);
      const current = useRef(null);
      current.current = { customer, onOpenDetail, onOpenPhone, onEvidence };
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
            onEvidence: onEvidence ? id => current.current.onEvidence(id) : undefined,
            autoRefresh: teamMode && !assistantOnly,
            collector: canSyncWeCom ? {
              async choices(signal) { return collectorChoices((await collectorRequest(null, signal)).devices); },
              sync: syncCollectorDevice,
            } : undefined,
            chatEndpoint: teamMode ? teamApi + 'chat' : undefined });
        }).catch(() => {
          if (!disposed) setError('无法载入聊单分析，请刷新页面。');
        });
        return () => {
          disposed = true;
          workspace.current = null;
          release?.();
        };
      }, [leadId, role, initialTab, assistantOnly, generateOnOpen, initialMessage, phoneUnavailable, canSyncWeCom]);
      useEffect(() => { void workspace.current?.refresh(); }, [cachedAt]);
      return h('section', { className: 'sales-workspace-pane', 'aria-label': '聊单分析' },
        h('link', { rel: 'stylesheet', href: workspaceAssets + 'workspace.css' }),
        error ? caption(error, { role: 'alert' }) : null,
        h('div', { ref: mount }));
    }

    function useAutomaticCollection(enabled) {
      const [automatic, setAutomatic] = useState(false);
      useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        async function refresh() {
          try {
            const response = await fetch('/sales/desktop/collection-status', { signal: controller.signal });
            if (response.ok) setAutomatic((await response.json()).automatic === true);
          } catch (error) {
            if (!controller.signal.aborted) setAutomatic(false);
          }
        }
        void refresh();
        const timer = window.setInterval(refresh, 2000);
        return () => { controller.abort(); window.clearInterval(timer); };
      }, [enabled]);
      return automatic;
    }

    function DesktopWeComOnboarding({ onClose }) {
      const endpoint = '/sales/desktop/wecom-onboarding';
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [action, setAction] = useState('');
      const [accounts, setAccounts] = useState(null);
      const [accountId, setAccountId] = useState('');
      const [accountNotice, setAccountNotice] = useState('');
      const [identityForm, setIdentityForm] = useState({ name: '', company: '' });
      const [device, setDevice] = useState(null);
      const [review, setReview] = useState(false);
      const [selected, setSelected] = useState([]);
      const automatic = useAutomaticCollection(new URLSearchParams(location.search).get('desktop') === '1');
      const collectorWaiting = ['collector-running', 'collector-unknown'].includes(state?.phase);
      const busy = Boolean(action) || collectorWaiting || ['collecting', 'uploading'].includes(state?.phase);

      async function request(command, fields = {}) {
        const response = await fetch(endpoint, command ? { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ command, ...fields }) } : undefined);
        checkSession(response);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '连接暂不可用，请重试。');
        return result;
      }

      useEffect(() => {
        let active = true;
        request().then(result => { if (active) setState(result); })
          .catch(caught => { if (active) setError(caught.message); });
        return () => { active = false; };
      }, []);

      useEffect(() => {
        if (!busy) return;
        let active = true;
        const timer = window.setInterval(() => {
          request().then(result => {
            if (active) { setState(result); setError(''); }
          }).catch(caught => { if (active) setError(caught.message); });
        }, 1200);
        return () => { active = false; window.clearInterval(timer); };
      }, [busy]);

      useEffect(() => {
        if (state?.phase === 'collector-ready') void run('finish-read');
      }, [state?.phase]);

      async function run(command, fields) {
        if (command !== 'cancel') setAction(command);
        setError('');
        try {
          const result = await request(command, fields);
          setState(result);
          if (result.device) setDevice(result.device);
          if (result.clientOpened) setDevice({ installed: true, opened: true });
          if (result.availableAccounts) {
            setDevice(null);
            setAccounts(result.availableAccounts);
            setAccountId(result.availableAccounts.length === 1 && !result.availableAccounts[0].needsIdentity
              ? result.availableAccounts[0].id : '');
            setAccountNotice(result.accountNotice || '');
            const pending = result.availableAccounts.find(item => item.canName);
            setIdentityForm({ name: pending?.hasName ? pending.label : '', company: pending?.organization || '' });
          } else if (['connect', 'read-account', 'finish-read', 'sync'].includes(command) &&
            result.phase === 'awaiting-confirmation' && result.sources.length === 1) {
            const item = result.sources[0];
            setAccounts(null);
            setDevice(null);
            setIdentityForm({ name: item.hasName ? item.label : '', company: item.organization || '' });
          }
          setReview(false);
          setSelected([]);
        } catch (caught) {
          setError(caught.message);
        } finally {
          if (command !== 'cancel') setAction('');
        }
      }

      const sources = state?.sources ?? [];
      const candidate = sources.length === 1 ? sources[0] : sources.find(item => item.key === state?.selected);
      const receipt = state?.receipt;
      const unknown = candidate?.unknown ?? [];
      const sourcePending = sources.length > 0 && !receipt;
      const key = candidate?.key;
      const picking = accounts !== null;
      const listing = action === 'list-accounts';
      const identifying = action === 'identify-account' || action === 'name-account';
      const opening = action === 'open-client';
      const reading = collectorWaiting || state?.phase === 'collecting' ||
        (['connect', 'read-account', 'finish-read', 'sync'].includes(action) && state?.phase !== 'uploading');
      const step = reading || picking || listing ? 0 : busy ? 2 : sourcePending ? 1 : state?.active || receipt ? 2 : 0;
      const steps = ['读取本机企微', '确认工作账号', '同步客户和聊天'];
      const hint = (value, props = {}) => h('p', { className: 'wecom-setup__hint', ...props }, value);
      const quiet = (value, onClick) => button(value, { className: 'wecom-setup__link', onClick });
      const profileValue = (item, field) => field === 'name' && item.hasName ? item.label
        : field === 'company' && item.organization ? item.organization : identityForm[field];
      const profileComplete = item => ['name', 'company'].every(field => profileValue(item, field).trim());
      let title = '连接本机企业微信';
      let detail = '工作台会自动识别这台电脑上的企业微信账号。';
      const openPicker = () => void run('list-accounts');
      const connect = () => void run('connect');
      let primary = ['连接本机企微', connect, !state && !error];
      if (step === 1) {
        title = '确认工作账号';
        detail = candidate?.needsIdentity ? '根据电脑企微的个人资料补齐姓名和公司，再确认同步。'
          : '确认这是你的工作账号后，客户资料和单聊消息会同步到公司工作台。';
        primary = ['确认并开始同步', () => void run('confirm', { source: key, ...identityForm }),
          !key || (candidate?.needsIdentity && !profileComplete(candidate))];
      } else if (step === 2) {
        title = '企业微信已连接';
        detail = '可以同步最新聊天，或进入我的客户继续跟进。';
        primary = ['同步最新记录', () => void run('sync')];
        if (receipt && !state?.resumable) {
          title = state.imported ? '同步完成' : state.requiresReview ? '有会话待核对' : '本次未识别到可同步客户';
          detail = state.imported ? '本次同步结果如下，可到客户卡查看聊天。'
            : state.requiresReview ? '本机读取已完成。请先核对会话，确认是外部客户后再同步。' : '可以重新读取本机工作账号。';
          primary = ['进入我的客户', onClose];
        }
        if (state?.resumable) {
          title = '同步待继续';
          detail = '已同步的数据会保留，重试将继续发送未完成的内容。';
          primary = ['重试未完成部分', () => void run('resume')];
        }
        if (review) {
          title = '核对待识别会话';
          detail = '勾选你确认属于外部客户的单聊。';
          primary = ['同步已确认的客户', () => void run('recognize', { conversations: selected }), !selected.length];
        }
      }
      if (busy) {
        title = opening ? '正在打开企业微信' : identifying ? '正在处理本机账号资料' : listing ? '正在识别本机账号'
          : collectorWaiting ? '等待本机采集状态' : reading ? '正在读取本机企微' : '正在同步客户和聊天';
        detail = collectorWaiting ? '页面会继续核对本机状态。你可以先回到客户工作台。'
          : opening ? '请在电脑企业微信里登录你的工作账号。'
            : identifying ? '这一步只处理本机账号资料。' : listing ? '正在检查这台电脑上的企微账号。'
              : reading ? '历史消息较多时，本机读取会继续进行。完成后会显示账号供你核对。' : '同步进度以公司工作台的回执为准。';
      }
      const collectorEnded = !busy && state?.phase === 'collector-ended';
      if (collectorEnded) {
        title = '本机采集已结束';
        detail = state.stage;
        primary = ['重新连接本机企微', connect];
      }
      if (picking && !busy) {
        title = '选择本机企微账号';
        detail = '按姓名和公司选择工作账号。首次使用的账号可以先识别资料。';
        primary = accounts.length ? ['读取所选账号', () => void run('read-account', { accountId }), !accountId]
          : ['已登录，继续', connect];
      }
      if (device && !busy) {
        title = device.installed ? '在电脑企微登录工作账号' : '请在电脑上安装企业微信';
        detail = device.installed ? '企微登录后，回到这里继续。'
          : '安装腾讯官方的 Windows 企业微信后，打开并登录工作账号。';
        primary = device.installed && !device.opened
          ? ['打开企业微信', () => void run('open-client')] : ['已登录，继续', connect];
      }
      const metrics = receipt ? [
        ['新增客户', receipt.newCustomers], ['更新客户', receipt.updatedCustomers],
        ['待认领会话', receipt.pendingClaim || 0],
        ['新增消息', receipt.newMessages], ['已存在消息', receipt.existingMessages],
      ] : [];
      const accountDetails = item => h(Fragment, null,
        h('strong', null, item.label),
        h('small', null, [item.organization, item.linked ? '当前关联' : '', item.userNamed ? '手动补全' : '',
          '编号 ' + item.code, item.needsIdentity && item.lastAt ? '本机记录更新 ' + when(item.lastAt) : ''].filter(Boolean).join(' · ')));
      const editIdentity = (item, field, label) => h('label', null, label,
        h('input', { className: 'sales-button', value: profileValue(item, field), maxLength: 100,
          readOnly: field === 'name' ? item.hasName : Boolean(item.organization),
          onChange: event => setIdentityForm({ ...identityForm, [field]: event.target.value }) }));
      return h('section', { className: 'wecom-setup', 'aria-labelledby': 'wecom-setup-title' },
        h('div', { className: 'wecom-setup__card' },
          h('aside', { className: 'wecom-setup__rail' },
            h('div', { className: 'wecom-setup__brand' }, h('strong', null, '销售工作台'), h('span', null, '企微接入')),
            h('ol', { className: 'wecom-setup__steps', 'aria-label': '接入步骤' },
              ...steps.map((label, index) => h('li', { key: label, className: 'wecom-setup__step',
                'aria-current': step === index ? 'step' : undefined, 'data-done': index < step },
              h('span', { className: 'wecom-setup__indicator', 'aria-hidden': true }, index < step ? '✓' : index + 1),
              h('b', null, label)))),
            h('p', { className: 'wecom-setup__rail-note' }, '确认账号后才会向公司工作台同步。')),
          h('div', { className: 'wecom-setup__main' },
            h('h2', { id: 'wecom-setup-title' }, title),
            h('p', { className: 'wecom-setup__lead' }, detail),
            h('div', { className: 'wecom-setup__body' },
              error && h('p', { className: 'wecom-setup__notice', role: 'alert', 'data-error': true }, error),
              !error && !busy && !state && h('p', { className: 'wecom-setup__notice', role: 'status' }, '正在检查接入状态…'),
              busy && h('p', { className: 'wecom-setup__notice', role: 'status' },
                identifying ? '正在核对或保存本机资料…'
                  : listing ? '正在查找本机账号…' : state?.stage || (reading ? '正在读取本机记录…' : '正在准备同步…')),
              !busy && picking && !device && h(Fragment, null,
                accountNotice && h('p', { className: 'wecom-setup__notice', role: 'status' }, accountNotice),
                accounts.length ? h('div', { className: 'wecom-setup__choices', role: 'radiogroup', 'aria-label': '本机企微账号' },
                  ...accounts.map(item => item.needsIdentity
                    ? h('div', { className: 'wecom-setup__account', key: item.id },
                      accountDetails(item),
                      item.canName ? h('div', { className: 'wecom-setup__identity-form' },
                        hint('请按企微个人资料核对并补全。'),
                        editIdentity(item, 'name', '企微姓名'),
                        editIdentity(item, 'company', '公司名称'),
                        button('保存本机资料', { className: 'wecom-setup__link wecom-setup__identify',
                          disabled: !profileComplete(item),
                          onClick: () => void run('name-account', { accountId: item.id, ...identityForm }) }))
                        : h(Fragment, null,
                          hint('先在电脑企微登录这个账号，再识别姓名和公司。'),
                          button('识别账号资料', { className: 'wecom-setup__link wecom-setup__identify',
                            onClick: () => void run('identify-account', { accountId: item.id }) })))
                    : h('label', { className: 'wecom-setup__account wecom-setup__choice', key: item.id },
                    h('input', { type: 'radio', name: 'local-wecom-account', checked: accountId === item.id,
                      onChange: () => setAccountId(item.id) }),
                    h('span', null, accountDetails(item)))))
                  : h('p', { className: 'wecom-setup__notice', role: 'status' }, '暂时没有找到本机账号。请在这台电脑登录企业微信，再重新识别。')),
              !busy && !picking && !device && sourcePending && candidate && h('div', { className: 'wecom-setup__account' },
                hint('本机识别'),
                h('strong', null, candidate.label),
                (candidate.organization || candidate.code) && h('small', null,
                  [candidate.organization, candidate.code && '编号 ' + candidate.code].filter(Boolean).join(' · ')),
                candidate.lastAt && h('small', null, '最近记录 ' + when(candidate.lastAt)),
                hint('读取 ' + candidate.messages + ' 条单聊文字 · ' + candidate.customers + ' 位可识别客户' +
                  (unknown.length ? ' · ' + unknown.length + ' 段会话待核对' : '')),
                candidate.needsIdentity && h('div', { className: 'wecom-setup__identity-form' },
                  editIdentity(candidate, 'name', '企微姓名'),
                  editIdentity(candidate, 'company', '公司名称'))),
              !busy && !picking && !sourcePending && !review && state?.active && h('div', { className: 'wecom-setup__account' },
                hint('已关联的工作账号'), h('strong', null, state.active.label)),
              !busy && !picking && !collectorEnded && receipt && !review && h(Fragment, null,
                h('dl', { className: 'wecom-setup__receipt', 'aria-label': '同步结果' },
                  ...metrics.map(([label, value]) => h('div', { className: 'wecom-setup__metric', key: label },
                    h('dt', null, label), h('dd', null, value)))),
                unknown.length > 0 && h('div', { className: 'wecom-setup__notice' },
                  hint(unknown.length + ' 段会话待识别，确认是外部客户后再同步。'),
                  quiet('批量核对待识别会话', () => setReview(true))),
                receipt.pendingClaim > 0 && hint('请在客户区打开「待认领会话」核对归属。'),
                receipt.failures.length > 0 && h('div', { className: 'wecom-setup__notice', 'data-error': true },
                  h('p', null, receipt.failures.length + ' 个批次未同步成功'),
                  ...receipt.failures.slice(0, 3).map((item, index) => h('p', { key: index }, (item.customer || '该会话') + ' · ' + item.message)))),
              !busy && review && h('div', { className: 'wecom-setup__review' },
                h('div', { className: 'wecom-setup__review-list' },
                  ...unknown.map(item => h('label', { key: item.conversation },
                    h('input', { type: 'checkbox', checked: selected.includes(item.conversation),
                      onChange: event => setSelected(current => event.target.checked ? [...current, item.conversation]
                        : current.filter(id => id !== item.conversation)) }), item.name || '未命名会话'))))),
            h('div', { className: 'wecom-setup__footer' },
              h('div', { className: 'sales-actions' },
                busy ? (listing || opening ? null : collectorWaiting ? quiet('进入我的客户', onClose) : quiet('停止后续操作', () => void run('cancel')))
                  : device ? h(Fragment, null, quiet('进入我的客户', onClose),
                    device.installed && !device.opened && quiet('已登录，继续', connect))
                  : picking ? h(Fragment, null, quiet('返回', () => { setAccounts(null); setError(''); }),
                    accounts.length > 0 && quiet('重新识别', openPicker)) : review
                  ? quiet('返回同步结果', () => setReview(false))
                  : h(Fragment, null,
                    primary[0] !== '进入我的客户' && quiet('进入我的客户', onClose),
                    error && !state?.active && quiet('打开企业微信', () => void run('open-client')),
                    !state?.resumable && !collectorEnded && (state?.active || sourcePending) &&
                      quiet(state?.active ? '更换账号' : '重新选择账号', openPicker),
                    !automatic && receipt && !state.resumable && quiet('同步最新记录', () => void run('sync')))),
              !busy && button(automatic ? '自动采集中' : primary[0], {
                className: 'wecom-setup__primary', onClick: primary[1], disabled: automatic || primary[2],
              })))));
    }

    function FeishuConnectionDetails({ feishu }) {
      if (!feishu?.mode) return null;
      const detail = feishu.token;
      return h(Fragment, null,
        caption('飞书模式 · ' + (feishu.mode === 'app' ? '应用直连（app）' : '命令行（cli）')),
        feishu.mode === 'app' && caption('应用令牌 · ' + (detail ? (detail.ok ? '最近获取成功 ' : '最近获取失败 ') +
          when(detail.at) + (detail.message ? ' · ' + detail.message : '') : '尚未获取'), { role: detail?.ok === false ? 'alert' : 'status' }),
        feishu.permissionHints?.map(hint => caption(hint, { key: hint, role: 'alert' })));
    }

    function NotificationLedger({ notifications, newFriendGroup, denied = [], employees, analysisCalls, feishu, intake }) {
      return h(Fragment, null,
        h(FeishuConnectionDetails, { feishu }),
        newFriendGroup?.enabled && caption('新客群提醒已开启 · ' + (newFriendGroup.chatName || '已配置的飞书群') +
          ' · 自 ' + when(newFriendGroup.since) + ' 起已发送 ' + newFriendGroup.sent + ' 条' +
          (newFriendGroup.awaitingReceipt ? ' · 待确认 ' + newFriendGroup.awaitingReceipt + ' 条' : ''), { role: 'status' }),
        analysisCalls && caption('今日统一分析 ' + analysisCalls.calls + ' 次 · 失败 ' + analysisCalls.failures +
          ' 次 · 平均耗时 ' + analysisCalls.averageMs + ' 毫秒'),
        intake && h('details', null, h('summary', null, '进线队列 · 飞书主表 ' + intake.uploads.pending +
          ' · 企微回调 ' + intake.callbacks.pending),
          h('ul', null, ...[...intake.uploads.recent, ...intake.callbacks.recent].map((job, index) =>
            h('li', { key: job.customerId || job.type + ':' + index },
              [job.customerId || job.type, '已尝试 ' + job.attempts + ' 次', job.issue, job.next && '下次 ' + when(job.next)]
                .filter(Boolean).join(' · '))))),
        Boolean(denied.length) && h('p', null, '无客户联系权限 · ' + denied.map(row => row.memberId).join('、')),
        Array.isArray(employees) && h('details', { open: true },
          h('summary', null, '员工采集新鲜度'),
          employees.length ? h('ul', null, employees.map(row => h('li', { key: row.employeeId },
            h('strong', null, row.name), ' · ' + ({ fresh: '采集正常', waiting: '等待本时段首次成功', stale: '超过两小时未成功',
              'off-hours': '非工作时段' })[row.freshness],
            ' · 最近成功 ' + (row.lastSuccessAt ? when(row.lastSuccessAt) : '暂无'),
            row.lastReportAt && ' · 本轮上传 ' + row.uploaded + ' 条，待认领 ' + row.pendingClaim + ' 个',
            row.failureReason && ' · 最近失败 ' + when(row.lastFailureAt) + ' ' + row.failureReason)))
            : h('p', null, '暂无员工采集状态')),
        notifications && h('details', null,
          h('summary', null, '通知 · ' + (notifications.channel === 'wecom' ? '企微' : '飞书') + ' · ' +
            (notifications.enabled ? '已开启' : '演练模式')),
          notifications.recent.length ? h('ul', null, notifications.recent.map(entry =>
            h('li', { key: JSON.stringify([entry.type, entry.lead, entry.batch, entry.recipient]) },
              when(entry.updated) + ' · ' + (entry.channel === 'wecom' ? '企微' : '飞书') + ' · ' + entry.label +
              ' · ' + (entry.recipient || '无收件人') + ' · ' + ({
                pending: '待发送', sent: '已发送', failed: '失败', 'dry-run': '演练', skipped: '已跳过',
              })[entry.status] + (entry.reason ? ' · ' + entry.reason : '') +
              (entry.card_issue ? ' · 卡片更新 ' + entry.card_issue : '')))) : h('p', null, '暂无通知记录')));
    }

    function NotificationSettings({ team, initial }) {
      const [form, setForm] = useState(initial || null);
      const [groups, setGroups] = useState(null);
      const [busy, setBusy] = useState(false);
      const [note, setNote] = useState(null);
      const endpoint = team ? teamApi + 'notify-settings' : '/sales/api/config';
      async function call(path, body, signal) {
        const response = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body) } : { signal });
        checkSession(response);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '通知设置暂不可用');
        return result;
      }
      useEffect(() => {
        if (!team) return;
        const controller = new AbortController();
        void call(endpoint, null, controller.signal).then(setForm, error => {
          if (!controller.signal.aborted) setNote({ text: error.message, error: true });
        });
        return () => controller.abort();
      }, [endpoint, team]);
      async function submit(kind) {
        setBusy(true);
        setNote(null);
        try {
          if (kind === 'groups') setGroups((await call(endpoint + '?view=' + (team ? 'groups' : 'notify-groups'))).groups);
          else {
            const saved = await call(team ? endpoint : '/sales/api/lead',
              { action: 'save-notify', enabled: form.enabled, channel: form.channel, chatId: form.chatId });
            setForm(saved);
            setNote({ text: saved.enabled ? '正式发送已开启' : '演练模式已保存' });
          }
        } catch (error) {
          setNote({ text: error.message, error: true });
        } finally { setBusy(false); }
      }
      const edit = (key, value) => setForm(current => ({ ...current, [key]: value }));
      const choices = groups || [];
      return h('section', { className: 'sales-section', 'aria-label': '通知设置' },
        h('h3', null, '通知设置'),
        form && h('div', { className: 'sales-form' },
          h('label', null, '通知通道', h('select', { value: form.channel, disabled: busy,
            onChange: event => edit('channel', event.target.value) },
          h('option', { value: 'feishu' }, '飞书'), h('option', { value: 'wecom' }, '企微（可选）'))),
          form.channel === 'feishu' && h(Fragment, null,
            h('label', null, '销售首响播报群', h('select', { value: form.chatId, disabled: busy,
              onChange: event => edit('chatId', event.target.value) },
            h('option', { value: '' }, '请选择群'),
            form.chatId && !choices.some(row => row.id === form.chatId) && h('option', { value: form.chatId }, '当前配置的群'),
            ...choices.map(group => h('option', { key: group.id, value: group.id }, group.name)))),
            button('选择群', { onClick: () => void submit('groups'), disabled: busy || !form.feishuConfigured }),
            !form.feishuConfigured && caption('请配置飞书通知应用。'),
            !form.linkConfigured && caption('请配置销售工作台链接。'),
            groups?.length === 0 && caption('应用尚未加入可选群。')),
          h('label', null, h('input', { type: 'checkbox', checked: form.enabled, disabled: busy,
            onChange: event => edit('enabled', event.target.checked) }), '开启正式发送'),
          caption('工作时段 ' + form.hours + ' · 首响梯度 0 / ' + form.stages.join(' / ') + ' 分钟'),
          form.enabledAt && caption('首响统计启用时间 ' + when(form.enabledAt)),
          button('保存通知设置', { onClick: () => void submit('save'), disabled: busy })),
        note && caption(note.text, { role: note.error ? 'alert' : 'status' }));
    }

    function collectorChoices(devices, choice = '') {
      const online = devices.filter(row => !['offline', 'revoked'].includes(row.state));
      const chosen = online.find(row => row.id === choice) ||
        online.find(row => row.id === currentCollectorDevice()) || (online.length === 1 ? online[0] : null);
      return { online, chosen };
    }

    async function syncCollectorDevice(id, signal, onProgress) {
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(185000)]);
      try {
        const result = await collectorRequest({ action: 'request-sync', id }, requestSignal);
        let receipt = result.manualCollection;
        while (['queued', 'running'].includes(receipt.status)) {
          onProgress(receipt.status === 'running' ? '采集助手正在读取和同步。' : '已发出请求，等待这台电脑的采集助手。');
          await new Promise(resolve => window.setTimeout(resolve, 2000));
          requestSignal.throwIfAborted();
          const status = await collectorRequest(null, requestSignal);
          const device = status.devices.find(row => row.id === id);
          if (!device || device.state === 'revoked') throw new Error('采集设备已解除配对。');
          if (device.manualCollection?.id !== receipt.id) throw new Error('采集请求已变化，请重试。');
          receipt = device.manualCollection;
        }
        if (receipt.status !== 'done') throw new Error(receipt.message || '采集未完成，请重试。');
        return (receipt.uploaded ? '已采集并同步 ' + receipt.uploaded + ' 条新增消息。' : '采集和同步已完成，本次没有新增消息。') +
          (receipt.pendingClaim ? '有 ' + receipt.pendingClaim + ' 段会话待认领。' : '');
      } catch (error) {
        if (requestSignal.reason?.name === 'TimeoutError') throw new Error('等待采集回执超时，请稍后重试。');
        throw error;
      }
    }

    function CollectorManualSync() {
      const [devices, setDevices] = useState(null);
      const [choice, setChoice] = useState('');
      const [sending, setSending] = useState(false);
      const [message, setMessage] = useState('');
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      const running = useRef(null);
      const { online, chosen } = collectorChoices(devices || [], choice);
      useEffect(() => {
        const controller = new AbortController();
        async function refresh() {
          try {
            const result = await collectorRequest(null, controller.signal);
            if (!controller.signal.aborted) {
              setDevices(result.devices);
              setError('');
            }
          } catch (failure) {
            if (!controller.signal.aborted) setError(failure.message);
          }
        }
        void refresh();
        return () => controller.abort();
      }, [revision]);
      useEffect(() => () => running.current?.abort(), []);

      async function synchronize() {
        const controller = new AbortController();
        running.current = controller;
        setSending(true);
        setMessage('');
        setError('');
        try {
          const result = await syncCollectorDevice(chosen.id, controller.signal, setMessage);
          if (!controller.signal.aborted) setMessage(result);
        } catch (failure) {
          if (!controller.signal.aborted) setError(failure.message);
        } finally {
          if (!controller.signal.aborted) setSending(false);
          running.current = null;
        }
      }

      return h('section', { 'aria-label': '采集本机企微' },
        h('h3', null, '采集本机企微'),
        online.length > 1 ? h('label', null, '选择电脑 ',
          h('select', { value: chosen?.id || '', disabled: sending, onChange: event => setChoice(event.target.value) },
            h('option', { value: '' }, '请选择'),
            ...online.map(row => h('option', { key: row.id, value: row.id }, row.name + (row.lastReportAt ? ' · ' + when(row.lastReportAt) : '')))))
          : chosen && caption('将从「' + chosen.name + '」采集。'),
        h('div', { className: 'sales-actions' },
          button(sending ? '采集中…' : '采集本机企微', { disabled: !chosen || sending, onClick: () => void synchronize() }),
          quietButton('刷新设备状态', { disabled: sending, onClick: () => setRevision(value => value + 1) })),
        error ? caption(error, { role: 'alert' }) : caption(message || (devices && !online.length
          ? '暂无在线的采集助手。请在员工电脑打开采集助手后刷新。' : ''), { role: 'status' }));
    }

    function SalesSetupPanel({ data, busy, feedback, onRefresh, onOpenChat, onClose }) {
      const contacts = (data.leads || []).filter(item => item.wecom);
      const [connectionMessage, setConnectionMessage] = useState('');
      const [archiveMessage, setArchiveMessage] = useState('');
      const [checkingConnection, setCheckingConnection] = useState(false);
      const [selected, setSelected] = useState('');
      const [archiveStatus, setArchiveStatus] = useState('');
      const [ledger, setLedger] = useState(null);
      const [ledgerError, setLedgerError] = useState('');
      const showLedger = data.person.role === 'owner';
      async function readLedger(signal) {
        try {
          const response = await fetch(teamApi + 'notification-status', { signal });
          checkSession(response);
          const value = await response.json();
          if (!response.ok) throw new Error(value.error || '读不到通知台账');
          setLedger(value);
          setLedgerError('');
        } catch (error) {
          if (!signal?.aborted) setLedgerError(error.message);
        }
      }
      useEffect(() => {
        if (!showLedger) return;
        const controller = new AbortController();
        void readLedger(controller.signal);
        return () => controller.abort();
      }, [showLedger]);
      const leadId = contacts.some(item => item.id === selected) ? selected : contacts[0]?.id || '';
      async function readSetupStatus(path, failure) {
        const response = await fetch(teamApi + path);
        checkSession(response);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || failure);
        return result;
      }

      async function checkConnection() {
        setConnectionMessage('');
        setArchiveMessage('');
        setCheckingConnection(true);
        try {
          const [company, archive] = await Promise.allSettled([
            readSetupStatus('wecom-connection', '暂时连不上公司企微。'),
            readSetupStatus('chat?view=archive-status', '暂时读不到后端归档。'),
          ]);
          if (company.status === 'fulfilled') {
            setConnectionMessage(company.value.memberReady
              ? '公司企微已连通，可读取你名下的 ' + company.value.contactCount + ' 位客户。'
              : '公司企微已连通，当前飞书账号还没关联到有客户联系权限的企微成员。');
          } else {
            setConnectionMessage(company.reason.message);
          }
          if (archive.status === 'rejected') {
            setArchiveMessage('暂时读不到后端归档。');
          } else if (!archive.value.readable) {
            setArchiveMessage('后端还没有可读的企微归档。');
          } else {
            const { linkedCustomers, messageCount } = archive.value;
            setArchiveMessage(messageCount
              ? '已从 3083 后端读取 ' + linkedCustomers + ' 位客户的 ' + messageCount + ' 条消息。'
              : '后端归档可读，你名下还没有已关联的聊天。');
          }
        } finally { setCheckingConnection(false); }
      }
      async function checkChat() {
        setArchiveStatus('正在检查…');
        try {
          const response = await fetch(teamApi + 'chat?' + new URLSearchParams({ lead: leadId }));
          checkSession(response);
          const result = await response.json();
          if (!response.ok || result.active?.id !== leadId) throw new Error(result.error || '暂时读不到这张客户卡。');
          const { count, lastAt } = result.active;
          setArchiveStatus(count ? '已入库 ' + count + ' 条消息' +
            (lastAt ? '，最后一条 ' + new Date(lastAt).toLocaleString() : '') + '。' :
            '这张卡还没有已关联的聊天，请等待后端采集。');
        } catch (error) { setArchiveStatus(error.message); }
      }
      return h('section', { className: 'sales-daily', 'aria-label': '接入检查' },
        h('div', { className: 'sales-sync-head' }, h('h2', null, '接入检查'),
          h('div', { className: 'sales-actions' },
            button(busy ? '正在刷新…' : '刷新客户', { disabled: busy, onClick: onRefresh }),
            button('进入工作台', { className: 'sales-button sales-primary', onClick: onClose }))),
        h('div', { className: 'sales-knowledge-grid' },
          h('section', null, h('h3', null, '飞书登录'),
            caption((data.person.feishuBound ? '已绑定飞书 · ' : '已登录工作台 · ') + data.person.name)),
          h('section', null, h('h3', null, '1. 登录本机企业微信'),
            h('a', { href: 'wxwork://', className: 'sales-button' }, '打开企业微信'),
            caption('使用已绑定的工作企微账号。')),
          h('section', null, h('h3', null, '2. 检测公司连接'),
            button(checkingConnection ? '正在检测…' : '我已登录，检测连接', { disabled: checkingConnection, onClick: () => void checkConnection() }),
            connectionMessage && caption(connectionMessage, { role: 'status' })),
          h(CollectorManualSync),
          h('section', null, h('h3', null, '查看已同步聊天'),
            archiveMessage && caption(archiveMessage, { role: 'status' }),
            caption(contacts.length ? '已接入 ' + contacts.length + ' 位企微客户。请选择一位检查聊天。' : '当前账号暂无企微客户。'),
            leadId && h('label', null, '客户 ',
              h('select', { value: leadId, disabled: archiveStatus === '正在检查…', onChange: event => {
                setSelected(event.target.value);
                setArchiveStatus('');
              } }, ...contacts.map(item => h('option', { key: item.id, value: item.id }, item.name)))),
            leadId && h('div', { className: 'sales-actions' },
              button('检查已入库聊天', { onClick: () => void checkChat(), disabled: archiveStatus === '正在检查…' }),
              button('打开聊单分析', { onClick: () => onOpenChat(leadId) })),
            archiveStatus && caption(archiveStatus, { role: 'status' })),
          showLedger && h('section', null,
            h(NotificationLedger, { notifications: ledger?.notifications, newFriendGroup: ledger?.newFriendGroup, denied: ledger?.noContactPermission,
              employees: ledger?.collectionEmployees, analysisCalls: ledger?.analysisCalls, feishu: ledger?.feishu, intake: ledger?.intake }),
            ledgerError && caption(ledgerError, { role: 'alert' }),
            button('刷新通知状态', { onClick: () => void readLedger() })),
          data.peopleAdmin && h(NotificationSettings, { team: true })),
        feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status' }));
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
              : caption('正文预览暂不可读，可从目录打开飞书原文。'))));
    }

    function PeoplePanel({ leads, currentPersonId, onClose, onChanged }) {
      const [people, setPeople] = useState([]);
      const [rolesEditable, setRolesEditable] = useState(false);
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
      }
      useEffect(() => {
        request().catch(error => setMessage(error.message)).finally(() => setWorking(false));
      }, []);
      async function save(body) {
        setWorking(true);
        setMessage('');
        try {
          await request(body);
          if (body.action === 'transfer') await onChanged();
          setMessage({
            disable: '已停用。该员工的登录和采集设备权限已撤回。',
            enable: '已恢复。该员工需重新登录飞书并配对电脑。',
            transfer: '客户已转交。飞书档案权限核查结果可在客户跟进档案查看。',
            access: '角色和团队已保存。该员工需重新登录飞书并配对电脑。',
            rebind: '企微已重新绑定。该员工需重新登录飞书并配对电脑。',
            unbind: '企微已解绑，原采集设备权限已撤回。',
            'confirm-wecom': '企微已人工核验。',
          }[body.action]);
        } catch (error) {
          setMessage(error.message);
        } finally {
          setWorking(false);
        }
      }
      const option = (value, title) => h('option', { key: value, value }, title);
      const roles = { boss: '老板', platform_admin: '平台运维', hr_admin: '人事管理员',
        sales_manager: '销售主管', sales_rep: '销售', am_rep: '客户经理', production_rep: '拍剪' };
      const wecomLabels = { todo: '待绑定企业微信', verified: '企微已核验', 'pending-verify': '企微待核验', mismatch: '企微账号不一致' };
      const submit = (event, data) => {
        event.preventDefault();
        void save({ ...Object.fromEntries(new FormData(event.currentTarget)), ...data });
      };
      return h('section', { className: 'sales-daily', 'aria-busy': working },
        h('div', { className: 'sales-person' }, h('h2', null, '人员管理'), button('关闭', { onClick: onClose })),
        message && h('p', { role: 'status' }, message),
        ...people.map(person => h('article', { className: 'sales-section', key: person.id },
          h('h3', null, person.name),
          caption([person.status === 'disabled' ? '已停用' : person.status === 'pending-login' ? '未登录' :
            (wecomLabels[person.wecomBindingStatus] || wecomLabels.todo),
          Number.isInteger(person.customerCount) ? person.customerCount + ' 位客户' : null].filter(Boolean).join(' · ')),
          person.feishuBound && rolesEditable && h('details', { key: JSON.stringify([person.roles, person.teamIds]) },
            h('summary', null, '角色与团队'),
            h('form', { onSubmit: event => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              const assigned = fields.getAll('roles');
              if (!assigned.length) { setMessage('请至少选择一个角色。'); return; }
              if (window.confirm('保存后，该员工需重新登录飞书并配对电脑。')) {
                void save({ id: person.id, action: 'access', roles: assigned,
                  teamIds: fields.get('teams').split(/[,，\s]+/).filter(Boolean) });
              }
            } },
            h('fieldset', { className: 'sales-actions', disabled: working }, h('legend', null, '角色'),
              ...Object.entries(roles).map(([id, title]) => h('label', { key: id },
                h('input', { type: 'checkbox', name: 'roles', value: id, defaultChecked: (person.roles ??
                  ({ admin: ['boss', 'platform_admin'], manager: ['sales_manager'], sales: ['sales_rep'] })[person.role] ?? []).includes(id) }), title))),
            h('label', null, '团队 ID（用逗号分隔） ', h('input', { name: 'teams', defaultValue: person.teamIds?.join(', ') || '' })),
            button('保存角色与团队', { type: 'submit', disabled: working }))),
          person.status === 'active' && h('div', { className: 'sales-actions' },
            person.wecomBindingStatus === 'pending-verify' && button('人工核验企微', { disabled: working,
              onClick: () => window.confirm('已人工核对这位员工的企微账号？') && void save({ action: 'confirm-wecom', id: person.id }) }),
            person.wecomBound && button('解绑企微', { disabled: working,
              onClick: () => window.confirm('解绑将撤回原登录和设备权限，继续吗？') && void save({ action: 'unbind', id: person.id }) }),
            h('form', { className: 'sales-actions', onSubmit: event => {
              event.preventDefault();
              if (window.confirm('确认使用此成员 ID 绑定？员工需要重新登录和配对。')) submit(event, { action: 'rebind', id: person.id });
            } },
            h('label', null, '企微成员 ID ', h('input', { name: 'userId', required: true, maxLength: 128 })),
            button(person.wecomBound ? '更换绑定' : '绑定企微', { type: 'submit', disabled: working }))),
          person.id !== currentPersonId && person.status !== 'disabled' && button('办理离职', { disabled: working,
            onClick: () => window.confirm('停用「' + person.name + '」的登录和采集权限？现有客户档案将保留。') &&
              void save({ action: 'disable', id: person.id }) }),
          person.status === 'disabled' && person.feishuBound && button('恢复在职', { disabled: working,
            onClick: () => window.confirm('恢复「' + person.name + '」的登录资格？员工需重新登录飞书并配对电脑。') &&
              void save({ action: 'enable', id: person.id }) }),
          person.status === 'disabled' && person.customerCount > 0 && h('form', { className: 'sales-actions',
            onSubmit: event => submit(event, { action: 'transfer' }) },
          h('label', null, '客户 ', h('select', { required: true, name: 'customerId', defaultValue: '' },
            option('', '选择客户'), ...leads.filter(lead => lead.owner?.id === person.id).map(lead => option(lead.id, lead.name)))),
          h('label', null, '转交给 ', h('select', { required: true, name: 'id', defaultValue: '' },
            option('', '选择人员'), ...people.filter(row => row.id !== person.id && row.status === 'active' && row.wecomBound)
              .map(row => option(row.id, row.name)))),
          button('转交客户', { type: 'submit', disabled: working })))));
    }

    function SalesAccountsPanel({ onClose }) {
      const [people, setPeople] = useState(null);
      const [loginUrl, setLoginUrl] = useState('/sales/team');
      const [teamFeishuReady, setTeamFeishuReady] = useState(false);
      const [teamAppSaved, setTeamAppSaved] = useState(false);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const endpoint = '/api/sales/sales-accounts';
      async function refresh(signal) {
        const response = await fetch(endpoint, { signal });
        if (!response.ok) throw new Error('无法读取销售账号');
        const result = await response.json();
        if (signal?.aborted) return;
        setPeople(result.people);
        setLoginUrl(result.loginUrl || '/sales/team');
        setTeamFeishuReady(result.teamFeishuReady === true);
      }
      useEffect(() => {
        const controller = new AbortController();
        const update = () => refresh(controller.signal).catch(error => {
          if (!controller.signal.aborted) setError(error.message);
        });
        void update();
        const timer = setInterval(update, 5000);
        return () => { clearInterval(timer); controller.abort(); };
      }, []);
      async function configureTeamApp(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        setBusy(true);
        setError('');
        setTeamAppSaved(false);
        try {
          const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'configure-feishu-team-app',
              appId: values.get('appId'), appSecret: values.get('appSecret') }) });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error);
          form.reset();
          await refresh();
          setTeamAppSaved(true);
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      async function saveOwner(event) {
        event.preventDefault();
        const id = new FormData(event.currentTarget).get('ownerId');
        const selected = people?.find(person => person.id === id);
        if (selected && !window.confirm('指定 ' + selected.name + ' 为老板后，该飞书账号可以查看全员客户和日报。')) return;
        setBusy(true);
        setError('');
        try {
          const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'set-team-owner', id }) });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error);
          await refresh();
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      return h('section', { className: 'sales-daily', 'aria-label': '销售账号' },
        h('div', { className: 'sales-sync-head' }, h('h2', null, '销售账号'),
          onClose && button('返回工作台', { onClick: onClose, disabled: busy })),
        (loginUrl === '/sales/team' || httpsLink(loginUrl)) &&
          h('a', { href: loginUrl, target: '_blank', rel: 'noreferrer' }, '打开销售登录页'),
        error && caption(error, { role: 'alert' }),
        h('details', null, h('summary', null, teamFeishuReady ? '团队飞书扫码 · 已配置' : '团队飞书扫码 · 待配置'),
          caption('同事用公司飞书登录并完成企业微信扫码后，工作台显示名下客户。'),
          h('a', { href: 'https://open.feishu.cn/app', target: '_blank', rel: 'noreferrer' }, '打开飞书开发者后台'),
          h('form', { className: 'sales-actions', autoComplete: 'off', onSubmit: event => void configureTeamApp(event) },
            h('label', null, 'App ID ', h('input', { name: 'appId', autoComplete: 'off', maxLength: 68, required: true })),
            h('label', null, 'App Secret ', h('input', { name: 'appSecret', type: 'password', autoComplete: 'new-password', maxLength: 350, required: true })),
            button('验证并保存', { type: 'submit', disabled: busy })),
          teamAppSaved && caption('已保存团队应用，请让同事重新打开登录页扫码。', { role: 'status' })),
        people && !people.some(person => person.role === 'admin') && h('form', { className: 'sales-actions', onSubmit: event => void saveOwner(event) },
          h('label', null, '首位管理员 ', h('select', { name: 'ownerId', defaultValue: '' },
            h('option', { value: '' }, '尚未指定'),
            ...people.filter(person => person.feishuBound && person.wecomBound).map(person => h('option', { key: person.id, value: person.id }, person.name)))),
          button('保存角色', { type: 'submit', disabled: busy || !teamFeishuReady })),
        people && people.map(person => h('div', { className: 'sales-actions', key: person.id },
          h('strong', null, person.name),
          caption(person.feishuBound
            ? ({ admin: '管理员', manager: '主管', sales: '销售' })[person.role] + ' · ' + (person.wecomBound ? '企微已绑定' : '待绑定企微')
            : '等待首次公司飞书登录'))));
    }

    // ── 工作台外壳：弹窗、测试实例标识、员工引导、设置向导（接口见 r4-api-contract.md） ──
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
      return h('section', { className: 'sales-section', 'aria-label': '客户跟进档案设置' },
        status && h(Fragment, null,
          caption(status.runtime.ready ? 'Harness 整理已接入' + (status.runtime.model ? ' · ' + status.runtime.model : '') : status.runtime.reason),
          caption(!status.targetReady ? '尚未配置发布目标' : !status.writePermitted ? '当前为飞书只读验收' :
            status.transportReady ? '飞书应用已就绪' : '待配置飞书应用'),
          caption(status.original.configured ? '飞书客户主表匹配键 · ' + status.original.keyField : '现有客户主表尚未配置（可先单独写知识库）'),
          h('form', { className: 'sales-form', onSubmit: save },
            h('div', { className: 'sales-actions' },
              button('读取飞书知识库列表', { disabled: busy || !status.transportReady, onClick: () => void run({ action: 'spaces' }, false) }),
              spaceId && button('浏览知识库目录选根节点', { disabled: busy || !status.transportReady,
                onClick: () => void run({ action: 'tree', space: spaceId }, false) })),
            spaces.length > 0 && h('label', null, '选择目标知识库',
              h('select', { value: spaceId, disabled: busy, onChange: event => {
                const chosen = spaces.find(item => item.spaceId === event.target.value);
                setSpaceId(event.target.value);
                if (chosen) setSpaceName(chosen.name);
                setTree(null);
              } },
              h('option', { value: '' }, '请选择知识库'),
              ...spaces.map(item => h('option', { key: item.spaceId, value: item.spaceId }, item.name + ' (' + item.spaceId + ')')))),
            h('label', null, '目标知识库空间 ID', h('input', { name: 'space', value: spaceId, disabled: busy,
              onChange: event => setSpaceId(event.target.value), placeholder: '点上方按钮选择或直接填 Space ID' })),
            h('label', null, '知识库显示名（选填）', h('input', { name: 'spaceName', value: spaceName, disabled: busy,
              onChange: event => setSpaceName(event.target.value), placeholder: '例如：销售客户跟进知识库' })),
            h('label', null, '允许的总目录根节点（留空=整个知识库，可填节点 Token 或飞书链接）',
              h('input', { name: 'rootNode', value: rootNode, disabled: busy,
                onChange: event => setRootNode(event.target.value), placeholder: '可选，锁定在某个父目录下' })),
            tree && h('div', { className: 'sales-soft-card' },
              caption('目录浏览（点击「设为根节点」或展开下级）'),
              tree.nodes.length ? h('ul', { className: 'sales-items' }, ...tree.nodes.map(node =>
                h('li', { key: node.nodeToken, className: 'sales-actions' },
                  h('span', null, node.title),
                  button('设为根节点', { disabled: busy, onClick: () => { setRootNode(node.nodeToken); setTree(null); } }),
                  node.hasChild && quietButton('展开下级', { disabled: busy,
                    onClick: () => void run({ action: 'tree', space: spaceId, parent: node.nodeToken }, false) }))))
                : caption('当前层级暂无子节点')),
            h('label', null, '文档排版模式',
              h('select', { name: 'renderMode', defaultValue: config.renderMode || 'rich-minutes', disabled: busy },
                h('option', { value: 'rich-minutes' }, '飞书智能纪要图文版（推荐 · 1+3+2 全景卡 + 分栏流程图 + 表格 + Todo）'),
                h('option', { value: 'classic' }, '经典三区纯文本版'))),
            h('label', null, '整理模型覆盖（选填，留空使用 Harness 默认模型）',
              h('input', { name: 'model', defaultValue: config.model || '', disabled: busy, placeholder: '例如：hydrogen 或 deepseek-v4-pro' })),
            h('label', null, '主表跟进档案超链接字段名',
              h('input', { name: 'linkField', value: linkField, disabled: busy, onChange: event => setLinkField(event.target.value) })),
            status.original.configured && h('div', { className: 'sales-actions' },
              button('一键在主表末尾建「' + (linkField || '跟进纪要') + '」超链接列', {
                disabled: busy || !status.transportReady || !status.writePermitted,
                onClick: () => void run({ action: 'ensure-link-field', fieldName: linkField || '跟进纪要' }, false),
              })),
            h('label', null, '主表跟进摘要字段名（选填，留空则仅回写链接）',
              h('input', { name: 'progressField', defaultValue: config.progressField || '', disabled: busy, placeholder: '可选，如：工作台跟进摘要' })),
            ...[
              ['enabled', '启用飞书一户一档写入', config.enabled === true],
              ['allowSalesSelfSelect', '允许销售在指定知识库内自助选择自己的目录（推荐）', defaultSelf],
              ['allowSalesCreateFolder', '允许销售在允许范围内一键新建个人目录', defaultCreate],
              ['enableGraphics', '生成高清图文卡片（1+3+2 全景卡与竖向推进流程图）', defaultGraphics],
              ['bitableEnabled', '创建文档后自动将链接回写飞书客户主表', defaultBitable],
              ['allowMove', '客户转接或更换目录时允许移动原文档', config.allowMove === true],
              ['auto', '后台自动整理（建议关闭，以销售手动整理为主）', config.auto === true],
            ].map(([name, label, checked]) => h('label', { key: name }, h('input', { name, type: 'checkbox',
              defaultChecked: checked, disabled: busy }), ' ' + label)),
            h('details', null, h('summary', null, '高级：管理员手动指定销售目录 JSON（兼容旧配置）'),
              h('textarea', { name: 'parents', defaultValue: JSON.stringify(config.parents || {}, null, 2), rows: 4, disabled: busy }),
              ...status.people.map(person => caption(person.name + ' · ' + person.id, { key: person.id }))),
            h('div', { className: 'sales-actions' }, button('保存档案配置', { type: 'submit', className: 'sales-button sales-primary', disabled: busy }),
              button('核对目录和字段', { disabled: busy, onClick: () => void run({ action: 'check' }, false) }))),
          status.locations?.length > 0 && h('details', { open: true }, h('summary', null, '销售个人目录绑定总览'),
            ...status.locations.map(item => caption(
              item.name + ' · ' + (item.location
                ? (item.location.pathTitles?.join(' / ') || item.location.title) + (item.location.source === 'self' ? '（销售自选）' : '（管理员配置）')
                : '尚未选择个人目录'), { key: item.id }))),
          status.targetReady && h('details', null, h('summary', null, '手动绑定历史已有客户文档'),
            h('form', { className: 'sales-form', onSubmit: event => {
              event.preventDefault();
              if (!status.writePermitted) return;
              void run({ action: 'bind', ...Object.fromEntries(new FormData(event.currentTarget)) });
            } }, h('label', null, '确认要绑定的客户 ID', h('input', { name: 'id', required: true })),
              button('只读核对候选', { disabled: busy, onClick: event => void run({ action: 'candidates', id: event.currentTarget.form.elements.id.value }, false) }),
              ...candidates.map(item => caption(item.title + ' · ' + item.nodeToken, { key: item.nodeToken })),
              status.writePermitted && h(Fragment, null,
                h('label', null, '已经核对的原文档节点', h('input', { name: 'nodeToken', required: true })),
                button('绑定原文档', { type: 'submit', disabled: busy }))))),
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

    function SandboxBanner({ sandbox }) {
      if (!sandbox) return null;
      return h('p', { className: 'sales-banner', 'data-tone': 'orange', role: 'status' },
        h('strong', null, '测试实例'), '不会写入飞书、不会发企微和飞书消息，被拦下的操作在「设置 → 测试实例记录」里能看到。');
    }

    const onboardingLabels = {
      feishu: ['飞书登录', '确认你是公司的人'],
      wecom: ['绑定企业微信', '用自己的企微扫一下'],
      installer: ['下载并安装采集助手', '在这台电脑安装采集助手'],
      collector: ['连接电脑并验证同步', '确认本机后验证一次同步'],
      ready: ['开通完成', '完成首次同步后进入工作台'],
    };
    const collectorZipLabel = '下载 Windows 安装包（ZIP）';
    const stepDone = step => ['done', 'verified'].includes(step.status) || step.id === 'wecom' && step.status === 'pending-verify';
    const onboardingComplete = steps => Boolean(steps?.length && steps.every(stepDone));
    function actionUrl(value) {
      if (!value || typeof value !== 'string') return null;
      try { return new URL(value, window.location?.href || 'http://localhost'); } catch { return null; }
    }

    function currentCollectorDevice() {
      const device = new URLSearchParams(window.location.search).get('device');
      if (device) return device;
      try { return window.localStorage.getItem('sales.collector-device'); }
      catch { return null; }
    }

    function onboardingAction(step) {
      const fallback = step.id === 'wecom' ? { label: '去绑定', type: 'bind' } : null;
      const provided = step.action;
      if (!provided) return fallback;
      const action = typeof provided === 'string' ? { type: provided } : provided;
      const href = action.href || action.url || action.path || action.download;
      return { ...action, href, label: action.label || action.title ||
        (action.type === 'download' ? collectorZipLabel : fallback?.label || '继续') };
    }

    function collectorDownloadUrl(href) {
      const url = actionUrl(href);
      if (url?.origin !== window.location.origin || url.pathname !== teamApi + 'collector' ||
          !(url.searchParams.get('download') === '1' || /^[a-f0-9-]{36}$/.test(url.searchParams.get('installer') || ''))) return null;
      return url.pathname + url.search;
    }

    function CollectorDownloadLink({ href, label = collectorZipLabel, className = 'sales-button', disabled, onRequest }) {
      const url = collectorDownloadUrl(href);
      if (!url) return caption('安装包地址有误，请刷新开通状态。', { role: 'alert' });
      if (disabled) return button(label, { className, disabled: true });
      // The server sends an attachment only for a validated package. Let the browser
      // download it without buffering the file in the embedded workbench.
      return h('a', { className, href: url, onClick: onRequest }, label);
    }

    function OnboardingSteps({ steps: supplied, initial, name, onClose, onRetry, onConnection, onEnter, onBack, onPrepareInstall, stateError }) {
      const steps = supplied || initial;
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const complete = onboardingComplete(steps);
      if (!steps?.length || complete && !onEnter) return null;
      const current = steps.find(step => !stepDone(step));
      const remaining = steps.filter(step => !stepDone(step)).length;
      const primary = { className: 'sales-button sales-primary' };
      function renderAction(step) {
        const action = onboardingAction(step);
        if (!action) return null;
        const type = action.type || action.kind || action.id;
        const href = actionUrl(action.href);
        if (type === 'prepare-install') return button(busy ? '正在准备安装器…' : action.label, {
          ...primary, disabled: busy, onClick: async () => {
            setBusy(true);
            setError('');
            try {
              await onPrepareInstall();
              setNotice('已发起下载。在浏览器打开「安装采集助手.cmd」后，本页会自动继续。');
            } catch (failure) { setError(failure.message); }
            finally { setBusy(false); }
          },
        });
        if (type === 'download') return h(CollectorDownloadLink, { ...primary, href: action.href, label: action.label, disabled: busy, onRequest: () => {
          setError('');
          setNotice('已发起下载。请在浏览器下载列表中查看。');
        } });
        if (href && ['http:', 'https:'].includes(href.protocol) && action.method?.toUpperCase() !== 'POST') {
          return h('a', { ...primary, href: action.href }, action.label);
        }
        if (['bind', 'bind-wecom', 'wecom-bind', 'rebind'].includes(type)) return button(action.label, { ...primary,
          onClick: () => window.dispatchEvent(new Event('sales-binding-required')) });
        const endpoint = href || actionUrl(action.endpoint);
        if (action.method?.toUpperCase() === 'POST' && endpoint?.origin === window.location.origin &&
          endpoint.pathname.startsWith(teamApi)) return button(action.label, { ...primary, disabled: busy, onClick: async () => {
          setBusy(true);
          setError('');
          setNotice('');
          try {
            await salesApi(endpoint.pathname.slice(teamApi.length) + endpoint.search, action.body || {});
            await onRetry?.();
          } catch (failure) { setError(failure.message); }
          finally { setBusy(false); }
        } });
        if (['install', 'collector', 'connection'].includes(type) && onConnection) return button(action.label, { ...primary, onClick: onConnection });
        return button(action.label, { ...primary, onClick: onRetry });
      }
      const format = current?.id === 'installer' && current.action?.format;
      const file = format && current.action;
      const device = steps.find(step => step.id === 'collector')?.device;
      return h('main', { className: 'sales-onboarding', 'aria-label': '员工首次登录' },
        h('div', { className: 'sales-onboarding-inner' },
          h('header', null, h('h1', null, complete ? '开通完成' : '欢迎' + (name ? '，' + name : '')),
            caption(complete ? '这台电脑已完成首次同步。' : '还差 ' + remaining + ' 步就能开始使用。')),
          h('ol', { className: 'sales-items sales-onboarding-steps' },
            ...steps.map((step, index) => {
              const [title, description] = onboardingLabels[step.id] || [step.id, ''];
              const done = stepDone(step);
              const active = step === current;
              const message = step.message || step.description || (step.status === 'pending-verify' ? '等待核验企业微信账号'
                : step.status === 'mismatch' ? '当前企业微信账号和绑定的工作账号不同' : description);
              return h('li', { key: step.id, 'data-step-state': done ? 'done' : active ? 'current' : 'later',
                'aria-current': active ? 'step' : undefined },
                h('span', { className: 'sales-onboarding-mark', 'aria-hidden': true }, done ? '✓' : index + 1),
                h('span', { className: 'sales-item-main' }, h('strong', null, step.title || title), h('small', null, message)),
                done ? h('span', { className: 'sales-positive' }, step.status === 'pending-verify' ? '已绑定' : '已完成') : active && renderAction(step));
            })),
          file && h('section', { className: 'sales-soft-card sales-onboarding-help' },
            h('h3', null, file.filename),
            file.version && caption('版本 ' + file.version + (Number.isFinite(file.size) ? ' · ' + (file.size / 1048576).toFixed(1) + ' MB（发布包）' : '')),
            format === 'zip' ? h('ol', null, h('li', null, '解压整个 ZIP，保留 InstallData 文件夹。'),
              h('li', null, '双击解压目录内的「安装采集助手.cmd」。'),
              h('li', null, '浏览器打开后，点「确认这台电脑」。配对码在下载后 15 分钟内有效。'))
              : file.alternate ? h(Fragment, null,
                caption('打开浏览器下载的安装文件，按 Windows 提示操作。装好后回到这里确认电脑。'),
                h(CollectorDownloadLink, { href: file.alternate.url, label: '改用 ZIP 安装包' }))
                : h('ol', null, h('li', null, '打开安装说明并下载「安装销售工作台.cmd」。'),
                  h('li', null, '双击运行安装文件，按提示操作。'), h('li', null, '浏览器打开后，点「确认这台电脑」。'))),
          device && caption(device.name + (device.lastSuccessAt ? ' · 最近成功同步 ' + when(device.lastSuccessAt)
            : device.lastReportAt ? ' · 最近连接 ' + when(device.lastReportAt) : '')),
          (error || stateError) && caption(error || stateError, { role: 'alert' }),
          notice && current?.id === 'installer' && caption(notice, { role: 'status' }),
          complete ? button('进入销售工作台', { ...primary, onClick: onEnter })
            : h('div', { className: 'sales-actions' }, quietButton('刷新开通状态', { onClick: onRetry }),
              onConnection && quietButton('设备管理', { onClick: onConnection }),
              onBack && quietButton('返回工作台', { onClick: onBack }), quietButton('退出登录', { onClick: onClose }))));
    }

    function useOnboarding(enabled, personId) {
      const [state, setState] = useState({ steps: null, error: '' });
      const [revision, setRevision] = useState(0);
      const [review, setReview] = useState(false);
      const installStorageKey = 'sales.collector-install.' + (personId || '');
      const [installId, setInstallId] = useState(() => {
        try { return window.sessionStorage.getItem(installStorageKey); } catch { return null; }
      });
      const wasPending = useRef(false);
      const ready = onboardingComplete(state.steps);
      async function prepareInstall() {
        const result = await salesApi('collector', { action: 'prepare-install' });
        const url = collectorDownloadUrl(result.url);
        if (!url || !/^[a-f0-9-]{36}$/.test(result.id || '')) throw new Error('安装器地址无效，请重试。');
        try { window.sessionStorage.setItem(installStorageKey, result.id); } catch {}
        setInstallId(result.id);
        const link = document.createElement('a');
        link.href = url;
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
      useEffect(() => {
        if (!enabled || ready) return;
        const controller = new AbortController();
        const query = new URLSearchParams();
        const pairing = new URLSearchParams(window.location.search).get('collectorPair');
        const device = currentCollectorDevice();
        if (pairing) query.set('collectorPair', pairing);
        if (device) query.set('device', device);
        if (installId) query.set('install', installId);
        let reading = false;
        async function load() {
          if (reading) return;
          reading = true;
          try {
            const result = await salesApi('onboarding?' + query, null,
              AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]));
            if (!controller.signal.aborted) {
              const steps = Array.isArray(result.steps) ? result.steps : [];
              if (installId && result.installPhase === 'paired') {
                try {
                  window.localStorage.setItem('sales.collector-device', installId);
                  if (onboardingComplete(steps)) window.sessionStorage.removeItem(installStorageKey);
                } catch {}
              }
              if (!installId && onboardingComplete(steps) && wasPending.current) setReview(true);
              if (steps.length && !onboardingComplete(steps)) wasPending.current = true;
              setState({ steps, error: '', inlineComplete: result.installPhase === 'paired' && onboardingComplete(steps) });
            }
          } catch (failure) {
            if (!controller.signal.aborted) setState(current => ({ ...current,
              ...(failure.status === 404 ? { steps: [], error: '' } : { error: failure.message }) }));
          } finally { reading = false; }
        }
        void load();
        const timer = window.setInterval(load, installId ? 2500 : 15000);
        const onFocus = () => { if (!document.hidden) void load(); };
        window.addEventListener('focus', onFocus);
        return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
      }, [enabled, personId, ready, revision, installId]);
      return { ...state, complete: ready && !review, review, prepareInstall,
        dismissInlineResult: () => setState(current => ({ ...current, inlineComplete: false })),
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

    function SetupStep({ step, onStep, sandbox, onPrevious, onConnect }) {
      const [draft, setDraft] = useState(null);
      const [busy, setBusy] = useState('');
      const [note, setNote] = useState(null);
      const [groups, setGroups] = useState(null);
      const [groupId, setGroupId] = useState('');
      const fields = step.fields || [];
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
          const result = await salesApi('setup', body);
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
          ...fields.map(field => h(SetupField, { key: field.key, field, value: values[field.key], disabled: Boolean(busy),
            onChange: value => edit(field.key, value) }))),
        ...(step.copy || []).map(row => h(CopyRow, { key: row.label, label: row.label, value: row.value })),
        step.qr && h('div', { className: 'sales-setting-row' },
          h('span', null, h('span', null, '员工安装指引二维码'), h('small', null, '在办公内网打开安装指引。')),
          h('img', { alt: '员工安装指引二维码', width: 136, height: 136, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(step.qr) })),
        h('div', { className: 'sales-person', style: { paddingTop: '14px' } }, h('h3', null, '检测结果'),
          h('span', { className: 'sales-actions' },
            ...actions.filter(action => action.id !== 'list-groups').map(action => button(busy === action.label ? '处理中…' : action.label,
              { key: action.id, disabled: Boolean(busy), onClick: () => void (action.id === 'create-group'
                ? run(action.label, { action: action.id, version }, mergeGroup) : run(action.label, { action: action.id })) })),
            actions.some(action => action.id === 'list-groups') && button('选择播报群', { disabled: Boolean(busy),
              onClick: () => void run('读取群…', { action: 'list-groups' }, result => setGroups(result.groups || [])) }),
            quietButton(busy === '检测中…' ? '检测中…' : '重新检测', { disabled: Boolean(busy), onClick: () => void run('检测中…', { action: 'check', step: step.id }) }))),
        groups && (groups.length ? h('div', { className: 'sales-actions' },
          h('select', { value: groupId, onChange: event => setGroupId(event.target.value), 'aria-label': '播报群' },
            h('option', { value: '' }, '选择一个群'), ...groups.map(group => h('option', { key: group.chatId, value: group.chatId }, group.name))),
          button('使用这个群', { className: 'sales-button sales-primary', disabled: !groupId || Boolean(busy),
            onClick: () => void run('保存群…', { action: 'select-group', chatId: groupId, version }, mergeGroup) }))
          : caption('机器人还不在任何群里：先在飞书新建群「销售首响播报」，把应用机器人拉进群，再点「选择播报群」。')),
        (step.checks || []).length ? h('ul', { className: 'sales-items', style: { gap: '6px' } },
          ...step.checks.map(check => h('li', { key: check.id, style: { display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '6px 0' } },
            pill(stateText[check.status] || stateText.todo, toneOf(check.status)),
            h('span', { style: { display: 'grid', gap: '2px', minWidth: 0 } }, h('span', null, check.label),
              check.message && caption(check.message),
              check.fix && check.status !== 'ok' && caption('怎么处理：' + check.fix)))))
          : caption('还没有检测。'),
        sandbox && step.id === 'notify' && caption('当前是测试实例：开启通知后也只记录，不会真的发出。'),
        h('div', { className: 'sales-actions sales-settings-footer' },
          step.id === 'staff' && onConnect && button('连接本机企微', { onClick: onConnect }),
          onPrevious && button('上一步', { disabled: Boolean(busy), onClick: onPrevious }),
          fields.length > 0 && h('button', { type: 'submit', form: 'sales-setup-form', className: 'sales-button sales-primary',
            disabled: Boolean(busy) }, busy || '保存并检测')));
    }

    const setupLabels = { feishu: '公司飞书', wecom: '企业微信', tables: '飞书表格', notify: '提醒', model: 'AI 模型', staff: '员工开通' };

    function SetupWizard({ initial = null, admin = true, section = '', sections = [], onSelect, renderSection,
      onClose, onLogout, onSetupChanged, onConnect }) {
      const [setup, setSetup] = useState(initial);
      const [active, setActive] = useState('');
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        if (initial || !admin) return;
        const controller = new AbortController();
        salesApi('setup', null, controller.signal).then(result => {
          if (!controller.signal.aborted) { setError(''); setSetup(result); }
        }, failure => {
          if (!controller.signal.aborted) setError(failure.status === 404 ? '设置向导的服务端还没升级到这一版。' : failure.message);
        });
        return () => controller.abort();
      }, [admin, revision]);
      const steps = admin ? setup?.steps || [] : [];
      const selected = section || active;
      const other = sections.find(([id]) => id === selected);
      const current = other ? null : steps.find(step => step.id === selected) || steps.find(step => step.status !== 'ok') || steps[0];
      const done = steps.filter(step => step.status === 'ok').length;
      const select = id => { setActive(id); onSelect?.(id); };
      function replace(step, checkCompletion = true) {
        if (step?.id) setSetup(previous => ({ ...previous, steps: previous.steps.map(item => item.id === step.id ? step : item) }));
        if (checkCompletion) void onSetupChanged?.();
      }
      const previous = current && steps[steps.indexOf(current) - 1];
      const heading = current ? setupLabels[current.id] || current.title : other?.[1] || '设置向导';
      return h('div', { className: 'sales-split sales-settings-split' },
        h('nav', { className: 'sales-split-nav', 'aria-label': '销售设置' },
          h('h2', null, '销售设置'),
          admin && steps.length > 0 && h('span', { className: 'sales-label sales-settings-progress' }, '已完成 ' + done + ' / ' + steps.length + ' 步'),
          ...steps.map(step => h('button', { key: step.id, type: 'button', 'aria-current': step === current ? 'step' : undefined,
            onClick: () => select(step.id) }, h('span', { className: 'sales-dot-state', 'data-tone': toneOf(step.status) }),
          setupLabels[step.id] || step.title)),
          steps.length > 0 && sections.length > 0 && h('hr', null),
          ...sections.map(([id, label]) => h('button', { key: id, type: 'button', 'aria-current': id === other?.[0] ? 'step' : undefined,
            onClick: () => select(id) }, label)),
          onLogout && h('button', { type: 'button', className: 'sales-logout', onClick: onLogout }, '退出登录')),
        h('div', { className: 'sales-split-main sales-settings-main' },
          h('header', { className: 'sales-person' }, h('h2', null, heading), h(CloseButton, { onClose })),
          other ? renderSection?.(other[0]) : current ? h(SetupStep, { key: current.id, step: current, onStep: replace,
            sandbox: setup.sandbox, onPrevious: previous ? () => select(previous.id) : null, onConnect })
            : error ? h(Fragment, null, caption(error, { role: 'alert' }), button('重新读取设置', { onClick: () => setRevision(value => value + 1) }))
            : caption('正在读取设置…', { role: 'status' })));
    }

    function SandboxLog() {
      const [log, setLog] = useState(null);
      const [error, setError] = useState('');
      async function load(before) {
        try {
          const result = await salesApi('sandbox-log?limit=50' + (before ? '&before=' + encodeURIComponent(before) : ''));
          setLog(current => before && current ? { ...result, entries: [...current.entries, ...result.entries] } : result);
        } catch (failure) { setError(failure.message); }
      }
      useEffect(() => { void load(); }, []);
      if (error) return caption(error, { role: 'alert' });
      if (!log) return caption('正在读取…');
      if (!log.enabled) return caption('当前不是测试实例，没有拦截记录。');
      return h('div', { className: 'sales-daily' },
        caption('测试实例里被拦下的对外操作，最新的在最上面。'),
        log.entries.length ? h('ul', { className: 'sales-items' }, ...log.entries.map(entry => h('li', { key: entry.id, className: 'sales-card' },
          h('div', { className: 'sales-person' }, h('span', { className: 'sales-actions' },
            pill({ feishu: '飞书', wecom: '企微', model: 'AI' }[entry.target] || entry.target, 'blue'), h('strong', { style: { fontWeight: 500 } }, entry.action)),
            caption(when(entry.at))),
          caption(entry.summary),
          h('details', null, h('summary', { className: 'sales-muted' }, '查看内容'),
            h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: '12px', margin: '8px 0 0' } }, JSON.stringify(entry.payload, null, 2))))))
          : caption('还没有被拦截的操作。'),
        log.next && button('加载更早的记录', { onClick: () => void load(log.next) }));
    }

    function AiShadowSettings() {
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      useEffect(() => { salesApi('ai-shadow').then(setState, failure => setError(failure.message)); }, []);
      async function save(body) {
        setBusy(true);
        try { setState(await salesApi('ai-shadow', body)); } catch (failure) { setError(failure.message); } finally { setBusy(false); }
      }
      if (error) return caption(error, { role: 'alert' });
      if (!state) return caption('正在读取…');
      const labels = { communication: '有效沟通', appointment: '预约', diagnosis: '完成诊断', grade: '客户等级' };
      return h('div', { className: 'sales-daily' },
        h('div', { className: 'sales-setting-row' },
          h('span', null, h('span', null, 'AI 判定方式'), h('small', null, state.mode === 'shadow'
            ? '现在是「只建议」：日报判断由销售确认后计入。客户明确表达的资料会自动入档。'
            : '现在是「自动计入」：把握高的判断计入启用后的日报。客户资料持续整理。')),
          button(state.mode === 'shadow' ? '改为自动计入' : '改回只建议', { disabled: busy, onClick: () => {
            if (state.mode === 'shadow' && !window.confirm('开启后，AI 把握高的判断会直接计入日报（只影响今天之后），确定吗？')) return;
            void save({ action: 'set-mode', mode: state.mode === 'shadow' ? 'auto' : 'shadow' });
          } })),
        h('div', { className: 'sales-stats' }, ...Object.entries(labels).map(([key, label]) => {
          const row = state.stats?.[key] || {};
          return h('div', { key, className: 'sales-stat' }, h('span', null, label + ' · 和人一致'),
            h('strong', null, row.rate == null ? '—' : Math.round(row.rate * 100) + '%'),
            h('small', null, '人工确认 ' + (row.reviewed || 0) + ' / AI 判断 ' + (row.judged || 0)));
        })),
        state.daily && caption('今天 AI 调用 ' + state.daily.used + ' / ' + state.daily.limit + ' 次' + (state.daily.paused ? ' · 已暂停，' + when(state.daily.pausedUntil) + ' 恢复' : '')));
    }
    const automationLabels = {
      autoAdoptInternal: '内部自动采纳',
      autoPublishFeishuDossier: '飞书一户一档自动发布',
      autoUploadDaily: '日报自动上传',
      autoQualityAlert: '高危行为质检自动点名',
    };
    const riskLabels = { perfunctory_reply: '回复敷衍', over_promise: '违规承诺',
      missing_discovery: '漏问关键信息', contact_limit_breach: '违反联系限制' };
    const tableLabels = { leadsTable: '进线表', wecomTable: '企微客户表', masterTable: '客户主表', dailyTable: '日报表', focusTable: '重点客资表' };
    const boardStatus = { ok: '可用', delayed: '数据待更新', unconfigured: '待接入', forbidden: '无权限' };
    const attendanceLabels = { present: '出勤', late: '迟到', absent: '缺勤', leave: '请假', 'off-duty': '休息', unknown: '未知' };
    const boardTime = (value, timezone) => value ? new Intl.DateTimeFormat('zh-CN', {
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
            setFeedback({ text: '业务配置已保存' });
          }
        } catch (error) { setFeedback({ error: true, text: error.message }); }
        finally { setBusy(false); }
      }
      if (!draft) return caption(feedback?.text || '正在读取业务配置…', { role: feedback?.error ? 'alert' : 'status' });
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
      return h('div', { className: 'sales-daily sales-business-center', key: saved.revision },
        group('公司与统计时区',
          text('公司名称', draft.companyName, value => update('companyName', value)),
          text('部门名称', draft.departmentName, value => update('departmentName', value)),
          text('业务时区', draft.timezone, value => update('timezone', value))),
        group('产品目录与知识库',
          text('飞书 Wiki 地址', draft.knowledge.wikiUrl, value => configure('knowledge', 'wikiUrl', value)),
          number('文档缓存秒数', draft.knowledge.ttlSeconds, value => configure('knowledge', 'ttlSeconds', value), 0, 3600),
          ...draft.products.map((row, i) => h('details', { key: i, className: 'sales-config-detail' },
            h('summary', null, row.name || '新产品'),
            text('产品 ID', row.productId, value => product(i, 'productId', value)),
            text('标准名称', row.name, value => product(i, 'name', value)),
            list('别名（顿号分隔）', row.aliases, value => product(i, 'aliases', value)),
            text('产品知识库节点', row.knowledgeNode, value => product(i, 'knowledgeNode', value)),
            text('销售原则文档节点', row.principlesNode, value => product(i, 'principlesNode', value)),
            quietButton('移除此产品', { disabled: busy, onClick: () => {
              update('products', draft.products.filter((_, index) => index !== i)); setPreview(null);
            } }))),
          h('div', { className: 'sales-actions' },
            button('新增产品', { disabled: busy, onClick: () => update('products', [...draft.products,
              { productId: '', name: '', aliases: [], knowledgeNode: '', principlesNode: '' }]) }),
            button('预览历史映射', { disabled: busy, onClick: () => void submit('preview-products') })),
          preview && h('div', { role: 'status' },
            caption('已映射 ' + preview.opportunities.filter(row => row.productId).length + ' / ' + preview.opportunities.length +
              ' 项机会 · ' + preview.aliases.length + ' 个别名冲突'),
            ...preview.aliases.map(row => caption(row.alias + ' · ' + row.productIds.join(' / '), { key: row.alias })),
            h('ul', { className: 'sales-items' }, ...preview.opportunities.map(row =>
              h('li', { key: row.leadId + row.opportunityId }, row.name + ' · ' + row.opportunityId + ' → ' + (row.productId || '待映射')))))),
        group('SABC 分级口径',
          text('规则版本', draft.grading.ruleVersion, value => configure('grading', 'ruleVersion', value)),
          ...Object.entries(draft.grading.signals).map(([grade, values]) => list(grade + ' 级必需信号', values,
            value => configure('grading', 'signals', { ...draft.grading.signals, [grade]: value }))),
          caption('可用信号 fit、planAccepted、quoteAccepted、funds、decision、buy、progress、interest、budget、low')),
        group('行为质检',
          text('质检规则版本', draft.quality.ruleVersion, value => configure('quality', 'ruleVersion', value)),
          ...Object.entries(draft.quality.discovery).map(([stage, values]) => list(({ initial: '初次接触', evaluation: '需求评估', proposal: '方案报价' })[stage] + '必问清单',
            values, value => configure('quality', 'discovery', { ...draft.quality.discovery, [stage]: value }))),
          ...Object.entries(draft.quality.rules).map(([kind, rule]) => {
            const set = (key, value) => configure('quality', 'rules', { ...draft.quality.rules, [kind]: { ...rule, [key]: value } });
            return h('details', { key: kind, className: 'sales-config-detail' }, h('summary', null, riskLabels[kind]),
              h('label', { className: 'sales-set-field' }, '严重程度', h('select', { className: 'sales-set-input', disabled: busy,
                value: rule.severity, onChange: event => set('severity', event.target.value) },
              ...[['low', '低'], ['medium', '中'], ['high', '高']].map(([value, label]) => h('option', { key: value, value }, label)))),
              list('规则措辞', rule.phrases, value => set('phrases', value)),
              list('通知人员 ID', rule.notifyPeople, value => set('notifyPeople', value)),
              number('最少已复核样本', rule.minSamples, value => set('minSamples', value), 1, 10000),
              number('允许误报比例（0 至 1）', rule.maxFalsePositiveRate, value => set('maxFalsePositiveRate', value), 0, 1, 0.01),
              number('达到此误报数暂停', rule.pauseFalsePositives, value => set('pauseFalsePositives', value), 1, 10000),
              number('企微最少样本', rule.minPerSource.wecom, value => set('minPerSource', { ...rule.minPerSource, wecom: value }), 0, 10000),
              number('电话最少样本', rule.minPerSource.call, value => set('minPerSource', { ...rule.minPerSource, call: value }), 0, 10000));
          })),
        group('飞书表与字段映射',
          ...Object.entries(tableLabels).map(([key, label]) => text(label, draft.feishu.tables[key] || '',
            value => configure('feishu', 'tables', { ...draft.feishu.tables, [key]: value }))),
          h('details', { className: 'sales-config-detail' }, h('summary', null, '客户主表字段名称'),
            ...['同步键', '客户 ID', '客户称呼', '负责人', '当前进度', '最新跟进情况', '最新客户画像', '正式评级',
              '评级建议', '下一步', '计划日期', '最后同步时间', '接待员工', '首联状态', '首联时间', '下次跟进时间',
              '最近联系时间', '评级依据'].map(name => mappedField('masterFields', name))),
          h('details', { className: 'sales-config-detail' }, h('summary', null, '日报字段名称'),
            ...['同步键', '统计日期', '销售', '跟进记录', '电话客户', '成功加微', '有效沟通', '预约', '实际完成诊断',
              '新增线索', '成交', '付款', '退款', '事实版本', '统计状态', '待核及复核', '来源说明', '已首响数', '平均首响分钟',
              '首响中位分钟', '首响超时数', '首响未知数', '首响进线批次', '首响接管批次', '首响按时批次', '首响未达标批次']
              .map(name => mappedField('dailyFields', name)))),
        group('自动化',
          ...Object.entries(automationLabels).map(([key, label]) => h('label', { key, className: 'sales-actions' },
            h('input', { type: 'checkbox', checked: draft.automation[key], disabled: busy,
              onChange: event => configure('automation', key, event.target.checked) }), label)),
          caption('质检自动点名还须通过对应风险类别的样本与误报门槛。'),
          ...[['cutoff', '当日统计截点'], ['uploadAt', '次日补报时间']].map(([key, label]) =>
            field(label, { type: 'time', value: draft.daily[key], onChange: event => configure('daily', key, event.target.value) })),
          number('停机补报天数', draft.daily.catchupDays, value => configure('daily', 'catchupDays', value), 1, 31)),
        h('div', { className: 'sales-actions' },
          button(busy ? '正在处理…' : '保存业务配置', { disabled: busy, onClick: () => void submit('save') }),
          quietButton('重新读取', { disabled: busy, onClick: () => void load() })),
        feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status' }));
    }

    function QualityReviews({ initialId, onCustomer }) {
      const [state, setState] = useState(null);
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
      const rows = state?.rows.slice().sort((a, b) => Number(b.id === initialId) - Number(a.id === initialId)) || [];
      return h('section', { className: 'sales-board-card', 'aria-label': '行为质检复核' },
        h('h2', null, '行为质检复核'),
        error && caption(error, { role: 'alert' }),
        state && h('div', { className: 'sales-board-metrics' }, ...Object.entries(state.gates).map(([key, gate]) =>
          h('div', { className: 'sales-stat', key }, h('strong', null, riskLabels[key]),
            caption((gate.paused ? '已暂停' : gate.ready ? '达到灰度门槛' : '影子复核') +
              ' · ' + gate.reviewed + ' 项已复核 · 误报 ' + gate.falsePositives),
            state.canResume && gate.paused && quietButton('核验并恢复预警', { disabled: busy, onClick: () => void resume(key) })))),
        initialId && !rows.some(row => row.id === initialId) && button('核对预警证据',
          { disabled: busy, onClick: () => void review(initialId, 'evidence') }),
        state && !rows.length && caption('当前范围没有待复核记录。'),
        ...rows.map(row => h('div', { key: row.id, className: 'sales-list-line' },
          h('span', null, riskLabels[row.category] + ' · ' + row.personId + ' · ' + when(row.at)),
          h('span', { className: 'sales-actions' },
            quietButton('核对原文', { disabled: busy, onClick: () => void review(row.id, 'evidence') }),
            row.verdict && caption(row.verdict === 'confirmed' ? '确认属实' : '误报忽略')))),
        proof && h(Modal, { title: '质检证据', onClose: () => setProof(null) },
          h('div', { className: 'sales-daily' },
            proof.proof.excerpts ? h('ul', { className: 'sales-items' }, ...proof.proof.excerpts.map(row =>
              h('li', { key: row.ref }, caption(row.from + ' · ' + when(row.at) + (row.startSec == null ? '' : ' · 通话 ' + row.startSec + ' 秒')),
                h('blockquote', null, row.quote)))) :
              caption(when(proof.proof.from) + ' 至 ' + when(proof.proof.to) + ' · ' +
                ({ initial: '初次接触', evaluation: '需求评估', proposal: '方案报价' })[proof.proof.stage] +
                ' · 必问 ' + proof.proof.checklist.join('、') + ' · 待确认漏问 ' + proof.proof.missing.join('、')),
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
          row.note && caption(row.note), row.metricId.includes('first_response') && caption(row.sampleSize + ' 个首响样本'))));
      return h('div', { className: 'sales-boss-board' },
        h('header', { className: 'sales-person' }, h('h2', null, '老板看板'),
          h('div', { className: 'sales-chips', role: 'group', 'aria-label': '统计期间' },
            ...[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([value, label]) =>
              h('button', { key: value, type: 'button', className: 'sales-chip', 'aria-pressed': range === value,
                onClick: () => setRange(value) }, label)),
            quietButton('刷新', { onClick: () => setRefresh(value => value + 1) }))),
        error ? caption(error, { role: 'alert' }) : !board ? caption('正在汇总各部门数据…', { role: 'status' }) :
          caption(board.period.from + ' 至 ' + board.period.to + ' · ' + board.timezone),
        ...(board?.departments || []).map(dept => h('section', { key: dept.department,
          className: 'sales-board-card', 'data-state': dept.status },
          h('header', { className: 'sales-person' }, h('div', { className: 'sales-actions' },
            dept.department === 'sales' ? salesIcon() : peopleIcon(), h('h3', null, dept.label)),
            pill(boardStatus[dept.status], dept.status === 'ok' ? 'green' : ''),
            dept.watermark && caption('证据截至 ' + boardTime(dept.watermark, dept.timezone))),
          dept.metrics.length > 0 && renderMetrics(dept.metrics.filter(row => !row.metricId.includes('.funnel.')), '部门指标'),
          dept.department === 'sales' && dept.metrics.length > 0 && h(Fragment, null,
            h('h4', null, '六级业绩漏斗'), renderMetrics(dept.metrics.filter(row => row.metricId.includes('.funnel.')), '六级业绩漏斗'),
            dept.focus && h('details', { className: 'sales-disclosure' }, h('summary', null, 'S/A 重点客资 · ' + dept.focus.length),
              h('ul', { className: 'sales-items' }, ...dept.focus.map(row => h('li', { key: row.id, className: 'sales-list-line' },
                button(row.name, { onClick: () => onCustomer(row.id) }), pill(row.grade), caption(row.nextAt || '待安排')))))),
          dept.members.length > 0 && h('div', { className: 'sales-daily-table' },
            h('table', { 'aria-label': dept.label + '人员工作态' },
              h('thead', null, h('tr', null, ...['人员', '考勤', '设备', '最近同步', '业务活跃', '日报'].map(label => h('th', { key: label }, label)))),
              h('tbody', null, ...dept.members.map(row => h('tr', { key: row.personId },
                h('th', { scope: 'row' }, row.name), h('td', null, attendanceLabels[row.attendance]),
                h('td', null, row.deviceOnline === null ? '未知' : row.deviceOnline ? '在线' : '离线'),
                h('td', null, boardTime(row.lastSyncAt, dept.timezone)),
                h('td', null, row.businessActivity ? '跟进 ' + row.businessActivity.followed + ' · 电话 ' + row.businessActivity.phoneCalls : '—'),
                h('td', null, row.daily || '—')))))),
          dept.alerts.length > 0 && h('ul', { className: 'sales-items' }, ...dept.alerts.map((row, index) =>
            h('li', { key: row.id || row.category + row.personId + index, className: 'sales-list-line' },
              h('span', null, (dept.members.find(person => person.personId === row.personId)?.name || row.personId) + ' · ' + row.label +
                (row.count ? ' ' + row.count + ' 次' : '')),
              row.category === 'quality' && quietButton('复核', { onClick: () => { setShowQuality(true); onQuality?.(row.id); } })))))),
        showQuality && h(QualityReviews, { initialId: qualityId, onCustomer }));
    }

    async function collectorRequest(body, signal) {
      const response = await fetch(teamApi + 'collector', body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
      } : { signal });
      checkSession(response);
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) throw new Error(result?.error || '暂时无法读取采集助手回执，请刷新重试。');
      return result;
    }

    function CollectorPanel({ onClose }) {
      const [devices, setDevices] = useState([]);
      const [installation, setInstallation] = useState(null);
      const [busy, setBusy] = useState(false);
      const [issue, setIssue] = useState('');
      const [notice, setNotice] = useState('');
      const [selected, setSelected] = useState('');
      const current = currentCollectorDevice();
      async function run(body) {
        setBusy(true);
        setIssue('');
        setNotice('');
        try {
          const result = await collectorRequest(body);
          setDevices(result.devices);
          setInstallation(result.installation);
          setSelected('');
          if (body?.action === 'revoke') setNotice('已解除配对。这台电脑停止同步。');
        } catch (error) { setIssue(error.message); }
        finally { setBusy(false); }
      }
      useEffect(() => { void run(); }, []);
      const ordered = [...devices].sort((a, b) => Number(a.state === 'revoked') - Number(b.state === 'revoked') ||
        Number(b.id === current) - Number(a.id === current) || (b.lastReportAt ?? b.pairedAt) - (a.lastReportAt ?? a.pairedAt));
      return h('section', { className: 'sales-daily', 'aria-label': '设备管理' },
        h('div', { className: 'sales-actions' },
          installation?.state === 'ready' && h(CollectorDownloadLink, { href: installation.url, label: installation.label,
            disabled: busy, onRequest: () => { setIssue(''); setNotice('已发起下载。请在浏览器下载列表中查看。'); } }),
          button('刷新状态', { disabled: busy, onClick: () => void run() }),
          button('返回客户', { onClick: onClose })),
        installation && caption(installation.message || '下载后解压整个 ZIP，双击「安装采集助手.cmd」，在浏览器确认这台电脑。配对码 15 分钟内有效。'),
        issue && caption(issue, { role: 'alert' }),
        notice && caption(notice, { role: 'status' }),
        h('h2', null, '已配对电脑'),
        !devices.length && !busy && caption('暂时没有已配对电脑。'),
        ...ordered.map(device => h('article', { key: device.id, className: 'sales-claim' },
          h('div', { className: 'sales-actions' }, h('strong', null, device.name),
            pill(device.state === 'revoked' ? '已解除配对' : device.status, device.color === 'yellow' ? 'orange' : device.color),
            device.id === current && device.state !== 'revoked' && pill('当前浏览器已确认')),
          caption(device.guide),
          caption('配对于 ' + when(device.pairedAt) + (device.lastReportAt ? ' · 最近连接 ' + when(device.lastReportAt) : '')),
          caption(device.lastCompletedAt ? '最近成功同步 ' + when(device.lastCompletedAt) +
            (Number.isSafeInteger(device.lastUploaded) ? ' · 新增 ' + device.lastUploaded + ' 条消息' : '') : '尚未有成功同步记录'),
          device.accountConfirmation && h('div', { className: 'sales-actions' },
            caption(device.accountConfirmation.name + ' · ' + device.accountConfirmation.organization),
            button('确认我的企微账号', { disabled: busy, onClick: () => void run({
              action: 'confirm-account', id: device.id, challenge: device.accountConfirmation.challenge,
            }) })),
          device.state !== 'revoked' && (selected === device.id
            ? h('div', { className: 'sales-actions' }, caption('确认后这台电脑会停止上传。'),
              button('确认解除配对', { disabled: busy, onClick: () => void run({ action: 'revoke', id: device.id }) }),
              button('取消', { onClick: () => setSelected('') }))
            : h('div', { className: 'sales-actions' },
              button('解除配对', { disabled: busy, onClick: () => setSelected(device.id) }))))));
    }

    function CustomerClaims({ leads, manager, target, onChanged, inline = false }) {
      const [rows, setRows] = useState([]);
      const [coverage, setCoverage] = useState([]);
      const [selected, setSelected] = useState(new Set());
      const [loaded, setLoaded] = useState(false);
      const [busy, setBusy] = useState('');
      const [feedback, setFeedback] = useState(null);
      const [editing, setEditing] = useState(null);
      const [selecting, setSelecting] = useState(false);
      async function request(body) {
        const response = await fetch(teamApi + 'customer-claims', body ? {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        } : {});
        checkSession(response);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '暂时无法读取待认领会话。');
        return result;
      }
      async function refresh() {
        try {
          const result = await request();
          setRows(result.claims);
          setCoverage(result.coverage || []);
          setSelected(current => new Set([...current].filter(id => result.claims.some(row => row.id === id))));
          setLoaded(true);
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        }
      }
      async function resolve(row, action, fields = {}) {
        setBusy(row.id);
        setFeedback(null);
        try {
          const result = await request({ id: row.id, action, ...fields });
          await refresh();
          setEditing(null);
          setFeedback({ text: action === 'ignore' ? '已忽略此会话。' : '已认领，客户档案将自动更新。' });
          await onChanged(result.customerId);
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        } finally { setBusy(''); }
      }
      const mostLikely = rows.flatMap(row => {
        const proposal = row.suggestions?.[0];
        return proposal && leads.some(lead => lead.id === proposal.leadId && lead.owner?.id === row.ownerId)
          ? [{ id: row.id, customerId: proposal.leadId }] : [];
      });
      async function bulkAttach(selections) {
        if (!selections.length) return;
        setBusy('bulk');
        setFeedback(null);
        try {
          const { attached } = await request({ action: 'attach-bulk', selections });
          setSelected(new Set());
          await refresh();
          await onChanged();
          setFeedback({ text: '已并入 ' + attached + ' 条会话。' });
        } catch (error) { setFeedback({ text: error.message, error: true }); }
        finally { setBusy(''); }
      }
      useEffect(() => { if (target || inline) void refresh(); }, [target?.id, inline]);
      const coverageCount = key => coverage.reduce((sum, row) => sum + (row[key] ?? 0), 0);
      const canBulk = manager && mostLikely.length > 0;
      return h(inline ? 'section' : 'details', inline ? { className: 'sales-claims', 'aria-label': '待认领会话' }
        : { className: 'sales-claims', open: target ? true : undefined, onToggle: event => {
          if (event.currentTarget.open) void refresh();
        } },
        inline ? h('div', { className: 'sales-banner' },
          coverage.length > 0 && h('span', null, '本机会话 ', h('strong', null, coverageCount('total'))),
          coverage.length > 0 && h('span', null, '已自动对上 ', h('strong', { className: 'sales-positive' }, coverageCount('bound'))),
          h('span', null, '等你确认 ', h('strong', { className: 'sales-warning' }, loaded ? rows.length : '…')),
          h('span', { style: { marginLeft: 'auto' } }, '靠添加时间、首条问候、备注名和手机号自动匹配，对上一次就永久记住'))
          : h('summary', null, '待认领会话' + (loaded ? ' · ' + rows.length : '')),
        feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status' }),
        canBulk && button('全部按推荐并入（' + mostLikely.length + '）', {
          className: 'sales-button sales-primary' + (inline ? ' sales-page-action' : ''),
          disabled: Boolean(busy),
          onClick: () => { if (window.confirm('确认按推荐并入 ' + mostLikely.length + ' 条会话？')) void bulkAttach(mostLikely); } }),
        h('details', { className: 'sales-claims' },
          h('summary', null, '匹配与批量操作'),
          h('div', { className: 'sales-actions' },
            quietButton('刷新待认领', { disabled: Boolean(busy), onClick: () => void refresh() }),
            canBulk && quietButton(selecting ? '收起逐项选择' : '逐项选择', { onClick: () => setSelecting(value => !value) }),
            canBulk && quietButton('全选最可能候选', { disabled: Boolean(busy),
              onClick: () => { setSelecting(true); setSelected(new Set(mostLikely.map(row => row.id))); } }),
            canBulk && quietButton('并入所选会话（' + selected.size + '）', { disabled: Boolean(busy) || !selected.size,
              onClick: () => void bulkAttach(mostLikely.filter(row => selected.has(row.id))) })),
          manager && coverage.length > 0 && h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '匹配覆盖率' },
            h('thead', null, h('tr', null, ...['人员', '会话总数', '已绑定', '待认领', '无候选'].map(label => h('th', { key: label, scope: 'col' }, label)))),
            h('tbody', null, ...coverage.map(row => h('tr', { key: row.ownerId },
              ...[row.name, row.total, row.bound, row.suggested, row.none].map((value, i) => h('td', { key: i }, value)))))))),
        !feedback && !rows.length && caption(loaded ? '暂无待认领会话。' : '正在读取…'),
        ...rows.map(row => {
          const editingAction = editing?.id === row.id && editing.action;
          const eligible = leads.filter(lead => manager || lead.owner?.id === row.ownerId);
          const choose = action => () => setEditing({ id: row.id, action });
          const suggested = target?.firstResponse?.claimIds?.includes(row.id) && target.owner?.id === row.ownerId;
          const candidates = (row.suggestions || []).filter(proposal => eligible.some(lead => lead.id === proposal.leadId));
          return h('article', { key: row.id, className: 'sales-claim' },
            h('div', { className: 'sales-person' },
              h('div', null, h('strong', null, '本机会话「' + row.name + '」'),
                caption([row.ownerName, row.source, row.lastAt && '最近 ' + when(row.lastAt), row.messageCount + ' 条消息'].filter(Boolean).join(' · '))),
              quietButton('不是客户，忽略', { onClick: choose('ignore'), disabled: Boolean(busy) })),
            canBulk && selecting && mostLikely.some(item => item.id === row.id) && h('label', null, h('input', { type: 'checkbox',
              checked: selected.has(row.id), disabled: Boolean(busy), onChange: event => {
                const checked = event.currentTarget.checked;
                setSelected(current => { const next = new Set(current); if (checked) next.add(row.id); else next.delete(row.id); return next; });
              } }), '选中最可能候选'),
            suggested && h('div', { className: 'sales-actions' }, caption('核对会话后并入 ' + target.name),
              button('确认是这位客户', { onClick: () => void resolve(row, 'attach', { customerId: target.id }),
                disabled: Boolean(busy) })),
            ...candidates.flatMap((suggestion, index) => {
              const lead = eligible.find(item => item.id === suggestion.leadId);
              return lead ? [h('div', { key: lead.id, className: 'sales-claim-candidate', 'data-recommended': index === 0 },
                h('div', null, h('strong', null, lead.name, index === 0 && pill('推荐', 'blue')),
                  caption((suggestion.reasons || []).join(' · '))),
                button('并入这位', { onClick: () => void resolve(row, 'attach', { customerId: lead.id }),
                  className: 'sales-button sales-small-button' + (index === 0 ? ' sales-primary' : ''),
                  disabled: Boolean(busy), 'aria-label': '并入这位：' + lead.name }))] : [];
            }),
            !candidates.length && h('div', { className: 'sales-claim-candidate' },
              h('div', null, h('strong', null, '新建为客户'), caption('找不到对应的企微客户时使用')),
              quietButton('新建为客户', { onClick: choose('create'), disabled: Boolean(busy) })),
            h('details', { className: 'sales-claim-more' }, h('summary', null, '更多认领方式'),
              h('div', { className: 'sales-actions' },
                quietButton('并入客户', { onClick: choose('attach'), disabled: Boolean(busy) }),
                candidates.length > 0 && quietButton('新建为客户', { onClick: choose('create'), disabled: Boolean(busy) }))),
            editingAction && h('form', { className: 'sales-form', onSubmit: event => {
              event.preventDefault();
              void resolve(row, editingAction, Object.fromEntries(new FormData(event.currentTarget)));
            } },
              editingAction === 'attach' && h('label', null, '选择目标客户',
                h('select', { name: 'customerId', required: true, defaultValue: eligible.some(lead => lead.id === row.suggestions?.[0]?.leadId) ? row.suggestions[0].leadId : '' },
                  h('option', { value: '', disabled: true }, '选择客户'),
                  ...eligible.map(lead => h('option', { key: lead.id, value: lead.id },
                    [lead.name, lead.owner?.name].filter(Boolean).join(' · '))))),
              editingAction === 'attach' && manager && caption('跨负责人并入会记录操作人与原负责人。'),
              editingAction === 'create' && h('label', null, '为什么需要建立独立客户',
                h('textarea', { name: 'reason', required: true, maxLength: 500, rows: 2 })),
              editingAction === 'ignore' && caption('忽略后，此会话将从待认领列表移除。'),
              h('div', { className: 'sales-actions' },
                h('button', { type: 'submit', className: 'sales-button', disabled: Boolean(busy) ||
                  (editingAction === 'attach' && !eligible.length) }, busy ? '处理中…' : '确认'),
                button('取消', { onClick: () => setEditing(null), disabled: Boolean(busy) }))));
        }));
    }

    const timestamp = value => typeof value === 'number' ? value : Date.parse(value);
    const minutesSince = value => Number.isFinite(timestamp(value)) ? Math.max(0, Math.round((Date.now() - timestamp(value)) / 60000)) : null;
    const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const dateKey = at => Number.isFinite(timestamp(at)) ? new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(timestamp(at))) : '';

    // 客户在列表 / 会话列表里显示的状态：首响优先，其次到期，最后是跟进阶段
    function customerState(item) {
      const response = item.firstResponse;
      if (response?.state === 'waiting') {
        const minutes = response.elapsedWorkingMinutes ?? minutesSince(response.enteredAt || item.enteredAt);
        const unit = response.elapsedWorkingMinutes == null ? ' 分钟' : ' 工作分钟';
        return { text: minutes == null ? '待首响' : '待首响 ' + minutes + unit, tone: 'orange', hot: true };
      }
      if (response?.state === 'unknown' && response.reason === 'possible-reply') return { text: '可能已回复', tone: 'blue', hot: true };
      const due = typeof item.nextAt === 'string' ? item.nextAt.slice(0, 10) : '';
      if (due && item.queueStatus !== 'closed') {
        const today = todayKey();
        if (due < today) return { text: '已逾期', tone: 'red' };
        if (due === today) return { text: '今天到期', tone: 'red' };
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

    function CustomerRow({ item, manager, onOpen }) {
      const state = customerState(item);
      const grade = displayGrade(item);
      const purchase = item.purchaseRating?.active;
      return h('li', null, h('button', { type: 'button', className: 'sales-item', 'data-hot': state.hot || undefined, onClick: () => onOpen(item.id) },
        avatarTile(item.name),
        h('span', { className: 'sales-item-main' },
          h('span', { className: 'sales-item-title' }, h('span', null, item.name), grade && gradeLabel(grade)),
          h('span', { className: 'sales-item-desc' }, [purchase?.name, purchase?.review && '评级待复核',
            item.purchaseRating?.canProactiveOutreach === false && '主动跟进受限', customerDescription(item, manager)].filter(Boolean).join(' · '))),
        h('span', { className: 'sales-item-side' },
          h('span', { className: 'sales-pill', 'data-tone': state.tone }, state.text),
          item.nextAt && h('span', null, '下次 ' + item.nextAt.slice(5, 10).replace('-', '/')))));
    }

    function CollectionPill({ revision }) {
      const [device, setDevice] = useState(null);
      useEffect(() => {
        let active = true;
        collectorRequest().then(({ devices }) => {
          if (active) setDevice([...devices].filter(item => item.state !== 'revoked')
            .sort((a, b) => (timestamp(b.lastSuccessAt) || 0) - (timestamp(a.lastSuccessAt) || 0))[0] || false);
        }, () => { if (active) setDevice(null); });
        return () => { active = false; };
      }, [revision]);
      if (device === null) return null;
      const elapsed = minutesSince(device?.lastSuccessAt);
      const healthy = elapsed !== null && (device.state === 'ok' || device.status === '正常');
      return pill(h(Fragment, null, h('span', { className: 'sales-dot-state', 'data-tone': healthy ? 'green' : 'orange' }),
        (device ? '采集' + device.status : '采集未安装') + (elapsed === null ? '' : ' · ' + elapsed + ' 分钟前')), '',
      { className: 'sales-pill sales-collection-pill' });
    }

    function SalesPanel({ view, navigate, initialData, onLogout }) {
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
      const settingsSections = [
        (data?.peopleAdmin ?? admin) && ['people', data?.settingsAdmin === undefined ? '人员离职' : '人员管理'],
        companySetup && ['followup', '客户跟进档案'],
        salesAccess && teamMode && ['my-followup-location', '我的飞书目录'],
        companySetup && ['business', '业务配置中心'],
        salesAccess && (companySetup || !admin && data?.salesAccountsReady) && ['knowledge', '飞书知识库'],
        companySetup && ['ai', 'AI 判定'],
        companySetup && ['sandbox', '测试实例记录'],
        salesAccess && ['collector', '设备管理'],
        salesAccess && ['connection', initialData?.desktopOnboarding ? '同步企微' : '接入检查'],
        !admin && data?.salesAccountsReady && ['accounts', '销售账号'],
      ].filter(Boolean);
      const initialTab = () => {
        if (boardAccess && (qualityId || !salesAccess || window.location.hash === '#sales-boss-board')) return ['boss', ''];
        if (qualityId && data?.qualityReview) return ['settings', 'quality'];
        if (!salesAccess) return ['settings', ''];
        if (link.get('collector') === '1') return ['settings', 'collector'];
        if (admin && link.get('connect') === '1') return ['onboarding', ''];
        if (companySetup && link.get('setup') === '1') return ['settings', ''];
        if (initialData?.openConnectionGuide || (!initialData?.desktopOnboarding && link.get('setup') === '1')) return ['settings', 'connection'];
        if (window.location.hash === '#sales-feishu-master') return [manager ? 'team' : 'daily', 'master'];
        if (window.location.hash === '#sales-daily') return [manager ? 'team' : 'daily', ''];
        if (link.get('firstResponse')) return ['customers', ''];
        return ['customers', ''];
      };
      const [[tab, subView], setRoute] = useState(initialTab);
      const [settingsSection, setSettingsSection] = useState(() => initialTab()[0] === 'settings' ? initialTab()[1] : '');
      const [settingsReturn, setSettingsReturn] = useState(['customers', '']);
      const [setupError, setSetupError] = useState('');
      const showSelfOnboarding = teamMode && admin && tab === 'onboarding';
      const onboarding = useOnboarding(salesAccess && teamMode && Boolean(data?.person) && !temporarySalesView &&
        (!manager || showSelfOnboarding), data?.person?.id);
      const [openId, setOpenId] = useState(linkedId && initialData?.chatWorkspaceReady ? linkedId : '');
      const [detailId, setDetailId] = useState(linkedId && !initialData?.chatWorkspaceReady ? linkedId : '');
      const [detailPanel, setDetailPanel] = useState('overview');
      const [focusedMessage, setFocusedMessage] = useState('');
      const [search, setSearch] = useState('');
      const [queueFilter, setQueueFilter] = useState(() => {
        const linked = initialData?.leads?.find(item => item.id === linkedId);
        return linked && !inCurrentQueue(linked) ? linked.queueStatus : 'current';
      });
      const [matching, setMatching] = useState(link.get('firstResponse') === 'match' ? linkedId : '');
      const [confirming, setConfirming] = useState(link.get('firstResponse') === 'confirm' ? linkedId : '');
      const [busy, setBusy] = useState(false);
      const [feedback, setFeedback] = useState(null);
      const [masterReceipts, setMasterReceipts] = useState({});
      const go = (next, sub = '') => {
        setRoute([next, sub]);
        setOpenId('');
        setFeedback(null);
        const hash = next === 'boss' ? '#sales-boss-board' : next === 'daily' || next === 'team' ?
          (sub === 'master' ? '#sales-feishu-master' : '#sales-daily') : '#sales-mine';
        if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
      };
      const showSettings = section => {
        if (tab !== 'settings') setSettingsReturn([tab, subView]);
        setSettingsSection(section || '');
        go('settings');
      };
      function exitSelfOnboarding() {
        const target = new URL(window.location.href);
        target.searchParams.delete('connect');
        window.history.replaceState(null, '', target.pathname + target.search + target.hash);
        go('customers');
      }
      useEffect(() => {
        const onHash = () => {
          if (window.location.hash === '#sales-feishu-master') setRoute([manager ? 'team' : 'daily', 'master']);
          else if (window.location.hash === '#sales-daily') setRoute([manager ? 'team' : 'daily', '']);
        };
        window.addEventListener('hashchange', onHash);
        return () => window.removeEventListener('hashchange', onHash);
      }, [manager]);

      const leads = (data?.leads || []).filter(item => item.id !== 'DEMO-001' && !item.feishuPilot);
      const agents = data?.agents || [];
      const visible = leads.filter(item => manager || item.owner?.id === role);
      const queueCounts = { current: 0, response: 0, first: 0, following: 0, reactivate: 0, closed: 0 };
      for (const item of visible) {
        if (Object.hasOwn(queueCounts, item.queueStatus) && item.queueStatus !== 'current') queueCounts[item.queueStatus]++;
        if (inCurrentQueue(item)) queueCounts.current++;
        if (pendingResponse(item)) queueCounts.response++;
      }
      const filtered = visible.filter(item => queueFilter === 'current' ? inCurrentQueue(item)
        : queueFilter === 'response' ? pendingResponse(item) : item.queueStatus === queueFilter);
      const query = search.trim().toLocaleLowerCase();
      const matchesQuery = item => [item.name, item.owner?.name, item.source, item.note, item.contact, item.phone]
        .some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(query));
      const displayed = query ? filtered.filter(matchesQuery) : filtered;
      const waiting = visible.filter(pendingResponse);
      const lead = leads.find(item => item.id === (detailId || openId));
      const conversation = leads.find(item => item.id === openId);

      async function refresh() { setData(await getLead()); }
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
      useEffect(() => {
        if (!onboarding.complete) return;
        refresh().catch(error => setFeedback({ text: error.message, error: true }));
      }, [onboarding.complete]);

      useEffect(() => {
        if (!onboarding.inlineComplete) return;
        if (showSelfOnboarding) exitSelfOnboarding();
        setFeedback({ text: '已完成这台电脑的首次同步。', error: false });
        onboarding.dismissInlineResult();
      }, [onboarding.inlineComplete, showSelfOnboarding]);

      async function confirmReply(customerId, conversationId) {
        setBusy(true);
        setFeedback(null);
        try {
          const response = await fetch(teamApi + 'first-response', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ customerId, conversationId }) });
          checkSession(response);
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '首响确认未保存');
          setConfirming('');
          setMatching('');
          await refresh();
          setFeedback({ text: '已记录首响。' });
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        } finally { setBusy(false); }
      }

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
          setFeedback({ text: action === 'sync' ? '飞书联调表 · ' + result.lead.feishuSync : '跟进已保存。' });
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
      function matchResponse(item) {
        setMatching(item.id);
        if (item.firstResponse?.legacyIds?.length && !item.firstResponse?.claimIds?.length) {
          setDetailPanel('overview');
          setDetailId(item.id);
        } else {
          setDetailId('');
          go('claims');
        }
      }

      const masterCustomers = data?.customerMaster ? leads : data?.masterCustomers;
      const masterConfigured = data?.customerMaster?.configured ?? Boolean(data?.masterCustomers);
      const canViewDaily = manager || data?.dailyAgents?.some(person => person.id === role);
      const claimsCount = data?.pendingClaims ?? null;
      const tabs = [
        salesAccess && ['customers', '客户'],
        salesAccess && ['first', '首响', waiting.length || ''],
        salesAccess && ['daily', '日报'],
        salesAccess && ['claims', '待认领', claimsCount || ''],
        salesAccess && manager && ['team', '团队'],
        boardAccess && ['boss', '老板看板'],
        ['settings', '设置'],
      ].filter(Boolean);

      const closeDetail = () => { setDetailId(''); setFeedback(null); };
      const detailModal = lead && detailId && h(Modal, { title: '客户详情', onClose: closeDetail },
        h(CustomerDetail, { key: lead.id, lead, agents, role, busy, onSubmit: submit,
          onClose: closeDetail, initialPanel: detailPanel, feedback, phoneUnavailable: data?.transcriptionAvailable === false,
          onOpenChat: data?.chatWorkspaceReady ? message => { closeDetail(); openCustomer(lead.id, typeof message === 'string' ? message : ''); } : null,
          onRevokeBackfill: eventId => void commit('revoke-backfill', { eventId }),
          dailyAgents: teamMode ? data.dailyAgents : null, readOnly: manager && lead.capabilities?.edit !== true,
          gradingReady: data?.gradeSuggestionReady,
          timezone: data?.businessTimezone,
          onMasterUpload: teamMode && (!manager || lead.capabilities?.edit === true) ? () => void commit('master-upload') : null,
          masterReceipt: masterReceipts[lead.id] || null,
          firstResponsePanel: lead.firstResponse && h(FirstResponsePanel, { response: lead.firstResponse, busy,
            owner: teamMode && lead.owner?.id === data.person.id, confirming: confirming === lead.id, matching: matching === lead.id,
            candidates: visible.filter(item => lead.firstResponse.legacyIds?.includes(item.id)),
            onAsk: () => setConfirming(lead.id), onConfirm: () => void confirmReply(lead.id),
            onMatch: teamMode ? () => matchResponse(lead) : null,
            onConfirmMatch: conversationId => void confirmReply(lead.id, conversationId) }) }));

      const onboardingPending = salesAccess && !manager && teamMode && !temporarySalesView && !onboarding.complete && onboarding.steps?.length !== 0;
      const closeSettings = () => {
        if (!salesAccess) {
          setSettingsSection('');
          if (boardAccess) go('boss');
          return;
        }
        if (onboardingPending) go('customers');
        else go(...settingsReturn);
      };
      if (tab === 'settings') {
        const renderSection = section => {
          const back = () => setSettingsSection(admin ? '' : 'collector');
          return section === 'connection' ? (initialData?.desktopOnboarding
            ? h(DesktopWeComOnboarding, { onClose: async () => { await chatSync(); go('customers'); } })
            : h(SalesSetupPanel, { data: companySetup ? data : { ...data, peopleAdmin: false }, busy, feedback, onRefresh: () => void chatSync(),
              onOpenChat: id => { go('customers'); openCustomer(id); }, onClose: () => go('customers') }))
            : section === 'people' ? h(PeoplePanel, { leads, currentPersonId: data?.person?.id, onChanged: chatSync, onClose: back })
            : section === 'followup' ? h(FollowupSettings)
            : section === 'my-followup-location' ? h(MyFollowupLocation, { personName: data?.person?.name })
            : section === 'business' ? h(BusinessProfileSettings)
            : section === 'quality' ? h(QualityReviews, { initialId: qualityId })
            : section === 'accounts' ? h(SalesAccountsPanel, { onClose: back })
            : section === 'knowledge' ? h(SalesKnowledgePanel, { onClose: back })
            : section === 'ai' ? h(AiShadowSettings)
            : section === 'sandbox' ? h(SandboxLog)
            : h(CollectorPanel, { onClose: closeSettings });
        };
        const sections = onboardingPending ? settingsSections.filter(([id]) => ['collector', 'connection'].includes(id)) :
          data?.qualityReview ? [...settingsSections, ['quality', '行为质检复核']] : settingsSections;
        const section = settingsSection || (!companySetup ? sections[0]?.[0] : '');
        return h('div', { className: 'sales-native' }, h('style', null, styles),
          h(Modal, { title: '销售设置', variant: 'settings', onClose: closeSettings },
            setupError && caption(setupError, { role: 'alert' }),
            h(SetupWizard, { initial: companySetup ? data?.setup : null, admin: companySetup, section, sections,
              onSelect: setSettingsSection, renderSection,
              onConnect: salesAccess && teamMode && data?.person && admin ? () => go('onboarding') : undefined,
              onClose: closeSettings, onLogout: teamMode ? onLogout : null, onSetupChanged: checkSetupComplete })));
      }
      if (onboardingPending || showSelfOnboarding) return h('div', { className: 'sales-native' }, h('style', null, styles),
        h(SandboxBanner, { sandbox: data?.sandbox }),
        onboarding.steps?.length ? h(OnboardingSteps, { steps: onboarding.steps, name: data.person.name,
          onClose: onLogout, onRetry: onboarding.retry, onConnection: () => showSettings('collector'),
          onPrepareInstall: onboarding.prepareInstall,
          onBack: showSelfOnboarding ? exitSelfOnboarding : undefined, stateError: onboarding.error,
          onEnter: showSelfOnboarding ? exitSelfOnboarding : onboarding.review ? onboarding.enter : undefined })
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
                customer: lead, cachedAt: lead.chatFacts?.version ?? lead.profile?.chatsUpdatedAt, initialTab: 'portrait', initialMessage: focusedMessage,
                canSyncWeCom: teamMode && Boolean(data?.person?.id && lead.owner?.id === data.person.id),
                onOpenDetail: () => { setDetailPanel('overview'); setDetailId(lead.id); },
                onOpenPhone: () => { setDetailPanel('phone'); setDetailId(lead.id); },
                phoneUnavailable: data?.transcriptionAvailable === false }))),
          detailModal);
      }

      const page = (() => {
        if (tab === 'first') {
          const rows = data?.firstResponseToday || [];
          const summary = data?.firstResponseTodayTotals;
          const today = visible.filter(item => item.wecom && dateKey(item.firstResponse?.enteredAt || item.enteredAt) === todayKey());
          const replied = today.filter(item => item.firstResponse?.state === 'replied');
          const durations = replied.map(item => item.firstResponse.minutes).filter(Number.isFinite).sort((a, b) => a - b);
          const mid = Math.floor(durations.length / 2);
          const average = summary ? summary.averageMinutes : durations.length
            ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length * 10) / 10 : null;
          const median = summary ? summary.medianMinutes : durations.length % 2 ? durations[mid] : (durations[mid - 1] + durations[mid]) / 2;
          const unknown = rows.reduce((total, row) => total + (row.unknown || 0), 0);
          const overdue = rows.reduce((total, row) => total + (row.overdue || 0), 0);
          return h(Fragment, null,
            h('div', { className: 'sales-stats', 'data-columns': 4 },
              stat('当日进线 / 接管批次', summary ? summary.cohort.intake + ' / ' + summary.cohort.handoff : today.length,
                (summary?.replied ?? replied.length) + ' 批已首响'),
              stat('平均首响', average == null ? '—' : average + ' 工作分钟', average == null ? '暂无首响' : '中位数 ' + median + ' 工作分钟'),
              stat('当日实际触发超时', overdue, '按超时触发日汇总'),
              stat('待确认', unknown, '首响状态待核对')),
            h('div', { className: 'sales-section-title' }, h('h3', null, '等你回复')),
            waiting.length ? h('ul', { className: 'sales-items' }, ...waiting.map(item => {
              const state = customerState(item);
              const own = item.owner?.id === data?.person?.id;
              const possible = item.firstResponse.reason === 'possible-reply';
              return h('li', { key: item.id, className: 'sales-item sales-first-row' },
                avatarTile(item.name),
                h('span', { className: 'sales-item-main' },
                  h('span', { className: 'sales-item-title' }, h('span', null, item.name)),
                  h('span', { className: 'sales-item-desc' }, [item.source, clock(item.firstResponse.enteredAt || item.enteredAt) +
                    (item.firstResponse.cohort === 'handoff' ? ' 接管' : ' 加入'), manager && item.owner?.name].filter(Boolean).join(' · ')),
                  possible && h('span', { className: 'sales-actions' }, pill('等你确认对话', 'orange'))),
                h('span', { className: 'sales-item-side' },
                  h('span', { className: 'sales-pill', 'data-tone': state.tone }, state.text),
                  h('span', { className: 'sales-actions' },
                    own && (possible
                      ? quietButton('核对对话', { onClick: () => matchResponse(item) })
                      : quietButton(confirming === item.id ? '确认已回复' : '我已回复', { disabled: busy,
                        onClick: () => confirming === item.id ? void confirmReply(item.id) : setConfirming(item.id) })),
                    quietButton('打开客户', { className: 'sales-button sales-small-button sales-primary', onClick: () => { go('customers'); openCustomer(item.id); } }))));
            })) : h('p', { className: 'sales-empty' }, '没有等你回复的客户。'),
            h('div', { className: 'sales-section-title' }, h('h3', null, '今天已首响')),
            replied.length ? h('div', null, ...replied.map(item => h('div', { key: item.id, className: 'sales-list-line' },
              h('button', { className: 'sales-back', type: 'button', onClick: () => { go('customers'); openCustomer(item.id); } }, item.name),
              h('span', { className: 'sales-label' }, clock(item.firstResponse.enteredAt || item.enteredAt) +
                (item.firstResponse.cohort === 'handoff' ? ' 接管' : ' 加入')),
              h('span', { className: item.firstResponse.minutes >= 15 ? 'sales-warning' : 'sales-positive' }, item.firstResponse.minutes + ' 工作分钟'))))
              : caption('今天还没有已确认的首响。'),
            rows.length > 0 && h('details', { className: 'sales-disclosure' }, h('summary', null, '今天每个人的首响'),
              h(FirstResponseReport, { rows })),
            h('div', { className: 'sales-toolbar' }, caption('只在工作时段计时；开通提醒之前进来的老客户不计首响。'),
              quietButton('刷新首响', { disabled: busy, onClick: () => void chatSync() })));
        }
        if (tab === 'boss' && boardAccess) {
          return h(BossBoard, { onCustomer: id => { go('customers'); openCustomer(id); }, qualityId, onQuality: setQualityId });
        }
        if (tab === 'team' && !subView) {
          return manager && h(TeamDashboard, { data, admin,
            onCustomer: id => { go('customers'); openCustomer(id); },
            onClaims: () => go('claims'), onSettings: section => showSettings(section === 'wecom' && !companySetup ? 'connection' : section),
            onReports: view => go(view), onMaster: masterCustomers ? () => go('team', 'master') : null });
        }
        if (tab === 'daily' || tab === 'team') {
          return h(Fragment, null,
            masterCustomers && !manager && subView !== 'master' && h('div', { className: 'sales-report-master' },
              quietButton('飞书客户主表', { onClick: () => go(tab, 'master') })),
            canViewDaily ? h(DailyDashboard, { role, masterCustomers, masterConfigured, masterOpen: subView === 'master', selectedId: lead?.id,
              canUploadDaily: data?.person?.capabilities?.uploadDaily, timezone: data?.businessTimezone, onBack: () => go(tab),
              onCustomer(id) { go('customers'); setDetailPanel('overview'); setDetailId(id); } })
              : caption('当前身份没有人员日报。'));
        }
        if (tab === 'claims') {
          return h(CustomerClaims, { leads, manager, inline: true,
            target: visible.find(item => item.id === matching), onChanged: async id => {
              await refresh();
              if (id) setMatching('');
            } });
        }
        // 客户列表
        return h(Fragment, null,
          h('div', { className: 'sales-toolbar' },
            h('div', { className: 'sales-chips', role: 'group', 'aria-label': '客户状态筛选' },
              ...Object.entries({ current: '当前', response: '待首响', following: '跟进中', reactivate: '待二次激活', closed: '已结束', first: '初次跟进' }).map(([key, label]) => h('button', { key, type: 'button', className: 'sales-chip',
                'aria-pressed': queueFilter === key, disabled: busy, onClick: () => setQueueFilter(key) },
              label, h('small', null, queueCounts[key])))),
            h('label', { className: 'sales-search-field' }, searchIcon({ size: 14 }), h('input', { type: 'search', placeholder: '搜索客户、备注、手机号', 'aria-label': '搜索客户',
              value: search, onChange: event => setSearch(event.target.value) }))),
          displayed.length ? h('ul', { className: 'sales-items' }, ...displayed.map(item => h(CustomerRow, { key: item.id, item, manager, onOpen: openCustomer })))
            : h('p', { className: 'sales-empty' }, data ? (query ? '没有找到符合条件的客户。' : '暂无「' + (queueLabels[queueFilter] || '待首响') + '」客户。') : '正在读取客户…'),
          caption(manager ? '你能看到全员的客户。' : '只显示你名下的客户。'));
      })();

      return h('div', { className: 'sales-native' }, h('style', null, styles),
        h('div', { className: 'sales-page' },
          h('header', { className: 'sales-page-head' },
            h('div', { className: 'sales-page-title' }, h('h1', null, '销售'), h('p', { className: 'sales-subtitle' },
              temporarySalesView ? data.person.name + ' · 销售视角' : '客户进线、首响、跟进和日报都在这里')),
            tab === 'customers' && h('div', { className: 'sales-actions' },
              data?.viewMode && button(data.viewMode === 'sales' ? '返回管理员视角' : '进入销售视角',
                { disabled: busy, onClick: () => void switchViewMode() }),
              teamMode && !manager && h(CollectionPill, { revision: data }),
              teamMode && data?.person && admin && button('连接本机企微', { onClick: () => go('onboarding') }),
              button(busy ? '刷新中…' : '刷新', { disabled: busy || !data, onClick: () => void chatSync() })),
            data?.boardOnly && h('a', { href: '/sales/team?bind=1' }, '绑定企微')),
          h(SandboxBanner, { sandbox: data?.sandbox }),
          data?.upgradeMessage && h('p', { className: 'sales-banner', 'data-tone': 'orange', role: 'status' }, data.upgradeMessage),
          manager && data?.localIdentityPending > 0 && h('p', { className: 'sales-banner' },
            '有 ', h('strong', null, data.localIdentityPending), ' 位本机导入客户还没统一身份，在「待认领」里处理。'),
          h('nav', { className: 'sales-tabs', 'aria-label': '销售页面' }, ...tabs.map(([id, label, badge]) =>
            h('button', { key: id, type: 'button', className: 'sales-tab', 'aria-current': tab === id ? 'page' : undefined,
              onClick: () => id === 'settings' ? showSettings() : go(id) },
              label, badge ? h('small', null, badge) : null))),
          feedback && tab !== 'settings' && caption(feedback.text, { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error }),
          page),
        detailModal);
    }

    function ArchivePanel() {
      const [data, setData] = useState({ conversations: [], totalMessages: 0 });
      const [summary, setSummary] = useState(null);
      const [activeId, setActiveId] = useState(null);
      const [detail, setDetail] = useState(null);
      const [busy, setBusy] = useState(false);
      const [exporting, setExporting] = useState(false);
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

      const loadSummary = async () => {
        try {
          const response = await fetch('/sales/api/archive/summary');
          const result = await response.json();
          if (response.ok) setSummary(result);
        } catch { return null; }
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

      useEffect(() => { void loadList(); void loadSummary(); }, []);
      useEffect(() => { if (activeId) void loadDetail(activeId); }, [activeId]);

      const collect = async () => {
        setBusy(true);
        setNote(null);
        try {
          const response = await fetch('/sales/api/lead', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'archive-collect' }),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '采集失败');
          setData({ conversations: result.conversations || [], totalMessages: result.totalMessages || 0 });
          if (result.summary) setSummary(result.summary);
          const stage = result.collect?.stage;
          setNote({ text: '采集完成 · ' + (result.totalMessages || 0) + ' 条消息' + (stage && stage.stage ? ' · ' + stage.stage : '') });
          if (activeId) void loadDetail(activeId);
        } catch (error) {
          setNote({ error: true, text: error.message });
        } finally {
          setBusy(false);
        }
      };

      const exportAs = async format => {
        setExporting(true);
        setNote(null);
        try {
          const response = await fetch('/sales/api/lead', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'archive-export', format }),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '导出失败');
          const file = result.export || {};
          setNote({ text: '已导出 ' + (file.fileName || '') + ' · ' + (file.messageCount ?? 0) + ' 条消息 → ' + (file.directory || '') });
        } catch (error) {
          setNote({ error: true, text: error.message });
        } finally {
          setExporting(false);
        }
      };

      const conversations = data.conversations || [];
      const status = summary
        ? (summary.online ? '归档器运行中' : '归档器未运行')
          + (summary.version ? ' · v' + summary.version : '')
          + ' · ' + summary.conversations + ' 个会话 · ' + summary.messages + ' 条消息'
          + (summary.lastAt ? ' · 最近 ' + when(summary.lastAt) : '')
        : '正在读取归档状态…';

      return h('div', { className: 'sales-native' },
        h('style', null, styles),
        h('header', { className: 'sales-head' },
          h('div', null,
            h('div', { className: 'sales-label' }, '销售工作台 · 归档'),
            h('h1', null, '企微归档'),
            h('p', { className: 'sales-muted sales-statusbar' }, status),
            note && h('p', { className: 'sales-muted sales-feedback sales-statusbar', 'data-error': note.error ? 'true' : 'false' }, note.text)),
          h('div', { className: 'sales-actions' },
            h('span', { className: 'sales-muted' }, '导出'),
            ['json', 'csv', 'html', 'md'].map(format => h('button', {
              key: format,
              className: 'sales-button',
              disabled: exporting || busy,
              onClick: () => { void exportAs(format); },
            }, format.toUpperCase())),
            h('button', {
              className: 'sales-button sales-primary',
              disabled: busy || exporting,
              onClick: () => { void collect(); },
            }, busy ? '采集中…' : '采集'))),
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
                : h('div', { className: 'sales-empty sales-muted' }, '还没有归档数据，点右上角「采集」'))),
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

    // 连接状态：一眼看出企微 / 归档器 / 同步器 / 飞书四条链路是否正常
    function ConnPanel() {
      const [state, setState] = useState(null);
      const [busy, setBusy] = useState(false);
      const [note, setNote] = useState(null);

      const load = async () => {
        setBusy(true);
        try {
          const response = await fetch('/sales/api/status');
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '读不到连接状态');
          setState(result);
          setNote(null);
        } catch (error) {
          setNote({ error: true, text: error.message });
        } finally {
          setBusy(false);
        }
      };

      useEffect(() => { void load(); }, []);

      const dot = ok => h('span', {
        className: 'sales-dot',
        'data-ok': ok ? 'true' : 'false',
        'aria-label': ok ? '正常' : '异常',
      });

      const row = (label, ok, main, sub) => h('div', { className: 'sales-conn-row' },
        dot(ok),
        h('div', { className: 'sales-conn-main' },
          h('strong', null, label),
          h('span', { className: 'sales-muted' }, main)),
        sub ? h('span', { className: 'sales-muted sales-conn-sub' }, sub) : null);

      const wecom = state?.wecom;
      const archive = state?.archive;
      const sync = state?.sync;
      const feishu = state?.feishu;

      return h('div', { className: 'sales-native' },
        h('style', null, styles),
        h('header', { className: 'sales-head' },
          h('div', null,
            h('div', { className: 'sales-label' }, '销售工作台 · 连接'),
            h('h1', null, '连接状态'),
            h('p', { className: 'sales-muted sales-statusbar' }, state
              ? '最近检查 ' + when(state.checkedAt)
              : '正在检查…'),
            note && h('p', { className: 'sales-muted sales-feedback sales-statusbar', 'data-error': note.error ? 'true' : 'false' }, note.text)),
          h('div', { className: 'sales-actions' },
            h('button', {
              className: 'sales-button sales-primary',
              disabled: busy,
              onClick: () => { void load(); },
            }, busy ? '检查中…' : '重新检查'))),
        h('div', { className: 'sales-conn' },
          h('section', { className: 'sales-conn-card' },
            h('h3', null, '企业微信'),
            row('接口令牌', Boolean(wecom?.token), wecom?.token ? '有效' : (wecom?.message || '未取得'),
              wecom?.corpId ? 'CorpID ' + wecom.corpId : null),
            row('客户联系权限', Boolean(wecom?.permission),
              wecom?.permission ? '已开通 · ' + (wecom.members ?? 0) + ' 名成员' : (wecom?.message || '未开通'),
              wecom?.code ? 'errcode ' + wecom.code : null),
            row('可信 IP', Boolean(wecom?.permission), wecom?.ip || '—', '企微看到的出口地址')),
          h('section', { className: 'sales-conn-card' },
            h('h3', null, '本地归档器'),
            row('服务', Boolean(archive?.online),
              archive?.online ? '运行中 · v' + (archive.version || '?') : '未运行',
              archive?.online ? null : '点「采集」会自动拉起'),
            row('归档数据', (archive?.messages ?? 0) > 0,
              (archive?.conversations ?? 0) + ' 个会话 · ' + (archive?.messages ?? 0) + ' 条消息',
              archive?.lastAt ? '最近 ' + when(archive.lastAt) : null)),
          h('section', { className: 'sales-conn-card' },
            h('h3', null, '客户同步器'),
            row('进程', Boolean(sync?.running),
              sync?.running ? '运行中 · PID ' + sync.pid : '未运行',
              sync?.running ? '每 120 秒扫一次' : '插件重启会自动拉起'),
            row('基线', Boolean(sync?.baselineDone),
              sync?.baselineDone ? '已建立 · 存量 ' + (sync.seen ?? 0) + ' 位' : '未建立',
              (sync?.pending ?? 0) > 0 ? '待重试 ' + sync.pending + ' 位' : null),
            row('最近扫描', Boolean(sync?.lastScan), sync?.lastScan || '还没有扫描记录', null)),
          h('section', { className: 'sales-conn-card' },
            h('h3', null, '飞书'),
            h(FeishuConnectionDetails, { feishu }),
            row('客户记录', (feishu?.failed ?? 0) === 0,
              (feishu?.synced ?? 0) + ' 同步 / ' + (feishu?.leads ?? 0) + ' 企微客资',
              (feishu?.failed ?? 0) > 0 ? feishu.failed + ' 条异常' : null),
            row('最近写入', Boolean(feishu?.lastWrite), feishu?.lastWrite ? when(feishu.lastWrite) : '还没有写入', null))),
      );
    }

    // 设置页：把 CorpID / Secret 从 JSON 文件里解放出来
    const setStyles = `
      .sales-set { max-width: 720px; display: grid; gap: 18px; }
      .sales-set h3 { margin: 0 0 4px; font-size: 14px; font-weight: 600; }
      .sales-set p.hint { margin: 0; color: var(--dsw-alias-label-tertiary, #76768a); font-size: 12px; }
      .sales-set-field { display: grid; gap: 4px; }
      .sales-set-field label { font-size: 12px; color: var(--dsw-alias-label-secondary, #4a4a55); }
      .sales-set-input {
        width: 100%; box-sizing: border-box; padding: 7px 9px; font-size: 13px;
        border: 1px solid var(--dsw-alias-line-secondary, rgba(0,0,0,.15)); border-radius: 6px;
        background: var(--dsw-alias-bg-base, #fff); color: inherit; font-family: inherit;
      }
      .sales-set-input:disabled { opacity: .6; }
      .sales-set-actions { display: flex; gap: 8px; }
      .sales-set-btn {
        padding: 6px 14px; border-radius: 6px; font-size: 13px; cursor: pointer;
        border: 1px solid var(--dsw-alias-line-secondary, rgba(0,0,0,.15));
        background: transparent; color: inherit;
      }
      .sales-set-btn.primary {
        border-color: transparent; background: var(--dsw-alias-brand-primary, #3b82f6); color: #fff;
      }
      .sales-set-btn:disabled { opacity: .5; cursor: default; }
      .sales-set-note { font-size: 12px; padding: 8px 10px; border-radius: 6px; }
      .sales-set-note.ok { background: rgba(63,185,80,.12); color: var(--dsw-alias-state-success-primary, #1a7f37); }
      .sales-set-note.bad { background: rgba(255,120,117,.12); color: var(--dsw-alias-state-danger-primary, #cf222e); }
      .sales-set-note.info { background: var(--dsw-alias-bg-secondary, rgba(0,0,0,.04)); color: var(--dsw-alias-label-secondary, #4a4a55); }
      .sales-set-status { border: 1px solid var(--dsw-alias-line-secondary, rgba(0,0,0,.12)); border-radius: 8px; padding: 10px 12px; display: grid; gap: 4px; }
      .sales-set-row { display: flex; align-items: baseline; gap: 7px; font-size: 12px; }
      .sales-set-k { color: var(--dsw-alias-label-tertiary, #76768a); width: 66px; flex: none; }
      .sales-set-v { flex: 1; overflow-wrap: anywhere; }
      .sales-set-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
      .sales-set-steps { display: grid; gap: 3px; margin-top: 6px; }
      .sales-set-step { display: flex; align-items: baseline; gap: 6px; font-size: 12px; overflow-wrap: anywhere; }
    `;

    /** 设置页里的连接状态块：四行状态 + 一键连接。 */
    function StatusBlock() {
      const [status, setStatus] = useState(null);
      const [steps, setSteps] = useState([]);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);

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

      useEffect(() => { void load(); }, []);

      const repair = async () => {
        setBusy(true);
        setSteps([]);
        setError(null);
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
          setBusy(false);
        }
      };

      const wecom = status?.wecom;
      const archive = status?.archive;
      const sync = status?.sync;
      const feishuStat = status?.feishu;
      const green = 'var(--dsw-alias-state-success-primary, #3fb950)';
      const red = 'var(--dsw-alias-state-danger-primary, #ff7875)';

      const row = (key, ok, text) => h('div', { className: 'sales-set-row', key },
        h('span', { className: 'sales-set-dot', style: { background: ok ? green : red } }),
        h('span', { className: 'sales-set-k' }, key),
        h('span', { className: 'sales-set-v' }, text));

      return h('div', { className: 'sales-set' },
        h('div', null,
          h('h3', null, '连接状态'),
          h('p', { className: 'hint' }, '四条链路是否通。改了配置先点「保存」，再点「一键连接」补齐环境并采集一次。')),

        h('div', { className: 'sales-set-status' },
          row('企业微信', Boolean(wecom?.token) && Boolean(wecom?.permission), status === null
            ? '检查中…'
            : (wecom?.token && wecom?.permission)
              ? '令牌有效 · ' + (wecom.members ?? 0) + ' 名成员'
              : (wecom?.message || '未连通')),
          row('归档器', Boolean(archive?.online), status === null
            ? '检查中…'
            : archive?.online
              ? (archive.conversations ?? 0) + ' 个会话 · ' + (archive.messages ?? 0) + ' 条'
              : '未运行'),
          row('同步器', Boolean(sync?.running), status === null
            ? '检查中…'
            : sync?.running
              ? 'PID ' + sync.pid + ' · 存量 ' + (sync.seen ?? 0) + ' 位'
              : '未运行'),
          row('飞书', (feishuStat?.failed ?? 0) === 0 && (feishuStat?.leads ?? 0) > 0,
            (feishuStat?.synced ?? 0) + ' 同步 / ' + (feishuStat?.leads ?? 0) + ' 客资')),

        status?.notifications && h('div', { className: 'sales-set-status' },
          h(NotificationLedger, { notifications: status.notifications, denied: sync?.noContactPermission,
            employees: status.collectionEmployees, analysisCalls: status.analysisCalls, feishu: feishuStat, intake: status.intake })),

        steps.length > 0 && h('div', { className: 'sales-set-steps' },
          steps.map(step => h('div', { className: 'sales-set-step', key: step.key },
            h('span', { className: 'sales-set-dot', style: { background: step.ok ? green : red } }),
            h('span', null, step.text)))),

        error && h('div', { className: 'sales-set-note bad' }, error),

        h('div', { className: 'sales-set-actions' },
          h('button', { className: 'sales-set-btn primary', disabled: busy, onClick: repair }, busy ? '连接中…' : '一键连接'),
          h('button', { className: 'sales-set-btn', disabled: busy, onClick: load }, '刷新状态')));
    }

    function WeComSettings() {
      const [form, setForm] = useState(null);
      const [busy, setBusy] = useState(false);
      const [note, setNote] = useState(null);

      const loadConfig = async () => {
        try {
          const response = await fetch('/sales/api/config', { headers: { accept: 'application/json' } });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '读不到配置');
          setForm({
            corpId: result.corpId || '',
            secret: '',
            secretMasked: result.secretMasked || '',
            hasSecret: Boolean(result.hasSecret),
            intervalSec: result.intervalSec ?? 60,
            egressIp: result.egressIp || '',
            path: result.path || '',
            notify: result.notify,
          });
        } catch (error) {
          setNote({ tone: 'bad', text: error.message });
        }
      };

      useEffect(() => { void loadConfig(); }, []);

      const post = async body => {
        const response = await fetch('/sales/api/lead', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '操作失败');
        return result;
      };

      const save = async () => {
        setBusy(true);
        setNote(null);
        try {
          const result = await post({
            action: 'save-config',
            corpId: form.corpId,
            secret: form.secret,
            intervalSec: Number(form.intervalSec) || 60,
            egressIp: form.egressIp,
          });
          const restarted = result.restarted;
          setForm(prev => ({ ...prev, secret: '', secretMasked: result.config?.secretMasked || prev.secretMasked, hasSecret: true }));
          setNote({
            tone: 'ok',
            text: '已保存' + (restarted?.running ? ' · 同步器已重启 PID ' + restarted.pid : '') + '，点「测试连接」确认能拿到令牌',
          });
        } catch (error) {
          setNote({ tone: 'bad', text: error.message });
        } finally {
          setBusy(false);
        }
      };

      const test = async () => {
        setBusy(true);
        setNote(null);
        try {
          const result = await post({ action: 'test-config', corpId: form.corpId, secret: form.secret });
          const probe = result.probe || {};
          if (probe.ok) {
            setNote({ tone: 'ok', text: '连接正常 · 已开通客户联系权限 · ' + (probe.members ?? 0) + ' 名成员' });
          } else if (probe.stage === 'permission') {
            setNote({ tone: 'bad', text: '令牌有效，但客户联系权限未开通（errcode ' + (probe.code ?? '?') + '）· 需要主管理员授权' });
          } else if (probe.stage === 'token') {
            setNote({ tone: 'bad', text: '令牌拿不到：' + (probe.message || '未知错误') });
          } else {
            setNote({ tone: 'bad', text: probe.message || '配置不完整' });
          }
        } catch (error) {
          setNote({ tone: 'bad', text: error.message });
        } finally {
          setBusy(false);
        }
      };

      if (form === null) {
        return h('div', { className: 'sales-set' },
          h('style', null, setStyles),
          h('p', { className: 'hint' }, note?.text || '正在读取配置…'));
      }

      return h('div', { className: 'sales-set' },
        h('style', null, setStyles),
        h(StatusBlock),
        form.notify && h(NotificationSettings, { initial: form.notify }),
        h('div', null,
          h('h3', null, '企微接入'),
          h('p', { className: 'hint' },
            '填企业的 CorpID 与自建应用 Secret。保存后同步器会自动重启，用 Secret 换 access_token 去拉外部联系人。')),

        h('div', { className: 'sales-set-field' },
          h('label', null, '企业 ID（CorpID）'),
          h('input', {
            className: 'sales-set-input',
            value: form.corpId,
            placeholder: 'ww********',
            spellCheck: false,
            onChange: event => { const value = event.target.value; setForm(prev => ({ ...prev, corpId: value })); },
          })),

        h('div', { className: 'sales-set-field' },
          h('label', null, '自建应用 Secret'),
          h('input', {
            className: 'sales-set-input',
            type: 'password',
            value: form.secret,
            placeholder: form.hasSecret ? '已保存 ' + form.secretMasked + '（留空表示不修改）' : '粘贴应用的 Secret',
            spellCheck: false,
            onChange: event => { const value = event.target.value; setForm(prev => ({ ...prev, secret: value })); },
          })),

        h('div', { className: 'sales-set-field' },
          h('label', null, '出口 IP（可选，用于企微「企业可信 IP」）'),
          h('input', {
            className: 'sales-set-input',
            value: form.egressIp,
            placeholder: '例如 218.18.130.55',
            spellCheck: false,
            onChange: event => { const value = event.target.value; setForm(prev => ({ ...prev, egressIp: value })); },
          })),

        h('div', { className: 'sales-set-field' },
          h('label', null, '轮询间隔（秒）'),
          h('input', {
            className: 'sales-set-input',
            type: 'number',
            min: 30,
            max: 3600,
            value: form.intervalSec,
            onChange: event => { const value = event.target.value; setForm(prev => ({ ...prev, intervalSec: value })); },
          })),

        h('div', { className: 'sales-set-actions' },
          h('button', { className: 'sales-set-btn primary', disabled: busy, onClick: save }, busy ? '处理中…' : '保存'),
          h('button', { className: 'sales-set-btn', disabled: busy, onClick: test }, '测试连接')),

        note && h('div', { className: 'sales-set-note ' + note.tone }, note.text),

        h('p', { className: 'hint' }, '配置文件：' + form.path));
    }

    // 悬浮状态卡：常驻在界面上，一眼看出四条链路通不通，点开才看细节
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
      const archive = status?.archive;
      const sync = status?.sync;
      const feishuStat = status?.feishu;

      const wecomOk = Boolean(wecom?.token) && Boolean(wecom?.permission);
      const archiveOk = Boolean(archive?.online);
      const syncOk = Boolean(sync?.running);
      const feishuOk = (feishuStat?.failed ?? 0) === 0 && (feishuStat?.leads ?? 0) > 0;
      const allOk = wecomOk && archiveOk && syncOk;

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
            row('归档器', archiveOk, archiveOk
              ? (archive.conversations ?? 0) + ' 个会话 · ' + (archive.messages ?? 0) + ' 条'
              : '未运行'),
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
      const route = () => {
        const hash = window.location.hash;
        return hash === '#sales-workspace' || reportHashes.includes(hash) ? hash : '';
      };
      const [hash, setHash] = useState(route);
      const [mode, setMode] = useState('');
      useEffect(() => {
        const controller = new AbortController();
        const update = () => setHash(route());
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
      const setup = !hash && new URLSearchParams(window.location.search).get('sales-entry') === 'setup';
      return h('iframe', { title: '团队销售工作台', src: '/sales/team?desktop=1' + (setup ? '&setup=1' : '') + hash,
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
          // 退役入口的旧书签统一落到真实客户工作台。
          if (['#sales', '#sales-feishu', '#sales-feishu-sync'].includes(window.location.hash)) {
            window.location.hash = '#sales-mine';
            navigate(mine);
          }
          if (window.location.hash === '#sales-mine') navigate(mine);
          if (window.location.hash === '#sales-workspace') navigate(mine);
          if (reportHashes.includes(window.location.hash)) navigate(mine);
          if (window.location.hash === '#sales-archive') navigate(archive);
          if (window.location.hash === '#sales-conn') navigate(conn);
          if (!window.location.hash && new URLSearchParams(window.location.search).has('sales-entry')) navigate(mine);
        };

        ctx.slots.inject('main', () => {
          const unregister = [ctx.slots.register({ name: 'main', key: mine },
            () => h(TeamSalesPanel, {}))];
          unregister.push(ctx.slots.register({ name: 'main', key: archive }, () => h(ArchivePanel, {})));
          unregister.push(ctx.slots.register({ name: 'main', key: conn }, () => h(ConnPanel, {})));
          ready = true;
          queueMicrotask(activateLink);
          return () => { ready = false; unregister.forEach(dispose => dispose()); };
        });
        ctx.slots.inject('sidebar.panellist', () => {
          // 每个部门插件只占侧栏一个入口（销售 / 人事 / …），部门内的页面用页内标签切换，方便以后合并。
          // 企微归档仍可从 #sales-archive 打开；接入检查等管理功能放在页内「设置」和 Harness 设置弹窗里。
          const removeMine = ctx.slots.register({
            name: 'sidebar.panellist', id: mine, order: 0, label: () => '销售',
          }, salesIcon);
          return () => { removeMine(); };
        });
        // 设置页：DSH 设置里的「企微 / WeCom」分组
        ctx.slots.inject('settings.section', () => ctx.slots.register(
          { name: 'settings.section', id: 'sales-wecom', order: 61, label: () => '企微 / WeCom' }, WeComSettings));
        ctx.slots.inject('settings.section', () => ctx.slots.register(
          { name: 'settings.section', id: 'sales-team-accounts', order: 62, label: () => '销售账号' }, SalesAccountsPanel));
        // 悬浮状态卡已并入设置页（「企微 / WeCom」里的连接状态块），主页不再常驻显示
        // ctx.slots.inject('shell.overlay', () => ctx.slots.register(
        //   { name: 'shell.overlay', id: 'sales-overlay', order: 20 }, SalesOverlay));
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
