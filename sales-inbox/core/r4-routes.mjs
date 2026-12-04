import { readBody, reply } from './http.mjs';
import { RequestError } from './request-error.mjs';
import { wecomBindingStatus, wecomMismatchMessage } from '../people.mjs';
import { collectorStatuses } from '../collector/protocol.mjs';
import { assertActorCurrent, can, withBrowserWrite } from './authorization.mjs';

const names = {
  'connection-status': ['GET', 'POST'], 'team-login': ['GET', 'POST'],
  'first-backfill': ['GET'], 'first-backfill-team': ['GET', 'POST'], 'session-info': ['GET'], setup: ['GET', 'POST'], 'ai-shadow': ['GET', 'POST'], onboarding: ['GET'],
  'business-profile': ['GET', 'POST'], 'behavior-quality': ['GET', 'POST'], 'boss-radar': ['GET', 'POST'],
};
const errorReply = (status, error, code) => reply(status, { error, code });
export const isR4Endpoint = name => Object.hasOwn(names, name);

export function createR4Routes({ teamMembers = () => [], leadsFor = () => [], setup, sandbox, ai, devices, firstBackfill, staffInstaller, accounts, wecomLogin, storage, logger, profile, quality, connectionStatus, connect, teamLogin }) {
  const sessionInfo = role => ({ sandbox: sandbox.settings().enabled, role, setupComplete: setup.complete() });
  function onboarding(session, request) {
    const person = session?.person || accounts.members().find(row => row.role === 'admin' && row.status === 'active');
    const binding = session ? wecomLogin.status(session) : { bindingStatus: wecomBindingStatus(person) };
    const status = binding.bindingStatus;
    const query = new URL(request.url).searchParams;
    const pairId = query.get('collectorPair');
    const installId = query.get('install');
    const inline = installId && session ? devices.installProgress(installId, person.id, session.key) : null;
    const id = inline ? (inline.phase === 'expired' ? null : installId) : pairId || query.get('device');
    const ownDevices = person ? devices.list(person.id).filter(row => row.state !== 'revoked') : [];
    const tenant = session?.actor?.tenantId || person?.feishu_tenant;
    const batch = person && firstBackfill?.get(tenant, person.id);
    const current = ownDevices.find(row => row.id === id) || (!id && !inline &&
      (ownDevices.find(row => row.id === batch?.device) ||
       ownDevices.filter(row => Number.isFinite(row.pairedAt)).sort((a, b) => b.pairedAt - a.pairedAt)[0]));
    let pairing;
    if (!current && !inline && pairId && session) {
      try { pairing = devices.pairing(pairId, person.id, false, session.key); }
      catch (error) { if (![404, 410].includes(error.status)) throw error; }
    }
    if (inline?.phase === 'confirm') pairing = inline;
    const installed = Boolean(current || pairing);
    const collected = status === 'verified' && (batch ? !firstBackfill.active(batch) : Number.isFinite(current?.firstSuccessAt));
    const archiveReady = collected || status === 'verified' && ['organising', 'ready-for-review'].includes(batch?.state);
    const installation = staffInstaller.status().delivery;
    const canDownload = session && ['verified', 'pending-verify'].includes(status);
    const downloadAction = canDownload && installation.state === 'ready' ? installerAction(installation, inline) : null;
    const pairAction = inline?.phase === 'confirm' ? { type: 'pair', method: 'POST', url: '/sales/team-api/collector',
      body: { action: 'pair', id: installId }, label: '确认这台电脑' } :
      pairing && !pairing.confirmed ? { type: 'pair', url: '/sales/team?collectorPair=' + encodeURIComponent(pairId),
        label: '确认这台电脑' } : null;
    const bindAction = { type: 'choose-wecom', url: pairAction?.url || '/sales/team' };
    const confirmation = current?.accountConfirmation;
    const accountAction = confirmation && { type: 'confirm-account', method: 'POST', url: '/sales/team-api/collector',
      label: '确认我的企微账号', body: { action: 'confirm-account', id: current.id, challenge: confirmation.challenge } };
    const bound = Boolean(person && status !== 'todo' && status !== 'mismatch');
    const globalCircuit = person && devices.globalBreakerFor(tenant);
    let retryAction = null;
    if (session && bound && current && !archiveReady) {
      if (current.circuitBreaker?.tripped) {
        if (can(session.actor, 'people:manage') || can(session.actor, 'settings:manage')) {
          retryAction = { type: 'reset-circuit', method: 'POST', url: '/sales/team-api/collector',
            body: { action: 'reset-circuit', id: current.id, retry: true }, label: '解除熔断并重新采集' };
        }
      } else if (!globalCircuit?.tripped && !['offline', 'pairing', 'upgrade-required'].includes(current.state) &&
          (current.state !== 'busy' || current.canForceRetry)) {
        retryAction = { type: 'retry-sync', method: 'POST', url: '/sales/team-api/collector',
          body: { action: 'request-sync', id: current.id, force: true }, label: '立即重新采集' };
      }
    }
    const otherComputers = ownDevices.filter(device => device.id !== id).length;
    const { message, error } = collectorProgress({ status, current, pairing, expired: Boolean(id && !installed) });
    const installMessage = inline?.phase === 'waiting' ? '打开浏览器下载的安装文件，安装后这里会自动继续。' :
      inline?.phase === 'expired' ? '这次安装请求已失效，请重新下载。' : null;
    const bossOrManager = Boolean(person && (can(session?.actor, 'boss:board') || (session?.actor && session.actor.dataScope !== 'SELF')));
    return { canEnterWorkbench: Boolean(bound || bossOrManager), ...(batch && { batch: firstBackfill.view(batch, false) }), ...(inline && { installPhase: inline.phase }), steps: [
      { id: 'feishu', status: person ? 'done' : 'todo', message: '', action: person ? null : { type: 'login', url: '/sales/team' } },
      { id: 'wecom', status, message: binding.message || (status === 'todo' ? '请绑定你的企业微信账号' :
        status === 'mismatch' ? wecomMismatchMessage : status === 'pending-verify' ? '已绑定，等待本机核验' : ''),
        action: status === 'todo' || status === 'mismatch' ? bindAction : null },
      { id: 'installer', status: installed ? 'done' : installation.state === 'ready' ? 'todo' : 'error',
        availability: installation.state,
        message: installed ? ['已连接配对电脑' + (current?.name ? '「' + current.name + '」' : ''),
          installation.state !== 'ready' && installation.message].filter(Boolean).join('。') :
          [installMessage || (id && message), installation.message || (!installMessage && '请在这台电脑下载安装采集助手。'),
            otherComputers ? '你的账号已有 ' + otherComputers + ' 台其他电脑已连接。' : ''].filter(Boolean).join(' '),
        action: installed ? null : downloadAction },
      { id: 'collector', status: archiveReady ? 'done' : error ? 'error' : 'todo', message: globalCircuit?.tripped ? globalCircuit.detail : message,
        action: archiveReady ? null : status === 'mismatch' ? bindAction : pairAction || accountAction || retryAction,
        ...(current && { device: { name: current.name, lastReportAt: current.lastReportAt,
          ...(current.lastFailure && { lastFailure: current.lastFailure }), canForceRetry: current.canForceRetry,
          lastSuccessAt: current.lastCompletedAt, state: current.state } }) },
      { id: 'ready', status: collected ? 'done' : 'todo', message: batch?.state === 'ready-for-review' ? '首次整理已完成，待管理员验收' : '', action: null },
    ] };
  }
  async function handle(endpoint, request, session) {
    const trustedHarness = !session;
    if (!names[endpoint].includes(request.method)) return errorReply(405, '不支持此操作方式', 'METHOD_NOT_ALLOWED');
    // 主管可以看「业务规则」「AI 怎么判断」，但只有超级管理员能改
    const readOnlyView = request.method === 'GET' && ['business-profile', 'ai-shadow'].includes(endpoint) && can(session?.actor, 'customers:read') &&
      session?.actor?.dataScope === 'ALL';
    if (!trustedHarness && !readOnlyView && !['session-info', 'onboarding', 'first-backfill', 'behavior-quality', 'boss-radar'].includes(endpoint)) {
      if (!can(session.actor, 'settings:manage')) return errorReply(403, '请使用管理员账号操作', 'ADMIN_ONLY');
      if (session.wecomSetup?.bindingStatus === 'mismatch') {
        return errorReply(403, session.wecomSetup.message, 'WECOM_VERIFICATION_REQUIRED');
      }
    }
    const role = trustedHarness ? 'manager' : session.role === 'owner' ? 'admin' : session.role;
    try {
      if (endpoint === 'boss-radar') {
        if (!trustedHarness && !can(session?.actor, 'boss:board')) return errorReply(403, '需要老板看板权限', 'BOSS_BOARD_REQUIRED');
        const tenant = session?.actor?.tenantId || (session?.person && accounts.directory.get(session.person.id)?.feishu_tenant) ||
          accounts.members().find(row => row.feishu_tenant)?.feishu_tenant || 'default';
        const doc = storage.doc('boss-radar-handled');
        const readMap = () => (storage.readOnly && !storage.sqlite ? {} : doc.get(tenant) || {});
        if (request.method === 'GET') return reply(200, { handled: readMap() });
        if (storage.readOnly) return errorReply(503, storage.unavailable().message, 'STORAGE_READ_ONLY');
        const body = await readBody(request, 65536);
        assertActorCurrent(session?.actor);
        const actorName = session?.person?.name || '管理员';
        const next = await withBrowserWrite(session?.actor, () => storage.transaction(() => {
          const current = { ...readMap() };
          const stamp = new Date().toISOString();
          const validId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 240;
          if (body?.action === 'mark') {
            if (!validId(body.id)) throw new RequestError(400, '缺少有效的预警编号');
            current[body.id] = { at: stamp, by: actorName, label: String(body.label || '').slice(0, 160) };
          } else if (body?.action === 'mark-many') {
            if (!Array.isArray(body.items) || !body.items.length || body.items.length > 200) throw new RequestError(400, '请选择有效的预警项');
            for (const item of body.items) {
              if (validId(item?.id)) current[item.id] = { at: stamp, by: actorName, label: String(item.label || '').slice(0, 160) };
            }
          } else if (body?.action === 'unmark') {
            if (!validId(body.id)) throw new RequestError(400, '缺少有效的预警编号');
            delete current[body.id];
          } else if (body?.action === 'clear-all') {
            for (const key of Object.keys(current)) delete current[key];
          } else {
            throw new RequestError(400, '请选择有效的雷达处理操作');
          }
          const trimmed = Object.fromEntries(Object.entries(current)
            .sort(([, a], [, b]) => String(b?.at || '').localeCompare(String(a?.at || ''))).slice(0, 500));
          doc.set(tenant, trimmed);
          return trimmed;
        }));
        return reply(200, { ok: true, count: Object.keys(next).length, handled: next });
      }
      if (endpoint.startsWith('first-backfill')) {
        if (!session?.person || !can(session.actor, 'customers:read')) return errorReply(403, '请使用销售工作台账号', 'SALES_LOGIN_REQUIRED');
        const person = session.person;
        const tenant = session.actor.tenantId || accounts.directory.get(person.id)?.feishu_tenant;
        if (endpoint === 'first-backfill') {
          if (session.wecomSetup?.bindingStatus !== 'verified') return errorReply(403, '请先核对企微身份', 'WECOM_VERIFICATION_REQUIRED');
          return reply(200, { batch: firstBackfill.view(firstBackfill.get(tenant, person.id)) });
        }
        if (!accounts.rolesFor(accounts.directory.get(person.id)).includes('admin') || !can(session.actor, 'settings:manage')) return errorReply(403, '仅超级管理员可操作', 'ADMIN_ONLY');
        if (request.method === 'GET') {
          const installed = devices.installed(tenant);
          const installedDevices = installed.map(({ id, name, person, online, state, wecomState }) => ({ id, name, person, online, state, wecomState }));
          const batches = firstBackfill.list(tenant).map(batch => {
            const target = installedDevices.find(d => d.id === batch.device && d.person === batch.person);
            return { ...batch, deviceName: target?.name || batch.report?.deviceName || '', deviceState: target?.state || 'revoked',
              deviceOnline: target?.online || false, installed: installedDevices.some(d => d.person === batch.person) };
          });
          const started = new Set(batches.map(batch => batch.person));
          const waiting = teamMembers().filter(member => !started.has(member.id)).map(member => {
            const device = installedDevices.find(d => d.person === member.id);
            return { person: member.id, name: member.name, installed: Boolean(device), device: device?.id, deviceName: device?.name,
              deviceOnline: device?.online || false, reason: device ? '电脑已配对' : member.status === 'pending-login' ? '等待首次登录' : '等待配对电脑核对企微' };
          });
          const leadCounts = new Map();
          for (const lead of leadsFor()) {
            if (lead && !lead.wecom?.removed && lead.owner?.id) {
              leadCounts.set(lead.owner.id, (leadCounts.get(lead.owner.id) || 0) + 1);
            }
          }
          const batchByPerson = new Map(batches.map(batch => [batch.person, batch]));
          const employees = teamMembers().map(member => {
            const allDevices = devices.list(member.id);
            const activeDevices = allDevices.filter(row => row.state !== 'revoked').map(row => ({
              id: row.id, name: row.name, state: row.state, status: row.status, guide: row.guide, color: row.color,
              online: row.state !== 'offline', pairedAt: row.pairedAt, lastReportAt: row.lastReportAt,
              lastHeartbeatAt: row.lastHeartbeatAt, lastCompletedAt: row.lastCompletedAt,
              wecomVersion: row.wecomVersion || '', canForceRetry: Boolean(row.canForceRetry),
              ...(row.lastFailure && { lastFailure: row.lastFailure, lastFailureDetail: row.lastFailureDetail }),
              ...(row.circuitBreaker && { circuitBreaker: row.circuitBreaker }),
              pendingClaim: row.pendingClaim || 0, pendingRepair: row.pendingRepair || 0,
              reviewRequired: Boolean(row.reviewRequired), accountConfirmation: Boolean(row.accountConfirmation),
            }));
            return {
              person: member.id,
              name: member.name,
              accountStatus: member.status || 'active',
              wecomBindingStatus: wecomBindingStatus(member),
              wecomUserId: member.wecom_user_id || '',
              customerCount: leadCounts.get(member.id) || 0,
              devices: activeDevices,
              revokedDeviceCount: allDevices.length - activeDevices.length,
              batch: batchByPerson.get(member.id) || null,
            };
          });
          return reply(200, { batches, waiting, installedDevices, employees,
            globalCircuitBreaker: devices.globalBreakerFor(tenant) });
        }
        if (storage.readOnly) return errorReply(503, '工作台当前只读', 'STORAGE_READ_ONLY');
        const body = await readBody(request, 8192);
        assertActorCurrent(session.actor);
        if (!body || typeof body.person !== 'string') throw new RequestError(400, '请选择员工');
        return reply(200, withBrowserWrite(session.actor, () => storage.transaction(() => {
          if (body.action !== 'start' && body.action !== 'restart') {
            return firstBackfill.manage(tenant, body.person, body.id, body.action, person.id, body.generation);
          }
          const member = accounts.directory.get(body.person);
          const prior = body.id ? firstBackfill.forPerson(tenant, body.person).find(row => row.id === body.id) : firstBackfill.get(tenant, body.person);
          if (body.id && (prior?.id !== body.id || body.generation !== undefined && prior.generation !== body.generation)) {
            throw new RequestError(409, '当前批次已变化，请刷新');
          }
          const choices = devices.installed(tenant).filter(d => d.person === body.person);
          const target = body.device !== undefined ? choices.find(d => d.id === body.device) :
            choices.find(d => d.id === prior?.device && d.online) || choices[0];
          if (body.id && prior && target && (prior.corpId !== target.corpId || prior.userId !== target.userId)) throw new RequestError(409, '所选电脑与当前批次的企微账号不同');
          if (!target || !member) throw new RequestError(404, '找不到该员工的已配对电脑');
          const batch = firstBackfill.launch({ tenant, person: member.id, name: member.name, device: target.id,
            source: target.source, corpId: target.corpId, userId: target.userId, cutoffDate: body.cutoffDate,
            leads: leadsFor(member.id), by: person.id, force: body.action === 'restart' || Boolean(prior && !firstBackfill.active(prior)) });
          if (target.online && batch.state === 'collecting') devices.requestSync?.(person.id, target.id, { isAdmin: true });
          return batch;
        })));
      }
      if (endpoint === 'session-info') return reply(200, sessionInfo(role));
      if (endpoint === 'onboarding') return reply(200, onboarding(session, request));
      const actor = session?.actor || 'manager';
      if (request.method === 'GET' && endpoint === 'connection-status') return reply(200, await connectionStatus());
      if (request.method === 'GET' && endpoint === 'team-login') return reply(200, await teamLogin.view());
      if (request.method === 'GET') return reply(200, endpoint === 'setup' ? setup.view(request) :
        endpoint === 'business-profile' ? profile.read() : endpoint === 'behavior-quality' ? quality.review(actor) : ai.view());
      if (storage.readOnly) return errorReply(503, storage.unavailable().message, 'STORAGE_READ_ONLY');
      const body = await readBody(request, endpoint === 'business-profile' ? 64000 : 8192);
      assertActorCurrent(session?.actor);
      if (endpoint === 'connection-status') {
        if (body?.action !== 'connect') return errorReply(400, '请选择有效的连接操作', 'INVALID_ACTION');
        return reply(200, await withBrowserWrite(session?.actor, connect));
      }
      if (endpoint === 'team-login') {
        if (body?.action !== 'configure-feishu-team-app') return errorReply(400, '请选择有效的账号操作', 'INVALID_ACTION');
        return reply(200, await withBrowserWrite(session?.actor, () => teamLogin.configure(body)));
      }
      const data = await withBrowserWrite(session?.actor,
        () => endpoint === 'setup' ? setup.handle(request, body, session?.person?.id) :
          endpoint === 'business-profile' ? profile.update(body) :
          endpoint === 'behavior-quality' ? quality.review(actor, body) : ai.update(body));
      return reply(200, data);
    } catch (error) {
      if (error instanceof SyntaxError) return errorReply(400, '请求数据格式有误', 'INVALID_JSON');
      if (typeof error.code === 'string' && /^[A-Z]+(?:_[A-Z]+)+$/.test(error.code) && error.status) {
        return errorReply(error.status, error.message, error.code);
      }
      if (error instanceof RequestError) return errorReply(error.status, error.message, error.status === 400 ? 'INVALID_JSON' : 'REQUEST_FAILED');
      logger.error('[sales-inbox] 设置操作失败', error.code || error.name);
      return errorReply(500, '工作台暂时无法处理此操作', 'INTERNAL_ERROR');
    }
  }
  return { sessionInfo, handle };
}

