    const automationLabels = {
      autoAdoptInternal: '内部自动采纳',
      autoPublishFeishuDossier: '飞书一户一档自动发布',
      autoUploadDaily: '日报自动上传',
      autoQualityAlert: '高危行为质检自动点名',
    };
    const riskLabels = { perfunctory_reply: '回复敷衍', over_promise: '违规承诺',
      missing_discovery: '漏问关键信息', contact_limit_breach: '违反联系限制' };
    const tableLabels = { leadsTable: '进线表', wecomTable: '企微客户表', masterTable: '客户主表', dailyTable: '日报表', focusTable: '重点客资表' };
    const boardStatus = { ok: '可用', delayed: '数据待更新', unconfigured: '待接入', forbidden: '无权限' };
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
            setFeedback({ text: '业务配置已保存' });
          }
        } catch (error) { setFeedback({ error: true, text: error.message }); }
        finally { setBusy(false); }
      }
      if (!draft) return caption(feedback?.text || '正在读取业务配置…', { role: feedback?.error ? 'alert' : 'status' });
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
      return h('div', { className: 'sales-daily sales-business-center', key: saved.revision },
        group('公司与统计时区',
          text('公司名称', draft.companyName, value => update('companyName', value)),
          text('部门名称', draft.departmentName, value => update('departmentName', value)),
          text('业务时区', draft.timezone, value => update('timezone', value))),
        group('产品目录与知识库',
          text('飞书 Wiki 地址', draft.knowledge.wikiUrl, value => configure('knowledge', 'wikiUrl', value)),
          number('文档缓存秒数', draft.knowledge.ttlSeconds, value => configure('knowledge', 'ttlSeconds', value), 0, 3600),
          ...draft.products.map((row, i) => h('details', { key: i, className: 'sales-config-detail' },
            h('summary', null, row.name || '新产品'),
            text('产品 ID', row.productId, value => product(i, 'productId', value)),
            text('标准名称', row.name, value => product(i, 'name', value)),
            list('别名（顿号分隔）', row.aliases, value => product(i, 'aliases', value)),
            text('产品知识库节点', row.knowledgeNode, value => product(i, 'knowledgeNode', value)),
            text('销售原则文档节点', row.principlesNode, value => product(i, 'principlesNode', value)),
            quietButton('移除此产品', { disabled: busy, onClick: () => {
              update('products', draft.products.filter((_, index) => index !== i)); setPreview(null);
            } }))),
          h('div', { className: 'sales-actions' },
            button('新增产品', { disabled: busy, onClick: () => update('products', [...draft.products,
              { productId: '', name: '', aliases: [], knowledgeNode: '', principlesNode: '' }]) }),
            button('预览历史映射', { disabled: busy, onClick: () => void submit('preview-products') })),
          preview && h('div', { role: 'status' },
            caption('已映射 ' + preview.opportunities.filter(row => row.productId).length + ' / ' + preview.opportunities.length +
              ' 项机会 · ' + preview.aliases.length + ' 个别名冲突'),
            ...preview.aliases.map(row => caption(row.alias + ' · ' + row.productIds.join(' / '), { key: row.alias })),
            h('ul', { className: 'sales-items' }, ...preview.opportunities.map(row =>
              h('li', { key: row.leadId + row.opportunityId }, row.name + ' · ' + row.opportunityId + ' → ' + (row.productId || '待映射')))))),
        group('SABC 分级口径',
          text('规则版本', draft.grading.ruleVersion, value => configure('grading', 'ruleVersion', value)),
          ...Object.entries(draft.grading.signals).map(([grade, values]) => list(grade + ' 级必需信号', values,
            value => configure('grading', 'signals', { ...draft.grading.signals, [grade]: value }))),
          caption('可用信号 fit、planAccepted、quoteAccepted、funds、decision、buy、progress、interest、budget、low')),
        group('行为质检',
          text('质检规则版本', draft.quality.ruleVersion, value => configure('quality', 'ruleVersion', value)),
          ...Object.entries(draft.quality.discovery).map(([stage, values]) => list(({ initial: '初次接触', evaluation: '需求评估', proposal: '方案报价' })[stage] + '必问清单',
            values, value => configure('quality', 'discovery', { ...draft.quality.discovery, [stage]: value }))),
          ...Object.entries(draft.quality.rules).map(([kind, rule]) => {
            const set = (key, value) => configure('quality', 'rules', { ...draft.quality.rules, [kind]: { ...rule, [key]: value } });
            return h('details', { key: kind, className: 'sales-config-detail' }, h('summary', null, riskLabels[kind]),
              h('label', { className: 'sales-set-field' }, '严重程度', h('select', { className: 'sales-set-input', disabled: busy,
                value: rule.severity, onChange: event => set('severity', event.target.value) },
              ...[['low', '低'], ['medium', '中'], ['high', '高']].map(([value, label]) => h('option', { key: value, value }, label)))),
              list('规则措辞', rule.phrases, value => set('phrases', value)),
              list('通知人员 ID', rule.notifyPeople, value => set('notifyPeople', value)),
              number('最少已复核样本', rule.minSamples, value => set('minSamples', value), 1, 10000),
              number('允许误报比例（0 至 1）', rule.maxFalsePositiveRate, value => set('maxFalsePositiveRate', value), 0, 1, 0.01),
              number('达到此误报数暂停', rule.pauseFalsePositives, value => set('pauseFalsePositives', value), 1, 10000),
              number('企微最少样本', rule.minPerSource.wecom, value => set('minPerSource', { ...rule.minPerSource, wecom: value }), 0, 10000),
              number('电话最少样本', rule.minPerSource.call, value => set('minPerSource', { ...rule.minPerSource, call: value }), 0, 10000));
          })),
        group('飞书表与字段映射',
          ...Object.entries(tableLabels).map(([key, label]) => text(label, draft.feishu.tables[key] || '',
            value => configure('feishu', 'tables', { ...draft.feishu.tables, [key]: value }))),
          h('details', { className: 'sales-config-detail' }, h('summary', null, '客户主表字段名称'),
            ...['同步键', '客户 ID', '客户称呼', '负责人', '当前进度', '最新跟进情况', '最新客户画像', '正式评级',
              '评级建议', '下一步', '计划日期', '最后同步时间', '接待员工', '首联状态', '首联时间', '下次跟进时间',
              '最近联系时间', '评级依据'].map(name => mappedField('masterFields', name))),
          h('details', { className: 'sales-config-detail' }, h('summary', null, '日报字段名称'),
            ...['同步键', '统计日期', '销售', '跟进记录', '电话客户', '成功加微', '有效沟通', '预约', '实际完成诊断',
              '新增线索', '成交', '付款', '退款', '事实版本', '统计状态', '待核及复核', '来源说明', '已首响数', '平均首响分钟',
              '首响中位分钟', '首响超时数', '首响未知数', '首响进线批次', '首响接管批次', '首响按时批次', '首响未达标批次']
              .map(name => mappedField('dailyFields', name)))),
        group('自动化',
          ...Object.entries(automationLabels).map(([key, label]) => h('label', { key, className: 'sales-actions' },
            h('input', { type: 'checkbox', checked: draft.automation[key], disabled: busy,
              onChange: event => configure('automation', key, event.target.checked) }), label)),
          caption('质检自动点名还须通过对应风险类别的样本与误报门槛。'),
          ...[['cutoff', '当日统计截点'], ['uploadAt', '次日补报时间']].map(([key, label]) =>
            field(label, { type: 'time', value: draft.daily[key], onChange: event => configure('daily', key, event.target.value) })),
          number('停机补报天数', draft.daily.catchupDays, value => configure('daily', 'catchupDays', value), 1, 31)),
        h('div', { className: 'sales-actions' },
          button(busy ? '正在处理…' : '保存业务配置', { disabled: busy, onClick: () => void submit('save') }),
          quietButton('重新读取', { disabled: busy, onClick: () => void load() })),
        feedback && caption(feedback.text, { role: feedback.error ? 'alert' : 'status' }));
    }

    function QualityReviews({ initialId, onCustomer }) {
      const [state, setState] = useState(null);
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
      const rows = state?.rows.slice().sort((a, b) => Number(b.id === initialId) - Number(a.id === initialId)) || [];
      return h('section', { className: 'sales-board-card', 'aria-label': '行为质检复核' },
        h('h2', null, '行为质检复核'),
        error && caption(error, { role: 'alert' }),
        state && h('div', { className: 'sales-board-metrics' }, ...Object.entries(state.gates).map(([key, gate]) =>
          h('div', { className: 'sales-stat', key }, h('strong', null, riskLabels[key]),
            caption((gate.paused ? '已暂停' : gate.ready ? '达到灰度门槛' : '影子复核') +
              ' · ' + gate.reviewed + ' 项已复核 · 误报 ' + gate.falsePositives),
            state.canResume && gate.paused && quietButton('核验并恢复预警', { disabled: busy, onClick: () => void resume(key) })))),
        initialId && !rows.some(row => row.id === initialId) && button('核对预警证据',
          { disabled: busy, onClick: () => void review(initialId, 'evidence') }),
        state && !rows.length && caption('当前范围没有待复核记录。'),
        ...rows.map(row => h('div', { key: row.id, className: 'sales-list-line' },
          h('span', null, riskLabels[row.category] + ' · ' + row.personId + ' · ' + when(row.at)),
          h('span', { className: 'sales-actions' },
            quietButton('核对原文', { disabled: busy, onClick: () => void review(row.id, 'evidence') }),
            row.verdict && caption(row.verdict === 'confirmed' ? '确认属实' : '误报忽略')))),
        proof && h(Modal, { title: '质检证据', onClose: () => setProof(null) },
          h('div', { className: 'sales-daily' },
            proof.proof.excerpts ? h('ul', { className: 'sales-items' }, ...proof.proof.excerpts.map(row =>
              h('li', { key: row.ref }, caption(row.from + ' · ' + when(row.at) + (row.startSec == null ? '' : ' · 通话 ' + row.startSec + ' 秒')),
                h('blockquote', null, row.quote)))) :
              caption(when(proof.proof.from) + ' 至 ' + when(proof.proof.to) + ' · ' +
                ({ initial: '初次接触', evaluation: '需求评估', proposal: '方案报价' })[proof.proof.stage] +
                ' · 必问 ' + proof.proof.checklist.join('、') + ' · 待确认漏问 ' + proof.proof.missing.join('、')),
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
          row.note && caption(row.note), row.metricId.includes('first_response') && caption(row.sampleSize + ' 个首响样本'))));
      return h('div', { className: 'sales-boss-board' },
        h('header', { className: 'sales-person' }, h('h2', null, '老板看板'),
          h('div', { className: 'sales-chips', role: 'group', 'aria-label': '统计期间' },
            ...[['today', '今天'], ['week', '本周'], ['month', '本月']].map(([value, label]) =>
              h('button', { key: value, type: 'button', className: 'sales-chip', 'aria-pressed': range === value,
                onClick: () => setRange(value) }, label)),
            quietButton('刷新', { onClick: () => setRefresh(value => value + 1) }))),
        error ? caption(error, { role: 'alert' }) : !board ? caption('正在汇总各部门数据…', { role: 'status' }) :
          caption(board.period.from + ' 至 ' + board.period.to + ' · ' + board.timezone),
        ...(board?.departments || []).map(dept => h('section', { key: dept.department,
          className: 'sales-board-card', 'data-state': dept.status },
          h('header', { className: 'sales-person' }, h('div', { className: 'sales-actions' },
            dept.department === 'sales' ? salesIcon() : peopleIcon(), h('h3', null, dept.label)),
            pill(boardStatus[dept.status], dept.status === 'ok' ? 'green' : ''),
            dept.watermark && caption('证据截至 ' + boardTime(dept.watermark, dept.timezone))),
          dept.metrics.length > 0 && renderMetrics(dept.metrics.filter(row => !row.metricId.includes('.funnel.')), '部门指标'),
          dept.department === 'sales' && dept.metrics.length > 0 && h(Fragment, null,
            h('h4', null, '六级业绩漏斗'), renderMetrics(dept.metrics.filter(row => row.metricId.includes('.funnel.')), '六级业绩漏斗'),
            dept.focus && h('details', { className: 'sales-disclosure' }, h('summary', null, 'S/A 重点客资 · ' + dept.focus.length),
              h('ul', { className: 'sales-items' }, ...dept.focus.map(row => h('li', { key: row.id, className: 'sales-list-line' },
                button(row.name, { onClick: () => onCustomer(row.id) }), pill(row.grade), caption(row.nextAt || '待安排')))))),
          dept.members.length > 0 && h('div', { className: 'sales-daily-table' },
            h('table', { 'aria-label': dept.label + '人员工作态' },
              h('thead', null, h('tr', null, ...['人员', '考勤', '设备', '最近同步', '业务活跃', '日报'].map(label => h('th', { key: label }, label)))),
              h('tbody', null, ...dept.members.map(row => h('tr', { key: row.personId },
                h('th', { scope: 'row' }, row.name), h('td', null, attendanceLabels[row.attendance]),
                h('td', null, row.deviceOnline === null ? '未知' : row.deviceOnline ? '在线' : '离线'),
                h('td', null, boardTime(row.lastSyncAt, dept.timezone)),
                h('td', null, row.businessActivity ? '跟进 ' + row.businessActivity.followed + ' · 电话 ' + row.businessActivity.phoneCalls : '—'),
                h('td', null, row.daily || '—')))))),
          dept.alerts.length > 0 && h('ul', { className: 'sales-items' }, ...dept.alerts.map((row, index) =>
            h('li', { key: row.id || row.category + row.personId + index, className: 'sales-list-line' },
              h('span', null, (dept.members.find(person => person.personId === row.personId)?.name || row.personId) + ' · ' + row.label +
                (row.count ? ' ' + row.count + ' 次' : '')),
              row.category === 'quality' && quietButton('复核', { onClick: () => { setShowQuality(true); onQuality?.(row.id); } })))))),
        showQuality && h(QualityReviews, { initialId: qualityId, onCustomer }));
    }
