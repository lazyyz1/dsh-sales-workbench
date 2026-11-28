/** Feishu option labels shared by table cells and quick-choice menus. */
import type { CSSProperties, ReactNode } from 'react'
import css from './CloudCatalog.module.css'

export type OptionColors = Readonly<Record<string, number>>

// Base's default option backgrounds, matched to the option IDs in the recruitment tables.
const palette = [
  ['#e0e9ff', '#173166'],
  ['#fee7cd', '#4a2b10'],
  ['#caeffc', '#103647'],
  ['#faedc2', '#403011'],
  ['#c4f2ec', '#123b36'],
  ['#fee3e2', '#591f1d'],
  ['#efe6fe', '#3f2073'],
  ['#d0f5ce', '#173b12'],
  ['#fee2f2', '#591c3f'],
] as const

const tones = ['blue', 'violet', 'teal', 'amber', 'rose'] as const
const yes = new Set(['是', '已', '通过', '合适', 'yes', 'true'])
const no = new Set(['否', '未', '不合适', 'no', 'false'])

function fallbackTone(value: string): string {
  const key = value.trim().toLowerCase()
  if (yes.has(key)) return 'yes'
  if (no.has(key)) return 'no'
  let hash = 0
  for (const char of key) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return tones[hash % tones.length] ?? 'blue'
}

/**
 * Display an option using its field's Feishu color when the palette has that entry.
 * @param props - the option name and synchronized colors for its field.
 * @returns an option label, using a stable local tone when a color is unavailable.
 */
export function OptionChip({ value, colors }: { readonly value: string; readonly colors?: OptionColors | undefined }): ReactNode {
  const index = colors?.[value]
  const entry = index === undefined ? undefined : palette[index]
  if (!entry) return <span className={css.chip} data-tone={fallbackTone(value)}>{value}</span>
  const style: CSSProperties & { '--feishu-option-light': string; '--feishu-option-dark': string } = {
    '--feishu-option-light': entry[0], '--feishu-option-dark': entry[1],
  }
  return <span className={css.chip} data-feishu-color={index} style={style}>{value}</span>
}
