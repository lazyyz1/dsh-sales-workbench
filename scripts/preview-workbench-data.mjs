const today = '2026-11-24';
const yesterday = '2026-11-23';
export const previewTime = today + 'T10:48:00+08:00';
const at = (time, date = today) => date + 'T' + time + ':00+08:00';
const owner = { id: 'zhou', name: '周佳玥' };
const admin = { id: 'li', name: '李俊恒' };
const colleague = { id: 'yang', name: '杨杨' };
const history = [
  ['2026-11-22', '15:32', 'incoming', '你好，看到你们的 AI 培训，想了解一下'],
  ['2026-11-22', '15:33', 'outgoing', '您好李老师，我是晴天～方便说下是给团队还是个人学吗？'],
  ['2026-11-22', '15:38', 'incoming', '团队，我们这边 30 个人左右，预算已经批了'],
  ['2026-11-22', '15:39', 'incoming', '[图片]', 'placeholder'],
  ['2026-11-22', '15:41', 'outgoing', '收到！我整理一下适合 30 人的方案和课表发您'],
  [yesterday, '10:02', 'incoming', '周五之前能给我方案吗'],
  [yesterday, '10:03', 'incoming', '另外我们不太方便接电话，文字沟通就好'],
  [yesterday, '10:10', 'outgoing', '没问题，周四前一定发您'],
  [yesterday, '10:15', 'incoming', '价格大概什么范围？'],
].map(([date, time, direction, text, kind], index) => ({
  id: 'message-' + (index + 1), at: at(time, date), direction, text, kind: kind || 'text',
}));
const portrait = {
  id: 'portrait-1', at: at('10:38'), summary: '教培机构负责人，给 30 人团队采购 AI 培训，预算已批，周五前要方案；只接受文字沟通。',
  portrait: { intent: '高', urgency: '高 · 周五前', budget: '已批，金额未提', decisionMaker: '本人',
    needs: ['30 人团队的 AI 课', '周五前拿到方案和课表'], objections: ['还不知道价格范围', '只接受文字沟通'],
    tags: ['团队采购', '预算已批', '只要文字'] },
  approach: '今天先发课表和报价，确认开课时间和人数。',
  talkingPoints: ['分别发两档课表供团队比较'], risks: ['报价前核对课程和课时范围'],
  evidence: ['message-3', 'message-6', 'message-7', 'message-9'],
};
const reply = {
  id: 'reply-1', at: at('10:39'),
  draft: '李老师，30 人团队的方案是按人数和课时来定的，我今天把两档方案和课表一起发您，您对比一下哪档更合适，有问题随时文字找我。',
  summary: '资料里没有找到可以直接报的价格，草稿没写具体数字',
  approach: '客户只接受文字沟通，草稿没有约电话',
  evidence: ['message-7', 'message-9'], references: [{ id: 'case-2', title: '客户只要文字沟通时怎么推进' }],
  feishuDocumentsRead: 2, feishuMatched: 2, feishuReferences: [
    { title: '产品卖点与产品介绍', section: '团队版', url: '/preview/knowledge', excerpt: '按人数和课时确定团队课程方案。' },
    { title: '销售原则', section: '报价', url: '/preview/knowledge', excerpt: '先核实可交付方案，再说明报价。' },
  ],
};
const review = { id: 'review-1', at: at('10:37'), summary: '30 人团队采购 AI 培训，正在确认上课时间和预算。',
  strength: '及时首响，先问清是团队还是个人。记住了客户只要文字沟通。',
  gap: '没问上课时间和预算范围，报价时容易被动。',
  approach: '发方案时一起问：希望哪个月开课、每次能安排多久。',
  draft: '李老师，课表发给您了。请问您希望哪个月开课？', evidence: ['message-2', 'message-7'] };
const cases = [
  ['30 人以上团队：先给两档方案再谈价', 'draft'],
  ['客户只要文字沟通时怎么推进', 'published'],
  ['领资料后两周不回复的二次激活', 'published'],
].map(([title, status], index) => ({
  id: 'case-' + (index + 1), title, status, outcome: '有推进', situation: '企业团队咨询培训服务',
  action: '先核对培训规模与安排', lesson: '沟通前确认联系人偏好', tags: ['团队', '文字'],
}));
const followed = { id: 'follow-1', type: 'follow', actor: owner.name, channel: '电话', recordedBy: owner.id,
  at: at('09:20', '2026-11-21'), occurredAt: at('09:20', '2026-11-21'), recordedAt: at('09:35', '2026-11-21'), text: '核对团队人数和交付时间' };
