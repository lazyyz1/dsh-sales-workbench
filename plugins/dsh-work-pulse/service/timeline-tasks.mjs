import { randomUUID } from 'node:crypto';
import { CATEGORIES, sanitizeTextForStorage } from '../contracts/protocol.mjs';
import { dates, departmentFor, fail, iso, localTime, markDirty } from './db.mjs';

export function clean(value, limit, required = false) {
  if (value != null && typeof value !== 'string') fail(400, 'INVALID_TEXT');
  const text = sanitizeTextForStorage(value, limit);
  if (required && !text) fail(400, 'TEXT_REQUIRED');
  return text;
}
function category(value = 'other') {
  if (!CATEGORIES.includes(value)) fail(400, 'INVALID_CATEGORY');
  return value;
}
function texts(list = [], limit = 64) {
  if (!Array.isArray(list) || list.length > 64) fail(400, 'INVALID_LIST');
  return list.map((v) => clean(v, limit, true));
}
function instant(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail(400, 'INVALID_INSTANT');
  return iso(Date.parse(value));
}
const entryView = (r) => ({
  id: r.id,
  personId: r.person_id,
  businessDate: r.business_date,
  occurredAt: r.occurred_at,
  source: r.source,
  sourceId: r.source_id,
  activityId: r.activity_id,
  summary: r.summary,
  category: r.category,
  project: r.project,
  note: r.note,
  tags: JSON.parse(r.tags_json),
});
const taskView = (r) => ({
  taskId: r.task_id,
  personId: r.person_id,
  title: r.title,
  description: r.description,
  status: r.status,
  priority: r.priority,
  category: r.category,
  project: r.project,
  dueAt: r.due_at,
  subtasks: JSON.parse(r.subtasks_json),
  source: r.source,
  externalRef: r.external_ref,
  version: r.version,
  completedAt: r.completed_at,
});
export function createTimelineTasks({ store, now, aiClient, salesBridge, hrBridge, analytics }) {
  const { one, all, run, transaction } = store;
  function insert(tenant, person, source, input, sourceId = randomUUID(), version = '1') {
    const at = iso(now()),
      when = instant(input.occurredAt ?? at),
      date = localTime(Date.parse(when), departmentFor(store, tenant, person).timezone).date;
    const prior = one(
      `SELECT * FROM wp_timeline_entries WHERE tenant_id=? AND source=? AND source_id=? AND source_version=?`,
      tenant,
      source,
      sourceId,
      version,
    );
    if (prior) {
      if (prior.person_id !== person) fail(409, 'SOURCE_ID_CONFLICT');
      return entryView(prior);
    }
    const id = randomUUID();
    run(
      `INSERT INTO wp_timeline_entries(id,tenant_id,person_id,business_date,occurred_at,source,source_id,source_version,summary,category,project,tags_json,note,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      tenant,
      person,
      date,
      when,
      source,
      sourceId,
      version,
      clean(input.summary, 1000, true),
      category(input.category),
      clean(input.project, 64),
      JSON.stringify(texts(input.tags)),
      clean(input.note, 500),
      at,
      at,
    );
    markDirty(store, tenant, person, date);
    return entryView(one('SELECT * FROM wp_timeline_entries WHERE id=?', id));
  }
  function timeline(tenant, person, from, to) {
    dates(from, to);
    const records = all(
      `SELECT * FROM wp_timeline_entries WHERE tenant_id=? AND person_id=? AND business_date BETWEEN ? AND ? AND revoked_at IS NULL`,
      tenant,
      person,
      from,
      to,
    ).map(entryView);
    const enriched = new Set(
      records
        .filter((e) => e.source === 'vision_l2')
        .map((e) => [e.sourceId.split('/')[0], e.activityId, e.businessDate].join('/')),
    );
    const seen = new Set();
    for (const r of all(
      `SELECT * FROM wp_activity_blocks WHERE tenant_id=? AND person_id=? AND business_date BETWEEN ? AND ? ORDER BY start_at`,
      tenant,
      person,
      from,
      to,
    )) {
      const event = r.event_id.split('/')[0],
        key = [r.device_id, event, r.business_date].join('/');
      if (seen.has(key) || enriched.has(key)) continue;
      seen.add(key);
      records.push({
        id: key,
        personId: person,
        businessDate: r.business_date,
        occurredAt: r.start_at,
        source: 'auto_l1',
        sourceId: key,
        activityId: event,
        summary: r.app_id + ' · ' + r.state,
        category: r.category,
        project: '',
        note: '',
        tags: [],
      });
    }
    return records.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));
  }
  function edit(tenant, person, id, input, remove = false) {
    return transaction(() => {
      const r = one(
        `SELECT * FROM wp_timeline_entries WHERE tenant_id=? AND person_id=? AND id=? AND revoked_at IS NULL`,
        tenant,
        person,
        id,
      );
      if (!r) fail(404, 'ENTRY_NOT_FOUND');
      if (r.source !== 'manual' && r.source !== 'feishu_bot') fail(403, 'SOURCE_OWNED_ENTRY');
      const at = iso(now()),
        when = instant(input.occurredAt ?? r.occurred_at);
      const date = localTime(Date.parse(when), departmentFor(store, tenant, person).timezone).date;
      run(
        `UPDATE wp_timeline_entries SET summary=?,category=?,project=?,note=?,tags_json=?,occurred_at=?,business_date=?,updated_at=?,revoked_at=? WHERE id=?`,
        clean(input.summary ?? r.summary, 1000, true),
        category(input.category ?? r.category),
        clean(input.project ?? r.project, 64),
        clean(input.note ?? r.note, 500),
        JSON.stringify(texts(input.tags ?? JSON.parse(r.tags_json))),
        when,
        date,
        at,
        remove ? at : null,
        id,
      );
      for (const d of new Set([r.business_date, date])) markDirty(store, tenant, person, d);
      return remove ? { deleted: true } : entryView(one('SELECT * FROM wp_timeline_entries WHERE id=?', id));
    });
  }
  const tasks = (tenant, person) =>
    all('SELECT * FROM wp_tasks WHERE tenant_id=? AND person_id=? ORDER BY created_at,task_id', tenant, person).map(
      taskView,
    );
  function saveTask(tenant, person, input, id, version) {
    return transaction(() => {
      const r = id && one('SELECT * FROM wp_tasks WHERE tenant_id=? AND person_id=? AND task_id=?', tenant, person, id);
      if (id && !r) fail(404, 'TASK_NOT_FOUND');
      if (r && r.version !== version) fail(409, 'TASK_VERSION_CONFLICT');
      const status = input.status ?? r?.status ?? 'todo',
        priority = input.priority ?? r?.priority ?? 'medium';
      if (!['todo', 'doing', 'done', 'cancelled'].includes(status) || !['low', 'medium', 'high'].includes(priority))
        fail(400, 'INVALID_TASK');
      const title = clean(input.title ?? r?.title, 240, true),
        at = iso(now());
      const due = input.dueAt === undefined ? r?.due_at : input.dueAt;
      const fields = [
        title,
        clean(input.description ?? r?.description, 1500),
        status,
        priority,
        category(input.category ?? r?.category),
        clean(input.project ?? r?.project, 64),
        due ? instant(due) : null,
        JSON.stringify(texts(input.subtasks ?? JSON.parse(r?.subtasks_json ?? '[]'), 240)),
        status === 'done' ? (r?.completed_at ?? at) : null,
      ];
      if (r)
        run(
          `UPDATE wp_tasks SET title=?,description=?,status=?,priority=?,category=?,project=?,due_at=?,subtasks_json=?,completed_at=?,
        updated_at=?,version=version+1 WHERE tenant_id=? AND task_id=?`,
          ...fields,
          at,
          tenant,
          id,
        );
      else {
        id = randomUUID();
        run(
          `INSERT INTO wp_tasks(tenant_id,person_id,task_id,title,description,status,priority,category,project,due_at,subtasks_json,completed_at,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          tenant,
          person,
          id,
          ...fields,
          at,
          at,
        );
      }
      run(
        'INSERT INTO wp_task_events VALUES(?,?,?,?,?,?,?)',
        randomUUID(),
        tenant,
        id,
        person,
        r ? 'updated' : 'created',
        JSON.stringify({ status }),
        at,
      );
      if (status === 'done' && r?.status !== 'done')
        insert(tenant, person, 'task_done', { summary: title, category: fields[4], project: fields[5] }, id);
      return taskView(one('SELECT * FROM wp_tasks WHERE tenant_id=? AND task_id=?', tenant, id));
    });
  }
  async function review(tenant, person, input, extract = false) {
    const entries = timeline(tenant, person, input.from ?? input.date, input.to ?? input.date);
    const name = extract ? 'extractTasks' : 'reviewTimeline';
    if (!aiClient?.[name]) fail(503, 'AI_UNCONFIGURED');
    const metrics = analytics.getAppActivity(tenant, person, input.from ?? input.date, input.to ?? input.date).kpis;
    const result = await aiClient[name]({ entries, metrics, question: clean(input.question, 500) });
    if (!extract) return { answer: clean(result?.answer ?? result, 4000, true) };
    const candidates = result?.candidates ?? result;
    if (!Array.isArray(candidates)) fail(502, 'INVALID_AI_RESULT');
    return {
      candidates: candidates
        .slice(0, 50)
        .map((r) => ({ title: clean(r.title, 240, true), description: clean(r.description, 1500) })),
    };
  }
  function botNote(tenant, person, input) {
    const id = clean(input.sourceId ?? input.source_id, 180, true);
    return transaction(() => insert(tenant, person, 'feishu_bot', input, id));
  }
  async function sync(tenant, source) {
    const bridge = source === 'sales' ? salesBridge : source === 'hr' ? hrBridge : null;
    if (!bridge?.readChanges) fail(503, 'BRIDGE_UNAVAILABLE');
    const cursor = () =>
      one('SELECT cursor_value FROM wp_bridge_cursors WHERE tenant_id=? AND bridge_source=?', tenant, source)
        ?.cursor_value ?? '';
    const before = cursor(),
      page = await bridge.readChanges({ tenantId: tenant, cursor: before });
    if (!Array.isArray(page?.events) || typeof page.nextCursor !== 'string') fail(502, 'INVALID_BRIDGE_PAGE');
    return transaction(() => {
      if (cursor() !== before) fail(409, 'CURSOR_CHANGED');
      let accepted = 0;
      for (const e of page.events) {
        if ((e.tenantId !== undefined && e.tenantId !== tenant) || !e.personId) fail(403, 'OUT_OF_SCOPE');
        const id = clean(e.eventId, 180, true),
          version = String(e.sourceVersion ?? e.version ?? '1'),
          at = iso(now());
        if (!run('INSERT OR IGNORE INTO wp_bridge_inbox VALUES(?,?,?,?,?)', tenant, source, id, version, at).changes)
          continue;
        const sourceId = clean(e.sourceId ?? id, 180, true);
        const old = all(
          `SELECT person_id,business_date FROM wp_timeline_entries WHERE tenant_id=? AND source=? AND source_id=? AND revoked_at IS NULL`,
          tenant,
          source + '_fact',
          sourceId,
        );
        if (old.some((r) => r.person_id !== e.personId)) fail(409, 'SOURCE_ID_CONFLICT');
        run(
          `UPDATE wp_timeline_entries SET revoked_at=? WHERE tenant_id=? AND source=? AND source_id=? AND revoked_at IS NULL`,
          at,
          tenant,
          source + '_fact',
          sourceId,
        );
        for (const r of old) markDirty(store, tenant, e.personId, r.business_date);
        if (!e.revoked && !e.revokedAt) insert(tenant, e.personId, source + '_fact', e, sourceId, version);
        accepted++;
      }
      run(
        `INSERT INTO wp_bridge_cursors VALUES(?,?,?,?) ON CONFLICT DO UPDATE SET cursor_value=excluded.cursor_value,updated_at=excluded.updated_at`,
        tenant,
        source,
        page.nextCursor,
        iso(now()),
      );
      return { accepted, nextCursor: page.nextCursor };
    });
  }
  return {
    timeline,
    add: (t, p, b) => transaction(() => insert(t, p, 'manual', b)),
    edit,
    tasks,
    saveTask,
    review,
    botNote,
    sync,
  };
}
