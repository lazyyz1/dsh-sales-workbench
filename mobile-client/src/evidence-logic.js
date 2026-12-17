// 客户详情的聊天记录（证据）：分页读取 GET /customers/:id/evidence，按时间正序显示。不依赖 DOM，便于单测。

export const evidencePageSize = 30;
export const evidenceSourceLabels = Object.freeze({
  wecom_archive:'会话存档', screenshot_vlm:'截图识别', phone_asr:'电话转写', legacy_collector:'历史聊天',
});
export const evidenceCoverageText = Object.freeze({
  covered: '已有沟通记录',
  partial: '仅显示已入档的沟通，记录可能不完整。',
  none: '还没有聊天记录。接入企微会话存档或上传确认截图后会出现在这里；粘贴的聊天只用于当次提问，不会保存',
});

// Historical messages can be mixed with archived conversations on later pages.
export function evidenceNotice(state) {
  if (state.messages?.some(row => row.source === 'legacy_collector')) return '历史聊天只供查看，记录可能不完整。';
  return state.coverage === 'partial' ? evidenceCoverageText.partial : '';
}
const evidenceTypeLabels = Object.freeze({ image: '[图片]', voice: '[语音]', video: '[视频]', file: '[文件]', link: '[链接]',
  emotion: '[表情]', location: '[位置]', card: '[名片]', miniprogram: '[小程序]' });

/** 一条消息显示的文字：非文本消息无内容时用类型占位。 */
export function evidenceText(message) {
  const content = typeof message?.content === 'string' ? message.content.trim() : '';
  if (content) return content;
  return evidenceTypeLabels[message?.msgType] || '[消息]';
}

export function evidenceSide(direction) {
  return direction === 'incoming' ? 'customer' : direction === 'outgoing' ? 'sales' : 'unknown';
}

/** 只有企微客户（WECOM- 开头）有聊天记录和截图上传；其他客户（导入、本地）没有入口。与后端 isWeComCustomerId 一致。 */
export function hasWeComEvidence(customerId) {
  return typeof customerId === 'string' && /^WECOM-[a-f0-9]{24}$/.test(customerId);
}

export function evidencePath(customerId, cursor) {
  const query = new URLSearchParams({ limit: String(evidencePageSize) });
  if (cursor) query.set('cursor', cursor);
  return '/customers/' + encodeURIComponent(customerId) + '/evidence?' + query;
}

/**
 * 聊天记录分页状态。接口按时间倒序给，最早的一页在最后；界面按时间正序，
 * 「更早的记录」往前补。同一 id 只保留一条（翻页期间有新消息写入时可能重复）。
 */
export function createEvidenceList(request, customerId, signal) {
  const state = { messages: [], recordings: [], nextCursor: null, coverage: null, loaded: false, loading: false };
  const seen = new Set();
  const seenRec = new Set();
  let inflight = null, generation = 0;
  // 正在读时再次调用返回同一个 Promise：页面重绘后的新面板也能等到这次结果。
  function load() {
    if (inflight) return inflight;
    if (state.loaded && !state.nextCursor) return Promise.resolve(state);
    const cycle = generation;
    inflight = fetchPage(cycle).finally(() => { if (generation === cycle) inflight = null; });
    return inflight;
  }
  async function fetchPage(cycle) {
    state.loading = true;
    try {
      const page = await request(evidencePath(customerId, state.loaded ? state.nextCursor : null), { signal });
      if (generation !== cycle || signal?.aborted) return state;
      const older = (page.messages || []).filter(message => message?.id != null && !seen.has(message.id));
      for (const message of older) seen.add(message.id);
      state.messages = [...older.reverse(), ...state.messages];
      if (Array.isArray(page.recordings)) {
        const added = page.recordings.filter(rec => rec?.recordingId && !seenRec.has(rec.recordingId));
        for (const rec of added) seenRec.add(rec.recordingId);
        state.recordings = [...state.recordings, ...added];
      }
      if (page.positions || state.positions) state.positions = page.positions || [];
      state.nextCursor = page.nextCursor || null;
      if (!state.loaded) state.coverage = page.coverage || 'none';
      state.loaded = true;
      return state;
    } catch (error) {
      if (generation !== cycle) return state;
      throw error;
    } finally {
      if (generation === cycle) state.loading = false;
    }
  }
  // 新上传的截图入档后从头重读：清掉已读页，下一次 load 取最新一页
  function reset() {
    generation++;
    inflight = null;
    seen.clear();
    seenRec.clear();
    delete state.positions;
    Object.assign(state, { messages: [], recordings: [], nextCursor: null, coverage: null, loaded: false, loading: false });
  }
  return { state, load, reset };
}
