    // Sales archive and master-table receipts are different resources. Only
    // the followup endpoint can attest to a verified customer document.
    function archivePresentation(record, id, editable) {
      if (!record || record.id !== id) return null;
      const { sync, task } = record;
      if (record.acl && record.acl.status !== 'verified') return {
        state:'issue', label:'档案权限待核', retry:false, checks:record.acl.checks,
        settings:editable && record.allowSelfSelectLocation === true,
        message:record.acl.issues?.join('，') || '请由管理员核实接手人和原档案权限。'
      };
      const doc = sync?.document;
      const url = sync?.url;
      const active = ['queued','running'].includes(task?.state);
      const writing = ['queued','creating','writing-document'].includes(sync?.phase);
      const trusted = typeof url === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)?feishu\.cn\/(?:wiki|docx)\/[A-Za-z0-9_-]+$/i.test(url);
      const verified = !!record.version && sync?.phase === 'synced' && sync.synced === true &&
        doc?.version === record.version && sync.version === record.version &&
        (!sync.table || sync.table.version === record.version) &&
        typeof doc.verifiedAt === 'string' && Number.isFinite(Date.parse(doc.verifiedAt));
      const review = record.identityPending || sync?.conflict || record.publicationBlock ||
        ['permission-denied','needs-review','waiting-target'].includes(sync?.phase);
      const issue = record.identityPending ? '客户身份待核对，请先确认归属。' :
        sync?.conflict ? '飞书文档有人工修改，请联系管理员核对版本。' :
        sync?.phase === 'permission-denied' ? '飞书目录缺少写入权限，请核对归档位置或联系管理员。' :
        record.publicationBlock || (sync?.phase === 'waiting-target' ? '飞书归档目录还没有配置。' : '') ||
        (task?.state === 'failed' ? task.issue || '跟进材料整理失败。' : '') ||
        sync?.issue || sync?.tableIssue ||
        (sync?.phase === 'partial' ? '档案正文已写入，客户总表的链接尚未回写。' : '') ||
        (sync?.phase === 'needs-review' ? '档案状态待人工核对。' : '') ||
        (sync?.phase === 'retry' ? '本次归档未完成，系统将自动重试。' : '') ||
        (sync?.synced === true && (!verified || !trusted) ? '回执不完整，暂时无法核验飞书文档。' : '');
      if (issue) return { state:'issue', label:'档案待处理', message:issue,
        settings:editable && record.allowSelfSelectLocation === true && !record.identityPending,
        retry:!!(editable && record.canEdit === true && record.targetConfigured && !review &&
          !active && !record.stale && record.version && record.version === sync?.version && sync?.id &&
          ['partial','retry'].includes(sync.phase)) };
      if (record.picture?.asrFailed) return {state:'issue',label:'转写失败',message:'录音已保存，请在录音详情重试转写。'};
      if (record.picture?.transcribing) return {state:'pending',label:'已保存，转写中'};
      if (record.archiveProgress?.state==='pending') return {state:'pending',label:'已保存，待整理'};
      if (record.archiveProgress?.state==='publishing') return {state:'pending',label:'已建档，待同步'};
      if (active || writing) return { state:'pending', label:active ? '整理档案中' : '正在归档' };
      if (verified && trusted && !record.stale) return { state:'ready', url, at:doc.verifiedAt };
      return null;
    }

    function CustomerArchive({ id, revision, editable, onSettings, suppressIdleIssue = false }) {
      const [state,setState] = useState(null);
      const [open,setOpen] = useState(false);
      const [busy,setBusy] = useState(false);
      const [error,setError] = useState('');
      const [tick,setTick] = useState(0);
      const [checking,setChecking] = useState(false);
      const [checkedAt,setCheckedAt] = useState('');
      const write = useRef(null);
      const serial = useRef(0);
      const endpoint = teamApi + 'followup?' + new URLSearchParams({lead:id});
      const refresh = () => { setChecking(true); setTick(n=>n+1); };
      useEffect(() => {
        setState(null); setOpen(false); setBusy(false); setError(''); setChecking(false); setCheckedAt('');
        return () => { serial.current++; write.current?.abort(); write.current = null; };
      },[id,editable]);
      useEffect(() => {
        if (!id || busy) return;
        const controller = new AbortController();
        const ticket = ++serial.current;
        let timer, polling = false;
        const valid = () => !controller.signal.aborted && serial.current === ticket;
        async function read() {
          if (!valid() || polling || document.hidden) return;
          polling = true;
          clearTimeout(timer);
          try {
            const res = await fetch(endpoint,{ credentials:'same-origin',cache:'no-store',redirect:'error',
              signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)]) });
            if (!valid()) return;
            checkSession(res);
            if ([401,403,404,405].includes(res.status)) { setState(null); setOpen(false); return; }
            if (!res.ok) throw new Error();
            const record = await res.json();
            if (!valid()) return;
            const view = archivePresentation(record,id,editable);
            setState({ id,revision,editable,view });
            setCheckedAt(syncClock(Date.now()));
            setError('');
            if (!view || view.state === 'ready') setOpen(false);
            if (view?.state === 'pending') timer = setTimeout(read,5000);
          } catch {
            if (valid()) setState({ id,revision,editable,view:{ state:'issue',label:'档案未更新',message:'未能读取飞书档案状态，请重新检查。' } });
          } finally { polling = false; if (valid()) setChecking(false); }
        }
        const wake = () => { if (!document.hidden) void read(); };
        // Switching quickly between customers should not start an archive
        // lookup for each transient selection.
        timer = setTimeout(read,240);
        document.addEventListener('visibilitychange',wake);
        return () => { clearTimeout(timer); controller.abort(); document.removeEventListener('visibilitychange',wake); };
      }, [id,revision,editable,tick,busy]);
      const view = state?.id === id && state.revision === revision && state.editable === editable ? state.view : null;
      if (!view) return null;
      if (suppressIdleIssue && view.state === 'issue' && view.label !== '档案权限待核' && view.label !== '转写失败') return null;
      const label = text => h('span',{className:'v-archive-label'},text);
      if (view.state === 'ready') return h('a',{ className:'v-archive-link', href:view.url, target:'_blank',
        rel:'noopener noreferrer', 'aria-label':'查看飞书档案',title:'上次核验 ' + crmStamp(view.at) },
        visIcon('file-description'), label('查看飞书档案'),visIcon('arrow-up-right'));
      if (view.state === 'pending') return h('span',{className:'v-archive-link',role:'status',title:view.label},
        h('i',{className:'ds-spinner'}),label(view.label));
      async function retry() {
        if (!view.retry || !editable || write.current || busy || checking) return;
        const version = serial.current;
        if (!await askConfirm('重新提交这位客户的已保存档案到飞书？提交后会重新核对回执。','重新提交') ||
            serial.current !== version || write.current) return;
        const controller = write.current = new AbortController();
        setBusy(true); setError('');
        try {
          const res = await fetch(endpoint,{method:'POST',credentials:'same-origin',redirect:'error',
            headers:{'content-type':'application/json'},body:JSON.stringify({id,action:'retry-sync'}),
            signal:AbortSignal.any([controller.signal,AbortSignal.timeout(55000)])});
          if (!controller.signal.aborted) checkSession(res);
          if (!res.ok) throw new Error();
        } catch {
          if (!controller.signal.aborted) setError('提交结果还未确认，正在重新核对档案。请勿连续重试。');
        } finally {
          if (!controller.signal.aborted) { setBusy(false); refresh(); }
          if (write.current === controller) write.current = null;
        }
      }
      return h(Fragment,null,
        visButton(label(view.label), () => setOpen(true), 'v-archive-link v-archive-issue','alert-circle',
          {'aria-label':view.label,title:view.label}),
        open && h(Modal,{title:'飞书档案状态',variant:'archive',onClose:() => setOpen(false)},
          h('div',{className:'line'},h('h2',null,'飞书档案状态'),h(CloseButton,{onClose:()=>setOpen(false)})),
          view.checks && h('div',{className:'sales-acl-stages'},
            ...[['directory','目录'],['incoming','接手人'],['document','原件'],['former','旧人权限']].map(([k,label])=>
              h('span',{key:k,'data-ok':String(view.checks[k])},view.checks[k]?'✓ ':'○ ',label))),
          h('p',{role:'status',className:'v-archive-message'},
            busy ? '正在提交，请等待飞书回执…' : checking ? '正在读取最新回执…' : error || view.message),
          checkedAt && !checking && !busy && h('small',null,'最近检查 ' + checkedAt),
          h('div',{className:'row wrap'},
            visButton('重新检查',refresh,'','refresh',{disabled:busy || checking}),
            view.settings && onSettings && visButton('查看归档位置',()=>{ setOpen(false); onSettings(); },'','settings',{disabled:busy || checking}),
            view.retry && visButton('重试归档',() => void retry(),'primary','upload',{disabled:busy || checking}))));
    }
