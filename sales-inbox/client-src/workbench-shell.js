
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
        if (!next?.config || typeof next.targetReady !== 'boolean') throw new Error('未取得飞书归档配置，请重新读取。');
        setStatus(next);
        const cfg = next?.config || {};
        setSpaceId(cfg.space || '');
        setSpaceName(cfg.spaceName || '');
        setRootNode(cfg.rootNode || '');
        setLinkField(cfg.linkField || '跟进纪要');
      });
      const [loadError,setLoadError] = useState('');
      const retryStatus = () => {
        setLoadError('');
        void loadStatus().catch(error => setLoadError(error.message || '飞书设置读取失败。'));
      };
      useEffect(retryStatus, []);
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
            autoPrepareFolders: Boolean(input.autoPrepareFolders),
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
      const toggle = (name, label, note, checked) => h('label', { key: name, className: 'sales-switch-row' },
        h('span', { className: 'sales-switch-copy' }, h('span', null, label), note && h('small', null, note)),
        h('input', { name, type: 'checkbox', className: 'sales-switch-input', defaultChecked: checked, disabled: busy }));
      return h('div', { className: 'sales-set-stack', 'aria-label': '客户跟进档案设置' },
        !status && h(ReadStatus,{text:'正在读取客户档案设置…',error:loadError,retry:retryStatus}),
        busy && h(ReadStatus,{text:'正在处理飞书档案设置…',compact:true}),
        status?.configurationIssue && h('div',{className:'sales-redline-warn',role:'status'},status.configurationIssue),
        status?.pilot && h('div',{role:'status'},'当前仅同步指定客户，其他记录保留在工作台。'),
        status?.permissionDeniedCount > 0 && h('div', { className: 'sales-redline-warn', role: 'status', style: { marginBottom: '10px' } },
          glyph('shield', 13),
          h('span', null, '当前有 ' + status.permissionDeniedCount + ' 份飞书档案缺少编辑权限，已自动 30 分钟退避冷却，不影响其他档案正常写入。')),
        status && h('form', { className: 'sales-set-stack', onSubmit: save },
          h('section', { className: 'sales-nset-section' },
            h('div', { className: 'sales-nset-heading' }, h('h3', null, '跟进档案存放位置')),
            h('div', { className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, '飞书知识库'),
                h('p', { className: 'sales-nset-sub' }, spaceName || (spaceId ? '已选（' + spaceId + '）' : '尚未选择目标知识库'))),
              h('div', { className: 'sales-nset-ctrl' },
                spaces.length > 0 && h('select', { className: 'sales-nset-input-md', value: spaceId, disabled: busy, 'aria-label': '选择知识库', onChange: event => {
                  const chosen = spaces.find(item => item.spaceId === event.target.value);
                  setSpaceId(event.target.value);
                  if (chosen) setSpaceName(chosen.name);
                  setTree(null);
                } }, h('option', { value: '' }, '选一个知识库'), ...spaces.map(item => h('option', { key: item.spaceId, value: item.spaceId }, item.name))),
                button(spaces.length ? '重新读取' : '选择知识库', { disabled: busy || !status.transportReady, onClick: () => void run({ action: 'spaces' }, false) }))),
            h('div', { className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, '允许归档的总目录'),
                h('p', { className: 'sales-nset-sub' }, rootNode ? '限定仅存在所选总目录下方（' + rootNode + '）' : '默认整个知识库均可选作个人归档目录')),
              h('div', { className: 'sales-nset-ctrl' },
                spaceId && button('选择总目录', { disabled: busy || !status.transportReady, onClick: () => void run({ action: 'tree', space: spaceId }, false) }))),
            tree && h('div', { className: 'sales-nset-tree' },
              tree.nodes.length ? h('div', { className: 'sales-nset-section' }, ...tree.nodes.map(node =>
                h('div', { key: node.nodeToken, className: 'sales-nset-row' },
                  h('div', { className: 'sales-nset-meta' }, h('span', { className: 'sales-nset-label' }, node.title)),
                  h('div', { className: 'sales-nset-ctrl' },
                    quietButton('就用这个', { disabled: busy, onClick: () => { setRootNode(node.nodeToken); setTree(null); } }),
                    node.hasChild && quietButton('看下一级', { disabled: busy, onClick: () => void run({ action: 'tree', space: spaceId, parent: node.nodeToken }, false) })))))
                : caption('这一层下面没有目录了'))),
          h('section', { className: 'sales-nset-section' },
            h('div', { className: 'sales-nset-heading' }, h('h3', null, '档案写入与排版')),
            toggle('enabled', '把跟进档案写进飞书知识库', '按「一客一档」自动维护客户独立跟进文档。', config.enabled === true),
            toggle('bitableEnabled', '档案链接回写飞书客户表', '生成或更新档案后自动回填链接字段。', defaultBitable),
            toggle('enableGraphics', '档案中嵌入图文卡片', '自动生成客户全景卡与推进流程图。', defaultGraphics),
            toggle('auto', '后台静默自动整理', '销售提交沟通记录后自动建档，后续更新同一份档案。', config.auto === true),
            h('div', { className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, '档案排版样式'),
                h('p', { className: 'sales-nset-sub' }, '选择写入飞书文档的模板风格')),
              h('div', { className: 'sales-nset-ctrl' },
                h('select', { className: 'sales-nset-input-md', name: 'renderMode', defaultValue: config.renderMode || 'rich-minutes', disabled: busy },
                  h('option', { value: 'rich-minutes' }, '图文版（推荐）'), h('option', { value: 'classic' }, '纯文字版'))))),
          h('section', { className: 'sales-nset-section' },
            h('div', { className: 'sales-nset-heading' }, h('h3', null, '销售个人目录权限')),
            toggle('allowSalesSelfSelect', '允许销售自选存放目录', '在上方总目录范围内自主选择归档位置。', defaultSelf),
            toggle('allowSalesCreateFolder', '允许销售新建个人目录', '首次绑定时可在知识库内一键创建目录。', defaultCreate),
            toggle('autoPrepareFolders', '自动准备销售个人目录', '开启飞书自动发布后，按在职销售资格检查。已有同名目录须核实编辑人，不自动迁移档案。', config.autoPrepareFolders === true),
            toggle('allowMove', '允许迁移原档案', '客户转交后仍须管理员逐份核验，开启此项不会批量迁档。', config.allowMove === true),
            status.locations?.length > 0 && h('div', { className: 'sales-nset-section' },
              h('div', { className: 'sales-nset-heading' }, h('h3', null, '当前各成员归档目录')),
              ...status.locations.map(item => h('div', { key: item.id, className: 'sales-nset-row' },
                h('div', { className: 'sales-nset-meta' },
                  h('span', { className: 'sales-nset-label' }, item.name)),
                h('div', { className: 'sales-nset-ctrl' },
                  h('span', { className: 'sales-nset-sub' }, item.location
                    ? (item.location.pathTitles?.join(' / ') || item.location.title) + (item.location.source === 'self' ? ' · 自选' : ' · 管理员配')
                    : '尚未选择')))))),
          h('details', { className: 'sales-nset-disclosure' }, h('summary', null, '技术参数（一般不用改）'),
            h('div', { className: 'sales-nset-disclosure-body' },
              status.runtime && caption(status.runtime.ready ? '整理服务正常' + (status.runtime.model ? ' · ' + status.runtime.model : '') : (status.runtime.reason || '整理服务未就绪')),
              caption(!status.targetReady ? '还没选存放位置' : !status.writePermitted ? '飞书现在只能读不能写' : status.transportReady ? '飞书应用正常' : '飞书应用还没配好'),
              h('div', { className: 'sales-nset-grid2' },
                h('label', null, '知识库空间 ID', h('input', { name: 'space', value: spaceId, disabled: busy, onChange: event => setSpaceId(event.target.value) })),
                h('label', null, '知识库显示名', h('input', { name: 'spaceName', value: spaceName, disabled: busy, onChange: event => setSpaceName(event.target.value) })),
                h('label', null, '总目录节点（Token 或链接）', h('input', { name: 'rootNode', value: rootNode, disabled: busy, onChange: event => setRootNode(event.target.value) })),
                h('label', null, '整理用 AI 模型（留空用默认）', h('input', { name: 'model', defaultValue: config.model || '', disabled: busy })),
                h('label', null, '客户表档案链接列名', h('input', { name: 'linkField', value: linkField, disabled: busy, onChange: event => setLinkField(event.target.value) })),
                h('label', null, '客户表跟进摘要列名（选填）', h('input', { name: 'progressField', defaultValue: config.progressField || '', disabled: busy }))),
              status.original?.configured && h('div', { className: 'sales-actions' },
                quietButton('在客户表里建链接列', { disabled: busy || !status.transportReady || !status.writePermitted,
                  onClick: () => void run({ action: 'ensure-link-field', fieldName: linkField || '跟进纪要' }, false) })),
              h('label', { className: 'sales-set-field' }, '手动指定销售目录（JSON，旧配置兼容）',
                h('textarea', { name: 'parents', defaultValue: JSON.stringify(config.parents || {}, null, 2), rows: 3, disabled: busy })))),
          h('div', { className: 'sales-nset-footer' },
            quietButton('核对目录和字段', { disabled: busy, onClick: () => void run({ action: 'check' }, false) }),
            button(busy ? '保存中…' : '保存档案设置', { type: 'submit', className: 'sales-button sales-primary', disabled: busy }))),
        status?.targetReady && h('details', { className: 'sales-nset-disclosure', style: { marginTop: '12px' } }, h('summary', null, '绑定已有历史客户文档'),
          h('div', { className: 'sales-nset-disclosure-body' },
            h('form', { className: 'sales-form', onSubmit: event => {
              event.preventDefault();
              if (!status.writePermitted) return;
              void run({ action: 'bind', ...Object.fromEntries(new FormData(event.currentTarget)) });
            } },
              h('div', { className: 'sales-nset-inline-form' },
                h('input', { name: 'id', required: true, placeholder: '输入客户编号' }),
                quietButton('找候选文档', { disabled: busy, onClick: event => void run({ action: 'candidates', id: event.currentTarget.form.elements.id.value }, false) })),
              ...candidates.map(item => caption(item.title, { key: item.nodeToken })),
              status.writePermitted && h('div', { className: 'sales-nset-inline-form' },
                h('input', { name: 'nodeToken', required: true, placeholder: '要绑定的飞书文档节点 Token' }),
                button('绑定', { type: 'submit', disabled: busy }))))),
        message && h('p', { className: 'sales-nset-hint', role: 'status' }, message));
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
      const [readError,setReadError] = useState('');
      const loadInfo = () => {
        setReadError('');
        return salesApi('followup-location').then(data=>{
          if (typeof data?.configured !== 'boolean' || (data.configured && !data.space?.id)) throw new Error('未能确认知识库设置，请重试。');
          setInfo(data);
        });
      };
      const retryInfo = () => { void loadInfo().catch(error=>setReadError(error.message)); };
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
      useEffect(retryInfo,[]);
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
      return h('div', { className: 'sales-nset-section', 'aria-label': '我的飞书档案位置' },
        !info && h(ReadStatus,{text:'正在读取飞书知识库设置…',error:readError,retry:retryInfo}),
        busy && h(ReadStatus,{text:'正在处理飞书目录…',compact:true}),
        info && !info.configured && h('div',{className:'ds-setup-hint'},
          h('strong',null,'飞书归档目录尚未配置'),
          caption('请联系管理员配置客户知识库。配置后可在这里核对归档位置，客户页会在收到回执后显示档案链接。'),
          quietButton('重新检查',{onClick:()=>{setInfo(null);retryInfo();}})),
        info && info.configured && h(Fragment, null,
          h('div', { className: 'sales-nset-row' },
            h('div', { className: 'sales-nset-meta' },
              h('span', { className: 'sales-nset-label' }, '目标知识库'),
              h('p', { className: 'sales-nset-sub' }, '公司统一指定的客户跟进档案存放空间')),
            h('div', { className: 'sales-nset-ctrl' },
              h('span', { className: 'sales-nset-val' }, info.space.name || info.space.id))),
          h('div', { className: 'sales-nset-row' },
            h('div', { className: 'sales-nset-meta' },
              h('span', { className: 'sales-nset-label' }, '当前归档目录'),
              h('p', { className: 'sales-nset-sub' }, info.current
                ? (info.current.pathTitles || [info.current.title]).join(' / ')
                : '尚未选择个人目录，可在下方浏览目录树或粘贴链接绑定')),
            h('div', { className: 'sales-nset-ctrl' },
              info.current && httpsLink(info.current.url) && h('a', { href: info.current.url, target: '_blank', rel: 'noreferrer', className: 'sales-button' }, '在飞书打开 ↗'),
              info.current && info.allowSelfSelect && info.current.source === 'self' && quietButton('解除自选', { disabled: busy, onClick: () => void commit({ action: 'clear' }) }))),
          info.allowSelfSelect && h(Fragment, null,
            info.existingDocCount > 0 && info.allowMove && h('label', { className: 'sales-switch-row' },
              h('span', { className: 'sales-switch-copy' },
                h('span', null, '切换目录时同步迁移已有文档'),
                h('small', null, '名下已有 ' + info.existingDocCount + ' 份客户跟进文档，开启后换目录时将一并移动')),
              h('input', { type: 'checkbox', className: 'sales-switch-input', checked: migrate, disabled: busy, onChange: event => setMigrate(event.target.checked) })),
            h('div', { className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, '知识库目录树'),
                h('p', { className: 'sales-nset-sub' }, '浏览公司知识库层级，选择已有目录或在指定位置新建个人目录')),
              h('div', { className: 'sales-nset-ctrl' },
                stack.length > 0 && quietButton('返回上一级', { disabled: busy, onClick: () => {
                  const prev = stack.slice(0, -1);
                  void loadTree(prev.at(-1)?.nodeToken || '', prev);
                } }),
                button(tree ? '刷新目录' : '浏览知识库目录', {
                  disabled: busy,
                  onClick: () => void loadTree(tree?.parent || '', stack),
                }))),
            tree && h('div', { className: 'sales-nset-tree' },
              h('div', { className: 'sales-nset-tree-bar' },
                h('span', null, '当前位置：' + (tree.breadcrumb?.length ? tree.breadcrumb.join(' / ') : (tree.spaceName || '知识库根目录')))),
              tree.nodes.length ? h('div', { className: 'sales-nset-section' }, ...tree.nodes.map(node =>
                h('div', { key: node.nodeToken, className: 'sales-nset-row' },
                  h('div', { className: 'sales-nset-meta' },
                    h('span', { className: 'sales-nset-label' },
                      glyph('folder', 14),
                      node.title,
                      node.isMine && pill('当前已选', 'green'),
                      node.claimedByOther && pill('已被 ' + node.ownerName + ' 使用', 'orange'))),
                  h('div', { className: 'sales-nset-ctrl' },
                    !node.claimedByOther && !node.isMine && button('选为我的目录', {
                      disabled: busy, onClick: () => void commit({ action: 'select', nodeToken: node.nodeToken, migrateExisting: migrate }),
                    }),
                    node.hasChild && quietButton('进入下级 ›', {
                      disabled: busy, onClick: () => void loadTree(node.nodeToken, [...stack, node]),
                    })))))
                : h('p', { className: 'sales-nset-hint' }, '当前目录下暂无子节点，你可以直接在下方新建个人目录。'),
              info.allowCreateFolder && h('form', { className: 'sales-nset-inline-form', style: { paddingTop: '6px' }, onSubmit: event => {
                event.preventDefault();
                void commit({ action: 'create', parentToken: tree.parent || '', title: newTitle, migrateExisting: migrate });
              } },
                h('input', { value: newTitle, disabled: busy, maxLength: 80, onChange: event => setNewTitle(event.target.value), placeholder: '新目录名称' }),
                button('在此处新建目录', { type: 'submit', disabled: busy || !newTitle.trim() }))),
            h('div', { className: 'sales-nset-row is-stack' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, '按飞书链接直接绑定'),
                h('p', { className: 'sales-nset-sub' }, '直接粘贴你的飞书知识库节点 URL，跳过目录树快速绑定')),
              h('form', { className: 'sales-nset-inline-form', onSubmit: event => {
                event.preventDefault();
                void commit({ action: 'select', url: pasteUrl, migrateExisting: migrate });
              } },
                h('input', { value: pasteUrl, disabled: busy, onChange: event => setPasteUrl(event.target.value),
                  placeholder: 'https://xxx.feishu.cn/wiki/...' }),
                button('按链接绑定', { type: 'submit', disabled: busy || !pasteUrl.trim() }))))),
        message && h('p', { className: 'sales-nset-hint', role: 'status' }, message));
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
      ready: ['开通完成', '进入销售工作台'],
    };
    const stepDone = step => ['done', 'verified'].includes(step.status) || step.id === 'wecom' && step.status === 'pending-verify';
    const onboardingComplete = steps => Boolean(steps?.length && steps.every(stepDone));
    function OnboardingSteps({ initial, steps = initial, name, onClose, onEnter, onRetry, onBack, stateError }) {
      if (!steps?.length || onboardingComplete(steps) && !onEnter) return null;
      return h('main', { className: 'sales-onboarding', 'aria-label': '员工首次登录' },
        h('div', { className: 'sales-onboarding-inner' },
          h('h1', null, '欢迎' + (name ? '，' + name : '')),
          ...steps.map(step => h('p', { key: step.id }, onboardingLabels[step.id]?.[0], ' · ',
            stepDone(step) ? '已完成' : step.message || '待完成')),
          steps.some(step => step.id === 'wecom' && !stepDone(step)) &&
            button('绑定企业微信', { onClick: () => window.dispatchEvent(new Event('sales-binding-required')) }),
          stateError && caption(stateError, { role: 'alert' }),
          stateError && button('重试', { onClick: onRetry }),
          onEnter && button('进入工作台', { onClick: onEnter }),
          onBack && quietButton('返回', { onClick: onBack }),
          onClose && quietButton('退出登录', { onClick: onClose })));
    }

    function useOnboarding(enabled, personId) {
      const [state, setState] = useState({ steps: null, error: '' });
      const [revision, setRevision] = useState(0);
      const [review, setReview] = useState(false);
      const wasPending = useRef(false);
      const ready = onboardingComplete(state.steps);
      useEffect(() => {
        if (!enabled || ready) return;
        const controller = new AbortController();
        let reading = false;
        async function load() {
          if (reading) return;
          reading = true;
          try {
            const result = await salesApi('onboarding', null,
              AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]));
            if (!controller.signal.aborted) {
              const steps = Array.isArray(result.steps) ? result.steps : [];
              if (onboardingComplete(steps) && wasPending.current) setReview(true);
              if (steps.length && !onboardingComplete(steps)) wasPending.current = true;
              setState({ steps, canEnterWorkbench: result.canEnterWorkbench === true, error: '' });
            }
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
      }, [enabled, personId, ready, revision]);
      return { ...state, complete: ready && !review, review,
        enter: () => setReview(false), retry: () => setRevision(value => value + 1) };
    }

    async function copyText(value) {
      try { await navigator.clipboard.writeText(value); return true; } catch { return false; }
    }

    function CopyRow({ label, value }) {
      const [done, setDone] = useState('');
      return h('div', { className: 'sales-nset-row' },
        h('div', { className: 'sales-nset-meta' },
          h('span', { className: 'sales-nset-label' }, label),
          label === '当前出口 IP' && h('p', { className: 'sales-nset-sub' }, '复制后填到企微后台：应用管理 → 自建应用 → 企业可信 IP')),
        h('div', { className: 'sales-nset-ctrl' },
          h('code', { className: 'sales-nset-code' }, value),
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
      if (field.type === 'toggle') {
        return h('label', { className: 'sales-switch-row', htmlFor: id },
          h('span', { className: 'sales-switch-copy' },
            h('span', null, field.label + (field.required ? ' *' : '')),
            field.help && h('small', null, field.help)),
          h('input', { ...common, type: 'checkbox', className: 'sales-switch-input', checked: Boolean(value), onChange: event => onChange(event.target.checked) }));
      }
      let control;
      if (field.type === 'select') {
        control = h('select', { ...common, className: 'sales-nset-input-md', value: value ?? '', onChange: event => onChange(event.target.value) },
          ...(field.options || []).map(option => h('option', { key: option.value, value: option.value }, option.label)));
      } else {
        const secretSet = field.type === 'secret' && field.value?.set;
        control = h('input', {
          ...common, className: 'sales-nset-input-md', autoComplete: 'off', value: value ?? '',
          type: field.type === 'secret' ? 'password' : ['number', 'time'].includes(field.type) ? field.type : 'text',
          placeholder: field.type === 'secret' ? (secretSet ? '已填写，留空表示不修改' : '请粘贴') : '',
          onChange: event => onChange(event.target.value),
        });
      }
      return h('div', { className: 'sales-nset-row' },
        h('label', { className: 'sales-nset-meta', htmlFor: id },
          h('span', { className: 'sales-nset-label' }, field.label + (field.required ? ' *' : '')),
          field.help && h('p', { className: 'sales-nset-sub' }, field.help)),
        h('div', { className: 'sales-nset-ctrl' }, control));
    }

    function SetupStep({ step, onStep, requestSetup = body => salesApi('setup', body) }) {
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
      return h('div', { className: 'sales-nset-section', 'aria-busy': Boolean(busy) },
        busy && h(ReadStatus,{text:'正在处理设置…',compact:true}),
        note && h('p', { className: 'sales-feedback', 'data-error': note.error, role: note.error ? 'alert' : 'status', style: { marginBottom: '8px' } }, note.text),
        fields.length > 0 && h('form', { id: 'sales-setup-form', className: 'sales-nset-section', onSubmit: event => void saveAndCheck(event) },
          ...fields.map(field => h(Fragment, { key: field.key },
            field.key === 'bChatId' && h('div', { className: 'sales-nset-heading' }, h('h3', null, 'B 端 / C 端分群')),
            h(SetupField, { field, value: values[field.key], disabled: Boolean(busy), onChange: value => edit(field.key, value) }),
            field.key === 'dailyCollectAt' && values.dailyCollectAt !== '18:30' &&
              h('div', { className: 'sales-actions', style: { paddingBottom: '6px' } },
                quietButton('恢复默认 18:30', { disabled: Boolean(busy), onClick: () => edit(field.key, '18:30') })))),
          step.id === 'notify' && values.chatId !== values.dailyChatId && (values.chatId || values.dailyChatId) &&
            h('div', { className: 'sales-actions', style: { padding: '6px 0' } },
              quietButton('两个播报共用一群', { disabled: Boolean(busy),
                onClick: () => edit(values.chatId ? 'dailyChatId' : 'chatId', values.chatId || values.dailyChatId) }))),
        // 技术信息（安装包校验值、证书指纹）收起来，配置后台需要的地址和 IP 照常显示
        ...(step.copy || []).filter(row => !/SHA|指纹|证书/.test(row.label)).map(row => h(CopyRow, { key: row.label, label: row.label, value: row.value })),
        (step.copy || []).some(row => /SHA|指纹|证书/.test(row.label)) && h('details', { className: 'sales-nset-disclosure' }, h('summary', null, '技术信息（一般用不到）'),
          h('div', { className: 'sales-nset-disclosure-body' },
            ...step.copy.filter(row => /SHA|指纹|证书/.test(row.label)).map(row => h(CopyRow, { key: row.label, label: row.label, value: row.value })))),
        step.qr && h('div', { className: 'sales-nset-row' },
          h('div', { className: 'sales-nset-meta' }, h('span', { className: 'sales-nset-label' }, '员工安装指引二维码'), h('p', { className: 'sales-nset-sub' }, '在办公内网打开安装指引')),
          h('div', { className: 'sales-nset-ctrl' }, h('img', { alt: '员工安装指引二维码', width: 120, height: 120, src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(step.qr) }))),
        h('div', { className: 'sales-nset-heading', style: { marginTop: '8px' } },
          h('h3', null, '检测结果'),
          h('div', { className: 'sales-nset-ctrl' },
            ...actions.filter(action => action.id !== 'list-groups').map(action => button(busy === action.label ? '处理中…' : action.label,
              { key: action.id, disabled: Boolean(busy) || action.disabled || (action.id === 'test-notify' && Boolean(draft?.values.chatId !== undefined)),
                onClick: () => void (action.id === 'create-group' ? run(action.label, { action: action.id, version }, mergeGroup) :
                  action.id === 'test-notify' ? run(action.label, { action: 'test-notify', version }, result => setNote({
                    text: (result.patched ? '群通知验证卡已发送并更新' : '群通知验证卡已发送，卡片更新失败') + ' · ' + result.mentionNote,
                    error: !result.patched })) : run(action.label, { action: action.id })) })),
            actions.some(action => action.id === 'list-groups') && button('选择播报群', { disabled: Boolean(busy),
              onClick: () => void run('读取群…', { action: 'list-groups' }, result => setGroups(result.groups || [])) }),
            quietButton(busy === '检测中…' ? '检测中…' : '重新检测', { disabled: Boolean(busy), onClick: () => void run('检测中…', { action: 'check', step: step.id }) }))),
        groups && (groups.length ? h('div', { className: 'sales-nset-row' },
          h('select', { className: 'sales-nset-input-md', value: groupId, onChange: event => setGroupId(event.target.value), 'aria-label': '播报群' },
            h('option', { value: '' }, '选择一个群'), ...groups.map(group => h('option', { key: group.chatId, value: group.chatId }, group.name))),
          button('使用这个群', { className: 'sales-button sales-primary', disabled: !groupId || Boolean(busy),
            onClick: () => void run('保存群…', { action: 'select-group', chatId: groupId, version }, mergeGroup) }))
          : h('p', { className: 'sales-nset-hint' }, '机器人还不在任何群里：先在飞书新建群「销售通知播报」，把应用机器人拉进群，再点「选择播报群」。')),
        (step.checks || []).length ? h('div', { className: 'sales-nset-section' },
          ...step.checks.map(check => h('div', { key: check.id, className: 'sales-nset-row is-top' },
            h('div', { className: 'sales-nset-meta' },
              h('span', { className: 'sales-nset-label' }, check.label),
              check.message && h('p', { className: 'sales-nset-sub' }, check.message),
              check.fix && check.status !== 'ok' && h('p', { className: 'sales-nset-sub' }, '怎么处理：' + check.fix)),
            h('div', { className: 'sales-nset-ctrl' },
              h('span', { className: 'sales-nset-status', 'data-tone': toneOf(check.status) },
                h('span', { className: 'sales-nset-dot', 'aria-hidden': true }),
                stateText[check.status] || stateText.todo)))))
          : h('p', { className: 'sales-nset-hint' }, '还没有检测。'),
        fields.length > 0 && h('div', { className: 'sales-nset-footer' },
          h('button', { type: 'submit', form: 'sales-setup-form', className: 'sales-button sales-primary',
            disabled: Boolean(busy) }, busy || '保存并检测')));
    }

    const setupLabels = { feishu: '公司飞书', wecom: '企业微信', tables: '飞书表格', notify: '消息提醒', model: 'AI 模型' };
    const setupIcons = { feishu: 'message', wecom: 'chat', tables: 'overview', notify: 'zap', model: 'sparkle' };
    const setupBlurbs = {
      feishu: '用公司飞书登录工作台，读写飞书表格和知识库。', wecom: '读取企业微信里的客户和聊天。',
      tables: '客户和日报写进哪几张飞书表，字段齐不齐。', notify: '客户等太久没人回时，在飞书群里提醒。',
      model: '画像、回复、跟进判断都用这个 AI 模型。',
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
      const serviceRow = (step, isFine) => h('button', {
        key: step.id, type: 'button', className: 'sales-nset-row is-clickable', onClick: () => onOpen(step.id),
      },
        h('div', { className: 'sales-nset-ctrl', style: { gap: '12px', flex: 1, justifyContent: 'flex-start', minWidth: 0 } },
          h('span', { className: 'sales-nset-icon', 'aria-hidden': true }, glyph(setupIcons[step.id] || 'plug', 15)),
          h('div', { className: 'sales-nset-meta' },
            h('span', { className: 'sales-nset-label' }, setupLabels[step.id] || step.title),
            h('p', { className: 'sales-nset-sub' }, isFine ? (step.summary || setupBlurbs[step.id] || '连接正常') : stepIssue(step)))),
        h('div', { className: 'sales-nset-ctrl' },
          h('span', { className: 'sales-nset-status', 'data-tone': isFine ? 'green' : toneOf(step.status) },
            h('span', { className: 'sales-nset-dot', 'aria-hidden': true }),
            isFine ? '正常' : '去处理'),
          h('span', { className: 'sales-nset-chev', 'aria-hidden': true }, '›')));
      return h('div', { className: 'sales-set-stack' },
        h(ReadCount,{title:'已通过配置检测',value:fine.length,total:steps.length}),
        pending.length > 0 && h('section', { className: 'sales-nset-section' },
          h('div', { className: 'sales-nset-heading' }, h('h3', null, '待处理（' + pending.length + ' 项）')),
          ...pending.map(step => serviceRow(step, false))),
        fine.length > 0 && h('section', { className: 'sales-nset-section' },
          pending.length > 0 && h('div', { className: 'sales-nset-heading' }, h('h3', null, '运行正常')),
          ...fine.map(step => serviceRow(step, true))));
    }

    // 设置页：整页显示（不再是弹窗）。左边菜单分「我的 / 公司 / 团队」，右边统一「标题 + 说明 + 卡片」。
    function SetupWizard({ initial = null, admin = true, section = '', sections = [], onSelect, renderSection,
      onClose, onLogout, onSetupChanged }) {
      const [setup, setSetup] = useState(initial);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        if (initial || !admin) return;
        const controller = new AbortController();
        setError('');
        salesApi('setup', null, controller.signal).then(result => {
          if (controller.signal.aborted) return;
          if (!Array.isArray(result?.steps)) return setError('未取得外部服务清单。');
          setError(''); setSetup(result);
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
          admin && teamMode && h('a', {
            className: 'sales-set-item sales-set-admin-link', href: '/office-admin', target: '_blank', rel: 'noreferrer',
          }, glyph('arrowUpRight', 15), h('span', null, '公司管理后台')),
          onLogout && h('button', { type: 'button', className: 'sales-set-item sales-set-logout',
            onClick: async () => await askConfirm('确定退出登录？退出后要重新用飞书扫码登录。') && onLogout() }, glyph('back', 16), h('span', null, '退出登录'))),
        h('main', { className: 'sales-set-main' },
          h('header', { className: 'sales-set-head' },
            h('span', { className: 'sales-set-close' }, h(CloseButton, { onClose })),
            step && selected === 'connect' && h('button', { type: 'button', className: 'sales-set-crumb', onClick: () => onSelect?.('connect') }, '‹ ' + (current[1] || '连接')),
            h('div', { className: 'sales-set-title' }, h('h1', null, heading),
              selected === 'connect' && !step && connections.length > 0 && h('span', { className: 'sales-pill', 'data-tone': pendingCount ? 'orange' : 'green' },
                pendingCount ? pendingCount + ' 项要处理' : '全部正常'),
              step && h('span', { className: 'sales-pill', 'data-tone': toneOf(step.status) }, stateText[step.status] || '还没检测')),
            blurb && h('p', null, blurb)),
          selected === 'connect' || selected === 'notify'
            ? (step ? h(SetupStep, { key: step.id, step, onStep: replace })
              : selected === 'connect'
                ? h('div', { className: 'sales-set-stack' },
                  connections.length ? h(ConnectOverview, { steps: connections, onOpen: onSelect })
                    : error ? h(Fragment, null, caption(error, { role: 'alert' }), button('重新读取', { onClick: () => setRevision(value => value + 1) }))
                    : setup ? caption('暂无可配置的外部服务。') : h(ReadStatus,{text:'正在读取外部服务连接…'}),
                  renderSection?.('status'))
                : error ? h(Fragment, null, caption(error, { role: 'alert' }), button('重新读取', { onClick: () => setRevision(value => value + 1) }))
                : setup ? caption('尚未配置通知设置项。', { role: 'status' })
                : h(ReadStatus,{text:'正在读取通知设置…'}))
            : renderSection?.(selected)));
    }

    function AiShadowSettings() {
      const [state, setState] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const retry = () => {
        setError('');
        void salesApi('ai-shadow').then(data=>{
          if (!data?.mode) return setError('未取得 AI 设置，请重试。');
          setState(data);
        },failure=>setError(failure.message));
      };
      useEffect(retry,[]);
      async function save(body) {
        setBusy(true);
        setError('');
        try { setState(await salesApi('ai-shadow', body)); } catch (failure) { setError(failure.message); } finally { setBusy(false); }
      }
      if (!state) return h(ReadStatus,{error,text:'正在读取 AI 设置…',retry});
      const labels = { communication: '有效沟通', appointment: '约了时间', diagnosis: '做完诊断', grade: '客户等级' };
      const choose = async mode => {
        if (mode === state.mode) return;
        if (mode === 'auto' && !(await askConfirm('改成「AI 有把握的直接算」后，从今天起 AI 把握高的判断会直接记进日报，确定吗？'))) return;
        void save({ action: 'set-mode', mode });
      };
      const option = (mode, title, note) => h('button', { type: 'button', className: 'sales-nset-choice', 'aria-pressed': state.mode === mode,
        disabled: busy, onClick: () => choose(mode) }, h('strong', null, title), h('small', null, note));
      return h('div', { className: 'sales-set-stack' },
        error && caption(error, { role: 'alert' }),
        h('section', { className: 'sales-nset-section' },
          h('div', { className: 'sales-nset-heading' }, h('h3', null, 'AI 的判断怎么算进日报')),
          h('div', { className: 'sales-nset-choices' },
            option('shadow', '先给建议，销售确认后才算', '稳妥。AI 只给建议，销售点确认才记进日报。'),
            option('auto', 'AI 有把握的直接算', '省事。AI 把握高的判断直接记进日报，拿不准的仍要人确认。')),
          h('p', { className: 'sales-nset-hint' }, '客户自己说出来的资料（科目、城市、学员人数等）不管选哪种，都会自动记进客户档案。')),
        h('section', { className: 'sales-nset-section' },
          h('div', { className: 'sales-nset-heading' },
            h('h3', null, 'AI 判断准不准'),
            state.daily && h('small', null, '今日已用 ' + state.daily.used + ' 次' + (state.daily.limit ? ' / 上限 ' + state.daily.limit : ''))),
          ...Object.entries(labels).map(([key, label]) => {
            const row = state.stats?.[key] || {};
            return h('div', { key, className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, label),
                h('p', { className: 'sales-nset-sub' }, 'AI 判断了 ' + (row.judged || 0) + ' 次，人工核对过 ' + (row.reviewed || 0) + ' 次')),
              h('div', { className: 'sales-nset-ctrl' },
                h('span', { className: 'sales-nset-rate' }, row.rate == null ? '还没人核对' : '和人一致 ' + Math.round(row.rate * 100) + '%')));
          }),
          state.daily?.paused && h('div', { className: 'sales-nset-row' },
            h('div', { className: 'sales-nset-meta' },
              h('span', { className: 'sales-nset-label' }, 'AI 额度状态'),
              h('p', { className: 'sales-nset-sub' }, '已暂停，将于 ' + when(state.daily.pausedUntil) + ' 自动恢复')),
            h('div', { className: 'sales-nset-ctrl' },
              quietButton('立即恢复', { disabled: busy, onClick: () => void save({ action: 'resume-model' }) })))));
    }
