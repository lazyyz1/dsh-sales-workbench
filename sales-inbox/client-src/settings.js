    function StatusBlock() {
      const [status, setStatus] = useState(null);
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [message, setMessage] = useState('');
      async function load(signal) {
        const next = await salesApi('connection-status', null, signal);
        if (!signal?.aborted) setStatus(next);
      }
      useEffect(() => {
        const controller = new AbortController();
        load(controller.signal).catch(failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
      }, []);
      async function refresh(connect) {
        setBusy(connect ? 'connect' : 'refresh');
        setError('');
        setMessage('');
        try {
          if (connect) {
            if (status?.archive && !status.archive.disabled && window.parent !== window &&
                new URLSearchParams(window.location.search).get('desktop') === '1') {
              // 本机归档修复沿用 Harness 主机管理接口，不通过团队网关转发。
              const response = await fetch('/sales/api/lead', { method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ action: 'repair' }) });
              const result = await response.json();
              if (!response.ok) throw new Error(result.error || '本机连接失败');
              setMessage((result.repair?.steps || []).map(step => step.text).join(' · '));
            } else {
              const sync = await salesApi('connection-status', { action: 'connect' });
              setMessage(sync.errorCode ? '同步未完成，请检查企业微信的连接状态。' : sync.running
                ? '客户同步器已连接。' : sync.reason || '同步器尚未启动，请检查企业微信配置。');
            }
          }
          await load();
        } catch (failure) { setError(failure.message); }
        finally { setBusy(''); }
      }
      const { wecom, archive, sync, feishu } = status || {};
      const row = (label, value) => h('div', { className: 'sales-set-row' }, h('strong', null, label), h('span', null, value));
      return h('div', { className: 'sales-set-stack' },
        h('section', { className: 'sales-set-card', 'aria-label': '服务状态' },
          row('企业微信', !wecom ? '等待读取' : wecom.token && wecom.permission
            ? '令牌有效 · 已开通客户联系权限 · ' + wecom.members + ' 名成员' : wecom.message || '未连通'),
          row('归档器', !archive ? '等待读取' : archive.disabled ? '由员工电脑同步' : archive.online
            ? archive.conversations + ' 个会话 · ' + archive.messages + ' 条消息' : '未运行'),
          row('同步器', !sync ? '等待读取' : sync.running ? (sync.pid ? '运行中 · PID ' + sync.pid : '运行中') +
            (sync.lastPoll ? ' · 最近同步 ' + when(sync.lastPoll) : Number.isInteger(sync.seen) ? ' · 存量 ' + sync.seen + ' 位' : '') : '未运行'),
          row('飞书', !feishu ? '等待读取' : feishu.synced + ' 已同步 / ' + feishu.leads + ' 位客户' +
            (feishu.failed ? ' · ' + feishu.failed + ' 条异常' : '')),
          status && h('details', null, h('summary', null, '连接明细'),
            wecom?.corpId && row('企业 ID', wecom.corpId),
            wecom?.ip && row('出口 IP', wecom.ip),
            archive?.version && row('归档器版本', archive.version),
            archive?.lastAt && row('最近归档', when(archive.lastAt)),
            sync?.baselineDone !== undefined && row('同步基线', sync.baselineDone ? '已建立' : '未建立'),
            Number.isInteger(sync?.pending) && row('待重试客户', sync.pending + ' 位'),
            (sync?.lastScan || sync?.lastPoll) && row('最近扫描', sync.lastScan || when(sync.lastPoll)),
            feishu?.lastWrite && row('最近写入飞书', when(feishu.lastWrite))),
          h('div', { className: 'sales-actions' },
            button(busy === 'connect' ? '连接中…' : '一键连接', { disabled: Boolean(busy) || !status, onClick: () => void refresh(true) }),
            quietButton(busy === 'refresh' ? '刷新中…' : '刷新状态', { disabled: Boolean(busy), onClick: () => void refresh(false) })),
          error && caption(error, { role: 'alert' }), message && caption(message, { role: 'status' })),
        status && h('section', { className: 'sales-set-card', 'aria-label': '同步明细' },
          h(NotificationLedger, { notifications: status.notifications, newFriendGroup: status.newFriendGroup,
            denied: sync?.noContactPermission, employees: status.collectionEmployees, analysisCalls: status.analysisCalls, feishu, intake: status.intake })));
    }
