import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { parseWavHeader, salesVoicePath, VOICE_INPUT_MAX_BYTES } from '../sales-inbox/modules/voice-input/index.mjs';
import { appendVoiceText, encodeVoiceWav } from '../mobile-client/src/voice/recording-logic.js';
import { createApi } from '../mobile-client/src/api.js';
import { createCoachChat } from '../mobile-client/src/pages/coach-chat.js';
import { coachStandalonePage } from '../mobile-client/src/pages/coach-page.js';
import { sidebarPage } from '../mobile-client/src/pages/sidebar.js';
import { pc } from './fixtures/pc-component.mjs';
import { setupRichDom } from './fixtures/mobile-dom.mjs';

const path = '/coach/voice-transcribe';
const success = () => Response.json({ schemaVersion: 1, text: '怎么跟进？' });
const failure = (status, code) => Response.json({ code }, { status });
const bytes = async blob => Buffer.from(await blob.arrayBuffer());

test('真实后端解析 44.1/48 kHz 重采样、PCM 饱和、RIFF 长度及 60 秒硬上限', async () => {
  for (const rate of [44100, 48000, 16000]) {
    const samples = new Float32Array(rate).fill(-2);
    samples.fill(2, rate / 2);
    const wav = encodeVoiceWav(samples, rate);
    assert.equal(wav.type, 'audio/wav');
    const buffer = await bytes(wav);
    assert.deepEqual(parseWavHeader(buffer), {
      audioFormat: 1, numChannels: 1, sampleRate: 16000, bitsPerSample: 16, durationSec: 1, dataSize: 32000,
    });
    assert.equal(buffer.readInt16LE(44), -32768);
    assert.equal(buffer.readInt16LE(buffer.length - 2), 32767);
  }
  const full = encodeVoiceWav(new Float32Array(48000 * 61), 48000);
  assert.equal(parseWavHeader(await bytes(full)).durationSec, 60);
  assert.ok(full.size < 2 ** 21 && full.size <= VOICE_INPUT_MAX_BYTES);
  assert.deepEqual(appendVoiceText('好'.repeat(1999), '🙂继续', 2000), { value: '好'.repeat(1999) + '🙂', truncated: true });
  assert.equal(appendVoiceText('原稿', '，继续', 2000).value, '原稿，继续');
});

// 只模拟浏览器设备与 HTTP 对端，调用真实构建入口、组件、鉴权和编码器。
function audioDevice() {
  const tracks = [new EventTarget(), new EventTarget()];
  let stopped = 0, closed = 0, processor;
  for (const track of tracks) track.stop = () => { stopped++; };
  const stream = { getTracks: () => tracks };
  const mediaDevices = { getUserMedia: async opts => {
    assert.equal(opts.audio, true);
    return stream;
  } };
  class AudioContext {
    sampleRate = 48000;
    state = 'suspended';
    async resume() { this.state = 'running'; }
    createMediaStreamSource(input) {
      assert.equal(input, stream);
      return { connect() {}, disconnect() {} };
    }
    createScriptProcessor(size, channels) {
      assert.equal(channels, 1);
      processor = { connect() {}, disconnect() {} };
      return processor;
    }
    async close() { closed++; }
  }
  return {
    browser: { AudioContext, Blob, navigator: { mediaDevices }, isSecureContext: true },
    mediaDevices, stream, tracks,
    speak() {
      assert.ok(processor?.onaudioprocess, '已连接麦克风');
      processor.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(12000).fill(.25) } });
    },
    released(count = 1) {
      assert.equal(stopped, count * tracks.length);
      assert.equal(closed, count);
      assert.ok(!processor?.onaudioprocess);
    },
  };
}

function nodes(tree) {
  return tree && typeof tree === 'object' ? [tree, ...tree.children.flatMap(nodes)] : [];
}
function desktop(t, respond = success, initial = {}, audio = audioDevice()) {
  const uploads = [];
  const f = pc(['CoachChatPanel', 'v2ResetSession'], (url, json, calls, init) => {
    if (url === path) { uploads.push(init); return respond(init); }
    return Response.json({ items: [] });
  }, () => ({ sessionKind: 'sales_pc' }), audio.browser);
  let props = { employeeId: 'P-voice', ...initial };
  const draw = changes => {
    props = { ...props, ...changes };
    return f.draw('CoachChatPanel', props);
  };
  const get = cls => nodes(draw()).find(n => n.props.className === cls)?.props;
  const mic = () => get('cx-voice-btn');
  const input = () => get('cx-input');
  const click = async () => {
    const button = mic();
    assert.equal(button.disabled, false);
    button.onClick();
    await settle();
  };
  const start = async () => {
    await click();
    assert.equal(mic()['aria-label'], '停止录音');
    assert.match(get('cx-voice-status').role, /status/);
    audio.speak();
  };
  draw();
  t.after(() => f.dispose());
  return { ...f, draw, mic, input, click, start, uploads, audio, get };
}

