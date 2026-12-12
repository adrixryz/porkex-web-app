/** The midnight of the save day has already passed. Keep the original anchor
 * even after short months or leap days, including on delayed offline replay. */
export function initialNextDate(
  startDate: string,
  frequency: string,
  interval: number,
  after: string
) {
  const start = new Date(startDate.slice(0, 10))
  const floor = new Date(after.slice(0, 10))
  if (start > floor) return startDate.slice(0, 10)
  if (frequency === 'DAY' || frequency === 'WEEK') {
    const step = interval * (frequency === 'WEEK' ? 7 : 1) * 86400000
    return new Date(+start + (Math.floor((+floor - +start) / step) + 1) * step)
      .toISOString()
      .slice(0, 10)
  }
  const step = interval * (frequency === 'YEAR' ? 12 : 1)
  const elapsed =
    (floor.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    floor.getUTCMonth() -
    start.getUTCMonth()
  const at = (months: number) => {
    const month = start.getUTCMonth() + months
    const year = start.getUTCFullYear()
    const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
    return new Date(Date.UTC(year, month, Math.min(start.getUTCDate(), last)))
  }
  const offset = Math.floor(elapsed / step) * step
  const candidate = at(offset)
  return (candidate <= floor ? at(offset + step) : candidate).toISOString().slice(0, 10)
}

/** Keep the server's catch-up behind unpublished changes until FIFO replay completes. */
export function throughHeaders(
  queue: readonly { path: string; body: string | null; status?: string }[]
): Record<string, string> {
  for (const op of queue) {
    if (!op.path.startsWith('/recurring') || op.status === 'blocked') continue
    try {
      const day = JSON.parse(op.body ?? '{}').effectiveDay
      if (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day))
        return { 'X-Porkex-Through-Day': day }
    } catch {
      // Damaged changes are handled by the outbox.
    }
  }
  return {}
}
