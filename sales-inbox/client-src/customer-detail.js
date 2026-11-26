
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

    function DailyCustomerActions({ lead, role, busy, onSubmit, gradingReady, canEdit, suggestedStep }) {
      const scoped = Boolean(lead.purchaseRating);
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
        scoped && caption('购买事项的等级、依据和人工确认在画像首屏查看。'),
        gradingReady && !scoped && !lead.autoGradeEnabled && h(GradeAssessment, { lead, role, onAdopt: canEdit ? suggestion => {
          setChosenGrade(suggestion.grade);
          setCReason(suggestion.grade === 'C' ? suggestion.reason : '');
          setAdoptedAt(suggestion.at);
        } : undefined }),
        canEdit && h('form', { className: 'sales-form', onSubmit: event => submit(event, 'plan') },
          adoptedAt && h('input', { name: 'adoptedAt', type: 'hidden', value: adoptedAt }),
          h('div', { className: 'sales-daily-plan' },
            !scoped && label('客户分级', h('select', { name: 'grade', value: chosenGrade, onChange: event => {
              setChosenGrade(event.target.value);
              setAdoptedAt('');
            } },
              ...(lead.autoGradeEnabled
                ? [option('__auto', '跟随系统评级'), option('__clear', '人工清空评级')]
                : [option('', '待分级')]), ...['S', 'A', 'B', 'C'].map(item => option(item, item + ' 级')))),
            lead.queueStatus !== 'closed' && lead.purchaseRating?.canProactiveOutreach !== false &&
              label('计划跟进日期', h('input', { name: 'nextAt', type: 'date', defaultValue: lead.nextAt || '' }))),
          lead.queueStatus !== 'closed' && lead.purchaseRating?.canProactiveOutreach !== false &&
            label('下一步跟进', h('input', { key: suggestedStep || 'saved', name: 'nextStep', type: 'text', maxLength: 240, defaultValue: suggestedStep || lead.nextStep || '' })),
          label('联系限制', h('input', { name: 'contactRestriction', type: 'text', maxLength: 240, defaultValue: lead.contactRestriction || '' })),
          label('客户备注', h('textarea', { name: 'note', maxLength: 500, defaultValue: lead.note || '' })),
          !scoped && chosenGrade === 'C' && label('C 级原因', h('select', { name: 'cReason', value: cReason, onChange: event => {
            setCReason(event.target.value);
            setAdoptedAt('');
          } }, option('', '请选择原因'), option('待了解'), option('暂无意向'))),
          !scoped && (chosenGrade !== savedGrade || adoptedAt || (chosenGrade === 'C' && cReason !== (lead.cReason || ''))) &&
            label('分级理由（选填）', h('input', { name: 'gradeReason', type: 'text', maxLength: 200 })),
          h('div', null, primary(scoped ? '保存跟进计划' : '保存分级和计划'))),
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

    function FirstResponseReport({ rows }) {
      return h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '首响统计' },
        h('thead', null, h('tr', null, ...['销售', '当日进线', '当日接管', '批次按时', '批次未达标', '平均工作分钟',
          '中位工作分钟', '当日实际触发超时', '批次待核']
          .map(label => h('th', { key: label, scope: 'col' }, label)))),
        h('tbody', null, ...rows.map(row => h('tr', { key: row.id },
          h('th', { scope: 'row' }, row.name), h('td', null, row.cohort?.intake ?? 0), h('td', null, row.cohort?.handoff ?? 0),
          h('td', null, row.cohort?.withinSla ?? 0), h('td', null, row.cohort?.missed ?? 0),
          h('td', null, row.averageMinutes ?? '—'),
          h('td', null, row.medianMinutes ?? '—'), h('td', null, row.overdue), h('td', null, row.unknown))))));
    }

    function FirstResponsePanel({ response, owner, confirming, matching, candidates, busy, onAsk, onConfirm, onMatch, onConfirmMatch }) {
      const label = response.state === 'replied' ? '已首响 · ' + response.minutes + ' 工作分钟 · ' +
        ({ chat: '聊天', manual: '点击确认', backfill: '实际回复补录' }[response.source] || '已核验') : response.state === 'waiting' ? '待人工首响' :
        response.state === 'not-tracked' ? '未纳入首响统计' : response.reason === 'possible-reply' ? '可能已回复（待匹配）' :
        response.reason === 'collection-not-fresh' ? '首响未知 · 采集未更新' :
        response.reason === 'unverified-message-type' ? '首响未知 · 消息类型待核' : '首响未知 · 会话未匹配';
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

    function CustomerDetail({ lead, agents, dailyAgents, role, busy, onSubmit, onRevokeBackfill, gradingReady,
      readOnly, onMasterUpload, masterReceipt, firstResponsePanel, initialPanel = 'overview', onClose, feedback, onOpenChat, phoneUnavailable }) {
      const [panel, setPanel] = useState(initialPanel);
      const [editor, setEditor] = useState('');
      const [replyGeneration, setReplyGeneration] = useState(false);
      const [confirmBackfill, setConfirmBackfill] = useState('');
      const [chat, setChat] = useState(null);
      const [dossier, setDossier] = useState(null);
      const [followDate, setFollowDate] = useState(lead?.nextAt || '');
      const [chatError, setChatError] = useState('');
      const planEditor = useRef(null);
      useEffect(() => { if (editor) planEditor.current?.scrollIntoView({ block: 'nearest' }); }, [editor]);
      useEffect(() => setFollowDate(lead?.nextAt || ''), [lead?.nextAt]);
      useEffect(() => {
        if (!teamMode || !lead) return;
        const request = new AbortController();
        salesApi('chat?' + new URLSearchParams({ lead: lead.id }), null, request.signal).then(result => {
          if (result.active?.id === lead.id) setChat(result.active);
        }, failure => { if (!request.signal.aborted) setChatError(failure.message); });
        return () => request.abort();
      }, [lead?.id, lead?.chatFacts?.version, dossier?.id === lead?.id ? dossier?.version : null]);
      if (!lead) return caption('请选择客户。');
      const assignable = !readOnly && !lead.owner && role === 'manager';
      const canFollow = lead.capabilities?.edit === true;
      const events = lead.events || [];
      const followups = events.filter(event => event.type === 'follow' && !event.revokedAt);
      const recentChats = chat?.messages ?? recentChatsFor(lead);
      const portrait = chat?.id === lead.id ? chat?.portraitHistory?.[0] : null;
      const item = chat?.purchaseRating?.active;
      const advice = chat?.purchaseRating ? item?.candidate?.nextAction : portrait?.approach;
      const evidence = chat?.messages?.filter(message => portrait?.evidence?.includes(message.id)) || [];
      const fields = (dossier?.id === lead.id ? dossier.fields : chat?.id === lead.id ? chat?.dossier?.fields : null) || {};
      const value = key => {
        const field = (key === 'needs' || key === 'budget') && chat?.purchaseRating?.items.length ? item?.fields[key] : fields[key];
        return field?.state === 'cleared' ? '已人工清空' : field?.value || (field?.candidates?.length ? '待核对' : '待补充');
      };
      const customerStatus = customerState(lead);
      const note = (lead.note || '').trim();
      const showNote = note && !/^企微新增(?:测试)?客户，等待接待人记录首联。?$/.test(note);
      const setPlan = () => setEditor('suggestion');
      const openReply = generate => { setReplyGeneration(generate); setPanel('reply'); };
      const nav = [['overview', '概览'], ['chat', '聊天记录'], ['reply', '回复草稿'], ['follow', '跟进记录']];
      const setting = (label, hint, content, action) => h('div', { className: 'sales-setting-row', key: label },
        h('div', null, label, hint && h('small', null, hint)),
        h('div', { className: 'sales-detail-value' }, content, action));
      const first = lead.firstResponse;
      const followForm = (phone = false) => assignable ? h('form', { className: 'sales-submit', onSubmit: e => onSubmit(e, 'assign') },
        h('select', { name: 'owner', 'aria-label': '跟进人', defaultValue: '', required: true },
          h('option', { value: '' }, '选择跟进人'),
          ...agents.map(agent => h('option', { key: agent.id, value: agent.id }, agent.name))),
        button('确认分派', { type: 'submit', disabled: busy, className: 'sales-button sales-primary' }))
        : canFollow ? h('form', { className: 'sales-form', onSubmit: e => onSubmit(e, 'follow'), key: 'follow-' + (lead.events?.[0]?.id || '') },
          h('label', null, phone ? '电话沟通记录' : '记录跟进', h('textarea', {
            name: 'note', rows: 2, required: true, maxLength: 500,
            placeholder: '电话或线下沟通的情况写在这里，企微聊天会自动记录',
          })),
          teamMode && lead.queueStatus !== 'closed' && followDate && followDate !== (lead.nextAt || '') && !lead.nextStep &&
            h('label', null, '下一步跟进', h('input', { name: 'followNextStep', required: true, maxLength: 240 })),
          h('div', { className: 'sales-actions sales-detail-actions' },
            teamMode && h('label', null, '渠道', h('select', { name: 'channel', defaultValue: phone ? '电话' : '企微' },
              ...['企微', '电话', '其他'].map(channel => h('option', { key: channel }, channel)))),
            lead.queueStatus !== 'closed' && h('label', null, '下次跟进', h('input', { name: 'nextAt', type: 'date',
              value: followDate, onChange: event => setFollowDate(event.target.value) })),
            button('保存', { type: 'submit', disabled: busy, className: 'sales-button sales-primary' }))) : null;
      const plan = dailyAgents && h('details', { className: 'sales-disclosure', ref: planEditor, open: editor ? true : undefined,
        onToggle: event => { if (!event.currentTarget.open && editor) setEditor(''); } },
        h('summary', null, canFollow ? '编辑分级和跟进计划' : '查看分级和跟进计划'),
        h(DailyCustomerActions, { lead, role, busy, onSubmit, gradingReady, canEdit: canFollow,
          suggestedStep: editor === 'suggestion' ? advice : undefined }));
      const history =           events.length ? h('ol', { className: 'sales-events' }, events.map((event, i) => {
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
            : caption('分派和沟通结果会显示在这里。');
      return h('div', { className: 'sales-split sales-detail-split' },
        h('nav', { className: 'sales-split-nav', 'aria-label': '客户详情分区' },
          h('h2', null, '客户详情'),
          ...nav.map(([id, label]) => h('button', { key: id, type: 'button', 'aria-current': (panel === id || panel === 'phone' && id === 'follow') ? 'step' : undefined,
            onClick: () => id === 'reply' ? openReply(false) : setPanel(id) }, label,
          id === 'chat' && h('small', null, lead.chatFacts?.count ?? recentChats.length)))),
        h('div', { className: 'sales-split-main sales-detail-main' },
          h('header', { className: 'sales-customer-header' },
            h('div', null, h('div', { className: 'sales-customer-name' }, h('h2', null, lead.name),
              displayGrade(lead) && gradeLabel(displayGrade(lead)), pill(customerStatus.text, customerStatus.tone),
              lead.identityPending && status('待统一身份')),
            caption([lead.source, lead.enteredAt && when(lead.enteredAt) + ' 加入', lead.owner?.name ? '负责人 ' + lead.owner.name : '未分派'].filter(Boolean).join(' · '))),
            h(CloseButton, { onClose })),
          feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error }),
          panel === 'overview' && h(Fragment, null,
            h('section', { className: 'sales-soft-card', 'aria-label': 'AI 建议' },
              h('div', { className: 'sales-actions' }, pill('AI 建议', 'blue'), h('span', { className: 'sales-label' },
                [portrait?.coverage && '分析覆盖 ' + portrait.coverage.count + ' 条记录', portrait?.at && when(portrait.at)].filter(Boolean).join(' · '))),
              portrait?.stale && caption('画像待更新 · 有新资料尚未分析', { role: 'status' }),
              h('p', null, advice || '有聊天或跟进记录后，可以生成回复草稿。'),
              ...evidence.slice(0, 2).map(message => caption('“' + message.text + '” · ' + when(message.at), { key: message.id })),
              h('div', { className: 'sales-actions' },
                teamMode && button('生成回复草稿', { className: 'sales-button sales-primary', disabled: !recentChats.length && !followups.length,
                  onClick: () => openReply(true) }),
                canFollow && dailyAgents && advice && !portrait?.stale && chat?.purchaseRating?.canProactiveOutreach !== false &&
                  lead.queueStatus !== 'closed' && button('设为下一步', { onClick: setPlan }))),
            h('div', null,
              setting('首响', '加入到第一条人工回复', first?.state === 'replied' ? h(Fragment, null,
                '用时 ' + first.minutes + ' 分钟', pill('已首响', 'green')) : firstResponsePanel || '待核对'),
              setting('下一步', '到期会提醒负责人', [lead.nextStep, lead.nextAt].filter(Boolean).join(' · ') || '待安排',
                canFollow && dailyAgents && quietButton('改', { onClick: () => setEditor('plan') })),
              setting('客户等级', 'AI 初评，确认后生效', h(Fragment, null, gradeLabel(displayGrade(lead)),
                item?.name && h('small', null, item.name),
                confidenceLabel(lead.automaticGrade?.confidence) && h('small', null, 'AI ' + confidenceLabel(lead.automaticGrade.confidence))),
                canFollow && dailyAgents && quietButton('改判', { onClick: () => setEditor('plan') })),
              setting('核心需求', '从聊天里提取，可修正', value('needs')),
              setting('预算', '根据客户表达整理', value('budget')),
              setting('联系方式', '客户的偏好', value('contact'))),
            followForm(),
            phoneUnavailable && h('div', { className: 'sales-actions' },
              button('导入电话录音', { disabled: true, title: '当前运行方式不支持录音转写' })),
            plan,
            teamMode && h('details', { className: 'sales-disclosure' }, h('summary', null, '完整档案与修正'),
              h(CustomerDossier, { lead, role, canEdit: canFollow, onLoaded: setDossier })),
            showNote && h('p', { className: 'sales-note' }, note),
            teamMode && canFollow && h('details', { className: 'sales-disclosure' }, h('summary', null, '调整客资状态'),
              h('form', { className: 'sales-submit', onSubmit: event => onSubmit(event, 'queue-status') },
                h('label', null, '客资状态', h('select', { name: 'queue', defaultValue: lead.queueOverride || (lead.queueStatus === 'closed' ? 'closed' : 'auto'),
                  key: lead.queueOverride || lead.queueStatus },
                  h('option', { value: 'auto' }, '按跟进记录识别'), h('option', { value: 'following' }, '跟进中'),
                  h('option', { value: 'reactivate' }, '待二次激活'), h('option', { value: 'closed' }, '已结束'))),
                button('保存状态', { type: 'submit', disabled: busy }))),
            canFollow && onMasterUpload && h('div', { className: 'sales-actions' },
              button('手动上传飞书', { disabled: busy, onClick: onMasterUpload }),
              masterReceipt?.url && h('a', { href: masterReceipt.url, target: '_blank', rel: 'noreferrer' }, '上次飞书上传记录')),
            !teamMode && lead.wecom && h('section', { className: 'sales-section' },
              caption('飞书联调表 · ' + (lead.feishuSync || '待同步')),
              canFollow && lead.feishuSync !== '已同步' && button('重试飞书同步', { disabled: busy, onClick: e => onSubmit(e, 'sync') }))),
          panel === 'chat' && h(Fragment, null,
            onOpenChat && button('打开会话工作区', { onClick: onOpenChat }),
            chatError && caption(chatError, { role: 'alert' }),
            recentChats.length ? h('ol', { className: 'sales-events' }, ...recentChats.map((item, i) =>
              h('li', { key: item.id || item.at + ':' + i }, h('div', { className: 'sales-event-head' },
                h('strong', null, item.from || (item.direction === 'outgoing' ? '销售' : '客户')),
                item.at && h('time', { dateTime: item.at, className: 'sales-muted' }, when(item.at))),
              h('p', null, item.text)))) : caption('暂无已同步聊天。')),
          panel === 'reply' && (teamMode ? h(NativeChatWorkspace, { leadId: lead.id, role, initialTab: 'reply',
            assistantOnly: true, customer: lead, generateOnOpen: replyGeneration, onEvidence: onOpenChat })
            : caption('请在团队工作台查看回复草稿。')),
          (panel === 'follow' || panel === 'phone') && h(Fragment, null,
            panel === 'phone' && h('section', { className: 'sales-soft-card' },
              h('h3', null, '导入电话录音'), caption('当前工作台没有可用的录音转写入口。可以在下方记录电话沟通。')),
            followForm(panel === 'phone'),
            teamMode && panel === 'follow' && h(NativeChatWorkspace, { leadId: lead.id, role, initialTab: 'followup', assistantOnly: true, customer: lead }),
            h('details', { className: 'sales-disclosure' }, h('summary', null, '原始跟进与分级记录'), history),
            teamMode && h(CustomerDossier, { lead, role, canEdit: canFollow }))));
    }

    function NativeChatWorkspace({ leadId, role, cachedAt, initialTab, customer, onOpenDetail, onOpenPhone,
      assistantOnly, generateOnOpen, onEvidence, initialMessage, phoneUnavailable, canSyncWeCom }) {
      const mount = useRef(null);
      const workspace = useRef(null);
      const current = useRef(null);
      current.current = { customer, onOpenDetail, onOpenPhone, onEvidence };
      const [error, setError] = useState('');
      useEffect(() => {
        const node = mount.current;
        let disposed = false;
        let release;
        import(workspaceAssets + 'workspace.js').then(({ mountChatWorkspace }) => {
          if (!disposed) workspace.current = release = mountChatWorkspace(node, { actor: role, leadId, embedded: true, initialTab,
            assistantOnly, generateOnOpen, initialMessage, phoneUnavailable, onSession: checkSession, customer: () => current.current.customer,
            onOpenDetail: onOpenDetail ? () => current.current.onOpenDetail() : undefined,
            onOpenPhone: onOpenPhone ? () => current.current.onOpenPhone() : undefined,
            onEvidence: onEvidence ? id => current.current.onEvidence(id) : undefined,
            autoRefresh: teamMode && !assistantOnly,
            collector: canSyncWeCom ? {
              async choices(signal) { return collectorChoices((await collectorRequest(null, signal)).devices); },
              sync: syncCollectorDevice,
            } : undefined,
            chatEndpoint: teamMode ? teamApi + 'chat' : undefined });
        }).catch(() => {
          if (!disposed) setError('无法载入聊单分析，请刷新页面。');
        });
        return () => {
          disposed = true;
          workspace.current = null;
          release?.();
        };
      }, [leadId, role, initialTab, assistantOnly, generateOnOpen, initialMessage, phoneUnavailable, canSyncWeCom]);
      useEffect(() => { void workspace.current?.refresh(); }, [cachedAt]);
      return h('section', { className: 'sales-workspace-pane', 'aria-label': '聊单分析' },
        h('link', { rel: 'stylesheet', href: workspaceAssets + 'workspace.css' }),
        error ? caption(error, { role: 'alert' }) : null,
        h('div', { ref: mount }));
    }
