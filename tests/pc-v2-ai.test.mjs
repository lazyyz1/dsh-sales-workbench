import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';

// 电脑端 AI 军师：用最小的假 React 检查结构，纯逻辑直接调用。
function load(exportsList, { fetch, onState = () => {} } = {}) {
  let factory;
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + exportsList.join(', ') + ' };');
  assert.notEqual(client, buildClient(), '测试导出点不存在');
  runInNewContext(client, { URL, URLSearchParams, AbortController, AbortSignal, Headers, TextDecoder, setTimeout, clearTimeout, fetch,
    Event, window: { dispatchEvent() {}, location: new URL('http://localhost/'), setTimeout: callback => queueMicrotask(callback),
      [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } } });
  const react = {
    Fragment: 'fragment',
    useState: value => [typeof value === 'function' ? value() : value, onState],
    useEffect() {},
    useRef: () => ({ current: null }),
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  return factory(() => react, { team: true });
}
const render = node => !node || typeof node !== 'object' ? node
  : typeof node.tag === 'function' ? render(node.tag({ ...node.props, children: node.children }))
    : { ...node, children: node.children.map(render) };
const text = node => node == null || node === false || node === true ? '' : typeof node !== 'object' ? String(node) : node.children.map(text).join('');
const component = (tag, props) => render({ tag, props, children: [] });

const lead = { id: 'WECOM-0123456789abcdef01234567', name: '李老师', owner: { id: 'sales', name: '周佳玥' }, source: '企微客户联系',
  queueStatus: 'following', capabilities: { edit: true }, events: [] };
const detailProps = { lead, role: 'sales', agents: [], dailyAgents: [], gradingReady: false };

test('客户详情给本人或代管的可编辑有负责人客户提供 AI 军师入口，无负责人或只读客户不显示', () => {
  const baseCustomer = {
    id: lead.id, name: lead.name, ownerId: 'sales', stage: 'contacting',
    grade: { grade: 'A' }, actionBucket: { bucket: 'P1_DUE', reason: 'follow_due' }, events: [],
  };
  const renderPanel = (customerPatch, detailPatch = {}, props = {}) => {
    const detail = { version: 2, ...detailPatch, customer: { ...baseCustomer, ...customerPatch } };
    let factory;
    const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
      '    if (teamMode) return { SalesPanel, CrmStatusPanel };');
    runInNewContext(client, { URL, URLSearchParams, AbortController, AbortSignal, Headers, TextDecoder, setTimeout, clearTimeout,
      Event, window: { dispatchEvent() {}, location: new URL('http://localhost/'), setTimeout: callback => queueMicrotask(callback),
        [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } } });
    let idx = 0;
    const states = [detail];
    const react = {
      Fragment: 'fragment',
      useState: value => {
        const i = idx++;
        return [i < states.length ? states[i] : (typeof value === 'function' ? value() : value), () => {}];
      },
      useEffect() {},
      useRef: () => ({ current: null }),
      createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
    };
    const { CrmStatusPanel } = factory(() => react, { team: true });
    return text(component(CrmStatusPanel, { id: lead.id, canEdit: true, ...props }));
  };
  assert.match(renderPanel({ ownerId: 'sales' }), /AI 军师/, '本人负责可编辑应显示 AI 军师');
  assert.match(renderPanel({ ownerId: 'colleague', canEdit: true }, { readOnly: false }), /AI 军师/, '代管有负责人客户应显示 AI 军师');
  assert.doesNotMatch(renderPanel({ ownerId: null }), /AI 军师/, '无负责人客户不应显示 AI 军师');
  assert.doesNotMatch(renderPanel({ ownerId: 'sales' }, { readOnly: true }, { canEdit: false }), /AI 军师/, '只读客户不应显示 AI 军师');
});

test('PC · 同一客户、相同版本、已核验的飞书文档才能展示查看入口', () => {
  const { archivePresentation } = load(['archivePresentation']);
  const base = { id:lead.id, canEdit:true, targetConfigured:true, version:'v2' };
  const verifiedAt = '2026-12-13T03:00:00Z';
  const receipt = { id:'receipt', phase:'synced',synced:true,version:'v2',
    document:{version:'v2',verifiedAt},url:'https://docs.feishu.cn/wiki/Abc_123' };
  const view = (sync,patch={},editable=true) => archivePresentation({...base,sync,...patch},lead.id,editable);
  assert.equal(view(receipt).url,receipt.url);
  assert.equal(view(receipt,{},false).url,receipt.url);
  assert.equal(view(null),null);
  assert.equal(view(receipt,{id:'another'}),null);
  for (const patch of [{stale:true},{identityPending:true},{publicationBlock:'请核对目录'},{version:'v1'}])
    assert.notEqual(view(receipt,patch)?.state,'ready');
  for (const patch of [{phase:'partial'},{synced:false},{document:null},{conflict:'人工修改'},
    {document:{version:'v2',verifiedAt:'wrong'}},{document:{version:'v1',verifiedAt}},
    {url:'https://feishu.cn.example.org/wiki/T'},{url:'https://a.feishu.cn/base/xyz'},
    {url:'http://feishu.cn/wiki/test'},{url:'https://user@a.feishu.cn/wiki/T'}])
    assert.notEqual(view({...receipt,...patch})?.state,'ready');
  const paused = {...receipt,phase:'retry',synced:false};
  assert.equal(view(paused).retry,true);
  assert.equal(view(paused,{},false).retry,false);
  assert.equal(view(paused,{canEdit:false}).retry,false);
  assert.equal(view(paused,{stale:true}).retry,false);
  assert.equal(view(paused,{task:{state:'running'}}).retry,false);
  assert.equal(view({...paused,phase:'permission-denied'}).retry,false);
  assert.equal(view({...paused,phase:'permission-denied'},{allowSelfSelectLocation:true}).settings,true);
  assert.equal(view({...paused,phase:'writing-document'}).state,'pending');
});

