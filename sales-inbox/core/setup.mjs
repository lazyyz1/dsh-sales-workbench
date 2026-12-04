import { isIP } from 'node:net';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createFeishuApi } from '../feishu-api.mjs';
import { createWeComContactApi, trustedIpFix, trustedIpMessage } from '../wecom-contact-api.mjs';
import { validChatId } from '../feishu-notify.mjs';
import { SandboxBlocked } from '../sandbox.mjs';
import { feishuCallbackPath } from './feishu-oauth.mjs';
import { reconcileSetupTables } from './setup-tables.mjs';
import { staffQr } from './staff-qr.mjs';
import { publicHttpsOrigin } from './trusted-web.mjs';

const definitions = {
  feishu: ['公司飞书', [['token', '能取到访问凭证'], ['tenant', '本公司租户'], ['callback', '登录回调可用']]],
  wecom: ['企业微信', [['token', '能取到访问凭证'], ['ip', '可信 IP'], ['members', '成员客户联系权限']]],
  tables: ['飞书表格', [['customers', '客户主表'], ['daily', '人员日报表'], ['first-response', '首响字段']]],
  notify: ['消息提醒', [['bot', '机器人在播报群'], ['send', '群状态与发言权限'], ['mentions', '自动识别群成员 @']]],
  model: ['AI 模型', [['call', '模型测试调用']]],
  staff: ['员工开通', [['installer', '安装引导页正在监听'], ['package', '安装包与证书可用']]],
};
const summaries = { ok: '已通过检测', warn: '有事项需要核对', error: '有项目未通过检测', todo: '还没有检测' };
const aggregate = checks => ['error', 'warn', 'todo', 'ok'].find(status => checks.some(check => check.status === status)) || 'todo';
const groupName = '销售首响播报';
const timeoutText = '检测超时，请重试';
const memberFix = '企微管理后台 → 客户与上下游 → 客户联系 → 权限配置 → 使用范围，加入这些成员后重试。';
const requestError = (status, code, error) => Object.assign(new Error(error), { status, code });
const check = (status, message, fix) => ({ status, message, ...(fix && { fix }) });
const label = (key, label, type, value, help, required = true, options = []) => ({
  key, label, type, value: type === 'secret' ? { set: Boolean(value) } : value ?? '', help, required, options,
});
const tokenText = value => /^[\w-]{1,128}$/.test(value || '');
const text = value => typeof value === 'string' ? value.trim() : '';
const supportedActions = ['save', 'check', 'provision-tables', 'list-groups', 'select-group', 'create-group', 'test-notify'];

