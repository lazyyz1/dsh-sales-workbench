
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
        intake && h('details', null, h('summary', null, '进线队列 · 飞书主表 ' + intake.uploads.pending +
          ' · 企微回调 ' + intake.callbacks.pending),
          h('ul', null, ...[...intake.uploads.recent, ...intake.callbacks.recent].map((job, index) =>
            h('li', { key: job.customerId || job.type + ':' + index },
              [job.customerId || job.type, '已尝试 ' + job.attempts + ' 次', job.issue, job.next && '下次 ' + when(job.next)]
                .filter(Boolean).join(' · '))))),
        Boolean(denied.length) && h('p', null, '无客户联系权限 · ' + denied.map(row => row.memberId).join('、')),
        Array.isArray(employees) && h('details', { open: true },
          h('summary', null, '员工采集新鲜度'),
          employees.length ? h('ul', null, employees.map(row => h('li', { key: row.employeeId },
            h('strong', null, row.name), ' · ' + ({ fresh: '采集正常', waiting: '等待本时段首次成功', stale: '超过两小时未成功',
              'off-hours': '非工作时段' })[row.freshness],
            ' · 最近成功 ' + (row.lastSuccessAt ? when(row.lastSuccessAt) : '暂无'),
            row.lastReportAt && ' · 本轮上传 ' + row.uploaded + ' 条，待认领 ' + row.pendingClaim + ' 个',
            row.failureReason && ' · 最近失败 ' + when(row.lastFailureAt) + ' ' + row.failureReason)))
            : h('p', null, '暂无员工采集状态')),
        notifications && h('details', null,
          h('summary', null, '通知 · ' + (notifications.channel === 'wecom' ? '企微' : '飞书') + ' · ' +
            (notifications.enabled ? '已开启' : '演练模式')),
          notifications.recent.length ? h('ul', null, notifications.recent.map(entry =>
            h('li', { key: JSON.stringify([entry.type, entry.lead, entry.batch, entry.recipient]) },
              when(entry.updated) + ' · ' + (entry.channel === 'wecom' ? '企微' : '飞书') + ' · ' + entry.label +
              ' · ' + (entry.recipient || '无收件人') + ' · ' + ({
                pending: '待发送', sent: '已发送', failed: '失败', 'dry-run': '演练', skipped: '已跳过',
              })[entry.status] + (entry.reason ? ' · ' + entry.reason : '') +
              (entry.card_issue ? ' · 卡片更新 ' + entry.card_issue : '')))) : h('p', null, '暂无通知记录')));
    }

    function NotificationSettings({ team, initial }) {
      const [form, setForm] = useState(initial || null);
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
        void call(endpoint, null, controller.signal).then(setForm, error => {
          if (!controller.signal.aborted) setNote({ text: error.message, error: true });
        });
        return () => controller.abort();
      }, [endpoint, team]);
      async function submit(kind) {
        setBusy(true);
        setNote(null);
        try {
          if (kind === 'groups') setGroups((await call(endpoint + '?view=' + (team ? 'groups' : 'notify-groups'))).groups);
          else {
            const saved = await call(team ? endpoint : '/sales/api/lead',
              { action: 'save-notify', enabled: form.enabled, channel: form.channel, chatId: form.chatId });
            setForm(saved);
            setNote({ text: saved.enabled ? '正式发送已开启' : '演练模式已保存' });
          }
        } catch (error) {
          setNote({ text: error.message, error: true });
        } finally { setBusy(false); }
      }
      const edit = (key, value) => setForm(current => ({ ...current, [key]: value }));
      const choices = groups || [];
      return h('section', { className: 'sales-section', 'aria-label': '通知设置' },
        h('h3', null, '通知设置'),
        form && h('div', { className: 'sales-form' },
          h('label', null, '通知通道', h('select', { value: form.channel, disabled: busy,
            onChange: event => edit('channel', event.target.value) },
          h('option', { value: 'feishu' }, '飞书'), h('option', { value: 'wecom' }, '企微（可选）'))),
          form.channel === 'feishu' && h(Fragment, null,
            h('label', null, '销售首响播报群', h('select', { value: form.chatId, disabled: busy,
              onChange: event => edit('chatId', event.target.value) },
            h('option', { value: '' }, '请选择群'),
            form.chatId && !choices.some(row => row.id === form.chatId) && h('option', { value: form.chatId }, '当前配置的群'),
            ...choices.map(group => h('option', { key: group.id, value: group.id }, group.name)))),
            button('选择群', { onClick: () => void submit('groups'), disabled: busy || !form.feishuConfigured }),
            !form.feishuConfigured && caption('请配置飞书通知应用。'),
            !form.linkConfigured && caption('请配置销售工作台链接。'),
            groups?.length === 0 && caption('应用尚未加入可选群。')),
          h('label', null, h('input', { type: 'checkbox', checked: form.enabled, disabled: busy,
            onChange: event => edit('enabled', event.target.checked) }), '开启正式发送'),
          caption('工作时段 ' + form.hours + ' · 首响梯度 0 / ' + form.stages.join(' / ') + ' 分钟'),
          form.enabledAt && caption('首响统计启用时间 ' + when(form.enabledAt)),
          button('保存通知设置', { onClick: () => void submit('save'), disabled: busy })),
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
          onProgress(receipt.status === 'running' ? '采集助手正在读取和同步。' : '已发出请求，等待这台电脑的采集助手。');
          await new Promise(resolve => window.setTimeout(resolve, 2000));
          requestSignal.throwIfAborted();
          const status = await collectorRequest(null, requestSignal);
          const device = status.devices.find(row => row.id === id);
          if (!device || device.state === 'revoked') throw new Error('采集设备已解除配对。');
          if (device.manualCollection?.id !== receipt.id) throw new Error('采集请求已变化，请重试。');
          receipt = device.manualCollection;
        }
        if (receipt.status !== 'done') throw new Error(receipt.message || '采集未完成，请重试。');
        return (receipt.uploaded ? '已采集并同步 ' + receipt.uploaded + ' 条新增消息。' : '采集和同步已完成，本次没有新增消息。') +
          (receipt.pendingClaim ? '有 ' + receipt.pendingClaim + ' 段会话待认领。' : '');
      } catch (error) {
        if (requestSignal.reason?.name === 'TimeoutError') throw new Error('等待采集回执超时，请稍后重试。');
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

      return h('section', { 'aria-label': '采集本机企微' },
        h('h3', null, '采集本机企微'),
        online.length > 1 ? h('label', null, '选择电脑 ',
          h('select', { value: chosen?.id || '', disabled: sending, onChange: event => setChoice(event.target.value) },
            h('option', { value: '' }, '请选择'),
            ...online.map(row => h('option', { key: row.id, value: row.id }, row.name + (row.lastReportAt ? ' · ' + when(row.lastReportAt) : '')))))
          : chosen && caption('将从「' + chosen.name + '」采集。'),
        h('div', { className: 'sales-actions' },
          button(sending ? '采集中…' : '采集本机企微', { disabled: !chosen || sending, onClick: () => void synchronize() }),
          quietButton('刷新设备状态', { disabled: sending, onClick: () => setRevision(value => value + 1) })),
        error ? caption(error, { role: 'alert' }) : caption(message || (devices && !online.length
          ? '暂无在线的采集助手。请在员工电脑打开采集助手后刷新。' : ''), { role: 'status' }));
    }

    function SalesSetupPanel({ data, busy, feedback, onRefresh, onOpenChat, onClose }) {
      const contacts = (data.leads || []).filter(item => item.wecom);
      const [connectionMessage, setConnectionMessage] = useState('');
      const [archiveMessage, setArchiveMessage] = useState('');
      const [checkingConnection, setCheckingConnection] = useState(false);
      const [selected, setSelected] = useState('');
      const [archiveStatus, setArchiveStatus] = useState('');
      const [ledger, setLedger] = useState(null);
      const [ledgerError, setLedgerError] = useState('');
      const showLedger = data.person.role === 'owner';
      async function readLedger(signal) {
        try {
          const response = await fetch(teamApi + 'notification-status', { signal });
          checkSession(response);
          const value = await response.json();
          if (!response.ok) throw new Error(value.error || '读不到通知台账');
          setLedger(value);
          setLedgerError('');
        } catch (error) {
          if (!signal?.aborted) setLedgerError(error.message);
        }
      }
      useEffect(() => {
        if (!showLedger) return;
        const controller = new AbortController();
        void readLedger(controller.signal);
        return () => controller.abort();
      }, [showLedger]);
      const leadId = contacts.some(item => item.id === selected) ? selected : contacts[0]?.id || '';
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
        setCheckingConnection(true);
        try {
          const [company, archive] = await Promise.allSettled([
            readSetupStatus('wecom-connection', '暂时连不上公司企微。'),
            readSetupStatus('chat?view=archive-status', '暂时读不到后端归档。'),
          ]);
          if (company.status === 'fulfilled') {
            setConnectionMessage(company.value.memberReady
              ? '公司企微已连通，可读取你名下的 ' + company.value.contactCount + ' 位客户。'
              : '公司企微已连通，当前飞书账号还没关联到有客户联系权限的企微成员。');
          } else {
            setConnectionMessage(company.reason.message);
          }
          if (archive.status === 'rejected') {
            setArchiveMessage('暂时读不到后端归档。');
          } else if (!archive.value.readable) {
            setArchiveMessage('后端还没有可读的企微归档。');
          } else {
            const { linkedCustomers, messageCount } = archive.value;
            setArchiveMessage(messageCount
              ? '已从 3083 后端读取 ' + linkedCustomers + ' 位客户的 ' + messageCount + ' 条消息。'
              : '后端归档可读，你名下还没有已关联的聊天。');
          }
        } finally { setCheckingConnection(false); }
      }
      async function checkChat() {
        setArchiveStatus('正在检查…');
        try {
          const response = await fetch(teamApi + 'chat?' + new URLSearchParams({ lead: leadId }));
          checkSession(response);
          const result = await response.json();
          if (!response.ok || result.active?.id !== leadId) throw new Error(result.error || '暂时读不到这张客户卡。');
          const { count, lastAt } = result.active;
          setArchiveStatus(count ? '已入库 ' + count + ' 条消息' +
            (lastAt ? '，最后一条 ' + new Date(lastAt).toLocaleString() : '') + '。' :
            '这张卡还没有已关联的聊天，请等待后端采集。');
        } catch (error) { setArchiveStatus(error.message); }
      }
      return h('section', { className: 'sales-daily', 'aria-label': '接入检查' },
        h('div', { className: 'sales-sync-head' }, h('h2', null, '接入检查'),
          h('div', { className: 'sales-actions' },
            button(busy ? '正在刷新…' : '刷新客户', { disabled: busy, onClick: onRefresh }),
            button('进入工作台', { className: 'sales-button sales-primary', onClick: onClose }))),
        h('div', { className: 'sales-knowledge-grid' },
          h('section', null, h('h3', null, '飞书登录'),
            caption((data.person.feishuBound ? '已绑定飞书 · ' : '已登录工作台 · ') + data.person.name)),
          h('section', null, h('h3', null, '1. 登录本机企业微信'),
            h('a', { href: 'wxwork://', className: 'sales-button' }, '打开企业微信'),
            caption('使用已绑定的工作企微账号。')),
          h('section', null, h('h3', null, '2. 检测公司连接'),
            button(checkingConnection ? '正在检测…' : '我已登录，检测连接', { disabled: checkingConnection, onClick: () => void checkConnection() }),
            connectionMessage && caption(connectionMessage, { role: 'status' })),
          h(CollectorManualSync),
          h('section', null, h('h3', null, '查看已同步聊天'),
            archiveMessage && caption(archiveMessage, { role: 'status' }),
            caption(contacts.length ? '已接入 ' + contacts.length + ' 位企微客户。请选择一位检查聊天。' : '当前账号暂无企微客户。'),
            leadId && h('label', null, '客户 ',
              h('select', { value: leadId, disabled: archiveStatus === '正在检查…', onChange: event => {
                setSelected(event.target.value);
                setArchiveStatus('');
              } }, ...contacts.map(item => h('option', { key: item.id, value: item.id }, item.name)))),
            leadId && h('div', { className: 'sales-actions' },
              button('检查已入库聊天', { onClick: () => void checkChat(), disabled: archiveStatus === '正在检查…' }),
              button('打开聊单分析', { onClick: () => onOpenChat(leadId) })),
            archiveStatus && caption(archiveStatus, { role: 'status' })),
          showLedger && h('section', null,
            h(NotificationLedger, { notifications: ledger?.notifications, newFriendGroup: ledger?.newFriendGroup, denied: ledger?.noContactPermission,
              employees: ledger?.collectionEmployees, analysisCalls: ledger?.analysisCalls, feishu: ledger?.feishu, intake: ledger?.intake }),
            ledgerError && caption(ledgerError, { role: 'alert' }),
            button('刷新通知状态', { onClick: () => void readLedger() })),
          data.peopleAdmin && h(NotificationSettings, { team: true })),
        feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status' }));
    }
