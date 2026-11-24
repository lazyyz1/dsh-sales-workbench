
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
      .sales-native .sales-sync-tag { display: inline-block; padding: 2px 7px; border-radius: 5px; background: var(--hover); color: var(--muted); font-size: 11px; font-weight: 620; white-space: nowrap; }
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
      .sales-native .sales-claims { margin: 10px 0; padding: 9px; border: 1px solid var(--line); border-radius: 7px; }
      .sales-native .sales-claims summary { cursor: pointer; font-weight: 600; }
      .sales-native .sales-claim { display: grid; gap: 6px; padding: 10px 0 4px; border-top: 1px solid var(--soft-line); margin-top: 8px; }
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
      .sales-native .sales-status[data-stage="初次跟进"] { color: #986019; background: color-mix(in srgb, #c8894c 14%, var(--paper)); }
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
      .wecom-setup__choices { display: grid; gap: 8px; max-height: 260px; overflow: auto; }
      .wecom-setup__choice { display: flex; align-items: flex-start; gap: 10px; cursor: pointer; }
      .wecom-setup__choice:has(:checked) { border-color: #abc4fc; background: var(--setup-blue-soft); }
      .wecom-setup__choice input { margin: 4px 0 0; accent-color: var(--setup-blue); }
      .wecom-setup__choice span { display: grid; gap: 4px; min-width: 0; }
      .wecom-setup__identify { justify-self: start; }
      .wecom-setup__identity-form { display: grid; gap: 8px; }
      .wecom-setup__identity-form label { display: grid; gap: 4px; }
      .wecom-setup__identity-form input { width: 100%; min-width: 0; text-align: left; }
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
        .sales-native .sales-head, .sales-native .sales-list, .sales-native .sales-side { padding: 16px; }
      }
    `;
