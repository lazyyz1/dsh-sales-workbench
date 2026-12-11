import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';

// 电脑端 AI 军师与朋友圈文案：用最小的假 React 检查结构，纯逻辑直接调用。
function load(exportsList, { fetch } = {}) {
  let factory;
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + exportsList.join(', ') + ' };');
  assert.notEqual(client, buildClient(), '测试导出点不存在');
  runInNewContext(client, { URL, URLSearchParams, AbortController, AbortSignal, Headers, TextDecoder, setTimeout, clearTimeout, fetch,
    Event, window: { dispatchEvent() {}, location: new URL('http://localhost/'), setTimeout: callback => queueMicrotask(callback),
      [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } } });
  const react = {
    Fragment: 'fragment',
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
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

test('AI 军师说明只供参考，企微客户可以上传截图，其他客户只能粘贴聊天', () => {
  const { CoachPanel } = load(['CoachPanel']);
  const wecom = text(component(CoachPanel, { lead }));
  assert.match(wecom, /不会自动回复客户/);
  assert.match(wecom, /上传聊天截图/);
  assert.match(wecom, /生成建议与草稿/);
  assert.doesNotMatch(text(component(CoachPanel, { lead: { ...lead, id: 'teacher' } })), /上传聊天截图/);
});

test('朋友圈文案 v2 列出四个栏目和风格选项', () => {
  const { MomentsPanel } = load(['MomentsPanel']);
  const view = text(component(MomentsPanel, {}));
  for (const label of ['视频号转发导语', '脱敏客户案例', 'AI+教育干货', '真实工作日常', '自然', '简洁', '生成朋友圈文案']) assert.ok(view.includes(label), label);
});

test('军师流按事件归并，心跳和跨块换行不影响，终态后的事件忽略', () => {
  const { v2SseParser, coachReduce } = load(['v2SseParser', 'coachReduce']);
  let state = { status: 'streaming', meta: null, section: null, text: { diagnosis: '', approach: '' }, drafts: [], error: null };
  const feed = v2SseParser(item => { state = coachReduce(state, item); });
  feed(': ping\r\n\r\nevent: meta\r');
  feed('\ndata: {"knowledgeStatus":"matched","knowledge":[]}\n\nevent: section\ndata: {"name":"diagnosis"}\n\n');
  feed('event: delta\ndata: {"text":"在比价"}\n\nevent: drafts\ndata: {"items":[{"id":1,"text":"您好","refs":["K1"]}]}\n\n');
  feed('event: done\ndata: {}\n\nevent: delta\ndata: {"text":"迟到"}\n\n');
  assert.equal(state.status, 'done');
  assert.equal(state.text.diagnosis, '在比价');
  assert.deepEqual(JSON.parse(JSON.stringify(state.drafts)), [{ id: '1', text: '您好', refs: ['K1'], redline: [] }]);
  let failed = { status: 'streaming', meta: null, section: null, text: { diagnosis: '', approach: '' }, drafts: [], error: null };
  failed = coachReduce(failed, { event: 'error', data: '{"code":"AI_QUOTA_EXCEEDED"}' });
  assert.equal(failed.error.message, '今天的 AI 使用次数已用完，明天再试。');
  assert.equal(coachReduce({ ...failed, status: 'streaming', section: null }, { event: 'delta', data: '{"text":"x"}' }).error.code, 'AI_OUTPUT_INVALID');
});

test('截图按电脑端网关上限检查张数、类型和整包大小', () => {
  const { pcShotError } = load(['pcShotError']);
  const file = (size, type = 'image/png') => ({ size, type });
  assert.equal(pcShotError([]), '请选择截图');
  assert.equal(pcShotError(Array.from({ length: 10 }, () => file(1))), '一次最多选 9 张截图');
  assert.equal(pcShotError([file(1, 'image/heic')]), '只支持 JPG、PNG、WebP 截图');
  assert.match(pcShotError([file(6e6), file(5e6)]), /10 MB/);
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
