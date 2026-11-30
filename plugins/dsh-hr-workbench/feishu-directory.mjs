/** Read the scoped Feishu EHR roster with a bounded, cancellable tenant-token request. */
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { identifier, jsonObject } from './shared.mjs'
import { fileLimit } from './files.mjs'

const apiOrigin = 'https://open.feishu.cn'
const statuses = { 1: '待入职', 2: '在职', 3: '取消入职', 4: '待离职', 5: '离职' }
const employment = { 1: '全职', 2: '实习', 3: '顾问', 4: '外包', 5: '承包商' }
const clean = value => typeof value === 'string' ? value.trim() : ''
const named = value => clean(value) || clean(value?.name)
const attachmentFields = { id_photo_po_side: '证件正面', id_photo_em_side: '证件反面', id_photo: '证件照',
  diploma_photo: '学历证书', graduation_cert: '毕业证书', cert_of_merit: '荣誉证书', offboarding_file: '离职材料' }
function originals(number, item) {
  const groups = Object.entries(attachmentFields).map(([key, label]) => [label, item.system_fields[key] ?? []])
  let incomplete = item.custom_fields != null && !Array.isArray(item.custom_fields)
  for (const field of Array.isArray(item.custom_fields) ? item.custom_fields : []) {
    if (field?.type !== 'file' || !field.value) continue
    try {
      const decoded = typeof field.value === 'string' ? JSON.parse(field.value) : field.value
      groups.push([clean(field.label) || '自定义附件', jsonObject(decoded) ? [decoded] : decoded])
    } catch (error) { incomplete = true }
  }
  const items = new Map()
  for (const [category, group] of groups) {
    if (!Array.isArray(group)) { incomplete = true; continue }
    for (const file of group) {
      const token = clean(file?.id)
      if (!identifier(token) || items.size >= 100) { incomplete = true; continue }
      const title = clean(file?.name).split(/[\\/]/).at(-1).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 150) || category
      const id = createHash('sha256').update(number + '\0' + token).digest('hex')
      items.set(id, { id, token, title, category: category.slice(0, 100),
        size: Number.isSafeInteger(file?.size) && file.size >= 0 ? file.size : 0 })
    }
  }
  return { items: [...items.values()], incomplete }
}
export const openId = value => typeof value === 'string' && /^ou_[A-Za-z0-9_-]{1,117}$/.test(value)

export function pilotValid(items, allowEmpty = false) {
  if (!jsonObject(items)) return false
  const pairs = Object.entries(items)
  return (allowEmpty || pairs.length > 0) && pairs.length <= 2 &&
    pairs.every(([id, number]) => openId(id) && typeof number === 'string' && number.trim() === number && number.length > 0 && number.length <= 80) &&
    new Set(pairs.map(([, number]) => number.toLowerCase())).size === pairs.length
}

