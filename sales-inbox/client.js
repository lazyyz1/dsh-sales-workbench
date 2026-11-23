(() => {
const bundle = {
  id: 'dsh-sales-inbox',
  factory(require, options) {
    const teamMode = options?.team === true;
    const teamApi = '/sales/team-api/';
    const workspaceAssets = teamMode ? '/sales/team-static/' : '/api/sales/';
    function checkSession(response) {
      if (teamMode && response.status === 401) options.onSessionExpired();
    }
    const { createElement: h, Fragment, useEffect, useRef, useState } = require('react');
    const inbox = 'sales-inbox';
    const mine = 'sales-mine';
    const feishu = 'sales-feishu';
    const archive = 'sales-archive';
    const conn = 'sales-conn';
    let preferredRole;
    let preferredLeadId;

    const styles = `
      .sales-native {
        --paper: var(--dsw-alias-bg-layer-1, #fdfdff);
        --ink: var(--dsw-alias-label-primary, #20292f);
        --muted: var(--dsw-alias-label-secondary, #54616c);
        --line: var(--dsw-alias-border-l3, #dce4e8);
        --hover: var(--dsw-alias-interactive-bg-hover, #edf2f5);
        --accent: var(--dsw-alias-state-business-primary, #4176e6);
        --accent-soft: color-mix(in srgb, var(--accent) 9%, var(--paper));
        --desk: color-mix(in srgb, var(--paper) 96%, var(--accent));
        --soft-line: color-mix(in srgb, var(--ink) 9%, transparent);
        --card-shadow: 0 2px 8px rgb(38 59 103 / 4%);
        background: var(--desk); color: var(--ink); min-width: 0; min-height: 100%;
        container-type: inline-size; font-size: 13px;
      }
      .sales-native *, .sales-native *::before { box-sizing: border-box; }
      .sales-native button, .sales-native input, .sales-native select, .sales-native textarea { font: inherit; color: inherit; }
      .sales-native :is(button,input,select,textarea):focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
      .sales-native :is(h1,h2,h3,p,dl) { margin: 0; }
      .sales-native .sales-head {
        padding: 17px 28px; border-bottom: 1px solid var(--soft-line); background: var(--paper);
        display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between;
      }
      .sales-native .sales-label { font-size: 11px; color: var(--muted); margin-bottom: 7px; }
      .sales-native h1 { font-size: 25px; font-weight: 650; line-height: 1.25; }
      .sales-native h2 { font-size: 22px; font-weight: 650; }
      .sales-native h3 { font-size: 13px; font-weight: 650; }
      .sales-native .sales-actions { display: flex; gap: 9px; align-items: center; flex-wrap: wrap; }
      .sales-native .sales-actions label { display: flex; align-items: center; gap: 6px; color: var(--muted); }
      .sales-native .sales-grid {
        display: grid; grid-template-columns: clamp(245px, 25%, 326px) minmax(0, 1fr);
        align-items: start; gap: 18px; max-width: 1520px; margin: 0 auto; padding: 22px 26px 32px;
      }
      .sales-native .sales-grid[data-workspace="true"] { grid-template-columns: clamp(182px, 19%, 232px) minmax(0, 1fr); }
      .sales-native .sales-workspace-pane { min-width: 0; }
      .sales-native .sales-view-mode { display: flex; gap: 3px; background: var(--desk); border: 1px solid var(--soft-line); border-radius: 9px; padding: 3px; }
      .sales-native .sales-view-mode button { border: 0; padding: 6px 10px; border-radius: 6px; background: transparent; white-space: nowrap; cursor: pointer; }
      .sales-native .sales-view-mode button[aria-pressed="true"] { background: var(--paper); color: var(--accent); font-weight: 650; box-shadow: var(--card-shadow); }
      .sales-native .sales-search { display: block; width: 100%; margin-bottom: 12px; background: var(--desk); }
      .sales-native .sales-queue-filters { display: flex; gap: 5px; flex-wrap: wrap; margin-bottom: 12px; }
      .sales-native .sales-button.sales-queue-filter { display: inline-flex; gap: 4px; align-items: center; padding: 4px 7px; color: var(--muted); font-size: 11px; }
      .sales-native .sales-queue-filter[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent); border-color: color-mix(in srgb, var(--accent) 22%, transparent); font-weight: 650; }
      .sales-native .sales-queue-filter small { color: inherit; font-variant-numeric: tabular-nums; }
      .sales-native .sales-grade { display: inline-block; white-space: nowrap; border-radius: 5px; background: var(--hover); color: var(--muted); padding: 2px 7px; font-weight: 650; font-size: 11px; }
      .sales-native .sales-grade[data-grade="S"] { background: color-mix(in srgb, #b04a1b 14%, var(--paper)); color: var(--dsw-alias-state-warning, #985017); }
      .sales-native .sales-grade[data-grade="A"] { background: color-mix(in srgb, var(--accent) 13%, var(--paper)); color: var(--accent); }
      .sales-native .sales-grade[data-grade="B"] { background: color-mix(in srgb, #2c8172 12%, var(--paper)); color: var(--dsw-alias-state-success, #23725b); }
      .sales-native .sales-daily-plan { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
      .sales-native .sales-daily-plan input, .sales-native .sales-daily-plan select { width: 100%; }
      .sales-native .sales-grade-assessment { display: grid; gap: 8px; padding: 11px; margin: 9px 0; border: 1px solid var(--line); border-radius: 8px; }
      .sales-native .sales-grade-assessment-head { display: flex; gap: 8px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
      .sales-native .sales-grade-evidence { display: grid; gap: 5px; padding: 0; margin: 0; list-style: none; }
      .sales-native .sales-grade-evidence li { display: grid; gap: 2px; padding: 5px 8px; border-inline-start: 2px solid var(--accent); background: var(--hover); overflow-wrap: anywhere; }
      .sales-native .sales-grade-history { padding: 8px 0; border-bottom: 1px solid var(--line); }
      .sales-native .sales-grade-history .sales-grade-evidence { margin-top: 6px; }
      .sales-native .sales-daily-form-details { border-top: 1px solid var(--line); margin-top: 9px; padding-top: 8px; }
      .sales-native .sales-daily-form-details summary { cursor: pointer; font-weight: 620; margin-bottom: 6px; }
      .sales-native .sales-daily-form-details[open] summary { margin-bottom: 9px; }
      .sales-native .sales-daily { max-width: 1380px; margin: 0 auto; min-width: 0; padding: 20px 26px 28px; }
      .sales-native .sales-daily h2 { font-size: 15px; margin: 19px 0 8px; }
      .sales-native .sales-daily-table { border: 1px solid var(--soft-line); border-radius: 12px; overflow-x: auto; background: var(--paper); box-shadow: var(--card-shadow); }
      .sales-native .sales-daily-table table { border-collapse: collapse; min-width: 640px; width: 100%; font-variant-numeric: tabular-nums; }
      .sales-native .sales-daily-table thead { background: var(--hover); color: var(--muted); text-align: start; }
      .sales-native .sales-daily-table :is(th, td) { padding: 10px 12px; text-align: start; white-space: nowrap; }
      .sales-native .sales-daily-table tbody tr { border-top: 1px solid var(--line); }
      .sales-native .sales-daily-table + p { margin-top: 6px; }
      .sales-native .sales-sync-head { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
      .sales-native .sales-sync-head h2 { margin: 0 0 4px; font-size: 21px; }
      .sales-native .sales-sync-actions { margin: 14px 0; }
      .sales-native .sales-sync-legend { display: flex; flex-wrap: wrap; gap: 6px; }
      .sales-native .sales-sync-tag { display: inline-block; padding: 2px 7px; border-radius: 5px; background: var(--hover); color: var(--muted); font-size: 11px; font-weight: 620; white-space: nowrap; }
      .sales-native .sales-sync-tag[data-action="update"], .sales-native .sales-sync-table td[data-changed="true"] { color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, var(--paper)); }
      .sales-native .sales-sync-tag[data-action="create"] { color: var(--dsw-alias-state-success, #23725b); background: color-mix(in srgb, #23725b 12%, var(--paper)); }
      .sales-native .sales-sync-table td[data-changed="true"] { font-weight: 650; }
      .sales-native .sales-sync-table td[data-field="nextStep"] { min-width: 146px; max-width: 260px; white-space: normal; overflow-wrap: anywhere; }
      .sales-native .sales-sync-table td[data-field="key"] { font-size: 11px; color: var(--muted); }
      .sales-native .sales-sync-receipt { margin-top: 16px; padding: 11px 13px; border-radius: 8px; border: 1px solid var(--line); }
      .sales-native .sales-sync-receipt summary { cursor: pointer; font-weight: 620; }
      .sales-native .sales-sync-receipt ul { display: grid; gap: 7px; margin: 8px 0 0; padding-inline-start: 18px; overflow-wrap: anywhere; }
      .sales-native .sales-daily-table .sales-daily-meter { display: inline-flex; align-items: center; gap: 7px; }
      .sales-native .sales-daily-meter i { height: 4px; border-radius: 3px; background: var(--accent); }
      .sales-native .sales-daily-kpis { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); gap: 12px; }
      .sales-native .sales-personnel-dates { margin-bottom: 12px; }
      .sales-native .sales-personnel-date[aria-pressed="true"] { color: var(--accent); border-color: var(--accent); font-weight: 650; }
      .sales-native .sales-personnel-table table { min-width: 790px; }
      .sales-native .sales-master-actions { margin: 12px 0; }
      .sales-native .sales-master-actions select { max-width: min(320px, 65vw); }
      .sales-native .sales-facts.sales-master-facts { gap: 16px; margin: 12px 0; padding: 16px; border: 1px solid var(--line); border-radius: 8px; }
      .sales-native .sales-master-receipt { margin-top: 10px; color: var(--accent); font-weight: 620; }
      .sales-native .sales-master-history { margin-top: 8px; }
      .sales-native .sales-personnel-table th > small { display: block; font-weight: 450; font-size: 10px; margin-top: 2px; }
      .sales-native .sales-personnel-table tfoot { background: var(--hover); border-top: 1px solid var(--line); }
      .sales-native .sales-personnel-sources { margin-top: 13px; }
      .sales-native .sales-personnel-sources summary { cursor: pointer; font-weight: 620; }
      .sales-native .sales-personnel-sources dl { display: grid; grid-template-columns: minmax(82px, max-content) 1fr; gap: 7px 13px; margin: 9px 0 0; }
      .sales-native .sales-conversation-card { display: grid; gap: 8px; border: 1px solid var(--line); border-radius: 8px; margin-bottom: 8px; padding: 10px 12px; }
      .sales-native .sales-conversation-count { display: inline-flex; align-items: baseline; flex-wrap: wrap; gap: 6px; }
      .sales-native .sales-daily-kpi { display: grid; align-content: start; padding: 15px 16px; gap: 7px; border: 1px solid var(--soft-line); border-radius: 12px; background: var(--paper); box-shadow: var(--card-shadow); min-width: 0; color: var(--muted); font-size: 12px; }
      .sales-native .sales-daily-kpi strong { color: var(--ink); font-size: 28px; font-variant-numeric: tabular-nums; line-height: 1.1; }
      .sales-native .sales-kpi-meta { min-height: 17px; font-size: 11px; }
      .sales-native .sales-kpi-meta[data-pending="true"] { color: #9a561b; }
      .sales-native .sales-daily-pending { border: 1px solid var(--line); border-radius: 8px; overflow: clip; }
      .sales-native .sales-daily-todo { display: grid; grid-template-columns: minmax(115px, 1fr) minmax(0, 2fr) minmax(105px, .8fr) auto; align-items: center; gap: 9px; min-height: 42px; padding: 8px 11px; width: 100%; border: 0; background: transparent; text-align: start; cursor: pointer; }
      .sales-native .sales-daily-todo + .sales-daily-todo { border-top: 1px solid var(--line); }
      .sales-native .sales-daily-todo:hover { background: var(--hover); }
      .sales-native .sales-daily-person { display: flex; align-items: center; gap: 6px; overflow-wrap: anywhere; }
      .sales-native .sales-daily-step { overflow-wrap: anywhere; }
      .sales-native .sales-status[data-stage="逾期"] { color: var(--dsw-alias-state-danger, #a13d39); }
      .sales-native :is(.sales-list, .sales-side) { min-width: 0; border: 1px solid var(--soft-line); border-radius: 14px; background: var(--paper); box-shadow: var(--card-shadow); }
      .sales-native .sales-list { padding: 14px; }
      .sales-native .sales-list h3 { font-size: 14px; }
      .sales-native .sales-side { padding: 23px 24px 25px; }
      .sales-native .sales-list-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 13px; }
      .sales-native .sales-queue { display: grid; gap: 3px; max-height: calc(100dvh - 222px); min-height: 160px; overflow: auto; }
      .sales-native .sales-row {
        width: 100%; border: 1px solid transparent; border-radius: 9px; background: transparent;
        padding: 9px 8px; text-align: start; display: grid; align-items: center;
        grid-template-columns: 32px minmax(0,1fr) auto; gap: 8px; min-height: 58px; cursor: pointer;
      }
      .sales-native .sales-row:hover { background: var(--desk); }
      .sales-native .sales-row[aria-pressed="true"] { background: var(--accent-soft); border-color: color-mix(in srgb, var(--accent) 22%, transparent); }
      .sales-native .sales-row strong { display: block; font-size: 13px; margin-bottom: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-native .sales-row .sales-muted { display: block; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .sales-native .sales-row-tags { display: grid; gap: 4px; justify-items: end; }
      .sales-native .sales-customer-avatar { display: grid; place-items: center; inline-size: 32px; block-size: 32px; border-radius: 8px; background: var(--desk); color: var(--ink); font-size: 13px; font-weight: 650; }
      .sales-native .sales-row[aria-pressed="true"] .sales-customer-avatar { color: var(--accent); background: var(--paper); }
      .sales-native .sales-grid[data-workspace="true"] .sales-row { grid-template-columns: minmax(0,1fr) auto; }
      .sales-native .sales-grid[data-workspace="true"] .sales-customer-avatar { display: none; }
      .sales-native .sales-muted { color: var(--muted); font-size: 12px; line-height: 1.6; }
      .sales-native .sales-empty { padding: 28px 16px; text-align: center; }
      .sales-native .sales-status { padding: 3px 7px; border-radius: 5px; background: var(--hover); color: var(--ink); font-size: 11px; white-space: nowrap; }
      .sales-native .sales-status[data-stage="已跟进"] { color: var(--accent); }
      .sales-native .sales-status[data-stage="待首响"] { color: #986019; background: color-mix(in srgb, #c8894c 14%, var(--paper)); }
      .sales-native .sales-status[data-stage="跟进中"] { color: var(--accent); background: var(--accent-soft); }
      .sales-native .sales-status[data-stage="待二次激活"] { color: #7654a7; background: color-mix(in srgb, #a37dc9 16%, var(--paper)); }
      .sales-native .sales-status[data-stage="已结束"] { color: var(--muted); }
      .sales-native .sales-person { display: flex; justify-content: space-between; gap: 6px; align-items: center; margin-bottom: 4px; }
      .sales-native .sales-facts { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 10px; padding: 13px 0; }
      .sales-native .sales-facts dt { color: var(--muted); font-size: 11px; margin-bottom: 4px; }
      .sales-native .sales-facts dd { margin: 0; font-weight: 600; overflow-wrap: anywhere; }
      .sales-native .sales-note { line-height: 1.65; border-inline-start: 2px solid var(--line); padding-inline-start: 9px; overflow-wrap: anywhere; }
      .sales-native .sales-customer-header { display: flex; justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 12px; }
      .sales-native .sales-customer-name { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
      .sales-native .sales-customer-name h2 { font-size: 24px; line-height: 1.22; overflow-wrap: anywhere; }
      .sales-native .sales-customer-meta { margin-top: 6px; }
      .sales-native .sales-overview { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 12px; margin: 19px 0; }
      .sales-native .sales-next-card, .sales-native .sales-activity-card { min-width: 0; padding: 15px; border: 1px solid var(--soft-line); border-radius: 11px; }
      .sales-native .sales-next-card { background: var(--accent-soft); }
      .sales-native .sales-activity-card { background: var(--desk); }
      .sales-native .sales-overview-label { font-size: 12px; color: var(--muted); font-weight: 600; }
      .sales-native .sales-next-title { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 7px; }
      .sales-native p.sales-next-text { margin: 8px 0; color: var(--ink); font-size: 16px; font-weight: 650; line-height: 1.45; overflow-wrap: anywhere; }
      .sales-native .sales-activity-numbers { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 9px; margin: 7px 0 10px; }
      .sales-native .sales-activity-numbers strong { display: block; color: var(--ink); font-size: 22px; line-height: 1.14; font-variant-numeric: tabular-nums; }
      .sales-native .sales-activity-numbers span { font-size: 11px; color: var(--muted); }
      .sales-native .sales-chat-strip { height: 5px; display: flex; border-radius: 5px; overflow: hidden; background: var(--soft-line); margin-bottom: 6px; }
      .sales-native .sales-chat-strip span:first-child { background: var(--accent); }
      .sales-native .sales-chat-strip span:last-child { background: #c8894c; }
      .sales-native .sales-chat-legend { display: flex; gap: 12px; flex-wrap: wrap; }
      .sales-native .sales-chat-legend span::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-inline-end: 5px; border-radius: 50%; background: var(--accent); vertical-align: 1px; }
      .sales-native .sales-chat-legend span + span::before { background: #c8894c; }
      .sales-native .sales-customer-disclosure summary { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 650; cursor: pointer; }
      .sales-native .sales-customer-disclosure summary::before { content: "›"; color: var(--muted); font-size: 17px; line-height: 1; }
      .sales-native .sales-customer-disclosure[open] summary { margin-bottom: 13px; }
      .sales-native .sales-customer-disclosure[open] summary::before { transform: rotate(90deg); }
      .sales-native .sales-customer-disclosure .sales-events { margin-top: 10px; }
      .sales-native .sales-section { border-top: 1px solid var(--line); margin-top: 15px; padding-top: 15px; }
      .sales-native .sales-section h3 { margin-bottom: 9px; }
      .sales-native :is(input, select, textarea, .sales-button) { border: 1px solid var(--line); border-radius: 7px; min-width: 0; padding: 7px 9px; background: var(--paper); }
      .sales-native .sales-button { cursor: pointer; white-space: nowrap; }
      .sales-native .sales-button:hover { background: var(--hover); }
      .sales-native .sales-button:disabled { opacity: .5; cursor: default; }
      .sales-native .sales-primary { background: var(--accent); color: var(--dsw-alias-label-primary-inverted, #fdfefe); border-color: transparent; font-weight: 600; }
      .sales-native .sales-primary:hover { background: var(--accent); filter: brightness(.92); }
      .sales-native .wecom-setup {
        --setup-ink: #0f1115;
        --setup-muted: #61666b;
        --setup-line: #e1e5ee;
        --setup-background: #f5f6f7;
        --setup-blue: #3370ff;
        --setup-blue-ink: #245ad5;
        --setup-blue-soft: #eef4ff;
        padding: clamp(20px, 4cqi, 48px) clamp(14px, 4cqi, 46px);
        color: var(--setup-ink); background: var(--setup-background);
      }
      .wecom-setup__card {
        display: grid; grid-template-columns: clamp(166px, 24%, 224px) minmax(0, 1fr);
        width: min(100%, 960px); min-height: 512px; margin: 0 auto;
        border: 1px solid var(--setup-line); border-radius: 20px; overflow: hidden;
        background: #fff; box-shadow: 0 8px 32px rgb(15 17 21 / 4%);
      }
      .wecom-setup__rail {
        display: flex; flex-direction: column; gap: 26px;
        padding: 27px 16px 20px; border-right: 1px solid var(--setup-line); background: #fafbfc;
      }
      .wecom-setup__brand { display: grid; gap: 3px; padding: 0 10px; }
      .wecom-setup__brand strong { font-size: 15px; line-height: 1.4; font-weight: 650; }
      .wecom-setup__brand span, .wecom-setup__rail-note { font-size: 12px; color: var(--setup-muted); }
      .wecom-setup__steps { display: grid; gap: 7px; margin: 0; padding: 0; list-style: none; }
      .wecom-setup__step { display: flex; gap: 9px; align-items: center; min-height: 42px; padding: 8px 10px; border-radius: 9px; color: var(--setup-muted); }
      .wecom-setup__step b { font-weight: 600; }
      .wecom-setup__step[aria-current=step] { background: var(--setup-blue-soft); color: var(--setup-blue-ink); }
      .wecom-setup__step[data-done=true] { color: var(--setup-ink); }
      .wecom-setup__indicator {
        display: grid; place-items: center; width: 22px; height: 22px; flex: 0 0 22px;
        border: 1px solid var(--setup-line); border-radius: 50%; background: #fff;
        font-size: 11px; line-height: 1; font-variant-numeric: tabular-nums;
      }
      .wecom-setup__step[aria-current=step] .wecom-setup__indicator { border-color: var(--setup-blue-ink); color: #fff; background: var(--setup-blue-ink); }
      .wecom-setup__step[data-done=true] .wecom-setup__indicator { border-color: #dce7ff; color: var(--setup-blue-ink); background: var(--setup-blue-soft); }
      .wecom-setup__rail .wecom-setup__rail-note { margin-top: auto; padding: 14px 10px 0; border-top: 1px solid var(--setup-line); line-height: 1.6; }
      .wecom-setup__main { display: flex; flex-direction: column; min-width: 0; padding: clamp(20px, 4cqi, 38px); }
      .sales-native .wecom-setup__main h2 { font-size: clamp(22px, 3cqi, 25px); font-weight: 600; line-height: 1.3; }
      .sales-native .wecom-setup__lead { margin-top: 9px; font-size: 14px; color: var(--setup-muted); line-height: 1.65; }
      .wecom-setup__body { display: grid; gap: 14px; margin-top: 24px; min-width: 0; }
      .wecom-setup__notice, .wecom-setup__account, .wecom-setup__receipt, .wecom-setup__review {
        padding: 15px 16px; border: 1px solid var(--setup-line); border-radius: 10px; min-width: 0;
      }
      .wecom-setup__notice { color: var(--setup-muted); background: #f7f8fa; line-height: 1.55; overflow-wrap: anywhere; }
      .wecom-setup__notice[data-error=true] { color: #933023; border-color: #efcfca; background: #fff7f5; }
      .wecom-setup__account { display: grid; gap: 8px; overflow-wrap: anywhere; }
      .wecom-setup__account strong { font-size: 17px; font-weight: 650; }
      .wecom-setup__account small, .wecom-setup__hint { color: var(--setup-muted); font-size: 13px; line-height: 1.55; }
      .wecom-setup__select { display: grid; gap: 7px; font-weight: 600; }
      .wecom-setup__select select { width: 100%; min-height: 42px; }
      .wecom-setup__receipt { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
      .wecom-setup__metric { display: grid; gap: 4px; align-content: start; }
      .wecom-setup__metric dt { color: var(--setup-muted); font-size: 12px; }
      .wecom-setup__metric dd { margin: 0; font-size: 20px; font-weight: 650; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
      .wecom-setup__review { display: grid; gap: 9px; }
      .wecom-setup__review-list { display: grid; gap: 8px; max-height: 180px; overflow: auto; }
      .wecom-setup__review-list label { display: flex; gap: 8px; align-items: center; line-height: 1.5; overflow-wrap: anywhere; }
      .wecom-setup__review-list input { accent-color: var(--setup-blue); }
      .wecom-setup__footer {
        display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
        margin-top: auto; padding-top: 28px; gap: 12px;
      }
      .sales-native .wecom-setup__primary {
        min-height: 48px; padding: 0 17px; border: 1px solid transparent; border-radius: 10px;
        background: var(--setup-ink); color: #fff; font-size: 14px; font-weight: 600; cursor: pointer;
      }
      .sales-native .wecom-setup__primary:hover:not(:disabled) { background: #43454a; }
      .wecom-setup__primary:disabled { opacity: .48; cursor: default; }
      .sales-native .wecom-setup__link {
        border: 0; border-radius: 6px; padding: 8px 5px; background: transparent;
        color: var(--setup-muted); text-align: left; cursor: pointer;
      }
      .sales-native .wecom-setup__link:hover { color: var(--setup-blue-ink); }
      @container (max-width: 590px) {
        .wecom-setup__card { grid-template-columns: minmax(0, 1fr); min-height: 0; }
        .wecom-setup__rail { padding: 14px; gap: 10px; border-right: 0; border-bottom: 1px solid var(--setup-line); }
        .wecom-setup__brand { display: flex; align-items: baseline; gap: 7px; padding: 0 4px; }
        .wecom-setup__rail-note { display: none; }
        .wecom-setup__steps { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3px; }
        .wecom-setup__step { padding: 6px 4px; gap: 4px; min-width: 0; font-size: 12px; }
        .wecom-setup__indicator { width: 18px; height: 18px; flex-basis: 18px; font-size: 10px; }
        .wecom-setup__receipt { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .wecom-setup__footer { justify-content: flex-start; }
        .sales-native .wecom-setup__primary { width: 100%; }
      }
      .sales-native .sales-form { display: grid; gap: 8px; }
      .sales-native .sales-form label { display: grid; gap: 4px; color: var(--muted); font-size: 12px; }
      .sales-native .sales-form textarea { resize: vertical; min-height: 62px; width: 100%; color: var(--ink); }
      .sales-native .sales-submit { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px; }
      .sales-native .sales-submit label, .sales-native .sales-submit select { flex: 1; }
      .sales-native .sales-events { list-style: none; margin: 0; padding: 0; display: grid; gap: 11px; }
      .sales-native .sales-events li { padding-inline-start: 10px; border-inline-start: 2px solid var(--line); overflow-wrap: anywhere; }
      .sales-native .sales-events p { margin-top: 4px; white-space: pre-wrap; line-height: 1.55; }
      .sales-native .sales-event-head { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .sales-native .sales-event-revoke { margin-top: 5px; }
      .sales-native .sales-events li[data-revoked="true"] > p { color: var(--muted); }
      .sales-native .sales-feedback { margin-top: 10px; }
      .sales-native .sales-feedback[data-error="true"] { color: var(--dsw-alias-state-danger, #b23e46); }
      .sales-native .sales-knowledge-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px; margin-top: 14px; }
      .sales-native .sales-knowledge-grid > section { min-width: 0; padding: 16px; border: 1px solid var(--soft-line); border-radius: 12px; background: var(--paper); box-shadow: var(--card-shadow); }
      .sales-native .sales-knowledge-grid ul { margin: 8px 0 0; padding: 0; list-style: none; }
      .sales-native .sales-knowledge-grid li { padding: 8px 0; border-bottom: 1px solid var(--soft-line); }
      .sales-native .sales-knowledge-grid li:last-child { border-bottom: 0; }
      .sales-native .sales-knowledge-grid p { margin-top: 8px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
      .sales-native .sales-statusbar { margin: 2px 0 0; }
      .sales-native .sales-conn { display: grid; gap: 14px; padding: 20px 26px; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); align-content: start; }
      .sales-native .sales-conn-card { border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; background: var(--paper); }
      .sales-native .sales-conn-card h3 { margin: 0 0 10px; font-size: 13px; }
      .sales-native .sales-conn-row { display: grid; grid-template-columns: 10px 1fr auto; align-items: baseline; gap: 8px; padding: 7px 0; border-top: 1px solid var(--line); }
      .sales-native .sales-conn-row:first-of-type { border-top: 0; }
      .sales-native .sales-conn-main { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; min-width: 0; }
      .sales-native .sales-conn-sub { font-size: 11px; overflow-wrap: anywhere; text-align: end; }
      .sales-native .sales-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-state-danger, #b23e46); align-self: start; margin-top: 6px; }
      .sales-native .sales-dot[data-ok="true"] { background: var(--dsw-alias-state-success, #2f9e63); }
      .sales-native .sales-preview { padding: 24px 30px; }
      .sales-native .sales-preview-scroll { overflow-x: auto; }
      .sales-native .sales-preview table { width: 100%; min-width: 660px; border-collapse: collapse; text-align: start; }
      .sales-native .sales-preview :is(th, td) { text-align: start; padding: 11px 12px; border-bottom: 1px solid var(--line); }
      .sales-native .sales-preview th { color: var(--muted); background: var(--hover); font-size: 12px; }
      .sales-native .sales-preview td:nth-child(3), .sales-native .sales-preview td:nth-child(6) { white-space: nowrap; }
      .sales-native .sales-preview tr:last-child td { border-bottom: 0; }
      @container (max-width: 700px) {
        .sales-native .sales-grid, .sales-native .sales-grid[data-workspace="true"] { grid-template-columns: minmax(0,1fr); padding: 12px; gap: 12px; }
        .sales-native .sales-queue { max-height: 45dvh; min-height: 0; }
        .sales-native .sales-overview { grid-template-columns: minmax(0,1fr); }
        .sales-native .sales-knowledge-grid { grid-template-columns: minmax(0,1fr); }
        .sales-native .sales-daily-kpis { grid-template-columns: repeat(2,minmax(0,1fr)); }
        .sales-native .sales-workspace-pane { padding: 0; }
        .sales-native .sales-daily { padding-inline: 16px; }
        .sales-native .sales-daily-todo { grid-template-columns: minmax(0,1fr) auto; }
        .sales-native .sales-daily-step { grid-column: 1 / -1; grid-row: 2; }
        .sales-native .sales-head, .sales-native .sales-list, .sales-native .sales-side, .sales-native .sales-preview { padding: 16px; }
      }
    `;

    const timeFormat = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Singapore', month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const when = iso => timeFormat.format(new Date(iso));
    const icon = path => ({ size = 16 } = {}) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round', 'aria-hidden': true,
    }, h('path', { d: path }));
    const inboxIcon = icon('M4 5h16l2 10v4H2v-4L4 5zm-2 10h6l2 2h4l2-2h6');
    const tableIcon = icon('M3 5h18v14H3zM3 10h18M9 10v9M15 10v9');
    const archiveIcon = icon('M3 7h18v13H3zM3 4h18v3H3zM9 12h6');
    const peopleIcon = icon('M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4m-5-6a4 4 0 1 1-8 0 4 4 0 0 1 8 0zm6 0a3 3 0 0 0-3-3');
    const connIcon = icon('M9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0zM3.6 9a9 9 0 0 1 4.4-4.6M20.4 9a9 9 0 0 0-4.4-4.6M3.6 15a9 9 0 0 0 4.4 4.6M20.4 15a9 9 0 0 1-4.4 4.6');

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

    async function feishuPilot(payload, path = '/api/sales/feishu-pilot') {
      const response = await fetch(path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '飞书演练操作失败');
      return data;
    }

    const button = (label, props = {}) => h('button', { className: 'sales-button', type: 'button', ...props }, label);
    const caption = (text, props = {}) => h('p', { className: 'sales-muted', ...props }, text);
    const status = stage => h('span', { className: 'sales-status', 'data-stage': stage }, stage);
    const eventLabel = { assign: '分派客资', follow: '记录跟进', import: '新增客户', handoff: '客户交接', grade: '客户分级',
      'queue-status': '客资状态' };
    const queueLabels = { current: '当前', first: '待首响', following: '跟进中', reactivate: '待二次激活', closed: '已结束' };
    const inCurrentQueue = item => !['reactivate', 'closed'].includes(item.queueStatus);
    const queueLabel = item => queueLabels[item.queueStatus] || item.stage;
    const fact = (label, value) => h('div', { key: label }, h('dt', null, label), h('dd', null, value));

    const gradeLabel = value => h('span', { className: 'sales-grade', 'data-grade': value || '' }, value ? value + ' 级' : '待分级');
    const singaporeInput = () => new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Singapore', dateStyle: 'short', timeStyle: 'short',
    }).format(new Date()).replace(' ', 'T');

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

    const syncAction = { create: '新增', update: '更新', same: '无变化' };
    const reportHashes = ['#sales-daily', '#sales-feishu-sync', '#sales-feishu-master'];
    const managerReportHashes = reportHashes.slice(1);
    const syncValue = value => value ?? '—';
    const syncChange = (from, to) => syncValue(from) + ' → ' + syncValue(to);
    const syncTag = row => h('span', { className: 'sales-sync-tag', 'data-action': row.action }, syncAction[row.action]);

    function FeishuManualTest({ role, onBack }) {
      const [test, setTest] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      useEffect(() => {
        const request = new AbortController();
        dailyRequest(role, null, request.signal, 'feishu-manual-test').then(setTest).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        return () => request.abort();
      }, [role]);

      async function run(action) {
        setBusy(true);
        setError('');
        try {
          setTest(await dailyRequest(role, { action }));
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }

      const counts = value => [value.followed, value.phoneCustomers, value.followEvents];
      return h('section', { className: 'sales-daily', 'aria-label': '飞书手动联调' },
        h('div', { className: 'sales-sync-head' },
          h('div', null, h('h2', null, '飞书手动联调'), caption('仅同步合成测试记录。')),
          button('返回同步预览', { disabled: busy, onClick: onBack })),
        error && caption(error, { role: 'alert' }),
        test && h(Fragment, null,
          h('div', { className: 'sales-actions sales-sync-actions' },
            button(busy ? '处理中…' : '手动同步测试数据', {
              disabled: busy, className: 'sales-button sales-primary', onClick: () => void run('feishu-test-sync'),
            }),
            button('补录测试电话', { disabled: busy || test.phoneState === '已补录', onClick: () => void run('feishu-test-backfill') }),
            button('撤销测试补录', { disabled: busy || test.phoneState !== '已补录', onClick: () => void run('feishu-test-revoke') }),
            h('span', { className: 'sales-sync-tag', role: 'status' }, '测试电话' + test.phoneState)),
          caption(test.date + ' · ' + test.salesName + ' · ' + test.customerName),
          h('div', { className: 'sales-actions' },
            h('a', { href: test.destinations.daily, target: '_blank', rel: 'noreferrer' }, '打开飞书人员日报'),
            h('a', { href: test.destinations.focus, target: '_blank', rel: 'noreferrer' }, '打开飞书重点客户')),
          h('h2', null, '飞书读回回执'),
          test.receipts.length ? h('div', { className: 'sales-daily-table' },
            h('table', { 'aria-label': '飞书联调回执' },
              h('thead', null, h('tr', null, ...['电话状态', '有效跟进客户', '电话客户', '跟进记录', '飞书记录'].map(label =>
                h('th', { key: label, scope: 'col' }, label)))),
              h('tbody', null, ...test.receipts.map(receipt => h('tr', { key: receipt.at },
                h('th', { scope: 'row' }, receipt.phoneState),
                ...counts(receipt.counts).map((value, i) => h('td', { key: i }, value)),
                h('td', null, ...receipt.results.map(row => h('div', { key: row.table },
                  row.table + ' · ' + row.action + ' · ' + row.recordId))))))))
            : caption('尚未手动同步。')));
    }

    function DailySyncPreview({ role, testReady, onBack }) {
      const [plan, setPlan] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const [showManualTest, setShowManualTest] = useState(false);
      useEffect(() => {
        const request = new AbortController();
        dailyRequest(role, null, request.signal, 'feishu-preview').then(setPlan).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        return () => request.abort();
      }, [role]);

      async function changeMode(action) {
        setBusy(true);
        setError('');
        try {
          setPlan(await dailyRequest(role, { action }));
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }

      const rows = plan?.tables.flatMap(table => table.rows) || [];
      const receipt = plan?.receipt;
      if (showManualTest) return h(FeishuManualTest, { role, onBack: () => setShowManualTest(false) });
      return h('section', { className: 'sales-daily', 'aria-label': '飞书同步预览' },
        h('div', { className: 'sales-sync-head' },
          h('div', null, h('h2', null, '飞书同步预览'),
            caption('保存跟进、补录、分级、计划或交接后，自动填表并写入本机模拟表。')),
          h('div', { className: 'sales-actions' },
            testReady && button('飞书手动联调', { disabled: busy, onClick: () => setShowManualTest(true) }),
            button('返回日报', { disabled: busy, onClick: onBack }))),
        error && caption(error, { role: 'alert' }),
        !plan && !error && caption('正在生成填表预览…', { role: 'status' }),
        plan && h(Fragment, null,
          h('div', { className: 'sales-actions sales-sync-actions' },
            h('span', { className: 'sales-sync-tag', role: 'status' }, plan.auto ? '自动模拟上传已开启' : '自动模拟上传已暂停'),
            button(plan.auto ? '立即模拟上传' : '开启自动模拟上传', {
              className: 'sales-button sales-primary', disabled: busy, onClick: () => void changeMode('feishu-sim-start'),
            }),
            plan.auto && button('暂停自动上传', { disabled: busy, onClick: () => void changeMode('feishu-sim-stop') })),
          h('div', { className: 'sales-sync-legend', 'aria-label': '拟上传行数' },
            ...Object.entries(syncAction).map(([action, label]) => h('span', {
              key: action, className: 'sales-sync-tag', 'data-action': action,
            }, label + ' ' + rows.filter(row => row.action === action).length + ' 行'))),
          caption({ backfill: '对比基线为补录前的演练快照。', empty: '本机模拟表为空。', local: '对比基线为本机上次上传的结果。' }[plan.baseline]),
          receipt && h('details', { className: 'sales-sync-receipt', open: true },
            h('summary', null, '最近一次变更回执 · ' + when(receipt.at) + ' · ' + receipt.changes.length + ' 行'),
            receipt.changes.length ? h('ul', null, ...receipt.changes.map(row => h('li', { key: row.recordId },
              syncTag(row), ' ', h('strong', null, row.table + ' / ' + row.label), ' · ' + row.key,
              row.changes.length > 0 && h('div', { className: 'sales-muted' },
                row.changes.map(change => change.label + ' ' + syncChange(change.from, change.to)).join('；')))))
              : caption('本次上传没有字段变化。')),
          ...plan.tables.map(table => {
            const columns = Object.entries(table.columns);
            return h('section', { key: table.id },
              h('h2', null, table.title),
              h('div', { className: 'sales-daily-table sales-sync-table' },
                h('table', { 'aria-label': table.title + ' · 飞书字段' },
                  h('thead', null, h('tr', null, ...['拟操作', ...columns.map(([, label]) => label), '同步键'].map(label =>
                    h('th', { key: label, scope: 'col' }, label)))),
                  h('tbody', null, ...table.rows.map(row => h('tr', { key: row.key, id: row.recordId }, h('td', null, syncTag(row)),
                    ...columns.map(([field]) => {
                      const change = row.changes.find(item => item.field === field);
                      return h('td', { key: field, 'data-field': field, 'data-changed': Boolean(change) },
                        change ? syncChange(change.from, change.to) : syncValue(row.fields[field]));
                    }),
                    h('td', { 'data-field': 'key' }, row.key)))))),
              caption(table.id === 'daily' ? '同步键为统计日期与员工 ID。历史待办没有上传快照时留空。'
                : '同步键为客户 ID。S/A 客户和今日到期、逾期客户进入重点范围。'));
          })));
    }

    const conversationLabels = { effective: '有具体业务交流', insufficient: '提到业务，交流待证实', none: '未见具体业务交流' };

    function CommunicationReview({ item, date, role, onUpdate }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [reason, setReason] = useState(item.confirmation?.reason || '');
      async function run(action, decision) {
        setBusy(true);
        setError('');
        try {
          await dailyRequest(role, { action, id: item.id, date, version: item.version, decision, reason });
          onUpdate();
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      const draft = item.suggestion;
      return h('article', { className: 'sales-conversation-card', 'aria-label': item.name },
        h('div', { className: 'sales-grade-assessment-head' },
          h('div', { className: 'sales-person' }, h('strong', null, item.name), caption(item.owner.name)),
          h('span', { className: 'sales-sync-tag' }, item.confirmation
            ? item.confirmation.decision === 'effective' ? '已确认有效' : '已确认无有效沟通'
            : item.stale ? '需复核' : '待销售确认')),
        error && caption(error, { role: 'alert' }),
        draft ? h(Fragment, null,
          h('strong', null, 'AI 核对 · ' + conversationLabels[draft.status]),
          caption(draft.reason),
          evidenceList(draft.evidence, '沟通依据'))
          : h('div', { className: 'sales-actions' },
            caption(item.sourceCount + ' 条当天记录可核对'),
            button(busy ? '核对中…' : 'AI 核对', { disabled: busy, onClick: () => void run('communication-suggest') })),
        item.confirmation && caption(item.confirmation.byName + ' · ' + when(item.confirmation.at) +
          (item.confirmation.reason ? ' · ' + item.confirmation.reason : '')),
        draft && role === item.owner.id && h(Fragment, null,
          h('label', { className: 'sales-form' }, draft.status === 'effective' ? '补充说明（选填）' : '如确认为有效，补充当天的业务依据',
            h('input', { type: 'text', maxLength: 200, value: reason, onChange: event => setReason(event.target.value) })),
          h('div', { className: 'sales-actions' },
            button('确认有效', { disabled: busy, onClick: () => void run('communication-confirm', 'effective') }),
            button('确认无有效沟通', { disabled: busy, onClick: () => void run('communication-confirm', 'none') }))),
        draft && !item.confirmation && role !== item.owner.id && caption('由负责人确认后计入日报。'));
    }

    const appointmentLabels = { ready: '客户已同意具体时间', pending: '预约待确认', none: '未见预约' };

    function AppointmentReview({ item, date, role, onUpdate }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const draft = item.suggestion;
      const confirmed = item.confirmation;
      async function run(action) {
        setBusy(true);
        setError('');
        try {
          await dailyRequest(role, { action, id: item.id, date, version: item.version });
          onUpdate();
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      return h('article', { className: 'sales-conversation-card', 'aria-label': item.name },
        h('div', { className: 'sales-grade-assessment-head' },
          h('div', { className: 'sales-person' }, h('strong', null, item.name), caption(item.owner.name)),
          h('span', { className: 'sales-sync-tag' }, confirmed ? '已确认预约' : item.stale ? '需复核'
            : draft?.status === 'ready' ? '待负责人确认' : draft?.status === 'none' ? '未见预约' : '预约待确认')),
        error && caption(error, { role: 'alert' }),
        draft ? h(Fragment, null,
          h('strong', null, 'AI 核对 · ' + appointmentLabels[draft.status]),
          caption(draft.reason),
          draft.status === 'ready' && caption('预约时间 · ' + when(draft.scheduledAt + ':00+08:00')
            + '　客户同意 · ' + when(draft.acceptedAt)),
          evidenceList(draft.evidence, '预约依据'))
          : h('div', { className: 'sales-actions' },
            caption(item.sourceCount + ' 条当天记录可核对'),
            button(busy ? '核对中…' : 'AI 核对预约', { disabled: busy, onClick: () => void run('appointment-suggest') })),
        confirmed && caption(confirmed.byName + ' · ' + when(confirmed.at) + ' 确认'),
        draft?.status === 'ready' && !confirmed && (role === item.owner.id
          ? h('div', null, button('确认预约', { disabled: busy, onClick: () => void run('appointment-confirm') }))
          : caption('由负责人核对后确认。')));
    }

    const diagnosisLabels = { completed: '有诊断完成记录', scheduled: '仅预约或准备', unclear: '诊断完成待核实', none: '未见诊断记录' };

    function DiagnosisReview({ item, date, role, onUpdate }) {
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const draft = item.suggestion;
      const confirmed = item.confirmation;
      async function run(action) {
        setBusy(true);
        setError('');
        try {
          await dailyRequest(role, { action, id: item.id, date, version: item.version });
          onUpdate();
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      return h('article', { className: 'sales-conversation-card', 'aria-label': item.name },
        h('div', { className: 'sales-grade-assessment-head' },
          h('div', { className: 'sales-person' }, h('strong', null, item.name), caption(item.owner.name)),
          h('span', { className: 'sales-sync-tag' }, confirmed ? '已确认完成诊断' : item.stale ? '需复核'
            : draft?.status === 'completed' ? '待负责人确认' : diagnosisLabels[draft?.status] || '待核对')),
        error && caption(error, { role: 'alert' }),
        draft ? h(Fragment, null,
          h('strong', null, 'AI 核对 · ' + diagnosisLabels[draft.status]),
          caption(draft.reason),
          draft.completedOn && caption('实际完成日期 · ' + draft.completedOn),
          evidenceList(draft.evidence, '诊断完成依据'))
          : h('div', { className: 'sales-actions' },
            caption(item.sourceCount + ' 条当天记录可核对'),
            button(busy ? '核对中…' : 'AI 核对诊断', { disabled: busy, onClick: () => void run('diagnosis-suggest') })),
        confirmed && caption(confirmed.byName + ' · ' + when(confirmed.at) + ' 确认'),
        draft?.status === 'completed' && !confirmed && (role === item.owner.id
          ? h('div', null, button('确认完成诊断', { disabled: busy, onClick: () => void run('diagnosis-confirm') }))
          : caption('由负责人核对后确认。')));
    }

    const reviewedMetrics = {
      conversation: ['communicationConfirmed', 'communicationPending', '位待核'],
      booking: ['appointmentConfirmed', 'appointmentPending', '位待确认'],
      diagnosis: ['diagnosisConfirmed', 'diagnosisPending', '位待核'],
    };

    function CustomerMaster({ role, customers, initialId, onBack, onCustomer, readOnly }) {
      const [id, setId] = useState(() => customers.find(item => item.id === initialId)?.id ??
        [...customers].sort((a, b) => (Date.parse(b.lastChatAt) || 0) - (Date.parse(a.lastChatAt) || 0))[0]?.id ?? '');
      const [data, setData] = useState(null);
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
      async function upload() {
        setBusy(true);
        setError('');
        try {
          setData(await dailyRequest(role, { action: 'master-upload', id }));
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      const receipt = customer?.receipt;
      return h('section', { className: 'sales-daily', 'aria-label': '飞书客户主表' },
        h('div', { className: 'sales-sync-head' },
          h('h2', null, '飞书客户主表'),
          button('返回人员日报', { disabled: busy, onClick: onBack })),
        customers.length ? h('div', { className: 'sales-actions sales-master-actions' },
          h('label', null, '客户 ', h('select', { value: id, disabled: busy, onChange: event => {
            setData(null);
            setId(event.target.value);
          } }, ...customers.map(item => h('option', { key: item.id, value: item.id },
            item.name + (item.owner ? ' · ' + item.owner : ''))))),
          !readOnly && button(busy ? '正在上传…' : '手动上传飞书', { disabled: busy || !customer,
            className: 'sales-button sales-primary', onClick: () => void upload() }),
          customer && h('a', { href: receipt?.url || customer.url, target: '_blank', rel: 'noreferrer' },
            receipt ? '打开飞书记录' : '打开飞书客户主表')) : caption('暂无客户可上传'),
        error && h('div', { className: 'sales-actions' }, caption(error, { role: 'alert' }),
          !customer && button('重新读取', { onClick: () => setRevision(value => value + 1) })),
        receipt && h('p', { role: 'status', className: 'sales-master-receipt' },
          (receipt.created ? '已上传至新行' : '已更新飞书原行') + ' · ' + when(receipt.at)),
        id && !customer && !error && caption('正在读取客户…', { role: 'status' }),
        customer && h(Fragment, null,
          h('dl', { className: 'sales-facts sales-master-facts' },
            fact('当前进度', status(customer.stage)),
            fact('正式评级', gradeLabel(customer.grade)),
            fact('最新跟进', customer.latest || '暂无跟进'),
            fact('下一步', [customer.nextStep, customer.nextAt].filter(Boolean).join(' · ') || '待安排'),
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

    function DailyDashboard({ role, syncReady, testReady, masterCustomers, selectedId, onCustomer, readOnly }) {
      const [report, setReport] = useState(null);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      const [date, setDate] = useState(() => singaporeInput().slice(0, 10));
      const [uploading, setUploading] = useState(false);
      const [uploadFeedback, setUploadFeedback] = useState(null);
      const [syncOpen, setSyncOpen] = useState(window.location.hash === '#sales-feishu-sync');
      const [masterOpen, setMasterOpen] = useState(window.location.hash === '#sales-feishu-master');
      useEffect(() => {
        const onHashChange = () => {
          setSyncOpen(window.location.hash === '#sales-feishu-sync');
          setMasterOpen(window.location.hash === '#sales-feishu-master');
        };
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
      }, []);
      const showMaster = masterOpen && masterCustomers && role === 'manager';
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
      async function uploadDaily() {
        setUploading(true);
        setUploadFeedback(null);
        try {
          const { receipt } = await dailyRequest(role, { action: 'daily-upload', date });
          setUploadFeedback({ text: receipt.created ? '已上传到飞书' : '飞书日报原行已更新' });
          setRevision(value => value + 1);
        } catch (error) {
          setUploadFeedback({ text: error.message, error: true });
        } finally {
          setUploading(false);
        }
      }
      if (showMaster) {
        return h(CustomerMaster, { role, customers: masterCustomers, initialId: selectedId, onCustomer, readOnly,
          onBack: () => { window.location.hash = '#sales-daily'; } });
      }
      if (syncOpen && syncReady && role === 'manager') return h(DailySyncPreview, { role, testReady, onBack: () => {
        setSyncOpen(false);
        setRevision(value => value + 1);
      } });
      if (!report) return h('section', { className: 'sales-daily' }, caption(error || '正在读取人员日报…', { role: error ? 'alert' : 'status' }),
        error && button('返回今天', { onClick: () => {
          setDate(singaporeInput().slice(0, 10));
          setRevision(value => value + 1);
        } }));
      const max = Math.max(1, ...report.rows.map(row => row.wechatAdded));
      const activity = report.activity || [];
      const activityById = new Map(activity.map(row => [row.id, row]));
      const tile = (label, value, pending, pendingLabel = '待确认') => h('div', { className: 'sales-daily-kpi' },
        h('span', null, label), h('strong', null, value),
        h('small', { className: 'sales-kpi-meta', 'data-pending': Boolean(pending) },
          pending ? pending + ' 位' + pendingLabel : pending === undefined ? '企微实际添加' : value ? '已确认' : '暂无确认'));
      const cells = (row, withBar) => report.metrics.map(({ id, status }) => {
        const reviewed = reviewedMetrics[id];
        const value = id === 'wechatAdded'
          ? h('span', { className: 'sales-daily-meter' }, h('strong', null, row.wechatAdded),
            withBar && row.wechatAdded > 0 && h('i', { 'aria-hidden': true, style: { width: 42 * row.wechatAdded / max + 'px' } }))
          : reviewed
            ? h('span', { className: 'sales-conversation-count' }, h('strong', null, row[reviewed[0]]),
              row[reviewed[1]] > 0 && h('small', { className: 'sales-muted' }, row[reviewed[1]] + ' ' + reviewed[2]))
            : h('span', { className: 'sales-muted', 'aria-label': status }, '—');
        return h('td', { key: id }, value);
      });
      const showReceipts = readOnly || teamMode;
      return h('section', { className: 'sales-daily', 'aria-label': teamMode ? '我的日报' : '人员日报' },
        h('div', { className: 'sales-list-head' },
          h('div', { className: 'sales-actions' },
            h('label', null, '统计日期 ', h('input', { type: 'date', value: date, max: report.today, disabled: uploading, onChange: event => {
              if (event.target.value) { setUploadFeedback(null); setDate(event.target.value); }
            } })),
            date !== report.today && button('回到今天', { disabled: uploading, onClick: () => { setUploadFeedback(null); setDate(report.today); } })),
          h('div', { className: 'sales-actions' },
            button('刷新日报', { onClick: () => setRevision(value => value + 1) }),
            teamMode && role !== 'manager' && button(uploading ? '正在上传…' : '上传这天日报', {
              className: 'sales-button sales-primary', disabled: uploading, onClick: () => void uploadDaily(),
            }),
            masterCustomers && role === 'manager' && button('飞书客户主表', { onClick: () => { window.location.hash = '#sales-feishu-master'; } }),
            syncReady && role === 'manager' && button('飞书同步预览', { onClick: () => setSyncOpen(true) }))),
        uploadFeedback && caption(uploadFeedback.text, { role: uploadFeedback.error ? 'alert' : 'status' }),
        report.availableDates.length > 0 && h('div', { className: 'sales-actions sales-personnel-dates', 'aria-label': '有记录的日期' },
          h('span', { className: 'sales-muted' }, '有记录的日期'),
          ...report.availableDates.slice(0, 6).map(day => button(day, {
            key: day, className: 'sales-button sales-personnel-date', 'aria-pressed': day === date,
            disabled: uploading, onClick: () => { setUploadFeedback(null); setDate(day); },
          }))),
        h('div', { className: 'sales-daily-kpis' },
          tile('成功加微', report.totals.wechatAdded),
          tile('有效沟通', report.totals.communicationConfirmed, report.totals.communicationPending, '待核'),
          tile('预约', report.totals.appointmentConfirmed, report.totals.appointmentPending),
          tile('实际完成诊断', report.totals.diagnosisConfirmed, report.totals.diagnosisPending)),
        h('h2', null, '人员汇总'),
        h('div', { className: 'sales-daily-table sales-personnel-table' }, h('table', { 'aria-label': '人员日报' },
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, '销售'),
            ...report.metrics.map(metric => h('th', { key: metric.id, scope: 'col' }, metric.label, h('small', null, metric.status))),
            h('th', { scope: 'col' }, '跟进记录'), h('th', { scope: 'col' }, '电话客户'),
            showReceipts && h('th', { scope: 'col' }, '飞书上传'))),
          h('tbody', null, ...report.rows.map(row => {
            const activity = activityById.get(row.id);
            const receipt = activity?.receipt;
            return h('tr', { key: row.id },
              h('th', { scope: 'row' }, row.name), ...cells(row, true),
              h('td', null, activity?.followEvents ?? 0), h('td', null, activity?.phoneCustomers ?? 0),
              showReceipts && h('td', null, receipt
                ? h('a', { href: receipt.url, target: '_blank', rel: 'noreferrer' }, '已上传 · ' + when(receipt.at))
                : '待上传'));
          })),
          h('tfoot', null, h('tr', null, h('th', { scope: 'row' }, '合计'), ...cells(report.totals, false),
            h('td', null, activity.reduce((sum, item) => sum + item.followEvents, 0)),
            h('td', null, activity.reduce((sum, item) => sum + item.phoneCustomers, 0)),
            showReceipts && h('td', null, activity.filter(item => item.receipt).length + ' / ' + report.rows.length))))),
        caption('按客户负责人归属，同一天同一客户去重。统计日期使用新加坡时间。'),
        report.reviews.length > 0 && h('section', { 'aria-label': '沟通核对' },
          h('h2', null, '沟通核对'),
          ...report.reviews.map(item => h(CommunicationReview, {
            key: item.id, item, date, role, onUpdate: () => setRevision(value => value + 1),
          }))),
        report.appointments.length > 0 && h('section', { 'aria-label': '预约核对' },
          h('h2', null, '预约核对'),
          ...report.appointments.map(item => h(AppointmentReview, {
            key: item.id, item, date, role, onUpdate: () => setRevision(value => value + 1),
          }))),
        report.diagnoses.length > 0 && h('section', { 'aria-label': '诊断完成核对' },
          h('h2', null, '诊断完成核对'),
          ...report.diagnoses.map(item => h(DiagnosisReview, {
            key: item.id, item, date, role, onUpdate: () => setRevision(value => value + 1),
          }))),
        h('details', { className: 'sales-personnel-sources' }, h('summary', null, '查看统计口径和缺少的数据'),
          h('dl', null, ...report.metrics.map(metric => h(Fragment, { key: metric.id },
            h('dt', null, h('strong', null, metric.label)), h('dd', { className: 'sales-muted' }, metric.detail))))),
        date === report.today && h(Fragment, null, h('h2', null, '到期与逾期待办'),
          report.pending.length ? h('div', { className: 'sales-daily-pending' }, ...report.pending.map(item =>
            h('button', { key: item.id, type: 'button', className: 'sales-daily-todo', onClick: () => onCustomer(item.id) },
              h('span', { className: 'sales-daily-person' }, gradeLabel(item.grade), h('strong', null, item.name)),
              h('span', { className: 'sales-daily-step' }, item.nextStep),
              h('span', { className: 'sales-muted' }, item.owner + ' · ' + item.nextAt),
              h('span', { className: 'sales-status', 'data-stage': item.overdue ? '逾期' : '今日到期' }, item.overdue ? '逾期' : '今日到期'))))
            : caption('当前没有到期或逾期待办。')));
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
      }, [role, lead.id, lead.profile?.chatsUpdatedAt, lead.events]);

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
          suggestion.grade && h('div', { className: 'sales-actions' },
            button('采用建议', { onClick: () => onAdopt(suggestion) }),
            caption('填入下方等级，保存后生效。'))));
    }

    function DailyCustomerActions({ lead, agents, role, busy, onSubmit, gradingReady }) {
      const [chosenGrade, setChosenGrade] = useState(lead.grade || '');
      const [cReason, setCReason] = useState(lead.cReason || '');
      const [adoptedAt, setAdoptedAt] = useState('');
      const history = (lead.events || []).filter(event => event.type === 'grade');
      useEffect(() => {
        setChosenGrade(lead.grade || '');
        setCReason(lead.cReason || '');
        setAdoptedAt('');
      }, [lead.grade, lead.cReason, history[0]?.at]);
      const own = lead.owner?.id === role;
      if (!own && role !== 'manager') return null;
      const submit = (event, name) => onSubmit(event, name);
      const option = (value, label = value) => h('option', { key: value, value }, label);
      const label = (name, field) => h('label', null, name, field);
      const primary = text => button(text, { type: 'submit', disabled: busy, className: 'sales-button sales-primary' });
      return h('section', { className: 'sales-section sales-daily-customer', 'aria-label': '分级和下一步' },
        h('div', { className: 'sales-person' }, h('h3', null, '分级和下一步'), gradeLabel(lead.grade),
          lead.grade === 'C' && lead.cReason && caption(lead.cReason)),
        gradingReady && h(GradeAssessment, { lead, role, onAdopt(suggestion) {
          setChosenGrade(suggestion.grade);
          setCReason(suggestion.grade === 'C' ? suggestion.reason : '');
          setAdoptedAt(suggestion.at);
        } }),
        h('form', { className: 'sales-form', onSubmit: event => submit(event, 'plan') },
          adoptedAt && h('input', { name: 'adoptedAt', type: 'hidden', value: adoptedAt }),
          h('div', { className: 'sales-daily-plan' },
            label('客户分级', h('select', { name: 'grade', value: chosenGrade, onChange: event => {
              setChosenGrade(event.target.value);
              setAdoptedAt('');
            } },
              option('', '待分级'), ...['S', 'A', 'B', 'C'].map(item => option(item, item + ' 级')))),
            label('计划跟进日期', h('input', { name: 'nextAt', type: 'date', defaultValue: lead.nextAt || '' }))),
          label('下一步跟进', h('input', { name: 'nextStep', type: 'text', maxLength: 240, defaultValue: lead.nextStep || '' })),
          chosenGrade === 'C' && label('C 级原因', h('select', { name: 'cReason', value: cReason, onChange: event => {
            setCReason(event.target.value);
            setAdoptedAt('');
          } }, option('', '请选择原因'), option('待了解'), option('暂无意向'))),
          (chosenGrade !== (lead.grade || '') || adoptedAt || (chosenGrade === 'C' && cReason !== (lead.cReason || ''))) &&
            label('分级理由（选填）', h('input', { name: 'gradeReason', type: 'text', maxLength: 200 })),
          h('div', null, primary('保存分级和计划'))),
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
        role === 'manager' && lead.owner && h('details', { className: 'sales-daily-form-details' }, h('summary', null, '交接负责人'),
          h('form', { className: 'sales-form', onSubmit: event => submit(event, 'handoff') },
            label('新负责人', h('select', { key: lead.owner.id, name: 'owner', defaultValue: '', required: true },
              option('', '选择新负责人'), ...agents.filter(person => person.id !== lead.owner.id).map(person => option(person.id, person.name)))),
            h('div', null, primary('确认交接')))),
        h('details', { className: 'sales-daily-form-details' }, h('summary', null, '补录一条跟进'),
          h('form', { className: 'sales-form', onSubmit: event => submit(event, 'backfill') },
            role === 'manager' && label('实际跟进人', h('select', { name: 'employeeId', defaultValue: lead.owner?.id || '', required: true },
              option('', '选择实际跟进人'), ...agents.map(person => option(person.id, person.name)))),
            h('div', { className: 'sales-daily-plan' },
              label('实际发生时间（新加坡时间）', h('input', { name: 'occurredAt', type: 'datetime-local', defaultValue: singaporeInput(), required: true })),
              label('沟通渠道', h('select', { name: 'channel', defaultValue: '企微' }, ...['企微', '电话', '其他'].map(item => option(item))))),
            label('补录沟通结果', h('textarea', { name: 'note', maxLength: 500, required: true })),
            h('div', null, primary('保存补录')))));
    }

    function CustomerOverview({ lead, followups }) {
      const day = singaporeInput().slice(0, 10);
      const due = lead.nextAt && (lead.nextAt < day ? '逾期' : lead.nextAt === day ? '今日到期' : '已安排');
      const incoming = Number(lead.followStat?.incomingCount) || 0;
      const outgoing = Number(lead.followStat?.outgoingCount) || 0;
      const messages = incoming + outgoing;
      const archived = lead.profile?.chatCount ?? lead.profile?.chats?.length ?? 0;
      const activity = [lead.profile?.lastChatAt, lead.followStat?.lastOutgoingAt, ...followups.map(event => event.occurredAt || event.at)]
        .reduce((latest, time) => Math.max(latest, Date.parse(time) || 0), 0);
      return h('div', { className: 'sales-overview', 'aria-label': '客户进展' },
        h('section', { className: 'sales-next-card', 'aria-label': '下一步跟进' },
          h('div', { className: 'sales-next-title' }, h('span', { className: 'sales-overview-label' }, '下一步跟进'),
            due && status(due)),
          h('p', { className: 'sales-next-text' }, lead.nextStep || '待安排跟进'),
          lead.nextAt && h('time', { className: 'sales-muted', dateTime: lead.nextAt }, lead.nextAt)),
        h('section', { className: 'sales-activity-card', 'aria-label': '沟通概览' },
          h('span', { className: 'sales-overview-label' }, '沟通概览'),
          h('div', { className: 'sales-activity-numbers' },
            h('div', null, h('strong', null, archived), h('span', null, '归档聊天')),
            h('div', null, h('strong', null, followups.length), h('span', null, '跟进记录'))),
          messages > 0 && h('div', { className: 'sales-chat-strip', role: 'img',
            'aria-label': '企微消息分布，客户 ' + incoming + ' 条，销售 ' + outgoing + ' 条' },
            h('span', { style: { width: (incoming / messages) * 100 + '%' } }),
            h('span', { style: { width: (outgoing / messages) * 100 + '%' } })),
          messages > 0 && h('div', { className: 'sales-muted sales-chat-legend' },
            h('span', null, '客户 ' + incoming), h('span', null, '销售 ' + outgoing)),
          activity > 0 && caption('最近沟通 · ' + when(activity))));
    }

    function CustomerDetail({ lead, agents, dailyAgents, role, busy, onSubmit, onRevokeBackfill, gradingReady, onOpenPortrait, onOpenPhone,
      readOnly, onMasterUpload, masterReceipt }) {
      const [confirmBackfill, setConfirmBackfill] = useState('');
      if (!lead) return h('aside', { className: 'sales-side', 'aria-label': '客户详情' },
        h('h3', null, '客户详情'), caption('这里显示选中客资的详情和跟进记录。'));
      const assignable = !readOnly && !lead.owner && role === 'manager';
      const canFollow = !readOnly && lead.owner?.id === role;
      const events = lead.events || [];
      const followups = events.filter(event => event.type === 'follow' && !event.revokedAt);
      const note = (lead.note || '').trim();
      const showNote = note && !(lead.wecom && note === '企微新增测试客户，等待接待人记录首联。');
      const action = assignable ? h('form', { className: 'sales-submit', onSubmit: e => onSubmit(e, 'assign') },
        h('select', { name: 'owner', 'aria-label': '跟进人', defaultValue: '', required: true },
          h('option', { value: '' }, '选择跟进人'),
          ...agents.map(agent => h('option', { key: agent.id, value: agent.id }, agent.name))),
        button('确认分派', { type: 'submit', disabled: busy, className: 'sales-button sales-primary' }))
        : canFollow ? h('form', { className: 'sales-form', onSubmit: e => onSubmit(e, 'follow') },
          h('label', null, '沟通情况', h('textarea', {
            name: 'note', required: true, maxLength: 500, placeholder: '记录客户需求和下一步',
          })),
          h('div', { className: 'sales-submit' },
            teamMode ? h('label', null, '沟通渠道', h('select', { name: 'channel' },
              ...['企微', '电话', '其他'].map(channel => h('option', { key: channel }, channel))))
              : h('label', null, '下次跟进', h('input', { name: 'nextAt', type: 'date', defaultValue: lead.nextAt || '' })),
            button('保存跟进', { type: 'submit', disabled: busy, className: 'sales-button sales-primary' }))) : null;

      return h('aside', { className: 'sales-side', 'aria-label': '客户详情', id: 'sales-detail' },
        h('div', { className: 'sales-customer-header' },
          h('div', null,
            h('div', { className: 'sales-customer-name' }, h('h2', null, lead.name), gradeLabel(lead.grade), status(queueLabel(lead))),
            h('div', { className: 'sales-customer-meta' },
              caption([lead.owner?.name || '未分派', lead.source, lead.enteredAt && when(lead.enteredAt), lead.contact].filter(Boolean).join(' · ')))),
          onMasterUpload && h('div', { className: 'sales-actions' },
            button('手动上传飞书', { disabled: busy, onClick: onMasterUpload }),
            masterReceipt && h('a', { href: masterReceipt.url, target: '_blank', rel: 'noreferrer' },
              masterReceipt.created ? '已上传至飞书新行' : '已更新飞书原行'))),
        h(CustomerOverview, { lead, followups }),
        showNote && h('p', { className: 'sales-note' }, note),
        teamMode && canFollow && h('details', { className: 'sales-section sales-customer-disclosure' },
          h('summary', null, '调整客资状态'),
          h('form', { className: 'sales-submit', onSubmit: event => onSubmit(event, 'queue-status') },
            h('label', null, '客资状态', h('select', { name: 'queue', defaultValue: lead.queueOverride || 'auto', key: lead.queueOverride || 'auto' },
              h('option', { value: 'auto' }, '按实际首响识别'),
              h('option', { value: 'following' }, '跟进中'),
              h('option', { value: 'reactivate' }, '待二次激活'),
              h('option', { value: 'closed' }, '已结束'))),
            button('保存状态', { type: 'submit', disabled: busy }))),
        dailyAgents && h('details', { className: 'sales-section sales-customer-disclosure' },
          h('summary', null, '编辑分级和跟进计划'),
          h(DailyCustomerActions, { lead, agents: dailyAgents, role, busy, onSubmit, gradingReady })),
        onOpenPortrait && (lead.profile?.ai || lead.profile?.chats?.length || lead.events?.some(item => item.type === 'follow' && !item.revokedAt))
          ? h('section', { className: 'sales-section sales-person', 'aria-label': '画像入口' },
            h('span', null, '客户画像'), button('查看画像', { onClick: onOpenPortrait }))
          : null,
        onOpenPhone ? h('section', { className: 'sales-section sales-person', 'aria-label': '电话沟通' },
          h('span', null, '电话沟通'), button('导入电话录音', { onClick: onOpenPhone })) : null,
        Boolean(lead.profile?.chats?.length) && h('details', { className: 'sales-section sales-customer-disclosure' },
          h('summary', null, '聊天记录（' + lead.profile.chats.length + '）'),
          h('ol', { className: 'sales-events' }, lead.profile.chats.map((chat, i) =>
            h('li', { key: chat.at + ':' + i },
              h('div', { className: 'sales-event-head' },
                h('strong', null, chat.from),
                h('time', { dateTime: chat.at, className: 'sales-muted' }, when(chat.at))),
              h('p', null, chat.text))))),
        !teamMode && lead.wecom && h('section', { className: 'sales-section' },
          caption('飞书联调表 · ' + (lead.feishuSync || '待同步')),
          canFollow && lead.feishuSync !== '已同步' &&
            button('重试飞书同步', { disabled: busy, onClick: e => onSubmit(e, 'sync') })),
        action && h('details', { className: 'sales-section sales-customer-disclosure' },
          h('summary', null, assignable ? '分派给销售' : '记录跟进'), action),
        h('details', { className: 'sales-section sales-customer-disclosure' }, h('summary', null, '跟进与分级历史'),
          events.length ? h('ol', { className: 'sales-events' }, events.map((event, i) => {
            const backfill = event.type === 'follow' && event.recordedBy && event.id;
            const mayRevoke = dailyAgents && backfill && !event.revokedAt &&
              (role === 'manager' || (canFollow && event.recordedBy === role));
            return h('li', { key: event.id || event.at + ':' + i, 'data-revoked': Boolean(event.revokedAt) },
              h('div', { className: 'sales-event-head' },
                h('div', { className: 'sales-person' },
                  h('strong', null, event.actor + ' · ' + (event.channel || eventLabel[event.type] || '更新客资') + (backfill ? ' · 补录' : '')),
                  event.revokedAt && h('span', { className: 'sales-sync-tag' }, '已撤销')),
                h('time', { dateTime: event.at, className: 'sales-muted' }, when(event.at))),
              h('p', null, event.text),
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
            : caption('分派和沟通结果会显示在这里。')));
    }

    function NativeChatWorkspace({ leadId, role, cachedAt, initialTab }) {
      const mount = useRef(null);
      const [error, setError] = useState('');
      useEffect(() => {
        const node = mount.current;
        let disposed = false;
        let release;
        import(workspaceAssets + 'workspace.js').then(({ mountChatWorkspace }) => {
          if (!disposed) release = mountChatWorkspace(node, { actor: role, leadId, embedded: true, initialTab,
            chatEndpoint: teamMode ? teamApi + 'chat' : undefined });
        }).catch(() => {
          if (!disposed) setError('无法载入聊单分析，请刷新页面。');
        });
        return () => {
          disposed = true;
          release?.();
        };
      }, [leadId, role, cachedAt, initialTab]);
      return h('section', { className: 'sales-workspace-pane', id: 'sales-detail', 'aria-label': '聊单分析' },
        h('link', { rel: 'stylesheet', href: workspaceAssets + 'workspace.css' }),
        error ? caption(error, { role: 'alert' }) : null,
        h('div', { ref: mount }));
    }

    function DesktopWeComOnboarding({ onClose }) {
      const endpoint = '/sales/desktop/wecom-onboarding';
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [action, setAction] = useState('');
      const [source, setSource] = useState('');
      const [review, setReview] = useState(false);
      const [selected, setSelected] = useState([]);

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
        if (!action) return;
        let active = true;
        const timer = window.setInterval(() => {
          request().then(result => { if (active && result.stage) setState(result); }).catch(() => {});
        }, 1200);
        return () => { active = false; window.clearInterval(timer); };
      }, [action]);

      async function run(command, fields) {
        if (command !== 'cancel') setAction(command);
        setError('');
        try {
          const result = await request(command, fields);
          setState(result);
          setSource(result.selected || (result.sources.length === 1 ? result.sources[0].key : ''));
          setReview(false);
          setSelected([]);
        } catch (caught) {
          setError(caught.message);
        } finally {
          if (command !== 'cancel') setAction('');
        }
      }

      const sources = state?.sources ?? [];
      const candidate = sources.find(item => item.key === (source || state?.selected)) || (sources.length === 1 ? sources[0] : null);
      const receipt = state?.receipt;
      const unknown = candidate?.unknown ?? [];
      const sourcePending = sources.length > 0 && !receipt;
      const key = candidate?.key;
      const reading = Boolean(action) && ['read', 'select-directory', 'sync'].includes(action) &&
        (!state?.stage || state.stage === '正在读取本机记录');
      const step = reading ? 0 : action ? 2 : sourcePending ? 1 : state?.active || receipt ? 2 : 0;
      const steps = ['读取本机企微', '确认工作账号', '同步客户和聊天'];
      const hint = (value, props = {}) => h('p', { className: 'wecom-setup__hint', ...props }, value);
      const quiet = (value, onClick) => button(value, { className: 'wecom-setup__link', onClick });
      let title = '连接本机企业微信';
      let detail = '打开电脑上的企业微信，登录工作账号后，点击下方按钮读取。';
      let primary = ['读取本机企微', () => void run('read'), !state && !error];
      if (step === 1) {
        title = '确认工作账号';
        detail = '核对本机识别的账号。确认后，客户资料和单聊文字会同步到公司工作台。';
        primary = ['确认并开始同步', () => void run('confirm', { source: key }), !key];
      } else if (step === 2) {
        title = '企业微信已连接';
        detail = '可以同步最新聊天，或进入我的客户继续跟进。';
        primary = ['同步最新记录', () => void run('sync')];
        if (receipt && !state?.resumable) {
          title = '同步完成';
          detail = '本次同步结果如下，可到客户卡查看聊天。';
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
      if (action) {
        title = reading ? '正在读取本机企微' : '正在同步客户和聊天';
        detail = reading ? '读取完成后，请核对识别出的工作账号。' : '同步进度以公司工作台的回执为准。';
      }
      const metrics = receipt ? [
        ['新增客户', receipt.newCustomers], ['更新客户', receipt.updatedCustomers],
        ['新增消息', receipt.newMessages], ['已存在消息', receipt.existingMessages],
      ] : [];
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
              !error && !action && !state && h('p', { className: 'wecom-setup__notice', role: 'status' }, '正在检查接入状态…'),
              action && h('p', { className: 'wecom-setup__notice', role: 'status' },
                state?.stage || (reading ? '正在读取本机记录…' : '正在准备同步…')),
              !action && sourcePending && sources.length > 1 &&
                h('label', { className: 'wecom-setup__select' }, '选择工作账号',
                  h('select', { className: 'sales-button', value: source, onChange: event => setSource(event.target.value) },
                    h('option', { value: '' }, '请选择'),
                    ...sources.map(item => h('option', { value: item.key, key: item.key },
                      item.label + (item.lastAt ? ' · ' + when(item.lastAt) : ''))))),
              !action && sourcePending && candidate && h('div', { className: 'wecom-setup__account' },
                hint('本机识别'),
                h('strong', null, candidate.label),
                candidate.organization && h('small', null, candidate.organization),
                candidate.lastAt && h('small', null, '最近记录 ' + when(candidate.lastAt)),
                hint(candidate.customers + ' 位可识别客户' + (unknown.length ? '，' + unknown.length + ' 段会话待核对' : ''))),
              !action && !sourcePending && !receipt && state?.active && h('div', { className: 'wecom-setup__account' },
                hint('已关联的工作账号'), h('strong', null, state.active.label)),
              !action && receipt && !review && h(Fragment, null,
                h('dl', { className: 'wecom-setup__receipt', 'aria-label': '同步结果' },
                  ...metrics.map(([label, value]) => h('div', { className: 'wecom-setup__metric', key: label },
                    h('dt', null, label), h('dd', null, value)))),
                unknown.length > 0 && h('div', { className: 'wecom-setup__notice' },
                  hint(unknown.length + ' 段会话待识别，确认是外部客户后再同步。'),
                  quiet('批量核对待识别会话', () => setReview(true))),
                receipt.matchNeedsReview > 0 && hint('有同名历史客户需核对，系统已保留各自的客户卡。'),
                receipt.failures.length > 0 && h('div', { className: 'wecom-setup__notice', 'data-error': true },
                  h('p', null, receipt.failures.length + ' 个批次未同步成功'),
                  ...receipt.failures.slice(0, 3).map((item, index) => h('p', { key: index }, (item.customer || '该会话') + ' · ' + item.message)))),
              !action && review && h('div', { className: 'wecom-setup__review' },
                h('div', { className: 'wecom-setup__review-list' },
                  ...unknown.map(item => h('label', { key: item.conversation },
                    h('input', { type: 'checkbox', checked: selected.includes(item.conversation),
                      onChange: event => setSelected(current => event.target.checked ? [...current, item.conversation]
                        : current.filter(id => id !== item.conversation)) }), item.name || '未命名会话'))))),
            h('div', { className: 'wecom-setup__footer' },
              h('div', { className: 'sales-actions' },
                action ? quiet('停止后续操作', () => void run('cancel')) : review
                  ? quiet('返回同步结果', () => setReview(false))
                  : h(Fragment, null,
                    primary[0] !== '进入我的客户' && quiet('进入我的客户', onClose),
                    sourcePending && quiet('重新读取', () => void run('read')),
                    (state?.active || error || sourcePending) && quiet(state?.active ? '更换账号' : '选择本机来源',
                      () => void run('select-directory')),
                    receipt && !state.resumable && quiet('同步最新记录', () => void run('sync')))),
              !action && button(primary[0], { className: 'wecom-setup__primary', onClick: primary[1], disabled: primary[2] })))));
    }

    function SalesSetupPanel({ data, busy, feedback, onRefresh, onOpenChat, onClose }) {
      const contacts = (data.leads || []).filter(item => item.wecom);
      const desktop = new URLSearchParams(location.search).get('desktop') === '1';
      const [device, setDevice] = useState(null);
      const [deviceMessage, setDeviceMessage] = useState('');
      const [chooseDevicePath, setChooseDevicePath] = useState(false);
      const [choosingDevice, setChoosingDevice] = useState(false);
      const [collectingLocal, setCollectingLocal] = useState(false);
      const [localCollectionMessage, setLocalCollectionMessage] = useState('');
      const [syncingLocal, setSyncingLocal] = useState(false);
      const [connectionMessage, setConnectionMessage] = useState('');
      const [archiveMessage, setArchiveMessage] = useState('');
      const [checkingConnection, setCheckingConnection] = useState(false);
      const [selected, setSelected] = useState('');
      const [archiveStatus, setArchiveStatus] = useState('');
      const leadId = contacts.some(item => item.id === selected) ? selected : contacts[0]?.id || '';
      async function checkDevice(signal) {
        try {
          const response = await fetch('/sales/desktop/status', { signal });
          if (!response.ok) throw new Error();
          setDevice(await response.json());
        } catch {
          if (!signal?.aborted) setDeviceMessage('本机检测暂不可用，请在 Windows 开始菜单打开企业微信。');
        }
      }
      useEffect(() => {
        if (!desktop) return;
        const controller = new AbortController();
        void checkDevice(controller.signal);
        return () => controller.abort();
      }, [desktop]);
      async function launchWeCom() {
        setDeviceMessage('');
        try {
          const response = await fetch('/sales/desktop/open-wecom', { method: 'POST',
            headers: { 'content-type': 'application/json' }, body: '{}' });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error);
          setChooseDevicePath(false);
          setDeviceMessage('已打开企业微信。请登录自己的账号，完成后回来检测连接。');
          await checkDevice();
        } catch (error) {
          setChooseDevicePath(true);
          setDeviceMessage(error.message);
        }
      }
      async function selectDevicePath() {
        setChoosingDevice(true);
        setDeviceMessage('');
        try {
          const response = await fetch('/sales/desktop/select-wecom', { method: 'POST',
            headers: { 'content-type': 'application/json' }, body: '{}' });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error);
          if (result.installed) {
            setChooseDevicePath(false);
            await checkDevice();
            setDeviceMessage('已记住这台电脑的企微安装位置。可以点「打开企业微信」。');
          }
        } catch (error) { setDeviceMessage(error.message); }
        finally { setChoosingDevice(false); }
      }
      async function readSetupStatus(path, failure) {
        const response = await fetch(teamApi + path);
        checkSession(response);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || failure);
        return result;
      }

      async function collectLocal() {
        setCollectingLocal(true);
        setLocalCollectionMessage('');
        try {
          const response = await fetch('/sales/desktop/collect-wecom', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
          });
          checkSession(response);
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '本机采集未完成。');
          setLocalCollectionMessage('本机采集完成。选择客户后就可以同步这位客户的单聊。');
        } catch (error) {
          setLocalCollectionMessage(error.message);
        } finally {
          setCollectingLocal(false);
        }
      }

      async function syncLocal() {
        setSyncingLocal(true);
        setArchiveStatus('正在同步到 3083…');
        try {
          const response = await fetch('/sales/desktop/sync-wecom', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ leadId }),
          });
          checkSession(response);
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '3083 未确认同步。');
          setArchiveStatus('已同步「' + result.customer + '」。3083 已保存 ' + result.stored + ' 条本机聊天。');
        } catch (error) {
          setArchiveStatus(error.message);
        } finally {
          setSyncingLocal(false);
        }
      }

      async function checkConnection() {
        setConnectionMessage('');
        setArchiveMessage('');
        setCheckingConnection(true);
        try {
          if (desktop) void checkDevice();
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
            button(busy ? '正在刷新…' : '刷新客户', { disabled: busy, onClick: () => {
              onRefresh();
              if (desktop) void checkDevice();
            } }),
            button('进入工作台', { className: 'sales-button sales-primary', onClick: onClose }))),
        h('div', { className: 'sales-knowledge-grid' },
          h('section', null, h('h3', null, '飞书登录'),
            caption((data.person.feishuBound ? '已绑定飞书 · ' : '已登录工作台 · ') + data.person.name)),
          h('section', null, h('h3', null, '1. 登录本机企业微信'),
            desktop && caption(device?.running ? '已检测到企业微信正在运行。登录状态请在企微窗口核对。' :
              device?.installed ? '已找到企业微信，可以打开后登录。' :
              device ? '未自动找到企业微信。已经安装时，可选择安装位置。' : '正在检查本机客户端。'),
            desktop && button('打开企业微信', { onClick: () => void launchWeCom() }),
            desktop && (chooseDevicePath || device?.installed === false) &&
              h('div', { className: 'sales-actions' },
                button(choosingDevice ? '正在选择…' : '选择企微安装位置', {
                  disabled: choosingDevice, onClick: () => void selectDevicePath(),
                }),
                h('a', { href: 'https://work.weixin.qq.com/', target: '_blank', rel: 'noreferrer' }, '企微官网下载')),
            !desktop && h('a', { href: 'wxwork://', className: 'sales-button' }, '打开企业微信'),
            !desktop && caption('请登录自己的企微账号。如果没有弹出客户端，从电脑的开始菜单打开。'),
            deviceMessage && caption(deviceMessage, { role: 'status' })),
          h('section', null, h('h3', null, '2. 检测公司连接'),
            button(checkingConnection ? '正在检测…' : '我已登录，检测连接', { disabled: checkingConnection, onClick: () => void checkConnection() }),
            connectionMessage && caption(connectionMessage, { role: 'status' })),
          desktop && h('section', null, h('h3', null, '采集本机企微'),
            button(collectingLocal ? '正在采集本机企微…' : '采集本机企微', {
              disabled: collectingLocal, onClick: () => void collectLocal(),
            }),
            localCollectionMessage && caption(localCollectionMessage, { role: 'status' })),
          h('section', null, h('h3', null, desktop ? '选择客户并同步聊天' : '查看已同步聊天'),
            archiveMessage && caption(archiveMessage, { role: 'status' }),
            caption(contacts.length ? '已接入 ' + contacts.length + ' 位企微客户。请选择一位检查聊天。' : '当前账号暂无企微客户。'),
            leadId && h('label', null, '客户 ',
              h('select', { value: leadId, disabled: syncingLocal || archiveStatus === '正在检查…', onChange: event => {
                setSelected(event.target.value);
                setArchiveStatus('');
              } }, ...contacts.map(item => h('option', { key: item.id, value: item.id }, item.name)))),
            leadId && h('div', { className: 'sales-actions' },
              desktop && button(syncingLocal ? '正在同步…' : '同步所选客户的单聊文字', {
                disabled: collectingLocal || syncingLocal, onClick: () => void syncLocal(),
              }),
              button('检查已入库聊天', { onClick: () => void checkChat(), disabled: archiveStatus === '正在检查…' }),
              button('打开聊单分析', { onClick: () => onOpenChat(leadId) })),
            archiveStatus && caption(archiveStatus, { role: 'status' }),
            caption(desktop ? '已关联到客户的聊天会显示在客户卡。' : '采集请使用自己电脑上的 Harness。'))),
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
        fetch('/api/sales/knowledge', { signal: controller.signal }).then(async response => {
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '无法读取飞书知识库。');
          if (!controller.signal.aborted) setContent(result);
        }).catch(error => {
          if (!controller.signal.aborted) setError(error.message);
        });
        return () => controller.abort();
      }, [revision]);
      const link = (label, url) => h('a', { href: url, target: '_blank', rel: 'noreferrer' }, label);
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
        h('a', { href: loginUrl, target: '_blank', rel: 'noreferrer' }, '打开销售登录页'),
        error && caption(error, { role: 'alert' }),
        h('details', null, h('summary', null, teamFeishuReady ? '团队飞书扫码 · 已配置' : '团队飞书扫码 · 待配置'),
          caption('同事用公司的飞书身份扫码后直接进入工作台。工作台按账号显示名下客户。'),
          h('a', { href: 'https://open.feishu.cn/app', target: '_blank', rel: 'noreferrer' }, '打开飞书开发者后台'),
          h('form', { className: 'sales-actions', autoComplete: 'off', onSubmit: event => void configureTeamApp(event) },
            h('label', null, 'App ID ', h('input', { name: 'appId', autoComplete: 'off', maxLength: 68, required: true })),
            h('label', null, 'App Secret ', h('input', { name: 'appSecret', type: 'password', autoComplete: 'new-password', maxLength: 350, required: true })),
            button('验证并保存', { type: 'submit', disabled: busy })),
          teamAppSaved && caption('已保存团队应用，请让同事重新打开登录页扫码。', { role: 'status' })),
        people && h('form', { className: 'sales-actions', onSubmit: event => void saveOwner(event) },
          h('label', null, '团队老板账号 ', h('select', { name: 'ownerId', defaultValue: people.find(person => person.role === 'owner')?.id || '' },
            h('option', { value: '' }, '尚未指定'),
            ...people.filter(person => person.feishuBound).map(person => h('option', { key: person.id, value: person.id }, person.name)))),
          button('保存角色', { type: 'submit', disabled: busy || !teamFeishuReady })),
        people && people.map(person => h('div', { className: 'sales-actions', key: person.id },
          h('strong', null, person.name),
          caption(person.feishuBound
            ? (person.role === 'owner' ? '老板' : '销售') + ' · ' + person.feishuName
            : '等待首次公司飞书登录'))));
    }

    function SalesPanel({ view, navigate, initialData, onLogout }) {
      const isInbox = view === inbox;
      const [data, setData] = useState(initialData || null);
      const [localRole, setRole] = useState(
        managerReportHashes.includes(window.location.hash) ? 'manager' : preferredRole || 'manager');
      const role = teamMode ? (data.person.role === 'owner' ? 'manager' : data.person.id) : localRole;
      const [workMode, setWorkMode] = useState(window.location.hash === '#sales-workspace');
      const [showDaily, setShowDaily] = useState(reportHashes.includes(window.location.hash));
      const [showAccounts, setShowAccounts] = useState(false);
      const [showKnowledge, setShowKnowledge] = useState(false);
      const [showSetup, setShowSetup] = useState(() => teamMode &&
        (initialData.openConnectionGuide || (!initialData.desktopOnboarding && new URLSearchParams(window.location.search).get('setup') === '1')));
      useEffect(() => {
        const onHashChange = () => {
          if (reportHashes.includes(window.location.hash)) setShowDaily(true);
          if (!teamMode && managerReportHashes.includes(window.location.hash)) setRole('manager');
        };
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
      }, []);
      const [workspaceTab, setWorkspaceTab] = useState('portrait');
      const [search, setSearch] = useState('');
      const [queueFilter, setQueueFilter] = useState('current');
      const [assigned, setAssigned] = useState(false);
      const [selectedId, setSelectedId] = useState(preferredLeadId);
      const [busy, setBusy] = useState(false);
      const [feedback, setFeedback] = useState(null);
      const [masterReceipts, setMasterReceipts] = useState({});
      useEffect(() => {
        const openWorkspace = () => {
          if (window.location.hash === '#sales-workspace') setWorkMode(true);
        };
        window.addEventListener('hashchange', openWorkspace);
        return () => window.removeEventListener('hashchange', openWorkspace);
      }, []);
      useEffect(() => {
        if (teamMode) return;
        const controller = new AbortController();
        getLead(null, controller.signal).then(result => {
          if (controller.signal.aborted) return;
          setData(result);
          if (!result.demo) setRole('manager');
        }).catch(error => {
          if (!controller.signal.aborted) setFeedback({ text: error.message, error: true });
        });
        return () => controller.abort();
      }, [isInbox]);

      const leads = data?.demo ? data.leads : (data?.leads || []).filter(item => item.id !== 'DEMO-001' && !item.feishuPilot);
      const agents = data?.agents || [];
      // 「待分派」入口已停用：企微客资在导入时就归属接待员工，不存在无主队列。
      // 主管在「我的客户」看团队全量，销售看自己的；assign API 仍保留作兜底。
      const visible = leads.filter(item => isInbox
        ? role === 'manager' && (assigned ? !!item.owner : !item.owner)
        : role === 'manager' || item.owner?.id === role);
      const queueCounts = { current: 0, first: 0, following: 0, reactivate: 0, closed: 0 };
      for (const item of visible) {
        if (Object.hasOwn(queueCounts, item.queueStatus) && item.queueStatus !== 'current') queueCounts[item.queueStatus]++;
        if (inCurrentQueue(item)) queueCounts.current++;
      }
      const filtered = isInbox ? visible : visible.filter(item =>
        queueFilter === 'current' ? inCurrentQueue(item) : item.queueStatus === queueFilter);
      const query = search.trim().toLocaleLowerCase();
      const displayed = query ? filtered.filter(item => [item.name, item.owner?.name, item.source]
        .some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(query))) : filtered;
      const lead = displayed.find(item => item.id === selectedId) ?? displayed[0];
      const showWorkspace = !isInbox && workMode && Boolean(lead && data?.chatWorkspaceReady);

      function switchRole(next) {
        preferredRole = next;
        setRole(next);
        setFeedback(null);
        const target = mine;
        if (target !== view) navigate(target);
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
          if (['plan', 'handoff', 'backfill', 'revoke-backfill', 'queue-status'].includes(action) || (teamMode && action === 'follow')) {
            const result = await dailyRequest(role, { ...fields, action, id: lead?.id });
            setData(current => ({ ...current, leads: current.leads.map(item => item.id === result.lead.id ? result.lead : item) }));
            const text = {
              plan: '分级和计划已保存。', handoff: '交接已保存，待办归新负责人。',
              backfill: '补录已保存，日报按实际发生时间更新。',
              follow: '跟进已保存。',
              'queue-status': '客资状态已保存为「' + queueLabel(result.lead) + '」。',
              'revoke-backfill': teamMode ? '补录已撤销，日报已更新。' : '补录已撤销，日报和同步预览已更新。',
            }[action];
            setFeedback({ text: text + (!teamMode && result.simulatedSyncFailed ? ' 模拟上传失败，可在同步预览重试。' : '') });
            return;
          }
          const payload = { ...fields, action, actor: role, id: lead?.id };
          const result = lead?.wecom && (action === 'follow' || action === 'sync')
            ? await feishuPilot(payload, '/api/sales/wecom-follow')
            : lead?.feishuPilot && action === 'assign'
              ? await feishuPilot(payload) : await getLead(payload);
          setData(current => result.lead.wecom || result.lead.feishuPilot && action === 'assign'
            ? result : { ...result, leads: [...(current?.leads || []).filter(item => item.wecom), ...result.leads],
              agents: current?.agents || result.agents });
          preferredLeadId = result.lead.id;
          setSelectedId(preferredLeadId);
          if (action === 'assign') switchRole(result.lead.owner.id);
          if (action === 'reset') {
            setAssigned(false);
            switchRole('manager');
          }
          if (action === 'follow') setFeedback({ text: result.lead.wecom
            ? '跟进已保存。飞书联调表 · ' + result.lead.feishuSync
            : '跟进已保存。' + (result.simulatedSyncFailed ? ' 模拟上传失败，可在同步预览重试。' : '') });
          if (action === 'sync') setFeedback({ text: '飞书联调表 · ' + result.lead.feishuSync });
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        } finally {
          setBusy(false);
        }
      }

      function submit(event, action) {
        event.preventDefault();
        const fields = action === 'sync' ? {} : Object.fromEntries(new FormData(event.currentTarget));
        void commit(action, fields);
      }

      // 一键更新：触发企微本地采集，把归档的聊天记录合并进各客资
      async function chatSync() {
        if (busy) return;
        setBusy(true);
        setFeedback({ text: teamMode ? '正在读取已入库的客户…' : '正在采集企微本地记录，可能需要半分钟…' });
        try {
          const result = await getLead(teamMode ? null : { action: 'chat-sync' });
          setData(result);
          if (teamMode) {
            setFeedback({ text: '已刷新客户列表。' });
            return;
          }
          const info = result.chatSync || {};
          setFeedback({ text: '已更新 ' + (info.matched ?? 0) + ' 个客户 · '
            + (info.chatTotal ?? 0) + ' 条消息（归档共 ' + (info.messages ?? 0) + ' 条）' });
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        } finally {
          setBusy(false);
        }
      }

      const canViewDaily = role === 'manager' || data?.dailyAgents?.some(person => person.id === role);
      const title = showSetup ? '首次接入' : showDaily ? (teamMode ? '我的日报' : '人员日报') : isInbox ? (assigned ? '已分派客资' : '待分派')
        : role === 'manager' ? '团队客户' : '我的客户';
      return h('div', { className: 'sales-native' },
        h('style', null, styles),
        h('header', { className: 'sales-head' },
          h('div', null, h('p', { className: 'sales-label' }, '销售工作台'),
            h('h1', null, title)),
          h('div', { className: 'sales-actions' },
            data?.demo ? h('label', null, '工作视角', h('select', {
              'aria-label': '工作视角', value: role, disabled: busy || !data, onChange: e => switchRole(e.target.value),
            }, h('option', { value: 'manager' }, '老板'),
              ...agents.map(agent => h('option', { key: agent.id, value: agent.id }, agent.name)))) :
              h('span', null, teamMode ?
                (role === 'manager' ? '老板 · ' : '') + data.person.name : '老板视角'),
            data?.salesAccountsReady && !showAccounts && button('销售账号', { onClick: () => { setShowKnowledge(false); setShowAccounts(true); } }),
            data?.salesAccountsReady && !showKnowledge && button('飞书知识库', { onClick: () => { setShowAccounts(false); setShowKnowledge(true); } }),
            !isInbox && h('div', { className: 'sales-view-mode', 'aria-label': '客户工作区' },
              h('button', { type: 'button', 'aria-pressed': !showSetup && !showDaily && !workMode,
                onClick: () => { setShowSetup(false); setShowDaily(false); setWorkMode(false); } }, '客户详情'),
              h('button', { type: 'button', 'aria-pressed': !showSetup && !showDaily && workMode, disabled: !data?.chatWorkspaceReady,
                onClick: () => { setShowSetup(false); setShowDaily(false); setWorkMode(true); } }, '聊单分析'),
              h('button', { type: 'button', 'aria-pressed': !showSetup && showDaily, disabled: !data,
                onClick: () => { setShowSetup(false); setShowDaily(true); } }, '今日日报')),
            data?.demo && button('重置演练', { disabled: busy, onClick: () => {
              if (window.confirm('重置演练客资和演练跟进记录？')) void commit('reset');
            } }),
            !data?.demo && button(busy ? '更新中…' : teamMode ? '刷新客户' : '更新聊天记录', {
              disabled: busy || !data, onClick: () => { void chatSync(); },
            }),
            teamMode && button(initialData?.desktopOnboarding ? '同步企微' : '接入检查',
              { 'aria-pressed': showSetup, onClick: () => { setFeedback(null); setShowSetup(true); } }),
            teamMode && button('退出', { disabled: busy, onClick: onLogout }))),
        showSetup && initialData?.desktopOnboarding ? h(DesktopWeComOnboarding, { onClose: async () => {
          await chatSync();
          setShowSetup(false);
          setShowDaily(false);
          setWorkMode(false);
        } }) :
        showSetup ? h(SalesSetupPanel, { data, busy, feedback, onRefresh: () => void chatSync(),
          onOpenChat: id => {
            const target = leads.find(item => item.id === id);
            setSelectedId(id);
            setQueueFilter(target && !inCurrentQueue(target) ? target.queueStatus : 'current');
            setSearch('');
            setShowSetup(false);
            setShowDaily(false);
            setWorkMode(true);
          },
          onClose: () => { setFeedback(null); setShowSetup(false); setShowDaily(false); setWorkMode(false); } }) :
        showAccounts ? h(SalesAccountsPanel, { onClose: () => setShowAccounts(false) }) :
        showKnowledge ? h(SalesKnowledgePanel, { onClose: () => setShowKnowledge(false) }) :
        showDaily ? (canViewDaily ? h(DailyDashboard, {
          role, syncReady: data?.demo && Array.isArray(data?.dailyAgents), testReady: data?.manualFeishuTestReady,
          masterCustomers: data?.masterCustomers, selectedId,
          readOnly: role === 'manager' && !data?.demo,
          onCustomer(id) {
            preferredLeadId = id;
            setSelectedId(id);
            const target = leads.find(item => item.id === id);
            setQueueFilter(target && !inCurrentQueue(target) ? target.queueStatus : 'current');
            setSearch('');
            setShowDaily(false);
            setWorkMode(false);
            if (window.location.hash === '#sales-feishu-master') window.location.hash = '#sales-mine';
          },
        }) : h('section', { className: 'sales-daily' }, caption('当前身份没有人员日报。'))) : h('div', { className: 'sales-grid', 'data-workspace': showWorkspace },
          h('section', { className: 'sales-list', 'aria-label': '客资列表' },
            h('div', { className: 'sales-list-head' },
              h('h3', null, '客资列表'),
              isInbox && role === 'manager' && leads.some(item => item.owner)
                ? button(assigned ? '查看待分派' : '查看已分派', { onClick: () => { setAssigned(!assigned); } })
                : caption(displayed.length + ' 条客资')),
            !isInbox && h('input', { className: 'sales-search', type: 'search', 'aria-label': '搜索客户或负责人',
              placeholder: '搜索客户或负责人', value: search, onChange: event => setSearch(event.target.value) }),
            !isInbox && h('div', { className: 'sales-queue-filters', role: 'group', 'aria-label': '客资状态筛选' },
              ...Object.entries(queueLabels).map(([key, label]) => button(
                h(Fragment, null, label, h('small', null, queueCounts[key])),
                { key, className: 'sales-button sales-queue-filter', 'aria-pressed': queueFilter === key,
                  disabled: busy, onClick: () => { setQueueFilter(key); setFeedback(null); } },
              ))),
            h('div', { className: 'sales-queue' },
              displayed.length ? displayed.map(item => h('button', {
                key: item.id, className: 'sales-row', type: 'button', 'aria-pressed': item.id === lead?.id, onClick: e => {
                  preferredLeadId = item.id;
                  setSelectedId(item.id);
                  if (e.currentTarget.closest('.sales-native').clientWidth <= 700) {
                    requestAnimationFrame(() => document.getElementById('sales-detail')?.scrollIntoView({ block: 'nearest' }));
                  }
                },
              }, h('span', { className: 'sales-customer-avatar', 'aria-hidden': true }, [...(item.name || '客')][0]),
                h('span', null, h('strong', { title: item.name }, item.name),
                h('span', { className: 'sales-muted' }, [item.contact || item.source, item.owner?.name || '未分派'].join(' · '))),
                h('span', { className: 'sales-row-tags' }, item.grade && gradeLabel(item.grade), status(queueLabel(item)))))
                : caption(data ? (query ? '当前状态下没有找到符合条件的客户。' : isInbox ? '当前没有可查看的待分派客资。' : '暂无「' + queueLabels[queueFilter] + '」客户。')
                  : (feedback?.error ? '读取失败，请刷新后重试。' : '正在读取客资…'), { className: 'sales-muted sales-empty' })),
            feedback && caption(feedback.text, {
              role: feedback.error ? 'alert' : 'status', className: 'sales-muted sales-feedback', 'data-error': feedback.error,
            })),
          showWorkspace ? h(NativeChatWorkspace, { key: lead.id + ':' + role, leadId: lead.id, role, cachedAt: lead.profile?.chatsUpdatedAt, initialTab: workspaceTab })
            : h(CustomerDetail, { key: lead?.id, lead, agents, role, busy, onSubmit: submit,
              onRevokeBackfill: eventId => void commit('revoke-backfill', { eventId }),
              dailyAgents: data?.demo || teamMode ? data.dailyAgents : null, readOnly: role === 'manager' && !data?.demo,
              gradingReady: data?.gradeSuggestionReady,
              onMasterUpload: teamMode && role !== 'manager' && lead ? () => void commit('master-upload') : null,
              masterReceipt: teamMode && lead ? masterReceipts[lead.id] : null,
              onOpenPortrait: data?.chatWorkspaceReady ? () => { setWorkspaceTab('portrait'); setWorkMode(true); } : null,
              onOpenPhone: !teamMode && data?.chatWorkspaceReady ? () => { setWorkspaceTab('phone'); setWorkMode(true); } : null })));
    }

    function FeishuPreview({ navigate }) {
      const [importing, setImporting] = useState(false);
      const [importError, setImportError] = useState('');
      const [state, setState] = useState({ loading: true });
      const [revision, refresh] = useState(0);
      useEffect(() => {
        const controller = new AbortController();
        fetch('/api/sales/feishu-preview', { signal: controller.signal }).then(async response => {
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || '读取飞书失败，请重试。');
          if (!controller.signal.aborted) setState({ data });
        }).catch(error => {
          if (!controller.signal.aborted) setState({ error: error.message });
        });
        return () => controller.abort();
      }, [revision]);

      const columns = ['客户称呼', '进线来源', '进入时间', '负责人', '跟进状态', '下次跟进时间'];
      const cell = (value, column) => {
        if (!value) return '—';
        if (column === 2 || column === 5) {
          return Number.isFinite(Date.parse(value)) ? when(value) : value;
        }
        return column === 4 ? status(value) : value;
      };
      const data = state.data;

      async function importPilot() {
        setImporting(true);
        setImportError('');
        try {
          const result = await feishuPilot({ action: 'import' });
          preferredRole = result.lead.owner?.id || 'manager';
          preferredLeadId = result.lead.id;
          navigate(result.lead.owner ? mine : inbox);
        } catch (error) {
          setImportError(error.message);
        } finally {
          setImporting(false);
        }
      }

      return h('div', { className: 'sales-native' },
        h('style', null, styles),
        h('header', { className: 'sales-head' },
          h('div', null, h('p', { className: 'sales-label' }, '销售工作台 · 只读预览'), h('h1', null, '飞书客资')),
          h('div', { className: 'sales-actions' },
            data && h('a', { className: 'sales-button', href: data.url, target: '_blank', rel: 'noreferrer' }, '打开飞书原表'),
            data && button(importing ? '正在导入…' : '导入演练客户（模拟）', {
              disabled: importing, onClick: importPilot, className: 'sales-button sales-primary',
            }),
            button('刷新', { disabled: state.loading, onClick: () => {
              setState({ loading: true });
              refresh(value => value + 1);
            } }))),
        h('section', { className: 'sales-preview', 'aria-label': '飞书客资明细' },
          data && h('div', { className: 'sales-list-head' },
            h('h3', null, '客资流转明细 · 模拟'),
            caption((data.hasMore ? '当前显示 ' : '') + data.rows.length + ' 条 · 读取于 ' + when(data.readAt))),
          importError && caption(importError, { role: 'alert', className: 'sales-muted sales-feedback', 'data-error': true }),
          state.loading && caption('正在读取飞书表格…', { role: 'status' }),
          state.error && caption(state.error, { role: 'alert', className: 'sales-muted sales-feedback', 'data-error': true }),
          data && h('div', { className: 'sales-queue sales-preview-scroll' },
            h('table', null,
              h('thead', null, h('tr', null, columns.map(label => h('th', { scope: 'col', key: label }, label)))),
              h('tbody', null, data.rows.map((row, i) => h('tr', { key: i },
                row.map((value, j) => h('td', { key: j }, cell(value, j))))))))));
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
        } catch { /* 状态条读不到不影响主流程 */ }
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
            intervalSec: result.intervalSec ?? 120,
            egressIp: result.egressIp || '',
            path: result.path || '',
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
            intervalSec: Number(form.intervalSec) || 120,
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
      } catch { /* 隐私模式下读不到就用默认位置 */ }
      return { x: Math.max(16, window.innerWidth - OVL_W - 24), y: 72 };
    }

    function readOvlOpen() {
      try {
        const raw = window.localStorage.getItem(OVL_OPEN);
        if (raw === '0') return false;
        if (raw === '1') return true;
      } catch { /* ignore */ }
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
        try { window.localStorage.setItem(OVL_POS, JSON.stringify(pos)); } catch { /* ignore */ }
      }, [pos]);
      useEffect(() => {
        try { window.localStorage.setItem(OVL_OPEN, open ? '1' : '0'); } catch { /* ignore */ }
      }, [open]);

      const onPointerDown = event => {
        if (event.button !== 0) return;
        moved.current = false;
        drag.current = { dx: event.clientX - pos.x, dy: event.clientY - pos.y };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* ignore */ }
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

    function TeamSalesPanel({ view, navigate }) {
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
      if (mode === 'preview') return h(SalesPanel, { view, navigate });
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
          // 「待分派」侧栏入口已停用，旧书签 #sales 落到「我的客户」。
          if (window.location.hash === '#sales') navigate(mine);
          if (window.location.hash === '#sales-feishu') navigate(feishu);
          if (window.location.hash === '#sales-mine') navigate(mine);
          if (window.location.hash === '#sales-workspace') navigate(mine);
          if (reportHashes.includes(window.location.hash)) navigate(mine);
          if (window.location.hash === '#sales-archive') navigate(archive);
          if (window.location.hash === '#sales-conn') navigate(conn);
          if (!window.location.hash && new URLSearchParams(window.location.search).has('sales-entry')) navigate(mine);
        };

        ctx.slots.inject('main', () => {
          const unregister = [ctx.slots.register({ name: 'main', key: mine },
            () => h(TeamSalesPanel, { view: mine, navigate }))];
          unregister.push(ctx.slots.register({ name: 'main', key: feishu }, () => h(FeishuPreview, { navigate })));
          unregister.push(ctx.slots.register({ name: 'main', key: archive }, () => h(ArchivePanel, {})));
          unregister.push(ctx.slots.register({ name: 'main', key: conn }, () => h(ConnPanel, {})));
          ready = true;
          queueMicrotask(activateLink);
          return () => { ready = false; unregister.forEach(dispose => dispose()); };
        });
        ctx.slots.inject('sidebar.panellist', () => {
          const removeMine = ctx.slots.register({
            name: 'sidebar.panellist', id: mine, order: 0, label: () => '我的客户',
          }, peopleIcon);
          const removeFeishu = ctx.slots.register({
            name: 'sidebar.panellist', id: feishu, order: 1, label: () => '飞书客资',
          }, tableIcon);
          const removeArchive = ctx.slots.register({
            name: 'sidebar.panellist', id: archive, order: 2, label: () => '企微归档',
          }, archiveIcon);
          // 「连接状态」不再占侧栏：设置页「企微 / WeCom」已有完整状态块 + 一键连接。
          // 想看链路细节去那里，销售侧栏只留三个真干活的入口。
          const removeConn = () => {};
          return () => { removeConn(); removeArchive(); removeFeishu(); removeMine(); };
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