test('PC · 对话式军师按返回事件更新阶段，未核价和 stale 草稿禁复制与转计划', () => {
  const { coachChatCreateTurn, coachChatReduce, CoachDraftCard } = load([
    'coachChatCreateTurn', 'coachChatReduce', 'CoachDraftCard',
  ]);
  let live = coachChatCreateTurn({ requestJson: { requestId: 'r1', customerId: 'A', generation: 2 }, customerId: 'A', generation: 2 });
  live = coachChatReduce(live, { event: 'status', data: '{"stage":"understanding"}' });
  assert.equal(live.stage, 'understanding', 'status 可早于 meta 到达');
  live = coachChatReduce(live, { event: 'meta', data: '{"conversationId":"c1","requestId":"r1","generation":2,"customerId":"A","knowledgeStatus":"matched","knowledge":[]}' });
  live = coachChatReduce(live, { event: 'status', data: '{"stage":"searching"}' });
  assert.equal(live.stage, 'searching');
  live = coachChatReduce(live, { event: 'status', data: '{"stage":"answering"}' });
  assert.equal(live.stage, 'answering');
  for (const event of [
    { event: 'meta', data: '{"customerId":"B"}' },
    { event: 'meta', data: '{"customerId":null}' },
    { event: 'meta', data: '{"requestId":"r2"}' },
    { event: 'meta', data: '{"generation":9}' },
    { event: 'done', data: '{}' },
    { event: 'meta', data: 'null' },
  ]) {
    assert.equal(coachChatReduce(live, event).error.code, 'AI_OUTPUT_INVALID');
  }
  const renderDraft = (draft, stale = false) => text(component(CoachDraftCard, {
    drafts: [draft], knowledge: [], stale, canCreatePlan: true, onCreatePlan: () => {},
  }));
  const okText = renderDraft({ id: 'd1', text: '核实试用时间' });
  assert.match(okText, /复制/);
  assert.match(okText, /转为计划/);
  const priceText = renderDraft({ id: 'd2', text: '告知费用3980元' });
  assert.match(priceText, /待核价 · 暂停复制/);
  assert.doesNotMatch(priceText, /转为计划/);
  const staleText = renderDraft({ id: 'd3', text: '核实试用时间' }, true);
  assert.match(staleText, /材料已失效 · 不可复制/);
  assert.doesNotMatch(staleText, /转为计划/);
});

test('PC · 缺失日报数字保持未知，不用沟通或通话人次计算转化率', () => {
  const { reportMetrics, ReadCount } = load(['reportMetrics','ReadCount']);
  const rows=reportMetrics({wechatAdded:0,communicationConfirmed:9});
  assert.equal(rows[0][1],'0 位');
  assert.equal(rows[2][1],'—');
  assert.equal(rows[3][1],'—');
  assert.doesNotMatch(JSON.stringify(rows),/转化|%/);
  assert.equal(ReadCount({value:3,total:2}),null);
  assert.equal(ReadCount({value:0,total:0}),null);
  assert.match(text(ReadCount({title:'已传日报',value:1,total:3})),/已传日报1 \/ 3/);
});