/** Use the company app granted EHR read access. */
export function loadDirectory(config, tenantId, fetcher = fetch, loginApp = null) {
  const file = config.ehrConfig
  const raw = file ? JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : config.ehrUseHrLoginApp ? loginApp : null
  if (config.ehrUseHrLoginApp && !raw) throw new Error('复用飞书人事连接需要人事登录应用凭据')
  if (raw && (raw.tenantId !== tenantId || !/^cli_[A-Za-z0-9]{8,64}$/.test(raw.appId ?? '') ||
      typeof raw.appSecret !== 'string' || !raw.appSecret.trim())) throw new Error('飞书人事应用凭据或租户配置无效')
  const seconds = config.ehrTimeout ?? 120
  const interval = config.ehrInterval ?? 0.65
  if (!Number.isFinite(seconds) || seconds < 15 || seconds > 1800 || !Number.isFinite(interval) || interval < 0.6 || interval > 10) {
    throw new Error('飞书人事读取超时或请求间隔配置无效')
  }
  async function token(signal) {
    if (!raw) throw new Error('飞书人事读取尚未配置')
    const response = await fetcher(apiOrigin + '/open-apis/auth/v3/tenant_access_token/internal', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: raw.appId, app_secret: raw.appSecret }), redirect: 'error', signal,
    })
    const body = await response.json()
    if (!response.ok || body.code !== 0 || typeof body.tenant_access_token !== 'string' || !body.tenant_access_token) {
      throw new Error('飞书人事应用鉴权失败')
    }
    return body.tenant_access_token
  }
  return { configured: Boolean(raw), appId: raw?.appId ?? '', sourceKey: raw ? 'feishu:' + tenantId + ':' + raw.appId : null,
    timeout: seconds * 1000,
    async downloadAttachment(id, shutdown) {
      if (!identifier(id)) throw new Error('飞书附件标识无效')
      const signal = AbortSignal.any([shutdown, AbortSignal.timeout(25_000)])
      const bearer = await token(signal)
      const response = await fetcher(apiOrigin + '/open-apis/ehr/v1/attachments/' + id, {
        headers: { Authorization: 'Bearer ' + bearer }, redirect: 'error', signal,
      })
      if (!response.ok || !response.body || Number(response.headers.get('content-length')) > fileLimit ||
          (response.headers.get('content-type') ?? '').includes('json')) {
        await response.body?.cancel()
        throw new Error('飞书附件读取未完成')
      }
      const chunks = []
      let bytes = 0
      for await (const chunk of response.body) {
        bytes += chunk.length
        if (bytes > fileLimit) throw new Error('飞书附件超出读取限制')
        chunks.push(chunk)
      }
      if (!bytes) throw new Error('飞书返回了空附件')
      return Buffer.concat(chunks, bytes)
    },
    async read(settings, shutdown, { withAttachments = false } = {}) {
      if (!raw || settings.scope === 'pilot' && !pilotValid(settings.pilot_employees)) throw new Error('飞书人事读取尚未配置')
      const signal = AbortSignal.any([shutdown, AbortSignal.timeout(seconds * 1000)])
      const bearer = await token(signal)
      let nextAt = Date.now()
      async function get(path, query) {
        const url = new URL(path, apiOrigin)
        url.search = query
        for (let attempt = 0; attempt < 3; attempt++) {
          await delay(Math.max(0, nextAt - Date.now()), undefined, { signal })
          nextAt = Date.now() + interval * 1000
          const response = await fetcher(url, { headers: { Authorization: 'Bearer ' + bearer }, redirect: 'error', signal })
          if (response.status >= 500 || response.status === 429) {
            await response.body?.cancel()
            continue
          }
          const result = await response.json()
          if (String(result.code) === '40004' && path.startsWith('/open-apis/contact/')) return null
          if (!response.ok || result.code !== 0 || !jsonObject(result.data)) throw new Error('飞书人事读取未完成')
          return result.data
        }
        throw new Error('飞书人事读取未完成')
      }
      const params = new URLSearchParams({ view: 'full', page_size: '100', user_id_type: 'open_id' })
      const pilot = settings.scope === 'pilot' ? new Map(Object.entries(settings.pilot_employees)) : null
      if (pilot) for (const id of pilot.keys()) params.append('user_ids', id)
      const entries = [], users = new Set(), numbers = new Set(), cursors = new Set(), departments = new Map()
      const warnings = {}
      const warn = kind => { warnings[kind] = (warnings[kind] ?? 0) + 1 }
      for (;;) {
        const page = await get('/open-apis/ehr/v1/employees', params)
        if (!Array.isArray(page.items) || typeof page.has_more !== 'boolean') throw new Error('飞书返回了不完整的花名册')
        for (const item of page.items) {
          if (!jsonObject(item?.system_fields)) throw new Error('飞书返回了无效的员工记录')
          const f = item.system_fields
          const id = clean(item.user_id), number = clean(f.employee_no), name = clean(f.name)
          if (pilot && (!pilot.has(id) || users.has(id) || number && number !== pilot.get(id))) throw new Error('飞书返回的人员与试点范围不符')
          if (users.has(id) && id || number && numbers.has(number.toLowerCase())) throw new Error('飞书花名册存在重复标识或工号')
          if (id) users.add(id)
          if (number) numbers.add(number.toLowerCase())
          if (!name || !number) { warn(!number ? 'missing_work_number' : 'missing_name'); continue }
          if (f.status != null && f.status !== 0 && (!Number.isInteger(f.status) || !Object.hasOwn(statuses, f.status))) {
            throw new Error('飞书返回了无法识别的人员状态')
          }
          const departmentId = clean(f.department_id)
          if (departmentId && !withAttachments && !departments.has(departmentId)) {
            if (!identifier(departmentId)) throw new Error('飞书返回了无效的部门标识')
            const dept = await get('/open-apis/contact/v3/departments/' + departmentId, new URLSearchParams({ department_id_type: 'open_department_id' }))
            departments.set(departmentId, clean(dept?.department?.name))
          }
          const department = departments.get(departmentId)
          if (departmentId && !withAttachments && !department) warn('department_unavailable')
          if (f.employee_type != null && !Object.hasOwn(employment, f.employee_type)) warn('employment_type_unavailable')
          const values = { name, number, department, job: named(f.job), status: statuses[f.status], hire_date: clean(f.hire_date),
            last_day: clean(f.last_day), manager: named(f.manager), employment_type: employment[f.employee_type],
            work_location: named(f.work_location), email: clean(f.email), mobile: clean(f.mobile) }
          entries.push({ id, values: Object.fromEntries(Object.entries(values).filter(([, value]) => value)),
            hasLastDay: typeof f.last_day === 'string', ...(withAttachments && { originals: originals(number, item) }) })
        }
        if (!page.has_more) break
        const cursor = clean(page.page_token)
        if (!cursor || cursors.has(cursor) || cursors.size >= 1000) throw new Error('飞书花名册分页未完成')
        cursors.add(cursor)
        params.set('page_token', cursor)
      }
      if (pilot) for (const id of pilot.keys()) if (!users.has(id)) warn('employee_not_returned')
      return { entries, warnings }
    } }
}
