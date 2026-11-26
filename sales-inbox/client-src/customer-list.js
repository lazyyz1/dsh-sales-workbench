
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
