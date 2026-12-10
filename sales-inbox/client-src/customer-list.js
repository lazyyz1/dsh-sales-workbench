    const timestamp = value => typeof value === 'number' ? value : Date.parse(value);
    const minutesSince = value => Number.isFinite(timestamp(value)) ? Math.max(0, Math.round((Date.now() - timestamp(value)) / 60000)) : null;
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

    const daysAgo = at => { const n = Date.parse(at); if (!Number.isFinite(n)) return ''; const d = Math.floor((Date.now() - n) / 86400000);
      return d <= 0 ? '今天' : d === 1 ? '昨天' : d + ' 天前'; };
    const monthDay = at => { const d = new Date(at); return Number.isFinite(d.getTime()) ? (d.getMonth() + 1) + '/' + d.getDate() : ''; };
    // 最近一次转到现在这位负责人手里的移交
    const transferIn = item => (item.transfers || []).filter(row => row.to?.id === item.owner?.id).at(-1);
    function CustomerRow({ item, manager, onOpen }) {
      const state = customerState(item);
      const moved = transferIn(item);
      const grade = displayGrade(item);
      const suggested = !grade && /^[SABC]$/.test(item.suggestedGrade || '') ? item.suggestedGrade : '';
      const purchase = item.purchaseRating?.active;
      const recent = recentChatsFor(item);
      const lastIn = [...recent].reverse().find(chat => chat.direction === 'incoming' && chat.text?.trim());
      const facts = item.chatFacts || {};
      const lastIncomingAt = facts.lastIncomingAt || lastIn?.at;
      const desc = item.headline || (lastIn ? '客户：' + lastIn.text.trim() : item.nextStep?.trim() || item.source || '还没聊过');
      const meta = [item.statusReason && (item.statusUncertain ? item.statusReason + '（同步不全）' : item.statusReason), manager && item.owner?.name, purchase?.name, !item.statusReason && (lastIncomingAt ? '客户' + daysAgo(lastIncomingAt) + '回过' : facts.count ? '客户还没回过' : ''),
        facts.count ? '聊了 ' + facts.count + ' 条' : '', item.gradeOrigin === 'legacy' && grade ? '等级是以前定的' : '',
        purchase?.review && '等级要重新看'].filter(Boolean).join(' · ');
      return h('li', null, h('button', { type: 'button', className: 'sales-item sales-customer-row', 'data-hot': state.hot || undefined, onClick: () => onOpen(item.id) },
        avatarTile(item.name),
        h('span', { className: 'sales-item-main' },
          h('span', { className: 'sales-item-title' }, h('span', null, item.name), grade ? gradeLabel(grade) :
            suggested && h('span', { className: 'sales-grade-suggest', title: 'AI 建议的等级，还没确认' }, 'AI 建议 ' + suggested),
            ...crmGradeMarks(item.chatGrade), moved && h('span', { className: 'sales-transfer-tag', title: moved.via + (moved.by ? ' · ' + moved.by + ' 操作' : '') },
              (manager ? (moved.from?.name || '?') + ' → ' + (moved.to?.name || '?') : '从 ' + (moved.from?.name || '?') + ' 转来') + ' · ' + monthDay(moved.at))),
          h('span', { className: 'sales-item-desc sales-row-headline' }, desc),
          meta && h('span', { className: 'sales-row-meta' }, meta)),
        h('span', { className: 'sales-item-side' },
          h('span', { className: 'sales-pill', 'data-tone': state.tone }, state.text),
          // 只是提示：沟通中的重点客户 7 天没上传聊天截图，不拦截任何操作
          item.screenshotUpload?.suggested && h('span', { className: 'sales-pill', 'data-tone': 'blue', title: '这位客户沟通较多，近 7 天没有上传聊天截图' }, '建议上传截图'),
          item.nextAt ? h('span', null, '下次 ' + item.nextAt.slice(5, 10).replace('-', '/')) :
            facts.lastAt && h('span', null, daysAgo(facts.lastAt)))));
    }

    // 被转走的客户：只读，能看到转给了谁、以前最后聊了什么
    function TransferredAwayRow({ row }) {
      return h('li', null, h('details', { className: 'sales-item sales-away-row' },
        h('summary', null, avatarTile(row.name),
          h('span', { className: 'sales-item-main' },
            h('span', { className: 'sales-item-title' }, h('span', null, row.name), h('span', { className: 'sales-transfer-tag', 'data-away': true }, '已转给 ' + (row.to || '?'))),
            h('span', { className: 'sales-row-meta' }, [monthDay(row.at) + ' ' + row.via, row.messages?.length ? '点开看以前的聊天' : '没有聊天记录'].join(' · '))),
          h('span', { className: 'sales-item-side' }, h('span', { className: 'sales-pill', 'data-tone': 'muted' }, '只能看'))),
        row.messages?.length > 0 && h('ul', { className: 'sales-away-chat' }, ...row.messages.map((message, index) =>
          h('li', { key: index, 'data-from': message.direction === 'incoming' ? 'customer' : 'us' },
            h('b', null, message.direction === 'incoming' ? '客户' : '我们'), ' ', message.text)))));
    }

    function SalesPanel(props) {
      if (props.initialData?.hostBootstrap) return h(HostAccountBootstrap, { initial: props.initialData.hostBootstrap,
        onClose: () => window.location.replace(window.location.pathname + window.location.search) });
      return h(SalesWorkbench, props);
    }

    function SalesWorkbench({ view, navigate, initialData, onLogout }) {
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
      // 设置只有一套：「我的」每个人都能改；「公司」「团队」只有超级管理员能改，主管能看客户规则和 AI 设置但不能改
      // 每项：[id, 菜单名, 分组, 图标, 一句话说明]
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
      // 旧链接里的设置项名字，换成新的
      const sectionAlias = { followup: 'ai', people: 'accounts' };
      const initialTab = () => {
        const linked = linkedSettingsSection();
        if (linked !== null) return ['settings', linked];
        if (boardAccess && (qualityId || !salesAccess || window.location.hash === '#sales-boss-board')) return ['boss', ''];
        if (qualityId && data?.qualityReview) return ['settings', 'quality'];
        if (!salesAccess) return ['settings', ''];
        if (window.location.hash === '#sales-team' && manager) return ['team', ''];
        if (window.location.hash === '#sales-reports') return ['daily', ''];
        if (companySetup && link.get('setup') === '1') return ['settings', ''];
        if (window.location.hash === '#sales-feishu-master') return [manager ? 'team' : 'daily', 'master'];
        if (window.location.hash === '#sales-daily') return [manager ? 'team' : 'daily', ''];
        return ['customers', ''];
      };
      const [[tab, subView], setRoute] = useState(initialTab);
      const [settingsSection, setSettingsSection] = useState(() => initialTab()[0] === 'settings' ? initialTab()[1] : '');
      const [settingsReturn, setSettingsReturn] = useState(['customers', '']);
      const [setupError, setSetupError] = useState('');
      const showSelfOnboarding = teamMode && tab === 'onboarding';
      const [enteredFor, setEnteredFor] = useState(null);
      const entered = Boolean(enteredFor && enteredFor === data?.person?.id);
      const onboarding = useOnboarding(salesAccess && teamMode && Boolean(data?.person) && !temporarySalesView &&
        (!manager || showSelfOnboarding || entered), data?.person?.id);
      const onboardingPending = salesAccess && !manager && teamMode && !temporarySalesView && !onboarding.complete && onboarding.steps?.length !== 0 &&
        !(entered && onboarding.canEnterWorkbench) &&
        data?.wecomBindingStatus !== 'verified' && !onboarding.steps?.some(step => step.id === 'wecom' && step.status === 'verified');
      const [openId, setOpenId] = useState(linkedId && initialData?.chatWorkspaceReady ? linkedId : '');
      const [detailId, setDetailId] = useState(linkedId && !initialData?.chatWorkspaceReady ? linkedId : '');
      const [detailPanel, setDetailPanel] = useState('overview');
      const [detailAttempt, setDetailAttempt] = useState(0);
      const [focusedMessage, setFocusedMessage] = useState('');
      const [search, setSearch] = useState('');
      const [momentsOpen, setMomentsOpen] = useState(false);
      const [crmRevision, setCrmRevision] = useState(0);
      const [crmDetailId, setCrmDetailId] = useState('');
      const [queueFilter, setQueueFilter] = useState(() => {
        const linked = initialData?.leads?.find(item => item.id === linkedId);
        return linked && !inCurrentQueue(linked) ? linked.queueStatus : 'current';
      });
      const [gradeFilter, setGradeFilter] = useState('all');
      const [transferFilter, setTransferFilter] = useState('all');
      const [mineOnly, setMineOnly] = useState(false);
      const [busy, setBusy] = useState(false);
      const [feedback, setFeedback] = useState(null);
      const [masterReceipts, setMasterReceipts] = useState({});
      const go = (next, sub = '') => {
        setRoute([next, sub]);
        setOpenId('');
        setFeedback(null);
        const hash = sub === 'master' ? '#sales-feishu-master' : ({
          boss: '#sales-boss-board', daily: '#sales-reports', team: '#sales-team', settings: '#sales-settings',
        })[next] || '#sales-mine';
        if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
      };
      const selectSection = section => {
        setSettingsSection(section);
        const hash = '#sales-settings' + (section ? '?section=' + encodeURIComponent(section) : '');
        window.history.replaceState(null, '', hash);
      };
      const showSettings = section => {
        if (tab !== 'settings') setSettingsReturn([tab, subView]);
        go('settings');
        selectSection(section || '');
      };
      function exitSelfOnboarding() {
        if (onboarding.canEnterWorkbench) setEnteredFor(data.person.id);
        onboarding.enter();
        const target = new URL(window.location.href);
        target.searchParams.delete('connect');
        window.history.replaceState(null, '', target.pathname + target.search + target.hash);
        go('customers');
      }
      const standaloneTeamWeb = teamMode && (() => { try { return window.top === window; } catch { return true; } })();
      const openStandaloneBoard = () => {
        try {
          if (window.top && window.top !== window && window.top.location.origin === window.location.origin) {
            window.top.location.hash = '#boss-board';
            return true;
          }
        } catch {}
        if (teamMode) {
          window.location.assign('/boss-board');
          return true;
        }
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
          if (window.location.hash === '#sales-feishu-master') setRoute([manager ? 'team' : 'daily', 'master']);
          else if (window.location.hash === '#sales-daily') setRoute([manager ? 'team' : 'daily', '']);
          else if (window.location.hash === '#sales-reports') setRoute(['daily', '']);
          else if (window.location.hash === '#sales-team' && manager) setRoute(['team', '']);
          else if (linkedSettingsSection() !== null) {
            setSettingsSection(linkedSettingsSection());
            setRoute(['settings', '']);
          }
          else if (window.location.hash === '#sales-boss-board' && boardAccess) {
            if (!openStandaloneBoard()) setRoute(['boss', '']);
          }
        };
        window.addEventListener('hashchange', onHash);
        return () => window.removeEventListener('hashchange', onHash);
      }, [manager, boardAccess]);

      const leads = (data?.leads || []).filter(item => item.id !== 'DEMO-001' && !item.feishuPilot);
      const agents = data?.agents || [];
      const visible = leads.filter(item => manager ? !mineOnly || item.owner?.id === data?.person?.id : item.owner?.id === role);
      const queueCounts = { current: 0, first: 0, following: 0, reactivate: 0, closed: 0 };
      for (const item of visible) {
        if (Object.hasOwn(queueCounts, item.queueStatus) && item.queueStatus !== 'current') queueCounts[item.queueStatus]++;
        if (inCurrentQueue(item)) queueCounts.current++;
      }
      const filtered = visible.filter(item => queueFilter === 'current' ? inCurrentQueue(item)
        : item.queueStatus === queueFilter);
      const query = search.trim().toLocaleLowerCase();
      const matchesQuery = item => [item.name, item.owner?.name, item.source, item.note, item.contact, item.phone]
        .some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(query));
      const gradeOf = item => /^[SABC]$/.test(displayGrade(item) || '') ? displayGrade(item) : 'none';
      const counted = filtered.filter(item => !item.chatGrade?.nonTarget || !['S','A'].includes(gradeOf(item)));
      const gradeCounts = counted.reduce((counts, item) => ({ ...counts, [gradeOf(item)]: (counts[gradeOf(item)] || 0) + 1 }), {});
      const byGrade = gradeFilter === 'all' ? filtered : counted.filter(item => gradeOf(item) === gradeFilter);
      const away = manager ? [] : data?.transferredAway || [];
      const movedIn = byGrade.filter(item => transferIn(item));
      const byTransfer = transferFilter === 'in' ? movedIn : byGrade;
      const displayed = (query ? byTransfer.filter(matchesQuery) : byTransfer).slice().sort((a, b) =>
        'SABC~'.indexOf(displayGrade(a) || '~') - 'SABC~'.indexOf(displayGrade(b) || '~') ||
        Number(b.chatGrade?.scale === 'chain') - Number(a.chatGrade?.scale === 'chain'));
      const awayShown = query ? away.filter(row => [row.name, row.to].some(value => String(value || '').toLocaleLowerCase().includes(query))) : away;
      const lead = leads.find(item => item.id === (detailId || openId));
      const conversation = leads.find(item => item.id === openId);
      async function readFullCustomer(id, signal) {
        const { lead: full } = await salesApi('customers?id=' + encodeURIComponent(id), null, signal);
        if (full?.id !== id) throw new Error('客户详情暂时不可用');
        return full;
      }
      const compactDetail = teamMode && detailId && lead?._compact ? lead : null;
      useEffect(() => {
        if (!compactDetail) return;
        const controller = new AbortController();
        readFullCustomer(compactDetail.id, controller.signal).then(full => {
          if (controller.signal.aborted) return;
          // A refresh or a successful edit may have replaced this exact list row while loading.
          setData(current => ({ ...current, leads: current.leads.map(item => item === compactDetail ? full : item) }));
        }).catch(error => {
          if (controller.signal.aborted) return;
          if (error.status === 404) {
            setData(current => ({ ...current, leads: current.leads.filter(item => item !== compactDetail) }));
            setDetailId('');
          }
          setFeedback({ text: error.message, error: true, failedDetail: compactDetail });
        });
        return () => controller.abort();
      }, [compactDetail, detailAttempt]);

      async function refresh(expectedLead = lead) {
        const result = await getLead();
        // Refresh an open detail in place so a saved form keeps its current tab.
        const row = teamMode && detailId && lead && !lead._compact && result.leads?.find(item => item.id === detailId);
        let full;
        if (row?._compact) {
          try { full = await readFullCustomer(detailId); }
          catch { /* Publish the fresh list; the detail loader handles removal or retry. */ }
        }
        setData(current => {
          const next = { ...current, ...result, bootstrap: false };
          if (!full) return next;
          const latest = current.leads.find(item => item.id === detailId);
          if (!latest) return { ...next, leads: next.leads.filter(item => item !== row) };
          const saved = latest !== expectedLead && !latest._compact && latest.owner?.id === full.owner?.id &&
            latest.capabilities?.edit === full.capabilities?.edit;
          return { ...next, leads: next.leads.map(item => item === row ? (saved ? latest : full) : item) };
        });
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
      const needsCustomers = ['customers', 'team'].includes(tab) || subView === 'master' ||
        tab === 'settings' && ['accounts', 'people'].includes(settingsSection) && admin;
      useEffect(() => {
        if (!teamMode || !salesAccess || !needsCustomers || !data?.bootstrap || onboardingPending) return;
        let active = true;
        getLead().then(result => {
          if (active) {
            if (linkedId) {
              const linked = result.leads?.find(item => item.id === linkedId);
              if (linked && !inCurrentQueue(linked)) setQueueFilter(linked.queueStatus);
            }
            setData(current => ({ ...current, ...result, bootstrap: false }));
          }
        }, error => { if (active) setFeedback({ text: error.message, error: true }); });
        return () => { active = false; };
      }, [salesAccess, needsCustomers, data?.bootstrap, onboardingPending, linkedId]);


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
          setFeedback({ text: action === 'sync' ? '飞书客户表 · ' + result.lead.feishuSync : '跟进已保存。' });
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

      const masterCustomers = data?.customerMaster ? leads : data?.masterCustomers;
      const masterName = data?.customerMaster?.aiTableOnly ? '客户跟进总表' : '飞书客户主表';
      const masterConfigured = data?.customerMaster?.configured ?? Boolean(data?.masterCustomers);
      const canViewDaily = manager || data?.dailyAgents?.some(person => person.id === role);
      const tabs = [
        salesAccess && ['customers', '客户'],
        salesAccess && teamMode && data?.person && !data?.boardOnly && ['todo', '待办'],
        salesAccess && ['daily', '日报'],
        salesAccess && manager && ['team', '团队'],
        ['settings', '设置'],
      ].filter(Boolean);

      const closeDetail = () => { setDetailId(''); setFeedback(null); if (tab === 'todo') setCrmRevision(value => value + 1); };
      const detailModal = lead && detailId && h(Modal, { title: '客户详情', onClose: closeDetail },
        compactDetail ? feedback?.failedDetail === compactDetail
          ? h('div', null, caption(feedback.text, { role: 'alert' }),
            quietButton('重试', { onClick: () => { setFeedback(null); setDetailAttempt(value => value + 1); } }))
          : h('p', { className: 'sales-empty', role: 'status' }, '正在加载客户详情…')
        : h(CustomerDetail, { key: lead.id, lead, agents, role, busy, onSubmit: submit,
          onDealSaved: async result => {
            if (result.lead) setData(current => ({ ...current,
              leads: current.leads.map(item => item.id === result.lead.id ? result.lead : item) }));
            await refresh(result.lead || lead);
          },
          // 「客户状态」里改了阶段、评级、下一步后，重读客户，让概览、标题和列表跟着变
          onCrmChanged: () => void refresh(lead).catch(() => undefined),
          onClose: closeDetail, initialPanel: detailPanel, feedback, phoneUnavailable: data?.transcriptionAvailable === false,
          onOpenChat: data?.chatWorkspaceReady ? message => { closeDetail(); openCustomer(lead.id, typeof message === 'string' ? message : ''); } : null,
          onRevokeBackfill: eventId => void commit('revoke-backfill', { eventId }),
          dailyAgents: teamMode ? data.dailyAgents : null, readOnly: manager && lead.capabilities?.edit !== true,
          gradingReady: data?.gradeSuggestionReady,
          timezone: data?.businessTimezone,
          onMasterUpload: teamMode && (!manager || lead.capabilities?.edit === true) ? () => void commit('master-upload') : null,
          masterReceipt: masterReceipts[lead.id] || null }));

      const closeSettings = () => {
        if (!salesAccess) {
          selectSection('');
          if (boardAccess) go('boss');
          return;
        }
        if (onboardingPending) go('customers');
        else go(...settingsReturn);
      };
      if (tab === 'settings') {
        // 主管看公司规则：整块只读
        const readOnly = content => companySetup ? content : h('fieldset', { className: 'sales-readonly', disabled: true },
          h('p', { className: 'sales-readonly-note' }, '这里只有超级管理员能改，你只能看。'), content);
        const renderSection = section => {
          const back = () => selectSection(admin ? '' : 'accounts');
            return section === 'status' ? h(StatusBlock)
            : section === 'my-followup-location' ? h(MyFollowupLocation, { personName: data?.person?.name })
            : section === 'business' ? readOnly(h(BusinessProfileSettings))
            : section === 'redline' ? h(RedlineBoard, { onCustomer(id) { go('customers'); setDetailPanel('status'); setDetailId(id); } })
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
        const sections = settingsSections;
        const section = sectionAlias[settingsSection] || settingsSection || '';
        return h('div', { className: 'sales-native' }, h('style', null, styles),
          h(Modal, { title: '设置', variant: 'settings', onClose: closeSettings },
            setupError && caption(setupError, { role: 'alert' }),
            h(SetupWizard, { initial: companySetup ? data?.setup : null, admin: companySetup, section, sections,
              onSelect: selectSection, renderSection,
              onClose: closeSettings, onLogout: teamMode ? onLogout : null, onSetupChanged: checkSetupComplete })));
      }
      if (onboardingPending || showSelfOnboarding) return h('div', { className: 'sales-native' }, h('style', null, styles),
        onboarding.steps?.length ? h(OnboardingSteps, { steps: onboarding.steps, name: data.person.name,
          onClose: onLogout, onRetry: onboarding.retry,
          canEnterWorkbench: onboarding.canEnterWorkbench,
          onBack: showSelfOnboarding ? exitSelfOnboarding : undefined, stateError: onboarding.error,
          onEnter: showSelfOnboarding || onboarding.canEnterWorkbench ? exitSelfOnboarding : onboarding.review ? onboarding.enter : undefined })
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
                customer: lead, cachedAt: lead._compact ? lead.chatFacts : lead.chatFacts?.version ?? lead.profile?.chatsUpdatedAt, initialTab: 'portrait', initialMessage: focusedMessage,
                onOpenDetail: () => { setDetailPanel('overview'); setDetailId(lead.id); },
                onOpenPhone: () => { setDetailPanel('phone'); setDetailId(lead.id); },
                // 聊天只靠截图入档：名下企微客户在工作区顶部直接上传，打开详情的「聊天记录」核对保存
                onUploadShots: teamMode && lead.capabilities?.edit === true && wecomCustomerId(lead.id)
                  ? () => { setDetailPanel('chat'); setDetailId(lead.id); } : undefined,
                phoneUnavailable: data?.transcriptionAvailable === false }))),
          detailModal);
      }

      const page = (() => {
        if (data?.bootstrap && (subView === 'master' || tab === 'customers')) {
          return feedback?.error ? quietButton('重新读取客户', { disabled: busy, onClick: () => void chatSync() })
            : caption('正在读取客户…', { role: 'status' });
        }
        if (tab === 'boss' && boardAccess) {
          return h(BossBoard, { onCustomer: id => { go('customers'); openCustomer(id); }, qualityId, onQuality: setQualityId });
        }
        if (tab === 'team' && !subView) {
          return manager && h(TeamDashboard, { data, admin, masterName,
            onCustomer: id => { go('customers'); openCustomer(id); },
            onSettings: section => showSettings(section === 'wecom' && !companySetup ? 'accounts' : section),
            onReports: view => go(view), onMaster: masterCustomers ? () => go('team', 'master') : null });
        }
        if (tab === 'daily' || tab === 'team') {
          return h(Fragment, null,
            masterCustomers && !manager && subView !== 'master' && h('div', { className: 'sales-report-master' },
              quietButton(masterName, { onClick: () => go(tab, 'master') })),
            canViewDaily ? h(DailyDashboard, { role, masterCustomers, masterConfigured, masterName, masterOpen: subView === 'master', selectedId: lead?.id,
              canUploadDaily: data?.person?.capabilities?.uploadDaily, timezone: data?.businessTimezone, onBack: () => go(tab),
              onCustomer(id) { go('customers'); setDetailPanel('overview'); setDetailId(id); } })
              : caption('当前身份没有人员日报。'));
        }
        if (tab === 'todo') {
          return h(CrmTodoBoard, { revision: crmRevision, onOpen(id) {
            if (leads.some(item => item.id === id)) { setDetailPanel('status'); setDetailId(id); }
            else setCrmDetailId(id);
          } });
        }
        // 客户列表
        return h(Fragment, null,
          h('div', { className: 'sales-toolbar' },
            h('div', { className: 'sales-chips', role: 'group', 'aria-label': '客户状态筛选' },
              ...Object.entries({ current: '全部在跟', following: '跟进中', reactivate: '待二次激活', closed: '已结束', first: '刚加上' }).map(([key, label]) => h('button', { key, type: 'button', className: 'sales-chip',
                'aria-pressed': queueFilter === key, disabled: busy, onClick: () => setQueueFilter(key) },
              label, h('small', null, queueCounts[key])))),
            h('label', { className: 'sales-search-field' }, searchIcon({ size: 14 }), h('input', { type: 'search', placeholder: '搜索客户、备注、手机号', 'aria-label': '搜索客户',
              value: search, onChange: event => setSearch(event.target.value) }))),
          manager && h('div', { className: 'sales-grade-filter', role: 'group', 'aria-label': '看谁的客户' }, h('span', null, '范围'),
            ...[[false, '全员'], [true, '只看我的']].map(([value, label]) => h('button', { key: label, type: 'button', className: 'sales-grade-chip',
              'aria-pressed': mineOnly === value, onClick: () => setMineOnly(value) }, label))),
          h('div', { className: 'sales-grade-filter', role: 'group', 'aria-label': '按等级筛选' }, h('span', null, '等级'),
            ...[['all', '全部', filtered.length], ['S', 'S', gradeCounts.S], ['A', 'A', gradeCounts.A], ['B', 'B', gradeCounts.B], ['C', 'C', gradeCounts.C], ['none', '还没定', gradeCounts.none]]
              .map(([key, label, count]) => h('button', { key, type: 'button', className: 'sales-grade-chip', 'data-grade': key, 'aria-pressed': gradeFilter === key,
                onClick: () => setGradeFilter(key) }, label, h('small', null, count || 0)))),
          (movedIn.length > 0 || away.length > 0 || transferFilter !== 'all') && h('div', { className: 'sales-grade-filter', role: 'group', 'aria-label': '按移交筛选' }, h('span', null, '移交'),
            ...[['all', '全部', null], ['in', manager ? '移交过的' : '转来的', movedIn.length], ...(manager ? [] : [['away', '转走的', away.length]])]
              .map(([key, label, count]) => h('button', { key, type: 'button', className: 'sales-grade-chip', 'aria-pressed': transferFilter === key,
                onClick: () => setTransferFilter(key) }, label, count != null && h('small', null, count)))),
          transferFilter === 'away' ? (awayShown.length ? h('ul', { className: 'sales-items' }, ...awayShown.map(row => h(TransferredAwayRow, { key: row.id, row })))
            : h('p', { className: 'sales-empty' }, '没有被转走的客户。')) :
          displayed.length ? h('ul', { className: 'sales-items' }, ...displayed.map(item => h(CustomerRow, { key: item.id, item, manager, onOpen: openCustomer })))
            : h('p', { className: 'sales-empty' }, data ? (query ? '没有找到符合条件的客户。' : '暂无「' + (queueLabels[queueFilter] || '刚加上') + '」客户。') : '正在读取客户…'),
          caption(transferFilter === 'away' ? '这些客户已经被移交给别的同事，只能看，不能再跟进。' : manager ? (mineOnly ? '只显示你自己名下的客户。' : '你能看到全员的客户。') : '只显示你名下的客户。'));
      })();

      return h('div', { className: 'sales-native' }, h('style', null, styles),
        h('div', { className: 'sales-page' },
          h('header', { className: 'sales-page-head' },
            h('div', { className: 'sales-page-title' }, h('h1', null, '销售'), h('p', { className: 'sales-subtitle' },
              temporarySalesView ? data.person.name + ' · 销售视角' : '新客户、回复速度、跟进和日报，都在这里')),
            tab === 'customers' && h('div', { className: 'sales-actions' },
              standaloneTeamWeb && boardAccess && quietButton('老板看板 ↗', { onClick: () => window.location.assign('/boss-board') }),
              data?.viewMode && button(data.viewMode === 'sales' ? '返回管理员视角' : '进入销售视角',
                { disabled: busy, onClick: () => void switchViewMode() }),
              teamMode && salesAccess && data?.person && !data?.boardOnly && button('朋友圈文案', { onClick: () => setMomentsOpen(true) }),
              button(busy ? '刷新中…' : '刷新', { disabled: busy || !data, onClick: () => void chatSync() })),
            data?.boardOnly && h('a', { href: '/sales/team?bind=1' }, '绑定企微')),
          data?.upgradeMessage && h('p', { className: 'sales-banner', 'data-tone': 'orange', role: 'status' }, data.upgradeMessage),
          h('nav', { className: 'sales-tabs', 'aria-label': '销售页面' }, ...tabs.map(([id, label, badge]) =>
            h('button', { key: id, type: 'button', className: 'sales-tab', 'aria-current': tab === id ? 'page' : undefined,
              onClick: () => id === 'settings' ? showSettings() : go(id) },
              label, badge ? h('small', null, badge) : null))),
          feedback && tab !== 'settings' && caption(feedback.text, { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error }),
          page),
        detailModal,
        crmDetailId && h(Modal, { title: '客户状态', onClose: () => { setCrmDetailId(''); setCrmRevision(value => value + 1); } },
          h('div', { className: 'sales-v2-modal-head' }, h(CloseButton, { onClose: () => { setCrmDetailId(''); setCrmRevision(value => value + 1); } })),
          h('div', { className: 'sales-v2-modal' }, h('h2', null, '客户状态'),
            h(CrmStatusPanel, { id: crmDetailId, key: crmDetailId, canEdit: true }))),
        momentsOpen && h(Modal, { title: '朋友圈文案', onClose: () => setMomentsOpen(false) },
          h('div', { className: 'sales-v2-modal-head' }, h(CloseButton, { onClose: () => setMomentsOpen(false) })),
          h(MomentsPanel)));
    }
