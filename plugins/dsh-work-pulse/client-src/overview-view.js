    function OverviewView({ overview, viewer, personId, members, inspect, refresh, day }) {
      const [showPrevious, setPrevious] = useState(true);
      const [pairing, setPairing] = useState(false);
      const [pairId, setPairId] = useState('');
      const [code, setCode] = useState('');
      const [requested, setRequested] = useState({});
      const action = useAction();
      const own = personId === viewer.personId;
      const team = viewer.permissions?.includes('work-pulse:team:read');
      function devicePatch(device, policy) {
        return action.run(async () => {
          await request('/devices/' + idPath(device.deviceId) + '/policy', { method: 'PATCH', body: policy });
          setRequested(prev => ({ ...prev, [device.deviceId]: { ...prev[device.deviceId], ...policy } }));
          refresh();
        }, '设备策略已提交。');
      }
      const devices = overview.devices || [];
      const stats = overview.stats || {};
      const records = useResource(query('/timeline', { from: shiftDay(day, -2), to: day, personId }));
      const days = records.data && countDays(overview.days || [], rowsOf(records.data, 'entries'));
      return box('stack',
        row(h('span', { className: 'wp-privacy' }, icon('shield'), '截图分析后即刻销毁 · 敏感应用自动跳过'),
          team && select('选择员工', personId, id => inspect(id, 'overview'),
            [[viewer.personId, viewer.displayName + '（我）'], ...members.filter(m => m.personId !== viewer.personId).map(m => [m.personId, m.displayName || m.name])])),
        card('工作概览', muted(overview.person?.displayName || day),
          overview.summaryText && box('summary', overview.summaryText),
          kpis([['记录条数', stats.entryCount], ['专注时长', hours(stats.activeSeconds)], ['主要工作', stats.primaryCategory ? category(stats.primaryCategory) : '—']])),
        card('时段热力', check('展示前两日时段热力', showPrevious, setPrevious),
          resourceState(records), days && h(HourGrid, { days: showPrevious ? days : days.slice(-1), compact: true })),
        card('已连接的电脑与显示器', row(button('刷新设备', refresh), own && button('配对新电脑', () => setPairing(true))),
          devices.length ? box('devices', ...devices.map(device => {
            const policy = requested[device.deviceId] || {};
            const paused = policy.paused ?? device.paused;
            const enabled = d => policy.enabledDisplays ? policy.enabledDisplays.includes(d.id) : !!d.enabled;
            const pending = paused !== device.paused || device.displays?.some(d => enabled(d) !== !!d.enabled);
            return h('article', { className: 'wp-device', key: device.deviceId },
              box('card-head', row(icon('apps'), h('h3', null, device.deviceName)), pill(device.paused ? '已暂停' : device.online ? '在线' : '离线', device.online && !device.paused ? 'ok' : '')),
              row(pill('L1 · 活动记录'), pill('L2 · ' + (device.l2Enabled ? device.l2Status || '已开启' : '已关闭')),
                pending && pill('等待电脑应用'), own && button(paused ? '恢复记录' : '暂停记录', () => devicePatch(device, { paused: !paused }), { disabled: action.busy })),
              ...(device.displays || []).map(display => h('div', { key: display.id, className: 'wp-display' },
                check(display.label || display.id, enabled(display), checked => devicePatch(device, {
                  enabledDisplays: device.displays.filter(d => d.id === display.id ? checked : enabled(d)).map(d => d.id),
                }), !own || action.busy), muted(display.width + ' × ' + display.height))));
          })) : empty('还没有已配对的电脑。')),
        feedback(action),
        own && pairing && h(Dialog, { title: '配对新电脑', close: () => setPairing(false) },
          box('stack', muted('在电脑助手中查看配对编号和短码，核对后批准连接。'),
            field('配对编号', input(pairId, setPairId)), field('配对短码', input(code, setCode, { autoComplete: 'one-time-code' })),
            primary('批准配对', () => action.run(async () => {
              await request('/pairings/' + idPath(pairId.trim()) + '/approve', { method: 'POST', body: { shortCode: code.trim() } });
              setPairing(false); setPairId(''); setCode(''); refresh();
            }, '配对已批准。'), !pairId.trim() || !code.trim() || action.busy), feedback(action))));
    }
