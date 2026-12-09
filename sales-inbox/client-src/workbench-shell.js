
    // ── 工作台外壳：弹窗、员工引导、设置向导（接口见 r4-api-contract.md） ──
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

    function FollowupSettings() {
      const [status, setStatus] = useState(null);
      const [spaces, setSpaces] = useState([]);
      const [tree, setTree] = useState(null);
      const [spaceId, setSpaceId] = useState('');
      const [spaceName, setSpaceName] = useState('');
      const [rootNode, setRootNode] = useState('');
      const [linkField, setLinkField] = useState('跟进纪要');
      const [message, setMessage] = useState('');
      const [busy, setBusy] = useState(false);
      const [candidates, setCandidates] = useState([]);
      const loadStatus = () => salesApi('followup-settings').then(next => {
        setStatus(next);
        const cfg = next?.config || {};
        setSpaceId(cfg.space || '');
        setSpaceName(cfg.spaceName || '');
        setRootNode(cfg.rootNode || '');
        setLinkField(cfg.linkField || '跟进纪要');
      });
      useEffect(() => { loadStatus().catch(error => setMessage(error.message)); }, []);
      async function run(body, reload = true) {
        setBusy(true);
        setMessage('');
        try {
          const result = await salesApi('followup-settings', body);
          if (result.candidates) setCandidates(result.candidates);
          if (result.spaces) setSpaces(result.spaces);
          if (result.nodes) setTree(result);
          setMessage(result.message || result.warning || (result.url ? '原文档已绑定' :
            result.spaces ? '已读取 ' + result.spaces.length + ' 个知识库' : result.nodes ? '' : '设置已保存'));
          if (reload) await loadStatus();
        } catch (error) { setMessage(error.message); }
        finally { setBusy(false); }
      }
      function save(event) {
        event.preventDefault();
        const input = Object.fromEntries(new FormData(event.currentTarget));
        try {
          const parents = JSON.parse(input.parents || '{}');
          void run({ action: 'save', config: {
            enabled: Boolean(input.enabled),
            auto: Boolean(input.auto),
            allowMove: Boolean(input.allowMove),
            allowSalesSelfSelect: Boolean(input.allowSalesSelfSelect),
            allowSalesCreateFolder: Boolean(input.allowSalesCreateFolder),
            bitableEnabled: Boolean(input.bitableEnabled),
            enableGraphics: Boolean(input.enableGraphics),
            renderMode: input.renderMode || 'rich-minutes',
            model: (input.model || '').trim(),
            space: spaceId.trim(),
            spaceName: spaceName.trim(),
            rootNode: rootNode.trim(),
            parents,
            linkField: linkField.trim(),
            progressField: (input.progressField || '').trim(),
          } });
        } catch { setMessage('销售目录映射须为 JSON 对象。'); }
      }
      const config = status?.config || {};
      const defaultSelf = config.allowSalesSelfSelect !== undefined ? config.allowSalesSelfSelect === true : true;
      const defaultCreate = config.allowSalesCreateFolder !== undefined ? config.allowSalesCreateFolder === true : true;
      const defaultGraphics = config.enableGraphics !== undefined ? config.enableGraphics === true : true;
      const defaultBitable = config.bitableEnabled !== undefined ? config.bitableEnabled === true : true;
      const toggle = (name, label, note, checked) => h('label', { key: name, className: 'sales-set-switch sales-set-row' },
        h('span', null, h('span', null, label), note && h('small', null, note)),
        h('input', { name, type: 'checkbox', defaultChecked: checked, disabled: busy }));
      return h('div', { className: 'sales-set-stack', 'aria-label': '客户跟进档案设置' },
        status && h('form', { className: 'sales-set-stack', onSubmit: save },
          h('section', { className: 'sales-set-card' }, h('h3', null, '跟进档案存到哪'),
            h('div', { className: 'sales-set-row' },
              h('span', null, h('span', null, '飞书知识库'), h('small', null, spaceName || (spaceId ? '已选（' + spaceId + '）' : '还没选'))),
              button(spaces.length ? '重新读取' : '选择知识库', { disabled: busy || !status.transportReady, onClick: () => void run({ action: 'spaces' }, false) })),
            spaces.length > 0 && h('select', { value: spaceId, disabled: busy, 'aria-label': '选择知识库', onChange: event => {
              const chosen = spaces.find(item => item.spaceId === event.target.value);
              setSpaceId(event.target.value);
              if (chosen) setSpaceName(chosen.name);
              setTree(null);
            } }, h('option', { value: '' }, '选一个知识库'), ...spaces.map(item => h('option', { key: item.spaceId, value: item.spaceId }, item.name))),
            h('div', { className: 'sales-set-row' },
              h('span', null, h('span', null, '总目录'), h('small', null, rootNode ? '只能存在选定的目录下面' : '整个知识库都可以')),
              spaceId && button('选目录', { disabled: busy || !status.transportReady, onClick: () => void run({ action: 'tree', space: spaceId }, false) })),
            tree && h('ul', { className: 'sales-set-rows' }, ...(tree.nodes.length ? tree.nodes.map(node =>
              h('li', { key: node.nodeToken }, h('span', null, h('b', null, node.title)),
                h('span', { className: 'sales-actions' },
                  quietButton('就用这个', { disabled: busy, onClick: () => { setRootNode(node.nodeToken); setTree(null); } }),
                  node.hasChild && quietButton('看下一级', { disabled: busy, onClick: () => void run({ action: 'tree', space: spaceId, parent: node.nodeToken }, false) }))))
              : [h('li', { key: 'none' }, caption('这一层下面没有目录了'))]))),
          h('section', { className: 'sales-set-card' }, h('h3', null, '怎么写档案'),
            toggle('enabled', '把跟进档案写进飞书知识库', '一个客户一份档案。', config.enabled === true),
            toggle('bitableEnabled', '建好后把档案链接写回飞书客户表', '', defaultBitable),
            toggle('enableGraphics', '档案里生成图文卡片', '客户全景卡和推进流程图。', defaultGraphics),
            toggle('auto', '后台自动整理', '建议关：平时由销售在跟进页手动整理。', config.auto === true),
            h('label', { className: 'sales-set-row' }, h('span', null, h('span', null, '档案排版')),
              h('select', { name: 'renderMode', defaultValue: config.renderMode || 'rich-minutes', disabled: busy },
                h('option', { value: 'rich-minutes' }, '图文版（推荐）'), h('option', { value: 'classic' }, '纯文字版')))),
          h('section', { className: 'sales-set-card' }, h('h3', null, '销售自己的目录'),
            toggle('allowSalesSelfSelect', '销售可以自己选存放目录', '在上面的总目录范围内选。', defaultSelf),
            toggle('allowSalesCreateFolder', '销售可以自己新建个人目录', '', defaultCreate),
            toggle('allowMove', '客户换人或换目录时，旧档案一起移过去', '', config.allowMove === true),
            status.locations?.length > 0 && h('ul', { className: 'sales-set-rows' }, ...status.locations.map(item => h('li', { key: item.id },
              h('span', null, h('b', null, item.name), h('small', null, item.location
                ? (item.location.pathTitles?.join(' / ') || item.location.title) + (item.location.source === 'self' ? ' · 自己选的' : ' · 管理员配的')
                : '还没选目录')))))),
          h('details', { className: 'sales-set-tech' }, h('summary', null, '技术信息（一般不用改）'),
            caption(status.runtime.ready ? '整理服务正常' + (status.runtime.model ? ' · ' + status.runtime.model : '') : status.runtime.reason),
            caption(!status.targetReady ? '还没选存放位置' : !status.writePermitted ? '飞书现在只能读不能写' : status.transportReady ? '飞书应用正常' : '飞书应用还没配好'),
            h('label', null, '知识库空间 ID', h('input', { name: 'space', value: spaceId, disabled: busy, onChange: event => setSpaceId(event.target.value) })),
            h('label', null, '知识库显示名', h('input', { name: 'spaceName', value: spaceName, disabled: busy, onChange: event => setSpaceName(event.target.value) })),
            h('label', null, '总目录节点（Token 或飞书链接，留空表示整个知识库）', h('input', { name: 'rootNode', value: rootNode, disabled: busy, onChange: event => setRootNode(event.target.value) })),
            h('label', null, '整理用的 AI 模型（留空用默认）', h('input', { name: 'model', defaultValue: config.model || '', disabled: busy })),
            h('label', null, '客户表里放档案链接的列名', h('input', { name: 'linkField', value: linkField, disabled: busy, onChange: event => setLinkField(event.target.value) })),
            status.original.configured && quietButton('在客户表里建这一列', { disabled: busy || !status.transportReady || !status.writePermitted,
              onClick: () => void run({ action: 'ensure-link-field', fieldName: linkField || '跟进纪要' }, false) }),
            h('label', null, '客户表里放跟进摘要的列名（选填）', h('input', { name: 'progressField', defaultValue: config.progressField || '', disabled: busy })),
            h('label', null, '手动指定销售目录（JSON，旧配置兼容用）', h('textarea', { name: 'parents', defaultValue: JSON.stringify(config.parents || {}, null, 2), rows: 3, disabled: busy }))),
          h('div', { className: 'sales-set-savebar' },
            quietButton('核对目录和字段', { disabled: busy, onClick: () => void run({ action: 'check' }, false) }),
            button(busy ? '保存中…' : '保存', { type: 'submit', className: 'sales-button sales-primary', disabled: busy }))),
        status?.targetReady && h('details', { className: 'sales-set-tech' }, h('summary', null, '把以前就有的客户文档绑上来'),
          h('form', { className: 'sales-form', onSubmit: event => {
            event.preventDefault();
            if (!status.writePermitted) return;
            void run({ action: 'bind', ...Object.fromEntries(new FormData(event.currentTarget)) });
          } }, h('label', null, '客户编号', h('input', { name: 'id', required: true })),
            quietButton('找找候选文档', { disabled: busy, onClick: event => void run({ action: 'candidates', id: event.currentTarget.form.elements.id.value }, false) }),
            ...candidates.map(item => caption(item.title, { key: item.nodeToken })),
            status.writePermitted && h(Fragment, null,
              h('label', null, '要绑定的文档节点', h('input', { name: 'nodeToken', required: true })),
              button('绑定', { type: 'submit', disabled: busy })))),
        message && caption(message, { role: 'status' }));
    }

    function MyFollowupLocation({ personName }) {
      const [info, setInfo] = useState(null);
      const [tree, setTree] = useState(null);
      const [stack, setStack] = useState([]);
      const [pasteUrl, setPasteUrl] = useState('');
      const [newTitle, setNewTitle] = useState((personName || '我') + '｜客户跟进');
      const [migrate, setMigrate] = useState(false);
      const [busy, setBusy] = useState(false);
      const [message, setMessage] = useState('');
      const loadInfo = () => salesApi('followup-location').then(setInfo);
      const loadTree = async (parent = '', nextStack = []) => {
        setBusy(true);
        setMessage('');
        try {
          const query = new URLSearchParams({ view: 'tree', ...(parent && { parent }) });
          const result = await salesApi('followup-location?' + query);
          setTree(result);
          setStack(nextStack);
        } catch (error) { setMessage(error.message); }
        finally { setBusy(false); }
      };
      useEffect(() => {
        loadInfo().catch(error => setMessage(error.message));
      }, []);
      async function commit(body) {
        setBusy(true);
        setMessage('');
        try {
          const result = await salesApi('followup-location', body);
          const movedText = result.migration ? ' · 已迁移 ' + result.migration.moved + ' 份旧文档' : '';
          setMessage((result.created ? '已新建并绑定个人目录' : result.cleared ? '已清除个人目录选择' : '个人飞书目录已保存') + movedText);
          setPasteUrl('');
          await loadInfo();
          if (tree) await loadTree(tree.parent || '', stack);
        } catch (error) { setMessage(error.message); }
        finally { setBusy(false); }
      }
      return h('section', { className: 'sales-section', 'aria-label': '我的飞书档案位置' },
        h('h3', null, '我的飞书跟进档案位置'),
        caption('选择保存在公司指定飞书知识库中属于你的那部分目录，后续手动整理客户纪要时会自动归档到此目录。'),
        !info && !message && caption('正在读取飞书知识库设置…'),
        info && !info.configured && caption('管理员尚未配置公司的飞书客户跟进知识库，请联系管理员先完成配置。'),
        info && info.configured && h(Fragment, null,
          h('div', { className: 'sales-soft-card' },
            caption('目标知识库 · ' + (info.space.name || info.space.id)),
            info.current
              ? h(Fragment, null,
                h('p', null, h('strong', null, '当前归档目录：'), (info.current.pathTitles || [info.current.title]).join(' / ')),
                h('div', { className: 'sales-actions' },
                  httpsLink(info.current.url) && h('a', { href: info.current.url, target: '_blank', rel: 'noreferrer', className: 'sales-button' }, '在飞书打开目录'),
                  info.allowSelfSelect && info.current.source === 'self' && quietButton('解除自选', { disabled: busy, onClick: () => void commit({ action: 'clear' }) })))
              : caption('尚未选择个人目录，请从下方知识库目录树中选择或一键新建。')),
          info.allowSelfSelect && h(Fragment, null,
            info.existingDocCount > 0 && info.allowMove && h('label', null,
              h('input', { type: 'checkbox', checked: migrate, disabled: busy, onChange: event => setMigrate(event.target.checked) }),
              ' 切换目录时，同时将名下已有 ' + info.existingDocCount + ' 份客户文档移动到新目录'),
            h('div', { className: 'sales-actions' },
              button(tree ? '刷新知识库目录树' : '浏览知识库目录选择', {
                className: 'sales-button sales-primary', disabled: busy,
                onClick: () => void loadTree(tree?.parent || '', stack),
              }),
              stack.length > 0 && quietButton('返回上一级', { disabled: busy, onClick: () => {
                const prev = stack.slice(0, -1);
                void loadTree(prev.at(-1)?.nodeToken || '', prev);
              } })),
            tree && h('div', { className: 'sales-soft-card' },
              caption('当前位置：' + (tree.breadcrumb?.length ? tree.breadcrumb.join(' / ') : (tree.spaceName || '知识库根目录'))),
              tree.nodes.length ? h('ul', { className: 'sales-items' }, ...tree.nodes.map(node =>
                h('li', { key: node.nodeToken, className: 'sales-actions' },
                  h('strong', null, node.title),
                  node.isMine && pill('当前已选', 'green'),
                  node.claimedByOther && pill('已被 ' + node.ownerName + ' 使用', 'orange'),
                  !node.claimedByOther && !node.isMine && button('选为我的目录', {
                    disabled: busy, onClick: () => void commit({ action: 'select', nodeToken: node.nodeToken, migrateExisting: migrate }),
                  }),
                  node.hasChild && quietButton('进入下级', {
                    disabled: busy, onClick: () => void loadTree(node.nodeToken, [...stack, node]),
                  }))))
                : caption('当前目录下暂无子节点，你可以直接在这里新建自己的目录。'),
              info.allowCreateFolder && h('form', { className: 'sales-actions', onSubmit: event => {
                event.preventDefault();
                void commit({ action: 'create', parentToken: tree.parent || '', title: newTitle, migrateExisting: migrate });
              } },
              h('input', { value: newTitle, disabled: busy, maxLength: 80, onChange: event => setNewTitle(event.target.value), placeholder: '新目录名称' }),
              button('在此处新建我的目录', { type: 'submit', disabled: busy || !newTitle.trim() }))),
            h('form', { className: 'sales-actions', onSubmit: event => {
              event.preventDefault();
              void commit({ action: 'select', url: pasteUrl, migrateExisting: migrate });
            } },
            h('input', { value: pasteUrl, disabled: busy, onChange: event => setPasteUrl(event.target.value),
              placeholder: '或直接粘贴你的飞书知识库节点链接 https://xxx.feishu.cn/wiki/...' }),
            button('按链接绑定', { type: 'submit', disabled: busy || !pasteUrl.trim() })))),
        message && caption(message, { role: 'status' }));
    }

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

    const onboardingLabels = {
      feishu: ['飞书登录', '确认你是公司的人'],
      wecom: ['绑定企业微信', '用自己的企微扫一下'],
      installer: ['下载并安装采集助手', '在这台电脑安装采集助手'],
      collector: ['连接电脑并验证同步', '确认本机后验证一次同步'],
      ready: ['开通完成', '完成首次同步后进入工作台'],
    };
    const collectorZipLabel = '下载 Windows 安装包（ZIP）';
    const stepDone = step => ['done', 'verified'].includes(step.status) || step.id === 'wecom' && step.status === 'pending-verify';
    const onboardingComplete = steps => Boolean(steps?.length && steps.every(stepDone));
    function actionUrl(value) {
      if (!value || typeof value !== 'string') return null;
      try { return new URL(value, window.location?.href || 'http://localhost'); } catch { return null; }
    }

    function currentCollectorDevice() {
      const device = new URLSearchParams(window.location.search).get('device');
      if (device) return device;
      try { return window.localStorage.getItem('sales.collector-device'); }
      catch { return null; }
    }

    function onboardingAction(step) {
      const fallback = step.id === 'wecom' ? { label: '去绑定', type: 'bind' } : null;
      const provided = step.action;
      if (!provided) return fallback;
      const action = typeof provided === 'string' ? { type: provided } : provided;
      const href = action.href || action.url || action.path || action.download;
      return { ...action, href, label: action.label || action.title ||
        (action.type === 'download' ? collectorZipLabel : fallback?.label || '继续') };
    }

    function collectorDownloadUrl(href) {
      const url = actionUrl(href);
      if (url?.origin !== window.location.origin || url.pathname !== teamApi + 'collector' ||
          !(url.searchParams.get('download') === '1' || /^[a-f0-9-]{36}$/.test(url.searchParams.get('installer') || ''))) return null;
      return url.pathname + url.search;
    }

    function CollectorDownloadLink({ href, label = collectorZipLabel, className = 'sales-button', disabled, onRequest }) {
      const url = collectorDownloadUrl(href);
      if (!url) return caption('安装包地址有误，请刷新开通状态。', { role: 'alert' });
      if (disabled) return button(label, { className, disabled: true });
      // The server sends an attachment only for a validated package. Let the browser
      // download it without buffering the file in the embedded workbench.
      return h('a', { className, href: url, onClick: onRequest }, label);
    }

    const retryNotice = result => result.retryQueued === false ? result.retryNote || '熔断已解除，请查看设备状态。'
      : '已下发重新采集指令，采集助手会在约 15 秒内自动重试';

    function OnboardingSteps({ steps: supplied, initial, name, onClose, onRetry, onConnection, onEnter, onBack, onPrepareInstall, canEnterWorkbench, stateError }) {
      const steps = supplied || initial;
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [notice, setNotice] = useState('');
      const complete = onboardingComplete(steps);
      if (!steps?.length || complete && !onEnter) return null;
      const current = steps.find(step => !stepDone(step));
      const remaining = steps.filter(step => !stepDone(step)).length;
      const primary = { className: 'sales-button sales-primary' };
      function renderAction(step) {
        const action = onboardingAction(step);
        if (!action) return null;
        const type = action.type || action.kind || action.id;
        const href = actionUrl(action.href);
        if (type === 'prepare-install') return button(busy ? '正在准备安装器…' : action.label, {
          ...primary, disabled: busy, onClick: async () => {
            setBusy(true);
            setError('');
            try {
              await onPrepareInstall();
              setNotice('已发起下载。在浏览器打开「安装采集助手.cmd」后，本页会自动继续。');
            } catch (failure) { setError(failure.message); }
            finally { setBusy(false); }
          },
        });
        if (type === 'download') return h(CollectorDownloadLink, { ...primary, href: action.href, label: action.label, disabled: busy, onRequest: () => {
          setError('');
          setNotice('已发起下载。请在浏览器下载列表中查看。');
        } });
        if (href && ['http:', 'https:'].includes(href.protocol) && action.method?.toUpperCase() !== 'POST') {
          return h('a', { ...primary, href: action.href }, action.label);
        }
        if (['bind', 'bind-wecom', 'wecom-bind', 'rebind'].includes(type)) return button(action.label, { ...primary,
          onClick: () => window.dispatchEvent(new Event('sales-binding-required')) });
        const endpoint = href || actionUrl(action.endpoint);
        if (action.method?.toUpperCase() === 'POST' && endpoint?.origin === window.location.origin &&
          endpoint.pathname.startsWith(teamApi)) return button(action.label, { ...primary, disabled: busy, onClick: async () => {
          setBusy(true);
          setError('');
          setNotice('');
          try {
            const result = await salesApi(endpoint.pathname.slice(teamApi.length) + endpoint.search, action.body || {});
            if (type === 'retry-sync' || type === 'reset-circuit') setNotice(retryNotice(result));
            await onRetry?.();
          } catch (failure) { setError(failure.message); }
          finally { setBusy(false); }
        } });
        if (['install', 'collector', 'connection'].includes(type) && onConnection) return button(action.label, { ...primary, onClick: onConnection });
        return button(action.label, { ...primary, onClick: onRetry });
      }
      const format = current?.id === 'installer' && current.action?.format;
      const file = format && current.action;
      const device = steps.find(step => step.id === 'collector')?.device;
      const wecomDone = stepDone(steps.find(step => step.id === 'wecom') || {});
      return h('main', { className: 'sales-onboarding', 'aria-label': '员工首次登录' },
        h('div', { className: 'sales-onboarding-inner' },
          h('header', null, h('h1', null, complete ? '开通完成' : '欢迎' + (name ? '，' + name : '')),
            caption(complete ? '这台电脑已完成首次同步。'
              : canEnterWorkbench ? (device ? '电脑已配对，可以先使用工作台。'
                : wecomDone ? '已绑定企微，可以先使用工作台，稍后在设置里配对电脑。'
                  : '老板 / 管理员无需绑定企业微信采集，可直接进入工作台查看老板看板与销售数据；如需采集本人企微聊天再按下方步骤操作即可。')
                : '还差 ' + remaining + ' 步就能开始使用。')),
          h('ol', { className: 'sales-items sales-onboarding-steps' },
            ...steps.map((step, index) => {
              const [title, description] = onboardingLabels[step.id] || [step.id, ''];
              const done = stepDone(step);
              const active = step === current;
              const message = step.message || step.description || (step.status === 'pending-verify' ? '等企业微信账号确认'
                : step.status === 'mismatch' ? '当前企业微信账号和绑定的工作账号不同' : description);
              return h('li', { key: step.id, 'data-step-state': done ? 'done' : active ? 'current' : 'later',
                'aria-current': active ? 'step' : undefined },
                h('span', { className: 'sales-onboarding-mark', 'aria-hidden': true }, done ? '✓' : index + 1),
                h('span', { className: 'sales-item-main' }, h('strong', null, step.title || title), h('small', null, message)),
                done ? h('span', { className: 'sales-positive' }, step.status === 'pending-verify' ? '已绑定' : '已完成') : active && renderAction(step));
            })),
          file && h('section', { className: 'sales-soft-card sales-onboarding-help' },
            h('h3', null, file.filename),
            file.version && caption('版本 ' + file.version + (Number.isFinite(file.size) ? ' · ' + (file.size / 1048576).toFixed(1) + ' MB（发布包）' : '')),
            format === 'zip' ? h('ol', null, h('li', null, '解压整个 ZIP，保留 InstallData 文件夹。'),
              h('li', null, '双击解压目录内的「安装采集助手.cmd」。'),
              h('li', null, '浏览器打开后，点「确认这台电脑」。配对码在下载后 15 分钟内有效。'))
              : file.alternate ? h(Fragment, null,
                caption('打开浏览器下载的安装文件，按 Windows 提示操作。装好后回到这里确认电脑。'),
                h(CollectorDownloadLink, { href: file.alternate.url, label: '改用 ZIP 安装包' }))
                : h('ol', null, h('li', null, '打开安装说明并下载「安装销售工作台.cmd」。'),
                  h('li', null, '双击运行安装文件，按提示操作。'), h('li', null, '浏览器打开后，点「确认这台电脑」。'))),
          device && caption(device.name + (device.lastSuccessAt ? ' · 最近成功同步 ' + when(device.lastSuccessAt)
            : device.lastReportAt ? ' · 最近连接 ' + when(device.lastReportAt) : '')),
          (error || stateError) && caption(error || stateError, { role: 'alert' }),
          notice && caption(notice, { role: 'status' }),
          complete ? button('进入销售工作台', { ...primary, onClick: onEnter })
            : h('div', { className: 'sales-actions' }, quietButton('刷新开通状态', { onClick: onRetry }),
              onConnection && quietButton('设备管理', { onClick: onConnection }),
              canEnterWorkbench ? button(device ? '先进入工作台（后台继续自动采集）' : wecomDone ? '先进入工作台' : '跳过采集，直接进入工作台', { ...primary, onClick: onEnter })
                : onBack && quietButton('返回工作台', { onClick: onBack }), quietButton('退出登录', { onClick: onClose }))));
    }

    function useOnboarding(enabled, personId) {
      const [state, setState] = useState({ steps: null, error: '' });
      const [revision, setRevision] = useState(0);
      const [review, setReview] = useState(false);
      const installStorageKey = 'sales.collector-install.' + (personId || '');
      const [installId, setInstallId] = useState(() => {
        try { return window.sessionStorage.getItem(installStorageKey); } catch { return null; }
      });
      const wasPending = useRef(false);
      const ready = onboardingComplete(state.steps);
      async function prepareInstall() {
        const result = await salesApi('collector', { action: 'prepare-install' });
        const url = collectorDownloadUrl(result.url);
        if (!url || !/^[a-f0-9-]{36}$/.test(result.id || '')) throw new Error('安装器地址无效，请重试。');
        try { window.sessionStorage.setItem(installStorageKey, result.id); } catch {}
        setInstallId(result.id);
        const link = document.createElement('a');
        link.href = url;
        link.download = '';
        if (window.self !== window.top) {
          link.target = '_blank';
          link.rel = 'noopener';
        }
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
      useEffect(() => {
        if (!enabled || ready) return;
        const controller = new AbortController();
        const query = new URLSearchParams();
        const pairing = new URLSearchParams(window.location.search).get('collectorPair');
        const device = currentCollectorDevice();
        if (pairing) query.set('collectorPair', pairing);
        if (device) query.set('device', device);
        if (installId) query.set('install', installId);
        let reading = false;
        async function load() {
          if (reading) return;
          reading = true;
          try {
            const result = await salesApi('onboarding?' + query, null,
              AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]));
            if (!controller.signal.aborted) {
              const steps = Array.isArray(result.steps) ? result.steps : [];
              if (installId && result.installPhase === 'paired') {
                try {
                  window.localStorage.setItem('sales.collector-device', installId);
                  if (onboardingComplete(steps)) window.sessionStorage.removeItem(installStorageKey);
                } catch {}
              }
              if (!installId && onboardingComplete(steps) && wasPending.current) setReview(true);
              if (steps.length && !onboardingComplete(steps)) wasPending.current = true;
              setState({ steps, batch: result.batch, canEnterWorkbench: result.canEnterWorkbench === true,
                error: '', inlineComplete: result.installPhase === 'paired' && onboardingComplete(steps) });
            }
          } catch (failure) {
            if (!controller.signal.aborted) setState(current => ({ ...current,
              ...(failure.status === 404 ? { steps: [], error: '' } : { error: failure.message }) }));
          } finally { reading = false; }
        }
        void load();
        const timer = window.setInterval(load, installId ? 2500 : 15000);
        const onFocus = () => { if (!document.hidden) void load(); };
        window.addEventListener('focus', onFocus);
        return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
      }, [enabled, personId, ready, revision, installId]);
      return { ...state, complete: ready && !review, review, prepareInstall,
        dismissInlineResult: () => setState(current => ({ ...current, inlineComplete: false })),
        enter: () => setReview(false), retry: () => setRevision(value => value + 1) };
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

    function SetupStep({ step, onStep, onConnect, requestSetup = body => salesApi('setup', body) }) {
      const [draft, setDraft] = useState(null);
      const [busy, setBusy] = useState('');
      const [note, setNote] = useState(null);
      const [groups, setGroups] = useState(null);
      const [groupId, setGroupId] = useState('');
      const fields = (step.fields || []).map(field => groups && ['chatId', 'dailyChatId', 'bChatId', 'cChatId'].includes(field.key) ? { ...field,
        options: [...field.options, ...groups.filter(group => !field.options.some(option => option.value === group.chatId))
          .map(group => ({ value: group.chatId, label: group.name }))] } : field);
      const baseline = initialValues(fields);
      const values = { ...baseline, ...draft?.values };
      const version = draft?.version ?? step.version;
      function edit(key, value) {
        setDraft(current => {
          const changed = { ...current?.values, [key]: value };
          if (value === baseline[key]) delete changed[key];
          return Object.keys(changed).length ? { version: current?.version ?? step.version, values: changed } : null;
        });
      }
      function mergeGroup(result) {
        setDraft(current => {
          if (!current) return null;
          const values = { ...current.values };
          delete values.chatId;
          return Object.keys(values).length ? { version: result.version, values } : null;
        });
        setGroups(null);
        onStep(result);
      }
      async function run(label, body, after) {
        setBusy(label);
        setNote(null);
        try {
          const result = await requestSetup(body);
          if (after) after(result); else onStep(result, body.action !== 'save');
          return result;
        } catch (error) {
          setNote({ text: error.message, error: true });
          return null;
        } finally { setBusy(''); }
      }
      async function saveAndCheck(event) {
        event.preventDefault();
        const saved = await run('保存中…', { action: 'save', step: step.id, values: draft?.values || {}, version });
        if (!saved) return;
        setDraft(null);
        const checked = await run('检测中…', { action: 'check', step: step.id, version: saved.version });
        if (checked) setNote({ text: checked.status === 'ok' ? '已保存，检测通过' : '已保存，检测结果见下方' });
      }
      const actions = step.actions || [];
      return h('div', { className: 'sales-setup-step', 'aria-busy': Boolean(busy) },
        note && h('p', { className: 'sales-feedback', 'data-error': note.error, role: note.error ? 'alert' : 'status' }, note.text),
        fields.length > 0 && h('form', { id: 'sales-setup-form', onSubmit: event => void saveAndCheck(event) },
          ...fields.map(field => h(Fragment, { key: field.key },
            field.key === 'bChatId' && h('h3', null, 'B 端 / C 端分群'),
            h(SetupField, { field, value: values[field.key], disabled: Boolean(busy), onChange: value => edit(field.key, value) }),
            field.key === 'dailyCollectAt' && values.dailyCollectAt !== '18:30' &&
              quietButton('恢复默认 18:30', { disabled: Boolean(busy), onClick: () => edit(field.key, '18:30') }))),
          step.id === 'notify' && values.chatId !== values.dailyChatId && (values.chatId || values.dailyChatId) &&
            quietButton('两个播报共用一群', { disabled: Boolean(busy),
              onClick: () => edit(values.chatId ? 'dailyChatId' : 'chatId', values.chatId || values.dailyChatId) })),
        // 技术信息（安装包校验值、证书指纹）收起来，配置后台需要的地址和 IP 照常显示
        ...(step.copy || []).filter(row => !/SHA|指纹|证书/.test(row.label)).map(row => h(CopyRow, { key: row.label, label: row.label, value: row.value })),
        (step.copy || []).some(row => /SHA|指纹|证书/.test(row.label)) && h('details', { className: 'sales-set-tech' }, h('summary', null, '技术信息（一般用不到）'),
          ...step.copy.filter(row => /SHA|指纹|证书/.test(row.label)).map(row => h(CopyRow, { key: row.label, label: row.label, value: row.value }))),
        step.qr && h('div', { className: 'sales-setting-row' },
          h('span', null, h('span', null, '员工安装指引二维码'), h('small', null, '在办公内网打开安装指引。')),
          h('img', { alt: '员工安装指引二维码', width: 136, height: 136, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(step.qr) })),
        h('div', { className: 'sales-person', style: { paddingTop: '14px' } }, h('h3', null, '检测结果'),
          h('span', { className: 'sales-actions' },
            ...actions.filter(action => action.id !== 'list-groups').map(action => button(busy === action.label ? '处理中…' : action.label,
              { key: action.id, disabled: Boolean(busy) || action.disabled || (action.id === 'test-notify' && Boolean(draft?.values.chatId !== undefined)),
                onClick: () => void (action.id === 'create-group' ? run(action.label, { action: action.id, version }, mergeGroup) :
                  action.id === 'test-notify' ? run(action.label, { action: 'test-notify', version }, result => setNote({
                    text: (result.patched ? '群通知验证卡已发送并更新' : '群通知验证卡已发送，卡片更新失败') + ' · ' + result.mentionNote,
                    error: !result.patched })) : run(action.label, { action: action.id })) })),
            actions.some(action => action.id === 'list-groups') && button('选择播报群', { disabled: Boolean(busy),
              onClick: () => void run('读取群…', { action: 'list-groups' }, result => setGroups(result.groups || [])) }),
            quietButton(busy === '检测中…' ? '检测中…' : '重新检测', { disabled: Boolean(busy), onClick: () => void run('检测中…', { action: 'check', step: step.id }) }))),
        groups && (groups.length ? h('div', { className: 'sales-actions' },
          h('select', { value: groupId, onChange: event => setGroupId(event.target.value), 'aria-label': '播报群' },
            h('option', { value: '' }, '选择一个群'), ...groups.map(group => h('option', { key: group.chatId, value: group.chatId }, group.name))),
          button('使用这个群', { className: 'sales-button sales-primary', disabled: !groupId || Boolean(busy),
            onClick: () => void run('保存群…', { action: 'select-group', chatId: groupId, version }, mergeGroup) }))
          : caption('机器人还不在任何群里：先在飞书新建群「销售通知播报」，把应用机器人拉进群，再点「选择播报群」。')),
        (step.checks || []).length ? h('ul', { className: 'sales-items', style: { gap: '6px' } },
          ...step.checks.map(check => h('li', { key: check.id, style: { display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '6px 0' } },
            pill(stateText[check.status] || stateText.todo, toneOf(check.status)),
            h('span', { style: { display: 'grid', gap: '2px', minWidth: 0 } }, h('span', null, check.label),
              check.message && caption(check.message),
              check.fix && check.status !== 'ok' && caption('怎么处理：' + check.fix)))))
          : caption('还没有检测。'),
        h('div', { className: 'sales-actions sales-settings-footer' },
          step.id === 'staff' && onConnect && button('连接本机企微', { onClick: onConnect }),
          fields.length > 0 && h('button', { type: 'submit', form: 'sales-setup-form', className: 'sales-button sales-primary',
            disabled: Boolean(busy) }, busy || '保存并检测')));
    }

    const setupLabels = { feishu: '公司飞书', wecom: '企业微信', tables: '飞书表格', notify: '消息提醒', model: 'AI 模型', staff: '员工安装' };
    const setupIcons = { feishu: 'message', wecom: 'chat', tables: 'overview', notify: 'zap', model: 'sparkle', staff: 'desktop' };
    const setupBlurbs = {
      feishu: '用公司飞书登录工作台，读写飞书表格和知识库。', wecom: '读取企业微信里的客户和聊天。',
      tables: '客户和日报写进哪几张飞书表，字段齐不齐。', notify: '客户等太久没人回时，在飞书群里提醒。',
      model: '画像、回复、跟进判断都用这个 AI 模型。', staff: '员工电脑安装同步助手的链接和二维码。',
    };
    // 一项连接的问题摘要：取第一条没通过的检测
    const stepIssue = step => {
      const bad = (step.checks || []).find(check => check.status !== 'ok');
      if (!bad) return step.status === 'ok' ? '正常' : step.message || '还没检测';
      // 长长的字段名、成员编号列表收成一句话
      const missing = /缺少字段[：:] *(.+)/.exec(bad.message || '');
      const text = missing ? '缺 ' + missing[1].split(/[、,，]/).filter(Boolean).length + ' 个字段' : String(bad.message || '');
      return bad.label + (text ? '：' + (text.length > 48 ? text.slice(0, 48) + '…' : text) : '');
    };

    function ConnectOverview({ steps, onOpen }) {
      const pending = steps.filter(step => step.status !== 'ok');
      const fine = steps.filter(step => step.status === 'ok');
      return h('div', { className: 'sales-set-stack' },
        pending.length > 0 && h('div', { className: 'sales-set-list' }, ...pending.map(step =>
          h('button', { key: step.id, type: 'button', className: 'sales-set-issue', 'data-tone': toneOf(step.status), onClick: () => onOpen(step.id) },
            h('span', { className: 'sales-set-issue-icon' }, glyph(setupIcons[step.id] || 'plug', 18)),
            h('span', { className: 'sales-set-issue-text' }, h('strong', null, setupLabels[step.id] || step.title), h('small', null, stepIssue(step))),
            h('span', { className: 'sales-set-issue-go' }, '去处理 ›')))),
        fine.length > 0 && h(Fragment, null,
          pending.length > 0 && h('p', { className: 'sales-set-caption' }, '正常的'),
          h('div', { className: 'sales-set-grid' }, ...fine.map(step =>
            h('button', { key: step.id, type: 'button', className: 'sales-set-ok', onClick: () => onOpen(step.id) },
              h('span', null, glyph(setupIcons[step.id] || 'plug', 16), setupLabels[step.id] || step.title),
              h('small', null, '正常'))))));
    }

    // 设置页：整页显示（不再是弹窗）。左边菜单分「我的 / 公司 / 团队」，右边统一「标题 + 说明 + 卡片」。
    function SetupWizard({ initial = null, admin = true, section = '', sections = [], onSelect, renderSection,
      onClose, onLogout, onSetupChanged, onConnect }) {
      const [setup, setSetup] = useState(initial);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        if (initial || !admin) return;
        const controller = new AbortController();
        salesApi('setup', null, controller.signal).then(result => {
          if (!controller.signal.aborted) { setError(''); setSetup(result); }
        }, failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
      }, [admin, revision]);
      const steps = admin ? setup?.steps || [] : [];
      const connections = steps.filter(item => item.id !== 'notify');
      const pendingCount = connections.filter(step => step.status !== 'ok').length;
      const connectionLink = section !== 'notify' && Object.hasOwn(setupLabels, section);
      const current = sections.find(([id]) => id === (connectionLink ? 'connect' : section)) || sections[0] || [];
      const selected = current[0];
      const step = selected === 'notify' ? steps.find(item => item.id === 'notify') : selected === 'connect' ? connections.find(item => item.id === section) : null;
      function replace(next, checkCompletion = true) {
        if (next?.id) setSetup(previous => ({ ...previous, steps: previous.steps.map(item => item.id === next.id ? next : item) }));
        if (checkCompletion) void onSetupChanged?.();
      }
      const groups = ['我的', '公司', '团队'];
      const heading = step && selected === 'connect' ? setupLabels[step.id] || step.title : current[1] || '设置';
      const blurb = step && selected === 'connect' ? setupBlurbs[step.id] || '' : current[4] || '';
      return h('div', { className: 'sales-set' },
        h('nav', { className: 'sales-set-nav', 'aria-label': '设置' },
          h('h2', null, '设置'),
          ...groups.flatMap(group => {
            const items = sections.filter(row => row[2] === group);
            return items.length ? [h('span', { key: 'g-' + group, className: 'sales-set-group' }, group),
              ...items.map(([id, label, , icon]) => h('button', { key: id, type: 'button', className: 'sales-set-item',
                'aria-current': id === selected ? 'page' : undefined, onClick: () => onSelect?.(id) },
                glyph(icon || 'overview', 16), h('span', null, label),
                id === 'connect' && pendingCount > 0 && h('small', { className: 'sales-set-badge' }, pendingCount)))] : [];
          }),
          onLogout && h('button', { type: 'button', className: 'sales-set-item sales-set-logout',
            onClick: async () => await askConfirm('确定退出登录？退出后要重新用飞书扫码登录。') && onLogout() }, glyph('back', 16), h('span', null, '退出登录'))),
        h('main', { className: 'sales-set-main' },
          h('header', { className: 'sales-set-head' },
            h('span', { className: 'sales-set-close' }, h(CloseButton, { onClose })),
            step && selected === 'connect' && h('button', { type: 'button', className: 'sales-set-crumb', onClick: () => onSelect?.('connect') }, '‹ 连接'),
            h('div', { className: 'sales-set-title' }, h('h1', null, heading),
              selected === 'connect' && !step && steps.length > 0 && h('span', { className: 'sales-pill', 'data-tone': pendingCount ? 'orange' : 'green' },
                pendingCount ? pendingCount + ' 项要处理' : '全部正常'),
              step && h('span', { className: 'sales-pill', 'data-tone': toneOf(step.status) }, stateText[step.status] || '还没检测')),
            blurb && h('p', null, blurb)),
          selected === 'connect' || selected === 'notify'
            ? (step ? h(SetupStep, { key: step.id, step, onStep: replace, onConnect })
              : selected === 'connect' && connections.length ? h(ConnectOverview, { steps: connections, onOpen: onSelect })
              : error ? h(Fragment, null, caption(error, { role: 'alert' }), button('重新读取', { onClick: () => setRevision(value => value + 1) }))
              : caption('正在读取连接状态…', { role: 'status' }))
            : renderSection?.(selected)));
    }

    function AiShadowSettings() {
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      useEffect(() => { salesApi('ai-shadow').then(setState, failure => setError(failure.message)); }, []);
      async function save(body) {
        setBusy(true);
        setError('');
        try { setState(await salesApi('ai-shadow', body)); } catch (failure) { setError(failure.message); } finally { setBusy(false); }
      }
      if (!state) return error ? caption(error, { role: 'alert' }) : caption('正在读取…');
      const labels = { communication: '有效沟通', appointment: '约了时间', diagnosis: '做完诊断', grade: '客户等级' };
      const choose = async mode => {
        if (mode === state.mode) return;
        if (mode === 'auto' && !(await askConfirm('改成「AI 有把握的直接算」后，从今天起 AI 把握高的判断会直接记进日报，确定吗？'))) return;
        void save({ action: 'set-mode', mode });
      };
      const option = (mode, title, note) => h('button', { type: 'button', className: 'sales-set-choice', 'aria-pressed': state.mode === mode,
        disabled: busy, onClick: () => choose(mode) }, h('strong', null, title), h('small', null, note));
      return h('div', { className: 'sales-set-stack' },
        error && caption(error, { role: 'alert' }),
        h('section', { className: 'sales-set-card' }, h('h3', null, 'AI 的判断怎么算进日报'),
          h('div', { className: 'sales-set-choices' },
            option('shadow', '先给建议，销售确认后才算', '稳妥。AI 只给建议，销售点确认才记进日报。'),
            option('auto', 'AI 有把握的直接算', '省事。AI 把握高的判断直接记进日报，拿不准的仍要人确认。')),
          h('p', { className: 'sales-set-hint' }, '客户自己说出来的资料（科目、城市、学员人数等）不管选哪种，都会自动记进客户档案。')),
        h('section', { className: 'sales-set-card' }, h('h3', null, 'AI 判断准不准'),
          h('ul', { className: 'sales-set-rows' }, ...Object.entries(labels).map(([key, label]) => {
            const row = state.stats?.[key] || {};
            return h('li', { key }, h('span', null, h('b', null, label),
              h('small', null, 'AI 判断了 ' + (row.judged || 0) + ' 次，人工核对过 ' + (row.reviewed || 0) + ' 次')),
            h('span', { className: 'sales-set-rate' }, row.rate == null ? '还没人核对' : '和人一致 ' + Math.round(row.rate * 100) + '%'));
          })),
          state.daily && h('p', { className: 'sales-set-hint' }, '今天 AI 用了 ' + state.daily.used + ' 次，' + (state.daily.limit ? '每天最多 ' + state.daily.limit + ' 次' : '不限次数') +
            (state.daily.paused ? '，已暂停，' + when(state.daily.pausedUntil) + ' 恢复' : '') + '。',
            state.daily.paused && quietButton('立即恢复', { disabled: busy, onClick: () => void save({ action: 'resume-model' }) }))));
    }
