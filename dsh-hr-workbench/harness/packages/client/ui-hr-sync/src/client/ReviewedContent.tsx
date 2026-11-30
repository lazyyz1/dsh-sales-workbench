/** Synced Feishu content with inline editing, a draft bar, automatic sync and an activity drawer. */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Button, IconInfoOutlineRegular, IconSearchOutlineRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { AddRecords } from './AddRecords.tsx'
import { OptionChip, type OptionColors } from './OptionChip.tsx'
import { isInterviewField, SuggestedField, suggestedOptions } from './SuggestedField.tsx'
import type { Known, TableField } from './pasteParse.ts'
import { cloudReviewApi, HrApiError, type CloudBatchResult, type CloudLink } from './api.ts'
import css from './CloudCatalog.module.css'
import tableCss from './SyncPage.module.css'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { HistoryDrawer, type HistoryItem } from './HistoryDrawer.tsx'

type Copy = PropsLocale<'hrSync'>['t']
type Row = Record<string, unknown>
interface Snapshot {
  kind: string
  title: string
  columns: Record<string, { name: string; type: number; edit: boolean }>
  column_order?: readonly string[]
  select_options?: Readonly<Record<string, readonly string[]>>
  select_option_colors?: Readonly<Record<string, OptionColors>>
  rows: Record<string, Row>
  order: readonly string[]
  views: Record<string, { name: string; keys: readonly string[] }>
  guard: Record<string, { edit: boolean; type: string }>
  merges?: readonly unknown[]
  allow_delete?: boolean
}
interface Review {
  id: string
  direction: 'in' | 'out'
  status: string
  result?: string | null
}
interface DeletePreview {
  confirmation: string
  hidden_fields: number
}
interface BatchDeleteRow {
  readonly key: string
  readonly label: string
  readonly base: Row
  readonly preview: DeletePreview
}
interface WriteCommand {
  readonly op: 'edit' | 'add' | 'delete'
  readonly key: string
  readonly field?: string
  readonly value?: unknown
  readonly fields?: Row
  readonly base?: unknown
  readonly delete_confirmation?: string
}
interface Workspace {
  last_synced_at: string | null
  version: number
  snapshot_scope?: string
  document: Snapshot | null
  pending: Review | null
  history: readonly HistoryItem[]
  writable: boolean
  can_review: boolean
  locks: readonly { key: string; by: string; mine: boolean }[]
}
interface Draft {
  id: string
  key: string
  field: string
  op: 'edit' | 'add'
  value: unknown
  base: unknown
}
type Kind = 'text' | 'number' | 'bool' | 'date'

const SINGAPORE = 'Asia/Singapore'
const SEP = '\u0000'
const DELETE_SELECTION_LIMIT = 20

const absent = (value: unknown): boolean => typeof value === 'object' && value !== null && '_feishu_absent' in value
function display(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (Array.isArray(value)) return value.map(display).join(' ')
  if (typeof value === 'object') {
    if ('_feishu_absent' in value) return '—'
    if ('text' in value && typeof value.text === 'string') return value.text
    if ('name' in value && typeof value.name === 'string') return value.name
    return JSON.stringify(value)
  }
  return String(value)
}

