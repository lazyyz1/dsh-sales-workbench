    const timestamp = value => typeof value === 'number' ? value : Date.parse(value);
    const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const dateKey = at => Number.isFinite(timestamp(at)) ? new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(timestamp(at))) : '';

    function customerState(item) {
      const due = typeof item.nextAt === 'string' ? item.nextAt.slice(0, 10) : '';
      if (due && item.queueStatus !== 'closed') {
        const today = todayKey();
        if (due < today) return { text: '过了该跟的日子', tone: 'red' };
        if (due === today) return { text: '今天该跟了', tone: 'red' };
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

    const daysAgo = at => {
      const n = Date.parse(at);
      if (!Number.isFinite(n)) return '';
      const d = Math.floor((Date.now() - n) / 86400000);
      return d <= 0 ? '今天' : d === 1 ? '昨天' : d + ' 天前';
    };
    const monthDay = at => { const d = new Date(at); return Number.isFinite(d.getTime()) ? (d.getMonth() + 1) + '/' + d.getDate() : ''; };
    const transferIn = item => (item.transfers || []).filter(row => row.to?.id === item.owner?.id).at(-1);

    function CustomerRow({ item, manager, selected, onOpen }) {
      const state = customerState(item);
      const moved = transferIn(item);
      const grade = displayGrade(item);
      const suggested = !grade && /^[SABC]$/.test(item.suggestedGrade || '') ? item.suggestedGrade : '';
      const recent = recentChatsFor(item);
      const lastIn = [...recent].reverse().find(chat => chat.direction === 'incoming' && chat.text?.trim());
      const facts = item.chatFacts || {};
      const lastIncomingAt = facts.lastIncomingAt || lastIn?.at;
      const desc = item.headline || (lastIn ? '客户：' + lastIn.text.trim() : item.nextStep?.trim() || item.source || '还没聊过');
      const meta = [
        item.statusReason && (item.statusUncertain ? item.statusReason + '（同步不全）' : item.statusReason),
        manager && item.owner?.name,
        !item.statusReason && (lastIncomingAt ? '客户' + daysAgo(lastIncomingAt) + '回过' : facts.count ? '客户还没回过' : ''),
        moved && ((manager ? (moved.from?.name || '?') + ' → ' + (moved.to?.name || '?') : '从 ' + (moved.from?.name || '?') + ' 转来') + ' · ' + monthDay(moved.at)),
      ].filter(Boolean).join(' · ');
      return h('li', null, h('button', {
        type: 'button', className: 'sales-item sales-customer-row',
        'data-selected': selected ? 'true' : undefined,
        onClick: () => onOpen?.(item.id),
      },
      avatarTile(item.name),
      h('span', { className: 'sales-item-main' },
        h('span', { className: 'sales-item-title' },
          h('span', null, item.name),
          grade ? gradeLabel(grade) : suggested && h('span', { className: 'sales-pill', 'data-tone': 'orange' }, 'AI 建议 ' + suggested)),
        h('span', { className: 'sales-item-desc sales-row-headline' }, desc),
        meta && h('span', { className: 'sales-row-meta' }, meta)),
      h('span', { className: 'sales-item-side' },
        h('span', { className: 'sales-pill', 'data-tone': state.tone }, state.text),
        item.screenshotUpload?.suggested && h('span', { className: 'sales-pill', 'data-tone': 'blue' }, '建议传图'),
        item.nextAt ? h('span', null, '下次 ' + item.nextAt.slice(5, 10).replace('-', '/')) : facts.lastAt && h('span', null, daysAgo(facts.lastAt)))));
    }

    function SalesPanel(props) {
      if (props.initialData?.hostBootstrap) {
        return h(HostAccountBootstrap, {
          initial: props.initialData.hostBootstrap,
          onClose: () => window.location.replace(window.location.pathname + window.location.search),
        });
      }
      return h(SalesWorkbench, props);
    }

    function SalesWorkbench({ view, navigate, initialData, onLogout }) {
      const link = teamMode ? new URLSearchParams(window.location.search) : new URLSearchParams();
      const linkedId = link.get('customer') || '';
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
      const readOnlyCompany = manager && !companySetup;
      const peopleAdmin = data?.peopleAdmin ?? admin;
      const teamAccounts = companySetup || peopleAdmin;

      const settingsSections = [
        salesAccess && teamMode && ['my-followup-location', '我的飞书目录', '我的', 'folder', '你名下客户的跟进档案，存到飞书知识库的哪个目录。'],
        salesAccess && !teamAccounts && ['accounts', '我的账号', '我的', 'user', '你的登录账号和企业微信绑定状态。'],
        companySetup && ['status', '连接状态', '公司', 'plug', '查看企业微信、同步器和飞书的运行情况。'],
        companySetup && ['connect', '连接', '公司', 'plug', '工作台用到的外部服务。有问题的排在最前面，点一项进去处理。'],
        (companySetup || readOnlyCompany) && ['business', '客户规则', '公司', 'sliders', '产品、客户分级、客户状态和日报时间怎么算。'],
        (companySetup || readOnlyCompany) && ['ai', 'AI 与跟进档案', '公司', 'sparkle', 'AI 的判断要不要人工确认，客户跟进档案存到飞书哪里。'],
        salesAccess && (companySetup || !admin && data?.salesAccountsReady) && ['knowledge', '销售资料库', '公司', 'book', 'AI 写回复时参考的产品和话术资料。'],
        companySetup && ['notify', '通知设置', '公司', 'message', '设置通知通道、播报群和提醒时间。'],
        teamAccounts && ['accounts', '销售账号', '团队', 'users', '查看团队登录方式和账号状态。'],
        data?.qualityReview && ['quality', '行为抽查', '团队', 'shield', 'AI 抽查销售回复里的问题，你确认后才算数。'],
        teamMode && data?.qualityReview && data?.person && ['redline', '红线处置', '团队', 'shield', '销售会话命中红线规则的告警，确认违规、标记整改或误报忽略。'],
      ].filter(Boolean);
      const sectionAlias = { followup: 'ai', people: 'accounts' };

      const initialState = () => {
        const linked = linkedSettingsSection();
        if (linked !== null) return { tab: 'workbench', sub: '', settingsOpen: true, section: linked };
        if (qualityId && data?.qualityReview) return { tab: 'workbench', sub: '', settingsOpen: true, section: 'quality' };
        if (!salesAccess) return { tab: 'workbench', sub: '', settingsOpen: true, section: '' };
        if (companySetup && link.get('setup') === '1') return { tab: 'workbench', sub: '', settingsOpen: true, section: '' };
        if (window.location.hash === '#sales-feishu-master') return { tab: 'reports', sub: 'master', settingsOpen: false, section: '' };
        if (['#sales-daily', '#sales-reports', '#sales-team'].includes(window.location.hash)) {
          return { tab: 'reports', sub: window.location.hash === '#sales-team' && manager ? 'team' : '', settingsOpen: false, section: '' };
        }
        if (linkedSettingsSection() !== null) return { tab: 'workbench', sub: '', settingsOpen: true, section: linkedSettingsSection() };
        return { tab: 'workbench', sub: '', settingsOpen: false, section: '' };
      };
      const init = initialState();
      const [[tab, subView], setRoute] = useState([init.tab, init.sub]);
      const [settingsOpen, setSettingsOpen] = useState(init.settingsOpen);
      const [settingsSection, setSettingsSection] = useState(init.section);
      const [setupError, setSetupError] = useState('');
      const [theme, setTheme] = useState(() => {
        try {
          const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('dsh_sales_theme_v2') : '';
          return ['light', 'dark'].includes(saved) ? saved : 'light';
        } catch { return 'light'; }
      });
      const cycleTheme = () => {
        setTheme(cur => {
          const next = cur === 'light' ? 'dark' : 'light';
          try { if (typeof localStorage !== 'undefined') localStorage.setItem('dsh_sales_theme_v2', next); } catch {}
          return next;
        });
      };
      const themeAttr = theme;
      const themeLabel = theme === 'light' ? '浅色精密' : '深色炭黑';

      const [wecomAccount, setWecomAccount] = useState('');
      const [wecomAccounts, setWecomAccounts] = useState([]);
      const [selectedCustomerId, setSelectedCustomerId] = useState(linkedId);
      const [momentsOpen, setMomentsOpen] = useState(false);
      const [quickShotOpen, setQuickShotOpen] = useState(false);
      const [quickShotCustomerId, setQuickShotCustomerId] = useState('');
      const [cmdkOpen, setCmdkOpen] = useState(false);
      const [cmdkQuery, setCmdkQuery] = useState('');
      const [cmdkIdx, setCmdkIdx] = useState(0);
      const [crmRevision, setCrmRevision] = useState(0);
      const [busy, setBusy] = useState(false);
      const [feedback, setFeedback] = useState(null);
      const [masterReceipts, setMasterReceipts] = useState({});

      const showSelfOnboarding = teamMode && tab === 'onboarding';
      const [enteredFor, setEnteredFor] = useState(null);
      const entered = Boolean(enteredFor && enteredFor === data?.person?.id);
      const onboarding = useOnboarding(salesAccess && teamMode && Boolean(data?.person) && !temporarySalesView &&
        (!manager || showSelfOnboarding || entered), data?.person?.id);
      const onboardingPending = salesAccess && !manager && teamMode && !temporarySalesView && !onboarding.complete && onboarding.steps?.length !== 0 &&
        !(entered && onboarding.canEnterWorkbench) &&
        data?.wecomBindingStatus !== 'verified' && !onboarding.steps?.some(step => step.id === 'wecom' && step.status === 'verified');

      const go = (next, sub = '') => {
        setRoute([next, sub]);
        setSettingsOpen(false);
        setFeedback(null);
        const hash = sub === 'master' ? '#sales-feishu-master'
          : next === 'reports' ? (sub === 'team' ? '#sales-team' : '#sales-reports')
            : '#sales-mine';
        if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
      };
      const selectSection = section => {
        setSettingsSection(section);
        const hash = '#sales-settings' + (section ? '?section=' + encodeURIComponent(section) : '');
        window.history.replaceState(null, '', hash);
      };
      const showSettings = section => {
        setSettingsOpen(true);
        selectSection(section || '');
      };
      const closeSettings = () => {
        setSettingsOpen(false);
        const hash = subView === 'master' ? '#sales-feishu-master' : tab === 'reports' ? '#sales-reports' : '#sales-mine';
        if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
      };

      function exitSelfOnboarding() {
        if (onboarding.canEnterWorkbench) setEnteredFor(data.person.id);
        onboarding.enter();
        const target = new URL(window.location.href);
        target.searchParams.delete('connect');
        window.history.replaceState(null, '', target.pathname + target.search + target.hash);
        go('workbench');
      }

      const standaloneTeamWeb = teamMode && (() => { try { return window.top === window; } catch { return true; } })();
      const openStandaloneBoard = () => {
        try {
          if (window.top && window.top !== window && window.top.location.origin === window.location.origin) {
            window.top.location.hash = '#boss-board';
            return true;
          }
        } catch {}
        if (teamMode) { window.location.assign('/boss-board'); return true; }
        return false;
      };

      useEffect(() => {
        if (!boardAccess) return;
        if (window.location.hash === '#sales-boss-board' || (!salesAccess && !qualityId && linkedSettingsSection() === null)) {
          openStandaloneBoard();
        }
      }, [boardAccess, salesAccess, qualityId]);

      useEffect(() => {
        const onHash = () => {
          if (window.location.hash === '#sales-feishu-master') { setSettingsOpen(false); setRoute(['reports', 'master']); }
          else if (['#sales-daily', '#sales-reports'].includes(window.location.hash)) { setSettingsOpen(false); setRoute(['reports', '']); }
          else if (window.location.hash === '#sales-team' && manager) { setSettingsOpen(false); setRoute(['reports', 'team']); }
          else if (linkedSettingsSection() !== null) { setSettingsSection(linkedSettingsSection()); setSettingsOpen(true); }
          else if (window.location.hash === '#sales-boss-board' && boardAccess) { openStandaloneBoard(); }
        };
        window.addEventListener('hashchange', onHash);
        return () => window.removeEventListener('hashchange', onHash);
      }, [manager, boardAccess]);

      useEffect(() => {
        try {
          if (typeof document !== 'undefined' && document.documentElement) {
            document.documentElement.style.colorScheme = theme;
          }
        } catch {}
      }, [theme]);

      // 全局 Ctrl+K / Cmd+K 快捷命令面板
      useEffect(() => {
        const onKeyDown = event => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
            event.preventDefault();
            setCmdkQuery('');
            setCmdkIdx(0);
            setCmdkOpen(v => !v);
          }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
      }, []);

      const leads = (data?.leads || []).filter(item => item.id !== 'DEMO-001' && !item.feishuPilot);

      async function refresh() {
        const result = await getLead();
        setData(current => ({ ...current, ...result, bootstrap: false }));
        setCrmRevision(v => v + 1);
      }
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

      const needsCustomers = tab === 'reports' || (settingsOpen && ['accounts', 'people'].includes(settingsSection) && admin) || !teamMode;
      useEffect(() => {
        if (!teamMode || !salesAccess || !needsCustomers || !data?.bootstrap || onboardingPending) return;
        let active = true;
        getLead().then(result => {
          if (active) setData(current => ({ ...current, ...result, bootstrap: false }));
        }, error => { if (active) setFeedback({ text: error.message, error: true }); });
        return () => { active = false; };
      }, [salesAccess, needsCustomers, data?.bootstrap, onboardingPending]);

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

      async function triggerMasterUpload(customerId) {
        if (!teamMode || !customerId || busy) return;
        setBusy(true);
        try {
          const { receipt } = await dailyRequest(role, { action: 'master-upload', id: customerId });
          setMasterReceipts(current => ({ ...current, [customerId]: receipt }));
          setFeedback({ text: '已同步该客户记录到飞书客户总表。' });
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        } finally { setBusy(false); }
      }

      if (onboardingPending || showSelfOnboarding) {
        return h('div', { className: 'sales-native', 'data-theme': themeAttr }, h('style', null, styles),
          onboarding.steps?.length ? h(OnboardingSteps, {
            steps: onboarding.steps, name: data.person.name,
            onClose: onLogout, onRetry: onboarding.retry,
            canEnterWorkbench: onboarding.canEnterWorkbench,
            onBack: showSelfOnboarding ? exitSelfOnboarding : undefined, stateError: onboarding.error,
            onEnter: showSelfOnboarding || onboarding.canEnterWorkbench ? exitSelfOnboarding : onboarding.review ? onboarding.enter : undefined,
          })
            : h('section', { className: 'sales-onboarding', 'aria-label': '员工首次登录' },
              h('div', { className: 'sales-onboarding-inner' },
                caption(onboarding.error || '正在读取员工开通状态…', { role: onboarding.error ? 'alert' : 'status' }),
                onboarding.error && button('重试', { onClick: onboarding.retry }),
                showSelfOnboarding && quietButton('返回工作台', { onClick: exitSelfOnboarding }),
                quietButton('退出登录', { onClick: onLogout }))));
      }

      const masterCustomers = data?.customerMaster ? leads : data?.masterCustomers;
      const masterName = data?.customerMaster?.aiTableOnly ? '客户跟进总表' : '飞书客户主表';
      const masterConfigured = data?.customerMaster?.configured ?? Boolean(data?.masterCustomers);
      const canViewDaily = manager || data?.dailyAgents?.some(person => person.id === role);
      const useV2Workbench = Boolean(salesAccess && teamMode && data?.person && !data?.boardOnly);

      const renderSettingsModal = () => {
        if (!settingsOpen) return null;
        const readOnly = content => companySetup ? content : h('fieldset', { className: 'sales-readonly', disabled: true },
          h('p', { className: 'sales-readonly-note' }, '这里只有超级管理员能改，你只能看。'), content);
        const renderSection = section => {
          const back = () => selectSection(admin ? '' : 'accounts');
          return section === 'status' ? h(StatusBlock)
            : section === 'my-followup-location' ? h(MyFollowupLocation, { personName: data?.person?.name })
            : section === 'business' ? readOnly(h(BusinessProfileSettings))
            : section === 'redline' ? h(RedlineBoard, { onCustomer(id) { setSelectedCustomerId(id); go('workbench'); } })
            : section === 'quality' ? h(QualityReviews, { initialId: qualityId, people: new Map(leads.flatMap(item => item.owner?.id ? [[item.owner.id, item.owner.name]] : [])) })
            : section === 'accounts' ? h('div', { className: 'sales-set-stack' },
              companySetup && h(TeamLoginSettings, { onCompanyLogin: () => selectSection('feishu') }),
              companySetup && h(WecomAccountsManager),
              peopleAdmin && h(PeoplePanel, { currentPersonId: data?.person?.id, onChanged: chatSync, onClose: back }),
              companySetup && h(ViewAuditPanel),
              !teamAccounts && h(OwnSalesAccount, { data }))
            : section === 'knowledge' ? h(SalesKnowledgePanel, { onClose: back })
            : section === 'ai' ? h('div', { className: 'sales-set-stack' }, readOnly(h(AiShadowSettings)), companySetup && h(FollowupSettings))
            : null;
        };
        const section = sectionAlias[settingsSection] || settingsSection || '';
        return h(Modal, { title: '设置', variant: 'settings', onClose: closeSettings },
          setupError && caption(setupError, { role: 'alert' }),
          h(SetupWizard, {
            initial: companySetup ? data?.setup : null, admin: companySetup, section, sections: settingsSections,
            onSelect: selectSection, renderSection,
            onClose: closeSettings, onLogout: teamMode ? onLogout : null, onSetupChanged: checkSetupComplete,
          }));
      };

      // 命令面板候选列表
      const cmdkActions = [
        { key: 'act:wb', label: '切到客户工作台', tag: '页面', run: () => go('workbench') },
        { key: 'act:rep', label: '切到日报与飞书总表', tag: '页面', run: () => go('reports') },
        useV2Workbench && { key: 'act:shot', label: '快速上传聊天截图', tag: '动作', run: () => { setQuickShotCustomerId(selectedCustomerId || ''); setQuickShotOpen(true); } },
        useV2Workbench && { key: 'act:mom', label: '打开朋友圈文案生成器', tag: 'AI', run: () => setMomentsOpen(true) },
        data?.qualityReview && { key: 'act:red', label: '打开红线风险处置', tag: '合规', run: () => showSettings('redline') },
        { key: 'act:set', label: '打开系统设置中心', tag: '设置', run: () => showSettings('') },
        { key: 'act:thm', label: '切换主题（当前：' + themeLabel + '）', tag: '外观', run: cycleTheme },
      ].filter(Boolean);
      const qLower = cmdkQuery.trim().toLowerCase();
      const cmdkCustomers = qLower ? leads.filter(c => String(c.name || '').toLowerCase().includes(qLower)).slice(0, 6) : [];
      const cmdkFiltered = qLower ? cmdkActions.filter(a => a.label.toLowerCase().includes(qLower)) : cmdkActions;

      const page = (() => {
        if (!salesAccess) {
          return h('section', { className: 'sales-soft-card' },
            h('strong', null, '当前账号为管理/只读视角'),
            caption('点击右上角「设置」或前往「老板看板」查看全公司数据。'));
        }
        if (tab === 'reports') {
          return h(Fragment, null,
            h('div', { className: 'sales-reports-subbar' },
              h('div', { className: 'sales-chips', role: 'group', 'aria-label': '报表视图切换' },
                h('button', { type: 'button', className: 'sales-chip', 'aria-pressed': subView === '', onClick: () => go('reports', '') }, '每日战报（按企微号）'),
                manager && h('button', { type: 'button', className: 'sales-chip', 'aria-pressed': subView === 'team', onClick: () => go('reports', 'team') }, '团队总览'),
                masterCustomers && h('button', { type: 'button', className: 'sales-chip', 'aria-pressed': subView === 'master', onClick: () => go('reports', 'master') }, masterName))),
            subView === 'team' && manager
              ? h(TeamDashboard, {
                data, admin, masterName,
                onCustomer: id => { setSelectedCustomerId(id); go('workbench'); },
                onSettings: section => showSettings(section === 'wecom' && !companySetup ? 'accounts' : section),
                onReports: view => go('reports', view === 'team' ? 'team' : ''),
                onMaster: masterCustomers ? () => go('reports', 'master') : null,
              })
              : canViewDaily
                ? h(DailyDashboard, {
                  role, masterCustomers, masterConfigured, masterName, masterOpen: subView === 'master',
                  selectedId: selectedCustomerId,
                  canUploadDaily: data?.person?.capabilities?.uploadDaily, timezone: data?.businessTimezone,
                  onBack: () => go('reports', ''),
                  onCustomer: id => { setSelectedCustomerId(id); go('workbench'); },
                })
                : caption('当前身份没有人员日报。'));
        }
        if (useV2Workbench) {
          return h(CrmTodoBoard, {
            revision: crmRevision,
            wecomAccount,
            externalSelectedId: selectedCustomerId,
            onSelectCustomer: setSelectedCustomerId,
            onSyncAccounts: setWecomAccounts,
            onMasterUpload: id => void triggerMasterUpload(id),
            masterReceipts,
            onOpen: id => setSelectedCustomerId(id),
          });
        }
        return h('section', { className: 'sales-soft-card' },
          leads.length > 0
            ? h('ul', { className: 'sales-items' }, ...leads.map(item => h(CustomerRow, { key: item.id, item, manager, selected: item.id === selectedCustomerId, onOpen: setSelectedCustomerId })))
            : h('p', { className: 'sales-empty' }, data ? '暂无客户记录。' : '正在读取客户…'));
      })();

      const wecomLeadsForShot = leads.filter(l => wecomCustomerId(l.id));
      const activeShotTarget = quickShotCustomerId || selectedCustomerId || wecomLeadsForShot[0]?.id || '';
      const activeShotName = leads.find(l => l.id === activeShotTarget)?.name || '当前客户';

      return h('div', { className: 'sales-native', 'data-theme': themeAttr }, h('style', null, styles),
        h('div', { className: 'sales-page' },
          // Harness-Native Single-Row 48px Attio Command Topbar (Exact Boss Board Twin)
          h('header', { className: 'sales-cmdbar' },
            h('div', { className: 'sales-cmdbar-left' },
              h('span', { className: 'sales-brand-pill' },
                h('span', { className: 'sales-brand-dot', 'aria-hidden': true }),
                temporarySalesView ? data.person.name + ' · 销售视角' : '销售工作台'),
              salesAccess && h('span', { className: 'sales-vdiv', 'aria-hidden': true }),
              salesAccess && h('nav', { className: 'sales-tabs', 'aria-label': '销售主视图' },
                h('button', {
                  type: 'button', className: 'sales-tab', 'aria-current': tab === 'workbench' ? 'page' : undefined,
                  onClick: () => go('workbench'),
                }, '客户工作台'),
                h('button', {
                  type: 'button', className: 'sales-tab', 'aria-current': tab === 'reports' ? 'page' : undefined,
                  onClick: () => go('reports'),
                }, '日报与总表'))),

            h('div', { className: 'sales-cmdbar-right' },
              useV2Workbench && wecomAccounts.length > 0 && h('select', {
                className: 'sales-acct-select',
                'aria-label': '按接待企微号筛选',
                value: wecomAccount,
                onChange: event => setWecomAccount(event.target.value),
              },
              h('option', { value: '' }, '全部企微号 (' + wecomAccounts.length + ')'),
              ...wecomAccounts.map(acc => {
                const key = acc.corpId + ':' + acc.userId;
                return h('option', { key, value: key }, (acc.displayName || acc.name || acc.userId) + (acc.customerCount != null ? ' · ' + acc.customerCount : ''));
              })),
              useV2Workbench && h('button', {
                type: 'button', className: 'sales-cmd-btn',
                onClick: () => { setQuickShotCustomerId(selectedCustomerId || ''); setQuickShotOpen(true); },
              }, glyph('camera', 13), '快传截图'),
              useV2Workbench && h('button', {
                type: 'button', className: 'sales-cmd-btn',
                onClick: () => setMomentsOpen(true),
              }, glyph('sparkle', 13), '朋友圈'),
              teamMode && data?.qualityReview && data?.person && h('button', {
                type: 'button', className: 'sales-cmd-btn', 'data-tone': 'danger',
                onClick: () => showSettings('redline'),
              }, glyph('shield', 13), '红线'),
              h('button', {
                type: 'button', className: 'sales-cmd-btn',
                title: '快捷命令面板 (Ctrl+K)',
                onClick: () => { setCmdkQuery(''); setCmdkOpen(true); },
              }, glyph('search', 13), h('span', { className: 'sales-kbd' }, 'Ctrl K')),
              standaloneTeamWeb && boardAccess && h('button', {
                type: 'button', className: 'sales-cmd-btn',
                onClick: () => window.location.assign('/boss-board'),
              }, '老板看板', glyph('arrowUpRight', 12)),
              data?.viewMode && h('button', {
                type: 'button', className: 'sales-cmd-btn', disabled: busy,
                onClick: () => void switchViewMode(),
              }, data.viewMode === 'sales' ? '返回管理员' : '销售视角'),
              h('button', {
                type: 'button', className: 'sales-cmd-btn',
                onClick: () => showSettings(''),
              }, glyph('sliders', 13), '设置'),
              h('button', {
                type: 'button', className: 'sales-cmd-btn', 'data-icon-only': 'true',
                'aria-label': theme === 'light' ? '切换到深色模式' : '切换到浅色模式',
                title: theme === 'light' ? '切换到深色模式' : '切换到浅色模式',
                onClick: cycleTheme,
              }, glyph(theme === 'light' ? 'moon' : 'sun', 13)),
              h('button', {
                type: 'button', className: 'sales-cmd-btn', 'data-icon-only': 'true', disabled: busy || !data,
                'aria-label': '刷新数据', title: '刷新数据',
                onClick: () => void chatSync(),
              }, glyph('refresh', 13)),
              data?.boardOnly && h('a', { className: 'sales-cmd-btn', href: '/sales/team?bind=1' }, '绑定企微'))),

          data?.upgradeMessage && h('p', { className: 'sales-banner', role: 'status' }, data.upgradeMessage),
          feedback && !settingsOpen && caption(feedback.text, { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error }),
          page),

        // Overlay 1: Floating Liquid-Glass Settings Center (renders OVER live blurred workbench!)
        renderSettingsModal(),

        // Overlay 2: Batch 3 Moments v2 Copy & Rhythm Manager
        momentsOpen && h(Modal, { title: '朋友圈管家 v2', onClose: () => setMomentsOpen(false) },
          h('div', { className: 'sales-moments-top' },
            h('div', { style: { display: 'grid', gap: '2px' } },
              h('h2', null, '朋友圈管家 v2'),
              h('span', { className: 'sales-label' }, '4 大教培栏目 · 今日 4 档节拍打卡 · 4:4:2 配比 · 14 天养号')),
            h(CloseButton, { onClose: () => setMomentsOpen(false) })),
          h(MomentsPanel)),

        // Overlay 3: Quick Screenshot Upload Modal
        quickShotOpen && h(Modal, { title: '快传聊天截图', onClose: () => setQuickShotOpen(false) },
          h('div', { className: 'sales-toolbar', style: { marginBottom: '12px' } },
            h('strong', { style: { fontSize: '15px' } }, '快传聊天截图'),
            h(CloseButton, { onClose: () => setQuickShotOpen(false) })),
          wecomLeadsForShot.length > 0 && h('div', { className: 'sales-form', style: { marginBottom: '12px' } },
            h('label', null, '目标企微客户',
              h('select', { value: activeShotTarget, onChange: event => setQuickShotCustomerId(event.target.value) },
                ...wecomLeadsForShot.map(l => h('option', { key: l.id, value: l.id }, l.name))))),
          wecomCustomerId(activeShotTarget)
            ? h(ScreenshotImport, {
              lead: { id: activeShotTarget, name: activeShotName },
              onSaved: () => { setCrmRevision(v => v + 1); },
            })
            : caption('请先在左侧选择一位企微客户，再上传聊天截图。')),

        // Overlay 4: Ctrl+K Quick Command Palette
        cmdkOpen && (() => {
          const allItems = [
            ...cmdkCustomers.map(c => ({ key: 'c:' + c.id, label: c.name, tag: '打开客户', tone: 'blue', run: () => { setSelectedCustomerId(c.id); go('workbench'); } })),
            ...cmdkFiltered.map(act => ({ key: act.key, label: act.label, tag: act.tag, tone: '', run: act.run })),
          ];
          const safeIdx = allItems.length ? Math.min(cmdkIdx, allItems.length - 1) : 0;
          return h(Modal, { title: '快捷命令', variant: 'cmdk', onClose: () => setCmdkOpen(false) },
            h('label', { className: 'sales-search-field' },
              glyph('search', 14),
              h('input', {
                type: 'search', autoFocus: true, value: cmdkQuery,
                placeholder: '搜索客户姓名、或执行快捷命令…',
                onChange: event => { setCmdkQuery(event.target.value); setCmdkIdx(0); },
                onKeyDown: event => {
                  if (!allItems.length) return;
                  if (event.key === 'ArrowDown') { event.preventDefault(); setCmdkIdx(i => (i + 1) % allItems.length); }
                  else if (event.key === 'ArrowUp') { event.preventDefault(); setCmdkIdx(i => (i - 1 + allItems.length) % allItems.length); }
                  else if (event.key === 'Enter') { event.preventDefault(); const pick = allItems[safeIdx]; if (pick) { setCmdkOpen(false); pick.run(); } }
                },
              })),
            h('ul', { className: 'sales-cmdk-list' },
              ...allItems.map((item, idx) => h('li', { key: item.key }, h('button', {
                type: 'button', className: 'sales-cmdk-item', 'data-active': idx === safeIdx ? 'true' : undefined,
                onMouseEnter: () => setCmdkIdx(idx),
                onClick: () => { setCmdkOpen(false); item.run(); },
              }, h('span', null, item.label), h('span', { className: 'sales-pill', 'data-tone': item.tone || undefined }, item.tag))))),
            h('div', { className: 'sales-cmdk-foot' },
              h('span', null, h('span', { className: 'sales-kbd' }, '↑↓'), ' 选择'),
              h('span', null, h('span', { className: 'sales-kbd' }, 'Enter'), ' 打开'),
              h('span', null, h('span', { className: 'sales-kbd' }, 'Esc'), ' 关闭')));
        })());
    }
