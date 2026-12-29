import { errorMessages } from './errors.js';
import { redlineLabel } from './draft-logic.js';

// 对话式 AI 军师的纯逻辑：请求体、SSE 解析、事件归并、核价校验、Markdown 解析与引用处理。不依赖 DOM，便于单测。

export const coachLimits = Object.freeze({
  question: 2000,
  pastedText: 6000,
  screenshots: 9,
  screenshotBytes: 10 * 1024 * 1024,
  screenshotTotalBytes: 30 * 1024 * 1024,
});

export const coachStageLabels = Object.freeze({
  understanding: '正在理解问题…',
  searching: '正在查阅资料…',
  answering: '正在整理回答…',
});

export const coachLockCodes = new Set([
  'READ_ONLY', 'AI_DISABLED', 'SANDBOX_BLOCKED', 'MOBILE_SCOPE_FORBIDDEN',
  'MOBILE_SALES_REVOKED', 'MOBILE_ACCESS_REVOKED', 'MOBILE_PERSON_INACTIVE',
  'MOBILE_CREDENTIAL_REVOKED', 'MOBILE_BINDING_REVOKED', 'MOBILE_SESSION_VIEW_CHANGED',
  'MOBILE_SESSION_INVALID', 'MOBILE_LOGOUT', 'WECOM_BINDING_REQUIRED',
  'WECOM_BINDING_AMBIGUOUS', 'CONTACT_RESTRICTED',
]);

export const coachRevokeClearCodes = new Set([
  'READ_ONLY', 'CONTACT_RESTRICTED', 'MOBILE_SCOPE_FORBIDDEN', 'MOBILE_SALES_REVOKED',
  'MOBILE_ACCESS_REVOKED', 'MOBILE_PERSON_INACTIVE', 'MOBILE_CREDENTIAL_REVOKED',
  'MOBILE_BINDING_REVOKED', 'MOBILE_SESSION_VIEW_CHANGED', 'MOBILE_SESSION_INVALID',
  'MOBILE_LOGOUT',
]);

const coachShotTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const coachTextLen = value => Array.from(String(value || '')).length;

