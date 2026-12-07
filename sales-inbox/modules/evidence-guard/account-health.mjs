import { dateInTimezone } from '../../business-clock.mjs';
import { immediate } from '../../store/schema.mjs';
import { DEFAULT_LIMITS, INTAKE_EVENT_TYPES, validWeComId, WECOM_DELETE_TRANSFER_SOURCE } from '../shared/contracts.mjs';

const day = 86400000;
const rank = { healthy: 0, warning: 1, danger: 2 };
const columns = `corp_id AS corpId, userid, registered_at AS registeredAt, hourly_added AS hourlyAdded,
  daily_added AS dailyAdded, daily_deleted_by_customer AS dailyDeletedByCustomer,
  daily_deleted_by_staff AS dailyDeletedByStaff, last_hour_key AS lastHourKey,
  last_day_key AS lastDayKey, updated_at AS updatedAt`;

export function ensureAccountHealthSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS account_health (
    corp_id TEXT NOT NULL, userid TEXT NOT NULL, registered_at TEXT,
    hourly_added INTEGER NOT NULL DEFAULT 0, daily_added INTEGER NOT NULL DEFAULT 0,
    daily_deleted_by_customer INTEGER NOT NULL DEFAULT 0, daily_deleted_by_staff INTEGER NOT NULL DEFAULT 0,
    last_hour_key TEXT, last_day_key TEXT, status TEXT NOT NULL DEFAULT 'healthy',
    alert_reasons_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL, PRIMARY KEY(corp_id, userid)
  );
  CREATE TABLE IF NOT EXISTS account_health_window (
    corp_id TEXT NOT NULL, userid TEXT NOT NULL, at_ms INTEGER NOT NULL,
    added INTEGER NOT NULL, deleted INTEGER NOT NULL, PRIMARY KEY(corp_id, userid, at_ms)
  ) WITHOUT ROWID;`);
}

export function createAccountHealthMonitor(db, { thresholds = {}, now = Date.now, onAlert } = {}) {
  ensureAccountHealthSchema(db);
  const limits = { ...DEFAULT_LIMITS, ...thresholds };
  const get = db.prepare('SELECT ' + columns + ' FROM account_health WHERE corp_id=? AND userid=?');
  const rolling = db.prepare(`SELECT COALESCE(sum(added),0) AS added, COALESCE(sum(deleted),0) AS deleted
    FROM account_health_window WHERE corp_id=? AND userid=? AND at_ms>? AND at_ms<=?`);
  function period(row, at) {
    const iso = new Date(at).toISOString();
    const hour = iso.slice(0, 13);
    const date = dateInTimezone(at);
    if (row.lastHourKey !== hour) row.hourlyAdded = 0;
    if (row.lastDayKey !== date) row.dailyAdded = row.dailyDeletedByCustomer = row.dailyDeletedByStaff = 0;
    row.lastHourKey = hour;
    row.lastDayKey = date;
  }
  function evaluate(row, at, { added, deleted }) {
    row.ageUnknown = !row.registeredAt;
    row.isWarming = !row.ageUnknown && at - Date.parse(row.registeredAt) < limits.newAccountAgeDays * day;
    row.singleDeleteRate = added ? deleted / added : null;
    row.status = 'healthy';
    row.alertReasons = [];
    function reason(code, severity, value, threshold) {
      row.alertReasons.push({ code, severity, value, threshold });
      if (rank[severity] > rank[row.status]) row.status = severity;
    }
    if (row.isWarming && row.dailyAdded >= limits.newAccountDailyLimit)
      reason('warming_daily_limit', 'warning', row.dailyAdded, limits.newAccountDailyLimit);
    if (!row.ageUnknown && !row.isWarming) {
      if (row.hourlyAdded >= limits.matureAccountHourlyLimit)
        reason('mature_hourly_limit', 'warning', row.hourlyAdded, limits.matureAccountHourlyLimit);
      if (row.dailyAdded >= limits.matureAccountDailyLimit)
        reason('mature_daily_limit', 'danger', row.dailyAdded, limits.matureAccountDailyLimit);
    }
    if (deleted >= limits.singleDeleteMinCount && row.singleDeleteRate > limits.singleDeleteRate)
      reason('single_delete_spike', 'danger', row.singleDeleteRate, limits.singleDeleteRate);
    if (row.dailyDeletedByStaff >= limits.singleDeleteMinCount)
      reason('staff_bulk_delete', 'danger', row.dailyDeletedByStaff, limits.singleDeleteMinCount);
    return row;
  }
  function update({ corpId, userid, registeredAt, type, source, occurredAt = now() }) {
    if (!validWeComId(corpId) || !validWeComId(userid)) throw new TypeError('无效的企微账号');
    const eventTime = new Date(occurredAt);
    const iso = eventTime.toISOString();
    const registered = registeredAt == null ? null : new Date(registeredAt).toISOString();
    let upgraded = false;
    const snapshot = immediate(db, () => {
      db.prepare(`INSERT INTO account_health(corp_id,userid,registered_at,updated_at) VALUES(?,?,?,?)
        ON CONFLICT(corp_id,userid) DO UPDATE SET registered_at=coalesce(excluded.registered_at,registered_at)`)
        .run(corpId, userid, registered, iso);
      const row = get.get(corpId, userid);
      // Late deliveries can still contribute to the current window, but never rewind it.
      const at = Math.max(+eventTime, Date.parse(row.updatedAt));
      period(row, at);
      row.updatedAt = new Date(at).toISOString();
      const totals = rolling.get(corpId, userid, at - day, at);
      const before = evaluate(row, at, totals).status;
      const transfer = source === WECOM_DELETE_TRANSFER_SOURCE || type === 'transfer_deleted';
      const added = Number(!transfer && (type === 'added' || type === 're_added'));
      const deleted = Number(!transfer && type === 'deleted_by_customer');
      if (iso.slice(0, 13) === row.lastHourKey) row.hourlyAdded += added;
      if (dateInTimezone(eventTime) === row.lastDayKey) {
        row.dailyAdded += added;
        row.dailyDeletedByCustomer += deleted;
        row.dailyDeletedByStaff += Number(!transfer && type === 'deleted_by_staff');
      }
      db.prepare('DELETE FROM account_health_window WHERE corp_id=? AND userid=? AND at_ms<=?').run(corpId, userid, at - day);
      if ((added || deleted) && +eventTime > at - day) {
        db.prepare(`INSERT INTO account_health_window VALUES(?,?,?,?,?) ON CONFLICT(corp_id,userid,at_ms)
          DO UPDATE SET added=added+excluded.added, deleted=deleted+excluded.deleted`).run(corpId, userid, +eventTime, added, deleted);
        totals.added += added;
        totals.deleted += deleted;
      }
      evaluate(row, at, totals);
      upgraded = !transfer && rank[row.status] > rank[before];
      db.prepare(`UPDATE account_health SET hourly_added=?, daily_added=?, daily_deleted_by_customer=?,
        daily_deleted_by_staff=?, last_hour_key=?, last_day_key=?, status=?, alert_reasons_json=?, updated_at=?
        WHERE corp_id=? AND userid=?`).run(row.hourlyAdded, row.dailyAdded, row.dailyDeletedByCustomer,
        row.dailyDeletedByStaff, row.lastHourKey, row.lastDayKey, row.status, JSON.stringify(row.alertReasons), row.updatedAt, corpId, userid);
      return row;
    });
    if (upgraded) onAlert?.(snapshot);
    return snapshot;
  }
  return {
    registerAccount: ({ corpId, userid, registeredAt = null }) => update({ corpId, userid, registeredAt }),
    recordEvent({ corpId, userid, type, source, occurredAt }) {
      if (!INTAKE_EVENT_TYPES.includes(type)) throw new TypeError('无效的账号事件');
      return update({ corpId, userid, type, source, occurredAt });
    },
    summarize({ corpIds, allowedUserIds } = {}) {
      const corps = corpIds == null ? null : JSON.stringify([...corpIds]);
      const users = allowedUserIds == null ? null : JSON.stringify([...allowedUserIds]);
      // Read counters and rolling totals from one SQLite snapshot, even during concurrent intake.
      const items = db.prepare(`WITH accounts AS (
        SELECT ${columns}, max(?, round(unixepoch(updated_at,'subsec') * 1000)) AS at
        FROM account_health WHERE (? IS NULL OR corp_id IN (SELECT value FROM json_each(?)))
        AND (? IS NULL OR userid IN (SELECT value FROM json_each(?))))
        SELECT a.*, coalesce(sum(w.added),0) AS added, coalesce(sum(w.deleted),0) AS deleted
        FROM accounts a LEFT JOIN account_health_window w ON w.corp_id=a.corpId AND w.userid=a.userid
        AND w.at_ms>a.at-? AND w.at_ms<=a.at GROUP BY a.corpId,a.userid ORDER BY a.corpId,a.userid`)
        .all(now(), corps, corps, users, users, day).map(({ at, added, deleted, ...row }) => {
          period(row, at);
          return evaluate(row, at, { added, deleted });
        });
      const alerts = items.filter(row => row.status !== 'healthy');
      return { totalAccounts: items.length, warmingAccounts: items.filter(row => row.isWarming).length,
        unknownAgeAccounts: items.filter(row => row.ageUnknown).length, riskyAccounts: alerts.length, alerts, items };
    },
  };
}
