/** Editable Feishu fields with quick choices from the linked table. */
import { useState, type ReactNode } from 'react'
import { IconChevronDownOutlineRegular, Menu, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { OptionChip, type OptionColors } from './OptionChip.tsx'
import css from './CloudCatalog.module.css'

type Copy = PropsLocale<'hrSync'>['t']
const recruitmentRoles = ['全栈工程师', '私域销售', '商务合伙人'] as const

/**
 * Identify recruitment interview fields stored as text or single-select values.
 * @param name - the Feishu field name.
 * @returns whether the field uses the Chinese yes and no values.
 */
export function isInterviewField(name: string): boolean {
  return name === '是否已面试' || name === '是否面试'
}

/**
 * Order recruitment shortcuts alongside current Feishu choices.
 * @param name - the Feishu field name.
 * @param known - values used in records, most frequent first.
 * @param synced - the synchronized single-select options, if present.
 * @param fallback - options fetched with the table metadata before a snapshot has them.
 * @returns the deduplicated shortcuts for a text field.
 */
export function suggestedOptions(
  name: string, known: ReadonlySet<string> | undefined, synced: readonly string[] | undefined, fallback?: readonly string[],
): readonly string[] {
  const existing = synced ?? fallback ?? []
  if (name !== '应聘岗位' && name !== '来源渠道') return existing
  const history = [...(known ?? [])].filter(option => synced === undefined || synced.includes(option))
  const preferred = name === '来源渠道' ? ['BOSS直聘', ...history] : [...history, ...recruitmentRoles]
  return [...new Set([...preferred, ...existing].filter(option => option.trim()))]
}

/**
 * Render a text input with a portaled list of shortcuts.
 * @param props - field text, options, and draft callbacks. Inline editing opens the menu immediately and finishes on
 *   selection, Enter, or blur.
 * @returns the input and its menu trigger.
 */
export function SuggestedField({ name, value, options, colors, disabled = false, t, onChange, inline }: {
  readonly name: string
  readonly value: string
  readonly options: readonly string[]
  readonly colors?: OptionColors | undefined
  readonly disabled?: boolean
  readonly t: Copy
  readonly onChange: (value: string) => void
  readonly inline?: { readonly finish: (value: string) => void; readonly cancel: () => void }
}): ReactNode {
  const [open, setOpen] = useState(Boolean(inline))
  const label = t('addFieldOptions', { field: name })
  const expanded = open && !disabled && options.length > 0
  return (
    <span className={css.choiceField} onBlur={inline ? (event) => {
      const target = event.relatedTarget
      if (event.currentTarget.contains(target) || target?.closest('.' + css.inlineChoiceList)) return
      inline.finish(value)
    } : undefined} onKeyDownCapture={inline ? (event) => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) inline.cancel()
    } : undefined}>
      <Menu className={css.choiceCell} listClassName={inline ? css.inlineChoiceList : undefined}
        portal compact autoFocus={!inline} minWidthFromAnchor open={expanded}
        items={expanded
          ? options.map(option => ({ id: option, label: colors ? <OptionChip value={option} colors={colors} /> : option }))
          : []}
        selectedId={value}
        onSelect={(option) => {
          setOpen(false)
          if (inline) inline.finish(option)
          else onChange(option)
        }} onClose={() => setOpen(false)}
        anchor={<>
          <input autoFocus={Boolean(inline)} aria-label={name} placeholder={t('addChooseOrType')} value={value} disabled={disabled}
            onChange={e => onChange(e.target.value)} onKeyDown={inline ? (event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                inline.finish(value)
              }
            } : undefined} />
          <Tooltip label={label} disabled={expanded} portal>
            <button type="button" className={css.choiceTrigger} aria-label={label} aria-haspopup="menu" aria-expanded={expanded}
              disabled={disabled || !options.length} onClick={() => setOpen(v => !v)}>
              <IconChevronDownOutlineRegular size={14} aria-hidden="true" />
            </button>
          </Tooltip>
        </>} />
    </span>
  )
}