for (const customerId of [null, 'c1']) {
  test('电脑' + (customerId ? '聊单' : '知识库') + '只提交一次 WAV，识别期间手写内容不丢，回填后聚焦且不发送', async t => {
    const pending = Promise.withResolvers();
    const d = desktop(t, () => pending.promise, { customerId, card: customerId && { id: customerId } });
    assert.equal(d.mic()['aria-label'], '语音输入');
    assert.equal(d.mic().type, 'button');
    await d.start();
    d.mic().onClick();
    d.audio.released();
    await settle();
    assert.equal(d.mic().disabled, true);
    assert.equal(d.uploads.length, 1);
    const [request] = d.uploads;
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.get('content-type'), 'audio/wav');
    assert.equal(request.headers.get('X-Sales-Employee-Id'), 'P-voice');
    assert.match(request.headers.get('Authorization'), /^Bearer dsh_m_/);
    assert.notEqual(request.credentials, 'omit');
    assert.equal(parseWavHeader(await bytes(request.body)).durationSec, .25);
    let focused = false;
    d.input().onChange({ target: { value: '已有草稿' } });
    d.input().ref.current = { focus: () => { focused = true; } };
    pending.resolve(success());
    await settle();
    assert.equal(d.input().value, '已有草稿 怎么跟进？');
    assert.ok(focused);
    assert.ok(!d.calls.some(c => c.path === '/coach/chat'));
  });
}

const switches = {
  取消: d => d.get('txt cx-voice-cancel').onClick(),
  切专区: d => d.draw({ customerId: null, card: null }),
  切客: d => d.draw({ customerId: 'c2', card: { id: 'c2' } }),
  新对话: d => d.draw({ resetNonce: 1 }),
  撤权: d => d.api.v2ResetSession(),
  勿扰: d => d.draw({ card: { contactRestricted: true } }),
  卸载: d => d.dispose(),
};
for (const [name, change] of Object.entries(switches)) {
  test('电脑' + name + '同步停录，识别中止，迟到成功不写入', async t => {
    for (const stop of [false, true]) {
      const pending = Promise.withResolvers();
      const d = desktop(t, () => pending.promise, { customerId: 'c1', card: { id: 'c1' } });
      await d.start();
      if (stop) await d.click();
      change(d);
      d.audio.released();
      assert.equal(d.uploads.length, stop ? 1 : 0);
      if (stop) assert.ok(d.uploads[0].signal.aborted);
      pending.resolve(success());
      await settle();
      assert.equal(d.state()[0][2], '');
      assert.ok(!d.calls.some(c => c.path === '/coach/chat'));
    }
  });
}

