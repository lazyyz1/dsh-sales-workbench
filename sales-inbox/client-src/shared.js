

    const httpsLink = value => {
      if (typeof value !== 'string') return null;
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
      } catch { return null; }
    };
    const timeFormat = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    // 旧数据里有缺时间或时间写错的记录（如企微存量导入），格式化失败会让整页渲染中断，统一显示「时间未记录」。
    const safeDate = value => { const date = new Date(value ?? NaN); return Number.isNaN(date.getTime()) ? null : date; };
    const when = iso => { const date = safeDate(iso); return date ? timeFormat.format(date) : '时间未记录'; };
    const clockFormat = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const clock = value => { const date = safeDate(value); return date ? clockFormat.format(date) : '--:--'; };
    const icon = path => ({ size = 16 } = {}) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.7, strokeLinejoin: 'round', 'aria-hidden': true,
    }, h('path', { d: path }));
    const salesIcon = icon('M4 19V9M10 19V5M16 19v-7M22 19H2');
    // SF Symbols 风格线性图标（与 workspace.js 同一套路径）：aria-hidden、无文字节点。
    const glyphPaths = {
      clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 7v5l3 2',
      overview: 'M4 4.5h7v7H4zM13 4.5h7v4h-7zM13 10.5h7v9h-7zM4 13.5h7v6H4z',
      chat: 'M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5z',
      reply: 'M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5zM12.5 8.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z',
      follow: 'M12 21a9 9 0 1 0-9-9M12 7v5l3 2M3 16v5h5',
      sparkle: 'M11 3.5l1.6 4.4 4.4 1.6-4.4 1.6L11 15.5l-1.6-4.4L5 9.5l4.4-1.6zM18 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z',
      zap: 'M13 3 5 13.5h6L10 21l8-10.5h-6z',
      calendar: 'M4 5.5h16v15H4zM4 10h16M8.5 3v4M15.5 3v4',
      award: 'M12 15a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM8.8 13.8 7.5 21l4.5-2.5 4.5 2.5-1.3-7.2',
      target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12 12.5v-1',
      wallet: 'M4 7.5h15.5v11H4zM4 7.5l11-3v3M16 13h.5',
      message: 'M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5z',
      mic: 'M12 3.5a3 3 0 0 0-3 3V11a3 3 0 0 0 6 0V6.5a3 3 0 0 0-3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5v3',
      note: 'M6 3.5h8.5l3.5 3.5v13.5H6zM14 3.5V7.5h4M9 12h6M9 15.5h4',
      quote: 'M6 7h4v4c0 3.2-1.4 5-4 6M14 7h4v4c0 3.2-1.4 5-4 6',
      desktop: 'M3.5 5h17v11h-17zM9 20h6M12 16v4',
      folder: 'M3.5 6.5h6l2 2h9v10h-17z',
      plug: 'M9 3.5v5M15 3.5v5M6.5 8.5h11V12a5.5 5.5 0 0 1-11 0zM12 17.5v3',
      sliders: 'M5 4v16M12 4v16M19 4v16M3 9h4M10 15h4M17 7h4',
      book: 'M5 4.5h10a3 3 0 0 1 3 3v12.5H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h10',
      users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.8c1.8.7 3 2.6 3 5.2',
      shield: 'M12 3.5l7.5 3v5.5c0 4.5-3.2 7.6-7.5 8.5-4.3-.9-7.5-4-7.5-8.5V6.5zM9 12l2 2 4-4',
      back: 'M15 5l-7 7 7 7',
      lock: 'M6 11h12v9.5H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
      user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.5c0-4 3.4-6.5 7.5-6.5s7.5 2.5 7.5 6.5',
      refresh: 'M20 11a8 8 0 1 0 2 5.3M20 4v7h-7',
      sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 3v2M12 19v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M3 12h2M19 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
      moon: 'M20 14.5A8 8 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5z',
      camera: 'M4 8.5h3l1.5-2.5h7L17 8.5h3a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 20 20H4a1.5 1.5 0 0 1-1.5-1.5V10A1.5 1.5 0 0 1 4 8.5zM12 16.5a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
      arrowUpRight: 'M7 17 17 7M9 7h8v8',
      search: 'M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0zm3 9-4-4',
      command: 'M7 7a2 2 0 1 1 2-2v14a2 2 0 1 1-2-2h10a2 2 0 1 1-2 2V5a2 2 0 1 1 2 2H7z',
      edit: 'M15.5 4.5l4 4L8 20H4v-4L15.5 4.5z',
      undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
      x: 'M18 6 6 18M6 6l12 12',
      check: 'M20 6 9 17l-5-5',
      upload: 'M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5M4 17v2a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-2',
      plus: 'M12 5v14M5 12h14',
      chevronDown: 'M6 9l6 6 6-6',
    };
    const glyph = (name, size = 16) => {
      const px = typeof size === 'object' && size !== null ? (size.size || 16) : size;
      return h('svg', {
        className: 'sales-glyph', width: px, height: px, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false',
      }, h('path', { d: glyphPaths[name] || glyphPaths.overview }));
    };
    // 按名字哈希出 0..4 的柔和头像色组，与 workspace.js 的 avatarTone 同一算法，列表与会话头像颜色一致。
    const avatarTone = name => {
      let hash = 0;
      for (const char of String(name || '')) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
      return hash % 5;
    };
    const avatarTile = (name, className = 'sales-tile') => h('span', { className, 'data-tone': avatarTone(name), 'aria-hidden': true }, [...(name || '客')][0]);

    let customerRead;
    function getLead(payload, signal) {
      if (!teamMode || payload || signal) return fetchLead(payload, signal);
      return customerRead ??= fetchLead(null, AbortSignal.timeout(15000)).finally(() => { customerRead = undefined; });
    }

    async function fetchLead(payload, signal) {
      const request = payload ? {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      } : { signal };
      const endpoint = teamMode ? teamApi + (payload ? 'customers' : 'customers?view=list') : payload ? '/sales/api/lead' : '/api/sales/lead';
      const response = await fetch(endpoint, request);
      checkSession(response);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '操作暂时不可用');
      if (teamMode) return { ...result, agents: [result.person], dailyAgents: [result.person],
        chatWorkspaceReady: true, gradeSuggestionReady: true };
      return result;
    }

    const button = (label, props = {}) => h('button', { className: 'sales-button', type: 'button', ...props }, label);
    const caption = (text, props = {}) => h('p', { className: 'sales-muted', ...props }, text);
    const status = stage => h('span', { className: 'sales-status', 'data-stage': stage }, stage);
    const quietButton = (label, props = {}) => button(label, { className: 'sales-button sales-small-button', ...props });
    const eventLabel = { assign: '分派客资', follow: '记录跟进', import: '新增客户', handoff: '客户交接', grade: '调整等级',
      'purchase-grade': '事项评级', 'purchase-fact': '修改事项资料', 'purchase-decision': '确认购买事项',
      'queue-status': '更新状态', 'wecom-removed': '企微客户流失', 'wecom-restored': '企微客户恢复', 'identity-claim': '认领会话' };
    const queueLabels = { current: '全部在跟', first: '刚加上', following: '跟进中', reactivate: '待二次激活', closed: '已结束' };
    const queueLabel = item => queueLabels[item.queueStatus] || item.stage;
    const fact = (label, value) => h('div', { key: label }, h('dt', null, label), h('dd', null, value));
    function evidenceList(items, label) {
      return h('ol', { className: 'sales-grade-evidence', 'aria-label': label },
        ...items.map((item, idx) => h('li', { key: (item.label || '') + (item.ref || idx) },
          caption([item.label, item.source, item.from, item.at && when(item.at), item.ref].filter(Boolean).join(' · ')),
          h('span', null, item.text))));
    }

    const gradeLabel = value => h('span', { className: 'sales-grade', 'data-grade': value || '' }, value ? value + ' 级' : '待分级');
    const displayGrade = lead => lead.effectiveGrade ?? lead.grade;
    const businessTimeInput = (timeZone = 'Asia/Shanghai', date = new Date()) => new Intl.DateTimeFormat('sv-SE', {
      timeZone, dateStyle: 'short', timeStyle: 'short',
    }).format(date).replace(' ', 'T');

    // 页面里自己画的确认框 / 填写框。
    // 工作台嵌在 DeepSeek Harness 和侧边栏里时，浏览器自带的 confirm / prompt 会被拦掉（直接当作「取消」），
    // 所以「办理离职」「解绑」「退出登录」这类要确认的操作一律用这个。
    function askDialog(message, { input = false, okLabel = '确定', placeholder = '' } = {}) {
      return new Promise(resolve => {
        const dialog = document.createElement('dialog');
        dialog.setAttribute('aria-label', '请确认');
        dialog.style.cssText = 'border:0;border-radius:16px;padding:20px 22px 16px;width:min(420px,calc(100vw - 40px));' +
          'box-shadow:0 18px 48px rgba(15,17,21,.22);font:14px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;' +
          'color:#0f1115;background:#fff;';
        const text = document.createElement('p');
        text.textContent = message;
        text.style.cssText = 'margin:0 0 14px;white-space:pre-line;';
        dialog.append(text);
        let field = null;
        if (input) {
          field = document.createElement('textarea');
          field.rows = 3;
          field.placeholder = placeholder;
          field.style.cssText = 'width:100%;box-sizing:border-box;margin:0 0 14px;padding:8px 10px;border:1px solid rgba(15,17,21,.16);' +
            'border-radius:10px;font:inherit;resize:vertical;';
          dialog.append(field);
        }
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;';
        const make = (label, primary) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = label;
          button.style.cssText = 'height:32px;padding:0 14px;border-radius:9px;font:inherit;cursor:pointer;' + (primary
            ? 'border:0;background:#0f1115;color:#fff;' : 'border:1px solid rgba(15,17,21,.16);background:#fff;color:#0f1115;');
          return button;
        };
        const cancel = make('取消', false);
        const ok = make(okLabel, true);
        row.append(cancel, ok);
        dialog.append(row);
        let done = false;
        const finish = value => {
          if (done) return;
          done = true;
          dialog.close();
          dialog.remove();
          resolve(value);
        };
        cancel.addEventListener('click', () => finish(input ? null : false));
        ok.addEventListener('click', () => {
          if (!input) return finish(true);
          const value = field.value.trim();
          if (!value) { field.focus(); field.style.borderColor = '#c92a2a'; return; }
          finish(value);
        });
        dialog.addEventListener('cancel', event => { event.preventDefault(); finish(input ? null : false); });
        document.body.append(dialog);
        dialog.showModal();
        (field || ok).focus();
      });
    }
    const askConfirm = (message, okLabel) => askDialog(message, { okLabel });
    const askText = (message, placeholder) => askDialog(message, { input: true, placeholder });

    async function dailyRequest(actor, payload, signal, view, id, date) {
      const options = payload ? {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal,
      } : { signal };
      const query = new URLSearchParams(teamMode ? {} : { actor });
      if (view) query.set('view', view);
      if (id) query.set('id', id);
      if (date) query.set('date', date);
      const response = await fetch((teamMode ? teamApi + 'daily' : '/api/sales/daily') + '?' + query, options);
      checkSession(response);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '日报暂不可用');
      return data;
    }

    function salesSettingsHash(hash) {
      const [path, query] = hash.split('?');
      const legacy = { '#sales-wecom': 'status', '#sales-conn': 'status', '#sales-team-accounts': 'accounts' };
      if (Object.hasOwn(legacy, path)) return '#sales-settings?section=' + legacy[path];
      if (path !== '#sales-settings') return '';
      const section = new URLSearchParams(query).get('section');
      return section ? '#sales-settings?section=' + encodeURIComponent(section) : '#sales-settings';
    }
    function linkedSettingsSection() {
      const hash = salesSettingsHash(window.location.hash);
      return hash ? new URLSearchParams(hash.split('?')[1]).get('section') || '' : null;
    }
    const reportHashes = ['#sales-deals', '#sales-daily', '#sales-feishu-master', '#sales-boss-board', '#sales-team', '#sales-reports', '#sales-settings', '#sales-coach', '#sales-redline'];

    const SALES_NAV_VERSION = 1;
    const SALES_NAV_MODULES = ['coach', 'customers', 'reports', 'redline', 'settings'];
    const SALES_NAV_PLAN_BUCKETS = new Set(['all', 'late', 'today', 'wait']);
    const SALES_NAV_SCOPES = new Set(['mine', 'all']);
    const SALES_NAV_SECTIONS = new Set(['', 'my-followup-location', 'accounts', 'connect', 'business', 'ai', 'knowledge', 'notify', 'quality', 'redline', 'feishu', 'wecom', 'status', 'people', 'followup']);
    const SALES_NAV_ID_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;
    const SALES_NAV_DATE_OK = value => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const at = new Date(value + 'T00:00:00Z');
      return Number.isFinite(+at) && at.toISOString().slice(0, 10) === value;
    };
    const isPlainObj = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
    const isNavRequestId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 128 && !/[\x00-\x1f\x7f<>]/.test(value);
    const SALES_NAV_PARAM_KEYS = {
      coach: new Set(['customerId']),
      customers: new Set(['customerId', 'planBucket', 'scope']),
      reports: new Set(['date']),
      redline: new Set(['qualityId']),
      settings: new Set(['section']),
    };
    function validateSalesNavParams(module, rawParams) {
      if (rawParams === undefined) return { ok: true, params: {} };
      if (!isPlainObj(rawParams)) return { ok: false, params: {} };
      const allowed = Object.hasOwn(SALES_NAV_PARAM_KEYS, module) ? SALES_NAV_PARAM_KEYS[module] : null;
      if (!allowed) return { ok: false, params: {} };
      const out = {};
      for (const [key, value] of Object.entries(rawParams)) {
        if (value === undefined) continue;
        if (!allowed.has(key)) return { ok: false, params: {} };
        if (key === 'customerId' || key === 'qualityId') {
          if (typeof value !== 'string' || !SALES_NAV_ID_PATTERN.test(value)) return { ok: false, params: {} };
          out[key] = value;
        } else if (key === 'planBucket') {
          if (typeof value !== 'string' || !SALES_NAV_PLAN_BUCKETS.has(value)) return { ok: false, params: {} };
          out.planBucket = value;
        } else if (key === 'scope') {
          if (typeof value !== 'string' || !SALES_NAV_SCOPES.has(value)) return { ok: false, params: {} };
          out.scope = value;
        } else if (key === 'date') {
          if (!SALES_NAV_DATE_OK(value)) return { ok: false, params: {} };
          out.date = value;
        } else if (key === 'section') {
          if (typeof value !== 'string' || !SALES_NAV_SECTIONS.has(value)) return { ok: false, params: {} };
          out.section = value;
        }
      }
      return { ok: true, params: out };
    }
    function sanitizeSalesNavParams(module, rawParams) {
      const checked = validateSalesNavParams(module, rawParams);
      return checked.ok ? checked.params : {};
    }
    const SALES_NAV_ENVELOPE_KEYS = {
      SALES_READY: new Set(['version', 'type', 'generation', 'module', 'capabilities', 'salesAccess', 'badges']),
      SALES_STATE_SYNC: new Set(['version', 'type', 'generation', 'module', 'capabilities', 'salesAccess', 'badges']),
      SALES_HOST_ACK: new Set(['version', 'type', 'generation', 'submenuAvailable', 'activeModule']),
      SALES_NAVIGATE: new Set(['version', 'type', 'requestId', 'generation', 'module', 'params']),
      SALES_NAVIGATED: new Set(['version', 'type', 'requestId', 'generation', 'ok', 'module', 'reason']),
      SALES_LOGOUT: new Set(['version', 'type', 'requestId', 'generation']),
    };
    const SALES_CAPABILITY_KEYS = new Set(['viewTeamDaily', 'viewTeamDealDetails', 'backfillAllDaily', 'qualityReview']);
    function validateSalesNavEnvelope(msg) {
      if (!isPlainObj(msg) || msg.version !== SALES_NAV_VERSION || typeof msg.type !== 'string') return false;
      const keys = Object.hasOwn(SALES_NAV_ENVELOPE_KEYS, msg.type) ? SALES_NAV_ENVELOPE_KEYS[msg.type] : null;
      if (!keys) return false;
      for (const k of Object.keys(msg)) {
        if (!keys.has(k)) return false;
      }
      const hasPosGen = Number.isSafeInteger(msg.generation) && msg.generation > 0;
      if (msg.type === 'SALES_READY') {
        if (msg.generation !== undefined && (!Number.isSafeInteger(msg.generation) || msg.generation < 0)) return false;
        if (!SALES_NAV_MODULES.includes(msg.module)) return false;
        if (msg.salesAccess !== undefined && typeof msg.salesAccess !== 'boolean') return false;
        if (msg.capabilities !== undefined && !isPlainObj(msg.capabilities)) return false;
        if (msg.badges !== undefined && !isPlainObj(msg.badges)) return false;
        return true;
      }
      if (!hasPosGen) return false;
      if (msg.type === 'SALES_STATE_SYNC') {
        if (!SALES_NAV_MODULES.includes(msg.module)) return false;
        if (msg.salesAccess !== undefined && typeof msg.salesAccess !== 'boolean') return false;
        if (msg.capabilities !== undefined && !isPlainObj(msg.capabilities)) return false;
        if (msg.badges !== undefined && !isPlainObj(msg.badges)) return false;
        return true;
      }
      if (msg.type === 'SALES_HOST_ACK') {
        if (typeof msg.submenuAvailable !== 'boolean') return false;
        if (msg.activeModule !== undefined && !SALES_NAV_MODULES.includes(msg.activeModule)) return false;
        return true;
      }
      if (msg.type === 'SALES_NAVIGATE') {
        return isNavRequestId(msg.requestId) && SALES_NAV_MODULES.includes(msg.module);
      }
      if (msg.type === 'SALES_NAVIGATED') {
        if (!isNavRequestId(msg.requestId) || typeof msg.ok !== 'boolean' || !SALES_NAV_MODULES.includes(msg.module)) return false;
        if (msg.reason !== undefined && (typeof msg.reason !== 'string' || !['forbidden', 'invalid'].includes(msg.reason))) return false;
        return true;
      }
      if (msg.type === 'SALES_LOGOUT') {
        return isNavRequestId(msg.requestId);
      }
      return false;
    }
    function normalizeSalesCapabilities(data, { salesAccess = true, manager = false } = {}) {
      const caps = isPlainObj(data?.capabilities) ? data.capabilities : null;
      if (caps) {
        return {
          viewTeamDaily: caps.viewTeamDaily === true,
          viewTeamDealDetails: caps.viewTeamDealDetails === true,
          backfillAllDaily: caps.backfillAllDaily === true,
          qualityReview: caps.qualityReview === true,
        };
      }
      const legacyTeam = Boolean(salesAccess && (data?.person?.capabilities?.viewTeam === true || manager));
      const legacyAdmin = Boolean(salesAccess && (data?.role === 'admin' || data?.peopleAdmin === true || data?.settingsAdmin === true));
      return {
        viewTeamDaily: legacyTeam,
        viewTeamDealDetails: legacyTeam,
        backfillAllDaily: legacyAdmin,
        qualityReview: data?.qualityReview === true,
      };
    }
    function canAccessSalesModule(module, { salesAccess = true, boardOnly = false, capabilities = {} } = {}) {
      if (!SALES_NAV_MODULES.includes(module)) return false;
      if (module === 'coach' || module === 'customers') return Boolean(salesAccess && !boardOnly);
      if (module === 'reports') return Boolean(salesAccess && capabilities.viewTeamDaily === true);
      if (module === 'redline') return capabilities.qualityReview === true;
      return true;
    }
