    function ConnPanel() {
      const [state, setState] = useState(null);
      const [busy, setBusy] = useState(false);
      const [note, setNote] = useState(null);

      const load = async () => {
        setBusy(true);
        try {
          const response = await fetch('/sales/api/status');
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '读不到连接状态');
          setState(result);
          setNote(null);
        } catch (error) {
          setNote({ error: true, text: error.message });
        } finally {
          setBusy(false);
        }
      };

      useEffect(() => { void load(); }, []);

      const dot = ok => h('span', {
        className: 'sales-dot',
        'data-ok': ok ? 'true' : 'false',
        'aria-label': ok ? '正常' : '异常',
      });

      const row = (label, ok, main, sub) => h('div', { className: 'sales-conn-row' },
        dot(ok),
        h('div', { className: 'sales-conn-main' },
          h('strong', null, label),
          h('span', { className: 'sales-muted' }, main)),
        sub ? h('span', { className: 'sales-muted sales-conn-sub' }, sub) : null);

      const wecom = state?.wecom;
      const archive = state?.archive;
      const sync = state?.sync;
      const feishu = state?.feishu;

      return h('div', { className: 'sales-native' },
        h('style', null, styles),
        h('header', { className: 'sales-head' },
          h('div', null,
            h('div', { className: 'sales-label' }, '销售工作台 · 连接'),
            h('h1', null, '连接状态'),
            h('p', { className: 'sales-muted sales-statusbar' }, state
              ? '最近检查 ' + when(state.checkedAt)
              : '正在检查…'),
            note && h('p', { className: 'sales-muted sales-feedback sales-statusbar', 'data-error': note.error ? 'true' : 'false' }, note.text)),
          h('div', { className: 'sales-actions' },
            h('button', {
              className: 'sales-button sales-primary',
              disabled: busy,
              onClick: () => { void load(); },
            }, busy ? '检查中…' : '重新检查'))),
        h('div', { className: 'sales-conn' },
          h('section', { className: 'sales-conn-card' },
            h('h3', null, '企业微信'),
            row('接口令牌', Boolean(wecom?.token), wecom?.token ? '有效' : (wecom?.message || '未取得'),
              wecom?.corpId ? 'CorpID ' + wecom.corpId : null),
            row('客户联系权限', Boolean(wecom?.permission),
              wecom?.permission ? '已开通 · ' + (wecom.members ?? 0) + ' 名成员' : (wecom?.message || '未开通'),
              wecom?.code ? 'errcode ' + wecom.code : null),
            row('可信 IP', Boolean(wecom?.permission), wecom?.ip || '—', '企微看到的出口地址')),
          h('section', { className: 'sales-conn-card' },
            h('h3', null, '本地归档器'),
            row('服务', Boolean(archive?.online),
              archive?.online ? '运行中 · v' + (archive.version || '?') : '未运行',
              archive?.online ? null : '点「同步」会自动打开'),
            row('归档数据', (archive?.messages ?? 0) > 0,
              (archive?.conversations ?? 0) + ' 个会话 · ' + (archive?.messages ?? 0) + ' 条消息',
              archive?.lastAt ? '最近 ' + when(archive.lastAt) : null)),
          h('section', { className: 'sales-conn-card' },
            h('h3', null, '客户同步器'),
            row('进程', Boolean(sync?.running),
              sync?.running ? '运行中 · PID ' + sync.pid : '未运行',
              sync?.running ? '每 120 秒扫一次' : '插件重启会自动拉起'),
            row('基线', Boolean(sync?.baselineDone),
              sync?.baselineDone ? '已建立 · 存量 ' + (sync.seen ?? 0) + ' 位' : '未建立',
              (sync?.pending ?? 0) > 0 ? '待重试 ' + sync.pending + ' 位' : null),
            row('最近扫描', Boolean(sync?.lastScan), sync?.lastScan || '还没有扫描记录', null)),
          h('section', { className: 'sales-conn-card' },
            h('h3', null, '飞书'),
            h(FeishuConnectionDetails, { feishu }),
            row('客户记录', (feishu?.failed ?? 0) === 0,
              (feishu?.synced ?? 0) + ' 同步 / ' + (feishu?.leads ?? 0) + ' 企微客资',
              (feishu?.failed ?? 0) > 0 ? feishu.failed + ' 条异常' : null),
            row('最近写入', Boolean(feishu?.lastWrite), feishu?.lastWrite ? when(feishu.lastWrite) : '还没有写入', null))),
      );
    }

    // 设置页：把 CorpID / Secret 从 JSON 文件里解放出来
    const setStyles = `
      .sales-set { max-width: 720px; display: grid; gap: 18px; }
      .sales-set h3 { margin: 0 0 4px; font-size: 14px; font-weight: 600; }
      .sales-set p.hint { margin: 0; color: var(--dsw-alias-label-tertiary, #76768a); font-size: 12px; }
      .sales-set-field { display: grid; gap: 4px; }
      .sales-set-field label { font-size: 12px; color: var(--dsw-alias-label-secondary, #4a4a55); }
      .sales-set-input {
        width: 100%; box-sizing: border-box; padding: 7px 9px; font-size: 13px;
        border: 1px solid var(--dsw-alias-line-secondary, rgba(0,0,0,.15)); border-radius: 6px;
        background: var(--dsw-alias-bg-base, #fff); color: inherit; font-family: inherit;
      }
      .sales-set-input:disabled { opacity: .6; }
      .sales-set-actions { display: flex; gap: 8px; }
      .sales-set-btn {
        padding: 6px 14px; border-radius: 6px; font-size: 13px; cursor: pointer;
        border: 1px solid var(--dsw-alias-line-secondary, rgba(0,0,0,.15));
        background: transparent; color: inherit;
      }
      .sales-set-btn.primary {
        border-color: transparent; background: var(--dsw-alias-brand-primary, #3b82f6); color: #fff;
      }
      .sales-set-btn:disabled { opacity: .5; cursor: default; }
      .sales-set-note { font-size: 12px; padding: 8px 10px; border-radius: 6px; }
      .sales-set-note.ok { background: rgba(63,185,80,.12); color: var(--dsw-alias-state-success-primary, #1a7f37); }
      .sales-set-note.bad { background: rgba(255,120,117,.12); color: var(--dsw-alias-state-danger-primary, #cf222e); }
      .sales-set-note.info { background: var(--dsw-alias-bg-secondary, rgba(0,0,0,.04)); color: var(--dsw-alias-label-secondary, #4a4a55); }
      .sales-set-status { border: 1px solid var(--dsw-alias-line-secondary, rgba(0,0,0,.12)); border-radius: 8px; padding: 10px 12px; display: grid; gap: 4px; }
      .sales-set-row { display: flex; align-items: baseline; gap: 7px; font-size: 12px; }
      .sales-set-k { color: var(--dsw-alias-label-tertiary, #76768a); width: 66px; flex: none; }
      .sales-set-v { flex: 1; overflow-wrap: anywhere; }
      .sales-set-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
      .sales-set-steps { display: grid; gap: 3px; margin-top: 6px; }
      .sales-set-step { display: flex; align-items: baseline; gap: 6px; font-size: 12px; overflow-wrap: anywhere; }
    `;

    /** 设置页里的连接状态块：四行状态 + 一键连接。 */
    function StatusBlock() {
      const [status, setStatus] = useState(null);
      const [steps, setSteps] = useState([]);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);

      const load = async () => {
        try {
          const response = await fetch('/sales/api/status', { headers: { accept: 'application/json' } });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '读不到连接状态');
          setStatus(result);
          setError(null);
        } catch (caught) {
          setError(caught.message);
        }
      };

      useEffect(() => { void load(); }, []);

      const repair = async () => {
        setBusy(true);
        setSteps([]);
        setError(null);
        try {
          const response = await fetch('/sales/api/lead', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'repair' }),
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '连接失败');
          setSteps(result.repair?.steps || []);
          await load();
        } catch (caught) {
          setError(caught.message);
        } finally {
          setBusy(false);
        }
      };

      const wecom = status?.wecom;
      const archive = status?.archive;
      const sync = status?.sync;
      const feishuStat = status?.feishu;
      const green = 'var(--dsw-alias-state-success-primary, #3fb950)';
      const red = 'var(--dsw-alias-state-danger-primary, #ff7875)';

      const row = (key, ok, text) => h('div', { className: 'sales-set-row', key },
        h('span', { className: 'sales-set-dot', style: { background: ok ? green : red } }),
        h('span', { className: 'sales-set-k' }, key),
        h('span', { className: 'sales-set-v' }, text));

      return h('div', { className: 'sales-set' },
        h('div', null,
          h('h3', null, '连接状态'),
          h('p', { className: 'hint' }, '看四项连接通不通。改了配置先点「保存」，再点「一键连接」，会自动补齐并同步一次。')),

        h('div', { className: 'sales-set-status' },
          row('企业微信', Boolean(wecom?.token) && Boolean(wecom?.permission), status === null
            ? '检查中…'
            : (wecom?.token && wecom?.permission)
              ? '令牌有效 · ' + (wecom.members ?? 0) + ' 名成员'
              : (wecom?.message || '未连通')),
          row('归档器', Boolean(archive?.online), status === null
            ? '检查中…'
            : archive?.online
              ? (archive.conversations ?? 0) + ' 个会话 · ' + (archive.messages ?? 0) + ' 条'
              : '未运行'),
          row('同步器', Boolean(sync?.running), status === null
            ? '检查中…'
            : sync?.running
              ? 'PID ' + sync.pid + ' · 存量 ' + (sync.seen ?? 0) + ' 位'
              : '未运行'),
          row('飞书', (feishuStat?.failed ?? 0) === 0 && (feishuStat?.leads ?? 0) > 0,
            (feishuStat?.synced ?? 0) + ' 同步 / ' + (feishuStat?.leads ?? 0) + ' 客资')),

        status?.notifications && h('div', { className: 'sales-set-status' },
          h(NotificationLedger, { notifications: status.notifications, denied: sync?.noContactPermission,
            employees: status.collectionEmployees, analysisCalls: status.analysisCalls, feishu: feishuStat, intake: status.intake })),

        steps.length > 0 && h('div', { className: 'sales-set-steps' },
          steps.map(step => h('div', { className: 'sales-set-step', key: step.key },
            h('span', { className: 'sales-set-dot', style: { background: step.ok ? green : red } }),
            h('span', null, step.text)))),

        error && h('div', { className: 'sales-set-note bad' }, error),

        h('div', { className: 'sales-set-actions' },
          h('button', { className: 'sales-set-btn primary', disabled: busy, onClick: repair }, busy ? '连接中…' : '一键连接'),
          h('button', { className: 'sales-set-btn', disabled: busy, onClick: load }, '刷新状态')));
    }

    function WeComSettings() {
      const [form, setForm] = useState(null);
      const [busy, setBusy] = useState(false);
      const [note, setNote] = useState(null);

      const loadConfig = async () => {
        try {
          const response = await fetch('/sales/api/config', { headers: { accept: 'application/json' } });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || '读不到配置');
          setForm({
            corpId: result.corpId || '',
            secret: '',
            secretMasked: result.secretMasked || '',
            hasSecret: Boolean(result.hasSecret),
            intervalSec: result.intervalSec ?? 60,
            egressIp: result.egressIp || '',
            path: result.path || '',
            notify: result.notify,
          });
        } catch (error) {
          setNote({ tone: 'bad', text: error.message });
        }
      };

      useEffect(() => { void loadConfig(); }, []);

      const post = async body => {
        const response = await fetch('/sales/api/lead', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || '操作失败');
        return result;
      };

      const save = async () => {
        setBusy(true);
        setNote(null);
        try {
          const result = await post({
            action: 'save-config',
            corpId: form.corpId,
            secret: form.secret,
            intervalSec: Number(form.intervalSec) || 60,
            egressIp: form.egressIp,
          });
          const restarted = result.restarted;
          setForm(prev => ({ ...prev, secret: '', secretMasked: result.config?.secretMasked || prev.secretMasked, hasSecret: true }));
          setNote({
            tone: 'ok',
            text: '已保存' + (restarted?.running ? ' · 同步器已重启 PID ' + restarted.pid : '') + '，点「检查连接」确认能拿到令牌',
          });
        } catch (error) {
          setNote({ tone: 'bad', text: error.message });
        } finally {
          setBusy(false);
        }
      };

      const test = async () => {
        setBusy(true);
        setNote(null);
        try {
          const result = await post({ action: 'test-config', corpId: form.corpId, secret: form.secret });
          const probe = result.probe || {};
          if (probe.ok) {
            setNote({ tone: 'ok', text: '连接正常 · 已开通客户联系权限 · ' + (probe.members ?? 0) + ' 名成员' });
          } else if (probe.stage === 'permission') {
            setNote({ tone: 'bad', text: '令牌有效，但客户联系权限未开通（errcode ' + (probe.code ?? '?') + '）· 需要主管理员授权' });
          } else if (probe.stage === 'token') {
            setNote({ tone: 'bad', text: '令牌拿不到：' + (probe.message || '未知错误') });
          } else {
            setNote({ tone: 'bad', text: probe.message || '配置不完整' });
          }
        } catch (error) {
          setNote({ tone: 'bad', text: error.message });
        } finally {
          setBusy(false);
        }
      };

      if (form === null) {
        return h('div', { className: 'sales-set' },
          h('style', null, setStyles),
          h('p', { className: 'hint' }, note?.text || '正在读取配置…'));
      }

      return h('div', { className: 'sales-set' },
        h('style', null, setStyles),
        h(StatusBlock),
        form.notify && h(NotificationSettings, { initial: form.notify }),
        h('div', null,
          h('h3', null, '企微接入'),
          h('p', { className: 'hint' },
            '填企业的 CorpID 与自建应用 Secret。保存后同步器会自动重启，用 Secret 换 access_token 去拉外部联系人。')),

        h('div', { className: 'sales-set-field' },
          h('label', null, '企业 ID（CorpID）'),
          h('input', {
            className: 'sales-set-input',
            value: form.corpId,
            placeholder: 'ww********',
            spellCheck: false,
            onChange: event => { const value = event.target.value; setForm(prev => ({ ...prev, corpId: value })); },
          })),

        h('div', { className: 'sales-set-field' },
          h('label', null, '自建应用 Secret'),
          h('input', {
            className: 'sales-set-input',
            type: 'password',
            value: form.secret,
            placeholder: form.hasSecret ? '已保存 ' + form.secretMasked + '（留空表示不修改）' : '粘贴应用的 Secret',
            spellCheck: false,
            onChange: event => { const value = event.target.value; setForm(prev => ({ ...prev, secret: value })); },
          })),

        h('div', { className: 'sales-set-field' },
          h('label', null, '出口 IP（可选，用于企微「企业可信 IP」）'),
          h('input', {
            className: 'sales-set-input',
            value: form.egressIp,
            placeholder: '例如 218.18.130.55',
            spellCheck: false,
            onChange: event => { const value = event.target.value; setForm(prev => ({ ...prev, egressIp: value })); },
          })),

        h('div', { className: 'sales-set-field' },
          h('label', null, '轮询间隔（秒）'),
          h('input', {
            className: 'sales-set-input',
            type: 'number',
            min: 30,
            max: 3600,
            value: form.intervalSec,
            onChange: event => { const value = event.target.value; setForm(prev => ({ ...prev, intervalSec: value })); },
          })),

        h('div', { className: 'sales-set-actions' },
          h('button', { className: 'sales-set-btn primary', disabled: busy, onClick: save }, busy ? '处理中…' : '保存'),
          h('button', { className: 'sales-set-btn', disabled: busy, onClick: test }, '检查连接')),

        note && h('div', { className: 'sales-set-note ' + note.tone }, note.text),

        h('p', { className: 'hint' }, '配置文件：' + form.path));
    }

    // 悬浮状态卡：常驻在界面上，一眼看出四条链路通不通，点开才看细节
