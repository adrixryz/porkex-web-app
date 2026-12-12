import { shallowRef } from 'vue'
import type { BalanceAdjustment, Transaction, TransactionsResponse, Transfer } from '@/types'
import { fetchJson, getSessionIdentity, getUser } from './api'
import { cacheRevision, type CacheEntry } from './cache'
import { queryLocalTransactions } from './transactionQueries'
import type { AnalyticsLedger } from './localAnalytics'

const DATABASE = 'porkex-local-transactions'
const STORE = 'snapshots'

export type LocalLedger = Omit<AnalyticsLedger, 'adjustments' | 'transfers'> & {
  adjustments: (Pick<
    BalanceAdjustment,
    'id' | 'kind' | 'accountId' | 'accountName' | 'balance' | 'previousBalance'
  > & {
    effectiveDate: string
    createdAt: string
  })[]
  transfers: (Pick<
    Transfer,
    'id' | 'sourceId' | 'destinationId' | 'date' | 'amount' | 'comment'
  > & {
    createdAt: string
  })[]
}

type Snapshot = CacheEntry<{ items: Transaction[]; ledger?: LocalLedger }>

let database: Promise<IDBDatabase> | undefined
const memory = shallowRef<{ userId: number; snapshot: Snapshot | null }>()
export function currentTransactionSnapshot() {
  const cached = memory.value
  return cached && cached.userId === getUser()?.id ? cached.snapshot : null
}
let reading: { identity: string; promise: Promise<Snapshot | null> } | undefined
let downloading: { identity: string; promise: Promise<void> } | undefined
let revision = 0
const deleting = new Map<number, Promise<void>>()

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        database = undefined
      }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
  }).catch(error => {
    database = undefined
    throw error
  })
  return database
}

async function readSnapshot(userId: number): Promise<Snapshot | null> {
  const deletion = deleting.get(userId)
  if (deletion) await deletion
  if (memory.value?.userId === userId) return memory.value.snapshot
  const identity = getSessionIdentity()
  if (reading?.identity === identity) return reading.promise
  const promise = (async () => {
    const db = await openDatabase()
    const snapshot = await new Promise<Snapshot | null>((resolve, reject) => {
      const request = db.transaction(STORE).objectStore(STORE).get(userId)
      request.onsuccess = () => {
        const result = request.result as Snapshot | undefined
        resolve(result && Array.isArray(result.data?.items) ? result : null)
      }
      request.onerror = () => reject(request.error)
    })
    if (identity !== getSessionIdentity() || deleting.has(userId)) return null
    memory.value = { userId, snapshot }
    return snapshot
  })().finally(() => {
    if (reading?.promise === promise) reading = undefined
  })
  reading = { identity, promise }
  return promise
}

async function writeSnapshot(userId: number, snapshot?: Snapshot, isCurrent = () => true) {
  const db = await openDatabase()
  if (!isCurrent()) return
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, 'readwrite')
    const store = transaction.objectStore(STORE)
    if (snapshot) store.put(snapshot, userId)
    else store.delete(userId)
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error)
  })
}

export function forgetLocalTransactions(userId: number): Promise<void> {
  revision++
  if (memory.value?.userId === userId) memory.value = undefined
  const deletion = writeSnapshot(userId).finally(() => {
    if (deleting.get(userId) === deletion) deleting.delete(userId)
  })
  deleting.set(userId, deletion)
  return deletion
}

export function refreshLocalTransactions(): Promise<void> {
  const userId = getUser()?.id
  if (!userId || navigator.onLine === false || typeof indexedDB === 'undefined')
    return Promise.resolve()
  const identity = getSessionIdentity()
  if (downloading?.identity === identity) return downloading.promise
  const currentRevision = revision
  const currentCacheRevision = cacheRevision()
  const isCurrent = () =>
    identity === getSessionIdentity() &&
    revision === currentRevision &&
    cacheRevision() === currentCacheRevision
  const promise = (async () => {
    await deleting.get(userId)
    if (!isCurrent()) return
    const savedAt = Date.now()
    const data = await fetchJson<Snapshot['data']>('/transactions/local')
    if (!isCurrent() || !Array.isArray(data.items)) return
    const snapshot = { data, savedAt }
    await writeSnapshot(userId, snapshot, isCurrent)
    if (!isCurrent()) return
    memory.value = { userId, snapshot }
  })().finally(() => {
    if (downloading?.promise === promise) downloading = undefined
  })
  downloading = { identity, promise }
  return promise
}

export async function readLocalTransactionSnapshot(): Promise<Snapshot | null> {
  const userId = getUser()?.id
  if (!userId) return null
  const identity = getSessionIdentity()
  const snapshot = await readSnapshot(userId)
  return identity === getSessionIdentity() ? snapshot : null
}

export async function readLocalTransactions(
  key: string,
  mainAccountId?: string
): Promise<CacheEntry<TransactionsResponse> | null> {
  const userId = getUser()?.id
  const snapshot = await readLocalTransactionSnapshot()
  if (!snapshot || !userId) return null
  const query = new URLSearchParams(key.split('?')[1])
  return {
    savedAt: snapshot.savedAt,
    data: queryLocalTransactions(snapshot.data.items, query, mainAccountId ?? `main-${userId}`)
  }
}

export async function acceptSnapshot(userId: number, snapshot: Snapshot, valid: () => boolean) {
  revision++
  const current = revision
  const applies = () => valid() && revision === current
  await writeSnapshot(userId, snapshot, applies)
  if (applies()) memory.value = { userId, snapshot }
}