test('AI 军师说明只供参考，附件入口区分企微截图与粘贴文本，无客户时仅查知识库', () => {
  const renderWithAttachOpen = props => {
    let factory;
    const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
      '    if (teamMode) return { SalesPanel, CoachChatPanel };');
    runInNewContext(client, { URL, URLSearchParams, AbortController, AbortSignal, Headers, TextDecoder, setTimeout, clearTimeout,
      Event, window: { dispatchEvent() {}, location: new URL('http://localhost/'), setTimeout: callback => queueMicrotask(callback),
        [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } } });
    // CoachChatPanel 状态顺序：messages, conversationId, question, pasted, pasteOpen, attachOpen(idx=5)...
    let idx = 0;
    const react = {
      Fragment: 'fragment',
      useState: value => {
        const i = idx++;
        return [i === 5 ? true : (typeof value === 'function' ? value() : value), () => {}];
      },
      useEffect() {},
      useRef: init => ({ current: init ?? null }),
      createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
    };
    const { CoachChatPanel } = factory(() => react, { team: true });
    return component(CoachChatPanel, props);
  };
  const findNodes = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (pred(node)) out.push(node);
    for (const c of node.children || []) findNodes(c, pred, out);
    return out;
  };
  const wecomTree = renderWithAttachOpen({ customerId: lead.id, card: lead, canShot: true, onAttachScreenshot: () => {} });
  assert.match(text(wecomTree), /不会自动回复客户/);
  const wecomShotBtn = findNodes(wecomTree, n => n.tag === 'button' && /上传聊天截图/.test(text(n)))[0];
  const wecomPasteBtn = findNodes(wecomTree, n => n.tag === 'button' && /粘贴聊天文本/.test(text(n)))[0];
  assert.equal(wecomShotBtn.props.disabled, false);
  assert.equal(wecomPasteBtn.props.disabled, false);

  const otherTree = renderWithAttachOpen({ customerId: 'teacher', card: { ...lead, id: 'teacher' }, canShot: false });
  const otherShotBtn = findNodes(otherTree, n => n.tag === 'button' && /上传聊天截图/.test(text(n)))[0];
  assert.equal(otherShotBtn.props.disabled, true, '非企微客户不可上传聊天截图');
  assert.equal(findNodes(otherTree, n => n.tag === 'button' && /粘贴聊天文本/.test(text(n)))[0].props.disabled, false);

  const generalTree = renderWithAttachOpen({ customerId: null, card: null, canShot: false });
  assert.match(text(generalTree), /仅查知识库，不读取客户资料/);
  const emptyP = findNodes(generalTree, n => n.tag === 'div' && n.props?.className === 'cx-empty')
    .flatMap(box => findNodes(box, n => n.tag === 'p'))[0];
  assert.ok(emptyP, '无客户空白页应有简短引导句');
  assert.ok(Array.from(text(emptyP)).length <= 26, '无客户空白页说明应精简避免宽屏孤字换行: ' + text(emptyP));
  assert.equal(findNodes(generalTree, n => n.tag === 'button' && /上传聊天截图/.test(text(n)))[0].props.disabled, true);
  assert.equal(findNodes(generalTree, n => n.tag === 'button' && /粘贴聊天文本/.test(text(n)))[0].props.disabled, false);
});

