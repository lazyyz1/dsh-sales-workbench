/** Workbench home and manual task actions against the existing HR SQLite schema. */

const columns = 'id, title, employee_id, owner_id, due_date, due_time, created_at, created_by, completed_at, completed_by, revision, reminder_kind'
const fields = ['title', 'employee_id', 'owner_id', 'due_date', 'due_time']
const taskId = /^[a-zA-Z0-9_-]{1,64}$/
const submissionId = /^(?:[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}|[a-f\d]{12}4[a-f\d]{3}[89ab][a-f\d]{15})$/i
const officeDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Singapore' })

function inTransaction(db, begin, operation) {
  db.exec(begin)
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

function workbenchData(db, now) {
  const people = db.prepare(`SELECT id, number, json_extract(profile,'$.name') AS name, json_extract(profile,'$.status') AS status
                            FROM employees WHERE voided_at IS NULL ORDER BY number COLLATE NOCASE`).all()
  const sync = db.prepare("SELECT id,status,message FROM roster_runs ORDER BY CASE WHEN status IN ('reading','preview') THEN 0 ELSE 1 END, created_at DESC LIMIT 1").get()
  return {
    today: officeDate.format(now),
    on_roll: people.filter(({ status }) => ['在职', '试用期', '待离职'].includes(status)).length,
    employee_choices: people.map(({ id, name, number }) => ({ id, name, number })),
    sync_attention: sync && ['preview', 'failed', 'reading'].includes(sync.status) ? sync : null,
    pending_imports: db.prepare("SELECT count(*) AS count FROM employee_imports WHERE status='pending' AND deleted_at IS NULL").get().count,
    tasks: db.prepare(`SELECT ${columns} FROM tasks WHERE deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM employees WHERE id=tasks.employee_id AND voided_at IS NOT NULL) ORDER BY due_date,id`).all(),
  }
}

/**
 * Read the Home and Tasks data in one SQLite snapshot without selecting sensitive fields.
 * @param db - Open HR workbench database.
 * @param now - Time used for the workbench date in Singapore.
 * @returns The existing client payload for Home and Tasks.
 */
export function readWorkbench(db, now = new Date()) {
  return inTransaction(db, 'BEGIN', () => workbenchData(db, now))
}

function failure(status, detail) {
  return { status, body: { detail } }
}

function audit(db, identity, action, task, details = {}) {
  db.prepare('INSERT INTO audit(action,entity_id,title,actor_id,actor_name,at,details) VALUES (?,?,?,?,?,?,?)')
    .run(action, task.id, task.title, identity.identityId, identity.actor.name, new Date().toISOString(), JSON.stringify(details))
}

function activeEmployee(db, id) {
  return id === null || Boolean(db.prepare('SELECT 1 FROM employees WHERE id=? AND voided_at IS NULL').get(id))
}

function normalizeFields(db, body, current) {
  const { employee_id = null, owner_id, due_date, due_time = current?.due_time ?? null } = body
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  if (!title || [...body.title].length > 100 || typeof owner_id !== 'string' ||
      !db.prepare('SELECT 1 FROM access_accounts WHERE actor_id=? AND enabled=1').get(owner_id)) return null
  if (typeof due_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(due_date) || due_date.startsWith('0000')) return null
  const date = new Date(`${due_date}T00:00:00Z`)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== due_date) return null
  if (due_time !== null && (typeof due_time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(due_time))) return null
  if (employee_id !== null && (typeof employee_id !== 'string' || !activeEmployee(db, employee_id))) return null
  return { title, employee_id, owner_id, due_date, due_time }
}

function readTask(db, id) {
  return db.prepare(`SELECT ${columns}, deleted_at FROM tasks WHERE id=?`).get(id)
}

function publicTask({ deleted_at, ...task }) {
  return task
}