test('电脑只读、勿扰、流式回答禁用麦克风', async t => {
  const d = desktop(t);
  for (const card of [{ readOnly: true }, { canEdit: false }, { contactRestricted: true }]) {
    d.draw({ card });
    assert.equal(d.mic().disabled, true);
  }
  d.draw({ card: null });
  d.input().onChange({ target: { value: '手动发送' } });
  nodes(d.draw()).find(n => n.tag === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(d.mic().disabled, true);
  await settle();
});

test('电脑语音授权过期不重发，已取消的迟到撤权不能中止新录音', async t => {
  const pending = Promise.withResolvers();
  let attempt = 0;
  const d = desktop(t, () => ++attempt === 1 ? pending.promise : failure(401, 'MOBILE_SESSION_EXPIRED'));
  await d.start();
  await d.click();
  d.get('txt cx-voice-cancel').onClick();
  await d.start();
  pending.resolve(failure(403, 'MOBILE_SALES_REVOKED'));
  await settle();
  assert.equal(d.mic()['aria-label'], '停止录音');
  await d.click();
  d.audio.released(2);
  assert.equal(attempt, 2);
  assert.equal(d.input().value, '');
  assert.ok(!d.calls.some(c => c.path === '/coach/chat'));
});

function mobile(t, respond = success, options = {}) {
  const { win } = setupRichDom(t);
  const audio = audioDevice();
  Object.assign(win, audio.browser);
  const page = new AbortController(), drafts = new Map(), calls = [], streams = [], invalid = [];
  let token = 'test-mobile';
  const request = createApi({
    session: { read: () => ({ token }), clear: () => { token = null; } },
    onInvalidSession(error) { invalid.push(error); page.abort(); },
    fetchImpl(url, init) {
      calls.push({ url, ...init });
      return url === salesVoicePath ? respond(init) : Response.json({ items: [] });
    },
  });
  const chat = createCoachChat({
    request, signal: page.signal, currentToken: () => token,
    draftStore: drafts, draftKey: 'key', openStream: async url => { streams.push(url); }, ...options,
  });
  t.after(() => page.abort());
  const get = cls => chat.root.querySelector('.mc-' + cls);
  const mic = get('voice-btn'), input = get('input'), send = get('send-btn');
  const start = async () => {
    mic.click();
    await settle();
    assert.equal(mic.getAttribute('aria-label'), '停止录音');
    assert.match(get('voice-bar').textContent, /录音中 00:00 \/ 60s/);
    assert.equal(send.disabled, true);
    audio.speak();
  };
  return { audio, win, chat, page, drafts, request, calls, streams, invalid, get, mic, input, send, start };
}

test('手机 H5 语音回填、恢复草稿、调整高度和发送按钮，FormData 保留浏览器边界', async t => {
  const pending = Promise.withResolvers();
  const m = mobile(t, () => pending.promise);
  const { input, mic, send } = m;
  assert.deepEqual(m.get('composer-row').children, [input, mic, send]);
  assert.equal(mic.getAttribute('aria-label'), '语音输入');
  assert.equal(mic.type, 'button');
  assert.ok(send.disabled);
  let focused = false;
  input.focus = () => { focused = true; };
  await m.start();
  mic.click();
  m.audio.released();
  assert.match(m.get('voice-bar').textContent, /识别中…/);
  const req = m.calls.find(c => c.url === salesVoicePath);
  assert.equal(req.method, 'POST');
  assert.equal(req.headers.get('Authorization'), 'Bearer test-mobile');
  assert.equal(req.headers.get('content-type'), 'audio/wav');
  assert.equal(parseWavHeader(await bytes(req.body)).durationSec, .25);
  pending.resolve(success());
  await settle();
  assert.equal(input.value, '怎么跟进？');
  assert.equal(m.drafts.get('key').question, input.value);
  assert.equal(input.style.height, '132px');
  assert.ok(focused && !send.disabled && m.get('voice-bar').hidden);
  await m.chat.triggerAutoScreenshot({ coachEligible: true, insertedCount: 1, batchId: 'batch' });
  assert.deepEqual(m.streams, []);
  assert.ok(!m.calls.some(c => c.url.endsWith('/coach/chat')));
  const body = new FormData();
  await m.request('/example', { method: 'POST', body });
  assert.equal(m.calls.at(-1).body, body);
  assert.ok(!m.calls.at(-1).headers.has('content-type'));
});

test('企微侧栏核实当前联系人、拼接原稿，切客时不接受旧识别结果', async t => {
  const { win } = setupRichDom(t);
  const audio = audioDevice();
  Object.assign(win, audio.browser);
  const page = new AbortController(), drafts = new Map(), streams = [];
  t.after(() => page.abort());
  const pending = Promise.withResolvers();
  let view, contact = 'ext', uploads = 0;
  sidebarPage({
    signal: page.signal, currentToken: () => 'test', customerId: 'c1', coachDrafts: drafts,
    boundBridge: { externalId: 'ext', readCurrentContact: async () => contact },
    show: node => { view = node; }, openStream: async url => { streams.push(url); },
    request: async (url, opts) => {
      if (url === path) {
        assert.equal(opts.contentType, 'audio/wav');
        return ++uploads === 1 ? { text: '如何回访' } : pending.promise;
      }
      if (url === '/customers/c1') return { customer: { id: 'c1', canEdit: true, name: '客户甲' }, canEdit: true };
      return { items: [], canEdit: true };
    },
  });
  await settle();
  const mic = view.querySelector('.mc-voice-btn'), input = view.querySelector('.mc-input');
  input.value = '原稿';
  input.dispatchEvent(new Event('input'));
  for (let i = 1; i <= 2; i++) {
    mic.click();
    await settle();
    audio.speak();
    mic.click();
    audio.released(i);
    await settle();
    assert.equal(uploads, i);
    assert.equal(input.value, '原稿 如何回访');
  }
  contact = 'other';
  pending.resolve({ text: '迟到' });
  await settle();
  assert.equal(drafts.get('c1').question, '原稿 如何回访');
  assert.deepEqual(streams, []);
});

for (const [name, change] of Object.entries({
  离页: m => m.page.abort(), 撤权: m => m.chat.syncRestriction(true), 新会话: m => m.chat.startNewChat(),
  取消: m => m.get('voice-cancel').click(),
})) {
  test('手机' + name + '立即释放设备、终止请求且丢弃迟到文本', async t => {
    const pending = Promise.withResolvers();
    const m = mobile(t, () => pending.promise);
    await m.start();
    m.mic.click();
    const req = m.calls.find(c => c.url === salesVoicePath);
    change(m);
    m.audio.released();
    assert.equal(req.signal.aborted, true);
    pending.resolve(success());
    await settle();
    assert.equal(m.input.value, '');
    assert.equal(m.drafts.size, 0);
    assert.deepEqual(m.streams, []);
    const second = mobile(t);
    await second.start();
    change(second);
    second.audio.released();
    assert.ok(!second.calls.some(c => c.url === salesVoicePath));
  });
}

for (const [status, code] of [[401, 'UNAUTHORIZED'], [403, 'MOBILE_SALES_REVOKED']]) {
  test('语音接口 ' + status + ' 走手机原会话失效流程', async t => {
    const m = mobile(t, () => failure(status, code));
    await m.start();
    m.mic.click();
    await settle();
    assert.equal(m.invalid.length, 1);
    assert.equal(m.invalid[0].code, code);
    assert.ok(m.page.signal.aborted);
    m.audio.released();
    assert.deepEqual(m.streams, []);
  });
}

test('H5 从知识库切换聊单专区时中止设备', async t => {
  const { win } = setupRichDom(t);
  const audio = audioDevice();
  Object.assign(win, audio.browser);
  const page = new AbortController();
  t.after(() => page.abort());
  let view;
  coachStandalonePage({ signal: page.signal, currentToken: () => 'test', request: async () => ({ items: [] }),
    show: node => { view = node; } });
  view.querySelector('.mc-voice-btn').click();
  await settle();
  audio.speak();
  view.all().find(n => n.tag === 'button' && n.textContent.includes('聊单回复助手')).click();
  audio.released();
});

test('手机满 60 秒自动停止一次并转写；不自动发送', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'] });
  const m = mobile(t);
  await m.start();
  t.mock.timers.tick(8000);
  assert.match(m.get('voice-bar').textContent, /00:08/);
  t.mock.timers.tick(52000);
  m.audio.released();
  await settle();
  assert.equal(m.calls.filter(c => c.url === salesVoicePath).length, 1);
  assert.equal(m.input.value, '怎么跟进？');
  assert.deepEqual(m.streams, []);
});

