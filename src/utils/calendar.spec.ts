import { it, expect, vi } from 'vite-plus/test'
import { computed } from 'vue'
import { dayInZone } from './timeZone'
import { getTimeZone, refreshCalendar } from './calendar'
import { todayInput } from './date'

it('invalidates labels and date limits together at a new local day', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-10-31T23:59:59-05:00'))
    refreshCalendar()
    const label = computed(() => todayInput())
    expect(label.value).toBe('2026-10-31')
    vi.advanceTimersByTime(2_000)
    expect(refreshCalendar()).toBe(true)
    expect(label.value).toBe('2026-11-01')
    expect(refreshCalendar()).toBe(false)
  } finally {
    vi.useRealTimers()
    refreshCalendar()
  }
})

it('uses the saved account zone on another device and falls back to Lima for legacy users', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-12-13T03:00:00Z'))
    const date = computed(todayInput)
    localStorage.setItem('porkex_user', JSON.stringify({ id: 1, timeZone: 'Europe/Madrid' }))
    refreshCalendar()
    expect(date.value).toBe('2026-12-13')
    localStorage.setItem('porkex_user', '{"id":2}')
    refreshCalendar()
    expect(getTimeZone()).toBe('America/Lima')
    expect(date.value).toBe('2026-12-12')
    localStorage.setItem('porkex_user', '{"id":3,"timeZone":"Invalid/Zone"}')
    refreshCalendar()
    expect(getTimeZone()).toBe('America/Lima')
  } finally {
    localStorage.removeItem('porkex_user')
    vi.useRealTimers()
    refreshCalendar()
  }
})

it('rolls the financial day over at local midnight across DST changes', () => {
  // Midnight following the March change occurs an hour earlier in UTC.
  for (const [instant, day] of [
    ['2026-03-28T22:59:59Z', '2026-03-28'],
    ['2026-03-28T23:00:00Z', '2026-03-29'],
    ['2026-03-29T21:59:59Z', '2026-03-29'],
    ['2026-03-29T22:00:00Z', '2026-03-30'],
    ['2026-10-25T22:59:59Z', '2026-10-25'],
    ['2026-10-25T23:00:00Z', '2026-10-26']
  ] as const)
    expect(dayInZone('Europe/Madrid', new Date(instant))).toBe(day)
})
