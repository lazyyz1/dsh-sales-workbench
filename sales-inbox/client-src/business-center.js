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
    const boardTime = (value, timezone) => value ? new Intl.DateTimeFormat('zh-CN', {
      timeZone: timezone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(value)) : '—';

    function BusinessProfileSettings() {
      const [saved, setSaved] = useState(null);
      const [draft, setDraft] = useState(null);
      const [preview, setPreview] = useState(null);
      const [feedback, setFeedback] = useState(null);
      const [busy, setBusy] = useState(false);
      async function load() {
        try {
          const profile = await salesApi('business-profile');
          setSaved(profile);
          setDraft(profile);
          setFeedback(null);
        } catch (error) { setFeedback({ error: true, text: error.message }); }
      }
      useEffect(() => { void load(); }, []);
      const update = (key, value) => setDraft(current => ({ ...current, [key]: value }));
      const field = (label, props) => h('label', { className: 'sales-set-field', key: label }, label,
        h('input', { className: 'sales-set-input', disabled: busy, ...props }));
      const text = (label, value, change) => field(label, { value, onChange: event => change(event.target.value) });
      const number = (label, value, change, min, max, step = 1) =>
        field(label, { type: 'number', min, max, step, value, onChange: event => change(Number(event.target.value)) });
      const list = (label, values, change) => field(label, { defaultValue: values.join('、'),
        onBlur: event => change(event.target.value.split(/[、,，\n]+/).map(item => item.trim()).filter(Boolean)) });
      const group = (title, ...children) => h('fieldset', { className: 'sales-config-group' }, h('legend', null, title), ...children);
      async function submit(action) {
        setBusy(true);
        setFeedback(null);
        try {
          if (action === 'preview-products') {
            setPreview(await salesApi('business-profile', { action, products: draft.products }));
          } else {
            const values = Object.fromEntries(Object.entries(draft).filter(([key, value]) =>
              key !== 'revision' && JSON.stringify(saved[key]) !== JSON.stringify(value)));
            const profile = await salesApi('business-profile', { action, revision: saved.revision, profile: values });
            setSaved(profile);
            setDraft(profile);
            setPreview(null);
            setFeedback({ text: '已保存，新规则从现在开始生效。' });
          }
        } catch (error) { setFeedback({ error: true, text: error.message }); }
        finally { setBusy(false); }
      }
      if (!draft) return caption(feedback?.text || '正在读取…', { role: feedback?.error ? 'alert' : 'status' });
      const product = (index, key, value) => {
        update('products', draft.products.map((row, i) => i === index ? { ...row, [key]: value } : row));
        setPreview(null);
      };
      const configure = (group, name, value) => update(group, { ...draft[group], [name]: value });
      const mappedField = (group, name) => field(name, { value: draft.feishu[group]?.[name] || '', placeholder: name,
        onChange: event => {
          const fields = { ...draft.feishu[group] };
          if (event.target.value) fields[name] = event.target.value;
          else delete fields[name];
          configure('feishu', group, fields);
        } });
      const signalNames = { fit: '需求和产品对得上', planAccepted: '认可了方案', quoteAccepted: '接受了报价', funds: '钱的问题能解决',
        decision: '知道谁拍板', buy: '说了什么时候买', progress: '在往前推进', interest: '问了具体问题', budget: '说过预算', low: '说过不急 / 意向低' };
      const gradeHint = { S: '马上能成交', A: '很有希望', B: '在了解比较', C: '暂时不急' };
      const signalPicker = (grade, values) => h('div', { className: 'sales-signal-row', key: grade },
        h('div', { className: 'sales-signal-head' }, h('b', { 'data-grade': grade }, grade), h('span', null, grade + ' 级 · ' + (gradeHint[grade] || '')),
          h('small', null, '要同时满足勾选的条件')),
        h('div', { className: 'sales-signal-chips' }, ...Object.entries(signalNames).map(([key, label]) =>
          h('label', { key, className: 'sales-signal-chip', 'data-on': values.includes(key) },
            h('input', { type: 'checkbox', checked: values.includes(key), disabled: busy, onChange: event => configure('grading', 'signals',
              { ...draft.grading.signals, [grade]: event.target.checked ? [...values, key] : values.filter(item => item !== key) }) }), label))));
      const stageNames = { initial: '刚加上时要问', evaluation: '了解需求时要问', proposal: '报价时要问' };
      return h('div', { className: 'sales-daily sales-business-center', key: saved.revision },
        caption('这里定的是全公司的规则：卖哪些产品、客户怎么分 S/A/B/C、销售必须问哪些问题。改完记得点最下面的「保存」。'),
        group('公司信息',
          text('公司名称', draft.companyName, value => update('companyName', value)),
          text('部门名称', draft.departmentName, value => update('departmentName', value))),
        group('我们卖的产品',
          caption('AI 会按这里的名字和叫法，认出客户聊的是哪个产品。'),
          text('产品资料库（飞书知识库链接）', draft.knowledge.wikiUrl, value => configure('knowledge', 'wikiUrl', value)),
          ...draft.products.map((row, i) => h('details', { key: i, className: 'sales-config-detail' },
            h('summary', null, row.name || '新产品', row.aliases?.length > 0 && h('small', null, ' · 也叫 ' + row.aliases.slice(0, 3).join('、'))),
            text('名称', row.name, value => product(i, 'name', value)),
            list('客户可能怎么叫它（用顿号隔开）', row.aliases, value => product(i, 'aliases', value)),
            text('产品资料在飞书哪一页', row.knowledgeNode, value => product(i, 'knowledgeNode', value)),
            text('这个产品的销售注意事项在飞书哪一页', row.principlesNode, value => product(i, 'principlesNode', value)),
            text('产品编号（一般不用改）', row.productId, value => product(i, 'productId', value)),
            quietButton('删掉这个产品', { disabled: busy, onClick: () => {
              update('products', draft.products.filter((_, index) => index !== i)); setPreview(null);
            } }))),
          h('div', { className: 'sales-actions' },
            button('加一个产品', { disabled: busy, onClick: () => update('products', [...draft.products,
              { productId: '', name: '', aliases: [], knowledgeNode: '', principlesNode: '' }]) }),
            quietButton('看看以前聊过的能对上哪些产品', { disabled: busy, onClick: () => void submit('preview-products') })),
          preview && h('div', { role: 'status' },
            caption('以前聊过的 ' + preview.opportunities.length + ' 个意向里，能对上产品的有 ' + preview.opportunities.filter(row => row.productId).length + ' 个' +
              (preview.aliases.length ? '；有 ' + preview.aliases.length + ' 个叫法同时指向好几个产品，要改一下' : '')),
            ...preview.aliases.map(row => caption('「' + row.alias + '」同时指向 ' + row.productIds.join('、'), { key: row.alias })),
            h('ul', { className: 'sales-items' }, ...preview.opportunities.map(row =>
              h('li', { key: row.leadId + row.opportunityId }, row.name + ' → ' + (row.productId || '对不上')))))),
        group('客户怎么分 S / A / B / C',
          caption('AI 看聊天时，满足下面勾选的条件，就建议定成这个等级。从 S 往下看，先满足哪级就是哪级。'),
          ...Object.entries(draft.grading.signals).map(([grade, values]) => signalPicker(grade, values))),
        group('销售必须问的问题',
          caption('AI 抽查聊天时，会看销售有没有问到这些。用顿号隔开。'),
          ...Object.entries(draft.quality.discovery).map(([stage, values]) => list(stageNames[stage] || stage,
            values, value => configure('quality', 'discovery', { ...draft.quality.discovery, [stage]: value })))),
        group('自动做的事',
          ...Object.entries(automationLabels).map(([key, label]) => h('label', { key, className: 'sales-actions sales-toggle-row' },
            h('input', { type: 'checkbox', checked: draft.automation[key], disabled: busy,
              onChange: event => configure('automation', key, event.target.checked) }), label)),
          caption('「自动提醒」要等抽查攒够一定数量、误报够少才会真的发。'),
          ...[['cutoff', '每天几点算一天结束'], ['uploadAt', '第二天几点自动补传日报']].map(([key, label]) =>
            field(label, { type: 'time', value: draft.daily[key], onChange: event => configure('daily', key, event.target.value) })),
          number('电脑关机了，最多往回补传几天', draft.daily.catchupDays, value => configure('daily', 'catchupDays', value), 1, 31)),
        group('客户状态怎么自动分',
          number('加好友几天内、还没聊过，算「刚加上」', draft.daily.newDays ?? 2, value => configure('daily', 'newDays', value), 1, 14),
          number('我们发了消息，客户几天没回，算「待二次激活」', draft.daily.waitDays ?? 3, value => configure('daily', 'waitDays', value), 1, 30),
          caption('「已结束」由 DeepSeek 每天 18:30 看聊天判断：客户明确说不需要、买了别家、让别联系才算；客户说「以后再说」会进「待二次激活」并记下再联系的日子。客户删好友也算结束。客户再开口会自动回到「跟进中」。')),
        h('details', { className: 'sales-config-advanced' }, h('summary', null, '高级设置（一般不用动）'),
          group('抽查规则细节',
            ...Object.entries(draft.quality.rules).map(([kind, rule]) => {
              const set = (key, value) => configure('quality', 'rules', { ...draft.quality.rules, [kind]: { ...rule, [key]: value } });
              return h('details', { key: kind, className: 'sales-config-detail' }, h('summary', null, riskLabels[kind]),
                h('label', { className: 'sales-set-field' }, '有多严重', h('select', { className: 'sales-set-input', disabled: busy,
                  value: rule.severity, onChange: event => set('severity', event.target.value) },
                ...[['low', '轻微'], ['medium', '一般'], ['high', '严重']].map(([value, label]) => h('option', { key: value, value }, label)))),
                list('AI 判断时参考的说法', rule.phrases, value => set('phrases', value)),
                list('发现后提醒谁（人员编号）', rule.notifyPeople, value => set('notifyPeople', value)),
                number('至少人工看过几条，才开始自动提醒', rule.minSamples, value => set('minSamples', value), 1, 10000),
                number('最多允许多少误报（0.1 就是 10%）', rule.maxFalsePositiveRate, value => set('maxFalsePositiveRate', value), 0, 1, 0.01),
                number('误报到几次就先暂停', rule.pauseFalsePositives, value => set('pauseFalsePositives', value), 1, 10000),
                number('其中企微聊天至少几条', rule.minPerSource.wecom, value => set('minPerSource', { ...rule.minPerSource, wecom: value }), 0, 10000),
                number('其中电话至少几条', rule.minPerSource.call, value => set('minPerSource', { ...rule.minPerSource, call: value }), 0, 10000));
            })),
          group('飞书表格和字段名',
            caption('只有飞书表格改了名字或换了表，才需要改这里。'),
            ...Object.entries(tableLabels).map(([key, label]) => text(label, draft.feishu.tables[key] || '',
              value => configure('feishu', 'tables', { ...draft.feishu.tables, [key]: value }))),
            h('details', { className: 'sales-config-detail' }, h('summary', null, '客户主表的列名'),
              ...['同步键', '客户 ID', '客户称呼', '负责人', '当前进度', '最新跟进情况', '最新客户画像', '正式评级',
                '评级建议', '下一步', '计划日期', '最后同步时间', '接待员工', '首联状态', '首联时间', '下次跟进时间',
                '最近联系时间', '评级依据'].map(name => mappedField('masterFields', name))),
            h('details', { className: 'sales-config-detail' }, h('summary', null, '日报表的列名'),
              ...['同步键', '日期', '销售', '新加好友', '跟进客户', '打电话', '有效沟通', '约了时间', '完成诊断',
                '成交单数', '成交金额', '收款金额', '今天该跟', '过期没跟', '手上SA级客户', '数据状态', '已回复新客户', '平均几分钟回复', '超时没回']
                .map(name => mappedField('dailyFields', name)))),
          group('其他',
            text('时区', draft.timezone, value => update('timezone', value)),
            number('飞书资料缓存多久（秒）', draft.knowledge.ttlSeconds, value => configure('knowledge', 'ttlSeconds', value), 0, 3600),
            text('定级规则版本号', draft.grading.ruleVersion, value => configure('grading', 'ruleVersion', value)),
            text('抽查规则版本号', draft.quality.ruleVersion, value => configure('quality', 'ruleVersion', value)))),
        h('div', { className: 'sales-actions sales-config-save' },
          button(busy ? '正在保存…' : '保存', { className: 'sales-button sales-primary', disabled: busy, onClick: () => void submit('save') }),
          quietButton('撤销没保存的改动', { disabled: busy, onClick: () => void load() })),
        feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status' }));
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
      const refresh = () => salesApi('behavior-quality').then(setState, failure => setError(failure.message));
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
      // 列表：人名代替内部编号；按类型、按人、是否已核对筛选；一次显示 20 条
      const nameOf = id => people?.get(id) || '同事';
      const all = state?.rows.slice().sort((a, b) => Number(b.id === initialId) - Number(a.id === initialId)) || [];
      const peopleIn = [...new Set(all.map(row => row.personId))];
      const rows = all.filter(row => (kind === 'all' || row.category === kind) && (who === 'all' || row.personId === who) &&
        (!pendingOnly || !row.verdict));
      const chip = (active, label, onClick, count) => h('button', { type: 'button', className: 'sales-grade-chip', 'aria-pressed': active, onClick },
        label, count != null && h('small', null, count));
      return h('div', { className: 'sales-set-stack', 'aria-label': '销售行为抽查' },
        error && caption(error, { role: 'alert' }),
        state && h('div', { className: 'sales-set-grid' }, ...Object.entries(state.gates).map(([key, gate]) =>
          h('div', { className: 'sales-set-ok sales-set-gate', key },
            h('span', null, riskLabels[key]),
            h('small', null, (gate.paused ? '提醒已暂停' : gate.ready ? '会发提醒' : '先试运行，不发提醒') +
              ' · 看过 ' + gate.reviewed + ' 条 · 误报 ' + gate.falsePositives),
            state.canResume && gate.paused && quietButton('恢复提醒', { disabled: busy, onClick: () => void resume(key) })))),
        initialId && !all.some(row => row.id === initialId) && button('看看提醒的依据',
          { disabled: busy, onClick: () => void review(initialId, 'evidence') }),
        state && all.length > 0 && h('section', { className: 'sales-set-card' },
          h('div', { className: 'sales-set-filters' },
            h('div', { className: 'sales-grade-filter' }, h('span', null, '类型'), chip(kind === 'all', '全部', () => { setKind('all'); setShown(20); }, all.length),
              ...Object.keys(state.gates).map(key => chip(kind === key, riskLabels[key], () => { setKind(key); setShown(20); },
                all.filter(row => row.category === key).length))),
            h('div', { className: 'sales-grade-filter' }, h('span', null, '销售'),
              h('select', { value: who, onChange: event => { setWho(event.target.value); setShown(20); } },
                h('option', { value: 'all' }, '全部'), ...peopleIn.map(id => h('option', { key: id, value: id }, nameOf(id)))),
              h('label', { className: 'sales-set-switch' }, h('input', { type: 'checkbox', checked: pendingOnly, onChange: event => setPendingOnly(event.target.checked) }),
                h('span', null, '只看还没核对的')))),
          rows.length ? h('ul', { className: 'sales-set-rows' }, ...rows.slice(0, shown).map(row => h('li', { key: row.id },
            h('span', null, h('b', null, riskLabels[row.category]), h('small', null, nameOf(row.personId) + ' · ' + when(row.at))),
            row.verdict ? pill(row.verdict === 'confirmed' ? '属实' : '误报', row.verdict === 'confirmed' ? 'red' : '')
              : quietButton('核对原文', { disabled: busy, onClick: () => void review(row.id, 'evidence') }))))
            : caption('没有符合条件的记录。'),
          rows.length > shown && quietButton('再显示 20 条（还有 ' + (rows.length - shown) + ' 条）', { onClick: () => setShown(value => value + 20) })),
        state && !all.length && caption('现在没有要核对的。'),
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
              onCustomer && quietButton('打开客户会话', { onClick: () => onCustomer(proof.customerId) })))));
    }

    function BossBoard({ onCustomer, qualityId, onQuality }) {
      const [range, setRange] = useState('today');
      const [board, setBoard] = useState(null);
      const [error, setError] = useState('');
      const [refresh, setRefresh] = useState(0);
      const [showQuality, setShowQuality] = useState(Boolean(qualityId));
      useEffect(() => {
        const controller = new AbortController();
        setError('');
        setBoard(null);
        salesApi('boss-board?range=' + range, null, controller.signal).then(setBoard, failure => {
          if (!controller.signal.aborted) setError(failure.message);
        });
        return () => controller.abort();
      }, [range, refresh]);
      const renderMetrics = (metrics, label) => h('div', { className: 'sales-board-metrics', 'aria-label': label },
        ...metrics.map(row => h('div', { key: row.metricId, className: 'sales-stat', title: row.definition, 'data-tone': row.tone },
          h('span', null, row.label), h('strong', null, row.value === null ? '—' : row.value + ' ' + row.unit),
          row.note && caption(row.note), row.metricId.includes('first_response') && caption(row.sampleSize + ' 个客户'))));
      return h('div', { className: 'sales-boss-board' },
        h('header', { className: 'sales-person' }, h('h2', null, '老板看板'),
          h('div', { className: 'sales-chips', role: 'group', 'aria-label': '统计日期' },
            ...[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([value, label]) =>
              h('button', { key: value, type: 'button', className: 'sales-chip', 'aria-pressed': range === value,
                onClick: () => setRange(value) }, label)),
            quietButton('刷新', { onClick: () => setRefresh(value => value + 1) }))),
        error ? caption(error, { role: 'alert' }) : !board ? caption('正在汇总各部门数据…', { role: 'status' }) :
          caption(board.period.from + ' 至 ' + board.period.to + ' · ' + board.timezone),
        (board?.departments || []).some(dept => dept.status === 'unconfigured') && caption(
          (board.departments.filter(dept => dept.status === 'unconfigured').map(dept => dept.label).join('、')) + ' 还没接入，接入后会显示在这里。'),
        ...(board?.departments || []).filter(dept => !['unconfigured', 'forbidden'].includes(dept.status)).map(dept => h('section', { key: dept.department,
          className: 'sales-board-card', 'data-state': dept.status },
          h('header', { className: 'sales-person' }, h('div', { className: 'sales-actions' },
            dept.department === 'sales' ? salesIcon() : peopleIcon(), h('h3', null, dept.label)),
            pill(boardStatus[dept.status], dept.status === 'ok' ? 'green' : ''),
            dept.watermark && caption('数据截至 ' + boardTime(dept.watermark, dept.timezone))),
          dept.metrics.length > 0 && renderMetrics(dept.metrics.filter(row => !row.metricId.includes('.funnel.')), '部门指标'),
          dept.department === 'sales' && dept.metrics.length > 0 && h(Fragment, null,
            h('h4', null, '成交漏斗'), renderMetrics(dept.metrics.filter(row => row.metricId.includes('.funnel.')), '成交漏斗'),
            dept.focus && h('details', { className: 'sales-disclosure' }, h('summary', null, 'S/A 重点客户 · ' + dept.focus.length),
              h('ul', { className: 'sales-items' }, ...dept.focus.map(row => h('li', { key: row.id, className: 'sales-list-line' },
                button(row.name, { onClick: () => onCustomer(row.id) }), pill(row.grade), caption(row.nextAt || '待安排')))))),
          dept.members.length > 0 && h('div', { className: 'sales-daily-table' },
            h('table', { 'aria-label': dept.label + '人员工作态' },
              h('thead', null, h('tr', null, ...['人员', ...(dept.members.some(row => row.attendance !== 'unknown') ? ['考勤'] : []), '电脑', '最近同步', '今天做了', '日报'].map(label => h('th', { key: label }, label)))),
              h('tbody', null, ...dept.members.map(row => h('tr', { key: row.personId },
                h('th', { scope: 'row' }, row.name), dept.members.some(person => person.attendance !== 'unknown') && h('td', null, attendanceLabels[row.attendance]),
                h('td', null, row.deviceOnline === null ? '没装同步助手' : row.deviceOnline ? '在线' : '离线'),
                h('td', null, boardTime(row.lastSyncAt, dept.timezone)),
                h('td', null, row.businessActivity ? '跟进 ' + row.businessActivity.followed + ' · 电话 ' + row.businessActivity.phoneCalls : '—'),
                h('td', null, row.daily || '—')))))),
          dept.alerts.length > 0 && h('div', { className: 'sales-board-alerts' }, h('h4', null, '需要留意 · ' + dept.alerts.length),
            h('ul', { className: 'sales-items' }, ...dept.alerts.map((row, index) =>
            h('li', { key: row.id || row.category + row.personId + index, className: 'sales-board-alert', 'data-kind': row.category },
              h('i', { 'aria-hidden': true }),
              h('span', null, h('strong', null, dept.members.find(person => person.personId === row.personId)?.name || '某位同事'),
                ' ' + (({ collection: '的企微聊天同步情况待确认', daily: '的日报：' + row.label, sla: '有客户回复超时' })[row.category] || '：' + (qualityText[row.riskCategory] || row.label)) +
                (row.count ? '（' + row.count + ' 次）' : '') + (row.at && row.category === 'quality' ? ' · ' + boardTime(row.at, dept.timezone) : '')),
              row.category === 'quality' && quietButton('看看', { onClick: () => { setShowQuality(true); onQuality?.(row.id); } }))))))),
        showQuality && h(QualityReviews, { initialId: qualityId, onCustomer }));
    }
