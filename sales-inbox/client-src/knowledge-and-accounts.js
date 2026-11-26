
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

    function PeoplePanel({ leads, currentPersonId, onClose, onChanged }) {
      const [people, setPeople] = useState([]);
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
      }
      useEffect(() => {
        request().catch(error => setMessage(error.message)).finally(() => setWorking(false));
      }, []);
      async function save(body) {
        setWorking(true);
        setMessage('');
        try {
          await request(body);
          if (body.action === 'transfer') await onChanged();
          setMessage(body.action === 'disable' ? '已停用。该员工的登录和采集设备权限已撤回。' :
            body.action === 'enable' ? '已恢复。该员工需重新登录飞书并配对电脑。' : '客户已转交。');
        } catch (error) {
          setMessage(error.message);
        } finally {
          setWorking(false);
        }
      }
      const option = (value, title) => h('option', { key: value, value }, title);
      const submit = (event, data) => {
        event.preventDefault();
        void save({ ...Object.fromEntries(new FormData(event.currentTarget)), ...data });
      };
      return h('section', { className: 'sales-daily', 'aria-busy': working },
        h('div', { className: 'sales-person' }, h('h2', null, '人员离职'), button('关闭', { onClick: onClose })),
        message && h('p', { role: 'status' }, message),
        ...people.map(person => h('article', { className: 'sales-section', key: person.id },
          h('h3', null, person.name),
          caption(person.status === 'disabled' ? '已停用 · 有 ' + person.customerCount + ' 位客户待转交' :
            person.status === 'pending-login' ? '未登录 · ' + person.customerCount + ' 位客户' :
            (person.wecomBound ? '已绑定企业微信' : '待绑定企业微信') + ' · ' + person.customerCount + ' 位客户'),
          person.id !== currentPersonId && person.status !== 'disabled' && button('办理离职', { disabled: working,
            onClick: () => window.confirm('停用「' + person.name + '」的登录和采集权限？现有客户档案将保留。') &&
              void save({ action: 'disable', id: person.id }) }),
          person.status === 'disabled' && person.feishuBound && button('恢复在职', { disabled: working,
            onClick: () => window.confirm('恢复「' + person.name + '」的登录资格？员工需重新登录飞书并配对电脑。') &&
              void save({ action: 'enable', id: person.id }) }),
          person.status === 'disabled' && person.customerCount > 0 && h('form', { className: 'sales-actions',
            onSubmit: event => submit(event, { action: 'transfer' }) },
          h('label', null, '客户 ', h('select', { required: true, name: 'customerId', defaultValue: '' },
            option('', '选择客户'), ...leads.filter(lead => lead.owner?.id === person.id).map(lead => option(lead.id, lead.name)))),
          h('label', null, '转交给 ', h('select', { required: true, name: 'id', defaultValue: '' },
            option('', '选择人员'), ...people.filter(row => row.id !== person.id && row.status === 'active' && row.wecomBound)
              .map(row => option(row.id, row.name)))),
          button('转交客户', { type: 'submit', disabled: working })))));
    }

    function SalesAccountsPanel({ onClose }) {
      const [people, setPeople] = useState(null);
      const [loginUrl, setLoginUrl] = useState('/sales/team');
      const [teamFeishuReady, setTeamFeishuReady] = useState(false);
      const [teamAppSaved, setTeamAppSaved] = useState(false);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const endpoint = '/api/sales/sales-accounts';
      async function refresh(signal) {
        const response = await fetch(endpoint, { signal });
        if (!response.ok) throw new Error('无法读取销售账号');
        const result = await response.json();
        if (signal?.aborted) return;
        setPeople(result.people);
        setLoginUrl(result.loginUrl || '/sales/team');
        setTeamFeishuReady(result.teamFeishuReady === true);
      }
      useEffect(() => {
        const controller = new AbortController();
        const update = () => refresh(controller.signal).catch(error => {
          if (!controller.signal.aborted) setError(error.message);
        });
        void update();
        const timer = setInterval(update, 5000);
        return () => { clearInterval(timer); controller.abort(); };
      }, []);
      async function configureTeamApp(event) {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        setBusy(true);
        setError('');
        setTeamAppSaved(false);
        try {
          const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'configure-feishu-team-app',
              appId: values.get('appId'), appSecret: values.get('appSecret') }) });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error);
          form.reset();
          await refresh();
          setTeamAppSaved(true);
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      async function saveOwner(event) {
        event.preventDefault();
        const id = new FormData(event.currentTarget).get('ownerId');
        const selected = people?.find(person => person.id === id);
        if (selected && !window.confirm('指定 ' + selected.name + ' 为老板后，该飞书账号可以查看全员客户和日报。')) return;
        setBusy(true);
        setError('');
        try {
          const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'set-team-owner', id }) });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error);
          await refresh();
        } catch (error) {
          setError(error.message);
        } finally {
          setBusy(false);
        }
      }
      return h('section', { className: 'sales-daily', 'aria-label': '销售账号' },
        h('div', { className: 'sales-sync-head' }, h('h2', null, '销售账号'),
          onClose && button('返回工作台', { onClick: onClose, disabled: busy })),
        (loginUrl === '/sales/team' || httpsLink(loginUrl)) &&
          h('a', { href: loginUrl, target: '_blank', rel: 'noreferrer' }, '打开销售登录页'),
        error && caption(error, { role: 'alert' }),
        h('details', null, h('summary', null, teamFeishuReady ? '团队飞书扫码 · 已配置' : '团队飞书扫码 · 待配置'),
          caption('同事用公司飞书登录并完成企业微信扫码后，工作台显示名下客户。'),
          h('a', { href: 'https://open.feishu.cn/app', target: '_blank', rel: 'noreferrer' }, '打开飞书开发者后台'),
          h('form', { className: 'sales-actions', autoComplete: 'off', onSubmit: event => void configureTeamApp(event) },
            h('label', null, 'App ID ', h('input', { name: 'appId', autoComplete: 'off', maxLength: 68, required: true })),
            h('label', null, 'App Secret ', h('input', { name: 'appSecret', type: 'password', autoComplete: 'new-password', maxLength: 350, required: true })),
            button('验证并保存', { type: 'submit', disabled: busy })),
          teamAppSaved && caption('已保存团队应用，请让同事重新打开登录页扫码。', { role: 'status' })),
        people && !people.some(person => person.role === 'admin') && h('form', { className: 'sales-actions', onSubmit: event => void saveOwner(event) },
          h('label', null, '首位管理员 ', h('select', { name: 'ownerId', defaultValue: '' },
            h('option', { value: '' }, '尚未指定'),
            ...people.filter(person => person.feishuBound && person.wecomBound).map(person => h('option', { key: person.id, value: person.id }, person.name)))),
          button('保存角色', { type: 'submit', disabled: busy || !teamFeishuReady })),
        people && people.map(person => h('div', { className: 'sales-actions', key: person.id },
          h('strong', null, person.name),
          caption(person.feishuBound
            ? ({ admin: '管理员', manager: '主管', sales: '销售' })[person.role] + ' · ' + (person.wecomBound ? '企微已绑定' : '待绑定企微')
            : '等待首次公司飞书登录'))));
    }
