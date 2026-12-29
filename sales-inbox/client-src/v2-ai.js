
    // —— 电脑端调用 V2 业务接口（/sales/m-api）——
    // 先用电脑端登录换一张短期销售令牌（POST team-api/pc-mobile-session），再带 Bearer 调与手机端相同的接口，
    // 权限、AI 次数、撤权都由服务端按同一套规则判定。令牌只放在内存里，不写本地存储。
    const v2Base = '/sales/m-api';
    const coachVoicePath = '/coach/voice-transcribe';
    const v2Messages = {
      COACH_SCREENSHOT_EMPTY: '未在截图中识别到聊天文字，请换一张清晰的对话截图。',
      COACH_SCREENSHOT_TOO_LARGE: '截图不能超过 6 MiB，请压缩或裁剪后重试。',
      COACH_SCREENSHOT_INVALID_IMAGE: '截图格式有误，请重新选择 PNG、JPEG 或 WebP 图片。',
      MOBILE_SESSION_INVALID: '登录已失效，请刷新页面后重试。',
      MOBILE_SESSION_EXPIRED: '登录已到期，请刷新页面后重试。',
      MOBILE_SESSION_VIEW_CHANGED: '查看视角已切换，请刷新页面。',
      IDEMPOTENCY_KEY_REUSED: '此操作已提交过不同内容，请刷新后再试。',
      MOBILE_PERSON_INACTIVE: '员工账号已停用，请联系管理员。',
      MOBILE_SALES_REVOKED: '你目前没有销售岗位权限，请联系管理员。',
      MOBILE_CREDENTIAL_REVOKED: '登录凭证已撤销，请重新登录。',
      MOBILE_BINDING_REVOKED: '企业微信绑定已失效，请重新绑定企业微信。',
      MOBILE_ACCESS_REVOKED: '工作台权限已变更，请刷新页面。',
      MOBILE_LOGOUT: '当前账号已退出登录。',
      MOBILE_SCOPE_FORBIDDEN: '当前账号不能使用这个功能。',
      WECOM_BINDING_REQUIRED: '这项功能需要先绑定企业微信工作账号，请联系管理员绑定后再用。',
      WECOM_BINDING_AMBIGUOUS: '你绑定了多个企业微信账号，请联系管理员确认主账号。',
      INVALID_ARGUMENT: '提交内容有误，请检查后重试。',
      CUSTOMER_NOT_FOUND: '只能对自己名下的客户使用，客户可能已转交。',
      CUSTOMER_ACCESS_REVOKED: '这位客户已不在你名下。',
      CONTACT_RESTRICTED: '客户已设勿扰，暂停主动跟进与军师话术建议。',
      DRAFTS_BLOCKED: '草稿含违规承诺或极限词，已自动拦截，请换个问法或补充素材。',
      NURTURE_MODE: '当前处于 14 天养号期，暂停视频号转发导语，仅支持生活化内容。',
      DUPLICATE_CHECKIN: '1 分钟内已有重复打卡记录，无需重复提交。',
      CHECKIN_NOT_FOUND: '未找到今日对应打卡记录或已撤销。',
      BODY_TOO_LARGE: '提交内容过大，请缩小后重试。',
      PAYLOAD_TOO_LARGE: '提交内容过大，请缩小后重试。',
      AI_QUOTA_EXCEEDED: '今天的 AI 使用次数已用完，明天再试。',
      AI_OUTPUT_INVALID: '生成结果未通过校验，请重新生成。',
      AI_UPSTREAM_ERROR: '模型服务暂不可用，请稍后重试。',
      AI_DISABLED: 'AI 功能尚未启用，请联系管理员。',
      AI_TIMEOUT: '生成超时，请稍后重试。',
      MODEL_LIMIT: '模型额度已用完，请稍后再试。',
      MODEL_PAUSED: '模型服务已暂停，请稍后重试。',
      SANDBOX_BLOCKED: '当前环境禁止模型调用。',
      EMPTY_EXTRACTION: '没有识别到聊天消息，请换清晰的截图。',
      SCREENSHOT_MISMATCH: '截图与客户名称不一致，请核对。',
      SCREENSHOT_QUEUE_FULL: '截图识别排队的批次太多，请等部分识别完成后再上传。',
      RATE_LIMITED: '操作太频繁，请稍后重试。',
      VLM_UNCONFIGURED: '截图识别尚未配置，请联系管理员。',
      VLM_CONFIG_INVALID: '截图识别配置有误，请联系管理员。',
      VLM_UPSTREAM_ERROR: '截图识别服务暂不可用，请稍后重试。',
      VLM_TIMEOUT: '截图识别超时，请稍后重试。',
      BATCH_NOT_CONFIRMED: '请先确认截图与客户匹配。',
      UNAUTHORIZED: '请先登录工作台。',
      SESSION_REVOKED: '登录状态已失效，请重新登录。',
      BINDING_REQUIRED: '请先绑定企业微信工作账号。',
      BINDING_UNVERIFIED: '企业微信工作账号尚未完成核验，请联系管理员。',
      WECOM_AGENT_CHANGED: '企业微信应用配置已变更，请重新登录。',
      EXCHANGE_CODE_INVALID: '登录凭证已失效，请重新打开。',
      BIND_IDENTITY_INVALID: '绑定身份与当前账号不一致，请重新发起绑定。',
      BIND_TICKET_INVALID: '绑定链接已过期，请重新发起绑定。',
      MOBILE_SESSION_ARGUMENT: '登录参数不完整，请刷新页面后重试。',
      MOBILE_SESSION_KIND_FORBIDDEN: '当前登录方式没有该入口权限。',
      MOBILE_BOARD_FORBIDDEN: '当前账号没有老板看板权限。',
      NOT_WON: '仅已成交客户可执行该操作。',
      CLIENT_DISCONNECTED: '连接已中断，请重试。',
      STREAM_INCOMPLETE: '回答中断了，请重新生成。',
      COACH_CONVERSATION_MISMATCH: '这段对话已绑定其他客户，请开启新对话后再提问。',
    };
    const v2Error = (code, status, fallback) => Object.assign(
      new Error(Object.hasOwn(v2Messages, code) ? v2Messages[code] : fallback || '请求失败，请稍后重试。'), { code, status });
    const v2Revoked = new Set(['MOBILE_PERSON_INACTIVE', 'MOBILE_SALES_REVOKED', 'MOBILE_CREDENTIAL_REVOKED',
      'MOBILE_BINDING_REVOKED', 'MOBILE_ACCESS_REVOKED', 'MOBILE_LOGOUT']);
    const v2Revocation = code => typeof code !== 'string' ? null
      : /^MOBILE_SESSION_/.test(code) || v2Revoked.has(code) ? 'session'
        : ['CUSTOMER_ACCESS_REVOKED', 'CUSTOMER_NOT_FOUND'].includes(code) ? 'customer' : null;

    let v2Token = null;
    let v2TokenRead = null;
    let v2SessionGeneration = 0;
    const v2SessionListeners = new Set();
    const privateReviewClears = new Set();
    function clearPrivateReview() {
      if (v2Token) {
        v2Token.privateReview = false;
        v2Token.overnightCard = false;
      }
      for (const clear of privateReviewClears) clear();
    }
    function useV2UiFlag(name) {
      const [enabled, setEnabled] = useState(() => v2Token?.[name] === true);
      useEffect(() => {
        const sync = () => setEnabled(v2Token?.[name] === true);
        v2SessionListeners.add(sync);
        sync();
        return () => v2SessionListeners.delete(sync);
      }, [name]);
      return enabled;
    }
    function v2ResetSession() {
      v2SessionGeneration += 1;
      if (v2Token) v2Token.disposition = false;
      v2Token = null;
      v2TokenRead = null;
      for (const notify of v2SessionListeners) notify();
    }
    // 同一员工切换接待号时重新取提示，保留其它在途操作的会话代次。
    function invalidateDispositionHint() {
      if (v2Token?.disposition !== true) return;
      v2Token.disposition = false;
      v2Token.refreshDisposition = true;
      for (const notify of v2SessionListeners) notify();
    }
    const v2RetryableSessionCodes = new Set(['MOBILE_SESSION_EXPIRED']);
    function v2Session(force = false, expectedGeneration = v2SessionGeneration) {
      if (expectedGeneration !== v2SessionGeneration) {
        return Promise.reject(v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。'));
      }
      if (!force && v2Token && !v2Token.refreshDisposition && v2Token.expiresAt - Date.now() > 120000)
        return Promise.resolve(v2Token.token);
      if (force) { clearPrivateReview(); v2Token = null; }
      if (v2TokenRead && v2TokenRead.generation === expectedGeneration) return v2TokenRead.promise;
      const generation = expectedGeneration;
      const promise = (async () => {
        const response = await fetch(teamApi + 'pc-mobile-session', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        });
        if (generation !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
        if (response.status === 401) checkSession(response);
        let data = {};
        try { data = await response.json(); } catch { data = {}; }
        if (generation !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
        if (!response.ok || typeof data.token !== 'string') {
          if (response.status === 401 || (response.status === 403 && v2Revocation(data.code) === 'session')) v2ResetSession();
          throw v2Error(data.code, response.status, data.error);
        }
        const expiresAt = typeof data.expiresAt === 'number' ? data.expiresAt : Date.parse(data.expiresAt);
        v2Token = { token: data.token, expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 30 * 60000,
          salesSession: ['sales_pc', 'sales_wecom'].includes(data.sessionKind),
          cohortReviewFor: data.cohortReviewFor, materialReviewUi: data.materialReviewUi === true,
          mdBatch: data.mdBatch === true, materialFocus: data.materialFocus === true,
          disposition: data.disposition === true,
          overnightCard: data.overnightCard === true, privateReview: data.privateReview === true };
        for (const notify of v2SessionListeners) notify();
        return data.token;
      })().finally(() => {
        if (v2TokenRead?.promise === promise) v2TokenRead = null;
      });
      v2TokenRead = { generation, promise };
      return promise;
    }

    async function v2Fetch(path, init, signal, timeoutMs, reviewOwner) {
      const singleUpload = path === coachVoicePath || path === coachScreenshotOcrPath;
      const privateRead = /^\/customers\/[^/?]+\/private-review(?:[?#]|$)/.test(path);
      const overnightRead = /^\/overnight-card\/mine(?:[?#]|$)/.test(path);
      if (overnightRead && v2Token?.overnightCard !== true) throw v2Error('MOBILE_SCOPE_FORBIDDEN', 403);
      if (privateRead && v2Token?.privateReview !== true) throw v2Error('MOBILE_SCOPE_FORBIDDEN', 403);
      const reqGeneration = v2SessionGeneration;
      const assertSameSession = () => {
        if (reqGeneration !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
        if (singleUpload && controller.signal.aborted) throw new Error('aborted');
      };
      const controller = new AbortController();
      const leave = () => controller.abort('leave');
      if (signal?.aborted) leave();
      else signal?.addEventListener('abort', leave, { once: true });
      const timer = timeoutMs && setTimeout(() => controller.abort('timeout'), timeoutMs);
      try {
        for (let attempt = 0; ; attempt += 1) {
          assertSameSession();
          const token = await v2Session(attempt > 0, reqGeneration);
          assertSameSession();
          if (init.method === 'POST' && /^\/customers\/[^/]+\/disposition$/.test(path) &&
              (controller.signal.aborted || v2Token?.disposition !== true))
            throw v2Error('MOBILE_SCOPE_FORBIDDEN', 403);
          if (overnightRead && (controller.signal.aborted || v2Token?.overnightCard !== true))
            throw v2Error('MOBILE_SCOPE_FORBIDDEN', 403);
          if (privateRead && (controller.signal.aborted || v2Token?.privateReview !== true))
            throw v2Error('MOBILE_SCOPE_FORBIDDEN', 403);
          if (path === '/material-focus/mine' && (controller.signal.aborted || v2Token?.materialFocus !== true))
            throw v2Error('MOBILE_SCOPE_FORBIDDEN', 403);
          if (reviewOwner && v2Token?.cohortReviewFor !== reviewOwner)
            throw v2Error('MOBILE_ACCESS_REVOKED', 403);
          const headers = new Headers(init.headers);
          headers.set('authorization', 'Bearer ' + token);
          const response = await fetch(v2Base + path, { ...init, headers, signal: controller.signal, redirect: 'error' });
          assertSameSession();
          if (response.ok) return { response, controller, reqGeneration, release: () => { clearTimeout(timer); signal?.removeEventListener('abort', leave); } };
          let data = null;
          try { data = JSON.parse(await response.text()); } catch { data = null; }
          assertSameSession();
          // R-02: 仅允许同一代次内明确的短期令牌到期（MOBILE_SESSION_EXPIRED）透明换票重发；
          // 跨标签页视角切换（可能返回 MOBILE_SESSION_INVALID 或 MOBILE_SESSION_VIEW_CHANGED）、登出或撤权一律立即作废旧令牌并终止，绝不重发业务 POST
          // 语音和临时截图只提交一次，登录失效时不自动重发。
          if (!singleUpload && attempt === 0 && v2RetryableSessionCodes.has(data?.code) && [401, 403].includes(response.status)) {
            if (v2Token?.token === token) clearPrivateReview();
            if (v2Token?.token === token) v2Token = null;
            continue;
          }
          if (response.status === 401 && v2Token?.token === token) clearPrivateReview();
          if (v2Revocation(data?.code) === 'session' && [401, 403].includes(response.status)) {
            if (v2Token?.token === token || reqGeneration === v2SessionGeneration) v2ResetSession();
          }
          throw v2Error(data?.code, response.status, data?.error);
        }
      } catch (error) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', leave);
        if (typeof error?.code === 'string' || error?.status) throw error;
        if (controller.signal.reason === 'leave') throw Object.assign(new Error('已停止。'), { code: 'PAGE_LEFT' });
        if (controller.signal.reason === 'timeout') throw Object.assign(new Error('请求超时，请稍后重试。'), { code: 'REQUEST_TIMEOUT' });
        throw Object.assign(new Error('网络连接失败，请检查网络后重试。'), { code: 'NETWORK_ERROR' });
      }
    }

    async function v2Request(path, { method = 'GET', json, body, contentType, signal, timeoutMs = 20000, reviewOwner, expectedEmployee } = {}) {
      const voice = path === coachVoicePath;
      const screenshot = path === coachScreenshotOcrPath;
      const headers = { accept: 'application/json', ...(voice && { 'content-type': 'audio/wav' }),
        ...(screenshot && { 'content-type': contentType }),
        ...((voice || screenshot || path === '/overnight-card/mine' || /^\/directives(?:\/|$)/.test(path)) && expectedEmployee &&
        { 'X-Sales-Employee-ID': expectedEmployee }), ...(json !== undefined && { 'content-type': 'application/json' }) };
      const { response, reqGeneration, release } = await v2Fetch(path, { method, headers, body: json !== undefined ? JSON.stringify(json) : body },
        signal, timeoutMs, reviewOwner);
      try {
        if (reqGeneration !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
        if (response.status === 204) return null;
        let parsed;
        try { parsed = await response.json(); }
        catch { throw v2Error('INVALID_RESPONSE', response.status, '服务返回的内容无法读取。'); }
        if (reqGeneration !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
        return parsed;
      } finally { release(); }
    }

    async function v2FetchBlob(url, { signal, timeoutMs = 30000 } = {}) {
      const rel = typeof url === 'string' && url.startsWith(v2Base) ? url.slice(v2Base.length) : url;
      const { response, reqGeneration, release } = await v2Fetch(rel, { method: 'GET', headers: {} }, signal, timeoutMs);
      try {
        const blob = await response.blob();
        if (reqGeneration !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
        return blob;
      } finally { release(); }
    }

    async function v2Stream(path, { json, signal, onChunk }) {
      const { response, controller, reqGeneration, release } = await v2Fetch(path, {
        method: 'POST', headers: { accept: 'text/event-stream', 'content-type': 'application/json' }, body: JSON.stringify(json),
      }, signal, 75000);
      let idle;
      const arm = () => { clearTimeout(idle); idle = setTimeout(() => controller.abort('timeout'), 40000); };
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (reqGeneration !== v2SessionGeneration) {
            await reader.cancel().catch(() => {});
            throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
          }
          if (done) break;
          arm();
          onChunk(decoder.decode(value, { stream: true }));
        }
        const rest = decoder.decode();
        if (rest) onChunk(rest);
      } catch (error) {
        await reader.cancel().catch(() => {});
        if (typeof error?.code === 'string' || error?.status) throw error;
        if (controller.signal.reason === 'leave') throw Object.assign(new Error('已停止生成。'), { code: 'PAGE_LEFT' });
        if (controller.signal.reason === 'timeout') throw Object.assign(new Error('长时间没有收到回答，请重试。'), { code: 'REQUEST_TIMEOUT' });
        throw Object.assign(new Error('网络连接中断，请重试。'), { code: 'NETWORK_ERROR' });
      } finally {
        clearTimeout(idle);
        reader.releaseLock();
        release();
      }
    }

    function v2SseParser(onEvent) {
      let buffer = '', event = '', data = [], pendingCr = false;
      const line = text => {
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
      };
      return chunk => {
        let text = chunk;
        if (pendingCr && text.startsWith('\n')) text = text.slice(1);
        pendingCr = false;
        buffer += text;
        let match;
        while ((match = /\r\n|\r|\n/.exec(buffer))) {
          if (match[0] === '\r' && match.index === buffer.length - 1) pendingCr = true;
          line(buffer.slice(0, match.index));
          buffer = buffer.slice(match.index + match[0].length);
        }
      };
    }

    // —— 电脑端对话式 AI 军师（POST /sales/m-api/coach/chat + conversations + suggestions）——
    const draftRedlineNames = {
      private_contact: '私下联系',
      private_payment: '私下收款',
      illegal_promise: '违规承诺',
      outcome_promise: '承诺效果',
      ad_absolute: '广告法极限词',
      service_attitude: '服务态度',
    };
    const coachStageLabels = {
      understanding: '正在理解问题…',
      searching: '正在查阅资料…',
      answering: '正在整理回答…',
    };
    const coachChatLimits = { question: 2000, pasted: 6000 };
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
    const coachRequestId = () => typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
      : 'coach-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
    const coachFail = (state, code, message) => ({
      ...state,
      status: 'error',
      stage: '',
      error: { code, message: Object.hasOwn(v2Messages, code) ? v2Messages[code] : message || '生成失败，请重试。' },
    });

    function coachWarningText(item) {
      if (typeof item === 'string') return item.trim();
      if (!item || typeof item !== 'object') return '';
      if (typeof item.message === 'string' && item.message.trim()) return item.message.trim();
      if (typeof item.text === 'string' && item.text.trim()) return item.text.trim();
      if (item.category) return (item.level ? item.level + ' ' : '') + (draftRedlineNames[item.category] || item.category);
      return '';
    }

    function coachNormalizeDrafts(list) {
      return (Array.isArray(list) ? list : [])
        .filter(item => item && typeof item.text === 'string')
        .slice(0, 3)
        .map((item, idx) => ({
          id: item.id != null ? String(item.id) : 'draft-' + (idx + 1),
          text: item.text,
          ...(typeof item.label === 'string' && item.label.trim() && { label: item.label.trim().slice(0, 12) }),
          refs: Array.isArray(item.refs) ? item.refs : [],
          warnings: Array.isArray(item.warnings) ? item.warnings : [],
          redline: Array.isArray(item.redline) ? item.redline : [],
          ...(Object.hasOwn(item, 'priceVerification') && { priceVerification: item.priceVerification }),
        }));
    }

    function coachChatBuildRequest({ customerId = null, conversationId = '', question = '', pastedText = '', batchIds = [], contextBatchIds = [], suggestionId = '', generation, requestId } = {}) {
      const q = String(question || '').trim();
      const p = String(pastedText || '').trim();
      if (v2Length(q) > coachChatLimits.question) throw new Error('问题最多 ' + coachChatLimits.question + ' 字');
      if (v2Length(p) > coachChatLimits.pasted) throw new Error('粘贴的聊天最多 ' + coachChatLimits.pasted + ' 字');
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

    // 重试沿用原 requestId 和原请求体；若遇到幂等键冲突或会话错配才换新 requestId。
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

    // 客户原话和下一步均由服务端核对过，这里只挡住格式不对的内容。
    function coachNormalizeBasis(source) {
      return {
        quotes: (Array.isArray(source?.quotes) ? source.quotes : [])
          .filter(item => typeof item?.text === 'string' && item.text.trim()).slice(0, 2),
        nextStep: typeof source?.nextStep === 'string' ? source.nextStep.trim() : '',
      };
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

    function coachChatReduce(state, { event, data }) {
      if (state.status !== 'streaming') return state;
      let payload;
      try { payload = JSON.parse(data); } catch { return coachFail(state, 'AI_OUTPUT_INVALID'); }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return coachFail(state, 'AI_OUTPUT_INVALID');
      if (event === 'status') {
        if (typeof payload.stage !== 'string') return coachFail(state, 'AI_OUTPUT_INVALID');
        return Object.hasOwn(coachStageLabels, payload.stage) ? { ...state, stage: payload.stage } : state;
      }
      if (event === 'meta') {
        if (payload.requestId !== undefined && state.requestId && payload.requestId !== state.requestId) {
          return coachFail(state, 'AI_OUTPUT_INVALID');
        }
        if (payload.generation !== undefined && payload.generation !== null &&
            state.expectedGeneration !== undefined && payload.generation !== state.expectedGeneration) {
          return coachFail(state, 'AI_OUTPUT_INVALID');
        }
        const expectedCid = state.expectedCustomerId || null;
        if (expectedCid !== null && payload.customerId !== undefined && payload.customerId !== expectedCid) {
          return coachFail(state, 'AI_OUTPUT_INVALID');
        }
        if (expectedCid === null && payload.customerId != null && payload.customerId !== '') {
          return coachFail(state, 'AI_OUTPUT_INVALID');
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
          : coachFail(state, 'AI_OUTPUT_INVALID');
      }
      if (event === 'answer') {
        if (typeof payload.text !== 'string') return coachFail(state, 'AI_OUTPUT_INVALID');
        if (payload.drafts !== undefined && !Array.isArray(payload.drafts)) return coachFail(state, 'AI_OUTPUT_INVALID');
        const drafts = coachNormalizeDrafts(payload.drafts);
        if (!payload.text.trim() && !drafts.some(item => item.text.trim())) {
          return coachFail(state, 'AI_OUTPUT_INVALID');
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
          ...coachNormalizeBasis(payload),
        };
      }
      if (event === 'done') {
        if (!state.hasAnswer) return coachFail(state, 'AI_OUTPUT_INVALID');
        return { ...state, status: 'done', stage: '' };
      }
      if (event === 'error') {
        return coachFail(state, typeof payload.code === 'string' ? payload.code : 'AI_UPSTREAM_ERROR', payload.message);
      }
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
            ...coachNormalizeBasis(msg),
            stale: msg.stale === true,
            error: null,
            at: msg.at || '',
          };
        }
        return null;
      }).filter(Boolean);
    }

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

    const v2Length = value => Array.from(value).length;
    const pcShotLimits = { count: 9, single: 10 * 1024 * 1024, total: 30 * 1024 * 1024 };
    const shotTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
    function pcShotError(files, beforeCompression = false) {
      if (!files.length) return '请选择截图';
      if (files.length > pcShotLimits.count) return '一次最多选 ' + pcShotLimits.count + ' 张截图';
      if (files.some(file => file.type && !shotTypes.has(file.type))) return '只支持 JPG、PNG、WebP 截图';
      if (beforeCompression) return '';
      if (files.some(file => file.size > pcShotLimits.single)) return '单张截图不能超过 10 MB';
      const total = files.reduce((sum, file) => sum + file.size, 0);
      if (total > pcShotLimits.total) return '截图合计不能超过 30 MB，请分几次上传';
      return '';
    }
    const wecomCustomerId = id => typeof id === 'string' && /^WECOM-[a-f0-9]{24}$/.test(id);
    const manualCustomerId = id => typeof id === 'string' && /^MANUAL-[a-f0-9]{24}$/.test(id);
    const workbenchCustomerId = id => wecomCustomerId(id) || manualCustomerId(id);
    const mismatchText = { title_mismatch: '截图里的聊天对象和当前客户名字不一致', missing_title: '截图里没有识别到聊天对象的名字',
      ambiguous_name: '有同名客户，需要你确认是这一位' };

    async function copyDraft(text, node) {
      try {
        await navigator.clipboard.writeText(text);
        return '已复制';
      } catch {
        if (node?.isConnected) {
          const range = document.createRange();
          range.selectNodeContents(node);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
        }
        return '已选中，请按 Ctrl+C 复制';
      }
    }

    const nonPriceUnitTail = /^(?:多|余|[+＋])?(?:人|天|晚|名|个|节|分钟|分|秒|号|点钟?|周|星期|分成|步|家|次|年|月|日|小时|位|套|期|所|件|课时|校区|学员|学生|粉丝|粉|篇|条|册|本|场|台|户|单|流量|浏览|点击|播放|阅读|关注|用户|客户|%|％)/;
    const perUnitTail = /^(?:每|一|\/)(?:位|人|个|套|期|节|天|年|月|次|名|科|门|课|课时)/;
    const nonPricePrefixTail = /(?:累计|人数|粉丝|浏览量|播放量|阅读量|用户数|学员数|课时数|销量)[：:达共约超]*$/;
    const scaledMoneyPattern = /(?:\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十]+)(?:万(?:[\d零〇一二两三四五六七八九]+(?:千(?:[\d零〇一二两三四五六七八九]+百?)?)?)?|千(?:[\d零〇一二两三四五六七八九]+百?)?|百(?!万)[\d零〇一二两三四五六七八九十]*|k(?![a-z]))/gi;
    const colloquialPricePattern = /(?:只要|只需|只收|仅需|仅售|仅付|仅收|仅要|低至|每人|每位|每套|每期|每节|单人)(?:约|仅需|只要|只需|只收|仅售|[:=])?(?:\d+(?:,\d{3})*(?:\.\d+)?(?:万(?:[\d零〇一二两三四五六七八九]+(?:千(?:[\d零〇一二两三四五六七八九]+百?)?)?)?|千(?:[\d零〇一二两三四五六七八九]+百?)?|百(?!万)[\d零〇一二两三四五六七八九十]*|k(?![a-z]))?|[零〇一二两三四五六七八九十百千万]+)|(?:每年|每月|每天)(?:约|仅需|只要|只需|只收|仅售|[:=])?(?:\d{3,}(?:,\d{3})*(?:\.\d+)?|\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?:\d+(?:\.\d+)?|[一二两三四五六七八九][零〇一二两三四五六七八九十]*)(?:万|千|百(?!万)|k(?![a-z])))/gi;
    const perUnitNumberPattern = /(?:\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十百千万]+)(?:每|一|\/)(?:位|人|个|套|期|节|天|年|月|次|名|科|门|课|课时)/gi;
    function coachDraftNeedsPriceCheck(draft) {
      const text = String(draft?.text ?? '').normalize('NFKC').replace(/[\s\u200B-\u200D\uFEFF]/gu, '');
      const verification = draft?.priceVerification;
      if (verification?.priceUnverified === true || text.includes('待核价')) return true;
      const explicitPrice = /(?:人民币|RMB|CNY|[¥￥$€])[\d零〇一二两三四五六七八九十百千万]|(?:\d[\d,.]*|[零〇一二两三四五六七八九十百千万亿]+)(?:万|千|百|亿)?(?:元|块钱?|圆|美金|美元|折)|(?:原价|现价|门市价|刊例价|续费价|复训价|复购价|体验价|试听价|拼团价|套餐价|会员价|内部价|底价|报价|收费|费用|学费|报名费|售价|单价|总价|价格|定金|押金|全款|尾款|实付|应付|补交|补缴|优惠价|折后价|到手价|特价|活动价|早鸟价|团报价|预付|另收|立减|直降|减免|满减|抵扣)(?:是|为|约|只要|只需|只收|仅需|[:=]){0,3}[\d零〇一二两三四五六七八九十百千万]/i;
      let hasPrice = explicitPrice.test(text);
      if (!hasPrice) {
        colloquialPricePattern.lastIndex = 0;
        let match;
        while ((match = colloquialPricePattern.exec(text))) {
          const raw = match[0];
          const after = text.slice(match.index + raw.length);
          const perUnit = perUnitTail.test(after) || (/[万千百]一$/.test(raw) && /^(?:位|人|个|套|期|节|天|年|月|次|名|科|门)/.test(after));
          if (!perUnit && nonPriceUnitTail.test(after)) continue;
          hasPrice = true;
          break;
        }
      }
      if (!hasPrice) {
        perUnitNumberPattern.lastIndex = 0;
        let match;
        while ((match = perUnitNumberPattern.exec(text))) {
          const before = text.slice(Math.max(0, match.index - 8), match.index);
          const after = text.slice(match.index + match[0].length);
          if (/(?:一共|共计|总计)$/.test(before) && /^(?:学员|学生|客户)/.test(after)) continue;
          if (!/^(?:\d{2,}(?:\.\d+)?|\d+(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?[万千百]|[一二两三四五六七八九][零〇一二两三四五六七八九十]*[万千百])/.test(match[0])) continue;
          hasPrice = true;
          break;
        }
      }
      if (!hasPrice) {
        scaledMoneyPattern.lastIndex = 0;
        let match;
        while ((match = scaledMoneyPattern.exec(text))) {
          const raw = match[0];
          const before = text.slice(Math.max(0, match.index - 12), match.index);
          const after = text.slice(match.index + raw.length);
          // 识别「两千一位」「3千一人」等按人/按套计价口语（避免把“一”并入千位后误将“位/人”当作非价格单位跳过）
          const perUnit = perUnitTail.test(after) || (/[万千百]一$/.test(raw) && /^(?:位|人|个|套|期|节|天|年|月|次|名|科|门)/.test(after));
          if (!perUnit && (nonPriceUnitTail.test(after) || nonPricePrefixTail.test(before))) continue;
          hasPrice = true;
          break;
        }
      }
      if (!hasPrice) return false;
      return verification?.priceUnverified !== false || !Array.isArray(verification.citations) ||
        !verification.citations.some(source => typeof source === 'string' ? source.trim() :
          source && typeof source === 'object' && !Array.isArray(source) &&
          Object.values(source).some(value => typeof value === 'string' && value.trim()));
    }

    // 绑定客户沿用档案与入档流程，未绑定时按专区区分知识问答和临时聊单。
    function CoachChatPanel({
      employeeId,
      coachMode = 'knowledge',
      recentSlot = null,
      customerId = null,
      card = null,
      facts = null,
      onRunningChange,
      plan = null,
      canShot = false,
      batches = [],
      setBatches,
      contextBatches = [],
      setContextBatches,
      screenshotSlot = null,
      onAttachScreenshot,
      onPasteImages,
      onCreatePlan = null,
      onOpenCustomer,
      onLocate = null,
      onOpenPicker,
      onRemoveCustomer,
      seedTrigger = null,
      onSeedUsed,
      hydratedConv = null,
      resetNonce = 0,
      staleCheckNonce = 0,
      transitionNote = '',
      onConversationChange,
      onRevoked,
    }) {
      const cid = typeof customerId === 'string' && customerId ? customerId : null;
      const [messages, setMessages] = useState([]);
      const [conversationId, setConversationId] = useState('');
      const [question, setQuestion] = useState('');
      const [pasted, setPasted] = useState('');
      const [pasteOpen, setPasteOpen] = useState(false);
      const [attachOpen, setAttachOpen] = useState(false);
      const [suggestions, setSuggestions] = useState([]);
      const [running, setRunning] = useState(false);
      const [notice, setNotice] = useState(null);
      const [locked, setLocked] = useState('');
      const [gone, setGone] = useState(false);
      const [showJumpBottom, setShowJumpBottom] = useState(false);
      const [voice] = useState(createCoachVoice);
      const [voiceState, setVoiceState] = useState(null);
      const unlinked = coachMode === 'reply' && !cid;
      const [tempShots, setTempShots] = useState([]);
      const [previewId, setPreviewId] = useState(null);
      const [recognizing, setRecognizing] = useState(false);
      const ocrRef = useRef(null);
      const tempPicker = useRef(null);
      const merged = unlinked ? mergeCoachTempScreenshots(tempShots, pasted) : null;
      const preview = tempShots.find(shot => shot.id === previewId);

      const scopeRef = useRef(null);
      const streamRef = useRef(null);
      const sugCtrlRef = useRef(null);
      const staleSyncCtrlRef = useRef(null);
      const revokedRef = useRef(false);
      const generationRef = useRef(1);
      const composingRef = useRef(false);
      const stickBottomRef = useRef(true);
      const scrollRef = useRef(null);
      const inputRef = useRef(null);
      const attachWrapRef = useRef(null);
      const lastSeedIdRef = useRef(null);
      const lastHydrateNonceRef = useRef(0);
      const lastResetNonceRef = useRef(resetNonce);
      const lastStaleNonceRef = useRef(staleCheckNonce);
      const prevMediaRevRef = useRef(null);
      const pendingStaleSyncRef = useRef(false);
      const latestMediaRevRef = useRef(plan?.data?.mediaRevision);
      latestMediaRevRef.current = plan?.data?.mediaRevision;
      const latchedRevRef = useRef(null);
      const questionRef = useRef(question);
      questionRef.current = question;

      const planRevocationError = plan?.error && ([401, 403, 404].includes(plan.error.status) ||
        Boolean(v2Revocation(plan.error.code)) || ['READ_ONLY', 'CONTACT_RESTRICTED'].includes(plan.error.code)) ? plan.error : null;
      const planReady = !plan || (!planRevocationError && Boolean(plan.data || plan.error));

      const live = () => !scopeRef.current?.signal.aborted;
      const voiceBlocked = Boolean(running || recognizing || locked || gone || planRevocationError ||
        card?.readOnly || card?.canEdit === false || card?.contactRestricted);

      useLayoutEffect(() => {
        const resetVoice = () => {
          if (!v2Token && voice.busy) {
            voice.cancel();
            setNotice({ error: true, text: '登录状态已变更，语音输入已取消。' });
          }
        };
        v2SessionListeners.add(resetVoice);
        return () => {
          v2SessionListeners.delete(resetVoice);
          voice.cancel();
        };
      }, [cid, coachMode, employeeId, resetNonce, hydratedConv?.nonce, voiceBlocked]);

      function cancelOcr() {
        ocrRef.current?.abort();
        ocrRef.current = null;
        setRecognizing(false);
      }

      function clearTempShots() {
        cancelOcr();
        setTempShots([]);
        setPreviewId(null);
      }

      useLayoutEffect(() => {
        if (unlinked || tempShots.length || recognizing) clearTempShots();
        if (!unlinked) return;
        const reset = () => {
          if (!v2Token && !revokedRef.current) clearAndRevoke('MOBILE_LOGOUT', v2Messages.MOBILE_LOGOUT, 'session');
        };
        v2SessionListeners.add(reset);
        return () => {
          v2SessionListeners.delete(reset);
          ocrRef.current?.abort();
          ocrRef.current = null;
        };
      }, [cid, coachMode, employeeId, resetNonce, hydratedConv?.nonce]);

      async function uploadTempShots(files) {
        if (!unlinked || !files.length || ocrRef.current || streamRef.current || running || locked ||
            gone || !live() || revokedRef.current) return;
        if (voice.busy) return setNotice({ error: true, text: '请先结束语音输入。' });
        const ctrl = new AbortController();
        ocrRef.current = ctrl;
        setNotice(null);
        setRecognizing(true);
        try {
          const warning = await recognizeCoachScreenshots(files, tempShots.length, v2Request,
            { signal: ctrl.signal, expectedEmployee: employeeId }, shot => setTempShots(list => [...list, shot]));
          if (!ctrl.signal.aborted && warning) setNotice({ error: true, text: warning });
        } catch (error) {
          if (ctrl.signal.aborted || !live()) return;
          if (v2Revocation(error.code) || [401, 403].includes(error.status) || coachRevokeClearCodes.has(error.code)) {
            clearAndRevoke(error.code, error.message, 'session');
          } else setNotice({ error: true, text: error.message || '截图识别失败，请重试。' });
        } finally {
          if (ocrRef.current === ctrl) {
            ocrRef.current = null;
            setRecognizing(false);
          }
        }
      }

      function toggleVoice() {
        if (voiceBlocked || ocrRef.current || streamRef.current || !live() || revokedRef.current) return;
        if (voice.busy) return void voice.stop();
        const session = v2SessionGeneration;
        setNotice(null);
        voice.start({
          isCurrent: () => live() && !revokedRef.current && !streamRef.current && session === v2SessionGeneration,
          onState: setVoiceState,
          transcribe: (body, signal) => v2Request(coachVoicePath, {
            method: 'POST', body, signal, timeoutMs: 35000, expectedEmployee: employeeId,
          }),
          onText(text) {
            const next = appendVoiceText(questionRef.current, text, coachChatLimits.question);
            setQuestion(next.value);
            if (next.truncated) setNotice({ error: true, text: '提问已达字数上限，部分语音未填入。' });
            inputRef.current?.focus?.();
          },
          onError(error, message) {
            const code = error?.code;
            if (v2Revocation(code) || [401, 403].includes(error?.status) || coachRevokeClearCodes.has(code)) {
              clearAndRevoke(code, v2Messages[code], v2Revocation(code) || 'session');
            } else setNotice({ error: true, text: message });
          },
        });
      }

      function clearAndRevoke(code, message, kind) {
        clearTempShots();
        voice.cancel();
        if (kind === 'session' && officeSalesFrame && v2Revocation(code) === 'session') {
          officeSalesFrame.stop(true);
          return;
        }
        streamRef.current?.abort();
        streamRef.current = null;
        sugCtrlRef.current?.abort();
        sugCtrlRef.current = null;
        staleSyncCtrlRef.current?.abort();
        staleSyncCtrlRef.current = null;
        pendingStaleSyncRef.current = false;
        if (revokedRef.current) return;
        revokedRef.current = true;
        generationRef.current += 1;
        setRunning(false);
        setMessages([]);
        setConversationId('');
        setSuggestions([]);
        setQuestion('');
        setPasted('');
        setPasteOpen(false);
        setAttachOpen(false);
        setNotice(null);
        setBatches?.([]);
        setContextBatches?.([]);
        onConversationChange?.('');
        onRevoked?.(code);
        if (kind === 'customer') setGone(true);
        else setLocked(message || '当前会话或权限已变更，暂不可使用 AI 军师。');
      }

      // 按服务端 GET /coach/conversations/:id 的逐条 stale 判断更新失效态；
      // 服务端暂时查不到或网络失败时保持既有 stale 状态不变（既不误放行已知失效，也不误锁正常草稿）。
      async function syncConversationStale(targetConvId) {
        if (!cid || !targetConvId || !live() || revokedRef.current || locked || gone) return;
        const reqGen = generationRef.current;
        staleSyncCtrlRef.current?.abort();
        const ctrl = new AbortController();
        staleSyncCtrlRef.current = ctrl;
        try {
          const res = await v2Request('/coach/conversations/' + encodeURIComponent(targetConvId), { signal: ctrl.signal });
          if (ctrl.signal.aborted || !live() || revokedRef.current || reqGen !== generationRef.current) return;
          if (!res || res.conversationId !== targetConvId || (res.customerId || null) !== cid || !Array.isArray(res.messages)) return;
          const staleById = new Map();
          for (const item of res.messages) {
            if (item && item.role === 'assistant' && item.messageId != null) {
              staleById.set(String(item.messageId), item.stale === true);
            }
          }
          if (!staleById.size) return;
          setMessages(list => {
            let changed = false;
            const next = list.map(msg => {
              if (msg.role !== 'assistant' || msg.status !== 'done') return msg;
              const key = msg.messageId ? String(msg.messageId) : '';
              if (!key || !staleById.has(key)) return msg;
              const serverStale = staleById.get(key);
              if (Boolean(msg.stale) === serverStale) return msg;
              changed = true;
              return { ...msg, stale: serverStale };
            });
            return changed ? next : list;
          });
        } catch (failure) {
          if (ctrl.signal.aborted || !live() || revokedRef.current) return;
          const code = failure?.code;
          if (v2Revocation(code) === 'customer') clearAndRevoke(code, failure.message, 'customer');
          else if (v2Revocation(code) === 'session' || coachRevokeClearCodes.has(code)) clearAndRevoke(code, failure.message, 'session');
          // 其余临时不可达错误静默保留现有每条消息的 stale 状态
        } finally {
          if (staleSyncCtrlRef.current === ctrl) staleSyncCtrlRef.current = null;
        }
      }

      // 切客户/卸载时中止全部在途请求，重置会话状态
      useEffect(() => {
        const controller = new AbortController();
        scopeRef.current = controller;
        revokedRef.current = false;
        generationRef.current += 1;
        streamRef.current = null;
        lastSeedIdRef.current = null;
        prevMediaRevRef.current = null;
        pendingStaleSyncRef.current = false;
        setMessages([]);
        setConversationId('');
        setQuestion('');
        setPasted('');
        setPasteOpen(false);
        setAttachOpen(false);
        setSuggestions([]);
        setRunning(false);
        setNotice(null);
        setLocked('');
        setGone(false);
        setShowJumpBottom(false);
        stickBottomRef.current = true;
        onConversationChange?.('');
        return () => {
          controller.abort();
          streamRef.current?.abort();
          streamRef.current = null;
          sugCtrlRef.current?.abort();
          sugCtrlRef.current = null;
          staleSyncCtrlRef.current?.abort();
          staleSyncCtrlRef.current = null;
        };
      }, [cid, coachMode, employeeId]);

      // 失权/勿扰错误优先阻断并立即清掉内容
      useEffect(() => {
        if (!planRevocationError) return;
        const code = planRevocationError.code;
        if (v2Revocation(code) === 'customer' || planRevocationError.status === 404) {
          clearAndRevoke(code || 'CUSTOMER_ACCESS_REVOKED', planRevocationError.message, 'customer');
        } else {
          clearAndRevoke(code || 'READ_ONLY', planRevocationError.message, 'session');
        }
      }, [planRevocationError]);

      // P1-07: 流进行中首个到达的 mediaRevision 锁存为本轮答案基线，绝不被后续更新覆写
      useEffect(() => {
        if (!cid || plan?.data?.mediaRevision == null) return;
        if (streamRef.current && latchedRevRef.current == null) {
          latchedRevRef.current = plan.data.mediaRevision;
        }
        const rev = plan.data.mediaRevision;
        setMessages(list => {
          let changed = false;
          const next = list.map(msg => {
            if (msg.role === 'assistant' && !msg.fromHistory && msg.mediaRevision == null) {
              changed = true;
              return { ...msg, mediaRevision: rev };
            }
            return msg;
          });
          return changed ? next : list;
        });
      }, [cid, plan?.data?.mediaRevision]);

      // 客户材料变化或证据撤回时，向服务端复核当前会话各消息的 stale 状态（不盲锁全部草稿）
      useEffect(() => {
        const rev = plan?.data?.mediaRevision;
        const revChanged = rev != null && prevMediaRevRef.current != null && prevMediaRevRef.current !== rev;
        if (rev != null) prevMediaRevRef.current = rev;
        const nonceChanged = staleCheckNonce !== lastStaleNonceRef.current;
        lastStaleNonceRef.current = staleCheckNonce;
        if (!cid || locked || gone || planRevocationError) return;
        if (revChanged || nonceChanged) {
          if (running) {
            pendingStaleSyncRef.current = true;
          } else if (conversationId) {
            pendingStaleSyncRef.current = false;
            void syncConversationStale(conversationId);
          }
        } else if (!running && pendingStaleSyncRef.current && conversationId) {
          pendingStaleSyncRef.current = false;
          void syncConversationStale(conversationId);
        }
      }, [cid, plan?.data?.mediaRevision, staleCheckNonce, conversationId, running, locked, gone, planRevocationError]);

      // 生成中时画像栏的「还不知道」暂不可点
      useEffect(() => {
        onRunningChange?.(running);
        return () => onRunningChange?.(false);
      }, [running]);

      // 拉取推荐问题（按当前客户或通用知识）
      useEffect(() => {
        if (unlinked || locked || gone || planRevocationError) {
          setSuggestions([]);
          return;
        }
        const ctrl = new AbortController();
        sugCtrlRef.current?.abort();
        sugCtrlRef.current = ctrl;
        const expectedCid = cid;
        const url = expectedCid ? '/coach/suggestions?customerId=' + encodeURIComponent(expectedCid) : '/coach/suggestions';
        v2Request(url, { signal: ctrl.signal })
          .then(res => {
            if (ctrl.signal.aborted || !live() || revokedRef.current) return;
            const list = (Array.isArray(res?.items) ? res.items : [])
              .filter(item => item && typeof item.id === 'string' && typeof item.question === 'string' && item.question.trim())
              .slice(0, 5)
              .map(item => ({ id: item.id, label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : item.question.trim(), question: item.question.trim() }));
            setSuggestions(list);
          })
          .catch(failure => {
            if (ctrl.signal.aborted || !live() || revokedRef.current) return;
            const code = failure?.code;
            if (v2Revocation(code) === 'customer') clearAndRevoke(code, failure.message, 'customer');
            else if (v2Revocation(code) === 'session' || coachRevokeClearCodes.has(code)) clearAndRevoke(code, failure.message, 'session');
            else setSuggestions([]);
          });
        return () => { ctrl.abort(); if (sugCtrlRef.current === ctrl) sugCtrlRef.current = null; };
      }, [cid, unlinked, locked, gone, planRevocationError]);

      // 从历史对话恢复会话
      useEffect(() => {
        if (!hydratedConv?.nonce || hydratedConv.nonce === lastHydrateNonceRef.current) return;
        const conv = hydratedConv.conv;
        if (!conv || (conv.customerId || null) !== cid || (!cid && coachReplyHistory(conv) !== unlinked)) return;
        lastHydrateNonceRef.current = hydratedConv.nonce;
        streamRef.current?.abort();
        streamRef.current = null;
        staleSyncCtrlRef.current?.abort();
        staleSyncCtrlRef.current = null;
        pendingStaleSyncRef.current = false;
        generationRef.current += 1;
        setRunning(false);
        setConversationId(conv.conversationId || '');
        setMessages(coachHistoryToMessages(conv.messages));
        setQuestion('');
        setPasted('');
        setPasteOpen(false);
        setAttachOpen(false);
        setNotice(null);
        setBatches?.([]);
        setContextBatches?.([]);
        stickBottomRef.current = true;
        setShowJumpBottom(false);
        onConversationChange?.(conv.conversationId || '');
      }, [hydratedConv?.nonce, cid]);

      // 新对话重置
      useEffect(() => {
        if (resetNonce === lastResetNonceRef.current) return;
        lastResetNonceRef.current = resetNonce;
        streamRef.current?.abort();
        streamRef.current = null;
        staleSyncCtrlRef.current?.abort();
        staleSyncCtrlRef.current = null;
        pendingStaleSyncRef.current = false;
        generationRef.current += 1;
        setRunning(false);
        setConversationId('');
        setMessages([]);
        setQuestion('');
        setPasted('');
        setPasteOpen(false);
        setAttachOpen(false);
        setNotice(null);
        setBatches?.([]);
        setContextBatches?.([]);
        stickBottomRef.current = true;
        setShowJumpBottom(false);
        onConversationChange?.('');
        inputRef.current?.focus?.();
      }, [resetNonce]);

      // 点击外部或按 Esc 关闭附件菜单
      useEffect(() => {
        if (!attachOpen || typeof document === 'undefined') return;
        const onDown = event => {
          if (attachWrapRef.current && !attachWrapRef.current.contains?.(event.target)) setAttachOpen(false);
        };
        const onKey = event => { if (event.key === 'Escape') setAttachOpen(false); };
        document.addEventListener?.('mousedown', onDown);
        document.addEventListener?.('keydown', onKey);
        return () => {
          document.removeEventListener?.('mousedown', onDown);
          document.removeEventListener?.('keydown', onKey);
        };
      }, [attachOpen]);

      // 仅在销售处于底部附近时自动滚动到底，往上翻看时不抢滚动
      useEffect(() => {
        const el = scrollRef.current;
        if (el && stickBottomRef.current) el.scrollTop = el.scrollHeight;
      }, [messages]);

      // 多行输入自适应高度（清空后恢复初始高度）
      useEffect(() => {
        const el = inputRef.current;
        if (!el || !el.style || typeof el.scrollHeight !== 'number') return;
        el.style.height = 'auto';
        if (question) el.style.height = Math.min(el.scrollHeight, 168) + 'px';
      }, [question]);

      async function sendTurn({ overrideQuestion = null, suggestionId = '', retryMsg = null } = {}) {
        if (voice.busy || ocrRef.current || revokedRef.current || running || streamRef.current || locked || gone || planRevocationError || !live()) return;
        let json;
        let reqGen;
        const isMismatchRetry = Boolean(retryMsg && retryMsg.error?.code === 'COACH_CONVERSATION_MISMATCH');
        if (retryMsg) {
          json = coachChatRetryRequest(retryMsg);
          if (!json) return;
          reqGen = isMismatchRetry
            ? generationRef.current
            : (Number.isSafeInteger(json.generation) ? json.generation : generationRef.current);
          if (isMismatchRetry) json = { ...json, generation: reqGen };
        } else {
          reqGen = generationRef.current;
          const includeAttachments = overrideQuestion === null || Boolean(suggestionId);
          try {
            json = coachChatBuildRequest({
              customerId: cid,
              conversationId,
              question: overrideQuestion !== null ? overrideQuestion : question,
              pastedText: includeAttachments ? (merged?.text ?? pasted) : '',
              batchIds: includeAttachments && cid ? batches.map(b => b.batchId) : [],
              contextBatchIds: includeAttachments && cid ? contextBatches : [],
              suggestionId,
              generation: reqGen,
            });
            if (unlinked) json.mode = 'reply';
          } catch (validationError) {
            setNotice({ error: true, text: validationError.message });
            return;
          }
        }

        const controller = new AbortController();
        const leave = () => controller.abort();
        scopeRef.current?.signal.addEventListener('abort', leave, { once: true });
        streamRef.current = controller;
        setRunning(true);
        setNotice(null);
        setAttachOpen(false);
        stickBottomRef.current = true;
        setShowJumpBottom(false);

        latchedRevRef.current = cid ? (latestMediaRevRef.current ?? null) : null;
        let assistantState = coachChatCreateTurn({
          requestJson: json,
          customerId: cid,
          generation: reqGen,
          mediaRevision: latchedRevRef.current,
        });
        // 重试只消费原轮所带的截图，保留失败后新加的材料。编号只在本地使用。
        if (unlinked && json.pastedText) {
          assistantState.tempShotIds = retryMsg ? retryMsg.tempShotIds : tempShots.map(shot => shot.id);
        }
        const withLiveRev = next => {
          if (!cid || !next || next.mediaRevision != null) return next;
          const latched = latchedRevRef.current ?? latestMediaRevRef.current;
          if (latched != null) {
            latchedRevRef.current = latched;
            return { ...next, mediaRevision: latched };
          }
          return next;
        };

        if (retryMsg && !isMismatchRetry) {
          const targetId = retryMsg.id;
          setMessages(list => list.map(m => m.id === targetId ? assistantState : m));
        } else {
          const userMsg = {
            id: 'u:' + json.requestId,
            role: 'user',
            text: json.question || '',
            attachments: {
              pastedChars: json.pastedText ? v2Length(json.pastedText) : 0,
              screenshotCount: (json.batchIds?.length || 0) + (json.contextBatchIds?.length || 0),
            },
            at: new Date().toISOString(),
          };
          setMessages(list => {
            const base = isMismatchRetry
              ? list.filter(m => m.id !== retryMsg.id && m.id !== 'u:' + retryMsg.requestId)
              : list;
            return [...base, userMsg, assistantState];
          });
          if (!retryMsg && (overrideQuestion === null || Boolean(suggestionId))) {
            if (overrideQuestion === null) setQuestion('');
            setPasted('');
            setPasteOpen(false);
            setBatches?.([]);
            setContextBatches?.([]);
          }
        }

        const isCurrent = () => live() && reqGen === generationRef.current;
        const publish = () => {
          if (!isCurrent()) return;
          const snap = assistantState;
          setMessages(list => list.map(m => m.id === snap.id ? snap : m));
        };

        const feed = v2SseParser(item => {
          if (!isCurrent()) { controller.abort(); return; }
          assistantState = withLiveRev(coachChatReduce(assistantState, item));
          if (assistantState.status === 'error' && v2Revocation(assistantState.error?.code)) controller.abort();
          publish();
        });

        try {
          await v2Stream('/coach/chat', { json, signal: controller.signal, onChunk: feed });
          if (assistantState.status === 'streaming') {
            assistantState = coachFail(assistantState, 'STREAM_INCOMPLETE');
          }
        } catch (failure) {
          if (assistantState.status === 'streaming') {
            assistantState = {
              ...assistantState,
              status: 'error',
              stage: '',
              error: { code: failure.code, message: failure.code === 'PAGE_LEFT' ? '已停止生成。' : failure.message },
            };
          }
        } finally {
          scopeRef.current?.signal.removeEventListener('abort', leave);
          if (streamRef.current === controller) streamRef.current = null;
        }

        if (!isCurrent()) return;
        assistantState = withLiveRev(assistantState);
        setRunning(false);
        const code = assistantState.error?.code;

        // 仅在轮次完整结束（done）时落库会话编号；未完成轮次服务端已清理，绝不把临时 conversationId 带入下一问
        if (assistantState.status === 'done') {
          if (assistantState.tempShotIds?.length) {
            setTempShots(list => list.filter(shot => !assistantState.tempShotIds.includes(shot.id)));
          }
          const hadPriorConv = Boolean(conversationId);
          if (assistantState.conversationId) {
            setConversationId(assistantState.conversationId);
            onConversationChange?.(assistantState.conversationId);
          }
          publish();
          if (cid && hadPriorConv && assistantState.invalidatedReason && assistantState.conversationId) {
            void syncConversationStale(assistantState.conversationId);
          }
          return;
        }

        if (code === 'BATCH_NOT_CONFIRMED' || code === 'EVIDENCE_REVOKED') {
          setBatches?.([]);
          setContextBatches?.([]);
          if (code === 'EVIDENCE_REVOKED' && conversationId) {
            void syncConversationStale(conversationId);
          }
        }
        if (v2Revocation(code) === 'customer') {
          clearAndRevoke(code, assistantState.error?.message, 'customer');
          return;
        }
        const sessionRevoked = v2Revocation(code) === 'session' || coachRevokeClearCodes.has(code);
        if (sessionRevoked) {
          clearAndRevoke(code, assistantState.error?.message, 'session');
          return;
        }
        if (coachLockCodes.has(code)) {
          setLocked(assistantState.error?.message || '当前暂不可使用 AI 军师。');
          return;
        }
        if (code === 'COACH_CONVERSATION_MISMATCH') {
          // 对话确实不能继续时清空 conversationId，并在画面插入明显分隔提示，避免误以为军师记得前文
          setConversationId('');
          onConversationChange?.('');
          const snap = assistantState;
          setMessages(list => {
            const updated = list.map(m => m.id === snap.id ? snap : m);
            const hasPriorDone = updated.some(m => m.role === 'assistant' && m.status === 'done');
            const alreadyDivided = updated.at(-1)?.role === 'divider';
            if (!hasPriorDone || alreadyDivided) return updated;
            return [...updated, {
              id: 'div:' + snap.requestId,
              role: 'divider',
              text: '以上对话已无法继续，接下来将开启新对话（不再沿用前文）',
            }];
          });
          return;
        }
        publish();
      }

      // 从客户档案带问题跳转过来（coachSeed）
      useEffect(() => {
        if (!seedTrigger?.id || seedTrigger.id === lastSeedIdRef.current || !planReady || locked || gone || planRevocationError) return;
        if (running || streamRef.current) { onSeedUsed?.(); return; }
        lastSeedIdRef.current = seedTrigger.id;
        onSeedUsed?.();
        const nextQ = String(seedTrigger.question || '').trim();
        if (nextQ) void sendTurn({ overrideQuestion: nextQ });
      }, [seedTrigger?.id, planReady, locked, gone]);

      function handlePaste(event) {
        if (event.defaultPrevented || locked || gone || running) return;
        const files = coachExtractPastedImages(event.clipboardData);
        if (!files.length) return;
        event.preventDefault();
        if (unlinked) return void uploadTempShots(files);
        if (!cid) {
          setNotice({ error: true, text: '请切到聊单回复助手，可直接粘贴聊天截图。' });
          return;
        }
        if (!canShot || typeof onPasteImages !== 'function') {
          setNotice({ error: true, text: '当前客户暂不支持上传聊天截图，可改为粘贴聊天文本。' });
          return;
        }
        setNotice(null);
        onPasteImages(files);
      }

      useEffect(() => {
        if (!unlinked || typeof window === 'undefined') return;
        const paste = event => {
          if (event.target?.closest?.('input, textarea, [contenteditable], dialog, [role="dialog"]')) return;
          if (event.target === globalThis.document?.body || event.target?.closest?.('.cx-shell')) handlePaste(event);
        };
        window.addEventListener?.('paste', paste);
        return () => window.removeEventListener?.('paste', paste);
      }, [unlinked, tempShots, running, locked, gone]);

      if (gone) {
        return h('div', { className: 'cx-body' },
          h('div', { className: 'cx-stream' },
            h('div', { className: 'cx-stream-inner' },
              h('section', { className: 'cx-state-card', 'data-tone': 'warn', role: 'alert' },
                h('strong', null, '无法继续提问'),
                h('p', null, '这位客户已不在你名下，或已转交给别人。请刷新客户列表。')))));
      }

      const customerName = card ? visTitle(card) : '';
      const qLen = v2Length(question);
      const pLen = v2Length(pasted);
      const overLimit = qLen > coachChatLimits.question || (!unlinked && pLen > coachChatLimits.pasted);
      const hasInput = Boolean(question.trim() || pasted.trim() || (unlinked && tempShots.length) || (cid && (batches.length > 0 || contextBatches.length > 0)));
      const disabled = running || Boolean(locked) || Boolean(planRevocationError);
      const hasMessages = messages.length > 0;
      const asked = new Set(messages.filter(m => m.role === 'user').map(m => m.text));
      // 服务端为旧版混排场景与产品问题，新版按专区分流。
      const blankProfile = Boolean(cid && facts?.groups && !profilePartitionGroups(facts.groups).groups.length);
      const profileAsks = cid ? coachProfileQuestions(facts) : [];
      const scoped = suggestions.filter(item => ['catalog', 'compare', 'policy'].includes(item.id) === !cid);
      const choices = unlinked ? coachReplyStarters : !cid ? [...scoped, { id: 'delivery', local: true, label: '交付流程与边界', question: '各课程如何交付？哪些服务不在交付范围内？' }]
        : blankProfile || suggestions.some(item => item.id === 'catalog') ? [...scoped, ...profileAsks.slice(0, 1)]
        : [...profileAsks.slice(0, 2), ...scoped];
      const askList = choices.filter(item => !asked.has(item.question)).slice(0, 4);
      const suggestionNode = h(CoachSuggestions, {
        items: askList,
        compact: hasMessages,
        disabled: disabled || recognizing || Boolean(voiceState),
        onPick: item => void sendTurn({ overrideQuestion: item.question, suggestionId: item.local ? '' : item.id }),
      });
      const uploadButton = style => visButton('上传聊天截图', () => tempPicker.current?.click(), style, 'photo', {
        disabled: disabled || recognizing || Boolean(voiceState) || tempShots.length >= coachMaxTempScreenshots,
      });
      const lastAssistantId = [...messages].reverse().find(m => m.role === 'assistant')?.id || '';

      return h('div', { className: 'cx-body', onPaste: handlePaste },
        h('div', {
          ref: scrollRef,
          className: 'cx-stream',
          role: 'log',
          'aria-live': 'polite',
          'aria-relevant': 'additions text',
          'aria-label': '军师对话记录',
          onScroll: e => {
            const el = e.currentTarget;
            const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
            stickBottomRef.current = nearBottom;
            setShowJumpBottom(!nearBottom && messages.length > 0);
          },
        },
        h('div', { className: 'cx-stream-inner' },
          transitionNote && h('div', { className: 'cx-transition', role: 'status' },
            visIcon('info-circle', 13), h('span', null, transitionNote)),
          locked && h('section', { className: 'cx-state-card', 'data-tone': 'warn', role: 'alert' },
            h('strong', null, '暂不可使用 AI 军师'),
            h('p', null, locked)),
          !locked && !hasMessages && h('div', { className: 'cx-empty' },
            h('div', null,
              h('h2', null, cid ? '和军师聊聊「' + customerName + '」' : unlinked ? '直接上传聊天截图，或输入对话帮你出话术' : '想核对哪项业务？'),
              h('p', null, cid
                ? blankProfile
                  ? '他还没有画像。军师会按知识库回答，并给出可参考的话术。'
                  : '已带上他的画像和沟通记录，直接问就行。'
                : unlinked ? '支持 Ctrl+V 粘贴图片，每轮最多 4 张。识别后可预览，确认发送再分析。' : '查官方口径、适用条件和原文出处。')),
            unlinked && recentSlot,
            suggestionNode),
          ...messages.map(msg => msg.role === 'divider'
            ? h('div', { key: msg.id, className: 'cx-divider', role: 'status' }, h('span', null, msg.text))
            : msg.role === 'user'
              ? h(CoachUserBubble, { key: msg.id, message: msg })
              : h(CoachAssistantBubble, {
                key: msg.id,
                message: msg,
                isLatest: msg.id === lastAssistantId,
                liveMediaRevision: plan?.data?.mediaRevision,
                customerId: cid,
                locked: Boolean(locked),
                running,
                planData: plan?.data,
                onStop: () => streamRef.current?.abort(),
                onRetry: target => void sendTurn({ retryMsg: target }),
                onAnotherDraft: () => void sendTurn({ overrideQuestion: '请换一个角度，重新写一条更自然的回复草稿。' }),
                onCreatePlan,
                onLocate: cid ? onLocate : null,
                onViewPlan: cid ? () => onOpenCustomer?.(cid) : null,
              })))),

        showJumpBottom && h('button', {
          type: 'button',
          className: 'cx-jump-bottom',
          onClick: () => {
            stickBottomRef.current = true;
            setShowJumpBottom(false);
            if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
          },
        }, visIcon('chevron-down', 13), '回到底部'),

        !locked && h('div', { className: 'cx-dock' },
          h('div', { className: 'cx-dock-inner' },
            h('div', { className: 'cx-shot-slot' }, screenshotSlot),
            hasMessages && suggestionNode,
            unlinked && h('input', {
              type: 'file', hidden: true, multiple: true, ref: tempPicker, accept: 'image/png,image/jpeg,image/webp',
              onChange: e => {
                const files = Array.from(e.target.files || []);
                e.target.value = '';
                void uploadTempShots(files);
              },
            }),
            recognizing && h('div', { className: 'cx-ocr-progress', role: 'status' }, '正在识别聊天截图…',
              visButton('取消识别', cancelOcr, 'txt')),
            unlinked && preview && h('div', { className: 'cx-paste-panel cx-temp-preview' }, preview.text),
            merged?.truncated && caption('截图和聊天文本合计超过 6,000 字，仅发送前 6,000 字。', { role: 'status' }),
            pasteOpen && h('div', { className: 'cx-paste-panel' },
              h('div', { className: 'line' },
                h('strong', { className: 'row' }, visIcon('file-description', 14), cid || unlinked ? '粘贴聊天文本' : '粘贴参考文本'),
                h('div', { className: 'row' },
                  h('small', { className: pLen > coachChatLimits.pasted ? 'red' : undefined }, pLen + '/' + coachChatLimits.pasted + ' 字'),
                  pasted && visButton('清空', () => setPasted(''), 'txt'),
                  visButton('收起', () => setPasteOpen(false), 'txt'))),
              h('textarea', {
                rows: 4,
                value: pasted,
                disabled,
                'aria-label': cid || unlinked ? '粘贴聊天文本' : '粘贴参考文本',
                placeholder: cid ? '粘贴尚未录入工作台的聊天记录作为本轮参考…' : '粘贴需要参考的对话或文字材料…',
                onChange: e => setPasted(e.target.value),
              })),
            notice && caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
            h('form', {
              className: 'cx-composer',
              'aria-label': '向 AI 军师提问',
              noValidate: true,
              onSubmit: e => { e.preventDefault(); void sendTurn(); },
            },
            (pasted.trim() || unlinked && tempShots.length > 0 || cid && (contextBatches.length > 0 || batches.length > 0)) && h('div', { className: 'cx-composer-top' },
              unlinked && tempShots.map((shot, index) => h('span', { className: 'cx-att-chip', key: shot.id },
                h('button', { type: 'button', 'aria-expanded': previewId === shot.id,
                  onClick: () => setPreviewId(previewId === shot.id ? null : shot.id) },
                '临时截图（' + shot.messageCount + ' 条对话）'),
                h('button', { type: 'button', 'aria-label': '移除临时截图 ' + (index + 1), disabled: disabled || recognizing,
                  onClick: () => setTempShots(list => list.filter(item => item.id !== shot.id)) }, '×'))),
              cid && contextBatches.length > 0 && h('span', { className: 'cx-att-chip' },
                visIcon('photo', 12),
                '复用截图 ' + contextBatches.length + ' 批',
                h('button', { type: 'button', 'aria-label': '移除历史截图', disabled, onClick: () => setContextBatches?.([]) }, '×')),
              cid && batches.map((batch, idx) => h('span', { key: batch.batchId, className: 'cx-att-chip' },
                visIcon('photo', 12),
                '截图 ' + batch.count + ' 条',
                h('button', { type: 'button', 'aria-label': '移除这批截图', disabled, onClick: () => setBatches?.(list => list.filter((_, at) => at !== idx)) }, '×'))),
              pasted.trim() && h('span', { className: 'cx-att-chip' },
                h('button', { type: 'button', onClick: () => setPasteOpen(true) }, (cid || unlinked ? '聊天文本 ' : '参考文本 ') + pLen + ' 字'),
                h('button', { type: 'button', 'aria-label': '移除粘贴文本', disabled, onClick: () => setPasted('') }, '×'))),
            h('textarea', {
              ref: inputRef,
              className: 'cx-input',
              rows: 2,
              value: question,
              disabled,
              'aria-label': cid ? '向军师提问关于 ' + customerName : '向军师提问',
              placeholder: cid
                ? canShot ? '问问怎么回复或推进…（Enter 发送，可直接粘贴截图）' : '问问怎么回复或推进…'
                : unlinked ? '输入对话或粘贴截图，问问怎么回复…' : '输入产品、报价、交付或合规制度问题…',
              onChange: e => setQuestion(e.target.value),
              onCompositionStart: () => { composingRef.current = true; },
              onCompositionEnd: () => { composingRef.current = false; },
              onKeyDown: e => {
                if (coachIsEnterSend(e, composingRef.current)) {
                  e.preventDefault();
                  if (hasInput && !disabled) void sendTurn();
                }
              },
              onPaste: handlePaste,
            }),
            h('div', { className: 'cx-composer-foot' },
              cid && h(CoachCustomerChip, { name: customerName, onSwap: onOpenPicker, onRemove: onRemoveCustomer }),
              unlinked && uploadButton('cx-attach-btn'),
              !cid ? visButton(unlinked ? '粘贴聊天文本' : '粘贴参考文本', () => setPasteOpen(true), 'cx-attach-btn', 'file-description', { disabled })
              : h('div', { className: 'cx-attach-wrap', ref: attachWrapRef },
                h('button', {
                  type: 'button',
                  className: 'cx-attach-btn',
                  disabled,
                  'aria-haspopup': 'menu',
                  'aria-expanded': attachOpen,
                  onClick: () => setAttachOpen(cur => !cur),
                }, visIcon('paperclip', 14), '附件'),
                attachOpen && h('div', { className: 'cx-attach-menu', role: 'menu', 'aria-label': '添加材料' },
                  h('button', {
                    type: 'button',
                    role: 'menuitem',
                    className: 'cx-attach-item',
                    disabled: disabled || !cid || !canShot || typeof onAttachScreenshot !== 'function',
                    onClick: () => { setAttachOpen(false); onAttachScreenshot?.(); },
                  }, visIcon('photo', 14), h('span', null, '上传聊天截图'),
                    !canShot && h('small', null, '当前不可用')),
                  h('button', {
                    type: 'button',
                    role: 'menuitem',
                    className: 'cx-attach-item',
                    disabled,
                    onClick: () => { setAttachOpen(false); setPasteOpen(true); },
                  }, visIcon('file-description', 14), h('span', null, '粘贴聊天文本')))),
              unlinked && typeof onOpenPicker === 'function' && visButton('关联已有客户', onOpenPicker, 'cx-attach-btn', 'user', { disabled }),
              h('div', { className: 'cx-send-area' },
                qLen > 1500 && h('small', { className: qLen > coachChatLimits.question ? 'red' : 'quiet' }, qLen + '/' + coachChatLimits.question),
                voiceState && h('span', { className: 'cx-voice-status', role: 'status' }, voiceState.label),
                voiceState && visButton('取消', voice.cancel, 'txt cx-voice-cancel'),
                visButton(null, toggleVoice, 'cx-voice-btn', voiceState?.phase === 'recording' ? 'player-stop' : 'microphone', {
                  'aria-label': voiceState?.phase === 'recording' ? '停止录音' : '语音输入',
                  title: voiceState?.phase === 'recording' ? '停止并识别' : '语音输入，识别后可编辑',
                  'data-phase': voiceState?.phase,
                  disabled: voiceBlocked || Boolean(voiceState && voiceState.phase !== 'recording'),
                }),
                running
                  ? visButton('停止', () => streamRef.current?.abort(), 'cx-send-btn', 'player-stop')
                  : visButton('发送', undefined, 'primary cx-send-btn', null, {
                    type: 'submit',
                    disabled: disabled || recognizing || Boolean(voiceState) || !hasInput || overLimit,
                    title: 'Enter 发送，Shift+Enter 换行',
                  })))),
            h('small', { className: 'cx-foot-hint' }, visIcon('lock', 12),
              cid ? '未核价草稿不可复制或发送 · 不会自动回复客户' : unlinked ? '临时截图仅用于本次分析，不写入客户档案 · 未核价草稿不可复制或发送' : '仅查知识库，不读取客户资料'))));
    }
