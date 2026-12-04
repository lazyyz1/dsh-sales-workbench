import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import {
  WORK_PULSE_DEFAULT_PORT,
  WORK_PULSE_API_PREFIX as API,
  WORK_PULSE_AGENT_PREFIX as AGENT,
  WORK_PULSE_AUTH_PREFIX as AUTH,
  WORK_PULSE_INTERNAL_PREFIX as INTERNAL,
  MAX_AGENT_BATCH_BYTES,
} from '../contracts/protocol.mjs';
import { openDatabase, departmentFor, fail, iso, localTime } from './db.mjs';
import { createAuth } from './auth.mjs';
import { createAgentApi, MAX_JPEG_BYTES } from './agent-api.mjs';
import { createAnalytics, deviceView } from './analytics.mjs';
import { createTimelineTasks } from './timeline-tasks.mjs';
import { configuredAI, createReportEngine } from './report-engine.mjs';
import { createArchive } from './feishu-archive.mjs';
import { createFeishuClient } from './feishu-client.mjs';
import { createScheduler } from './scheduler.mjs';
import { createBossSnapshots } from './boss-snapshot.mjs';

export function createWorkPulseCore({
  dataDir,
  config = {},
  feishuApi,
  aiClient,
  visionClient,
  salesBridge,
  hrBridge,
  clock = Date,
  logger = console,
} = {}) {
  const store = openDatabase(dataDir);
  try {
    const now = () => Number(typeof clock.now === 'function' ? clock.now() : clock());
    const ctx = {
      store,
      config,
      now,
      logger,
      aiClient: aiClient ?? configuredAI(config.ai),
      visionClient,
      salesBridge,
      hrBridge,
      busyDays: new Set(),
      feishuApi: feishuApi ?? createFeishuClient(config),
    };
    ctx.auth = createAuth(ctx);
    for (const p of config.profiles ?? []) {
      if (!store.one('SELECT 1 FROM wp_profiles WHERE tenant_id=? AND person_id=? UNION ALL SELECT 1 FROM wp_offboarding WHERE tenant_id=? AND person_id=?',
          p.tenantId, p.personId, p.tenantId, p.personId))
        ctx.auth.provision(p);
    }
    ctx.agent = createAgentApi(ctx);
    ctx.analytics = createAnalytics(ctx);
    ctx.timelineTasks = createTimelineTasks(ctx);
    ctx.reports = createReportEngine(ctx);
    ctx.archive = createArchive(ctx);
    ctx.boss = createBossSnapshots(ctx);
    ctx.scheduler = createScheduler(ctx);
    ctx.reports.recover();
    if (config.scheduler !== false) ctx.scheduler.start();
    let closing;
    ctx.close = () =>
      (closing ??= (async () => {
        try {
          await ctx.scheduler.stop();
          await ctx.reports.drain();
          await ctx.archive.drain();
        } finally {
          store.close();
        }
      })());
    return ctx;
  } catch (e) {
    store.close();
    throw e;
  }
}