export function coachRequestId() {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'coach-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

/** 选截图前的本地校验，与服务端上限一致（张数、单张、整包）。 */
export function screenshotSelectionError(files) {
  const list = Array.from(files || []);
  if (!list.length) return '请选择截图';
  if (list.length > coachLimits.screenshots) return '一次最多选 ' + coachLimits.screenshots + ' 张截图';
  // 部分安卓相册给出空 MIME：放行，由服务端按文件头识别；明确是其他类型（如 HEIC）的才拦下。
  if (list.some(file => file.type && !coachShotTypes.has(file.type))) return '只支持 JPG、PNG、WebP 截图';
  if (list.some(file => file.size > coachLimits.screenshotBytes)) return '单张截图不能超过 10 MB';
  const total = list.reduce((sum, file) => sum + file.size, 0);
  if (total > coachLimits.screenshotTotalBytes) return '截图合计不能超过 30 MB';
  return null;
}

export function screenshotCoachEligible(receipt) {
  return receipt?.coachEligible === true && !receipt.replayed &&
    Number.isSafeInteger(receipt.insertedCount) && receipt.insertedCount > 0;
}

/**
 * 逐块解析 SSE 文本。块与行、事件之间没有对应关系，跨块的 \r\n 也要正确拼接。
 * 注释行（以冒号开头，如心跳）忽略；同一事件的多行 data 以换行拼接。
 */
export function createSseParser(onEvent) {
  let buffer = '', event = '', data = [], pendingCr = false;
  function line(text) {
    if (text === '') {
      if (data.length) onEvent({ event: event || 'message', data: data.join('\n') });
      event = ''; data = [];
      return;
    }
    if (text.startsWith(':')) return;
    const colon = text.indexOf(':');
    const field = colon < 0 ? text : text.slice(0, colon);
    let value = colon < 0 ? '' : text.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  }
  return {
    feed(chunk) {
      let text = chunk;
      if (pendingCr && text.startsWith('\n')) text = text.slice(1);
      pendingCr = false;
      buffer += text;
      let match;
      while ((match = /\r\n|\r|\n/.exec(buffer))) {
        if (match[0] === '\r' && match.index === buffer.length - 1) { pendingCr = true; }
        line(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
      }
    },
    /** 流结束时是否还有未完成的事件（提前断开）。 */
    pending: () => Boolean(buffer || data.length),
  };
}

export function coachWarningText(item) {
  if (typeof item === 'string') return item.trim();
  if (!item || typeof item !== 'object') return '';
  if (typeof item.message === 'string' && item.message.trim()) return item.message.trim();
  if (typeof item.text === 'string' && item.text.trim()) return item.text.trim();
  if (item.category) return (item.level ? item.level + ' ' : '') + redlineLabel(item.category);
  return '';
}

export function coachNormalizeDrafts(list) {
  return (Array.isArray(list) ? list : [])
    .filter(item => item && typeof item.text === 'string')
    .slice(0, 3)
    .map((item, idx) => ({
      id: item.id != null ? String(item.id) : 'draft-' + (idx + 1),
      text: item.text,
      refs: Array.isArray(item.refs) ? item.refs : [],
      warnings: Array.isArray(item.warnings) ? item.warnings : [],
      redline: Array.isArray(item.redline) ? item.redline : [],
      ...(Object.hasOwn(item, 'priceVerification') && { priceVerification: item.priceVerification }),
    }));
}

/** 组装 POST /coach/chat 请求体；无客户时不携带截图批次；问题、粘贴文本、批次至少一项非空。 */
export function coachChatBuildRequest({
  customerId = null,
  conversationId = '',
  question = '',
  pastedText = '',
  batchIds = [],
  contextBatchIds = [],
  suggestionId = '',
  generation,
  requestId,
} = {}) {
  const q = String(question || '').trim();
  const p = String(pastedText || '').trim();
  if (coachTextLen(q) > coachLimits.question) throw new Error('问题最多 ' + coachLimits.question + ' 字');
  if (coachTextLen(p) > coachLimits.pastedText) throw new Error('粘贴的聊天最多 ' + coachLimits.pastedText + ' 字');
  const cid = typeof customerId === 'string' && customerId.trim() ? customerId.trim() : null;
  const cleanBatchIds = cid ? (Array.isArray(batchIds) ? batchIds.filter(id => typeof id === 'string' && id.trim()) : []) : [];
  const cleanContextBatchIds = cid ? (Array.isArray(contextBatchIds) ? contextBatchIds.filter(id => typeof id === 'string' && id.trim()) : []) : [];
  if (!q && !p && !cleanBatchIds.length && !cleanContextBatchIds.length) {
    throw new Error('请输入问题，或附带聊天截图 / 聊天文本。');
  }
  const json = { requestId: requestId || coachRequestId() };
  if (q) json.question = q;
  if (conversationId) json.conversationId = conversationId;
  if (cid) json.customerId = cid;
  if (p) json.pastedText = p;
  if (cid && cleanBatchIds.length) json.batchIds = cleanBatchIds;
  if (cid && cleanContextBatchIds.length) json.contextBatchIds = cleanContextBatchIds;
  if (suggestionId) json.suggestionId = suggestionId;
  if (Number.isSafeInteger(generation) && generation >= 0) json.generation = generation;
  return json;
}

/** 重试沿用原 requestId 和原请求体；仅在幂等键冲突或会话错配时换新 requestId。 */
export function coachChatRetryRequest(failedMsg) {
  const prev = failedMsg?.requestJson;
  if (!prev || typeof prev !== 'object') return null;
  const code = failedMsg?.error?.code;
  if (code === 'IDEMPOTENCY_KEY_REUSED') return { ...prev, requestId: coachRequestId() };
  if (code === 'COACH_CONVERSATION_MISMATCH') {
    const { conversationId: _drop, ...rest } = prev;
    return { ...rest, requestId: coachRequestId() };
  }
  return { ...prev };
}

export function coachChatCreateTurn({ requestJson, customerId = null, generation, mediaRevision = null }) {
  return {
    id: 'a:' + requestJson.requestId,
    role: 'assistant',
    status: 'streaming',
    stage: '',
    requestId: requestJson.requestId,
    requestJson,
    expectedCustomerId: customerId || null,
    expectedGeneration: generation,
    mediaRevision: mediaRevision ?? null,
    fromHistory: false,
    conversationId: requestJson.conversationId || '',
    contextVersion: null,
    streamingText: '',
    hasAnswer: false,
    messageId: '',
    text: '',
    refs: [],
    knowledge: [],
    knowledgeStatus: '',
    missingCalls: 0,
    invalidatedReason: '',
    answerMode: '',
    drafts: [],
    stale: false,
    error: null,
    at: new Date().toISOString(),
  };
}

function coachFailTurn(state, code, message) {
  return {
    ...state,
    status: 'error',
    stage: '',
    error: {
      code,
      message: Object.hasOwn(errorMessages, code) ? errorMessages[code] : message || '生成失败，请重试。',
    },
  };
}

/** 将 POST /coach/chat 的 SSE 事件归并到当前回答轮次。终态之后的事件忽略。 */
export function coachChatReduce(state, { event, data }) {
  if (state.status !== 'streaming') return state;
  let payload;
  try { payload = JSON.parse(data); } catch { return coachFailTurn(state, 'AI_OUTPUT_INVALID'); }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return coachFailTurn(state, 'AI_OUTPUT_INVALID');
  if (event === 'status') {
    if (typeof payload.stage !== 'string') return coachFailTurn(state, 'AI_OUTPUT_INVALID');
    return Object.hasOwn(coachStageLabels, payload.stage) ? { ...state, stage: payload.stage } : state;
  }
  if (event === 'meta') {
    if (payload.requestId !== undefined && state.requestId && payload.requestId !== state.requestId) {
      return coachFailTurn(state, 'AI_OUTPUT_INVALID');
    }
    if (payload.generation !== undefined && payload.generation !== null &&
        state.expectedGeneration !== undefined && payload.generation !== state.expectedGeneration) {
      return coachFailTurn(state, 'AI_OUTPUT_INVALID');
    }
    const expectedCid = state.expectedCustomerId || null;
    if (expectedCid !== null && payload.customerId !== undefined && payload.customerId !== expectedCid) {
      return coachFailTurn(state, 'AI_OUTPUT_INVALID');
    }
    if (expectedCid === null && payload.customerId != null && payload.customerId !== '') {
      return coachFailTurn(state, 'AI_OUTPUT_INVALID');
    }
    return {
      ...state,
      conversationId: typeof payload.conversationId === 'string' && payload.conversationId ? payload.conversationId : state.conversationId,
      contextVersion: payload.contextVersion ?? state.contextVersion,
      knowledgeStatus: typeof payload.knowledgeStatus === 'string' ? payload.knowledgeStatus : state.knowledgeStatus,
      knowledge: Array.isArray(payload.knowledge) ? payload.knowledge : state.knowledge,
      missingCalls: Number.isFinite(payload.missingCalls) && payload.missingCalls > 0 ? payload.missingCalls : 0,
      invalidatedReason: typeof payload.invalidatedReason === 'string' ? payload.invalidatedReason : '',
    };
  }
  if (event === 'delta') {
    return typeof payload.text === 'string'
      ? { ...state, streamingText: state.streamingText + payload.text }
      : coachFailTurn(state, 'AI_OUTPUT_INVALID');
  }
  if (event === 'answer') {
    if (typeof payload.text !== 'string') return coachFailTurn(state, 'AI_OUTPUT_INVALID');
    if (payload.drafts !== undefined && !Array.isArray(payload.drafts)) return coachFailTurn(state, 'AI_OUTPUT_INVALID');
    const drafts = coachNormalizeDrafts(payload.drafts);
    if (!payload.text.trim() && !drafts.some(item => item.text.trim())) {
      return coachFailTurn(state, 'AI_OUTPUT_INVALID');
    }
    return {
      ...state,
      hasAnswer: true,
      messageId: payload.messageId != null ? String(payload.messageId) : state.messageId,
      text: payload.text,
      refs: Array.isArray(payload.refs) ? payload.refs : [],
      ...(Object.hasOwn(payload, 'priceVerification') && { priceVerification: payload.priceVerification }),
      answerMode: payload.answerMode === 'official_direct' ? 'official_direct' : '',
      drafts,
    };
  }
  if (event === 'done') {
    if (!state.hasAnswer) return coachFailTurn(state, 'AI_OUTPUT_INVALID');
    return { ...state, status: 'done', stage: '' };
  }
  if (event === 'error') {
    return coachFailTurn(state, typeof payload.code === 'string' ? payload.code : 'AI_UPSTREAM_ERROR', payload.message);
  }
  return state;
}

/** 流读完后收尾：没有收到 done 或 error 的一律视为断流未完成。 */
export function coachChatFinish(state) {
  if (state.status === 'streaming') return coachFailTurn(state, 'STREAM_INCOMPLETE', '回答中断了，请重新生成。');
  return state;
}

export function coachHistoryToMessages(rawMessages) {
  if (!Array.isArray(rawMessages)) return [];
  return rawMessages.map((msg, idx) => {
    if (!msg || typeof msg !== 'object') return null;
    const id = msg.messageId != null ? String(msg.messageId) : 'h-' + idx;
    if (msg.role === 'user') {
      return {
        id,
        role: 'user',
        text: typeof msg.text === 'string' ? msg.text : '',
        attachments: {
          pastedChars: Number(msg.attachments?.pastedChars) || 0,
          screenshotCount: Number(msg.attachments?.screenshotCount) || 0,
        },
        at: msg.at || '',
      };
    }
    if (msg.role === 'assistant') {
      return {
        id,
        messageId: id,
        role: 'assistant',
        status: 'done',
        stage: '',
        fromHistory: true,
        mediaRevision: null,
        streamingText: '',
        hasAnswer: true,
        text: typeof msg.text === 'string' ? msg.text : '',
        refs: Array.isArray(msg.refs) ? msg.refs : [],
        knowledge: Array.isArray(msg.knowledge) ? msg.knowledge : [],
        knowledgeStatus: '',
        missingCalls: 0,
        invalidatedReason: '',
        ...(Object.hasOwn(msg, 'priceVerification') && { priceVerification: msg.priceVerification }),
        answerMode: msg.stale !== true && msg.answerMode === 'official_direct' ? 'official_direct' : '',
        drafts: coachNormalizeDrafts(msg.drafts),
        stale: msg.stale === true,
        error: null,
        at: msg.at || '',
      };
    }
    return null;
  }).filter(Boolean);
}

/** 中文输入法选词（IME composition）期间回车不误发送，Shift+Enter 换行。 */
export function coachIsEnterSend(event, composing = false) {
  if (!event || event.key !== 'Enter') return false;
  if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
  if (composing || event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return false;
  return true;
}

export function coachExtractPastedImages(clipboardData) {
  const files = [];
  const seen = new Set();
  for (const file of Array.from(clipboardData?.files || [])) {
    if (file && /^image\//.test(file.type || '') && !seen.has(file)) {
      seen.add(file);
      files.push(file);
    }
  }
  if (!files.length) {
    for (const item of Array.from(clipboardData?.items || [])) {
      if (item?.kind === 'file' && /^image\//.test(item.type || '')) {
        const file = item.getAsFile?.();
        if (file) files.push(file);
      }
    }
  }
  return files;
}

// 核价前端兜底（与电脑端 v2-ai.js 保持一致）：未核价或占位符均禁止一键复制、发送、转计划。
const coachNonPriceUnitTail = /^(?:多|余|[+＋])?(?:人|天|晚|名|个|节|分钟|分|秒|号|点钟?|周|星期|分成|步|家|次|年|月|日|小时|位|套|期|所|件|课时|校区|学员|学生|粉丝|粉|篇|条|册|本|场|台|户|单|流量|浏览|点击|播放|阅读|关注|用户|客户|%|％)/;
const coachPerUnitTail = /^(?:每|一|\/)(?:位|人|个|套|期|节|天|年|月|次|名|科|门|课|课时)/;
const coachNonPricePrefixTail = /(?:累计|人数|粉丝|浏览量|播放量|阅读量|用户数|学员数|课时数|销量)[：:达共约超]*$/;
const coachScaledMoneyPattern = /(?:\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十]+)(?:万(?:[\d零〇一二两三四五六七八九]+(?:千(?:[\d零〇一二两三四五六七八九]+百?)?)?)?|千(?:[\d零〇一二两三四五六七八九]+百?)?|百(?!万)[\d零〇一二两三四五六七八九十]*|k(?![a-z]))/gi;
const coachColloquialPricePattern = /(?:只要|只需|只收|仅需|仅售|仅付|仅收|仅要|低至|每人|每位|每套|每期|每节|单人)(?:约|仅需|只要|只需|只收|仅售|[:=])?(?:\d+(?:,\d{3})*(?:\.\d+)?(?:万(?:[\d零〇一二两三四五六七八九]+(?:千(?:[\d零〇一二两三四五六七八九]+百?)?)?)?|千(?:[\d零〇一二两三四五六七八九]+百?)?|百(?!万)[\d零〇一二两三四五六七八九十]*|k(?![a-z]))?|[零〇一二两三四五六七八九十百千万]+)|(?:每年|每月|每天)(?:约|仅需|只要|只需|只收|仅售|[:=])?(?:\d{3,}(?:,\d{3})*(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?:\d+(?:\.\d+)?|[一二两三四五六七八九][零〇一二两三四五六七八九十]*)(?:万|千|百(?!万)|k(?![a-z])))/gi;
const coachPerUnitNumberPattern = /(?:\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十百千万]+)(?:每|一|\/)(?:位|人|个|套|期|节|天|年|月|次|名|科|门|课|课时)/gi;

/** 仅当服务端显式返回 official_direct、未失效且通过核价时才展示「官方知识直出」标识，绝不凭耗时或缺少 status 盲判。 */
export function coachIsOfficialDirect(msg) {
  if (!msg || msg.status !== 'done' || msg.stale === true) return false;
  if (msg.answerMode !== 'official_direct') return false;
  const text = String(msg.text || '');
  if (!text.trim()) return false;
  if (coachDraftNeedsPriceCheck({ text, priceVerification: msg.priceVerification })) return false;
  const plain = coachMarkdownToPlainText(text);
  if (plain !== text && coachDraftNeedsPriceCheck({ text: plain, priceVerification: msg.priceVerification })) return false;
  return true;
}

export function coachDraftNeedsPriceCheck(draft) {
  const text = String(draft?.text ?? '').normalize('NFKC').replace(/[\s\u200B-\u200D\uFEFF]/gu, '');
  const verification = draft?.priceVerification;
  if (verification?.priceUnverified === true || text.includes('待核价')) return true;
  const explicitPrice = /(?:人民币|RMB|CNY|[¥￥$€])[\d零〇一二两三四五六七八九十百千万]|(?:\d[\d,.]*|[零〇一二两三四五六七八九十百千万亿]+)(?:万|千|百|亿)?(?:元|块钱?|圆|美金|美元|折)|(?:原价|现价|门市价|刊例价|续费价|复训价|复购价|体验价|试听价|拼团价|套餐价|会员价|内部价|底价|报价|收费|费用|学费|报名费|售价|单价|总价|价格|定金|押金|全款|尾款|实付|应付|补交|补缴|优惠价|折后价|到手价|特价|活动价|早鸟价|团报价|预付|另收|立减|直降|减免|满减|抵扣)(?:是|为|约|只要|只需|只收|仅需|[:=]){0,3}[\d零〇一二两三四五六七八九十百千万]/i;
  let hasPrice = explicitPrice.test(text);
  if (!hasPrice) {
    coachColloquialPricePattern.lastIndex = 0;
    let match;
    while ((match = coachColloquialPricePattern.exec(text))) {
      const raw = match[0];
      const after = text.slice(match.index + raw.length);
      const perUnit = coachPerUnitTail.test(after) || (/[万千百]一$/.test(raw) && /^(?:位|人|个|套|期|节|天|年|月|次|名|科|门)/.test(after));
      if (!perUnit && coachNonPriceUnitTail.test(after)) continue;
      hasPrice = true;
      break;
    }
  }
  if (!hasPrice) {
    coachPerUnitNumberPattern.lastIndex = 0;
    let match;
    while ((match = coachPerUnitNumberPattern.exec(text))) {
      const before = text.slice(Math.max(0, match.index - 8), match.index);
      const after = text.slice(match.index + match[0].length);
      if (/(?:一共|共计|总计)$/.test(before) && /^(?:学员|学生|客户)/.test(after)) continue;
      if (!/^(?:\d{2,}(?:\.\d+)?|\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?[万千百]|[一二两三四五六七八九][零〇一二两三四五六七八九十]*[万千百])/.test(match[0])) continue;
      hasPrice = true;
      break;
    }
  }
  if (!hasPrice) {
    coachScaledMoneyPattern.lastIndex = 0;
    let match;
    while ((match = coachScaledMoneyPattern.exec(text))) {
      const raw = match[0];
      const before = text.slice(Math.max(0, match.index - 12), match.index);
      const after = text.slice(match.index + raw.length);
      const perUnit = coachPerUnitTail.test(after) || (/[万千百]一$/.test(raw) && /^(?:位|人|个|套|期|节|天|年|月|次|名|科|门)/.test(after));
      if (!perUnit && (coachNonPriceUnitTail.test(after) || coachNonPricePrefixTail.test(before))) continue;
      hasPrice = true;
      break;
    }
  }
  if (!hasPrice) return false;
  return verification?.priceUnverified !== false || !Array.isArray(verification.citations) ||
    !verification.citations.some(source => typeof source === 'string' ? source.trim()
      : source && typeof source === 'object' && !Array.isArray(source) &&
        Object.values(source).some(value => typeof value === 'string' && value.trim()));
}

export function coachSafeUrl(url) {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password
      ? parsed.href : null;
  } catch { return null; }
}