test('朋友圈面板和制图已从电脑端产物移除，只保留下线错误提示', () => {
  const client = buildClient();
  assert.doesNotMatch(client, /MomentsPanel|openMomentCard|朋友圈管家|\/moments\//);
  const { v2Messages } = load(['v2Messages']);
  assert.match(v2Messages.MOMENTS_RETIRED, /已下线/);
});

test('对话式军师流按事件归并，answer 替换 delta，心跳和跨块换行不影响，终态后的事件忽略', () => {
  const { v2SseParser, coachChatCreateTurn, coachChatReduce } = load(['v2SseParser', 'coachChatCreateTurn', 'coachChatReduce']);
  let state = coachChatCreateTurn({ requestJson: { requestId: 'req-1', customerId: 'C1', generation: 1 }, customerId: 'C1', generation: 1 });
  const feed = v2SseParser(item => { state = coachChatReduce(state, item); });
  feed(': ping\r\n\r\nevent: status\r');
  feed('\ndata: {"stage":"understanding"}\n\nevent: meta\ndata: {"conversationId":"conv-1","requestId":"req-1","generation":1,"customerId":"C1","knowledgeStatus":"matched","knowledge":[{"ref":"K1","title":"话术库","url":"https://docs.feishu.cn/wiki/k1"}]}\n\n');
  feed('event: delta\ndata: {"text":"片段1"}\n\nevent: delta\ndata: {"text":"片段2"}\n\n');
  assert.equal(state.streamingText, '片段1片段2');
  feed('event: answer\ndata: {"messageId":"m1","text":"完整回答","refs":["K1"],"priceVerification":{"priceUnverified":false,"citations":[]},"drafts":[{"id":"d1","text":"您好","refs":["K1"],"warnings":["请核对语气"]}]}\n\n');
  feed('event: done\ndata: {}\n\nevent: delta\ndata: {"text":"迟到"}\n\n');
  assert.equal(state.status, 'done');
  assert.equal(state.text, '完整回答', 'answer 必须替换 delta 内容');
  assert.equal(state.streamingText, '片段1片段2', '终态后忽略迟到的 delta');
  assert.deepEqual(JSON.parse(JSON.stringify(state.drafts)), [{ id: 'd1', text: '您好', refs: ['K1'], warnings: ['请核对语气'], redline: [] }]);
  let failed = coachChatCreateTurn({ requestJson: { requestId: 'req-2' }, customerId: null, generation: 1 });
  failed = coachChatReduce(failed, { event: 'error', data: '{"code":"AI_QUOTA_EXCEEDED"}' });
  assert.equal(failed.error.message, '今天的 AI 使用次数已用完，明天再试。');
  const badDelta = coachChatReduce(coachChatCreateTurn({ requestJson: { requestId: 'req-3' }, customerId: null, generation: 1 }), { event: 'delta', data: '{"text":123}' });
  assert.equal(badDelta.error.code, 'AI_OUTPUT_INVALID');
});

test('对话式军师请求构建、回车输入法防误发与历史消息转换', () => {
  const { coachChatBuildRequest, coachChatRetryRequest, coachIsEnterSend, coachHistoryToMessages } = load([
    'coachChatBuildRequest', 'coachChatRetryRequest', 'coachIsEnterSend', 'coachHistoryToMessages',
  ]);
  assert.throws(() => coachChatBuildRequest({}), /请输入问题/);
  assert.throws(() => coachChatBuildRequest({ question: '问'.repeat(2001) }), /2000/);
  assert.throws(() => coachChatBuildRequest({ pastedText: '聊'.repeat(6001) }), /6000/);
  assert.equal(coachChatBuildRequest({ question: '问'.repeat(2000), requestId: 'r-ok' }).question.length, 2000);
  // 无客户时绝不能带 batchIds / contextBatchIds
  const noCust = coachChatBuildRequest({ customerId: null, question: '课程大纲', pastedText: '一段材料', batchIds: ['b1'], contextBatchIds: ['b2'], requestId: 'r-gen', generation: 3 });
  assert.deepEqual(JSON.parse(JSON.stringify(noCust)), { requestId: 'r-gen', question: '课程大纲', pastedText: '一段材料', generation: 3 });
  assert.throws(() => coachChatBuildRequest({ customerId: null, batchIds: ['b1'] }), /请输入问题/, '无客户只带批次视为无有效输入');
  // 重试沿用原 requestId
  assert.equal(coachChatRetryRequest({ requestJson: noCust, error: { code: 'STREAM_INCOMPLETE' } }).requestId, 'r-gen');
  assert.equal(coachChatRetryRequest({ requestJson: noCust, error: { code: 'PAGE_LEFT' } }).requestId, 'r-gen');
  assert.notEqual(coachChatRetryRequest({ requestJson: noCust, error: { code: 'IDEMPOTENCY_KEY_REUSED' } }).requestId, 'r-gen');
  // Enter 发送、Shift+Enter 换行、IME 选词 Enter 不发送
  assert.equal(coachIsEnterSend({ key: 'Enter' }, false), true);
  assert.equal(coachIsEnterSend({ key: 'Enter', shiftKey: true }, false), false);
  assert.equal(coachIsEnterSend({ key: 'Enter', isComposing: true }, false), false);
  assert.equal(coachIsEnterSend({ key: 'Enter', nativeEvent: { isComposing: true } }, false), false);
  assert.equal(coachIsEnterSend({ key: 'Enter', keyCode: 229 }, false), false);
  assert.equal(coachIsEnterSend({ key: 'Enter' }, true), false);
  // 历史消息映射保留附件与 stale 标记
  const mapped = JSON.parse(JSON.stringify(coachHistoryToMessages([
    { messageId: 'm1', role: 'user', text: '怎么跟进', attachments: { pastedChars: 80, screenshotCount: 2 }, at: '2026-12-22T02:00:00Z' },
    { messageId: 'm2', role: 'assistant', text: '建议约电话', refs: ['K1'], knowledge: [{ ref: 'K1', title: '手册', url: 'https://docs.feishu.cn/wiki/1' }], drafts: [{ id: 'd1', text: '明天方便沟通吗？' }], stale: true, at: '2026-12-22T02:00:05Z' },
  ])));
  assert.equal(mapped[0].attachments.pastedChars, 80);
  assert.equal(mapped[0].attachments.screenshotCount, 2);
  assert.equal(mapped[1].stale, true);
  assert.equal(mapped[1].drafts[0].text, '明天方便沟通吗？');
});

test('回答安全渲染常用格式、流式半截不闪乱、复制为干净纯文本，回复草稿保持纯文本且去格式符号', async () => {
  const { coachRenderMarkdown, coachMarkdownToPlainText, coachDraftPlainText, CoachDraftCard, CoachAssistantBubble } = load([
    'coachRenderMarkdown', 'coachMarkdownToPlainText', 'coachDraftPlainText', 'CoachDraftCard', 'CoachAssistantBubble',
  ]);
  const findAll = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const x of node) findAll(x, pred, out); return out; }
    if (pred(node)) out.push(node);
    for (const c of node.children || []) findAll(c, pred, out);
    return out;
  };
  const md = [
    '## 核心判断',
    '',
    '客户重点关注 **招生落地** 与 [课程手册](https://docs.feishu.cn/wiki/ok)，忽略 [恶意链接](javascript:alert(1))。',
    '',
    '- 痛点：招生难',
    '- 顾虑：担心学不会',
    '',
    '1. 先发案例',
    '2. 再约 10 分钟电话',
    '',
    '| 方案 | 适合对象 |',
    '| --- | --- |',
    '| 增长营 | 3 校区以上 |',
    '',
    '<img src=x onerror=alert(1)>',
  ].join('\n');
  const nodes = coachRenderMarkdown(md, { streaming: false });
  assert.ok(findAll(nodes, n => n.tag === 'h3').length === 1, '渲染小标题');
  assert.ok(findAll(nodes, n => n.tag === 'strong' && text(n) === '招生落地').length === 1, '渲染加粗');
  assert.ok(findAll(nodes, n => n.tag === 'ul').length === 1 && findAll(nodes, n => n.tag === 'ol').length === 1, '渲染无序和有序列表');
  assert.ok(findAll(nodes, n => n.tag === 'table').length === 1 && findAll(nodes, n => n.tag === 'td').length === 2, '渲染表格');
  const links = findAll(nodes, n => n.tag === 'a');
  assert.equal(links.length, 1, '仅安全链接渲染为 <a>');
  assert.equal(links[0].props.href, 'https://docs.feishu.cn/wiki/ok');
  assert.equal(links[0].props.target, '_blank');
  assert.equal(findAll(nodes, n => n.tag === 'img').length, 0, '原始 HTML 绝不解析为元素');
  assert.doesNotMatch(text({ children: nodes }), /\*\*|\| --- \|/, '不得裸露 Markdown 符号');

  // 流式半截格式不闪乱、不报错
  for (const partial of [
    '建议先**确认',
    '建议先**',
    '建议先*',
    '参考[知识库](https://docs.fei',
    '| 方案 | 说明 |\n|',
    '| 方案 | 说明 |\n| ---',
    '| 方案 | 说明 |\n| --- | --- |\n|',
    '## ',
    '1.',
  ]) {
    const sNodes = coachRenderMarkdown(partial, { streaming: true });
    assert.doesNotMatch(text({ children: sNodes }), /\*\*|\| ---|https:\/\/docs\.fei/, '流式半截不应闪出裸格式: ' + partial);
  }

  // 中文顿号编号「1、步骤」无需空格也可识别，同时不误伤「1、2天」
  const cnList = coachRenderMarkdown('1、先发案例\n2、再约电话\n\n1、2天后再回访，重点是***落地***与~~旧方案~~。', { streaming: false });
  assert.equal(findAll(cnList, n => n.tag === 'ol').length, 1, '识别中文顿号有序列表');
  assert.equal(findAll(cnList, n => n.tag === 'li').length, 2);
  assert.match(text({ children: cnList }), /1、2天后再回访/);
  assert.equal(findAll(cnList, n => n.tag === 'del' && text(n) === '旧方案').length, 1);
  assert.doesNotMatch(text({ children: cnList }), /\*\*\*|~~/);

  // 复制回答得到干净纯文本
  const plainAns = coachMarkdownToPlainText(md);
  assert.doesNotMatch(plainAns, /\*\*|##|\| --- \||javascript:/);
  assert.match(plainAns, /核心判断[\s\S]*招生落地[\s\S]*• 痛点：招生难[\s\S]*1\. 先发案例[\s\S]*方案 \| 适合对象[\s\S]*增长营 \| 3 校区以上/);

  // 回答中被加粗包裹的未核价金额同样必须拦截复制
  const boldPriceBubble = component(CoachAssistantBubble, {
    message: { id: 'a-p', role: 'assistant', status: 'done', text: '本期费用为 **3980**元。', refs: [], knowledge: [], drafts: [] },
  });
  assert.match(text(boldPriceBubble), /待核价 · 暂停复制/);
  assert.doesNotMatch(text(boldPriceBubble), /复制回答/);

  // 回复草稿保持纯文本：不渲染 Markdown 标签，也不残留格式符号
  const dirtyDraft = '### 您好\n- 我这边先把***落地案例***和~~旧资料~~发您，详见[介绍](https://docs.feishu.cn/wiki/ok)。';
  const cleanedDraft = coachDraftPlainText(dirtyDraft);
  assert.equal(cleanedDraft, '您好\n\n我这边先把落地案例和旧资料发您，详见介绍。');
  const draftTree = component(CoachDraftCard, {
    drafts: [{ id: 'd1', text: dirtyDraft }],
    knowledge: [],
    stale: false,
    canCreatePlan: false,
  });
  const draftBody = findAll(draftTree, n => n.props?.className === 'cx-draft-text')[0];
  assert.equal(draftBody.tag, 'p');
  assert.equal(findAll(draftBody, n => ['strong', 'a', 'h3', 'ul', 'table'].includes(n.tag)).length, 0, '草稿正文不渲染富文本标签');
  assert.equal(text(draftBody), cleanedDraft);

  // 点击「复制回答」和草稿「复制」实际写入剪贴板的内容均为干净纯文本
  const copied = [];
  let copyFactory;
  const copySrc = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, CoachAssistantBubble, CoachDraftCard };');
  runInNewContext(copySrc, {
    URL, URLSearchParams, AbortController, AbortSignal, Headers, TextDecoder, setTimeout, clearTimeout,
    navigator: { clipboard: { writeText: async value => { copied.push(value); } } },
    window: { location: new URL('http://localhost/'), [Symbol.for('dsh-sales-inbox.team-view')]: value => { copyFactory = value; } },
  });
  const copyReact = {
    Fragment: 'fragment',
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useEffect() {},
    useRef: () => ({ current: null }),
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  const copyApi = copyFactory(() => copyReact, { team: true });
  const ansBubble = component(copyApi.CoachAssistantBubble, {
    message: { id: 'a-copy', role: 'assistant', status: 'done', text: md, refs: [], knowledge: [], drafts: [] },
  });
  await findAll(ansBubble, n => n.tag === 'button' && /复制回答/.test(text(n)))[0].props.onClick();
  assert.equal(copied[0], plainAns, '复制回答按钮必须复制干净纯文本');
  const draftCard = component(copyApi.CoachDraftCard, {
    drafts: [{ id: 'd-copy', text: dirtyDraft }],
    knowledge: [],
    stale: false,
    canCreatePlan: false,
  });
  await findAll(draftCard, n => n.tag === 'button' && text(n) === '复制')[0].props.onClick();
  assert.equal(copied[1], cleanedDraft, '复制草稿按钮必须复制去格式符号后的纯文本');

  // 全产物确认零 innerHTML / dangerouslySetInnerHTML
  const bundle = buildClient();
  assert.doesNotMatch(bundle, /dangerouslySetInnerHTML|cx-md[\s\S]{0,120}innerHTML/);
});

