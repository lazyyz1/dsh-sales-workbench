
    // ── 工作台外壳：弹窗、测试实例标识、员工引导、设置向导（接口见 r4-api-contract.md） ──
    async function salesApi(name, body, signal) {
      const response = await fetch(teamApi + name, body ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
      } : { signal });
      checkSession(response);
      let data = {};
      try { data = await response.json(); } catch { data = {}; }
      if (!response.ok) {
        throw Object.assign(new Error(data.error || '暂时不可用，请稍后重试'), { code: data.code, status: response.status });
      }
      return data;
    }

    const toneOf = state => ({ ok: 'green', warn: 'orange', error: 'red', todo: '' })[state] || '';
    const stateText = { ok: '已完成', warn: '需留意', error: '有问题', todo: '待配置' };
    const pill = (text, tone = '', props = {}) => h('span', { className: 'sales-pill', 'data-tone': tone, ...props }, text);

    function CloseButton({ onClose }) {
      return onClose && h('button', { type: 'button', className: 'sales-icon-button', 'aria-label': '关闭', onClick: onClose },
        icon('M6 6l12 12M18 6L6 18')());
    }

    function Modal({ title, onClose, children, variant }) {
      const dialog = useRef(null);
      useEffect(() => {
        const node = dialog.current;
        if (node) {
          node.showModal();
          node.focus({ preventScroll: true });
        }
        return () => node?.close();
      }, []);
      return h('dialog', { className: 'sales-modal-box', 'data-variant': variant, 'aria-label': title, ref: dialog,
        onCancel: event => { event.preventDefault(); onClose?.(); },
        onClick: event => { if (event.target === event.currentTarget) onClose?.(); } }, children);
    }

    function SandboxBanner({ sandbox }) {
      if (!sandbox) return null;
      return h('p', { className: 'sales-banner', 'data-tone': 'orange', role: 'status' },
        h('strong', null, '测试实例'), '不会写入飞书、不会发企微和飞书消息，被拦下的操作在「设置 → 测试实例记录」里能看到。');
    }

    const onboardingLabels = {
      feishu: ['飞书登录', '确认你是公司的人'],
      wecom: ['绑定企业微信', '用自己的企微扫一下'],
      installer: ['安装采集助手', '在你的电脑上自动同步企微聊天，用于判断首响和写日报'],
      collector: ['安装采集助手', '在你的电脑上自动同步企微聊天，用于判断首响和写日报'],
      ready: ['开始使用', '新客户进来会在飞书提醒你'],
    };
    const sampleOnboarding = [
      { id: 'feishu', status: 'done', message: '已确认你是公司的人' },
      { id: 'wecom', status: 'done', message: '已绑定：孙晓（企微）' },
      { id: 'collector', status: 'todo', download: '/sales/team-api/collector?download=1' },
      { id: 'ready', status: 'todo' },
    ];
    const stepDone = step => ['done', 'verified'].includes(step.status);
    const onboardingComplete = steps => Boolean(steps?.length && steps.every(stepDone));
    const needsAdminSetup = data => (data?.role === 'admin' || data?.peopleAdmin === true) && data?.setupComplete === false;
    function actionUrl(value) {
      if (!value || typeof value !== 'string') return null;
      try { return new URL(value, window.location?.href || 'http://localhost'); } catch { return null; }
    }

    function onboardingAction(step) {
      const fallback = step.id === 'wecom' ? { label: '去绑定', type: 'bind' }
        : step.download ? { label: '下载采集助手', href: step.download } : null;
      const provided = step.action;
      if (!provided) return fallback;
      const action = typeof provided === 'string' ? { type: provided } : provided;
      const href = action.href || action.url || action.path || action.download;
      return { ...action, href, label: action.label || action.title || fallback?.label || '继续' };
    }

    function OnboardingSteps({ steps: supplied, initial, name, preview = false, onClose, onRetry, onConnection }) {
      const steps = supplied || initial;
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      if (!steps?.length || onboardingComplete(steps)) return null;
      const current = steps.find(step => !stepDone(step));
      const remaining = steps.filter(step => !stepDone(step)).length;
      const primary = { className: 'sales-button sales-primary' };
      function renderAction(step) {
        const action = onboardingAction(step);
        if (!action) return null;
        if (preview) return h('span', { className: 'sales-button sales-primary', 'aria-disabled': true }, action.label);
        const type = action.type || action.kind || action.id;
        const href = actionUrl(action.href);
        if (href && ['http:', 'https:'].includes(href.protocol) && action.method?.toUpperCase() !== 'POST') {
          return h('a', { ...primary, href: action.href, ...(type === 'download' && { download: true }) }, action.label);
        }
        if (['bind', 'bind-wecom', 'wecom-bind', 'rebind'].includes(type)) return button(action.label, { ...primary,
          onClick: () => window.dispatchEvent(new Event('sales-binding-required')) });
        const endpoint = href || actionUrl(action.endpoint);
        if (action.method?.toUpperCase() === 'POST' && endpoint?.origin === window.location.origin &&
          endpoint.pathname.startsWith(teamApi)) return button(action.label, { ...primary, disabled: busy, onClick: async () => {
          setBusy(true);
          setError('');
          try {
            await salesApi(endpoint.pathname.slice(teamApi.length) + endpoint.search, action.body || {});
            await onRetry?.();
          } catch (failure) { setError(failure.message); }
          finally { setBusy(false); }
        } });
        if (['install', 'collector', 'connection'].includes(type) && onConnection) return button(action.label, { ...primary, onClick: onConnection });
        return button(action.label, { ...primary, onClick: onRetry });
      }
      return h('main', { className: 'sales-onboarding', 'aria-label': '员工首次登录' },
        h('div', { className: 'sales-onboarding-inner' },
          h('header', null, h('h1', null, '欢迎' + (name ? '，' + name : '')),
            caption('还差 ' + remaining + ' 步就能开始用。每一步只需要扫码或点一下。')),
          h('ol', { className: 'sales-items sales-onboarding-steps' },
            ...steps.map((step, index) => {
              const [title, description] = onboardingLabels[step.id] || [step.id, ''];
              const done = stepDone(step);
              const active = step === current;
              const message = step.message || step.description || (step.status === 'pending-verify' ? '等待核验企业微信账号'
                : step.status === 'mismatch' ? '当前企业微信账号和绑定的工作账号不同' : description);
              return h('li', { key: step.id, 'data-step-state': done ? 'done' : active ? 'current' : 'later',
                'aria-current': active ? 'step' : undefined },
                h('span', { className: 'sales-onboarding-mark', 'aria-hidden': true }, done ? '✓' : index + 1),
                h('span', { className: 'sales-item-main' }, h('strong', null, step.title || title), h('small', null, message)),
                done ? h('span', { className: 'sales-positive' }, '已完成') : active && renderAction(step));
            })),
          steps.some(step => ['collector', 'installer'].includes(step.id) && !stepDone(step)) && h('section', { className: 'sales-soft-card sales-onboarding-help' },
            h('h3', null, '安装采集助手只要三下'),
            h('ol', null, h('li', null, '点上面的「下载采集助手」'),
              h('li', null, '双击下载好的「安装采集助手」，不用填任何东西'),
              h('li', null, '浏览器自动打开，点「这是我的电脑」，等待右下角图标变绿'))),
          error && caption(error, { role: 'alert' }),
          preview ? h('div', { className: 'sales-actions' }, caption('示例员工的开通进度'), quietButton('返回设置', { onClick: onClose }))
            : h('div', { className: 'sales-actions' }, quietButton('刷新开通状态', { onClick: onRetry }),
              onConnection && quietButton('接入检查', { onClick: onConnection }), quietButton('退出登录', { onClick: onClose }))));
    }

    function useOnboarding(enabled) {
      const [state, setState] = useState({ steps: null, error: '' });
      const [revision, setRevision] = useState(0);
      const complete = onboardingComplete(state.steps);
      useEffect(() => {
        if (!enabled || complete) return;
        const controller = new AbortController();
        let reading = false;
        async function load() {
          if (reading) return;
          reading = true;
          try {
            const result = await salesApi('onboarding', null, controller.signal);
            if (!controller.signal.aborted) setState({ steps: Array.isArray(result.steps) ? result.steps : [], error: '' });
          } catch (failure) {
            if (!controller.signal.aborted) setState(current => ({ ...current,
              ...(failure.status === 404 ? { steps: [], error: '' } : { error: failure.message }) }));
          } finally { reading = false; }
        }
        void load();
        const timer = window.setInterval(load, 15000);
        const onFocus = () => { if (!document.hidden) void load(); };
        window.addEventListener('focus', onFocus);
        return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
      }, [enabled, complete, revision]);
      return { ...state, complete, retry: () => setRevision(value => value + 1) };
    }

    async function copyText(value) {
      try { await navigator.clipboard.writeText(value); return true; } catch { return false; }
    }

    function CopyRow({ label, value }) {
      const [done, setDone] = useState('');
      return h('div', { className: 'sales-setting-row' },
          h('span', null, h('span', null, label), label === '当前出口 IP' &&
            h('small', null, '复制后填到企微后台：应用管理 → 自建应用 → 企业可信 IP')),
        h('span', { className: 'sales-actions' },
          h('code', { style: { fontSize: '13px', background: 'var(--soft)', borderRadius: '8px', padding: '4px 8px', overflowWrap: 'anywhere' } }, value),
          button(done || '复制', { onClick: async () => {
            setDone(await copyText(value) ? '已复制' : '请手动复制');
            window.setTimeout(() => setDone(''), 2000);
          } })));
    }

    function initialValues(fields = []) {
      return Object.fromEntries(fields.map(field => [field.key,
        field.type === 'secret' ? '' : field.type === 'toggle' ? Boolean(field.value) : field.value ?? '']));
    }

    function SetupField({ field, value, onChange, disabled }) {
      const id = 'setup-' + field.key;
      const common = { id, name: field.key, disabled };
      let control;
      if (field.type === 'toggle') {
        control = h('input', { ...common, type: 'checkbox', checked: Boolean(value), onChange: event => onChange(event.target.checked) });
      } else if (field.type === 'select') {
        control = h('select', { ...common, value: value ?? '', onChange: event => onChange(event.target.value), style: { width: '260px' } },
          ...(field.options || []).map(option => h('option', { key: option.value, value: option.value }, option.label)));
      } else {
        const secretSet = field.type === 'secret' && field.value?.set;
        control = h('input', {
          ...common, autoComplete: 'off', value: value ?? '', style: { width: '260px', height: '32px' },
          type: field.type === 'secret' ? 'password' : ['number', 'time'].includes(field.type) ? field.type : 'text',
          placeholder: field.type === 'secret' ? (secretSet ? '已填写，留空表示不修改' : '请粘贴') : '',
          onChange: event => onChange(event.target.value),
        });
      }
      return h('div', { className: 'sales-setting-row' },
        h('label', { htmlFor: id }, h('span', null, field.label + (field.required ? ' *' : '')), field.help && h('small', null, field.help)),
        control);
    }

    function SetupStep({ step, onStep, sandbox, onPrevious, onPreview }) {
      const [values, setValues] = useState(() => initialValues(step.fields));
      const [busy, setBusy] = useState('');
      const [note, setNote] = useState(null);
      const [groups, setGroups] = useState(null);
      const [groupId, setGroupId] = useState('');
      const fields = step.fields || [];
      async function run(label, body, after) {
        setBusy(label);
        setNote(null);
        try {
          const result = await salesApi('setup', body);
          if (after) after(result); else onStep(result, body.action !== 'save');
          return result;
        } catch (error) {
          setNote({ text: error.message, error: true });
          return null;
        } finally { setBusy(''); }
      }
      async function saveAndCheck(event) {
        event.preventDefault();
        const changed = Object.fromEntries(Object.entries(values)
          .filter(([key, value]) => !(fields.find(field => field.key === key)?.type === 'secret' && value === '')));
        const saved = await run('保存中…', { action: 'save', step: step.id, values: changed });
        if (!saved) return;
        setValues(initialValues(saved.fields));
        const checked = await run('检测中…', { action: 'check', step: step.id });
        if (checked) setNote({ text: checked.status === 'ok' ? '已保存，检测通过' : '已保存，检测结果见下方' });
      }
      const actions = step.actions || [];
      return h('div', { className: 'sales-setup-step', 'aria-busy': Boolean(busy) },
        note && h('p', { className: 'sales-feedback', 'data-error': note.error, role: note.error ? 'alert' : 'status' }, note.text),
        fields.length > 0 && h('form', { id: 'sales-setup-form', onSubmit: event => void saveAndCheck(event) },
          ...fields.map(field => h(SetupField, { key: field.key, field, value: values[field.key], disabled: Boolean(busy),
            onChange: value => setValues(current => ({ ...current, [field.key]: value })) }))),
        ...(step.copy || []).map(row => h(CopyRow, { key: row.label, label: row.label, value: row.value })),
        step.qr && h('div', { className: 'sales-setting-row' },
          h('span', null, h('span', null, '员工登录二维码'), h('small', null, '员工用飞书扫这个码，就能自动开通')),
          h('img', { alt: '员工登录二维码', width: 136, height: 136, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(step.qr) })),
        h('div', { className: 'sales-person', style: { paddingTop: '14px' } }, h('h3', null, '检测结果'),
          h('span', { className: 'sales-actions' },
            ...actions.filter(action => action.id !== 'list-groups').map(action => button(busy === action.label ? '处理中…' : action.label,
              { key: action.id, disabled: Boolean(busy), onClick: () => void run(action.label, { action: action.id }) })),
            actions.some(action => action.id === 'list-groups') && button('选择播报群', { disabled: Boolean(busy),
              onClick: () => void run('读取群…', { action: 'list-groups' }, result => setGroups(result.groups || [])) }),
            quietButton(busy === '检测中…' ? '检测中…' : '重新检测', { disabled: Boolean(busy), onClick: () => void run('检测中…', { action: 'check', step: step.id }) }))),
        groups && (groups.length ? h('div', { className: 'sales-actions' },
          h('select', { value: groupId, onChange: event => setGroupId(event.target.value), 'aria-label': '播报群' },
            h('option', { value: '' }, '选择一个群'), ...groups.map(group => h('option', { key: group.chatId, value: group.chatId }, group.name))),
          button('使用这个群', { className: 'sales-button sales-primary', disabled: !groupId || Boolean(busy),
            onClick: () => void run('保存群…', { action: 'select-group', chatId: groupId }, result => { setGroups(null); onStep(result); }) }))
          : caption('机器人还不在任何群里：先在飞书新建群「销售首响播报」，把应用机器人拉进群，再点「选择播报群」。')),
        (step.checks || []).length ? h('ul', { className: 'sales-items', style: { gap: '6px' } },
          ...step.checks.map(check => h('li', { key: check.id, style: { display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '6px 0' } },
            pill(stateText[check.status] || stateText.todo, toneOf(check.status)),
            h('span', { style: { display: 'grid', gap: '2px', minWidth: 0 } }, h('span', null, check.label),
              check.message && caption(check.message),
              check.fix && check.status !== 'ok' && caption('怎么处理：' + check.fix)))))
          : caption('还没有检测。'),
        sandbox && step.id === 'notify' && caption('当前是测试实例：开启通知后也只记录，不会真的发出。'),
        h('div', { className: 'sales-actions sales-settings-footer' },
          step.id === 'staff' && onPreview && button('预览员工首次登录', { onClick: onPreview }),
          onPrevious && button('上一步', { disabled: Boolean(busy), onClick: onPrevious }),
          fields.length > 0 && h('button', { type: 'submit', form: 'sales-setup-form', className: 'sales-button sales-primary',
            disabled: Boolean(busy) }, busy || '保存并检测')));
    }

    const setupLabels = { feishu: '公司飞书', wecom: '企业微信', tables: '飞书表格', notify: '提醒', model: 'AI 模型', staff: '员工开通' };

    function SetupWizard({ initial = null, admin = true, section = '', sections = [], onSelect, renderSection,
      onClose, onLogout, forced = false, onSetupChanged, onPreview }) {
      const [setup, setSetup] = useState(initial);
      const [active, setActive] = useState('');
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        if (initial || !admin) return;
        const controller = new AbortController();
        salesApi('setup', null, controller.signal).then(result => {
          if (!controller.signal.aborted) { setError(''); setSetup(result); }
        }, failure => {
          if (!controller.signal.aborted) setError(failure.status === 404 ? '设置向导的服务端还没升级到这一版。' : failure.message);
        });
        return () => controller.abort();
      }, [admin, revision]);
      const steps = admin ? setup?.steps || [] : [];
      const selected = section || active;
      const other = sections.find(([id]) => id === selected);
      const current = other ? null : steps.find(step => step.id === selected) || steps.find(step => step.status !== 'ok') || steps[0];
      const done = steps.filter(step => step.status === 'ok').length;
      const select = id => { setActive(id); onSelect?.(id); };
      function replace(step, checkCompletion = true) {
        if (step?.id) setSetup(previous => ({ ...previous, steps: previous.steps.map(item => item.id === step.id ? step : item) }));
        if (checkCompletion) void onSetupChanged?.();
      }
      const previous = current && steps[steps.indexOf(current) - 1];
      const heading = current ? setupLabels[current.id] || current.title : other?.[1] || '设置向导';
      return h('div', { className: 'sales-split sales-settings-split' },
        h('nav', { className: 'sales-split-nav', 'aria-label': '销售设置' },
          h('h2', null, '销售设置'),
          admin && steps.length > 0 && h('span', { className: 'sales-label sales-settings-progress' }, '已完成 ' + done + ' / ' + steps.length + ' 步'),
          ...steps.map(step => h('button', { key: step.id, type: 'button', 'aria-current': step === current ? 'step' : undefined,
            onClick: () => select(step.id) }, h('span', { className: 'sales-dot-state', 'data-tone': toneOf(step.status) }),
          setupLabels[step.id] || step.title)),
          steps.length > 0 && sections.length > 0 && h('hr', null),
          ...sections.map(([id, label]) => h('button', { key: id, type: 'button', 'aria-current': id === other?.[0] ? 'step' : undefined,
            onClick: () => select(id) }, label)),
          onLogout && h('button', { type: 'button', className: 'sales-logout', onClick: onLogout }, '退出登录')),
        h('div', { className: 'sales-split-main sales-settings-main' },
          h('header', { className: 'sales-person' }, h('h2', null, heading), h(CloseButton, { onClose })),
          forced && h('p', { className: 'sales-banner', role: 'status' }, '先完成这几步，员工才能自己开通'),
          other ? renderSection?.(other[0]) : current ? h(SetupStep, { key: current.id, step: current, onStep: replace,
            sandbox: setup.sandbox, onPrevious: previous ? () => select(previous.id) : null, onPreview })
            : error ? h(Fragment, null, caption(error, { role: 'alert' }), button('重新读取设置', { onClick: () => setRevision(value => value + 1) }))
            : caption('正在读取设置…', { role: 'status' })));
    }

    function SandboxLog() {
      const [log, setLog] = useState(null);
      const [error, setError] = useState('');
      async function load(before) {
        try {
          const result = await salesApi('sandbox-log?limit=50' + (before ? '&before=' + encodeURIComponent(before) : ''));
          setLog(current => before && current ? { ...result, entries: [...current.entries, ...result.entries] } : result);
        } catch (failure) { setError(failure.message); }
      }
      useEffect(() => { void load(); }, []);
      if (error) return caption(error, { role: 'alert' });
      if (!log) return caption('正在读取…');
      if (!log.enabled) return caption('当前不是测试实例，没有拦截记录。');
      return h('div', { className: 'sales-daily' },
        caption('测试实例里被拦下的对外操作，最新的在最上面。'),
        log.entries.length ? h('ul', { className: 'sales-items' }, ...log.entries.map(entry => h('li', { key: entry.id, className: 'sales-card' },
          h('div', { className: 'sales-person' }, h('span', { className: 'sales-actions' },
            pill({ feishu: '飞书', wecom: '企微', model: 'AI' }[entry.target] || entry.target, 'blue'), h('strong', { style: { fontWeight: 500 } }, entry.action)),
            caption(when(entry.at))),
          caption(entry.summary),
          h('details', null, h('summary', { className: 'sales-muted' }, '查看内容'),
            h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: '12px', margin: '8px 0 0' } }, JSON.stringify(entry.payload, null, 2))))))
          : caption('还没有被拦截的操作。'),
        log.next && button('加载更早的记录', { onClick: () => void load(log.next) }));
    }

    function AiShadowSettings() {
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      useEffect(() => { salesApi('ai-shadow').then(setState, failure => setError(failure.message)); }, []);
      async function save(body) {
        setBusy(true);
        try { setState(await salesApi('ai-shadow', body)); } catch (failure) { setError(failure.message); } finally { setBusy(false); }
      }
      if (error) return caption(error, { role: 'alert' });
      if (!state) return caption('正在读取…');
      const labels = { communication: '有效沟通', appointment: '预约', diagnosis: '完成诊断', grade: '客户等级' };
      return h('div', { className: 'sales-daily' },
        h('div', { className: 'sales-setting-row' },
          h('span', null, h('span', null, 'AI 判定方式'), h('small', null, state.mode === 'shadow'
            ? '现在是「只建议」：AI 的判断只给销售参考，人确认后才计入日报' : '现在是「自动计入」：把握高的判断直接计入日报，只影响开启之后的日期')),
          button(state.mode === 'shadow' ? '改为自动计入' : '改回只建议', { disabled: busy, onClick: () => {
            if (state.mode === 'shadow' && !window.confirm('开启后，AI 把握高的判断会直接计入日报（只影响今天之后），确定吗？')) return;
            void save({ action: 'set-mode', mode: state.mode === 'shadow' ? 'auto' : 'shadow' });
          } })),
        h('div', { className: 'sales-stats' }, ...Object.entries(labels).map(([key, label]) => {
          const row = state.stats?.[key] || {};
          return h('div', { key, className: 'sales-stat' }, h('span', null, label + ' · 和人一致'),
            h('strong', null, row.rate == null ? '—' : Math.round(row.rate * 100) + '%'),
            h('small', null, '人工确认 ' + (row.reviewed || 0) + ' / AI 判断 ' + (row.judged || 0)));
        })),
        state.daily && caption('今天 AI 调用 ' + state.daily.used + ' / ' + state.daily.limit + ' 次' + (state.daily.paused ? ' · 已暂停，' + when(state.daily.pausedUntil) + ' 恢复' : '')));
    }
