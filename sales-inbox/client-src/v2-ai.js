
    // —— 电脑端调用 V2 业务接口（/sales/m-api）——
    // 先用电脑端登录换一张短期销售令牌（POST team-api/pc-mobile-session），再带 Bearer 调与手机端相同的接口，
    // 权限、AI 次数、撤权都由服务端按同一套规则判定。令牌只放在内存里，不写本地存储。
    const v2Base = '/sales/m-api';
    const v2Messages = {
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
    function v2ResetSession() {
      v2SessionGeneration += 1;
      v2Token = null;
      v2TokenRead = null;
    }
    const v2RetryableSessionCodes = new Set(['MOBILE_SESSION_EXPIRED']);
    function v2Session(force = false, expectedGeneration = v2SessionGeneration) {
      if (expectedGeneration !== v2SessionGeneration) {
        return Promise.reject(v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。'));
      }
      if (!force && v2Token && v2Token.expiresAt - Date.now() > 120000) return Promise.resolve(v2Token.token);
      if (force) v2Token = null;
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
        if (!response.ok || typeof data.token !== 'string') throw v2Error(data.code, response.status, data.error);
        const expiresAt = typeof data.expiresAt === 'number' ? data.expiresAt : Date.parse(data.expiresAt);
        v2Token = { token: data.token, expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 30 * 60000 };
        return data.token;
      })().finally(() => {
        if (v2TokenRead?.promise === promise) v2TokenRead = null;
      });
      v2TokenRead = { generation, promise };
      return promise;
    }

    async function v2Fetch(path, init, signal, timeoutMs) {
      const reqGeneration = v2SessionGeneration;
      const assertSameSession = () => {
        if (reqGeneration !== v2SessionGeneration) throw v2Error('MOBILE_LOGOUT', 401, '登录状态已变更，请重新操作。');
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
          if (attempt === 0 && v2RetryableSessionCodes.has(data?.code) && [401, 403].includes(response.status)) {
            if (v2Token?.token === token) v2Token = null;
            continue;
          }
          if (v2Revocation(data?.code) === 'session' && [401, 403].includes(response.status)) {
            if (v2Token?.token === token || reqGeneration === v2SessionGeneration) v2ResetSession();
          }
          throw v2Error(data?.code, response.status, data?.error);
        }
      } catch (error) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', leave);
        if (error.code || error.status) throw error;
        if (controller.signal.reason === 'leave') throw Object.assign(new Error('已停止。'), { code: 'PAGE_LEFT' });
        if (controller.signal.reason === 'timeout') throw Object.assign(new Error('请求超时，请稍后重试。'), { code: 'REQUEST_TIMEOUT' });
        throw Object.assign(new Error('网络连接失败，请检查网络后重试。'), { code: 'NETWORK_ERROR' });
      }
    }

    async function v2Request(path, { method = 'GET', json, body, signal, timeoutMs = 20000 } = {}) {
      const headers = { accept: 'application/json', ...(json !== undefined && { 'content-type': 'application/json' }) };
      const { response, reqGeneration, release } = await v2Fetch(path, { method, headers, body: json !== undefined ? JSON.stringify(json) : body },
        signal, timeoutMs);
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
        if (error?.code || error?.status) throw error;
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

    // Batch 3 ② AI 军师 v2：5 大官方快捷 preset + 出站红线分类
    const coachPresets = [
      ['icebreak', '破冰五问', '了解机构现状'],
      ['pain_call', '挖痛点约电话', '推进电话沟通'],
      ['objection', '嫌贵 / 太远应对', '异议化解'],
      ['group_lock', '团报锁位', '推进定金名额'],
      ['after_call', '通话后巩固留言', '复述需求约下步'],
    ];
    const coachPresetLabel = key => coachPresets.find(([k]) => k === key)?.[1] || key;
    const draftRedlineNames = {
      private_contact: '私下联系',
      private_payment: '私下收款',
      illegal_promise: '违规承诺',
      outcome_promise: '承诺效果',
      ad_absolute: '广告法极限词',
      service_attitude: '服务态度',
    };
    const coachSectionNames = { diagnosis: '诊断', approach: '跟进做法' };
    const coachFail = (state, code, message) => ({ ...state, status: 'error',
      error: { code, message: Object.hasOwn(v2Messages, code) ? v2Messages[code] : message || '生成失败，请重试。' } });
    function coachReduce(state, { event, data }) {
      if (state.status !== 'streaming') return state;
      let payload;
      try { payload = JSON.parse(data); } catch { return coachFail(state, 'AI_OUTPUT_INVALID'); }
      if (!payload || typeof payload !== 'object') return coachFail(state,'AI_OUTPUT_INVALID');
      if (event === 'meta') {
        if (payload.customerId && state.expectedCustomerId && payload.customerId !== state.expectedCustomerId)
          return coachFail(state,'AI_OUTPUT_INVALID');
        return {
          ...state,
          meta: {
            knowledge: Array.isArray(payload.knowledge) ? payload.knowledge : [],
            knowledgeStatus: payload.knowledgeStatus,
            evidenceCoverage: payload.evidenceCoverage,
            ...(payload.missingCalls > 0 && {missingCalls:payload.missingCalls}),
            preset: payload.preset || null,
          },
        };
      }
      if (event === 'section') return Object.hasOwn(coachSectionNames, payload.name) ? { ...state, section: payload.name } : coachFail(state, 'AI_OUTPUT_INVALID');
      if (event === 'delta') return state.section && typeof payload.text === 'string'
        ? { ...state, text: { ...state.text, [state.section]: state.text[state.section] + payload.text } } : coachFail(state, 'AI_OUTPUT_INVALID');
      if (event === 'drafts') {
        return Array.isArray(payload.items) ? {
          ...state,
          drafts: payload.items.filter(item => typeof item?.text === 'string').map(item => ({
            id: String(item.id),
            text: item.text,
            refs: Array.isArray(item.refs) ? item.refs : [],
            redline: Array.isArray(item.redline) ? item.redline : [],
            ...(Object.hasOwn(item, 'priceVerification') && { priceVerification: item.priceVerification }),
          })),
        } : coachFail(state, 'AI_OUTPUT_INVALID');
      }
      if (event === 'done') {
        if (state.expectedCustomerId && !state.text.diagnosis.trim() && !state.text.approach.trim() &&
            !state.drafts.some(d=>d.text.trim())) return coachFail(state,'AI_OUTPUT_INVALID');
        return { ...state, status: 'done' };
      }
      if (event === 'error') return coachFail(state, typeof payload.code === 'string' ? payload.code : 'AI_UPSTREAM_ERROR', payload.message);
      return state;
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

    function KnowledgeRefs({ knowledge, refs }) {
      const byRef = new Map((knowledge || []).map(item => [item.ref, item]));
      const rows = refs.map(ref => byRef.get(ref) && [ref, byRef.get(ref)]).filter(Boolean);
      if (!rows.length) return null;
      return h('ul', { className: 'sales-v2-refs', 'aria-label': '引用知识' }, ...rows.map(([ref, source]) => {
        const url = httpsLink(source.url) || (typeof source.url === 'string' && URL.parse(source.url)?.protocol === 'http:' ? source.url : null);
        const name = source.title || ref;
        return h('li', { key: ref }, url ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, name) : name);
      }));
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

    function DraftCard({ title, badge, text, refs, knowledge, redline, priceBlocked, onCard }) {
      const body = useRef(null);
      const [note, setNote] = useState('');
      const hits = Array.isArray(redline) ? redline : [];
      return h('article', { className: 'sales-soft-card sales-v2-draft' },
        h('div', { className: 'sales-v2-draft-head' },
          h('div', { className: 'sales-actions', style: { gap: '6px' } },
            h('strong', { style: { fontSize: '12.5px' } }, title),
            badge && h('span', { className: 'sales-pill', 'data-tone': 'blue' }, badge),
            h('span', { className: 'sales-label' }, v2Length(text) + ' 字')),
          h('div', { className: 'sales-actions', style: { gap: '6px' } },
            note && h('small', { role: 'status', className: 'sales-label' }, note),
            onCard && !priceBlocked && quietButton('制作配图',{onClick:onCard}),
            priceBlocked
              ? h('span', { className: 'sales-pill', 'data-tone': 'orange' }, '待核价 · 暂停复制')
              : quietButton('复制', { onClick: async () => setNote(await copyDraft(text, body.current)) }))),
        hits.length > 0 && h('div', { className: 'sales-redline-warn', role: 'alert' },
          glyph('shield', 13),
          h('span', null, '发送前请检查措辞：' + hits.map(hit => (hit.level || 'P1') + ' ' + (draftRedlineNames[hit.category] || hit.category)).join('、'))),
        h('p', { ref: body, className: 'sales-v2-text' }, text),
        refs?.length > 0 && h(KnowledgeRefs, { knowledge, refs }));
    }

    // —— Batch 3 ② AI 军师 v2：5 个快捷 preset + 画像/录音自动上下文 + 180 字草稿 + 出站红线提示 ——
    function CoachPanel({ lead, card, plan, onLocate, onProfile, onViewPlan, visible = true, seedTrigger = null, batches = [], setBatches, onAttach, onNextStep, onSeedUsed, onRevoked }) {
      const [preset, setPreset] = useState('');
      const [pasted, setPasted] = useState('');
      const [question, setQuestion] = useState('');
      const [running, setRunning] = useState(false);
      const [answer, setAnswer] = useState(null);
      const [notice, setNotice] = useState(null);
      const [locked, setLocked] = useState('');
      const [gone, setGone] = useState(false);
      const scope = useRef(null);
      const stream = useRef(null);
      const lastSeedId = useRef(null);
      const latestMediaRevRef = useRef(plan?.data?.mediaRevision);
      latestMediaRevRef.current = plan?.data?.mediaRevision;
      const latchedRevRef = useRef(null);
      const planRevocationError = plan?.error && ([401, 403, 404].includes(plan.error.status) ||
        Boolean(v2Revocation(plan.error.code)) || ['READ_ONLY', 'CONTACT_RESTRICTED'].includes(plan.error.code)) ? plan.error : null;
      const [editing,setEditing] = useState(false);
      const box = useRef(null), editor = useRef(null);
      useEffect(() => {
        if (!visible) return;
        const rail = box.current?.closest('.rs');
        if (rail) rail.scrollTop = 0;
      },[visible, running]);
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        setPreset(''); setPasted(''); setQuestion(''); setAnswer(null); setNotice(null); setLocked(''); setGone(false);
        lastSeedId.current = null;
        return () => controller.abort();
      }, [lead.id]);
      const screenshotsAllowed = wecomCustomerId(lead.id);
      const live = () => !scope.current?.signal.aborted;

      async function askCoach(overridePreset = null, overrideQuestion = null) {
        if (running || stream.current || locked || gone || planRevocationError || !live()) return;
        const activePreset = overridePreset !== null ? overridePreset : preset;
        const pastedText = pasted.trim(), ask = (overrideQuestion !== null ? overrideQuestion : question).trim();
        if (v2Length(pastedText) > 6000) return setNotice({ error: true, text: '粘贴的聊天最多 6000 字' });
        if (v2Length(ask) > 300) return setNotice({ error: true, text: '问题最多 300 字' });
        const json = {
          customerId: lead.id,
          batchIds: batches.map(batch => batch.batchId),
          ...(activePreset && { preset: activePreset }),
          ...(pastedText && { pastedText }),
          ...(ask && { question: ask }),
        };
        const controller = new AbortController();
        const leave = () => controller.abort();
        scope.current.signal.addEventListener('abort', leave, { once: true });
        stream.current = controller;
        setEditing(false);
        setRunning(true);
        setNotice(null);
        // P1-07: 每轮请求锁存首个有效材料版本，后续流途中材料连续变化不得覆写本轮基线
        latchedRevRef.current = latestMediaRevRef.current ?? null;
        let state = { status: 'streaming', expectedCustomerId:lead.id, mediaRevision:latchedRevRef.current ?? undefined, meta: null, section: null, text: { diagnosis: '', approach: '' }, drafts: [], error: null };
        const withLiveRev = next => {
          if (!next || next.mediaRevision != null) return next;
          const latched = latchedRevRef.current ?? latestMediaRevRef.current;
          if (latched != null) {
            latchedRevRef.current = latched;
            return { ...next, mediaRevision: latched };
          }
          return next;
        };
        setAnswer(state);
        const feed = v2SseParser(item => {
          state = withLiveRev(coachReduce(state, item));
          if (state.status === 'error' && v2Revocation(state.error.code)) controller.abort();
          if (live()) setAnswer(state);
        });
        try {
          await v2Stream('/sidebar/coach', { json, signal: controller.signal, onChunk: feed });
          if (state.status === 'streaming') state = coachFail(state, 'STREAM_INCOMPLETE');
        } catch (failure) {
          if (state.status === 'streaming') state = { ...state, status: 'error',
            error: { code: failure.code, message: failure.code === 'PAGE_LEFT' ? '已停止生成。' : failure.message } };
        } finally {
          scope.current?.signal.removeEventListener('abort', leave);
          stream.current = null;
        }
        if (!live()) return;
        state = withLiveRev(state);
        setRunning(false);
        const code = state.error?.code;
        if (v2Revocation(code) === 'customer') { onRevoked?.(code); return setGone(true); }
        const sessionRevoked = v2Revocation(code) === 'session' || code === 'MOBILE_SESSION_INVALID';
        if (sessionRevoked || ['READ_ONLY', 'AI_DISABLED', 'SANDBOX_BLOCKED', 'MOBILE_SCOPE_FORBIDDEN', 'MOBILE_SALES_REVOKED',
          'MOBILE_ACCESS_REVOKED', 'MOBILE_PERSON_INACTIVE', 'MOBILE_CREDENTIAL_REVOKED', 'MOBILE_BINDING_REVOKED',
          'MOBILE_SESSION_VIEW_CHANGED', 'MOBILE_LOGOUT', 'WECOM_BINDING_REQUIRED',
          'WECOM_BINDING_AMBIGUOUS', 'CONTACT_RESTRICTED'].includes(code)) {
          setLocked(state.error.message);
          if (sessionRevoked || ['READ_ONLY', 'MOBILE_SALES_REVOKED', 'MOBILE_ACCESS_REVOKED', 'MOBILE_PERSON_INACTIVE',
            'MOBILE_CREDENTIAL_REVOKED', 'MOBILE_BINDING_REVOKED', 'MOBILE_SESSION_VIEW_CHANGED', 'MOBILE_LOGOUT'].includes(code)) {
            onRevoked?.(code);
          }
        }
        if (code === 'BATCH_NOT_CONFIRMED') setBatches([]);
        setAnswer(state);
      }

      // P1-01: 明确撤权/勿扰错误必须优先于任何遗留 plan.data 就绪判断
      const planReady = !plan || (!planRevocationError && Boolean(plan.data || plan.error));
      useEffect(() => {
        if (!planRevocationError) return;
        const code = planRevocationError.code;
        if (v2Revocation(code) === 'customer' || planRevocationError.status === 404) {
          onRevoked?.(code || 'CUSTOMER_ACCESS_REVOKED');
          setGone(true);
        } else {
          setLocked(planRevocationError.message || '当前会话或权限已变更，暂不可使用 AI 军师。');
          onRevoked?.(code || 'READ_ONLY');
        }
      }, [planRevocationError]);
      // P1-07: 若发起生成时计划数据仍在加载，仅锁存首个到达的 mediaRevision 为该轮答案基线，绝不被后续更新重写
      useEffect(() => {
        if (plan?.data?.mediaRevision == null) return;
        if (stream.current && latchedRevRef.current == null) {
          latchedRevRef.current = plan.data.mediaRevision;
        }
        setAnswer(cur => (cur && cur.mediaRevision == null ? { ...cur, mediaRevision: plan.data.mediaRevision } : cur));
      }, [plan?.data?.mediaRevision]);
      useEffect(() => {
        if (!seedTrigger?.id || seedTrigger.id === lastSeedId.current || !planReady || locked || gone || planRevocationError) return;
        if (running || stream.current) { onSeedUsed?.(); return; }
        lastSeedId.current = seedTrigger.id;
        onSeedUsed?.();
        const nextQ = seedTrigger.question || '';
        setQuestion(nextQ);
        setPreset(seedTrigger.preset || '');
        void askCoach(seedTrigger.preset || '', nextQ);
      }, [seedTrigger?.id, planReady, locked, gone]);

      if (gone) return h('section', { className: 'sales-soft-card', 'aria-label': 'AI 军师' },
        caption('这位客户已不在你名下，或已转交给别人。请刷新客户列表。', { role: 'alert' }));
      const done = answer?.status === 'done', failed = answer?.status === 'error';
      const scenes = {icebreak:'message-circle',pain_call:'phone-call',objection:'shield-check',group_lock:'users',after_call:'phone-incoming'};
      const hint = coachPresets.find(row => row[0] === preset)?.[2];
      const disabled = running || !!locked;
      return h('div',{className:'coach-v',ref:box},
        answer && h('section',{className:'cx-results','aria-label':'军师的回答'},
          h(CoachProgress,{answer,onStop:() => stream.current?.abort()}),
          running && !failed && !done && answer.text.diagnosis &&
            h('p',{className:'cx-hint'},'已收到分析内容，完成后可查看和复制草稿。'),
          failed && h('div',{className:'cx-error'},
            h('p',{role:'alert'},locked || answer.error.message),
            !locked && visButton(answer.error.code === 'PAGE_LEFT' ? '重新生成' : '重试',() => void askCoach(),'','refresh',{disabled})),
          done && h(CoachResult,{answer,onNextStep,onViewPlan,data:plan?.data})),
        answer && !running && !locked && h('div',{className:'line cx-revise'},
          visButton(editing ? '收起问题' : '调整问题',() => setEditing(!editing),'txt',editing ? 'chevron-up' : 'edit',{'aria-expanded':editing}),
          done && !editing && visButton('重新生成',() => void askCoach(),'txt','refresh')),
        (!answer || editing) && !locked && !running && h(Fragment,null,
          h(CoachContext,{data:plan?.data,error:plan?.error,card:card || lead,onLocate,onProfile}),
          h('form',{className:'cx-form','aria-label':'问 AI 军师',noValidate:true,
            onSubmit:e => {e.preventDefault(); void askCoach();}},
            h('div',{className:'line'},h('h2',null,'想怎么跟进？'),h('small',null,'可直接提问')),
            h('div',{className:'cx-scenes',role:'group','aria-label':'军师快捷问题'},
              ...[...coachPresets,['','自由提问','结合最近沟通']].map(([key,label,desc]) =>
                visButton(label,() => {setPreset(cur => cur === key ? '' : key); if (!key) editor.current?.focus();},
                  '',scenes[key] || 'edit',{key,'aria-pressed':preset === key,disabled,title:desc}))),
            h('div',{className:'cx-box'},
              h('textarea',{ref:editor,rows:3,value:question,maxLength:600,disabled,
                'aria-label':'补充问题（选填）',placeholder:hint ? hint + '，还想补充什么？' : '客户想先试用，怎么自然地约下一次沟通？',
                onChange:e => setQuestion(e.target.value),
                onKeyDown:e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault(); void askCoach();
                } }}),
              h('div',{className:'line'},
                screenshotsAllowed && visButton('上传聊天截图',typeof onAttach === 'function' ? onAttach : () => {},'txt','photo',{disabled: disabled || typeof onAttach !== 'function'}),
                h('small',{className:'push' + (v2Length(question) > 300 ? ' red' : '')},v2Length(question) + '/300'))),
            batches.length > 0 && h('div',{className:'row wrap','aria-label':'已识别的截图'},
              ...batches.map((batch,i) => h('span',{key:batch.batchId,className:'pill blue'},
                '截图 ' + batch.count + ' 条消息',
                visButton('×',() => setBatches(list => list.filter((_,at) => at !== i)),'txt',null,{'aria-label':'移除这批截图',disabled})))),
            h('details',{className:'cx-paste'},
              h('summary',null,'粘贴聊天文本',pasted.trim() ? ' · 已附 ' + v2Length(pasted) + ' 字' : '（选填）'),
              h('textarea',{rows:4,value:pasted,'aria-label':'粘贴聊天文本',disabled,placeholder:'补充未录入工作台的对话',
                onChange:e => setPasted(e.target.value)}),
              h('small',{className:v2Length(pasted) > 6000 ? 'red' : ''},v2Length(pasted) + '/6000 字')),
            notice && caption(notice.text,{role:notice.error ? 'alert' : 'status',className:'sales-feedback','data-error':notice.error}),
            visButton(answer ? '按新问题生成' : '生成建议与草稿',undefined,'primary cx-send','sparkles',{type:'submit',disabled,title:'Ctrl + Enter'}))),
        h('small',{className:'cx-hint'},visIcon('lock'),'仅供内部参考，不会自动回复客户'));
    }

    // —— Batch 3 ③ 朋友圈管家 v2：4 大教培栏目 + 今日 4 档节拍打卡/撤销 + 4:4:2 配比 + 14 天养号 ——
    const momentColumns = [
      ['video_forward', '视频号转发导语', '09:40 必发 · 养号期禁用'],
      ['case', '脱敏客户案例', '20:40 必发 · 自动防实名'],
      ['insight', 'AI+教育干货', '周末自动 4 段式'],
      ['daily', '真实工作日常', '养号期推荐 · 破冰信任'],
    ];
    const momentColumnName = key => momentColumns.find(([k]) => k === key)?.[1] || key;

    function MomentsPanel() {
      const [todayInfo, setTodayInfo] = useState(null);
      const [todayError, setTodayError] = useState('');
      const [column, setColumn] = useState('daily');
      const [presets, setPresets] = useState([]);
      const [custom, setCustom] = useState('');
      const [product, setProduct] = useState('');
      const [extra, setExtra] = useState('');
      const [busy, setBusy] = useState(false);
      const [scheduleBusy, setScheduleBusy] = useState(false);
      const [reading,setReading] = useState(true);
      const resultNode = useRef(null);
      const todaySeq = useRef(0);
      const [result, setResult] = useState(null);
      const [notice, setNotice] = useState(null);
      const [locked, setLocked] = useState(false);
      const scope = useRef(null);

      async function loadToday(signal = scope.current?.signal) {
        const cycle = ++todaySeq.current;
        setReading(true);
        try {
          const data = await v2Request('/moments/today', { signal });
          if (!Array.isArray(data?.slots)) throw new Error('发圈记录格式不完整，请重试。');
          if (!signal?.aborted && cycle === todaySeq.current) { setTodayInfo(data); setTodayError(''); }
        } catch (error) {
          if (!signal?.aborted && cycle === todaySeq.current) {
            setTodayInfo(null);
            setTodayError(error.message || '读取今日发圈节拍失败');
          }
        } finally { if (!signal?.aborted && cycle === todaySeq.current) setReading(false); }
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        void loadToday(controller.signal);
        return () => controller.abort();
      }, []);

      const nurtureActive = Boolean(todayInfo?.nurture?.active);
      useEffect(() => {
        if (nurtureActive && column === 'video_forward') setColumn('daily');
      }, [nurtureActive, column]);

      async function toggleNurture() {
        if (scheduleBusy || reading || !todayInfo || busy) return;
        setScheduleBusy(true);
        setNotice(null);
        try {
          const next = !nurtureActive;
          await v2Request('/moments/nurture', { method: 'POST', json: { active: next }, signal: scope.current?.signal });
          await loadToday();
          setNotice({ text: next ? '已开启 14 天养号模式：暂停转发导语，仅出生活化内容。' : '已关闭养号模式，恢复全部 4 个栏目。' });
        } catch (error) {
          setNotice({ error: true, text: error.message });
        } finally {
          setScheduleBusy(false);
        }
      }

      async function recordCheckin(col = column) {
        if (scheduleBusy || reading || !todayInfo || busy) return;
        setScheduleBusy(true);
        setNotice(null);
        try {
          const nextToday = await v2Request('/moments/checkin', {
            method: 'POST', json: { column: col }, signal: scope.current?.signal,
          });
          if (!scope.current?.signal.aborted) {
            if (!Array.isArray(nextToday?.slots)) { await loadToday(); return; }
            setTodayInfo(nextToday);
            setNotice({ text: '已打卡一条「' + momentColumnName(col) + '」发圈记录。' });
          }
        } catch (error) {
          if (!scope.current?.signal.aborted) setNotice({ error: true, text: error.message });
        } finally {
          if (!scope.current?.signal.aborted) setScheduleBusy(false);
        }
      }

      async function undoCheckin(checkinId) {
        if (scheduleBusy || reading || !todayInfo || busy) return;
        setScheduleBusy(true);
        setNotice(null);
        try {
          const nextToday = await v2Request('/moments/checkin/' + encodeURIComponent(checkinId) + '/undo', {
            method: 'POST', json: {}, signal: scope.current?.signal,
          });
          if (!scope.current?.signal.aborted) {
            if (!Array.isArray(nextToday?.slots)) { await loadToday(); return; }
            setTodayInfo(nextToday);
            setNotice({ text: '已撤销该条打卡记录。' });
          }
        } catch (error) {
          if (!scope.current?.signal.aborted) setNotice({ error: true, text: error.message });
        } finally {
          if (!scope.current?.signal.aborted) setScheduleBusy(false);
        }
      }

      async function generate(event) {
        event.preventDefault();
        if (busy || scheduleBusy || locked) return;
        const styles = [...new Set([...presets, ...custom.split('、').map(value => value.trim()).filter(Boolean)])];
        if (!momentColumns.some(([k]) => k === column)) return setNotice({ error: true, text: '请选择栏目。' });
        if (styles.length > 3 || styles.some(value => v2Length(value) > 40)) return setNotice({ error: true, text: '最多 3 种风格，每种限 40 字。' });
        if (v2Length(product) > 128) return setNotice({ error: true, text: '产品编号不能超过 128 字。' });
        if (v2Length(extra) > 500) return setNotice({ error: true, text: '补充说明不能超过 500 字。' });
        const signal = scope.current.signal;
        setBusy(true);
        setResult(null);
        setNotice({ text: '正在生成朋友圈文案，最多约 30 秒…' });
        try {
          const data = await v2Request('/moments/draft', {
            method: 'POST', signal, timeoutMs: 35000,
            json: {
              column,
              styles,
              ...(!nurtureActive && product.trim() && { productId: product.trim() }),
              ...(extra.trim() && { extra: extra.trim() }),
            },
          });
          if (signal.aborted) return;
          if (!data?.drafts?.length) throw new Error('没有取得可用文案，请补充素材后重试。');
          setResult({...data,sourceColumn:column});
          setNotice({ text:'已生成 ' + data.drafts.length + ' 条文案，可复制或制作配图。' });
          requestAnimationFrame(()=>resultNode.current?.scrollIntoView({block:'nearest'}));
        } catch (error) {
          if (signal.aborted) return;
          if (['AI_DISABLED', 'SANDBOX_BLOCKED', 'MOBILE_SCOPE_FORBIDDEN', 'MOBILE_SALES_REVOKED', 'WECOM_BINDING_REQUIRED',
            'WECOM_BINDING_AMBIGUOUS'].includes(error.code)) setLocked(true);
          setNotice({ error: true, text: error.message });
        } finally {
          if (!signal.aborted) setBusy(false);
        }
      }

      const knowledge = result?.knowledge || [];
      const slots = todayInfo?.slots || [];
      const warnings = todayInfo?.warnings || [];
      const ratio = todayInfo?.ratio || null;
      const ratioTargetText = typeof ratio?.target === 'string' && ratio.target
        ? ratio.target
        : ratio?.target && typeof ratio.target === 'object'
          ? [ratio.target.promo ?? 4, ratio.target.daily ?? 4, ratio.target.case ?? 2].join(':')
          : '4:4:2';
      const checkins = todayInfo?.checkins || [];
      const ratioTotal = ratio ? (ratio.promo || 0) + (ratio.daily || 0) + (ratio.case || 0) : 0;

      return h('div', { className: 'sales-moments-wrap' },
        // Top Rhythm & 14-Day Nurture Bar
        todayInfo && h('div', { className: 'sales-nurture-bar', 'data-active': nurtureActive ? 'true' : undefined },
          h('div', { style: { display: 'grid', gap: '2px' } },
            h('strong', { style: { fontSize: '12.5px' } }, nurtureActive ? '14 天养号模式已开启' : '14 天新号 / 养号模式'),
            h('span', { className: 'sales-label' }, nurtureActive && todayInfo?.nurture?.until
              ? '养号期内禁用视频号转发导语，自动到期日：' + String(todayInfo.nurture.until).slice(0, 10)
              : '开启后以工作日常为主，暂停视频号转发导语。')),
          button(nurtureActive ? '关闭养号模式' : '开启 14 天养号', {
            disabled: scheduleBusy || reading || busy,
            onClick: () => void toggleNurture(),
          })),

        (reading || scheduleBusy) && h(ReadStatus,{text:reading ? '正在读取今日发圈记录…' : '正在保存发圈设置与记录…',compact:true}),
        todayError && !reading && h(ReadStatus,{error:todayError,retry:()=>void loadToday(),compact:true}),

        // 4 Daily Slots Rhythm Strip
        slots.length > 0 && h('div', { style: { display: 'grid', gap: '7px' } },
          h('div', { className: 'sales-toolbar' },
            h('strong', { style: { fontSize: '13px' } }, '今日发圈安排'),
            h('div', { className: 'sales-actions' },
              h(ReadCount,{title:'已打卡',value:slots.filter(slot=>slot.done).length,total:slots.length}))),
          h('div', { className: 'sales-slots-grid' },
            ...slots.map(slot => h('div', { key: slot.key, className: 'sales-slot-card', 'data-done': slot.done ? 'true' : undefined },
              h('div', { className: 'sales-slot-time' },
                h('span', null, slot.at),
                slot.done ? h('span', { className: 'sales-pill', 'data-tone': 'green' }, '已发 ' + clock(slot.postedAt))
                  : slot.required ? h('span', { className: 'sales-pill', 'data-tone': 'orange' }, '必发') : h('span', null, '选发')),
              h('span', { className: 'sales-slot-label',title:'计划 · ' + slot.label },
                (slot.done && momentColumnName(checkins.find(ck=>ck.postedAt===slot.postedAt)?.column)) || slot.label))))),

        // Anti-Folding Yellow Warnings
        ...warnings.map((w, idx) => h('div', { key: w.code + ':' + idx, className: 'sales-redline-warn', role: 'alert' },
          glyph('shield', 13), h('span', null, w.message))),

        // 4:4:2 Ratio Bar + Today's Checkins Undo
        ratio && h('div', { className: 'sales-soft-card', style: { padding: '10px 12px', gap: '6px' } },
          h('div', { className: 'sales-toolbar' },
            h('span', { className: 'sales-label' }, '近 10 条配比（目标 ' + ratioTargetText + '）：转发/干货 ' + (ratio.promo || 0) + ' · 日常 ' + (ratio.daily || 0) + ' · 案例 ' + (ratio.case || 0)),
            ratio.hint && h('span', { className: 'sales-pill', 'data-tone': 'blue' }, ratio.hint)),
          ratioTotal > 0 && h('div', { className: 'sales-ratio-bar' },
            (ratio.promo || 0) > 0 && h('span', { style: { flex: ratio.promo, background: '#266df0' }, title: '转发/干货 ' + ratio.promo }),
            (ratio.daily || 0) > 0 && h('span', { style: { flex: ratio.daily, background: '#18a058' }, title: '日常 ' + ratio.daily }),
            (ratio.case || 0) > 0 && h('span', { style: { flex: ratio.case, background: '#f59e0b' }, title: '案例 ' + ratio.case })),
          checkins.length > 0 && h('div', { className: 'sales-actions', style: { gap: '6px' } },
            h('span', { className: 'sales-label' }, '今日打卡：'),
            ...checkins.map(ck => h('span', { key: ck.id, className: 'sales-pill' },
              clock(ck.postedAt) + ' ' + momentColumnName(ck.column),
              h('button', {
                type: 'button', className: 'sales-v2-chip-remove', disabled: scheduleBusy || reading || busy, title:'撤销此打卡','aria-label':'撤销 ' + clock(ck.postedAt) + ' ' + momentColumnName(ck.column),
                onClick: () => void undoCheckin(ck.id),
              }, '×'))))),

        // 4-Column Copy Generator Form
        h('form', { className: 'sales-form sales-v2-moments', onSubmit: generate, noValidate: true },
          h('div', { style: { display: 'grid', gap: '5px' } },
            h('div',{className:'sales-toolbar'},
              h('strong',null,'选择栏目'),
              todayInfo && button('记已发圈 · ' + momentColumnName(column),{disabled:scheduleBusy || reading || busy,
                onClick:()=>void recordCheckin(column),title:'只记录已经发布的内容，按当前时间匹配最近的空档'})),
            h('div', { className: 'sales-col-grid', role: 'group', 'aria-label': '朋友圈栏目' },
              ...momentColumns.map(([key, label, sub]) => {
                const disabled = busy || (nurtureActive && key === 'video_forward');
                return h('button', {
                  key, type: 'button', className: 'sales-col-btn',
                  'aria-pressed': column === key, disabled,
                  onClick: () => setColumn(key),
                }, h('strong', null, label), h('small', null, sub));
              }))),
          h('div', { className: 'sales-daily-plan' },
            h('div', { style: { display: 'grid', gap: '4px' } },
              h('span', { className: 'sales-label' }, '语气风格（选填，最多 3 种）'),
              h('div', { className: 'sales-quick-chips' },
                ...['自然', '简洁', '专业干货', '温暖走心'].map(style => {
                  const active = presets.includes(style);
                  return h('button', {
                    key: style, type: 'button', className: 'sales-quick-chip', 'aria-pressed': active, disabled: busy,
                    onClick: () => setPresets(list => active ? list.filter(x => x !== style) : [...list, style].slice(0, 3)),
                  }, style);
                }))),
            !nurtureActive && h('label', null, '关联产品编号（选填）',
              h('input', { value: product, maxLength: 128, disabled: busy, placeholder: '留空按通用产品知识生成', onChange: event => setProduct(event.target.value) }))),
          h('div', { className: 'sales-daily-plan' },
            h('label', null, '自定义风格（顿号分隔）', h('input', { value: custom, disabled: busy, placeholder: '如幽默、校长视角', onChange: event => setCustom(event.target.value) })),
            h('label', null, '补充素材 / 案例要点（选填）', h('input', { value: extra, maxLength: 500, disabled: busy, placeholder: '请先隐去客户姓名、联系方式与金额', onChange: event => setExtra(event.target.value) }))),
          todayInfo && caption('发布后再打卡，系统按打卡时间匹配最近的未完成时段。'),
          notice && (busy ? h(ReadStatus,{text:'正在生成朋友圈文案…',compact:true}) :
            caption(notice.text, { role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error })),
          h('div', { className: 'sales-actions' },
            button(busy ? '生成中…' : result ? '重新生成文案' : '生成朋友圈文案', {
              type: 'submit', className: 'sales-button sales-primary', disabled: busy || locked || scheduleBusy,
            }),
            button('用自己的文字配图',{onClick:()=>openMomentCard({title:momentColumnName(column),text:extra,signal:scope.current?.signal})}))),

        result && h('section', { ref:resultNode,className:'sales-v2-answer','aria-label':'生成结果' },
          h('div', { className: 'sales-actions' },
            result.format === 'weekend_4part' && h('span', { className: 'sales-pill', 'data-tone': 'purple' }, '周末 4 段式结构'),
            result.nurture && h('span', { className: 'sales-pill', 'data-tone': 'orange' }, '养号生活化模式'),
            result.knowledgeStatus === 'partial' && h('span', { className: 'sales-pill', 'data-tone': 'orange' }, '部分知识库未读取'),
            result.knowledgeStatus && !['matched', 'partial', 'skipped'].includes(result.knowledgeStatus) && h('span', { className: 'sales-pill' }, '未匹配知识库，已生成通用版本')),
          ...result.drafts.map((draft, index) => h(DraftCard, {
            key: index,
            onCard:()=>openMomentCard({title:momentColumnName(result.sourceColumn),text:draft.text,signal:scope.current?.signal}),
            title: draft.style || '文案 ' + (index + 1),
            badge: result.format === 'weekend_4part' ? '周末 4 段式' : null,
            text: draft.text,
            priceBlocked: coachDraftNeedsPriceCheck(draft),
            refs: draft.refs,
            knowledge,
            redline: draft.redline,
          }))));
    }