test('返工 2-1：同一文档多段落引用只显示一个来源且可点开原文，草稿与回答来源完全相同时不重复列出', () => {
  const { CoachCitations, CoachDraftCard, CoachAssistantBubble } = load([
    'CoachCitations', 'CoachDraftCard', 'CoachAssistantBubble',
  ]);
  const findAll = (node, pred, out = []) => {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const x of node) findAll(x, pred, out); return out; }
    if (pred(node)) out.push(node);
    for (const c of node.children || []) findAll(c, pred, out);
    return out;
  };
  const renderTree = node => {
    if (!node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(renderTree);
    if (typeof node.tag === 'function') return renderTree(component(node.tag, node.props));
    return { ...node, children: (node.children || []).map(renderTree) };
  };
  const knowledge = [
    ...Array.from({ length: 7 }, (_, i) => ({
      ref: 'K' + (i + 1),
      title: '产品卖点与产品介绍',
      url: 'https://docs.feishu.cn/wiki/docA#blk' + (i + 1),
    })),
    { ref: 'K8', title: '销售原则', url: 'https://docs.feishu.cn/wiki/docB#blk1' },
    { ref: 'K9', title: '销售原则', url: 'https://docs.feishu.cn/wiki/docB#blk2' },
    { ref: 'K10', title: '内部备忘', url: '' },
    { ref: 'K11', title: '内部备忘', url: '' },
  ];
  const cites = component(CoachCitations, {
    knowledge,
    refs: ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8', 'K9', 'K10', 'K11'],
  });
  const items = findAll(cites, n => n.tag === 'li');
  assert.equal(items.length, 3, '同一文档多段落只显示 1 个来源，不同文档保留各自来源');
  const links = findAll(cites, n => n.tag === 'a');
  assert.equal(links.length, 2, '带安全链接的文档仍可点开原文');
  assert.equal(links[0].props.href, 'https://docs.feishu.cn/wiki/docA#blk1');
  assert.equal(links[0].props.target, '_blank');
  assert.equal(links[1].props.href, 'https://docs.feishu.cn/wiki/docB#blk1');
  assert.equal(text(items[2]), '内部备忘');

  // 草稿与回答引用同一篇文档（哪怕段落编号不同）时不上下重复列出
  const sameBubble = renderTree(component(CoachAssistantBubble, {
    message: {
      id: 'a-same', role: 'assistant', status: 'done',
      text: '按产品卖点回应客户。',
      refs: ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7'],
      knowledge,
      knowledgeStatus: 'matched',
      drafts: [{ id: 'd1', text: '我把课程亮点整理发您参考。', refs: ['K2', 'K6'] }],
    },
  }));
  const sameCiteBlocks = findAll(sameBubble, n => n.props?.className === 'cx-cites');
  assert.equal(sameCiteBlocks.length, 1, '草稿和回答来源完全相同时只列一次');
  assert.equal(findAll(sameCiteBlocks[0], n => n.tag === 'li').length, 1);

  // 草稿引用了不同文档时，草稿与回答各自展示其来源
  const diffBubble = renderTree(component(CoachAssistantBubble, {
    message: {
      id: 'a-diff', role: 'assistant', status: 'done',
      text: '按产品卖点回应客户。',
      refs: ['K1', 'K2'],
      knowledge,
      knowledgeStatus: 'matched',
      drafts: [{ id: 'd1', text: '我们坚持先了解需求再报价。', refs: ['K8', 'K9'] }],
    },
  }));
  const diffCiteBlocks = findAll(diffBubble, n => n.props?.className === 'cx-cites');
  assert.equal(diffCiteBlocks.length, 2, '草稿与回答来源不同时各自展示');
  assert.match(text(diffCiteBlocks[0]), /销售原则/);
  assert.match(text(diffCiteBlocks[1]), /产品卖点与产品介绍/);
  assert.equal(findAll(diffCiteBlocks[0], n => n.tag === 'li').length, 1);
  assert.equal(findAll(diffCiteBlocks[1], n => n.tag === 'li').length, 1);
});

