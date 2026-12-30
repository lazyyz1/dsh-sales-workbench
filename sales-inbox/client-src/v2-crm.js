
    // —— 电脑端 V2 客户工作台（今日日程、客户队列、沟通记录与跟进计划）——
    const crmBuckets = { P0_URGENT: '等我回', P1_OVERDUE: '已逾期', P1_DUE: '今天跟进', P2_WAITING: '等客户', P3_CLOSED: '已结案', GRADE_UPDATE: '今日待更新' };
    const crmReasons = { terminal_closed: '已结案', sleeping_waiting: '等待唤醒', sleeping_overdue: '唤醒日已过',
      sleeping_due: '今天需唤醒', never_contacted: '尚未首联', returning: '回流待联系', contact_restricted: '客户已设勿扰',
      touched_today: '今日已跟进', follow_overdue: '跟进已逾期', follow_due: '今天需跟进', waiting: '等待客户回复' };
    const crmStages = { new: '新客户', contacting: '跟进中', proposal: '方案沟通', appointed: '已预约', sleeping: '休眠', lost: '已结束', won: '已成交' };
    const crmGrades = { S: 'S', A: 'A', B: 'B', C: 'C', pending: '待评估' };
    const crmEndReasons = { refused: '明确拒绝', budget: '预算不符', irrelevant: '同行或广告', customer_deleted: '客户删好友' };
    const crmLegacyEnd = { legacy_closed: '旧系统已结束（原因未记录）', pc_closed: '在旧版工作台手动结束（未选原因）' };
    const crmTagKinds = { custom: '自定义', need: '需求', budget: '预算', decision: '决策人', other: '其他' };
    const crmTagCaption = kind => crmTagKinds[kind] || ({ channel: '渠道', product: '产品' })[kind] || kind;
    const crmQuickNotePresets = ['已核规模', '挖出痛点', '已约时间', '嫌贵', '需商量'];
    // Contract 5 / P0-02 速记动作与标签强互斥（前端即时兜底，服务端同样强校验）
    function crmToggleQuickNoteTag(list, tag) {
      const current = Array.isArray(list) ? list : [];
      const active = current.includes(tag);
      if (active) return { tags: current.filter(x => x !== tag), clearNextDate: false };
      if (tag === '未接通') {
        return { tags: [...current.filter(x => !['未接通', '已接通', '挖出痛点'].includes(x)), '未接通'], clearNextDate: true };
      }
      if (tag === '已接通' || tag === '挖出痛点') {
        return { tags: [...current.filter(x => x !== '未接通' && x !== tag), tag], clearNextDate: false };
      }
      return { tags: [...current, tag], clearNextDate: false };
    }
    function crmBuildQuickNotePayload({ version, text, noteTags = [], noteNextDate = '', blocked = false, noteActions = false, today = crmToday() }) {
      const isAttempt = noteTags.includes('未接通');
      const cleanedTags = isAttempt
        ? noteTags.filter(t => !['已接通', '挖出痛点'].includes(t))
        : noteTags.filter(t => t !== '未接通');
      const payload = {
        version,
        text: String(text || '').trim(),
        quickTags: cleanedTags,
        source: 'note',
        ...(!blocked && !isAttempt && crmDateOk(noteNextDate) && noteNextDate >= today ? { nextFollowAt: noteNextDate } : {}),
      };
      if (noteActions) {
        payload.action = isAttempt ? 'attempt' : cleanedTags.includes('已接通') ? 'connected' : 'note';
      }
      return payload;
    }
    const crmEventNames = { import: '客户入池', follow: '跟进记录', grade: '评级调整', 'grade-confirmed': '确认等级不变', 'grade-downgrade': '评级自动降级', 'queue-status': '跟进状态变更',
      handoff: '客户转交', assign: '客户分配', stage: '阶段变更', deal: '成交登记', note: '客户备注', memo: '客户备注',
      'purchase-grade': '购买事项评级', 'purchase-fact': '购买信息更新', 'wecom-inherited': '企微客户接替',
      'wecom-transfer-failed': '企微接替失败', 'wecom-removed': '企微好友删除', 'wecom-restored': '企微好友恢复',
      'identity-claim': '客户身份认领', touch: '触达记录' };
    const portraitFieldOrder = [
      ['city', '所在城市'],
      ['subject', '经营科目'],
      ['scale', '校区与学员规模'],
      ['needDirection', '核心需求方向'],
      ['blocker', '未转化卡点/顾虑'],
      ['decision', '决策人关系'],
    ];
    Object.assign(v2Messages, {
      INVALID_INPUT: '请检查提交内容和核实依据。',
      LOGIN_REQUIRED: '请先登录公司工作台。',
      ACCESS_DENIED: '没有此操作权限，请核对当前岗位。',
      NOT_FOUND: '找不到此操作或功能尚未启用。',
      CONFLICT: '当前状态已变化或操作受限，请刷新核对。',
      UPSTREAM_ERROR: '外部服务暂时无法响应，请稍后再试。',
      SERVICE_UNAVAILABLE: '工作台暂时不可用，请稍后再试。',
      CURSOR_INVALID: '分页已失效，已回到第一页。',
      VERSION_CONFLICT: '客户已被别人更新，已刷新为最新内容。',
      MANUAL_CUSTOMER_ONLY: '仅手动添加的客资支持删除，系统同步客资不可删除。',
      ACTIVE_DEAL_BLOCKS_DELETE: '该客户已有有效成交记录，请先撤销成交后再删除。',
      NO_SUGGESTION: '这条建议已经处理过了，已刷新。',
      SUGGESTION_CHANGED: '建议已变化，已刷新为最新内容。',
      CRM_NOT_MIGRATED: '这位客户还没迁移到新版跟进，请联系管理员。',
      DEAL_REQUIRED: '请先登记成交。',
      DEAL_REQUEST_CONFLICT: '这次登记与已有成交记录不一致，请刷新核对。',
      PURCHASE_SELECTION_REQUIRED: '请先确认本次要跟进的购买事项。',
      PURCHASE_TARGET_MISMATCH: '计划内容与所选事项不符，请核对。',
      CONTACT_CHANNEL_BLOCKED: '客户未允许这种联系方式，请核实渠道。',
      CONTACT_RESTRICTED: '客户已设勿扰，暂停主动跟进与军师话术建议。',
      METHOD_NOT_ALLOWED: '这个操作方式不受支持。',
      UNSUPPORTED_MEDIA_TYPE: '提交格式不受支持，请检查文件或请求类型。',
      VOICE_EMPTY: '没有听清语音，请靠近麦克风再试。',
      VOICE_UNAVAILABLE: '语音输入暂不可用，请直接输入文字。',
      VOICE_ASR_UNAVAILABLE: '语音识别服务暂不可用，请稍后重试。',
      VOICE_TOO_LARGE: '语音文件过大，请缩短录音。',
      COACH_SCREENSHOT_EMPTY: '未在截图中识别到聊天文字，请换一张清晰的对话截图。',
      COACH_SCREENSHOT_TOO_LARGE: '截图不能超过 6 MiB，请压缩或裁剪后重试。',
      COACH_SCREENSHOT_INVALID_IMAGE: '截图格式有误，请重新选择 PNG、JPEG 或 WebP 图片。',
      VOICE_INVALID_AUDIO: '录音格式或时长不符合要求，请重新录制。',
      RATE_LIMITED: '操作过于频繁，请稍后重试。',
      UPSTREAM_UNAVAILABLE: '工作台服务暂不可用，请稍后重试。',
      BOSS_BRAIN_UNAVAILABLE: '老板大脑暂时不可用，请稍后再试。',
      BOSS_BRAIN_BUSY: '上一条提问还在处理中，请稍后再试。',
      DIRECTIVE_NOT_FOUND: '找不到这条交办，请刷新列表。',
      DIRECTIVE_VERSION_CONFLICT: '交办已更新，请刷新后再操作。',
      DIRECTIVE_INVALID_STATE: '当前交办状态不允许此操作。',
      DIRECTIVE_DND_BLOCKS_FOLLOWUP: '客户已设勿扰，只能交办内部核查。',
      DIRECTIVE_DND_ACK_REQUIRED: '请确认仅作内部核查，不对客联系。',
      DIRECTIVE_CHANNEL_BLOCKED: '此交办违反联系限制，请核对渠道和内容。',
      DIRECTIVE_RECEIPT_REQUIRED: '请填写 5 至 500 字的办理回执。',
      DIRECTIVE_ASSIGNEE_INVALID: '执行人的销售资格已变化，请重新选择。',
      DIRECTIVE_CONTEXT_INVALID: '客户归属、跟进范围或购买事项已变化，请重新核对。',
      DIRECTIVE_DRAFT_BACKLOG_LIMIT: '待确认交办草稿已达上限，请先确认下发或取消旧草稿。',
      IDEMPOTENCY_CONFLICT: '该请求标识已用于其他内容，请刷新后重试。',
      BOSS_BRAIN_RATE_LIMITED: '今日 AI 调用次数已达上限。',
      BOSS_BRAIN_PAUSED: '老板大脑的模型调用已暂停。',
      READ_ONLY: '当前为只读模式，无法保存。',
      WECOM_ACCOUNT_NOT_FOUND: '企微账号不存在或暂无权限。',
      CUSTOMER_CLOSED: '客户已结案，不能安排新的跟进日期。',
      MEDIA_EXPIRED: '原图或录音已过留存期。',
      MEDIA_LINK_INVALID: '查看链接已过期，请刷新后重试。',
      MEDIA_NOT_FOUND: '找不到对应的原图或录音文件。',
      DOSSIER_DISABLED: '当前租户尚未启用 6 维画像档案。',
      EVIDENCE_REVOKED: '该批证据已撤回，请刷新核对。',
      ALREADY_RESOLVED: '记录已处理，请刷新查看。',
      FORBIDDEN_SCOPE: '当前账号无权处理此记录。',
      INVALID_ROW_MAPPING: '截图行号与原图对不上，请重新核对后确认。',
      AMBIGUOUS_ROW_MAPPING: '请刷新到最新版本后再确认这批截图。',
      DIRECTION_REQUIRED: '请先选择每条消息的发送方（客户或销售）。',
      HIGH_RISK_REVIEW_REQUIRED: '这批截图存在风险提示，请展开逐条核对后再确认入档。',
      COACH_REQUEST_IN_PROGRESS: 'AI 军师正在处理相同请求，请稍候。',
      DEAL_NOT_FOUND: '找不到对应的成交记录，请刷新核对。',
      MOMENTS_RETIRED: '朋友圈功能已下线。',
    });

    const crmDateOk = value => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const at = new Date(value + 'T00:00:00Z');
      return Number.isFinite(+at) && at.toISOString().slice(0, 10) === value;
    };
    const crmDayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
    const crmToday = (now = Date.now()) => crmDayFormat.format(new Date(now));
    const crmShift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
    const crmTomorrow = (now = Date.now()) => crmShift(crmToday(now), 1);
    function crmAddBusinessDays(dateStr, workdays) {
      let cur = dateStr;
      let added = 0;
      while (added < workdays) {
        cur = crmShift(cur, 1);
        const wd = new Date(cur + 'T00:00:00Z').getUTCDay();
        if (wd !== 0 && wd !== 6) added++;
      }
      return cur;
    }
    function crmDue(date, now = Date.now()) {
      if (!crmDateOk(date)) return '';
      if (date === crmToday(now)) return '今天';
      if (date === crmTomorrow(now)) return '明天';
      return Number(date.slice(5, 7)) + '月' + Number(date.slice(8)) + '日';
    }
    const crmClock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    function crmStamp(value) {
      if (!value) return '未记录';
      if (crmDateOk(value)) return value;
      let instant = value;
      if (typeof value === 'string') {
        if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(value)) instant = value.replace(' ', 'T') + '+08:00';
        else if (!/(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) return '未记录';
      }
      const at = new Date(instant);
      return Number.isFinite(+at) ? crmToday(at) + ' ' + crmClock.format(at) : '未记录';
    }

    function crmStagePatch(stage, value, current, now = Date.now()) {
      if (!Object.hasOwn(crmStages, stage)) throw new Error('请选择阶段。');
      const patch = { stage };
      if (stage === 'lost') {
        if (!Object.hasOwn(crmEndReasons, value)) throw new Error('请选择结束原因。');
        patch.terminalReason = value;
      } else if (stage === 'sleeping') {
        if (!crmDateOk(value) || value < crmTomorrow(now)) throw new Error('唤醒日最早为明天。');
        patch.wakeAt = value;
      } else if (stage === 'won') throw new Error('请先登记成交。');
      if (current.stage === 'sleeping' && stage !== 'sleeping') patch.wakeAt = null;
      return patch;
    }
    const crmPlanBlocked = card => card.contactRestricted ? '客户限制联系，不能安排跟进计划。'
      : card.terminalType ? '客户已结案，重新激活后才能安排跟进。' : '';
    const crmErrorAction = ({ status, code }) => status === 404 || ['CUSTOMER_NOT_FOUND', 'CUSTOMER_ACCESS_REVOKED'].includes(code) ? 'missing'
      : code === 'CURSOR_INVALID' ? 'firstPage'
        : status === 409 && ['VERSION_CONFLICT', 'NO_SUGGESTION', 'SUGGESTION_CHANGED'].includes(code) ? 'refresh' : 'message';
    const crmDefaultBucket = counts => Object.keys(crmBuckets).find(key => counts?.[key] > 0) || 'P0_URGENT';
    const crmGradeMarks = grade => [grade?.reviewDue && ['待复核 · 今日待更新', 'warn'], grade?.scale === 'chain' && ['连锁', ''],
      grade?.scale === 'small' && ['小校区', ''], grade?.nonTarget && ['非目标', ''], grade?.returning && ['回流客户', '']]
      .filter(Boolean).map(([label, tone]) => h('span', { key: label, className: 'sales-meta-flag', 'data-tone': tone || undefined }, label));

    function crmListQuery(filters, page) {
      const query = new URLSearchParams();
      for (const key of ['bucket', 'stage', 'grade', 'q', 'wecomAccount', 'scope', 'planBucket', 'uploadState', 'sort']) {
        if (!filters[key] || filters[key] === 'ALL' || (key === 'uploadState' && filters[key] === 'all')) continue;
        query.set(key, filters[key]);
      }
      if (page) { query.set('asOf', page.asOf); query.set('cursor', page.nextCursor); }
      return query;
    }

    async function crmReadFirst(filters, request, signal) {
      const query = { ...filters };
      const read = () => request('/customers?' + crmListQuery(query), { signal });
      let data;
      try {
        data = await read();
      } catch (error) {
        // A legacy host may reject the plan/upload filters. Preserve the account,
        // search and CRM filters. Never retry an access or unrelated error.
        if (signal.aborted || !query.planBucket || error.status !== 400 || error.code !== 'INVALID_ARGUMENT') throw error;
        if (query.uploadState && query.uploadState !== 'all') {
          delete query.uploadState;
          return crmReadFirst(query, request, signal);
        }
        if (query.sort) {
          delete query.sort;
          return crmReadFirst(query, request, signal);
        }
        const all = query.scope === 'all';
        delete query.scope;
        if (!all) delete query.planBucket;
        try {
          data = await read();
        } catch (fallback) {
          if (!all || signal.aborted || fallback.status !== 400 || fallback.code !== 'INVALID_ARGUMENT') throw fallback;
          delete query.planBucket;
          query.scope = 'all';
          data = await read();
        }
      }
      if (!Array.isArray(data?.items)) throw new Error('客户列表暂时不可用。');
      // Some earlier hosts accept the request but do not group by plan.
      // Keep the accepted query for cursors and never derive totals from one page.
      const legacy = !query.planBucket || !Number.isSafeInteger(data.planCounts?.[query.planBucket]);
      return { data, query, legacy };
    }

    function crmTaskTime(task, state, now) {
      if (state === 'done') return '完成';
      if (state === 'late') {
        const end = task?.end || task?.start;
        const minutes = Math.floor((Date.parse(now) - Date.parse(task?.day + 'T' + end + ':00+08:00')) / 60000);
        return minutes >= 1 && minutes < 60 ? '逾期 ' + minutes + ' 分' :
          minutes >= 60 && minutes < 1440 ? '逾期 ' + Math.floor(minutes / 60) + ' 小时' : '逾期';
      }
      if (state === 'future' && task?.day && now) return crmDue(task.day, now);
      if (task?.start && task.state === 'open' && ['soon', 'later'].includes(state)) return task.start;
      return task ? planBuckets[task.bucket] || '待处理' : '';
    }

    function crmAddedShort(value, now = Date.now()) {
      const full = crmStamp(value);
      if (full === '未记录') return '添加时间未记录';
      const curYear = crmToday(now).slice(0, 4);
      return full.slice(0, 4) === curYear ? full.slice(5) : full.slice(0, 10);
    }

    function CrmRow({ card, selected, onOpen, draft, now, shot, showSource = false }) {
      const { name, organization } = visName(card);
      const readonly = card.readOnly || card.canEdit === false;
      const stopped = card.contactRestricted || card.planBucket === 'stop';
      const fullStamp = crmStamp(card.enteredAt);
      const addedFull = fullStamp === '未记录' ? '添加时间未记录' : '添加 ' + fullStamp;
      const addedShort = crmAddedShort(card.enteredAt, now);
      const manualTag = card.manualEntry === true && visPill('手动添加', 'v-manual-tag');
      const waived = v2Token?.disposition === true && card.disposition?.status === 'waived';
      const busyRow = draft || shot || waived || showSource;
      const sourceLabel = (showSource || readonly) ? (readonly ? (card.ownerName || card.wecomAccountName) : (card.wecomAccountName || card.ownerName)) : '';
      const statusPill = stopped ? visPill('勿扰', 'red')
        : card.uploadState === 'uploaded' ? visPill('已上传', 'green')
        : card.uploadState === 'unuploaded' ? visPill('未上传', 'orange') : null;
      const title = [visTitle(card), organization && !visTitle(card).includes(organization) && organization,
        card.enteredAt && addedFull, card.ownerName, card.wecomAccountName].filter(Boolean).join(' · ');
      return h('button', { type: 'button', className: 'person' + (selected ? ' on' : ''),
        title, 'aria-pressed': selected, onClick: () => onOpen(card.id) },
        h('span', { className: 'avatar' }, [...name][0]),
        h('div', { className: 'grow v-person-body' },
          h('div', { className: 'name' },
            h('b', { className: 'cut grow' }, name, card.manualEntry === true && organization && !name.includes(organization)
              && h('span', { className: 'minor' }, ' · ' + organization)),
            busyRow && manualTag,
            readonly && h('span', { className: 'v-ro-tag' }, visIcon('lock'), '只读'),
            visGrade(card)),
          h('div', { className: 'line v-entered' },
            h('span', { className: 'row v-row-left' },
              h('small', { className: 'v-added', title: addedFull }, addedShort),
              sourceLabel && h('small', { className: 'cut v-owner' }, '· ' + sourceLabel)),
            h('span', { className: 'row v-row-badges' },
              !busyRow && manualTag,
              waived && visPill('无需上传'),
              draft && h('span', { className: 'v-flag orange' }, '草稿'),
              shot && h('span', { className: 'v-flag ' + (shot === 'pending_confirmation' ? 'orange' : 'muted') },
                shot === 'pending_confirmation' ? '待核图' : '识图中'),
              statusPill))));
    }

    // 实时 6 维可编辑客户画像（对接 Batch 2 GET/POST /sales/m-api/customers/:id/portrait，空缺项可一键让 AI 军师帮问）
    function CrmPortraitGrid({ id, editable, onSaved, onAskGap = null }) {
      const [portrait, setPortrait] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [editingKey, setEditingKey] = useState('');
      const [draftVal, setDraftVal] = useState('');
      const [saving, setSaving] = useState(false);
      const [notice, setNotice] = useState(null);
      const scope = useRef(null);
      const path = '/customers/' + encodeURIComponent(id) + '/portrait';

      async function load(signal = scope.current?.signal) {
        setLoading(true);
        setError('');
        try {
          const data = await v2Request(path, { signal });
          if (!signal?.aborted) setPortrait(data);
        } catch (failure) {
          if (!signal?.aborted) setError(failure.message || '读取 6 维画像失败');
        } finally {
          if (!signal?.aborted) setLoading(false);
        }
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        setEditingKey(''); setNotice(null);
        void load(controller.signal);
        return () => controller.abort();
      }, [id]);

      async function mutate(changes, msg) {
        if (!portrait?.version || saving) return;
        setSaving(true);
        setNotice(null);
        try {
          const updated = await v2Request(path, { method: 'POST', json: { version: portrait.version, changes }, signal: scope.current?.signal });
          if (scope.current?.signal.aborted) return;
          setPortrait(updated);
          setEditingKey('');
          setNotice({ text: msg });
          onSaved?.(updated);
        } catch (failure) {
          if (scope.current?.signal.aborted) return;
          if (failure.status === 409) {
            await load();
            setNotice({ error: true, text: '画像刚被更新，已自动刷新，请核对后再保存。' });
          } else {
            setNotice({ error: true, text: failure.message || '画像保存失败' });
          }
        } finally {
          if (!scope.current?.signal.aborted) setSaving(false);
        }
      }

      if (loading && !portrait) return caption('正在读取 6 维客户画像…', { role: 'status' });
      if (error && !portrait) return h('div', { className: 'sales-actions' }, caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }), quietButton('重试', { onClick: () => void load() }));
      const fields = portrait?.fields || {};
      const filledCount = portraitFieldOrder.filter(([k]) => Boolean(fields[k]?.value)).length;
      return h('div', { className: 'sales-portrait-wrap' },
        h('div', { className: 'sales-portrait-summary-bar' },
          h('div', { className: 'sales-toolbar' },
            h('strong', { style: { fontSize: '12.5px', color: 'var(--heading)' } }, '6 维客户画像'),
            h('span', { className: 'sales-pill', 'data-tone': filledCount >= 4 ? 'green' : 'blue' }, 'AI 已提取 ' + filledCount + '/6')),
          portrait?.summary && h('p', { className: 'sales-portrait-summary-text' }, portrait.summary)),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        h('div', { className: 'sales-portrait-grid', 'aria-label': '6 维客户画像' },
          ...portraitFieldOrder.map(([key, fallbackLabel]) => {
            const f = fields[key] || {};
            const isEditing = editingKey === key;
            const cands = Array.isArray(f.candidates) ? f.candidates.filter(c => c?.value && c.value !== f.value) : [];
            return h('div', { key, className: 'sales-portrait-card' + (f.value ? '' : ' is-empty-card') },
              h('div', { className: 'sales-portrait-head' },
                h('span', { className: 'sales-portrait-label' }, f.label || fallbackLabel,
                  f.category && h('span', { className: 'sales-pill', 'data-tone': 'blue' }, f.category),
                  f.value && (f.manual
                    ? h('span', { className: 'sales-pill' }, '手动')
                    : h('span', { className: 'sales-pill', 'data-tone': 'blue' }, 'AI'))),
                editable && !isEditing && h('div', { className: 'sales-actions', style: { gap: '4px' } },
                  !f.value && onAskGap && h('button', {
                    type: 'button', className: 'sales-gap-ask-btn', title: '让 AI 军师给出自然了解该维度的提问话术', disabled: saving,
                    onClick: () => onAskGap(f.label || fallbackLabel),
                  }, glyph('sparkle', 11), '帮问'),
                  f.manual && h('button', {
                    type: 'button', className: 'sales-quiet', title: '恢复为 AI 自动提取值', disabled: saving,
                    onClick: () => void mutate({ [key]: { restore: true } }, '已恢复为 AI 自动提取'),
                  }, glyph('undo', 12)),
                  h('button', {
                    type: 'button', className: 'sales-quiet', title: '点击修改', disabled: saving,
                    onClick: () => { setEditingKey(key); setDraftVal(f.value || ''); setNotice(null); },
                  }, glyph('edit', 12), '改'))),
              isEditing
                ? h('form', {
                  className: 'sales-quick-note-row',
                  onSubmit: event => {
                    event.preventDefault();
                    const cleaned = draftVal.trim();
                    if (!cleaned) {
                      setNotice({ error: true, text: '内容不能为空；如需还原为 AI 提取请点左侧恢复按钮。' });
                      return;
                    }
                    void mutate({ [key]: { value: cleaned } }, '画像已保存');
                  },
                },
                h('input', {
                  type: 'text', value: draftVal, maxLength: 60, autoFocus: true, disabled: saving,
                  placeholder: '输入 1–60 字内容',
                  onChange: event => setDraftVal(event.target.value),
                }),
                button(saving ? '存' : '保存', { type: 'submit', className: 'sales-button sales-primary', style: { height: '30px', padding: '0 10px' }, disabled: saving }),
                quietButton('取消', { disabled: saving, onClick: () => { setEditingKey(''); setNotice(null); } }))
                : h('div', { className: 'sales-portrait-val' + (f.value ? '' : ' is-empty') }, f.value || '待沟通明确（AI 自动提取）'),
              f.quote && h('div', { className: 'sales-portrait-quote' }, '“' + f.quote + '”' + (f.at ? ' · ' + crmStamp(f.at) : '')),
              cands.length > 0 && editable && h('div', { className: 'sales-portrait-cand' },
                h('span', null, 'AI 新发现：' + cands[0].value),
                h('button', {
                  type: 'button', className: 'sales-quiet', disabled: saving,
                  onClick: () => void mutate({ [key]: { value: cands[0].value } }, '已采纳 AI 新发现'),
                }, '采纳')));
          })));
    }

    // 客户四组事实画像灰度拉取：404 静默回退旧 6 维画像，5xx/网络错误不回退并给重试，切客中止防串写。
    function useCustomerFactsProfile(id, revision = 0) {
      const [state, setState] = useState({ id: '', mode: 'loading', profile: null, error: null });
      const scopeRef = useRef(null);
      const ticketRef = useRef(0);

      async function reload(explicitSignal) {
        if (!id) return;
        const ticket = ++ticketRef.current;
        let controller = null;
        let signal = explicitSignal;
        if (!signal) {
          scopeRef.current?.abort();
          controller = new AbortController();
          scopeRef.current = controller;
          signal = controller.signal;
        }
        setState(cur => (cur.id === id && cur.mode === 'facts') ? cur : { id, mode: 'loading', profile: null, error: null });
        const result = await loadCustomerProfileWithFallback({ id, request: v2Request, signal, loadLegacyPortrait: false });
        if (signal?.aborted || ticket !== ticketRef.current || result.mode === 'aborted') return;
        if (result.mode === 'facts') {
          setState({ id, mode: 'facts', profile: result.profile, error: null });
        } else if (result.mode === 'legacy') {
          setState({ id, mode: 'legacy', profile: null, error: null });
        } else {
          setState({ id, mode: 'error', profile: null, error: result.error });
        }
      }

      useEffect(() => {
        const controller = new AbortController();
        scopeRef.current = controller;
        void reload(controller.signal);
        return () => {
          ticketRef.current += 1;
          controller.abort();
        };
      }, [id, revision]);

      const setProfile = next => {
        if (!next || (next.id && String(next.id) !== String(id))) return;
        setState({ id, mode: 'facts', profile: next, error: null });
      };

      const current = state.id === id ? state : { id, mode: 'loading', profile: null, error: null };
      return { ...current, refresh: () => void reload(), setProfile };
    }

    // 画像的修改、还原与待核处理：档案页四组画像和军师页画像栏共用，提交、冲突、重试口径一致。
    function useCustomerFactsActions({ id, profile, readOnly, allowPortraitEdit, onRefresh, onProfileUpdated, onSaved, onPortraitSaved, onReviewSettled }) {
      const [saving, setSaving] = useState(false);
      const [notice, setNotice] = useState(null);
      const scopeRef = useRef(null);
      const trackerRef = useRef(null);
      if (!trackerRef.current) trackerRef.current = createProfileReviewTracker();

      useEffect(() => {
        const controller = new AbortController();
        scopeRef.current = controller;
        trackerRef.current?.reset();
        setSaving(false);
        setNotice(null);
        return () => {
          controller.abort();
          trackerRef.current?.reset();
        };
      }, [id]);

      async function mutatePortraitField(portraitKey, changes, msg) {
        if (!profile?.version || saving || !allowPortraitEdit || !portraitKey) return;
        const signal = scopeRef.current?.signal;
        setSaving(true);
        setNotice(null);
        try {
          await v2Request('/customers/' + encodeURIComponent(id) + '/portrait', {
            method: 'POST',
            json: { version: profile.version, changes: { [portraitKey]: changes } },
            signal,
          });
          if (signal?.aborted) return;
          onPortraitSaved?.();
          setNotice({ text: msg });
          onRefresh?.();
          onSaved?.();
        } catch (failure) {
          if (signal?.aborted) return;
          if (failure?.status === 409) {
            onRefresh?.();
            setNotice({ error: true, text: '画像刚被更新，已自动刷新，请核对后再保存。' });
          } else {
            setNotice({ error: true, text: failure?.message || '画像保存失败' });
          }
        } finally {
          if (!signal?.aborted) setSaving(false);
        }
      }

      async function reviewCandidate(item, decision) {
        if (!profile?.version || !item?.id || saving || readOnly) return;
        const signal = scopeRef.current?.signal;
        const version = profile.version;
        const requestId = trackerRef.current.requestIdFor(version, item.id, decision);
        setSaving(true);
        setNotice(null);
        try {
          const updated = await v2Request('/customers/' + encodeURIComponent(id) + '/profile/review', {
            method: 'POST',
            json: { version, id: item.id, decision, requestId, ...(decision==='correct' && {value:item.correction}) },
            signal,
          });
          if (signal?.aborted) return;
          if (updated?.id && String(updated.id) !== String(id)) return;
          trackerRef.current.complete(version, item.id, decision);
          onReviewSettled?.();
          setNotice({ text: decision==='correct' ? '画像已修正' : decision === 'accept' ? '已确认该条事实' : '已标记为不对' });
          onProfileUpdated?.(updated);
          onSaved?.();
        } catch (failure) {
          if (signal?.aborted) return;
          if (failure?.status === 409) {
            trackerRef.current.complete(version, item.id, decision);
            onReviewSettled?.();
            onRefresh?.();
            setNotice({ error: true, text: '画像刚有变化，已刷新，请重新核对。' });
          } else if (failure?.status === 403 || failure?.code === 'READ_ONLY') {
            trackerRef.current.reset();
            onReviewSettled?.();
            onRefresh?.();
            setNotice({ error: true, text: failure?.message || '当前为只读模式，无法操作。' });
          } else if (profileIsRetryableError(failure)) {
            setNotice({
              error: true,
              text: (failure?.message || '网络异常，提交未确认') + '，可重试。',
              retry: () => void reviewCandidate(item, decision),
            });
          } else {
            trackerRef.current.complete(version, item.id, decision);
            setNotice({ error: true, text: failure?.message || '操作失败，请稍后重试。' });
          }
        } finally {
          if (!signal?.aborted) setSaving(false);
        }
      }

      return { saving, notice, setNotice, mutatePortraitField, reviewCandidate };
    }

    // 四组客户事实画像（PC 端）：他是谁 / 他要什么 / 卡在哪 / 怎么跟
    function ProfileOriginal({ profile, item, label='看原文', quote=false }) {
      const [open,setOpen]=useState(false);
      const [offset,setOffset]=useState(0);
      const [data,setData]=useState(null);
      const key=profileSourcePath(profile,item,offset);
      useEffect(()=>{
        if (!open) return;
        const controller=new AbortController();
        const options={signal:controller.signal};
        const request=profile.version ? v2Request(key,options) :
          v2Request('/customers/'+encodeURIComponent(profile.id)+'/profile',options)
            .then(current=>v2Request(profileSourcePath(current,item,offset),options));
        request.then(value=>{
          if (!profile.version && !offset && !value.rows?.some(row=>row.hit && row.text.includes(item.text))) throw Error('原话已更新');
          if (!controller.signal.aborted) setData({key,...value});
        }).catch(()=>{ if (!controller.signal.aborted) setData({key,error:true}); });
        return ()=>controller.abort();
      },[key,open]);
      const page=data?.key===key?data:null;
      const audio=page?.audio;
      return h(Fragment,null,
        h('button',{type:'button',className:quote?'cx-rail-quote':'sales-button quiet txt','aria-expanded':open,
          onClick:()=>{ setOpen(!open); setOffset(0); setData(null); }},open?'收起原文':label),
        open && h('div',{className:'sales-facts-ev-quote',style:{width:'100%',flexBasis:'100%',whiteSpace:'pre-wrap',overflowWrap:'anywhere'}},
          !page?'正在读取原文…':page.error?'原文已变更或不可见，请刷新后重试。':h(Fragment,null,
            page.before && quietButton('前五句',{onClick:()=>setOffset(offset-5)}),
            ...page.rows.map((line,index)=>h(line.hit?'mark':'div',{key:index,style:{display:'block',margin:'4px 0'}},line.speaker+' · '+line.text)),
            page.after && quietButton('后五句',{onClick:()=>setOffset(offset+5)}),
            audio && h('audio',{controls:true,preload:'none',style:{width:'100%'},'aria-label':'播放对应录音',
              src:pcRecordingUrl(profile.id,audio.id)+'#t='+audio.start+(audio.end>audio.start?','+audio.end:'')}))));
    }

    function FactCorrection({item,busy,review}) {
      if (!profileCanCorrect(item)) return null;
      const apply=value=>review({...item,correction:value},'correct');
      return h(Fragment,null,
        item.options && h('span',null,item.question,...item.options.map(value=>quietButton(value,{key:value,disabled:busy,onClick:()=>apply(value)}))),
        quietButton('修正',{disabled:busy,onClick:async()=>{
          const value=await pagePrompt('修正这条画像，清空可删除',item.value,{allowEmpty:true,maxLength:240,okLabel:'保存'});
          if (value!==null) apply(value.trim());
        }}));
    }

    function CrmFactsProfile({ id, profileState, detail = null, editable = false, canEditPortrait = false, compactMissing = false, onRefresh, onProfileUpdated, onSaved, onAskGap = null, onLocateEvidence = null }) {
      const [editing, setEditing] = useState(null);
      const [draftVal, setDraftVal] = useState('');
      const [expandedFields, setExpandedFields] = useState(() => ({}));
      const [expandedChanges, setExpandedChanges] = useState(false);
      const [expandedMissing, setExpandedMissing] = useState(false);
      const [inspecting, setInspecting] = useState(null);

      useEffect(() => {
        setEditing(null);
        setDraftVal('');
        setExpandedFields({});
        setExpandedChanges(false);
        setExpandedMissing(false);
        setInspecting(null);
      }, [id]);

      const profile = profileState?.profile || null;
      const readOnly = profileIsReadOnly({ detail, profile, canEdit: editable });
      const allowPortraitEdit = !readOnly && canEditPortrait && profileCanEditPortrait({ detail, profile, canEdit: editable });
      const { saving, notice, setNotice, mutatePortraitField, reviewCandidate } = useCustomerFactsActions({
        id, profile, readOnly, allowPortraitEdit, onRefresh, onProfileUpdated, onSaved,
        onPortraitSaved: () => { setEditing(null); setDraftVal(''); },
        onReviewSettled: () => setInspecting(null),
      });

      if (profileState?.mode === 'loading') return caption('正在读取客户画像…', { role: 'status' });
      if (profileState?.mode === 'error') {
        return h('div', { className: 'sales-facts-wrap', 'aria-label': '客户画像加载失败' },
          h('div', { className: 'sales-actions' },
            caption(profileState.error?.message || '客户画像加载失败，请重试。', { role: 'alert', className: 'sales-feedback', 'data-error': true }),
            quietButton('重试', { onClick: () => onRefresh?.() })));
      }
      if (!profile?.groups) return null;

      const prog = profileProgressSummary(profile.progress);
      const changes = profileChangeList(profile.changes, profile.groups);
      const partition = profilePartitionGroups(profile.groups);
      const shownChanges = expandedChanges ? changes : changes.slice(0, 3);

      const renderEditForm = (fieldKey, portraitKey, label) => h('form', {
        className: 'sales-quick-note-row',
        onSubmit: event => {
          event.preventDefault();
          const cleaned = draftVal.trim();
          if (!cleaned) {
            setNotice({ error: true, text: '内容不能为空；如需还原为 AI 提取请点还原按钮。' });
            return;
          }
          void mutatePortraitField(portraitKey, { value: cleaned }, label + '已保存');
        },
      },
      h('input', {
        type: 'text', value: draftVal, maxLength: 60, autoFocus: true, disabled: saving,
        placeholder: '输入 1–60 字内容',
        'aria-label': '编辑' + label,
        onChange: event => setDraftVal(event.target.value),
      }),
      button(saving ? '存' : '保存', { type: 'submit', className: 'sales-button sales-primary', style: { height: '30px', padding: '0 10px' }, disabled: saving }),
      quietButton('取消', { disabled: saving, onClick: () => { setEditing(null); setNotice(null); } }));

      return h('div', { className: compactMissing ? 'sales-facts-wrap v-facts-flat' : 'sales-facts-wrap', 'aria-label': '客户画像' },
        !compactMissing && h('div', { className: 'sales-facts-head' },
          h('strong', { style: { fontSize: '13px', color: 'var(--heading)' } }, '客户画像'),
          h('div', { className: 'sales-facts-progress' },
            prog.organizeText && h('span', { className: 'sales-pill', 'data-tone': prog.complete ? 'green' : 'blue' }, prog.organizeText),
            prog.failedText && h('span', { className: 'sales-pill', 'data-tone': 'red' }, prog.failedText),
            prog.reviewText && h('span', { className: 'sales-pill', 'data-tone': 'orange' }, prog.reviewText))),

        compactMissing && (prog.organizeText || prog.failedText || prog.reviewText) && h('div', { className: 'v-facts-meta' },
          prog.organizeText && h('span', { className: 'v-facts-meta-tag', 'data-tone': prog.complete ? 'green' : 'blue' }, prog.organizeText),
          prog.failedText && h('span', { className: 'v-facts-meta-tag', 'data-tone': 'red' }, prog.failedText),
          prog.reviewText && h('span', { className: 'v-facts-meta-tag', 'data-tone': 'orange' }, prog.reviewText)),

        notice && h('div', { className: 'sales-actions', style: { flexWrap: 'wrap' } },
          caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
          notice.retry && quietButton('重试', { disabled: saving, onClick: notice.retry })),

        changes.length > 0 && h('div', { className: 'sales-facts-changes' },
          h('div', { className: 'sales-facts-changes-head' },
            h('strong', { style: { fontSize: '12px' } }, '这次变了什么'),
            changes.length > 3 && quietButton(expandedChanges ? '收起' : '展开全部 ' + changes.length + ' 条', {
              'aria-expanded': expandedChanges,
              onClick: () => setExpandedChanges(cur => !cur),
            })),
          h('ul', { className: 'sales-facts-changes-list' },
            ...shownChanges.map(item => h('li', { key: item.key },
              h('span', { className: 'sales-pill', 'data-tone': item.kind === '失效' ? 'red' : item.kind === '改口' ? 'orange' : 'green' }, item.kind),
              h('span', null, item.text))))),

        partition.groups.length > 0 && h('div', { className: 'sales-facts-groups' },
          ...partition.groups.map(group => h('section', { key: group.key, className: 'sales-facts-group', 'data-group': group.key },
            h('h3', { className: 'sales-facts-group-title' }, group.title),
            h('div', { className: 'sales-facts-fields' },
              ...group.fields.map(fv => {
                const isEditing = editing?.key === fv.key;
                const isExpanded = Boolean(expandedFields[fv.key]);
                const shown = profileVisibleCount(fv.entries);
                const visibleEntries = isExpanded ? fv.entries : fv.entries.slice(0, shown);
                const hiddenPending = fv.entries.slice(shown).filter(item => item.kind === 'candidate').length;
                return h('div', { key: fv.key, className: 'sales-facts-field', 'data-field': fv.key },
                  h('div', { className: 'sales-facts-field-head' },
                    h('span', { className: 'sales-facts-field-label' }, fv.label),
                    !fv.restricted && allowPortraitEdit && fv.portraitKey && !isEditing && h('div', { className: 'sales-actions', style: { gap: '4px' } },
                      fv.field.manual && quietButton('还原', {
                        disabled: saving,
                        title: '恢复为 AI 自动提取值',
                        onClick: () => void mutatePortraitField(fv.portraitKey, { restore: true }, fv.label + '已恢复为 AI 自动提取'),
                      }),
                      quietButton('改', {
                        disabled: saving,
                        'aria-label': '编辑' + fv.label,
                        onClick: () => { setEditing({ key: fv.key, portraitKey: fv.portraitKey, label: fv.label }); setDraftVal(fv.field.value || ''); setNotice(null); },
                      }))),
                  fv.restricted
                    ? h('p', { className: 'sales-facts-restricted' }, '仅负责人和老板可见')
                    : isEditing
                      ? renderEditForm(fv.key, fv.portraitKey, fv.label)
                      : compactMissing
                        ? h('div', { className: 'v-fact-entries' },
                          ...visibleEntries.map(entry => h('div', { key: entry.id, className: 'v-fact-line', 'data-kind': entry.kind },
                            h('div', { className: 'v-fact-main' },
                              entry.kind === 'candidate' && h('span', { className: 'v-fact-dot orange', title: entry.badge }),
                              entry.kind === 'withdrawn' && h('span', { className: 'v-fact-dot red', title: entry.badge }),
                              h('span', { className: 'v-fact-val' }, entry.value || '—'),
                              entry.mentions > 1 && h('small', { className: 'v-fact-count' }, '×' + entry.mentions)),
                            h('div', { className: 'v-fact-links' },
                              entry.item?.evidenceId && h(ProfileOriginal, { profile, item: entry.item }),
                              entry.item && !entry.item.evidenceId && quietButton('依据', {
                                'aria-label': '查看' + fv.label + '依据',
                                onClick: () => setInspecting({ fieldView: fv, focusEntry: entry }),
                              }),
                              !readOnly && entry.kind === 'candidate' && !entry.item?.tentative && entry.item?.id && h(Fragment, null,
                                quietButton('确认', { disabled: saving, onClick: () => void reviewCandidate(entry.item, 'accept') }),
                                quietButton('不对', { disabled: saving, onClick: () => void reviewCandidate(entry.item, 'reject') }))))),
                          fv.entries.length > shown && quietButton(
                            isExpanded ? '收起' : '展开其余 ' + (fv.entries.length - shown) + ' 条',
                            { 'aria-expanded': isExpanded, onClick: () => setExpandedFields(cur => ({ ...cur, [fv.key]: !cur[fv.key] })) }))
                      : h('div', { className: 'sales-facts-entries' },
                        ...visibleEntries.map(entry => h('div', { key: entry.id, className: 'sales-facts-entry', 'data-kind': entry.kind },
                          h('div', { className: 'sales-facts-entry-top' },
                            h('span', { className: 'sales-pill', 'data-tone': entry.kind === 'candidate' ? 'orange' : entry.kind === 'manual' ? 'blue' : entry.kind === 'withdrawn' ? 'red' : 'green' }, entry.badge),
                            entry.legacy && h('span', { className: 'sales-pill' }, '旧画像'),
                            entry.item?.actor && entry.item.actor !== '客户' && h('span', { className: 'sales-pill' }, entry.item.actor),
                            entry.mentions > 1 && h('span', { className: 'sales-pill' }, '提到 ' + entry.mentions + ' 次'),
                            entry.item?.answered === true && h('span', { className: 'sales-pill', 'data-tone': 'blue' }, '已答复')),
                          h('div', { className: 'sales-facts-entry-val' }, entry.value || '—'),
                          h('div', { className: 'sales-facts-entry-ops' },
                            entry.item && quietButton('看依据', {
                              'aria-label': '查看' + fv.label + '依据',
                              onClick: () => setInspecting({ fieldView: fv, focusEntry: entry }),
                            }),
                            entry.item?.evidenceId && h(ProfileOriginal,{profile,item:entry.item}),
                            !readOnly && h(FactCorrection,{item:entry.item,busy:saving,review:reviewCandidate}),
                            !readOnly && entry.kind === 'candidate' && !entry.item?.tentative && entry.item?.id && h(Fragment, null,
                              button('确认', {
                                className: 'sales-button sales-ai-accept',
                                disabled: saving,
                                onClick: () => void reviewCandidate(entry.item, 'accept'),
                              }),
                              quietButton('不对', {
                                disabled: saving,
                                onClick: () => void reviewCandidate(entry.item, 'reject'),
                              }))))),
                        fv.entries.length > shown && quietButton(
                          isExpanded ? '收起' : '展开其余 ' + (fv.entries.length - shown) + ' 条' + (hiddenPending ? '（含 ' + hiddenPending + ' 条待核）' : ''),
                          {
                            'aria-expanded': isExpanded,
                            onClick: () => setExpandedFields(cur => ({ ...cur, [fv.key]: !cur[fv.key] })),
                          })));
              }))))),

        partition.groups.length === 0 && compactMissing && h('p', { className: 'fine', style: { margin: '4px 0 8px' } },
          '暂未提取到客户事实，上传聊天截图、录音或 MD 后将自动整理。'),

        partition.missing.length > 0 && h('div', { className: 'sales-facts-missing' },
          h('button', {
            type: 'button',
            className: compactMissing ? 'v-facts-missing-quiet' : 'sales-facts-missing-toggle',
            'aria-expanded': expandedMissing,
            onClick: () => setExpandedMissing(cur => !cur),
          }, compactMissing
            ? (expandedMissing ? '收起待了解项' : '查看待了解项 / 问军师（' + partition.missing.length + '）')
            : (profileMissingSummary(partition.missing, 4) + '（' + partition.missing.length + ' 项）')),
          expandedMissing && h('div', { className: 'sales-facts-missing-list' },
            ...partition.missing.map(item => h('div', { key: item.key, className: 'sales-facts-missing-item' },
              h('span', null, item.label),
              editing?.key === item.key && item.portraitKey
                ? renderEditForm(item.key, item.portraitKey, item.label)
                : h('div', { className: 'sales-actions', style: { gap: '6px' } },
                  allowPortraitEdit && item.portraitKey && quietButton('填写', {
                    disabled: saving,
                    onClick: () => { setEditing({ key: item.key, portraitKey: item.portraitKey, label: item.label }); setDraftVal(''); setNotice(null); },
                  }),
                  !readOnly && onAskGap && h('button', {
                    type: 'button', className: 'sales-gap-ask-btn', disabled: saving,
                    onClick: () => onAskGap(item.label),
                  }, glyph('sparkle', 11), '问军师')))))),

        inspecting && h(Modal, { title: inspecting.fieldView.label + ' · 依据', onClose: () => setInspecting(null) },
          h('div', { className: 'line' },
            h('h2', null, inspecting.fieldView.label + ' · 依据'),
            h(CloseButton, { onClose: () => setInspecting(null) })),
          h('div', { className: 'v-pop sales-facts-ev-list' },
            ...(inspecting.focusEntry
              ? [inspecting.focusEntry, ...inspecting.fieldView.entries.filter(e => e !== inspecting.focusEntry)]
              : inspecting.fieldView.entries
            ).map(entry => {
              const item = entry.item;
              return h('article', { key: entry.id, className: 'sales-facts-ev-card' },
                h('div', { className: 'sales-facts-entry-top' },
                  h('strong', null, entry.value || '—'),
                  h('span', { className: 'sales-pill', 'data-tone': entry.kind === 'candidate' ? 'orange' : entry.kind === 'manual' ? 'blue' : 'green' }, entry.badge),
                  entry.legacy && h('span', { className: 'sales-pill' }, '旧画像')),
                item?.excerpt && h('blockquote', { className: 'sales-facts-ev-quote' }, '“' + item.excerpt + '”'),
                item && h('div', { className: 'sales-facts-ev-meta' }, [
                  item.actor && '说话人：' + item.actor,
                  item.at && '时间：' + crmStamp(item.at),
                  item.origin && '来源：' + profileOriginLabel(item.origin),
                ].filter(Boolean).join(' · ')),
                item?.questionText && h('div', { className: 'sales-facts-ev-meta' }, '对应提问：' + item.questionText),
                item?.answerQuote && h('div', { className: 'sales-facts-ev-meta' }, '已答复：' + item.answerQuote),
                h('div', { className: 'sales-actions', style: { gap: '6px' } },
                  item?.evidenceId && h(ProfileOriginal,{profile,item}),
                  !readOnly && entry.kind === 'candidate' && item?.id && h(Fragment, null,
                    button('确认', { className: 'sales-button sales-ai-accept', disabled: saving, onClick: () => void reviewCandidate(item, 'accept') }),
                    quietButton('不对', { disabled: saving, onClick: () => void reviewCandidate(item, 'reject') }))));
            }))));
    }

    const dispositionReasons = {
      wrong_contact: '加错好友', non_buyer: '非购买目的',
      duplicate_intake: '重复或错误进线', no_need_now: '暂无需求',
    };

    function CustomerDisposition({ detail, onSaved, onRefresh, onRevoked, onWarning }) {
      const card = detail.customer;
      const { id, disposition, dispositionVersion: expectedVersion } = card;
      const marked = disposition?.status === 'waived';
      const closed = ['won', 'lost'].includes(card.stage) || ['won', 'lost'].includes(card.terminalType);
      const restricted = card.contactRestricted || card.planBucket === 'stop';
      // 未迁移客户的 CRM 只读。处置版本只由服务端对具备独立写权的本人下发。
      const owner = detail.access?.relation === 'owner';
      const writable = owner && !closed && !restricted && Number.isSafeInteger(expectedVersion) && expectedVersion >= 0;
      const [open, setOpen] = useState(false);
      const [reason, setReason] = useState('');
      const [note, setNote] = useState('');
      const [saving, setSaving] = useState(false);
      const [error, setError] = useState('');
      const pending = useRef(null);
      const receipt = useRef(null);
      const active = useRef(false);
      const generation = v2SessionGeneration;
      function clear() {
        pending.current?.abort();
        pending.current = receipt.current = null;
        setOpen(false);
        setReason('');
        setNote('');
        setError('');
        setSaving(false);
      }
      useEffect(() => {
        active.current = true;
        const check = () => {
          if (generation !== v2SessionGeneration || v2Token?.disposition !== true) clear();
        };
        v2SessionListeners.add(check);
        window.addEventListener('pagehide', clear);
        return () => {
          active.current = false;
          pending.current?.abort();
          v2SessionListeners.delete(check);
          window.removeEventListener('pagehide', clear);
        };
      }, [id, generation]);
      if (v2Token?.disposition !== true || (!writable && !marked)) return null;

      async function submit(event) {
        event.preventDefault();
        if (!active.current || !writable || pending.current || generation !== v2SessionGeneration || v2Token?.disposition !== true ||
            (!marked && (!open || !Object.hasOwn(dispositionReasons, reason)))) return;
        const controller = new AbortController();
        pending.current = controller;
        setSaving(true);
        setError('');
        try {
          const body = marked ? { action:'resume', expectedVersion }
            : { action:'waive', reasonCode:reason, note:note.trim(), expectedVersion };
          const key = JSON.stringify(body);
          if (receipt.current?.key !== key) receipt.current = { key, value:crypto.randomUUID() };
          const result = await v2Request('/customers/' + encodeURIComponent(id) + '/disposition', {
            method:'POST', json:{ ...body, idempotencyKey:receipt.current.value }, signal:controller.signal,
          });
          if (controller.signal.aborted || generation !== v2SessionGeneration) return;
          clear();
          onSaved(result);
        } catch (failure) {
          if (controller.signal.aborted || generation !== v2SessionGeneration) return;
          if (failure.status === 404 || failure.code === 'MOBILE_SCOPE_FORBIDDEN') {
            invalidateDispositionHint();
            onWarning('处置功能或客户权限已变化，请核对刷新后的资料。');
            void onRefresh();
          } else if (onRevoked(failure)) {
            clear();
            onWarning('客户权限已变化，无法保存处置。');
          } else if (failure.status === 409) {
            onWarning(failure.code === 'VERSION_CONFLICT' ? '处置已更新，请核对最新状态。' : failure.message);
            void onRefresh();
          } else setError(failure.message || '保存失败，请稍后重试。');
        } finally {
          if (pending.current === controller) {
            pending.current = null;
            setSaving(false);
          }
        }
      }

      const message = error && h('span', { role:'alert' }, error);
      if (marked) return h('div', { className:'v-disposition row' },
        h('strong', null, '本次无需上传 · ' + (dispositionReasons[disposition.reasonCode] || '已标记')),
        owner && disposition.note && h('span', { className:'v-disposition-note' }, disposition.note),
        writable && visButton(saving ? '撤销中…' : '撤销无需上传', submit, 'plain', null, { disabled:saving }), message);
      if (!open) return visButton('本次无需上传', () => setOpen(true), 'plain v-disposition-open');
      return h('form', { className:'v-disposition', onSubmit:submit, 'aria-label':'本次无需上传' },
        h('fieldset', { disabled:saving },
          h('legend', null, '本次无需上传的原因'),
          ...Object.entries(dispositionReasons).map(([code, label]) =>
            h('label', { key:code }, h('input', { type:'radio', name:'dispositionReason', value:code,
              checked:reason === code, onChange:() => setReason(code), required:true }), label))),
        h('textarea', { value:note, rows:2, maxLength:500, disabled:saving, 'aria-label':'处置备注',
          placeholder:'备注（选填，最多 500 字）', onChange:e => setNote(e.target.value) }),
        h('div', { className:'row' },
          h('button', { type:'submit', disabled:saving || !reason }, saving ? '保存中…' : '确认无需上传'),
          visButton('取消', clear, 'plain', null, { disabled:saving }), message));
    }

    function notifyCustomerUpdated(id) {
      if (typeof window !== 'undefined' && typeof CustomEvent === 'function' && typeof window.dispatchEvent === 'function')
        window.dispatchEvent(new CustomEvent('sales-customer-updated', { detail: { id } }));
    }

    function reviewDraftCopyable(draft) {
      return draft.copyAllowed === true && !draft.priceUnverified && !draft.priceVerification?.priceUnverified &&
        typeof draft.text === 'string' && !draft.text.includes('［待核价］');
    }

    function PrivateReviewCard({ id, liveEditable, gone, card, revision }) {
      const enabled = useV2UiFlag('privateReview') === true && liveEditable === true && !gone &&
        card?.id === id && !card.readOnly && !card.contactRestricted && card.planBucket !== 'stop' &&
        !card.terminalType && !['won', 'lost', '已结束'].includes(card.stage) && !card.removed;
      const current = useRef(null);
      const root = useRef(null);
      const [, refresh] = useState(0);
      const redraw = () => refresh(n => n + 1);
      useEffect(() => {
        if (!enabled) return;
        let timer, controller, hidden = false, polls = 0;
        function clear() {
          clearTimeout(timer);
          controller?.abort();
          current.current = null;
          if (root.current) root.current.hidden = true;
          redraw();
        }
        function leave() { hidden = true; clear(); }
        async function read() {
          const ticket = v2Token;
          if (hidden || ticket?.privateReview !== true || ticket.reviewDenied?.has(id) ||
              (ticket.reviewEmpty?.has(id) && ticket.reviewEmpty.get(id) === revision)) return;
          controller?.abort();
          controller = new AbortController();
          const { signal } = controller;
          try {
            const data = await v2Request('/customers/' + encodeURIComponent(id) + '/private-review', { signal });
            if (signal.aborted || ticket !== v2Token) return;
            if (data?.schemaVersion !== 1 || !['queued','running','ready','insufficient'].includes(data.status)) {
              (ticket.reviewEmpty ??= new Map()).set(id, revision);
              return clear();
            }
            if (['queued','running'].includes(data.status)) {
              if (polls >= 12) return clear();
              polls++;
              timer = setTimeout(read, 8000);
            }
            current.current = { id, ticket, revision, data };
            if (root.current) root.current.hidden = false;
            redraw();
          } catch (error) {
            if (signal.aborted || ticket !== v2Token) return;
            if ([403,404,409].includes(error.status)) (ticket.reviewDenied ??= new Set()).add(id);
            clear();
          }
        }
        function reload() { polls = 0; clear(); void read(); }
        function updated(event) {
          if (event.detail?.id !== id) return;
          v2Token?.reviewEmpty?.delete(id);
          reload();
        }
        const events = { 'sales-account-changed':leave, pagehide:leave, 'sales-customer-updated':updated };
        for (const [name, fn] of Object.entries(events)) window.addEventListener(name, fn);
        v2SessionListeners.add(reload);
        privateReviewClears.add(clear);
        void read();
        return () => {
          for (const [name, fn] of Object.entries(events)) window.removeEventListener(name, fn);
          v2SessionListeners.delete(reload);
          privateReviewClears.delete(clear);
          leave();
        };
      }, [enabled, id, revision]);
      const shown = current.current;
      if (!enabled || !shown || shown.ticket !== v2Token || shown.id !== id || shown.revision !== revision) return null;
      const { status, payload } = shown.data;
      if (status === 'queued' || status === 'running')
        return h('div', { ref:root, className:'fine', role:'status' }, '正在整理私人复盘…');
      if (!payload) return null;
      async function copy(draft) {
        if (current.current !== shown || shown.ticket !== v2Token) return;
        let message;
        try { await navigator.clipboard.writeText(draft.text); message = '已复制'; }
        catch { message = '请手动复制'; }
        if (current.current === shown) { shown.feedback = { id:draft.id, message }; redraw(); }
      }
      const observations = Array.isArray(payload.observations) ? payload.observations : [];
      const drafts = (status === 'ready' && payload.draftsEnabled ? payload.drafts || [] : []).slice(0, 2);
      return h('details', { ref: root, className: 'private-review', open: true },
        h('summary', null,
          h('span', { className: 'pr-title' }, visIcon('sparkles', 14), '私人复盘'),
          h('span', { className: 'pr-lock' }, '仅本人')),
        h('div', { className: 'pr-body' },
          payload.summary && h('p', { className: 'pr-summary' }, payload.summary),
          payload.nextFocus && h('div', { className: 'pr-focus' },
            h('span', { className: 'pr-focus-k' }, '下一步推进'),
            h('p', { className: 'pr-focus-v' }, payload.nextFocus)),
          drafts.length > 0 && h('div', { className: 'pr-drafts' },
            h('div', { className: 'pr-section-k' }, '针对性跟进话术'),
            ...drafts.map((draft, idx) => {
              const copyable = reviewDraftCopyable(draft);
              return h('div', { key: draft.id || idx, className: 'private-review-draft' + (copyable ? '' : ' is-guarded') },
                h('p', null, draft.text),
                h('div', { className: 'pr-draft-foot' },
                  copyable
                    ? h('button', { type: 'button', className: 'pr-copy-btn', onClick: () => copy(draft) },
                      shown.feedback?.id === draft.id ? shown.feedback.message : '复制话术')
                    : h('small', { className: 'pr-guard-tip' }, '含［待核价］，请先核对官方报价，不可一键复制')));
            })),
          observations.length > 0 && h('details', { className: 'pr-caveats' },
            h('summary', null, '注意事项与核对要点（' + observations.length + '）'),
            h('ul', { className: 'pr-caveat-list' },
              ...observations.map((o, i) => h('li', { key: i }, o.backgroundOnly ? '背景待核 · ' : '', o.text)))),
          payload.disclaimer && h('p', { className: 'fine pr-disclaimer' }, payload.disclaimer)));
    }

    // Two independent, fixed hook slots in VisualList. Neither flag grants the other read.
    function usePersonalList(owner, revision, flag, path) {
      const overnight = flag === 'overnightCard';
      const enabled = useV2UiFlag(flag) === true && Boolean(owner);
      const root = useRef(null);
      const [result, setResult] = useState(null);
      const [expanded, setExpanded] = useState(false);
      const clearEpoch = useRef(0);
      const readRef = useRef(null);
      useEffect(() => {
        if (!enabled) return;
        let controller, timer, hidden = false, denied = null, cutoffRetries = 0;
        function clear() {
          ++clearEpoch.current;
          clearTimeout(timer);
          if (root.current) root.current.hidden = true;
          controller?.abort();
          setResult(null);
          setExpanded(false);
        }
        async function read() {
          const ticket = v2Token;
          if (hidden || ticket === denied || ticket?.[flag] !== true) return;
          const started = Date.now();
          controller?.abort();
          controller = new AbortController();
          const { signal } = controller;
          try {
            const data = await v2Request(path, { signal, expectedEmployee:overnight ? owner : undefined });
            if (signal.aborted || ticket !== v2Token) return;
            if (data?.schemaVersion !== 1 || !Array.isArray(data.items) || data.counts?.total !== data.items.length)
              return clear();
            if (overnight) {
              // Server time drives the next Beijing 22:00 boundary, including empty lists.
              const cutoff = Date.parse(data.businessDate + 'T14:00:00Z') + 86400000;
              const remaining = cutoff - Date.parse(data.asOf) - (Date.now() - started);
              clearTimeout(timer);
              if (Number.isFinite(remaining) && remaining <= 86400000) {
                if (remaining <= 0) {
                  clear();
                  if (cutoffRetries < 2) {
                    cutoffRetries++;
                    timer = setTimeout(read, 500);
                  }
                  return;
                }
                cutoffRetries = 0;
                timer = setTimeout(switchAccount, remaining);
              }
              ++clearEpoch.current;
            }
            if (!data.items.length) setExpanded(false);
            if (root.current) root.current.hidden = false;
            setResult({ owner, ticket, epoch:clearEpoch.current, data });
          } catch (error) {
            if (signal.aborted || ticket !== v2Token) return;
            if ([401,403,404].includes(error.status) || v2Revocation(error.code)) denied = ticket;
            clear();
          }
        }
        function switchAccount() {
          cutoffRetries = 0;
          clear();
          void read();
        }
        const events = { 'sales-customer-updated':read, 'sales-account-changed':switchAccount,
          focus:read, online:read, pageshow:() => { hidden = false; void read(); },
          pagehide:() => { hidden = true; clear(); } };
        if (overnight) privateReviewClears.add(clear);
        for (const [name, fn] of Object.entries(events)) window.addEventListener(name, fn);
        v2SessionListeners.add(switchAccount);
        reviewInvalidations.add(read);
        readRef.current = read;
        return () => {
          readRef.current = null;
          for (const [name, fn] of Object.entries(events)) window.removeEventListener(name, fn);
          v2SessionListeners.delete(switchAccount);
          reviewInvalidations.delete(read);
          if (overnight) privateReviewClears.delete(clear);
          clear();
        };
      }, [enabled, owner]);
      // 首次读取和普通刷新共用入口。隔夜话术在新快照到达后立即作废旧回调。
      useEffect(() => { void readRef.current?.(); }, [enabled, owner, revision]);
      if (!enabled || result?.owner !== owner || result.ticket !== v2Token) return null;
      return { ...result.data, root, expanded, setExpanded, feedback:result.feedback,
        setFeedback:feedback => setResult(prev => prev?.data === result.data ? { ...prev, feedback } : prev),
        current: () => clearEpoch.current === result.epoch && result.ticket === v2Token };
    }

    function ManualCustomerModal({ target, onClose, onSaved, onRefresh, onRevoked }) {
      const deleting = Boolean(target);
      const title = deleting ? '确认删除手动客资「' + target.name + '」？' : '手动添加客资';
      const [form, setForm] = useState(() => deleting ? null : {
        name: '', organization: '', contact: '', sourceNote: '', idempotencyKey: crypto.randomUUID(),
      });
      // 确认针对打开时的版本。后台轮询不能替用户确认更新后的客户。
      const [version, setVersion] = useState(target?.version);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const pending = useRef(null);
      useEffect(() => () => pending.current?.abort(), []);
      const close = () => { if (!pending.current) onClose(); };
      function field(name, label, maxLength, placeholder) {
        const multiline = name === 'sourceNote';
        return h('label', null, label, h(multiline ? 'textarea' : 'input', {
          name, maxLength, placeholder, rows: multiline ? 3 : undefined, required: name === 'name',
          disabled: busy, value: form[name], onChange: event => {
            const value = event.target.value;
            const idempotencyKey = crypto.randomUUID();
            setForm(current => ({ ...current, [name]: value, idempotencyKey }));
            setError('');
          },
        }));
      }
      async function submit(event) {
        event.preventDefault();
        if (pending.current) return;
        if (!deleting && !form.name.trim()) return setError('请填写客户称呼。');
        if (deleting && !Number.isSafeInteger(version)) return;
        const controller = new AbortController();
        pending.current = controller;
        const { signal } = controller;
        setBusy(true);
        setError('');
        let result;
        try {
          if (deleting) {
            result = await v2Request('/customers/' + encodeURIComponent(target.id) + '?version=' + encodeURIComponent(version),
              { method: 'DELETE', signal });
            if (result?.deleted !== true || result.id !== target.id) throw new Error('删除结果未确认，请刷新列表核对。');
          } else {
            result = await v2Request('/customers', { method: 'POST', json: { ...form, name: form.name.trim() }, signal });
            if (!manualCustomerId(result?.customer?.id)) throw new Error('添加结果未确认，请重试。');
          }
        } catch (failure) {
          if (signal.aborted) return;
          let message = failure.message;
          if (deleting && failure.code === 'VERSION_CONFLICT') {
            const latest = await onRefresh();
            if (signal.aborted) return;
            setVersion(latest?.version);
            if (!latest) message = '客户已有更新，读取最新资料失败，请关闭后刷新重试。';
          } else if (failure.code === 'MANUAL_CUSTOMER_ONLY') {
            setVersion(null);
          } else onRevoked?.(failure);
          setError(message);
          pending.current = null;
          setBusy(false);
          return;
        }
        if (!signal.aborted) onSaved(result);
      }
      return h(Modal, { title, variant: 'manual-customer', onClose: close },
        h('form', { className: 'sales-form', onSubmit: submit, 'aria-busy': busy },
          h('div', { className: 'line' }, h('h2', null, title), h(CloseButton, { onClose: close })),
          deleting
            ? h('p', null, '删除后将移除该手动客资及本地关联跟进记录，无法恢复。如存在有效成交记录，需先撤销成交后才能删除。')
            : h(Fragment, null,
              field('name', '客户称呼（必填）', 60, '例如：林校长 / 王女士'),
              field('organization', '机构名称（选填）', 80, '例如：启航英语 3 校区'),
              field('contact', '联系方式（选填）', 80, '微信号或手机号，方便核对'),
              field('sourceNote', '来源备注（选填）', 300, '例如：春季展会现场对接、朋友转介绍等'),
              caption('保存后归属到你的「我的客户」，自动发送飞书新客播报（手动添加）并同步飞书客户总表。')),
          error && caption(error, { className: 'sales-feedback', 'data-error': true, role: 'alert' }),
          h('div', { className: 'row push' },
            quietButton('取消', { onClick: close, disabled: busy }),
            button(deleting ? (busy ? '删除中…' : '确认删除') : (busy ? '添加中…' : '确认添加'), {
              type: 'submit', className: 'sales-button ' + (deleting ? 'v-delete-customer' : 'primary'),
              disabled: busy || (deleting && !Number.isSafeInteger(version)),
            }))));
    }

    // 统一 PC 客户工作台（整合原「待办」+「全部客户池」+ 两栏客户档案）
    function CrmTodoBoard({ quickShotPicker, drafts, revision, wecomAccount = '', externalSelectedId = '', navParams = null, onSelectCustomer,
      onSyncAccounts, onArchiveSettings, tools = {} }) {
      const [filters, setFilters] = useState({
        scope: navParams?.scope || 'mine',
        planBucket: navParams?.planBucket || 'all',
        uploadState: 'all',
        sort: 'newest',
        stage: '',
        grade: '',
        q: '',
        wecomAccount,
      });
      const [search, setSearch] = useState('');
      const [page, setPage] = useState(null);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const [planRevision, setPlanRevision] = useState(0);
      const [selectedId, setSelectedId] = useState(externalSelectedId || '');
      const [taskFocus, setTaskFocus] = useState(null);
      const noteDrafts = useRef(drafts?.notes || new Map());
      const shotDrafts = useRef(drafts?.shots || new Map());
      const mediaDrafts = useRef(drafts?.media || new Map());
      const [draftIds, setDraftIds] = useState(() => new Set(drafts ?
        [...drafts.notes.keys(), ...drafts.shots.keys(), ...drafts.media.keys()] : []));
      const [scheduleData, setScheduleData] = useState(null);
      const lastSchedule = useRef('');
      const [currentLabel, setCurrentLabel] = useState(null);
      const [sopFilter, setSopFilter] = useState('');
      const [filterOpen, setFilterOpen] = useState(false);
      const [drawer, setDrawer] = useState('');
      const [queue, setQueue] = useState(null);
      const [legacy, setLegacy] = useState(false);
      const [sessionRevoked, setSessionRevoked] = useState(false);
      const [adding, setAdding] = useState(false);
      const [manualNotice, setManualNotice] = useState('');
      const salesSession = useV2UiFlag('salesSession');
      const canAddCustomer = salesSession && tools.canWriteOwn === true && !sessionRevoked && !legacy;
      useEffect(() => { if (!canAddCustomer) setAdding(false); }, [canAddCustomer]);
      useEffect(() => {
        if (!manualNotice) return;
        const timer = setTimeout(() => setManualNotice(''), 4500);
        return () => clearTimeout(timer);
      }, [manualNotice]);
      const [materialJump, setMaterialJump] = useState(null);
      useEffect(() => {
        if (!materialJump) return;
        const forget = () => setMaterialJump(null);
        if (sessionRevoked || !v2Token?.materialFocus) return forget();
        window.addEventListener('sales-account-changed', forget);
        v2SessionListeners.add(forget);
        return () => {
          window.removeEventListener('sales-account-changed', forget);
          v2SessionListeners.delete(forget);
        };
      }, [materialJump, sessionRevoked, tools.personId]);
      const cycle = useRef(null);
      const requestedFilters = useRef(filters);
      const listSeqRef = useRef(0);
      const shell = useRef(null);
      const callScope = useRef(null);
      useEffect(() => {
        const controller = new AbortController();
        callScope.current = controller;
        return () => controller.abort();
      }, []);

      useEffect(() => { if (externalSelectedId && !sessionRevoked) setSelectedId(externalSelectedId); }, [externalSelectedId, sessionRevoked]);
      function onDraftChange(id, dirty) {
        setDraftIds(prev => {
          if (dirty === prev.has(id)) return prev;
          const next = new Set(prev);
          if (dirty) next.add(id); else next.delete(id);
          return next;
        });
      }
      function open(id, task, material = null) {
        setMaterialJump(material);
        setTaskFocus(task || null);
        setSelectedId(id);
        onSelectCustomer?.(id);
        // 切客户时保留桌面端用户手动收起情报栏的偏好，仅收起窄屏抽屉遮罩
        setDrawer(cur => v10Ui && cur === 'hideR' ? 'hideR' : '');
      }
      function resetScroll() {
        const list = shell.current?.querySelector('.v-people');
        if (list) list.scrollTop = 0;
      }
      async function first(next, reset = true) {
        requestedFilters.current = next;
        cycle.current?.abort();
        const controller = new AbortController();
        cycle.current = controller;
        const seq = ++listSeqRef.current;
        setLoading(true);
        setError('');
        try {
          const result = await crmReadFirst(next, v2Request, controller.signal);
          if (controller.signal.aborted || listSeqRef.current !== seq) return;
          setSessionRevoked(false);
          setLegacy(result.legacy);
          requestedFilters.current = result.query;
          setFilters(result.query);
          setPage(result.data);
          if (reset) resetScroll();
        } catch (failure) {
          if (!controller.signal.aborted && listSeqRef.current === seq) {
            setPage(null);
            if ([401, 403].includes(failure.status) || Boolean(v2Revocation(failure.code))) {
              setSessionRevoked(true);
              setSelectedId('');
              onSelectCustomer?.('');
            }
            setError(failure.message);
          }
        } finally {
          if (!controller.signal.aborted && listSeqRef.current === seq) setLoading(false);
        }
      }
      async function more() {
        if (!page?.nextCursor || loading) return;
        const controller = cycle.current;
        setLoading(true);
        try {
          const data = await v2Request('/customers?' + crmListQuery(filters, page), { signal: controller.signal });
          if (controller.signal.aborted) return;
          if (!Array.isArray(data?.items) || (!legacy && !Number.isSafeInteger(data.planCounts?.[filters.planBucket])))
            throw new Error('客户列表分组已变化，请重新读取。');
          const cards = new Map(page.items.map(card => [card.id, card]));
          for (const card of data.items) cards.set(card.id, card);
          setPage({ ...data, items: [...cards.values()] });
        } catch (failure) {
          if (controller.signal.aborted) return;
          if (crmErrorAction(failure) === 'firstPage') return void first(filters);
          setError(failure.message);
        } finally {
          if (!controller.signal.aborted) setLoading(false);
        }
      }
      useEffect(() => {
        void first({ ...filters, wecomAccount });
        return () => cycle.current?.abort();
      }, [revision, wecomAccount]);
      const appliedNavNonce = useRef('');
      useEffect(() => {
        if (!navParams?.nonce || navParams.nonce === appliedNavNonce.current) return;
        appliedNavNonce.current = navParams.nonce;
        const next = {
          ...filters,
          wecomAccount,
          bucket: 'ALL',
          ...(navParams.planBucket && { planBucket: navParams.planBucket }),
          ...(navParams.scope && { scope: navParams.scope }),
        };
        void first(next);
      }, [navParams?.nonce]);
      useEffect(() => {
        const controller = new AbortController();
        const syncAccounts = () => v2Request('/wecom-accounts', { signal: controller.signal }).then(data => {
          if (!controller.signal.aborted && Array.isArray(data?.accounts)) onSyncAccounts?.(data.accounts);
        }).catch(() => {});
        void syncAccounts();
        const accountChanged = () => {
          invalidateDispositionHint();
          return syncAccounts();
        };
        window.addEventListener('sales-account-changed', accountChanged);
        return () => { window.removeEventListener('sales-account-changed', accountChanged); controller.abort(); };
      }, [revision]);
      useEffect(() => {
        const value = Array.from(search).slice(0, 40).join('');
        if (value === filters.q) return;
        const timer = setTimeout(() => void first({ ...filters, bucket: 'ALL',
          planBucket: legacy ? undefined : 'all', uploadState: legacy ? undefined : 'all', q: value, wecomAccount }), 280);
        return () => clearTimeout(timer);
      }, [search, filters, legacy, wecomAccount]);

      // 链接只决定打开哪位客户，列表始终沿用服务端的跨页顺序。
      const rawItems = page?.items || [];
      const items = !sopFilter ? rawItems
        : sopFilter === 'ai' ? rawItems.filter(c => c.aiPendingSuggestion || c.gradeSuggestion)
          : rawItems.filter(c => c.screenshotUpload?.suggested);
      // 默认打开的首户也要保留到用户主动换筛选，后台刷新不应卸载编辑中的详情。
      const filterKey = crmListQuery(filters).toString() + ':' + sopFilter;
      const [opened, setOpened] = useState(null);
      const pinned = opened?.filterKey === filterKey || draftIds.has(opened?.id) ? opened?.id : '';
      const activeId = sessionRevoked ? '' : selectedId || externalSelectedId || pinned || items[0]?.id || '';
      useEffect(() => {
        if (!activeId) setOpened(null);
        else setOpened({ id: activeId, filterKey });
      }, [activeId, filterKey]);
      function releaseGoneCustomer(id) {
        setOpened(current => current?.id === id ? null : current);
        setSelectedId(current => current === id ? '' : current);
        if (externalSelectedId === id) onSelectCustomer?.('');
      }
      function addedCustomer({ customer, feishuNotice }) {
        setAdding(false);
        setSearch('');
        setSopFilter('');
        const next = { scope: 'mine', planBucket: 'all', uploadState: 'all', sort: 'newest',
          stage: '', grade: '', q: '', wecomAccount: '' };
        setFilters(next);
        requestedFilters.current = next;
        open(customer.id);
        setPlanRevision(n => n + 1);
        // 清除工作号筛选时由上面的 wecomAccount effect 读第一页，避免沿用旧分组。
        if (wecomAccount && tools.onAccount) {
          cycle.current?.abort();
          invalidateDispositionHint();
          tools.onAccount('');
        } else void first(next);
        setManualNotice(feishuNotice?.queued ? '已添加客资，正在同步飞书播报与客户总表' : '已添加客资');
      }
      function deletedCustomer({ id }) {
        noteDrafts.current.delete(id);
        shotDrafts.current.delete(id);
        mediaDrafts.current.delete(id);
        onDraftChange(id, false);
        setCurrentLabel(null);
        setOpened(null);
        setPage(current => current && { ...current, items: current.items.filter(item => item.id !== id) });
        open(items.find(item => item.id !== id)?.id || '');
        setPlanRevision(n => n + 1);
        void first(requestedFilters.current, false);
        setManualNotice('已删除手动客资');
      }
      useEffect(() => {
        if (sessionRevoked || tools.canQueryShots === false) return;
        return shotJobs.onBackground(tools.personId, terminal => {
          // 后台回执只重读当前筛选（含上传分组计数），不调用 open 或改动当前详情。
          const id = terminal.customerId;
          if (shotDrafts.current.get(id)?.draft?.pendingBatchId === terminal.pendingBatchId) shotDrafts.current.delete(id);
          void first(requestedFilters.current, false);
          notifyCustomerUpdated(id);
        });
      }, [sessionRevoked, tools.canQueryShots, tools.personId]);
      const activeCard = items.find(c => c.id === activeId) || null;
      // P1-05: 保留无头跨客户到期提醒与计划摘要订阅（不渲染厚重日程轴，仅到期时轻提醒 + 开放「我的安排」队列）
      const visiblePlanIds = [...new Set([activeId, ...rawItems.slice(-49).map(c => c.id)]
        .filter(cid => cid && /^[A-Za-z0-9_.-]{1,128}$/.test(cid)))].join(',');
      const scheduleQuery = new URLSearchParams({ bucket: 'active', limit: '1' });
      if (wecomAccount) scheduleQuery.set('wecomAccount', wecomAccount);
      if (visiblePlanIds) scheduleQuery.set('visible', visiblePlanIds);
      const scheduleRead = usePlanRead('/customers/followups?' + scheduleQuery, revision + ':' + planRevision);
      useEffect(() => {
        // R-06 / P1-08: 撤权或读取失败时立即清除旧提醒缓存；明确会话/资格撤权时中止在途列表请求、清空客户快照并清除父级选择，阻止旧详情继续挂载
        if (scheduleRead.error) {
          setScheduleData(null);
          const err = scheduleRead.error;
          if ([401, 403].includes(err.status) || Boolean(v2Revocation(err.code))) {
            listSeqRef.current += 1;
            cycle.current?.abort();
            setSessionRevoked(true);
            setPage(null);
            setSelectedId('');
            onSelectCustomer?.('');
            setError(err.message || '当前销售权限已变更，请重新登录。');
          }
        } else {
          setScheduleData(scheduleRead.data || null);
        }
      }, [scheduleRead.data, scheduleRead.error]);
      useEffect(() => {
        if (!scheduleData || legacy) return;
        const signature = JSON.stringify([scheduleData.counts, scheduleData.today, scheduleData.summaryByCustomer]);
        const previous = lastSchedule.current;
        lastSchedule.current = signature;
        if (previous && signature !== previous && !loading && page?.items.length <= 20) void first(filters, false);
      }, [scheduleData]);
      useEffect(() => {
        const onKey = event => {
          if (event.isComposing || event.target?.closest?.('dialog')) return;
          if (event.key === 'Escape') { setDrawer(''); setFilterOpen(false); return; }
          if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'k') {
            event.preventDefault();
            if (window.innerWidth <= 745) setDrawer('showL');
            requestAnimationFrame(() => shell.current?.querySelector('.search input')?.focus());
            return;
          }
          if (event.metaKey || event.ctrlKey || event.altKey ||
              ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target?.tagName) || event.target?.isContentEditable) return;
          if (event.key.toLowerCase() === 'n') {
            const note = shell.current?.querySelector('.inputArea .box textarea');
            if (note) { event.preventDefault(); note.focus(); }
          } else if (items.length && ['ArrowDown','ArrowUp'].includes(event.key)) {
            event.preventDefault();
            const idx = items.findIndex(c => c.id === activeId);
            const next = Math.min(items.length - 1, Math.max(0, idx + (event.key === 'ArrowDown' ? 1 : -1)));
            open(items[next].id);
            requestAnimationFrame(() => shell.current?.querySelector('.person.on')?.scrollIntoView({ block: 'nearest' }));
          }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [items, activeId]);
      useEffect(() => {
        const root = shell.current;
        if (!root) return;
        let width = window.innerWidth;
        const resize = () => {
          if (width !== window.innerWidth) {
            width = window.innerWidth;
            root.style.removeProperty('--left'); root.style.removeProperty('--right');
            setDrawer('');
          }
        };
        window.addEventListener('resize', resize);
        return () => window.removeEventListener('resize', resize);
      }, []);
      function refilter(change) {
        const next = { ...filters, ...change };
        if (legacy) {
          delete next.planBucket;
          delete next.uploadState;
          delete next.sort;
          if (!next.scope) delete next.scope;
        }
        void first(next);
      }
      function changed() {
        setSelectedId(activeId);
        onSelectCustomer?.(activeId);
        setPlanRevision(n => n + 1);
        void first(requestedFilters.current, false);
      }
      const schedule = () => setQueue({ bucket: 'active' });
      const openPendingCalls = () => {
        const signal = callScope.current?.signal;
        callPendingList({
          request: v2Request,
          signal,
          onSelect: slot => void openPendingCall(slot, v2Request, signal, () => open(slot.customerId)),
        });
      };
      const filtersNode = filterOpen && h(Modal, { title: '客户筛选', onClose: () => setFilterOpen(false) },
        h('div', { className: 'line' }, h('h2', null, '客户筛选'), h(CloseButton, { onClose: () => setFilterOpen(false) })),
        h('div', { className: 'sales-form' },
          h('label', null, '阶段', h('select', { value: filters.stage, onChange: e => refilter({ stage: e.target.value }) },
            h('option', { value: '' }, '全部阶段'), ...Object.entries(crmStages).map(([key,v]) => h('option', { key, value: key }, v)))),
          h('label', null, '评级', h('select', { value: filters.grade, onChange: e => refilter({ grade: e.target.value }) },
            h('option', { value: '' }, '全部评级'), ...Object.entries(crmGrades).map(([key,v]) => h('option', { key, value: key }, v)))),
          h('label', null, '原客户分组', h('select', { value: filters.bucket || 'ALL', onChange: e => refilter({ bucket: e.target.value }) },
            h('option', { value: 'ALL' }, '不限制'), ...Object.entries(crmBuckets).map(([key,v]) => h('option', { key, value: key }, v)))),
          h('label', null, '已加载列表内筛选', h('select', { value: sopFilter, onChange: e => setSopFilter(e.target.value) },
            h('option', { value: '' }, '全部'), h('option', { value: 'ai' }, 'AI 待确认'), h('option', { value: 'upload' }, '建议传图'))),
          h('div', { className: 'row' }, quietButton('重置', { onClick: () => {
            setSopFilter(''); setSearch(''); refilter({ bucket: 'ALL', planBucket: 'all', uploadState: 'all', stage: '', grade: '', q: '' });
          } }), button('完成', { onClick: () => setFilterOpen(false) }))));
      return h('section', { className: 'sales-visual', ref: shell },
        scheduleData?.due?.first && h('div', { className: 'sales-plan-alert', role: 'status' },
          visIcon('clock'), '跟进提醒 · ' + scheduleData.due.count + ' 件',
          h('strong', null, scheduleData.due.first.customerName + ' · ' + scheduleData.due.first.title),
          h('small', null, '白天已完成可点开登记'), quietButton('查看任务', { onClick: () => open(scheduleData.due.first.customerId, scheduleData.due.first) })),
        queue && h(PlanQueue, {
          key: [queue.bucket, queue.time, wecomAccount].join('/'),
          initial: { ...queue, wecomAccount },
          revision: revision + ':' + planRevision,
          onClose: () => setQueue(null),
          onPick: item => { setQueue(null); open(item.customerId, item); },
        }),
        filtersNode,
        adding && canAddCustomer && h(ManualCustomerModal, { onClose: () => setAdding(false), onSaved: addedCustomer }),
        manualNotice && !sessionRevoked && h('div', { className: 'v-manual-notice', role: 'status' }, manualNotice),
        !sessionRevoked && salesSession && tools.personId && h(SalesDirectivePanel, {
          key:tools.personId, owner:tools.personId, onOpen:open,
        }),
        !sessionRevoked && tools.personId && h(CohortReview, {
          owner: tools.personId, revision: JSON.stringify([wecomAccount, revision, planRevision]),
          activeId, onOpen: open,
        }),
        h('div', { className: 'container ' + drawer },
          h(VisualList, { page, items, selected: activeId, summaries: scheduleData?.summaryByCustomer,
            onAddCustomer: canAddCustomer && page ? () => setAdding(true) : null,
            now: scheduleData?.serverNow, drafts: draftIds, filters, search, loading, error,
            onSearch: setSearch, onChange: refilter, onOpen: open, more, showFilters: () => setFilterOpen(true),
            onRetryGrouping: () => void first({ ...filters, bucket:'ALL', scope:'mine', planBucket:'all', uploadState:'all', sort:'newest' }),
            showAgenda: schedule, agendaCount: scheduleData?.counts?.active ?? null, legacy, currentLabel,
            account: wecomAccount, accounts: tools.accounts || [], onAccount: tools.onAccount && (value => {
              if (value !== wecomAccount) invalidateDispositionHint();
              tools.onAccount(value);
            }),
            receptionState: tools.receptionState, onReception: tools.onAccounts,
            focusOwner: sessionRevoked ? null : tools.personId, focusRevision: [revision, planRevision],
            onPendingCall: openPendingCalls,
            onShotJob: tools.canQueryShots === false ? null : job => {
              if (!job.call) shotJobs.want(job.pendingBatchId);
              setDrawer(''); open(job.customerId);
            } }),
          activeId ? h(CrmStatusPanel, {
            key: activeId, id: activeId, quickShotPicker, noteDrafts, shotDrafts, draftStore: mediaDrafts, onDraftChange,
            wecomAccount,
            materialJump: materialJump?.customerId === activeId ? materialJump : null,
            focusTask: taskFocus?.customerId === activeId ? taskFocus : null, onLabel: setCurrentLabel,
            onPlanChanged: changed, onChanged: changed, onGone: releaseGoneCustomer,
            onDeleted: deletedCustomer,
            canEdit: activeCard ? (activeCard.canEdit !== false && !activeCard.readOnly) : true,
            drawer, setDrawer, personId: tools.personId, personName:tools.personName, onArchiveSettings,
            onOpenCoach: tools.onOpenCoach,
            coachReturn: tools.coachReturn?.customerId === activeId ? tools.coachReturn : null,
            onEvidenceShown: tools.onEvidenceShown,
          }) : h('div', { className: 'empty v-empty' },
            h('div', { style: { marginBottom: '10px' } }, visButton('客户列表', () => setDrawer(cur => cur === 'showL' ? '' : 'showL'), 'plain mob', 'users')),
            loading || !page && !error ? '读取客户…' : error ? '客户列表未更新，请重试。' : '从列表选择一位客户。'),
          h('div', { className: 'scrim', onClick: () => setDrawer('') })));
    }

    // 客户卡内多笔成交列表与单点登记/逐笔撤销（Contract 4）
    function CustomerDealsPanel({ id, customerVersion, editable, revision = 0, onChanged, onRegisterDeal, onRevoked }) {
      const [state, setState] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [busyId, setBusyId] = useState('');
      const [notice, setNotice] = useState(null);
      const scope = useRef(null);
      const mountedRef = useRef(true);
      const revokeSeqRef = useRef(0);
      const activeIdRef = useRef(id);
      activeIdRef.current = id;
      const revokeKeys = useRef(new Map());
      const canWriteRef = useRef(false);
      const path = '/customers/' + encodeURIComponent(id) + '/deals';

      useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
      }, []);

      const items = Array.isArray(state?.items) ? state.items : [];
      const summary = state?.summary || { count: items.length, amount: 0, paid: 0, latest: null };
      const canWrite = Boolean(editable && state && state.canEdit !== false && !state.readOnly);
      canWriteRef.current = canWrite;

      async function load(signal = scope.current?.signal) {
        setLoading(true);
        setError('');
        try {
          const data = await v2Request(path, { signal });
          if (signal?.aborted || activeIdRef.current !== id) return false;
          setState(data);
          return true;
        } catch (failure) {
          if (signal?.aborted || activeIdRef.current !== id) return false;
          // 权限失效或客户不可见时立即清除旧成交快照并通知父级，绝不继续展示旧金额与写按钮
          if ([401, 403, 404].includes(failure.status) ||
              ['CUSTOMER_NOT_FOUND', 'CUSTOMER_ACCESS_REVOKED', 'MOBILE_ACCESS_REVOKED', 'MOBILE_SALES_REVOKED', 'MOBILE_LOGOUT', 'MOBILE_SESSION_INVALID'].includes(failure.code)) {
            setState(null);
            onRevoked?.(failure);
          }
          setError(failure.message || '成交记录读取失败');
          return false;
        } finally {
          if (!signal?.aborted && activeIdRef.current === id) setLoading(false);
        }
      }
      useEffect(() => {
        revokeSeqRef.current += 1;
        revokeKeys.current.clear();
        setState(null);
        setBusyId('');
      }, [id]);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        revokeSeqRef.current += 1;
        setNotice(null);
        setBusyId('');
        void load(controller.signal);
        return () => {
          controller.abort();
          revokeSeqRef.current += 1;
          if (mountedRef.current) setBusyId('');
        };
      }, [id, customerVersion, revision]);

      async function revokeDeal(item) {
        if (!canWriteRef.current || busyId) return;
        const startSignal = scope.current?.signal;
        const seq = ++revokeSeqRef.current;
        const reason = await askText('请填写撤销这笔成交的原因（如退款、登记有误，最多 200 字）：', '输入撤销原因（必填）');
        const cleaned = reason?.trim();
        if (!cleaned || !canWriteRef.current || startSignal?.aborted || scope.current?.signal !== startSignal || revokeSeqRef.current !== seq || activeIdRef.current !== id) return;
        if (Array.from(cleaned).length > 200) {
          setNotice({ error: true, text: '撤销原因最多 200 字。' });
          return;
        }
        // P0-08 / R-04: 同一笔成交+相同原因在结果未确认（断网/超时/5xx/HTTP 200 响应截断）时复用同一个 requestId
        const attemptKey = item.id + '\0' + cleaned;
        const requestId = revokeKeys.current.get(attemptKey) || crypto.randomUUID();
        revokeKeys.current.set(attemptKey, requestId);
        setBusyId(item.id);
        setNotice(null);
        try {
          await v2Request(path + '/revoke', {
            method: 'POST',
            signal: startSignal,
            json: {
              version: state?.version ?? customerVersion,
              requestId,
              dealId: item.id,
              reason: cleaned,
            },
          });
          if (startSignal?.aborted || scope.current?.signal !== startSignal || revokeSeqRef.current !== seq || activeIdRef.current !== id) return;
          if (revokeKeys.current.get(attemptKey) === requestId) revokeKeys.current.delete(attemptKey);
          setNotice({ text: '已撤销成交记录，相关日报与总表数据将按最新记录同步。' });
          const ok = await load(startSignal);
          if (!ok || startSignal?.aborted || scope.current?.signal !== startSignal || revokeSeqRef.current !== seq || activeIdRef.current !== id) return;
          onChanged?.();
        } catch (failure) {
          if (startSignal?.aborted || scope.current?.signal !== startSignal || revokeSeqRef.current !== seq || activeIdRef.current !== id) return;
          const uncertain = ['NETWORK_ERROR', 'REQUEST_TIMEOUT', 'INVALID_RESPONSE'].includes(failure.code) || (failure.status >= 500 && failure.status < 600);
          if (!uncertain && revokeKeys.current.get(attemptKey) === requestId) revokeKeys.current.delete(attemptKey);
          // R-03 / P1-02: 区分 DEAL_NOT_FOUND（仅单笔成交不存在，刷新成交列表不删客户卡）与客户不存在/撤权
          if (failure.code === 'DEAL_NOT_FOUND') {
            await load(startSignal);
          } else if (failure.status === 401 || (failure.status === 404 && failure.code !== 'DEAL_NOT_FOUND') ||
              ['CUSTOMER_NOT_FOUND', 'CUSTOMER_ACCESS_REVOKED', 'MOBILE_SALES_REVOKED', 'MOBILE_ACCESS_REVOKED', 'MOBILE_LOGOUT', 'MOBILE_SESSION_INVALID'].includes(failure.code)) {
            canWriteRef.current = false;
            setState(null);
            onRevoked?.(failure);
          } else if (failure.status === 403 || failure.code === 'READ_ONLY') {
            canWriteRef.current = false;
            setState(prev => (prev ? { ...prev, canEdit: false, readOnly: true } : null));
            onRevoked?.(failure);
          } else if (failure.status === 409 && failure.code === 'VERSION_CONFLICT') {
            await load(startSignal);
          }
          if (startSignal?.aborted || scope.current?.signal !== startSignal || revokeSeqRef.current !== seq || activeIdRef.current !== id) return;
          setNotice({
            error: true,
            text: uncertain
              ? (failure.message || '撤销结果未确认。') + ' 保持相同原因重试将复用同一请求键，不会重复提交。'
              : (failure.message || '撤销失败，请刷新核对。'),
          });
        } finally {
          // P1-04: 仅当本次操作代次仍是当前最新操作时才释放 busyId，绝不让旧请求清掉新请求的忙碌态
          if (mountedRef.current && revokeSeqRef.current === seq && activeIdRef.current === id) setBusyId('');
        }
      }

      const money = value => '¥' + Number(value || 0).toLocaleString('zh-CN');

      return h('section', { className: 'v-deals-stack', 'aria-label': '客户成交记录' },
        h('div', { className: 'line' },
          h('strong', { style: { fontSize: '14px' } }, '已确认成交记录'),
          canWrite && button('+ 登记成交', {
            className: 'sales-button sales-primary',
            disabled: Boolean(busyId),
            onClick: () => { if (canWriteRef.current) onRegisterDeal?.(); },
          })),
        loading && !state && h(ReadStatus, { text: '正在读取成交记录…', compact: true }),
        error && h('div', { className: 'sales-actions' }, caption(error, { role: 'alert' }), quietButton('重试', { onClick: () => void load() })),
        notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        state && h('div', { className: 'v-deals-summary' },
          h('div', null, h('small', null, '累计成交单数'), h('strong', null, (summary.count ?? items.length) + ' 单')),
          h('div', null, h('small', null, '累计成交金额'), h('strong', null, money(summary.amount))),
          h('div', null, h('small', null, '累计已收款'), h('strong', null, money(summary.paid))),
          h('div', null, h('small', null, '最近成交日期'), h('strong', null, summary.latest?.date || items[0]?.date || '—'))),
        state && !items.length && caption(canWrite ? '暂无确认成交记录。支持同一客户登记多笔（如定金+尾款或续费）。' : '暂无确认成交记录。'),
        ...items.map(item => h('article', { key: item.id, className: 'v-deal-item' },
          h('div', { className: 'v-deal-main' },
            h('strong', null, item.product || '成交记录'),
            h('small', null, [item.date, item.ownerName, item.wecomAccountName].filter(Boolean).join(' · '))),
          h('div', { className: 'v-deal-side' },
            h('div', { style: { textAlign: 'right' } },
              h('strong', null, money(item.amount)),
              h('div', null, h('small', null, '已收 ' + money(item.paid)))),
            canWrite && item.canRevoke === true && quietButton(busyId === item.id ? '撤销中…' : '撤销', {
              disabled: Boolean(busyId),
              onClick: () => void revokeDeal(item),
            })))));
    }

    // 页内在职客户移交弹窗：严格调用 POST /office-api/wecom/transfers，先读待办再按身份决定是否查候选人
    function CustomerTransferModal({ id, customerName, canOffer = false, onClose, onTransferred }) {
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const [busy, setBusy] = useState(false);
      const [pending, setPending] = useState([]);
      const [options, setOptions] = useState([]);
      const [lookupVersion, setLookupVersion] = useState(null);
      const scope = useRef(null);
      const mountedRef = useRef(true);
      const opSeqRef = useRef(0);
      const activeIdRef = useRef(id);
      activeIdRef.current = id;
      const canOfferRef = useRef(canOffer);
      canOfferRef.current = canOffer;
      useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
      }, []);

      async function callTransfer(action, body = {}, signal = scope.current?.signal) {
        const response = await fetch('/office-api/wecom/transfers', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ action, ...body }),
          signal,
        });
        let data = {};
        try { data = await response.json(); } catch { data = {}; }
        if (!response.ok) {
          const msg = [401, 404].includes(response.status)
            ? '请从公司办公入口登录销售岗位后发起客户交接。'
            : (data.error || '客户交接服务暂不可用，请稍后重试。');
          throw Object.assign(new Error(msg), { status: response.status, code: data.code });
        }
        return data;
      }

      async function load(signal = scope.current?.signal) {
        setLoading(true);
        setError('');
        try {
          const listData = await callTransfer('list', { search: customerName || '' }, signal);
          if (signal?.aborted || scope.current?.signal !== signal || activeIdRef.current !== id) return false;
          const pendingRows = (listData.pending || []).filter(item => item.customerId === id);
          setPending(pendingRows);
          // 已有待确认交接或非当前负责人（如接手人）时不调 lookup，避免后端 409 覆盖待办列表
          if (!canOfferRef.current || pendingRows.length > 0) {
            setOptions([]);
            setLookupVersion(null);
            return true;
          }
          try {
            const lookupData = await callTransfer('lookup', { customerId: id }, signal);
            if (signal?.aborted || scope.current?.signal !== signal || activeIdRef.current !== id) return false;
            setOptions(Array.isArray(lookupData.options) ? lookupData.options : []);
            setLookupVersion(lookupData.version ?? null);
          } catch (lookupFailure) {
            if (signal?.aborted || scope.current?.signal !== signal || activeIdRef.current !== id) return false;
            if (lookupFailure.status === 409) {
              const latestList = await callTransfer('list', { search: customerName || '' }, signal);
              if (signal?.aborted || scope.current?.signal !== signal || activeIdRef.current !== id) return false;
              setPending((latestList.pending || []).filter(item => item.customerId === id));
              setOptions([]);
              setLookupVersion(null);
            } else {
              setError(lookupFailure.message);
            }
          }
          return true;
        } catch (failure) {
          if (!signal?.aborted && scope.current?.signal === signal && activeIdRef.current === id) setError(failure.message);
          return false;
        } finally {
          if (!signal?.aborted && scope.current?.signal === signal && activeIdRef.current === id) setLoading(false);
        }
      }

      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        opSeqRef.current += 1;
        setBusy(false);
        void load(controller.signal);
        return () => {
          controller.abort();
          opSeqRef.current += 1;
          if (mountedRef.current) setBusy(false);
        };
      }, [id, canOffer]);

      async function offerTo(target) {
        if (busy || !canOfferRef.current) return;
        // R-03 / P1-03: 绑定发起时的控制器、权限引用与操作代次；确认前或请求在途降权均立即终止并复位 busy
        const startSignal = scope.current?.signal;
        const seq = ++opSeqRef.current;
        const ok = await askConfirm('确认将「' + customerName + '」交给 ' + target.name + ' 继续服务？\n对方确认前仍由你负责，不会在企微重复转移好友。', '发起交接');
        if (!ok || !canOfferRef.current || startSignal?.aborted || scope.current?.signal !== startSignal || opSeqRef.current !== seq || activeIdRef.current !== id) return;
        setBusy(true);
        setError('');
        try {
          await callTransfer('offer', { customerId: id, to: target.userId, receiverId: target.receiverId, version: lookupVersion }, startSignal);
          if (startSignal?.aborted || scope.current?.signal !== startSignal || opSeqRef.current !== seq || activeIdRef.current !== id) return;
          setNotice('已发起交接，等待对方确认。');
          const loaded = await load(startSignal);
          if (!loaded || startSignal?.aborted || scope.current?.signal !== startSignal || opSeqRef.current !== seq || activeIdRef.current !== id) return;
          onTransferred?.();
        } catch (failure) {
          if (!startSignal?.aborted && scope.current?.signal === startSignal && opSeqRef.current === seq && activeIdRef.current === id) setError(failure.message);
        } finally {
          if (mountedRef.current && opSeqRef.current === seq && activeIdRef.current === id) setBusy(false);
        }
      }

      async function handlePending(item, action, label) {
        if (busy) return;
        const startSignal = scope.current?.signal;
        const seq = ++opSeqRef.current;
        const ok = await askConfirm('确认' + label + '「' + item.name + '」的交接申请？', label);
        if (!ok || startSignal?.aborted || scope.current?.signal !== startSignal || opSeqRef.current !== seq || activeIdRef.current !== id) return;
        setBusy(true);
        setError('');
        try {
          await callTransfer(action, { customerId: item.customerId, id: item.id }, startSignal);
          if (startSignal?.aborted || scope.current?.signal !== startSignal || opSeqRef.current !== seq || activeIdRef.current !== id) return;
          setNotice(action === 'accept' ? '已确认接手该客户。' : '已处理该交接申请。');
          const loaded = await load(startSignal);
          if (!loaded || startSignal?.aborted || scope.current?.signal !== startSignal || opSeqRef.current !== seq || activeIdRef.current !== id) return;
          onTransferred?.();
        } catch (failure) {
          if (!startSignal?.aborted && scope.current?.signal === startSignal && opSeqRef.current === seq && activeIdRef.current === id) setError(failure.message);
        } finally {
          if (mountedRef.current && opSeqRef.current === seq && activeIdRef.current === id) setBusy(false);
        }
      }

      return h(Modal, { title: '在职客户交接', onClose: () => { if (!busy) onClose(); } },
        h('div', { className: 'line' }, h('h2', null, '在职客户交接 · ' + customerName), h(CloseButton, { onClose: () => { if (!busy) onClose(); } })),
        h('div', { className: 'v-pop' },
          caption('双方都保留企微好友时，由原销售发起、接手人确认。企微后台直接移交的客户请由管理员核对回执。'),
          loading && h(ReadStatus, { text: '正在核实交接状态与好友关系…', compact: true }),
          notice && caption(notice, { role: 'status', className: 'sales-feedback' }),
          error && caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          pending.length > 0 && h('div', { className: 'v-transfer-list' },
            h('strong', null, '进行中的交接'),
            ...pending.map(item => h('div', { key: item.id, className: 'v-transfer-card' },
              h('div', null, item.sender + '（' + item.from + '）→ ' + item.receiver + '（' + item.to + '）'),
              item.stale && caption('资料已变化，请撤回或退回后重新发起。'),
              h('div', { className: 'sales-actions' },
                item.side === 'receiver' && !item.stale && button('确认接手', { className: 'sales-button sales-primary', disabled: busy, onClick: () => void handlePending(item, 'accept', '确认接手') }),
                item.side === 'receiver' && quietButton('退回交接', { disabled: busy, onClick: () => void handlePending(item, 'decline', '退回交接') }),
                item.side === 'sender' && quietButton('撤回交接', { disabled: busy, onClick: () => void handlePending(item, 'cancel', '撤回交接') }))))),
          !loading && !error && canOffer && pending.length === 0 && (options.length > 0
            ? h('div', { className: 'v-transfer-list' },
              h('strong', null, '可接手的在职同事'),
              ...options.map(opt => h('div', { key: opt.userId + ':' + opt.receiverId, className: 'v-transfer-card' },
                h('div', { className: 'line' },
                  h('span', null, h('b', null, opt.name), ' · ', opt.account, '（', String(opt.userId || '').slice(-6), '）'),
                  button('交给 TA', { className: 'sales-button sales-primary', disabled: busy, onClick: () => void offerTo(opt) })))))
            : caption('没有其他已核验的在职好友接待人。企微已移交的客户请由管理员核对回执。')),
          !loading && !error && !canOffer && pending.length === 0 &&
            caption('暂无待你处理的在职交接申请。')));
    }

    // 编辑表单（内嵌在状态卡下方）
    function CrmEditor({ type, card, suggestion, busy, onSave, onCancel }) {
      const [stage, setStage] = useState(card.stage);
      const [gradeValue, setGradeValue] = useState(/^[SABC]$/.test(card.grade?.grade) ? card.grade.grade : '');
      const [quoteChoices, setQuoteChoices] = useState([]);
      const [quoteLoading, setQuoteLoading] = useState(false);
      const [selectedQuoteId, setSelectedQuoteId] = useState('');
      const [tags, setTags] = useState(() => (card.tags || []).map(({ kind, value }) => ({ kind, value })));
      const [tagKind, setTagKind] = useState('custom');
      const [tagValue, setTagValue] = useState('');
      const [error, setError] = useState('');
      const today = crmToday();
      const tomorrow = crmTomorrow();
      const [wakeDate, setWakeDate] = useState(() => (type === 'wake'
        ? (suggestion?.wakeAt >= tomorrow ? suggestion.wakeAt : tomorrow)
        : (card.wakeAt && card.wakeAt >= tomorrow ? card.wakeAt : tomorrow)));
      const [planDate, setPlanDate] = useState(() => card.nextFollowAt || '');
      const requestId = useRef(null);
      requestId.current ??= crypto.randomUUID();
      useEffect(() => {
        if (type !== 'grade' || !card?.id) return;
        const controller = new AbortController();
        setQuoteLoading(true);
        setSelectedQuoteId('');
        (async () => {
          const res = await v2Request('/customers/' + encodeURIComponent(card.id) + '/evidence?limit=30', { signal: controller.signal });
          if (controller.signal.aborted) return;
          const msgList = [];
          for (const msg of Array.isArray(res?.messages) ? res.messages : []) {
            // P0-01: 严格读取真实接口字段 messages[].content，且仅允许未撤销的 screenshot_vlm 客户来信
            const text = typeof msg?.content === 'string' ? msg.content.trim() : '';
            if (msg?.source === 'screenshot_vlm' && msg.direction === 'incoming' && !msg.revokedAt && msg.id != null && text) {
              msgList.push({
                key: 'shot:' + msg.id,
                source: 'screenshot',
                evidenceId: String(msg.id),
                quote: text.slice(0, 160),
                at: msg.occurredAt,
                prefix: '[截图] ',
              });
            }
          }
          // P0-01: 独立扫描最多 10 条已核验且具备合法整数 transcriptVersion 的录音（每条最多翻 5 页），不被截图数量挤占
          const recList = [];
          const readyRecs = (Array.isArray(res?.recordings) ? res.recordings : [])
            .filter(rec => rec?.recordingId && rec.state === 'ready' && !rec.revokedAt &&
              rec.kind !== 'markdown' && !String(rec.recordingId).startsWith('md-') &&
              rec.speakerReviewPending !== true && Number.isSafeInteger(rec.transcriptVersion))
            .slice(0, 10);
          for (const rec of readyRecs) {
            if (controller.signal.aborted || recList.length >= 24) break;
            let offset = 0;
            for (let pageNo = 0; pageNo < 5 && !controller.signal.aborted && recList.length < 24; pageNo += 1) {
              const q = new URLSearchParams({
                recordingId: rec.recordingId,
                offset: String(offset),
                version: String(rec.transcriptVersion),
              });
              let tr = null;
              try {
                tr = await v2Request('/customers/' + encodeURIComponent(card.id) + '/followups/transcript?' + q, { signal: controller.signal });
              } catch { break; }
              if (!tr || controller.signal.aborted) break;
              // P0-01: 原始版本与返回版本均须为安全整数且严格相等，且 reviewed === true、未待核对、归属同一录音
              if (tr.recordingId !== rec.recordingId || tr.reviewed !== true || tr.speakerReviewPending === true ||
                  !Number.isSafeInteger(tr.version) || tr.version !== rec.transcriptVersion) break;
              for (const line of Array.isArray(tr.lines) ? tr.lines : []) {
                const text = typeof line?.text === 'string' ? line.text.trim() : '';
                if (!text || line.speaker !== '客户' || line.scene !== '客户沟通' || line.side !== '客户方' || line.primary !== true || !Number.isSafeInteger(line.index)) continue;
                recList.push({
                  key: 'rec:' + rec.recordingId + ':' + line.index,
                  source: 'recording',
                  evidenceId: 'recording:' + rec.recordingId + ':' + line.index,
                  recordingId: rec.recordingId,
                  transcriptVersion: tr.version,
                  segmentId: line.index,
                  quote: text.slice(0, 160),
                  at: tr.occurredAt || rec.occurredAt,
                  prefix: '[核验录音] ',
                });
              }
              if (!Number.isSafeInteger(tr.nextOffset) || tr.nextOffset <= offset) break;
              offset = tr.nextOffset;
            }
          }
          const list = [...msgList, ...recList];
          list.sort((a, b) => (Date.parse(b.at || 0) || 0) - (Date.parse(a.at || 0) || 0));
          setQuoteChoices(list.slice(0, 16));
        })()
          .catch(() => { if (!controller.signal.aborted) setQuoteChoices([]); })
          .finally(() => { if (!controller.signal.aborted) setQuoteLoading(false); });
        return () => controller.abort();
      }, [type, card?.id]);
      const quickDates = [
        ['明天', tomorrow],
        ['+3 工作日', crmAddBusinessDays(today, 3)],
        ['+7 天', crmShift(today, 7)],
      ];
      const quickDateRow = (current, setter) => h('div', { className: 'sales-quick-chips', role: 'group', 'aria-label': '快捷日期' },
        ...quickDates.map(([label, val]) => h('button', {
          key: label, type: 'button', className: 'sales-quick-chip',
          'aria-pressed': current === val,
          onClick: () => setter(val),
        }, label)));
      const field = (label, control) => h('label', null, label, control);
      const option = (value, label) => h('option', { key: value, value }, label);
      const select = (name, labels, value, placeholder, props = {}) => h('select', { name, defaultValue: value ?? '', ...props },
        placeholder !== undefined && option('', placeholder), ...Object.entries(labels).map(([key, label]) => option(key, label)));
      function addTag() {
        const value = tagValue.trim();
        if (!value) return tags;
        if (tags.length >= 30) throw new Error('最多保留 30 个标签。');
        const next = tags.some(tag => tag.kind === tagKind && tag.value === value) ? tags : [...tags, { kind: tagKind, value }];
        setTags(next);
        setTagValue('');
        return next;
      }
      function read(form) {
        const get = name => form.get(name);
        if (type === 'stage') {
          if (stage === 'won') return { openDeal: true };
          return { endpoint: 'crm', body: { patch: crmStagePatch(stage, stage === 'lost' ? get('terminalReason') : get('wakeAt'), card) } };
        }
        if (type === 'plan') return { endpoint: 'crm', body: { patch: { nextFollowAt: get('nextFollowAt') || null, nextStep: get('nextStep').trim() || null } } };
        if (type === 'grade') {
          const picked = get('sabcGrade') || gradeValue;
          if (!/^[SABC]$/.test(picked)) throw new Error('请选择评级。');
          const patch = { sabcGrade: picked, gradeReason: get('gradeReason').trim() };
          if (/^[SAB]$/.test(picked)) {
            const chosen = quoteChoices.find(item => item.key === selectedQuoteId);
            if (!chosen) throw new Error('定为 S/A/B 级必须选择一条已核验的客户本人原话作为依据。');
            patch.gradeEvidence = chosen.source === 'recording'
              ? {
                source: 'recording',
                evidenceId: chosen.evidenceId,
                recordingId: chosen.recordingId,
                transcriptVersion: chosen.transcriptVersion,
                segmentId: chosen.segmentId,
                quote: chosen.quote,
              }
              : {
                source: 'screenshot',
                evidenceId: chosen.evidenceId,
                quote: chosen.quote,
              };
          }
          return { endpoint: 'crm', body: { patch } };
        }
        if (type === 'tags') return { endpoint: 'crm', body: { patch: { tags: addTag() } } };
        if (type === 'wake') return { endpoint: 'crm/suggestion', body: { signature: suggestion.signature, decision: 'accept',
          wakeAt: crmStagePatch('sleeping', get('wakeAt'), card).wakeAt } };
        const amount = Number(get('amount'));
        const paid = Number(get('paid') || 0);
        if (!(amount > 0)) throw new Error('请填写成交金额。');
        if (paid < 0 || paid > amount) throw new Error('已付金额不能超过成交金额。');
        if (!crmDateOk(get('date')) || get('date') > today) throw new Error('成交日期不能晚于今天。');
        return { endpoint: 'deals', body: { requestId: requestId.current, amount, paid, date: get('date'), product: get('product').trim() } };
      }
      async function submit(event) {
        event.preventDefault();
        setError('');
        let data;
        try { data = read(new FormData(event.currentTarget)); }
        catch (failure) { return setError(failure.message); }
        try { await onSave(type, data); }
        catch (failure) {
          setError(type === 'deal' && ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(failure.code)
            ? failure.message + ' 登记结果未确认，请保留此表单并重试。' : failure.message);
        }
      }
      const titles = { stage: '改阶段', plan: '跟进计划', grade: '评级', tags: '标签', deal: '登记成交', wake: '采纳休眠建议' };
      return h('form', { className: 'sales-soft-card sales-form sales-v2-editor', onSubmit: submit, 'aria-label': titles[type] },
        h('strong', null, titles[type]),
        type === 'stage' && h(Fragment, null,
          field('客户阶段', h('select', { value: stage, onChange: event => setStage(event.target.value) },
            ...Object.entries(crmStages).map(([key, label]) => option(key, label)))),
          stage === 'lost' && field('结束原因', select('terminalReason', crmEndReasons, crmEndReasons[card.terminalReason] ? card.terminalReason : '', '请选择原因', { required: true })),
          stage === 'sleeping' && h(Fragment, null,
            field('唤醒日', h('input', { name: 'wakeAt', type: 'date', min: tomorrow, value: wakeDate, onChange: event => setWakeDate(event.target.value), required: true })),
            quickDateRow(wakeDate, setWakeDate)),
          stage === 'won' && caption('成交需要先登记金额，保存后会进入登记成交。')),
        type === 'plan' && h(Fragment, null,
          h('div', { className: 'sales-daily-plan' },
            field('下次跟进日', h('input', { name: 'nextFollowAt', type: 'date', value: planDate, onChange: event => setPlanDate(event.target.value) })),
            field('下一步', h('input', { name: 'nextStep', maxLength: 200, defaultValue: card.nextStep || '' }))),
          quickDateRow(planDate, setPlanDate),
          caption('两项都清空即取消计划。')),
        type === 'grade' && h(Fragment, null,
          h('div', { className: 'sales-daily-plan' },
            field('评级', h('select', { name: 'sabcGrade', value: gradeValue, required: true, onChange: event => setGradeValue(event.target.value) },
              option('', '请选择'), ...Object.entries({ S: 'S 级', A: 'A 级', B: 'B 级', C: 'C 级' }).map(([k, lbl]) => option(k, lbl)))),
            field('理由（选填）', h('input', { name: 'gradeReason', maxLength: 200 }))),
          /^[SAB]$/.test(gradeValue) && h('div', { className: 'sales-form' },
            field('客户本人原话依据（S/A/B 级必填）', h('select', {
              value: selectedQuoteId,
              required: true,
              disabled: quoteLoading || busy,
              onChange: event => setSelectedQuoteId(event.target.value),
            },
            option('', quoteLoading ? '正在读取客户原话…' : quoteChoices.length ? '请选择一条已核验的客户本人原话' : '暂无可引用的客户原话'),
            ...quoteChoices.map(item => option(item.key, (item.prefix || '') + '「' + item.quote.slice(0, 48) + '」' + (item.at ? ' · ' + crmStamp(item.at) : ''))))),
            !quoteLoading && !quoteChoices.length && caption('S/A/B 评级须有客户本人原话依据；若尚未入档，请先上传聊天截图或完成录音发言人核对。'))),
        type === 'tags' && h(Fragment, null,
          tags.length ? h('div', { className: 'sales-actions' }, ...tags.map((tag, index) => h('span', { key: tag.kind + tag.value, className: 'sales-pill' },
            crmTagCaption(tag.kind) + ' · ' + tag.value,
            h('button', { type: 'button', className: 'sales-v2-chip-remove', 'aria-label': '移除标签 ' + tag.value,
              onClick: () => setTags(list => list.filter((_, at) => at !== index)) }, '×')))) : caption('还没有标签。'),
          h('div', { className: 'sales-daily-plan' },
            field('标签类型', h('select', { value: tagKind, onChange: event => setTagKind(event.target.value) },
              ...Object.entries(crmTagKinds).map(([key, label]) => option(key, label)))),
            field('标签内容', h('input', { value: tagValue, maxLength: 60, onChange: event => setTagValue(event.target.value) }))),
          h('div', null, quietButton('添加标签', { onClick: () => { try { addTag(); } catch (failure) { setError(failure.message); } } }))),
        type === 'wake' && h(Fragment, null,
          field('确认唤醒日', h('input', { name: 'wakeAt', type: 'date', min: tomorrow, required: true, value: wakeDate, onChange: event => setWakeDate(event.target.value) })),
          quickDateRow(wakeDate, setWakeDate)),
        type === 'deal' && h('div', { className: 'sales-daily-plan' },
          field('成交金额（元）', h('input', { name: 'amount', type: 'number', min: '0.01', step: '0.01', required: true, defaultValue: suggestion?.amount ?? '' })),
          field('已付金额（元）', h('input', { name: 'paid', type: 'number', min: '0', step: '0.01' })),
          field('成交日期', h('input', { name: 'date', type: 'date', max: today, defaultValue: today, required: true })),
          field('产品（选填）', h('input', { name: 'product', maxLength: 40, defaultValue: suggestion?.product ?? '' }))),
        error && caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
        h('div', { className: 'sales-actions' },
          button(busy ? '保存中…' : type === 'deal' ? '确认登记' : type === 'stage' && stage === 'won' ? '去登记成交' : '保存',
            { type: 'submit', className: 'sales-button sales-primary', disabled: busy || (type === 'grade' && /^[SAB]$/.test(gradeValue) && !selectedQuoteId) }),
          button('取消', { disabled: busy, onClick: onCancel })));
    }

    function CrmStatusPanel({ id, wecomAccount, canEdit, onChanged, onGone, onDeleted, onArchiveSettings, focusTask, materialJump, onPlanChanged, quickShotPicker, noteDrafts, shotDrafts, onLabel, draftStore, onDraftChange, drawer, setDrawer, personId, personName, onOpenCoach, coachReturn = null, onEvidenceShown }) {
      const [detail, setDetail] = useState(null);
      const [error, setError] = useState('');
      const [gone, setGone] = useState(false);
      const [editor, setEditor] = useState(null);
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      const [activeTab, setActiveTab] = useState('portrait');
      const previousNote = noteDrafts?.current?.get(id);
      const [popup, setPopup] = useState(null);
      const [noteTags, setNoteTags] = useState(previousNote?.tags || []);
      const [noteNextDate, setNoteNextDate] = useState(previousNote?.next || '');
      const [noteBusy, setNoteBusy] = useState(false);
      const [tagInput, setTagInput] = useState('');
      const [tagSuggestions, setTagSuggestions] = useState([]);
      const [evidenceRevision, setEvidenceRevision] = useState(0);
      const [focusPanel, setFocusPanel] = useState(false);
      const [centerFeed, setCenterFeed] = useState('chat');
      const [jump, setJump] = useState(null);
      const [pipelineReceipt, setPipelineReceipt] = useState('');
      const [transferOpen, setTransferOpen] = useState(false);
      const [dealsRevision, setDealsRevision] = useState(0);
      const [profileRevision, setProfileRevision] = useState(0);
      const [activityHighlight, setActivityHighlight] = useState(null);
      const [revokedWrite, setRevokedWrite] = useState(false);
      const [quickToolsOpen, setQuickToolsOpen] = useState(false);
      const [deleteTarget, setDeleteTarget] = useState(null);
      const salesSession = useV2UiFlag('salesSession');
      const scope = useRef(null);
      const registered = useRef(null);
      const version = useRef(null);
      const toolsRef = useRef(null);
      const latestRead = useRef(0);
      const lastProjection = useRef(null);
      const noteRequest = useRef(null);
      const path = '/customers/' + encodeURIComponent(id);
      function showRail(tab = 'portrait') {
        if (tab === 'coach' && onOpenCoach) { onOpenCoach(id, '', coachReturn); return; }
        setActiveTab(tab);
        setCenterFeed('profile');
      }
      function openPopup(value) {
        if (toolsRef.current) toolsRef.current.open = false;
        setPopup(value);
      }

      async function load(signal = scope.current?.signal) {
        const ticket = ++latestRead.current;
        try {
          const data = await v2Request(path, { signal });
          if (signal?.aborted || ticket !== latestRead.current) return null;
          if (!data?.customer || data.customer.id !== id) throw new Error('客户资料不一致，请重新读取。');
          version.current = data.version;
          setRevokedWrite(false);
          setDetail(data);
          onLabel?.({ id, name: data.customer?.name || '当前客户' });
          setError('');
          return data;
        } catch (failure) {
          if (signal?.aborted || ticket !== latestRead.current) return null;
          if (crmErrorAction(failure) === 'missing' || [401, 403].includes(failure.status)) {
            onLabel?.(null);
            noteDrafts?.current?.delete(id);
            draftStore?.current?.delete(id);
            shotDrafts?.current?.delete(id);
            setDetail(null);
            setEditor(null);
            setTransferOpen(false);
            setGone(true);
          }
          else setError(failure.message);
          return null;
        }
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        setDetail(null); setGone(false); setRevokedWrite(false); setEditor(null); setNotice(null); setError('');
        setActiveTab('portrait'); setCenterFeed('chat');
        setPipelineReceipt(''); setTransferOpen(false); setQuickToolsOpen(false);
        registered.current = null;
        void load(controller.signal);
        v2Request('/tags/suggestions', { signal: controller.signal }).then(data => {
          if (controller.signal.aborted) return;
          const hot = Array.isArray(data?.customHot) ? data.customHot.map(item => typeof item === 'string' ? item : item?.tag).filter(Boolean) : [];
          setTagSuggestions(hot.slice(0, 8));
        }).catch(() => {});
        return () => controller.abort();
      }, [id]);

      useEffect(() => {
        if (!focusTask) return;
        setActiveTab('portrait');
        setCenterFeed('profile');
        setFocusPanel(['done','cancel'].includes(focusTask.state));
      }, [focusTask]);
      const mayWrite = Boolean(!revokedWrite && canEdit && detail && detail.canEdit !== false && !detail.readOnly &&
        !detail.customer?.readOnly && detail.customer?.canEdit !== false);
      const showDisposition = useV2UiFlag('disposition') && v2Token?.disposition === true;
      const factsProfile = useCustomerFactsProfile(id, profileRevision);
      useEffect(() => {
        if (materialJump && mayWrite && !gone && v2Token?.materialFocus)
          locate({ id:materialJump.id, sourceType:'material' });
      }, [materialJump, mayWrite, gone]);
      // 从军师页点「原文」过来：客户详情就绪后定位一次
      useEffect(() => {
        if (!coachReturn?.source || !detail || gone) return;
        onEvidenceShown?.();
        locateFactsEvidence(coachReturn.source);
      }, [coachReturn?.nonce, Boolean(detail), gone]);
      const plan = useCustomerPlan({ id, customerName: detail?.customer?.name, editable: mayWrite, revision: evidenceRevision, focusTask,
        onChanged: () => onPlanChanged?.(), ready: !!detail && !gone && detail.capabilities?.followups !== false });
      const liveEditable = Boolean(!revokedWrite && mayWrite && plan.data?.canEdit !== false);
      const canDeleteManual = liveEditable && salesSession && detail?.access?.actions?.deleteManualCustomer === true &&
        detail?.customer?.manualEntry === true && manualCustomerId(id) && detail.customer.id === id;
      const editableRef = useRef(liveEditable);
      editableRef.current = liveEditable;
      useEffect(() => {
        if (gone || revokedWrite) invalidateReview();
      }, [gone, revokedWrite]);
      useEffect(() => {
        if (gone || v2Revocation(plan.error?.code) === 'customer') onGone?.(id);
      }, [gone, plan.error?.code, id]);
      // P0-07 / R-03: 动态撤权或转交降为只读时，立即关闭已打开的编辑弹窗并阻止旧回调写入
      useEffect(() => {
        if (!liveEditable) setEditor(null);
        if (!canDeleteManual) setDeleteTarget(null);
      }, [liveEditable, canDeleteManual]);
      useEffect(() => {
        const next = plan.data;
        if (!next || gone || busy || noteBusy || editor) return;
        const prior = lastProjection.current;
        lastProjection.current = next;
        if (prior && (prior.mediaRevision !== next.mediaRevision || (prior.canEdit && next.canEdit === false))) {
          invalidateReview();
        }
        if (prior && prior.mediaRevision !== next.mediaRevision) {
          setJump(null);
          setEvidenceRevision(n => n + 1);
        }
        const newer = Number.isSafeInteger(next.customerVersion) && next.customerVersion > version.current;
        const profileChanged = prior && prior.profile?.org !== next.profile?.org;
        if (newer) void load();
        if (newer || profileChanged) onChanged?.();
      }, [plan.data, gone, busy, noteBusy, editor]);
      useEffect(() => {
        if (!noteDrafts?.current || !detail || gone) return;
        if (!mayWrite) shotDrafts?.current?.delete(id);
        if (mayWrite && (noteTags.length || noteNextDate))
          noteDrafts.current.set(id, { tags: noteTags, next: noteNextDate });
        else noteDrafts.current.delete(id);
      }, [id, noteDrafts, shotDrafts, detail, gone, mayWrite, noteTags, noteNextDate]);

      // R-03 / P1-02 / P2-03: 统一收口 CRM、速记与成交子面板的撤权与客户消失处理，严格区分 DEAL_NOT_FOUND 与客户丢失
      function handleWriteRevocation(failure, signal = scope.current?.signal) {
        if (!failure || failure.code === 'DEAL_NOT_FOUND') return false;
        const action = crmErrorAction(failure);
        if (action === 'missing' || failure.status === 404 || ['CUSTOMER_NOT_FOUND', 'CUSTOMER_ACCESS_REVOKED'].includes(failure.code)) {
          editableRef.current = false;
          setRevokedWrite(true);
          setDetail(null);
          setEditor(null);
          setTransferOpen(false);
          setGone(true);
          return true;
        }
        if ([401, 403].includes(failure.status) || Boolean(v2Revocation(failure.code)) || failure.code === 'READ_ONLY') {
          editableRef.current = false;
          setRevokedWrite(true);
          setEditor(null);
          setTransferOpen(false);
          setDetail(current => (current ? { ...current, canEdit: false, readOnly: true } : current));
          if (signal && !signal.aborted) void load(signal);
          return true;
        }
        return false;
      }

      async function write(endpoint, body) {
        if (!editableRef.current) throw v2Error('READ_ONLY', 403, '当前为只读模式，无法保存。');
        const signal = scope.current.signal;
        try {
          const result = await v2Request(path + '/' + endpoint, { method: 'POST', json: { ...body, version: version.current ?? detail.version }, signal });
          if (Number.isSafeInteger(result?.version)) version.current = result.version;
          if (!signal.aborted) setDetail(current => ({ ...current, version: result.version, customer: { ...current.customer, ...result.customer } }));
          return result;
        } catch (failure) {
          if (signal.aborted) throw failure;
          const action = crmErrorAction(failure);
          if (!handleWriteRevocation(failure, signal) && action === 'refresh') await load(signal);
          throw Object.assign(failure, { handled: action });
        }
      }
      async function run(task, success, closeEditor = false) {
        if (busy) return;
        if (!editableRef.current) { setEditor(null); setNotice({ error: true, text: '当前为只读模式，无法保存。' }); return; }
        setBusy(true);
        setNotice(null);
        const signal = scope.current.signal;
        try {
          await task();
          if (signal.aborted) return;
          if (closeEditor) setEditor(null);
          setNotice({ text: success });
          onChanged?.();
          await load(signal);
        } catch (failure) {
          if (signal.aborted) return;
          if (failure.handled === 'refresh') { setNotice({ error: true, text: failure.message }); return; }
          throw failure;
        } finally {
          if (!signal.aborted) setBusy(false);
        }
      }
      const decide = (suggestion, decision, fields = {}) => write('crm/suggestion', { signature: suggestion.signature, decision, ...fields });
      async function save(type, data) {
        if (!editableRef.current) { setEditor(null); throw v2Error('READ_ONLY', 403, '当前为只读模式，无法保存。'); }
        if (data.openDeal) return setEditor({ type: 'deal' });
        await run(async () => {
          if (type !== 'deal') return write(data.endpoint, data.body);
          // Contract 4: 新单点成交登记入口不再传 AI 成交建议签名
          await write('deals', data.body);
          setDealsRevision(n => n + 1);
        }, type === 'deal' ? '成交已登记' : '已保存', true);
      }
      function accept(suggestion) {
        if (suggestion.type === 'won') return;
        if (suggestion.type === 'sleeping') return setEditor({ type: 'wake', suggestion });
        void run(() => decide(suggestion, 'accept', {}), '已采纳').catch(failure => setNotice({ error: true, text: failure.message }));
      }
      const dismiss = suggestion => void run(() => decide(suggestion, 'dismiss'), '已忽略')
        .catch(failure => setNotice({ error: true, text: failure.message }));

      if (gone || [401,403].includes(plan.error?.status) || ['CUSTOMER_ACCESS_REVOKED','CUSTOMER_NOT_FOUND'].includes(plan.error?.code)) return h('section', { className: 'sales-soft-card', 'aria-label': '客户状态' },
        setDrawer && visButton('客户列表', () => setDrawer(cur => cur === 'showL' ? '' : 'showL'), 'plain mob', 'users'),
        caption('客户不存在或已不在你可查看的范围内。请刷新列表。', { role: 'alert' }));
      if (!detail) return h('section', { className: 'ds-empty', 'aria-label': '客户状态' },
        setDrawer && visButton('客户列表', () => setDrawer(cur => cur === 'showL' ? '' : 'showL'), 'plain mob', 'users'),
        error ? h(Fragment, null, caption(error, { role: 'alert', className: 'sales-feedback', 'data-error': true }),
          quietButton('重试', { onClick: () => void load() }))
          : h(ReadStatus,{text:'正在读取客户档案与跟进状态…'}));

      const card = detail.customer;
      const bucket = card.actionBucket || {};
      const editable = liveEditable;
      const actions = detail.access?.actions;
      const noteActions = detail.capabilities?.quickNoteAction === 1;
      const canUseCoach = Boolean(editable && card.ownerId && actions?.coach !== false);
      // 退役 AI 疑似成交建议展示：历史 won 建议不再暴露为可采纳卡片
      const suggestions = [card.aiPendingSuggestion, card.gradeSuggestion].filter(s => s && s.type !== 'won');
      const blocked = crmPlanBlocked(card);
      const legacyTags = (card.tags || []).map(tag => crmTagCaption(tag.kind) + ' · ' + tag.value);
      const systemTags = Array.isArray(card.systemTags) ? card.systemTags : [];
      const customTags = Array.isArray(card.customTags) ? card.customTags : [];
      const productTags = Array.isArray(card.productTags) ? card.productTags : [];

      async function saveCustomTags(nextCustom) {
        const cleaned = [...new Set(nextCustom.map(t => String(t || '').trim()).filter(Boolean))].slice(0, 20);
        await run(() => write('crm', { customTags: cleaned }), '标签已更新').catch(failure => setNotice({ error: true, text: failure.message }));
      }
      function addInlineCustomTag(value) {
        const clean = String(value || tagInput).trim();
        if (!clean || busy) return;
        setTagInput('');
        if (customTags.includes(clean)) return;
        void saveCustomTags([...customTags, clean]);
      }
      async function saveQuickNote(text) {
        if (!editableRef.current) throw v2Error('READ_ONLY', 403, '当前为只读模式，无法保存。');
        const textVal = text.trim();
        if (!textVal && !noteTags.length) return;
        setNoteBusy(true);
        setNotice(null);
        const signal = scope.current?.signal;
        try {
          const payload = crmBuildQuickNotePayload({
            version: version.current ?? detail.version,
            text: textVal,
            noteTags,
            noteNextDate,
            blocked: Boolean(blocked),
            noteActions,
            today: crmToday(),
          });
          if (noteActions) {
            const key = JSON.stringify([id, payload]);
            if (noteRequest.current?.key !== key) noteRequest.current = { key, value: crypto.randomUUID() };
            payload.idempotencyKey = noteRequest.current.value;
          }
          const updated = await v2Request(path + '/quick-note', {
            method: 'POST',
            json: payload,
            signal,
          });
          if (signal?.aborted) return;
          if (Number.isSafeInteger(updated?.version) && updated.version < version.current) await load(signal);
          else {
            if (Number.isSafeInteger(updated?.version)) version.current = updated.version;
            if (updated?.customer) setDetail(updated);
          }
          noteRequest.current = null;
          setNoteTags([]);
          setNoteNextDate('');
          setNotice({ text: payload.nextFollowAt ? '跟进速记已保存 · 已排下次跟进 ' + payload.nextFollowAt : '跟进速记已保存' });
          onChanged?.();
          if (!updated?.customer) await load(signal);
        } catch (failure) {
          if (signal?.aborted) return;
          handleWriteRevocation(failure, signal);
          throw failure;
        } finally {
          if (!signal?.aborted) setNoteBusy(false);
        }
      }

      const allTagItems = [
        ...systemTags.map(t => ({ key: 's:' + t, kind: 'system', label: t })),
        ...productTags.map(t => ({ key: 'p:' + t, kind: 'product', label: t })),
        ...customTags.map(t => ({ key: 'c:' + t, kind: 'custom', label: t, removable: true })),
        ...legacyTags.map((label, idx) => ({ key: 'l:' + idx, kind: '', label })),
      ];
      const renderTagChips = items => {
        if (!items.length) return '—';
        return h('div', { className: 'sales-tag-pills' },
          ...items.map(item => h('span', { key: item.key, className: 'sales-tag-pill', 'data-kind': item.kind || undefined }, item.label,
            item.removable && editable && h('button', {
              type: 'button', className: 'sales-v2-chip-remove', 'aria-label': '移除自定义标签 ' + item.label, disabled: busy,
              onClick: () => void saveCustomTags(customTags.filter(x => x !== item.label)),
            }, '×'))));
      };
      const tagValueNode = renderTagChips(allTagItems);

      const events = Array.isArray(card.events) ? card.events : [];
      const todayStr = crmToday();
      const quickFollowDates = [
        ['明天', crmTomorrow()],
        ['+3工作日', crmAddBusinessDays(todayStr, 3)],
        ['+7天', crmShift(todayStr, 7)],
      ];
      const contextChip = (label, value, editType, extraNode = null) => {
        const clickable = editable && editType && !(editType === 'plan' && Boolean(blocked));
        return h('div', { className: 'sales-ctx-chip', key: label },
          h('span', { className: 'sales-ctx-k' }, label),
          clickable
            ? h('button', {
              type: 'button', className: 'sales-ctx-btn', disabled: busy,
              'aria-label': '编辑' + label,
              onClick: () => { openPopup(null); setEditor(cur => cur?.type === editType ? null : { type: editType }); },
            }, h('span', null, value), h('small', { className: 'sales-ctx-caret', 'aria-hidden': true }, '▾'))
            : h('span', { className: 'sales-ctx-val' }, value),
          extraNode);
      };
      function triggerCoachFromContext(question = '') {
        openPopup(null);
        onOpenCoach?.(id, typeof question === 'string' ? question : '', coachReturn);
      }
      function notifyCustomerMediaUpdated() {
        setProfileRevision(n => n + 1);
        setEvidenceRevision(n => n + 1);
        plan.refresh();
        void load();
        onChanged?.();
        notifyCustomerUpdated(id);
      }
      function onMediaSaved(type, receipt) {
        if (scope.current?.signal.aborted) return;
        if (type === 'shot') {
          const count = Number(receipt?.insertedCount) || 0;
          const skipped = Number(receipt?.dedupedCount ?? receipt?.dedupSkippedCount) || 0;
          setPipelineReceipt((receipt?.filing === 'automatic-double-read' ? '自动入档 · ' : receipt?.replayed ? '原回执 · ' : '') + '已保存 ' + count + ' 条，跳过 ' + skipped + ' 条' +
            (receipt?.painPointRecorded ? ' · 已记挖出痛点' : ''));
        }
        notifyCustomerMediaUpdated();
      }
      function locate(source) {
        openPopup(null);
        setDrawer?.('');
        setCenterFeed('chat');
        setJump({ id: source.sourceId || source.id, version: source.sourceVersion ?? source.version,
          sourceType: source.sourceType || source.source, quote: source.quote || source.excerpt, recordingId: source.recordingId });
      }
      function locateFactsEvidence(source) {
        const target = profileResolveEvidence(source, factsProfile.profile);
        if (!target) {
          setNotice({ error: true, text: '未找到可定位的原文信息。' });
          return;
        }
        if (target.origin === 'recording' || target.origin === 'markdown') {
          transcript({ recordingId: target.recordingId, selected: target.turnIndex, transcriptVersion: target.transcriptVersion });
          return;
        }
        if (target.origin === 'note') {
          const matched = profileFindNoteEvent(events, target);
          if (!matched) {
            setNotice({ error: true, text: '对应速记原文已不存在或超出最近记录范围。' });
            return;
          }
          openPopup(null);
          setDrawer?.('');
          if (['note', 'paste'].includes(matched.source)) {
            setCenterFeed('chat');
            setJump({ origin: 'note', id: matched.id || target.eventId, at: matched.at, quote: target.excerpt, fromFacts: true, nonce: Date.now() });
          } else {
            setActivityHighlight({ id: matched.id ?? null, at: matched.at || '' });
            setCenterFeed('activity');
          }
          return;
        }
        openPopup(null);
        setDrawer?.('');
        setCenterFeed('chat');
        setJump({
          origin: target.origin,
          id: target.messageId || target.evidenceId,
          at: target.at,
          quote: target.excerpt,
          fromFacts: true,
          nonce: Date.now(),
        });
      }
      function transcript(rec) { openPopup({ title: '通话转写', recording:rec }); }
      function inspectPlanSource(item) {
        const match = item.sourceType === 'phone_asr' && /^recording:(.+):(\d+)$/.exec(item.sourceId);
        if (match) transcript({ recordingId:match[1], selected:Number(match[2]), transcriptVersion:item.sourceVersion });
        else locate(item);
      }
      const openPlans = () => { openPopup(null); setFocusPanel(true); };
      const active = (plan.data?.items || []).filter(item => item.state === 'open' && item.origin !== 'legacy' &&
        !item.readOnly && !planDisabled(item, plan.data.restriction));
      const offer = (label, kind, result, icon) => {
        const choices = active.filter(item => item.kind === kind);
        if (!choices.length) return null;
        return visButton(label, () => {
          if (choices.length !== 1 || result === 'talked') openPopup({ choose: choices.map(t => t.id), result, title: label });
          else void plan.perform('result', choices[0], result);
        }, '', icon, { disabled: plan.locked });
      };
      const quick = editable && h('div', { className: 'quick' },
        offer('未接通', 'call', 'miss'), offer('已发资料', 'paper', 'sent'), offer('已接通', 'call', 'talked'),
        plan.canCreate && visButton(active.length ? '改提醒' : '约下次', () => {
          const calls = active.filter(t => t.kind === 'call');
          const retry = plan.items.filter(it => it.state === 'retry' && !it.readOnly);
          if (!active.length && retry.length === 1) plan.edit({ action: 'retry', item: retry[0] });
          else if (!active.length && retry.length) openPlans();
          else if (!active.length) plan.edit({ action: 'create' });
          else if (active.length === 1 || calls.length === 1) plan.edit({ action: 'edit', item: calls[0] || active[0] });
          else openPlans();
        }, 'push', 'calendar-plus', { disabled: plan.locked }));
      const manualMeta = card.manualEntry === true ? ['手动添加', card.organization,
        card.contact && '联系方式 ' + card.contact, card.sourceNote && '来源 ' + card.sourceNote] : [];
      const meta = [...manualMeta, plan.data?.wecomAccountName || card.wecomAccountName, !editable ? (card.ownerName || '同事负责') : card.ownerId === personId ? '我负责' : card.ownerName,
        ({review:'接待关系待核',waiting:'企微接替中',assigned:'工作台已交接',inherited:'企微已接替'})[card.transfer],
        ...new Set([plan.data?.profile?.city, ...(plan.data?.profileTopics || (detail.portraitSummary || '').split(' · '))].filter(Boolean))].filter(Boolean);
      const shortName = visName(card).name;
      const displayName = card.manualEntry !== true && plan.data?.profile?.org && !shortName.includes(plan.data.profile.org)
        ? shortName + ' · ' + plan.data.profile.org : visTitle(card);
      const chatCard = { ...card, wecomAccountName: plan.data?.wecomAccountName || card.wecomAccountName };
      const miniPlan = !editable ? '只读 · ' + (card.ownerName || '同事负责') : plan.data?.restriction ?
        planRestrictions[plan.data.restriction] : plan.items.length ? plan.items.map(item =>
          (item.start ? item.start + ' ' : '') + (item.state === 'review' ? '待核对' : item.state === 'done' ? '✓ ' + planTypes[item.kind] : planTypes[item.kind])).join(' → ') : '查看跟进计划';
      const tools = h('details', { ref: toolsRef, className: 'v-more' },
        h('summary', { title: '更多操作', 'aria-label': '更多操作' }, visIcon('dots')),
        h('div', { className: 'v-menu' },
          v10Ui && editable && h(Fragment, null,
            visButton('人工纠偏阶段 / 结束', () => { openPopup(null); setEditor({ type: 'stage' }); }, 'opt', 'adjustments-horizontal'),
            visButton('人工调整评级', () => { openPopup(null); setEditor({ type: 'grade' }); }, 'opt', 'sparkles'),
            card.stageSource === 'manual' && !card.terminalType && visButton('恢复阶段自动研判', () => {
              openPopup(null);
              void run(() => write('crm', { stageMode: 'auto' }), '已恢复自动研判').catch(failure => setNotice({ error: true, text: failure.message }));
            }, 'opt', 'refresh')),
          visButton('管理跟进计划', openPlans, 'opt', 'calendar-event'),
          visButton('画像与标签', () => openPopup({ portrait: true, title: '画像与标签' }), 'opt', 'user'),
          visButton('最近动态 · ' + events.length, () => { openPopup(null); setCenterFeed('activity'); }, 'opt', 'history'),
          canDeleteManual && visButton('删除手动客资', () => {
            openPopup(null);
            setDeleteTarget({ id, name: visTitle(card), version: detail.version });
          }, 'opt v-delete-customer', null, { disabled: busy || noteBusy }),
          allTagItems.length > 0 && tagValueNode,
          events.length > 0 && h('details', { className: 'v-last-events' },
            h('summary', null, '最近记录预览'),
            ...events.slice(0, 3).map((ev, i) => h('p', { key: ev.id || i }, crmStamp(ev.at), ' · ', ev.text || '—')))));
      const unifiedQuickBar = editable && h('div', { className: 'v-quick-bar', 'aria-label': '快捷跟进标记与排期' },
        h('div', { className: 'v-quick-row', role: 'group', 'aria-label': '常用跟进标签' },
          h('span', { className: 'sales-label' }, '速记跟进:'),
          ...[...crmQuickNotePresets, ...(noteActions && !blocked ? ['已接通', '未接通'] : [])].map(tag => {
            const active = noteTags.includes(tag);
            const attemptLocked = noteTags.includes('未接通') && ['挖出痛点', '已接通'].includes(tag);
            return h('button', {
              key: tag, type: 'button', className: 'sales-quick-chip', 'aria-pressed': active,
              disabled: noteBusy || attemptLocked,
              onClick: () => {
                const next = crmToggleQuickNoteTag(noteTags, tag);
                setNoteTags(next.tags);
                if (next.clearNextDate) setNoteNextDate('');
              },
            }, tag);
          })),
        noteActions && noteTags.includes('未接通')
          ? caption('未接通只记录拨打尝试，不算首联，不推进阶段，也不安排下次跟进日。')
          : !blocked && h('div', { className: 'v-quick-row', role: 'group', 'aria-label': '顺手排下次跟进日' },
            h('span', { className: 'sales-label' }, '下次跟进:'),
            ...quickFollowDates.map(([label, val]) => h('button', {
              key: label, type: 'button', className: 'sales-quick-chip',
              'aria-pressed': noteNextDate === val, disabled: noteBusy,
              onClick: () => setNoteNextDate(cur => cur === val ? '' : val),
            }, label)),
            h('label', { className: 'sales-quick-chip sales-date-chip', 'data-selected': Boolean(noteNextDate && !quickFollowDates.some(([, v]) => v === noteNextDate)) },
              noteNextDate && !quickFollowDates.some(([, v]) => v === noteNextDate) ? noteNextDate.slice(5) : '自选',
              h('input', {
                type: 'date', min: todayStr, value: noteNextDate, disabled: noteBusy, 'aria-label': '自选下次跟进日',
                onClick: event => { try { event.currentTarget.showPicker?.(); } catch {} },
                onChange: event => setNoteNextDate(event.target.value),
              }))));
      const hasExtraQuickDraft = noteTags.some(t => t !== '未接通') || Boolean(noteNextDate);
      const showQuickDrawer = quickToolsOpen || hasExtraQuickDraft;
      const missSelected = noteTags.includes('未接通');
      const v10QuickControls = editable && h(Fragment, null,
        h('div', { className: 'v-quick-compact', 'aria-label': '快捷操作' },
          noteActions && !blocked && h('button', {
            type: 'button',
            className: 'v-quick-miss',
            'aria-pressed': missSelected,
            disabled: noteBusy,
            title: '仅记录拨打未接通，不推进阶段、不计有效沟通',
            onClick: () => {
              const next = crmToggleQuickNoteTag(noteTags, '未接通');
              setNoteTags(next.tags);
              if (next.clearNextDate) setNoteNextDate('');
            },
          }, visIcon('phone', 14), missSelected ? '已选：未接通' : '未接通'),
          offer('已发资料', 'paper', 'sent'),
          offer('已接通', 'call', 'talked'),
          h('button', {
            type: 'button',
            className: 'v-quick-more-btn push',
            'aria-expanded': showQuickDrawer,
            disabled: noteBusy,
            onClick: () => setQuickToolsOpen(cur => !cur),
          }, showQuickDrawer ? '收起补记与约提醒' : '＋ 补记标签 / 约下次')),
        noteActions && missSelected && !showQuickDrawer &&
          caption('未接通只记录拨打尝试，不算首联，不推进阶段，也不安排下次跟进日。'),
        showQuickDrawer && h(Fragment, null, quick, unifiedQuickBar));
      const gradeReviewHint = factsProfile.profile?.grade?.reviewHint || card.grade?.reviewHint || null;
      const gradeReviewHintButton = gradeReviewHint && factsProfile.profile && gradeReviewHint.evidenceId ?
        h('div',{className:'sales-facts-grade-hint'}, gradeReviewHint.reason, h(ProfileOriginal,{profile:factsProfile.profile,item:gradeReviewHint})) : gradeReviewHint && h('button', {
        type: 'button',
        className: 'sales-facts-grade-hint',
        'aria-label': (gradeReviewHint.label || '建议复核') + (gradeReviewHint.reason ? '：' + gradeReviewHint.reason : '') + '，点开看原文',
        onClick: () => locateFactsEvidence(gradeReviewHint),
      },
      h('span', { className: 'sales-pill', 'data-tone': 'orange' }, gradeReviewHint.label || '建议复核'),
      gradeReviewHint.reason && h('span', null, gradeReviewHint.reason),
      h('span', { style: { color: 'var(--blue)' } }, '看原文 ›'));
      const askGapCallback = canUseCoach && !card.contactRestricted
        ? label => triggerCoachFromContext('请结合现有画像，用自然不生硬的方式向客户了解「' + label + '」，不要像查户口')
        : null;
      const renderProfileSection = (includeLegacySummaryCard = false, compactMissing = false) => {
        if (factsProfile.mode === 'legacy') {
          return h(Fragment, null,
            includeLegacySummaryCard && h(VisualProfile, { data: plan.data, card, onOpen: fact => openPopup({ fact, title: fact.name }) }),
            h(CrmPortraitGrid, {
              id, editable: editable && actions?.portrait !== false, onSaved: () => { void load(); plan.refresh(); onChanged?.(); },
              onAskGap: askGapCallback,
            }));
        }
        return h(CrmFactsProfile, {
          id,
          profileState: factsProfile,
          detail,
          editable,
          canEditPortrait: editable && actions?.portrait !== false,
          compactMissing,
          onRefresh: factsProfile.refresh,
          onProfileUpdated: factsProfile.setProfile,
          onSaved: () => { void load(); plan.refresh(); onChanged?.(); },
          onAskGap: askGapCallback,
          onLocateEvidence: locateFactsEvidence,
        });
      };
      const inspectorHidden = drawer === 'hideR';
      const toggleInspector = () => setDrawer?.(cur => {
        if (typeof window !== 'undefined' && window.innerWidth <= 1160) return cur === 'showR' ? '' : 'showR';
        return cur === 'hideR' ? '' : 'hideR';
      });
      const stageOverview = h(Fragment, null,
        h(VisualStages, { card, reached: plan.data?.reachedStages, onShow: key => openPopup({ title: '阶段与评级', stage: key }) }),
        h('div', { className: 'sales-ctx-strip', 'aria-label': '客户状态速览' },
          contextChip('阶段', crmStages[card.stage] || card.stage, 'stage'),
          contextChip('评级', (crmGrades[card.grade?.grade] || '待评估') + (card.grade?.decayed ? ' · 已降级' : ''), 'grade',
            h(Fragment, null,
              gradeReviewHintButton,
              editable && !card.terminalType && /^[SABC]$/.test(card.grade?.grade || '') && quietButton('确认等级不变', {
                disabled: busy,
                onClick: () => void run(() => write('crm/confirm-grade', {}), '已确认等级').catch(failure => setNotice({ error: true, text: failure.message })),
              }))),
          contextChip('待办分组', (crmBuckets[bucket.bucket] || '—') + ' · ' + (crmReasons[bucket.reason] || bucket.reason || ''), null),
          contextChip('下一步', (card.nextStep?.trim() || '未安排') + (card.stage === 'sleeping'
            ? (card.wakeAt ? ' · 唤醒 ' + card.wakeAt : '')
            : (card.nextFollowAt ? ' · ' + crmDue(card.nextFollowAt) : '')), 'plan'),
          card.terminalReason && contextChip('结案原因', crmEndReasons[card.terminalReason] || crmLegacyEnd[card.terminalReason] || card.terminalReason, null),
          ...crmGradeMarks(card.grade)));
      const defaultStageBasis = {
        won: '已登记确认成交',
        lost: card.terminalReason ? '已结束 · ' + (crmEndReasons[card.terminalReason] || crmLegacyEnd[card.terminalReason] || card.terminalReason) : '客户已结束',
        sleeping: card.wakeAt ? '当前休眠暂缓 · 唤醒日 ' + card.wakeAt : '当前休眠暂缓',
        appointed: '客户原话达到 S 级或已核实预约安排，自动进入预约体验',
        proposal: '客户原话询问价格或课程细节，自动进入方案沟通',
        contacting: '已有沟通材料入档，自动进入跟进中',
        new: '新进线，暂未上传沟通材料',
      };
      const stageSourceLabel = card.stageSource === 'deal' ? '成交确认'
        : card.stageSource === 'manual' ? '人工纠偏'
        : card.stageSource === 'system' ? '系统同步'
        : '自动研判';
      const rawStageBasis = (card.stageBasis && String(card.stageBasis).trim()) || defaultStageBasis[card.stage] || '按最新已核实沟通材料判断';
      const autoStageBasis = rawStageBasis.replace(/[，,]?\s*自动进入[^，。]+$/, '').trim() || rawStageBasis;
      const gradeCode = card.grade?.grade;
      const gradeTone = ({ S: 'gold', A: 'red', B: 'blue' })[gradeCode] || '';
      const gradeLabel = (/^[SABC]$/.test(gradeCode || '') ? gradeCode + ' 级' : '待评估') + (card.grade?.decayed ? ' · 已降级' : '');
      const gradeMarks = crmGradeMarks(card.grade);
      const autoJudgeStrip = h('section', { className: 'v-judge-strip', 'aria-label': 'AI 自动研判状态' },
        h('div', { className: 'v-judge-top' },
          h('div', { className: 'v-judge-main' },
            visPill(crmStages[card.stage] || card.stage || '新客户', card.stage === 'won' ? 'green' : card.stage === 'appointed' ? 'gold' : 'blue'),
            visPill(gradeLabel, gradeTone),
            card.disposition?.status === 'waived' && visPill('无需上传 · ' + (dispositionReasons[card.disposition.reasonCode] || '已确认')),
            card.contactRestricted && visPill('勿扰', 'red')),
          h('span', { className: 'v-judge-src' }, stageSourceLabel)),
        h('p', { className: 'v-judge-basis' }, autoStageBasis),
        gradeReviewHintButton,
        (card.terminalReason || gradeMarks.length > 0) && h('div', { className: 'v-judge-tags' },
          card.terminalReason && visPill('结案：' + (crmEndReasons[card.terminalReason] || crmLegacyEnd[card.terminalReason] || card.terminalReason)),
          ...gradeMarks));
      const hasMeaningfulPlan = Boolean(
        plan.items.length > 0 ||
        plan.data?.items?.some(it => !['done', 'cancel'].includes(it.state)) ||
        plan.canCreate ||
        plan.data?.restriction ||
        plan.error ||
        plan.note
      );
      const suppressIdleArchive = Boolean(v10Ui && (card.uploadState === 'unuploaded' || card.disposition?.status === 'waived'));
      const centerTabs = v10Ui && !inspectorHidden && centerFeed !== 'profile'
        ? [['chat', '聊天与录音'], ['deals', '成交记录'], ['files', '附件']]
        : [['chat', '聊天与录音'], ['profile', '画像与计划'], ['deals', '成交记录'], ['files', '附件']];
      const privateCard = h(PrivateReviewCard, { id, liveEditable, gone, card,
        revision: detail.version + '/' + evidenceRevision });
      const heading = h('div', { className: 'chatTop' },
        h('div', { className: 'line' },
          h('div', { className: 'name' },
            setDrawer && visTool('users', '客户列表', () => setDrawer(cur => cur === 'showL' ? '' : 'showL'), 'mob'),
            h('h1', { className: 'cut', title: displayName }, displayName), visGrade(card),
            !editable ? visPill('只读') : !v10Ui ? (card.contactRestricted ? visPill('勿扰') :
              visPill(crmStages[card.stage] || '跟进中', 'blue')) : h(Fragment, null,
              visPill(crmStages[card.stage] || '跟进中', card.stage === 'won' ? 'green' : card.stage === 'appointed' ? 'gold' : 'blue'),
              card.contactRestricted && visPill('勿扰', 'red'))),
          h('div', { className: 'controls' },
            canUseCoach && !card.contactRestricted && visButton(coachReturn ? '回到军师' : '问 AI 军师', () => triggerCoachFromContext(), v10Ui ? 'plain v-ai-btn' : 'plain blue', 'sparkles'),
            editable && visButton('登记成交', () => { openPopup(null); setEditor({ type: 'deal' }); }, 'plain', 'check'),
            wecomCustomerId(id) && visButton('在职交接', () => setTransferOpen(true), 'plain', 'user'),
            h(CustomerArchive, { key:id, id, revision:detail.version, editable, onSettings:onArchiveSettings, suppressIdleIssue: suppressIdleArchive }),
            v10Ui && setDrawer && visButton(inspectorHidden ? '展开情报' : '情报栏', toggleInspector, 'plain v-dossier-toggle', 'layout-sidebar-right', {
              'aria-expanded': !inspectorHidden,
              title: inspectorHidden ? '展开右侧核心情报归纳' : '收起右侧核心情报归纳',
            }),
            tools)),
        h('div', { className: manualMeta.length ? 'row meta v-manual-meta' : 'row meta' }, ...meta.map((text, i) => h(Fragment, { key: i },
          i > 0 && h('span', null, '·'), h('span', { className: 'cut', title: text }, text)))),
        showDisposition && !revokedWrite && card.id === id && h(CustomerDisposition, {
          key: JSON.stringify([id, personId, wecomAccount, detail.access?.relation, card.dispositionVersion, v2SessionGeneration]),
          detail, onRefresh: load, onRevoked: handleWriteRevocation,
          onWarning: text => setNotice({ error:true, text }),
          onSaved: result => {
            setNotice(null);
            setDetail(current => current && { ...current, customer: { ...current.customer,
              disposition: result.disposition, dispositionVersion: result.version } });
            onChanged?.();
            notifyCustomerUpdated(id);
            void load();
          },
        }),
        !v10Ui && detail.portraitSummary && h('p', { className: 'fine', style: { marginTop: '4px' } }, detail.portraitSummary),
        !v10Ui && stageOverview,
        h('div', { className: 'line' },
          h('div', { className: 'tabs', role: 'tablist', 'aria-label': '客户档案内容切换' },
            ...centerTabs.map(([key, title]) =>
              visButton(title, () => { setCenterFeed(key); setJump(null); }, centerFeed === key ? 'on' : '', null,
                { key, role: 'tab', 'aria-selected': centerFeed === key })))));
      const dossierIsland = v10Ui && h('aside', { className: 'dossier-island col', 'aria-label': '核心情报归纳' },
        h('div', { className: 'dos-head' },
          h('strong', null, '核心情报归纳'),
          h('div', { className: 'row' },
            !editable ? visPill('只读') : card.contactRestricted ? visPill('勿扰', 'red') : visPill('可跟进', 'green'),
            setDrawer && visTool('x', '收起情报栏', () => setDrawer(typeof window !== 'undefined' && window.innerWidth <= 1160 ? '' : 'hideR'), 'plain'))),
        h('div', { className: 'scroll dos-scroll' },
          privateCard,
          autoJudgeStrip,
          centerFeed !== 'profile' && hasMeaningfulPlan && h('section', { className: 'dos-block' },
            h(VisualTasks, { plan, onManage: openPlans, onEvidence: inspectPlanSource,
              onMaterial: item => openPopup({ title: '准备资料', material: item }) })),
          centerFeed !== 'profile' && h('section', { className: 'dos-block dos-facts-block' },
            h('div', { className: 'dos-label' }, h('span', null, h('i', { className: 'dos-dot ai' }), '关键客户事实')),
            renderProfileSection(false, true))));
      const modal = (title, contents) => popup?.recording
        ? h(Modal, { title, variant:'transcript', onClose:()=>openPopup(null) }, contents)
        : h(Modal, { title, variant: popup?.fact ? 'plan-edit' : undefined, onClose: () => openPopup(null) },
        h('div', { className: 'line' }, h('h2', null, title), h(CloseButton, { onClose: () => openPopup(null) })),
        h('div', { className: 'v-pop' }, contents));
      function popupContents() {
        if (!popup) return null;
        if (popup.portrait) return h(Fragment, null,
              renderProfileSection(false),
              h('section', { className: 'sales-soft-card sales-rail-card', 'aria-label': '三层标签管理' },
                h('div', { className: 'sales-toolbar' },
                  h('strong', { style: { fontSize: '12.5px' } }, '三层标签'),
                  editable && quietButton('批量编辑', { disabled: busy, onClick: () => { openPopup(null); setEditor({ type: 'tags' }); } })),
                tagValueNode,
                editable && h(Fragment, null,
                  h('div', { className: 'sales-quick-note-row' },
                    h('input', {
                      type: 'text', value: tagInput, maxLength: 32, placeholder: '添加自定义标签回车…',
                      'aria-label': '快速添加自定义标签', disabled: busy,
                      onChange: event => setTagInput(event.target.value),
                      onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); addInlineCustomTag(); } },
                    }),
                    quietButton('加', { disabled: busy || !tagInput.trim(), onClick: () => addInlineCustomTag() })),
                  tagSuggestions.length > 0 && h('div', { className: 'sales-quick-chips' },
                    ...tagSuggestions.filter(t => !customTags.includes(t)).slice(0, 6).map(t => h('button', {
                      key: t, type: 'button', className: 'sales-quick-chip', disabled: busy,
                      onClick: () => addInlineCustomTag(t),
                    }, '+ ' + t))))),
              null);
        if (popup.stage) return h(Fragment, null, caption('当前阶段 · ' + (crmStages[card.stage] || '待核对')),
          caption('仅依据已记录的轨迹标记曾经进入的阶段。切换阶段需人工确认。'),
          editable && button('编辑阶段', { onClick: () => { openPopup(null); setEditor({ type: 'stage' }); } }));
        if (popup.choose) return h(Fragment, null, ...active.filter(t => popup.choose.includes(t.id)).map(item => {
          const mark = result => () => { openPopup(null); void plan.perform('result', item, result); };
          return h('div', { key: item.id, className: 'card' }, h('b', null, item.title), caption(planTime(item, plan.data.serverNow)),
            h('div', { className: 'row wrap' },
              popup.result === 'talked' && visButton('接通未谈完', mark('partial')),
              visButton(popup.result === 'talked' ? '已完成本次沟通' : popup.title, mark(popup.result), 'primary')));
        }));
        if (popup.material) return h(Fragment, null, h('b', null, popup.material.title),
          popup.material.quote && h('blockquote', { className: 'quote' }, popup.material.quote),
          caption('请核对资料与对方要求。生成提纲和复制都不会记为已发。'),
          canUseCoach && !plan.data?.restriction && visButton('请军师准备提纲', () =>
            triggerCoachFromContext('请根据已核实的沟通记录和知识库，为这项工作列出可核对的资料提纲，不做未经确认的报价：' + popup.material.title), 'primary', 'sparkles'));
        if (popup.recording) return h(CallTranscript, { id, recording:popup.recording, plan, onClose:()=>openPopup(null),
          onRefreshed: () => notifyCustomerMediaUpdated(),
          onAdjust: item => { openPopup(null); plan.edit({ action: item.state === 'review' ? 'accept' : 'edit', item }); } });
        if (popup.fact) return h(WorkbenchFact, { id, fact: popup.fact, data: plan.data, enabled: editable && !plan.locked,
          onFull: () => openPopup({ portrait: true, title: '画像与标签' }), onReload: plan.refresh,
          onSaved: result => {
            openPopup(null); plan.refresh(); void load();
            setNotice({ text: popup.fact.name + '已更新 · ' + (result.profile?.[popup.fact.key] || '待确认') });
          } });
        const event = popup.event;
        return event ? h(Fragment, null,
          caption('最近一条 · ' + crmStamp(event.at) + ' · 该方向共 ' + event.count + ' 条'),
          h('div', { className: 'quote' }, event.excerpt || '录音资料'),
          visButton('定位沟通记录', () => locate(event), 'primary', 'arrow-right'))
          : caption('按发生日展示双向互动。灰点仅表示没有已核实记录，不能据此判定客户未回复。');
      }
      return h(Fragment, null,
        h(VisualConversation, {
          key: id, id, card: chatCard, editable: editable && actions?.quickNote !== false, actions, feed: centerFeed, setFeed: setCenterFeed, heading,
          evidenceRevision, draftStore, shotDrafts, quickShotPicker, onSaved: onMediaSaved, onSubmitNote: saveQuickNote,
          onDraftChange, jump, quickActions: v10Ui ? v10QuickControls : h(Fragment, null, quick, unifiedQuickBar), onTranscript: transcript, hasNoteTags: !!noteTags.length,
          onDraftPlan: plan.canCreate && plan.data?.recognition?.available && !plan.locked
            ? sentence => plan.edit({ action: 'create', sentence }) : null,
          legacyActions: editable && (noteTags.length > 0 || noteNextDate) &&
            visButton([...noteTags, noteNextDate].filter(Boolean).join(' · ') + ' ×', () => { setNoteTags([]); setNoteNextDate(''); }, 'txt'),
        },
            pipelineReceipt && h('div', { className: 'sales-pipeline-receipt', role: 'status' },
              h('span', null, '✓ ' + pipelineReceipt),
              h('div', { className: 'sales-actions', style: { gap: '6px' } },
                canUseCoach && !card.contactRestricted && !plan.data?.restriction && h('button', {
                  type: 'button', className: 'sales-button sales-ai-accept',
                  onClick: () => triggerCoachFromContext(),
                }, glyph('sparkle', 12), '去 AI 军师出回复 →'),
                quietButton('×', { 'aria-label': '关闭提示', onClick: () => setPipelineReceipt('') }))),
            notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),

            ...suggestions.map(suggestion => h('section', { key: suggestion.type, className: 'sales-ai-strip', 'aria-label': 'AI 建议' },
              h('div', { className: 'sales-ai-strip-body' },
                h('div', { className: 'sales-ai-strip-head' },
                  h('span', { className: 'sales-ai-badge' }, glyph('sparkle', 11), 'AI 建议'),
                  h('strong', null, suggestion.type === 'grade' ? '建议转为 ' + suggestion.grade + ' 级' : crmStages[suggestion.type] || '待确认'),
                  suggestion.wakeAt && h('span', { className: 'sales-label' }, '· 建议唤醒日 · ' + suggestion.wakeAt)),
                (suggestion.reason || !suggestion.quote) && h('p', { className: 'sales-ai-strip-reason' }, crmEndReasons[suggestion.reason] || suggestion.reason || '暂无判断依据'),
                suggestion.quote && h('span', { className: 'sales-ai-strip-quote' }, '“' + suggestion.quote + '”'),
                !suggestion.signature && caption('建议缺少签名，暂时无法确认。')),
              editable && h('div', { className: 'sales-ai-strip-ops' },
                button('采纳', { className: 'sales-button sales-ai-accept', disabled: busy || !suggestion.signature, onClick: () => accept(suggestion) }),
                quietButton('忽略', { disabled: busy || !suggestion.signature, onClick: () => dismiss(suggestion) })))),

            blocked && editable && caption(blocked),
            editable && editor && h(Modal, { title: '编辑客户信息', onClose: () => { if (!busy) setEditor(null); } },
              h(CrmEditor, { key: editor.type, type: editor.type, card, suggestion: editor.suggestion, busy,
                onSave: save, onCancel: () => setEditor(null) })),
          centerFeed === 'profile' && h('div', { className: 'v-profile-tab', 'aria-label': '画像与跟进计划' },
            !v10Ui && privateCard,
            h(VisualTasks, { plan, onManage: openPlans, onEvidence: inspectPlanSource,
              onMaterial: item => openPopup({ title: '准备资料', material: item }) }),
            renderProfileSection(true)),
          centerFeed === 'deals' && h(CustomerDealsPanel, {
            id, customerVersion: detail.version, editable, revision: dealsRevision,
            onChanged: () => { void load(); onChanged?.(); },
            onRevoked: failure => handleWriteRevocation(failure, scope.current?.signal),
            onRegisterDeal: () => { openPopup(null); setEditor({ type: 'deal' }); },
          }),
          centerFeed === 'activity' && h('section', { className: 'sales-timeline-block', 'aria-label': '完整跟进动态' },
                h('div', { className: 'sales-toolbar' },
                  h('strong', { style: { fontSize: '13px' } }, '完整跟进时间轴（近 ' + events.length + ' 条）'),
                  quietButton('回到聊天记录', { onClick: () => setCenterFeed('chat') })),
                events.length > 0
                  ? h('ul', { className: 'sales-events' }, ...events.slice(0, 30).map((ev, idx) => {
                    const matchedEv = activityHighlight && ((activityHighlight.id != null && ev.id === activityHighlight.id) || (activityHighlight.at && ev.at === activityHighlight.at));
                    return h('li', { key: ev.id || idx, className: matchedEv ? 'v-match' : undefined },
                      h('span', { className: 'sales-label' }, (crmEventNames[ev.type] || eventLabel[ev.type] || ev.type || '跟进') + ' · ' +
                        timelineActor(ev,card,{id:personId,name:personName}) + ' · ' + crmStamp(ev.at)),
                      h('span', null, ev.text || '—'));
                  }))
                  : caption('暂无跟进动态。'))),
        dossierIsland,
        canDeleteManual && deleteTarget?.id === id && h(ManualCustomerModal, {
          target: deleteTarget, onRefresh: load, onRevoked: handleWriteRevocation,
          onClose: () => setDeleteTarget(null),
          onSaved: result => { setDeleteTarget(null); onDeleted(result); },
        }),
        transferOpen && h(CustomerTransferModal, {
          id, customerName: shortName, canOffer: editable,
          onClose: () => setTransferOpen(false),
          onTransferred: () => { void load(); onChanged?.(); },
        }),
        popup && modal(popup.title, popupContents()),
        focusPanel && h(Modal, { title: '跟进计划', onClose: () => setFocusPanel(false) },
          h('div', { className: 'line' }, h('h2', null, visTitle(card)), h(CloseButton, { onClose: () => setFocusPanel(false) })), plan.panel),
        plan.editor);
    }
