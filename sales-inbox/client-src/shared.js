

    const httpsLink = value => {
      const url = typeof value === 'string' && URL.parse(value);
      return url?.protocol === 'https:' && !url.username && !url.password ? url.href : null;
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
    const inboxIcon = icon('M4 5h16l2 10v4H2v-4L4 5zm-2 10h6l2 2h4l2-2h6');
    const archiveIcon = icon('M3 7h18v13H3zM3 4h18v3H3zM9 12h6');
    const salesIcon = icon('M4 19V9M10 19V5M16 19v-7M22 19H2');
    const peopleIcon = icon('M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4m-5-6a4 4 0 1 1-8 0 4 4 0 0 1 8 0zm6 0a3 3 0 0 0-3-3');
    const connIcon = icon('M9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0zM3.6 9a9 9 0 0 1 4.4-4.6M20.4 9a9 9 0 0 0-4.4-4.6M3.6 15a9 9 0 0 0 4.4 4.6M20.4 15a9 9 0 0 1-4.4 4.6');
    const searchIcon = icon('M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0zm3 9-4-4');
    // SF Symbols 风格线性图标（与 workspace.js 同一套路径）：aria-hidden、无文字节点。
    const glyphPaths = {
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
    const placeholderText = value => /^(?:待补充|待确认|待安排|未提及|待判断|还不知道|还没安排|还没定|有几个说法，待确认)$/.test(String(value ?? '').trim());
    const quietValue = value => placeholderText(value) ? h('span', { className: 'is-placeholder' }, value) : value;

    // 侧栏红点：链路异常才亮，正常时保持干净
    let health = null;
    const healthListeners = new Set();

    function healthOk(value) {
      if (!value || value.error) return false;
      return Boolean(value.wecom?.token) && Boolean(value.wecom?.permission)
        && Boolean(value.archive?.online) && Boolean(value.sync?.running);
    }

    async function refreshHealth() {
      try {
        const response = await fetch('/sales/api/status', { headers: { accept: 'application/json' } });
        const result = await response.json();
        health = response.ok ? result : { error: true };
      } catch {
        health = { error: true };
      }
      for (const listener of healthListeners) listener(health);
    }

    /** 「连接状态」的侧栏图标：异常时右上角挂一个红点。 */
    function ConnGlyph(props) {
      const [value, setValue] = useState(health);
      useEffect(() => {
        healthListeners.add(setValue);
        void refreshHealth();
        const timer = window.setInterval(() => { void refreshHealth(); }, 60000);
        return () => {
          healthListeners.delete(setValue);
          window.clearInterval(timer);
        };
      }, []);
      const bad = value !== null && !healthOk(value);
      return h('span', { style: { position: 'relative', display: 'inline-flex' } },
        connIcon(props),
        bad && h('span', {
          style: {
            position: 'absolute', right: '-1px', top: '-1px', width: '6px', height: '6px',
            borderRadius: '50%', background: 'var(--dsw-alias-state-danger-primary,#ff7875)',
          },
        }));
    }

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

    async function wecomFollow(payload) {
      const response = await fetch('/api/sales/wecom-follow', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '企微客户操作失败');
      return data;
    }

    const button = (label, props = {}) => h('button', { className: 'sales-button', type: 'button', ...props }, label);
    const caption = (text, props = {}) => h('p', { className: 'sales-muted', ...props }, text);
    const status = stage => h('span', { className: 'sales-status', 'data-stage': stage }, stage);
    const resolveAgentName = (id, agents = []) => Array.isArray(agents) && agents.find(agent => agent.id === id)?.name ||
      (!id || /^P-/.test(id) ? '未知操作人' : id);
    const quietButton = (label, props = {}) => button(label, { className: 'sales-button sales-small-button', ...props });
    const stat = (label, value, note) => h('div', { className: 'sales-stat', key: label },
      h('span', null, label), h('strong', null, value), note && h('small', null, note));
    const eventLabel = { assign: '分派客资', follow: '记录跟进', import: '新增客户', handoff: '客户交接', grade: '调整等级',
      'purchase-grade': '事项评级', 'purchase-fact': '修改事项资料', 'purchase-decision': '确认购买事项',
      'queue-status': '更新状态', 'wecom-removed': '企微客户流失', 'wecom-restored': '企微客户恢复', 'identity-claim': '认领会话' };
    const queueLabels = { current: '全部在跟', first: '刚加上', following: '跟进中', reactivate: '待二次激活', closed: '已结束' };
    const inCurrentQueue = item => !['reactivate', 'closed'].includes(item.queueStatus);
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
    const reportHashes = ['#sales-daily', '#sales-feishu-master', '#sales-boss-board', '#sales-team', '#sales-reports', '#sales-settings'];
