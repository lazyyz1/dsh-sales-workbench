
    async function collectorRequest(body, signal) {
      const response = await fetch(teamApi + 'collector', body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
      } : { signal });
      checkSession(response);
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) throw new Error(result?.error || '暂时无法读取同步助手回执，请刷新重试。');
      return result;
    }

    const batchStateLabels = { collecting: '采集中', organising: '整理中', 'ready-for-review': '待验收', done: '已完成', 'accepted-with-exceptions': '已接受例外' };
    function BackfillCard({ batch, onClaims, onDevices }) {
      const [, month, day] = (batch.cutoffDate || '').split('-');
      return h('article', { className: 'sales-set-device' },
        h('strong', null, batch.legacy ? '首次同步已完成' : '首次整理进度：已采 ' + batch.collected + '/' + batch.total + ' · 待认领 ' + batch.pending +
          ' · 已评级 ' + batch.graded + ' · 已建档 ' + batch.published),
        h('p', null, [batchStateLabels[batch.state], day && '历史截至 ' + Number(month) + '月' + Number(day) + '日', batch.reason, batch.state === 'collecting' && '请保持企微登录'].filter(Boolean).join(' · ')),
        onClaims && batch.pending > 0 && quietButton('认领会话', { onClick: onClaims }),
        onDevices && quietButton('查看配对电脑', { onClick: onDevices }));
    }

    function batchCustomer(row) {
      const labels = { grade: '评级', portrait: '画像', table: '总表', followup: '一户一档' };
      const status = { done: '已完成', skipped: '已跳过', retry: '待重试', blocked: '待核对', 'waiting-model': '等待模型' };
      return h('p', { key: row.id }, row.name + ' · ' + row.label,
        ...Object.entries(row.steps).map(([stage, step]) => h('small', { key: stage },
          ' · ' + labels[stage] + '：' + (step.reason || status[step.status]))));
    }
    function FirstImportReport({ report }) {
      const { totals, pipeline } = report;
      return h('section', { className: 'sales-set-device' }, h('h4', null, '首次导入完成报告'),
        caption('历史截至 ' + report.cutoffDate + ' · ' + report.deviceName),
        h('p', null, '共 ' + totals.total + ' 位客户 · 有回复 ' + totals.collected + ' · 无回复 ' + totals.silent +
          ' · 本机无会话 ' + totals.absent + ' · 待认领 ' + totals.claim + ' · 已转接 ' + totals.transferred + ' · 无权读取 ' + totals.denied),
        h('div', { className: 'sales-actions' }, ...Object.entries(report.grades).map(([grade, count]) =>
          h('span', { key: grade }, pill(grade + ' ' + count, grade === 'S' || grade === 'A' ? 'blue' : 'gray')))),
        h('p', null, '已评级 ' + pipeline.graded + ' · 画像完成 ' + pipeline.portraitDone + ' · 飞书总表已写 ' + pipeline.tableWritten +
          ' · 一户一档已同步 ' + pipeline.followupSynced + '、跳过 ' + pipeline.followupSkipped),
        h('details', null, h('summary', null, 'S/A 重点客户（' + report.keyCustomers.length + '）'),
          ...report.keyCustomers.map(row => h('p', { key: row.id }, [row.grade + ' 级', row.name, row.source, row.reason].filter(Boolean).join(' · ')))),
        h('details', null, h('summary', null, '异常明细（' + pipeline.exceptionsCount + '）'),
          ...report.exceptions.map(row => h('p', { key: row.id }, row.name + ' · ' + row.reason))));
    }
    function TeamBackfill() {
      const [rows, setRows] = useState([]);
      const [waiting, setWaiting] = useState([]);
      const [issue, setIssue] = useState('');
      const [accepting, setAccepting] = useState('');
      const [busy, setBusy] = useState(false);
      async function refresh() {
        const result = await salesApi('first-backfill-team');
        setRows(result.batches); setWaiting(result.waiting || []);
      }
      useEffect(() => {
        const load = () => refresh().catch(error => setIssue(error.message));
        void load();
        const timer = window.setInterval(load, 15000);
        return () => window.clearInterval(timer);
      }, []);
      async function act(batch, action) {
        setBusy(true);
        try {
          await salesApi('first-backfill-team', { action, id: batch.id, generation: batch.generation, person: batch.person });
          setAccepting(''); setIssue(''); await refresh();
        } catch (error) { setIssue(error.message); }
        finally { setBusy(false); }
      }
      return h('section', { className: 'sales-set-stack' }, h('h3', null, '团队首次整理'),
        !rows.length && !waiting.length && caption('暂无首次整理批次'),
        ...waiting.map(row => h('p', { key: row.person }, row.name + ' · ' + row.reason,
          row.installed && button('发起首次导入', { disabled: busy, onClick: () => void act(row, 'start') }))), issue && caption(issue, { role: 'alert' }),
        ...rows.map(batch => h('article', { key: batch.id }, h('h4', null, batch.name),
          h(BackfillCard, { batch }),
          batch.report && h(FirstImportReport, { report: batch.report }),
          batch.installed && (batch.legacy || ['done', 'accepted-with-exceptions'].includes(batch.state)) &&
            quietButton('重新发起首次导入', { disabled: busy, onClick: () => {
              if (window.confirm('重新冻结当前客户名单并进入首次采集？日常更新将在本次验收后恢复。')) void act(batch, 'restart');
            } }),
          h('details', null, h('summary', null, '查看例外'),
            ...batch.claims.map(claim => h('p', { key: claim.id }, claim.name + ' · 待认领')),
            ...batch.exceptions.map(batchCustomer)),
          h('details', null, h('summary', null, '全部客户整理明细'), ...batch.rows.map(batchCustomer)),
          ['collecting', 'organising', 'ready-for-review'].includes(batch.state) && h('div', { className: 'sales-actions' },
            batch.state === 'ready-for-review' && button('确认验收并切入日常', { disabled: busy, onClick: () => void act(batch, 'approve') }),
            quietButton('重新扫描', { disabled: busy, onClick: () => void act(batch, 'rescan') }),
            batch.canAccept && (accepting === batch.id ? h(Fragment, null, caption('接受后将保留当前例外记录并启用日常采集。'),
              button('确认接受例外', { disabled: busy, onClick: () => void act(batch, 'accept') }),
              quietButton('取消', { onClick: () => setAccepting('') })) :
              button('接受例外并转入日常', { disabled: busy, onClick: () => setAccepting(batch.id) }))))));
    }

    function FirstCollectionBanner({ steps, refresh, onProgress }) {
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState('');
      const [error, setError] = useState('');
      const step = steps.find(item => item.id === 'collector');
      const action = step?.action;
      async function retry() {
        setBusy(true);
        setNotice('');
        setError('');
        try {
          const result = await collectorRequest(action.body);
          setNotice(retryNotice(result));
          refresh();
        } catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      return h('section', { className: 'sales-banner', 'aria-label': '首次采集进度' },
        h('div', null, h('strong', null, '首次同步尚未完成'), caption(
          stepDone(step || {}) ? steps.find(item => item.id === 'ready')?.message || '已完成采集，正在整理数据。' : step?.message)),
        h('div', { className: 'sales-actions' },
          ['retry-sync', 'reset-circuit'].includes(action?.type) && button(action.label, { disabled: busy, onClick: retry }),
          quietButton('查看开通进度', { onClick: onProgress })),
        error && caption(error, { role: 'alert' }), notice && caption(notice, { role: 'status' }));
    }

    function EmployeeWorkbenchStatus() {
      const [employees, setEmployees] = useState([]);
      const [globalCircuit, setGlobalCircuit] = useState(null);
      const [busy, setBusy] = useState(false);
      const [issue, setIssue] = useState('');
      const [notice, setNotice] = useState('');
      const [updatedAt, setUpdatedAt] = useState(0);
      async function refresh() {
        const result = await salesApi('first-backfill-team');
        setEmployees(Array.isArray(result.employees) ? result.employees : []);
        setGlobalCircuit(result.globalCircuitBreaker || null);
        setUpdatedAt(Date.now());
      }
      useEffect(() => {
        const load = () => refresh().catch(error => setIssue(error.message));
        void load();
        const timer = window.setInterval(load, 15000);
        return () => window.clearInterval(timer);
      }, []);
      async function runAction(work, successText) {
        setBusy(true);
        setIssue('');
        setNotice('');
        try {
          const result = await work();
          setNotice(typeof successText === 'function' ? successText(result) : successText);
          await refresh();
        } catch (error) { setIssue(error.message); }
        finally { setBusy(false); }
      }
      const wecomLabels = { verified: ['企微已核验', 'green'], 'pending-verify': ['待本机核验', 'orange'],
        todo: ['未绑企微', 'gray'], mismatch: ['企微不匹配', 'red'] };
      const problemRank = row => {
        if (row.devices.some(d => d.circuitBreaker?.tripped || d.state === 'archive-start-failed' || d.state === 'incompatible' || d.state === 'wrong-account' || d.canForceRetry)) return 0;
        if (row.batch?.state === 'ready-for-review') return 1;
        if (row.wecomBindingStatus === 'mismatch' || row.devices.some(d => d.state === 'wecom-closed' || d.state === 'wecom-login' || d.state === 'offline' || d.accountConfirmation)) return 2;
        if (!row.devices.length) return 3;
        if (row.batch && ['collecting', 'organising'].includes(row.batch.state)) return 4;
        return 5;
      };
      const sorted = [...employees].sort((a, b) => problemRank(a) - problemRank(b) || a.name.localeCompare(b.name, 'zh'));
      const stats = {
        total: employees.length,
        healthy: employees.filter(row => row.devices.some(d => d.online && d.state === 'ok')).length,
        trouble: employees.filter(row => problemRank(row) === 0 || row.wecomBindingStatus === 'mismatch').length,
        offlineOrNone: employees.filter(row => !row.devices.length || row.devices.every(d => !d.online)).length,
        review: employees.filter(row => row.batch?.state === 'ready-for-review').length,
      };
      return h('section', { className: 'sales-set-stack', 'aria-label': '员工工作台状态总览' },
        h('div', { className: 'sales-actions' },
          h('h3', { style: { margin: 0 } }, '员工工作台状态总览'),
          quietButton(busy ? '刷新中…' : '立即刷新', { disabled: busy, onClick: () => void runAction(refresh, '状态已刷新。') }),
          updatedAt > 0 && caption('更新于 ' + clock(updatedAt) + '（每 15 秒自动刷新）')),
        h('div', { className: 'sales-actions' },
          pill('总计 ' + stats.total + ' 人', 'gray'),
          pill('采集正常 ' + stats.healthy, 'green'),
          stats.trouble > 0 && pill('异常/卡住 ' + stats.trouble, 'red'),
          stats.review > 0 && pill('待验收 ' + stats.review, 'blue'),
          stats.offlineOrNone > 0 && pill('离线/未装 ' + stats.offlineOrNone, 'orange')),
        globalCircuit?.tripped && h('article', { className: 'sales-set-device', style: { borderColor: '#d93025' } },
          h('strong', null, '全公司采集安全熔断已触发'),
          caption(globalCircuit.detail || '请排查企业微信兼容性后解除。'),
          button('解除全局熔断', { disabled: busy, onClick: () => void runAction(
            () => collectorRequest({ action: 'reset-circuit', global: true }), '已解除全公司全局熔断。') })),
        issue && caption(issue, { role: 'alert' }),
        notice && caption(notice, { role: 'status' }),
        !sorted.length && caption('暂无团队成员数据。'),
        ...sorted.map(row => {
          const [wecomText, wecomTone] = wecomLabels[row.wecomBindingStatus] || ['未绑企微', 'gray'];
          const batch = row.batch;
          const onlineDevice = row.devices.find(d => d.online && !d.circuitBreaker?.tripped);
          return h('article', { key: row.person, className: 'sales-set-device' },
            h('div', { className: 'sales-set-device-head' },
              h('strong', null, row.name),
              pill(row.accountStatus === 'pending-login' ? '待首次登录' : '已登录工作台', row.accountStatus === 'pending-login' ? 'gray' : 'green'),
              pill(wecomText, wecomTone),
              pill('客户 ' + row.customerCount, 'gray'),
              batch && pill('首次导入：' + (batchStateLabels[batch.state] || batch.state),
                batch.state === 'ready-for-review' ? 'blue' : batch.state === 'done' ? 'green' : 'orange')),
            row.devices.length ? row.devices.map(device => {
              const tone = device.color === 'yellow' ? 'orange' : device.color;
              const detailText = device.circuitBreaker?.detail || device.lastFailureDetail || (device.state !== 'ok' ? device.guide : '');
              return h('div', { key: device.id, style: { paddingTop: '6px', borderTop: '1px solid var(--line, #eee)' } },
                h('div', { className: 'sales-actions' },
                  h('strong', null, '电脑：' + device.name),
                  pill(device.status, tone),
                  device.wecomVersion && caption('企微 ' + device.wecomVersion),
                  device.lastHeartbeatAt && caption('心跳 ' + when(device.lastHeartbeatAt)),
                  device.lastCompletedAt ? caption('最近成功 ' + when(device.lastCompletedAt)) : caption('尚未成功采集')),
                detailText && caption('诊断：' + detailText, { role: ['red', 'orange'].includes(tone) ? 'alert' : 'status' }),
                h('div', { className: 'sales-actions' },
                  device.circuitBreaker?.tripped && button('解除熔断并重新采集', { disabled: busy, onClick: () => void runAction(
                    () => collectorRequest({ action: 'reset-circuit', id: device.id, retry: true }),
                    result => result.retryQueued ? '已解除熔断并向「' + device.name + '」下发重新采集。' : '已解除熔断。') }),
                  device.circuitBreaker?.tripped && device.circuitBreaker.reason === 'wecom-version-changed' &&
                    (device.circuitBreaker.wecomVersion || device.wecomVersion) &&
                    quietButton('放行此版本（全公司）', { disabled: busy, onClick: () => void runAction(
                      () => collectorRequest({ action: 'approve-wecom-version', version: device.circuitBreaker.wecomVersion || device.wecomVersion, retry: true }),
                      result => '已将企微 ' + result.approvedVersion + ' 加入公司已验证白名单，全公司升级到此版本将自动静默放行' +
                        (result.clearedCount ? '（已自动解除 ' + result.clearedCount + ' 台设备）' : '') + '。') }),
                  !device.circuitBreaker?.tripped && !globalCircuit?.tripped &&
                    (['wrong-account', 'account-confirmation', 'account-identify'].includes(device.state) || row.wecomBindingStatus === 'mismatch') &&
                    button('确认是本人账号并重新采集', { disabled: busy, onClick: () => void runAction(
                      () => collectorRequest({ action: 'trust-device-account', id: device.id, retry: true }),
                      result => result.retryQueued ? '已重置账号核验并向「' + device.name + '」下发重新采集，约 15 秒内执行。' : (result.retryNote || '已确认本机账号归属。')) }),
                  !device.circuitBreaker?.tripped && !globalCircuit?.tripped && device.online && !['pairing', 'upgrade-required'].includes(device.state) &&
                    quietButton(device.state === 'busy' ? '强制重新采集' : '重新采集', { disabled: busy, onClick: () => void runAction(
                      () => collectorRequest({ action: 'request-sync', id: device.id, force: device.state === 'busy' || device.canForceRetry }),
                      '已向「' + device.name + '」下发采集指令，约 15 秒内执行。') })));
            }) : caption('尚未配对采集电脑' + (row.revokedDeviceCount > 0 ? '（历史已解绑 ' + row.revokedDeviceCount + ' 台）' : '') + '。请让该员工登录后下载安装采集助手。'),
            batch ? h('div', { style: { paddingTop: '6px', borderTop: '1px solid var(--line, #eee)' } },
              caption([batch.legacy ? '沿用旧版已完成同步' : '已采 ' + batch.collected + '/' + batch.total + ' · 已评级 ' + batch.graded + ' · 已建档 ' + batch.published + (batch.pending ? ' · 待认领 ' + batch.pending : ''),
                batch.reason].filter(Boolean).join(' · ')),
              h('div', { className: 'sales-actions' },
                batch.state === 'ready-for-review' && button('确认验收并切入日常', { disabled: busy, onClick: () => void runAction(
                  () => salesApi('first-backfill-team', { action: 'approve', id: batch.id, generation: batch.generation, person: row.person }),
                  '已确认验收，' + row.name + ' 正式切入日常增量更新。') }),
                ['collecting', 'organising', 'ready-for-review'].includes(batch.state) && quietButton('重新扫描首次导入', { disabled: busy, onClick: () => void runAction(
                  () => salesApi('first-backfill-team', { action: 'rescan', id: batch.id, generation: batch.generation, person: row.person }),
                  '已下发首次导入重新扫描。') }),
                ['done', 'accepted-with-exceptions'].includes(batch.state) && row.devices.length > 0 && quietButton('重新发起首次导入', { disabled: busy, onClick: async () => {
                  if (await askConfirm('确定为「' + row.name + '」重新发起首次导入吗？完成验收前将暂停其日常自动更新。')) {
                    void runAction(() => salesApi('first-backfill-team', { action: 'restart', id: batch.id, generation: batch.generation, person: row.person }),
                      '已重新发起首次导入。');
                  }
                } })),
              batch.report && h('details', null, h('summary', null, '查看《首次导入完成报告》'), h(FirstImportReport, { report: batch.report })))
              : onlineDevice && h('div', { className: 'sales-actions', style: { paddingTop: '6px' } },
                button('发起首次导入', { disabled: busy, onClick: () => void runAction(
                  () => salesApi('first-backfill-team', { action: 'start', person: row.person, device: onlineDevice.id }),
                  '已为 ' + row.name + ' 发起首次导入采集。') })));
        }));
    }

    function CollectorPanel({ onClose, personId }) {
      const [devices, setDevices] = useState([]);
      const [installation, setInstallation] = useState(null);
      const [collectorPolicy, setCollectorPolicy] = useState(null);
      const [globalCircuit, setGlobalCircuit] = useState(null);
      const [canManageCircuit, setCanManageCircuit] = useState(false);
      const [approvedVersions, setApprovedVersions] = useState([]);
      const [trippedDevices, setTrippedDevices] = useState([]);
      const [accountIssueDevices, setAccountIssueDevices] = useState([]);
      const [devicesNeedingRetry, setDevicesNeedingRetry] = useState([]);
      const [busy, setBusy] = useState(false);
      const [issue, setIssue] = useState('');
      const [notice, setNotice] = useState('');
      const [selected, setSelected] = useState('');
      const current = currentCollectorDevice();
      async function run(body) {
        setBusy(true);
        setIssue('');
        setNotice('');
        try {
          const result = await collectorRequest(body);
          setDevices(result.devices || []);
          setInstallation(result.installation);
          if (result.collectorPolicy) setCollectorPolicy(result.collectorPolicy);
          setGlobalCircuit(result.globalCircuitBreaker || null);
          setCanManageCircuit(Boolean(result.canManageCircuit));
          setApprovedVersions(Array.isArray(result.approvedWeComVersions) ? result.approvedWeComVersions : []);
          setTrippedDevices(Array.isArray(result.trippedDevices) ? result.trippedDevices : []);
          setAccountIssueDevices(Array.isArray(result.accountIssueDevices) ? result.accountIssueDevices : []);
          setDevicesNeedingRetry([...(result.startupFailedDevices || []), ...(result.staleBusyDevices || [])]);
          setSelected('');
          if (body?.action === 'revoke') setNotice('已解除配对。这台电脑停止同步。');
          if (body?.action === 'request-sync') setNotice('已下发重新采集指令，采集助手将在约 15 秒内开始执行。');
          if (body?.action === 'trust-device-account') {
            if (result.retryQueued) setNotice('已重置账号核验并信任该电脑当前企微账号，已下发重新采集指令（约 15 秒内执行）。');
            else setNotice(result.retryNote || '已重置账号核验并信任该电脑当前企微账号。');
          }
          if (body?.action === 'approve-wecom-version') {
            setNotice('已将企微 ' + (result.approvedVersion || body.version) + ' 加入公司已验证白名单，全公司升级到此版本将自动静默放行' +
              (result.clearedCount ? '（已自动解除 ' + result.clearedCount + ' 台设备' +
                (result.retryQueuedCount ? '，已下发 ' + result.retryQueuedCount + ' 台重新采集' : '') + '）' : '') + '。');
          }
          if (body?.action === 'reset-circuit') {
            if (body.global) setNotice('已解除全公司全局熔断（单机异常设备需逐台排查后解除）。');
            else if (body.retry && result.retryQueued) setNotice('已解除该设备安全熔断，并已下发重新采集指令（约 15 秒内开始执行）。');
            else if (body.retry && result.retryNote) setNotice('已解除该设备安全熔断；' + result.retryNote);
            else setNotice('已解除该设备安全熔断，下次定时采集或手动同步将恢复。');
          }
        } catch (error) { setIssue(error.message); }
        finally { setBusy(false); }
      }
      useEffect(() => { void run(); }, []);
      const ordered = [...devices].sort((a, b) => Number(b.id === current) - Number(a.id === current) || (b.lastReportAt ?? b.pairedAt) - (a.lastReportAt ?? a.pairedAt));
      const inUse = ordered.filter(device => device.state !== 'revoked');
      const old = ordered.filter(device => device.state === 'revoked');
      const card = device => h('article', { key: device.id, className: 'sales-set-device' },
        h('div', { className: 'sales-set-device-head' }, glyph('desktop', 18), h('strong', null, device.name),
          pill(device.status, device.color === 'yellow' ? 'orange' : device.color),
          device.id === current && pill('就是这台', 'blue')),
        device.id !== current && quietButton('选择这台电脑', { onClick: () => {
          try {
            window.localStorage.setItem('sales.collector-device', device.id);
            if (personId) window.sessionStorage.removeItem('sales.collector-install.' + personId);
          } catch {}
          const url = new URL(window.location.href);
          url.searchParams.delete('collectorPair');
          url.searchParams.set('device', device.id);
          window.location.assign(url.href);
        } }),
        device.guide && h('p', null, device.guide),
        device.lastFailureDetail && !device.circuitBreaker?.tripped && device.state !== 'archive-start-failed' &&
          caption('诊断：' + device.lastFailureDetail, { role: 'alert' }),
        device.circuitBreaker?.tripped && h('div', { className: 'sales-actions', role: 'alert' },
          caption('⚠️ 安全熔断：' + (device.circuitBreaker.wecomVersion ? '企微 ' + device.circuitBreaker.wecomVersion + ' · ' : '') + device.circuitBreaker.detail),
          canManageCircuit
            ? h('span', { className: 'sales-actions' },
              button('解除并重新采集', { disabled: busy, onClick: () => void run({ action: 'reset-circuit', id: device.id, retry: true }) }),
              device.circuitBreaker.reason === 'wecom-version-changed' && (device.circuitBreaker.wecomVersion || device.wecomVersion) &&
                quietButton('放行此版本（全公司）', { disabled: busy, onClick: () => void run({ action: 'approve-wecom-version', version: device.circuitBreaker.wecomVersion || device.wecomVersion, retry: true }) }),
              quietButton('仅解除熔断', { disabled: busy, onClick: () => void run({ action: 'reset-circuit', id: device.id }) }))
            : caption('请联系管理员排查企微版本兼容性后解除熔断。')),
        h('small', null, [device.lastCompletedAt ? '最近同步 ' + when(device.lastCompletedAt) +
          (Number.isSafeInteger(device.lastUploaded) ? '，新增 ' + device.lastUploaded + ' 条' : '') : '还没成功同步过',
        device.wecomVersion ? '企微 ' + device.wecomVersion : '',
        '配对于 ' + when(device.pairedAt)].filter(Boolean).join(' · ')),
        device.accountConfirmation && h('div', { className: 'sales-actions' },
          caption(device.accountConfirmation.name + ' · ' + device.accountConfirmation.organization),
          button('确认我的企微账号', { disabled: busy, onClick: () => void run({
            action: 'confirm-account', id: device.id, challenge: device.accountConfirmation.challenge,
          }) })),
        selected === device.id
          ? h('div', { className: 'sales-actions' }, caption('解除后这台电脑不再同步。'),
            button('确认解除', { disabled: busy, onClick: () => void run({ action: 'revoke', id: device.id }) }),
            quietButton('取消', { onClick: () => setSelected('') }))
          : h('div', { className: 'sales-actions' },
            !device.circuitBreaker?.tripped && !globalCircuit?.tripped && !['pairing', 'upgrade-required'].includes(device.state) &&
              button(device.state === 'busy' ? '强制重新采集' : '重新采集', {
                disabled: busy || device.state === 'offline',
                onClick: () => void run({ action: 'request-sync', id: device.id, ...(device.state === 'busy' && { force: true }) }),
              }),
            quietButton('解除配对', { disabled: busy, onClick: () => setSelected(device.id) })));
      return h('section', { className: 'sales-set-card', 'aria-label': '已配对的电脑' },
        h('div', { className: 'sales-set-card-head' }, h('h3', null, '已配对的电脑'),
          h('span', { className: 'sales-actions' },
            installation?.state === 'ready' && h(CollectorDownloadLink, { href: installation.url, label: '下载同步助手',
              disabled: busy, onRequest: () => { setIssue(''); setNotice('已开始下载，在浏览器的下载列表里能看到。'); } }),
            quietButton('刷新', { disabled: busy, onClick: () => void run() }))),
        collectorPolicy && h('p', { className: 'sales-set-hint' },
          collectorPolicy.mode === 'daily_once'
            ? '当前低频安全模式：每天 ' + (collectorPolicy.dailyAt || '18:30') + ' 定时抓一次聊天，抓完自动退出采集组件；遇到企微改版或异常拒绝会自动安全熔断防封号。'
            : '当前实时同步模式。'),
        globalCircuit?.tripped && h('div', { className: 'sales-actions', role: 'alert' },
          caption('⚠️ 全公司安全熔断已开启：' + globalCircuit.detail),
          canManageCircuit
            ? button('排查后解除全局熔断', { disabled: busy, onClick: () => void run({ action: 'reset-circuit', global: true }) })
            : caption('全公司定时采集已暂停，请联系管理员排查兼容性后解除。')),
        canManageCircuit && approvedVersions.length > 0 && h('p', { className: 'sales-set-hint' },
          '已验证兼容的企微版本：' + approvedVersions.join('、') + '（员工电脑升级到这些版本会自动静默放行，不触发熔断）。'),
        canManageCircuit && trippedDevices.length > 0 && h('div', { className: 'sales-card', role: 'alert' },
          h('strong', null, '⚠️ 全公司待排查熔断设备（' + trippedDevices.length + ' 台）'),
          ...trippedDevices.map(item => h('div', { key: item.id, className: 'sales-actions' },
            caption((item.personName || '员工') + ' · ' + item.name + (item.wecomVersion ? ' · 企微 ' + item.wecomVersion : '') + ' · ' + (item.circuitBreaker?.detail || '采集异常')),
            button('解除并重新采集', { disabled: busy, onClick: () => void run({ action: 'reset-circuit', id: item.id, retry: true }) }),
            item.circuitBreaker?.reason === 'wecom-version-changed' && (item.circuitBreaker.wecomVersion || item.wecomVersion) &&
              quietButton('放行此版本（全公司）', { disabled: busy, onClick: () => void run({ action: 'approve-wecom-version', version: item.circuitBreaker.wecomVersion || item.wecomVersion, retry: true }) }),
            quietButton('仅解除熔断', { disabled: busy, onClick: () => void run({ action: 'reset-circuit', id: item.id }) })))),
        canManageCircuit && accountIssueDevices.length > 0 && h('div', { className: 'sales-card', role: 'alert' },
          h('strong', null, '账号核验异常的设备（' + accountIssueDevices.length + ' 台）'),
          ...accountIssueDevices.map(item => h('div', { key: item.id, className: 'sales-actions' },
            caption([item.personName, item.name, item.lastFailureDetail || item.guide,
              item.offline && '当前离线，确认后电脑上线将自动重采。'].filter(Boolean).join(' · ')),
            !globalCircuit?.tripped && button('确认是本人账号并重新采集', {
              disabled: busy,
              onClick: () => void run({ action: 'trust-device-account', id: item.id, retry: true }),
            })))),
        canManageCircuit && devicesNeedingRetry.length > 0 && h('div', { className: 'sales-card' },
          h('strong', null, '采集待排查的设备（' + devicesNeedingRetry.length + ' 台）'),
          ...devicesNeedingRetry.map(item => h('div', { key: item.id, className: 'sales-actions' },
            caption([item.personName, item.name, item.state === 'busy' ? '采集已超过两分钟' : item.guide,
              item.offline && '请在电脑右下角或开始菜单打开「销售采集助手」，或重新运行安装包。'].filter(Boolean).join(' · ')),
            !globalCircuit?.tripped && button(item.state === 'busy' ? '强制重新采集' : '重新采集', {
              disabled: busy || item.offline,
              onClick: () => void run({ action: 'request-sync', id: item.id, ...(item.state === 'busy' && { force: true }) }),
            })))),
        installation && h('p', { className: 'sales-set-hint' }, installation.message || '下载后解压，双击「安装采集助手.cmd」，再在浏览器里确认这台电脑。配对码 15 分钟内有效。'),
        issue && caption(issue, { role: 'alert' }),
        notice && caption(notice, { role: 'status' }),
        !inUse.length && !busy && caption('还没有配对的电脑。'),
        ...inUse.map(card),
        old.length > 0 && h('details', { className: 'sales-set-tech' }, h('summary', null, '历史设备 ' + old.length + ' 台'),
          h('ul', null, ...old.map(device => h('li', { key: device.id }, device.name + ' · 已解除配对')))));
    }

    function CustomerClaims({ leads, manager, target, onChanged, inline = false }) {
      const [rows, setRows] = useState([]);
      const [coverage, setCoverage] = useState([]);
      const [selected, setSelected] = useState(new Set());
      const [loaded, setLoaded] = useState(false);
      const [busy, setBusy] = useState('');
      const [feedback, setFeedback] = useState(null);
      const [editing, setEditing] = useState(null);
      const [selecting, setSelecting] = useState(false);
      async function request(body) {
        const response = await fetch(teamApi + 'customer-claims', body ? {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        } : {});
        checkSession(response);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '暂时无法读取待认领会话。');
        return result;
      }
      async function refresh() {
        try {
          const result = await request();
          setRows(result.claims);
          setCoverage(result.coverage || []);
          setSelected(current => new Set([...current].filter(id => result.claims.some(row => row.id === id))));
          setLoaded(true);
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        }
      }
      async function resolve(row, action, fields = {}) {
        setBusy(row.id);
        setFeedback(null);
        try {
          const result = await request({ id: row.id, action, ...fields });
          await refresh();
          setEditing(null);
          setFeedback({ text: action === 'ignore' ? '已忽略此会话。' : '已认领，客户档案将自动更新。' });
          await onChanged(result.customerId);
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        } finally { setBusy(''); }
      }
      const mostLikely = rows.flatMap(row => {
        const proposal = row.suggestions?.[0];
        return proposal && leads.some(lead => lead.id === proposal.leadId && lead.owner?.id === row.ownerId)
          ? [{ id: row.id, customerId: proposal.leadId }] : [];
      });
      async function bulkAttach(selections) {
        if (!selections.length) return;
        setBusy('bulk');
        setFeedback(null);
        try {
          const { attached } = await request({ action: 'attach-bulk', selections });
          setSelected(new Set());
          await refresh();
          await onChanged();
          setFeedback({ text: '已并入 ' + attached + ' 条会话。' });
        } catch (error) { setFeedback({ text: error.message, error: true }); }
        finally { setBusy(''); }
      }
      useEffect(() => { if (target || inline) void refresh(); }, [target?.id, inline]);
      const coverageCount = key => coverage.reduce((sum, row) => sum + (row[key] ?? 0), 0);
      const canBulk = manager && mostLikely.length > 0;
      const silent = rows.filter(row => row.incomingCount === 0);
      async function bulkIgnore(list) {
        if (!list.length) return;
        setBusy('bulk');
        setFeedback(null);
        let done = 0;
        try {
          for (const row of list) { await request({ id: row.id, action: 'ignore' }); done++; }
          await refresh();
          await onChanged();
          setFeedback({ text: '已忽略 ' + done + ' 段客户没回过话的聊天。' });
        } catch (error) { setFeedback({ text: '忽略到第 ' + (done + 1) + ' 段时出错：' + error.message, error: true }); await refresh(); }
        finally { setBusy(''); }
      }
      const shortName = name => String(name || '').replace(/^[^、]*助理[^、]*、/, '');
      return h(inline ? 'section' : 'details', inline ? { className: 'sales-claims', 'aria-label': '待认领会话' }
        : { className: 'sales-claims', open: target ? true : undefined, onToggle: event => {
          if (event.currentTarget.open) void refresh();
        } },
        inline ? h('div', { className: 'sales-banner' },
          coverage.length > 0 && h('span', null, '企微聊天 ', h('strong', null, coverageCount('total'))),
          coverage.length > 0 && h('span', null, '已自动对上 ', h('strong', { className: 'sales-positive' }, coverageCount('bound'))),
          h('span', null, '等你确认 ', h('strong', { className: 'sales-warning' }, loaded ? rows.length : '…')),
          h('span', { style: { marginLeft: 'auto' } }, '系统按加好友时间、第一句话、备注名和手机号自动对客户，对上一次就记住'))
          : h('summary', null, '待认领会话' + (loaded ? ' · ' + rows.length : '')),
        feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status' }),
        silent.length > 0 && h('div', { className: 'sales-claim-bulk' },
          h('div', null, h('strong', null, silent.length + ' 段聊天客户一句话都没回'), caption('大多是我们群发的打招呼消息，可以先一键忽略，以后客户回了会重新出现。')),
          button('一键忽略这 ' + silent.length + ' 段', { className: 'sales-button', disabled: Boolean(busy),
            onClick: async () => { if (await askConfirm('忽略这 ' + silent.length + ' 段客户没回过话的聊天？')) void bulkIgnore(silent); } })),
        canBulk && button('全部按推荐并入（' + mostLikely.length + '）', {
          className: 'sales-button sales-primary' + (inline ? ' sales-page-action' : ''),
          disabled: Boolean(busy),
          onClick: async () => { if (await askConfirm('确认按推荐并入 ' + mostLikely.length + ' 条会话？')) void bulkAttach(mostLikely); } }),
        h('details', { className: 'sales-claims' },
          h('summary', null, '更多批量操作'),
          h('div', { className: 'sales-actions' },
            quietButton('刷新待认领', { disabled: Boolean(busy), onClick: () => void refresh() }),
            canBulk && quietButton(selecting ? '收起逐项选择' : '逐项选择', { onClick: () => setSelecting(value => !value) }),
            canBulk && quietButton('全选最可能候选', { disabled: Boolean(busy),
              onClick: () => { setSelecting(true); setSelected(new Set(mostLikely.map(row => row.id))); } }),
            canBulk && quietButton('并入所选会话（' + selected.size + '）', { disabled: Boolean(busy) || !selected.size,
              onClick: () => void bulkAttach(mostLikely.filter(row => selected.has(row.id))) })),
          manager && coverage.length > 0 && h('div', { className: 'sales-daily-table' }, h('table', { 'aria-label': '匹配覆盖率' },
            h('thead', null, h('tr', null, ...['人员', '会话总数', '已绑定', '待认领', '无候选'].map(label => h('th', { key: label, scope: 'col' }, label)))),
            h('tbody', null, ...coverage.map(row => h('tr', { key: row.ownerId },
              ...[row.name, row.total, row.bound, row.suggested, row.none].map((value, i) => h('td', { key: i }, value)))))))),
        !feedback && !rows.length && caption(loaded ? '暂无待认领会话。' : '正在读取…'),
        ...rows.map(row => {
          const editingAction = editing?.id === row.id && editing.action;
          const eligible = leads.filter(lead => manager || lead.owner?.id === row.ownerId);
          const choose = action => () => setEditing({ id: row.id, action });
          const suggested = target?.firstResponse?.claimIds?.includes(row.id) && target.owner?.id === row.ownerId;
          const candidates = (row.suggestions || []).filter(proposal => eligible.some(lead => lead.id === proposal.leadId));
          return h('article', { key: row.id, className: 'sales-claim' },
            h('div', { className: 'sales-person' },
              h('div', null, h('strong', null, shortName(row.name) || row.name,
                  row.name !== shortName(row.name) && pill('多人聊天', 'gray'), row.incomingCount === 0 && pill('客户没回过话', 'orange')),
                caption([row.ownerName, row.lastAt && '最近 ' + when(row.lastAt), row.messageCount + ' 条消息'].filter(Boolean).join(' · '))),
              quietButton('不是客户，忽略', { onClick: choose('ignore'), disabled: Boolean(busy) })),
            row.preview?.length > 0 && h('ul', { className: 'sales-claim-preview' }, ...row.preview.map((item, index) =>
              h('li', { key: index, 'data-from': item.from }, h('span', null, item.from === 'incoming' ? '客户' : '我们'), h('p', null, item.text)))),
            canBulk && selecting && mostLikely.some(item => item.id === row.id) && h('label', null, h('input', { type: 'checkbox',
              checked: selected.has(row.id), disabled: Boolean(busy), onChange: event => {
                const checked = event.currentTarget.checked;
                setSelected(current => { const next = new Set(current); if (checked) next.add(row.id); else next.delete(row.id); return next; });
              } }), '选中最可能候选'),
            suggested && h('div', { className: 'sales-actions' }, caption('核对会话后并入 ' + target.name),
              button('确认是这位客户', { onClick: () => void resolve(row, 'attach', { customerId: target.id }),
                disabled: Boolean(busy) })),
            ...candidates.flatMap((suggestion, index) => {
              const lead = eligible.find(item => item.id === suggestion.leadId);
              return lead ? [h('div', { key: lead.id, className: 'sales-claim-candidate', 'data-recommended': index === 0 },
                h('div', null, h('strong', null, lead.name, index === 0 && pill('推荐', 'blue')),
                  caption((suggestion.reasons || []).join(' · '))),
                button('并入这位', { onClick: () => void resolve(row, 'attach', { customerId: lead.id }),
                  className: 'sales-button sales-small-button' + (index === 0 ? ' sales-primary' : ''),
                  disabled: Boolean(busy), 'aria-label': '并入这位：' + lead.name }))] : [];
            }),
            h('div', { className: 'sales-actions sales-claim-actions' },
              !candidates.length && caption('没找到像的客户：'),
              quietButton(candidates.length ? '都不是，选别的客户' : '选一个已有客户', { onClick: choose('attach'), disabled: Boolean(busy) }),
              quietButton('新建一个客户', { onClick: choose('create'), disabled: Boolean(busy) })),
            editingAction && h('form', { className: 'sales-form', onSubmit: event => {
              event.preventDefault();
              void resolve(row, editingAction, Object.fromEntries(new FormData(event.currentTarget)));
            } },
              editingAction === 'attach' && h('label', null, '选择目标客户',
                h('select', { name: 'customerId', required: true, defaultValue: eligible.some(lead => lead.id === row.suggestions?.[0]?.leadId) ? row.suggestions[0].leadId : '' },
                  h('option', { value: '', disabled: true }, '选择客户'),
                  ...eligible.map(lead => h('option', { key: lead.id, value: lead.id },
                    [lead.name, lead.owner?.name].filter(Boolean).join(' · '))))),
              editingAction === 'attach' && manager && caption('跨负责人并入会记录操作人与原负责人。'),
              editingAction === 'create' && h('label', null, '为什么需要建立独立客户',
                h('textarea', { name: 'reason', required: true, maxLength: 500, rows: 2 })),
              editingAction === 'ignore' && caption('忽略后，此会话将从待认领列表移除。'),
              h('div', { className: 'sales-actions' },
                h('button', { type: 'submit', className: 'sales-button', disabled: Boolean(busy) ||
                  (editingAction === 'attach' && !eligible.length) }, busy ? '处理中…' : '确认'),
                button('取消', { onClick: () => setEditing(null), disabled: Boolean(busy) }))));
        }));
    }

    const timestamp = value => typeof value === 'number' ? value : Date.parse(value);
    const minutesSince = value => Number.isFinite(timestamp(value)) ? Math.max(0, Math.round((Date.now() - timestamp(value)) / 60000)) : null;
    const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const dateKey = at => Number.isFinite(timestamp(at)) ? new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(timestamp(at))) : '';

    // 客户在列表 / 会话列表里显示的状态：首响优先，其次到期，最后是跟进阶段
    function customerState(item) {
      const response = item.firstResponse;
      if (response?.state === 'waiting') {
        const minutes = response.elapsedWorkingMinutes ?? minutesSince(response.enteredAt || item.enteredAt);
        const text = firstResponseStatus(response);
        return { text: response.working === false || minutes == null ? text : text + ' · ' + minutes + ' 分钟', tone: 'orange', hot: true };
      }
      if (response?.state === 'unknown' && response.reason === 'possible-reply') return { text: '可能已回复', tone: 'blue', hot: true };
      if (item.followupResponse?.state === 'waiting') return { text: followupResponseStatus(item.followupResponse), tone: 'orange', hot: true };
      const due = typeof item.nextAt === 'string' ? item.nextAt.slice(0, 10) : '';
      if (due && item.queueStatus !== 'closed') {
        const today = todayKey();
        if (due < today) return { text: '过了该跟的日子', tone: 'red' };
        if (due === today) return { text: '今天该跟了', tone: 'red' };
      }
      if (item.followupResponse?.state === 'replied') return { text: '已回复跟进', tone: 'green' };
      if (response?.state === 'unknown') return { text: firstResponseStatus(response), tone: 'blue', hot: true };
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

    // 加好友的具体日期和时间：11/27（昨天）17:54
    const addedAtLabel = at => {
      const time = Date.parse(at);
      if (!Number.isFinite(time)) return '';
      const day = dateKey(at);
      const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(Date.now() - 86400000));
      const tag = day === todayKey() ? '（今天）' : day === yesterday ? '（昨天）' : '';
      return Number(day.slice(5, 7)) + '/' + Number(day.slice(8, 10)) + tag + ' ' + clock(at);
    };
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
            moved && h('span', { className: 'sales-transfer-tag', title: moved.via + (moved.by ? ' · ' + moved.by + ' 操作' : '') },
              (manager ? (moved.from?.name || '?') + ' → ' + (moved.to?.name || '?') : '从 ' + (moved.from?.name || '?') + ' 转来') + ' · ' + monthDay(moved.at))),
          h('span', { className: 'sales-item-desc sales-row-headline' }, desc),
          meta && h('span', { className: 'sales-row-meta' }, meta)),
        h('span', { className: 'sales-item-side' },
          h('span', { className: 'sales-pill', 'data-tone': state.tone }, state.text),
          // 只是提示：沟通中的重点客户 7 天没上传聊天截图，不拦截任何操作
          item.screenshotUpload?.suggested && h('span', { className: 'sales-pill', 'data-tone': 'blue', title: '这位客户沟通较多，近 7 天没有上传聊天截图' }, '建议上传截图'),
          !retiredFirstResponse && item.firstResponse?.state === 'not-tracked' && item.wecom && h('span', null, '首响未纳入统计'),
          !retiredFirstResponse && item.firstResponse?.state === 'replied' && h('span', null, firstResponseStatus(item.firstResponse)),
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

    function CollectionPill({ revision, collection }) {
      const [device, setDevice] = useState(() => collection?.paired === false ? false : collection && {
        state: collection.outcome === 'success' ? 'ok' : '',
        status: collection.outcome === 'success' ? '正常' : '状态待确认',
        lastSuccessAt: collection.lastSyncAt,
      });
      useEffect(() => {
        let active = true;
        collectorRequest().then(({ devices }) => {
          if (active) setDevice([...devices].filter(item => item.state !== 'revoked')
            .sort((a, b) => (timestamp(b.lastSuccessAt) || 0) - (timestamp(a.lastSuccessAt) || 0))[0] || false);
        }, () => { if (active) setDevice(null); });
        return () => { active = false; };
      }, [revision]);
      if (device == null) return null;
      const elapsed = minutesSince(device?.lastSuccessAt);
      const healthy = elapsed !== null && (device.state === 'ok' || device.status === '正常');
      return pill(h(Fragment, null, h('span', { className: 'sales-dot-state', 'data-tone': healthy ? 'green' : 'orange' }),
        (device ? '同步' + device.status : '没装同步助手') + (elapsed === null ? '' : ' · ' + elapsed + ' 分钟前')), '',
      { className: 'sales-pill sales-collection-pill' });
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
        salesAccess && ['device', '电脑与同步', '我的', 'desktop', '这台电脑把企业微信的聊天同步到工作台。同步断了，客户状态和画像都会不准。'],
        salesAccess && teamMode && ['my-followup-location', '我的飞书目录', '我的', 'folder', '你名下客户的跟进档案，存到飞书知识库的哪个目录。'],
        salesAccess && !teamAccounts && ['accounts', '我的账号', '我的', 'user', '你的登录账号和企业微信绑定状态。'],
        companySetup && ['status', '连接状态', '公司', 'plug', '查看企业微信、归档器、同步器和飞书的运行情况。'],
        companySetup && ['connect', '连接', '公司', 'plug', '工作台用到的外部服务。有问题的排在最前面，点一项进去处理。'],
        (companySetup || readOnlyCompany) && ['business', '客户规则', '公司', 'sliders', '产品、客户分级、客户状态和日报时间怎么算。'],
        (companySetup || readOnlyCompany) && ['ai', 'AI 与跟进档案', '公司', 'sparkle', 'AI 的判断要不要人工确认，客户跟进档案存到飞书哪里。'],
        salesAccess && (companySetup || !admin && data?.salesAccountsReady) && ['knowledge', '销售资料库', '公司', 'book', 'AI 写回复时参考的产品和话术资料。'],
        companySetup && ['notify', '通知设置', '公司', 'message', '设置通知通道、播报群和提醒时间。'],
        companySetup && ['employee-status', '员工工作台状态', '团队', 'desktop', '一眼查看每位销售的登录、企微核验、采集故障和首次导入进度，并远程重试或验收。'],
        teamAccounts && ['accounts', '销售账号', '团队', 'users', '查看团队登录方式和账号状态。'],
        data?.qualityReview && ['quality', '行为抽查', '团队', 'shield', 'AI 抽查销售回复里的问题，你确认后才算数。'],
        teamMode && data?.qualityReview && data?.person && ['redline', '红线处置', '团队', 'shield', '销售会话命中红线规则的告警，确认违规、标记整改或误报忽略。'],
      ].filter(Boolean);
      // 旧链接里的设置项名字，换成新的
      const sectionAlias = { collector: 'device', connection: 'device', followup: 'ai', people: 'accounts' };
      const initialTab = () => {
        const linked = linkedSettingsSection();
        if (linked !== null) return ['settings', linked];
        if (boardAccess && (qualityId || !salesAccess || window.location.hash === '#sales-boss-board')) return ['boss', ''];
        if (qualityId && data?.qualityReview) return ['settings', 'quality'];
        if (!salesAccess) return ['settings', ''];
        if (window.location.hash === '#sales-team' && manager) return ['team', ''];
        if (window.location.hash === '#sales-reports') return ['daily', ''];
        if (link.get('collector') === '1') return ['settings', 'collector'];
        if (link.get('connect') === '1' || link.has('collectorPair')) return ['onboarding', ''];
        if (companySetup && link.get('setup') === '1') return ['settings', ''];
        if (initialData?.openConnectionGuide || (!initialData?.desktopOnboarding && link.get('setup') === '1')) return ['settings', 'connection'];
        if (window.location.hash === '#sales-feishu-master') return [manager ? 'team' : 'daily', 'master'];
        if (window.location.hash === '#sales-daily') return [manager ? 'team' : 'daily', ''];
        if (link.get('firstResponse')) return ['customers', ''];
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
      const openResponseDetail = ['confirm', 'followup'].includes(link.get('firstResponse'));
      const [linkedFollowupRound, setLinkedFollowupRound] = useState(link.get('followupRound'));
      const [openId, setOpenId] = useState(linkedId && initialData?.chatWorkspaceReady && !openResponseDetail ? linkedId : '');
      const [detailId, setDetailId] = useState(linkedId && (!initialData?.chatWorkspaceReady || openResponseDetail) ? linkedId : '');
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
      const [matching, setMatching] = useState(link.get('firstResponse') === 'match' ? linkedId : '');
      const [gradeFilter, setGradeFilter] = useState('all');
      const [transferFilter, setTransferFilter] = useState('all');
      const [mineOnly, setMineOnly] = useState(false);
      const [confirming, setConfirming] = useState(link.get('firstResponse') === 'confirm' ? linkedId : '');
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
        target.searchParams.delete('collectorPair');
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
      const queueCounts = { current: 0, response: 0, first: 0, following: 0, reactivate: 0, closed: 0 };
      for (const item of visible) {
        if (Object.hasOwn(queueCounts, item.queueStatus) && item.queueStatus !== 'current') queueCounts[item.queueStatus]++;
        if (inCurrentQueue(item)) queueCounts.current++;
        if (pendingResponse(item)) queueCounts.response++;
      }
      const filtered = visible.filter(item => queueFilter === 'current' ? inCurrentQueue(item)
        : queueFilter === 'response' ? pendingResponse(item) : item.queueStatus === queueFilter);
      const query = search.trim().toLocaleLowerCase();
      const matchesQuery = item => [item.name, item.owner?.name, item.source, item.note, item.contact, item.phone]
        .some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(query));
      const gradeOf = item => /^[SABC]$/.test(displayGrade(item) || '') ? displayGrade(item) : 'none';
      const gradeCounts = filtered.reduce((counts, item) => ({ ...counts, [gradeOf(item)]: (counts[gradeOf(item)] || 0) + 1 }), {});
      const byGrade = gradeFilter === 'all' ? filtered : filtered.filter(item => gradeOf(item) === gradeFilter);
      const away = manager ? [] : data?.transferredAway || [];
      const movedIn = byGrade.filter(item => transferIn(item));
      const byTransfer = transferFilter === 'in' ? movedIn : byGrade;
      const displayed = query ? byTransfer.filter(matchesQuery) : byTransfer;
      const awayShown = query ? away.filter(row => [row.name, row.to].some(value => String(value || '').toLocaleLowerCase().includes(query))) : away;
      const waiting = visible.filter(pendingResponse);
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
      async function confirmFollowup(lead) {
        setBusy(true);
        setFeedback(null);
        try {
          const result = await salesApi('followup-response', { customerId: lead.id, roundId: lead.followupResponse.roundId });
          setData(current => ({ ...current, leads: current.leads.map(item => item.id === lead.id ?
            { ...item, followupResponse: result.followupResponse } : item) }));
          setFeedback({ text: '已确认回复跟进。' });
        } catch (error) { setFeedback({ text: error.message, error: true }); }
        finally { setBusy(false); }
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
      const needsCustomers = ['customers', 'first', 'team', 'claims'].includes(tab) || subView === 'master' ||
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

      useEffect(() => {
        if (!onboarding.inlineComplete) return;
        if (showSelfOnboarding) exitSelfOnboarding();
        setFeedback({ text: '已完成这台电脑的首次同步。', error: false });
        onboarding.dismissInlineResult();
      }, [onboarding.inlineComplete, showSelfOnboarding]);

      async function confirmReply(customerId, conversationId) {
        setBusy(true);
        setFeedback(null);
        try {
          const response = await fetch(teamApi + 'first-response', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ customerId, conversationId }) });
          checkSession(response);
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '首响确认未保存');
          setConfirming('');
          setMatching('');
          await refresh();
          setFeedback({ text: '已记录首响。' });
        } catch (error) {
          setFeedback({ text: error.message, error: true });
        } finally { setBusy(false); }
      }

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
      function matchResponse(item) {
        setMatching(item.id);
        if (item.firstResponse?.legacyIds?.length && !item.firstResponse?.claimIds?.length) {
          setDetailPanel('overview');
          setDetailId(item.id);
        } else {
          setDetailId('');
          go('claims');
        }
      }

      const masterCustomers = data?.customerMaster ? leads : data?.masterCustomers;
      const masterName = data?.customerMaster?.aiTableOnly ? '客户跟进总表' : '飞书客户主表';
      const masterConfigured = data?.customerMaster?.configured ?? Boolean(data?.masterCustomers);
      const canViewDaily = manager || data?.dailyAgents?.some(person => person.id === role);
      const claimsCount = data?.pendingClaims ?? null;
      const tabs = [
        salesAccess && ['customers', '客户'],
        salesAccess && teamMode && data?.person && !data?.boardOnly && ['todo', '待办'],
        salesAccess && !retiredFirstResponse && ['first', '首响', waiting.length || ''],
        salesAccess && ['daily', '日报'],
        salesAccess && ['claims', '待认领', claimsCount || ''],
        salesAccess && manager && ['team', '团队'],
        ['settings', '设置'],
      ].filter(Boolean);

      const closeDetail = () => { setDetailId(''); setFeedback(null); setLinkedFollowupRound(null); if (tab === 'todo') setCrmRevision(value => value + 1); };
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
          onConfirmFollowup: teamMode && lead.owner?.id === data.person?.id && lead.capabilities?.edit !== false &&
            (!linkedFollowupRound || linkedFollowupRound === lead.followupResponse?.roundId) ? () => void confirmFollowup(lead) : null,
          onMasterUpload: teamMode && (!manager || lead.capabilities?.edit === true) ? () => void commit('master-upload') : null,
          masterReceipt: masterReceipts[lead.id] || null,
          firstResponsePanel: lead.firstResponse && h(FirstResponsePanel, { response: lead.firstResponse, busy,
            owner: teamMode && lead.owner?.id === data.person.id, confirming: confirming === lead.id, matching: matching === lead.id,
            candidates: visible.filter(item => lead.firstResponse.legacyIds?.includes(item.id)),
            onAsk: () => setConfirming(lead.id), onConfirm: () => void confirmReply(lead.id),
            onMatch: teamMode ? () => matchResponse(lead) : null,
            onConfirmMatch: conversationId => void confirmReply(lead.id, conversationId) }) }));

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
          const back = () => selectSection(admin ? '' : 'device');
          return section === 'device' ? (initialData?.desktopOnboarding
            ? h(DesktopWeComOnboarding, { onClose: async () => { await chatSync(); go('customers'); } })
            : h('div', { className: 'sales-set-stack' },
              h(SalesSetupPanel, { data, busy, feedback, onRefresh: () => void chatSync() }),
              h(CollectorPanel, { onClose: closeSettings, personId: data?.person?.id })))
            : section === 'status' ? h(StatusBlock)
            : section === 'my-followup-location' ? h(MyFollowupLocation, { personName: data?.person?.name })
            : section === 'business' ? readOnly(h(BusinessProfileSettings))
            : section === 'redline' ? h(RedlineBoard, { onCustomer(id) { go('customers'); setDetailPanel('status'); setDetailId(id); } })
            : section === 'quality' ? h(QualityReviews, { initialId: qualityId, people: new Map(leads.flatMap(item => item.owner?.id ? [[item.owner.id, item.owner.name]] : [])) })
            : section === 'employee-status' ? (companySetup ? h(EmployeeWorkbenchStatus) : caption('仅超级管理员可查看员工工作台状态。'))
            : section === 'accounts' ? h('div', { className: 'sales-set-stack' },
              companySetup && h(TeamBackfill),
              companySetup && h(TeamLoginSettings, { onCompanyLogin: () => selectSection('feishu') }),
              peopleAdmin && h(PeoplePanel, { currentPersonId: data?.person?.id, onChanged: chatSync, onClose: back }),
              !teamAccounts && h(OwnSalesAccount, { data }))
            : section === 'knowledge' ? h(SalesKnowledgePanel, { onClose: back })
            : section === 'ai' ? h('div', { className: 'sales-set-stack' }, readOnly(h(AiShadowSettings)), companySetup && h(FollowupSettings))
            : h(CollectorPanel, { onClose: closeSettings, personId: data?.person?.id });
        };
        const sections = onboardingPending ? settingsSections.filter(([id]) => id === 'device' || id === 'accounts')
          : settingsSections.filter(([id]) => !(retiredCollection && id === 'device'));
        const section = sectionAlias[settingsSection] || settingsSection || '';
        return h('div', { className: 'sales-native' }, h('style', null, styles),
          h(Modal, { title: '设置', variant: 'settings', onClose: closeSettings },
            setupError && caption(setupError, { role: 'alert' }),
            h(SetupWizard, { initial: companySetup ? data?.setup : null, admin: companySetup, section, sections,
              onSelect: selectSection, renderSection,
              onConnect: salesAccess && teamMode && data?.person && admin ? () => go('onboarding') : undefined,
              onClose: closeSettings, onLogout: teamMode ? onLogout : null, onSetupChanged: checkSetupComplete })));
      }
      if (onboardingPending || showSelfOnboarding) return h('div', { className: 'sales-native' }, h('style', null, styles),
        onboarding.steps?.length ? h(OnboardingSteps, { steps: onboarding.steps, name: data.person.name,
          onClose: onLogout, onRetry: onboarding.retry, onConnection: () => showSettings('collector'),
          onPrepareInstall: onboarding.prepareInstall, canEnterWorkbench: onboarding.canEnterWorkbench,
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
                canSyncWeCom: teamMode && Boolean(data?.person?.id && lead.owner?.id === data.person.id),
                onOpenDetail: () => { setDetailPanel('overview'); setDetailId(lead.id); },
                onOpenPhone: () => { setDetailPanel('phone'); setDetailId(lead.id); },
                // 聊天只靠截图入档：名下企微客户在工作区顶部直接上传，打开详情的「聊天记录」核对保存
                onUploadShots: teamMode && lead.capabilities?.edit === true && wecomCustomerId(lead.id)
                  ? () => { setDetailPanel('chat'); setDetailId(lead.id); } : undefined,
                phoneUnavailable: data?.transcriptionAvailable === false }))),
          detailModal);
      }

      const page = (() => {
        if (data?.bootstrap && (subView === 'master' || tab === 'customers' || tab === 'first')) {
          return feedback?.error ? quietButton('重新读取客户', { disabled: busy, onClick: () => void chatSync() })
            : caption('正在读取客户…', { role: 'status' });
        }
        if (tab === 'first') {
          const rows = data?.firstResponseToday || [];
          const summary = data?.firstResponseTodayTotals;
          const today = visible.filter(item => item.wecom && dateKey(item.firstResponse?.enteredAt || item.enteredAt) === todayKey());
          const replied = today.filter(item => item.firstResponse?.state === 'replied');
          const durations = replied.map(item => item.firstResponse.minutes).filter(Number.isFinite).sort((a, b) => a - b);
          const mid = Math.floor(durations.length / 2);
          const average = summary ? summary.averageMinutes : durations.length
            ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length * 10) / 10 : null;
          const median = summary ? summary.medianMinutes : durations.length % 2 ? durations[mid] : (durations[mid - 1] + durations[mid]) / 2;
          const unknown = rows.reduce((total, row) => total + (row.unknown || 0), 0);
          const overdue = rows.reduce((total, row) => total + (row.overdue || 0), 0);
          return h(Fragment, null,
            h('div', { className: 'sales-stats', 'data-columns': 4 },
              stat('今天要计时的新客户', summary ? summary.cohort.intake + summary.cohort.handoff : today.length,
                summary ? '新加 ' + summary.cohort.intake + ' · 转交来 ' + summary.cohort.handoff + ' · 已回复 ' + (summary.replied ?? 0) : '已回复 ' + replied.length),
              stat('平均多久回复', average == null ? '—' : average + ' 分钟', average == null ? '今天还没有回复记录' : '一半客户在 ' + median + ' 分钟内得到回复'),
              stat('今天超时没回', overdue, overdue ? '超过规定时间还没回' : '没有超时'),
              stat('还没确认回没回', unknown, unknown ? '系统看不出回没回，需要你点一下' : '都确认了')),
            summary && today.length > summary.cohort.intake + summary.cohort.handoff && caption('今天企微一共加了 ' + today.length +
              ' 位，其中 ' + (today.length - summary.cohort.intake - summary.cohort.handoff) + ' 位不计时：下班时间加的，或开通提醒之前就在的老客户。'),
            h('div', { className: 'sales-section-title' }, h('h3', null, '等你回复')),
            waiting.length ? h('ul', { className: 'sales-items' }, ...waiting.map(item => {
              const state = customerState(item);
              const own = item.owner?.id === data?.person?.id;
              const possible = item.firstResponse.reason === 'possible-reply';
              return h('li', { key: item.id, className: 'sales-item sales-first-row' },
                avatarTile(item.name),
                h('span', { className: 'sales-item-main' },
                  h('span', { className: 'sales-item-title' }, h('span', null, item.name)),
                  h('span', { className: 'sales-item-desc' }, [item.source, addedAtLabel(item.firstResponse.enteredAt || item.enteredAt) +
                    (item.firstResponse.cohort === 'handoff' ? ' 转交过来' : ' 加的好友'), manager && item.owner?.name].filter(Boolean).join(' · ')),
                  possible && h('span', { className: 'sales-actions' }, pill('好像回过了，确认一下', 'orange'))),
                h('span', { className: 'sales-item-side' },
                  h('span', { className: 'sales-pill', 'data-tone': state.tone }, state.text),
                  h('span', { className: 'sales-actions' },
                    own && (possible
                      ? quietButton('看看对话', { onClick: () => matchResponse(item) })
                      : quietButton(confirming === item.id ? '确认已回复' : '我已回复', { disabled: busy,
                        onClick: () => confirming === item.id ? void confirmReply(item.id) : setConfirming(item.id) })),
                    quietButton('打开客户', { className: 'sales-button sales-small-button sales-primary', onClick: () => { go('customers'); openCustomer(item.id); } }))));
            })) : h('p', { className: 'sales-empty' }, '没有等你回复的客户。'),
            h('div', { className: 'sales-section-title' }, h('h3', null, '今天已经回复的')),
            replied.length ? h('div', null, ...replied.map(item => h('div', { key: item.id, className: 'sales-list-line' },
              h('button', { className: 'sales-back', type: 'button', onClick: () => { go('customers'); openCustomer(item.id); } }, item.name),
              h('span', { className: 'sales-label' }, addedAtLabel(item.firstResponse.enteredAt || item.enteredAt) +
                (item.firstResponse.cohort === 'handoff' ? ' 转交过来' : ' 加的好友')),
              h('span', { className: item.firstResponse.minutes >= 15 ? 'sales-warning' : 'sales-positive' }, item.firstResponse.minutes + ' 分钟后回复'))))
              : caption('今天还没有回复记录。'),
            rows.length > 0 && h('details', { className: 'sales-disclosure' }, h('summary', null, '看每个人今天回得怎么样'),
              h(FirstResponseReport, { rows })),
            h('div', { className: 'sales-toolbar' }, caption('只算工作时间；下班后加的客户，从第二天上班开始计时。'),
              quietButton('刷新', { disabled: busy, onClick: () => void chatSync() })));
        }
        if (tab === 'boss' && boardAccess) {
          return h(BossBoard, { onCustomer: id => { go('customers'); openCustomer(id); }, qualityId, onQuality: setQualityId });
        }
        if (tab === 'team' && !subView) {
          return manager && h(TeamDashboard, { data, admin, masterName,
            onCustomer: id => { go('customers'); openCustomer(id); },
            onClaims: () => go('claims'), onSettings: section => showSettings(section === 'wecom' && !companySetup ? 'connection' : section),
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
        if (tab === 'claims') {
          return h(CustomerClaims, { leads, manager, inline: true,
            target: visible.find(item => item.id === matching), onChanged: async id => {
              await refresh();
              if (id) setMatching('');
            } });
        }
        // 客户列表
        return h(Fragment, null,
          h('div', { className: 'sales-toolbar' },
            h('div', { className: 'sales-chips', role: 'group', 'aria-label': '客户状态筛选' },
              ...Object.entries({ current: '全部在跟', response: '还没回复', following: '跟进中', reactivate: '待二次激活', closed: '已结束', first: '刚加上' }).map(([key, label]) => h('button', { key, type: 'button', className: 'sales-chip',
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
            : h('p', { className: 'sales-empty' }, data ? (query ? '没有找到符合条件的客户。' : '暂无「' + (queueLabels[queueFilter] || '待首响') + '」客户。') : '正在读取客户…'),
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
              teamMode && !manager && !retiredCollection && h(CollectionPill, { revision: data, collection: data?.collection }),
              teamMode && data?.person && !retiredCollection && (admin || !onboarding.complete) && button('连接本机企微', { onClick: () => go('onboarding') }),
              button(busy ? '刷新中…' : '刷新', { disabled: busy || !data, onClick: () => void chatSync() })),
            data?.boardOnly && h('a', { href: '/sales/team?bind=1' }, '绑定企微')),
          tab === 'customers' && !retiredCollection && onboarding.canEnterWorkbench && !onboardingComplete(onboarding.steps) &&
            h(FirstCollectionBanner, { steps: onboarding.steps, refresh: onboarding.retry, onProgress: () => go('onboarding') }),
          !retiredCollection && onboarding.batch && h(BackfillCard, { batch: onboarding.batch, onClaims: () => go('claims'), onDevices: () => showSettings('device') }),
          data?.upgradeMessage && h('p', { className: 'sales-banner', 'data-tone': 'orange', role: 'status' }, data.upgradeMessage),
          manager && data?.localIdentityPending > 0 && h('p', { className: 'sales-banner' },
            '有 ', h('strong', null, data.localIdentityPending), ' 位本机导入客户还没统一身份，在「待认领」里处理。'),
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