function coachSanitizeStreamingLine(line) {
  let s = String(line || '');
  s = s.replace(/\[([^\]\n]+)\]\([^)\n]*$/, '$1');
  const ticks = (s.match(/`/g) || []).length;
  if (ticks % 2 === 1) {
    if (s.endsWith('`')) s = s.slice(0, -1);
    else s = s + '`';
  }
  const bolds = (s.match(/\*\*/g) || []).length;
  if (bolds % 2 === 1) {
    if (s.endsWith('**')) s = s.slice(0, -2);
    else s = s.replace(/\*$/, '') + '**';
  } else {
    const withoutBolds = s.replace(/\*\*/g, '');
    if ((withoutBolds.match(/\*/g) || []).length % 2 === 1 && s.endsWith('*')) {
      s = s.slice(0, -1);
    }
  }
  const underBolds = (s.match(/__/g) || []).length;
  if (underBolds % 2 === 1) {
    if (s.endsWith('__')) s = s.slice(0, -2);
    else s = s.replace(/_$/, '') + '__';
  }
  return s;
}

export function coachParseInlineTokens(raw, { streaming = false } = {}) {
  const text = streaming ? coachSanitizeStreamingLine(raw) : String(raw || '');
  const pattern = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+(?:\*(?!\*)[^*\n]*)*)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g;
  const out = [];
  let last = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push({ type: 'text', text: text.slice(last, match.index) });
    if (match[1] !== undefined) {
      out.push({ type: 'code', text: match[1] });
    } else if (match[2] !== undefined) {
      const safe = coachSafeUrl(match[3]);
      const children = coachParseInlineTokens(match[2], { streaming: false });
      if (safe) out.push({ type: 'link', href: safe, children });
      else out.push(...children);
    } else if (match[4] !== undefined) {
      out.push({ type: 'boldItalic', children: coachParseInlineTokens(match[4], { streaming: false }) });
    } else if (match[5] !== undefined || match[6] !== undefined) {
      const inner = match[5] !== undefined ? match[5] : match[6];
      out.push({ type: 'bold', children: coachParseInlineTokens(inner, { streaming: false }) });
    } else if (match[7] !== undefined) {
      out.push({ type: 'del', children: coachParseInlineTokens(match[7], { streaming: false }) });
    } else if (match[8] !== undefined) {
      out.push({ type: 'italic', children: coachParseInlineTokens(match[8], { streaming: false }) });
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  return out.length ? out : [{ type: 'text', text }];
}

