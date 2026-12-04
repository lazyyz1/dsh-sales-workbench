import { CompanyError, createEmploymentEvents } from '../../company/shared/contracts.mjs';
import { createJournalFeishu } from '../../company/shared/feishu-journal.mjs';
import { readWorkJournalTarget } from '../../company/shared/work-journal-target.mjs';
import { createWorkJournal } from '../../company/work-journal/journal.mjs';
import { configuredOfficeRoles } from '../../sales-inbox/plugins-registry.mjs';
import { createFeishuApi } from '../../sales-inbox/feishu-api.mjs';
import { readBody, reply } from '../../sales-inbox/core/http.mjs';
import { RequestError } from '../../sales-inbox/core/request-error.mjs';

export const journalPath = '/office-api/work-journal/';

export function assembleWorkJournal({ storage, accounts, feishuLogin, companyIdentity, officeConfig, readTargets,
  feishuApp, fetchImpl, modelKey, clock, canPublish, logger }) {
  const target = readWorkJournalTarget(readTargets(), companyIdentity()?.tenantKey ?? null);
  if (!target) return null;
  const app = feishuApp();
  if (!app?.id || !app.secret) throw new Error('启用工作记录须配置飞书应用凭据');
  const tenantId = target.tenantKey;
  const directory = storage.doc('office-directory-state');
  const events = createEmploymentEvents();
  const store = { transaction: storage.transaction, collection: storage.doc };
  const api = createFeishuApi({ appId: app.id, appSecret: app.secret, fetchImpl, now: clock.now });
  const feishu = createJournalFeishu({ api, target, receipts: store, now: clock.now });
  const tasks = [];

  function getEmployee(tenant, id) {
    const row = tenant === tenantId && companyIdentity()?.tenantKey === tenantId && accounts.directory?.get(id);
    if (!row || row.feishu_tenant !== tenantId || row.placeholder || row.roster_dismissed) return null;
    const employmentEpoch = storage.read(db => db.prepare(
      "SELECT coalesce(max(id), 0) AS epoch FROM people_events WHERE person_id=? AND type='enable'").get(row.id).epoch);
    const cached = directory.get('profile:' + id);
    const profile = (cached?.epoch ?? 0) === employmentEpoch ? cached : null;
    return { personId: id, tenantId, employmentEpoch, name: row.name, feishuUserId: row.feishu_user_id,
      active: row.status === 'active', department: profile?.department || row.department || '',
      departmentIds: profile?.departmentIds ?? [], role: configuredOfficeRoles(row, officeConfig)['work-journal'] };
  }
  const identity = {
    getEmployee,
    listActive: tenant => accounts.members().flatMap(row => {
      const employee = row.status === 'active' && getEmployee(tenant, row.id);
      return employee?.active ? [employee] : [];
    }),
    getAccess: employee => ({ role: employee.role || 'employee', departmentIds: employee.departmentIds }),
    onEmploymentRevoked: events.subscribe,
    async resolveSession(request) {
      const cookie = request.headers.get('cookie');
      if (!cookie) return null;
      const session = accounts.teamSession(cookie, await feishuLogin.teamAppId(), tenantId);
      if (!session || session.identity?.tenantKey !== tenantId) return null;
      const employee = getEmployee(tenantId, session.person.id);
      return employee?.active ? { tenantId, personId: employee.personId, employmentEpoch: employee.employmentEpoch } : null;
    },
  };
  const ai = { async generateStructured({ system, input, deadlineMs, validate }) {
    const key = modelKey();
    if (!key) return null;
    const response = await fetchImpl('https://api.deepseek.com/chat/completions', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(deadlineMs),
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-flash', thinking: { type: 'disabled' }, max_tokens: 850,
        response_format: { type: 'json_object' }, messages: [
          { role: 'system', content: system }, { role: 'user', content: JSON.stringify(input) },
        ] }),
    });
    if (!response.ok) return null;
    const choice = (await response.json())?.choices?.[0];
    if (choice?.finish_reason !== 'stop' || typeof choice.message?.content !== 'string') return null;
    return validate(JSON.parse(choice.message.content));
  } };
  const journal = createWorkJournal({ tenantId, identity, store, receipts: store, clock, ai, feishu,
    canPublish: () => companyIdentity()?.tenantKey === tenantId && canPublish(),
    scheduler: { register: ({ id, interval, run }) => tasks.push([id, interval, run, '工作日报发布调度失败']) } });

  async function handle(request) {
    const url = new URL(request.url);
    const action = url.pathname.slice(journalPath.length);
    try {
      const write = action === 'entry' || action === 'draft';
      if (!write && !['timeline', 'history'].includes(action)) return reply(404, { error: '找不到此操作' });
      if (request.method !== (write ? 'POST' : 'GET')) return reply(405, { error: '此操作不支持该请求方法' });
      if (write && (request.headers.get('sec-fetch-site') === 'cross-site' ||
          request.headers.has('origin') && request.headers.get('origin') !== url.origin)) {
        throw new CompanyError(403, '请从公司工作台发起操作', 'JOURNAL_ORIGIN');
      }
      const session = await identity.resolveSession(request);
      if (!session) return reply(401, { error: '请使用公司飞书账号登录', code: 'LOGIN_REQUIRED' });
      if (!write) {
        const personId = url.searchParams.get('personId') || undefined;
        return reply(200, action === 'timeline' ? journal.timeline(session, url.searchParams.get('date') ?? undefined, personId)
          : { reports: journal.history(session, personId) });
      }
      if (storage.readOnly) return reply(503, { error: '工作记录当前为只读' });
      if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return reply(415, { error: '请提交 JSON 数据' });
      const body = await readBody(request, 8192);
      const fields = action === 'entry' ? ['date', 'text', 'start', 'end'] : ['date'];
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.entries(body).some(([key, value]) =>
        !fields.includes(key) || typeof value !== 'string')) {
        throw new CompanyError(400, '工作记录参数无效', 'JOURNAL_INVALID_REQUEST');
      }
      return action === 'entry' ? reply(201, journal.addEntry(session, body)) : reply(200, await journal.draft(session, body.date));
    } catch (error) {
      if (!(error instanceof CompanyError || error instanceof RequestError)) {
        logger.error('[work-journal] 请求失败', error.code || error.name);
        return reply(500, { error: '工作记录暂不可用' });
      }
      return reply(error.status, { error: error.message, code: error.code });
    }
  }

  return { handle, tasks, health: journal.health, revoke: events.revoke, dispose: journal.dispose };
}
