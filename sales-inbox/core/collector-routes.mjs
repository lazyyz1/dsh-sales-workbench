import { join } from 'node:path';
import { createWeComSync } from '../wecom-sync.mjs';
import { firstResponseTiming, trackedLead } from '../first-response.mjs';
import { checkArchiveAccount } from '../collector/account-check.mjs';
import { normalInterval, urgentInterval } from '../collector/protocol.mjs';
import { RequestError } from './request-error.mjs';
import { wecomBindingStatus, wecomMismatchMessage } from '../people.mjs';

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export function createCollectorRoutes({ devices, ownedLeadsFor, localWeCom, readSyncConfig, readSyncState, firstResponse,
  verifyMember, workerHome, workbenchRequest, fetchImpl, now, logger }) {
  let job;
  let outcome;
  let stopping = false;

  function backfill() {
    const state = readSyncState();
    const remaining = Object.values(state.seen || {}).filter(row => row?.baseline).length;
    return { ready: Boolean(state.backfillDone && remaining === 0), remaining, importing: Boolean(job), ...outcome };
  }

  function beginBackfill() {
    if (job || backfill().ready) return;
    const config = readSyncConfig();
    if (!/^ww[A-Za-z0-9]+$/.test(config.corpId || '') || !config.secret) throw new RequestError(409, '请先配置企微同步');
    stopping = false;
    outcome = undefined;
    const sync = createWeComSync({ config, statePath: join(workerHome, 'wecom-sync.state.json'),
      workbenchRequest, workbenchOrigin: 'https://workbench.invalid', fetchImpl, now,
      log: () => undefined, warn: () => logger.warn?.('[sales-inbox] 存量导入遇到未能处理的客户') });
    job = sync.importExisting({ stopped: () => stopping }).then(result => {
      if (result.failed || !backfill().ready) outcome = { issue: '部分存量客户未导入，请检查企微客户联系权限后重试。' };
    }, error => {
      outcome = { issue: error.message.includes('同步状态正在使用') ? '企微同步正在运行，请稍后再试。' : '导入失败，请核对企微同步配置后重试。' };
      logger.warn?.('[sales-inbox] 存量导入失败', error.code || error.name);
    }).finally(() => { job = undefined; });
  }

  function intervalFor(leads) {
    const at = now();
    const timing = firstResponseTiming(readSyncConfig().notify);
    const pending = leads.filter(lead => trackedLead(lead, at, timing));
    if (!pending.length) return normalInterval;
    const states = firstResponse.snapshot(pending, at);
    return pending.some(lead => ['waiting', 'unknown'].includes(states.get(lead.id)?.state)) ? urgentInterval : normalInterval;
  }

  async function deviceRoute(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') {
      devices.authenticate(request.headers.get('authorization'));
      return devices.update(url.searchParams.get('version'), url.searchParams.get('release'));
    }
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: '提交格式有误' }, 415);
    const body = await request.json();
    if (body?.action === 'begin') return json(devices.begin(body));
    if (body?.action === 'claim') return json(devices.claim(body));
    const auth = devices.authenticate(request.headers.get('authorization'));
    const mismatch = wecomBindingStatus(auth.person) === 'mismatch';
    if (body?.action === 'onboard') {
      if (mismatch) throw new RequestError(403, wecomMismatchMessage);
      if (!backfill().ready) throw new RequestError(409, '请先导入企微存量客户');
      const { payload } = body;
      if (!auth.row.verifiedState || auth.row.verifiedUntil <= now() || payload?.source !== auth.row.verifiedSource ||
          !['identify', 'batch', 'observe', 'confirm'].includes(payload?.action)) {
        throw new RequestError(403, '请登录你自己的企业微信');
      }
      const response = await localWeCom.onboard(new Request(request.url, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }), {
        ...auth.actor,
        assertCurrent() {
          const current = auth.actor.assertCurrent();
          if (wecomBindingStatus(current.person) === 'mismatch' || !current.row.verifiedState) {
            throw new RequestError(403, wecomMismatchMessage);
          }
          return current;
        },
      }, ownedLeadsFor);
      if (response.ok && payload.action === 'confirm') devices.confirmSource(auth);
      return response;
    }
    const leads = () => ownedLeadsFor(auth.person.id).filter(lead => lead.wecom?.corpId === auth.row.corpId);
    if (body?.action === 'policy') return json({ interval: intervalFor(leads()), backfill: backfill().ready });
    if (body?.action === 'report') return devices.report(auth, body, intervalFor(leads()));
    if (body?.action === 'verify') {
      if (mismatch) return json({ state: 'wrong-account', message: wecomMismatchMessage });
      if (!backfill().ready) return json({ state: 'waiting-import' });
      let memberName = devices.memberName(auth.row);
      if (!body.observed?.userId && !memberName) {
        const profile = await verifyMember(auth.row.userId);
        auth.actor.assertCurrent();
        // The directory was already verified on login. Refresh the missing display name for old accounts.
        memberName = profile.name;
        devices.rememberMemberName(auth, profile);
      }
      const ownLeads = leads();
      const binding = wecomBindingStatus(auth.actor.assertCurrent().person);
      if (binding === 'mismatch') return json({ state: 'wrong-account', message: wecomMismatchMessage });
      const pending = binding === 'pending-verify';
      const observed = body.observed;
      const expected = { userId: auth.row.userId, name: memberName };
      const verified = checkArchiveAccount(observed, expected, ownLeads) && (!pending ||
        checkArchiveAccount({ name: observed?.name, customers: observed?.customers }, expected, ownLeads));
      if (!verified) {
        devices.rejectSource(auth, intervalFor(ownLeads));
        return json({ state: 'wrong-account', message: wecomMismatchMessage });
      }
      devices.authorizeSource(auth, body.source);
      return json({ state: 'ok', externalIds: ownLeads.map(lead => lead.wecom?.externalId).filter(Boolean) });
    }
    return json({ error: '找不到此操作' }, 404);
  }

  async function browserRoute(request, person, manager) {
    const url = new URL(request.url);
    const id = url.searchParams.get('pair');
    if (request.method === 'GET') {
      if (url.searchParams.get('download') === '1') return devices.download(person);
      if (id) return json(devices.pairing(id, person.id));
      return json({ devices: devices.list(person.id), ...(manager ? { backfill: backfill() } : {}) });
    }
    if (!request.headers.get('content-type')?.startsWith('application/json')) return json({ error: '提交格式有误' }, 415);
    const body = await request.json();
    if (body?.action === 'download') return devices.download(person);
    if (body?.action === 'pair') return json(devices.pairing(body.id, person.id, true));
    if (body?.action === 'revoke') {
      devices.revoke(person.id, body.id);
      return json({ devices: devices.list(person.id) });
    }
    if (body?.action === 'backfill' && manager) {
      beginBackfill();
      return json({ backfill: backfill() }, 202);
    }
    return json({ error: '找不到此操作' }, 404);
  }

  return { browserRoute, deviceRoute, backfill, async stop() { stopping = true; await job; } };
}
