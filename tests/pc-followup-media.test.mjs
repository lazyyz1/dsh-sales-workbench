import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { screenshotCall } from '../sales-inbox/customer-media.mjs';
import { finishDraftCalls, positionRows, callLabel, callDuration, callDraftSlot, openCallEditor } from '../mobile-client/src/call-timeline.js';
import { runInNewContext } from 'node:vm';

// Execute the real handlers, including retained callbacks across rerenders. No browser or network.
const code = ['v2-ai', 'v2-screenshots', 'v2-records'].map(name =>
  readFileSync(new URL('../sales-inbox/client-src/' + name + '.js', import.meta.url), 'utf8')).join('\n') +
  // 截图压缩、切段和电脑端构建一样从手机端拼进来。
  ['image-compress', 'image-slice', 'recording-compress'].map(name => readFileSync(new URL('../mobile-client/src/' + name + '.js', import.meta.url), 'utf8')
    .replace(/^export (?=(?:async )?function )/gm, '')).join('\n');
const flush = () => new Promise(resolve => setImmediate(resolve));
const h = (tag, props, ...children) => ({ tag, props, children: children.flat().filter(Boolean) });
const button = (label, props) => h('button', props, label);
const file = name => new File(['data'], name, { type: name.endsWith('.png') ? 'image/png' : 'audio/mpeg' });
const nodes = node => typeof node === 'object' ? [node, ...node.children.flatMap(nodes)] : [node];
const text = node => nodes(node).filter(item => typeof item === 'string').join(' ');
const click = (tree, label) => nodes(tree).find(node => node?.tag === 'button' && text(node) === label).props.onClick();
// 截图核对是气泡：文字在 ShotBubble 里改，删除按钮只在选中的那条下面出现。
const bubble = tree => nodes(tree).find(node => node?.tag?.name === 'ShotBubble');
const pickRow = (tree, i) => nodes(tree).filter(node => node?.tag === 'li' && node.props.className === 'sales-shot-row')[i].props.onClick();
const removeRow = tree => nodes(tree).find(node => node?.tag === 'button' && text(node) === '删除').props.onClick({ stopPropagation() {} });

function componentHarness(request) {
  const hooks = [];
  let index = 0;
  const api = runInNewContext(code + '\nv2Request = request;\n' +
    '({ CrmAudioUploader, ScreenshotImport, pcAudioExtension, shotDraftRows, shotMappingProblem, shotPayload, evidenceSources, evidenceCoverageNote })', {
    screenshotCall, finishDraftCalls, positionRows, callLabel, callDuration, callDraftSlot, openCallEditor,
    h, Fragment: 'fragment', caption: value => value, button, quietButton: button,
    FormData, URLSearchParams, AbortController, request,
    useRef(current) { return hooks[index++] ??= { current }; },
    useState(initial) {
      const i = index++;
      if (!(i in hooks)) hooks[i] = initial;
      return [hooks[i], next => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next; }];
    },
    useEffect(effect, deps) {
      const i = index++;
      if (hooks[i] && deps.every((d, j) => hooks[i].deps[j] === d)) return;
      hooks[i]?.cleanup?.();
      hooks[i] = { deps, cleanup: effect() };
    },
  });
  return { ...api, draw(name, props) { index = 0; return api[name](props); } };
}

test('PC 录音使用六种真实裸后缀，拒绝空文件、超大文件和未支持格式', () => {
  const { pcAudioExtension } = componentHarness();
  for (const suffix of ['m4a', 'mp3', 'aac', 'ogg', 'wav', 'amr']) {
    assert.equal(pcAudioExtension(file('电话.' + suffix.toUpperCase())), suffix);
  }
  for (const name of ['电话', '电话.wav.exe', '电话.flac']) assert.throws(() => pcAudioExtension(file(name)), /格式/);
  assert.throws(() => pcAudioExtension({ name: '电话.wav', size: 0 }), /为空/);
  assert.throws(() => pcAudioExtension({ name: '电话.wav', size: 300 * 1024 * 1024 + 1 }), /300 MB/);
});