test('WebKit 音频启动挂起时及时释放音轨，恢复打字', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const m = mobile(t);
  m.win.webkitAudioContext = class extends m.win.AudioContext {
    resume() { return new Promise(() => {}); }
  };
  m.win.AudioContext = undefined;
  m.mic.click();
  await settle();
  t.mock.timers.tick(10000);
  m.audio.released();
  assert.match(m.chat.root.textContent, /麦克风启动超时/);
  assert.ok(!m.input.disabled && !m.mic.disabled);
  assert.ok(!m.calls.some(c => c.url === salesVoicePath));
});

test('手机切换会话后不回填，未确认企微联系人不写入草稿', async t => {
  const pending = Promise.withResolvers();
  let token = 'test-mobile';
  const m = mobile(t, () => pending.promise, { currentToken: () => token });
  await m.start();
  m.mic.click();
  token = 'different';
  pending.resolve(success());
  await settle();
  assert.equal(m.input.value, '');
  assert.equal(m.drafts.size, 0);
  const sidebar = mobile(t, success, { verifyContact: async () => false });
  await sidebar.start();
  sidebar.mic.click();
  await settle();
  assert.match(sidebar.chat.root.textContent, /未确认当前客户/);
  assert.equal(sidebar.drafts.size, 0);
  assert.equal(sidebar.input.value, '');
});

