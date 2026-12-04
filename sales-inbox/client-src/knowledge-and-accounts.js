
    function SalesKnowledgePanel({ onClose }) {
      const [content, setContent] = useState(null);
      const [error, setError] = useState('');
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        const controller = new AbortController();
        setContent(null);
        setError('');
        fetch(teamMode ? teamApi + 'knowledge' : '/api/sales/knowledge', { signal: controller.signal }).then(async response => {
          checkSession(response);
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '无法读取飞书知识库。');
          if (!controller.signal.aborted) setContent(result);
        }).catch(error => {
          if (!controller.signal.aborted) setError(error.message);
        });
        return () => controller.abort();
      }, [revision]);
      const link = (label, url) => {
        const href = httpsLink(url);
        return href ? h('a', { href, target: '_blank', rel: 'noreferrer' }, label) : label;
      };
      return h('section', { className: 'sales-daily', 'aria-label': '飞书知识库' },
        h('div', { className: 'sales-sync-head' },
          h('h2', null, content?.title || '飞书知识库'),
          h('div', { className: 'sales-actions' },
            content?.home && link('在飞书打开知识库', content.home),
            button('重新读取', { onClick: () => setRevision(current => current + 1) }),
            button('返回工作台', { onClick: onClose }))),
        error && caption(error, { role: 'alert' }),
        !content && !error && caption('正在读取飞书知识库…', { role: 'status' }),
        content && h('div', { className: 'sales-knowledge-grid' },
          h('section', { 'aria-label': '知识库目录' },
            h('h3', null, '知识库目录'),
            h('ul', null, ...content.nodes.map(item => h('li', { key: item.url }, link(item.title, item.url)))),
            content.hasMore && caption('更多目录可在飞书中查看。')),
          h('section', { 'aria-label': '产品资料预览' },
            h('h3', null, '产品资料预览'),
            content.sample ? h(Fragment, null,
              link(content.sample.title, content.sample.url),
              h('p', null, content.sample.content.replace(/^#+\s*/gm, '')))
              : caption('正文预览暂不可读，可从目录打开飞书原文。'))));
    }

    function outsideSalesRoster(person) {
      return person.status === 'dismissed' || person.status === 'disabled';
    }

    function PeoplePanel({ currentPersonId, onClose, onChanged }) {
      const [people, setPeople] = useState([]);
      const [rolesEditable, setRolesEditable] = useState(false);
      const [linesEditable, setLinesEditable] = useState(false);
      const [working, setWorking] = useState(true);
      const [message, setMessage] = useState('');
      async function request(body) {
        const response = await fetch(teamApi + 'people', body ? {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        } : {});
        checkSession(response);
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        setPeople(data.people);
        setRolesEditable(data.rolesEditable === true);
        setLinesEditable(data.linesEditable === true);
      }
      useEffect(() => {
        request().catch(error => setMessage(error.message)).finally(() => setWorking(false));
      }, []);
      async function save(body) {
        setWorking(true);
        setMessage('');
        try {
          await request(body);
          if (['transfer-all', 'dismiss', 'restore'].includes(body.action)) await onChanged();
          setMessage({
            disable: '已停用，他不能再登录和同步了。',
            enable: '已恢复。该员工需重新登录飞书并配对电脑。',
            dismiss: '已移出销售名单。名下客户已保留，可在「已移出」中批量转交。',
            restore: '已恢复到销售名单。',
            'transfer-all': '客户已转交。移交记录可在团队页查看。',
            access: '角色和团队已保存。该员工需重新登录飞书并配对电脑。',
            rebind: '企微已重新绑定。该员工需重新登录飞书并配对电脑。',
            unbind: '企微已解绑，原来那台电脑不能再同步了。',
            'confirm-wecom': '企微已手动确认。',
            'business-line': '业务线已保存，之后的新客提醒和日报会发到对应的群。',
          }[body.action]);
        } catch (error) {
          setMessage(error.message);
        } finally {
          setWorking(false);
        }
      }
      const option = (value, title) => h('option', { key: value, value }, title);
      const recipients = people.filter(person => person.status === 'active' && person.wecomBound &&
        (person.roles || [person.role]).some(role => ['sales', 'sales_rep'].includes(role)));
      const wecomLabels = { todo: '待绑定企业微信', verified: '企微已确认', 'pending-verify': '企微待确认', mismatch: '企微账号不一致' };
      const submit = (event, data) => {
        event.preventDefault();
        void save({ ...Object.fromEntries(new FormData(event.currentTarget)), ...data });
      };
      const archivedGroup = (status, label) => {
        const members = people.filter(person => person.status === status);
        return members.length > 0 && h('details', { className: 'sales-disclosure' },
          h('summary', null, label + '（' + members.length + ' 人）'),
          ...members.map(person => h('article', { className: 'sales-section', key: person.id },
            h('h3', null, person.name),
            Number.isInteger(person.customerCount) && caption('名下客户 ' + person.customerCount + ' 位'),
            status === 'dismissed' && rolesEditable && button('恢复', { disabled: working,
              onClick: async () => await askConfirm('将「' + person.name + '」恢复到销售名单？') &&
                void save({ action: 'restore', id: person.id }) }),
            status === 'disabled' && person.feishuBound && button('恢复在职', { disabled: working,
              onClick: async () => await askConfirm('恢复「' + person.name + '」的登录资格？员工需重新登录飞书并配对电脑。') &&
                void save({ action: 'enable', id: person.id }) }),
            rolesEditable && person.customerCount > 0 && (recipients.length
              ? h('form', { className: 'sales-actions', onSubmit: async event => {
                event.preventDefault();
                const recipient = recipients.find(row => row.id === event.currentTarget.elements.recipient.value);
                if (recipient && await askConfirm('将「' + person.name + '」名下全部客户转给「' + recipient.name + '」？')) {
                  void save({ action: 'transfer-all', fromId: person.id, id: recipient.id });
                }
              } }, h('label', null, '接手销售 ', h('select', { name: 'recipient', defaultValue: '', required: true, disabled: working },
                option('', '选择在职销售'), ...recipients.map(row => option(row.id, row.name)))),
              button('批量转移客户', { type: 'submit', disabled: working }))
              : caption('尚无已绑定企微的在职销售可以接手。')))));
      };
      return h('section', { className: 'sales-daily', 'aria-busy': working },
        h('div', { className: 'sales-person' }, h('h2', null, '人员管理'), button('关闭', { onClick: onClose })),
        message && h('p', { role: 'status' }, message),
        ...people.filter(person => !outsideSalesRoster(person)).map(person => h('article', { className: 'sales-section', key: person.id },
          h('h3', null, person.name),
          caption([person.status === 'pending-login' ? '未登录' :
            (wecomLabels[person.wecomBindingStatus] || wecomLabels.todo),
          Number.isInteger(person.customerCount) ? person.customerCount + ' 位客户' : null].filter(Boolean).join(' · ')),
          // 权限只分三种：超级管理员（可以有多位，能改所有设置）、主管（看全员，设置只读）、销售（只看自己）
          person.role === 'admin' && (person.id === currentPersonId || !rolesEditable) ?
            h('p', { className: 'sales-role-line' }, h('b', null, '超级管理员'), ' · 能改所有设置') :
            person.feishuBound && rolesEditable ? h('label', { className: 'sales-role-line' }, '角色 ',
              h('select', { value: ['admin', 'manager'].includes(person.role) ? person.role : 'sales', disabled: working,
                onChange: async event => {
                  const next = event.target.value;
                  const label = { admin: '超级管理员（能改所有设置）', manager: '主管', sales: '销售' }[next];
                  if (await askConfirm('把「' + person.name + '」改成' + label + '？改完需要重新登录。')) {
                    void save({ id: person.id, action: 'role', role: next });
                  }
                } },
              option('admin', '超级管理员（所有设置都能改）'),
              option('manager', '主管（看全员客户，设置只能看）'), option('sales', '销售（只看自己的客户）'))) :
            h('p', { className: 'sales-role-line' }, person.role === 'manager' ? '主管' : '销售'),
          person.role !== 'admin' && (linesEditable ? h('label', { className: 'sales-role-line' }, '业务线 ',
            h('select', { value: person.businessLine || '', disabled: working,
              onChange: event => void save({ id: person.id, action: 'business-line', line: event.target.value }) },
            option('', '未设置（发默认群）'), option('b', 'B 端'), option('c', 'C 端'))) :
            person.businessLine && h('p', { className: 'sales-role-line' }, '业务线 ' + (person.businessLine === 'b' ? 'B 端' : 'C 端'))),
          person.status === 'active' && h('div', { className: 'sales-actions' },
            person.wecomBindingStatus === 'pending-verify' && button('手动确认企微', { disabled: working,
              onClick: async () => await askConfirm('已人工核对这位员工的企微账号？') && void save({ action: 'confirm-wecom', id: person.id }) }),
            person.wecomBound && button('解绑企微', { disabled: working,
              onClick: async () => await askConfirm('解绑将撤回原登录和设备权限，继续吗？') && void save({ action: 'unbind', id: person.id }) }),
            h('details', { className: 'sales-set-tech' }, h('summary', null, person.wecomBound ? '换绑企微账号' : '手动绑定企微账号'),
              h('form', { className: 'sales-actions', onSubmit: async event => {
                event.preventDefault();
                const form = event.currentTarget;
                if (await askConfirm('确认用这个企微成员 ID 绑定？绑定后员工要重新登录和配对电脑。')) submit({ preventDefault() {}, currentTarget: form }, { action: 'rebind', id: person.id });
              } },
              h('label', null, '企微成员 ID ', h('input', { name: 'userId', required: true, maxLength: 128 })),
              button(person.wecomBound ? '换绑' : '绑定', { type: 'submit', disabled: working })))),
          person.id !== currentPersonId && person.status === 'pending-login' && !person.feishuBound && rolesEditable && button('移出销售名单', { disabled: working,
            onClick: async () => await askConfirm('将「' + person.name + '」移出销售名单？通讯录同步会保留此设置。名下客户仍会保留，管理员可另行转交。') &&
              void save({ action: 'dismiss', id: person.id }) }),
          person.id !== currentPersonId && button('办理离职', { disabled: working,
            onClick: async () => await askConfirm('停用「' + person.name + '」的登录和同步权限？客户资料会保留。') &&
              void save({ action: 'disable', id: person.id }) }))),
        archivedGroup('dismissed', '已移出'),
        archivedGroup('disabled', '已离职'));
    }


    function OwnSalesAccount({ data }) {
      const person = data.person;
      const binding = data.wecomBindingStatus || data.wecomSetup?.bindingStatus;
      return h('section', { className: 'sales-set-card' },
        h('h3', null, person.name),
        caption(person.feishuBound ? '公司飞书已登录' : '已登录销售工作台'),
        caption(({ verified: '企业微信已确认', 'pending-verify': '企业微信待确认', mismatch: '企业微信账号不一致' })[binding] || '企业微信待绑定'),
        h('a', { href: '/sales/team', target: '_blank', rel: 'noreferrer' }, '打开销售登录页'));
    }

    function TeamLoginSettings({ onCompanyLogin, request = (body, signal) => salesApi('team-login', body, signal) }) {
      const [info, setInfo] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [saved, setSaved] = useState(false);
      useEffect(() => {
        const controller = new AbortController();
        request(null, controller.signal).then(result => {
          if (!controller.signal.aborted) setInfo(result);
        }, failure => { if (!controller.signal.aborted) setError(failure.message); });
        return () => controller.abort();
      }, []);
      async function configure(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const fields = new FormData(form);
        setBusy(true);
        setError('');
        setSaved(false);
        try {
          await request({ action: 'configure-feishu-team-app',
            appId: fields.get('appId'), appSecret: fields.get('appSecret') });
          form.reset();
          setSaved(true);
          setInfo(await request());
        } catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      return h('section', { className: 'sales-set-card' },
        h('h3', null, '团队飞书扫码'),
        info && caption(info.teamFeishuReady ? '已配置' : '待配置'),
        info?.separateLogin ? h('form', { className: 'sales-form', onSubmit: configure, autoComplete: 'off' },
          h('a', { href: 'https://open.feishu.cn/app', target: '_blank', rel: 'noreferrer' }, '打开飞书开发者后台'),
          h('label', null, '应用 ID', h('input', { name: 'appId', required: true, maxLength: 68 })),
          h('label', null, '应用密钥', h('input', { name: 'appSecret', type: 'password', autoComplete: 'new-password', required: true, maxLength: 350 })),
          button('验证并保存', { type: 'submit', disabled: busy }))
          : info && button('配置公司飞书登录', { onClick: onCompanyLogin }),
        h('a', { href: httpsLink(info?.loginUrl) ? info.loginUrl : '/sales/team', target: '_blank', rel: 'noreferrer' }, '打开销售登录页'),
        error && caption(error, { role: 'alert' }), saved && caption('团队登录应用已保存。', { role: 'status' }));
    }

    // 首位管理员只能通过已有的 Harness 主机管理接口指定，团队网关不提供此接口。
    function HostAccountBootstrap({ initial, onClose }) {
      const [people, setPeople] = useState(initial.accounts?.people || []);
      const [feishu, setFeishu] = useState(initial.feishu);
      const [section, setSection] = useState(initial.initialSection);
      const [message, setMessage] = useState('');
      const [busy, setBusy] = useState(false);
      function select(id) {
        setSection(id);
        window.history.replaceState(null, '', '#sales-settings?section=' + id);
      }
      async function hostRequest(path, body, signal) {
        const response = await fetch('/api/sales/' + path, body ? {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        } : { signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '无法读取销售设置');
        return result;
      }
      const request = (body, signal) => hostRequest('sales-accounts?view=bootstrap', body, signal);
      async function appoint(event) {
        event.preventDefault();
        const id = new FormData(event.currentTarget).get('id');
        const person = people.find(row => row.id === id);
        if (!person || !await askConfirm('指定' + person.name + '为首位管理员？该账号将可以管理团队。')) return;
        setBusy(true);
        try { await request({ action: 'set-team-owner', id }); onClose(); }
        catch (failure) { setMessage(failure.message); setBusy(false); }
      }
      const sections = [
        feishu && ['company-login', '公司飞书', '公司', 'message'],
        initial.accounts?.people && ['accounts', '销售账号', '团队', 'users'],
      ].filter(Boolean);
      const renderSection = id => id === 'company-login' ? h(SetupStep, { step: feishu, onStep: next => setFeishu(next),
        requestSetup: body => hostRequest('setup', body) }) : h('div', { className: 'sales-set-stack' },
        h(TeamLoginSettings, { onCompanyLogin: () => select('feishu'), request }),
        h('section', { className: 'sales-set-card' },
          h('h3', null, '指定首位管理员'),
          caption('请先让管理员用公司飞书登录销售工作台并绑定企业微信，再刷新账号名单。'),
          h('form', { className: 'sales-form', onSubmit: appoint },
            h('label', null, '销售账号', h('select', { name: 'id', defaultValue: '', required: true },
              h('option', { value: '' }, '请选择'),
              ...people.filter(row => row.feishuBound && row.wecomBound && row.status === 'active')
                .map(row => h('option', { key: row.id, value: row.id }, row.name)))),
            button('指定管理员', { type: 'submit', disabled: busy }),
            quietButton('刷新账号名单', { disabled: busy, onClick: async () => {
              try { setPeople((await request()).people); setMessage(''); } catch (failure) { setMessage(failure.message); }
            } }))),
        message && caption(message, { role: 'alert' }));
      return h('div', { className: 'sales-native' }, h('style', null, styles),
        h(Modal, { title: '设置', variant: 'settings', onClose }, h(SetupWizard, { admin: false,
          section: section === 'feishu' ? 'company-login' : section, sections,
          onSelect: id => select(id === 'company-login' ? 'feishu' : id), renderSection, onClose })));
    }
