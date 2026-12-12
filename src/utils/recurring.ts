import type { RecurringFrequency, RecurringRule } from '@/types'
import { t } from '@/i18n'
export { localCatalogId as localRuleId } from './localCatalogId'

/** A queued rule has no server integer yet. Its owner-scoped client ID survives replay. */
export function rulePath(rule: Pick<RecurringRule, 'id' | 'clientId'>) {
  if (rule.id > 0) return `/recurring/${rule.id}`
  if (!rule.clientId) throw new Error('The original rule is unavailable.')
  return `/recurring/client/${encodeURIComponent(rule.clientId)}`
}

const UNITS: Record<RecurringFrequency, [one: string, many: string]> = {
  DAY: ['day', 'days'],
  WEEK: ['week', 'weeks'],
  MONTH: ['month', 'months'],
  YEAR: ['year', 'years']
}

/** "Every week", "Every 2 weeks", "Every 3 months" — the schedule in words. */
export function scheduleLabel(frequency: RecurringFrequency, interval: number): string {
  const [one, many] = UNITS[frequency]
  return interval <= 1
    ? t('Every {0}', { 0: t(one) })
    : t('Every {0} {1}', { 0: interval, 1: t(many) })
}

/** "weeks" / "months" / "years", for labels like "Every (months)". */
export function unitLabel(frequency: RecurringFrequency): string {
  return t(UNITS[frequency][1])
}
