import { beforeEach, expect, it, vi } from 'vite-plus/test'
import { invalidateCache, readCache, writeCache } from './cache'
import { refreshOfflineWorkingData, restoreOfflineStatus } from './offlineWarmup'
import { offlineLastUpdated, offlineReady, resetOfflineStatus } from './offlineStatus'

const mock = vi.hoisted(() => ({
  fetch: vi.fn(),
  refreshTransactions: vi.fn(),
  readSnapshot: vi.fn(),
  identity: 'session'
}))

vi.mock('./api', () => ({
  fetchJson: mock.fetch,
  getSessionIdentity: () => mock.identity,
  isAuthenticated: () => true
}))
vi.mock('./localTransactions', () => ({
  readLocalTransactionSnapshot: mock.readSnapshot,
  refreshLocalTransactions: mock.refreshTransactions
}))
vi.mock('./date', () => ({ todayInput: () => '2026-11-17' }))
vi.mock('./preferences', () => ({ getFirstDayOfWeek: () => 'MONDAY' }))

beforeEach(() => {
  localStorage.clear()
  resetOfflineStatus()
  mock.fetch.mockReset().mockResolvedValue([])
  mock.refreshTransactions.mockReset().mockResolvedValue(undefined)
  mock.readSnapshot.mockReset().mockImplementation(async () => ({
    savedAt: Date.now(),
    data: { items: [], ledger: { accounts: [], adjustments: [], transfers: [] } }
  }))
  mock.identity = 'session'
})

it('prepares the working sets without depending on the current route', async () => {
  const startedAt = Date.now()
  writeCache('/profile', { id: 1 })
  await expect(refreshOfflineWorkingData(startedAt)).resolves.toBe(false)
  expect(mock.refreshTransactions).toHaveBeenCalledOnce()
  expect(offlineReady.value).toBe(true)
  expect(offlineLastUpdated.value).toBeGreaterThanOrEqual(startedAt)
  resetOfflineStatus()
  await restoreOfflineStatus()
  expect(offlineReady.value).toBe(true)
  for (const key of ['/budgets?weekStart=MONDAY', '/recurring', '/favorites', '/accounts', '/tags'])
    expect(readCache(key)?.data).toEqual([])
})

it('keeps previous data and reports incomplete coverage after a failed download', async () => {
  writeCache('/categories', [{ id: 1 }])
  const startedAt = readCache('/categories')!.savedAt + 1
  mock.fetch.mockImplementation(async (url: string) => {
    if (url === '/categories') throw new TypeError('Offline')
    return []
  })
  await expect(refreshOfflineWorkingData(startedAt)).resolves.toBe(true)
  expect(readCache('/categories')?.data).toEqual([{ id: 1 }])
  expect(offlineReady.value).toBe(false)
  expect(offlineLastUpdated.value).toBeNull()
})

it('does not publish a batch invalidated by an overlapping write', async () => {
  mock.fetch.mockImplementation(async () => {
    invalidateCache('/transactions')
    return []
  })
  await refreshOfflineWorkingData(Date.now())
  expect(readCache('/categories')).toBeNull()
  expect(offlineReady.value).toBe(false)
})