function installerAction(installation, inline) {
  if (!installation.inlineInstaller) return installation;
  const pending = inline?.phase === 'waiting';
  return { type: pending ? 'download' : 'prepare-install', ...(pending && { url: inline.url }),
    format: 'cmd', filename: '安装采集助手.cmd', version: installation.version,
    label: pending ? '重新下载' : '下载并安装采集助手', alternate: installation };
}

function collectorProgress({ status, current, pairing, expired }) {
  if (status === 'mismatch') return { message: wecomMismatchMessage, error: true };
  if (pairing) return { message: '已检测到「' + pairing.name + '」，请确认这台电脑。' };
  if (current?.accountConfirmation) {
    const { name, organization } = current.accountConfirmation;
    return { message: '本机企微显示为「' + name + '」（' + organization + '）。确认是你的工作账号后继续同步。' };
  }
  if (!current) return expired
    ? { message: '本机配对已失效。请从采集助手重新打开工作台，或重新下载安装。', error: true }
    : { message: '等待这台电脑启动采集助手。' };
  if (current.state === 'pairing') return { message: '已确认这台电脑。请打开企业微信并登录你的工作账号。' };
  if (current.circuitBreaker?.tripped) return { message: current.circuitBreaker.detail || current.guide, error: true };
  if (current.state === 'ok') {
    const messages = current.uploaded ? '同步完成，新增 ' + current.uploaded + ' 条消息' : '同步正常，本次无新增消息';
    return { message: messages + (current.pendingClaim ? '，' + current.pendingClaim + ' 段会话待认领。' : '。') };
  }
  const detail = current.lastFailure?.detail;
  const message = detail && !current.guide.includes(detail) ? current.guide + ' 上次采集失败：' + detail : current.guide;
  return { message, error: collectorStatuses[current.state][2] === 'red' };
}
