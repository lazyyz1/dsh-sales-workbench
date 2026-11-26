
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
      return h('section', { className: 'sales-section', 'aria-label': '客户跟进档案设置' },
        status && h(Fragment, null,
          caption(status.runtime.ready ? 'Harness 整理已接入' + (status.runtime.model ? ' · ' + status.runtime.model : '') : status.runtime.reason),
          caption(!status.targetReady ? '尚未配置发布目标' : !status.writePermitted ? '当前为飞书只读验收' :
            status.transportReady ? '飞书应用已就绪' : '待配置飞书应用'),
          caption(status.original.configured ? '飞书客户主表匹配键 · ' + status.original.keyField : '现有客户主表尚未配置（可先单独写知识库）'),
          h('form', { className: 'sales-form', onSubmit: save },
            h('div', { className: 'sales-actions' },
              button('读取飞书知识库列表', { disabled: busy || !status.transportReady, onClick: () => void run({ action: 'spaces' }, false) }),
              spaceId && button('浏览知识库目录选根节点', { disabled: busy || !status.transportReady,
                onClick: () => void run({ action: 'tree', space: spaceId }, false) })),
            spaces.length > 0 && h('label', null, '选择目标知识库',
              h('select', { value: spaceId, disabled: busy, onChange: event => {
                const chosen = spaces.find(item => item.spaceId === event.target.value);
                setSpaceId(event.target.value);
                if (chosen) setSpaceName(chosen.name);
                setTree(null);
              } },
              h('option', { value: '' }, '请选择知识库'),
              ...spaces.map(item => h('option', { key: item.spaceId, value: item.spaceId }, item.name + ' (' + item.spaceId + ')')))),
            h('label', null, '目标知识库空间 ID', h('input', { name: 'space', value: spaceId, disabled: busy,
              onChange: event => setSpaceId(event.target.value), placeholder: '点上方按钮选择或直接填 Space ID' })),
            h('label', null, '知识库显示名（选填）', h('input', { name: 'spaceName', value: spaceName, disabled: busy,
              onChange: event => setSpaceName(event.target.value), placeholder: '例如：销售客户跟进知识库' })),
            h('label', null, '允许的总目录根节点（留空=整个知识库，可填节点 Token 或飞书链接）',
              h('input', { name: 'rootNode', value: rootNode, disabled: busy,
                onChange: event => setRootNode(event.target.value), placeholder: '可选，锁定在某个父目录下' })),
            tree && h('div', { className: 'sales-soft-card' },
              caption('目录浏览（点击「设为根节点」或展开下级）'),
              tree.nodes.length ? h('ul', { className: 'sales-items' }, ...tree.nodes.map(node =>
                h('li', { key: node.nodeToken, className: 'sales-actions' },
                  h('span', null, node.title),
                  button('设为根节点', { disabled: busy, onClick: () => { setRootNode(node.nodeToken); setTree(null); } }),
                  node.hasChild && quietButton('展开下级', { disabled: busy,
                    onClick: () => void run({ action: 'tree', space: spaceId, parent: node.nodeToken }, false) }))))
                : caption('当前层级暂无子节点')),
            h('label', null, '文档排版模式',
              h('select', { name: 'renderMode', defaultValue: config.renderMode || 'rich-minutes', disabled: busy },
                h('option', { value: 'rich-minutes' }, '飞书智能纪要图文版（推荐 · 1+3+2 全景卡 + 分栏流程图 + 表格 + Todo）'),
                h('option', { value: 'classic' }, '经典三区纯文本版'))),
            h('label', null, '整理模型覆盖（选填，留空使用 Harness 默认模型）',
              h('input', { name: 'model', defaultValue: config.model || '', disabled: busy, placeholder: '例如：hydrogen 或 deepseek-v4-pro' })),
            h('label', null, '主表跟进档案超链接字段名',
              h('input', { name: 'linkField', value: linkField, disabled: busy, onChange: event => setLinkField(event.target.value) })),
            status.original.configured && h('div', { className: 'sales-actions' },
              button('一键在主表末尾建「' + (linkField || '跟进纪要') + '」超链接列', {
                disabled: busy || !status.transportReady || !status.writePermitted,
                onClick: () => void run({ action: 'ensure-link-field', fieldName: linkField || '跟进纪要' }, false),
              })),
            h('label', null, '主表跟进摘要字段名（选填，留空则仅回写链接）',
              h('input', { name: 'progressField', defaultValue: config.progressField || '', disabled: busy, placeholder: '可选，如：工作台跟进摘要' })),
            ...[
              ['enabled', '启用飞书一户一档写入', config.enabled === true],
              ['allowSalesSelfSelect', '允许销售在指定知识库内自助选择自己的目录（推荐）', defaultSelf],
              ['allowSalesCreateFolder', '允许销售在允许范围内一键新建个人目录', defaultCreate],
              ['enableGraphics', '生成高清图文卡片（1+3+2 全景卡与竖向推进流程图）', defaultGraphics],
              ['bitableEnabled', '创建文档后自动将链接回写飞书客户主表', defaultBitable],
              ['allowMove', '客户转接或更换目录时允许移动原文档', config.allowMove === true],
              ['auto', '后台自动整理（建议关闭，以销售手动整理为主）', config.auto === true],
            ].map(([name, label, checked]) => h('label', { key: name }, h('input', { name, type: 'checkbox',
              defaultChecked: checked, disabled: busy }), ' ' + label)),
            h('details', null, h('summary', null, '高级：管理员手动指定销售目录 JSON（兼容旧配置）'),
              h('textarea', { name: 'parents', defaultValue: JSON.stringify(config.parents || {}, null, 2), rows: 4, disabled: busy }),
              ...status.people.map(person => caption(person.name + ' · ' + person.id, { key: person.id }))),
            h('div', { className: 'sales-actions' }, button('保存档案配置', { type: 'submit', className: 'sales-button sales-primary', disabled: busy }),
              button('核对目录和字段', { disabled: busy, onClick: () => void run({ action: 'check' }, false) }))),
          status.locations?.length > 0 && h('details', { open: true }, h('summary', null, '销售个人目录绑定总览'),
            ...status.locations.map(item => caption(
              item.name + ' · ' + (item.location
                ? (item.location.pathTitles?.join(' / ') || item.location.title) + (item.location.source === 'self' ? '（销售自选）' : '（管理员配置）')
                : '尚未选择个人目录'), { key: item.id }))),
          status.targetReady && h('details', null, h('summary', null, '手动绑定历史已有客户文档'),
            h('form', { className: 'sales-form', onSubmit: event => {
              event.preventDefault();
              if (!status.writePermitted) return;
              void run({ action: 'bind', ...Object.fromEntries(new FormData(event.currentTarget)) });
            } }, h('label', null, '确认要绑定的客户 ID', h('input', { name: 'id', required: true })),
              button('只读核对候选', { disabled: busy, onClick: event => void run({ action: 'candidates', id: event.currentTarget.form.elements.id.value }, false) }),
              ...candidates.map(item => caption(item.title + ' · ' + item.nodeToken, { key: item.nodeToken })),
              status.writePermitted && h(Fragment, null,
                h('label', null, '已经核对的原文档节点', h('input', { name: 'nodeToken', required: true })),
                button('绑定原文档', { type: 'submit', disabled: busy }))))),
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

    function SandboxBanner({ sandbox }) {
      if (!sandbox) return null;
      return h('p', { className: 'sales-banner', 'data-tone': 'orange', role: 'status' },
        h('strong', null, '测试实例'), '不会写入飞书、不会发企微和飞书消息，被拦下的操作在「设置 → 测试实例记录」里能看到。');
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

    function OnboardingSteps({ steps: supplied, initial, name, onClose, onRetry, onConnection, onEnter, onBack, onPrepareInstall, stateError }) {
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
            await salesApi(endpoint.pathname.slice(teamApi.length) + endpoint.search, action.body || {});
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
      return h('main', { className: 'sales-onboarding', 'aria-label': '员工首次登录' },
        h('div', { className: 'sales-onboarding-inner' },
          h('header', null, h('h1', null, complete ? '开通完成' : '欢迎' + (name ? '，' + name : '')),
            caption(complete ? '这台电脑已完成首次同步。' : '还差 ' + remaining + ' 步就能开始使用。')),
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
          notice && current?.id === 'installer' && caption(notice, { role: 'status' }),
          complete ? button('进入销售工作台', { ...primary, onClick: onEnter })
            : h('div', { className: 'sales-actions' }, quietButton('刷新开通状态', { onClick: onRetry }),
              onConnection && quietButton('设备管理', { onClick: onConnection }),
              onBack && quietButton('返回工作台', { onClick: onBack }), quietButton('退出登录', { onClick: onClose }))));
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
              setState({ steps, error: '', inlineComplete: result.installPhase === 'paired' && onboardingComplete(steps) });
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

    function SetupStep({ step, onStep, sandbox, onPrevious, onConnect }) {
      const [draft, setDraft] = useState(null);
      const [busy, setBusy] = useState('');
      const [note, setNote] = useState(null);
      const [groups, setGroups] = useState(null);
      const [groupId, setGroupId] = useState('');
      const fields = step.fields || [];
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
          ...fields.map(field => h(SetupField, { key: field.key, field, value: values[field.key], disabled: Boolean(busy),
            onChange: value => edit(field.key, value) }))),
        ...(step.copy || []).map(row => h(CopyRow, { key: row.label, label: row.label, value: row.value })),
        step.qr && h('div', { className: 'sales-setting-row' },
          h('span', null, h('span', null, '员工安装指引二维码'), h('small', null, '在办公内网打开安装指引。')),
          h('img', { alt: '员工安装指引二维码', width: 136, height: 136, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(step.qr) })),
        h('div', { className: 'sales-person', style: { paddingTop: '14px' } }, h('h3', null, '检测结果'),
          h('span', { className: 'sales-actions' },
            ...actions.filter(action => action.id !== 'list-groups').map(action => button(busy === action.label ? '处理中…' : action.label,
              { key: action.id, disabled: Boolean(busy), onClick: () => void (action.id === 'create-group'
                ? run(action.label, { action: action.id, version }, mergeGroup) : run(action.label, { action: action.id })) })),
            actions.some(action => action.id === 'list-groups') && button('选择播报群', { disabled: Boolean(busy),
              onClick: () => void run('读取群…', { action: 'list-groups' }, result => setGroups(result.groups || [])) }),
            quietButton(busy === '检测中…' ? '检测中…' : '重新检测', { disabled: Boolean(busy), onClick: () => void run('检测中…', { action: 'check', step: step.id }) }))),
        groups && (groups.length ? h('div', { className: 'sales-actions' },
          h('select', { value: groupId, onChange: event => setGroupId(event.target.value), 'aria-label': '播报群' },
            h('option', { value: '' }, '选择一个群'), ...groups.map(group => h('option', { key: group.chatId, value: group.chatId }, group.name))),
          button('使用这个群', { className: 'sales-button sales-primary', disabled: !groupId || Boolean(busy),
            onClick: () => void run('保存群…', { action: 'select-group', chatId: groupId, version }, mergeGroup) }))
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
          step.id === 'staff' && onConnect && button('连接本机企微', { onClick: onConnect }),
          onPrevious && button('上一步', { disabled: Boolean(busy), onClick: onPrevious }),
          fields.length > 0 && h('button', { type: 'submit', form: 'sales-setup-form', className: 'sales-button sales-primary',
            disabled: Boolean(busy) }, busy || '保存并检测')));
    }

    const setupLabels = { feishu: '公司飞书', wecom: '企业微信', tables: '飞书表格', notify: '提醒', model: 'AI 模型', staff: '员工开通' };

    function SetupWizard({ initial = null, admin = true, section = '', sections = [], onSelect, renderSection,
      onClose, onLogout, onSetupChanged, onConnect }) {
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
          other ? renderSection?.(other[0]) : current ? h(SetupStep, { key: current.id, step: current, onStep: replace,
            sandbox: setup.sandbox, onPrevious: previous ? () => select(previous.id) : null, onConnect })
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
            ? '现在是「只建议」：日报判断由销售确认后计入。客户明确表达的资料会自动入档。'
            : '现在是「自动计入」：把握高的判断计入启用后的日报。客户资料持续整理。')),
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