function coachCleanInlinePlain(raw) {
  let s = String(raw || '');
  s = s.replace(/`([^`\n]+)`/g, '$1');
  s = s.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, '$1');
  for (let i = 0; i < 2; i += 1) {
    s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, '$1');
    s = s.replace(/\*\*([^*\n]+(?:\*(?!\*)[^*\n]*)*)\*\*/g, '$1');
    s = s.replace(/__([^_\n]+)__/g, '$1');
    s = s.replace(/~~([^~\n]+)~~/g, '$1');
  }
  s = s.replace(/(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g, '$1');
  s = s.replace(/\*\*/g, '');
  return s;
}

const coachTableSepRe = /^\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)+\|?$|^\|?\s*:?-{2,}:?\s*\|$/;
const coachPartialTableSepRe = /^\|?\s*[:\-|\s]+$/;
const coachOlRe = /^\s*(\d+)(?:[.)]\s+|、\s*(?!\d))(.+)$/;
const coachSplitTableRow = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
const coachIsPipeRow = line => line.includes('|') && line.trim().replace(/\|/g, '').trim().length > 0;

export function coachParseMarkdownBlocks(rawText, { streaming = false } = {}) {
  const normalized = String(rawText || '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks = [];
  let i = 0;

  const isBlockBoundary = idx => {
    const line = lines[idx];
    const trimmed = line.trim();
    if (!trimmed) return true;
    if (/^```/.test(trimmed)) return true;
    if (/^#{1,6}\s+/.test(trimmed)) return true;
    if (streaming && idx === lines.length - 1 && /^(?:#{1,6}|[-*]{1,2}|`{1,2}|>|\d+[.、)])\s*$/.test(trimmed)) return true;
    if (/^\s*[-*•]\s+/.test(line)) return true;
    if (coachOlRe.test(line)) return true;
    if (/^\s*>\s?/.test(line)) return true;
    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) return true;
    if (coachIsPipeRow(line) && idx + 1 < lines.length &&
        (coachTableSepRe.test(lines[idx + 1].trim()) ||
          (streaming && idx + 1 === lines.length - 1 && coachPartialTableSepRe.test(lines[idx + 1].trim()) &&
            (/^\|/.test(lines[idx + 1].trim()) || lines[idx + 1].includes('-'))))) {
      return true;
    }
    return false;
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    const isLast = i === lines.length - 1;
    if (!trimmed) { i += 1; continue; }

    if (streaming && isLast && /^(?:#{1,6}|[-*]{1,2}|`{1,2}|>|\d+[.、)])\s*$/.test(trimmed)) {
      i += 1;
      continue;
    }

    if (/^```/.test(trimmed)) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && /^```/.test(lines[i].trim())) i += 1;
      if (codeLines.length) blocks.push({ type: 'code', lines: codeLines });
      continue;
    }

    if (coachIsPipeRow(line) && i + 1 < lines.length) {
      const nextTrim = lines[i + 1].trim();
      const fullSep = coachTableSepRe.test(nextTrim);
      const partialSep = streaming && i + 1 === lines.length - 1 && coachPartialTableSepRe.test(nextTrim) &&
        (/^\|/.test(nextTrim) || nextTrim.includes('-'));
      if (fullSep || partialSep) {
        const headers = coachSplitTableRow(line);
        const rows = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          const rowTrim = lines[i].trim();
          if (!coachTableSepRe.test(rowTrim) && !(streaming && i === lines.length - 1 && !coachIsPipeRow(lines[i]))) {
            const cells = coachSplitTableRow(lines[i]);
            while (cells.length < headers.length) cells.push('');
            rows.push(cells.slice(0, headers.length));
          }
          i += 1;
        }
        blocks.push({ type: 'table', headers, rows, isLast: i >= lines.length });
        continue;
      }
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const headingText = headingMatch[2].trim().replace(/\s+#+\s*$/, '');
      if (headingText) blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingText, isLast });
      i += 1;
      continue;
    }

    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines, isLast: i >= lines.length });
      continue;
    }

    if (/^\s*[-*•]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ul', items, isLast: i >= lines.length });
      continue;
    }

    const olFirst = coachOlRe.exec(line);
    if (olFirst) {
      const start = Number(olFirst[1]) || 1;
      const items = [];
      while (i < lines.length) {
        const m = coachOlRe.exec(lines[i]);
        if (!m) break;
        items.push(m[2]);
        i += 1;
      }
      blocks.push({ type: 'ol', start, items, isLast: i >= lines.length });
      continue;
    }

    const paraLines = [];
    while (i < lines.length && !isBlockBoundary(i)) {
      paraLines.push(lines[i]);
      i += 1;
    }
    if (paraLines.length) {
      blocks.push({ type: 'paragraph', lines: paraLines, isLast: i >= lines.length });
    } else {
      i += 1;
    }
  }
  return blocks;
}

