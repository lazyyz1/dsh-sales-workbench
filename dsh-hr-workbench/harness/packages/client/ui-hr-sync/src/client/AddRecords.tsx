/** Add whole records to a Base table: paste details to fill the grid, check them, then save every row. */
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import css from './CloudCatalog.module.css'
import { readTable } from './tableFile.ts'
import { coerce, explainUnused, gridToText, parsePaste, type PasteColumn, type Known, type TableField, type Unused } from './pasteParse.ts'
import { isInterviewField, SuggestedField, suggestedOptions } from './SuggestedField.tsx'
import type { OptionColors } from './OptionChip.tsx'

type Copy = PropsLocale<'hrSync'>['t']
interface Line {
  id: number
  cells: Record<string, string>
  error: string
  /** Where the row came from; an edited pasted row becomes a hand-made row. */
  source: 'paste' | null
  /** The recognised cells a pasted row started with, so recognising the same text again does not add it twice. */
  origin: string | null
}
interface Recognised {
  rows: number
  fields: number
  unused: readonly string[]
  warnings: readonly string[]
  mapped: readonly { readonly label: string; readonly field: string }[]
}

const COLLAPSED = 150
const EXPANDED = 420
const filled = (line: Line): boolean => Object.values(line.cells).some(v => v.trim())
const warningKey = {
  positional: 'addWarnPositional', repeat: 'addWarnRepeat', merged: 'addWarnMerged', guessed: 'addWarnGuessed', foreign: 'addWarnForeign', sparse: 'addWarnSparse',
} as const

/**
 * Collect new records for a table and hand them to the caller to save.
 * @param props - document name, fillable fields in table order, save and cancel handlers.
 * @returns the add dialog body.
 */
