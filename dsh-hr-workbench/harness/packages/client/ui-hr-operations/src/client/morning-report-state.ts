/** Availability fields shared by the administrator view and the home preview. */
import type { Common } from './OperationsPage.tsx'

/** Whether the report can be previewed, with the operator-facing configuration error. */
export interface ReportAvailability {
  readonly state: 'ready' | 'disabled' | 'invalid' | 'unconfigured'
  readonly reason: string
}

/**
 * Describe why a report is unavailable.
 * @param report - current report availability.
 * @param t - localized operations copy.
 * @returns the message, or an empty string for a ready report.
 */
export function unavailableReportMessage({ state, reason }: ReportAvailability, t: Common['t']): string {
  if (state === 'ready') return ''
  return t(state === 'disabled' ? 'morningDisabled' : state === 'invalid' ? 'morningInvalid' : 'morningUnconfigured', { reason })
}