test('录音多选和拖动共用串行队列，失败只重试本条且保留原时间', async () => {
  const first = Promise.withResolvers(), calls = [], receipts = [], triggerAudioRef = {};
  const api = componentHarness(async (url, { body }) => {
    calls.push({ url, name: body.name });
    if (calls.length === 1) return first.promise;
    if (calls.length === 2) throw new Error('模拟网络错误');
    return { recording: { state: 'ready' } };
  });
  const draw = () => api.draw('CrmAudioUploader', { id: 'one', triggerAudioRef, onUploaded: r => receipts.push(r) });
  const picker = nodes(draw()).find(n => n.tag === 'input');
  assert.equal(picker.props.multiple, true);
  picker.props.onChange({ target: { files: [file('甲.WAV'), file('乙.amr')] } });
  triggerAudioRef.current(file('丙.mp3'));
  triggerAudioRef.current([file('不支持.flac')]);
  assert.equal(calls.length, 1);
  first.resolve({ recording: { state: 'queued' } });
  await flush();
  assert.deepEqual(calls.map(item => item.name), ['甲.WAV', '乙.amr', '丙.mp3']);
  assert.match(calls[0].url, /extension=wav&/);
  assert.equal(receipts.length, 2);
  assert.match(text(draw()), /乙.amr · 模拟网络错误/);
  assert.match(text(draw()), /不支持.flac/);
  click(draw(), '重试');
  await flush();
  assert.equal(calls.length, 4);
  assert.equal(calls[3].url, calls[1].url);
  assert.equal(receipts.length, 3);
  assert.doesNotMatch(text(draw()), /模拟网络错误/);
});

test('切换客户中止旧录音和余下队列，迟到响应不更新当前客户', async () => {
  const sent = [], triggerAudioRef = {}, flight = Promise.withResolvers();
  let saved = 0;
  const api = componentHarness((url, { signal }) => { sent.push(signal); return flight.promise; });
  const draw = id => api.draw('CrmAudioUploader', { id, triggerAudioRef, onUploaded() { saved++; } });
  draw('a');
  triggerAudioRef.current([file('甲.wav'), file('乙.wav')]);
  draw('b');
  assert.ok(sent[0].aborted);
  flight.resolve({});
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(saved, 0);
  assert.doesNotMatch(text(draw('b')), /甲\.wav|乙\.wav/);
});

const shots = () => [file('1.png'), file('2.png')];
const messages = [0, 1].map(index => ({ index, imageIndex: index, direction: 'incoming', content: '同一句',
  occurredAt: '2026-12-12T01:02:23.222Z' }));

test('截图防并发覆盖，错客回调失效，旧服务阻止多图删行错配但允许安全保留首行', async () => {
  const triggerUploadRef = {}, calls = [];
  const api = componentHarness(async (url, { json }) => {
    calls.push({ url, json });
    return json ? { insertedCount: 1 } : { pendingBatchId: 'A-1', messages };
  });
  const draw = (id = 'a') => api.draw('ScreenshotImport', { lead: { id }, triggerUploadRef });
  draw();
  const paste = triggerUploadRef.current;
  await Promise.all([paste(shots()), paste(shots())]);
  bubble(draw()).props.onChange('修改中');
  await paste(shots());
  assert.equal(calls.length, 1);
  assert.equal(bubble(draw()).props.value, '修改中');
  pickRow(draw(), 0);
  removeRow(draw());
  assert.match(text(draw()), /原图归属/);
  pickRow(draw(), 1);
  removeRow(draw());
  click(draw(), '保存到聊天记录');
  await flush();
  assert.equal(calls[1].json.messages.length, 1);
  assert.deepEqual({ ...calls[1].json.messages[0] }, { direction: 'incoming', content: '修改中', occurredAt: messages[0].occurredAt });
  await paste(shots());
  draw('b');
  await paste(shots());
  assert.equal(calls.length, 3);
  assert.doesNotMatch(text(draw('b')), /核对识别结果/);
});

test('协议 2 删除第一张同文消息后仍提交第二张原行号，旧版无额外字段', async () => {
  const triggerUploadRef = {};
  let submitted;
  const api = componentHarness(async (url, { json }) => {
    if (json) { submitted = json; return { insertedCount: 1 }; }
    return { pendingBatchId: 'batch', confirmationSchema: 2, messages: messages.map(m => ({ ...m, sourceIndex: m.index + 5 })) };
  });
  const draw = () => api.draw('ScreenshotImport', { lead: { id: 'x' }, triggerUploadRef });
  draw();
  await triggerUploadRef.current(shots());
  pickRow(draw(), 0);
  removeRow(draw());
  click(draw(), '保存到聊天记录');
  await flush();
  assert.equal(submitted.messages.length, 1);
  assert.equal(submitted.confirmationSchema, 2);
  assert.equal(submitted.messages[0].sourceIndex, 6);
  const rows = api.shotDraftRows(messages);
  assert.ok(!('sourceIndex' in api.shotPayload(rows, 1)[0]));
  assert.match(api.shotMappingProblem([rows[0], rows[0]], { confirmationSchema: 2 }), /行号/);
});

test('覆盖状态独立于历史聊天来源', () => {
  const api = componentHarness();
  assert.equal(api.evidenceSources.legacy_collector, '历史聊天');
  assert.doesNotMatch(api.evidenceCoverageNote.covered, /已接入/);
  assert.match(api.evidenceCoverageNote.covered, /可能不完整/);
});
