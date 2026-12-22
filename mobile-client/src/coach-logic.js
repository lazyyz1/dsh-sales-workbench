import { errorMessages } from './errors.js';

// 侧边栏 AI 军师的纯逻辑：请求体、SSE 解析、事件归并、截图选择校验。不依赖 DOM，便于单测。

export const coachLimits = Object.freeze({ pastedText: 6000, question: 300, screenshots: 9,
  screenshotBytes: 10 * 1024 * 1024, screenshotTotalBytes: 30 * 1024 * 1024 });
export const coachSectionLabels = Object.freeze({ diagnosis: '诊断', approach: '跟进做法' });
export const coachPresets = Object.freeze([
  ['icebreak', '首联破冰'],
  ['pain_call', '约电话诊断'],
  ['objection', '化解异议'],
  ['group_lock', '拉群锁单'],
  ['after_call', '通话后跟进'],
]);
const coachPresetKeys = new Set(coachPresets.map(([key]) => key));
const screenshotTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const coachLength = value => Array.from(value).length;

/** 组装 coach 请求体；超长或空值在这里拦下，返回 { body } 或 { error }。 */
export function coachRequest({ customerId, pastedText = '', question = '', batchIds = [], preset = '',
  contextBatchIds = [], conversationId = '', requestId = '' }) {
  const pasted = pastedText.trim(), ask = question.trim();
  if (coachLength(pasted) > coachLimits.pastedText) return { error: '粘贴的聊天最多 ' + coachLimits.pastedText + ' 字' };
  if (coachLength(ask) > coachLimits.question) return { error: '问题最多 ' + coachLimits.question + ' 字' };
  const body = { customerId, batchIds: [...batchIds] };
  if (preset && coachPresetKeys.has(preset)) body.preset = preset;
  if (pasted) body.pastedText = pasted;
  if (ask) body.question = ask;
  if (contextBatchIds.length) body.contextBatchIds = [...contextBatchIds];
  if (conversationId) body.conversationId = conversationId;
  if (requestId) body.requestId = requestId;
  return { body };
}