export function AddRecords({
  t, name, columns: rawColumns, known, tableFields, selectOptions, selectOptionColors, onEditFields, onSubmit, onCancel,
}: {
  readonly t: Copy
  readonly name: string
  readonly columns: readonly PasteColumn[]
  /** Values already used in the table per field, so unlabeled text can be told apart. */
  readonly known: Known
  /** Every field of the table, or null while unknown. */
  readonly tableFields: readonly TableField[] | null
  /** Single-select options from the current synchronized document. */
  readonly selectOptions?: Readonly<Record<string, readonly string[]>> | undefined
  /** Option colors from the current synchronized document, keyed by field ID. */
  readonly selectOptionColors?: Readonly<Record<string, OptionColors>> | undefined
  /** Open the field picker of this document; omitted for accounts that may not change it. */
  readonly onEditFields: (() => void) | undefined
  /** Save each record; resolves with null for a saved record or the reason it failed. */
  readonly onSubmit: (records: readonly Record<string, unknown>[]) => Promise<readonly (string | null)[]>
  readonly onCancel: () => void
}): ReactNode {
  const counter = useRef(1)
  const box = useRef<HTMLTextAreaElement>(null)
  const [lines, setLines] = useState<readonly Line[]>([{ id: 0, cells: {}, error: '', source: null, origin: null }])
  const [text, setText] = useState('')
  const [recognised, setRecognised] = useState<Recognised | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const [imported, setImported] = useState('')
  const columns = rawColumns.map((column): PasteColumn => (
    column.kind === 'text' && isInterviewField(column.name)
      ? { ...column, kind: 'yes-no' } : column
  ))
  const suggested = new Map(columns.flatMap((column) => {
    if (column.kind !== 'text') return []
    const options = suggestedOptions(column.name, known.get(column.id), selectOptions?.[column.id],
      tableFields?.find(field => field.id === column.id)?.options)
    return options.length ? [[column.id, options] as const] : []
  }))
  const picker = useRef<HTMLInputElement>(null)
  const blank = (): Line => ({ id: counter.current++, cells: {}, error: '', source: null, origin: null })

  // The box grows with what is pasted up to a limit, then scrolls; "expand" raises the limit.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const limit = expanded ? EXPANDED : COLLAPSED
    el.style.height = 'auto'
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 76), limit)}px`
    setOverflowing(el.scrollHeight > COLLAPSED)
  }, [text, expanded])

  /** Read the whole box again: rows that came from it are replaced, rows made or edited by hand stay. */
  function recognise(source: string): void {
    if (!source.trim()) { setRecognised(null); return }
    const parsed = parsePaste(source, columns, known)
    setLines((prev) => {
      const kept = prev.filter(l => l.source !== 'paste' && filled(l))
      const seen = new Set(kept.flatMap(l => (l.origin ? [l.origin] : [])))
      const added: Line[] = parsed.rows.filter(r => !seen.has(JSON.stringify(r)))
        .map(cells => ({ id: counter.current++, cells, error: '', source: 'paste' as const, origin: JSON.stringify(cells) }))
      const next = [...kept, ...added]
      return next.length ? next : [blank()]
    })
    setRecognised({
      rows: parsed.rows.length, fields: new Set(parsed.rows.flatMap(r => Object.keys(r))).size,
      unused: parsed.unmatched, warnings: parsed.warnings, mapped: parsed.mapped,
    })
    setProblem('')
  }
  /** Empty the box and take away everything that was recognised from it; rows added by hand stay. */
  function clearPasted(): void {
    setText('')
    setRecognised(null)
    setImported('')
    setProblem('')
    setLines((prev) => {
      const kept = prev.filter(l => l.origin === null)
      return kept.length ? kept : [blank()]
    })
  }
  async function importFile(file: File): Promise<void> {
    setProblem('')
    setImported('')
    try {
      const made = gridToText(await readTable(file), columns)
      if (!made.rows) { setProblem(t('addImportEmpty')); return }
      if (made.rows > 200) { setProblem(t('addImportTooMany')); return }
      setText(made.text)
      recognise(made.text)
      setImported(t('addImportedFrom', { file: file.name, rows: made.rows }))
    } catch (e) {
      const why = e instanceof Error ? e.message : ''
      setProblem(t(why === 'xls' ? 'addImportXls' : why === 'big' ? 'addImportBig' : 'addImportFailed'))
    }
  }
  const setCell = (id: number, column: string, value: string): void =>
    setLines(prev => prev.map(l => (l.id === id ? { ...l, cells: { ...l.cells, [column]: value }, error: '', source: null } : l)))
  const bad = (column: PasteColumn, raw: string | undefined): boolean => Boolean(raw?.trim()) && !coerce(column.kind, raw ?? '').ok
  const ready = lines.filter(filled)

  async function submit(): Promise<void> {
    if (!ready.length) { setProblem(t('addNeedOne')); return }
    if (ready.some(l => columns.some(c => bad(c, l.cells[c.id])))) { setProblem(t('addInvalid')); return }
    setProblem('')
    setBusy(true)
    const records = ready.map(l => Object.fromEntries(columns.flatMap((c) => {
      const raw = l.cells[c.id]
      return raw?.trim() ? [[c.id, coerce(c.kind, raw).value] as const] : []
    })))
    const results = await onSubmit(records)
    setBusy(false)
    setLines((prev) => {
      const failed = new Map(ready.map((l, i) => [l.id, results[i] ?? null] as const))
      const kept = prev.filter(l => !filled(l) || failed.get(l.id))
      return (kept.length ? kept : [blank()]).map(l => ({ ...l, error: failed.get(l.id) ?? '' }))
    })
  }

  const explained: readonly Unused[] = recognised
    ? (tableFields ? explainUnused(recognised.unused, tableFields) : recognised.unused.map((text): Unused => ({ text, reason: 'unknown' })))
    : []
  return (
    <div className={css.addDialog}>
      <div className={css.addTop}>
        <p className={css.saveAsk}>{t('addAsk', { name })}</p>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => picker.current?.click()}>{t('addImport')}</Button>
        <input ref={picker} type="file" hidden accept=".xlsx,.csv,.tsv,.txt" aria-label={t('addImport')}
          onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void importFile(file) }} />
      </div>
      <div className={css.pasteBox}>
        <label htmlFor="paste-area"><strong>{t('addPasteTitle')}</strong></label>
        <textarea id="paste-area" ref={box} value={text} disabled={busy} placeholder={t('addPastePlaceholder')}
          onChange={(e) => { setText(e.target.value); if (!e.target.value.trim() && (recognised || imported)) clearPasted() }}
          // Let the paste land in the box first, then read the whole box.
          onPaste={() => { window.setTimeout(() => { const value = box.current?.value ?? ''; setText(value); recognise(value) }, 0) }}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim()) { e.preventDefault(); recognise(text) } }} />
        <div className={css.pasteFoot}>
          <span role="status" className={css.recognized} data-empty={recognised && !recognised.rows ? '' : undefined}>
            {imported ? imported + (recognised ? ' · ' : '') : ''}{recognised ? (recognised.rows ? t('addRecognized', { rows: recognised.rows, fields: recognised.fields }) : t('addNothing')) : ''}
          </span>
          <span className={css.pasteTools}>
            {overflowing ? <Button size="sm" variant="ghost" onClick={() => setExpanded(v => !v)}>{t(expanded ? 'addCollapse' : 'addExpand')}</Button> : null}
            <Button size="sm" variant="ghost" disabled={busy || !text} onClick={clearPasted}>{t('addClearText')}</Button>
            <Button size="sm" variant="outline" disabled={busy || !text.trim()} onClick={() => recognise(text)}>{t('addPasteButton')}</Button>
          </span>
        </div>
        {recognised?.warnings.length ? <ul className={css.warnList}>
          {recognised.warnings.map(w => <li key={w}>{t(warningKey[w as keyof typeof warningKey])}</li>)}
        </ul> : null}
        {recognised?.mapped.length ? (
          <details className={css.unusedList}>
            <summary>{t('addMappedN', { count: recognised.mapped.length })}</summary>
            <ul>{recognised.mapped.map(m => <li key={m.label}><span>{m.label}</span><em>{t('addMappedTo', { field: m.field })}</em></li>)}</ul>
          </details>
        ) : null}
        {recognised?.unused.length ? (
          <details className={css.unusedList}>
            <summary>{t('addUnusedN', { count: recognised.unused.length })}</summary>
            <ul>
              {explained.map((u, i) => (
                <li key={i} data-reason={u.reason}>
                  <span>{u.text}</span>
                  {u.reason === 'unselected' ? <em>{t('addReasonUnselected', { field: u.field ?? '' })}</em>
                    : u.reason === 'readonly' ? <em>{t('addReasonReadonly', { field: u.field ?? '' })}</em>
                      : u.reason === 'ambiguous' ? <em>{t('addReasonAmbiguous')}</em>
                        : u.reason === 'duplicate' ? <em>{t('addReasonDuplicate', { field: u.field ?? '' })}</em>
                          : u.reason === 'none' ? <em>{t('addReasonNone')}</em> : null}
                </li>
              ))}
            </ul>
            {onEditFields && explained.some(u => u.reason === 'unselected')
              ? <Button size="sm" variant="outline" onClick={onEditFields}>{t('addGoSelect')}</Button> : null}
          </details>
        ) : null}
      </div>
      <div className={css.newGridWrap}>
        <table className={css.newGrid}>
          <thead><tr><th aria-label="#">#</th>{columns.map(c => <th key={c.id}>{c.name}</th>)}<th aria-hidden="true" /></tr></thead>
          <tbody>
            {lines.map((line, index) => (
              <Fragment key={line.id}>
                <tr data-error={line.error ? '' : undefined}>
                  <th>{index + 1}</th>
                  {columns.map((c) => {
                    const value = line.cells[c.id] ?? ''
                    const invalid = bad(c, value)
                    const choices = suggested.get(c.id)
                    return (
                      <td key={c.id} data-invalid={invalid ? '' : undefined}>
                        {c.kind === 'bool' || c.kind === 'yes-no' ? (
                          <select aria-label={c.name} aria-invalid={invalid || undefined} value={value} disabled={busy}
                            onChange={e => setCell(line.id, c.id, e.target.value)}>
                            <option value="" /><option value="true">{t('cloudYes')}</option><option value="false">{t('cloudNo')}</option>
                            {invalid ? <option value={value} disabled hidden>{value}</option> : null}
                          </select>
                        ) : choices ? (
                          <SuggestedField t={t} name={c.name} value={value} disabled={busy} options={choices}
                            colors={selectOptionColors?.[c.id]}
                            onChange={option => setCell(line.id, c.id, option)} />
                        ) : (
                          <input aria-label={c.name} type={c.kind === 'date' ? 'date' : 'text'} inputMode={c.kind === 'number' ? 'decimal' : undefined}
                            value={value} disabled={busy} onChange={e => setCell(line.id, c.id, e.target.value)} />
                        )}
                      </td>
                    )
                  })}
                  <td>{lines.length > 1 ? <button type="button" className={css.changeRemove} disabled={busy} aria-label={t('addRowRemove')} title={t('addRowRemove')}
                    onClick={() => setLines((prev) => {
                      const next = prev.filter(l => l.id !== line.id)
                      return next.length ? next : [blank()]
                    })}>×</button> : null}</td>
                </tr>
                {!line.error && filled(line) && columns[0] && !line.cells[columns[0].id]?.trim()
                  ? <tr><td className={css.rowError} colSpan={columns.length + 2}><span role="status" className={css.warnBar}>{t('addNoName', { field: columns[0].name })}</span></td></tr> : null}
                {line.error ? <tr><td className={css.rowError} colSpan={columns.length + 2}><span role="alert" className={css.alertBar}>{line.error}</span></td></tr> : null}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      <div><Button size="sm" variant="ghost" disabled={busy} onClick={() => setLines(prev => [...prev, blank()])}>+ {t('addRow')}</Button></div>
      {problem ? <p role="alert" className={css.alertBar}>{problem}</p> : null}
      {busy ? <p role="status" className={css.saveStatus}>{t('rvWorking')}</p> : null}
      <div className={css.saveActions}>
        <Button variant="outline" disabled={busy} onClick={onCancel}>{t('saveCancel')}</Button>
        <Button variant="primary" disabled={busy || !ready.length} onClick={() => void submit()}>{t('addConfirmN', { count: ready.length })}</Button>
      </div>
    </div>
  )
}