const sources = ['企微扫码', '企微客户联系'];
const first = (minutes, time) => ({ state: 'replied', source: 'chat', minutes, at: at(time) });
const base = {
  owner, source: sources[1], stage: '已跟进', queueStatus: 'following', capabilities: { edit: true },
  wecom: true, events: [], note: '企微新增客户，等待接待人记录首联。',
};
const leads = [
  { id: 'wang', name: '王女士', source: sources[0], enteredAt: at('10:42'), queueStatus: 'first', firstResponse: { state: 'waiting' } },
  { id: 'chen', name: '陈先生', enteredAt: at('10:15'), queueStatus: 'first',
    firstResponse: { state: 'unknown', reason: 'possible-reply', claimIds: ['claim-1'] } },
  { id: 'teacher', name: '李老师', enteredAt: at('09:10', '2026-11-20'), grade: 'A', nextStep: '发课表和报价', nextAt: today,
    contactRestriction: '只用文字，别打电话', automaticGrade: { grade: 'A', confidence: 'high', reason: '预算已批，周五前需要方案', evidence: [] },
    firstResponse: first(4, '09:14'), chatFacts: { count: history.length, recent: history, lastAt: history.at(-1).at, version: 'v1' }, events: [followed] },
  { id: 'liu', name: '刘女士', enteredAt: at('09:36'), grade: 'S', nextAt: '2026-11-25', nextStep: '11/25 14:00 线上诊断', firstResponse: first(2, '09:38') },
  { id: 'zhao', name: '赵总', enteredAt: at('09:18', yesterday), grade: 'B', nextAt: '2026-11-27',
    chatFacts: { recent: [{ at: at('14:12', yesterday), text: '方案我先看看，回头跟合伙人商量', direction: 'incoming' }] } },
  { id: 'zhou', name: '周同学', enteredAt: at('10:40', '2026-11-16'), grade: 'C', queueStatus: 'reactivate', nextAt: '2026-11-30' },
  { id: 'wu', name: '吴先生', enteredAt: at('09:50'), firstResponse: first(18, '10:08'), queueStatus: 'closed' },
  { id: 'zheng', name: '郑老师', enteredAt: at('10:22'), firstResponse: first(1, '10:23'), queueStatus: 'closed' },
].map(item => ({ ...base, ...item }));
const claims = [
  { id: 'claim-1', name: 'Lydia', ownerId: owner.id, ownerName: owner.name, lastAt: at('14:03', '2026-11-22'), source: '采集助手',
    messageCount: 12, suggestions: [{ leadId: 'chen', reasons: ['首条问候在添加后 2 分钟', '名称一致'] },
      { leadId: 'liu', reasons: ['名称相近', '添加时间差 3 天'] }] },
  { id: 'claim-2', name: '本少', ownerId: owner.id, ownerName: owner.name, lastAt: at('19:40', '2026-11-21'),
    messageCount: 5, suggestions: [{ leadId: 'zhao', reasons: ['名称一致', '添加时间差 26 小时'] }] },
  { id: 'claim-3', name: '芝睿', ownerId: owner.id, ownerName: owner.name, lastAt: at('10:12', '2026-11-20'), messageCount: 3, suggestions: [] },
];
const dossier = { version: 'dossier-1', fields: {
  company: { label: '公司／机构', value: '教培机构' }, role: { label: '职务', value: '负责人' },
  needs: { label: '核心需求', value: '30 人团队 AI 课' }, budget: { label: '预算', value: '已批，金额未提' },
  contact: { label: '联系限制', value: '只用文字，别打电话' },
}, activities: [{ id: 'event-1', at: followed.at, type: '人工跟进', detail: followed.text, excerpt: history[2].text }] };
const setup = {
  overall: 'warn', sandbox: false,
  steps: [
    { id: 'feishu', title: '公司飞书', status: 'ok', fields: [{ key: 'appId', label: 'App ID', type: 'text', value: 'cli_example' }] },
    { id: 'wecom', title: '企业微信', status: 'warn', fields: [
      { key: 'corpId', label: '企业 ID', type: 'text', value: 'ww••••••••1a', help: '企微后台 → 我的企业 → 企业 ID' },
      { key: 'secret', label: '客户联系 Secret', type: 'secret', value: { set: true }, help: '客户与上下游 → 客户联系 → API' },
      { key: 'agentId', label: '自建应用 AgentId（选填）', type: 'text', value: '', help: '只在用企微通知时需要' },
    ], copy: [{ label: '当前出口 IP', value: '203.0.113.25' }], checks: [
      { id: 'token', label: '能拿到访问凭证', status: 'ok', message: '刚刚检测' },
      { id: 'ip', label: '本机 IP 已在可信 IP 里', status: 'ok' },
      { id: 'members', label: '有 1 位成员没有客户联系权限：杨杨', status: 'warn',
        fix: '企微后台 → 客户与上下游 → 客户联系 → 权限配置，把杨杨加进「可使用成员」' },
    ] },
    { id: 'tables', title: '飞书表格', status: 'ok', actions: [{ id: 'provision-tables', label: '自动创建表格' }] },
    { id: 'notify', title: '飞书群与提醒', status: 'todo', actions: [
      { id: 'list-groups', label: '读取飞书群' }, { id: 'create-group', label: '创建销售首响播报群' },
    ], fields: [
      { key: 'chatId', label: '播报群', type: 'select', value: '', options: [{ value: '', label: '请选择' }] },
      { key: 'start', label: '上班时间', type: 'time', value: '09:00' },
      { key: 'enabled', label: '开启提醒', type: 'toggle', value: false },
    ] },
    { id: 'model', title: 'AI 模型', status: 'ok', fields: [{ key: 'apiKey', label: 'API Key', type: 'secret', value: { set: true } }] },
    { id: 'staff', title: '员工开通', status: 'todo', copy: [{ label: '员工登录链接', value: '/preview/Onboarding' }] },
  ].map(step => ({ fields: [], checks: [], actions: [], copy: [], version: 1, ...step })),
};
const people = [
  { ...owner, role: 'sales', status: 'active', feishuBound: true, wecomBound: true, customerCount: 8 },
  { ...colleague, role: 'sales', status: 'pending-login', feishuBound: false, wecomBound: false, customerCount: 0 },
  { ...admin, role: 'admin', status: 'active', feishuBound: true, wecomBound: true, customerCount: 0 },
];
const firstResponse = [
  { ...owner, replied: 6, averageMinutes: 5, medianMinutes: 3, overdue: 1, unknown: 1 },
  { ...colleague, replied: 0, averageMinutes: null, medianMinutes: null, overdue: 0, unknown: 0 },
  { ...admin, replied: 5, averageMinutes: 7, medianMinutes: 7, overdue: 1, unknown: 0 },
];
const receipt = { at: at('20:30', yesterday), url: '/preview/daily-receipt', created: true };
const fact = (from, text, time) => ({ ref: 'chat-1', label: '企微聊天', source: '聊天', from, text, at: at(time) });
const defaultReviews = {
  reviews: [{ id: 'zhao', name: '赵总', owner, version: 'communication-v1', sourceCount: 3, canConfirm: true, needsConfirmation: true,
    source: 'ai-shadow', sourceLabel: '待确认', suggestion: { status: 'effective', confidence: 'medium',
      reason: '聊了方案细节，但客户只回了一句', evidence: [fact('客户', '方案我先看看，回头跟合伙人商量', '14:12')] } }],
  appointments: [{ id: 'liu', name: '刘女士', owner, version: 'appointment-v1', sourceCount: 4, canConfirm: true, needsConfirmation: true,
    source: 'ai-shadow', sourceLabel: '待确认', suggestion: { status: 'ready', confidence: 'medium', scheduledAt: '2026-11-25T14:00',
      acceptedAt: at('16:40'), reason: '客户说“下午可以”，需要确认是否同意具体时间', evidence: [fact('客户', '明天下午可以的', '16:40')] } }],
  diagnoses: leads.slice(0, 6).map(item => ({
    id: item.id, name: item.name, owner, canConfirm: true, needsConfirmation: false, source: 'system', sourceLabel: '系统判定',
    confirmation: { decision: item.id === 'teacher' ? 'effective' : 'none', byName: '系统', at: at('10:32'), eventId: 'diagnosis-' + item.id },
  })),
};
const metrics = [['newLeads', '新增线索'], ['wechatAdded', '成功加微'], ['conversation', '有效沟通'], ['booking', '预约'],
  ['diagnosis', '实际完成诊断'], ['sale', '成交']].map(([id, label]) => ({ id, label, status: '可查看', detail: '按工作台的业务日和负责人统计。' }));