async function readBytes(req, max, sensitive) {
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > max) {
        if (sensitive) {
          chunk.fill(0);
          req.on('data', (c) => c.fill(0));
        }
        req.resume();
        fail(413, 'BODY_TOO_LARGE');
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  } finally {
    if (sensitive) for (const c of chunks) c.fill(0);
  }
}
function parse(bytes) {
  try {
    const body = bytes.length ? JSON.parse(bytes) : {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
    return body;
  } catch {
    fail(400, 'INVALID_JSON');
  }
}
function expected(req, input) {
  const tag = req.headers['if-match'];
  if (tag === undefined) return input.version;
  const match = /^(?:"(\d+)"|(\d+))$/.exec(tag);
  if (!match) fail(400, 'INVALID_IF_MATCH');
  return Number(match[1] ?? match[2]);
}
function handler(core) {
  const { auth, agent, store, analytics, timelineTasks: tt, reports, archive, boss, config, now } = core;
  return async (req, res) => {
    let bytes,
      sensitive = false;
    const send = (status, value, headers = {}) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...headers,
      });
      res.end(value === undefined ? undefined : JSON.stringify(value));
    };
    try {
      const url = new URL(req.url, 'http://localhost'),
        path = url.pathname,
        q = Object.fromEntries(url.searchParams),
        method = req.method;
      const get = method === 'GET',
        post = method === 'POST',
        patch = method === 'PATCH',
        del = method === 'DELETE';
      const cookies = Object.fromEntries((req.headers.cookie ?? '').split(';').map((p) => p.trim().split('=')));
      const cookie = (name, value, age, path) =>
        name +
        '=' +
        value +
        '; Path=' +
        path +
        '; Max-Age=' +
        age +
        '; HttpOnly; SameSite=Lax' +
        (config.secureCookies === false ? '' : '; Secure');
      if (get && path === '/healthz') return send(200, { ok: store.held, service: 'work-pulse' });
      if (get && path === AUTH + '/start') {
        const flow = auth.start(q.next);
        return send(302, undefined, { Location: flow.url, 'Set-Cookie': cookie('wp_oauth', flow.state, 600, AUTH) });
      }
      if (get && path === AUTH + '/callback') {
        const result = await auth.callback(q, cookies.wp_oauth);
        return send(302, undefined, {
          Location: result.next,
          'Set-Cookie': [
            cookie('wp_oauth', '', 0, AUTH),
            cookie('wp_session', result.token, Math.ceil((result.expiresAt - now()) / 1000), '/work-pulse'),
          ],
        });
      }
      sensitive = post && path === AGENT + '/vision-summarize';
      bytes = get
        ? Buffer.alloc(0)
        : await readBytes(
            req,
            sensitive ? MAX_JPEG_BYTES : path === AGENT + '/batches' ? MAX_AGENT_BATCH_BYTES : 512 * 1024,
            sensitive,
          );
      let route = path.match(/^\/internal\/boss-board\/v1\/departments\/([\w-]+)\/snapshot$/);
      if (post && route) return send(200, boss.verified(route[1], req.headers.authorization, bytes));
      if (sensitive && req.headers['content-type']?.split(';')[0] !== 'image/jpeg') fail(415, 'EXPECTED_JPEG');
      const body = sensitive ? {} : parse(bytes);
      if (post && path === INTERNAL + '/session-exchange') return send(200, await auth.exchange(body, req.headers));
      if (post && path.startsWith(INTERNAL + '/')) {
        const name = path.slice(INTERNAL.length + 1);
        const identity = await config.verifyInternalRequest?.({ method, path, headers: req.headers, bytes });
        if (!identity?.tenantId || !identity.permissions?.includes(name)) fail(401, 'UNTRUSTED_INTERNAL_REQUEST');
        if (body.tenantId !== undefined && body.tenantId !== identity.tenantId) fail(403, 'OUT_OF_SCOPE');
        if (name === 'offboard') return send(200, auth.offboard(identity.tenantId, body.personId, body.employmentEpoch, body.detectedAt));
        if (name === 'bot-notes') {
          if (!auth.person(identity.tenantId, body.personId)) fail(403, 'OUT_OF_SCOPE');
          return send(200, tt.botNote(identity.tenantId, body.personId, body));
        }
        if (name === 'bridge/sync') return send(200, await tt.sync(identity.tenantId, body.source));
      }
      if (post && path.startsWith(AGENT + '/')) {
        const action = path.slice(AGENT.length + 1);
        if (action === 'begin') return send(200, agent.begin(body));
        if (action === 'claim') return send(200, agent.claim(body));
        const d = agent.authenticate({ headers: req.headers, method, path, bytes });
        if (action === 'heartbeat') return send(200, agent.heartbeat(d, body));
        if (action === 'batches') return send(200, agent.batches(d, body, bytes));
        if (sensitive) return send(200, await agent.vision(d, bytes));
        fail(404, 'UNKNOWN_AGENT_ENDPOINT');
      }
      if (!path.startsWith(API + '/')) fail(404, 'NOT_FOUND');
      const token = /^Bearer ([\w-]+)$/.exec(req.headers.authorization ?? '')?.[1] ?? cookies.wp_session;
      const actor = auth.resolveBrowserSession(token),
        t = actor.tenantId;
      if ((q.tenantId !== undefined && q.tenantId !== t) || (body.tenantId !== undefined && body.tenantId !== t))
        fail(403, 'OUT_OF_SCOPE');
      if (!get && cookies.wp_session) {
        if (req.headers.origin && req.headers.origin !== (config.publicOrigin ?? 'https://' + req.headers.host))
          fail(403, 'ORIGIN_DENIED');
        if (!del && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) fail(415, 'EXPECTED_JSON');
      }
      const name = path.slice(API.length);
      if (get && ['/me', '/session'].includes(name)) return send(200, actor);
      if (post && name === '/logout') {
        auth.revoke(token);
        return send(200, { ok: true }, { 'Set-Cookie': cookie('wp_session', '', 0, '/work-pulse') });
      }
      if ((get || method === 'PUT') && name === '/privacy') {
        const row = store.one('SELECT privacy_json FROM wp_profiles WHERE tenant_id=? AND person_id=?', t, actor.personId);
        const current = row?.privacy_json ? JSON.parse(row.privacy_json) : {};
        if (get) return send(200, { privacy: { ...current } });
        const cleanList = list => Array.isArray(list) ? list.filter(v => typeof v === 'string' && v.trim()).map(v => v.trim().slice(0, 80)).slice(0, 100) : [];
        const nextPrivacy = {
          ...current,
          ...(body.apps !== undefined && { apps: cleanList(body.apps) }),
          ...(body.titlePatterns !== undefined && { titlePatterns: cleanList(body.titlePatterns) }),
          ...(body.l2Enabled !== undefined && { l2Enabled: Boolean(body.l2Enabled) }),
        };
        store.transaction(() => {
          store.run('UPDATE wp_profiles SET privacy_json=?,updated_at=? WHERE tenant_id=? AND person_id=?',
            JSON.stringify(nextPrivacy), iso(now()), t, actor.personId);
          store.run('UPDATE wp_devices SET policy_version=policy_version+1,updated_at=? WHERE tenant_id=? AND person_id=? AND revoked_at IS NULL',
            iso(now()), t, actor.personId);
        });
        return send(200, { privacy: nextPrivacy });
      }
      if (get && name === '/departments') {
        if (actor.role === 'employee') fail(403, 'TEAM_ACCESS_REQUIRED');
        const items = store
          .all(
            'SELECT department_id,department_name,timezone,daily_cutoff FROM wp_department_targets WHERE tenant_id=?',
            t,
          )
          .filter((d) => actor.role !== 'manager' || actor.managedDepartments.includes(d.department_id));
        return send(200, { departments: items });
      }
      if ((get || method === 'PUT') && (route = name.match(/^\/departments\/([\w-]+)\/target$/))) {
        if (!actor.permissions.includes('work-pulse:admin')) fail(403, 'ADMIN_REQUIRED');
        const deptId = route[1];
        const row = store.one('SELECT * FROM wp_department_targets WHERE tenant_id=? AND department_id=?', t, deptId);
        const toView = r => r ? {
          departmentId: r.department_id, departmentName: r.department_name, timezone: r.timezone, dailyCutoff: r.daily_cutoff,
          wikiSpaceId: r.wiki_space_id, wikiParentNode: r.wiki_parent_node, bitableAppToken: r.bitable_app_token,
          bitableTableId: r.bitable_table_id, bitableUrl: r.bitable_url, configVersion: r.config_version,
        } : {
          departmentId: deptId, departmentName: deptId, timezone: 'Asia/Shanghai', dailyCutoff: '21:30',
          wikiSpaceId: '', wikiParentNode: '', bitableAppToken: '', bitableTableId: '', bitableUrl: '', configVersion: 1,
        };
        if (get) return send(200, { target: toView(row) });
        const str = v => typeof v === 'string' ? v.trim().slice(0, 160) : '';
        const wikiSpaceId = body.wikiSpaceId !== undefined ? str(body.wikiSpaceId) : (row?.wiki_space_id ?? '');
        const wikiParentNode = body.wikiParentNode !== undefined ? str(body.wikiParentNode) : (row?.wiki_parent_node ?? '');
        const bitableAppToken = body.bitableAppToken !== undefined ? str(body.bitableAppToken) : (row?.bitable_app_token ?? '');
        const bitableTableId = body.bitableTableId !== undefined ? str(body.bitableTableId) : (row?.bitable_table_id ?? '');
        const at = iso(now());
        if (row) {
          store.run(
            `UPDATE wp_department_targets SET wiki_space_id=?,wiki_parent_node=?,bitable_app_token=?,bitable_table_id=?,config_version=config_version+1,updated_at=?
             WHERE tenant_id=? AND department_id=?`,
            wikiSpaceId, wikiParentNode, bitableAppToken, bitableTableId, at, t, deptId,
          );
        } else {
          store.run(
            `INSERT INTO wp_department_targets(tenant_id,department_id,department_name,wiki_space_id,wiki_parent_node,bitable_app_token,bitable_table_id,updated_at)
             VALUES(?,?,?,?,?,?,?,?)`,
            t, deptId, deptId, wikiSpaceId, wikiParentNode, bitableAppToken, bitableTableId, at,
          );
        }
        const saved = store.one('SELECT * FROM wp_department_targets WHERE tenant_id=? AND department_id=?', t, deptId);
        return send(200, { target: toView(saved) });
      }
      if (post && (route = name.match(/^\/departments\/([\w-]+)\/provision$/))) {
        if (!actor.permissions.includes('work-pulse:admin')) fail(403, 'ADMIN_REQUIRED');
        return send(200, await archive.provision(t, route[1], body));
      }
      const team = name.startsWith('/team/') || (name === '/heatmap' && q.mode === 'team');
      if (team && actor.role === 'employee') fail(403, 'TEAM_ACCESS_REQUIRED');
      const p = auth.authorizeTargetPerson(
        actor,
        q.personId ?? body.personId ?? actor.personId,
        !get && !['/timeline/review', '/tasks/extract'].includes(name),
      );
      const today = localTime(now(), departmentFor(store, t, p).timezone).date,
        date = q.date ?? today,
        from = q.from ?? date,
        to = q.to ?? date;
      if (get && name === '/team/people')
        return send(200, {
          people: auth
            .visiblePersonIds(actor, q.departmentId, true)
            .map((id) => auth.person(t, id))
            .filter(Boolean),
        });
      if (post && name === '/team/backfills') {
        const targetDate = body.date ?? today;
        const targetIds = auth.visiblePersonIds(actor, body.departmentId, true);
        const results = [];
        for (const pid of targetIds) {
          try {
            const job = await reports.submit(t, pid, { date: targetDate, reportType: 'daily' }, `backfill:${t}:${pid}:${targetDate}`, true);
            const reportId = job.result?.reportId ?? job.reportId;
            let published = null;
            if (reportId) {
              try { published = await archive.publish(t, pid, reportId); } catch (err) { published = { error: err.code || err.message }; }
            }
            results.push({ personId: pid, date: targetDate, status: job.status, reportId: reportId || null, published });
          } catch (err) {
            results.push({ personId: pid, date: targetDate, status: 'failed', error: err.code || err.message });
          }
        }
        return send(200, { ok: true, date: targetDate, count: results.length, results });
      }
      if (get && name === '/overview') return send(200, await analytics.getOverview(t, p, date));
      if (get && ['/heatmap', '/team/heatmap'].includes(name))
        return send(
          200,
          analytics.getHeatmap(
            t,
            team ? auth.visiblePersonIds(actor, q.departmentId, true) : [p],
            from,
            to,
            team ? 'team' : 'personal',
          ),
        );
      if (get && ['/app-activity', '/apps'].includes(name)) return send(200, analytics.getAppActivity(t, p, from, to));
      if (post && (route = name.match(/^\/pairings\/([\w-]+)\/approve$/)))
        return send(200, agent.approve(actor, route[1], body.shortCode));
      if (get && name === '/devices')
        return send(200, {
          devices: store
            .all('SELECT * FROM wp_devices WHERE tenant_id=? AND person_id=? AND revoked_at IS NULL', t, p)
            .map((r) => deviceView(r, now())),
        });
      if ((route = name.match(/^\/devices\/([\w-]+)(?:\/(revoke|policy))?$/))) {
        if (patch && (!route[2] || route[2] === 'policy')) return send(200, agent.changePolicy(actor, route[1], body));
        if (del || (post && route[2] === 'revoke')) {
          if (
            !store.run(
              'UPDATE wp_devices SET revoked_at=? WHERE tenant_id=? AND person_id=? AND device_id=?',
              iso(now()),
              t,
              p,
              route[1],
            ).changes
          )
            fail(404, 'DEVICE_NOT_FOUND');
          return send(200, { revoked: true });
        }
      }
      if (get && name === '/timeline') {
        const { activeSeconds, idleSeconds, primaryCategory } = analytics.measure(t, p, from, to);
        return send(200, {
          entries: tt.timeline(t, p, from, to),
          stats: { activeSeconds, idleSeconds, primaryCategory },
        });
      }
      if (post && name === '/timeline') return send(201, tt.add(t, p, body));
      if (post && name === '/timeline/review') return send(200, await tt.review(t, p, { date, ...body }));
      if ((patch || del) && (route = name.match(/^\/timeline\/([\w-]+)$/)))
        return send(200, tt.edit(t, p, route[1], body, del));
      if (get && name === '/tasks') return send(200, { tasks: tt.tasks(t, p) });
      if (post && name === '/tasks') return send(201, tt.saveTask(t, p, body));
      if (post && name === '/tasks/extract') return send(200, await tt.review(t, p, { date, ...body }, true));
      if (patch && (route = name.match(/^\/tasks\/([\w-]+)$/)))
        return send(200, tt.saveTask(t, p, body, route[1], expected(req, body)));
      if (get && ['/templates', '/reports/templates'].includes(name))
        return send(200, { templates: reports.templates(t, p) });
      if (post && ['/templates', '/reports/templates'].includes(name))
        return send(201, reports.addTemplate(t, p, body));
      if (get && name === '/reports') return send(200, { reports: reports.list(t, p) });
      if (post && ['/reports', '/reports/generate'].includes(name)) {
        const sync = q.sync === 'true' || body.sync === true;
        const job = await reports.submit(t, p, { date, ...body }, req.headers['idempotency-key'], sync);
        if (sync && job.status === 'failed') return send(job.error === 'REPORT_PROTECTED' ? 409 : 502, job);
        return send(sync ? 200 : 202, job);
      }
      if ((route = name.match(/^\/reports\/([\w-]+)(?:\/(versions|publish|withdraw))?$/))) {
        if (get && !route[2]) return send(200, reports.get(t, p, route[1]));
        if (get && route[2] === 'versions') return send(200, { versions: reports.versions(t, p, route[1]) });
        if (post && route[2] === 'publish') return send(200, await archive.publish(t, p, route[1]));
        if ((patch && !route[2]) || (post && route[2] === 'withdraw')) {
          if (!req.headers['if-match']) fail(428, 'IF_MATCH_REQUIRED');
          return send(
            200,
            reports.edit(
              t,
              p,
              route[1],
              { ...body, withdraw: route[2] === 'withdraw' || body.withdraw },
              expected(req, body),
            ),
          );
        }
      }
      if (get && (route = name.match(/^\/jobs\/([\w-]+)$/))) return send(200, reports.job(t, p, route[1]));
      fail(404, 'NOT_FOUND');
    } catch (e) {
      const status = Number.isInteger(e.status) && e.status >= 400 && e.status <= 599 ? e.status : 500;
      send(status, {
        error: typeof e.code === 'string' && /^[A-Z_0-9]+$/.test(e.code) && status !== 500 ? e.code : 'REQUEST_FAILED',
      });
    } finally {
      if (sensitive) bytes?.fill(0);
    }
  };
}

export async function startWorkPulseServer({ port = WORK_PULSE_DEFAULT_PORT, host = '127.0.0.1', ...options } = {}) {
  const core = createWorkPulseCore(options),
    server = createServer(handler(core));
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
  } catch (e) {
    await core.close();
    throw e;
  }
  let closing;
  return {
    core,
    server,
    port: server.address().port,
    url: 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + server.address().port,
    close: () =>
      (closing ??= (async () => {
        await new Promise((resolve) => server.close(resolve));
        await core.close();
      })()),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const instance = await startWorkPulseServer({
    dataDir: process.env.WORK_PULSE_DATA_DIR ?? './work-pulse-data',
    port: Number(process.env.WORK_PULSE_PORT ?? WORK_PULSE_DEFAULT_PORT),
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void instance.close());
}
