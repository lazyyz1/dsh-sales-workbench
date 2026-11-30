
    function FeishuConnectionDetails({ feishu }) {
      if (!feishu?.mode) return null;
      const detail = feishu.token;
      return h(Fragment, null,
        caption('飞书模式 · ' + (feishu.mode === 'app' ? '应用直连（app）' : '命令行（cli）')),
        feishu.mode === 'app' && caption('应用令牌 · ' + (detail ? (detail.ok ? '最近获取成功 ' : '最近获取失败 ') +
          when(detail.at) + (detail.message ? ' · ' + detail.message : '') : '尚未获取'), { role: detail?.ok === false ? 'alert' : 'status' }),
        feishu.permissionHints?.map(hint => caption(hint, { key: hint, role: 'alert' })));
    }

    function NotificationLedger({ notifications, newFriendGroup, denied = [], employees, analysisCalls, feishu, intake }) {
      return h(Fragment, null,
        h(FeishuConnectionDetails, { feishu }),
        newFriendGroup?.enabled && caption('新客群提醒已开启 · ' + (newFriendGroup.chatName || '已配置的飞书群') +
          ' · 自 ' + when(newFriendGroup.since) + ' 起已发送 ' + newFriendGroup.sent + ' 条' +
          (newFriendGroup.awaitingReceipt ? ' · 待确认 ' + newFriendGroup.awaitingReceipt + ' 条' : ''), { role: 'status' }),
        analysisCalls && caption('今日统一分析 ' + analysisCalls.calls + ' 次 · 失败 ' + analysisCalls.failures +
          ' 次 · 平均耗时 ' + analysisCalls.averageMs + ' 毫秒'),
        intake && h('details', null, h('summary', null, '新客户 · 飞书主表 ' + intake.uploads.pending +
          ' · 企微回调 ' + intake.callbacks.pending),
          h('ul', null, ...[...intake.uploads.recent, ...intake.callbacks.recent].map((job, index) =>
            h('li', { key: job.customerId || job.type + ':' + index },
              [job.customerId || job.type, '已尝试 ' + job.attempts + ' 次', job.issue, job.next && '下次 ' + when(job.next)]
                .filter(Boolean).join(' · '))))),
        Boolean(denied.length) && h('p', null, '无客户联系权限 · ' + denied.map(row => row.memberId).join('、')),
        Array.isArray(employees) && h('details', { open: true },
          h('summary', null, '每个人的聊天同步情况'),
          employees.length ? h('ul', null, employees.map(row => h('li', { key: row.employeeId },
            h('strong', null, row.name), ' · ' + ({ fresh: '同步正常', waiting: '等待每日定时采集', stale: '今日尚未完成采集',
              'circuit-open': '⚠️ 安全熔断已暂停', 'off-hours': '非工作时段' })[row.freshness],
            ' · 最近成功 ' + (row.lastSuccessAt ? when(row.lastSuccessAt) : '暂无'),
            row.lastReportAt && ' · 本轮上传 ' + row.uploaded + ' 条，待认领 ' + row.pendingClaim + ' 个',
            row.failureReason && ' · 最近异常 ' + when(row.lastFailureAt) + ' ' + row.failureReason)))
            : h('p', null, '还没有同步记录')),
        notifications && h('details', null,
          h('summary', null, '通知 · ' + (notifications.channel === 'wecom' ? '企微' : '飞书') + ' · ' +
            (notifications.enabled ? '已开启' : '没开启，只记录不发出')),
          notifications.recent.length ? h('ul', null, notifications.recent.map(entry =>
            h('li', { key: JSON.stringify([entry.type, entry.lead, entry.batch, entry.recipient]) },
              when(entry.updated) + ' · ' + (entry.channel === 'wecom' ? '企微' : '飞书') + ' · ' + entry.label +
              ' · ' + (entry.recipient || '无收件人') + ' · ' + ({
                pending: '待发送', sent: '已发送', failed: '失败', 'dry-run': '没发（通知没开）', skipped: '已跳过',
              })[entry.status] + (entry.reason ? ' · ' + entry.reason : '') +
              (entry.card_issue ? ' · 卡片更新 ' + entry.card_issue : '')))) : h('p', null, '暂无通知记录')));
    }

    function NotificationSettings({ team, initial }) {
      const [form, setForm] = useState(initial || null);
      const [savedChatId, setSavedChatId] = useState(initial?.chatId || '');
      const [groups, setGroups] = useState(null);
      const [busy, setBusy] = useState(false);
      const [note, setNote] = useState(null);
      const endpoint = team ? teamApi + 'notify-settings' : '/sales/api/config';
      async function call(path, body, signal) {
        const response = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body) } : { signal });
        checkSession(response);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '通知设置暂不可用');
        return result;
      }
      useEffect(() => {
        if (!team) return;
        const controller = new AbortController();
        void call(endpoint, null, controller.signal).then(result => { setForm(result); setSavedChatId(result.chatId); }, error => {
          if (!controller.signal.aborted) setNote({ text: error.message, error: true });
        });
        return () => controller.abort();
      }, [endpoint, team]);
      async function submit(kind, extra) {
        setBusy(true);
        setNote(null);
        try {
          if (kind === 'groups') setGroups((await call(endpoint + '?view=' + (team ? 'groups' : 'notify-groups'))).groups);
          else if (kind === 'test-notify') {
            const result = await call(team ? endpoint : '/sales/api/lead', { action: 'test-notify' });
            setNote({ text: (result.patched ? '演练卡片已发送并变绿' : '演练卡片已发送，原卡更新失败') + ' · ' + result.mentionNote,
              error: !result.patched });
          } else if (kind === 'unmute') {
            const payload = extra || { all: true };
            const result = await call(team ? endpoint : '/sales/api/lead', { action: 'unmute', ...payload });
            setForm(current => current ? { ...current, mutes: result.mutes || { active: [], globalUntil: null } } : current);
            setNote({ text: result.updated > 0 ? '已提前恢复 ' + result.updated + ' 条超时提醒静默，仅对新轮次恢复播报' : '当前没有可恢复的静默规则', error: false });
          } else {
            const { enabled, channel, chatId, dailyChatId, lineChatIds, start, end, minutes1, minutes2, minutes3, followupMinutes1, followupMinutes2,
              collectorMode, dailyCollectAt, catchupMissedDay, firstResponseAlerts, followupResponseAlerts } = form;
            const mode = collectorMode || 'daily_once';
            const collectAt = String(dailyCollectAt || '').trim();
            if (mode === 'daily_once' && !/^([01]\d|2[0-3]):([0-5]\d)$/.test(collectAt)) {
              setNote({ text: '请填写有效的每日抓取时间（例如 18:30）。', error: true });
              return;
            }
            const bot = form.bot || {};
            const fields = {
              enabled, channel, chatId, dailyChatId, start, end, minutes1, minutes2, minutes3, followupMinutes1, followupMinutes2,
              ...(lineChatIds ? { lineChatIds: { b: lineChatIds.b || '', c: lineChatIds.c || '' } } : {}),
              collectorMode: mode,
              dailyCollectAt: collectAt || '18:30',
              catchupMissedDay: catchupMissedDay !== false,
              firstResponseAlerts: Boolean(firstResponseAlerts),
              followupResponseAlerts: Boolean(followupResponseAlerts),
              ...(team && form.bot ? {
                botMode: bot.mode || 'off',
                botAiMode: bot.aiMode || 'rules',
                botOpenId: (bot.botOpenId || '').trim(),
                botAllowDm: Boolean(bot.allowDm),
                botRequireGlobalConfirmation: Boolean(bot.requireGlobalConfirmation),
              } : {}),
            };
            const saved = await call(team ? endpoint : '/sales/api/lead',
              { action: 'save-notify', ...fields });
            setForm(saved);
            setSavedChatId(saved.chatId);
            if (saved.enabled || saved.chatId) {
              const result = await call(team ? endpoint : '/sales/api/lead', { action: team ? 'check' : 'check-notify' });
              setNote({ text: '设置已保存 · 飞书检测：' + result.summary, error: !result.ok });
            } else {
              setNote({ text: '采集与通知设置已保存。', error: false });
            }
          }
        } catch (error) {
          setNote({ text: error.message, error: true });
        } finally { setBusy(false); }
      }
      const edit = (key, value) => setForm(current => ({ ...current, [key]: value }));
      const editBot = (key, value) => setForm(current => ({ ...current, bot: { ...(current?.bot || {}), [key]: value } }));
      const botStateText = {
        off: '未开启',
        discovering: '正在获取飞书长连接地址…',
        connecting: '正在建立飞书长连接…',
        connected: '在线（已连上飞书，可随时在群里 @机器人 下指令）',
        online: '在线（已连上飞书，可随时在群里 @机器人 下指令）',
        listening: '在线（等待飞书 HTTPS 回调）',
        backoff: '连接波动，自动退避重连中',
        circuit_open: '连续异常熔断中，稍后自动探测恢复',
        open: '连续异常熔断中，稍后自动探测恢复',
        blocked_config: '配置待补全（请核对机器人 Open ID、播报群与应用权限）',
        suspended: '已暂停（沙箱或只读模式下不建立真实连接）',
      };
      const muteScopeText = row => row.targetLabel || (row.scope === 'global'
        ? (row.layer === 'team' ? '团队全局静默' : '全公司超时提醒静默')
        : (row.scope === 'owner' ? '指定负责人静默 · ' : '指定客户静默 · ') + row.targetKey);
      const choices = groups || [];
      const field = (key, label, type) => h('label', { key }, label, h('input', { type, value: form[key] ?? '', disabled: busy,
        onChange: event => edit(key, event.target.value) }));
      return h('section', { className: 'sales-section', 'aria-label': '通知设置' },
        h('h3', null, '通知设置'),
        form && h('div', { className: 'sales-form' },
          h('label', null, '通知通道', h('select', { value: form.channel, disabled: busy,
            onChange: event => edit('channel', event.target.value) },
          h('option', { value: 'feishu' }, '飞书'), h('option', { value: 'wecom' }, '企微（可选）'))),
          form.channel === 'feishu' && h(Fragment, null,
            h('label', null, '超时提醒播报群', h('select', { value: form.chatId, disabled: busy,
              onChange: event => edit('chatId', event.target.value) },
            h('option', { value: '' }, '请选择群'),
            form.chatId && !choices.some(row => row.id === form.chatId) && h('option', { value: form.chatId }, '当前配置的群'),
            ...choices.map(group => h('option', { key: group.id, value: group.id }, group.name)))),
            !form.linkConfigured && caption('请配置销售工作台链接。')),
          h('label', null, '日报上传播报群', h('select', { value: form.dailyChatId || '', disabled: busy,
            onChange: event => edit('dailyChatId', event.target.value) },
          h('option', { value: '' }, '不发送'),
          form.dailyChatId && !choices.some(row => row.id === form.dailyChatId) && h('option', { value: form.dailyChatId }, '当前配置的群'),
          ...choices.map(group => h('option', { key: group.id, value: group.id }, group.name)))),
          form.lineChatIds && h('fieldset', { className: 'sales-form', style: { border: '1px solid var(--line)', borderRadius: '10px', padding: '12px 14px', marginTop: '8px' } },
            h('legend', { style: { fontWeight: 600, padding: '0 6px' } }, 'B 端 / C 端分群'),
            ...[['b', 'B 端群'], ['c', 'C 端群']].map(([line, title]) => {
              const value = form.lineChatIds[line] || '';
              return h('label', { key: line }, title, h('select', { value, disabled: busy,
                onChange: event => edit('lineChatIds', { ...form.lineChatIds, [line]: event.target.value }) },
              h('option', { value: '' }, '不单独分群'),
              value && !choices.some(row => row.id === value) && h('option', { value }, '当前配置的群'),
              ...choices.map(group => h('option', { key: group.id, value: group.id }, group.name))));
            }),
            caption('新客提醒和日报按销售所属业务线发到对应的群；业务线在「团队人员」里给每个销售设置。没设业务线的销售，日报仍发上面的日报群。')),
          h('div', { className: 'sales-actions' },
            button('读取飞书群', { onClick: () => void submit('groups'), disabled: busy || !form.feishuConfigured }),
            form.chatId !== form.dailyChatId && (form.chatId || form.dailyChatId) && button('两个播报共用一群', { disabled: busy,
              onClick: () => edit(form.chatId ? 'dailyChatId' : 'chatId', form.chatId || form.dailyChatId) })),
          !form.feishuConfigured && caption('请配置飞书通知应用。'),
          groups?.length === 0 && caption('应用尚未加入可选群。'),
          h('fieldset', { className: 'sales-form', style: { border: '1px solid var(--line)', borderRadius: '10px', padding: '12px 14px', marginTop: '8px' } },
            h('legend', { style: { fontWeight: 600, padding: '0 6px' } }, '企微聊天低频定时采集（防封号）'),
            h('label', null, '采集策略', h('select', { value: form.collectorMode || 'daily_once', disabled: busy,
              onChange: event => edit('collectorMode', event.target.value) },
            h('option', { value: 'daily_once' }, '每天定时抓 1 次 · 抓完即退（推荐，防封号）'),
            h('option', { value: 'realtime' }, '高频实时轮询（旧模式）'))),
            (form.collectorMode || 'daily_once') === 'daily_once' && h(Fragment, null,
              h('div', { className: 'sales-actions' },
                field('dailyCollectAt', '每日定时抓取时间', 'time'),
                quietButton('恢复默认 18:30', { disabled: busy, onClick: () => edit('dailyCollectAt', '18:30') })),
              h('label', null, h('input', { type: 'checkbox', checked: form.catchupMissedDay !== false, disabled: busy,
                onChange: event => edit('catchupMissedDay', event.target.checked) }), '当天关机错过时，次日开机自动补采 1 次')),
            caption('遇到企微版本升级或本机采集拒绝会自动触发安全熔断，并在飞书和老板看板标红告警。')),
          h('label', null, h('input', { type: 'checkbox', checked: form.enabled, disabled: busy,
            onChange: event => edit('enabled', event.target.checked) }), '开启飞书群提醒播报（日报 / 安全熔断 / 通知）'),
          h('label', null, h('input', { type: 'checkbox', checked: Boolean(form.firstResponseAlerts), disabled: busy,
            onChange: event => setForm(current => ({ ...current, firstResponseAlerts: event.target.checked, followupResponseAlerts: event.target.checked })) }),
            '开启实时首响与跟进超时播报（每日抓 1 次模式下建议关闭，避免白天误报）'),
          field('start', '上班时间', 'time'), field('end', '下班时间', 'time'),
          Boolean(form.firstResponseAlerts) && h(Fragment, null,
            ...[1, 2, 3].map(index => field('minutes' + index, '首响第 ' + index + ' 档（分钟）', 'number')),
            ...[1, 2].map(index => field('followupMinutes' + index, '跟进未回复第 ' + index + ' 档（分钟）', 'number'))),
          form.enabledAt && caption('提醒启用时间 ' + when(form.enabledAt)),
          form.deliveryEnabledAt && caption('播报生效时间 ' + when(form.deliveryEnabledAt)),
          team && form.bot && h('fieldset', { className: 'sales-form', style: { border: '1px solid var(--line)', borderRadius: '10px', padding: '12px 14px', marginTop: '8px' } },
            h('legend', { style: { fontWeight: 600, padding: '0 6px' } }, '飞书机器人 AI 对话控制（群内 @机器人）'),
            caption('连接状态：' + (botStateText[form.bot.status?.state] || form.bot.status?.state || '未开启') +
              (form.bot.status?.pendingReplies ? ' · 待发回执 ' + form.bot.status.pendingReplies + ' 条' : '')),
            h('label', null, '接收方式', h('select', { value: form.bot.mode || 'off', disabled: busy,
              onChange: event => editBot('mode', event.target.value) },
            h('option', { value: 'off' }, '关闭'),
            h('option', { value: 'ws' }, '飞书长连接（推荐 · 本机与云端通用）'),
            h('option', { value: 'callback' }, 'HTTPS 事件回调（云端反代）'))),
            h('label', null, '自然语言理解', h('select', { value: form.bot.aiMode || 'rules', disabled: busy,
              onChange: event => editBot('aiMode', event.target.value) },
            h('option', { value: 'deepseek' }, 'DeepSeek AI 理解 + 快路径（推荐）'),
            h('option', { value: 'rules' }, '仅固定指令与快路径（0 模型额度）'),
            h('option', { value: 'off' }, '关闭语义解析'))),
            h('label', null, '机器人 Open ID', h('input', { type: 'text', placeholder: '例如 ou_xxxxxxxx（用于识别群里 @机器人）',
              value: form.bot.botOpenId || '', disabled: busy, onChange: event => editBot('botOpenId', event.target.value) })),
            h('label', null, h('input', { type: 'checkbox', checked: Boolean(form.bot.allowDm), disabled: busy,
              onChange: event => editBot('allowDm', event.target.checked) }), '允许员工私聊机器人查数或确认回复'),
            h('label', null, h('input', { type: 'checkbox', checked: Boolean(form.bot.requireGlobalConfirmation), disabled: busy,
              onChange: event => editBot('requireGlobalConfirmation', event.target.checked) }), '全局静默需要二次回复确认码（严格模式）'),
            caption('启用前请在飞书开放平台开通 im:message.group_at_msg:readonly 权限，并在「事件与回调」启用长连接订阅 im.message.receive_v1。')),
          team && form.mutes && h('div', { style: { border: '1px solid var(--line)', borderRadius: '10px', padding: '12px 14px', marginTop: '8px', display: 'grid', gap: '8px' } },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
              h('strong', null, '当前超时提醒静默状态（' + (form.mutes.active?.length || 0) + ' 条生效）'),
              form.mutes.active?.length > 0 && button('一键全部恢复', { disabled: busy, onClick: () => void submit('unmute', { all: true }) })),
            form.mutes.active?.length > 0
              ? h('ul', { className: 'sales-items', style: { margin: 0 } }, ...form.mutes.active.map(row =>
                h('li', { key: [row.layer, row.scope, row.targetKey].join(':'), className: 'sales-list-line' },
                  h('span', null, muteScopeText(row) + ' · 自动恢复于 ' + when(row.mutedUntil)),
                  quietButton('恢复', { disabled: busy, onClick: () => void submit('unmute', {
                    layer: row.layer, scope: row.scope, targetKey: row.targetKey, revision: row.revision,
                  }) }))))
              : caption('当前无静默规则，超时提醒按上方工作时段正常播报。')),
          h('div', { className: 'sales-actions' },
            button('保存并检测', { onClick: () => void submit('save'), disabled: busy }),
            button('发一条演练卡片到群', { onClick: () => void submit('test-notify'),
              disabled: busy || !form.chatId || form.chatId !== savedChatId || !form.feishuConfigured }))),
        note && caption(note.text, { role: note.error ? 'alert' : 'status' }));
    }

    function collectorChoices(devices, choice = '') {
      const online = devices.filter(row => !['offline', 'revoked'].includes(row.state));
      const chosen = online.find(row => row.id === choice) ||
        online.find(row => row.id === currentCollectorDevice()) || (online.length === 1 ? online[0] : null);
      return { online, chosen };
    }

    async function syncCollectorDevice(id, signal, onProgress) {
      const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(185000)]);
      try {
        const result = await collectorRequest({ action: 'request-sync', id }, requestSignal);
        let receipt = result.manualCollection;
        while (['queued', 'running'].includes(receipt.status)) {
          onProgress(receipt.status === 'running' ? '同步助手正在读取聊天。' : '已发出请求，等这台电脑的同步助手响应。');
          await new Promise(resolve => window.setTimeout(resolve, 2000));
          requestSignal.throwIfAborted();
          const status = await collectorRequest(null, requestSignal);
          const device = status.devices.find(row => row.id === id);
          if (!device || device.state === 'revoked') throw new Error('这台电脑已解除配对。');
          if (device.manualCollection?.id !== receipt.id) throw new Error('同步请求变了，请重试。');
          receipt = device.manualCollection;
        }
        if (receipt.status !== 'done') throw new Error(receipt.message || '同步没完成，请重试。');
        return (receipt.uploaded ? '已同步 ' + receipt.uploaded + ' 条新增消息。' : '同步完成，没有新消息。') +
          (receipt.pendingClaim ? '有 ' + receipt.pendingClaim + ' 段会话待认领。' : '');
      } catch (error) {
        if (requestSignal.reason?.name === 'TimeoutError') throw new Error('等太久没回应，请稍后再试。');
        throw error;
      }
    }

    function CollectorManualSync() {
      const [devices, setDevices] = useState(null);
      const [choice, setChoice] = useState('');
      const [sending, setSending] = useState(false);
      const [message, setMessage] = useState('');
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      const running = useRef(null);
      const { online, chosen } = collectorChoices(devices || [], choice);
      useEffect(() => {
        const controller = new AbortController();
        async function refresh() {
          try {
            const result = await collectorRequest(null, controller.signal);
            if (!controller.signal.aborted) {
              setDevices(result.devices);
              setError('');
            }
          } catch (failure) {
            if (!controller.signal.aborted) setError(failure.message);
          }
        }
        void refresh();
        return () => controller.abort();
      }, [revision]);
      useEffect(() => () => running.current?.abort(), []);

      async function synchronize() {
        const controller = new AbortController();
        running.current = controller;
        setSending(true);
        setMessage('');
        setError('');
        try {
          const result = await syncCollectorDevice(chosen.id, controller.signal, setMessage);
          if (!controller.signal.aborted) setMessage(result);
        } catch (failure) {
          if (!controller.signal.aborted) setError(failure.message);
        } finally {
          if (!controller.signal.aborted) setSending(false);
          running.current = null;
        }
      }

      return h('section', { 'aria-label': '同步这台电脑的企微' },
        h('h3', null, '同步这台电脑的企微'),
        online.length > 1 ? h('label', null, '选择电脑 ',
          h('select', { value: chosen?.id || '', disabled: sending, onChange: event => setChoice(event.target.value) },
            h('option', { value: '' }, '请选择'),
            ...online.map(row => h('option', { key: row.id, value: row.id }, row.name + (row.lastReportAt ? ' · ' + when(row.lastReportAt) : '')))))
          : chosen && caption('将从「' + chosen.name + '」采集。'),
        h('div', { className: 'sales-actions' },
          button(sending ? '同步中…' : '同步这台电脑的企微', { disabled: !chosen || sending, onClick: () => void synchronize() }),
          quietButton('刷新设备状态', { disabled: sending, onClick: () => setRevision(value => value + 1) })),
        error ? caption(error, { role: 'alert' }) : caption(message || (devices && !online.length
          ? '没有在线的同步助手。请在员工电脑上打开同步助手，再刷新。' : ''), { role: 'status' }));
    }

    // 「电脑与同步」上半部分：登录状态、打开企微、检查公司连接、手动同步一次。
    // 调试数据（调用次数、耗时）、查聊天入库这些开发工具已经去掉；通知设置只在「连接 → 消息提醒」里改。
    function SalesSetupPanel({ data, busy, feedback, onRefresh }) {
      const [connectionMessage, setConnectionMessage] = useState('');
      const [archiveMessage, setArchiveMessage] = useState('');
      const [checking, setChecking] = useState(false);
      async function readSetupStatus(path, failure) {
        const response = await fetch(teamApi + path);
        checkSession(response);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || failure);
        return result;
      }
      async function checkConnection() {
        setConnectionMessage('');
        setArchiveMessage('');
        setChecking(true);
        try {
          const [company, archive] = await Promise.allSettled([
            readSetupStatus('wecom-connection', '暂时连不上公司企微。'),
            readSetupStatus('chat?view=archive-status', '暂时读不到聊天记录。'),
          ]);
          setConnectionMessage(company.status === 'fulfilled'
            ? company.value.memberReady ? '公司企微正常，能读到你名下 ' + company.value.contactCount + ' 位客户。'
              : '公司企微正常，但你的账号还没有「客户联系」权限，请找管理员开通。'
            : company.reason.message);
          setArchiveMessage(archive.status === 'rejected' ? '暂时读不到聊天记录。' : !archive.value.readable ? '还没有同步过来的聊天。'
            : archive.value.messageCount ? '已同步 ' + archive.value.linkedCustomers + ' 位客户、' + archive.value.messageCount + ' 条消息。'
            : '还没有你名下客户的聊天。');
        } finally { setChecking(false); }
      }
      const row = (title, note, control) => h('div', { className: 'sales-set-row' },
        h('span', null, h('span', null, title), note && h('small', null, note)), control);
      return h('div', { className: 'sales-set-stack' },
        h('section', { className: 'sales-set-card', 'aria-label': '登录和连接' }, h('h3', null, '登录和连接'),
          row('飞书', (data.person.feishuBound ? '已登录 · ' : '已进入工作台 · ') + data.person.name, pill('正常', 'green')),
          row('本机企业微信', '用你自己的工作企微账号登录。', h('a', { href: 'wxwork://', className: 'sales-button' }, '打开企业微信')),
          row('公司企微和聊天', connectionMessage || archiveMessage ? [connectionMessage, archiveMessage].filter(Boolean).join(' ') : '检查能不能读到你的客户和聊天。',
            button(checking ? '正在检查…' : '检查一下', { disabled: checking, onClick: () => void checkConnection() })),
          row('客户列表', '企微里刚加的客户没出现时，刷新一下。', button(busy ? '正在刷新…' : '刷新客户', { disabled: busy, onClick: onRefresh }))),
        h('section', { className: 'sales-set-card' }, h(CollectorManualSync)),
        feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status' }));
    }