export function coachMarkdownToPlainText(rawText) {
  const blocks = coachParseMarkdownBlocks(rawText, { streaming: false });
  const parts = [];
  for (const block of blocks) {
    if (block.type === 'heading') {
      parts.push(coachCleanInlinePlain(block.text));
    } else if (block.type === 'ul') {
      parts.push(block.items.map(item => '• ' + coachCleanInlinePlain(item)).join('\n'));
    } else if (block.type === 'ol') {
      parts.push(block.items.map((item, idx) => (block.start + idx) + '. ' + coachCleanInlinePlain(item)).join('\n'));
    } else if (block.type === 'table') {
      const rows = [block.headers, ...block.rows].map(row => row.map(coachCleanInlinePlain).join(' | '));
      parts.push(rows.join('\n'));
    } else if (block.type === 'code') {
      parts.push(block.lines.join('\n'));
    } else if (block.type === 'blockquote' || block.type === 'paragraph') {
      parts.push(block.lines.map(coachCleanInlinePlain).join('\n'));
    }
  }
  return parts.filter(Boolean).join('\n\n').trim();
}

export function coachDraftPlainText(rawText) {
  const blocks = coachParseMarkdownBlocks(rawText, { streaming: false });
  const parts = [];
  for (const block of blocks) {
    if (block.type === 'heading') {
      parts.push(coachCleanInlinePlain(block.text));
    } else if (block.type === 'ul') {
      parts.push(block.items.map(coachCleanInlinePlain).join('\n'));
    } else if (block.type === 'ol') {
      parts.push(block.items.map((item, idx) => (block.start + idx) + '. ' + coachCleanInlinePlain(item)).join('\n'));
    } else if (block.type === 'table') {
      const rows = (block.rows.length ? block.rows : [block.headers])
        .map(row => row.map(coachCleanInlinePlain).filter(Boolean).join('：'));
      parts.push(rows.filter(Boolean).join('\n'));
    } else if (block.type === 'code') {
      parts.push(block.lines.join('\n'));
    } else if (block.type === 'blockquote' || block.type === 'paragraph') {
      parts.push(block.lines.map(coachCleanInlinePlain).join('\n'));
    }
  }
  return parts.filter(Boolean).join('\n\n').trim();
}

