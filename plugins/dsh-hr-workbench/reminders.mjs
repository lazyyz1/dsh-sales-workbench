/** Reconcile contract and probation reminders using existing employee dates and task rows. */
import { randomUUID } from 'node:crypto'
import { audit, dateStamp, dayMs, int, onRollStatuses, saveSetting, setting, today, transaction, validDay } from './shared.mjs'

const marker = 'native_reminders_day'
const titles = { contract: '合同到期提醒', probation: '试用期转正提醒' }
const system = { identityId: 'hr-reminders', actor: { name: '系统提醒' } }
const date = value => validDay(value) ? value : null

function probationDue(profile, details) {
  const status = details.conversion_status
  if (['已转正', '无需转正'].includes(status) || status !== '待转正' && profile.status !== '试用期') return null
  if (validDay(details.conversion_date)) return details.conversion_date
  if (!validDay(profile.hire_date) || !int(details.probation_months, 1, 120_000)) return null
  const due = new Date(dateStamp(profile.hire_date))
  const day = due.getUTCDate()
  due.setUTCDate(1)
  due.setUTCMonth(due.getUTCMonth() + details.probation_months)
  const month = due.getUTCMonth()
  due.setUTCDate(day)
  if (due.getUTCMonth() !== month) due.setUTCDate(0)
  return due.getUTCFullYear() <= 9999 ? due.toISOString().slice(0, 10) : null
}

export function createReminders(db, config, mapping) {
  const contractDays = config.contractReminderDays ?? 30
  const probationDays = config.probationReminderDays ?? 7
  if (!int(contractDays, 0) || !int(probationDays, 0)) throw new Error('合同到期或试用期提醒天数无效')
  function reconcile(day = today()) {
    const accounts = db.prepare('SELECT actor_id,role FROM access_accounts WHERE enabled=1 ORDER BY actor_id').all()
    const owner = accounts.find(row => mapping.accessOwners?.has(row.actor_id)) ?? accounts.find(row => row.role === 'admin')
    const entries = db.prepare("SELECT id,profile,hr_decrypt(details) AS details FROM employees WHERE voided_at IS NULL AND " +
      "json_extract(profile,'$.status') IN ('在职','试用期','待离职')").all()
    const wanted = new Map()
    for (const entry of entries) {
      const profile = JSON.parse(entry.profile), details = JSON.parse(entry.details)
      if (!onRollStatuses.has(profile.status)) continue
      const contract = details.contract_type === '无固定期限劳动合同' ? null : date(details.contract_end)
      const probation = probationDue(profile, details)
      for (const [kind, due, lead] of [['contract', contract, contractDays], ['probation', probation, probationDays]]) {
        if (due && (dateStamp(due) - dateStamp(day)) / dayMs <= lead) wanted.set(entry.id + ':' + kind, { employeeId: entry.id, kind, due })
      }
    }
    const now = new Date().toISOString()
    const existing = db.prepare('SELECT id,employee_id,reminder_kind,completed_at,due_date,title FROM tasks WHERE reminder_kind IS NOT NULL').all()
    for (const task of existing) {
      const key = task.employee_id + ':' + task.reminder_kind
      const next = wanted.get(key)
      wanted.delete(key)
      const details = { employee_id: task.employee_id, due_date: task.due_date }
      if (!next && !task.completed_at) {
        db.prepare('UPDATE tasks SET completed_at=?,completed_by=?,revision=revision+1 WHERE id=?').run(now, system.actor.name, task.id)
        audit(db, system, 'reminder.close', task.id, task.title, details)
      }
      if (next && (task.completed_at || task.due_date !== next.due)) {
        db.prepare('UPDATE tasks SET due_date=?,completed_at=NULL,completed_by=NULL,revision=revision+1 WHERE id=?').run(next.due, task.id)
        audit(db, system, task.completed_at ? 'reminder.reopen' : 'reminder.update', task.id, task.title,
          { ...details, due_date: { before: task.due_date, after: next.due } })
      }
    }
    if (owner) for (const { employeeId, kind, due } of wanted.values()) {
      const id = randomUUID().replaceAll('-', '')
      db.prepare('INSERT INTO tasks(id,title,employee_id,owner_id,due_date,created_by,created_at,reminder_kind) VALUES (?,?,?,?,?,?,?,?)')
        .run(id, titles[kind], employeeId, owner.actor_id, due, system.actor.name, now, kind)
      audit(db, system, 'reminder.add', id, titles[kind], { employee_id: employeeId, due_date: due })
    }
    saveSetting(db, marker, day)
  }
  return { reconcile, async tick() {
    const day = today()
    if (setting(db, marker) === day) return
    transaction(db, () => {
      if (setting(db, marker) !== day) reconcile(day)
    }, true)
  } }
}
