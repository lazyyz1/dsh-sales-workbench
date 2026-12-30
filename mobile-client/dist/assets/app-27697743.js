(() => {
'use strict';
const errorMessages = Object.freeze({
  INVALID_INPUT: '请检查提交内容和核实依据。',
  LOGIN_REQUIRED: '请先登录公司工作台。',
  ACCESS_DENIED: '没有此操作权限，请核对当前岗位。',
  NOT_FOUND: '找不到此操作或功能尚未启用。',
  CONFLICT: '当前状态已变化或操作受限，请刷新核对。',
  UPSTREAM_ERROR: '外部服务暂时无法响应，请稍后再试。',
  SERVICE_UNAVAILABLE: '工作台暂时不可用，请稍后再试。',
  TRANSCRIPT_FORMAT: '未识别出有效的多人转写，请检查 UTF-8 编码、发言人标签和正文。',
  CALL_CHANGED: '通话已更新或录音已关联，请刷新后核对。',
  UNAUTHORIZED: '请登录后再操作。',
  SESSION_REVOKED: '登录授权已撤销，请重新登录。',
  BINDING_REQUIRED: '请先绑定企业微信。',
  BINDING_UNVERIFIED: '请先用飞书确认绑定身份。',
  BIND_IDENTITY_INVALID: '企业微信身份无效，请重新进入。',
  PAYLOAD_TOO_LARGE: '提交内容过大，请缩小后重试。',
  EXCHANGE_CODE_INVALID: '登录凭证已失效，请重新登录。',
  BIND_TICKET_INVALID: '绑定凭证已失效，请重新从企业微信进入。',
  MOBILE_SESSION_ARGUMENT: '登录参数有误，请重新登录。',
  MOBILE_SESSION_INVALID: '登录已失效，请重新登录。',
  MOBILE_SESSION_EXPIRED: '登录已到期，请重新登录。',
  MOBILE_SESSION_VIEW_CHANGED: '查看视角已切换，请刷新页面。',
  IDEMPOTENCY_KEY_REUSED: '此操作已提交过不同内容，请刷新后再试。',
  WECOM_BINDING_REQUIRED: '此功能需要先绑定企业微信工作账号，请联系管理员绑定后再用。',
  MOBILE_PERSON_INACTIVE: '员工账号已停用，请联系管理员。',
  MOBILE_SALES_REVOKED: '销售岗位授权已变更，请重新登录。',
  MOBILE_CREDENTIAL_REVOKED: '登录凭证已撤销，请重新登录。',
  MOBILE_BINDING_REVOKED: '企业微信绑定已失效，请重新确认身份。',
  MOBILE_BOARD_FORBIDDEN: '销售看板权限已撤销，请联系管理员。',
  MOBILE_ACCESS_REVOKED: '工作台权限已变更，请重新登录。',
  MOBILE_LOGOUT: '当前账号已退出登录。',
  MOBILE_SESSION_KIND_FORBIDDEN: '当前登录身份不能使用此功能。',
  MOBILE_SCOPE_FORBIDDEN: '请使用企业微信销售账号进入此功能。',
  INVALID_ARGUMENT: '提交内容有误，请检查后重试。',
  CURSOR_INVALID: '分页已失效，请刷新列表。',
  CUSTOMER_NOT_FOUND: '找不到可查看的客户。',
  METHOD_NOT_ALLOWED: '此操作方式不受支持。',
  UNSUPPORTED_MEDIA_TYPE: '提交格式不受支持，请检查文件或请求类型。',
  VOICE_EMPTY: '没有听清语音，请靠近麦克风再试。',
  VOICE_UNAVAILABLE: '语音输入暂不可用，请直接输入文字。',
  VOICE_ASR_UNAVAILABLE: '语音识别服务暂不可用，请稍后重试。',
  VOICE_TOO_LARGE: '语音文件过大，请缩短录音。',
  COACH_SCREENSHOT_EMPTY: '未在截图中识别到聊天文字，请换一张清晰的对话截图。',
  COACH_SCREENSHOT_TOO_LARGE: '截图不能超过 6 MiB，请压缩或裁剪后重试。',
  COACH_SCREENSHOT_INVALID_IMAGE: '截图格式有误，请重新选择 PNG、JPEG 或 WebP 图片。',
  VOICE_INVALID_AUDIO: '录音格式或时长不符合要求，请重新录制。',
  UPSTREAM_UNAVAILABLE: '工作台服务暂不可用，请稍后重试。',
  BOSS_BRAIN_UNAVAILABLE: '老板大脑暂时不可用，请稍后再试。',
  BOSS_BRAIN_BUSY: '上一条提问还在处理中，请稍后再试。',
  DIRECTIVE_NOT_FOUND: '找不到这条交办，请刷新列表。',
  DIRECTIVE_VERSION_CONFLICT: '交办已更新，请刷新后再操作。',
  DIRECTIVE_INVALID_STATE: '当前交办状态不允许此操作。',
  DIRECTIVE_DND_BLOCKS_FOLLOWUP: '客户已设勿扰，只能交办内部核查。',
  DIRECTIVE_DND_ACK_REQUIRED: '请确认仅作内部核查，不对客联系。',
  DIRECTIVE_CHANNEL_BLOCKED: '此交办违反联系限制，请核对渠道和内容。',
  DIRECTIVE_RECEIPT_REQUIRED: '请填写 5 至 500 字的办理回执。',
  DIRECTIVE_ASSIGNEE_INVALID: '执行人的销售资格已变化，请重新选择。',
  DIRECTIVE_CONTEXT_INVALID: '客户归属、跟进范围或购买事项已变化，请重新核对。',
  DIRECTIVE_DRAFT_BACKLOG_LIMIT: '待确认交办草稿已达上限，请先确认下发或取消旧草稿。',
  IDEMPOTENCY_CONFLICT: '该请求标识已用于其他内容，请刷新后重试。',
  BOSS_BRAIN_RATE_LIMITED: '今日 AI 调用次数已达上限。',
  BOSS_BRAIN_PAUSED: '老板大脑的模型调用已暂停。',
  VERSION_CONFLICT: '数据已更新，请刷新后确认。',
  CRM_NOT_MIGRATED: '客户尚未迁移，请联系管理员。',
  DEAL_REQUIRED: '请先登记成交。',
  DEAL_REQUEST_CONFLICT: '此次登记与已有成交记录不一致，请刷新核对。',
  PURCHASE_SELECTION_REQUIRED: '请先确认本次要跟进的购买事项。',
  PURCHASE_TARGET_MISMATCH: '计划内容与所选事项不符，请核对。',
  CONTACT_CHANNEL_BLOCKED: '客户未允许这种联系方式，请核实渠道。',
  CONTACT_RESTRICTED: '此客户限制联系，暂时不能安排跟进。',
  NO_SUGGESTION: '当前没有待处理的建议。',
  SUGGESTION_CHANGED: '建议已变化，请刷新后确认。',
  BODY_TOO_LARGE: '提交内容过大，请缩小后重试。',
  NOT_WON: '当前客户状态不支持此操作。',
  FORBIDDEN: '操作权限已变化，请重新确认权限。',
  FORBIDDEN_SCOPE: '当前账号无权处理此记录。',
  WECOM_UPSTREAM_ERROR: '企业微信服务暂不可用，请稍后重试。',
  WECOM_UNCONFIGURED: '企业微信配置不完整，请联系管理员。',
  WECOM_AGENT_CHANGED: '企业微信应用已变更，请重新登录授权。',
  AI_QUOTA_EXCEEDED: '今天的手机 AI 使用次数已用完。',
  AI_OUTPUT_INVALID: '生成结果未通过校验，请重新生成。',
  AI_UPSTREAM_ERROR: '模型服务暂不可用，请稍后重试。',
  AI_DISABLED: '手机 AI 尚未启用。',
  AI_TIMEOUT: '生成超时，请稍后重试。',
  MODEL_LIMIT: '模型额度已用完。',
  MODEL_PAUSED: '模型服务已暂停，请稍后重试。',
  SCREENSHOT_MISMATCH: '截图与客户名称不一致，请核对。',
  SCREENSHOT_QUEUE_FULL: '截图识别队列已满，请等部分任务完成后再上传。',
  EMPTY_EXTRACTION: '未识别到聊天消息，请选择清晰的截图。',
  RATE_LIMITED: '操作过于频繁，请稍后重试。',
  ALREADY_RESOLVED: '记录已处理，请刷新查看。',
  EVIDENCE_REVOKED: '证据已撤回，请刷新查看。',
  VLM_UNCONFIGURED: '截图识别尚未配置，请联系管理员。',
  VLM_CONFIG_INVALID: '截图识别配置有误，请联系管理员。',
  SANDBOX_BLOCKED: '当前环境禁止模型调用。',
  VLM_UPSTREAM_ERROR: '截图识别服务暂不可用。',
  VLM_TIMEOUT: '截图识别超时，请稍后重试。',
  CLIENT_DISCONNECTED: '连接已中断。',
  INVALID_ROW_MAPPING: '截图行号与原图对不上，请重新核对后确认。',
  AMBIGUOUS_ROW_MAPPING: '请更新到最新版本后再确认这批截图。',
  TRANSCRIPT_CHANGED: '转写已更新，请重新打开。',
  BATCH_NOT_CONFIRMED: '请先确认截图与客户匹配。',
  CUSTOMER_ACCESS_REVOKED: '客户访问权限已变更。',
  MANUAL_CUSTOMER_ONLY: '仅手动添加的客资支持删除，企微或系统同步客资不可删除',
  ACTIVE_DEAL_BLOCKS_DELETE: '该客户已有有效成交记录，请先撤销成交后再删除',
  READ_ONLY: '当前为只读模式，无法保存修改。',
  WECOM_ACCOUNT_NOT_FOUND: '企微工作号不存在，已刷新列表。',
  CUSTOMER_CLOSED: '客户已结案，不能安排新的跟进日期。',
  MEDIA_EXPIRED: '原图或录音已过留存期。',
  MEDIA_LINK_INVALID: '查看链接已过期，请刷新后重试。',
  MEDIA_NOT_FOUND: '找不到对应的原图或录音文件。',
  DRAFTS_BLOCKED: '生成的草稿命中合规红线已被拦截，请调整角度后重新生成。',
  NURTURE_MODE: '当前处于 14 天养号期，已暂停发视频号转发等强营销栏目。',
  DUPLICATE_CHECKIN: '刚打卡过这条记录，请勿重复提交。',
  CHECKIN_NOT_FOUND: '找不到对应的打卡记录。',
  DOSSIER_DISABLED: '当前暂未开通 6 维画像编辑功能。',
  DIRECTION_REQUIRED: '请先选择每条消息的发送方（客户或销售）。',
  HIGH_RISK_REVIEW_REQUIRED: '这批截图存在风险提示，请展开逐条核对后再确认入档。',
  COACH_REQUEST_IN_PROGRESS: 'AI 军师正在处理相同请求，请稍候。',
  COACH_CONVERSATION_MISMATCH: '当前客户与军师会话不符，请新建会话。',
  DEAL_NOT_FOUND: '找不到对应的成交记录，请刷新核对。',
  MOMENTS_RETIRED: '朋友圈功能已下线。',
});

function errorMessageFor(code, fallback) {
  return Object.hasOwn(errorMessages, code) ? errorMessages[code] : fallback;
}

const revoked = new Set(['MOBILE_PERSON_INACTIVE', 'MOBILE_SALES_REVOKED', 'MOBILE_CREDENTIAL_REVOKED',
  'MOBILE_BINDING_REVOKED', 'MOBILE_BOARD_FORBIDDEN', 'MOBILE_ACCESS_REVOKED', 'MOBILE_LOGOUT', 'SESSION_REVOKED']);

/**
 * 军师流里的 error 事件（HTTP 已是 200）也可能是撤权：
 * session 表示登录已失效，要清会话回登录；customer 表示这位客户已不可见，要清掉页面内容；其余返回 null。
 */
function streamRevocation(code) {
  if (typeof code !== 'string') return null;
  if (/^MOBILE_SESSION_/.test(code) || revoked.has(code)) return 'session';
  if (code === 'CUSTOMER_ACCESS_REVOKED' || code === 'CUSTOMER_NOT_FOUND') return 'customer';
  return null;
}

function invalidatesSession(status, code, path) {
  if (status === 401 && (path === '/coach/voice-transcribe' || path === '/coach/screenshot-ocr')) return true;
  return (status === 401 && /^MOBILE_SESSION_/.test(code)) || (status === 403 && (revoked.has(code)
    || (code === 'FORBIDDEN' && path.split('?')[0] === '/wecom/jssdk-sign')));
}

// 两端共用。只传单张图片，识别后仅在当前输入区保留文字。
const coachScreenshotOcrPath = '/coach/screenshot-ocr';
const coachMaxTempScreenshots = 4;
const coachReplyStarters = [
  '分析客户顾虑并给回复话术',
  '怎么自然推进到约时间或体验课？',
  '客户嫌贵或犹豫怎么回应？',
].map((question, i) => ({ id: 'temp-' + i, label: question, question }));

function coachReplyHistory(row) {
  return row?.mode === 'reply' || Boolean(row?.customerId);
}

async function coachCompressTempImage(file) {
  if (typeof document === 'undefined') return file;
  let bitmap, url;
  try {
    if (typeof createImageBitmap === 'function') bitmap = await createImageBitmap(file);
    else if (typeof Image === 'function' && typeof URL.createObjectURL === 'function') {
      bitmap = new Image();
      url = URL.createObjectURL(file);
      bitmap.src = url;
      await bitmap.decode();
    } else return file;
    const edge = Math.max(bitmap.width, bitmap.height);
    if (edge <= 1600 && file.size <= 800 * 1024) return file;
    const scale = Math.min(1, 1600 / edge);
    const canvas = document.createElement('canvas');
    const encode = quality => new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
    const draw = ratio => {
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
      canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      const ctx = canvas.getContext('2d');
      if (!ctx) return false;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return true;
    };
    if (!draw(scale)) return file;
    let blob = await encode(0.85);
    const target = 900 * 1024;
    if (blob?.size > target) blob = await encode(0.72);
    // 高噪点图片降质后仍可能超限，再按面积缩小一次。
    if (blob?.size > target) {
      if (!draw(scale * Math.sqrt(target / blob.size) * 0.9)) return file;
      blob = await encode(0.72);
    }
    canvas.width = canvas.height = 0;
    return blob?.size ? blob : file;
  } catch {
    return file;
  } finally {
    bitmap?.close?.();
    if (url) URL.revokeObjectURL(url);
  }
}

async function prepareCoachScreenshot(file) {
  if (!/^image\/(?:png|jpe?g|webp)$/i.test(file?.type || '')) {
    throw new Error('请选择 PNG、JPEG 或 WebP 格式的聊天截图。');
  }
  const blob = await coachCompressTempImage(file);
  if (blob.size > 6 * 1024 * 1024) throw new Error('截图不能超过 6 MiB，请压缩或裁剪后重试。');
  return blob;
}

function mergeCoachTempScreenshots(tempShots, pastedText, limit = 6000) {
  const parts = tempShots.map(({ text }, i) =>
    (tempShots.length > 1 ? '[截图 ' + (i + 1) + ']\n' : '') + text.trim());
  if (pastedText?.trim()) parts.push(pastedText.trim());
  const chars = Array.from(parts.join('\n\n'));
  return { text: chars.slice(0, limit).join(''), truncated: chars.length > limit };
}

// 串行识别，保留用户选择的顺序。取消期间即使解码或请求迟到，也不再上传或回填。
async function recognizeCoachScreenshots(files, count, request, options, onShot) {
  const { signal } = options;
  const remaining = coachMaxTempScreenshots - count;
  for (const file of files.slice(0, remaining)) {
    if (signal.aborted) return;
    const body = await prepareCoachScreenshot(file);
    if (signal.aborted) return;
    const result = await request(coachScreenshotOcrPath, {
      ...options, method: 'POST', body, contentType: body.type, timeoutMs: 65000,
    });
    if (signal.aborted) return;
    if (!result?.text?.trim()) throw new Error('未识别到聊天文字，请换一张清晰的对话截图。');
    const { title, messageCount, text } = result;
    onShot({ id: ++coachTempShotId, title, messageCount, text });
  }
  if (files.length > remaining) return '每轮最多添加 4 张临时截图，多余的截图未上传。';
}
let coachTempShotId = 0;

// Shared by the desktop and H5 clients. A refreshed URL must refer to the
// exact same customer, media kind and resource. The server reauthorizes each read.
function customerMediaTarget(value, customerId, origin) {
  if (typeof value !== 'string' || !value || !origin) return null;
  let url;
  try { url = new URL(value,origin); } catch { return null; }
  const path = /^\/sales\/m-api\/customers\/([A-Za-z0-9_.-]{1,128})\/(recording|screenshot)-media$/.exec(url.pathname);
  if (!path || url.origin !== origin || url.username || url.password || (customerId && customerId !== path[1])) return null;
  const key = path[2] === 'recording' ? 'recordingId' : 'ref';
  const refs = url.searchParams.getAll(key);
  if (refs.length !== 1 || !refs[0]) return null;
  return { path:url.pathname + url.search, id:path[1], kind:path[2], ref:refs[0] };
}
function transcriptPath(customerId,recordingId,cursor) {
  const path = '/customers/' + encodeURIComponent(customerId) + '/followups/transcript';
  if (!recordingId) return path;
  const query = new URLSearchParams({ recordingId });
  if (cursor?.version != null) query.set('version',cursor.version);
  if (cursor?.offset != null) query.set('offset',cursor.offset);
  return path + '?' + query;
}

function transcriptNotice(data) {
  if (data.state === 'ready') return '自动转写可能有误，请核对说话人和实际通话时间。';
  if (!data.asrConfigured) return '当前未启用转写，可继续播放录音或填写内部记录。';
  if (data.state === 'failed') return '转写失败，原录音仍保留。';
  return '录音已入档，转写完成后会更新。';
}

function transcriptPlans(items, recording, index) {
  const key = 'recording:' + recording.recordingId + ':' + index;
  return (items || []).filter(item => item.sourceId === key && item.sourceVersion === recording.version &&
    !item.readOnly && !item.holdCode && ['review','open'].includes(item.state));
}

function transcriptPosition(page, seconds) {
  const current = page.lines[0]?.index ?? 0;
  if (!Number.isFinite(seconds) || seconds < 0) return { offset:current, index:null };
  const starts = page.pageStarts;
  let offset = current;
  if (starts?.length && Number.isInteger(page.pageSize) && page.pageSize > 0) {
    let lo = 0, hi = starts.length;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (Number.isFinite(starts[mid]) && starts[mid] <= seconds) lo = mid;
      else hi = mid;
    }
    offset = lo * page.pageSize;
  }
  if (offset === current) {
    for (let i = page.lines.length - 1; i >= 0; i--) {
      const item = page.lines[i];
      if (Number.isFinite(item.startSec) && item.startSec <= seconds &&
          (!Number.isFinite(item.endSec) || seconds < item.endSec)) return { offset, index:item.index };
    }
  }
  return { offset, index:null };
}

async function readSessionMedia(value, { customerId, request, load, signal, origin = window.location.origin }) {
  const target = customerMediaTarget(value,customerId,origin);
  if (!target) throw Object.assign(new Error('媒体地址与当前客户不匹配。'), {code:'MEDIA_PATH_INVALID'});
  try { return await load(target.path); }
  catch (error) {
    if (error.code !== 'MEDIA_LINK_INVALID' || signal?.aborted) throw error;
    if (target.kind === 'screenshot' && target.ref.startsWith('pending:')) {
      const result = await request('/customers/' + target.id + '/screenshots/pending', { signal });
      for (const draft of result.items || []) {
        if (draft.status !== 'pending_confirmation' || !draft.sameBinding) continue;
        for (const url of draft.originalUrls || []) {
          const fresh = customerMediaTarget(url, target.id, origin);
          if (fresh?.kind === target.kind && fresh.ref === target.ref && fresh.path !== target.path && !signal?.aborted) {
            return load(fresh.path);
          }
        }
      }
      throw error;
    }
    let cursor;
    for (let n = 0; n < 4; n++) {
      const query = new URLSearchParams({limit:'30'});
      if (cursor) query.set('cursor', cursor);
      const page = await request('/customers/' + target.id + '/evidence?' + query, { signal });
      if (signal?.aborted) throw error;
      const urls = target.kind === 'recording' ? page.recordings?.map(row => row.mediaUrl) :
        page.messages?.map(row => row.imageUrl);
      for (const text of urls || []) {
        const fresh = customerMediaTarget(text,target.id,origin);
        if (fresh?.kind === target.kind && fresh.ref === target.ref && fresh.path !== target.path) return load(fresh.path);
      }
      cursor = page.nextCursor;
      if (!cursor || target.kind === 'recording') break;
    }
    throw error;
  }
}

// 只匹配独立的系统通话气泡，聊天中提到打电话不算。
function screenshotCall(text) {
  const value = String(text ?? '').replace(/[\s\u200b]/gu, '').replaceAll('：', ':');
  const match = /^(?:\[?(?:微信|企微)?(语音通话|视频通话|通话时长|通话)\]?)(?:通话时长|时长)?[:，,]?((?:\d{1,2}:)?\d{1,3}:[0-5]\d|\d+分\d{1,2}秒|\d+秒)?$/.exec(value);
  if (!match || (!match[2] && !['语音通话', '视频通话'].includes(match[1]))) return null;
  const seconds = match[2]?.match(/\d+/g).reduce((sum, part) => sum * 60 + Number(part), 0);
  if (seconds === 0 || (seconds != null && (!Number.isSafeInteger(seconds) || seconds > 86400))) return null;
  return { channel: match[1] === '视频通话' ? '视频通话' : '语音通话', seconds: seconds ?? null };
}

function transcriptionLabel(state) {
  return ({ queued:'等待转写', running:'转写中', failed:'转写失败', ready:'查看转写' })[state] || '录音详情';
}


class MobileRequestError extends Error {
  constructor(message, code, status = 0, details = null) {
    super(message);
    Object.assign(this, { code, status, details });
  }
}

// base 默认是手机端接口；老板汇总走老板看板接口（同一个手机 Bearer），那边 401 一律视为登录失效。
function createApi({ session, onInvalidSession, fetchImpl = fetch, timeoutMs = 20000, base = '/sales/m-api', revokeOn401 = false }) {
  // 只给二进制 Blob 透传类型，FormData 的 multipart 边界由浏览器设置。
  // token 可显式指定：登出等动作要绑定到发起时页面所属的会话，不能临时读到另一页刚换的令牌。
  async function request(path, { method = 'GET', json, body, contentType, authenticated = true, token: bound, signal, timeoutMs: deadline = timeoutMs } = {}) {
    const token = authenticated ? (bound || session.read()?.token || null) : null;
    if (authenticated && !token) {
      const error = new MobileRequestError(errorMessages.MOBILE_SESSION_INVALID, 'MOBILE_SESSION_INVALID', 401);
      if (!signal?.aborted) onInvalidSession?.(error);
      throw error;
    }
    if (path === coachScreenshotOcrPath && (signal?.aborted || token !== session.read()?.token)) {
      throw new MobileRequestError('会话已变更，已取消截图识别。', 'PAGE_LEFT');
    }
    const headers = new Headers({ accept: 'application/json' });
    if (token) headers.set('authorization', 'Bearer ' + token);
    if (json !== undefined) headers.set('content-type', 'application/json');
    else if (contentType && body instanceof Blob) headers.set('content-type', contentType);
    const controller = new AbortController();
    const leave = () => controller.abort('leave');
    if (signal?.aborted) leave();
    else signal?.addEventListener('abort', leave, { once: true });
    const timer = setTimeout(() => controller.abort('timeout'), deadline);
    try {
      const response = await fetchImpl(base + path, {
        method, headers, body: json !== undefined ? JSON.stringify(json) : body, signal: controller.signal, redirect: 'error',
        // Only this browser-bound start needs to accept its WeCom OAuth flow cookie.
        credentials: method === 'POST' && path.split('?')[0] === '/auth/wecom/start' ? 'same-origin' : 'omit',
      });
      if (response.status === 204) return null;
      const raw = await response.text();
      let data;
      try { data = JSON.parse(raw); } catch {
        if (response.ok) throw new MobileRequestError('服务返回的内容无法读取。', 'INVALID_RESPONSE', response.status);
      }
      if (response.ok) return data;
      const code = data?.code;
      const message = Object.hasOwn(errorMessages, code) ? errorMessages[code] : data?.error || '请求失败，请稍后重试。';
      const error = new MobileRequestError(message, code, response.status, data);
      // 旧请求的迟到响应不能注销另一页刚换到的新会话。
      if (authenticated && !controller.signal.aborted && (invalidatesSession(response.status, code, path) || (revokeOn401 && response.status === 401)) && session.read()?.token === token) {
        session.clear();
        onInvalidSession(error);
      }
      throw error;
    } catch (error) {
      if (error instanceof MobileRequestError) throw error;
      if (controller.signal.reason === 'leave') throw new MobileRequestError('已离开页面。', 'PAGE_LEFT');
      if (controller.signal.reason === 'timeout') throw new MobileRequestError('请求超时，请稍后重试。', 'REQUEST_TIMEOUT');
      throw new MobileRequestError('网络连接失败，请检查网络后重试。', 'NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
    }
  }
  request.fetchBlob = async function fetchBlob(url, { signal, timeoutMs: deadline = 30000, customerId } = {}) {
    return readSessionMedia(url, { customerId, request, signal, load: target => fetchMedia(target,signal,deadline) });
  };
  async function fetchMedia(target,signal,deadline) {
    const token = session.read()?.token || null;
    if (!token) {
      const error = new MobileRequestError(errorMessages.MOBILE_SESSION_INVALID, 'MOBILE_SESSION_INVALID', 401);
      if (!signal?.aborted) onInvalidSession?.(error);
      throw error;
    }
    const controller = new AbortController();
    const leave = () => controller.abort('leave');
    if (signal?.aborted) leave();
    else signal?.addEventListener('abort', leave, { once: true });
    const timer = setTimeout(() => controller.abort('timeout'), deadline);
    try {
      const response = await fetchImpl(target, {
        method: 'GET',
        headers: new Headers({ authorization: 'Bearer ' + token }),
        signal: controller.signal,
        redirect: 'error',
        credentials: 'omit',
      });
      if (response.ok) return await response.blob();
      let data = null;
      try { data = JSON.parse(await response.text()); } catch {}
      const code = data?.code || (response.status === 410 ? 'MEDIA_EXPIRED' : response.status === 403 ? 'MEDIA_LINK_INVALID' : null);
      const message = Object.hasOwn(errorMessages, code) ? errorMessages[code] : data?.error || '媒体加载失败，请刷新重试。';
      throw new MobileRequestError(message, code, response.status, data);
    } catch (error) {
      if (error instanceof MobileRequestError) throw error;
      if (controller.signal.reason === 'leave') throw new MobileRequestError('已离开页面。', 'PAGE_LEFT');
      if (controller.signal.reason === 'timeout') throw new MobileRequestError('媒体加载超时，请重试。', 'REQUEST_TIMEOUT');
      throw new MobileRequestError('网络连接失败，请稍后重试。', 'NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
    }
  }
  return request;
}

// 读取失败响应的 JSON 错误体，转成与 request 相同的错误对象。
async function streamFailure(response) {
  let data = null;
  try { data = JSON.parse(await response.text()); } catch { /* 非 JSON 错误体按通用提示处理。 */ }
  const code = data?.code;
  const message = Object.hasOwn(errorMessages, code) ? errorMessages[code] : data?.error || '请求失败，请稍后重试。';
  return new MobileRequestError(message, code, response.status, data);
}

/**
 * 以 POST + Bearer 打开 SSE 流，逐块把文本交给 onChunk。
 * 首个字节前的拒绝按 JSON 错误处理；之后的结果由调用方按事件判定。
 * 首个字节之前按 firstByteMs 等待（服务端要先读客户、检索知识库，比心跳间隔长）；
 * 之后 idleMs 内没有任何数据（含心跳）视为断流；signal 中止时同时取消上游。
 */
function createEventStream({ session, onInvalidSession, fetchImpl = fetch, idleMs = 40000, firstByteMs = 75000 }) {
  return async function openStream(path, { json, signal, onChunk, token: bound }) {
    const token = bound || session.read()?.token;
    if (!token) {
      const error = new MobileRequestError(errorMessages.MOBILE_SESSION_INVALID, 'MOBILE_SESSION_INVALID', 401);
      if (!signal?.aborted) onInvalidSession?.(error);
      throw error;
    }
    const headers = new Headers({ accept: 'text/event-stream', 'content-type': 'application/json' });
    headers.set('authorization', 'Bearer ' + token);
    const controller = new AbortController();
    const leave = () => controller.abort('leave');
    if (signal?.aborted) leave();
    else signal?.addEventListener('abort', leave, { once: true });
    let timer;
    const arm = (ms = idleMs) => { clearTimeout(timer); timer = setTimeout(() => controller.abort('timeout'), ms); };
    arm(firstByteMs);
    try {
      const response = await fetchImpl('/sales/m-api' + path, {
        method: 'POST', headers, body: JSON.stringify(json), signal: controller.signal, redirect: 'error', credentials: 'omit',
      });
      if (!response.ok) {
        const error = await streamFailure(response);
        if (!controller.signal.aborted && invalidatesSession(response.status, error.code, path) && session.read()?.token === token) {
          session.clear();
          onInvalidSession(error);
        }
        throw error;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          arm();
          onChunk(decoder.decode(value, { stream: true }));
        }
        const rest = decoder.decode();
        if (rest) onChunk(rest);
      } catch (streamError) {
        await reader.cancel().catch(() => {});
        throw streamError;
      } finally {
        reader.releaseLock();
      }
    } catch (error) {
      if (error instanceof MobileRequestError) throw error;
      if (controller.signal.reason === 'leave') throw new MobileRequestError('已停止。', 'PAGE_LEFT');
      if (controller.signal.reason === 'timeout') throw new MobileRequestError('长时间没有收到回答，请重试。', 'REQUEST_TIMEOUT');
      throw new MobileRequestError('网络连接中断，请重试。', 'NETWORK_ERROR');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', leave);
    }
  };
}

const sessionKey = 'dsh-sales-m:session';

const storageUnavailable = (cause) => {
  // 写满（QuotaExceededError）和被禁用是两种处理办法，提示分开。
  const full = cause?.name === 'QuotaExceededError' || cause?.code === 22;
  return Object.assign(new Error(full ? '浏览器存储空间已满，请清理此站点或浏览器缓存后刷新。' : '请允许此站点使用浏览器本地存储后刷新。'),
    { code: 'STORAGE_UNAVAILABLE', full });
};

function createSession(storage, now = Date.now) {
  // 浏览器可能在运行中收回站点存储：读写失败统一成 STORAGE_UNAVAILABLE，清除失败不再抛错，错误页才能显示出来。
  const clear = () => { try { storage.removeItem(sessionKey); } catch { /* 存储已不可用，无可清除。 */ } };
  const getItem = () => { try { return storage.getItem(sessionKey); } catch (error) { throw storageUnavailable(error); } };
  function valid(data) {
    return typeof data?.token === 'string' && data.token && Number.isFinite(data.expiresAt) && data.expiresAt > now()
      && ['sales_wecom', 'sales_feishu', 'boss_feishu'].includes(data.sessionKind) && data.person?.id && typeof data.person.name === 'string';
  }
  return {
    clear,
    read() {
      const raw = getItem();
      if (!raw) return null;
      try {
        const data = JSON.parse(raw);
        if (valid(data)) return data;
      } catch { /* 损坏的旧记录也需要重新登录。 */ }
      clear();
      return null;
    },
    save(data) {
      if (!valid(data)) throw new Error('登录结果无效或已到期，请重新登录。');
      const { token, expiresAt, sessionKind, person, receptionState } = data;
      try { storage.setItem(sessionKey, JSON.stringify({ token, expiresAt, sessionKind, person: { id: person.id, name: person.name },
        ...(sessionKind === 'boss_feishu' && data.boardSummaryOnly === true && { boardSummaryOnly:true }),
        ...(['missing', 'conflict', 'ready'].includes(receptionState) && { receptionState }) })); }
      catch (error) { throw storageUnavailable(error); }
    },
  };
}

async function exchangeCode({ url, request, session, history, signal }) {
  if (!url.searchParams.has('code')) return false;
  const code = url.searchParams.get('code');
  // 交换码只能用一次：无论成败都先从地址栏拿掉，刷新不会再次提交。
  url.searchParams.delete('code');
  history.replaceState(history.state ?? null, '', url.pathname + url.search + url.hash);
  // 失败时不动已保存的会话：它可能是另一个标签页用同一链接刚登录成功的，不是本流程签发的。
  const data = await request('/auth/exchange', { method: 'POST', json: { code }, authenticated: false, signal });
  if (signal?.aborted) return false;
  session.save(data);
  return true;
}

const homePath = '/sales/m/';
const routerBase = 'https://mobile.invalid';

function parseRoute(path) {
  const { pathname, hash } = new URL(path, routerBase);
  if (hash.startsWith('#directives')) {
    return /^(?:\/sales\/m\/?(?:\?[^#]*)?)?#directives(?:\/DIR-[0-9a-f]{24})?$/.test(path)
      ? 'directives' : 'missing';
  }
  if (/^\/sales\/m\/c\/[A-Za-z0-9_.-]{1,128}$/.test(pathname)) return 'customer';
  if (/^\/sales\/m\/c\/[A-Za-z0-9_.-]{1,128}\/handoff$/.test(pathname)) return 'handoff';
  if (/^\/sales\/m\/c\/[A-Za-z0-9_.-]{1,128}\/coach$/.test(pathname)) return 'coach';
  switch (pathname) {
    case '/sales/m':
    case homePath: return 'home';
    case homePath + 'login': return 'login';
    case homePath + 'bind-feishu': return 'bind';
    case homePath + 'moments': return 'moments';
    case homePath + 'sidebar': return 'sidebar';
    case homePath + 'coach': return 'coachHome';
    case homePath + 'redline': return 'redline';
    case homePath + 'boss': return 'boss';
    default: return 'missing';
  }
}

function returnPath(value) {
  if (typeof value !== 'string' || /[\\\u0000-\u001f]/.test(value) || !/^\/sales\/m(?:\/|[?#]|$)/.test(value)) return homePath;
  const url = new URL(value, routerBase);
  if (url.hash.startsWith('#directives')) return parseRoute(value) === 'directives' ? homePath + url.hash : homePath;
  if (url.pathname === '/sales/m') url.pathname = homePath;
  if (!url.pathname.startsWith(homePath) || ['login', 'bind'].includes(parseRoute(url.pathname))) return homePath;
  // 一次性凭据只用于本次认证，不带入下一轮登录地址。
  for (const key of ['ticket', 'code', 'verify']) if (url.searchParams.has(key)) url.searchParams.delete(key);
  return url.pathname + url.search + url.hash;
}

function loginPath(next) {
  return homePath + 'login?' + new URLSearchParams({ next: returnPath(next) });
}

function authStart(provider, value) {
  if (provider === 'bind') return '/sales/m-api/auth/feishu/start?' + new URLSearchParams({ purpose: 'bind', ticket: value });
  const query = new URLSearchParams();
  if (provider === 'feishu') query.set('purpose', 'boss');
  // 统一入口按当前飞书岗位和接待状态分流，保留授权内的客户地址。
  if (provider === 'workbench') query.set('purpose', 'workbench');
  query.set('next', returnPath(value));
  return '/sales/m-api/auth/' + (provider === 'workbench' ? 'feishu' : provider) + '/start?' + query;
}

function createRouter(render) {
  function navigate(path, replace = false) {
    const from = parseRoute(location.pathname), to = parseRoute(path);
    let state = null;
    if (!replace && from === 'home' && to === 'customer') state = { fromCustomerList: true };
    if (!replace && from === 'customer' && path === location.pathname + '/handoff') state = { fromDraftParent: true };
    if (!replace && from === 'customer' && path === location.pathname + '/coach') state = { fromCustomerDetail: true };
    if (!replace && from === 'home' && to === 'redline') state = { fromRedlineParent: true };
    if (!replace && from === 'home' && to === 'coachHome') state = { fromCoachParent: true };
    if (!replace && (from === 'boss' || from === 'home') && (to === 'boss' || to === 'home' || to === 'customer')) {
      if (from === 'boss' && to !== 'boss') state = { ...(state || {}), fromBoss: true };
    }
    history[replace ? 'replaceState' : 'pushState'](state, '', path);
    render();
  }
  window.addEventListener('popstate', render);
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a[href]');
    if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
    const url = new URL(link.href);
    if (url.origin !== location.origin || !/^\/sales\/m(?:\/|$)/.test(url.pathname) || url.pathname.startsWith(homePath + 'assets/')) return;
    event.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  });
  return navigate;
}

/** 飞书或 Lark 客户端内置浏览器：UA 带 `Lark/版本` 或 `Feishu/版本`。 */
function inFeishuClient(userAgent) {
  return /\b(?:Lark|Feishu)\/\d/i.test(userAgent || '');
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function actionLink(text, href, primary = false) {
  const link = element('a', text, primary ? 'action primary' : 'action');
  link.href = href;
  return link;
}

function choiceSelect(labels, value, placeholder) {
  const select = element('select');
  if (placeholder) select.add(new Option(placeholder, ''));
  for (const [key, label] of Object.entries(labels)) select.add(new Option(label, key));
  select.value = value || '';
  return select;
}

function actionButton(text, onClick) {
  const button = element('button', text, 'action');
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

const iconSvgNs = 'http://www.w3.org/2000/svg';
const uiIconPaths = Object.freeze({
  menu: ['M4 6h16M4 12h16M4 18h16'],
  office: ['M4 21V5l10-2v18M14 8l6 2v11M2 21h20M8 8h2M8 12h2M8 16h2'],
  location: ['M12 22s7-7 7-12a7 7 0 1 0-14 0c0 5 7 12 7 12Z','M12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 1 0 0 5Z'],
  people: ['M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z','M2 21v-1a6 6 0 0 1 6-5h2a6 6 0 0 1 6 5v1M16 4a4 4 0 0 1 0 8M17 15a6 6 0 0 1 5 6'],
  info: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20','M12 11v5m0-9v.5'],
  calendar: ['M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z','M8 3v4M16 3v4M3 10h18M8 15l2 2 5-4'],
  more: ['M5 12h.1M12 12h.1M19 12h.1','M5 11.6v.8M12 11.6v.8M19 11.6v.8'],
  calendarClock: ['M20 10V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6M7 2v4M16 2v4M3 9h17','M18 22a5 5 0 1 1 0-10 5 5 0 1 1 0 10Z','M18 15v2l1.5 1'],
  drawer: ['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z','M14 4v16'],
  paper: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z','M14 3v6h6M8 13h8M8 17h6'],
  call: ['M8 3H5a2 2 0 0 0-2 2c0 8 8 16 16 16a2 2 0 0 0 2-2v-3l-5-2-2 2a17 17 0 0 1-6-6l2-2Z','M15 4a6 6 0 0 1 5 5M15 8l1 1'],
  message: ['M4 18a9 9 0 1 1 4 2L3 21Z'],
  clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z','M12 7v5l3 2'],
  quote: ['M4 6h6v6l-4 5M14 6h6v6l-4 5'],
  lock: ['M7 10V7a5 5 0 0 1 10 0v3','M5 10h14v11H5Z','M12 14v3'],
  picture: ['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z','M3 17l6-6 4 4 3-3 5 5M16 8h.5'],
  chev: ['m9 6 6 6-6 6'],
  auto: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', 'M12 3v18'],
  moon: ['M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z'],
  sun: ['M12 4V2', 'M12 22v-2', 'M4.93 4.93 3.51 3.51', 'M20.49 20.49l-1.42-1.42', 'M2 12h2', 'M20 12h2', 'M4.93 19.07l-1.42 1.42', 'M20.49 3.51l-1.42 1.42', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z'],
  eye: ['M2.2 12S5.8 5.5 12 5.5 21.8 12 21.8 12 18.2 18.5 12 18.5 2.2 12 2.2 12Z', 'M12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6Z'],
  bolt: ['M13 2 4.5 13.5H12L11 22l8.5-11.5H12L13 2Z'],
  camera: ['M4 8.5A2.5 2.5 0 0 1 6.5 6h2l1.2-2h4.6l1.2 2h2A2.5 2.5 0 0 1 20 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 17.5v-9Z', 'M12 10a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4Z'],
  mic: ['M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z', 'M19 11a7 7 0 0 1-14 0', 'M12 18v3', 'M8.5 21h7'],
  sparkles: ['M12 3l1.7 4.7L18.5 9.5l-4.8 1.8L12 16l-1.7-4.7-4.8-1.8 4.8-1.8L12 3Z', 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z'],
  sparkle: ['M12 3l1.7 4.7L18.5 9.5l-4.8 1.8L12 16l-1.7-4.7-4.8-1.8 4.8-1.8L12 3Z'],
  briefcase: ['M3 8.5A2.5 2.5 0 0 1 5.5 6h13A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-9Z', 'M8.5 6V4.5A1.5 1.5 0 0 1 10 3h4a1.5 1.5 0 0 1 1.5 1.5V6'],
  shield: ['M12 3 5 6v5.5c0 4.6 3 8.1 7 9.5 4-1.4 7-4.9 7-9.5V6l-7-3Z'],
  sliders: ['M4 7h10', 'M18 7h2', 'M14 5v4', 'M4 17h4', 'M12 17h8', 'M8 15v4'],
  edit: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z'],
  undo: ['M9 14 4 9l5-5', 'M20 20v-7a4 4 0 0 0-4-4H4'],
  check: ['M5 12.5 9.5 17 19 7.5'],
  x: ['M6 6l12 12', 'M18 6 6 18'],
  arrowRight: ['M5 12h14', 'M13 6l6 6-6 6'],
  copy: ['M9 9h10v10H9V9Z', 'M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1'],
  tag: ['M4 10.5V5a1 1 0 0 1 1-1h5.5l8.8 8.8a1.5 1.5 0 0 1 0 2.1l-4.4 4.4a1.5 1.5 0 0 1-2.1 0L4 10.5Z', 'M8.2 8.2h.01'],
  plus: ['M12 5v14', 'M5 12h14'],
  refresh: ['M20 12a8 8 0 1 1-2.3-5.6', 'M20 4v5h-5'],
  alert: ['M12 3 2.8 19a1.2 1.2 0 0 0 1 1.8h16.4a1.2 1.2 0 0 0 1-1.8L12 3Z', 'M12 9.5v4.5', 'M12 17h.01'],
  paperclip: ['M21.44 11.05 12.25 20.24a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48'],
  arrowUp: ['M12 19V5', 'M5 12l7-7 7 7'],
  stop: ['M7 7h10v10H7Z'],
  history: ['M3 12a9 9 0 1 0 3-6.7L3 8', 'M3 3v5h5', 'M12 7v5l3 2'],
  search: ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z', 'M21 21l-4.35-4.35'],
  chevDown: ['m6 9 6 6 6-6'],
  external: ['M7 17 17 7', 'M8 7h9v9'],
  user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M4 21v-1a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v1'],
});

function iconSvg(name, size = 15) {
  const create = tag => typeof document.createElementNS === 'function'
    ? document.createElementNS(iconSvgNs, tag)
    : document.createElement(tag);
  const svg = create('svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'ui-icon');
  for (const d of uiIconPaths[name] || uiIconPaths.auto) {
    const path = create('path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

const themeStorageKey = 'dsh_mobile_theme_v2';
const themeModes = ['light', 'dark'];
const themeMeta = Object.freeze({
  light: { icon: 'moon', label: '深色' },
  dark: { icon: 'sun', label: '浅色' },
});

function getThemeMode() {
  try {
    const saved = localStorage.getItem(themeStorageKey);
    return themeModes.includes(saved) ? saved : 'light';
  } catch {
    return 'light';
  }
}

function applyTheme(defaultMode = 'light') {
  const pref = getThemeMode();
  const effective = pref === 'dark' ? 'dark' : (defaultMode === 'dark' ? 'dark' : 'light');
  const root = document.documentElement;
  if (root?.dataset) root.dataset.theme = effective;
  return pref;
}

function themeToggleButton(defaultMode = 'light') {
  const button = element('button', undefined, 'action quiet theme-toggle');
  button.type = 'button';
  button.setAttribute('aria-label', '切换外观主题');
  const syncLabel = mode => {
    const meta = themeMeta[mode] || themeMeta.light;
    button.replaceChildren(iconSvg(meta.icon, 13), element('span', meta.label));
  };
  syncLabel(applyTheme(defaultMode));
  button.addEventListener('click', () => {
    const current = getThemeMode();
    const next = current === 'light' ? 'dark' : 'light';
    try { localStorage.setItem(themeStorageKey, next); } catch { /* 存储受限时只更新本次视图 */ }
    applyTheme(next);
    syncLabel(next);
  });
  return button;
}

function topBar(title, back, options = {}) {
  const header = element('header');
  const bar = element('div', undefined, 'top-bar');
  if (back) bar.append(actionButton('返回', back));
  bar.append(element('span', title, 'brand'));
  const tools = element('div', undefined, 'top-bar-tools');
  if (Array.isArray(options.actions) && options.actions.length) tools.append(...options.actions);
  tools.append(themeToggleButton(options.defaultTheme || 'light'));
  bar.append(tools);
  header.append(bar);
  return header;
}

function readOnlyBanner({ label = '', backHref = '', backLabel = '返回老板看板', onBack } = {}) {
  const banner = element('div', undefined, 'readonly-banner');
  const copy = element('span', undefined, 'readonly-copy');
  copy.append(iconSvg('eye', 14), element('span', '老板只读视角' + (label ? ' · ' + label : '')));
  banner.append(copy);
  if (onBack) {
    const back = actionButton(backLabel, onBack);
    back.classList.add('readonly-back');
    banner.append(back);
  } else if (backHref) {
    const link = actionLink(backLabel, backHref);
    link.classList.add('readonly-back');
    banner.append(link);
  }
  return banner;
}

function bossBottomDock(activeTab, navigate) {
  const nav = element('nav', undefined, 'boss-dock');
  nav.setAttribute('aria-label', '老板导航');
  const items = [
    { key: 'boss', label: '老板看板', icon: 'sparkle', href: '/sales/m/boss' },
    { key: 'workbench', label: '销售工作台', icon: 'briefcase', href: '/sales/m/?from=boss&view=workbench' },
    { key: 'redline', label: '红线处置', icon: 'shield', href: '/sales/m/redline' },
  ];
  for (const item of items) {
    const link = element('a', undefined, 'boss-dock-btn');
    link.href = item.href;
    if (activeTab === item.key) link.setAttribute('aria-current', 'page');
    link.append(iconSvg(item.icon, 16), element('span', item.label));
    if (typeof navigate === 'function') {
      link.addEventListener('click', event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
        event.preventDefault();
        navigate(item.href);
      });
    }
    nav.append(link);
  }
  return nav;
}

function emptyState(title, detail) {
  const main = element('main');
  main.append(element('h1', title));
  if (detail) main.append(element('p', detail));
  return main;
}

function loading(text = '加载中…') {
  const state = element('main',undefined,'mobile-load');
  const title = element('h1');
  title.append(element('i',undefined,'mobile-spinner'),element('span',text));
  state.append(title);
  const preview = element('div',undefined,'mobile-load-preview');
  preview.setAttribute('aria-hidden','true');
  for (let i=0; i<3; i++) preview.append(element('i'));
  state.append(preview);
  state.setAttribute('role', 'status');
  state.setAttribute('aria-busy', 'true');
  return state;
}

let toastTimer;
function toast(message) {
  const notice = document.getElementById('notice');
  notice.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { notice.textContent = ''; }, 4500);
}

function bottomBar(...actions) {
  const footer = element('footer');
  const group = element('div', undefined, 'actions');
  group.append(...actions);
  footer.append(group);
  return footer;
}

function pageBack(label, back) {
  const button = actionButton(label, back);
  button.classList.add('page-back');
  return button;
}

function detailRow(label, value, action) {
  const row = element('div', undefined, 'detail-row');
  const data = element('dd');
  data.append(element('span', value));
  if (action) data.append(action);
  row.append(element('dt', label), data);
  return row;
}

// 页内确认、提示和输入弹层，电脑端与手机端共用。企微和内嵌窗口会拦掉浏览器自带弹窗，因此不再使用。
function pageDialog(message, { title = '', input = false, notice = false, allowEmpty = false, value = '', maxLength = 0,
  okLabel = '', cancelLabel = '取消', signal } = {}) {
  const dismissed = input ? null : false;
  if (signal?.aborted) return Promise.resolve(dismissed);
  return new Promise(resolve => {
    const make = (tag, text, cls) => {
      const node = document.createElement(tag);
      if (text) node.textContent = text;
      if (cls) node.className = cls;
      return node;
    };
    const dialog = make('dialog', null, 'page-dialog');
    dialog.setAttribute('aria-label', title || (notice ? '提示' : input ? '请填写' : '请确认'));
    dialog.append(make('style', pageDialogStyles()));
    if (title) dialog.append(make('strong', title, 'pd-title'));
    dialog.append(make('p', message, 'pd-text'));
    let done = false;
    const finish = result => {
      if (done) return;
      done = true;
      signal?.removeEventListener('abort', leave);
      if (dialog.open) dialog.close?.();
      dialog.remove();
      resolve(result);
    };
    const leave = () => finish(dismissed);
    let field = null, problem = null;
    const accept = () => {
      if (!input) return finish(true);
      const text = field.value.trim();
      if (!text && !allowEmpty) {
        problem.textContent = '内容不能为空';
        field.focus();
        return;
      }
      finish(text);
    };
    if (input) {
      field = make('input', null, 'pd-input');
      field.type = 'text';
      field.value = value;
      if (maxLength) field.maxLength = maxLength;
      field.setAttribute('aria-label', message);
      field.onkeydown = event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        accept();
      };
      problem = make('small', null, 'pd-problem');
      problem.setAttribute('role', 'alert');
      dialog.append(field, problem);
    }
    const choice = (label, run, cls) => {
      const node = make('button', label, cls);
      node.type = 'button';
      node.onclick = event => { event?.stopPropagation?.(); run(); };
      return node;
    };
    const actions = make('div', null, 'pd-actions');
    const ok = choice(okLabel || (notice ? '知道了' : '确定'), accept, 'pd-ok');
    if (!notice) actions.append(choice(cancelLabel, leave, 'pd-cancel'));
    actions.append(ok);
    dialog.append(actions);
    dialog.addEventListener('cancel', event => { event.preventDefault(); leave(); });
    dialog.addEventListener('close', leave);
    signal?.addEventListener('abort', leave, { once: true });
    (document.querySelector('.sales-native') || document.body).append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    (field || ok).focus();
  });
}

function pageConfirm(message, options) {
  return pageDialog(message, options);
}

function pageAlert(message, options) {
  return pageDialog(message, { ...options, notice: true });
}

function pagePrompt(message, value, options) {
  return pageDialog(message, { ...options, input: true, value });
}

function pageDialogStyles() {
  return `
dialog.page-dialog{box-sizing:border-box;width:min(400px,calc(100vw - 40px));max-height:85dvh;margin:auto;padding:18px;overflow:auto;
  border:1px solid var(--line-strong,#d5dae3);border-radius:14px;background:var(--bg,#fff);color:var(--ink,#111318);
  box-shadow:0 20px 56px rgba(17,19,24,.18);font:14px/1.65 var(--font,system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif)}
dialog.page-dialog::backdrop{background:rgba(17,19,24,.32)}
.page-dialog .pd-title{display:block;margin:0 0 8px;font-size:15px;font-weight:600}
.page-dialog .pd-text{margin:0 0 14px;color:inherit;font-size:14px;white-space:pre-line;overflow-wrap:anywhere}
.page-dialog .pd-input{box-sizing:border-box;width:100%;height:38px;padding:0 10px;border:1px solid var(--line-strong,#d5dae3);border-radius:8px;
  background:var(--bg,#fff);color:inherit;font:inherit;font-size:16px}
.page-dialog .pd-problem{display:block;min-height:20px;margin-bottom:6px;color:var(--red,#e5484d);font-size:12px}
.page-dialog .pd-actions{display:flex;justify-content:flex-end;gap:8px}
.page-dialog .pd-actions button{min-height:36px;padding:0 14px;border:1px solid var(--line-strong,#d5dae3);border-radius:8px;
  background:var(--bg,#fff);color:inherit;font:inherit;font-size:13px;cursor:pointer}
.page-dialog .pd-actions .pd-ok{border-color:var(--cta-bg,#111318);background:var(--cta-bg,#111318);color:var(--cta-fg,#fff)}
@media(pointer:coarse){.page-dialog .pd-actions button{min-height:42px}}
`;
}

// Shared by the PC workbench, H5 and WeCom. No markdown is rendered as HTML.
// The layout follows the screenshot review: notice, legend, chat bubbles on a grey well, actions at the foot.

function isTranscriptFile(file) { return /\.md$/i.test(file?.name || ''); }

function packSpeakers(lines) {
  const choices=[], byKey=new Map();
  const indices=lines.map(line=>{
    const row=[line.name,line.side,line.scene,!!line.primary,line.job || ''];
    const key=JSON.stringify(row);
    if(!byKey.has(key)){byKey.set(key,choices.length);choices.push(row);}
    return byKey.get(key);
  });
  return {choices,indices};
}

// 仅当 AI 预览清晰分好角色、无未知角色、无存疑段、且客户方仅有一位时提供一键确认。
function speakerQuickConfirmModel(preview, lines, { initialIndex = null, staged = null } = {}) {
  // An imported MD already has its sides checked. It still needs one answer: whose words describe the customer.
  const recheck = preview?.document === true && preview.mode === 'confirmed' && !lines?.some(row => row?.primary);
  if (!preview || preview.mode !== 'model' && !recheck || initialIndex != null || staged) return null;
  if (!Array.isArray(lines) || !lines.length) return null;
  const knownSides = new Set(['我方', '客户方', '第三方', ...(recheck ? ['待确认'] : [])]);
  const byLabel = new Map();
  const parts = [];
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i];
    if (!row || !knownSides.has(row.side) || row.suspect) return null;
    const last = parts[parts.length - 1];
    if (last && last.scene === row.scene) {
      last.end = i;
      last.customer = last.customer || row.side === '客户方';
    } else {
      parts.push({ start: i, end: i, scene: row.scene, customer: row.side === '客户方' });
    }
    let group = byLabel.get(row.label);
    if (!group) {
      group = { label: row.label, first: i, rows: [], names: new Set(), side: row.side };
      byLabel.set(row.label, group);
    }
    if (group.side !== row.side) return null;
    group.names.add(row.name || row.label);
    group.rows.push(row);
  }
  if (parts.length > 1 && parts.some(part => part.scene === '客户沟通' && !part.customer)) return null;
  const groups = [...byLabel.values()].sort((a, b) => a.first - b.first);
  const customerGroups = groups.filter(group => group.side === '客户方');
  if (customerGroups.length !== 1 || customerGroups[0].names.size > 1) return null;

  const roleOf = side => side === '我方' ? '销售' : side === '客户方' ? '客户本人' : side === '待确认' ? '身份待确认' : side;
  const speakers = groups.map(group => {
    const name = group.rows[0].name || group.label;
    const display = name && name !== group.label ? group.label + '（' + name + '）' : group.label;
    const roleLabel = roleOf(group.side);
    const gap = /[0-9A-Za-z]$/.test(display) ? ' ' : '';
    const seen = new Set();
    const samples = [];
    for (const row of group.rows) {
      const text = String(row.text || '').trim();
      if (!text || seen.has(text)) continue;
      seen.add(text);
      samples.push(text.length > 120 ? text.slice(0, 120) + '…' : text);
      if (samples.length >= 2) break;
    }
    return {
      label: group.label,
      name,
      display,
      side: group.side,
      roleLabel,
      clause: display + gap + '是' + roleLabel,
      count: group.rows.length,
      samples,
    };
  });
  return {
    headline: speakers.map(item => item.clause).join('，'),
    speakers,
  };
}

function openSpeakerReview({id,request,signal,file,recordingId,onSaved,position,stage,listen,initialIndex,staged,batch,onFinish}) {
  if(signal?.aborted){onFinish?.({status:'aborted'});return;}
  let outcome={status:'skipped'};
  const path='/customers/'+encodeURIComponent(id)+'/speaker-review';
  const sides=['我方','客户方','第三方','待确认'];
  const scenes=['客户沟通','内部复盘','无关内容'];
  const sideKey={'我方':'out','客户方':'in','第三方':'third','待确认':'unknown'};
  const sceneKey={'客户沟通':'talk','内部复盘':'review','无关内容':'other'};
  const rawLabel=name=>/^(?:发言人|说话人|speaker)\s*\d+$/i.test(String(name||'').trim());
  const initial=name=>rawLabel(name) ? String(name).trim().match(/\d+$/)[0] : String(name||'?').trim().slice(0,1) || '?';
  function el(tag,text,cls) {
    const node=document.createElement(tag);
    if(text!=null)node.textContent=text;
    if(cls)node.className=cls;
    return node;
  }
  function button(label,run,cls='sp-btn') {
    const node=el('button',label,cls);
    node.type='button';
    node.onclick=e=>{e?.stopPropagation?.();run(e);};
    return node;
  }
  function field(label,control) {
    const node=el('label',null,'sp-field');
    node.append(el('span',label),control);
    return node;
  }
  const dialog=el('dialog',null,'sp-review');
  const heading=batch ? '核对发言人 · 第 '+batch.index+'/'+batch.total+' 份 · '+file.name : '核对发言人';
  dialog.setAttribute('aria-label',heading);
  const head=el('div',null,'sp-head');
  const title=el('strong',heading,'sp-title');
  const close=button('✕',closeReview,'sp-close');
  close.setAttribute('aria-label','关闭');
  head.append(title,close);
  const scroll=el('div',null,'sp-scroll');
  // The editor stays docked above the foot, so reading or paging the conversation never discards it.
  const panel=el('section',null,'sp-panel');
  panel.setAttribute('aria-label','修改发言人或场景');
  panel.hidden=true;
  const pickBar=el('div',null,'sp-pickbar');
  pickBar.hidden=true;
  const foot=el('div',null,'sp-foot');
  const status=el('div',null,'sp-status');
  const error=el('small',null,'sp-alert');
  error.setAttribute('role','alert');
  const pending=button('先点修改面板里的「应用」或「取消」，才能保存 · 回到修改处',()=>{
    panel.scrollIntoView?.({block:'nearest'});
    panel.querySelector('input,select,button')?.focus();
  },'sp-link');
  pending.hidden=true;
  const resolve=button('载入最新版本并保留我的修改',()=>void reload(),'sp-link');
  resolve.hidden=true;
  status.append(error,pending,resolve);
  const actions=el('div',null,'sp-actions');
  const summary=el('small',null,'sp-summary');
  const undo=button('撤销',()=>undoLast(),'sp-btn');
  undo.hidden=true;
  const save=button(stage?'确认并随截图提交 →':recordingId?'保存核对结果 →':'确认并入档 →',()=>void submit(),'sp-btn sp-primary');
  save.disabled=true;
  actions.append(summary,undo,save);
  foot.append(status,actions);
  dialog.append(el('style',spReviewStyles()),head,scroll,panel,pickBar,foot);
  (document.querySelector('.sales-native')||document.body).append(dialog);
  const controller=new AbortController();
  const leave=()=>{controller.abort();dialog.close();};
  signal?.addEventListener('abort',leave,{once:true});
  dialog.addEventListener('close',()=>{
    signal?.removeEventListener('abort',leave);
    controller.abort();
    dialog.remove();
    onFinish?.(signal?.aborted ? {status:'aborted'} : outcome);
  },{once:true});
  // Esc goes through the same check as the close button; nothing is saved until confirm.
  dialog.addEventListener('cancel',e=>{e.preventDefault();closeReview();});
  dialog.showModal();
  const api=(json)=>request(path,{method:'POST',json,signal:controller.signal,timeoutMs:75000});
  const picked=new Set();
  const history=[];
  const size=60;
  let preview,lines,source,when,oddCursor=0,filter='',page=0,selectedRow=null,target=null,edit=null,draft=null,timeEdited=false,quickMode=false,submitting=false,quickButtons=[];
  const atValue=iso=>new Date(Date.parse(iso)+28800000).toISOString().slice(0,16);
  const fields=({name,side,job,primary,scene,suspect,reason})=>({name,side,job,primary,scene,suspect,reason});
  const unsaved=()=>history.length>0||timeEdited||!!draft?.dirty();
  // One question at a time: Esc or a second tap while a question is open never stacks another dialog.
  let asking=false;
  async function ask(message,okLabel){
    if(asking)return false;
    asking=true;
    try{return await pageConfirm(message,{okLabel,signal:controller.signal});}
    finally{asking=false;}
  }
  async function closeReview(){
    if(close.disabled)return;
    if(unsaved() && !await ask('本次核对还没有提交，关闭后所有修改都会丢失。确定关闭吗？','放弃并关闭'))return;
    dialog.close();
  }
  // Nothing typed: callers continue in the same tick.
  const editorDirty=()=>!!draft?.dirty();
  const leaveEditor=()=>ask('下方的修改还没有应用，继续会丢掉这次修改。确定继续吗？','放弃修改');
  function remember(){history.push(lines.map(fields));}
  function undoLast(){
    const last=history.pop();
    if(!last)return;
    lines.forEach((row,i)=>Object.assign(row,last[i]));
    renderList();
  }
  function waiting(){
    const started=Date.now();
    const text=el('p',null,'sp-state-title');
    const tick=()=>{text.textContent='正在分析发言人和谈单分界… 已等待 '+Math.round((Date.now()-started)/1000)+' 秒';};
    tick();
    const timer=setInterval(tick,1000);
    controller.signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
    const box=el('div',null,'sp-state');
    box.append(text,el('small','材料越长越慢，通常不超过 1 分钟。'),button('取消',()=>dialog.close()));
    scroll.replaceChildren(box);
    return ()=>clearInterval(timer);
  }
  async function load(){
    const stop=waiting();
    try{
      if(file && (!isTranscriptFile(file)||!file.size||file.size>1024*1024))
        throw Object.assign(Error('请选择不超过 1 MB 的 UTF-8 转写 MD 文档。'),{code:'TRANSCRIPT_FORMAT'});
      source=staged?.source || (file ? {markdown:await file.text()} : {recordingId});
      if(controller.signal.aborted || !dialog.open)return;
      preview=staged?.preview || await api({action:'preview',...source});
      if(controller.signal.aborted)return;
      if(preview.recordingId)source={recordingId:preview.recordingId};
      lines=(staged?.lines || preview.lines).map(row=>({...row}));
      when=el('input');
      when.type='datetime-local';
      when.setAttribute('aria-label','沟通开始时间（北京时间）');
      when.value=staged?.when || (preview.occurredAt?atValue(preview.occurredAt):'');
      when.oninput=()=>{
        timeEdited=true;
        if(when.hasAttribute('aria-invalid')){when.removeAttribute('aria-invalid');error.textContent='';}
      };
      if (initialIndex!=null && lines[initialIndex]){
        page=Math.floor(initialIndex/size);selectedRow=target=initialIndex;edit={kind:'person',index:initialIndex};
      }
      quickMode=Boolean(speakerQuickConfirmModel(preview,lines,{initialIndex,staged}));
      render();
      if(target!=null)reveal(target);
    }catch(e){
      if(controller.signal.aborted)return;
      if(batch){
        outcome={status:'failed',reason:e.message || '读取转写失败'};
        dialog.close();
        return;
      }
      // A bad file stays bad; network, timeout and server hiccups can be retried in place.
      const box=el('div',null,'sp-state');
      box.append(el('p',e.message || '读取转写失败，请重试','sp-state-title sp-alert'));
      if(e.code!=='TRANSCRIPT_FORMAT')box.append(button('重试',()=>void load(),'sp-btn sp-primary'));
      box.append(button('关闭',()=>dialog.close()));
      scroll.replaceChildren(box);
    }finally{stop();}
  }
  // Consecutive turns with one scene form a section; a customer-talk section without any customer voice is suspicious.
  function sections(){
    const out=[];
    lines.forEach((row,i)=>{
      const last=out.at(-1);
      if(last && last.scene===row.scene){last.end=i;last.customer||=row.side==='客户方';}
      else out.push({start:i,end:i,scene:row.scene,customer:row.side==='客户方'});
    });
    for(const part of out)part.warn=out.length>1 && part.scene==='客户沟通' && !part.customer;
    return out;
  }
  const sectionOf=i=>sections().find(part=>i>=part.start&&i<=part.end);
  const span=part=>part.start===part.end?'第 '+(part.start+1)+' 段':'第 '+(part.start+1)+'–'+(part.end+1)+' 段';
  function groups(){
    const byLabel=new Map();
    lines.forEach((row,i)=>{
      const group=byLabel.get(row.label) || byLabel.set(row.label,{label:row.label,first:i,rows:[]}).get(row.label);
      group.rows.push(row);
    });
    const order=['客户方','我方','第三方','待确认'];
    return [...byLabel.values()].map(group=>{
      const names=[...new Set(group.rows.map(row=>row.name))];
      const lead=group.rows[0];
      return {...group,lead,names,side:group.rows.every(row=>row.side===lead.side)?lead.side:'待确认'};
    }).sort((a,b)=>order.indexOf(a.side)-order.indexOf(b.side) || b.rows.length-a.rows.length);
  }
  function reveal(n){
    target=n;
    const node=scroll.querySelector('[data-index="'+n+'"]');
    node?.scrollIntoView?.({block:'center'});
    setTimeout(()=>{if(target===n){target=null;node?.removeAttribute?.('data-target');}},1600);
  }
  function go(n,mode=''){
    filter=mode;selectedRow=null;
    const keys=visible();
    page=Math.max(0,Math.floor(Math.max(0,keys.indexOf(n))/size));
    target=n;renderList();reveal(n);
  }
  function visible(){
    return lines.flatMap((row,i)=>!filter||(filter==='?'?row.suspect:row.label===filter)?[i]:[]);
  }
  function quickViewNode(quick){
    const wrap=el('div',null,'sp-quick-view');
    const card=el('section',null,'sp-quick-card');
    card.setAttribute('aria-label','AI 发言人识别结论');
    card.append(el('span','AI 已分好发言人','sp-tag sp-ok'),el('p',quick.headline,'sp-quick-headline'));
    const list=el('div',null,'sp-quick-list');
    for(const sp of quick.speakers){
      const item=el('div',null,'sp-quick-item');
      item.dataset.side=sideKey[sp.side];
      const top=el('div',null,'sp-quick-item-head');
      const roleTag=el('span',sp.roleLabel,'sp-tag'+(sp.side==='我方'?' sp-on':sp.side==='客户方'?' sp-ok':''));
      top.append(avatarOf(sp.side,sp.name,'sp-dot'),el('b',sp.display),roleTag,el('small',sp.count+' 段','sp-muted'));
      item.append(top);
      const quotes=el('div',null,'sp-quick-samples');
      for(const sample of sp.samples){
        quotes.append(el('blockquote','“'+sample+'”','sp-quick-sample'));
      }
      item.append(quotes);
      list.append(item);
    }
    if(preview.document)card.append(el('p',preview.possibleCall?'疑似电话或语音通话，确认本人并核实对话后参与统计。':'通话依据不足，不计电话。确认本人的原话仍可用于评级。','sp-muted'));
    card.append(list);
    const ops=el('div',null,'sp-quick-actions');
    const confirmBtn=button('确认无误',()=>void submit(true),'sp-btn sp-primary sp-quick-confirm');
    confirmBtn.disabled=submitting;
    const fixBtn=button('有不对的',()=>{quickMode=false;render();},'sp-btn sp-quick-edit');
    fixBtn.disabled=submitting;
    quickButtons=[confirmBtn,fixBtn];
    ops.append(confirmBtn,fixBtn);
    card.append(ops);
    wrap.append(card);
    return wrap;
  }
  function render(){renderList();renderPanel();}
  function renderList(){
    const top=scroll.scrollTop;
    const parts=sections();
    title.textContent=heading+' · '+lines.length+' 段 · '+groups().length+' 位发言人';
    const quick=quickMode && !edit && !history.length ? speakerQuickConfirmModel(preview,lines) : null;
    if(quickMode && !quick) quickMode=false;
    if(quick){
      scroll.replaceChildren(...[noticeNode(parts),quickViewNode(quick)].filter(Boolean));
      pickBar.hidden=true;
      pickBar.replaceChildren();
      const counted=lines.filter(row=>row.scene==='客户沟通').length;
      summary.textContent='进入客户分析 '+counted+' 段 · 不进入 '+(lines.length-counted)+' 段';
      undo.hidden=true;
      save.hidden=true;
      save.disabled=submitting;
      pending.hidden=true;
      scroll.scrollTop=top;
      return;
    }
    save.hidden=false;
    quickButtons=[];
    scroll.replaceChildren(...[noticeNode(parts),peopleNode(),legendNode(),rowsNode()].filter(Boolean));
    pickBar.hidden=!picked.size;
    pickBar.replaceChildren();
    if(picked.size){
      const first=Math.min(...picked);
      pickBar.append(el('b','已选 '+picked.size+' 段'),button('改发言人',()=>openPerson(first)),
        button('改场景',()=>openScene(first)),button('清空',()=>{picked.clear();renderList();draft?.sync();}));
    }
    const counted=lines.filter(row=>row.scene==='客户沟通').length;
    summary.textContent='进入客户分析 '+counted+' 段 · 不进入 '+(lines.length-counted)+' 段';
    undo.hidden=!history.length;
    save.disabled=submitting||!!edit;
    pending.hidden=!edit;
    scroll.scrollTop=top;
  }
  // Only what needs action: which document, when it happened, and what still looks wrong.
  function noticeNode(parts){
    const box=el('div',null,'sp-notice');
    const flagged=lines.flatMap((row,i)=>row.suspect?[i]:[]);
    const odd=parts.filter(part=>part.warn);
    // The warning pills sit at the right end of the last header row instead of taking a row of their own.
    let host=null;
    if(preview.document){
      const doc=el('div',null,'sp-doc');
      doc.append(el('b',preview.title||file?.name||'MD 转写'),el('small',preview.possibleCall?'疑似电话或语音通话，核对双方及客户本人后判断是否计入通话':'未识别为电话，不计通话','sp-tag'));
      box.append(doc);host=doc;
      if(!source.recordingId){
        const row=el('div',null,'sp-when');
        const label=el('label');
        label.append(el('span','沟通时间'),when);
        row.append(label);
        box.append(row);host=row;
      }
    }
    const notes=[];
    if(preview.mode==='rules')notes.push(el('small','未获得 AI 结果，已按原始标签分组','sp-alert'));
    else if(preview.mode==='confirmed')notes.push(el('small',preview.duplicate?'该文档已入档，可继续修正':'已载入上次的核对结果','sp-muted'));
    if(flagged.length||odd.length){
      const warns=el('div',null,'sp-warns');
      if(flagged.length)warns.append(button(flagged.length+' 段归属存疑',()=>go(flagged[0],'?'),'sp-warn-pill'));
      if(odd.length){
        // Each click moves to the next customer-talk section that has no customer voice in it.
        const pill=button(odd.length+' 处客户沟通无客户发言',()=>go(odd[oddCursor++%odd.length].start),'sp-warn-pill');
        pill.title='可能是复盘里的引用，点击依次查看';
        warns.append(pill);
      }
      if(host){host.className+=' sp-row';host.append(warns);}
      else box.append(warns);
    }
    box.append(...notes);
    return box.children.length?box:null;
  }
  function avatarOf(side,name,cls){
    const node=el('span',initial(name),cls);
    node.dataset.side=sideKey[side];
    return node;
  }
  function peopleNode(){
    const box=el('div',null,'sp-block');
    const chips=el('div',null,'sp-chips');
    for(const group of groups()){
      const chip=button('',()=>openPerson(group.first,true),'sp-chip');
      chip.dataset.side=sideKey[group.side];
      if(edit?.group && lines[edit.index]?.label===group.label)chip.dataset.on='1';
      const name=group.names.length===1?group.names[0]:group.names[0]+' 等 '+group.names.length+' 人';
      const text=el('span',null,'sp-chip-text');
      text.append(el('b',name),el('small',[group.side,group.lead.job,group.rows.length+' 段'].filter(Boolean).join(' · ')));
      chip.append(avatarOf(group.side,name,'sp-dot'),text);
      chip.setAttribute('aria-label','修改 '+name+' 的全部发言');
      chips.append(chip);
    }
    box.append(chips);
    return box;
  }
  function legendNode(){
    const box=el('div',null,'sp-legend');
    const keys=el('span');
    for(const side of ['客户方','我方','第三方']){
      const key=el('i',null,'sp-key');key.dataset.side=sideKey[side];
      keys.append(key,side);
    }
    box.append(keys,el('span','点头像改发言人 · 点气泡看操作'));
    return box;
  }
  function rowsNode(){
    const list=el('ol',null,'sp-rows');
    const keys=visible();
    const pages=Math.max(1,Math.ceil(keys.length/size));
    page=Math.min(page,pages-1);
    const nav=()=>{
      const bar=el('li',null,'sp-nav');
      if(filter)bar.append(el('b',filter==='?'?'只看存疑':'只看「'+filter+'」'),button('查看全部',()=>go(keys[page*size]??0),'sp-small'));
      if(page>0)bar.append(button('上一页',()=>{page--;selectedRow=null;renderList();scroll.querySelector('.sp-rows')?.scrollIntoView?.({block:'start'});},'sp-small'));
      bar.append(el('small','第 '+(page+1)+' / '+pages+' 页 · 共 '+keys.length+' 段'));
      if(page<pages-1)bar.append(button('下一页',()=>{page++;selectedRow=null;renderList();scroll.querySelector('.sp-rows')?.scrollIntoView?.({block:'start'});},'sp-small'));
      return bar;
    };
    const shown=keys.slice(page*size,(page+1)*size);
    if(pages>1||filter)list.append(nav());
    let scene=null;
    for(const i of shown){
      if(lines[i].scene!==scene){list.append(separator(i));scene=lines[i].scene;}
      list.append(rowNode(i));
    }
    if(!shown.length)list.append(el('li','没有符合条件的发言','sp-empty'));
    if(pages>1)list.append(nav());
    return list;
  }
  function separator(i){
    const part=sectionOf(i);
    const item=el('li',null,'sp-sep');
    item.dataset.scene=sceneKey[part.scene];
    if(part.warn)item.dataset.warn='1';
    const label=span(part)+' · '+part.scene+(part.scene==='客户沟通'?' · 进入客户分析':' · 不进入客户分析')+(part.warn?' · 没有客户发言':'');
    const node=button(label,()=>openScene(i),'sp-sep-btn');
    node.setAttribute('aria-label',label+'，点击调整场景');
    item.append(node);
    return item;
  }
  function rowNode(i){
    const row=lines[i];
    const side=sideKey[row.side] || 'unknown';
    const item=el('li',null,'sp-row');
    item.dataset.index=String(i);
    item.dataset.side=side;
    if(row.scene!=='客户沟通')item.dataset.excluded='1';
    if(selectedRow===i)item.dataset.selected='1';
    if(picked.has(i))item.dataset.picked='1';
    if(target===i)item.dataset.target='1';
    item.onclick=()=>{
      if(picked.size){toggle(i);return;}
      selectedRow=selectedRow===i?null:i;renderList();
    };
    const body=el('div',null,'sp-body');
    const meta=el('div',null,'sp-meta');
    meta.append(el('b',row.name));
    if(row.job)meta.append(el('span',row.job));
    meta.append(el('span','#'+(i+1)));
    if(Number.isFinite(row.startSec))meta.append(el('span',clock(row.startSec)));
    if(row.primary)meta.append(el('small','客户本人','sp-tag sp-ok'));
    if(row.suspect)meta.append(el('small','归属存疑','sp-tag sp-warn'));
    if(side==='unknown')meta.append(el('small','没认出是谁说的','sp-tag sp-warn'));
    if(picked.has(i))meta.append(el('small','已选','sp-tag sp-on'));
    const bubble=el('div',row.text,'sp-bubble');
    body.append(meta,bubble);
    if(side==='unknown'){
      const pick=el('div',null,'sp-pick');
      const quick=(value)=>()=>{remember();Object.assign(row,{side:value,suspect:false,reason:'已人工调整'});renderList();};
      pick.append(button('← 客户方',quick('客户方'),'sp-pill'),button('我方 →',quick('我方'),'sp-pill sp-pill-out'),
        button('其他…',()=>openPerson(i),'sp-pill'));
      body.append(pick);
    }
    if(selectedRow===i && !picked.size){
      const tools=el('div',null,'sp-tools');
      tools.append(button('改发言人',()=>openPerson(i),'sp-small'),button('从这里改场景',()=>openScene(i),'sp-small'),
        button('多选',()=>toggle(i),'sp-small'));
      if(listen && Number.isFinite(row.startSec))tools.append(button('回听',()=>listen(row.startSec),'sp-small'));
      body.append(tools);
    }
    if(side!=='unknown'){
      const avatar=button(initial(row.name),()=>openPerson(i),'sp-avatar');
      avatar.dataset.side=side;
      avatar.setAttribute('aria-label','修改第 '+(i+1)+' 段的发言人');
      item.append(avatar);
    }
    item.append(body);
    return item;
  }
  const clock=sec=>Math.floor(sec/60)+':'+String(Math.floor(sec%60)).padStart(2,'0');
  function toggle(i){
    if(picked.has(i))picked.delete(i);else picked.add(i);
    selectedRow=null;renderList();draft?.sync();
  }
  // Reopening the form that is already docked keeps what was typed; switching to another one asks first.
  async function openPerson(i,group=false){
    if(edit?.kind==='person'&&edit.index===i&&!!edit.group===group)return void panel.querySelector('input')?.focus();
    if(editorDirty() && !await leaveEditor())return;
    edit={kind:'person',index:i,group};selectedRow=group?null:i;render();
    if(!group)scroll.querySelector('[data-index="'+i+'"]')?.scrollIntoView?.({block:'nearest'});
    panel.querySelector('input')?.focus();
  }
  async function openScene(i){
    if(edit?.kind==='scene'&&edit.index===i)return void panel.querySelector('button')?.focus();
    if(editorDirty() && !await leaveEditor())return;
    edit={kind:'scene',index:i};selectedRow=i;render();
    scroll.querySelector('[data-index="'+i+'"]')?.scrollIntoView?.({block:'nearest'});
  }
  function closePanel(){edit=null;draft=null;render();}
  function applyButton(){
    const node=el('button','应用','sp-btn sp-primary');
    node.type='submit';
    return node;
  }
  function segmented(values,value,onPick,label){
    const box=el('div',null,'sp-seg');
    box.setAttribute('role','radiogroup');
    box.setAttribute('aria-label',label);
    const nodes=values.map(v=>{
      const node=button(v,()=>{for(const n of nodes)n.removeAttribute('data-on');node.dataset.on='1';onPick(v);},'sp-seg-btn');
      node.setAttribute('role','radio');
      if(v===value)node.dataset.on='1';
      return node;
    });
    box.append(...nodes);
    return box;
  }
  function rangeSelect(options,initialIndex){
    const node=el('select');
    node.setAttribute('aria-label','应用到');
    for(const text of options)node.add(new Option(text,text));
    node.selectedIndex=Math.min(initialIndex,options.length-1);
    return node;
  }
  function syncPicked(range,base){
    const option=range.options[base];
    if(picked.size){
      if(option)option.text='已选的 '+picked.size+' 段';
      else range.add(new Option('已选的 '+picked.size+' 段'));
    }else if(option){
      if(range.selectedIndex===base)range.selectedIndex=0;
      option.remove();
    }
  }
  function renderPanel(){
    draft=null;
    panel.replaceChildren();
    panel.hidden=!edit;
    if(edit)panel.append(edit.kind==='scene'?sceneForm():personForm());
  }
  function personForm(){
    const i=edit.index,line=lines[i];
    const count=lines.filter(row=>row.label===line.label).length;
    const form=el('form',null,'sp-form');
    const top=el('div',null,'sp-form-head');
    top.append(el('b',edit.group?'修改「'+line.name+'」的全部发言':'修改第 '+(i+1)+' 段的发言人'),button('取消',closePanel,'sp-btn'),applyButton());
    form.append(top,el('small',(line.reason==='已人工调整'?'已人工调整':'AI 判断：'+(line.reason||'无'))+' · 原标签「'+line.label+'」共 '+count+' 段','sp-muted'));
    let side=line.side;
    const name=el('input');name.value=line.name;name.maxLength=80;name.required=true;name.placeholder='例如：王老师';
    const job=el('input');job.value=line.job || '';job.maxLength=30;job.placeholder='选填，例如：机构负责人';
    const primary=el('input');primary.type='checkbox';primary.checked=!!line.primary;
    const primaryLabel=el('label',null,'sp-check');primaryLabel.append(primary,preview.document?' 已确认是客户本人（原话可作评级依据，标注来自 MD）':' 已确认是客户本人（可作评级原话）');
    // Documents never count as customer quotes, so the switch only exists for recordings.
    const adjust=()=>{primaryLabel.hidden=side!=='客户方';if(primaryLabel.hidden)primary.checked=false;};
    const sideBox=segmented(sides,side,value=>{side=value;adjust();},'所属方');
    const quick=el('div',null,'sp-chips sp-quick');
    const known=new Map();
    for(const p of [...lines,...(preview.contacts || [])])
      if(p.name && p.side!=='待确认' && !rawLabel(p.name) && !known.has(p.name))known.set(p.name,p);
    for(const [key,p] of known){
      const chip=button('',()=>{
        name.value=key;job.value=p.job||'';side=p.side;
        for(const n of sideBox.children){if(n.textContent===side)n.dataset.on='1';else n.removeAttribute('data-on');}
        primary.checked=!!p.primary;adjust();
      },'sp-chip sp-chip-sm');
      chip.dataset.side=sideKey[p.side];
      if(key===line.name)chip.dataset.on='1';
      chip.append(avatarOf(p.side,key,'sp-dot'),el('b',key),el('small',p.side));
      quick.append(chip);
    }
    adjust();
    const options=['仅这一段','原标签「'+line.label+'」的全部 '+count+' 段','从这段往后的「'+line.label+'」'];
    const range=rangeSelect(options,edit.group?1:picked.size?3:0);
    syncPicked(range,3);
    if(picked.size&&!edit.group)range.selectedIndex=3;
    if(known.size)form.append(field('选已有人员',quick));
    const pair=el('div',null,'sp-pair');
    pair.append(field('姓名',name),field('身份或职务',job));
    form.append(pair,field('所属方',sideBox),primaryLabel,field('应用到',range));
    if(edit.group)form.append(button('只看「'+line.label+'」的发言',async()=>{if(editorDirty() && !await leaveEditor())return;edit=null;draft=null;renderPanel();go(i,line.label);},'sp-link sp-link-blue'));
    const snapshot=()=>JSON.stringify([name.value.trim(),side,job.value.trim(),primary.checked]);
    const start=snapshot();
    draft={dirty:()=>snapshot()!==start,sync:()=>syncPicked(range,3)};
    form.onsubmit=e=>{
      e.preventDefault();
      if(!name.value.trim()){name.focus();return;}
      const mode=range.selectedIndex;
      remember();
      for(const [j,row] of lines.entries()){
        const update=mode===0?j===i:mode===3?picked.has(j):line.label===row.label&&(mode===1||j>=i);
        if(update)Object.assign(row,{name:name.value.trim(),side,job:job.value.trim(),primary:primary.checked,
          suspect:false,reason:'已人工调整'});
      }
      if(mode===3)picked.clear();
      closePanel();
    };
    return form;
  }
  function sceneForm(){
    const i=edit.index,row=lines[i],part=sectionOf(i);
    const form=el('form',null,'sp-form');
    const top=el('div',null,'sp-form-head');
    top.append(el('b','从第 '+(i+1)+' 段起调整场景'),button('取消',closePanel,'sp-btn'),applyButton());
    form.append(top,el('small','当前：'+span(part)+'是「'+part.scene+'」。只有客户沟通会进入客户分析。','sp-muted'));
    let scene=row.scene;
    const options=['从这段到本节结束（到第 '+(part.end+1)+' 段）','只改这一段'];
    const range=rangeSelect(options,picked.size?2:0);
    syncPicked(range,2);
    if(picked.size)range.selectedIndex=2;
    form.append(field('改为',segmented(scenes,scene,value=>{scene=value;},'场景')),field('应用到',range));
    draft={dirty:()=>scene!==row.scene,sync:()=>syncPicked(range,2)};
    form.onsubmit=e=>{
      e.preventDefault();
      const mode=range.selectedIndex;
      remember();
      for(const [j,line] of lines.entries()){
        const update=mode===0?j>=i&&j<=part.end:mode===1?j===i:picked.has(j);
        if(update)line.scene=scene;
      }
      if(mode===2)picked.clear();
      closePanel();
    };
    return form;
  }
  // The time field sits at the top of a long list: bring it into view when it blocks saving.
  function timeIssue(){
    if(source.recordingId)return '';
    const at=when.value?Date.parse(when.value+':00+08:00'):NaN;
    return !when.value?'请先填写沟通开始时间':!Number.isFinite(at)?'沟通开始时间无法识别，请重新选择':
      at>Date.now()+120000?'沟通开始时间不能晚于现在':'';
  }
  // 一键确认时页面已写明「是客户本人」，录音和 MD 的本人原话可参与评级。
  async function submit(quick=false){
    if(controller.signal.aborted || !dialog.open || submitting || !!edit || !preview)return;
    error.textContent='';resolve.hidden=true;
    const issue=timeIssue();
    if(issue){
      error.textContent=issue;
      when.setAttribute('aria-invalid','true');
      when.scrollIntoView?.({block:'center'});
      when.focus();
      return;
    }
    const decided=quick ? lines.map(row=>row.side==='客户方' && row.scene==='客户沟通' ? {...row,primary:true} : row) : lines;
    const input={...source,action:'confirm',version:preview.version,token:preview.token,...packSpeakers(decided),
      ...(!source.recordingId && {occurredAt:new Date(when.value+':00+08:00').toISOString()}),
      ...(position && {position})};
    submitting=true;
    save.disabled=close.disabled=true;scroll.inert=true;
    for(const btn of quickButtons) btn.disabled=true;
    try{
      if(stage)stage({source,preview,lines:decided,when:when.value,input});
      else {
        const receipt=await api(input);
        if(controller.signal.aborted)return;
        outcome={status:'saved'};
        onSaved?.(receipt);
      }
      dialog.close();
    }catch(e){
      if(e.code==='TRANSCRIPT_CHANGED'){
        error.textContent='材料刚被更新，这次没有保存。你的修改还在，可以载入最新版本后继续提交。';
        resolve.hidden=false;
      }else error.textContent=e.message || '保存失败';
    }finally{
      submitting=false;
      save.disabled=!!edit;close.disabled=false;scroll.inert=false;
      for(const btn of quickButtons) btn.disabled=false;
    }
  }
  // Re-read the material after a 409. When the turns are unchanged, carry every manual decision over.
  async function reload(){
    const mine=lines;
    resolve.disabled=save.disabled=true;scroll.inert=true;
    error.textContent='正在载入最新版本…';
    try{
      const next=await api({action:'preview',...source});
      if(controller.signal.aborted)return;
      const same=next.lines.length===mine.length && next.lines.every((row,i)=>row.label===mine[i].label && row.text===mine[i].text);
      if(!same && !await ask('材料内容已经变化，之前的修改无法沿用。载入最新内容重新核对吗？','载入最新内容')){
        error.textContent='材料已变化，当前修改无法提交。';
        return;
      }
      preview=next;
      if(next.recordingId)source={recordingId:next.recordingId};
      lines=next.lines.map((row,i)=>same?{...row,...fields(mine[i])}:{...row});
      if(!same){history.length=0;timeEdited=false;picked.clear();}
      if(quickMode && !speakerQuickConfirmModel(preview,lines)) quickMode=false;
      resolve.hidden=true;edit=null;
      render();
      error.textContent=same?'已载入最新版本并保留你的修改，请核对后再提交。':'已载入最新内容，请重新核对。';
    }catch(e){
      if(!controller.signal.aborted)error.textContent=e.message || '载入失败，请重试';
    }finally{
      resolve.disabled=false;scroll.inert=false;
      if(preview && !edit)save.disabled=false;
    }
  }
  void load();
}

function spReviewStyles(){
  return `
dialog.sp-review{--sp-out:#e3edfd;--sp-amber:var(--amber,var(--orange,#d97706));--sp-amber-soft:var(--amber-soft,var(--orange-soft,rgba(217,119,6,.1)));
  --sp-purple:var(--purple,#7c5cff);--sp-purple-soft:var(--purple-soft,rgba(124,92,255,.09));
  width:min(620px,96vw);max-width:96vw;height:min(90dvh,900px);max-height:94dvh;padding:0;margin:auto;overflow:hidden;
  border-radius:12px;border:1px solid var(--line-strong,#d5dae3);background:var(--bg,#fff);color:var(--ink,#111318);
  box-shadow:0 20px 56px rgba(17,19,24,.18);font:13px/1.55 var(--font,system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif)}
[data-theme="dark"] dialog.sp-review{--sp-out:#19294a}
dialog.sp-review[open]{display:flex;flex-direction:column}
dialog.sp-review::backdrop{background:rgba(17,19,24,.32)}
.sp-review *{box-sizing:border-box;min-width:0}
.sp-review [hidden]{display:none!important}
.sp-review button{font:inherit;cursor:pointer;color:inherit}
.sp-review button:disabled{opacity:.45;cursor:not-allowed}
.sp-review p{margin:0}
.sp-review .sp-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 16px 10px}
.sp-review .sp-title{font-size:15.5px;font-weight:600;color:var(--heading,var(--ink));overflow-wrap:anywhere}
.sp-review .sp-close{width:28px;height:28px;flex:none;padding:0;border-radius:7px;border:1px solid var(--line,#e6e9ef);background:transparent;color:var(--muted,#5c6370);font-size:12px}
.sp-review .sp-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;height:32px;padding:0 12px;border-radius:7px;
  border:1px solid var(--line-strong,#d5dae3);background:var(--bg,#fff);color:var(--heading,var(--ink));font-size:12.5px;font-weight:500;white-space:nowrap}
.sp-review .sp-btn:hover:not(:disabled){background:var(--surface-hover,#f0f2f6)}
.sp-review .sp-btn.sp-primary{background:var(--cta-bg,#111318);border-color:var(--cta-bg,#111318);color:var(--cta-fg,#fff)}
.sp-review .sp-btn.sp-primary:hover:not(:disabled){opacity:.88;background:var(--cta-bg,#111318)}
.sp-review .sp-small{display:inline-flex;align-items:center;height:24px;padding:0 8px;border-radius:6px;border:1px solid var(--line,#e6e9ef);
  background:var(--bg,#fff);color:var(--muted,#5c6370);font-size:11.5px;white-space:nowrap}
.sp-review .sp-link{border:0;background:none;padding:1px 0;text-align:left;font-size:12px;color:var(--sp-amber);text-decoration:underline;text-underline-offset:2px}
.sp-review .sp-alert{color:var(--sp-amber)}
.sp-review .sp-muted{color:var(--muted,#5c6370);font-size:11.5px}
.sp-review .sp-scroll{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;display:flex;flex-direction:column}
.sp-review .sp-scroll>*{flex:none}
.sp-review .sp-state{margin:auto;padding:32px 20px;display:grid;gap:10px;justify-items:center;text-align:center;color:var(--muted,#5c6370)}
.sp-review .sp-state-title{font-size:13.5px;color:var(--ink,#111318)}
.sp-review .sp-notice{margin:0 16px 12px;padding:9px 11px;border-radius:9px;border:1px solid var(--line,#e6e9ef);display:grid;gap:5px;
  justify-items:start;font-size:12px;color:var(--muted,#5c6370)}
.sp-review .sp-doc{display:flex;align-items:center;gap:6px;min-width:0;max-width:100%}
.sp-review .sp-doc b{font-size:13px;color:var(--ink,#111318);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sp-review .sp-doc .sp-tag{flex:none;color:var(--muted,#5c6370)}
.sp-review .sp-when{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted,#5c6370)}
.sp-review .sp-when>label{display:flex;align-items:center;gap:8px;min-width:0}
.sp-review .sp-when input{height:30px}
.sp-review .sp-warns{display:flex;flex-wrap:wrap;gap:6px}
.sp-review .sp-row{justify-self:stretch;flex-wrap:wrap;row-gap:6px}
.sp-review .sp-row>.sp-warns{flex:1 1 150px;min-width:0;justify-content:flex-end}
.sp-review .sp-warn-pill{height:24px;padding:0 9px;border-radius:12px;border:1px solid var(--amber-stroke,rgba(217,119,6,.24));
  background:var(--sp-amber-soft);color:var(--sp-amber);font-size:11.5px}
.sp-review input:not([type=checkbox]),.sp-review select{height:32px;padding:0 9px;font:inherit;font-size:13px;color:var(--ink,#111318);
  background:var(--bg,#fff);border:1px solid var(--line-strong,#d5dae3);border-radius:7px;max-width:100%}
.sp-review input[aria-invalid="true"]{border-color:var(--sp-amber);box-shadow:0 0 0 2px var(--amber-stroke,rgba(217,119,6,.24))}
.sp-review .sp-block{padding:0 16px 12px}
.sp-review .sp-caption{display:block;margin:0 0 6px;font-size:11.5px;color:var(--subtle,#8b93a2)}
.sp-review .sp-chips{display:flex;flex-wrap:wrap;gap:6px}
.sp-review .sp-block>.sp-chips{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr))}
.sp-review .sp-block>.sp-chips>.sp-chip{min-width:0}
.sp-review .sp-chip{flex:none}
.sp-review .sp-chip-text{min-width:0}
.sp-review .sp-chip{display:inline-flex;align-items:center;gap:7px;max-width:100%;padding:3px 11px 3px 3px;border-radius:999px;
  border:1px solid var(--line-strong,#d5dae3);background:var(--card,#fff);text-align:left}
.sp-review .sp-chip:hover{background:var(--surface-hover,#f0f2f6)}
.sp-review .sp-chip[data-on]{border-color:var(--blue,#266df0);box-shadow:0 0 0 2px var(--blue-stroke,rgba(38,109,240,.22))}
.sp-review .sp-chip[data-side=unknown]{border-style:dashed;border-color:var(--sp-amber)}
.sp-review .sp-chip-text{display:grid;line-height:1.3}
.sp-review .sp-chip b{font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sp-review .sp-chip small{font-size:10.5px;color:var(--subtle,#8b93a2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sp-review .sp-chip-sm{padding:2px 9px 2px 2px;gap:5px}
.sp-review .sp-chip-sm b{font-size:12px}
.sp-review .sp-dot,.sp-review .sp-avatar{display:grid;place-items:center;flex:none;font-weight:600;border:1px solid var(--line,#e6e9ef);
  background:var(--card,#fff);color:var(--muted,#5c6370)}
.sp-review .sp-dot{width:24px;height:24px;border-radius:50%;font-size:11px}
.sp-review .sp-avatar{width:34px;height:34px;padding:0;border-radius:7px;font-size:13px}
.sp-review [data-side=out]>.sp-dot,.sp-review .sp-avatar[data-side=out],.sp-review .sp-dot[data-side=out]{background:var(--blue,#266df0);border-color:var(--blue,#266df0);color:#fff}
.sp-review .sp-dot[data-side=third],.sp-review .sp-avatar[data-side=third]{background:var(--sp-purple-soft);border-color:var(--purple-stroke,rgba(124,92,255,.22));color:var(--sp-purple)}
.sp-review .sp-dot[data-side=unknown]{border-style:dashed;border-color:var(--sp-amber);color:var(--sp-amber)}
.sp-review .sp-legend{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 10px;padding:0 16px 8px;font-size:11.5px;color:var(--muted,#5c6370)}
.sp-review .sp-legend>span:first-child{display:inline-flex;align-items:center;gap:4px}
.sp-review .sp-key{width:10px;height:10px;border-radius:3px;border:1px solid var(--line-strong,#d5dae3);background:var(--card,#fff)}
.sp-review .sp-key+.sp-key,.sp-review .sp-key:not(:first-child){margin-left:8px}
.sp-review .sp-key[data-side=out]{background:var(--sp-out);border-color:var(--blue-stroke,rgba(38,109,240,.22))}
.sp-review .sp-key[data-side=third]{background:var(--sp-purple-soft);border-color:var(--purple-stroke,rgba(124,92,255,.22))}
.sp-review .sp-rows{flex:1 0 auto;min-height:160px;margin:0;padding:4px 10px 12px;list-style:none;background:var(--surface,#f8f9fb);border-top:1px solid var(--line,#e6e9ef)}
.sp-review .sp-nav{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px 8px;margin:8px 0;font-size:11.5px;color:var(--subtle,#8b93a2)}
.sp-review .sp-nav b{font-size:11.5px;color:var(--blue,#266df0);font-weight:500}
.sp-review .sp-empty{padding:24px;text-align:center;color:var(--subtle,#8b93a2)}
.sp-review .sp-sep{text-align:center;margin:14px 0 10px}
.sp-review .sp-sep-btn{border:0;padding:2px 9px;border-radius:5px;font-size:11px;color:var(--subtle,#8b93a2);background:transparent}
.sp-review .sp-sep-btn:hover{background:var(--surface-hover,#f0f2f6)}
.sp-review .sp-sep:not([data-scene=talk]) .sp-sep-btn{background:var(--line-soft,#f0f2f6);color:var(--muted,#5c6370)}
.sp-review .sp-sep[data-warn] .sp-sep-btn{background:var(--sp-amber-soft);color:var(--sp-amber)}
.sp-review .sp-row{display:flex;gap:8px;align-items:flex-start;margin:0 0 12px;cursor:pointer}
.sp-review .sp-row[data-side=out]{flex-direction:row-reverse}
.sp-review .sp-row[data-side=unknown]{justify-content:center}
.sp-review .sp-body{max-width:74%;display:flex;flex-direction:column;align-items:flex-start}
.sp-review .sp-row[data-side=out] .sp-body{align-items:flex-end}
.sp-review .sp-row[data-side=unknown] .sp-body{max-width:86%;align-items:center}
.sp-review .sp-meta{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 6px;margin:0 2px 3px;font-size:11px;color:var(--subtle,#8b93a2)}
.sp-review .sp-row[data-side=out] .sp-meta{justify-content:flex-end}
.sp-review .sp-meta b{font-size:11.5px;font-weight:600;color:var(--muted,#5c6370)}
.sp-review .sp-tag{padding:0 5px;border-radius:4px;font-size:10.5px;background:var(--line-soft,#f0f2f6)}
.sp-review .sp-warn{color:var(--sp-amber);background:var(--sp-amber-soft)}
.sp-review .sp-ok{color:var(--green,#18a058);background:var(--green-soft,rgba(24,160,88,.09))}
.sp-review .sp-on{color:var(--blue,#266df0);background:var(--blue-soft,rgba(38,109,240,.09))}
.sp-review .sp-bubble{position:relative;min-width:40px;padding:8px 11px;border-radius:6px;font-size:14px;line-height:1.6;white-space:pre-wrap;
  overflow-wrap:anywhere;color:var(--ink,#111318);background:var(--card,#fff);border:1px solid var(--line,#e6e9ef)}
.sp-review .sp-bubble::before{content:"";position:absolute;top:11px;border:6px solid transparent}
.sp-review .sp-row:is([data-side=in],[data-side=third]) .sp-bubble::before{left:-12px;border-right-color:var(--card,#fff)}
.sp-review .sp-row[data-side=out] .sp-bubble{background:var(--sp-out);border-color:var(--blue-stroke,rgba(38,109,240,.22))}
.sp-review .sp-row[data-side=out] .sp-bubble::before{right:-12px;border-left-color:var(--sp-out)}
.sp-review .sp-row[data-side=third] .sp-bubble{border-color:var(--purple-stroke,rgba(124,92,255,.22))}
.sp-review .sp-row[data-side=unknown] .sp-bubble{border:1.5px dashed var(--sp-amber)}
.sp-review .sp-row[data-excluded] .sp-bubble{opacity:.6}
.sp-review .sp-row[data-selected] .sp-bubble{box-shadow:0 0 0 2px var(--blue-stroke,rgba(38,109,240,.22))}
.sp-review .sp-row[data-picked] .sp-bubble{box-shadow:0 0 0 2px var(--blue,#266df0)}
.sp-review .sp-row[data-target] .sp-bubble{box-shadow:0 0 0 3px var(--amber-stroke,rgba(217,119,6,.35))}
.sp-review .sp-tools{display:flex;flex-wrap:wrap;gap:4px;margin-top:5px}
.sp-review .sp-pick{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:6px}
.sp-review .sp-pill{height:28px;padding:0 12px;border-radius:14px;border:1px solid var(--line-strong,#d5dae3);background:var(--bg,#fff);color:var(--muted,#5c6370);font-size:12px}
.sp-review .sp-pill-out{color:var(--blue,#266df0);border-color:var(--blue-stroke,rgba(38,109,240,.22))}
.sp-review .sp-panel{flex:none;max-height:56%;overflow:auto;padding:12px 16px;border-top:1px solid var(--line-strong,#d5dae3);
  background:var(--bg,#fff);box-shadow:0 -8px 20px rgba(17,19,24,.06)}
.sp-review .sp-form{display:grid;gap:9px}
.sp-review .sp-form-head{position:sticky;top:-12px;z-index:1;display:flex;align-items:center;gap:8px;margin:-12px -16px 0;padding:12px 16px 6px;background:var(--bg,#fff)}
.sp-review .sp-form-head b{flex:1;font-size:13.5px}
.sp-review .sp-pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:9px}
.sp-review .sp-quick{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none;padding:2px;margin:-2px}
.sp-review .sp-quick>*{flex:none}
.sp-review .sp-link-blue{color:var(--blue,#266df0)}
.sp-review .sp-field{display:grid;gap:4px}
.sp-review .sp-field>span{font-size:11.5px;color:var(--muted,#5c6370)}
.sp-review .sp-field>input,.sp-review .sp-field>select{width:100%}
.sp-review .sp-check{display:flex;align-items:center;gap:6px;font-size:12.5px}
.sp-review .sp-seg{display:grid;grid-template-columns:repeat(auto-fit,minmax(64px,1fr));gap:4px}
.sp-review .sp-seg-btn{height:30px;border-radius:7px;border:1px solid var(--line,#e6e9ef);background:var(--bg,#fff);color:var(--muted,#5c6370);font-size:12.5px}
.sp-review .sp-seg-btn[data-on]{border-color:var(--blue,#266df0);background:var(--blue-soft,rgba(38,109,240,.09));color:var(--blue,#266df0);font-weight:600}
.sp-review .sp-pickbar{flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:8px 16px;border-top:1px solid var(--blue-stroke,rgba(38,109,240,.22));
  background:var(--blue-soft,rgba(38,109,240,.09));font-size:12.5px}
.sp-review .sp-pickbar b{margin-right:auto;color:var(--blue,#266df0)}
.sp-review .sp-foot{flex:none;display:grid;gap:8px;padding:10px 16px 14px;border-top:1px solid var(--line,#e6e9ef)}
.sp-review .sp-status{display:grid;gap:2px;justify-items:start;font-size:12px}
.sp-review .sp-status:not(:has(:not([hidden]):not(:empty))){display:none}
.sp-review .sp-actions{display:flex;align-items:center;gap:8px}
.sp-review .sp-summary{flex:1;font-size:11.5px;color:var(--subtle,#8b93a2)}
.sp-review .sp-quick-view{padding:4px 16px 16px;display:grid;gap:12px}
.sp-review .sp-quick-card{display:grid;gap:12px;padding:14px;border-radius:10px;border:1px solid var(--line,#e6e9ef);background:var(--surface,#f8f9fb)}
.sp-review .sp-quick-card>.sp-tag{justify-self:start;font-size:11.5px;padding:2px 8px}
.sp-review .sp-quick-headline{font-size:15px;font-weight:600;line-height:1.5;color:var(--heading,var(--ink));overflow-wrap:anywhere}
.sp-review .sp-quick-list{display:grid;gap:8px}
.sp-review .sp-quick-item{display:grid;gap:7px;padding:10px 12px;border-radius:8px;border:1px solid var(--line,#e6e9ef);background:var(--card,#fff)}
.sp-review .sp-quick-item-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.sp-review .sp-quick-item-head b{font-size:13px;color:var(--heading,var(--ink));overflow-wrap:anywhere}
.sp-review .sp-quick-item-head .sp-muted{margin-left:auto}
.sp-review .sp-quick-samples{display:grid;gap:5px}
.sp-review .sp-quick-sample{margin:0;padding:6px 10px;border-radius:6px;border-left:2px solid var(--line-strong,#d5dae3);background:var(--surface,#f8f9fb);color:var(--ink,#111318);font-size:13px;line-height:1.5;overflow-wrap:anywhere}
.sp-review .sp-quick-item[data-side=out] .sp-quick-sample{background:var(--sp-out);border-left-color:var(--blue,#266df0)}
.sp-review .sp-quick-actions{display:flex;flex-wrap:wrap;gap:8px;padding-top:4px}
.sp-review .sp-quick-actions .sp-btn{min-height:40px;min-width:96px;padding:0 16px;font-size:13.5px;flex:1 1 120px}
@media(pointer:coarse){.sp-review .sp-btn{min-height:40px;height:auto}.sp-review .sp-small{min-height:32px}
  .sp-review input:not([type=checkbox]),.sp-review select{height:40px;font-size:16px}}
@media(max-width:480px){dialog.sp-review{width:100vw;max-width:100vw;height:94dvh;margin:auto 0 0;border-radius:14px 14px 0 0}}
`;
}

// Keep a compressed clip only while its original File is retained by a draft.
// No persistent browser storage and no upload until the worker has finished.
const compressedRecordings = new WeakMap();
function needsRecordingCompression(file) { return file.size > 30 * 1024 * 1024; }

// Some file pickers omit the MIME type for M4A. The server still checks magic bytes and decodes the file.
function recordingBody(file) {
  if (typeof file.type !== 'string' || /^(audio\/|application\/(octet-stream|ogg)$)/i.test(file.type)) return file;
  return new File([file], file.name, { type: 'application/octet-stream', lastModified: file.lastModified });
}

function runRecordingWorker(file, signal, progress) {
  return new Promise((resolve, reject) => {
    const worker = new Worker('/sales/team-static/recording-worker.js', { type: 'module' });
    let timer;
    function finish(result) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      worker.terminate();
      if (signal?.aborted) reject(signal.reason || new Error('已停止上传。'));
      else resolve(result);
    }
    const cancel = () => finish({ failed: true });
    const watchdog = () => {
      clearTimeout(timer);
      timer = setTimeout(cancel, 120000);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    worker.onerror = worker.onmessageerror = cancel;
    worker.onmessage = ({ data }) => {
      if (Number.isInteger(data.percent)) {
        watchdog();
        progress?.('压缩中 ' + data.percent + '%');
      } else finish(data);
    };
    watchdog();
    try { worker.postMessage(file); } catch { cancel(); }
  });
}

async function prepareRecording(file, extension, signal, progress) {
  const limit = 100 * 1024 * 1024;
  if (signal?.aborted) throw signal.reason || new Error('已停止上传。');
  if (file.size > 300 * 1024 * 1024) throw new Error('录音文件不能超过 300 MB。');
  if (!needsRecordingCompression(file)) return { file, extension };
  const cached = compressedRecordings.get(file);
  if (cached) return cached;
  progress?.('正在检查录音…');
  const result = await runRecordingWorker(file, signal, progress).catch(() => ({ failed: true }));
  if (signal?.aborted) throw signal.reason || new Error('已停止上传。');
  if (result.tooLong) throw new Error('录音超过 4 小时，请分段后上传。');
  if (result.blob?.size > 0 && result.blob.size < file.size && result.blob.size <= limit) {
    const compressed = { file: result.blob, extension: result.extension };
    compressedRecordings.set(file, compressed);
    return compressed;
  }
  if (file.size > limit) throw new Error(result.failed
    ? '本机无法压缩这条录音，请用新版电脑浏览器上传或先将文件压缩至 100 MB 以内。'
    : '录音压缩后仍超过 100 MB，请分段上传。');
  return { file, extension, fallback: !!result.failed };
}

function recordingUploadError(error) {
  if (error.status === 413) return '录音超过上传入口限制，请核对文件大小和网关配置（上限 100 MB）。';
  if (error.status === 415) return '录音内容与格式不符或不受支持，请换用 M4A 或 MP3 文件。';
  if (error.status === 422) return '录音无法完整解码或超过 4 小时，请检查后重试。';
  if ([408, 504].includes(error.status) || error.code === 'REQUEST_TIMEOUT')
    return '录音上传超时，请先核对是否已入档，再重试。';
  return error.message || '录音上传未确认，请先核对附件。';
}


const mobileAudioTypes = ['m4a', 'mp3', 'wav', 'aac', 'amr', 'ogg'];
const mobileAudioAccept = mobileAudioTypes.map(type => '.' + type).join(',') + ',audio/*';
function mobileAudioExtension(file) {
  const type = /\.([a-z0-9]+)$/i.exec(file?.name)?.[1]?.toLowerCase();
  if (!file?.size) throw new Error('录音文件为空，请重新选择');
  if (file.size > 300 * 1024 * 1024) throw new Error('录音文件不能超过 300 MB');
  if (!mobileAudioTypes.includes(type)) throw new Error('请选择 ' + mobileAudioTypes.join(' / ') + ' 格式的录音');
  return type;
}
async function uploadRecordingFile({ file, extension, id, signal, request, progress, occurredAt }) {
  const ready = needsRecordingCompression(file)
    ? await prepareRecording(file, extension, signal, progress) : { file, extension };
  if (signal.aborted) throw signal.reason || new Error('已停止上传。');
  if (needsRecordingCompression(file)) progress?.(ready.fallback ? '压缩不可用，上传原件' : '上传中');
  const params = new URLSearchParams({ extension: ready.extension, ...(occurredAt && { occurredAt }) });
  const receipt = await request('/customers/' + encodeURIComponent(id) + '/recordings?' + params, {
    method: 'POST', body: recordingBody(ready.file), signal, timeoutMs: 600000,
  });
  if (!receipt?.recording?.recordingId) throw new Error('录音回执不完整，请先核对附件');
  return receipt;
}
// Keep the product's per-person six uploads/minute limit. The server performs
// content deduplication; do not assume equal filenames mean equal recordings.
async function uploadMobileClips({ files, id, request, signal, progress }) {
  const failed = [], saved = [];
  if (!files.length || signal.aborted) return { failed,saved };
  if (files.length > 6) throw new Error('每分钟最多上传 6 段录音，请分批选择');
  for (const [index,file] of files.entries()) {
    if (signal.aborted) break;
    progress?.(index + 1,files.length);
    let extension;
    try { extension = mobileAudioExtension(file); }
    catch (error) { failed.push({name:file.name,message:error.message}); continue; }
    try {
      const result = await uploadRecordingFile({ file, extension, id, request, signal,
        progress: stage => progress?.(index + 1, files.length, stage) });
      if (signal.aborted) break;
      saved.push(result);
    } catch (error) {
      if (signal.aborted) break;
      if ([401,403,404].includes(error.status)) throw error;
      failed.push({ file, name:file.name, message:recordingUploadError(error) });
      if (error.status === 429) {
        for (const pending of files.slice(index+1)) failed.push({file:pending,name:pending.name,message:'达到上传频率上限，请稍后再试'});
        break;
      }
    }
  }
  return { failed,saved };
}


function callLabel(slot) {
  return ({ pending:'待补录', later:'稍后补录', none:'无录音', noted:'已速记', ready:'已补全',
    processing:'转写中', review:'待核对发言人', failed:'转写失败' })[slot?.status] || '待补录';
}
function callTime(iso) {
  return new Date(Date.parse(iso) + 8*3600000).toISOString().slice(0,16).replace('T',' ');
}
function callDuration(seconds) {
  const total = Math.round(seconds);
  return total > 0 ? (total >= 60 ? Math.floor(total/60)+'分' : '')+(total%60)+'秒' : '时长未知';
}

// Timeline-only placement. Preserve the independent attachment list and the original rows.
function positionRows(rows, slots = []) {
  if (!slots.length) return rows;
  const groups = new Map(), audio = new Map(), bound = new Set();
  for (const slot of slots) {
    if (!groups.has(slot.anchor)) groups.set(slot.anchor,[]);
    groups.get(slot.anchor).push(slot);
    slot.recordingIds.forEach(id => bound.add(id));
  }
  for (const row of rows) {
    const rec = row.rec || row.recording;
    if (rec) audio.set(rec.recordingId,row);
  }
  const result = [];
  for (const row of rows) {
    if (bound.has((row.rec || row.recording)?.recordingId)) continue;
    const message = row.message || row;
    const items = groups.get(message.id) || [];
    function append(slot) {
      result.push({ key:'slot:'+slot.id, slot, original:message, at:slot.at, occurredAt:slot.at });
      for (const id of slot.recordingIds) if (audio.has(id)) {
        result.push({ ...audio.get(id), at:slot.at, occurredAt:slot.at, positioned:true });
      }
    }
    items.filter(s => s.side === 'before').forEach(append);
    if (!items.some(s => s.side === 'at')) result.push(row);
    items.filter(s => s.side !== 'before').forEach(append);
  }
  return result;
}

function fileCallDate(name) {
  const m = /(?:^|\D)(20\d\d)[_.年-]?(\d\d)[_.月-]?(\d\d)[日_T .-]*(\d\d)[:._-]?(\d\d)(?:[:._-]?(\d\d))?(?!\d)/.exec(name || '');
  if (!m) return '';
  const local = m[1]+'-'+m[2]+'-'+m[3]+'T'+m[4]+':'+m[5];
  const stamp = Date.parse(local+':'+(m[6]||'00')+'+08:00');
  return Number.isFinite(stamp) && callTime(new Date(stamp).toISOString()).replace(' ','T') === local ? local : '';
}

function callMatch(slot, seconds, iso) {
  const delta = seconds && slot.seconds ? Math.abs(seconds-slot.seconds) : null;
  const dayMismatch = iso && callTime(iso).slice(0,10) !== callTime(slot.at).slice(0,10);
  const gap = iso && !slot.estimated ? Math.abs(Date.parse(iso)-Date.parse(slot.at))/60000 : null;
  const warnings = [];
  if (dayMismatch) warnings.push('日期不同');
  if (gap > 30 && !dayMismatch) warnings.push('时间相差超过半小时');
  if (delta > 10) warnings.push('时长相差约 '+Math.round(delta)+' 秒');
  return { score:(dayMismatch ? 100000 : 0) + (delta ?? 1000) + Math.min(gap ?? 10,240),
    hint:warnings.join('，') || (delta != null ? '时长相差约 '+Math.round(delta)+' 秒' : '请核实时间和内容'), warn:!!warnings.length };
}

function callElement(tag, text, cls) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function callButton(label, run, cls) {
  const button = callElement('button',label,cls);
  button.type = 'button';
  button.addEventListener('click',e => { e.stopPropagation(); run(e); });
  return button;
}
function callDialog(title,signal) {
  const dialog = callElement('dialog',null,'call-edit');
  const head = callElement('div',null,'call-line');
  const close = callButton('关闭',()=>dialog.close());
  const body = callElement('div',null,'call-form');
  const error = callElement('small');
  error.setAttribute('role','alert');
  head.append(callElement('strong',title),close);
  dialog.append(head,body,error);
  (document.querySelector('.sales-native') || document.body).append(dialog);
  const leave = () => dialog.close();
  signal?.addEventListener('abort',leave,{once:true});
  dialog.addEventListener('close',()=>{
    signal?.removeEventListener('abort',leave);
    dialog.remove();
  },{once:true});
  dialog.addEventListener('cancel',event=>{if(close.disabled)event.preventDefault();});
  dialog.showModal();
  async function busy(work) {
    if (close.disabled || signal?.aborted) return;
    const controls = [...dialog.querySelectorAll('input,select,button,textarea')].filter(item=>!item.disabled);
    controls.forEach(item=>{item.disabled=true;});
    error.textContent = '';
    try { await work(); }
    catch (failure) { error.textContent = failure.message || '保存失败，请重试'; }
    finally { controls.forEach(item=>{item.disabled=false;}); }
  }
  return {dialog,body,error,busy};
}

async function saveCall({request,id,signal}, input, file, occurredAt, progress) {
  const base = '/customers/'+encodeURIComponent(id);
  if(input.speakerReview){
    const {speakerReview,...position}=input;
    return request(base+'/speaker-review',{method:'POST',json:{...speakerReview,position},signal,timeoutMs:75000});
  }
  if (file) {
    const result = await uploadRecordingFile({request,id,signal,file,extension:mobileAudioExtension(file),occurredAt,progress});
    input = {...input, recordingId:result.recording.recordingId};
  }
  try {
    return await request(base+'/call-positions',{method:'POST',json:input,signal});
  } catch (error) {
    if (file) throw new Error('录音已入档，位置未保存。请刷新后从已有录音关联。'+error.message);
    throw error;
  }
}

async function finishDraftCalls(rows,receipt,options) {
  const failures = [];
  for (const {index,anchor} of receipt.callAnchors || []) {
    const row = rows[index], staged = row?.callDraft;
    if (!staged || !screenshotCall(row.content) || options.signal?.aborted) continue;
    try {
      await saveCall(options,{ ...staged.input,id:'shot:'+anchor,version:0 },staged.file,staged.occurredAt);
    } catch (error) { failures.push(error.message); }
  }
  for (const [index,row] of rows.entries()) {
    if (!row.insertDraft || options.signal?.aborted) continue;
    const {input,file,occurredAt}=row.insertDraft;
    const anchor=receipt.messageAnchors?.[index];
    if(!anchor){failures.push('请在已入档的聊天记录中手动插入通话。');continue;}
    try { await saveCall(options,{...input,anchor},file,occurredAt); }
    catch(error){failures.push(error.message);}
  }
  if (failures.length && !options.signal?.aborted) {
    void pageAlert('截图已入档。'+failures.length+' 条通话未补全，可从聊天记录继续添加。'+failures[0],{signal:options.signal});
  }
}

function openCallEditor(options) {
  const { request,id,signal,slot,anchor,side,files,stage,onDone,staged } = options;
  if (signal?.aborted) return;
  const {dialog,body,busy,error} = callDialog(slot ? slot.channel+' · '+callLabel(slot) : '插入沟通记录',signal);
  const channel = callElement('select');
  for (const name of ['手机通话','座机通话','线下沟通','其他录音']) channel.add(new Option(name,name));
  channel.setAttribute('aria-label','沟通方式');
  if(staged?.input?.channel)channel.value=staged.input.channel;
  if (!slot) body.append(channel);
  const stamp = slot?.at || anchor?.occurredAt || anchor?.originalTime;
  if(!stamp || !Number.isFinite(Date.parse(stamp))) {
    error.textContent='请先核对聊天记录时间';
    return;
  }
  const location=callElement('select');
  if(!slot && stage) {
    location.setAttribute('aria-label','插入位置');
    location.add(new Option('在这条消息之后','after'));
    location.add(new Option('在这条消息之前','before'));
    location.value=staged?.input?.side || 'after';
    body.append(location);
  }
  dialog.setAttribute('aria-label',slot ? '补充'+slot.channel : '插入沟通记录');
  const where = callElement('small',(slot?.seconds ? '截图时长 '+callDuration(slot.seconds)+' · ' : '')+
    '对话位置 '+callTime(stamp)+(slot?.estimated || !slot ? '（约）':''));
  body.append(where);
  if (options.context) body.append(callElement('small',options.context));
  const preview = callElement('audio');
  preview.controls = true;
  preview.hidden = true;
  let url, file, seconds;
  const release = () => { preview.pause(); if (url) URL.revokeObjectURL(url); url=null; };
  dialog.addEventListener('close',release,{once:true});
  const when = callElement('input');
  when.type = 'datetime-local';
  when.setAttribute('aria-label','实际通话时间（北京时间）');
  const hint = callElement('small');
  const attach = callButton(stage ? '确认选用，随截图提交' : '确认上传并关联',()=>submit('link',{file}),'primary');
  const choose = callElement('input');
  choose.type = 'file'; choose.accept = mobileAudioAccept+',.md';
  choose.setAttribute('aria-label','选择录音');
  const filename = callButton('点击选择或拖入录音 / MD 转写文档',()=>choose.click(),'call-drop');
  const info = callElement('div',null,'call-form');
  info.hidden = true;
  const localIso = () => when.value && new Date(when.value+':00+08:00').toISOString();
  function check() {
    const match = callMatch(slot || {at:stamp,estimated:true},seconds,localIso());
    hint.textContent = (seconds ? '录音 '+callDuration(seconds)+' · ':'')+match.hint;
    hint.dataset.warn = String(match.warn);
  }
  function pick(fileList) {
    if (!fileList?.length) return;
    if (fileList.length !== 1) { error.textContent='请为此位置选择一个文件，多段录音可依次追加。'; return; }
    if(isTranscriptFile(fileList[0])) {
      const position=slot?.id?{id:slot.id,version:slot.version}:anchor?
        {version:0,anchor:anchor.id,side:stage?location.value:side,channel:channel.value}:{version:0};
      openSpeakerReview({id,request,signal,file:fileList[0],position:stage?null:position,
        stage:stage?review=>{
          stage({label:fileList[0].name,review,input:{...position,speakerReview:review.input}});
          dialog.close();
        }:null,onSaved:()=>{dialog.close();onDone?.();}});
      return;
    }
    try { mobileAudioExtension(fileList[0]); } catch (e) { error.textContent=e.message; return; }
    release();
    file=fileList[0]; seconds=null;
    filename.textContent=file.name;
    error.textContent='';
    when.value=fileCallDate(file.name) || callTime(stamp).replace(' ','T');
    preview.onloadedmetadata=()=>{ if(Number.isFinite(preview.duration)) { seconds=preview.duration; check(); } };
    url=URL.createObjectURL(file); preview.src=url; preview.hidden=false;
    info.hidden=false; check();
  }
  choose.onchange=()=>pick(choose.files);
  dialog.ondragover=e=>{e.preventDefault();e.stopPropagation();};
  dialog.ondrop=e=>{e.preventDefault();e.stopPropagation();if(!choose.disabled)pick(e.dataTransfer.files);};
  when.onchange=check;
  info.append(preview,callElement('small','核实实际通话时间（北京时间），可修改文件名或聊天位置提供的参考时间'),when,hint,attach);
  body.append(filename,choose,info);
  if(staged?.review && stage)body.append(callButton('继续核对 MD 发言人',()=>openSpeakerReview({
    id,request,signal,staged:staged.review,stage:review=>{
      stage({...staged,review,input:{...staged.input,speakerReview:review.input}});dialog.close();
    }})));
  if (files?.length) pick(files);
  else if (staged?.file) {pick([staged.file]);when.value=callTime(staged.occurredAt).replace(' ','T');check();}
  function submit(action, extra={}) {
    void busy(async()=>{
      const input = {action, version:slot?.version || 0,...(slot?.id ? {id:slot.id} :
        anchor ? {anchor:anchor.id,side:stage?location.value:side,channel:channel.value} : {}),...extra};
      delete input.file;
      if (action==='link' && note.value.trim()) input.note=note.value.trim();
      const occurredAt = extra.file ? localIso() : null;
      if (extra.file && !occurredAt) throw new Error('请核实通话时间');
      if (extra.file && !await pageConfirm('确认关联 '+extra.file.name+'？\n'+callTime(occurredAt)+' · '+hint.textContent,
        {okLabel:'确认关联',signal})) return;      if (stage) stage({input,file:extra.file,occurredAt,label:extra.file?.name || (extra.recordingId ? '已选已有录音' : '') ||
        ({none:'无录音',later:'稍后补录',note:'已填速记',pending:'待补录'})[action]});
      else {
        delete input.label;
        error.textContent='正在保存，请勿离开…';
        await saveCall(options,input,extra.file,occurredAt,text=>{error.textContent=text;});
        onDone?.();
      }
      dialog.close();
    });
  }
  const existing = callElement('div',null,'call-form');
  body.append(existing);
  const current = slot?.recordingIds || [];
  if(slot?.status==='failed')existing.append(callButton('重试失败的转写',()=>void busy(async()=>{
    const base='/customers/'+encodeURIComponent(id)+'/followups/transcript';
    for(const recordingId of current) {
      const row=await request(base+'?recordingId='+encodeURIComponent(recordingId),{signal});
      if(row.state!=='failed')continue;
      if(!row.canRetry)throw new Error('当前转写不可重试，请核实配置');
      await request(base,{method:'POST',json:{recordingId,version:row.version,action:'retry'},signal});
    }
    dialog.close();onDone?.();
  })));
  for (const [i,recordingId] of current.entries()) existing.append(callButton('解除第 '+(i+1)+' 段关联',async()=>{
    if (await pageConfirm('仅解除关联，原录音仍保留在客户附件中。',{okLabel:'解除关联',signal})) submit('unlink',{recordingId});
  }));
  const lookup=callButton('关联已有录音',()=>void busy(async()=>{
    const data = await request('/customers/'+encodeURIComponent(id)+'/evidence?limit=1',{signal});
    const used=new Set((data.positions||[]).flatMap(p=>p.recordingIds));
    const matches=(data.recordings||[]).filter(r=>!used.has(r.recordingId)).map(rec=>({
      rec,...callMatch(slot||{at:stamp,estimated:true},rec.duration,rec.occurredAt)
    })).sort((a,b)=>a.score-b.score);
    // Use only this customer's authorized transcript excerpts. Topic overlap is a hint, never proof.
    const topics = ['招生','获客','预算','报名','演示','试听','课程','价格','定金','付款','合伙人','校区','老师','时间','短视频','培训','合同'];
    const relevant=topics.filter(word=>options.context?.includes(word));
    if (relevant.length) {
      await Promise.all(matches.slice(0,5).map(async item=>{
        if(item.rec.state!=='ready')return;
        try {
          const excerpt=await request('/customers/'+encodeURIComponent(id)+'/followups/transcript?recordingId='+
            encodeURIComponent(item.rec.recordingId),{signal});
          const shared=relevant.filter(word=>excerpt.lines.some(line=>line.text.includes(word)));
          if(shared.length){item.hint+=' · 话题相符：'+shared.join('、');item.score-=Math.min(20,shared.length*5);}
        }catch { /* keep time and duration matching when a transcript cannot be read */ }
      }));
      matches.sort((a,b)=>a.score-b.score);
    }
    const list=callElement('div',null,'call-form');
    for (const {rec,hint} of matches) {
      const label=callTime(rec.occurredAt)+' · '+(rec.kind==='markdown'?'MD 转写':callDuration(rec.duration));
      list.append(callButton(label+' · '+hint,async()=>{
        if(await pageConfirm('确认关联此录音？\n'+label+'\n'+hint,{okLabel:'确认关联',signal})) submit('link',{recordingId:rec.recordingId});
      }));
    }
    if (!matches.length) list.append(callElement('small','暂无未关联录音'));
    lookup.replaceWith(list);
  }));
  body.append(lookup);
  const note=callElement('textarea');
  note.maxLength=1000; note.rows=2; note.placeholder='销售速记（仅作背景，不能作为客户原话）';
  note.value=staged?.input?.note ?? slot?.note ?? '';
  body.append(note,callButton('保存速记',()=>submit('note',{note:note.value})));
  const buttons=callElement('div',null,'call-line');
  if (!current.length) buttons.append(callButton('稍后补录',()=>submit('later')),callButton('无录音',()=>submit('none')));
  if (slot?.id && slot.side !== 'at') {
    buttons.append(callButton('调整位置',()=>void busy(async()=>{
      const list=callElement('div',null,'call-form');
      body.append(list);
      let cursor='';
      const more=callButton('更早的记录',()=>void busy(load));
      async function load() {
        const data=await request('/customers/'+encodeURIComponent(id)+'/evidence?limit=30'+(cursor ? '&cursor='+encodeURIComponent(cursor) : ''),{signal});
        for(const msg of data.messages) {
          const row=callElement('div',null,'call-line');
          row.append(callElement('small',callTime(msg.occurredAt)+' '+msg.content.slice(0,40)));
          for (const side of ['before','after']) row.append(callButton(side==='before'?'之前':'之后',()=>submit('move',{anchor:msg.id,side})));
          list.append(row);
        }
        cursor=data.nextCursor;
        if (cursor) list.append(more); else more.remove();
      }
      await load();
    })));
    if (!current.length) buttons.append(callButton('移除此占位',async()=>{
      if(await pageConfirm('确认移除这条手动记录及其速记？',{okLabel:'确认移除',signal}))submit('remove');
    }));
  }
  if(stage && staged)buttons.append(callButton('清除选择',()=>{stage(null);dialog.close();}));
  body.append(buttons);
}

function callDraftSlot(row) {
  return {...screenshotCall(row.content),at:row.time && Number.isFinite(Date.parse(row.time)) ?
    new Date(row.time).toISOString() : row.originalTime, estimated:row.estimated,recordingIds:[]};
}

function callRowContext(messages,slot) {
  const i=messages.findIndex(row=>row.id===slot.anchor);
  if(i<0) return '';
  const before=messages[i-(slot.side==='after'?0:1)], after=messages[i+(slot.side==='before'?0:1)];
  return [before && '前一句 · '+before.content.slice(0,80),after && '后一句 · '+after.content.slice(0,80)].filter(Boolean).join('  /  ');
}

function batchCalls({rows,stage,signal,files}) {
  const {body,busy,dialog,error}=callDialog('批量添加录音 · 核对后随截图提交',signal);
  const options=rows.filter(r=>screenshotCall(r.content)&&!r.callDraft);
  if(!options.length){body.append(callElement('small','本批通话均已选择，请在对应气泡修改。'));return;}
  const picker=callElement('input');
  picker.type='file';picker.multiple=true;picker.accept=mobileAudioAccept;
  const list=callElement('div',null,'call-form');
  const confirm=callButton('确认选用',()=>{
    const used=new Set(), chosen=[];
    for(const {select,file,when} of pairs) {
      if (!select.value) continue;
      if (used.has(select.value)) {error.textContent='同一次通话选了多个文件，请核对后逐段追加。';return;}
      if (!when.value) {error.textContent='请核对实际通话时间';return;}
      used.add(select.value);
      chosen.push([options[Number(select.value)],{input:{action:'link'},file,label:file.name,
        occurredAt:new Date(when.value+':00+08:00').toISOString()}]);
    }
    if(!chosen.length){error.textContent='请先选择对应的通话';return;}
    for(const [row,value] of chosen)stage(row,value);
    dialog.close();
  },'primary');
  body.append(callElement('small','选择或拖入录音。按时长和文件名时间推荐，核对北京时间和上下文后确认。'),picker,list,confirm);
  let pairs=[];
  function pair(input) {
    void busy(async()=>{
      list.replaceChildren();pairs=[];
      for (const file of input) {
        mobileAudioExtension(file);
        const player=callElement('audio');
        player.controls=true;
        const url=URL.createObjectURL(file);
        dialog.addEventListener('close',()=>{player.pause();URL.revokeObjectURL(url);},{once:true});
        const ready=new Promise(resolve=>{
          player.onloadedmetadata=player.onerror=()=>resolve();
          setTimeout(resolve,2500);
        });
        player.src=url;
        await ready;
        if(!dialog.open)return;
        const time=fileCallDate(file.name);
        const seconds=Number.isFinite(player.duration)?player.duration:null;
        const ranked=options.map((row,i)=>({row,i,...callMatch(callDraftSlot(row),seconds,time&&time+':00+08:00')}))
          .sort((a,b)=>a.score-b.score);
        const select=callElement('select'),when=callElement('input');
        when.type='datetime-local';
        select.add(new Option('跳过，稍后补录',''));
        for(const {row,i,hint} of ranked) {
          const prev=rows[rows.indexOf(row)-1]?.content || '首条';
          select.add(new Option(callTime(callDraftSlot(row).at)+' · '+row.content+' · '+prev.slice(0,18)+' · '+hint,String(i)));
        }
        if (ranked.length && seconds && ranked[0].row && screenshotCall(ranked[0].row.content).seconds &&
            !ranked[0].warn && (!ranked[1] || ranked[1].score-ranked[0].score>5)) select.value=String(ranked[0].i);
        select.onchange=()=>{when.value=time || (select.value ? callTime(callDraftSlot(options[+select.value]).at).replace(' ','T'):'');};
        select.onchange();
        pairs.push({select,file,when});
        list.append(callElement('strong',file.name+' · '+callDuration(seconds)),player,select,when);
      }
    });
  }
  picker.onchange=()=>pair([...picker.files]);
  dialog.ondragover=e=>e.preventDefault();
  dialog.ondrop=e=>{e.preventDefault();pair([...e.dataTransfer.files]);};
  if(files?.length)pair(files);
}

async function openPendingCall(slot,request,signal,onDone) {
  try {
    const id=slot.customerId;
    const messages=[];
    let cursor, current;
    do {
      const data=await request('/customers/'+encodeURIComponent(id)+'/evidence?limit=100'+
        (cursor?'&cursor='+encodeURIComponent(cursor):''),{signal});
      current=data.positions?.find(s=>s.id===slot.id);
      if(!current) throw new Error('通话记录已变化，请刷新');
      messages.unshift(...data.messages.reverse());
      cursor=data.nextCursor;
    } while(cursor && messages.findIndex(m=>m.id===slot.anchor)<1 && !signal?.aborted);
    if(signal?.aborted)return;
    openCallEditor({request,signal,id,slot:current,context:slot.name+' · '+callRowContext(messages,current),onDone});
  } catch(e) { if(!signal?.aborted)void pageAlert(e.message || '通话记录读取失败，请重试。',{signal}); }
}

function callPendingList({request,signal,onSelect,customerId}) {
  const {dialog,body,busy} = callDialog('待补录音',signal);
  void busy(async()=>{
    const data = await request(customerId ? '/customers/'+encodeURIComponent(customerId)+'/evidence?limit=1':'/pending-calls',{signal});
    const items = customerId ? (data.positions || []).filter(s=>['pending','later','failed'].includes(s.status))
      .map(s=>({...s,customerId,name:'当前客户'})) : data.items;
    if(!items.length) body.append(callElement('small','没有待补录音'));
    for(const slot of items) body.append(callButton(slot.name+' · '+callTime(slot.at)+' · '+slot.channel+' · '+
      (slot.seconds ? callDuration(slot.seconds)+' · ':'')+callLabel(slot),()=>{
        dialog.close();
        onSelect(slot);
      }));
  });
}

const businessTimezone = 'Asia/Shanghai';
const validClockTime = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

function validBusinessDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const instant = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+instant) && instant.toISOString().slice(0, 10) === value;
}

const formats = new Map();
function formatter(timezone) {
  if (!formats.has(timezone)) formats.set(timezone, new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }));
  return formats.get(timezone);
}

function dateInTimezone(value, timezone = businessTimezone) {
  if (value == null || value === '') return null;
  const at = new Date(value);
  if (!Number.isFinite(+at)) return null;
  const parts = Object.fromEntries(formatter(timezone).formatToParts(at).map(({ type, value }) => [type, value]));
  return [parts.year, parts.month, parts.day].join('-');
}

// 纯日期和无偏移的业务时间沿用字面日期，带偏移的时间按上海时区换日。
function crmBusinessDate(value) {
  if (typeof value !== 'string') return null;
  const date = value.slice(0, 10);
  if (!validBusinessDate(date)) return null;
  if (value === date) return date;
  if (!/^T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(value.slice(10))) return null;
  return dateInTimezone(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + '+08:00');
}

function instantForDate(date, time = '00:00', timezone = businessTimezone) {
  const target = Date.parse(date + 'T' + time + ':00Z');
  let instant = target;
  for (let attempt = 0; attempt < 4; attempt++) {
    const p = Object.fromEntries(formatter(timezone).formatToParts(instant).map(({ type, value }) => [type, value]));
    const represented = Date.parse(p.year + '-' + p.month + '-' + p.day + 'T' + p.hour + ':' + p.minute + ':' + p.second + 'Z');
    if (represented === target) return instant;
    instant += target - represented;
  }
  return instant;
}

const shiftBusinessDate = (date, days) =>
  new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

function localBusinessInstant(value, dateFor) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return value;
  if (!dateFor?.instant) return value + ':00+08:00';
  const time = dateFor.instant(value.slice(0, 10), value.slice(11));
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}


const bucketLabels = Object.freeze({ P0_URGENT: '等我回', P1_OVERDUE: '已逾期', P1_DUE: '今天跟进', P2_WAITING: '等客户', P3_CLOSED: '已结案', GRADE_UPDATE: '今日待更新' });
const stageLabels = Object.freeze({ new: '新客户', contacting: '跟进中', proposal: '方案沟通', appointed: '已预约', sleeping: '休眠', lost: '已结束', won: '已成交' });
const gradeLabels = Object.freeze({ S: 'S', A: 'A', B: 'B', C: 'C', pending: '待评估' });
const endReasons = Object.freeze({ refused: '明确拒绝', budget: '预算不符', irrelevant: '同行或广告', customer_deleted: '客户删好友' });
const tagKinds = Object.freeze({ need: '需求', budget: '预算', decision: '决策人', other: '其他' });
function tagCaption(kind) {
  return tagKinds[kind] || ({ channel: '渠道', product: '产品' })[kind] || kind;
}
const bucketReasons = Object.freeze({ terminal_closed: '已结案', sleeping_waiting: '等待唤醒', sleeping_overdue: '唤醒日已过',
  sleeping_due: '今天需唤醒', never_contacted: '尚未首联', returning: '回流待联系', contact_restricted: '客户已设勿扰',
  touched_today: '今日已跟进', follow_overdue: '跟进已逾期', follow_due: '今天需跟进', waiting: '等待客户回复' });

const sourceLabels = Object.freeze({ wecom: '企业微信', '企微存量导入': '企微存量导入', '企微扫码': '企微扫码',
  '视频号添加': '视频号添加', '企微客户联系': '企微客户联系', '企微本机会话认领': '企微本机会话认领' });

function sourceLabel(value) {
  if (value == null || !String(value).trim()) return '未记录';
  return Object.hasOwn(sourceLabels, value) ? sourceLabels[value] : value;
}

function customerListLines(card, now = Date.now()) {
  const { reason, dueDate } = card.actionBucket;
  const reasonText = bucketReasons[reason] || reason;
  const lines = [validBusinessDate(dueDate) ? reasonText + ' · 到期日 ' + dueText(dueDate, now) : reasonText];
  if (card.nextStep?.trim()) lines.push('下一步 · ' + card.nextStep);
  return lines;
}

function detailFieldText(field, value) {
  if (field === 'source') return sourceLabel(value);
  if (value == null || !String(value).trim()) return field === 'nextStep' || field === 'nextFollowAt' ? '未安排' : '—';
  return field === 'enteredAt' ? businessTimestamp(value) : value;
}

const customerPlanLabels = Object.freeze({ all:'全部', late:'逾期', today:'今天', wait:'等待', done:'完成', stop:'勿扰' });

function readFilters(search) {
  const p = new URLSearchParams(search);
  const option = (key, labels) => Object.hasOwn(labels, p.get(key)) ? p.get(key) : '';
  const result = {
    bucket: option('bucket', bucketLabels),
    stage: option('stage', stageLabels),
    grade: option('grade', gradeLabels),
    q: Array.from(p.get('q') || '').slice(0, 40).join(''),
  };
  for (const key of ['wecomAccount', 'ownerId', 'tag']) {
    const val = (p.get(key) || '').trim();
    if (val) result[key] = Array.from(val).slice(0, 80).join('');
  }
  if (!result.bucket && !result.ownerId && Object.hasOwn(customerPlanLabels,p.get('planBucket'))) {
    result.planBucket = p.get('planBucket');
    if (p.get('scope') === 'mine') result.scope = 'mine';
  }
  if (p.get('scope') === 'all') result.scope = 'all';
  if (p.get('focus') === 'saPipeline') result.focus = 'saPipeline';
  return result;
}

function filterParams(filters) {
  const query = new URLSearchParams();
  for (const key of ['bucket', 'stage', 'grade', 'q', 'wecomAccount', 'ownerId', 'tag']) {
    if (filters[key]) query.set(key, filters[key]);
  }
  if (filters.planBucket && !filters.bucket) {
    query.set('planBucket',filters.planBucket);
    if (filters.scope === 'mine') query.set('scope','mine');
  }
  if (filters.scope === 'all') query.set('scope','all');
  if (filters.focus === 'saPipeline') query.set('focus',filters.focus);
  return query;
}

function defaultBucket(counts) {
  return Object.keys(bucketLabels).find(key => counts[key] > 0) || 'P0_URGENT';
}

const shanghaiDay = (now = Date.now()) => dateInTimezone(now);
const nextBusinessDay = (now = Date.now()) => shiftBusinessDate(shanghaiDay(now), 1);
function addBusinessDays(dateStr, workdays = 1) {
  let cursor = validBusinessDate(dateStr) ? dateStr : shanghaiDay();
  let left = Math.max(0, Math.floor(workdays));
  while (left > 0) {
    cursor = shiftBusinessDate(cursor, 1);
    const weekday = new Date(cursor + 'T00:00:00Z').getUTCDay();
    if (weekday !== 0 && weekday !== 6) left--;
  }
  return cursor;
}
function extractTagGroups(customer) {
  const hasStructured = Array.isArray(customer?.customTags) || Array.isArray(customer?.productTags) || Array.isArray(customer?.systemTags);
  const systemTags = [];
  const productTags = [];
  const customTags = [];
  if (hasStructured) {
    for (const val of customer.systemTags || []) {
      const text = typeof val === 'string' ? val.trim() : String(val?.value || '').trim();
      if (text && !systemTags.includes(text)) systemTags.push(text);
    }
    for (const val of customer.productTags || []) {
      const text = typeof val === 'string' ? val.trim() : String(val?.value || '').trim();
      if (text && !productTags.includes(text)) productTags.push(text);
    }
    for (const val of customer.customTags || []) {
      const text = typeof val === 'string' ? val.trim() : String(val?.value || '').trim();
      if (text && !customTags.includes(text)) customTags.push(text);
    }
  }
  for (const tag of customer?.tags || []) {
    const val = String(tag?.value || '').trim();
    if (!val) continue;
    if (tag.kind === 'custom') {
      if (!customTags.includes(val)) customTags.push(val);
    } else if (tag.kind === 'product') {
      if (!productTags.includes(val)) productTags.push(val);
    } else if (!hasStructured || !Array.isArray(customer?.systemTags)) {
      const caption = tagCaption(tag.kind);
      const label = caption && caption !== val ? caption + ' · ' + val : val;
      if (!systemTags.includes(label)) systemTags.push(label);
    }
  }
  return { systemTags, productTags, customTags };
}
function lastUploadHint(customer, now = Date.now()) {
  const raw = customer?.lastUploadedAt;
  if (!raw) return null;
  const uploadDay = crmBusinessDate(raw) || dateInTimezone(raw);
  if (!validBusinessDate(uploadDay)) return null;
  const today = shanghaiDay(now);
  const days = Math.max(0, Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(uploadDay + 'T00:00:00Z')) / 86400000));
  return {
    days,
    stale: days >= 7,
    text: days === 0 ? '今日已传图' : days + ' 天未传图',
  };
}
function dueText(date, now = Date.now()) {
  if (!validBusinessDate(date)) return '未设置';
  if (date === shanghaiDay(now)) return '今天';
  if (date === nextBusinessDay(now)) return '明天';
  return Number(date.slice(5, 7)) + '月' + Number(date.slice(8)) + '日';
}

const eventClock = new Intl.DateTimeFormat('zh-CN', { timeZone: businessTimezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function businessTimestamp(value) {
  if (!value) return '未记录';
  if (validBusinessDate(value)) return value;
  // 旧数据中没有偏移量的时间也按上海业务时间读取。
  let instant = value;
  if (typeof value === 'string') {
    if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(value)) instant = value.replace(' ', 'T') + '+08:00';
    else if (!/(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) return '未记录';
  }
  const at = new Date(instant);
  return Number.isFinite(+at) ? shanghaiDay(at) + ' ' + eventClock.format(at) : '未记录';
}

function stageRequirement(stage) {
  if (stage === 'lost') return 'terminalReason';
  if (stage === 'sleeping') return 'wakeAt';
  if (stage === 'won') return 'deal';
  return null;
}

function stagePatch(stage, value, current, now = Date.now()) {
  if (!Object.hasOwn(stageLabels, stage)) throw new Error('请选择阶段。');
  const patch = { stage };
  switch (stageRequirement(stage)) {
    case 'terminalReason':
      if (!Object.hasOwn(endReasons, value)) throw new Error('请选择结束原因。');
      patch.terminalReason = value;
      break;
    case 'wakeAt':
      if (!validBusinessDate(value) || value < nextBusinessDay(now)) throw new Error('唤醒日最早为明天。');
      patch.wakeAt = value;
      break;
    case 'deal': throw new Error('请先登记成交。');
  }
  if (current.stage === 'sleeping' && stage !== 'sleeping') patch.wakeAt = null;
  return patch;
}

function customerErrorAction({ status, code }) {
  if (status === 404) return 'missing';
  if (code === 'CURSOR_INVALID') return 'firstPage';
  if (status === 409 && ['VERSION_CONFLICT', 'NO_SUGGESTION', 'SUGGESTION_CHANGED'].includes(code)) return 'refreshDetail';
  return 'message';
}

function planRestriction(customer) {
  if (customer.contactRestricted) return '客户限制联系，无法安排跟进计划。';
  return customer.terminalType ? '客户已结案，重新激活后才能安排跟进。' : '';
}

function createCustomerList(request, criteria, signal) {
  const filters = { ...criteria };
  let groupingUnavailable = false;
  let page;
  let pageCount = 0;
  async function fetchPage(cursor) {
    const params = filterParams(filters);
    if (cursor) {
      params.set('asOf', page.asOf);
      params.set('cursor', cursor);
    }
    return request('/customers?' + params, { signal });
  }
  async function first() {
    page = undefined;
    pageCount = 0;
    if (filters.focus || (filters.scope === 'all' && !filters.planBucket && !filters.bucket)) {
      // A board count must not acquire a default CRM bucket or lose its authorization filter.
      page = await fetchPage();
      if (!Array.isArray(page?.items)) throw new Error('客户名单暂时不可用。');
      pageCount = 1;
      return page;
    }
    if (filters.planBucket) {
      const all = filters.scope === 'all';
      try {
        let planned;
        try { planned = await fetchPage(); }
        catch (failure) {
          if (!all || signal?.aborted || failure.status !== 400 || failure.code !== 'INVALID_ARGUMENT') throw failure;
          filters.scope = '';
          planned = await fetchPage();
        }
        if (!Array.isArray(planned?.items)) throw new Error('客户列表暂时不可用。');
        if (Number.isSafeInteger(planned.planCounts?.[filters.planBucket])) {
          page = planned;
          pageCount = 1;
          return page;
        }
      } catch (error) {
        // Only an unsupported query can fall back. Never retry an authorization failure.
        if (signal?.aborted || error.status !== 400 || error.code !== 'INVALID_ARGUMENT') throw error;
      }
      if (signal?.aborted) return;
      groupingUnavailable = true;
      filters.planBucket = '';
      filters.scope = all ? 'all' : '';
    }
    const auto = !filters.bucket;
    filters.bucket ||= 'P0_URGENT';
    try {
      let data = await fetchPage();
      if (auto && defaultBucket(data.counts) !== filters.bucket) {
        filters.bucket = defaultBucket(data.counts);
        data = await fetchPage();
      }
      page = data;
      pageCount = 1;
      return page;
    } catch (error) {
      if (auto) filters.bucket = '';
      throw error;
    }
  }
  async function more() {
    if (!page?.nextCursor) return page;
    try {
      const data = await fetchPage(page.nextCursor);
      if (!Array.isArray(data?.items) || (filters.planBucket && !Number.isSafeInteger(data.planCounts?.[filters.planBucket])))
        throw new Error('客户列表分组已变化，请重新读取。');
      const cards = new Map(page.items.map(card => [card.id, card]));
      for (const card of data.items) cards.set(card.id, card);
      page = { ...data, items: [...cards.values()] };
      pageCount++;
      return page;
    } catch (error) {
      if (customerErrorAction(error) === 'firstPage') return first();
      throw error;
    }
  }
  return { first, more, filters, get page() { return page; }, get pageCount() { return pageCount; },
    get groupingUnavailable() { return groupingUnavailable; } };
}

function createCustomerDetail(request, id, signal) {
  const path = '/customers/' + encodeURIComponent(id);
  let detail;
  async function load() {
    detail = await request(path, { signal });
    return detail;
  }
  async function write(endpoint, fields) {
    const version = detail.version;
    try {
      const result = await request(path + '/' + endpoint, { method: 'POST', json: { ...fields, version }, signal });
      detail = { ...detail, version: result.version, customer: { ...detail.customer, ...result.customer },
        evidenceCoverage: result.customer.actionBucket?.evidenceCoverage ?? detail.evidenceCoverage };
      return result;
    } catch (error) {
      const action = customerErrorAction(error);
      if (action === 'missing' || action === 'refreshDetail') detail = null;
      if (action === 'refreshDetail') await load();
      throw error;
    }
  }
  function syncVersion(nextVersion) {
    if (detail && Number.isSafeInteger(nextVersion) && nextVersion > (detail.version || 0)) {
      detail = { ...detail, version: nextVersion };
    }
  }
  return { load, write, syncVersion, get detail() { return detail; } };
}

const gradeMarks = grade => [grade?.reviewDue && '待复核 · 今日待更新', grade?.scale === 'chain' && '连锁',
  grade?.scale === 'small' && '小校区', grade?.nonTarget && '非目标', grade?.returning && '回流客户'].filter(Boolean);


function avatarInitial(name) {
  return Array.from(name?.trim() || '未')[0];
}

// 与 PC 销售插件 shared.js 的 avatarTone 同一算法，同一客户在两端头像颜色一致。
function avatarTone(name) {
  let hash = 0;
  for (const char of String(name || '')) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return hash % 5;
}

function compactDate(value) {
  if (!validBusinessDate(value)) return '';
  return Number(value.slice(5, 7)) + '/' + Number(value.slice(8));
}

function bucketTone(bucket) {
  if (bucket === 'P0_URGENT') return 'warn';
  if (bucket === 'P1_DUE' || bucket === 'P1_OVERDUE') return 'danger';
  return 'neutral';
}

function statusBadge(bucket) {
  const label = bucket === 'P1_DUE' ? '今天到期' : bucketLabels[bucket] || '待确认';
  return element('span', label, 'status-badge ' + bucketTone(bucket));
}

function gradeBadge(grade) {
  if (!['S', 'A', 'B', 'C'].includes(grade)) return element('span', '待评估', 'grade-badge');
  return element('span', grade + ' 级', 'grade-badge grade-' + grade.toLowerCase());
}


const svgNs = 'http://www.w3.org/2000/svg';

function svgElement(tag, attrs = {}) {
  const node = typeof document.createElementNS === 'function'
    ? document.createElementNS(svgNs, tag)
    : document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null) node.setAttribute(key, String(value));
  }
  return node;
}

function segmentedTabs({ items, activeKey, onChange, ariaLabel = '切换视图' }) {
  const nav = element('div', undefined, 'segmented-tabs');
  nav.setAttribute('role', 'tablist');
  nav.setAttribute('aria-label', ariaLabel);
  for (const item of items) {
    const btn = element('button', undefined, 'seg-tab');
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    const selected = item.key === activeKey;
    btn.setAttribute('aria-selected', String(selected));
    if (selected) btn.classList.add('is-active');
    btn.append(element('span', item.label));
    if (item.count !== undefined && item.count !== null && item.count !== '') {
      btn.append(element('small', String(item.count), 'seg-count'));
    }
    btn.addEventListener('click', () => {
      if (item.key !== activeKey) onChange?.(item.key);
    });
    nav.append(btn);
  }
  return nav;
}

function ringGauge({ percent = 0, valueText, label, sublabel = '', tone = 'green', size = 48 }) {
  const card = element('div', undefined, 'ring-gauge');
  card.dataset.tone = tone;
  const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
  const strokeWidth = 4.5;
  const r = (size - strokeWidth) / 2;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped / 100);

  const wrap = element('div', undefined, 'ring-svg-wrap');
  if (wrap.style) {
    wrap.style.width = size + 'px';
    wrap.style.height = size + 'px';
  }

  const svg = svgElement('svg', { viewBox: '0 0 ' + size + ' ' + size, width: size, height: size, class: 'ring-svg', 'aria-hidden': 'true' });
  const center = size / 2;
  svg.append(svgElement('circle', { cx: center, cy: center, r, fill: 'none', 'stroke-width': strokeWidth, class: 'ring-track' }));
  if (clamped > 0) {
    svg.append(svgElement('circle', {
      cx: center, cy: center, r, fill: 'none', 'stroke-width': strokeWidth,
      'stroke-linecap': 'round', 'stroke-dasharray': c.toFixed(2), 'stroke-dashoffset': offset.toFixed(2),
      transform: 'rotate(-90 ' + center + ' ' + center + ')',
      class: 'ring-arc', 'data-tone': tone,
    }));
  }
  const centerLabel = element('span', valueText ?? (Math.round(clamped) + '%'), 'ring-val');
  wrap.append(svg, centerLabel);

  const meta = element('div', undefined, 'ring-meta');
  meta.append(element('strong', label));
  if (sublabel) meta.append(element('small', sublabel));
  card.append(wrap, meta);
  return card;
}

function quickDateChips({ input, baseDate, minDate, onPick }) {
  const base = baseDate || shanghaiDay();
  const earliest = minDate || nextBusinessDay();
  const nextBiz = nextBusinessDay();
  const plus3Biz = addBusinessDays(base, 3);
  const plus7Days = shiftBusinessDate(base, 7);
  const presets = [
    { label: '明天', value: nextBiz >= earliest ? nextBiz : earliest },
    { label: '+3 工作日', value: plus3Biz >= earliest ? plus3Biz : earliest },
    { label: '+7 天', value: plus7Days >= earliest ? plus7Days : earliest },
  ];
  const bar = element('div', undefined, 'quick-chips');
  const buttons = [];
  function syncActive() {
    for (const { button, value } of buttons) {
      button.setAttribute('aria-pressed', String(input.value === value));
    }
  }
  for (const preset of presets) {
    const btn = actionButton(preset.label, () => {
      input.value = preset.value;
      syncActive();
      onPick?.(preset.value);
    });
    btn.classList.add('quick-chip');
    btn.setAttribute('aria-pressed', String(input.value === preset.value));
    buttons.push({ button: btn, value: preset.value });
    bar.append(btn);
  }
  input.addEventListener('change', syncActive);
  input.addEventListener('input', syncActive);
  return bar;
}

function tagPillBar({ systemTags = [], productTags = [], customTags = [], suggestions = null, readOnly = false, onSave }) {
  const wrap = element('div', undefined, 'tag-bar-wrap');
  const pills = element('div', undefined, 'tag-pills');

  for (const label of systemTags) {
    pills.append(element('span', label, 'tag-pill is-system'));
  }
  for (const label of productTags) {
    const chip = element('span', undefined, 'tag-pill is-product');
    chip.append(element('span', label));
    if (!readOnly && onSave) {
      const rm = element('button', '×', 'tag-remove');
      rm.type = 'button';
      rm.setAttribute('aria-label', '移除产品标签 ' + label);
      rm.addEventListener('click', () => {
        const nextProducts = productTags.filter(item => item !== label);
        void commitTags(customTags, nextProducts);
      });
      chip.append(rm);
    }
    pills.append(chip);
  }
  for (const label of customTags) {
    const chip = element('span', undefined, 'tag-pill is-custom');
    chip.append(element('span', label));
    if (!readOnly && onSave) {
      const rm = element('button', '×', 'tag-remove');
      rm.type = 'button';
      rm.setAttribute('aria-label', '删除自定义标签 ' + label);
      rm.addEventListener('click', () => {
        const nextCustom = customTags.filter(item => item !== label);
        void commitTags(nextCustom, productTags);
      });
      chip.append(rm);
    }
    pills.append(chip);
  }

  let saving = false;
  let editorOpen = false;
  const editor = element('div', undefined, 'tag-inline-editor glass-well');
  editor.hidden = true;

  async function commitTags(nextCustom, nextProducts) {
    if (saving || readOnly || !onSave) return;
    saving = true;
    wrap.classList.add('is-busy');
    try {
      await onSave({ customTags: nextCustom, productTags: nextProducts });
    } finally {
      saving = false;
      wrap.classList.remove('is-busy');
    }
  }

  if (!readOnly && onSave) {
    const addBtn = element('button', '+ 标签', 'tag-pill tag-add-trigger');
    addBtn.type = 'button';
    addBtn.setAttribute('aria-expanded', 'false');
    addBtn.addEventListener('click', () => {
      editorOpen = !editorOpen;
      editor.hidden = !editorOpen;
      addBtn.setAttribute('aria-expanded', String(editorOpen));
      if (editorOpen) input.focus();
    });
    pills.append(addBtn);

    const inputRow = element('form', undefined, 'tag-input-row');
    const input = element('input');
    input.type = 'text';
    input.placeholder = '输入自定义标签（≤20字，最多15个）';
    input.maxLength = 20;
    input.setAttribute('aria-label', '自定义标签名');
    const submitBtn = element('button', '添加', 'action primary');
    submitBtn.type = 'submit';
    inputRow.append(input, submitBtn);

    function submitNewTag() {
      const normalized = input.value.normalize('NFKC').trim();
      if (!normalized) return;
      if (Array.from(normalized).length > 20) return toast('单个标签最多 20 个字');
      const exists = customTags.some(item => item.normalize('NFKC').toLowerCase() === normalized.toLowerCase());
      if (exists) { input.value = ''; return toast('已有相同标签'); }
      if (customTags.length >= 15) return toast('每位客户最多 15 个自定义标签');
      input.value = '';
      void commitTags([...customTags, normalized], productTags);
    }
    inputRow.addEventListener('submit', event => {
      event.preventDefault();
      submitNewTag();
    });
    editor.append(inputRow);

    const hotList = (suggestions?.customHot || []).filter(item => {
      const word = String(item?.tag || '').trim();
      return word && !customTags.some(existing => existing.toLowerCase() === word.toLowerCase());
    });
    if (hotList.length) {
      const hotGroup = element('div', undefined, 'tag-suggest-group');
      hotGroup.append(element('small', '团队常用（点击即加）'));
      const hotRow = element('div', undefined, 'tag-suggest-chips');
      for (const item of hotList.slice(0, 12)) {
        const chip = element('button', '+ ' + item.tag, 'tag-suggest-chip');
        chip.type = 'button';
        chip.addEventListener('click', () => {
          if (customTags.length >= 15) return toast('每位客户最多 15 个自定义标签');
          void commitTags([...customTags, item.tag], productTags);
        });
        hotRow.append(chip);
      }
      hotGroup.append(hotRow);
      editor.append(hotGroup);
    }

    const availProducts = (suggestions?.productTags || []).filter(p => !productTags.includes(p));
    if (availProducts.length) {
      const prodGroup = element('div', undefined, 'tag-suggest-group');
      prodGroup.append(element('small', '意向产品'));
      const prodRow = element('div', undefined, 'tag-suggest-chips');
      for (const prod of availProducts) {
        const chip = element('button', '+ ' + prod, 'tag-suggest-chip is-product');
        chip.type = 'button';
        chip.addEventListener('click', () => void commitTags(customTags, [...productTags, prod]));
        prodRow.append(chip);
      }
      prodGroup.append(prodRow);
      editor.append(prodGroup);
    }
  }

  wrap.append(pills);
  if (!readOnly && onSave) wrap.append(editor);
  return wrap;
}


function formInput(type, value, options = {}) {
  const input = element('input');
  Object.assign(input, { type, value: value ?? '' }, options);
  return input;
}

function field(parent, label, control) {
  const wrap = element('label', label);
  wrap.append(control);
  parent.append(wrap);
  return control;
}

const wakeInput = value => formInput('date', value, { min: nextBusinessDay(), required: true });

function editStage(parent, card, submit) {
  const stage = field(parent, '客户阶段', choiceSelect(stageLabels, card.stage));
  const extra = element('div');
  parent.append(extra);
  let value;
  function selectStage() {
    extra.replaceChildren();
    value = null;
    const required = stageRequirement(stage.value);
    submit.textContent = required === 'deal' ? '去登记成交' : '保存';
    if (required === 'terminalReason') {
      value = field(extra, '结束原因', choiceSelect(endReasons, card.terminalReason, '请选择原因'));
      value.required = true;
    } else if (required === 'wakeAt') {
      const initialWake = card.wakeAt && card.wakeAt >= nextBusinessDay() ? card.wakeAt : nextBusinessDay();
      value = field(extra, '唤醒日（默认下一工作日，可手动修改）', wakeInput(initialWake));
      value.parentNode.append(quickDateChips({ input: value, minDate: nextBusinessDay() }));
    }
  }
  stage.addEventListener('change', selectStage);
  selectStage();
  return () => stage.value === 'won' ? { openDeal: true } : { patch: stagePatch(stage.value, value?.value, card) };
}

function editTags(parent, card) {
  const tags = (card.tags || []).map(({ kind, value }) => ({ kind, value }));
  const list = element('ul', undefined, 'tag-editor');
  parent.append(list);
  const kind = field(parent, '标签类型', choiceSelect({ custom: '自定义', ...tagKinds }, 'custom'));
  const value = field(parent, '标签内容', formInput('text', '', { maxLength: 60 }));
  function draw() {
    list.replaceChildren();
    tags.forEach((tag, index) => {
      const li = element('li');
      const remove = actionButton('移除', () => { tags.splice(index, 1); draw(); });
      remove.setAttribute('aria-label', '移除标签 ' + tag.value);
      li.append(element('span', tagCaption(tag.kind) + ' · ' + tag.value), remove);
      list.append(li);
    });
  }
  function add() {
    if (!value.value.trim()) return;
    if (tags.length >= 30) throw new Error('最多保留 30 个标签。');
    if (!tags.some(tag => tag.kind === kind.value && tag.value === value.value.trim())) tags.push({ kind: kind.value, value: value.value.trim() });
    value.value = '';
    draw();
  }
  parent.append(actionButton('添加标签', () => {
    try { add(); } catch (error) { value.setCustomValidity(error.message); value.reportValidity(); value.setCustomValidity(''); }
  }));
  draw();
  return () => { add(); return { patch: { tags } }; };
}

function manualCustomerFields(parent) {
  const name = field(parent, '客户称呼（必填）', formInput('text', '', { required: true, maxLength: 60 }));
  const organization = field(parent, '机构名称（选填）', formInput('text', '', { maxLength: 80 }));
  const contact = field(parent, '联系方式（选填）', formInput('text', '', { maxLength: 80, placeholder: '微信号或手机号' }));
  const sourceNote = field(parent, '来源备注（选填）', element('textarea'));
  sourceNote.maxLength = 300;
  sourceNote.rows = 3;
  parent.append(element('p', '保存后归属我的客户，自动发飞书新客播报并同步客户总表。'));
  let idempotencyKey = crypto.randomUUID();
  parent.addEventListener('input', () => { idempotencyKey = crypto.randomUUID(); });
  return () => {
    if (!name.value.trim()) { name.focus(); throw new Error('请填写客户称呼。'); }
    return { name: name.value.trim(), organization: organization.value.trim(), contact: contact.value.trim(),
      sourceNote: sourceNote.value.trim(), idempotencyKey };
  };
}

function editFields(type, parent, card, suggestion, submit) {
  if (type === 'manual') return manualCustomerFields(parent);
  if (type === 'stage') return editStage(parent, card, submit);
  if (type === 'tags') return editTags(parent, card);
  if (type === 'plan') {
    const date = field(parent, '下次跟进日', formInput('date', card.nextFollowAt));
    date.parentNode.append(quickDateChips({ input: date, minDate: shanghaiDay() }));
    const step = field(parent, '下一步', formInput('text', card.nextStep, { maxLength: 200 }));
    parent.append(actionButton('清空计划', () => { date.value = ''; step.value = ''; }));
    return () => ({ patch: { nextFollowAt: date.value || null, nextStep: step.value.trim() || null } });
  }
  if (type === 'grade') {
    const grade = field(parent, '评级', choiceSelect({ S: 'S', A: 'A', B: 'B', C: 'C' }, card.grade.grade, '请选择'));
    grade.required = true;
    const reason = field(parent, '理由（选填）', formInput('text', ''));
    return () => ({ patch: { sabcGrade: grade.value, gradeReason: reason.value.trim() } });
  }
  if (type === 'wake') {
    const date = field(parent, '确认唤醒日', wakeInput(suggestion.wakeAt >= nextBusinessDay() ? suggestion.wakeAt : nextBusinessDay()));
    date.parentNode.append(quickDateChips({ input: date, minDate: nextBusinessDay() }));
    return () => ({ wakeAt: stagePatch('sleeping', date.value, card).wakeAt });
  }
  const requestId = crypto.randomUUID();
  const amount = field(parent, '成交金额（元）', formInput('number', suggestion?.amount, { required: true, min: '0.01', step: '0.01' }));
  const paid = field(parent, '已付金额（元）', formInput('number', '', { min: '0', step: '0.01' }));
  const today = shanghaiDay();
  const date = field(parent, '成交日期', formInput('date', today, { required: true, max: today }));
  const product = field(parent, '产品（选填）', formInput('text', suggestion?.product, { maxLength: 40 }));
  return () => {
    if (Number(paid.value) > amount.valueAsNumber) throw new Error('已付金额不能超过成交金额。');
    return { requestId, amount: amount.valueAsNumber, paid: Number(paid.value), date: date.value, product: product.value.trim() };
  };
}

const editorTitles = Object.freeze({ manual: '手动添加客资', stage: '改阶段', plan: '跟进日与下一步', grade: '评级', tags: '标签', deal: '登记成交', wake: '采纳休眠建议' });

function customerEditor({ type, card, suggestion, signal, save }) {
  const dialog = element('dialog', undefined, 'customer-editor');
  const title = editorTitles[type];
  dialog.setAttribute('aria-label', title);
  const form = element('form');
  const controls = element('fieldset');
  const actions = element('div', undefined, 'editor-actions');
  const cancel = actionButton('取消', () => dialog.close());
  const submitLabel = type === 'deal' ? '确认登记' : type === 'manual' ? '添加客资' : '保存';
  const submit = element('button', submitLabel, 'action primary');
  submit.type = 'submit';
  const alert = element('p', '', 'form-error');
  alert.setAttribute('role', 'alert');
  const read = editFields(type, controls, card, suggestion, submit);
  actions.append(cancel, submit);
  form.append(controls, alert, actions);
  dialog.append(element('h2', title), form);
  document.body.append(dialog);
  const close = () => { if (dialog.open) dialog.close(); };
  signal.addEventListener('abort', close, { once: true });
  dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); }, { once: true });
  dialog.addEventListener('cancel', event => { if (submit.disabled) event.preventDefault(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled || signal.aborted || !dialog.open) return;
    alert.textContent = '';
    try {
      const data = read();
      controls.disabled = cancel.disabled = submit.disabled = true;
      if (type === 'manual') submit.textContent = '添加中…';
      await save(data, close);
      close();
    } catch (error) {
      if (!signal.aborted) alert.textContent = type === 'deal' && ['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(error.code)
        ? error.message + ' 登记结果未确认，请保留此表单并重试。' : error.message;
    } finally {
      if (type === 'manual') submit.textContent = submitLabel;
      controls.disabled = cancel.disabled = submit.disabled = false;
    }
  });
  dialog.showModal();
}

// Bundled into both sales clients. Only items returned by the current session are actionable.
function salesDirectiveParam(params) {
  const values = params.getAll('directive');
  return values.length === 1 && /^DIR-[0-9a-f]{24}$/.test(values[0]) ? values[0] : '';
}

function pendingDirective(item) {
  return item.status === 'dispatched' || item.status === 'accepted';
}

function salesDirectiveItem(item) {
  const pending = pendingDirective(item);
  const internal = item.actionType === 'internal_check' || item.restrictionSnapshot?.fullDnd === true;
  const link = item.actionLinks?.customer;
  const ref = link?.ref;
  // Never follow a server-supplied URL. Navigate by the verified customer reference.
  const customer = pending && !internal && item.actionType === 'customer_followup' &&
    link?.target === 'sales.customer' && ref === item.contextId && typeof ref === 'string' &&
    /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(ref) && !ref.includes('..') ? ref : null;
  const warning = internal ? '仅限内部核查 · 禁止对外联系' :
    item.restrictionSnapshot?.blockedChannels?.includes('phone') ? '禁止电话联系' : '';
  const state = { dispatched:'待接收', accepted:'处理中', completed:'已完成', cancelled:'已取消' }[item.status];
  const due = item.dueAt ? '截止 ' + new Date(item.dueAt).toLocaleString('zh-CN') : '无截止时间';
  return { ...item, pending, customer, warning, state, meta:(item.issuerName || '上级') + ' 交办 · ' + due };
}

function validDirectiveReceipt(value) {
  const size = [...value.trim()].length;
  return size >= 5 && size <= 500;
}

function salesDirectiveInbox({ request, signal, publish, target = '' }) {
  let items = [], busy = false, finished = false, focus = target, loaded = false;
  const drafts = new Map();
  const snapshot = (error = '') => {
    const visible = items.filter(item => item.pending !== finished);
    const selected = visible.find(item => item.id === focus);
    publish({ loaded, busy, finished, error, focus, count:items.filter(item => item.pending).length,
      visible:selected ? [selected, ...visible.filter(item => item !== selected)] : visible });
  };
  function clear() {
    drafts.clear();
    items = [];
    loaded = false;
    focus = '';
  }
  signal.addEventListener('abort', clear, { once:true });
  function select(done) {
    finished = done;
    focus = '';
    snapshot();
  }
  async function run(id, action) {
    if (busy || signal.aborted) return;
    const item = items.find(row => row.id === id);
    const complete = action === 'complete';
    const receiptText = drafts.get(id)?.trim() || '';
    if (action && (!item?.pending || (!complete && (action !== 'accept' || item.status !== 'dispatched')))) return;
    if (complete && !validDirectiveReceipt(receiptText)) return snapshot('请填写 5–500 字的办理回执。');
    busy = true;
    snapshot();
    let error = '';
    try {
      if (action) {
        const json = { expectedVersion:item.version, idempotencyKey:crypto.randomUUID(), ...(complete && { receiptText }) };
        await request('/directives/' + id + '/' + action, { method:'POST', json, signal });
        if (signal.aborted) return;
        if (complete) drafts.delete(id);
        focus = id;
      }
      const result = await request('/directives', { signal });
      if (signal.aborted) return;
      items = result.items.filter(row => /^DIR-[0-9a-f]{24}$/.test(row.id) &&
        ['dispatched','accepted','completed','cancelled'].includes(row.status)).map(salesDirectiveItem);
      loaded = true;
      for (const key of drafts.keys()) if (!items.some(row => row.id === key && row.pending)) drafts.delete(key);
      const selected = items.find(row => row.id === focus);
      if (selected) finished = !selected.pending;
      else if (focus) error = '该交办已失效或当前账号无权查看。';
    } catch (err) {
      if (signal.aborted) return;
      if ([401,403,404].includes(err.status)) clear();
      else {
        // A failed refresh must not leave stale customer links or write controls enabled.
        items = [];
        error = err.status && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '交办状态未确认，请刷新列表。';
      }
    } finally {
      busy = false;
      if (!signal.aborted) snapshot(error);
    }
  }
  return { drafts, select, refresh:() => run(), act:run };
}


function directiveEntry({ headBar, active, currentToken, request, signal }) {
  let entry, revision = 0;
  async function read() {
    const version = ++revision;
    try {
      const { items } = await request('/directives', { signal, token:active.token });
      if (version !== revision || signal.aborted || currentToken() !== active.token) return;
      const count = items.filter(pendingDirective).length;
      entry?.remove();
      if (!count) return;
      entry = actionLink('上级交办（' + count + ' 条待处理）', homePath + '#directives');
      entry.className = 'directive-entry';
      entry.append(element('span', '查看 ›'));
      headBar.append(entry);
    } catch { if (version === revision) entry?.remove(); }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) read(); }, { signal });
  read();
}

function directiveTask(d, view, inbox) {
  const task = element('article', undefined, 'directive-task');
  task.dataset.focus = String(view.focus === d.id);
  task.append(element('h2', d.title), element('small', d.state + ' · ' + d.meta));
  if (d.overdue) task.append(element('strong', '已逾期', 'directive-warning'));
  if (d.warning) task.append(element('strong', d.warning, 'directive-warning'));
  if (d.contextLabel) task.append(element('small', '关联客户 · ' + d.contextLabel));
  task.append(element('div', d.instruction, 'directive-text'));
  if (d.receiptText) task.append(element('div', '办理回执 · ' + d.receiptText, 'directive-receipt'));
  if (!d.pending) return task;
  if (d.customer && !view.busy) task.append(actionLink('直达客户卡', homePath + 'c/' + encodeURIComponent(d.customer)));
  if (d.status === 'dispatched') {
    const accept = actionButton('收到处理中', () => inbox.act(d.id, 'accept'));
    accept.disabled = view.busy;
    task.append(accept);
  }
  const input = element('textarea');
  input.rows = 3;
  input.value = inbox.drafts.get(d.id) || '';
  input.placeholder = '填写办理结果（5–500 字）';
  input.setAttribute('aria-label', '办理回执');
  input.disabled = view.busy;
  const hint = element('small');
  const submit = actionButton('提交并完成', () => inbox.act(d.id, 'complete'));
  submit.classList.add('primary');
  function update() {
    hint.textContent = [...input.value.trim()].length + ' 字 · 需 5–500 字';
    submit.disabled = view.busy || !validDirectiveReceipt(input.value);
  }
  input.addEventListener('input', () => { inbox.drafts.set(d.id, input.value); update(); });
  update();
  task.append(input, hint, submit);
  return task;
}

function directivesPage({ request, signal, show, navigate, active, currentToken, target }) {
  const main = element('main');
  const back = () => navigate(homePath, true);
  const live = () => !signal.aborted && currentToken() === active.token;
  main.append(loading('正在核对权限…'));
  show(main);
  const inbox = salesDirectiveInbox({ signal, target, publish,
    request:(path, options) => {
      if (!live()) throw Error();
      return request(path, { ...options, token:active.token });
    } });
  function publish(view) {
    if (!live()) return;
    if (!view.loaded && !view.error) {
      if (!view.busy) back();
      return;
    }
    function tab(label, done) {
      const button = actionButton(label, () => inbox.select(done));
      button.setAttribute('aria-pressed', String(done === view.finished));
      button.disabled = view.busy;
      return button;
    }
    const toolbar = element('div', undefined, 'directive-toolbar');
    const refresh = actionButton(view.busy ? '更新中…' : '刷新', inbox.refresh);
    refresh.disabled = view.busy;
    toolbar.append(tab('待处理', false), tab('已完结', true), refresh);
    main.workbenchHeader = topBar('上级交办', back);
    main.replaceChildren(toolbar);
    if (view.error) {
      const error = element('div', view.error, 'directive-warning');
      error.setAttribute('role', 'alert');
      main.append(error);
    } else if (!view.visible.length) main.append(element('p', '暂无交办'));
    for (const item of view.visible) main.append(directiveTask(item, view, inbox));
    show(main);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) inbox.refresh(); }, { signal });
  inbox.refresh();
}


const followupKinds = Object.freeze({ call: '回电', paper: '发资料', message: '发消息', check: '核实' });
const followupBuckets = Object.freeze({
  active: '我的待办', late: '尚未登记', soon: '近 60 分钟', later: '今天稍后', free: '未定时',
  review: '待确认', retry: '待重排', future: '以后', hold: '已暂停', done: '今日完成', conflict: '时间冲突',
});

function followupQueuePath({ bucket = 'active', q, kind, cursor, wecomAccount }) {
  const params = new URLSearchParams({ bucket });
  if (q?.trim()) params.set('q', q.trim());
  if (kind) params.set('kind', kind);
  if (cursor) params.set('cursor', cursor);
  if (wecomAccount) params.set('wecomAccount', wecomAccount);
  return '/customers/followups?' + params;
}

function followupTomorrow(task, now) {
  return {kind:task.kind, title:task.title, day:shiftBusinessDate(shanghaiDay(Date.parse(now)),1),
    start:task.start ?? null, end:task.end ?? null, leadMinutes:task.leadMinutes ?? null,
    ...(task.purchaseId !== undefined && {purchaseId:task.purchaseId}),
    ...(task.channel !== undefined && {channel:task.channel}),
    ...(task.actionType && {actionType:task.actionType}),
    ...(task.origin === 'evidence' && {reason:'销售一键顺延至明日跟进'})};
}

function followupTime(item, now) {
  if (!item.day && !item.start) return '未定时';
  const day = item.day === shanghaiDay(Date.parse(now)) ? '今天' : item.day || '待定日期';
  return day + (item.start ? ' ' + item.start + (item.end ? '–' + item.end : '') : ' · 未定时');
}

function followupDisplayTitle(task) {
  const kind = followupKinds[task.kind];
  const title = task.title?.trim() || '';
  if (!title) return kind;
  if (task.origin === 'legacy' || title.includes(kind) ||
    (task.kind === 'paper' && /^发送/.test(title)) || (task.kind === 'check' && /^核对/.test(title))) return title;
  return kind + ' · ' + title;
}

function followupDisplayReason(task) {
  if (task.origin === 'legacy' || !task.reason) return '';
  if (task.state !== 'review' && task.origin === 'evidence' &&
    /待确认|待核对|请核对新时间|请核对原安排/.test(task.reason)) return '';
  return task.reason;
}

function followupActions(task, { canEdit, restriction }, readOnly) {
  if (readOnly || canEdit !== true || task?.readOnly || task?.origin === 'legacy') return [];
  const blocked = (restriction && (restriction !== 'text' || task?.kind === 'call')) ||
    ['stop', 'wait', 'text', 'closed'].includes(task?.holdCode);
  if (!task) return !restriction || restriction === 'text' ? ['create'] : [];
  if (task.state === 'done' || task.state === 'cancel') return [];
  if (task.state === 'review') return blocked || task.holdCode ? ['ignore'] : ['accept', 'adjust', 'ignore'];
  if (task.state === 'hold') return blocked ? ['cancel'] : ['resume', 'cancel'];
  if (blocked) return ['cancel'];
  if (task.state === 'retry') return ['retry', 'cancel'];
  if (task.state !== 'open') return [];
  const outcomes = task.kind === 'call' ? ['miss', 'partial', 'talked'] : [task.kind === 'check' ? 'checked' : 'sent'];
  return [...outcomes, 'edit', 'pause', 'cancel'];
}

function followupMutation(task, intent, fields, requestId) {
  const outcome = ['miss', 'partial', 'talked', 'sent', 'checked'].includes(intent);
  const action = outcome ? 'result' : intent === 'adjust' ? 'accept' : intent;
  return {
    action, requestId,
    ...(task && { id: task.id, version: task.version }),
    ...(outcome && { result: intent }),
    ...fields,
  };
}

function followupPageMerge(current, page) {
  const items = new Map(current.map(item => [item.id, item]));
  for (const item of page) items.set(item.id, item);
  return [...items.values()];
}

// 个人队列和客户面板共用。已过期的响应不能覆盖后一次改期或切客后的内容。
function followupReadScope(request, signal, denied) {
  let current;
  function cancel() {
    current?.abort();
    current = null;
  }
  signal.addEventListener('abort', cancel, { once: true });
  return {
    cancel,
    async read(path) {
      if (signal.aborted) return;
      cancel();
      const cycle = new AbortController();
      current = cycle;
      try {
        const data = await request(path, { signal: cycle.signal });
        if (cycle.signal.aborted) return;
        if (!Array.isArray(data?.items) || !Number.isFinite(Date.parse(data.serverNow))) return null;
        return data;
      } catch (error) {
        if (cycle.signal.aborted) return;
        if ([401, 403, 404, 405, 501].includes(error.status)) {
          if ([401, 403].includes(error.status)) denied?.();
          return null;
        }
        throw error;
      } finally {
        if (cycle === current) current = null;
      }
    },
  };
}

function watchFollowups(signal, refresh) {
  let timer;
  function schedule(delay = 30000) {
    clearTimeout(timer);
    if (signal.aborted || document.visibilityState === 'hidden') return;
    timer = setTimeout(() => {
      schedule();
      refresh();
    }, delay);
  }
  function wake() { schedule(200); }
  window.addEventListener('focus', wake, { signal });
  window.addEventListener('online', wake, { signal });
  document.addEventListener('visibilitychange', wake, { signal });
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  schedule();
  return data => {
    const until = Date.parse(data?.nextChangeAt) - Date.parse(data?.serverNow);
    schedule(until > 0 ? Math.max(1200, Math.min(30000, until + 250)) : 30000);
  };
}


function followupQueue({ request, signal, pulseSlot, agenda, sync }) {
  let account = sync?.account || '';
  const root = element('section', undefined, 'fu-panel');
  root.hidden = true;
  const reads = followupReadScope(request, signal);
  const saved = !agenda && history.state?.followupQueue;
  let bucket = saved?.bucket || 'active';
  let expanded = Boolean(saved);
  let page = null, loading = false, unavailable = false, debounce, generation = 0, paged = false;
  const headline = element('button', undefined, 'fu-summary');
  headline.type = 'button';
  const dueBar = element('div', undefined, 'fu-reminder');
  dueBar.setAttribute('role', 'status');
  const attentionBar = element('div', undefined, 'fu-attention');
  const body = element('div', undefined, 'fu-queue');
  const tabs = element('div', undefined, 'fu-tabs');
  const search = element('input');
  search.type = 'search';
  search.maxLength = 40;
  search.placeholder = '查客户或计划';
  search.setAttribute('aria-label', '搜索我的计划');
  search.value = saved?.q || '';
  const kind = choiceSelect(followupKinds, saved?.kind || '', '全部类型');
  kind.setAttribute('aria-label', '任务类型');
  const filters = element('div', undefined, 'fu-filters');
  const rows = element('div');
  const status = element('div', undefined, 'fu-status');
  status.setAttribute('role', 'status');
  const more = actionButton('加载更多', () => load(true));
  const refresh = actionButton('刷新', () => load());
  filters.append(search, kind, refresh);
  body.append(tabs, filters, rows, status, more);
  root.append(headline, dueBar, attentionBar, body);
  function setOpen(next) {
    expanded = next;
    body.hidden = !next;
    headline.setAttribute('aria-expanded', String(next));
    attentionBar.hidden = next;
    if (!agenda && !next && history.state?.followupQueue) {
      const { followupQueue, ...rest } = history.state;
      history.replaceState(rest, '');
    }
  }
  setOpen(expanded);
  headline.addEventListener('click', () => {
    setOpen(!expanded);
    if (!expanded && (search.value || kind.value || bucket !== 'active')) {
      search.value = kind.value = '';
      bucket = 'active';
      void load();
    }
  });
  function customerLink(item, style) {
    const link = element('a', undefined, style);
    link.href = homePath + 'c/' + encodeURIComponent(item.customerId) + '?plan=' + encodeURIComponent(item.id);
    link.addEventListener('click', () => {
      if (!agenda && expanded) history.replaceState({ ...history.state, followupQueue: { bucket, q: search.value, kind: kind.value } }, '');
    });
    return link;
  }
  // 全量提醒由服务端跨分页计算，不能按当前筛选页的任务数推断。
  function drawReminder(due) {
    const first = due?.first;
    if (!first || !(due.count > 0)) {
      dueBar.replaceChildren();
      return;
    }
    const link = customerLink(first, 'fu-due');
    link.append(iconSvg('alert', 14), element('strong', '到点提醒 ' + due.count),
      element('span', (first.customerName || '客户') + ' · ' + first.title), iconSvg('arrowRight', 14));
    if (dueBar.textContent !== link.textContent || dueBar.firstElementChild?.href !== link.href) dueBar.replaceChildren(link);
  }
  function draw() {
    const counts = page.counts;
    scheduleRefresh(page);
    if (agenda && !kind.value && !search.value) agenda.update(page);
    if (sync && !kind.value && !search.value) sync.update?.(page);
    pulseSlot.hidden = true;
    root.hidden = false;
    const active = element('span', (kind.value || search.value ? '筛选后 ' : '待办 ') + counts.active + ' 件 · ' + counts.people + ' 人');
    const attention = counts.late ? '尚未登记 ' + counts.late : counts.soon ? '临近 ' + counts.soon : '完成 ' + counts.done;
    headline.replaceChildren(element('strong', '我的计划'), active,
      element('span', attention, counts.late ? 'fu-late' : 'fu-emphasis'), iconSvg('arrowRight', 14));
    attentionBar.replaceChildren();
    for (const key of ['review', 'retry', 'conflict']) {
      if (counts[key]) attentionBar.append(actionButton(followupBuckets[key] + ' ' + counts[key], () => {
        bucket = key;
        setOpen(true);
        void load();
      }));
    }
    const left = tabs.scrollLeft;
    tabs.replaceChildren();
    for (const [key, label] of Object.entries(followupBuckets)) {
      if (!Number.isFinite(counts[key])) continue;
      const button = actionButton(label + ' ' + counts[key], () => {
        bucket = key;
        void load();
      });
      button.setAttribute('aria-pressed', String(key === bucket));
      tabs.append(button);
    }
    tabs.scrollLeft = left;
    const selected = tabs.querySelector('[aria-pressed="true"]');
    if (selected && expanded) tabs.scrollLeft = Math.max(0, selected.offsetLeft - tabs.offsetLeft - 10);
    rows.replaceChildren();
    for (const item of page.items) {
      const link = customerLink(item, 'fu-row');
      const name = element('div', undefined, 'fu-label');
      name.append(element('strong', item.customerName || '未命名客户'), element('span', item.title));
      if (item.state === 'review' && item.quote) name.append(element('small','“' + item.quote.slice(0,60) + '”'));
      if (item.bucket === 'late') name.append(element('small','尚未登记，已处理可点开登记'));
      const time = element('div', undefined, 'fu-when');
      time.append(element('span', followupTime(item, page.serverNow), item.bucket === 'late' ? 'fu-late' : ''),
        element('small', followupKinds[item.kind] + (item.conflictCount > 1 ? ' · 时间冲突' : '')));
      if (agenda) {
        const slot = item.start && item.day === page.today?.day ? item.start : item.day === page.today?.day || !item.day ? '未定时' : followupTime(item, page.serverNow);
        const when = element('span', slot, item.bucket === 'late' ? 'fu-late' : 'fu-emphasis');
        when.classList.add('chat-slot');
        link.append(when, iconSvg(item.kind, 15), name, iconSvg('chev', 13));
      } else link.append(name, time);
      rows.append(link);
    }
    more.hidden = !page.nextCursor;
    const updated = new Date().toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
    status.textContent = (page.items.length ? '' : '这个分组暂无计划 · ') + '计划更新 ' + updated;
  }
  async function load(append = false, background = false) {
    if (signal.aborted || unavailable || append && (!page?.nextCursor || loading)) return;
    const cycle = ++generation;
    clearTimeout(debounce);
    loading = true;
    more.disabled = true;
    if (!background) {
      root.setAttribute('aria-busy','true');
      if (!page) {
        root.hidden=false;
        headline.replaceChildren(element('i',undefined,'mobile-spinner'),element('span','正在读取我的计划…'));
        agenda?.loading?.();
      }
      status.replaceChildren(element('i',undefined,'mobile-spinner'),element('span',append ? '正在加载更多计划…' : '正在更新…'));
    }
    const query = { bucket, wecomAccount:account, kind: kind.value, q: search.value, cursor: append ? page.nextCursor : '' };
    try {
      const data = await reads.read(followupQueuePath(query));
      if (data === undefined || cycle !== generation) return;
      if (!data?.counts) {
        unavailable = true;
        agenda?.update(null);
        root.hidden = true;
        pulseSlot.hidden = false;
        return;
      }
      drawReminder(data.due);
      // 翻到后续页时不因轮询跳回第一页。保留已展开列表，让用户选择何时重置分页。
      if (background && expanded && paged) {
        scheduleRefresh(data);
        status.replaceChildren(actionButton('重新载入最新计划', () => load()));
        return;
      }
      paged = append;
      page = { ...data, items: append ? followupPageMerge(page.items, data.items) : data.items };
      draw();
    } catch (error) {
      if (signal.aborted || cycle !== generation) return;
      if (append && error.code === 'CURSOR_INVALID') return load();
      if (!append && !background) {
        rows.replaceChildren();
        page = null;
        more.hidden = true;
      }
      root.hidden = false;
      dueBar.replaceChildren();
      agenda?.failed?.(()=>load());
      headline.replaceChildren(element('strong', '我的计划'), element('span', '暂未更新，点开重试'));
      status.replaceChildren(element('span', error.message || '计划读取失败'), actionButton('重试', () => load(append)));
    } finally {
      if (cycle === generation) {
        loading = false;
        root.setAttribute('aria-busy','false');
        more.disabled = false;
      }
    }
  }
  search.addEventListener('input', event => {
    clearTimeout(debounce);
    if (!event.isComposing) debounce = setTimeout(() => load(), 300);
  });
  signal.addEventListener('abort', () => clearTimeout(debounce), { once: true });
  kind.addEventListener('change', () => load());
  const scheduleRefresh = watchFollowups(signal, () => {
    if (!loading && !search.matches(':focus')) void load(false, true);
  });
  if (agenda) {
    setOpen(true);
    headline.hidden = true;
    agenda.open = key => {
      search.value = kind.value = '';
      bucket = key;
      void load();
    };
    agenda.refresh = () => load(false, true);
  }
  if (sync) sync.setAccount = next => {
    if (account === next) return;
    account = next;
    paged = false;
    void load();
  };
  void load();
  return root;
}

// 截图后台识别：本人名下识别中、待核对的批次，全应用共用一份。
// 切客户、刷新都从服务端恢复；页面切换不会中断识别。
// 有识别中的批次每 3 秒查一次，否则 30 秒；页面在后台时 60 秒。
// 会话不能查（非企微销售、老板看板）就停下，等下次上传再试。
function createShotJobs({ schedule = setTimeout, cancel = clearTimeout, isHidden = () => document.hidden } = {}) {
  let request = null, items = [], timer = 0, inflight = null, blocked = false, started = false, want = '';
  let generation = 0, changed = false;
  const listeners = new Set();
  const originals = new Map();

  function clearTimer() {
    if (timer) cancel(timer);
    timer = 0;
  }
  function plan() {
    clearTimer();
    if (!started || !request || !listeners.size || blocked) return;
    const delay = isHidden() ? 60000 : items.some(item => item.status === 'recognizing') ? 3000 : 30000;
    timer = schedule(() => void refresh(), delay);
  }
  function publish(next) {
    items = next;
    const live = new Set(items.map(item => item.pendingBatchId));
    for (const id of originals.keys()) if (!live.has(id)) originals.delete(id);
    for (const listener of [...listeners]) listener(items);
  }
  function refresh() {
    clearTimer();
    if (!request) return Promise.resolve(items);
    if (inflight) return inflight;
    const epoch = generation;
    changed = false;
    inflight = request('/screenshot-jobs', { timeoutMs: 15000 }).then(data => {
      if (epoch !== generation || changed) return;
      blocked = false;
      publish(Array.isArray(data?.items) ? data.items : []);
    }, error => { if (epoch === generation && !changed && [401, 403].includes(error?.status)) blocked = true; })
      .finally(() => {
        if (epoch !== generation) return;
        inflight = null;
        if (changed) return refresh();
        plan();
      });
    return inflight;
  }

  return {
    // 主程序登录后绑定请求函数；换账号或退出时传 null 清空。
    bind(next) {
      if (next === request) return;
      generation++;
      request = next || null;
      blocked = false; started = false; want = ''; inflight = null;
      clearTimer();
      originals.clear();
      publish([]);
    },
    items: () => items,
    // 删除客资后立即撤下该户托盘项，忽略删除前已发出的查询结果。
    forgetCustomer(id) {
      if (inflight) changed = true;
      const removed = items.filter(item => item.customerId === id);
      if (!removed.length) return;
      for (const item of removed) {
        originals.delete(item.pendingBatchId);
        if (item.pendingBatchId === want) want = '';
      }
      items = items.filter(item => item.customerId !== id);
      for (const listener of [...listeners]) listener(items);
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(items);
      return () => { listeners.delete(listener); if (!listeners.size) clearTimer(); else plan(); };
    },
    // 有界面要显示识别状态、或刚提交了后台识别时才开始轮询。
    start() { if (!started) { started = true; void refresh(); } else if (!timer && !inflight) plan(); },
    // 上传、保存、放弃后立即刷新；被会话拦下过的也重新试一次。
    kick() { started = true; blocked = false; changed = Boolean(inflight); return refresh(); },
    // 页面回到前台时补一次，避免按后台节奏等 60 秒。
    wake() { if (started && listeners.size && !blocked) void refresh(); },
    originals,
    // 从任务入口点进来的批次：打开该客户后直接弹出核对。
    want(id) { if (id !== undefined) want = id; return want; },
  };
}

const shotJobs = createShotJobs();

const shotPhaseText = { queued: '排队中', running: '识别中', retrying: '识别出错，稍后自动重试' };

// 识别中的批次说明：排队中、已识别 3/7 段、出错重试。progress 按实际识别的段数计，没切的图算 1 段。
function shotProgressText(item) {
  const total = item?.progress?.total || 0, done = Math.min(total, item?.progress?.completed || 0);
  if (item?.phase === 'retrying') return shotPhaseText.retrying + (total > 1 ? '（已识别 ' + done + '/' + total + ' 段）' : '');
  if (item?.phase === 'running' && total > 1) return '已识别 ' + done + '/' + total + ' 段';
  return Object.hasOwn(shotPhaseText, item?.phase) ? shotPhaseText[item.phase] : '识别中';
}


function mobilePlanLine(card) {
  const first = card.planSummary?.first;
  const actions = card.planSummary?.actions || [];
  const group = card.planBucket;
  if (card.contactRestricted || group === 'stop') return { status:'勿扰',description:'暂停主动联系',tone:'' };
  if (card.planRestriction === 'closed') return { status:'已结案',description:stageLabels[card.stage] || '已结案',tone:'' };
  const known = first && ['review','retry','hold'].includes(first.state);
  const status = known ? { review:'待确认',retry:'待重排',hold:'已暂停' }[first.state] :
    group === 'done' ? '已完成' : group === 'late' ? '逾期' + (first?.start ? ' ' + first.start : '') :
    group === 'today' ? first?.start || '未定时' : group === 'wait' ? compactDate(first?.day) || '等待' : '未安排';
  const steps = actions.map(item => item.state === 'done' ? (item.kind === 'paper' ? '已发资料' : '已完成') :
    item.state === 'retry' ? '待重排' : item.title || followupKinds[item.kind]);
  const description = steps.join(' → ') || (group === 'done' ? '任务已完成' : card.nextStep || '暂无安排');
  return { status,description,tone:group === 'late' ? 'danger' : known ? 'warn' : group === 'today' ? 'today' : group === 'done' ? 'done' : '' };
}

function customerCard(card) {
  const link = element('a', undefined, 'customer-card');
  link.href = homePath + 'c/' + encodeURIComponent(card.id);
  link.dataset.customerId = card.id;
  const { bucket, reason, dueDate } = card.actionBucket;
  const plan = card.planSummary && mobilePlanLine(card);
  let dotTone = '';
  if (plan) {
    dotTone = plan.tone === 'danger' ? 'danger' : plan.tone === 'warn' ? 'amber' : plan.tone === 'today' ? 'cyan' : '';
    if (dotTone === 'danger' || dotTone === 'amber') link.dataset.rim = dotTone;
  } else if (bucket === 'P0_URGENT') {
    link.classList.add('awaiting-reply');
    link.dataset.rim = 'amber';
    dotTone = 'amber';
  } else if (bucket === 'P1_OVERDUE') {
    link.dataset.rim = 'danger';
    dotTone = 'danger';
  } else if (card.grade?.reviewDue || card.gradeSuggestion || card.aiPendingSuggestion) {
    link.dataset.rim = 'amber';
    dotTone = 'amber';
  } else if (bucket === 'P1_DUE') {
    dotTone = 'cyan';
  }

  const avatar = element('span', avatarInitial(card.name), 'customer-avatar');
  avatar.setAttribute('aria-hidden', 'true');
  avatar.dataset.tone = String(avatarTone(card.name));

  const body = element('div', undefined, 'customer-summary');
  const heading = element('div', undefined, 'card-heading');
  const short = (card.name || '未命名客户').split(/\s+·\s+/u)[0];
  const displayName = card.organization && !short.includes(card.organization) ? short + ' · ' + card.organization : card.name;
  heading.append(
    element('strong', displayName || '未命名客户'),
    gradeBadge(card.grade?.grade),
    element('span', stageLabels[card.stage], 'stage-label')
  );

  const line2 = element('div', undefined, 'row-line-2');
  const dot = element('i', undefined, 'status-dot');
  if (dotTone) dot.dataset.tone = dotTone;
  const description = plan?.description || [bucketReasons[reason] || reason, card.nextStep?.trim()].filter(Boolean).join(' · ');
  line2.append(dot, element('p', description, 'row-description'));
  body.append(heading, line2);

  // 最多展示 3 枚微标，优先保留只读与联系限制。
  const badges = element('div', undefined, 'badges');
  const pushMicro = (text, cls = '') => {
    if (badges.childElementCount < 3) badges.append(element('span', text, cls));
  };
  if (card.readOnly || card.canEdit === false) pushMicro((card.ownerName || '同事') + ' · 只读', 'tag-mini');
  if (card.contactRestricted) pushMicro('限制联系', 'attention');
  if (card.disposition?.status === 'waived') pushMicro('无需上传', 'tag-mini');
  if (card.manualEntry === true) pushMicro('手动添加', 'tag-mini');
  if (card.grade?.reviewDue) pushMicro('待复核', 'attention');
  else if (card.gradeSuggestion || card.aiPendingSuggestion) pushMicro('AI 建议', 'attention');
  const uploadHint = lastUploadHint(card);
  if (uploadHint?.stale) pushMicro(uploadHint.text, 'attention');
  const { productTags, customTags } = extractTagGroups(card);
  for (const prod of productTags.slice(0, 1)) pushMicro(prod, 'tag-mini');
  for (const custom of customTags.slice(0, 1)) pushMicro(custom, 'tag-mini custom');
  if (badges.childElementCount) body.append(badges);

  const side = element('div', undefined, 'customer-aside');
  const badge = plan ? element('span',plan.status,'status-badge ' + plan.tone) : statusBadge(bucket);
  const inlineStatus = element('span', undefined, 'row-status-inline ' + (badge.className.replace('status-badge', '').trim()));
  const sideDot = element('i', undefined, 'status-dot');
  if (dotTone) sideDot.dataset.tone = dotTone;
  inlineStatus.append(sideDot, element('span', badge.textContent));
  side.append(inlineStatus);
  const subParts = [];
  if (card.wecomAccountName) subParts.push(card.wecomAccountName);
  const date = compactDate(dueDate || card.nextFollowAt);
  if (date && !plan) subParts.push('下次 ' + date);
  if (subParts.length) side.append(element('small', subParts.join(' · ')));

  link.append(avatar, body, side);
  return link;
}

// 客户列表上方的截图识别入口：识别中、待核对的批次，点一条进到该客户，识别好的直接打开核对。
function shotTray({ navigate }) {
  const root = element('section', undefined, 'shot-tray glass-card');
  root.setAttribute('aria-label', '截图识别');
  root.hidden = true;
  function draw(items) {
    root.replaceChildren();
    if (!items.length) { root.hidden = true; return; }
    const running = items.filter(item => item.status === 'recognizing').length;
    const ready = items.length - running;
    const head = element('div', undefined, 'shot-tray-head');
    head.append(element('strong', '截图识别'),
      element('small', [running && '识别中 ' + running, ready && '待核对 ' + ready].filter(Boolean).join(' · ')));
    const list = element('div', undefined, 'shot-tray-list');
    for (const item of items) {
      const button = element('button', undefined, 'shot-tray-item');
      button.type = 'button';
      button.dataset.state = item.status === 'recognizing' ? 'busy' : 'ready';
      button.append(element('span', item.customerName || '客户'),
        element('small', item.status === 'recognizing' ? shotProgressText(item) : '待核对'));
      if (item.sameBinding === false) {
        button.disabled = true;
        button.title = '这批截图是用另一个企微号上传的，请切换到该企微号后核对';
      }
      button.addEventListener('click', () => {
        if (item.status === 'pending_confirmation') shotJobs.want(item.pendingBatchId);
        const href = homePath + 'c/' + encodeURIComponent(item.customerId);
        if (typeof navigate === 'function') navigate(href); else location.href = href;
      });
      list.append(button);
    }
    root.append(head, list);
    root.hidden = false;
  }
  return { root, draw };
}

// 客户行右侧挂「截图识别中 / 截图待核对」，待核对优先。
function paintShotFlags(results, items) {
  const states = new Map();
  for (const item of items) if (states.get(item.customerId) !== 'pending_confirmation') states.set(item.customerId, item.status);
  for (const card of results.querySelectorAll('.customer-card')) {
    card.querySelector('.shot-flag')?.remove();
    const state = states.get(card.dataset.customerId);
    if (!state) continue;
    const ready = state === 'pending_confirmation';
    const flag = element('small', ready ? '截图待核对' : '截图识别中', 'shot-flag' + (ready ? ' ready' : ''));
    (card.querySelector('.customer-aside') || card).append(flag);
  }
}

function receptionPrompt({ active, request, currentToken, signal }) {
  const conflict = active.receptionState === 'conflict';
  const panel = element('details', undefined, 'mc-limits reception-notice');
  const summary = element('summary', conflict ? '接待号待核实' : '核验接待号');
  const note = element('p', conflict ? '接待号存在冲突，请联系销售管理员。已有客户可照常跟进。'
    : '请用本人企业微信核验接待号。确认后，新客户会自动分到你名下。暂不核验也可跟进已有客户。', 'detail-meta');
  const actions = element('div', undefined, 'inline-actions');
  const fallback = element('p', conflict ? '管理员处理完成后，请重新登录。' : '手机授权不便时，可在电脑工作台扫码核验。', 'detail-meta');
  fallback.setAttribute('role', 'status');
  const hideKey = 'reception-later:' + active.person.id;
  try { panel.open = sessionStorage.getItem(hideKey) !== '1'; } catch { panel.open = true; }
  const later = actionButton('稍后', () => {
    panel.open = false;
    try { sessionStorage.setItem(hideKey, '1'); } catch { /* Private browsing can disable storage. */ }
  });
  const next = () => returnPath(location.pathname + location.search + location.hash);
  if (!conflict) {
    const start = actionButton('核验接待号', async () => {
      if (start.disabled || currentToken() !== active.token) return;
      start.disabled = true;
      try {
        const result = await request('/auth/wecom/start?' + new URLSearchParams({ next: next() }),
          { method: 'POST', json: {}, signal, token: active.token });
        if (signal.aborted || currentToken() !== active.token) return;
        const dest = new URL(result.url);
        if (dest.origin !== 'https://open.weixin.qq.com' || dest.pathname !== '/connect/oauth2/authorize') throw new Error();
        location.assign(dest.href);
      } catch (error) {
        if (!signal.aborted) fallback.textContent = (error.message || '未能打开企业微信。') + '请改在电脑工作台扫码。';
      } finally { start.disabled = false; }
    });
    start.classList.add('primary');
    actions.append(start);
  }
  actions.append(later);
  const refresh = actionLink('重新用飞书登录', authStart('workbench', next()));
  refresh.addEventListener('click', () => { refresh.href = authStart('workbench', next()); });
  actions.append(refresh);
  panel.append(summary, note, actions, fallback);
  return panel;
}

function customersPage({ request, signal, show, logout, navigate, bossViewer = false, bossReturnHref = homePath + 'boss', active, currentToken }) {
  const pilot = !bossViewer && Boolean(active?.receptionState);
  const main = emptyState('客户列表');
  main.className = 'crm-page';
  const readonlySlot = element('div');
  const pulseSlot = element('div');
  const accountBar = element('div', undefined, 'account-pills');
  accountBar.hidden = true;
  accountBar.setAttribute('role', 'tablist');
  accountBar.setAttribute('aria-label', '企微接待号');

  const tabs = element('nav', undefined, 'bucket-tabs');
  tabs.setAttribute('aria-label', '待办分组');
  const filters = readFilters(location.search);
  const fromBoss = bossViewer;
  if (pilot) delete filters.wecomAccount;
  if (!fromBoss) delete filters.focus;
  if (fromBoss || filters.ownerId) { delete filters.planBucket; if (filters.scope !== 'all') delete filters.scope; }
  else if (!filters.bucket && !filters.planBucket) {
    filters.planBucket = 'all'; filters.scope = 'mine';
  }
  const scopeBar = element('div',undefined,'fu-scope');
  function addCustomer() {
    if (signal.aborted || bossViewer || filters.ownerId) return;
    customerEditor({
      type: 'manual', signal,
      async save(json, close) {
        const created = await request('/customers', { method: 'POST', json, signal });
        if (signal.aborted) return;
        close();
        toast(created.feishuNotice?.queued ? '已添加客资，正在同步飞书播报' : '已添加客资');
        navigate(homePath + 'c/' + encodeURIComponent(created.customer.id));
      },
    });
  }
  function drawScope() {
    scopeBar.replaceChildren();
    if (fromBoss || filters.ownerId) { scopeBar.hidden = true; return; }
    if (filters.planBucket || list?.groupingUnavailable || filters.scope === 'all') {
      for (const [scope,label] of [['mine','我的客户'],['all','全部客户']]) {
        const button = actionButton(label, () => {
          if ((filters.scope || (filters.planBucket ? 'all' : '')) === scope) return;
          filters.scope = scope; filters.bucket = ''; filters.planBucket = 'all'; reset();
        });
        button.setAttribute('aria-pressed',String((filters.scope || (filters.planBucket ? 'all' : '')) === scope));
        scopeBar.append(button);
      }
    }
    if (list?.groupingUnavailable) {
      scopeBar.append(element('small','计划分组暂不可用'),actionButton('重试分组',()=>{
        filters.bucket=''; filters.planBucket='all'; filters.scope='mine'; reset();
      }));
    } else if (!filters.planBucket) scopeBar.append(element('small','按原客户状态分组'));
    const add = actionButton('+ 添加客资', addCustomer);
    add.classList.add('primary', 'add-customer');
    scopeBar.append(add);
  }

  const search = element('input');
  search.type = 'search';
  search.placeholder = '客户、机构或下一步';
  search.setAttribute('aria-label', '搜索客户');
  search.value = filters.q;

  const panel = element('details', undefined, 'filter-panel');
  const summary = element('summary', '筛选', 'action');
  const stage = choiceSelect(stageLabels, filters.stage, '全部阶段');
  const grade = choiceSelect(gradeLabels, filters.grade, '全部评级');
  panel.append(summary);
  const mode = choiceSelect({ plan:'跟进计划分组',crm:'原客户状态分组' }, filters.planBucket ? 'plan' : 'crm');
  if (!fromBoss && !filters.ownerId) {
    const switcher = element('label','分组方式');
    switcher.append(mode);
    mode.addEventListener('change', () => {
      filters.planBucket = mode.value === 'plan' ? 'all' : '';
      filters.scope = filters.planBucket ? 'mine' : '';
      filters.bucket = '';
      panel.open = false;
      reset();
    });
    panel.append(switcher);
  }
  for (const [text, select] of [['阶段', stage], ['评级', grade]]) {
    const label = element('label', text);
    label.append(select);
    panel.append(label);
  }
  const refresh = actionButton('刷新', () => reset());
  const drawerOps = element('div', undefined, 'inline-actions');
  drawerOps.append(refresh, logout);
  const limitPanel = element('details',undefined,'mc-limits');
  limitPanel.hidden = true;
  // 销售列表的工作号筛选收进「筛选」，不再单独占一行。
  if (!bossViewer) {
    if (!pilot) panel.append(accountBar);
    panel.append(limitPanel);
  }
  panel.append(drawerOps);

  function showLimits() {
    const editable = accounts.filter(a => a.canEditRestriction && (!pilot || a.ownerId === active.person.id));
    if (bossViewer || !editable.length) return;
    limitPanel.hidden = false;
    const due = editable.filter(a => a.restriction?.reminder);
    limitPanel.replaceChildren(element('summary',(pilot ? '接待号限加' : '我的企微账号') + (due.length ? ' · ' + due.length + ' 条限加提醒' : '')),
      element('p','限加只影响新增好友。按北京时间填写，日期与时刻可留空。','detail-meta'));
    for (const account of editable) {
      const saved = account.restriction;
      const group = element('details',undefined,'mc-limit');
      group.open = !!saved?.reminder;
      const name = (account.displayName || account.name) + ' · ' + account.userId.slice(-6);
      group.append(element('summary',name + ' · ' + (saved?.label || '登记限加')));
      if (!pilot && account.previousNames?.length) group.append(element('small','曾用名 · '+account.previousNames.join('、')));
      if (!pilot && account.lastSyncedAt) group.append(element('small','同步于 '+new Date(account.lastSyncedAt).toLocaleString('zh-CN')));
      const field = (type, label, value) => {
        const wrap = element('label',label), input = element('input');
        input.type = type;
        input.value = value || '';
        wrap.append(input);
        group.append(wrap);
        return input;
      };
      const date = field('date','截止日期',saved?.until.slice(0,10));
      const time = field('time','截止时间',saved?.until.slice(11));
      const message = element('p','','detail-meta');
      const save = async action => {
        if (action === 'limit' && time.value && !date.value) { message.textContent = '请先选择日期'; return; }
        if (group.hasAttribute('aria-busy')) return;
        group.setAttribute('aria-busy','true');
        try {
          const data = await request('/wecom-accounts/' + encodeURIComponent(account.corpId) + '/' + encodeURIComponent(account.userId),
            { method:'POST',signal,json:{restriction:{action,version:saved?.version || 0,until:date.value + (time.value ? 'T'+time.value : '')}} });
          if (signal.aborted) return;
          account.restriction = data.restriction;
          showLimits();
          drawAccounts();
        } catch (error) { message.textContent = error.message || '保存失败，请刷新后重试'; }
        finally { group.removeAttribute('aria-busy'); }
      };
      group.append(actionButton('保存限加期限',()=>save('limit')));
      if (saved && saved.status !== 'normal') group.append(actionButton('确认已恢复',()=>save('restore')));
      group.append(message);
      limitPanel.append(group);
    }
  }

  const results = element('section', undefined, 'results');
  results.setAttribute('aria-label', '客户列表');
  const footerStrip = element('div', undefined, 'list-footer-strip');
  footerStrip.hidden = true;
  const tail = element('div', undefined, 'list-tail');
  const searchBox = element('div', undefined, 'search-box');
  searchBox.append(search);
  const searchRow = element('div', undefined, 'search-row');
  searchRow.append(searchBox);
  const sync = { account: filters.wecomAccount || '' };
  const tray = fromBoss ? null : shotTray({ navigate });
  if (fromBoss) {
    const tools = element('div', undefined, 'list-tools');
    tools.append(scopeBar, panel);
    main.append(readonlySlot, pulseSlot, searchRow, tools, accountBar, tabs, results, footerStrip, tail);
  } else {
    // 顶部标题与 AI 军师入口 → 搜索与分组 → 客户列表 → 底部轻提示（我的计划、截图识别）。
    main.classList.add('sales-list-page');
    const heading = main.querySelector('h1');
    const headBar = element('div', undefined, 'list-page-head');
    const coachEntry = actionLink('AI 军师', homePath + 'coach');
    coachEntry.classList.add('cobalt-soft', 'list-coach-entry');
    coachEntry.replaceChildren(iconSvg('sparkles', 15), element('span', 'AI 军师'));
    if (heading) headBar.append(heading);
    headBar.append(coachEntry);
    main.prepend(headBar);
    if (!bossViewer && active) directiveEntry({ headBar, active, currentToken, request, signal });
    if (active?.sessionKind === 'sales_feishu') main.append(receptionPrompt({ active, request, currentToken, signal }));
    searchRow.append(panel);
    const controls = element('section', undefined, 'list-controls');
    controls.setAttribute('aria-label', '搜索与分组');
    controls.append(searchRow, scopeBar, tabs);
    const hints = element('section', undefined, 'list-hints');
    hints.setAttribute('aria-label', '待办提示');
    hints.append(tray.root, followupQueue({ request, signal, pulseSlot, sync }));
    main.append(controls, results, footerStrip, tail, hints);
  }

  let accounts = [];
  let list, cycle, observer, debounce, scrollTimer, busy;
  let restoring = true;
  const saved = history.state?.customerList;
  history.scrollRestoration = 'manual';
  let scheduleKey;
  sync.update = page => {
    const key = JSON.stringify([page.counts,page.today]);
    const old = scheduleKey; scheduleKey = key;
    if (!old || old === key || busy || !filters.planBucket || !list?.page || signal.aborted) return;
    if (list.pageCount > 1) {
      if (!tail.querySelector('[data-sync]')) {
        const button = actionButton('计划有变化，刷新列表', () => reset());
        button.dataset.sync = 'true'; tail.prepend(button);
      }
      return;
    }
    const current = cycle;
    const latest = createCustomerList(request,filters,current.signal);
    void latest.first().then(() => {
      if (current.signal.aborted || busy || list.pageCount > 1 || !latest.page.planCounts) return;
      list = latest; drawPage();
    }).catch(() => { /* Continue displaying the last known page when offline. */ });
  };

  function remember() {
    if (!restoring && !signal.aborted) {
      history.replaceState({ ...history.state, customerList: { y: window.scrollY, pages: list.pageCount } }, '');
    }
  }
  function syncUrl() {
    const url = new URL(location.href);
    for (const key of ['bucket', 'stage', 'grade', 'q', 'wecomAccount', 'ownerId', 'tag','scope','planBucket','focus']) url.searchParams.delete(key);
    for (const [key, value] of filterParams(filters)) url.searchParams.set(key, value);
    history.replaceState(history.state, '', url);
  }

  window.addEventListener('scroll', () => {
    if (!scrollTimer && !restoring) scrollTimer = setTimeout(() => { scrollTimer = null; remember(); }, 500);
  }, { signal, passive: true });
  main.addEventListener('click', remember, { capture: true, signal });
  window.addEventListener('pagehide', remember, { signal, capture: true });
  signal.addEventListener('abort', () => {
    cycle?.abort();
    observer?.disconnect();
    clearTimeout(debounce);
    clearTimeout(scrollTimer);
  }, { once: true });

  function drawSummary() {
    const account = !fromBoss && accounts.find(acc => acc.corpId + ':' + acc.userId === filters.wecomAccount);
    summary.textContent = [stageLabels[filters.stage], gradeLabels[filters.grade],
      account && (account.displayName || account.name || account.userId)].filter(Boolean).join(' · ') || '筛选';
  }

  function drawAccounts() {
    drawSummary();
    if (pilot || !accounts.length) {
      accountBar.hidden = true;
      return;
    }
    accountBar.hidden = false;
    accountBar.replaceChildren();
    const totalCount = accounts.reduce((sum, acc) => sum + (Number(acc.customerCount) || 0), 0);
    const allBtn = element('button', undefined, 'account-pill');
    allBtn.type = 'button';
    allBtn.setAttribute('aria-pressed', String(!filters.wecomAccount));
    allBtn.append(element('span', '全部企微号'), element('small', String(totalCount)));
    allBtn.addEventListener('click', () => {
      filters.wecomAccount = '';
      reset();
    });
    accountBar.append(allBtn);

    for (const acc of accounts) {
      const key = acc.corpId + ':' + acc.userId;
      const btn = element('button', undefined, 'account-pill');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(filters.wecomAccount === key));
      const title = acc.displayName || acc.name || acc.userId;
      btn.append(element('span', title));
      if (acc.restriction?.reminder && acc.canEditRestriction) btn.append(element('small',acc.restriction.label));
      if (Number.isFinite(acc.customerCount)) btn.append(element('small', String(acc.customerCount)));
      btn.addEventListener('click', () => {
        filters.wecomAccount = filters.wecomAccount === key ? '' : key;
        reset();
      });
      accountBar.append(btn);
    }
  }

  function drawTabs(counts) {
    tabs.replaceChildren();
    if (filters.focus) {
      for (const [key,label] of [['','跟进中 S/A'],['P1_OVERDUE','S/A 逾期']]) {
        const button = actionButton(label, () => { filters.bucket = key; reset(); });
        button.classList.add('filter-pill');
        button.setAttribute('aria-pressed', String(key === (filters.bucket || '')));
        tabs.append(button);
      }
      return;
    }
    const group = filters.planBucket ? 'planBucket' : 'bucket';
    for (const [key, label] of Object.entries(filters.planBucket ? customerPlanLabels : bucketLabels)) {
      const button = actionButton(label, () => { filters[group] = key; reset(); });
      button.classList.add('filter-pill');
      button.append(element('span', counts?.[key] ?? '—'));
      button.setAttribute('aria-pressed', String(key === filters[group]));
      tabs.append(button);
    }
  }

  function drawFooterStrip(page) {
    if (page.planCounts) {
      footerStrip.hidden = false;
      footerStrip.replaceChildren(element('span',page.items.length + ' / ' + page.planCounts[filters.planBucket] + ' 位客户'),
        element('span','逾期 ' + page.planCounts.late + ' 人 · 今天 ' + page.planCounts.today + ' 人'));
      return;
    }
    const counts = page?.counts || {};
    const total = Object.entries(counts).reduce((sum, [key, n]) => key === 'GRADE_UPDATE' ? sum : sum + (Number(n) || 0), 0);
    footerStrip.hidden = !page?.items?.length && !total;
    if (footerStrip.hidden) return;
    footerStrip.replaceChildren(
      element('span', (page.items.length || 0) + ' 位已加载 · 分组共 ' + total + ' 位'),
      element('span', '等我回 ' + (counts.P0_URGENT || 0) + ' · 逾期 ' + (counts.P1_OVERDUE || 0) + ' · 待更新 ' + (counts.GRADE_UPDATE || 0))
    );
  }

  function drawPulse(page) {
    const counts = page?.counts;
    pulseSlot.replaceChildren();
    if (!counts) return;
    const p0 = Number(counts.P0_URGENT) || 0;
    const p1o = Number(counts.P1_OVERDUE) || 0;
    const p1d = Number(counts.P1_DUE) || 0;
    const p2 = Number(counts.P2_WAITING) || 0;
    const p3 = Number(counts.P3_CLOSED) || 0;
    const reviewCount = Number(counts.GRADE_UPDATE) || 0;
    const staleUploads = (page?.items || []).filter(item => lastUploadHint(item)?.stale).length;
    const dueNow = p0 + p1o + p1d;
    const card = element('section', undefined, 'mobile-pulse-card');
    card.setAttribute('aria-label', '今日跟进脉搏');
    const top = element('div', undefined, 'mobile-pulse-top');
    const left = element('div', undefined, 'mobile-pulse-left');
    const copy = element('div', undefined, 'mobile-pulse-copy');
    copy.append(
      element('strong', '待跟进客户'),
      element('small', dueNow > 0 ? '等我回 ' + p0 + ' · 逾期 ' + p1o + ' · 今日到期 ' + p1d : '当前分组暂无紧急客户')
    );
    left.append(copy);
    const pill = element('span', dueNow > 0 ? '剩余 ' + dueNow + ' 位' : '暂无待办', 'status-badge ' + (dueNow === 0 ? 'ok' : p1o > 0 ? 'danger' : 'warn'));
    top.append(left, pill);
    card.append(top);
    const segs = [
      ['P0_URGENT', p0, '#d97706'],
      ['P1_OVERDUE', p1o, '#e5484d'],
      ['P1_DUE', p1d, '#7c5cff'],
      ['P2_WAITING', p2, '#266df0'],
      ['P3_CLOSED', p3, '#18a058'],
    ].filter(([, n]) => n > 0);
    if (segs.length) {
      const bar = element('div', undefined, 'mobile-pulse-bar');
      for (const [key, n, color] of segs) {
        const seg = element('button', undefined, 'mobile-pulse-seg');
        seg.type = 'button';
        seg.setAttribute('aria-label', (bucketLabels[key] || key) + ' ' + n);
        if (seg.style) { seg.style.flex = String(n); seg.style.background = color; }
        seg.addEventListener('click', () => { filters.bucket = key; reset(); });
        bar.append(seg);
      }
      card.append(bar);
    }
    if (reviewCount > 0 || staleUploads > 0) {
      const closure = element('div', undefined, 'quick-chips');
      if (reviewCount > 0) {
        const b = actionButton('待复核评级 ' + reviewCount + ' 位 →', () => { filters.bucket = 'GRADE_UPDATE'; reset(); });
        b.classList.add('quick-chip', 'gap-chip');
        closure.append(b);
      }
      if (staleUploads > 0) {
        const b2 = actionButton('本页 ' + staleUploads + ' 位建议补传截图', () => {
          const target = (page?.items || []).find(item => lastUploadHint(item)?.stale);
          if (target) {
            if (typeof navigate === 'function') navigate(homePath + 'c/' + encodeURIComponent(target.id));
            else location.href = homePath + 'c/' + encodeURIComponent(target.id);
          }
        });
        b2.classList.add('quick-chip');
        closure.append(b2);
      }
      card.append(closure);
    }
    pulseSlot.append(card);
  }

  function drawPage() {
    const { page } = list;
    const isReadOnly = fromBoss;
    readonlySlot.replaceChildren();
    if (isReadOnly) {
      const scopeName = filters.ownerId ? '指定销售视图' : filters.wecomAccount ? '企微号只读穿透' : '只读查看';
      readonlySlot.append(readOnlyBanner({
        label: scopeName,
        onBack: () => {
          if (typeof navigate === 'function') navigate(bossReturnHref);
          else location.href = bossReturnHref;
        },
      }));
    }
    // 销售列表的分组标签已带人数，脉搏卡只留给老板只读视图。
    if (fromBoss && !filters.focus) drawPulse(page);
    drawAccounts();
    drawScope();
    mode.value = filters.planBucket ? 'plan' : 'crm';
    tabs.setAttribute('aria-label',filters.planBucket ? '按计划分组的客户人数' : '原客户状态分组');
    drawTabs(page.planCounts || page.counts);
    results.replaceChildren(...page.items.map(customerCard));
    if (tray) paintShotFlags(results, shotJobs.items());
    if (!page.items.length) results.append(element('p', '当前分组没有符合条件的客户。', 'list-state'));
    drawFooterStrip(page);
    tail.replaceChildren();
    observer?.disconnect();
    if (!page.nextCursor) return;
    const more = actionButton('加载更多', () => load(true));
    tail.append(more);
    if ('IntersectionObserver' in window) {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting) && more.isConnected) load(true);
      });
      observer.observe(more);
    }
  }

  async function load(append, restore) {
    if (busy || signal.aborted) return;
    const current = cycle;
    busy = true;
    observer?.disconnect();
    results.setAttribute('aria-busy','true');
    if (append) tail.replaceChildren(element('p','加载中…','list-state'));
    try {
      await (append && list.page ? list.more() : list.first());
      if (current.signal.aborted) return;
      Object.assign(filters, list.filters);
      syncUrl();
      while (restore?.y > 0 && list.pageCount < restore.pages && list.page.nextCursor) {
        await list.more();
        if (current.signal.aborted) return;
        if (list.pageCount === 1) break;
      }
      drawPage();
      if (restore) window.scrollTo(0, restore.y || 0);
      restoring = false;
      remember();
    } catch (error) {
      if (current.signal.aborted) return;
      if (!append) results.replaceChildren();
      tail.replaceChildren(element('p', filters.focus && error.status === 400 ? '当前服务暂不支持重点名单，请返回看板。' : error.message), actionButton('重试', () => load(append, restore)));
    } finally {
      if (!current.signal.aborted) { busy = false; results.setAttribute('aria-busy','false'); }
    }
  }

  function reset(restore) {
    clearTimeout(debounce);
    observer?.disconnect();
    cycle?.abort();
    cycle = new AbortController();
    busy = false;
    filters.q = Array.from(search.value).slice(0, 40).join('');
    search.value = filters.q;
    filters.stage = stage.value;
    filters.grade = grade.value;
    sync.setAccount?.(filters.wecomAccount || '');
    list = createCustomerList(request, filters, cycle.signal);
    restoring = true;
    if (!restore) {
      window.scrollTo(0, 0);
      history.replaceState({ ...history.state, customerList: { y: 0, pages: 1 } }, '');
    }
    syncUrl();
    drawAccounts();
    drawScope();
    drawTabs();
    footerStrip.hidden = true;
    results.replaceChildren(element('div', '正在加载客户…', 'skeleton'));
    tail.replaceChildren();
    load(false, restore);
  }

  function refilter() {
    filters.bucket = '';
    if (filters.planBucket) filters.planBucket='all';
    reset();
  }
  function scheduleSearch(event) {
    clearTimeout(debounce);
    if (!event.isComposing) debounce = setTimeout(refilter, 300);
  }
  search.addEventListener('input', scheduleSearch);
  search.addEventListener('compositionend', scheduleSearch);
  for (const select of [stage, grade]) select.addEventListener('change', refilter);

  let touch;
  main.addEventListener('touchstart', event => {
    touch = window.scrollY <= 0 && event.touches.length === 1 ? event.touches[0] : null;
  }, { passive: true });
  main.addEventListener('touchend', event => {
    const end = event.changedTouches[0];
    if (touch && end.clientY - touch.clientY > 80 && Math.abs(end.clientX - touch.clientX) < 50 && window.scrollY <= 0) reset();
    touch = null;
  }, { passive: true });

  // 非阻塞拉取动态企微工作号（老后端不存在此接口时静默降级）。
  if (!pilot || active.receptionState === 'ready') request('/wecom-accounts', { signal })
    .then(data => {
      if (signal.aborted || !Array.isArray(data?.accounts)) return;
      accounts = data.accounts;
      drawAccounts();
      showLimits();
    })
    .catch(() => undefined);

  const redline = actionLink('红线处置', homePath + 'redline');
  redline.classList.add('nav-link');
  if (fromBoss && typeof main.classList?.add === 'function') {
    main.classList.add('has-boss-dock');
    main.append(bossBottomDock('workbench', navigate));
  }
  if (fromBoss) show(main, redline);
  else show(main, actionButton('待补录音', () => callPendingList({ request, signal,
    onSelect: slot => void openPendingCall(slot, request, signal, () => reset(false)) })), redline);
  if (tray && active?.sessionKind !== 'sales_feishu') {
    const stop = shotJobs.subscribe(items => { tray.draw(items); paintShotFlags(results, items); });
    signal.addEventListener('abort', stop, { once: true });
    shotJobs.start();
  }
  reset(saved);
}


// The desktop and H5 dialogs share the same timeline. The caller supplies
// either the authenticated PC audio URL or a session-bound H5 blob loader.
function mountCallTranscript(host, options) {
  const { id, recording, request, formatTime, mediaPath, fetchAudio, close, refresh, plan, adjust, revoked } = options;
  const { recordingId, selected, transcriptVersion } = recording;
  const controller = new AbortController();
  const { signal } = controller;
  const dialog = host.closest('dialog');
  dialog?.classList.add('ct-dialog');
  const icons = {
    call:'M22 17v3a2 2 0 0 1-2.2 1.9A20 20 0 0 1 2.1 4.2 2 2 0 0 1 4 2h3a2 2 0 0 1 2 1.7l.8 3.1a2 2 0 0 1-.5 2L8 10a16 16 0 0 0 6 6l1.2-1.3a2 2 0 0 1 2-.5l3.1.8A2 2 0 0 1 22 17ZM14 6a5 5 0 0 1 4 4M14 2a9 9 0 0 1 8 8',
    search:'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5.5 5 5',
    expand:'M9 4H4v5M15 4h5v5m0 6v5h-5M4 15v5h5',
    close:'m5 5 14 14M19 5 5 19',
    up:'m5.5 15 6.5-6.5 6.5 6.5', down:'m5.5 9 6.5 6.5L18.5 9',
    play:'M6 3 21 12 6 21Z', pause:'M5 4h5v16H5zM14 4h5v16h-5z',
    sound:'M11 4 6 9H2v6h4l5 5ZM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14',
    mute:'M11 4 6 9H2v6h4l5 5ZM16 9l6 6m0-6-6 6',
    back:'M3 10a9 9 0 1 1 1.5 7.5M3 4v6h6M14.6 8.5h-4l-.5 3.3c6-2.1 6 5.5.4 4.2l-.8-.4',
    forward:'M21 10a9 9 0 1 0-1.5 7.5M21 4v6h-6M14.6 8.5h-4l-.5 3.3c6-2.1 6 5.5.4 4.2l-.8-.4',
    repeat:'m16 2 4 4-4 4M20 6H7a4 4 0 0 0-4 4v1m5 11-4-4 4-4m-4 4h13a4 4 0 0 0 4-4v-1M11 10l1.5-1v6',
    info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.3',
  };
  function icon(key) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns,'svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    const path = document.createElementNS(ns,'path');
    path.setAttribute('d',icons[key]);
    svg.append(path);
    return svg;
  }
  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function button(label, fn, cls = '', glyph, iconOnly = false) {
    const el = node('button','ct-button ' + cls);
    el.type = 'button';
    el.setAttribute('aria-label',label);
    if (glyph) el.append(icon(glyph));
    if (iconOnly) el.title = label;
    else el.append(node('span','',label));
    el.addEventListener('click',fn);
    return el;
  }
  function setIcon(el, glyph, label) {
    el.replaceChildren(icon(glyph));
    el.title = label;
    el.setAttribute('aria-label',label);
  }
  function stamp(seconds) {
    if (!Number.isFinite(seconds)) return '--:--';
    return [Math.floor(seconds/60),Math.floor(seconds%60)].map(v=>String(v).padStart(2,'0')).join(':');
  }
  const root = node('div','ct-view');
  const bar = node('div','ct-bar');
  const heading = node('div','ct-title');
  heading.append(icon('call'),'通话转写');
  const date = node('div','ct-stamp');
  const count = node('span','ct-count');
  const find = button('搜索转写',toggleSearch,'ct-push','search',true);
  const expand = button('放大窗口',()=>{
    const wide = dialog?.classList.toggle('ct-wide');
    expand.setAttribute('aria-pressed',String(wide));
    expand.title = wide ? '还原窗口' : '放大窗口';
  },'ct-expand','expand',true);
  bar.append(heading,node('i','ct-divider'),date,count,find,expand,node('i','ct-divider'),button('关闭通话转写',close,'','close',true));
  const search = node('div','ct-search');
  const input = node('input');
  input.type = 'search';
  input.maxLength = 80;
  input.placeholder = '搜索本页转写内容';
  input.setAttribute('aria-label',input.placeholder);
  const found = node('span','ct-help');
  found.setAttribute('role','status');
  search.hidden = true;
  search.append(input,found,button('上个结果',()=>findMatch(-1),'','up',true),
    button('下个结果',()=>findMatch(1),'','down',true),button('关闭搜索',toggleSearch,'','close',true));
  const player = node('div','ct-player');
  const audio = node('audio');
  audio.preload = 'none';
  const seekBar = node('div','ct-seek');
  const play = button('播放原音',togglePlayback,'ct-play','play',true);
  const track = node('div','ct-track');
  const base = node('div','ct-ruler'), fill = node('div','ct-ruler ct-done');
  // A time ruler, not decoded waveform data. Keep the original audio lazy.
  function resizeRuler() {
    const n = Math.max(12,Math.floor(track.clientWidth / 4.2));
    if (base.childElementCount === n) return;
    const ticks = document.createDocumentFragment();
    for (let i=0;i<n;i++) {
      const tick = node('i');
      tick.style.height = [16,24,19,30,18,10,15,27,32,21,12,7,18,26,19,12,30,24,14][i%19]+'px';
      ticks.append(tick);
    }
    fill.replaceChildren(ticks.cloneNode(true));
    base.replaceChildren(ticks);
  }
  const range = node('input');
  range.type = 'range'; range.min = '0'; range.step = '0.01'; range.value = '0';
  range.setAttribute('aria-label','播放位置');
  track.append(base,fill,node('i','ct-cursor'),range);
  const clock = node('div','ct-clock');
  const elapsed = node('time','','00:00'), total = node('span');
  clock.append(elapsed,total);
  const mute = button('静音',()=>{
    audio.muted = !audio.muted;
    setIcon(mute,audio.muted?'mute':'sound',audio.muted?'取消静音':'静音');
  },'ct-volume','sound',true);
  seekBar.append(play,track,clock,mute);
  const tools = node('div','ct-tools');
  const speed = node('select','ct-speed');
  speed.setAttribute('aria-label','播放倍速');
  for (const value of [0.75,1,1.25,1.5,2]) {
    const opt = node('option','',(value===1?'1.0':value)+' 倍速');
    opt.value = String(value); speed.append(opt);
  }
  speed.value = '1';
  speed.onchange = () => { audio.playbackRate = Number(speed.value); };
  const loop = button('单句复读',toggleRepeat,'ct-repeat','repeat');
  const follow = button('自动跟随',()=>setFollow(!autoFollow),'ct-push');
  follow.setAttribute('role','switch');
  follow.setAttribute('aria-checked','true');
  follow.append(node('i','ct-switch'));
  tools.append(button('后退 5 秒',()=>skip(-5),'ct-step','back'),button('快进 5 秒',()=>skip(5),'ct-step','forward'),
    node('i','ct-divider'),speed,loop,follow);
  player.append(audio,seekBar,tools);
  player.hidden = true;
  const note = node('div','ct-alert');
  note.hidden = true; note.setAttribute('role','status');
  const panel = node('div','ct-panel');
  const feed = node('div','ct-feed');
  feed.setAttribute('aria-label','通话对话');
  feed.setAttribute('role','list');
  const backTo = button('回到播放位置',()=>setFollow(true),'ct-return');
  backTo.hidden = true;
  panel.append(feed,backTo);
  const foot = node('div','ct-foot');
  const hint = node('div','ct-footer-note');
  hint.append(icon('info'),node('span','ct-quiet','自动转写可能有误，'),'点击气泡回听原音');
  hint.title = '自动转写可能有误，请核对说话人和实际通话时间。';
  const prev = button('上一句',()=>step(-1),'','up');
  const next = button('下一句',()=>step(1));
  next.append(icon('down'));
  const position = node('span','ct-pages ct-push');
  function review(index) {
    audio.pause();
    openSpeakerReview({id,recordingId,signal,request,initialIndex:index,
      listen:page?.kind==='markdown'?null:t=>void listen(t),
      onSaved:()=>{refresh();selectedIndex=null;active=null;void readPage();}});
  }
  const editSpeakers=button('核对发言人',()=>review());
  editSpeakers.hidden=true;
  foot.append(editSpeakers,hint,position,prev,node('i','ct-divider'),next);
  foot.hidden = true;
  root.append(bar,search,player,note,panel,foot);
  const css = node('style','',callTranscriptStyles());
  host.replaceChildren(css,root);
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(resizeRuler) : null;
  resize?.observe(track);

  let page, timer, fetching = false, loading = false, blobUrl = null, audioGeneration = 0;
  let seconds = 0, wanted = null, duration = recording.duration || 0, active = null, selectedIndex = selected;
  let autoFollow = true, detached = false, repeat = null, tracking = false, scrubbing = false, searchIndex = null;
  let autoJumpPending = selected != null, autoJumped = false;
  const validVersion = value => Number.isSafeInteger(value) && value >= 0 ? value
    : (typeof value === 'string' && /^\d{1,10}$/.test(value) ? Number(value) : null);
  const cards = new Map();
  function notice(text) { note.textContent = text || ''; note.hidden = !text; }
  function offset() { return page?.lines[0]?.index ?? 0; }
  function lineAt(index) { return index == null ? null : page?.lines.find(l=>l.index===index); }
  function navigate(index, center = false) {
    const item = cards.get(index);
    if (!item) return;
    const rect = item.getBoundingClientRect(), area = feed.getBoundingClientRect();
    if (center || rect.top < area.top+8 || rect.bottom > area.bottom-12) {
      const top = feed.scrollTop + rect.top-area.top-Math.max(0,(area.height-rect.height)/2);
      const first = feed.querySelector('.ct-row');
      const firstTop = first ? first.getBoundingClientRect().top - area.top + feed.scrollTop : 0;
      feed.scrollTop = top < firstTop + 28 ? 0 : top;
    }
  }
  function controls() {
    const playing = !audio.paused && !audio.ended;
    root.classList.toggle('ct-playing',playing);
    setIcon(play,playing?'pause':'play',playing?'暂停':'播放原音');
    play.disabled = loading;
    const cursor = active ?? selectedIndex ?? offset();
    prev.disabled = fetching || cursor <= 0;
    next.disabled = fetching || cursor >= (page?.total ?? 0)-1;
    position.textContent = page?.total ? (cursor+1)+' / '+page.total : '';
    const line = lineAt(cursor);
    loop.disabled = !repeat && !(Number.isFinite(line?.startSec) && line.endSec > line.startSec);
    loop.setAttribute('aria-pressed',String(Boolean(repeat)));
    loop.lastChild.textContent = repeat ? '停止复读' : '单句复读';
    const caption = cards.get(active)?.querySelector('.ct-state span');
    if (caption) caption.textContent = playing ? '正在播放' : '当前句';
  }
  function highlight(index, force = false) {
    if (!force && index===active) return;
    const prior = cards.get(active);
    if (prior) { prior.dataset.active = 'false'; prior.removeAttribute('aria-current'); }
    active = index;
    const current = cards.get(index);
    if (current) {
      current.dataset.active='true'; current.setAttribute('aria-current','true');
      if (autoFollow && !detached) navigate(index);
    }
    controls();
  }
  function paintTime(t) {
    seconds = t;
    elapsed.textContent = stamp(t);
    total.textContent = ' / '+stamp(duration || NaN);
    range.disabled = !duration;
    range.max = String(duration || 1);
    range.value = String(t);
    range.setAttribute('aria-valuetext', stamp(t));
    track.style.setProperty('--ct-position',(duration ? Math.min(100,100*t/duration) : 0)+'%');
  }
  function setFollow(enabled) {
    autoFollow = enabled; detached = false;
    follow.setAttribute('aria-checked',String(enabled));
    backTo.hidden = true;
    if (enabled) { sync(); navigate(active,true); }
  }
  function detach() {
    if (autoFollow && tracking) { detached = true; backTo.hidden = false; }
  }
  feed.addEventListener('wheel',detach,{passive:true});
  feed.addEventListener('touchmove',detach,{passive:true});
  function sync() {
    if (signal.aborted || !tracking || loading || scrubbing || !page || wanted != null) return;
    const at = audio.currentTime;
    if (repeat && at >= repeat.endSec - .015) {
      audio.currentTime = repeat.startSec;
      if (audio.ended) playNow();
      return;
    }
    paintTime(at);
    if (!page.lines.length || fetching) return;
    const here = transcriptPosition(page,at);
    if (here.offset!==offset()) {
      if (autoFollow && !detached) void readPage({version:page.version,offset:here.offset});
      else highlight(null);
      return;
    }
    highlight(here.index);
  }
  function dropAudio() {
    audioGeneration++; loading = false; tracking = false; scrubbing = false; wanted = null; repeat = null;
    audio.pause();
    if (audio.hasAttribute('src')) { audio.removeAttribute('src'); audio.load(); }
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = null;
  }
  function playNow() {
    audio.playbackRate = Number(speed.value);
    void audio.play().catch(error=>{
      if (!signal.aborted && error.name !== 'AbortError') {
        notice('请点击播放继续试听，或核对录音格式和登录状态。');
        controls();
      }
    });
  }
  function applyPosition() {
    if (wanted == null || !audio.readyState) return;
    const t = wanted;
    wanted = null;
    audio.currentTime = Math.max(0,Math.min(t,duration || t));
  }
  async function listen(t) {
    if (!page || signal.aborted) return;
    detached = false; backTo.hidden = true;
    selectedIndex = null;
    for (const card of cards.values()) card.classList.remove('ct-selected');
    tracking = true;
    wanted = Math.max(0,Math.min(t,duration || t));
    paintTime(wanted);
    if (loading) return;
    notice('');
    if (!audio.hasAttribute('src')) {
      if (mediaPath) audio.src = mediaPath;
      else {
        const generation = ++audioGeneration;
        loading = true; controls(); notice('正在加载原音…');
        try {
          const blob = await fetchAudio(signal);
          if (signal.aborted || generation!==audioGeneration) return;
          blobUrl = URL.createObjectURL(blob); audio.src = blobUrl;
          loading = false; notice('');
        } catch (e) {
          if (signal.aborted || generation!==audioGeneration) return;
          dropAudio(); notice(e.message || '原音加载失败，请重试。'); controls(); return;
        }
      }
    }
    applyPosition(); playNow();
  }
  function togglePlayback() {
    if (!audio.paused) audio.pause();
    else void listen(audio.ended || (duration && seconds>=duration) ? 0 : seconds);
  }
  function skip(amount) {
    repeat = null;
    const t = Math.max(0,Math.min(duration || Infinity,seconds+amount));
    paintTime(t);
    if (audio.hasAttribute('src')) { wanted = t; applyPosition(); }
    else if (loading) wanted = t;
    controls();
  }
  range.oninput = () => { scrubbing = true; repeat = null; paintTime(Number(range.value)); controls(); };
  range.onpointercancel = range.onblur = () => { scrubbing = false; sync(); };
  range.onchange = () => {
    scrubbing = false; detached = false; backTo.hidden = true;
    const t = Number(range.value);
    if (audio.hasAttribute('src') && audio.paused) { tracking = true; wanted = t; applyPosition(); }
    else void listen(t);
  };
  function toggleRepeat() {
    if (repeat) { repeat = null; controls(); return; }
    const part = lineAt(active ?? selectedIndex ?? offset());
    if (!part || !(part.endSec > part.startSec)) return;
    repeat = part;
    highlight(part.index);
    void listen(part.startSec);
  }
  audio.onloadedmetadata = () => {
    if (Number.isFinite(audio.duration) && audio.duration>0) duration = audio.duration;
    applyPosition(); paintTime(audio.currentTime);
  };
  audio.onplay = audio.onpause = controls;
  audio.ontimeupdate = audio.onseeked = sync;
  audio.onended = () => { if (repeat) void listen(repeat.startSec); else controls(); };
  audio.onerror = () => {
    if (!signal.aborted && audio.hasAttribute('src')) {
      dropAudio(); notice('原音无法播放，请核对登录状态和录音格式后重试。'); controls();
    }
  };
  function choose(line) {
    if (!line || !Number.isFinite(line.startSec)) return;
    repeat = null;
    highlight(line.index,true);
    void listen(line.startSec);
  }
  function step(direction) {
    const target = (active ?? selectedIndex ?? offset())+direction;
    if (fetching || target < 0 || target >= page.total) return;
    const line = lineAt(target);
    if (line) choose(line);
    else {
      const n = page.pageSize || 24;
      void readPage({version:page.version,offset:Math.floor(target/n)*n},target);
    }
  }
  function browse(position) {
    if (fetching) return;
    audio.pause(); repeat = null; tracking = false; active = null;
    selectedIndex = position;
    void readPage({version:page.version,offset:position});
  }
  const keyword = () => search.hidden ? '' : input.value.trim().toLowerCase();
  function textFor(el, line) {
    const word = keyword();
    const text = line.text + (line.truncated?'…':'');
    const start = word ? text.toLowerCase().indexOf(word) : -1;
    if (start<0) el.textContent = text;
    else el.replaceChildren(text.slice(0,start),node('mark','',text.slice(start,start+word.length)),text.slice(start+word.length));
    return start>=0;
  }
  function matches() {
    if (!page || !keyword()) return [];
    return page.lines.filter(line=>line.text.toLowerCase().includes(keyword()));
  }
  function showMatch(line) {
    cards.get(searchIndex)?.classList.remove('ct-selected');
    searchIndex = line?.index ?? null;
    if (line) {
      detach();
      cards.get(line.index)?.classList.add('ct-selected');
      navigate(line.index,true);
    }
    const list = matches();
    found.textContent = !keyword() ? '' : line ? (list.indexOf(line)+1)+' / '+list.length : '本页无匹配';
  }
  function updateSearch() {
    for (const line of page?.lines || []) textFor(cards.get(line.index).querySelector('.ct-bubble'),line);
    showMatch(matches()[0]);
  }
  function toggleSearch() {
    search.hidden = !search.hidden;
    find.setAttribute('aria-expanded',String(!search.hidden));
    if (search.hidden) { input.value = ''; updateSearch(); find.focus(); }
    else input.focus();
  }
  function findMatch(direction) {
    if (!page || !keyword() || fetching) return;
    const list = matches(), index = list.findIndex(x=>x.index===searchIndex);
    if (list[index+direction]) { showMatch(list[index+direction]); return; }
    showMatch(direction===1 ? list[0] : list.at(-1));
  }
  input.oninput = updateSearch;
  input.onkeydown = e=>{
    if (e.key==='Enter') { e.preventDefault(); findMatch(e.shiftKey ? -1 : 1); }
    if (e.key==='Escape') { e.preventDefault(); e.stopPropagation(); toggleSearch(); }
  };
  function rowView(line, previous) {
    const side = line.speaker==='客户' ? 'customer' : line.speaker==='销售' ? 'sales' : 'unknown';
    const same = side!=='unknown' && previous?.speaker===line.speaker && previous?.name===line.name &&
      previous?.scene===line.scene && previous?.job===line.job;
    const row = node('div','ct-row'+(same?' ct-same':''));
    row.setAttribute('role','listitem');
    row.dataset.side = side;
    row.dataset.index = String(line.index);
    if (line.index === selectedIndex) row.classList.add('ct-selected');
    const meta = node('div','ct-meta');
    if (line.scene && previous?.scene!==line.scene) row.append(node('small','ct-scene',line.scene));
    const person=line.name?[line.name,line.side,line.primary?'客户本人':line.job].filter(Boolean).join(' · '):
      side==='unknown' ? '说话人待核对' : line.speaker;
    if (!same) meta.append(node('b','',person));
    if(page.canReview && plan()?.canEdit)meta.append(button('修改归属',()=>review(line.index),'ct-edit-person'));
    const bars = node('i','ct-bars');
    for (let j=0;j<5;j++) bars.append(node('i'));
    const state = node('span','ct-state');
    state.append(bars,node('span','','当前句'));
    meta.append(node('time','',page.kind==='markdown'?'第'+(line.index+1)+'段':stamp(line.startSec)),state);
    const bubble = node('button','ct-bubble');
    bubble.type = 'button';
    textFor(bubble,line);
    bubble.disabled = page.kind==='markdown' || !Number.isFinite(line.startSec);
    if(page.kind==='markdown')bubble.classList.add('ct-document');
    bubble.setAttribute('aria-label', (bubble.disabled?'':'回听 '+stamp(line.startSec)+' ')+line.speaker+' '+line.text);
    bubble.onclick = ()=>choose(line);
    row.append(meta,bubble);
    const access = plan();
    const tasks = access?.canEdit ? transcriptPlans(access.items,page,line.index) : [];
    if (tasks.length) {
      const actions = node('div','ct-actions');
      for (const task of tasks) {
        const edit = button(task.state==='review'?'核对计划':'编辑计划',()=>{
          const current = plan();
          const item = transcriptPlans(current.items,page,line.index).find(x=>x.id===task.id);
          if (!current.canEdit || current.locked || !item) { notice('计划已更新，请重新打开核对。'); return; }
          adjust(item);
        });
        edit.disabled = Boolean(access.locked);
        actions.append(edit);
      }
      row.append(actions);
    }
    cards.set(line.index,row);
    return row;
  }
  function renderPage() {
    cards.clear(); feed.replaceChildren(); feed.scrollTop = 0;
    const ready = page.lines.length>0;
    duration = Number.isFinite(audio.duration) ? audio.duration : page.duration || recording.duration || 0;
    date.textContent = formatTime(page.occurredAt);
    count.textContent = '·  '+(ready ? page.total+' 段' : page.state==='failed'?'转写失败':page.state==='running'?'转写中':'等待转写');
    if(page.speakerReviewPending)notice('识别到多位发言人，请先核对身份和复盘分界，再用于客户分析。');
    const documentOnly=page.kind==='markdown';
    if(documentOnly)heading.textContent='转写文档';
    editSpeakers.hidden=!ready||!page.canReview||!plan()?.canEdit;
    hint.hidden=documentOnly || !editSpeakers.hidden;
    prev.hidden=next.hidden=documentOnly;
    player.hidden=documentOnly; foot.hidden = !ready; find.disabled = !ready;
    resizeRuler(); paintTime(seconds);
    if (!ready) {
      const blank = node('div','ct-blank');
      blank.append(node('span','',transcriptNotice(page)));
      if (page.canRetry && plan()?.canEdit) {
        const retry = button('重试转写',()=>void readPage(null,null,true));
        retry.disabled = Boolean(plan().locked);
        blank.append(retry);
      }
      if (page.state!=='ready') blank.append(button('刷新转写状态',()=>void readPage()));
      feed.append(blank);
      return;
    }
    const start = offset();
    if (start>0) feed.append(button('上一页',()=>browse(Math.max(0,start-(page.pageSize||24))),'ct-page','up'));
    page.lines.forEach((line,i)=>feed.append(rowView(line,page.lines[i-1])));
    if (page.nextOffset!=null) feed.append(button('下一页',()=>browse(page.nextOffset),'ct-page','down'));
    if (keyword()) updateSearch();
    else if (selectedIndex!=null) navigate(selectedIndex,true);
    highlight(lineAt(active)?.index ?? null,true);
  }
  async function readPage(cursor, jumpTo = null, retry = false) {
    if (signal.aborted || fetching) return;
    clearTimeout(timer); fetching = true; controls();
    const old = page;
    try {
      if (retry) {
        await request(transcriptPath(id),{method:'POST',signal,json:{recordingId,action:'retry',version:page.version}});
        if (!signal.aborted) refresh();
      }
      let result = await request(transcriptPath(id,recordingId,cursor),{signal});
      if (signal.aborted) return;
      if (result.recordingId!==recordingId) throw Error('请重新打开当前录音。');
      let missingSelected = false;
      if (autoJumpPending && selectedIndex != null && result.state === 'ready') {
        if (selectedIndex >= result.total) {
          missingSelected = true;
          autoJumpPending = false;
        } else if (!result.lines.some(line => line.index === selectedIndex) && !autoJumped) {
          autoJumped = true;
          const ps = result.pageSize || 24;
          const targetOffset = Math.floor(selectedIndex / ps) * ps;
          result = await request(transcriptPath(id,recordingId,{version:result.version,offset:targetOffset}),{signal});
          if (signal.aborted) return;
          if (result.recordingId!==recordingId) throw Error('请重新打开当前录音。');
          if (!result.lines.some(line => line.index === selectedIndex)) missingSelected = true;
          autoJumpPending = false;
        } else {
          autoJumpPending = false;
        }
      }
      page = result;
      if(old?.speakerReviewPending && !page.speakerReviewPending)notice('');
      if (old && old.state!==page.state && ['failed','ready'].includes(page.state)) refresh();
      renderPage();
      if (missingSelected) notice('未找到对应原文片段，转写内容可能已更新或已删减。');
      if (page.asrConfigured && ['queued','running'].includes(page.state)) {
        const poll = ()=>{
          if (signal.aborted) return;
          if (document.hidden) timer = setTimeout(poll,6000);
          else void readPage();
        };
        timer = setTimeout(poll,6000);
      }
    } catch (error) {
      if (signal.aborted) return;
      page = null; dropAudio(); cards.clear(); notice('');
      foot.hidden = player.hidden = search.hidden = true; find.disabled = true;
      if (error.status===401 || error.code==='CUSTOMER_ACCESS_REVOKED') revoked?.();
      if ([401,403,404,409,410].includes(error.status)) refresh();
      const blank = node('div','ct-blank');
      const failureMsg = error.status === 404 ? '对应转写原文已不存在或已撤回。' : (error.message || '转写暂不可用');
      blank.append(node('span','',failureMsg),button('重新读取',()=>{
        selectedIndex=null; active=null; seconds=0;
        void readPage();
      }));
      feed.replaceChildren(blank);
    } finally {
      fetching = false;
      if (!signal.aborted) controls();
    }
    if (signal.aborted || !page) return;
    if (jumpTo!=null) choose(lineAt(jumpTo));
    else if (tracking && page.lines.length) sync();
  }

  find.disabled = true;
  feed.append(node('div','ct-blank','正在读取转写…'));
  const initVersion = validVersion(transcriptVersion);
  void readPage(selected == null || initVersion == null ? null : {version:initVersion,offset:Math.floor(selected/24)*24});
  function dispose() {
    if (signal.aborted) return;
    controller.abort(); clearTimeout(timer); resize?.disconnect();
    dropAudio(); dialog?.classList.remove('ct-dialog','ct-wide');
    host.replaceChildren();
  }
  return { dispose };
}

function callTranscriptStyles() {
  return `
dialog.sales-modal-box[data-variant="transcript"],dialog.chat-sheet.ct-dialog {
  padding:0; overflow:hidden; background:var(--bg,#fff); color:var(--ink,#18263b);
  width:min(826px,calc(100vw - 28px)); height:min(946px,90vh); height:min(946px,90dvh);
  max-height:94vh; max-height:94dvh; border-radius:15px;
}
dialog.chat-sheet.ct-dialog {width:min(100%,700px); border-radius:16px 16px 0 0;}
.call-replay-host {height:100%; width:100%; display:flex; min-height:0; flex:1; min-width:0;}
.ct-view {
  --ct-brand:#1967ed; --ct-soft:#d9eaff; --ct-sales:#152e50; --ct-feed:#f4f6f9; --ct-paper:#fff;
  --ct-ink:#18263b; --ct-sub:#536680; --ct-time:#6e809b; --ct-line:#e2e8f2; --ct-rail:#cbd6e6;
  --ct-uncertain:#915510; --ct-hint:#fff7e5; --ct-active:#1967ed;
  color:var(--ct-ink); background:var(--ct-paper); font-size:14px; line-height:1.55;
  display:flex;flex-direction:column;flex:1;min-width:0;min-height:0;font-variant-numeric:tabular-nums;
  container-type:inline-size;text-align:left;position:relative;isolation:isolate;
}
[data-theme=dark] .ct-view, .dark .ct-view {
  --ct-feed:#161e2b; --ct-paper:#222d3d; --ct-ink:#ebf3ff; --ct-sub:#bdcce1; --ct-time:#a0b3cf;
  --ct-line:#364459; --ct-soft:#244675; --ct-sales:#e5f0ff; --ct-brand:#85b5ff; --ct-rail:#495c77;
  --ct-hint:#48351d; --ct-uncertain:#f8c572;
}
.ct-view * {box-sizing:border-box;}
.ct-view [hidden] {display:none!important;}
.ct-view .ct-bar,.ct-view .ct-meta,.ct-view .ct-title,.ct-view .ct-seek,.ct-view .ct-tools,.ct-view .ct-foot,
.ct-view .ct-state,.ct-view .ct-actions,.ct-view .ct-search {display:flex;align-items:center;gap:9px;min-width:0;}
.ct-view button.ct-button,.ct-view .ct-speed {
  min-height:30px;height:auto;border:none;background:transparent;color:var(--ct-sub);border-radius:6px;
  display:inline-flex;align-items:center;justify-content:center;gap:6px;cursor:pointer;
  padding:4px 6px;margin:0;box-shadow:none;white-space:nowrap;font:inherit;font-size:13px;line-height:1.5;
}
.ct-view button.ct-button:disabled {opacity:.42;cursor:default;}
.ct-view button.ct-button:hover:not(:disabled),.ct-view button.ct-button[aria-pressed=true] {
  background:var(--ct-soft);color:var(--ct-brand);
}
.ct-view button:focus-visible,.ct-view input:focus-visible,.ct-view select:focus-visible {outline:2px solid var(--ct-brand);outline-offset:1px;}
.ct-view svg {display:block;width:18px;height:18px;flex:none;stroke:currentColor;stroke-width:1.8;stroke-linejoin:round;stroke-linecap:round;fill:none;}
.ct-view .ct-bar {padding:15px 22px;flex:none;border-bottom:1px solid var(--ct-line);gap:10px;}
.ct-view .ct-title {font-size:18px;font-weight:650;white-space:nowrap;flex:none;line-height:30px;}
.ct-view .ct-title svg {border-radius:10px;background:var(--ct-soft);padding:7px;width:35px;height:35px;color:var(--ct-brand);}
.ct-view .ct-divider {background:var(--ct-line);height:16px;width:1px;flex:none;}
.ct-view .ct-stamp,.ct-view .ct-count,.ct-view .ct-footer-note {font-size:13px;color:var(--ct-sub);white-space:nowrap;}
.ct-view .ct-push {margin-left:auto!important;}
.ct-view .ct-search {padding:7px 20px;border-bottom:1px solid var(--ct-line);font-size:12px;color:var(--ct-sub);}
.ct-view .ct-search input {color:var(--ct-ink);background:var(--ct-paper);border:1px solid var(--ct-line);min-width:40px;flex:1;width:auto;height:32px;border-radius:6px;padding:5px 9px;font:inherit;font-size:14px;}
.ct-view .ct-help {font-size:12px;color:var(--ct-sub);}
.ct-view .ct-player {flex:none;padding:16px 23px 11px;border-bottom:1px solid var(--ct-line);}
.ct-view .ct-seek {gap:16px;}
.ct-view button.ct-play,.ct-view button.ct-play:hover:not(:disabled) {
  border-radius:50%;background:var(--ct-active);color:white;width:44px;height:44px;flex:none;box-shadow:0 2px 8px #216ad829;
}
.ct-view .ct-play svg {width:21px;height:21px;stroke:none;fill:currentColor;}
.ct-view .ct-track {flex:1;height:44px;position:relative;min-width:0;--ct-position:0%;}
.ct-view .ct-track input {width:100%;height:100%;position:absolute;inset:0;opacity:0;cursor:pointer;margin:0;z-index:2;}
.ct-view .ct-track:focus-within {outline:2px solid var(--ct-brand);outline-offset:3px;border-radius:4px;}
.ct-view .ct-ruler {position:absolute;inset:0;display:flex;align-items:center;gap:2px;}
.ct-view .ct-ruler i {flex:1;background:var(--ct-rail);border-radius:2px;}
.ct-view .ct-ruler.ct-done {clip-path:inset(0 calc(100% - var(--ct-position)) 0 0);}
.ct-view .ct-done i {background:var(--ct-brand);}
.ct-view .ct-cursor {position:absolute;left:var(--ct-position);inset-block:0;width:2px;background:var(--ct-brand);box-shadow:0 0 0 2px var(--ct-paper);}
.ct-view .ct-cursor:before {content:"";display:block;width:7px;height:7px;position:absolute;left:-2.5px;top:0;border-radius:50%;background:var(--ct-brand);}
.ct-view .ct-clock {font:600 15px "Segoe UI",Arial,sans-serif;white-space:nowrap;font-variant-numeric:tabular-nums;}
.ct-view .ct-clock span {font-weight:400;font-size:14px;color:var(--ct-sub);}
.ct-view .ct-tools {gap:11px;margin-top:11px;}
.ct-view .ct-speed {max-width:112px;padding:3px 5px;background:var(--ct-paper);border:0;}
.ct-view .ct-switch {width:34px;height:20px;border-radius:16px;background:#abb8c9;display:inline-flex;align-items:center;padding:3px;}
.ct-view [aria-checked=true] .ct-switch {background:var(--ct-active);justify-content:flex-end;}
.ct-view .ct-switch:after {content:"";background:#fff;border-radius:50%;height:14px;width:14px;}
.ct-view .ct-panel {position:relative;flex:1;min-height:0;background:var(--ct-feed);}
.ct-view .ct-feed {position:absolute;inset:0;padding:18px 25px 24px;overflow:auto;overscroll-behavior:contain;scroll-padding:14px 0;scrollbar-width:thin;scrollbar-color:var(--ct-rail) transparent;}
.ct-view .ct-row {display:flex;align-items:flex-start;flex-direction:column;margin:0 0 16px;min-width:0;}
.ct-view .ct-row[data-side=sales] {align-items:flex-end;}
.ct-view .ct-row[data-side=unknown] {align-items:center;}
.ct-view .ct-row + .ct-row.ct-same {margin-top:-6px;}
.ct-view .ct-meta {font-size:13px;color:var(--ct-sub);min-height:20px;line-height:1.45;margin-bottom:5px;}
.ct-view .ct-meta time {font-size:12px;color:var(--ct-time);}
.ct-view [data-side=sales] .ct-meta {flex-direction:row-reverse;}
.ct-view [data-side=sales] .ct-meta b {color:var(--ct-brand);}
.ct-view [data-side=unknown] .ct-meta b {color:var(--ct-uncertain);}
.ct-view .ct-row .ct-bubble {
  font:inherit;font-size:15px;line-height:1.62;letter-spacing:.1px;color:var(--ct-ink);background:var(--ct-paper);
  max-width:74%;display:block;width:fit-content;height:auto;min-height:0;position:relative;text-align:left;
  padding:9px 15px;border:0;border-radius:10px;margin:0;white-space:pre-wrap;word-break:normal;overflow-wrap:anywhere;
  box-shadow:0 1px 2px #23395508,0 0 0 1px var(--ct-line);cursor:pointer;overflow:visible;
}
.ct-view .ct-row[data-side=sales] .ct-bubble {background:var(--ct-soft);color:var(--ct-sales);box-shadow:none;}
.ct-view .ct-row[data-side=unknown] .ct-bubble {background:var(--ct-hint);box-shadow:0 0 0 1px var(--ct-line);}
.ct-view .ct-row:not(.ct-same):not([data-side=unknown]) .ct-bubble:before {
  content:"";position:absolute;top:13px;left:-5px;width:11px;height:11px;transform:rotate(45deg);background:inherit;border-radius:2px;
}
.ct-view .ct-row[data-side=sales]:not(.ct-same) .ct-bubble:before {left:auto;right:-5px;}
.ct-view .ct-row button.ct-bubble:hover,.ct-view .ct-row.ct-selected .ct-bubble {box-shadow:0 0 0 1.5px var(--ct-brand);}
.ct-view .ct-row .ct-bubble:disabled {opacity:1;cursor:text;}
.ct-view .ct-row[data-active=true] .ct-bubble {color:white;background:var(--ct-active);box-shadow:0 4px 10px #1967ed1a;}
.ct-view .ct-row[data-active=true] time,.ct-view .ct-row[data-active=true] b {color:var(--ct-brand);}
.ct-view .ct-state {display:none;font-size:12px;color:var(--ct-brand);gap:5px;}
.ct-view [data-active=true] .ct-state {display:inline-flex;}
.ct-view .ct-bars {display:flex;align-items:center;height:14px;gap:2px;}
.ct-view .ct-bars i {display:block;width:2px;height:6px;border-radius:2px;background:currentColor;}
.ct-view .ct-bars i:nth-child(2) {height:13px;}
.ct-view .ct-bars i:nth-child(3) {height:9px;}
.ct-view .ct-bars i:nth-child(4) {height:15px;}
.ct-view.ct-playing [data-active=true] .ct-bars i {animation:ct-pulse .65s ease-in-out infinite alternate;}
.ct-view.ct-playing [data-active=true] .ct-bars i:nth-child(2n) {animation-delay:-.45s;}
@keyframes ct-pulse {from{transform:scaleY(.42)}to{transform:scaleY(1)}}
@media(prefers-reduced-motion:reduce){.ct-view .ct-bars i{animation:none!important}}
.ct-view .ct-actions {flex-wrap:wrap;margin-top:4px;}
.ct-view .ct-actions button {color:var(--ct-brand);}
.ct-view .ct-alert {padding:6px 16px;text-align:center;font-size:13px;color:var(--ct-uncertain);background:var(--ct-hint);}
.ct-view .ct-blank {display:flex;flex-direction:column;gap:12px;align-items:center;justify-content:center;min-height:100%;padding:12px;color:var(--ct-sub);text-align:center;}
.ct-view button.ct-page,.ct-view .ct-blank button {display:flex;margin:3px auto 12px;color:var(--ct-brand);}
.ct-view .ct-foot {flex:none;min-height:52px;padding:7px 20px calc(7px + env(safe-area-inset-bottom,0px));border-top:1px solid var(--ct-line);}
.ct-view .ct-bubble.ct-document:disabled{opacity:1;cursor:text;user-select:text;}
.ct-view .ct-meta{flex-wrap:wrap;overflow-wrap:anywhere;}
.ct-view .ct-edit-person{font-size:11px;color:var(--ct-time);}
.ct-view .ct-scene{align-self:center;font-size:12px;color:var(--ct-time);margin:6px;}
.ct-view .ct-foot svg {height:15px;width:15px;}
.ct-view .ct-footer-note {font-size:12px;display:flex;align-items:center;gap:6px;}
.ct-view .ct-foot .ct-pages {color:var(--ct-time);font-size:12px;}
.ct-view button.ct-return {position:absolute;bottom:14px;right:24px;padding:7px 12px;color:var(--ct-brand);background:var(--ct-paper);box-shadow:0 1px 10px #172b4933;border-radius:25px;}
.ct-view mark {background:#ffe39a;color:#17283e;border-radius:3px;}
dialog.ct-dialog.ct-wide {width:min(1120px,97vw);height:95dvh;max-height:95dvh;}
@container (max-width:600px) {
  .ct-view .ct-bar {padding:10px 12px;gap:6px;}
  .ct-view .ct-title {font-size:16px;gap:6px;}
  .ct-view .ct-title svg {width:30px;height:30px;padding:6px;}
  .ct-view .ct-bar .ct-divider,.ct-view .ct-expand,.ct-view .ct-count,.ct-view .ct-quiet,.ct-view .ct-volume {display:none!important;}
  .ct-view .ct-stamp {font-size:11px;}
  .ct-view .ct-player {padding:10px 13px 6px;}
  .ct-view .ct-seek {gap:11px;}
  .ct-view button.ct-play {width:36px;height:36px;}
  .ct-view .ct-track {height:34px;}
  .ct-view .ct-clock,.ct-view .ct-clock span {font-size:12px;}
  .ct-view .ct-tools {justify-content:space-between;gap:3px;margin-top:4px;}
  .ct-view .ct-tools .ct-divider,.ct-view .ct-step span {display:none;}
  .ct-view .ct-tools .ct-button,.ct-view .ct-speed {padding:3px 2px;font-size:12px;min-height:36px;gap:4px;}
  .ct-view .ct-tools .ct-push {margin-left:0!important;}
  .ct-view .ct-step svg {width:20px;height:20px;}
  .ct-view .ct-step {width:30px;}
  .ct-view .ct-switch {width:28px;height:17px;padding:2px;}
  .ct-view .ct-switch:after {width:13px;height:13px;}
  .ct-view .ct-feed {padding:14px 16px 18px;}
  .ct-view .ct-row .ct-bubble {font-size:14px;line-height:1.6;max-width:83%;padding:9px 12px;}
  .ct-view .ct-meta {gap:6px;font-size:12px;}
  .ct-view .ct-foot {padding-inline:10px;gap:4px;min-height:44px;}
  .ct-view .ct-foot button.ct-button {font-size:12px;padding:3px;gap:3px;}
  .ct-view .ct-footer-note {font-size:11px;gap:3px;}
  .ct-view .ct-search {padding:5px 12px;gap:4px;}
}
@container (max-width:380px) {
  .ct-view .ct-tools .ct-repeat svg,.ct-view .ct-foot .ct-pages,.ct-view .ct-stamp .ct-year {display:none;}
  .ct-view .ct-foot button.ct-button {gap:0;}
  .ct-view .ct-tools .ct-speed {max-width:76px;}
}
@media(max-width:640px){dialog.sales-modal-box[data-variant="transcript"]{width:calc(100vw - 12px);height:95dvh;max-height:95dvh;}}
`;
}

// Only display an internal actor's name when an already authorized record
// matches the ID. A previous owner must not be relabeled as the current owner.
function resolveAgentName(actor, agents = []) {
  const value = typeof actor === 'string' ? actor.trim() : '';
  if (!value) return '未知操作人';
  const name = Array.isArray(agents) && agents.find(item =>
    item?.id === value && typeof item.name === 'string' && item.name.trim() && !/^P-/i.test(item.name.trim()))?.name;
  return name ? name.trim() : /^P-/i.test(value) ? '未知操作人' : value;
}

function timelineActor(event, customer, viewer) {
  const actor = event.actorName || event.actor;
  if (!actor) return '未记录操作人';
  return resolveAgentName(actor,[{id:customer?.ownerId,name:customer?.ownerName},viewer]);
}

// 客户详情的聊天记录（证据）：分页读取 GET /customers/:id/evidence，按时间正序显示。不依赖 DOM，便于单测。

const evidencePageSize = 30;
const evidenceSourceLabels = Object.freeze({
  wecom_archive:'会话存档', screenshot_vlm:'截图识别', phone_asr:'电话转写', legacy_collector:'历史聊天',
});
const evidenceCoverageText = Object.freeze({
  covered: '已有沟通记录',
  partial: '仅显示已入档的沟通，记录可能不完整。',
  none: '还没有聊天记录。接入企微会话存档或上传确认截图后会出现在这里；粘贴的聊天只用于当次提问，不会保存',
});

// Historical messages can be mixed with archived conversations on later pages.
function evidenceNotice(state) {
  if (state.messages?.some(row => row.source === 'legacy_collector')) return '历史聊天只供查看，记录可能不完整。';
  return state.coverage === 'partial' ? evidenceCoverageText.partial : '';
}
const evidenceTypeLabels = Object.freeze({ image: '[图片]', voice: '[语音]', video: '[视频]', file: '[文件]', link: '[链接]',
  emotion: '[表情]', location: '[位置]', card: '[名片]', miniprogram: '[小程序]' });

/** 一条消息显示的文字：非文本消息无内容时用类型占位。 */
function evidenceText(message) {
  const content = typeof message?.content === 'string' ? message.content.trim() : '';
  if (content) return content;
  return evidenceTypeLabels[message?.msgType] || '[消息]';
}

function evidenceSide(direction) {
  return direction === 'incoming' ? 'customer' : direction === 'outgoing' ? 'sales' : 'unknown';
}

/** 工作台聊天证据入口。截图仍需核对操作权限，不能用此判断识别企微外部联系人。 */
function hasWeComEvidence(customerId) {
  return typeof customerId === 'string' && /^(?:WECOM|MANUAL)-[a-f0-9]{24}$/.test(customerId);
}

function evidencePath(customerId, cursor) {
  const query = new URLSearchParams({ limit: String(evidencePageSize) });
  if (cursor) query.set('cursor', cursor);
  return '/customers/' + encodeURIComponent(customerId) + '/evidence?' + query;
}

/**
 * 聊天记录分页状态。接口按时间倒序给，最早的一页在最后；界面按时间正序，
 * 「更早的记录」往前补。同一 id 只保留一条（翻页期间有新消息写入时可能重复）。
 */
function createEvidenceList(request, customerId, signal) {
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


function chatIcon(icon, label, click) {
  const button = actionButton('', click);
  button.className = 'chat-icon';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.append(iconSvg(icon, 16));
  return button;
}

function chatHeader(back, profile, menu, refresh) {
  const header = element('header', undefined, 'chat-header');
  const theme = themeToggleButton();
  const brand = element('span', '销售工作台', 'brand');
  header.append(chatIcon('menu', '回客户列表', back), brand, chatIcon('info', '客户信息', profile),
    theme, chatIcon('refresh', '刷新记录与计划', refresh), chatIcon('more', '工作台菜单', menu));
  return header;
}

// 抽屉沿用浏览器焦点管理，切换客户或退出时与所属页面同时关闭。
function chatSheet(title, signal, wide = false) {
  const dialog = element('dialog', undefined, wide ? 'chat-sheet chat-side' : 'chat-sheet');
  dialog.setAttribute('aria-label', title);
  const head = element('div', undefined, 'chat-sheet-top');
  const heading = element('h2', title);
  const body = element('div', undefined, 'chat-sheet-body');
  function close() { if (dialog.open) dialog.close(); }
  head.append(heading, chatIcon('x', '关闭' + title, close));
  dialog.append(head, body);
  dialog.addEventListener('click', event => {
    if (event.target === dialog) {
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top) close();
    }
  });
  signal.addEventListener('abort', () => { close(); dialog.remove(); }, { once: true });
  dialog.addEventListener('close', () => { if (!dialog.open) dialog.remove(); });
  return { dialog, head, heading, body, close, open() {
    if (signal.aborted || dialog.open) return;
    document.body.append(dialog);
    dialog.showModal();
  } };
}

function mobileAgenda(request, signal) {
  const strip = element('div', undefined, 'chat-agenda');
  strip.hidden = true;
  const sheet = chatSheet('我的日程', signal);
  const controls = { update,
    loading() {
      strip.hidden=false;
      strip.replaceChildren(element('i',undefined,'mobile-spinner'),element('small','正在读取日程…'));
    },
    failed(retry) {
      strip.hidden=false;
      strip.replaceChildren(element('small','日程未更新'),actionButton('重试',retry));
    },
  };
  const summary = element('div', undefined, 'chat-day');
  const queue = followupQueue({ request, signal, agenda: controls, pulseSlot: {} });
  sheet.body.append(summary, queue);
  function open(bucket) {
    sheet.open();
    controls.open(bucket);
  }
  function update(data) {
    strip.hidden = !data;
    if (!data) return;
    const { counts, today, due } = data;
    const day = today?.day || shanghaiDay(Date.parse(data.serverNow));
    sheet.heading.textContent = '我的日程 · ' + Number(day.slice(5, 7)) + ' 月 ' + Number(day.slice(8)) + ' 日';
    const people = Number.isFinite(today?.donePeople) && Number.isFinite(today.totalPeople);
    const done = actionButton('', () => open('done'));
    if (people) {
      const value = today.totalPeople ? Math.round(100 * today.donePeople / today.totalPeople) : 0;
      const dial = element('span', value + '%', 'chat-dial');
      dial.style.setProperty('--share', value + '%');
      done.append(dial, element('strong', today.donePeople + ' / ' + today.totalPeople + ' 人'));
      done.setAttribute('aria-label', '今日完成 ' + today.donePeople + ' 人，共 ' + today.totalPeople + ' 人');
    } else done.append(iconSvg('check', 14), element('strong', '已完成 ' + counts.done + ' 件'));
    const late = actionButton('', () => open('late'));
    late.append(iconSvg('clock', 14), element('span', '逾期 ' + counts.late));
    const todo = actionButton('', () => open('active'));
    todo.append(iconSvg('calendar', 15), element('span', '待办 ' + counts.active + ' 件'));
    strip.replaceChildren(done, late, todo);
    if (due?.count) {
      todo.classList.add('is-due');
      todo.title = '到点提醒 ' + due.count + ' 件';
    }
    const bar = element('div', undefined, 'chat-day-bar');
    const legend = element('div', undefined, 'chat-legend');
    for (const [bucket, label, count, tone] of [
      ['done', '已完成', counts.done, 'green'], ['late', '逾期', counts.late, 'red'],
      ['soon', '临近', counts.soon, 'blue'], ['later', '稍后', counts.later, 'purple'], ['free', '未定时', counts.free, 'muted'],
    ]) {
      if (count) {
        const part = element('span');
        part.style.flex = String(count);
        part.style.backgroundColor = 'var(--' + tone + ')';
        bar.append(part);
      }
      const item = actionButton(label + ' ' + count, () => controls.open(bucket));
      item.style.setProperty('--tone', 'var(--' + tone + ')');
      legend.append(item);
    }
    summary.replaceChildren(element('strong', '今日完成 ' + counts.done + ' 件 · 当前待办 ' + counts.active + ' 件'), bar, legend);
  }
  return { strip, refresh: () => controls.open('active'), open };
}

function chatPlanOrder(items) {
  // 同一日资料未定时、回电有明确时刻时，先提示准备资料，回电提醒仍独立生效。
  const ordered = items.slice();
  const call = ordered.findIndex(item => item.kind === 'call' && item.state === 'open' && item.start && item.bucket !== 'late');
  const paper = ordered.findIndex(item => item.kind === 'paper' && item.state === 'open' && !item.start &&
    item.day && item.day === ordered[call]?.day);
  if (call >= 0 && paper > call) ordered.splice(call, 0, ...ordered.splice(paper, 1));
  return ordered;
}

function chatPlanSummary(data) {
  const tasks = chatPlanOrder((data?.items || []).filter(task => ['open', 'review', 'retry'].includes(task.state)));
  if (!tasks.length) return data?.restriction ? '查看联系限制与计划' :
    data?.items?.some(item => item.state === 'hold') ? '查看已暂停的计划' : '查看或安排跟进计划';
  const today = shanghaiDay(Date.parse(data.serverNow));
  const short = tasks.slice(0, 2).map(task => {
    const date = task.day && task.day !== today ? task.day.slice(5).replace('-', '/') + ' ' : '';
    const time = task.start ? task.start + ' ' : '';
    return date + time + (task.state === 'retry' ? '待重排' : followupKinds[task.kind]);
  });
  const reviews = tasks.filter(task => task.state === 'review').length;
  return short.join(' → ') + (reviews ? ' · 待确认 ' + reviews : '') +
    (tasks.length > 2 && !reviews ? ' +' + (tasks.length - 2) : '');
}

function manualCustomerOverview(customer) {
  if (customer.manualEntry !== true) return null;
  const fields = element('dl', undefined, 'chat-profile manual-overview');
  for (const [key, label] of [['organization', '机构名称'], ['contact', '联系方式'], ['sourceNote', '来源备注']]) {
    if (customer[key]) fields.append(detailRow(label, customer[key]));
  }
  return fields.childElementCount ? fields : null;
}

function chatProfileCard(data, customer, inspect, onFact) {
  const fields = [['city', '所在城市'], ['org', '所属机构'], ['need', '主要需求'], ['worry', '当前顾虑'], ['buyer', '决策关系'], ['preference', '联系偏好']];
  const profile = data.profile || {};
  const card = element('section', undefined, 'chat-profile');
  const head = element('div', undefined, 'chat-block-title');
  const meter = element('span', undefined, 'chat-meter');
  const grid = element('div', undefined, 'chat-facts');
  let n = 0;
  for (const [key, label] of fields) {
    const value = profile[key] || (key === 'city' ? customer.city : '');
    if (value) n++;
    meter.append(element('i', undefined, value ? 'filled' : ''));
    const source = data.profileSources?.[key];
    const field = onFact ? actionButton('', () => onFact({ key, label, value, source, meta: data.profileEdit })) :
      source?.excerpt ? actionButton('', () => inspect(source, label)) : element('div');
    field.className = 'chat-fact';
    const keyLabel = element('small', label + (source?.excerpt || !value && onFact ? ' ›' : ''));
    keyLabel.prepend(iconSvg(({ city: 'location', org: 'office', need: 'paper', worry: 'alert', buyer: 'people', preference: 'message' })[key], 12));
    field.append(keyLabel, element('span', value || '待确认', value ? '' : 'unconfirmed'));
    grid.append(field);
  }
  head.append(element('strong', '客户画像'), meter, element('small', n + '/6'));
  card.append(head, grid);
  return card;
}

function chatInteractionCard(days, inspect) {
  const card = element('section', undefined, 'chat-profile');
  card.append(element('strong', '近 7 天互动'));
  const matrix = element('div', undefined, 'chat-matrix');
  matrix.append(element('span'));
  for (const day of days) matrix.append(element('span', String(Number(day.day.slice(-2)))));
  for (const [key, title] of [['customer', '客户'], ['sales', '我方']]) {
    matrix.append(element('span', title));
    for (const day of days) {
      const entry = day[key];
      if (!entry) { matrix.append(element('span', '·', 'chat-no-record')); continue; }
      const name = title + ' · ' + businessTimestamp(entry.at) + ' · ' + ({ call: '通话', message: '文字', paper: '资料' })[entry.type] + ' ' + entry.count + ' 次';
      const tile = chatIcon(entry.type, name, () => inspect(entry, name));
      tile.dataset.side = key;
      matrix.append(tile);
    }
  }
  const legend = element('div', undefined, 'chat-matrix-key');
  for (const [key, text] of [['message', '文字'], ['call', '通话'], ['paper', '资料']]) legend.append(iconSvg(key, 13), element('span', text));
  card.append(matrix, legend);
  return card;
}


const followupActionText = {
  create: '新建计划', accept: '采纳', adjust: '改后采纳', ignore: '忽略', edit: '改期或编辑',
  miss: '未接通', partial: '已接通未谈完', talked: '完成回电', checked: '完成核实', sent: '确认已发',
  retry: '重排时间', pause: '暂停', resume: '恢复', cancel: '取消计划',
};
const followupStopReason = {
  stop: '客户已设勿扰', wait: '等待客户主动联系', text: '仅可文字联系', closed: '客户已结案',
};

function followupEditor(task, intent, data, save, back, opts) {
  const today = shanghaiDay(Date.parse(data.serverNow));
  const tomorrow = shiftBusinessDate(today,1);
  const retry = intent === 'retry' && !opts.tomorrow;
  const form = element('form', undefined, 'fu-editor');
  const title = element('input');
  Object.assign(title, { required: true, value: retry ? '核对后续安排 · ' + task.title.slice(0, 95) : task?.title || '', maxLength: 120, placeholder: '例如，核对试点班次和师资' });
  const kinds = { ...followupKinds };
  if (data.restriction === 'text') delete kinds.call;
  const kind = choiceSelect(kinds, retry ? 'check' : task?.kind || (data.restriction === 'text' || data.profileEdit?.selected?.channel === '微信文字优先' ? 'message' : 'call'));
  const purchase = data.purchases?.length > 1 ? choiceSelect(Object.fromEntries(data.purchases.map(p => [p.id,p.name])),
    task?.purchaseId || data.activePurchaseId || '', '请选择购买事项') : null;
  const day = element('input');
  Object.assign(day, { type: 'date', min: today, required: true, value: opts.tomorrow ? tomorrow : retry ? addBusinessDays(today, 1) : task?.day && task.day >= today ? task.day : tomorrow });
  const start = element('input'), end = element('input');
  Object.assign(start, { type: 'time', value: retry ? '' : task?.start || '' });
  Object.assign(end, { type: 'time', value: retry ? '' : task?.end || '' });
  const options = { 0: '到点', 10: '提前 10 分钟', 5: '提前 5 分钟', 15: '提前 15 分钟', 20: '提前 20 分钟', 30: '提前 30 分钟', 60: '提前 1 小时' };
  if (task?.leadMinutes != null && !options[task.leadMinutes]) options[task.leadMinutes] = '提前 ' + task.leadMinutes + ' 分钟';
  const lead = choiceSelect(options, String(task?.start && !retry ? task.leadMinutes ?? '' : 10), '不提醒');
  function duplicate() {
    const row = choices[picked];
    return Boolean(row?.existingId && row.kind === kind.value && (row.day || tomorrow) === day.value &&
      (row.start || '') === start.value);
  }
  const quickDays = element('div', undefined, 'fu-dates');
  const reminder = element('small', undefined, 'fu-due-note');
  const quickKeys = new Map([[tomorrow,'明天'], [shiftBusinessDate(today,2),'后天']]);
  const monday = shiftBusinessDate(today, 7 - (new Date(today).getUTCDay()+6)%7);
  if (!quickKeys.has(monday)) quickKeys.set(monday,'下周一');
  quickKeys.set(today,'今天');
  const dateChoices = [];
  for (const [date,label] of quickKeys) {
    const button = actionButton(label, () => { day.value = date; manual = true; updateTime(); });
    dateChoices.push([button,date]);
    quickDays.append(button);
  }
  const overlap = element('div',undefined,'fu-overlap');
  overlap.setAttribute('role','status');
  let lastQuery = '', timer;
  function checkSchedule() {
    if (!data.availability) return;
    const path = day.value && start.value && (!end.value || end.value > start.value)
      ? String(new URLSearchParams({day:day.value,start:start.value,...(end.value && {end:end.value}),...(task && {exclude:task.id})})) : '';
    if (lastQuery === path) return;
    lastQuery = path;
    clearTimeout(timer);
    overlap.replaceChildren();
    if (!path) return;
    timer = setTimeout(async () => {
      if (opts.isStale()) return;
      try {
        const result = await opts.availability(path);
        if (opts.isStale() || lastQuery !== path || !result?.count) return;
        overlap.append(element('span','同时段已有 ' + result.count + ' 件安排。已约时间请先与客户核对。'));
        const other = element('div',undefined,'fu-dates');
        for (const choice of result.alternatives || []) {
          const button = actionButton('改到 ' + choice.start + (choice.end ? '–' + choice.end : ''),() => {
            start.value = choice.start;
            end.value = choice.end || '';
            manual = true; updateTime();
          });
          other.append(button);
        }
        overlap.append(other);
      } catch {
        if (!opts.isStale() && lastQuery === path) overlap.textContent = '暂时无法检查时间冲突。';
      }
    },300);
  }
  function updateTime() {
    start.disabled = !day.value;
    lead.disabled = end.disabled = !day.value || !start.value;
    end.min = start.value;
    if (!start.value) end.value = '';
    checkSchedule();
    if (choices[picked]?.existingId) drawChoices();
    for (const [button,date] of dateChoices) button.setAttribute('aria-pressed', String(day.value === date));
    const time = value => Date.parse(day.value + 'T' + value + ':00+08:00');
    const due = time(start.value) - Number(lead.value) * 60000;
    const now = Date.parse(data.serverNow);
    if (day.value === today && (lead.disabled || time(start.value) <= now)) {
      reminder.textContent = lead.disabled ? '今天未定时，仅列入今日待办。' : '该时刻已到或已过，白天已处理可直接记速记。';
      reminder.append(actionButton('切到明天', () => { day.value = tomorrow; manual = true; updateTime(); }));
      return;
    }
    reminder.textContent = lead.disabled ? '未定时 · 只列入计划，不弹出提醒' :
      !lead.value ? '未开启提醒' :
        due <= now ? '提醒时间已到，保存后会在工作台提示。' : '预计提醒 · ' + businessTimestamp(new Date(due).toISOString());
  }
  let manual = false, picked = -1, choices = [];
  for (const input of [title,day,kind,start,end,lead]) input.addEventListener('input', () => {
    manual = true; updateTime();
  });
  updateTime();
  const reason = element('input');
  Object.assign(reason, { value:opts.tomorrow?.reason || '', maxLength: 240, placeholder: task?.origin === 'evidence' && !retry ? '改约请填写依据' : '选填' });
  function label(text, field) {
    const box = element('label', text);
    box.append(field);
    return box;
  }
  const fields = element('div', undefined, 'fu-grid');
  fields.append(label('类型', kind), label('日期', day), label('开始（选填）', start), label('结束（选填）', end));
  const submit = element('button', intent === 'adjust' ? '保存并采纳' : '保存计划', 'action primary');
  submit.type = 'submit';
  const actions = element('div', undefined, 'inline-actions fu-save');
  actions.append(submit, actionButton('返回', back));
  form.append(element('strong', followupActionText[intent] + ' · 北京时间'));
  const smart = intent === 'create' && data.recognition?.available;
  const rows = element('div', undefined, 'fu-draft-rows');
  const feedback = element('small', undefined, 'fu-draft-feedback');
  const otherChoices = () => picked < 0 ? [] : choices.filter((item, index) => index !== picked && !item.existingId);
  function drawChoices() {
    rows.replaceChildren();
    const selected = choices[picked];
    submit.disabled = opts.isStale() || duplicate();
    submit.textContent = otherChoices().length ? '保存并继续' : '保存计划';
    for (const [index,item] of choices.entries()) {
      const label = (item.existingId ? '已有 · ' : '') + item.title + ' · ' + followupTime(item,data.serverNow);
      const choice = actionButton(label, () => pick(index));
      choice.setAttribute('aria-pressed',String(index === picked));
      rows.append(choice);
    }
    if (selected?.reason && selected.reason !== '从销售速记提取，请核对') rows.append(element('small',selected.reason));
    if (selected?.anchor && selected.quote) rows.append(element('small','“' + selected.quote + '”'));
    if (selected?.existingId && !duplicate()) rows.append(element('small','将另建一项，原计划保留。'));
    if (duplicate()) {
      const old = data.items.find(it => it.id === selected.existingId);
      const intent = old?.state === 'review' ? 'adjust' : old?.state === 'retry' ? 'retry' : 'edit';
      if (old && followupActions(old,data,false).includes(intent)) rows.append(actionButton(
        intent === 'adjust' ? '核对待确认建议' : '编辑已有计划', () => opts.editExisting(old,intent)));
      else rows.append(element('small','请从已有计划中处理此项。'));
    }
  }
  function pick(index) {
    if (opts.isStale() || index === picked) return;
    const previous = choices[picked];
    if (previous) previous.form = { title: title.value, kind: kind.value, day: day.value, start: start.value, end: end.value,
      leadMinutes: lead.value === '' ? null : Number(lead.value), reason: reason.value };
    picked = index;
    const it = choices[index].form || choices[index];
    title.value = it.title;
    kind.value = it.kind;
    day.value = it.day || tomorrow;
    start.value = it.start || '';
    end.value = it.end || '';
    reason.value = choices[index].form?.reason || '';
    if (it.leadMinutes != null && !Object.hasOwn(options, it.leadMinutes)) {
      options[it.leadMinutes] = '提前 ' + it.leadMinutes + ' 分钟';
      lead.add(new Option(options[it.leadMinutes], String(it.leadMinutes)));
    }
    lead.value = it.start ? String(it.leadMinutes ?? '') : '10';
    manual = false;
    updateTime();
    drawChoices();
  }
  if (smart) {
    const section = element('div', undefined, 'fu-smart');
    const sentence = element('textarea');
    sentence.rows = 2;
    sentence.maxLength = 2000;
    sentence.setAttribute('aria-label', '一句话填计划');
    sentence.value = opts.sentence || '';
    sentence.placeholder = '例：明天下午三点半回电，提前20分钟提醒';
    const recognize = actionButton('', async () => {
      if (recognize.disabled || opts.isStale()) return;
      feedback.textContent = '正在识别…';
      recognize.disabled = submit.disabled = sentence.disabled = true;
      try {
        const result = await opts.extract(sentence.value.trim());
        if (!result || opts.isStale()) return;
        feedback.textContent = result.message;
        if (!result.items.length) {
          choices = []; picked = -1;
          if (!manual) { title.value = ''; start.value = ''; end.value = ''; updateTime(); }
          drawChoices();
          return;
        }
        choices = result.items;
        picked = -1;
        if (manual) { feedback.textContent += '。选择一项替换下方内容。'; drawChoices(); }
        else pick(0);
      } catch (error) {
        if (!opts.isStale()) feedback.textContent = (error.message || '识别暂不可用') + ' 仍可手动填写。';
      } finally {
        recognize.disabled = sentence.disabled = false;
        submit.disabled = opts.isStale() || duplicate();
      }
    });
    function setLabel() { recognize.textContent = sentence.value.trim() ? '识别填写' : '从沟通提取'; }
    setLabel();
    sentence.addEventListener('input', () => {
      setLabel();
      if (!choices.length) return;
      choices = []; picked = -1;
      if (!manual) { title.value = ''; day.value = tomorrow; start.value = ''; end.value = ''; updateTime(); }
      feedback.textContent = '输入已改，可重新识别。';
      drawChoices();
    });
    const tools = element('div', undefined, 'fu-head');
    tools.append(element('strong','一句话填计划'),recognize);
    feedback.setAttribute('role','status');
    section.append(tools,sentence,feedback,rows);
    form.append(section);
    if (opts.choices?.length) {
      choices = opts.choices;
      feedback.textContent = opts.suggestion ? '这是一项建议，核对后再保存。' : '上一项已保存，请继续核对。';
      pick(0);
    } else if (opts.sentence) recognize.click();
  } else if (intent === 'create' && opts.choices?.length) {
    // An existing coach suggestion does not need the sentence recognition service.
    choices=opts.choices;
    feedback.textContent='请核对建议，可直接修改后保存。';
    form.append(feedback,rows);
    pick(0);
  }
  if (data.restriction === 'text' || data.profile?.preference) form.append(element('small',
    data.restriction === 'text' ? '只接受文字沟通，已禁用电话' : '联系偏好 · ' + data.profile.preference, 'fu-note'));
  if (task) form.append(element('small', '原安排 · ' + followupTime(task, data.serverNow) + ' ' + task.title, 'fu-note'));
  if (task?.quote) form.append(element('small', task.quote, 'fu-note'));
  if (intent === 'adjust' && task?.proposed && !(data.restriction === 'text' && task.proposed.kind === 'call')) {
    const hint = task.proposed;
    const preview = element('div', undefined, 'fu-smart');
    preview.append(element('strong','可能的安排 · ' + hint.title + ' · ' + followupTime(hint,data.serverNow)),
      element('small','按 ' + hint.sourceDay + ' 解读。请核对说话人和实际发生日期，上传时间可能与沟通时间不同。'),
      actionButton('我已核实，填入表单', () => {
        if (opts.isStale()) return;
        title.value = hint.title; kind.value = hint.kind; day.value = hint.day;
        start.value = hint.start; end.value = hint.end || ''; lead.value = String(hint.leadMinutes);
        reason.value = '销售已核实说话人和' + hint.sourceDay + '的沟通时间';
        manual = true;
        updateTime();
      }));
    form.append(preview);
  }
  if (task?.timeQuote) form.append(element('small', '相邻消息 · ' + task.timeQuote, 'fu-note'));
  if (purchase) form.append(label('购买事项', purchase));
  form.append(label('下一步', title), fields, quickDays, overlap,
    label('站内提醒', lead), reminder, element('small', '仅在工作台打开时提醒', 'fu-note'));
  if (task) form.append(label('调整依据',reason));
  form.append(actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (submit.disabled || opts.isStale()) return;
    if (!title.value.trim()) return toast('请填写下一步');
    if (!retry && task?.origin === 'evidence' && !reason.value.trim() &&
      (task.day !== day.value || (task.start || '') !== start.value || (task.end || '') !== end.value)) {
      reason.focus();
      return toast('请补充改约依据');
    }
    if (!end.disabled && end.value && end.value <= start.value) return toast('结束时间要晚于开始时间');
    void save({
      kind: kind.value, title: title.value.trim(), day: day.value || null,
      ...(purchase && { purchaseId:purchase.value || null,
        ...(kind.value !== 'check' && {actionType:'outreach'}),
        ...(kind.value === 'call' && {channel:'phone'}),
        ...(kind.value === 'message' && {channel:'wecom_text'}) }),
      start: start.disabled ? null : start.value || null, end: end.disabled ? null : end.value || null,
      leadMinutes: lead.disabled || !lead.value ? null : Number(lead.value), ...(reason.value.trim() && { reason: reason.value.trim() }),
      ...(choices[picked]?.anchor && { anchor: choices[picked].anchor }),
    }, otherChoices());
  });
  return form;
}

// 复用单个计划节点，画像、截图等局部请求完成时不清空尚未提交的计划。
function customerFollowups({ request, id, signal, focusId, onAccessLost, onRestriction, onSnapshot, onChanged, onSource, drawer = false }) {
  const root = element('section', undefined, 'fu-panel');
  root.hidden = true;
  root.setAttribute('aria-label', '跟进计划');
  const path = '/customers/' + encodeURIComponent(id) + '/followups';
  const reads = followupReadScope(request, signal, onAccessLost);
  const content = element('div');
  const status = element('div', undefined, 'fu-status');
  status.setAttribute('role', 'status');
  root.append(content, status);
  let data, editing = false, writing = false, unavailable = false, expanded = false;
  let readOnly = true, restricted = false, lastVersion, pending, lastId = focusId, mounted = false;
  let stale = false, recognition;
  function stopRecognition() { recognition?.abort(); recognition = null; }
  signal.addEventListener('abort', stopRecognition, { once: true });
  function permitted(task) {
    return followupActions(task, { ...data, restriction: restricted || data.restriction }, readOnly);
  }
  function hide() {
    stopRecognition();
    data = null;
    editing = false;
    content.replaceChildren();
    root.hidden = true;
    unavailable = true;
  }
  function forCustomer(result) {
    const items = result.items.filter(item => item.customerId === id);
    return { ...result, items: followupPageMerge([], items) };
  }
  function paint(result) {
    if (!result || typeof result.canEdit !== 'boolean') return hide();
    data = forCustomer(result);
    onRestriction?.(result.restriction);
    onSnapshot?.(data);
    root.hidden = false;
    scheduleRefresh(result);
    status.replaceChildren();
    render();
  }
  async function refresh() {
    if (signal.aborted || unavailable || writing || stale) return;
    if (!data && !editing) {
      root.hidden = false;
      root.setAttribute('aria-busy','true');
      status.replaceChildren(element('i',undefined,'mobile-spinner'),element('span','正在读取跟进计划…'));
    }
    try {
      const result = await reads.read(path);
      if (result === undefined || writing || signal.aborted) return;
      if (data?.canEdit && !result?.canEdit) {
        onAccessLost?.();
        if (signal.aborted) return;
      }
      root.setAttribute('aria-busy','false');
      if (!result) return hide();
      if (editing) {
        const same = !editing.task || result.items.some(item => item.customerId === id && item.id === editing.task.id &&
          item.version === editing.task.version && item.state === editing.task.state && item.holdCode === editing.task.holdCode && !item.readOnly);
        if (!result.canEdit || result.restriction !== data.restriction || !same) {
          data = forCustomer(result);
          freezeEditor();
        } else scheduleRefresh(result);
      } else paint(result);
    } catch (error) {
      if (!signal.aborted && !editing && !writing) {
        root.hidden = false;
        root.setAttribute('aria-busy','false');
        status.replaceChildren(element('span', data ? '计划未更新，显示上次结果。' : '计划未更新'), actionButton('重试', refresh));
      }
    }
  }
  function freezeEditor() {
    stopRecognition();
    stale = true;
    const submit = content.querySelector('button[type=submit]');
    if (submit) submit.disabled = true;
    status.textContent = '计划或权限已变化，已保留输入。请返回核对最新安排。';
  }
  async function write(task, intent, fields = {}, remaining = [], tomorrow = false) {
    if (writing || stale || signal.aborted || !permitted(task).includes(intent)) return;
    if (intent === 'resume' && ['source', 'change'].includes(task.holdCode) &&
      !await pageConfirm('原安排的依据已变更。已核对最新情况，确认恢复这项计划？', { okLabel: '恢复计划', signal })) return;
    if (intent === 'cancel' && !await pageConfirm('取消「' + task.title + '」？',
      { okLabel: '取消这项计划', cancelLabel: '返回', signal })) return;
    // 确认期间计划或权限可能已变化，写入前重新判断。
    if (writing || stale || signal.aborted || !permitted(task).includes(intent)) return;
    writing = true;
    reads.cancel();
    content.inert = true;
    status.textContent = '正在保存…';
    try {
      if (tomorrow && data.availability && fields.start) {
        const query = new URLSearchParams({day:fields.day,start:fields.start,exclude:task.id,...(fields.end && {end:fields.end})});
        const result = await request(path + '/availability?' + query,{signal});
        if (signal.aborted) return;
        if (result.count) {
          writing = false;
          act(task,intent,{tomorrow:fields});
          status.textContent = '该时段已有安排，请核对或选择其他时间。';
          return;
        }
      }
      const key = JSON.stringify([task?.id, task?.version, intent, fields]);
      if (pending?.key !== key) pending = { key, body: followupMutation(task, intent, fields, crypto.randomUUID()) };
      const saved = await request(path, { method: 'POST', json: pending.body, signal });
      if (signal.aborted) return;
      const changed=Array.isArray(saved?.items) && saved.changedId && saved.items.find(it=>it.id===saved.changedId && it.customerId===id);
      if (!Array.isArray(saved?.items) || intent==='create' && !changed) {
        status.textContent='未取得当前客户的保存回执，请核对计划后用原内容重试。';
        return;
      }
      pending = null;
      const onCreated=editing?.onCreated;
      editing = false;
      lastId = ['create', 'miss', 'partial', 'edit', 'retry', 'adjust', 'accept', 'resume', 'pause'].includes(intent)
        ? saved?.changedId || task?.id : null;
      paint(saved);
      if (intent==='create' && changed?.state==='open') onCreated?.(changed);
      if (remaining.length && permitted(null).includes('create')) act(null,'create',{ choices: remaining });
      onChanged?.();
      toast(saved.replayed ? '已读取原操作结果，未重复提交' :
        ['miss', 'partial'].includes(intent) ? '已记录，请重排跟进时间' : '跟进计划已更新');
    } catch (error) {
      if (signal.aborted) return;
      if ([401, 403, 404, 405, 501].includes(error.status)) {
        hide();
        if ([401, 403, 404].includes(error.status)) onAccessLost?.();
        toast('当前计划已不可操作，请刷新客户');
      } else if (error.status === 409) {
        pending = null;
        if (editing && ['PURCHASE_SELECTION_REQUIRED','PURCHASE_TARGET_MISMATCH','CONTACT_CHANNEL_BLOCKED'].includes(error.code)) {
          status.textContent = error.message;
          return;
        }
        if (editing) return freezeEditor();
        editing = false;
        content.replaceChildren();
        writing = false;
        await refresh();
        const latest = data?.items.find(it => it.id === task?.id);
        if (tomorrow && !signal.aborted && latest && latest.version === task.version && permitted(latest).includes(intent)) {
          act(latest,intent,{tomorrow:fields});
          status.textContent = error.message || '请核对购买事项和时间。';
        } else toast('计划有变更，请核对后重试');
      } else {
        status.textContent = error.message || '保存未确认，请用原内容重试';
      }
    } finally {
      writing = false;
      content.inert = false;
    }
  }
  function act(task, intent, seed = {}) {
    if (writing && !seed.choices) return;
    stopRecognition();
    if (!['create', 'edit', 'retry', 'adjust'].includes(intent)) return void write(task, intent);
    editing = { task, onCreated:seed.onCreated };
    reads.cancel();
    status.replaceChildren();
    const ticket = editing;
    const editor = followupEditor(task, intent, data, (fields, remaining) => write(task, intent, fields, remaining), () => {
      stopRecognition();
      editing = false;
      stale = false;
      status.replaceChildren();
      render();
      void refresh();
    }, {
      ...seed, isStale: () => stale || signal.aborted || editing !== ticket,
      availability: query => request(path + '/availability?' + query,{signal}),
      editExisting: (old, next) => { if (editing === ticket && !stale && permitted(old).includes(next)) act(old,next); },
      async extract(text) {
        stopRecognition();
        const token = recognition = new AbortController();
        try {
          return await request(path + '/recognize', { method: 'POST', signal: token.signal, timeoutMs: 22000,
            json: text ? { mode:'sentence',text } : { mode:'recent' } });
        } catch (error) {
          if (!token.signal.aborted && [401,403].includes(error.status)) onAccessLost?.();
          if (!token.signal.aborted && error.status === 409) freezeEditor();
          throw error;
        } finally {
          if (recognition === token) recognition = null;
        }
      },
    });
    content.replaceChildren(editor);
    if (!seed.sentence && !seed.choices && !drawer) editor.querySelector('input')?.focus();
    else editor.scrollIntoView?.({ block: 'start' });
  }
  function render() {
    const visible = data.items.filter(item => !['cancel', 'done'].includes(item.state) || item.id === lastId);
    const items = drawer ? chatPlanOrder(visible) : visible;
    const selected = items.find(item => item.id === lastId);
    if (selected) items.unshift(...items.splice(items.indexOf(selected), 1));
    const head = element('div', undefined, 'fu-head');
    const count = items.filter(task => ['open','retry','hold'].includes(task.state)).length;
    head.append(element('strong', '跟进计划' + (count ? ' · ' + count + ' 项待办' : '')));
    if (permitted(null).includes('create')) head.append(actionButton('＋ 新建', () => act(null, 'create')));
    content.replaceChildren(head);
    const flags = [
      (readOnly || !data.canEdit) && '只读',
      followupStopReason[restricted || data.restriction],
    ].filter(Boolean);
    if (flags.length) content.append(element('small', flags.join(' · '), 'fu-note'));
    const review = drawer && items.find(it => it.state === 'review' && !it.holdCode);
    if (review && items.indexOf(review) > 0) {
      const jump = actionButton('待确认 · ' + review.title, () => {
        lastId = review.id;
        render();
        root.scrollIntoView?.({block:'start'});
      });
      jump.classList.add('fu-jump');
      content.append(jump);
    }
    if (data.guidance && permitted(null).includes('create')) {
      const advice = element('div', undefined, 'fu-smart fu-advice');
      advice.append(element('strong','AI 建议'), element('p',data.guidance.title),
        element('small','依据 · ' + data.guidance.quote), actionButton('填入计划', () => act(null,'create',{suggestion:true,choices:[data.guidance]})));
      content.append(advice);
    }
    if (data.restrictionSource?.quote) content.append(element('small', '“' + data.restrictionSource.quote + '”', 'fu-note'));
    for (const task of expanded || drawer ? items : items.slice(0, 1)) {
      const row = element('article', undefined, 'fu-task');
      if (drawer) {
        row.dataset.kind = task.kind;
        row.append(iconSvg(task.kind, 14));
      }
      const timing = element('div', undefined, 'fu-time');
      const label = task.bucket === 'done' ? '已完成' : task.bucket === 'cancel' ? '已取消' : followupBuckets[task.bucket] || '';
      if (drawer && ['soon', 'later', 'free'].includes(task.bucket)) timing.append(iconSvg('clock', 12));
      else timing.append(element('span', label, task.bucket === 'late' ? 'fu-late' : 'fu-emphasis'));
      timing.append(element('span', followupTime(task, data.serverNow)));
      const name = element('strong', drawer ? task.title || followupKinds[task.kind] : followupDisplayTitle(task));
      if (drawer && onSource && task.origin !== 'note' && task.sourceId && task.quote) {
        const source = actionButton('原话', () => onSource(task));
        source.classList.add('chat-source');
        source.prepend(iconSvg('quote', 13));
        row.append(source);
      }
      if (drawer) row.append(name, timing);
      else row.append(timing, name);
      if (task.bucket === 'late') row.append(element('small','白天已处理可直接登记结果','fu-note'));
      if (task.state === 'review' && task.quote) row.append(element('small','“' + task.quote.slice(0,80) + '”','fu-note'));
      if (task.originalSchedule?.day && (task.originalSchedule.day !== task.day ||
          task.originalSchedule.start !== task.start || task.originalSchedule.end !== task.end)) {
        row.append(element('small', '原约定 · ' + followupTime(task.originalSchedule, data.serverNow), 'fu-note'));
      }
      if (task.lastAttemptAt) row.append(element('small', '已拨 ' + task.attemptCount + ' 次 · 最近 ' + businessTimestamp(task.lastAttemptAt), 'fu-note'));
      if (task.blockedReason) row.append(element('small', task.blockedReason, 'fu-note'));
      if (task.state === 'review' && task.overlapCount > 0) row.append(element('small', '同一时段已安排 ' + task.overlapCount + ' 件，请先核对', 'fu-late'));
      if (task.conflictCount > 1 && task.state === 'open') row.append(element('small', '同一时段有 ' + task.conflictCount + ' 项，请核对时间', 'fu-late'));
      if (task.state === 'retry') row.append(element('small', (task.result === 'miss' ? '未接通' : '未谈完') + '，请另排下一步', 'fu-note'));
      if (task.origin === 'legacy') row.append(element('small', '原跟进日，请从客户操作中维护', 'fu-note'));
      const reason = followupDisplayReason(task);
      if (reason && !['客户原话，待确认', '我方安排，待确认'].includes(reason)) row.append(element('small', reason, 'fu-note'));
      if (!readOnly && data.canEdit && task.state === 'open' && task.bucket !== 'late' && task.remindAt && !task.holdCode) {
        const reached = Date.parse(task.remindAt) <= Date.parse(data.serverNow);
        if (drawer) timing.append(element('span', reached ? '到点提醒' : task.leadMinutes ? '提前 ' + task.leadMinutes + ' 分钟' : '到点提醒', reached ? 'fu-late' : ''));
        else row.append(element('small', (reached ? '已到提醒时间 · ' : '站内提醒 · ') + businessTimestamp(task.remindAt),
          reached ? 'fu-late' : 'fu-note'));
      }
      if (task.quote || task.sourceAt || ['rule', 'evidence'].includes(task.origin)) {
        const proof = element('details');
        const origin = { evidence: '沟通材料', note: '销售速记', assisted: 'AI 辅助 · 销售已确认', rule: '规则建议', manual: '手工安排', legacy: '原跟进计划' };
        proof.append(element('summary', origin[task.origin] || '依据'));
        proof.open = task.state === 'review' && Boolean(task.timeQuote || task.quote?.length > 80);
        if (task.quote) proof.append(element('p', task.quote));
        if (task.timeQuote) proof.append(element('p', '相邻消息 · ' + task.timeQuote));
        if (task.sourceAt) proof.append(element('small', businessTimestamp(task.sourceAt)));
        row.append(proof);
      }
      const actions = element('div', undefined, 'fu-actions');
      const menu = element('details', undefined, 'fu-extra');
      menu.append(element('summary', '更多'));
      for (const intent of permitted(task)) {
        if (intent === 'accept' && (task.timeLink || task.kind === 'check' && task.origin === 'evidence' || task.day && task.day < shanghaiDay(Date.parse(data.serverNow)))) continue;
        const label = intent === 'sent' && task.kind === 'message' ? '已发消息' :
          drawer && intent === 'edit' ? '编辑' :
          intent === 'resume' && ['change', 'source'].includes(task.holdCode) ? '核对并恢复' :
          intent === 'accept' && task.change === 'cancel' ? '已核对取消请求' : followupActionText[intent];
        const btn = actionButton(label, () => act(task, intent));
        if (['accept', 'retry', 'talked', 'sent', 'checked'].includes(intent)) btn.classList.add('primary');
        if (['cancel', 'pause'].includes(intent)) menu.append(btn);
        else actions.append(btn);
      }
      const reschedule = task.state === 'retry' ? 'retry' : 'edit';
      if (permitted(task).includes(reschedule)) actions.append(actionButton('改到明天', () => {
        const fields = followupTomorrow(task,data.serverNow);
        if (data.purchases?.length > 1 && !task.purchaseId) act(task,reschedule,{tomorrow:fields});
        else void write(task,reschedule,fields,[],true);
      }));
      if (menu.childElementCount > 1) actions.append(menu);
      if (actions.childElementCount) row.append(actions);
      content.append(row);
    }
    if (!drawer && items.length > 1) content.append(actionButton(expanded ? '收起' : '另有 ' + (items.length - 1) + ' 项', () => {
      expanded = !expanded;
      render();
    }));
  }
  const scheduleRefresh = watchFollowups(signal, refresh);
  function mount(detail) {
    const card = detail.customer;
    const nextReadOnly = Boolean(detail.readOnly || detail.canEdit === false || card.readOnly || card.canEdit === false);
    const nextRestricted = card.contactRestricted ? 'stop' : card.terminalType ? 'closed' : false;
    if (readOnly !== nextReadOnly || restricted !== nextRestricted) {
      stopRecognition();
      readOnly = nextReadOnly;
      restricted = nextRestricted;
      editing = false;
      stale = false;
      if (data) render();
    }
    if (!mounted || lastVersion !== detail.version) {
      mounted = true;
      lastVersion = detail.version;
      void refresh();
    }
    return root;
  }
  function perform(task, intent, seed) {
    if (signal.aborted || !data || unavailable) return;
    if (editing || stale) return toast('请先在画像与计划中处理未保存的安排');
    if (writing) return toast('正在保存，请稍候');
    const latest = task && data.items.find(item => item.id === task.id && item.version === task.version);
    if (task && !latest || !permitted(latest).includes(intent)) return toast('计划已变化，请重新核对');
    act(latest, intent, seed);
  }
  return { mount, refresh, perform };
}


const draftLength = value => Array.from(value).length;
const redlineLabels = Object.freeze({
  private_contact: '引导私下联系',
  private_payment: '引导向个人账户付款',
  illegal_promise: '绝对化或违规承诺',
  outcome_promise: '承诺效果',
  ad_absolute: '广告法极限词',
  service_attitude: '辱骂或人身攻击',
});

function redlineLabel(rule) {
  return Object.hasOwn(redlineLabels, rule) ? redlineLabels[rule] : rule;
}

const momentScenes = Object.freeze({ new_product: '新品介绍', customer_case: '客户案例', promotion: '优惠活动', daily_share: '日常分享', holiday: '节日问候' });
const momentColumns = Object.freeze([
  { key: 'video_forward', label: '视频号转发', note: '营销引流 · 养号期禁用' },
  { key: 'case', label: '脱敏客户案例', note: '信任背书 · 占比目标 20%' },
  { key: 'insight', label: '教培干货认知', note: '专业形象 · 占比目标 40%' },
  { key: 'daily', label: '日常人设状态', note: '生活温度 · 养号期主力' },
]);

function momentColumnFields(column, styles, productId, extra) {
  if (!momentColumns.some(c => c.key === column)) throw new Error('请选择栏目。');
  if (styles.length > 3 || styles.some(value => !value.trim() || draftLength(value) > 40)) throw new Error('最多可选 3 种风格，每种限 40 字。');
  if (draftLength(productId) > 128) throw new Error('产品编号不能超过 128 字。');
  if (draftLength(extra) > 500) throw new Error('补充说明不能超过 500 字。');
  const body = { column };
  if (styles.length) body.styles = styles.map(value => value.trim());
  if (productId.trim()) body.productId = productId.trim();
  if (extra.trim()) body.extra = extra.trim();
  return body;
}

function momentsFields(scene, styles, productId, extra) {
  if (!Object.hasOwn(momentScenes, scene)) throw new Error('请选择场景。');
  if (styles.length > 3 || styles.some(value => !value.trim() || draftLength(value) > 40)) throw new Error('最多可选 3 种风格，每种限 40 字。');
  if (draftLength(productId) > 128) throw new Error('产品编号不能超过 128 字。');
  if (draftLength(extra) > 500) throw new Error('补充说明不能超过 500 字。');
  return { scene, styles: styles.map(value => value.trim()), productId: productId.trim(), extra: extra.trim() };
}

function momentsError(error) {
  const { code, status } = error;
  if (code === 'AI_DISABLED') return { message: '手机端 AI 暂未开启，请联系管理员', disabled: true, retry: false };
  if (code === 'AI_QUOTA_EXCEEDED') return { message: '今天的 AI 次数已用完，明天再试', disabled: false, retry: false };
  if (code === 'MODEL_LIMIT') return { message: '全局模型额度已用完，请稍后再试', disabled: false, retry: false };
  if (code === 'NURTURE_MODE') return { message: '当前处于 14 天养号期，视频号转发已暂停，请改选日常或干货栏目。', disabled: false, retry: false };
  if (code === 'DRAFTS_BLOCKED') return { message: '本次生成文案全部命中合规红线已拦截，请调整角度后重试。', disabled: false, retry: true };
  return { message: Object.hasOwn(errorMessages, code) ? errorMessages[code] : error.message, disabled: false,
    retry: code === 'AI_TIMEOUT' || status === 502 || code === 'REQUEST_TIMEOUT' || code === 'NETWORK_ERROR' };
}

async function copyDraftText(text, clipboard, selectText) {
  try {
    if (typeof clipboard?.writeText === 'function') {
      await clipboard.writeText(text);
      return 'copied';
    }
  } catch { /* 部分企微浏览器提供剪贴板接口，但拒绝写入。 */ }
  selectText();
  return 'selected';
}


// 对话式 AI 军师的纯逻辑：请求体、SSE 解析、事件归并、核价校验、Markdown 解析与引用处理。不依赖 DOM，便于单测。

const coachLimits = Object.freeze({
  question: 2000,
  pastedText: 6000,
  screenshots: 9,
  screenshotBytes: 10 * 1024 * 1024,
  screenshotTotalBytes: 30 * 1024 * 1024,
});

const coachStageLabels = Object.freeze({
  understanding: '正在理解问题…',
  searching: '正在查阅资料…',
  answering: '正在整理回答…',
});

const coachLockCodes = new Set([
  'READ_ONLY', 'AI_DISABLED', 'SANDBOX_BLOCKED', 'MOBILE_SCOPE_FORBIDDEN',
  'MOBILE_SALES_REVOKED', 'MOBILE_ACCESS_REVOKED', 'MOBILE_PERSON_INACTIVE',
  'MOBILE_CREDENTIAL_REVOKED', 'MOBILE_BINDING_REVOKED', 'MOBILE_SESSION_VIEW_CHANGED',
  'MOBILE_SESSION_INVALID', 'MOBILE_LOGOUT', 'WECOM_BINDING_REQUIRED',
  'WECOM_BINDING_AMBIGUOUS', 'CONTACT_RESTRICTED',
]);

const coachRevokeClearCodes = new Set([
  'READ_ONLY', 'CONTACT_RESTRICTED', 'MOBILE_SCOPE_FORBIDDEN', 'MOBILE_SALES_REVOKED',
  'MOBILE_ACCESS_REVOKED', 'MOBILE_PERSON_INACTIVE', 'MOBILE_CREDENTIAL_REVOKED',
  'MOBILE_BINDING_REVOKED', 'MOBILE_SESSION_VIEW_CHANGED', 'MOBILE_SESSION_INVALID',
  'MOBILE_LOGOUT',
]);

const coachShotTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const coachTextLen = value => Array.from(String(value || '')).length;

function coachRequestId() {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'coach-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

/** 选截图前的本地校验，与服务端上限一致（张数、单张、整包）。 */
function screenshotSelectionError(files) {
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

function screenshotCoachEligible(receipt) {
  return receipt?.coachEligible === true && !receipt.replayed &&
    Number.isSafeInteger(receipt.insertedCount) && receipt.insertedCount > 0;
}

/**
 * 逐块解析 SSE 文本。块与行、事件之间没有对应关系，跨块的 \r\n 也要正确拼接。
 * 注释行（以冒号开头，如心跳）忽略；同一事件的多行 data 以换行拼接。
 */
function createSseParser(onEvent) {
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

function coachWarningText(item) {
  if (typeof item === 'string') return item.trim();
  if (!item || typeof item !== 'object') return '';
  if (typeof item.message === 'string' && item.message.trim()) return item.message.trim();
  if (typeof item.text === 'string' && item.text.trim()) return item.text.trim();
  if (item.category) return (item.level ? item.level + ' ' : '') + redlineLabel(item.category);
  return '';
}

function coachNormalizeDrafts(list) {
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
function coachChatBuildRequest({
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
function coachChatRetryRequest(failedMsg) {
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

function coachChatCreateTurn({ requestJson, customerId = null, generation, mediaRevision = null }) {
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
function coachChatReduce(state, { event, data }) {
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
function coachChatFinish(state) {
  if (state.status === 'streaming') return coachFailTurn(state, 'STREAM_INCOMPLETE', '回答中断了，请重新生成。');
  return state;
}

function coachHistoryToMessages(rawMessages) {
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
function coachIsEnterSend(event, composing = false) {
  if (!event || event.key !== 'Enter') return false;
  if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
  if (composing || event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return false;
  return true;
}

function coachExtractPastedImages(clipboardData) {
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
function coachIsOfficialDirect(msg) {
  if (!msg || msg.status !== 'done' || msg.stale === true) return false;
  if (msg.answerMode !== 'official_direct') return false;
  const text = String(msg.text || '');
  if (!text.trim()) return false;
  if (coachDraftNeedsPriceCheck({ text, priceVerification: msg.priceVerification })) return false;
  const plain = coachMarkdownToPlainText(text);
  if (plain !== text && coachDraftNeedsPriceCheck({ text: plain, priceVerification: msg.priceVerification })) return false;
  return true;
}

function coachDraftNeedsPriceCheck(draft) {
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

function coachSafeUrl(url) {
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

function coachParseInlineTokens(raw, { streaming = false } = {}) {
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

function coachParseMarkdownBlocks(rawText, { streaming = false } = {}) {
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

function coachMarkdownToPlainText(rawText) {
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

function coachDraftPlainText(rawText) {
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

function coachResolveCitations(knowledge, refs) {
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

function coachSameCitations(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return false;
  const keys = new Set(b.map(item => item.key));
  return a.every(item => keys.has(item.key));
}

function coachIsNoKnowledgeFallback(rawText, plainText, { citationsCount = 0, draftsCount = 0 } = {}) {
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

// 上传前在本机压缩聊天截图：宽度超过 1080 的等比缩小，统一转 JPEG，减少上传和识别的数据量。
// 压不小、解不开或超出画布上限时原样上传；逐张处理，避免手机内存吃紧。
// 手机端和电脑端共用（电脑端构建时去掉 export），本文件不能有 import，顶层名字要带前缀免得和电脑端撞名。
const compressMaxWidth = 1080;
const compressQuality = 0.85;
const compressMaxPixels = 16_000_000;
const compressKeepBelow = 400 * 1024;

async function compressScreenshot(file) {
  if (!file || typeof document === 'undefined' || typeof createImageBitmap !== 'function') return file;
  if (file.type && !file.type.startsWith('image/')) return file;
  let bitmap = null;
  try {
    bitmap = await createImageBitmap(file);
    const scale = Math.min(1, compressMaxWidth / bitmap.width);
    if (scale === 1 && file.size <= compressKeepBelow) return file;
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);
    if (!width || !height || width * height > compressMaxPixels) return file;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', compressQuality));
    canvas.width = 0;
    canvas.height = 0;
    if (!blob || blob.size >= file.size) return file;
    const name = (file.name || 'screenshot').replace(/\.[^./]*$/, '') + '.jpg';
    return new File([blob], name, { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    bitmap?.close?.();
  }
}

async function compressScreenshots(files) {
  const ready = [];
  for (const file of Array.from(files || [])) ready.push(await compressScreenshot(file));
  return ready;
}

// 长截图切段：只切明显的长图，每段约 2000 像素高，尽量在气泡之间的纯色空白处下刀（不重叠，免得下一段带半截气泡）；
// 找不到空白时硬切，相邻段重叠 240 像素，保证每个气泡至少完整出现在一段里。
// 切出来的段只用来识别，原图照常上传留作证据。手机端和电脑端共用（电脑端构建时去掉 export）。
// 本文件不能有 import：电脑端是直接拼接源码的。
const sliceMinRatio = 2.4;
const sliceTarget = 2000;
const sliceSearch = 360;
const sliceGapRows = 10;
const sliceOverlapGap = 0;
const sliceOverlapBlind = 240;
const sliceMaxParts = 8;

// 中等高度的截图优先整图处理，避免多次模型调用；窄而长的聊天仍需切段。
function sliceNeeded(width, height) {
  return width > 0 && height > 0 && height / width >= sliceMinRatio && (height >= 3200 || height / width >= 4);
}

// 纯函数：给定原图高度和「在 [from, to) 里找一处空白、返回下刀位置或 null」，算出各段的纵向范围。
function planSlices(width, height, findGap) {
  if (!sliceNeeded(width, height)) return [];
  const count = Math.min(sliceMaxParts, Math.ceil(height / sliceTarget));
  const step = height / count;
  const cuts = [];
  for (let k = 1; k < count; k++) {
    const want = Math.round(step * k);
    const previous = cuts.length ? cuts[cuts.length - 1].y : 0;
    const from = Math.max(previous + sliceTarget / 2, want - sliceSearch);
    const to = Math.min(height - sliceTarget / 2, want + sliceSearch);
    const gap = from < to ? findGap(Math.round(from), Math.round(to), want) : null;
    cuts.push(gap == null ? { y: want, gap: false } : { y: gap, gap: true });
  }
  const parts = [];
  for (let k = 0; k <= cuts.length; k++) {
    const start = k === 0 ? 0 : cuts[k - 1].y - (cuts[k - 1].gap ? sliceOverlapGap : sliceOverlapBlind);
    const end = k === cuts.length ? height : cuts[k].y;
    parts.push({ top: Math.max(0, start), height: Math.min(height, end) - Math.max(0, start) });
  }
  return parts;
}

// 一行像素是否「空白」：横向抽样，和这一行左侧的底色相差都很小。
function sliceBlankRow(data, width, row) {
  const base = row * width * 4;
  const x0 = Math.floor(width * 0.04), x1 = Math.ceil(width * 0.96);
  const r = data[base + x0 * 4], g = data[base + x0 * 4 + 1], b = data[base + x0 * 4 + 2];
  for (let x = x0; x < x1; x += 3) {
    const i = base + x * 4;
    if (Math.abs(data[i] - r) > 6 || Math.abs(data[i + 1] - g) > 6 || Math.abs(data[i + 2] - b) > 6) return false;
  }
  return true;
}

// 在 [from, to) 里找连续空白行，返回离 want 最近的一段空白的中线；没有就返回 null。
function sliceFindGap(context, width, from, to, want) {
  const data = context.getImageData(0, from, width, to - from).data;
  let best = null, run = 0;
  for (let row = 0; row <= to - from; row++) {
    if (row < to - from && sliceBlankRow(data, width, row)) { run++; continue; }
    if (run >= sliceGapRows) {
      const middle = from + row - Math.ceil(run / 2);
      if (best == null || Math.abs(middle - want) < Math.abs(best - want)) best = middle;
    }
    run = 0;
  }
  return best;
}

// 把一张图切成若干段 JPEG；不是长图、解不开或浏览器不支持时返回空数组（只传原图）。
async function sliceScreenshot(file) {
  if (!file || typeof document === 'undefined' || typeof createImageBitmap !== 'function') return [];
  let bitmap = null;
  const canvas = document.createElement('canvas');
  try {
    bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    if (!sliceNeeded(width, height)) return [];
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return [];
    context.drawImage(bitmap, 0, 0);
    const plan = planSlices(width, height, (from, to, want) => sliceFindGap(context, width, from, to, want));
    const parts = [];
    const piece = document.createElement('canvas');
    piece.width = width;
    for (const [index, range] of plan.entries()) {
      piece.height = range.height;
      const target = piece.getContext('2d');
      target.fillStyle = '#fff';
      target.fillRect(0, 0, width, range.height);
      target.drawImage(canvas, 0, range.top, width, range.height, 0, 0, width, range.height);
      const blob = await new Promise(resolve => piece.toBlob(resolve, 'image/jpeg', 0.85));
      if (!blob) return [];
      const name = (file.name || 'screenshot').replace(/\.[^./]*$/, '') + '-part' + (index + 1) + '.jpg';
      parts.push({ file: new File([blob], name, { type: 'image/jpeg' }), part: index, parts: plan.length, top: range.top, height: range.height });
    }
    piece.width = piece.height = 0;
    return parts;
  } catch {
    return [];
  } finally {
    canvas.width = canvas.height = 0;
    bitmap?.close?.();
  }
}

// 一批原图依次切段，结果带上所属原图序号。逐张处理，避免手机内存吃紧。
async function sliceScreenshots(files) {
  const all = [];
  // Reserve space for multipart boundaries. A partial set of segments is
  // invalid, so an oversized image falls back to its full upload as a unit.
  const originals = Array.from(files || []);
  let remaining = 64 * 1024 * 1024 - 256 * 1024 - originals.reduce((n,file)=>n+file.size,0);
  for (const [image, file] of originals.entries()) {
    if (remaining <= 0) break;
    const pieces = await sliceScreenshot(file);
    const bytes = sliceUploadBytes(pieces, remaining);
    if (!bytes) continue;
    remaining -= bytes;
    for (const part of pieces) all.push({ ...part, image });
  }
  return all;
}

function sliceUploadBytes(pieces, remaining) {
  if (!pieces.length || pieces.length > sliceMaxParts) return 0;
  let bytes = 0;
  for (const { file } of pieces) {
    if (!(file.size > 0) || file.size > 10 * 1024 * 1024) return 0;
    bytes += file.size;
  }
  return bytes <= remaining ? bytes : 0;
}

// Do not infer the number of original files from the number of VLM calls.
function screenshotDraftImages(item, localFiles) {
  const remote = item.originalUrls || [];
  const count = item.originalCount ?? Math.max(remote.length, localFiles?.length || 0,
    ...(item.messages || []).map(m => Number.isInteger(m.imageIndex) ? m.imageIndex + 1 : 0));
  const originals = Array.from({length:count}, (_,i) => localFiles?.[i] || remote[i] || null);
  return { multiImage: count > 1, originals: originals.some(Boolean) ? originals : [] };
}

// 聊天截图入档的纯逻辑：识别草稿 → 可编辑行 → 确认请求体。与电脑端 v2-screenshots.js 同一套规则。

const pad2 = value => String(value).padStart(2, '0');

/** ISO 时间 → <input type="datetime-local"> 的本地值（到分钟）。 */
function localTimeValue(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) + 'T' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
}

/** 识别草稿里的消息 → 可编辑行；识别不出谁说的留空，必须人工选。 */
function draftRows(messages) {
  return (messages || []).map((message, index) => ({ key: index + ':' + (message.index ?? index),
    sourceIndex: message.sourceIndex ?? message.index, position: index, imageIndex: message.imageIndex, originalTime: message.occurredAt,
    direction: message.direction === 'incoming' || message.direction === 'outgoing' ? message.direction : '',
    content: message.content || '', time: localTimeValue(message.occurredAt), timeText: message.timeText || '',
    estimated: message.timeEstimated === true, alreadyUploaded: message.alreadyUploaded === true }));
}

/** 保存前的检查：返回第一条问题，没有问题返回空串。 */
function draftProblem(rows, draft) {
  if (!rows.length) return '没有要保存的消息';
  if (rows.some(row => !row.direction)) return '还有消息没选是谁说的';
  if (rows.some(row => !row.content.trim())) return '有消息内容是空的，删掉或补上';
  if (rows.some(row => !Number.isFinite(new Date(row.time).getTime()))) return '有消息时间不对，请补上';
  if (draft?.confirmationSchema === 2) {
    const indices = new Set(rows.map(row => row.sourceIndex));
    if (indices.size !== rows.length || rows.some(row => !Number.isSafeInteger(row.sourceIndex) ||
        row.sourceIndex < 0 || row.sourceIndex >= draft.messages.length)) return '原始消息行号异常，请重新识别。';
  } else if (draft?.multiImage && rows.some((row, i) => row.position !== i &&
      (!Number.isInteger(row.imageIndex) || row.imageIndex !== draft.messages[i]?.imageIndex))) {
    return '当前服务无法确认删行后的原图归属。请从末行删除，或分图上传。';
  }
  return '';
}

/** 确认接口的 messages：按当前顺序，整体替换识别草稿。 */
function draftPayload(rows, schema) {
  return rows.map(row => ({ content: row.content.trim(), direction: row.direction,
    occurredAt: row.time === localTimeValue(row.originalTime) ? row.originalTime : new Date(row.time).toISOString(),
    ...(schema === 2 && { sourceIndex: row.sourceIndex }) }));
}

const shotMismatchReasons = Object.freeze({ title_mismatch: '截图里的聊天对象和当前客户名字不一致',
  missing_title: '截图里没有识别到聊天对象的名字', ambiguous_name: '有同名客户，需要你确认是这一位' });

const uniqueIds = list => [...new Set((Array.isArray(list) ? list : []).filter(id => typeof id === 'string' && id))];

/** 上传回执：兼容旧的单个 pendingBatchId 和逐图查重的新字段。 */
function uploadReceipt(result) {
  const items = Array.isArray(result?.items) ? result.items : [];
  return {
    allReused: result?.status === 'all_reused',
    pendingBatchIds: uniqueIds([...uniqueIds(result?.pendingBatchIds), result?.pendingBatchId]),
    contextBatchIds: result?.coachReuseEligible === false ? [] : uniqueIds(result?.coachContextBatchIds),
    // 批次是别的上传留下的时，本次选的文件和它的图号对不上，不能拿来当原图。
    ownsBatch: id => !items.length || items.some(item => item?.pendingBatchId === id && item.dedupeState === 'new'),
    warnings: [
      items.some(item => item?.crossCustomerWarning === true) && '疑似其他客户聊天截图，请核对客户对象',
      items.some(item => item?.sameBinding === false) && '有截图是用另一个企微工作号上传的，请切换到该工作号查看',
    ].filter(Boolean),
  };
}

/** 高风险说明：服务端给的中文原因直接显示，内部代码不展示。 */
function shotRiskText(reasons) {
  const known = (Array.isArray(reasons) ? reasons : []).filter(text => typeof text === 'string' && /[一-鿿]/.test(text));
  return (known.join('；') || '这批截图可能不属于当前客户，或与已有记录冲突') + '。请逐条核对全部消息后再确认。';
}

/** 高风险批次必须带上核对标记和当时看到的风险版本。 */
function riskConfirmation(draft) {
  return draft?.highRisk === true ? { highRiskConfirmed: true, riskVersion: draft.riskVersion, confirmationSchema: 2 } : {};
}

// 回执只说明新增和去重结果。日报按上传日去重，挖出痛点是额外标签。
function savedText(result, { painPoint = false } = {}) {
  const dedup = Number(result?.dedupSkippedCount ?? result?.dedupedCount) || 0;
  const skipped = dedup ? '，重复的 ' + dedup + ' 条已跳过' : '';
  return (result?.replayed ? '已读取原回执，未重复入档。' : '') + '已保存 ' + (result?.insertedCount || 0) + ' 条到聊天记录' + skipped +
    (painPoint ? '，已记挖出痛点' : '');
}


// 聊天截图入档：选图 → 识别 → 微信气泡核对修改 → 确认归属当前客户后保存。
// 压缩、校验、提交截图。服务端支持后台识别时立即返回「识别中」，识别好了再从任务列表核对；
// 旧服务端仍同步返回待核对批次。返回 null 表示没有提交。
async function sendScreenshots({ request, path, files, signal }) {
  // 先在本机压缩再校验大小：原图超限但压缩后够小的也能传。
  const ready = await compressScreenshots(files);
  if (signal.aborted) return null;
  const problem = screenshotSelectionError(ready);
  if (problem) { toast(problem); return null; }
  // 长截图切成几段并行识别，原图照常上传留作证据；切不了就只传原图。
  const slices = await sliceScreenshots(ready);
  if (signal.aborted) return null;
  const body = new FormData();
  for (const file of ready) body.append('images', file, file.name || 'screenshot');
  for (const { file, image, part, parts, top, height } of slices) {
    body.append(['segment', image, part, parts, top, height].join('.'), file, file.name);
  }
  const result = await request(path + '?async=1', { method: 'POST', body, signal, timeoutMs: 90000 });
  if (signal.aborted) return result;
  const receipt = uploadReceipt(result);
  const say = text => toast([text, ...receipt.warnings].join('。'));
  if (result?.status === 'recognizing' && result.pendingBatchId) {
    if (receipt.ownsBatch(result.pendingBatchId)) shotJobs.originals.set(result.pendingBatchId, ready);
    void shotJobs.kick();
    say('已提交识别，可以先处理别的客户。需要核对时会提醒你');
  } else if (receipt.allReused) {
    say('已复用历史已核对截图（无需重复识别）');
  } else if (result?.status === 'pending_confirmation' && !Array.isArray(result.messages)) {
    // 逐图查重后没有新图：已有批次在等核对，由状态条打开。
    void shotJobs.kick();
    say('这些截图已在待核对批次里，请先核对');
  }
  return result;
}

// 当前客户的后台识别状态条：识别中可取消，识别好了点「去核对」，失败的说明原因。
// 从任务入口点进来的批次会自动打开核对。onReceipt 收到保存回执。
function shotJobStrip({ request, customerId, customerName, signal, onReceipt, onEvidenceRevoked }) {
  const path = '/customers/' + encodeURIComponent(customerId) + '/screenshots';
  const root = element('div', undefined, 'shot-job-strip');
  root.setAttribute('role', 'status');
  root.hidden = true;
  let running = null, ready = null, failed = null, reviewing = false, watching = '';
  function draw() {
    root.replaceChildren();
    root.dataset.tone = failed ? 'danger' : ready ? 'ready' : 'busy';
    if (failed) {
      const reason = errorMessageFor(failed.code, '请换清晰的截图重新上传。').replace(/[。.]$/, '');
      root.append(iconSvg('alert', 13), element('span', '截图识别没有成功：' + reason));
      root.append(actionButton('知道了', () => void drop(failed.pendingBatchId)));
    } else if (ready) {
      root.append(iconSvg('check', 13), element('span', '截图识别好了'));
      const go = actionButton('去核对', () => void open(ready.pendingBatchId));
      go.classList.add('primary');
      go.disabled = reviewing;
      root.append(go);
    } else if (running) {
      root.append(element('i', undefined, 'mobile-spinner'),
        element('span', '截图' + shotProgressText(running) + '，可以先处理别的客户'));
      root.append(actionButton('取消', () => void drop(running.pendingBatchId)));
    }
    root.hidden = !root.childElementCount;
  }
  async function pending(id) {
    const data = await request(path + '/pending', { signal, timeoutMs: 20000 });
    return (data?.items || []).find(item => item.pendingBatchId === id) || null;
  }
  async function open(id) {
    if (reviewing || signal.aborted) return;
    reviewing = true; draw();
    try {
      const item = await pending(id);
      if (signal.aborted) return;
      if (!item) { void shotJobs.kick(); return; }
      if (item.status === 'failed') { failed = item; return; }
      if (item.status !== 'pending_confirmation' || !Array.isArray(item.messages)) return;
      const files = shotJobs.originals.get(id);
      const receipt = await reviewScreenshots({ request, path, signal, customerName,
        draft: { ...item, ...screenshotDraftImages(item,files) }, onEvidenceRevoked });
      if (signal.aborted) return;
      void shotJobs.kick();
      if (receipt) onReceipt?.(receipt);
    } catch (error) {
      if (!signal.aborted && error.code !== 'PAGE_LEFT') toast(error.message);
    } finally {
      reviewing = false;
      if (!signal.aborted) draw();
    }
  }
  async function drop(id) {
    failed = null; draw();
    await request(path + '/discard', { method: 'POST', json: { pendingBatchId: id }, signal }).catch(() => undefined);
    if (!signal.aborted) void shotJobs.kick();
  }
  const stop = shotJobs.subscribe(items => {
    const mine = items.filter(item => item.customerId === customerId && item.sameBinding !== false);
    running = mine.find(item => item.status === 'recognizing') || null;
    ready = mine.find(item => item.status === 'pending_confirmation') || null;
    // 识别中的批次消失又没有变成待核对：多半是识别失败，查一次原因。
    if (running) watching = running.pendingBatchId;
    else if (watching) {
      const gone = watching; watching = '';
      if (!ready) void pending(gone).then(item => { if (item?.status === 'failed' && !signal.aborted) { failed = item; draw(); } }).catch(() => undefined);
    }
    draw();
    if (ready && shotJobs.want() === ready.pendingBatchId) { shotJobs.want(''); void open(ready.pendingBatchId); }
  });
  signal.addEventListener('abort', stop, { once: true });
  shotJobs.start();
  return {
    root,
    // 这位客户还有识别中或待核对的批次时，不能再传新的。
    blocked() {
      if (running) return '这位客户还有一批截图在识别，识别好核对后再传新的';
      if (ready) return '这位客户还有一批截图待核对，核对保存或放弃后再传新的';
      return '';
    },
  };
}

function screenshotImport({ request, customerId, customerName, signal, onSaved, controls }) {
  const path = '/customers/' + encodeURIComponent(customerId) + '/screenshots';
  const box = element('div', undefined, 'shot-import glass-card');
  const input = element('input');
  input.type = 'file';
  input.accept = 'image/jpeg,image/png,image/webp';
  input.multiple = true;
  input.hidden = true;
  const pick = actionButton('', () => input.click());
  pick.classList.add('primary');
  const setPickState = busyFlag => {
    pick.replaceChildren(iconSvg('camera', 14), element('span', busyFlag ? '正在上传截图…' : '上传聊天截图'));
  };
  setPickState(false);
  box.append(input, pick, element('p', '支持多张长截图（自动去重首尾重叠）；识别在后台进行，识别好了再核对归档。', 'muted'));
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    input.value = '';
    void upload(files);
  });
  const strip = shotJobStrip({ request, customerId, customerName, signal, onReceipt: receipt => {
    if (onSaved) toast(savedText(receipt, { painPoint: receipt.painPointRecorded === true }) + '。');
    onSaved?.(receipt);
  } });

  if (controls) {
    controls.pick = () => { const busy = strip.blocked(); if (busy) toast(busy); else pick.click(); };
    controls.upload = upload;
    controls.strip = strip.root;
  }
  async function upload(files) {
    if (pick.disabled || signal.aborted) return;
    const busy = strip.blocked();
    if (busy) return void toast(busy);
    pick.disabled = true;
    controls?.busy?.(true);
    setPickState(true);
    try {
      const draft = await sendScreenshots({ request, path, files, signal });
      if (!draft || signal.aborted || draft.status === 'recognizing' || !Array.isArray(draft.messages)) return;
      await reviewScreenshots({ request, path, signal, customerName, draft: { ...draft, multiImage: files.length > 1, originals: files }, onSaved });
    } catch (error) {
      if (!signal.aborted && error.code !== 'PAGE_LEFT') toast(error.message);
    } finally {
      pick.disabled = false;
      controls?.busy?.(false);
      setPickState(false);
    }
  }

  return box;
}

function reviewScreenshots({ request, path, signal, customerName, draft, onSaved, onEvidenceRevoked }) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve(null);
    let rows = draftRows(draft.messages);
    const id = decodeURIComponent(path.split('/').at(-2));
    const callBar = element('div',undefined,'call-line');
    function stage(row,callDraft) {row.callDraft=callDraft;draw();}
    function attach(row,files) {
      if(busy)return;
      if(files?.length>1)return batchCalls({rows,stage,signal,files});
      const context=[rows[rows.indexOf(row)-1]?.content,rows[rows.indexOf(row)+1]?.content].filter(Boolean).map(t=>t.slice(0,80)).join(' / ');
      openCallEditor({request,id,signal,slot:callDraftSlot(row),files,context,staged:row.callDraft,stage:value=>stage(row,value)});
    }
    const dialog = element('dialog', undefined, 'customer-editor shot-review decision-sheet');
    dialog.dataset.tone = draft.mismatchWarning ? 'amber' : 'cyan';
    dialog.setAttribute('aria-label', '核对截图识别结果');

    const head = element('div', undefined, 'sheet-head');
    const heading = element('h2');
    const closeBtn = element('button', undefined, 'sheet-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.append(iconSvg('x', 13));
    head.append(heading, closeBtn);

    const confirmBox = element('div', undefined, 'glass-well shot-confirm-box');
    const warn = element('p', '', 'form-error');
    warn.setAttribute('role', 'alert');
    let matchConfirmed = !draft.mismatchWarning;
    const matchCheckbox = element('input');
    matchCheckbox.type = 'checkbox';
    matchCheckbox.checked = matchConfirmed;

    const dupCount = Array.isArray(draft.duplicateImages) ? draft.duplicateImages.length : 0;
    const hasNotices = draft.mismatchWarning || draft.candidateCustomers?.length || dupCount > 0 || draft.alreadyUploaded;
    if (hasNotices) {
      if (draft.mismatchWarning) {
        warn.textContent = (shotMismatchReasons[draft.mismatchReason] || '截图与当前客户需人工核对')
          + '。截图对象：' + (draft.partnerTitle || '未识别')
          + '；当前客户：' + (draft.customerName || customerName) + '。';
        confirmBox.append(warn);
      }
      if (dupCount > 0) {
        confirmBox.append(element('small', '本批检测到 ' + dupCount + ' 张重复截图，已自动跳过重复识别。', 'muted'));
      }
      if (draft.alreadyUploaded) {
        confirmBox.append(element('small', '提示：部分截图之前已上传入档，请核对下方内容避免重复。', 'form-error'));
      }
      if (Array.isArray(draft.candidateCustomers) && draft.candidateCustomers.length) {
        const hint = draft.candidateCustomers.map(c => c.name || c.id).filter(Boolean).slice(0, 4).join('、');
        if (hint) confirmBox.append(element('small', '系统参考候选客户：' + hint + '（请人工确认后再保存）', 'muted'));
      }
      if (draft.mismatchWarning) {
        const label = element('label', undefined, 'shot-confirm-check');
        label.append(matchCheckbox, element('span', '我已核对聊天内容，确认归属给「' + (draft.customerName || customerName) + '」'));
        confirmBox.append(label);
      }
    }

    // 高风险批次：消息全部列在下方，勾选核对后才能入档。风险版本变化时重新核对。
    let riskConfirmed = true;
    const riskBox = element('div');
    const riskText = element('p', '', 'form-error');
    riskText.setAttribute('role', 'alert');
    const riskCheckbox = element('input');
    riskCheckbox.type = 'checkbox';
    const riskLabel = element('label', undefined, 'shot-confirm-check');
    riskLabel.append(riskCheckbox, element('span', '我已逐条核对全部消息，确认属于当前客户'));
    riskBox.append(riskText, riskLabel);
    confirmBox.append(riskBox);
    function drawRisk() {
      riskConfirmed = draft.highRisk !== true;
      riskCheckbox.checked = false;
      riskBox.hidden = riskConfirmed;
      if (!riskConfirmed) {
        riskText.textContent = shotRiskText(draft.riskReasons);
        dialog.dataset.tone = 'amber';
      }
      confirmBox.hidden = !hasNotices && riskConfirmed;
    }
    drawRisk();
    riskCheckbox.addEventListener('change', () => { riskConfirmed = riskCheckbox.checked; setBusy(busy); });

    const legend = element('div', undefined, 'shot-legend');
    const legendSides = element('span');
    legendSides.append(element('i', undefined, 'shot-key in'), '客户', element('i', undefined, 'shot-key out'), '我方');
    legend.append(legendSides, element('span', '点气泡改文字 · 点头像换边'));

    // 原图：缩略图条 + 弹窗内全屏查看。长截图按屏宽铺满、上下滑动；多张可前后切换；关掉后列表停在原处。
    const originals = Array.isArray(draft.originals) ? draft.originals : [];
    const urls = originals.map(file => file instanceof Blob ? URL.createObjectURL(file) : null);
    const strip = element('div', undefined, 'shot-strip');
    strip.hidden = !urls.length;
    urls.forEach((url, index) => {
      const thumb = plainButton('', 'shot-thumb', () => openViewer(index));
      thumb.setAttribute('aria-label', '查看原图 ' + (index + 1));
      const image = element('img');
      if (url) image.src = url;
      else { image.hidden = true; thumb.textContent = '原图'; thumb.disabled = !originals[index]; }
      image.alt = '';
      thumb.append(image, element('span', String(index + 1)));
      if (draft.duplicateImages?.includes(index)) thumb.append(element('small', '重复'));
      strip.append(thumb);
    });

    const viewer = element('div', undefined, 'shot-viewer');
    viewer.hidden = true;
    viewer.setAttribute('role', 'group');
    viewer.setAttribute('aria-label', '截图原图');
    const viewerTitle = element('strong');
    const backBtn = plainButton('返回核对', '', closeViewer);
    const zoomBtn = plainButton('放大', '', () => setZoom(!viewer.classList.contains('is-zoomed')));
    const prevBtn = plainButton('上一张', '', () => openViewer(viewing - 1));
    const nextBtn = plainButton('下一张', '', () => openViewer(viewing + 1));
    const viewerHead = element('div', undefined, 'shot-viewer-head');
    viewerHead.append(backBtn, viewerTitle, zoomBtn);
    const viewerBody = element('div', undefined, 'shot-viewer-body');
    const viewerImage = element('img');
    viewerImage.addEventListener('click', () => setZoom(!viewer.classList.contains('is-zoomed')));
    const viewerStatus = element('p', '', 'list-state');
    viewerStatus.setAttribute('role','status');
    viewerBody.append(viewerImage,viewerStatus);
    const viewerFoot = element('div', undefined, 'shot-viewer-foot');
    viewerFoot.append(prevBtn, nextBtn);
    viewerFoot.hidden = urls.length < 2;
    viewer.append(viewerHead, viewerBody, viewerFoot);
    let viewing = -1;
    let reading;
    let remoteUrl;
    function releaseRemote() {
      reading?.abort();
      reading = null;
      viewerImage.removeAttribute('src');
      if (remoteUrl) URL.revokeObjectURL(remoteUrl);
      remoteUrl = null;
    }

    function plainButton(text, className, onClick) {
      const node = element('button', text || undefined, className || undefined);
      node.type = 'button';
      node.addEventListener('click', event => { event.stopPropagation(); onClick(); });
      return node;
    }
    function setZoom(on) {
      viewer.classList.toggle('is-zoomed', on);
      zoomBtn.textContent = on ? '适合屏宽' : '放大';
    }
    async function openViewer(index) {
      if (index < 0 || index >= originals.length || signal.aborted) return;
      releaseRemote();
      viewing = index;
      viewerImage.hidden = true;
      viewerStatus.hidden = false;
      viewerStatus.textContent = '正在读取原图…';
      viewerImage.alt = '截图原图 ' + (index + 1);
      viewerTitle.textContent = urls.length > 1 ? '原图 ' + (index + 1) + ' / ' + urls.length : '原图';
      prevBtn.disabled = index === 0;
      nextBtn.disabled = index === urls.length - 1;
      setZoom(false);
      viewer.hidden = false;
      viewerBody.scrollTop = 0;
      viewerBody.scrollLeft = 0;
      backBtn.focus();
      if (!originals[index]) {
        viewerStatus.textContent = '此图与前面的图片重复，请查看对应原图。';
        return;
      }
      const current = reading = new AbortController();
      try {
        if (!urls[index]) {
          const blob = await request.fetchBlob(originals[index],{
            signal:current.signal,customerId:draft.customerId,
          });
          if (signal.aborted || current.signal.aborted || !dialog.open) return;
          remoteUrl = URL.createObjectURL(blob);
        }
        viewerImage.src = urls[index] || remoteUrl;
        viewerStatus.hidden = true;
        viewerImage.hidden = false;
      } catch (error) {
        if (!current.signal.aborted && !signal.aborted) viewerStatus.textContent = error.message || '原图暂不可用';
      }
    }
    function closeViewer() {
      releaseRemote();
      viewer.hidden = true;
      viewing = -1;
    }

    const list = element('ol', undefined, 'shot-rows');
    const alertNode = element('p', '', 'form-error');
    alertNode.setAttribute('role', 'alert');

    const save = actionButton('确认入档 →', () => void commit());
    save.classList.add('primary', 'sheet-btn-primary');
    const discard = actionButton('放弃这批', () => void drop());
    discard.classList.add('sheet-btn-danger');
    const actions = element('div', undefined, 'sheet-actions');
    actions.append(discard, save);

    // 痛点仅作补充标记，确认新增聊天后按上传日计入有效沟通。
    const painCheckbox = element('input');
    painCheckbox.type = 'checkbox';
    const painLabel = element('label', undefined, 'shot-confirm-check');
    painLabel.append(painCheckbox, element('span', '这批聊天里挖出了客户痛点'));

    const foot = element('div', undefined, 'shot-foot');
    foot.append(callBar, alertNode, element('small','新增聊天确认后计入上传日的有效沟通，同一客户每天一次。'), painLabel, actions);
    dialog.append(head, confirmBox, legend, strip, list, foot, viewer);

    let receipt = null;
    let busy = false;
    // 选中、改时间只切换样式类，不重画列表：重画会让滚动跳回顶部，也会让正在编辑的气泡失焦。
    let selected = null;
    let timing = null;
    const nodes = new Map();

    function setBusy(value) {
      busy = value;
      discard.disabled = closeBtn.disabled = value;
      save.disabled = value || !rows.length || !matchConfirmed || !riskConfirmed;
      matchCheckbox.disabled = riskCheckbox.disabled = painCheckbox.disabled = value;
      for (const control of callBar.querySelectorAll('button'))control.disabled=value;
      for (const control of list.querySelectorAll('input, button')) control.disabled = value;
      for (const bubble of list.querySelectorAll('.shot-bubble')) setEditable(bubble, !value);
    }

    matchCheckbox.addEventListener('change', () => {
      matchConfirmed = matchCheckbox.checked;
      setBusy(busy);
    });

    function setEditable(bubble, on) {
      if (!on) return void (bubble.contentEditable = 'false');
      try { bubble.contentEditable = 'plaintext-only'; } catch { bubble.contentEditable = 'true'; }
    }

    function status() {
      heading.textContent = '核对截图消息 · ' + rows.length + ' 条';
      const unknown = rows.filter(row => !row.direction).length;
      alertNode.textContent = unknown ? '有 ' + unknown + ' 条没认出是谁说的，请点「客户说的」或「我方说的」。' : '';
    }

    function mark() {
      for (const [r, node] of nodes) {
        node.classList.toggle('is-selected', r === selected);
        node.classList.toggle('is-timing', r === timing);
      }
    }

    // withTime 不传时保持当前行的改时间状态，点别的行就收起。
    function select(row, withTime) {
      if (!rows.includes(row)) return;
      selected = row;
      timing = withTime === undefined ? (timing === row ? row : null) : withTime ? row : null;
      mark();
    }

    // 换边只替换这一条，列表其余部分和滚动位置都不动。
    function setSide(row, direction) {
      row.direction = direction;
      selected = row;
      const old = nodes.get(row);
      const next = messageNode(row);
      nodes.set(row, next);
      old.replaceWith(next);
      mark();
      status();
      setBusy(busy);
    }

    function timeLabel(row) {
      const clock = row.time ? row.time.slice(11, 16) : '';
      if (row.estimated) return clock + '（按前条推算，请核对）';
      return row.timeText || (row.time ? row.time.slice(5, 10).replace('-', '/') + ' ' + clock : '时间待补');
    }

    function timeNode(row) {
      const item = element('li', undefined, 'shot-time' + (row.estimated ? ' is-estimated' : ''));
      const button = element('button', undefined);
      button.type = 'button';
      if (row.estimated) button.append(iconSvg('alert', 11));
      button.append(element('span', timeLabel(row)));
      button.setAttribute('aria-label', '修改时间：' + timeLabel(row));
      button.addEventListener('click', () => {
        select(row, true);
        nodes.get(row)?.querySelector('.shot-time-input')?.focus();
      });
      item.append(button);
      return item;
    }

    function messageNode(row) {
      const side = row.direction === 'incoming' ? 'in' : row.direction === 'outgoing' ? 'out' : 'unknown';
      const item = element('li', undefined, 'shot-row is-' + side + (row.alreadyUploaded ? ' is-dup' : ''));
      item.addEventListener('click', () => select(row));

      const body = element('div', undefined, 'shot-body');
      const meta = element('div', undefined, 'shot-meta');
      if (side === 'unknown') meta.append(element('small', '没认出是谁说的', 'is-warn'));
      if (draft.multiImage) {
        const label = Number.isInteger(row.imageIndex) ? '图 ' + (row.imageIndex + 1) : '原图待核对';
        // 点「图 N」直接看这条消息所在的原图。
        if (originals[row.imageIndex]) {
          const tag = plainButton(label, 'shot-imgtag', () => openViewer(row.imageIndex));
          tag.setAttribute('aria-label', '查看原图 ' + (row.imageIndex + 1));
          meta.append(tag);
        } else meta.append(element('small', label));
      }
      if (row.alreadyUploaded) meta.append(element('small', '此前已入档，保存时跳过', 'is-warn'));

      const bubble = element('div', undefined, 'shot-bubble');
      bubble.textContent = row.content;
      bubble.setAttribute('role', 'textbox');
      bubble.setAttribute('aria-multiline', 'true');
      bubble.setAttribute('aria-label', '消息内容');
      setEditable(bubble, true);
      bubble.addEventListener('focus', () => select(row));
      bubble.addEventListener('paste', event => {
        const text = event.clipboardData?.getData('text/plain');
        if (text === undefined) return;
        event.preventDefault();
        document.execCommand('insertText', false, text);
      });
      bubble.addEventListener('input', () => {
        const text = bubble.innerText.replace(/\n$/, '');
        row.content = text.slice(0, 2000);
        row.callDraft = null;
        const call=body.querySelector('.call-drop');
        if(call)call.textContent='补录音 · 点击添加';
        if (text.length > 2000) bubble.textContent = row.content;
      });

      bubble.addEventListener('blur',()=>{
        if(!!body.querySelector('.call-drop')!==!!screenshotCall(row.content)) draw();
      });
      const tools = element('div', undefined, 'shot-tools');
      if (side !== 'unknown') {
        const other = side === 'in' ? 'outgoing' : 'incoming';
        tools.append(actionButton('⇄ 换到' + (side === 'in' ? '我方' : '客户'), () => setSide(row, other)));
      }
      const timeBtn = actionButton('', event => {
        event.stopPropagation();
        select(row, timing !== row);
      });
      timeBtn.append(iconSvg('clock', 12), element('span', '改时间'));
      const remove = actionButton('删除', event => {
        event.stopPropagation();
        rows = rows.filter(r => r !== row);
        if (selected === row) selected = null;
        if (timing === row) timing = null;
        draw();
      });
      remove.classList.add('is-danger');
      const insert=actionButton('插入通话',event=>{
        event.stopPropagation();
        openCallEditor({request,id,signal,anchor:{...row,occurredAt:callDraftSlot(row).at},staged:row.insertDraft,
          context:row.content.slice(0,80),stage:value=>{row.insertDraft=value;draw();}});
      });
      tools.append(insert,timeBtn,remove);

      const time = element('input', undefined, 'shot-time-input');
      time.type = 'datetime-local';
      time.value = row.time;
      time.setAttribute('aria-label', '时间');
      time.addEventListener('change', () => { row.time = time.value; row.estimated = false; draw(); });

      body.append(meta, bubble);
      if(screenshotCall(row.content)){
        const add=actionButton(row.callDraft?.label || '补录音 · 点击添加',e=>{e.stopPropagation();attach(row);});
        add.className='call-drop';
        add.ondragover=e=>e.preventDefault();
        add.ondrop=e=>{e.preventDefault();e.stopPropagation();attach(row,[...e.dataTransfer.files]);};
        body.append(add);
      }
      if (side === 'unknown') {
        const pick = element('div', undefined, 'shot-pick');
        const toIn = actionButton('← 客户说的', () => setSide(row, 'incoming'));
        const toOut = actionButton('我方说的 →', () => setSide(row, 'outgoing'));
        toOut.classList.add('is-out');
        pick.append(toIn, toOut);
        body.append(pick);
      }
      if(row.insertDraft)body.append(element('small',(row.insertDraft.input.side==='before'?'之前':'之后')+'插入 · '+row.insertDraft.label));
      body.append(tools, time);

      if (side !== 'unknown') {
        const avatar = element('button', side === 'in' ? '客' : '我', 'shot-avatar');
        avatar.type = 'button';
        avatar.setAttribute('aria-label', '换成' + (side === 'in' ? '我方' : '客户') + '说的');
        avatar.addEventListener('click', event => {
          event.stopPropagation();
          setSide(row, side === 'in' ? 'outgoing' : 'incoming');
        });
        item.append(avatar);
      }
      item.append(body);
      return item;
    }

    // 删行、改时间会影响时间分隔条，需要整体重画；重画前后保持滚动位置。
    function draw() {
      const top = list.scrollTop;
      status();
      nodes.clear();
      const calls=rows.filter(row=>screenshotCall(row.content));
      callBar.hidden=!calls.length;
      callBar.replaceChildren();
      if(calls.length)callBar.append(element('small','识别到 '+calls.length+' 次通话，可稍后补录'),
        actionButton('下一条',()=>{
          const row=calls[(calls.indexOf(selected)+1)%calls.length];
          select(row,false);nodes.get(row)?.scrollIntoView({block:'center'});
        }),actionButton('批量添加',()=>batchCalls({rows,stage,signal})));
      const children = [];
      let lastTime = null;
      for (const row of rows) {
        if (row.time !== lastTime || row.estimated) children.push(timeNode(row));
        lastTime = row.time;
        const node = messageNode(row);
        nodes.set(row, node);
        children.push(node);
      }
      list.replaceChildren(...children);
      list.scrollTop = top;
      mark();
      setBusy(busy);
    }

    async function commit() {
      if (!matchConfirmed) {
        alertNode.textContent = '请先勾选确认此批截图归属当前客户。';
        return;
      }
      if (!riskConfirmed) { alertNode.textContent = '请逐条核对消息，并勾选确认后再入档。'; return; }
      const problem = draftProblem(rows, draft);
      if (problem) { alertNode.textContent = problem; return; }
      setBusy(true);
      const schema = draft.highRisk === true ? 2 : draft.confirmationSchema;
      try {
        const result = await request(path + '/confirm', {
          method: 'POST',
          json: { pendingBatchId: draft.pendingBatchId, ...(draft.confirmationSchema === 2 && { confirmationSchema: 2 }),
            ...(rows.some(row=>row.insertDraft) && {includeAnchors:true}),
            messages: draftPayload(rows, schema), ...(painCheckbox.checked && { painPoint: true }), ...riskConfirmation(draft) },
          signal,
        });
        if (signal.aborted) return;
        await finishDraftCalls(rows,result,{request,id,signal});
        if(signal.aborted)return;
        // painPointRecorded 只在本端使用，让侧栏回执也能说明已记痛点。
        receipt = painCheckbox.checked ? { ...result, painPointRecorded: true } : result;
        dialog.close();
        if (onSaved) toast(savedText(receipt, { painPoint: painCheckbox.checked }) + '。');
        onSaved?.(receipt);
      } catch (error) {
        if (signal.aborted) return;
        if (error.code === 'EVIDENCE_REVOKED') {
          dialog.close();
          toast('这批截图的证据已撤回，已清理本批，请重新上传。');
          onEvidenceRevoked?.(draft.pendingBatchId);
          void shotJobs.kick();
          return;
        }
        alertNode.textContent = error.message;
        if (error.code === 'HIGH_RISK_REVIEW_REQUIRED') await reloadRisk(error.message);
      } finally {
        if (dialog.open) setBusy(false);
      }
    }

    // 风险版本变化后重新拉取本批。消息没变时保留已做的修改，变了就按最新内容重新核对。
    async function reloadRisk(message) {
      let item = null;
      try {
        const data = await request(path + '/pending', { signal, timeoutMs: 20000 });
        item = (data?.items || []).find(entry => entry.pendingBatchId === draft.pendingBatchId);
      } catch (error) {
        if (!signal.aborted) alertNode.textContent = message + ' 最新批次读取失败：' + error.message;
        return;
      }
      if (signal.aborted || !dialog.open) return;
      if (!item || !Array.isArray(item.messages)) {
        alertNode.textContent = '本批状态已变化，请关闭后重新打开核对。';
        return;
      }
      const same = JSON.stringify(item.messages) === JSON.stringify(draft.messages);
      draft = { ...draft, highRisk: true, riskVersion: item.riskVersion, riskReasons: item.riskReasons, messages: item.messages };
      if (!same) { rows = draftRows(item.messages); selected = timing = null; }
      drawRisk();
      draw();
      alertNode.textContent = message;
      confirmBox.scrollIntoView?.({ block: 'nearest' });
    }

    async function drop() {
      dialog.close();
      toast('已放弃这批截图');
      await request(path + '/discard', { method: 'POST', json: { pendingBatchId: draft.pendingBatchId }, signal }).catch(() => undefined);
    }

    const close = () => { if (dialog.open) dialog.close(); };
    closeBtn.addEventListener('click', () => { if (!busy) close(); });
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('close', () => {
      signal.removeEventListener('abort', close);
      releaseRemote();
      for (const url of urls) if (url) URL.revokeObjectURL(url);
      dialog.remove();
      resolve(receipt);
    }, { once: true });
    // 返回键先关原图，再关弹窗。
    dialog.addEventListener('cancel', event => {
      if (!viewer.hidden) { event.preventDefault(); closeViewer(); return; }
      if (busy) event.preventDefault();
    });
    document.body.append(dialog);
    draw();
    dialog.showModal();
  });
}


function taskButtons(data, readOnly = false) {
  const open = data?.items?.filter(task => task.state === 'open' && followupActions(task, data, readOnly)
    .some(action => action === 'miss' || action === 'sent')) || [];
  const only = kind => {
    const matches = open.filter(task => task.kind === kind);
    return matches.length === 1 ? matches[0] : null;
  };
  return { call: only('call'), paper: only('paper'), ambiguous: open.some(task => ['call','paper'].includes(task.kind) && !only(task.kind)) };
}

function reminderAction(data) {
  const editable = data?.items?.filter(item => followupActions(item, data).includes('edit')) || [];
  if (!editable.length) return { label: '设提醒', task: null, intent: 'create' };
  if (editable.length === 1) return { label: '改提醒', task: editable[0], intent: 'edit' };
  return { label: '改提醒', task: null, intent: 'select' };
}

function chatComposer({ id, noteDrafts, customerName, signal, request, wecom, canRecord = true, saveNote, afterMedia, menu, plan, noteOptions }) {
  const root = element('div', undefined, 'chat-composer');
  const tasks = element('div', undefined, 'chat-quick');
  const form = element('form');
  const notes = element('textarea');
  notes.value = noteDrafts?.get(id) || '';
  notes.rows = 2;
  notes.maxLength = 2000;
  notes.placeholder = '记录跟进，添加截图或录音…';
  notes.setAttribute('aria-label', '记录内部跟进');
  const bar = element('div', undefined, 'chat-bar');
  const save = element('button', '记录跟进', 'action primary');
  save.type = 'submit';
  const status = element('span', undefined, 'chat-private');
  status.setAttribute('role', 'status');
  const audioInput = element('input');
  Object.assign(audioInput, { type: 'file', accept: mobileAudioAccept+',.md', multiple:true, hidden:true });
  const pending = element('div',undefined,'chat-upload-errors');
  pending.setAttribute('aria-live','polite');
  const failures = [];
  let busy = false;
  const upload = { busy: value => sync(value ? '识别中…' : '') };
  const extras = chatIcon('plus', '速记标签与客户操作', menu);
  const mic = chatIcon('mic', '上传通话录音或 MD 转写文档', () => audioInput.click());
  const photo = chatIcon('picture', '上传聊天截图', () => upload.pick?.());
  const sheet = wecom ? screenshotImport({ request, customerId: id, customerName, signal, controls: upload, onSaved: afterMedia }) : null;
  if (sheet) {
    sheet.hidden = true;
    root.append(sheet);
  }
  let mayExtract = false;
  const extractPlan = actionButton('提取计划', () => {
    if (!busy && mayExtract && notes.value.trim()) plan(null,'create',{ sentence: notes.value.trim() });
  });
  extractPlan.classList.add('chat-plan-extract');
  extractPlan.title = '提取可修改的计划，保留内部草稿';
  function updateSave() {
    save.disabled = busy || !notes.value.trim();
    extractPlan.hidden = !mayExtract || save.disabled;
    status.hidden = !extractPlan.hidden;
  }
  function sync(progress) {
    busy = Boolean(progress);
    pending.inert = busy;
    photo.disabled = mic.disabled = extras.disabled = busy;
    status.replaceChildren(iconSvg('lock', 12), element('span', progress || '仅存内部'));
    updateSave();
  }
  notes.addEventListener('input', () => {
    if (signal.aborted) return;
    if (notes.value) noteDrafts?.set(id,notes.value);
    else noteDrafts?.delete(id);
    updateSave();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !notes.value.trim()) return;
    const original = notes.value;
    sync('保存中…');
    try {
      await saveNote(original.trim());
      if (!signal.aborted && notes.value === original) {
        notes.value = '';
        if (noteDrafts?.get(id) === original) noteDrafts.delete(id);
      }
    } catch (error) {
      if (!signal.aborted) toast(error.message || '保存失败，内容已保留');
    } finally { sync(''); }
  });
  const tag = actionButton('速记', noteOptions);
  tag.classList.add('chat-note');
  bar.append(extras);
  if (sheet) bar.append(photo);
  if (canRecord) bar.append(mic);
  bar.append(status, extractPlan, save);
  form.append(notes, bar, audioInput);
  // 截图后台识别的状态条放在输入区上方：识别中、待核对、失败都在这里处理。
  if (upload.strip) root.append(upload.strip);
  root.append(tasks,pending,form);
  sync('');

  function showFailures() {
    pending.replaceChildren();
    for (const row of failures) {
      const entry = element('div');
      const label = element('span',row.name + ' · ' + row.message);
      const remove = () => {
        const index = failures.indexOf(row);
        if (index >= 0) failures.splice(index,1);
        showFailures();
      };
      entry.append(label);
      if (row.file) entry.append(actionButton('重试',() => { if (!busy) { remove(); void sendAudio([row.file]); } }));
      entry.append(actionButton('移除',remove));
      pending.append(entry);
    }
  }
  async function sendAudio(files) {
    if (!canRecord) return toast('当前不可上传录音');
    if (busy || !files.length || signal.aborted) return;
    if(files.some(isTranscriptFile)){
      if(files.length!==1)return toast('请逐份核对 MD 文档，音频和图片请分开添加。');
      return openSpeakerReview({id,request,signal,file:files[0],onSaved:()=>afterMedia({})});
    }
    if (files.length + failures.length > 6) return toast('单批最多 6 段，请先处理未完成的录音');
    if (files.length > 1 && !await pageConfirm('将这 ' + files.length + ' 段录音上传到「' + customerName + '」的内部档案？',
      { okLabel: '确认上传', signal })) return;
    if (busy || signal.aborted) return;
    sync('上传中…');
    try {
      const {failed,saved} = await uploadMobileClips({ files,id,request,signal,
        progress: (n,total,stage = '上传') => sync(stage + ' ' + n + '/' + total) });
      if (signal.aborted) return;
      failures.push(...failed);
      showFailures();
      if (saved.length) afterMedia(saved.at(-1));
      toast('已收到 ' + saved.length + ' 段录音回执' + (failed.length ? '，' + failed.length + ' 段需处理' : '，可在附件中查看'));
    } catch (error) {
      if (!signal.aborted) {
        if ([401,403,404].includes(error.status)) {
          failures.length = 0;
          showFailures();
        }
        toast(error.message || '录音上传失败');
      }
    } finally { sync(''); }
  }
  audioInput.addEventListener('change', () => {
    const files = Array.from(audioInput.files || []);
    audioInput.value = '';
    void sendAudio(files);
  });
  function drop(files) {
    if (busy) return toast('请等待上一批材料处理完成');
    if (!files.length) return;
    const images = files.filter(file => /^image\//i.test(file.type) || /\.(png|jpe?g|webp)$/i.test(file.name));
    if (images.length === files.length) return wecom ? upload.upload(images) : toast('当前客户暂不可上传聊天截图');
    if (images.length) return toast('图片和录音请分两批添加，可多选同类文件');
    void sendAudio(files);
  }
  root.addEventListener('dragover', event => { event.preventDefault(); root.classList.add('dragging'); });
  root.addEventListener('dragleave', () => root.classList.remove('dragging'));
  root.addEventListener('drop', event => {
    event.preventDefault();
    root.classList.remove('dragging');
    drop(Array.from(event.dataTransfer?.files || []));
  });
  window.addEventListener('paste', event => {
    if (!root.isConnected || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    const files = Array.from(event.clipboardData?.files || []);
    if (files.length) { event.preventDefault(); drop(files); }
  }, { signal });
  function render(data) {
    mayExtract = Boolean(data?.canEdit && data.recognition?.available && (!data.restriction || data.restriction === 'text'));
    updateSave();
    tasks.replaceChildren();
    const { call, paper, ambiguous } = taskButtons(data);
    function add(label, task, intent) {
      const button = actionButton(label, () => plan(task, intent));
      if (task) button.title = task.title;
      tasks.append(button);
    }
    if (call) add('未接通', call, 'miss');
    if (paper) add('已发资料', paper, 'sent');
    if (call) add('已接通', call, 'talked');
    if (ambiguous) add('选任务', null, 'select');
    if (!tasks.childElementCount) tasks.append(tag);
    if (data?.canEdit && (!data.restriction || data.restriction === 'text')) {
      const reminder = reminderAction(data);
      const next = actionButton(reminder.label, () => plan(reminder.task, reminder.intent));
      next.prepend(iconSvg('calendarClock', 15));
      next.classList.add('chat-next');
      tasks.append(next);
    }
  }
  render(null);
  return { root, render, drop, notes };
}


function chatFiles({ recordings = [], messages = [] }) {
  const images = new Map();
  for (const msg of messages) {
    if (msg.imageUrl) images.set(msg.imageUrl, msg);
  }
  return [...recordings.map(recording => ({ recording, occurredAt: recording.occurredAt })), ...images.values()];
}

function chatRows({ recordings = [], messages = [] }, events = []) {
  const audio = new Map(recordings.map(recording => [recording.recordingId, { recording, occurredAt: recording.occurredAt, lines: [] }]));
  const rows = events.filter(event => event.type === 'follow' && ['note','paste'].includes(event.source) &&
    !event.revokedAt && Number.isFinite(Date.parse(event.at))).map(note => ({ note, occurredAt:note.at }));
  for (const msg of messages) {
    const recordingId = msg.recordingId || (msg.source === 'phone_asr' && /^recording:([^:]+):/.exec(msg.nativeId)?.[1]);
    const rec = recordingId && audio.get(recordingId);
    if (rec) rec.lines.push(msg);
    else rows.push(msg);
  }
  return rows.concat([...audio.values()]).sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
}

function callEntry(row, options) {
  const rec = row.recording || row;
  const card = element('li', undefined, 'chat-call');
  const title = element('div', undefined, 'chat-call-heading');
  if(rec.kind==='markdown'){
    title.append(iconSvg('call',15),element('strong',rec.phoneTranscript?'MD · 通话转录（按通话去重）':'MD 转写文档 · 未计通话'),
      actionButton('查看转写',()=>options.onTranscript(rec)));
    card.append(title);
    return card;
  }
  const url = rec.mediaUrl || rec.audioUrl || rec.signedAudioUrl;
  const timeline = element('span', undefined, 'chat-audio-rule');
  timeline.setAttribute('aria-hidden', 'true');
  const play = actionButton('', async () => {
    if (!options.request.fetchBlob) return toast('当前环境不支持播放加密录音');
    play.disabled = true;
    try {
      const blob = await options.request.fetchBlob(url, { signal: options.signal, customerId:options.customer?.id });
      if (options.signal.aborted || !card.isConnected) return;
      const audio = element('audio');
      const local = URL.createObjectURL(blob);
      options.urls.add(local);
      audio.controls = true;
      audio.addEventListener('timeupdate', () => {
        if (audio.duration) timeline.style.setProperty('--played', Math.round(100 * audio.currentTime / audio.duration) + '%');
      });
      audio.src = local;
      card.append(audio);
      play.disabled = false;
      play.replaceWith(element('span', '通话录音'));
      void audio.play().catch(() => {});
    } catch (error) {
      play.disabled = false;
      if (!options.signal.aborted) toast(error.code === 'MEDIA_LINK_INVALID' ? '录音链接已过期，请刷新后重试' : error.message);
    }
  });
  const stamp = businessTimestamp(rec.occurredAt || row.occurredAt);
  play.setAttribute('aria-label', '加载播放录音 ' + stamp);
  play.append(iconSvg('call', 15), element('strong', '通话录音'), element('span', stamp.slice(11)));
  play.disabled = !url;
  const length = Math.round(rec.duration);
  const clock = Number.isFinite(length) ? String(Math.floor(length / 60)).padStart(2, '0') + ':' + String(length % 60).padStart(2, '0') : '';
  const transcript = row.lines?.map(line => evidenceText(line)).join('\n') || rec.transcript || (!row.recording && evidenceText(rec));
  const notes = element('div', transcript || '未读取到转写，请稍后在录音中查看。', 'chat-transcript');
  notes.hidden = true;
  const details = actionButton((options.canPosition && rec.speakerReviewPending) ? '核对发言人' : rec.state ? (!rec.asrConfigured && rec.state === 'queued' ? '转写未启用' : transcriptionLabel(rec.state)) : '转写摘录', () => {
    if (rec.state && options.onTranscript) { options.onTranscript(rec); return; }
    notes.hidden = !notes.hidden;
    details.setAttribute('aria-expanded', String(!notes.hidden));
  });
  details.append(iconSvg('chev', 14));
  details.setAttribute('aria-expanded', 'false');
  title.append(play, timeline, element('small', clock), details);
  card.append(title, notes);
  return card;
}

function chatEntry(row, options) {
  const side = evidenceSide(row.direction);
  const sender = side === 'customer' ? options.customer.name || '客户' : side === 'sales' ? '我' : '待核对';
  const item = element('li', undefined, 'chat-entry ' + side);
  const group = element('div', undefined, 'chat-copy');
  const info = element('div', undefined, 'chat-sender');
  const time = businessTimestamp(row.occurredAt);
  const stamp = element('time', time.slice(11) || time);
  stamp.title = time;
  stamp.setAttribute('aria-label', time);
  info.append(element('span', sender.split(' · ')[0]), stamp);
  const label = evidenceSourceLabels[row.source] || '其他来源';
  if (row.imageUrl) {
    const link = actionButton(label, () => options.image(row.imageUrl));
    link.className = 'chat-image';
    link.prepend(iconSvg('picture', 15));
    link.title = '查看原图';
    info.append(link);
  } else {
    const source = element('small', label);
    if (row.source === 'screenshot_vlm') source.prepend(iconSvg('picture', 15));
    info.append(source);
  }
  const text = evidenceText(row);
  const message = element('p', undefined, 'chat-bubble');
  if (side !== 'customer') message.textContent = text;
  else {
    // 仅突出客户的原文片段，不据此推断预约时间或自动落任务。
    const highlights = /(?:(?:上午|下午|中午|晚上|早上)?(?:[零一二三四五六七八九十两\d]{1,3}点(?:半|[零一二三四五六七八九十\d]{1,3}分)?|\d{1,2}[:：]\d{2})|(?:[零一二三四五六七八九十两\d]+个?(?:校区|班级|班)的)?(?:排期表|排课表|课程表|报价单|报价表|师资介绍|招生简章|课程资料))/gu;
    let from = 0;
    for (const match of text.matchAll(highlights)) {
      message.append(text.slice(from, match.index), element('mark', match[0]));
      from = match.index + match[0].length;
    }
    message.append(text.slice(from));
  }
  group.append(info, message);
  item.append(element('span', Array.from(sender)[0], 'chat-avatar'), group);
  return item;
}

function renderChatTimeline(state, options) {
  const rows = options.files ? chatFiles(state) : positionRows(chatRows(state,options.customer?.events),state.positions);
  const edit = (slot,anchor,side,files) => openCallEditor({request:options.request,id:options.customer.id,
    signal:options.signal,slot,anchor,side,files,onDone:options.onCallSaved,
    context:slot ? callRowContext(state.messages,slot) : anchor.content.slice(0,100)});
  const list = element('ol', undefined, 'chat-list');
  const notice = !options.files && evidenceNotice(state);
  if (notice) list.append(element('li',notice,'coverage warn'));
  const today = shanghaiDay(options.serverNow ? Date.parse(options.serverNow) : Date.now());
  const onlyToday = rows.every(row => businessTimestamp(row.occurredAt).slice(0,10) === today);
  let lastDay;
  for (const row of rows) {
    const day = businessTimestamp(row.occurredAt).slice(0, 10);
    if (!onlyToday && day !== lastDay) {
      list.append(element('li', /^\d{4}-/.test(day) ? Number(day.slice(5,7)) + ' 月 ' + Number(day.slice(8)) + ' 日' : '时间待核对', 'chat-day-mark'));
      lastDay = day;
    }
    let item;
    if(row.slot) {
      const slot=row.slot;
      item=element('li',undefined,'chat-call');
      const head=element('div',undefined,'call-line');
      head.append(iconSvg('call',15),element('strong',slot.channel),
        element('small',(slot.seconds ? callDuration(slot.seconds)+' · ':'')+callLabel(slot)));
      if(slot.side==='at' && row.original.imageUrl)head.append(actionButton('原图',()=>options.image(row.original.imageUrl)));
      if(options.canPosition){
        const button=actionButton(slot.recordingIds.length?'管理录音':'补录音',()=>edit(slot));
        button.className='call-drop';head.append(button);
        if(slot.side==='at'){
          const more=actionButton('＋',()=>{
            const actions=item.querySelector('.call-insert');
            actions.hidden=!actions.hidden;
          });
          more.setAttribute('aria-label','在这次通话前后插入');
          const actions=element('div',undefined,'call-line call-insert');
          actions.hidden=true;
          actions.append(actionButton('之前插入',()=>edit(null,row.original,'before')),
            actionButton('之后插入',()=>edit(null,row.original,'after')));
          head.append(more,actions);
        }
        item.ondragover=e=>e.preventDefault();
        item.ondrop=e=>{e.preventDefault();e.stopPropagation();edit(slot,null,null,[...e.dataTransfer.files]);};
      }
      item.append(head);
      if(slot.note)item.append(element('small','销售速记 · '+slot.note));
    } else if (row.note) {
      item = element('li',undefined,'chat-private-note');
      if (row.note.id != null) item.dataset.noteId = String(row.note.id);
      if (row.note.at) item.dataset.noteAt = String(row.note.at);
      const head = element('small', '内部记录 · ' + businessTimestamp(row.occurredAt).slice(11));
      head.prepend(iconSvg('lock',12));
      item.append(head,element('div',[row.note.text,...(row.note.quickTags || [])].filter(Boolean).join(' · ')));
    } else if (row.recording || row.source === 'phone_asr' || row.audioUrl || row.signedAudioUrl) {
      item = callEntry(row, options);
    } else if (options.files) {
      item = element('li');
      const button = actionButton('聊天截图 · ' + businessTimestamp(row.occurredAt), () => options.image(row.imageUrl));
      button.prepend(iconSvg('picture', 14));
      item.append(button);
    } else {
      item = chatEntry(row, options);
      if(options.canPosition) {
        const add=actionButton('＋',()=>{
          const actions=item.querySelector('.call-insert');
          actions.hidden=!actions.hidden;
        });
        add.setAttribute('aria-label','在此处插入通话');
        add.className='chat-image';
        item.querySelector('.chat-sender').append(add);
        const actions=element('div',undefined,'call-line call-insert');
        actions.hidden=true;
        actions.append(actionButton('之前插入',()=>edit(null,row,'before')),actionButton('之后插入',()=>edit(null,row,'after')));
        item.querySelector('.chat-copy').append(actions);
        let held;
        item.addEventListener('pointerdown',e=>{
          if(e.target.closest('button'))return;
          held=setTimeout(()=>{actions.hidden=false;},550);
        });
        for(const type of ['pointercancel','pointermove','pointerup','pointerleave'])item.addEventListener(type,()=>clearTimeout(held));
      }
    }
    item.dataset.evidenceId = String(row.id ?? row.recording?.recordingId ?? row.slot?.anchor ?? row.note?.id ?? '');
    list.append(item);
  }
  if (!rows.length && !options.error) list.append(element('li', state.loaded ?
    (options.files ? '已加载的记录中暂无附件' : '暂时没有可查看的聊天或录音') : '正在读取记录…', 'list-state'));
  return list;
}

// 客户四组事实画像的共享纯逻辑（电脑端、手机 H5、企微侧栏共用，不依赖 DOM）。

const profileGroupOrder = Object.freeze([
  ['identity', '他是谁'],
  ['needs', '他要什么'],
  ['obstacles', '卡在哪'],
  ['followup', '怎么跟'],
]);

const profileFieldFallbackLabels = Object.freeze({
  customerName: '客户自报姓名',
  role: '职务',
  company: '公司／机构',
  region: '机构所在地',
  business: '客户业务场景',
  scale: '机构规模',
  annualRevenue: '年流水',
  needs: '核心需求',
  focus: '关注方向',
  inquiry: '咨询重点',
  material: '资料跟进',
  purchaseClue: '购买线索',
  concerns: '关键顾虑',
  budget: '预算',
  decision: '决策关系',
  competitor: '正在用的竞品',
  contact: '联系限制',
  agreement: '沟通约定线索',
  salesAction: '销售待办',
  customerAction: '客户待办',
  missing: '待补信息',
});

// 与后端 sales-inbox/modules/crm-v2/portrait.mjs 的 6 项可编辑字段精确对应。
const profilePortraitKeyMap = Object.freeze({
  region: 'city',
  business: 'subject',
  scale: 'scale',
  focus: 'needDirection',
  concerns: 'blocker',
  decision: 'decision',
});

const profileOriginLabels = Object.freeze({
  chat: '聊天',
  recording: '录音',
  markdown: '文档',
  note: '速记',
});

function profilePortraitKeyFor(fieldKey) {
  return Object.prototype.hasOwnProperty.call(profilePortraitKeyMap, fieldKey) ? profilePortraitKeyMap[fieldKey] : null;
}

function profileFieldLabel(fieldKey, field) {
  if (field && typeof field.label === 'string' && field.label.trim()) return field.label.trim();
  return profileFieldFallbackLabels[fieldKey] || fieldKey;
}

function profileOriginLabel(origin) {
  return profileOriginLabels[origin] || '其他来源';
}

function profileValidTranscriptVersion(version) {
  if (Number.isSafeInteger(version) && version >= 0) return version;
  if (typeof version === 'string' && /^\d{1,10}$/.test(version)) return Number(version);
  return null;
}

function profileIsReadOnly({ detail = null, profile = null, bossViewer = false, canEdit = true } = {}) {
  if (bossViewer || canEdit === false) return true;
  if (profile && (profile.readOnly === true || profile.canEdit === false)) return true;
  if (detail && (detail.readOnly === true || detail.canEdit === false)) return true;
  const customer = detail?.customer;
  if (customer && (customer.readOnly === true || customer.canEdit === false)) return true;
  return false;
}

function profileCanEditPortrait(options) {
  if (profileIsReadOnly(options)) return false;
  if (options?.detail?.access?.actions?.portrait === false) return false;
  return true;
}

function profileTimeValue(at) {
  const parsed = Date.parse(at);
  return Number.isFinite(parsed) ? parsed : -Infinity;
}

function profileFieldIsEmpty(field) {
  if (!field || typeof field !== 'object') return true;
  if (field.restricted === true) return false;
  if (field.manual === true) return false;
  if (typeof field.value === 'string' && field.value.trim()) return false;
  if (Array.isArray(field.items) && field.items.length > 0) return false;
  if (Array.isArray(field.candidates) && field.candidates.length > 0) return false;
  if (field.withdrawn && typeof field.withdrawn === 'object') return false;
  return true;
}

// 后端标为次要的待核内容默认收起，排在后面，仍可展开逐条处理。
function profileIsMinor(entry) {
  return entry.kind === 'candidate' && entry.item?.minor === true;
}

function profileSourcePath(profile,item,offset=0) {
  const query=new URLSearchParams({evidenceId:item.evidenceId,version:profile.version,offset});
  return '/customers/'+encodeURIComponent(profile.id)+'/profile?'+query;
}

function profileCanCorrect(item) {
  return !!item?.id && !!item.field && item.field!=='contact' && !item.action && !item.visit && !item.legacy;
}

function profileVisibleCount(entries) {
  return Math.max(1, Math.min(2, entries.filter(entry => !profileIsMinor(entry)).length));
}

// 同一句话反复提到时只显示最近一条，并注明次数；依据本身仍各自保存，撤销材料互不影响。
function profileMergeRepeats(entries) {
  const same = entry => String(entry.value).normalize('NFKC').replace(/[\s\p{P}\p{Cf}]/gu, '') + '|' + (entry.item?.action || '');
  const known = new Set(entries.filter(entry => entry.kind === 'confirmed').map(same));
  const merged = new Map();
  for (const entry of entries) {
    const text = same(entry);
    if (entry.kind === 'candidate' && known.has(text)) continue;
    const key = entry.kind + '|' + (entry.kind === 'candidate' ? entry.item?.group || (entry.item?.actor || '') + '|' + text : text);
    const first = merged.get(key);
    if (first) first.mentions += 1;
    else merged.set(key, { ...entry, mentions: 1 });
  }
  return [...merged.values()];
}

function profileEntriesFor(field) {
  if (!field || typeof field !== 'object' || field.restricted === true) return [];
  const entries = [];
  const manualCleared = field.manual === true && field.state === 'cleared';
  if (field.manual === true) {
    entries.push({
      id: 'manual',
      kind: 'manual',
      badge: '人工',
      value: manualCleared ? '已人工清空' : (field.value || ''),
      at: field.at || null,
      manual: true,
      legacy: false,
      item: null,
    });
  }
  const confirmed = Array.isArray(field.items) ? field.items.filter(item => item && typeof item === 'object' && !item.restricted) : [];
  const candidates = Array.isArray(field.candidates) ? field.candidates.filter(item => item && typeof item === 'object' && !item.restricted) : [];
  const dynamic = [];
  for (const item of confirmed) {
    dynamic.push({
      id: item.id || ('c:' + (item.evidenceId || '') + ':' + (item.value || '')),
      kind: 'confirmed',
      badge: item.decision==='accept' ? '已确认' : 'AI 整理',
      value: item.interpretation || item.value || item.excerpt || '',
      at: item.at || null,
      manual: false,
      legacy: Boolean(item.legacy || field.legacy),
      item,
    });
  }
  for (const item of candidates) {
    dynamic.push({
      id: item.id || ('p:' + (item.evidenceId || '') + ':' + (item.value || '')),
      kind: 'candidate',
      badge: item.tentative ? '待证实' : '待核',
      value: item.interpretation || item.value || item.excerpt || '',
      at: item.at || null,
      manual: false,
      legacy: Boolean(item.legacy),
      item,
    });
  }
  dynamic.sort((a, b) => profileTimeValue(b.at) - profileTimeValue(a.at));
  const merged = profileMergeRepeats(dynamic);
  entries.push(...merged.filter(entry => !profileIsMinor(entry)), ...merged.filter(profileIsMinor));
  if (!entries.length && field.state === 'value' && typeof field.value === 'string' && field.value.trim()) {
    entries.push({
      id: 'value',
      kind: 'confirmed',
      badge: '已确认',
      value: field.value.trim(),
      at: field.at || field.source?.at || null,
      manual: false,
      legacy: Boolean(field.legacy),
      item: field.source || null,
    });
  }
  if (!entries.length && field.withdrawn && typeof field.withdrawn === 'object') {
    entries.push({
      id: field.withdrawn.id || 'withdrawn',
      kind: 'withdrawn',
      badge: '已失效',
      value: field.withdrawn.value || field.withdrawn.excerpt || '已撤回',
      at: field.withdrawn.at || null,
      manual: false,
      legacy: false,
      item: field.withdrawn,
    });
  }
  return entries;
}

function profilePartitionGroups(groups) {
  const source = groups && typeof groups === 'object' ? groups : {};
  const knownKeys = new Set(profileGroupOrder.map(([key]) => key));
  const extraKeys = Object.keys(source).filter(key => !knownKeys.has(key));
  const ordered = [
    ...profileGroupOrder,
    ...extraKeys.map(key => [key, key]),
  ];
  const filledGroups = [];
  const missing = [];
  let totalFilled = 0;
  for (const [groupKey, groupTitle] of ordered) {
    const rawGroup = source[groupKey];
    if (!rawGroup || typeof rawGroup !== 'object') continue;
    const fields = [];
    for (const [fieldKey, rawField] of Object.entries(rawGroup)) {
      const field = rawField && typeof rawField === 'object' ? rawField : {};
      const label = profileFieldLabel(fieldKey, field);
      const portraitKey = profilePortraitKeyFor(fieldKey);
      if (profileFieldIsEmpty(field)) {
        missing.push({ groupKey, groupTitle, key: fieldKey, label, portraitKey });
      } else {
        totalFilled += 1;
        fields.push({
          groupKey,
          groupTitle,
          key: fieldKey,
          label,
          portraitKey,
          restricted: field.restricted === true,
          field,
          entries: field.restricted === true ? [] : profileEntriesFor(field),
        });
      }
    }
    if (fields.length > 0) {
      filledGroups.push({ key: groupKey, title: groupTitle, fields });
    }
  }
  return { groups: filledGroups, missing, totalFilled, totalMissing: missing.length };
}

function profileMissingSummary(missing, maxShown = 4) {
  if (!Array.isArray(missing) || !missing.length) return '';
  const shown = missing.slice(0, maxShown).map(item => item.label);
  return '还缺：' + shown.join('、') + (missing.length > maxShown ? '…' : '');
}

function profileProgressSummary(progress) {
  if (!progress || typeof progress !== 'object') {
    return { organizeText: '', failedText: '', reviewText: '', complete: false };
  }
  const complete = progress.complete === true;
  const total = Number.isFinite(progress.total) ? progress.total : 0;
  const done = Number.isFinite(progress.done) ? progress.done : 0;
  const failed = Number.isFinite(progress.failed) ? progress.failed : 0;
  const review = Number.isFinite(progress.review) ? progress.review : 0;
  // complete 为 false 时严禁出现「已整理完」
  const organizeText = complete
    ? (total > 0 ? '已整理完 ' + done + '/' + total + ' 段' : '已整理完')
    : (total > 0 ? '已整理 ' + done + '/' + total + ' 段' : '正在整理中');
  const failedText = failed > 0 ? failed + ' 段没整理成功' : '';
  const more = Number.isFinite(progress.reviewMore) ? progress.reviewMore : 0;
  const reviewText = more > 0 ? '重点待核 ' + review + ' 条，还有 ' + more + ' 条'
    : review > 0 ? '待核 ' + review + ' 条' : '';
  return { organizeText, failedText, reviewText, complete };
}

function profileFindLabelInGroups(fieldKey, groups) {
  if (groups && typeof groups === 'object') {
    for (const group of Object.values(groups)) {
      if (group && typeof group === 'object' && Object.prototype.hasOwnProperty.call(group, fieldKey)) {
        const label = group[fieldKey]?.label;
        if (typeof label === 'string' && label.trim()) return label.trim();
      }
    }
  }
  return profileFieldFallbackLabels[fieldKey] || fieldKey;
}

function profileChangeList(changes, groups) {
  if (!Array.isArray(changes) || !changes.length) return [];
  const clean = changes.filter(item => item && typeof item === 'object' && !item.restricted && typeof item.field === 'string');
  if (!clean.length) return [];

  const droppedByField = new Map();
  const addedByField = new Map();
  for (let i = 0; i < clean.length; i++) {
    const row = clean[i];
    if (row.manual) continue;
    if (row.before === 'confirmed' && row.after == null) {
      const list = droppedByField.get(row.field) || [];
      list.push(i);
      droppedByField.set(row.field, list);
    } else if ((row.before == null || row.before === 'candidate') && row.after === 'confirmed') {
      const list = addedByField.get(row.field) || [];
      list.push(i);
      addedByField.set(row.field, list);
    }
  }

  const consumed = new Set();
  const result = [];
  for (const [field, dropped] of droppedByField.entries()) {
    const added = addedByField.get(field) || [];
    const pairs = Math.min(dropped.length, added.length);
    for (let p = 0; p < pairs; p++) {
      const oldRow = clean[dropped[p]];
      const newRow = clean[added[p]];
      consumed.add(dropped[p]);
      consumed.add(added[p]);
      const label = profileFindLabelInGroups(field, groups);
      const fromText = oldRow.value ? String(oldRow.value) : '旧值';
      const toText = newRow.value ? String(newRow.value) : '新值';
      result.push({
        key: 'change:' + field + ':' + (newRow.id || added[p]),
        kind: '改口',
        field,
        label,
        text: label + '：' + fromText + ' → ' + toText,
        manual: false,
      });
    }
  }

  for (let i = 0; i < clean.length; i++) {
    if (consumed.has(i)) continue;
    const row = clean[i];
    const label = profileFindLabelInGroups(row.field, groups);
    const val = typeof row.value === 'string' ? row.value.trim() : '';
    if (row.manual) {
      if (row.after === 'cleared') {
        result.push({ key: 'm:' + i + ':' + row.field, kind: '失效', field: row.field, label, text: label + '：人工清空', manual: true });
      } else if (!row.before || row.before === 'unknown' || row.before === 'cleared') {
        result.push({ key: 'm:' + i + ':' + row.field, kind: '新增', field: row.field, label, text: label + '：' + (val || '人工填写') + '（人工）', manual: true });
      } else {
        result.push({ key: 'm:' + i + ':' + row.field, kind: '改口', field: row.field, label, text: label + '：改为 ' + (val || '人工值') + '（人工）', manual: true });
      }
      continue;
    }
    if (row.after == null) {
      result.push({
        key: 'r:' + (row.id || i),
        kind: '失效',
        field: row.field,
        label,
        text: label + '：' + (val || '原依据') + (row.before === 'candidate' ? '（待核取消）' : '（已失效）'),
        manual: false,
      });
    } else if (row.before == null && row.after === 'candidate') {
      result.push({
        key: 'p:' + (row.id || i),
        kind: '新增',
        field: row.field,
        label,
        text: label + '：' + (val || '新线索') + '（待核）',
        manual: false,
      });
    } else if (row.before === 'candidate' && row.after === 'confirmed') {
      result.push({
        key: 'c:' + (row.id || i),
        kind: '确认',
        field: row.field,
        label,
        text: label + '：' + (val || '已确认'),
        manual: false,
      });
    } else {
      result.push({
        key: 'a:' + (row.id || i),
        kind: row.before ? '改口' : '新增',
        field: row.field,
        label,
        text: label + '：' + (val || '已更新'),
        manual: false,
      });
    }
  }
  return result;
}

function profileFindEvidenceById(profile, evidenceId) {
  if (!profile?.groups || !evidenceId) return null;
  const target = String(evidenceId);
  for (const group of Object.values(profile.groups)) {
    if (!group || typeof group !== 'object') continue;
    for (const field of Object.values(group)) {
      if (!field || typeof field !== 'object' || field.restricted) continue;
      for (const list of [field.items, field.candidates, field.withdrawn ? [field.withdrawn] : []]) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (item && String(item.evidenceId) === target) return item;
        }
      }
    }
  }
  return null;
}

function profileResolveEvidence(source, profile = null) {
  if (!source || typeof source !== 'object') return null;
  let item = source;
  // grade.reviewHint 只有 { label, reason, evidenceId }，优先从当前 profile 匹配完整依据信息
  if (!item.origin && !item.location && item.evidenceId && profile) {
    const matched = profileFindEvidenceById(profile, item.evidenceId);
    if (matched) item = matched;
  }
  const evidenceId = item.evidenceId != null ? String(item.evidenceId) : '';
  const loc = item.location && typeof item.location === 'object' ? item.location : {};
  const recMatch = /^recording:(.+):(\d+)$/.exec(evidenceId);
  const origin = item.origin || (loc.recordingId || recMatch ? 'recording' : loc.eventId ? 'note' : loc.messageId ? 'chat' : 'unknown');

  if (origin === 'recording' || origin === 'markdown') {
    const recordingId = loc.recordingId || recMatch?.[1] || (item.sourceId != null ? String(item.sourceId) : '');
    const turnIndex = Number.isInteger(loc.turnIndex) ? loc.turnIndex : (recMatch ? Number(recMatch[2]) : 0);
    if (!recordingId) return null;
    return {
      origin,
      recordingId,
      turnIndex: Math.max(0, turnIndex),
      transcriptVersion: profileValidTranscriptVersion(item.sourceVersion),
      excerpt: item.excerpt || '',
      at: item.at || null,
      evidenceId,
    };
  }
  if (origin === 'chat') {
    const messageId = loc.messageId ?? (evidenceId || item.sourceId);
    if (messageId == null || messageId === '') return null;
    return {
      origin: 'chat',
      messageId: String(messageId),
      excerpt: item.excerpt || '',
      at: item.at || null,
      evidenceId: evidenceId || String(messageId),
    };
  }
  if (origin === 'note') {
    const eventId = loc.eventId ?? (evidenceId || item.sourceId);
    return {
      origin: 'note',
      eventId: eventId != null ? String(eventId) : '',
      excerpt: item.excerpt || '',
      at: item.at || null,
      evidenceId,
    };
  }
  if (evidenceId) {
    return {
      origin: 'unknown',
      evidenceId,
      messageId: evidenceId,
      eventId: evidenceId,
      excerpt: item.excerpt || item.reason || '',
      at: item.at || null,
    };
  }
  return null;
}

// 画像引用的聊天编号可能带截图前缀，旧采集记录则用来源编号；证据接口返回的是入库编号。
function profileMessageMatches(message, id) {
  if (message?.id == null || id == null || id === '') return false;
  const wanted = String(id);
  return String(message.id) === wanted || 'shot-' + message.id === wanted ||
    (message.nativeId != null && String(message.nativeId) === wanted);
}

function profileFindNoteEvent(events, target) {
  if (!Array.isArray(events) || !target) return null;
  const id = target.eventId || target.evidenceId;
  if (id) {
    const exact = events.find(ev => ev && ev.id != null && String(ev.id) === String(id));
    if (exact) return exact;
  }
  const targetTime = Date.parse(target.at);
  const excerpt = typeof target.excerpt === 'string' ? target.excerpt.trim() : '';
  const followEvents = events.filter(ev => ev && ev.type === 'follow' && !ev.revokedAt);
  if (Number.isFinite(targetTime)) {
    const sameTime = followEvents.filter(ev => {
      const evTime = Date.parse(ev.occurredAt || ev.at);
      return Number.isFinite(evTime) && Math.abs(evTime - targetTime) <= 2000;
    });
    if (sameTime.length === 1) return sameTime[0];
    if (sameTime.length > 1 && excerpt) {
      const hit = sameTime.find(ev => {
        const joined = [ev.text, ...(ev.quickTags || [])].filter(Boolean).join('、');
        return joined.includes(excerpt);
      });
      if (hit) return hit;
    }
  }
  if (excerpt) {
    const textHits = followEvents.filter(ev => {
      const joined = [ev.text, ...(ev.quickTags || [])].filter(Boolean).join('、');
      return joined.includes(excerpt);
    });
    if (textHits.length === 1) return textHits[0];
  }
  return null;
}

function profileNextRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

// 为每次待核确认/不对生成唯一 requestId；网络/5xx/超时重试复用同一个 requestId，成功或 409 后清理。
function createProfileReviewTracker(idFactory = profileNextRequestId) {
  const pending = new Map();
  const keyOf = (version, candidateId, decision) => String(version || '') + '|' + String(candidateId || '') + '|' + String(decision || '');
  return {
    requestIdFor(version, candidateId, decision) {
      const key = keyOf(version, candidateId, decision);
      let reqId = pending.get(key);
      if (!reqId) {
        reqId = idFactory();
        pending.set(key, reqId);
      }
      return reqId;
    },
    complete(version, candidateId, decision) {
      pending.delete(keyOf(version, candidateId, decision));
    },
    clearCandidate(candidateId) {
      const token = '|' + String(candidateId || '') + '|';
      for (const key of pending.keys()) {
        if (key.includes(token)) pending.delete(key);
      }
    },
    reset() {
      pending.clear();
    },
  };
}

function profileIsRetryableError(error) {
  if (!error) return false;
  if (error.code === 'NETWORK_ERROR' || error.code === 'REQUEST_TIMEOUT') return true;
  if (!error.status || error.status >= 500) return true;
  return false;
}

// 灰度读取：先 GET /customers/:id/profile；404 时静默回退到旧 6 维 /portrait；5xx/网络错误不回退并暴露可重试错误。
async function loadCustomerProfileWithFallback({ id, request, signal, loadLegacyPortrait = true }) {
  if (!id || signal?.aborted) return { mode: 'aborted' };
  const base = '/customers/' + encodeURIComponent(id);
  try {
    const data = await request(base + '/profile', { signal });
    if (signal?.aborted) return { mode: 'aborted' };
    if (data && typeof data === 'object' && data.groups && typeof data.groups === 'object') {
      if (data.id && String(data.id) !== String(id)) return { mode: 'aborted' };
      return { mode: 'facts', profile: data };
    }
    // 兼容未注册 /profile 路由、对未知路径默认返回空对象或客户对象的旧测试桩
    if (data && typeof data === 'object' && !Array.isArray(data) && (!Object.keys(data).length || (data.customer && !data.groups))) {
      return await loadLegacyFallback();
    }
    return { mode: 'error', error: new Error('画像数据格式异常，请重试。') };
  } catch (error) {
    if (signal?.aborted || error?.code === 'PAGE_LEFT') return { mode: 'aborted' };
    if (error?.status === 404) {
      return await loadLegacyFallback();
    }
    return { mode: 'error', error };
  }

  async function loadLegacyFallback() {
    if (!loadLegacyPortrait) return { mode: 'legacy', portrait: null };
    try {
      const portrait = await request(base + '/portrait', { signal });
      if (signal?.aborted) return { mode: 'aborted' };
      return { mode: 'legacy', portrait: portrait?.fields ? portrait : null };
    } catch (portraitError) {
      if (signal?.aborted || portraitError?.code === 'PAGE_LEFT') return { mode: 'aborted' };
      // 沿用旧行为：/portrait 未启用或降级时静默保留基础页面
      return { mode: 'legacy', portrait: null };
    }
  }
}


// 手机 H5 与企微侧栏共用的四组客户事实画像 DOM 组件（严格使用文本节点，不拼接 HTML）。

function renderGradeReviewHint(reviewHint, onLocate) {
  if (!reviewHint || typeof reviewHint !== 'object') return null;
  const label = typeof reviewHint.label === 'string' && reviewHint.label.trim() ? reviewHint.label.trim() : '建议复核';
  const reason = typeof reviewHint.reason === 'string' ? reviewHint.reason.trim() : '';
  const btn = actionButton('', () => onLocate?.(reviewHint));
  btn.className = 'facts-grade-hint';
  btn.setAttribute('aria-label', label + (reason ? '：' + reason : '') + '，点开看原文');
  btn.append(element('span', label, 'facts-badge warn'));
  if (reason) btn.append(element('span', reason, 'facts-grade-hint-reason'));
  btn.append(element('span', '看原文 ›', 'facts-grade-hint-link'));
  return btn;
}

function renderFactsProfileError(error, onRetry) {
  const card = element('section', undefined, 'detail-card facts-profile facts-profile-error');
  card.setAttribute('aria-label', '客户画像加载失败');
  card.append(element('h2', '客户画像'));
  const msg = element('p', error?.message || '客户画像加载失败，请重试。', 'form-error');
  msg.setAttribute('role', 'alert');
  card.append(msg);
  if (onRetry) {
    const retry = actionButton('重试', onRetry);
    retry.className = 'action primary facts-btn';
    card.append(retry);
  }
  return card;
}

function originalButton(parent,profile,item,request,signal) {
  const panel=element('div',undefined,'facts-ev-quote');
  panel.hidden=true;
  let serial=0, blobUrl;
  const clear=()=>{
    ++serial;
    if(blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl=null;
    panel.replaceChildren();
  };
  signal?.addEventListener('abort',clear,{once:true});
  async function load(offset) {
    clear();
    const ticket=serial;
    panel.textContent='正在读取原文…';
    try {
      const data=await request(profileSourcePath(profile,item,offset),{signal});
      if(signal?.aborted || serial!==ticket) return;
      panel.replaceChildren();
      if(data.before)panel.append(actionButton('前五句',()=>load(offset-5)));
      for(const line of data.rows)panel.append(element(line.hit?'mark':'p',line.speaker+' · '+line.text));
      if(data.after)panel.append(actionButton('后五句',()=>load(offset+5)));
      if(data.audio) {
        const play=actionButton('播放对应录音',async()=>{
          play.disabled=true;
          try {
            const blob=await request.fetchBlob(data.audio.url,{signal,customerId:profile.id,timeoutMs:120000});
            if(signal?.aborted||serial!==ticket||!panel.isConnected)return;
            blobUrl=URL.createObjectURL(blob);
            const audio=element('audio');
            audio.controls=true;
            audio.src=blobUrl+'#t='+data.audio.start+(data.audio.end>data.audio.start?','+data.audio.end:'');
            play.replaceWith(audio);
            await audio.play().catch(()=>{});
          } catch {play.textContent='播放失败，请重试'; play.disabled=false;}
        });
        panel.append(play);
      }
    }catch {if(!signal?.aborted&&serial===ticket)panel.textContent='原文已变更或不可见，请刷新后重试。';}
  }
  parent.append(panel);
  const button=actionButton('看原文',()=>{
    panel.hidden=!panel.hidden;
    button.textContent=panel.hidden?'看原文':'收起原文';
    button.setAttribute('aria-expanded',String(!panel.hidden));
    if(panel.hidden)clear();else void load(0);
  });
  return button;
}

function openFactsEvidenceSheet({ profile, request, fieldView, focusEntry = null, readOnly = false, busy = false, signal, formatTime, onReview, onLocate }) {
  const sheet = chatSheet(fieldView.label + ' · 依据', signal);
  const body = sheet.body;
  body.classList.add('facts-evidence-sheet');
  const list = focusEntry ? [focusEntry, ...fieldView.entries.filter(item => item !== focusEntry)] : fieldView.entries;
  if (!list.length) {
    body.append(element('p', '暂无可查看的依据。', 'list-state'));
    sheet.open();
    return sheet;
  }
  for (const entry of list) {
    const item = entry.item;
    const card = element('article', undefined, 'facts-ev-card');
    const head = element('div', undefined, 'facts-ev-head');
    head.append(element('strong', entry.value || '—'));
    head.append(element('span', entry.badge, 'facts-badge ' + (entry.kind === 'candidate' ? 'warn' : entry.kind === 'manual' ? 'info' : 'ok')));
    if (entry.legacy) head.append(element('span', '旧画像', 'facts-badge muted'));
    card.append(head);

    if (item?.excerpt) {
      card.append(element('blockquote', '“' + item.excerpt + '”', 'facts-ev-quote'));
    } else if (entry.manual) {
      card.append(element('p', '由负责销售人工填写或确认。', 'facts-ev-meta'));
    }

    if (item) {
      const metaParts = [];
      if (item.actor) metaParts.push('说话人：' + item.actor);
      if (item.at) metaParts.push('时间：' + (formatTime ? formatTime(item.at) : item.at));
      if (item.origin) metaParts.push('来源：' + profileOriginLabel(item.origin));
      if (metaParts.length) card.append(element('p', metaParts.join(' · '), 'facts-ev-meta'));
      if (item.questionText) card.append(element('p', '对应提问：' + item.questionText, 'facts-ev-meta'));
      if (item.answerQuote) card.append(element('p', '已答复：' + item.answerQuote, 'facts-ev-meta'));
    }

    const ops = element('div', undefined, 'facts-ev-ops');
    if (item && (item.origin || item.evidenceId || item.location)) {
      const locateBtn = request && item.evidenceId ? originalButton(card,profile,item,request,signal) : actionButton('看原文', () => {
        sheet.close();
        onLocate?.(item);
      });
      locateBtn.className = 'action facts-btn';
      ops.append(locateBtn);
    }
    if (!readOnly && entry.kind === 'candidate' && item?.id && onReview) {
      const acceptBtn = actionButton('确认', () => {
        sheet.close();
        onReview(item, 'accept');
      });
      acceptBtn.className = 'action cobalt-soft facts-btn';
      acceptBtn.disabled = busy;
      const rejectBtn = actionButton('不对', () => {
        sheet.close();
        onReview(item, 'reject');
      });
      rejectBtn.className = 'action quiet facts-btn';
      rejectBtn.disabled = busy;
      ops.append(acceptBtn, rejectBtn);
    }
    if (ops.childNodes.length) card.append(ops);
    body.append(card);
  }
  sheet.open();
  return sheet;
}

function renderFactsProfilePanel({
  profile,
  readOnly = false,
  canEditPortrait = false,
  busy = false,
  notice = null,
  expandedFields = new Set(),
  expandedChanges = false,
  expandedMissing = false,
  onToggleField,
  onToggleChanges,
  onToggleMissing,
  onReview,
  onEditField,
  onRestoreField,
  onAskGap = null,
  onInspectField,
  onLocateEvidence, request, signal,
}) {
  const wrap = element('section', undefined, 'detail-card facts-profile');
  wrap.setAttribute('aria-label', '客户画像');

  const head = element('div', undefined, 'facts-head');
  head.append(element('h2', '客户画像'));
  const prog = profileProgressSummary(profile?.progress);
  const progressBar = element('div', undefined, 'facts-progress-row');
  if (prog.organizeText) {
    progressBar.append(element('span', prog.organizeText, 'facts-badge ' + (prog.complete ? 'ok' : 'info')));
  }
  if (prog.failedText) {
    progressBar.append(element('span', prog.failedText, 'facts-badge danger'));
  }
  if (prog.reviewText) {
    progressBar.append(element('span', prog.reviewText, 'facts-badge warn'));
  }
  if (progressBar.childNodes.length) head.append(progressBar);
  wrap.append(head);

  if (notice?.text) {
    const alert = element('div', undefined, 'facts-notice' + (notice.error ? ' is-error' : ''));
    alert.setAttribute('role', notice.error ? 'alert' : 'status');
    alert.append(element('span', notice.text));
    if (notice.retry) {
      const retryBtn = actionButton('重试', notice.retry);
      retryBtn.className = 'action facts-btn';
      retryBtn.disabled = busy;
      alert.append(retryBtn);
    }
    wrap.append(alert);
  }

  // 顶部一行「这次变了什么」：没有变化时不占位。
  const changes = profileChangeList(profile?.changes, profile?.groups);
  if (changes.length) {
    const changeBox = element('div', undefined, 'facts-changes');
    const cHead = element('div', undefined, 'facts-changes-head');
    cHead.append(element('strong', '这次变了什么'));
    if (changes.length > 3 && onToggleChanges) {
      const toggle = actionButton(expandedChanges ? '收起' : '展开全部 ' + changes.length + ' 条', onToggleChanges);
      toggle.className = 'action quiet facts-btn facts-btn-sm';
      toggle.setAttribute('aria-expanded', String(expandedChanges));
      cHead.append(toggle);
    }
    changeBox.append(cHead);
    const list = element('ul', undefined, 'facts-change-list');
    const shownChanges = expandedChanges ? changes : changes.slice(0, 3);
    for (const item of shownChanges) {
      const li = element('li', undefined, 'facts-change-item');
      const tone = item.kind === '失效' ? 'danger' : item.kind === '改口' ? 'warn' : 'ok';
      li.append(element('span', item.kind, 'facts-badge ' + tone), element('span', item.text, 'facts-change-text'));
      list.append(li);
    }
    changeBox.append(list);
    wrap.append(changeBox);
  }

  const partition = profilePartitionGroups(profile?.groups);
  if (partition.groups.length) {
    const groupsEl = element('div', undefined, 'facts-groups');
    for (const group of partition.groups) {
      const gSection = element('div', undefined, 'facts-group');
      gSection.dataset.group = group.key;
      gSection.append(element('h3', group.title, 'facts-group-title'));
      const fieldsEl = element('div', undefined, 'facts-fields');
      for (const fv of group.fields) {
        const fBox = element('div', undefined, 'facts-field');
        fBox.dataset.field = fv.key;
        const fHead = element('div', undefined, 'facts-field-head');
        fHead.append(element('span', fv.label, 'facts-field-label'));
        if (!fv.restricted && !readOnly && canEditPortrait && fv.portraitKey) {
          const ops = element('div', undefined, 'facts-field-ops');
          if (fv.field.manual && onRestoreField) {
            const rst = actionButton('还原', () => onRestoreField(fv.key, fv.portraitKey, fv.label));
            rst.className = 'action quiet facts-btn facts-btn-sm';
            rst.disabled = busy;
            ops.append(rst);
          }
          if (onEditField) {
            const editBtn = actionButton('改', () => onEditField(fv.key, fv.portraitKey, fv.label, fv.field.value || ''));
            editBtn.className = 'action quiet facts-btn facts-btn-sm';
            editBtn.setAttribute('aria-label', '编辑' + fv.label);
            editBtn.disabled = busy;
            ops.append(editBtn);
          }
          fHead.append(ops);
        }
        fBox.append(fHead);

        if (fv.restricted) {
          fBox.append(element('p', '仅负责人和老板可见', 'facts-restricted'));
          fieldsEl.append(fBox);
          continue;
        }

        const isExpanded = expandedFields.has(fv.key);
        const shown = profileVisibleCount(fv.entries);
        const visible = isExpanded ? fv.entries : fv.entries.slice(0, shown);
        const entryList = element('div', undefined, 'facts-entries');
        for (const entry of visible) {
          const eRow = element('div', undefined, 'facts-entry');
          eRow.dataset.kind = entry.kind;
          const main = element('div', undefined, 'facts-entry-main');
          const badges = element('div', undefined, 'facts-entry-badges');
          const tone = entry.kind === 'candidate' ? 'warn' : entry.kind === 'manual' ? 'info' : entry.kind === 'withdrawn' ? 'danger' : 'ok';
          badges.append(element('span', entry.badge, 'facts-badge ' + tone));
          if (entry.legacy) badges.append(element('span', '旧画像', 'facts-badge muted'));
          if (entry.item?.actor && entry.item.actor !== '客户') {
            badges.append(element('span', entry.item.actor, 'facts-badge muted'));
          }
          if (entry.mentions > 1) badges.append(element('span', '提到 ' + entry.mentions + ' 次', 'facts-badge muted'));
          if (entry.item?.answered === true) {
            badges.append(element('span', '已答复', 'facts-badge info'));
          }
          main.append(badges, element('span', entry.value || '—', 'facts-entry-val'));
          eRow.append(main);

          const eOps = element('div', undefined, 'facts-entry-ops');
          if (entry.item && onInspectField) {
            const inspectBtn = actionButton('看依据', () => onInspectField(fv, entry));
            inspectBtn.className = 'action quiet facts-btn facts-btn-sm';
            inspectBtn.setAttribute('aria-label', '查看' + fv.label + '依据');
            eOps.append(inspectBtn);
          }
          if (entry.item && (entry.item.origin || entry.item.evidenceId || entry.item.location) && onLocateEvidence) {
            const srcBtn = request && entry.item.evidenceId ? originalButton(main,profile,entry.item,request,signal) : actionButton('看原文', () => onLocateEvidence(entry.item));
            srcBtn.className = 'action quiet facts-btn facts-btn-sm';
            eOps.append(srcBtn);
          }
          if (!readOnly && profileCanCorrect(entry.item) && onReview) {
            const apply=correction=>onReview({...entry.item,correction},'correct');
            if(entry.item.options) {
              main.append(element('small',entry.item.question));
              for(const value of entry.item.options)eOps.append(actionButton(value,()=>apply(value)));
            }
            eOps.append(actionButton('修正',async()=>{
              const value=await pagePrompt('修正这条画像，清空可删除',entry.value,{signal,allowEmpty:true,maxLength:240,okLabel:'保存'});
              if(value!==null&&!signal?.aborted)apply(value.trim());
            }));
          }
          if (!readOnly && entry.kind === 'candidate' && !entry.item?.tentative && entry.item?.id && onReview) {
            const okBtn = actionButton('确认', () => onReview(entry.item, 'accept'));
            okBtn.className = 'action cobalt-soft facts-btn facts-btn-sm';
            okBtn.disabled = busy;
            const badBtn = actionButton('不对', () => onReview(entry.item, 'reject'));
            badBtn.className = 'action quiet facts-btn facts-btn-sm';
            badBtn.disabled = busy;
            eOps.append(okBtn, badBtn);
          }
          if (eOps.childNodes.length) eRow.append(eOps);
          entryList.append(eRow);
        }
        fBox.append(entryList);

        if (fv.entries.length > shown && onToggleField) {
          const rest = fv.entries.length - shown;
          const hiddenPending = fv.entries.slice(shown).filter(item => item.kind === 'candidate').length;
          const moreLabel = isExpanded ? '收起' : '展开其余 ' + rest + ' 条' + (hiddenPending ? '（含 ' + hiddenPending + ' 条待核）' : '');
          const moreBtn = actionButton(moreLabel, () => onToggleField(fv.key));
          moreBtn.className = 'action quiet facts-btn facts-more-btn';
          moreBtn.setAttribute('aria-expanded', String(isExpanded));
          fBox.append(moreBtn);
        }
        fieldsEl.append(fBox);
      }
      gSection.append(fieldsEl);
      groupsEl.append(gSection);
    }
    wrap.append(groupsEl);
  }

  // 空字段折叠成一行「还缺：…」
  if (partition.missing.length) {
    const missingBox = element('div', undefined, 'facts-missing');
    const summaryText = profileMissingSummary(partition.missing, 4) + '（' + partition.missing.length + ' 项）';
    const toggle = actionButton(summaryText, () => onToggleMissing?.());
    toggle.className = 'facts-missing-toggle';
    toggle.setAttribute('aria-expanded', String(expandedMissing));
    missingBox.append(toggle);

    if (expandedMissing) {
      const mList = element('div', undefined, 'facts-missing-list');
      for (const item of partition.missing) {
        const chip = element('div', undefined, 'facts-missing-item');
        chip.append(element('span', item.label, 'facts-missing-name'));
        const mOps = element('div', undefined, 'facts-missing-ops');
        if (!readOnly && canEditPortrait && item.portraitKey && onEditField) {
          const fillBtn = actionButton('填写', () => onEditField(item.key, item.portraitKey, item.label, ''));
          fillBtn.className = 'action quiet facts-btn facts-btn-sm';
          fillBtn.disabled = busy;
          mOps.append(fillBtn);
        }
        if (!readOnly && onAskGap) {
          const askBtn = actionButton('问军师', () => onAskGap(item.label));
          askBtn.className = 'action cobalt-soft facts-btn facts-btn-sm';
          askBtn.disabled = busy;
          mOps.append(askBtn);
        }
        if (mOps.childNodes.length) chip.append(mOps);
        mList.append(chip);
      }
      missingBox.append(mList);
    }
    wrap.append(missingBox);
  }

  return wrap;
}


const eventNames = { import: '客户入池', follow: '跟进记录', grade: '评级调整', 'grade-confirmed': '确认等级不变', 'grade-downgrade': '评级自动降级', 'queue-status': '跟进状态变更',
  handoff: '客户转交', assign: '客户分配', stage: '阶段变更', deal: '成交登记', note: '客户备注',
  'purchase-grade': '购买事项评级', 'purchase-fact': '购买信息更新', 'wecom-inherited': '企微客户接替',
  'wecom-transfer-failed': '企微接替失败', 'wecom-removed': '企微好友删除', 'wecom-restored': '企微好友恢复',
  'identity-claim': '客户身份认领', memo: '客户备注', touch: '触达记录',
};

const quickNoteTags = ['已核规模', '挖出痛点', '已约时间', '嫌贵', '需商量'];
const dispositionReasons = Object.freeze({
  wrong_contact: '加错好友',
  non_buyer: '非咨询客户',
  duplicate_intake: '重复进线',
  no_need_now: '暂无需跟进',
});
const portraitFieldSpecs = Object.freeze([
  ['city', '所在城市'],
  ['subject', '经营科目'],
  ['scale', '校区与学员规模'],
  ['needDirection', '核心需求方向'],
  ['blocker', '未转化卡点/顾虑'],
  ['decision', '决策人关系'],
]);

function customerTimeline(events, customer, viewer) {
  const section = element('section', undefined, 'detail-card glass-card');
  section.append(element('h2', '最近动态'));
  if (!events.length) section.append(element('p', '暂无动态', 'list-state'));
  const list = element('ol', undefined, 'timeline');
  for (const event of events.slice(0, 25)) {
    const row = element('li');
    if (event.id != null) row.dataset.noteId = String(event.id);
    if (event.at) row.dataset.noteAt = String(event.at);
    row.append(
      element('small', businessTimestamp(event.at) + ' · ' + timelineActor(event,customer,viewer)),
      element('strong', eventNames[event.type] || (/[\u3400-\u9fff]/.test(event.type) ? event.type : '客户动态')),
      element('p', event.text || '未记录内容')
    );
    list.append(row);
  }
  section.append(list);
  return section;
}

function customerPage({ id, noteDrafts, request, signal: pageSignal, show, back, person, bossViewer = false, coachDrawer, inWecom = false, receptionState }) {
  const scope = new AbortController();
  const signal = scope.signal;
  if (pageSignal.aborted) scope.abort();
  else pageSignal.addEventListener('abort', () => scope.abort(), { once: true });

  let restoreY = Number.isFinite(history.state?.detailScrollY) ? history.state.detailScrollY : null;
  const restoreTab = history.state?.detailTab || (history.state?.detailEvidencePages > 0 ? 'evidence' : '');
  if (restoreY !== null) {
    const { detailScrollY, detailEvidencePages, detailTab, ...rest } = history.state;
    history.replaceState(Object.keys(rest).length ? rest : null, '');
  }
  const evidence = createEvidenceList(request, id, signal);
  let activeTab = ['evidence', 'recordings', 'activity'].includes(restoreTab) ? restoreTab : 'evidence';
  const channel = element('div', undefined, 'chat-feed');
  const attachmentsTab = actionButton('附件', () => displayTab('recordings'));
  const chain = actionButton('查看跟进计划', () => openView('profile'));
  chain.className = 'chat-chain';
  const rail = chatSheet('画像与计划', signal, true);
  if (bossViewer) rail.dialog.classList.add('chat-boss-rail');
  const profile = element('div', undefined, 'chat-profile-stack');
  const work = element('div', undefined, 'chat-business');
  const notes = element('div', undefined, 'chat-work-tools');
  const agenda = bossViewer ? null : mobileAgenda(request, signal);
  let composer, planData, coaching, profilePlan, tabBar, metaLine, gradeHintSlot;
  let focusId = new URLSearchParams(location.search).get('plan');
  let selectedEvidence, pendingSuggestion, submitScreenshot, titleLabel, updateCoach, focusCoach, askCoachQuestion, pendingGapQuestion;
  let autoSuggest = true;
  let tagSuggestions = null;
  let tagSuggestionsLoaded = false;
  let portraitData = null;
  let profileMode = 'loading';
  let factsProfile = null;
  let profileError = null;
  let profileStarted = false;
  let profileTicket = 0;
  let portraitBusy = false;
  let profileNotice = null;
  let dealsState = { status: 'idle', data: null, error: '' };
  let dealsTicket = 0;
  let dispositionBusy = false;
  const expandedFields = new Set();
  let expandedChanges = false;
  let expandedMissing = false;
  const reviewTracker = createProfileReviewTracker();
  signal.addEventListener('abort', () => reviewTracker.reset(), { once: true });

  async function loadProfile(force = false) {
    if (profileStarted && !force) return;
    profileStarted = true;
    const ticket = ++profileTicket;
    if (force && profileMode === 'error') {
      profileMode = 'loading';
      profileError = null;
      if (model.detail) renderPlan();
    }
    const res = await loadCustomerProfileWithFallback({ id, request, signal, loadLegacyPortrait: true });
    if (signal.aborted || ticket !== profileTicket || res.mode === 'aborted') return;
    if (res.mode === 'facts') {
      profileMode = 'facts';
      factsProfile = res.profile;
      portraitData = null;
      profileError = null;
    } else if (res.mode === 'legacy') {
      profileMode = 'legacy';
      factsProfile = null;
      portraitData = res.portrait;
      profileError = null;
    } else {
      profileMode = 'error';
      factsProfile = null;
      portraitData = null;
      profileError = res.error;
    }
    if (model.detail) draw();
  }

  async function mutatePortrait(changes, msg) {
    const version = profileMode === 'facts' ? factsProfile?.version : portraitData?.version;
    if (!version || portraitBusy || !canWriteCustomer() || !may('portrait')) return;
    portraitBusy = true;
    profileNotice = null;
    if (profileMode === 'facts') renderPlan();
    try {
      const updated = await request('/customers/' + encodeURIComponent(id) + '/portrait', {
        method: 'POST', json: { version, changes }, signal,
      });
      if (signal.aborted) return;
      if (profileMode === 'facts') {
        toast(msg);
        await loadProfile(true);
      } else {
        portraitData = updated;
        toast(msg);
        draw();
      }
      void plans.refresh();
      updateCoach?.();
    } catch (error) {
      if (signal.aborted) return;
      if (error?.status === 409) {
        profileNotice = { error: true, text: '画像刚被更新，已自动刷新，请核对后再保存。' };
        await loadProfile(true);
        toast('画像已更新，请核对后重试');
      } else {
        profileNotice = { error: true, text: error?.message || '画像保存失败' };
        toast(error?.message || '画像保存失败');
        if (profileMode === 'facts') renderPlan();
      }
    } finally {
      if (!signal.aborted) {
        portraitBusy = false;
        if (profileMode === 'facts' && model.detail) renderPlan();
      }
    }
  }

  async function submitFactsReview(item, decision) {
    if (!factsProfile?.version || !item?.id || portraitBusy || profileIsReadOnly({ detail: model.detail, profile: factsProfile, bossViewer })) return;
    const version = factsProfile.version;
    const requestId = reviewTracker.requestIdFor(version, item.id, decision);
    const ticket = ++profileTicket;
    portraitBusy = true;
    profileNotice = null;
    renderPlan();
    try {
      const updated = await request('/customers/' + encodeURIComponent(id) + '/profile/review', {
        method: 'POST',
        json: { version, id: item.id, decision, requestId, ...(decision==='correct' && {value:item.correction}) },
        signal,
      });
      if (signal.aborted || ticket !== profileTicket) return;
      if (updated?.id && String(updated.id) !== String(id)) return;
      reviewTracker.complete(version, item.id, decision);
      factsProfile = updated;
      profileMode = 'facts';
      profileNotice = null;
      toast(decision==='correct' ? '画像已修正' : decision === 'accept' ? '已确认该条事实' : '已标记为不对');
      draw();
      void plans.refresh();
      updateCoach?.();
    } catch (error) {
      if (signal.aborted || ticket !== profileTicket) return;
      if (error?.status === 409) {
        reviewTracker.complete(version, item.id, decision);
        profileNotice = { error: true, text: '画像刚有变化，已刷新，请重新核对。' };
        toast('画像刚有变化，已刷新，请重新核对');
        await loadProfile(true);
      } else if (error?.status === 403 || error?.code === 'READ_ONLY') {
        reviewTracker.reset();
        profileNotice = { error: true, text: error?.message || '当前为只读模式，无法操作。' };
        toast(profileNotice.text);
        void refreshDetail();
        await loadProfile(true);
      } else if (profileIsRetryableError(error)) {
        // 网络/5xx 重试保留同一个 requestId
        profileNotice = {
          error: true,
          text: (error?.message || '网络异常，提交未确认') + '，可重试。',
          retry: () => void submitFactsReview(item, decision),
        };
        toast(error?.message || '提交失败，请重试');
        renderPlan();
      } else {
        reviewTracker.complete(version, item.id, decision);
        profileNotice = { error: true, text: error?.message || '操作失败，请稍后重试。' };
        toast(profileNotice.text);
        renderPlan();
      }
    } finally {
      if (!signal.aborted) {
        portraitBusy = false;
        if (model.detail) renderPlan();
      }
    }
  }

  function openPortraitEditor(key, label, currentVal) {
    const dialog = element('dialog', undefined, 'customer-editor');
    dialog.setAttribute('aria-label', '编辑' + label);
    const form = element('form');
    const input = element('input');
    input.type = 'text';
    input.maxLength = 60;
    input.value = currentVal || '';
    input.placeholder = '输入 1–60 字内容（如需还原请点恢复 AI）';
    input.required = true;
    const fld = element('label', label);
    fld.append(input);
    const cancel = actionButton('取消', () => dialog.close());
    const saveBtn = element('button', '保存', 'action primary');
    saveBtn.type = 'submit';
    const ops = element('div', undefined, 'editor-actions');
    ops.append(cancel, saveBtn);
    form.append(element('h2', '编辑 · ' + label), fld, ops);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const cleaned = input.value.trim();
      if (!cleaned) {
        toast('请输入 1–60 字内容；如需还原请点「恢复 AI 提取」');
        input.focus();
        return;
      }
      dialog.close();
      await mutatePortrait({ [key]: { value: cleaned } }, label + '已保存');
    });
    dialog.append(form);
    document.body.append(dialog);
    const close = () => dialog.close();
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); }, { once: true });
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    input.focus();
  }

  async function loadTagSuggestions() {
    if (tagSuggestionsLoaded) return;
    tagSuggestionsLoaded = true;
    try {
      const data = await request('/tags/suggestions', { signal });
      if (!signal.aborted && data) {
        tagSuggestions = data;
        if (model.detail) draw();
      }
    } catch { /* 接口未就绪或无权限时仅本地编辑 */ }
  }

  async function loadEvidence() {
    const older = evidence.state.loaded;
    const height = channel.scrollHeight, y = channel.scrollTop;
    const pending = evidence.load();
    if (!older) renderEvidencePane();
    try {
      await pending;
      if (signal.aborted) return;
      renderEvidencePane();
      if (older) channel.scrollTop = y + channel.scrollHeight - height;
      else if (!selectedEvidence) channel.scrollTop = channel.scrollHeight;
    } catch (error) {
      if (signal.aborted || error.code === 'PAGE_LEFT') return;
      if (customerErrorAction(error) === 'missing') return failure(error);
      renderEvidencePane(error);
    }
  }

  const activeBlobUrls = new Set();
  signal.addEventListener('abort', () => {
    for (const url of activeBlobUrls) {
      try { URL.revokeObjectURL(url); } catch {}
    }
    activeBlobUrls.clear();
  }, { once: true });

  async function openImageLightbox(imageUrl) {
    if (!request.fetchBlob) return toast('当前环境不支持预览原图');
    const dialog = element('dialog', undefined, 'decision-sheet media-lightbox');
    dialog.setAttribute('aria-label', '查看聊天截图原图');
    const head = element('div', undefined, 'sheet-head');
    head.append(element('h2', '截图原图'));
    const closeBtn = element('button', undefined, 'sheet-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.append(iconSvg('x', 13));
    head.append(closeBtn);
    const body = element('div', undefined, 'lightbox-body');
    body.append(element('p', '正在加载加密原图…', 'list-state'));
    dialog.append(head, body);

    let objUrl = null;
    const cleanup = () => {
      if (objUrl) {
        try { URL.revokeObjectURL(objUrl); } catch {}
        activeBlobUrls.delete(objUrl);
        objUrl = null;
      }
      signal.removeEventListener('abort', close);
      dialog.remove();
    };
    const close = () => { if (dialog.open) dialog.close(); };
    closeBtn.addEventListener('click', close);
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('close', cleanup, { once: true });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');

    try {
      const blob = await request.fetchBlob(imageUrl, { signal, customerId:id });
      if (signal.aborted || !dialog.isConnected) return;
      objUrl = URL.createObjectURL(blob);
      activeBlobUrls.add(objUrl);
      const img = element('img', undefined, 'lightbox-img');
      img.alt = '聊天截图原图';
      img.src = objUrl;
      body.replaceChildren(img);
    } catch (err) {
      if (signal.aborted || !dialog.isConnected) return;
      const msg = err?.code === 'MEDIA_EXPIRED' ? '原图已过 30 天留存期，保留聊天文字记录。'
        : err?.code === 'MEDIA_LINK_INVALID' ? '原图链接已过期，请刷新聊天记录后重开。'
          : err?.message || '原图加载失败';
      body.replaceChildren(element('p', msg, 'coverage warn'));
    }
  }

  function displayTab(key) {
    if (key === activeTab) return;
    activeTab = key;
    ensureChatLoaded();
    for (const button of tabBar.querySelectorAll('[data-tab]')) button.setAttribute('aria-selected', String(button.dataset.tab === key));
    renderEvidencePane();
    channel.scrollTop = key === 'evidence' ? channel.scrollHeight : 0;
  }

  function ensureChatLoaded() {
    if (activeTab !== 'activity' && !evidence.state.loaded && !evidence.state.loading) void loadEvidence();
  }

  function renderEvidencePane(error) {
    if (!model.detail || signal.aborted) return;
    for (const node of channel.querySelectorAll('audio')) {
      node.pause();
      URL.revokeObjectURL(node.src);
      activeBlobUrls.delete(node.src);
    }
    const state = evidence.state;
    const count = chatFiles(state).length;
    attachmentsTab.textContent = '附件' + (count ? ' ' + count : '');
    if (activeTab === 'activity') {
      channel.replaceChildren(customerTimeline(model.detail.customer.events || [],model.detail.customer,person));
      return;
    }
    const parts = [];
    const pending=(state.positions||[]).filter(slot=>['pending','later','failed'].includes(slot.status));
    if(activeTab==='evidence' && pending.length && canWriteCustomer() && may('uploadRecording')) {
      parts.push(actionButton('通话 '+state.positions.length+' 次 · 待处理 '+pending.length+' 次',()=>
        callPendingList({request,customerId:id,signal,onSelect:slot=>void openPendingCall(slot,request,signal,()=>afterMedia({}))})));
    }
    if (state.nextCursor && !error) parts.push(actionButton('更早的记录', () => loadEvidence()));
    const list = renderChatTimeline(state, {
      files: activeTab === 'recordings', request, signal, image: openImageLightbox, urls: activeBlobUrls,
      serverNow: planData?.serverNow, onTranscript:showTranscript,
      canPosition:canWriteCustomer() && may('uploadRecording'),onCallSaved:()=>afterMedia({}),
      customer: model.detail.customer, error,
    });
    parts.push(list);
    if (error) parts.push(element('p', error.message, 'coverage danger'), actionButton('重试', () => loadEvidence()));
    channel.replaceChildren(...parts);
  }

  const model = createCustomerDetail(request, id, signal);
  const plans = customerFollowups({
    request, id, signal, focusId, drawer: true, onSource: locateSource,
    onSnapshot(data) {
      const old = planData;
      planData = data;
      updateCoach?.();
      renderPlan();
      if (old && old.mediaRevision !== data.mediaRevision) {
        selectedEvidence = null;
        evidence.reset();
        ensureChatLoaded();
      }
      if (!busy && model.detail && data.customerVersion > model.detail.version) void refreshDetail(true);
      if (focusId) { focusId = null; openView('profile'); }
    },
    onChanged() { agenda?.refresh(); },
    onAccessLost() {
      if (signal.aborted) return;
      noteDrafts?.delete(id);
      scope.abort();
      show(emptyState('客户权限已变化', '请回列表重新打开客户。'), listButton());
    },
  });
  let busy = false;
  let registered;
  const listButton = () => pageBack('回客户列表', back);

  function failure(error) {
    if (signal.aborted) return;
    const missing = customerErrorAction(error) === 'missing';
    if (missing) { noteDrafts?.delete(id); scope.abort(); }
    const state = missing ? emptyState('客户不存在或无权查看') : emptyState('客户详情加载失败', error.message);
    state.prepend(listButton());
    if (missing) show(state);
    else show(state, actionButton('重试', readDetail));
  }

  async function readDetail() {
    show(loading('正在加载客户详情…'));
    try {
      await model.load();
      if (!signal.aborted) draw();
    } catch (error) { failure(error); }
  }

  async function loadDeals(force = false) {
    if (!force && (dealsState.status === 'loading' || dealsState.status === 'ready')) return;
    const ticket = ++dealsTicket;
    dealsState = { status: 'loading', data: dealsState.data, error: '' };
    if (model.detail) draw();
    try {
      const data = await request('/customers/' + encodeURIComponent(id) + '/deals', { signal });
      if (signal.aborted || ticket !== dealsTicket) return;
      dealsState = { status: 'ready', data, error: '' };
    } catch (error) {
      if (signal.aborted || ticket !== dealsTicket) return;
      dealsState = { status: 'error', data: null, error: error?.message || '成交记录读取失败' };
    }
    if (!signal.aborted && model.detail) draw();
  }

  function openRevokeDealDialog(deal) {
    if (busy || !canWriteCustomer()) return;
    const dialog = element('dialog', undefined, 'customer-editor');
    dialog.setAttribute('aria-label', '撤销成交');
    const form = element('form');
    const reason = element('textarea');
    reason.rows = 3;
    reason.maxLength = 200;
    reason.required = true;
    reason.placeholder = '请说明撤销原因（如退款、登记错误等）';
    const fld = element('label', '撤销原因（必填）');
    fld.append(reason);
    const alertNode = element('p', '', 'form-error');
    alertNode.setAttribute('role', 'alert');
    const cancel = actionButton('取消', () => dialog.close());
    const confirmBtn = element('button', '确认撤销', 'action primary');
    confirmBtn.type = 'submit';
    const ops = element('div', undefined, 'editor-actions');
    ops.append(cancel, confirmBtn);
    form.append(element('h2', '撤销成交 · ¥' + Number(deal.amount || 0).toLocaleString('zh-CN')), fld, alertNode, ops);
    dialog.append(form);
    const close = () => { if (dialog.open) dialog.close(); };
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); }, { once: true });
    const requestId = crypto.randomUUID();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const text = reason.value.trim();
      if (!text) { alertNode.textContent = '请填写撤销原因。'; return; }
      alertNode.textContent = '';
      confirmBtn.disabled = cancel.disabled = true;
      try {
        await request('/customers/' + encodeURIComponent(id) + '/deals/revoke', {
          method: 'POST',
          json: { version: dealsState.data?.version ?? model.detail.version, requestId, dealId: deal.id, reason: text },
          signal,
        });
        if (signal.aborted) return;
        close();
        toast('成交已撤销');
        await model.load().catch(() => undefined);
        await loadDeals(true);
      } catch (error) {
        if (!signal.aborted) alertNode.textContent = error?.message || '撤销失败，请刷新重试';
      } finally {
        if (dialog.open) confirmBtn.disabled = cancel.disabled = false;
      }
    });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    reason.focus();
  }

  async function resumeDisposition(customer) {
    if (dispositionBusy || !canWriteCustomer()) return;
    const expectedVersion = Number.isSafeInteger(customer.dispositionVersion)
      ? customer.dispositionVersion
      : customer.disposition?.version;
    dispositionBusy = true;
    draw();
    try {
      await request('/customers/' + encodeURIComponent(id) + '/disposition', {
        method: 'POST',
        json: { action: 'resume', expectedVersion, idempotencyKey: crypto.randomUUID() },
        signal,
      });
      if (signal.aborted) return;
      toast('已撤销本次无需上传');
      await model.load().catch(() => undefined);
    } catch (error) {
      if (!signal.aborted) toast(error?.message || '操作失败，请刷新核对');
    } finally {
      dispositionBusy = false;
      if (!signal.aborted && model.detail) draw();
    }
  }

  function openDispositionDialog(customer) {
    if (dispositionBusy || !canWriteCustomer() || !Number.isSafeInteger(customer.dispositionVersion)) return;
    const dialog = element('dialog', undefined, 'customer-editor');
    dialog.setAttribute('aria-label', '标记本次无需上传');
    const form = element('form');
    const reasonSelect = choiceSelect(dispositionReasons, customer.disposition?.reasonCode || 'wrong_contact');
    const reasonFld = element('label', '原因');
    reasonFld.append(reasonSelect);
    const note = element('textarea');
    note.rows = 3;
    note.maxLength = 500;
    note.value = customer.disposition?.note || '';
    note.placeholder = '补充说明（选填，最多 500 字）';
    const noteFld = element('label', '备注（选填）');
    noteFld.append(note);
    const alertNode = element('p', '', 'form-error');
    alertNode.setAttribute('role', 'alert');
    const cancel = actionButton('取消', () => dialog.close());
    const saveBtn = element('button', '确认标记', 'action primary');
    saveBtn.type = 'submit';
    const ops = element('div', undefined, 'editor-actions');
    ops.append(cancel, saveBtn);
    form.append(element('h2', '标记本次无需上传'), reasonFld, noteFld, alertNode, ops);
    dialog.append(form);
    const close = () => { if (dialog.open) dialog.close(); };
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); }, { once: true });
    const idempotencyKey = crypto.randomUUID();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      alertNode.textContent = '';
      saveBtn.disabled = cancel.disabled = true;
      try {
        await request('/customers/' + encodeURIComponent(id) + '/disposition', {
          method: 'POST',
          json: {
            action: 'waive',
            reasonCode: reasonSelect.value,
            note: note.value.trim(),
            expectedVersion: customer.dispositionVersion,
            idempotencyKey,
          },
          signal,
        });
        if (signal.aborted) return;
        close();
        toast('已标记本次无需上传');
        await model.load().catch(() => undefined);
        if (!signal.aborted) draw();
      } catch (error) {
        if (!signal.aborted) alertNode.textContent = error?.message || '标记失败，请重试';
      } finally {
        if (dialog.open) saveBtn.disabled = cancel.disabled = false;
      }
    });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  function edit(type, suggestion) {
    if (busy) return;
    let dealSaved = false;
    customerEditor({
      type,
      card: model.detail.customer,
      signal,
      suggestion,
      async save(data, close) {
        if (data.openDeal) { close(); edit('deal'); return; }
        await submit(async () => {
          if (type === 'wake') return decide(suggestion, 'accept', data);
          if (type !== 'deal') return model.write('crm', data);
          const receipt = await model.write('deals', suggestion ? { ...data, suggestionSignature: suggestion.signature } : data);
          dealSaved = true;
          dealsState = { status: 'idle', data: null, error: '' };
          if (suggestion && !signal.aborted) {
            registered = { signature: suggestion.signature, dealId: receipt.deal.id };
            if (receipt.suggestionResolved === undefined && receipt.customer?.aiPendingSuggestion?.signature === suggestion.signature) {
              await decide(suggestion, 'accept', { dealId: receipt.deal.id });
            }
          }
        }, close, type === 'deal' ? '成交已登记' : '已保存', true, () => dealSaved);
      },
    });
  }

  function decide(suggestion, decision, fields = {}) {
    return model.write('crm/suggestion', { signature: suggestion.signature, decision, ...fields });
  }

  async function submit(task, close, success, inForm = false, isDealSaved = () => false) {
    if (busy) return;
    busy = true;
    let showCustomer = true;
    draw();
    try {
      await task();
      if (signal.aborted) return;
      close?.();
      draw();
      toast(success);
      try { await model.load(); }
      catch (error) {
        if (customerErrorAction(error) === 'missing') { showCustomer = false; failure(error); return; }
        if (!signal.aborted) toast(success + '，最近动态暂未刷新。');
      }
    } catch (error) {
      if (signal.aborted) return;
      const action = customerErrorAction(error);
      const dealSaved = isDealSaved();
      if (!model.detail || action === 'missing') {
        showCustomer = false;
        close?.();
        failure(error);
        if (dealSaved) toast('成交已登记，请勿重复登记。');
        return;
      }
      const message = error.code === 'VERSION_CONFLICT' ? '客户已被更新，已刷新' : error.message;
      if (dealSaved || action === 'refreshDetail') close?.();
      else if (inForm) throw error;
      toast((dealSaved ? '成交已登记。' : '') + message);
    } finally {
      busy = false;
      if (!signal.aborted && showCustomer && model.detail) draw();
    }
  }

  function openQuickNote() {
    if (busy) return;
    const dialog = element('dialog', undefined, 'decision-sheet');
    dialog.dataset.tone = 'cyan';
    dialog.setAttribute('aria-label', '30秒跟进速记');

    const head = element('div', undefined, 'sheet-head');
    const titleWrap = element('div', undefined, 'sheet-title-wrap');
    const badge = element('span', '30秒速记', 'status-badge');
    badge.dataset.tone = 'cyan';
    titleWrap.append(badge, element('h2', '记一条跟进'));
    const closeIcon = element('button', undefined, 'sheet-close');
    closeIcon.type = 'button';
    closeIcon.setAttribute('aria-label', '关闭');
    closeIcon.append(iconSvg('x', 13));
    head.append(titleWrap, closeIcon);

    const form = element('form');
    const textWrap = element('label', '本次沟通要点（记入已首联与跟进动态，不触发 SABC 升级）');
    const textarea = element('textarea');
    textarea.maxLength = 2000;
    textarea.rows = 4;
    textarea.placeholder = '例如：刚通完电话，校长关注师资和收费，下周三发对比方案（也可仅点选下方标签）…';
    textWrap.append(textarea);

    const selectedTags = new Set();
    const chipBox = element('div', undefined, 'tag-suggest-chips');
    for (const label of quickNoteTags) {
      const chip = element('button', label, 'tag-suggest-chip');
      chip.type = 'button';
      chip.setAttribute('aria-pressed', 'false');
      chip.addEventListener('click', () => {
        if (selectedTags.has(label)) selectedTags.delete(label);
        else selectedTags.add(label);
        const active = selectedTags.has(label);
        chip.setAttribute('aria-pressed', String(active));
        chip.classList.toggle('is-product', active);
      });
      chipBox.append(chip);
    }

    const callAction = model.detail.capabilities?.quickNoteAction === 1 && !planRestriction(model.detail.customer)
      ? choiceSelect({ attempt: '未接通 · 保留原约定', connected: '已接通 · 记录通话' }, '', '普通速记') : null;
    let pendingNote;
    const followWrap = element('label', '下次跟进日（选填）');
    const followInput = element('input');
    followInput.type = 'date';
    followWrap.append(followInput, quickDateChips({ input: followInput }));

    const alertNode = element('p', '', 'form-error');
    alertNode.setAttribute('role', 'alert');

    const actions = element('div', undefined, 'sheet-actions');
    const cancelBtn = actionButton('取消', () => dialog.close());
    cancelBtn.classList.add('sheet-btn-muted');
    const submitBtn = element('button', '保存跟进 →', 'action primary sheet-btn-primary');
    submitBtn.type = 'submit';
    actions.append(cancelBtn, submitBtn);

    if (callAction) {
      callAction.setAttribute('aria-label','通话结果');
      callAction.addEventListener('change', () => { followWrap.hidden = callAction.value === 'attempt'; });
    }
    form.append(textWrap, chipBox, ...(callAction ? [callAction] : []), followWrap, alertNode, actions);
    dialog.append(head, form);

    const close = () => { if (dialog.open) dialog.close(); };
    closeIcon.addEventListener('click', () => { if (!submitBtn.disabled) close(); });
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('cancel', event => { if (submitBtn.disabled) event.preventDefault(); });
    dialog.addEventListener('close', () => { signal.removeEventListener('abort', close); dialog.remove(); }, { once: true });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submitBtn.disabled) return;
      const text = textarea.value.trim();
      if (!text && !selectedTags.size && !callAction?.value) {
        alertNode.textContent = '请填写沟通要点或至少选择一个快捷标签';
        return;
      }
      alertNode.textContent = '';
      submitBtn.disabled = cancelBtn.disabled = closeIcon.disabled = true;
      try {
        const payload = { version: model.detail.version, text, source: 'note' };
        if (selectedTags.size) payload.quickTags = [...selectedTags];
        if (followInput.value && callAction?.value !== 'attempt') payload.nextFollowAt = followInput.value;
        if (model.detail.capabilities?.quickNoteAction === 1) {
          payload.action = callAction?.value || 'note';
          const key = JSON.stringify(payload);
          if (pendingNote?.key !== key) pendingNote = { key, value: crypto.randomUUID() };
          payload.idempotencyKey = pendingNote.value;
        }
        await request('/customers/' + encodeURIComponent(id) + '/quick-note', { method: 'POST', json: payload, signal });
        if (signal.aborted) return;
        close();
        toast('已记入跟进动态');
        await model.load().catch(() => undefined);
        if (!signal.aborted) draw();
      } catch (error) {
        if (!signal.aborted) alertNode.textContent = error?.message || '保存失败，请重试';
      } finally {
        if (dialog.open) submitBtn.disabled = cancelBtn.disabled = closeIcon.disabled = false;
      }
    });

    document.body.append(dialog);
    dialog.showModal();
    textarea.focus();
  }

  function suggestionCard(suggestion, isReadOnly) {
    const box = element('section', undefined, 'detail-card suggestion-card');
    const title = element('h2', undefined, 'card-heading');
    const badge = element('span', 'AI 建议', 'ai-label');
    title.append(badge, element('span', suggestion.type === 'grade' ? '建议改为 ' + suggestion.grade + ' 级' : stageLabels[suggestion.type] || '待确认'));
    box.append(title);
    if (suggestion.reason || !suggestion.quote) box.append(element('p', endReasons[suggestion.reason] || suggestion.reason || '暂无判断依据'));
    if (suggestion.quote) {
      const quoteWell = element('div', undefined, 'glass-well');
      quoteWell.append(element('blockquote', '“' + suggestion.quote + '”'));
      box.append(quoteWell);
    }
    if (suggestion.wakeAt) box.append(element('p', '建议唤醒日 · ' + suggestion.wakeAt));
    if (!isReadOnly) {
      const accept = actionButton('采纳', () => {
        if (suggestion.type === 'sleeping') return edit('wake', suggestion);
        if (suggestion.type === 'won' && registered?.signature !== suggestion.signature) return edit('deal', suggestion);
        const fields = suggestion.type === 'won' ? { dealId: registered.dealId } : {};
        submit(() => decide(suggestion, 'accept', fields), null, '已采纳');
      });
      const dismiss = actionButton('忽略', () => submit(() => decide(suggestion, 'dismiss'), null, '已忽略'));
      accept.classList.add('cobalt-soft');
      dismiss.classList.add('quiet');
      accept.disabled = dismiss.disabled = busy || !suggestion.signature;
      if (!suggestion.signature) box.append(element('p', '建议缺少签名，暂时无法确认。'));
      const actions = element('div', undefined, 'inline-actions');
      actions.append(accept, dismiss);
      box.append(actions);
    }
    return box;
  }

  function editButton(type, label, isReadOnly) {
    const button = actionButton(label, () => edit(type));
    button.disabled = busy || isReadOnly || (type === 'plan' && Boolean(planRestriction(model.detail.customer)));
    if (label === '改') button.setAttribute('aria-label', '修改' + ({ stage: '阶段', plan: '跟进计划', grade: '评级', tags: '标签' })[type]);
    if (type === 'deal') button.classList.add('primary');
    return button;
  }

  function statusCard(card, isReadOnly) {
    const section = element('section', undefined, 'detail-card glass-card');
    const rows = element('dl');
    const bucket = card.actionBucket;
    const mod = type => isReadOnly ? null : editButton(type, '改', false);
    const reviewHint = factsProfile?.grade?.reviewHint || card.grade?.reviewHint || null;
    rows.append(
      detailRow('阶段', stageLabels[card.stage], mod('stage')),
      detailRow('评级', (gradeLabels[card.grade.grade] || '待评估') + (card.grade.decayed ? ' · 已降级' : ''), mod('grade')),
      ...(reviewHint ? [detailRow('评级复核提示', '', renderGradeReviewHint(reviewHint, locateFactsEvidence))] : []),
      detailRow('待办分组', bucketLabels[bucket.bucket]),
      detailRow('分组原因', bucketReasons[bucket.reason] || bucket.reason),
      card.stage === 'sleeping'
        ? detailRow('唤醒日', detailFieldText('wakeAt', card.wakeAt))
        : detailRow('原跟进日期', card.nextFollowAt ? detailFieldText('nextFollowAt', card.nextFollowAt) : '—'),
      detailRow('原跟进事项', card.nextStep ? detailFieldText('nextStep', card.nextStep) : '—', mod('plan'))
    );
    if (!isReadOnly && !card.terminalType && /^[SABC]$/.test(card.grade.grade)) {
      const confirm = actionButton('确认等级不变', () => submit(() => model.write('crm/confirm-grade', {}), null, '已确认等级'));
      confirm.disabled = busy;
      rows.append(detailRow('等级复核', card.grade.decayed || '', confirm));
    }
    if (card.terminalReason) {
      rows.append(detailRow('结案原因', endReasons[card.terminalReason]
        || ({ legacy_closed: '旧系统已结束（原因未记录）', pc_closed: '在旧版工作台手动结束（未选原因）' })[card.terminalReason] || card.terminalReason));
    }
    if (card.contactRestricted) rows.append(detailRow('联系许可', '限制联系'));
    section.append(element('h2', '客户状态'), rows);
    return section;
  }

  function portraitCard(isReadOnly) {
    if (!portraitData?.fields) return null;
    const wrap = element('section', undefined, 'detail-card');
    wrap.setAttribute('aria-label', '6 维客户画像');
    const filled = portraitFieldSpecs.filter(([k]) => Boolean(portraitData.fields[k]?.value)).length;
    const pHead = element('div', undefined, 'card-heading');
    pHead.append(element('h2', '6 维客户画像'), element('span', 'AI 已提取 ' + filled + '/6', 'status-badge ' + (filled >= 4 ? 'ok' : 'info')));
    wrap.append(pHead);
    if (portraitData.summary) wrap.append(element('p', portraitData.summary, 'detail-meta'));
    const grid = element('div', undefined, 'portrait-grid');
    for (const [key, fallbackLabel] of portraitFieldSpecs) {
      const f = portraitData.fields[key] || {};
      const label = f.label || fallbackLabel;
      const cell = element('div', undefined, 'portrait-cell');
      const head = element('div', undefined, 'portrait-cell-head');
      const lbl = element('span', undefined, 'card-heading');
      lbl.append(element('span', label));
      if (f.value) lbl.append(element('span', f.manual ? '手动' : 'AI', 'status-badge ' + (f.manual ? '' : 'info')));
      head.append(lbl);
      if (!isReadOnly) {
        const ops = element('span', undefined, 'inline-actions');
        if (f.manual) {
          const rst = actionButton('还原', () => void mutatePortrait({ [key]: { restore: true } }, '已恢复 AI 提取'));
          rst.classList.add('quiet', 'inline-mini-btn');
          ops.append(rst);
        }
        const ed = actionButton('改', () => openPortraitEditor(key, label, f.value || ''));
        ed.classList.add('quiet', 'inline-mini-btn');
        ops.append(ed);
        head.append(ops);
      }
      cell.append(head);
      cell.append(element('div', f.value || '待沟通明确', 'portrait-val' + (f.value ? '' : ' empty')));
      if (f.quote) cell.append(element('div', '“' + f.quote + '”', 'portrait-quote'));
      const cands = Array.isArray(f.candidates) ? f.candidates.filter(c => c?.value && c.value !== f.value) : [];
      if (cands.length && !isReadOnly) {
        const candRow = element('div', undefined, 'portrait-cand');
        candRow.append(element('span', 'AI 发现：' + cands[0].value));
        const adopt = actionButton('采纳', () => void mutatePortrait({ [key]: { value: cands[0].value } }, '已采纳 AI 发现'));
        adopt.classList.add('quiet', 'inline-mini-btn');
        candRow.append(adopt);
        cell.append(candRow);
      }
      grid.append(cell);
    }
    wrap.append(grid);
    return wrap;
  }

  const may = action => model.detail?.access?.actions?.[action] !== false;
  function canWriteCustomer() {
    const detail = model.detail, customer = detail?.customer;
    return !!customer && !bossViewer && !detail.readOnly && detail.canEdit !== false &&
      !customer.readOnly && customer.canEdit !== false;
  }

  function canDeleteManualCustomer() {
    const detail = model.detail;
    return canWriteCustomer() && detail.customer.id === id && detail.customer.manualEntry === true &&
      detail.access?.actions?.deleteManualCustomer === true && Number.isSafeInteger(detail.version) && detail.version >= 0;
  }

  let deleteButton;
  async function deleteManualCustomer() {
    if (signal.aborted || busy || deleteButton.disabled || !canDeleteManualCustomer()) return;
    const { customer, version } = model.detail;
    deleteButton.disabled = true;
    try {
      const confirmed = await pageConfirm('确定删除「' + customer.name + '」吗？删除后不可恢复。若有有效成交需先撤销成交。',
        { title: '删除手动客资', okLabel: '确认删除', signal });
      if (!confirmed || signal.aborted) return;
      rail.close();
      if (busy || !canDeleteManualCustomer() || model.detail.version !== version) {
        toast('客户状态已变化，请重新核对后再删除。');
        return;
      }
      const result = await request('/customers/' + encodeURIComponent(id) + '?version=' + encodeURIComponent(version),
        { method: 'DELETE', signal });
      if (signal.aborted) return;
      if (result?.deleted !== true || result.id !== id) return toast('未能确认删除结果，请刷新后核对。');
      scope.abort();
      noteDrafts?.delete(id);
      shotJobs.forgetCustomer(id);
      toast('已删除手动客资');
      back();
    } catch (error) {
      if (signal.aborted) return;
      if (error.code === 'VERSION_CONFLICT') {
        toast('客户已更新，正在刷新，请重新核对后再删除。');
        await refreshDetail();
      } else {
        toast(error.message || '删除失败，请稍后重试。');
      }
    } finally {
      deleteButton.disabled = false;
    }
  }

  function inspect(entry, name) {
    const sheet = chatSheet(name || '客户原话', signal);
    sheet.body.append(element('p', entry.excerpt || entry.quote || '暂无可查看的原文', 'pre-line'));
    const at = entry.at || entry.sourceAt;
    if (at) sheet.body.append(element('small', businessTimestamp(at)));
    sheet.open();
  }

  function showFact({key, label, value, source, meta}) {
    const sheet = chatSheet(label, signal);
    const body = sheet.body;
    body.classList.add('chat-fact-edit');
    body.append(element('strong', value || '待确认'), element('small', source?.source || '暂无已核实资料'));
    if (source?.excerpt) body.append(element('blockquote',source.excerpt));
    if (source?.underlying) body.append(element('small', '原资料 · ' + source.underlying));
    if (!canWriteCustomer() || !meta?.editable?.includes(key)) {
      sheet.open();
      return;
    }
    function field(label,node) {
      const wrapper = element('label',label);
      wrapper.append(node);
      body.append(wrapper);
      return node;
    }
    function select(label,options,selected) {
      const labels = Object.fromEntries(options.map(v=>[v,v]));
      return field(label,choiceSelect(labels,options.includes(selected) ? selected : '', '未指定'));
    }
    const preference = key === 'preference';
    let channel, period, text;
    if (preference) {
      channel = select('沟通方式',meta.channels,meta.selected?.channel);
      period = select('方便时段',meta.periods,meta.selected?.period);
      body.append(element('small','偏好不会改变客户的联系权限或新建提醒。'));
    } else {
      text = field('修改' + label,element('input'));
      text.value = value || '';
      text.maxLength = 60;
    }
    const notice = element('span',undefined,'fu-late');
    notice.setAttribute('role','alert');
    const actions = element('div',undefined,'inline-actions');
    let sending = false;
    async function submit(restore) {
      if (sending || !canWriteCustomer() || signal.aborted) return;
      if (!restore && (preference ? !channel.value && !period.value : !text.value.trim())) {
        notice.textContent = '请填写内容或选择偏好。'; return;
      }
      if (restore && !await pageConfirm('移除人工修改，重新按当前可用资料展示？', { okLabel: '恢复自动值', signal })) return;
      if (sending || !canWriteCustomer() || signal.aborted) return;
      sending = actions.inert = true;
      try {
        const updated = await request('/customers/' + encodeURIComponent(id) + '/followups/profile', {
          method:'POST', signal, json:{ field:key, version:meta.version,
            ...(restore ? {restore:true} : {value: preference ? {channel:channel.value,period:period.value} : text.value.trim()}) },
        });
        if (signal.aborted) return;
        planData = { ...planData, ...updated };
        updateCoach?.();
        renderPlan();
        sheet.close();
        toast(label + '已更新');
        void loadProfile(true);
        void plans.refresh();
      } catch (error) {
        if (signal.aborted) return;
        if ([401,403,404].includes(error.status)) return failure({status:404});
        if (error.status === 409) {
          save.disabled = true;
          notice.textContent = '其他页面已修改，保留了你的输入。请重新打开对照最新资料。';
          void plans.refresh();
        } else notice.textContent = error.message || '保存失败，内容已保留。';
      } finally { sending = actions.inert = false; }
    }
    const save = actionButton('保存修改', () => void submit(false));
    save.classList.add('primary');
    actions.append(save);
    if (meta.manual.includes(key)) actions.append(actionButton('恢复自动值', () => void submit(true)));
    body.append(notice,actions);
    sheet.open();
  }

  function showTranscript(recording) {
    const sheet = chatSheet('通话转写',signal);
    sheet.head.remove();
    sheet.body.className = 'call-replay-host';
    for (const node of channel.querySelectorAll('audio')) node.pause();
    const player = mountCallTranscript(sheet.body, {
      id, recording, request, formatTime:businessTimestamp,
      close:sheet.close,
      refresh:()=>{
        void plans.refresh();
        void loadProfile(true);
        evidence.reset();
        ensureChatLoaded();
        void refreshDetail();
        updateCoach?.();
      },
      plan:()=>({canEdit:canWriteCustomer() && planData?.canEdit !== false, items:planData?.items}),
      adjust:item=>{
        sheet.close();
        selectTask(item,item.state === 'review' ? 'adjust' : 'edit');
      },
      async fetchAudio(readSignal) {
        let source = recording.mediaUrl || evidence.state.recordings.find(r=>r.recordingId===recording.recordingId)?.mediaUrl;
        if (!source) {
          const data = await request('/customers/'+encodeURIComponent(id)+'/evidence?limit=1',{signal:readSignal});
          source = data.recordings?.find(r=>r.recordingId===recording.recordingId)?.mediaUrl;
        }
        if (!source) throw Error('录音暂不可用');
        return request.fetchBlob(source,{signal:readSignal,customerId:id,timeoutMs:120000});
      },
      revoked:()=>{ sheet.close(); void failure({status:404}); },
    });
    signal.addEventListener('abort',player.dispose,{once:true});
    sheet.dialog.addEventListener('close',()=>{
      signal.removeEventListener('abort',player.dispose);
      player.dispose();
    },{once:true});
    sheet.open();
  }

  function inspectInteraction(entry, name) {
    const sheet = chatSheet(name,signal);
    sheet.body.append(element('p',entry.excerpt || '已记录互动','pre-line'),
      actionButton('定位沟通记录', () => {
        sheet.close();
        void locateSource({ ...entry, sourceId:entry.id, sourceType:entry.source, sourceVersion:entry.version });
      }));
    sheet.open();
  }

  async function locateSource(task) {
    // Never highlight a different message just because it contains the same text.
    const audio = task.sourceType === 'phone_asr';
    const clip = audio && /^recording:(.+):(\d+)$/.exec(task.sourceId);
    if (clip) return showTranscript({recordingId:clip[1],selected:Number(clip[2]),transcriptVersion:task.sourceVersion});
    const key = task.sourceId;
    const find = () => audio ? evidence.state.recordings.find(row => row.recordingId === key)
      : evidence.state.messages.find(msg => String(msg.id) === String(key));
    let match = find();
    for (let page=0; !match && page<3 && (!evidence.state.loaded || evidence.state.nextCursor); page++) {
      try { await evidence.load(); }
      catch (error) {
        if (signal.aborted) return;
        if ([401,403,404].includes(error.status)) return failure({status:404});
        break;
      }
      if (signal.aborted) return;
      match = find();
    }
    if (!match) return inspect(task, '未定位到材料，请核对原记录');
    if (!audio && ((task.sourceType && match.source !== task.sourceType) ||
        (task.sourceVersion != null && match.version !== task.sourceVersion))) {
      return inspect({excerpt:'材料版本已变化，请刷新记录后重试。'},'来源已更新');
    }
    selectedEvidence = key;
    if (activeTab === 'evidence') renderEvidencePane(); else displayTab('evidence');
    const node = [...channel.querySelectorAll('[data-evidence-id]')].find(row => row.dataset.evidenceId === String(key));
    if (!node) return inspect(task, '核对原记录');
    rail.close();
    node.scrollIntoView({block:'center'});
    node.classList.add('spotlight');
    setTimeout(() => node.classList.remove('spotlight'), 2200);
  }

  async function locateFactsEvidence(source) {
    const target = profileResolveEvidence(source, factsProfile);
    if (!target) { toast('未找到可定位的原文信息。'); return; }
    if (target.origin === 'recording' || target.origin === 'markdown') {
      rail.close();
      showTranscript({ recordingId: target.recordingId, selected: target.turnIndex, transcriptVersion: target.transcriptVersion });
      return;
    }
    if (target.origin === 'chat' || target.origin === 'unknown') {
      const findChat = () => evidence.state.messages.find(msg => profileMessageMatches(msg, target.messageId));
      let match = findChat();
      for (let page = 0; !match && page < 20 && (!evidence.state.loaded || evidence.state.nextCursor); page++) {
        try { await evidence.load(); }
        catch (error) {
          if (signal.aborted) return;
          if ([401, 403, 404].includes(error?.status)) return failure({ status: 404 });
          break;
        }
        if (signal.aborted) return;
        match = findChat();
      }
      if (match) {
        selectedEvidence = match.id;
        if (activeTab === 'evidence') renderEvidencePane(); else displayTab('evidence');
        const node = [...channel.querySelectorAll('[data-evidence-id]')].find(row => row.dataset.evidenceId === String(match.id));
        if (node) {
          rail.close();
          node.scrollIntoView?.({ block: 'center' });
          node.classList.add('spotlight');
          setTimeout(() => node.classList.remove('spotlight'), 2200);
          return;
        }
      }
      if (target.origin === 'chat') {
        toast('对应聊天原文已不存在或已撤回。');
        return;
      }
    }
    const matchedNote = profileFindNoteEvent(model.detail?.customer?.events || [], target);
    if (!matchedNote) {
      toast('对应原文已不存在或已撤回。');
      return;
    }
    const inChat = ['note', 'paste'].includes(matchedNote.source);
    if (inChat) {
      if (activeTab === 'evidence') renderEvidencePane(); else displayTab('evidence');
    } else {
      if (activeTab === 'activity') renderEvidencePane(); else displayTab('activity');
    }
    const matchNode = [...channel.querySelectorAll('[data-note-id],[data-note-at]')].find(row =>
      (matchedNote.id != null && row.dataset.noteId === String(matchedNote.id)) ||
      (matchedNote.at && row.dataset.noteAt === String(matchedNote.at)));
    rail.close();
    if (matchNode) {
      matchNode.scrollIntoView?.({ block: 'center' });
      matchNode.classList.add('spotlight');
      setTimeout(() => matchNode.classList.remove('spotlight'), 2200);
    } else {
      toast('已定位到动态列表，请查看对应速记。');
    }
  }

  function askCoachGap(label) {
    if (!canWriteCustomer() || !may('coach') || model.detail?.customer?.contactRestricted || ['stop', 'closed', 'wait'].includes(planData?.restriction)) return;
    const question = '请结合现有画像，用自然不生硬的方式向客户了解「' + label + '」，不要像查户口';
    if (coachDrawer) {
      openView('coach');
      if (askCoachQuestion) askCoachQuestion(question);
      else pendingGapQuestion = question;
    } else {
      location.href = homePath + 'c/' + encodeURIComponent(id) + '/coach';
    }
  }

  function renderPlan() {
    if (!model.detail || signal.aborted) return;
    const customer = model.detail.customer;
    const data = planData;
    const readOnly = profileIsReadOnly({ detail: model.detail, profile: factsProfile, bossViewer });
    const owner = !canWriteCustomer() ? (customer.ownerName || '') + ' · 只读' :
      customer.ownerId === person?.id || !customer.ownerName ? '我负责' : customer.ownerName + '负责';
    if (titleLabel) {
      const name = customer.name || '未命名客户';
      const short = name.split(/\s+·\s+/u)[0];
      titleLabel.textContent = data?.profile?.org && !short.includes(data.profile.org) ? short + ' · ' + data.profile.org : name;
      titleLabel.title = titleLabel.textContent;
    }
    if (gradeHintSlot) {
      const hint = factsProfile?.grade?.reviewHint || customer.grade?.reviewHint || null;
      const hintNode = renderGradeReviewHint(hint, locateFactsEvidence);
      gradeHintSlot.replaceChildren(...(hintNode ? [hintNode] : []));
      gradeHintSlot.hidden = !hintNode;
    }
    if (metaLine) metaLine.textContent = [customer.manualEntry === true && '手动添加', customer.wecomAccountName || data?.wecomAccountName, owner,
      data?.profile?.city ?? portraitData?.fields?.city?.value, ...(data?.profileTopics || [portraitData?.fields?.scale?.value])].filter(Boolean).join(' · ');
    const ordered = chatPlanOrder(data?.items || []).filter(item => ['open','review','retry'].includes(item.state));
    const copy = data ? chatPlanSummary(data) : customer.nextStep || '查看画像与计划';
    const steps = element('span', undefined, 'chat-steps');
    const labels = ordered.length > 1 ? copy.split(' → ') : [copy];
    labels.forEach((label, index) => {
      if (index) steps.append(iconSvg('arrowRight', 14));
      const point = element('span');
      point.append(iconSvg(ordered[index]?.kind || 'calendar', 14), element('span', label));
      steps.append(point);
    });
    chain.replaceChildren(steps, iconSvg('chev', 15));
    chain.setAttribute('aria-label', '画像与计划 · ' + copy);
    if (composer) composer.render(canWriteCustomer() ? data : null);
    const blocks = [];
    const manual = manualCustomerOverview(customer);
    if (manual) blocks.push(manual);
    if (profileMode === 'facts' && factsProfile) {
      const canAsk = !readOnly && may('coach') && !customer.contactRestricted && !['stop', 'closed', 'wait'].includes(data?.restriction);
      blocks.push(renderFactsProfilePanel({
        request, signal: signal, profile: factsProfile,
        readOnly,
        canEditPortrait: profileCanEditPortrait({ detail: model.detail, profile: factsProfile, bossViewer }),
        busy: portraitBusy,
        notice: profileNotice,
        expandedFields,
        expandedChanges,
        expandedMissing,
        onToggleField: key => {
          if (expandedFields.has(key)) expandedFields.delete(key);
          else expandedFields.add(key);
          renderPlan();
        },
        onToggleChanges: () => { expandedChanges = !expandedChanges; renderPlan(); },
        onToggleMissing: () => { expandedMissing = !expandedMissing; renderPlan(); },
        onReview: (item, decision) => void submitFactsReview(item, decision),
        onEditField: (_fieldKey, portraitKey, label, currentVal) => openPortraitEditor(portraitKey, label, currentVal),
        onRestoreField: (_fieldKey, portraitKey, label) => void mutatePortrait({ [portraitKey]: { restore: true } }, label + '已恢复 AI 提取'),
        onAskGap: canAsk ? askCoachGap : null,
        onInspectField: (fieldView, entry) => openFactsEvidenceSheet({
          request, profile:factsProfile, fieldView,
          focusEntry: entry,
          readOnly,
          busy: portraitBusy,
          signal,
          formatTime: businessTimestamp,
          onReview: (item, decision) => void submitFactsReview(item, decision),
          onLocate: item => void locateFactsEvidence(item),
        }),
        onLocateEvidence: item => void locateFactsEvidence(item),
      }));
    } else if (profileMode === 'error') {
      blocks.push(renderFactsProfileError(profileError, () => void loadProfile(true)));
    } else if (profileMode === 'loading') {
      const loadingCard = element('section', undefined, 'detail-card facts-profile');
      loadingCard.append(element('h2', '客户画像'), element('p', '正在读取客户画像…', 'list-state'));
      blocks.push(loadingCard);
    } else if (data?.profile) {
      blocks.push(chatProfileCard(data, customer, inspect, showFact));
    }
    if (data?.interactionDays?.length) blocks.push(chatInteractionCard(data.interactionDays, inspectInteraction));
    profile.replaceChildren(...blocks);
  }

  function selectTask(task, intent, seed) {
    if (!canWriteCustomer()) return;
    if (['create','select','edit','adjust','retry'].includes(intent)) {
      openView('profile');
      if (intent !== 'select') plans.perform(task, intent, seed);
      return;
    }
    const sheet = chatSheet(task.title, signal);
    const result = (label, value) => actionButton(label, () => {
      sheet.close();
      plans.perform(task, value);
      if (['miss','partial'].includes(value)) openView('profile');
    });
    const actions = element('div', undefined, 'chat-result-actions');
    if (intent === 'talked') actions.append(result('已接通未谈完', 'partial'), result('完成回电', 'talked'));
    else if (intent === 'miss') actions.append(result('记录未接通', 'miss'));
    else actions.append(result('确认已发', 'sent'));
    sheet.body.append(element('p', (model.detail.customer.name || '客户') + ' · ' + (task.day || '未定日期') +
      ' ' + (task.start || '') + ' · 仅记录结果'), actions);
    sheet.open();
  }

  function openView(key) {
    if (!model.detail || signal.aborted) return;
    if (key === 'coach' && (!canWriteCustomer() || !may('coach'))) return;
    const tabs = element('div', undefined, 'chat-rail-tabs');
    for (const [name, label] of [['profile','画像与计划'],['coach','AI 军师']]) {
      if (name === 'coach' && (!may('coach') || !canWriteCustomer() || !coachDrawer)) continue;
      const tab = actionButton(label, () => openView(name));
      tab.setAttribute('aria-pressed', String(key === name));
      if (name === 'coach') tab.prepend(iconSvg('sparkles', 14));
      tabs.append(tab);
    }
    rail.heading.replaceChildren(tabs);
    if (key === 'profile') rail.body.replaceChildren(profilePlan, profile, work);
    if (key === 'tools') {
      rail.heading.textContent = '客户操作';
      rail.body.replaceChildren(notes);
    }
    if (key === 'coach') {
      if (!coaching) {
        coaching = element('div', undefined, 'chat-coach-view');
        focusCoach = coachDrawer({ signal, customerId: id, insideDrawer: true, refreshPlans: plans.refresh,
          getContext:() => planData,
          onProfile:() => openView('profile'),
          onQuote:entry => inspect(entry,'客户最近的沟通'),
          onContextReady(fn) { updateCoach = fn; },
          onAskReady(fn) {
            askCoachQuestion = fn;
            if (!fn) pendingGapQuestion = null;
            else if (pendingGapQuestion) {
              const q = pendingGapQuestion;
              pendingGapQuestion = null;
              queueMicrotask(() => fn(q));
            }
          },
          onNextStep(text,onCreated) {
            if (!canWriteCustomer() || !planData?.canEdit || planData.restriction) return;
            selectTask(null,'create',{ suggestion:true, onCreated, choices:[{ kind:'check',
              title:text.trim().split(/[。\n]/)[0].trim().slice(0,100) || '核对军师建议',
              reason:'来自军师的建议，保存前可修改。默认仅内部核对。' }] });
          },
          canPlan: () => canWriteCustomer() && planData?.canEdit && !planData.restriction,
          contactBlocked: () => !may('coach') || !canWriteCustomer() || model.detail?.customer?.contactRestricted || ['stop','closed','wait'].includes(planData?.restriction),
          ready(send) {
            submitScreenshot = send;
            if (!send) pendingSuggestion = null;
            else if (pendingSuggestion) {
              const receipt = pendingSuggestion;
              pendingSuggestion = null;
              queueMicrotask(() => send(receipt));
            }
          }, show: view => {
          if (!signal.aborted) coaching.replaceChildren(view);
        } });
      } else focusCoach?.();
      updateCoach?.();
      rail.body.replaceChildren(coaching);
    }
    rail.open();
  }

  async function saveInternal(text) {
    if (!canWriteCustomer() || !may('quickNote') || busy) throw new Error('暂时无法保存，请先核对客户状态');
    const payload = { version: model.detail.version, text, source: 'note' };
    let updated;
    try { updated = await request('/customers/' + encodeURIComponent(id) + '/quick-note', { method: 'POST', json: payload, signal }); }
    catch (error) {
      if (error.status === 409) await model.load().catch(() => {});
      if (error.status === 403 || error.status === 404) failure({ status: 404 });
      throw error;
    }
    if (signal.aborted) return;
    model.syncVersion(updated.version);
    toast('已保存至内部跟进记录');
    await refreshDetail(false,true);
  }

  async function refreshDetail(fromPoll = false, savedNote = false) {
    try { await model.load(); }
    catch (error) {
      if (error.status === 403 || error.status === 404) return failure({ status: 404 });
      return;
    }
    if (signal.aborted) return;
    draw();
    if (activeTab === 'activity' || activeTab === 'evidence' && (fromPoll || savedNote)) {
      const atBottom = channel.scrollTop + channel.clientHeight >= channel.scrollHeight - 8;
      renderEvidencePane();
      if (savedNote || atBottom) channel.scrollTop = channel.scrollHeight;
    }
    if (!fromPoll) void plans.refresh();
    agenda?.refresh();
  }

  function afterMedia(result) {
    if (signal.aborted) return;
    model.syncVersion(result?.customerVersion || result?.version);
    evidence.reset();
    void loadEvidence();
    void refreshDetail();
    void loadProfile(true);
    updateCoach?.();
    if (inWecom && autoSuggest && may('coach') && canWriteCustomer() && screenshotCoachEligible(result) &&
        !model.detail.customer.contactRestricted && !['stop','closed','wait'].includes(planData?.restriction)) {
      openView('coach');
      if (!submitScreenshot) pendingSuggestion = result;
      else submitScreenshot(result);
    }
  }

  function draw() {
    if (signal.aborted || !model.detail) return;
    const customer = model.detail.customer;
    const isReadOnly = !canWriteCustomer();
    if (isReadOnly) { noteDrafts?.delete(id); if (composer) composer.notes.value = ''; }
    if (!isReadOnly && !tagSuggestionsLoaded) void loadTagSuggestions();
    if (!profileStarted) void loadProfile();
    const previous = channel.scrollTop;
    const state = emptyState(customer.name || '未命名客户');
    state.className = 'chat-workspace';
    state.workbenchHeader = chatHeader(back, () => openView('profile'), () => openView('tools'), () => {
      evidence.reset();
      ensureChatLoaded();
      void refreshDetail();
      void loadProfile(true);
    });
    const heading = element('div', undefined, 'chat-customer');
    const title = element('div', undefined, 'chat-customer-title');
    titleLabel = state.querySelector('h1');
    title.append(titleLabel, gradeBadge(customer.grade?.grade),
      element('span', stageLabels[customer.stage] || customer.stage || '待确认', 'chat-stage'));
    title.append(chatIcon('drawer', '画像与计划', () => openView('profile')), chatIcon('more', '客户操作', () => openView('tools')));
    gradeHintSlot = element('div', undefined, 'facts-grade-hint-slot');
    gradeHintSlot.hidden = true;
    metaLine = element('p', '', 'chat-meta');
    heading.append(title, gradeHintSlot, metaLine, chain);
    if (agenda) state.append(agenda.strip);
    if (bossViewer) state.append(readOnlyBanner({ label: customer.ownerName, onBack: back }));
    state.append(heading);

    const toolbar = element('div', undefined, 'chat-tabs');
    tabBar = toolbar;
    const evidenceTab = actionButton('聊天与录音', () => displayTab('evidence'));
    const eventTab = actionButton('全部动态', () => displayTab('activity'));
    for (const [key, button] of [['evidence', evidenceTab], ['activity', eventTab], ['recordings', attachmentsTab]]) {
      button.dataset.tab = key;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(activeTab === key));
      toolbar.append(button);
    }
    if (!isReadOnly && may('coach')) {
      const coach = actionLink('问 AI 军师', homePath + 'c/' + encodeURIComponent(id) + '/coach', true);
      coach.replaceChildren(iconSvg('sparkles', 15), element('span','AI 军师'));
      coach.setAttribute('aria-label', '问 AI 军师');
      coach.addEventListener('click', event => {
        if (coachDrawer) { event.preventDefault(); openView('coach'); }
        else history.replaceState({ ...history.state, detailScrollY: channel.scrollTop, detailTab: activeTab }, '');
      });
      toolbar.append(coach);
    }
    state.append(toolbar, channel);
    const { systemTags, productTags, customTags } = extractTagGroups(customer);
    const tagEditor = tagPillBar({
      systemTags, productTags, customTags, suggestions: tagSuggestions, readOnly: isReadOnly,
      onSave: ({ customTags, productTags }) => submit(() => model.write('crm', { customTags, productTags }), null, '标签已更新'),
    });
    const details = element('details', undefined, 'chat-details');
    details.append(element('summary', '客户档案与标签'), statusCard(customer, isReadOnly),
      element('p', [detailFieldText('source', customer.source), '入池 ' + detailFieldText('enteredAt', customer.enteredAt),
        lastUploadHint(customer)?.text].filter(Boolean).join(' · '), 'detail-meta'), tagEditor);
    if (customer.disposition !== undefined) {
      const waived = customer.disposition?.status === 'waived';
      const dispCard = element('div', undefined, 'mc-disposition-card' + (waived ? ' is-waived' : ''));
      const dispHead = element('div', undefined, 'mc-disposition-head');
      if (waived) {
        dispHead.append(element('strong', '本次无需上传 · ' + (dispositionReasons[customer.disposition.reasonCode] || customer.disposition.reasonCode || '已标记')));
        if (!isReadOnly && Number.isSafeInteger(customer.dispositionVersion)) {
          const undo = actionButton(dispositionBusy ? '处理中…' : '撤销无需上传', () => void resumeDisposition(customer));
          undo.disabled = dispositionBusy;
          dispHead.append(undo);
        }
        dispCard.append(dispHead);
        if (customer.disposition.note) dispCard.append(element('p', customer.disposition.note, 'mc-disposition-note'));
      } else if (!isReadOnly && Number.isSafeInteger(customer.dispositionVersion)) {
        dispHead.append(element('span', '如属于加错好友、广告号或重复进线，可标记本次无需上传。'),
          actionButton('标记无需上传', () => openDispositionDialog(customer)));
        dispCard.append(dispHead);
      }
      if (dispCard.children.length) details.append(dispCard);
    }
    if (customer.transfer || customer.archive) {
      const block = element('div',undefined,'mc-transfer');
      const title = { review:'接待关系待核对',waiting:'企微接替中',assigned:'工作台已交接',inherited:'企微已接替' }[customer.transfer];
      const status = {verified:'档案权限已核验',bound:'已绑定原档案','acl-review-needed':'档案权限待核对',
        'permission-denied':'档案编辑权限不足'}[customer.archive?.status];
      const progress={pending:'已保存，待整理',transcribing:'录音已保存，转写中',publishing:'已建档，待同步',
        failed:'整理失败，记录已保存',review:'档案待核对',synced:'档案已同步'}[customer.archive?.progress];
      if (customer.archive?.progress==='synced' && customer.archive.url &&
          /^https:\/\/(?:[a-z0-9-]+\.)?feishu\.cn\/(?:wiki|docx)\/[A-Za-z0-9_-]+$/i.test(customer.archive.url))
        block.append(actionLink('查看飞书档案',customer.archive.url));
      for (const label of [title,status,progress].filter(Boolean)) block.append(element('span',label));
      details.append(block);
    }
    const dealsDetails = element('details', undefined, 'chat-details mc-deals-details');
    if (dealsState.status !== 'idle') dealsDetails.open = true;
    const dealsCount = dealsState.data?.summary?.count;
    dealsDetails.append(element('summary', '成交记录' + (Number.isFinite(dealsCount) ? '（' + dealsCount + ' 单）' : '')));
    dealsDetails.addEventListener('toggle', () => {
      if (dealsDetails.open && dealsState.status === 'idle') void loadDeals(false);
    });
    if (dealsState.status === 'loading') {
      dealsDetails.append(element('p', '正在读取成交记录…', 'list-state'));
    } else if (dealsState.status === 'error') {
      dealsDetails.append(element('p', dealsState.error, 'form-error'), actionButton('重试', () => void loadDeals(true)));
    } else if (dealsState.status === 'ready' && dealsState.data) {
      const sum = dealsState.data.summary || { count: 0, amount: 0, paid: 0 };
      const items = Array.isArray(dealsState.data.items) ? dealsState.data.items : [];
      if (items.length) {
        const sumBox = element('div', undefined, 'mc-deals-summary');
        for (const [lbl, val] of [
          ['确认成交', sum.count + ' 单'],
          ['成交总额', '¥' + Number(sum.amount || 0).toLocaleString('zh-CN')],
          ['已收款', '¥' + Number(sum.paid || 0).toLocaleString('zh-CN')],
        ]) {
          const cell = element('div');
          cell.append(element('small', lbl), element('strong', val));
          sumBox.append(cell);
        }
        const ul = element('ul', undefined, 'mc-deals-list');
        for (const item of items) {
          const li = element('li', undefined, 'mc-deal-row');
          const mainCol = element('div', undefined, 'mc-deal-main');
          mainCol.append(element('strong', item.product || '已登记成交'),
            element('small', [item.date, item.ownerName, '已收 ¥' + Number(item.paid || 0).toLocaleString('zh-CN')].filter(Boolean).join(' · ')));
          const sideCol = element('div', undefined, 'mc-deal-side');
          sideCol.append(element('strong', '¥' + Number(item.amount || 0).toLocaleString('zh-CN')));
          if (item.canRevoke && !isReadOnly) sideCol.append(actionButton('撤销', () => openRevokeDealDialog(item)));
          li.append(mainCol, sideCol);
          ul.append(li);
        }
        dealsDetails.append(sumBox, ul);
      } else {
        dealsDetails.append(element('p', '暂无已确认的成交记录。', 'list-state'));
      }
    }
    const portrait = profileMode === 'legacy' ? portraitCard(isReadOnly || !may('portrait')) : null;
    if (portrait) details.append(portrait);
    work.replaceChildren(details, dealsDetails);
    for (const suggested of [customer.aiPendingSuggestion, customer.gradeSuggestion]) {
      if (suggested) work.prepend(suggestionCard(suggested, isReadOnly));
    }
    notes.replaceChildren(actionButton('画像与计划', () => openView('profile')));
    if (!isReadOnly) {
      if (may('quickNote')) notes.append(actionButton('速记与标签', openQuickNote));
      if (receptionState === 'missing' || receptionState === 'conflict') {
        notes.append(actionLink('上传截图前请核验接待号', homePath));
      }
      for (const type of ['stage', 'plan', 'grade', 'tags', 'deal']) notes.append(editButton(type, editorTitles[type], false));
      if (customer.disposition !== undefined && Number.isSafeInteger(customer.dispositionVersion)) {
        notes.append(customer.disposition?.status === 'waived'
          ? actionButton('撤销无需上传', () => void resumeDisposition(customer))
          : actionButton('本次无需上传', () => openDispositionDialog(customer)));
      }
    }
    if (inWecom) {
      notes.append(actionLink('打开客户详情', homePath + 'c/' + encodeURIComponent(id)));
      if (!isReadOnly && may('coach') && may('uploadScreenshot') && may('confirmScreenshot')) {
        const setting = element('label', '截图后问军师');
        const toggle = element('input');
        toggle.type = 'checkbox';
        toggle.checked = autoSuggest;
        toggle.addEventListener('change', () => { autoSuggest = toggle.checked; });
        setting.prepend(toggle);
        notes.append(setting);
      }
    }
    if (canDeleteManualCustomer()) {
      deleteButton ??= actionButton('删除客资', deleteManualCustomer);
      deleteButton.classList.add('danger-outline');
      notes.append(deleteButton);
    }
    profilePlan = plans.mount(bossViewer ? { ...model.detail, readOnly: true } : model.detail);
    const canRecord = may('uploadRecording');
    const wecom = hasWeComEvidence(id) && may('uploadScreenshot') && may('confirmScreenshot');
    if (!isReadOnly && may('quickNote')) {
      if (composer && composer.permissions !== [canRecord, wecom].join()) composer = null;
      composer ??= chatComposer({
        id, signal, request, noteDrafts, customerName: customer.name, wecom, canRecord, saveNote: saveInternal,
        afterMedia, menu: () => openView('tools'), plan: selectTask, noteOptions: openQuickNote,
      });
      composer.permissions = [canRecord, wecom].join();
      state.append(composer.root);
    } else state.append(element('div', '只读 · 仅可查阅记录', 'chat-readonly'));
    renderPlan();
    show(state);
    ensureChatLoaded();
    if (activeTab === 'activity') renderEvidencePane();
    if (restoreY !== null || previous) channel.scrollTop = restoreY ?? previous;
    restoreY = null;
  }

  window.scrollTo(0, 0);
  readDetail();
}


// 朋友圈功能已退役。保留旧地址，避免收藏的链接打开空白页；不再请求任何朋友圈接口。
function momentsPage({ show, back }) {
  const main = emptyState('朋友圈功能已下线', '请前往客户列表或 AI 军师。');
  main.className = 'crm-page';
  main.prepend(pageBack('返回', back));
  const actions = element('div', undefined, 'inline-actions');
  actions.append(actionLink('打开客户列表', homePath, true));
  main.append(element('p', '在客户列表打开一位客户，即可使用 AI 军师。'), actions);
  show(main);
}

// 企微侧边栏桥接：加载官方 JS-SDK（全局 ww），用工作台签名注册应用身份，
// 读取当前聊天的外部联系人，并把草稿发到当前会话。
// 官方文档：ww.register（98705）、ww.getContext（94326）、ww.getCurExternalContact（100732）、ww.sendChatMessage（100735）。

// 网关的手机页面 CSP 已放行 wwcdn.weixin.qq.com。升级版本只改这一行。
const wecomSdkUrl = 'https://wwcdn.weixin.qq.com/node/wework/wwopen/js/wecom-jssdk-2.4.0.js';
const wecomApis = Object.freeze(['getContext', 'getCurExternalContact', 'sendChatMessage']);
// 能取到外部联系人的入口：单聊工具栏、客户资料页、微信客服工具栏。
const contactEntries = new Set(['single_chat_tools', 'contact_profile', 'single_kf_tools']);
// 仅单聊/客服工具栏支持 sendChatMessage；客户资料页只展示复制。
const sendableEntries = new Set(['single_chat_tools', 'single_kf_tools']);

class WecomBridgeError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function inWecomClient(userAgent) {
  return /wxwork/i.test(userAgent || '');
}

/** 签名用的页面地址：去掉片段，保留查询串原样。 */
function signatureUrl(href) {
  const url = new URL(href);
  url.hash = '';
  return url.href;
}

/** 加载一次 SDK 脚本，返回全局 ww。 */
function loadWecomSdk(doc = document, win = window, src = wecomSdkUrl) {
  if (win.ww) return Promise.resolve(win.ww);
  win.__wecomSdk ??= new Promise((resolve, reject) => {
    const script = doc.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => win.ww ? resolve(win.ww) : reject(new WecomBridgeError('企业微信组件加载异常，请重新打开侧边栏。', 'SDK_MISSING'));
    script.onerror = () => {
      win.__wecomSdk = undefined;
      reject(new WecomBridgeError('企业微信组件加载失败，请检查网络后重试。', 'SDK_LOAD_FAILED'));
    };
    doc.head.append(script);
  });
  return win.__wecomSdk;
}

/** 企微 API 失败时返回 { errMsg }，统一转成中文错误。 */
function wecomFailure(error, api) {
  const text = String(error?.errMsg || error?.message || '');
  if (/without context of external contact/.test(text)) return new WecomBridgeError('请在与客户的单聊里打开侧边栏。', 'NO_CONTACT_CONTEXT');
  if (/no permission|permission denied/i.test(text)) return new WecomBridgeError('应用没有客户联系权限，请联系管理员开通。', 'NO_PERMISSION');
  if (/config|signature|invalid signature/i.test(text)) return new WecomBridgeError('企业微信身份校验未通过，请重新打开侧边栏。', 'CONFIG_FAILED');
  return new WecomBridgeError((api === 'sendChatMessage' ? '发送失败' : '企业微信调用失败') + (text ? '：' + text : '，请重试。'), 'WECOM_CALL_FAILED');
}

/**
 * 注册应用身份并读取当前外部联系人。
 * request 为手机端 api.js 的 request；签名按 SDK 传入的地址取，同一地址只请求一次。
 */
async function connectWecom({ ww, request, href, signal }) {
  const signs = new Map();
  const signFor = url => {
    const key = signatureUrl(url || href);
    if (!signs.has(key)) signs.set(key, request('/wecom/jssdk-sign?' + new URLSearchParams({ url: key }), { signal }));
    return signs.get(key);
  };
  const first = await signFor(href);
  const pick = (sign, field) => ({ timestamp: sign.timestamp, nonceStr: sign.nonceStr, signature: sign[field] });
  ww.register({
    corpId: first.corpId, agentId: first.agentId, jsApiList: [...wecomApis],
    getConfigSignature: async url => pick(await signFor(url), 'signature'),
    getAgentConfigSignature: async url => pick(await signFor(url), 'agentSignature'),
  });
  let entry = null;
  try { entry = (await ww.getContext())?.entry ?? null; } catch { /* 旧版客户端没有 getContext，直接尝试读取联系人。 */ }
  if (entry === 'group_chat_tools') throw new WecomBridgeError('群聊里暂不支持，请在与客户的单聊里打开。', 'GROUP_CHAT');
  if (entry && !contactEntries.has(entry)) throw new WecomBridgeError('请在与客户的单聊工具栏里打开。', 'NO_CONTACT_CONTEXT');
  let contact;
  try { contact = await ww.getCurExternalContact(); } catch (error) { throw wecomFailure(error, 'getCurExternalContact'); }
  if (!contact?.userId) throw new WecomBridgeError('没有读到当前客户，请重新打开侧边栏。', 'NO_CONTACT_CONTEXT');
  const canSend = !entry || sendableEntries.has(entry);
  return {
    corpId: first.corpId,
    externalId: contact.userId,
    entry,
    readCurrentContact: async () => {
      try { return (await ww.getCurExternalContact())?.userId || null; } catch { return null; }
    },
    sendText: canSend ? async content => {
      let current;
      try { current = await ww.getCurExternalContact(); } catch (error) { throw wecomFailure(error, 'getCurExternalContact'); }
      if (!current?.userId || current.userId !== contact.userId) {
        throw new WecomBridgeError('当前聊天对象已切换，请重新识别客户后再发送。', 'CONTACT_CHANGED');
      }
      try { await ww.sendChatMessage({ msgtype: 'text', text: { content } }); }
      catch (error) { throw wecomFailure(error, 'sendChatMessage'); }
    } : null,
  };
}

// 仅用于军师提问，和客户通话录音上传相互独立。两端共用，音频只留在内存里。
const voiceRate = 16000;
const voiceSeconds = 60;

function encodeVoiceWav(samples, sourceRate) {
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

function appendVoiceText(draft, text, limit) {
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

function createCoachVoice() {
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


// 对话式 AI 军师共用组件：企微侧栏、客户页抽屉 / /c/:id/coach、通用入口 /sales/m/coach 三处共用。

function coachTextNode(value) {
  return typeof document.createTextNode === 'function'
    ? document.createTextNode(String(value))
    : element('span', String(value));
}

function coachRenderInlineNodes(tokens) {
  const nodes = [];
  for (const token of tokens) {
    if (token.type === 'text') {
      nodes.push(coachTextNode(token.text));
    } else if (token.type === 'code') {
      nodes.push(element('code', token.text, 'mc-md-code'));
    } else if (token.type === 'link') {
      const a = element('a', undefined, 'mc-md-link');
      a.href = token.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.append(...coachRenderInlineNodes(token.children));
      nodes.push(a);
    } else if (token.type === 'boldItalic') {
      const strong = element('strong');
      const em = element('em');
      em.append(...coachRenderInlineNodes(token.children));
      strong.append(em);
      nodes.push(strong);
    } else if (token.type === 'bold') {
      const strong = element('strong');
      strong.append(...coachRenderInlineNodes(token.children));
      nodes.push(strong);
    } else if (token.type === 'del') {
      const del = element('del');
      del.append(...coachRenderInlineNodes(token.children));
      nodes.push(del);
    } else if (token.type === 'italic') {
      const em = element('em');
      em.append(...coachRenderInlineNodes(token.children));
      nodes.push(em);
    }
  }
  return nodes;
}

/** 严格使用 DOM API 渲染 Markdown（加粗、列表、表格等），绝不使用 innerHTML 拼接模型内容。 */
function coachRenderMarkdownDom(rawText, { streaming = false } = {}) {
  const blocks = coachParseMarkdownBlocks(rawText, { streaming });
  const out = [];
  for (const block of blocks) {
    if (block.type === 'heading') {
      const h = element(block.level <= 2 ? 'h3' : 'h4', undefined, 'mc-md-h mc-md-h' + Math.min(block.level, 4));
      h.append(...coachRenderInlineNodes(coachParseInlineTokens(block.text, { streaming: streaming && block.isLast })));
      out.push(h);
    } else if (block.type === 'code') {
      const pre = element('pre', undefined, 'mc-md-pre');
      pre.append(element('code', block.lines.join('\n')));
      out.push(pre);
    } else if (block.type === 'hr') {
      out.push(element('hr', undefined, 'mc-md-hr'));
    } else if (block.type === 'blockquote') {
      const q = element('blockquote', undefined, 'mc-md-quote');
      block.lines.forEach((line, idx) => {
        if (idx > 0) q.append(element('br'));
        q.append(...coachRenderInlineNodes(coachParseInlineTokens(line, {
          streaming: streaming && block.isLast && idx === block.lines.length - 1,
        })));
      });
      out.push(q);
    } else if (block.type === 'ul') {
      const ul = element('ul', undefined, 'mc-md-ul');
      block.items.forEach((item, idx) => {
        const li = element('li');
        li.append(...coachRenderInlineNodes(coachParseInlineTokens(item, {
          streaming: streaming && block.isLast && idx === block.items.length - 1,
        })));
        ul.append(li);
      });
      out.push(ul);
    } else if (block.type === 'ol') {
      const ol = element('ol', undefined, 'mc-md-ol');
      if (block.start !== 1) ol.setAttribute('start', String(block.start));
      block.items.forEach((item, idx) => {
        const li = element('li');
        li.append(...coachRenderInlineNodes(coachParseInlineTokens(item, {
          streaming: streaming && block.isLast && idx === block.items.length - 1,
        })));
        ol.append(li);
      });
      out.push(ol);
    } else if (block.type === 'table') {
      const wrap = element('div', undefined, 'mc-md-table-wrap');
      const table = element('table', undefined, 'mc-md-table');
      const thead = element('thead');
      const headTr = element('tr');
      for (const cell of block.headers) {
        const th = element('th');
        th.append(...coachRenderInlineNodes(coachParseInlineTokens(cell, { streaming: false })));
        headTr.append(th);
      }
      thead.append(headTr);
      table.append(thead);
      if (block.rows.length) {
        const tbody = element('tbody');
        block.rows.forEach((row, rIdx) => {
          const tr = element('tr');
          row.forEach((cell, cIdx) => {
            const td = element('td');
            td.append(...coachRenderInlineNodes(coachParseInlineTokens(cell, {
              streaming: streaming && block.isLast && rIdx === block.rows.length - 1 && cIdx === row.length - 1,
            })));
            tr.append(td);
          });
          tbody.append(tr);
        });
        table.append(tbody);
      }
      wrap.append(table);
      out.push(wrap);
    } else {
      const p = element('p', undefined, 'mc-md-p');
      block.lines.forEach((line, idx) => {
        if (idx > 0) p.append(element('br'));
        p.append(...coachRenderInlineNodes(coachParseInlineTokens(line, {
          streaming: streaming && block.isLast && idx === block.lines.length - 1,
        })));
      });
      out.push(p);
    }
  }
  return out;
}

function coachCitationsNode(items) {
  if (!Array.isArray(items) || !items.length) return null;
  const details = element('details', undefined, 'mc-cites');
  const summary = element('summary', undefined, 'mc-cites-summary');
  summary.append(element('span', '参考来源（' + items.length + ' 篇）'), iconSvg('chev', 13));
  const list = element('ul', undefined, 'mc-cites-list');
  for (const item of items) {
    const li = element('li');
    if (item.url) {
      const a = element('a');
      a.href = item.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = '打开知识库原文：' + item.name;
      a.append(element('span', item.name), iconSvg('external', 12));
      li.append(a);
    } else {
      li.append(element('span', item.name));
    }
    list.append(li);
  }
  details.append(summary, list);
  return details;
}

function coachInstallViewportSync(rootEl, streamEl, isStickBottom, signal) {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null;
  if (!vv || !rootEl?.style) return;
  const docEl = typeof document !== 'undefined' ? document.documentElement : null;
  let lastH = 0;
  const sync = () => {
    if (signal.aborted) return;
    const h = Math.round(vv.height || 0);
    if (h < 120) return;
    const winH = Math.round(window.innerHeight || h);
    const kbOpen = winH - h > 80;
    rootEl.style.setProperty?.('--mc-vv-height', h + 'px');
    rootEl.dataset.kbOpen = kbOpen ? 'true' : 'false';
    docEl?.style?.setProperty?.('--mc-vv-height', h + 'px');
    if (kbOpen && vv.offsetTop > 0 && typeof window.scrollTo === 'function') {
      window.scrollTo(0, 0);
    }
    if (lastH && h < lastH && isStickBottom() && streamEl) {
      streamEl.scrollTop = streamEl.scrollHeight || 0;
    }
    lastH = h;
  };
  sync();
  vv.addEventListener?.('resize', sync, { signal });
  vv.addEventListener?.('scroll', sync, { signal });
  window.addEventListener?.('resize', sync, { signal });
  signal.addEventListener('abort', () => {
    docEl?.style?.removeProperty?.('--mc-vv-height');
  }, { once: true });
}

function createCoachChat({
  request,
  openStream,
  signal: parentSignal,
  currentToken = () => null,
  revokeSession = () => {},
  customerId = null,
  coachMode = 'knowledge',
  canUploadTempScreenshot = false,
  recentSlot = null,
  customerName = '',
  canUploadScreenshot = false,
  canUploadRecording = false,
  canCreatePlan = () => false,
  onCreatePlan = null,
  onViewPlan = null,
  getPlanData = () => null,
  isContactBlocked = () => false,
  restrictedReason = '',
  readOnly = false,
  wecomSendText = null,
  verifyContact = null,
  onPostSendFollowup = null,
  draftStore = null,
  draftKey = '',
  transitionNote = '',
  enablePasteImages = false,
  enableDropFiles = false,
  autoAskToggle = null,
  onScreenshotSaved = null,
  onAutoAsk = null,
  onAudioSaved = null,
  onEvidenceRevoked = null,
  onCustomerGone = null,
  onConversationChange = null,
  onRevoked = null,
  onOpenHistory = null,
  onOpenPicker = null,
  toolbarSlot = null,
  showInlineHeader = false,
  isInsideDrawer = false,
}) {
  const cid = typeof customerId === 'string' && customerId.trim() ? customerId.trim() : null;
  const unlinked = !cid && coachMode === 'reply';
  const tempEnabled = unlinked && canUploadTempScreenshot && !readOnly;
  const tempShots = [];
  const tempToken = unlinked ? currentToken() : null;
  let ocrCtrl = null;
  let previewId = null;
  const scope = new AbortController();
  const signal = scope.signal;
  if (parentSignal?.aborted) scope.abort();
  else parentSignal?.addEventListener('abort', () => scope.abort(), { once: true });

  let messages = [];
  let conversationId = '';
  let suggestions = [];
  let profileGap = null;
  const batches = [];
  const contextBatches = [];
  const draftChoiceMap = new Map();
  const planReceiptMap = new Map();
  const msgNodes = new Map();

  let running = false;
  let uploading = false;
  let locked = restrictedReason || '';
  let gone = false;
  let revoked = false;
  let generation = 1;
  let stickBottom = true;
  let composing = false;
  let attachOpen = false;
  let pasteOpen = false;
  let streamCtrl = null;
  let sugCtrl = null;
  let staleCtrl = null;
  let prevMediaRev = getPlanData()?.mediaRevision ?? null;
  let latchedRev = null;
  let pendingStaleSync = false;
  let receiptText = '';
  let noticeState = null;
  let voiceDraft = false;
  const voice = createCoachVoice();
  signal.addEventListener('abort', voice.cancel, { once: true });

  const live = () => !signal.aborted;
  // 切到别的客户时页面会整体重建；仍停在本页说明没读到当前联系人，要说清楚为什么没反应。
  async function contactConfirmed() {
    if (!verifyContact || await verifyContact()) return true;
    if (live()) setNotice('没有确认到当前客户，请回到与客户的单聊后重试。', true);
    return false;
  }

  const root = element('div', undefined, 'mc-chat' + (isInsideDrawer ? ' is-drawer' : ''));

  // 可选：抽屉内顶条（历史对话 + 新对话）
  let inlineHistoryBtn = null;
  let inlineNewBtn = null;
  if (showInlineHeader) {
    const bar = element('div', undefined, 'mc-chat-inline-bar');
    bar.append(element('span', customerName ? '与军师聊「' + customerName + '」' : 'AI 军师', 'mc-chat-inline-title'));
    const ops = element('div', undefined, 'mc-chat-inline-ops');
    inlineHistoryBtn = actionButton('', () => onOpenHistory?.());
    inlineHistoryBtn.className = 'mc-icon-btn';
    inlineHistoryBtn.setAttribute('aria-label', '历史对话');
    inlineHistoryBtn.title = '历史对话';
    inlineHistoryBtn.append(iconSvg('history', 17));
    inlineNewBtn = actionButton('', () => startNewChat());
    inlineNewBtn.className = 'mc-icon-btn';
    inlineNewBtn.setAttribute('aria-label', '新对话');
    inlineNewBtn.title = '新对话';
    inlineNewBtn.append(iconSvg('plus', 17));
    ops.append(inlineHistoryBtn, inlineNewBtn);
    bar.append(ops);
    root.append(bar);
  }
  if (toolbarSlot) root.append(toolbarSlot);

  // 消息流区域
  const streamWrap = element('div', undefined, 'mc-stream');
  streamWrap.setAttribute('role', 'log');
  streamWrap.setAttribute('aria-live', 'polite');
  streamWrap.setAttribute('aria-relevant', 'additions text');
  streamWrap.setAttribute('aria-label', '军师对话记录');
  const streamInner = element('div', undefined, 'mc-stream-inner');
  streamWrap.append(streamInner);

  const jumpBtn = actionButton('', () => {
    stickBottom = true;
    jumpBtn.hidden = true;
    streamWrap.scrollTop = streamWrap.scrollHeight || 0;
  });
  jumpBtn.className = 'mc-jump-bottom';
  jumpBtn.hidden = true;
  jumpBtn.append(iconSvg('chevDown', 14), element('span', '回到底部'));

  streamWrap.addEventListener('scroll', () => {
    const sh = Number(streamWrap.scrollHeight) || 0;
    const st = Number(streamWrap.scrollTop) || 0;
    const ch = Number(streamWrap.clientHeight) || 0;
    const nearBottom = sh <= ch || (sh - st - ch) <= 48;
    stickBottom = nearBottom;
    jumpBtn.hidden = nearBottom || !messages.length;
  });

  // 底部输入区
  const dock = element('div', undefined, 'mc-dock');

  const shotSlot = element('div', undefined, 'mc-shot-slot');
  const receiptSlot = element('div', undefined, 'mc-receipt-slot');
  receiptSlot.hidden = true;

  // H5 推荐问题紧跟空态标题。企微侧栏保留输入区横向列表。
  const showQuestionCards = !cid || Boolean(onOpenPicker);
  const suggestionsWrap = element('div', undefined, 'mc-suggestions');
  suggestionsWrap.setAttribute('role', 'region');
  suggestionsWrap.setAttribute('aria-label', '推荐问题');
  suggestionsWrap.hidden = true;

  // 粘贴聊天文本抽屉（点附件菜单后展开）
  const pastePanel = element('div', undefined, 'mc-paste-panel');
  pastePanel.hidden = true;
  const pasteHead = element('div', undefined, 'mc-paste-head');
  const pasteTitle = element('strong');
  pasteTitle.append(iconSvg('paper', 14), element('span', '粘贴聊天文本'));
  const pasteOps = element('div', undefined, 'mc-paste-ops');
  const pasteCounter = element('small', '0/' + coachLimits.pastedText + ' 字', 'field-count');
  const pasteClearBtn = actionButton('清空', () => {
    pastedInput.value = '';
    syncDraftStore();
    syncPasteUi();
    syncComposerState();
  });
  pasteClearBtn.classList.add('quiet', 'inline-mini-btn');
  const pasteCloseBtn = actionButton('收起', () => {
    pasteOpen = false;
    pastePanel.hidden = true;
  });
  pasteCloseBtn.classList.add('quiet', 'inline-mini-btn');
  pasteOps.append(pasteCounter, pasteClearBtn, pasteCloseBtn);
  pasteHead.append(pasteTitle, pasteOps);
  const pastedInput = element('textarea', undefined, 'mc-paste-input');
  pastedInput.rows = 3;
  pastedInput.placeholder = cid ? '粘贴尚未录入工作台的聊天记录作为本轮参考…' : '粘贴需要参考的对话或文字材料…';
  pastedInput.setAttribute('aria-label', '粘贴聊天文本');
  pastePanel.append(pasteHead, pastedInput);

  // 错误/校验轻提示
  const noticeEl = element('p', '', 'mc-notice');
  noticeEl.hidden = true;

  // 附件标签条（已添加截图/复用历史截图/粘贴文本）
  const attChips = element('div', undefined, 'mc-att-chips');
  attChips.hidden = true;

  // 隐藏文件选择器（复用现有截图与录音流程）
  const imagePicker = element('input');
  Object.assign(imagePicker, { type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true });
  const audioPicker = element('input');
  Object.assign(audioPicker, { type: 'file', accept: mobileAudioAccept + ',.md', hidden: true });

  // 单一附件按钮 + 弹出菜单
  const attachWrap = element('div', undefined, 'mc-attach-wrap');
  const attachBtn = element('button', undefined, 'mc-icon-btn mc-attach-btn');
  attachBtn.type = 'button';
  attachBtn.setAttribute('aria-label', '添加附件');
  attachBtn.setAttribute('aria-haspopup', 'menu');
  attachBtn.setAttribute('aria-expanded', 'false');
  attachBtn.title = '添加附件';
  attachBtn.append(iconSvg('paperclip', 18));

  const attachMenu = element('div', undefined, 'mc-attach-menu');
  attachMenu.setAttribute('role', 'menu');
  attachMenu.setAttribute('aria-label', '添加材料');
  attachMenu.hidden = true;

  const shotMenuItem = element('button', undefined, 'mc-attach-item');
  shotMenuItem.type = 'button';
  shotMenuItem.setAttribute('role', 'menuitem');
  shotMenuItem.append(iconSvg('camera', 16), element('span', '聊天截图'));
  if (!canUploadScreenshot) shotMenuItem.append(element('small', '当前不可用'));
  shotMenuItem.addEventListener('click', () => {
    setAttachOpen(false);
    if (!cid || !canUploadScreenshot || readOnly || running || uploading || locked || gone) return;
    const busyMsg = shotStrip?.blocked?.();
    if (busyMsg) return void toast(busyMsg);
    imagePicker.click();
  });

  const pasteMenuItem = element('button', undefined, 'mc-attach-item');
  pasteMenuItem.type = 'button';
  pasteMenuItem.setAttribute('role', 'menuitem');
  pasteMenuItem.append(iconSvg('paper', 16), element('span', '粘贴聊天文本'));
  function openPaste() {
    setAttachOpen(false);
    if (running || locked || gone) return;
    if (previewId !== null) {
      previewId = null;
      renderAttachmentChips();
    }
    pasteOpen = true;
    pastePanel.hidden = false;
    pastedInput.focus?.();
  }
  pasteMenuItem.addEventListener('click', openPaste);

  if (cid) attachMenu.append(shotMenuItem);
  if (cid && onOpenPicker) {
    const swap = actionButton('切换客户', () => { setAttachOpen(false); onOpenPicker(); });
    swap.className = 'mc-attach-item';
    swap.setAttribute('role', 'menuitem');
    swap.prepend(iconSvg('user', 16));
    attachMenu.append(swap);
  }
  attachMenu.append(pasteMenuItem);

  let audioMenuItem = null;
  if (cid && canUploadRecording && !readOnly) {
    audioMenuItem = element('button', undefined, 'mc-attach-item');
    audioMenuItem.type = 'button';
    audioMenuItem.setAttribute('role', 'menuitem');
    audioMenuItem.append(iconSvg('mic', 16), element('span', '通话录音'));
    audioMenuItem.addEventListener('click', () => {
      setAttachOpen(false);
      if (running || uploading || locked || gone) return;
      audioPicker.click();
    });
    attachMenu.append(audioMenuItem);
  }

  attachBtn.addEventListener('click', () => {
    if (attachBtn.disabled) return;
    setAttachOpen(!attachOpen);
  });
  attachWrap.append(attachBtn, attachMenu);

  // 自动增高多行输入框
  const questionInput = element('textarea', undefined, 'mc-input');
  questionInput.rows = 1;
  questionInput.setAttribute('aria-label', cid ? '向军师提问关于 ' + (customerName || '当前客户') : '向军师提问');
  // 窄侧栏给附件、语音和发送按钮留出空间。
  questionInput.placeholder = cid || unlinked ? '问问怎么回复或推进…' : '输入产品、报价、交付或合规制度问题…';
  if (cid && enablePasteImages) questionInput.title = '支持 Ctrl+V 粘贴聊天截图';

  const voiceBar = element('div', undefined, 'mc-voice-bar');
  voiceBar.hidden = true;
  const voiceStatus = element('span');
  voiceStatus.setAttribute('role', 'status');
  const cancelVoice = element('button', '取消', 'mc-voice-cancel');
  cancelVoice.type = 'button';
  cancelVoice.addEventListener('click', voice.cancel);
  voiceBar.append(voiceStatus, cancelVoice);
  const voiceBtn = element('button', undefined, 'mc-voice-btn');
  voiceBtn.type = 'button';
  voiceBtn.setAttribute('aria-label', '语音输入');
  voiceBtn.append(iconSvg('mic', 19));
  voiceBtn.addEventListener('click', () => {
    if (voiceBtn.disabled || !live() || running || uploading || locked || gone || revoked || readOnly || isContactBlocked()) return;
    if (voice.busy) return void voice.stop();
    const token = currentToken();
    if (!token) return setNotice('登录已失效，请重新登录。', true);
    const path = '/coach/voice-transcribe';
    setNotice('');
    setAttachOpen(false);
    voice.start({
      isCurrent: () => live() && !revoked && !locked && !gone && !isContactBlocked() && currentToken() === token,
      onState(state) {
        if (!live()) return;
        voiceBar.hidden = !state;
        voiceStatus.textContent = state?.label || '';
        const phase = state?.phase || '';
        if (voiceBtn.dataset.phase === phase) return;
        voiceBtn.dataset.phase = phase;
        const recording = phase === 'recording';
        voiceBtn.setAttribute('aria-label', recording ? '停止录音' : '语音输入');
        voiceBtn.replaceChildren(iconSvg(recording ? 'stop' : 'mic', 19));
        syncComposerState();
      },
      async transcribe(body, voiceSignal) {
        const result = await request(path, { method: 'POST', body, contentType: 'audio/wav', token, signal: voiceSignal, timeoutMs: 35000 });
        if (!verifyContact || voiceSignal.aborted) return result;
        const confirmed = await verifyContact();
        if (!confirmed && !voiceSignal.aborted) {
          voice.cancel();
          setNotice('未确认当前客户，请回到对应的单聊后重试。', true);
        }
        return result;
      },
      onText(text) {
        const next = appendVoiceText(questionInput.value, text, coachLimits.question);
        voiceDraft = voiceDraft || next.value !== questionInput.value;
        questionInput.value = next.value;
        resizeTextarea();
        syncComposerState();
        syncDraftStore();
        if (next.truncated) setNotice('提问已达字数上限，部分语音未填入。', true);
        questionInput.focus?.();
      },
      onError(error, message) {
        const { code, status } = error || {};
        const rev = streamRevocation(code);
        if (rev || status === 401 || status === 403 || coachRevokeClearCodes.has(code)) {
          const reason = errorMessageFor(code, '登录或权限已变更，请重新打开军师。');
          clearAndRevoke(code, reason, rev || 'session');
          if (invalidatesSession(status, code, path) || rev === 'session') revokeSession(token, reason);
        } else setNotice(message, true);
      },
    });
  });

  // 发送 / 停止 共用一个位置
  const sendStopBtn = element('button', undefined, 'mc-send-btn');
  sendStopBtn.type = 'submit';
  sendStopBtn.setAttribute('aria-label', '发送');
  sendStopBtn.append(iconSvg('arrowUp', 18));
  sendStopBtn.addEventListener('click', event => {
    if (!running) return;
    event.preventDefault();
    streamCtrl?.abort();
  });

  const qCountHint = element('small', '', 'mc-q-count');
  qCountHint.hidden = true;

  const composerForm = element('form', undefined, 'mc-composer');
  composerForm.setAttribute('aria-label', '向 AI 军师提问');
  composerForm.noValidate = true;

  const composerRow = element('div', undefined, 'mc-composer-row');
  if (cid) composerRow.append(attachWrap);
  composerRow.append(questionInput, voiceBtn, sendStopBtn);
  const tempUpload = actionButton('上传聊天截图', () => imagePicker.click());
  const tempPaste = actionButton('粘贴聊天文本', openPaste);
  const tempBind = onOpenPicker ? actionButton('关联已有客户', onOpenPicker) : null;
  const tempPreview = element('div', undefined, 'mc-temp-preview');
  const truncation = element('small', '截图和聊天文本合计超过 6,000 字，仅发送前 6,000 字。', 'mc-truncation');
  const progress = element('div', undefined, 'mc-ocr-progress');
  if (tempEnabled) {
    progress.setAttribute('role', 'status');
    progress.hidden = true;
    progress.append(element('span', '正在识别聊天截图…'), actionButton('取消识别', () => {
      cancelOcr();
      syncComposerState();
    }));
    const tools = element('div', undefined, 'mc-temp-tools');
    tempUpload.prepend(iconSvg('camera', 15));
    tempPaste.prepend(iconSvg('paper', 15));
    tools.append(tempUpload, tempPaste);
    if (tempBind) {
      tempBind.prepend(iconSvg('user', 15));
      tools.append(tempBind);
    }
    composerForm.append(tools, progress, tempPreview, truncation);
    signal.addEventListener('abort', clearTempShots, { once: true });
  }
  composerForm.append(attChips, voiceBar, composerRow);

  // 企微侧栏底部轻工具行：拖入提示 + 传完截图自动问军师开关（不放进对话页「挖出痛点」）
  const footBar = element('div', undefined, 'mc-dock-foot');
  const lockHint = element('small', undefined, 'mc-foot-hint');
  lockHint.append(iconSvg('lock', 12), element('span', cid ? '未核价草稿不可复制或发送 · 不会自动回复客户' : unlinked ? '临时截图仅用于本次分析，不写入客户档案 · 未核价草稿不可复制或发送' : '仅查知识库，不读取客户资料'));
  footBar.append(lockHint);
  let autoAskCheckbox = null;
  if (autoAskToggle && cid && canUploadScreenshot && !readOnly) {
    const toggleLabel = element('label', undefined, 'mc-auto-ask');
    autoAskCheckbox = element('input');
    autoAskCheckbox.type = 'checkbox';
    autoAskCheckbox.checked = Boolean(autoAskToggle.get());
    autoAskCheckbox.addEventListener('change', () => { autoAskToggle.set(autoAskCheckbox.checked); });
    toggleLabel.append(autoAskCheckbox, element('span', '截图后问军师'));
    footBar.append(toggleLabel);
  }

  dock.append(jumpBtn, shotSlot, receiptSlot);
  if (!showQuestionCards) dock.append(suggestionsWrap);
  dock.append(pastePanel, noticeEl, composerForm, footBar);
  if (cid || tempEnabled) dock.append(imagePicker);
  if (cid) dock.append(audioPicker);
  root.append(streamWrap, dock);

  // 后台截图识别状态条
  const shotStrip = cid && canUploadScreenshot && !readOnly
    ? shotJobStrip({
      request,
      customerId: cid,
      customerName: customerName || '客户',
      signal,
      onReceipt: receipt => void afterScreenshots(receipt),
      onEvidenceRevoked: batchId => handleEvidenceRevoked(batchId),
    })
    : null;
  if (shotStrip) shotSlot.append(shotStrip.root);

  // 恢复未发送的输入
  if (draftStore && draftKey && !locked && !readOnly && !isContactBlocked()) {
    const saved = draftStore.get(draftKey);
    if (saved) {
      voiceDraft = Boolean(saved.voiceDraft && saved.question);
      if (typeof saved.question === 'string' && saved.question) questionInput.value = saved.question;
      if (typeof saved.pasted === 'string' && saved.pasted) {
        pastedInput.value = saved.pasted;
        pasteOpen = true;
        pastePanel.hidden = false;
      }
    }
  }

  function setAttachOpen(open) {
    attachOpen = Boolean(open);
    attachMenu.hidden = !attachOpen;
    attachBtn.setAttribute('aria-expanded', String(attachOpen));
  }

  function resizeTextarea() {
    if (!questionInput.style) return;
    questionInput.style.height = 'auto';
    if (questionInput.value) {
      const sh = Number(questionInput.scrollHeight) || 40;
      questionInput.style.height = Math.max(40, Math.min(sh, 132)) + 'px';
    }
  }

  function syncDraftStore() {
    if (!questionInput.value) voiceDraft = false;
    if (!draftStore || !draftKey) return;
    if (locked || gone || revoked || readOnly || isContactBlocked()) {
      draftStore.delete(draftKey);
      return;
    }
    const q = questionInput.value;
    const p = pastedInput.value;
    if (q || p) draftStore.set(draftKey, { question: q, pasted: p, ...(voiceDraft && { voiceDraft: true }) });
    else draftStore.delete(draftKey);
  }

  function syncPasteUi() {
    const len = draftLength(pastedInput.value);
    pasteCounter.textContent = len + '/' + coachLimits.pastedText + ' 字';
    pasteCounter.classList?.toggle?.('over', len > coachLimits.pastedText);
    pasteClearBtn.hidden = !pastedInput.value;
    renderAttachmentChips();
  }

  function setNotice(text, isError = false) {
    noticeState = text ? { text, error: isError } : null;
    if (!noticeState) {
      noticeEl.hidden = true;
      noticeEl.textContent = '';
      noticeEl.removeAttribute?.('role');
      return;
    }
    noticeEl.hidden = false;
    noticeEl.dataset.error = isError ? 'true' : 'false';
    noticeEl.setAttribute('role', isError ? 'alert' : 'status');
    noticeEl.textContent = noticeState.text;
  }

  function renderReceipt() {
    receiptSlot.replaceChildren();
    if (!receiptText) {
      receiptSlot.hidden = true;
      return;
    }
    receiptSlot.hidden = false;
    const bar = element('div', undefined, 'sidebar-receipt');
    bar.setAttribute('role', 'status');
    bar.append(iconSvg('check', 13), element('span', receiptText));
    receiptSlot.append(bar);
  }

  function renderAttachmentChips() {
    attChips.replaceChildren();
    const disabled = running || uploading || Boolean(locked) || gone;
    if (tempEnabled) {
      const preview = tempShots.find(shot => shot.id === previewId);
      tempPreview.hidden = !preview;
      tempPreview.textContent = preview?.text || '';
      truncation.hidden = !mergeCoachTempScreenshots(tempShots, pastedInput.value).truncated;
      tempShots.forEach((shot, i) => {
        const chip = element('span', undefined, 'mc-att-chip');
        const open = actionButton('临时截图（' + shot.messageCount + ' 条对话）', () => {
          pasteOpen = false;
          pastePanel.hidden = true;
          previewId = previewId === shot.id ? null : shot.id;
          renderAttachmentChips();
        });
        open.className = 'mc-att-chip-open';
        open.setAttribute('aria-expanded', String(previewId === shot.id));
        const rm = actionButton('×', () => {
          tempShots.splice(i, 1);
          syncComposerState();
        });
        rm.className = 'chip-remove';
        rm.setAttribute('aria-label', '移除临时截图 ' + (i + 1));
        rm.disabled = disabled;
        chip.append(open, rm);
        attChips.append(chip);
      });
    }
    if (cid && contextBatches.length) {
      const chip = element('span', undefined, 'mc-att-chip');
      chip.append(iconSvg('camera', 12), element('span', '复用截图 ' + contextBatches.length + ' 批'));
      const rm = element('button', '×', 'chip-remove');
      rm.type = 'button';
      rm.disabled = disabled;
      rm.setAttribute('aria-label', '移除历史截图');
      rm.addEventListener('click', () => { contextBatches.length = 0; renderAttachmentChips(); syncComposerState(); });
      chip.append(rm);
      attChips.append(chip);
    }
    if (cid) {
      batches.forEach((batch, idx) => {
        const chip = element('span', undefined, 'mc-att-chip');
        chip.append(iconSvg('camera', 12), element('span', '截图 ' + batch.count + ' 条'));
        const rm = element('button', '×', 'chip-remove');
        rm.type = 'button';
        rm.disabled = disabled;
        rm.setAttribute('aria-label', '移除这批截图');
        rm.addEventListener('click', () => { batches.splice(idx, 1); renderAttachmentChips(); syncComposerState(); });
        chip.append(rm);
        attChips.append(chip);
      });
    }
    if (pastedInput.value.trim()) {
      const len = draftLength(pastedInput.value);
      const chip = element('span', undefined, 'mc-att-chip');
      const openBtn = element('button', '聊天文本 ' + len + ' 字', 'mc-att-chip-open');
      openBtn.type = 'button';
      openBtn.addEventListener('click', openPaste);
      const rm = element('button', '×', 'chip-remove');
      rm.type = 'button';
      rm.disabled = disabled;
      rm.setAttribute('aria-label', '移除粘贴文本');
      rm.addEventListener('click', () => { pastedInput.value = ''; syncDraftStore(); syncPasteUi(); syncComposerState(); });
      chip.append(iconSvg('paper', 12), openBtn, rm);
      attChips.append(chip);
    }
    attChips.hidden = !attChips.childElementCount;
  }

  function renderSuggestions() {
    suggestionsWrap.replaceChildren();
    if (locked || gone || messages.length > 0 || (!suggestions.length && !profileGap)) {
      suggestionsWrap.hidden = true;
      return;
    }
    suggestionsWrap.hidden = false;
    const list = element('div', undefined, 'mc-suggestions-list');
    for (const item of profileGap ? [...suggestions.slice(0, 3), profileGap] : suggestions) {
      const chip = element('button', item.label || item.question, 'mc-sug-chip');
      chip.type = 'button';
      chip.disabled = running || uploading || voice.busy || Boolean(locked) || gone;
      chip.title = item.question;
      chip.addEventListener('click', () => {
        void sendTurn({ overrideQuestion: item.question, suggestionId: item.id });
      });
      list.append(chip);
    }
    suggestionsWrap.append(list);
  }

  function syncComposerState() {
    const blockedNow = Boolean(locked) || gone || revoked || readOnly || isContactBlocked();
    voiceBtn.disabled = blockedNow || running || uploading || (voice.busy && voiceBtn.dataset.phase !== 'recording');
    dock.hidden = blockedNow;
    if (inlineHistoryBtn) inlineHistoryBtn.disabled = Boolean(revoked || gone);
    if (inlineNewBtn) inlineNewBtn.disabled = Boolean(blockedNow);
    if (blockedNow) {
      voice.cancel();
      setAttachOpen(false);
      return;
    }
    const qLen = draftLength(questionInput.value);
    const pLen = draftLength(pastedInput.value);
    const overLimit = qLen > coachLimits.question || (!unlinked && pLen > coachLimits.pastedText);
    const hasInput = Boolean(questionInput.value.trim() || pastedInput.value.trim() || tempShots.length || (cid && (batches.length || contextBatches.length)));

    if (qLen > 1500) {
      qCountHint.hidden = false;
      qCountHint.textContent = qLen + '/' + coachLimits.question;
      qCountHint.classList?.toggle?.('over', qLen > coachLimits.question);
      if (!composerForm.contains?.(qCountHint)) composerForm.append(qCountHint);
    } else {
      qCountHint.hidden = true;
    }

    questionInput.disabled = running;
    pastedInput.disabled = running;
    attachBtn.disabled = running || uploading || voice.busy;
    shotMenuItem.disabled = running || uploading || !cid || !canUploadScreenshot || readOnly;
    pasteMenuItem.disabled = running;
    if (tempEnabled) {
      tempUpload.disabled = attachBtn.disabled || tempShots.length >= coachMaxTempScreenshots;
      tempPaste.disabled = running;
      if (tempBind) tempBind.disabled = running;
    }
    if (audioMenuItem) audioMenuItem.disabled = running || uploading || !cid || !canUploadRecording || readOnly;

    if (running) {
      sendStopBtn.type = 'button';
      sendStopBtn.disabled = false;
      sendStopBtn.dataset.mode = 'stop';
      sendStopBtn.setAttribute('aria-label', '停止生成');
      sendStopBtn.title = '停止生成';
      sendStopBtn.replaceChildren(iconSvg('stop', 16));
    } else {
      sendStopBtn.type = 'submit';
      sendStopBtn.disabled = uploading || voice.busy || !hasInput || overLimit;
      sendStopBtn.dataset.mode = 'send';
      sendStopBtn.setAttribute('aria-label', '发送');
      sendStopBtn.title = '发送';
      sendStopBtn.replaceChildren(iconSvg('arrowUp', 18));
    }
    renderSuggestions();
    renderAttachmentChips();
  }

  function scrollToBottomIfStuck() {
    if (stickBottom) streamWrap.scrollTop = streamWrap.scrollHeight || 0;
  }

  function buildUserBubble(msg) {
    const article = element('article', undefined, 'mc-msg mc-msg-user');
    article.setAttribute('aria-label', '我的提问');
    const bubble = element('div', undefined, 'mc-bubble mc-bubble-user');
    const pastedChars = Number(msg.attachments?.pastedChars) || 0;
    const screenshotCount = Number(msg.attachments?.screenshotCount) || 0;
    if (pastedChars > 0 || screenshotCount > 0) {
      const att = element('div', undefined, 'mc-msg-att');
      if (screenshotCount > 0) {
        const tag = element('span', undefined, 'mc-att-pill is-shot');
        tag.append(iconSvg('camera', 12), element('span', '附截图 ' + screenshotCount + ' 批'));
        att.append(tag);
      }
      if (pastedChars > 0) {
        const tag = element('span', undefined, 'mc-att-pill');
        tag.append(iconSvg('paper', 12), element('span', '附聊天文本 ' + pastedChars + ' 字'));
        att.append(tag);
      }
      bubble.append(att);
    }
    const body = String(msg.text || '').trim();
    bubble.append(element('p', body ? msg.text : '已发送附带材料', 'mc-msg-text' + (body ? '' : ' is-muted')));
    article.append(bubble);
    return article;
  }

  function buildDraftCard(msg, validDrafts, answerCitations, isLatest, effectiveStale) {
    const prevChoice = draftChoiceMap.get(msg.id) || 0;
    const safeIndex = prevChoice % validDrafts.length;
    const selected = validDrafts[safeIndex];
    const draftKeyId = selected.id || String(safeIndex);
    const draftText = coachDraftPlainText(selected.text);
    const msgReceipts = planReceiptMap.get(msg.id) || {};
    const savedReceipt = msgReceipts[draftKeyId] || null;
    const livePlan = getPlanData();
    const booked = savedReceipt && (livePlan?.items?.find(item => item.id === savedReceipt.id) || savedReceipt);

    const priceBlocked = coachDraftNeedsPriceCheck(selected) ||
      (draftText !== selected.text && coachDraftNeedsPriceCheck({ ...selected, text: draftText }));
    const warnings = [...new Set([
      ...(Array.isArray(selected.warnings) ? selected.warnings : []),
      ...(Array.isArray(selected.redline) ? selected.redline : []),
    ].map(coachWarningText).filter(Boolean))];
    const canSwap = validDrafts.length > 1 || (isLatest && !locked && !running && !effectiveStale);
    const draftCitations = coachResolveCitations(msg.knowledge, selected.refs);
    const showDraftCitations = draftCitations.length > 0 && !coachSameCitations(draftCitations, answerCitations);

    const card = element('article', undefined, 'mc-draft');
    card.setAttribute('aria-label', '回复草稿');
    if (effectiveStale) card.dataset.stale = 'true';

    const head = element('div', undefined, 'mc-draft-head');
    const titleGroup = element('div', undefined, 'mc-draft-title');
    titleGroup.append(element('strong', '回复草稿'));
    if (validDrafts.length > 1) titleGroup.append(element('span', (safeIndex + 1) + ' / ' + validDrafts.length, 'mc-draft-idx'));
    titleGroup.append(element('small', draftLength(draftText) + ' 字'));
    head.append(titleGroup);
    card.append(head);

    if (warnings.length) {
      const warn = element('div', undefined, 'redline-warn-bar');
      warn.setAttribute('role', 'alert');
      warn.append(iconSvg('shield', 13), element('span', '发送前请核对：' + warnings.join('；')));
      card.append(warn);
    }

    const bodyEl = element('p', draftText, 'mc-draft-text');
    card.append(bodyEl);

    if (showDraftCitations) {
      const citeNode = coachCitationsNode(draftCitations);
      if (citeNode) card.append(citeNode);
    }

    const ops = element('div', undefined, 'mc-draft-ops');
    if (effectiveStale) {
      ops.append(element('span', '材料已失效 · 不可复制', 'mc-pill-warn'));
    } else if (priceBlocked) {
      const warn = element('div', undefined, 'redline-warn-bar mc-price-warn');
      warn.append(iconSvg('shield', 13), element('span', '待核价 · 请核对产品与价格依据，暂不可复制、发送或转计划'));
      card.append(warn);
    } else {
      if (wecomSendText && !readOnly && !isContactBlocked()) {
        const sendBtn = actionButton('发到聊天', async () => {
          if (sendBtn.disabled) return;
          sendBtn.disabled = true;
          try {
            const confirmed = await pageConfirm(
              '将直接发送到「' + (customerName || '当前客户') + '」的单聊会话，发送前请核对收件人与内容：\n\n' + draftText,
              { title: '确认发送到当前聊天', okLabel: '确认发送', signal }
            );
            if (!confirmed || signal.aborted || locked || gone || revoked || isContactBlocked() ||
                msg.stale === true || priceBlocked || !bodyEl.isConnected) return;
            if (!await contactConfirmed()) return;
            if (signal.aborted || locked || gone || revoked || isContactBlocked() ||
                msg.stale === true || !bodyEl.isConnected) return;
            sendBtn.textContent = '正在发送…';
            await wecomSendText(draftText);
            if (!signal.aborted && bodyEl.isConnected) {
              toast('已发送到当前聊天');
              onPostSendFollowup?.(card);
            }
          } catch (err) {
            if (!signal.aborted && bodyEl.isConnected) toast(err?.message || '发送失败');
          } finally {
            sendBtn.disabled = false;
            sendBtn.textContent = '发到聊天';
          }
        });
        sendBtn.classList.add('primary', 'mc-draft-btn');
        ops.append(sendBtn);
      }

      const copyBtn = actionButton('复制', async () => {
        if (signal.aborted || locked || gone || revoked || isContactBlocked() || msg.stale === true || priceBlocked || !bodyEl.isConnected) return;
        const status = await copyDraftText(draftText, navigator.clipboard, () => {
          if (signal.aborted || !bodyEl.isConnected || typeof document.createRange !== 'function') return;
          const range = document.createRange();
          range.selectNodeContents(bodyEl);
          const selection = window.getSelection?.();
          selection?.removeAllRanges?.();
          selection?.addRange?.(range);
        });
        if (!signal.aborted && bodyEl.isConnected) {
          toast(status === 'copied' ? '已复制' : '已选中，请长按复制');
        }
      });
      copyBtn.classList.add('mc-draft-btn');
      if (!wecomSendText) copyBtn.classList.add('primary');
      ops.append(copyBtn);

      if (cid && onCreatePlan && canCreatePlan() && !booked) {
        const planBtn = actionButton('转为内部计划', () => {
          if (signal.aborted || locked || gone || revoked || isContactBlocked() || msg.stale === true || priceBlocked || !canCreatePlan()) {
            if (!signal.aborted) toast('客户状态已变化，请重新核对。');
            return;
          }
          onCreatePlan(draftText, created => {
            if (!created || signal.aborted || locked || gone || revoked || isContactBlocked()) return;
            const current = planReceiptMap.get(msg.id) || {};
            planReceiptMap.set(msg.id, { ...current, [draftKeyId]: created });
            updateSingleMessage(msg);
          });
        });
        planBtn.classList.add('mc-draft-btn');
        ops.append(planBtn);
      }
    }

    if (canSwap) {
      const swapBtn = actionButton('换一条', () => {
        if (validDrafts.length > 1) {
          draftChoiceMap.set(msg.id, (safeIndex + 1) % validDrafts.length);
          updateSingleMessage(msg);
        } else if (isLatest && !locked && !running && !effectiveStale) {
          void sendTurn({ overrideQuestion: '请换一个角度，重新写一条更自然的回复草稿。' });
        }
      });
      swapBtn.classList.add('mc-draft-btn');
      ops.append(swapBtn);
    }

    if (ops.childElementCount) card.append(ops);

    if (booked) {
      const saved = element('div', undefined, 'mc-saved-plan');
      saved.setAttribute('role', 'status');
      const line = element('div', undefined, 'mc-saved-head');
      const okLabel = element('strong', undefined, 'mc-ok');
      okLabel.append(iconSvg('check', 14), element('span',
        booked.state === 'cancel' ? '计划已取消' : booked.state === 'done' ? '计划已完成' : '已转为内部计划'));
      line.append(okLabel);
      if (onViewPlan) {
        const viewBtn = actionButton('查看计划', () => onViewPlan());
        viewBtn.classList.add('quiet', 'inline-mini-btn');
        line.append(viewBtn);
      }
      saved.append(line, element('p', booked.title || ''));
      card.append(saved);
    }

    return card;
  }

  function buildAssistantBubble(msg, isLatest) {
    const effectiveStale = msg.stale === true;
    const streaming = msg.status === 'streaming';
    const failed = msg.status === 'error';
    const done = msg.status === 'done';
    const liveRev = getPlanData()?.mediaRevision;
    const hasNewMaterial = Boolean(!effectiveStale && done && cid &&
      msg.mediaRevision != null && liveRev != null && msg.mediaRevision !== liveRev);

    const answerText = done ? String(msg.text || '') : String(msg.streamingText || '');
    const plainAnswerText = done ? coachMarkdownToPlainText(answerText) : answerText;
    const answerPriceBlocked = done && (
      coachDraftNeedsPriceCheck({ text: answerText, priceVerification: msg.priceVerification }) ||
      (plainAnswerText !== answerText && coachDraftNeedsPriceCheck({ text: plainAnswerText, priceVerification: msg.priceVerification }))
    );
    const validDrafts = done
      ? (Array.isArray(msg.drafts) ? msg.drafts : []).filter(d => typeof d?.text === 'string' && coachDraftPlainText(d.text).length > 0)
      : [];
    const answerCitations = done ? coachResolveCitations(msg.knowledge, msg.refs) : [];
    const isOfficialDirect = done && !effectiveStale && !answerPriceBlocked && coachIsOfficialDirect(msg);
    const knowledgeNote = done && msg.knowledgeStatus && msg.knowledgeStatus !== 'matched'
      ? (msg.knowledgeStatus === 'partial'
        ? '仅参考了部分知识库资料，请核对后使用。'
        : coachIsNoKnowledgeFallback(answerText, plainAnswerText, { citationsCount: answerCitations.length, draftsCount: validDrafts.length })
          ? ''
          : '暂无已匹配的知识库依据，请核对后使用。')
      : '';

    const article = element('article', undefined, 'mc-msg mc-msg-ai');
    article.setAttribute('aria-label', '军师回答');
    const avatar = element('div', undefined, 'mc-ai-avatar');
    avatar.setAttribute('aria-hidden', 'true');
    avatar.append(iconSvg('sparkles', 15));

    const bubble = element('div', undefined, 'mc-bubble mc-bubble-ai');
    if (effectiveStale) bubble.dataset.stale = 'true';

    if (streaming) {
      const statusRow = element('div', undefined, 'mc-stream-status');
      statusRow.setAttribute('role', 'status');
      statusRow.append(element('i', undefined, 'mobile-spinner'), element('span', coachStageLabels[msg.stage] || '正在思考…'));
      bubble.append(statusRow);
    }

    if (effectiveStale && done) {
      const staleNote = element('div', undefined, 'mc-stale-note');
      staleNote.setAttribute('role', 'status');
      staleNote.append(iconSvg('info', 14), element('span', '依据的材料已变更，本条仅供参考，不能复制、发送或转计划。'));
      bubble.append(staleNote);
    }

    if (isOfficialDirect) {
      const directBadge = element('div', undefined, 'mc-direct-badge');
      directBadge.setAttribute('data-answer-mode', 'official_direct');
      directBadge.append(
        element('span', '官方知识直出', 'mc-direct-pill'),
        element('span', answerCitations.length ? '已核对 ' + answerCitations.length + ' 份官方出处' : '官方核准口径', 'mc-direct-meta'),
      );
      bubble.append(directBadge);
    }

    if (answerText.trim()) {
      const mdWrap = element('div', undefined, 'mc-md' + (failed ? ' is-dim' : ''));
      mdWrap.append(...coachRenderMarkdownDom(answerText, { streaming }));
      bubble.append(mdWrap);

      if (done) {
        const answerBar = element('div', undefined, 'mc-answer-bar');
        if (effectiveStale) {
          answerBar.append(element('span', '材料已失效 · 不可复制', 'mc-pill-warn'));
        } else if (answerPriceBlocked) {
          answerBar.append(element('span', '待核价 · 暂停复制', 'mc-pill-warn'));
        } else {
          const copyAnsBtn = actionButton('复制回答', async () => {
            if (signal.aborted || locked || gone || revoked || isContactBlocked() || msg.stale === true || answerPriceBlocked || !mdWrap.isConnected) return;
            const status = await copyDraftText(plainAnswerText, navigator.clipboard, () => {
              if (signal.aborted || !mdWrap.isConnected || typeof document.createRange !== 'function') return;
              const range = document.createRange();
              range.selectNodeContents(mdWrap);
              const selection = window.getSelection?.();
              selection?.removeAllRanges?.();
              selection?.addRange?.(range);
            });
            if (!signal.aborted && mdWrap.isConnected) {
              toast(status === 'copied' ? '已复制回答' : '已选中，请长按复制');
            }
          });
          copyAnsBtn.classList.add('quiet', 'mc-copy-ans');
          answerBar.append(copyAnsBtn);
        }
        bubble.append(answerBar);
      }
    }

    if (done && validDrafts.length) {
      bubble.append(buildDraftCard(msg, validDrafts, answerCitations, isLatest, effectiveStale));
    }

    if (done && answerCitations.length) {
      const citeNode = coachCitationsNode(answerCitations);
      if (citeNode) bubble.append(citeNode);
    }

    if (hasNewMaterial) {
      const note = element('small', undefined, 'mc-note-line');
      note.append(iconSvg('info', 13), element('span', '此后有新沟通材料，如需结合最新内容可继续提问。'));
      bubble.append(note);
    }
    if (done && msg.invalidatedReason) {
      const note = element('small', undefined, 'mc-note-line');
      note.append(iconSvg('info', 13), element('span', '沟通材料已变化，本次已按最新资料回答。'));
      bubble.append(note);
    }
    if (done && msg.missingCalls > 0) {
      const note = element('small', undefined, 'mc-note-line is-warn');
      note.append(iconSvg('alert', 13), element('span', '有 ' + msg.missingCalls + ' 次通话缺少完整转写，涉及约定请先核实。'));
      bubble.append(note);
    }
    if (knowledgeNote) {
      const note = element('small', undefined, 'mc-note-line');
      note.append(iconSvg('info', 13), element('span', knowledgeNote));
      bubble.append(note);
    }

    if (failed) {
      const errBox = element('div', undefined, 'mc-error-box');
      const errMsg = element('p', msg.error?.message || '生成未完成，请重试。');
      errMsg.setAttribute('role', 'alert');
      errBox.append(errMsg);
      if (!locked && !gone && !running) {
        const retryBtn = actionButton('重试', () => void sendTurn({ retryMsg: msg }));
        retryBtn.classList.add('mc-retry-btn');
        errBox.append(retryBtn);
      }
      bubble.append(errBox);
    }

    article.append(avatar, bubble);
    return article;
  }

  function buildDividerNode(msg) {
    const div = element('div', undefined, 'mc-divider');
    div.setAttribute('role', 'status');
    div.append(element('span', msg.text));
    return div;
  }

  function lastAssistantMessageId() {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i].role === 'assistant') return messages[i].id;
    }
    return '';
  }

  function updateSingleMessage(msg) {
    const existing = msgNodes.get(msg.id);
    if (!existing) {
      renderStream();
      return;
    }
    const isLatest = msg.id === lastAssistantMessageId();
    const nextNode = msg.role === 'divider'
      ? buildDividerNode(msg)
      : msg.role === 'user'
        ? buildUserBubble(msg)
        : buildAssistantBubble(msg, isLatest);
    msgNodes.set(msg.id, nextNode);
    if (typeof existing.replaceWith === 'function') {
      existing.replaceWith(nextNode);
    } else {
      const idx = streamInner.children ? Array.from(streamInner.children).indexOf(existing) : -1;
      if (idx >= 0) {
        streamInner.children[idx] = nextNode;
        nextNode.parent = streamInner;
      } else {
        renderStream();
        return;
      }
    }
    scrollToBottomIfStuck();
  }

  function renderStream() {
    msgNodes.clear();
    streamInner.replaceChildren();
    if (gone) {
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      card.append(element('strong', '无法继续提问'),
        element('p', '这位客户已不在你名下，或已转交给别人。请刷新客户列表。'));
      streamInner.append(card);
      jumpBtn.hidden = true;
      return;
    }
    if (transitionNote) {
      const banner = element('div', undefined, 'mc-transition');
      banner.setAttribute('role', 'status');
      banner.append(iconSvg('info', 13), element('span', transitionNote));
      streamInner.append(banner);
    }
    if (locked) {
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      card.append(element('strong', '暂不可使用 AI 军师'), element('p', locked));
      streamInner.append(card);
      jumpBtn.hidden = true;
      return;
    }
    if (!messages.length) {
      const empty = element('div', undefined, 'mc-empty');
      const iconBox = element('div', undefined, 'mc-empty-icon');
      iconBox.setAttribute('aria-hidden', 'true');
      iconBox.append(iconSvg('sparkles', 20));
      empty.append(
        iconBox,
        element('h2', cid ? '和军师聊聊「' + (customerName || '当前客户') + '」' : unlinked ? '直接上传聊天截图，或输入对话帮你出话术' : '想核对哪项业务？'),
        element('p', cid
          ? '可以问如何破冰、回应顾虑或约定下一步。'
          : unlinked ? '每轮最多 4 张，识别后可预览，确认发送再分析。' : '查官方口径、适用条件和原文出处。')
      );
      if (tempEnabled) {
        empty.classList.add('mc-temp-empty');
        if (recentSlot) empty.append(recentSlot);
      }
      streamInner.append(empty);
      if (showQuestionCards) streamInner.append(suggestionsWrap);
      jumpBtn.hidden = true;
      return;
    }
    const latestAiId = lastAssistantMessageId();
    for (const msg of messages) {
      const node = msg.role === 'divider'
        ? buildDividerNode(msg)
        : msg.role === 'user'
          ? buildUserBubble(msg)
          : buildAssistantBubble(msg, msg.id === latestAiId);
      msgNodes.set(msg.id, node);
      streamInner.append(node);
    }
    scrollToBottomIfStuck();
  }

  function clearAndRevoke(code, message, kind) {
    voice.cancel();
    clearTempShots();
    voiceDraft = false;
    streamCtrl?.abort();
    streamCtrl = null;
    sugCtrl?.abort();
    sugCtrl = null;
    staleCtrl?.abort();
    staleCtrl = null;
    pendingStaleSync = false;
    if (revoked) return;
    revoked = true;
    generation += 1;
    running = false;
    messages = [];
    conversationId = '';
    suggestions = [];
    batches.length = 0;
    contextBatches.length = 0;
    questionInput.value = '';
    pastedInput.value = '';
    pasteOpen = false;
    pastePanel.hidden = true;
    setAttachOpen(false);
    setNotice('');
    receiptText = '';
    renderReceipt();
    draftStore?.delete?.(draftKey);
    onConversationChange?.('');
    if (kind === 'customer') {
      gone = true;
      onCustomerGone?.();
    } else {
      locked = message || errorMessageFor(code, '当前会话或权限已变更，暂不可使用 AI 军师。');
    }
    onRevoked?.(code, locked);
    renderStream();
    syncComposerState();
  }

  async function syncConversationStale(targetConvId) {
    if (!cid || !targetConvId || !live() || revoked || locked || gone) return;
    const reqGen = generation;
    staleCtrl?.abort();
    const ctrl = new AbortController();
    staleCtrl = ctrl;
    const onScopeAbort = () => ctrl.abort();
    signal.addEventListener('abort', onScopeAbort, { once: true });
    try {
      const res = await request('/coach/conversations/' + encodeURIComponent(targetConvId), { signal: ctrl.signal });
      if (ctrl.signal.aborted || !live() || revoked || reqGen !== generation) return;
      if (!res || res.conversationId !== targetConvId || (res.customerId || null) !== cid || !Array.isArray(res.messages)) return;
      const staleById = new Map();
      for (const item of res.messages) {
        if (item && item.role === 'assistant' && item.messageId != null) {
          staleById.set(String(item.messageId), item.stale === true);
        }
      }
      if (!staleById.size) return;
      for (const msg of messages) {
        if (msg.role !== 'assistant' || msg.status !== 'done') continue;
        const key = msg.messageId ? String(msg.messageId) : '';
        if (!key || !staleById.has(key)) continue;
        const serverStale = staleById.get(key);
        if (Boolean(msg.stale) !== serverStale) {
          msg.stale = serverStale;
          updateSingleMessage(msg);
        }
      }
    } catch (failure) {
      if (ctrl.signal.aborted || !live() || revoked) return;
      const code = failure?.code;
      const rev = streamRevocation(code);
      if (rev === 'customer') clearAndRevoke(code, failure.message, 'customer');
      else if (rev === 'session') {
        const tok = currentToken();
        clearAndRevoke(code, failure.message, 'session');
        revokeSession(tok, failure.message);
      } else if (coachRevokeClearCodes.has(code)) {
        clearAndRevoke(code, failure.message, 'session');
      }
      // 其余临时不可达错误静默保留既有每条消息的 stale 状态
    } finally {
      signal.removeEventListener('abort', onScopeAbort);
      if (staleCtrl === ctrl) staleCtrl = null;
    }
  }

  async function loadProfileGap() {
    try {
      const profile = await request('/customers/' + encodeURIComponent(cid) + '/profile', { signal });
      if (!live() || revoked || !profile?.groups || (profile.id && profile.id !== cid)) return;
      const { missing } = profilePartitionGroups(profile.groups);
      const gap = ['decision', 'budget', 'needs', 'scale'].map(key => missing.find(item => item.key === key)).find(Boolean);
      if (!gap) return;
      profileGap = { label: '怎么问' + gap.label + '？', question: '请结合现有画像，用自然不生硬的方式向客户了解「' + gap.label + '」，不要像查户口' };
      renderSuggestions();
    } catch (error) {
      if (!live() || revoked) return;
      const kind = streamRevocation(error.code);
      if (kind || coachRevokeClearCodes.has(error.code)) {
        const token = currentToken();
        clearAndRevoke(error.code, error.message, kind || 'session');
        if (kind === 'session') revokeSession(token, error.message);
      }
    }
  }

  async function loadSuggestions() {
    if (locked || gone || revoked || readOnly || isContactBlocked() || !live()) {
      suggestions = [];
      renderSuggestions();
      return;
    }
    if (unlinked) {
      suggestions = coachReplyStarters;
      renderSuggestions();
      return;
    }
    sugCtrl?.abort();
    const ctrl = new AbortController();
    sugCtrl = ctrl;
    const onScopeAbort = () => ctrl.abort();
    signal.addEventListener('abort', onScopeAbort, { once: true });
    const path = cid ? '/coach/suggestions?customerId=' + encodeURIComponent(cid) : '/coach/suggestions';
    try {
      const res = await request(path, { signal: ctrl.signal });
      if (ctrl.signal.aborted || !live() || revoked) return;
      suggestions = (Array.isArray(res?.items) ? res.items : [])
        .filter(item => item && typeof item.id === 'string' && typeof item.question === 'string' && item.question.trim())
        .filter(item => ['catalog', 'compare', 'policy'].includes(item.id) === !cid)
        .slice(0, 5)
        .map(item => ({
          id: item.id,
          label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : item.question.trim(),
          question: item.question.trim(),
        }));
      if (!cid) suggestions.push({ label: '交付流程与边界', question: '各课程如何交付？哪些服务不在交付范围内？' });
      renderSuggestions();
    } catch (failure) {
      if (ctrl.signal.aborted || !live() || revoked) return;
      const code = failure?.code;
      const rev = streamRevocation(code);
      if (rev === 'customer') clearAndRevoke(code, failure.message, 'customer');
      else if (rev === 'session') {
        const tok = currentToken();
        clearAndRevoke(code, failure.message, 'session');
        revokeSession(tok, failure.message);
      } else if (coachRevokeClearCodes.has(code)) {
        clearAndRevoke(code, failure.message, 'session');
      } else {
        suggestions = [];
        renderSuggestions();
      }
    } finally {
      signal.removeEventListener('abort', onScopeAbort);
      if (sugCtrl === ctrl) sugCtrl = null;
    }
  }

  function startNewChat() {
    if (revoked || gone || !live()) return;
    voice.cancel();
    clearTempShots();
    voiceDraft = false;
    streamCtrl?.abort();
    streamCtrl = null;
    staleCtrl?.abort();
    staleCtrl = null;
    pendingStaleSync = false;
    generation += 1;
    running = false;
    conversationId = '';
    messages = [];
    draftChoiceMap.clear();
    planReceiptMap.clear();
    questionInput.value = '';
    pastedInput.value = '';
    pasteOpen = false;
    pastePanel.hidden = true;
    setAttachOpen(false);
    setNotice('');
    batches.length = 0;
    contextBatches.length = 0;
    draftStore?.delete?.(draftKey);
    stickBottom = true;
    jumpBtn.hidden = true;
    onConversationChange?.('');
    resizeTextarea();
    syncPasteUi();
    renderStream();
    syncComposerState();
    questionInput.focus?.();
  }

  function hydrateConversation(conv) {
    if (!conv || !live() || revoked || gone) return;
    if ((conv.customerId || null) !== cid || (!cid && coachReplyHistory(conv) !== unlinked)) return;
    voice.cancel();
    clearTempShots();
    voiceDraft = false;
    streamCtrl?.abort();
    streamCtrl = null;
    staleCtrl?.abort();
    staleCtrl = null;
    pendingStaleSync = false;
    generation += 1;
    running = false;
    conversationId = conv.conversationId || '';
    messages = coachHistoryToMessages(conv.messages);
    questionInput.value = '';
    pastedInput.value = '';
    pasteOpen = false;
    pastePanel.hidden = true;
    draftStore?.delete?.(draftKey);
    resizeTextarea();
    syncPasteUi();
    draftChoiceMap.clear();
    planReceiptMap.clear();
    setAttachOpen(false);
    setNotice('');
    batches.length = 0;
    contextBatches.length = 0;
    stickBottom = true;
    jumpBtn.hidden = true;
    onConversationChange?.(conversationId);
    renderStream();
    syncComposerState();
  }

  async function sendTurn({ overrideQuestion = null, suggestionId = '', retryMsg = null, fromAutoShot = false } = {}) {
    // 截图回执可能在录音期间或回填后到达，语音草稿必须由本人点击发送。
    if (voice.busy || (fromAutoShot && voiceDraft)) return;
    if (running || streamCtrl || uploading || locked || gone || revoked || readOnly || isContactBlocked() || !live()) return;
    const token = currentToken();
    if (unlinked && (!token || token !== tempToken)) return clearAndRevoke('MOBILE_LOGOUT', '登录已变更，请重新打开军师。', 'session');
    if (!token) return;
    if (!await contactConfirmed()) return;
    if (voice.busy || (fromAutoShot && voiceDraft)) return;
    if (!live() || uploading || running || streamCtrl || locked || gone || revoked || isContactBlocked()) return;

    let json;
    let reqGen;
    const isMismatchRetry = Boolean(retryMsg && retryMsg.error?.code === 'COACH_CONVERSATION_MISMATCH');
    if (retryMsg) {
      json = coachChatRetryRequest(retryMsg);
      if (!json) return;
      reqGen = isMismatchRetry
        ? generation
        : (Number.isSafeInteger(json.generation) ? json.generation : generation);
      if (isMismatchRetry) json = { ...json, generation: reqGen };
    } else {
      reqGen = generation;
      const includeAttachments = overrideQuestion === null || Boolean(suggestionId) || fromAutoShot;
      try {
        json = coachChatBuildRequest({
          customerId: cid,
          conversationId,
          question: overrideQuestion !== null ? overrideQuestion : questionInput.value,
          pastedText: includeAttachments ? (unlinked ? mergeCoachTempScreenshots(tempShots, pastedInput.value).text : pastedInput.value) : '',
          batchIds: includeAttachments && cid ? batches.map(b => b.batchId) : [],
          contextBatchIds: includeAttachments && cid ? contextBatches : [],
          suggestionId,
          generation: reqGen,
        });
        if (unlinked) json.mode = 'reply';
      } catch (validationError) {
        setNotice(validationError.message, true);
        return;
      }
    }

    const controller = new AbortController();
    const leave = () => controller.abort();
    signal.addEventListener('abort', leave, { once: true });
    streamCtrl = controller;
    running = true;
    setNotice('');
    setAttachOpen(false);
    stickBottom = true;
    jumpBtn.hidden = true;

    latchedRev = cid ? (getPlanData()?.mediaRevision ?? null) : null;
    let assistantState = coachChatCreateTurn({
      requestJson: json,
      customerId: cid,
      generation: reqGen,
      mediaRevision: latchedRev,
    });
    if (unlinked && json.pastedText) {
      assistantState.tempShotIds = retryMsg ? retryMsg.tempShotIds : tempShots.map(shot => shot.id);
    }
    const withLiveRev = next => {
      if (!cid || !next || next.mediaRevision != null) return next;
      const latched = latchedRev ?? getPlanData()?.mediaRevision;
      if (latched != null) {
        latchedRev = latched;
        return { ...next, mediaRevision: latched };
      }
      return next;
    };

    if (retryMsg && !isMismatchRetry) {
      draftChoiceMap.delete(assistantState.id);
      planReceiptMap.delete(assistantState.id);
      const idx = messages.findIndex(m => m.id === retryMsg.id);
      if (idx >= 0) messages[idx] = assistantState;
      else messages.push(assistantState);
      renderStream();
    } else {
      const userMsg = {
        id: 'u:' + json.requestId,
        role: 'user',
        text: json.question || '',
        attachments: {
          pastedChars: json.pastedText ? draftLength(json.pastedText) : 0,
          screenshotCount: (json.batchIds?.length || 0) + (json.contextBatchIds?.length || 0),
        },
        at: new Date().toISOString(),
      };
      if (isMismatchRetry) {
        messages = messages.filter(m => m.id !== retryMsg.id && m.id !== 'u:' + retryMsg.requestId);
      }
      messages.push(userMsg, assistantState);
      if (!retryMsg && (overrideQuestion === null || Boolean(suggestionId) || fromAutoShot)) {
        if (overrideQuestion === null) {
          questionInput.value = '';
          voiceDraft = false;
        }
        pastedInput.value = '';
        pasteOpen = false;
        pastePanel.hidden = true;
        batches.length = 0;
        contextBatches.length = 0;
        if (voiceDraft) syncDraftStore();
        else draftStore?.delete?.(draftKey);
        resizeTextarea();
        syncPasteUi();
      }
      renderStream();
    }
    syncComposerState();

    const isCurrent = () => live() && reqGen === generation && !revoked;
    const syncAssistant = () => {
      if (!isCurrent()) return;
      const idx = messages.findIndex(m => m.id === assistantState.id);
      if (idx >= 0) messages[idx] = assistantState;
      updateSingleMessage(assistantState);
    };

    const parser = createSseParser(item => {
      if (!isCurrent()) { controller.abort(); return; }
      assistantState = withLiveRev(coachChatReduce(assistantState, item));
      if (assistantState.status === 'error' && streamRevocation(assistantState.error?.code)) {
        controller.abort();
      }
      syncAssistant();
    });

    try {
      await openStream('/coach/chat', { json, signal: controller.signal, token, onChunk: chunk => parser.feed(chunk) });
      assistantState = coachChatFinish(assistantState);
    } catch (failure) {
      if (assistantState.status === 'streaming') {
        assistantState = {
          ...assistantState,
          status: 'error',
          stage: '',
          error: {
            code: failure.code,
            message: failure.code === 'PAGE_LEFT' ? '已停止生成。' : failure.message,
          },
        };
      }
    } finally {
      signal.removeEventListener('abort', leave);
      if (streamCtrl === controller) streamCtrl = null;
    }

    if (!isCurrent()) return;
    assistantState = withLiveRev(assistantState);
    running = false;
    const code = assistantState.error?.code;

    // 权限或勿扰在生成中途变化时，立刻清空草稿与对话
    if (isContactBlocked()) {
      clearAndRevoke('CONTACT_RESTRICTED', '当前不宜主动联系，军师已暂停主动跟进建议。', 'session');
      return;
    }

    // 仅在轮次完整结束（done）时持久化 conversationId；首轮未成功绝不携带临时 conversationId
    if (assistantState.status === 'done') {
      if (assistantState.tempShotIds?.length) {
        for (let i = tempShots.length - 1; i >= 0; i--) {
          if (assistantState.tempShotIds.includes(tempShots[i].id)) tempShots.splice(i, 1);
        }
      }
      const hadPriorConv = Boolean(conversationId);
      if (assistantState.conversationId) {
        conversationId = assistantState.conversationId;
        onConversationChange?.(conversationId);
      }
      syncAssistant();
      syncComposerState();
      if (cid && hadPriorConv && assistantState.invalidatedReason && assistantState.conversationId) {
        void syncConversationStale(assistantState.conversationId);
      } else if (pendingStaleSync && assistantState.conversationId) {
        pendingStaleSync = false;
        void syncConversationStale(assistantState.conversationId);
      }
      return;
    }

    if (code === 'BATCH_NOT_CONFIRMED' || code === 'EVIDENCE_REVOKED') {
      batches.length = 0;
      contextBatches.length = 0;
      renderAttachmentChips();
      if (code === 'EVIDENCE_REVOKED' && conversationId) {
        void syncConversationStale(conversationId);
      }
    }
    const rev = streamRevocation(code);
    if (rev === 'customer') {
      clearAndRevoke(code, assistantState.error?.message, 'customer');
      return;
    }
    if (rev === 'session') {
      const msgText = assistantState.error?.message;
      clearAndRevoke(code, msgText, 'session');
      revokeSession(token, msgText);
      return;
    }
    if (coachRevokeClearCodes.has(code)) {
      clearAndRevoke(code, assistantState.error?.message, 'session');
      return;
    }
    if (coachLockCodes.has(code)) {
      locked = assistantState.error?.message || '当前暂不可使用 AI 军师。';
      syncAssistant();
      renderStream();
      syncComposerState();
      return;
    }
    if (code === 'COACH_CONVERSATION_MISMATCH') {
      conversationId = '';
      onConversationChange?.('');
      const idx = messages.findIndex(m => m.id === assistantState.id);
      if (idx >= 0) messages[idx] = assistantState;
      const hasPriorDone = messages.some(m => m.role === 'assistant' && m.status === 'done');
      const lastItem = messages[messages.length - 1];
      if (hasPriorDone && lastItem?.role !== 'divider') {
        messages.push({
          id: 'div:' + assistantState.requestId,
          role: 'divider',
          text: '以上对话已无法继续，接下来将开启新对话（不再沿用前文）',
        });
      }
      renderStream();
      syncComposerState();
      return;
    }
    syncAssistant();
    syncComposerState();
  }

  function cancelOcr() {
    if (!ocrCtrl) return;
    ocrCtrl.abort();
    ocrCtrl = null;
    uploading = false;
    progress.hidden = true;
  }

  function clearTempShots() {
    if (!tempEnabled) return;
    cancelOcr();
    tempShots.length = 0;
    previewId = null;
    tempPreview.textContent = '';
    tempPreview.hidden = true;
    attChips.replaceChildren();
  }

  async function uploadTempShots(files) {
    if (!tempEnabled || !live() || running || uploading || locked || gone || revoked || isContactBlocked()) return;
    if (!tempToken || tempToken !== currentToken()) return clearAndRevoke('MOBILE_LOGOUT', '登录已变更，请重新打开军师。', 'session');
    const ctrl = new AbortController();
    ocrCtrl = ctrl;
    uploading = true;
    progress.hidden = false;
    setNotice('');
    syncComposerState();
    try {
      const warning = await recognizeCoachScreenshots(files, tempShots.length, request,
        { token: tempToken, signal: ctrl.signal }, shot => {
          if (tempToken !== currentToken()) return clearAndRevoke('MOBILE_LOGOUT', '登录已变更，请重新打开军师。', 'session');
          tempShots.push(shot);
          renderAttachmentChips();
        });
      if (!ctrl.signal.aborted && warning) setNotice(warning, true);
    } catch (error) {
      if (ctrl.signal.aborted || !live()) return;
      if (streamRevocation(error.code) || [401, 403].includes(error.status) || coachRevokeClearCodes.has(error.code) || currentToken() !== tempToken) {
        clearAndRevoke(error.code, error.message, 'session');
        if (tempToken === currentToken() && (streamRevocation(error.code) === 'session' ||
            invalidatesSession(error.status, error.code, coachScreenshotOcrPath))) revokeSession(tempToken, error.message);
      } else setNotice(error.message || '截图识别失败，请重试。', true);
    } finally {
      if (ocrCtrl === ctrl) {
        ocrCtrl = null;
        uploading = false;
        progress.hidden = true;
        syncComposerState();
      }
    }
  }

  async function handleScreenshots(files) {
    if (voice.busy) return toast('请先结束语音输入。');
    if (tempEnabled) return uploadTempShots(files);
    if (!cid || !canUploadScreenshot || readOnly || uploading || running || locked || gone || !live()) return;
    const busyMsg = shotStrip?.blocked?.();
    if (busyMsg) return void toast(busyMsg);
    let result = null;
    uploading = true;
    syncComposerState();
    try {
      const path = '/customers/' + encodeURIComponent(cid) + '/screenshots';
      result = await sendScreenshots({ request, path, files, signal });
      if (!result || signal.aborted) return;
      for (const id of uploadReceipt(result).contextBatchIds) {
        if (!contextBatches.includes(id)) contextBatches.push(id);
      }
      renderAttachmentChips();
      if (['recognizing', 'all_reused'].includes(result.status)) {
        syncComposerState();
        return;
      }
      if (result.status === 'pending_confirmation') {
        if (!Array.isArray(result.messages)) return;
        result = await reviewScreenshots({
          request,
          path,
          signal,
          customerName: customerName || '客户',
          draft: { ...result, multiImage: files.length > 1, originals: files },
          onEvidenceRevoked: batchId => handleEvidenceRevoked(batchId),
        });
      }
    } catch (error) {
      if (signal.aborted) return;
      const rev = streamRevocation(error?.code);
      if (rev === 'customer') return clearAndRevoke(error.code, error.message, 'customer');
      if (rev === 'session') {
        const tok = currentToken();
        clearAndRevoke(error.code, error.message, 'session');
        return revokeSession(tok, error.message);
      }
      toast(error?.message || '截图上传失败');
      return;
    } finally {
      uploading = false;
      if (live()) syncComposerState();
    }
    await afterScreenshots(result);
  }

  async function afterScreenshots(result) {
    if (!result || signal.aborted || locked || gone || revoked) return;
    onScreenshotSaved?.(result);
    const mayAsk = screenshotCoachEligible(result);
    const inserted = Number(result.insertedCount) || 0;
    const dedup = Number(result.dedupSkippedCount ?? result.dedupedCount) || 0;
    if (result.batchId && !batches.some(b => b.batchId === result.batchId)) {
      batches.push({ batchId: result.batchId, count: inserted + dedup });
    }
    receiptText = savedText(result, { painPoint: result.painPointRecorded === true });
    if (!mayAsk && autoAskToggle?.get() && !isContactBlocked()) receiptText += ' · 可手动问军师';
    renderReceipt();
    renderAttachmentChips();
    syncComposerState();
    toast(receiptText);
    if (mayAsk && autoAskToggle?.get() && !voice.busy && !voiceDraft && !isContactBlocked() && !uploading && !running && live()) {
      if (!verifyContact || await verifyContact()) {
        if (live() && !voice.busy && !voiceDraft && !running && !uploading && !locked && !gone && !isContactBlocked()) {
          onAutoAsk?.();
          void sendTurn({ fromAutoShot: true });
        }
      }
    }
  }

  async function handleAudioFile(file) {
    if (voice.busy) return toast('请先结束语音输入。');
    if (!file || !cid || readOnly || !canUploadRecording || uploading || running || locked || gone || !live()) return;
    if (isTranscriptFile(file)) {
      return openSpeakerReview({
        id: cid,
        request,
        signal,
        file,
        onSaved: () => {
          receiptText = '多人转写已保存入档';
          renderReceipt();
          onAudioSaved?.();
        },
      });
    }
    let ext;
    try { ext = mobileAudioExtension(file); } catch (error) { return toast(error.message); }
    uploading = true;
    receiptText = '正在上传通话录音…';
    renderReceipt();
    syncComposerState();
    try {
      const uploaded = await uploadRecordingFile({
        file,
        extension: ext,
        id: cid,
        request,
        signal,
        occurredAt: new Date().toISOString(),
        progress: stage => {
          if (live()) { receiptText = stage; renderReceipt(); }
        },
      });
      if (signal.aborted) return;
      receiptText = '通话录音已上传，处理状态可在客户档案查看';
      renderReceipt();
      onAudioSaved?.(uploaded);
      toast('通话录音已上传入档');
    } catch (error) {
      if (live()) {
        receiptText = '';
        renderReceipt();
        toast(recordingUploadError(error));
      }
    } finally {
      uploading = false;
      if (live()) syncComposerState();
    }
  }

  function handleEvidenceRevoked(batchId) {
    if (batchId) {
      for (let i = batches.length - 1; i >= 0; i -= 1) {
        if (batches[i].batchId === batchId) batches.splice(i, 1);
      }
      for (let i = contextBatches.length - 1; i >= 0; i -= 1) {
        if (contextBatches[i] === batchId) contextBatches.splice(i, 1);
      }
    } else {
      batches.length = 0;
      contextBatches.length = 0;
    }
    renderAttachmentChips();
    syncComposerState();
    onEvidenceRevoked?.(batchId);
    if (cid && conversationId) {
      if (running) pendingStaleSync = true;
      else void syncConversationStale(conversationId);
    }
  }

  function notifyContextChanged() {
    // 已锁定时保留最初的原因（例如同事只读），不改写成「不宜主动联系」。
    if (!live() || revoked || locked) return;
    if (isContactBlocked()) {
      clearAndRevoke('CONTACT_RESTRICTED', '当前不宜主动联系，军师已暂停主动跟进建议。', 'session');
      return;
    }
    if (!cid) return;
    const rev = getPlanData()?.mediaRevision;
    if (rev == null) return;
    if (streamCtrl && latchedRev == null) latchedRev = rev;
    for (const msg of messages) {
      if (msg.role === 'assistant' && !msg.fromHistory && msg.mediaRevision == null) {
        msg.mediaRevision = rev;
      }
    }
    const changed = prevMediaRev != null && prevMediaRev !== rev;
    prevMediaRev = rev;
    if (changed) {
      if (running) pendingStaleSync = true;
      else if (conversationId) void syncConversationStale(conversationId);
      // 刷新「此后有新沟通材料」轻提示（不锁草稿）
      for (const msg of messages) {
        if (msg.role === 'assistant' && msg.status === 'done') updateSingleMessage(msg);
      }
    }
  }

  // 事件监听
  questionInput.addEventListener('compositionstart', () => { composing = true; });
  questionInput.addEventListener('compositionend', () => { composing = false; });
  questionInput.addEventListener('input', () => {
    resizeTextarea();
    syncDraftStore();
    syncComposerState();
  });
  questionInput.addEventListener('keydown', event => {
    if (coachIsEnterSend(event, composing)) {
      event.preventDefault();
      if (!sendStopBtn.disabled && !running) void sendTurn();
    }
  });
  pastedInput.addEventListener('input', () => {
    syncDraftStore();
    syncPasteUi();
    syncComposerState();
  });
  composerForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!running) void sendTurn();
  });

  imagePicker.addEventListener('change', () => {
    const files = Array.from(imagePicker.files || []);
    imagePicker.value = '';
    if (files.length) void handleScreenshots(files);
  });
  audioPicker.addEventListener('change', () => {
    const file = audioPicker.files?.[0];
    audioPicker.value = '';
    if (file) void handleAudioFile(file);
  });

  // 关闭附件菜单（点外部或 Esc）
  document.addEventListener?.('click', event => {
    if (!attachOpen) return;
    if (typeof attachWrap.contains === 'function' && attachWrap.contains(event.target)) return;
    setAttachOpen(false);
  }, { signal });
  document.addEventListener?.('keydown', event => {
    if (attachOpen && event.key === 'Escape') setAttachOpen(false);
  }, { signal });

  // Ctrl+V 贴图。当前会话决定走临时识别还是客户入档。
  if ((enablePasteImages || tempEnabled) && !readOnly) {
    const onPaste = event => {
      if (event.defaultPrevented || locked || gone || revoked || running || uploading || isContactBlocked()) return;
      if (!cid && (!root.isConnected || event.target?.closest?.('dialog') ||
          (isInsideDrawer && !root.contains(event.target)))) return;
      const files = coachExtractPastedImages(event.clipboardData);
      if (!files.length) return;
      event.preventDefault();
      if (tempEnabled) return void handleScreenshots(files);
      if (!cid) {
        setNotice('请切到聊单回复助手，可直接粘贴聊天截图。', true);
        return;
      }
      if (!canUploadScreenshot) {
        setNotice('当前客户暂不支持上传聊天截图，可改为粘贴聊天文本。', true);
        return;
      }
      setNotice('');
      void handleScreenshots(files);
    };
    window.addEventListener?.('paste', onPaste, { signal });
  }

  // 拖拽截图或录音（企微侧栏）
  if (enableDropFiles && cid && !readOnly) {
    root.addEventListener('dragover', event => {
      if (!event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      root.classList?.add?.('sidebar-drop-active');
    }, { signal });
    root.addEventListener('dragleave', event => {
      if (event.relatedTarget && typeof root.contains === 'function' && root.contains(event.relatedTarget)) return;
      root.classList?.remove?.('sidebar-drop-active');
    }, { signal });
    root.addEventListener('drop', event => {
      root.classList?.remove?.('sidebar-drop-active');
      const dropped = Array.from(event.dataTransfer?.files || []);
      if (!dropped.length) return;
      event.preventDefault();
      const imgs = dropped.filter(f => /^image\/(jpeg|png|webp)$/i.test(f.type));
      const audio = dropped.find(f => /^audio\//i.test(f.type) || /\.(m4a|mp3|wav|aac|amr|ogg|md)$/i.test(f.name || ''));
      if (imgs.length && canUploadScreenshot) void handleScreenshots(imgs);
      else if (audio && canUploadRecording) void handleAudioFile(audio);
      else toast('请拖入 JPG/PNG/WebP 聊天截图或通话录音文件');
    }, { signal });
  }

  // visualViewport 软键盘适配
  coachInstallViewportSync(root, streamWrap, () => stickBottom, signal);

  // 初始化渲染与拉取推荐问题
  if (readOnly && !locked) {
    locked = '同事负责的客户（只读），仅负责人本人可使用 AI 军师。';
  } else if (isContactBlocked() && !locked) {
    locked = '客户已设勿扰或限制联系，军师已暂停主动跟进建议。';
  }
  resizeTextarea();
  syncPasteUi();
  renderStream();
  syncComposerState();
  void loadSuggestions();
  if (cid && onOpenPicker && !locked && !readOnly) void loadProfileGap();

  return {
    root,
    startNewChat,
    hydrateConversation,
    askQuestion(text, opts = {}) {
      return sendTurn({ overrideQuestion: text, ...opts });
    },
    triggerAutoScreenshot(receipt) {
      if (!screenshotCoachEligible(receipt) || signal.aborted || running || uploading || locked || gone || isContactBlocked()) return;
      if (receipt.batchId && !batches.some(b => b.batchId === receipt.batchId)) {
        batches.push({ batchId: receipt.batchId, count: Number(receipt.insertedCount) || 0 });
        renderAttachmentChips();
      }
      return sendTurn({ fromAutoShot: true });
    },
    handleEvidenceRevoked,
    notifyContextChanged,
    syncRestriction(blocked, reason) {
      if (blocked) clearAndRevoke('CONTACT_RESTRICTED', reason || '当前不宜主动联系，军师已暂停主动跟进建议。', 'session');
    },
    getConversationId: () => conversationId,
    isRunning: () => running || uploading,
    cancelVoice: voice.cancel,
    dispose: () => scope.abort(),
  };
}


function coachSheetCustomerTitle(item) {
  const name = item?.name || '未命名客户';
  const short = name.split(/\s+·\s+/u)[0];
  return item?.organization && !short.includes(item.organization) ? short + ' · ' + item.organization : name;
}

function coachHistoryTime(iso) {
  if (!iso) return '';
  return businessTimestamp(iso);
}

/**
 * 历史对话抽屉：支持分页加载、打开续聊、404 自动移除；
 * 当 lockCustomer 为 true 时仅列出当前客户的对话，禁止切客。
 */
function openCoachHistorySheet({
  request,
  signal,
  currentCustomerId = null,
  activeConversationId = '',
  lockCustomer = false,
  onPick,
  onRevoked,
}) {
  const sheet = chatSheet('历史对话', signal, true);
  sheet.dialog.classList.add('mc-history-sheet');

  const sheetCtrl = new AbortController();
  const sheetSignal = sheetCtrl.signal;
  const onParentAbort = () => sheetCtrl.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  sheet.dialog.addEventListener('close', () => {
    signal.removeEventListener('abort', onParentAbort);
    sheetCtrl.abort();
  }, { once: true });

  let filter = 'all';
  let items = [];
  let nextCursor = '';
  let loading = false;
  let loadingMore = false;
  let openingId = '';
  let errorText = '';
  let listCtrl = null;
  let openCtrl = null;

  const tabsWrap = element('div', undefined, 'mc-sheet-tabs');
  tabsWrap.setAttribute('role', 'group');
  tabsWrap.setAttribute('aria-label', '历史对话筛选');

  const errorBox = element('div', undefined, 'mc-sheet-error');
  errorBox.setAttribute('role', 'alert');
  errorBox.hidden = true;

  const content = element('div', undefined, 'mc-sheet-list-wrap');

  const showTabs = !lockCustomer;
  if (showTabs) sheet.body.append(tabsWrap);
  sheet.body.append(errorBox, content);

  function effectiveCustomerFilter() {
    return lockCustomer ? currentCustomerId || '' : '';
  }

  function renderTabs() {
    if (!showTabs) return;
    tabsWrap.replaceChildren();
    for (const [key, label] of [['all', '全部'], ['kb', '知识库问答'], ['reply', '聊单回复']]) {
      const btn = actionButton(label, () => {
        if (filter === key || openingId) return;
        filter = key;
        renderTabs();
        renderBody();
      });
      btn.classList.add('mc-sheet-tab');
      btn.setAttribute('aria-pressed', String(filter === key));
      tabsWrap.append(btn);
    }
  }

  function renderError() {
    errorBox.replaceChildren();
    if (!errorText) {
      errorBox.hidden = true;
      return;
    }
    errorBox.hidden = false;
    const retry = actionButton('重试', () => void loadFirst());
    retry.classList.add('quiet', 'mc-sheet-retry');
    errorBox.append(element('span', errorText), retry);
  }

  function renderBody() {
    renderError();
    content.replaceChildren();
    if (!errorText && loading) {
      const st = element('div', '正在读取历史对话…', 'mc-sheet-state');
      st.setAttribute('role', 'status');
      content.append(st);
      return;
    }
    const visible = items.filter(item => filter === 'all' || (coachReplyHistory(item) ? 'reply' : 'kb') === filter);
    if (!errorText && !loading && !visible.length) {
      const hint = nextCursor ? '已加载的对话中没有此分类，可继续加载。'
        : effectiveCustomerFilter() ? '这位客户还没有历史对话。' : '暂无此类历史对话。';
      content.append(element('div', hint, 'mc-sheet-state'));
    }
    if (visible.length) {
      const ul = element('ul', undefined, 'mc-history-list');
      for (const item of visible) {
        const li = element('li');
        const btn = element('button', undefined, 'mc-history-item');
        btn.type = 'button';
        btn.disabled = Boolean(openingId);
        if (item.conversationId === activeConversationId) btn.dataset.active = 'true';
        const title = element('span', item.title || '未命名对话', 'mc-history-title');
        const meta = element('span', undefined, 'mc-history-meta');
        const badge = element('span', coachReplyHistory(item) ? '聊单' : '知识库',
          'mc-history-tag' + (coachReplyHistory(item) ? ' is-customer' : ''));
        const time = element('small', openingId === item.conversationId ? '正在打开…' : coachHistoryTime(item.updatedAt));
        meta.append(badge);
        if (coachReplyHistory(item)) meta.append(element('span', item.customerName || '未绑客户', 'mc-history-name'));
        meta.append(time);
        btn.append(title, meta);
        btn.addEventListener('click', () => void openConversation(item));
        li.append(btn);
        ul.append(li);
      }
      content.append(ul);
    }
    if (nextCursor && !errorText) {
      const foot = element('div', undefined, 'mc-sheet-foot');
      const moreBtn = actionButton(loadingMore ? '正在加载…' : '加载更多', () => void loadMore());
      moreBtn.disabled = loadingMore || loading;
      foot.append(moreBtn);
      content.append(foot);
    }
  }

  async function loadFirst() {
    listCtrl?.abort();
    const ctrl = new AbortController();
    listCtrl = ctrl;
    const onSheetAbort = () => ctrl.abort();
    sheetSignal.addEventListener('abort', onSheetAbort, { once: true });
    loading = true;
    loadingMore = false;
    errorText = '';
    renderBody();
    try {
      const params = new URLSearchParams({ limit: '20' });
      const cid = effectiveCustomerFilter();
      if (cid) params.set('customerId', cid);
      const res = await request('/coach/conversations?' + params.toString(), { signal: ctrl.signal });
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      items = Array.isArray(res?.items) ? res.items : [];
      nextCursor = typeof res?.nextCursor === 'string' ? res.nextCursor : '';
    } catch (failure) {
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      if (streamRevocation(failure?.code) === 'session') {
        sheet.close();
        onRevoked?.(failure.code, failure.message);
        return;
      }
      items = [];
      nextCursor = '';
      errorText = failure?.message || '读取历史对话失败';
    } finally {
      sheetSignal.removeEventListener('abort', onSheetAbort);
      if (listCtrl === ctrl) listCtrl = null;
      if (!ctrl.signal.aborted && !sheetSignal.aborted) {
        loading = false;
        renderBody();
      }
    }
  }

  async function loadMore() {
    if (!nextCursor || loadingMore || loading || sheetSignal.aborted) return;
    listCtrl?.abort();
    const ctrl = new AbortController();
    listCtrl = ctrl;
    const onSheetAbort = () => ctrl.abort();
    sheetSignal.addEventListener('abort', onSheetAbort, { once: true });
    loadingMore = true;
    renderBody();
    try {
      const params = new URLSearchParams({ limit: '20', cursor: nextCursor });
      const cid = effectiveCustomerFilter();
      if (cid) params.set('customerId', cid);
      const res = await request('/coach/conversations?' + params.toString(), { signal: ctrl.signal });
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      const extra = Array.isArray(res?.items) ? res.items : [];
      const seen = new Set(items.map(x => x.conversationId));
      items = [...items, ...extra.filter(x => x?.conversationId && !seen.has(x.conversationId))];
      nextCursor = typeof res?.nextCursor === 'string' ? res.nextCursor : '';
    } catch (failure) {
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      if (streamRevocation(failure?.code) === 'session') {
        sheet.close();
        onRevoked?.(failure.code, failure.message);
        return;
      }
      errorText = failure?.message || '加载更多失败';
    } finally {
      sheetSignal.removeEventListener('abort', onSheetAbort);
      if (listCtrl === ctrl) listCtrl = null;
      if (!ctrl.signal.aborted && !sheetSignal.aborted) {
        loadingMore = false;
        renderBody();
      }
    }
  }

  async function openConversation(item) {
    if (!item?.conversationId || openingId || sheetSignal.aborted) return;
    openCtrl?.abort();
    const ctrl = new AbortController();
    openCtrl = ctrl;
    const onSheetAbort = () => ctrl.abort();
    sheetSignal.addEventListener('abort', onSheetAbort, { once: true });
    openingId = item.conversationId;
    errorText = '';
    renderBody();
    try {
      const data = await request('/coach/conversations/' + encodeURIComponent(item.conversationId), { signal: ctrl.signal });
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      if (data?.conversationId !== item.conversationId || coachReplyHistory(data) !== coachReplyHistory(item) || (data.customerId || null) !== (item.customerId || null) ||
          lockCustomer && (data.customerId || null) !== (currentCustomerId || null)) {
        errorText = '历史对话与所选客户或模式不一致，请重新读取。';
        return;
      }
      sheet.close();
      onPick?.(data);
    } catch (failure) {
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      if (streamRevocation(failure?.code) === 'session') {
        sheet.close();
        onRevoked?.(failure.code, failure.message);
        return;
      }
      if (failure?.status === 404) {
        items = items.filter(row => row.conversationId !== item.conversationId);
        errorText = '该对话不存在或已无权查看。';
      } else {
        errorText = failure?.message || '打开对话失败，请重试。';
      }
    } finally {
      sheetSignal.removeEventListener('abort', onSheetAbort);
      if (openCtrl === ctrl) openCtrl = null;
      if (!ctrl.signal.aborted && !sheetSignal.aborted) {
        openingId = '';
        renderBody();
      }
    }
  }

  renderTabs();
  sheet.open();
  void loadFirst();
  return sheet;
}

/**
 * 可搜索的客户选择器（仅用于通用入口 /sales/m/coach）：
 * 查询 /customers?scope=mine&planBucket=all&archived=1&q=，支持分页与键盘操作。
 */
function openCoachCustomerPicker({
  request,
  signal,
  currentId = '',
  hasConversation = false,
  onSelect,
  onClear,
  onRevoked,
}) {
  const sheet = chatSheet('选择客户', signal);
  sheet.dialog.classList.add('mc-picker-sheet');

  const sheetCtrl = new AbortController();
  const sheetSignal = sheetCtrl.signal;
  const onParentAbort = () => sheetCtrl.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });
  sheet.dialog.addEventListener('close', () => {
    signal.removeEventListener('abort', onParentAbort);
    sheetCtrl.abort();
    clearTimeout(debounceTimer);
  }, { once: true });

  let query = '';
  let items = [];
  let nextCursor = '';
  let asOf = '';
  let loading = false;
  let loadingMore = false;
  let errorText = '';
  let activeIdx = 0;
  let composing = false;
  let debounceTimer = null;
  let reqCtrl = null;

  const hint = element('p', hasConversation
    ? '切换客户会开始新对话，原对话可在「历史对话」中查看。'
    : '选择客户后将结合客户画像与聊天记录回答；更换客户会开始新对话。', 'mc-picker-hint');

  const searchWrap = element('label', undefined, 'mc-picker-search');
  const searchInput = element('input');
  searchInput.type = 'search';
  searchInput.placeholder = '搜索客户姓名或机构…';
  searchInput.setAttribute('aria-label', '搜索我的客户');
  searchWrap.append(iconSvg('search', 15), searchInput);

  const clearBtn = currentId ? actionButton('', () => {
    sheet.close();
    onClear?.();
  }) : null;
  if (clearBtn) {
    clearBtn.classList.add('mc-picker-clear');
    clearBtn.append(element('span', '切到「业务知识库问答」'));
  }

  const errorBox = element('div', undefined, 'mc-sheet-error');
  errorBox.setAttribute('role', 'alert');
  errorBox.hidden = true;

  const listWrap = element('div', undefined, 'mc-sheet-list-wrap');

  sheet.body.append(hint, searchWrap, ...(clearBtn ? [clearBtn] : []), errorBox, listWrap);

  function render() {
    errorBox.replaceChildren();
    if (errorText) {
      errorBox.hidden = false;
      const retry = actionButton('重试', () => void loadFirst());
      retry.classList.add('quiet', 'mc-sheet-retry');
      errorBox.append(element('span', errorText), retry);
    } else {
      errorBox.hidden = true;
    }
    listWrap.replaceChildren();
    if (errorText) return;
    if (loading) {
      const st = element('div', '正在查找客户…', 'mc-sheet-state');
      st.setAttribute('role', 'status');
      listWrap.append(st);
      return;
    }
    if (!items.length) {
      listWrap.append(element('div', query.trim() ? '没有找到匹配的客户，这里只列已生成档案的客户。' : '还没有已生成档案的客户。上传聊天截图、录音或写跟进记录，生成档案后会显示在这里。', 'mc-sheet-state'));
      return;
    }
    const safeIdx = Math.min(activeIdx, items.length - 1);
    const ul = element('ul', undefined, 'mc-picker-list');
    ul.setAttribute('role', 'listbox');
    ul.setAttribute('aria-label', '我的客户');
    items.forEach((item, idx) => {
      const li = element('li');
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(item.id === currentId));
      const btn = element('button', undefined, 'mc-picker-item');
      btn.type = 'button';
      if (idx === safeIdx) btn.dataset.active = 'true';
      if (item.id === currentId) btn.dataset.selected = 'true';
      const nameSpan = element('span', coachSheetCustomerTitle(item), 'mc-picker-name');
      const badges = element('span', undefined, 'mc-picker-badges');
      if (item.contactRestricted) badges.append(element('span', '勿扰', 'mc-pill-warn'));
      if (item.grade?.grade) badges.append(gradeBadge(item.grade.grade));
      if (item.id === currentId) badges.append(element('span', '当前', 'mc-pill-blue'));
      btn.append(nameSpan, badges);
      btn.addEventListener('click', () => {
        sheet.close();
        onSelect?.(item);
      });
      li.append(btn);
      ul.append(li);
    });
    listWrap.append(ul);
    if (nextCursor) {
      const foot = element('div', undefined, 'mc-sheet-foot');
      const more = actionButton(loadingMore ? '正在加载…' : '加载更多', () => void loadMore());
      more.disabled = loadingMore || loading;
      foot.append(more);
      listWrap.append(foot);
    }
  }

  async function loadFirst() {
    reqCtrl?.abort();
    const ctrl = new AbortController();
    reqCtrl = ctrl;
    const onSheetAbort = () => ctrl.abort();
    sheetSignal.addEventListener('abort', onSheetAbort, { once: true });
    loading = true;
    loadingMore = false;
    errorText = '';
    render();
    try {
      const params = new URLSearchParams({ scope: 'mine', planBucket: 'all', archived: '1', q: query.trim() });
      const res = await request('/customers?' + params.toString(), { signal: ctrl.signal });
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      items = Array.isArray(res?.items) ? res.items : [];
      nextCursor = typeof res?.nextCursor === 'string' ? res.nextCursor : '';
      asOf = typeof res?.asOf === 'string' ? res.asOf : '';
      activeIdx = 0;
    } catch (failure) {
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      if (streamRevocation(failure?.code) === 'session') {
        sheet.close();
        onRevoked?.(failure.code, failure.message);
        return;
      }
      items = [];
      nextCursor = '';
      errorText = failure?.message || '读取客户列表失败';
    } finally {
      sheetSignal.removeEventListener('abort', onSheetAbort);
      if (reqCtrl === ctrl) reqCtrl = null;
      if (!ctrl.signal.aborted && !sheetSignal.aborted) {
        loading = false;
        render();
      }
    }
  }

  async function loadMore() {
    if (!nextCursor || loadingMore || loading || sheetSignal.aborted) return;
    reqCtrl?.abort();
    const ctrl = new AbortController();
    reqCtrl = ctrl;
    const onSheetAbort = () => ctrl.abort();
    sheetSignal.addEventListener('abort', onSheetAbort, { once: true });
    loadingMore = true;
    render();
    try {
      const params = new URLSearchParams({ scope: 'mine', planBucket: 'all', archived: '1', q: query.trim(), cursor: nextCursor });
      if (asOf) params.set('asOf', asOf);
      const res = await request('/customers?' + params.toString(), { signal: ctrl.signal });
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      const extra = Array.isArray(res?.items) ? res.items : [];
      const seen = new Set(items.map(x => x.id));
      items = [...items, ...extra.filter(x => x?.id && !seen.has(x.id))];
      nextCursor = typeof res?.nextCursor === 'string' ? res.nextCursor : '';
      if (typeof res?.asOf === 'string') asOf = res.asOf;
    } catch (failure) {
      if (ctrl.signal.aborted || sheetSignal.aborted) return;
      if (streamRevocation(failure?.code) === 'session') {
        sheet.close();
        onRevoked?.(failure.code, failure.message);
        return;
      }
      errorText = failure?.message || '加载更多失败';
    } finally {
      sheetSignal.removeEventListener('abort', onSheetAbort);
      if (reqCtrl === ctrl) reqCtrl = null;
      if (!ctrl.signal.aborted && !sheetSignal.aborted) {
        loadingMore = false;
        render();
      }
    }
  }

  function scheduleSearch() {
    clearTimeout(debounceTimer);
    if (composing) return;
    query = searchInput.value;
    debounceTimer = setTimeout(() => { void loadFirst(); }, 180);
  }

  searchInput.addEventListener('compositionstart', () => { composing = true; });
  searchInput.addEventListener('compositionend', () => { composing = false; scheduleSearch(); });
  searchInput.addEventListener('input', scheduleSearch);
  searchInput.addEventListener('keydown', event => {
    if (!items.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      activeIdx = (activeIdx + 1) % items.length;
      render();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      activeIdx = (activeIdx - 1 + items.length) % items.length;
      render();
    } else if (event.key === 'Enter' && !composing && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      const pick = items[Math.min(activeIdx, items.length - 1)];
      if (pick) {
        sheet.close();
        onSelect?.(pick);
      }
    }
  });

  sheet.open();
  searchInput.focus?.();
  void loadFirst();
  return sheet;
}


// 企微侧栏（360px）、客户页军师抽屉与 /c/:id/coach 共用入口：
// 企微侧栏自动识别当前单聊客户并监测切客；首屏即对话式 AI 军师，画像、缺口提问、速记、标签和计划收在第二页签。

const sidebarPortraitSpecs = Object.freeze([
  ['city', '所在城市'],
  ['subject', '经营科目'],
  ['scale', '校区与学员规模'],
  ['needDirection', '核心需求方向'],
  ['blocker', '未转化卡点/顾虑'],
  ['decision', '决策人关系'],
]);
const sidebarQuickTags = Object.freeze(['已核规模', '挖出痛点', '已约时间', '嫌贵', '需商量']);
const sidebarShiftDays = (dateStr, days) => new Date(Date.parse(dateStr + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

async function sidebarIdentifyContact({ request, signal, url }) {
  if (inWecomClient(navigator.userAgent)) {
    const ww = await loadWecomSdk();
    return connectWecom({ ww, request, href: location.href, signal });
  }
  const corpId = url?.searchParams?.get('corpId');
  const externalId = url?.searchParams?.get('externalId');
  if (corpId && externalId) return { corpId, externalId, sendText: null };
  return null;
}

function sidebarPage(options) {
  const {
    request: fetchData,
    openStream,
    signal: pageSignal,
    show,
    url,
    customerId,
    back,
    currentToken = () => null,
    revokeSession = () => {},
    coachDrafts = null,
  } = options;
  if (pageSignal.aborted) return;
  show(loading(customerId ? '正在读取客户…' : '正在识别当前客户…'));

  let bridge = null;
  let detail = null;
  let plans = null;
  let planRestricted = false;
  let planData = null;
  let archive = null;
  let chatSession = null;
  let portraitData = null;
  let profileMode = 'loading';
  let factsProfile = null;
  let profileError = null;
  let profileStarted = false;
  let profileTicket = 0;
  let portraitBusy = false;
  let profileNotice = null;
  const expandedFields = new Set();
  let expandedChanges = false;
  let expandedMissing = false;
  const reviewTracker = createProfileReviewTracker();
  let activeSidebarTab = 'coach';
  let autoChainCoach = true;
  let lastContactCheckAt = 0;
  let planSheet = null;
  const noteDraft = { text: '', tags: new Set(), day: '' };

  const scope = new AbortController();
  const signal = scope.signal;
  pageSignal.addEventListener('abort', () => scope.abort(), { once: true, signal });
  signal.addEventListener('abort', () => reviewTracker.reset(), { once: true });

  function restart() {
    if (signal.aborted) return;
    scope.abort();
    sidebarPage(options);
  }

  async function verifyContact() {
    if (signal.aborted) return false;
    if (!bridge?.readCurrentContact) return true;
    const current = await bridge.readCurrentContact();
    if (signal.aborted || !current) return false;
    if (current === bridge.externalId) return true;
    restart();
    return false;
  }

  async function request(path, reqOptions) {
    if (reqOptions?.method === 'POST' && !await verifyContact()) throw new Error('未确认当前客户，请重试');
    return fetchData(path, reqOptions);
  }
  request.fetchBlob = fetchData.fetchBlob;

  function customerGone() {
    if (pageSignal.aborted) return;
    if (detail?.customer?.id) coachDrafts?.delete?.(detail.customer.id);
    scope.abort();
    if (customerId) return unavailable('找不到这位客户', '客户可能已转交或不在你名下，请回到客户列表刷新。');
    unavailable('这位客户已不在你名下', '客户可能已转交给别人，请在电脑端确认。', actionLink('打开客户列表', homePath));
  }

  function unavailable(title, text, ...actions) {
    const state = emptyState(title, text);
    state.className = 'crm-page sidebar-page';
    if (back) state.prepend(pageBack('回客户详情', back));
    if (actions.length) {
      const row = element('div', undefined, 'inline-actions');
      row.append(...actions);
      state.append(row);
    }
    show(state);
  }

  function currentReadOnly() {
    const customer = detail?.customer;
    return Boolean(detail?.readOnly || detail?.canEdit === false || customer?.readOnly || customer?.canEdit === false);
  }

  function currentRestricted() {
    const customer = detail?.customer;
    const actions = detail?.access?.actions;
    return Boolean(actions?.coach === false || customer?.contactRestricted || planRestricted || options.contactBlocked?.());
  }

  function currentRestrictionReason() {
    const customer = detail?.customer;
    if (currentReadOnly()) return '同事负责的客户（只读），仅负责人本人可使用 AI 军师。';
    if (customer?.contactRestricted || planRestricted || options.contactBlocked?.()) {
      return '客户已设勿扰或限制联系，军师已暂停主动跟进建议。';
    }
    if (detail?.access?.actions?.coach === false) return '当前会话或权限不支持对该客户使用 AI 军师。';
    return '';
  }

  async function loadSidebarProfile(cid, force = false) {
    if (!cid || (profileStarted && !force)) return;
    profileStarted = true;
    const ticket = ++profileTicket;
    if (force && profileMode === 'error') {
      profileMode = 'loading';
      profileError = null;
      if (detail && activeSidebarTab === 'profile' && !archive) draw();
    }
    const res = await loadCustomerProfileWithFallback({ id: cid, request, signal, loadLegacyPortrait: true });
    if (signal.aborted || ticket !== profileTicket || res.mode === 'aborted') return;
    if (detail?.customer?.id && String(detail.customer.id) !== String(cid)) return;
    if (res.mode === 'facts') {
      profileMode = 'facts';
      factsProfile = res.profile;
      portraitData = null;
      profileError = null;
    } else if (res.mode === 'legacy') {
      profileMode = 'legacy';
      factsProfile = null;
      portraitData = res.portrait;
      profileError = null;
    } else {
      profileMode = 'error';
      factsProfile = null;
      portraitData = null;
      profileError = res.error;
    }
    if (detail && !archive) draw();
  }

  async function mutateSidebarPortrait(cid, changes, msg) {
    const version = profileMode === 'facts' ? factsProfile?.version : portraitData?.version;
    if (!cid || !version || portraitBusy || currentReadOnly() || detail?.access?.actions?.portrait === false) return;
    portraitBusy = true;
    profileNotice = null;
    if (activeSidebarTab === 'profile' && !archive) draw();
    try {
      const updated = await request('/customers/' + encodeURIComponent(cid) + '/portrait', {
        method: 'POST', json: { version, changes }, signal,
      });
      if (signal.aborted) return;
      if (profileMode === 'facts') {
        toast(msg);
        await loadSidebarProfile(cid, true);
      } else {
        portraitData = updated;
        toast(msg);
        draw();
      }
      void plans?.refresh?.();
      chatSession?.notifyContextChanged();
    } catch (error) {
      if (signal.aborted) return;
      if (error?.status === 409) {
        profileNotice = { error: true, text: '画像刚被更新，已自动刷新，请核对后再保存。' };
        toast('画像已更新，请核对后重试');
        await loadSidebarProfile(cid, true);
      } else {
        profileNotice = { error: true, text: error?.message || '画像保存失败' };
        toast(profileNotice.text);
        if (activeSidebarTab === 'profile' && !archive) draw();
      }
    } finally {
      if (!signal.aborted) {
        portraitBusy = false;
        if (activeSidebarTab === 'profile' && !archive) draw();
      }
    }
  }

  async function submitSidebarReview(cid, item, decision) {
    if (!cid || !factsProfile?.version || !item?.id || portraitBusy || profileIsReadOnly({ detail, profile: factsProfile })) return;
    const version = factsProfile.version;
    const requestId = reviewTracker.requestIdFor(version, item.id, decision);
    const ticket = ++profileTicket;
    portraitBusy = true;
    profileNotice = null;
    if (activeSidebarTab === 'profile' && !archive) draw();
    try {
      const updated = await request('/customers/' + encodeURIComponent(cid) + '/profile/review', {
        method: 'POST', json: { version, id: item.id, decision, requestId, ...(decision==='correct' && {value:item.correction}) }, signal,
      });
      if (signal.aborted || ticket !== profileTicket) return;
      if (updated?.id && String(updated.id) !== String(cid)) return;
      reviewTracker.complete(version, item.id, decision);
      factsProfile = updated;
      profileMode = 'facts';
      profileNotice = null;
      toast(decision==='correct' ? '画像已修正' : decision === 'accept' ? '已确认该条事实' : '已标记为不对');
      draw();
      void plans?.refresh?.();
      chatSession?.notifyContextChanged();
    } catch (error) {
      if (signal.aborted || ticket !== profileTicket) return;
      if (error?.status === 409) {
        reviewTracker.complete(version, item.id, decision);
        profileNotice = { error: true, text: '画像刚有变化，已刷新，请重新核对。' };
        toast('画像刚有变化，已刷新，请重新核对');
        await loadSidebarProfile(cid, true);
      } else if (error?.status === 403 || error?.code === 'READ_ONLY') {
        reviewTracker.reset();
        profileNotice = { error: true, text: error?.message || '当前为只读模式，无法操作。' };
        toast(profileNotice.text);
        await loadSidebarProfile(cid, true);
      } else if (profileIsRetryableError(error)) {
        profileNotice = {
          error: true,
          text: (error?.message || '网络异常，提交未确认') + '，可重试。',
          retry: () => void submitSidebarReview(cid, item, decision),
        };
        toast(error?.message || '提交失败，请重试');
        if (activeSidebarTab === 'profile' && !archive) draw();
      } else {
        reviewTracker.complete(version, item.id, decision);
        profileNotice = { error: true, text: error?.message || '操作失败，请稍后重试。' };
        toast(profileNotice.text);
        if (activeSidebarTab === 'profile' && !archive) draw();
      }
    } finally {
      if (!signal.aborted) {
        portraitBusy = false;
        if (activeSidebarTab === 'profile' && !archive) draw();
      }
    }
  }

  function showSidebarTranscript(cid, recording) {
    const sheet = chatSheet('通话转写', signal);
    sheet.head.remove();
    sheet.body.className = 'call-replay-host';
    const player = mountCallTranscript(sheet.body, {
      id: cid,
      recording,
      request,
      formatTime: businessTimestamp,
      close: sheet.close,
      refresh: () => {
        void plans?.refresh?.();
        void loadSidebarProfile(cid, true);
        chatSession?.notifyContextChanged();
      },
      plan: () => ({ canEdit: !currentReadOnly() && planData?.canEdit !== false, items: planData?.items }),
      adjust: () => { sheet.close(); openPlanOverview(); },
      async fetchAudio(readSignal) {
        const data = await request('/customers/' + encodeURIComponent(cid) + '/evidence?limit=1', { signal: readSignal });
        const source = data.recordings?.find(r => r.recordingId === recording.recordingId)?.mediaUrl;
        if (!source) throw Error('录音暂不可用');
        return request.fetchBlob(source, { signal: readSignal, customerId: cid, timeoutMs: 120000 });
      },
      revoked: () => { sheet.close(); customerGone(); },
    });
    signal.addEventListener('abort', player.dispose, { once: true });
    sheet.dialog.addEventListener('close', () => {
      signal.removeEventListener('abort', player.dispose);
      player.dispose();
    }, { once: true });
    sheet.open();
  }

  async function locateSidebarEvidence(source) {
    const cid = detail?.customer?.id;
    if (!cid) return;
    const target = profileResolveEvidence(source, factsProfile);
    if (!target) { toast('未找到可定位的原文信息。'); return; }
    if (target.origin === 'recording' || target.origin === 'markdown') {
      showSidebarTranscript(cid, {
        recordingId: target.recordingId,
        selected: target.turnIndex,
        transcriptVersion: target.transcriptVersion,
      });
      return;
    }
    if (target.origin === 'chat' || target.origin === 'unknown') {
      const sheet = chatSheet('原文聊天记录', signal);
      const sheetScope = new AbortController();
      const abortSheet = () => sheetScope.abort();
      signal.addEventListener('abort', abortSheet, { once: true });
      sheet.dialog.addEventListener('close', () => {
        signal.removeEventListener('abort', abortSheet);
        sheetScope.abort();
      }, { once: true });
      sheet.body.append(element('p', '正在定位聊天原文…', 'list-state'));
      sheet.open();
      const evList = createEvidenceList(request, cid, sheetScope.signal);
      let match = null;
      for (let page = 0; !match && page < 20 && (!evList.state.loaded || evList.state.nextCursor); page++) {
        try { await evList.load(); }
        catch (err) {
          if (sheetScope.signal.aborted) return;
          sheet.body.replaceChildren(element('p', err?.message || '聊天原文加载失败', 'form-error'));
          return;
        }
        if (sheetScope.signal.aborted) return;
        match = evList.state.messages.find(msg => profileMessageMatches(msg, target.messageId));
      }
      if (sheetScope.signal.aborted) return;
      if (match) {
        const listNode = renderChatTimeline(evList.state, {
          files: false,
          request,
          signal: sheetScope.signal,
          image: () => toast('请打开客户档案查看原图'),
          urls: new Set(),
          serverNow: planData?.serverNow,
          onTranscript: rec => { sheet.close(); showSidebarTranscript(cid, rec); },
          canPosition: false,
          customer: detail.customer,
        });
        sheet.body.replaceChildren(listNode);
        const targetEl = [...listNode.querySelectorAll('[data-evidence-id]')].find(el => el.dataset.evidenceId === String(match.id));
        if (targetEl) {
          targetEl.classList.add('spotlight');
          targetEl.scrollIntoView?.({ block: 'center' });
        }
        return;
      }
      if (target.origin === 'chat') {
        sheet.body.replaceChildren(element('p', '对应聊天原文已不存在或已撤回。', 'list-state'));
        return;
      }
      sheet.close();
    }
    const matchedNote = profileFindNoteEvent(detail?.customer?.events || [], target);
    if (!matchedNote) {
      toast('对应原文已不存在或已撤回。');
      return;
    }
    const noteSheet = chatSheet('原文速记', signal);
    const box = element('div', undefined, 'facts-note-origin');
    box.append(
      element('small', businessTimestamp(matchedNote.at) + (matchedNote.actor ? ' · ' + matchedNote.actor : '')),
      element('p', [matchedNote.text, ...(matchedNote.quickTags || [])].filter(Boolean).join(' · ') || '未记录内容', 'pre-line')
    );
    noteSheet.body.replaceChildren(box);
    noteSheet.open();
  }

  async function checkWecomContactSwitch() {
    if (signal.aborted || customerId || !bridge?.readCurrentContact) return;
    const nowMs = Date.now();
    if (nowMs - lastContactCheckAt < 1500) return;
    lastContactCheckAt = nowMs;
    const nextExt = await bridge.readCurrentContact();
    if (!signal.aborted && nextExt && nextExt !== bridge.externalId) {
      toast('检测到切换了客户，正在同步档案…');
      restart();
    }
  }
  window.addEventListener('focus', () => void checkWecomContactSwitch(), { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkWecomContactSwitch();
  }, { signal });

  function attachPostFollowPrompt(card) {
    const customer = detail?.customer;
    if (!customer || currentReadOnly() || planRestricted || planRestriction(customer) || card.querySelector?.('.sidebar-post-follow')) return;
    const today = shanghaiDay();
    const bar = element('div', undefined, 'sidebar-post-follow');
    bar.append(element('small', '顺手排下次跟进？'));
    const row = element('div', undefined, 'quick-chips');
    const opts = [
      ['明天', nextBusinessDay()],
      ['+3工作日', addBusinessDays(today, 3)],
      ['+7天', sidebarShiftDays(today, 7)],
    ];
    for (const [label, day] of opts) {
      const b = actionButton(label, async () => {
        b.disabled = true;
        try {
          const updated = await request('/customers/' + encodeURIComponent(customer.id) + '/quick-note', {
            method: 'POST',
            json: { version: detail.version, text: '已发送 AI 军师回复话术', quickTags: [], source: 'note', nextFollowAt: day },
            signal,
          });
          if (!signal.aborted && updated?.customer) detail = updated;
          if (!signal.aborted) {
            bar.replaceChildren(element('small', '✓ 已排期至 ' + day));
            void plans?.refresh?.();
            toast('已排下次跟进：' + day);
          }
        } catch (err) {
          if (!signal.aborted) { b.disabled = false; toast(err.message || '排期失败'); }
        }
      });
      b.classList.add('quick-chip');
      row.append(b);
    }
    bar.append(row);
    card.append(bar);
  }

  function openHistory() {
    if (signal.aborted || !detail?.customer?.id) return;
    openCoachHistorySheet({
      request,
      signal,
      currentCustomerId: detail.customer.id,
      activeConversationId: chatSession?.getConversationId?.() || '',
      lockCustomer: true,
      onPick: conv => {
        if (activeSidebarTab !== 'coach') {
          activeSidebarTab = 'coach';
          draw();
        }
        chatSession?.hydrateConversation(conv);
      },
      onRevoked: (_code, message) => revokeSession(currentToken(), message),
    });
  }

  function openPlanModal(text, onCreated) {
    if (!plans?.perform || !detail?.customer || currentReadOnly() || currentRestricted()) return;
    const sheet = planSheet = chatSheet('转为内部计划', signal);
    const panelNode = plans.mount(detail);
    sheet.body.append(panelNode);
    sheet.dialog.addEventListener('close', () => {
      if (planSheet === sheet) planSheet = null;
      if (!signal.aborted && activeSidebarTab === 'profile' && !archive) draw();
    }, { once: true });
    sheet.open();
    plans.perform(null, 'create', {
      suggestion: true,
      onCreated: created => {
        onCreated?.(created);
        sheet.close();
      },
      choices: [{
        kind: 'check',
        title: text.trim().split(/[。\n]/)[0].trim().slice(0, 100) || '核对军师建议',
        reason: '来自军师的建议，保存前可修改。默认仅内部核对。',
      }],
    });
  }

  function openPlanOverview() {
    if (options.insideDrawer) {
      options.onProfile?.();
      return;
    }
    if (!customerId) {
      chatSession?.cancelVoice();
      activeSidebarTab = 'profile';
      draw();
      return;
    }
    if (!plans?.mount || !detail) return;
    const sheet = planSheet = chatSheet('跟进计划', signal);
    sheet.body.append(plans.mount(detail));
    sheet.dialog.addEventListener('close', () => {
      if (planSheet === sheet) planSheet = null;
    }, { once: true });
    sheet.open();
  }

  function ensurePlans() {
    if (plans || !detail?.customer?.id) return;
    const cid = detail.customer.id;
    if (options.insideDrawer) {
      plans = { refresh: options.refreshPlans };
      return;
    }
    plans = customerFollowups({
      request,
      id: cid,
      signal,
      onAccessLost: customerGone,
      onSnapshot(data) {
        planData = data;
        chatSession?.notifyContextChanged();
      },
      onRestriction(mode) {
        const blocked = ['stop', 'wait', 'closed'].includes(mode);
        if (blocked === planRestricted || signal.aborted) return;
        planRestricted = blocked;
        if (blocked) {
          chatSession?.syncRestriction(true, '客户已设勿扰或限制联系，军师已暂停主动跟进建议。');
        }
        if (!archive) draw();
      },
    });
    plans.mount(detail);
  }

  function ensureChatSession() {
    if (chatSession || !detail?.customer) return;
    const customer = detail.customer;
    const isReadOnly = currentReadOnly();
    const actions = detail.access?.actions;
    const screenshotsAllowed = hasWeComEvidence(customer.id) && actions?.uploadScreenshot !== false && actions?.confirmScreenshot !== false;
    const recordingAllowed = actions?.uploadRecording !== false;
    const isWecomSidebar = !customerId && !options.insideDrawer;

    chatSession = createCoachChat({
      request,
      openStream,
      signal,
      currentToken,
      revokeSession,
      customerId: customer.id,
      customerName: customer.name || '未命名客户',
      canUploadScreenshot: screenshotsAllowed,
      canUploadRecording: recordingAllowed,
      canCreatePlan: () => {
        if (options.insideDrawer) return Boolean(options.canPlan?.());
        return !currentReadOnly() && !currentRestricted() && Boolean(planData?.canEdit && !planData?.restriction);
      },
      onCreatePlan: (text, onCreated) => {
        if (options.insideDrawer) options.onNextStep?.(text, onCreated);
        else openPlanModal(text, onCreated);
      },
      onViewPlan: openPlanOverview,
      getPlanData: () => (options.insideDrawer ? options.getContext?.() : planData),
      isContactBlocked: () => currentRestricted() || currentReadOnly(),
      restrictedReason: currentRestrictionReason(),
      readOnly: isReadOnly,
      wecomSendText: bridge?.sendText || null,
      verifyContact: bridge?.readCurrentContact ? verifyContact : null,
      onPostSendFollowup: attachPostFollowPrompt,
      draftStore: coachDrafts,
      draftKey: customer.id,
      enablePasteImages: !isReadOnly && screenshotsAllowed,
      enableDropFiles: isWecomSidebar && !isReadOnly,
      autoAskToggle: isWecomSidebar && screenshotsAllowed ? {
        get: () => autoChainCoach,
        set: value => { autoChainCoach = Boolean(value); },
      } : null,
      onScreenshotSaved: receipt => {
        if (Number.isSafeInteger(receipt?.customerVersion) && detail) {
          detail = { ...detail, version: receipt.customerVersion };
        }
        void plans?.refresh?.();
      },
      onAutoAsk: () => {
        if (activeSidebarTab !== 'coach') {
          activeSidebarTab = 'coach';
          draw();
        }
      },
      onAudioSaved: uploaded => {
        if (Number.isSafeInteger(uploaded?.version) && detail) {
          detail = { ...detail, version: uploaded.version };
        }
        void plans?.refresh?.();
        void loadSidebarProfile(customer.id, true);
        chatSession?.notifyContextChanged();
      },
      onCustomerGone: customerGone,
      onOpenHistory: openHistory,
      showInlineHeader: Boolean(options.insideDrawer),
      isInsideDrawer: Boolean(options.insideDrawer),
    });

    if (options.insideDrawer) {
      options.onContextReady?.(() => chatSession?.notifyContextChanged());
      options.onAskReady?.(q => { void chatSession?.askQuestion(q); });
      options.ready?.(receipt => { void chatSession?.triggerAutoScreenshot(receipt); });
    }
  }

  let drawCleanup = null;

  // 客户档案在本页展开。切客检测和写入前的客户核对仍由侧栏负责，切客会连同档案一起重建。
  function openArchive() {
    if (signal.aborted || archive) return;
    if (chatSession?.isRunning?.()) return toast('请等待当前操作结束后切换');
    chatSession?.cancelVoice();
    drawCleanup?.();
    drawCleanup = null;
    const view = archive = new AbortController();
    signal.addEventListener('abort', () => view.abort(), { once: true, signal: view.signal });
    const coachDrawer = inner => sidebarPage({ ...options, ...inner, request, boundBridge: bridge, renderWorkbench: null });
    options.renderWorkbench({
      request, signal: view.signal, show, id: detail.customer.id, inWecom: true, coachDrawer,
      noteDrafts: options.noteDrafts, back: () => void closeArchive(view),
    });
  }

  async function closeArchive(view) {
    if (signal.aborted || archive !== view) return;
    view.abort();
    show(loading('正在返回 AI 军师…'));
    try {
      const latest = await request('/customers/' + encodeURIComponent(detail.customer.id), { signal });
      if (latest?.customer) detail = latest;
    } catch (error) {
      if (signal.aborted) return;
      if (streamRevocation(error.code) === 'customer') return customerGone();
      toast(error.message);
    }
    if (signal.aborted) return;
    archive = null;
    void plans?.refresh?.();
    if (currentRestricted() || currentReadOnly()) {
      chatSession?.syncRestriction(true, currentRestrictionReason());
    }
    draw();
  }

  function renderProfilePane(viewSignal) {
    const customer = detail.customer;
    const isReadOnly = currentReadOnly();
    const isRestricted = currentRestricted();
    const actions = detail.access?.actions;
    const blockedPlan = planRestricted || planRestriction(customer);
    const screenshotsAllowed = hasWeComEvidence(customer.id) && actions?.uploadScreenshot !== false && actions?.confirmScreenshot !== false;

    const pane = element('div', undefined, 'mc-sidebar-profile-pane');

    // 待处理 AI 建议
    const pendingSuggestions = [customer.aiPendingSuggestion, customer.gradeSuggestion].filter(Boolean);
    for (const suggestion of pendingSuggestions) {
      const sCard = element('section', undefined, 'detail-card suggestion-card');
      const sHead = element('div', undefined, 'card-heading');
      const titleText = suggestion.type === 'grade'
        ? '建议改为 ' + suggestion.grade + ' 级'
        : stageLabels[suggestion.type] || '待确认建议';
      sHead.append(element('span', 'AI 建议', 'ai-label'), element('strong', titleText));
      sCard.append(sHead);
      if (suggestion.reason) sCard.append(element('p', endReasons[suggestion.reason] || suggestion.reason));
      if (suggestion.quote) sCard.append(element('p', '“' + suggestion.quote + '”', 'portrait-quote'));
      if (!isReadOnly && suggestion.signature) {
        const sOps = element('div', undefined, 'inline-actions');
        const adoptBtn = actionButton(suggestion.type === 'won' ? '去登记成交 →' : '一键采纳', async () => {
          if (suggestion.type === 'won' || (suggestion.type === 'sleeping' && !suggestion.wakeAt)) {
            location.href = homePath + 'c/' + encodeURIComponent(customer.id);
            return;
          }
          adoptBtn.disabled = true;
          try {
            const payload = {
              version: detail.version,
              signature: suggestion.signature,
              decision: 'accept',
              ...(suggestion.type === 'sleeping' && suggestion.wakeAt ? { wakeAt: suggestion.wakeAt } : {}),
            };
            const res = await request('/customers/' + encodeURIComponent(customer.id) + '/crm/suggestion', {
              method: 'POST', json: payload, signal,
            });
            if (signal.aborted) return;
            detail = { ...detail, version: res.version, customer: { ...detail.customer, ...res.customer } };
            toast('已采纳 AI 建议');
            draw();
          } catch (err) {
            if (!signal.aborted) toast(err.message || '采纳失败');
          } finally {
            if (!signal.aborted) adoptBtn.disabled = false;
          }
        });
        adoptBtn.classList.add('cobalt-soft', 'inline-mini-btn');
        const skipBtn = actionButton('忽略', async () => {
          skipBtn.disabled = true;
          try {
            const res = await request('/customers/' + encodeURIComponent(customer.id) + '/crm/suggestion', {
              method: 'POST', json: { version: detail.version, signature: suggestion.signature, decision: 'dismiss' }, signal,
            });
            if (signal.aborted) return;
            detail = { ...detail, version: res.version, customer: { ...detail.customer, ...res.customer } };
            toast('已忽略建议');
            draw();
          } catch (err) {
            if (!signal.aborted) toast(err.message || '操作失败');
          } finally {
            if (!signal.aborted) skipBtn.disabled = false;
          }
        });
        skipBtn.classList.add('quiet', 'inline-mini-btn');
        sOps.append(adoptBtn, skipBtn);
        sCard.append(sOps);
      }
      pane.append(sCard);
    }

    // 四组事实画像（灰度开启时）；404 时静默回退到旧 6 维画像与缺口提问；5xx/网络错误不回退并给重试。
    if (profileMode === 'facts' && factsProfile) {
      const readOnly = profileIsReadOnly({ detail, profile: factsProfile });
      const canEditP = profileCanEditPortrait({ detail, profile: factsProfile });
      const askGapFn = !readOnly && !isRestricted ? label => {
        activeSidebarTab = 'coach';
        draw();
        void chatSession?.askQuestion('请结合现有画像，用自然不生硬的方式向客户了解「' + label + '」，不要像查户口');
      } : null;
      pane.append(renderFactsProfilePanel({
        request, signal: viewSignal, profile: factsProfile,
        readOnly,
        canEditPortrait: canEditP,
        busy: portraitBusy,
        notice: profileNotice,
        expandedFields,
        expandedChanges,
        expandedMissing,
        onToggleField: key => {
          if (expandedFields.has(key)) expandedFields.delete(key);
          else expandedFields.add(key);
          draw();
        },
        onToggleChanges: () => { expandedChanges = !expandedChanges; draw(); },
        onToggleMissing: () => { expandedMissing = !expandedMissing; draw(); },
        onReview: (item, decision) => void submitSidebarReview(customer.id, item, decision),
        onEditField: async (_fieldKey, portraitKey, label, currentVal) => {
          if (portraitBusy) return;
          const cleaned = await pagePrompt('修改「' + label + '」（1–60 字）', currentVal || '', { maxLength: 60, okLabel: '保存', signal: viewSignal });
          if (cleaned === null || portraitBusy || signal.aborted) return;
          await mutateSidebarPortrait(customer.id, { [portraitKey]: { value: cleaned } }, label + '已保存');
        },
        onRestoreField: async (_fieldKey, portraitKey, label) => {
          if (portraitBusy) return;
          if (!await pageConfirm('移除人工修改，恢复为 AI 提取结果？', { okLabel: '还原', signal: viewSignal })) return;
          await mutateSidebarPortrait(customer.id, { [portraitKey]: { restore: true } }, label + '已恢复 AI 提取');
        },
        onAskGap: askGapFn,
        onInspectField: (fieldView, entry) => openFactsEvidenceSheet({
          request, profile:factsProfile, fieldView,
          focusEntry: entry,
          readOnly,
          busy: portraitBusy,
          signal: viewSignal,
          formatTime: businessTimestamp,
          onReview: (item, decision) => void submitSidebarReview(customer.id, item, decision),
          onLocate: item => void locateSidebarEvidence(item),
        }),
        onLocateEvidence: item => void locateSidebarEvidence(item),
      }));
    } else if (profileMode === 'error') {
      pane.append(renderFactsProfileError(profileError, () => void loadSidebarProfile(customer.id, true)));
    } else if (profileMode === 'loading') {
      const loadingCard = element('section', undefined, 'detail-card facts-profile');
      loadingCard.append(element('h2', '客户画像'), element('p', '正在读取客户画像…', 'list-state'));
      pane.append(loadingCard);
    } else {
      // 6 维画像缺口提问：点缺口直接切回对话页向军师提问
      const missingDims = portraitData?.fields
        ? sidebarPortraitSpecs.filter(([k]) => !portraitData.fields[k]?.value)
        : [];
      if (missingDims.length && !isRestricted && !isReadOnly) {
        const gapCard = element('section', undefined, 'detail-card sidebar-gaps-card');
        gapCard.append(element('h2', '画像缺口提问'));
        const gapRow = element('div', undefined, 'quick-chips');
        for (const [, label] of missingDims.slice(0, 4)) {
          const gBtn = actionButton('+ 问' + label.replace(/与.*|\/.*/, ''), () => {
            activeSidebarTab = 'coach';
            draw();
            void chatSession?.askQuestion('请结合现有画像，用自然不生硬的方式向客户了解「' + label + '」，不要像查户口');
          });
          gBtn.classList.add('quick-chip', 'gap-chip');
          gapRow.append(gBtn);
        }
        gapCard.append(gapRow);
        pane.append(gapCard);
      }
    }

    // 30 秒跟进速记（保留「挖出痛点」计入有效沟通）
    if (!isReadOnly && actions?.quickNote !== false) {
      const noteCard = element('form', undefined, 'detail-card');
      noteCard.append(element('h2', '30 秒跟进速记'));
      const selectedTags = noteDraft.tags;
      const chipRow = element('div', undefined, 'quick-chips');
      for (const tag of sidebarQuickTags) {
        const btn = actionButton(tag, () => {
          if (selectedTags.has(tag)) selectedTags.delete(tag);
          else selectedTags.add(tag);
          btn.setAttribute('aria-pressed', String(selectedTags.has(tag)));
        });
        btn.classList.add('quick-chip');
        btn.setAttribute('aria-pressed', String(selectedTags.has(tag)));
        chipRow.append(btn);
      }
      let pickedDate = noteDraft.day;
      const dateRow = element('div', undefined, 'quick-chips');
      if (!blockedPlan) {
        const today = shanghaiDay();
        const dateBtns = [];
        for (const [label, day] of [['明天', nextBusinessDay()], ['+3工作日', addBusinessDays(today, 3)], ['+7天', sidebarShiftDays(today, 7)]]) {
          const db = actionButton('下次 ' + label, () => {
            noteDraft.day = pickedDate = pickedDate === day ? '' : day;
            for (const item of dateBtns) item.btn.setAttribute('aria-pressed', String(item.day === pickedDate));
          });
          db.classList.add('quick-chip');
          db.setAttribute('aria-pressed', String(pickedDate === day));
          dateBtns.push({ day, btn: db });
          dateRow.append(db);
        }
      }
      const noteInput = element('textarea');
      noteInput.rows = 2;
      noteInput.value = noteDraft.text;
      noteInput.addEventListener('input', () => { noteDraft.text = noteInput.value; });
      noteInput.maxLength = 2000;
      noteInput.placeholder = '记一条跟进要点（可仅点标签 + 排期）…';
      const saveNoteBtn = element('button', '保存跟进', 'action primary');
      saveNoteBtn.type = 'submit';
      noteCard.append(chipRow, ...(blockedPlan ? [] : [dateRow]), noteInput, saveNoteBtn);
      noteCard.addEventListener('submit', async event => {
        event.preventDefault();
        const text = noteInput.value.trim();
        if (!text && !selectedTags.size) return toast('请填写跟进内容或点选至少一个标签');
        saveNoteBtn.disabled = true;
        try {
          const updated = await request('/customers/' + encodeURIComponent(customer.id) + '/quick-note', {
            method: 'POST',
            json: {
              version: detail.version,
              text,
              quickTags: [...selectedTags],
              source: 'note',
              ...(pickedDate && !blockedPlan ? { nextFollowAt: pickedDate } : {}),
            },
            signal,
          });
          if (!signal.aborted && updated?.customer) detail = updated;
          if (!signal.aborted) {
            toast(pickedDate ? '已保存并排期至 ' + pickedDate : '跟进速记已保存');
            noteDraft.text = noteDraft.day = '';
            selectedTags.clear();
            void plans?.refresh?.();
            draw();
          }
        } catch (err) {
          if (!signal.aborted) toast(err.message || '保存失败');
        } finally {
          if (!signal.aborted) saveNoteBtn.disabled = false;
        }
      });
      pane.append(noteCard);
    }

    // 旧版 6 维客户画像（仅 404 回退时显示）
    if (profileMode === 'legacy') {
      const pCard = element('section', undefined, 'detail-card');
      const pFields = portraitData?.fields || {};
      const filled = sidebarPortraitSpecs.filter(([k]) => Boolean(pFields[k]?.value)).length;
      const pHead = element('div', undefined, 'card-heading');
      pHead.append(element('h2', '6 维客户画像'), element('span', 'AI 已提取 ' + filled + '/6', 'status-badge ' + (filled >= 4 ? 'ok' : 'info')));
      pCard.append(pHead);
      const pGrid = element('div', undefined, 'portrait-grid');
      for (const [key, fallbackLabel] of sidebarPortraitSpecs) {
        const f = pFields[key] || {};
        const label = f.label || fallbackLabel;
        const cell = element('div', undefined, 'portrait-cell');
        const ch = element('div', undefined, 'portrait-cell-head');
        const lbl = element('span', undefined, 'card-heading');
        lbl.append(element('span', label));
        if (f.value) lbl.append(element('span', f.manual ? '手动' : 'AI', 'status-badge ' + (f.manual ? '' : 'info')));
        ch.append(lbl);
        if (!isReadOnly && actions?.portrait !== false && portraitData?.version) {
          const ed = actionButton('改', async () => {
            if (portraitBusy) return;
            const cleaned = await pagePrompt('修改「' + label + '」（1–60 字）', f.value || '', { maxLength: 60, okLabel: '保存', signal: viewSignal });
            if (cleaned === null || portraitBusy || signal.aborted) return;
            portraitBusy = true;
            request('/customers/' + encodeURIComponent(customer.id) + '/portrait', {
              method: 'POST', json: { version: portraitData.version, changes: { [key]: { value: cleaned } } }, signal,
            }).then(updated => {
              if (!signal.aborted) { portraitData = updated; toast(label + '已保存'); draw(); }
            }, err => { if (!signal.aborted) toast(err.message || '保存失败'); }).finally(() => { portraitBusy = false; });
          });
          ed.classList.add('quiet', 'inline-mini-btn');
          ch.append(ed);
        }
        cell.append(ch, element('div', f.value || '待沟通明确', 'portrait-val' + (f.value ? '' : ' empty')));
        if (f.quote) cell.append(element('div', '“' + f.quote + '”', 'portrait-quote'));
        pGrid.append(cell);
      }
      pCard.append(pGrid);
      pane.append(pCard);
    }

    // 三层标签
    const { systemTags, productTags, customTags } = extractTagGroups(customer);
    const tagCard = element('section', undefined, 'detail-card');
    tagCard.append(element('h2', '三层标签'));
    tagCard.append(tagPillBar({
      systemTags,
      productTags,
      customTags,
      readOnly: isReadOnly,
      onSave: async ({ customTags: nextCustom, productTags: nextProducts }) => {
        try {
          const res = await request('/customers/' + encodeURIComponent(customer.id) + '/crm', {
            method: 'POST', json: { version: detail.version, customTags: nextCustom, productTags: nextProducts }, signal,
          });
          if (signal.aborted) return;
          detail = { ...detail, version: res.version, customer: { ...detail.customer, ...res.customer } };
          toast('标签已更新');
          draw();
        } catch (error) {
          if (!signal.aborted) toast(error.message || '标签保存失败');
        }
      },
    }));
    pane.append(tagCard);

    // 待补录音 + 跟进计划
    if (!isReadOnly && screenshotsAllowed && actions?.uploadRecording !== false) {
      const pendingBtn = actionButton('查看待补录音', () => callPendingList({
        request, signal: viewSignal, customerId: customer.id,
        onSelect: slot => void openPendingCall(slot, request, viewSignal, () => {
          void plans?.refresh?.();
          void loadSidebarProfile(customer.id, true);
          chatSession?.notifyContextChanged();
          draw();
        }),
      }));
      pane.append(pendingBtn);
    }
    if (plans?.mount) pane.append(plans.mount(detail));
    return pane;
  }

  function draw() {
    if (signal.aborted || archive || !detail?.customer) return;
    drawCleanup?.();
    const viewController = new AbortController();
    const viewSignal = viewController.signal;
    const onScopeAbort = () => viewController.abort();
    signal.addEventListener('abort', onScopeAbort, { once: true });
    drawCleanup = () => {
      signal.removeEventListener('abort', onScopeAbort);
      viewController.abort();
    };

    ensurePlans();
    ensureChatSession();

    const customer = detail.customer;
    const isReadOnly = currentReadOnly();
    const isWecomSidebar = !customerId && !options.insideDrawer;

    const main = element('main', undefined, 'coach-shell sidebar-page' + (options.insideDrawer ? ' is-drawer-host' : ''));
    main.append(element('h1', (customer.name || '客户') + ' · AI 军师', 'sr-only'));

    if (!options.insideDrawer) {
      const head = element('section', undefined, 'mc-coach-head');
      const headLeft = element('div', undefined, 'mc-coach-head-left');
      if (back) {
        const backBtn = pageBack('返回', back);
        backBtn.setAttribute('aria-label', '回客户详情');
        headLeft.append(backBtn);
      }
      const nameWrap = element('div', undefined, 'mc-coach-head-title');
      const stageText = stageLabels[customer.stage] || '';
      nameWrap.append(
        element('strong', customer.name || '未命名客户'),
        gradeBadge(customer.grade?.grade),
        ...(stageText ? [element('span', stageText, 'stage-label')] : [])
      );
      if (isReadOnly) nameWrap.append(element('span', '只读', 'meta-flag'));
      headLeft.append(nameWrap);

      const headOps = element('div', undefined, 'mc-coach-head-ops');
      const historyBtn = actionButton('', openHistory);
      historyBtn.className = 'mc-icon-btn';
      historyBtn.setAttribute('aria-label', '历史对话');
      historyBtn.title = '历史对话';
      historyBtn.append(iconSvg('history', 17));

      const newBtn = actionButton('', () => {
        if (activeSidebarTab !== 'coach') {
          activeSidebarTab = 'coach';
          draw();
        }
        chatSession?.startNewChat();
      });
      newBtn.className = 'mc-icon-btn';
      newBtn.setAttribute('aria-label', '新对话');
      newBtn.title = '新对话';
      newBtn.disabled = currentRestricted() || isReadOnly;
      newBtn.append(iconSvg('plus', 17));

      headOps.append(historyBtn, newBtn);
      if (isWecomSidebar) {
        const archiveEntry = options.renderWorkbench
          ? actionButton('客户档案', openArchive)
          : actionLink('客户档案', homePath + 'c/' + encodeURIComponent(customer.id));
        archiveEntry.classList.add('mc-archive-btn');
        headOps.append(archiveEntry);
      }
      head.append(headLeft, headOps);
      main.append(head);

      const gradeHint = factsProfile?.grade?.reviewHint || customer.grade?.reviewHint || null;
      const hintNode = renderGradeReviewHint(gradeHint, item => void locateSidebarEvidence(item));
      if (hintNode) {
        const hintWrap = element('div', undefined, 'facts-sidebar-hint');
        hintWrap.append(hintNode);
        main.append(hintWrap);
      }

      if (isWecomSidebar) {
        const pendingCount = [customer.aiPendingSuggestion, customer.gradeSuggestion].filter(Boolean).length + (factsProfile?.progress?.review || 0);
        const tabWrap = element('div', undefined, 'mc-sidebar-tabs');
        tabWrap.append(segmentedTabs({
          ariaLabel: '侧边栏功能切换',
          activeKey: activeSidebarTab,
          items: [
            { key: 'coach', label: 'AI 军师' },
            { key: 'profile', label: '画像与速记', ...(pendingCount ? { count: pendingCount } : {}) },
          ],
          onChange(next) {
            if (chatSession?.isRunning?.()) return toast('请等待当前操作结束后切换');
            if (next !== 'coach') chatSession?.cancelVoice();
            activeSidebarTab = next;
            draw();
          },
        }));
        main.append(tabWrap);
      }
    }

    if (options.insideDrawer || customerId || activeSidebarTab === 'coach') {
      main.append(chatSession.root);
    } else {
      main.append(renderProfilePane(viewSignal));
    }

    show(main);
  }

  async function start() {
    try {
      if (customerId) {
        bridge = { sendText: null };
        detail = await request('/customers/' + encodeURIComponent(customerId), { signal });
        if (options.boundBridge) bridge = options.boundBridge;
        if (signal.aborted) return;
        portraitData = null;
        factsProfile = null;
        profileError = null;
        profileStarted = false;
        profileMode = 'legacy';
        return draw();
      }
      bridge = await sidebarIdentifyContact({ request, signal, url });
      if (signal.aborted) return;
      if (!bridge) {
        return unavailable('请在企业微信里打开', '在与客户的单聊里，点聊天工具栏的「销售工作台」即可使用 AI 军师。',
          actionLink('打开客户列表', homePath));
      }
      detail = await request('/customers/by-external?' + new URLSearchParams({ corpId: bridge.corpId, externalId: bridge.externalId }), { signal });
      if (signal.aborted) return;
      portraitData = null;
      factsProfile = null;
      profileError = null;
      profileStarted = false;
      profileMode = 'loading';
      void loadSidebarProfile(detail.customer?.id);
      draw();
    } catch (error) {
      if (signal.aborted) return;
      if (error.code === 'CUSTOMER_NOT_FOUND' && customerId) {
        return unavailable('找不到这位客户', '客户可能已转交或不在你名下，请回到客户列表刷新。');
      }
      if (error.code === 'CUSTOMER_NOT_FOUND') {
        return unavailable('这位客户还不在工作台里', '可能是刚加的好友还在同步，或不在你名下。稍后再试，或在电脑端认领。',
          actionButton('重新识别', start));
      }
      if (streamRevocation(error.code) === 'session') {
        return revokeSession(currentToken(), error.message);
      }
      unavailable('暂时无法使用', error.message, actionButton('重试', start));
    }
  }

  start();
}


// H5 菜单、客户详情和画像抽屉共用。企微侧栏仍由 sidebarPage 锁定当前联系人。
function coachPageTitle(item) {
  const name = item?.name || '未命名客户';
  const short = name.split(/\s+·\s+/u)[0];
  return item?.organization && !short.includes(item.organization) ? short + ' · ' + item.organization : name;
}

function coachStandalonePage({
  request,
  openStream,
  signal: pageSignal,
  show,
  back,
  currentToken = () => null,
  revokeSession = () => {},
  coachDrafts = null,
  customerId: originId = '',
  insideDrawer = false,
  ...drawer
}) {
  if (pageSignal.aborted) return;

  const scope = new AbortController();
  const signal = scope.signal;
  pageSignal.addEventListener('abort', () => scope.abort(), { once: true, signal });

  let currentId = originId;
  let reply = Boolean(originId);
  const atOrigin = () => insideDrawer && currentId === originId;
  let currentLabel = '';
  let detail = null;
  let detailLoading = false;
  let detailError = '';
  let detailGone = false;
  let planRestricted = false;
  let planData = null;
  let plans = null;
  let chatSession = null;
  let customerScope = null;
  let activeConversationId = '';
  let transitionNote = '';
  let pendingHydrate = null;
  let hostLocked = '';
  let planSheet = null;

  function resetCustomerScope() {
    customerScope?.abort();
    if (insideDrawer && customerScope) {
      drawer.onAskReady?.(null);
      drawer.ready?.(null);
      drawer.onContextReady?.(null);
    }
    customerScope = new AbortController();
    const cs = customerScope;
    signal.addEventListener('abort', () => cs.abort(), { once: true, signal: cs.signal });
    chatSession = null;
    plans = null;
    planData = null;
    planRestricted = false;
    return cs.signal;
  }

  function currentReadOnly() {
    const card = detail?.customer;
    return Boolean(detail?.readOnly || detail?.canEdit !== true || card?.readOnly || card?.canEdit === false);
  }

  function currentRestricted() {
    const card = detail?.customer;
    const actions = detail?.access?.actions;
    return Boolean(detailGone || card?.contactRestricted || planRestricted || actions?.coach !== true || (atOrigin() && drawer.contactBlocked?.()));
  }

  function openPicker() {
    if (signal.aborted || hostLocked) return;
    openCoachCustomerPicker({
      request,
      signal,
      currentId,
      hasConversation: Boolean(activeConversationId),
      onSelect: item => selectCustomer(item),
      onClear: () => switchMode(false),
      onRevoked: (_code, msg) => revokeSession(currentToken(), msg),
    });
  }

  function openHistory() {
    if (signal.aborted || hostLocked) return;
    openCoachHistorySheet({
      request,
      signal,
      currentCustomerId: currentId || null,
      activeConversationId,
      lockCustomer: false,
      onPick: conv => openHistoryConversation(conv),
      onRevoked: (_code, msg) => revokeSession(currentToken(), msg),
    });
  }

  function startNewChat() {
    if (signal.aborted || hostLocked) return;
    transitionNote = '';
    pendingHydrate = null;
    activeConversationId = '';
    if (chatSession) {
      chatSession.startNewChat();
      draw();
    } else {
      mountGeneralOrCustomer();
    }
  }

  function selectCustomer(item) {
    const nextId = item?.id || '';
    if (signal.aborted || hostLocked || !nextId || nextId === currentId) return;
    reply = true;
    currentId = nextId;
    currentLabel = coachPageTitle(item);
    detail = null;
    detailError = '';
    detailGone = false;
    activeConversationId = '';
    pendingHydrate = null;
    transitionNote = '已切换为「' + currentLabel + '」，已开始新对话';
    mountGeneralOrCustomer();
  }

  function switchMode(nextReply) {
    if (signal.aborted || hostLocked || nextReply === reply) return;
    reply = nextReply;
    currentId = '';
    currentLabel = '';
    detail = null;
    detailError = '';
    detailGone = false;
    activeConversationId = '';
    pendingHydrate = null;
    transitionNote = '';
    mountGeneralOrCustomer();
  }

  function openHistoryConversation(conv) {
    if (!conv || signal.aborted || hostLocked) return;
    const targetCid = typeof conv.customerId === 'string' && conv.customerId ? conv.customerId : '';
    transitionNote = '';
    activeConversationId = conv.conversationId || '';
    const sameMode = reply === coachReplyHistory(conv);
    reply = coachReplyHistory(conv);
    if (sameMode && targetCid === currentId && chatSession && !detailGone && !planRestricted) {
      chatSession.hydrateConversation(conv);
      return;
    }
    currentId = targetCid;
    currentLabel = conv.customerName || '';
    detail = null;
    detailError = '';
    detailGone = false;
    pendingHydrate = conv;
    mountGeneralOrCustomer();
  }

  function openPlanModal(text, onCreated) {
    if (!plans?.perform || !detail?.customer || currentReadOnly() || currentRestricted()) return;
    const cs = customerScope?.signal || signal;
    const sheet = planSheet = chatSheet('转为内部计划', cs);
    sheet.body.append(plans.mount(detail));
    sheet.dialog.addEventListener('close', () => {
      if (planSheet === sheet) planSheet = null;
    }, { once: true });
    sheet.open();
    plans.perform(null, 'create', {
      suggestion: true,
      onCreated: created => {
        onCreated?.(created);
        sheet.close();
      },
      choices: [{
        kind: 'check',
        title: text.trim().split(/[。\n]/)[0].trim().slice(0, 100) || '核对军师建议',
        reason: '来自军师的建议，保存前可修改。默认仅内部核对。',
      }],
    });
  }

  function openPlanOverview() {
    if (!plans?.mount || !detail) return;
    const cs = customerScope?.signal || signal;
    const sheet = planSheet = chatSheet('跟进计划', cs);
    sheet.body.append(plans.mount(detail));
    sheet.dialog.addEventListener('close', () => {
      if (planSheet === sheet) planSheet = null;
    }, { once: true });
    sheet.open();
  }

  function mountChatForCurrent(cs) {
    const isCustomer = Boolean(currentId && detail?.customer?.id === currentId);
    if (cs.aborted || (currentId && (!isCustomer || currentReadOnly() || currentRestricted()))) return;
    const unlinked = reply && !currentId;
    const embedded = atOrigin();
    const card = isCustomer ? detail.customer : null;
    const actions = detail?.access?.actions;
    const screenshotsAllowed = Boolean(isCustomer && hasWeComEvidence(currentId) &&
      actions?.uploadScreenshot === true && actions?.confirmScreenshot === true);
    const recordingAllowed = Boolean(isCustomer && actions?.uploadRecording === true);

    if (embedded) {
      plans = { refresh: drawer.refreshPlans };
    } else if (isCustomer) {
      plans = customerFollowups({
        request,
        id: currentId,
        signal: cs,
        onAccessLost() {
          if (cs.aborted) return;
          detailGone = true;
          chatSession?.syncRestriction(true, '这位客户已不在你名下，或已转交给别人。');
          draw();
        },
        onSnapshot(data) {
          if (cs.aborted) return;
          planData = data;
          chatSession?.notifyContextChanged();
        },
        onRestriction(mode) {
          const blocked = ['stop', 'wait', 'closed'].includes(mode);
          if (!blocked || planRestricted || cs.aborted) return;
          planRestricted = true;
          chatSession?.syncRestriction(true, '客户已设勿扰或限制联系，军师已暂停主动跟进建议。');
          draw();
        },
      });
      plans.mount(detail);
    }

    chatSession = createCoachChat({
      request,
      openStream,
      signal: cs,
      currentToken,
      revokeSession,
      customerId: isCustomer ? currentId : null,
      coachMode: reply ? 'reply' : 'knowledge',
      canUploadTempScreenshot: unlinked,
      recentSlot: unlinked ? recentCustomers(cs) : null,
      customerName: card ? coachPageTitle(card) : '',
      canUploadScreenshot: screenshotsAllowed,
      canUploadRecording: recordingAllowed,
      canCreatePlan: () => embedded ? drawer.canPlan?.() : Boolean(isCustomer && !currentReadOnly() && !currentRestricted() && planData?.canEdit && !planData?.restriction),
      onCreatePlan: embedded ? drawer.onNextStep : isCustomer ? openPlanModal : null,
      onViewPlan: embedded ? drawer.onProfile : isCustomer ? openPlanOverview : null,
      getPlanData: () => embedded ? drawer.getContext?.() : planData,
      onOpenPicker: reply ? openPicker : null,
      isInsideDrawer: insideDrawer,
      isContactBlocked: () => Boolean(isCustomer && (currentRestricted() || currentReadOnly())),
      readOnly: isCustomer ? currentReadOnly() : false,
      draftStore: unlinked ? null : coachDrafts,
      draftKey: isCustomer ? currentId : '__general__',
      transitionNote,
      enablePasteImages: screenshotsAllowed || !currentId,
      onScreenshotSaved: receipt => {
        if (cs.aborted) return;
        if (Number.isSafeInteger(receipt?.customerVersion) && detail) {
          detail = { ...detail, version: receipt.customerVersion };
        }
        void plans?.refresh?.();
      },
      onAudioSaved: uploaded => {
        if (cs.aborted) return;
        if (Number.isSafeInteger(uploaded?.version) && detail) {
          detail = { ...detail, version: uploaded.version };
        }
        void plans?.refresh?.();
      },
      onCustomerGone() {
        if (cs.aborted) return;
        detailGone = true;
        draw();
      },
      onConversationChange: id => { if (!cs.aborted) activeConversationId = id; },
      onRevoked: (code, message) => {
        if (cs.aborted) return;
        if (unlinked || streamRevocation(code) === 'session') hostLocked = message || '登录已失效，请重新登录。';
        else if (code === 'READ_ONLY' && detail) detail.readOnly = true;
        else if (code === 'CONTACT_RESTRICTED') planRestricted = true;
        draw();
      },
      onOpenHistory: openHistory,
    });

    if (embedded) {
      // 回调只持有本次档案会话。切客后迟到的截图和画像问题不能发给新客户。
      const session = chatSession;
      drawer.onContextReady?.(() => session.notifyContextChanged());
      drawer.onAskReady?.(question => session.askQuestion(question));
      drawer.ready?.(receipt => session.triggerAutoScreenshot(receipt));
    }
    if (pendingHydrate && (pendingHydrate.customerId || '') === (isCustomer ? currentId : '')) {
      const conv = pendingHydrate;
      pendingHydrate = null;
      chatSession.hydrateConversation(conv);
    }
    draw();
  }

  function mountGeneralOrCustomer() {
    const cs = resetCustomerScope();
    if (!currentId) {
      detailLoading = false;
      detailError = '';
      detailGone = false;
      mountChatForCurrent(cs);
      return;
    }
    detailLoading = true;
    detailError = '';
    detailGone = false;
    draw();
    request('/customers/' + encodeURIComponent(currentId), { signal: cs })
      .then(res => {
        if (cs.aborted || signal.aborted) return;
        if (!res?.customer || res.customer.id !== currentId) {
          detailLoading = false;
          detailError = '客户资料不一致，请重新读取。';
          draw();
          return;
        }
        detail = res;
        currentLabel = coachPageTitle(res.customer);
        detailLoading = false;
        const canCoach = !currentReadOnly() && !currentRestricted();
        if (!canCoach) {
          // 勿扰、同事只读等限制客户不挂载提问会话，绝不自动改成无客户提问
          chatSession = null;
          draw();
          return;
        }
        mountChatForCurrent(cs);
      })
      .catch(failure => {
        if (cs.aborted || signal.aborted) return;
        detailLoading = false;
        const rev = streamRevocation(failure?.code);
        if (rev === 'session') {
          hostLocked = failure.message || '登录状态已失效，请重新登录。';
          revokeSession(currentToken(), hostLocked);
          draw();
          return;
        }
        if (rev === 'customer' || failure?.status === 404) {
          detailGone = true;
          draw();
          return;
        }
        detailError = failure?.message || '读取客户资料失败，请重试。';
        draw();
      });
  }

  function renderBlockedBody() {
    const body = element('div', undefined, 'mc-chat');
    const stream = element('div', undefined, 'mc-stream');
    const inner = element('div', undefined, 'mc-stream-inner');

    if (hostLocked) {
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      card.append(element('strong', '暂不可使用 AI 军师'), element('p', hostLocked));
      inner.append(card);
    } else if (detailLoading) {
      const card = element('section', undefined, 'mc-state-card');
      card.setAttribute('role', 'status');
      const row = element('div', undefined, 'mc-stream-status');
      row.append(element('i', undefined, 'mobile-spinner'), element('span', '正在核验客户资料与军师权限…'));
      card.append(row);
      inner.append(card);
    } else if (detailGone) {
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      card.append(
        element('strong', '这位客户已不在你名下'),
        element('p', '客户可能已转交或已移除，无法继续提问。')
      );
      inner.append(card);
    } else if (detailError) {
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      card.append(
        element('strong', '读取客户资料失败'),
        element('p', detailError),
        actionButton('重新读取', () => mountGeneralOrCustomer())
      );
      inner.append(card);
    } else if (detail?.customer) {
      const isRo = currentReadOnly();
      const restricted = Boolean(detail.customer.contactRestricted || planRestricted || atOrigin() && drawer.contactBlocked?.());
      const card = element('section', undefined, 'mc-state-card');
      card.dataset.tone = 'warn';
      card.setAttribute('role', 'alert');
      if (restricted) {
        card.append(
          element('strong', '客户已设勿扰 / 限制联系'),
          element('p', '已暂停该客户的军师建议与话术生成。')
        );
      } else if (isRo) {
        card.append(
          element('strong', '同事负责的客户（只读）'),
          element('p', '仅负责人本人可对该客户使用 AI 军师。')
        );
      } else {
        card.append(
          element('strong', '当前客户暂不可使用 AI 军师'),
          element('p', '当前会话或权限不支持对该客户提问。')
        );
      }
      inner.append(card);
    }
    if (!hostLocked && !detailLoading) {
      const actions = element('div', undefined, 'mc-block-actions');
      actions.append(actionButton('切换其他客户', openPicker), actionButton('切到「业务知识库问答」', () => switchMode(false)));
      inner.append(actions);
    }
    stream.append(inner);

    const dock = element('div', undefined, 'mc-dock');
    const fakeForm = element('div', undefined, 'mc-composer is-disabled');
    const row = element('div', undefined, 'mc-composer-row');
    const input = element('textarea', undefined, 'mc-input');
    input.rows = 1;
    input.disabled = true;
    input.readOnly = true;
    input.setAttribute('aria-label', '当前客户不可提问');
    input.placeholder = detailLoading ? '正在核验客户资料…'
      : detailGone ? '客户已不在你名下，无法提问'
        : currentReadOnly() ? '同事负责的客户为只读，无法提问'
          : '当前客户不可向军师提问';
    const sendBtn = element('button', undefined, 'mc-send-btn');
    sendBtn.type = 'button';
    sendBtn.disabled = true;
    sendBtn.setAttribute('aria-label', '发送');
    sendBtn.append(iconSvg('arrowUp', 18));
    row.append(input, sendBtn);
    fakeForm.append(row);
    dock.append(fakeForm);

    body.append(stream, dock);
    return body;
  }

  function renderModes() {
    const modes = element('div', undefined, 'mc-modes');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'AI 军师功能分区');
    for (const [isReply, name, badge, hint] of [
      [false, '业务知识库问答', '查业务', '查产品、报价、政策与红线 · 不绑客户'],
      [true, '聊单回复助手', '帮聊单', '上传聊天截图或关联客户，帮你写回复'],
    ]) {
      const btn = actionButton('', () => switchMode(isReply));
      btn.className = 'mc-mode';
      btn.dataset.kind = isReply ? 'reply' : 'kb';
      btn.setAttribute('aria-pressed', String(reply === isReply));
      btn.setAttribute('aria-label', name);
      btn.append(element('strong', name), element('b', badge), element('small', hint));
      modes.append(btn);
    }
    return modes;
  }

  function recentCustomers(cs) {
    const strip = element('div', undefined, 'mc-recent-strip');
    const token = currentToken();
    request('/customers?scope=mine&planBucket=all&archived=1&sort=recentTouch&limit=12', { signal: cs })
      .then(res => {
        if (cs.aborted || currentToken() !== token) return;
        const items = (res.items || []).filter(item => item.id && !item.readOnly && item.canEdit !== false &&
          !item.contactRestricted && item.access?.actions?.coach !== false && !item.planRestriction).slice(0, 4);
        if (!items.length) return;
        strip.append(element('small', '最近跟进'));
        for (const item of items) {
          const btn = actionButton(coachPageTitle(item), () => { if (!cs.aborted) selectCustomer(item); });
          btn.classList.add('mc-recent');
          strip.append(btn);
        }
      })
      .catch(error => {
        if (cs.aborted || currentToken() !== token || streamRevocation(error.code) !== 'session') return;
        hostLocked = error.message || '登录已失效，请重新登录。';
        customerScope.abort();
        draw();
        revokeSession(token, hostLocked);
      });
    return strip;
  }

  function renderContextBar() {
    const bar = element('div', undefined, 'mc-context-bar');
    if (!reply) {
      bar.append(element('strong', '仅检索公司官方知识库'),
        actionButton('要帮具体客户写回复？切到聊单助手 →', () => switchMode(true)));
      const scopes = element('div', undefined, 'mc-scopes');
      for (const text of ['官方价目与档位', '课程与交付方案', '销售制度与红线']) scopes.append(element('span', text));
      bar.append(scopes);
    } else if (!currentId) {
      bar.append(element('strong', '未绑客户 · 临时聊单分析'), actionButton('关联客户', openPicker));
      const scopes = element('div', undefined, 'mc-scopes');
      for (const text of ['直接传聊天截图', '官方知识库 + 实战打法', '不写入客户档案']) scopes.append(element('span', text));
      bar.append(scopes);
    } else {
      const card = detail?.customer;
      bar.append(element('strong', '当前聊单客户：' + (detailGone ? '已失去访问权限' : currentLabel || (detailLoading ? '正在核验' : '无法读取')), 'mc-name'));
      if (card && !detailGone && !currentReadOnly() && !currentRestricted()) {
        bar.append(gradeBadge(card.grade?.grade), element('span', stageLabels[card.stage] || '阶段待核', 'stage-label'),
          actionButton('切换客户', openPicker));
        if (!atOrigin()) bar.append(actionLink('档案', homePath + 'c/' + encodeURIComponent(currentId)));
        bar.append(element('small', '已结合：客户画像 · 官方知识库 · 成交案例战法'));
      }
    }
    return bar;
  }

  function draw() {
    if (signal.aborted) return;
    const main = element('main', undefined, 'coach-shell coach-standalone');

    main.dataset.mode = reply ? 'reply' : 'kb';
    const head = element('section', undefined, 'mc-coach-head');
    const headLeft = element('div', undefined, 'mc-coach-head-left');
    if (back) {
      const backBtn = pageBack('返回', back);
      backBtn.setAttribute('aria-label', originId ? '回客户详情' : '返回客户列表');
      headLeft.append(backBtn);
    }
    const titleWrap = element('div', undefined, 'mc-coach-head-title');
    titleWrap.append(iconSvg('sparkles', 16), element('h1', 'AI 军师'));
    headLeft.append(titleWrap);

    const headOps = element('div', undefined, 'mc-coach-head-ops');
    const historyBtn = actionButton('', openHistory);
    historyBtn.className = 'mc-icon-btn';
    historyBtn.setAttribute('aria-label', '历史对话');
    historyBtn.title = '历史对话';
    historyBtn.disabled = Boolean(hostLocked);
    historyBtn.append(iconSvg('history', 17));

    const newBtn = actionButton('', startNewChat);
    newBtn.className = 'mc-icon-btn';
    newBtn.setAttribute('aria-label', '新对话');
    newBtn.title = '新对话';
    const blocked = Boolean(currentId && (detailLoading || detailError || currentReadOnly() || currentRestricted()));
    newBtn.disabled = Boolean(hostLocked || !chatSession || blocked);
    newBtn.append(iconSvg('plus', 17));

    headOps.append(historyBtn, newBtn);
    head.append(headLeft, headOps);

    main.append(head);
    if (!hostLocked) {
      main.append(renderModes());
      main.append(renderContextBar());
    }
    main.append(hostLocked || blocked ? renderBlockedBody() : chatSession.root);
    show(main);
  }

  mountGeneralOrCustomer();
  return () => {
    if (insideDrawer && originId && currentId !== originId && !hostLocked && !signal.aborted) {
      selectCustomer({ id: originId });
    }
  };
}

// 老板手机端汇总（F7）的纯逻辑：时间范围、指标卡、提醒排序、出勤文案。不依赖 DOM，便于单测。
// 数据来自 GET /api/boss-board/v1/departments/sales（老板看板同一口径，手机 Bearer 登录）。

const bossRanges = Object.freeze({ today: '今天', week: '本周', month: '本月' });

/** 从地址栏读取时间范围，未知值回到今天。 */
function bossRangeFrom(search) {
  const range = new URLSearchParams(search).get('range');
  return Object.hasOwn(bossRanges, range) ? range : 'today';
}

/** 合流后的 crmV2 指标（A 的 v2Summary）；按老板最先要看的顺序排。 */
const bossV2MetricIds = Object.freeze(['v2_p0_urgent', 'v2_p1_overdue', 'v2_redline_open', 'v2_risky_accounts',
  'v2_new_customers', 'v2_deleted_by_customer', 'v2_single_delete_rate', 'v2_sa_pipeline']);
// 没有 v2Summary 时（旧接口）退回老板看板原有的成交指标。
const bossLegacyMetricIds = Object.freeze(['sales.newLeads', 'sales.funnel.sales', 'sales.funnel.payments',
  'sales.focus']);

// 数值越大越需要老板关注的指标：大于 0 时标成提醒色。
const bossAttentionIds = new Map([['v2_p0_urgent', 'danger'], ['v2_redline_open', 'danger'], ['v2_p1_overdue', 'warning'],
  ['v2_risky_accounts', 'warning'], ['v2_deleted_by_customer', 'warning']]);

function formatBossValue(metric) {
  const value = metric?.value;
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (metric.unit === '比例') return (Math.round(value * 1000) / 10) + '%';
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

/** 指标卡：{ id, label, value, unit, tone, note }。比例的单位已并进数值。 */
function bossTiles(board) {
  const byId = new Map((board?.metrics || []).map(metric => [metric.metricId, metric]));
  const ids = bossV2MetricIds.some(id => byId.has(id)) ? bossV2MetricIds : bossLegacyMetricIds;
  return ids.filter(id => byId.has(id)).map(id => {
    const metric = byId.get(id);
    const attention = bossAttentionIds.get(id);
    const tone = attention && metric.value > 0 ? attention : metric.tone === 'danger' || metric.tone === 'warning' ? metric.tone : 'neutral';
    return { id, label: metric.label || id, value: formatBossValue(metric), unit: metric.unit === '比例' ? '' : metric.unit || '',
      tone, note: metric.note || '' };
  });
}

const bossSeverityRank = { danger: 0, warning: 1, info: 2 };

/** 雷达处理回执要能证明这一条已生效：标记后编号在 handled 里，取消后不在。 */
function bossRadarConfirmed(data, id, marked) {
  const handled = data?.handled;
  if (data?.ok !== true || !handled || typeof handled !== 'object' || Array.isArray(handled)) return false;
  return marked ? Boolean(Object.hasOwn(handled, id) && handled[id]) : !Object.hasOwn(handled, id);
}

/** 按回执更新一条提醒，返回新的看板数据。 */
function bossMarkAlert(board, id, handled) {
  return { ...board, alerts: (board.alerts || []).map(alert => alert.id === id ? { ...alert, handled } : alert) };
}

// 服务端的成员数字按人统计。同一人重复出现时是同一份数字，取较大值，不能相加。
function bossLarger(a, b) {
  if (!a || !b) return a || b;
  const merged = { ...a };
  for (const [key, value] of Object.entries(b)) {
    if (merged[key] == null || (Number.isFinite(value) && value > merged[key])) merged[key] = value;
  }
  return merged;
}

/** 团队成员按 personId 合并，一人一行。没有编号的行无法判断是否同一人，原样保留。 */
function bossTeam(members) {
  const byId = new Map();
  const rows = [];
  for (const member of members || []) {
    const index = member.personId ? byId.get(member.personId) : undefined;
    if (index === undefined) {
      if (member.personId) byId.set(member.personId, rows.length);
      rows.push(member);
      continue;
    }
    const kept = rows[index];
    rows[index] = { ...member, ...kept, name: kept.name || member.name,
      attendance: kept.attendance && kept.attendance !== 'unknown' ? kept.attendance : member.attendance,
      daily: kept.daily && kept.daily !== '今天没业务' ? kept.daily : member.daily || kept.daily,
      businessActivity: bossLarger(kept.businessActivity, member.businessActivity),
      screenshotUpload: bossLarger(kept.screenshotUpload, member.screenshotUpload) };
  }
  return rows;
}

/** 提醒：未处理在前，同组内按严重程度。handled 为老板已标记处理的（电脑和手机共用）。 */
function bossAlerts(board) {
  return (board?.alerts || []).map((alert, index) => ({ ...alert, index }))
    .sort((a, b) => Number(Boolean(a.handled)) - Number(Boolean(b.handled))
      || (bossSeverityRank[a.severity] ?? 3) - (bossSeverityRank[b.severity] ?? 3) || a.index - b.index);
}

const bossAttendanceLabels = Object.freeze({ present: '在岗', late: '迟到', absent: '缺勤', leave: '请假',
  'off-duty': '下班', unknown: '未知' });

function bossAttendanceTone(state) {
  if (state === 'absent') return 'danger';
  if (state === 'late') return 'warn';
  return 'neutral';
}

function bossBoardEmpty(board) {
  const metrics = Array.isArray(board.metrics) ? board.metrics : [];
  return !(board.members || []).length && !(board.alerts || []).length
    && metrics.every(metric => metric?.value == null || metric.value === 0);
}

/** 数据状态提示：null 表示正常。 */
function bossStatusNote(board) {
  if (!board) return null;
  if (board.status === 'delayed') {
    if (!board.watermark) {
      // 没有水位又没有任何内容：投影读取失败返回的空快照，数字全是 0，不能当真实数据展示。
      if (bossBoardEmpty(board)) return { tone: 'blocked', title: '销售数据暂不可用', text: '数据还没有同步完成，请稍后重试。' };
      // 只是人员指标还没有更新时间：CRM 指标和提醒是真的，照常显示并提示。
      return { tone: 'warn', text: '人员数据还没开始同步，出勤和业务动作可能不全' };
    }
    const { observed, expected } = board.coverage || {};
    const synced = Number.isInteger(observed) && Number.isInteger(expected) ? '（已同步 ' + observed + '/' + expected + ' 人）' : '';
    return { tone: 'warn', text: '部分数据还在同步，数字可能偏低' + synced };
  }
  if (board.status === 'unconfigured') return { tone: 'blocked', title: '销售看板还没配置', text: '请在电脑端老板看板完成销售部门配置。' };
  if (board.status === 'forbidden') return { tone: 'blocked', title: '没有销售看板权限', text: '请联系管理员开通老板看板的销售权限。' };
  return null;
}

const bossClock = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function bossClockParts(date) {
  return Object.fromEntries(bossClock.formatToParts(date).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
}

/** 数据更新时间，按业务时区（北京时间）显示成「12:05 更新」；跨天带日期。手机在别的时区也一样。 */
function bossWatermark(value, now = new Date()) {
  const at = new Date(value);
  if (!value || Number.isNaN(at.getTime())) return '';
  const a = bossClockParts(at);
  const time = a.hour + ':' + a.minute;
  // 是否同一业务日按公共业务时钟判断（与客户列表的「今天」同一口径）。
  const sameDay = dateInTimezone(at) === dateInTimezone(now);
  return (sameDay ? '' : a.month + '/' + a.day + ' ') + time + ' 更新';
}


// 老板汇总里的只读摘要抽屉：只读取和跳转，不放任何写按钮。

const bossFocusLimit = 8;

function bossOwnerHref(personId) {
  return homePath + '?from=boss&scope=all&ownerId=' + encodeURIComponent(personId);
}

function bossDrawerLinks(...links) {
  const row = element('div', undefined, 'boss-drawer-links');
  row.append(...links);
  return row;
}

function openBossMember({ member, board, signal, openCustomer }) {
  const name = member.name || member.personId;
  const sheet = chatSheet(name, signal);
  const list = element('dl');
  const add = (label, value) => { if (value != null && value !== '') list.append(detailRow(label, String(value))); };
  const activity = member.businessActivity || {};
  const upload = member.screenshotUpload;
  const sales = (board.bySales || []).find(row => row.personId === member.personId);
  const accounts = [...new Set((sales?.accounts || []).map(row => row.displayName).filter(Boolean))];
  if (member.attendance && member.attendance !== 'unknown') add('出勤', bossAttendanceLabels[member.attendance] || member.attendance);
  add('企微号', accounts.join('、'));
  if (Number.isFinite(sales?.customers)) add('池内客户', sales.customers + ' 位');
  if (Number.isFinite(sales?.p1Overdue)) add('逾期跟进', sales.p1Overdue + ' 位');
  if (Number.isFinite(activity.newCustomers)) add('新客', activity.newCustomers + ' 位');
  if (Number.isFinite(activity.followed)) add('跟进', activity.followed);
  if (Number.isFinite(activity.phoneCalls)) add('电话', activity.phoneCalls);
  if (upload && typeof upload === 'object') add('截图', '建议上传 ' + (upload.suggested ?? 0) + ' · 本周已传 ' + (upload.weekDone ?? 0));
  add('日报', member.daily);
  sheet.body.append(readOnlyBanner(), list);

  const focus = (board.focus || []).filter(row => row.personId === member.personId && row.id);
  if (focus.length && openCustomer) {
    const rows = element('div', undefined, 'boss-drawer-focus');
    rows.append(element('small', 'S/A 重点客户 ' + focus.length + ' 位' + (focus.length > bossFocusLimit ? '，先列 ' + bossFocusLimit + ' 位' : ''), 'detail-meta'));
    for (const row of focus.slice(0, bossFocusLimit)) {
      const open = element('button', undefined, 'boss-focus-open');
      open.type = 'button';
      open.append(gradeBadge(row.grade), element('span', row.name || '未命名客户'));
      open.addEventListener('click', () => { sheet.close(); openCustomer(row.id, row.name); });
      rows.append(open);
    }
    sheet.body.append(rows);
  }
  if (member.personId) sheet.body.append(bossDrawerLinks(actionLink('前往客户列表', bossOwnerHref(member.personId))));
  sheet.open();
}

function openBossCustomer({ id, name, request, signal }) {
  const sheet = chatSheet(name || '客户摘要', signal);
  const content = element('div', undefined, 'boss-drawer-content');
  sheet.body.append(readOnlyBanner(), content);
  // 关掉抽屉就取消读取，迟到的结果不再写回。
  const reading = new AbortController();
  const leave = () => reading.abort();
  signal.addEventListener('abort', leave, { once: true });
  sheet.dialog.addEventListener('close', () => { signal.removeEventListener('abort', leave); leave(); });

  async function load() {
    content.replaceChildren(element('p', '正在读取客户摘要…', 'list-state'));
    try {
      const data = await request('/customers/' + encodeURIComponent(id), { signal: reading.signal });
      if (reading.signal.aborted) return;
      const customer = data?.customer;
      if (!customer || customer.id !== id) throw new Error('客户资料不一致，请重新读取。');
      sheet.heading.textContent = customer.name || name || '客户摘要';
      const badges = element('div', undefined, 'badges');
      badges.append(gradeBadge(customer.grade?.grade), element('span', stageLabels[customer.stage] || '待核对', 'status-badge neutral'));
      if (customer.contactRestricted) badges.append(element('span', '勿扰', 'status-badge warn'));
      const list = element('dl');
      list.append(
        detailRow('负责销售', customer.ownerName || '待认领'),
        detailRow('企微号', customer.wecomAccountName || '未记录'),
        detailRow('下一步', customer.nextStep?.trim() || '未安排'),
        detailRow('下次跟进', customer.nextFollowAt ? dueText(customer.nextFollowAt) : '未安排'),
      );
      if (data.portraitSummary) list.append(detailRow('画像', data.portraitSummary));
      const latest = (customer.events || [])[0];
      if (latest) list.append(detailRow('最近动态', businessTimestamp(latest.at) + ' · ' + (latest.text || '—')));
      const links = [actionLink('查看客户档案', homePath + 'c/' + encodeURIComponent(id) + '?from=boss')];
      if (customer.ownerId) links.push(actionLink('前往客户列表', bossOwnerHref(customer.ownerId)));
      content.replaceChildren(badges, list, bossDrawerLinks(...links));
    } catch (error) {
      if (reading.signal.aborted || error.code === 'PAGE_LEFT') return;
      const problem = element('p', error.message, 'form-error');
      problem.setAttribute('role', 'alert');
      content.replaceChildren(problem, bossDrawerLinks(actionButton('重试', load)));
    }
  }
  sheet.open();
  return load();
}


// 老板手机端驾驶舱（F7 + Phase 2 穿透）：时间范围 → 环形健康度 → 关键数字（可下钻）→ 动态企微号矩阵 → 待关注提醒 → 团队穿透。

const bossTileDrillTargets = Object.freeze({
  v2_p0_urgent: homePath + '?from=boss&scope=all&bucket=P0_URGENT',
  v2_p1_overdue: homePath + '?from=boss&scope=all&bucket=P1_OVERDUE',
  v2_sa_pipeline: homePath + '?from=boss&focus=saPipeline',
  v2_redline_open: homePath + 'redline',
});

function bossMemberRow(member, navigate, onOpen) {
  const row = element('li', undefined, 'boss-member');
  const summary = element('button', undefined, 'boss-member-open');
  summary.type = 'button';
  summary.addEventListener('click', () => onOpen(member));
  const name = member.name || member.personId;
  const avatar = element('span', avatarInitial(name), 'customer-avatar');
  avatar.dataset.tone = String(avatarTone(name));
  const body = element('div', undefined, 'customer-summary');
  const heading = element('div', undefined, 'card-heading');
  heading.append(element('strong', name));
  if (member.attendance && member.attendance !== 'unknown') {
    heading.append(element('span', bossAttendanceLabels[member.attendance] || member.attendance,
      'status-badge ' + bossAttendanceTone(member.attendance)));
  }
  body.append(heading);
  const activity = member.businessActivity || {};
  const parts = [];
  if (Number.isFinite(activity.newCustomers)) parts.push('新客 ' + activity.newCustomers);
  if (Number.isFinite(activity.followed)) parts.push('跟进 ' + activity.followed);
  if (Number.isFinite(activity.phoneCalls)) parts.push('电话 ' + activity.phoneCalls);
  if (Number.isFinite(member.totalCustomers) && Number.isFinite(member.uploadedCustomers)) {
    parts.push('总客资 ' + member.totalCustomers + ' · 已传 ' + member.uploadedCustomers);
  } else if (member.screenshotUpload && typeof member.screenshotUpload === 'object') {
    parts.push('建议上传 ' + (member.screenshotUpload.suggested ?? 0) + ' · 本周已传 ' + (member.screenshotUpload.weekDone ?? 0));
  }
  if (typeof member.daily === 'string' && member.daily) parts.push('日报 ' + member.daily);
  body.append(element('p', parts.join(' · ') || '暂无业务动作', 'row-description'));
  summary.append(avatar, body);
  row.append(summary);
  if (member.personId && typeof navigate === 'function') {
    const drill = actionButton('', () => navigate(bossOwnerHref(member.personId)));
    drill.classList.add('boss-member-drill');
    drill.setAttribute('aria-label', '前往' + name + '的客户列表');
    drill.append(element('span', '客户'), iconSvg('arrowRight', 12));
    row.append(drill);
  }
  return row;
}

function bossAlertRow(alert, names, { mark, problem, openCustomer }) {
  const row = element('li', undefined, 'boss-alert' + (alert.handled ? ' handled' : ''));
  const tone = alert.handled ? 'neutral' : alert.severity === 'danger' ? 'danger' : alert.severity === 'warning' ? 'warn' : 'neutral';
  const badge = element('span', alert.handled ? '已处理' : alert.severity === 'danger' ? '紧急' : alert.severity === 'warning' ? '关注' : '提示',
    'status-badge ' + tone);
  const body = element('div', undefined, 'boss-alert-body');
  const customerId = alert.drilldown?.target === 'sales.customer' ? alert.drilldown.ref : '';
  if (customerId && openCustomer) {
    const open = element('button', alert.label, 'boss-alert-open');
    open.type = 'button';
    open.addEventListener('click', () => openCustomer(customerId, alert.customerName));
    body.append(open);
  } else body.append(element('p', alert.label));
  const meta = [];
  if (alert.personId && names.has(alert.personId)) meta.push(names.get(alert.personId));
  if (Number.isInteger(alert.count) && alert.count > 1) meta.push(alert.count + ' 项');
  if (meta.length) body.append(element('small', meta.join(' · ')));
  if (problem) {
    const line = element('p', problem, 'form-error');
    line.setAttribute('role', 'alert');
    body.append(line);
  }
  row.append(badge, body);
  if (mark) row.append(mark);
  return row;
}

function bossPage({ bossRequest, request, person, signal, show, navigate, logout, canMarkRadar = false, summaryOnly = false }) {
  const range = bossRangeFrom(location.search);
  const redlineLink = actionLink('红线处置', homePath + 'redline');
  redlineLink.classList.add('nav-link');
  const workbenchLink = actionLink('真实工作台', homePath + '?from=boss&view=workbench');
  workbenchLink.classList.add('nav-link');
  const display = state => summaryOnly ? show(state, logout) : show(state, workbenchLink, redlineLink, logout);

  let latestBoard = null;
  let accountsFailed=false, received='';
  let wecomAccounts = [];
  let matrixMode = 'accounts';
  let alertCard = null;
  const marking = new Set();
  const markProblems = new Map();
  const canRead = typeof request === 'function';
  const openCustomer = canRead ? (id, name) => void openBossCustomer({ id, name, request, signal }) : null;

  // 只重画提醒卡，标记后不丢滚动位置和展开状态。
  function drawAlerts() {
    if (!latestBoard || !alertCard) return;
    const names = new Map(bossTeam(latestBoard.members).map(member => [member.personId, member.name || member.personId]));
    const alerts = bossAlerts(latestBoard);
    const open = alerts.filter(alert => !alert.handled).length;
    const heading = element('h2', open ? '待关注 ' + open : '待关注');
    if (!alerts.length) return alertCard.replaceChildren(heading, element('p', '暂时没有需要关注的事项。', 'list-state'));
    const list = element('ul', undefined, 'boss-alerts');
    list.append(...alerts.map(alert => {
      let mark = null;
      if (alert.id && canMarkRadar && canRead) {
        const busy = marking.has(alert.id);
        mark = actionButton(busy ? '提交中…' : alert.handled ? '取消标记' : '标已处理', () => markAlert(alert));
        mark.classList.add('boss-alert-mark');
        mark.disabled = busy;
      }
      return bossAlertRow(alert, names, { mark, problem: markProblems.get(alert.id), openCustomer });
    }));
    alertCard.replaceChildren(heading, list);
  }

  async function markAlert({ id, handled }) {
    if (marking.has(id)) return;
    const next = !handled;
    marking.add(id);
    markProblems.delete(id);
    drawAlerts();
    try {
      // 契约路径是 /sales/m-api/boss/radar，用手机接口的请求器；bossRequest 指向看板接口，那边没有这个地址。
      // 切换到本周/本月时带上 range，避免只出现在周期视角里的提醒在服务端可见校验中被拒。
      const radarPath = range === 'today' ? '/boss/radar' : '/boss/radar?' + new URLSearchParams({ range });
      const data = await request(radarPath, { method: 'POST', json: { action: next ? 'mark' : 'unmark', id }, signal });
      if (signal.aborted) return;
      if (!bossRadarConfirmed(data, id, next)) markProblems.set(id, '没有取得处理回执，请刷新核对。');
      else if (latestBoard) latestBoard = bossMarkAlert(latestBoard, id, next);
    } catch (error) {
      if (signal.aborted || error.code === 'PAGE_LEFT') return;
      markProblems.set(id, ['REQUEST_TIMEOUT', 'NETWORK_ERROR', 'INVALID_RESPONSE'].includes(error.code)
        ? '处理结果未确认，请刷新核对。' : error.message);
    } finally {
      marking.delete(id);
      if (!signal.aborted) drawAlerts();
    }
  }

  function tabs() {
    const nav = element('nav', undefined, 'bucket-tabs');
    nav.setAttribute('aria-label', '时间范围');
    for (const [key, label] of Object.entries(bossRanges)) {
      const button = actionButton(label, () => navigate(location.pathname + (key === 'today' ? '' : '?range=' + key), true));
      button.classList.add('filter-pill');
      button.setAttribute('aria-pressed', String(key === range));
      nav.append(button);
    }
    return nav;
  }

  function blocked(title, text) {
    const state = emptyState(title, text);
    state.className = 'crm-page boss-page';
    state.querySelector('h1').after(tabs());
    state.append(actionButton('重试', load));
    display(state);
  }

  function buildRingRow(metricById) {
    const sa = metricById.get('v2_sa_pipeline')?.value;
    const overdue = latestBoard?.v2Summary?.saOverdue;
    const rings = [];
    if (Number.isSafeInteger(sa) && Number.isSafeInteger(overdue) && sa > 0 && overdue >= 0 && overdue <= sa) {
      const health = Math.max(0, Math.round(((sa - Math.min(sa, overdue)) / sa) * 100));
      rings.push(ringGauge({
        percent: health,
        label: 'S/A 推进健康',
        sublabel: '跟进中 ' + sa + ' · 逾期 ' + overdue,
        tone: health >= 85 ? 'cyan' : health >= 65 ? 'amber' : 'danger',
        size: 48,
      }));
    }
    if (!rings.length) return null;
    const row = element('section', undefined, 'boss-rings');
    row.setAttribute('aria-label', '核心健康度');
    row.append(...rings);
    return row;
  }

  function buildCustomerPoolCard(board) {
    const pool = board?.customerPool;
    if (!pool || !Number.isFinite(pool.total)) return null;
    const total = Math.max(0, Number(pool.total) || 0);
    const active = Math.max(0, Number(pool.activePool) || 0);
    const historical = Math.max(0, Number(pool.historicalHold) || 0);
    const unclaimed = Math.max(0, Number(pool.unclaimedOrFormer) || 0);
    const uploaded = Math.max(0, Number(pool.uploadedTotal) || 0);
    const rate = Number.isFinite(pool.uploadRate) ? Math.round(pool.uploadRate * 100) : (total > 0 ? Math.round((uploaded / total) * 100) : 0);

    const sec = element('section', undefined, 'detail-card boss-section mc-pool-card');
    sec.setAttribute('aria-label', '全公司累计总客资盘子');
    const head = element('div', undefined, 'card-heading');
    head.append(
      element('h2', '全公司累计总客资 · ' + total + ' 位'),
      element('span', '已上传 ' + uploaded + ' (' + rate + '%)', 'status-badge ok')
    );
    sec.append(head);

    if (total > 0) {
      const bar = element('div', undefined, 'boss-stage-bar');
      for (const [count, color] of [[active, '#266df0'], [historical, '#94a3b8'], [unclaimed, '#d97706']]) {
        if (count <= 0) continue;
        const seg = element('span', undefined, 'boss-stage-seg');
        if (seg.style) { seg.style.flex = String(count); seg.style.background = color; }
        bar.append(seg);
      }
      sec.append(bar);
    }

    const meta = element('div', undefined, 'mc-pool-meta');
    for (const [label, val] of [['日常跟进池', active + ' 位'], ['历史未激活', historical + ' 位'], ['待认领/原销售', unclaimed + ' 位']]) {
      const box = element('div', undefined, 'mc-pool-chip');
      box.append(element('small', label), element('strong', val));
      meta.append(box);
    }
    sec.append(meta);
    return sec;
  }

  function buildPeriodFunnel(board) {
    const flow = board.v2Funnel?.flow;
    if (!Array.isArray(flow) || !flow.length) return null;
    const maxVal = Math.max(1, ...flow.map(step => Number(step.count) || 0));
    const sec = element('section', undefined, 'detail-card boss-section');
    const head = element('div', undefined, 'card-heading');
    head.append(element('h2', '本期业务量'));
    sec.append(head);
    const list = element('div', undefined, 'boss-funnel-flow');
    const colors = ['#266df0', '#4f46e5', '#7c5cff', '#18a058'];
    flow.forEach((step, idx) => {
      const val = Number(step.count) || 0;
      const row = element('div', undefined, 'boss-flow-row');
      const rHead = element('div', undefined, 'boss-flow-head');
      rHead.append(element('span', step.label), element('strong', String(val)));
      const track = element('div', undefined, 'boss-flow-track');
      const fill = element('div', undefined, 'boss-flow-fill');
      const w = val > 0 ? Math.max(8, Math.round((val / maxVal) * 100)) : 0;
      if (fill.style) { fill.style.width = w + '%'; fill.style.background = colors[idx % colors.length]; }
      track.append(fill);
      row.append(rHead, track);
      list.append(row);
    });
    sec.append(list);
    return sec;
  }

  function buildWecomMatrix(board) {
    const accRows = Array.isArray(board?.byWecomAccount) && board.byWecomAccount.length
      ? board.byWecomAccount
      : wecomAccounts.map(acc => ({
        corpId: acc.corpId, userId: acc.userId, displayName: acc.displayName || acc.name || acc.userId,
        personName: acc.ownerName, customers: acc.customerCount,
        newCustomers: null, effectiveComm: null, p0Urgent: 0, p1Overdue: 0, health: acc.healthStatus,
      }));
    const salesRows = Array.isArray(board?.bySales) ? board.bySales : [];
    if (!accRows.length && !salesRows.length) return null;
    if (matrixMode === 'accounts' && !accRows.length) matrixMode = 'sales';
    if (matrixMode === 'sales' && !salesRows.length) matrixMode = 'accounts';

    const sec = element('section', undefined, 'detail-card boss-section');
    const topBar = element('div', undefined, 'card-heading');
    topBar.append(element('h2', matrixMode === 'accounts' ? '企微号战报 · ' + accRows.length + ' 个' : '销售战报 · ' + salesRows.length + ' 人'));
    if (accRows.length && salesRows.length) {
      const sw = element('div', undefined, 'boss-matrix-switch');
      for (const [key, label] of [['accounts', '按企微号'], ['sales', '按销售']]) {
        const b = actionButton(label, () => { matrixMode = key; if (latestBoard) draw(latestBoard); });
        b.className = 'boss-matrix-tab';
        b.setAttribute('aria-pressed', String(matrixMode === key));
        sw.append(b);
      }
      topBar.append(sw);
    }
    sec.append(topBar);

    const rows = matrixMode === 'accounts' ? accRows : salesRows;
    const maxNew = Math.max(1, ...rows.map(r => Number(r.newCustomers) || 0));
    const maxComm = Math.max(1, ...rows.map(r => Number(r.effectiveComm) || 0));
    const list = element('div', undefined, 'boss-matrix-list');

    for (const row of rows) {
      const card = element('button', undefined, 'boss-matrix-card');
      card.type = 'button';
      const top = element('div', undefined, 'boss-acc-top');
      const titleWrap = element('div', undefined, 'card-heading');
      const hDot = element('i', undefined, 'status-dot');
      if (row.health === 'healthy') hDot.dataset.tone = 'green';
      else if (row.health === 'warning') hDot.dataset.tone = 'amber';
      else if (row.health === 'danger') hDot.dataset.tone = 'danger';
      titleWrap.append(hDot, element('strong', matrixMode === 'accounts' ? (row.displayName || row.userId || '未关联企微号') : (row.personName || row.personId)));
      if (Number.isFinite(row.uploadedCustomers) && Number.isFinite(row.totalCustomers)) {
        titleWrap.append(element('span', row.uploadedCustomers > 0 ? '已传 ' + row.uploadedCustomers : '待上传',
          'status-badge ' + (row.uploadedCustomers > 0 ? 'ok' : 'neutral')));
      }
      top.append(titleWrap, iconSvg('arrowRight', 13));

      const subParts = [];
      if (matrixMode === 'accounts' && row.personName) subParts.push(row.personName);
      if (matrixMode === 'sales' && Array.isArray(row.accounts) && row.accounts.length) subParts.push(row.accounts.length + ' 个企微号');
      if (Number.isFinite(row.totalCustomers)) {
        subParts.push('总客资 ' + row.totalCustomers + (Number.isFinite(row.customers) ? ' (日常 ' + row.customers + ')' : ''));
      } else if (Number.isFinite(row.customers)) {
        subParts.push('池内 ' + row.customers + ' 户');
      }
      if (Number.isFinite(row.saPipeline) && row.saPipeline > 0) subParts.push('S/A ' + row.saPipeline);
      card.append(top);
      if (subParts.length) card.append(element('small', subParts.join(' · '), 'detail-meta'));

      if (Number.isFinite(row.newCustomers) || Number.isFinite(row.effectiveComm)) {
        const bars = element('div', undefined, 'boss-matrix-bars');
        for (const [label, val, max, cls] of [
          ['新加好友', Number(row.newCustomers) || 0, maxNew, ''],
          ['有效沟通', Number(row.effectiveComm) || 0, maxComm, 'comm'],
        ]) {
          const box = element('div', undefined, 'boss-mini-metric');
          const mh = element('div', undefined, 'boss-mini-metric-head');
          mh.append(element('span', label), element('b', String(val)));
          const tr = element('div', undefined, 'boss-mini-track');
          const fl = element('div', undefined, 'boss-mini-fill' + (cls ? ' ' + cls : ''));
          if (fl.style) fl.style.width = (val > 0 ? Math.max(8, Math.round((val / max) * 100)) : 0) + '%';
          tr.append(fl);
          box.append(mh, tr);
          bars.append(box);
        }
        card.append(bars);
      }

      card.addEventListener('click', () => {
        if (matrixMode === 'accounts' && row.corpId && row.userId) {
          navigate(homePath + '?from=boss&scope=all&wecomAccount=' + encodeURIComponent(row.corpId + ':' + row.userId));
        } else if (matrixMode === 'sales' && row.personId) {
          navigate(homePath + '?from=boss&scope=all&ownerId=' + encodeURIComponent(row.personId));
        }
      });
      list.append(card);
    }
    sec.append(list);
    return sec;
  }

  function draw(board) {
    if (board.boardSummaryOnly === true) summaryOnly = true;
    latestBoard = board;
    const note = bossStatusNote(board);
    if (note?.tone === 'blocked') return blocked(note.title, note.text);
    const main = element('main', undefined, 'crm-page boss-page');
    const head = element('div', undefined, 'boss-head-row');
    const headCopy = element('div', undefined, 'boss-head');
    headCopy.append(element('h1', '销售汇总'));
    const stamp = bossWatermark(board.watermark);
    headCopy.append(element('small', ['你好，' + person.name, stamp].filter(Boolean).join(' · ')));
    head.append(headCopy);
    const openWorkbench = actionButton('', () => navigate(homePath + '?from=boss&view=workbench'));
    openWorkbench.classList.add('boss-drill-btn');
    openWorkbench.append(iconSvg('eye', 13), element('span', '查真实工作台'));
    if (!summaryOnly) head.append(openWorkbench);

    main.append(head,tabs());
    if (summaryOnly) main.append(element('p', '当前仅可查看经营汇总，不能打开客户明细或处理提醒。', 'boss-foot'));
    const syncLine=element('div',undefined,'mc-line');
    syncLine.append(element('small','读取于 '+received,'detail-meta'),actionButton('刷新',load));
    main.append(syncLine);
    if (board.acquisitions) {
      const a = board.acquisitions;
      const summary = element('section',undefined,'mc-acq');
      for (const [name,key,unit] of [['实际加微','actual','次'],['日报新增','daily','位'],['首次新客','first','位'],['当前持有','held','位']]) {
        const cell = element('div');
        cell.append(element('small',name),element('strong',Number.isFinite(a[key]) ? String(a[key]) : '—'),element('small',unit));
        summary.append(cell);
      }
      if (!summaryOnly) summary.append(element('p','新增待认领 '+a.unclaimed+' 位 · 存量待认领 '+a.unclaimedHeld+' 位 · 归属冲突 '+(a.conflictHeld || 0)+' 位 · 原号待接管 '+(a.takeoverHeld || 0)+' 位 · 原销售新增 '+(a.former || 0)+' 位 · 归属待核 '+a.pending+' 条 · 首获历史待核 '+a.unknownFirst+' 位'));
      main.append(summary);
    }
    const poolCard = buildCustomerPoolCard(board);
    if (poolCard) main.append(poolCard);
    if (accountsFailed) main.append(element('p','企微工作号信息未更新，请刷新核对。','coverage warn'));
    if (note) main.append(element('p', note.text, 'coverage warn'));

    let tiles = [...bossTiles(board)];
    const seenIds = new Set(tiles.map(tile => tile.id));
    const metricById = new Map((board.metrics || []).map(metric => [metric.metricId, metric]));
    for (const [id, fallbackLabel] of [['v2_upload_suggested', '建议上传截图'], ['v2_upload_week_done', '本周已上传']]) {
      if (seenIds.has(id) || !metricById.has(id)) continue;
      const metric = metricById.get(id);
      const val = formatBossValue(metric);
      const tone = id === 'v2_upload_suggested' && metric.value > 0
        ? 'warn'
        : metric.tone === 'danger' ? 'danger' : metric.tone === 'warning' ? 'warn' : 'neutral';
      tiles.push({
        id,
        label: metric.label || fallbackLabel,
        value: val,
        unit: metric.unit === '比例' ? '' : metric.unit || '',
        tone,
        note: metric.note || '',
      });
      seenIds.add(id);
    }
    if (board.customerPool) {
      const uploadOrder = ['v2_sa_pipeline', 'v2_upload_week_done', 'v2_redline_open', 'v2_new_customers',
        'v2_risky_accounts', 'v2_deleted_by_customer', 'v2_single_delete_rate', 'v2_upload_suggested'];
      tiles = tiles
        .filter(t => t.id !== 'v2_p0_urgent' && t.id !== 'v2_p1_overdue')
        .sort((a, b) => {
          const ia = uploadOrder.indexOf(a.id);
          const ib = uploadOrder.indexOf(b.id);
          return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        });
    }

    const ringRow = buildRingRow(metricById);
    if (ringRow) {
      main.append(ringRow);
      if (!summaryOnly && (!board.customerPool || (board.v2Summary?.saOverdue || 0) > 0)) {
        main.append(actionLink('查看 S/A 逾期名单', homePath + '?from=boss&focus=saPipeline&bucket=P1_OVERDUE'));
      }
    }

    if (tiles.length) {
      const makeTile = tile => {
        const card = element('div', undefined, 'boss-stat');
        card.dataset.tone = tile.tone;
        const value = element('strong', tile.value);
        if (tile.unit && tile.value !== '—') value.append(element('small', tile.unit));
        card.append(element('span', tile.label), value);
        if (tile.note) card.append(element('small', tile.note, 'boss-stat-note'));
        const drillTarget = tile.id === 'v2_sa_pipeline' && !Number.isSafeInteger(board.v2Summary?.saOverdue)
          ? null : bossTileDrillTargets[tile.id];
        if (!summaryOnly && drillTarget && typeof navigate === 'function') {
          card.setAttribute('role', 'button');
          card.setAttribute('tabindex', '0');
          card.addEventListener('click', () => navigate(drillTarget));
          card.addEventListener('keydown', e => { if (['Enter',' '].includes(e.key)) { e.preventDefault(); navigate(drillTarget); } });
        }
        return card;
      };
      const heroGrid = element('section', undefined, 'boss-stats');
      heroGrid.setAttribute('aria-label', '核心关键数字');
      for (const tile of tiles.slice(0, 4)) heroGrid.append(makeTile(tile));
      main.append(heroGrid);
      if (tiles.length > 4) {
        const more = element('details', undefined, 'boss-stats-more');
        more.append(element('summary', '展开更多运行指标（' + (tiles.length - 4) + ' 项）'));
        const extraGrid = element('section', undefined, 'boss-stats');
        extraGrid.setAttribute('aria-label', '其余关键数字');
        for (const tile of tiles.slice(4)) extraGrid.append(makeTile(tile));
        more.append(extraGrid);
        main.append(more);
      }
    }

    const periodFunnel = buildPeriodFunnel(board);
    if (periodFunnel) main.append(periodFunnel);

    const stages = board.v2Funnel?.stages;
    if (Array.isArray(stages) && stages.some(s => (s.count || 0) > 0)) {
      const stageColors = { new: '#8b93a2', contacting: '#266df0', proposal: '#7c5cff', appointed: '#d97706', won: '#18a058' };
      const stageSec = element('section', undefined, 'detail-card boss-section');
      const totalInPool = stages.reduce((sum, s) => sum + (s.count || 0), 0);
      stageSec.append(element('h2', '当前在池阶段分布 · ' + totalInPool + ' 位'));
      const bar = element('div', undefined, 'boss-stage-bar');
      const legend = element('div', undefined, 'boss-stage-legend');
      for (const s of stages) {
        const c = stageColors[s.key] || '#266df0';
        if ((s.count || 0) > 0) {
          const seg = element('span', undefined, 'boss-stage-seg');
          if (seg.style) { seg.style.flex = String(s.count); seg.style.background = c; }
          bar.append(seg);
        }
        const item = element('span');
        const dot = element('i', undefined, 'status-dot');
        if (dot.style) dot.style.background = c;
        item.append(dot, element('span', s.label + ' ' + (s.count || 0)));
        legend.append(item);
      }
      stageSec.append(bar, legend);
      main.append(stageSec);
    }

    if (summaryOnly) return display(main);
    const wecomMatrix = buildWecomMatrix(board);
    if (wecomMatrix) main.append(wecomMatrix);

    const members = bossTeam(board.members);
    alertCard = element('section', undefined, 'boss-section detail-card');
    drawAlerts();
    main.append(alertCard);

    const team = element('section', undefined, 'boss-section detail-card');
    team.append(element('h2', '团队 ' + members.length + ' 人'));
    if (members.length) {
      const list = element('ul', undefined, 'boss-members');
      const openMember = member => openBossMember({ member, board, signal, openCustomer });
      list.append(...members.map(member => bossMemberRow(member, navigate, openMember)));
      team.append(list);
    } else team.append(element('p', '还没有销售成员。', 'list-state'));
    main.append(team);
    main.append(element('p', '点击团队成员看只读摘要，点击企微号或「客户」进入只读客户列表。', 'boss-foot'));
    if (typeof main.classList?.add === 'function') {
      main.classList.add('has-boss-dock');
      main.append(bossBottomDock('boss', navigate));
    }
    display(main);
  }

  async function load() {
    latestBoard=null;
    markProblems.clear();
    if (!summaryOnly) readAccounts();
    display(loading('正在读取销售汇总…'));
    try {
      const board = await bossRequest('/departments/sales?' + new URLSearchParams({ range }), { signal });
      if (signal.aborted) return;
      received=new Date().toLocaleTimeString('zh-CN',{hour12:false});
      draw(board);
    } catch (error) {
      if (signal.aborted || error.code === 'PAGE_LEFT') return;
      if (error.status === 401) return;
      if (error.status === 403) return blocked('没有销售看板权限', error.details?.error || '请联系管理员开通老板看板的销售权限。');
      blocked('暂时读不到销售汇总', error.message);
    }
  }

  function readAccounts() {
    if (typeof request !== 'function') return;
    request('/wecom-accounts', { signal })
      .then(data => {
        if (signal.aborted) return;
        if (!Array.isArray(data?.accounts)) throw new Error();
        accountsFailed=false;
        wecomAccounts=data.accounts;
        if (latestBoard) draw(latestBoard);
      })
      .catch(() => {if (!signal.aborted) {accountsFailed=true;wecomAccounts=[];if (latestBoard) draw(latestBoard);}});
  }

  load();
}


// F9 红线处置手机端纯逻辑：状态筛选、等级映射、处置校验、排序与错误归类。不依赖 DOM，便于单测。

const redlineStatuses = Object.freeze({
  open: '待处置',
  confirmed: '已确认违规',
  remediated: '已整改',
  dismissed: '误报忽略',
});

const redlineActions = Object.freeze({
  confirm: '确认违规',
  remediate: '标记已整改',
  dismiss: '误报忽略',
});

const redlineActionResultLabels = Object.freeze({
  confirm: '确认违规',
  remediate: '已整改',
  dismiss: '误报忽略',
});

const redlineNoteLimit = 500;

function redlineStatusFrom(search) {
  const value = new URLSearchParams(search).get('status');
  return Object.hasOwn(redlineStatuses, value) ? value : 'open';
}

function redlineListPath(status = 'open', limit = 50, options = {}) {
  const safeStatus = Object.hasOwn(redlineStatuses, status) ? status : 'open';
  const params = new URLSearchParams({ status: safeStatus, limit: String(limit) });
  if (options.paged) params.set('paged', '1');
  if (options.level && ['P0', 'P1', 'P2'].includes(options.level)) params.set('level', options.level);
  if (options.cursor) params.set('cursor', options.cursor);
  return '/redline/alerts?' + params;
}

function redlineResolvePath(alertId) {
  return '/redline/alerts/' + encodeURIComponent(alertId) + '/resolve';
}

function redlineLevelMeta(level) {
  if (level === 'P0') return { label: 'P0 阻断', tone: 'danger', hitClass: 'hit-block', ruleClass: 'rule-block' };
  if (level === 'P1') return { label: 'P1 提醒', tone: 'warn', hitClass: 'hit-warn', ruleClass: 'rule-warn' };
  return { label: level || '提醒', tone: 'neutral', hitClass: '', ruleClass: '' };
}

function redlineCategoryText(category, reason) {
  const mapped = category ? redlineLabel(category) : '';
  if (mapped && mapped !== category) return mapped;
  return reason?.trim() || mapped || '红线告警';
}

function redlineResolvePayload(alert, action, note = '') {
  if (!alert || !Number.isSafeInteger(alert.version) || alert.version < 1) {
    throw new Error('告警版本缺失，请刷新后重试。');
  }
  if (!Number.isSafeInteger(alert.evidenceVersion) || alert.evidenceVersion < 1) {
    throw new Error('证据版本缺失，请刷新后重试。');
  }
  if (!Object.hasOwn(redlineActions, action)) throw new Error('请选择有效的处置动作。');
  const trimmed = typeof note === 'string' ? note.trim() : '';
  if (draftLength(trimmed) > redlineNoteLimit) {
    throw new Error('处置备注不能超过 ' + redlineNoteLimit + ' 字。');
  }
  return {
    expectedVersion: alert.version,
    expectedEvidenceVersion: alert.evidenceVersion,
    action,
    note: trimmed,
  };
}

function redlineErrorAction(error) {
  if (error?.status === 403 && error.code === 'FORBIDDEN_SCOPE') return 'forbidden';
  if (error?.status === 404) return 'refresh';
  if (error?.status === 409 && ['VERSION_CONFLICT', 'ALREADY_RESOLVED', 'EVIDENCE_REVOKED'].includes(error.code)) {
    return 'refresh';
  }
  return 'message';
}

const redlineLevelRank = { P0: 0, P1: 1 };

function sortRedlineAlerts(alerts) {
  if (!Array.isArray(alerts)) return [];
  return alerts.map((alert, index) => ({ alert, index }))
    .sort((a, b) => (redlineLevelRank[a.alert.level] ?? 2) - (redlineLevelRank[b.alert.level] ?? 2)
      || String(b.alert.createdAt || '').localeCompare(String(a.alert.createdAt || ''))
      || a.index - b.index)
    .map(entry => entry.alert);
}


// F9 红线处置页面：支持老板飞书会话及具备 quality:review 权限的销售/主管会话。

function redlineConflictToast(error) {
  if (error.code === 'ALREADY_RESOLVED') return '该告警已被处置，已刷新列表。';
  if (error.code === 'EVIDENCE_REVOKED') return '对应证据已撤回或变更，已刷新列表。';
  if (error.code === 'VERSION_CONFLICT') return '告警版本已更新，已刷新列表。';
  if (error.status === 404) return '找不到该红线告警，已刷新列表。';
  return error.message;
}

function openRedlineResolveDialog({ alert, action, request, signal, onResolved, onNeedRefresh, onForbidden }) {
  const title = redlineActions[action] || '处置红线告警';
  const meta = redlineLevelMeta(alert.level);
  const category = redlineCategoryText(alert.category, alert.reason);
  const dialog = element('dialog', undefined, 'customer-editor redline-dialog');
  dialog.setAttribute('aria-label', title);

  const form = element('form');
  const fields = element('fieldset');
  const quote = element('blockquote', alert.quoteRedacted || '（无摘录）',
    'redline-quote ' + meta.hitClass);
  const hint = element('p', meta.label + ' · ' + category, meta.ruleClass);

  const noteLabel = element('label', '处置备注（选填）');
  const textarea = element('textarea');
  textarea.placeholder = action === 'dismiss'
    ? '说明误报原因（如上下文为合规声明）'
    : action === 'remediate'
      ? '说明已采取的整改措施'
      : '记录核查结论与跟进要求';
  const counter = element('small', '0/' + redlineNoteLimit + ' 字', 'field-count');
  textarea.addEventListener('input', () => {
    const length = draftLength(textarea.value);
    counter.textContent = length + '/' + redlineNoteLimit + ' 字';
    counter.classList.toggle('over', length > redlineNoteLimit);
  });
  noteLabel.append(textarea, counter);

  const errorLine = element('p', '', 'form-error');
  errorLine.setAttribute('role', 'alert');

  const cancel = actionButton('取消', () => dialog.close());
  const submit = element('button', '提交' + title, 'action primary');
  submit.type = 'submit';
  const actions = element('div', undefined, 'editor-actions');
  actions.append(cancel, submit);

  fields.append(hint, quote, noteLabel, errorLine);
  form.append(element('h2', title), fields, actions);
  dialog.append(form);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    errorLine.textContent = '';
    let payload;
    try {
      payload = redlineResolvePayload(alert, action, textarea.value);
    } catch (validationError) {
      errorLine.textContent = validationError.message;
      return;
    }
    fields.disabled = submit.disabled = cancel.disabled = true;
    const original=submit.textContent;
    submit.textContent='正在提交…';
    form.setAttribute('aria-busy','true');
    try {
      const updated = await request(redlineResolvePath(alert.id), {
        method: 'POST',
        json: payload,
        signal,
      });
      if (signal.aborted) return;
      dialog.close('resolved');
      onResolved(updated);
    } catch (error) {
      if (signal.aborted || error.code === 'PAGE_LEFT') return;
      const reaction = redlineErrorAction(error);
      if (reaction === 'forbidden') {
        dialog.close('forbidden');
        onForbidden(error.message);
        return;
      }
      if (reaction === 'refresh') {
        dialog.close('refresh');
        onNeedRefresh(redlineConflictToast(error));
        return;
      }
      errorLine.textContent = error.message;
      submit.textContent=original;
      form.setAttribute('aria-busy','false');
      fields.disabled = submit.disabled = cancel.disabled = false;
    }
  });

  document.body.append(dialog);
  const close = () => dialog.close();
  signal.addEventListener('abort', close, { once: true });
  dialog.addEventListener('close', () => {
    signal.removeEventListener('abort', close);
    dialog.remove();
  }, { once: true });
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  textarea.focus();
}

function redlineAlertCard(alert, { sessionKind, onAction }) {
  const meta = redlineLevelMeta(alert.level);
  const category = redlineCategoryText(alert.category, alert.reason);
  const card = element('article', undefined, 'detail-card redline-card');

  const heading = element('div', undefined, 'card-heading redline-card-head');
  heading.append(
    element('span', meta.label, 'status-badge ' + meta.tone),
    element('strong', category, meta.ruleClass),
    element('small', businessTimestamp(alert.createdAt)),
  );
  card.append(heading);

  const quote = element('blockquote', alert.quoteRedacted || '（无摘录）',
    'redline-quote ' + meta.hitClass);
  card.append(quote);

  const details = element('dl');
  if (alert.reason && alert.reason !== category) {
    details.append(detailRow('命中说明', alert.reason));
  }
  const canOpenCustomer = ['sales_wecom','sales_feishu','boss_feishu'].includes(sessionKind) && typeof alert.customerId === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(alert.customerId);
  const customerHref = homePath + 'c/' + encodeURIComponent(alert.customerId || '') + (sessionKind === 'boss_feishu' ? '?from=boss' : '');
  const customerDisplay = alert.customerName?.trim() || alert.customerId || '—';
  const customerRow = canOpenCustomer
    ? detailRow('关联客户', customerDisplay, actionLink(sessionKind === 'boss_feishu' ? '只读查看' : '查看客户', customerHref))
    : detailRow('关联客户', customerDisplay);
  const idSpan = customerRow.querySelector('dd > span');
  if (idSpan && alert.customerId) {
    idSpan.title = alert.customerId;
  }
  details.append(customerRow);
  const ownerDisplay = alert.ownerName?.trim() || (alert.ownerId ? '已离开团队的同事' : '未指定');
  details.append(detailRow('负责销售', ownerDisplay));
  if (alert.status !== 'open') {
    const resultText = redlineActionResultLabels[alert.resolvedAction] || redlineStatuses[alert.status] || alert.status;
    details.append(detailRow('处置结果', resultText));
    details.append(detailRow('处置人', alert.resolvedByName?.trim() || alert.resolvedBy || '—'));
    details.append(detailRow('处置时间', businessTimestamp(alert.resolvedAt)));
    if (alert.resolvedNote?.trim()) details.append(detailRow('处置备注', alert.resolvedNote.trim()));
  }
  card.append(details);

  if (alert.status === 'open') {
    const row = element('div', undefined, 'redline-actions');
    const confirmBtn = actionButton(redlineActions.confirm, () => onAction(alert, 'confirm'));
    confirmBtn.classList.add('danger-outline');
    const remediateBtn = actionButton(redlineActions.remediate, () => onAction(alert, 'remediate'));
    const dismissBtn = actionButton(redlineActions.dismiss, () => onAction(alert, 'dismiss'));
    dismissBtn.classList.add('quiet');
    row.append(confirmBtn, remediateBtn, dismissBtn);
    card.append(row);
  }
  return card;
}

function redlinePage({ request, signal, show, back, navigate, sessionKind }) {
  let status = redlineStatusFrom(location.search);
  let level = '';
  let items = [];
  let nextCursor = null;
  let counts = null;
  let cycle;
  signal.addEventListener('abort', () => cycle?.abort(), { once: true });

  const backLabel = sessionKind === 'boss_feishu' ? '回销售汇总' : '回客户列表';
  const main = element('main', undefined, 'crm-page redline-page');
  main.append(pageBack(backLabel, back));

  const head = element('div', undefined, 'redline-head');
  const titleGroup = element('div');
  titleGroup.append(element('h1', '红线处置'), element('small', '按权限查看并处置销售会话红线告警'));
  const received=element('small',undefined,'detail-meta');
  received.setAttribute('role','status');
  titleGroup.append(received);
  const refreshBtn = actionButton('刷新', () => load(false));
  head.append(titleGroup, refreshBtn);

  const tabs = element('nav', undefined, 'bucket-tabs');
  tabs.setAttribute('aria-label', '处置状态');
  const levelBar = element('div', undefined, 'level-pills');
  levelBar.setAttribute('aria-label', '按红线级别筛选');
  const listWrap = element('section', undefined, 'redline-list');
  listWrap.setAttribute('aria-label', '红线告警列表');
  const tailWrap = element('div', undefined, 'list-tail');

  main.append(head, tabs, levelBar, listWrap, tailWrap);
  if (sessionKind === 'boss_feishu') {
    main.classList?.add('has-boss-dock');
    main.append(bossBottomDock('redline', navigate));
  }

  function drawTabs() {
    tabs.replaceChildren();
    for (const [key, label] of Object.entries(redlineStatuses)) {
      const button = actionButton(label, () => {
        if (key === status) return;
        status = key;
        level = '';
        const target = homePath + 'redline' + (key === 'open' ? '' : '?status=' + key);
        navigate(target, true);
      });
      button.classList.add('filter-pill');
      button.setAttribute('aria-pressed', String(key === status));
      tabs.append(button);
    }
  }

  function drawLevels() {
    levelBar.replaceChildren();
    const total = counts ? (counts.P0 || 0) + (counts.P1 || 0) + (counts.P2 || 0) : null;
    const defs = [
      ['', '全部' + (total != null ? ' ' + total : '')],
      ['P0', 'P0 阻断' + (counts ? ' ' + (counts.P0 || 0) : '')],
      ['P1', 'P1 提醒' + (counts ? ' ' + (counts.P1 || 0) : '')],
      ['P2', 'P2 观察' + (counts ? ' ' + (counts.P2 || 0) : '')],
    ];
    for (const [key, label] of defs) {
      const btn = actionButton(label, () => {
        if (level === key) return;
        level = key;
        load(false);
      });
      btn.classList.add('quick-chip');
      btn.setAttribute('aria-pressed', String(level === key));
      levelBar.append(btn);
    }
  }

  function showForbidden(message) {
    const blocked = emptyState('暂无红线处置权限', message || '当前账号未开通质检复核权限，请联系管理员。');
    blocked.className = 'crm-page redline-page';
    blocked.prepend(pageBack(backLabel, back));
    show(blocked);
  }

  function drawAlerts(alerts) {
    const ordered = sortRedlineAlerts(alerts);
    tailWrap.replaceChildren();
    if (!ordered.length) {
      const emptyText = status === 'open'
        ? '当前没有待处置的红线告警。'
        : '当前状态暂无红线记录。';
      listWrap.replaceChildren(element('p', emptyText, 'list-state'));
      return;
    }
    listWrap.replaceChildren(...ordered.map(alert => redlineAlertCard(alert, {
      sessionKind,
      onAction(target, action) {
        openRedlineResolveDialog({
          alert: target,
          action,
          request,
          signal,
          onResolved() {
            toast('已完成处置：' + (redlineActions[action] || action));
            load(false);
          },
          onNeedRefresh(message) {
            toast(message);
            load(false);
          },
          onForbidden(message) {
            showForbidden(message);
          },
        });
      },
    })));
    if (nextCursor) {
      tailWrap.append(actionButton('加载更多', () => load(true)));
    }
  }

  async function load(append = false) {
    cycle?.abort();
    cycle = new AbortController();
    const current = cycle;
    drawTabs();
    drawLevels();
    if (!append) {
      items = [];
      nextCursor = null;
      listWrap.replaceChildren(element('div', '正在加载红线告警…', 'skeleton'));
      tailWrap.replaceChildren();
    } else {
      tailWrap.replaceChildren(element('p', '正在加载更多…', 'list-state'));
    }
    refreshBtn.disabled = true;
    refreshBtn.textContent = '更新中…';
    listWrap.setAttribute('aria-busy','true');
    received.textContent='';
    try {
      const res = await request(redlineListPath(status, 50, { paged: true, level, cursor: append ? nextCursor : '' }), { signal: current.signal });
      if (signal.aborted || current.signal.aborted) return;
      if (!Array.isArray(res) && !Array.isArray(res?.items)) throw new Error('告警数据不完整，请重试。');
      const incoming = Array.isArray(res) ? res : res.items;
      if (!Array.isArray(res) && res?.counts) counts = res.counts;
      nextCursor = !Array.isArray(res) ? (res?.nextCursor || null) : null;
      const seen = new Set(items.map(x => x.id));
      items = append ? [...items, ...incoming.filter(x => !seen.has(x.id))] : incoming;
      drawLevels();
      drawAlerts(items);
      received.textContent=' · 更新于 ' + new Date().toLocaleTimeString('zh-CN',{hour12:false});
    } catch (error) {
      if (signal.aborted || current.signal.aborted || error.code === 'PAGE_LEFT') return;
      if (redlineErrorAction(error) === 'forbidden') {
        showForbidden(error.message);
        return;
      }
      const target=append ? tailWrap : listWrap;
      target.replaceChildren(
        element('p','读取红线告警失败 · ' + error.message,'list-state'),
        actionButton('重试',() => load(append))
      );
    } finally {
      if (!current.signal.aborted) {refreshBtn.disabled=false;refreshBtn.textContent='刷新';listWrap.setAttribute('aria-busy','false');}
    }
  }

  drawTabs();
  show(main);
  load(false);
}


function startMobile() {
  applyTheme('light');
  const app = document.getElementById('app');
  let session;
  try {
    session = createSession(localStorage);
    session.read();
  } catch {
    app.replaceChildren(topBar('销售工作台'), emptyState('无法保存登录状态', '请允许此站点使用浏览器本地存储后刷新。'));
    return;
  }
  const navigate = createRouter(render);
  const currentPath = () => location.pathname + location.search + location.hash;
  function onInvalidSession(error) {
    toast(error.message);
    navigate(loginPath(currentPath()), true);
  }
  // 流内撤权：只有发起请求时的会话仍是当前会话才注销，避免迟到的结果登出另一页刚换的新会话。
  function revokeSession(token, message) {
    if (!token || session.read()?.token !== token) return;
    session.clear();
    onInvalidSession({ message });
  }
  function storageFailure(error) {
    leave();
    app.replaceChildren(topBar('销售工作台'), emptyState('无法保存登录状态', error?.message || '请允许此站点使用浏览器本地存储后刷新。'));
  }
  // 页面里异步读会话的地方都走这里：存储失效时换成故障页，而不是留在旧页面上抛错。
  function currentToken() {
    try { return session.read()?.token || null; }
    catch (error) { storageFailure(error); return null; }
  }
  // Session-only internal note & coach drafts. Never persist customer text to the browser's storage.
  let draftSession = null, noteDrafts = new Map(), coachDrafts = new Map();
  let exchanging = false;
  const request = createApi({ session, onInvalidSession });
  const openStream = createEventStream({ session, onInvalidSession });
  const bossRequest = createApi({ session, onInvalidSession, base: '/api/boss-board/v1', revokeOn401: true });
  let page;
  let expiryTimer;

  function leave() {
    page?.abort();
    clearTimeout(expiryTimer);
  }
  function show(state, ...actions) {
    app.replaceChildren(state.workbenchHeader || topBar('鑫世界 AI'), state);
    if (actions.length) app.append(bottomBar(...actions));
    document.title = (state.querySelector('h1')?.textContent || '首页') + ' · 鑫世界 AI';
  }
  function showBoss(state, ...actions) {
    app.replaceChildren(topBar('老板驾驶舱', null, { defaultTheme: 'light' }), state);
    if (actions.length) app.append(bottomBar(...actions));
    document.title = (state.querySelector('h1')?.textContent || '销售汇总') + ' · 鑫世界 AI';
  }
  function authState(title, detail, ...actions) {
    const main = emptyState(title, detail);
    main.className = 'mobile-auth';
    const card = element('section',undefined,'auth-card');
    const mark = element('div',undefined,'auth-mark');
    mark.append(iconSvg('shield',24),element('span','公司身份验证'));
    const status = element('div',undefined,'auth-live');
    status.setAttribute('role','status');
    card.append(mark,...main.childNodes);
    if (actions.length) {
      const stack = document.createElement('div');
      stack.className = 'auth-actions';
      for (const link of actions) {
        const label = link.textContent;
        const icon = label.includes('企微') || label.includes('企业微信') ? 'message' : 'office';
        link.replaceChildren(iconSvg(icon,18),element('span',label),iconSvg('arrowRight',16));
        link.addEventListener('click',event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          if (stack.getAttribute('aria-busy') === 'true') {event.preventDefault(); return;}
          stack.setAttribute('aria-busy','true');
          status.replaceChildren(element('i',undefined,'mobile-spinner'),element('span','正在打开身份验证…'));
          const recover = () => {
            clearTimeout(timeout);
            stack.removeAttribute('aria-busy');
            status.replaceChildren();
          };
          const timeout = setTimeout(() => {
            recover();
            status.textContent = '如果授权页没有打开，请重试。';
          },12000);
          window.addEventListener('pageshow',recover,{once:true,signal:page?.signal});
          page?.signal.addEventListener('abort',recover,{once:true});
        });
      }
      stack.append(...actions);
      card.append(stack,status);
    }
    main.append(card);
    return main;
  }
  function login(next, loggedOut = false) {
    const wecom = authStart('wecom', next);
    if (/wxwork/i.test(navigator.userAgent)) {
      if (loggedOut) {
        show(authState('已退出登录', '如需继续使用，请重新用企业微信登录。',
          actionLink('重新用企业微信登录', wecom, true)));
        return;
      }
      show(loading('正在打开企业微信登录…'));
      location.replace(wecom);
    } else if (inFeishuClient(navigator.userAgent)) {
      // 飞书里既有老板看汇总，也有销售从进线群点进来：用统一入口，服务端按权限分流，并保留要打开的客户。
      // 不自动跳授权，点一下再走，避免授权失败时来回跳。
      const customerLink = ['customer', 'handoff', 'coach'].includes(parseRoute(next));
      show(authState(loggedOut ? '已退出登录' : '登录销售工作台',
        customerLink ? '用公司飞书登录，核对销售权限后打开客户。' : '使用公司飞书账号，按已开通的权限进入工作台。',
        actionLink(loggedOut ? '重新用飞书登录' : '用飞书登录', authStart('workbench', next), true)));
    } else {
      show(authState(loggedOut ? '已退出登录' : '登录销售工作台', loggedOut ? '如需继续使用，请重新登录。' : '使用公司飞书进入销售工作台。老板看板需要单独授权。',
        actionLink('用飞书登录', authStart('workbench', next), true), actionLink('企业微信登录', wecom),
        actionLink('飞书登录老板看板', authStart('feishu', next))));
    }
  }
  function bind(ticket, url) {
    if (url?.searchParams?.has('ticket')) {
      url.searchParams.delete('ticket');
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
    if (!ticket) {
      show(authState('缺少绑定凭证', '请重新从企业微信进入。', actionLink('重新登录', loginPath(homePath), true)));
      return;
    }
    show(authState('确认公司身份', '先用公司飞书确认身份。如工作台提示核验接待号，请按提示完成。',
      actionLink('用飞书确认身份', authStart('bind', ticket), true)));
  }
  async function verifyReception(url, signal) {
    const tickets = url.searchParams.getAll('verify');
    history.replaceState(null, '', homePath);
    const active = session.read();
    try {
      if (active?.sessionKind !== 'sales_feishu' || tickets.length !== 1) throw new Error('请回到发起核验的手机页面。');
      show(loading('正在核验接待号…'));
      const result = await request('/auth/wecom/verify', { method: 'POST', json: { ticket: tickets[0] }, token: active.token, signal });
      if (signal.aborted || currentToken() !== active.token) return;
      if (result.session?.person?.id !== active.person.id || result.session?.sessionKind !== 'sales_wecom') {
        throw new Error('当前登录员工已变化。');
      }
      session.save(result.session);
      navigate(returnPath(result.next), true);
      toast('接待号已核验，以后直接用飞书登录。');
    } catch (error) {
      if (signal.aborted) return;
      if (error.code === 'STORAGE_UNAVAILABLE') return storageFailure(error);
      const reason = error.code === 'BIND_TICKET_INVALID' ? '请在原手机页面重新核验。' : error.message;
      show(emptyState('接待号核验未完成', reason + '可在电脑端用企业微信扫码，完成后在手机重新用飞书登录。'),
        actionLink('返回工作台', homePath, true), actionLink('重新用飞书登录', authStart('workbench', homePath)));
    }
  }
  function home(active, signal, route, url) {
    const logout = actionButton('退出登录', async () => {
      // 登出绑定到本页所属的会话：另一页已换成别的账号时只重绘，不撤销对方的令牌。
      const now = currentToken();
      if (signal.aborted) return; // 存储失效时已换成故障页。
      if (now !== active.token) return render();
      logout.disabled = true;
      let message;
      try { await request('/auth/logout', { method: 'POST', json: {}, signal, token: active.token }); }
      catch (error) { message = error.message; }
      if (signal.aborted) return;
      if (currentToken() === active.token) session.clear();
      if (signal.aborted) return;
      navigate(loginPath(homePath) + '&logged_out=1', true);
      if (message) toast('已退出本机，服务端登出未确认。' + message);
    });
    logout.classList.add('quiet');
    if (active.sessionKind === 'boss_feishu') {
      if (active.boardSummaryOnly) {
        const range = url.searchParams.get('range');
        const target = homePath + 'boss' + (['week','month'].includes(range) ? '?range=' + range : '');
        if (currentPath() !== target) return navigate(target, true);
        return bossPage({ bossRequest, person: active.person, signal, show: showBoss, navigate, logout, summaryOnly:true });
      }
      if (route === 'redline') {
        const back = () => history.state?.fromRedlineParent ? history.back() : navigate(homePath + 'boss', true);
        return redlinePage({ request, signal, show, back, navigate, sessionKind: active.sessionKind });
      }
      if (route === 'customer') {
        const back = () => history.state?.fromCustomerList ? history.back() : navigate(homePath + '?from=boss&view=workbench', true);
        return customerPage({ id: url.pathname.split('/').pop(), request, signal, show, back, person: active.person, bossViewer: true });
      }
      const sp = url?.searchParams;
      const bossDrill = route === 'home' && Boolean(
        sp?.get('from') === 'boss' || sp?.get('view') === 'workbench' || sp?.get('wecomAccount') || sp?.get('ownerId') || sp?.get('bucket') || sp?.get('q')
      );
      if (bossDrill) {
        return customersPage({ request, signal, show, logout, navigate, bossViewer: true, bossReturnHref: homePath + 'boss' });
      }
      if (['coachHome', 'coach', 'sidebar'].includes(route)) {
        return show(emptyState('老板会话不能进入 AI 军师', 'AI 军师仅限销售账号使用，请返回老板汇总或进入客户列表只读查看。'),
          actionLink('回到汇总', homePath + 'boss', true));
      }
      if (route !== 'home' && route !== 'boss') {
        return show(emptyState('请从老板看板进入查看', '可回到老板汇总或只读穿透进入客户列表。'), actionLink('回到汇总', homePath + 'boss', true));
      }
      if (url?.searchParams?.get('notice') === 'boss-only') {
        url.searchParams.delete('notice');
        history.replaceState(null, '', url.pathname + url.search + url.hash);
        toast('已为你打开老板汇总，点击企微号或成员可只读查看真实工作台。');
      }
      // 雷达处理接口只接受老板飞书会话，其他能看汇总的会话不显示处理按钮。
      return bossPage({ bossRequest, request, person: active.person, signal, show: showBoss, navigate, logout, canMarkRadar: true });
    }
    if (route === 'directives') return directivesPage({ request, signal, show, navigate, active, currentToken,
      target:url.hash.split('/')[1] });
    if (route === 'boss') {
      return bossPage({ bossRequest, request, person: active.person, signal, show: showBoss, navigate, logout });
    }
    if (route === 'redline') {
      const back = () => history.state?.fromRedlineParent ? history.back() : navigate(homePath, true);
      return redlinePage({ request, signal, show, back, navigate, sessionKind: active.sessionKind });
    }
    if (route === 'sidebar' && active.sessionKind === 'sales_feishu') {
      return show(emptyState('请先核验接待号', '完成核验后，请从企业微信会话重新打开侧栏。'), actionLink('返回工作台', homePath, true));
    }
    if (route === 'sidebar') return sidebarPage({ request, openStream, signal, show, url, currentToken, revokeSession, noteDrafts, coachDrafts, renderWorkbench: customerPage });
    if (route === 'coachHome') {
      const back = () => history.state?.fromCoachParent ? history.back() : navigate(homePath, true);
      return coachStandalonePage({ request, openStream, signal, show, back, currentToken, revokeSession, coachDrafts });
    }
    if (route === 'coach') {
      // 客户详情进入的 AI 军师：按客户 ID 定位，不依赖企微聊天工具栏。
      const parent = url.pathname.slice(0, -'/coach'.length);
      const back = () => history.state?.fromCustomerDetail ? history.back() : navigate(parent, true);
      return coachStandalonePage({ request, openStream, signal, show, currentToken, revokeSession, coachDrafts,
        customerId: decodeURIComponent(parent.split('/').pop()), back });
    }
    // Old bookmarks return to the customer until the independent handoff flow is available.
    if (route === 'handoff') return navigate(url.pathname.slice(0, -'/handoff'.length), true);
    if (route === 'moments') {
      return momentsPage({ show, back: () => navigate(homePath, true) });
    }
    if (route === 'customer') {
      const back = () => history.state?.fromCustomerList ? history.back() : navigate(homePath, true);
      const coachDrawer = options => coachStandalonePage({ request, openStream, currentToken, revokeSession, coachDrafts, ...options });
      return customerPage({ id: url.pathname.split('/').pop(), request, signal, show, back, person: active.person, coachDrawer, noteDrafts,
        receptionState: active.receptionState });
    }
    customersPage({ request, signal, show, logout, navigate, bossReturnHref: homePath + 'boss', active, currentToken });
  }

  async function render() {
    leave();
    page = new AbortController();
    const { signal } = page;
    const url = new URL(location.href);
    try {
      if (parseRoute(url.pathname) === 'bind' && url.searchParams.has('verify')) return await verifyReception(url, signal);
      if (url.searchParams.has('code')) {
        show(loading('正在确认登录身份…'));
        // 换码期间地址里已没有 code：用标记挡住 storage 事件引起的重绘，否则会中途取消已被服务端消费的换码。
        exchanging = true;
        try { await exchangeCode({ url, request, session, history, signal }); }
        finally { exchanging = false; }
        if (signal.aborted) return;
      }
      const route = parseRoute(url.pathname + url.hash);
      if (route === 'bind') return bind(url.searchParams.get('ticket'), url);
      if (route === 'missing') return show(emptyState('页面不存在'), actionLink('回到首页', homePath, true));
      const active = session.read();
      if (!active || active.token !== draftSession || active.sessionKind === 'boss_feishu') {
        noteDrafts.clear(); noteDrafts = new Map(); coachDrafts.clear(); coachDrafts = new Map(); draftSession = active?.token || null;
        // 截图识别状态跟着会话走：换账号、退出时清空；老板会话不查。
        shotJobs.bind(null);
        if (active?.sessionKind === 'sales_wecom') shotJobs.bind(request);
      }
      if (route === 'login') {
        const next = returnPath(url.searchParams.get('next'));
        if (active) return navigate(next, true);
        return login(next, url.searchParams.get('logged_out') === '1');
      }
      if (!active) return navigate(loginPath(currentPath()), true);
      expiryTimer = setTimeout(render, Math.min(2147483647, Math.max(0, active.expiresAt - Date.now())));
      home(active, signal, route, url);
    } catch (error) {
      if (signal.aborted) return;
      if (error.code === 'STORAGE_UNAVAILABLE') return storageFailure(error);
      // 换码失败时 exchangeCode 已拿掉地址里的 code，已保存的会话不动；由用户显式重登。
      show(emptyState('登录未完成', error.message), actionButton('重新登录', () => navigate(loginPath(currentPath()), true)));
    }
  }

  window.addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) shotJobs.wake(); });
  window.addEventListener('pageshow', event => { if (event.persisted) render(); });
  window.addEventListener('storage', event => {
    if ((event.key === sessionKey || event.key === null) && !exchanging && !new URL(location.href).searchParams.has('code')) render();
  });
  render();
}

startMobile();

})();
