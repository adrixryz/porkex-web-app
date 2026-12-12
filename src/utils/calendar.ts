import { ref } from 'vue'
import { dayInZone, DEFAULT_TIME_ZONE, isTimeZone } from './timeZone'

function storedZone() {
  try {
    const zone: unknown = JSON.parse(localStorage.getItem('porkex_user') ?? 'null')?.timeZone
    if (isTimeZone(zone)) return zone
  } catch {
    // A legacy or damaged user record must not block app startup.
  }
  return DEFAULT_TIME_ZONE
}

function snapshot(now: Date) {
  const zone = storedZone()
  return { day: dayInZone(zone, now), zone }
}
export const calendarState = ref(snapshot(new Date()))

export function getTimeZone() {
  return calendarState.value.zone
}

export function refreshCalendar(now = new Date()): boolean {
  const next = snapshot(now)
  if (next.day === calendarState.value.day && next.zone === calendarState.value.zone) return false
  calendarState.value = next
  return true
}
