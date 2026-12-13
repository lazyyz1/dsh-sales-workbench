    function StatusBlock() {
      const [status, setStatus] = useState(null);
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [message, setMessage] = useState('');
      async function load(signal) {
        const next = await salesApi('connection-status', null, signal);
        if (signal?.aborted) return;
        if (!next?.wecom && !next?.feishu && !next?.sync) throw new Error('暂未取得服务状态，请重试。');
        setStatus(next);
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
            const sync = await salesApi('connection-status', { action: 'connect' });
            setMessage(sync.errorCode ? '同步未完成，请检查企业微信的连接状态。' : sync.running
              ? '客户同步器已连接。' : sync.reason || '同步器尚未启动，请检查企业微信配置。');
          }
          await load();
        } catch (failure) { setStatus(null); setError(failure.message); }
        finally { setBusy(''); }
      }
      const { wecom, sync, feishu } = status || {};
      const statusRow = (label, detail, tone) => h('div', { className: 'sales-nset-row' },
        h('div', { className: 'sales-nset-meta' },
          h('span', { className: 'sales-nset-label' }, label),
          h('p', { className: 'sales-nset-sub' }, detail)),
        h('div', { className: 'sales-nset-ctrl' },
          h('span', { className: 'sales-nset-status', 'data-tone': tone },
            h('span', { className: 'sales-nset-dot', 'aria-hidden': true }),
            tone === 'green' ? '正常' : tone === 'orange' ? '异常' : status || error ? '未取得' : '读取中')));
      const kvRow = (label, value) => h('div', { className: 'sales-nset-row' },
        h('div', { className: 'sales-nset-meta' }, h('span', { className: 'sales-nset-label' }, label)),
        h('div', { className: 'sales-nset-ctrl' }, h('span', { className: 'sales-nset-val' }, value)));
      const wecomOk = Boolean(wecom?.token && wecom?.permission);
      const syncOk = Boolean(sync?.running);
      const feishuOk = Boolean(feishu && !feishu.failed);
      return h('div', { className: 'sales-set-stack' },
        h('section', { className: 'sales-nset-section', 'aria-label': '服务状态' },
          h('div', { className: 'sales-nset-heading' },
            h('h3', null, '核心服务运行状态'),
            h('div', { className: 'sales-nset-ctrl' },
              button(busy === 'connect' ? '连接中…' : '一键连接', { disabled: Boolean(busy) || !status, onClick: () => void refresh(true) }),
              quietButton(busy === 'refresh' ? '刷新中…' : '刷新状态', { disabled: Boolean(busy), onClick: () => void refresh(false) }))),
          busy && h(ReadStatus,{text:busy==='connect' ? '正在连接服务…' : '正在刷新服务状态…',compact:true}),
          statusRow('企业微信', !wecom ? (status || error ? '未返回这项状态' : '等待读取') : wecomOk
            ? '令牌有效 · 已开通客户联系权限 · ' + wecom.members + ' 名成员' : wecom.message || '未连通',
            !wecom ? '' : wecomOk ? 'green' : 'orange'),
          statusRow('同步器', !sync ? (status || error ? '未返回这项状态' : '等待读取') : syncOk ? (sync.pid ? '运行中 · PID ' + sync.pid : '运行中') +
            (sync.lastPoll ? ' · 最近同步 ' + when(sync.lastPoll) : Number.isInteger(sync.seen) ? ' · 存量 ' + sync.seen + ' 位' : '') : '未运行',
            !sync ? '' : syncOk ? 'green' : 'orange'),
          statusRow('飞书', !feishu ? (status || error ? '未返回这项状态' : '等待读取') : feishu.synced + ' 已同步 / ' + feishu.leads + ' 位客户' +
            (feishu.incremental ? ' · 2 分钟增量同步中' : '') +
            (feishu.failed ? ' · ' + feishu.failed + ' 条异常' : ''),
            !feishu ? '' : feishuOk ? 'green' : 'orange'),
          status && h('details', { className: 'sales-nset-disclosure' }, h('summary', null, '连接明细'),
            h('div', { className: 'sales-nset-disclosure-body' },
              wecom?.corpId && kvRow('企业 ID', wecom.corpId),
              wecom?.ip && kvRow('出口 IP', wecom.ip),
              sync?.baselineDone !== undefined && kvRow('同步基线', sync.baselineDone ? '已建立' : '未建立'),
              Number.isInteger(sync?.pending) && kvRow('待重试客户', sync.pending + ' 位'),
              (sync?.lastScan || sync?.lastPoll) && kvRow('最近扫描', sync.lastScan || when(sync.lastPoll)),
              feishu?.lastWrite && kvRow('最近写入飞书', when(feishu.lastWrite)))),
          error && h('p', { className: 'sales-nset-hint', role: 'alert' }, error),
          message && h('p', { className: 'sales-nset-hint', role: 'status' }, message)),
        status && h('details', { className: 'sales-nset-disclosure', 'aria-label': '同步明细', style: { marginTop: '8px' } },
          h('summary', null, '同步与通知明细'),
          h('div', { className: 'sales-nset-disclosure-body' },
            h(NotificationLedger, { notifications: status.notifications, newFriendGroup: status.newFriendGroup,
              denied: sync?.noContactPermission, analysisCalls: status.analysisCalls, feishu, intake: status.intake }))));
    }
