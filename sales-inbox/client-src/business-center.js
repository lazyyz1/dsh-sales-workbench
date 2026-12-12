    const automationLabels = {
      autoAdoptInternal: 'AI 的建议自动采用（只影响内部）',
      autoPublishFeishuDossier: '客户档案自动写进飞书',
      autoUploadDaily: '日报自动上传',
      autoQualityAlert: '发现销售严重问题时自动提醒',
    };
    const riskLabels = { perfunctory_reply: '回复太敷衍', over_promise: '承诺说过头',
      missing_discovery: '有关键问题没问', contact_limit_breach: '违反联系限制' };
    const tableLabels = { leadsTable: '新客户表', wecomTable: '企微客户表', masterTable: '客户主表', dailyTable: '日报表', focusTable: '重点客户表' };
    const boardStatus = { ok: '可用', delayed: '数据还没更新完', unconfigured: '待接入', forbidden: '无权限' };
    const qualityText = { perfunctory_reply: '有回复太敷衍', over_promise: '有承诺说过头了', missing_discovery: '有关键问题没问', contact_limit_breach: '联系了说过别联系的客户' };
    const attendanceLabels = { present: '出勤', late: '迟到', absent: '缺勤', leave: '请假', 'off-duty': '休息', unknown: '未知' };
    const boardTime = (value, timezone) => value && safeDate(value) ? new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(value)) : '—';

    function BusinessProfileSettings() {
      const [saved, setSaved] = useState(null);
      const [draft, setDraft] = useState(null);
      const [preview, setPreview] = useState(null);
      const [feedback, setFeedback] = useState(null);
      const [busy, setBusy] = useState(false);
      const normalizeProfile = raw => ({
        revision: raw?.revision ?? 0,
        companyName: raw?.companyName || '',
        departmentName: raw?.departmentName || '',
        timezone: raw?.timezone || 'Asia/Shanghai',
        knowledge: { wikiUrl: '', ttlSeconds: 300, ...(raw?.knowledge || {}) },
        products: Array.isArray(raw?.products) ? raw.products : [],
        quality: {
          discovery: raw?.quality?.discovery || {},
          rules: raw?.quality?.rules || {},
          ruleVersion: raw?.quality?.ruleVersion || '',
        },
        automation: raw?.automation || {},
        daily: { cutoff: '22:00', newDays: 2, waitDays: 3, ...(raw?.daily || {}) },
        feishu: {
          tables: raw?.feishu?.tables || {},
          masterFields: raw?.feishu?.masterFields || {},
          dailyFields: raw?.feishu?.dailyFields || {},
        },
      });
      async function load() {
        try {
          setFeedback(null);
          const result=await salesApi('business-profile');
          if (!Number.isInteger(result?.revision)) throw new Error('未取得客户规则版本，无法编辑。');
          const profile=normalizeProfile(result);
          setSaved(profile);
          setDraft(profile);
          setFeedback(null);
        } catch (error) { setFeedback({ error: true, text: error.message }); }
      }
      useEffect(() => { void load(); }, []);
      const update = (key, value) => setDraft(current => ({ ...current, [key]: value }));
      const rowField = (label, hint, inputProps, narrow = false) => h('div', { className: 'sales-nset-row', key: label },
        h('div', { className: 'sales-nset-meta' },
          h('span', { className: 'sales-nset-label' }, label),
          hint && h('p', { className: 'sales-nset-sub' }, hint)),
        h('div', { className: 'sales-nset-ctrl' },
          h('input', { className: narrow ? 'sales-nset-input-sm' : 'sales-nset-input-md', disabled: busy, ...inputProps })));
      const gridField = (label, props) => h('label', { className: 'sales-set-field', key: label }, label,
        h('input', { disabled: busy, ...props }));
      const gridText = (label, value, change) => gridField(label, { value, onChange: event => change(event.target.value) });
      const gridNumber = (label, value, change, min, max, step = 1) =>
        gridField(label, { type: 'number', min, max, step, value, onChange: event => change(Number(event.target.value)) });
      const gridList = (label, values, change) => gridField(label, { defaultValue: values.join('、'),
        onBlur: event => change(event.target.value.split(/[、,，\n]+/).map(item => item.trim()).filter(Boolean)) });
      const section = (title, right, ...children) => h('section', { className: 'sales-nset-section' },
        h('div', { className: 'sales-nset-heading' }, h('h3', null, title), right), ...children);
      async function submit(action) {
        setBusy(true);
        setFeedback(null);
        try {
          if (action === 'preview-products') {
            setPreview(await salesApi('business-profile', { action, products: draft.products }));
          } else {
            const values = Object.fromEntries(Object.entries(draft).filter(([key, value]) =>
              key !== 'revision' && JSON.stringify(saved[key]) !== JSON.stringify(value)));
            const profile = normalizeProfile(await salesApi('business-profile', { action, revision: saved.revision, profile: values }));
            setSaved(profile);
            setDraft(profile);
            setPreview(null);
            setFeedback({ text: '已保存，新规则从现在开始生效。' });
          }
        } catch (error) { setFeedback({ error: true, text: error.message }); }
        finally { setBusy(false); }
      }
      if (!draft) return h(ReadStatus,{error:feedback?.error && feedback.text,text:'正在读取客户规则…',retry:()=>void load()});
      const product = (index, key, value) => {
        update('products', draft.products.map((row, i) => i === index ? { ...row, [key]: value } : row));
        setPreview(null);
      };
      const configure = (group, name, value) => update(group, { ...draft[group], [name]: value });
      const mappedField = (grp, name) => gridField(name, { value: draft.feishu[grp]?.[name] || '', placeholder: name,
        onChange: event => {
          const fields = { ...draft.feishu[grp] };
          if (event.target.value) fields[name] = event.target.value;
          else delete fields[name];
          configure('feishu', grp, fields);
        } });
      const stageNames = { initial: '初联必问', evaluation: '评估必问', proposal: '报价必问' };
      const automationHints = {
        autoAdoptInternal: '仅影响内部标签与进度，绝不外发给客户',
        autoPublishFeishuDossier: '客户达标后自动写入飞书五段式档案',
        autoUploadDaily: '到达统计截点后自动汇总并推送飞书',
        autoQualityAlert: '抽查样本达标且误报率低时触发群提醒',
      };
      return h('div', { className: 'sales-set-stack sales-business-center', key: saved.revision },
        section('基础信息与日报节拍', null,
          rowField('公司名称', '显示在工作台与飞书报表抬头', { value: draft.companyName, onChange: e => update('companyName', e.target.value) }),
          rowField('部门名称', '用于区分业务归属与团队战报', { value: draft.departmentName, onChange: e => update('departmentName', e.target.value) }),
          rowField('日报统计截点', '每日汇总昨日至今日有效沟通与成交数据的截止时刻', { type: 'time', value: draft.daily.cutoff, onChange: e => configure('daily', 'cutoff', e.target.value) }, true),
          rowField('新客户判定天数', '未聊满几天内仍归入「新客户」队列', { type: 'number', min: 1, max: 14, value: draft.daily.newDays ?? 2, onChange: e => configure('daily', 'newDays', Number(e.target.value)) }, true),
          rowField('待激活提醒天数', '连续几天无互动后提示销售重新激活', { type: 'number', min: 1, max: 30, value: draft.daily.waitDays ?? 3, onChange: e => configure('daily', 'waitDays', Number(e.target.value)) }, true),
          rowField('飞书产品知识库链接', '供 AI 军师检索产品资料与话术原则', { value: draft.knowledge.wikiUrl, onChange: e => configure('knowledge', 'wikiUrl', e.target.value) })),

        section('自动化开关', null,
          ...Object.entries(automationLabels).map(([key, label]) => h('label', { key, className: 'sales-switch-row' },
            h('span', { className: 'sales-switch-copy' },
              h('span', null, label),
              automationHints[key] && h('small', null, automationHints[key])),
            h('input', { type: 'checkbox', className: 'sales-switch-input', checked: Boolean(draft.automation[key]), disabled: busy,
              onChange: event => configure('automation', key, event.target.checked) })))),

        section('在售产品（' + draft.products.length + ' 项）',
          h('div', { className: 'sales-nset-ctrl' },
            quietButton('校验历史匹配', { disabled: busy, onClick: () => void submit('preview-products') }),
            button('+ 新增产品', { disabled: busy, onClick: () => update('products', [...draft.products,
              { productId: '', name: '', aliases: [], knowledgeNode: '', principlesNode: '' }]) })),
          ...draft.products.map((row, i) => h('details', { key: i, className: 'sales-nset-disclosure' },
            h('summary', null,
              h('span', null, row.name || '未命名产品',
                row.aliases?.length > 0 && h('small', { style: { color: 'var(--subtle)', marginLeft: '8px', fontWeight: 400 } }, row.aliases.slice(0, 3).join(' · ')))),
            h('div', { className: 'sales-nset-disclosure-body' },
              h('div', { className: 'sales-nset-grid2' },
                gridText('产品名称', row.name, value => product(i, 'name', value)),
                gridList('客户别名（顿号分隔）', row.aliases, value => product(i, 'aliases', value)),
                gridText('资料页 Token', row.knowledgeNode, value => product(i, 'knowledgeNode', value)),
                gridText('话术原则页 Token', row.principlesNode, value => product(i, 'principlesNode', value))),
              h('div', { className: 'sales-actions' },
                quietButton('删除产品', { disabled: busy, onClick: () => {
                  update('products', draft.products.filter((_, index) => index !== i)); setPreview(null);
                } }))))),
          preview && h('div', { role: 'status', className: 'sales-nset-quote' },
            caption('历史 ' + preview.opportunities.length + ' 条意向中匹配 ' + preview.opportunities.filter(row => row.productId).length + ' 条' +
              (preview.aliases.length ? ' · 存在 ' + preview.aliases.length + ' 个别名冲突' : '')),
            ...preview.aliases.map(row => caption('冲突：「' + row.alias + '」→ ' + row.productIds.join('、'), { key: row.alias })),
            h('ul', { className: 'sales-items' }, ...preview.opportunities.slice(0, 12).map(row =>
              h('li', { key: row.leadId + row.opportunityId }, row.name + ' → ' + (row.productId || '未匹配')))))),

        section('S / A / B / C 统一分级标准',
          h('small', null, 'S/A 满 1 工作日待复核、满 2 工作日降级；B 满 7 天降 C'),
          ...[['S', '即将成交', '明确卡点并问价格/排期，或已约谈定金'],
            ['A', '高意向', '机构老板有明确需求；个人老师封顶 A'],
            ['B', '有回应', '已回复地区或规模，尚未聊透需求'],
            ['C', '低意向/非目标', '寒暄、无意向，或家长/同行固定 C']]
            .map(([grade, name, rule]) => h('div', { className: 'sales-nset-row', key: grade },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' },
                  h('span', { className: 'sales-grade', 'data-grade': grade }, grade + ' 级'),
                  name)),
              h('div', { className: 'sales-nset-ctrl' },
                h('span', { className: 'sales-nset-sub' }, rule))))),

        section('必问清单（AI 质检基准）', null,
          ...Object.entries(draft.quality.discovery).map(([stage, values]) =>
            rowField(stageNames[stage] || stage, '用顿号分隔多个必问项', {
              defaultValue: values.join('、'),
              onBlur: event => configure('quality', 'discovery', {
                ...draft.quality.discovery,
                [stage]: event.target.value.split(/[、,，\n]+/).map(item => item.trim()).filter(Boolean),
              }),
            }))),

        h('details', { className: 'sales-nset-disclosure', style: { marginTop: '14px' } },
          h('summary', null, '高级技术配置（飞书字段映射与风控参数）'),
          h('div', { className: 'sales-nset-disclosure-body' },
            section('风控抽查阈值', null,
              ...Object.entries(draft.quality.rules).map(([kind, rule]) => {
                const set = (key, value) => configure('quality', 'rules', { ...draft.quality.rules, [kind]: { ...rule, [key]: value } });
                return h('details', { key: kind, className: 'sales-nset-disclosure' }, h('summary', null, riskLabels[kind]),
                  h('div', { className: 'sales-nset-disclosure-body' },
                    h('div', { className: 'sales-nset-grid2' },
                      h('label', { className: 'sales-set-field' }, '严重级别', h('select', { disabled: busy,
                        value: rule.severity, onChange: event => set('severity', event.target.value) },
                      ...[['low', '轻微'], ['medium', '一般'], ['high', '严重']].map(([value, label]) => h('option', { key: value, value }, label)))),
                      gridList('提醒人编号', rule.notifyPeople, value => set('notifyPeople', value)),
                      gridList('参考触发词', rule.phrases, value => set('phrases', value)),
                      gridNumber('最小人工样本', rule.minSamples, value => set('minSamples', value), 1, 10000),
                      gridNumber('误报率上限', rule.maxFalsePositiveRate, value => set('maxFalsePositiveRate', value), 0, 1, 0.01),
                      gridNumber('暂停阈值', rule.pauseFalsePositives, value => set('pauseFalsePositives', value), 1, 10000),
                      gridNumber('企微最少样本', rule.minPerSource.wecom, value => set('minPerSource', { ...rule.minPerSource, wecom: value }), 0, 10000))));
              })),
            section('飞书表名与字段映射', null,
              h('div', { className: 'sales-nset-grid2' },
                ...Object.entries(tableLabels).map(([key, label]) => gridText(label, draft.feishu.tables[key] || '',
                  value => configure('feishu', 'tables', { ...draft.feishu.tables, [key]: value })))),
              h('details', { className: 'sales-nset-disclosure' }, h('summary', null, '客户主表列名（18 项）'),
                h('div', { className: 'sales-nset-grid2' },
                  ...['同步键', '客户 ID', '客户称呼', '负责人', '当前进度', '最新跟进情况', '最新客户画像', '正式评级',
                    '评级建议', '下一步', '计划日期', '最后同步时间', '接待员工', '首联状态', '首联时间', '下次跟进时间',
                    '最近联系时间', '评级依据'].map(name => mappedField('masterFields', name)))),
              h('details', { className: 'sales-nset-disclosure' }, h('summary', null, '日报表列名（10 项）'),
                h('div', { className: 'sales-nset-grid2' },
                  ...['同步键', '日期', '销售', '新加好友', '有效沟通', '打电话',
                    '成交单数', '成交金额', '收款金额', '数据状态'].map(name => mappedField('dailyFields', name))))),
            section('系统参数', null,
              h('div', { className: 'sales-nset-grid2' },
                gridText('时区', draft.timezone, value => update('timezone', value)),
                gridNumber('知识库缓存（秒）', draft.knowledge.ttlSeconds, value => configure('knowledge', 'ttlSeconds', value), 0, 3600),
                gridText('规则版本号', draft.quality.ruleVersion, value => configure('quality', 'ruleVersion', value)))))),

        h('div', { className: 'sales-nset-footer' },
          quietButton('撤销改动', { disabled: busy, onClick: () => void load() }),
          button(busy ? '保存中…' : '保存全部设置', { className: 'sales-button sales-primary', disabled: busy, onClick: () => void submit('save') })),
        feedback && h('p', { role: feedback.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': feedback.error, style: { marginTop: '8px' } }, feedback.text));
    }

    function QualityReviews({ initialId, onCustomer, people }) {
      const [state, setState] = useState(null);
      const [kind, setKind] = useState('all');
      const [who, setWho] = useState('all');
      const [pendingOnly, setPendingOnly] = useState(false);
      const [shown, setShown] = useState(20);
      const [proof, setProof] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const refresh = async () => {
        setError('');
        try {
          const next=await salesApi('behavior-quality');
          if (!Array.isArray(next?.rows)) throw new Error('未取得有效的抽查记录。');
          setState(next);
        } catch (failure) { setError(failure.message); setState(null); }
      };
      useEffect(() => { void refresh(); }, []);
      async function review(id, action, verdict) {
        setBusy(true);
        setError('');
        try {
          const result = await salesApi('behavior-quality', { id, action, verdict });
          if (action === 'evidence') setProof(result);
          else { setProof(null); await refresh(); }
        } catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      async function resume(category) {
        setBusy(true);
        setError('');
        try { await salesApi('behavior-quality', { action: 'resume-category', category }); await refresh(); }
        catch (failure) { setError(failure.message); }
        finally { setBusy(false); }
      }
      if (!state) return h(ReadStatus,{error,text:'正在读取行为抽查记录…',retry:()=>void refresh()});
      const nameOf = id => people?.get(id) || '同事';
      const all = Array.isArray(state?.rows) ? state.rows.slice().sort((a, b) => Number(b.id === initialId) - Number(a.id === initialId)) : [];
      const gates = state?.gates || {};
      const peopleIn = [...new Set(all.map(row => row.personId))];
      const rows = all.filter(row => (kind === 'all' || row.category === kind) && (who === 'all' || row.personId === who) &&
        (!pendingOnly || !row.verdict));
      const chip = (active, label, onClick, count) => h('button', { type: 'button', className: 'sales-grade-chip', 'aria-pressed': active, onClick },
        label, count != null && h('small', null, count));
      return h('div', { className: 'sales-set-stack', 'aria-label': '销售行为抽查' },
        error && caption(error, { role: 'alert' }),
        state && Object.keys(gates).length > 0 && h('section', { className: 'sales-nset-section' },
          h('div', { className: 'sales-nset-heading' }, h('h3', null, '抽查规则门槛')),
          ...Object.entries(gates).map(([key, gate]) =>
            h('div', { className: 'sales-nset-row', key },
              h('div', { className: 'sales-nset-meta' },
                h('span', { className: 'sales-nset-label' }, riskLabels[key]),
                h('p', { className: 'sales-nset-sub' }, '已核对 ' + gate.reviewed + ' 条 · 误报 ' + gate.falsePositives + ' 条')),
              h('div', { className: 'sales-nset-ctrl' },
                h('span', { className: 'sales-nset-status', 'data-tone': gate.paused ? 'orange' : gate.ready ? 'green' : '' },
                  h('span', { className: 'sales-nset-dot', 'aria-hidden': true }),
                  gate.paused ? '提醒已暂停' : gate.ready ? '会发提醒' : '试运行'),
                state.canResume && gate.paused && quietButton('恢复提醒', { disabled: busy, onClick: () => void resume(key) }))))),
        initialId && !all.some(row => row.id === initialId) && h('div', { className: 'sales-actions', style: { paddingTop: '10px' } },
          button('看看提醒的依据', { disabled: busy, onClick: () => void review(initialId, 'evidence') })),
        state && all.length > 0 && h('section', { className: 'sales-nset-section' },
          h('div', { className: 'sales-nset-heading' },
            h('h3', null, '抽查记录'),
            h('div', { className: 'sales-nset-ctrl' },
              h('select', { value: who, onChange: event => { setWho(event.target.value); setShown(20); } },
                h('option', { value: 'all' }, '全部销售'), ...peopleIn.map(id => h('option', { key: id, value: id }, nameOf(id)))),
              h('label', { className: 'sales-nset-ctrl', style: { fontSize: '12px', color: 'var(--muted)', cursor: 'pointer' } },
                h('input', { type: 'checkbox', className: 'sales-switch-input', checked: pendingOnly, onChange: event => setPendingOnly(event.target.checked) }),
                '仅未核对'))),
          h('div', { className: 'sales-chips', style: { padding: '10px 0 6px' } },
            chip(kind === 'all', '全部', () => { setKind('all'); setShown(20); }, all.length),
            ...Object.keys(gates).map(key => chip(kind === key, riskLabels[key], () => { setKind(key); setShown(20); },
              all.filter(row => row.category === key).length))),
          rows.length ? h('div', { className: 'sales-nset-section' }, ...rows.slice(0, shown).map(row => h('div', { key: row.id, className: 'sales-nset-row' },
            h('div', { className: 'sales-nset-meta' },
              h('span', { className: 'sales-nset-label' }, riskLabels[row.category]),
              h('p', { className: 'sales-nset-sub' }, nameOf(row.personId) + ' · ' + when(row.at))),
            h('div', { className: 'sales-nset-ctrl' },
              row.verdict ? pill(row.verdict === 'confirmed' ? '属实' : '误报', row.verdict === 'confirmed' ? 'red' : '')
                : quietButton('核对原文', { disabled: busy, onClick: () => void review(row.id, 'evidence') })))))
            : h('p', { className: 'sales-nset-hint' }, '没有符合条件的记录。'),
          rows.length > shown && h('div', { className: 'sales-actions', style: { paddingTop: '8px' } },
            quietButton('再显示 20 条（还有 ' + (rows.length - shown) + ' 条）', { onClick: () => setShown(value => value + 20) }))),
        state && !all.length && h('p', { className: 'sales-nset-hint' }, '现在没有待核对的抽查记录。'),
        proof && h(Modal, { title: '抽查依据', onClose: () => setProof(null) },
          h('div', { className: 'sales-daily' },
            proof.proof.excerpts ? h('ul', { className: 'sales-items' }, ...proof.proof.excerpts.map(row =>
              h('li', { key: row.ref }, caption(row.from + ' · ' + when(row.at) + (row.startSec == null ? '' : ' · 通话 ' + row.startSec + ' 秒')),
                h('blockquote', null, row.quote)))) :
              caption(when(proof.proof.from) + ' 至 ' + when(proof.proof.to) + ' · ' +
                ({ initial: '初次接触', evaluation: '需求评估', proposal: '方案报价' })[proof.proof.stage] +
                ' · 必问 ' + proof.proof.checklist.join('、') + ' · 可能漏问 ' + proof.proof.missing.join('、')),
            h('div', { className: 'sales-actions' },
              button('确认属实', { disabled: busy, onClick: () => void review(proof.id, 'review', 'confirmed') }),
              quietButton('误报忽略', { disabled: busy, onClick: () => void review(proof.id, 'review', 'false_positive') }),
              onCustomer && quietButton('打开客户详情', { onClick: () => onCustomer(proof.customerId) })))));
    }
