    const reportId = r => r?.id || r?.reportId;
    const revisionOf = r => r?.currentRevision ?? r?.current_revision ?? r?.revision ?? r?.version;
    const docUrl = r => r?.feishuDocUrl || r?.feishu_doc_url || r?.docUrl;
    function publishStatus(report) {
      const doc = report.docStatus || report.doc_status || 'draft';
      const status = report.rowStatus || report.row_status || 'pending';
      return row(pill((doc === 'doc_verified' ? '文档已核验 ' : '文档 ') + doc, doc === 'doc_verified' ? 'ok' : ''),
        muted('→'), pill((status === 'synced' ? '日报表已挂载 ' : '日报表 ') + status, status === 'synced' ? 'ok' : ''), reportLink(docUrl(report)));
    }
    async function jobResult(response, signal, progress) {
      if (response.status !== 202) return response.data;
      const jobId = response.data.jobId || response.data.job?.id || response.data.id;
      if (!jobId) throw new Error('服务已受理请求，但没有返回任务编号。');
      for (let i = 0; i < 180 && !signal.aborted; i++) {
        const data = await read('/jobs/' + idPath(jobId), signal);
        const job = data.job || data;
        if (job.status === 'completed') return job.result || job;
        if (['failed', 'needs_review', 'cancelled'].includes(job.status)) throw new Error(job.error || '任务需要复核。');
        if (job.result || job.doc_status || job.docStatus) progress?.(job.result || job);
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      throw new Error('任务仍在处理中，请稍后查看历史报告。');
    }
    async function resolveReport(response, signal, progress) {
      const result = await jobResult(response, signal, progress);
      const item = result.report || result;
      if (typeof item.markdown === 'string' && reportId(item)) return item;
      const id = reportId(item);
      if (!id) throw new Error('未收到生成的报告。');
      const data = await read('/reports/' + idPath(id), signal);
      return data.report || data;
    }
    function ReportView({ day }) {
      const [kind, setKind] = useState('daily');
      const [range, setRange] = useState(() => period('daily', day));
      const [templateId, setTemplate] = useState(REPORT_TEMPLATES[0].id);
      const [prompt, setPrompt] = useState('');
      const [draftPrompt, setDraftPrompt] = useState(null);
      const [report, setReport] = useState(null);
      const [markdown, setMarkdown] = useState('');
      const [conflict, setConflict] = useState(null);
      const action = useAction();
      const template = REPORT_TEMPLATES.find(t => t.id === templateId);
      const dirty = report && markdown !== report.markdown;
      function generate() {
        return action.run(async signal => {
          const response = await request('/reports/generate', { method: 'POST', signal,
            body: { reportType: kind, templateId, ...range, customPrompt: prompt } });
          const item = await resolveReport(response, signal);
          setReport(item); setMarkdown(item.markdown);
        }, '报告已生成。');
      }
      function save() {
        return action.run(async signal => {
          const id = reportId(report);
          let response;
          try {
            response = await request('/reports/' + idPath(id), { method: 'PATCH', signal, version: revisionOf(report), body: { markdown, version: revisionOf(report) } });
          } catch (err) {
            if ([409, 412].includes(err.status)) {
              const latest = await read('/reports/' + idPath(id), signal);
              setConflict(latest.report || latest);
            }
            throw err;
          }
          const updated = response.data.report || response.data;
          const data = revisionOf(updated) != null ? updated : await read('/reports/' + idPath(id), signal);
          const saved = data.report || data;
          setReport({ ...report, ...saved, markdown: saved.markdown ?? markdown }); setMarkdown(saved.markdown ?? markdown);
        }, '修改已保存。');
      }
      function publish() {
        return action.run(async signal => {
          const id = reportId(report);
          const progress = data => {
            const receipt = data.report || data;
            setReport(prev => ({ ...prev, ...receipt, docStatus: receipt.docStatus ?? receipt.doc_status ?? prev.docStatus,
              rowStatus: receipt.rowStatus ?? receipt.row_status ?? prev.rowStatus }));
          };
          try {
            const response = await request('/reports/' + idPath(id) + '/publish', { method: 'POST', body: {}, signal });
            progress(await jobResult(response, signal, progress));
          } finally {
            if (!signal.aborted) progress(await read('/reports/' + idPath(id), signal));
          }
        });
      }
      return box('stack', box('split',
        card('报告设置', null, box('stack',
          segments('报告类型', kind, k => { setKind(k); setRange(period(k, day)); }, [['daily', '日报'], ['weekly', '周报'], ['monthly', '月报']]),
          kind === 'daily' ? field('报告日期', input(range.to, date => setRange({ from: date, to: date }), { type: 'date' })) :
            rangePicker(range, setRange), h('h3', null, '选择模板'),
          box('templates', ...REPORT_TEMPLATES.map(t => button(h(Fragment, null,
            row(pill(t.badge, t.id === templateId ? 'ok' : ''), t.id === templateId && h('span', { className: 'wp-template-check', 'aria-label': '已选中' }, '✓')),
            h('strong', null, t.name), h('small', null, t.summary)), () => setTemplate(t.id), { key: t.id, 'aria-pressed': t.id === templateId }))),
          button('自定义提示词', () => setDraftPrompt(prompt)))),
        card('模板大纲预览', null, box('stack', h('strong', null, template.name), muted(range.from + ' 至 ' + range.to),
          h('ol', { className: 'wp-outline' }, ...template.sections.map(s => h('li', { key: s }, s))),
          prompt && h('p', { className: 'wp-text' }, prompt),
          primary('开始生成报告', generate, !validRange(range) || action.busy || !!dirty),
          dirty && muted('请先保存对当前报告的修改。')))),
        feedback(action), report && card(report.title || '报告正文', muted('修订 ' + (revisionOf(report) ?? '—')), box('stack',
          field('Markdown 正文', area(markdown, setMarkdown, { className: 'wp-editor' })),
          conflict && box('note', h('h3', null, '服务器最新修订 ' + revisionOf(conflict)),
            h('p', { className: 'wp-text' }, conflict.markdown),
            button('已核对最新版本，继续编辑草稿', () => { setReport(conflict); setConflict(null); })),
          row(button('保存修改', save, { disabled: !dirty || !!conflict || action.busy || revisionOf(report) == null }),
            primary('写入飞书详报并挂载日报表', publish, action.busy || !!dirty)), publishStatus(report))),
        draftPrompt !== null && h(Dialog, { title: '自定义报告指令', close: () => setDraftPrompt(null) }, box('stack',
          field('写作要求与结构', area(draftPrompt, setDraftPrompt)), primary('应用指令', () => { setPrompt(draftPrompt.trim()); setDraftPrompt(null); }))));
    }
