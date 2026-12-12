import { ref } from 'vue'
import { cacheRevision } from './cache'

export const WORKING_DATA_REQUESTED = 'porkex-working-data-requested'
export const WORKING_DATA_UPDATED = 'porkex-working-data-updated'
export const WORKING_DATA_DIRTY = 'porkex-working-data-dirty'
export const offlineReady = ref(false)
export const offlinePreparing = ref(false)
export const offlineLastUpdated = ref<number | null>(null)

const FRESH_FOR_MS = 30_000
let syncedSince = 0
let syncedRevision = -1

export function resetOfflineStatus() {
  syncedSince = 0
  syncedRevision = -1
  offlineReady.value = false
  offlinePreparing.value = false
  offlineLastUpdated.value = null
}

export function finishOfflineUpdate(startedAt: number, completed: boolean) {
  if (completed) {
    syncedSince = startedAt
    syncedRevision = cacheRevision()
    offlineLastUpdated.value = Date.now()
  }
  window.dispatchEvent(new Event(WORKING_DATA_UPDATED))
}

export function isRecentlySynchronized(savedAt: number) {
  return (
    offlineLastUpdated.value !== null &&
    syncedRevision === cacheRevision() &&
    savedAt >= syncedSince &&
    Date.now() - offlineLastUpdated.value < FRESH_FOR_MS
  )
}
