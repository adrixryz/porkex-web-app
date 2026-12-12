import { finishForegroundRefresh } from './backgroundSync'
import { workingRequests as requestsFor, type WorkingCopy } from './syncJob'
import { applyProfile } from './profile'
import { invalidateCache } from './cache'
import type { Account } from '@/types'
import { fetchJson, getSessionIdentity, isAuthenticated } from './api'
import { getFirstDayOfWeek } from './preferences'
import { todayInput } from './date'
import { cacheRevision, readCache, readFallbackCache, writeCache } from './cache'
import {
  finishOfflineUpdate,
  offlineLastUpdated,
  offlinePreparing,
  offlineReady
} from './offlineStatus'

const ACCOUNT_CATALOG = '/accounts?includeGoals=true'

function workingRequests() {
  return requestsFor(todayInput(), getFirstDayOfWeek())
}

async function workingDataAge(keys: string[]) {
  const { readLocalTransactionSnapshot } = await import('./localTransactions')
  const snapshot = await readLocalTransactionSnapshot()
  const ledger = snapshot?.data.ledger
  if (
    !snapshot ||
    !ledger ||
    !Array.isArray(ledger.accounts) ||
    !Array.isArray(ledger.adjustments) ||
    !Array.isArray(ledger.transfers)
  )
    return null

  let oldest = snapshot.savedAt
  for (const key of keys) {
    const entry = readCache(key) ?? readFallbackCache(key)
    if (!entry) return null
    oldest = Math.min(oldest, entry.savedAt)
  }
  return oldest
}

function workingKeys(requests = workingRequests()) {
  return [ACCOUNT_CATALOG, '/accounts', '/profile', ...requests.map(({ key }) => key)]
}

/** Recover the offline readiness state even when the app opens without a connection. */
export async function restoreOfflineStatus() {
  if (!isAuthenticated()) return
  const session = getSessionIdentity()
  const savedAt = await workingDataAge(workingKeys()).catch(() => null)
  if (
    session !== getSessionIdentity() ||
    offlinePreparing.value ||
    offlineLastUpdated.value !== null
  )
    return
  offlineReady.value = savedAt !== null
  offlineLastUpdated.value = savedAt
}

/** Download the working sets together and keep the previous copies if a request fails. */
export async function refreshOfflineWorkingData(startedAt: number) {
  const session = getSessionIdentity()
  const revision = cacheRevision()
  const isCurrent = () => session === getSessionIdentity() && revision === cacheRevision()
  const requests = workingRequests()
  offlinePreparing.value = true

  try {
    const { refreshLocalTransactions } = await import('./localTransactions')
    if (!isCurrent()) return false
    const refresh = async (key: string, url: string) => {
      if ((readCache(key)?.savedAt ?? 0) >= startedAt) return
      const data = await fetchJson(url)
      if (isCurrent()) writeCache(key, data)
    }
    const results = await Promise.allSettled([
      (async () => {
        let accounts = readCache<Account[]>(ACCOUNT_CATALOG)
        if (!accounts || accounts.savedAt < startedAt) {
          const data = await fetchJson<Account[]>(ACCOUNT_CATALOG)
          if (!isCurrent()) return
          writeCache(ACCOUNT_CATALOG, data)
          accounts = readCache<Account[]>(ACCOUNT_CATALOG)
        }
        if (accounts && isCurrent())
          writeCache(
            '/accounts',
            accounts.data.filter(account => !account.isGoal)
          )
      })(),
      refreshLocalTransactions(),
      ...requests.map(({ key, url }) => refresh(key, url))
    ])
    if (!isCurrent()) return false
    const savedAt = await workingDataAge(workingKeys(requests)).catch(() => null)
    if (!isCurrent()) return false
    offlineReady.value = savedAt !== null
    const complete = savedAt !== null && savedAt >= startedAt
    finishOfflineUpdate(startedAt, complete)
    if (complete) finishForegroundRefresh()
    return results.some(result => {
      if (result.status !== 'rejected') return false
      const reason = result.reason as { name?: string; status?: number } | undefined
      const status = reason?.status
      return (
        reason instanceof TypeError ||
        reason?.name === 'TimeoutError' ||
        status === 408 ||
        status === 429 ||
        (status !== undefined && status >= 500)
      )
    })
  } finally {
    if (session === getSessionIdentity()) offlinePreparing.value = false
  }
}

export async function acceptWorkingCopy(copy: WorkingCopy, valid: () => boolean) {
  const { acceptSnapshot } = await import('./localTransactions')
  if (!valid()) return
  await acceptSnapshot(copy.profile.id, { data: copy.transactions, savedAt: copy.savedAt }, valid)
  if (!valid()) return
  invalidateCache(
    '/dashboard',
    '/transactions',
    '/analytics',
    '/budgets',
    '/accounts/movements',
    '/recurring'
  )
  writeCache('/profile', copy.profile)
  writeCache(ACCOUNT_CATALOG, copy.accounts)
  writeCache(
    '/accounts',
    copy.accounts.filter(row => !row.isGoal)
  )
  for (const [key, value] of Object.entries(copy.catalogs)) writeCache(key, value)
  applyProfile(copy.profile)
  offlineReady.value = true
  offlineLastUpdated.value = copy.savedAt
}