test('返工 2-2：历史对话列表标题统一左对齐，标签在左、日期在右', () => {
  const { coachStyles, CoachHistoryDrawer } = load(['coachStyles', 'CoachHistoryDrawer']);
  const itemRule = coachStyles.match(/\.cx-history-item\s*\{[^}]+\}/)?.[0] || '';
  assert.match(itemRule, /display:\s*flex/, '覆盖按钮默认 inline-flex');
  assert.match(itemRule, /flex-direction:\s*column/);
  assert.match(itemRule, /align-items:\s*stretch/, '覆盖 :where(.sales-visual) button 的 align-items: center，防止短标题居中');
  assert.match(itemRule, /justify-content:\s*flex-start/, '覆盖按钮默认 justify-content: center');
  assert.match(itemRule, /text-align:\s*left/);
  const titleRule = coachStyles.match(/\.cx-history-title\s*\{[^}]+\}/)?.[0] || '';
  assert.match(titleRule, /width:\s*100%/);
  assert.match(titleRule, /text-align:\s*left/);
  const metaRule = coachStyles.match(/\.cx-history-meta\s*\{[^}]+\}/)?.[0] || '';
  assert.match(metaRule, /width:\s*100%/);
  assert.match(metaRule, /justify-content:\s*space-between/);
  const dateRule = coachStyles.match(/\.cx-history-meta small\s*\{[^}]+\}/)?.[0] || '';
  assert.match(dateRule, /margin-left:\s*auto/);
  assert.match(dateRule, /text-align:\s*right/);
  assert.ok(typeof CoachHistoryDrawer === 'function');
});

