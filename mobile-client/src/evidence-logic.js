// 客户详情的聊天记录（证据）：分页读取 GET /customers/:id/evidence，按时间正序显示。不依赖 DOM，便于单测。

export const evidencePageSize = 30;
export const evidenceSourceLabels = Object.freeze({ wecom_archive: '会话存档', screenshot_vlm: '截图识别', phone_asr: '电话转写' });
export const evidenceCoverageText = Object.freeze({
  covered: '已接入企微会话存档',
  partial: '只有截图或电话转写，记录可能不完整',
  none: '还没有聊天记录，接入企微会话存档或上传确认截图后会出现在这里',
});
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
  const state = { messages: [], nextCursor: null, coverage: null, loaded: false, loading: false };
  const seen = new Set();
  async function load() {
    if (state.loading || (state.loaded && !state.nextCursor)) return state;
    state.loading = true;
    try {
      const page = await request(evidencePath(customerId, state.loaded ? state.nextCursor : null), { signal });
      const older = (page.messages || []).filter(message => message?.id != null && !seen.has(message.id));
      for (const message of older) seen.add(message.id);
      state.messages = [...older.reverse(), ...state.messages];
      state.nextCursor = page.nextCursor || null;
      if (!state.loaded) state.coverage = page.coverage || 'none';
      state.loaded = true;
      return state;
    } finally {
      state.loading = false;
    }
  }
  return { state, load };
}
