// 仅用于军师提问，和客户通话录音上传相互独立。两端共用，音频只留在内存里。
const voiceRate = 16000;
const voiceSeconds = 60;

export function encodeVoiceWav(samples, sourceRate) {
  const ratio = sourceRate / voiceRate;
  const count = Math.min(voiceRate * voiceSeconds, Math.floor(samples.length / ratio));
  const bytes = new DataView(new ArrayBuffer(44 + 2 * count));
  const tag = (offset, value) => {
    for (let i = 0; i < value.length; i++) bytes.setUint8(offset + i, value.charCodeAt(i));
  };
  tag(0, 'RIFF');
  bytes.setUint32(4, 36 + count * 2, true);
  tag(8, 'WAVEfmt ');
  bytes.setUint32(16, 16, true);
  bytes.setUint16(20, 1, true);
  bytes.setUint16(22, 1, true);
  bytes.setUint32(24, voiceRate, true);
  bytes.setUint32(28, voiceRate * 2, true);
  bytes.setUint16(32, 2, true);
  bytes.setUint16(34, 16, true);
  tag(36, 'data');
  bytes.setUint32(40, count * 2, true);
  // 按输出采样区间加权平均，保留 44.1 kHz 等非整倍数输入的跨帧部分。
  for (let i = 0; i < count; i++) {
    const start = i * ratio, end = (i + 1) * ratio;
    let sum = 0;
    for (let j = Math.floor(start); j < end; j++) {
      sum += samples[j] * (Math.min(j + 1, end) - Math.max(j, start));
    }
    const value = Math.max(-1, Math.min(1, sum / ratio));
    bytes.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return new Blob([bytes], { type: 'audio/wav' });
}

export function appendVoiceText(draft, text, limit) {
  const room = Math.max(0, limit - Array.from(draft).length);
  const gap = room > 1 && draft && !/\s$/.test(draft) && !/^[，。！？、；：,.!?]/.test(text) ? ' ' : '';
  const added = Array.from(gap + text);
  return { value: draft + added.slice(0, room).join(''), truncated: added.length > room };
}

function voiceFailure(error) {
  switch (error?.name) {
    case 'SecurityError': case 'NotAllowedError': case 'PermissionDeniedError':
      return '未获麦克风权限，请在浏览器或应用设置中允许使用麦克风。';
    case 'NotFoundError': case 'DevicesNotFoundError':
      return '未找到麦克风，请检查设备连接。';
    case 'NotReadableError': case 'TrackStartError':
      return '麦克风被占用或已断开，请检查后重试。';
  }
  switch (error?.code) {
    case 'VOICE_EMPTY': return '没有听清语音，请靠近麦克风再试。';
    case 'VOICE_UNAVAILABLE': return '语音输入暂不可用，请直接输入文字。';
    case 'VOICE_ASR_UNAVAILABLE': return '语音识别服务暂不可用，请稍后重试。';
    case 'RATE_LIMITED': return '语音输入过于频繁，请稍后重试。';
    case 'VOICE_INVALID_AUDIO': case 'VOICE_TOO_LARGE': return '录音时长或格式不符合要求，请重新录制。';
    case 'REQUEST_TIMEOUT': return '语音识别超时，请稍后重试。';
    default: return '语音输入失败，请检查麦克风和网络，或直接输入文字。';
  }
}

function stopVoiceTracks(stream) {
  for (const track of stream?.getTracks() || []) {
    try { track.stop(); } catch { /* 继续关闭其他音轨 */ }
  }
}

export function createCoachVoice() {
  let active = null;
  function start({ onState, onText, onError, transcribe, isCurrent }) {
    if (active || !isCurrent()) return;
    const controller = new AbortController();
    const { signal } = controller;
    let context, stream, source, processor, timer, ticker, samples, rate, length = 0;
    const current = () => !signal.aborted && isCurrent();
    function release() {
      clearTimeout(timer);
      clearInterval(ticker);
      if (processor) processor.onaudioprocess = null;
      if (context) context.onstatechange = null;
      try { processor?.disconnect(); } catch {}
      try { source?.disconnect(); } catch {}
      const input = stream;
      stream = null;
      stopVoiceTracks(input);
      try { context?.close()?.catch(() => {}); } catch {}
      context = source = processor = null;
    }
    function cancel() {
      if (signal.aborted) return;
      controller.abort();
      release();
      samples = null;
      window.removeEventListener('pagehide', cancel);
      active = null;
      onState(null);
    }
    function fail(error, message = voiceFailure(error)) {
      if (signal.aborted) return;
      const show = current();
      cancel();
      if (show) onError(error, message);
    }
    async function stop() {
      if (!processor || signal.aborted) return;
      release();
      if (!current()) return cancel();
      if (length < rate * 0.15) return fail(null, '录音太短，请多说几秒再停止。');
      onState({ phase: 'recognizing', label: '识别中…' });
      try {
        const wav = encodeVoiceWav(samples.subarray(0, length), rate);
        samples = null;
        const result = await transcribe(wav, signal);
        if (!current()) return;
        const text = typeof result?.text === 'string' && result.text.trim();
        if (!text) return fail({ code: 'VOICE_EMPTY' });
        onText(text);
      } catch (error) { fail(error); }
      finally { cancel(); }
    }
    async function begin() {
      const devices = window.navigator?.mediaDevices;
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (window.isSecureContext === false) return fail(null, '请使用 HTTPS 或 localhost 打开页面后使用麦克风。');
      if (!devices?.getUserMedia || !Audio) return fail(null, '当前浏览器不支持麦克风录音，请换用系统浏览器或输入文字。');
      onState({ phase: 'starting', label: '正在开启麦克风…' });
      // Safari 需要在点击事件内启动音频上下文。授权框关闭前也可以取消。
      context = new Audio();
      const acquired = devices.getUserMedia({ audio: true }).then(input => {
        if (signal.aborted) return stopVoiceTracks(input);
        stream = input;
        // 个别 WebView 授权后 resume 仍可能挂起，不能让音轨无限等待。
        timer = setTimeout(() => fail(null, '麦克风启动超时，请重新录音。'), 10000);
        for (const track of input.getTracks()) {
          track.addEventListener?.('ended', () => {
            if (stream) fail(null, '麦克风已断开，请重新录音。');
          }, { once: true, signal });
        }
      });
      const resumed = context.state === 'suspended' ? context.resume() : undefined;
      await Promise.all([resumed, acquired]);
      if (!current()) return cancel();
      clearTimeout(timer);
      context.onstatechange = () => {
        if (context && context.state !== 'running') fail(null, '录音已中断，请重新录音。');
      };
      rate = context.sampleRate;
      samples = new Float32Array(rate * voiceSeconds);
      source = context.createMediaStreamSource(stream);
      // 由 Web Audio 混成单声道，输出缓冲保持静音，不将麦克风回放到扬声器。
      processor = context.createScriptProcessor(2048, 1, 1);
      processor.onaudioprocess = event => {
        if (!processor) return;
        try {
          const block = event.inputBuffer.getChannelData(0).subarray(0, samples.length - length);
          samples.set(block, length);
          length += block.length;
          if (length === samples.length) void stop();
        } catch (error) { fail(error); }
      };
      source.connect(processor);
      processor.connect(context.destination);
      const started = Date.now();
      const tick = () => {
        if (!processor) return;
        if (!current()) return cancel();
        const elapsed = Math.floor((Date.now() - started) / 1000);
        if (elapsed >= voiceSeconds) return void stop();
        onState({ phase: 'recording', label: '录音中 00:' + String(elapsed).padStart(2, '0') + ' / 60s' });
      };
      timer = setTimeout(stop, voiceSeconds * 1000);
      ticker = setInterval(tick, 1000);
      tick();
    }
    active = { cancel, stop };
    window.addEventListener('pagehide', cancel);
    void begin().catch(error => fail(error));
  }
  return {
    start, stop: () => active?.stop(), cancel: () => active?.cancel(),
    get busy() { return Boolean(active); },
  };
}
