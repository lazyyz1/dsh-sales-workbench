    const voiceRate = 16000;
    const voiceLimit = 60;

    function brainWav(samples, sampleRate) {
      const frames = Math.min(voiceRate * voiceLimit, Math.round(samples.length * voiceRate / sampleRate));
      if (frames < voiceRate * 0.15) throw Error('录音太短，请重新录制。');
      const buffer = new ArrayBuffer(44 + frames * 2);
      const view = new DataView(buffer);
      const tag = (offset, text) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
      };
      tag(0, 'RIFF');
      view.setUint32(4, buffer.byteLength - 8, true);
      tag(8, 'WAVEfmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, voiceRate, true);
      view.setUint32(28, voiceRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      tag(36, 'data');
      view.setUint32(40, frames * 2, true);
      // Interpolate across the entire recording, including audio callback boundaries.
      for (let i = 0; i < frames; i++) {
        const position = i * sampleRate / voiceRate;
        const left = Math.floor(position);
        const a = samples[left], b = samples[left + 1] ?? a;
        const value = Math.max(-1, Math.min(1, a + (b - a) * (position - left)));
        view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
      }
      return { blob:new Blob([buffer], { type:'audio/wav' }), durationSec:frames / voiceRate };
    }

    function createBrainRecorder(onLimit) {
      let context, stream, source, processor, samples, timeout;
      let closed = false, length = 0;
      const stopTracks = media => media.getTracks().forEach(track => track.stop());
      function cancel() {
        if (closed) return;
        closed = true;
        clearTimeout(timeout);
        if (processor) processor.onaudioprocess = null;
        source?.disconnect();
        processor?.disconnect();
        if (stream) stopTracks(stream);
        context?.close().catch(() => {});
        samples = null;
      }
      async function start() {
        const Audio = window.AudioContext || window.webkitAudioContext;
        if (window.isSecureContext === false) throw Error('请使用 HTTPS 或 localhost 打开看板后再录音。');
        if (!Audio || !navigator.mediaDevices?.getUserMedia) throw Error('当前浏览器不支持麦克风录音。');
        try {
          // Resume from the click gesture, before waiting for the permission dialog.
          context = new Audio();
          await Promise.all([
            context.state === 'suspended' && context.resume(),
            navigator.mediaDevices.getUserMedia({ audio:true }).then(media => {
              if (closed) stopTracks(media);
              else stream = media;
            }),
          ]);
          if (closed) return;
          samples = new Float32Array(context.sampleRate * voiceLimit);
          source = context.createMediaStreamSource(stream);
          // One input channel lets Web Audio downmix. Leave the output silent.
          processor = context.createScriptProcessor(2048, 1, 1);
          processor.onaudioprocess = event => {
            if (closed) return;
            const chunk = event.inputBuffer.getChannelData(0).subarray(0, samples.length - length);
            samples.set(chunk, length);
            length += chunk.length;
            if (length === samples.length) onLimit();
          };
          source.connect(processor);
          processor.connect(context.destination);
          timeout = setTimeout(onLimit, voiceLimit * 1000);
        } catch (error) {
          cancel();
          if (['NotAllowedError','SecurityError'].includes(error.name)) throw Error('请允许浏览器使用麦克风。');
          if (error.name === 'NotFoundError') throw Error('未找到麦克风，请检查设备。');
          throw Error('无法启动录音，请检查麦克风是否被占用或更换浏览器。');
        }
      }
      function stop() {
        const audio = samples.subarray(0, length), rate = context.sampleRate;
        cancel();
        return brainWav(audio, rate);
      }
      return { start, stop, cancel };
    }

    function voiceError(status) {
      return ({
        400:'录音无效，请重新录制。', 413:'录音过长，请缩短后重试。', 415:'录音格式不受支持，请更换浏览器。',
        422:'未听清语音，请重新录制。', 429:'语音输入过于频繁，请稍后重试。', 503:'语音识别服务暂不可用，请稍后重试。',
      })[status] || '语音识别失败，请检查网络后重试。';
    }

    function useBrainVoice(enabled, interactive, setChat, transcribe) {
      const active = useRef(null);
      const input = useRef(null);
      const [phase, setPhase] = useState('');
      const [seconds, setSeconds] = useState(0);
      const report = error => setChat(old => ({ ...old, error }));
      function cancel() {
        const job = active.current;
        if (!job) return;
        active.current = null;
        clearInterval(job.timer);
        job.recorder.cancel();
        job.controller.abort();
        setPhase('');
      }
      async function finish(job) {
        if (active.current !== job || !job?.recording) return;
        job.recording = false;
        clearInterval(job.timer);
        let blob;
        try {
          ({ blob } = job.recorder.stop());
          setPhase('recognizing');
          const result = await transcribe(blob, job.controller.signal);
          if (active.current !== job || !interactive()) return;
          const text = result.schemaVersion === 1 && typeof result.text === 'string' && result.text.trim();
          if (!text) return report(voiceError(422));
          setChat(old => {
            const combined = old.draft ? old.draft + ' ' + text : text;
            const draft = combined.slice(0, 1000).replace(/[\uD800-\uDBFF]$/, '');
            return { ...old, draft, error:combined.length > 1000 ? '已达到 1000 字上限，部分语音未填入。' : '' };
          });
          input.current?.focus();
        } catch (error) {
          if (active.current === job) report(blob ? voiceError(error.status) : error.message);
        } finally {
          if (active.current === job) {
            active.current = null;
            setPhase('');
          }
        }
      }
      async function begin() {
        if (!enabled || !interactive() || active.current) return;
        const job = { controller:new AbortController(), recorder:createBrainRecorder(() => finish(job)) };
        active.current = job;
        report('');
        setPhase('starting');
        try {
          await job.recorder.start();
          if (active.current !== job) return;
          job.recording = true;
          setSeconds(0);
          setPhase('recording');
          const started = Date.now();
          job.timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
        } catch (error) {
          if (active.current !== job) return;
          cancel();
          report(error.message);
        }
      }
      return { input, phase, seconds, begin, stop:() => finish(active.current), cancel, isActive:() => !!active.current };
    }