function coachDocKey(url, name) {
  if (url) {
    try {
      const parsed = new URL(url);
      parsed.hash = '';
      return 'url:' + parsed.href;
    } catch {}
  }
  return 'title:' + String(name || '').trim().toLowerCase();
}

export function coachResolveCitations(knowledge, refs) {
  const byRef = new Map((Array.isArray(knowledge) ? knowledge : []).map(item => [item.ref, item]));
  const rows = [];
  const seenRef = new Set();
  const byDoc = new Map();
  const byNameNoUrl = new Map();
  for (const ref of Array.isArray(refs) ? refs : []) {
    if (seenRef.has(ref)) continue;
    seenRef.add(ref);
    const source = byRef.get(ref);
    if (!source) continue;
    const url = coachSafeUrl(source.url);
    const name = String(source.title || ref).trim() || ref;
    const docKey = coachDocKey(url, name);
    if (byDoc.has(docKey)) continue;
    const nameKey = name.toLowerCase();
    if (url && byNameNoUrl.has(nameKey)) {
      const existing = byNameNoUrl.get(nameKey);
      existing.url = url;
      existing.key = docKey;
      byDoc.set(docKey, existing);
      byNameNoUrl.delete(nameKey);
      continue;
    }
    if (!url && rows.some(item => item.name.toLowerCase() === nameKey)) continue;
    const entry = { key: docKey, ref, name, url };
    byDoc.set(docKey, entry);
    if (!url) byNameNoUrl.set(nameKey, entry);
    rows.push(entry);
  }
  return rows;
}