test('取消后才收到权限，迟到设备也必须关闭；音轨异常断开不上传', async t => {
  const m = mobile(t);
  const pending = Promise.withResolvers();
  m.audio.mediaDevices.getUserMedia = () => pending.promise;
  m.mic.click();
  m.get('voice-cancel').click();
  pending.resolve(m.audio.stream);
  await settle();
  m.audio.released();
  await m.start();
  m.audio.tracks[0].dispatchEvent(new Event('ended'));
  m.audio.released(2);
  assert.match(m.chat.root.textContent, /麦克风已断开/);
  assert.ok(!m.calls.some(c => c.url === salesVoicePath));
});

for (const [status, code, hint] of [
  [422, 'VOICE_EMPTY', /没有听清/], [503, 'VOICE_UNAVAILABLE', /语音输入暂不可用/],
  [503, 'VOICE_ASR_UNAVAILABLE', /语音识别服务暂不可用/], [429, 'RATE_LIMITED', /频繁/],
]) {
  test('双端 ' + code + ' 中文提示并保留手动输入', async t => {
    const respond = () => failure(status, code);
    const d = desktop(t, respond);
    await d.start();
    await d.click();
    assert.match(nodes(d.draw()).find(n => n.props.role === 'alert').children.join(''), hint);
    assert.ok(!d.input().disabled);
    const m = mobile(t, respond);
    m.input.value = '原稿';
    await m.start();
    m.mic.click();
    await settle();
    assert.match(m.chat.root.textContent, hint);
    assert.equal(m.input.value, '原稿');
    assert.ok(!m.input.disabled && !m.send.disabled);
    assert.deepEqual(m.streams, []);
  });
}

test('拒绝授权、缺少设备、非安全上下文、不支持录音均使用页内提示', async t => {
  const m = mobile(t);
  for (const [name, hint] of [['NotAllowedError', /麦克风权限/], ['NotFoundError', /未找到麦克风/]]) {
    m.audio.mediaDevices.getUserMedia = async () => { throw new DOMException('', name); };
    m.mic.click();
    await settle();
    assert.match(m.chat.root.textContent, hint);
  }
  m.win.isSecureContext = false;
  m.mic.click();
  assert.match(m.chat.root.textContent, /HTTPS/);
  m.win.isSecureContext = true;
  m.win.AudioContext = undefined;
  m.mic.click();
  assert.match(m.chat.root.textContent, /不支持麦克风/);
  assert.ok(!m.input.disabled);
  assert.ok(!m.calls.some(c => c.url === salesVoicePath));
});

test('双端语音请求使用专属 35s 超时，不放宽普通接口默认 20s 超时', async t => {
  const { readFileSync } = await import('node:fs');
  const v2Ai = readFileSync(new URL('../sales-inbox/client-src/v2-ai.js', import.meta.url), 'utf8');
  assert.match(v2Ai, /timeoutMs\s*=\s*20000/);
  assert.match(v2Ai, /v2Request\(coachVoicePath,\s*\{[\s\S]*?timeoutMs:\s*35000/);

  const seen = [];
  const { win } = setupRichDom(t);
  const audio = audioDevice();
  Object.assign(win, audio.browser);
  const page = new AbortController();
  const request = (p, opts) => {
    seen.push({ p, opts });
    return p === path ? Promise.resolve({ schemaVersion: 1, text: '超时核验' }) : Promise.resolve({ items: [] });
  };
  const chat = createCoachChat({
    request, signal: page.signal, currentToken: () => 'tok',
    draftStore: new Map(), draftKey: 'k', openStream: async () => {},
  });
  t.after(() => page.abort());
  const mic = chat.root.querySelector('.mc-voice-btn');
  mic.click();
  await settle();
  audio.speak();
  mic.click();
  await settle();
  const voiceCall = seen.find(c => c.p === path);
  assert.equal(voiceCall?.opts?.timeoutMs, 35000);
  const apiSrc = readFileSync(new URL('../mobile-client/src/api.js', import.meta.url), 'utf8');
  assert.match(apiSrc, /timeoutMs\s*=\s*20000/);
});
