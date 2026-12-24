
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
          if (!Array.isArray(result?.nodes)) throw new Error('未取得有效的知识库目录，请重试。');
          if (!controller.signal.aborted) setContent(result);
        }).catch(error => {
          if (!controller.signal.aborted) setError(error.message);
        });
        return () => controller.abort();
      }, [revision]);
      const link = (label, url, className) => {
        const href = httpsLink(url);
        return href ? h('a', { href, target: '_blank', rel: 'noreferrer', className }, label) : label;
      };
      // The live knowledge endpoint attests only to the directory and one
      // optional excerpt. Do not infer eight connection states from them.
      if (!content) return h(ReadStatus,{text:'正在读取飞书知识库…',error,retry:()=>setRevision(n=>n+1)});
      return h('div', { className:'sales-set-stack','aria-label':'飞书知识库' },
        h('section',{className:'sales-nset-section','aria-label':'资料读取状态'},
          h('div',{className:'sales-nset-heading'},
            h('h3',null,'已读取 ' + content.nodes.length + ' 个目录条目'),
            h('div',{className:'sales-nset-ctrl'},
              content.home && link('在飞书打开 ↗',content.home,'sales-button'),
              quietButton('重新读取',{onClick:()=>setRevision(n=>n+1)}),
              onClose && quietButton('返回工作台',{onClick:onClose}))),
          h('div',{className:'sales-actions'},
            pill('目录可读','green'),
            pill(content.sample?.content ? '样例正文可读' : '未取得样例正文',content.sample?.content ? 'green' : 'orange')),
          caption('每次生成实际引用了哪些资料，请查看回复草稿下方的来源。')),
        content && h('section', { className: 'sales-nset-section', 'aria-label': '知识库目录' },
          h('div', { className: 'sales-nset-heading' },
            h('h3', null, content.title || '知识库目录'),
            content.hasMore && h('small', null, '更多目录可在飞书中查看')),
          Array.isArray(content.nodes) && content.nodes.length > 0
            ? content.nodes.map(item => h('div', { key: item.url || item.title, className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, glyph('book', 14), item.title)),
              h('div', { className: 'sales-nset-ctrl' },
                httpsLink(item.url) && h('a', { href: item.url, target: '_blank', rel: 'noreferrer', className: 'sales-quiet' }, '打开 ↗'))))
            : h('p', { className: 'sales-nset-hint' }, '当前目录暂无可查看的条目。')),
        content && h('section', { className: 'sales-nset-section', 'aria-label': '产品资料预览' },
          h('div', { className: 'sales-nset-heading' }, h('h3', null, '产品资料预览')),
          content.sample ? h('div', { className: 'sales-nset-quote' },
            link(content.sample.title + ' ↗', content.sample.url),
            h('p', null, String(content.sample.content || '').replace(/^#+\s*/gm, '')))
            : h('p', { className: 'sales-nset-hint' }, '正文预览暂不可读，可从目录打开飞书原文。')));
    }

    // 工作号只维护展示别名，负责人由后端绑定。
    function WecomAccountsManager({ personal = false, employeeId } = {}) {
      const [accounts, setAccounts] = useState([]);
      const [loading, setLoading] = useState(true);
      const [busyKey, setBusyKey] = useState('');
      const [notice, setNotice] = useState('');
      const [drafts, setDrafts] = useState({});

      const [loadError,setLoadError]=useState('');
      async function reload(signal) {
        setLoading(true);setLoadError('');
        try {
          const accData = await v2Request('/wecom-accounts', { signal });
          if (signal?.aborted) return;
          if (!Array.isArray(accData?.accounts)) throw new Error('未取得工作号列表。');
          const list = personal ? accData.accounts.filter(a => a.ownerId === employeeId) : accData.accounts;
          setAccounts(list);
          setDrafts(Object.fromEntries(list.map(acc => {
            const key = acc.corpId + ':' + acc.userId;
            return [key, {
              displayName: acc.displayName || acc.name || '',
              date: acc.restriction?.until?.slice(0,10) || '', time: acc.restriction?.until?.slice(11) || '',
            }];
          })));
        } catch (err) {
          if (!signal?.aborted) {
            setAccounts([]);
            setLoadError(err?.message || '暂无法读取动态企微工作号');
          }
        } finally {
          if (!signal?.aborted) setLoading(false);
        }
      }

      useEffect(() => {
        const controller = new AbortController();
        void reload(controller.signal);
        return () => controller.abort();
      }, []);

      async function saveAccount(acc) {
        if (loading || busyKey || loadError) return;
        const key = acc.corpId + ':' + acc.userId;
        const draft = drafts[key] || {};
        setBusyKey(key);
        setNotice('');
        try {
          const cleanName = (draft.displayName || '').trim();
          if ([...cleanName].length > 20) throw new Error('展示别名最多 20 字。');
          const body = { displayName: cleanName };
          await v2Request('/wecom-accounts/' + encodeURIComponent(acc.corpId) + '/' + encodeURIComponent(acc.userId), {
            method: 'POST', json: body,
          });
          setNotice('已保存「' + (body.displayName || acc.name) + '」的工作号配置。');
          await reload();
        } catch (err) {
          setNotice(err?.message || '保存工作号配置失败');
        } finally {
          setBusyKey('');
        }
      }

      async function saveLimit(acc, action) {
        if (loading || busyKey || loadError) return;
        const key = acc.corpId + ':' + acc.userId;
        const { date, time } = drafts[key];
        if (action === 'limit' && time && !date) return setNotice('请先选择截止日期。');
        setBusyKey(key);
        try {
          await v2Request('/wecom-accounts/' + encodeURIComponent(acc.corpId) + '/' + encodeURIComponent(acc.userId),
            { method:'POST', json:{ restriction:{action,version:acc.restriction?.version || 0,until:date + (time ? 'T' + time : '')} } });
          setNotice(action === 'restore' ? '已确认恢复，请核对企微接待设置。' : '已登记限加，老客户可正常维护。');
          window.dispatchEvent(new Event('sales-account-changed'));
        } catch (err) { setNotice(err.message || '未能保存，请核对当前状态。'); }
        finally { await reload(); setBusyKey(''); }
      }
      const patchDraft = (key, patch) => setDrafts(cur => ({ ...cur, [key]: { ...(cur[key] || {}), ...patch } }));
      return h('section', { className: 'sales-nset-section', 'aria-label': '企微工作号管理' },
        h('div', { className: 'sales-nset-heading' },
          h('h3', null, (personal ? '我的企微账号' : '企微工作号') + (!loading && (!loadError || accounts.length) ? ' · ' + accounts.length + ' 个' : '')),
          h('div', { className: 'sales-nset-ctrl' },
            h('small', null, personal ? '限加不影响老客户跟进' : '修改展示别名不会改变客户归属'),
            quietButton(loading ? '读取中…' : '刷新', { disabled: loading || !!busyKey, onClick: () => void reload() }))),
        notice && h('p', { role: 'status', className: 'sales-feedback', style: { margin: '8px 0 0' } }, notice),
        (loading || loadError) && h(ReadStatus,{text:'正在读取企微工作号…',compact:true,error:loadError,retry:()=>void reload()}),
        accounts.length === 0 && !loading && !loadError && h('p', { className: 'sales-nset-hint' }, '当前暂无已登记企微工作号。'),
        ...accounts.map(acc => {
          const key = acc.corpId + ':' + acc.userId;
          const draft = drafts[key] || { displayName: acc.displayName || '' };
          const saving = !!busyKey || !!loadError || loading;
          return h('div', { key, className: 'sales-nset-member sales-work-id','data-alert':String(!!acc.restriction?.reminder) },
            h('div', { className: 'sales-nset-member-bar' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' },
                  acc.displayName || acc.name || acc.userId,
                  acc.isPrimary && h('small',{className:'sales-id-primary'},'主号'),
                  acc.ownerName && h('small', { style: { color: 'var(--subtle)', fontWeight: 400 } }, '负责 · ' + acc.ownerName),
                  h('small', { style: { color: 'var(--blue)', fontWeight: 500 } }, (acc.customerCount ?? 0) + ' 户'))),
              !personal && h('div', { className: 'sales-nset-ctrl' },
                button(busyKey === key ? '保存中…' : '保存', { disabled: saving, onClick: () => void saveAccount(acc) }))),
            !!acc.previousNames?.length && h('p',{className:'sales-nset-hint'},'曾用名 · '+acc.previousNames.join('、')),
            acc.lastSyncedAt && h('p',{className:'sales-nset-hint'},'同步于 '+new Date(acc.lastSyncedAt).toLocaleString('zh-CN')),
            acc.canEditRestriction && h('details', { open: !!acc.restriction?.reminder },
              h('summary', null, '尾号 ' + acc.userId.slice(-6) + ' · ' + (acc.restriction?.label || '登记限加好友')),
              h('p', {className:'sales-nset-hint'}, '北京时间，时刻可选。期限未知可留空，到期后请核实。'),
              h('div', {className:'sales-nset-acc-fields'},
                h('label', null, '截止日期', h('input',{type:'date',value:draft.date,disabled:saving,onChange:e=>patchDraft(key,{date:e.target.value})})),
                h('label', null, '截止时间', h('input',{type:'time',value:draft.time,disabled:saving,onChange:e=>patchDraft(key,{time:e.target.value})})),
                quietButton('保存限加期限',{disabled:saving,onClick:()=>saveLimit(acc,'limit')}),
                acc.restriction && acc.restriction.status !== 'normal' && quietButton('确认已恢复',{disabled:saving,onClick:()=>saveLimit(acc,'restore')}))),
            !personal && h('div', { className: 'sales-nset-acc-fields' },
              h('label', null, '展示别名（≤20 字）',
                h('input', {
                  type: 'text', value: draft.displayName, maxLength: 20, disabled: saving,
                  onChange: e => patchDraft(key, { displayName: e.target.value }),
                }))));
        }));
    }

    // 只读穿透查看审计（管理员专属，对接 GET /sales/m-api/view-audit）。
    function ViewAuditPanel() {
      const [items, setItems] = useState([]);
      const [loaded, setLoaded] = useState(false);
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState('');
      const resourceNames = { detail: '客户详情', evidence: '聊天证据', screenshot: '截图原图', recording: '通话录音' };

      async function load() {
        setLoading(true);
        setError('');
        try {
          const data = await v2Request('/view-audit?limit=50');
          setItems(Array.isArray(data?.items) ? data.items : []);
          setLoaded(true);
        } catch (err) {
          setError(err?.message || '无法读取查看审计记录');
        } finally {
          setLoading(false);
        }
      }

      return h('details', { className: 'sales-nset-disclosure', onToggle: e => { if (e.currentTarget.open && !loaded) void load(); } },
        h('summary', null, '只读查看记录（最近 50 条）'),
        h('div', { className: 'sales-nset-disclosure-body' },
          h('div', { className: 'sales-nset-member-bar' },
            h('p', { className: 'sales-nset-sub' }, '仅记录非本人/非托管客户详情、聊天证据、截图原图与录音的查看留痕，保留 180 天。'),
            quietButton(loading ? '读取中…' : '刷新', { disabled: loading, onClick: () => void load() })),
          error && h('p', { role: 'alert', className: 'sales-feedback', 'data-error': true }, error),
          loaded && !items.length && h('p', { className: 'sales-nset-hint' }, '暂无只读穿透查看记录。'),
          items.length > 0 && h('div', { className: 'sales-nset-section' }, ...items.map(row =>
            h('div', { key: row.id || (row.at + row.customerId), className: 'sales-nset-row' },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, row.viewerName || row.viewerId),
                h('p', { className: 'sales-nset-sub' }, '查看了 ' + (row.customerName || row.customerId) + ' · ' + (resourceNames[row.resourceType] || row.resourceType))),
              h('div', { className: 'sales-nset-ctrl' },
                h('span', { className: 'sales-nset-sub' }, crmStamp(row.at))))))));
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
        if (!response.ok || !Array.isArray(data?.people)) throw new Error(data?.error || '人员名单未能更新。');
        setPeople(data.people);
        setRolesEditable(data.rolesEditable === true);
        setLinesEditable(data.linesEditable === true);
      }
      const [readIssue,setReadIssue]=useState('');
      const readPeople=()=>{
        setWorking(true);setReadIssue('');
        void request().catch(error => setReadIssue(error.message)).finally(() => setWorking(false));
      };
      useEffect(readPeople,[]);
      async function save(body) {
        setWorking(true);
        setMessage('');
        try {
          await request(body);
          if (['transfer-all', 'dismiss', 'restore'].includes(body.action)) await onChanged();
          setMessage({
            disable: '已移出销售岗位，其他独立岗位不受影响。',
            enable: '已恢复。该员工需重新登录飞书。',
            dismiss: '已移出销售名单。名下客户已保留，可在「已移出」中批量转交。',
            restore: '已恢复到销售名单。',
            'transfer-all': '客户已转交。移交记录可在团队页查看。',
            access: '角色和团队已保存。该员工需重新登录飞书。',
            rebind: '企微已重新绑定。该员工需重新登录飞书。',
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
        return members.length > 0 && h('details', { className: 'sales-nset-disclosure' },
          h('summary', null, label + '（' + members.length + ' 人）'),
          h('div', { className: 'sales-nset-disclosure-body' },
            ...members.map(person => h('article', { className: 'sales-nset-member', key: person.id },
              h('span', { className: 'sales-nset-member-name' }, person.name),
              h('div', { className: 'sales-nset-member-bar' },
                Number.isInteger(person.customerCount) && h('span', { className: 'sales-nset-sub' }, '名下客户 ' + person.customerCount + ' 位'),
                h('div', { className: 'sales-nset-ctrl' },
                  status === 'dismissed' && rolesEditable && button('恢复', { disabled: working,
                    onClick: async () => await askConfirm('将「' + person.name + '」恢复到销售名单？') &&
                      void save({ action: 'restore', id: person.id }) }),
                  status === 'disabled' && person.feishuBound && button('恢复在职', { disabled: working,
                    onClick: async () => await askConfirm('恢复「' + person.name + '」的登录资格？员工需重新登录飞书。') &&
                      void save({ action: 'enable', id: person.id }) }))),
              rolesEditable && person.customerCount > 0 && (recipients.length
                ? h('form', { className: 'sales-nset-member-controls', onSubmit: async event => {
                  event.preventDefault();
                  const recipient = recipients.find(row => row.id === event.currentTarget.elements.recipient.value);
                  if (recipient && await askConfirm('将「' + person.name + '」名下全部客户转给「' + recipient.name + '」？')) {
                    void save({ action: 'transfer-all', fromId: person.id, id: recipient.id });
                  }
                } },
                h('label', null, '接手销售', h('select', { name: 'recipient', defaultValue: '', required: true, disabled: working },
                  option('', '选择在职销售'), ...recipients.map(row => option(row.id, row.name)))),
                button('批量转移客户', { type: 'submit', disabled: working }))
                : h('p', { className: 'sales-nset-sub' }, '尚无已绑定企微的在职销售可以接手。'))))));
      };
      return h('section', { className: 'sales-nset-section', 'aria-busy': working },
        h('div', { className: 'sales-nset-heading' },
          h('h3', null, '人员管理'),
          onClose && quietButton('关闭', { onClick: onClose })),
        message && h('p', { className: 'sales-nset-hint', role: 'status' }, message),
        (readIssue || working) && h(ReadStatus,{text:people.length ? '正在处理人员设置…' : '正在读取人员名单…',error:readIssue,retry:readPeople,compact:true}),
        ...people.filter(person => !outsideSalesRoster(person)).map(person => h('article', { className: 'sales-nset-member', key: person.id },
          h('span', { className: 'sales-nset-member-name' }, person.name),
          h('div', { className: 'sales-nset-member-bar' },
            h('span', { className: 'sales-nset-sub' }, [person.status === 'pending-login' ? '未登录' :
              (wecomLabels[person.wecomBindingStatus] || wecomLabels.todo),
            Number.isInteger(person.customerCount) ? person.customerCount + ' 位客户' : null].filter(Boolean).join(' · ')),
            h('div', { className: 'sales-nset-member-controls' },
              // Existing legacy assignments are visible for migration only.
              person.role === 'admin' && (person.id === currentPersonId || !rolesEditable)
                ? h('span', { className: 'sales-nset-val' }, '超级管理员 · 全部设置权限')
                : person.feishuBound && rolesEditable ? h('label', null, '角色',
                  h('select', { value: ['admin', 'manager'].includes(person.role) ? person.role : 'sales', disabled: working,
                    onChange: async event => {
                      const next = event.target.value;
                      if (!['admin','sales'].includes(next)) return;
                      const label = { admin:'超级管理员（能改所有设置）', sales:'销售' }[next];
                      if (await askConfirm('把「' + person.name + '」改成' + label + '？改完需要重新登录。')) {
                        void save({ id: person.id, action: 'role', role: next });
                      }
                    } },
                  option('admin', '超级管理员'),
                  person.role === 'manager' && h('option',{value:'manager',disabled:true},'旧管理角色（只读）'), option('sales', '销售')))
                  : h('span', { className: 'sales-nset-sub' }, person.role === 'manager' ? '旧管理角色' : '销售'),
              person.role !== 'admin' && (linesEditable ? h('label', null, '业务线',
                h('select', { value: person.businessLine || '', disabled: working,
                  onChange: event => void save({ id: person.id, action: 'business-line', line: event.target.value }) },
                option('', '默认群'), option('b', 'B 端'), option('c', 'C 端')))
                : person.businessLine && h('span', { className: 'sales-nset-sub' }, '业务线 ' + (person.businessLine === 'b' ? 'B 端' : 'C 端'))))),
          (person.status === 'active' || person.id !== currentPersonId) && h('div', { className: 'sales-nset-member-controls' },
            !person.receptionState && person.status === 'active' && person.wecomBindingStatus === 'pending-verify' && quietButton('手动确认企微', { disabled: working,
              onClick: async () => await askConfirm('已人工核对这位员工的企微账号？') && void save({ action: 'confirm-wecom', id: person.id }) }),
            !person.receptionState && person.status === 'active' && person.wecomBound && quietButton('解绑企微', { disabled: working,
              onClick: async () => await askConfirm('解绑将撤回原登录和设备权限，继续吗？') && void save({ action: 'unbind', id: person.id }) }),
            person.id !== currentPersonId && person.status === 'pending-login' && !person.feishuBound && rolesEditable && quietButton('移出销售名单', { disabled: working,
              onClick: async () => await askConfirm('将「' + person.name + '」移出销售名单？通讯录同步会保留此设置。名下客户仍会保留，管理员可另行转交。') &&
                void save({ action: 'dismiss', id: person.id }) }),
            person.id !== currentPersonId && quietButton('移出销售岗位', { disabled: working,
              onClick: async () => await askConfirm('移出「' + person.name + '」的销售岗位？将撤销销售会话、清理本人军师历史、解除企微绑定并按原规则交接客户。仍在职且单独获授老板权限的人重新登录后仅可看经营汇总。若离职后保留原号，请取消，在飞书确认离职后到「公司管理 → 企微工作号」指定接管人。') &&
                void save({ action: 'disable', id: person.id }) })),
          !person.receptionState && person.status === 'active' && h('details', { className: 'sales-nset-disclosure', style: { borderBottom: 0, padding: '4px 0 0' } },
            h('summary', { style: { fontSize: '12px', color: 'var(--subtle)' } }, person.wecomBound ? '换绑企微账号' : '手动绑定企微账号'),
            h('form', { className: 'sales-nset-inline-form', style: { paddingTop: '6px' }, onSubmit: async event => {
              event.preventDefault();
              const form = event.currentTarget;
              if (await askConfirm('确认用这个企微成员 ID 绑定？绑定后员工要重新登录。')) submit({ preventDefault() {}, currentTarget: form }, { action: 'rebind', id: person.id });
            } },
              h('input', { name: 'userId', required: true, maxLength: 128, placeholder: '输入企微成员 UserID' }),
              button(person.wecomBound ? '换绑' : '绑定', { type: 'submit', disabled: working }))))),
        archivedGroup('dismissed', '已移出'),
        archivedGroup('disabled', '已离职'));
    }


    function OwnSalesAccount({ data }) {
      const person = data.person;
      const binding = data.wecomBindingStatus || data.wecomSetup?.bindingStatus;
      const wecomState = ({ verified: '企业微信已确认', 'pending-verify': '企业微信待确认', mismatch: '企业微信账号不一致' })[binding] || '企业微信待绑定';
      return h('section', { className: 'sales-nset-section' },
        h('div', { className: 'sales-nset-row' },
          h('div', { className: 'sales-nset-meta' },
            h('span', { className: 'sales-nset-label' }, person.name),
            h('p', { className: 'sales-nset-sub' }, person.feishuBound ? '公司飞书已登录' : '已登录销售工作台')),
          h('div', { className: 'sales-nset-ctrl' },
            h('span', { className: 'sales-nset-status', 'data-tone': binding === 'verified' ? 'green' : 'orange' },
              h('span', { className: 'sales-nset-dot', 'aria-hidden': true }),
              wecomState))),
        h('div', { className: 'sales-nset-row' },
          h('div', { className: 'sales-nset-meta' },
            h('span', { className: 'sales-nset-label' }, '销售登录页'),
            h('p', { className: 'sales-nset-sub' }, '重新扫码登录或切换绑定企业微信')),
          h('div', { className: 'sales-nset-ctrl' },
            h('a', { href: '/sales/team?bind=1', target: '_blank', rel: 'noreferrer', className: 'sales-button' }, '核验企微工作号 ↗'))),
        h(WecomAccountsManager, { personal: true, employeeId: person.id }));
    }

    function TeamLoginSettings({ onCompanyLogin, request = (body, signal) => salesApi('team-login', body, signal) }) {
      const [info, setInfo] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState('');
      const [saved, setSaved] = useState(false);
      const [revision,retry] = useState(0);
      useEffect(() => {
        const controller = new AbortController();
        setError('');
        request(null,controller.signal).then(result=>{
          if (controller.signal.aborted) return;
          if (typeof result?.teamFeishuReady !== 'boolean') return setError('无法确定飞书登录状态。');
          setInfo(result);
        },failure=>{if(!controller.signal.aborted) setError(failure.message);});
        return ()=>controller.abort();
      },[revision]);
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
      return h('section', { className: 'sales-nset-section' },
        h('div', { className: 'sales-nset-heading' }, h('h3', null, '团队飞书扫码')),
        h('div', { className: 'sales-nset-row' },
          h('div', { className: 'sales-nset-meta' },
            h('span', { className: 'sales-nset-label' }, '飞书登录入口'),
            h('p', { className: 'sales-nset-sub' }, info ? (info.teamFeishuReady ? '已配置 · 团队成员可通过公司飞书扫码登录' : '待配置 · 请先绑定公司飞书应用') : error ? '登录状态未更新' : '正在读取状态…')),
          h('div', { className: 'sales-nset-ctrl' },
            info && h('span', { className: 'sales-nset-status', 'data-tone': info.teamFeishuReady ? 'green' : 'orange' },
              h('span', { className: 'sales-nset-dot', 'aria-hidden': true }),
              info.teamFeishuReady ? '已配置' : '待配置'),
            info && !info.separateLogin && button('配置公司飞书登录', { onClick: onCompanyLogin }),
            h('a', { href: httpsLink(info?.loginUrl) ? info.loginUrl : '/sales/team', target: '_blank', rel: 'noreferrer', className: 'sales-button' }, '打开销售登录页 ↗'))),
        info?.separateLogin && h('form', { className: 'sales-nset-section', onSubmit: configure, autoComplete: 'off' },
          h('div', { className: 'sales-nset-grid2' },
            h('label', null, '应用 ID', h('input', { name: 'appId', required: true, maxLength: 68 })),
            h('label', null, '应用密钥', h('input', { name: 'appSecret', type: 'password', autoComplete: 'new-password', required: true, maxLength: 350 }))),
          h('div', { className: 'sales-actions', style: { paddingBottom: '8px' } },
            button('验证并保存', { type: 'submit', className: 'sales-button sales-primary', disabled: busy }),
            h('a', { href: 'https://open.feishu.cn/app', target: '_blank', rel: 'noreferrer', className: 'sales-quiet' }, '飞书开发者后台 ↗'))),
        error && h(ReadStatus,{error,retry:!info ? ()=>retry(n=>n+1) : null,compact:true}),
        saved && h('p', { className: 'sales-nset-hint', role: 'status' }, '团队登录应用已保存。'));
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
