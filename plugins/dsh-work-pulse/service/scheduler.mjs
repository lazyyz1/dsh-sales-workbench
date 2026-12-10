import { randomUUID } from 'node:crypto';
import { iso, localTime, shiftDate } from './db.mjs';

function safeTickErrorMeta(err, stage) {
  const code =
    typeof err?.code === 'string' && err.code.trim()
      ? err.code.trim().slice(0, 64)
      : typeof err?.status === 'number'
        ? `HTTP_${err.status}`
        : err?.name && typeof err.name === 'string'
          ? err.name.slice(0, 64)
          : 'UNKNOWN_ERROR';
  return {
    stage: stage || 'unknown',
    error: code,
    ...(typeof err?.status === 'number' ? { status: err.status } : {}),
  };
}

export function createScheduler({
  store,
  reports,
  archive,
  now,
  config,
  logger,
  timelineTasks,
  salesBridge,
  hrBridge,
}) {
  const { one, all, run, transaction } = store;
  let timer,
    flight,
    stopping = false,
    tickStage = 'init';
  function enqueue(person, date, dirty) {
    const { tenant_id: t, person_id: p } = person,
      at = iso(now());
    run(
      `INSERT OR IGNORE INTO wp_jobs(job_id,tenant_id,person_id,business_date,job_kind,status,created_at,updated_at)
      VALUES(?,?,?,?,'nightly_daily_publish','queued',?,?)`,
      randomUUID(),
      t,
      p,
      date,
      at,
      at,
    );
    if (dirty)
      run(
        `UPDATE wp_jobs SET status='queued',error='',result_json='{}',updated_at=? WHERE tenant_id=? AND person_id=?
      AND business_date=? AND job_kind='nightly_daily_publish' AND status='completed'`,
        at,
        t,
        p,
        date,
      );
  }
  function schedule() {
    for (const person of all(`SELECT p.*,d.timezone,d.daily_cutoff FROM wp_profiles p JOIN wp_department_targets d USING(tenant_id,department_id)
      WHERE p.status='active'`)) {
      const { tenant_id: t, person_id: p, timezone } = person,
        wall = localTime(now(), timezone);
      const due = wall.hm >= person.daily_cutoff ? wall.date : shiftDate(wall.date, -1);
      const key = 'nightly-through:' + JSON.stringify([t, p]);
      const last = one('SELECT value FROM wp_schema_meta WHERE key=?', key)?.value;
      let day = last ? shiftDate(last, 1) : localTime(Date.parse(person.created_at), timezone).date;
      transaction(() => {
        for (let i = 0; day <= due && i < 366; i++, day = shiftDate(day, 1)) {
          enqueue(person, day, false);
          run('INSERT INTO wp_schema_meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, day);
        }
        for (const dirty of all(
          'SELECT business_date FROM wp_dirty_days WHERE tenant_id=? AND person_id=? AND business_date<=?',
          t,
          p,
          due,
        ))
          enqueue(person, dirty.business_date, true);
      });
    }
  }
  async function processJob(j) {
    const { tenant_id: t, person_id: p, business_date: date } = j;
    const dirty =
      one('SELECT generation FROM wp_dirty_days WHERE tenant_id=? AND person_id=? AND business_date=?', t, p, date)
        ?.generation ?? 0;
    const finish = (result) =>
      transaction(() => {
        run(
          "UPDATE wp_jobs SET status='completed',result_json=?,error='',updated_at=? WHERE job_id=?",
          JSON.stringify(result),
          iso(now()),
          j.job_id,
        );
        run(
          'DELETE FROM wp_dirty_days WHERE tenant_id=? AND person_id=? AND business_date=? AND generation=?',
          t,
          p,
          date,
          dirty,
        );
      });
    run("UPDATE wp_jobs SET status='running',updated_at=? WHERE job_id=?", iso(now()), j.job_id);
    try {
      const official = one(
        'SELECT * FROM wp_reports WHERE tenant_id=? AND person_id=? AND from_date=? AND is_official_daily=1',
        t,
        p,
        date,
      );
      if (official?.manual_locked || official?.withdrawn_at) {
        finish({ skipped: 'protected' });
        return;
      }
      const receipt = JSON.parse(j.result_json);
      let id = official?.id;
      if (!id || (dirty && (receipt.generation !== dirty || receipt.reportId !== id))) {
        id = (
          await reports.generate(t, p, { date, templateId: official?.template_id }, (saved) => {
            run(
              'UPDATE wp_jobs SET result_json=? WHERE job_id=?',
              JSON.stringify({ reportId: saved.id, generation: dirty }),
              j.job_id,
            );
          })
        ).id;
      }
      run(
        'UPDATE wp_jobs SET result_json=? WHERE job_id=?',
        JSON.stringify({ reportId: id, generation: dirty }),
        j.job_id,
      );
      const published = await archive.publish(t, p, id);
      finish({ ...published, generation: dirty });
    } catch (e) {
      const review = e?.status === 409 && !['PUBLICATION_IN_PROGRESS', 'REPORT_VERSION_CONFLICT'].includes(e?.code);
      const errorCode =
        typeof e?.status === 'number' && typeof e?.code === 'string' && e.code.trim()
          ? e.code.trim().slice(0, 64)
          : 'NIGHTLY_PUBLISH_FAILED';
      run(
        'UPDATE wp_jobs SET status=?,error=?,updated_at=? WHERE job_id=?',
        review ? 'needs_review' : 'failed',
        errorCode,
        iso(now()),
        j.job_id,
      );
    }
  }
  async function work() {
    tickStage = 'bridge-sync';
    for (const { tenant_id } of all("SELECT DISTINCT tenant_id FROM wp_profiles WHERE status='active'")) {
      for (const [source, bridge] of [
        ['sales', salesBridge],
        ['hr', hrBridge],
      ]) {
        if (stopping || !store.held) return;
        if (bridge?.readChanges) {
          try {
            await timelineTasks.sync(tenant_id, source);
          } catch {
            logger?.warn?.('Work Pulse bridge sync failed', source);
          }
        }
      }
    }
    tickStage = 'schedule';
    schedule();
    tickStage = 'jobs';
    const retry = iso(now() - (config.schedulerRetryMs ?? 300000));
    for (const j of all(
      `SELECT j.* FROM wp_jobs j JOIN wp_profiles p USING(tenant_id,person_id) WHERE p.status='active'
      AND job_kind='nightly_daily_publish' AND (j.status IN ('queued','running') OR (j.status='failed' AND j.updated_at<=?))
      ORDER BY j.business_date,j.created_at LIMIT 200`,
      retry,
    )) {
      if (stopping || !store.held) break;
      await processJob(j);
    }
  }
  function tick() {
    if (stopping || !store.held) return Promise.resolve();
    if (!flight)
      flight = Promise.resolve()
        .then(work)
        .finally(() => {
          flight = null;
        });
    return flight;
  }
  function start() {
    if (timer || stopping || !store.held) return;
    const go = () =>
      tick().catch((err) => logger?.warn?.('Work Pulse scheduler tick failed', safeTickErrorMeta(err, tickStage)));
    go();
    timer = setInterval(go, config.schedulerIntervalMs ?? 60000);
    timer.unref();
  }
  async function stop() {
    stopping = true;
    clearInterval(timer);
    await flight;
  }
  return { start, tick, stop };
}
