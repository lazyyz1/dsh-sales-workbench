
    async function collectorRequest(body) {
      const response = await fetch(teamApi + 'collector', body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      } : {});
      checkSession(response);
      if (response.ok && body?.action === 'download') return response.blob();
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '暂时无法读取采集状态。');
      return result;
    }

    function CollectorPanel({ onClose }) {
      const [devices, setDevices] = useState([]);
      const [busy, setBusy] = useState(false);
      const [issue, setIssue] = useState('');
      const [selected, setSelected] = useState('');
      async function run(body) {
        setBusy(true);
        setIssue('');
        try {
          const result = await collectorRequest(body);
          if (body?.action === 'download') {
            const url = URL.createObjectURL(result);
            const link = document.createElement('a');
            link.href = url;
            link.download = 'SalesCollector.zip';
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 60000);
          } else {
            setDevices(result.devices);
            setSelected('');
          }
        } catch (error) { setIssue(error.message); }
        finally { setBusy(false); }
      }
      useEffect(() => { void run(); }, []);
      return h('section', { className: 'sales-daily', 'aria-label': '我的采集' },
        h('div', { className: 'sales-actions' },
          button('下载采集助手', { disabled: busy, onClick: () => void run({ action: 'download' }) }),
          button('刷新状态', { disabled: busy, onClick: () => void run() }),
          button('返回客户', { onClick: onClose })),
        caption('下载后解压整个文件夹，双击「安装采集助手」，在浏览器确认这台电脑。配对码 15 分钟内有效。'),
        issue && caption(issue, { role: 'alert' }),
        h('h2', null, '我的设备'),
        !devices.length && !busy && caption('暂时没有已配对电脑。'),
        ...devices.map(device => h('article', { key: device.id, className: 'sales-claim' },
          h('strong', null, device.name + ' · ' + device.status),
          caption(device.guide),
          device.lastSuccessAt && caption('最近采集 ' + when(device.lastSuccessAt)),
          device.state !== 'revoked' && (selected === device.id
            ? h('div', { className: 'sales-actions' }, caption('确认后这台电脑会停止上传。'),
              button('确认吊销', { disabled: busy, onClick: () => void run({ action: 'revoke', id: device.id }) }),
              button('取消', { onClick: () => setSelected('') }))
            : button('吊销设备', { disabled: busy, onClick: () => setSelected(device.id) })))));
    }

    function CustomerClaims({ leads, manager, canImport, target, onChanged }) {
      const [rows, setRows] = useState([]);
      const [coverage, setCoverage] = useState([]);
      const [backfill, setBackfill] = useState(null);
      const [selected, setSelected] = useState(new Set());
      const [loaded, setLoaded] = useState(false);
      const [busy, setBusy] = useState('');
      const [feedback, setFeedback] = useState(null);
      const [editing, setEditing] = useState(null);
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
          setBackfill(result.backfill);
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
      async function bulkAttach() {
        setBusy('bulk');
        setFeedback(null);
        try {
          const { attached } = await request({ action: 'attach-bulk', selections: mostLikely.filter(row => selected.has(row.id)) });
          setSelected(new Set());
          await refresh();
          await onChanged();
          setFeedback({ text: '已并入 ' + attached + ' 条会话。' });
        } catch (error) { setFeedback({ text: error.message, error: true }); }
        finally { setBusy(''); }
      }
      async function importExisting() {
        setBusy('backfill');
        setFeedback(null);
        try { setBackfill((await collectorRequest({ action: 'backfill' })).backfill); }
        catch (error) { setFeedback({ text: error.message, error: true }); }
        finally { setBusy(''); }
      }
      useEffect(() => {
        if (!backfill?.importing) return;
        const timer = window.setInterval(() => { void refresh(); }, 3000);
        return () => window.clearInterval(timer);
      }, [backfill?.importing]);
      useEffect(() => { if (target) void refresh(); }, [target?.id]);
      return h('details', { className: 'sales-claims', open: target ? true : undefined, onToggle: event => {
        if (event.currentTarget.open) void refresh();
      } },
        h('summary', null, '待认领会话' + (loaded ? ' · ' + rows.length : '')),
        feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status' }),
        backfill && !backfill.ready && h('div', { className: 'sales-claim', role: 'status' },
          caption(backfill.issue || (backfill.importing ? '正在导入存量客户…' :
            '请先导入企微存量客户，再运行采集匹配。' + (backfill.remaining ? ' 还有 ' + backfill.remaining + ' 位待导入。' : ''))),
          canImport && button('导入企微存量客户', { disabled: Boolean(busy || backfill.importing), onClick: () => void importExisting() })),
        manager && coverage.length > 0 && h('details', { className: 'sales-claims' },
          h('summary', null, '匹配覆盖率'),
          h('table', null,
            h('thead', null, h('tr', null, ...['人员', '会话总数', '已绑定', '待认领', '无候选'].map(label => h('th', { key: label, scope: 'col' }, label)))),
            h('tbody', null, ...coverage.map(row => h('tr', { key: row.ownerId },
              ...[row.name, row.total, row.bound, row.suggested, row.none].map((value, i) => h('td', { key: i }, value))))))),
        manager && backfill?.ready !== false && mostLikely.length > 0 && h('div', { className: 'sales-actions' },
          button('全选最可能候选', { disabled: Boolean(busy), onClick: () => setSelected(new Set(mostLikely.map(row => row.id))) }),
          button('并入所选会话（' + selected.size + '）', { disabled: Boolean(busy) || !selected.size, onClick: () => void bulkAttach() })),
        !feedback && !rows.length && caption(loaded ? '暂无待认领会话。' : '正在读取…'),
        ...rows.map(row => {
          const editingAction = editing?.id === row.id && editing.action;
          const eligible = leads.filter(lead => manager || lead.owner?.id === row.ownerId);
          const choose = action => () => setEditing({ id: row.id, action });
          const suggested = target?.firstResponse?.claimIds?.includes(row.id) && target.owner?.id === row.ownerId;
          return h('article', { key: row.id, className: 'sales-claim' },
            h('strong', null, row.name),
            manager && backfill?.ready !== false && mostLikely.some(item => item.id === row.id) && h('label', null, h('input', { type: 'checkbox',
              checked: selected.has(row.id), disabled: Boolean(busy), onChange: event => {
                const checked = event.currentTarget.checked;
                setSelected(current => { const next = new Set(current); if (checked) next.add(row.id); else next.delete(row.id); return next; });
              } }), '选中最可能候选'),
            caption([row.ownerName, row.source, row.lastAt && when(row.lastAt), row.messageCount + ' 条消息'].filter(Boolean).join(' · ')),
            suggested && h('div', { className: 'sales-actions' }, caption('核对会话后并入 ' + target.name),
              button('确认是这位客户', { onClick: () => void resolve(row, 'attach', { customerId: target.id }),
                disabled: Boolean(busy) })),
            ...(row.suggestions || []).flatMap((suggestion, index) => {
              const lead = eligible.find(item => item.id === suggestion.leadId);
              return lead ? [h('div', { key: lead.id, className: 'sales-actions' },
                caption([index === 0 ? '最可能 · ' + lead.name : lead.name, ...suggestion.reasons].join(' · ')),
                button('并入这位', { onClick: () => void resolve(row, 'attach', { customerId: lead.id }),
                  disabled: Boolean(busy), 'aria-label': '并入这位：' + lead.name }))] : [];
            }),
            h('div', { className: 'sales-actions' },
              button('并入客户', { onClick: choose('attach'), disabled: Boolean(busy) }),
              button('建立客户', { onClick: choose('create'), disabled: Boolean(busy) }),
              button('忽略', { onClick: choose('ignore'), disabled: Boolean(busy) })),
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

    function SalesPanel({ view, navigate, initialData, onLogout }) {
      const isInbox = view === inbox;
      const link = teamMode ? new URLSearchParams(window.location.search) : new URLSearchParams();
      const linkedId = link.get('customer');
      const [data, setData] = useState(initialData || null);
      const role = teamMode ? (data.person.role === 'owner' ? 'manager' : data.person.id) : 'manager';
      const [workMode, setWorkMode] = useState(window.location.hash === '#sales-workspace');
      const [showDaily, setShowDaily] = useState(reportHashes.includes(window.location.hash));
      const [masterOpen, setMasterOpen] = useState(window.location.hash === '#sales-feishu-master');
      const [showCollector, setShowCollector] = useState(link.get('collector') === '1');
      const [showAccounts, setShowAccounts] = useState(false);
      const [showKnowledge, setShowKnowledge] = useState(false);
      const [showSetup, setShowSetup] = useState(() => teamMode &&
        (initialData.openConnectionGuide || (!initialData.desktopOnboarding && new URLSearchParams(window.location.search).get('setup') === '1')));
      useEffect(() => {
        const onHashChange = () => {
          setMasterOpen(window.location.hash === '#sales-feishu-master');
          if (reportHashes.includes(window.location.hash)) {
            setShowCollector(false);
            setShowSetup(false);
            setShowDaily(true);
            setWorkMode(false);
            setShowAccounts(false);
            setShowKnowledge(false);
          }
        };
        window.addEventListener('hashchange', onHashChange);
        return () => window.removeEventListener('hashchange', onHashChange);
      }, []);
      const [workspaceTab, setWorkspaceTab] = useState('portrait');
      const [search, setSearch] = useState('');
      const [queueFilter, setQueueFilter] = useState(() => {
        const linked = initialData?.leads?.find(item => item.id === linkedId);
        return linked && !inCurrentQueue(linked) ? linked.queueStatus : 'current';
      });
      const [assigned, setAssigned] = useState(false);
      const [selectedId, setSelectedId] = useState(linkedId || preferredLeadId);
      const [matching, setMatching] = useState(link.get('firstResponse') === 'match' ? linkedId : '');
      const [confirming, setConfirming] = useState(link.get('firstResponse') === 'confirm' ? linkedId : '');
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
        }).catch(error => {
          if (!controller.signal.aborted) setFeedback({ text: error.message, error: true });
        });
        return () => controller.abort();
      }, [isInbox]);

      const leads = (data?.leads || []).filter(item => item.id !== 'DEMO-001' && !item.feishuPilot);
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

      async function confirmReply(customerId, conversationId) {
        setBusy(true);
        setFeedback(null);
        try {
          const response = await fetch(teamApi + 'first-response', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ customerId, conversationId }) });
          checkSession(response);
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '首响确认未保存');
          setData(current => ({ ...current, leads: current.leads.map(item =>
            item.id === customerId ? { ...item, firstResponse: result.firstResponse } : item) }));
          setConfirming('');
          setMatching('');
          setData(await getLead());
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
            const result = await dailyRequest(role, { ...fields, action, id: lead?.id });
            setData(current => ({ ...current, leads: current.leads.map(item => item.id === result.lead.id ? result.lead : item) }));
            if (action === 'queue-status' && !isInbox && lead.queueStatus !== result.lead.queueStatus) {
              setSelectedId(result.lead.id);
              setQueueFilter(inCurrentQueue(result.lead) ? 'current' : result.lead.queueStatus);
            }
            const text = {
              plan: '分级和计划已保存。',
              backfill: '补录已保存，日报按实际发生时间更新。',
              follow: '跟进已保存。',
              'queue-status': '客资状态已保存为「' + queueLabel(result.lead) + '」。',
              'revoke-backfill': '补录已撤销，日报已更新。',
            }[action];
            setFeedback({ text });
            return;
          }
          const payload = { ...fields, action, actor: role, id: lead?.id };
          const result = lead?.wecom && (action === 'follow' || action === 'sync')
            ? await wecomFollow(payload) : await getLead(payload);
          setData(current => result.lead.wecom
            ? result : { ...result, leads: [...(current?.leads || []).filter(item => item.wecom), ...result.leads],
              agents: current?.agents || result.agents });
          preferredLeadId = result.lead.id;
          setSelectedId(preferredLeadId);
          if (action === 'follow') setFeedback({ text: result.lead.wecom
            ? '跟进已保存。飞书联调表 · ' + result.lead.feishuSync
            : '跟进已保存。' });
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
      const dailyTitle = role === 'manager' ? '团队日报' : '我的日报';
      const masterCustomers = data?.customerMaster ? leads : data?.masterCustomers;
      const masterConfigured = data?.customerMaster?.configured ?? Boolean(data?.masterCustomers);
      const openReport = (master) => {
        setShowCollector(false);
        setMasterOpen(master);
        setShowSetup(false);
        setShowDaily(true);
        setWorkMode(false);
        setShowAccounts(false);
        setShowKnowledge(false);
        window.location.hash = master ? '#sales-feishu-master' : '#sales-daily';
      };
      const title = showCollector ? '我的采集' : showSetup ? '首次接入' : showDaily ? (masterOpen && masterCustomers ? '飞书客户主表' : dailyTitle) : isInbox ? (assigned ? '已分派客资' : '待分派')
        : role === 'manager' ? '团队客户' : '我的客户';
      return h('div', { className: 'sales-native' },
        h('style', null, styles),
        h('header', { className: 'sales-head' },
          h('div', null, h('p', { className: 'sales-label' }, '销售工作台'),
            h('h1', null, title)),
          h('div', { className: 'sales-actions' },
            h('span', null, teamMode ?
              (role === 'manager' ? '老板 · ' : '') + data.person.name : '老板视角'),
            data?.salesAccountsReady && !showAccounts && button('销售账号', { onClick: () => { setShowCollector(false); setShowKnowledge(false); setShowAccounts(true); } }),
            data?.peopleAdmin && !showAccounts && button('人员', { onClick: () => { setShowCollector(false); setShowAccounts(true); } }),
            data?.salesAccountsReady && !showKnowledge && button('飞书知识库', { onClick: () => { setShowCollector(false); setShowAccounts(false); setShowKnowledge(true); } }),
            !isInbox && h('div', { className: 'sales-view-mode', 'aria-label': '客户工作区' },
              h('button', { type: 'button', 'aria-pressed': !showSetup && !showDaily && !workMode,
                onClick: () => {
                  setShowCollector(false); setShowSetup(false); setShowDaily(false); setWorkMode(false);
                  if (reportHashes.includes(window.location.hash)) window.location.hash = '#sales-mine';
                } }, '客户详情'),
              h('button', { type: 'button', 'aria-pressed': !showSetup && !showDaily && workMode, disabled: !data?.chatWorkspaceReady,
                onClick: () => { setShowCollector(false); setShowSetup(false); setShowDaily(false); setWorkMode(true); } }, '聊单分析'),
              h('button', { type: 'button', 'aria-pressed': !showSetup && showDaily && !masterOpen, disabled: !data,
                onClick: () => openReport(false) }, dailyTitle),
              masterCustomers && h('button', { type: 'button', 'aria-pressed': !showSetup && showDaily && masterOpen,
                onClick: () => openReport(true) }, '飞书客户主表')),
            button(busy ? '更新中…' : teamMode ? '刷新客户' : '更新聊天记录', {
              disabled: busy || !data, onClick: () => { void chatSync(); },
            }),
            teamMode && button(initialData?.desktopOnboarding ? '同步企微' : '接入检查',
              { 'aria-pressed': showSetup, onClick: () => { setShowCollector(false); setFeedback(null); setShowSetup(true); } }),
            teamMode && !showCollector && button('我的采集', { onClick: () => setShowCollector(true) }),
            teamMode && button('退出', { disabled: busy, onClick: onLogout }))),
        data?.upgradeMessage && h('p', { role: 'status', className: 'sales-feedback' }, data.upgradeMessage),
        role === 'manager' && data?.localIdentityPending > 0 && caption('有 ' + data.localIdentityPending + ' 位本机导入客户尚未统一身份'),
        showCollector ? h(CollectorPanel, { onClose: () => setShowCollector(false) }) :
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
        showAccounts ? data?.peopleAdmin
          ? h(PeoplePanel, { leads, onChanged: chatSync, onClose: () => setShowAccounts(false) })
          : h(SalesAccountsPanel, { onClose: () => setShowAccounts(false) }) :
        showKnowledge ? h(SalesKnowledgePanel, { onClose: () => setShowKnowledge(false) }) :
        showDaily ? (canViewDaily ? h(DailyDashboard, {
          role,
          masterCustomers, masterConfigured, masterOpen, selectedId,
          canUploadDaily: data?.person?.capabilities?.uploadDaily,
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
            !isInbox && data?.firstResponseToday?.length > 0 && h('details', { className: 'sales-claims' },
              h('summary', null, '今日首响看板'), h(FirstResponseReport, { rows: data.firstResponseToday })),
            teamMode && !isInbox && h(CustomerClaims, { leads, manager: role === 'manager', canImport: data.peopleAdmin,
              target: visible.find(item => item.id === matching), onChanged: async id => {
              const result = await getLead();
              setData(result);
              if (id) {
                const customer = result.leads.find(item => item.id === id);
                if (customer) {
                  setSearch('');
                  setQueueFilter(inCurrentQueue(customer) ? 'current' : customer.queueStatus);
                  setSelectedId(id);
                  setMatching('');
                }
              }
            } }),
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
                h('span', { className: 'sales-row-tags' }, displayGrade(item) && gradeLabel(displayGrade(item)), status(queueLabel(item)))))
                : caption(data ? (query ? '当前状态下没有找到符合条件的客户。' : isInbox ? '当前没有可查看的待分派客资。' : '暂无「' + queueLabels[queueFilter] + '」客户。')
                  : (feedback?.error ? '读取失败，请刷新后重试。' : '正在读取客资…'), { className: 'sales-muted sales-empty' })),
            feedback && caption(feedback.text, {
              role: feedback.error ? 'alert' : 'status', className: 'sales-muted sales-feedback', 'data-error': feedback.error,
            })),
          showWorkspace ? h(NativeChatWorkspace, { key: lead.id + ':' + role, leadId: lead.id, role,
            cachedAt: lead.chatFacts?.version ?? lead.profile?.chatsUpdatedAt, initialTab: workspaceTab })
            : h(CustomerDetail, { key: lead?.id, lead, agents, role, busy, onSubmit: submit,
              onRevokeBackfill: eventId => void commit('revoke-backfill', { eventId }),
              dailyAgents: teamMode ? data.dailyAgents : null, readOnly: role === 'manager',
              gradingReady: data?.gradeSuggestionReady,
              onMasterUpload: teamMode && role !== 'manager' && lead ? () => void commit('master-upload') : null,
              masterReceipt: teamMode && lead ? masterReceipts[lead.id] : null,
              firstResponsePanel: lead?.firstResponse && h(FirstResponsePanel, { response: lead.firstResponse, busy,
                owner: teamMode && lead.owner?.id === data.person.id, confirming: confirming === lead.id,
                matching: matching === lead.id,
                candidates: visible.filter(item => lead.firstResponse.legacyIds?.includes(item.id)),
                onAsk: () => setConfirming(lead.id), onConfirm: () => void confirmReply(lead.id),
                onMatch: teamMode ? () => setMatching(lead.id) : null,
                onConfirmMatch: conversationId => void confirmReply(lead.id, conversationId) }),
              onOpenPortrait: data?.chatWorkspaceReady ? () => { setWorkspaceTab('portrait'); setWorkMode(true); } : null,
              phoneUnavailable: data?.transcriptionAvailable === false,
              onOpenPhone: !teamMode && data?.chatWorkspaceReady && data.transcriptionAvailable !== false ? () => { setWorkspaceTab('phone'); setWorkMode(true); } : null })));
    }
