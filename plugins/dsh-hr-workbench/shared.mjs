/** Shared database, calendar date and HTTP response functions for the native HR routes. */
const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Singapore' })
const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Singapore', timeStyle: 'short' })
export const onRollStatuses = new Set(['在职', '试用期', '待离职'])
export const today = (now = new Date()) => dayFormat.format(now)
export const officeTime = (now = new Date()) => timeFormat.format(now)
export const dayMs = 86_400_000
export const dateStamp = value => Date.parse(value + 'T00:00:00Z')
export const offsetDay = (day, amount) => new Date(dateStamp(day) + amount * dayMs).toISOString().slice(0, 10)
export const weekday = day => new Date(dateStamp(day)).getUTCDay() || 7
export function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) || value.startsWith('0000')) return false
  const timestamp = dateStamp(value)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
}
export function dateRange(from, to) {
  const length = Math.round((dateStamp(to) - dateStamp(from)) / dayMs) + 1
  return Array.from({ length: Math.max(0, length) }, (_, i) => offsetDay(from, i))
}
export const ok = (body, status = 200) => ({ status, body })
export const fail = (status, detail, extra) => ({ status, body: { detail, ...extra } })
export const jsonObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const int = (value, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max
export const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)

/** Run synchronous database work in one transaction. */
export function transaction(db, operation, write = false) {
  db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

export function audit(db, identity, action, id, title, details) {
  db.prepare('INSERT INTO audit(action,entity_id,title,actor_id,actor_name,at,details) VALUES (?,?,?,?,?,?,?)')
    .run(action, id, title, identity.identityId, identity.actor.name, new Date().toISOString(), JSON.stringify(details))
}

export function setting(db, key) {
  const row = db.prepare('SELECT value FROM workbench_settings WHERE key=?').get(key)
  return row ? JSON.parse(row.value) : undefined
}
export function saveSetting(db, key, value) {
  db.prepare('INSERT INTO workbench_settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, JSON.stringify(value))
}

export function people(db) {
  return db.prepare('SELECT id, profile, revision FROM employees WHERE voided_at IS NULL ORDER BY number COLLATE NOCASE').all()
    .map(row => {
      const profile = JSON.parse(row.profile)
      const hire = profile.hire_date?.trim().slice(0, 10)
      const last = profile.last_day?.trim().slice(0, 10)
      return { ...profile, id: row.id, revision: row.revision, hire_date: validDay(hire) ? hire : null,
        last_day: validDay(last) ? last : null }
    })
}
export const employed = (person, day) => (!person.hire_date || day >= person.hire_date) && (!person.last_day || day <= person.last_day)
export const onRoll = (person, day) => employed(person, day) && (!person.status || onRollStatuses.has(person.status) || Boolean(person.last_day))