test('返工 2-4：仅提示知识库未就绪或未查到且无来源时不重复追加无依据提示，有实质内容但无来源仍提示', () => {
  const { CoachAssistantBubble } = load(['CoachAssistantBubble']);
  const render = msg => text(component(CoachAssistantBubble, {
    message: { id: 'a-kb', role: 'assistant', status: 'done', refs: [], knowledge: [], drafts: [], ...msg },
  }));

  // 仅提示知识库未就绪 / 没有查到且无来源、无草稿 → 不重复提示
  for (const sample of [
    { knowledgeStatus: 'unconfigured', text: '当前知识库尚未就绪，请联系管理员配置后再试。' },
    { knowledgeStatus: 'failed', text: '知识库暂不可读，请稍后再试。' },
    { knowledgeStatus: 'no-match', text: '知识库里没有查到相关资料，请换个关键词再试。' },
    { knowledgeStatus: 'no-match', text: '没有查到与该问题相关的记录。' },
  ]) {
    assert.doesNotMatch(render(sample), /暂无已匹配的知识库依据/, '不应重复提示: ' + sample.text);
  }

  // 真正有内容却没有来源 → 仍要提示
  for (const sample of [
    { knowledgeStatus: 'no-match', text: '建议先认同客户对价格的顾虑，再结合校区现状约一次 10 分钟电话。' },
    { knowledgeStatus: 'no-match', text: '知识库里没有查到具体活动，不过可以按下面步骤推进：\n1. 先确认预算\n2. 发本地案例' },
    { knowledgeStatus: 'no-match', text: '知识库里没有查到相关活动，先这样回复客户。', drafts: [{ id: 'd1', text: '您好，我先跟负责人确认一下再回复您。' }] },
  ]) {
    assert.match(render(sample), /暂无已匹配的知识库依据，请核对后使用/, '有实质内容无来源仍须提示: ' + sample.text);
  }

  // partial 状态继续保留部分参考提醒
  assert.match(render({ knowledgeStatus: 'partial', text: '已结合部分课程资料整理建议。' }), /仅参考了部分知识库资料，请核对后使用/);
});