export function coachRequestId() {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
    : 'coach-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

// 结果未知的中断才沿用原请求编号重试，避免重复扣次数。内容有变化时必须换新编号。
const coachUncertain = new Set(['NETWORK_ERROR', 'REQUEST_TIMEOUT', 'STREAM_INCOMPLETE', 'CLIENT_DISCONNECTED', 'COACH_REQUEST_IN_PROGRESS']);
export function coachRetryBody(previous, body) {
  if (!previous || !coachUncertain.has(previous.code)) return body;
  const content = ({ requestId, conversationId, ...rest }) => JSON.stringify(rest);
  return content(previous.body) === content(body) ? previous.body : body;
}

/** 选截图前的本地校验，与服务端上限一致（张数、单张、整包）。 */
export function screenshotSelectionError(files) {
  const list = Array.from(files || []);
  if (!list.length) return '请选择截图';
  if (list.length > coachLimits.screenshots) return '一次最多选 ' + coachLimits.screenshots + ' 张截图';
  // 部分安卓相册给出空 MIME：放行，由服务端按文件头识别；明确是其他类型（如 HEIC）的才拦下。
  if (list.some(file => file.type && !screenshotTypes.has(file.type))) return '只支持 JPG、PNG、WebP 截图';
  if (list.some(file => file.size > coachLimits.screenshotBytes)) return '单张截图不能超过 10 MB';
  // 原图按文件字节计；分段和 multipart 开销由切图阶段单独控制。
  const total = list.reduce((sum, file) => sum + file.size, 0);
  if (total > coachLimits.screenshotTotalBytes) return '截图合计不能超过 30 MB';
  return null;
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

export function screenshotCoachEligible(receipt) {
  return receipt?.coachEligible === true && !receipt.replayed &&
    Number.isSafeInteger(receipt.insertedCount) && receipt.insertedCount > 0;
}

// 新服务逐条给出核价结论。旧服务或不完整字段下，明显的报价保留为内部核对稿。
export function coachDraftNeedsPriceCheck(draft) {
  const text = String(draft?.text ?? '').normalize('NFKC').replace(/[\s\u200B-\u200D\uFEFF]/gu, '');
  const verification = draft?.priceVerification;
  if (verification?.priceUnverified === true || text.includes('待核价')) return true;
  const price = /(?:人民币|RMB|CNY|[¥$€])\d|(?:\d[\d,.]*|[零一二两三四五六七八九十百千万亿]+)(?:万|亿)?(?:元|块钱?|圆|美金|美元|折)|(?:报价|收费|费用|学费|售价|单价|总价|价格|定金|优惠价|折后价|到手价)(?:是|为|约|只要|仅需|[:=]){0,3}\d/i;
  if (!price.test(text)) return false;
  return verification?.priceUnverified !== false || !Array.isArray(verification.citations) ||
    !verification.citations.some(source => typeof source === 'string' ? source.trim() :
      source && typeof source === 'object' && !Array.isArray(source) &&
      Object.values(source).some(value => typeof value === 'string' && value.trim()));
}

export function createCoachState() {
  return { status: 'streaming', meta: null, section: null, text: { diagnosis: '', approach: '' }, drafts: [], error: null };
}

function coachFail(state, code, message) {
  state.status = 'error';
  state.error = { code, message: message || (Object.hasOwn(errorMessages, code) ? errorMessages[code] : '生成失败，请重试。') };
  return state;
}

/** 把一个 SSE 事件并入军师状态。终态之后的事件忽略。 */
export function applyCoachEvent(state, { event, data }) {
  if (state.status !== 'streaming') return state;
  let payload;
  try { payload = JSON.parse(data); } catch { return coachFail(state, 'AI_OUTPUT_INVALID'); }
  if (!payload || typeof payload !== 'object') return coachFail(state,'AI_OUTPUT_INVALID');
  switch (event) {
    case 'meta':
      if (payload.customerId && state.expectedCustomerId && payload.customerId !== state.expectedCustomerId)
        return coachFail(state,'AI_OUTPUT_INVALID');
      if (payload.requestId && state.expectedRequestId && payload.requestId !== state.expectedRequestId)
        return coachFail(state,'AI_OUTPUT_INVALID');
      state.meta = {
        customerId: payload.customerId,
        preset: payload.preset || null,
        knowledge: Array.isArray(payload.knowledge) ? payload.knowledge : [],
        evidenceCoverage: payload.evidenceCoverage,
        ...(payload.missingCalls > 0 && {missingCalls:payload.missingCalls}),
        knowledgeStatus: payload.knowledgeStatus,
        ...(typeof payload.conversationId === 'string' && payload.conversationId && { conversationId: payload.conversationId }),
        ...(payload.invalidatedReason && { invalidatedReason: payload.invalidatedReason }),
      };
      return state;
    case 'section':
      if (!Object.hasOwn(coachSectionLabels, payload.name)) return coachFail(state, 'AI_OUTPUT_INVALID');
      state.section = payload.name;
      return state;
    case 'delta':
      if (!state.section || typeof payload.text !== 'string') return coachFail(state, 'AI_OUTPUT_INVALID');
      state.text[state.section] += payload.text;
      return state;
    case 'drafts':
      if (!Array.isArray(payload.items)) return coachFail(state, 'AI_OUTPUT_INVALID');
      state.drafts = payload.items.filter(item => typeof item?.text === 'string')
        .map(item => ({
          id: String(item.id),
          text: item.text,
          refs: Array.isArray(item.refs) ? item.refs : [],
          ...(Object.hasOwn(item, 'priceVerification') && { priceVerification: item.priceVerification }),
          ...(Array.isArray(item.redline) && item.redline.length ? { redline: item.redline } : {}),
        }));
      return state;
    case 'done':
      if (state.expectedCustomerId && !state.text.diagnosis.trim() && !state.text.approach.trim() &&
          !state.drafts.some(d=>d.text.trim())) return coachFail(state,'AI_OUTPUT_INVALID');
      state.status = 'done';
      return state;
    case 'error': {
      const code = typeof payload.code === 'string' ? payload.code : 'AI_UPSTREAM_ERROR';
      return coachFail(state, code, Object.hasOwn(errorMessages, code) ? errorMessages[code] : payload.message);
    }
    default:
      return state;
  }
}

/** 流读完后收尾：没有收到 done 或 error 的一律视为中断。 */
export function finishCoach(state) {
  if (state.status === 'streaming') coachFail(state, 'STREAM_INCOMPLETE', '回答中断了，请重新生成。');
  return state;
}

/** 前置拒绝（HTTP 错误）在界面上怎么处理：disable 表示该功能当前不可用，retry 表示可以重试。 */
export function coachErrorAction(code) {
  if (['AI_DISABLED', 'SANDBOX_BLOCKED', 'MOBILE_SCOPE_FORBIDDEN', 'CONTACT_RESTRICTED'].includes(code)) return 'disable';
  if (code === 'CUSTOMER_NOT_FOUND' || code === 'CUSTOMER_ACCESS_REVOKED') return 'missing';
  if (code === 'BATCH_NOT_CONFIRMED') return 'screenshots';
  if (code === 'AI_QUOTA_EXCEEDED' || code === 'MODEL_LIMIT') return 'wait';
  return 'retry';
}
