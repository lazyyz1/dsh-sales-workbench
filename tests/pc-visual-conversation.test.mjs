import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { screenshotCall } from '../sales-inbox/customer-media.mjs';
import { finishDraftCalls, positionRows, callLabel, callDuration, callDraftSlot, openCallEditor } from '../mobile-client/src/call-timeline.js';
import { runInNewContext } from 'node:vm';

const source = ['progress', 'v2-ai', 'v2-records', 'v2-screenshots', 'visual-workbench', 'visual-conversation'].map(name =>
  readFileSync(new URL('../sales-inbox/client-src/' + name + '.js', import.meta.url), 'utf8')).join('\n') +
  // 截图压缩、切段和电脑端构建一样从手机端拼进来。
  ['image-compress', 'image-slice', 'recording-compress'].map(name => readFileSync(new URL('../mobile-client/src/' + name + '.js', import.meta.url), 'utf8')
    .replace(/^export (?=(?:async )?function )/gm, '')).join('\n');
const h = (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat().filter(Boolean) });
const nodes = row => typeof row === 'object' ? [row, ...row.children.flatMap(nodes)] : [row];
const text = row => nodes(row).filter(item => typeof item === 'string').join(' ');
const by = (row, name) => nodes(row).find(item => item.tag === name || item.tag?.name === name);
const click = (row, label) => nodes(row).find(item => item.tag === 'button' && text(item) === label).props.onClick();
const button = (label, props) => h('button', props, label);
const image = () => new File(['pic'], '客户.png', { type: 'image/png', lastModified: 9 });
const voice = () => new File(['clip'], '电话.WAV', { type: 'audio/wav', lastModified: 10 });
const id = 'WECOM-0123456789abcdef01234567';
const event = files => ({ target: {}, dataTransfer: { files }, clipboardData: { files }, preventDefault() {} });
const flush = () => new Promise(resolve => setImmediate(resolve));
const now = '2026-12-12T01:00:00Z';

// Run the actual components against isolated hooks. Effects live until their dependencies change.
function mount(request = () => assert.fail('unexpected network call')) {
  const listeners = new Map(), instances = new Map();
  let slot, index;
  const api = runInNewContext(source + '\nv2Request = request;\n' +
    '({ VisualConversation, VisualEvidence, VisualAttachment, CrmAudioUploader, ScreenshotImport, visualChronology, visualSource, visualFiles })', {
    screenshotCall, finishDraftCalls, positionRows, callLabel, callDuration, callDraftSlot, openCallEditor,
    h, button, quietButton: button, caption: value => value, Modal: 'dialog', CloseButton: 'close', Fragment: 'fragment',
    visIcon: name => h('svg', { name }), URLSearchParams, FormData, AbortController, request,
    crmToday: input => new Date((input ?? Date.parse(now)) + 28800000).toISOString().slice(0, 10),
    crmClock: new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    window: { addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener: type => listeners.delete(type) },
    document: { querySelector() { return null; } },
    useRef(current) { return slot[index++] ??= { current }; },
    useState(initial) {
      const hooks = slot, pos = index++;
      if (!(pos in hooks)) hooks[pos] = typeof initial === 'function' ? initial() : initial;
      return [hooks[pos], next => { hooks[pos] = typeof next === 'function' ? next(hooks[pos]) : next; }];
    },
    useEffect(effect, deps) {
      const pos = index++;
      if (slot[pos] && deps.every((dep, i) => slot[pos].deps[i] === dep)) return;
      slot[pos]?.cleanup?.();
      slot[pos] = { deps, cleanup: effect() };
    },
  });
  function draw(name, props) {
    index = 0;
    if (!instances.has(name)) instances.set(name, []);
    slot = instances.get(name);
    return api[name](props);
  }
  const props = { id, card: { name: '张老师' }, heading: h('div', { className: 'chatTop' }),
    editable: true, feed: 'chat', setFeed() {}, onSaved() {}, onSubmitNote: async () => {},
    draftStore: { current: new Map() }, shotDrafts: { current: new Map() } };
  function view() {
    const root = draw('VisualConversation', props);
    for (const name of ['CrmAudioUploader', 'ScreenshotImport']) {
      const child = by(root, name);
      if (child) draw(name, child.props);
    }
    return root;
  }
  return { api, props, view, draw, listeners, close() {
    for (const hooks of instances.values()) for (const hook of hooks) hook?.cleanup?.();
    instances.clear();
  } };
}