export function createSetup({ config, storage, sandbox, fetchImpl, gatewayConfig, staffInstaller, publicOrigin, readSyncState,
  accounts, wecomLoginConfig, notifySettings, notificationApplication, targets, onWorkerChange, loginReady, model, modelKey, now, timeout = 19500 }) {
  const active = new Set();
  const versionKey = randomBytes(32);
  const history = storage.doc('setup-checks');
  const explicitTables = () => targets && !targets.legacyEnabled();
  const specsFor = id => id === 'tables' && explicitTables()
    ? [['customers', '客户跟进总表'], ['daily', '人员日报表'], ['writable', '总表编辑权限']]
    : definitions[id][1];
  const required = ['feishu', 'wecom', 'tables'];
  function checkScope(id) {
    const { appId, appSecret, base, masterTable, wecomTable, dailyTable } = config.get('feishu') || {};
    const { corpId, secret } = config.get('worker') || {};
    const { agentId, agentSecret } = config.get('login') || {};
    const identity = id === 'feishu' ? [appId, appSecret, config.get('company')?.tenantKey, config.get('oauth'), config.get('loginFeishu')] :
      id === 'wecom' ? [corpId, secret, agentId, agentSecret] : [appId, appSecret, base, masterTable, wecomTable, dailyTable, config.get('dossier'), config.get('feishuTargets'), config.get('company')?.tenantKey];
    return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  }
  function savedFor(id) {
    const saved = history.get(id);
    return !required.includes(id) || saved?.scope === checkScope(id) ? saved : undefined;
  }
  const installerChecks = installer => ({
    installer: installer.listening ? check('ok', '员工安装引导页正在办公内网监听') :
      installer.delivery.state === 'ready' ? check('ok', '员工可从团队工作台下载 Windows ZIP') :
        check('error', '安装入口尚未就绪', '请核对工作台 HTTPS 地址和内网安装端口。'),
    package: installer.delivery.state === 'ready' ? check('ok', '已校验安装包版本 ' + installer.delivery.version) :
      check('error', installer.delivery.message, '请检查发布目录及工作台 HTTPS 地址。'),
  });
  const trustedIp = () => {
    const state = readSyncState().trustedIp;
    return state?.corpId === config.get('worker')?.corpId ? state : undefined;
  };
  const originFor = request => {
    const configured = gatewayConfig()?.origin.origin || publicHttpsOrigin(publicOrigin || config.get('feishu')?.publicOrigin);
    if (configured) return new URL(configured);
    const local = new URL(request.url);
    return ['127.0.0.1', 'localhost', '[::1]'].includes(local.hostname) ? new URL(local.origin) : null;
  };
  function step(id, request) {
    const [title] = definitions[id];
    const specs = specsFor(id);
    const feishu = config.get('feishu') || {};
    const worker = config.get('worker') || {};
    const login = config.get('login') || {};
    const origin = originFor(request);
    const installer = id === 'staff' ? staffInstaller.status() : null;
    const callback = origin ? new URL(feishuCallbackPath, origin).href : '';
    const wecomCallback = wecomLoginConfig().redirectUrl || (origin?.protocol === 'https:' ? new URL('/sales/wecom-return', origin).href : '');
    const copy = [];
    const actions = [];
    let fields = [];
    const saved = storage.readOnly && !storage.sqlite ? undefined : savedFor(id);
    if (id === 'feishu') {
      fields = [
        label('appId', 'App ID', 'text', feishu.appId, '企业自建应用的 App ID。'),
        label('appSecret', 'App Secret', 'secret', feishu.appSecret, '留空会保留现有密钥。'),
        label('tenantKey', '公司租户标识', 'text', config.get('company')?.tenantKey, '检测成功时可自动识别。', false),
        label('publicOrigin', '员工访问地址', 'text', feishu.publicOrigin, '已有可访问的 HTTPS 域名时填写，例如 https://sales.example.com。', false),
      ];
      copy.push({ label: '登录回调地址', value: callback });
    } else if (id === 'wecom') {
      fields = [
        label('corpId', '企业 ID', 'text', worker.corpId, '企业微信管理后台的企业 ID。'),
        label('secret', '客户联系 Secret', 'secret', worker.secret, '用于读取客户及跟进成员。'),
        label('egressIp', '出口 IP', 'text', worker.egressIp, '用于企业微信的企业可信 IP。', false),
        label('intervalSec', '轮询间隔（秒）', 'number', worker.intervalSec ?? 60, '可设置为 30 到 3600 秒。'),
        label('agentId', '自建应用 AgentId', 'text', login.agentId, '用于员工企业微信扫码绑定。', false),
        label('agentSecret', '自建应用 Secret', 'secret', login.agentSecret, '留空会保留现有密钥。', false),
      ];
      copy.push({ label: '当前出口 IP', value: trustedIp()?.ip || worker.egressIp || '' }, { label: '企微回调地址', value: wecomCallback });
    } else if (id === 'tables') {
      actions.push({ id: 'provision-tables', label: explicitTables() ? '补齐表格字段' : '自动创建表格' });
    } else if (id === 'notify') {
      const notify = notifySettings.view();
      const { chatId, dailyChatId, stages, followupStages } = notify;
      const groups = (saved?.groups || []).map(row => ({ value: row.chatId, label: row.name }));
      for (const target of [chatId, dailyChatId, notify.lineChatIds?.b, notify.lineChatIds?.c]) {
        if (target && !groups.some(row => row.value === target)) groups.unshift({ value: target, label: '已选飞书群' });
      }
      fields = [
        label('channel', '通知通道', 'select', notify.channel, '飞书超时提醒发送到配置的群。', false,
          [{ value: 'feishu', label: '飞书群机器人' }, { value: 'wecom', label: '企微应用（可选）' }]),
        label('collectorMode', '采集模式', 'select', notify.collectorMode, '', false,
          [{ value: 'daily_once', label: '每日定时采集' }, { value: 'realtime', label: '实时采集' }]),
        label('dailyCollectAt', '每日采集时间', 'time', notify.dailyCollectAt, '按北京时间执行。'),
        label('catchupMissedDay', '补采错过的采集', 'toggle', notify.catchupMissedDay, '', false),
        label('firstResponseAlerts', '开启首响超时提醒', 'toggle', notify.firstResponseAlerts, '', false),
        label('followupResponseAlerts', '开启跟进未回复提醒', 'toggle', notify.followupResponseAlerts, '', false),
        label('start', '上班时间', 'time', notify.start, '从上班时间开始累计等待时长。'),
        label('end', '下班时间', 'time', notify.end, '下班后暂停计时，到下一个工作时段继续。'),
        ...stages.map((value, index) => label('minutes' + (index + 1), '首响第 ' + (index + 1) + ' 档（分钟）', 'number', value,
          index === 2 ? '提醒负责人和在群内的主管。' : '提醒负责人。')),
        ...followupStages.map((value, index) => label('followupMinutes' + (index + 1), '跟进未回复第 ' + (index + 1) + ' 档（分钟）', 'number', value, '提醒负责人。')),
        label('chatId', '超时提醒播报群', 'select', chatId, '开启飞书超时播报时必选。', notify.enabled && notify.channel === 'feishu',
          [{ value: '', label: '请选择群' }, ...groups]),
        label('dailyChatId', '日报上传播报群', 'select', dailyChatId, '可以与超时提醒共用同一个群。', false,
          [{ value: '', label: '不发送日报播报' }, ...groups]),
        ...[['b', 'B 端群'], ['c', 'C 端群']].map(([line, name]) => label(line + 'ChatId', name, 'select', notify.lineChatIds?.[line],
          '新客提醒和日报按销售所属业务线分群。', false, [{ value: '', label: '不单独分群' }, ...groups])),
        label('enabled', '开启超时提醒播报', 'toggle', notify.enabled, '重新开启后，只播报新的等待轮次。', false),
      ];
      if (notify.enabledAt) copy.push({ label: '提醒启用时间', value: notify.enabledAt });
      if (notify.deliveryEnabledAt) copy.push({ label: '播报生效时间', value: notify.deliveryEnabledAt });
      actions.push({ id: 'list-groups', label: '读取飞书群' }, { id: 'create-group', label: '创建销售首响播报群' },
        { id: 'test-notify', label: '发送群通知验证卡', disabled: !chatId });
    } else if (id === 'model') {
      fields = [
        label('apiKey', 'API Key', 'secret', modelKey(), '留空继续使用当前模型密钥。'),
        label('model', '模型名', 'text', model(), '输入 DeepSeek 模型名称。'),
      ];
    } else {
      if (installer.guide) copy.push({ label: '员工安装链接', value: installer.guide.url });
      if (installer.thumbprint) copy.push({ label: '办公室根证书指纹', value: installer.thumbprint });
      if (installer.installerSha256) copy.push({ label: '安装文件 SHA-256', value: installer.installerSha256 });
    }
    const live = installer ? installerChecks(installer) : id === 'wecom' && trustedIp()?.status === 'blocked'
      ? { ip: check('error', trustedIpMessage(trustedIp().ip), trustedIpFix) } : {};
    const checks = specs.map(([key, title]) => ({ id: key, label: title,
      ...(live[key] || saved?.checks?.[key] || check('todo', '请运行检测')) }));
    const status = aggregate(checks);
    return { id, title, status, summary: summaries[status], fields, copy, checks, actions, version: versionFor(id),
      ...(id === 'notify' && saved?.notificationCheck && { notificationCheck: saved.notificationCheck }),
      ...(installer && { qr: installer.guide ? staffQr(installer.guide.url) : '' }) };
  }

  function versionFor(id) {
    const sections = { feishu: ['feishu', 'company', 'loginFeishu'], wecom: ['worker', 'login'],
      notify: ['worker', 'feishu'], model: ['model'], tables: ['feishu', 'dossier', 'feishuTargets', 'company'], staff: ['feishu', 'worker', 'login'] };
    return createHmac('sha256', versionKey).update(JSON.stringify(sections[id].map(section => config.get(section)))).digest('hex');
  }

  function requireVersion(id, version) {
    if (version !== versionFor(id)) throw requestError(409, 'CONFIG_CHANGED', '配置已变化，请重新打开设置后核对修改');
  }

  function save(id, body, request) {
    const worker = config.stored('worker') || {};
    const values = body.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw requestError(400, 'INVALID_VALUES', '请填写设置项');
    const allowed = step(id, request).fields;
    for (const [key, value] of Object.entries(values)) {
      const field = allowed.find(field => field.key === key);
      if (!field || (field.type === 'toggle' ? typeof value !== 'boolean' :
        field.type === 'number' ? !(typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value)) :
          typeof value !== 'string' || value.length > 4096)) throw requestError(400, 'INVALID_VALUES', '设置字段或格式有误');
    }
    function apply(section, keys) {
      const state = { ...config.stored(section) };
      for (const key of keys) if (Object.hasOwn(values, key) &&
        (text(values[key]) || !allowed.some(field => field.key === key && field.type === 'secret'))) state[key] = text(values[key]);
      return state;
    }
    if (id === 'feishu') {
      const feishu = apply('feishu', ['appId', 'appSecret', 'publicOrigin']);
      if (feishu.publicOrigin) {
        const url = URL.parse(feishu.publicOrigin);
        if (url?.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
          throw requestError(400, 'INVALID_ORIGIN', '员工访问地址须为 HTTPS 域名，不带子路径');
        }
        feishu.publicOrigin = url.origin;
      }
      if (Object.hasOwn(values, 'appId') || text(values.appSecret)) feishu.useForLogin = true;
      const company = apply('company', ['tenantKey']);
      if (feishu.appId && !/^cli_[A-Za-z0-9]+$/.test(feishu.appId) ||
          company.tenantKey && !tokenText(company.tenantKey)) throw requestError(400, 'INVALID_FEISHU', '飞书 App ID 或租户标识格式有误');
      config.setMany({ feishu, company, ...(feishu.useForLogin && { loginFeishu: null }) });
      for (const key of ['tables', 'notify', 'staff']) history.delete(key);
    } else if (id === 'wecom') {
      const next = apply('worker', ['corpId', 'secret', 'egressIp']);
      if (Object.hasOwn(values, 'intervalSec')) {
        const seconds = Number(values.intervalSec);
        if (!Number.isInteger(seconds) || seconds < 30 || seconds > 3600) throw requestError(400, 'INVALID_WECOM', '轮询间隔须为 30 到 3600 秒的整数');
        next.intervalSec = seconds;
      }
      const login = apply('login', ['agentId', 'agentSecret']);
      const origin = originFor(request);
      if (origin?.protocol === 'https:' && !origin.port && origin.hostname.includes('.')) {
        login.redirectUrl ||= new URL('/sales/wecom-return', origin).href;
      }
      if (next.corpId && !/^ww[A-Za-z0-9]+$/.test(next.corpId) || login.agentId && !/^\d{5,20}$/.test(login.agentId)) {
        throw requestError(400, 'INVALID_WECOM', '企微企业 ID 或应用 AgentId 格式有误');
      }
      config.setMany({ worker: next, login });
      onWorkerChange();
      history.delete('staff');
    } else if (id === 'notify') {
      const { bChatId, cChatId, ...fields } = values;
      if (bChatId !== undefined || cChatId !== undefined) {
        fields.lineChatIds = { ...(bChatId !== undefined && { b: bChatId }), ...(cChatId !== undefined && { c: cChatId }) };
      }
      notifySettings.save(fields, originFor(request));
    } else if (id === 'model') {
      config.setMany({ model: apply('model', ['apiKey', 'model']) });
    }
    if (id === 'notify') history.set(id, { groups: history.get(id)?.groups });
    else history.delete(id);
    return step(id, request);
  }

  async function run(id, action, request, operation) {
    if (active.has(id)) throw requestError(409, 'CHECK_RUNNING', '该步骤正在检测，请稍后重试');
    active.add(id);
    const signaller = new AbortController();
    let timer;
    const checks = {};
    const update = (key, status, message, fix) => {
      if (!signaller.signal.aborted) checks[key] = check(status, message, fix);
    };
    const old = history.get(id);
    const tableScope = id === 'tables' && explicitTables() ? checkScope(id) : null;
    try {
      const job = Promise.resolve().then(() => operation(signaller.signal, update));
      const result = await Promise.race([job, new Promise(resolve => {
        timer = setTimeout(() => {
          signaller.abort(id === 'model' ? new DOMException(timeoutText, 'TimeoutError') : undefined);
          for (const [key] of specsFor(id)) checks[key] ??= check('error', timeoutText);
          resolve(null);
        }, timeout);
      })]);
      history.set(id, { ...old, checks, ...(required.includes(id) && { scope: tableScope || checkScope(id) }),
        ...(id === 'notify' && { notificationCheck: result?.notificationCheck }),
        ...(result?.groups && { groups: result.groups }) });
      return result?.groups && result.list ? { groups: result.groups } : step(id, request);
    } catch (error) {
      if (['DUPLICATE_GROUP', 'INVALID_GROUP', 'CONFIG_CHANGED'].includes(error.code)) throw error;
      let message = '检测未通过，请核对应用配置与平台权限';
      if (Number.isFinite(error.code)) message = '平台未通过检测，错误码 ' + error.code;
      if (error instanceof SandboxBlocked) message = '这项检测被拦下了';
      if (['MODEL_LIMIT', 'MODEL_PAUSED'].includes(error.code)) message = error.message;
      for (const [key] of specsFor(id)) checks[key] ??= check('error', message);
      history.set(id, { ...old, checks, ...(id === 'notify' && { notificationCheck: null }), ...(required.includes(id) && { scope: tableScope || checkScope(id) }) });
      if (action === 'list-groups') {
        throw requestError(error instanceof SandboxBlocked ? 409 : 502, error instanceof SandboxBlocked ? 'SANDBOX_BLOCKED' : 'GROUP_LIST_FAILED', message);
      }
      return step(id, request);
    } finally {
      clearTimeout(timer);
      signaller.abort();
      active.delete(id);
    }
  }

  const scopedFetch = signal => (resource, init = {}) => {
    signal.throwIfAborted();
    return fetchImpl(resource, { ...init, signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal });
  };
  const clientOptions = signal => ({ fetchImpl: scopedFetch(signal), sleep: ms => delay(ms, undefined, { signal }), now });
  const feishuApi = signal => createFeishuApi({ ...config.get('feishu'), ...clientOptions(signal), sandbox });
  function selectGroup(chatId, version) {
    requireVersion('notify', version);
    if (!validChatId(chatId)) throw requestError(400, 'INVALID_GROUP', '请选择有效的飞书群');
    notifySettings.save({ chatId });
    history.set('notify', { groups: history.get('notify')?.groups });
  }

  async function testStep(id, request, signal, update, action, version) {
    const worker = config.get('worker') || {};
    const origin = originFor(request);
    if (id === 'feishu') {
      const api = feishuApi(signal);
      await api.accessToken();
      update('token', 'ok', '已取得应用访问凭证');
      const { data } = await api.authorized('/tenant/v2/tenant/query');
      const tenant = data?.tenant?.tenant_key;
      const company = config.get('company');
      if (!tokenText(tenant)) update('tenant', 'error', '飞书未返回公司租户标识，请检查应用的企业信息权限');
      else if (company?.tenantKey && company.tenantKey !== tenant) update('tenant', 'error', '这个应用不属于当前配置的公司租户');
      else {
        signal.throwIfAborted();
        if (!company?.tenantKey) config.setMany({ company: { ...company, tenantKey: tenant } });
        update('tenant', 'ok', '应用属于公司飞书租户');
      }
      const oauth = config.get('oauth');
      const usingScan = !oauth && await loginReady();
      update('callback', usingScan ? 'ok' : origin?.protocol === 'https:' && oauth ? 'warn' : 'error',
        usingScan ? '已启用公司飞书扫码登录，可直接在办公室使用' : oauth && origin?.protocol === 'https:'
          ? '请在飞书后台登记 HTTPS 回调后验证一次登录'
          : '请配置公司飞书扫码登录应用', oauth ? '飞书开放平台 → 应用 → 安全设置 → 重定向 URL。' : undefined);
    } else if (id === 'wecom') {
      if (!worker.corpId || !worker.secret) throw new Error('请先保存企微应用凭据');
      const client = createWeComContactApi(worker, clientOptions(signal));
      let ip = worker.egressIp || '';
      try {
        await client.accessToken();
        update('token', 'ok', '已取得客户联系凭证');
        const result = await client.get('/externalcontact/get_follow_user_list');
        if (!Array.isArray(result.follow_user)) throw new Error('没有收到可用的成员清单');
        update('ip', 'ok', '企微已接受当前出口请求');
        if (!ip && !sandbox.settings().enabled) {
          try {
            const response = await scopedFetch(signal)('https://api.ipify.org', { redirect: 'error', signal: AbortSignal.timeout(2500) });
            const address = (await response.text()).trim();
            if (response.ok && isIP(address)) ip = address;
          } catch (error) {
            if (signal.aborted) throw error;
          }
        }
        const known = new Map(accounts.members().filter(row => row.status === 'active').flatMap(row =>
          row.wecomAccounts.filter(account => account.corpId === worker.corpId).map(account => [account.userId, account.name || row.name])));
        const state = readSyncState();
        for (const userId of state.members || []) if (!known.has(userId)) known.set(userId, state.memberNames?.[userId] || userId);
        const authorized = new Set(result.follow_user);
        const missing = new Set([...known].filter(([userId]) => userId && !authorized.has(userId)).map(([, name]) => name));
        for (const warning of Object.values(state.memberWarnings || {})) {
          if (Number(warning.code) === 84061 && warning.userId) missing.add(known.get(warning.userId) || state.memberNames?.[warning.userId] || warning.userId);
        }
        update('members', missing.size ? 'warn' : authorized.size ? 'ok' : 'warn', missing.size
          ? '缺少客户联系权限（含 84061）：' + [...missing].join('、')
          : authorized.size ? '已读取客户联系授权成员' : '企微还未返回客户联系授权成员', missing.size || !authorized.size ? memberFix : undefined);
        const login = config.get('login');
        if (login?.agentSecret) {
          await createWeComContactApi({ ...worker, secret: login.agentSecret }, clientOptions(signal)).accessToken();
          update('token', 'ok', '客户联系及自建应用凭证均有效');
        }
      } catch (error) {
        if (error.code === 60020) {
          ip = error.egressIp || ip;
          update('ip', 'error', trustedIpMessage(ip), trustedIpFix);
        } else if (error.code === 84061) {
          update('members', 'error', '应用缺少客户联系权限（84061）', memberFix);
        } else if (!(error instanceof SandboxBlocked)) {
          update('token', 'error', '企微未接受凭据或应用权限不足，请核对对应 Secret');
        }
        throw error;
      } finally {
        if (!signal.aborted && ip && ip !== worker.egressIp) config.setMany({ worker: { ...config.stored('worker'), egressIp: ip } });
      }
    } else if (id === 'tables') {
      const problems = await reconcileSetupTables({ api: feishuApi(signal), config, targets, provision: action === 'provision-tables', signal });
      specsFor('tables').forEach(([key], i) => update(key, problems[i] ? 'warn' : 'ok',
        problems[i] || (key === 'writable' ? '应用具有多维表格编辑权限' : '字段齐全且类型正确')));
    } else if (id === 'notify') {
      const listed = await notifySettings.groups();
      let groups = listed.map(row => ({ chatId: row.id, name: row.name }));
      signal.throwIfAborted();
      if (action === 'list-groups') {
        const selected = worker.notify?.feishu?.chatId;
        update('bot', selected && groups.some(row => row.chatId === selected) ? 'ok' : 'todo', '已读取机器人可见的播报群');
        update('send', 'todo', '保存播报群后可检测群状态和权限');
        return { groups, list: true };
      }
      if (action === 'create-group') {
        requireVersion('notify', version);
        const found = groups.filter(row => row.name === groupName);
        if (found.length > 1) throw requestError(409, 'DUPLICATE_GROUP', '存在多个同名播报群，请手动选择');
        const id = found[0]?.chatId || (await notificationApplication().authorized('/im/v1/chats', { method: 'POST',
          payload: { name: groupName, chat_mode: 'group', chat_type: 'private' } })).data?.chat_id;
        signal.throwIfAborted();
        selectGroup(id, version);
        if (!found.length) groups = [...groups, { chatId: id, name: groupName }];
        update('bot', 'ok', '已选定销售首响播报群');
        update('send', 'todo', '点检测读取群状态和权限');
        return { groups };
      }
      const result = await notifySettings.check({}, listed);
      const checked = result.groups.length > 0;
      const bot = checked && result.groups.every(row => row.botInGroup);
      update('bot', bot ? 'ok' : 'error', bot ? '机器人已在选中的播报群' : '请先选择机器人可访问的群');
      update('send', result.ok ? 'ok' : bot ? 'error' : 'todo', result.ok ? '群可用，群发言权限为所有成员' : result.summary);
      if (bot) update('mentions', result.groups.every(row => row.mentions.every(match => match.inGroup)) ? 'ok' : 'warn', result.summary);
      return { groups, notificationCheck: result };
    } else if (id === 'model') {
      const key = modelKey();
      if (!key) throw new Error('尚未配置模型密钥');
      const response = await scopedFetch(signal)('https://api.deepseek.com/chat/completions', { method: 'POST',
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        body: JSON.stringify({ model: model(), thinking: { type: 'disabled' }, max_tokens: 32,
          messages: [{ role: 'user', content: '请回复 OK' }] }) });
      const data = await response.json();
      if (!response.ok || !data.choices?.[0]?.message?.content) throw new Error('模型未返回可用结果');
      update('call', 'ok', '模型已返回测试结果');
    } else {
      for (const [key, value] of Object.entries(installerChecks(staffInstaller.status()))) {
        update(key, value.status, value.message, value.fix);
      }
    }
  }

  const complete = () => !storage.readOnly && trustedIp()?.status !== 'blocked' &&
    required.every(id => {
      const saved = savedFor(id);
      return specsFor(id).every(([key]) => saved?.checks?.[key]?.status === 'ok');
    }) &&
    staffInstaller.status().delivery.state === 'ready';
  return {
    complete,
    view(request) {
      const steps = Object.keys(definitions).map(id => step(id, request));
      return { overall: aggregate(steps), sandbox: sandbox.settings().enabled, steps };
    },
    async handle(request, body, actorId) {
      const { action } = body || {};
      if (!supportedActions.includes(action)) throw requestError(400, 'INVALID_ACTION', '请选择有效的设置操作');
      const id = action === 'provision-tables' ? 'tables' : ['list-groups', 'select-group', 'create-group', 'test-notify'].includes(action) ? 'notify' : body.step;
      if (!Object.hasOwn(definitions, id)) throw requestError(400, 'INVALID_STEP', '找不到这个设置步骤');
      if (action === 'test-notify') {
        if (body.version !== undefined) requireVersion(id, body.version);
        return notifySettings.testNotify(actorId);
      }
      if (action === 'save' || action === 'select-group') {
        if (active.has(id)) throw requestError(409, 'CHECK_RUNNING', '该步骤正在检测，请稍后重试');
        requireVersion(id, body.version);
        if (action === 'save') return save(id, body, request);
        selectGroup(body.chatId, body.version);
        return step(id, request);
      }
      if (action === 'create-group' || body.version !== undefined) requireVersion(id, body.version);
      return run(id, action, request, (signal, update) => testStep(id, request, signal, update, action, body.version));
    },
  };
}