export function coachSameCitations(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return false;
  const keys = new Set(b.map(item => item.key));
  return a.every(item => keys.has(item.key));
}

export function coachIsNoKnowledgeFallback(rawText, plainText, { citationsCount = 0, draftsCount = 0 } = {}) {
  if (citationsCount > 0 || draftsCount > 0) return false;
  const compact = String(plainText || '').trim();
  if (!compact || coachTextLen(compact) > 140) return false;
  const blocks = coachParseMarkdownBlocks(rawText, { streaming: false });
  if (blocks.some(block => ['heading', 'ul', 'ol', 'table', 'code'].includes(block.type))) return false;
  if (/(?:建议先|可以先|先问|先确认|问客户|给客户|发给客户|约客户|邀约|跟进思路|跟进|推荐话术|回复思路|可以这样回|下一步|破冰|约电话|发案例|话术如下)/.test(compact)) {
    return false;
  }
  const kbNotReady = /(?:知识库.{0,12}(?:尚未就绪|未就绪|还没就绪|暂未就绪|未配置|暂未配置|尚未配置|不可用|暂不可用|不可读|暂不可读|读取失败|加载失败|未接入|为空)|(?:尚未|暂未|还未|还没|未)(?:配置|接入|就绪|启用).{0,6}知识库|(?:无法|暂无法|不能)(?:读取|访问|连接).{0,6}知识库)/;
  const kbNotFound = /(?:没有查到|没查到|未查到|查不到|没有找到|没找到|未找到|找不到|没有检索到|未检索到|没有匹配到|未匹配到|暂无(?:已)?匹配|暂无相关(?:知识|资料|内容|记录|依据)|知识库(?:里|中)?(?:暂无|没有|暂?未收录))/;
  return kbNotReady.test(compact) || kbNotFound.test(compact);
}
