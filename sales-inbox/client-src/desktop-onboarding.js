    function useAutomaticCollection(enabled) {
      const [automatic, setAutomatic] = useState(false);
      useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        async function refresh() {
          try {
            const response = await fetch('/sales/desktop/collection-status', { signal: controller.signal });
            if (response.ok) setAutomatic((await response.json()).automatic === true);
          } catch (error) {
            if (!controller.signal.aborted) setAutomatic(false);
          }
        }
        void refresh();
        const timer = window.setInterval(refresh, 2000);
        return () => { controller.abort(); window.clearInterval(timer); };
      }, [enabled]);
      return automatic;
    }

    function DesktopWeComOnboarding({ onClose }) {
      const endpoint = '/sales/desktop/wecom-onboarding';
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [action, setAction] = useState('');
      const [accounts, setAccounts] = useState(null);
      const [accountId, setAccountId] = useState('');
      const [accountNotice, setAccountNotice] = useState('');
      const [identityForm, setIdentityForm] = useState({ name: '', company: '' });
      const [device, setDevice] = useState(null);
      const [review, setReview] = useState(false);
      const [selected, setSelected] = useState([]);
      const automatic = useAutomaticCollection(new URLSearchParams(location.search).get('desktop') === '1');
      const collectorWaiting = ['collector-running', 'collector-unknown'].includes(state?.phase);
      const busy = Boolean(action) || collectorWaiting || ['collecting', 'uploading'].includes(state?.phase);

      async function request(command, fields = {}) {
        const response = await fetch(endpoint, command ? { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ command, ...fields }) } : undefined);
        checkSession(response);
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '连接暂不可用，请重试。');
        return result;
      }

      useEffect(() => {
        let active = true;
        request().then(result => { if (active) setState(result); })
          .catch(caught => { if (active) setError(caught.message); });
        return () => { active = false; };
      }, []);

      useEffect(() => {
        if (!busy) return;
        let active = true;
        const timer = window.setInterval(() => {
          request().then(result => {
            if (active) { setState(result); setError(''); }
          }).catch(caught => { if (active) setError(caught.message); });
        }, 1200);
        return () => { active = false; window.clearInterval(timer); };
      }, [busy]);

      useEffect(() => {
        if (state?.phase === 'collector-ready') void run('finish-read');
      }, [state?.phase]);

      async function run(command, fields) {
        if (command !== 'cancel') setAction(command);
        setError('');
        try {
          const result = await request(command, fields);
          setState(result);
          if (result.device) setDevice(result.device);
          if (result.clientOpened) setDevice({ installed: true, opened: true });
          if (result.availableAccounts) {
            setDevice(null);
            setAccounts(result.availableAccounts);
            setAccountId(result.availableAccounts.length === 1 && !result.availableAccounts[0].needsIdentity
              ? result.availableAccounts[0].id : '');
            setAccountNotice(result.accountNotice || '');
            const pending = result.availableAccounts.find(item => item.canName);
            setIdentityForm({ name: pending?.hasName ? pending.label : '', company: pending?.organization || '' });
          } else if (['connect', 'read-account', 'finish-read', 'sync'].includes(command) &&
            result.phase === 'awaiting-confirmation' && result.sources.length === 1) {
            const item = result.sources[0];
            setAccounts(null);
            setDevice(null);
            setIdentityForm({ name: item.hasName ? item.label : '', company: item.organization || '' });
          }
          setReview(false);
          setSelected([]);
        } catch (caught) {
          setError(caught.message);
        } finally {
          if (command !== 'cancel') setAction('');
        }
      }

      const sources = state?.sources ?? [];
      const candidate = sources.length === 1 ? sources[0] : sources.find(item => item.key === state?.selected);
      const receipt = state?.receipt;
      const unknown = candidate?.unknown ?? [];
      const sourcePending = sources.length > 0 && !receipt;
      const key = candidate?.key;
      const picking = accounts !== null;
      const listing = action === 'list-accounts';
      const identifying = action === 'identify-account' || action === 'name-account';
      const opening = action === 'open-client';
      const reading = collectorWaiting || state?.phase === 'collecting' ||
        (['connect', 'read-account', 'finish-read', 'sync'].includes(action) && state?.phase !== 'uploading');
      const step = reading || picking || listing ? 0 : busy ? 2 : sourcePending ? 1 : state?.active || receipt ? 2 : 0;
      const steps = ['读取本机企微', '确认工作账号', '同步客户和聊天'];
      const hint = (value, props = {}) => h('p', { className: 'wecom-setup__hint', ...props }, value);
      const quiet = (value, onClick) => button(value, { className: 'wecom-setup__link', onClick });
      const profileValue = (item, field) => field === 'name' && item.hasName ? item.label
        : field === 'company' && item.organization ? item.organization : identityForm[field];
      const profileComplete = item => ['name', 'company'].every(field => profileValue(item, field).trim());
      let title = '连接本机企业微信';
      let detail = '工作台会自动识别这台电脑上的企业微信账号。';
      const openPicker = () => void run('list-accounts');
      const connect = () => void run('connect');
      let primary = ['连接本机企微', connect, !state && !error];
      if (step === 1) {
        title = '确认工作账号';
        detail = candidate?.needsIdentity ? '根据电脑企微的个人资料补齐姓名和公司，再确认同步。'
          : '确认这是你的工作账号后，客户资料和单聊消息会同步到公司工作台。';
        primary = ['确认并开始同步', () => void run('confirm', { source: key, ...identityForm }),
          !key || (candidate?.needsIdentity && !profileComplete(candidate))];
      } else if (step === 2) {
        title = '企业微信已连接';
        detail = '可以同步最新聊天，或进入我的客户继续跟进。';
        primary = ['同步最新记录', () => void run('sync')];
        if (receipt && !state?.resumable) {
          title = state.imported ? '同步完成' : state.requiresReview ? '有会话待核对' : '本次未识别到可同步客户';
          detail = state.imported ? '本次同步结果如下，可到客户卡查看聊天。'
            : state.requiresReview ? '本机读取已完成。请先核对会话，确认是外部客户后再同步。' : '可以重新读取本机工作账号。';
          primary = ['进入我的客户', onClose];
        }
        if (state?.resumable) {
          title = '同步待继续';
          detail = '已同步的数据会保留，重试将继续发送未完成的内容。';
          primary = ['重试未完成部分', () => void run('resume')];
        }
        if (review) {
          title = '核对待识别会话';
          detail = '勾选你确认属于外部客户的单聊。';
          primary = ['同步已确认的客户', () => void run('recognize', { conversations: selected }), !selected.length];
        }
      }
      if (busy) {
        title = opening ? '正在打开企业微信' : identifying ? '正在处理本机账号资料' : listing ? '正在识别本机账号'
          : collectorWaiting ? '等待本机采集状态' : reading ? '正在读取本机企微' : '正在同步客户和聊天';
        detail = collectorWaiting ? '页面会继续核对本机状态。你可以先回到客户工作台。'
          : opening ? '请在电脑企业微信里登录你的工作账号。'
            : identifying ? '这一步只处理本机账号资料。' : listing ? '正在检查这台电脑上的企微账号。'
              : reading ? '历史消息较多时，本机读取会继续进行。完成后会显示账号供你核对。' : '同步进度以公司工作台的回执为准。';
      }
      const collectorEnded = !busy && state?.phase === 'collector-ended';
      if (collectorEnded) {
        title = '本机采集已结束';
        detail = state.stage;
        primary = ['重新连接本机企微', connect];
      }
      if (picking && !busy) {
        title = '选择本机企微账号';
        detail = '按姓名和公司选择工作账号。首次使用的账号可以先识别资料。';
        primary = accounts.length ? ['读取所选账号', () => void run('read-account', { accountId }), !accountId]
          : ['已登录，继续', connect];
      }
      if (device && !busy) {
        title = device.installed ? '在电脑企微登录工作账号' : '请在电脑上安装企业微信';
        detail = device.installed ? '企微登录后，回到这里继续。'
          : '安装腾讯官方的 Windows 企业微信后，打开并登录工作账号。';
        primary = device.installed && !device.opened
          ? ['打开企业微信', () => void run('open-client')] : ['已登录，继续', connect];
      }
      const metrics = receipt ? [
        ['新增客户', receipt.newCustomers], ['更新客户', receipt.updatedCustomers],
        ['待认领会话', receipt.pendingClaim || 0],
        ['新增消息', receipt.newMessages], ['已存在消息', receipt.existingMessages],
      ] : [];
      const accountDetails = item => h(Fragment, null,
        h('strong', null, item.label),
        h('small', null, [item.organization, item.linked ? '当前关联' : '', item.userNamed ? '手动补全' : '',
          '编号 ' + item.code, item.needsIdentity && item.lastAt ? '本机记录更新 ' + when(item.lastAt) : ''].filter(Boolean).join(' · ')));
      const editIdentity = (item, field, label) => h('label', null, label,
        h('input', { className: 'sales-button', value: profileValue(item, field), maxLength: 100,
          readOnly: field === 'name' ? item.hasName : Boolean(item.organization),
          onChange: event => setIdentityForm({ ...identityForm, [field]: event.target.value }) }));
      return h('section', { className: 'wecom-setup', 'aria-labelledby': 'wecom-setup-title' },
        h('div', { className: 'wecom-setup__card' },
          h('aside', { className: 'wecom-setup__rail' },
            h('div', { className: 'wecom-setup__brand' }, h('strong', null, '销售工作台'), h('span', null, '企微接入')),
            h('ol', { className: 'wecom-setup__steps', 'aria-label': '接入步骤' },
              ...steps.map((label, index) => h('li', { key: label, className: 'wecom-setup__step',
                'aria-current': step === index ? 'step' : undefined, 'data-done': index < step },
              h('span', { className: 'wecom-setup__indicator', 'aria-hidden': true }, index < step ? '✓' : index + 1),
              h('b', null, label)))),
            h('p', { className: 'wecom-setup__rail-note' }, '确认账号后才会向公司工作台同步。')),
          h('div', { className: 'wecom-setup__main' },
            h('h2', { id: 'wecom-setup-title' }, title),
            h('p', { className: 'wecom-setup__lead' }, detail),
            h('div', { className: 'wecom-setup__body' },
              error && h('p', { className: 'wecom-setup__notice', role: 'alert', 'data-error': true }, error),
              !error && !busy && !state && h('p', { className: 'wecom-setup__notice', role: 'status' }, '正在检查接入状态…'),
              busy && h('p', { className: 'wecom-setup__notice', role: 'status' },
                identifying ? '正在核对或保存本机资料…'
                  : listing ? '正在查找本机账号…' : state?.stage || (reading ? '正在读取本机记录…' : '正在准备同步…')),
              !busy && picking && !device && h(Fragment, null,
                accountNotice && h('p', { className: 'wecom-setup__notice', role: 'status' }, accountNotice),
                accounts.length ? h('div', { className: 'wecom-setup__choices', role: 'radiogroup', 'aria-label': '本机企微账号' },
                  ...accounts.map(item => item.needsIdentity
                    ? h('div', { className: 'wecom-setup__account', key: item.id },
                      accountDetails(item),
                      item.canName ? h('div', { className: 'wecom-setup__identity-form' },
                        hint('请按企微个人资料核对并补全。'),
                        editIdentity(item, 'name', '企微姓名'),
                        editIdentity(item, 'company', '公司名称'),
                        button('保存本机资料', { className: 'wecom-setup__link wecom-setup__identify',
                          disabled: !profileComplete(item),
                          onClick: () => void run('name-account', { accountId: item.id, ...identityForm }) }))
                        : h(Fragment, null,
                          hint('先在电脑企微登录这个账号，再识别姓名和公司。'),
                          button('识别账号资料', { className: 'wecom-setup__link wecom-setup__identify',
                            onClick: () => void run('identify-account', { accountId: item.id }) })))
                    : h('label', { className: 'wecom-setup__account wecom-setup__choice', key: item.id },
                    h('input', { type: 'radio', name: 'local-wecom-account', checked: accountId === item.id,
                      onChange: () => setAccountId(item.id) }),
                    h('span', null, accountDetails(item)))))
                  : h('p', { className: 'wecom-setup__notice', role: 'status' }, '暂时没有找到本机账号。请在这台电脑登录企业微信，再重新识别。')),
              !busy && !picking && !device && sourcePending && candidate && h('div', { className: 'wecom-setup__account' },
                hint('本机识别'),
                h('strong', null, candidate.label),
                (candidate.organization || candidate.code) && h('small', null,
                  [candidate.organization, candidate.code && '编号 ' + candidate.code].filter(Boolean).join(' · ')),
                candidate.lastAt && h('small', null, '最近记录 ' + when(candidate.lastAt)),
                hint('读取 ' + candidate.messages + ' 条单聊文字 · ' + candidate.customers + ' 位可识别客户' +
                  (unknown.length ? ' · ' + unknown.length + ' 段会话待核对' : '')),
                candidate.needsIdentity && h('div', { className: 'wecom-setup__identity-form' },
                  editIdentity(candidate, 'name', '企微姓名'),
                  editIdentity(candidate, 'company', '公司名称'))),
              !busy && !picking && !sourcePending && !review && state?.active && h('div', { className: 'wecom-setup__account' },
                hint('已关联的工作账号'), h('strong', null, state.active.label)),
              !busy && !picking && !collectorEnded && receipt && !review && h(Fragment, null,
                h('dl', { className: 'wecom-setup__receipt', 'aria-label': '同步结果' },
                  ...metrics.map(([label, value]) => h('div', { className: 'wecom-setup__metric', key: label },
                    h('dt', null, label), h('dd', null, value)))),
                unknown.length > 0 && h('div', { className: 'wecom-setup__notice' },
                  hint(unknown.length + ' 段会话待识别，确认是外部客户后再同步。'),
                  quiet('批量核对待识别会话', () => setReview(true))),
                receipt.pendingClaim > 0 && hint('请在客户区打开「待认领会话」核对归属。'),
                receipt.failures.length > 0 && h('div', { className: 'wecom-setup__notice', 'data-error': true },
                  h('p', null, receipt.failures.length + ' 个批次未同步成功'),
                  ...receipt.failures.slice(0, 3).map((item, index) => h('p', { key: index }, (item.customer || '该会话') + ' · ' + item.message)))),
              !busy && review && h('div', { className: 'wecom-setup__review' },
                h('div', { className: 'wecom-setup__review-list' },
                  ...unknown.map(item => h('label', { key: item.conversation },
                    h('input', { type: 'checkbox', checked: selected.includes(item.conversation),
                      onChange: event => setSelected(current => event.target.checked ? [...current, item.conversation]
                        : current.filter(id => id !== item.conversation)) }), item.name || '未命名会话'))))),
            h('div', { className: 'wecom-setup__footer' },
              h('div', { className: 'sales-actions' },
                busy ? (listing || opening ? null : collectorWaiting ? quiet('进入我的客户', onClose) : quiet('停止后续操作', () => void run('cancel')))
                  : device ? h(Fragment, null, quiet('进入我的客户', onClose),
                    device.installed && !device.opened && quiet('已登录，继续', connect))
                  : picking ? h(Fragment, null, quiet('返回', () => { setAccounts(null); setError(''); }),
                    accounts.length > 0 && quiet('重新识别', openPicker)) : review
                  ? quiet('返回同步结果', () => setReview(false))
                  : h(Fragment, null,
                    primary[0] !== '进入我的客户' && quiet('进入我的客户', onClose),
                    error && !state?.active && quiet('打开企业微信', () => void run('open-client')),
                    !state?.resumable && !collectorEnded && (state?.active || sourcePending) &&
                      quiet(state?.active ? '更换账号' : '重新选择账号', openPicker),
                    !automatic && receipt && !state.resumable && quiet('同步最新记录', () => void run('sync')))),
              !busy && button(automatic ? '自动采集中' : primary[0], {
                className: 'wecom-setup__primary', onClick: primary[1], disabled: automatic || primary[2],
              })))));
    }

