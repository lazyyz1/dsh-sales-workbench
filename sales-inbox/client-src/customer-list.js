    const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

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

    // R-01: 按客户 ID key 彻底隔离单个客户的军师上下文、计划草稿与截图上传器；切客立即卸载销毁，杜绝跨客计划串写
    function CoachCustomerSession({
      employeeId,
      currentId,
      card,
      canShot,
      activeSeed,
      onConsumeSeed,
      onOpenCustomer,
      onOpenPicker,
      onRemoveCustomer,
      hydratedConv = null,
      resetNonce = 0,
      transitionNote = '',
      onConversationChange,
      onSessionRevoked,
      facts = null,
      onRunningChange,
      onMaterialChanged,
      onCustomerRevoked,
      onLocate = null,
    }) {
      const [batches, setBatches] = useState([]);
      const [mediaRevision, setMediaRevision] = useState(0);
      const [staleCheckNonce, setStaleCheckNonce] = useState(0);
      const [sessionRevoked, setSessionRevoked] = useState(false);
      // 服务端复核过的历史截图批次，附带进下一轮军师。
      const [contextBatches, setContextBatches] = useState([]);
      const shotPickerRef = useRef(null);
      const shotUploadRef = useRef(null);
      const plan = useCustomerPlan({
        id: currentId,
        customerName: card.name || '',
        editable: !sessionRevoked,
        revision: mediaRevision,
        ready: true,
        onChanged: () => setMediaRevision(n => n + 1),
      });
      useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
        const onUpdated = event => {
          if (event?.detail?.id === currentId) {
            setMediaRevision(n => n + 1);
            setStaleCheckNonce(n => n + 1);
            plan.refresh();
          }
        };
        window.addEventListener('sales-customer-updated', onUpdated);
        return () => window.removeEventListener('sales-customer-updated', onUpdated);
      }, [currentId]);
      const planRevoked = Boolean(plan.error && ([401, 403, 404].includes(plan.error.status) ||
        Boolean(v2Revocation(plan.error.code)) || ['READ_ONLY', 'CONTACT_RESTRICTED'].includes(plan.error.code)));
      const allowWrite = !sessionRevoked && !planRevoked;
      const screenshotSlot = canShot && allowWrite ? h(ScreenshotImport, {
        key: 'coach-shots:' + currentId,
        lead: { id: currentId, name: card.name },
        quickShotPicker: shotPickerRef,
        triggerUploadRef: shotUploadRef,
        compact: true,
        hideTrigger: true,
        onReuse: ids => setContextBatches(list => [...new Set([...list, ...ids])]),
        onEvidenceRevoked: id => {
          setBatches(list => list.filter(batch => batch.batchId !== id));
          setContextBatches(list => list.filter(item => item !== id));
          setMediaRevision(n => n + 1);
          setStaleCheckNonce(n => n + 1);
        },
        onSaved: receipt => {
          if (receipt?.batchId) {
            setBatches(list => list.some(b => b.batchId === receipt.batchId)
              ? list : [...list, { batchId: receipt.batchId, count: Number(receipt.insertedCount) || 0 }]);
          }
          setMediaRevision(n => n + 1);
          plan.refresh();
          onMaterialChanged?.();
        },
      }) : null;
      return h(Fragment, null,
        h(CoachChatPanel, {
          key: 'standalone-coach:' + currentId,
          employeeId,
          customerId: currentId,
          card,
          facts,
          onRunningChange,
          plan,
          canShot: Boolean(canShot && allowWrite),
          batches,
          setBatches,
          contextBatches,
          setContextBatches,
          screenshotSlot,
          seedTrigger: activeSeed,
          onSeedUsed: () => onConsumeSeed?.(),
          onRevoked: code => {
            setSessionRevoked(true);
            if (v2Revocation(code) === 'session') onSessionRevoked?.(code);
            else onCustomerRevoked?.(code);
          },
          onAttachScreenshot: canShot && allowWrite ? () => shotPickerRef.current?.click() : undefined,
          onPasteImages: canShot && allowWrite ? files => void shotUploadRef.current?.(files) : undefined,
          onCreatePlan: allowWrite && plan.canCreate && !plan.locked ? (text, onCreated) => {
            const suggestion = {
              kind: 'check',
              title: text.trim().split(/[。\n]/)[0].trim().slice(0, 100) || '核对军师建议',
              quote: text.slice(0, 240),
              reason: '来自军师的建议，保存前可修改。默认仅内部核对。',
            };
            plan.edit({
              action: 'create',
              suggestion: true,
              onCreated,
              choices: [{ ...suggestion, form: planInitial(suggestion, false, crmToday(plan.data?.serverNow)) }],
            });
          } : null,
          onOpenCustomer,
          onLocate,
          onOpenPicker,
          onRemoveCustomer,
          hydratedConv,
          resetNonce,
          staleCheckNonce,
          transitionNote,
          onConversationChange,
        }),
        plan.editor);
    }

    function coachEntryFor(customerId, question, resume) {
      if (!customerId) return null;
      const text = typeof question === 'string' ? question.trim() : '';
      if (!text && resume?.customerId === customerId) return { resume };
      return { seed: { id: coachRequestId(), customerId, question: text } };
    }

    // 独立对话式「AI 军师」工作页：选了客户就带客户资料，没选客户只查知识库；
    // 勿扰与只读客户严格提示限制、绝不自动切到无客户提问；切客卸载子会话防串写
    function CoachModuleHost({ employeeId, selectedId, onSelectCustomer, onOpenCustomer, coachSeed = null, onConsumeSeed = null, resume = null, onResumeUsed = null }) {
      const [currentId, setCurrentId] = useState(() => coachSeed?.customerId || resume?.customerId || selectedId || '');
      const [detailState, setDetailState] = useState({ id: '', data: null, loading: false, error: '' });
      const [pickerOpen, setPickerOpen] = useState(false);
      const [historyOpen, setHistoryOpen] = useState(false);
      const [activeConversationId, setActiveConversationId] = useState('');
      const [hydratedConv, setHydratedConv] = useState(null);
      const [resetNonce, setResetNonce] = useState(0);
      const [transitionNote, setTransitionNote] = useState('');
      const [hostLocked, setHostLocked] = useState('');
      // selectedId 仅表示本次显式入口。客户列表的焦点不驱动军师会话。
      const [replyMode, setReplyMode] = useState(Boolean(currentId));
      const resumeRef = useRef(null);
      const detailScopeRef = useRef(null);
      const convNonceRef = useRef(0);
      // 画像栏：宽屏常驻右侧可收起，内容区较窄时改为浮层、默认收起
      const [railOpen, setRailOpen] = useState(true);
      const [railFloatOpen, setRailFloatOpen] = useState(false);
      const [narrow, setNarrow] = useState(false);
      const [railSeed, setRailSeed] = useState(null);
      const [running, setRunning] = useState(false);
      const [revoked, setRevoked] = useState(null);
      const [factsRevision, setFactsRevision] = useState(0);
      const shellRef = useRef(null);

      useEffect(() => {
        const node = shellRef.current;
        if (!node || typeof ResizeObserver !== 'function') return;
        const observer = new ResizeObserver(() => setNarrow(node.clientWidth < 900));
        observer.observe(node);
        return () => observer.disconnect();
      }, []);

      // 看完原文回来，恢复刚才的对话；带着新问题过来时按新对话处理
      useEffect(() => {
        if (!resume) return;
        onResumeUsed?.();
        if (!resume.conversationId || coachSeed || resume.customerId !== currentId) return;
        const controller = new AbortController();
        resumeRef.current = controller;
        v2Request('/coach/conversations/' + encodeURIComponent(resume.conversationId), { signal: controller.signal })
          .then(conv => {
            if (!controller.signal.aborted && conv?.customerId === resume.customerId && conv.conversationId === resume.conversationId) openHistoryConversation(conv);
          })
          .catch(() => {
            if (!controller.signal.aborted) setTransitionNote('刚才的对话没能恢复，可在「历史」中打开');
          });
        return () => controller.abort();
      }, []);

      useEffect(() => {
        setRailFloatOpen(false);
        setRailSeed(null);
        setRevoked(null);
        if (!currentId || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
        const onUpdated = event => { if (event?.detail?.id === currentId) setFactsRevision(n => n + 1); };
        window.addEventListener('sales-customer-updated', onUpdated);
        return () => window.removeEventListener('sales-customer-updated', onUpdated);
      }, [currentId]);

      function loadCustomerDetail(targetId, signal) {
        if (!targetId) {
          setDetailState({ id: '', data: null, loading: false, error: '' });
          return;
        }
        setDetailState({ id: targetId, data: null, loading: true, error: '' });
        v2Request('/customers/' + encodeURIComponent(targetId), { signal })
          .then(res => {
            if (signal?.aborted) return;
            if (!res?.customer || res.customer.id !== targetId) {
              setDetailState({ id: targetId, data: null, loading: false, error: '客户资料不一致，请重新读取。' });
              return;
            }
            setDetailState({ id: targetId, data: res, loading: false, error: '' });
          })
          .catch(failure => {
            if (signal?.aborted) return;
            if (v2Revocation(failure?.code) === 'session') {
              setHostLocked(failure.message || '登录状态已失效，请刷新页面后重试。');
              setDetailState({ id: targetId, data: null, loading: false, error: '' });
              return;
            }
            setDetailState({ id: targetId, data: null, loading: false, error: failure.status === 404 ? '客户已转交或不在你名下，无法继续提问。' : failure.message || '读取客户详情失败，请重试。' });
          });
      }

      useEffect(() => {
        const controller = new AbortController();
        detailScopeRef.current = controller;
        loadCustomerDetail(currentId, controller.signal);
        return () => controller.abort();
      }, [currentId]);

      function selectCustomer(item) {
        setPickerOpen(false);
        const nextId = item?.id || '';
        if (!nextId || nextId === currentId) return;
        startNewChat();
        setReplyMode(true);
        const nextName = visTitle(item);
        setDetailState({ id: nextId, data: null, loading: true, error: '' });
        setCurrentId(nextId);
        setTransitionNote('已切换为「' + nextName + '」，已开始新对话');
        onSelectCustomer?.(nextId);
      }

      function switchMode(reply) {
        if (hostLocked || reply === replyMode) return;
        startNewChat();
        setCurrentId('');
        setReplyMode(reply);
        if (currentId) setTransitionNote('已移除客户，改为仅查知识库的新对话');
      }

      function startNewChat() {
        resumeRef.current?.abort();
        onConsumeSeed?.();
        setRailSeed(null);
        setHistoryOpen(false);
        setPickerOpen(false);
        setHydratedConv(null);
        setActiveConversationId('');
        setTransitionNote('');
      }

      function openHistoryConversation(conv) {
        startNewChat();
        setReplyMode(coachReplyHistory(conv));
        const targetCid = typeof conv?.customerId === 'string' && conv.customerId ? conv.customerId : '';
        convNonceRef.current += 1;
        setHydratedConv({ nonce: convNonceRef.current, conv });
        setTransitionNote('');
        setActiveConversationId(conv?.conversationId || '');
        if (targetCid !== currentId) {
          setDetailState({ id: targetCid, data: null, loading: Boolean(targetCid), error: '' });
          setCurrentId(targetCid);
          if (targetCid) {
            onSelectCustomer?.(targetCid);
          }
        }
      }

      const detail = detailState.id === currentId ? detailState.data : null;
      const card = detail?.customer && detail.customer.id === currentId ? detail.customer : null;
      const actions = detail?.access?.actions;
      const lost = revoked?.id === currentId ? revoked : null;
      const restricted = Boolean(card?.contactRestricted || lost?.code === 'CONTACT_RESTRICTED');
      const canEdit = Boolean(detail && card && !detail.readOnly && detail.canEdit === true &&
        !card.readOnly && card.canEdit !== false);
      const canCoach = Boolean(canEdit && !restricted && !lost && actions?.coach === true);
      const canShot = Boolean(canCoach && workbenchCustomerId(currentId) &&
        actions?.uploadScreenshot === true && actions?.confirmScreenshot === true);
      const detailPending = Boolean(currentId && (detailState.loading || detailState.id !== currentId));
      const detailError = currentId && !detailPending && detailState.id === currentId ? detailState.error : '';
      const activeSeed = coachSeed && (!coachSeed.customerId || coachSeed.customerId === currentId) ? coachSeed : null;
      const blockedCustomerName = card ? visTitle(card) : '当前客户';
      const showRail = Boolean(canCoach && !hostLocked);
      const facts = useCustomerFactsProfile(showRail ? currentId : '', factsRevision);
      const railShown = showRail && (narrow ? railFloatOpen : railOpen);
      const toggleRail = () => (narrow ? setRailFloatOpen : setRailOpen)(cur => !cur);
      const openCustomer = (id, source = null) => onOpenCustomer?.(id, { source, conversationId: activeConversationId });
      const askFromRail = canCoach ? label => {
        setRailFloatOpen(false);
        setRailSeed({ id: 'rail:' + Date.now(), customerId: currentId, question: coachGapQuestion(label) });
      } : null;

      return h('section', { className: 'sales-visual cx-shell', 'aria-label': 'AI 军师', ref: shellRef, 'data-mode': replyMode ? 'reply' : 'kb', 'data-narrow': narrow || undefined },
        h('header', { className: 'cx-topbar' },
          h('div', { className: 'cx-modes', role: 'group', 'aria-label': 'AI 军师功能分区' },
            ...[[false, '业务知识库问答', '查业务', '查产品、报价、政策与红线 · 不绑客户'],
              [true, '聊单回复助手', '帮聊单', '上传聊天截图或关联客户，帮你写回复']].map(([isReply, name, badge, hint]) =>
              h('button', { key: name, type: 'button', className: 'cx-mode', 'data-kind': isReply ? 'reply' : 'kb',
                disabled: Boolean(hostLocked), 'aria-pressed': replyMode === isReply, onClick: () => switchMode(isReply) },
                visIcon(isReply ? 'message-circle' : 'file-description', 19),
                h('span', null, h('strong', null, name), h('b', null, badge), h('small', null, hint))))),
          h('div', { className: 'cx-topbar-actions' },
            visButton('新对话', () => { startNewChat(); setResetNonce(n => n + 1); }, 'plain', 'plus', { disabled: Boolean(hostLocked || (currentId && !canCoach)) }),
            visButton('历史', () => setHistoryOpen(cur => !cur), 'plain', 'history', {
              disabled: Boolean(hostLocked),
              'aria-label': '历史对话',
              'aria-expanded': historyOpen,
            }),
            showRail && visButton('看画像', toggleRail, railShown ? 'plain blue' : 'plain', 'user', {
              'aria-expanded': railShown,
              'aria-controls': 'coach-profile-rail',
            }))),

        !hostLocked && !replyMode && h('div', { className: 'cx-context' },
          h('strong', null, '仅检索公司官方知识库'),
          ...['官方价目与档位', '课程与交付方案', '销售制度与红线'].map(label => h('span', { className: 'cx-scope', key: label }, label)),
          visButton('要帮具体客户写回复？切到聊单助手 →', () => switchMode(true), 'txt')),
        !hostLocked && replyMode && !currentId && h('div', { className: 'cx-context' },
          h('strong', null, '未绑客户 · 临时聊单分析'),
          ...['直接传聊天截图', '官方知识库 + 实战打法', '不写入客户档案'].map(label => h('span', { className: 'cx-scope', key: label }, label)),
          visButton('关联客户', () => setPickerOpen(true), 'plain', 'user')),
        showRail && h('div', { className: 'cx-context' },
          h('strong', { className: 'cut', title: visTitle(card) }, '当前聊单客户：' + visTitle(card)),
          visGrade(card), visPill(crmStages[card.stage] || '阶段待核'),
          h('span', null, '已结合：客户画像 · 官方知识库 · 成交案例战法'),
          visButton('切换客户', () => setPickerOpen(true), 'plain', 'chevron-down')),
        h('div', { className: 'cx-main' }, hostLocked
          ? h('div', { className: 'cx-body' },
            h('div', { className: 'cx-stream' },
              h('div', { className: 'cx-stream-inner' },
                h('section', { className: 'cx-state-card', 'data-tone': 'warn', role: 'alert' },
                  h('strong', null, '暂不可使用 AI 军师'),
                  h('p', null, hostLocked)))))
          : !currentId
            ? h(CoachChatPanel, {
              key: replyMode ? 'coach-session:unlinked' : 'coach-session:general',
              coachMode: replyMode ? 'reply' : 'knowledge',
              onOpenPicker: () => setPickerOpen(true),
              recentSlot: replyMode ? h(CoachRecentCustomers, { onPick: selectCustomer, onRevoked: setHostLocked }) : null,
              employeeId,
              customerId: null,
              card: null,
              plan: null,
              canShot: false,
              seedTrigger: activeSeed,
              onSeedUsed: () => onConsumeSeed?.(),
              onOpenCustomer: openCustomer,
              hydratedConv: hydratedConv && !hydratedConv.conv?.customerId ? hydratedConv : null,
              resetNonce,
              transitionNote,
              onConversationChange: setActiveConversationId,
              onRevoked: code => setHostLocked(v2Messages[code] || '当前会话或权限已变更，暂不可使用 AI 军师。'),
            })
            : currentId && card && canCoach
              ? h(CoachCustomerSession, {
                key: 'coach-session:' + currentId,
                employeeId,
                currentId,
                card,
                canShot,
                activeSeed: railSeed || activeSeed,
                onConsumeSeed: () => { if (railSeed) setRailSeed(null); else onConsumeSeed?.(); },
                facts: facts.mode === 'facts' ? facts.profile : null,
                onRunningChange: setRunning,
                onMaterialChanged: () => setFactsRevision(n => n + 1),
                onCustomerRevoked: code => setRevoked({ id: currentId, code }),
                onOpenCustomer: openCustomer,
                onLocate: source => openCustomer(currentId, source),
                onOpenPicker: () => setPickerOpen(true),
                onRemoveCustomer: () => switchMode(false),
                hydratedConv: hydratedConv && hydratedConv.conv?.customerId === currentId ? hydratedConv : null,
                resetNonce,
                transitionNote,
                onConversationChange: setActiveConversationId,
                onSessionRevoked: code => setHostLocked(v2Messages[code] || '登录状态已失效，请刷新页面后重试。'),
              })
              : h('div', { className: 'cx-body' },
                h('div', { className: 'cx-stream' },
                  h('div', { className: 'cx-stream-inner' },
                    detailPending && h('section', { className: 'cx-state-card', role: 'status' },
                      h(ReadStatus, { text: '正在核验客户资料与军师权限…', compact: true })),
                    !detailPending && h('section', { className: 'cx-state-card', 'data-tone': 'warn', role: 'alert' },
                      h('strong', null, restricted ? '客户已设勿扰 / 限制联系'
                        : detailError ? '无法读取客户资料'
                        : lost && lost.code !== 'READ_ONLY' ? '客户已转交或不在你名下'
                        : !canEdit || lost ? '同事负责的客户（只读）' : '当前客户暂不可使用 AI 军师'),
                      h('p', null, detailError || '已暂停为「' + blockedCustomerName + '」生成话术与跟进建议。'),
                      detailError && visButton('重新读取', () => loadCustomerDetail(currentId, detailScopeRef.current?.signal), '', 'refresh'),
                      h(CoachCustomerChip, { name: blockedCustomerName, warn: true, onSwap: () => setPickerOpen(true), onRemove: () => switchMode(false) }))))),
          railShown && narrow && h('div', { className: 'cx-rail-veil', onClick: () => setRailFloatOpen(false) }),
          railShown && h(CoachProfileRail, {
            key: 'coach-rail:' + currentId,
            id: currentId,
            card,
            detail,
            profileState: facts,
            editable: canEdit,
            askDisabled: running,
            onAsk: askFromRail,
            onOpenCustomer: () => openCustomer(currentId),
            onLocate: source => openCustomer(currentId, source),
            onClose: toggleRail,
          })),

        h(CoachCustomerPicker, {
          open: pickerOpen,
          currentId,
          hasConversation: Boolean(activeConversationId),
          onSelect: selectCustomer,
          onClear: () => switchMode(false),
          onClose: () => setPickerOpen(false),
        }),
        h(CoachHistoryDrawer, {
          open: historyOpen,
          activeConversationId,
          onPick: openHistoryConversation,
          onClose: () => setHistoryOpen(false),
          onRevoked: code => setHostLocked(v2Messages[code] || '登录状态已失效，请刷新页面后重试。'),
        }));
    }

    function RedlineModulePage({ qualityId, leads, onCustomer }) {
      const [sub, setSub] = useState(qualityId ? 'quality' : 'redline');
      useEffect(() => { if (qualityId) setSub('quality'); }, [qualityId]);
      const people = new Map((leads || []).flatMap(item => item.owner?.id ? [[item.owner.id, item.owner.name]] : []));
      return h('section', { className: 'sales-module-shell', 'aria-label': '红线处置' },
        h('div', { className: 'sales-module-head' },
          h('div', null,
            h('h2', null, '红线处置与合规抽查'),
            caption('处理销售会话命中合规红线的告警，或复核 AI 行为抽查记录。')),
          h('div', { className: 'sales-actions' },
            button('红线告警', { className: sub === 'redline' ? 'sales-button sales-primary' : 'sales-button', 'aria-pressed': sub === 'redline', onClick: () => setSub('redline') }),
            button('行为抽查', { className: sub === 'quality' ? 'sales-button sales-primary' : 'sales-button', 'aria-pressed': sub === 'quality', onClick: () => setSub('quality') }))),
        sub === 'quality'
          ? h(QualityReviews, { key: qualityId || 'all', initialId: qualityId, people })
          : h(RedlineBoard, { onCustomer }));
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

    function SalesWorkbench({ initialData, onLogout }) {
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
      const [qualityId, setQualityId] = useState(link.get('quality') || '');
      const [navCustomerParams, setNavCustomerParams] = useState(null);
      const [navReportDate, setNavReportDate] = useState('');
      const [coachSeed, setCoachSeed] = useState(null);
      // 从军师页去看档案时记下客户、对话和要看的原文，回来时接着聊
      const [coachReturn, setCoachReturn] = useState(null);
      const companySetup = data?.settingsAdmin ?? admin;
      const readOnlyCompany = manager && !companySetup;
      const peopleAdmin = data?.peopleAdmin ?? admin;
      const teamAccounts = companySetup || peopleAdmin;
      const capabilities = normalizeSalesCapabilities(data, { salesAccess, manager });
      const canViewReports = capabilities.viewTeamDaily;
      const canViewRedline = capabilities.qualityReview;

      const settingsSections = [
        salesAccess && teamMode && ['my-followup-location', '我的飞书目录', '我的', 'folder', '你名下客户的跟进档案，存到飞书知识库的哪个目录。'],
        salesAccess && !teamAccounts && !data?.receptionState && ['accounts', '我的账号', '我的', 'user', '你的登录账号和企业微信绑定状态。'],
        companySetup && ['connect', '连接状态', '公司', 'plug', '查看企业微信、同步器和飞书运行状态，点击任一服务进去配置或检测。'],
        (companySetup || readOnlyCompany) && ['business', '客户规则', '公司', 'sliders', '产品、客户分级、客户状态和日报时间怎么算。'],
        (companySetup || readOnlyCompany) && ['ai', 'AI 与跟进档案', '公司', 'sparkle', 'AI 的判断要不要人工确认，客户跟进档案存到飞书哪里。'],
        salesAccess && (companySetup || !admin && data?.salesAccountsReady) && ['knowledge', '销售资料库', '公司', 'book', 'AI 写回复时参考的产品和话术资料。'],
        companySetup && ['notify', '通知设置', '公司', 'message', '设置通知通道、播报群和提醒时间。'],
        teamAccounts && ['accounts', '销售账号', '团队', 'users', '查看团队登录方式和账号状态。'],
        canViewRedline && ['quality', '行为抽查', '团队', 'shield', 'AI 抽查销售回复里的问题，你确认后才算数。'],
        teamMode && canViewRedline && data?.person && ['redline', '红线处置', '团队', 'shield', '销售会话命中红线规则的告警，确认违规、标记整改或误报忽略。'],
      ].filter(Boolean);
      const sectionAlias = { followup: 'ai', people: 'accounts', status: 'connect' };

      const tabHash = { workbench: '#sales-mine', coach: '#sales-coach', master: '#sales-feishu-master', reports: '#sales-reports', redline: '#sales-redline' };
      function linkedTab(hash) {
        if (hash === tabHash.coach) return 'coach';
        if (hash === tabHash.redline) return canViewRedline ? 'redline' : 'workbench';
        if (hash === tabHash.master) return 'master';
        // 独立成交管理页已退役：旧 #sales-deals 与无权日报链接统一落到客户档案（成交在客户卡内单点登记）
        if (hash === '#sales-deals') return 'workbench';
        if (['#sales-daily', tabHash.reports, '#sales-team'].includes(hash)) return canViewReports ? 'reports' : 'workbench';
        if (hash === tabHash.workbench || hash === '#sales-archive' || hash === '#sales-workspace') return 'workbench';
      }
      const initialState = () => {
        const linked = linkedSettingsSection();
        if (linked !== null) return { tab: 'workbench', settingsOpen: true, section: linked };
        if (qualityId && canViewRedline) return { tab: 'redline', settingsOpen: false, section: '' };
        if (!salesAccess || link.get('setup') === '1' || link.get('sales-entry') === 'setup') return { tab: 'workbench', settingsOpen: true, section: '' };
        return { tab: linkedTab(window.location.hash) || 'workbench', settingsOpen: false, section: '' };
      };
      const init = initialState();
      const [route, setRoute] = useState(init.tab);
      const tab = route === 'reports' && !canViewReports ? 'workbench' : route === 'redline' && !canViewRedline ? 'workbench' : route;
      const [settingsOpen, setSettingsOpen] = useState(init.settingsOpen);
      const [settingsSection, setSettingsSection] = useState(init.section);
      const [hostSubmenuActive, setHostSubmenuActive] = useState(false);
      const hostGenerationRef = useRef(0);
      const seenLogoutIds = useRef(new Set());
      const activeModule = settingsOpen ? 'settings' : tab === 'coach' ? 'coach' : tab === 'reports' || tab === 'master' ? 'reports' : tab === 'redline' ? 'redline' : 'customers';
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
      const quickShotPicker = useRef(null);
      // Persist in the current panel only. Switching accounts or sales views
      // must discard all drafts, including in-memory attachments.
      const panelDrafts = useRef(null);
      const draftOwner = teamMode && data?.person && salesAccess && !data.boardOnly
        ? JSON.stringify([data.person.id,data.person.tenantId,data.role,data.viewMode]) : null;
      if (!draftOwner) panelDrafts.current = null;
      else if (draftOwner !== panelDrafts.current?.owner) panelDrafts.current = {
        owner:draftOwner, notes:new Map(), shots:new Map(), media:new Map(),
      };
      const [cmdkOpen, setCmdkOpen] = useState(false);
      const [cmdkQuery, setCmdkQuery] = useState('');
      const [cmdkIdx, setCmdkIdx] = useState(0);
      const [crmRevision, setCrmRevision] = useState(0);
      const [busy, setBusy] = useState(false);
      const [feedback, setFeedback] = useState(null);

      const showSelfOnboarding = teamMode && tab === 'onboarding' && !data?.receptionState;
      const [enteredFor, setEnteredFor] = useState(null);
      const entered = Boolean(enteredFor && enteredFor === data?.person?.id);
      const onboarding = useOnboarding(!data?.receptionState && salesAccess && teamMode && Boolean(data?.person) && !temporarySalesView &&
        (!manager || showSelfOnboarding || entered), data?.person?.id);
      const onboardingPending = !data?.receptionState && salesAccess && !manager && teamMode && !temporarySalesView && !onboarding.complete && onboarding.steps?.length !== 0 &&
        !(entered && onboarding.canEnterWorkbench) &&
        data?.wecomBindingStatus !== 'verified' && !onboarding.steps?.some(step => step.id === 'wecom' && step.status === 'verified');

      const [coachEntry, setCoachEntry] = useState(0);
      const go = (next, entry = null) => {
        if (next === 'coach') {
          setCoachEntry(n => n + 1);
          setCoachSeed(entry?.seed || null);
          setCoachReturn(entry?.resume || null);
        }
        setRoute(next);
        setSettingsOpen(false);
        setFeedback(null);
        const hash = tabHash[next] || tabHash.workbench;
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
        const hash = tabHash[tab] || tabHash.workbench;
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
        if (officeSalesFrame) { officeSalesFrame.open('/boss-board'); return true; }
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

      const handleLogout = () => {
        v2ResetSession();
        if (teamMode && typeof window !== 'undefined' && window.parent && window.parent !== window && hostGenerationRef.current > 0) {
          const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID() : ('out-' + Date.now());
          seenLogoutIds.current.add(requestId);
          try {
            window.parent.postMessage({
              version: SALES_NAV_VERSION,
              type: 'SALES_LOGOUT',
              requestId,
              generation: hostGenerationRef.current,
            }, window.location.origin);
          } catch {}
        }
        onLogout?.();
      };

      const navigateModule = (module, rawParams = undefined) => {
        if (!SALES_NAV_MODULES.includes(module)) {
          return { ok: false, reason: 'invalid', module: activeModule };
        }
        const validated = validateSalesNavParams(module, rawParams);
        if (!validated.ok) {
          return { ok: false, reason: 'invalid', module: activeModule };
        }
        if (!canAccessSalesModule(module, { salesAccess, boardOnly: Boolean(data?.boardOnly), capabilities })) {
          return { ok: false, reason: 'forbidden', module: activeModule };
        }
        const params = validated.params;
        if (module === 'settings') {
          showSettings(params.section || '');
          return { ok: true, module: 'settings' };
        }
        setSettingsOpen(false);
        setFeedback(null);
        if (module === 'coach') {
          if (params.customerId) setSelectedCustomerId(params.customerId);
          go('coach', coachEntryFor(params.customerId));
          return { ok: true, module: 'coach' };
        }
        if (module === 'customers') {
          if (params.customerId) setSelectedCustomerId(params.customerId);
          if (params.planBucket || params.scope) {
            setNavCustomerParams({
              ...(params.planBucket && { planBucket: params.planBucket }),
              ...(params.scope && { scope: params.scope }),
              nonce: Date.now() + ':' + Math.random().toString(36).slice(2, 7),
            });
          }
          go('workbench');
          return { ok: true, module: 'customers' };
        }
        if (module === 'reports') {
          if (params.date) setNavReportDate(params.date);
          go('reports');
          return { ok: true, module: 'reports' };
        }
        if (module === 'redline') {
          if (params.qualityId) setQualityId(params.qualityId);
          go('redline');
          return { ok: true, module: 'redline' };
        }
        return { ok: false, reason: 'invalid', module: activeModule };
      };

      const navStateLatest = useRef(null);
      navStateLatest.current = { activeModule, capabilities, salesAccess, navigateModule, handleLogout };
      const handshakeReadyRef = useRef(false);

      // postMessage V1 双向导航桥（仅当嵌入同源 Harness iframe 时激活；超时自动保留 5 模块兜底栏）
      useEffect(() => {
        if (!teamMode || typeof window === 'undefined' || !window.parent || window.parent === window) return;
        const origin = window.location.origin;
        const post = payload => {
          try { window.parent.postMessage({ version: SALES_NAV_VERSION, ...payload }, origin); } catch {}
        };
        let acked = false;
        const timeout = setTimeout(() => { if (!acked) setHostSubmenuActive(false); }, 600);
        const onMessage = event => {
          if (event.origin !== origin || event.source !== window.parent) return;
          const msg = event.data;
          if (!validateSalesNavEnvelope(msg)) return;
          if (msg.type === 'SALES_HOST_ACK') {
            if (msg.generation < hostGenerationRef.current) return;
            acked = true;
            clearTimeout(timeout);
            hostGenerationRef.current = msg.generation;
            officeSalesFrame?.acknowledge(msg.generation, v2ResetSession);
            setHostSubmenuActive(msg.submenuAvailable === true);
            // P1-06: ACK 到达后立即补发当前最新权限快照，关闭「ACK 到达前角色已降级」的时序缺口
            const latest = navStateLatest.current;
            if (latest) {
              post({
                type: 'SALES_STATE_SYNC',
                generation: msg.generation,
                module: latest.activeModule,
                capabilities: latest.capabilities,
                salesAccess: latest.salesAccess,
              });
            }
            return;
          }
          if (msg.type === 'SALES_NAVIGATE') {
            if (msg.generation < hostGenerationRef.current) return;
            hostGenerationRef.current = msg.generation;
            const current = navStateLatest.current;
            const res = current.navigateModule(msg.module, msg.params);
            post({
              type: 'SALES_NAVIGATED',
              requestId: msg.requestId,
              generation: msg.generation,
              ok: res.ok,
              module: res.module,
              ...(res.reason && { reason: res.reason }),
            });
            return;
          }
          if (msg.type === 'SALES_LOGOUT') {
            if (hostGenerationRef.current > 0 && msg.generation !== hostGenerationRef.current) return;
            if (seenLogoutIds.current.has(msg.requestId)) return;
            seenLogoutIds.current.add(msg.requestId);
            v2ResetSession();
            onLogout?.();
          }
        };
        window.addEventListener('message', onMessage);
        const snap = navStateLatest.current;
        handshakeReadyRef.current = true;
        post({
          type: 'SALES_READY',
          generation: hostGenerationRef.current,
          module: snap.activeModule,
          capabilities: snap.capabilities,
          salesAccess: snap.salesAccess,
        });
        return () => {
          clearTimeout(timeout);
          window.removeEventListener('message', onMessage);
        };
      }, []);

      useEffect(() => {
        if (!handshakeReadyRef.current || hostGenerationRef.current <= 0 || !teamMode || typeof window === 'undefined' || !window.parent || window.parent === window) return;
        try {
          window.parent.postMessage({
            version: SALES_NAV_VERSION,
            type: 'SALES_STATE_SYNC',
            generation: hostGenerationRef.current,
            module: activeModule,
            capabilities,
            salesAccess,
          }, window.location.origin);
        } catch {}
      }, [activeModule, salesAccess, capabilities.viewTeamDaily, capabilities.viewTeamDealDetails, capabilities.backfillAllDaily, capabilities.qualityReview]);

      useEffect(() => {
        const onHash = () => {
          const next = linkedTab(window.location.hash);
          if (next === 'coach') go(next);
          else if (next) { setSettingsOpen(false); setRoute(next); }
          else if (linkedSettingsSection() !== null) { setSettingsSection(linkedSettingsSection()); setSettingsOpen(true); }
          else if (window.location.hash === '#sales-boss-board' && boardAccess) { openStandaloneBoard(); }
        };
        window.addEventListener('hashchange', onHash);
        return () => window.removeEventListener('hashchange', onHash);
      }, [canViewReports, canViewRedline, boardAccess]);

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
            if (!event.shiftKey && document.querySelector('.sales-visual .search input')) return;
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

      // P1-06: 角色或视角变更时彻底清空全部旧管理/质检能力字段，绝不让响应省略的假值字段继承旧特权
      function mergeSessionData(current, result, extra = {}) {
        const roleChanged = (result.role !== undefined && result.role !== current?.role) ||
          (result.viewMode !== undefined && result.viewMode !== current?.viewMode);
        const base = current ? { ...current } : {};
        if (roleChanged) {
          delete base.capabilities;
          delete base.peopleAdmin;
          delete base.qualityReview;
          delete base.isAdmin;
          delete base.isManager;
          delete base.dailyAdmin;
          delete base.canManageTeam;
          delete base.admin;
        }
        return {
          ...base,
          ...result,
          capabilities: result.capabilities !== undefined ? result.capabilities : (roleChanged ? undefined : base.capabilities),
          ...extra,
        };
      }

      async function refresh() {
        const result = await getLead();
        setData(current => mergeSessionData(current, result, { bootstrap: false }));
        setCrmRevision(v => v + 1);
      }
      async function switchViewMode() {
        setBusy(true);
        setFeedback(null);
        v2ResetSession();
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
          setData(current => mergeSessionData(current, {
            setupComplete: session.setupComplete,
            ...(session.role !== undefined && { role: session.role }),
            ...(session.viewMode !== undefined && { viewMode: session.viewMode }),
            ...(session.capabilities !== undefined && { capabilities: session.capabilities }),
            ...(session.peopleAdmin !== undefined && { peopleAdmin: session.peopleAdmin }),
            ...(session.qualityReview !== undefined && { qualityReview: session.qualityReview }),
          }));
        } catch (failure) { setSetupError(failure.message); }
      }

      const needsCustomers = tab === 'reports' || tab === 'master' || (settingsOpen && ['accounts', 'people'].includes(settingsSection) && admin) || !teamMode;
      useEffect(() => {
        if (!teamMode || !salesAccess || !needsCustomers || !data?.bootstrap || onboardingPending) return;
        let active = true;
        getLead().then(result => {
          if (active) setData(current => mergeSessionData(current, result, { bootstrap: false }));
        }, error => { if (active) setFeedback({ text: error.message, error: true }); });
        return () => { active = false; };
      }, [salesAccess, needsCustomers, data?.bootstrap, onboardingPending]);

      async function chatSync() {
        if (busy) return;
        setBusy(true);
        setFeedback({ text: '正在刷新…' });
        try {
          await refresh();
          setFeedback(null);
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        } finally { setBusy(false); }
      }

      if (onboardingPending || showSelfOnboarding) {
        return h('div', { className: 'sales-native', 'data-theme': themeAttr }, h('style', null, styles),
          onboarding.steps?.length ? h(OnboardingSteps, {
            steps: onboarding.steps, name: data.person.name,
            onClose: handleLogout, onRetry: onboarding.retry,
            canEnterWorkbench: onboarding.canEnterWorkbench,
            onBack: showSelfOnboarding ? exitSelfOnboarding : undefined, stateError: onboarding.error,
            onEnter: showSelfOnboarding || onboarding.canEnterWorkbench ? exitSelfOnboarding : onboarding.review ? onboarding.enter : undefined,
          })
            : h('section', { className: 'sales-onboarding', 'aria-label': '员工首次登录' },
              h('div', { className: 'sales-onboarding-inner' },
                caption(onboarding.error || '正在读取员工开通状态…', { role: onboarding.error ? 'alert' : 'status' }),
                onboarding.error && button('重试', { onClick: onboarding.retry }),
                showSelfOnboarding && quietButton('返回工作台', { onClick: exitSelfOnboarding }),
                quietButton('退出登录', { onClick: handleLogout }))));
      }

      const masterCustomers = data?.customerMaster ? leads : data?.masterCustomers;
      const masterName = data?.customerMaster?.aiTableOnly ? '客户跟进总表' : '飞书客户主表';
      const masterConfigured = data?.customerMaster?.configured ?? Boolean(data?.masterCustomers);
      const onMaster = salesAccess && masterCustomers ? () => go('master') : null;
      const onReports = salesAccess && canViewReports ? () => go('reports') : null;
      const onCustomer = id => { setSelectedCustomerId(id); go('workbench'); };
      const useV2Workbench = Boolean(salesAccess && teamMode && data?.person && !data?.boardOnly);

      const renderSettingsModal = () => {
        if (!settingsOpen) return null;
        const readOnly = content => companySetup ? content : h('fieldset', { className: 'sales-readonly', disabled: true },
          h('p', { className: 'sales-readonly-note' }, '这里只有超级管理员能改，你只能看。'), content);
        const renderSection = section => {
          return section === 'status' ? (companySetup ? h(StatusBlock) : null)
            : section === 'my-followup-location' ? h(MyFollowupLocation, { personName: data?.person?.name })
            : section === 'business' ? readOnly(h(BusinessProfileSettings))
            : section === 'redline' ? h(RedlineBoard, { onCustomer(id) { setSelectedCustomerId(id); go('workbench'); } })
            : section === 'quality' ? h(QualityReviews, { initialId: qualityId, people: new Map(leads.flatMap(item => item.owner?.id ? [[item.owner.id, item.owner.name]] : [])) })
            : section === 'accounts' ? h('div', { className: 'sales-set-stack' },
              companySetup && h(TeamLoginSettings, { onCompanyLogin: () => selectSection('feishu') }),
              companySetup && h(WecomAccountsManager),
              peopleAdmin && h(PeoplePanel, { currentPersonId: data?.person?.id, onChanged: chatSync }),
              companySetup && h(ViewAuditPanel),
              !companySetup && salesAccess && !data?.receptionState && h(OwnSalesAccount, { data }))
            : section === 'knowledge' ? h(SalesKnowledgePanel)
            : section === 'ai' ? h('div', { className: 'sales-set-stack' }, readOnly(h(AiShadowSettings)), companySetup && h(FollowupSettings))
            : null;
        };
        const requested = sectionAlias[settingsSection] || settingsSection || '';
        const section = requested === 'accounts' && data?.receptionState && !teamAccounts ? '' : requested;
        return h(Modal, { title: '设置', variant: 'settings', onClose: closeSettings },
          setupError && caption(setupError, { role: 'alert' }),
          h(SetupWizard, {
            initial: companySetup ? data?.setup : null, admin: companySetup, section, sections: settingsSections,
            onSelect: selectSection, renderSection,
            onClose: closeSettings, onLogout: teamMode ? handleLogout : null, onSetupChanged: checkSetupComplete,
          }));
      };

      // 命令面板候选列表
      const cmdkActions = [
        salesAccess && useV2Workbench && { key: 'act:coach', label: '切到 AI 军师', tag: '页面', run: () => go('coach') },
        { key: 'act:wb', label: '切到客户档案', tag: '页面', run: () => go('workbench') },
        onMaster && { key: 'act:master', label: '切到' + masterName, tag: '页面', run: onMaster },
        onReports && { key: 'act:rep', label: '切到团队日报', tag: '页面', run: onReports },
        useV2Workbench && quickShotPicker?.current && { key: 'act:shot', label: '给当前客户上传聊天截图', tag: '动作', run: () => quickShotPicker.current?.click() },
        canViewRedline && { key: 'act:red', label: '打开红线风险处置', tag: '合规', run: () => go('redline') },
        { key: 'act:set', label: '打开账号与设置', tag: '设置', run: () => showSettings('') },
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
        if (tab === 'coach' && useV2Workbench) {
          return h(CoachModuleHost, {
            key: coachEntry,
            employeeId: data?.person?.id,
            selectedId: coachEntry === 0 ? linkedId : '',
            onSelectCustomer: setSelectedCustomerId,
            onOpenCustomer: (id, { source = null, conversationId = '' } = {}) => {
              setCoachReturn({ nonce: Date.now(), customerId: id, source, conversationId });
              onCustomer(id);
            },
            resume: coachReturn,
            onResumeUsed: () => setCoachReturn(null),
            coachSeed,
            onConsumeSeed: () => setCoachSeed(null),
          });
        }
        if (tab === 'redline' && canViewRedline) {
          return h(RedlineModulePage, { qualityId, leads, onCustomer });
        }
        if (tab === 'master') {
          if (data?.bootstrap) return h(ReadStatus, { text: '正在读取客户列表…', error: feedback?.error && feedback.text, retry: chatSync });
          return h(CustomerMaster, { role, customers: masterCustomers || [], initialId: selectedCustomerId,
            configured: masterConfigured, masterName, onCustomer, onBack: () => go('workbench') });
        }
        if (tab === 'reports' && canViewReports) {
          return h(DailyDashboard, { role, leads, masterName, onMaster, onCustomer,
            initialDate: navReportDate,
            canUploadDaily: data?.person?.capabilities?.uploadDaily,
            canBackfillAllDaily: capabilities.backfillAllDaily,
            canViewDealDetails: capabilities.viewTeamDealDetails,
            timezone: data?.businessTimezone,
            onSettings: section => showSettings(section === 'wecom' && !companySetup ? 'accounts' : section),
          });
        }
        if (useV2Workbench) {
          return h(CrmTodoBoard, {
            key: draftOwner, drafts:panelDrafts.current,
            revision: crmRevision,
            wecomAccount,
            externalSelectedId: selectedCustomerId,
            navParams: navCustomerParams,
            onSelectCustomer: setSelectedCustomerId,
            onSyncAccounts: setWecomAccounts,
            onArchiveSettings: () => showSettings('my-followup-location'),
            quickShotPicker,
            tools: { theme, account: wecomAccount, accounts: wecomAccounts, personId: data?.person?.id, personName:data?.person?.name,
              // bootstrap 和列表的这个能力均由 canWriteOwner(actor, person.id) 计算。
              canWriteOwn: data.person.capabilities?.uploadDaily === true,
              receptionState: data?.receptionState,
              canQueryShots: !officeSalesFrame || (data?.receptionState
                ? data.receptionState === 'ready' : data?.wecomBindingStatus === 'verified'),
              temporary: temporarySalesView ? data.person.name + ' · 销售视角' : null,
              onAccount: data?.receptionState ? null : setWecomAccount, onTheme: cycleTheme,
              onSettings: () => showSettings(''), onAccounts: data?.receptionState
                ? () => {
                  const href = '/office-login?step=wecom&next=' + encodeURIComponent('/?sales-entry=workbench' + window.location.hash);
                  if (officeSalesFrame) officeSalesFrame.open(href);
                  else window.location.assign(href);
                }
                : () => showSettings('accounts'), onRefresh: () => void chatSync(), busy,
              onCommand: () => { setCmdkQuery(''); setCmdkIdx(0); setCmdkOpen(true); },
              onAdmin: standaloneTeamWeb && boardAccess ? () => window.location.assign('/boss-board') : null,
              onQuality: teamMode && canViewRedline && data?.person ? () => go('redline') : null,
              switchView: data?.viewMode ? () => void switchViewMode() : null, viewMode: data?.viewMode,
              onOpenCoach: (cid, question, resume) => {
                if (cid) setSelectedCustomerId(cid);
                go('coach', coachEntryFor(cid, question, resume));
              },
              coachReturn,
              onEvidenceShown: () => setCoachReturn(cur => cur && { ...cur, source: null }),
              onReports, onMaster, masterName,
            },
          });
        }
        return h('section', { className: 'sales-soft-card' },
          leads.length > 0
            ? h('ul', { className: 'sales-items' }, ...leads.map(item => h(CustomerRow, { key: item.id, item, manager, selected: item.id === selectedCustomerId, onOpen: setSelectedCustomerId })))
            : h('p', { className: 'sales-empty' }, data ? '暂无客户记录。' : '正在读取客户…'));
      })();


      const fallbackModules = [
        salesAccess && !data?.boardOnly && ['coach', 'AI 军师', 'sparkle'],
        salesAccess && !data?.boardOnly && ['customers', '客户档案', 'users'],
        salesAccess && canViewReports && ['reports', '团队日报', 'calendar'],
        canViewRedline && ['redline', '红线处置', 'shield'],
        ['settings', '账号与设置', 'sliders'],
      ].filter(Boolean);

      return h('div', { className: 'sales-native', 'data-theme': themeAttr }, h('style', null, styles + visualWorkbenchStyles + visualConversationStyles + coachStyles + progressStyles),
        h('div', { className: 'sales-page', 'data-followups': useV2Workbench && (tab === 'workbench' || tab === 'coach') || undefined },
          // V3.1 轻量 5 模块兜底栏：仅在未接入 Harness 路线 1 侧栏或握手超时时显示；接入后右侧零冗余顶栏
          !hostSubmenuActive && h('header', { className: 'sales-fallback-bar', 'aria-label': '销售功能导航' },
            h('nav', { className: 'sales-fallback-nav', 'aria-label': '销售工作台模块' },
              ...fallbackModules.map(([modId, modLabel, modIcon]) => h('button', {
                key: modId, type: 'button', className: 'sales-fallback-item',
                'aria-current': activeModule === modId ? 'page' : undefined,
                onClick: () => navigateModule(modId),
              }, glyph(modIcon, 13), modLabel))),
            h('div', { className: 'sales-fallback-tools' },
              temporarySalesView && h('span', { className: 'sales-pill', 'data-tone': 'orange' }, data.person.name + ' · 销售视角'),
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

          // 宽侧栏接管导航时仍保留独立的视角切换与刷新微条（仅当账号具备视角切换能力时渲染，防管理员切到销售视角后回不去）
          hostSubmenuActive && data?.viewMode && h('div', { className: 'sales-view-switch-bar', role: 'region', 'aria-label': '工作台视角切换' },
            h('span', { className: 'sales-pill', 'data-tone': temporarySalesView ? 'orange' : 'blue' },
              temporarySalesView ? (data.person?.name || '当前账号') + ' · 销售视角' : '管理员视角'),
            h('button', {
              type: 'button', className: 'sales-cmd-btn', disabled: busy,
              onClick: () => void switchViewMode(),
            }, data.viewMode === 'sales' ? '返回管理员' : '销售视角')),

          data?.upgradeMessage && h('p', { className: 'sales-banner', role: 'status' }, data.upgradeMessage),
          feedback && !settingsOpen && caption(feedback.text, { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error }),
          page),

        // Overlay 1: Floating Liquid-Glass Settings Center (renders OVER live blurred workbench!)
        renderSettingsModal(),

        // Overlay 2: Ctrl+K Quick Command Palette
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
