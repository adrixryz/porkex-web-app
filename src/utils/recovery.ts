import {
  getSessionIdentity,
  isAuthenticated,
  recurringState,
  syncPendingWrites,
  USER_CHANGE_EVENT
} from './api'
import { firstBlockedMutation, pendingCount } from './outbox'
import { requestRevalidation } from './revalidation'
import { hasStaleData, isOffline } from './connection'
import { refreshAccountProfile } from './profile'
import { calendarState, refreshCalendar } from './calendar'
import { refreshOfflineWorkingData, restoreOfflineStatus } from './offlineWarmup'
import { resetOfflineStatus, WORKING_DATA_DIRTY, WORKING_DATA_REQUESTED } from './offlineStatus'

const RETRY_DELAYS = [5_000, 15_000, 30_000, 60_000]
const HEALTHY_RESUME_INTERVAL = 30_000

/** Visible-app recovery only; no background polling of the API. */
export function startRecovery(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  let clock: ReturnType<typeof setTimeout> | undefined
  let retry = 0
  let scheduledRetry = false
  let stopped = false
  let running = false
  let refreshOnNextRun = false
  let dataChanged = false
  let workingDataRefreshFailed = false
  let lastProfileRefresh = -Infinity
  let identity = ''
  let dayAndZone = calendarState.value
  const visible = () => document.visibilityState !== 'hidden'
  const needsRecovery = () =>
    hasStaleData.value ||
    (pendingCount.value > 0 && !firstBlockedMutation.value) ||
    !['ready', 'blocked'].includes(recurringState.value)

  function schedule(delay = 150) {
    if (stopped || !visible() || !isAuthenticated() || isOffline.value) return false
    if (timer !== undefined) return false
    scheduledRetry = delay > 150
    timer = setTimeout(() => {
      timer = undefined
      scheduledRetry = false
      void recover()
    }, delay)
    return true
  }

  const failed = () => {
    refreshOnNextRun = true
    if (schedule(RETRY_DELAYS[Math.min(retry, RETRY_DELAYS.length - 1)])) retry++
  }
  const fresh = () => {
    if (
      !hasStaleData.value &&
      !workingDataRefreshFailed &&
      pendingCount.value === 0 &&
      ['ready', 'blocked'].includes(recurringState.value)
    ) {
      retry = 0
      if (scheduledRetry) {
        clearTimeout(timer)
        timer = undefined
        scheduledRetry = false
        refreshOnNextRun = false
      }
    }
  }

  // Changing filters should never wait for a cold server or trigger a
  // separate download per view. Reuse the normal resume/retry schedule.
  const requestWorkingData = () => {
    if (!running && Date.now() - lastProfileRefresh >= HEALTHY_RESUME_INTERVAL) schedule()
  }

  const dataDirty = () => {
    dataChanged = true
    if (scheduledRetry) {
      clearTimeout(timer)
      timer = undefined
      scheduledRetry = false
    }
    if (!running) schedule()
  }

  async function recover() {
    if (stopped || !visible() || !isAuthenticated() || isOffline.value || running) return
    running = true
    const startedWith = identity
    const revalidate = refreshOnNextRun || needsRecovery()
    refreshOnNextRun = false
    try {
      // Check reachability with a read before attempting queued changes. A
      // failed probe leaves unsent operations editable on this device.
      if (pendingCount.value > 0 && !firstBlockedMutation.value) await refreshAccountProfile()
      if (stopped || !visible() || !isAuthenticated() || identity !== startedWith) return
      await syncPendingWrites()
      if (stopped || !visible() || !isAuthenticated() || identity !== startedWith) return
      const startedAt = Date.now()
      dataChanged = false
      await refreshAccountProfile()
      if (stopped || !visible() || !isAuthenticated() || identity !== startedWith) return
      workingDataRefreshFailed = await refreshOfflineWorkingData(startedAt)
      if (stopped || !visible() || !isAuthenticated() || identity !== startedWith) return
      lastProfileRefresh = Date.now()
      if (revalidate) requestRevalidation()
      if (
        workingDataRefreshFailed ||
        (pendingCount.value > 0 && !firstBlockedMutation.value) ||
        !['ready', 'blocked'].includes(recurringState.value)
      )
        failed()
    } catch {
      failed()
    } finally {
      running = false
      if (startedWith !== identity || refreshOnNextRun || dataChanged) schedule()
    }
  }

  function stopTimers() {
    clearTimeout(timer)
    clearTimeout(clock)
    timer = undefined
    scheduledRetry = false
    clock = undefined
  }

  function updateCalendar() {
    refreshCalendar()
    const changed = dayAndZone !== calendarState.value
    dayAndZone = calendarState.value
    return changed
  }

  // Align checks with wall-clock half minutes so a visible app changes day
  // at the account's midnight. Resume events catch up after OS suspension.
  function scheduleClock() {
    clock = setTimeout(
      () => {
        if (stopped || !visible() || !isAuthenticated()) return
        if (updateCalendar()) {
          refreshOnNextRun = true
          schedule()
        }
        scheduleClock()
      },
      30_000 - (Date.now() % 30_000)
    )
  }

  function wake(event?: Event) {
    const previousIdentity = identity
    identity = isAuthenticated() ? getSessionIdentity() : ''
    if (previousIdentity !== identity) {
      lastProfileRefresh = -Infinity
      refreshOnNextRun = false
      dataChanged = false
      workingDataRefreshFailed = false
      resetOfflineStatus()
      if (identity) void restoreOfflineStatus()
    }
    if (!visible() || !isAuthenticated()) {
      stopTimers()
      return
    }
    const calendarChanged = updateCalendar()
    if (clock === undefined) scheduleClock()
    const reconnected = event?.type === 'online'
    const resumed = Date.now() - lastProfileRefresh >= HEALTHY_RESUME_INTERVAL
    const initial = lastProfileRefresh === -Infinity
    if (!(reconnected || calendarChanged || resumed || needsRecovery())) return
    if (running && !reconnected && !calendarChanged && previousIdentity === identity) return
    if (reconnected || calendarChanged || previousIdentity !== identity) {
      clearTimeout(timer)
      timer = undefined
      scheduledRetry = false
      retry = 0
    }
    refreshOnNextRun ||= reconnected || calendarChanged || !initial
    schedule()
  }

  window.addEventListener('online', wake)
  window.addEventListener('focus', wake)
  window.addEventListener('pageshow', wake)
  window.addEventListener(USER_CHANGE_EVENT, wake)
  window.addEventListener('porkex-read-failed', failed)
  window.addEventListener('porkex-read-fresh', fresh)
  window.addEventListener(WORKING_DATA_REQUESTED, requestWorkingData)
  window.addEventListener(WORKING_DATA_DIRTY, dataDirty)
  document.addEventListener('visibilitychange', wake)
  wake()
  return () => {
    stopped = true
    stopTimers()
    window.removeEventListener('online', wake)
    window.removeEventListener('focus', wake)
    window.removeEventListener('pageshow', wake)
    window.removeEventListener(USER_CHANGE_EVENT, wake)
    window.removeEventListener('porkex-read-failed', failed)
    window.removeEventListener('porkex-read-fresh', fresh)
    window.removeEventListener(WORKING_DATA_REQUESTED, requestWorkingData)
    window.removeEventListener(WORKING_DATA_DIRTY, dataDirty)
    document.removeEventListener('visibilitychange', wake)
  }
}
