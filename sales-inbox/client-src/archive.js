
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
