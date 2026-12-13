    // Keep transport activity separate from customer outcomes and task completion.
    function ReadStatus({ text, retry, error, compact = false }) {
      return h('div',{ className:'ds-read' + (compact ? ' compact' : '') + (error ? ' failed' : ''),
        role:error ? 'alert' : 'status','aria-busy':!error },
        h('div',{className:'ds-read-title'}, !error && h('i',{className:'ds-spinner','aria-hidden':true}),
          h('span',null,error || text),
          error && retry && quietButton('重试',{onClick:retry})),
        !compact && !error && h('div',{className:'ds-lines','aria-hidden':true},h('i'),h('i'),h('i')));
    }

    function ReadCount({ title, value, total }) {
      if (!Number.isSafeInteger(total) || total <= 0 || !Number.isSafeInteger(value) || value < 0 || value > total) return null;
      return h('div',{className:'ds-count',role:'status'},h('span',null,title),
        h('progress',{max:total,value,'aria-label':title}),h('span',null,value + ' / ' + total));
    }

    function syncClock(stamp) {
      const value = stamp ? new Date(stamp) : null;
      return value && Number.isFinite(value.getTime()) ?
        value.toLocaleTimeString('zh-CN',{hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit',timeZone:'Asia/Shanghai'}) : '';
    }

    function DeskSync({ activity, onRefresh }) {
      const { loading,failed,stamp } = activity;
      const at = syncClock(stamp);
      const label = failed ? '更新未完成' : loading ? loading : at ? '计划更新 ' + at : '正在读取计划';
      return h('span',{className:'desk ds-sync',role:'status'},
        visButton(label,onRefresh,failed ? 'plain orange' : 'plain quiet',loading ? '' : 'refresh',{
          disabled:!!loading,'aria-label':label + '，刷新数据',
          title:failed || '上次读取个人计划的时间，点击刷新数据',
        }),loading && h('i',{className:'ds-spinner','aria-hidden':true}));
    }

    const progressStyles = `
      .sales-native .ds-read { display:grid; width:100%; min-width:0; gap:17px; padding:20px 16px; font-size:13px; color:var(--muted); align-content:start; }
      .sales-native .ds-read.compact { padding:4px 0; font-size:12px; }
      .sales-native .ds-read.failed { color:var(--red); }
      .sales-native .ds-read-title,.sales-native .ds-count { display:flex; align-items:center; gap:8px; overflow-wrap:anywhere; }
      .sales-native .ds-read .ds-spinner { color:var(--blue); }
      .sales-native .ds-lines { display:grid; gap:12px; max-width:640px; }
      .sales-native .ds-lines i { height:13px; border-radius:6px; background:var(--line); }
      .sales-native .ds-lines i:nth-child(2) { width:83%; }
      .sales-native .ds-lines i:nth-child(3) { width:62%; }
      .sales-native .ds-count { font-size:12px; color:var(--muted); font-variant-numeric:tabular-nums; }
      .sales-native .ds-count progress { accent-color:var(--blue); width:80px; height:6px; min-width:0; border:0; }
      .sales-native .ds-count progress { border-radius:8px; overflow:hidden; background:var(--track); }
      .sales-native .ds-count progress::-webkit-progress-bar { background:var(--track); }
      .sales-native .ds-count progress::-webkit-progress-value { background:var(--blue); border-radius:8px; }
      .sales-visual .ds-sync { align-items:center; gap:4px; font-variant-numeric:tabular-nums; }
      .sales-visual .ds-sync button { font-size:11.5px; padding:0 3px; }
      .sales-visual .ds-sync svg { height:13px; width:13px; }
      .sales-visual .v-people[aria-busy=true] { cursor:progress; }
      .sales-visual .v-people[aria-busy=true] .person { opacity:.7; }
      .sales-visual .ds-empty { display:grid; width:100%; grid-column:2/-1; align-content:center; padding:0 12%; gap:10px; }
      .sales-visual .ds-empty>.ds-read { max-width:520px; margin:auto; }
      .sales-visual .ds-queue-note { font-size:12px; color:var(--muted); padding:6px 0; }
      @media(min-width:1020px){ .sales-visual .ds-sync { display:inline-flex; } }
      @media(max-width:1019px){ .sales-visual .ds-sync { display:none; } }
    `;
