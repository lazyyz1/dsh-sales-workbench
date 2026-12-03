    const styles = `
.wp-root {
  --line:rgba(15,23,42,.08);
  --green:#16a34a;
  --ink:#17251c;
  --muted:#59665e;
  display:grid;
  grid-template-columns:202px minmax(0,1fr);
  min-height:100dvh;
  color:var(--ink);
  background:#f7f8fa;
  font:14px/1.55 Inter,"Segoe UI","Microsoft YaHei",sans-serif;
  font-variant-numeric:tabular-nums;
  color-scheme:light;
}

.wp-root *,.wp-dialog * {
  box-sizing:border-box;
}

.wp-root h1,.wp-root h2,.wp-root h3,.wp-root p,.wp-root dl,.wp-root dd {
  margin:0;
}

.wp-root h1 {
  font-size:clamp(24px,3vw,34px);
  line-height:1.2;
  letter-spacing:-.045em;
}

.wp-root h2 {
  font-size:17px;
  letter-spacing:-.025em;
}

.wp-root h3 {
  font-size:15px;
}

.wp-root a {
  color:#10743a;
  text-decoration:underline;
  text-underline-offset:3px;
}

.wp-root button,.wp-root input,.wp-root select,.wp-root textarea {
  font:inherit;
  color:inherit;
}

.wp-root button,.wp-root select,.wp-root input:not([type=checkbox]),.wp-root textarea {
  border:1px solid #d8e0da;
  border-radius:8px;
  background:#fff;
  padding:7px 11px;
  min-height:36px;
}

.wp-root button,.wp-root select {
  cursor:pointer;
}

.wp-root button {
  font-weight:550;
  white-space:nowrap;
}

.wp-root button:hover:not(:disabled) {
  background:#eff8f1;
  border-color:#acd6b7;
}

.wp-root button:disabled {
  opacity:.55;
  cursor:wait;
}

.wp-root :focus-visible {
  outline:3px solid #15964e;
  outline-offset:2px;
}

.wp-root input[type=checkbox] {
  accent-color:var(--green);
  width:16px;
  height:16px;
}

.wp-root textarea {
  width:100%;
  min-height:100px;
  resize:vertical;
}

.wp-root button.wp-primary {
  background:#168843;
  color:#fff;
  border-color:#168843;
}

.wp-root button.wp-primary:hover:not(:disabled) {
  background:#107138;
}

.wp-nav {
  background:white;
  border-right:1px solid var(--line);
  padding:26px 14px;
  display:flex;
  flex-direction:column;
  gap:5px;
}

.wp-brand {
  display:flex;
  align-items:center;
  gap:10px;
  font-weight:720;
  font-size:18px;
  letter-spacing:-.04em;
  padding:0 9px 26px;
}

.wp-brand-mark {
  background:#16a34a;
  color:white;
  border-radius:10px;
  display:grid;
  place-items:center;
  width:34px;
  height:34px;
}

.wp-nav button {
  display:flex;
  align-items:center;
  gap:12px;
  text-align:left;
  width:100%;
  background:transparent;
  border:0;
  color:#506057;
  padding:10px 14px;
  font-weight:500;
}

.wp-nav button[aria-current=page] {
  background:#ecfdf5;
  color:#117a3a;
  font-weight:650;
}

.wp-nav .wp-identity {
  margin-top:auto;
  padding:28px 12px 0;
  color:var(--muted);
  font-size:13px;
}

.wp-nav button[data-settings=true] {
  margin-top:18px;
  border-top:1px solid var(--line);
  border-radius:0;
}

.wp-main {
  margin:0 auto;
  width:100%;
  max-width:1520px;
  min-width:0;
  padding:32px clamp(18px,3.2vw,52px) 48px;
}

.wp-top,.wp-row,.wp-card-head,.wp-check,.wp-segments,.wp-privacy {
  display:flex;
  align-items:center;
  gap:10px;
  flex-wrap:wrap;
}

.wp-top,.wp-card-head {
  justify-content:space-between;
}

.wp-top {
  margin-bottom:25px;
}

.wp-top time,.wp-muted,.wp-field>span {
  color:var(--muted);
  font-size:12px;
}

.wp-top time {
  display:block;
  margin-bottom:6px;
  letter-spacing:.04em;
}

.wp-stack {
  display:grid;
  align-content:start;
  gap:16px;
  min-width:0;
}

.wp-card,.wp-panel {
  border:1px solid rgba(15,23,42,.08);
  border-radius:14px;
  background:#ffffff;
  padding:clamp(15px,2vw,25px);
  min-width:0;
}

.wp-card-head {
  margin-bottom:16px;
}

.wp-card-head:only-child {
  margin:0;
}

.wp-summary {
  border-radius:9px;
  background:#ecfdf5;
  color:#165e37;
  padding:13px 15px;
  margin-bottom:18px;
}

.wp-privacy {
  font-size:12px;
  color:#23653d;
}

.wp-kpis {
  display:flex;
  flex-wrap:wrap;
  gap:18px 0;
}

.wp-kpis>div {
  flex:1;
  min-width:110px;
  padding:0 16px;
  border-left:1px solid var(--line);
}

.wp-kpis>div:first-child {
  padding-left:0;
  border:0;
}

.wp-kpis dt {
  font-size:12px;
  color:var(--muted);
}

.wp-kpis dd {
  font-size:clamp(21px,2vw,30px);
  font-weight:650;
  letter-spacing:-.045em;
}

.wp-scroll {
  max-width:100%;
  overflow:auto;
}

.wp-heat {
  width:100%;
  min-width:745px;
  border-spacing:3px 5px;
  table-layout:fixed;
}

.wp-heat th {
  font-size:10px;
  font-weight:500;
  color:var(--muted);
  white-space:nowrap;
}

.wp-heat th:first-child {
  width:74px;
  text-align:left;
}

.wp-heat td {
  text-align:center;
  border-radius:4px;
  height:29px;
  font:600 11px/1.2 Inter,sans-serif;
}

.wp-devices,.wp-board,.wp-templates,.wp-split {
  display:grid;
  gap:12px;
}

.wp-devices {
  grid-template-columns:repeat(auto-fit,minmax(min(265px,100%),1fr));
}

.wp-device,.wp-task,.wp-lane,.wp-note {
  border:1px solid var(--line);
  border-radius:10px;
  padding:14px;
}

.wp-device .wp-card-head {
  margin-bottom:10px;
}

.wp-display {
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:8px;
  padding:10px 0;
  border-bottom:1px solid var(--line);
}

.wp-display:last-child {
  border:0;
}

.wp-check {
  gap:6px;
  font-size:13px;
}

.wp-pill {
  font-size:11px;
  padding:3px 8px;
  border-radius:99px;
  background:#f0f3f1;
  color:#4c5b52;
  display:inline-flex;
  white-space:nowrap;
}

.wp-pill[data-tone=ok],.wp-pill[data-tone=customer] {
  color:#126431;
  background:#dcfce7;
}

.wp-pill[data-tone=communication] {
  color:#245888;
  background:#e6f2ff;
}

.wp-pill[data-tone=editing] {
  color:#63468e;
  background:#f0eafa;
}

.wp-pill[data-tone=writing] {
  color:#7c512a;
  background:#fbefdd;
}

.wp-pill[data-tone=development] {
  color:#264d72;
  background:#e8eff8;
}

.wp-pill[data-tone=research] {
  color:#286862;
  background:#e5f4f2;
}

.wp-pill[data-tone=high] {
  color:#a13730;
  background:#fcebe8;
}

.wp-segments {
  gap:2px;
  padding:3px;
  background:#edf1ee;
  border-radius:10px;
}

.wp-segments button {
  border:0;
  background:transparent;
  min-height:29px;
  padding:4px 10px;
  font-size:13px;
}

.wp-segments button[aria-pressed=true] {
  background:#fff;
  color:#166638;
  box-shadow:0 1px 3px #142d1817;
}

.wp-field {
  display:grid;
  gap:5px;
  min-width:0;
}

.wp-field input,.wp-field select {
  max-width:100%;
}

.wp-dialog {
  border:1px solid var(--line);
  border-radius:14px;
  width:min(500px,94vw);
  max-height:88dvh;
  overflow:auto;
  padding:24px;
  color:var(--ink);
  box-shadow:0 16px 80px #142d1826;
}

.wp-dialog::backdrop {
  background:#14241a55;
}

.wp-drawer {
  margin:0 0 0 auto;
  height:100dvh;
  max-height:100dvh;
  border-radius:14px 0 0 14px;
}

.wp-dialog .wp-stack {
  gap:14px;
}

.wp-notice,.wp-error,.wp-empty {
  padding:12px 15px;
  border-radius:8px;
  font-size:13px;
}

.wp-notice,.wp-empty {
  background:#f1f6f2;
  color:#47614f;
}

.wp-error {
  background:#fff1ed;
  color:#982f20;
}

.wp-error>* {
  margin-right:8px;
}

.wp-table {
  width:100%;
  border-collapse:collapse;
}

.wp-table th,.wp-table td {
  text-align:left;
  padding:11px 9px;
  border-bottom:1px solid var(--line);
  vertical-align:middle;
}

.wp-table th {
  font-size:12px;
  color:var(--muted);
  white-space:nowrap;
}

.wp-table tr:last-child td {
  border:0;
}

.wp-timeline {
  list-style:none;
  margin:0;
  padding:0 0 0 12px;
}

.wp-timeline li {
  position:relative;
  padding:0 0 16px 22px;
  border-left:1px solid #a9d9b8;
}

.wp-timeline li:last-child {
  padding-bottom:0;
}

.wp-timeline li:before {
  content:'';
  position:absolute;
  left:-5px;
  top:19px;
  width:9px;
  height:9px;
  border-radius:50%;
  background:var(--green);
  outline:3px solid #ecfdf5;
}

.wp-note p,.wp-task p {
  margin:8px 0;
  white-space:pre-wrap;
  overflow-wrap:anywhere;
}

.wp-note time {
  font-weight:650;
}

.wp-board,.wp-templates {
  grid-template-columns:repeat(3,minmax(0,1fr));
}

.wp-lane {
  background:#f6f8f6;
}

.wp-task {
  background:#fff;
  display:grid;
  gap:7px;
}

.wp-task h3 {
  overflow-wrap:anywhere;
}

.wp-task-group {
  display:grid;
  gap:8px;
}

.wp-task-group h3 {
  margin:10px 0 2px;
}

.wp-split {
  grid-template-columns:minmax(0,1.45fr) minmax(250px,.85fr);
  align-items:start;
}

.wp-templates button {
  display:grid;
  align-content:start;
  gap:6px;
  text-align:left;
  white-space:normal;
  min-height:107px;
  padding:12px;
}

.wp-templates button[aria-pressed=true] {
  border-color:#16a34a;
  background:#ecfdf5;
}

.wp-templates small {
  color:var(--muted);
  font-size:11px;
  font-weight:400;
}

.wp-outline {
  padding-left:24px;
}

.wp-outline li {
  padding:6px 0;
}

.wp-editor {
  min-height:260px!important;
  font-family:ui-monospace,monospace!important;
}

.wp-year {
  display:grid;
  grid-template-rows:repeat(7,12px);
  grid-auto-flow:column;
  grid-auto-columns:12px;
  gap:4px;
  width:max-content;
}

.wp-year span {
  border-radius:3px;
}

.wp-bars {
  display:grid;
  gap:10px;
}

.wp-bar {
  display:grid;
  grid-template-columns:minmax(100px,.65fr) 2fr 50px;
  align-items:center;
  gap:12px;
}

.wp-bar-track {
  background:#eff5f0;
  height:12px;
  border-radius:3px;
  overflow:hidden;
}

.wp-bar-track i {
  display:block;
  height:100%;
  background:#22a658;
}

.wp-chart {
  display:flex;
  align-items:center;
  justify-content:center;
  gap:30px;
  flex-wrap:wrap;
}

.wp-legend {
  display:grid;
  gap:5px;
}

.wp-legend i {
  display:inline-block;
  width:10px;
  height:10px;
  border-radius:3px;
  margin-right:6px;
}

.wp-text {
  white-space:pre-wrap;
  overflow-wrap:anywhere;
}

@media(max-width:1000px) {
  .wp-root {
    grid-template-columns:164px minmax(0,1fr);
  }
  .wp-split {
    grid-template-columns:1fr;
  }
  .wp-board {
    grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr));
  }
}

@media(max-width:700px) {
  .wp-root {
    display:block;
  }
  .wp-nav {
    padding:10px;
    flex-direction:row;
    align-items:center;
    overflow-x:auto;
    gap:3px;
    border-right:0;
    border-bottom:1px solid var(--line);
  }
  .wp-nav button {
    width:auto;
    flex:none;
    min-height:44px;
    padding:8px;
  }
  .wp-nav .wp-brand {
    padding:0 5px;
  }
  .wp-nav .wp-brand-name,.wp-nav .wp-identity,.wp-nav button svg {
    display:none;
  }
  .wp-nav button[data-settings=true] {
    margin:0;
    border:0;
  }
  .wp-main {
    padding:20px 12px 40px;
  }
  .wp-top {
    gap:12px;
    margin-bottom:16px;
  }
  .wp-templates {
    grid-template-columns:repeat(2,minmax(0,1fr));
  }
  .wp-kpis>div {
    min-width:80px;
    padding:0 8px;
  }
  .wp-root button {
    min-height:40px;
  }
  .wp-board {
    grid-template-columns:1fr;
  }
}

.wp-template-check {
  display:inline-grid;
  place-items:center;
  width:18px;
  height:18px;
  border-radius:50%;
  background:#16a34a;
  color:#fff;
  font-size:12px;
}
`;