test('聊天、通话与内部记录按实际时间混排，发言方向和历史来源独立，引用按版本定位', () => {
  const { api, draw } = mount();
  const state = { loaded: true, messages: [
    { id: 'm1', version: 1, direction: 'incoming', occurredAt: now, content: '发我课表', source: 'legacy_collector' },
    { id: 'm2', version: 2, direction: 'outgoing', occurredAt: '2026-12-12T01:03:00Z', content: '好的', source: 'screenshot_vlm', imageUrl: '/secured' },
  ], recordings: [{ recordingId: 'r', duration: 136, occurredAt: '2026-12-12T01:01:00Z', mediaUrl: '/audio' }] };
  const card = { name: '张老师', events: [{ at: '2026-12-12T01:02:00Z', type: 'follow', text: '待发送', source: 'note' }] };
  const rows = api.visualChronology(state, card.events, false);
  assert.deepEqual(Array.from(rows, row => row.key.split(':')[0]), ['message', 'recording', 'note', 'message']);
  assert.deepEqual(Array.from(api.visualChronology(state, card.events, true), row => row.key), ['recording:r', 'message:m2']);
  assert.equal(api.visualSource(rows, { id: 'recording:r:10' }).key, 'recording:r');
  assert.equal(api.visualSource(rows, { id: 'm2', version: 3 }).key, undefined);
  const actions = [];
  const tree = draw('VisualEvidence', { card, state, jump: { id: 'm1', version: 1, quote: '课表' },
    flow: {}, audioUrls: {}, playRecording: rec => actions.push(rec.recordingId), openImage: url => actions.push(url) });
  assert.equal(text(by(tree, 'mark')), '课表');
  assert.match(text(tree), /张老师.*09:00.*历史聊天.*通话录音.*09:01.*02:16.*内部记录.*待发送.*我.*好的/);
  assert.doesNotMatch(text(tree), /波形|转写摘录|已接入/);
  click(tree, '播放录音');
  click(tree, '截图识别');
  assert.deepEqual(actions, ['r', '/secured']);
});

test('中栏使用客户简称。没有原图时保留来源图标且不可点击，进度刻度只跟随播放器', () => {
  const { draw, props, view } = mount();
  props.card.name = '张校长 · 启航教育';
  assert.match(text(view()), /张校长/);
  assert.doesNotMatch(text(view()), /启航教育/);
  const state = { loaded: true, messages: [
    { id: 'no-preview', occurredAt: now, direction: 'incoming', content: '明天联系', source: 'screenshot_vlm' },
  ], recordings: [{ recordingId: 'r1', occurredAt: now, duration: 136, mediaUrl: '/media' }] };
  const tree = draw('VisualEvidence', { card: props.card, flow: {}, state, audioUrls: { r1: { url: 'blob:clip' } } });
  assert.match(text(tree), /张校长.*截图识别/);
  assert.doesNotMatch(text(tree), /启航教育|查看原图|转写摘录/);
  const label = nodes(tree).find(node => node.props?.className === 'txt v-origin');
  assert.equal(label.tag, 'span');
  assert.equal(label.props.onClick, undefined);
  assert.equal(by(label, 'svg').props.name, 'photo');
  const track = nodes(tree).find(node => node.props?.role === 'progressbar');
  assert.equal(track.props['aria-valuenow'], 0);
  assert.equal(track.children.length, 0);
  const propsUpdated = {};
  const indicator = { setAttribute: (name, value) => { propsUpdated[name] = value; },
    style: { setProperty: (name, value) => { propsUpdated[name] = value; } } };
  by(tree, 'audio').props.onTimeUpdate({ currentTarget: {
    currentTime: 34, duration: 136, closest: () => ({ querySelector: () => indicator }),
  } });
  assert.deepEqual(propsUpdated, { '--played': '25%', 'aria-valuenow': '25' });
});

