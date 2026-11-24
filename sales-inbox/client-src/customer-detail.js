
    function evidenceList(items, label) {
      return h('ol', { className: 'sales-grade-evidence', 'aria-label': label },
        ...items.map(item => h('li', { key: item.label + item.ref },
          caption([item.label, item.source, item.from, item.at && when(item.at), item.ref].filter(Boolean).join(' · ')),
          h('span', null, item.text))));
    }

    function GradeAssessment({ lead, role, onAdopt }) {
      const [data, setData] = useState(null);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      useEffect(() => {
        const request = new AbortController();
        setData(null);
        setError('');
        dailyRequest(role, null, request.signal, 'grade-suggestion', lead.id).then(setData).catch(error => {
          if (!request.signal.aborted) setError(error.message);
        });
        return () => request.abort();
      }, [role, lead.id, lead.chatFacts?.version ?? lead.profile?.chatsUpdatedAt, lead.events]);

      async function generate() {
        setLoading(true);
        setError('');
        try {
          setData(await dailyRequest(role, { action: 'grade-suggest', id: lead.id }));
        } catch (error) {
          setError(error.message);
        } finally {
          setLoading(false);
        }
      }

      const suggestion = data?.suggestion;
      return h('section', { className: 'sales-grade-assessment', 'aria-label': 'AI 分级建议' },
        h('div', { className: 'sales-grade-assessment-head' },
          suggestion ? h('div', { className: 'sales-person' },
            h('strong', null, 'AI 建议'), gradeLabel(suggestion.grade),
            caption(suggestion.reason))
            : caption(data?.stale ? '分级标准或依据有更新，请重新初评。' : '根据企微聊天和有效跟进给出分级建议。'),
          !suggestion && button(loading ? 'AI 正在初评…' : 'AI初评', {
            disabled: loading,
            onClick: () => void generate(),
          })),
        error && caption(error, { role: 'alert' }),
        suggestion && h(Fragment, null,
          caption('依据 ' + data.messageCount + ' 条企微聊天' + (data.followupCount ? '、' + data.followupCount + ' 条有效跟进' : '')),
          suggestion.evidence.length ? evidenceList(suggestion.evidence, '分级证据') : caption('现有记录还不足以确认具体需求。'),
          suggestion.missing.length > 0 && caption('待确认 · ' + suggestion.missing.join('、')),
          suggestion.nextAction && caption('建议下一步 · ' + suggestion.nextAction),
          suggestion.grade && onAdopt && h('div', { className: 'sales-actions' },
            button('采用建议', { onClick: () => onAdopt(suggestion) }),
            caption('填入下方等级，保存后生效。'))));
    }

    function DailyCustomerActions({ lead, role, busy, onSubmit, gradingReady, canEdit }) {
      const savedGrade = lead.autoGradeEnabled ? lead.gradeLocked ? lead.manualGrade || '__clear' : '__auto' : lead.grade || '';
      const [chosenGrade, setChosenGrade] = useState(savedGrade);
      const [cReason, setCReason] = useState(lead.cReason || '');
      const [adoptedAt, setAdoptedAt] = useState('');
      const history = (lead.events || []).filter(event => event.type === 'grade');
      useEffect(() => {
        setChosenGrade(savedGrade);
        setCReason(lead.cReason || '');
        setAdoptedAt('');
      }, [savedGrade, lead.cReason, history[0]?.at]);
      const submit = (event, name) => onSubmit(event, name);
      const option = (value, label = value) => h('option', { key: value, value }, label);
      const label = (name, field) => h('label', null, name, field);
      const primary = text => button(text, { type: 'submit', disabled: busy, className: 'sales-button sales-primary' });
      return h('section', { className: 'sales-section sales-daily-customer', 'aria-label': '分级和下一步' },
        h('div', { className: 'sales-person' }, h('h3', null, '分级和下一步'), gradeLabel(displayGrade(lead)),
          lead.gradeSource && caption(lead.gradeSource + '评级'),
          displayGrade(lead) === 'C' && lead.cReason && caption(lead.cReason)),
        lead.automaticGrade && h('div', { className: 'sales-grade-evidence' },
          caption(lead.automaticGrade.reason),
          evidenceList(lead.automaticGrade.evidence, '系统评级依据')),
        gradingReady && !lead.autoGradeEnabled && h(GradeAssessment, { lead, role, onAdopt: canEdit ? suggestion => {
          setChosenGrade(suggestion.grade);
          setCReason(suggestion.grade === 'C' ? suggestion.reason : '');
          setAdoptedAt(suggestion.at);
        } : undefined }),
        canEdit && h('form', { className: 'sales-form', onSubmit: event => submit(event, 'plan') },
          adoptedAt && h('input', { name: 'adoptedAt', type: 'hidden', value: adoptedAt }),
          h('div', { className: 'sales-daily-plan' },
            label('客户分级', h('select', { name: 'grade', value: chosenGrade, onChange: event => {
              setChosenGrade(event.target.value);
              setAdoptedAt('');
            } },
              ...(lead.autoGradeEnabled
                ? [option('__auto', '跟随系统评级'), option('__clear', '人工清空评级')]
                : [option('', '待分级')]), ...['S', 'A', 'B', 'C'].map(item => option(item, item + ' 级')))),
            lead.queueStatus !== 'closed' && label('计划跟进日期', h('input', { name: 'nextAt', type: 'date', defaultValue: lead.nextAt || '' }))),
          lead.queueStatus !== 'closed' && label('下一步跟进', h('input', { name: 'nextStep', type: 'text', maxLength: 240, defaultValue: lead.nextStep || '' })),
          label('联系限制', h('input', { name: 'contactRestriction', type: 'text', maxLength: 240, defaultValue: lead.contactRestriction || '' })),
          label('客户备注', h('textarea', { name: 'note', maxLength: 500, defaultValue: lead.note || '' })),
          chosenGrade === 'C' && label('C 级原因', h('select', { name: 'cReason', value: cReason, onChange: event => {
            setCReason(event.target.value);
            setAdoptedAt('');
          } }, option('', '请选择原因'), option('待了解'), option('暂无意向'))),
          (chosenGrade !== savedGrade || adoptedAt || (chosenGrade === 'C' && cReason !== (lead.cReason || ''))) &&
            label('分级理由（选填）', h('input', { name: 'gradeReason', type: 'text', maxLength: 200 })),
          h('div', null, primary('保存分级和计划'))),
        history.length > 0 && h('details', { className: 'sales-daily-form-details' },
          h('summary', null, '分级历史（' + history.length + '）'),
          ...history.map((event, index) => h('div', { className: 'sales-grade-history', key: event.at + ':' + index },
            h('strong', null, event.fromGrade === event.toGrade ? '确认 ' + (event.toGrade || '待分级')
              : (event.fromGrade || '待分级') + ' → ' + (event.toGrade || '待分级')),
            caption([event.actor, when(event.at), event.decision === 'adopted' ? '采用 AI 建议' : event.decision === 'manual' ? '人工确认' : '',
              event.rulesVersion === 'private-domain-2026-10-16' ? '私域标准 2026-10-16' : ''].filter(Boolean).join(' · ')),
            event.cReason && caption('C 级原因 · ' + event.cReason),
            event.gradeReason && caption('人工理由 · ' + event.gradeReason),
            event.suggestedGrade && caption('当时 AI 建议 · ' + event.suggestedGrade + ' 级' + (event.suggestedReason ? ' · ' + event.suggestedReason : '')),
            event.confirmedNextStep && caption('当时计划 · ' + [event.confirmedNextStep, event.confirmedNextAt].filter(Boolean).join(' · ')),
            event.evidence?.length > 0 && evidenceList(event.evidence, '分级证据')))),
        canEdit && h('details', { className: 'sales-daily-form-details' }, h('summary', null, '补录一条跟进'),
          h('form', { className: 'sales-form', onSubmit: event => submit(event, 'backfill') },
            h('div', { className: 'sales-daily-plan' },
              label('实际发生时间（新加坡时间）', h('input', { name: 'occurredAt', type: 'datetime-local', defaultValue: singaporeInput(), required: true })),
              label('沟通渠道', h('select', { name: 'channel', defaultValue: '企微' }, ...['企微', '电话', '其他'].map(item => option(item))))),
            label('补录沟通结果', h('textarea', { name: 'note', maxLength: 500, required: true })),
            h('div', null, primary('保存补录')))));
    }

    function CustomerOverview({ lead, followups }) {
      const day = singaporeInput().slice(0, 10);
      const due = lead.nextAt && (lead.nextAt < day ? '逾期' : lead.nextAt === day ? '今日到期' : '已安排');
      const incoming = Number(lead.chatFacts?.incomingCount ?? lead.followStat?.incomingCount) || 0;
      const outgoing = Number(lead.chatFacts?.outgoingCount ?? lead.followStat?.outgoingCount) || 0;
      const messages = incoming + outgoing;
      const archived = lead.chatFacts?.count ?? lead.profile?.chatCount ?? lead.profile?.chats?.length ?? 0;
      const activity = [lead.chatFacts?.lastAt ?? lead.profile?.lastChatAt, ...followups.map(event => event.occurredAt || event.at)]
        .reduce((latest, time) => Math.max(latest, Date.parse(time) || 0), 0);
      return h('div', { className: 'sales-overview', 'aria-label': '客户进展' },
        h('section', { className: 'sales-next-card', 'aria-label': '下一步跟进' },
          h('div', { className: 'sales-next-title' }, h('span', { className: 'sales-overview-label' }, '下一步跟进'),
            due && status(due)),
          h('p', { className: 'sales-next-text' }, lead.queueStatus === 'closed' ? '无活动计划' : lead.nextStep || '待安排跟进'),
          lead.closedLegacyPlan && caption('历史计划 · ' + [lead.closedLegacyPlan.nextStep, lead.closedLegacyPlan.nextAt].filter(Boolean).join(' · ')),
          lead.nextAt && h('time', { className: 'sales-muted', dateTime: lead.nextAt }, lead.nextAt)),
        h('section', { className: 'sales-activity-card', 'aria-label': '沟通概览' },
          h('span', { className: 'sales-overview-label' }, '沟通概览'),
          h('div', { className: 'sales-activity-numbers' },
            h('div', null, h('strong', null, archived), h('span', null, '归档聊天')),
            h('div', null, h('strong', null, followups.length), h('span', null, '跟进记录'))),
          messages > 0 && h('div', { className: 'sales-chat-strip', role: 'img',
            'aria-label': '企微消息分布，客户 ' + incoming + ' 条，销售 ' + outgoing + ' 条' },
            h('span', { style: { width: (incoming / messages) * 100 + '%' } }),
            h('span', { style: { width: (outgoing / messages) * 100 + '%' } })),
          messages > 0 && h('div', { className: 'sales-muted sales-chat-legend' },
            h('span', null, '客户 ' + incoming), h('span', null, '销售 ' + outgoing)),
          activity > 0 && caption('最近沟通 · ' + when(activity))));
    }

    function FirstResponseReport({ rows }) {
      return h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '首响统计' },
        h('thead', null, h('tr', null, ...['销售', '平均分钟', '中位分钟', '超时', '未知']
          .map(label => h('th', { key: label, scope: 'col' }, label)))),
        h('tbody', null, ...rows.map(row => h('tr', { key: row.id },
          h('th', { scope: 'row' }, row.name), h('td', null, row.averageMinutes ?? '—'),
          h('td', null, row.medianMinutes ?? '—'), h('td', null, row.overdue), h('td', null, row.unknown))))));
    }

    function FirstResponsePanel({ response, owner, confirming, matching, candidates, busy, onAsk, onConfirm, onMatch, onConfirmMatch }) {
      const label = response.state === 'replied' ? '已首响 · ' + response.minutes + ' 分钟 · ' +
        (response.source === 'chat' ? '聊天' : '人工确认') : response.state === 'waiting' ? '待人工首响' :
        response.state === 'not-tracked' ? '未纳入首响统计' : response.reason === 'possible-reply' ? '可能已回复（待匹配）' :
        response.reason === 'collection-not-fresh' ? '首响未知 · 采集未更新' : '首响未知 · 会话未匹配';
      return h('section', { className: 'sales-section', 'aria-label': '首响' },
        caption(label, { role: 'status' }),
        response.reason === 'possible-reply' && onMatch && button('确认是这位客户', { onClick: onMatch }),
        owner && matching && candidates.map(candidate => h('div', { key: candidate.id, className: 'sales-actions' },
          h('a', { href: '/sales/team?' + new URLSearchParams({ customer: candidate.id }), target: '_blank', rel: 'noreferrer' },
            '核对本机会话 · ' + candidate.name),
          button('确认关联', { disabled: busy, onClick: () => onConfirmMatch(candidate.id) }))),
        owner && ['waiting', 'unknown'].includes(response.state) &&
          button(confirming ? '确认已回复' : '我已回复', { disabled: busy, onClick: confirming ? onConfirm : onAsk }));
    }

    function CustomerDetail({ lead, agents, dailyAgents, role, busy, onSubmit, onRevokeBackfill, gradingReady, onOpenPortrait, onOpenPhone,
      readOnly, onMasterUpload, masterReceipt, phoneUnavailable, firstResponsePanel }) {
      const [confirmBackfill, setConfirmBackfill] = useState('');
      if (!lead) return h('aside', { className: 'sales-side', 'aria-label': '客户详情' },
        h('h3', null, '客户详情'), caption('这里显示选中客资的详情和跟进记录。'));
      const assignable = !readOnly && !lead.owner && role === 'manager';
      const canFollow = lead.capabilities?.edit === true;
      const events = lead.events || [];
      const followups = events.filter(event => event.type === 'follow' && !event.revokedAt);
      const recentChats = lead.chatFacts?.recent ?? lead.profile?.chats ?? [];
      const note = (lead.note || '').trim();
      const showNote = note && !(lead.wecom && note === '企微新增测试客户，等待接待人记录首联。');
      const action = assignable ? h('form', { className: 'sales-submit', onSubmit: e => onSubmit(e, 'assign') },
        h('select', { name: 'owner', 'aria-label': '跟进人', defaultValue: '', required: true },
          h('option', { value: '' }, '选择跟进人'),
          ...agents.map(agent => h('option', { key: agent.id, value: agent.id }, agent.name))),
        button('确认分派', { type: 'submit', disabled: busy, className: 'sales-button sales-primary' }))
        : canFollow ? h('form', { className: 'sales-form', onSubmit: e => onSubmit(e, 'follow') },
          h('label', null, '沟通情况', h('textarea', {
            name: 'note', required: true, maxLength: 500, placeholder: '记录客户需求和下一步',
          })),
          h('div', { className: 'sales-submit' },
            teamMode ? h('label', null, '沟通渠道', h('select', { name: 'channel' },
              ...['企微', '电话', '其他'].map(channel => h('option', { key: channel }, channel))))
              : h('label', null, '下次跟进', h('input', { name: 'nextAt', type: 'date', defaultValue: lead.nextAt || '' })),
            button('保存跟进', { type: 'submit', disabled: busy, className: 'sales-button sales-primary' }))) : null;

      return h('aside', { className: 'sales-side', 'aria-label': '客户详情', id: 'sales-detail' },
        h('div', { className: 'sales-customer-header' },
          h('div', null,
            h('div', { className: 'sales-customer-name' }, h('h2', null, lead.name), gradeLabel(displayGrade(lead)),
              status(queueLabel(lead)), lead.identityPending && status('待统一身份')),
            h('div', { className: 'sales-customer-meta' },
              caption([lead.owner?.name || '未分派', lead.source, lead.enteredAt && when(lead.enteredAt), lead.contact].filter(Boolean).join(' · ')))),
          canFollow && onMasterUpload && h('div', { className: 'sales-actions' },
            button('手动上传飞书', { disabled: busy, onClick: onMasterUpload }),
            masterReceipt && h('a', { href: masterReceipt.url, target: '_blank', rel: 'noreferrer' },
              '上次飞书上传记录'))),
        firstResponsePanel,
        h(CustomerOverview, { lead, followups }),
        teamMode && h(CustomerDossier, { key: lead.id, lead, role, canEdit: canFollow }),
        showNote && h('p', { className: 'sales-note' }, note),
        teamMode && canFollow && h('details', { className: 'sales-section sales-customer-disclosure' },
          h('summary', null, '调整客资状态'),
          h('form', { className: 'sales-submit', onSubmit: event => onSubmit(event, 'queue-status') },
            h('label', null, '客资状态', h('select', { name: 'queue', defaultValue: lead.queueOverride || (lead.queueStatus === 'closed' ? 'closed' : 'auto'),
              key: lead.queueOverride || lead.queueStatus },
              h('option', { value: 'auto' }, '按跟进记录识别'),
              h('option', { value: 'following' }, '跟进中'),
              h('option', { value: 'reactivate' }, '待二次激活'),
              h('option', { value: 'closed' }, '已结束'))),
            button('保存状态', { type: 'submit', disabled: busy }))),
        dailyAgents && h('details', { className: 'sales-section sales-customer-disclosure' },
          h('summary', null, canFollow ? '编辑分级和跟进计划' : '查看分级和跟进计划'),
          h(DailyCustomerActions, { lead, role, busy, onSubmit, gradingReady, canEdit: canFollow })),
        onOpenPortrait && (lead.profile?.ai || recentChats.length || lead.events?.some(item => item.type === 'follow' && !item.revokedAt))
          ? h('section', { className: 'sales-section sales-person', 'aria-label': '画像入口' },
            h('span', null, '客户画像'), button('查看画像', { onClick: onOpenPortrait }))
          : null,
        (canFollow && onOpenPhone || phoneUnavailable) ? h('section', { className: 'sales-section sales-person', 'aria-label': '电话沟通' },
          h('span', null, '电话沟通'), button('导入电话录音', { onClick: onOpenPhone, disabled: phoneUnavailable,
            title: phoneUnavailable ? '当前运行方式不支持录音转写' : undefined })) : null,
        Boolean(recentChats.length) && h('details', { className: 'sales-section sales-customer-disclosure' },
          h('summary', null, '最近聊天（' + recentChats.length + '）'),
          h('ol', { className: 'sales-events' }, recentChats.map((chat, i) =>
            h('li', { key: chat.id || chat.at + ':' + i },
              h('div', { className: 'sales-event-head' },
                h('strong', null, chat.from),
                h('time', { dateTime: chat.at, className: 'sales-muted' }, when(chat.at))),
              h('p', null, chat.text))))),
        !teamMode && lead.wecom && h('section', { className: 'sales-section' },
          caption('飞书联调表 · ' + (lead.feishuSync || '待同步')),
          canFollow && lead.feishuSync !== '已同步' &&
            button('重试飞书同步', { disabled: busy, onClick: e => onSubmit(e, 'sync') })),
        action && h('details', { className: 'sales-section sales-customer-disclosure' },
          h('summary', null, assignable ? '分派给销售' : '记录跟进'), action),
        h('details', { className: 'sales-section sales-customer-disclosure' }, h('summary', null, '跟进与分级历史'),
          events.length ? h('ol', { className: 'sales-events' }, events.map((event, i) => {
            const backfill = event.type === 'follow' && event.recordedBy && event.id;
            const mayRevoke = dailyAgents && backfill && !event.revokedAt && canFollow && event.recordedBy === role;
            return h('li', { key: event.id || event.at + ':' + i, 'data-revoked': Boolean(event.revokedAt) },
              h('div', { className: 'sales-event-head' },
                h('div', { className: 'sales-person' },
                  h('strong', null, event.actor + ' · ' + (event.channel || eventLabel[event.type] || '更新客资') + (backfill ? ' · 补录' : '')),
                  event.revokedAt && h('span', { className: 'sales-sync-tag' }, '已撤销')),
                h('time', { dateTime: event.at, className: 'sales-muted' }, when(event.at))),
              h('p', null, event.text),
              event.archivedPlan && caption('历史计划 · ' + [event.archivedPlan.nextStep, event.archivedPlan.nextAt].filter(Boolean).join(' · ')),
              event.nextAt && caption('下次跟进 ' + event.nextAt),
              event.revokedAt && caption((event.revokedByName || '记录人员') + ' · ' + when(event.revokedAt) + ' 撤销'),
              mayRevoke && h('div', { className: 'sales-actions sales-event-revoke' },
                confirmBackfill === event.id
                  ? h(Fragment, null,
                    caption('撤销后这条记录将从日报统计中移除。'),
                    button('确认撤销', { disabled: busy, onClick: () => {
                      setConfirmBackfill('');
                      onRevokeBackfill(event.id);
                    } }),
                    button('取消', { disabled: busy, onClick: () => setConfirmBackfill('') }))
                  : button('撤销补录', { disabled: busy, onClick: () => setConfirmBackfill(event.id) })));
          }))
            : caption('分派和沟通结果会显示在这里。')));
    }

    function NativeChatWorkspace({ leadId, role, cachedAt, initialTab }) {
      const mount = useRef(null);
      const [error, setError] = useState('');
      useEffect(() => {
        const node = mount.current;
        let disposed = false;
        let release;
        import(workspaceAssets + 'workspace.js').then(({ mountChatWorkspace }) => {
          if (!disposed) release = mountChatWorkspace(node, { actor: role, leadId, embedded: true, initialTab,
            chatEndpoint: teamMode ? teamApi + 'chat' : undefined });
        }).catch(() => {
          if (!disposed) setError('无法载入聊单分析，请刷新页面。');
        });
        return () => {
          disposed = true;
          release?.();
        };
      }, [leadId, role, cachedAt, initialTab]);
      return h('section', { className: 'sales-workspace-pane', id: 'sales-detail', 'aria-label': '聊单分析' },
        h('link', { rel: 'stylesheet', href: workspaceAssets + 'workspace.css' }),
        error ? caption(error, { role: 'alert' }) : null,
        h('div', { ref: mount }));
    }