test('截图按电脑端网关上限检查张数、类型和整包大小', () => {
  const { pcShotError } = load(['pcShotError']);
  const file = (size, type = 'image/png') => ({ size, type });
  assert.equal(pcShotError([]), '请选择截图');
  assert.equal(pcShotError(Array.from({ length: 10 }, () => file(1))), '一次最多选 9 张截图');
  assert.equal(pcShotError([file(1, 'image/heic')]), '只支持 JPG、PNG、WebP 截图');
  assert.equal(pcShotError([file(6e6), file(5e6)]), '');
  assert.equal(pcShotError([file(11e6)],true), '');
  assert.match(pcShotError([file(10*1024*1024+1)]), /单张截图不能超过 10 MB/);
  assert.equal(pcShotError(Array.from({length:3},()=>file(10*1024*1024))), '');
  assert.match(pcShotError(Array.from({length:4},()=>file(8*1024*1024))), /30 MB/);
  assert.equal(pcShotError([file(1e6, ''), file(2e6, 'image/jpeg')]), '');
});

test('电脑端先换销售令牌再带 Bearer 调接口，令牌过期时换一张重试一次', async () => {
  const calls = [];
  let issued = 0;
  const fetch = async (url, init = {}) => {
    calls.push({ url, auth: new Headers(init.headers).get('authorization'), method: init.method });
    if (url === '/sales/team-api/pc-mobile-session') {
      issued += 1;
      return Response.json({ token: 'dsh_m_' + String(issued).repeat(43), expiresAt: Date.now() + 7200000 });
    }
    if (issued === 1) return Response.json({ code: 'MOBILE_SESSION_EXPIRED', error: 'x' }, { status: 401 });
    return Response.json({ ok: true });
  };
  const { v2Request } = load(['v2Request'], { fetch });
  assert.deepEqual(JSON.parse(JSON.stringify(await v2Request('/moments/draft', { method: 'POST', json: {} }))), { ok: true });
  assert.deepEqual(calls.map(call => call.url), ['/sales/team-api/pc-mobile-session', '/sales/m-api/moments/draft',
    '/sales/team-api/pc-mobile-session', '/sales/m-api/moments/draft']);
  assert.equal(calls[3].auth, 'Bearer dsh_m_' + '2'.repeat(43));
  await v2Request('/moments/draft', { method: 'POST', json: {} });
  assert.equal(calls.filter(call => call.url.includes('pc-mobile-session')).length, 2, '有效令牌复用，不重复换');
});

test('换令牌失败时给出绑定企微的提示，不重试业务接口', async () => {
  const urls = [];
  const fetch = async url => {
    urls.push(url);
    return Response.json({ code: 'WECOM_BINDING_REQUIRED', error: '请先绑定企业微信工作账号' }, { status: 409 });
  };
  const { v2Request } = load(['v2Request'], { fetch });
  await assert.rejects(v2Request('/moments/draft', { method: 'POST', json: {} }), error =>
    error.code === 'WECOM_BINDING_REQUIRED' && /绑定企业微信/.test(error.message));
  assert.deepEqual(urls, ['/sales/team-api/pc-mobile-session']);
});

test('军师回答带客户原话、下一步和草稿用途名，原话就地展开，材料失效后不再显示', () => {
  const located = [], planned = [], updates=[];
  const { CoachAssistantBubble, coachHistoryToMessages } = load(['CoachAssistantBubble', 'coachHistoryToMessages'], {onState:value=>updates.push(value)});
  const quote = { text: '就是怕老师学不会。', origin: 'chat', evidenceId: 'm1', location: { messageId: 'm1' }, at: '2026-12-20T02:00:00Z' };
  const raw = { messageId: 'a1', role: 'assistant', text: '先打消顾虑。', refs: [], quotes: [quote, { text: 3 }], nextStep: '约他看一节试听课',
    drafts: [{ id: 'D1', label: '先打消顾虑', text: '最担心哪一步？', refs: [] }, { id: 'D2', text: '方便聊聊吗？', refs: [] }] };
  const draw = (more, planData) => component(CoachAssistantBubble, { planData, message: coachHistoryToMessages([{ ...raw, ...more }])[0], customerId: lead.id,
    onLocate: item => located.push(item), onCreatePlan: value => planned.push(value) });
  const button = (node, label) => !node || typeof node !== 'object' ? null
    : node.tag === 'button' && text(node) === label ? node : node.children.map(child => button(child, label)).find(Boolean);
  const tree = draw();
  assert.match(text(tree), /他说过「就是怕老师学不会。」.*先打消顾虑说法 2.*下一步约他看一节试听课/);
  button(tree, '「就是怕老师学不会。」').props.onClick();
  assert.deepEqual(located, [], '留在当前会话');
  assert.deepEqual(updates.slice(-3),[true,0,null], '打开原文并清除上一条的页码和内容');
  button(tree, '加入计划').props.onClick();
  assert.deepEqual(planned, ['约他看一节试听课']);
  assert.match(text(draw({}, { items: [{ id: 'p1', title: '约他看一节试听课', state: 'pending' }] })), /已加入计划/, '重开对话仍认得已建的计划');
  assert.doesNotMatch(text(draw({ stale: true })), /他说过|下一步/);
  assert.doesNotMatch(text(draw({ quotes: undefined, nextStep: undefined })), /他说过|下一步/, '旧服务端没有这些字段时照常显示');
});
