    // Match the six fields in the portrait. This counts available context,
    // never a predicted conversion score or a claim about model inputs.
    function coachContext(data, card) {
      const values = { ...data?.profile };
      if (!Object.hasOwn(values,'org') && card) values.org = visName(card).organization;
      const fields = ['city','org','need','worry','buyer','preference'];
      const filled = fields.map(key => !!String(values[key] ?? '').trim());
      const recent = (data?.interactionDays || []).slice().reverse().find(day => day?.customer?.excerpt)?.customer;
      return { filled, count:filled.filter(Boolean).length, recent, values };
    }

    function CoachContext({ data, card, onLocate, onProfile, error }) {
      const { filled, count, recent, values } = coachContext(data,card);
      const fact = (label,value,icon) => value && h('div',{className:'cx-fact'},
        h('span',null,visIcon(icon),label),h('span',{title:value},value));
      return h('section',{className:'cx-context','aria-label':'当前客户重点'},
        h('div',{className:'line'},h('h2',{className:'row'},visIcon('user'),'客户重点'),
          visButton(h(Fragment,null,h('span',{className:'micro6','aria-hidden':true},
            ...filled.map((done,i) => h('i',{key:i,className:done ? '' : 'blank'}))),
            '画像 ' + (data ? count : '—') + '/6',visIcon('chevron-right')),
            onProfile,'txt cx-data',null,{title:'查看画像与计划，数字表示已有内容的字段数'})),
        recent && h('button',{className:'cx-quote',type:'button',
          onClick:() => onLocate(recent),title:'定位客户最近的沟通记录'},
          visIcon('quote'),h('span',null,recent.excerpt),visIcon('arrow-right')),
        fact('需求',values.need,'list-check'),fact('顾虑',values.worry,'alert-circle'),
        !recent && !values.need && !values.worry && h('small',null,
          error ? '画像暂未更新，可补充聊天后再提问。' : data ? '还缺少客户需求，试试「破冰五问」。' : '正在读取客户信息…'));
    }

    // A step may advance only when the SSE stream actually reaches it.
    function coachPhase(a) {
      if (!a) return -1;
      if (a.status === 'done') return 3;
      if (a.drafts?.length || a.section === 'approach') return 2;
      if (a.section === 'diagnosis' || a.meta) return 1;
      return 0;
    }
    function CoachProgress({answer,onStop}) {
      const step = coachPhase(answer), failed = answer.status === 'error';
      const done = step === 3;
      return h('div',{className:'cx-progress','data-failed':failed},
        h('div',{className:'line'},
          h('strong',{className:'row ' + (done ? 'good' : failed ? 'orange' : 'blue'),role:'status'},
            done ? visIcon('circle-check') : failed ? visIcon('alert-circle') : h('i',{className:'ds-spinner'}),
            done ? '已生成建议' : failed ? (answer.error?.code === 'PAGE_LEFT' ? '已停止' : '生成未完成') :
              ['正在读取客户信息','正在分析沟通重点','正在整理建议与草稿'][step]),
          done && answer.meta?.preset && h('small',null,coachPresetLabel(answer.meta.preset)),
          !done && !failed && visButton('停止',onStop,'txt')),
        h('div',{className:'cx-flow','aria-label':'生成进度'},
          ...['读取资料','分析需求','生成建议'].map((label,i) =>
            h('span',{key:i,className:i < step ? 'past' : i === step ? 'now' : '',
              'aria-current':i === step ? 'step' : undefined},label))));
    }

    function CoachResult({answer,onNextStep,onViewPlan,data}) {
      const [choice,choose] = useState(0);
      const [receipt,setReceipt] = useState(null);
      const booked = receipt && (data?.items?.find(item => item.id === receipt.id) || receipt);
      const knowledge = answer.meta?.knowledge || [], status = answer.meta?.knowledgeStatus;
      const drafts = answer.drafts.filter(item => item.text.trim());
      const selected = drafts[choice] || drafts[0];
      const next = answer.text.approach?.trim(), diagnosis = answer.text.diagnosis?.trim();
      const blocked = coachDraftNeedsPriceCheck({text:next});
      if (answer.mediaRevision && data?.mediaRevision && answer.mediaRevision !== data.mediaRevision) {
        return h('div',{className:'cx-error',role:'status'},
          h('strong',null,'沟通材料已更新'),
          h('p',null,'上一版草稿已收起，请根据最新记录重新生成。'),
          booked && visButton('查看已保存的计划',onViewPlan,'txt','calendar-check'));
      }
      return h(Fragment,null,
        selected ? h('div',{className:'cx-replies'},
          drafts.length > 1 && h('div',{className:'cx-options',role:'group','aria-label':'切换回复草稿'},
            ...drafts.map((d,i) => visButton('草稿 ' + (i+1),() => choose(i),'',null,{
              key:i,'aria-pressed':selected === d,title:coachDraftNeedsPriceCheck(d) ? '待核价' : d.text.slice(0,45) }))),
          h(DraftCard,{key:selected.id + ':' + choice,title:'回复草稿',text:selected.text,
            priceBlocked:coachDraftNeedsPriceCheck(selected),refs:selected.refs,knowledge,redline:selected.redline}))
          : h('small',{role:'status'},'本次没有可用的回复草稿，可调整问题重新生成。'),
        next && h('article',{className:'cx-advice'},h('h3',{className:'row'},visIcon('calendar-check'),'下一步'),
          h('p',{className:'sales-v2-text'},next),
          blocked ? h('small',{className:'orange'},'建议涉及未核实价格，请先核价。')
            : booked ? h('div',{className:'cx-saved',role:'status'},
              h('strong',{className:'row good'},visIcon('circle-check'),
                booked.state === 'cancel' ? '计划已取消' : booked.state === 'done' ? '计划已完成' : '已转为内部计划'),
              h('p',null,booked.title),
              h('div',{className:'line'},h('small',null,planTime(booked,data?.serverNow)),
                visButton('查看计划',onViewPlan,'txt','arrow-right')))
            : onNextStep && visButton('转为内部计划',() => onNextStep(next,setReceipt),'cx-next','calendar-plus')),
        diagnosis && h('article',{className:'cx-advice'},h('h3',{className:'row'},visIcon('list-check'),'判断依据'),
          h('p',{className:'sales-v2-text'},diagnosis)),
        answer.meta?.invalidatedReason && h('small',{className:'cx-hint'},visIcon('info-circle'),
          '沟通材料已变化，之前的对话不再沿用，本次已按最新资料回答。'),
        answer.meta?.missingCalls > 0 && h('small',{className:'cx-hint'},visIcon('info-circle'),
          '有 '+answer.meta.missingCalls+' 次通话缺少完整转写，涉及约定请先核实。'),
        (status !== 'matched' || answer.meta?.evidenceCoverage === 'partial') &&
          h('small',{className:'cx-hint'},visIcon('info-circle'),
            [answer.meta?.evidenceCoverage === 'partial' && '沟通记录可能不完整',
              status === 'partial' ? '仅参考了部分资料' : status !== 'matched' && '暂无已匹配的知识库依据'].filter(Boolean).join('，') + '，请核对后使用。'));
    }

    const coachStyles = `
      .sales-native .ds-spinner { width: 13px; height: 13px; display: inline-block; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; flex: none; animation: dsh-turn .8s linear infinite; }
      @keyframes dsh-turn { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion:reduce) { .sales-native .ds-spinner { animation:none; } }
      .coach-v, .coach-v .cx-form, .coach-v .cx-results, .coach-v .cx-replies, .coach-v .cx-progress { display:grid; grid-template-columns:minmax(0,1fr); gap: 11px; align-content:start; }
      .coach-v { padding: 1px 1px 8px; font-size: 13px; gap: 14px; }
      .coach-v .cx-context { background: var(--blue-soft); border:1px solid var(--blue-stroke); padding: 10px 12px 12px; border-radius: 12px; display:grid; gap: 9px; }
      .coach-v h2 svg, .coach-v h3 svg, .coach-v .cx-quote svg, .coach-v .cx-scenes svg { color: var(--focus); }
      .coach-v .cx-data { font-size: 12px; gap: 5px; padding-right: 0; }
      .coach-v .cx-data .micro6 { gap:2px; margin-right: 2px; }
      .coach-v .cx-data .micro6 i { width: 5px; height: 11px; }
      .coach-v .cx-quote { display:flex; text-align:left; align-items:flex-start; background: var(--surface); white-space:normal; gap: 6px; padding:9px; border:1px solid var(--blue-stroke); border-radius:8px; color:var(--ink); font-size:13px; line-height:1.65; }
      .coach-v .cx-quote span, .coach-v .cx-fact>span+span { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere; flex:1; }
      .coach-v .cx-quote svg { margin-top:3px; }
      .coach-v .cx-fact { display:flex; align-items:baseline; gap:12px; font-size:12px; line-height:1.65; }
      .coach-v .cx-fact>span:first-child { display:flex; gap:5px; align-items:center; color:var(--quiet); }
      .coach-v .cx-fact svg, .coach-v .cx-data svg { width:14px; height:14px; }
      .coach-v .cx-scenes { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:7px; }
      .coach-v .cx-scenes button { min-height:39px; justify-content:flex-start; gap:7px; padding:8px; font-size:12.5px; border-radius:8px; white-space:normal; text-align:left; }
      .coach-v .cx-scenes button[aria-pressed=true], .coach-v .cx-options button[aria-pressed=true] { border-color:var(--blue); background:var(--blue-soft); color:var(--focus); font-weight:600; }
      .coach-v .cx-box { display:grid; gap:4px; padding:10px; border:1px solid var(--line-strong); border-radius:10px; box-shadow:0 2px 4px #16243a08; }
      .coach-v .cx-box:focus-within { border-color:var(--blue); box-shadow:0 0 0 3px var(--blue-soft); }
      .sales-visual .coach-v textarea { width:100%; background:var(--surface); color:var(--ink); border:1px solid var(--line); border-radius:8px; font:inherit; padding:9px; line-height:1.6; resize:vertical; min-height:60px; }
      .sales-visual .coach-v .cx-box textarea { padding:0; border:0; outline:none; resize:none; }
      .coach-v .cx-box .txt { padding:0; font-size:12px; }
      .coach-v .cx-paste { color:var(--quiet); font-size:12px; }
      .coach-v summary { cursor:pointer; padding:2px 0; }
      .coach-v summary+textarea { margin-top:5px; }
      .coach-v .cx-send { font-size:14px; min-height:38px; border-radius:9px; }
      .coach-v .cx-hint { display:flex; align-items:flex-start; justify-content:center; gap:5px; color:var(--quiet); font-size:12px; line-height:1.55; }
      .coach-v .cx-hint svg { width:14px; height:14px; margin-top:2px; }
      .coach-v .cx-progress { padding: 4px 1px; }
      .coach-v .cx-flow { display:flex; align-items:baseline; font-size:11.5px; color:var(--muted); gap:5px; }
      .coach-v .cx-flow span { text-align:center; flex:1; }
      .coach-v .cx-flow span:before { content:''; display:block; height:4px; margin-bottom:6px; background:var(--line); border-radius:4px; }
      .coach-v .cx-flow .now:before { background:var(--blue); }
      .coach-v .cx-flow .past:before { background:var(--green); }
      .coach-v .cx-progress[data-failed=true] .now:before { background:var(--warn); }
      .coach-v .cx-options { display:flex; gap:6px; overflow:auto; }
      .coach-v .cx-options button { min-height:26px; font-size:12px; flex:1 0 auto; }
      .coach-v .sales-v2-draft { background:var(--blue-soft); border:1px solid var(--blue-stroke); border-radius:11px; padding:12px; gap:9px; }
      .coach-v .sales-v2-draft-head { align-items:center; flex-wrap:wrap; }
      .coach-v .sales-v2-draft-head button { background:var(--cta-bg); color:var(--cta-fg); border-color:transparent; padding:4px 13px; font-size:12px; }
      .coach-v .sales-v2-text { color:var(--ink); font-size:13px; line-height:1.72; overflow-wrap:anywhere; }
      .coach-v .sales-v2-draft .sales-v2-text { font-size:14px; }
      .coach-v .cx-advice { display:grid; gap:7px; padding: 6px 2px; }
      .coach-v .cx-next { color:var(--focus); border-color:var(--blue-stroke); min-height:34px; }
      .coach-v .cx-saved { display:grid; gap:6px; padding:10px; border-radius:8px; background:var(--green-soft); border:1px solid var(--green-stroke); overflow-wrap:anywhere; }
      .coach-v .cx-revise, .coach-v .cx-advice + .cx-advice { border-top:1px solid var(--line); padding-top:12px; }
      .coach-v .cx-error { display:grid; gap:9px; padding:12px; border:1px solid var(--orange-stroke); color:var(--warn); background:var(--orange-soft); border-radius:10px; }
      .coach-v .cx-error p { line-height:1.7; overflow-wrap:anywhere; }
      .coach-v .cx-turn { display:grid; grid-template-columns:minmax(0,1fr); gap:9px; }
      .coach-v .cx-ask { justify-self:end; max-width:82%; margin:0; padding:8px 12px; border-radius:10px 2px 10px 10px; background:var(--surface); border:1px solid var(--line); font-size:13px; line-height:1.65; white-space:pre-wrap; overflow-wrap:anywhere; }
      .cx-quick { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:12px; font-size:12px; color:var(--muted); }
      @media (max-width:480px) { .coach-v .cx-scenes button { padding:6px; font-size:12px; } }
    `;