test('暂存附件校验真实限制，重复跳过，异常单件不影响可用附件', () => {
  const { api } = mount();
  const batch = api.visualFiles([], [image(), voice(), image(), new File(['x'], 'wrong.flac')], true);
  assert.equal(batch.files.length, 2);
  assert.match(batch.warning, /已在草稿.*wrong.flac/);
  assert.equal(api.visualFiles([], [image()], false).files.length, 0);
  const pics = Array.from({ length: 10 }, (_, i) => new File(['x'], i + '.png'));
  assert.equal(api.visualFiles([], pics, true).files.length, 9);
});

test('拖放、粘贴仅暂存，切客隔离草稿。提交后截图仍要人工确认，录音单独入档', () => submitMixedDraft(id));
test('手动客资混合提交速记、截图和录音，上传与确认均使用原手动编号', () =>
  submitMixedDraft('MANUAL-0123456789abcdef01234567', { quickNote: true, uploadScreenshot: true, confirmScreenshot: true, uploadRecording: true }));

async function submitMixedDraft(id, actions) {
  const calls = [], saved = [], notes = [];
  let confirmed;
  const { view, props, listeners, close, draw } = mount(async (url, { json }) => {
    calls.push(url);
    if (url.split('?')[0].endsWith('/screenshots')) return { pendingBatchId: 'batch', messages: [
      { index: 0, imageIndex: 0, content: '联系我', occurredAt: now, direction: 'incoming' }] };
    if (url.endsWith('/confirm')) { assert.equal(json.pendingBatchId, 'batch'); confirmed = json; return { insertedCount: 1 }; }
    return { recording: { state: 'queued' } };
  });
  props.id = id;
  props.actions = actions;
  props.onSaved = type => saved.push(type);
  props.onSubmitNote = async text => notes.push(text);
  const first = view();
  assert.equal(first.props.className, 'chat col');
  for (const cls of ['chatTop', 'scroll v-flow', 'inputArea', 'attRow', 'box', 'composeFoot']) {
    assert.ok(nodes(first).some(item => item.props?.className === cls), cls);
  }
  by(first, 'textarea').props.onChange({ target: { value: '跟进课表' } });
  listeners.get('paste')(event([image()]));
  first.props.onDrop(event([voice()]));
  assert.equal(props.draftStore.current.get(id).files.length, 2);
  assert.deepEqual(calls, []);
  close();
  props.id = 'WECOM-123456789abcdef012345678';
  assert.equal(by(view(), 'textarea').props.value, '');
  assert.equal(by(view(), 'VisualAttachment'), undefined);
  close();
  props.id = id;
  assert.equal(by(view(), 'textarea').props.value, '跟进课表');
  click(view(), '记录跟进');
  await flush();
  assert.deepEqual(notes, ['跟进课表']);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(path => path.startsWith('/customers/' + id + '/')));
  assert.ok(calls.some(path=>path.includes('/recordings?') && !path.includes('occurredAt=')),
    '未填实际通话时间时让服务端按接收时间入档，避免客户端时钟偏快而被拒绝');
  assert.deepEqual(saved, ['audio']);
  assert.ok(props.shotDrafts.current.has(id));
  const shotProps = by(view(), 'ScreenshotImport').props;
  const painBox = nodes(draw('ScreenshotImport', shotProps)).find(item => item.tag === 'input' && item.props.type === 'checkbox');
  assert.equal(painBox.props.checked, false);
  painBox.props.onChange({ target: { checked: true } });
  const editor = draw('ScreenshotImport', shotProps);
  assert.match(text(editor), /挖出了客户痛点/);
  click(editor, '保存到聊天记录');
  await flush();
  assert.equal(confirmed.painPoint, true, '勾选「挖出痛点」随确认提交，计入有效沟通');
  assert.deepEqual(saved, ['audio', 'shot']);
  assert.equal(calls.length, 3);
  assert.ok(calls[2].startsWith('/customers/' + id + '/'));
  assert.ok(!props.shotDrafts.current.has(id));
  assert.ok(!props.draftStore.current.has(id));
}

