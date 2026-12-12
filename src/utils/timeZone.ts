// Shared by the page and the service worker. A device zone is only a suggestion
// at registration. Signed-in financial dates always use the account's zone.
export const DEFAULT_TIME_ZONE = 'America/Lima'

export function deviceTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIME_ZONE
}

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value || /^[+-]/.test(value)) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch {
    return false
  }
}

let cached: { zone: string; format: Intl.DateTimeFormat } | undefined

export function dayInZone(timeZone: string, date = new Date()): string {
  if (cached?.zone !== timeZone) {
    cached = {
      zone: timeZone,
      format: new Intl.DateTimeFormat('en', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      })
    }
  }
  const parts = cached.format.formatToParts(date)
  const part = (type: string) => parts.find(item => item.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}
