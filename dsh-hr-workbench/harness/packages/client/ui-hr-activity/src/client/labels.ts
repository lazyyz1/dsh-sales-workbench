/** Present stored audit records as business actions and selected, readable details. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { AuditEntry } from './api.ts'
import { auditEn } from './audit-copy.ts'

type Copy = PropsLocale<'hrActivity'>['t']

function label(t: Copy, key: string): string | undefined {
  if (Object.hasOwn(auditEn, key)) return t(key as keyof typeof auditEn)
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
}

function readableValue(t: Copy, value: unknown): string | undefined {
  if (value === null || value === '') return t('blank')
  if (typeof value === 'boolean') return t(value ? 'value.yes' : 'value.no')
  if (typeof value === 'number') return String(value)
  if (typeof value !== 'string') return undefined
  return label(t, 'value.' + value) ?? value
}

function field(t: Copy, key: string, value: unknown, attendance: boolean) {
  const fieldLabel = key === 'status' && attendance ? t('attendanceStatus') : label(t, 'field.' + key)
  if (!fieldLabel) return undefined
  const pair = asRecord(value)
  if (pair && (Object.hasOwn(pair, 'before') || Object.hasOwn(pair, 'after'))) {
    const before = readableValue(t, pair.before ?? null)
    const after = readableValue(t, pair.after ?? null)
    return before !== undefined && after !== undefined && before !== after
      ? { key, label: fieldLabel, text: `${before} → ${after}` }
      : undefined
  }
  const text = key.endsWith('_cents') && typeof value === 'number'
    ? new Intl.NumberFormat(undefined, { style: 'currency', currency: 'CNY' }).format(value / 100)
    : readableValue(t, value)
  if (text !== undefined) return { key, label: fieldLabel, text }
}

const hiddenTitle = /^(?:会话维护审核|会话审核|合同模板审核|入职合同审核)\s+[0-9a-f-]{32,36}$/i

/**
 * Format a row without showing internal identifiers or serialized details.
 * @param entry - persisted event, including events created by earlier versions.
 * @param t - the Activity locale.
 * @returns the heading, subject and business details.
 */
export function activityText(entry: AuditEntry, t: Copy) {
  const { action, details, title } = entry
  const maintenance = action === 'hr.maintenance.applied'
  const operation = typeof details.operation === 'string' ? details.operation : ''
  const attendance = action.startsWith('attendance.') || (maintenance && operation.startsWith('attendance_'))
  const subtype = maintenance ? label(t, 'maintenance.' + operation)
    : action === 'cloud.review.batch' ? label(t, 'batch.' + operation)
      : action === 'cloud.review.import' && details.auto === true ? t('automaticSync') : undefined
  const heading = subtype ?? label(t, 'action.' + action) ?? t('otherAction')
  const fields = Object.entries(details).flatMap(([key, value]) => field(t, key, value, attendance) ?? [])
  if (maintenance && Array.isArray(details.changes)) {
    for (const change of details.changes) {
      const item = asRecord(change)
      if (!item || typeof item.key !== 'string') continue
      const key = item.key === 'attendance_late' ? 'late' : item.key === 'attendance_early' ? 'early_leave' : item.key
      const detail = field(t, key, item, attendance)
      if (detail) fields.push(detail)
    }
  }
  return { heading, title: hiddenTitle.test(title) || title === heading || title === action || /^[0-9a-f-]{32,36}$/i.test(title) ? '' : title, fields }
}