/** Frequent short text values can guide entry without suggesting name-like columns. */
function knownValues(doc: Snapshot): Known {
  const out = new Map<string, Set<string>>()
  const rows = Object.values(doc.rows)
  for (const [id, column] of Object.entries(doc.columns)) {
    if (column.type !== 1 && column.type !== 3) continue
    const counts = new Map<string, number>()
    for (const row of rows) {
      const value = display(row[id]).trim()
      if (value && value !== '—' && value.length <= 20) counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    if (counts.size && counts.size <= 40 && (rows.length < 8 || counts.size <= rows.length * 0.6)) {
      out.set(id, new Set([...counts].sort((a, b) => b[1] - a[1]).map(([value]) => value)))
    }
  }
  return out
}
const isTextRuns = (value: unknown): boolean =>
  Array.isArray(value) && value.every(x => typeof x === 'object' && x !== null && (x as { type?: unknown }).type === 'text')
function kindOf(doc: Snapshot, field: string, original: unknown): Kind {
  if (doc.kind === 'sheet') return typeof original === 'number' ? 'number' : 'text'
  if (doc.kind === 'docx') return 'text'
  const type = doc.columns[field]?.type
  return type === 7 ? 'bool' : type === 5 ? 'date' : type === 2 ? 'number' : 'text'
}
function toRaw(kind: Kind, value: unknown): string {
  if (value === null || value === undefined || absent(value)) return kind === 'bool' ? 'false' : ''
  if (kind === 'date' && typeof value === 'number') return new Intl.DateTimeFormat('sv-SE', { timeZone: SINGAPORE }).format(new Date(value))
  if (kind === 'bool') return value === true ? 'true' : 'false'
  return display(value)
}
function fromRaw(kind: Kind, raw: string): { value: unknown } | { error: 'rvBool' | 'rvNumber' } {
  if (kind === 'bool') return { value: raw === 'true' }
  if (kind === 'number') return raw.trim() && Number.isFinite(Number(raw)) ? { value: Number(raw) } : { error: 'rvNumber' }
  if (kind === 'date') {
    const time = Date.parse(raw + 'T00:00:00+08:00')
    return Number.isFinite(time) ? { value: time } : { error: 'rvNumber' }
  }
  return { value: raw }
}
function shown(kind: Kind, value: unknown, locale: string, yes = 'true', no = 'false'): string {
  if (kind === 'bool' && typeof value === 'boolean') return value ? yes : no
  if (kind === 'date' && typeof value === 'number') return new Intl.DateTimeFormat(locale, { timeZone: SINGAPORE }).format(new Date(value))
  return display(value)
}

/**
 * Render synced Feishu content that can be edited in place and saved in one confirmed batch.
 * @param props - selected association, translations and sign-in recovery.
 * @returns the selected document workspace.
 */
export function ReviewedContent({
  link,
  t,
  reauth,
  initialBatch,
  onEditFields,
}: {
  readonly link: CloudLink
  readonly t: Copy
  readonly reauth: () => void
  readonly initialBatch?: string | undefined
  /** Open the field picker of this document; omitted for accounts that may not change it. */
  readonly onEditFields?: (() => void) | undefined
}): ReactNode {
  const [units, setUnits] = useState<readonly { id: string; name: string }[]>([])
  const [unit, setUnit] = useState('')
  const [state, setState] = useState<Workspace | null>(null)
  const [view, setView] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(20)
  const [refresh, setRefresh] = useState(0)
  const [snapshotRefresh, setSnapshotRefresh] = useState(0)
  const loadedSnapshot = useRef<{ path: string; unit: string; version: number; scope?: string | undefined } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [syncState, setSyncState] = useState<'syncing' | 'done' | 'failed'>('syncing')
  const [checkError, setCheckError] = useState('')
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set())
  const syncNow = useRef<(force: boolean) => Promise<void>>(async () => undefined)
  const [drafts, setDrafts] = useState<readonly Draft[]>([])
  const [cell, setCell] = useState<{ key: string; field: string } | null>(null)
  const [cellRaw, setCellRaw] = useState('')
  const [cellError, setCellError] = useState('')
  const [coordinate, setCoordinate] = useState('')
  const [saveOpen, setSaveOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveErrors, setSaveErrors] = useState<Readonly<Record<string, string>>>({})
  const [historyOpen, setHistoryOpen] = useState(Boolean(initialBatch))
  const [historyBatch, setHistoryBatch] = useState(initialBatch)
  const closeHistory = useCallback(() => { setHistoryOpen(false); setHistoryBatch(undefined) }, [])
  const [deleteSelection, setDeleteSelection] = useState<ReadonlySet<string>>(new Set())
  const [batchDelete, setBatchDelete] = useState<readonly BatchDeleteRow[] | null>(null)
  const [editing, setEditing] = useState<'add' | 'delete' | null>(null)
  const [key, setKey] = useState('')
  const [field, setField] = useState('')
  const [value, setValue] = useState('')
  const [valueType, setValueType] = useState('text')
  const [base, setBase] = useState<Row | undefined>(undefined)
  const [deletePreview, setDeletePreview] = useState<DeletePreview | null>(null)
  const [requestId, setRequestId] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [tableFields, setTableFields] = useState<readonly TableField[] | null>(null)
  const path = link.id + '/'
  const readBatch = useCallback((id: string, signal?: AbortSignal) => cloudReviewApi<CloudBatchResult>(path + 'batches/' + id, undefined, signal), [path])
  const hasPendingNotices = state?.history.some(entry => entry.notification === 'queued' || entry.notification === 'dispatching')
  const locale = t('dateLocale')
  const plain = (v: unknown): string => (typeof v === 'boolean' ? t(v ? 'cloudYes' : 'cloudNo') : display(v))
  const show = (kind: Kind, v: unknown): string => shown(kind, v, locale, t('cloudYes'), t('cloudNo'))

  function fail(e: unknown): void {
    if (e instanceof HrApiError && e.status === 401) reauth()
    else setError(e instanceof Error ? e.message : String(e))
  }
  useEffect(() => {
    const abort = new AbortController()
    void cloudReviewApi<{ units: typeof units }>(path + 'units', undefined, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted) {
          setUnits(data.units)
          setUnit(old => (data.units.some(i => i.id === old) ? old : (data.units[0]?.id ?? '')))
        }
      })
      .catch((e: unknown) => { if (!abort.signal.aborted) fail(e) })
    return () => abort.abort()
  }, [path, refresh, reauth])
  useEffect(() => {
    if (!unit) return
    const abort = new AbortController()
    void cloudReviewApi<Workspace>(path + 'workspace?' + new URLSearchParams({ unit }), undefined, abort.signal)
      .then((data) => {
        if (abort.signal.aborted) return
        loadedSnapshot.current = { path, unit, version: data.version, scope: data.snapshot_scope }
        setState(data)
      })
      .catch((e: unknown) => { if (!abort.signal.aborted) fail(e) })
    return () => abort.abort()
  }, [path, unit, refresh, snapshotRefresh, reauth])
  useEffect(() => {
    if (!historyOpen || !unit || !hasPendingNotices) return
    const abort = new AbortController()
    let timer = 0
    async function readDelivery(): Promise<void> {
      try {
        const notices = await cloudReviewApi<Readonly<Record<string, string>>>(
          path + 'notification-status?' + new URLSearchParams({ unit }), undefined, abort.signal)
        if (!abort.signal.aborted) setState(current => current && ({ ...current, history: current.history.map((entry) => {
          const notification = notices[entry.id]
          return notification === undefined || notification === entry.notification ? entry : { ...entry, notification }
        }) }))
      } catch (error) {
        if (!abort.signal.aborted && error instanceof HrApiError && error.status === 401) reauth()
      } finally {
        if (!abort.signal.aborted) timer = window.setTimeout(() => void readDelivery(), 1000)
      }
    }
    void readDelivery()
    return () => { abort.abort(); window.clearTimeout(timer) }
  }, [historyOpen, unit, path, hasPendingNotices, reauth])
  useEffect(() => {
    if (!unit) return
    const controller = new AbortController()
    let running = false
    let clear = 0
    async function run(force: boolean): Promise<void> {
      if ((document.hidden && !force) || running) return
      running = true
      setSyncState('syncing')
      try {
        const result = await cloudReviewApi<{ changed: number; keys: readonly string[]; version?: number; snapshot_scope?: string }>(
          path + 'sync' + (force ? '?force=true' : ''), { unit }, controller.signal)
        if (controller.signal.aborted) return
        setSyncState('done')
        setCheckError('')
        if (result.changed > 0) {
          setFresh(new Set(result.keys))
          window.clearTimeout(clear)
          clear = window.setTimeout(() => setFresh(new Set()), 8000)
        }
        const loaded = loadedSnapshot.current
        const newer = result.version === undefined ? result.changed > 0
          : !loaded || loaded.unit !== unit || loaded.path !== path || loaded.scope !== result.snapshot_scope
            || result.version > loaded.version
        if (newer) setSnapshotRefresh(n => n + 1)
      } catch (e) {
        if (!controller.signal.aborted) {
          if (e instanceof HrApiError && e.status === 401) reauth()
          else { setSyncState('failed'); setCheckError(e instanceof Error ? e.message : String(e)) }
        }
      } finally { running = false }
    }
    syncNow.current = run
    void run(true)
    const timer = window.setInterval(() => void run(false), 60000)
    const visible = (): void => { if (!document.hidden) void run(false) }
    document.addEventListener('visibilitychange', visible)
    return () => { controller.abort(); window.clearTimeout(clear); clearInterval(timer); document.removeEventListener('visibilitychange', visible) }
  }, [path, unit, reauth])
  // Keep the claims on rows being edited alive while the page stays open.
  const claimed = [...new Set([...drafts.map(d => d.key), ...(cell ? [cell.key] : []), ...(editing && key ? [key] : [])])].join(SEP)
  useEffect(() => {
    if (!claimed || !unit) return
    const timer = window.setInterval(() => {
      for (const row of claimed.split(SEP)) void cloudReviewApi(path + 'lock', { unit, key: row }).catch(() => undefined)
    }, 60000)
    return () => clearInterval(timer)
  }, [claimed, path, unit])

  const adding = editing === 'add'
  useEffect(() => {
    if (!adding || !unit) return
    const abort = new AbortController()
    setTableFields(null)
    void cloudReviewApi<{ fields: readonly TableField[] }>(path + 'fields?' + new URLSearchParams({ unit }), undefined, abort.signal)
      .then((data) => { if (!abort.signal.aborted) setTableFields(data.fields) })
      .catch(() => undefined)
    return () => abort.abort()
  }, [adding, path, unit])
  const doc = state?.document
  const pending = state?.pending
  const views = link.views.flatMap((v) => { const item = doc?.views[v.id]; return item ? [[v.id, item] as const] : [] })
  const currentView = doc?.views[view] ?? views[0]?.[1]
  const columns = doc?.column_order ?? Object.keys(doc?.columns ?? {})
  const choosingField = adding || cell !== null
  const known = useMemo<Known>(() => choosingField && doc?.kind === 'bitable' ? knownValues(doc) : new Map(), [choosingField, doc])
  const ids = (currentView?.keys ?? doc?.order ?? []).filter(
    id => !query || [id, ...Object.values(doc?.rows[id] ?? {}).map(display)]
      .some(v => v.toLocaleLowerCase().includes(query.toLocaleLowerCase())),
  )
  const isSheet = doc?.kind === 'sheet'
  const rowNumbers = isSheet ? [...new Set(ids.map(id => Number(id.replace(/^[A-Z]+/, ''))))].sort((a, b) => a - b) : []
  const count = isSheet ? rowNumbers.length : ids.length
  const pageCount = Math.ceil(count / pageSize)
  const current = Math.min(page, Math.max(0, pageCount - 1))
  const visibleIds = ids.slice(current * pageSize, current * pageSize + pageSize)
  const sheetRows = rowNumbers.slice(current * pageSize, current * pageSize + pageSize)
  const sheetColumns = [...new Set((isSheet ? doc?.order ?? [] : []).map(id => id.replace(/[0-9]+$/, '')))]
    .sort((a, b) => a.length - b.length || a.localeCompare(b))
  /** The filled cells of one sheet row, in column order. */
  const sheetCells = (r: number): string[] => sheetColumns
    .map(c => doc?.rows[c + r]?.value).filter(v => v !== undefined && v !== null && display(v).trim() !== '').map(display)
  /**
   * How a free-form sheet row reads, since sheets carry no field types: a lone first-column title is a section,
   * and the short labels right after a section are that block's column headings.
   */
  const sheetRole = (r: number, previous: number | undefined): 'section' | 'label' | undefined => {
    const first = sheetColumns[0]
    const own = sheetCells(r)
    const lone = (row: number): boolean => {
      const cells = sheetCells(row)
      const text = cells[0] ?? ''
      return cells.length === 1 && first !== undefined && doc?.rows[first + row]?.value !== undefined
        && text.length <= 20 && !/^\d+(\.\d+)?$/.test(text)
    }
    if (lone(r)) return 'section'
    const short = own.length >= 2 && own.every(v => v.length <= 10 && !/^\d/.test(v))
    if (previous !== undefined && previous === r - 1 && lone(previous) && short) return 'label'
    return undefined
  }
  const canWrite = Boolean(doc && state?.writable && !pending && !busy && !saving && !doc.merges?.length)
  const lockedBy = (id: string): string | undefined => state?.locks?.find(l => l.key === id && !l.mine)?.by
  const draftOf = (id: string, f: string): Draft | undefined => drafts.find(d => d.key === id && d.field === f)

  function rowLabel(id: string, row = doc?.rows[id], includeDraftName = false): string {
    if (!doc) return id
    if (doc.kind === 'docx') return display(row?.content).slice(0, 28)
    if (doc.kind === 'sheet') return id
    const person = ['姓名', '员工姓名', '候选人姓名', '应聘者姓名', '候选人']
      .map(label => columns.find(field => doc.columns[field]?.name.trim() === label)).find(field => field !== undefined)
    if (person !== undefined) {
      const saved = display(row?.[person]).trim()
      const pendingName = includeDraftName ? display(draftOf(id, person)?.value).trim() : ''
      return saved && saved !== '—' ? saved : pendingName && pendingName !== '—' ? pendingName : t('rvUnnamedPerson')
    }
    const title = display(row?.[columns[0] ?? ''])
    return title === '—' || !title.trim() ? t('rvUnnamedRecord') : title
  }
  function editable(id: string, f: string): boolean {
    if (!canWrite || !doc || lockedBy(id)) return false
    if (doc.kind === 'docx') return Boolean(doc.guard[id]?.edit)
    const original = doc.rows[id]?.[f]
    if (doc.kind === 'sheet') {
      const cellValue = doc.rows[id]?.value
      return !(typeof cellValue === 'object' || (typeof cellValue === 'string' && cellValue.startsWith('=')))
    }
    if (!doc.columns[f]?.edit) return false
    return !(original && typeof original === 'object' && !absent(original) && !isTextRuns(original))
  }
  async function lockRow(row: string): Promise<boolean> {
    try {
      await cloudReviewApi(path + 'lock', { unit, key: row })
      return true
    } catch (e) {
      fail(e)
      setRefresh(n => n + 1)
      return false
    }
  }
  function unlockIfIdle(row: string, next: readonly Draft[]): void {
    if (!next.some(d => d.key === row)) void cloudReviewApi(path + 'unlock', { unit, key: row }).catch(() => undefined)
  }
  async function openCell(row: string, f: string): Promise<void> {
    if (!doc || cell) return
    const original = doc.rows[row]?.[f]
    const draft = draftOf(row, f)
    setError('')
    setNotice('')
    if (!(await lockRow(row))) return
    setCell({ key: row, field: f })
    setCellRaw(toRaw(kindOf(doc, f, original), draft ? draft.value : original))
    setCellError('')
  }
  function finishCell(save: boolean, raw = cellRaw): void {
    if (!cell || !doc) return
    const { key: row, field: f } = cell
    const original = doc.rows[row]?.[f]
    const kind = kindOf(doc, f, original)
    let next = drafts
    if (save) {
      const parsed = fromRaw(kind, raw)
      if ('error' in parsed) { setCellError(t(parsed.error)); return }
      const exists = doc.rows[row] !== undefined
      const unchanged = exists
        ? (kind === 'text' ? parsed.value === toRaw(kind, original) : JSON.stringify(parsed.value) === JSON.stringify(original))
        : parsed.value === ''
      const id = row + SEP + f
      const others = drafts.filter(d => d.id !== id)
      next = unchanged ? others : [...others, { id, key: row, field: f, op: exists ? 'edit' : 'add', value: parsed.value, base: original }]
      setDrafts(next)
    }
    setCell(null)
    setCellError('')
    unlockIfIdle(row, next)
  }
  function discardAll(): void {
    for (const row of new Set(drafts.map(d => d.key))) void cloudReviewApi(path + 'unlock', { unit, key: row }).catch(() => undefined)
    setDrafts([])
    setSaveErrors({})
    setSaveOpen(false)
  }
  function removeDraft(id: string): void {
    const gone = drafts.find(d => d.id === id)
    const next = drafts.filter(d => d.id !== id)
    setDrafts(next)
    if (gone) unlockIfIdle(gone.key, next)
    if (!next.length) setSaveOpen(false)
  }
  const stale = (d: Draft): boolean => d.op === 'edit' && JSON.stringify(doc?.rows[d.key]?.[d.field]) !== JSON.stringify(d.base)
  async function commitBatch(commands: readonly WriteCommand[]): Promise<CloudBatchResult> {
    const id = randomUUID()
    try {
      return await cloudReviewApi<CloudBatchResult>(path + 'commit-batch', {
        unit, request_id: id, items: commands.map(command => ({ unit, ...command })),
      })
    } catch (error) {
      if (error instanceof HrApiError && error.status < 500) throw error
      try {
        const result = await readBatch(id)
        if (result.status === 'batch_done') return result
        setHistoryBatch(id)
        setHistoryOpen(true)
      } catch (lookupError) {
        if (lookupError instanceof HrApiError && lookupError.status === 401) reauth()
      }
      throw new Error(t('rvBatchUnknown'), { cause: error })
    }
  }
  async function saveAll(): Promise<void> {
    if (saving) return
    setSaving(true)
    setError('')
    const failures: Record<string, string> = {}
    const done = new Set<string>()
    const groups = new Map<string, [Draft, ...Draft[]]>()
    for (const draft of drafts) {
      const groupKey = doc?.kind === 'bitable' && draft.op === 'edit' ? draft.key : draft.id
      const group = groups.get(groupKey)
      if (group) group.push(draft)
      else groups.set(groupKey, [draft])
    }
    const grouped = [...groups.values()]
    const commands = grouped.map((group): WriteCommand => {
      const d = group[0]
      const change = group.length > 1 ? {
        fields: Object.fromEntries(group.map(draft => [draft.field, draft.value])),
        base: Object.fromEntries(group.map(draft => [draft.field, draft.base])),
      } : { field: d.field, value: d.value, ...(d.op === 'edit' ? { base: d.base } : {}) }
      return { op: d.op, key: d.key, ...change }
    })
    try {
      const [first] = commands
      if (commands.length > 1) {
        const result = await commitBatch(commands)
        for (const [index, group] of grouped.entries()) {
          const item = result.items[index]
          for (const draft of group) {
            if (item?.status === 'applied') done.add(draft.id)
            else failures[draft.id] = item?.reason ?? t('rvBatchUnknown')
          }
        }
      } else if (first && grouped[0]) {
        if (grouped[0].some(stale)) {
          for (const draft of grouped[0]) failures[draft.id] = t('rvStale')
        } else {
          await cloudReviewApi(path + 'commit', { unit, request_id: randomUUID(), ...first })
          for (const draft of grouped[0]) done.add(draft.id)
        }
      }
    } catch (error) {
      if (error instanceof HrApiError && error.status === 401) reauth()
      const message = error instanceof Error ? error.message : String(error)
      for (const draft of drafts) failures[draft.id] = message
    }
    const left = drafts.filter(d => !done.has(d.id))
    for (const row of new Set(drafts.filter(d => done.has(d.id)).map(d => d.key))) unlockIfIdle(row, left)
    setDrafts(left)
    setSaveErrors(failures)
    if (!left.length) { setSaveOpen(false); setNotice(t('rvSaved')) }
    setSaving(false)
    setRefresh(n => n + 1)
  }

  async function command(op: string, body: object): Promise<void> {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await cloudReviewApi(path + op, { unit, ...body })
      setNotice(t(op === 'commit' ? 'rvSaved' : 'rvUpdated'))
      setEditing(null)
      setConfirm(false)
    } catch (e) {
      fail(e)
      setConfirm(false)
    } finally {
      setBusy(false)
      setRefresh(n => n + 1)
    }
  }
  async function addRecords(records: readonly Record<string, unknown>[]): Promise<readonly (string | null)[]> {
    const results: (string | null)[] = []
    for (const fields of records) {
      try {
        await cloudReviewApi(path + 'commit', { unit, request_id: randomUUID(), op: 'add', key: '', fields })
        results.push(null)
      } catch (e) {
        if (e instanceof HrApiError && e.status === 401) reauth()
        results.push(e instanceof Error ? e.message : String(e))
      }
    }
    setRefresh(n => n + 1)
    if (results.every(r => r === null)) { setEditing(null); setNotice(t('rvSaved')) }
    return results
  }
  async function start(op: 'add' | 'delete', id = ''): Promise<void> {
    if (busy) return
    setError('')
    const row = op === 'delete' ? doc?.rows[id] : undefined
    let preview: DeletePreview | null = null
    if (op === 'delete') {
      if (!row) return
      setBusy(true)
      try {
        if (!(await lockRow(id))) return
        if (doc?.kind === 'bitable') {
          preview = await cloudReviewApi<DeletePreview>(path + 'delete-preview', { unit, key: id, base: row })
        }
      } catch (e) {
        unlockIfIdle(id, drafts)
        fail(e)
        setRefresh(n => n + 1)
        return
      } finally {
        setBusy(false)
      }
    }
    setRequestId(randomUUID())
    setEditing(op)
    setKey(id)
    const first = columns.find(k => doc?.columns[k]?.edit) ?? (doc?.kind === 'sheet' ? 'value' : doc?.kind === 'docx' ? 'content' : '')
    setField(first)
    setValue(doc && first && kindOf(doc, first, undefined) === 'bool' ? 'false' : '')
    setValueType('text')
    setBase(row)
    setDeletePreview(preview)
  }
  async function prepareBatchDelete(): Promise<void> {
    if (busy || saving || doc?.kind !== 'bitable' || deleteSelection.size < 2) return
    setBusy(true)
    setError('')
    setNotice('')
    const prepared: BatchDeleteRow[] = []
    try {
      for (const id of deleteSelection) {
        const row = doc.rows[id]
        if (!row || !deletable(id) || drafts.some(draft => draft.key === id)) {
          throw new Error(t('rvBatchSelectionChanged'))
        }
        const preview = await cloudReviewApi<DeletePreview>(path + 'delete-preview', { unit, key: id, base: row })
        prepared.push({ key: id, label: rowLabel(id, row, true), base: row, preview })
      }
      setBatchDelete(prepared)
    } catch (error) {
      fail(error)
      setRefresh(n => n + 1)
    } finally {
      setBusy(false)
    }
  }
  async function submitBatchDelete(): Promise<void> {
    if (busy || !batchDelete) return
    setBusy(true)
    setError('')
    try {
      const result = await commitBatch(batchDelete.map(row => ({
        op: 'delete', key: row.key, base: row.base, delete_confirmation: row.preview.confirmation,
      })))
      const remaining = batchDelete.filter((_, index) => result.items[index]?.status !== 'applied')
      setDeleteSelection(new Set(remaining.map(row => row.key)))
      if (remaining.length) {
        setError(t('rvBatchDeletePartial', { done: batchDelete.length - remaining.length, total: batchDelete.length }))
      } else setNotice(t('rvSaved'))
      setBatchDelete(null)
    } catch (error) {
      setBatchDelete(null)
      fail(error)
    } finally {
      setBusy(false)
      setRefresh(n => n + 1)
    }
  }
  function closeEditor(): void {
    if (busy) return
    if (editing && key && !drafts.some(d => d.key === key)) void cloudReviewApi(path + 'unlock', { unit, key }).catch(() => undefined)
    setEditing(null)
    setDeletePreview(null)
    setRefresh(n => n + 1)
  }
  function build(): { value: unknown } | null {
    if (!editing || !doc) return null
    if (editing === 'delete') return { value: null }
    const kind: Kind = doc.kind === 'sheet' ? (valueType === 'number' ? 'number' : 'text') : kindOf(doc, field, undefined)
    const parsed = fromRaw(kind, value)
    if ('error' in parsed) { setError(t(parsed.error)); return null }
    return { value: parsed.value }
  }
  function submitModal(e: FormEvent): void {
    e.preventDefault()
    const built = build()
    if (!built) return
    setError('')
    void command('commit', {
      request_id: requestId, op: editing, key, field, value: built.value,
      ...(editing === 'delete' ? { base, delete_confirmation: deletePreview?.confirmation } : {}),
    })
  }

  function renderCell(id: string, f: string, text: string, kind: Kind): ReactNode {
    const editingHere = cell?.key === id && cell.field === f
    const draft = draftOf(id, f)
    if (editingHere) {
      const name = doc?.columns[f]?.name ?? f
      const baseText = kind === 'text' && doc?.kind === 'bitable'
      const interview = baseText && isInterviewField(name)
      const options = baseText && !interview ? suggestedOptions(name, known.get(f), doc.select_options?.[f]) : []
      const yes = interview ? '是' : 'true'
      const no = interview ? '否' : 'false'
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement && e.shiftKey)) { e.preventDefault(); finishCell(true) }
        else if (e.key === 'Escape') finishCell(false)
      }
      return <span className={css.cellEditor}>
        {kind === 'bool' || interview ? <select autoFocus aria-label={name} value={cellRaw} onKeyDown={onKey}
          onChange={(e) => { setCellRaw(e.target.value); finishCell(true, e.target.value) }} onBlur={() => finishCell(false)}>
          {interview && cellRaw !== yes && cellRaw !== no ? <option value={cellRaw} disabled hidden>{cellRaw}</option> : null}
          <option value={yes}>{t('cloudYes')}</option><option value={no}>{t('cloudNo')}</option></select>
          : options.length ? <SuggestedField name={name} t={t} value={cellRaw} options={options}
            colors={doc?.select_option_colors?.[f]} onChange={setCellRaw}
            inline={{ finish: raw => finishCell(true, raw), cancel: () => finishCell(false) }} />
            : doc?.kind === 'docx' ? <textarea autoFocus rows={3} value={cellRaw} onChange={e => setCellRaw(e.target.value)} onKeyDown={onKey} onBlur={() => finishCell(true)} />
              : <input autoFocus type={kind === 'date' ? 'date' : kind === 'number' ? 'number' : 'text'} step="any" aria-label={name} value={cellRaw}
                onChange={e => setCellRaw(e.target.value)} onKeyDown={onKey} onBlur={() => finishCell(true)} />}
        {cellError ? <small role="alert" className={css.problem}>{cellError}</small> : null}
      </span>
    }
    const fieldType = doc?.columns[f]?.type
    return draft ? <span className={css.draftValue} title={t('rvBefore') + ' · ' + text}>
      {fieldType === 3 ? decorate(f, show(kind, draft.value), kind, draft.value) : show(kind, draft.value)}
    </span> : decorate(f, text, kind, doc?.rows[id]?.[f])
  }
  function decorate(f: string, text: string, kind: Kind, raw: unknown): ReactNode {
    if (doc?.kind === 'sheet') return kind === 'number' ? <span className={css.numeric}>{text}</span> : text
    if (doc?.kind !== 'bitable') return text
    if (!text || text === '—') return <span className={css.nil}>—</span>
    if (kind === 'bool') return <span className={css.boolPill} data-on={raw === true ? '' : undefined}>{text}</span>
    if (kind === 'date' || kind === 'number') return <span className={css.numeric}>{text}</span>
    const type = doc.columns[f]?.type
    if (type === 3 || type === 4) {
      const options = Array.isArray(raw) && type === 4 ? raw.map(display).filter(v => v && v !== '—') : [text]
      return <span className={css.chips}>{options.map(v => <OptionChip key={v} value={v} colors={doc.select_option_colors?.[f]} />)}</span>
    }
    return text.length > 24 ? <span className={css.clamp} title={text}>{text}</span> : text
  }
  const editProps = (id: string, f: string): object => editable(id, f)
    ? { onDoubleClick: () => void openCell(id, f), 'data-editable': '' } : {}
  const deletable = (id: string): boolean => canWrite && !lockedBy(id) && (doc?.kind !== 'docx' || Boolean(doc.guard[id]?.edit))
  const statusText = pending ? 'incomingWaiting' : !state ? (error ? 'readIssue' : 'cloudLoading')
    : syncState === 'syncing' ? 'checkingRemote' : syncState === 'failed' ? 'checkFailed' : 'syncedAuto'
  const when = (iso: string): string => new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso))

  return (
    <section className={css.reviewArea} aria-label={t('rvWorkspace')}>
      <div className={css.readingPane}>
        <div className={css.toolbar}>
          <div className={css.toolGroup}>
            {units.length > 1 ? <select aria-label={t('rvSheet')} value={unit} disabled={busy} onChange={(e) => {
              setCoordinate(''); setUnit(e.target.value); setState(null); setView(''); setPage(0); setQuery(''); setError(''); setNotice('')
            }}>{units.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
              : isSheet && units[0] ? <strong className={css.sheetName}>{units[0].name}</strong> : null}
            {views.length > 1 ? <select aria-label={t('cloudRecruitmentViews')} value={views.find(([, v]) => v === currentView)?.[0] ?? ''}
              onChange={(e) => { setView(e.target.value); setPage(0) }}>
              {views.map(([id, v]) => <option key={id} value={id}>{v.name}</option>)}
            </select> : null}
            {doc ? <label className={css.searchBox}>
              <IconSearchOutlineRegular size={14} aria-hidden="true" />
              <input type="search" aria-label={t('rvFind')} placeholder={t('rvFind')} value={query}
                onChange={(e) => { setQuery(e.target.value); setPage(0) }} />
            </label> : null}
            {doc && state?.writable ? <span className={css.hintPill} title={t('editHint')}>
              <IconInfoOutlineRegular size={13} aria-hidden="true" />{t('editHintShort')}</span> : null}
          </div>
          <div className={css.toolGroup}>
            <span role="status" className={css.statusChip} data-state={pending || syncState === 'failed' ? 'alert' : syncState}
              title={state?.last_synced_at ? `${t('lastApprovedSync')} ${when(state.last_synced_at)}` : undefined}>
              <i aria-hidden="true" />
              {statusText === 'syncedAuto'
                ? (state?.last_synced_at ? t('lastSyncedShort', { time: when(state.last_synced_at) }) : null)
                : t(statusText)}
            </span>
            <Button size="sm" variant="outline" disabled={busy || saving || syncState === 'syncing'} onClick={() => void syncNow.current(true)}>{t('syncNow')}</Button>
            <Button size="sm" variant="outline" onClick={() => setHistoryOpen(true)}>{t('rvHistory')}</Button>
            {canWrite && deleteSelection.size ? <Button size="sm" variant="outline"
              disabled={busy || saving || deleteSelection.size < 2} onClick={() => void prepareBatchDelete()}>
              {t('rvBatchDeleteSelection', { count: deleteSelection.size })}
            </Button> : null}
            {canWrite && deleteSelection.size ? <Button size="sm" variant="ghost" disabled={busy || saving}
              onClick={() => setDeleteSelection(new Set())}>{t('rvBatchClearSelection')}</Button> : null}
            {canWrite && doc ? <Button size="sm" variant="primary" onClick={() => void start('add')}>
              {t(doc.kind === 'sheet' ? 'addCell' : doc.kind === 'docx' ? 'addParagraph' : 'addRecord')}
            </Button> : null}
            {canWrite && isSheet && coordinate && doc?.rows[coordinate] && doc.allow_delete !== false && !lockedBy(coordinate)
              ? <Button size="sm" variant="ghost" onClick={() => void start('delete', coordinate)}>{t('rvDelete')} {coordinate}</Button> : null}
          </div>
        </div>
        {doc && !state?.writable ? <small className={css.meta}>{t('readPolicy')}</small> : null}
        {checkError ? <p role="alert" className={css.problem}>{checkError}</p> : null}
        {error ? <p role="alert" className={css.problem}>{error}</p> : null}
        {notice ? <p role="status" className={css.notice}>{notice}</p> : null}
        {pending && ['uncertain', 'executing'].includes(pending.status) ? (
          <div role="alert" className={css.banner}>
            <div><strong>{t('rvUncertain')}</strong><p>{t('uncertainHelp')}</p></div>
            <Button variant="outline" disabled={busy} onClick={() => setConfirm(true)}>{t('rvReconcile')}</Button>
          </div>
        ) : null}
        {!doc && !pending ? <div className={css.firstImport}>
          <h3>{t(error ? 'readIssue' : !state || syncState === 'syncing' ? 'cloudLoading' : 'rvNoBaseline')}</h3>
          <p>{t(error ? 'readHelp' : 'initialHelp')}</p>
        </div> : null}
        {busy ? <p role="status">{t('rvWorking')}</p> : null}
        {doc ? (
          doc.kind === 'sheet' ? (
            <div className={`${tableCss.cloudScroller} ${css.gridScroller}`}>
              <table className={`${tableCss.cloudTable} ${css.dataGrid}`} data-sheet-grid="">
                <thead><tr><th aria-label={t('rvSheet')}>#</th>{sheetColumns.map(c => <th key={c}>{c}</th>)}</tr></thead>
                <tbody>
                  {sheetRows.map((r, index) => (
                    <tr key={r} data-row={sheetRole(r, sheetRows[index - 1])}>
                      <th>{r}</th>
                      {sheetColumns.map((c) => {
                        const address = c + r
                        const original = doc.rows[address]?.value
                        const kind = kindOf(doc, 'value', original)
                        const draft = draftOf(address, 'value')
                        const empty = doc.rows[address] === undefined
                        const open = canWrite && !lockedBy(address) && (empty || editable(address, 'value'))
                        return (
                          <td key={c} className={fresh.has(address) ? css.freshRow : undefined} data-draft={draft ? '' : undefined}
                            data-selected={coordinate === address ? '' : undefined}
                            {...(open ? { onDoubleClick: () => void openCell(address, 'value'), 'data-editable': '' } : {})}
                            onClick={() => setCoordinate(address)}>
                            {empty && !draft && cell?.key !== address ? null : renderCell(address, 'value', display(original), kind)}
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : doc.kind === 'docx' ? (
            <div>
              {visibleIds.map((id) => {
                const draft = draftOf(id, 'content')
                const holder = lockedBy(id)
                return (
                  <div key={id} className={`${css.docBlock} ${fresh.has(id) ? css.freshRow : ''}`} data-block={doc.guard[id]?.type}
                    data-draft={draft ? '' : undefined} {...editProps(id, 'content')}>
                    {cell?.key === id ? renderCell(id, 'content', display(doc.rows[id]?.content), 'text')
                      : doc.guard[id]?.type?.startsWith('heading')
                        ? <div role="heading" aria-level={Number(doc.guard[id]?.type.slice(7)) || 1}>{draft ? shown('text', draft.value, locale) : display(doc.rows[id]?.content)}</div>
                        : <p>{draft ? shown('text', draft.value, locale) : display(doc.rows[id]?.content)}</p>}
                    {holder ? <small className={css.lockTag}>{t('rvLockedBy', { name: holder })}</small> : null}
                    {deletable(id) ? <Button size="sm" variant="ghost" onClick={() => void start('delete', id)}>{t('rvDelete')}</Button> : null}
                  </div>
                )
              })}
            </div>
          ) : (
            <div className={`${tableCss.cloudScroller} ${css.gridScroller}`}>
              <table className={`${tableCss.cloudTable} ${css.dataGrid} ${css.recordGrid}`}>
                <thead><tr>
                  {canWrite ? <th className={css.selectCell} scope="col" aria-label={t('rvBatchSelectColumn')} /> : null}
                  {columns.map(k => <th key={k}>{doc.columns[k]?.name}</th>)}
                  {canWrite ? <th aria-label={t('rvActions')} /> : null}
                </tr></thead>
                <tbody>
                  {visibleIds.map((id, rowIndex) => {
                    const holder = lockedBy(id)
                    return (
                      <tr key={id} className={fresh.has(id) ? css.freshRow : undefined} data-locked={holder ? '' : undefined}>
                        {canWrite ? <td className={css.selectCell}>
                          <input type="checkbox" aria-label={t('rvBatchSelectRecord', { name: rowLabel(id, doc.rows[id], true) })}
                            checked={deleteSelection.has(id)} disabled={busy || saving || (!deleteSelection.has(id)
                              && (!deletable(id) || deleteSelection.size >= DELETE_SELECTION_LIMIT
                                || drafts.some(draft => draft.key === id)))}
                            onChange={(event) => {
                              const checked = event.currentTarget.checked
                              setDeleteSelection((current) => {
                                const next = new Set(current)
                                if (checked) next.add(id)
                                else next.delete(id)
                                return next
                              })
                            }} />
                        </td> : null}
                        {columns.map((k, index) => {
                          const original = doc.rows[id]?.[k]
                          const kind = kindOf(doc, k, original)
                          const draft = draftOf(id, k)
                          const showRowNumber = doc.columns[k]?.name.trim() === '序号' && !draft &&
                            !(cell?.key === id && cell.field === k) &&
                            (original == null || absent(original) || display(original).trim() === '')
                          return (
                            <td key={k} className={index === 0 ? css.recordLead : undefined} data-draft={draft ? '' : undefined} {...editProps(id, k)}>
                              {showRowNumber ? <span className={css.numeric}>{current * pageSize + rowIndex + 1}</span>
                                : renderCell(id, k, show(kind, original), kind)}
                              {index === 0 && holder ? <small className={css.lockTag}>{t('rvLockedBy', { name: holder })}</small> : null}
                            </td>
                          )
                        })}
                        {canWrite ? <td>{deletable(id)
                          ? <Button size="sm" variant="ghost" onClick={() => void start('delete', id)}>{t('rvDelete')}</Button> : null}</td> : null}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : null}
        {doc ? (
          <div className={css.pager}>
            <label>{t('pageSize')}{' '}
              <select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(0) }}>
                {[20, 50, 100].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <Button size="sm" disabled={!current} onClick={() => setPage(current - 1)}>{t('cloudPrev')}</Button>
            <span role="status" className={css.pageSummary}>
              {pageCount > 0 ? <span>{t('rvPageNumber', { page: current + 1, total: pageCount })}</span> : null}
              <span>{t('rvRows', { count })}</span>
            </span>
            <Button size="sm" disabled={current + 1 >= pageCount} onClick={() => setPage(current + 1)}>{t('cloudNext')}</Button>
          </div>
        ) : null}
        {drafts.length ? (
          <div className={css.draftBar} role="region" aria-label={t('draftCount', { count: drafts.length })}>
            <strong>{t('draftCount', { count: drafts.length })}</strong>
            <span className={css.actions}>
              <Button variant="outline" disabled={saving} onClick={discardAll}>{t('draftDiscard')}</Button>
              <Button variant="primary" disabled={saving || Boolean(cell)} onClick={() => { setSaveErrors({}); setSaveOpen(true) }}>{t('rvSubmit')}</Button>
            </span>
          </div>
        ) : null}
      </div>

      {historyOpen ? <HistoryDrawer t={t} entries={state?.history ?? []} plain={plain} when={when} onClose={closeHistory}
        batchId={historyBatch} onBatch={setHistoryBatch} readBatch={readBatch}
        fieldName={f => (doc?.kind === 'sheet' ? '' : doc?.columns[f]?.name ?? f)} /> : null}

      <Modal className="hr-workbench-dialog" open={batchDelete !== null} title={t('rvBatchDeleteTitle')} closeLabel={t('close')}
        onClose={() => { if (!busy) setBatchDelete(null) }}>
        {batchDelete ? <div className={css.saveDialog}>
          <p className={css.saveAsk}>{t('rvBatchDeleteAsk', { count: batchDelete.length, name: link.table_title || link.source_title })}</p>
          <ul className={css.changeList}>
            {batchDelete.map(row => <li key={row.key} className={css.changeCard}>
              <strong>{row.label}</strong>
              {row.preview.hidden_fields ? <p className={css.meta}>{t('deleteHiddenFields', { count: row.preview.hidden_fields })}</p> : null}
            </li>)}
          </ul>
          {busy ? <p role="status" className={css.saveStatus}>{t('rvWorking')}</p> : null}
          <div className={css.saveActions}>
            <Button variant="outline" disabled={busy} onClick={() => setBatchDelete(null)}>{t('saveCancel')}</Button>
            <Button variant="primary" className={css.danger} disabled={busy} onClick={() => void submitBatchDelete()}>{t('deleteConfirm')}</Button>
          </div>
        </div> : null}
      </Modal>

      <Modal className="hr-workbench-dialog" open={saveOpen} title={t('saveAllTitle')} closeLabel={t('close')} onClose={() => { if (!saving) setSaveOpen(false) }}>
        {doc ? (() => {
          const groups = new Map<string, Draft[]>()
          for (const d of drafts) groups.set(d.key, [...(groups.get(d.key) ?? []), d])
          const empty = t('valueEmpty')
          return (
            <div className={css.saveDialog}>
              <div className={css.saveIntro}>
                <p className={css.saveAsk}>{t('saveAllAsk', { name: link.source_title })}</p>
                <span className={css.saveCount}>{t('saveSummary', { rows: groups.size, count: drafts.length })}</span>
              </div>
              <ul className={css.changeList}>
                {[...groups].map(([row, items]) => (
                  <li key={row} className={css.changeCard}>
                    <div className={css.changeWho}>
                      <strong>{rowLabel(row, doc.rows[row], true)}</strong>
                    </div>
                    <dl className={css.changeFields}>
                      {items.map((d) => {
                        const kind = kindOf(doc, d.field, d.base)
                        const problem = saveErrors[d.id] ?? (stale(d) ? t('rvStale') : '')
                        const was = d.op === 'add' ? empty : (show(kind, d.base).replace(/^—$/, empty) || empty)
                        const now = show(kind, d.value).replace(/^—$/, empty) || empty
                        return (
                          <div key={d.id} className={css.changeField} data-problem={problem ? '' : undefined}>
                            <dt>{doc.columns[d.field]?.name ?? d.field}</dt>
                            <dd>
                              <span className={css.valueNow}>{now}</span>
                              <span className={css.valueWas}>{t('valueWas')}{was}</span>
                              {problem ? <span role="alert" className={css.alertBar}>{problem}</span> : null}
                            </dd>
                            <button type="button" className={css.changeRemove} disabled={saving} aria-label={t('draftRemove')} title={t('draftRemove')}
                              onClick={() => removeDraft(d.id)}>×</button>
                          </div>
                        )
                      })}
                    </dl>
                  </li>
                ))}
              </ul>
              {saving ? <p role="status" className={css.saveStatus}>{t('rvWorking')}</p> : null}
              <div className={css.saveActions}>
                <Button variant="outline" disabled={saving} onClick={() => setSaveOpen(false)}>{t('saveCancel')}</Button>
                <Button variant="primary" disabled={saving || !drafts.length} onClick={() => void saveAll()}>{t('saveConfirm')}</Button>
              </div>
            </div>
          )
        })() : null}
      </Modal>

      <Modal open={!!editing} className={`hr-workbench-dialog ${editing === 'add' && doc?.kind === 'bitable' ? (css.wideModal ?? '') : ''}`}
        contentClassName={editing === 'add' && doc?.kind === 'bitable' ? (css.scrollModal ?? '') : ''} title={editing === 'delete' ? t('removeTitle') : t(doc?.kind === 'sheet' ? 'addCell' : doc?.kind === 'docx' ? 'addParagraph' : 'addRecord')}
        closeLabel={t('close')} onClose={closeEditor}>
        {editing === 'add' && doc?.kind === 'bitable' ? (
          <AddRecords t={t} name={link.source_title} onCancel={closeEditor} onSubmit={addRecords}
            tableFields={tableFields} selectOptions={doc.select_options} selectOptionColors={doc.select_option_colors} known={known}
            onEditFields={onEditFields ? () => { closeEditor(); onEditFields() } : undefined}
            columns={columns.filter(k => doc.columns[k]?.edit)
              .map(k => ({ id: k, name: doc.columns[k]?.name ?? k, kind: kindOf(doc, k, undefined) }))} />
        ) : editing && doc ? (() => {
          const fieldKind: Kind = doc.kind === 'sheet' ? (valueType === 'number' ? 'number' : 'text') : kindOf(doc, field, undefined)
          const rowFields = doc.kind === 'bitable'
            ? columns.map(c => [doc.columns[c]?.name ?? c, show(kindOf(doc, c, base?.[c]), base?.[c])] as const).filter(([, v]) => v !== '—').slice(0, 8)
            : [[t('contentLabel'), display(base?.[doc.kind === 'sheet' ? 'value' : 'content'])] as const]
          return (
            <form className={css.saveDialog} onSubmit={submitModal} data-hr-form="">
              <div className={css.saveIntro}>
                <p className={css.saveAsk}>{t(editing === 'delete' ? 'deleteAsk' : 'addAsk', { name: link.source_title })}</p>
                {editing === 'delete' && deletePreview && deletePreview.hidden_fields > 0
                  ? <p className={css.meta}>{t('deleteHiddenFields', { count: deletePreview.hidden_fields })}</p> : null}
              </div>
              {editing === 'delete' ? (
                <div className={css.changeCard}>
                  <div className={css.changeWho}>
                    <strong>{rowLabel(key, base)}</strong>
                  </div>
                  <dl className={css.changeFields}>
                    {rowFields.map(([name, text]) => (
                      <div key={name} className={css.changeField} data-plain="">
                        <dt>{name}</dt><dd>{text}</dd><span />
                      </div>
                    ))}
                  </dl>
                </div>
              ) : (
                <div className={css.formStack}>
                  {doc.kind === 'sheet' ? (
                    <label className={css.formField}><span>{t('rvCell')}</span>
                      <input required value={key} placeholder="B2" onChange={e => setKey(e.target.value.toUpperCase())} /></label>
                  ) : null}
                  {doc.kind === 'bitable' ? (
                    <label className={css.formField}><span>{t('rvField')}</span>
                      <select value={field} onChange={(e) => { setField(e.target.value); setValue(kindOf(doc, e.target.value, undefined) === 'bool' ? 'false' : '') }}>
                        {columns.filter(k => doc.columns[k]?.edit).map(k => <option key={k} value={k}>{doc.columns[k]?.name}</option>)}
                      </select></label>
                  ) : null}
                  {doc.kind === 'sheet' ? (
                    <label className={css.formField}><span>{t('typeLabel')}</span>
                      <select value={valueType} onChange={e => setValueType(e.target.value)}>
                        <option value="text">{t('rvText')}</option><option value="number">{t('rvNumeric')}</option>
                      </select></label>
                  ) : null}
                  <label className={css.formField}><span>{t('contentLabel')}</span>
                    {fieldKind === 'bool' ? (
                      <select value={value} onChange={e => setValue(e.target.value)}>
                        <option value="true">{t('cloudYes')}</option><option value="false">{t('cloudNo')}</option></select>
                    ) : doc.kind === 'docx' ? (
                      <textarea autoFocus rows={4} value={value} onChange={e => setValue(e.target.value)} />
                    ) : (
                      <input autoFocus type={fieldKind === 'date' ? 'date' : fieldKind === 'number' ? 'number' : 'text'} step="any" value={value}
                        onChange={e => setValue(e.target.value)} />
                    )}
                  </label>
                </div>
              )}
              {error ? <p role="alert" className={css.alertBar}>{error}</p> : null}
              <div className={css.saveActions}>
                <Button variant="outline" disabled={busy} onClick={closeEditor}>{t('saveCancel')}</Button>
                <Button type="submit" variant="primary" className={editing === 'delete' ? css.danger : undefined}
                  disabled={busy || (editing === 'add' && (!field || (doc.kind === 'sheet' && !key)))}>
                  {t(editing === 'delete' ? 'deleteConfirm' : 'addConfirm')}
                </Button>
              </div>
            </form>
          )
        })() : null}
      </Modal>
      <Modal className="hr-workbench-dialog" open={confirm && !!pending} title={t('rvConfirm')} closeLabel={t('close')} onClose={() => { if (!busy) setConfirm(false) }}>
        {pending ? (
          <div className={css.form}>
            <p>{link.source_title}</p>
            <Button variant="primary" disabled={busy} onClick={() => void command('decision', { review: pending.id, action: 'reconcile' })}>{t('rvReconcile')}</Button>
          </div>
        ) : null}
      </Modal>
    </section>
  )
}