const adminScenarios = new Set(['Claims', 'Team', 'Setup', 'AdminFirst', 'WorkspaceReview']);

export function createPreviewData() {
  const byScenario = new Map();
  return function previewData(scenario, endpoint, query, body) {
    if (!byScenario.has(scenario)) byScenario.set(scenario, {
      leads: structuredClone(leads), claims: structuredClone(claims), setup: structuredClone(setup), cases: structuredClone(cases),
      reviews: structuredClone(defaultReviews), generatedReplies: [], onboardingDone: false, uploaded: false,
    });
    const state = byScenario.get(scenario);
    const isAdmin = adminScenarios.has(scenario);
    const person = scenario === 'Onboarding' ? { id: 'sun', name: '孙晓' } : isAdmin ? admin : owner;
    const adminComplete = state.setup.steps.every(step => ['ok', 'warn'].includes(step.status));
    const session = { role: isAdmin ? 'admin' : 'sales', sandbox: false, setupComplete: scenario !== 'AdminFirst' || adminComplete };
    const lead = state.leads.find(row => row.id === (query.get('lead') || query.get('id') || body?.leadId || body?.id)) || state.leads[2];
    const chat = () => {
      const teacher = lead.id === 'teacher';
      const messages = teacher ? history : lead.chatFacts?.recent || [];
      return { roles: [owner, admin], customers: [], choices: [], cases: state.cases.filter(item => isAdmin || item.status === 'published'),
        active: { id: lead.id, name: lead.name, owner: lead.owner.name, source: lead.source, stage: lead.stage, nextAt: lead.nextAt,
          bound: messages.length > 0, count: messages.length, lastAt: messages.at(-1)?.at, messages, draftScope: scenario + '-' + lead.id,
          followups: lead.events.filter(item => item.type === 'follow' && !item.revokedAt)
            .map(item => ({ at: item.at, author: item.actor, text: item.text, nextAt: item.nextAt })),
          portraitHistory: teacher ? [portrait] : [], replyHistory: [...state.generatedReplies.filter(item => item.leadId === lead.id), ...(teacher ? [reply] : [])],
          reviewHistory: teacher && isAdmin ? [review] : [], matchedCases: reply.references,
          customerContext: { grade: lead.grade, contactRestriction: lead.contactRestriction, plan: { nextStep: lead.nextStep, nextAt: lead.nextAt },
            dossier: teacher ? Object.fromEntries(Object.values(dossier.fields).map(item => [item.label, { value: item.value }])) : {} } } };
    };
    switch (endpoint) {
      case 'customers': return { ...session, person: { ...person, role: isAdmin ? 'owner' : 'sales', feishuBound: true,
        capabilities: { viewTeam: isAdmin, uploadDaily: !isAdmin } }, peopleAdmin: isAdmin, transcriptionAvailable: false, ...(scenario === 'Detail' && { qualityReview: true }),
        leads: state.leads.map(row => ({ ...row, capabilities: { edit: !isAdmin } })),
        firstResponseToday: isAdmin ? firstResponse : firstResponse.slice(0, 1),
        customerMaster: { configured: true }, pendingClaims: state.claims.length };
      case 'session-info': return session;
      case 'onboarding': return { steps: [{ id: 'feishu', status: 'done', message: '已确认你是公司的人' },
        { id: 'wecom', status: 'verified', message: '已绑定：孙晓（企微）' },
        { id: 'installer', status: scenario !== 'Onboarding' || state.onboardingDone ? 'done' : 'todo',
          action: { label: '下载采集助手', type: 'download', href: '/sales/team-api/collector?download=1' } },
        { id: 'ready', status: scenario !== 'Onboarding' || state.onboardingDone ? 'done' : 'todo' }] };
      case 'collector':
        if (query.has('download')) { state.onboardingDone = true; return { message: '已模拟下载，重新读取开通状态即可完成示例。' }; }
        return { devices: [{ id: 'preview-pc', name: '示例电脑', state: 'ok', status: '正常', color: 'green',
          guide: '采集助手会自动同步', lastSuccessAt: Date.parse(at('10:47')), pairedAt: at('09:00') }] };
      case 'setup': {
        if (!body) return state.setup;
        if (body.action === 'list-groups') return { groups: [{ chatId: 'oc_example', name: '销售首响播报' }] };
        const step = state.setup.steps.find(item => item.id === (body.step || (body.action === 'provision-tables' ? 'tables' : 'notify')));
        if (['save', 'select-group', 'create-group'].includes(body.action)) {
          if (body.version !== step.version) return { error: '配置已变化' };
          step.version++;
        }
        if (body.action === 'save') {
          for (const field of step.fields) if (Object.hasOwn(body.values, field.key)) {
            field.value = field.type === 'secret' ? { set: Boolean(body.values[field.key]) } : body.values[field.key];
          }
        } else if (['select-group', 'create-group'].includes(body.action)) {
          const field = step.fields.find(row => row.key === 'chatId');
          field.value = body.chatId || 'oc_created';
          field.options = [{ value: field.value, label: '销售首响播报' }];
        } else {
          step.status = 'ok';
          for (const check of step.checks) check.status = 'ok';
        }
        return step;
      }
      case 'customer-claims':
        if (body) {
          const ids = body.action === 'attach-bulk' ? body.selections.map(item => item.id) : [body.id];
          state.claims = state.claims.filter(row => !ids.includes(row.id));
          return { attached: ids.length, customerId: body.customerId };
        }
        return { claims: state.claims, backfill: { ready: true, remaining: 0, importing: false },
          ...(isAdmin && { coverage: [{ ownerId: owner.id, name: owner.name, total: 138, bound: 138 - state.claims.length, suggested: 2, none: 1 }] }) };
      case 'first-response': {
        const row = state.leads.find(row => row.id === body.customerId);
        row.firstResponse = { ...first(6, '10:48'), source: 'manual' };
        return { firstResponse: row.firstResponse };
      }
      case 'people': return { people };
      case 'notification-status': return { noContactPermission: [{ memberId: 'preview-yang', code: 84061 }],
        collectionEmployees: [
          { employeeId: owner.id, ownerId: owner.id, name: owner.name, freshness: 'fresh', lastSuccessAt: Date.parse(at('10:47')) },
          { employeeId: colleague.id, ownerId: colleague.id, name: colleague.name, memberId: 'preview-yang', freshness: 'stale' },
          { employeeId: admin.id, ownerId: admin.id, name: admin.name, freshness: 'fresh', lastSuccessAt: Date.parse(at('10:46')) },
        ], notifications: { recent: [{ type: 'first-response-15', label: '首响超时', lead: 'wu', status: 'sent', updated: at('10:05') }] } };
      case 'chat': {
        if (body?.action === 'reply') state.generatedReplies.unshift({
          ...reply, id: 'reply-' + (state.generatedReplies.length + 2), leadId: lead.id,
        });
        if (body?.action === 'case-draft' && body.preview) return { draft: { title: '团队培训方案先核实人数',
          situation: review.summary, actionText: review.strength, lesson: review.approach, tags: '团队, 培训' } };
        if (body?.action === 'case-draft') state.cases.unshift({ id: 'case-preview', title: body.title, outcome: body.outcome,
          situation: body.situation, action: body.actionText, lesson: body.lesson, tags: body.tags.split(','), status: 'draft' });
        if (['case-publish', 'case-withdraw'].includes(body?.action)) {
          const row = state.cases.find(item => item.id === body.caseId);
          if (row) row.status = body.action === 'case-publish' ? 'published' : 'withdrawn';
        }
        if (query.get('view') === 'archive-status') return { readable: true, linkedCustomers: 1, messageCount: history.length };
        if (query.has('candidate')) return { messages: history.slice(0, 3) };
        return chat();
      }
      case 'daily': {
        const view = query.get('view');
        if (view === 'grade-suggestion' || body?.action === 'grade-suggest') return { suggestion: {
          grade: 'A', reason: '预算已批，周五前需要方案', at: portrait.at, evidence: [], missing: [], nextAction: portrait.approach,
        }, messageCount: history.length, followupCount: 1 };
        if (view === 'customer-dossier' || body?.action === 'dossier-edit') return dossier;
        if (view === 'customer-fill-preview') return { id: lead.id, linked: true, changes: [], protected: [] };
        if (view === 'customer-master' || body?.action === 'master-upload') return {
          id: lead.id, name: lead.name, dossier, grade: lead.grade, stage: lead.stage, history: [], syncState: 'synced',
          url: '/preview/customer-receipt', receipt,
        };
        if (body?.action === 'daily-confirm-upload') { state.uploaded = true; return { receipt }; }
        if (['plan', 'follow', 'backfill', 'revoke-backfill', 'queue-status'].includes(body?.action)) {
          if (body.action === 'plan') for (const key of ['grade', 'note', 'contactRestriction', 'nextAt', 'nextStep']) {
            if (Object.hasOwn(body, key)) lead[key] = body[key];
          }
          if (body.action === 'follow' || body.action === 'backfill') lead.events.unshift({
            ...followed, id: 'follow-' + (lead.events.length + 1), at: body.occurredAt ? body.occurredAt + ':00+08:00' : previewTime,
            text: body.note, channel: body.channel,
          });
          if (body.action === 'revoke-backfill') lead.events.find(item => item.id === body.eventId).revokedAt = previewTime;
          if (body.action === 'queue-status') lead.queueStatus = body.queue;
          return { ok: true, lead };
        }
        if (body?.action?.endsWith('-confirm')) {
          const rows = state.reviews[({ communication: 'reviews', appointment: 'appointments', diagnosis: 'diagnoses' })[body.action.split('-')[0]]];
          const item = rows.find(item => item.id === body.id);
          if (item) Object.assign(item, { needsConfirmation: false, source: 'manual', sourceLabel: '人工确认', confirmation: {
            byName: owner.name, decision: body.decision || 'effective', at: previewTime, scheduledAt: body.scheduledAt || item.suggestion?.scheduledAt,
            reason: body.reason,
          } });
          return { ok: true };
        }
        const date = query.get('date') || today;
        const pendingReviews = [['communication', state.reviews.reviews], ['appointment', state.reviews.appointments]]
          .flatMap(([kind, list]) => list.filter(row => row.needsConfirmation).map(row => ({ kind, id: row.id, name: row.name, decision: 'effective' })));
        const totals = { wechatAdded: isAdmin ? 12 : 7, communicationConfirmed: 11, communicationPending: pendingReviews.filter(item => item.kind === 'communication').length,
          appointmentConfirmed: 3, appointmentPending: pendingReviews.filter(item => item.kind === 'appointment').length,
          diagnosisConfirmed: 1, diagnosisPending: 0 };
        return { ...state.reviews, date, today, totals, metrics, availableDates: [today, yesterday],
          firstResponse: isAdmin ? firstResponse : firstResponse.slice(0, 1), receipt: date === yesterday || state.uploaded ? receipt : null,
          rows: (isAdmin ? people : [owner]).map(item => ({ ...totals, ...item, wechatAdded: item.id === owner.id ? 7 : item.id === admin.id ? 5 : 0 })),
          activity: [
            { ...owner, followed: 23, chatFollowed: 21, phoneCustomers: 2, followEvents: 2, hasBusiness: true, dailyStatus: '待确认 2 项', needsConfirmation: 2 },
            ...(isAdmin ? [{ ...colleague, followed: 0, dailyStatus: '未产生业务' },
              { ...admin, followed: 18, chatFollowed: 16, phoneCustomers: 2, followEvents: 2, receipt, dailyStatus: '已上传' }] : []),
          ], activityTotal: { followed: isAdmin ? 41 : 23, chatFollowed: isAdmin ? 37 : 21 },
          pendingReviews, batchVersion: 'batch-v1', pending: [], overdueDaily: [],
          manualTargets: isAdmin ? [] : state.leads.map(({ id, name }) => ({ id, name })) };
      }
      case 'sandbox-log': return { enabled: false, entries: [], next: null };
      case 'ai-shadow': return { mode: 'shadow', stats: {}, daily: { limit: 500, used: 0, paused: false } };
      case 'wecom-connection': return { memberReady: true, contactCount: state.leads.length };
      case 'notify-settings': return { enabled: true, channel: 'feishu', hours: '09:00-21:00', stages: [5, 15, 30], feishuConfigured: true, linkConfigured: true };
      default: return undefined;
    }
  };
}