test('速记失败保留原稿，单条重试不重复保存文字，使用原录音时间', async () => {
  const calls = [];
  let count = 0;
  const { view, props } = mount(async url => {
    calls.push(url);
    if (calls.length === 1) throw new Error('录音网络失败');
    return { recording: { state: 'ready' } };
  });
  props.onSubmitNote = async () => { if (++count === 1) throw new Error('速记版本冲突'); };
  const root = view();
  by(root, 'textarea').props.onChange({ target: { value: '核实时间' } });
  root.props.onDrop(event([voice()]));
  click(view(), '记录跟进');
  await flush();
  assert.equal(calls.length, 0);
  assert.equal(by(view(), 'textarea').props.value, '核实时间');
  assert.match(text(view()), /速记版本冲突/);
  click(view(), '记录跟进');
  await flush();
  assert.equal(by(view(), 'textarea').props.value, '');
  assert.match(text(view()), /录音网络失败/);
  by(view(), 'VisualAttachment').props.retry();
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[0], calls[1]);
  assert.equal(count, 2);
  assert.equal(by(view(), 'VisualAttachment'), undefined);
});

test('只读无输入，弹窗粘贴不落后台，中文输入法确认键不触发保存', async () => {
  const { view, props, listeners, close } = mount();
  let notes = 0;
  props.onSubmitNote = async () => { notes++; };
  const root = view();
  listeners.get('paste')({ ...event([image()]), target: { closest: () => true } });
  assert.equal(by(view(), 'VisualAttachment'), undefined);
  by(root, 'textarea').props.onChange({ target: { value: '还没写完' } });
  by(view(), 'textarea').props.onKeyDown({ key: 'Enter', ctrlKey: true, nativeEvent: { isComposing: true } });
  await flush();
  assert.equal(notes, 0);
  close();
  props.editable = false;
  const read = view();
  assert.match(text(read), /只读视角/);
  assert.equal(listeners.has('paste'), false);
  assert.equal(by(read, 'textarea'), undefined);
  assert.equal(by(read, 'ScreenshotImport'), undefined);
  assert.equal(by(read, 'CrmAudioUploader'), undefined);
  assert.ok(!props.draftStore.current.has(id));
});

test('录音可填实际时间，上传时离开会中止请求，回来核对后按原时间重试', async () => {
  const waiting = Promise.withResolvers();
  const requests = [], saved = [];
  const { props, view, close } = mount((path, { signal }) => {
    requests.push({ path, signal });
    return requests.length === 1 ? waiting.promise : Promise.resolve({ recording: { state: 'queued' } });
  });
  props.onSaved = type => saved.push(type);
  view().props.onDrop(event([voice()]));
  by(view(), 'VisualAttachment').props.open();
  by(view(), 'VisualFilePreview').props.setTime('2025-11-03T12:02');
  by(view(), 'VisualFilePreview').props.close();
  click(view(), '记录跟进');
  const path = requests[0].path;
  assert.equal(new URL(path, 'http://localhost').searchParams.get('occurredAt'), new Date('2025-11-03T12:02').toISOString());
  close();
  assert.equal(requests[0].signal.aborted, true);
  waiting.resolve({ recording: { state: 'queued' } });
  await flush();
  assert.deepEqual(saved, []);
  assert.match(text(view()), /上次上传结果未知/);
  assert.equal(requests.length, 1);
  by(view(), 'VisualAttachment').props.retry();
  await flush();
  assert.equal(requests[1].path, path);
  assert.deepEqual(saved, ['audio']);
});

test('截图草稿稍后核对可还原，待核对批次不能被另一批覆盖', async () => {
  const requests = [];
  const { props, view, close, draw } = mount(async path => {
    requests.push(path);
    return { pendingBatchId: 'first', messages: [{ index: 0, imageIndex: 0, direction: 'unknown', occurredAt: now, content: '确认排期' }] };
  });
  view().props.onDrop(event([image()]));
  click(view(), '记录跟进');
  await flush();
  const review = () => draw('ScreenshotImport', by(view(), 'ScreenshotImport').props);
  assert.match(text(review()), /谁说的/);
  click(review(), '保存到聊天记录');
  assert.equal(requests.length, 1);
  click(review(), '稍后核对');
  close();
  view();
  assert.match(text(review()), /继续核对/);
  view().props.onDrop(event([image()]));
  click(view(), '记录跟进');
  await flush();
  assert.equal(requests.length, 1);
  assert.equal(props.shotDrafts.current.get(id).draft.pendingBatchId, 'first');
  assert.match(text(view()), /先核对上一批/);
});