function createTask(db, body, identity) {
  if (typeof body.id !== 'string' || !submissionId.test(body.id)) return failure(422, '待办编号无效')
  const values = normalizeFields(db, body)
  if (!values) return failure(422, '请核对事项名称、负责人和日期')
  const id = body.id.toLowerCase().replaceAll('-', '')
  const existing = readTask(db, id)
  if (existing) {
    const creation = db.prepare("SELECT actor_id FROM audit WHERE action='task.add' AND entity_id=? ORDER BY id LIMIT 1").get(id)
    return existing.deleted_at || creation?.actor_id !== identity.identityId || fields.some(key => existing[key] !== values[key])
      ? failure(409, '本次待办已保存或删除，请刷新后查看')
      : { status: 201, body: publicTask(existing) }
  }
  db.prepare('INSERT INTO tasks(id,title,employee_id,owner_id,due_date,due_time,created_at,created_by) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, values.title, values.employee_id, values.owner_id, values.due_date, values.due_time, new Date().toISOString(), identity.actor.name)
  const task = readTask(db, id)
  audit(db, identity, 'task.add', task, { owner_id: task.owner_id, due_date: task.due_date, employee_id: task.employee_id })
  return { status: 201, body: publicTask(task) }
}

export function completeTasks(db, ids, identity, reviewId) {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !taskId.test(id))) {
    return failure(422, '请核对待办编号')
  }
  const tasks = [...new Set(ids)].map(id => readTask(db, id))
  if (tasks.some(task => !task || task.deleted_at || !activeEmployee(db, task.employee_id))) return failure(404, '待办不存在')
  if (tasks.some(task => task.reminder_kind)) return failure(409, '请在员工档案更新合同或转正信息')
  const timestamp = new Date().toISOString()
  for (const task of tasks) {
    if (task.completed_at) continue
    db.prepare('UPDATE tasks SET completed_at=?, completed_by=?, revision=revision+1 WHERE id=?').run(timestamp, identity.actor.name, task.id)
    audit(db, identity, 'task.complete', task, reviewId ? { review_id: reviewId } : undefined)
  }
  return { status: 200, body: { count: tasks.length } }
}

function changeTask(db, id, action, body, identity) {
  if (!taskId.test(id)) return failure(404, '待办不存在')
  if (action === 'complete') {
    const result = completeTasks(db, [id], identity)
    return result.status === 200 ? { status: 200, body: publicTask(readTask(db, id)) } : result
  }
  const { revision } = body
  if (!Number.isSafeInteger(revision) || revision < 1) return failure(422, '待办版本无效')
  const task = readTask(db, id)
  if (!task || !activeEmployee(db, task.employee_id)) return failure(404, '待办不存在')
  if (task.reminder_kind) return failure(409, '自动提醒由员工档案维护')
  if (task.deleted_at) return action === 'delete' && task.revision === revision + 1 ? { status: 204 } : failure(404, '待办不存在')
  if (task.revision !== revision) return failure(409, '这条待办已更新，请刷新后重试')
  if (action === 'delete') {
    db.prepare('UPDATE tasks SET deleted_at=?, revision=revision+1 WHERE id=?').run(new Date().toISOString(), id)
    audit(db, identity, 'task.delete', task)
    return { status: 204 }
  }
  if (action === 'reopen') {
    if (task.completed_at) {
      db.prepare('UPDATE tasks SET completed_at=NULL, completed_by=NULL, revision=revision+1 WHERE id=?').run(id)
      audit(db, identity, 'task.reopen', task)
    }
    return { status: 200, body: publicTask(readTask(db, id)) }
  }
  if (task.completed_at) return failure(409, '该事项已完成，请刷新待办')
  const values = normalizeFields(db, body, task)
  if (!values) return failure(422, '请核对事项名称、负责人和日期')
  const differences = Object.fromEntries(fields.filter(key => task[key] !== values[key])
    .map(key => [key, { before: task[key], after: values[key] }]))
  if (Object.keys(differences).length) {
    db.prepare('UPDATE tasks SET title=?, employee_id=?, owner_id=?, due_date=?, due_time=?, revision=revision+1 WHERE id=?')
      .run(values.title, values.employee_id, values.owner_id, values.due_date, values.due_time, id)
    audit(db, identity, 'task.edit', { id, title: values.title }, differences)
  }
  return { status: 200, body: publicTask(readTask(db, id)) }
}

/**
 * Execute a manual task action with an atomic audit write.
 * @param db - Open HR workbench database.
 * @param suffix - Path after the tasks route.
 * @param body - Parsed request fields.
 * @param identity - HR identity resolved from the current authenticated Sales session.
 * @returns HTTP outcome for the requested action.
 */
export function writeTask(db, suffix, body, identity) {
  const match = /^\/([a-zA-Z0-9_-]{1,64})\/(edit|reopen|complete|delete)$/.exec(suffix)
  if (suffix !== '' && suffix !== '/complete' && !match) return failure(404, '找不到此操作')
  const operation = () => {
    if (!db.prepare('SELECT 1 FROM access_accounts WHERE actor_id=? AND open_id=? AND enabled=1')
      .get(identity.actor.id, identity.actor.open_id)) return failure(403, '当前账号没有人事访问权限')
    return match ? changeTask(db, match[1], match[2], body, identity)
      : suffix === '/complete' ? completeTasks(db, body.task_ids, identity) : createTask(db, body, identity)
  }
  return db.isTransaction ? operation() : inTransaction(db, 'BEGIN IMMEDIATE', operation)
}
