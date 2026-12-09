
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
          suggestion.evidence.length ? evidenceList(suggestion.evidence, '定级依据') : caption('现有记录还不足以确认具体需求。'),
          suggestion.missing.length > 0 && caption('待确认 · ' + suggestion.missing.join('、')),
          suggestion.nextAction && caption('建议下一步 · ' + suggestion.nextAction),
          suggestion.grade && onAdopt && h('div', { className: 'sales-actions' },
            button('采用建议', { onClick: () => onAdopt(suggestion) }),
            caption('填入下方等级，保存后生效。'))));
    }

    function DailyCustomerActions({ lead, role, busy, onSubmit, gradingReady, canEdit, suggestedStep, timezone }) {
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
        scoped && caption('等级和依据在「画像」页最上面。'),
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
            lead.queueStatus !== 'closed' &&
              label('计划跟进日期', h('input', { name: 'nextAt', type: 'date', defaultValue: lead.nextAt || '' }))),
          lead.queueStatus !== 'closed' &&
            label('下一步跟进', h('input', { key: suggestedStep || 'saved', name: 'nextStep', type: 'text', maxLength: 240, defaultValue: suggestedStep || lead.nextStep || '' })),
          lead.purchaseRating?.canProactiveOutreach === false && caption('提示：该客户有联系偏好或受限记录，排期前请核对联系限制。'),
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
            event.evidence?.length > 0 && evidenceList(event.evidence, '定级依据')))),
        canEdit && h('details', { className: 'sales-daily-form-details' }, h('summary', null, '补录一条跟进'),
          h('form', { className: 'sales-form', onSubmit: event => submit(event, 'backfill') },
            h('div', { className: 'sales-daily-plan' },
              label('实际发生时间（业务时间）', h('input', { name: 'occurredAt', type: 'datetime-local', defaultValue: businessTimeInput(timezone), required: true })),
              label('沟通渠道', h('select', { name: 'channel', defaultValue: '企微' }, ...['企微', '电话', '其他'].map(item => option(item))))),
            label('补录沟通结果', h('textarea', { name: 'note', maxLength: 500, required: true })),
            h('div', null, primary('保存补录')))));
    }

    function FirstResponseReport({ rows }) {
      return h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '首响统计' },
        h('thead', null, h('tr', null, ...['销售', '今天新来的', '当日接管', '批次按时', '批次未达标', '平均工作分钟',
          '中位工作分钟', '今天超时没回', '还没确认']
          .map(label => h('th', { key: label, scope: 'col' }, label)))),
        h('tbody', null, ...rows.map(row => h('tr', { key: row.id },
          h('th', { scope: 'row' }, row.name), h('td', null, row.cohort?.intake ?? 0), h('td', null, row.cohort?.handoff ?? 0),
          h('td', null, row.cohort?.withinSla ?? 0), h('td', null, row.cohort?.missed ?? 0),
          h('td', null, row.averageMinutes ?? '—'),
          h('td', null, row.medianMinutes ?? '—'), h('td', null, row.overdue), h('td', null, row.unknown))))));
    }

    function FirstResponsePanel({ response, owner, confirming, matching, candidates, busy, onAsk, onConfirm, onMatch, onConfirmMatch }) {
      const label = firstResponseStatus(response);
      return h('section', { className: 'sales-section', 'aria-label': '首响' },
        caption(label, { role: 'status' }),
        response.reason === 'possible-reply' && onMatch && button('确认是这位客户', { onClick: onMatch }),
        owner && matching && candidates.map(candidate => h('div', { key: candidate.id, className: 'sales-actions' },
          h('a', { href: '/sales/team?' + new URLSearchParams({ customer: candidate.id }), target: '_blank', rel: 'noreferrer' },
            '确认企微聊天 · ' + candidate.name),
          button('确认关联', { disabled: busy, onClick: () => onConfirmMatch(candidate.id) }))),
        owner && ['waiting', 'unknown'].includes(response.state) &&
          button(confirming ? '确认已回复' : '我已回复', { disabled: busy, onClick: confirming ? onConfirm : onAsk }));
    }

    const recordingStates = { queued: '排队中', running: '转写中', ready: '已转写', failed: '转写失败', revoked: '已撤销' };

    function CustomerRecordings({ leadId, timezone }) {
      const [data, setData] = useState(null);
      const [detail, setDetail] = useState(null);
      const [editing, setEditing] = useState('');
      const [busy, setBusy] = useState(false);
      const [feedback, setFeedback] = useState(null);
      const controller = useRef(null);
      const params = id => new URLSearchParams({ customerId: leadId, ...(id && { recordingId: id }) });
      const fetchList = signal => salesApi('recordings?' + params(), null, signal);
      useEffect(() => {
        const scope = new AbortController();
        controller.current = scope;
        let timer;
        async function poll() {
          try { setData(await fetchList(scope.signal)); }
          catch (error) {
            if (!scope.signal.aborted) {
              if ([401, 403, 404].includes(error.status)) { setData(null); setDetail(null); setEditing(''); }
              setFeedback({ error: true, text: error.message });
            }
          }
          if (!scope.signal.aborted) timer = setTimeout(poll, 3500);
        }
        void poll();
        return () => { scope.abort(); clearTimeout(timer); };
      }, [leadId]);
      const perform = async operation => {
        const signal = controller.current.signal;
        setBusy(true);
        setFeedback(null);
        try { await operation(signal); }
        catch (error) { if (!signal.aborted) setFeedback({ error: true, text: error.message }); }
        finally { if (!signal.aborted) setBusy(false); }
      };
      const changed = async signal => {
        setData(await fetchList(signal));
        document.dispatchEvent(new Event('sales-recordings-changed'));
      };
      const upload = event => {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        const file = fields.get('file');
        if (!file?.size || file.size > 50 * 1024 * 1024) {
          setFeedback({ error: true, text: '请选择一份不超过 50 MiB 的音频文件' });
          return;
        }
        void perform(async signal => {
          const query = params();
          query.set('extension', file.name.split('.').at(-1).toLowerCase());
          query.set('occurredAt', fields.get('occurredAt') + '+08:00');
          if (fields.get('callId')) query.set('callId', fields.get('callId'));
          const response = await fetch(teamApi + 'recordings-upload?' + query, {
            method: 'POST', body: file, signal,
            headers: { 'content-type': 'application/octet-stream', 'x-sales-recording-metadata': encodeURIComponent(JSON.stringify({
              note: fields.get('note'), participants: fields.get('participants'),
            })) },
          });
          checkSession(response);
          const result = await response.json().catch(() => null);
          if (!response.ok) throw new Error(result?.error || (response.status === 413 ? '录音文件超过服务器限制（最大 50 MiB）' : '录音上传失败（HTTP ' + response.status + '）'));
          if (!result) throw new Error('录音上传返回异常，请刷新重试');
          form.reset();
          setFeedback({ text: result.duplicate ? '这份录音已导入' : '录音已上传，等待转写' });
          await changed(signal);
        });
      };
      const openTranscript = row => perform(async signal => {
        const result = await salesApi('recordings?' + params(row.id), null, signal);
        setEditing('');
        setDetail(result.recording);
      });
      const write = (row, action, values = {}) => perform(async signal => {
        const result = await salesApi('recordings?' + params(row.id), { action, version: row.transcriptVersion, ...values }, signal);
        setEditing('');
        setDetail(action === 'correct' ? result.recording : null);
        setFeedback({ text: { correct: '转写已修订，相关分析与纪要待更新', retry: '已重新排队', revoke: '已撤销录音，相关分析与纪要待更新' }[action] });
        await changed(signal);
      });
      const correct = event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const segments = detail.transcript.segments.map((part, index) => ({
          ...part, text: form.get('text-' + index), speaker: form.get('speaker-' + index),
        }));
        void write(detail, 'correct', { segments });
      };
      return h('section', { className: 'sales-soft-card sales-recordings', 'aria-label': '电话录音' },
        h('h3', { className: 'sales-card-title' }, h('span', { className: 'sales-row-icon', 'data-tone': 'indigo', 'aria-hidden': true }, glyph('mic', 13)), '电话录音'),
        data?.asrConfigured === false && caption('提示：云端尚未配置硅基流动语音转写密钥（DSH_SALES_ASR_API_KEY），录音可先上传保存，配置后点「重新转写」即可自动转文字。'),
        data?.canUpload && h('form', { className: 'sales-form', onSubmit: upload },
          h('label', null, '录音文件', h('input', { name: 'file', type: 'file', accept: '.mp3,.wav,.m4a,.ogg,.aac,.amr', required: true })),
          h('label', null, '实际通话时间（UTC+8）', h('input', { name: 'occurredAt', type: 'datetime-local', defaultValue: businessTimeInput(timezone), required: true })),
          data.manualCalls.length > 0 && h('label', null, '关联已有电话补录', h('select', { name: 'callId' },
            h('option', { value: '' }, '按通话时间核对'),
            ...data.manualCalls.map(row => h('option', { key: row.id, value: row.id },
              when(row.occurredAt) + ' · ' + row.text.slice(0, 60))))),
          h('label', null, '参与人（选填，以逗号分隔）', h('input', { name: 'participants', maxLength: 240 })),
          h('label', null, '备注（选填）', h('textarea', { name: 'note', maxLength: 500, rows: 2 })),
          button(busy ? '处理中…' : '上传录音', { type: 'submit', disabled: busy })),
        feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status' }),
        !data && !feedback && caption('正在读取电话录音…'),
        data && (data.recordings.length ? h('ol', { className: 'sales-events' }, ...data.recordings.map(row => {
          const media = row.mediaRef;
          const current = detail?.id === row.id && detail.transcriptVersion === row.transcriptVersion;
          return h('li', { key: row.id, 'data-revoked': Boolean(row.revokedAt), 'data-recording-state': row.state },
            h('strong', null, when(row.occurredAt) + ' · ' + recordingStates[row.state]),
            row.note && h('p', null, row.note),
            row.issue && caption(row.issue, { role: 'status' }),
            !row.revokedAt && h(Fragment, null,
              h('audio', { src: media, controls: true, preload: 'none', 'aria-label': '播放电话录音' }),
              h('div', { className: 'sales-actions' },
                h('a', { href: media + '&download=1' }, '下载录音'),
                row.state === 'ready' && button(current ? '收起原文' : '查看转写原文', {
                  disabled: busy, onClick: () => current ? (setDetail(null), setEditing('')) : openTranscript(row),
                }),
                data.canEdit && row.state === 'failed' && button('重试转写', { disabled: busy, onClick: () => write(row, 'retry') }),
                data.canEdit && button('撤销录音', { disabled: busy, onClick: () => setEditing('revoke:' + row.id) })),
              editing === 'revoke:' + row.id && h('form', { className: 'sales-form', onSubmit: event => {
                event.preventDefault();
                void write(row, 'revoke', { reason: new FormData(event.currentTarget).get('reason') });
              } },
              h('label', null, '撤销原因', h('input', { name: 'reason', required: true, maxLength: 500 })),
              button('确认撤销', { type: 'submit', disabled: busy }),
              button('取消', { onClick: () => setEditing('') })),
              current && detail.transcript && h(Fragment, null,
                caption('转写版本 ' + row.transcriptVersion),
                editing === 'correct' ? h('form', { className: 'sales-form', onSubmit: correct },
                  ...detail.transcript.segments.map((part, index) => h('div', { key: index },
                    h('label', null, part.startSec + '–' + part.endSec + ' 秒 · 说话人',
                      h('input', { name: 'speaker-' + index, defaultValue: part.speaker, maxLength: 80 })),
                    h('label', null, '转写文本', h('textarea', { name: 'text-' + index, defaultValue: part.text, required: true, rows: 2 })))),
                  button('保存纠错并重新分析', { type: 'submit', disabled: busy }),
                  button('取消', { onClick: () => setEditing('') })) :
                  h(Fragment, null, ...detail.transcript.segments.map((part, index) =>
                    h('p', { key: index }, part.startSec + '–' + part.endSec + ' 秒 · ' + part.speaker + ' · ' + part.text)),
                  data.canEdit && button('纠错', { disabled: busy, onClick: () => setEditing('correct') })))));
        })) : caption('暂无导入的电话录音。')));
    }

    const detailChatReads = new Map();
    function readDetailChat(id, version) {
      const key = JSON.stringify([id, version]);
      if (!detailChatReads.has(key)) {
        const query = new URLSearchParams({ lead: id, mode: 'single' });
        detailChatReads.set(key, salesApi('chat?' + query, null, AbortSignal.timeout(15000))
          .finally(() => detailChatReads.delete(key)));
      }
      return detailChatReads.get(key);
    }

    function CustomerDetail({ lead, agents, dailyAgents, role, busy, onSubmit, onRevokeBackfill, gradingReady,
      readOnly, onMasterUpload, masterReceipt, firstResponsePanel, onConfirmFollowup, initialPanel = 'overview', onClose, feedback, onOpenChat, phoneUnavailable, timezone, onDealSaved, onCrmChanged }) {
      const [panel, setPanel] = useState(initialPanel);
      useEffect(() => setPanel(initialPanel), [initialPanel, lead?.id]);
      const [editor, setEditor] = useState('');
      const [replyGeneration, setReplyGeneration] = useState(false);
      const [confirmBackfill, setConfirmBackfill] = useState('');
      const [chat, setChat] = useState(null);
      const [dossier, setDossier] = useState(null);
      const [followDate, setFollowDate] = useState(lead?.nextAt || '');
      // 补记草稿放在详情这一层：切到别的分区再回来，已写的内容还在；保存成功（出现新记录）后清空
      const [followDraft, setFollowDraft] = useState({});
      // AI 军师打开过就一直挂着（切走时只隐藏）：已生成或正在生成的回答不会因为切分区丢掉，额度也不白扣
      const [coachMounted, setCoachMounted] = useState(false);
      useEffect(() => { if (panel === 'coach') setCoachMounted(true); }, [panel]);
      useEffect(() => setCoachMounted(false), [lead?.id]);
      const [followIssue, setFollowIssue] = useState('');
      const latestEventId = lead?.events?.[0]?.id || '';
      useEffect(() => { setFollowDraft({}); setFollowIssue(''); }, [lead?.id, latestEventId]);
      const draftField = name => ({ defaultValue: followDraft[name] ?? '', onInput: event => {
        const { value } = event.target;
        setFollowDraft(current => ({ ...current, [name]: value }));
        setFollowIssue('');
      } });
      const [chatError, setChatError] = useState('');
      const [chatRefresh, setChatRefresh] = useState(0);
      const chatVersion = lead?.chatFacts?.version ?? lead?.profile?.chatsUpdatedAt;
      const planEditor = useRef(null);
      useEffect(() => { if (editor) planEditor.current?.scrollIntoView({ block: 'nearest' }); }, [editor]);
      useEffect(() => setFollowDate(lead?.nextAt || ''), [lead?.nextAt]);
      useEffect(() => {
        if (!teamMode || !lead) return;
        let active = true;
        setChatError('');
        readDetailChat(lead.id, chatVersion).then(result => {
          if (active && result.active?.id === lead.id) setChat(result.active);
        }, failure => { if (active) setChatError(failure.message); });
        return () => { active = false; };
      }, [lead?.id, chatVersion, chatRefresh]);
      if (!lead) return caption('请选择客户。');
      const assignable = !readOnly && !lead.owner && role === 'manager';
      const canFollow = lead.capabilities?.edit === true;
      const events = lead.events || [];
      const followups = events.filter(event => event.type === 'follow' && !event.revokedAt);
      const recentChats = chat?.messages ?? recentChatsFor(lead);
      const portrait = chat?.id === lead.id ? chat?.portraitHistory?.[0] : null;
      const item = chat?.purchaseRating?.active;
      const advice = (chat?.purchaseRating ? item?.candidate?.nextAction : '') || portrait?.approach;
      const evidence = chat?.messages?.filter(message => portrait?.evidence?.includes(message.id)) || [];
      const fields = (dossier?.id === lead.id ? dossier.fields : chat?.id === lead.id ? chat?.dossier?.fields : null) || {};
      const card = portrait?.portrait?.card || null;
      const value = key => {
        const field = (key === 'needs' || key === 'budget') && chat?.purchaseRating?.items.length ? item?.fields[key] : fields[key];
        return field?.state === 'cleared' ? '已手动清空' : field?.value || (field?.candidates?.length ? '有几个说法，待确认' : '还不知道');
      };
      const aiValue = (key, guess) => {
        const known = value(key);
        return known !== '还不知道' || !guess ? known : h(Fragment, null, guess, h('span', { className: 'sales-ai-mark', title: 'AI 从聊天里看出来的，还没人工确认' }, 'AI'));
      };
      const legacyGrade = chat?.purchaseRating?.legacy && !chat.purchaseRating.legacy.cleared ? chat.purchaseRating.legacy.grade : '';
      const shownGrade = displayGrade(lead) || item?.effective?.grade || legacyGrade || '';
      const customerStatus = customerState(lead);
      const note = (lead.note || '').trim();
      const showNote = note && !/^企微新增(?:测试)?客户，等待接待人记录首联。?$/.test(note);
      const setPlan = () => setEditor('suggestion');
      const openReply = generate => { setReplyGeneration(generate); setPanel('reply'); };
      // AI 军师走 V2 销售接口，只对自己能跟进的客户开放（与手机端同一权限）。
      const coachAvailable = teamMode && Boolean(lead.owner) && canFollow;
      const nav = [['overview', '概览'], ...(teamMode ? [['status', '客户状态']] : []), ['chat', '聊天记录'], ['reply', '回复草稿'], ...(coachAvailable ? [['coach', 'AI 军师']] : []),
        ['follow', '跟进记录'], ...(teamMode && lead.owner ? [['phone', '电话录音']] : [])];
      const setting = (label, hint, content, action, icon = '', tone = '') => h('div', { className: 'sales-setting-row', key: label },
        h('div', { className: 'sales-setting-label' }, icon && h('span', { className: 'sales-row-icon', 'data-tone': tone, 'aria-hidden': true }, glyph(icon, 13)),
          h('span', { className: 'sales-setting-copy' }, label, hint && h('small', null, hint))),
        h('div', { className: 'sales-detail-value' }, typeof content === 'string' ? quietValue(content) : content, action));
      const first = lead.firstResponse;
      const followForm = (phone = false) => assignable ? h('form', { className: 'sales-submit', onSubmit: e => onSubmit(e, 'assign') },
        h('select', { name: 'owner', 'aria-label': '跟进人', defaultValue: '', required: true },
          h('option', { value: '' }, '选择跟进人'),
          ...agents.map(agent => h('option', { key: agent.id, value: agent.id }, agent.name))),
        button('确认分派', { type: 'submit', disabled: busy, className: 'sales-button sales-primary' }))
        : canFollow ? h('form', { className: 'sales-form', onSubmit: e => { setFollowIssue(''); onSubmit(e, phone && teamMode ? 'backfill' : 'follow'); },
          // 浏览器的必填气泡在弹窗里常被挡住：没填的项在保存按钮下面写明
          onInvalidCapture: event => {
            const label = event.target.closest('label')?.firstChild?.textContent || '必填项';
            setFollowIssue('请先填写「' + label.replace(/（.*$/, '') + '」');
          },
          key: 'follow-' + latestEventId + (phone ? '-phone' : '') },
          h('label', null, phone ? '电话里聊了什么' : '补记一条跟进', h('textarea', {
            name: 'note', rows: 2, required: true, maxLength: 500, ...draftField(phone ? 'phoneNote' : 'note'),
            placeholder: '电话或线下沟通的情况写在这里，企微聊天会自动记录',
          })),
          phone && teamMode && h(Fragment, null, h('input', { type: 'hidden', name: 'channel', value: '电话' }),
            h('label', null, '实际通话时间（UTC+8）', h('input', { type: 'datetime-local', name: 'occurredAt', required: true }))),
          !phone && teamMode && lead.queueStatus !== 'closed' && followDate && followDate !== (lead.nextAt || '') && !lead.nextStep &&
            h('label', null, '下一步跟进（改了下次跟进日期就要写）', h('input', { name: 'followNextStep', required: true, maxLength: 240,
              placeholder: '例如：周五发报价单', ...draftField('followNextStep') })),
          h('div', { className: 'sales-actions sales-detail-actions' },
            !phone && teamMode && h('label', null, '渠道', h('select', { name: 'channel', defaultValue: '企微' },
              ...['企微', '电话', '其他'].map(channel => h('option', { key: channel }, channel)))),
            !phone && lead.queueStatus !== 'closed' && h('label', null, '下次跟进', h('input', { name: 'nextAt', type: 'date',
              value: followDate, onChange: event => setFollowDate(event.target.value) })),
            button('保存', { type: 'submit', disabled: busy, className: 'sales-button sales-primary' })),
          followIssue && caption(followIssue, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          // 保存结果写在表单旁边：详情顶部的提示在弹窗滚到下面时看不到
          !followIssue && feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error })) : null;
      const plan = dailyAgents && h('details', { className: 'sales-disclosure', ref: planEditor, open: editor ? true : undefined,
        onToggle: event => { if (!event.currentTarget.open && editor) setEditor(''); } },
        h('summary', null, canFollow ? '改等级和下一步' : '看等级和下一步'),
        h(DailyCustomerActions, { lead, role, busy, onSubmit, gradingReady, timezone, canEdit: canFollow,
          suggestedStep: editor === 'suggestion' ? advice : undefined }));
      const history =           events.length ? h('ol', { className: 'sales-events' }, events.map((event, i) => {
            const backfill = event.type === 'follow' && event.recordedBy && event.id;
            const mayRevoke = dailyAgents && backfill && !event.revokedAt && canFollow && event.recordedBy === role;
            return h('li', { key: event.id || event.at + ':' + i, 'data-revoked': Boolean(event.revokedAt) },
              h('div', { className: 'sales-event-head' },
                h('div', { className: 'sales-person' },
                  h('strong', null, (event.actorName || resolveAgentName(event.actor, agents)) + ' · ' +
                    (event.channel || eventLabel[event.type] || '更新客资') + (backfill ? ' · 补录' : '')),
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
          ...nav.map(([id, label]) => h('button', { key: id, type: 'button', 'aria-current': panel === id ? 'step' : undefined,
            onClick: () => id === 'reply' ? openReply(false) : setPanel(id) }, glyph(id === 'phone' ? 'mic' : id === 'coach' ? 'sparkle' : id === 'status' ? 'target' : id), label,
          id === 'chat' && h('small', null, lead.chatFacts?.count ?? recentChats.length)))),
        h('div', { className: 'sales-split-main sales-detail-main' },
          h('header', { className: 'sales-customer-header' },
            h('div', { className: 'sales-customer-identity' }, avatarTile(lead.name, 'sales-customer-avatar'),
              h('div', null, h('div', { className: 'sales-customer-name' }, h('h2', null, lead.name),
              shownGrade && gradeLabel(shownGrade), pill(customerStatus.text, customerStatus.tone),
              lead.identityPending && status('身份还没对上')),
            caption([lead.source, lead.enteredAt && when(lead.enteredAt) + ' 加入', lead.owner?.name ? '负责人 ' + lead.owner.name : '未分派'].filter(Boolean).join(' · ')),
            lead.transfers?.length > 0 && (() => {
              // 负责过的人：杨杨（11/20–11/24）→ 周佳玥（11/24 至今）
              const md = at => { const d = new Date(at); return Number.isFinite(d.getTime()) ? (d.getMonth() + 1) + '/' + d.getDate() : '?'; };
              const rows = lead.transfers;
              const spans = [{ name: rows[0].from?.name, start: lead.enteredAt, end: rows[0].at },
                ...rows.map((row, index) => ({ name: row.to?.name, start: row.at, end: rows[index + 1]?.at, via: row.via, by: row.by }))];
              return h('p', { className: 'sales-owner-history' }, h('span', { className: 'sales-label' }, '负责过'),
                ...spans.flatMap((span, index) => [index > 0 && h('span', { key: 'a' + index, className: 'sales-owner-arrow', title: span.via + (span.by ? ' · ' + span.by + ' 操作' : '') }, '→'),
                  h('span', { key: 'p' + index, 'data-current': !span.end || undefined }, (span.name || '?') + '（' + (span.start ? md(span.start) : '?') + '–' + (span.end ? md(span.end) : '至今') + '）')]).filter(Boolean),
                h('small', null, rows.at(-1).via));
            })())),
            h(CloseButton, { onClose })),
          feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error }),
          panel === 'overview' && h(Fragment, null,
            h('section', { className: 'sales-soft-card sales-ai-card', 'aria-label': 'AI 建议' },
              h('div', { className: 'sales-actions' }, pill(h(Fragment, null, glyph('sparkle', 12), 'AI 看这个客户'), 'blue'), h('span', { className: 'sales-label' },
                [portrait?.coverage && '看了 ' + portrait.coverage.count + ' 条聊天', portrait?.at && when(portrait.at)].filter(Boolean).join(' · '))),
              portrait?.stale && caption('后面又有新聊天，画像可以更新一下了', { role: 'status', className: 'sales-muted sales-stale-note' }),
              (card?.headline || portrait?.summary) && h('p', { className: 'sales-ai-headline' }, card?.headline || portrait.summary),
              h('p', { className: advice ? undefined : 'is-placeholder' }, advice ? '下一步：' + ({ '先确认当前要推进的购买事项。': '先问清楚客户最想要哪个产品。' }[advice] || advice) :
                recentChats.length ? (portrait ? 'AI 还没给出下一步，在会话右边的「画像」里点「更新画像」。' : '还没生成画像，在会话右边的「画像」里点一下就有。') : '还没有聊天，等客户发消息或记一条跟进。'),
              ...evidence.slice(0, 2).map(message => caption('“' + message.text + '” · ' + when(message.at), { key: message.id, className: 'sales-muted sales-ai-quote' })),
              h('div', { className: 'sales-actions' },
                teamMode && button('生成回复草稿', { className: 'sales-button sales-primary', disabled: !recentChats.length && !followups.length,
                  onClick: () => openReply(true) }),
                coachAvailable && button('问 AI 军师', { onClick: () => setPanel('coach') }),
                canFollow && dailyAgents && advice && !portrait?.stale && chat?.purchaseRating?.canProactiveOutreach !== false &&
                  lead.queueStatus !== 'closed' && button('设为下一步', { onClick: setPlan }))),
            teamMode && h(DealRegister, { key: lead.id + '|' + role, lead, role, canAdd: canFollow,
              today: businessTimeInput(timezone).slice(0, 10), onSaved: onDealSaved }),
            h('div', { className: 'sales-setting-list' },
              !retiredFirstResponse && setting('第一次回复', '从加好友到我们第一次回他', first?.state === 'replied' ?
                pill(firstResponseStatus(first), 'green') : firstResponsePanel || firstResponseStatus(first)),
              !retiredFirstResponse && lead.followupResponse && setting('跟进回复', '', followupResponseStatus(lead.followupResponse),
                lead.followupResponse.state === 'waiting' && onConfirmFollowup && quietButton('确认已回复跟进', { onClick: onConfirmFollowup, disabled: busy })),
              setting('下一步', '到日子会提醒负责人', [lead.nextStep, lead.nextAt].filter(Boolean).join(' · ') || '还没安排',
                canFollow && dailyAgents && quietButton('改', { onClick: () => setEditor('plan') })),
              setting('客户等级', legacyGrade && !displayGrade(lead) ? '以前定的' : 'AI 先定，你确认后生效', h(Fragment, null, shownGrade ? gradeLabel(shownGrade) : quietValue('还没定'),
                item?.name && h('small', null, item.name),
                confidenceLabel(lead.automaticGrade?.confidence) && h('small', null, 'AI ' + confidenceLabel(lead.automaticGrade.confidence))),
                canFollow && dailyAgents && quietButton('改一下', { onClick: () => setEditor('plan') })),
              setting('客户想要什么', '从聊天里看出来的，可以改', aiValue('needs', card?.want)),
              card?.city && setting('所在城市', '', aiValue('city', card.city)),
              setting('预算', '客户自己说过的', value('budget')),
              setting('联系方式', '客户希望怎么联系', value('contact'))),
            followForm(),
            teamMode && lead.owner && h('div', { className: 'sales-actions' },
              button(canFollow && !phoneUnavailable ? '导入电话录音' : '查看电话录音', { onClick: () => setPanel('phone') })),
            plan,
            teamMode && h('details', { className: 'sales-disclosure' }, h('summary', null, '全部资料（可以改）'),
              h(CustomerDossier, { lead, role, canEdit: canFollow, onLoaded: setDossier })),
            showNote && h('p', { className: 'sales-note' }, note),
            lead.statusReason && h('p', { className: 'sales-auto-status', 'data-status': lead.queueStatus },
              h('b', null, queueLabel(lead)), ' · ', lead.statusReason,
              h('small', null, lead.statusByAi ? 'DeepSeek 看聊天自动判断' : '工作台按聊天时间自动判断'),
              lead.statusUncertain && h('em', null, lead.statusUncertain)),
            canFollow && onMasterUpload && h('div', { className: 'sales-actions' },
              button('现在同步到飞书客户表', { disabled: busy, onClick: onMasterUpload }),
              masterReceipt?.url && h('a', { href: masterReceipt.url, target: '_blank', rel: 'noreferrer' }, '看上次同步的飞书记录')),
            !teamMode && lead.wecom && h('section', { className: 'sales-section' },
              caption('飞书客户表 · ' + (lead.feishuSync || '待同步')),
              canFollow && lead.feishuSync !== '已同步' && button('重试飞书同步', { disabled: busy, onClick: e => onSubmit(e, 'sync') }))),
          panel === 'chat' && h(Fragment, null,
            // 聊天记录只来自销售上传的截图：名下的企微客户可以直接上传、核对、保存
            teamMode && canFollow && wecomCustomerId(lead.id) && h(ScreenshotImport, { lead, key: lead.id,
              onSaved: () => { setChatRefresh(value => value + 1); onCrmChanged?.(); } }),
            onOpenChat && button('打开会话工作区', { onClick: onOpenChat }),
            chatError && h(Fragment, null, caption(chatError, { role: 'alert' }),
              quietButton('重新读取聊天', { onClick: () => setChatRefresh(value => value + 1) })),
            recentChats.length ? h('ol', { className: 'sales-events' }, ...recentChats.map((item, i) =>
              h('li', { key: item.id || item.at + ':' + i }, h('div', { className: 'sales-event-head' },
                h('strong', null, item.from || (item.direction === 'outgoing' ? '销售' : '客户')),
                item.at && h('time', { dateTime: item.at, className: 'sales-muted' }, when(item.at))),
              h('p', null, item.text)))) : caption('还没有聊天记录。沟通多的客户，上传聊天截图后会显示在这里。')),
          panel === 'reply' && (teamMode ? h(NativeChatWorkspace, { leadId: lead.id, role, initialTab: 'reply',
            assistantOnly: true, customer: lead, generateOnOpen: replyGeneration, onEvidence: onOpenChat })
            : caption('请在团队工作台查看回复草稿。')),
          panel === 'status' && teamMode && h(CrmStatusPanel, { id: lead.id, key: lead.id, canEdit: canFollow, onChanged: onCrmChanged }),
          coachAvailable && (coachMounted || panel === 'coach') && h('div', { hidden: panel !== 'coach' }, h(CoachPanel, { lead, key: lead.id })),
          panel === 'coach' && !coachAvailable && caption('只能对自己名下的客户使用 AI 军师。'),
          (panel === 'follow' || panel === 'phone') && h(Fragment, null,
            panel === 'phone' && teamMode && h(CustomerRecordings, { leadId: lead.id, timezone, key: lead.id }),
            followForm(panel === 'phone'),
            teamMode && panel === 'follow' && h(NativeChatWorkspace, { leadId: lead.id, role, initialTab: 'followup', assistantOnly: true, customer: lead }),
            h('details', { className: 'sales-disclosure' }, h('summary', null, '原始跟进与分级记录'), history),
            teamMode && h(CustomerDossier, { lead, role, canEdit: canFollow }))));
    }

    function NativeChatWorkspace({ leadId, role, cachedAt, initialTab, customer, onOpenDetail, onOpenPhone, onUploadShots,
      assistantOnly, generateOnOpen, onEvidence, initialMessage, phoneUnavailable, canSyncWeCom }) {
      const mount = useRef(null);
      const workspace = useRef(null);
      const current = useRef(null);
      current.current = { customer, onOpenDetail, onOpenPhone, onEvidence, onUploadShots };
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
            onUploadShots: onUploadShots ? () => current.current.onUploadShots() : undefined,
            onEvidence: onEvidence ? id => current.current.onEvidence(id) : undefined,
            autoRefresh: teamMode && !assistantOnly,
            collector: canSyncWeCom && !retiredCollection ? {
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
